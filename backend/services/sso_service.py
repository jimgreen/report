"""企业级统一身份认证（SSO）服务：支持 OIDC / OAuth2 / 企业微信 / 钉钉 / 飞书免登。

安全设计：
- client_secret 使用 auth_service.encrypt_sensitive_config 落盘加密，对外查询自动脱敏；
- Authorize 阶段签发一次性随机 state（内存 TTL 10 分钟），防 CSRF 与重放；
- Callback 阶段自动完成外部账号与本地 RBAC 用户映射并签发标准 Session Token。
"""

from __future__ import annotations

import json
import secrets
import threading
import time
from typing import Any
from urllib.parse import urlencode, urlparse

import httpx

from backend.db import get_meta_conn, now_iso
from backend.services.auth_service import (
    decrypt_sensitive_config,
    encrypt_sensitive_config,
    hash_password,
    mask_sensitive_config,
    sign_session,
)

SUPPORTED_SSO_TYPES = {
    "oidc": "标准 OIDC",
    "oauth2": "标准 OAuth2",
    "wecom": "企业微信",
    "dingtalk": "钉钉",
    "feishu": "飞书",
}

_STATE_CACHE: dict[str, tuple[int, float]] = {}
_STATE_LOCK = threading.Lock()


def _cleanup_states() -> None:
    """清理过期的 SSO state（调用方需持有 _STATE_LOCK）。"""
    now_ts = time.time()
    expired = [k for k, (_, exp) in _STATE_CACHE.items() if exp <= now_ts]
    for k in expired:
        _STATE_CACHE.pop(k, None)


def list_sso_providers(mask_secrets: bool = True, only_enabled: bool = False) -> list[dict[str, Any]]:
    sql = "SELECT * FROM sso_providers"
    if only_enabled:
        sql += " WHERE enabled = 1"
    sql += " ORDER BY id ASC"
    with get_meta_conn() as conn:
        rows = conn.execute(sql).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        raw_cfg = json.loads(r["config_json"] or "{}")
        cfg = mask_sensitive_config(raw_cfg) if mask_secrets else decrypt_sensitive_config(raw_cfg)
        out.append({
            "id": int(r["id"]),
            "provider_type": r["provider_type"],
            "type_label": SUPPORTED_SSO_TYPES.get(r["provider_type"], r["provider_type"]),
            "name": r["name"],
            "enabled": bool(r["enabled"]),
            "config": cfg,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        })
    return out


