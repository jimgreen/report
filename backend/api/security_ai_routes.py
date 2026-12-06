"""安全合规（登出/续期/嵌入票据/ACL/RLS）与 Chat2BI 独立子路由模块。"""

from __future__ import annotations

import asyncio
import json
import secrets
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.config import get_default_scene_code
from backend.db import get_meta_conn, now_iso
from backend.services.auth_service import (
    check_resource_acl,
    consume_embed_ticket,
    get_current_user_ctx,
    get_secret_security_status,
    issue_embed_ticket,
    revoke_session,
    sign_session,
    verify_session,
)
from backend.services.cache_service import query_cache
from backend.services.photo_deconstruct import (
    deconstruct_photo_to_dashboard,
    preview_photo_deconstruct,
)
from backend.services.smart_generator import (
    ai_analyze_document_context,
    ai_auto_create_table_and_dataset,
    ai_generate_from_screenshot,
    ai_generate_template_plan,
    ai_refine_template,
    chat2bi_analyze,
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
    generate_smart_suite,
    get_ai_runtime_config,
    save_ai_runtime_config,
    test_ai_runtime_config,
)

security_ai_router = APIRouter(tags=["Security & Chat2BI"])


class EmbedTicketIssuePayload(BaseModel):
    target_type: str = Field(default="report", max_length=32)
    target_id: int = Field(default=0, ge=0)
    params: dict[str, Any] = Field(default_factory=dict)
    ttl_sec: int = Field(default=300, ge=30, le=86400)
    max_uses: int = Field(default=1, ge=1, le=100)
    role: str | None = Field(default=None, max_length=32)
    username: str | None = Field(default=None, max_length=64)
    tenant_id: str | None = Field(default=None, max_length=64)


class EmbedTicketExchangePayload(BaseModel):
    ticket: str = Field(..., min_length=6, max_length=256)


class ResourceAclPayload(BaseModel):
    resource_type: str = Field(..., pattern="^(report|dashboard|document|portal)$")
    resource_id: int = Field(..., ge=1)
    principal_type: str = Field(..., pattern="^(user|role|tenant)$")
    principal_id: str = Field(..., min_length=1, max_length=80)
    permission: str = Field(default="view", pattern="^(view|export|edit|deny)$")


class DatasetRlsRulePayload(BaseModel):
    dataset_code: str = Field(..., min_length=1, max_length=120)
    role_match: str = Field(default="*", max_length=120)
    field_name: str = Field(..., min_length=1, max_length=120)
    operator: str = Field(default="=", pattern="^(=|!=|in|not_in|contains|startswith)$")
    value_expr: str = Field(..., min_length=1, max_length=256)
    enabled: bool = True
    description: str = Field(default="", max_length=240)


