"""DeepSeek + MCP Agent Harness 核心引擎（v22.4）。

将平台 50+ 个标准化 MCP 工具直接挂载到 Agent Harness 循环中，为浮动 AI 助手提供：
1. 原生 DeepSeek V3 (`deepseek-chat`) / DeepSeek R1 (`deepseek-reasoner`) 及 OpenAI 兼容端点的真流式 ReAct 多步工具调用；
2. 实时推送 SSE 事件流：`status` / `reasoning`（R1 思维链）/ `tool_start` / `tool_result` / `approval_required` / `delta` / `done`；
3. Human-in-the-Loop 安全护栏：拦截 `high_risk` 工具调用并挂起生成 `approval_id`，由用户在前端交互确认或拒绝后再执行；
4. 多轮会话上下文记忆（线程安全 LRU 会话存储）与结构化前端 UI 联动动作提取；
5. 离线模式无缝降级：未配置外部 API Key 时仍走统一 Harness 工具事件协议，支持一键建站/打包/组件形状查询/高危确认与离线 Chat2BI。
"""

from __future__ import annotations

import json
import re
import threading
import time
import uuid
from typing import Any, Callable, Iterator

import httpx

from backend.services.mcp_server import _check_tool_security, _mask_secrets, _write_mcp_audit, registry
from backend.services.smart_generator import _validate_ai_api_url, get_ai_runtime_config

# 精选高频核心工具集（控制 DeepSeek Tool Calling prompt token 成本，同时覆盖四端创作、数据查询、导出、建站与高危控机）
_HARNESS_CORE_TOOLS: tuple[str, ...] = (
    "platform_overview",
    "platform_manual_search",
    "scene_list",
    "scene_create",
    "datasource_list",
    "datasource_schema",
    "dataset_list",
    "dataset_query",
    "dataset_create",
    "template_list",
    "template_delete",
    "report_get",
    "report_smart_generate",
    "report_render",
    "report_export",
    "report_eval_python",
    "dashboard_get",
    "dashboard_smart_generate",
    "dashboard_data",
    "document_get",
    "document_smart_generate",
    "document_render",
    "document_export",
    "ai_nl_query",
    "ai_chat2bi",
    "website_presets",
    "website_list",
    "website_get",
    "website_generate_from_scene",
    "website_save",
    "website_clone",
    "website_publish",
    "website_package",
    "website_delete",
    "widget_catalog",
    "widget_shapes_catalog",
    "action_list_commands",
    "action_exec_command",
    "action_dataset_writeback",
    "action_db_mutate",
    "action_writeback_rollback",
)


# ======================== 线程安全会话与高危审批存储 ========================


class _HarnessStore:
    """线程安全多轮会话记忆与高危操作审批挂起池。"""

    def __init__(self, max_sessions: int = 128, approval_ttl_sec: int = 900) -> None:
        self._lock = threading.Lock()
        self._max_sessions = max_sessions
        self._approval_ttl = approval_ttl_sec
        self._sessions: dict[str, dict[str, Any]] = {}
        self._approvals: dict[str, dict[str, Any]] = {}

    def get_history(self, session_id: str) -> list[dict[str, Any]]:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                return []
            s["ts"] = time.time()
            return list(s.get("messages") or [])

    def append_turn(self, session_id: str, user_msg: str, assistant_msg: str) -> None:
        with self._lock:
            now = time.time()
            s = self._sessions.setdefault(session_id, {"ts": now, "messages": []})
            s["ts"] = now
            msgs: list[dict[str, Any]] = s["messages"]
            if user_msg:
                msgs.append({"role": "user", "content": user_msg})
            if assistant_msg:
                msgs.append({"role": "assistant", "content": assistant_msg})
            if len(msgs) > 24:
                s["messages"] = msgs[-24:]
            if len(self._sessions) > self._max_sessions:
                oldest = sorted(self._sessions.items(), key=lambda kv: kv[1]["ts"])[:16]
                for k, _ in oldest:
                    self._sessions.pop(k, None)

    def clear_session(self, session_id: str) -> bool:
        with self._lock:
            return self._sessions.pop(session_id, None) is not None

    def create_approval(
        self,
        *,
        session_id: str,
        tool_name: str,
        tool_title: str,
        risk_tag: str,
        arguments: dict[str, Any],
        summary: str,
    ) -> dict[str, Any]:
        aid = f"apr_{uuid.uuid4().hex[:12]}"
        item = {
            "approval_id": aid,
            "session_id": session_id,
            "tool_name": tool_name,
            "tool_title": tool_title,
            "risk_tag": risk_tag,
            "arguments": arguments,
            "masked_arguments": _mask_secrets(arguments),
            "summary": summary,
            "status": "pending",
            "created_at": time.time(),
        }
        with self._lock:
            now = time.time()
            expired = [k for k, v in self._approvals.items() if now - v["created_at"] > self._approval_ttl]
            for k in expired:
                self._approvals.pop(k, None)
            self._approvals[aid] = item
        return item

    def pop_approval(self, approval_id: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._approvals.pop(approval_id, None)
            if not item:
                return None
            if time.time() - item["created_at"] > self._approval_ttl:
                return None
            return item


harness_store = _HarnessStore()


# ======================== MCP -> OpenAI Tools 转换与 UI 动作提取 ========================


def build_harness_openai_tools() -> list[dict[str, Any]]:
    """将 MCP 注册表中的核心工具转换为 DeepSeek / OpenAI 标准 function calling tools 定义。"""
    tools: list[dict[str, Any]] = []
    for name in _HARNESS_CORE_TOOLS:
        item = registry.get(name)
        if not item:
            continue
        schema = json.loads(json.dumps(item.definition.get("inputSchema") or {"type": "object", "properties": {}}))
        # 高危工具的 confirm 字段由 Harness 人类审批流统一控制，避免模型自行伪造 confirm=true
        if item.confirm_required and isinstance(schema.get("properties"), dict):
            schema["properties"].pop("confirm", None)
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": item.name,
                    "description": item.definition.get("description", item.name)[:300],
                    "parameters": schema,
                },
            }
        )
    return tools


