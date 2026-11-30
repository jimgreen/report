"""轻量级可选 RBAC 安全鉴权、生产只读模式与分享链接密码哈希服务（纯标准库实现）。"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from typing import Any

from backend.db import get_meta_conn, now_iso

# 进程级签名密钥（支持通过环境变量 REPORT_SECRET 持久化）
_SECRET = (os.environ.get("REPORT_SECRET") or "report-local-secret-v3").encode("utf-8")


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


def sign_session(username: str, role: str) -> str:
    """签发无状态轻量化会话令牌。"""
    payload = f"{username}:{role}"
    sig = hmac.new(_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    return f"{payload}:{sig}"


def verify_session(token: str | None) -> dict[str, str] | None:
    if not token or token.count(":") != 2:
        return None
    username, role, sig = token.split(":", 2)
    expected = hmac.new(_SECRET, f"{username}:{role}".encode("utf-8"), hashlib.sha256).hexdigest()[:24]
    if hmac.compare_digest(sig, expected):
        return {"username": username, "role": role}
    return None


def get_runtime_mode() -> str:
    """返回运行模式：dev（默认全功能）或 prod（仅管理员可修改设计）。"""
    return (os.environ.get("REPORT_MODE") or "dev").lower()


def ensure_default_users() -> None:
    """初始化默认本地演示账户（admin / viewer，仅在启用登录演示或运维管理时使用）。"""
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
    return {
        "id": row["id"],
        "username": row["username"],
        "role": row["role"],
        "display_name": row["display_name"],
        "token": sign_session(row["username"], row["role"]),
    }