class Chat2BiPayload(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    dataset_code: str | None = Field(default=None, max_length=120)
    limit: int = Field(default=500, ge=10, le=2000)


class Chat2BiPinPayload(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    dataset_code: str | None = Field(default=None, max_length=120)
    dashboard_id: int | None = Field(default=None, ge=1)
    dashboard_name: str | None = Field(default=None, max_length=120)


# ======================== 1. 会话吊销、续期、安全态势与嵌入票据 ========================


@security_ai_router.get("/security/status")
def get_security_status() -> dict[str, Any]:
    """返回当前密钥配置、运行模式与令牌有效期态势。"""
    return get_secret_security_status()


@security_ai_router.post("/auth/logout")
def logout_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """主动吊销当前 V2 会话令牌，使该令牌立即失效。"""
    token = (authorization or "").replace("Bearer ", "").strip()
    revoked = revoke_session(token)
    return {"ok": True, "revoked": revoked}


@security_ai_router.post("/auth/refresh")
def refresh_session_token(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    """刷新当前有效会话令牌（签发新 V2 令牌并吊销旧令牌）。"""
    token = (authorization or "").replace("Bearer ", "").strip()
    sess = verify_session(token)
    if not sess:
        raise HTTPException(status_code=401, detail="当前令牌无效或已过期")
    if sess.get("scope"):
        raise HTTPException(status_code=403, detail="嵌入受限作用域令牌禁止续期刷新")
    new_tok = sign_session(sess["username"], sess["role"], sess.get("tenant_id", "default"))
    revoke_session(token)
    return {
        "username": sess["username"],
        "role": sess["role"],
        "tenant_id": sess.get("tenant_id", "default"),
        "token": new_tok,
    }


@security_ai_router.post("/auth/embed-ticket")
def create_embed_ticket(payload: EmbedTicketIssuePayload) -> dict[str, Any]:
    """签发一次性/限次短效嵌入免登票据，避免长期 Token 暴露在 iframe URL 中。"""
    ctx = get_current_user_ctx()
    cur_role = str(ctx.get("role") or "viewer")
    cur_user = str(ctx.get("username") or "guest")
    cur_tenant = str(ctx.get("tenant_id") or "default")
    role_rank = {"viewer": 1, "designer": 2, "dba": 2, "admin": 3}
    req_role = str(payload.role or ("viewer" if cur_role == "admin" else cur_role)).strip().lower()
    if req_role not in role_rank:
        raise HTTPException(status_code=400, detail="嵌入票据角色非法")
    if cur_role != "admin":
        if payload.username and payload.username != cur_user:
            raise HTTPException(status_code=403, detail="非管理员禁止为其他用户签发嵌入票据")
        if payload.tenant_id and payload.tenant_id != cur_tenant:
            raise HTTPException(status_code=403, detail="非管理员禁止跨租户签发嵌入票据")
        if req_role not in ("viewer", "designer") or role_rank.get(req_role, 99) > role_rank.get(cur_role, 1):
            raise HTTPException(status_code=403, detail="禁止签发高于当前角色或特权角色的嵌入票据")
    if payload.target_type and payload.target_id:
        if not check_resource_acl(str(payload.target_type), int(payload.target_id), "view"):
            raise HTTPException(status_code=403, detail="无权为该受限资源签发嵌入免登票据")
    uname = payload.username or cur_user
    role = req_role
    tenant_id = (payload.tenant_id or cur_tenant) if cur_role == "admin" else cur_tenant
    return issue_embed_ticket(
        uname,
        role,
        tenant_id,
        target_type=payload.target_type,
        target_id=payload.target_id,
        params=payload.params,
        ttl_sec=payload.ttl_sec,
        max_uses=payload.max_uses,
    )


@security_ai_router.post("/auth/embed-ticket/exchange")
def exchange_embed_ticket(payload: EmbedTicketExchangePayload) -> dict[str, Any]:
    """核销短期嵌入票据并换取受限时效的会话 Token。"""
    info = consume_embed_ticket(payload.ticket)
    if not info:
        raise HTTPException(status_code=401, detail="嵌入票据无效、已过期或已达最大使用次数")
    return info


# ======================== 2. 资源级 ACL 与数据集行级权限（RLS） ========================


@security_ai_router.get("/security/acls")
def list_resource_acls(
    resource_type: str = Query(default=""),
    resource_id: int = Query(default=0),
) -> list[dict[str, Any]]:
    """查询资源级 ACL 授权列表。"""
    conds: list[str] = []
    params: list[Any] = []
    if resource_type.strip():
        conds.append("resource_type = ?")
        params.append(resource_type.strip())
    if resource_id > 0:
        conds.append("resource_id = ?")
        params.append(int(resource_id))
    where = (" WHERE " + " AND ".join(conds)) if conds else ""
    with get_meta_conn() as conn:
        rows = conn.execute(f"SELECT * FROM resource_acls{where} ORDER BY id DESC", tuple(params)).fetchall()
    return [dict(r) for r in rows]


@security_ai_router.post("/security/acls")
def create_resource_acl(payload: ResourceAclPayload) -> dict[str, Any]:
    """新增资源级访问控制规则（report/dashboard/document/portal）。"""
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO resource_acls (resource_type, resource_id, principal_type, principal_id, permission, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (payload.resource_type, payload.resource_id, payload.principal_type, payload.principal_id, payload.permission, ts),
        )
        row = conn.execute("SELECT * FROM resource_acls WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row)


@security_ai_router.delete("/security/acls/{acl_id}")
def delete_resource_acl(acl_id: int) -> dict[str, Any]:
    """删除指定的资源级 ACL 规则。"""
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM resource_acls WHERE id = ?", (acl_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="ACL 规则不存在")
    return {"ok": True}


@security_ai_router.get("/security/rls")
def list_dataset_rls_rules(dataset_code: str = Query(default="")) -> list[dict[str, Any]]:
    """查询数据集行级权限（RLS）过滤规则。"""
    with get_meta_conn() as conn:
        if dataset_code.strip():
            rows = conn.execute(
                "SELECT * FROM dataset_rls_rules WHERE dataset_code = ? ORDER BY id DESC",
                (dataset_code.strip(),),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM dataset_rls_rules ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


@security_ai_router.post("/security/rls")
def create_dataset_rls_rule(payload: DatasetRlsRulePayload) -> dict[str, Any]:
    """新增数据集行级权限过滤规则（支持 :sys_user / :sys_role / :sys_tenant 动态变量）。"""
    ts = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO dataset_rls_rules (
                dataset_code, role_match, field_name, operator, value_expr, enabled, description, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.dataset_code.strip(),
                payload.role_match.strip() or "*",
                payload.field_name.strip(),
                payload.operator,
                payload.value_expr.strip(),
                1 if payload.enabled else 0,
                payload.description.strip(),
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM dataset_rls_rules WHERE id = ?", (cur.lastrowid,)).fetchone()
    query_cache.invalidate_prefix(f"ds:{payload.dataset_code.strip()}")
    return dict(row)


@security_ai_router.delete("/security/rls/{rule_id}")
def delete_dataset_rls_rule(rule_id: int) -> dict[str, Any]:
    """删除数据集行级权限过滤规则并清理关联查询缓存。"""
    with get_meta_conn() as conn:
        row = conn.execute("SELECT dataset_code FROM dataset_rls_rules WHERE id = ?", (rule_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="RLS 规则不存在")
        conn.execute("DELETE FROM dataset_rls_rules WHERE id = ?", (rule_id,))
    query_cache.invalidate_prefix(f"ds:{row['dataset_code']}")
    return {"ok": True}


# ======================== 3. Chat2BI 对话分析与一键钉入大屏 ========================


@security_ai_router.post("/ai/chat2bi")
def run_chat2bi(payload: Chat2BiPayload) -> dict[str, Any]:
    """Chat2BI 自然语言问答分析：返回中文统计结论、等价只读 SQL、数据与推荐图表配置。"""
    try:
        return chat2bi_analyze(payload.question, dataset_code=payload.dataset_code, limit=payload.limit)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@security_ai_router.post("/ai/chat2bi/pin")
def pin_chat2bi_to_dashboard(payload: Chat2BiPinPayload) -> dict[str, Any]:
    """将 Chat2BI 分析生成的推荐图表一键钉入既有大屏或自动新建分析大屏。"""
    try:
        analysis = chat2bi_analyze(payload.question, dataset_code=payload.dataset_code)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    rec = analysis["recommended_chart"]
    widget_id = f"w_c2b_{secrets.token_hex(3)}"
    ts = now_iso()

    with get_meta_conn() as conn:
        if payload.dashboard_id:
            if not check_resource_acl("dashboard", int(payload.dashboard_id), "edit"):
                raise HTTPException(status_code=403, detail="无权修改目标大屏（需要 edit 权限）")
            row = conn.execute("SELECT * FROM dashboards WHERE id = ? AND deleted_at = ''", (payload.dashboard_id,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="目标大屏不存在")
            cfg = json.loads(row["config_json"] or "{}")
            widgets = list(cfg.get("widgets") or [])
            offset = len(widgets) * 28
            new_widget = {
                "id": widget_id,
                "x": 40 + (offset % 360),
                "y": 90 + (offset % 240),
                "w": 520,
                "h": 300,
                **rec,
            }
            widgets.append(new_widget)
            cfg["widgets"] = widgets
            conn.execute(
                "UPDATE dashboards SET config_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(cfg, ensure_ascii=False), ts, payload.dashboard_id),
            )
            dash_id = payload.dashboard_id
            dash_name = row["name"]
        else:
            dash_name = (payload.dashboard_name or f"Chat2BI · {analysis['question'][:18]}").strip()
            dash_code = f"bi_c2b_{secrets.token_hex(3)}"
            new_widget = {"id": widget_id, "x": 40, "y": 92, "w": 680, "h": 380, **rec}
            cfg = {
                "width": 1440,
                "height": 840,
                "theme": "dark",
                "widgets": [
                    {"id": "w_title_c2b", "type": "title", "x": 24, "y": 16, "w": 1392, "h": 56, "title": dash_name, "subtitle": analysis["answer"][:64]},
                    new_widget,
                ],
            }
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (dash_name, dash_code, f"由 Chat2BI 问答「{analysis['question'][:40]}」自动钉入生成", json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            dash_id = int(cur.lastrowid)

    return {
        "ok": True,
        "dashboard_id": dash_id,
        "dashboard_name": dash_name,
        "widget_id": widget_id,
        "analysis": analysis,
    }


# ======================== 4. AI 助手参数配置、截图还原、对话修改与自动建表 ========================


class AiConfigPayload(BaseModel):
    provider: str = Field(default="offline", max_length=32)
    api_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=500)
    model: str = Field(default="offline-semantic-v2", max_length=120)
    vision_model: str = Field(default="", max_length=120)
    vision_api_url: str = Field(default="", max_length=500)
    vision_api_key: str = Field(default="", max_length=500)
    vision_provider: str = Field(default="", max_length=32)
    temperature: float = Field(default=0.2, ge=0.0, le=1.5)
    max_tokens: int = Field(default=2048, ge=256, le=16384)
    timeout_sec: int = Field(default=20, ge=5, le=120)
    auto_table_enabled: bool = False
    system_prompt: str = Field(default="", max_length=1000)


class AiScreenshotPayload(BaseModel):
    image_base64: str = Field(..., min_length=16)
    prompt: str = Field(default="", max_length=500)
    target_type: str = Field(default="auto", pattern="^(auto|report|dashboard|document)$")
    dataset_code: str | None = Field(default=None, max_length=120)
    scene_code: str = Field(default_factory=get_default_scene_code, max_length=64)


class AiDeconstructPreviewPayload(BaseModel):
    image_base64: str = Field(..., min_length=16)
    prompt: str = Field(default="", max_length=500)
    mode: str = Field(default="fidelity", pattern="^(fidelity|inspire)$")


class AiDeconstructScreenPayload(BaseModel):
    image_base64: str = Field(..., min_length=16)
    prompt: str = Field(default="", max_length=500)
    bg_mode: str = Field(default="clean_blur", pattern="^(clean_blur|original|skin_only)$")
    bind_mode: str = Field(default="unbound", pattern="^(unbound|auto_sample)$")
    dataset_code: str | None = Field(default=None, max_length=120)
    scene_code: str = Field(default_factory=get_default_scene_code, max_length=64)
    mode: str = Field(default="fidelity", pattern="^(fidelity|inspire)$")
    custom_blocks: list[dict[str, Any]] | None = None


class AiRefinePayload(BaseModel):
    target_type: str = Field(..., pattern="^(report|dashboard|document)$")
    target_id: int = Field(..., ge=1)
    instruction: str = Field(..., min_length=1, max_length=600)


class AiAutoTablePayload(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=500)
    target_type: str = Field(default="report", pattern="^(none|report|dashboard)$")


@security_ai_router.get("/ai/config")
def get_ai_config_endpoint() -> dict[str, Any]:
    """读取当前 AI 助手模型参数与厂商预设（密钥自动脱敏）。"""
    return get_ai_runtime_config(mask_key=True)


@security_ai_router.put("/ai/config")
def update_ai_config_endpoint(payload: AiConfigPayload) -> dict[str, Any]:
    """保存 AI 助手模型参数（api_key 与 vision_api_key 自动静态加密，热生效无需重启）。"""
    return save_ai_runtime_config(payload.model_dump())


@security_ai_router.post("/ai/config/test")
def test_ai_config_endpoint(payload: AiConfigPayload | None = None) -> dict[str, Any]:
    """探测 AI 文本通道与多模态视觉通道连通性（offline 模式或外部兼容接口）。"""
    return test_ai_runtime_config(payload.model_dump() if payload else None)


def _from_screenshot_sync(payload: AiScreenshotPayload) -> dict[str, Any]:
    """同步执行三端截图识图与落库，供异步线程池调用避免阻塞事件循环。"""
    try:
        gen = ai_generate_from_screenshot(
            payload.image_base64,
            prompt=payload.prompt,
            target_type=payload.target_type,
            dataset_code=payload.dataset_code,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    tt = gen["target_type"]
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    tbl = tbl_map[tt]
    code = f"{tt[:3]}_shot_{secrets.token_hex(3)}"
    ts = now_iso()
    cfg_str = json.dumps(gen["config"], ensure_ascii=False)
    sc = (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code()

    with get_meta_conn() as conn:
        cur = conn.execute(
            f"INSERT INTO {tbl} (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai_shot', ?, ?, ?, ?, ?)",
            (gen["title"], code, sc, f"由 AI 截图还原生成（{gen['detected']['width']}x{gen['detected']['height']}）", cfg_str, ts, ts),
        )
        new_id = int(cur.lastrowid)

    return {
        "ok": True,
        "target_type": tt,
        "id": new_id,
        "code": code,
        "title": gen["title"],
        "dataset_code": gen["dataset_code"],
        "skin_key": gen.get("skin_key", "clean_light"),
        "detected": gen["detected"],
        "mode": gen["mode"],
        "engine_used": gen.get("engine_used", "local_cv_v2"),
        "vlm_fallback_reason": gen.get("vlm_fallback_reason", ""),
    }


@security_ai_router.post("/ai/from-screenshot")
async def ai_from_screenshot_endpoint(payload: AiScreenshotPayload) -> dict[str, Any]:
    """上传报表/大屏/文档截图，非阻塞执行 AI 结构识别并落库生成可编辑可视化模板。"""
    return await asyncio.to_thread(_from_screenshot_sync, payload)


@security_ai_router.post("/ai/deconstruct-preview")
async def ai_deconstruct_preview_endpoint(payload: AiDeconstructPreviewPayload) -> dict[str, Any]:
    """照片解构可视化预检：返回候选组件包围盒、置信度、色板与识别引擎状态，供前端可视化微调后再生成。"""
    def _run() -> dict[str, Any]:
        try:
            return preview_photo_deconstruct(payload.image_base64, prompt=payload.prompt, mode=payload.mode)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return await asyncio.to_thread(_run)


def _deconstruct_screen_sync(payload: AiDeconstructScreenPayload) -> dict[str, Any]:
    """同步执行照片解构与落库逻辑，供异步路由线程池与对话路由复用。"""
    try:
        dec = deconstruct_photo_to_dashboard(
            payload.image_base64,
            prompt=payload.prompt,
            bg_mode=payload.bg_mode,
            bind_mode=payload.bind_mode,
            dataset_code=payload.dataset_code,
            mode=payload.mode,
            custom_blocks=payload.custom_blocks,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    code = f"bi_dec_{secrets.token_hex(3)}"
    ts = now_iso()
    sc = (payload.scene_code or get_default_scene_code()).strip() or get_default_scene_code()
    cfg_str = json.dumps(dec["config"], ensure_ascii=False)
    desc = (
        f"AI 照片解构模板（{dec['detected']['width']}×{dec['detected']['height']} · "
        f"皮肤:{dec['skin_key']} · 底图:{dec['bg_mode']} · {dec['widget_count']} 组件）"
    )
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'ai_deconstruct', ?, ?, ?, ?, ?)",
            (dec["title"], code, sc, desc, cfg_str, ts, ts),
        )
        new_id = int(cur.lastrowid)

    return {
        "ok": True,
        "target_type": "dashboard",
        "id": new_id,
        "code": code,
        "title": dec["title"],
        "skin_key": dec["skin_key"],
        "bg_mode": dec["bg_mode"],
        "bg_url": dec["bg_url"],
        "reference_image_url": dec.get("reference_image_url", ""),
        "bind_mode": dec["bind_mode"],
        "deconstruct_mode": dec.get("deconstruct_mode", "fidelity"),
        "layout_pattern": dec["layout_pattern"],
        "widget_count": dec["widget_count"],
        "data_widget_count": dec["data_widget_count"],
        "widget_summary": dec["widget_summary"],
        "palette_hex": dec.get("palette_hex", []),
        "detected": dec["detected"],
        "mode": dec["mode"],
        "engine_used": dec.get("engine_used", "local_cv_v2"),
        "vlm_model": dec.get("vlm_model", ""),
        "vlm_fallback_reason": dec.get("vlm_fallback_reason", ""),
        "pillow_available": bool(dec.get("pillow_available", False)),
    }


@security_ai_router.post("/ai/deconstruct-screen")
async def ai_deconstruct_screen_endpoint(payload: AiDeconstructScreenPayload) -> dict[str, Any]:
    """照片一键解构大屏模板：非阻塞线程池执行图像拆解与落库，避免阻塞主事件循环。"""
    return await asyncio.to_thread(_deconstruct_screen_sync, payload)


@security_ai_router.post("/ai/refine")
def ai_refine_template_endpoint(payload: AiRefinePayload) -> dict[str, Any]:
    """对话式 AI 修改优化已有报表/大屏/文档：先校验可执行变更，仅实际发生修改时留存版本快照并落库。"""
    if not check_resource_acl(payload.target_type, int(payload.target_id), "edit"):
        raise HTTPException(status_code=403, detail="无权修改该模板（需要 edit 权限）")
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    tbl = tbl_map[payload.target_type]
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ? AND deleted_at = ''", (payload.target_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标模板不存在")
        cur_cfg = json.loads(row["config_json"] or "{}")
        refined = ai_refine_template(payload.target_type, cur_cfg, payload.instruction, current_name=row["name"])
        if not refined.get("applied", True):
            return {
                "ok": True,
                "applied": False,
                "target_type": payload.target_type,
                "target_id": payload.target_id,
                "name": row["name"],
                "changes": [],
                "snapshot_version": 0,
                "snapshot_id": 0,
                "mode": refined.get("mode", "unsupported"),
                "suggestion": refined.get("suggestion", ""),
            }
        # 仅在确认有真实修改时保存修改前历史版本快照（确保随时可一键回滚且不产生垃圾快照）
        ver_cnt = conn.execute(
            "SELECT COALESCE(MAX(version_no), 0) FROM versions WHERE target_type = ? AND target_id = ?",
            (payload.target_type, payload.target_id),
        ).fetchone()[0]
        ver_cur = conn.execute(
            "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (payload.target_type, payload.target_id, int(ver_cnt) + 1, row["name"], f"AI 优化前自动快照：{payload.instruction[:30]}", row["config_json"], ts),
        )
        snap_id = int(ver_cur.lastrowid)
        new_cfg_str = json.dumps(refined["config"], ensure_ascii=False)
        conn.execute(
            f"UPDATE {tbl} SET name = ?, config_json = ?, updated_at = ? WHERE id = ?",
            (refined["name"] or row["name"], new_cfg_str, ts, payload.target_id),
        )

    return {
        "ok": True,
        "applied": True,
        "target_type": payload.target_type,
        "target_id": payload.target_id,
        "name": refined["name"],
        "changes": refined["changes"],
        "snapshot_version": int(ver_cnt) + 1,
        "snapshot_id": snap_id,
        "mode": refined["mode"],
    }


@security_ai_router.post("/ai/auto-table")
def ai_auto_table_endpoint(payload: AiAutoTablePayload) -> dict[str, Any]:
    """AI 自动建表并填充仿真数据（需在参数配置中开启 auto_table_enabled=True），可选立即生成可视化模板。"""
    try:
        res = ai_auto_create_table_and_dataset(payload.prompt)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    created_tpl: dict[str, Any] | None = None
    ts = now_iso()
    if payload.target_type == "report":
        rcfg = generate_smart_report_config(res["dataset_code"], title=res["title"], style="summary", dataset_codes=[res["dataset_code"]])
        code = f"rpt_aitbl_{secrets.token_hex(2)}"
        with get_meta_conn() as conn:
            cur = conn.execute(
                "INSERT INTO reports (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai_auto', 'general', ?, ?, ?, ?)",
                (res["title"], code, f"AI 自动建表 {res['table_name']} 并生成", json.dumps(rcfg, ensure_ascii=False), ts, ts),
            )
            created_tpl = {"target_type": "report", "id": int(cur.lastrowid), "code": code, "name": res["title"]}
    elif payload.target_type == "dashboard":
        dcfg = generate_smart_dashboard_config(res["dataset_code"], title=res["title"], style="overview", dataset_codes=[res["dataset_code"]])
        code = f"bi_aitbl_{secrets.token_hex(2)}"
        with get_meta_conn() as conn:
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai_auto', 'general', ?, ?, ?, ?)",
                (res["title"], code, f"AI 自动建表 {res['table_name']} 并生成", json.dumps(dcfg, ensure_ascii=False), ts, ts),
            )
            created_tpl = {"target_type": "dashboard", "id": int(cur.lastrowid), "code": code, "name": res["title"]}

    return {"ok": True, "auto_table": res, "template": created_tpl}


class AiDocAnalyzePayload(BaseModel):
    prompt: str = Field(default="", max_length=800)
    title: str = Field(default="AI 智能分析结论", max_length=120)
    style: str = Field(default="executive", max_length=32)
    document_id: int | None = Field(default=None, ge=1)
    blocks: list[dict[str, Any]] = Field(default_factory=list)
    dataset_code: str = Field(default="", max_length=120)
    force_refresh: bool = True


@security_ai_router.post("/ai/doc-analyze")
def ai_doc_analyze_endpoint(payload: AiDocAnalyzePayload) -> dict[str, Any]:
    """文档模板内嵌 AI 分析插件试跑接口：结合整篇文档上下文与预设提示词即时生成分析结果。"""
    from backend.services.datasource_service import execute_dataset_by_code
    from backend.services.document_engine import render_document

    ctx_blocks = list(payload.blocks or [])
    if payload.document_id and not ctx_blocks:
        if not check_resource_acl("document", int(payload.document_id), "view"):
            raise HTTPException(status_code=403, detail="无权访问目标文档（需要 view 权限）")
        with get_meta_conn() as conn:
            row = conn.execute("SELECT config_json FROM documents WHERE id = ? AND deleted_at = ''", (payload.document_id,)).fetchone()
        if row:
            cfg = json.loads(row["config_json"] or "{}")
            # 过滤掉 ai_analysis 自身避免递归
            clean_cfg = {**cfg, "blocks": [b for b in (cfg.get("blocks") or []) if b.get("type") != "ai_analysis"]}
            rd = render_document(clean_cfg, runtime_params={})
            ctx_blocks = list(rd.get("blocks") or [])

    extra_rows = None
    if payload.dataset_code.strip():
        try:
            extra_rows = list((execute_dataset_by_code(payload.dataset_code.strip(), runtime_params={}, limit=100) or {}).get("rows") or [])
        except Exception:
            extra_rows = None

    return ai_analyze_document_context(
        payload.prompt,
        ctx_blocks,
        title=payload.title,
        style=payload.style,
        extra_rows=extra_rows,
        dataset_code=payload.dataset_code.strip(),
        force_refresh=bool(payload.force_refresh),
    )


class AiCopilotPayload(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=2000)
    context: dict[str, Any] = Field(default_factory=dict)
    image_base64: str | None = Field(default=None)
    history: list[dict[str, Any]] = Field(default_factory=list)
    session_id: str = Field(default="", max_length=80)
    client_id: str = Field(default="", max_length=64)
    req_id: str = Field(default="", max_length=64)


class AiHarnessApprovePayload(BaseModel):
    approval_id: str = Field(..., min_length=4, max_length=80)
    approved: bool = False
    session_id: str = Field(default="", max_length=80)
    client_id: str = Field(default="", max_length=64)


class AiHarnessSteerPayload(BaseModel):
    client_id: str = Field(default="", max_length=64)
    text: str = Field(..., min_length=1, max_length=2000)
    target_req_id: str = Field(default="", max_length=64)


class AiHarnessCancelPayload(BaseModel):
    client_id: str = Field(default="", max_length=64)
    target_req_id: str = Field(default="", max_length=64)


def _resolve_ai_client_id(request: Request, explicit_cid: str = "") -> str:
    """按 当前已认证用户 -> 显式参数 -> X-Client-Id 请求头 -> default 提取隔离身份（防跨用户伪造 client_id）。"""
    from backend.services.ai_harness import normalize_client_id

    ctx = get_current_user_ctx()
    uname = str(ctx.get("username") or "").strip()
    if uname and uname != "anonymous":
        return normalize_client_id(f"usr_{uname}")
    if explicit_cid and explicit_cid.strip():
        cid = normalize_client_id(explicit_cid)
        return f"anon_{cid[4:]}" if cid.startswith("usr_") else cid
    hdr = request.headers.get("X-Client-Id", "").strip()
    if hdr:
        cid = normalize_client_id(hdr)
        return f"anon_{cid[4:]}" if cid.startswith("usr_") else cid
    return "default"


def _execute_copilot_dispatch(payload: AiCopilotPayload) -> dict[str, Any]:
    """浮动 AI Copilot 统一一句话路由核心实现（供同步接口与 SSE 流式接口共用）。"""
    import re as _re

    prompt = (payload.prompt or "").strip()
    ctx = payload.context or {}
    cur_scene = str(ctx.get("active_scene") or "general").strip() or "general"
    cur_type = str(ctx.get("target_type") or "").strip().lower()
    cur_id = int(ctx.get("target_id") or 0)
    history = list(payload.history or [])
    ts = now_iso()

    # 1. 携带照片/截图 -> 优先走「照片解构大屏」引擎（除非明确要求生成文档或报表）
    if payload.image_base64 and len(payload.image_base64) > 32:
        wants_non_screen = any(k in prompt for k in ("文档", "Word", "报告", "报表", "Excel", "填报")) and not any(
            k in prompt for k in ("大屏", "看板", "驾驶舱", "解构", "底图")
        )
        if not wants_non_screen:
            bg_mode = "original" if any(k in prompt for k in ("原图", "透底", "1:1")) else (
                "skin_only" if any(k in prompt for k in ("不要底图", "无底图", "纯皮肤")) else "clean_blur"
            )
            bind_mode = "auto_sample" if any(k in prompt for k in ("样例", "模拟数据", "演示数据", "填数据", "自动绑定")) else "unbound"
            dec_res = _deconstruct_screen_sync(
                AiDeconstructScreenPayload(
                    image_base64=payload.image_base64,
                    prompt=prompt,
                    bg_mode=bg_mode,
                    bind_mode=bind_mode,
                    scene_code=cur_scene,
                )
            )
            bg_lbl = {"clean_blur": "柔化氛围底图", "original": "原图透底参照", "skin_only": "纯提炼皮肤底纹"}.get(bg_mode, bg_mode)
            bind_hint = (
                f"已预留 {dec_res['data_widget_count']} 个数据组件（标注「待绑数据」），在大屏编辑器中双击任意组件即可关联您的业务数据集。"
                if bind_mode == "unbound"
                else f"已为 {dec_res['data_widget_count']} 个数据组件预填内置样例数据，双击组件可随时替换为真实数据集。"
            )
            comp_list = "、".join(f"{it['title']}({it['type']})" for it in (dec_res.get("widget_summary") or [])[:10])
            reply_txt = (
                f"已将照片自动解构为大屏模板「{dec_res['title']}」（#{dec_res['id']}），并加载至大屏编辑器：\n"
                f"- **底图/背景样式**：{bg_lbl} · 皮肤 `{dec_res['skin_key']}` · 布局 `{dec_res['layout_pattern']}`\n"
                f"- **解构组件（共 {dec_res['widget_count']} 个）**：{comp_list}\n"
                f"- **数据关联**：{bind_hint}"
            )
            return {
                "ok": True,
                "intent": "deconstruct_screen",
                "reply": reply_txt,
                "action": {"type": "open_template", "target_type": "dashboard", "id": dec_res["id"]},
                "data": dec_res,
            }

        shot_res = _from_screenshot_sync(
            AiScreenshotPayload(image_base64=payload.image_base64, prompt=prompt, target_type="auto", scene_code=cur_scene)
        )
        return {
            "ok": True,
            "intent": "from_screenshot",
            "reply": f"已根据截图还原可编辑模板「{shot_res['title']}」（{shot_res['target_type']} #{shot_res['id']}），正在为您打开设计器。",
            "action": {"type": "open_template", "target_type": shot_res["target_type"], "id": shot_res["id"]},
            "data": shot_res,
        }

    # 2. 切换终端/视图指令（移动/PC/大屏/门户）
    if any(k in prompt for k in ("切到移动", "切换移动", "切换到移动", "切换至移动", "移动视图", "手机视图", "移动端预览", "移动模式", "手机模式")):
        return {"ok": True, "intent": "switch_device", "reply": "已为您切换至移动 H5 自适应视图。", "action": {"type": "set_device", "device": "mobile"}}
    if any(k in prompt for k in ("切回PC", "切换PC", "切换到PC", "切回桌面", "桌面视图", "PC视图", "电脑视图")):
        return {"ok": True, "intent": "switch_device", "reply": "已切换回 PC 桌面工程视图。", "action": {"type": "set_device", "device": "pc"}}

    # 3. 新建场景（例：新建一个智慧农业场景 / 创建金融风控场景）
    if any(k in prompt for k in ("新建场景", "创建场景", "新增场景")) or _re.search(r"(?:新建|创建|新增|加)(?:一个|个)?[^，。\s]{2,16}场景", prompt):
        m_sc = _re.search(r"(?:新建|创建|新增|加)(?:一个|个)?[「《\"']?([^」》\"'，。\s]{2,18}?)[」》\"']?场景", prompt)
        sc_raw = (m_sc.group(1).strip() if m_sc else "")
        sc_raw = _re.sub(r"^(?:一个|个|业务)+", "", sc_raw).strip()
        sc_name = sc_raw or prompt.replace("新建场景", "").replace("创建场景", "").strip() or "AI 新建场景"
        sc_code = f"scene_ai_{secrets.token_hex(3)}"
        with get_meta_conn() as conn:
            max_ord = conn.execute("SELECT COALESCE(MAX(sort_order), 100) FROM scenes").fetchone()[0]
            cur = conn.execute(
                "INSERT INTO scenes (code, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (sc_code, sc_name, f"由悬浮 AI 助手一句话创建：{prompt[:60]}", int(max_ord) + 10, ts, ts),
            )
            sc_id = int(cur.lastrowid)
        return {
            "ok": True,
            "intent": "create_scene",
            "reply": f"已成功创建业务场景「{sc_name}」（编码 `{sc_code}`），已自动切换至该场景。",
            "action": {"type": "switch_scene", "scene_code": sc_code, "scene_id": sc_id, "scene_name": sc_name},
        }

    # 3.5 Python 公式问答 / 生成助手（问“怎么写 Python 公式 / 阶梯提成”绝不误建空报表）
    p_low = prompt.lower()
    create_kws = ("新建", "创建", "做一个", "做一张", "做一份", "生成一份", "生成一个", "帮我做", "搭建", "设计一个")
    is_create_tpl = any(k in prompt for k in create_kws) and any(k in prompt for k in ("报表", "表单", "大屏", "看板", "仪表盘", "文档", "报告", "套件"))

    is_formula_q = (
        any(k in p_low for k in ("python", "=py", "py公式", "阶梯提成", "公式怎么写", "怎么写公式", "写一个公式", "生成公式", "计算公式"))
        and not is_create_tpl
    )
    if is_formula_q:
        gen_py = _generate_py_formula_code(prompt)
        return {
            "ok": True,
            "intent": "formula_help",
            "reply": f"{gen_py['description']}\n可直接点击下方按钮写入当前选中单元格或打开 Python 公式编辑器试算。",
            "action": {"type": "offer_py_formula", "code": gen_py["code"]},
            "data": gen_py,
        }

    # 3.6 文档设计器中询问当前文档的总结/风险/亮点 -> 直接调用文档 AI 分析引擎，绝不新建空文档
    doc_summary_kws = ("总结", "概括", "提炼", "风险", "异常", "亮点", "这份报告", "当前文档", "本文档", "分析这篇")
    if cur_type == "document" and cur_id > 0 and not is_create_tpl and any(k in prompt for k in doc_summary_kws) and not any(k in prompt for k in ("水印", "签字", "横向", "插入", "改为", "修改", "改名")):
        res_doc_ai = ai_doc_analyze_endpoint(
            AiDocAnalyzePayload(
                prompt=prompt,
                title="当前文档智能诊断",
                style="diagnostic" if any(k in prompt for k in ("风险", "异常", "预警")) else "executive",
                document_id=cur_id,
                force_refresh=False,
            )
        )
        return {
            "ok": True,
            "intent": "summarize_current_doc",
            "reply": res_doc_ai.get("text") or "已完成当前文档分析。",
            "action": {"type": "none"},
            "data": res_doc_ai,
        }

    # 4. 明确的数据分析/问句/多轮追问优先走 Chat2BI，避免“分析利润下滑并给出优化建议”误触改模板
    explicit_tpl_edit_kws = (
        "改标题", "标题改为", "标题设为", "名称改为", "改名为",
        "换主题", "切换主题", "换配色", "深色主题", "浅色主题", "科技主题",
        "加水印", "设置水印", "水印改为", "加签字", "签字栏", "审批栏",
        "冻结", "横向排版", "横版", "竖向排版", "轮播", "自动刷新",
        "升级echarts", "echarts渲染", "加ai分析块", "插入ai分析", "加ai插件",
        "加预警规则", "标红预警", "新增控件", "添加组件", "桑基图控件", "旭日图控件",
    )
    analysis_q_kws = (
        "为什么", "原因", "分析", "建议", "排名", "前几", "top", "多少",
        "占比", "趋势", "走势", "同比", "环比", "均值", "平均", "最高", "最低",
        "统计", "汇总", "明细", "对比", "查询", "看看", "查一下", "只看",
    )
    followup_chart_kws = ("改成折线", "换成折线", "改为折线", "改成柱状", "换成柱状", "改成饼图", "换成饼图", "只看前", "改成表格")
    has_explicit_tpl_edit = any(k in p_low for k in explicit_tpl_edit_kws)
    is_analysis_or_followup = (
        any(k in p_low for k in analysis_q_kws) or any(k in p_low for k in followup_chart_kws)
    ) and not has_explicit_tpl_edit

    if is_analysis_or_followup and not is_create_tpl:
        analysis = chat2bi_analyze(prompt, history=history)
        return {
            "ok": True,
            "intent": "chat2bi",
            "reply": analysis["answer"],
            "action": {"type": "show_chat2bi"},
            "data": analysis,
        }

    # 5. 当前态模板修改优化（必须命中明确的模板编辑动作词）
    modify_action_kws = (
        "修改", "改为", "换成", "切换", "配色", "主题", "标题", "标红", "冻结",
        "水印", "签字", "轮播", "刷新", "echarts", "炫酷", "桑基", "旭日", "树图",
        "热力", "拓扑", "玫瑰", "箱线", "盒须", "k线", "象形", "平行", "河流", "涟漪", "ai分析块", "ai插件",
    )
    if cur_type in ("report", "dashboard", "document") and cur_id > 0 and not is_create_tpl and (has_explicit_tpl_edit or any(k in p_low for k in modify_action_kws)):
        ref = ai_refine_template_endpoint(AiRefinePayload(target_type=cur_type, target_id=cur_id, instruction=prompt))
        if not ref.get("applied", True):
            return {
                "ok": True,
                "intent": "refine_unsupported",
                "reply": f"当前模板未发生修改（指令暂不在受控编辑范围内）。{ref.get('suggestion') or ''}",
                "action": {"type": "none"},
                "data": ref,
            }
        return {
            "ok": True,
            "intent": "refine_current",
            "reply": f"已在当前模板（{cur_type} #{cur_id}）完成优化（备份快照 v{ref['snapshot_version']}）：{'；'.join(ref['changes'])}",
            "action": {"type": "reload_current", "target_type": cur_type, "id": cur_id},
            "data": ref,
        }

    # 6. 新建模板（必须命中明确创建动词，彻底杜绝普通提问含“报表/报告”误建空模板）
    if is_create_tpl:
        plan = ai_generate_template_plan(prompt, target_type="auto")
        tt = plan["target_type"]
        ds_codes = plan["dataset_codes"]
        ds0 = ds_codes[0]
        title = plan["title"] or prompt[:24]
        style = plan["style"]
        if tt == "suite":
            sres = generate_smart_suite(ds_codes, title=title, style=style)
            with get_meta_conn() as conn:
                r_cur = conn.execute(
                    "INSERT INTO reports (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (f"{title}·表单", f"rpt_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(sres["report"], ensure_ascii=False), ts, ts),
                )
                b_cur = conn.execute(
                    "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (f"{title}·大屏", f"bi_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(sres["dashboard"], ensure_ascii=False), ts, ts),
                )
                d_cur = conn.execute(
                    "INSERT INTO documents (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (f"{title}·文档", f"doc_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(sres["document"], ensure_ascii=False), ts, ts),
                )
                bid = int(b_cur.lastrowid)
            return {
                "ok": True,
                "intent": "create_suite",
                "reply": f"已在当前场景 `{cur_scene}` 一次性生成三端套件（表单 #{r_cur.lastrowid} + 大屏 #{bid} + 文档 #{d_cur.lastrowid}），正在打开大屏设计器。",
                "action": {"type": "open_template", "target_type": "dashboard", "id": bid},
            }
        elif tt == "dashboard":
            cfg = generate_smart_dashboard_config(ds0, title=title, style=style, dataset_codes=ds_codes)
            for w in (cfg.get("widgets") or []):
                if w.get("type") in ("line", "bar", "pie", "combo", "gauge", "radar", "funnel"):
                    w.setdefault("style", {})["renderer"] = "echarts"
            with get_meta_conn() as conn:
                cur = conn.execute(
                    "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (title, f"bi_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(cfg, ensure_ascii=False), ts, ts),
                )
                nid = int(cur.lastrowid)
        elif tt == "document":
            cfg = generate_smart_document_config(ds0, title=title, style=style, dataset_codes=ds_codes)
            cfg.setdefault("blocks", []).append({
                "id": f"ai_plug_{secrets.token_hex(2)}",
                "type": "ai_analysis",
                "title": "AI 智能分析与建议",
                "style": "executive",
                "datasetCode": ds0,
                "prompt": f"结合上文数据与用户诉求「{prompt[:60]}」，总结关键亮点与改进建议。",
            })
            with get_meta_conn() as conn:
                cur = conn.execute(
                    "INSERT INTO documents (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (title, f"doc_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(cfg, ensure_ascii=False), ts, ts),
                )
                nid = int(cur.lastrowid)
        else:
            cfg = generate_smart_report_config(ds0, title=title, style=style, dataset_codes=ds_codes)
            with get_meta_conn() as conn:
                cur = conn.execute(
                    "INSERT INTO reports (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai', ?, ?, ?, ?, ?)",
                    (title, f"rpt_ai_{secrets.token_hex(3)}", cur_scene, prompt[:80], json.dumps(cfg, ensure_ascii=False), ts, ts),
                )
                nid = int(cur.lastrowid)
        return {
            "ok": True,
            "intent": "create_template",
            "reply": f"已在场景 `{cur_scene}` 生成可编辑{tt}模板「{title}」（#{nid}），绑定数据集 `{ds0}`，正在打开设计器。",
            "action": {"type": "open_template", "target_type": tt, "id": nid},
        }

    # 7. 默认回落至 Chat2BI 对话式智能数据分析（透传多轮上下文）
    analysis = chat2bi_analyze(prompt, history=history)
    return {
        "ok": True,
        "intent": "chat2bi",
        "reply": analysis["answer"],
        "action": {"type": "show_chat2bi"},
        "data": analysis,
    }


@security_ai_router.post("/ai/copilot")
def ai_copilot_dispatch(payload: AiCopilotPayload) -> dict[str, Any]:
    """浮动 AI Copilot 统一一句话路由（同步 JSON 响应）。"""
    return _execute_copilot_dispatch(payload)


@security_ai_router.get("/ai/harness/status")
async def ai_harness_status_endpoint() -> dict[str, Any]:
    """查询 DeepSeek + MCP Agent Harness 运行态、并发池与工具统计。"""
    from backend.services.ai_harness import get_harness_status

    return get_harness_status()


@security_ai_router.post("/ai/harness/approve")
async def ai_harness_approve_endpoint(request: Request, payload: AiHarnessApprovePayload) -> dict[str, Any]:
    """处理前端高危操作 Human-in-the-Loop 确认或拒绝动作（按 client_id 严格隔离）。"""
    from backend.services.ai_harness import resolve_harness_approval

    cid = _resolve_ai_client_id(request, payload.client_id)
    return resolve_harness_approval(
        payload.approval_id,
        approved=bool(payload.approved),
        session_id=payload.session_id,
        client_id=cid,
    )


@security_ai_router.post("/ai/harness/steer")
async def ai_harness_steer_endpoint(request: Request, payload: AiHarnessSteerPayload) -> dict[str, Any]:
    """向当前用户正在执行的 AI 任务实时插入补充/修正指令（绝不干扰他人）。"""
    from backend.services.ai_harness import harness_store

    cid = _resolve_ai_client_id(request, payload.client_id)
    return harness_store.steer_task(cid, payload.text, target_req_id=payload.target_req_id)


@security_ai_router.post("/ai/harness/cancel")
async def ai_harness_cancel_endpoint(request: Request, payload: AiHarnessCancelPayload) -> dict[str, Any]:
    """协作式中止当前用户正在执行的 AI 任务（绝不干扰他人）。"""
    from backend.services.ai_harness import harness_store

    cid = _resolve_ai_client_id(request, payload.client_id)
    return harness_store.cancel_task(cid, target_req_id=payload.target_req_id)


@security_ai_router.get("/ai/harness/history")
async def ai_harness_history_list_endpoint(
    request: Request,
    client_id: str = Query(default=""),
    keyword: str = Query(default=""),
    status: str = Query(default="all"),
    time_range: str = Query(default="all"),
    limit: int = Query(default=80, ge=1, le=200),
) -> dict[str, Any]:
    """按 client_id 独立查询个人 AI 历史指令与结果。"""
    from backend.services.ai_harness import list_history

    cid = _resolve_ai_client_id(request, client_id)
    items = list_history(cid, keyword=keyword, status=status, time_range=time_range, limit=limit)
    return {"ok": True, "client_id": cid, "count": len(items), "items": items}


@security_ai_router.delete("/ai/harness/history/{req_id}")
async def ai_harness_history_delete_endpoint(
    request: Request,
    req_id: str,
    client_id: str = Query(default=""),
) -> dict[str, Any]:
    """按 (client_id, req_id) 删除个人单条 AI 历史指令。"""
    from backend.services.ai_harness import delete_history_item

    cid = _resolve_ai_client_id(request, client_id)
    deleted = delete_history_item(cid, req_id)
    return {"ok": True, "deleted": deleted, "client_id": cid, "req_id": req_id}


@security_ai_router.delete("/ai/harness/history")
async def ai_harness_history_clear_endpoint(
    request: Request,
    client_id: str = Query(default=""),
) -> dict[str, Any]:
    """按 client_id 清空个人 AI 历史指令（自动保留运行中任务，不影响他人）。"""
    from backend.services.ai_harness import clear_history

    cid = _resolve_ai_client_id(request, client_id)
    removed = clear_history(cid)
    return {"ok": True, "deleted_count": removed, "client_id": cid}


@security_ai_router.delete("/ai/harness/session/{session_id}")
async def ai_harness_clear_session_endpoint(
    request: Request,
    session_id: str,
    client_id: str = Query(default=""),
) -> dict[str, Any]:
    """清空指定 AI Harness 多轮会话上下文。"""
    from backend.services.ai_harness import harness_store

    cid = _resolve_ai_client_id(request, client_id)
    return {"ok": True, "cleared": harness_store.clear_session(session_id, client_id=cid)}


@security_ai_router.post("/ai/copilot/stream")
async def ai_copilot_stream_dispatch(request: Request, payload: AiCopilotPayload) -> StreamingResponse:
    """浮动 AI Copilot 非阻塞高并发 SSE 流式接口（96 并发线程池 + asyncio.Queue，支持 >=50 人独立并发交互）。"""
    import asyncio
    import uuid as _uuid

    from backend.services.ai_harness import get_harness_executor, harness_store, run_harness_stream

    cid = _resolve_ai_client_id(request, payload.client_id)
    rid = (payload.req_id or "").strip() or f"req_{_uuid.uuid4().hex[:12]}"
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=256)

    def _sse_event(ev: str, obj: Any) -> str:
        return f"event: {ev}\ndata: {json.dumps(obj, ensure_ascii=False, default=str)}\n\n"

    def _put_blocking(item: str | None) -> None:
        fut = asyncio.run_coroutine_threadsafe(queue.put(item), loop)
        try:
            fut.result(timeout=30.0)
        except Exception:
            pass

    def _producer() -> None:
        try:
            for ev_name, ev_obj in run_harness_stream(
                prompt=payload.prompt,
                context=payload.context,
                image_base64=payload.image_base64,
                history=payload.history,
                session_id=payload.session_id,
                client_id=cid,
                req_id=rid,
                fallback_dispatcher=lambda: _execute_copilot_dispatch(payload),
            ):
                _put_blocking(_sse_event(ev_name, ev_obj))
        except Exception as exc:
            _put_blocking(_sse_event("error", {"error": str(exc), "req_id": rid}))
        finally:
            _put_blocking(None)

    import contextvars as _cv
    get_harness_executor().submit(_cv.copy_context().run, _producer)

    async def _gen():
        try:
            while True:
                chunk = await queue.get()
                if chunk is None:
                    break
                yield chunk
        except asyncio.CancelledError:
            harness_store.cancel_task(cid, rid)
            raise

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class PyFormulaEvalPayload(BaseModel):
    code: str = Field(..., min_length=1, max_length=4000)
    cells: dict[str, Any] = Field(default_factory=dict)
    cur_row: int = 0
    report_id: int | None = Field(default=None, ge=1)
    sheet_index: int = 0
    use_live_data: bool = True
    variables: dict[str, Any] = Field(default_factory=dict)


class AiGenPyFormulaPayload(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=600)
    target_cell: str = Field(default="C2", max_length=20)
    auto_range: str = Field(default="B2:B10", max_length=40)


def _generate_py_formula_code(prompt: str, auto_range: str = "B2:B10") -> dict[str, str]:
    """根据中文业务诉求生成可直接执行的 =PY: 沙箱公式代码（支持函数定义与多变量输入，优先外部 LLM，离线高可用）。"""
    p = (prompt or "").strip()
    p_low = p.lower()
    rng = (auto_range or "B2:B10").strip()

    # 离线高质量业务公式生成器（覆盖阶梯提成、个税、同比/环比、风控评分、复利/账龄、加权均值、去重汇总）
    if any(k in p for k in ("阶梯", "提成", "分档", "累进", "佣金")):
        code = (
            "def calc_tier(amount, base_rate=0.05):\n"
            "    if amount <= 10000:\n"
            "        return amount * base_rate\n"
            "    elif amount <= 50000:\n"
            "        return 10000 * base_rate + (amount - 10000) * (base_rate + 0.03)\n"
            "    return 10000 * base_rate + 40000 * (base_rate + 0.03) + (amount - 50000) * (base_rate + 0.07)\n\n"
            "amt = num(B2, 0)\n"
            "rate = num(param('base_rate', 0.05), 0.05)\n"
            "result = round(calc_tier(amt, rate), 2)"
        )
        desc = "已生成带自定义函数 `def calc_tier(...)` 与多变量 `base_rate` 的三档阶梯提成公式。"
    elif any(k in p for k in ("个税", "所得税", "税额", "含税", "税率")):
        code = (
            "def calc_tax(income, rate=0.13, deduct=0):\n"
            "    taxable = max(0, income - deduct)\n"
            "    return Decimal(str(taxable)) * Decimal(str(rate))\n\n"
            "tax_rate = num(param('tax_rate', 0.13), 0.13)\n"
            "deduct = num(param('deduct', 0), 0)\n"
            "result = round(float(calc_tax(num(B2, 0), tax_rate, deduct)), 2)"
        )
        desc = "已生成基于 `Decimal` 高精度与多变量 `tax_rate`/`deduct` 的税额计算函数公式。"
    elif any(k in p for k in ("同比", "环比", "增长率", "涨幅", "增速")):
        code = (
            "def growth_pct(cur, prev):\n"
            "    if not prev:\n"
            "        return '—'\n"
            "    return f'{round((cur - prev) / abs(prev) * 100, 2)}%'\n\n"
            "result = growth_pct(num(B2, 0), num(C2, 0))"
        )
        desc = "已生成防除零的同比/环比增长率自定义函数公式。"
    elif any(k in p for k in ("评分", "权重", "加权", "绩效", "风控", "评级")):
        code = (
            "def score_grade(a, b, w1=0.6, w2=0.4):\n"
            "    s = a * w1 + b * w2\n"
            "    lvl = 'A-优秀' if s >= 90 else ('B-良好' if s >= 75 else 'C-关注')\n"
            "    return f'{round(s, 1)} ({lvl})'\n\n"
            "result = score_grade(num(B2, 0), num(C2, 0), num(param('w1', 0.6), 0.6), num(param('w2', 0.4), 0.4))"
        )
        desc = "已生成支持自定义权重变量 `w1`/`w2` 的综合评分与分档公式。"
    elif any(k in p for k in ("复利", "利率", "现值", "折现", "财务")):
        code = (
            "def compound(principal, rate, years):\n"
            "    p = Decimal(str(principal))\n"
            "    r = Decimal(str(rate))\n"
            "    return round(float(p * ((Decimal('1') + r) ** int(years))), 2)\n\n"
            "result = compound(num(B2, 10000), num(param('rate', 0.045), 0.045), int(num(param('years', 3), 3)))"
        )
        desc = "已生成基于 `Decimal` 的复利终值函数公式（支持 `rate`、`years` 多变量输入）。"
    elif any(k in p for k in ("异常", "过滤", "剔除", "中位数", "标准差")):
        code = (
            f"vals = [x for x in nums(\"{rng}\") if x > 0]\n"
            "if len(vals) >= 3:\n"
            "    avg = stats.mean(vals)\n"
            "    sd = stats.stdev(vals)\n"
            "    clean = [x for x in vals if abs(x - avg) <= 2 * sd]\n"
            "    result = round(sum(clean) / len(clean), 2) if clean else 0\n"
            "else:\n"
            "    result = round(sum(vals) / len(vals), 2) if vals else 0"
        )
        desc = f"已生成自动剔除 2σ 异常值后的均值计算公式（区域 `{rng}`）。"
    else:
        code = (
            "def calc_value(vals, factor=1.0):\n"
            "    clean = [num(x, 0) for x in vals if x not in ('', None)]\n"
            "    return round(sum(clean) * factor, 2)\n\n"
            f"result = calc_value(rng(\"{rng}\"), num(param('factor', 1.0), 1.0))"
        )
        desc = f"已生成通用安全聚合函数公式（区域 `{rng}`，支持多变量 `factor` 调节）。"

    return {"code": code, "description": desc, "mode": "offline_py_gen"}


@security_ai_router.post("/ai/gen-py-formula")
def ai_gen_py_formula_endpoint(payload: AiGenPyFormulaPayload) -> dict[str, Any]:
    """AI 一句话生成可直接在 =PY: 沙箱执行的 Python 公式代码（支持自定义函数与多变量）。"""
    res = _generate_py_formula_code(payload.prompt, auto_range=payload.auto_range)
    return {"ok": True, **res}


class AiGenInteractionsPayload(BaseModel):
    prompt: str = Field(..., min_length=2, max_length=1200)
    widgets: list[dict[str, Any]] = Field(default_factory=list)
    vars: dict[str, Any] = Field(default_factory=dict)


@security_ai_router.post("/ai/gen-interactions")
def ai_gen_interactions_endpoint(payload: AiGenInteractionsPayload) -> dict[str, Any]:
    """v18.2 AI 一句话生成大屏 Qt Signal-Slot 联动规则（支持离线语义规则引擎，精准匹配画布组件与条件守卫）。"""
    import re as _re
    import secrets as _sec

    text = str(payload.prompt or "").strip()
    widgets = [w for w in (payload.widgets or []) if isinstance(w, dict) and w.get("id")]

    def _find_widget(keywords: list[str], preferred_types: list[str] | None = None, exclude_id: str = "") -> dict[str, Any] | None:
        # 优先匹配标题/ID 直接命中
        for w in widgets:
            if w["id"] == exclude_id:
                continue
            hay = f"{w.get('title', '')} {w.get('id', '')}".lower()
            if any(k.lower() in hay for k in keywords if k):
                return w
        # 其次匹配组件类型
        if preferred_types:
            for pt in preferred_types:
                for w in widgets:
                    if w["id"] != exclude_id and w.get("type") == pt:
                        return w
        return None

    # 识别源组件与信号
    src_candidates = [
        (["滑块", "slider", "阈值"], ["ctrl_slider"], "onChange"),
        (["微调", "spinbox", "定值"], ["ctrl_spinbox"], "onChange"),
        (["按钮", "button", "点击"], ["ctrl_button"], "onClick"),
        (["下拉", "select", "选择"], ["ctrl_select"], "onChange"),
        (["树", "tree", "节点"], ["ctrl_tree"], "onNodeClick"),
        (["开关", "switch"], ["ctrl_switch"], "onToggle"),
        (["复选", "checkbox"], ["ctrl_checkbox"], "onChange"),
        (["输入", "input", "文本"], ["ctrl_input", "ctrl_textarea"], "onChange"),
        (["表格", "台账", "table", "单元格"], ["table"], "onCellClick"),
        (["时间范围", "daterange"], ["ctrl_date_range"], "onChange"),
        (["日期", "date"], ["ctrl_date"], "onChange"),
    ]
    src_w: dict[str, Any] | None = None
    src_sig = "onChange"
    for kws, types, sig in src_candidates:
        if any(k in text.lower() for k in kws):
            cand = _find_widget(kws, types)
            if cand:
                src_w = cand
                src_sig = sig
                break
    if not src_w and widgets:
        src_w = next((w for w in widgets if str(w.get("type", "")).startswith("ctrl_")), widgets[0])
        if src_w.get("type") == "ctrl_button":
            src_sig = "onClick"
        elif src_w.get("type") == "ctrl_tree":
            src_sig = "onNodeClick"
        elif src_w.get("type") == "ctrl_switch":
            src_sig = "onToggle"

    if "双击" in text and src_w:
        if src_w.get("type") == "table":
            src_sig = "onCellDblClick"
        elif src_w.get("type") == "ctrl_tree":
            src_sig = "onNodeDblClick"

    # 解析条件守卫（如 "超过 90" / "大于 80" / "低于 30"）
    cond: dict[str, str] | None = None
    m_cond = _re.search(r"(超过|大于等于|大于|高于|>=|>|低于|小于等于|小于|<=|<|等于|=)\s*(-?\d+(?:\.\d+)?)", text)
    if m_cond:
        op_raw, num_s = m_cond.group(1), m_cond.group(2)
        op_map = {
            "超过": "gt", "大于": "gt", "高于": "gt", ">": "gt",
            "大于等于": "gte", ">=": "gte",
            "低于": "lt", "小于": "lt", "<": "lt",
            "小于等于": "lte", "<=": "lte",
            "等于": "eq", "=": "eq",
        }
        cond = {"left": "{{event.value}}", "op": op_map.get(op_raw, "gt"), "right": num_s}

    generated: list[dict[str, Any]] = []
    src_id = src_w["id"] if src_w else ""

    # 识别多个目标动作
    if any(k in text for k in ["进度条", "负荷条", "progress"]):
        tw = _find_widget(["进度", "负荷", "progress"], ["ctrl_progress_bar"], exclude_id=src_id)
        if tw and src_id:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_widget_value",
                "targetId": tw["id"],
                "params": {"value": "{{event.value}}"},
            })

    if any(k in text for k in ["数码管", "lcd"]):
        tw = _find_widget(["数码管", "lcd"], ["ctrl_lcd"], exclude_id=src_id)
        if tw and src_id:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_widget_value",
                "targetId": tw["id"],
                "params": {"value": "{{event.value}}"},
            })

    if any(k in text for k in ["信号灯", "状态灯", "led", "变红", "告警灯", "变绿"]):
        tw = _find_widget(["信号灯", "状态灯", "led"], ["ctrl_led"], exclude_id=src_id)
        if tw and src_id:
            val_led = "danger" if any(k in text for k in ["红", "告警", "过载", "超"]) else ("warn" if "黄" in text or "预警" in text else "ok")
            rule_led: dict[str, Any] = {
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_widget_value",
                "targetId": tw["id"],
                "params": {"value": val_led},
            }
            if cond:
                rule_led["condition"] = cond
            generated.append(rule_led)

    if any(k in text for k in ["终端", "日志", "回显", "log"]):
        tw = _find_widget(["终端", "日志", "回显", "log"], ["ctrl_log"], exclude_id=src_id)
        if tw and src_id:
            rule_log: dict[str, Any] = {
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_widget_value",
                "targetId": tw["id"],
                "params": {"value": f"[{src_w.get('title') or src_id}] 触发 {src_sig} = {{{{event.value}}}}", "level": "warn" if cond else "info"},
            }
            if cond:
                rule_log["condition"] = cond
            generated.append(rule_log)

    if any(k in text for k in ["弹窗", "dialog", "打开窗口"]):
        tw = _find_widget(["弹窗", "dialog"], ["ctrl_dialog"], exclude_id=src_id)
        if tw and src_id:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "open_dialog",
                "targetId": tw["id"],
                "params": {},
            })

    if any(k in text for k in ["页签", "切换tab", "tab"]):
        tw = _find_widget(["页签", "tab", "工作区"], ["ctrl_tab_container", "ctrl_stack_container"], exclude_id=src_id)
        if tw and src_id:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "switch_tab",
                "targetId": tw["id"],
                "params": {"tabKey": "{{event.value}}"},
            })

    if any(k in text for k in ["广播", "消息", "通知"]):
        tw = _find_widget(["终端", "log"], ["ctrl_log"], exclude_id=src_id)
        if src_id:
            rule_msg: dict[str, Any] = {
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "send_web_message",
                "targetId": tw["id"] if tw else "",
                "params": {"channel": "broadcast", "title": "AI 生成联动通知", "content": "当前值={{event.value}}"},
            }
            if cond:
                rule_msg["condition"] = cond
            generated.append(rule_msg)

    if any(k in text for k in ["刷新", "图表", "refresh"]):
        tw = _find_widget(["图表", "趋势", "对比", "台账"], ["line", "bar", "table"], exclude_id=src_id)
        if tw and src_id:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "refresh_widget",
                "targetId": tw["id"],
                "params": {"queryParams": {}},
            })

    # 兜底：若未命中具体目标关键词，连向第一个 QLabel 或更新状态变量
    if not generated and src_id:
        tw_lbl = _find_widget(["标签", "label", "回显"], ["ctrl_label"], exclude_id=src_id)
        if tw_lbl:
            rule_fb: dict[str, Any] = {
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_widget_value",
                "targetId": tw_lbl["id"],
                "params": {"value": "{{event.value}}"},
            }
            if cond:
                rule_fb["condition"] = cond
            generated.append(rule_fb)
        else:
            generated.append({
                "id": f"ix_ai_{_sec.token_hex(3)}",
                "sourceId": src_id,
                "signal": src_sig,
                "slot": "set_var",
                "targetId": "",
                "params": {"varName": "val", "value": "{{event.value}}"},
            })

    return {
        "ok": True,
        "interactions": generated,
        "explanation": f"已基于画布组件自动生成 {len(generated)} 条 Signal-Slot 联动规则（源控件：{src_w.get('title') if src_w else src_id}）。",
    }