def get_harness_status() -> dict[str, Any]:
    """返回当前 AI Agent Harness 运行态信息（供前端状态徽标与监控使用）。"""
    cfg = get_ai_runtime_config(mask_key=True)
    provider = str(cfg.get("provider") or "offline").lower()
    api_url = str(cfg.get("api_url") or "").strip()
    model = str(cfg.get("model") or "offline-semantic-v2")
    has_key = bool(cfg.get("has_api_key"))
    is_live_llm = provider != "offline" and bool(api_url) and (has_key or provider == "ollama")
    all_tools = registry.list_definitions()
    return {
        "ok": True,
        "provider": provider,
        "model": model,
        "mode": "deepseek_harness" if (is_live_llm and "deepseek" in (provider + model).lower()) else ("llm_harness" if is_live_llm else "offline_harness"),
        "live_llm": is_live_llm,
        "has_api_key": has_key,
        "supports_reasoning": "reasoner" in model.lower() or "r1" in model.lower(),
        "tool_count": len(all_tools),
        "harness_tool_count": len(build_harness_openai_tools()),
        "high_risk_count": len(registry.high_risk_tools()),
    }


def _extract_ui_actions_from_tool(tool_name: str, result: Any) -> list[dict[str, Any]]:
    """根据工具执行结果自动提取前端可直接点击交互的 UI 动作按钮。"""
    if not isinstance(result, dict):
        return []
    actions: list[dict[str, Any]] = []

    if tool_name in ("website_generate_from_scene", "website_save", "website_clone", "website_publish"):
        sid = result.get("id")
        code = result.get("code")
        name = result.get("name") or code or "网站"
        if sid:
            actions.append({"type": "open_website", "label": f"🌐 打开网站设计器「{name}」", "site_id": int(sid), "code": str(code or "")})
        if code:
            actions.append({"type": "open_url", "label": f"↗ 打开线上站 /site/{code}", "url": f"/site/{code}"})
    elif tool_name == "website_package" and result.get("download_url"):
        actions.append({
            "type": "download_url",
            "label": f"📦 下载离线发布包 ({result.get('filename') or 'site.zip'})",
            "url": str(result["download_url"]),
            "filename": str(result.get("filename") or "site.zip"),
        })
    elif tool_name in ("report_smart_generate", "dashboard_smart_generate", "document_smart_generate"):
        saved = result.get("saved") if isinstance(result.get("saved"), dict) else result
        tid = saved.get("id")
        ttype = "report" if tool_name.startswith("report_") else ("dashboard" if tool_name.startswith("dashboard_") else "document")
        if tid:
            lbl_map = {"report": "表单设计器", "dashboard": "大屏设计器", "document": "文档设计器"}
            actions.append({"type": "open_template", "label": f"🎨 在{lbl_map[ttype]}中打开", "target_type": ttype, "id": int(tid)})
    elif tool_name in ("report_export", "document_export") and result.get("download_url"):
        actions.append({
            "type": "download_url",
            "label": f"📥 下载 {str(result.get('format') or '').upper()} ({result.get('filename') or 'file'})",
            "url": str(result["download_url"]),
            "filename": str(result.get("filename") or ""),
        })
    elif tool_name == "scene_create" and result.get("code"):
        actions.append({
            "type": "switch_scene",
            "label": f"🧭 切换至场景「{result.get('name') or result['code']}」",
            "scene_code": str(result["code"]),
            "scene_name": str(result.get("name") or ""),
        })
    return actions


