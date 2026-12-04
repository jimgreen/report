"""v22.4 DeepSeek + MCP Agent Harness 端到端自动化测试。

覆盖：
1. GET /api/ai/harness/status 与 DeepSeek 双模型预设；
2. 离线 Harness 真工具流式执行（一键按场景建站+打包、查询 151 矢量形状、查询 9 款 Office 图表）；
3. Mock DeepSeek R1/V3 多轮流式 SSE（reasoning_content + tool_calls -> 真实执行 MCP 工具 -> 喂回结果 -> 流式最终回复）；
4. Human-in-the-Loop 高危确认闭环（website_delete 挂起 approval_required -> 先测拒绝不删 -> 再测审批确认真实删除）。
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage
from backend.services.ai_harness import run_harness_stream
from backend.services.web_site_service import delete_web_site, generate_site_from_scene, get_web_site

bootstrap_storage()
client = TestClient(app)


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for frame in raw_text.split("\n\n"):
        if not frame.strip():
            continue
        ev_name = "message"
        data_s = ""
        for ln in frame.splitlines():
            if ln.startswith("event:"):
                ev_name = ln[6:].strip()
            elif ln.startswith("data:"):
                data_s += ln[5:].strip()
        if data_s:
            events.append((ev_name, json.loads(data_s)))
    return events


def test_ai_harness_status_and_offline_tool_execution() -> None:
    """校验 Harness 状态端点与离线模式下直接执行 MCP 工具并输出标准事件流。"""
    st_r = client.get("/api/ai/harness/status")
    assert st_r.status_code == 200
    st = st_r.json()
    assert st["ok"] is True
    assert st["tool_count"] >= 50
    assert st["harness_tool_count"] >= 35
    assert st["high_risk_count"] >= 9

    # 1. 查询 151 种矢量形状（流程图）
    r_shp = client.post(
        "/api/ai/copilot/stream",
        json={"prompt": "查询流程图类矢量形状 ID", "context": {"view": "docDesigner", "active_scene": "power_grid"}, "session_id": "test_h_s1"},
    )
    assert r_shp.status_code == 200
    evs = _parse_sse(r_shp.text)
    ev_names = [e[0] for e in evs]
    assert "tool_start" in ev_names and "tool_result" in ev_names and "done" in ev_names
    done_obj = next(v for k, v in evs if k == "done")
    assert "151" in done_obj["reply"] and "流程图" in done_obj["reply"]

    # 2. 查询 9 款 Office 补缺图表
    r_cat = client.post(
        "/api/ai/copilot/stream",
        json={"prompt": "列出全部 9 款 Office 补缺图表", "context": {"view": "screenDesigner"}, "session_id": "test_h_s1"},
    )
    assert r_cat.status_code == 200
    evs2 = _parse_sse(r_cat.text)
    done2 = next(v for k, v in evs2 if k == "done")
    assert "ec_stacked_bar" in done2["reply"] and "ec_mindmap" in done2["reply"]

    # 3. 清理会话
    r_clr = client.delete("/api/ai/harness/session/test_h_s1")
    assert r_clr.status_code == 200 and r_clr.json()["ok"] is True


def test_ai_harness_deepseek_mock_multi_step_tool_calling_and_reasoning() -> None:
    """模拟 DeepSeek R1/V3 两轮流式 ReAct：首轮输出 reasoning + tool_calls，次轮汇总工具结果流式回答。"""
    fake_cfg = {
        "provider": "deepseek_r1",
        "api_url": "https://api.deepseek.com/v1/chat/completions",
        "api_key": "sk-test-fake-key",
        "model": "deepseek-reasoner",
        "temperature": 0.2,
        "max_tokens": 1024,
        "timeout_sec": 20,
        "system_prompt": "",
    }
    round_counter = {"n": 0}

    def _fake_stream_round(**kwargs):
        round_counter["n"] += 1
        if round_counter["n"] == 1:
            yield ("reasoning", "先调用 website_presets 查询预设数量，再调用 widget_shapes_catalog 确认形状总数。")
            yield (
                "turn_end",
                {
                    "content": "",
                    "reasoning": "先调用 website_presets 查询预设数量，再调用 widget_shapes_catalog 确认形状总数。",
                    "tool_calls": [
                        {"id": "call_1", "type": "function", "function": {"name": "website_presets", "arguments": "{}"}},
                        {"id": "call_2", "type": "function", "function": {"name": "widget_shapes_catalog", "arguments": '{"group": "流程图"}'}},
                    ],
                },
            )
        else:
            # 验证第二轮 messages 中已回传两条 role=tool 的真实执行结果
            tool_msgs = [m for m in kwargs["messages"] if m.get("role") == "tool"]
            assert len(tool_msgs) == 2
            assert "theme_count" in tool_msgs[0]["content"]
            assert "151" in tool_msgs[1]["content"]
            yield ("delta", "平台已内置 **12 套主题**、**12 种布局** 与 **151 种矢量形状**。")
            yield (
                "turn_end",
                {
                    "content": "平台已内置 **12 套主题**、**12 种布局** 与 **151 种矢量形状**。",
                    "reasoning": "",
                    "tool_calls": [],
                },
            )

    with (
        patch("backend.services.ai_harness.get_ai_runtime_config", return_value=fake_cfg),
        patch("backend.services.ai_harness._validate_ai_api_url", return_value=None),
        patch("backend.services.ai_harness._stream_llm_round", side_effect=_fake_stream_round),
    ):
        events = list(
            run_harness_stream(
                prompt="查一下网站主题数量和流程图矢量形状数量",
                context={"view": "webDesigner", "active_scene": "power_grid"},
                session_id="test_ds_mock_1",
            )
        )

    ev_names = [e[0] for e in events]
    assert "reasoning" in ev_names
    assert ev_names.count("tool_start") == 2
    assert ev_names.count("tool_result") == 2
    assert "delta" in ev_names
    done = next(v for k, v in events if k == "done")
    assert done["mode"] == "deepseek_harness"
    assert done["model"] == "deepseek-reasoner"
    assert len(done["tool_trace"]) == 2
    assert all(t["status"] == "ok" for t in done["tool_trace"])
    assert "12 套主题" in done["reply"]


def test_ai_harness_high_risk_human_in_the_loop_approval() -> None:
    """校验高危工具（website_delete）触发 approval_required 拦截 -> 拒绝不删 -> 确认后真实删除。"""
    tmp_site = generate_site_from_scene("general", name="Harness审批测试站", overwrite_code="site_harness_apr_t1")
    sid = tmp_site["id"]
    try:
        # 1. 触发高危删除 -> 必须挂起审批，不直接删除
        r1 = client.post(
            "/api/ai/copilot/stream",
            json={"prompt": f"删除网站 #{sid}", "context": {"view": "webDesigner"}, "session_id": "test_apr_s1"},
        )
        assert r1.status_code == 200
        evs1 = _parse_sse(r1.text)
        apr1 = next((v for k, v in evs1 if k == "approval_required"), None)
        assert apr1 is not None and apr1["tool_name"] == "website_delete"
        assert get_web_site(sid) is not None  # 尚未被删

        # 2. 用户点击「取消/拒绝」
        r_deny = client.post("/api/ai/harness/approve", json={"approval_id": apr1["approval_id"], "approved": False, "session_id": "test_apr_s1"})
        assert r_deny.status_code == 200 and r_deny.json()["approved"] is False
        assert get_web_site(sid) is not None  # 拒绝后仍存活

        # 3. 再次触发并点击「确认执行」-> 真实删除
        r2 = client.post(
            "/api/ai/copilot/stream",
            json={"prompt": f"删除网站 #{sid}", "context": {"view": "webDesigner"}, "session_id": "test_apr_s1"},
        )
        evs2 = _parse_sse(r2.text)
        apr2 = next(v for k, v in evs2 if k == "approval_required")
        r_ok = client.post("/api/ai/harness/approve", json={"approval_id": apr2["approval_id"], "approved": True, "session_id": "test_apr_s1"})
        assert r_ok.status_code == 200 and r_ok.json()["ok"] is True and r_ok.json()["approved"] is True
        assert get_web_site(sid) is None  # 已确认删除
    finally:
        if get_web_site(sid) is not None:
            delete_web_site(sid)


def test_v225_mcp_website_enum_and_compact_json_tool_result() -> None:
    """校验 MCP template_list/delete schema 包含 web_site 枚举，且大模型工具结果压缩始终返回合法 JSON。"""
    from backend.services.ai_harness import _compact_tool_result_for_llm
    from backend.services.mcp_server import registry

    t_list = registry.get("template_list")
    t_del = registry.get("template_delete")
    assert t_list is not None and "web_site" in t_list.definition["inputSchema"]["properties"]["target_type"]["enum"]
    assert t_del is not None and "web_site" in t_del.definition["inputSchema"]["properties"]["target_type"]["enum"]

    huge = {
        "ok": True,
        "rows": [{"id": i, "name": f"节点_{i}", "payload": "x" * 180} for i in range(60)],
        "meta": {"big": "y" * 2000},
    }
    compact_s = _compact_tool_result_for_llm(huge, max_chars=1200)
    assert len(compact_s) <= 1200
    parsed = json.loads(compact_s)
    assert parsed.get("_truncated") is True


def test_ai_harness_60_concurrent_users_isolated() -> None:
    """真并发压测：60 个独立用户同时流式交互、各自查历史、部分删/清空历史、跨用户审批拦截，零冲突零串台。"""
    import concurrent.futures

    from backend.services.ai_harness import clear_history, harness_store

    n_users = 60
    cids = [f"u_conc_{i:02d}" for i in range(1, n_users + 1)]
    prompts_pool = [
        "查看平台资产运行概览",
        "列出全部已建网站",
        "查询流程图类矢量形状目录",
        "查询 9 款 Office 补缺图表",
    ]

    def _run_user(idx: int) -> dict:
        cid = cids[idx]
        p = prompts_pool[idx % len(prompts_pool)]
        r = client.post(
            "/api/ai/copilot/stream",
            json={
                "prompt": p,
                "context": {"active_scene": "power_grid"},
                "session_id": f"sess_{cid}",
                "client_id": cid,
            },
            headers={"X-Client-Id": cid},
        )
        assert r.status_code == 200, f"{cid} status={r.status_code}"
        evs = _parse_sse(r.text)
        ack = next((v for k, v in evs if k == "ack"), None)
        done = next((v for k, v in evs if k == "done"), None)
        assert ack is not None and ack.get("client_id") == cid
        assert done is not None and done.get("ok") is True and done.get("client_id") == cid
        assert done.get("req_id") == ack.get("req_id")
        return {"cid": cid, "req_id": done["req_id"], "prompt": p}

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=n_users) as ex:
            results = list(ex.map(_run_user, range(n_users)))
        assert len(results) == n_users
        assert len({r["req_id"] for r in results}) == n_users

        # 校验 60 个用户各自历史严格隔离（只见自己）
        for r in results:
            h = client.get("/api/ai/harness/history", params={"client_id": r["cid"], "limit": 20})
            assert h.status_code == 200
            body = h.json()
            assert body["client_id"] == r["cid"]
            assert any(it["req_id"] == r["req_id"] for it in body["items"])
            assert all(it["client_id"] == r["cid"] for it in body["items"])

        # 并发删除前 5 人单条历史 + 清空第 6~10 人历史，确认后 50 人历史 100% 完好
        for r in results[:5]:
            d = client.delete(f"/api/ai/harness/history/{r['req_id']}", params={"client_id": r["cid"]})
            assert d.status_code == 200 and d.json()["deleted"] is True
        for r in results[5:10]:
            c = client.delete("/api/ai/harness/history", params={"client_id": r["cid"]})
            assert c.status_code == 200 and c.json()["deleted_count"] >= 1
        for r in results[10:]:
            h = client.get("/api/ai/harness/history", params={"client_id": r["cid"], "limit": 20})
            assert any(it["req_id"] == r["req_id"] for it in h.json()["items"])

        # 校验跨用户高危审批越权拦截
        apr = harness_store.create_approval(
            session_id="s_u1",
            client_id="u_conc_01",
            tool_name="website_delete",
            tool_title="删除网站",
            risk_tag="[高危·删除]",
            arguments={"site_id": 999999},
            summary="test",
        )
        r_cross = client.post(
            "/api/ai/harness/approve",
            json={"approval_id": apr["approval_id"], "approved": True, "client_id": "u_conc_02"},
        )
        assert r_cross.status_code == 200 and r_cross.json()["ok"] is False
        # 原主取消清理
        r_own = client.post(
            "/api/ai/harness/approve",
            json={"approval_id": apr["approval_id"], "approved": False, "client_id": "u_conc_01"},
        )
        assert r_own.status_code == 200 and r_own.json()["ok"] is True
    finally:
        for cid in cids:
            clear_history(cid)


def test_ai_harness_steer_and_cancel_isolation() -> None:
    """校验运行中实时插入指令（steer）生效，且用户 B 无法中止用户 A 的任务。"""
    import threading
    import time

    from backend.services.ai_harness import clear_history, harness_store, run_harness_stream

    fake_cfg = {
        "provider": "deepseek",
        "api_url": "https://api.deepseek.com/v1/chat/completions",
        "api_key": "sk-mock-steer",
        "model": "deepseek-chat",
        "timeout_sec": 30,
        "temperature": 0.2,
        "max_tokens": 2048,
    }
    step1_entered = threading.Event()
    allow_step1_finish = threading.Event()
    captured_step2_msgs: list[dict] = []
    call_cnt = {"n": 0}

    def _fake_stream_steer(**kwargs):
        call_cnt["n"] += 1
        if call_cnt["n"] == 1:
            step1_entered.set()
            allow_step1_finish.wait(timeout=3.0)
            yield (
                "turn_end",
                {
                    "content": "",
                    "reasoning": "",
                    "tool_calls": [
                        {
                            "id": "call_s1",
                            "type": "function",
                            "function": {"name": "website_presets", "arguments": "{}"},
                        }
                    ],
                },
            )
        else:
            captured_step2_msgs.extend(kwargs.get("messages") or [])
            yield ("delta", "已采纳实时补充指令并完成。")
            yield ("turn_end", {"content": "已采纳实时补充指令并完成。", "reasoning": "", "tool_calls": []})

    out_events: list[tuple[str, dict]] = []

    def _worker():
        with (
            patch("backend.services.ai_harness.get_ai_runtime_config", return_value=fake_cfg),
            patch("backend.services.ai_harness._validate_ai_api_url", return_value=None),
            patch("backend.services.ai_harness._stream_llm_round", side_effect=_fake_stream_steer),
        ):
            for ev in run_harness_stream(
                prompt="查一下网站预设",
                context={"active_scene": "power_grid"},
                session_id="s_steer_a",
                client_id="u_steer_A",
                req_id="req_steer_001",
            ):
                out_events.append(ev)

    try:
        t = threading.Thread(target=_worker, daemon=True)
        t.start()
        assert step1_entered.wait(timeout=3.0)
        # 用户 B 尝试取消用户 A -> 必须被隔离拦截（cancelled_req_ids 为空）
        res_b_cancel = harness_store.cancel_task("u_steer_B", "req_steer_001")
        assert res_b_cancel["cancelled_req_ids"] == []
        # 用户 A 实时插入补充指令
        res_steer = harness_store.steer_task("u_steer_A", "请重点突出深空蓝主题", "req_steer_001")
        assert res_steer["injected"] is True and res_steer["req_id"] == "req_steer_001"
        allow_step1_finish.set()
        t.join(timeout=5.0)
        assert not t.is_alive()

        assert any(k == "steer_applied" and "深空蓝主题" in str(v.get("text")) for k, v in out_events)
        assert any("深空蓝主题" in str(m.get("content", "")) for m in captured_step2_msgs)
        done = next(v for k, v in out_events if k == "done")
        assert done["ok"] is True and "请重点突出深空蓝主题" in done.get("steers", [])
    finally:
        clear_history("u_steer_A")


def test_ai_console_frontend_elements_present() -> None:
    """校验前端专业 AI 控制台具备五向缩放、主题跟随、历史侧栏、独立结果页、分屏与队列插入结构。"""
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    idx_html = (root / "frontend" / "index.html").read_text(encoding="utf-8")
    ai_js = (root / "frontend" / "js" / "ai_console.js").read_text(encoding="utf-8")
    app_css = (root / "frontend" / "css" / "app.css").read_text(encoding="utf-8")

    for marker in (
        'id="aiHistSidebar"',
        'id="aiTabLog"',
        'id="aiTabResult"',
        'id="aiTabSplit"',
        'id="aiResultViewport"',
        'id="aiQueuePanel"',
        'id="btnAiFloatStop"',
        'id="aiFloatClientBadge"',
        'data-ai-resize="nw"',
    ):
        assert marker in idx_html, f"index.html missing {marker}"

    for marker in ("aiHarnessSteer", "aiHarnessCancel", "aiHarnessHistory", "aiHarnessDeleteHistory", "LS_CLIENT_ID"):
        assert marker in ai_js, f"ai_console.js missing {marker}"

    assert ".ai-queue-panel" in app_css and ".ai-result-card" in app_css and ".ai-hist-sidebar" in app_css