def upsert_sso_provider(
    *,
    provider_id: int | None = None,
    provider_type: str,
    name: str,
    enabled: bool = True,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    pt = (provider_type or "oidc").strip().lower()
    if pt not in SUPPORTED_SSO_TYPES:
        raise ValueError(f"不支持的 SSO 类型: {pt}")
    ts = now_iso()
    with get_meta_conn() as conn:
        prev_cfg = None
        if provider_id:
            old = conn.execute("SELECT config_json FROM sso_providers WHERE id = ?", (provider_id,)).fetchone()
            if old:
                prev_cfg = json.loads(old["config_json"] or "{}")
        enc_cfg = encrypt_sensitive_config(config or {}, prev_cfg=prev_cfg)
        cfg_json = json.dumps(enc_cfg, ensure_ascii=False)
        if provider_id:
            conn.execute(
                "UPDATE sso_providers SET provider_type = ?, name = ?, enabled = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (pt, name.strip() or SUPPORTED_SSO_TYPES[pt], 1 if enabled else 0, cfg_json, ts, provider_id),
            )
            pid = int(provider_id)
        else:
            cur = conn.execute(
                "INSERT INTO sso_providers (provider_type, name, enabled, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (pt, name.strip() or SUPPORTED_SSO_TYPES[pt], 1 if enabled else 0, cfg_json, ts, ts),
            )
            pid = int(cur.lastrowid)
    for item in list_sso_providers(mask_secrets=True):
        if item["id"] == pid:
            return item
    raise RuntimeError("保存 SSO 提供商失败")


def delete_sso_provider(provider_id: int) -> bool:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM sso_providers WHERE id = ?", (provider_id,))
        return (cur.rowcount or 0) > 0


def _get_provider_raw(provider_id: int) -> dict[str, Any]:
    for item in list_sso_providers(mask_secrets=False):
        if item["id"] == provider_id:
            return item
    raise ValueError(f"SSO 提供商 #{provider_id} 不存在")


def build_authorize_url(provider_id: int, redirect_uri: str = "") -> dict[str, Any]:
    """生成带一次性防 CSRF state 的外部认证跳转链接（锁定服务端 redirect_uri 防开放重定向）。"""
    prov = _get_provider_raw(provider_id)
    if not prov.get("enabled", True):
        raise ValueError(f"SSO 提供商 #{provider_id} 已被禁用")
    cfg = prov["config"] or {}
    auth_url = str(cfg.get("authorize_url") or "").strip()
    if not auth_url:
        defaults = {
            "wecom": "https://open.weixin.qq.com/connect/oauth2/authorize",
            "dingtalk": "https://login.dingtalk.com/oauth2/auth",
            "feishu": "https://open.feishu.cn/open-apis/authen/v1/authorize",
        }
        auth_url = defaults.get(prov["provider_type"], "https://idp.example.com/oauth2/authorize")
    # 锁定服务端配置的 redirect_uri，阻断外部 query 参数篡改导致的开放重定向/授权码劫持
    cfg_redirect = str(cfg.get("redirect_uri") or "").strip()
    req_redirect = str(redirect_uri or "").strip()
    if cfg_redirect:
        if req_redirect and req_redirect != cfg_redirect:
            raise ValueError("安全拦截：SSO redirect_uri 必须与服务端配置严格一致")
        safe_redirect = cfg_redirect
    elif req_redirect:
        pr = urlparse(req_redirect)
        if pr.scheme not in ("http", "https") or not pr.netloc:
            raise ValueError("非法的 SSO redirect_uri")
        safe_redirect = req_redirect
    else:
        safe_redirect = ""
    state = secrets.token_urlsafe(24)
    with _STATE_LOCK:
        _cleanup_states()
        if len(_STATE_CACHE) >= 2048:
            for k in list(_STATE_CACHE.keys())[:512]:
                _STATE_CACHE.pop(k, None)
        _STATE_CACHE[state] = (provider_id, time.time() + 600)
    params = {
        "response_type": "code",
        "client_id": str(cfg.get("client_id") or ""),
        "redirect_uri": safe_redirect,
        "scope": str(cfg.get("scope") or "openid profile email"),
        "state": state,
    }
    sep = "&" if "?" in auth_url else "?"
    return {
        "provider_id": provider_id,
        "provider_type": prov["provider_type"],
        "state": state,
        "authorize_url": f"{auth_url}{sep}{urlencode(params)}",
    }


def exchange_sso_callback(
    provider_id: int,
    code: str,
    state: str,
    *,
    mock_profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """校验 state 并用授权码换取外部用户信息，自动映射本地账号并签发系统 Session。"""
    with _STATE_LOCK:
        _cleanup_states()
        rec = _STATE_CACHE.pop(state, None)
    if not rec or rec[0] != provider_id or rec[1] < time.time():
        raise ValueError("SSO state 无效或已过期，请重新发起登录")

    prov = _get_provider_raw(provider_id)
    if not prov.get("enabled", True):
        raise ValueError(f"SSO 提供商 #{provider_id} 已被禁用")
    cfg = prov["config"] or {}

    if mock_profile is not None:
        import os
        from backend.services.auth_service import get_runtime_mode

        if get_runtime_mode() == "prod" and os.environ.get("REPORT_SSO_ALLOW_MOCK") != "1":
            raise ValueError("生产模式已禁用 SSO mock_profile 模拟登录")
        profile = dict(mock_profile)
    else:
        from backend.services.datasource_service import validate_api_url_ssrf

        token_url = str(cfg.get("token_url") or "").strip()
        userinfo_url = str(cfg.get("userinfo_url") or "").strip()
        if not token_url:
            raise ValueError("SSO 提供商未配置 token_url")
        validate_api_url_ssrf(token_url)
        if userinfo_url:
            validate_api_url_ssrf(userinfo_url)
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            tok_resp = client.post(
                token_url,
                data={
                    "grant_type": "authorization_code",
                    "code": code,
                    "client_id": str(cfg.get("client_id") or ""),
                    "client_secret": str(cfg.get("client_secret") or ""),
                    "redirect_uri": str(cfg.get("redirect_uri") or ""),
                },
                headers={"Accept": "application/json"},
            )
            tok_resp.raise_for_status()
            tok_data = tok_resp.json()
            access_token = tok_data.get("access_token") or ""
            if userinfo_url and access_token:
                u_resp = client.get(userinfo_url, headers={"Authorization": f"Bearer {access_token}"})
                u_resp.raise_for_status()
                profile = u_resp.json()
            else:
                profile = tok_data

    username = str(
        profile.get("preferred_username")
        or profile.get("username")
        or profile.get("userid")
        or profile.get("sub")
        or ""
    ).strip()
    if not username:
        raise ValueError("外部身份提供商未返回有效用户名标识")

    default_role = str(cfg.get("default_role") or "viewer")
    tenant_id = str(cfg.get("tenant_id") or "default")
    ts = now_iso()

    with get_meta_conn() as conn:
        existing = conn.execute("SELECT id, username, role, tenant_id FROM users WHERE username = ?", (username,)).fetchone()
        if existing:
            # 防止外部 IdP 通过同名碰撞直接接管本地超级管理员账号（除非显式开启 allow_admin_binding）
            if existing["role"] == "admin" and not bool(cfg.get("allow_admin_binding")):
                raise ValueError("安全拦截：禁止 SSO 同名自动接管本地管理员账号，请使用独立账号或由管理员显式开启绑定")
            role = existing["role"]
            tenant_id = existing["tenant_id"] or tenant_id
        else:
            role = default_role if default_role in ("designer", "dba", "viewer") else "viewer"
            conn.execute(
                "INSERT INTO users (username, password_hash, role, tenant_id, created_at) VALUES (?, ?, ?, ?, ?)",
                (username, hash_password(secrets.token_hex(16)), role, tenant_id, ts),
            )

    token = sign_session(username=username, role=role, tenant_id=tenant_id)
    return {
        "ok": True,
        "token": token,
        "user": {"username": username, "role": role, "tenant_id": tenant_id, "sso_provider": prov["name"]},
    }
