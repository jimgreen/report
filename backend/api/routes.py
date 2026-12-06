"""Report V3.0 REST API 路由：
覆盖数据源(含多外部库)、数据集/上传、字典、报表/智能生成/版本/填报、大屏、定时调度/快照、分享密码、可选RBAC与系统诊断备份。
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import io
import json
import os
import platform
import re
import secrets
import sqlite3
import sys
import threading
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from backend.config import (
    get_default_scene_code,
    get_protected_scene_codes,
    get_runtime_config,
)
from backend.db import (
    flush_audit_logs,
    get_data_dir,
    get_doc_templates_dir,
    get_meta_conn,
    get_meta_db_path,
    get_sample_db_path,
    get_snapshots_dir,
    get_uploads_dir,
    now_iso,
)
from backend.services.auth_service import (
    authenticate_user,
    check_login_rate_limit,
    clear_login_failures,
    decrypt_sensitive_config,
    encrypt_sensitive_config,
    get_current_user_ctx,
    get_runtime_mode,
    get_saas_mode,
    hash_password,
    mask_sensitive_config,
    record_login_failure,
    verify_password,
    verify_session,
)
from backend.services.cache_service import query_cache
from backend.services.datasource_service import (
    SUPPORTED_DATASOURCE_TYPES,
    WritebackValidationError,
    apply_datasource_batch_migration,
    apply_master_detail_writeback,
    apply_writeback_updates,
    execute_dataset_by_code,
    execute_dataset_by_record,
    execute_datasets_parallel,
    ext_conn_pool,
    get_ds_env_vars_config,
    get_slow_queries,
    import_uploaded_file_as_dataset,
    infer_field_meta,
    inspect_datasource_schema,
    invalidate_ds_env_vars_cache,
    list_supported_datasource_types,
    list_writeback_history,
    parse_excel_for_fill_import,
    resolve_dictionary,
    rollback_writeback_batch,
    save_ds_env_vars_config,
    scan_datasource_migration_clusters,
    test_datasource_connection,
)
from backend.services.document_engine import (
    build_sample_standard_docx,
    docx_meta_to_blocks,
    get_sample_template_default_bindings,
    inspect_docx_template,
    render_document,
)
from backend.services.document_export import (
    export_document_to_doc,
    export_document_to_docx,
    export_document_to_html,
    export_document_to_pdf,
    export_document_to_wps,
)
from backend.services.export_service import (
    batch_split_export_zip,
    export_report_to_csv,
    export_report_to_docx,
    export_report_to_html,
    export_report_to_json,
    export_report_to_pdf,
    export_report_to_xlsx,
)
from backend.services.model_service import (
    apply_schema_sync,
    build_er_join_sql,
    inspect_schema_drift,
    normalize_field_meta,
)
from backend.services.realtime_service import (
    find_dataset_usage,
    find_datasets_usage_batch,
    normalize_realtime_cfg,
    parse_datasource_uri,
    realtime_hub,
    rebind_template_dataset,
)
from backend.services.report_engine import render_report, resolve_report_params
from backend.services.scheduler_service import run_scheduled_job_now, test_smtp_delivery
from backend.services.smart_generator import (
    ai_generate_template_plan,
    ai_suggest_sql,
    build_visual_sql,
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
    generate_smart_suite,
)
from backend.services.template_hub import install_gallery_template, list_template_gallery

router = APIRouter(prefix="/api", tags=["Report"])


def _current_tenant_owner() -> tuple[str, str]:
    """返回当前请求上下文的 (tenant_id, owner_id)。"""
    uctx = get_current_user_ctx()
    return (
        str(uctx.get("tenant_id") or "default").strip() or "default",
        str(uctx.get("username") or "admin").strip() or "admin",
    )


def _assert_saas_ownership(row: Any) -> None:
    """多租户/多所有者模式下校验单条记录归属，防止跨租户 IDOR（admin 豁免）。"""
    mode = get_saas_mode()
    if mode == "none" or row is None:
        return
    uctx = get_current_user_ctx()
    if str(uctx.get("role") or "") == "admin":
        return
    keys = row.keys() if hasattr(row, "keys") else ()
    if mode == "tenant" and "tenant_id" in keys:
        row_tid = str(row["tenant_id"] or "default")
        cur_tid = str(uctx.get("tenant_id") or "default")
        if row_tid != cur_tid:
            raise HTTPException(status_code=403, detail="多租户隔离策略：禁止跨租户访问或修改资源")
    elif mode == "owner" and "owner_id" in keys:
        row_owner = str(row["owner_id"] or "")
        cur_user = str(uctx.get("username") or "anonymous")
        if row_owner and row_owner != cur_user:
            raise HTTPException(status_code=403, detail="多用户隔离策略：仅资源所有者可访问或修改")


def _safe_zip_read(zf: zipfile.ZipFile, member: str, budget: list[int]) -> bytes:
    """流式读取 ZIP 成员并按实际解压字节扣减全局预算，防御伪造 Header file_size 的 Zip Bomb。"""
    chunks: list[bytes] = []
    with zf.open(member, "r") as fh:
        while True:
            buf = fh.read(65536)
            if not buf:
                break
            budget[0] -= len(buf)
            if budget[0] < 0:
                raise HTTPException(status_code=400, detail="迁移包实际解压体积超出安全上限（256MB）")
            chunks.append(buf)
    return b"".join(chunks)


def _saas_where_clause(exclude_deleted: bool = False) -> tuple[str, tuple[Any, ...]]:
    """根据 REPORT_SAAS_MODE 与软删除标记返回列表查询 WHERE 子句。"""
    conds: list[str] = []
    params: list[Any] = []
    if exclude_deleted:
        conds.append("deleted_at = ''")
    mode = get_saas_mode()
    if mode != "none":
        uctx = get_current_user_ctx()
        if uctx.get("role") != "admin":
            if mode == "tenant":
                conds.append("tenant_id = ?")
                params.append(uctx.get("tenant_id") or "default")
            elif mode == "owner":
                conds.append("owner_id = ?")
                params.append(uctx.get("username") or "anonymous")
    if not conds:
        return "", ()
    return " WHERE " + " AND ".join(conds), tuple(params)


def require_admin_in_prod(authorization: str | None = Header(default=None)) -> None:
    """在 REPORT_MODE=prod 生产模式下强制校验管理员 Token，dev 模式下免登畅通。"""
    if get_runtime_mode() != "prod":
        return
    token = (authorization or "").replace("Bearer ", "").strip()
    sess = verify_session(token)
    if not sess or sess.get("role") != "admin":
        raise HTTPException(status_code=403, detail="生产只读模式：仅管理员登录后可执行修改操作")


@router.get("/health")
def health_check() -> dict[str, Any]:
    return {"status": "ok", "mode": get_runtime_mode(), "time": now_iso()}


# 服务器文件树浏览与模板文件导出子路由已拆分至 backend/api/fs_routes.py


# ======================== Pydantic 模型 ========================

_DS_TYPE_PATTERN = "^(" + "|".join(SUPPORTED_DATASOURCE_TYPES) + ")$"


class DatasourcePayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    type: str = Field(..., pattern=_DS_TYPE_PATTERN)
    config: dict[str, Any] = Field(default_factory=dict)
    description: str = ""


class DatasourceTestPayload(BaseModel):
    type: str
    config: dict[str, Any] = Field(default_factory=dict)


class DatasourceUriPayload(BaseModel):
    uri: str = Field(..., min_length=1, max_length=800)


class BatchDatasetsPayload(BaseModel):
    tables: list[str] = Field(..., min_length=1)
    prefix: str = ""
    cache_ttl: int = 0


class DatasetPayload(BaseModel):
    datasource_id: int | None = None
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64, pattern="^[a-zA-Z_][a-zA-Z0-9_]*$")
    scene_code: str = Field(default_factory=get_default_scene_code)
    type: str = Field(..., pattern="^(sql|procedure|mongodb|redis|milvus|api|json|csv|efile|excel|federated)$")
    query_text: str = ""
    params: list[dict[str, Any]] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)
    config: dict[str, Any] = Field(default_factory=dict)
    realtime: dict[str, Any] | None = None
    field_meta: dict[str, Any] | None = None
    model_spec: dict[str, Any] | None = None


class ErJoinBuildPayload(BaseModel):
    baseTable: str = Field(..., min_length=1)
    baseAlias: str = "t0"
    joins: list[dict[str, Any]] = Field(default_factory=list)
    columns: list[Any] = Field(default_factory=list)
    orderBy: str = ""
    orderDir: str = "ASC"
    limit: int = 500


class SchemaSyncPayload(BaseModel):
    target_type: str = Field(..., pattern="^(report|dashboard|document)$")
    target_id: int
    dataset_code: str = Field(..., min_length=1)
    renames: dict[str, str] = Field(default_factory=dict)
    append_fields: list[str] = Field(default_factory=list)


class RebindDatasetPayload(BaseModel):
    from_code: str = Field(..., min_length=1, max_length=64)
    to_code: str = Field(..., min_length=1, max_length=64)


class RealtimeNotifyPayload(BaseModel):
    dataset_codes: list[str] = Field(default_factory=list)
    table: str = ""
    datasource_id: int | None = None
    reason: str = "webhook"


class DatasetPreviewPayload(BaseModel):
    datasource_id: int | None = None
    type: str = "sql"
    query_text: str = ""
    params_def: list[dict[str, Any]] = Field(default_factory=list)
    runtime_params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] = Field(default_factory=dict)
    field_meta: dict[str, Any] = Field(default_factory=dict)
    limit: int = 100


class DatasetQueryPayload(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    limit: int = 1000


class DatasetUploadPayload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)
    name: str = ""
    code: str = ""


class DictionaryPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64, pattern="^[a-zA-Z_][a-zA-Z0-9_]*$")
    type: str = Field("static", pattern="^(static|sql|api)$")
    datasource_id: int | None = None
    items: list[dict[str, Any]] = Field(default_factory=list)
    sql_text: str = ""
    description: str = ""


class ScenePayload(BaseModel):
    code: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    sort_order: int = 100


class SceneMovePayload(BaseModel):
    scene_code: str = Field(..., min_length=1, max_length=64)


class ReportPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64)
    category: str = "general"
    scene_code: str = Field(default_factory=get_default_scene_code)
    description: str = ""
    config: dict[str, Any] = Field(default_factory=dict)
    version_note: str = ""


class ReportRenderPayload(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None


class ReportExportPayload(BaseModel):
    format: str = Field("xlsx", pattern="^(xlsx|xlsx_fast|csv|html|json|pdf|docx|ofd)$")
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None
    sheet_index: int = 0
    max_rows_per_sheet: int = 60000
    keep_formulas: bool = False
    chart_images: dict[str, str] | None = None
    seal_box: dict[str, Any] | None = None


class DashboardPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64)
    category: str = "screen"
    scene_code: str = Field(default_factory=get_default_scene_code)
    description: str = ""
    config: dict[str, Any] = Field(default_factory=dict)
    version_note: str = ""


class DashboardDataPayload(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None
    page_index: int | None = None
    only_datasets: list[str] | None = None


class DocumentPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64)
    category: str = "report_doc"
    scene_code: str = Field(default_factory=get_default_scene_code)
    description: str = ""
    config: dict[str, Any] = Field(default_factory=dict)
    version_note: str = ""


class DocumentRenderPayload(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None


class DocumentExportPayload(BaseModel):
    format: str = Field("docx", pattern="^(docx|doc|wps|pdf|html|ofd)$")
    params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None
    chart_images: dict[str, str] | None = None
    seal_box: dict[str, Any] | None = None


class DocumentMailMergePayload(BaseModel):
    dataset_code: str = Field(..., min_length=1, max_length=64)
    fmt: str = Field("docx", pattern="^(docx|pdf)$")
    filename_field: str = ""
    limit: int = Field(50, ge=1, le=200)
    config: dict[str, Any] | None = None


class DocumentTemplateUploadPayload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)


class ShareCreatePayload(BaseModel):
    target_type: str = Field(..., pattern="^(report|dashboard|document)$")
    target_id: int
    expire_hours: int = Field(168, ge=1, le=8760)
    password: str = ""
    passcode: str = ""
    allow_export: bool = True
    allow_actions: bool = False
    max_views: int = Field(0, ge=0, le=100000)
    watermark_text: str = ""


class ShareVerifyPayload(BaseModel):
    password: str = ""
    passcode: str = ""


class TemplateImportPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = ""
    category: str = "general"
    description: str = ""
    config: dict[str, Any] = Field(default_factory=dict)


class SmartGeneratePayload(BaseModel):
    dataset_code: str = Field(..., min_length=1)
    title: str = ""
    style: str = ""
    dataset_codes: list[str] = Field(default_factory=list)


class SmartSuitePayload(BaseModel):
    dataset_codes: list[str] = Field(..., min_length=1)
    title: str = ""
    scenario: str = "business"


class VisualSqlPayload(BaseModel):
    table: str
    columns: list[str] = Field(default_factory=list)
    aggregations: list[dict[str, Any]] = Field(default_factory=list)
    filters: list[dict[str, Any]] = Field(default_factory=list)
    orderBy: str = ""
    orderDir: str = "ASC"
    limit: int = 200


class AiSqlPayload(BaseModel):
    prompt: str = Field(..., min_length=1)
    datasource_id: int | None = None


class WritebackPayload(BaseModel):
    table: str
    pk_field: str = "id"
    changes: list[dict[str, Any]] = Field(default_factory=list)
    inserts: list[dict[str, Any]] = Field(default_factory=list)
    deletes: list[Any] = Field(default_factory=list)
    datasource_id: int | None = None
    handler_type: str = "sql"
    api_config: dict[str, Any] | None = None
    field_rules: dict[str, Any] | None = None


class PortalPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64)
    layout: str = Field("sidebar", pattern="^(sidebar|tabs)$")
    scene_code: str = Field(default_factory=get_default_scene_code)
    nav_items: list[dict[str, Any]] = Field(default_factory=list)
    description: str = ""


class GeoMapPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    code: str = Field(..., min_length=1, max_length=64, pattern="^[a-zA-Z0-9_\\-]+$")
    parent_code: str = "china"
    geojson: Any


class FontUploadPayload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=160)
    content_base64: str = Field(..., min_length=1)


class AiGeneratePayload(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=500)
    target_type: str = Field("auto", pattern="^(auto|report|dashboard|document|suite)$")


class GalleryInstallPayload(BaseModel):
    title: str = ""
    dataset_code: str = ""
    scene_code: str = Field(default_factory=get_default_scene_code)


class JobPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    job_type: str = Field("snapshot", pattern="^(snapshot|doc_snapshot|alert|edge_sync)$")
    target_id: int = 0
    dataset_code: str = ""
    interval_minutes: int = Field(60, ge=1, le=43200)
    cron_expr: str = ""
    mail_to: str = ""
    params_json: str = "{}"
    export_format: str = Field("xlsx", pattern="^(xlsx|html|docx|doc|wps|pdf)$")
    webhook_url: str = ""
    alert_field: str = ""
    alert_op: str = "gt"
    alert_threshold: float = 0.0
    enabled: bool = True


class QueryPresetPayload(BaseModel):
    target_type: str = Field(..., pattern="^(report|dashboard|document)$")
    target_id: int
    name: str = Field(..., min_length=1, max_length=80)
    params: dict[str, Any] = Field(default_factory=dict)
    is_default: bool = False


class BatchSplitExportPayload(BaseModel):
    split_param: str = Field(..., min_length=1, max_length=64)
    values: list[str] = Field(..., min_length=1)
    format: str = Field("pdf", pattern="^(pdf|xlsx|docx|html)$")
    base_params: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] | None = None


class TestSmtpPayload(BaseModel):
    to_addrs: str = Field(..., min_length=3, max_length=400)


class PackageExportPayload(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)
    include_datasets: bool = True
    include_datasources: bool = True
    include_api_configs: bool = True
    include_secrets: bool = True
    include_dictionaries: bool = True
    include_geomaps: bool = True
    include_web_sites: bool = True
    include_uploads: bool = True
    include_fonts: bool = False


class PackageInspectPayload(BaseModel):
    content_base64: str = Field(..., min_length=1)


class PackageImportPayload(BaseModel):
    content_base64: str = Field(..., min_length=1)
    overwrite: bool = False
    datasource_id: int | None = None
    import_datasources: bool = True
    import_api_configs: bool = True


class MasterDetailWritebackPayload(BaseModel):
    master: dict[str, Any]
    details: list[dict[str, Any]] = Field(default_factory=list)
    datasource_id: int | None = None


class FillExcelImportPayload(BaseModel):
    filename: str = Field(..., min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)
    editable_fields: list[str] = Field(default_factory=list)
    pk_field: str = "id"


class PrintTicketPayload(BaseModel):
    target_type: str = Field(..., pattern="^(report|document)$")
    target_id: int
    params: dict[str, Any] = Field(default_factory=dict)


class LoginPayload(BaseModel):
    username: str
    password: str


class UserCreatePayload(BaseModel):
    username: str = Field(..., min_length=2, max_length=40, pattern="^[a-zA-Z0-9_]+$")
    password: str = Field(..., min_length=4, max_length=80)
    role: str = Field("viewer", pattern="^(admin|viewer)$")
    display_name: str = ""


# ======================== 序列化与版本快照辅助 ========================


def _serialize_datasource(row: sqlite3.Row) -> dict[str, Any]:
    raw_cfg = json.loads(row["config_json"] or "{}")
    return {
        "id": row["id"], "name": row["name"], "type": row["type"],
        "config": mask_sensitive_config(raw_cfg), "description": row["description"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _serialize_dataset(row: sqlite3.Row) -> dict[str, Any]:
    keys = set(row.keys())
    raw_rt = json.loads(row["realtime_json"] or "{}") if "realtime_json" in keys else {}
    raw_fm = json.loads(row["field_meta_json"] or "{}") if "field_meta_json" in keys else {}
    raw_ms = json.loads(row["model_json"] or "{}") if "model_json" in keys else {}
    qt = row["query_text"] or ""
    fields = json.loads(row["fields_json"] or "[]")
    fmeta = normalize_field_meta(raw_fm) if raw_fm else infer_field_meta(fields, [], existing_meta={})
    return {
        "id": row["id"], "datasource_id": row["datasource_id"], "name": row["name"],
        "code": row["code"],
        "scene_code": (row["scene_code"] if "scene_code" in keys and row["scene_code"] else get_default_scene_code()),
        "type": row["type"], "query_text": qt,
        "params": json.loads(row["params_json"] or "[]"), "fields": fields,
        "config": json.loads(row["config_json"] or "{}"),
        "realtime": normalize_realtime_cfg(raw_rt, qt),
        "field_meta": fmeta,
        "model_spec": raw_ms if isinstance(raw_ms, dict) else {},
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _serialize_dictionary(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"], "name": row["name"], "code": row["code"], "type": row["type"],
        "datasource_id": row["datasource_id"], "items": json.loads(row["items_json"] or "[]"),
        "sql_text": row["sql_text"], "description": row["description"],
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _serialize_report(row: sqlite3.Row, include_config: bool = True) -> dict[str, Any]:
    keys = row.keys()
    item = {
        "id": row["id"], "name": row["name"], "code": row["code"], "category": row["category"],
        "scene_code": (row["scene_code"] or get_default_scene_code()) if "scene_code" in keys else get_default_scene_code(),
        "description": row["description"],
        "is_favorite": bool(row["is_favorite"]) if "is_favorite" in keys else False,
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }
    if include_config:
        item["config"] = json.loads(row["config_json"] or "{}")
    return item


def _serialize_dashboard(row: sqlite3.Row, include_config: bool = True) -> dict[str, Any]:
    keys = row.keys()
    item = {
        "id": row["id"], "name": row["name"], "code": row["code"], "category": row["category"],
        "scene_code": (row["scene_code"] or get_default_scene_code()) if "scene_code" in keys else get_default_scene_code(),
        "description": row["description"],
        "is_favorite": bool(row["is_favorite"]) if "is_favorite" in keys else False,
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }
    if include_config:
        item["config"] = json.loads(row["config_json"] or "{}")
    return item


def _serialize_document(row: sqlite3.Row, include_config: bool = True) -> dict[str, Any]:
    keys = row.keys()
    cfg = json.loads(row["config_json"] or "{}") if (include_config or "config_json" in keys) else {}
    mode_val = (row["doc_mode"] or "blocks") if "doc_mode" in keys else cfg.get("mode", "blocks")
    tpl_val = (row["doc_tpl_name"] or "") if "doc_tpl_name" in keys else cfg.get("templateName", "")
    item: dict[str, Any] = {
        "id": row["id"], "name": row["name"], "code": row["code"], "category": row["category"],
        "scene_code": (row["scene_code"] or get_default_scene_code()) if "scene_code" in keys else get_default_scene_code(),
        "description": row["description"], "mode": mode_val,
        "template_name": tpl_val,
        "is_favorite": bool(row["is_favorite"]) if "is_favorite" in keys else False,
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }
    if include_config:
        item["config"] = cfg
    return item


def _record_version(conn: sqlite3.Connection, target_type: str, target_id: int, name: str, config_json: str, note: str = "") -> None:
    """自动写入版本历史快照，并裁剪保留最近 20 版。"""
    max_v = conn.execute(
        "SELECT COALESCE(MAX(version_no), 0) FROM versions WHERE target_type = ? AND target_id = ?",
        (target_type, target_id),
    ).fetchone()[0]
    conn.execute(
        "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (target_type, target_id, int(max_v) + 1, name, note or "自动保存", config_json, now_iso()),
    )
    conn.execute(
        """
        DELETE FROM versions WHERE target_type = ? AND target_id = ?
        AND id NOT IN (
            SELECT id FROM versions WHERE target_type = ? AND target_id = ? ORDER BY version_no DESC LIMIT 20
        )
        """,
        (target_type, target_id, target_type, target_id),
    )


def _get_process_memory_mb() -> float:
    """零依赖获取当前 Python 进程常驻内存（MB）。"""
    try:
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            counters = PROCESS_MEMORY_COUNTERS()
            counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            k32 = ctypes.windll.kernel32
            k32.GetCurrentProcess.restype = wintypes.HANDLE
            psapi = ctypes.windll.psapi
            psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESS_MEMORY_COUNTERS), wintypes.DWORD]
            psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
            handle = k32.GetCurrentProcess()
            if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
                return round(counters.WorkingSetSize / (1024 * 1024), 1)
        else:
            import resource
            rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            return round(rss / (1024 * 1024 if sys.platform == "darwin" else 1024), 1)
    except Exception:
        pass
    return 0.0


# ======================== 概览、缓存、诊断与一键备份 ========================


@router.get("/overview")
def get_overview() -> dict[str, Any]:
    with get_meta_conn() as conn:
        ds_cnt = conn.execute("SELECT COUNT(*) FROM datasources").fetchone()[0]
        dset_cnt = conn.execute("SELECT COUNT(*) FROM datasets").fetchone()[0]
        dict_cnt = conn.execute("SELECT COUNT(*) FROM dictionaries").fetchone()[0]
        rpt_cnt = conn.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
        bi_cnt = conn.execute("SELECT COUNT(*) FROM dashboards").fetchone()[0]
        doc_cnt = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
        job_cnt = conn.execute("SELECT COUNT(*) FROM scheduled_jobs WHERE enabled = 1").fetchone()[0]
    db_path = get_meta_db_path()
    size_kb = round(db_path.stat().st_size / 1024.0, 1) if db_path.exists() else 0.0
    return {
        "datasources": ds_cnt, "datasets": dset_cnt, "dictionaries": dict_cnt,
        "reports": rpt_cnt, "dashboards": bi_cnt, "documents": doc_cnt, "jobs": job_cnt,
        "db_size_kb": size_kb, "memory_mb": _get_process_memory_mb(),
        "cache": query_cache.stats(), "mode": get_runtime_mode(),
        "engine": "Python + SQLite3",
    }


@router.post("/cache/clear")
def clear_cache() -> dict[str, Any]:
    return {"ok": True, "cleared": query_cache.invalidate_prefix(), "cache": query_cache.stats()}


@router.get("/system/diagnostics")
def get_system_diagnostics() -> dict[str, Any]:
    meta_p = get_meta_db_path()
    sample_p = get_sample_db_path()
    snap_dir = get_snapshots_dir()
    snaps = sorted(snap_dir.glob("*"), key=lambda p: p.stat().st_mtime, reverse=True)
    return {
        "python_version": platform.python_version(),
        "platform": platform.platform(),
        "mode": get_runtime_mode(),
        "meta_storage": get_meta_storage_info(),
        "memory_mb": _get_process_memory_mb(),
        "meta_db_kb": round(meta_p.stat().st_size / 1024.0, 1) if meta_p.exists() else 0.0,
        "sample_db_kb": round(sample_p.stat().st_size / 1024.0, 1) if sample_p.exists() else 0.0,
        "snapshot_count": len(snaps),
        "cache": query_cache.stats(),
        "slow_queries": get_slow_queries(5),
    }


@router.get("/system/backup")
def download_db_backup() -> Response:
    import tempfile

    meta_p = get_meta_db_path()
    if not meta_p.exists():
        raise HTTPException(status_code=404, detail="元数据库不存在")
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    # 使用 SQLite 在线 backup() API 生成一致性快照，避免 WAL 模式下直读主文件导致脏页或丢数据
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(prefix="report_bak_", suffix=".db", delete=False) as tf:
            tmp_path = Path(tf.name)
        src_c = sqlite3.connect(str(meta_p), timeout=15.0)
        dst_c = sqlite3.connect(str(tmp_path), timeout=15.0)
        try:
            src_c.backup(dst_c)
        finally:
            dst_c.close()
            src_c.close()
        raw_bytes = tmp_path.read_bytes()
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass
    return Response(
        content=raw_bytes,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="report_backup_{ts}.db"'},
    )


# ======================== 轻量 RBAC 鉴权与用户管理 ========================


@router.get("/auth/me")
def get_auth_me(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    token = (authorization or "").replace("Bearer ", "").strip()
    sess = verify_session(token)
    mode = get_runtime_mode()
    if sess:
        return {"authenticated": True, "username": sess["username"], "role": sess["role"], "mode": mode}
    # 默认 dev 模式以管理员权限免登畅通体验，prod 模式默认只读查看
    return {"authenticated": False, "username": "guest", "role": "viewer" if mode == "prod" else "admin", "mode": mode}


@router.post("/auth/login")
def login_user(payload: LoginPayload) -> dict[str, Any]:
    rl_key = f"login:{payload.username.strip().lower()}"
    allowed, retry_after = check_login_rate_limit(rl_key)
    if not allowed:
        raise HTTPException(status_code=429, detail=f"登录失败次数过多，请 {retry_after} 秒后再试")
    user = authenticate_user(payload.username, payload.password)
    if not user:
        record_login_failure(rl_key)
        raise HTTPException(status_code=401, detail="用户名或密码错误")
    clear_login_failures(rl_key)
    return user


@router.get("/users")
def list_users() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, username, role, display_name, created_at FROM users ORDER BY id").fetchall()
    return [dict(r) for r in rows]


@router.post("/users")
def create_user(payload: UserCreatePayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO users (username, password_hash, role, display_name, created_at) VALUES (?, ?, ?, ?, ?)",
                (payload.username, hash_password(payload.password), payload.role, payload.display_name or payload.username, ts),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail="用户名已存在") from exc
        row = conn.execute("SELECT id, username, role, display_name, created_at FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row)


@router.delete("/users/{user_id}")
def delete_user(user_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT username FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="用户不存在")
        if row["username"] == "admin":
            raise HTTPException(status_code=400, detail="禁止删除默认 admin 账户")
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return {"ok": True}


# ======================== 智能生成、可视化 SQL 与 AI 辅助 ========================


@router.post("/smart/report")
def smart_create_report(payload: SmartGeneratePayload) -> dict[str, Any]:
    """根据数据集模型与场景版式 5 秒自动分析字段并创建生产级报表。"""
    codes = [c for c in payload.dataset_codes if str(c).strip()] or [payload.dataset_code]
    style = (payload.style or "summary").strip() or "summary"
    try:
        cfg = generate_smart_report_config(payload.dataset_code, payload.title, style=style, dataset_codes=codes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    ts = now_iso()
    code = f"rpt_auto_{payload.dataset_code}_{secrets.token_hex(2)}"
    name = payload.title or f"{payload.dataset_code} 智能报表"
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO reports (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (name, code, style if style in ("summary", "crosstab", "fill", "print") else "summary", f"由数据集 {', '.join(codes)} 一键智能生成", json.dumps(cfg, ensure_ascii=False), ts, ts),
        )
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_report(row, include_config=True)


@router.post("/smart/dashboard")
def smart_create_dashboard(payload: SmartGeneratePayload) -> dict[str, Any]:
    """根据数据集模型与场景版式自动排版生成高密度 BI 监控大屏。"""
    codes = [c for c in payload.dataset_codes if str(c).strip()] or [payload.dataset_code]
    style = (payload.style or "overview").strip() or "overview"
    try:
        cfg = generate_smart_dashboard_config(payload.dataset_code, payload.title, style=style, dataset_codes=codes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    ts = now_iso()
    code = f"bi_auto_{payload.dataset_code}_{secrets.token_hex(2)}"
    name = payload.title or f"{payload.dataset_code} 智能大屏"
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO dashboards (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'screen', ?, ?, ?, ?)",
            (name, code, f"由数据集 {', '.join(codes)} 一键智能生成", json.dumps(cfg, ensure_ascii=False), ts, ts),
        )
        row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_dashboard(row, include_config=True)


@router.post("/smart/document")
def smart_create_document(payload: SmartGeneratePayload) -> dict[str, Any]:
    """根据数据集语义模型自动构建分析报告或邮件合并通知函文档模板。"""
    codes = [c for c in payload.dataset_codes if str(c).strip()] or [payload.dataset_code]
    style = (payload.style or "report").strip() or "report"
    try:
        cfg = generate_smart_document_config(payload.dataset_code, payload.title, style=style, dataset_codes=codes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    ts = now_iso()
    code = f"doc_auto_{payload.dataset_code}_{secrets.token_hex(2)}"
    name = payload.title or f"{payload.dataset_code} 智能文档"
    cat = "merge_letter" if style == "letter" else "report_doc"
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO documents (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (name, code, cat, f"由数据集 {', '.join(codes)} 一键智能生成", json.dumps(cfg, ensure_ascii=False), ts, ts),
        )
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_document(row, include_config=True)


@router.post("/smart/suite")
def smart_create_suite(payload: SmartSuitePayload) -> dict[str, Any]:
    """以模型为中心协同生成 口径统一且带钻取关联的 表单 + 大屏 + 文档三件套。"""
    try:
        bundle = generate_smart_suite(payload.dataset_codes, payload.title, scenario=payload.scenario)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    ts = now_iso()
    primary = bundle["dataset_codes"][0]
    suffix = secrets.token_hex(2)
    base_title = bundle["base_title"]
    desc = f"三端模型联建 ({', '.join(bundle['dataset_codes'])})"

    with get_meta_conn() as conn:
        rpt_code = f"rpt_suite_{primary}_{suffix}"
        cur_rpt = conn.execute(
            "INSERT INTO reports (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'summary', ?, ?, ?, ?)",
            (f"{base_title} · 明细报表", rpt_code, desc, json.dumps(bundle["report_config"], ensure_ascii=False), ts, ts),
        )
        rpt_row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur_rpt.lastrowid,)).fetchone()

        # 把新建报表注入大屏主图表的钻取目标，实现大屏 -> 表单自动钻取打通
        dash_cfg = bundle["dashboard_config"]
        for pg in dash_cfg.get("pages") or []:
            for w in pg.get("widgets") or []:
                if w.get("type") in ("bar", "line"):
                    w.setdefault("dataConfig", {})["drillTargetType"] = "report"
                    w["dataConfig"]["drillTargetId"] = rpt_row["id"]
                    w["dataConfig"]["drillTargetCode"] = rpt_code
        dash_cfg["widgets"] = (dash_cfg.get("pages") or [{}])[0].get("widgets") or dash_cfg.get("widgets", [])

        cur_bi = conn.execute(
            "INSERT INTO dashboards (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'screen', ?, ?, ?, ?)",
            (f"{base_title} · 监控大屏", f"bi_suite_{primary}_{suffix}", desc, json.dumps(dash_cfg, ensure_ascii=False), ts, ts),
        )
        bi_row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (cur_bi.lastrowid,)).fetchone()

        cur_doc = conn.execute(
            "INSERT INTO documents (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'report_doc', ?, ?, ?, ?)",
            (f"{base_title} · 分析报告", f"doc_suite_{primary}_{suffix}", desc, json.dumps(bundle["document_config"], ensure_ascii=False), ts, ts),
        )
        doc_row = conn.execute("SELECT * FROM documents WHERE id = ?", (cur_doc.lastrowid,)).fetchone()

    return {
        "ok": True,
        "base_title": base_title,
        "dataset_codes": bundle["dataset_codes"],
        "report": _serialize_report(rpt_row, include_config=False),
        "dashboard": _serialize_dashboard(bi_row, include_config=False),
        "document": _serialize_document(doc_row, include_config=False),
    }


@router.post("/smart/sql")
def smart_build_sql(payload: VisualSqlPayload) -> dict[str, Any]:
    try:
        return {"sql": build_visual_sql(payload.model_dump())}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/smart/ai-sql")
def smart_ai_sql(payload: AiSqlPayload) -> dict[str, Any]:
    schema_txt = ""
    if payload.datasource_id:
        try:
            sch = inspect_datasource_schema(payload.datasource_id)
            schema_txt = "\n".join(
                f"{t['name']}({', '.join(c['name'] for c in t['columns'])})" for t in sch.get("tables", [])
            )
        except Exception:
            pass
    return ai_suggest_sql(payload.prompt, schema_txt)


# ======================== 版本历史快照与一键回滚 ========================


@router.get("/versions/detail/{version_id}")
def get_version_detail(version_id: int) -> dict[str, Any]:
    from backend.services.auth_service import check_resource_acl

    with get_meta_conn() as conn:
        v = conn.execute("SELECT * FROM versions WHERE id = ?", (version_id,)).fetchone()
        if not v:
            raise HTTPException(status_code=404, detail="版本快照不存在")
        if not check_resource_acl(str(v["target_type"]), int(v["target_id"]), "view"):
            raise HTTPException(status_code=403, detail="无权查看该受限资源的版本快照")
        tbl = {"report": "reports", "dashboard": "dashboards", "document": "documents"}.get(v["target_type"])
        if tbl:
            owner_row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (v["target_id"],)).fetchone()
            _assert_saas_ownership(owner_row)
    return {
        "id": v["id"],
        "target_type": v["target_type"],
        "target_id": v["target_id"],
        "version_no": v["version_no"],
        "name": v["name"],
        "note": v["note"],
        "config": json.loads(v["config_json"] or "{}"),
        "created_at": v["created_at"],
    }


@router.get("/versions/{target_type}/{target_id}")
def list_versions(target_type: str, target_id: int) -> list[dict[str, Any]]:
    from backend.services.auth_service import check_resource_acl

    if not check_resource_acl(target_type, int(target_id), "view"):
        raise HTTPException(status_code=403, detail="无权查看该受限资源的版本列表")
    with get_meta_conn() as conn:
        tbl = {"report": "reports", "dashboard": "dashboards", "document": "documents"}.get(target_type)
        if tbl:
            owner_row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (target_id,)).fetchone()
            _assert_saas_ownership(owner_row)
        rows = conn.execute(
            "SELECT id, target_type, target_id, version_no, name, note, created_at FROM versions WHERE target_type = ? AND target_id = ? ORDER BY version_no DESC",
            (target_type, target_id),
        ).fetchall()
    return [dict(r) for r in rows]


@router.post("/versions/{version_id}/restore")
def restore_version(version_id: int) -> dict[str, Any]:
    from backend.services.auth_service import check_resource_acl

    ts = now_iso()
    with get_meta_conn() as conn:
        v = conn.execute("SELECT * FROM versions WHERE id = ?", (version_id,)).fetchone()
        if not v:
            raise HTTPException(status_code=404, detail="版本快照不存在")
        if not check_resource_acl(str(v["target_type"]), int(v["target_id"]), "edit"):
            raise HTTPException(status_code=403, detail="无权回滚该受限资源（需要 edit 权限）")
        table = {"report": "reports", "dashboard": "dashboards", "document": "documents"}.get(v["target_type"], "reports")
        owner_row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (v["target_id"],)).fetchone()
        if not owner_row:
            raise HTTPException(status_code=404, detail="目标对象已不存在")
        _assert_saas_ownership(owner_row)
        cur = conn.execute(
            f"UPDATE {table} SET name = ?, config_json = ?, updated_at = ? WHERE id = ?",
            (v["name"], v["config_json"], ts, v["target_id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="目标对象已不存在")
        _record_version(conn, v["target_type"], v["target_id"], v["name"], v["config_json"], f"回滚自 v{v['version_no']}")
        row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (v["target_id"],)).fetchone()
    if table == "reports":
        return _serialize_report(row, True)
    if table == "documents":
        return _serialize_document(row, True)
    return _serialize_dashboard(row, True)


# ======================== Web 数据填报写回 ========================


@router.post("/writeback")
def submit_writeback(payload: WritebackPayload) -> dict[str, Any]:
    try:
        return apply_writeback_updates(
            payload.table,
            payload.pk_field,
            payload.changes,
            inserts=payload.inserts,
            deletes=payload.deletes,
            datasource_id=payload.datasource_id,
            handler_type=payload.handler_type,
            api_config=payload.api_config,
            field_rules=payload.field_rules,
        )
    except WritebackValidationError as exc:
        raise HTTPException(status_code=422, detail={"message": str(exc), "errors": exc.errors}) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ======================== 定时调度、历史归档与告警中心 ========================


@router.get("/jobs")
def list_jobs() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM scheduled_jobs ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


@router.post("/jobs")
def create_job(payload: JobPayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO scheduled_jobs (
                name, job_type, target_id, dataset_code, interval_minutes, cron_expr, mail_to, params_json, export_format,
                webhook_url, alert_field, alert_op, alert_threshold, enabled, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.name, payload.job_type, payload.target_id, payload.dataset_code,
                payload.interval_minutes, payload.cron_expr.strip(), payload.mail_to.strip(), (payload.params_json or "{}").strip(),
                payload.export_format, payload.webhook_url,
                payload.alert_field, payload.alert_op, payload.alert_threshold,
                1 if payload.enabled else 0, ts, ts,
            ),
        )
        row = conn.execute("SELECT * FROM scheduled_jobs WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row)


@router.put("/jobs/{job_id}")
def update_job(job_id: int, payload: JobPayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            """
            UPDATE scheduled_jobs
            SET name = ?, job_type = ?, target_id = ?, dataset_code = ?, interval_minutes = ?,
                cron_expr = ?, mail_to = ?, params_json = ?,
                export_format = ?, webhook_url = ?, alert_field = ?, alert_op = ?,
                alert_threshold = ?, enabled = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                payload.name, payload.job_type, payload.target_id, payload.dataset_code,
                payload.interval_minutes, payload.cron_expr.strip(), payload.mail_to.strip(), (payload.params_json or "{}").strip(),
                payload.export_format, payload.webhook_url,
                payload.alert_field, payload.alert_op, payload.alert_threshold,
                1 if payload.enabled else 0, ts, job_id,
            ),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="定时任务不存在")
        row = conn.execute("SELECT * FROM scheduled_jobs WHERE id = ?", (job_id,)).fetchone()
    return dict(row)