def _summarize_tool_result(result: Any, max_len: int = 360) -> str:
    """将工具返回结果压缩为简短摘要，供前端轨迹展示与回传 LLM。"""
    try:
        txt = json.dumps(result, ensure_ascii=False, default=str)
    except Exception:
        txt = str(result)
    if len(txt) <= max_len:
        return txt
    return txt[:max_len] + f"…(共 {len(txt)} 字符)"


def _execute_harness_tool(
    tool_name: str,
    arguments: dict[str, Any],
    *,
    session_id: str,
    approved: bool = False,
) -> tuple[str, dict[str, Any]]:
    """通过 MCP 安全护栏执行单个工具。

    返回 (status, payload)：
    - status == "approval_required": 高危工具需要前端人工确认
    - status == "ok": 执行成功
    - status == "error": 被只读模式拦截或执行报错
    """
    tool = registry.get(tool_name)
    if not tool:
        return "error", {"error": f"未知工具: {tool_name}"}

    call_args = dict(arguments or {})
    if tool.confirm_required and not approved:
        # 无论模型是否传入 confirm，必须经过前端人工点击确认
        call_args.pop("confirm", None)
        summary = f"{tool.risk_tag} {tool.definition.get('annotations', {}).get('title', tool.name)}"
        apr = harness_store.create_approval(
            session_id=session_id,
            tool_name=tool.name,
            tool_title=str(tool.definition.get("annotations", {}).get("title") or tool.name),
            risk_tag=tool.risk_tag,
            arguments=call_args,
            summary=summary,
        )
        _write_mcp_audit(tool.name, 403, f"HARNESS_PENDING_APPROVAL({apr['approval_id']})")
        return "approval_required", apr

    if approved and tool.confirm_required:
        call_args["confirm"] = True

    blocked = _check_tool_security(tool, call_args)
    if blocked is not None:
        _write_mcp_audit(tool.name, 403, f"HARNESS_BLOCKED({blocked.get('reason')})")
        return "error", blocked

    t0 = time.perf_counter()
    try:
        res = tool.handler(call_args)
        ms = int((time.perf_counter() - t0) * 1000)
        _write_mcp_audit(tool.name, 200, f"HARNESS_OK {ms}ms")
        return "ok", {"result": res, "elapsed_ms": ms}
    except Exception as exc:
        ms = int((time.perf_counter() - t0) * 1000)
        _write_mcp_audit(tool.name, 500, f"HARNESS_ERR: {exc}")
        return "error", {"error": str(exc), "elapsed_ms": ms}


def resolve_harness_approval(approval_id: str, *, approved: bool, session_id: str = "") -> dict[str, Any]:
    """处理前端用户在高危确认卡片上的点击（确认执行或拒绝）。"""
    apr = harness_store.pop_approval(approval_id)
    if not apr:
        return {"ok": False, "error": "该确认单不存在或已过期，请重新发起指令。"}
    sid = session_id or apr["session_id"]
    if not approved:
        msg = f"已取消高危操作：{apr['tool_title']}（`{apr['tool_name']}`），未产生任何变更。"
        harness_store.append_turn(sid, "", msg)
        return {"ok": True, "approved": False, "tool_name": apr["tool_name"], "reply": msg, "actions": []}

    st, payload = _execute_harness_tool(apr["tool_name"], apr["arguments"], session_id=sid, approved=True)
    if st == "ok":
        res = payload["result"]
        actions = _extract_ui_actions_from_tool(apr["tool_name"], res)
        msg = f"已确认并执行 `{apr['tool_name']}`（耗时 {payload.get('elapsed_ms', 0)}ms）。\n结果：{_summarize_tool_result(res, 260)}"
        harness_store.append_turn(sid, "", msg)
        return {"ok": True, "approved": True, "tool_name": apr["tool_name"], "result": res, "reply": msg, "actions": actions}
    err_msg = payload.get("message") or payload.get("error") or "执行失败"
    return {"ok": False, "approved": True, "tool_name": apr["tool_name"], "error": err_msg, "reply": f"执行失败：{err_msg}"}


# ======================== DeepSeek / OpenAI 兼容流式调用 ========================


