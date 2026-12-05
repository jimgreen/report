"""轻量级企业安全鉴权服务（纯标准库实现）：
- V2 带过期时间与服务端吊销的 HMAC 会话令牌（兼容旧 3/4 段令牌）
- 登录失败滑动窗口防爆破限流
- 数据源敏感凭据静态认证加密（enc:v1:）与 API 脱敏
- 资源级访问控制（ACL）与数据集行级权限（RLS）
- 一次性短效嵌入免登票据（Embed Ticket）
"""

from __future__ import annotations

import base64
from collections import deque
from contextvars import ContextVar, Token
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from typing import Any

from backend.db import get_meta_conn, now_iso

_DEFAULT_SECRET = "report-local-secret-v3"
_ENC_PREFIX = "enc:v1:"
_MASK_VALUE = "******"
_SENSITIVE_KEY_WORDS = (
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "access_key",
    "accesskey",
    "private_key",
    "privatekey",
    "authorization",
)

# 登录失败滑动窗口防爆破记录
_LOGIN_FAIL_LOCK = threading.Lock()
_LOGIN_FAIL_LOG: dict[str, deque[float]] = {}

# 每请求上下文（供 SQL 系统变量 :sys_user/:sys_role/:sys_tenant/:sys_lang、多租户隔离与 ACL/RLS 读取）
CURRENT_USER_CTX: ContextVar[dict[str, str]] = ContextVar(
    "report_current_user_ctx",
    default={"username": "anonymous", "role": "viewer", "tenant_id": "default", "lang": "zh-CN"},
)


_PROD_EPHEMERAL_SECRET: bytes | None = None
_PROD_SECRET_WARNED = False


def _get_secret() -> bytes:
    """动态读取签名与加密密钥；生产模式未配置 REPORT_SECRET 时绝不回落硬编码默认密钥。"""
    global _PROD_EPHEMERAL_SECRET, _PROD_SECRET_WARNED
    env_sec = (os.environ.get("REPORT_SECRET") or "").strip()
    if env_sec:
        return env_sec.encode("utf-8")
    if get_runtime_mode() == "prod":
        if str(os.environ.get("REPORT_STRICT_SECRET") or "").strip().lower() in ("1", "true", "yes"):
            raise RuntimeError("生产模式已启用 REPORT_STRICT_SECRET=1，必须配置强环境变量 REPORT_SECRET")
        if _PROD_EPHEMERAL_SECRET is None:
            # 尝试在元库同目录持久化随机密钥（跨重启保持历史 enc:v1: 可解密）
            key_bytes: bytes | None = None
            try:
                from pathlib import Path
                from backend.db import get_meta_db_path
                kf = Path(get_meta_db_path()).resolve().parent / ".report_secret.key"
                if kf.exists():
                    raw_k = kf.read_text(encoding="utf-8").strip()
                    if len(raw_k) >= 32:
                        key_bytes = raw_k.encode("utf-8")
                if key_bytes is None:
                    gen_k = secrets.token_hex(32)
                    kf.parent.mkdir(parents=True, exist_ok=True)
                    kf.write_text(gen_k, encoding="utf-8")
                    try:
                        os.chmod(kf, 0o600)
                    except Exception:
                        pass
                    key_bytes = gen_k.encode("utf-8")
            except Exception:
                key_bytes = secrets.token_hex(32).encode("utf-8")
            _PROD_EPHEMERAL_SECRET = key_bytes
            if not _PROD_SECRET_WARNED:
                _PROD_SECRET_WARNED = True
                import logging
                logging.getLogger("report.security").warning(
                    "REPORT_MODE=prod 未配置 REPORT_SECRET，已自动生成并持久化随机密钥，建议在生产环境显式配置 REPORT_SECRET。"
                )
        return _PROD_EPHEMERAL_SECRET
    return _DEFAULT_SECRET.encode("utf-8")


