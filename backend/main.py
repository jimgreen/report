"""Report V3.0 FastAPI 主应用装配入口（含 GZip 压缩与轻量后台定时调度器）。"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.api.enterprise_routes import mcp_root_router
from backend.api.routes import router as api_router
from backend.config import get_frontend_dir, get_workspace_name
from backend.db import init_meta_db, init_sample_business_db
from backend.seed import seed_initial_data
from backend.services.auth_service import (
    check_resource_acl,
    ensure_default_users,
    get_current_user_ctx,
    get_runtime_mode,
    reset_current_user_ctx,
    set_current_user_ctx,
    verify_session,
)
from backend.services.edge_sync_service import ensure_default_edge_nodes
from backend.services.realtime_service import realtime_hub
from backend.services.scheduler_service import scheduler_loop
from backend.services.tsdb_ingest_service import ensure_default_tsdb_jobs, tsdb_ingest_manager
from backend.services.web_site_service import get_web_site_by_code, render_published_site_html, seed_default_web_sites

FRONTEND_DIR = get_frontend_dir()


def bootstrap_storage() -> None:
    """确保 SQLite 元数据库、内置示例库、预置模板、默认账户与 v20 时序/边缘示范节点已初始化。"""
    init_meta_db()
    init_sample_business_db()
    seed_initial_data()
    ensure_default_users()
    ensure_default_tsdb_jobs()
    ensure_default_edge_nodes()
    from datetime import datetime, timezone
    from backend.db import get_meta_conn
    with get_meta_conn() as _wconn:
        seed_default_web_sites(_wconn, datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"))


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    bootstrap_storage()
    stop_event = asyncio.Event()
    realtime_hub.set_loop(asyncio.get_running_loop())
    bg_task = asyncio.create_task(scheduler_loop(stop_event))
    rt_task = asyncio.create_task(realtime_hub.poll_loop(stop_event))
    ts_task = asyncio.create_task(tsdb_ingest_manager.ingest_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        bg_task.cancel()
        rt_task.cancel()
        ts_task.cancel()
        for t in (bg_task, rt_task, ts_task):
            try:
                await t
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title=get_workspace_name(),
    description="基于 Python + SQLite3 的轻量化企业级报表、大屏与文档报告设计平台",
    version="6.0.0",
    lifespan=lifespan,
)


@app.exception_handler(PermissionError)
async def _permission_error_handler(_request: Request, exc: PermissionError):
    return JSONResponse(status_code=403, content={"detail": str(exc) or "无权执行该操作"})

import re

_PROD_PUBLIC_POST_RES = (
    re.compile(r"^/api/(reports|documents)/\d+/(render|export|export-ofd)$"),
    re.compile(r"^/api/reports/\d+/param-options$"),
    re.compile(r"^/api/dashboards/\d+/data$"),
    re.compile(r"^/api/datasets/(?:code/)?[^/]+/query$"),
    re.compile(r"^/api/shares/[^/]+/verify$"),
    re.compile(r"^/api/sso/callback/\d+$"),
    re.compile(r"^/api/auth/(login|logout|refresh|embed-ticket/exchange)$"),
    re.compile(r"^/api/(realtime/notify|ai/chat2bi|edge-sync/hq-receive|mcp)$"),
)
_PROD_ADMIN_GET_PREFIXES = (
    "/api/system/backup",
    "/api/system/diagnostics",
    "/api/system/cluster-status",
    "/api/fs/",
    "/api/users",
    "/api/audit-logs",
    "/api/security/",
    "/api/sso/providers",
    "/api/ai/config",
    "/api/actions/commands",
    "/api/actions/jobs",
    "/api/actions/writeback-audit",
    "/api/actions/writeback-approvals",
    "/api/writeback/submissions",
    "/api/writeback/history",
    "/api/snapshots/",
    "/api/tsdb/",
    "/api/edge-sync/",
)
_PROD_STAFF_GET_PREFIXES = (
    "/api/web-sites",
    "/api/jobs",
    "/api/datasources",
    "/api/recycle-bin",
    "/api/actions/dataset-writeback-meta",
    "/api/actions/messages/stream",
    "/api/realtime/stream",
    "/api/ai/harness/",
)
_ACL_PATH_RE = re.compile(r"^/api/(reports|dashboards|documents|portals)/(\d+)(?:/([a-zA-Z0-9_-]+))?(?:/.*)?$")
_ACL_TYPE_MAP = {"reports": "report", "dashboards": "dashboard", "documents": "document", "portals": "portal"}
_EMBED_SCOPE_RE = re.compile(r"^(report|dashboard|document|portal):(\d+)$")
_EMBED_SAFE_STATIC_GET_PREFIXES = (
    "/api/health",
    "/api/auth/me",
    "/api/geo-maps/",
    "/api/pmtiles/",
    "/api/fonts",
    "/api/uploads/",
)
_PORTAL_CHILDREN_CACHE: dict[int, tuple[float, set[tuple[str, str]]]] = {}


def _get_portal_allowed_children(portal_id: int) -> set[tuple[str, str]]:
    """读取并短期缓存门户配置允许的子资源 (targetType, targetId) 集合，供嵌入门户作用域放行。"""
    import json as _json
    import time as _t

    now_m = _t.monotonic()
    hit = _PORTAL_CHILDREN_CACHE.get(portal_id)
    if hit and (now_m - hit[0]) < 15.0:
        return hit[1]
    allowed: set[tuple[str, str]] = set()
    try:
        from backend.db import get_meta_conn
        with get_meta_conn() as conn:
            row = conn.execute("SELECT nav_items_json FROM portals WHERE id = ? AND deleted_at = ''", (portal_id,)).fetchone()
        if row and row["nav_items_json"]:
            items = _json.loads(row["nav_items_json"])
            if isinstance(items, dict):
                items = items.get("items") or []
            for it in (items if isinstance(items, list) else []):
                if isinstance(it, dict):
                    tt = str(it.get("targetType") or it.get("type") or "").strip().lower()
                    tid = str(it.get("targetId") or it.get("id") or "").strip()
                    if tt in ("report", "dashboard", "document") and tid.isdigit():
                        allowed.add((tt, tid))
    except Exception:
        pass
    if len(_PORTAL_CHILDREN_CACHE) > 256:
        _PORTAL_CHILDREN_CACHE.clear()
    _PORTAL_CHILDREN_CACHE[portal_id] = (now_m, allowed)
    return allowed


def _is_truthy_qp(val: str | None) -> bool:
    """Fail-Closed 判定查询参数真值，任何非显式假值（如 '2'/'yes'）均视为 True。"""
    return str(val or "").strip().lower() not in ("", "0", "false", "no", "off")


def _check_embed_scope_allowed(scope: str, method: str, path: str) -> bool:
    """严格白名单校验嵌入作用域 Token（Fail-Closed，支持 portal 子资源集合放行）。"""
    if not scope:
        return True
    m_sc = _EMBED_SCOPE_RE.match(scope.strip().lower())
    if not m_sc:
        return False
    st, sid_s = m_sc.group(1), m_sc.group(2)
    if method not in ("GET", "HEAD", "POST"):
        return False
    if path in ("/mcp", "/api/mcp", "/api/auth/refresh") or path.startswith(("/api/datasets", "/api/ai/", "/api/users", "/api/system/", "/api/shares")):
        return False
    if method in ("GET", "HEAD") and any(path.startswith(pfx) for pfx in _EMBED_SAFE_STATIC_GET_PREFIXES):
        return True
    m_res = _ACL_PATH_RE.match(path)
    if not m_res:
        return False
    req_type = _ACL_TYPE_MAP.get(m_res.group(1), "")
    req_id = m_res.group(2)
    sub_act = (m_res.group(3) or "").lower()
    # 目标自身或门户绑定的子资源集合
    target_ok = (req_type == st and req_id == sid_s)
    if not target_ok and st == "portal":
        target_ok = (req_type, req_id) in _get_portal_allowed_children(int(sid_s))
    if not target_ok:
        return False
    if method in ("GET", "HEAD"):
        return sub_act == ""
    # POST 仅放行只读渲染、参数选项、大屏数据与导出
    return sub_act in ("render", "export", "export-ofd", "param-options", "data")


@app.middleware("http")
async def prod_rbac_guard(request: Request, call_next):
    """每请求注入用户/租户上下文（支持 Bearer / X-Access-Token / ?token=）；生产模式校验角色；静态资源附防缓存头。"""
    raw_tok = (
        (request.headers.get("authorization") or "").replace("Bearer ", "").strip()
        or (request.headers.get("x-access-token") or "").strip()
        or (request.query_params.get("token") or "").strip()
    )
    sess = verify_session(raw_tok) if raw_tok else None
    lang = (request.headers.get("accept-language") or "zh-CN").split(",")[0].strip() or "zh-CN"
    ctx_tok = set_current_user_ctx({
        "username": sess["username"] if sess else "anonymous",
        "role": sess["role"] if sess else ("admin" if get_runtime_mode() != "prod" else "viewer"),
        "tenant_id": sess.get("tenant_id", "default") if sess else "default",
        "lang": lang,
    })
    try:
        is_api_or_mcp = request.url.path.startswith("/api/") or request.url.path == "/mcp"
        # 嵌入免登作用域 Token 严格限制仅访问目标资源与只读查询接口
        if sess and sess.get("scope") and is_api_or_mcp:
            if not _check_embed_scope_allowed(str(sess.get("scope") or ""), request.method, request.url.path):
                return JSONResponse(status_code=403, content={"detail": "嵌入会话令牌作用域受限，禁止越界或写操作"})
        if get_runtime_mode() == "prod" and is_api_or_mcp:
            path = request.url.path
            role = sess.get("role") if sess else ""
            if request.method in ("GET", "HEAD") and (
                path == "/api/shares" or any(path.startswith(pfx) for pfx in _PROD_ADMIN_GET_PREFIXES)
            ):
                if not sess or role not in ("admin", "dba"):
                    return JSONResponse(status_code=403, content={"detail": "生产安全策略：该管理接口仅限管理员或 DBA 访问"})
            elif request.method in ("GET", "HEAD") and any(path.startswith(pfx) for pfx in _PROD_STAFF_GET_PREFIXES):
                if not sess or role not in ("admin", "dba", "designer"):
                    return JSONResponse(status_code=403, content={"detail": "生产安全策略：该工作台接口需要登录且具备设计/管理权限"})
            elif request.method in ("POST", "PUT", "PATCH", "DELETE"):
                is_packages = path.startswith("/api/packages/")
                is_public_post = (
                    request.method == "POST"
                    and not is_packages
                    and any(rx.match(path) for rx in _PROD_PUBLIC_POST_RES)
                )
                if not is_public_post:
                    is_ds_path = path.startswith("/api/datasources") or path.startswith("/api/datasets")
                    is_web_pkg_secret = (
                        bool(re.match(r"^/api/web-sites/\d+/package$", path))
                        and (
                            _is_truthy_qp(request.query_params.get("include_secrets"))
                            or _is_truthy_qp(request.query_params.get("include_api_configs"))
                        )
                    )
                    is_admin_only = (
                        is_packages
                        or is_web_pkg_secret
                        or path.startswith("/api/users")
                        or path.startswith("/api/security/")
                        or path.startswith("/api/sso/providers")
                        or path.startswith("/api/system/")
                        or path.startswith("/api/ai/config")
                        or path.startswith("/api/ai/auto-table")
                        or path.startswith("/api/fs/")
                        or path.startswith("/api/actions/commands")
                        or path.startswith("/api/actions/db-mutate")
                        or path.startswith("/api/tsdb/")
                        or (path.startswith("/api/edge-sync/") and not path.endswith("/hq-receive"))
                        or bool(re.match(r"^/api/writeback/submissions/\d+/review$", path))
                        or bool(re.match(r"^/api/actions/writeback-approvals/[^/]+/review$", path))
                    )
                    allowed = (
                        role == "admin"
                        or (role == "dba" and is_ds_path)
                        or (role == "designer" and not is_admin_only)
                    )
                    if not sess or not allowed:
                        return JSONResponse(status_code=403, content={"detail": "生产只读模式：当前角色无权执行修改操作"})
        # 资源级 ACL 细粒度鉴权（仅当资源显式配置了 ACL 规则时生效，admin 豁免）
        m_acl = _ACL_PATH_RE.match(request.url.path)
        if m_acl:
            res_type = _ACL_TYPE_MAP[m_acl.group(1)]
            res_id = int(m_acl.group(2))
            sub_act = (m_acl.group(3) or "").lower()
            if request.method in ("PUT", "PATCH", "DELETE") or sub_act in ("clone", "restore", "favorite", "writeback", "master-detail-writeback"):
                req_perm = "edit"
            elif sub_act in ("export", "export-ofd", "batch-export", "mail-merge"):
                req_perm = "export"
            else:
                req_perm = "view"
            if not check_resource_acl(res_type, res_id, req_perm):
                return JSONResponse(status_code=403, content={"detail": f"无权访问该资源（需要 {req_perm} 权限）"})
        response = await call_next(request)
        # 对非只读 API 写操作异步入队记录轻量审计日志（/mcp 已由 MCP 引擎记录更精准的工具级审计，豁免重复写库）
        if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.url.path.startswith("/api/"):
            if not any(request.url.path.endswith(sfx) for sfx in ("/render", "/export", "/query", "/data", "/preview", "/param-options", "/mcp")):
                try:
                    from backend.db import enqueue_audit_log, now_iso

                    client_ip = request.client.host if request.client else ""
                    enqueue_audit_log(
                        sess["username"] if sess else "anonymous",
                        sess["role"] if sess else "dev",
                        sess.get("tenant_id", "default") if sess else "default",
                        request.method,
                        request.url.path,
                        response.status_code,
                        f"{request.method} {request.url.path}",
                        client_ip,
                        now_iso(),
                    )
                except Exception:
                    pass
        if request.url.path.startswith("/static/vendor/"):
            response.headers["Cache-Control"] = "public, max-age=604800, immutable"
        elif request.url.path.startswith("/static/dist/"):
            response.headers["Cache-Control"] = "public, no-cache"
        elif request.url.path.startswith("/static/"):
            response.headers["Cache-Control"] = "public, no-cache"
        elif request.url.path in ("/", "/help"):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
            response.headers["Pragma"] = "no-cache"
        return response
    finally:
        reset_current_user_ctx(ctx_tok)


app.add_middleware(GZipMiddleware, minimum_size=500)
app.include_router(api_router)
app.include_router(mcp_root_router)

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    return FileResponse(str(FRONTEND_DIR / "index.html"))


@app.get("/help", include_in_schema=False)
def serve_help_manual() -> FileResponse:
    """提供交互式 HTML 使用说明书与操作导引页面。"""
    return FileResponse(str(FRONTEND_DIR / "help.html"))


@app.get("/runtime-logs", include_in_schema=False)
def serve_runtime_logs_viewer() -> HTMLResponse:
    """按天运行日志文件 (.log) 高密度人机界面。"""
    from backend.services.runtime_log import render_runtime_log_viewer_html

    return HTMLResponse(
        render_runtime_log_viewer_html(
            module_title="Report 运行日志文件 (.log)",
            api_prefix="/api/system/runtime-logs",
            back_url="/",
        )
    )


@app.get("/api/system/runtime-logs/files")
def api_system_runtime_log_files(date: str = "", name: str = ""):
    from backend.services.runtime_log import get_runtime_logger

    return get_runtime_logger().list_files(date_str=date, name_filter=name)


@app.get("/api/system/runtime-logs/read")
def api_system_runtime_log_read(
    file: str = "",
    date: str = "",
    name: str = "",
    level: str = "",
    type: str = "",
    keyword: str = "",
    limit: int = 500,
    order: str = "desc",
):
    from fastapi import HTTPException
    from backend.services.runtime_log import get_runtime_logger

    try:
        return get_runtime_logger().read_logs(
            file_name=file,
            date_str=date,
            name_filter=name,
            level=level,
            log_type=type,
            keyword=keyword,
            limit=limit,
            order=order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/system/runtime-logs/download")
def api_system_runtime_log_download(file: str = ""):
    from fastapi import HTTPException
    from backend.services.runtime_log import get_runtime_logger

    try:
        fpath = get_runtime_logger().resolve_file_path(file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(str(fpath), media_type="text/plain; charset=utf-8", filename=fpath.name)


@app.get("/api/system/runtime-logs/config")
def api_system_runtime_log_config():
    from backend.services.runtime_log import get_runtime_logger

    return get_runtime_logger().get_config()


@app.put("/api/system/runtime-logs/config")
def api_system_runtime_log_set_config(payload: dict):
    from fastapi import HTTPException
    from backend.services.runtime_log import get_runtime_logger

    if not isinstance(payload, dict) or "retention_days" not in payload:
        raise HTTPException(status_code=400, detail="缺少 retention_days 参数")
    try:
        return get_runtime_logger().set_retention_days(payload["retention_days"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/system/runtime-logs/cleanup")
def api_system_runtime_log_cleanup():
    from backend.services.runtime_log import get_runtime_logger

    return get_runtime_logger().cleanup_expired(force=True)


@app.get("/site/{site_code}", include_in_schema=False)
def serve_published_web_site(site_code: str, preview: int = 0) -> HTMLResponse:
    """提供独立发布的场景 Web 门户网站运行页（草稿态仅允许 ?preview=1 设计器预览）。"""
    site = get_web_site_by_code(site_code)
    if not site:
        return HTMLResponse("<h3>404 - Web 站点不存在或已下线</h3>", status_code=404)
    is_published = str(site.get("status") or "draft") == "published"
    can_preview_draft = bool(preview) and (
        get_runtime_mode() != "prod" or (get_current_user_ctx().get("role") in ("admin", "designer"))
    )
    if not is_published and not can_preview_draft:
        return HTMLResponse(
            "<!DOCTYPE html><html lang='zh-CN'><head><meta charset='UTF-8'/><title>站点尚未发布</title></head>"
            "<body style='font-family:system-ui,sans-serif;background:#071226;color:#E2E8F0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;'>"
            "<div style='text-align:center;padding:28px 36px;border:1px solid rgba(56,189,248,.25);border-radius:12px;background:rgba(15,23,42,.85);'>"
            "<h3 style='margin:0 0 8px;color:#38BDF8;'>该 Web 站点当前处于草稿状态</h3>"
            "<p style='margin:0;font-size:13px;color:#94A3B8;'>请在「快速建站」设计器中点击「发布」后再对外访问。</p>"
            "</div></body></html>",
            status_code=403,
        )
    return HTMLResponse(
        content=render_published_site_html(site, standalone=False),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )
