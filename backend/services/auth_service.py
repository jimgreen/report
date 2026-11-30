"""轻量级可选 RBAC 安全鉴权、多租户上下文、生产只读模式与分享链接密码哈希服务（纯标准库实现）。"""

from __future__ import annotations

from contextvars import ContextVar, Token
import hashlib
import hmac
import os
import secrets
from typing import Any

from backend.db import get_meta_conn, now_iso

# 进程级签名密钥（支持通过环境变量 REPORT_SECRET 持久化）
_SECRET = (os.environ.get("REPORT_SECRET") or "report-local-secret-v3").encode("utf-8")

# 每请求上下文（供 SQL 系统变量 :sys_user/:sys_role/:sys_tenant/:sys_lang 与多租户隔离读取）
CURRENT_USER_CTX: ContextVar[dict[str, str]] = ContextVar(
    "report_current_user_ctx",
    default={"username": "anonymous", "role": "viewer", "tenant_id": "default", "lang": "zh-CN"},
)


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
    """校验明文密码与存储哈希是否匹配。"""
    if not stored_hash:
        return True
    if "$" not in stored_hash:
        return False
    salt, expected = stored_hash.split("$", 1)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000).hex()
    return hmac.compare_digest(dk, expected)


def sign_session(username: str, role: str, tenant_id: str = "default") -> str:
    """签发无状态轻量化会话令牌（含租户标识，兼容旧 3 段令牌校验）。"""
    tid = str(tenant_id or "default").strip() or "default"
    payload = f"{username}:{role}:{tid}"
    sig = hmac.new(_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{payload}:{sig}"


def verify_session(token: str | None) -> dict[str, str] | None:
    if not token:
        return None
    parts = token.split(":")
    if len(parts) == 4:
        username, role, tenant_id, sig = parts
        expected = hmac.new(_SECRET, f"{username}:{role}:{tenant_id}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        if hmac.compare_digest(sig, expected):
            return {"username": username, "role": role, "tenant_id": tenant_id}
        return None
    if len(parts) == 3:
        username, role, sig = parts
        expected = hmac.new(_SECRET, f"{username}:{role}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
        if hmac.compare_digest(sig, expected):
            return {"username": username, "role": role, "tenant_id": "default"}
    return None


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