@router.delete("/jobs/{job_id}")
def delete_job(job_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM scheduled_jobs WHERE id = ?", (job_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="定时任务不存在")
    return {"ok": True}


@router.post("/jobs/{job_id}/run")
def trigger_job_now(job_id: int) -> dict[str, Any]:
    try:
        return run_scheduled_job_now(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/jobs/runs")
def list_job_runs() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute(
            """
            SELECT r.*, j.name AS job_name, j.job_type
            FROM job_runs r LEFT JOIN scheduled_jobs j ON r.job_id = j.id
            ORDER BY r.id DESC LIMIT 60
            """
        ).fetchall()
    return [dict(r) for r in rows]


@router.get("/snapshots/{filename}")
def download_snapshot(filename: str) -> FileResponse:
    safe_name = Path(filename).name
    target = get_snapshots_dir() / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="快照文件不存在")
    return FileResponse(str(target), filename=safe_name)


# ======================== 数据源 API ========================


@router.get("/datasources/types")
def list_datasource_types() -> list[dict[str, Any]]:
    """返回国内外主流数据源注册表与本机驱动就绪探测结果。"""
    return list_supported_datasource_types()


class DatasourceEnvVarsPayload(BaseModel):
    active_profile: str = "default"
    profiles: list[str] = Field(default_factory=lambda: ["default", "test", "prod"])
    vars: list[dict[str, Any]] = Field(default_factory=list)


class DatasourceBatchMigratePayload(BaseModel):
    find_text: str
    replace_text: str = ""
    fields: list[str] | None = None
    datasource_ids: list[int] | None = None
    extract_var: dict[str, Any] | None = None
    dry_run: bool = True
    test_after: bool = False


@router.get("/datasources/env-vars")
def get_datasource_env_vars_endpoint() -> dict[str, Any]:
    """获取全局多目录挂载点与多数据库连接变量配置（含当前生效值与引用统计）。"""
    return get_ds_env_vars_config(include_refs=True)


@router.put("/datasources/env-vars")
def save_datasource_env_vars_endpoint(payload: DatasourceEnvVarsPayload) -> dict[str, Any]:
    """保存多目录与多数据库连接变量并切换激活环境（热生效，自动清理连接池与缓存）。"""
    try:
        return save_ds_env_vars_config(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/datasources/migrate/scan")
def scan_datasource_migration_endpoint() -> dict[str, Any]:
    """自动扫描存量数据源，聚类高频目录前缀、数据库主机与 API 基址。"""
    return scan_datasource_migration_clusters()


@router.post("/datasources/migrate/apply")
def apply_datasource_migration_endpoint(payload: DatasourceBatchMigratePayload) -> dict[str, Any]:
    """批量迁移/替换数据源路径前缀或主机地址（支持一键提取命名变量、Dry-Run 预览与批量测通）。"""
    try:
        return apply_datasource_batch_migration(
            find_text=payload.find_text,
            replace_text=payload.replace_text,
            fields=payload.fields,
            datasource_ids=payload.datasource_ids,
            extract_var=payload.extract_var,
            dry_run=payload.dry_run,
            test_after=payload.test_after,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/datasources")
def list_datasources() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM datasources ORDER BY id DESC").fetchall()
    return [_serialize_datasource(r) for r in rows]


@router.post("/datasources")
def create_datasource(payload: DatasourcePayload) -> dict[str, Any]:
    ts = now_iso()
    enc_cfg = encrypt_sensitive_config(payload.config)
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO datasources (name, type, config_json, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (payload.name, payload.type, json.dumps(enc_cfg, ensure_ascii=False), payload.description, ts, ts),
        )
        row = conn.execute("SELECT * FROM datasources WHERE id = ?", (cur.lastrowid,)).fetchone()
    query_cache.invalidate_prefix()
    return _serialize_datasource(row)


@router.put("/datasources/{ds_id}")
def update_datasource(ds_id: int, payload: DatasourcePayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        prev_row = conn.execute("SELECT config_json FROM datasources WHERE id = ?", (ds_id,)).fetchone()
        if not prev_row:
            raise HTTPException(status_code=404, detail="数据源不存在")
        prev_cfg = json.loads(prev_row["config_json"] or "{}")
        # 生产模式下非管理员修改目标地址（host/url/endpoint/uri/dsn）时，禁止复用旧连接凭据（防重定向窃密）
        endpoint_changed = any(
            str((payload.config or {}).get(k) or "").strip() != str(prev_cfg.get(k) or "").strip()
            for k in ("host", "url", "base_url", "endpoint", "uri", "dsn")
        )
        cur_u_role = str(get_current_user_ctx().get("role") or "viewer")
        block_secret_reuse = endpoint_changed and get_runtime_mode() == "prod" and cur_u_role != "admin"
        enc_cfg = encrypt_sensitive_config(payload.config, {} if block_secret_reuse else prev_cfg)
        conn.execute(
            "UPDATE datasources SET name = ?, type = ?, config_json = ?, description = ?, updated_at = ? WHERE id = ?",
            (payload.name, payload.type, json.dumps(enc_cfg, ensure_ascii=False), payload.description, ts, ds_id),
        )
        row = conn.execute("SELECT * FROM datasources WHERE id = ?", (ds_id,)).fetchone()
    ext_conn_pool.invalidate(payload.type)
    query_cache.invalidate_prefix()
    return _serialize_datasource(row)


@router.get("/datasources/{ds_id}/usage")
def get_datasource_usage_endpoint(ds_id: int) -> dict[str, Any]:
    """统计指定数据源下游关联的数据集与模板影响面清单，供删除前风险提示。"""
    with get_meta_conn() as conn:
        ds_row = conn.execute("SELECT id, name FROM datasources WHERE id = ?", (ds_id,)).fetchone()
        if not ds_row:
            raise HTTPException(status_code=404, detail="数据源不存在")
        ds_items = [
            dict(r)
            for r in conn.execute("SELECT id, name, code FROM datasets WHERE datasource_id = ? ORDER BY id DESC", (ds_id,)).fetchall()
        ]
    refs: list[dict[str, Any]] = []
    seen_ref: set[tuple[str, int]] = set()
    usage_map = find_datasets_usage_batch([item["code"] for item in ds_items])
    for item in ds_items:
        u = usage_map.get(item["code"]) or {}
        for ttype in ("reports", "dashboards", "documents"):
            for ref in u.get(ttype) or []:
                key = (ttype, int(ref.get("id", 0)))
                if key not in seen_ref:
                    seen_ref.add(key)
                    refs.append({"type": ttype.rstrip("s"), "id": ref.get("id"), "name": ref.get("name"), "dataset_code": item["code"]})
    return {
        "datasource_id": ds_id,
        "name": ds_row["name"],
        "datasets": ds_items,
        "templates": refs,
        "total_refs": len(ds_items) + len(refs),
    }


@router.delete("/datasources/{ds_id}")
def delete_datasource(ds_id: int, check_refs: int = Query(0, description="设为1时若存在下游引用则返回409与影响清单")) -> dict[str, Any]:
    if check_refs:
        usage = get_datasource_usage_endpoint(ds_id)
        if usage["total_refs"] > 0:
            raise HTTPException(status_code=409, detail={"message": f"该数据源正被 {len(usage['datasets'])} 个数据集与 {len(usage['templates'])} 个模板引用", "usage": usage})
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM datasources WHERE id = ?", (ds_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="数据源不存在")
    ext_conn_pool.invalidate()
    query_cache.invalidate_prefix()
    return {"ok": True}


@router.post("/datasources/test")
def test_datasource(payload: DatasourceTestPayload) -> dict[str, Any]:
    try:
        return test_datasource_connection(payload.type, payload.config)
    except Exception as exc:
        return {"ok": False, "message": str(exc)}


@router.post("/datasources/parse-uri")
def parse_datasource_uri_endpoint(payload: DatasourceUriPayload) -> dict[str, Any]:
    try:
        return parse_datasource_uri(payload.uri)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/datasources/{ds_id}/schema")
def get_datasource_schema(ds_id: int) -> dict[str, Any]:
    try:
        return inspect_datasource_schema(ds_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/datasources/{ds_id}/batch-datasets")
def batch_create_datasets(ds_id: int, payload: BatchDatasetsPayload) -> dict[str, Any]:
    try:
        schema = inspect_datasource_schema(ds_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    with get_meta_conn() as conn:
        src_row = conn.execute("SELECT * FROM datasources WHERE id = ?", (ds_id,)).fetchone()
        if not src_row:
            raise HTTPException(status_code=404, detail="数据源不存在")
        existing_codes = {r["code"] for r in conn.execute("SELECT code FROM datasets").fetchall()}

    src_type = (src_row["type"] or "sqlite").lower()
    schema_map = {t["name"]: t for t in (schema.get("tables") or [])}
    created: list[dict[str, Any]] = []
    ts = now_iso()
    prefix = re.sub(r"[^a-zA-Z0-9_]", "_", payload.prefix.strip()).strip("_").lower()

    with get_meta_conn() as conn:
        for raw_tbl in payload.tables:
            tbl = str(raw_tbl or "").strip()
            if not tbl:
                continue
            t_meta = schema_map.get(tbl, {})
            cols = [c["name"] for c in (t_meta.get("columns") or []) if c.get("name")]
            base_code = re.sub(r"[^a-zA-Z0-9_]", "_", f"{prefix}_{tbl}" if prefix else tbl).strip("_").lower()
            if not base_code or base_code[0].isdigit():
                base_code = f"ds_{base_code}"
            base_code = base_code[:56]
            code = base_code
            seq = 2
            while code in existing_codes:
                code = f"{base_code[:50]}_{seq}"
                seq += 1
            existing_codes.add(code)

            if src_type in ("mongodb", "redis", "milvus", "efile", "excel"):
                ds_kind = src_type if src_type in ("mongodb", "redis", "milvus", "efile", "excel") else "sql"
                q_text = tbl if ds_kind in ("efile", "excel") else (f'{{"collection": "{tbl}", "limit": 500}}' if ds_kind == "mongodb" else tbl)
            else:
                ds_kind = "sql"
                safe_q_tbl = f'"{tbl}"' if re.search(r"[^a-zA-Z0-9_]", tbl) else tbl
                q_text = f"SELECT * FROM {safe_q_tbl}"

            rt_cfg = normalize_realtime_cfg({"enabled": True, "mode": "event", "interval_sec": 5, "source_tables": [tbl]}, q_text)
            cfg_obj = {"cacheTtl": max(0, int(payload.cache_ttl or 0))}
            fmeta = infer_field_meta(cols, [], existing_meta={})
            cur = conn.execute(
                """
                INSERT INTO datasets (
                    datasource_id, name, code, type, query_text, params_json, fields_json,
                    config_json, realtime_json, field_meta_json, model_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, '{}', ?, ?)
                """,
                (
                    ds_id, tbl, code, ds_kind, q_text,
                    json.dumps(cols, ensure_ascii=False),
                    json.dumps(cfg_obj, ensure_ascii=False),
                    json.dumps(rt_cfg, ensure_ascii=False),
                    json.dumps(fmeta, ensure_ascii=False),
                    ts, ts,
                ),
            )
            row = conn.execute("SELECT * FROM datasets WHERE id = ?", (cur.lastrowid,)).fetchone()
            created.append(_serialize_dataset(row))

    return {"ok": True, "count": len(created), "datasets": created}


@router.post("/datasources/quick-upload-file")
def quick_upload_file_datasource(payload: DatasetUploadPayload) -> dict[str, Any]:
    """拖拽上传 .xlsx/.csv/.db/.sqlite/.e/.txt 一步自动建立数据源 + 数据集并推导字段语义。"""
    try:
        raw = base64.b64decode(payload.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="文件内容 Base64 解码失败") from exc
    if len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="单次上传文件不得超过 20MB")

    fname = Path(payload.filename.strip()).name
    ext = Path(fname).suffix.lower()
    ts = now_iso()

    if ext in (".xlsx", ".xlsm", ".csv"):
        try:
            ds_obj = import_uploaded_file_as_dataset(fname, raw, payload.name, payload.code)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        # 为刚导入的数据集补全语义元数据
        try:
            sample = execute_dataset_by_code(ds_obj["code"], limit=50, use_cache=False)
            fmeta = infer_field_meta(sample.get("fields") or ds_obj.get("fields") or [], sample.get("rows") or [])
            with get_meta_conn() as conn:
                conn.execute("UPDATE datasets SET field_meta_json = ? WHERE id = ?", (json.dumps(fmeta, ensure_ascii=False), ds_obj["id"]))
                row = conn.execute("SELECT * FROM datasets WHERE id = ?", (ds_obj["id"],)).fetchone()
                ds_obj = _serialize_dataset(row)
        except Exception:
            pass
        return {"ok": True, "datasource": None, "dataset": ds_obj}

    if ext not in (".db", ".sqlite", ".sqlite3", ".e", ".txt"):
        raise HTTPException(status_code=400, detail=f"暂不支持的文件类型: {ext}，支持 .xlsx/.csv/.db/.sqlite/.e/.txt")

    up_dir = get_data_dir() / "uploads"
    up_dir.mkdir(parents=True, exist_ok=True)
    safe_stem = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fa5]", "_", Path(fname).stem).strip("_") or "upload"
    target_path = up_dir / f"{safe_stem}_{secrets.token_hex(2)}{ext}"
    target_path.write_bytes(raw)

    ds_type = "sqlite" if ext in (".db", ".sqlite", ".sqlite3") else "efile"
    ds_name = payload.name.strip() or f"文件源 · {fname}"
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO datasources (name, type, config_json, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            (ds_name, ds_type, json.dumps({"path": str(target_path)}, ensure_ascii=False), f"拖拽上传文件 {fname}", ts, ts),
        )
        src_row = conn.execute("SELECT * FROM datasources WHERE id = ?", (cur.lastrowid,)).fetchone()
        src_id = src_row["id"]

    try:
        sch = inspect_datasource_schema(src_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"解析上传文件结构失败: {exc}") from exc

    tables = sch.get("tables") or []
    created_ds = None
    if tables:
        tbl0 = tables[0]["name"]
        cols0 = [c["name"] for c in (tables[0].get("columns") or []) if c.get("name")]
        base_code = re.sub(r"[^a-zA-Z0-9_]", "_", payload.code.strip() or tbl0).strip("_").lower()
        if not base_code or base_code[0].isdigit():
            base_code = f"ds_{base_code or 'file'}"
        with get_meta_conn() as conn:
            exist = {r["code"] for r in conn.execute("SELECT code FROM datasets").fetchall()}
            code = base_code[:56]
            seq = 2
            while code in exist:
                code = f"{base_code[:50]}_{seq}"
                seq += 1
            q_text = tbl0 if ds_type == "efile" else f'SELECT * FROM "{tbl0}"'
            rt_cfg = normalize_realtime_cfg({"enabled": True, "mode": "event", "interval_sec": 5, "source_tables": [tbl0]}, q_text)
            fmeta = infer_field_meta(cols0, [], existing_meta={})
            dcur = conn.execute(
                """
                INSERT INTO datasets (
                    datasource_id, name, code, type, query_text, params_json, fields_json,
                    config_json, realtime_json, field_meta_json, model_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, '[]', ?, '{"cacheTtl":30}', ?, ?, '{}', ?, ?)
                """,
                (
                    src_id, payload.name.strip() or tbl0, code, ds_type if ds_type == "efile" else "sql", q_text,
                    json.dumps(cols0, ensure_ascii=False), json.dumps(rt_cfg, ensure_ascii=False),
                    json.dumps(fmeta, ensure_ascii=False), ts, ts,
                ),
            )
            drow = conn.execute("SELECT * FROM datasets WHERE id = ?", (dcur.lastrowid,)).fetchone()
            created_ds = _serialize_dataset(drow)
            # 用样例进一步增强语义推导
            try:
                sample = execute_dataset_by_code(code, limit=30, use_cache=False)
                fmeta2 = infer_field_meta(sample.get("fields") or cols0, sample.get("rows") or [], existing_meta=fmeta)
                conn.execute("UPDATE datasets SET field_meta_json = ? WHERE id = ?", (json.dumps(fmeta2, ensure_ascii=False), drow["id"]))
                drow2 = conn.execute("SELECT * FROM datasets WHERE id = ?", (drow["id"],)).fetchone()
                created_ds = _serialize_dataset(drow2)
            except Exception:
                pass
    return {"ok": True, "datasource": _serialize_datasource(src_row), "dataset": created_ds, "schema": sch}


# ======================== 数据集与文件上传 API ========================


@router.get("/datasets")
def list_datasets(scene_code: str = "") -> list[dict[str, Any]]:
    sc = (scene_code or "").strip()
    with get_meta_conn() as conn:
        if sc:
            rows = conn.execute("SELECT * FROM datasets WHERE scene_code = ? ORDER BY id DESC", (sc,)).fetchall()
        else:
            rows = conn.execute("SELECT * FROM datasets ORDER BY id DESC").fetchall()
    return [_serialize_dataset(r) for r in rows]


@router.post("/datasets")
def create_dataset(payload: DatasetPayload) -> dict[str, Any]:
    ts = now_iso()
    sc = (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code()
    rt_cfg = normalize_realtime_cfg(payload.realtime, payload.query_text)
    fmeta = normalize_field_meta(payload.field_meta) if payload.field_meta else infer_field_meta(payload.fields, [], existing_meta={})
    mspec = payload.model_spec if isinstance(payload.model_spec, dict) else {}
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO datasets (
                    datasource_id, name, code, scene_code, type, query_text, params_json, fields_json,
                    config_json, realtime_json, field_meta_json, model_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.datasource_id, payload.name, payload.code, sc, payload.type, payload.query_text,
                    json.dumps(payload.params, ensure_ascii=False),
                    json.dumps(payload.fields, ensure_ascii=False),
                    json.dumps(payload.config, ensure_ascii=False),
                    json.dumps(rt_cfg, ensure_ascii=False),
                    json.dumps(fmeta, ensure_ascii=False),
                    json.dumps(mspec, ensure_ascii=False),
                    ts, ts,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"数据集编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM datasets WHERE id = ?", (cur.lastrowid,)).fetchone()
    query_cache.invalidate_prefix(f"ds:{payload.code}")
    realtime_hub.publish_datasets([payload.code], reason="dataset_saved")
    return _serialize_dataset(row)


@router.put("/datasets/{dataset_id}")
def update_dataset(dataset_id: int, payload: DatasetPayload) -> dict[str, Any]:
    ts = now_iso()
    sc = (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code()
    rt_cfg = normalize_realtime_cfg(payload.realtime, payload.query_text)
    with get_meta_conn() as conn:
        old = conn.execute("SELECT field_meta_json, model_json FROM datasets WHERE id = ?", (dataset_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="数据集不存在")
        old_fm = json.loads(old["field_meta_json"] or "{}")
        old_ms = json.loads(old["model_json"] or "{}")
        fmeta = normalize_field_meta(payload.field_meta) if payload.field_meta is not None else old_fm
        mspec = payload.model_spec if payload.model_spec is not None else old_ms
        try:
            cur = conn.execute(
                """
                UPDATE datasets
                SET datasource_id = ?, name = ?, code = ?, scene_code = ?, type = ?, query_text = ?,
                    params_json = ?, fields_json = ?, config_json = ?, realtime_json = ?,
                    field_meta_json = ?, model_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    payload.datasource_id, payload.name, payload.code, sc, payload.type, payload.query_text,
                    json.dumps(payload.params, ensure_ascii=False),
                    json.dumps(payload.fields, ensure_ascii=False),
                    json.dumps(payload.config, ensure_ascii=False),
                    json.dumps(rt_cfg, ensure_ascii=False),
                    json.dumps(fmeta, ensure_ascii=False),
                    json.dumps(mspec, ensure_ascii=False),
                    ts, dataset_id,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"数据集编码 '{payload.code}' 已存在") from exc
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="数据集不存在")
        row = conn.execute("SELECT * FROM datasets WHERE id = ?", (dataset_id,)).fetchone()
    query_cache.invalidate_prefix(f"ds:{payload.code}")
    realtime_hub.publish_datasets([payload.code], reason="dataset_saved")
    return _serialize_dataset(row)


@router.post("/datasets/{code}/infer-meta")
def infer_dataset_field_meta(code: str) -> dict[str, Any]:
    """根据样例数据与字典自动推导并保存数据集字段语义元数据。"""
    try:
        res = execute_dataset_by_code(code, runtime_params={}, limit=50, use_cache=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    fields = res.get("fields") or []
    rows = res.get("rows") or []
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT id, field_meta_json FROM datasets WHERE code = ?", (code,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="数据集不存在")
        old_fm = json.loads(row["field_meta_json"] or "{}")
        merged = infer_field_meta(fields, rows, existing_meta=old_fm)
        conn.execute(
            "UPDATE datasets SET fields_json = ?, field_meta_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(fields, ensure_ascii=False), json.dumps(merged, ensure_ascii=False), ts, row["id"]),
        )
    return {"ok": True, "code": code, "fields": fields, "field_meta": merged}


@router.post("/datasets/build-join-sql")
def build_join_sql_endpoint(payload: ErJoinBuildPayload) -> dict[str, Any]:
    try:
        return {"ok": True, "sql": build_er_join_sql(payload.model_dump())}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/models/schema-drift")
def get_schema_drift_endpoint(dataset_code: str = Query("", description="可选，仅检查指定数据集")) -> dict[str, Any]:
    return inspect_schema_drift(dataset_code.strip() or None)


@router.post("/models/schema-sync")
def apply_schema_sync_endpoint(payload: SchemaSyncPayload) -> dict[str, Any]:
    try:
        return apply_schema_sync(
            payload.target_type,
            payload.target_id,
            payload.dataset_code,
            renames=payload.renames,
            append_fields=payload.append_fields,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/datasets/{code}/usage")
def get_dataset_usage_endpoint(code: str) -> dict[str, Any]:
    return find_dataset_usage(code)


@router.post("/templates/{target_type}/{target_id}/rebind-dataset")
def rebind_template_dataset_endpoint(target_type: str, target_id: int, payload: RebindDatasetPayload) -> dict[str, Any]:
    try:
        return rebind_template_dataset(target_type, target_id, payload.from_code.strip(), payload.to_code.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/datasets/{dataset_id}")
def delete_dataset(dataset_id: int, check_refs: int = Query(0, description="设为1时若存在模板引用则返回409与影响清单")) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT id, code, name FROM datasets WHERE id = ?", (dataset_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="数据集不存在")
        if check_refs:
            usage = find_dataset_usage(row["code"])
            total_refs = sum(len(usage.get(k) or []) for k in ("reports", "dashboards", "documents"))
            if total_refs > 0:
                raise HTTPException(
                    status_code=409,
                    detail={"message": f"数据集 '{row['name']}' 正被 {total_refs} 个模板引用", "usage": usage},
                )
        conn.execute("DELETE FROM datasets WHERE id = ?", (dataset_id,))
    query_cache.invalidate_prefix()
    return {"ok": True}


@router.post("/datasets/preview")
def preview_dataset(payload: DatasetPreviewPayload) -> dict[str, Any]:
    source_row = None
    if payload.datasource_id:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT * FROM datasources WHERE id = ?", (payload.datasource_id,)).fetchone()
            if row:
                source_row = dict(row)
    fake_record = {
        "code": "preview", "type": payload.type, "query_text": payload.query_text,
        "params_json": json.dumps(payload.params_def, ensure_ascii=False),
        "config_json": json.dumps(payload.config, ensure_ascii=False),
        "field_meta_json": json.dumps(getattr(payload, "field_meta", None) or {}, ensure_ascii=False),
    }
    try:
        return execute_dataset_by_record(
            fake_record, source_row, runtime_params=payload.runtime_params,
            limit=max(1, min(payload.limit, 1000)), use_cache=False,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/datasets/code/{code}/query")
def query_dataset_by_code(code: str, payload: DatasetQueryPayload) -> dict[str, Any]:
    try:
        return execute_dataset_by_code(code, runtime_params=payload.params, limit=payload.limit)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/datasets/upload")
def upload_dataset_file(payload: DatasetUploadPayload) -> dict[str, Any]:
    try:
        raw = base64.b64decode(payload.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="文件内容 Base64 解码失败") from exc
    if len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="单次上传文件不得超过 20MB")
    try:
        return import_uploaded_file_as_dataset(payload.filename, raw, payload.name, payload.code)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ======================== 数据字典 API ========================


@router.get("/dictionaries")
def list_dictionaries() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM dictionaries ORDER BY id DESC").fetchall()
    return [_serialize_dictionary(r) for r in rows]


@router.post("/dictionaries")
def create_dictionary(payload: DictionaryPayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO dictionaries (
                    name, code, type, datasource_id, items_json, sql_text, description, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.name, payload.code, payload.type, payload.datasource_id,
                    json.dumps(payload.items, ensure_ascii=False), payload.sql_text, payload.description, ts, ts,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"字典编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM dictionaries WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_dictionary(row)


@router.put("/dictionaries/{dict_id}")
def update_dictionary(dict_id: int, payload: DictionaryPayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                """
                UPDATE dictionaries
                SET name = ?, code = ?, type = ?, datasource_id = ?, items_json = ?,
                    sql_text = ?, description = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    payload.name, payload.code, payload.type, payload.datasource_id,
                    json.dumps(payload.items, ensure_ascii=False), payload.sql_text, payload.description, ts, dict_id,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"字典编码 '{payload.code}' 已存在") from exc
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="数据字典不存在")
        row = conn.execute("SELECT * FROM dictionaries WHERE id = ?", (dict_id,)).fetchone()
    return _serialize_dictionary(row)


@router.delete("/dictionaries/{dict_id}")
def delete_dictionary(dict_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM dictionaries WHERE id = ?", (dict_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="数据字典不存在")
    return {"ok": True}


@router.get("/dictionaries/{code}/items")
def get_dictionary_items(code: str) -> dict[str, Any]:
    return resolve_dictionary(code)


# ======================== 报表 API ========================


@router.get("/reports")
def list_reports(scene_code: str = "") -> list[dict[str, Any]]:
    where_sql, params = _saas_where_clause(exclude_deleted=True)
    if scene_code.strip():
        where_sql = f"{where_sql} AND scene_code = ?" if where_sql else " WHERE scene_code = ?"
        params = list(params) + [scene_code.strip()]
    with get_meta_conn() as conn:
        rows = conn.execute(
            f"SELECT id, name, code, category, scene_code, description, is_favorite, created_at, updated_at FROM reports{where_sql} ORDER BY is_favorite DESC, updated_at DESC, id DESC",
            params,
        ).fetchall()
    return [_serialize_report(r, include_config=False) for r in rows]


@router.get("/reports/code/{code}")
def get_report_by_code(code: str) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE code = ? AND deleted_at = ''", (code,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail=f"报表 '{code}' 不存在")
    _assert_saas_ownership(row)
    return _serialize_report(row, include_config=True)


@router.get("/reports/{report_id}")
def get_report(report_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="报表不存在")
    _assert_saas_ownership(row)
    return _serialize_report(row, include_config=True)


@router.post("/reports")
def create_report(payload: ReportPayload) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    default_cfg = payload.config or {
        "datasetCodes": [], "params": [],
        "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 10, "showPageBreak": True, "fixedRowsPerPage": 0, "watermarkText": "", "bgImageUrl": "", "bgOpacity": 0.18},
        "sheets": [{"name": "Sheet1", "rows": 20, "cols": 10, "colWidths": {}, "rowHeights": {}, "freeze": {"row": 0, "col": 0}, "merges": [], "conditionalFormats": [], "charts": [], "cells": {}}],
    }
    cfg_str = json.dumps(default_cfg, ensure_ascii=False)
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO reports (name, code, category, scene_code, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (payload.name, payload.code, payload.category, (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code(), payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
            )
            _record_version(conn, "report", cur.lastrowid, payload.name, cfg_str, "初始版本")
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"报表编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_report(row, include_config=True)


@router.post("/reports/import")
def import_report_template(payload: TemplateImportPayload) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    suffix = secrets.token_hex(2)
    code = payload.code.strip() or f"rpt_imp_{suffix}"
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    with get_meta_conn() as conn:
        if conn.execute("SELECT id FROM reports WHERE code = ?", (code,)).fetchone():
            code = f"{code}_{suffix}"
        cur = conn.execute(
            "INSERT INTO reports (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (payload.name, code, payload.category, payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
        )
        _record_version(conn, "report", cur.lastrowid, payload.name, cfg_str, "JSON 导入")
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_report(row, include_config=True)


class ExcelTemplateInspectPayload(BaseModel):
    filename: str = Field("template.xlsx", min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)


class ExcelTemplateImportPayload(BaseModel):
    filename: str = Field("template.xlsx", min_length=1, max_length=200)
    content_base64: str = Field(..., min_length=1)
    sheet_name: str = ""
    sheet_names: list[str] = Field(default_factory=list)
    create_new: bool = False
    report_name: str = ""


_MAX_OFFICE_UPLOAD_BYTES = 25 * 1024 * 1024


def _decode_b64_limited(b64_text: str, max_bytes: int = _MAX_OFFICE_UPLOAD_BYTES) -> bytes:
    """在 base64 解码前先限制密文长度，防止超大载荷触发内存放大 DoS。"""
    s = (b64_text or "").strip()
    max_b64_len = (max_bytes * 4) // 3 + 64
    if len(s) > max_b64_len:
        raise ValueError(f"上传文件超出最大允许大小 ({max_bytes // (1024 * 1024)} MB)")
    raw = base64.b64decode(s)
    if len(raw) > max_bytes:
        raise ValueError(f"上传文件超出最大允许大小 ({max_bytes // (1024 * 1024)} MB)")
    return raw


@router.post("/reports/excel-template/inspect")
def inspect_report_excel_template(payload: ExcelTemplateInspectPayload) -> dict[str, Any]:
    """预检 .xls / .xlsx 文件，列出所有工作表名、行列规模、合并数及前 5 行缩略预览供选表导入。"""
    from backend.services.excel_parser import inspect_excel_sheets

    try:
        raw = _decode_b64_limited(payload.content_base64)
        return inspect_excel_sheets(raw, filename=payload.filename)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Excel 模板解析失败: {exc}") from exc


@router.post("/reports/excel-template/import")
def import_report_excel_template(payload: ExcelTemplateImportPayload) -> dict[str, Any]:
    """将 .xls / .xlsx 中指定的单个或多个工作表高保真转为报表编辑器 Sheet 模板（可选直接新建报表落库）。"""
    from backend.services.excel_parser import parse_excel_sheet_to_report_template

    try:
        raw = _decode_b64_limited(payload.content_base64)
        targets = [s for s in (payload.sheet_names or []) if s] or ([payload.sheet_name] if payload.sheet_name else [None])
        parsed_list = [
            parse_excel_sheet_to_report_template(raw, filename=payload.filename, sheet_name=sn)
            for sn in targets
        ]
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Excel 工作表导入失败: {exc}") from exc

    first = parsed_list[0]
    all_sheets = [p["sheet"] for p in parsed_list]
    if payload.create_new:
        ts = now_iso()
        suffix = secrets.token_hex(2)
        base_stem = Path(payload.filename).stem
        rname = payload.report_name.strip() or (f"{base_stem} ({len(all_sheets)}表)" if len(all_sheets) > 1 else f"{base_stem} · {first['sheetName']}")
        code = f"rpt_xl_{suffix}"
        cfg = {
            "datasetCodes": [],
            "params": [],
            "printConfig": first["printConfig"],
            "sheets": all_sheets,
        }
        cfg_str = json.dumps(cfg, ensure_ascii=False)
        with get_meta_conn() as conn:
            cur = conn.execute(
                "INSERT INTO reports (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (rname, code, "excel_import", f"从 {payload.filename} 导入 {len(all_sheets)} 个工作表", cfg_str, ts, ts),
            )
            _record_version(conn, "report", cur.lastrowid, rname, cfg_str, f"Excel导入({','.join(p['sheetName'] for p in parsed_list)})")
            row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"report": _serialize_report(row, include_config=True), "sheets": all_sheets, **first}

    return {"sheets": all_sheets, **first}


@router.put("/reports/{report_id}")
def update_report(report_id: int, payload: ReportPayload) -> dict[str, Any]:
    ts = now_iso()
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="报表不存在")
        _assert_saas_ownership(old)
        try:
            cur = conn.execute(
                "UPDATE reports SET name = ?, code = ?, category = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (payload.name, payload.code, payload.category, payload.description, cfg_str, ts, report_id),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"报表编码 '{payload.code}' 已存在") from exc
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="报表不存在")
        _record_version(conn, "report", report_id, payload.name, cfg_str, payload.version_note or "保存修改")
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (report_id,)).fetchone()
    return _serialize_report(row, include_config=True)


@router.post("/reports/{report_id}/clone")
def clone_report(report_id: int) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (report_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="报表不存在")
        _assert_saas_ownership(row)
        new_code = f"{row['code']}_copy_{secrets.token_hex(2)}"
        cur = conn.execute(
            "INSERT INTO reports (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (f"{row['name']} (副本)", new_code, row["category"], row["description"], row["config_json"], cur_tid, cur_owner, ts, ts),
        )
        new_row = conn.execute("SELECT * FROM reports WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_report(new_row, include_config=True)


@router.delete("/reports/{report_id}")
def delete_report(report_id: int) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="报表不存在")
        _assert_saas_ownership(old)
        conn.execute("UPDATE reports SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (ts, ts, report_id))
    return {"ok": True, "recycled": True}


def _resolve_effective_config(payload_config: dict[str, Any] | None, stored_json: str) -> dict[str, Any]:
    """解析渲染/导出有效配置：prod 模式下仅允许 admin/designer 传入自定义 payload.config，匿名与 viewer 强制使用落盘配置。"""
    if payload_config is not None:
        if get_runtime_mode() != "prod" or str(get_current_user_ctx().get("role") or "") in ("admin", "designer"):
            return payload_config
    return json.loads(stored_json or "{}")


@router.post("/reports/{report_id}/render")
def render_report_endpoint(report_id: int, payload: ReportRenderPayload) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="报表不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    rendered = render_report(cfg, runtime_params=payload.params)
    rendered["report"] = {"id": row["id"], "name": row["name"], "code": row["code"]}
    return rendered


def _guard_share_export(x_share_token: str | None) -> None:
    """当导出请求携带外链分享令牌 X-Share-Token 时，后端强制校验有效期与 allow_export 权限。"""
    tok = str(x_share_token or "").strip()
    if not tok:
        return
    with get_meta_conn() as conn:
        row = conn.execute("SELECT expires_at, allow_export FROM share_links WHERE token = ?", (tok,)).fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="分享链接已失效或已吊销，禁止导出")
    if row["expires_at"] and row["expires_at"] < now_iso():
        raise HTTPException(status_code=403, detail="分享链接已过期，禁止导出")
    if not bool(row["allow_export"]):
        raise HTTPException(status_code=403, detail="该分享链接已禁止导出下载")


@router.post("/reports/{report_id}/export")
def export_report_endpoint(
    report_id: int,
    payload: ReportExportPayload,
    x_share_token: str | None = Header(default=None),
) -> Response:
    _guard_share_export(x_share_token)
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="报表不存在")
    _assert_saas_ownership(row)

    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    rendered = render_report(cfg, runtime_params=payload.params)
    safe_base = quote(f"{row['name']}")

    if payload.format in ("xlsx", "xlsx_fast"):
        content = export_report_to_xlsx(
            rendered,
            mode="fast" if payload.format == "xlsx_fast" else "styled",
            max_rows_per_sheet=payload.max_rows_per_sheet,
            keep_formulas=payload.keep_formulas,
        )
        return Response(content=content, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.xlsx"})
    if payload.format == "csv":
        return Response(content=export_report_to_csv(rendered, sheet_index=payload.sheet_index), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.csv"})
    if payload.format == "html":
        return Response(content=export_report_to_html(rendered, title=row["name"]), media_type="text/html; charset=utf-8", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.html"})
    if payload.format == "pdf":
        return Response(content=export_report_to_pdf(rendered, title=row["name"]), media_type="application/pdf", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.pdf"})
    if payload.format == "docx":
        return Response(content=export_report_to_docx(rendered, title=row["name"]), media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.docx"})
    if payload.format == "ofd":
        from backend.services.ofd_export import export_report_to_ofd

        return Response(content=export_report_to_ofd(rendered, title=row["name"], chart_images=payload.chart_images, seal_box=payload.seal_box), media_type="application/ofd", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.ofd"})
    return Response(content=export_report_to_json(rendered), media_type="application/json; charset=utf-8", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.json"})


# ======================== 大屏 API ========================


@router.get("/dashboards")
def list_dashboards(scene_code: str = "") -> list[dict[str, Any]]:
    where_sql, params = _saas_where_clause(exclude_deleted=True)
    if scene_code.strip():
        where_sql = f"{where_sql} AND scene_code = ?" if where_sql else " WHERE scene_code = ?"
        params = list(params) + [scene_code.strip()]
    with get_meta_conn() as conn:
        rows = conn.execute(
            f"SELECT id, name, code, category, scene_code, description, is_favorite, created_at, updated_at FROM dashboards{where_sql} ORDER BY is_favorite DESC, updated_at DESC, id DESC",
            params,
        ).fetchall()
    return [_serialize_dashboard(r, include_config=False) for r in rows]


@router.get("/dashboards/{dash_id}")
def get_dashboard(dash_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM dashboards WHERE id = ? AND deleted_at = ''", (dash_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="大屏不存在")
    _assert_saas_ownership(row)
    return _serialize_dashboard(row, include_config=True)


@router.post("/dashboards")
def create_dashboard(payload: DashboardPayload) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    default_cfg = payload.config or {"canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 0, "carouselSec": 0}, "pages": [{"name": "主屏", "widgets": []}], "widgets": []}
    cfg_str = json.dumps(default_cfg, ensure_ascii=False)
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (payload.name, payload.code, payload.category, (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code(), payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
            )
            _record_version(conn, "dashboard", cur.lastrowid, payload.name, cfg_str, "初始版本")
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"大屏编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_dashboard(row, include_config=True)


@router.post("/dashboards/import")
def import_dashboard_template(payload: TemplateImportPayload) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    suffix = secrets.token_hex(2)
    code = payload.code.strip() or f"bi_imp_{suffix}"
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    with get_meta_conn() as conn:
        if conn.execute("SELECT id FROM dashboards WHERE code = ?", (code,)).fetchone():
            code = f"{code}_{suffix}"
        cur = conn.execute(
            "INSERT INTO dashboards (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (payload.name, code, payload.category, payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
        )
        _record_version(conn, "dashboard", cur.lastrowid, payload.name, cfg_str, "JSON 导入")
        row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_dashboard(row, include_config=True)


@router.put("/dashboards/{dash_id}")
def update_dashboard(dash_id: int, payload: DashboardPayload) -> dict[str, Any]:
    ts = now_iso()
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM dashboards WHERE id = ? AND deleted_at = ''", (dash_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="大屏不存在")
        _assert_saas_ownership(old)
        try:
            cur = conn.execute(
                "UPDATE dashboards SET name = ?, code = ?, category = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (payload.name, payload.code, payload.category, payload.description, cfg_str, ts, dash_id),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"大屏编码 '{payload.code}' 已存在") from exc
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="大屏不存在")
        _record_version(conn, "dashboard", dash_id, payload.name, cfg_str, payload.version_note or "保存修改")
        row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (dash_id,)).fetchone()
    return _serialize_dashboard(row, include_config=True)


@router.post("/dashboards/{dash_id}/clone")
def clone_dashboard(dash_id: int) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (dash_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="大屏不存在")
        _assert_saas_ownership(row)
        new_code = f"{row['code']}_copy_{secrets.token_hex(2)}"
        cur = conn.execute(
            "INSERT INTO dashboards (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (f"{row['name']} (副本)", new_code, row["category"], row["description"], row["config_json"], cur_tid, cur_owner, ts, ts),
        )
        new_row = conn.execute("SELECT * FROM dashboards WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_dashboard(new_row, include_config=True)


@router.delete("/dashboards/{dash_id}")
def delete_dashboard(dash_id: int) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM dashboards WHERE id = ? AND deleted_at = ''", (dash_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="大屏不存在")
        _assert_saas_ownership(old)
        conn.execute("UPDATE dashboards SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (ts, ts, dash_id))
    return {"ok": True, "soft_deleted": True}


@router.post("/dashboards/{dash_id}/data")
def fetch_dashboard_data(dash_id: int, payload: DashboardDataPayload) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM dashboards WHERE id = ? AND deleted_at = ''", (dash_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="大屏不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"])
    pages = cfg.get("pages") or []
    if payload.page_index is not None and isinstance(pages, list) and 0 <= payload.page_index < len(pages):
        all_widgets = list(pages[payload.page_index].get("widgets") or [])
    else:
        # 全量扫描单页 widgets 与多页 pages[*].widgets
        all_widgets = list(cfg.get("widgets") or [])
        for pg in pages:
            all_widgets.extend(pg.get("widgets") or [])

    codes_set: set[str] = {
        str((w.get("dataConfig") or {}).get("datasetCode", "")).strip()
        for w in all_widgets
        if (w.get("dataConfig") or {}).get("datasetCode")
    }
    if payload.only_datasets:
        only = {str(x).strip() for x in payload.only_datasets if str(x).strip()}
        codes_set = codes_set & only
    codes = sorted(codes_set)
    datasets_map, errors = execute_datasets_parallel(codes, runtime_params=payload.params, limit=1000)
    truncated = {c: bool((datasets_map.get(c) or {}).get("truncated")) for c in codes}

    # 汇总大屏所引用数据集的全部参数定义（去重，供大屏顶部全局查询栏渲染）
    merged_params: list[dict[str, Any]] = []
    seen_p: set[str] = set()
    for p in (cfg.get("params") or []):
        pname = str((p or {}).get("name") or "").strip()
        if pname and pname not in seen_p:
            seen_p.add(pname)
            merged_params.append(p)
    if codes:
        with get_meta_conn() as conn:
            ph = ",".join("?" for _ in codes)
            ds_rows = conn.execute(f"SELECT code, params_json FROM datasets WHERE code IN ({ph})", codes).fetchall()
        for dr in ds_rows:
            for p in json.loads(dr["params_json"] or "[]"):
                pname = str((p or {}).get("name") or "").strip()
                if pname and pname not in seen_p:
                    seen_p.add(pname)
                    merged_params.append(p)

    return {
        "datasets": datasets_map,
        "errors": errors,
        "truncated": truncated,
        "params": merged_params,
        "cache": query_cache.stats(),
    }


# ======================== 文档模板设计器与 Word/WPS 母版注入 API ========================


@router.get("/documents")
def list_documents(scene_code: str = "") -> list[dict[str, Any]]:
    from backend.db import get_meta_db_url

    where_sql, params = _saas_where_clause(exclude_deleted=True)
    if scene_code.strip():
        where_sql = f"{where_sql} AND scene_code = ?" if where_sql else " WHERE scene_code = ?"
        params = list(params) + [scene_code.strip()]
    is_sqlite = not bool(get_meta_db_url())
    with get_meta_conn() as conn:
        if is_sqlite:
            rows = conn.execute(
                f"SELECT id, name, code, category, scene_code, description, is_favorite, created_at, updated_at, "
                f"json_extract(config_json, '$.mode') AS doc_mode, json_extract(config_json, '$.templateName') AS doc_tpl_name "
                f"FROM documents{where_sql} ORDER BY is_favorite DESC, updated_at DESC, id DESC",
                params,
            ).fetchall()
        else:
            rows = conn.execute(
                f"SELECT id, name, code, category, scene_code, description, is_favorite, created_at, updated_at, config_json "
                f"FROM documents{where_sql} ORDER BY is_favorite DESC, updated_at DESC, id DESC",
                params,
            ).fetchall()
    return [_serialize_document(r, include_config=False) for r in rows]


@router.get("/documents/sample-template.docx")
def download_sample_docx_template() -> Response:
    """下载内置带正式封面、自动目录(TOC)、页眉页脚与数据/图表占位符的标准 Word/WPS 母版。"""
    content = build_sample_standard_docx()
    safe_name = quote("Report_标准封面目录示范母版.docx")
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}"},
    )


@router.get("/documents/{doc_id}")
def get_document(doc_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    return _serialize_document(row, include_config=True)


@router.post("/documents")
def create_document(payload: DocumentPayload) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    default_cfg = payload.config or {
        "mode": "blocks",
        "templateFile": "",
        "templateName": "",
        "templatePlaceholders": [],
        "templateBindings": {},
        "page": {
            "paper": "A4", "orientation": "portrait", "marginMm": 18,
            "headerText": payload.name, "footerText": "第 &P 页 / 共 &N 页 · #{_today}", "watermarkText": "",
        },
        "blocks": [
            {"id": "b_title", "type": "heading", "level": 1, "align": "center", "text": payload.name},
            {"id": "b_intro", "type": "paragraph", "align": "left", "text": ""},
        ],
    }
    cfg_str = json.dumps(default_cfg, ensure_ascii=False)
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO documents (name, code, category, scene_code, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (payload.name, payload.code, payload.category, (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code(), payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
            )
            _record_version(conn, "document", cur.lastrowid, payload.name, cfg_str, "初始版本")
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"文档编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_document(row, include_config=True)


@router.post("/documents/import")
def import_document_template(payload: TemplateImportPayload) -> dict[str, Any]:
    ts = now_iso()
    suffix = secrets.token_hex(2)
    code = payload.code.strip() or f"doc_imp_{suffix}"
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    cur_tid, cur_owner = _current_tenant_owner()
    with get_meta_conn() as conn:
        if conn.execute("SELECT id FROM documents WHERE code = ?", (code,)).fetchone():
            code = f"{code}_{suffix}"
        cur = conn.execute(
            "INSERT INTO documents (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (payload.name, code, payload.category, payload.description, cfg_str, cur_tid, cur_owner, ts, ts),
        )
        _record_version(conn, "document", cur.lastrowid, payload.name, cfg_str, "JSON 导入")
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_document(row, include_config=True)


@router.put("/documents/{doc_id}")
def update_document(doc_id: int, payload: DocumentPayload) -> dict[str, Any]:
    ts = now_iso()
    cfg_str = json.dumps(payload.config, ensure_ascii=False)
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _assert_saas_ownership(old)
        try:
            cur = conn.execute(
                "UPDATE documents SET name = ?, code = ?, category = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (payload.name, payload.code, payload.category, payload.description, cfg_str, ts, doc_id),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"文档编码 '{payload.code}' 已存在") from exc
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _record_version(conn, "document", doc_id, payload.name, cfg_str, payload.version_note or "保存修改")
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _serialize_document(row, include_config=True)


@router.post("/documents/{doc_id}/clone")
def clone_document(doc_id: int) -> dict[str, Any]:
    ts = now_iso()
    cur_tid, cur_owner = _current_tenant_owner()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _assert_saas_ownership(row)
        new_code = f"{row['code']}_copy_{secrets.token_hex(2)}"
        cur = conn.execute(
            "INSERT INTO documents (name, code, category, description, config_json, tenant_id, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (f"{row['name']} (副本)", new_code, row["category"], row["description"], row["config_json"], cur_tid, cur_owner, ts, ts),
        )
        new_row = conn.execute("SELECT * FROM documents WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_document(new_row, include_config=True)


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: int) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
        if not old:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _assert_saas_ownership(old)
        conn.execute("UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (ts, ts, doc_id))
    return {"ok": True, "soft_deleted": True}


@router.post("/documents/resolve-clip-images")
def resolve_local_clip_images(payload: dict[str, Any]) -> dict[str, Any]:
    """安全解析 Word / WPS 剪贴板 HTML 中指向系统临时目录的 file:/// 本地图片并转为持久 Base64 DataURL。"""
    import mimetypes
    import os
    import tempfile
    from urllib.parse import unquote, urlparse

    paths = payload.get("paths") or []
    if not isinstance(paths, list):
        return {"images": {}, "resolved": 0, "failed": []}

    allowed_roots: list[Path] = []
    candidates = [
        tempfile.gettempdir(),
        os.environ.get("TEMP", ""),
        os.environ.get("TMP", ""),
        str(Path(os.environ.get("LOCALAPPDATA", "")) / "Temp") if os.environ.get("LOCALAPPDATA") else "",
        str(Path(os.environ.get("LOCALAPPDATA", "")) / "Kingsoft") if os.environ.get("LOCALAPPDATA") else "",
        str(Path(os.environ.get("APPDATA", "")) / "Kingsoft") if os.environ.get("APPDATA") else "",
        str(Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Windows" / "INetCache") if os.environ.get("LOCALAPPDATA") else "",
    ]
    for c in candidates:
        if c:
            try:
                p = Path(c).resolve()
                if p.exists() and p not in allowed_roots:
                    allowed_roots.append(p)
            except Exception:
                pass

    allowed_exts = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".emf", ".wmf"}
    images: dict[str, str] = {}
    failed: list[str] = []

    for raw in paths[:30]:
        s = str(raw or "").strip()
        if not s:
            continue
        try:
            if s.lower().startswith("file://"):
                u = urlparse(s)
                local_str = unquote(u.path or "")
                # Windows file:///C:/... 会带前导斜杠 /C:/...
                if len(local_str) >= 3 and local_str[0] == "/" and local_str[2] == ":":
                    local_str = local_str[1:]
                elif u.netloc and len(u.netloc) == 2 and u.netloc[1] == ":":
                    local_str = f"{u.netloc}{local_str}"
            else:
                local_str = unquote(s)
            fp = Path(local_str).resolve()
            if fp.suffix.lower() not in allowed_exts or not fp.is_file():
                failed.append(s)
                continue
            if not any(fp.is_relative_to(root) for root in allowed_roots):
                failed.append(s)
                continue
            if fp.stat().st_size > 15 * 1024 * 1024:
                failed.append(s)
                continue
            raw_bytes = fp.read_bytes()
            ext = fp.suffix.lower()
            mime = mimetypes.types_map.get(ext, "image/png")
            if ext in (".bmp", ".emf", ".wmf"):
                try:
                    from PIL import Image
                    import io as _io
                    with Image.open(_io.BytesIO(raw_bytes)) as im:
                        buf = _io.BytesIO()
                        im.convert("RGBA").save(buf, format="PNG")
                        raw_bytes = buf.getvalue()
                        mime = "image/png"
                except Exception:
                    if ext in (".emf", ".wmf"):
                        failed.append(s)
                        continue
            images[s] = f"data:{mime};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
        except Exception:
            failed.append(s)

    return {"images": images, "resolved": len(images), "failed": failed}


@router.post("/documents/{doc_id}/upload-template")
def upload_document_word_template(doc_id: int, payload: DocumentTemplateUploadPayload) -> dict[str, Any]:
    """上传本地 Word (.docx) / WPS (.wps OOXML) 标准文档母版，自动扫描封面/目录与全部占位符。"""
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _assert_saas_ownership(row)
        try:
            raw_bytes = _decode_b64_limited(payload.content_base64)
            meta = inspect_docx_template(raw_bytes, filename=payload.filename)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        ext = Path(payload.filename).suffix.lower()
        if ext not in (".docx", ".wps"):
            ext = ".docx"
        stored_name = f"doc_{doc_id}_{secrets.token_hex(4)}{ext}"
        tpl_dir = get_doc_templates_dir()
        (tpl_dir / stored_name).write_bytes(raw_bytes)

        cfg = json.loads(row["config_json"] or "{}")
        old_tpl_file = str(cfg.get("templateFile") or "").strip()
        cfg["mode"] = "template"
        cfg["templateFile"] = stored_name
        cfg["templateName"] = payload.filename
        cfg["templatePlaceholders"] = meta["placeholders"]
        cfg["templateMeta"] = meta
        existing_bindings = cfg.get("templateBindings") or {}
        for ph in meta["placeholders"]:
            k = ph["key"]
            if k not in existing_bindings:
                existing_bindings[k] = {"kind": ph["kind"]}
        cfg["templateBindings"] = existing_bindings
        cfg["blocks"] = docx_meta_to_blocks(meta, existing_bindings)
        if isinstance(meta.get("pageInfo"), dict) and meta["pageInfo"]:
            cfg["page"] = {**(cfg.get("page") or {}), **meta["pageInfo"]}

        ts = now_iso()
        cfg_str = json.dumps(cfg, ensure_ascii=False)
        conn.execute("UPDATE documents SET config_json = ?, updated_at = ? WHERE id = ?", (cfg_str, ts, doc_id))
        _record_version(conn, "document", doc_id, row["name"], cfg_str, f"加载模板 {payload.filename}")
        updated = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        # 回收被替换且不再被其他文档引用的旧母版孤立文件
        if old_tpl_file and old_tpl_file != stored_name and "/" not in old_tpl_file and "\\" not in old_tpl_file:
            old_p = (tpl_dir / old_tpl_file).resolve()
            if tpl_dir.resolve() in old_p.parents and old_p.exists():
                try:
                    other_ref = conn.execute(
                        "SELECT id FROM documents WHERE id != ? AND config_json LIKE ? LIMIT 1",
                        (doc_id, f"%{old_tpl_file}%"),
                    ).fetchone()
                    if not other_ref:
                        old_p.unlink(missing_ok=True)
                except Exception:
                    pass
    return {"document": _serialize_document(updated, include_config=True), "templateMeta": meta}


@router.post("/documents/{doc_id}/load-sample-template")
def load_sample_word_template(doc_id: int) -> dict[str, Any]:
    """一键将内置标准封面+自动目录+占位符 Word/WPS 母版加载到当前文档并自动绑定默认业务数据与图表。"""
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="文档模板不存在")
        _assert_saas_ownership(row)
        raw_bytes = build_sample_standard_docx()
        fname = "Report_标准封面目录示范母版.docx"
        meta = inspect_docx_template(raw_bytes, filename=fname)
        stored_name = f"doc_{doc_id}_sample_{secrets.token_hex(3)}.docx"
        (get_doc_templates_dir() / stored_name).write_bytes(raw_bytes)

        cfg = json.loads(row["config_json"] or "{}")
        cfg["mode"] = "template"
        cfg["templateFile"] = stored_name
        cfg["templateName"] = fname
        cfg["templatePlaceholders"] = meta["placeholders"]
        cfg["templateMeta"] = meta
        cfg["templateBindings"] = get_sample_template_default_bindings()
        cfg["blocks"] = docx_meta_to_blocks(meta, cfg["templateBindings"])

        ts = now_iso()
        cfg_str = json.dumps(cfg, ensure_ascii=False)
        conn.execute("UPDATE documents SET config_json = ?, updated_at = ? WHERE id = ?", (cfg_str, ts, doc_id))
        _record_version(conn, "document", doc_id, row["name"], cfg_str, "加载内置封面目录示范模板")
        updated = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return {"document": _serialize_document(updated, include_config=True), "templateMeta": meta}


@router.post("/documents/{doc_id}/render")
def render_document_endpoint(doc_id: int, payload: DocumentRenderPayload) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"])
    rendered = render_document(cfg, runtime_params=payload.params)
    rendered["document"] = {"id": row["id"], "name": row["name"], "code": row["code"]}
    return rendered


@router.post("/documents/{doc_id}/export")
def export_document_endpoint(
    doc_id: int,
    payload: DocumentExportPayload,
    x_share_token: str | None = Header(default=None),
) -> Response:
    _guard_share_export(x_share_token)
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"])
    rendered = render_document(cfg, runtime_params=payload.params)
    safe_base = quote(f"{row['name']}")
    fmt = payload.format.lower()
    if fmt == "docx":
        return Response(
            content=export_document_to_docx(cfg, rendered, title=row["name"], chart_images=payload.chart_images),
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.docx"},
        )
    if fmt == "wps":
        return Response(
            content=export_document_to_wps(cfg, rendered, title=row["name"], chart_images=payload.chart_images),
            media_type="application/vnd.ms-works",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.wps"},
        )
    if fmt == "doc":
        return Response(
            content=export_document_to_doc(rendered, title=row["name"]),
            media_type="application/msword",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.doc"},
        )
    if fmt == "pdf":
        return Response(
            content=export_document_to_pdf(rendered, title=row["name"], chart_images=payload.chart_images),
            media_type="application/pdf",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.pdf"},
        )
    if fmt == "ofd":
        from backend.services.ofd_export import export_document_to_ofd

        return Response(
            content=export_document_to_ofd(cfg, rendered, title=row["name"], chart_images=payload.chart_images, seal_box=payload.seal_box),
            media_type="application/ofd",
            headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.ofd"},
        )
    return Response(
        content=export_document_to_html(rendered, title=row["name"], chart_images=payload.chart_images),
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_base}.html"},
    )


@router.post("/documents/{doc_id}/mail-merge")
def mail_merge_document_endpoint(doc_id: int, payload: DocumentMailMergePayload) -> Response:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"])
    try:
        ds_res = execute_dataset_by_code(payload.dataset_code, limit=min(200, max(1, payload.limit)))
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    data_rows = ds_res.get("rows") or []
    if not data_rows:
        raise HTTPException(status_code=400, detail="数据集暂无可用于邮件合并的记录")

    fmt = payload.fmt.lower()
    ext = "pdf" if fmt == "pdf" else "docx"
    name_field = payload.filename_field.strip()
    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for idx, rec in enumerate(data_rows, start=1):
            row_params = {str(k): ("" if v is None else v) for k, v in rec.items()}
            rendered = render_document(cfg, runtime_params=row_params)
            doc_title = f"{row['name']}_{idx}"
            if fmt == "pdf":
                file_bytes = export_document_to_pdf(rendered, title=doc_title)
            else:
                file_bytes = export_document_to_docx(cfg, rendered, title=doc_title)
            raw_stem = str(rec.get(name_field, "") if name_field else "") or f"{row['code'] or 'doc'}_{idx}"
            safe_stem = re.sub(r'[\\/:*?"<>|\r\n]+', "_", raw_stem).strip("._") or f"doc_{idx}"
            fname = f"{safe_stem}.{ext}"
            if fname in used_names:
                fname = f"{safe_stem}_{idx}.{ext}"
            used_names.add(fname)
            zf.writestr(fname, file_bytes)

    safe_zip = quote(f"{row['name']}_mail_merge.zip")
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_zip}"},
    )


# ======================== 只读安全分享链接 API（支持访问密码与水印） ========================


@router.get("/shares")
def list_share_links() -> list[dict[str, Any]]:
    """列出最近 100 条外链分享记录，供运维台账审阅与吊销。"""
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM share_links ORDER BY id DESC LIMIT 100").fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        keys = r.keys()
        out.append({
            "id": r["id"],
            "token": r["token"],
            "target_type": r["target_type"],
            "target_id": r["target_id"],
            "title": r["title"],
            "expires_at": r["expires_at"],
            "has_password": bool(r["password_hash"]),
            "has_passcode": bool(r["passcode"]) if "passcode" in keys else False,
            "allow_export": bool(r["allow_export"]) if "allow_export" in keys else True,
            "max_views": int(r["max_views"] or 0) if "max_views" in keys else 0,
            "view_count": int(r["view_count"] or 0) if "view_count" in keys else 0,
            "watermark_text": r["watermark_text"],
            "url_path": f"/?share={r['token']}",
            "created_at": r["created_at"],
        })
    return out


@router.delete("/shares/{token}")
def revoke_share_link(token: str) -> dict[str, Any]:
    """立即吊销指定外链分享令牌。"""
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM share_links WHERE token = ?", (token,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="分享链接不存在")
    return {"ok": True, "revoked": token}


@router.post("/shares")
def create_share_link(payload: ShareCreatePayload) -> dict[str, Any]:
    table = {"report": "reports", "dashboard": "dashboards", "document": "documents"}.get(payload.target_type, "reports")
    with get_meta_conn() as conn:
        target = conn.execute(f"SELECT id, name FROM {table} WHERE id = ?", (payload.target_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="分享目标不存在")
        token = secrets.token_urlsafe(18)
        ts = now_iso()
        exp = (datetime.now(timezone.utc).astimezone() + timedelta(hours=payload.expire_hours)).strftime("%Y-%m-%d %H:%M:%S")
        pwd_hash = hash_password(payload.password.strip()) if payload.password.strip() else ""
        passcode = payload.passcode.strip()[:32]
        allow_export = 1 if payload.allow_export else 0
        allow_actions = 1 if payload.allow_actions else 0
        max_views = max(0, int(payload.max_views or 0))
        conn.execute(
            """
            INSERT INTO share_links (
                token, target_type, target_id, title, expires_at, password_hash,
                passcode, allow_export, allow_actions, max_views, view_count, watermark_text, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                token, payload.target_type, payload.target_id, target["name"], exp, pwd_hash,
                passcode, allow_export, allow_actions, max_views, payload.watermark_text.strip(), ts,
            ),
        )
    return {
        "token": token, "target_type": payload.target_type, "target_id": payload.target_id,
        "title": target["name"], "expires_at": exp, "has_password": bool(pwd_hash),
        "has_passcode": bool(passcode), "allow_export": bool(allow_export), "allow_actions": bool(allow_actions), "max_views": max_views,
        "watermark_text": payload.watermark_text.strip(), "url_path": f"/?share={token}",
    }


@router.get("/shares/{token}")
def inspect_share_link(token: str, passcode: str = Query("", description="可选提取码")) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM share_links WHERE token = ?", (token,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="分享链接不存在或已失效")
        if row["expires_at"] and row["expires_at"] < now_iso():
            raise HTTPException(status_code=410, detail="分享链接已过期")
        keys = row.keys()
        req_code = str(row["passcode"] or "") if "passcode" in keys else ""
        max_v = int(row["max_views"] or 0) if "max_views" in keys else 0
        cur_v = int(row["view_count"] or 0) if "view_count" in keys else 0
        allow_exp = bool(row["allow_export"]) if "allow_export" in keys else True
        allow_act = bool(row["allow_actions"]) if "allow_actions" in keys else False
        if max_v > 0 and cur_v >= max_v:
            raise HTTPException(status_code=410, detail=f"分享链接已达到最大查看次数 ({max_v})")
        import hmac as _hmac
        if req_code:
            if not passcode:
                return {
                    "token": row["token"], "target_type": row["target_type"], "target_id": None,
                    "title": row["title"], "expires_at": row["expires_at"],
                    "requires_password": bool(row["password_hash"]),
                    "requires_passcode": True,
                    "allow_export": allow_exp, "allow_actions": allow_act, "max_views": max_v, "view_count": cur_v,
                    "watermark_text": row["watermark_text"],
                }
            if not _hmac.compare_digest(passcode.strip(), req_code):
                raise HTTPException(status_code=403, detail="提取码不正确")
        if row["password_hash"]:
            return {
                "token": row["token"], "target_type": row["target_type"], "target_id": None,
                "title": row["title"], "expires_at": row["expires_at"],
                "requires_password": True,
                "requires_passcode": bool(req_code),
                "allow_export": allow_exp, "allow_actions": allow_act, "max_views": max_v, "view_count": cur_v,
                "watermark_text": row["watermark_text"],
            }
        cur_u = conn.execute(
            "UPDATE share_links SET view_count = view_count + 1 WHERE token = ? AND (max_views = 0 OR view_count < max_views)",
            (token,),
        )
        if (cur_u.rowcount or 0) != 1:
            raise HTTPException(status_code=410, detail=f"分享链接已达到最大查看次数 ({max_v})")
        cur_v += 1
    return {
        "token": row["token"], "target_type": row["target_type"], "target_id": row["target_id"],
        "title": row["title"], "expires_at": row["expires_at"],
        "requires_password": bool(row["password_hash"]),
        "requires_passcode": bool(req_code),
        "allow_export": allow_exp, "allow_actions": allow_act, "max_views": max_v, "view_count": cur_v,
        "watermark_text": row["watermark_text"],
    }


@router.post("/shares/{token}/verify")
def verify_share_password(token: str, payload: ShareVerifyPayload) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM share_links WHERE token = ?", (token,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="分享链接不存在")
        if row["expires_at"] and row["expires_at"] < now_iso():
            raise HTTPException(status_code=410, detail="分享链接已过期")
        keys = row.keys()
        req_code = str(row["passcode"] or "") if "passcode" in keys else ""
        max_v = int(row["max_views"] or 0) if "max_views" in keys else 0
        cur_v = int(row["view_count"] or 0) if "view_count" in keys else 0
        allow_exp = bool(row["allow_export"]) if "allow_export" in keys else True
        allow_act = bool(row["allow_actions"]) if "allow_actions" in keys else False
        if max_v > 0 and cur_v >= max_v:
            raise HTTPException(status_code=410, detail=f"分享链接已达到最大查看次数 ({max_v})")
        if req_code and (payload.passcode or payload.password or "").strip() != req_code:
            raise HTTPException(status_code=403, detail="提取码不正确")
        if row["password_hash"] and not verify_password(payload.password, row["password_hash"]):
            raise HTTPException(status_code=403, detail="访问密码不正确")
        cur_u = conn.execute(
            "UPDATE share_links SET view_count = view_count + 1 WHERE token = ? AND (max_views = 0 OR view_count < max_views)",
            (token,),
        )
        if (cur_u.rowcount or 0) != 1:
            raise HTTPException(status_code=410, detail=f"分享链接已达到最大查看次数 ({max_v})")
        cur_v += 1
    return {
        "ok": True, "target_type": row["target_type"], "target_id": row["target_id"],
        "title": row["title"], "allow_export": allow_exp, "allow_actions": allow_act, "max_views": max_v, "view_count": cur_v,
        "watermark_text": row["watermark_text"],
    }


# ======================== 实时变更广播 (SSE) 与 Webhook 通知 API ========================


@router.get("/realtime/stream")
async def realtime_sse_stream(
    datasets: str = Query("", description="逗号分隔的订阅数据集编码列表"),
    once: int = Query(0, description="设为1时发送初始帧后即结束，便于诊断测试"),
) -> StreamingResponse:
    codes = {c.strip() for c in datasets.split(",") if c.strip()} or {"*"}

    async def event_gen():
        sub_id, queue = realtime_hub.subscribe(codes)
        try:
            init_payload = json.dumps(
                {"event": "connected", "sub_id": sub_id, "datasets": sorted(codes), "ts": now_iso()},
                ensure_ascii=False,
            )
            yield f"event: connected\ndata: {init_payload}\n\n"
            if once:
                return
            while True:
                try:
                    evt = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield f"event: dataset_updated\ndata: {json.dumps(evt, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield f": ping {now_iso()}\n\n"
        finally:
            realtime_hub.unsubscribe(sub_id)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/realtime/notify")
def realtime_webhook_notify(
    payload: RealtimeNotifyPayload,
    x_webhook_token: str | None = Header(default=None),
) -> dict[str, Any]:
    expected_tok = os.getenv("REPORT_WEBHOOK_TOKEN", "").strip()
    if expected_tok:
        if not hmac.compare_digest(str(x_webhook_token or ""), expected_tok):
            raise HTTPException(status_code=403, detail="Webhook 鉴权令牌无效")
    elif get_runtime_mode() == "prod":
        uctx = get_current_user_ctx()
        if str(uctx.get("username") or "anonymous") == "anonymous" or str(uctx.get("role") or "") not in ("admin", "dba", "designer"):
            raise HTTPException(status_code=403, detail="生产模式未配置 REPORT_WEBHOOK_TOKEN 时仅允许已认证管理员或设计员触发实时推送")

    notified: list[str] = []
    delivered = 0
    if payload.dataset_codes:
        notified.extend([c.strip() for c in payload.dataset_codes if c.strip()])
        delivered += realtime_hub.publish_datasets(notified, reason=payload.reason or "webhook")
    if payload.table:
        matched = realtime_hub.publish_by_table(
            payload.table, datasource_id=payload.datasource_id, reason=payload.reason or "webhook"
        )
        for m in matched:
            if m not in notified:
                notified.append(m)
    return {"ok": True, "notified": notified, "delivered": delivered, "ts": now_iso()}


@router.get("/realtime/stats")
def realtime_stats() -> dict[str, Any]:
    stats = realtime_hub.stats()
    stats["pool"] = ext_conn_pool.stats()
    stats["cache"] = query_cache.stats()
    return stats


# ======================== 级联参数、企业数据门户、离线地图、模板中心、字体与 AI 生成 ========================


@router.post("/reports/{report_id}/param-options")
def get_report_cascade_param_options(report_id: int, payload: ReportRenderPayload) -> dict[str, Any]:
    """根据当前父参数值动态刷新报表的级联查询参数下拉选项。"""
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="报表不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    return {"params": resolve_report_params(cfg, runtime_params=payload.params)}


def _serialize_portal(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {
        "id": row["id"],
        "name": row["name"],
        "code": row["code"],
        "layout": row["layout"] or "sidebar",
        "scene_code": (row["scene_code"] or get_default_scene_code()) if "scene_code" in keys else get_default_scene_code(),
        "nav_items": json.loads(row["nav_items_json"] or "[]"),
        "description": row["description"] or "",
        "is_favorite": bool(row["is_favorite"]) if "is_favorite" in keys else False,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("/portals")
def list_portals(scene_code: str = "") -> list[dict[str, Any]]:
    where_sql, params = _saas_where_clause(exclude_deleted=True)
    if scene_code.strip():
        where_sql = f"{where_sql} AND scene_code = ?" if where_sql else " WHERE scene_code = ?"
        params = list(params) + [scene_code.strip()]
    with get_meta_conn() as conn:
        rows = conn.execute(f"SELECT * FROM portals{where_sql} ORDER BY is_favorite DESC, updated_at DESC, id DESC", params).fetchall()
    return [_serialize_portal(r) for r in rows]


@router.get("/portals/{portal_id}")
def get_portal(portal_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM portals WHERE id = ? AND deleted_at = ''", (portal_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="门户不存在")
    _assert_saas_ownership(row)
    return _serialize_portal(row)


@router.post("/portals")
def create_portal(payload: PortalPayload) -> dict[str, Any]:
    ts = now_iso()
    uctx = get_current_user_ctx()
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                """
                INSERT INTO portals (name, code, layout, scene_code, nav_items_json, description, tenant_id, owner_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.name, payload.code, payload.layout, (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code(),
                    json.dumps(payload.nav_items, ensure_ascii=False),
                    payload.description, uctx.get("tenant_id", "default"), uctx.get("username", "admin"), ts, ts,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"门户编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM portals WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_portal(row)


@router.put("/portals/{portal_id}")
def update_portal(portal_id: int, payload: PortalPayload) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        existing = conn.execute("SELECT * FROM portals WHERE id = ?", (portal_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="门户不存在")
        _assert_saas_ownership(existing)
        try:
            conn.execute(
                "UPDATE portals SET name = ?, code = ?, layout = ?, nav_items_json = ?, description = ?, updated_at = ? WHERE id = ?",
                (payload.name, payload.code, payload.layout, json.dumps(payload.nav_items, ensure_ascii=False), payload.description, ts, portal_id),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"门户编码 '{payload.code}' 已存在") from exc
        row = conn.execute("SELECT * FROM portals WHERE id = ?", (portal_id,)).fetchone()
    return _serialize_portal(row)


@router.delete("/portals/{portal_id}")
def delete_portal(portal_id: int) -> dict[str, Any]:
    ts = now_iso()
    with get_meta_conn() as conn:
        existing = conn.execute("SELECT * FROM portals WHERE id = ? AND deleted_at = ''", (portal_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="门户不存在")
        _assert_saas_ownership(existing)
        conn.execute("UPDATE portals SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at = ''", (ts, ts, portal_id))
    return {"ok": True, "soft_deleted": True}


@router.get("/geo-maps")
def list_geo_maps() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, name, code, parent_code, created_at FROM geo_maps ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


@router.get("/geo-maps/{code}")
def get_geo_map(code: str) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM geo_maps WHERE code = ?", (code,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="离线地图不存在")
    return {
        "id": row["id"], "name": row["name"], "code": row["code"],
        "parent_code": row["parent_code"], "geojson": json.loads(row["geojson_text"] or "{}"),
        "created_at": row["created_at"],
    }


@router.post("/geo-maps")
def save_geo_map(payload: GeoMapPayload) -> dict[str, Any]:
    ts = now_iso()
    gtxt = payload.geojson if isinstance(payload.geojson, str) else json.dumps(payload.geojson, ensure_ascii=False)
    try:
        parsed = json.loads(gtxt)
        if not isinstance(parsed, dict):
            raise ValueError("GeoJSON 必须为 JSON 对象")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无效的 GeoJSON: {exc}") from exc
    with get_meta_conn() as conn:
        exist = conn.execute("SELECT id FROM geo_maps WHERE code = ?", (payload.code,)).fetchone()
        if exist:
            conn.execute("UPDATE geo_maps SET name = ?, parent_code = ?, geojson_text = ? WHERE id = ?", (payload.name, payload.parent_code, gtxt, exist["id"]))
            mid = exist["id"]
        else:
            cur = conn.execute(
                "INSERT INTO geo_maps (name, code, parent_code, geojson_text, created_at) VALUES (?, ?, ?, ?, ?)",
                (payload.name, payload.code, payload.parent_code, gtxt, ts),
            )
            mid = cur.lastrowid
    return {"ok": True, "id": mid, "code": payload.code, "name": payload.name}


@router.delete("/geo-maps/{code}")
def delete_geo_map(code: str) -> dict[str, Any]:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM geo_maps WHERE code = ?", (code,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="离线地图不存在")
    return {"ok": True}


# ======================== v19.0 Protomaps (.pmtiles) 离线地图包管理与 HTTP 206 Range 服务 ========================

def _get_pmtiles_dir() -> Path:
    d = get_data_dir() / "pmtiles"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _safe_pmtiles_path(filename: str) -> Path:
    clean = Path(str(filename or "")).name
    if not clean or clean in (".", "..") or not clean.lower().endswith(".pmtiles"):
        raise HTTPException(status_code=400, detail="仅支持合法的 .pmtiles 文件名")
    if not re.match(r"^[a-zA-Z0-9_\-\.\u4e00-\u9fff]+$", clean):
        raise HTTPException(status_code=400, detail="文件名包含非法字符")
    return _get_pmtiles_dir() / clean


@router.get("/pmtiles")
def list_pmtiles() -> list[dict[str, Any]]:
    """列出本地托管的全部 Protomaps (.pmtiles) 离线地图包。"""
    pdir = _get_pmtiles_dir()
    items: list[dict[str, Any]] = []
    for fp in sorted(pdir.glob("*.pmtiles"), key=lambda p: p.stat().st_mtime, reverse=True):
        if not fp.is_file():
            continue
        st = fp.stat()
        items.append(
            {
                "filename": fp.name,
                "size_bytes": st.st_size,
                "size_kb": round(st.st_size / 1024, 1),
                "url": f"/api/pmtiles/files/{quote(fp.name)}",
                "pmtiles_url": f"pmtiles:///api/pmtiles/files/{quote(fp.name)}",
                "updated_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    return items


@router.post("/pmtiles/upload")
async def upload_pmtiles(request: Request, filename: str = Query(..., description="离线地图包文件名（必须以 .pmtiles 结尾）")) -> dict[str, Any]:
    """流式上传 Protomaps (.pmtiles) 离线地图包（校验 PMTiles 魔数头，零 multipart 依赖）。"""
    target = _safe_pmtiles_path(filename)
    tmp_path = target.with_suffix(".pmtiles.uploading")
    total_size = 0
    header_buf = bytearray()
    max_pmtiles_bytes = max(1, int(os.environ.get("REPORT_PMTILES_MAX_MB", "512") or 512)) * 1024 * 1024
    try:
        with tmp_path.open("wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total_size += len(chunk)
                if total_size > max_pmtiles_bytes:
                    raise HTTPException(status_code=413, detail=f"离线地图包超过体积上限 ({max_pmtiles_bytes // (1024 * 1024)}MB)")
                if len(header_buf) < 16:
                    header_buf.extend(chunk[: 16 - len(header_buf)])
                fh.write(chunk)
        if total_size < 7 or bytes(header_buf[:7]) != b"PMTiles":
            tmp_path.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="无效的 Protomaps 文件：缺少 PMTiles 魔数头")
        os.replace(tmp_path, target)
    except HTTPException:
        tmp_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"保存离线地图包失败: {exc}") from exc
    return {
        "ok": True,
        "filename": target.name,
        "size_bytes": total_size,
        "size_kb": round(total_size / 1024, 1),
        "url": f"/api/pmtiles/files/{quote(target.name)}",
        "pmtiles_url": f"pmtiles:///api/pmtiles/files/{quote(target.name)}",
    }


@router.head("/pmtiles/files/{filename}")
def head_pmtiles_file(filename: str) -> Response:
    target = _safe_pmtiles_path(filename)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="离线地图包不存在")
    size = target.stat().st_size
    return Response(
        status_code=200,
        media_type="application/octet-stream",
        headers={
            "Accept-Ranges": "bytes",
            "Content-Length": str(size),
            "Cache-Control": "public, max-age=3600",
        },
    )


@router.get("/pmtiles/files/{filename}")
def serve_pmtiles_file(filename: str, range_header: str | None = Header(default=None, alias="Range")) -> Response:
    """支持 RFC 7233 HTTP 206 Partial Content 字节范围流，供 pmtiles.js 按需读取瓦片。"""
    target = _safe_pmtiles_path(filename)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="离线地图包不存在")
    file_size = target.stat().st_size
    if not range_header:
        return FileResponse(
            str(target),
            media_type="application/octet-stream",
            headers={"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600"},
        )
    m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
    if not m:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
    start_s, end_s = m.group(1), m.group(2)
    if start_s == "" and end_s == "":
        return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
    if start_s == "":
        suffix_len = int(end_s)
        start = max(0, file_size - suffix_len)
        end = file_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else file_size - 1
    if start < 0 or start >= file_size or end < start:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{file_size}"})
    end = min(end, file_size - 1)
    length = end - start + 1

    def _range_stream():
        rem = length
        with target.open("rb") as fh:
            fh.seek(start)
            while rem > 0:
                buf = fh.read(min(65536, rem))
                if not buf:
                    break
                rem -= len(buf)
                yield buf

    return StreamingResponse(
        _range_stream(),
        status_code=206,
        media_type="application/octet-stream",
        headers={
            "Accept-Ranges": "bytes",
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(length),
            "Cache-Control": "public, max-age=3600",
        },
    )


@router.delete("/pmtiles/{filename}")
def delete_pmtiles_file(filename: str) -> dict[str, Any]:
    target = _safe_pmtiles_path(filename)
    if not target.exists():
        raise HTTPException(status_code=404, detail="离线地图包不存在")
    target.unlink()
    return {"ok": True, "filename": target.name}


@router.get("/templates/gallery")
def get_template_gallery() -> list[dict[str, Any]]:
    return list_template_gallery()


@router.post("/templates/gallery/{key}/install")
def install_template_from_gallery(key: str, payload: GalleryInstallPayload) -> dict[str, Any]:
    try:
        return install_gallery_template(
            key, title=payload.title, dataset_code=payload.dataset_code, scene_code=payload.scene_code
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/fonts")
def list_custom_fonts() -> list[dict[str, Any]]:
    fdir = get_data_dir() / "fonts"
    fdir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for p in sorted(fdir.iterdir()):
        if p.is_file() and p.suffix.lower() in (".ttf", ".otf", ".ttc", ".woff2"):
            st = p.stat()
            items.append({
                "filename": p.name,
                "family": p.stem,
                "url": f"/api/fonts/{quote(p.name)}",
                "size_kb": round(st.st_size / 1024.0, 1),
            })
    return items


@router.get("/fonts/{filename}")
def download_custom_font(filename: str) -> Response:
    fname = Path(filename).name
    ext = Path(fname).suffix.lower()
    if ext not in (".ttf", ".otf", ".ttc", ".woff2"):
        raise HTTPException(status_code=400, detail="不支持的字体格式")
    target = get_data_dir() / "fonts" / fname
    if not target.exists():
        raise HTTPException(status_code=404, detail="字体文件不存在")
    mime_map = {".ttf": "font/ttf", ".otf": "font/otf", ".ttc": "font/collection", ".woff2": "font/woff2"}
    return Response(content=target.read_bytes(), media_type=mime_map.get(ext, "application/octet-stream"))


@router.post("/fonts/upload")
def upload_custom_font(payload: FontUploadPayload) -> dict[str, Any]:
    fname = Path(payload.filename.strip()).name
    ext = Path(fname).suffix.lower()
    if ext not in (".ttf", ".otf", ".ttc", ".woff2"):
        raise HTTPException(status_code=400, detail="仅支持 .ttf / .otf / .ttc / .woff2 字体文件")
    try:
        raw = base64.b64decode(payload.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="字体 Base64 解码失败") from exc
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="字体文件不得超过 25MB")
    fdir = get_data_dir() / "fonts"
    fdir.mkdir(parents=True, exist_ok=True)
    target = fdir / fname
    target.write_bytes(raw)
    return {"ok": True, "filename": fname, "size_kb": round(len(raw) / 1024.0, 1)}


@router.delete("/fonts/{filename}")
def delete_custom_font(filename: str) -> dict[str, Any]:
    fname = Path(filename).name
    target = get_data_dir() / "fonts" / fname
    if not target.exists():
        raise HTTPException(status_code=404, detail="字体文件不存在")
    target.unlink()
    return {"ok": True}


@router.post("/smart/ai-generate")
def smart_ai_generate_template(payload: AiGeneratePayload) -> dict[str, Any]:
    """AI 一句话自动规划并生成表单 / 大屏 / 文档或三端套件。"""
    try:
        plan = ai_generate_template_plan(payload.prompt, target_type=payload.target_type)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    tt = plan["target_type"]
    codes = plan["dataset_codes"]
    style = plan["style"]
    title = plan["title"]
    if tt == "suite":
        res = smart_create_suite(SmartSuitePayload(dataset_codes=codes, title=title, scenario=style or "business"))
        return {"ok": True, "plan": plan, "result": res}
    if tt == "report":
        res = smart_create_report(SmartGeneratePayload(dataset_code=codes[0], title=title, style=style, dataset_codes=codes))
        return {"ok": True, "plan": plan, "result": res}
    if tt == "dashboard":
        res = smart_create_dashboard(SmartGeneratePayload(dataset_code=codes[0], title=title, style=style, dataset_codes=codes))
        return {"ok": True, "plan": plan, "result": res}
    res = smart_create_document(SmartGeneratePayload(dataset_code=codes[0], title=title, style=style, dataset_codes=codes))
    return {"ok": True, "plan": plan, "result": res}


# ======================== 主子表写回、Excel批导、回收站、审计日志与静默打印票据 ========================


@router.post("/writeback/master-detail")
def submit_master_detail_writeback(payload: MasterDetailWritebackPayload) -> dict[str, Any]:
    """主子表联动单事务写回接口（自动回填主表主键到子表外键）。"""
    try:
        return apply_master_detail_writeback(payload.master, payload.details, datasource_id=payload.datasource_id)
    except WritebackValidationError as exc:
        raise HTTPException(status_code=422, detail={"message": str(exc), "errors": exc.errors}) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/reports/{report_id}/fill-import-excel")
def fill_import_excel_endpoint(report_id: int, payload: FillExcelImportPayload) -> dict[str, Any]:
    """解析上传的 Excel/CSV 文件为填报表批量修改/新增队列。"""
    try:
        raw = base64.b64decode(payload.content_base64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="文件 Base64 解码失败") from exc
    if len(raw) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="文件大小不得超过 15MB")
    try:
        return parse_excel_for_fill_import(payload.filename, raw, payload.editable_fields, pk_field=payload.pk_field)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


_RECYCLE_TABLE_MAP = {"report": "reports", "dashboard": "dashboards", "document": "documents", "portal": "portals"}


@router.get("/recycle-bin")
def list_recycle_bin() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    with get_meta_conn() as conn:
        for ttype, tbl in _RECYCLE_TABLE_MAP.items():
            rows = conn.execute(f"SELECT id, name, code, deleted_at FROM {tbl} WHERE deleted_at != '' ORDER BY deleted_at DESC").fetchall()
            for r in rows:
                items.append({"target_type": ttype, "target_id": r["id"], "name": r["name"], "code": r["code"], "deleted_at": r["deleted_at"]})
    items.sort(key=lambda x: x["deleted_at"], reverse=True)
    return items


@router.post("/recycle-bin/{target_type}/{target_id}/restore")
def restore_from_recycle_bin(target_type: str, target_id: int) -> dict[str, Any]:
    tbl = _RECYCLE_TABLE_MAP.get(target_type)
    if not tbl:
        raise HTTPException(status_code=400, detail="不支持的回收站对象类型")
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(f"UPDATE {tbl} SET deleted_at = '', updated_at = ? WHERE id = ? AND deleted_at != ''", (ts, target_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="回收站中未找到该记录")
    return {"ok": True, "target_type": target_type, "target_id": target_id}


@router.delete("/recycle-bin/{target_type}/{target_id}")
def purge_recycle_item(target_type: str, target_id: int) -> dict[str, Any]:
    tbl = _RECYCLE_TABLE_MAP.get(target_type)
    if not tbl:
        raise HTTPException(status_code=400, detail="不支持的回收站对象类型")
    with get_meta_conn() as conn:
        cur = conn.execute(f"DELETE FROM {tbl} WHERE id = ? AND deleted_at != ''", (target_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="回收站中未找到该记录")
        conn.execute("DELETE FROM versions WHERE target_type = ? AND target_id = ?", (target_type, target_id))
    return {"ok": True}


@router.delete("/recycle-bin")
def empty_recycle_bin() -> dict[str, Any]:
    purged = 0
    with get_meta_conn() as conn:
        for ttype, tbl in _RECYCLE_TABLE_MAP.items():
            cur = conn.execute(f"DELETE FROM {tbl} WHERE deleted_at != ''")
            purged += cur.rowcount
    return {"ok": True, "purged": purged}


@router.get("/audit-logs")
def list_audit_logs(limit: int = Query(100, ge=1, le=500), keyword: str = Query("")) -> list[dict[str, Any]]:
    flush_audit_logs(1.5)
    kw = keyword.strip()
    with get_meta_conn() as conn:
        if kw:
            like = f"%{kw}%"
            rows = conn.execute(
                "SELECT * FROM audit_logs WHERE username LIKE ? OR path LIKE ? OR summary LIKE ? ORDER BY id DESC LIMIT ?",
                (like, like, like, limit),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]


@router.get("/audit-logs/export")
def export_audit_logs_csv() -> Response:
    import csv as _csv

    flush_audit_logs(1.5)
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, created_at, username, role, tenant_id, method, path, status_code, client_ip FROM audit_logs ORDER BY id DESC LIMIT 1000").fetchall()
    buf = io.StringIO()
    writer = _csv.writer(buf)
    writer.writerow(["ID", "时间", "用户", "角色", "租户", "方法", "接口路径", "状态码", "客户端IP"])
    for r in rows:
        writer.writerow([r["id"], r["created_at"], r["username"], r["role"], r["tenant_id"], r["method"], r["path"], r["status_code"], r["client_ip"]])
    content = ("\ufeff" + buf.getvalue()).encode("utf-8")
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=audit_logs.csv"},
    )


_PRINT_TICKETS: dict[str, dict[str, Any]] = {}
_PRINT_TICKETS_LOCK = threading.Lock()


@router.post("/print/ticket")
def create_silent_print_ticket(payload: PrintTicketPayload) -> dict[str, Any]:
    """签发短期防篡改静默直连打印票据（有效期 120 秒，供本地 print_bridge.py 拉取 PDF 送印）。"""
    import time as _t
    from backend.services.auth_service import check_resource_acl

    if not check_resource_acl(payload.target_type, int(payload.target_id), "export"):
        raise HTTPException(status_code=403, detail="无权为该受限资源签发打印票据（需要 export 权限）")
    tbl = "reports" if payload.target_type == "report" else "documents"
    with get_meta_conn() as conn:
        owner_row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ? AND deleted_at = ''", (payload.target_id,)).fetchone()
    if not owner_row:
        raise HTTPException(status_code=404, detail="目标打印资源不存在")
    _assert_saas_ownership(owner_row)

    now_ts = _t.time()
    tk = secrets.token_urlsafe(18)
    with _PRINT_TICKETS_LOCK:
        # 顺带清理过期票据与容量淘汰
        for k in [k0 for k0, v in _PRINT_TICKETS.items() if v["exp"] < now_ts]:
            _PRINT_TICKETS.pop(k, None)
        if len(_PRINT_TICKETS) >= 2048:
            oldest = sorted(_PRINT_TICKETS.items(), key=lambda kv: kv[1].get("exp", 0.0))[:512]
            for k0, _ in oldest:
                _PRINT_TICKETS.pop(k0, None)
        _PRINT_TICKETS[tk] = {
            "target_type": payload.target_type,
            "target_id": payload.target_id,
            "params": payload.params or {},
            "exp": now_ts + 120.0,
        }
    return {"ok": True, "ticket": tk, "url_path": f"/api/print/ticket/{tk}", "expires_in": 120}


@router.get("/print/ticket/{ticket}")
def download_silent_print_pdf(ticket: str) -> Response:
    """凭短期打印票据输出 PDF 字节流供本地静默打印代理直出。"""
    import time as _t

    with _PRINT_TICKETS_LOCK:
        info = _PRINT_TICKETS.get(ticket)
        if not info or info["exp"] < _t.time():
            _PRINT_TICKETS.pop(ticket, None)
            raise HTTPException(status_code=404, detail="打印票据不存在或已过期")
    tt = info["target_type"]
    tid = int(info["target_id"])
    params = info["params"]
    with get_meta_conn() as conn:
        if tt == "report":
            row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (tid,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="报表不存在")
            rendered = render_report(json.loads(row["config_json"] or "{}"), runtime_params=params)
            pdf_bytes = export_report_to_pdf(rendered, title=row["name"])
        else:
            row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (tid,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="文档不存在")
            rendered = render_document(json.loads(row["config_json"] or "{}"), runtime_params=params)
            pdf_bytes = export_document_to_pdf(rendered, title=row["name"])
    return Response(content=pdf_bytes, media_type="application/pdf")


# ======================== v14.0：收藏置顶、查询方案书签、写回历史撤销、批量拆出 ZIP、SMTP 测试与 .rpkg 跨环境迁移 ========================


@router.post("/favorites/{target_type}/{target_id}")
def toggle_template_favorite(target_type: str, target_id: int) -> dict[str, Any]:
    """切换报表/大屏/文档/门户的收藏置顶状态。"""
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents", "portal": "portals"}
    tbl = tbl_map.get(target_type)
    if not tbl:
        raise HTTPException(status_code=400, detail="不支持的收藏对象类型")
    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT id, is_favorite FROM {tbl} WHERE id = ? AND deleted_at = ''", (target_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标模板不存在")
        new_val = 0 if int(row["is_favorite"] or 0) else 1
        conn.execute(f"UPDATE {tbl} SET is_favorite = ? WHERE id = ?", (new_val, target_id))
    return {"ok": True, "target_type": target_type, "target_id": target_id, "is_favorite": bool(new_val)}


@router.get("/query-presets")
def list_query_presets(target_type: str = Query(...), target_id: int = Query(...)) -> list[dict[str, Any]]:
    """查询指定模板保存的常用查询方案书签列表。"""
    with get_meta_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM query_presets WHERE target_type = ? AND target_id = ? ORDER BY is_default DESC, id DESC",
            (target_type, target_id),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "target_type": r["target_type"],
            "target_id": r["target_id"],
            "name": r["name"],
            "params": json.loads(r["params_json"] or "{}"),
            "is_default": bool(r["is_default"]),
            "username": r["username"],
            "created_at": r["created_at"],
        }
        for r in rows
    ]


@router.post("/query-presets")
def create_query_preset(payload: QueryPresetPayload) -> dict[str, Any]:
    """保存一个常用查询条件书签方案。"""
    ts = now_iso()
    uname = str(get_current_user_ctx().get("username") or "anonymous")
    with get_meta_conn() as conn:
        if payload.is_default:
            conn.execute(
                "UPDATE query_presets SET is_default = 0 WHERE target_type = ? AND target_id = ?",
                (payload.target_type, payload.target_id),
            )
        cur = conn.execute(
            """
            INSERT INTO query_presets (target_type, target_id, name, params_json, is_default, username, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.target_type, payload.target_id, payload.name.strip(),
                json.dumps(payload.params or {}, ensure_ascii=False),
                1 if payload.is_default else 0, uname, ts,
            ),
        )
        r = conn.execute("SELECT * FROM query_presets WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {
        "id": r["id"], "target_type": r["target_type"], "target_id": r["target_id"],
        "name": r["name"], "params": json.loads(r["params_json"] or "{}"),
        "is_default": bool(r["is_default"]), "username": r["username"], "created_at": r["created_at"],
    }


@router.delete("/query-presets/{preset_id}")
def delete_query_preset(preset_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM query_presets WHERE id = ?", (preset_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="查询方案不存在")
    return {"ok": True}


@router.get("/writeback/history")
def get_writeback_history_endpoint(table_name: str = Query(""), limit: int = Query(30, ge=1, le=100)) -> list[dict[str, Any]]:
    """获取最近的填报写回批次历史快照。"""
    return list_writeback_history(table_name=table_name.strip(), limit=limit)


@router.post("/writeback/rollback/{batch_id}")
def rollback_writeback_endpoint(batch_id: str, datasource_id: int | None = Query(default=None)) -> dict[str, Any]:
    """按批次号一键撤销某次填报写回。"""
    try:
        return rollback_writeback_batch(batch_id, datasource_id=datasource_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/reports/{report_id}/batch-export")
def batch_export_report_zip(
    report_id: int,
    payload: BatchSplitExportPayload,
    x_share_token: str | None = Header(default=None),
) -> Response:
    """按参数字段值列表批量拆分导出报表为 ZIP 压缩包。"""
    _guard_share_export(x_share_token)
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (report_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="报表不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    try:
        zip_bytes = batch_split_export_zip(
            "report", cfg, row["name"], payload.split_param, payload.values,
            fmt=payload.format, base_params=payload.base_params,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = quote(f"{row['name']}_batch_{payload.split_param}.zip")
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}"},
    )


@router.post("/documents/{doc_id}/batch-export")
def batch_export_document_zip(
    doc_id: int,
    payload: BatchSplitExportPayload,
    x_share_token: str | None = Header(default=None),
) -> Response:
    """按参数字段值列表批量拆分导出文档为 ZIP 压缩包。"""
    _guard_share_export(x_share_token)
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="文档模板不存在")
    _assert_saas_ownership(row)
    cfg = _resolve_effective_config(payload.config, row["config_json"] or "{}")
    try:
        zip_bytes = batch_split_export_zip(
            "document", cfg, row["name"], payload.split_param, payload.values,
            fmt=payload.format, base_params=payload.base_params,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = quote(f"{row['name']}_batch_{payload.split_param}.zip")
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{safe_name}"},
    )


@router.post("/ops/test-smtp")
def test_smtp_endpoint(payload: TestSmtpPayload) -> dict[str, Any]:
    """一键测试 SMTP 邮件通道配置是否可用。"""
    try:
        return test_smtp_delivery(payload.to_addrs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        return {"ok": False, "configured": True, "message": f"SMTP 发送失败: {exc}"}


def _extract_ds_codes_from_obj(obj: Any) -> set[str]:
    """递归提取模板配置中引用的数据集编码集合。"""
    codes: set[str] = set()
    raw = json.dumps(obj or {}, ensure_ascii=False)
    for m in re.findall(r"#\{([a-zA-Z_][a-zA-Z0-9_]*)\.", raw):
        if not m.startswith("_"):
            codes.add(m)
    for m in re.findall(r'"datasetCode"\s*:\s*"([a-zA-Z_][a-zA-Z0-9_]*)"', raw):
        codes.add(m)
    if isinstance(obj, dict):
        for c in (obj.get("datasetCodes") or []):
            if isinstance(c, str) and c.strip():
                codes.add(c.strip())
    return codes


@router.post("/packages/export")
def export_migration_package(payload: PackageExportPayload) -> Response:
    """将选定模板（不选则全量）及其依赖的数据源(数据库/API)、AI/系统API配置、数据集、字典、离线地图打包为 .rpkg.zip 跨环境迁移包。"""
    from backend.services.smart_generator import get_ai_runtime_config

    tbl_map = {
        "report": "reports",
        "dashboard": "dashboards",
        "document": "documents",
        "portal": "portals",
        "web_site": "web_sites",
    }
    manifest: dict[str, Any] = {
        "format": "report-rpkg",
        "version": "23.5",
        "exported_at": now_iso(),
        "includes_secrets": bool(payload.include_secrets),
        "datasources": [],
        "api_configs": {},
        "reports": [],
        "dashboards": [],
        "documents": [],
        "portals": [],
        "web_sites": [],
        "upload_files": [],
        "datasets": [],
        "dictionaries": [],
        "geo_maps": [],
    }
    referenced_ds_codes: set[str] = set()
    referenced_source_ids: set[int] = set()

    with get_meta_conn() as conn:
        if payload.items:
            for it in payload.items:
                tt = str((it or {}).get("type") or "").strip()
                tid = int((it or {}).get("id") or 0)
                tbl = tbl_map.get(tt)
                if not tbl or tid <= 0:
                    continue
                r = conn.execute(f"SELECT * FROM {tbl} WHERE id = ? AND deleted_at = ''", (tid,)).fetchone()
                if not r:
                    continue
                d = dict(r)
                if "config_json" in d:
                    cfg = json.loads(d["config_json"] or "{}")
                    referenced_ds_codes |= _extract_ds_codes_from_obj(cfg)
                    d["config"] = cfg
                manifest[tbl].append(d)
        else:
            for tbl in ("reports", "dashboards", "documents", "portals"):
                for r in conn.execute(f"SELECT * FROM {tbl} WHERE deleted_at = '' ORDER BY id ASC").fetchall():
                    d = dict(r)
                    if "config_json" in d:
                        cfg = json.loads(d["config_json"] or "{}")
                        referenced_ds_codes |= _extract_ds_codes_from_obj(cfg)
                        d["config"] = cfg
                    manifest[tbl].append(d)

        if payload.include_datasets:
            all_ds = conn.execute("SELECT * FROM datasets ORDER BY id ASC").fetchall()
            ds_by_code = {r["code"]: dict(r) for r in all_ds}
            # 若包含联邦数据集，递归把左右子数据集也纳入
            if payload.items:
                queue = list(referenced_ds_codes)
                while queue:
                    c = queue.pop(0)
                    rec = ds_by_code.get(c)
                    if rec and rec.get("type") == "federated":
                        try:
                            fs = json.loads(rec.get("query_text") or "{}")
                            for sub in (fs.get("left"), fs.get("right")):
                                if sub and sub not in referenced_ds_codes:
                                    referenced_ds_codes.add(sub)
                                    queue.append(sub)
                        except Exception:
                            pass
                manifest["datasets"] = [ds_by_code[c] for c in sorted(referenced_ds_codes) if c in ds_by_code]
            else:
                manifest["datasets"] = [dict(r) for r in all_ds]
            for d_rec in manifest["datasets"]:
                if d_rec.get("datasource_id"):
                    referenced_source_ids.add(int(d_rec["datasource_id"]))

        # 同步导出数据源连接配置（数据库 / REST API / 时序 / NoSQL 等）
        if payload.include_datasources:
            src_rows = conn.execute("SELECT * FROM datasources ORDER BY id ASC").fetchall()
            exported_sources: list[dict[str, Any]] = []
            for sr in src_rows:
                sd = dict(sr)
                if payload.items and referenced_source_ids and int(sd["id"]) not in referenced_source_ids:
                    continue
                try:
                    raw_cfg = json.loads(sd.get("config_json") or "{}")
                except Exception:
                    raw_cfg = {}
                dec_cfg = decrypt_sensitive_config(raw_cfg)
                out_cfg = dec_cfg if payload.include_secrets else mask_sensitive_config(dec_cfg)
                sd["config"] = out_cfg
                sd["config_json"] = json.dumps(out_cfg, ensure_ascii=False)
                exported_sources.append(sd)
            manifest["datasources"] = exported_sources

        # 同步导出 AI 大模型与系统 API 配置（SMTP / SSO / Webhook / 其他接口设置）
        if payload.include_api_configs:
            api_cfgs: dict[str, Any] = {}
            api_cfgs["ai_config"] = get_ai_runtime_config(mask_key=not payload.include_secrets)
            for srow in conn.execute("SELECT key, value_json FROM system_settings ORDER BY key ASC").fetchall():
                sk = str(srow["key"] or "")
                if not sk or sk == "ai_config" or sk.endswith("_seed_ver"):
                    continue
                raw_v = srow["value_json"] or ""
                try:
                    parsed_v = json.loads(raw_v)
                    dec_v = decrypt_sensitive_config(parsed_v)
                    api_cfgs[sk] = dec_v if payload.include_secrets else mask_sensitive_config(dec_v)
                except Exception:
                    api_cfgs[sk] = raw_v
            manifest["api_configs"] = api_cfgs

        if payload.include_dictionaries:
            manifest["dictionaries"] = [dict(r) for r in conn.execute("SELECT * FROM dictionaries ORDER BY id ASC").fetchall()]
        if payload.include_geomaps:
            manifest["geo_maps"] = [dict(r) for r in conn.execute("SELECT * FROM geo_maps ORDER BY id ASC").fetchall()]
        if payload.include_web_sites and not payload.items:
            ws_rows = conn.execute("SELECT * FROM web_sites WHERE deleted_at = '' ORDER BY id ASC").fetchall()
            for wr in ws_rows:
                wd = dict(wr)
                try:
                    wd["config"] = json.loads(wd.get("config_json") or "{}")
                except Exception:
                    wd["config"] = {}
                manifest["web_sites"].append(wd)

        # 扫描模板与网站配置中引用的 /api/uploads/{id} 资产（无选定项时全量导出已存在的上传资产）
        upload_files_to_pack: list[tuple[str, Path]] = []
        if payload.include_uploads:
            ref_upload_ids: set[str] = set()
            if payload.items:
                blob_str = json.dumps(
                    {k: manifest[k] for k in ("reports", "dashboards", "documents", "portals", "web_sites")},
                    ensure_ascii=False,
                )
                for m_up in re.finditer(r"/api/uploads/([a-fA-F0-9]{16,64})", blob_str):
                    ref_upload_ids.add(m_up.group(1))
            up_dir = get_uploads_dir()
            up_rows = conn.execute("SELECT * FROM upload_files ORDER BY created_at ASC").fetchall()
            for ur in up_rows:
                ud = dict(ur)
                uid = str(ud.get("id") or "")
                if payload.items and uid not in ref_upload_ids:
                    continue
                sp = str(ud.get("storage_path") or "")
                fp = up_dir / sp if sp else None
                if fp and fp.is_file() and fp.stat().st_size <= 20 * 1024 * 1024:
                    manifest["upload_files"].append(ud)
                    upload_files_to_pack.append((f"uploads/{sp}", fp))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        packed_up: set[str] = set()
        for arc_up, fp_up in upload_files_to_pack:
            if arc_up not in packed_up:
                packed_up.add(arc_up)
                zf.write(fp_up, arcname=arc_up)
        if payload.include_fonts:
            fdir = get_data_dir() / "fonts"
            if fdir.exists():
                for fp in sorted(fdir.iterdir()):
                    if fp.is_file() and fp.suffix.lower() in (".ttf", ".otf", ".woff2", ".ttc"):
                        zf.writestr(f"fonts/{fp.name}", fp.read_bytes())

    fname = quote(f"report_bundle_{datetime.now().strftime('%Y%m%d_%H%M%S')}.rpkg.zip")
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{fname}"},
    )


@router.post("/packages/inspect")
def inspect_migration_package(payload: PackageInspectPayload) -> dict[str, Any]:
    """只读预检 .rpkg.zip 迁移包内容摘要，供导入前确认清单与目标数据源映射。"""
    if len(payload.content_base64) > 128 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="迁移包 Base64 载荷超过 128MB 安全上限")
    try:
        raw = base64.b64decode(payload.content_base64)
        zf = zipfile.ZipFile(io.BytesIO(raw), "r")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"迁移包不是有效的 ZIP 文件: {exc}") from exc
    with zf:
        total_uncomp = sum(info.file_size for info in zf.infolist())
        if total_uncomp > 256 * 1024 * 1024 or len(zf.infolist()) > 2000:
            raise HTTPException(status_code=400, detail="迁移包解压体积或文件数量超出安全上限")
        if "manifest.json" not in zf.namelist():
            raise HTTPException(status_code=400, detail="迁移包缺少 manifest.json")
        budget = [256 * 1024 * 1024]
        manifest = json.loads(_safe_zip_read(zf, "manifest.json", budget).decode("utf-8"))
        if manifest.get("format") != "report-rpkg":
            raise HTTPException(status_code=400, detail="无效的 .rpkg 迁移包格式")
        fonts = [Path(n).name for n in zf.namelist() if n.startswith("fonts/") and not n.endswith("/")]
        api_cfgs = manifest.get("api_configs") if isinstance(manifest.get("api_configs"), dict) else {}
        return {
            "ok": True,
            "version": manifest.get("version", ""),
            "exported_at": manifest.get("exported_at", ""),
            "includes_secrets": bool(manifest.get("includes_secrets", False)),
            "counts": {
                "datasources": len(manifest.get("datasources") or []),
                "api_configs": len(api_cfgs),
                "reports": len(manifest.get("reports") or []),
                "dashboards": len(manifest.get("dashboards") or []),
                "documents": len(manifest.get("documents") or []),
                "portals": len(manifest.get("portals") or []),
                "web_sites": len(manifest.get("web_sites") or []),
                "upload_files": len(manifest.get("upload_files") or []),
                "datasets": len(manifest.get("datasets") or []),
                "dictionaries": len(manifest.get("dictionaries") or []),
                "geo_maps": len(manifest.get("geo_maps") or []),
                "fonts": len(fonts),
            },
            "datasources": [{"id": s.get("id"), "name": s.get("name"), "type": s.get("type")} for s in (manifest.get("datasources") or [])],
            "api_config_keys": sorted(api_cfgs.keys()),
            "datasets": [{"name": d.get("name"), "code": d.get("code"), "type": d.get("type")} for d in (manifest.get("datasets") or [])],
            "templates": [
                {"type": t, "name": x.get("name"), "code": x.get("code")}
                for t in ("reports", "dashboards", "documents", "portals", "web_sites")
                for x in (manifest.get(t) or [])
            ],
        }


@router.post("/packages/import")
def import_migration_package(payload: PackageImportPayload) -> dict[str, Any]:
    """解析 .rpkg.zip 跨环境迁移包并按名称/code 幂等导入数据源(数据库/API)、AI/系统API配置、模板、数据集、字典、离线地图与字体。"""
    from backend.services.smart_generator import save_ai_runtime_config

    if len(payload.content_base64) > 128 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="迁移包 Base64 载荷超过 128MB 安全上限")
    try:
        raw = base64.b64decode(payload.content_base64)
        zf = zipfile.ZipFile(io.BytesIO(raw), "r")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"迁移包不是有效的 ZIP 文件: {exc}") from exc

    with zf:
        total_uncomp = sum(info.file_size for info in zf.infolist())
        if total_uncomp > 256 * 1024 * 1024 or len(zf.infolist()) > 2000:
            raise HTTPException(status_code=400, detail="迁移包解压体积或文件数量超出安全上限")
        if "manifest.json" not in zf.namelist():
            raise HTTPException(status_code=400, detail="迁移包缺少 manifest.json")
        budget = [256 * 1024 * 1024]
        manifest = json.loads(_safe_zip_read(zf, "manifest.json", budget).decode("utf-8"))
        if manifest.get("format") != "report-rpkg":
            raise HTTPException(status_code=400, detail="无效的 .rpkg 迁移包格式")

        ts = now_iso()
        summary = {
            "datasources": 0, "api_configs": 0, "datasets": 0, "dictionaries": 0,
            "geo_maps": 0, "reports": 0, "dashboards": 0, "documents": 0, "portals": 0,
            "web_sites": 0, "upload_files": 0, "fonts": 0, "skipped": 0,
        }
        source_id_map: dict[int, int] = {}
        with get_meta_conn() as conn:
            # 1. 优先导入数据源（数据库 / REST API / 时序 / NoSQL）并构建 old_id -> new_id 映射
            if payload.import_datasources:
                for src in manifest.get("datasources") or []:
                    s_name = str(src.get("name") or "").strip()
                    s_type = str(src.get("type") or "sqlite").strip()
                    if not s_name:
                        continue
                    old_id = src.get("id")
                    raw_cfg = src.get("config")
                    if raw_cfg is None:
                        try:
                            raw_cfg = json.loads(src.get("config_json") or "{}")
                        except Exception:
                            raw_cfg = {}
                    existing = conn.execute(
                        "SELECT id, config_json FROM datasources WHERE name = ? AND type = ? ORDER BY id LIMIT 1",
                        (s_name, s_type),
                    ).fetchone()
                    if existing:
                        new_id = int(existing["id"])
                        if old_id is not None:
                            source_id_map[int(old_id)] = new_id
                        if not payload.overwrite:
                            summary["skipped"] += 1
                            continue
                        try:
                            prev_cfg = json.loads(existing["config_json"] or "{}")
                        except Exception:
                            prev_cfg = {}
                        enc_cfg = encrypt_sensitive_config(raw_cfg, prev_cfg)
                        conn.execute(
                            "UPDATE datasources SET config_json=?, description=?, updated_at=? WHERE id=?",
                            (json.dumps(enc_cfg, ensure_ascii=False), src.get("description", ""), ts, new_id),
                        )
                        summary["datasources"] += 1
                    else:
                        enc_cfg = encrypt_sensitive_config(raw_cfg)
                        cur = conn.execute(
                            "INSERT INTO datasources (name, type, config_json, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                            (s_name, s_type, json.dumps(enc_cfg, ensure_ascii=False), src.get("description", ""), ts, ts),
                        )
                        new_id = int(cur.lastrowid)
                        if old_id is not None:
                            source_id_map[int(old_id)] = new_id
                        summary["datasources"] += 1

            # 2. 同步导入非 AI 的系统 API 配置（SMTP / SSO / Webhook 等）
            imported_ai_cfg = None
            if payload.import_api_configs and isinstance(manifest.get("api_configs"), dict):
                for sk, sv in manifest["api_configs"].items():
                    if not sk or sk.endswith("_seed_ver") or sk.startswith("security."):
                        continue
                    if sk == "ai_config":
                        if isinstance(sv, dict):
                            imported_ai_cfg = sv
                        continue
                    exists_set = conn.execute("SELECT value_json FROM system_settings WHERE key = ?", (sk,)).fetchone()
                    if exists_set and not payload.overwrite:
                        summary["skipped"] += 1
                        continue
                    if isinstance(sv, (dict, list)):
                        prev_v = None
                        if exists_set:
                            try:
                                prev_v = json.loads(exists_set["value_json"] or "{}")
                            except Exception:
                                prev_v = None
                        val_str = json.dumps(encrypt_sensitive_config(sv, prev_v), ensure_ascii=False)
                    else:
                        val_str = str(sv)
                    conn.execute(
                        "INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                        (sk, val_str, ts),
                    )
                    summary["api_configs"] += 1
                    if sk == "ds_env_vars":
                        invalidate_ds_env_vars_cache()

            target_src_id = payload.datasource_id
            if target_src_id is not None:
                chk = conn.execute("SELECT id FROM datasources WHERE id = ?", (target_src_id,)).fetchone()
                if not chk:
                    target_src_id = None
            if target_src_id is None:
                default_src = conn.execute("SELECT id FROM datasources WHERE type = 'sqlite' ORDER BY id LIMIT 1").fetchone()
                target_src_id = default_src["id"] if default_src else None
            default_src_id = target_src_id

            for ds in manifest.get("datasets") or []:
                code = str(ds.get("code") or "").strip()
                if not code:
                    continue
                exists = conn.execute("SELECT id FROM datasets WHERE code = ?", (code,)).fetchone()
                if exists and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                mapped_src = source_id_map.get(int(ds["datasource_id"])) if ds.get("datasource_id") is not None else None
                ds_bind_id = None if ds.get("type") == "federated" else (payload.datasource_id or mapped_src or default_src_id)
                if exists:
                    conn.execute(
                        """
                        UPDATE datasets SET datasource_id=?, name=?, type=?, query_text=?, params_json=?, fields_json=?,
                            config_json=?, realtime_json=?, field_meta_json=?, model_json=?, updated_at=?
                        WHERE code=?
                        """,
                        (
                            ds_bind_id, ds.get("name", code), ds.get("type", "sql"), ds.get("query_text", ""),
                            ds.get("params_json", "[]"), ds.get("fields_json", "[]"),
                            ds.get("config_json", "{}"), ds.get("realtime_json", "{}"),
                            ds.get("field_meta_json", "{}"), ds.get("model_json", "{}"), ts, code,
                        ),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO datasets (
                            datasource_id, name, code, type, query_text, params_json, fields_json,
                            config_json, realtime_json, field_meta_json, model_json, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            ds_bind_id,
                            ds.get("name", code), code, ds.get("type", "sql"), ds.get("query_text", ""),
                            ds.get("params_json", "[]"), ds.get("fields_json", "[]"),
                            ds.get("config_json", "{}"), ds.get("realtime_json", "{}"),
                            ds.get("field_meta_json", "{}"), ds.get("model_json", "{}"), ts, ts,
                        ),
                    )
                summary["datasets"] += 1

            for dic in manifest.get("dictionaries") or []:
                code = str(dic.get("code") or "").strip()
                if not code:
                    continue
                exists = conn.execute("SELECT id FROM dictionaries WHERE code = ?", (code,)).fetchone()
                if exists and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                if exists:
                    conn.execute(
                        "UPDATE dictionaries SET name=?, type=?, items_json=?, sql_text=?, description=?, updated_at=? WHERE code=?",
                        (dic.get("name", code), dic.get("type", "static"), dic.get("items_json", "[]"), dic.get("sql_text", ""), dic.get("description", ""), ts, code),
                    )
                else:
                    conn.execute(
                        "INSERT INTO dictionaries (name, code, type, datasource_id, items_json, sql_text, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (dic.get("name", code), code, dic.get("type", "static"), default_src_id, dic.get("items_json", "[]"), dic.get("sql_text", ""), dic.get("description", ""), ts, ts),
                    )
                summary["dictionaries"] += 1

            for gm in manifest.get("geo_maps") or []:
                code = str(gm.get("code") or "").strip()
                if not code:
                    continue
                exists = conn.execute("SELECT id FROM geo_maps WHERE code = ?", (code,)).fetchone()
                if exists and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                if exists:
                    conn.execute("UPDATE geo_maps SET name=?, parent_code=?, geojson_text=? WHERE code=?", (gm.get("name", code), gm.get("parent_code", ""), gm.get("geojson_text", "{}"), code))
                else:
                    conn.execute("INSERT INTO geo_maps (name, code, parent_code, geojson_text, created_at) VALUES (?, ?, ?, ?, ?)", (gm.get("name", code), code, gm.get("parent_code", ""), gm.get("geojson_text", "{}"), ts))
                summary["geo_maps"] += 1

            for tbl in ("reports", "dashboards", "documents"):
                for tpl in manifest.get(tbl) or []:
                    code = str(tpl.get("code") or "").strip()
                    if not code:
                        continue
                    cfg_str = tpl.get("config_json") or json.dumps(tpl.get("config") or {}, ensure_ascii=False)
                    exists = conn.execute(f"SELECT id FROM {tbl} WHERE code = ?", (code,)).fetchone()
                    if exists and not payload.overwrite:
                        summary["skipped"] += 1
                        continue
                    if exists:
                        conn.execute(
                            f"UPDATE {tbl} SET name=?, category=?, description=?, config_json=?, deleted_at='', updated_at=? WHERE code=?",
                            (tpl.get("name", code), tpl.get("category", "general"), tpl.get("description", ""), cfg_str, ts, code),
                        )
                    else:
                        conn.execute(
                            f"INSERT INTO {tbl} (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                            (tpl.get("name", code), code, tpl.get("category", "general"), tpl.get("description", ""), cfg_str, ts, ts),
                        )
                    summary[tbl] += 1

            for p in manifest.get("portals") or []:
                code = str(p.get("code") or "").strip()
                if not code:
                    continue
                exists = conn.execute("SELECT id FROM portals WHERE code = ?", (code,)).fetchone()
                if exists and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                if exists:
                    conn.execute(
                        "UPDATE portals SET name=?, layout=?, nav_items_json=?, description=?, deleted_at='', updated_at=? WHERE code=?",
                        (p.get("name", code), p.get("layout", "sidebar"), p.get("nav_items_json", "[]"), p.get("description", ""), ts, code),
                    )
                else:
                    conn.execute(
                        "INSERT INTO portals (name, code, layout, nav_items_json, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (p.get("name", code), code, p.get("layout", "sidebar"), p.get("nav_items_json", "[]"), p.get("description", ""), ts, ts),
                    )
                summary["portals"] += 1

            for ws in manifest.get("web_sites") or []:
                code = str(ws.get("code") or "").strip()
                if not code:
                    continue
                cfg_str = ws.get("config_json") or json.dumps(ws.get("config") or {}, ensure_ascii=False)
                exists = conn.execute("SELECT id FROM web_sites WHERE code = ?", (code,)).fetchone()
                if exists and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                if exists:
                    conn.execute(
                        "UPDATE web_sites SET name=?, scene_code=?, status=?, description=?, config_json=?, deleted_at='', updated_at=? WHERE code=?",
                        (ws.get("name", code), ws.get("scene_code", get_default_scene_code()), ws.get("status", "published"), ws.get("description", ""), cfg_str, ts, code),
                    )
                else:
                    conn.execute(
                        "INSERT INTO web_sites (name, code, scene_code, status, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (ws.get("name", code), code, ws.get("scene_code", get_default_scene_code()), ws.get("status", "published"), ws.get("description", ""), cfg_str, ts, ts),
                    )
                summary["web_sites"] += 1

            up_dir = get_uploads_dir()
            up_dir.mkdir(parents=True, exist_ok=True)
            _SAFE_IMPORT_MIME = {
                ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
                ".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon", ".svg": "image/svg+xml",
                ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".csv": "text/csv",
                ".txt": "text/plain", ".json": "application/json", ".zip": "application/zip",
            }
            for uf in manifest.get("upload_files") or []:
                uid = str(uf.get("id") or "").strip()
                sp = Path(str(uf.get("storage_path") or "")).name
                ext_u = Path(sp).suffix.lower()
                if not uid or not sp or ext_u not in _SAFE_IMPORT_MIME:
                    summary["skipped"] += 1
                    continue
                arc = f"uploads/{sp}"
                if arc not in zf.namelist():
                    continue
                exists = conn.execute("SELECT id FROM upload_files WHERE id = ?", (uid,)).fetchone()
                dest_fp = up_dir / sp
                if exists and dest_fp.is_file() and not payload.overwrite:
                    summary["skipped"] += 1
                    continue
                dest_fp.write_bytes(_safe_zip_read(zf, arc, budget))
                if not exists:
                    conn.execute(
                        "INSERT INTO upload_files (id, filename, content_type, size_bytes, storage_path, uploader, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (
                            uid,
                            str(uf.get("filename") or sp),
                            _SAFE_IMPORT_MIME[ext_u],
                            int(uf.get("size_bytes") or dest_fp.stat().st_size),
                            sp,
                            str(uf.get("uploader") or "rpkg_import"),
                            str(uf.get("created_at") or ts),
                        ),
                    )
                summary["upload_files"] += 1

        # 恢复 AI 模型与 API 运行配置（跨机自动按本机密钥重新静态加密并热生效）
        if imported_ai_cfg is not None:
            has_existing_ai = False
            with get_meta_conn() as _aconn:
                has_existing_ai = _aconn.execute("SELECT 1 FROM system_settings WHERE key = 'ai_config'").fetchone() is not None
            if payload.overwrite or not has_existing_ai:
                save_ai_runtime_config(imported_ai_cfg)
                summary["api_configs"] += 1
            else:
                summary["skipped"] += 1

        # 恢复内嵌字体
        fdir = get_data_dir() / "fonts"
        for name in zf.namelist():
            if name.startswith("fonts/") and not name.endswith("/"):
                fdir.mkdir(parents=True, exist_ok=True)
                safe_fn = Path(name).name
                if Path(safe_fn).suffix.lower() in (".ttf", ".otf", ".woff2", ".ttc"):
                    (fdir / safe_fn).write_bytes(_safe_zip_read(zf, name, budget))
                    summary["fonts"] += 1

    query_cache.invalidate_prefix()
    return {"ok": True, "summary": summary}


# ======================== 使用说明书单源同步导出（HTML 离线版 / 原生矢量中文 PDF 版） ========================


def _parse_manual_html_to_blocks(html_fragment: str, assets_dir: Path | None = None) -> list[dict[str, Any]]:
    """将说明书单章 HTML 片段（含真机截图 figure/img、步骤条、提示框、代码块、FAQ 与表格）转为 document_export 可渲染 blocks。"""
    from html.parser import HTMLParser

    blocks: list[dict[str, Any]] = []

    class _ManualParser(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.in_svg = 0
            self.cur_tag = ""
            self.cur_buf: list[str] = []
            self.in_table = False
            self.cur_row: list[str] = []
            self.cur_cell: list[str] = []
            self.in_cell = False
            self.table_headers: list[str] = []
            self.table_rows: list[list[str]] = []
            self.in_thead = False
            self.step_num = ""
            self.in_step_num = False
            self.in_step_title = False
            self.step_title_buf: list[str] = []
            self.in_step_desc = False
            self.step_desc_buf: list[str] = []
            self.pending_img_src = ""
            self.pending_img_alt = ""
            self.pending_img_kind = "full"
            self.in_figcaption = False
            self.figcaption_buf: list[str] = []
            self.code_lang = "CODE"
            self.in_widget_name = False
            self.widget_name_buf: list[str] = []
            self.in_widget_code = False
            self.widget_code_buf: list[str] = []
            self.in_wcard_head = False
            self.wcard_head_title: list[str] = []
            self.wcard_head_code: list[str] = []
            self.in_wcard_strong = False
            self.in_wcard_tag = False
            self.in_div_para = False
            self.div_para_buf: list[str] = []
            self.in_lead = False
            self.lead_buf: list[str] = []
            self.in_review = False
            self.review_items: list[str] = []
            self.review_comment: list[str] = []
            self.in_review_li = False
            self.review_li_buf: list[str] = []
            self.in_review_comment = False

        def _flush_img(self, caption: str) -> None:
            if not self.pending_img_src:
                return
            src = self.pending_img_src
            cap = (caption or self.pending_img_alt or "系统界面截图").replace("（点击图片可放大查看细节）", "").strip()
            kind = self.pending_img_kind
            self.pending_img_src = ""
            self.pending_img_alt = ""
            self.pending_img_kind = "full"
            data_url = ""
            if src.startswith("data:image/jpeg;base64,"):
                data_url = src
            elif assets_dir and "/manual_assets/" in src:
                fn = Path(src.split("?", 1)[0]).name
                fp = assets_dir / fn
                if fp.exists() and fp.is_file():
                    data_url = "data:image/jpeg;base64," + base64.b64encode(fp.read_bytes()).decode("ascii")
            if data_url:
                st_img: dict[str, Any] = {"url": data_url}
                if kind == "widget":
                    st_img["maxWidthRatio"] = 0.62
                    st_img["maxHeightPt"] = 185.0
                elif kind == "step":
                    st_img["maxWidthRatio"] = 0.80
                    st_img["maxHeightPt"] = 215.0
                else:
                    st_img["maxWidthRatio"] = 0.94
                    st_img["maxHeightPt"] = 265.0
                blocks.append({
                    "type": "chart",
                    "chartType": "image",
                    "title": cap,
                    "style": st_img,
                })

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            amap = dict(attrs)
            cls = amap.get("class") or ""
            if tag == "svg":
                self.in_svg += 1
                return
            if self.in_svg:
                return
            if tag == "figure" and "widget-shot" in cls:
                self.pending_img_kind = "widget"
                return
            if tag == "figure" and "step-shot" in cls:
                self.pending_img_kind = "step"
                return
            if tag == "div" and "widget-card-head" in cls:
                self.in_wcard_head = True
                self.wcard_head_title = []
                self.wcard_head_code = []
                return
            if self.in_wcard_head:
                if tag == "strong":
                    self.in_wcard_strong = True
                elif "widget-type-tag" in cls:
                    self.in_wcard_tag = True
                return
            if tag == "img":
                self.pending_img_src = str(amap.get("src") or "")
                self.pending_img_alt = str(amap.get("alt") or "")
                return
            if tag == "figcaption":
                self.in_figcaption = True
                self.figcaption_buf = []
                return
            if tag == "table":
                self.in_table = True
                self.table_headers = []
                self.table_rows = []
            elif self.in_table and tag == "thead":
                self.in_thead = True
            elif self.in_table and tag == "tr":
                self.cur_row = []
            elif self.in_table and tag in ("th", "td"):
                self.in_cell = True
                self.cur_cell = []
            elif "step-num" in cls:
                self.in_step_num = True
                self.step_num = ""
            elif "step-title" in cls:
                self.in_step_title = True
                self.step_title_buf = []
            elif "step-desc" in cls:
                self.in_step_desc = True
                self.step_desc_buf = []
            elif "widget-name" in cls:
                self.in_widget_name = True
                self.widget_name_buf = []
            elif "widget-code" in cls:
                self.in_widget_code = True
                self.widget_code_buf = []
            elif tag == "div" and "lead-card" in cls:
                self.in_lead = True
                self.lead_buf = []
                return
            elif tag == "section" and "review-box" in cls:
                self.in_review = True
                self.review_items = []
                self.review_comment = []
                return
            elif self.in_review and tag == "li":
                self.in_review_li = True
                self.review_li_buf = []
                return
            elif self.in_review and "review-comment" in cls:
                self.in_review_comment = True
                return
            elif tag == "div" and any(k in cls for k in ("widget-desc", "widget-meta", "faq-body")):
                self.in_div_para = True
                self.div_para_buf = []
            elif tag in ("h2", "h3", "h4", "p", "li", "pre", "summary") and not self.in_table:
                self.cur_tag = tag
                self.cur_buf = []

        def handle_endtag(self, tag: str) -> None:
            if tag == "svg":
                self.in_svg = max(0, self.in_svg - 1)
                return
            if self.in_svg:
                return
            if tag == "figcaption" and self.in_figcaption:
                self.in_figcaption = False
                self._flush_img("".join(self.figcaption_buf).strip())
                return
            if tag == "figure" and self.pending_img_src:
                self._flush_img("")
                return
            if self.in_wcard_head:
                if tag == "strong":
                    self.in_wcard_strong = False
                elif tag in ("span", "code") and self.in_wcard_tag:
                    self.in_wcard_tag = False
                elif tag == "div":
                    self.in_wcard_head = False
                    wt = " ".join("".join(self.wcard_head_title).split())
                    wc = " ".join("".join(self.wcard_head_code).split())
                    if wt or wc:
                        blocks.append({"type": "heading", "level": 4, "align": "left", "text": f"{wt}  [{wc}]" if wc else wt})
                return
            if self.in_table:
                if tag in ("th", "td") and self.in_cell:
                    self.cur_row.append("".join(self.cur_cell).strip())
                    self.in_cell = False
                elif tag == "tr" and self.cur_row:
                    if self.in_thead and not self.table_headers:
                        self.table_headers = list(self.cur_row)
                    else:
                        self.table_rows.append(list(self.cur_row))
                    self.cur_row = []
                elif tag == "thead":
                    self.in_thead = False
                elif tag == "table":
                    if self.table_headers or self.table_rows:
                        cols = self.table_headers or (self.table_rows[0] if self.table_rows else [])
                        rows = self.table_rows if self.table_headers else self.table_rows[1:]
                        blocks.append({"type": "table", "title": "", "columns": cols, "rows": rows})
                    self.in_table = False
                return
            if tag == "div" and self.in_lead:
                self.in_lead = False
                ltxt = " ".join("".join(self.lead_buf).split()).replace("本节导读 · 核心定位", "").strip()
                if ltxt:
                    blocks.append({"type": "callout", "variant": "lead", "title": "本节导读 · 核心定位", "text": ltxt})
                return
            if self.in_review:
                if tag == "li" and self.in_review_li:
                    self.in_review_li = False
                    li_s = " ".join("".join(self.review_li_buf).split())
                    if li_s:
                        self.review_items.append(f"• {li_s}")
                    return
                if tag == "div" and self.in_review_comment:
                    self.in_review_comment = False
                    return
                if tag == "section":
                    self.in_review = False
                    lines_rv = list(self.review_items)
                    comm_s = " ".join("".join(self.review_comment).split())
                    if comm_s:
                        lines_rv.append(comm_s)
                    if lines_rv:
                        blocks.append({"type": "callout", "variant": "review", "title": "本节总结归纳与最佳实践评述", "text": "\n".join(lines_rv)})
                    return
                return
            if tag == "span" and self.in_step_num:
                self.in_step_num = False
            elif tag == "div" and self.in_step_title:
                self.in_step_title = False
            elif tag == "div" and self.in_step_desc:
                self.in_step_desc = False
                st = "".join(self.step_title_buf).strip()
                sd = "".join(self.step_desc_buf).strip()
                prefix = f"步骤 {self.step_num} · " if self.step_num else ""
                if st or sd:
                    blocks.append({"type": "paragraph", "align": "left", "text": f"【{prefix}{st}】{sd}"})
            elif tag == "span" and self.in_widget_name:
                self.in_widget_name = False
            elif tag == "code" and self.in_widget_code:
                self.in_widget_code = False
                wn = " ".join("".join(self.widget_name_buf).split())
                wc = " ".join("".join(self.widget_code_buf).split())
                if wn or wc:
                    blocks.append({"type": "heading", "level": 4, "align": "left", "text": f"{wn}  [{wc}]" if wc else wn})
            elif tag == "div" and self.in_div_para:
                self.in_div_para = False
                txt_d = " ".join("".join(self.div_para_buf).split())
                if txt_d:
                    blocks.append({"type": "paragraph", "align": "left", "text": txt_d})
            elif tag == self.cur_tag:
                txt = " ".join("".join(self.cur_buf).split()) if tag != "pre" else "".join(self.cur_buf).strip()
                self.cur_tag = ""
                if not txt:
                    return
                if tag == "h2":
                    blocks.append({"type": "heading", "level": 3, "align": "left", "text": txt})
                elif tag in ("h3", "h4"):
                    blocks.append({"type": "heading", "level": 4, "align": "left", "text": txt})
                elif tag == "summary":
                    blocks.append({"type": "paragraph", "align": "left", "text": txt if txt.startswith("Q") else f"Q：{txt}"})
                elif tag == "li":
                    blocks.append({"type": "paragraph", "align": "left", "text": f"• {txt}"})
                elif tag == "pre":
                    blocks.append({"type": "code", "lang": "EXAMPLE", "code": txt})
                else:
                    blocks.append({"type": "paragraph", "align": "left", "text": txt})

        def handle_data(self, data: str) -> None:
            if self.in_svg:
                return
            if self.in_wcard_head:
                if self.in_wcard_strong:
                    self.wcard_head_title.append(data)
                elif self.in_wcard_tag:
                    self.wcard_head_code.append(data)
                return
            if self.in_lead:
                self.lead_buf.append(data)
                return
            if self.in_review:
                if self.in_review_li:
                    self.review_li_buf.append(data)
                elif self.in_review_comment:
                    self.review_comment.append(data)
                return
            if self.in_figcaption:
                self.figcaption_buf.append(data)
            elif self.in_cell:
                self.cur_cell.append(data)
            elif self.in_step_num:
                self.step_num += data.strip()
            elif self.in_step_title:
                self.step_title_buf.append(data)
            elif self.in_step_desc:
                self.step_desc_buf.append(data)
            elif self.in_widget_name:
                self.widget_name_buf.append(data)
            elif self.in_widget_code:
                self.widget_code_buf.append(data)
            elif self.in_div_para:
                self.div_para_buf.append(data)
            elif self.cur_tag:
                self.cur_buf.append(data)

    parser = _ManualParser()
    parser.feed(html_fragment or "")
    parser._flush_img("")
    return blocks


@router.get("/help/download")
def download_user_manual(format: str = Query("html", pattern="^(html|pdf)$")) -> Response:
    """从网站独立下载最新使用说明书（带基于文件指纹的磁盘缓存：二次下载 < 30ms；HTML 内联 Base64；PDF 零越界 A4）。"""
    import hashlib as _hl

    fe_dir = Path(__file__).resolve().parent.parent.parent / "frontend"
    help_path = fe_dir / "help.html"
    data_path = fe_dir / "manual_data.json"
    assets_dir = fe_dir / "manual_assets"
    if not help_path.exists():
        raise HTTPException(status_code=404, detail="使用说明书文件不存在")

    # 计算内容指纹（help.html + manual_data.json + routes.py + document_export.py + manual_assets）
    fp_parts: list[str] = [f"fmt={format}"]
    for p_chk in (
        help_path,
        data_path,
        Path(__file__).resolve(),
        Path(__file__).resolve().parent.parent / "services" / "document_export.py",
    ):
        if p_chk.exists():
            st = p_chk.stat()
            fp_parts.append(f"{p_chk.name}:{st.st_mtime_ns}:{st.st_size}")
    if assets_dir.exists():
        jpgs = list(assets_dir.glob("*.jpg"))
        max_mt = max((p.stat().st_mtime_ns for p in jpgs), default=0)
        fp_parts.append(f"assets:{len(jpgs)}:{max_mt}")
    fp_hash = _hl.sha256("|".join(fp_parts).encode("utf-8")).hexdigest()[:16]

    cache_dir = Path(__file__).resolve().parent.parent.parent / "data" / "manual_cache"
    cache_file = cache_dir / f"manual_{format}_{fp_hash}.cache"
    media_t = "text/html; charset=utf-8" if format == "html" else "application/pdf"
    dl_fname = quote("Report_使用说明书_v20.2_A4.html" if format == "html" else "Report_使用说明书_v20.2_A4.pdf")
    if cache_file.exists() and cache_file.stat().st_size > 1000:
        return Response(
            content=cache_file.read_bytes(),
            media_type=media_t,
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{dl_fname}",
                "X-Manual-Cache": "HIT",
            },
        )

    raw_html = help_path.read_text(encoding="utf-8")

    # 读取单一真源 manual_data.json（若不存在则回退到 help.html 内嵌 JSON）
    if data_path.exists():
        groups = json.loads(data_path.read_text(encoding="utf-8"))
    else:
        m = re.search(r'<script[^>]*id="manualDataJson"[^>]*>(.*?)</script>', raw_html, re.DOTALL)
        if not m:
            raise HTTPException(status_code=500, detail="说明书单一真源 manual_data.json 缺失")
        groups = json.loads(m.group(1))

    if format == "html":
        # 将 manual_data.json 与全部 /static/manual_assets/*.jpg 自动内联为 Base64，确保下载后全离线零依赖打开
        inline_json = json.dumps(groups, ensure_ascii=False).replace("</script>", "<\\/script>")
        if assets_dir.exists():
            def _embed_asset(match: re.Match[str]) -> str:
                fn = match.group(1)
                fp = assets_dir / fn
                if fp.exists() and fp.is_file():
                    b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
                    return f"data:image/jpeg;base64,{b64}"
                return match.group(0)
            inline_json = re.sub(r"/static/manual_assets/([a-zA-Z0-9_.\-]+\.jpg)", _embed_asset, inline_json)
        offline_html = re.sub(
            r'(<script[^>]*id="manualDataJson"[^>]*>).*?(</script>)',
            lambda mm: mm.group(1) + inline_json + mm.group(2),
            raw_html,
            count=1,
            flags=re.DOTALL,
        )
        html_bytes = offline_html.encode("utf-8")
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            for old_f in cache_dir.glob("manual_html_*.cache"):
                if old_f != cache_file:
                    old_f.unlink(missing_ok=True)
            cache_file.write_bytes(html_bytes)
        except Exception:
            pass
        return Response(
            content=html_bytes,
            media_type="text/html; charset=utf-8",
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{dl_fname}",
                "X-Manual-Cache": "MISS",
            },
        )

    group_cn = {
        "cat.intro": "一、项目背景、研发目的与产品特征",
        "cat.start": "二、快速入门与架构",
        "cat.quickstart": "二、快速开始",
        "cat.workspace": "三、模板工作台与两级场景治理",
        "cat.data": "四、数据中心、时序高频采集与自然语言建模",
        "cat.datacenter": "四、数据中心、时序高频采集与自然语言建模",
        "cat.sheet": "五、表单设计器（类 Excel / WPS）",
        "cat.screen": "六、BI 大屏、GIS 空间地图、Qt 交互控件与实战教学",
        "cat.doc": "七、文档设计器（类 Word / WPS + 151 种矢量形状）",
        "cat.website": "八、快速建站与 100% 离线门户打包发布",
        "cat.preview": "九、四端适配运行预览、批量输出与外链安全",
        "cat.ops": "十、运维调度、边缘断网同步与企业级安全治理",
        "cat.ai": "十一、AI 控制台（≥50 人并发隔离）与 DeepSeek Harness",
        "cat.dev": "十二、标准 MCP Server（61 工具）、集成开发与故障排查",
        "cat.industry": "十三、14 大应用场景示范库（62 语义数据集 · 168 套大屏与全套报表文档）",
        "cat.summary": "十四、项目总结与展望",
    }
    gen_ts = now_iso().replace("T", " ")[:16]
    total_ch = sum(len(g.get("items") or []) for g in groups)
    img_cnt = len(list(assets_dir.glob("*.jpg"))) if assets_dir.exists() else 150
    toc_lines: list[str] = []
    for grp in groups:
        g_title = group_cn.get(grp.get("titleKey", ""), grp.get("id", ""))
        toc_lines.append(g_title)
        for it in grp.get("items") or []:
            toc_lines.append(f"  {it.get('title', '')}")

    pdf_blocks: list[dict[str, Any]] = [
        {
            "type": "cover_page",
            "title": "Report 报表 · BI大屏 · 动态文档 · 快速建站平台 使用说明书",
            "subtitle": f"版本 v22.6（标准 A4 打印版） | 共 {len(groups)} 章 {total_ch} 节 · {img_cnt} 张真机实景图",
            "highlights": [
                "快速建站与 100% 离线 ZIP 打包发布（v22.6）：按场景 3 秒一键建站、12 套主题与 12 种布局、全布局三重左栏调出、多级目录字号阶梯与断网独立运行",
                "9 款 Office/WPS 补缺图表全离线导出 + 8 大类 151 种三端共享矢量形状（高密度 6/8 列小图标面板、DOCX 原生可编辑形状与 PDF 真矢量输出）",
                "全新专业 AI 控制台 + DeepSeek V3/R1 Agent Harness + ≥50 人独立并发隔离引擎（五向缩放/分屏/指令排队/实时 Steer 插入/独立 ai_history.db，60 人压测 0 冲突）",
                "标准 MCP Server v22.3.0（16 模块 61 工具 / 11 资源 / 6 模板 / 6 Prompts / 9 项高危二次确认护栏），全面覆盖表单/大屏/文档/网站全链路自动化操控",
                "企业级全离线安全底座：7 套示范库、14 大应用场景 × 177+ 套大屏（全平台 111 种组件 100% >= 4 次真实覆盖）、时序高频采集与边缘断网同步、A4 矢量导出",
            ],
            "meta": [
                "适用读者：业务分析人员 · 报表/大屏/文档/网站制作人员 · 系统管理员 · 集成开发工程师",
                f"纸张规格：标准 A4 纵向（210mm × 297mm） | 更新日期：{gen_ts} | 全离线图文版",
            ],
        },
        {"type": "toc_preview", "title": f"目  录（共 {len(groups)} 章 · {total_ch} 节）", "items": toc_lines},
        {"type": "pagebreak"},
    ]
    for grp_idx, grp in enumerate(groups):
        if grp_idx > 0:
            pdf_blocks.append({"type": "pagebreak"})
        g_title = group_cn.get(grp.get("titleKey", ""), grp.get("id", ""))
        ch_cnt = len(grp.get("items") or [])
        pdf_blocks.append({"type": "part_banner", "title": g_title, "subtitle": f"本章共 {ch_cnt} 节"})
        for item in grp.get("items") or []:
            pdf_blocks.append({"type": "heading", "level": 2, "align": "left", "text": item.get("title", "")})
            meta_line = f"菜单路径：{item.get('path', '—')}  |  适用角色：{item.get('role', '—')}  |  参考阅读：{item.get('time', '—')}"
            pdf_blocks.append({"type": "paragraph", "align": "left", "text": meta_line})
            pdf_blocks.extend(_parse_manual_html_to_blocks(item.get("html", ""), assets_dir=assets_dir))
            pdf_blocks.append({"type": "divider"})

    doc_rendered = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "orientation": "portrait",
            "marginMm": 18,
            "marginTopMm": 18,
            "marginBottomMm": 18,
            "marginLeftMm": 20,
            "marginRightMm": 16,
            "differentFirstPage": True,
            "headerText": "Report 平台使用说明书 (v20.2 · A4 打印版)",
            "footerText": "第 &P 页 / 共 &N 页",
            "watermarkText": "",
        },
        "blocks": pdf_blocks,
    }
    pdf_bytes = export_document_to_pdf(doc_rendered, title="Report 平台使用说明书 (v20.2 · A4 打印版)")
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        for old_f in cache_dir.glob("manual_pdf_*.cache"):
            if old_f != cache_file:
                old_f.unlink(missing_ok=True)
        cache_file.write_bytes(pdf_bytes)
    except Exception:
        pass
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{dl_fname}",
            "X-Manual-Cache": "MISS",
        },
    )


# ======================== 场景 - 模板两级目录管理 API ========================


@router.get("/config/runtime")
def get_runtime_config_endpoint() -> dict[str, Any]:
    """返回当前生效的 Workspace 与 Scene 运行时配置（来源于 config.py 与启动参数/环境变量覆盖）。"""
    return get_runtime_config()


@router.get("/scenes")
def list_scenes() -> list[dict[str, Any]]:
    """返回全站所有一级业务场景及其下表单/大屏/文档/门户实时计数。"""
    def_sc = get_default_scene_code()
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM scenes ORDER BY sort_order ASC, id ASC").fetchall()
        counts: dict[str, dict[str, int]] = {}
        for tbl, key in (
            ("reports", "report_count"),
            ("dashboards", "dashboard_count"),
            ("documents", "document_count"),
            ("portals", "portal_count"),
        ):
            for cr in conn.execute(f"SELECT COALESCE(NULLIF(scene_code, ''), ?) AS sc, COUNT(*) AS cnt FROM {tbl} WHERE deleted_at = '' GROUP BY sc", (def_sc,)).fetchall():
                sc = str(cr["sc"])
                counts.setdefault(sc, {"report_count": 0, "dashboard_count": 0, "document_count": 0, "portal_count": 0})
                counts[sc][key] = int(cr["cnt"])
    out: list[dict[str, Any]] = []
    for r in rows:
        sc = str(r["code"])
        c = counts.get(sc, {"report_count": 0, "dashboard_count": 0, "document_count": 0, "portal_count": 0})
        total = c["report_count"] + c["dashboard_count"] + c["document_count"] + c["portal_count"]
        out.append({
            "id": r["id"],
            "code": sc,
            "name": r["name"],
            "description": r["description"] or "",
            "sort_order": int(r["sort_order"] or 100),
            "report_count": c["report_count"],
            "dashboard_count": c["dashboard_count"],
            "document_count": c["document_count"],
            "portal_count": c["portal_count"],
            "total_count": total,
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        })
    return out


@router.post("/scenes")
def create_scene(payload: ScenePayload) -> dict[str, Any]:
    """新建一级业务场景。"""
    ts = now_iso()
    code = payload.code.strip()
    if not re.match(r"^[a-zA-Z0-9_\-]{2,64}$", code):
        raise HTTPException(status_code=400, detail="场景编码仅支持 2~64 位字母、数字、下划线与连字符")
    with get_meta_conn() as conn:
        try:
            cur = conn.execute(
                "INSERT INTO scenes (code, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (code, payload.name.strip(), payload.description.strip(), int(payload.sort_order or 100), ts, ts),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail=f"场景编码 '{code}' 已存在") from exc
        row = conn.execute("SELECT * FROM scenes WHERE id = ?", (cur.lastrowid,)).fetchone()
    return {
        "id": row["id"], "code": row["code"], "name": row["name"],
        "description": row["description"] or "", "sort_order": int(row["sort_order"] or 100),
        "report_count": 0, "dashboard_count": 0, "document_count": 0, "portal_count": 0, "total_count": 0,
    }


@router.put("/scenes/{scene_id}")
def update_scene(scene_id: int, payload: ScenePayload) -> dict[str, Any]:
    """更新一级业务场景名称、描述与排序。"""
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM scenes WHERE id = ?", (scene_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="场景不存在")
        conn.execute(
            "UPDATE scenes SET name = ?, description = ?, sort_order = ?, updated_at = ? WHERE id = ?",
            (payload.name.strip(), payload.description.strip(), int(payload.sort_order or 100), ts, scene_id),
        )
        updated = conn.execute("SELECT * FROM scenes WHERE id = ?", (scene_id,)).fetchone()
    return {
        "id": updated["id"], "code": updated["code"], "name": updated["name"],
        "description": updated["description"] or "", "sort_order": int(updated["sort_order"] or 100),
    }


@router.delete("/scenes/{scene_id}")
def delete_scene(scene_id: int) -> dict[str, Any]:
    """删除非受保护业务场景，并将该场景下所有模板安全迁移回 config.py 配置的默认场景。"""
    def_sc = get_default_scene_code()
    protected = get_protected_scene_codes()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM scenes WHERE id = ?", (scene_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="场景不存在")
        sc = str(row["code"])
        if sc in protected:
            raise HTTPException(status_code=400, detail=f"受保护默认场景「{row['name']}」不可删除")
        moved = 0
        for tbl in ("reports", "dashboards", "documents", "portals", "datasets"):
            cur = conn.execute(f"UPDATE {tbl} SET scene_code = ? WHERE scene_code = ?", (def_sc, sc))
            moved += cur.rowcount
        conn.execute("DELETE FROM scenes WHERE id = ?", (scene_id,))
    return {"ok": True, "deleted_code": sc, "migrated_assets": moved}


@router.patch("/assets/{asset_type}/{asset_id}/scene")
def move_asset_scene(asset_type: str, asset_id: int, payload: SceneMovePayload) -> dict[str, Any]:
    """将指定表单/大屏/文档/门户模板调整归属至目标场景。"""
    from backend.services.auth_service import check_resource_acl

    tbl_map = {"report": "reports", "reports": "reports", "dashboard": "dashboards", "dashboards": "dashboards", "document": "documents", "documents": "documents", "portal": "portals", "portals": "portals"}
    acl_map = {"reports": "report", "dashboards": "dashboard", "documents": "document", "portals": "portal"}
    tbl = tbl_map.get(asset_type.lower())
    if not tbl:
        raise HTTPException(status_code=400, detail=f"不支持的资产类型: {asset_type}")
    sc = payload.scene_code.strip()
    with get_meta_conn() as conn:
        if not conn.execute("SELECT id FROM scenes WHERE code = ?", (sc,)).fetchone():
            raise HTTPException(status_code=404, detail=f"目标场景 '{sc}' 不存在")
        existing = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (asset_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="模板不存在")
        _assert_saas_ownership(existing)
        if not check_resource_acl(acl_map[tbl], asset_id, "edit"):
            raise HTTPException(status_code=403, detail="无权修改该模板归属场景")
        conn.execute(f"UPDATE {tbl} SET scene_code = ?, updated_at = ? WHERE id = ?", (sc, now_iso(), asset_id))
    return {"ok": True, "asset_type": asset_type, "asset_id": asset_id, "scene_code": sc}


# 挂载独立拆分的安全合规（登出/续期/嵌入票据/ACL/RLS）、文件树与企业级子路由
from backend.api.security_ai_routes import security_ai_router  # noqa: E402
from backend.api.enterprise_routes import enterprise_router  # noqa: E402
from backend.api.fs_routes import fs_router  # noqa: E402
from backend.api.action_routes import action_router  # noqa: E402
from backend.api.v20_routes import v20_router
from backend.api.web_site_routes import web_site_router  # noqa: E402
from backend.db import get_meta_storage_info  # noqa: E402

router.include_router(fs_router)
router.include_router(security_ai_router)
router.include_router(enterprise_router)
router.include_router(action_router)
router.include_router(v20_router)
router.include_router(web_site_router)