def _build_system_prompt(context: dict[str, Any], cfg: dict[str, Any]) -> str:
    view = str(context.get("view") or "workspace")
    scene = str(context.get("active_scene") or "general")
    ttype = str(context.get("target_type") or "")
    tid = context.get("target_id") or ""
    custom_sys = str(cfg.get("system_prompt") or "").strip()
    return (
        f"{custom_sys or '你是 Report 企业级报表/大屏/文档/网站设计器平台的实用型 AI 助手。'}\n"
        "工作准则：\n"
        "1. 始终使用简洁、准确的简体中文，直奔主题，严禁冗长客套。\n"
        "2. 优先调用已提供的平台工具完成真实操作（查数据、生成报表/大屏/文档、一键按场景建站/发布/打包离线 ZIP、查 9 款 Office 图表与 151 种矢量形状），不要编造平台内不存在的 ID 或数据。\n"
        "3. 生成报表/大屏/文档时，如需直接落库请将 `save` 设为 `true`。\n"
        "4. 涉及高危删除/写库/控机工具，直接正常发起工具调用即可，系统 Harness 会自动向用户弹出二次确认卡片。\n"
        f"当前前端上下文：视图=`{view}`，当前场景=`{scene}`，当前打开模板=`{ttype or '无'}` #{tid or '—'}。"
    )


def _stream_llm_round(
    *,
    api_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]],
    temperature: float,
    max_tokens: int,
    timeout_sec: float,
) -> Iterator[tuple[str, Any]]:
    """发起单轮 DeepSeek / OpenAI 兼容流式请求，实时产出 reasoning / delta，最后产出 turn_end。"""
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    is_reasoner = "reasoner" in model.lower() or "r1" in model.lower()
    body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": True,
        "max_tokens": max_tokens,
    }
    if not is_reasoner:
        body["temperature"] = temperature
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"

    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_calls_acc: dict[int, dict[str, Any]] = {}

    with httpx.Client(timeout=httpx.Timeout(timeout_sec, connect=15.0)) as client:
        with client.stream("POST", api_url, headers=headers, json=body) as resp:
            if resp.status_code >= 400:
                err_txt = resp.read().decode("utf-8", errors="ignore")[:320]
                raise RuntimeError(f"LLM HTTP {resp.status_code}: {err_txt}")

            for raw_line in resp.iter_lines():
                if not raw_line:
                    continue
                line = raw_line.strip()
                if not line.startswith("data:"):
                    continue
                data_s = line[5:].strip()
                if data_s == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_s)
                except Exception:
                    continue
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}

                rc = delta.get("reasoning_content")
                if rc:
                    reasoning_parts.append(str(rc))
                    yield ("reasoning", str(rc))

                ct = delta.get("content")
                if ct:
                    content_parts.append(str(ct))
                    yield ("delta", str(ct))

                for tc in (delta.get("tool_calls") or []):
                    idx = int(tc.get("index", 0))
                    acc = tool_calls_acc.setdefault(
                        idx,
                        {"id": tc.get("id") or f"call_{idx}_{uuid.uuid4().hex[:6]}", "type": "function", "function": {"name": "", "arguments": ""}},
                    )
                    if tc.get("id"):
                        acc["id"] = tc["id"]
                    fn = tc.get("function") or {}
                    if fn.get("name"):
                        acc["function"]["name"] += str(fn["name"])
                    if fn.get("arguments"):
                        acc["function"]["arguments"] += str(fn["arguments"])

    ordered_calls = [tool_calls_acc[i] for i in sorted(tool_calls_acc.keys()) if tool_calls_acc[i]["function"]["name"]]
    yield (
        "turn_end",
        {
            "content": "".join(content_parts),
            "reasoning": "".join(reasoning_parts),
            "tool_calls": ordered_calls,
        },
    )


# ======================== 离线智能 Harness（无 API Key 时的真工具执行闭环） ========================