def get_secret_security_status() -> dict[str, Any]:
    """返回当前密钥安全态势，供系统诊断与生产模式合规提醒。"""
    env_sec = (os.environ.get("REPORT_SECRET") or "").strip()
    configured = bool(env_sec)
    persisted_rand = False
    if not configured and get_runtime_mode() == "prod":
        try:
            from pathlib import Path
            from backend.db import get_meta_db_path
            kf = Path(get_meta_db_path()).resolve().parent / ".report_secret.key"
            persisted_rand = kf.is_file() or _PROD_EPHEMERAL_SECRET is not None
        except Exception:
            persisted_rand = _PROD_EPHEMERAL_SECRET is not None
    is_weak = (not configured and not persisted_rand) or env_sec == _DEFAULT_SECRET
    return {
        "custom_secret_configured": configured,
        "using_default_secret": is_weak,
        "secret_source": "env" if configured else ("persisted_random_file" if persisted_rand else "default_dev"),
        "runtime_mode": get_runtime_mode(),
        "saas_mode": get_saas_mode(),
        "token_ttl_sec": get_token_ttl_sec(),
    }


def get_token_ttl_sec() -> int:
    """返回会话令牌有效期（秒），默认 24 小时。"""
    try:
        return max(60, int(os.environ.get("REPORT_TOKEN_TTL_SEC") or "86400"))
    except ValueError:
        return 86400


def get_current_user_ctx() -> dict[str, str]:
    """返回当前请求用户上下文快照。"""
    return dict(CURRENT_USER_CTX.get())


def set_current_user_ctx(ctx: dict[str, str]) -> Token[dict[str, str]]:
    """设置当前请求用户上下文并返回复位 Token。"""
    clean = {
        "username": str(ctx.get("username") or "anonymous"),
        "role": str(ctx.get("role") or "viewer"),
        "tenant_id": str(ctx.get("tenant_id") or "default"),
        "lang": str(ctx.get("lang") or "zh-CN"),
    }
    return CURRENT_USER_CTX.set(clean)


def reset_current_user_ctx(tok: Token[dict[str, str]]) -> None:
    """请求结束时复位用户上下文，防止协程间串号。"""
    CURRENT_USER_CTX.reset(tok)


def get_saas_mode() -> str:
    """多租户数据隔离模式：none（默认共享）| tenant（按租户隔离）| owner（按创建人隔离）。"""
    mode = (os.environ.get("REPORT_SAAS_MODE") or "none").strip().lower()
    return mode if mode in ("none", "tenant", "owner") else "none"


def hash_password(password: str) -> str:
    """使用 PBKDF2-HMAC-SHA256 生成带随机盐的密码哈希。"""
    salt = secrets.token_hex(12)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
    return f"{salt}${dk}"


def verify_password(password: str, stored_hash: str) -> bool:
    """校验明文密码与存储哈希是否匹配（空哈希一律拒绝）。"""
    if not stored_hash or "$" not in stored_hash:
        return False
    salt, expected = stored_hash.split("$", 1)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
    return hmac.compare_digest(dk, expected)


# ======================== 1. 数据源凭据静态认证加密与脱敏 ========================


def _is_sensitive_key(key: str) -> bool:
    low = str(key or "").strip().lower()
    return any(w in low for w in _SENSITIVE_KEY_WORDS)


def _derive_enc_keys(nonce: bytes) -> tuple[bytes, bytes]:
    """从主密钥与随机盐派生加密流密钥与 MAC 认证密钥。"""
    secret = _get_secret()
    enc_key = hashlib.sha256(secret + b"|enc|" + nonce).digest()
    mac_key = hashlib.sha256(secret + b"|mac|" + nonce).digest()
    return enc_key, mac_key


def _xor_keystream(data: bytes, enc_key: bytes, nonce: bytes) -> bytes:
    """基于 SHA-256 CTR 模式生成密钥流并异或加/解密。"""
    out = bytearray(len(data))
    counter = 0
    pos = 0
    while pos < len(data):
        block = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest()
        n = min(len(block), len(data) - pos)
        for i in range(n):
            out[pos + i] = data[pos + i] ^ block[i]
        pos += n
        counter += 1
    return bytes(out)


