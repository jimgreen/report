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
