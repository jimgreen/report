"""Report 标准 MCP Server 命令行入口（支持本地 STDIO 直连与 Streamable HTTP 代理桥接双模）。

用法：
1. 本地直连（不依赖 Web 进程）：
   python scripts/run_mcp.py
2. 桥接运行中的 Report Streamable HTTP 服务（推荐，共享实时会话与缓存）：
   python scripts/run_mcp.py --url http://127.0.0.1:18085/mcp [--token <ACCESS_TOKEN>]
"""

from __future__ import annotations

import argparse
import contextlib
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _write_stdout_json(obj: Any) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def _is_meta_db_ready() -> bool:
    """快速探测元数据库是否已初始化就绪，避免 STDIO 每次启动重复导入 FastAPI 与全量 seed。"""
    import sqlite3
    from backend.db import get_meta_db_path, get_meta_db_url

    if get_meta_db_url():
        return False
    db_fp = get_meta_db_path()
    if not db_fp.is_file() or db_fp.stat().st_size < 4096:
        return False
    try:
        conn = sqlite3.connect(str(db_fp), timeout=5.0)
        try:
            rows = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('datasets','dashboards','web_sites')"
                ).fetchall()
            }
            return len(rows) == 3
        finally:
            conn.close()
    except Exception:
        return False


def _run_local_stdio() -> None:
    """本地直连模式：初始化期间屏蔽 stdout 杂讯，严格遵循 JSON-RPC 2.0 Notification 规范。"""
    with contextlib.redirect_stdout(sys.stderr):
        if not _is_meta_db_ready():
            from backend.main import bootstrap_storage

            bootstrap_storage()
        from backend.db import close_cached_meta_conns, flush_audit_logs
        from backend.services.mcp_server import handle_mcp_http_payload

    try:
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
            except Exception as exc:
                _write_stdout_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}})
                continue
            try:
                with contextlib.redirect_stdout(sys.stderr):
                    resp_body, _is_init, _is_batch = handle_mcp_http_payload(req)
            except Exception as exc:
                req_id = req.get("id") if isinstance(req, dict) else None
                _write_stdout_json({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32600, "message": str(exc)}})
                continue
            # 纯 Notification（如 notifications/initialized）无响应，禁止向 stdout 输出
            if resp_body is not None:
                _write_stdout_json(resp_body)
    finally:
        flush_audit_logs(1.0)
        close_cached_meta_conns()


def _run_http_bridge(endpoint_url: str, token: str = "") -> None:
    """Streamable HTTP 桥接模式：将本地 stdin JSON-RPC 转发至远端 /mcp 或 /api/mcp。"""
    session_id = ""
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req_obj = json.loads(raw)
        except Exception as exc:
            _write_stdout_json({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}})
            continue

        proto_ver = "2026-07-28"
        if isinstance(req_obj, dict):
            params = req_obj.get("params")
            if isinstance(params, dict):
                meta = params.get("_meta")
                if isinstance(meta, dict):
                    mv = meta.get("io.modelcontextprotocol/protocolVersion")
                    if isinstance(mv, str) and mv.strip():
                        proto_ver = mv.strip()

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": proto_ver,
        }
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        if token:
            headers["Authorization"] = f"Bearer {token}"

        http_req = urllib.request.Request(
            endpoint_url,
            data=raw.encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(http_req, timeout=120) as resp:
                new_sid = resp.headers.get("Mcp-Session-Id") or resp.headers.get("mcp-session-id")
                if new_sid:
                    session_id = new_sid.strip()
                if resp.status == 202:
                    continue
                body = resp.read().decode("utf-8", errors="replace").strip()
                if not body:
                    continue
                ctype = (resp.headers.get("Content-Type") or "").lower()
                if "text/event-stream" in ctype:
                    for ev_line in body.splitlines():
                        if ev_line.startswith("data:"):
                            payload_str = ev_line[5:].strip()
                            if payload_str:
                                _write_stdout_json(json.loads(payload_str))
                else:
                    _write_stdout_json(json.loads(body))
        except urllib.error.HTTPError as exc:
            req_id = req_obj.get("id") if isinstance(req_obj, dict) else None
            err_body = exc.read().decode("utf-8", errors="replace")
            _write_stdout_json(
                {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32000, "message": f"HTTP {exc.code}: {err_body}"}}
            )
        except Exception as exc:
            req_id = req_obj.get("id") if isinstance(req_obj, dict) else None
            _write_stdout_json({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32000, "message": str(exc)}})


def main(argv: list[str] | None = None) -> None:
    import config as app_config

    default_http_url = f"http://{app_config.get_host()}:{app_config.get_port('web')}/mcp"
    parser = argparse.ArgumentParser(description="Report 平台标准 MCP Server（STDIO / Streamable HTTP 桥接）")
    app_config.add_workspace_scene_args(parser)
    parser.add_argument("--url", default="", help=f"可选：远端 Streamable HTTP 端点（如 {default_http_url}）")
    parser.add_argument("--token", default="", help="可选：生产模式 Bearer Access Token")
    args = parser.parse_args(argv)
    eff = app_config.apply_cli_overrides(args)
    if str(eff["workspace_dir"]) not in sys.path:
        sys.path.insert(0, str(eff["workspace_dir"]))
    if args.url.strip():
        _run_http_bridge(args.url.strip(), token=args.token.strip())
    else:
        _run_local_stdio()


if __name__ == "__main__":
    main()