def encrypt_secret_value(plaintext: str) -> str:
    """使用纯标准库 Encrypt-then-MAC 方案加密敏感明文，返回 enc:v1: 前缀密文。"""
    s = str(plaintext)
    if not s or s.startswith(_ENC_PREFIX):
        return s
    # 允许 ${ENV_VAR} 占位符保持明文以便运行时解析环境变量
    if s.startswith("${") and s.endswith("}"):
        return s
    nonce = secrets.token_bytes(16)
    enc_key, mac_key = _derive_enc_keys(nonce)
    ct = _xor_keystream(s.encode("utf-8"), enc_key, nonce)
    mac = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
    blob = base64.urlsafe_b64encode(nonce + ct + mac).decode("ascii")
    return f"{_ENC_PREFIX}{blob}"


def decrypt_secret_value(value: str) -> str:
    """透明解密 enc:v1: 密文；非密文或校验失败时安全回退原值。"""
    if not isinstance(value, str) or not value.startswith(_ENC_PREFIX):
        return value
    raw_b64 = value[len(_ENC_PREFIX) :]
    try:
        raw = base64.urlsafe_b64decode(raw_b64.encode("ascii"))
        if len(raw) < 32:
            return value
        nonce, ct, mac = raw[:16], raw[16:-16], raw[-16:]
        enc_key, mac_key = _derive_enc_keys(nonce)
        expected_mac = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
        if not hmac.compare_digest(mac, expected_mac):
            return value
        return _xor_keystream(ct, enc_key, nonce).decode("utf-8")
    except Exception:
        return value


def encrypt_sensitive_config(cfg: Any, prev_cfg: Any = None) -> Any:
    """递归加密数据源配置字典中的敏感字段；若传入脱敏占位符 ****** 则保留原密文。"""
    if isinstance(cfg, dict):
        prev_d = prev_cfg if isinstance(prev_cfg, dict) else {}
        out: dict[str, Any] = {}
        for k, v in cfg.items():
            if _is_sensitive_key(k) and isinstance(v, str):
                if v == _MASK_VALUE and isinstance(prev_d.get(k), str):
                    out[k] = prev_d[k]
                else:
                    out[k] = encrypt_secret_value(v) if v else ""
            else:
                out[k] = encrypt_sensitive_config(v, prev_d.get(k))
        return out
    if isinstance(cfg, list):
        return [encrypt_sensitive_config(x) for x in cfg]
    return cfg


def decrypt_sensitive_config(cfg: Any) -> Any:
    """递归透明解密配置中的 enc:v1: 敏感密文。"""
    if isinstance(cfg, str):
        return decrypt_secret_value(cfg) if cfg.startswith(_ENC_PREFIX) else cfg
    if isinstance(cfg, dict):
        return {k: decrypt_sensitive_config(v) for k, v in cfg.items()}
    if isinstance(cfg, list):
        return [decrypt_sensitive_config(x) for x in cfg]
    return cfg


def mask_sensitive_config(cfg: Any) -> Any:
    """返回前端前自动脱敏配置中的敏感凭据字段，防止密文/明文外泄。"""
    if isinstance(cfg, dict):
        out: dict[str, Any] = {}
        for k, v in cfg.items():
            if _is_sensitive_key(k) and isinstance(v, str) and v.strip():
                if v.startswith("${") and v.endswith("}"):
                    out[k] = v
                else:
                    out[k] = _MASK_VALUE
            else:
                out[k] = mask_sensitive_config(v)
        return out
    if isinstance(cfg, list):
        return [mask_sensitive_config(x) for x in cfg]
    return cfg


# ======================== 2. V2 会话令牌（过期 + 吊销）与登录限流 ========================


def _is_token_revoked(jti: str) -> bool:
    if not jti:
        return False
    try:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT 1 FROM revoked_tokens WHERE jti = ?", (jti,)).fetchone()
        return row is not None
    except Exception:
        # Fail-Closed：吊销表查询异常时视为已吊销，防止被吊销会话在库异常期间继续通行
        return True


_VALID_ROLES = frozenset({"admin", "dba", "designer", "viewer", "operator"})
_SCOPE_FMT_RE = re.compile(r"^(report|dashboard|document|portal):(\d+)$")
_JTI_HEX_RE = re.compile(r"^[0-9a-f]{16}$")


