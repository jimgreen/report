"""全功能 MCP 服务（Streamable HTTP + 模块前缀命名 + 高危安全标注 + STDIO）端到端测试。"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage

bootstrap_storage()
client = TestClient(app)


def _rpc(endpoint: str, method: str, params: dict | None = None, req_id: int = 1, headers: dict | None = None):
    body = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}}
    return client.post(endpoint, json=body, headers=headers or {})


def test_mcp_streamable_http_protocol_on_both_endpoints() -> None:
    """验证 /mcp 与 /api/mcp 双入口均完整实现 Streamable HTTP 协议。"""
    for ep in ("/mcp", "/api/mcp"):
        # GET 普通请求返回元信息 JSON
        meta_r = client.get(ep)
        assert meta_r.status_code == 200
        meta = meta_r.json()
        assert meta["transport"] == "streamable-http"
        assert meta["tool_count"] >= 40
        assert len(meta["high_risk_tools"]) >= 8

        # POST initialize 签发 Mcp-Session-Id 与协议版本头
        init_r = _rpc(ep, "initialize", {"protocolVersion": "2025-03-26"})
        assert init_r.status_code == 200
        sid = init_r.headers.get("mcp-session-id")
        assert sid
        assert init_r.headers.get("mcp-protocol-version") == "2025-03-26"
        init_json = init_r.json()
        assert init_json["result"]["serverInfo"]["name"] == "report-mcp-server"
        assert "tools" in init_json["result"]["capabilities"]
        assert "resources" in init_json["result"]["capabilities"]
        assert "prompts" in init_json["result"]["capabilities"]

        # 纯 Notification（无 id）返回 202 Accepted 且无响应体
        notif_r = client.post(
            ep,
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            headers={"Mcp-Session-Id": sid},
        )
        assert notif_r.status_code == 202
        assert notif_r.text == ""

        # ping
        ping_r = _rpc(ep, "ping", {}, req_id=2, headers={"Mcp-Session-Id": sid})
        assert ping_r.status_code == 200
        assert ping_r.json()["result"] == {}

        # Accept: text/event-stream 返回标准 SSE 帧
        sse_r = _rpc(
            ep,
            "ping",
            {},
            req_id=3,
            headers={"Accept": "text/event-stream", "Mcp-Session-Id": sid},
        )
        assert sse_r.status_code == 200
        assert "text/event-stream" in sse_r.headers.get("content-type", "")
        assert "event: message" in sse_r.text
        assert '"id": 3' in sse_r.text

        # JSON-RPC batch 批量请求
        batch_r = client.post(
            ep,
            json=[
                {"jsonrpc": "2.0", "id": 10, "method": "ping", "params": {}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 11, "method": "resources/list", "params": {}},
            ],
            headers={"Mcp-Session-Id": sid},
        )
        assert batch_r.status_code == 200
        batch_data = batch_r.json()
        assert isinstance(batch_data, list) and len(batch_data) == 2
        assert {item["id"] for item in batch_data} == {10, 11}

        # DELETE 关闭会话
        del_r = client.delete(ep, headers={"Mcp-Session-Id": sid})
        assert del_r.status_code == 204


def test_mcp_tool_naming_annotations_and_high_risk_guards() -> None:
    """校验所有工具均带模块前缀、标准 annotations 与清晰高危风险标注，且高危写/控机工具无 confirm 时被安全拦截。"""
    tools_r = _rpc("/mcp", "tools/list").json()
    tools = tools_r["result"]["tools"]
    assert len(tools) >= 40

    name_pat = re.compile(r"^[a-z][a-z0-9]*_[a-z0-9_]+$")
    high_risk_names: set[str] = set()
    for t in tools:
        assert name_pat.match(t["name"]), f"工具名不符合模块前缀规范: {t['name']}"
        assert t["name"].startswith(t["x-module"] + "_"), f"工具名未以模块前缀开头: {t['name']} vs {t['x-module']}"
        assert t["x-risk-level"] in ("safe", "write", "high_risk")
        ann = t["annotations"]
        assert isinstance(ann["readOnlyHint"], bool)
        assert isinstance(ann["destructiveHint"], bool)
        if t["x-risk-level"] == "high_risk":
            high_risk_names.add(t["name"])
            assert ann["destructiveHint"] is True
            assert ann["readOnlyHint"] is False
            assert t["x-confirm-required"] is True
            assert "[高危" in t["description"]
            assert "confirm" in t["inputSchema"]["properties"]

    expected_high_risk = {
        "template_delete",
        "tsdb_job_control",
        "edge_sync_control",
        "version_restore",
        "action_exec_command",
        "action_dataset_writeback",
        "action_db_mutate",
        "action_writeback_rollback",
        "website_delete",
    }
    assert expected_high_risk.issubset(high_risk_names)

    # 未传 confirm=true 时，所有高危写库与控机工具均被拦截
    for tool_name, args in (
        ("action_exec_command", {"command_code": "non_exist_cmd"}),
        ("action_db_mutate", {"table_name": "orders", "set_values": {"amount": 1}}),
        ("action_dataset_writeback", {"dataset_code": "sales_detail", "updates": [{"id": 1}]}),
        ("template_delete", {"target_type": "report", "target_id": 999999}),
        ("version_restore", {"version_id": 999999}),
    ):
        r = _rpc("/mcp", "tools/call", {"name": tool_name, "arguments": args}).json()
        assert r["result"]["isError"] is True
        sc = r["result"]["structuredContent"]
        assert sc["blocked"] is True
        assert sc["reason"] == "confirmation_required"
        assert sc["confirmed"] is False

    # 测试全局只读开关 REPORT_MCP_READONLY=1
    old_val = os.environ.get("REPORT_MCP_READONLY")
    try:
        os.environ["REPORT_MCP_READONLY"] = "1"
        ro_r = _rpc(
            "/mcp",
            "tools/call",
            {"name": "scene_create", "arguments": {"code": "mcp_ro_test", "name": "只读拦截测试"}},
        ).json()
        assert ro_r["result"]["isError"] is True
        assert ro_r["result"]["structuredContent"]["reason"] == "readonly_mode"
    finally:
        if old_val is None:
            os.environ.pop("REPORT_MCP_READONLY", None)
        else:
            os.environ["REPORT_MCP_READONLY"] = old_val


def test_mcp_full_module_tools_and_export_downloads() -> None:
    """端到端验证核心模块工具：概览、说明书检索、数据源、数据集、报表/大屏/文档读写导出、NL2SQL、TSDB、边缘、调度、版本、动作。"""
    def call(name: str, arguments: dict | None = None) -> dict:
        r = _rpc("/mcp", "tools/call", {"name": name, "arguments": arguments or {}}).json()
        assert "result" in r, f"{name} 返回异常: {r}"
        assert r["result"]["isError"] is False, f"{name} 执行失败: {r['result']['structuredContent']}"
        return r["result"]["structuredContent"]

    ov = call("platform_overview")
    assert ov["counts"]["datasets"] >= 1
    assert ov["counts"]["reports"] >= 1

    ms = call("platform_manual_search", {"keyword": "MCP"})
    assert ms["count"] >= 1

    scenes = call("scene_list")
    assert scenes["count"] >= 1

    ds_sources = call("datasource_list", {"include_supported_types": True})
    assert ds_sources["count"] >= 1
    assert len(ds_sources["supported_types"]) >= 5
    first_ds_id = ds_sources["items"][0]["id"]
    schema = call("datasource_schema", {"datasource_id": first_ds_id})
    assert "tables" in schema

    datasets = call("dataset_list")
    assert datasets["count"] >= 1
    ds_code = datasets["items"][0]["code"]
    ds_detail = call("dataset_get", {"dataset_code": ds_code})
    assert ds_detail["code"] == ds_code
    ds_q = call("dataset_query", {"dataset_code": ds_code, "limit": 5})
    assert len(ds_q["rows"]) <= 5

    # 报表渲染与导出（验证返回的 download_url 真实可下载）
    tpls = call("template_list", {"target_type": "all"})
    assert tpls["count"] >= 3
    rep_id = next(x["id"] for x in tpls["items"] if x["type"] == "report")
    dash_id = next(x["id"] for x in tpls["items"] if x["type"] == "dashboard")
    doc_id = next(x["id"] for x in tpls["items"] if x["type"] == "document")

    rep_render = call("report_render", {"report_id": rep_id, "max_rows_preview": 20})
    assert rep_render["sheet_count"] >= 1
    rep_exp = call("report_export", {"report_id": rep_id, "format": "xlsx"})
    assert rep_exp["bytes"] > 100
    assert rep_exp["download_url"].startswith("/api/uploads/")
    dl_rep = client.get(rep_exp["download_url"])
    assert dl_rep.status_code == 200 and len(dl_rep.content) == rep_exp["bytes"]

    # 大屏配置与并发取数
    dash_data = call("dashboard_data", {"dashboard_id": dash_id, "limit": 20})
    assert dash_data["dashboard"]["id"] == dash_id

    # 文档渲染与导出（DOCX + OFD）
    doc_render = call("document_render", {"document_id": doc_id})
    assert doc_render["document"]["id"] == doc_id
    doc_exp = call("document_export", {"document_id": doc_id, "format": "docx"})
    assert doc_exp["bytes"] > 100
    dl_doc = client.get(doc_exp["download_url"])
    assert dl_doc.status_code == 200 and len(dl_doc.content) == doc_exp["bytes"]

    # Python 公式与 AI NL2SQL
    py_val = call("report_eval_python", {"formula": "=PY(sum([1, 2, 3, 4]))"})
    assert py_val["result"] == 10
    nl_res = call("ai_nl_query", {"question": "查询最近订单明细前5条", "limit": 5})
    assert "sql" in nl_res

    # TSDB / Edge / Scheduler / Version / Action 只读探查
    assert "overview" in call("tsdb_overview")
    assert "overview" in call("edge_overview")
    assert "jobs" in call("scheduler_list_jobs")
    assert "items" in call("version_list_and_diff", {"target_type": "report", "target_id": rep_id})
    assert "commands" in call("action_list_commands")

    # 审计日志应已记录本次 MCP 调用
    audits = call("platform_audit_logs", {"method": "MCP", "limit": 10})
    assert audits["count"] >= 1

    # 按天运行日志文件 4 个 MCP 工具端到端验证
    from datetime import datetime, timedelta
    from backend.services.runtime_log import get_runtime_logger

    rlog = get_runtime_logger()
    prev_days = rlog.get_retention_days()
    try:
        rlog.log("ERROR", "tsdb", "mcp_e2e_check", "Report MCP 日志检索验证")
        old_day = (datetime.now() - timedelta(days=45)).strftime("%Y%m%d")
        old_file = rlog.log_dir / f"report-runtime-{old_day}.log"
        old_file.write_text("2025-01-01 00:00:00.000 [ERROR] [tsdb] [old] expired\n", encoding="utf-8")

        listed = call("platform_list_runtime_log_files", {"filename": "runtime"})
        assert len(listed["files"]) >= 1

        queried = call(
            "platform_query_runtime_log_content",
            {"keyword": "Report MCP 日志检索验证", "level": "ERROR", "limit": 20},
        )
        assert queried["matched_lines"] >= 1

        ret_cfg = call("platform_get_runtime_log_retention")
        assert 1 <= ret_cfg["retention_days"] <= 3650

        ret_set = call("platform_set_runtime_log_retention", {"retention_days": 30})
        assert ret_set["retention_days"] == 30 and ret_set["removed_files"] >= 1
        assert not old_file.exists()
    finally:
        rlog.set_retention_days(prev_days)


def test_mcp_resources_templates_and_prompts() -> None:
    """验证静态资源、动态资源模板与 Prompts 完整可用。"""
    res_list = _rpc("/mcp", "resources/list").json()["result"]["resources"]
    uris = {r["uri"] for r in res_list}
    assert {"report://overview", "report://datasets", "report://templates", "report://security/high-risk-tools"}.issubset(uris)

    sec_res = _rpc("/mcp", "resources/read", {"uri": "report://security/high-risk-tools"}).json()
    sec_payload = json.loads(sec_res["result"]["contents"][0]["text"])
    assert len(sec_payload["high_risk_tools"]) >= 8

    tpl_list = _rpc("/mcp", "resources/templates/list").json()["result"]["resourceTemplates"]
    assert any(t["uriTemplate"] == "report://dataset/{code}" for t in tpl_list)

    # 读取动态资源模板 report://manual/dev-mcp-server
    man_res = _rpc("/mcp", "resources/read", {"uri": "report://manual/dev-mcp-server"}).json()
    assert "Streamable HTTP" in man_res["result"]["contents"][0]["text"]

    # Prompts
    prompts = _rpc("/mcp", "prompts/list").json()["result"]["prompts"]
    pnames = {p["name"] for p in prompts}
    assert {"build_report_from_requirement", "safe_writeback_and_control"}.issubset(pnames)
    pget = _rpc(
        "/mcp",
        "prompts/get",
        {"name": "safe_writeback_and_control", "arguments": {"operation_goal": "修改订单状态"}},
    ).json()
    assert "confirm: true" in pget["result"]["messages"][0]["content"]["text"]


def test_mcp_stdio_subprocess_communication() -> None:
    """实测 scripts/run_mcp.py STDIO 子进程通信（含 Notification 不回写 stdout 校验）。"""
    script = Path(__file__).resolve().parent.parent / "scripts" / "run_mcp.py"
    stdin_lines = "\n".join(
        [
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}}),
            json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "report_eval_python", "arguments": {"formula": "=PY(6*7)"}}}),
        ]
    ) + "\n"
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=stdin_lines,
        text=True,
        capture_output=True,
        timeout=30,
        encoding="utf-8",
        check=True,
    )
    out_lines = [ln for ln in proc.stdout.splitlines() if ln.strip()]
    # 3 条输入中第 2 条为 Notification，因此 stdout 必须恰好只有 2 行合法 JSON-RPC 响应
    assert len(out_lines) == 2, f"期望 2 行响应，实际 {len(out_lines)} 行: {out_lines}"
    r1 = json.loads(out_lines[0])
    r2 = json.loads(out_lines[1])
    assert r1["id"] == 1 and r1["result"]["serverInfo"]["name"] == "report-mcp-server"
    assert r2["id"] == 2 and r2["result"]["structuredContent"]["result"] == 42


def test_mcp_v223_website_and_widget_shape_tools() -> None:
    """验证 MCP v22.3 网站设计器 9 工具、三端组件与 151 形状目录、新 Resources 与 Prompt。"""
    import io
    import zipfile

    init_r = _rpc("/mcp", "initialize", {"protocolVersion": "2025-03-26"}).json()
    assert init_r["result"]["serverInfo"]["version"] == "22.3.0"

    # 1. website_presets
    r_pre = _rpc("/mcp", "tools/call", {"name": "website_presets", "arguments": {}}).json()["result"]
    assert r_pre.get("isError") is not True
    sc_pre = r_pre["structuredContent"]
    assert sc_pre["theme_count"] >= 12 and sc_pre["layout_count"] >= 12 and sc_pre["scene_template_count"] >= 14

    # 2. website_generate_from_scene -> website_save -> website_publish -> website_package -> website_delete
    r_gen = _rpc(
        "/mcp",
        "tools/call",
        {"name": "website_generate_from_scene", "arguments": {"scene_code": "general", "name": "MCP测试门户", "overwrite_code": "site_mcp_v223_t1"}},
    ).json()["result"]
    assert r_gen.get("isError") is not True
    site = r_gen["structuredContent"]
    sid = site["id"]

    cfg = site["config"]
    cfg["sidebar"]["displayMode"] = "floating"
    r_save = _rpc("/mcp", "tools/call", {"name": "website_save", "arguments": {"site_id": sid, "config": cfg}}).json()["result"]
    assert r_save.get("isError") is not True and r_save["structuredContent"]["action"] == "updated"

    r_pub = _rpc("/mcp", "tools/call", {"name": "website_publish", "arguments": {"site_id": sid, "publish": True}}).json()["result"]
    assert r_pub.get("isError") is not True and r_pub["structuredContent"]["status"] == "published"

    r_pkg = _rpc("/mcp", "tools/call", {"name": "website_package", "arguments": {"site_id": sid, "include_runtime": True}}).json()["result"]
    assert r_pkg.get("isError") is not True
    dl_url = r_pkg["structuredContent"]["download_url"]
    dl_resp = client.get(dl_url)
    assert dl_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(dl_resp.content)) as zf:
        znames = set(zf.namelist())
        assert {"index.html", "data/site_bundle.json", "static/css/app.css", "static/js/screen_runtime.js", "start_site.py"}.issubset(znames)

    # 未传 confirm=true 删除必须被拦
    r_del_blk = _rpc("/mcp", "tools/call", {"name": "website_delete", "arguments": {"site_id": sid}}).json()["result"]
    assert r_del_blk["isError"] is True and r_del_blk["structuredContent"]["reason"] == "confirmation_required"
    # 传 confirm=true 正常删除
    r_del_ok = _rpc("/mcp", "tools/call", {"name": "website_delete", "arguments": {"site_id": sid, "confirm": True}}).json()["result"]
    assert r_del_ok.get("isError") is not True and r_del_ok["structuredContent"]["deleted"] is True

    # 3. widget_catalog 与 widget_shapes_catalog (151 种)
    r_wcat = _rpc("/mcp", "tools/call", {"name": "widget_catalog", "arguments": {"group": "office_charts"}}).json()["result"]
    assert r_wcat.get("isError") is not True and r_wcat["structuredContent"]["total_widgets"] == 9
    r_scat = _rpc("/mcp", "tools/call", {"name": "widget_shapes_catalog", "arguments": {}}).json()["result"]
    assert r_scat.get("isError") is not True and r_scat["structuredContent"]["catalog_total"] == 151

    # 4. 新 Resources / Resource Templates / Prompt
    for uri in ("report://websites", "report://websites/presets", "report://widgets/catalog", "report://shapes/catalog"):
        rr = _rpc("/mcp", "resources/read", {"uri": uri}).json()
        assert "result" in rr and len(rr["result"]["contents"][0]["text"]) > 20
    pr = _rpc("/mcp", "prompts/get", {"name": "build_website_from_scene", "arguments": {"scene_code": "power_grid"}}).json()
    assert "website_package" in pr["result"]["messages"][0]["content"]["text"]


def test_mcp_2026_07_28_discover_and_stateless_envelope() -> None:
    """验证 MCP 2026-07-28 无状态单次调用、server/discover 与协议头/_meta 校验。"""
    meta_2026 = {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": {"name": "modern-pytest", "version": "1.0"},
    }
    for ep in ("/mcp", "/api/mcp"):
        # 1. GET 元信息返回最新协议版本 2026-07-28
        g = client.get(ep)
        assert g.status_code == 200
        assert g.headers.get("mcp-protocol-version") == "2026-07-28"
        assert g.json()["protocol_version"] == "2026-07-28"
        assert g.json()["supported_protocol_versions"][0] == "2026-07-28"

        # 2. 无需 initialize / Mcp-Session-Id，直接调用 server/discover
        disc_r = _rpc(
            ep,
            "server/discover",
            {"_meta": meta_2026},
            req_id=201,
            headers={"MCP-Protocol-Version": "2026-07-28"},
        )
        assert disc_r.status_code == 200
        assert disc_r.headers.get("mcp-protocol-version") == "2026-07-28"
        assert not disc_r.headers.get("mcp-session-id")
        disc_res = disc_r.json()["result"]
        assert disc_res["supportedVersions"][0] == "2026-07-28"
        assert disc_res["resultType"] == "complete"
        assert disc_res["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "report-mcp-server"

        # 3. 无需会话直接调用 tools/list 与 tools/call
        tl_r = _rpc(
            ep,
            "tools/list",
            {"_meta": meta_2026},
            req_id=202,
            headers={"MCP-Protocol-Version": "2026-07-28"},
        )
        assert tl_r.status_code == 200
        assert tl_r.headers.get("mcp-protocol-version") == "2026-07-28"
        tl_res = tl_r.json()["result"]
        assert len(tl_res["tools"]) >= 40
        assert tl_res["resultType"] == "complete"
        assert tl_res["_meta"]["io.modelcontextprotocol/serverInfo"]["name"] == "report-mcp-server"

        tc_r = _rpc(
            ep,
            "tools/call",
            {"name": "report_eval_python", "arguments": {"formula": "=PY(2+3)"}, "_meta": meta_2026},
            req_id=203,
            headers={"MCP-Protocol-Version": "2026-07-28"},
        )
        assert tc_r.status_code == 200
        tc_res = tc_r.json()["result"]
        assert tc_res["isError"] is False
        assert tc_res["structuredContent"]["result"] == 5
        assert tc_res["resultType"] == "complete"

        # 4. Header 与 _meta 冲突 -> HTTP 400 + -32020
        mm_r = _rpc(
            ep,
            "ping",
            {"_meta": meta_2026},
            req_id=204,
            headers={"MCP-Protocol-Version": "2025-03-26"},
        )
        assert mm_r.status_code == 400
        assert mm_r.json()["error"]["code"] == -32020

        # 5. 不支持的协议版本 -> HTTP 400 + -32022
        us_r = _rpc(
            ep,
            "ping",
            {},
            req_id=205,
            headers={"MCP-Protocol-Version": "2099-01-01"},
        )
        assert us_r.status_code == 400
        us_err = us_r.json()["error"]
        assert us_err["code"] == -32022
        assert "2026-07-28" in us_err["data"]["supported"]
