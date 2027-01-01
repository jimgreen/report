"""v16.0 企业级能力统一路由模块（OFD 导出、Visual Diff、SSRF 防护、SSO 免登、填报附件/省市区级联、MCP Server）。"""

from __future__ import annotations

import asyncio
import base64
import json
import mimetypes
import uuid
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from backend.db import get_meta_conn, get_meta_storage_info, get_uploads_dir, now_iso
from backend.services.auth_service import get_current_user_ctx
from backend.services.datasource_service import (
    get_ssrf_policy,
    save_ssrf_policy,
    validate_api_url_ssrf,
)
from backend.services.diff_service import compute_version_diff
from backend.services.document_engine import render_document
from backend.services.mcp_server import (
    ERR_HEADER_MISMATCH,
    ERR_UNSUPPORTED_PROTOCOL_VERSION,
    MCP_PROTOCOL_VERSION,
    MCP_TOOLS,
    SERVER_INFO,
    get_mcp_server_metadata,
    handle_mcp_http_payload,
    handle_mcp_http_payload_ex,
    handle_mcp_rpc,
    mcp_session_manager,
)
from backend.services.ofd_export import export_document_to_ofd
from backend.services.scheduler_service import list_active_leases
from backend.services.sso_service import (
    SUPPORTED_SSO_TYPES,
    build_authorize_url,
    delete_sso_provider,
    exchange_sso_callback,
    list_sso_providers,
    upsert_sso_provider,
)

enterprise_router = APIRouter()

ALLOWED_UPLOAD_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
    ".pdf", ".ofd", ".docx", ".xlsx", ".csv", ".txt", ".zip",
}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024

CHINA_REGIONS_TREE: list[dict[str, Any]] = [
    {
        "code": "110000", "name": "北京市",
        "children": [{"code": "110100", "name": "北京市", "children": [
            {"code": "110101", "name": "东城区"}, {"code": "110102", "name": "西城区"},
            {"code": "110105", "name": "朝阳区"}, {"code": "110108", "name": "海淀区"},
        ]}],
    },
    {
        "code": "310000", "name": "上海市",
        "children": [{"code": "310100", "name": "上海市", "children": [
            {"code": "310101", "name": "黄浦区"}, {"code": "310104", "name": "徐汇区"},
            {"code": "310115", "name": "浦东新区"}, {"code": "310112", "name": "闵行区"},
        ]}],
    },
    {
        "code": "320000", "name": "江苏省",
        "children": [
            {"code": "320100", "name": "南京市", "children": [{"code": "320102", "name": "玄武区"}, {"code": "320106", "name": "鼓楼区"}, {"code": "320115", "name": "江宁区"}]},
            {"code": "320500", "name": "苏州市", "children": [{"code": "320505", "name": "虎丘区"}, {"code": "320506", "name": "吴中区"}, {"code": "320571", "name": "工业园区"}]},
        ],
    },
    {
        "code": "330000", "name": "浙江省",
        "children": [
            {"code": "330100", "name": "杭州市", "children": [{"code": "330106", "name": "西湖区"}, {"code": "330108", "name": "滨江区"}, {"code": "330110", "name": "余杭区"}]},
            {"code": "330200", "name": "宁波市", "children": [{"code": "330203", "name": "海曙区"}, {"code": "330212", "name": "鄞州区"}]},
        ],
    },
    {
        "code": "440000", "name": "广东省",
        "children": [
            {"code": "440100", "name": "广州市", "children": [{"code": "440106", "name": "天河区"}, {"code": "440104", "name": "越秀区"}, {"code": "440115", "name": "南沙区"}]},
            {"code": "440300", "name": "深圳市", "children": [{"code": "440304", "name": "福田区"}, {"code": "440305", "name": "南山区"}, {"code": "440306", "name": "宝安区"}]},
        ],
    },
    {
        "code": "510000", "name": "四川省",
        "children": [
            {"code": "510100", "name": "成都市", "children": [{"code": "510107", "name": "武侯区"}, {"code": "510104", "name": "锦江区"}, {"code": "510116", "name": "双流区"}]},
        ],
    },
]