@security_ai_router.post("/reports/eval-python-formula")
def eval_python_formula_endpoint(payload: PyFormulaEvalPayload) -> dict[str, Any]:
    """在安全 AST 沙箱中实时试算报表 =PY(...) / =PY: 公式；支持自动注入数据集首行真实样本替代占位符。"""
    import re as _re
    from backend.services.datasource_service import execute_dataset_by_code
    from backend.services.formula_engine import FormulaEvaluator, to_number

    raw_cells: dict[str, Any] = dict(payload.cells or {})
    live_sampled = False
    sample_datasets: list[str] = []

    if payload.use_live_data and raw_cells:
        bind_agg_re = _re.compile(r"#\{([a-zA-Z0-9_]+)\.(sum|avg|min|max|count|first)\(([a-zA-Z0-9_]+)\)\}")
        bind_fld_re = _re.compile(r"#\{([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)\}")
        ds_codes_needed: set[str] = set()
        for val in raw_cells.values():
            if isinstance(val, str) and "#{" in val:
                for m in bind_agg_re.finditer(val):
                    ds_codes_needed.add(m.group(1))
                for m in bind_fld_re.finditer(val):
                    if m.group(1) not in ("_today", "_now"):
                        ds_codes_needed.add(m.group(1))

        ds_rows_map: dict[str, list[dict[str, Any]]] = {}
        for dsc in sorted(ds_codes_needed):
            try:
                res_ds = execute_dataset_by_code(dsc, runtime_params={}, limit=20)
                rows_ds = list((res_ds or {}).get("rows") or [])
                if rows_ds:
                    ds_rows_map[dsc] = rows_ds
                    sample_datasets.append(dsc)
            except Exception:
                continue

        if ds_rows_map:
            def _resolve_placeholder(val: Any) -> Any:
                if not isinstance(val, str) or "#{" not in val:
                    return val
                s_val = val.strip()
                m_agg = bind_agg_re.fullmatch(s_val)
                if m_agg:
                    dsc, agg, fld = m_agg.group(1), m_agg.group(2).lower(), m_agg.group(3)
                    rows_ds = ds_rows_map.get(dsc)
                    if rows_ds:
                        if agg == "count":
                            return len(rows_ds)
                        if agg == "first":
                            return rows_ds[0].get(fld, "")
                        nums = [n for r in rows_ds if (n := to_number(r.get(fld))) is not None]
                        if nums:
                            if agg == "sum":
                                return sum(nums)
                            if agg == "avg":
                                return sum(nums) / len(nums)
                            if agg == "min":
                                return min(nums)
                            if agg == "max":
                                return max(nums)
                m_fld = bind_fld_re.fullmatch(s_val)
                if m_fld:
                    dsc, fld = m_fld.group(1), m_fld.group(2)
                    rows_ds = ds_rows_map.get(dsc)
                    if rows_ds and fld in rows_ds[0]:
                        return rows_ds[0][fld]
                return val

            for k, v in list(raw_cells.items()):
                nv = _resolve_placeholder(v)
                if nv != v:
                    raw_cells[k] = nv
                    live_sampled = True

    visiting: set[tuple[int, int]] = set()
    engine_holder: list[FormulaEvaluator] = []

    def _get_cell(r: int, c: int) -> Any:
        val = raw_cells.get(f"{r},{c}", "")
        if isinstance(val, str) and val.startswith("=") and (r, c) not in visiting and engine_holder:
            visiting.add((r, c))
            try:
                return engine_holder[0].evaluate_formula(val, cur_row=r)
            finally:
                visiting.discard((r, c))
        n = to_number(val)
        return n if n is not None and not isinstance(val, bool) else val

    eng = FormulaEvaluator(_get_cell, py_params=dict(payload.variables or {}))
    engine_holder.append(eng)
    eng._cur_row = max(0, int(payload.cur_row or 0))
    try:
        res = eng._eval_python_formula(payload.code, extra_vars=dict(payload.variables or {}))
        return {
            "ok": True,
            "result": res,
            "type": type(res).__name__,
            "live_sampled": live_sampled,
            "sample_datasets": sample_datasets,
        }
    except Exception as exc:
        return {
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}",
            "live_sampled": live_sampled,
            "sample_datasets": sample_datasets,
        }
