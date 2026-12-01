"""安全合规（登出/续期/嵌入票据/ACL/RLS）与 Chat2BI 独立子路由模块。"""

from __future__ import annotations

import json
import secrets
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field

from backend.db import get_meta_conn, now_iso
from backend.services.auth_service import (
    consume_embed_ticket,
    get_current_user_ctx,
    get_secret_security_status,
    issue_embed_ticket,
    revoke_session,
    sign_session,
    verify_session,
)
from backend.services.cache_service import query_cache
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
    uname = payload.username or ctx.get("username") or "guest"
    role = payload.role or ("viewer" if ctx.get("role") == "admin" else (ctx.get("role") or "viewer"))
    tenant_id = payload.tenant_id or ctx.get("tenant_id") or "default"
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
    vision_model: str = Field(default="offline-vision-v1", max_length=120)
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
    scene_code: str = Field(default="general", max_length=64)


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
    """保存 AI 助手模型参数（api_key 自动静态加密，热生效无需重启）。"""
    return save_ai_runtime_config(payload.model_dump())


@security_ai_router.post("/ai/config/test")
def test_ai_config_endpoint(payload: AiConfigPayload | None = None) -> dict[str, Any]:
    """探测 AI 模型连通性（offline 模式或外部兼容接口）。"""
    return test_ai_runtime_config(payload.model_dump() if payload else None)


@security_ai_router.post("/ai/from-screenshot")
def ai_from_screenshot_endpoint(payload: AiScreenshotPayload) -> dict[str, Any]:
    """上传报表/大屏/文档截图，AI 自动识别结构并落库生成可编辑可视化模板。"""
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
    sc = (payload.scene_code or "general").strip() or "general"

    with get_meta_conn() as conn:
        if tt == "dashboard":
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'ai_shot', ?, ?, ?, ?, ?)",
                (gen["title"], code, sc, f"由 AI 截图还原生成（{gen['detected']['width']}x{gen['detected']['height']}）", cfg_str, ts, ts),
            )
        else:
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
        "detected": gen["detected"],
        "mode": gen["mode"],
    }


@security_ai_router.post("/ai/refine")
def ai_refine_template_endpoint(payload: AiRefinePayload) -> dict[str, Any]:
    """对话式 AI 修改优化已有报表/大屏/文档：先自动留存版本快照支持回滚，再增量更新配置。"""
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    tbl = tbl_map[payload.target_type]
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ? AND deleted_at = ''", (payload.target_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标模板不存在")
        cur_cfg = json.loads(row["config_json"] or "{}")
        # 修改前自动保存历史版本快照（确保对话式修改随时可一键回滚）
        ver_cnt = conn.execute(
            "SELECT COALESCE(MAX(version_no), 0) FROM versions WHERE target_type = ? AND target_id = ?",
            (payload.target_type, payload.target_id),
        ).fetchone()[0]
        ver_cur = conn.execute(
            "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (payload.target_type, payload.target_id, int(ver_cnt) + 1, row["name"], f"AI 优化前自动快照：{payload.instruction[:30]}", row["config_json"], ts),
        )
        snap_id = int(ver_cur.lastrowid)
        refined = ai_refine_template(payload.target_type, cur_cfg, payload.instruction, current_name=row["name"])
        new_cfg_str = json.dumps(refined["config"], ensure_ascii=False)
        conn.execute(
            f"UPDATE {tbl} SET name = ?, config_json = ?, updated_at = ? WHERE id = ?",
            (refined["name"] or row["name"], new_cfg_str, ts, payload.target_id),
        )

    return {
        "ok": True,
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


@security_ai_router.post("/ai/doc-analyze")
def ai_doc_analyze_endpoint(payload: AiDocAnalyzePayload) -> dict[str, Any]:
    """文档模板内嵌 AI 分析插件试跑接口：结合整篇文档上下文与预设提示词即时生成分析结果。"""
    from backend.services.datasource_service import execute_dataset_by_code
    from backend.services.document_engine import render_document

    ctx_blocks = list(payload.blocks or [])
    if payload.document_id and not ctx_blocks:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT config_json FROM documents WHERE id = ?", (payload.document_id,)).fetchone()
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
    )