class SsrfPolicyPayload(BaseModel):
    enabled: bool = True
    block_private: bool = True
    whitelist: list[str] = Field(default_factory=list)


class SsrfTestPayload(BaseModel):
    url: str = Field(..., min_length=1)


class SsoProviderPayload(BaseModel):
    id: int | None = None
    provider_type: str = "oidc"
    name: str = Field(..., min_length=1, max_length=120)
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)


class SsoCallbackPayload(BaseModel):
    code: str = ""
    state: str = Field(..., min_length=1)
    mock_profile: dict[str, Any] | None = None


class UploadBase64Payload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)
    content_type: str = ""


class DocumentOfdPayload(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None
    chart_images: dict[str, str] | None = None
    seal_box: dict[str, Any] | None = None


@enterprise_router.post("/documents/{doc_id}/export-ofd")
def export_document_ofd_endpoint(doc_id: int, payload: DocumentOfdPayload) -> Response:
    """将动态文档导出为国家标准 OFD 版式文件（支持前端 ECharts 图与电子签章占位）。"""
    from backend.api.routes import _assert_saas_ownership, _resolve_effective_config

    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    rendered = render_document(cfg, runtime_params=payload.params)
    content = export_document_to_ofd(
        cfg, rendered, title=row["name"], chart_images=payload.chart_images, seal_box=payload.seal_box
    )
    safe_base = quote(f"{row['name']}")
    return Response(
        content=content,
        media_type="application/ofd",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.ofd"},
    )


@enterprise_router.get("/versions/diff")
def get_version_diff(
    target_type: str = Query(..., pattern="^(report|dashboard|document)$"),
    from_version_id: int = Query(..., ge=1),
    to_version_id: int | None = Query(default=None, ge=1),
) -> dict[str, Any]:
    """结构化版本历史差异对比（未指定 to_version_id 时自动与当前线上最新版本对比）。"""
    from backend.api.routes import _assert_saas_ownership
    from backend.services.auth_service import check_resource_acl

    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    with get_meta_conn() as conn:
        v_from = conn.execute("SELECT * FROM versions WHERE id = ?", (from_version_id,)).fetchone()
        if not v_from:
            raise HTTPException(status_code=404, detail=f"历史版本 #{from_version_id} 不存在")
        tid = int(v_from["target_id"])
        if not check_resource_acl(str(v_from["target_type"]), tid, "view"):
            raise HTTPException(status_code=403, detail="无权查看该受限资源的版本差异")
        owner_row = conn.execute(f"SELECT * FROM {tbl_map[target_type]} WHERE id = ?", (tid,)).fetchone()
        if owner_row:
            _assert_saas_ownership(owner_row)
        old_cfg = json.loads(v_from["config_json"] or "{}")
        from_label = f"v{v_from['version_no']} ({v_from['created_at']})"
        if to_version_id:
            v_to = conn.execute("SELECT * FROM versions WHERE id = ?", (to_version_id,)).fetchone()
            if not v_to:
                raise HTTPException(status_code=404, detail=f"目标版本 #{to_version_id} 不存在")
            if int(v_to["target_id"]) != tid or str(v_to["target_type"]) != str(v_from["target_type"]):
                if not check_resource_acl(str(v_to["target_type"]), int(v_to["target_id"]), "view"):
                    raise HTTPException(status_code=403, detail="无权查看目标版本的受限资源")
            new_cfg = json.loads(v_to["config_json"] or "{}")
            to_label = f"v{v_to['version_no']} ({v_to['created_at']})"
        else:
            cur_row = owner_row
            if not cur_row:
                raise HTTPException(status_code=404, detail="当前模板不存在")
            new_cfg = json.loads(cur_row["config_json"] or "{}")
            to_label = f"当前线上版 ({cur_row['updated_at']})"

    diff = compute_version_diff(target_type, old_cfg, new_cfg)
    return {"from_label": from_label, "to_label": to_label, **diff}


@enterprise_router.get("/security/ssrf")
def api_get_ssrf_policy() -> dict[str, Any]:
    return get_ssrf_policy()


@enterprise_router.put("/security/ssrf")
def api_save_ssrf_policy(payload: SsrfPolicyPayload) -> dict[str, Any]:
    return save_ssrf_policy(payload.model_dump())


@enterprise_router.post("/security/ssrf/test")
def api_test_ssrf_url(payload: SsrfTestPayload) -> dict[str, Any]:
    try:
        validate_api_url_ssrf(payload.url, force_check=True)
        return {"ok": True, "allowed": True, "message": "URL 通过 SSRF 安全校验"}
    except ValueError as exc:
        return {"ok": True, "allowed": False, "message": str(exc)}


@enterprise_router.get("/sso/providers")
def api_list_sso_providers() -> dict[str, Any]:
    return {"supported_types": SUPPORTED_SSO_TYPES, "items": list_sso_providers(mask_secrets=True)}


@enterprise_router.get("/sso/public")
def api_list_public_sso() -> dict[str, Any]:
    items = list_sso_providers(mask_secrets=True, only_enabled=True)
    return {
        "items": [
            {"id": x["id"], "provider_type": x["provider_type"], "type_label": x["type_label"], "name": x["name"]}
            for x in items
        ]
    }


@enterprise_router.post("/sso/providers")
def api_upsert_sso_provider(payload: SsoProviderPayload) -> dict[str, Any]:
    try:
        return upsert_sso_provider(
            provider_id=payload.id,
            provider_type=payload.provider_type,
            name=payload.name,
            enabled=payload.enabled,
            config=payload.config,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@enterprise_router.delete("/sso/providers/{pid}")
def api_delete_sso_provider(pid: int) -> dict[str, Any]:
    return {"ok": delete_sso_provider(pid)}


@enterprise_router.get("/sso/authorize/{pid}")
def api_sso_authorize(pid: int, redirect_uri: str = "") -> dict[str, Any]:
    try:
        return build_authorize_url(pid, redirect_uri=redirect_uri)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@enterprise_router.post("/sso/callback/{pid}")
def api_sso_callback(pid: int, payload: SsoCallbackPayload) -> dict[str, Any]:
    try:
        return exchange_sso_callback(pid, code=payload.code, state=payload.state, mock_profile=payload.mock_profile)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@enterprise_router.post("/uploads")
def api_upload_file(payload: UploadBase64Payload) -> dict[str, Any]:
    """填报附件与图片上传接口（支持 Base64 JSON，限制 10MB 与安全后缀白名单）。"""
    orig_name = Path(payload.filename).name
    ext = Path(orig_name).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTS:
        raise HTTPException(status_code=400, detail=f"不支持的文件类型: {ext or '无后缀'}")
    b64_raw = payload.content_base64.strip()
    if "," in b64_raw and b64_raw.lower().startswith("data:"):
        b64_raw = b64_raw.split(",", 1)[1]
    if len(b64_raw) > int(MAX_UPLOAD_BYTES * 1.4) + 128:
        raise HTTPException(status_code=400, detail="上传文件超过 10MB 限制")
    try:
        raw = base64.b64decode(b64_raw, validate=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="无效的 Base64 文件内容") from exc
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="上传文件超过 10MB 限制")

    import hashlib as _hl

    sha_hex = _hl.sha256(raw).hexdigest()
    storage_name = f"{sha_hex[:24]}{ext}"
    dest = get_uploads_dir() / storage_name
    _SAFE_UPLOAD_MIME = {
        ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
        ".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
        ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".csv": "text/csv",
        ".txt": "text/plain", ".json": "application/json", ".zip": "application/zip",
    }
    ctype = _SAFE_UPLOAD_MIME.get(ext, "application/octet-stream")
    with get_meta_conn() as conn:
        existing = conn.execute(
            "SELECT id, filename, content_type, size_bytes, storage_path, created_at FROM upload_files WHERE storage_path = ? ORDER BY created_at DESC LIMIT 1",
            (storage_name,),
        ).fetchone()
    if existing and dest.exists():
        return {
            "id": existing["id"],
            "filename": existing["filename"],
            "content_type": existing["content_type"],
            "size_bytes": existing["size_bytes"],
            "url": f"/api/uploads/{existing['id']}",
            "created_at": existing["created_at"],
            "deduplicated": True,
        }

    fid = uuid.uuid4().hex
    if not dest.exists():
        dest.write_bytes(raw)
    ctx = get_current_user_ctx()
    ts = now_iso()
    with get_meta_conn() as conn:
        conn.execute(
            "INSERT INTO upload_files (id, filename, content_type, size_bytes, storage_path, uploader, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (fid, orig_name, ctype, len(raw), storage_name, ctx.get("username") or "anonymous", ts),
        )
    return {
        "id": fid,
        "filename": orig_name,
        "content_type": ctype,
        "size_bytes": len(raw),
        "url": f"/api/uploads/{fid}",
        "created_at": ts,
        "deduplicated": False,
    }


@enterprise_router.get("/uploads/{file_id}")
def api_download_upload(file_id: str) -> FileResponse:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM upload_files WHERE id = ?", (file_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="附件不存在")
    fpath = get_uploads_dir() / Path(row["storage_path"]).name
    if not fpath.exists():
        raise HTTPException(status_code=404, detail="附件物理文件已丢失")
    ext = fpath.suffix.lower()
    headers = {"X-Content-Type-Options": "nosniff"}
    disp = "attachment" if ext in (".svg", ".html", ".htm", ".xml") else None
    if ext in (".svg", ".html", ".htm", ".xml"):
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'"
    return FileResponse(str(fpath), media_type=row["content_type"], filename=row["filename"], headers=headers, content_disposition_type=disp or "inline")


@enterprise_router.get("/geo/regions")
def api_geo_regions() -> dict[str, Any]:
    """内置中国省市区三级级联字典（供在线数据填报级联选择控件使用）。"""
    return {"items": CHINA_REGIONS_TREE}


@enterprise_router.get("/system/cluster-status")
def api_cluster_status() -> dict[str, Any]:
    """返回双引擎元数据存储与分布式调度租约锁实时状态。"""
    return {
        "meta_storage": get_meta_storage_info(),
        "active_leases": list_active_leases(),
    }


async def _mcp_streamable_post(request: Request) -> Response:
    """标准 MCP Streamable HTTP POST 端点处理器（支持单条/批量 JSON-RPC、Notification 202 与 SSE 响应）。"""
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的 JSON 请求体: {exc}") from exc

    proto_header = (request.headers.get("mcp-protocol-version") or "").strip() or None
    try:
        resp_body, is_init, _is_batch, protocol_ver = await asyncio.to_thread(
            handle_mcp_http_payload_ex, payload, protocol_version_header=proto_header
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    session_id = (request.headers.get("mcp-session-id") or "").strip()
    if isinstance(resp_body, dict) and isinstance(resp_body.get("result"), dict):
        pv = resp_body["result"].get("protocolVersion")
        if pv:
            protocol_ver = str(pv)

    if is_init:
        session_id = mcp_session_manager.create_session(protocol_ver)
    elif session_id:
        mcp_session_manager.touch(session_id)

    headers: dict[str, str] = {
        "MCP-Protocol-Version": protocol_ver,
        "Cache-Control": "no-cache",
    }
    if session_id:
        headers["Mcp-Session-Id"] = session_id

    # 纯 Notification（如 notifications/initialized）无响应体，按 Streamable HTTP 规范返回 202 Accepted
    if resp_body is None:
        return Response(status_code=202, headers=headers)

    http_status = 200
    if isinstance(resp_body, dict) and isinstance(resp_body.get("error"), dict):
        if resp_body["error"].get("code") in (ERR_HEADER_MISMATCH, ERR_UNSUPPORTED_PROTOCOL_VERSION):
            http_status = 400

    accept = (request.headers.get("accept") or "").lower()
    want_sse = (
        http_status == 200
        and (
            request.query_params.get("stream") in ("1", "true")
            or ("text/event-stream" in accept and "application/json" not in accept)
        )
    )
    if want_sse:
        frames = resp_body if isinstance(resp_body, list) else [resp_body]

        async def _sse_gen() -> AsyncIterator[str]:
            for item in frames:
                yield f"event: message\ndata: {json.dumps(item, ensure_ascii=False, default=str)}\n\n"

        headers["X-Accel-Buffering"] = "no"
        return StreamingResponse(_sse_gen(), media_type="text/event-stream", headers=headers)

    return JSONResponse(status_code=http_status, content=resp_body, headers=headers)


async def _mcp_streamable_get(request: Request) -> Response:
    """标准 MCP Streamable HTTP GET 端点：Accept 含 text/event-stream 时返回 SSE 保活流，否则返回元信息 JSON。"""
    accept = (request.headers.get("accept") or "").lower()
    if "text/event-stream" in accept:
        session_id = (request.headers.get("mcp-session-id") or "").strip() or mcp_session_manager.create_session()
        headers = {
            "Mcp-Session-Id": session_id,
            "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }

        async def _sse_keepalive() -> AsyncIterator[str]:
            yield f": connected session={session_id}\n\n"
            for _ in range(120):
                if await request.is_disconnected():
                    break
                await asyncio.sleep(15)
                yield ": ping\n\n"

        return StreamingResponse(_sse_keepalive(), media_type="text/event-stream", headers=headers)

    base = str(request.base_url).rstrip("/")
    return JSONResponse(
        content=get_mcp_server_metadata(base),
        headers={"MCP-Protocol-Version": MCP_PROTOCOL_VERSION},
    )


async def _mcp_streamable_delete(request: Request) -> Response:
    """标准 MCP Streamable HTTP DELETE 端点：主动销毁指定 Mcp-Session-Id 会话。"""
    session_id = (request.headers.get("mcp-session-id") or "").strip()
    if session_id:
        mcp_session_manager.delete(session_id)
    return Response(status_code=204, headers={"MCP-Protocol-Version": MCP_PROTOCOL_VERSION})


@enterprise_router.get("/mcp/info")
def api_mcp_info(request: Request) -> dict[str, Any]:
    base = str(request.base_url).rstrip("/")
    return get_mcp_server_metadata(base)


@enterprise_router.post("/mcp")
async def api_mcp_rpc(request: Request) -> Response:
    return await _mcp_streamable_post(request)


@enterprise_router.get("/mcp")
async def api_mcp_get(request: Request) -> Response:
    return await _mcp_streamable_get(request)


@enterprise_router.delete("/mcp")
async def api_mcp_delete(request: Request) -> Response:
    return await _mcp_streamable_delete(request)


# 根路径 /mcp 专用路由（挂载于 FastAPI 顶层 app，与 /api/mcp 完全等价）
mcp_root_router = APIRouter(tags=["MCP Streamable HTTP"])


@mcp_root_router.post("/mcp")
async def root_mcp_post(request: Request) -> Response:
    return await _mcp_streamable_post(request)


@mcp_root_router.get("/mcp")
async def root_mcp_get(request: Request) -> Response:
    return await _mcp_streamable_get(request)


@mcp_root_router.delete("/mcp")
async def root_mcp_delete(request: Request) -> Response:
    return await _mcp_streamable_delete(request)


class WritebackValidationRule(BaseModel):
    field: str
    required: bool = False
    pattern: str = ""
    min: float | None = None
    max: float | None = None
    message: str = ""


class WritebackSubmissionPayload(BaseModel):
    report_id: int = 0
    table: str = Field(..., min_length=1, max_length=120)
    pk_field: str = "id"
    datasource_id: int | None = None
    changes: list[dict[str, Any]] = Field(default_factory=list)
    inserts: list[dict[str, Any]] = Field(default_factory=list)
    deletes: list[Any] = Field(default_factory=list)
    status: str = Field("pending", pattern="^(draft|pending)$")
    rules: list[WritebackValidationRule] = Field(default_factory=list)


class WritebackReviewPayload(BaseModel):
    action: str = Field(..., pattern="^(approve|reject)$")
    note: str = ""
    after_webhook: str = ""


def _validate_writeback_rules(
    changes: list[dict[str, Any]],
    inserts: list[dict[str, Any]],
    rules: list[WritebackValidationRule],
) -> list[str]:
    import re as _re

    if not rules:
        return []
    rule_map = {r.field: r for r in rules}
    errs: list[str] = []

    def _check_val(field: str, val: Any, loc: str) -> None:
        rule = rule_map.get(field)
        if not rule:
            return
        s = "" if val is None else str(val).strip()
        if rule.required and not s:
            errs.append(rule.message or f"{loc}.{field} 不能为空")
            return
        if not s:
            return
        if rule.pattern:
            if len(rule.pattern) > 256:
                errs.append(f"{loc}.{field} 校验正则表达式过长")
            else:
                try:
                    if not _re.search(rule.pattern, s):
                        errs.append(rule.message or f"{loc}.{field} 格式不符合规则 ({rule.pattern})")
                except _re.error as exc:
                    errs.append(f"{loc}.{field} 校验正则表达式语法无效: {exc}")
        if rule.min is not None or rule.max is not None:
            try:
                nv = float(s)
                if rule.min is not None and nv < rule.min:
                    errs.append(rule.message or f"{loc}.{field} 不能小于 {rule.min}")
                if rule.max is not None and nv > rule.max:
                    errs.append(rule.message or f"{loc}.{field} 不能大于 {rule.max}")
            except ValueError:
                errs.append(rule.message or f"{loc}.{field} 必须为数值")

    for i, ch in enumerate(changes):
        if isinstance(ch, dict) and ch.get("field"):
            _check_val(str(ch["field"]), ch.get("value"), f"修改行#{i+1}")
    for i, ins in enumerate(inserts):
        if isinstance(ins, dict):
            checked_fields: set[str] = set()
            for k, v in ins.items():
                sk = str(k)
                checked_fields.add(sk)
                _check_val(sk, v, f"新增行#{i+1}")
            for req_f, rule in rule_map.items():
                if rule.required and req_f not in checked_fields:
                    _check_val(str(req_f), None, f"新增行#{i+1}")
    return errs


@enterprise_router.post("/writeback/submissions")
def api_create_writeback_submission(payload: WritebackSubmissionPayload) -> dict[str, Any]:
    """提交填报草稿或送审单（执行字段级必填/正则/数值范围校验）。"""
    errors = _validate_writeback_rules(payload.changes, payload.inserts, payload.rules)
    if errors:
        raise HTTPException(status_code=422, detail={"message": "填报校验未通过", "errors": errors})
    ctx = get_current_user_ctx()
    ts = now_iso()
    raw_body = {
        "table": payload.table,
        "pk_field": payload.pk_field,
        "datasource_id": payload.datasource_id,
        "changes": payload.changes,
        "inserts": payload.inserts,
        "deletes": payload.deletes,
    }
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO writeback_submissions (report_id, table_name, datasource_id, payload_json, status, submitter, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                payload.report_id,
                payload.table,
                payload.datasource_id,
                json.dumps(raw_body, ensure_ascii=False),
                payload.status,
                ctx.get("username") or "anonymous",
                ts,
                ts,
            ),
        )
        sid = int(cur.lastrowid)
    return {"id": sid, "status": payload.status, "table": payload.table, "created_at": ts}


@enterprise_router.get("/writeback/submissions")
def api_list_writeback_submissions(status: str = "", report_id: int | None = None) -> dict[str, Any]:
    sql = "SELECT * FROM writeback_submissions WHERE 1=1"
    params: list[Any] = []
    if status.strip():
        sql += " AND status = ?"
        params.append(status.strip())
    if report_id is not None:
        sql += " AND report_id = ?"
        params.append(int(report_id))
    sql += " ORDER BY id DESC LIMIT 100"
    with get_meta_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return {
        "items": [
            {
                "id": int(r["id"]),
                "report_id": int(r["report_id"]),
                "table_name": r["table_name"],
                "status": r["status"],
                "submitter": r["submitter"],
                "reviewer": r["reviewer"],
                "review_note": r["review_note"],
                "payload": json.loads(r["payload_json"] or "{}"),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]
    }


@enterprise_router.post("/writeback/submissions/{sub_id}/review")
def api_review_writeback_submission(sub_id: int, payload: WritebackReviewPayload) -> dict[str, Any]:
    """审核填报单：通过后自动执行真实写回落库并支持 SSRF 校验后的 Webhook 通知（原子状态占位防并发双写）。"""
    from backend.services.datasource_service import apply_writeback_updates

    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM writeback_submissions WHERE id = ?", (sub_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="填报审核单不存在")
    if row["status"] != "pending":
        raise HTTPException(status_code=400, detail=f"仅待审状态 (pending) 允许审批，当前状态为 ({row['status']})")

    if payload.action == "approve" and payload.after_webhook.strip():
        validate_api_url_ssrf(payload.after_webhook.strip())

    ctx = get_current_user_ctx()
    ts = now_iso()
    next_status = "approved" if payload.action == "approve" else "rejected"
    # 原子抢占 pending 状态，彻底防止并发双击审批导致重复落库
    with get_meta_conn() as conn:
        cur = conn.execute(
            "UPDATE writeback_submissions SET status = ?, reviewer = ?, review_note = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
            ("approving" if payload.action == "approve" else "rejected", ctx.get("username") or "admin", payload.note.strip(), ts, sub_id),
        )
        if (cur.rowcount or 0) != 1:
            raise HTTPException(status_code=409, detail="该审核单已被其他请求处理，请刷新后查看")

    wb_result = None
    if payload.action == "approve":
        try:
            body = json.loads(row["payload_json"] or "{}")
            wb_result = apply_writeback_updates(
                table=body["table"],
                pk_field=body.get("pk_field") or "id",
                changes=body.get("changes") or [],
                inserts=body.get("inserts") or [],
                deletes=body.get("deletes") or [],
                datasource_id=body.get("datasource_id"),
            )
        except Exception:
            with get_meta_conn() as conn:
                conn.execute("UPDATE writeback_submissions SET status = 'pending', updated_at = ? WHERE id = ?", (now_iso(), sub_id))
            raise
        with get_meta_conn() as conn:
            conn.execute("UPDATE writeback_submissions SET status = 'approved', updated_at = ? WHERE id = ?", (now_iso(), sub_id))
        if payload.after_webhook.strip():
            try:
                import httpx

                with httpx.Client(timeout=6.0, follow_redirects=False) as hc:
                    hc.post(
                        payload.after_webhook.strip(),
                        json={"event": "writeback.approved", "submission_id": sub_id, "result": wb_result},
                    )
            except Exception:
                pass

    return {"id": sub_id, "status": next_status, "writeback_result": wb_result, "updated_at": ts}