def _run_offline_harness_stream(
    *,
    prompt: str,
    context: dict[str, Any],
    image_base64: str | None,
    history: list[dict[str, Any]],
    session_id: str,
    fallback_dispatcher: Callable[[], dict[str, Any]],
) -> Iterator[tuple[str, dict[str, Any]]]:
    """未配置外部 LLM Key 时的本地智能 Harness：优先识别高频新工具直接执行并推送标准事件流，其余无缝回退原离线引擎。"""
    cur_scene = str(context.get("active_scene") or "power_grid").strip() or "power_grid"
    tool_trace: list[dict[str, Any]] = []
    ui_actions: list[dict[str, Any]] = []
    suggested: list[str] = []

    def _run_one(tname: str, targs: dict[str, Any]) -> tuple[str, dict[str, Any]]:
        tmeta = registry.get(tname)
        title = str(tmeta.definition.get("annotations", {}).get("title") or tname) if tmeta else tname
        yield_start = {"tool": tname, "title": title, "arguments": _mask_secrets(targs)}
        return title, yield_start

    # 场景映射辅助
    scene_kw_map = [
        ("微电网", "microgrid"), ("新能源", "microgrid"), ("电力", "power_grid"), ("电网", "power_grid"),
        ("城市能源", "city_energy"), ("零碳", "zero_carbon"), ("园区", "zero_carbon"), ("通用", "general"),
    ]
    picked_scene = cur_scene
    for kw, sc in scene_kw_map:
        if kw in prompt:
            picked_scene = sc
            break

    # 1. 高危删除站点演示 / 真实确认流
    m_del_site = re.search(r"删除.*?(?:网站|站点).*?(?:#|id[=: ]*)(\d+)", prompt, re.IGNORECASE)
    if m_del_site or ("删除当前站点" in prompt and context.get("site_id")):
        sid = int(m_del_site.group(1)) if m_del_site else int(context.get("site_id") or 0)
        title, start_ev = _run_one("website_delete", {"site_id": sid})
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("website_delete", {"site_id": sid}, session_id=session_id)
        if st == "approval_required":
            yield ("approval_required", payload)
            reply = f"检测到高危操作「{title}」（站点 `#{sid}`），已暂停执行，请在下方卡片确认或取消。"
            yield ("delta", {"text": reply})
            yield ("done", {"ok": True, "session_id": session_id, "mode": "offline_harness", "model": "offline-harness-v22", "reply": reply, "tool_trace": tool_trace, "actions": [], "pending_approval": payload})
            return

    # 2. 按场景一键建站（支持顺便发布并打包离线 ZIP）
    if any(k in prompt for k in ("一键建站", "生成网站", "创建网站", "建一个网站", "建站")):
        want_pkg = any(k in prompt for k in ("打包", "zip", "离线"))
        want_pub = any(k in prompt for k in ("发布", "上线")) or want_pkg
        yield ("status", {"stage": "tool", "message": f"正在按场景 `{picked_scene}` 一键建站…"})
        targs = {"scene_code": picked_scene}
        title, start_ev = _run_one("website_generate_from_scene", targs)
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("website_generate_from_scene", targs, session_id=session_id)
        if st == "ok":
            site = payload["result"]
            tool_trace.append({"tool": "website_generate_from_scene", "title": title, "status": "ok", "elapsed_ms": payload["elapsed_ms"], "summary": f"已生成站点 {site['name']} (#{site['id']})"})
            yield ("tool_result", tool_trace[-1])
            ui_actions.extend(_extract_ui_actions_from_tool("website_generate_from_scene", site))
            sid = int(site["id"])
            lines = [f"已按场景 `{picked_scene}` 一键生成门户网站 **「{site['name']}」**（ID `#{sid}`，访问地址 `/site/{site['code']}`）。"]

            if want_pub:
                t2, s2 = _run_one("website_publish", {"site_id": sid, "publish": True})
                yield ("tool_start", s2)
                st2, p2 = _execute_harness_tool("website_publish", {"site_id": sid, "publish": True}, session_id=session_id)
                if st2 == "ok":
                    tool_trace.append({"tool": "website_publish", "title": t2, "status": "ok", "elapsed_ms": p2["elapsed_ms"], "summary": "已发布上线"})
                    yield ("tool_result", tool_trace[-1])
                    lines.append(f"- 已发布上线：`/site/{site['code']}`")

            if want_pkg:
                t3, s3 = _run_one("website_package", {"site_id": sid, "include_runtime": True})
                yield ("tool_start", s3)
                st3, p3 = _execute_harness_tool("website_package", {"site_id": sid, "include_runtime": True}, session_id=session_id)
                if st3 == "ok":
                    pkg = p3["result"]
                    tool_trace.append({"tool": "website_package", "title": t3, "status": "ok", "elapsed_ms": p3["elapsed_ms"], "summary": f"ZIP {pkg['bytes']//1024}KB"})
                    yield ("tool_result", tool_trace[-1])
                    ui_actions.extend(_extract_ui_actions_from_tool("website_package", pkg))
                    lines.append(f"- 已打包离线可独立运行 ZIP：`{pkg['filename']}`（{pkg['bytes']//1024} KB）")

            reply = "\n".join(lines)
            harness_store.append_turn(session_id, prompt, reply)
            yield ("delta", {"text": reply})
            yield ("done", {
                "ok": True,
                "session_id": session_id,
                "mode": "offline_harness",
                "model": "offline-harness-v22",
                "intent": "website_generate",
                "reply": reply,
                "tool_trace": tool_trace,
                "actions": ui_actions,
                "suggested_prompts": ["列出全部已建网站门户", "查看平台资产运行概览"],
            })
            return

    # 3. 列出全部已建网站
    if any(k in prompt for k in ("列出网站", "全部网站", "已建网站", "网站列表", "站点列表")):
        title, start_ev = _run_one("website_list", {})
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("website_list", {}, session_id=session_id)
        if st == "ok":
            res = payload["result"]
            tool_trace.append({"tool": "website_list", "title": title, "status": "ok", "elapsed_ms": payload["elapsed_ms"], "summary": f"共 {res['count']} 个站点"})
            yield ("tool_result", tool_trace[-1])
            lines = [f"当前平台共有 **{res['count']}** 个门户站点："] + [
                f"- **{it['name']}**（`{it['code']}` · {it['status']} · `/site/{it['code']}`）" for it in (res.get("items") or [])[:10]
            ]
            if res.get("items"):
                first = res["items"][0]
                ui_actions.append({"type": "open_website", "label": f"🌐 打开「{first['name']}」", "site_id": int(first["id"]), "code": first["code"]})
            reply = "\n".join(lines)
            harness_store.append_turn(session_id, prompt, reply)
            yield ("delta", {"text": reply})
            yield ("done", {"ok": True, "session_id": session_id, "mode": "offline_harness", "model": "offline-harness-v22", "reply": reply, "tool_trace": tool_trace, "actions": ui_actions})
            return

    # 4. 查询 151 种矢量形状目录
    if any(k in prompt for k in ("矢量形状", "形状目录", "形状 id", "形状ID", "151")):
        grp_kw = ""
        for g in ("流程图", "箭头", "标注", "星", "公式", "线条", "矩形"):
            if g in prompt:
                grp_kw = g
                break
        targs = {"group": grp_kw} if grp_kw else {}
        title, start_ev = _run_one("widget_shapes_catalog", targs)
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("widget_shapes_catalog", targs, session_id=session_id)
        if st == "ok":
            res = payload["result"]
            tool_trace.append({"tool": "widget_shapes_catalog", "title": title, "status": "ok", "elapsed_ms": payload["elapsed_ms"], "summary": f"匹配 {res['total_shapes']} / {res['catalog_total']} 种形状"})
            yield ("tool_result", tool_trace[-1])
            lines = [f"三端共享矢量形状目录（命中 **{res['total_shapes']}** / 总计 **{res['catalog_total']}** 种）："]
            for g in (res.get("groups") or [])[:8]:
                sample = "、".join(f"`{x['id']}`({x['name']})" for x in (g.get("items") or [])[:5])
                lines.append(f"- **{g['group']}**（{g['count']} 种）：{sample}…")
            reply = "\n".join(lines)
            harness_store.append_turn(session_id, prompt, reply)
            yield ("delta", {"text": reply})
            yield ("done", {"ok": True, "session_id": session_id, "mode": "offline_harness", "model": "offline-harness-v22", "reply": reply, "tool_trace": tool_trace, "actions": []})
            return

    # 5. 查询三端共享可视化组件目录 / 9 款 Office 图表
    if any(k in prompt for k in ("Office 图表", "Office图表", "补缺图表", "组件目录", "支持哪些图表", "特性曲线")):
        targs = {"group": "office_charts"} if "office" in prompt.lower() or "补缺" in prompt else {}
        title, start_ev = _run_one("widget_catalog", targs)
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("widget_catalog", targs, session_id=session_id)
        if st == "ok":
            res = payload["result"]
            tool_trace.append({"tool": "widget_catalog", "title": title, "status": "ok", "elapsed_ms": payload["elapsed_ms"], "summary": f"共 {res['total_widgets']} 款组件"})
            yield ("tool_result", tool_trace[-1])
            lines = [f"平台三端共享组件清单（当前命中 **{res['total_widgets']}** 款，另有 **{res['vector_shapes_total']}** 种矢量形状）："]
            for g in res.get("groups") or []:
                lines.append(f"**{g['title']}**：" + "、".join(f"`{x['type']}`({x['name']})" for x in g["items"][:10]))
            reply = "\n".join(lines)
            harness_store.append_turn(session_id, prompt, reply)
            yield ("delta", {"text": reply})
            yield ("done", {"ok": True, "session_id": session_id, "mode": "offline_harness", "model": "offline-harness-v22", "reply": reply, "tool_trace": tool_trace, "actions": []})
            return

    # 6. 平台运行概览
    if any(k in prompt for k in ("平台概览", "资产运行概览", "系统概览", "资产统计")):
        title, start_ev = _run_one("platform_overview", {})
        yield ("tool_start", start_ev)
        st, payload = _execute_harness_tool("platform_overview", {}, session_id=session_id)
        if st == "ok":
            res = payload["result"]
            cnt = res.get("counts") or {}
            tool_trace.append({"tool": "platform_overview", "title": title, "status": "ok", "elapsed_ms": payload["elapsed_ms"], "summary": "概览获取成功"})
            yield ("tool_result", tool_trace[-1])
            reply = (
                f"Report 平台当前运行概览（MCP `{res['server']['version']}` · 模式 `{res['runtime_mode']}`）：\n"
                f"- 业务场景：`{cnt.get('scenes', 0)}` · 数据源：`{cnt.get('datasources', 0)}` · 数据集：`{cnt.get('datasets', 0)}`\n"
                f"- 表单模板：`{cnt.get('reports', 0)}` · 大屏模板：`{cnt.get('dashboards', 0)}` · 文档模板：`{cnt.get('documents', 0)}` · 网站门户：`{cnt.get('web_sites', 0)}`\n"
                f"- 三端矢量形状：`{cnt.get('vector_shapes', 151)}` 种"
            )
            harness_store.append_turn(session_id, prompt, reply)
            yield ("delta", {"text": reply})
            yield ("done", {"ok": True, "session_id": session_id, "mode": "offline_harness", "model": "offline-harness-v22", "reply": reply, "tool_trace": tool_trace, "actions": []})
            return

    # 7. 回退到既有离线智能引擎（截图还原 / 场景 / 报表大屏文档生成 / 优化 / PY 公式 / Chat2BI）
    yield ("status", {"stage": "routing", "message": "离线引擎正在处理需求…"})
    legacy = fallback_dispatcher()
    reply_txt = str(legacy.get("reply") or "已完成")
    harness_store.append_turn(session_id, prompt, reply_txt)
    step = 24
    for i in range(0, len(reply_txt), step):
        yield ("delta", {"text": reply_txt[i : i + step]})
    legacy_out = {
        **legacy,
        "session_id": session_id,
        "mode": "offline_harness",
        "model": "offline-semantic-v2",
        "tool_trace": tool_trace,
        "actions": ui_actions,
        "suggested_prompts": suggested,
    }
    yield ("done", legacy_out)