class AiCopilotPayload(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=600)
    context: dict[str, Any] = Field(default_factory=dict)
    image_base64: str | None = Field(default=None)


@security_ai_router.post("/ai/copilot")
def ai_copilot_dispatch(payload: AiCopilotPayload) -> dict[str, Any]:
    """浮动 AI Copilot 统一一句话路由：根据当前态上下文自动分发新建场景、新建模板、模板修改、截图还原、Chat2BI 与多端切换。"""
    import re as _re

    prompt = (payload.prompt or "").strip()
    ctx = payload.context or {}
    cur_scene = str(ctx.get("active_scene") or "general").strip() or "general"
    cur_type = str(ctx.get("target_type") or "").strip().lower()
    cur_id = int(ctx.get("target_id") or 0)
    ts = now_iso()

    # 1. 携带截图 -> 直接截图还原可编辑模板
    if payload.image_base64 and len(payload.image_base64) > 32:
        shot_res = ai_from_screenshot_endpoint(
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

    # 4. 当前态模板修改优化（在设计器中打开着具体模板，且指令为修改/优化/新增控件/换主题/加预警/改标题等）
    modify_kws = (
        "修改", "优化", "改为", "换成", "切换", "配色", "主题", "标题", "预警", "标红", "冻结",
        "水印", "签字", "摘要", "轮播", "刷新", "echarts", "炫酷", "桑基", "旭日", "树图",
        "热力", "拓扑", "玫瑰", "箱线", "盒须", "k线", "象形", "平行", "河流", "涟漪", "ai分析", "ai插件",
    )
    create_kws = ("新建", "创建", "做一个", "做一张", "生成一份", "生成一个", "帮我做")
    is_create_tpl = any(k in prompt for k in create_kws) and any(k in prompt for k in ("报表", "表单", "大屏", "看板", "仪表盘", "文档", "报告", "套件"))
    if cur_type in ("report", "dashboard", "document") and cur_id > 0 and not is_create_tpl and any(k in prompt.lower() for k in modify_kws):
        ref = ai_refine_template_endpoint(AiRefinePayload(target_type=cur_type, target_id=cur_id, instruction=prompt))
        return {
            "ok": True,
            "intent": "refine_current",
            "reply": f"已在当前模板（{cur_type} #{cur_id}）完成优化（备份快照 v{ref['snapshot_version']}）：{'；'.join(ref['changes'])}",
            "action": {"type": "reload_current", "target_type": cur_type, "id": cur_id},
            "data": ref,
        }

    # 5. 新建模板（报表 / 大屏 / 仪表盘 / 文档 / 三端套件）
    if is_create_tpl or any(k in prompt for k in ("大屏", "报表", "表单", "看板", "仪表盘", "文档", "报告", "套件")):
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

    # 6. 默认回落至 Chat2BI 对话式智能数据分析
    analysis = chat2bi_analyze(prompt)
    return {
        "ok": True,
        "intent": "chat2bi",
        "reply": analysis["answer"],
        "action": {"type": "show_chat2bi"},
        "data": analysis,
    }


class PyFormulaEvalPayload(BaseModel):
    code: str = Field(..., min_length=1, max_length=2500)
    cells: dict[str, Any] = Field(default_factory=dict)
    cur_row: int = 0


@security_ai_router.post("/reports/eval-python-formula")
def eval_python_formula_endpoint(payload: PyFormulaEvalPayload) -> dict[str, Any]:
    """在安全 AST 沙箱中实时试算报表 =PY(...) / =PY: 公式，返回计算值或精准报错信息。"""
    from backend.services.formula_engine import FormulaEvaluator, to_number

    raw_cells = payload.cells or {}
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

    eng = FormulaEvaluator(_get_cell)
    engine_holder.append(eng)
    eng._cur_row = max(0, int(payload.cur_row or 0))
    try:
        res = eng._eval_python_formula(payload.code)
        return {"ok": True, "result": res, "type": type(res).__name__}
    except Exception as exc:
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
