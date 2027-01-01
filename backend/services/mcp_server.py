"""标准 MCP（Model Context Protocol, JSON-RPC 2.0）全功能服务端实现。

核心特性：
1. 传输协议：统一支持 Streamable HTTP（POST/GET/DELETE /mcp 与 /api/mcp）及本地 STDIO（scripts/run_mcp.py）。
2. 标准能力：完整实现 initialize（版本协商）、notifications/initialized、ping、
   tools/list、tools/call、resources/list、resources/templates/list、resources/read、
   prompts/list、prompts/get。
3. 命名与安全：通过统一适配层 McpToolRegistry 按模块自动添加 `<module>_<action>` 前缀，
   声明标准 MCP annotations 与风险分级（safe / write / high_risk）；所有高危写库与控机工具
   均在描述中显式标注 `[高危·...]` 且强制要求 `confirm=true` 二次确认，并支持
   `REPORT_MCP_READONLY=1` 全局只读开关、生产模式角色校验与全量调用审计。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from backend.db import (
    PROJECT_ROOT,
    enqueue_audit_log,
    flush_audit_logs,
    get_meta_conn,
    get_meta_storage_info,
    get_uploads_dir,
    now_iso,
)
from backend.services.action_service import (
    execute_action_command,
    execute_dataset_writeback,
    execute_db_mutate,
    list_action_commands,
    list_action_jobs,
    rollback_dataset_writeback,
)
from backend.services.auth_service import get_current_user_ctx, get_runtime_mode
from backend.services.cache_service import query_cache
from backend.services.datasource_service import (
    execute_dataset_by_code,
    execute_datasets_parallel,
    get_slow_queries,
    inspect_datasource_schema,
    list_supported_datasource_types,
    test_datasource_connection,
    validate_readonly_sql,
)
from backend.services.diff_service import compute_version_diff
from backend.services.doc_shapes_catalog import DOC_SHAPES_FLAT, DOC_SHAPES_GROUPS
from backend.services.document_engine import render_document
from backend.services.document_export import (
    export_document_to_doc,
    export_document_to_docx,
    export_document_to_html,
    export_document_to_pdf,
    export_document_to_wps,
)
from backend.services.edge_sync_service import (
    get_edge_sync_overview,
    list_edge_nodes,
    list_edge_outbox,
    list_edge_sync_logs,
    pull_hq_templates_to_edge,
    set_edge_network_mode,
    sync_edge_node_now,
)
from backend.services.export_service import (
    export_report_to_csv,
    export_report_to_docx,
    export_report_to_html,
    export_report_to_json,
    export_report_to_pdf,
    export_report_to_xlsx,
)
from backend.services.formula_engine import FormulaEvaluator
from backend.services.model_service import inspect_schema_drift
from backend.services.nl_modeling_service import generate_modeling_draft, nl_to_sql_query
from backend.services.ofd_export import export_document_to_ofd, export_report_to_ofd
from backend.services.report_engine import render_report
from backend.services.runtime_log import get_runtime_logger
from backend.services.scheduler_service import list_active_leases, run_scheduled_job_now
from backend.services.smart_generator import (
    ai_refine_template,
    chat2bi_analyze,
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
)
from backend.services.template_hub import install_gallery_template, list_template_gallery
from backend.services.tsdb_ingest_service import (
    get_tsdb_overview,
    list_tsdb_jobs,
    materialize_tsdb_dataset,
    pull_tsdb_job_once,
    query_tsdb_samples,
    tsdb_ingest_manager,
)
from backend.services.web_site_service import (
    build_web_site_package_zip,
    clone_web_site,
    create_web_site,
    delete_web_site,
    generate_site_from_scene,
    get_web_site,
    get_web_site_by_code,
    get_web_site_presets,
    list_web_sites,
    publish_web_site,
    update_web_site,
)

LATEST_PROTOCOL_VERSION: str = "2026-07-28"
MODERN_PROTOCOL_VERSIONS: tuple[str, ...] = ("2026-07-28",)
HANDSHAKE_PROTOCOL_VERSIONS: tuple[str, ...] = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
SUPPORTED_PROTOCOL_VERSIONS: tuple[str, ...] = (
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
)
MCP_PROTOCOL_VERSION: str = LATEST_PROTOCOL_VERSION
PROTOCOL_VERSION_META_KEY: str = "io.modelcontextprotocol/protocolVersion"
CLIENT_CAPABILITIES_META_KEY: str = "io.modelcontextprotocol/clientCapabilities"
CLIENT_INFO_META_KEY: str = "io.modelcontextprotocol/clientInfo"
SERVER_INFO_META_KEY: str = "io.modelcontextprotocol/serverInfo"
ERR_HEADER_MISMATCH: int = -32020
ERR_UNSUPPORTED_PROTOCOL_VERSION: int = -32022
SERVER_INFO: dict[str, Any] = {
    "name": "report-mcp-server",
    "version": "22.3.0",
    "title": "Report 企业级报表/大屏/文档/网站设计器平台 MCP 服务",
}

# 向后兼容 v16.0 历史无前缀工具名映射（tools/call 透明路由）
LEGACY_TOOL_ALIASES: dict[str, str] = {
    "list_datasets": "dataset_list",
    "query_dataset": "dataset_query",
    "list_templates": "template_list",
    "smart_generate_report": "report_smart_generate",
    "smart_generate_dashboard": "dashboard_smart_generate",
    "smart_generate_document": "document_smart_generate",
    "eval_python_formula": "report_eval_python",
    "export_document_artifact": "document_export",
}

_SENSITIVE_KEY_RE = re.compile(r"(pass|pwd|secret|token|key|auth|credential)", re.IGNORECASE)
_MANUAL_PATH = PROJECT_ROOT / "frontend" / "manual_data.json"
_MAX_INLINE_B64_BYTES = 5 * 1024 * 1024


# ======================== 会话管理（Streamable HTTP） ========================


class McpSessionManager:
    """轻量线程安全 MCP Streamable HTTP 会话管理器（支持无状态容错）。"""

    def __init__(self, ttl_seconds: int = 4 * 3600) -> None:
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._sessions: dict[str, dict[str, Any]] = {}

    def _prune(self, now_ts: float) -> None:
        expired = [sid for sid, meta in self._sessions.items() if now_ts - meta["last_seen"] > self._ttl]
        for sid in expired:
            self._sessions.pop(sid, None)
        if len(self._sessions) >= 2048:
            oldest = sorted(self._sessions.items(), key=lambda kv: kv[1].get("last_seen", 0.0))[: max(1, len(self._sessions) - 1536)]
            for sid, _ in oldest:
                self._sessions.pop(sid, None)

    def create_session(self, protocol_version: str = MCP_PROTOCOL_VERSION) -> str:
        now_ts = time.time()
        sid = uuid.uuid4().hex
        with self._lock:
            self._prune(now_ts)
            self._sessions[sid] = {
                "created_at": now_ts,
                "last_seen": now_ts,
                "protocol_version": protocol_version,
            }
        return sid

    def touch(self, session_id: str | None) -> bool:
        if not session_id:
            return False
        now_ts = time.time()
        with self._lock:
            self._prune(now_ts)
            meta = self._sessions.get(session_id)
            if not meta:
                return False
            meta["last_seen"] = now_ts
            return True

    def delete(self, session_id: str | None) -> bool:
        if not session_id:
            return False
        with self._lock:
            return self._sessions.pop(session_id, None) is not None

    def active_count(self) -> int:
        now_ts = time.time()
        with self._lock:
            self._prune(now_ts)
            return len(self._sessions)


mcp_session_manager = McpSessionManager()


# ======================== 统一工具注册适配层 ========================


@dataclass
class _RegisteredTool:
    name: str
    module: str
    action: str
    risk_level: str
    risk_tag: str
    confirm_required: bool
    definition: dict[str, Any]
    handler: Callable[[dict[str, Any]], Any]


class McpToolRegistry:
    """按模块自动装配 `<module>_<action>` 工具名、风险标注与安全护栏的统一注册层。"""

    def __init__(self) -> None:
        self._tools: dict[str, _RegisteredTool] = {}
        self._order: list[str] = []

    def register(
        self,
        *,
        module: str,
        action: str,
        description: str,
        input_schema: dict[str, Any],
        handler: Callable[[dict[str, Any]], Any],
        title: str = "",
        risk: str = "safe",
        risk_tag: str = "",
        confirm_required: bool = False,
        destructive: bool = False,
        idempotent: bool = True,
        open_world: bool = False,
    ) -> None:
        mod = module.strip().lower()
        act = action.strip().lower()
        full_name = f"{mod}_{act}"
        if not re.match(r"^[a-z][a-z0-9]*_[a-z0-9_]+$", full_name):
            raise ValueError(f"非法的 MCP 工具名: {full_name}")

        if risk == "safe":
            tag = risk_tag or "[只读]"
            read_only = True
        elif risk == "write":
            tag = risk_tag or "[写操作]"
            read_only = False
        elif risk == "high_risk":
            tag = risk_tag or "[高危·变更]"
            read_only = False
            destructive = True
        else:
            raise ValueError(f"未知风险级别: {risk}")

        schema = json.loads(json.dumps(input_schema))
        schema.setdefault("type", "object")
        props = schema.setdefault("properties", {})
        if confirm_required and "confirm" not in props:
            props["confirm"] = {
                "type": "boolean",
                "description": "高危操作二次确认开关：必须显式传入 true 才会执行，否则仅返回风险提示并拦截。",
            }

        desc_text = description.strip()
        if not desc_text.startswith("["):
            desc_text = f"{tag} {desc_text}"
        if confirm_required and "confirm=true" not in desc_text:
            desc_text = f"{desc_text}（高危操作，必须显式传入 confirm=true 才执行）"

        definition: dict[str, Any] = {
            "name": full_name,
            "description": desc_text,
            "inputSchema": schema,
            "annotations": {
                "title": title or full_name,
                "readOnlyHint": read_only,
                "destructiveHint": bool(destructive),
                "idempotentHint": bool(idempotent),
                "openWorldHint": bool(open_world),
            },
            "x-module": mod,
            "x-risk-level": risk,
            "x-confirm-required": bool(confirm_required),
        }
        reg = _RegisteredTool(
            name=full_name,
            module=mod,
            action=act,
            risk_level=risk,
            risk_tag=tag,
            confirm_required=bool(confirm_required),
            definition=definition,
            handler=handler,
        )
        if full_name not in self._tools:
            self._order.append(full_name)
        self._tools[full_name] = reg

    def list_definitions(self) -> list[dict[str, Any]]:
        return [self._tools[k].definition for k in self._order]

    def get(self, name: str) -> _RegisteredTool | None:
        resolved = LEGACY_TOOL_ALIASES.get(name, name)
        return self._tools.get(resolved)

    def module_summary(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for k in self._order:
            mod = self._tools[k].module
            counts[mod] = counts.get(mod, 0) + 1
        return counts

    def high_risk_tools(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for k in self._order:
            item = self._tools[k]
            if item.risk_level == "high_risk":
                out.append(
                    {
                        "name": item.name,
                        "module": item.module,
                        "risk_tag": item.risk_tag,
                        "confirm_required": item.confirm_required,
                        "description": item.definition["description"],
                    }
                )
        return out


# ======================== 公共辅助函数 ========================


def _mask_secrets(obj: Any) -> Any:
    """递归脱敏数据源配置中的密码、令牌与密钥字段。"""
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            if _SENSITIVE_KEY_RE.search(str(k)) and v not in (None, ""):
                out[k] = "***"
            else:
                out[k] = _mask_secrets(v)
        return out
    if isinstance(obj, list):
        return [_mask_secrets(x) for x in obj]
    return obj


def _strip_html(raw: str) -> str:
    txt = re.sub(r"<style[^>]*>.*?</style>", " ", raw, flags=re.IGNORECASE | re.DOTALL)
    txt = re.sub(r"<script[^>]*>.*?</script>", " ", txt, flags=re.IGNORECASE | re.DOTALL)
    txt = re.sub(r"<[^>]+>", " ", txt)
    return re.sub(r"\s+", " ", txt).strip()


_MANUAL_CACHE_MTIME_NS: int = -1
_MANUAL_CACHE_GROUPS: list[dict[str, Any]] = []


def _load_manual_groups() -> list[dict[str, Any]]:
    global _MANUAL_CACHE_MTIME_NS, _MANUAL_CACHE_GROUPS
    if not _MANUAL_PATH.exists():
        return []
    try:
        mtime_ns = _MANUAL_PATH.stat().st_mtime_ns
        if mtime_ns == _MANUAL_CACHE_MTIME_NS and _MANUAL_CACHE_GROUPS:
            return _MANUAL_CACHE_GROUPS
        data = json.loads(_MANUAL_PATH.read_text(encoding="utf-8"))
        groups = data if isinstance(data, list) else []
        _MANUAL_CACHE_MTIME_NS = mtime_ns
        _MANUAL_CACHE_GROUPS = groups
        return groups
    except Exception:
        return []


def _record_version_mcp(
    conn: Any,
    target_type: str,
    target_id: int,
    name: str,
    config_json: str,
    note: str = "MCP 变更保存",
) -> int:
    row = conn.execute(
        "SELECT COALESCE(MAX(version_no), 0) AS mx FROM versions WHERE target_type = ? AND target_id = ?",
        (target_type, target_id),
    ).fetchone()
    next_no = int(row["mx"] if row else 0) + 1
    conn.execute(
        "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (target_type, target_id, next_no, name, note, config_json, now_iso()),
    )
    return next_no


def _persist_export_artifact(
    filename: str,
    raw_bytes: bytes,
    content_type: str,
    *,
    include_base64: bool = False,
) -> dict[str, Any]:
    """将导出的报表/文档产物按 SHA-256 去重落盘至 uploads 目录并登记 upload_files，返回可下载 URL。"""
    safe_name = Path(filename).name
    ext = Path(safe_name).suffix.lower() or ".bin"
    sha_hex = hashlib.sha256(raw_bytes).hexdigest()
    storage_name = f"{sha_hex[:24]}{ext}"
    dest = get_uploads_dir() / storage_name

    with get_meta_conn() as conn:
        existing = conn.execute(
            "SELECT id, filename, content_type, size_bytes, created_at FROM upload_files WHERE storage_path = ? ORDER BY created_at DESC LIMIT 1",
            (storage_name,),
        ).fetchone()
    if existing and dest.exists():
        fid = str(existing["id"])
        dedup = True
    else:
        fid = uuid.uuid4().hex
        if not dest.exists():
            dest.write_bytes(raw_bytes)
        ctx = get_current_user_ctx()
        with get_meta_conn() as conn:
            conn.execute(
                "INSERT INTO upload_files (id, filename, content_type, size_bytes, storage_path, uploader, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (fid, safe_name, content_type, len(raw_bytes), storage_name, ctx.get("username") or "mcp", now_iso()),
            )
        dedup = False

    res: dict[str, Any] = {
        "file_id": fid,
        "filename": safe_name,
        "content_type": content_type,
        "bytes": len(raw_bytes),
        "download_url": f"/api/uploads/{fid}",
        "deduplicated": dedup,
        "base64_preview": base64.b64encode(raw_bytes[:96]).decode("ascii"),
    }
    if include_base64:
        if len(raw_bytes) <= _MAX_INLINE_B64_BYTES:
            res["content_base64"] = base64.b64encode(raw_bytes).decode("ascii")
        else:
            res["base64_omitted_reason"] = "文件超过 5MB，请直接通过 download_url 下载"
    return res


def _write_mcp_audit(tool_name: str, status_code: int, summary: str) -> None:
    """非阻塞异步入队记录每次 MCP 工具调用的轻量审计日志（零主链路等待）。"""
    try:
        ctx = get_current_user_ctx()
        enqueue_audit_log(
            ctx.get("username") or "mcp",
            ctx.get("role") or "dev",
            ctx.get("tenant_id") or "default",
            "MCP",
            f"/mcp/{tool_name}",
            status_code,
            summary[:240],
            "mcp",
            now_iso(),
        )
    except Exception:
        pass


def _is_mcp_readonly_mode() -> bool:
    return str(os.environ.get("REPORT_MCP_READONLY", "")).strip().lower() in ("1", "true", "yes", "on")


_PROD_STAFF_SAFE_TOOLS = frozenset({
    "datasource_list",
    "datasource_test",
    "datasource_schema",
    "action_list_commands",
    "scheduler_list_jobs",
    "edge_overview",
    "tsdb_overview",
    "website_package",
    "platform_list_runtime_log_files",
    "platform_query_runtime_log_content",
    "platform_get_runtime_log_retention",
})

_TABLE_TO_RTYPE = {
    "reports": "report",
    "dashboards": "dashboard",
    "documents": "document",
    "portals": "portal",
    "web_sites": "web_site",
}


def _assert_mcp_asset_access(table: str, row: dict[str, Any], action: str = "view") -> None:
    """统一校验 MCP 访问资产的多租户隔离与资源 ACL 权限。"""
    from backend.services.auth_service import check_resource_acl

    ctx = get_current_user_ctx()
    role = str(ctx.get("role") or "viewer").lower()
    if get_runtime_mode() == "prod" and role != "admin":
        row_tenant = str(row.get("tenant_id") or "default").strip() or "default"
        user_tenant = str(ctx.get("tenant_id") or "default").strip() or "default"
        if row_tenant != user_tenant and row_tenant != "default":
            raise PermissionError(f"跨租户访问拦截：当前租户 `{user_tenant}` 无权访问租户 `{row_tenant}` 的资产")
    rtype = _TABLE_TO_RTYPE.get(table, "")
    rid = row.get("id")
    if rtype and rid is not None and not check_resource_acl(rtype, int(rid), action):
        raise PermissionError(f"ACL 拦截：无权对 {rtype} #{rid} 执行 {action} 操作")


def _check_tool_security(tool: _RegisteredTool, args: dict[str, Any]) -> dict[str, Any] | None:
    """执行风险与权限校验；若被拦截返回错误/确认提示字典，放行返回 None。"""
    if get_runtime_mode() == "prod" and str(os.environ.get("REPORT_MCP_ALLOW_ANON") or "").strip() != "1":
        ctx_cur = get_current_user_ctx()
        if str(ctx_cur.get("username") or "anonymous") == "anonymous":
            return {
                "blocked": True,
                "reason": "auth_required",
                "tool": tool.name,
                "message": "生产模式下调用 MCP 工具必须携带有效认证令牌（Authorization: Bearer <token>）。",
            }
    if get_runtime_mode() == "prod" and tool.name in _PROD_STAFF_SAFE_TOOLS:
        ctx_s = get_current_user_ctx()
        role_s = str(ctx_s.get("role") or "viewer").lower()
        if role_s not in ("admin", "designer", "dba", "operator"):
            return {
                "blocked": True,
                "reason": "insufficient_role",
                "tool": tool.name,
                "risk_level": tool.risk_level,
                "current_role": role_s,
                "required_roles": ["admin", "designer", "dba", "operator"],
                "message": f"生产模式下角色 `{role_s}` 无权调用内部管理类工具 `{tool.name}`。",
            }
    if tool.risk_level != "safe":
        if _is_mcp_readonly_mode():
            return {
                "blocked": True,
                "reason": "readonly_mode",
                "tool": tool.name,
                "risk_level": tool.risk_level,
                "message": f"当前 MCP 服务已启用只读模式（REPORT_MCP_READONLY=1），禁止执行非只读工具 `{tool.name}`。",
            }
        if get_runtime_mode() == "prod":
            ctx = get_current_user_ctx()
            role = str(ctx.get("role") or "viewer").lower()
            allowed_roles = ("admin", "dba", "operator") if tool.risk_level == "high_risk" else ("admin", "designer", "dba", "operator")
            if role not in allowed_roles:
                return {
                    "blocked": True,
                    "reason": "insufficient_role",
                    "tool": tool.name,
                    "risk_level": tool.risk_level,
                    "current_role": role,
                    "required_roles": list(allowed_roles),
                    "message": f"生产模式下当前角色 `{role}` 无权调用 `{tool.name}`（风险级别：{tool.risk_level}），需要角色：{', '.join(allowed_roles)}。",
                }

    if tool.confirm_required and args.get("confirm") is not True:
        return {
            "blocked": True,
            "confirmed": False,
            "reason": "confirmation_required",
            "tool": tool.name,
            "risk_level": tool.risk_level,
            "risk_tag": tool.risk_tag,
            "message": f"安全拦截：`{tool.name}` 属于{tool.risk_tag}操作，请先向用户确认操作对象与影响范围后，携带 `confirm: true` 重新调用。",
            "received_arguments": _mask_secrets(args),
        }
    return None


# ======================== 业务工具处理器实现 ========================


def _tool_platform_overview(_args: dict[str, Any]) -> dict[str, Any]:
    with get_meta_conn() as conn:
        counts = {
            "scenes": conn.execute("SELECT COUNT(*) FROM scenes").fetchone()[0],
            "datasources": conn.execute("SELECT COUNT(*) FROM datasources").fetchone()[0],
            "datasets": conn.execute("SELECT COUNT(*) FROM datasets").fetchone()[0],
            "reports": conn.execute("SELECT COUNT(*) FROM reports WHERE deleted_at = ''").fetchone()[0],
            "dashboards": conn.execute("SELECT COUNT(*) FROM dashboards WHERE deleted_at = ''").fetchone()[0],
            "documents": conn.execute("SELECT COUNT(*) FROM documents WHERE deleted_at = ''").fetchone()[0],
            "portals": conn.execute("SELECT COUNT(*) FROM portals WHERE deleted_at = ''").fetchone()[0],
            "web_sites": conn.execute("SELECT COUNT(*) FROM web_sites WHERE deleted_at = ''").fetchone()[0],
            "vector_shapes": len(DOC_SHAPES_FLAT),
            "scheduled_jobs": conn.execute("SELECT COUNT(*) FROM scheduled_jobs").fetchone()[0],
            "action_commands": conn.execute("SELECT COUNT(*) FROM action_commands").fetchone()[0],
        }
    return {
        "server": SERVER_INFO,
        "runtime_mode": get_runtime_mode(),
        "mcp_readonly": _is_mcp_readonly_mode(),
        "counts": counts,
        "meta_storage": get_meta_storage_info(),
        "active_leases": list_active_leases(),
        "cache": query_cache.stats(),
        "slow_queries": get_slow_queries(top_n=5),
    }


def _tool_platform_manual_search(args: dict[str, Any]) -> dict[str, Any]:
    kw = str(args.get("keyword") or "").strip().lower()
    limit = max(1, min(20, int(args.get("limit") or 8)))
    groups = _load_manual_groups()
    matches: list[dict[str, Any]] = []
    for g in groups:
        gid = g.get("id", "")
        for it in g.get("items") or []:
            title = str(it.get("title") or "")
            text = _strip_html(str(it.get("html") or ""))
            if not kw or kw in title.lower() or kw in text.lower() or kw in str(it.get("id") or "").lower():
                snippet = text[:260]
                if kw and kw in text.lower():
                    pos = text.lower().find(kw)
                    start = max(0, pos - 80)
                    snippet = text[start : start + 260]
                matches.append(
                    {
                        "group_id": gid,
                        "section_id": it.get("id"),
                        "title": title,
                        "role": it.get("role") or "",
                        "path": it.get("path") or "",
                        "snippet": snippet,
                    }
                )
                if len(matches) >= limit:
                    break
        if len(matches) >= limit:
            break
    return {"keyword": kw, "count": len(matches), "items": matches}


def _tool_platform_audit_logs(args: dict[str, Any]) -> dict[str, Any]:
    from backend.services.auth_service import get_current_user_ctx, get_runtime_mode

    if get_runtime_mode() == "prod":
        role = str(get_current_user_ctx().get("role") or "viewer")
        if role not in ("admin", "dba"):
            raise PermissionError("生产安全策略：platform_audit_logs 仅限 admin / dba 角色调用")
    flush_audit_logs(1.5)
    method = str(args.get("method") or "").strip().upper()
    keyword = str(args.get("keyword") or "").strip()
    limit = max(1, min(200, int(args.get("limit") or 30)))
    clauses: list[str] = []
    params: list[Any] = []
    if method:
        clauses.append("method = ?")
        params.append(method)
    if keyword:
        clauses.append("(path LIKE ? OR summary LIKE ? OR username LIKE ?)")
        like = f"%{keyword}%"
        params.extend([like, like, like])
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_meta_conn() as conn:
        rows = conn.execute(
            f"SELECT id, username, role, method, path, status_code, summary, created_at FROM audit_logs {where} ORDER BY id DESC LIMIT ?",
            (*params, limit),
        ).fetchall()
    return {"count": len(rows), "items": [dict(r) for r in rows]}


def _tool_platform_list_runtime_log_files(args: dict[str, Any]) -> dict[str, Any]:
    rlog = get_runtime_logger()
    return rlog.list_files(
        date_str=str(args.get("date") or ""),
        name_filter=str(args.get("filename") or ""),
    )


def _tool_platform_query_runtime_log_content(args: dict[str, Any]) -> dict[str, Any]:
    rlog = get_runtime_logger()
    raw_filename = str(args.get("filename") or "").strip()
    is_exact_file = raw_filename.lower().endswith(".log")
    limit = max(1, min(5000, int(args.get("limit") or 200)))
    return rlog.read_logs(
        file_name=raw_filename if is_exact_file else "",
        date_str=str(args.get("date") or ""),
        name_filter="" if is_exact_file else raw_filename,
        level=str(args.get("level") or ""),
        log_type=str(args.get("log_type") or ""),
        keyword=str(args.get("keyword") or ""),
        limit=limit,
        order=str(args.get("order") or "desc"),
    )


def _tool_platform_get_runtime_log_retention(_args: dict[str, Any]) -> dict[str, Any]:
    return get_runtime_logger().get_config()


def _tool_platform_set_runtime_log_retention(args: dict[str, Any]) -> dict[str, Any]:
    if "retention_days" not in args:
        raise ValueError("缺少必填参数 retention_days")
    rlog = get_runtime_logger()
    saved = rlog.set_retention_days(args["retention_days"])
    cleanup = rlog.cleanup_expired(force=True)
    return {
        **saved,
        "removed_files": cleanup.get("removed_files", 0),
        "freed_bytes": cleanup.get("freed_bytes", 0),
        "cleanup": cleanup,
    }


def _tool_scene_list(_args: dict[str, Any]) -> dict[str, Any]:
    with get_meta_conn() as conn:
        scenes = [dict(r) for r in conn.execute("SELECT id, code, name, description, sort_order FROM scenes ORDER BY sort_order, id").fetchall()]
        for sc in scenes:
            code = sc["code"]
            sc["counts"] = {
                "datasets": conn.execute("SELECT COUNT(*) FROM datasets WHERE scene_code = ?", (code,)).fetchone()[0],
                "reports": conn.execute("SELECT COUNT(*) FROM reports WHERE deleted_at = '' AND scene_code = ?", (code,)).fetchone()[0],
                "dashboards": conn.execute("SELECT COUNT(*) FROM dashboards WHERE deleted_at = '' AND scene_code = ?", (code,)).fetchone()[0],
                "documents": conn.execute("SELECT COUNT(*) FROM documents WHERE deleted_at = '' AND scene_code = ?", (code,)).fetchone()[0],
            }
    return {"count": len(scenes), "items": scenes}


def _tool_scene_create(args: dict[str, Any]) -> dict[str, Any]:
    code = str(args.get("code") or "").strip()
    name = str(args.get("name") or "").strip()
    if not code or not name:
        raise ValueError("scene_create 需要同时提供 code 与 name")
    desc = str(args.get("description") or "").strip()
    sort_order = int(args.get("sort_order") or 100)
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO scenes (code, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (code, name, desc, sort_order, ts, ts),
        )
        sid = cur.lastrowid
    return {"id": sid, "code": code, "name": name, "description": desc, "sort_order": sort_order}


def _tool_datasource_list(args: dict[str, Any]) -> dict[str, Any]:
    include_types = bool(args.get("include_supported_types", False))
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, name, type, config_json, description, created_at, updated_at FROM datasources ORDER BY id").fetchall()
    items = []
    for r in rows:
        cfg = json.loads(r["config_json"] or "{}")
        items.append(
            {
                "id": r["id"],
                "name": r["name"],
                "type": r["type"],
                "description": r["description"],
                "config": _mask_secrets(cfg),
                "updated_at": r["updated_at"],
            }
        )
    out: dict[str, Any] = {"count": len(items), "items": items}
    if include_types:
        out["supported_types"] = list_supported_datasource_types()
    return out


def _tool_datasource_test(args: dict[str, Any]) -> dict[str, Any]:
    ds_id = args.get("datasource_id")
    if ds_id is not None:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT id, name, type, config_json FROM datasources WHERE id = ?", (int(ds_id),)).fetchone()
        if not row:
            raise ValueError(f"数据源 #{ds_id} 不存在")
        res = test_datasource_connection(row["type"], json.loads(row["config_json"] or "{}"))
        return {"datasource_id": row["id"], "name": row["name"], "type": row["type"], **res}
    ds_type = str(args.get("type") or "").strip()
    cfg = args.get("config") or {}
    if not ds_type:
        raise ValueError("请提供 datasource_id 或临时连接 type + config")
    return test_datasource_connection(ds_type, cfg)


def _tool_datasource_schema(args: dict[str, Any]) -> dict[str, Any]:
    ds_id = int(args["datasource_id"])
    return inspect_datasource_schema(ds_id)


def _tool_dataset_list(args: dict[str, Any]) -> dict[str, Any]:
    scene = str(args.get("scene_code") or "").strip()
    kw = str(args.get("keyword") or "").strip().lower()
    with get_meta_conn() as conn:
        if scene:
            rows = conn.execute(
                "SELECT id, datasource_id, code, name, type, scene_code, updated_at FROM datasets WHERE scene_code = ? ORDER BY id",
                (scene,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, datasource_id, code, name, type, scene_code, updated_at FROM datasets ORDER BY id"
            ).fetchall()
    items = [dict(r) for r in rows]
    if kw:
        items = [x for x in items if kw in str(x["code"]).lower() or kw in str(x["name"]).lower()]
    return {"count": len(items), "items": items}


def _tool_dataset_get(args: dict[str, Any]) -> dict[str, Any]:
    code = str(args.get("dataset_code") or "").strip()
    ds_id = args.get("dataset_id")
    with get_meta_conn() as conn:
        if code:
            row = conn.execute("SELECT * FROM datasets WHERE code = ?", (code,)).fetchone()
        elif ds_id is not None:
            row = conn.execute("SELECT * FROM datasets WHERE id = ?", (int(ds_id),)).fetchone()
        else:
            raise ValueError("请提供 dataset_code 或 dataset_id")
    if not row:
        raise ValueError("数据集不存在")
    return {
        "id": row["id"],
        "datasource_id": row["datasource_id"],
        "code": row["code"],
        "name": row["name"],
        "type": row["type"],
        "scene_code": row["scene_code"],
        "query_text": row["query_text"],
        "params": json.loads(row["params_json"] or "[]"),
        "fields": json.loads(row["fields_json"] or "[]"),
        "field_meta": json.loads(row["field_meta_json"] or "{}"),
        "config": json.loads(row["config_json"] or "{}"),
        "updated_at": row["updated_at"],
    }


def _tool_dataset_query(args: dict[str, Any]) -> dict[str, Any]:
    code = str(args.get("dataset_code") or "").strip()
    if not code:
        raise ValueError("dataset_code 不能为空")
    lim = max(1, min(1000, int(args.get("limit") or 50)))
    runtime_params = args.get("params") if isinstance(args.get("params"), dict) else {}
    use_cache = bool(args.get("use_cache", True))
    res = execute_dataset_by_code(code, runtime_params=runtime_params, limit=lim, use_cache=use_cache)
    rows = res.get("rows") or []
    return {
        "dataset_code": code,
        "columns": res.get("fields") or res.get("columns") or [],
        "total": len(rows),
        "truncated": bool(res.get("truncated", False)),
        "rows": rows[:lim],
    }


def _tool_dataset_create(args: dict[str, Any]) -> dict[str, Any]:
    dataset_id = args.get("dataset_id")
    code = str(args.get("code") or "").strip()
    name = str(args.get("name") or "").strip()
    ds_type = str(args.get("type") or "sql").strip().lower()
    query_text = str(args.get("query_text") or "").strip()
    datasource_id = int(args.get("datasource_id") or 1)
    scene_code = str(args.get("scene_code") or "general").strip() or "general"
    params = args.get("params") if isinstance(args.get("params"), list) else []
    config = args.get("config") if isinstance(args.get("config"), dict) else {}

    if ds_type == "sql":
        if not query_text:
            raise ValueError("SQL 类型数据集必须提供 query_text")
        validate_readonly_sql(query_text)

    ts = now_iso()
    with get_meta_conn() as conn:
        if dataset_id is not None:
            row = conn.execute("SELECT * FROM datasets WHERE id = ?", (int(dataset_id),)).fetchone()
            if not row:
                raise ValueError(f"数据集 #{dataset_id} 不存在")
            new_name = name or row["name"]
            new_code = code or row["code"]
            conn.execute(
                "UPDATE datasets SET datasource_id=?, name=?, code=?, type=?, query_text=?, params_json=?, config_json=?, scene_code=?, updated_at=? WHERE id=?",
                (
                    datasource_id,
                    new_name,
                    new_code,
                    ds_type,
                    query_text or row["query_text"],
                    json.dumps(params, ensure_ascii=False),
                    json.dumps(config, ensure_ascii=False),
                    scene_code,
                    ts,
                    int(dataset_id),
                ),
            )
            return {"action": "updated", "id": int(dataset_id), "code": new_code, "name": new_name}
        if not code or not name:
            raise ValueError("新建数据集必须提供 code 与 name")
        cur = conn.execute(
            "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, scene_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)",
            (
                datasource_id,
                name,
                code,
                ds_type,
                query_text,
                json.dumps(params, ensure_ascii=False),
                json.dumps(config, ensure_ascii=False),
                scene_code,
                ts,
                ts,
            ),
        )
        return {"action": "created", "id": cur.lastrowid, "code": code, "name": name, "scene_code": scene_code}


def _tool_dataset_schema_drift(args: dict[str, Any]) -> dict[str, Any]:
    code = str(args.get("dataset_code") or "").strip() or None
    return inspect_schema_drift(dataset_code=code)


def _tool_template_list(args: dict[str, Any]) -> dict[str, Any]:
    tt = str(args.get("target_type") or "all").lower()
    scene = str(args.get("scene_code") or "").strip()
    kw = str(args.get("keyword") or "").strip().lower()
    tbls = [
        ("report", "reports"),
        ("dashboard", "dashboards"),
        ("document", "documents"),
        ("portal", "portals"),
        ("web_site", "web_sites"),
    ]
    if tt != "all":
        tbls = [(k, v) for k, v in tbls if k == tt]
    out: list[dict[str, Any]] = []
    with get_meta_conn() as conn:
        for kind, tbl in tbls:
            if scene:
                rs = conn.execute(
                    f"SELECT id, code, name, scene_code, updated_at FROM {tbl} WHERE deleted_at = '' AND scene_code = ? ORDER BY id",
                    (scene,),
                ).fetchall()
            else:
                rs = conn.execute(
                    f"SELECT id, code, name, scene_code, updated_at FROM {tbl} WHERE deleted_at = '' ORDER BY id"
                ).fetchall()
            for r in rs:
                item = {"type": kind, **dict(r)}
                if not kw or kw in str(item["name"]).lower() or kw in str(item["code"]).lower():
                    out.append(item)
    return {"count": len(out), "items": out}


def _tool_template_gallery_list(_args: dict[str, Any]) -> dict[str, Any]:
    items = list_template_gallery()
    return {"count": len(items), "items": items}


def _tool_template_gallery_install(args: dict[str, Any]) -> dict[str, Any]:
    key = str(args.get("key") or "").strip()
    if not key:
        raise ValueError("必须提供模板中心 key")
    return install_gallery_template(
        key=key,
        title=str(args.get("title") or ""),
        dataset_code=str(args.get("dataset_code") or ""),
        scene_code=str(args.get("scene_code") or "general"),
    )


def _tool_template_delete(args: dict[str, Any]) -> dict[str, Any]:
    tt = str(args.get("target_type") or "").lower()
    tid = int(args["target_id"])
    tbl_map = {
        "report": "reports",
        "dashboard": "dashboards",
        "document": "documents",
        "portal": "portals",
        "web_site": "web_sites",
    }
    tbl = tbl_map.get(tt)
    if not tbl:
        raise ValueError("target_type 仅支持 report / dashboard / document / portal / web_site")
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ? AND deleted_at = ''", (tid,)).fetchone()
        if not row:
            raise ValueError(f"{tt} #{tid} 不存在或已在回收站")
        _assert_mcp_asset_access(tbl, dict(row), "delete")
        conn.execute(f"UPDATE {tbl} SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (ts, ts, tid))
    return {"ok": True, "recycled": True, "target_type": tt, "target_id": tid, "deleted_at": ts}


def _fetch_asset_row(table: str, asset_id: int | None, code: str = "") -> dict[str, Any]:
    with get_meta_conn() as conn:
        if asset_id is not None:
            row = conn.execute(f"SELECT * FROM {table} WHERE id = ? AND deleted_at = ''", (int(asset_id),)).fetchone()
        elif code:
            row = conn.execute(f"SELECT * FROM {table} WHERE code = ? AND deleted_at = ''", (code,)).fetchone()
        else:
            raise ValueError("请提供资产 id 或 code")
    if not row:
        raise ValueError(f"在 {table} 中未找到目标资产")
    d = dict(row)
    _assert_mcp_asset_access(table, d, "view")
    return d


def _save_asset_generic(table: str, target_type: str, args: dict[str, Any]) -> dict[str, Any]:
    asset_id = args.get("id")
    name = str(args.get("name") or "").strip()
    code = str(args.get("code") or "").strip()
    category = str(args.get("category") or "默认分类").strip()
    description = str(args.get("description") or "").strip()
    scene_code = str(args.get("scene_code") or "general").strip() or "general"
    config = args.get("config")
    note = str(args.get("version_note") or "MCP 保存").strip()
    if not isinstance(config, dict):
        raise ValueError("config 必须为 JSON 对象")
    cfg_json = json.dumps(config, ensure_ascii=False)
    ts = now_iso()
    uctx = get_current_user_ctx()
    cur_tenant = str(uctx.get("tenant_id") or "default")
    cur_owner = str(uctx.get("username") or "system")

    with get_meta_conn() as conn:
        if asset_id is not None:
            row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (int(asset_id),)).fetchone()
            if not row:
                raise ValueError(f"{target_type} #{asset_id} 不存在")
            _assert_mcp_asset_access(table, dict(row), "edit")
            final_name = name or row["name"]
            final_code = code or row["code"]
            conn.execute(
                f"UPDATE {table} SET name=?, code=?, category=?, description=?, config_json=?, scene_code=?, updated_at=? WHERE id=?",
                (final_name, final_code, category or row["category"], description, cfg_json, scene_code or row["scene_code"], ts, int(asset_id)),
            )
            ver = _record_version_mcp(conn, target_type, int(asset_id), final_name, cfg_json, note)
            return {"action": "updated", "id": int(asset_id), "code": final_code, "name": final_name, "version_no": ver}

        if not name:
            raise ValueError("新建资产必须提供 name")
        final_code = code or f"{target_type}_{uuid.uuid4().hex[:8]}"
        cur = conn.execute(
            f"INSERT INTO {table} (name, code, category, description, config_json, scene_code, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (name, final_code, category, description, cfg_json, scene_code, cur_tenant, cur_owner, ts, ts),
        )
        new_id = int(cur.lastrowid)
        ver = _record_version_mcp(conn, target_type, new_id, name, cfg_json, note)
        return {"action": "created", "id": new_id, "code": final_code, "name": name, "scene_code": scene_code, "version_no": ver}


def _tool_report_get(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("reports", args.get("report_id"), str(args.get("code") or "").strip())
    return {
        "id": row["id"],
        "code": row["code"],
        "name": row["name"],
        "category": row["category"],
        "scene_code": row["scene_code"],
        "description": row["description"],
        "updated_at": row["updated_at"],
        "config": json.loads(row["config_json"] or "{}"),
    }


def _tool_report_save(args: dict[str, Any]) -> dict[str, Any]:
    payload = dict(args)
    if "report_id" in payload and "id" not in payload:
        payload["id"] = payload["report_id"]
    return _save_asset_generic("reports", "report", payload)


def _tool_report_render(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("reports", args.get("report_id"), str(args.get("code") or "").strip())
    cfg = json.loads(row["config_json"] or "{}")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    rendered = render_report(cfg, runtime_params=params)
    max_rows = max(1, min(500, int(args.get("max_rows_preview") or 100)))
    sheets_out = []
    for sh in rendered.get("sheets") or []:
        total_rows = int(sh.get("rows") or 0)
        total_cols = int(sh.get("cols") or 0)
        cells = sh.get("cells") or {}
        preview_rows: list[list[Any]] = []
        limit_r = min(total_rows, max_rows)
        for r_idx in range(limit_r):
            line = []
            for c_idx in range(total_cols):
                cell = cells.get(f"{r_idx},{c_idx}")
                line.append(cell.get("display", cell.get("value")) if isinstance(cell, dict) else None)
            preview_rows.append(line)
        sheets_out.append(
            {
                "name": sh.get("name"),
                "rowCount": total_rows,
                "colCount": total_cols,
                "truncated": total_rows > max_rows,
                "rows": preview_rows,
            }
        )
    return {
        "report": {"id": row["id"], "code": row["code"], "name": row["name"]},
        "params": rendered.get("params") or [],
        "errors": rendered.get("errors") or [],
        "sheet_count": len(sheets_out),
        "sheets": sheets_out,
    }


def _tool_report_export(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("reports", args.get("report_id"), str(args.get("code") or "").strip())
    cfg = json.loads(row["config_json"] or "{}")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    fmt = str(args.get("format") or "xlsx").lower()
    include_b64 = bool(args.get("include_base64", False))
    rendered = render_report(cfg, runtime_params=params)

    title = str(row["name"] or f"report_{row['id']}")
    if fmt in ("xlsx", "xlsx_fast"):
        raw = export_report_to_xlsx(rendered, mode="fast" if fmt == "xlsx_fast" else "styled")
        ext, ctype = ".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif fmt == "csv":
        raw = export_report_to_csv(rendered, sheet_index=int(args.get("sheet_index") or 0))
        ext, ctype = ".csv", "text/csv; charset=utf-8"
    elif fmt == "html":
        raw = export_report_to_html(rendered, title=title)
        ext, ctype = ".html", "text/html; charset=utf-8"
    elif fmt == "pdf":
        raw = export_report_to_pdf(rendered, title=title)
        ext, ctype = ".pdf", "application/pdf"
    elif fmt == "docx":
        raw = export_report_to_docx(rendered, title=title)
        ext, ctype = ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    elif fmt == "ofd":
        raw = export_report_to_ofd(rendered, title=title)
        ext, ctype = ".ofd", "application/ofd"
    else:
        raw = export_report_to_json(rendered)
        ext, ctype = ".json", "application/json; charset=utf-8"

    artifact = _persist_export_artifact(f"{title}{ext}", raw, ctype, include_base64=include_b64)
    return {"report_id": row["id"], "name": title, "format": fmt, **artifact}


def _tool_report_smart_generate(args: dict[str, Any]) -> dict[str, Any]:
    ds_code = str(args["dataset_code"])
    title = str(args.get("title") or "")
    style = str(args.get("style") or "summary")
    cfg = generate_smart_report_config(dataset_code=ds_code, title=title, style=style)
    out: dict[str, Any] = {"sheets": len(cfg.get("sheets") or []), "title": title or ds_code, "config": cfg}
    if args.get("save") is True:
        saved = _save_asset_generic(
            "reports",
            "report",
            {
                "name": title or f"{ds_code} 智能报表",
                "scene_code": str(args.get("scene_code") or "general"),
                "config": cfg,
                "version_note": "MCP 智能生成落库",
            },
        )
        out["saved"] = saved
    return out


def _tool_report_eval_python(args: dict[str, Any]) -> dict[str, Any]:
    raw = str(args.get("formula") or "").strip()
    code = raw
    if code.upper().startswith("=PY(") and code.endswith(")"):
        code = code[4:-1].strip()
    elif code.upper().startswith("=PY:"):
        code = code[4:].strip()
    ev = FormulaEvaluator(lambda _r, _c: None)
    val = ev._eval_python_formula(code)
    return {"formula": raw, "result": val}


def _tool_dashboard_get(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("dashboards", args.get("dashboard_id"), str(args.get("code") or "").strip())
    return {
        "id": row["id"],
        "code": row["code"],
        "name": row["name"],
        "category": row["category"],
        "scene_code": row["scene_code"],
        "description": row["description"],
        "updated_at": row["updated_at"],
        "config": json.loads(row["config_json"] or "{}"),
    }


def _tool_dashboard_save(args: dict[str, Any]) -> dict[str, Any]:
    payload = dict(args)
    if "dashboard_id" in payload and "id" not in payload:
        payload["id"] = payload["dashboard_id"]
    return _save_asset_generic("dashboards", "dashboard", payload)


def _tool_dashboard_data(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("dashboards", args.get("dashboard_id"), str(args.get("code") or "").strip())
    cfg = json.loads(row["config_json"] or "{}")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    page_index = args.get("page_index")
    pages = cfg.get("pages") or []
    if page_index is not None and isinstance(pages, list) and 0 <= int(page_index) < len(pages):
        all_widgets = list(pages[int(page_index)].get("widgets") or [])
    else:
        all_widgets = list(cfg.get("widgets") or [])
        for pg in pages:
            all_widgets.extend(pg.get("widgets") or [])
    codes_set = {
        str((w.get("dataConfig") or {}).get("datasetCode", "")).strip()
        for w in all_widgets
        if (w.get("dataConfig") or {}).get("datasetCode")
    }
    only_ds = args.get("only_datasets")
    if isinstance(only_ds, list) and only_ds:
        codes_set = codes_set & {str(x).strip() for x in only_ds if str(x).strip()}
    codes = sorted(codes_set)
    lim = max(1, min(1000, int(args.get("limit") or 200)))
    datasets_map, errors = execute_datasets_parallel(codes, runtime_params=params, limit=lim)
    return {
        "dashboard": {"id": row["id"], "code": row["code"], "name": row["name"]},
        "widget_count": len(all_widgets),
        "dataset_codes": codes,
        "datasets": datasets_map,
        "errors": errors,
    }


def _tool_dashboard_smart_generate(args: dict[str, Any]) -> dict[str, Any]:
    ds_code = str(args["dataset_code"])
    title = str(args.get("title") or "")
    style = str(args.get("style") or "overview")
    cfg = generate_smart_dashboard_config(dataset_code=ds_code, title=title, style=style)
    out: dict[str, Any] = {"widgets": len(cfg.get("widgets") or []), "title": title or ds_code, "config": cfg}
    if args.get("save") is True:
        saved = _save_asset_generic(
            "dashboards",
            "dashboard",
            {
                "name": title or f"{ds_code} 智能大屏",
                "scene_code": str(args.get("scene_code") or "general"),
                "config": cfg,
                "version_note": "MCP 智能生成落库",
            },
        )
        out["saved"] = saved
    return out


def _tool_document_get(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("documents", args.get("document_id"), str(args.get("code") or "").strip())
    return {
        "id": row["id"],
        "code": row["code"],
        "name": row["name"],
        "category": row["category"],
        "scene_code": row["scene_code"],
        "description": row["description"],
        "updated_at": row["updated_at"],
        "config": json.loads(row["config_json"] or "{}"),
    }


def _tool_document_save(args: dict[str, Any]) -> dict[str, Any]:
    payload = dict(args)
    if "document_id" in payload and "id" not in payload:
        payload["id"] = payload["document_id"]
    return _save_asset_generic("documents", "document", payload)


def _tool_document_render(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("documents", args.get("document_id"), str(args.get("code") or "").strip())
    cfg = json.loads(row["config_json"] or "{}")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    rendered = render_document(cfg, runtime_params=params)
    rendered["document"] = {"id": row["id"], "code": row["code"], "name": row["name"]}
    return rendered


def _tool_document_export(args: dict[str, Any]) -> dict[str, Any]:
    row = _fetch_asset_row("documents", args.get("document_id"), str(args.get("code") or "").strip())
    cfg = json.loads(row["config_json"] or "{}")
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    fmt = str(args.get("format") or "docx").lower()
    include_b64 = bool(args.get("include_base64", False))
    rendered = render_document(cfg, runtime_params=params)
    title = str(row["name"] or f"document_{row['id']}")

    if fmt == "docx":
        raw = export_document_to_docx(cfg, rendered, title=title)
        ext, ctype = ".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    elif fmt == "wps":
        raw = export_document_to_wps(cfg, rendered, title=title)
        ext, ctype = ".wps", "application/vnd.ms-works"
    elif fmt == "doc":
        raw = export_document_to_doc(rendered, title=title)
        ext, ctype = ".doc", "application/msword"
    elif fmt == "pdf":
        raw = export_document_to_pdf(rendered, title=title)
        ext, ctype = ".pdf", "application/pdf"
    elif fmt == "ofd":
        raw = export_document_to_ofd(cfg, rendered, title=title)
        ext, ctype = ".ofd", "application/ofd"
    else:
        raw = export_document_to_html(rendered, title=title)
        ext, ctype = ".html", "text/html; charset=utf-8"

    artifact = _persist_export_artifact(f"{title}{ext}", raw, ctype, include_base64=include_b64)
    return {"document_id": row["id"], "name": title, "format": fmt, **artifact}


def _tool_document_smart_generate(args: dict[str, Any]) -> dict[str, Any]:
    ds_code = str(args["dataset_code"])
    title = str(args.get("title") or "")
    style = str(args.get("style") or "report")
    cfg = generate_smart_document_config(dataset_code=ds_code, title=title, style=style)
    out: dict[str, Any] = {"blocks": len(cfg.get("blocks") or []), "title": title or ds_code, "config": cfg}
    if args.get("save") is True:
        saved = _save_asset_generic(
            "documents",
            "document",
            {
                "name": title or f"{ds_code} 智能报告",
                "scene_code": str(args.get("scene_code") or "general"),
                "config": cfg,
                "version_note": "MCP 智能生成落库",
            },
        )
        out["saved"] = saved
    return out


def _tool_ai_nl_query(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question 不能为空")
    ds_id = args.get("datasource_id")
    lim = max(1, min(500, int(args.get("limit") or 100)))
    return nl_to_sql_query(question, datasource_id=int(ds_id) if ds_id is not None else None, limit=lim)


def _tool_ai_nl_modeling_draft(args: dict[str, Any]) -> dict[str, Any]:
    prompt = str(args.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("prompt 不能为空")
    ds_id = args.get("datasource_id")
    targets = args.get("targets") if isinstance(args.get("targets"), list) else ["dataset", "report", "dashboard", "document"]
    return generate_modeling_draft(
        prompt,
        datasource_id=int(ds_id) if ds_id is not None else None,
        sql=args.get("sql"),
        targets=targets,
        scene_code=str(args.get("scene_code") or "general"),
        save=bool(args.get("save", False)),
    )


def _tool_ai_chat2bi(args: dict[str, Any]) -> dict[str, Any]:
    question = str(args.get("question") or "").strip()
    if not question:
        raise ValueError("question 不能为空")
    ds_code = str(args.get("dataset_code") or "").strip() or None
    lim = max(1, min(500, int(args.get("limit") or 200)))
    return chat2bi_analyze(question, dataset_code=ds_code, limit=lim)


def _tool_ai_refine_template(args: dict[str, Any]) -> dict[str, Any]:
    tt = str(args.get("target_type") or "").lower()
    instruction = str(args.get("instruction") or "").strip()
    if tt not in ("report", "dashboard", "document") or not instruction:
        raise ValueError("target_type 必须为 report/dashboard/document 且 instruction 不能为空")
    tbl = {"report": "reports", "dashboard": "dashboards", "document": "documents"}[tt]
    if args.get("target_id") is not None:
        row = _fetch_asset_row(tbl, int(args["target_id"]))
        cfg = json.loads(row["config_json"] or "{}")
        cur_name = row["name"]
    elif isinstance(args.get("current_config"), dict):
        cfg = args["current_config"]
        cur_name = str(args.get("current_name") or "")
    else:
        raise ValueError("请提供 target_id 或 current_config")
    return ai_refine_template(tt, cfg, instruction, current_name=cur_name)


def _tool_tsdb_overview(_args: dict[str, Any]) -> dict[str, Any]:
    return {"overview": get_tsdb_overview(), "jobs": list_tsdb_jobs()}


def _tool_tsdb_query_samples(args: dict[str, Any]) -> dict[str, Any]:
    job_code = str(args.get("job_code") or "").strip()
    if not job_code:
        raise ValueError("job_code 不能为空")
    return query_tsdb_samples(
        job_code,
        window=str(args.get("window") or "raw"),
        agg=str(args.get("agg") or "avg"),
        device_id=str(args.get("device_id") or ""),
        metric=str(args.get("metric") or ""),
        limit=max(1, min(2000, int(args.get("limit") or 200))),
    )


def _tool_tsdb_job_control(args: dict[str, Any]) -> dict[str, Any]:
    job_id = int(args["job_id"])
    op = str(args.get("operation") or "").lower()
    if op == "start":
        return tsdb_ingest_manager.start_job(job_id)
    if op == "stop":
        return tsdb_ingest_manager.stop_job(job_id)
    if op == "pull":
        return pull_tsdb_job_once(job_id, simulate_points=int(args.get("simulate_points") or 0))
    if op == "materialize":
        return materialize_tsdb_dataset(job_id, mode=str(args.get("mode") or "pivot"))
    raise ValueError("operation 仅支持 start / stop / pull / materialize")


def _tool_edge_overview(args: dict[str, Any]) -> dict[str, Any]:
    node_code = str(args.get("node_code") or "").strip()
    limit = max(1, min(200, int(args.get("limit") or 30)))
    return {
        "overview": get_edge_sync_overview(),
        "nodes": list_edge_nodes(),
        "outbox": list_edge_outbox(node_code=node_code, limit=limit),
        "logs": list_edge_sync_logs(node_code=node_code, limit=limit),
    }


def _tool_edge_sync_control(args: dict[str, Any]) -> dict[str, Any]:
    node_code = str(args.get("node_code") or "").strip()
    op = str(args.get("operation") or "").lower()
    if not node_code:
        raise ValueError("node_code 不能为空")
    if op == "set_network":
        return set_edge_network_mode(node_code, str(args.get("network_mode") or "online"))
    if op == "sync_now":
        return sync_edge_node_now(node_code, respect_backoff=False)
    if op == "pull_templates":
        return pull_hq_templates_to_edge(node_code)
    raise ValueError("operation 仅支持 set_network / sync_now / pull_templates")


def _tool_scheduler_list_jobs(args: dict[str, Any]) -> dict[str, Any]:
    run_limit = max(1, min(100, int(args.get("run_limit") or 20)))
    with get_meta_conn() as conn:
        jobs = [dict(r) for r in conn.execute("SELECT * FROM scheduled_jobs ORDER BY id").fetchall()]
        runs = [dict(r) for r in conn.execute("SELECT * FROM job_runs ORDER BY id DESC LIMIT ?", (run_limit,)).fetchall()]
    return {"job_count": len(jobs), "jobs": jobs, "recent_runs": runs}


def _tool_scheduler_run_job(args: dict[str, Any]) -> dict[str, Any]:
    job_id = int(args["job_id"])
    return run_scheduled_job_now(job_id)


def _tool_version_list_and_diff(args: dict[str, Any]) -> dict[str, Any]:
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    va = args.get("version_id_a")
    vb = args.get("version_id_b")
    if va is not None and vb is not None:
        with get_meta_conn() as conn:
            ra = conn.execute("SELECT * FROM versions WHERE id = ?", (int(va),)).fetchone()
            rb = conn.execute("SELECT * FROM versions WHERE id = ?", (int(vb),)).fetchone()
        if not ra or not rb:
            raise ValueError("对比版本不存在")
        for rver in (ra, rb):
            tb = tbl_map.get(str(rver["target_type"] or "").lower())
            if tb:
                _fetch_asset_row(tb, int(rver["target_id"]))
        diff = compute_version_diff(ra["target_type"], json.loads(ra["config_json"] or "{}"), json.loads(rb["config_json"] or "{}"))
        return {
            "mode": "diff",
            "version_a": {"id": ra["id"], "version_no": ra["version_no"], "created_at": ra["created_at"]},
            "version_b": {"id": rb["id"], "version_no": rb["version_no"], "created_at": rb["created_at"]},
            "diff": diff,
        }
    tt = str(args.get("target_type") or "").lower()
    tid = int(args["target_id"])
    tb = tbl_map.get(tt)
    if tb:
        _fetch_asset_row(tb, tid)
    limit = max(1, min(100, int(args.get("limit") or 20)))
    with get_meta_conn() as conn:
        rows = conn.execute(
            "SELECT id, target_type, target_id, version_no, name, note, created_at FROM versions WHERE target_type = ? AND target_id = ? ORDER BY version_no DESC LIMIT ?",
            (tt, tid, limit),
        ).fetchall()
    return {"mode": "list", "target_type": tt, "target_id": tid, "count": len(rows), "items": [dict(r) for r in rows]}


def _tool_version_restore(args: dict[str, Any]) -> dict[str, Any]:
    vid = int(args["version_id"])
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    with get_meta_conn() as conn:
        ver = conn.execute("SELECT * FROM versions WHERE id = ?", (vid,)).fetchone()
        if not ver:
            raise ValueError(f"版本 #{vid} 不存在")
        tbl = tbl_map.get(ver["target_type"])
        if not tbl:
            raise ValueError(f"不支持恢复的资产类型: {ver['target_type']}")
        target_row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (int(ver["target_id"]),)).fetchone()
        if not target_row:
            raise ValueError(f"{ver['target_type']} #{ver['target_id']} 不存在")
        _assert_mcp_asset_access(tbl, dict(target_row), "edit")
        ts = now_iso()
        conn.execute(
            f"UPDATE {tbl} SET name = ?, config_json = ?, updated_at = ? WHERE id = ?",
            (ver["name"], ver["config_json"], ts, ver["target_id"]),
        )
        new_no = _record_version_mcp(
            conn,
            ver["target_type"],
            int(ver["target_id"]),
            ver["name"],
            ver["config_json"],
            f"MCP 回滚恢复至 v{ver['version_no']}",
        )
    return {
        "ok": True,
        "restored_from_version_id": vid,
        "restored_from_version_no": ver["version_no"],
        "new_version_no": new_no,
        "target_type": ver["target_type"],
        "target_id": ver["target_id"],
    }


def _tool_action_list_commands(args: dict[str, Any]) -> dict[str, Any]:
    only_enabled = bool(args.get("only_enabled", False))
    job_limit = max(1, min(100, int(args.get("job_limit") or 20)))
    cmds = list_action_commands(only_enabled=only_enabled)
    jobs = list_action_jobs(limit=job_limit)
    return {"command_count": len(cmds), "commands": cmds, "recent_jobs": jobs}


def _tool_action_exec_command(args: dict[str, Any]) -> dict[str, Any]:
    cmd_code = str(args.get("command_code") or "").strip()
    if not cmd_code:
        raise ValueError("command_code 不能为空")
    ctx = get_current_user_ctx()
    return execute_action_command(
        cmd_code,
        params=args.get("params") if isinstance(args.get("params"), dict) else {},
        mode=str(args.get("mode") or "sync"),
        trigger_source="mcp",
        operator=str(ctx.get("username") or "mcp"),
    )


def _tool_action_dataset_writeback(args: dict[str, Any]) -> dict[str, Any]:
    ds_code = str(args.get("dataset_code") or "").strip()
    updates = args.get("updates")
    if not ds_code or not isinstance(updates, list) or not updates:
        raise ValueError("必须提供 dataset_code 与非空 updates 列表")
    ctx = get_current_user_ctx()
    return execute_dataset_writeback(
        ds_code,
        updates,
        table_override=str(args.get("table_override") or ""),
        pk_override=str(args.get("pk_override") or ""),
        allowed_fields=args.get("allowed_fields") if isinstance(args.get("allowed_fields"), list) else None,
        reason=str(args.get("reason") or "MCP 受控写回"),
        mode=str(args.get("mode") or "update"),
        require_approval=bool(args.get("require_approval", False)),
        operator=str(ctx.get("username") or "mcp"),
    )


def _tool_action_db_mutate(args: dict[str, Any]) -> dict[str, Any]:
    table_name = str(args.get("table_name") or "").strip()
    set_values = args.get("set_values")
    if not table_name or not isinstance(set_values, dict) or not set_values:
        raise ValueError("必须提供 table_name 与非空 set_values 对象")
    ctx = get_current_user_ctx()
    return execute_db_mutate(
        table_name,
        set_values,
        where_values=args.get("where_values") if isinstance(args.get("where_values"), dict) else None,
        datasource_id=int(args["datasource_id"]) if args.get("datasource_id") is not None else None,
        mode=str(args.get("mode") or "update"),
        operator=str(ctx.get("username") or "mcp"),
    )


def _tool_action_writeback_rollback(args: dict[str, Any]) -> dict[str, Any]:
    batch_id = str(args.get("batch_id") or "").strip()
    if not batch_id:
        raise ValueError("batch_id 不能为空")
    ctx = get_current_user_ctx()
    return rollback_dataset_writeback(
        batch_id,
        datasource_id=int(args["datasource_id"]) if args.get("datasource_id") is not None else None,
        operator=str(ctx.get("username") or "mcp"),
    )


# ======================== 注册全量模块化工具 ========================


registry = McpToolRegistry()

# 1. platform 模块
registry.register(
    module="platform",
    action="overview",
    title="平台统计与集群健康概览",
    description="获取平台资产统计（场景/数据源/数据集/报表/大屏/文档/调度任务）、元数据存储引擎、活跃租约锁与慢查询概况",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_platform_overview,
    risk="safe",
)
registry.register(
    module="platform",
    action="manual_search",
    title="检索使用说明书",
    description="按关键词全文检索 Report 平台内置使用说明书章节与操作指引",
    input_schema={
        "type": "object",
        "properties": {
            "keyword": {"type": "string", "description": "搜索关键词，留空返回前若干章节目录"},
            "limit": {"type": "integer", "description": "最大返回条数（1-20），默认 8"},
        },
    },
    handler=_tool_platform_manual_search,
    risk="safe",
)
registry.register(
    module="platform",
    action="audit_logs",
    title="查询平台审计日志",
    description="查询平台近期 API 与 MCP 操作审计日志，支持按请求方法或关键词过滤",
    input_schema={
        "type": "object",
        "properties": {
            "method": {"type": "string", "description": "可选过滤方法，如 MCP / POST / PUT / DELETE"},
            "keyword": {"type": "string", "description": "路径、摘要或用户名关键词"},
            "limit": {"type": "integer", "description": "最大返回条数（1-200），默认 30"},
        },
    },
    handler=_tool_platform_audit_logs,
    risk="safe",
)
registry.register(
    module="platform",
    action="list_runtime_log_files",
    title="列出按天运行日志文件",
    description="列出按天滚动存储的运行日志文件（.log），支持按日期与文件名关键词过滤",
    input_schema={
        "type": "object",
        "properties": {
            "date": {"type": "string", "description": "可选日期过滤（格式 YYYY-MM-DD）"},
            "filename": {"type": "string", "description": "可选文件名关键词过滤"},
        },
    },
    handler=_tool_platform_list_runtime_log_files,
    risk="safe",
)
registry.register(
    module="platform",
    action="query_runtime_log_content",
    title="查询按天运行日志内容",
    description="查询按天运行日志文件（.log）明细内容，支持按日期、文件名、关键字、级别与条数上限过滤",
    input_schema={
        "type": "object",
        "properties": {
            "date": {"type": "string", "description": "可选日期过滤（格式 YYYY-MM-DD）"},
            "filename": {"type": "string", "description": "可选日志文件名（精确 .log 文件名或文件名关键词）"},
            "keyword": {"type": "string", "description": "可选日志内容关键字过滤"},
            "level": {
                "type": "string",
                "enum": ["", "INFO", "WARNING", "ERROR", "DEBUG"],
                "description": "可选日志级别过滤：INFO / WARNING / ERROR / DEBUG",
            },
            "log_type": {"type": "string", "description": "可选日志分类过滤（如 tsdb / formula / scheduler）"},
            "limit": {"type": "integer", "description": "返回条数上限（1-5000），默认 200"},
            "order": {
                "type": "string",
                "enum": ["desc", "asc"],
                "description": "排序方向：desc=最新在前（默认），asc=时间正序",
            },
        },
    },
    handler=_tool_platform_query_runtime_log_content,
    risk="safe",
)
registry.register(
    module="platform",
    action="get_runtime_log_retention",
    title="获取运行日志保留策略",
    description="获取按天运行日志文件的当前保留天数策略与日志目录配置",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_platform_get_runtime_log_retention,
    risk="safe",
)
registry.register(
    module="platform",
    action="set_runtime_log_retention",
    title="设置运行日志保留天数并清理",
    description="设置按天运行日志文件的保留天数（1..3650）并立即清理过期日志文件",
    input_schema={
        "type": "object",
        "properties": {
            "retention_days": {
                "type": "integer",
                "minimum": 1,
                "maximum": 3650,
                "description": "运行日志保留天数（1 到 3650 之间的整数）",
            },
        },
        "required": ["retention_days"],
    },
    handler=_tool_platform_set_runtime_log_retention,
    risk="write",
    idempotent=True,
)

# 2. scene 模块
registry.register(
    module="scene",
    action="list",
    title="列出业务场景",
    description="列出平台所有业务场景分类及各场景下的数据集、报表、大屏、文档资产数量",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_scene_list,
    risk="safe",
)
registry.register(
    module="scene",
    action="create",
    title="新建业务场景",
    description="创建新的业务场景分类（用于按业务域隔离管理数据集、报表、大屏与文档）",
    input_schema={
        "type": "object",
        "properties": {
            "code": {"type": "string", "description": "场景唯一编码（英文/数字/下划线）"},
            "name": {"type": "string", "description": "场景中文名称"},
            "description": {"type": "string", "description": "场景说明"},
            "sort_order": {"type": "integer", "description": "排序权重，默认 100"},
        },
        "required": ["code", "name"],
    },
    handler=_tool_scene_create,
    risk="write",
    idempotent=False,
)

# 3. datasource 模块
registry.register(
    module="datasource",
    action="list",
    title="列出数据源",
    description="列出已配置的数据源清单（敏感凭据自动脱敏），可选附带平台支持的数据源类型列表",
    input_schema={
        "type": "object",
        "properties": {
            "include_supported_types": {"type": "boolean", "description": "是否同时返回平台支持的数据源驱动类型"},
        },
    },
    handler=_tool_datasource_list,
    risk="safe",
)
registry.register(
    module="datasource",
    action="test",
    title="测试数据源连通性",
    description="测试指定 datasource_id 或临时连接配置的连通性与延迟",
    input_schema={
        "type": "object",
        "properties": {
            "datasource_id": {"type": "integer", "description": "已注册数据源 ID"},
            "type": {"type": "string", "description": "临时测试时的数据源类型"},
            "config": {"type": "object", "description": "临时测试时的连接配置 JSON"},
        },
    },
    handler=_tool_datasource_test,
    risk="safe",
    open_world=True,
)
registry.register(
    module="datasource",
    action="schema",
    title="探查数据源表结构",
    description="探查指定数据源的表、视图及字段结构（Schema）元数据",
    input_schema={
        "type": "object",
        "properties": {"datasource_id": {"type": "integer", "description": "数据源 ID"}},
        "required": ["datasource_id"],
    },
    handler=_tool_datasource_schema,
    risk="safe",
)

# 4. dataset 模块
registry.register(
    module="dataset",
    action="list",
    title="列出数据集",
    description="列出平台已注册的数据集（支持按场景 scene_code 与关键词过滤）",
    input_schema={
        "type": "object",
        "properties": {
            "scene_code": {"type": "string", "description": "可选业务场景编码"},
            "keyword": {"type": "string", "description": "可选编码或名称关键词"},
        },
    },
    handler=_tool_dataset_list,
    risk="safe",
)
registry.register(
    module="dataset",
    action="get",
    title="获取数据集详情",
    description="获取指定数据集的完整定义（SQL/查询语句、参数定义、字段元数据）",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string", "description": "数据集编码"},
            "dataset_id": {"type": "integer", "description": "数据集 ID（与 dataset_code 二选一）"},
        },
    },
    handler=_tool_dataset_get,
    risk="safe",
)
registry.register(
    module="dataset",
    action="query",
    title="执行数据集查询",
    description="按数据集编码执行只读查询并返回字段与明细行，支持动态运行时参数 params",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string", "description": "数据集编码"},
            "params": {"type": "object", "description": "可选运行时查询参数键值对"},
            "limit": {"type": "integer", "description": "返回最大行数（1-1000），默认 50"},
            "use_cache": {"type": "boolean", "description": "是否使用查询缓存，默认 true"},
        },
        "required": ["dataset_code"],
    },
    handler=_tool_dataset_query,
    risk="safe",
)
registry.register(
    module="dataset",
    action="create",
    title="创建或更新数据集",
    description="新建或更新只读 SQL/JSON/API 数据集（传入 dataset_id 为更新，SQL 类型自动进行只读安全校验）",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_id": {"type": "integer", "description": "可选，传入则更新已有数据集"},
            "datasource_id": {"type": "integer", "description": "关联数据源 ID，默认 1"},
            "code": {"type": "string", "description": "数据集唯一编码"},
            "name": {"type": "string", "description": "数据集名称"},
            "type": {"type": "string", "enum": ["sql", "json", "api"], "description": "数据集类型，默认 sql"},
            "query_text": {"type": "string", "description": "只读 SELECT SQL 或 JSON/API 查询体"},
            "params": {"type": "array", "description": "可选参数定义列表"},
            "config": {"type": "object", "description": "可选扩展配置"},
            "scene_code": {"type": "string", "description": "归属业务场景编码，默认 general"},
        },
    },
    handler=_tool_dataset_create,
    risk="write",
    idempotent=False,
)
registry.register(
    module="dataset",
    action="schema_drift",
    title="检测数据集字段漂移",
    description="对比数据集定义字段与上游真实表结构，检测新增、缺失或更名的 Schema Drift",
    input_schema={
        "type": "object",
        "properties": {"dataset_code": {"type": "string", "description": "可选指定数据集编码，留空扫描全部"}},
    },
    handler=_tool_dataset_schema_drift,
    risk="safe",
)

# 5. template 模块
registry.register(
    module="template",
    action="list",
    title="列出平台资产模板",
    description="列出平台表单、大屏、文档、门户模板清单（支持按类型、场景和关键词过滤）",
    input_schema={
        "type": "object",
        "properties": {
            "target_type": {"type": "string", "enum": ["report", "dashboard", "document", "portal", "web_site", "all"]},
            "scene_code": {"type": "string"},
            "keyword": {"type": "string"},
        },
    },
    handler=_tool_template_list,
    risk="safe",
)
registry.register(
    module="template",
    action="gallery_list",
    title="列出场景模板中心",
    description="列出内置场景模板中心可供一键安装的精选行业模板（表单/大屏/文档）",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_template_gallery_list,
    risk="safe",
)
registry.register(
    module="template",
    action="gallery_install",
    title="安装模板中心模板",
    description="从场景模板中心按 key 一键安装模板至指定业务场景",
    input_schema={
        "type": "object",
        "properties": {
            "key": {"type": "string", "description": "模板中心 key"},
            "title": {"type": "string", "description": "可选自定义名称"},
            "dataset_code": {"type": "string", "description": "可选绑定的数据集编码"},
            "scene_code": {"type": "string", "description": "目标业务场景编码，默认 general"},
        },
        "required": ["key"],
    },
    handler=_tool_template_gallery_install,
    risk="write",
    idempotent=False,
)
registry.register(
    module="template",
    action="delete",
    title="软删除模板资产",
    description="将指定报表、大屏、文档或门户模板移入回收站（可从回收站恢复）",
    input_schema={
        "type": "object",
        "properties": {
            "target_type": {"type": "string", "enum": ["report", "dashboard", "document", "portal", "web_site"]},
            "target_id": {"type": "integer", "description": "目标资产 ID"},
        },
        "required": ["target_type", "target_id"],
    },
    handler=_tool_template_delete,
    risk="high_risk",
    risk_tag="[高危·变更]",
    confirm_required=True,
    destructive=True,
    idempotent=True,
)

# 6. report 模块
registry.register(
    module="report",
    action="get",
    title="获取报表配置",
    description="读取指定类 Excel 报表的完整设计配置（支持按 report_id 或 code）",
    input_schema={
        "type": "object",
        "properties": {
            "report_id": {"type": "integer"},
            "code": {"type": "string"},
        },
    },
    handler=_tool_report_get,
    risk="safe",
)
registry.register(
    module="report",
    action="save",
    title="保存或更新报表",
    description="新建或更新类 Excel 报表模板配置（传入 report_id 为更新）并自动留存历史版本快照",
    input_schema={
        "type": "object",
        "properties": {
            "report_id": {"type": "integer", "description": "可选，传入则更新已有报表"},
            "name": {"type": "string", "description": "报表名称"},
            "code": {"type": "string", "description": "可选唯一编码"},
            "category": {"type": "string"},
            "scene_code": {"type": "string"},
            "description": {"type": "string"},
            "config": {"type": "object", "description": "报表完整配置 JSON"},
            "version_note": {"type": "string", "description": "本次保存的版本备注"},
        },
        "required": ["config"],
    },
    handler=_tool_report_save,
    risk="write",
    idempotent=False,
)
registry.register(
    module="report",
    action="render",
    title="渲染计算报表",
    description="执行报表数据绑定、动态扩展与公式计算，返回渲染后的单元格矩阵与参数状态",
    input_schema={
        "type": "object",
        "properties": {
            "report_id": {"type": "integer"},
            "code": {"type": "string"},
            "params": {"type": "object", "description": "运行时查询参数"},
            "max_rows_preview": {"type": "integer", "description": "每个 Sheet 最大返回行数（1-500），默认 100"},
        },
    },
    handler=_tool_report_render,
    risk="safe",
)
registry.register(
    module="report",
    action="export",
    title="导出报表文件",
    description="将报表导出为 xlsx / xlsx_fast / csv / html / pdf / docx / ofd / json，持久化返回可下载 URL 与文件元数据",
    input_schema={
        "type": "object",
        "properties": {
            "report_id": {"type": "integer"},
            "code": {"type": "string"},
            "format": {"type": "string", "enum": ["xlsx", "xlsx_fast", "csv", "html", "pdf", "docx", "ofd", "json"]},
            "params": {"type": "object"},
            "sheet_index": {"type": "integer", "description": "导出 CSV 时的 Sheet 索引，默认 0"},
            "include_base64": {"type": "boolean", "description": "是否附带完整 Base64 内容（≤5MB），默认 false"},
        },
    },
    handler=_tool_report_export,
    risk="safe",
)
registry.register(
    module="report",
    action="smart_generate",
    title="智能生成报表",
    description="基于指定数据集智能生成类 Excel 统计表单配置，可选 save=true 直接落库",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string"},
            "title": {"type": "string"},
            "style": {"type": "string", "enum": ["summary", "detail", "cross"]},
            "save": {"type": "boolean", "description": "是否直接落库保存，默认 false"},
            "scene_code": {"type": "string"},
        },
        "required": ["dataset_code"],
    },
    handler=_tool_report_smart_generate,
    risk="write",
    idempotent=False,
)
registry.register(
    module="report",
    action="eval_python",
    title="试算 Python 报表公式",
    description="在安全 AST 白名单沙箱中试算 =PY(...) Python 报表公式",
    input_schema={
        "type": "object",
        "properties": {
            "formula": {"type": "string", "description": "以 =PY( 开头或纯表达式代码"},
        },
        "required": ["formula"],
    },
    handler=_tool_report_eval_python,
    risk="safe",
)

# 7. dashboard 模块
registry.register(
    module="dashboard",
    action="get",
    title="获取大屏配置",
    description="读取指定可视化大屏的画布、多页签与全部组件配置",
    input_schema={
        "type": "object",
        "properties": {
            "dashboard_id": {"type": "integer"},
            "code": {"type": "string"},
        },
    },
    handler=_tool_dashboard_get,
    risk="safe",
)
registry.register(
    module="dashboard",
    action="save",
    title="保存或更新大屏",
    description="新建或更新 BI 可视化大屏配置（传入 dashboard_id 为更新）并自动留存历史版本快照",
    input_schema={
        "type": "object",
        "properties": {
            "dashboard_id": {"type": "integer"},
            "name": {"type": "string"},
            "code": {"type": "string"},
            "category": {"type": "string"},
            "scene_code": {"type": "string"},
            "description": {"type": "string"},
            "config": {"type": "object"},
            "version_note": {"type": "string"},
        },
        "required": ["config"],
    },
    handler=_tool_dashboard_save,
    risk="write",
    idempotent=False,
)
registry.register(
    module="dashboard",
    action="data",
    title="拉取大屏组件数据",
    description="并发执行大屏内所有组件绑定的数据集并返回实时数据与错误诊断",
    input_schema={
        "type": "object",
        "properties": {
            "dashboard_id": {"type": "integer"},
            "code": {"type": "string"},
            "params": {"type": "object"},
            "page_index": {"type": "integer", "description": "多页大屏时可选指定页索引"},
            "only_datasets": {"type": "array", "items": {"type": "string"}, "description": "可选仅刷新指定数据集列表"},
            "limit": {"type": "integer", "description": "单数据集最大返回行数，默认 200"},
        },
    },
    handler=_tool_dashboard_data,
    risk="safe",
)
registry.register(
    module="dashboard",
    action="smart_generate",
    title="智能生成大屏",
    description="基于指定数据集智能生成 BI 监控大屏配置，可选 save=true 直接落库",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string"},
            "title": {"type": "string"},
            "style": {"type": "string"},
            "save": {"type": "boolean"},
            "scene_code": {"type": "string"},
        },
        "required": ["dataset_code"],
    },
    handler=_tool_dashboard_smart_generate,
    risk="write",
    idempotent=False,
)

# 8. document 模块
registry.register(
    module="document",
    action="get",
    title="获取文档配置",
    description="读取指定类 Word 动态文档模板的块结构、静态表格、页眉页脚与版式配置",
    input_schema={
        "type": "object",
        "properties": {
            "document_id": {"type": "integer"},
            "code": {"type": "string"},
        },
    },
    handler=_tool_document_get,
    risk="safe",
)
registry.register(
    module="document",
    action="save",
    title="保存或更新文档",
    description="新建或更新类 Word 文档模板配置（传入 document_id 为更新）并自动留存历史版本快照",
    input_schema={
        "type": "object",
        "properties": {
            "document_id": {"type": "integer"},
            "name": {"type": "string"},
            "code": {"type": "string"},
            "category": {"type": "string"},
            "scene_code": {"type": "string"},
            "description": {"type": "string"},
            "config": {"type": "object"},
            "version_note": {"type": "string"},
        },
        "required": ["config"],
    },
    handler=_tool_document_save,
    risk="write",
    idempotent=False,
)
registry.register(
    module="document",
    action="render",
    title="渲染动态文档",
    description="渲染指定文档模板，解析动态变量、表达式、明细表与图表数据",
    input_schema={
        "type": "object",
        "properties": {
            "document_id": {"type": "integer"},
            "code": {"type": "string"},
            "params": {"type": "object"},
        },
    },
    handler=_tool_document_render,
    risk="safe",
)
registry.register(
    module="document",
    action="export",
    title="导出文档文件",
    description="将文档模板导出为 docx / wps / doc / pdf / ofd / html，落盘返回可下载 URL、字节数与 Base64 摘要",
    input_schema={
        "type": "object",
        "properties": {
            "document_id": {"type": "integer"},
            "code": {"type": "string"},
            "format": {"type": "string", "enum": ["docx", "wps", "doc", "pdf", "ofd", "html"]},
            "params": {"type": "object"},
            "include_base64": {"type": "boolean", "description": "是否附带完整 Base64 内容（≤5MB），默认 false"},
        },
    },
    handler=_tool_document_export,
    risk="safe",
)
registry.register(
    module="document",
    action="smart_generate",
    title="智能生成文档",
    description="基于指定数据集智能生成类 Word 动态分析报告配置，可选 save=true 直接落库",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string"},
            "title": {"type": "string"},
            "style": {"type": "string"},
            "save": {"type": "boolean"},
            "scene_code": {"type": "string"},
        },
        "required": ["dataset_code"],
    },
    handler=_tool_document_smart_generate,
    risk="write",
    idempotent=False,
)

# 9. ai 模块
registry.register(
    module="ai",
    action="nl_query",
    title="自然语言取数（NL2SQL）",
    description="根据自然语言业务问题自动生成只读 SQL 并试跑返回结构化查询结果",
    input_schema={
        "type": "object",
        "properties": {
            "question": {"type": "string", "description": "自然语言查询问题"},
            "datasource_id": {"type": "integer", "description": "可选目标数据源 ID"},
            "limit": {"type": "integer", "description": "最大返回行数（1-500），默认 100"},
        },
        "required": ["question"],
    },
    handler=_tool_ai_nl_query,
    risk="safe",
)
registry.register(
    module="ai",
    action="nl_modeling_draft",
    title="自然语言四件套建模",
    description="按自然语言需求一键生成数据集、报表、大屏、文档四件套建模草稿，支持 save=true 原子落库",
    input_schema={
        "type": "object",
        "properties": {
            "prompt": {"type": "string", "description": "建模需求描述"},
            "datasource_id": {"type": "integer"},
            "sql": {"type": "string", "description": "可选手工指定只读 SQL"},
            "targets": {"type": "array", "items": {"type": "string", "enum": ["dataset", "report", "dashboard", "document"]}},
            "scene_code": {"type": "string"},
            "save": {"type": "boolean", "description": "是否直接原子落库，默认 false"},
        },
        "required": ["prompt"],
    },
    handler=_tool_ai_nl_modeling_draft,
    risk="write",
    idempotent=False,
)
registry.register(
    module="ai",
    action="chat2bi",
    title="Chat2BI 对话分析",
    description="针对指定数据集或全平台数据执行 Chat2BI 对话分析，返回指标结论与推荐图表配置",
    input_schema={
        "type": "object",
        "properties": {
            "question": {"type": "string"},
            "dataset_code": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["question"],
    },
    handler=_tool_ai_chat2bi,
    risk="safe",
)
registry.register(
    module="ai",
    action="refine_template",
    title="AI 对话式优化模板",
    description="按自然语言修改指令生成现有报表/大屏/文档模板的优化后配置预览（不直接覆写原库）",
    input_schema={
        "type": "object",
        "properties": {
            "target_type": {"type": "string", "enum": ["report", "dashboard", "document"]},
            "target_id": {"type": "integer", "description": "已有模板 ID（与 current_config 二选一）"},
            "current_config": {"type": "object"},
            "current_name": {"type": "string"},
            "instruction": {"type": "string", "description": "自然语言修改指令"},
        },
        "required": ["target_type", "instruction"],
    },
    handler=_tool_ai_refine_template,
    risk="safe",
)

# 10. tsdb 模块
registry.register(
    module="tsdb",
    action="overview",
    title="时序高频采集概览",
    description="获取 TDengine / InfluxDB / ClickHouse 时序高频采集任务列表与全局运行状态",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_tsdb_overview,
    risk="safe",
)
registry.register(
    module="tsdb",
    action="query_samples",
    title="查询时序采样数据",
    description="查询指定时序采集任务的原始或降采样（avg/max/min/sum）测点数据",
    input_schema={
        "type": "object",
        "properties": {
            "job_code": {"type": "string", "description": "时序采集任务编码"},
            "window": {"type": "string", "description": "降采样窗口，如 raw / 1m / 5m / 1h"},
            "agg": {"type": "string", "enum": ["avg", "max", "min", "sum", "last"]},
            "device_id": {"type": "string"},
            "metric": {"type": "string"},
            "limit": {"type": "integer"},
        },
        "required": ["job_code"],
    },
    handler=_tool_tsdb_query_samples,
    risk="safe",
)
registry.register(
    module="tsdb",
    action="job_control",
    title="控制时序采集任务",
    description="启动、停止、单次拉取或物化时序高频采集任务（影响后台采集线程与数据物化）",
    input_schema={
        "type": "object",
        "properties": {
            "job_id": {"type": "integer", "description": "时序采集任务 ID"},
            "operation": {"type": "string", "enum": ["start", "stop", "pull", "materialize"]},
            "simulate_points": {"type": "integer", "description": "operation=pull 时可选模拟点数"},
            "mode": {"type": "string", "enum": ["pivot", "long"], "description": "operation=materialize 时物化形态"},
        },
        "required": ["job_id", "operation"],
    },
    handler=_tool_tsdb_job_control,
    risk="high_risk",
    risk_tag="[高危·控机/采集控制]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)

# 11. edge 模块
registry.register(
    module="edge",
    action="overview",
    title="边缘同步状态概览",
    description="查看边缘站区断网缓存节点清单、Outbox 积压队列与近期同步日志",
    input_schema={
        "type": "object",
        "properties": {
            "node_code": {"type": "string", "description": "可选按节点编码过滤"},
            "limit": {"type": "integer"},
        },
    },
    handler=_tool_edge_overview,
    risk="safe",
)
registry.register(
    module="edge",
    action="sync_control",
    title="控制边缘站区同步",
    description="切换边缘节点网络模式（online/offline）、立即触发断网补传同步或拉取总部模板",
    input_schema={
        "type": "object",
        "properties": {
            "node_code": {"type": "string", "description": "边缘节点编码"},
            "operation": {"type": "string", "enum": ["set_network", "sync_now", "pull_templates"]},
            "network_mode": {"type": "string", "enum": ["online", "offline"], "description": "operation=set_network 时必填"},
        },
        "required": ["node_code", "operation"],
    },
    handler=_tool_edge_sync_control,
    risk="high_risk",
    risk_tag="[高危·边端控制]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)

# 12. scheduler 模块
registry.register(
    module="scheduler",
    action="list_jobs",
    title="列出定时调度任务",
    description="列出定时报表分发与指标阈值预警任务及最近执行记录",
    input_schema={
        "type": "object",
        "properties": {"run_limit": {"type": "integer", "description": "最近执行记录条数，默认 20"}},
    },
    handler=_tool_scheduler_list_jobs,
    risk="safe",
)
registry.register(
    module="scheduler",
    action="run_job",
    title="手动触发调度任务",
    description="立即触发执行指定的定时报表或预警调度任务一次",
    input_schema={
        "type": "object",
        "properties": {"job_id": {"type": "integer", "description": "定时任务 ID"}},
        "required": ["job_id"],
    },
    handler=_tool_scheduler_run_job,
    risk="write",
    idempotent=False,
    open_world=True,
)

# 13. version 模块
registry.register(
    module="version",
    action="list_and_diff",
    title="版本历史与结构对比",
    description="查询报表/大屏/文档历史版本清单，或传入 version_id_a + version_id_b 执行可视化结构 Diff 对比",
    input_schema={
        "type": "object",
        "properties": {
            "target_type": {"type": "string", "enum": ["report", "dashboard", "document"]},
            "target_id": {"type": "integer"},
            "version_id_a": {"type": "integer", "description": "对比模式：旧版本 ID"},
            "version_id_b": {"type": "integer", "description": "对比模式：新版本 ID"},
            "limit": {"type": "integer"},
        },
    },
    handler=_tool_version_list_and_diff,
    risk="safe",
)
registry.register(
    module="version",
    action="restore",
    title="回滚恢复历史版本",
    description="将报表、大屏或文档覆写恢复至指定历史版本快照并自动生成新版本记录",
    input_schema={
        "type": "object",
        "properties": {"version_id": {"type": "integer", "description": "目标历史版本 ID"}},
        "required": ["version_id"],
    },
    handler=_tool_version_restore,
    risk="high_risk",
    risk_tag="[高危·变更]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)

# 14. action 模块（高危写库与控机命令集中治理）
registry.register(
    module="action",
    action="list_commands",
    title="列出受控动作与命令白名单",
    description="列出平台已注册的受控命令白名单及近期动作执行作业历史",
    input_schema={
        "type": "object",
        "properties": {
            "only_enabled": {"type": "boolean"},
            "job_limit": {"type": "integer"},
        },
    },
    handler=_tool_action_list_commands,
    risk="safe",
)
registry.register(
    module="action",
    action="exec_command",
    title="执行受控控机命令",
    description="按白名单 command_code 执行平台预注册的受控系统/设备/脚本命令（受超时、白名单与全量审计约束）",
    input_schema={
        "type": "object",
        "properties": {
            "command_code": {"type": "string", "description": "已注册的受控命令编码"},
            "params": {"type": "object", "description": "命令参数键值对"},
            "mode": {"type": "string", "enum": ["sync", "async"], "description": "执行模式，默认 sync"},
        },
        "required": ["command_code"],
    },
    handler=_tool_action_exec_command,
    risk="high_risk",
    risk_tag="[高危·控机命令]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
    open_world=True,
)
registry.register(
    module="action",
    action="dataset_writeback",
    title="数据集在线写回",
    description="向数据集对应的底层业务表执行受控数据写回（支持 require_approval=true 走审批流并记录回滚批次）",
    input_schema={
        "type": "object",
        "properties": {
            "dataset_code": {"type": "string", "description": "目标数据集编码"},
            "updates": {"type": "array", "items": {"type": "object"}, "description": "待写回记录列表（需含主键）"},
            "table_override": {"type": "string"},
            "pk_override": {"type": "string"},
            "allowed_fields": {"type": "array", "items": {"type": "string"}},
            "reason": {"type": "string", "description": "写回原因说明"},
            "mode": {"type": "string", "enum": ["update", "insert", "upsert"]},
            "require_approval": {"type": "boolean", "description": "是否进入人工审批队列，默认 false"},
        },
        "required": ["dataset_code", "updates"],
    },
    handler=_tool_action_dataset_writeback,
    risk="high_risk",
    risk_tag="[高危·写库]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)
registry.register(
    module="action",
    action="db_mutate",
    title="受控业务表变更",
    description="直接对指定业务表执行受控 UPDATE / INSERT 数据变更操作",
    input_schema={
        "type": "object",
        "properties": {
            "table_name": {"type": "string", "description": "目标业务表名"},
            "set_values": {"type": "object", "description": "要写入的字段键值"},
            "where_values": {"type": "object", "description": "更新条件键值（update 模式必填）"},
            "datasource_id": {"type": "integer"},
            "mode": {"type": "string", "enum": ["update", "insert"]},
        },
        "required": ["table_name", "set_values"],
    },
    handler=_tool_action_db_mutate,
    risk="high_risk",
    risk_tag="[高危·写库]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)
registry.register(
    module="action",
    action="writeback_rollback",
    title="回滚数据写回批次",
    description="按批次号 batch_id 回滚一次历史数据集写回操作，恢复写回前旧值",
    input_schema={
        "type": "object",
        "properties": {
            "batch_id": {"type": "string", "description": "写回批次号"},
            "datasource_id": {"type": "integer"},
        },
        "required": ["batch_id"],
    },
    handler=_tool_action_writeback_rollback,
    risk="high_risk",
    risk_tag="[高危·写库回滚]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)

# ======================== v22.3 网站设计器 & 三端可视化/形状目录工具 ========================

_WIDGET_CATALOG_GROUPS: list[dict[str, Any]] = [
    {
        "group": "industrial_curves",
        "title": "工业曲线与包络带",
        "items": [
            {"type": "ts_curve", "name": "多尺度交互式时序曲线", "features": "支持纵表与横表(v1..v96/val1..val24/d1..d31)、行级point_count、双形态包络带(l1,p1,u1与多行配对)、越限红圈、拖拽调曲线单条SQL原子写回与回滚"},
            {"type": "xy_curve", "name": "特性曲线 (XY)", "features": "支持成对横表(p1,o1..pN,oN如柴发功率-油耗曲线)与纵表(X,Y列)、平滑样条、按point_count动态点数截断"},
        ],
    },
    {
        "group": "office_charts",
        "title": "Excel/WPS 补缺 9 款 Office 图表（三端共享）",
        "items": [
            {"type": "ec_histogram_pareto", "name": "直方图/柏拉图", "features": "柱状频次+累计百分比折线双轴"},
            {"type": "ec_stacked_bar", "name": "堆积柱状图", "features": "支持标准绝对值堆积与100%百分比堆积(style.stackPct)"},
            {"type": "ec_hbar", "name": "条形排行图", "features": "水平排序柱状图，适合TopN对比"},
            {"type": "ec_area_stack", "name": "堆积面积图", "features": "多系列平滑堆积面积趋势"},
            {"type": "ec_nested_pie", "name": "多层嵌套环图", "features": "内外双环对比占比"},
            {"type": "ec_radial_bar", "name": "玉珏径向柱图", "features": "极坐标圆弧排行对比"},
            {"type": "ec_dumbbell", "name": "哑铃/区间图", "features": "起止值/双指标差值区间对比"},
            {"type": "ec_mindmap", "name": "思维导图/树图", "features": "支持正交树状(orthogonal)与径向发散(radial)布局(style.mindmapLayout)"},
            {"type": "ec_race_bar", "name": "动态排行条形图", "features": "时间帧自动轮播动态排行，带播放/暂停"},
        ],
    },
    {
        "group": "basic_and_echarts",
        "title": "基础图表与 ECharts 高阶",
        "items": [
            {"type": "bar", "name": "柱状图"}, {"type": "line", "name": "折线图"}, {"type": "pie", "name": "环形/饼图"},
            {"type": "combo", "name": "柱线双轴组合图"}, {"type": "gauge", "name": "仪表盘"}, {"type": "liquid", "name": "波浪水球"},
            {"type": "radar", "name": "雷达图"}, {"type": "funnel", "name": "转化漏斗"}, {"type": "scatter", "name": "气泡散点"},
            {"type": "table", "name": "滚屏/交互数据表"}, {"type": "kpi", "name": "KPI 指标卡"},
            {"type": "title", "name": "标题栏"}, {"type": "wordcloud", "name": "权重词云"},
            {"type": "progress", "name": "进度排行"}, {"type": "clock", "name": "实时时钟"},
            {"type": "marquee", "name": "跑马灯"}, {"type": "filter", "name": "联动筛选"},
            {"type": "image", "name": "图片/Logo"}, {"type": "iframe", "name": "Iframe 嵌入"},
            {"type": "status", "name": "状态指示灯"}, {"type": "carousel_card", "name": "轮播指标卡"},
            {"type": "ec_sankey", "name": "桑基图"}, {"type": "ec_sunburst", "name": "旭日图"}, {"type": "ec_treemap", "name": "矩形树图"},
            {"type": "ec_heatmap", "name": "矩阵热力图"}, {"type": "ec_waterfall", "name": "瀑布图"}, {"type": "ec_bullet", "name": "子弹图"},
            {"type": "ec_calendar_heat", "name": "日历热力图"}, {"type": "ec_boxplot", "name": "箱线图"}, {"type": "ec_candlestick", "name": "K线图"},
            {"type": "ec_graph", "name": "关系拓扑图"}, {"type": "ec_polar", "name": "极坐标玫瑰"}, {"type": "ec_pictorial", "name": "象形电池柱"},
            {"type": "ec_parallel", "name": "平行多维图"}, {"type": "ec_themeriver", "name": "主题河流图"}, {"type": "ec_effect_scatter", "name": "涟漪气泡图"},
        ],
    },
    {
        "group": "pro_and_3d_geo",
        "title": "3D / 专业引擎与空间地图",
        "items": [
            {"type": "gl_bar3d", "name": "3D柱状图(ECharts-GL)"}, {"type": "gl_surface3d", "name": "3D曲面图"},
            {"type": "gl_scatter3d", "name": "3D散点图"}, {"type": "gl_globe", "name": "3D地球飞线"},
            {"type": "viz_uplot_scope", "name": "高频示波器(uPlot)"}, {"type": "viz_mermaid", "name": "流程图/架构图(Mermaid)"},
            {"type": "viz_cyto_topo", "name": "网络拓扑图(Cytoscape)"}, {"type": "viz_gantt", "name": "甘特排程图"},
            {"type": "viz_timeline", "name": "时序事件轴"}, {"type": "map", "name": "离线飞线地图"},
            {"type": "geo_point_2d", "name": "Deck.gl 点图层"}, {"type": "geo_arc_3d", "name": "Deck.gl 3D弧线"},
            {"type": "geo_column_3d", "name": "Deck.gl 3D空间柱状图"}, {"type": "geo_hex_3d", "name": "Deck.gl 3D蜂窝聚合图"},
            {"type": "geo_heatmap", "name": "Deck.gl 地图热力图"}, {"type": "geo_path_line", "name": "Deck.gl 地图轨迹/管网线"},
            {"type": "geo_polygon_3d", "name": "Deck.gl 2D/3D区域面/白模"}, {"type": "geo_grid_3d", "name": "Deck.gl 3D栅格矩阵图"},
            {"type": "l7_point_bubble", "name": "AntV L7 气泡图"}, {"type": "l7_line_arc", "name": "AntV L7 航线图"},
            {"type": "l7_point_3d", "name": "AntV L7 3D立体柱点图"}, {"type": "l7_heatmap_3d", "name": "AntV L7 3D峰峦热力图"},
            {"type": "l7_line_path", "name": "AntV L7 路径流光图"}, {"type": "l7_polygon_3d", "name": "AntV L7 3D区域拔高面"},
        ],
    },
    {
        "group": "qt_controls_and_shapes",
        "title": "Qt 专业交互控件 / 容器与 151 矢量形状",
        "items": [
            {"type": "ctrl_input", "name": "输入框"}, {"type": "ctrl_select", "name": "下拉框"}, {"type": "ctrl_button", "name": "按钮"},
            {"type": "ctrl_switch", "name": "开关"}, {"type": "ctrl_slider", "name": "滑块"}, {"type": "ctrl_dial", "name": "旋钮(QDial)"},
            {"type": "ctrl_label", "name": "实时值标签"}, {"type": "ctrl_date", "name": "日期选择器"}, {"type": "ctrl_time", "name": "时刻选择器"},
            {"type": "ctrl_textarea", "name": "多行文本"}, {"type": "ctrl_checkbox", "name": "复选框"}, {"type": "ctrl_radio", "name": "分段单选"},
            {"type": "ctrl_tabs", "name": "页签条"}, {"type": "ctrl_timer", "name": "定时器"}, {"type": "ctrl_log", "name": "指令回显终端"},
            {"type": "ctrl_spinbox", "name": "数值微调"}, {"type": "ctrl_progress_bar", "name": "进度负荷条"}, {"type": "ctrl_led", "name": "状态信号灯"},
            {"type": "ctrl_lcd", "name": "数码管屏"}, {"type": "ctrl_date_range", "name": "快捷时间范围"}, {"type": "ctrl_split_button", "name": "分割菜单按钮"},
            {"type": "ctrl_status_bar", "name": "底部状态栏"}, {"type": "ctrl_range_slider", "name": "双滑块区间条"}, {"type": "ctrl_calendar", "name": "月历排班面板"},
            {"type": "ctrl_transfer", "name": "双列穿梭框"},
            {"type": "ctrl_tree", "name": "树形导航"}, {"type": "ctrl_tree_table", "name": "树表格"}, {"type": "ctrl_prop_table", "name": "属性表"},
            {"type": "ctrl_tab_container", "name": "多页签容器"}, {"type": "ctrl_splitter", "name": "分割容器"}, {"type": "ctrl_dialog", "name": "弹窗容器"},
            {"type": "ctrl_group_box", "name": "分组框"}, {"type": "ctrl_stack_container", "name": "堆叠容器"}, {"type": "ctrl_layout_box", "name": "弹性布局"},
            {"type": "ctrl_scroll_area", "name": "滚动区域"}, {"type": "ctrl_toolbox", "name": "手风琴抽屉"}, {"type": "ctrl_dock", "name": "可停靠面板"},
            {"type": "ctrl_wizard", "name": "多步向导"}, {"type": "ctrl_mdi", "name": "多子窗工作区"},
            {"type": "shape", "name": "三端共享矢量形状", "features": f"支持 8 大类 {len(DOC_SHAPES_FLAT)} 种 Word/WPS 矢量形状，通过 style.shapeType 指定 ID，详见 widget_shapes_catalog"},
        ],
    },
    {
        "group": "v23_pro_composite",
        "title": "v23 精装复合微件（商业级大屏高频组件）",
        "items": [
            {"type": "page_nav", "name": "多页联动导航条", "features": "支持 capsule / gold_chamfer / industrial_pill / light_pill 四套导航外观，支持切页联动"},
            {"type": "pk_bar", "name": "双向对称 PK 条", "features": "左右双指标镜像对比柱条，支持自定义左右标题与配色"},
            {"type": "peak_bar", "name": "尖峰渐变柱图", "features": "山峰三角渐变柱+顶点高光脉冲，适配能源/算力峰值态势"},
            {"type": "multi_gauge", "name": "多环仪表盘组", "features": "同卡多环（2~4环）达成率监控仪表盘"},
            {"type": "quad_kpi", "name": "四象限中心环卡", "features": "中心汇总圆环 + 四象限子指标分布卡"},
            {"type": "alert_feed", "name": "预警事件滚动流", "features": "分级红/黄/蓝实时告警滚屏事件卡片"},
            {"type": "device_lamp", "name": "设备状态灯牌", "features": "工业/算力设备在线/告警/离线状态灯牌阵列"},
        ],
    },
    {
        "group": "v24_open_source_pro",
        "title": "v24.1 开源王牌可视化组件（TradingView / ecStat / SCADA / HLS / 统计分析）",
        "items": [
            {"type": "viz_tv_chart", "name": "行情时序图 (TradingView)", "features": "Lightweight Charts 4.2.3 驱动，支持面积/基线/K线/柱量四模切换与十字准星"},
            {"type": "ec_regression", "name": "回归聚类统计 (ecStat)", "features": "echarts-stat 1.2.0 驱动，支持线性/多项式/指数回归拟合与 K-Means 聚类"},
            {"type": "ec_chord", "name": "关系流向弦图", "features": "环形弧弦流量关系图，悬停聚焦相邻链路"},
            {"type": "ec_violin", "name": "小提琴分布图", "features": "KDE 核密度估计曲线叠加四分位箱线与中位数点"},
            {"type": "ec_matrix_corr", "name": "相关性热力矩阵", "features": "实时计算多列数值皮尔逊相关系数矩阵 r∈[-1,1]"},
            {"type": "scada_flow", "name": "SCADA 工艺组态", "features": "对标 FUXA 纯 SVG 工业组态（储罐液位/旋转叶轮/阀门/管网流动动画）"},
            {"type": "pivot_spark", "name": "透视迷你图矩阵", "features": "表内 SVG 微折线 Sparkline + 条件热力底色 + 环比箭头 + 排序汇总"},
            {"type": "viz_hls_video", "name": "视频监控流 (HLS)", "features": "hls.js 1.5.17 驱动，支持 .m3u8/.mp4 直播流与离线安防巡检态势兜底"},
        ],
    },
]

_V23_PRO_SKINS = [
    {"key": "deep_blue", "name": "深海科技蓝"},
    {"key": "black_gold", "name": "典雅黑金风"},
    {"key": "emerald_industrial", "name": "黄绿工业风"},
    {"key": "cyber_cyan", "name": "赛博电光青"},
    {"key": "carbon_amber", "name": "碳黑琥珀金"},
    {"key": "clean_light", "name": "极简商务白"},
]

_V23_SVG_DECORATIONS = [
    "border_tech", "border_glow", "border_chamfer", "border_gold", "border_hud",
    "title_bar", "title_bar_wing", "title_bar_nav", "title_bar_gold",
    "sub_title_bar", "sub_title_green",
    "divider_flow", "corner_pulse", "pedestal_3d", "halo_ring", "status_corner",
]


def _tool_website_presets(_args: dict[str, Any]) -> dict[str, Any]:
    pre = get_web_site_presets()
    return {
        "theme_count": len(pre.get("themes") or []),
        "layout_count": len(pre.get("layouts") or []),
        "background_count": len(pre.get("backgrounds") or []),
        "logo_count": len(pre.get("logos") or []),
        "scene_template_count": len(pre.get("sceneTemplates") or []),
        "sidebar_modes": ["docked", "floating"],
        "sidebar_features": ["sliding_indicator", "collapsible_rail", "accordion_groups", "rail_flyout", "drag_resize_width", "hide_with_edge_peek"],
        **pre,
    }


def _tool_website_list(args: dict[str, Any]) -> dict[str, Any]:
    scene = str(args.get("scene_code") or "").strip()
    kw = str(args.get("keyword") or "").strip().lower()
    items = list_web_sites(scene_code=scene)
    if kw:
        items = [it for it in items if kw in str(it.get("name") or "").lower() or kw in str(it.get("code") or "").lower()]
    summary = [
        {
            "id": it["id"],
            "code": it["code"],
            "name": it["name"],
            "scene_code": it["scene_code"],
            "status": it["status"],
            "publish_url": it["publish_url"],
            "theme": (it.get("config") or {}).get("theme", ""),
            "layout": (it.get("config") or {}).get("layout", ""),
            "updated_at": it["updated_at"],
        }
        for it in items
    ]
    return {"count": len(summary), "items": summary}


def _tool_website_get(args: dict[str, Any]) -> dict[str, Any]:
    sid = args.get("site_id")
    code = str(args.get("code") or "").strip()
    site = get_web_site(int(sid)) if sid is not None else (get_web_site_by_code(code) if code else None)
    if not site:
        raise ValueError("站点不存在，请提供有效的 site_id 或 code")
    return site


def _tool_website_generate_from_scene(args: dict[str, Any]) -> dict[str, Any]:
    scene_code = str(args.get("scene_code") or "general").strip() or "general"
    return generate_site_from_scene(
        scene_code,
        name=str(args.get("name") or ""),
        overwrite_code=str(args.get("overwrite_code") or ""),
        layout=str(args.get("layout") or ""),
        theme=str(args.get("theme") or ""),
    )


def _tool_website_save(args: dict[str, Any]) -> dict[str, Any]:
    sid = args.get("site_id")
    payload: dict[str, Any] = {}
    for k in ("name", "code", "scene_code", "description", "status", "config", "layout", "theme"):
        if k in args and args[k] is not None:
            payload[k] = args[k]
    if sid is not None:
        updated = update_web_site(int(sid), payload)
        if not updated:
            raise ValueError(f"站点 #{sid} 不存在")
        return {"action": "updated", **updated}
    created = create_web_site(payload)
    return {"action": "created", **created}


def _tool_website_clone(args: dict[str, Any]) -> dict[str, Any]:
    sid = int(args["site_id"])
    cloned = clone_web_site(sid, new_name=str(args.get("name") or ""), new_code=str(args.get("code") or ""))
    if not cloned:
        raise ValueError(f"站点 #{sid} 不存在")
    return cloned


def _tool_website_publish(args: dict[str, Any]) -> dict[str, Any]:
    sid = int(args["site_id"])
    pub = bool(args.get("publish", True))
    res = publish_web_site(sid, publish=pub)
    if not res:
        raise ValueError(f"站点 #{sid} 不存在")
    return res


def _tool_website_package(args: dict[str, Any]) -> dict[str, Any]:
    sid = int(args["site_id"])
    include_runtime = bool(args.get("include_runtime", True))
    include_b64 = bool(args.get("include_base64", False))
    filename, raw_bytes = build_web_site_package_zip(sid, include_runtime=include_runtime)
    artifact = _persist_export_artifact(filename, raw_bytes, "application/zip", include_base64=include_b64)
    return {
        "site_id": sid,
        "include_runtime": include_runtime,
        "standalone_ready": include_runtime,
        **artifact,
    }


def _tool_website_delete(args: dict[str, Any]) -> dict[str, Any]:
    sid = int(args["site_id"])
    if not delete_web_site(sid):
        raise ValueError(f"站点 #{sid} 不存在或已删除")
    return {"ok": True, "deleted": True, "site_id": sid}


def _tool_widget_catalog(args: dict[str, Any]) -> dict[str, Any]:
    grp_filter = str(args.get("group") or "").strip().lower()
    kw = str(args.get("keyword") or "").strip().lower()
    groups_out: list[dict[str, Any]] = []
    total = 0
    for g in _WIDGET_CATALOG_GROUPS:
        if grp_filter and grp_filter != g["group"].lower():
            continue
        items = g["items"]
        if kw:
            items = [
                it for it in items
                if kw in str(it.get("type", "")).lower()
                or kw in str(it.get("name", "")).lower()
                or kw in str(it.get("features", "")).lower()
            ]
        if items:
            groups_out.append({"group": g["group"], "title": g["title"], "count": len(items), "items": items})
            total += len(items)
    return {
        "total_widgets": total,
        "vector_shapes_total": len(DOC_SHAPES_FLAT),
        "pro_skins": _V23_PRO_SKINS,
        "svg_decorations": _V23_SVG_DECORATIONS,
        "groups": groups_out,
    }


def _tool_widget_shapes_catalog(args: dict[str, Any]) -> dict[str, Any]:
    grp_filter = str(args.get("group") or "").strip().lower()
    kw = str(args.get("keyword") or "").strip().lower()
    groups_out: list[dict[str, Any]] = []
    total = 0
    for g in DOC_SHAPES_GROUPS:
        gname = str(g.get("group") or "")
        if grp_filter and grp_filter not in gname.lower():
            continue
        items = [
            {
                "id": it["id"],
                "name": it["name"],
                "prst": it.get("prst", "rect"),
                "lineOnly": bool(it.get("lineOnly", False)),
                "defW": it.get("defW", 180),
                "defH": it.get("defH", 90),
            }
            for it in (g.get("items") or [])
            if not kw or kw in str(it.get("id", "")).lower() or kw in str(it.get("name", "")).lower() or kw in gname.lower()
        ]
        if items:
            groups_out.append({"group": gname, "count": len(items), "items": items})
            total += len(items)
    return {"total_shapes": total, "catalog_total": len(DOC_SHAPES_FLAT), "groups": groups_out}


registry.register(
    module="website",
    action="presets",
    title="查询网站设计器预设库",
    description="查询 12 套主题皮肤、12 种布局壳层、10 套科技底图、10 套行业 Logo、14 行业场景模板及柔和多态侧边栏配置",
    input_schema={"type": "object", "properties": {}},
    handler=_tool_website_presets,
    risk="safe",
)
registry.register(
    module="website",
    action="list",
    title="列出已建网站门户",
    description="按场景编码或关键词列出所有已创建的场景 Web 站点及其在线发布路径 /site/{code}",
    input_schema={
        "type": "object",
        "properties": {
            "scene_code": {"type": "string", "description": "可选：按业务场景编码筛选"},
            "keyword": {"type": "string", "description": "可选：按站点名称或编码过滤"},
        },
    },
    handler=_tool_website_list,
    risk="safe",
)
registry.register(
    module="website",
    action="get",
    title="读取网站完整配置",
    description="按 site_id 或 code 读取指定网站的完整配置（目录树、模板绑定、皮肤、布局、侧栏模式、底图、公告与门禁）",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "站点 ID"},
            "code": {"type": "string", "description": "站点访问编码（与 site_id 二选一）"},
        },
    },
    handler=_tool_website_get,
    risk="safe",
)
registry.register(
    module="website",
    action="generate_from_scene",
    title="按场景一键建站",
    description="根据业务场景编码自动聚合该场景下的大屏、表单、文档模板，一键生成完整门户网站与多级目录树",
    input_schema={
        "type": "object",
        "properties": {
            "scene_code": {"type": "string", "description": "行业场景编码（如 power_grid/microgrid/city_energy/zero_carbon/general）"},
            "name": {"type": "string", "description": "可选：自定义网站名称"},
            "overwrite_code": {"type": "string", "description": "可选：覆盖或复用指定站点编码"},
            "layout": {"type": "string", "description": "可选：覆盖默认布局壳层 ID"},
            "theme": {"type": "string", "description": "可选：覆盖默认主题皮肤 ID"},
        },
        "required": ["scene_code"],
    },
    handler=_tool_website_generate_from_scene,
    risk="write",
    idempotent=False,
)
registry.register(
    module="website",
    action="save",
    title="新建或更新网站配置",
    description="创建新网站或更新已有网站配置（支持定制目录树、柔和多态侧栏 docked/floating、顶栏、底图、Token、多语言与门禁）",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "可选：传入则更新已有站点，不传则新建"},
            "name": {"type": "string"},
            "code": {"type": "string"},
            "scene_code": {"type": "string"},
            "description": {"type": "string"},
            "layout": {"type": "string"},
            "theme": {"type": "string"},
            "config": {"type": "object", "description": "完整站点 JSON 配置"},
        },
    },
    handler=_tool_website_save,
    risk="write",
    idempotent=False,
)
registry.register(
    module="website",
    action="clone",
    title="一键克隆网站",
    description="将指定网站完整克隆为新站点副本，便于快速派生多版本门户",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "源站点 ID"},
            "name": {"type": "string", "description": "可选：新站点名称"},
            "code": {"type": "string", "description": "可选：新站点编码"},
        },
        "required": ["site_id"],
    },
    handler=_tool_website_clone,
    risk="write",
    idempotent=False,
)
registry.register(
    module="website",
    action="publish",
    title="发布上线或撤回网站",
    description="切换网站发布状态（published/draft），上线后可直接通过 /site/{code} 访问独立门户",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "站点 ID"},
            "publish": {"type": "boolean", "description": "true=发布上线，false=撤回草稿，默认 true"},
        },
        "required": ["site_id"],
    },
    handler=_tool_website_publish,
    risk="write",
)
registry.register(
    module="website",
    action="package",
    title="打包可离线独立运行的网站 ZIP",
    description="将指定网站一键打包为 100% 可离线独立运行的完整 ZIP 发布包（内含静态运行时、真实大屏数据集、预渲染表单/文档 HTML 及 start_site.py/start_site.bat）并返回 download_url",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "站点 ID"},
            "include_runtime": {"type": "boolean", "description": "是否打包完整离线静态运行时与数据，默认 true"},
            "include_base64": {"type": "boolean", "description": "是否内联 Base64（小于 5MB 时生效），默认 false"},
        },
        "required": ["site_id"],
    },
    handler=_tool_website_package,
    risk="safe",
)
registry.register(
    module="website",
    action="delete",
    title="删除场景网站",
    description="删除指定网站，删除后无法通过 /site/{code} 访问该站点",
    input_schema={
        "type": "object",
        "properties": {
            "site_id": {"type": "integer", "description": "待删除站点 ID"},
        },
        "required": ["site_id"],
    },
    handler=_tool_website_delete,
    risk="high_risk",
    risk_tag="[高危·删站]",
    confirm_required=True,
    destructive=True,
    idempotent=False,
)
registry.register(
    module="widget",
    action="catalog",
    title="查询三端共享可视化组件目录",
    description="查询平台全部三端共享组件清单（含横表/包络带曲线 ts_curve、成对横表特性曲线 xy_curve、9 款 Office 补缺图表、3D/专业引擎、Qt 控件与 151 种矢量形状）",
    input_schema={
        "type": "object",
        "properties": {
            "group": {"type": "string", "description": "可选分组：industrial_curves / office_charts / basic_and_echarts / pro_and_3d_geo / qt_controls_and_shapes"},
            "keyword": {"type": "string", "description": "可选：按类型或特性关键词搜索"},
        },
    },
    handler=_tool_widget_catalog,
    risk="safe",
)
registry.register(
    module="widget",
    action="shapes_catalog",
    title="查询 151 种三端共享矢量形状目录",
    description="查询全平台三端共享 8 大类 151 种 Word/WPS 矢量形状 ID、名称、OOXML 预设与默认尺寸",
    input_schema={
        "type": "object",
        "properties": {
            "group": {"type": "string", "description": "可选：按形状分类名称过滤（如 流程图 / 箭头 / 标注 / 星与旗帜）"},
            "keyword": {"type": "string", "description": "可选：按形状 ID 或中文名搜索"},
        },
    },
    handler=_tool_widget_shapes_catalog,
    risk="safe",
)

MCP_TOOLS: list[dict[str, Any]] = registry.list_definitions()


# ======================== Resources / Templates / Prompts ========================


MCP_RESOURCES: list[dict[str, Any]] = [
    {"uri": "report://overview", "name": "平台统计与运行概览", "description": "资产数量、存储引擎、缓存与慢查询状态", "mimeType": "application/json"},
    {"uri": "report://scenes", "name": "业务场景目录", "description": "全部业务场景及各场景资产统计", "mimeType": "application/json"},
    {"uri": "report://datasources", "name": "平台数据源清单（脱敏）", "description": "已注册数据源配置摘要", "mimeType": "application/json"},
    {"uri": "report://datasets", "name": "平台数据集清单", "description": "全部已注册数据集列表", "mimeType": "application/json"},
    {"uri": "report://templates", "name": "平台四端模板清单", "description": "报表、大屏、文档、门户与网站列表", "mimeType": "application/json"},
    {"uri": "report://websites", "name": "场景网站门户清单", "description": "已创建的全部场景 Web 站点及在线地址", "mimeType": "application/json"},
    {"uri": "report://websites/presets", "name": "网站设计器预设库", "description": "12 套主题、12 种布局、10 套底图、10 套 Logo 与 14 行业场景模板", "mimeType": "application/json"},
    {"uri": "report://widgets/catalog", "name": "三端共享可视化组件目录", "description": "全平台图表、横表曲线、特性曲线、9 款 Office 图表、Qt 控件与矢量形状清单", "mimeType": "application/json"},
    {"uri": "report://shapes/catalog", "name": "151 种矢量形状目录", "description": "8 大类 151 种 Word/WPS 三端共享矢量形状 ID 清单", "mimeType": "application/json"},
    {"uri": "report://manual/toc", "name": "使用说明书章节目录", "description": "Report 平台内置使用说明书目录", "mimeType": "application/json"},
    {"uri": "report://security/high-risk-tools", "name": "高危写库与控机工具清单", "description": "所有需二次确认的高危 MCP 工具说明", "mimeType": "application/json"},
]

MCP_RESOURCE_TEMPLATES: list[dict[str, Any]] = [
    {"uriTemplate": "report://dataset/{code}", "name": "数据集详情与样例数据", "description": "读取指定编码数据集定义及前 10 行样例", "mimeType": "application/json"},
    {"uriTemplate": "report://report/{id}", "name": "报表模板完整配置", "description": "按 ID 读取类 Excel 报表 JSON 配置", "mimeType": "application/json"},
    {"uriTemplate": "report://dashboard/{id}", "name": "大屏模板完整配置", "description": "按 ID 读取大屏画布与组件 JSON 配置", "mimeType": "application/json"},
    {"uriTemplate": "report://document/{id}", "name": "文档模板完整配置", "description": "按 ID 读取类 Word 文档 JSON 配置", "mimeType": "application/json"},
    {"uriTemplate": "report://website/{id}", "name": "场景网站完整配置", "description": "按 ID 读取网站设计器完整 JSON 配置与目录树", "mimeType": "application/json"},
    {"uriTemplate": "report://manual/{section_id}", "name": "使用说明书指定章节", "description": "按 section_id 读取使用说明书正文", "mimeType": "text/plain"},
]

MCP_PROMPTS: list[dict[str, Any]] = [
    {
        "name": "build_report_from_requirement",
        "description": "引导 AI 按标准工程流程（探查数据源 -> 查/建数据集 -> 智能生成报表 -> 渲染校验 -> 导出下载链接）完成报表构建",
        "arguments": [
            {"name": "requirement", "description": "业务报表需求描述", "required": True},
            {"name": "scene_code", "description": "目标业务场景编码，默认 general", "required": False},
        ],
    },
    {
        "name": "build_dashboard_from_requirement",
        "description": "引导 AI 构建 BI 可视化大屏（可选用 9 款 Office 图表、成对横表特性曲线与 151 种矢量形状）并验证数据可用性",
        "arguments": [
            {"name": "requirement", "description": "大屏监控需求描述", "required": True},
            {"name": "scene_code", "description": "目标业务场景编码，默认 general", "required": False},
        ],
    },
    {
        "name": "build_document_from_requirement",
        "description": "引导 AI 构建类 Word 动态分析报告（支持 9 款 Office 图表与 151 种真矢量形状）并导出 DOCX / PDF / OFD",
        "arguments": [
            {"name": "requirement", "description": "分析报告主题与要求", "required": True},
            {"name": "format", "description": "期望导出格式（docx/pdf/ofd/html）", "required": False},
        ],
    },
    {
        "name": "build_website_from_scene",
        "description": "引导 AI 按标准流程（查预设 -> 按场景一键建站 -> 定制柔和多态侧栏/皮肤/目录 -> 发布上线 -> 打包离线独立运行 ZIP）完成场景网站交付",
        "arguments": [
            {"name": "scene_code", "description": "目标行业场景编码（如 power_grid/microgrid/city_energy/zero_carbon/general）", "required": True},
            {"name": "site_name", "description": "可选：自定义网站名称", "required": False},
        ],
    },
    {
        "name": "analyze_business_data",
        "description": "引导 AI 结合 NL2SQL 与 Chat2BI 输出数据洞察与指标结论",
        "arguments": [
            {"name": "question", "description": "要分析的业务问题", "required": True},
        ],
    },
    {
        "name": "safe_writeback_and_control",
        "description": "引导 AI 在执行高危写库/控机工具前先查询预览影响范围并向用户索取显式确认",
        "arguments": [
            {"name": "operation_goal", "description": "待执行的写回或控机目标", "required": True},
        ],
    },
]


def _require_mcp_prod_auth() -> None:
    """生产模式下强制要求 MCP 请求携带有效认证令牌（除非显式设置 REPORT_MCP_ALLOW_ANON=1）。"""
    if get_runtime_mode() == "prod" and str(os.environ.get("REPORT_MCP_ALLOW_ANON") or "").strip() != "1":
        ctx_cur = get_current_user_ctx()
        if str(ctx_cur.get("username") or "anonymous") == "anonymous":
            raise PermissionError("生产模式下调用 MCP 接口必须携带有效认证令牌（Authorization: Bearer <token>）。")


def _read_resource(uri: str) -> dict[str, Any]:
    from backend.services.auth_service import check_resource_acl

    _require_mcp_prod_auth()
    if uri == "report://overview":
        data = _tool_platform_overview({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://scenes":
        data = _tool_scene_list({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://datasources":
        data = _tool_datasource_list({"include_supported_types": True})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://datasets":
        data = _tool_dataset_list({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://templates":
        data = _tool_template_list({"target_type": "all"})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://websites":
        data = _tool_website_list({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://websites/presets":
        data = _tool_website_presets({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://widgets/catalog":
        data = _tool_widget_catalog({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://shapes/catalog":
        data = _tool_widget_shapes_catalog({})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}
    if uri == "report://manual/toc":
        groups = _load_manual_groups()
        toc = [
            {"group_id": g.get("id"), "sections": [{"id": it.get("id"), "title": it.get("title")} for it in (g.get("items") or [])]}
            for g in groups
        ]
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps({"chapters": toc}, ensure_ascii=False)}]}
    if uri == "report://security/high-risk-tools":
        data = {
            "readonly_mode": _is_mcp_readonly_mode(),
            "confirm_policy": "所有高危写库与控机工具均要求显式传入 confirm=true 方可执行。",
            "high_risk_tools": registry.high_risk_tools(),
        }
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False)}]}

    m_ds = re.match(r"^report://dataset/([^/]+)$", uri)
    if m_ds:
        code = m_ds.group(1)
        meta = _tool_dataset_get({"dataset_code": code})
        sample = _tool_dataset_query({"dataset_code": code, "limit": 10})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps({"meta": meta, "sample": sample}, ensure_ascii=False, default=str)}]}

    m_rep = re.match(r"^report://report/(\d+)$", uri)
    if m_rep:
        rid = int(m_rep.group(1))
        if not check_resource_acl("report", rid, "view"):
            raise PermissionError("无权读取该受限报表资源")
        data = _tool_report_get({"report_id": rid})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}

    m_dash = re.match(r"^report://dashboard/(\d+)$", uri)
    if m_dash:
        did = int(m_dash.group(1))
        if not check_resource_acl("dashboard", did, "view"):
            raise PermissionError("无权读取该受限大屏资源")
        data = _tool_dashboard_get({"dashboard_id": did})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}

    m_doc = re.match(r"^report://document/(\d+)$", uri)
    if m_doc:
        doc_id = int(m_doc.group(1))
        if not check_resource_acl("document", doc_id, "view"):
            raise PermissionError("无权读取该受限文档资源")
        data = _tool_document_get({"document_id": doc_id})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}

    m_web = re.match(r"^report://website/(\d+)$", uri)
    if m_web:
        data = _tool_website_get({"site_id": int(m_web.group(1))})
        return {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, default=str)}]}

    m_man = re.match(r"^report://manual/([^/]+)$", uri)
    if m_man:
        sec_id = m_man.group(1)
        for g in _load_manual_groups():
            for it in g.get("items") or []:
                if str(it.get("id")) == sec_id:
                    body = f"# {it.get('title', '')}\n\n{_strip_html(str(it.get('html') or ''))}"
                    return {"contents": [{"uri": uri, "mimeType": "text/plain", "text": body}]}
        raise ValueError(f"使用说明书章节不存在: {sec_id}")

    raise ValueError(f"未知资源 URI: {uri}")


def _get_prompt(name: str, args: dict[str, Any]) -> dict[str, Any]:
    if name == "build_report_from_requirement":
        req = str(args.get("requirement") or "业务统计报表")
        scene = str(args.get("scene_code") or "general")
        text = (
            f"请为需求「{req}」（场景 `{scene}`）构建 Report 类 Excel 报表：\n"
            "1. 先调用 `dataset_list` / `datasource_schema` 确认可用数据，必要时调用 `ai_nl_query` 或 `dataset_create` 准备只读数据集；\n"
            "2. 调用 `report_smart_generate`（设置 `save=true`）或 `report_save` 落库；\n"
            "3. 调用 `report_render` 验证行列与公式计算无误；\n"
            "4. 调用 `report_export`（推荐 `xlsx` 或 `pdf`）并将 `download_url` 交付给用户。"
        )
        return {"description": "标准报表构建工作流", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "build_dashboard_from_requirement":
        req = str(args.get("requirement") or "综合监控大屏")
        scene = str(args.get("scene_code") or "general")
        text = (
            f"请为需求「{req}」（场景 `{scene}`）构建 BI 监控大屏：\n"
            "1. 调用 `dataset_list` 确认指标数据集；\n"
            "2. 调用 `dashboard_smart_generate`（可设 `save=true`）生成大屏；\n"
            "3. 调用 `dashboard_data` 并发校验所有组件数据集无报错并汇报关键指标。"
        )
        return {"description": "标准大屏构建工作流", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "build_document_from_requirement":
        req = str(args.get("requirement") or "动态分析报告")
        fmt = str(args.get("format") or "docx")
        text = (
            f"请为需求「{req}」构建类 Word 动态分析文档并导出 `{fmt}`：\n"
            "1. 调用 `dataset_list` / `dataset_query` 获取分析数据；\n"
            "2. 调用 `document_smart_generate`（`save=true`）或 `document_save` 保存文档；\n"
            "3. 调用 `document_render` 检查变量与表格解析；\n"
            f"4. 调用 `document_export`（format=`{fmt}`）并返回 `download_url`。"
        )
        return {"description": "标准文档生成与导出工作流", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "build_website_from_scene":
        scene = str(args.get("scene_code") or "power_grid")
        sname = str(args.get("site_name") or "")
        text = (
            f"请为场景 `{scene}` 构建并发布可独立运行的门户网站" + (f"「{sname}」" if sname else "") + "：\n"
            "1. 先调用 `website_presets` 了解可用的 12 套皮肤、12 种布局、10 套底图与 14 场景预设；\n"
            f"2. 调用 `website_generate_from_scene`（scene_code=`{scene}`）一键生成门户站点与多级目录树；\n"
            "3. 如需调整柔和多态侧栏（`sidebar.displayMode`: `docked`/`floating`）、公告条、页脚或口令门禁，调用 `website_save` 更新配置；\n"
            "4. 调用 `website_publish` 发布上线并返回 `/site/{code}`；\n"
            "5. 调用 `website_package`（`include_runtime=true`）生成 100% 离线可独立运行的 ZIP 发布包并将 `download_url` 交付给用户。"
        )
        return {"description": "场景一键建站与离线打包发布工作流", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "analyze_business_data":
        q = str(args.get("question") or "")
        text = (
            f"请围绕业务问题「{q}」开展分析：\n"
            "1. 优先调用 `ai_nl_query` 获取精准底层明细数据；\n"
            "2. 如涉及已有数据集，结合 `ai_chat2bi` 生成趋势洞察与图表建议；\n"
            "3. 给出简明数据结论与后续可执行的报表/大屏建设建议。"
        )
        return {"description": "业务数据对话分析工作流", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    if name == "safe_writeback_and_control":
        goal = str(args.get("operation_goal") or "")
        text = (
            f"用户计划执行高危写库/控机操作「{goal}」，请严格遵守安全流程：\n"
            "1. 先调用只读工具（`dataset_query` / `action_list_commands` / `tsdb_overview` / `edge_overview`）确认目标对象与当前状态；\n"
            "2. 向用户清晰列出拟变更的表/命令、参数与潜在影响；\n"
            "3. 仅在获得用户明确同意后，携带 `confirm: true` 调用对应高危工具并汇报执行结果与批次号（如需回滚提供 `action_writeback_rollback`）。"
        )
        return {"description": "高危写库/控机安全确认流程", "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}

    raise ValueError(f"未知 Prompt: {name}")


# ======================== JSON-RPC 2.0 调度核心（MCP 2026-07-28 无状态一等公民 + 向下兼容） ========================

_SERVER_CAPABILITIES: dict[str, Any] = {
    "tools": {"listChanged": False},
    "resources": {"subscribe": False, "listChanged": False},
    "prompts": {"listChanged": False},
}

_SERVER_INSTRUCTIONS: str = (
    "Report 平台标准 MCP 服务：所有工具均按 `<module>_<action>` 命名。"
    "标注 `[高危·...]` 的写库/控机/删除/回滚工具必须先向用户确认并显式传 `confirm: true` 才可执行。"
)


def _negotiate_protocol_version(params: dict[str, Any], header_ver: str | None = None) -> str:
    requested = str(params.get("protocolVersion") or header_ver or "").strip()
    if requested in SUPPORTED_PROTOCOL_VERSIONS:
        return requested
    return MCP_PROTOCOL_VERSION


def _stamp_modern_result(result: Any, *, apply_modern_envelope: bool) -> Any:
    if not apply_modern_envelope or not isinstance(result, dict):
        return result
    stamped = dict(result)
    stamped.setdefault("resultType", "complete")
    raw_meta = stamped.get("_meta")
    if raw_meta is None:
        stamped["_meta"] = {SERVER_INFO_META_KEY: dict(SERVER_INFO)}
    elif isinstance(raw_meta, dict):
        meta_copy = dict(raw_meta)
        if meta_copy.get(SERVER_INFO_META_KEY) is None:
            meta_copy[SERVER_INFO_META_KEY] = dict(SERVER_INFO)
        stamped["_meta"] = meta_copy
    return stamped


def _resolve_request_protocol(
    method: str,
    params: dict[str, Any],
    protocol_version_header: str | None = None,
) -> tuple[str, bool, tuple[int, str, Any] | None]:
    header_ver = str(protocol_version_header or "").strip() or None
    raw_meta = params.get("_meta")
    meta_ver: str | None = None
    if isinstance(raw_meta, dict) and PROTOCOL_VERSION_META_KEY in raw_meta:
        raw_mv = raw_meta.get(PROTOCOL_VERSION_META_KEY)
        if raw_mv is not None:
            if not isinstance(raw_mv, str) or not raw_mv.strip():
                return (
                    MCP_PROTOCOL_VERSION,
                    False,
                    (-32602, f"params._meta[{PROTOCOL_VERSION_META_KEY!r}] 必须为非空字符串", None),
                )
            meta_ver = raw_mv.strip()

    if header_ver and meta_ver and header_ver != meta_ver:
        return (
            MCP_PROTOCOL_VERSION,
            False,
            (
                ERR_HEADER_MISMATCH,
                "MCP-Protocol-Version 请求头与 params._meta['io.modelcontextprotocol/protocolVersion'] 不一致",
                {"header": header_ver, "meta": meta_ver},
            ),
        )

    if method == "initialize":
        if header_ver and header_ver not in SUPPORTED_PROTOCOL_VERSIONS:
            return (
                MCP_PROTOCOL_VERSION,
                False,
                (
                    ERR_UNSUPPORTED_PROTOCOL_VERSION,
                    "Unsupported protocol version",
                    {"supported": list(SUPPORTED_PROTOCOL_VERSIONS), "requested": header_ver},
                ),
            )
        return _negotiate_protocol_version(params, header_ver=header_ver), False, None

    requested = meta_ver or header_ver
    if requested is not None and requested not in SUPPORTED_PROTOCOL_VERSIONS:
        return (
            MCP_PROTOCOL_VERSION,
            False,
            (
                ERR_UNSUPPORTED_PROTOCOL_VERSION,
                "Unsupported protocol version",
                {"supported": list(SUPPORTED_PROTOCOL_VERSIONS), "requested": requested},
            ),
        )

    effective = requested or MCP_PROTOCOL_VERSION
    explicit_modern = (method == "server/discover") or (
        requested is not None and effective in MODERN_PROTOCOL_VERSIONS
    )
    return effective, explicit_modern, None


def _run_tool_safe(raw_name: str, args: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """执行工具并返回 (data_payload, is_error)。"""
    tool = registry.get(raw_name)
    if not tool:
        raise KeyError(f"未知的 MCP 工具: {raw_name}")

    blocked = _check_tool_security(tool, args)
    if blocked is not None:
        _write_mcp_audit(tool.name, 403, f"BLOCKED({blocked.get('reason')}): {blocked.get('message', '')}")
        return blocked, True

    try:
        data = tool.handler(args)
        _write_mcp_audit(tool.name, 200, f"OK module={tool.module} risk={tool.risk_level}")
        return data, False
    except Exception as exc:
        _write_mcp_audit(tool.name, 500, f"ERROR: {exc}")
        return {"error": str(exc), "tool": tool.name, "module": tool.module}, True


def _handle_mcp_rpc_ex(
    payload: dict[str, Any],
    *,
    protocol_version_header: str | None = None,
) -> tuple[dict[str, Any] | None, str]:
    """处理单条 MCP JSON-RPC 2.0 请求，返回 ``(response_or_None, effective_protocol_version)``。"""
    if not isinstance(payload, dict):
        return (
            {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
            MCP_PROTOCOL_VERSION,
        )

    has_id = "id" in payload
    req_id = payload.get("id")
    method = str(payload.get("method") or "").strip()
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}

    # JSON-RPC 响应包或纯通知
    if not method:
        return (
            None if not has_id else {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32600, "message": "Missing method"}},
            MCP_PROTOCOL_VERSION,
        )

    effective_ver, explicit_modern, proto_err = _resolve_request_protocol(
        method, params, protocol_version_header=protocol_version_header
    )
    if proto_err is not None:
        code, msg, data = proto_err
        err_obj: dict[str, Any] = {"code": code, "message": msg}
        if data is not None:
            err_obj["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": err_obj}, effective_ver

    if method.startswith("notifications/"):
        if not has_id:
            return None, effective_ver
        return {"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}}, effective_ver

    try:
        if method == "server/discover":
            result: dict[str, Any] = {
                "supportedVersions": list(SUPPORTED_PROTOCOL_VERSIONS),
                "capabilities": dict(_SERVER_CAPABILITIES),
                "instructions": _SERVER_INSTRUCTIONS,
            }
            explicit_modern = True
        elif method == "initialize":
            result = {
                "protocolVersion": effective_ver,
                "capabilities": dict(_SERVER_CAPABILITIES),
                "serverInfo": dict(SERVER_INFO),
                "instructions": _SERVER_INSTRUCTIONS,
            }
            explicit_modern = False
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": registry.list_definitions()}
        elif method == "tools/call":
            tname = str(params.get("name") or "").strip()
            targs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            try:
                data, is_err = _run_tool_safe(tname, targs)
            except KeyError as exc:
                return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": str(exc)}}, effective_ver
            result = {
                "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, default=str)}],
                "structuredContent": data,
                "isError": is_err,
            }
        elif method == "resources/list":
            _require_mcp_prod_auth()
            result = {"resources": MCP_RESOURCES}
        elif method == "resources/templates/list":
            _require_mcp_prod_auth()
            result = {"resourceTemplates": MCP_RESOURCE_TEMPLATES}
        elif method == "resources/read":
            _require_mcp_prod_auth()
            uri = str(params.get("uri") or "").strip()
            result = _read_resource(uri)
        elif method == "prompts/list":
            result = {"prompts": MCP_PROMPTS}
        elif method == "prompts/get":
            _require_mcp_prod_auth()
            pname = str(params.get("name") or "").strip()
            pargs = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            result = _get_prompt(pname, pargs)
        else:
            return (
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                },
                effective_ver,
            )
        if not has_id:
            return None, effective_ver
        final_res = _stamp_modern_result(result, apply_modern_envelope=explicit_modern)
        return {"jsonrpc": "2.0", "id": req_id, "result": final_res}, effective_ver
    except Exception as exc:
        if not has_id:
            return None, effective_ver
        return (
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32000, "message": str(exc)},
            },
            effective_ver,
        )


def handle_mcp_rpc(
    payload: dict[str, Any],
    *,
    protocol_version_header: str | None = None,
) -> dict[str, Any] | None:
    """处理单条 MCP JSON-RPC 2.0 请求。

    按 MCP 与 JSON-RPC 2.0 规范：
    - 无 `id` 的 Notification（如 `notifications/initialized`）处理后返回 `None`（HTTP 返回 202，STDIO 不回写 stdout）。
    - 携带 `id` 的请求返回标准 JSON-RPC 2.0 响应字典。
    """
    resp, _ver = _handle_mcp_rpc_ex(payload, protocol_version_header=protocol_version_header)
    return resp


def handle_mcp_http_payload_ex(
    raw_payload: Any,
    *,
    protocol_version_header: str | None = None,
) -> tuple[Any, bool, bool, str]:
    """处理 Streamable HTTP JSON-RPC 载荷（兼容单条对象或批量数组）。

    返回 ``(response_body_or_none, is_initialize, is_batch, effective_protocol_version)``。
    """
    if isinstance(raw_payload, dict):
        is_init = str(raw_payload.get("method") or "") == "initialize"
        resp, eff_ver = _handle_mcp_rpc_ex(raw_payload, protocol_version_header=protocol_version_header)
        return resp, is_init, False, eff_ver

    if isinstance(raw_payload, list) and len(raw_payload) > 0:
        if len(raw_payload) > 50:
            raise ValueError("批量 JSON-RPC 单次请求条数不得超过 50 条")
        is_init = any(isinstance(item, dict) and item.get("method") == "initialize" for item in raw_payload)
        out: list[dict[str, Any]] = []
        eff_ver = MCP_PROTOCOL_VERSION
        for item in raw_payload:
            r, eff_ver = _handle_mcp_rpc_ex(item, protocol_version_header=protocol_version_header)
            if r is not None:
                out.append(r)
        return (out if out else None), is_init, True, eff_ver

    raise ValueError("无效的 JSON-RPC 请求体：必须为对象或非空数组")


def handle_mcp_http_payload(
    raw_payload: Any,
    *,
    protocol_version_header: str | None = None,
) -> tuple[Any, bool, bool]:
    """处理 Streamable HTTP JSON-RPC 载荷（兼容单条对象或批量数组）。

    返回 `(response_body_or_none, is_initialize, is_batch)`。
    """
    resp, is_init, is_batch, _eff_ver = handle_mcp_http_payload_ex(
        raw_payload, protocol_version_header=protocol_version_header
    )
    return resp, is_init, is_batch


def get_mcp_server_metadata(base_url: str) -> dict[str, Any]:
    """生成用于 GET /mcp 与 GET /api/mcp/info 的服务元信息与即用接入配置。"""
    base = base_url.rstrip("/")
    tools = registry.list_definitions()
    return {
        "server": SERVER_INFO,
        "protocol_version": MCP_PROTOCOL_VERSION,
        "supported_protocol_versions": list(SUPPORTED_PROTOCOL_VERSIONS),
        "transport": "streamable-http",
        "http_endpoint": f"{base}/api/mcp",
        "streamable_http_endpoints": [f"{base}/mcp", f"{base}/api/mcp"],
        "stdio_command": "python scripts/run_mcp.py",
        "readonly_mode": _is_mcp_readonly_mode(),
        "active_sessions": mcp_session_manager.active_count(),
        "tool_count": len(tools),
        "resource_count": len(MCP_RESOURCES),
        "resource_template_count": len(MCP_RESOURCE_TEMPLATES),
        "prompt_count": len(MCP_PROMPTS),
        "modules": registry.module_summary(),
        "high_risk_tools": registry.high_risk_tools(),
        "tools": [
            {
                "name": t["name"],
                "module": t["x-module"],
                "risk_level": t["x-risk-level"],
                "confirm_required": t["x-confirm-required"],
                "description": t["description"],
                "annotations": t["annotations"],
            }
            for t in tools
        ],
        "streamable_http_config_example": {
            "mcpServers": {
                "report": {
                    "type": "streamable-http",
                    "url": f"{base}/mcp",
                }
            }
        },
        "client_config_example": {
            "mcpServers": {
                "report": {
                    "command": "python",
                    "args": ["scripts/run_mcp.py"],
                    "cwd": str(PROJECT_ROOT),
                }
            }
        },
    }