# ======================== 统一对外流式入口 ========================


def run_harness_stream(
    *,
    prompt: str,
    context: dict[str, Any],
    image_base64: str | None = None,
    history: list[dict[str, Any]] | None = None,
    session_id: str = "",
    fallback_dispatcher: Callable[[], dict[str, Any]] | None = None,
    max_steps: int = 8,
) -> Iterator[tuple[str, dict[str, Any]]]:
    """DeepSeek + MCP Agent Harness 统一流式生成器。"""
    sid = (session_id or "").strip() or f"s_{uuid.uuid4().hex[:10]}"
    cfg = get_ai_runtime_config(mask_key=False)
    provider = str(cfg.get("provider") or "offline").lower()
    api_url = str(cfg.get("api_url") or "").strip()
    api_key = str(cfg.get("api_key") or "").strip()
    model = str(cfg.get("model") or "deepseek-chat").strip() or "deepseek-chat"
    timeout_sec = float(cfg.get("timeout_sec") or 45)
    temperature = float(cfg.get("temperature") if cfg.get("temperature") is not None else 0.2)
    max_tokens = int(cfg.get("max_tokens") or 2048)

    # 若附带截图还原或未配置可用外部 LLM，走离线 Harness（确保零报错高可用）
    use_live_llm = (
        not (image_base64 and len(image_base64) > 32)
        and provider != "offline"
        and bool(api_url)
        and (bool(api_key) or provider == "ollama")
    )

    if not use_live_llm:
        assert fallback_dispatcher is not None
        yield from _run_offline_harness_stream(
            prompt=prompt,
            context=context,
            image_base64=image_base64,
            history=history or [],
            session_id=sid,
            fallback_dispatcher=fallback_dispatcher,
        )
        return

    try:
        _validate_ai_api_url(api_url, provider=provider)
    except Exception as exc:
        yield ("error", {"error": f"AI 接口地址校验失败：{exc}"})
        return

    mode_name = "deepseek_harness" if "deepseek" in (provider + model).lower() else "llm_harness"
    yield ("status", {"stage": "thinking", "message": f"正在连接 {model}（Agent Harness）…"})

    messages: list[dict[str, Any]] = [{"role": "system", "content": _build_system_prompt(context, cfg)}]
    saved_hist = harness_store.get_history(sid)
    if saved_hist:
        messages.extend(saved_hist[-12:])
    elif history:
        for h in history[-6:]:
            if isinstance(h, dict) and h.get("role") in ("user", "assistant") and h.get("content"):
                messages.append({"role": h["role"], "content": str(h["content"])})
    messages.append({"role": "user", "content": prompt})

    tools = build_harness_openai_tools()
    tool_trace: list[dict[str, Any]] = []
    ui_actions: list[dict[str, Any]] = []
    all_reasoning: list[str] = []
    final_reply = ""
    pending_approval: dict[str, Any] | None = None

    for step_idx in range(1, max_steps + 1):
        turn_content = ""
        turn_reasoning = ""
        turn_tool_calls: list[dict[str, Any]] = []
        try:
            for ev_type, ev_val in _stream_llm_round(
                api_url=api_url,
                api_key=api_key,
                model=model,
                messages=messages,
                tools=tools,
                temperature=temperature,
                max_tokens=max_tokens,
                timeout_sec=timeout_sec,
            ):
                if ev_type == "reasoning":
                    yield ("reasoning", {"text": ev_val})
                elif ev_type == "delta":
                    yield ("delta", {"text": ev_val})
                elif ev_type == "turn_end":
                    turn_content = ev_val["content"]
                    turn_reasoning = ev_val["reasoning"]
                    turn_tool_calls = ev_val["tool_calls"]
        except Exception as exc:
            # 外部 DeepSeek 失败时优雅降级并附带清晰错误提示
            if step_idx == 1 and fallback_dispatcher is not None:
                yield ("status", {"stage": "fallback", "message": f"{model} 调用异常，自动降级至本地 Harness…"})
                for ev_name, ev_obj in _run_offline_harness_stream(
                    prompt=prompt,
                    context=context,
                    image_base64=image_base64,
                    history=history or [],
                    session_id=sid,
                    fallback_dispatcher=fallback_dispatcher,
                ):
                    if ev_name == "done":
                        ev_obj["llm_fallback_reason"] = str(exc)
                    yield (ev_name, ev_obj)
                return
            yield ("error", {"error": f"{model} 请求失败：{exc}"})
            return

        if turn_reasoning:
            all_reasoning.append(turn_reasoning)

        if not turn_tool_calls:
            final_reply = turn_content or "已完成。"
            break

        # 模型发起了工具调用：写入 assistant message 并逐个执行 MCP 工具
        assistant_msg: dict[str, Any] = {"role": "assistant", "content": turn_content or "", "tool_calls": turn_tool_calls}
        if turn_reasoning and ("reasoner" in model.lower() or "r1" in model.lower()):
            assistant_msg["reasoning_content"] = turn_reasoning
        messages.append(assistant_msg)

        for tc in turn_tool_calls:
            tname = tc["function"]["name"]
            raw_arg_s = tc["function"].get("arguments") or "{}"
            try:
                targs = json.loads(raw_arg_s) if isinstance(raw_arg_s, str) else dict(raw_arg_s)
            except Exception:
                targs = {}
            tmeta = registry.get(tname)
            ttitle = str(tmeta.definition.get("annotations", {}).get("title") or tname) if tmeta else tname

            yield ("status", {"stage": "tool", "message": f"第 {step_idx} 步：正在执行 `{ttitle}`…"})
            yield ("tool_start", {"tool": tname, "title": ttitle, "arguments": _mask_secrets(targs)})

            st, payload = _execute_harness_tool(tname, targs, session_id=sid, approved=False)
            if st == "approval_required":
                pending_approval = payload
                yield ("approval_required", payload)
                tool_trace.append({"tool": tname, "title": ttitle, "status": "pending_approval", "summary": "等待人工二次确认"})
                final_reply = f"操作「{ttitle}」（`{tname}`）属于高危变更，已暂停并生成确认单，请在下方点击「确认执行」或「取消」。"
                yield ("delta", {"text": final_reply})
                break

            if st == "ok":
                res = payload["result"]
                ui_actions.extend(_extract_ui_actions_from_tool(tname, res))
                summary = _summarize_tool_result(res, 220)
                trace_item = {"tool": tname, "title": ttitle, "status": "ok", "elapsed_ms": payload.get("elapsed_ms", 0), "summary": summary}
                tool_trace.append(trace_item)
                yield ("tool_result", trace_item)
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc["id"],
                    "content": _summarize_tool_result(res, 3200),
                })
            else:
                err_s = str(payload.get("message") or payload.get("error") or "执行失败")
                trace_item = {"tool": tname, "title": ttitle, "status": "error", "elapsed_ms": payload.get("elapsed_ms", 0), "summary": err_s}
                tool_trace.append(trace_item)
                yield ("tool_result", trace_item)
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc["id"],
                    "content": json.dumps({"error": err_s}, ensure_ascii=False),
                })

        if pending_approval is not None:
            break
    else:
        if not final_reply:
            final_reply = "已达到单轮最大工具执行步数上限，请查看上方工具执行轨迹或继续追问。"
            yield ("delta", {"text": final_reply})

    harness_store.append_turn(sid, prompt, final_reply)
    # 去重 UI 动作按钮
    dedup_actions: list[dict[str, Any]] = []
    seen_act: set[str] = set()
    for a in ui_actions:
        key = f"{a.get('type')}:{a.get('id') or a.get('site_id') or a.get('url') or a.get('scene_code')}"
        if key not in seen_act:
            seen_act.add(key)
            dedup_actions.append(a)

    yield (
        "done",
        {
            "ok": True,
            "session_id": sid,
            "mode": mode_name,
            "model": model,
            "reply": final_reply,
            "reasoning": "\n".join(all_reasoning),
            "tool_trace": tool_trace,
            "actions": dedup_actions,
            "pending_approval": pending_approval,
        },
    )