def sign_session(
    username: str,
    role: str,
    tenant_id: str = "default",
    ttl_sec: int | None = None,
    *,
    scope: str = "",
) -> str:
    """签发 V2 会话令牌（对 username/tenant_id 编码杜绝冒号字段错位提权，支持可选嵌入作用域 scope）。"""
    from urllib.parse import quote as _q

    u_enc = _q(str(username or "").strip(), safe="@._-")
    r_clean = str(role or "viewer").strip().lower()
    if r_clean not in _VALID_ROLES:
        r_clean = "viewer"
    tid_enc = _q(str(tenant_id or "default").strip() or "default", safe="@._-")
    ttl = get_token_ttl_sec() if ttl_sec is None else max(1, int(ttl_sec))
    exp = int(time.time()) + ttl
    jti = secrets.token_hex(8)
    sc_s = str(scope or "").strip().lower()
    if sc_s:
        m_sc = _SCOPE_FMT_RE.match(sc_s)
        if not m_sc:
            raise ValueError(f"非法的嵌入作用域格式: {sc_s}")
        sc_tok = f"sc|{m_sc.group(1)}|{m_sc.group(2)}"
        payload = f"{u_enc}:{r_clean}:{tid_enc}:{exp}:{jti}:{sc_tok}"
    else:
        payload = f"{u_enc}:{r_clean}:{tid_enc}:{exp}:{jti}"
    sig = hmac.new(_get_secret(), payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{payload}:{sig}"


def verify_session(token: str | None) -> dict[str, Any] | None:
    """校验会话令牌（支持 V2 6/7 段令牌并严格防冒号错位，向后兼容历史 3/4 段令牌）。"""
    from urllib.parse import unquote as _unq

    if not token:
        return None
    parts = token.split(":")
    secret = _get_secret()
    if len(parts) in (6, 7):
        if len(parts) == 7:
            u_raw, role, tid_raw, exp_s, jti, sc_raw, sig = parts
            if not sc_raw.startswith("sc|"):
                return None
            sc_parts = sc_raw.split("|")
            if len(sc_parts) != 3 or not _SCOPE_FMT_RE.match(f"{sc_parts[1]}:{sc_parts[2]}"):
                return None
            payload = f"{u_raw}:{role}:{tid_raw}:{exp_s}:{jti}:{sc_raw}"
            scope = f"{sc_parts[1]}:{sc_parts[2]}"
        else:
            u_raw, role, tid_raw, exp_s, jti, sig = parts
            payload = f"{u_raw}:{role}:{tid_raw}:{exp_s}:{jti}"
            scope = ""
        if role not in _VALID_ROLES or not _JTI_HEX_RE.match(jti):
            return None
        expected = hmac.new(secret, payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        if not hmac.compare_digest(sig, expected):
            return None
        try:
            exp = int(exp_s)
        except ValueError:
            return None
        if exp < int(time.time()):
            return None
        if _is_token_revoked(jti):
            return None
        res_sess: dict[str, Any] = {
            "username": _unq(u_raw),
            "role": role,
            "tenant_id": _unq(tid_raw),
            "exp": exp,
            "jti": jti,
        }
        if scope:
            res_sess["scope"] = scope
        return res_sess
    # 生产模式默认拒绝无 exp/jti 的历史 3/4 段不可吊销令牌（除非显式设置 REPORT_ALLOW_LEGACY_TOKEN=1）
    if get_runtime_mode() == "prod" and str(os.environ.get("REPORT_ALLOW_LEGACY_TOKEN") or "").strip() != "1":
        return None
    if len(parts) == 4:
        username, role, tenant_id, sig = parts
        expected = hmac.new(secret, f"{username}:{role}:{tenant_id}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        if hmac.compare_digest(sig, expected):
            return {"username": username, "role": role, "tenant_id": tenant_id}
        return None
    if len(parts) == 3:
        username, role, sig = parts
        expected = hmac.new(secret, f"{username}:{role}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        if hmac.compare_digest(sig, expected):
            return {"username": username, "role": role, "tenant_id": "default"}
    return None


def revoke_session(token: str | None) -> bool:
    """将 V2 会话令牌加入服务端吊销表，登出或踢人后立即失效。"""
    sess = verify_session(token)
    if not sess:
        return False
    jti = str(sess.get("jti") or "")
    if not jti:
        return False
    now_ts = int(time.time())
    with get_meta_conn() as conn:
        conn.execute("DELETE FROM revoked_tokens WHERE expires_at > 0 AND expires_at < ?", (now_ts,))
        conn.execute(
            "INSERT OR REPLACE INTO revoked_tokens (jti, username, expires_at, revoked_at) VALUES (?, ?, ?, ?)",
            (jti, sess["username"], int(sess.get("exp") or now_ts + 3600), now_iso()),
        )
    return True


def check_login_rate_limit(key: str) -> tuple[bool, int]:
    """检查登录失败滑动窗口限流，返回 (是否允许, 剩余冷却秒数)。"""
    try:
        max_attempts = max(3, int(os.environ.get("REPORT_LOGIN_MAX_ATTEMPTS") or "10"))
        window_sec = max(10, int(os.environ.get("REPORT_LOGIN_WINDOW_SEC") or "300"))
    except ValueError:
        max_attempts, window_sec = 10, 300
    now_ts = time.time()
    with _LOGIN_FAIL_LOCK:
        dq = _LOGIN_FAIL_LOG.get(key)
        if not dq:
            return True, 0
        while dq and now_ts - dq[0] > window_sec:
            dq.popleft()
        if len(dq) >= max_attempts:
            retry_after = max(1, int(window_sec - (now_ts - dq[0])))
            return False, retry_after
        return True, 0


def record_login_failure(key: str) -> None:
    """记录一次登录失败时间戳，并对内存字典执行容量上限淘汰。"""
    now_ts = time.time()
    with _LOGIN_FAIL_LOCK:
        if len(_LOGIN_FAIL_LOG) > 2048:
            cutoff = now_ts - 600
            stale = [k for k, v in _LOGIN_FAIL_LOG.items() if not v or v[-1] < cutoff]
            for k in stale:
                _LOGIN_FAIL_LOG.pop(k, None)
            if len(_LOGIN_FAIL_LOG) > 2048:
                for k in list(_LOGIN_FAIL_LOG.keys())[:512]:
                    _LOGIN_FAIL_LOG.pop(k, None)
        dq = _LOGIN_FAIL_LOG.setdefault(key, deque(maxlen=64))
        dq.append(now_ts)


def clear_login_failures(key: str) -> None:
    """登录成功后清空该账号/IP 的失败计数。"""
    with _LOGIN_FAIL_LOCK:
        _LOGIN_FAIL_LOG.pop(key, None)


# ======================== 3. 资源级 ACL 与数据集行级权限（RLS） ========================

_PERM_RANK = {"deny": -1, "view": 1, "export": 2, "edit": 3}


def check_resource_acl(
    resource_type: str,
    resource_id: int,
    required: str = "view",
    user_ctx: dict[str, Any] | None = None,
) -> bool:
    """校验资源级 ACL：未配置规则时默认放行，admin 豁免，显式 deny 优先拒绝。"""
    ctx = user_ctx or get_current_user_ctx()
    if str(ctx.get("role") or "") == "admin":
        return True
    try:
        with get_meta_conn() as conn:
            rules = [
                dict(r)
                for r in conn.execute(
                    "SELECT principal_type, principal_id, permission FROM resource_acls WHERE resource_type = ? AND resource_id = ?",
                    (resource_type, int(resource_id)),
                ).fetchall()
            ]
    except Exception:
        # Fail-Closed：ACL 查询异常时拒绝访问
        return False
    if not rules:
        return True

    uname = str(ctx.get("username") or "anonymous")
    role = str(ctx.get("role") or "viewer")
    tenant = str(ctx.get("tenant_id") or "default")
    req_rank = _PERM_RANK.get(required, 1)

    matched_ranks: list[int] = []
    for r in rules:
        pt = str(r.get("principal_type") or "").lower()
        pid = str(r.get("principal_id") or "")
        hit = (
            (pt == "user" and pid == uname)
            or (pt == "role" and (pid == role or pid == "*"))
            or (pt == "tenant" and pid == tenant)
        )
        if not hit:
            continue
        perm = str(r.get("permission") or "view").lower()
        if perm == "deny":
            return False
        matched_ranks.append(_PERM_RANK.get(perm, 0))

    if not matched_ranks:
        return False
    return max(matched_ranks) >= req_rank


def has_dataset_rls_rules(dataset_code: str) -> bool:
    """判断指定数据集是否配置了启用的行级权限（RLS）规则。"""
    if not dataset_code:
        return False
    try:
        with get_meta_conn() as conn:
            row = conn.execute(
                "SELECT 1 FROM dataset_rls_rules WHERE dataset_code = ? AND enabled = 1 LIMIT 1",
                (dataset_code,),
            ).fetchone()
        return row is not None
    except Exception:
        # Fail-Closed：异常时视为存在 RLS 规则，强制缓存按用户维度隔离
        return True


def _resolve_rls_value(expr: str, ctx: dict[str, Any]) -> str:
    s = str(expr or "").strip()
    repls = {
        ":sys_user": str(ctx.get("username") or "anonymous"),
        ":sys_role": str(ctx.get("role") or "viewer"),
        ":sys_tenant": str(ctx.get("tenant_id") or "default"),
        ":sys_lang": str(ctx.get("lang") or "zh-CN"),
    }
    for k, v in repls.items():
        if k in s:
            s = s.replace(k, v)
    return s


def apply_dataset_rls_rows(
    dataset_code: str,
    rows: list[dict[str, Any]],
    user_ctx: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """对查询结果集应用数据集行级权限（RLS）过滤，admin 角色自动豁免。"""
    if not dataset_code or not rows:
        return rows
    ctx = user_ctx or get_current_user_ctx()
    role = str(ctx.get("role") or "viewer")
    if role == "admin":
        return rows
    try:
        with get_meta_conn() as conn:
            rules = [
                dict(r)
                for r in conn.execute(
                    "SELECT role_match, field_name, operator, value_expr FROM dataset_rls_rules WHERE dataset_code = ? AND enabled = 1 ORDER BY id",
                    (dataset_code,),
                ).fetchall()
            ]
    except Exception:
        # Fail-Closed：RLS 规则查询异常时不放行未过滤全量数据
        return []
    if not rules:
        return rows

    active_rules = [
        r for r in rules
        if str(r.get("role_match") or "*").strip() in ("*", role)
        or role in {x.strip() for x in str(r.get("role_match") or "").split(",") if x.strip()}
    ]
    if not active_rules:
        return rows

    filtered: list[dict[str, Any]] = []
    for row in rows:
        ok = True
        lower_key_map = {str(k).lower(): k for k in row.keys()}
        for rule in active_rules:
            fld = str(rule.get("field_name") or "").strip()
            if not fld:
                continue
            real_key = fld if fld in row else lower_key_map.get(fld.lower())
            if real_key is None:
                # Fail-Closed：启用 RLS 规则但结果行缺少目标列时剔除该行，防止绕过
                ok = False
                break
            op = str(rule.get("operator") or "=").strip().lower()
            target = _resolve_rls_value(str(rule.get("value_expr") or ""), ctx)
            cell_s = "" if row.get(real_key) is None else str(row.get(real_key)).strip()
            if op in ("=", "==", "eq"):
                if cell_s != target:
                    ok = False
            elif op in ("!=", "<>", "ne"):
                if cell_s == target:
                    ok = False
            elif op == "in":
                vals = {x.strip() for x in target.split(",") if x.strip()}
                if cell_s not in vals:
                    ok = False
            elif op == "not_in":
                vals = {x.strip() for x in target.split(",") if x.strip()}
                if cell_s in vals:
                    ok = False
            elif op == "contains":
                if target not in cell_s:
                    ok = False
            elif op == "startswith":
                if not cell_s.startswith(target):
                    ok = False
            if not ok:
                break
        if ok:
            filtered.append(row)
    return filtered


# ======================== 4. 一次性短效嵌入免登票据（Embed Ticket） ========================


def issue_embed_ticket(
    username: str,
    role: str,
    tenant_id: str = "default",
    *,
    target_type: str = "",
    target_id: int = 0,
    params: dict[str, Any] | None = None,
    ttl_sec: int = 300,
    max_uses: int = 1,
) -> dict[str, Any]:
    """签发短期、限定次数与目标资源的嵌入免登票据，避免前端 URL 暴露长期 Token。"""
    ticket = f"tkt_{secrets.token_urlsafe(24)}"
    now_ts = int(time.time())
    exp = now_ts + max(30, min(int(ttl_sec), 86400))
    uses = max(1, min(int(max_uses), 100))
    ts = now_iso()
    with get_meta_conn() as conn:
        conn.execute("DELETE FROM embed_tickets WHERE expires_at < ?", (now_ts,))
        conn.execute(
            """
            INSERT INTO embed_tickets (
                ticket, username, role, tenant_id, target_type, target_id,
                params_json, expires_at, max_uses, used_count, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                ticket,
                username,
                role,
                tenant_id or "default",
                target_type or "",
                int(target_id or 0),
                json.dumps(params or {}, ensure_ascii=False),
                exp,
                uses,
                ts,
            ),
        )
    return {
        "ticket": ticket,
        "expires_at": exp,
        "ttl_sec": exp - now_ts,
        "max_uses": uses,
        "target_type": target_type,
        "target_id": int(target_id or 0),
    }


def consume_embed_ticket(ticket: str, *, peek_only: bool = False) -> dict[str, Any] | None:
    """核销嵌入免登票据并返回短期会话信息与签发的新短期 Token。"""
    t = str(ticket or "").strip()
    if not t:
        return None
    now_ts = int(time.time())
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM embed_tickets WHERE ticket = ?", (t,)).fetchone()
        if not row:
            return None
        if int(row["expires_at"]) < now_ts or int(row["used_count"]) >= int(row["max_uses"]):
            return None
        if not peek_only:
            cur = conn.execute(
                "UPDATE embed_tickets SET used_count = used_count + 1 "
                "WHERE ticket = ? AND used_count < max_uses AND expires_at >= ?",
                (t, now_ts),
            )
            if (cur.rowcount or 0) != 1:
                return None
    remain = max(60, int(row["expires_at"]) - now_ts)
    tt = str(row["target_type"] or "").strip().lower()
    tid_int = int(row["target_id"] or 0)
    emb_scope = f"{tt}:{tid_int}" if (tt and tid_int > 0) else ""
    eff_role = "viewer" if emb_scope else str(row["role"] or "viewer").strip().lower()
    sess_token = sign_session(
        row["username"],
        eff_role,
        row["tenant_id"] or "default",
        ttl_sec=remain,
        scope=emb_scope,
    )
    return {
        "username": row["username"],
        "role": eff_role,
        "tenant_id": row["tenant_id"] or "default",
        "target_type": row["target_type"],
        "target_id": tid_int,
        "scope": emb_scope,
        "params": json.loads(row["params_json"] or "{}"),
        "expires_at": int(row["expires_at"]),
        "token": sess_token,
    }


# ======================== 5. 运行模式与本地用户认证 ========================


def get_runtime_mode() -> str:
    """返回运行模式：dev（默认全功能）或 prod（仅管理员/设计员可修改设计）。"""
    return (os.environ.get("REPORT_MODE") or "dev").lower()


def ensure_default_users() -> None:
    """初始化默认本地演示账户（admin / viewer，支持 admin/designer/dba/viewer 细粒度角色）。"""
    with get_meta_conn() as conn:
        cnt = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if cnt > 0:
            return
        ts = now_iso()
        conn.executemany(
            "INSERT INTO users (username, password_hash, role, display_name, created_at) VALUES (?, ?, ?, ?, ?)",
            [
                ("admin", hash_password("admin123"), "admin", "系统管理员", ts),
                ("viewer", hash_password("viewer123"), "viewer", "只读查看员", ts),
            ],
        )


def authenticate_user(username: str, password: str) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not verify_password(password, row["password_hash"]):
        return None
    tenant_id = row["tenant_id"] if "tenant_id" in row.keys() and row["tenant_id"] else "default"
    return {
        "id": row["id"],
        "username": row["username"],
        "role": row["role"],
        "tenant_id": tenant_id,
        "display_name": row["display_name"],
        "token": sign_session(row["username"], row["role"], tenant_id),
    }
