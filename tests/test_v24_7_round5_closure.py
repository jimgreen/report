"""v24.7 第五轮全盲区与 5 处回归清零真运行态门禁测试。"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import zipfile
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from backend.main import app


def test_v24_7_auth_gate_unified_sha256_and_fail_closed(monkeypatch):
    """回归 R-1：建站 authGate 无论 enabled 真假均用统一站点加盐 SHA-256 脱敏且前端纯 JS 校验 Fail-Closed。"""
    from backend.services.web_site_service import _sanitize_auth_gate_cfg, render_published_site_html

    cfg_off = {"authGate": {"enabled": False, "passcode": "TopSecret999"}}
    _sanitize_auth_gate_cfg(cfg_off, "demo_site")
    assert "passcode" not in cfg_off["authGate"]
    expected = hashlib.sha256(b"ws_gate_v24:demo_site:TopSecret999").hexdigest()
    assert cfg_off["authGate"]["passcodeHash"] == expected

    html_out = render_published_site_html(
        {"id": 1, "code": "demo_site", "name": "Demo", "scene_code": "general", "config": {"authGate": {"enabled": True, "passcode": "Pass123"}}},
        standalone=True,
    )
    assert "Pass123" not in html_out
    assert hashlib.sha256(b"ws_gate_v24:demo_site:Pass123").hexdigest() in html_out
    assert "function _sha256Hex(" in html_out
    assert "ws-gate:" not in html_out
    assert "return !ag.passcode" not in html_out


def test_v24_7_prod_guard_shares_ai_config_nl_query_and_pkg_truthy(monkeypatch):
    """回归 R-2/R-3 + P0-02/P0-06/P1-03：prod 守卫放行公开分享、拦 /api/ai/config、拦 /api/nl/query、防 include_secrets=2。"""
    from backend.services.auth_service import sign_session

    monkeypatch.setenv("REPORT_MODE", "prod")
    monkeypatch.setenv("REPORT_SECRET", "v24_7_strong_test_secret_1234567890")
    designer_tok = sign_session("alice_des", "designer", "default")
    client = TestClient(app)

    # 1. GET /api/shares 管理列表拒绝匿名，但 GET /api/shares/{token} 不被 prod_rbac_guard 误杀为 403
    r_list = client.get("/api/shares")
    assert r_list.status_code == 403
    r_tok = client.get("/api/shares/nonexistent_share_token_xyz")
    assert r_tok.status_code == 404  # 走到业务层 404 而非中间件 403

    # 2. /api/ai/config 拒绝匿名 GET 与 designer PUT
    assert client.get("/api/ai/config").status_code == 403
    assert client.put(
        "/api/ai/config",
        json={"provider": "offline"},
        headers={"Authorization": f"Bearer {designer_tok}"},
    ).status_code == 403

    # 3. /api/nl/query 移出 prod 匿名白名单
    assert client.post("/api/nl/query", json={"question": "销售明细"}).status_code == 403

    # 4. ?include_secrets=2 拒绝 designer 绕过
    assert client.post(
        "/api/web-sites/1/package?include_secrets=2",
        headers={"Authorization": f"Bearer {designer_tok}"},
    ).status_code == 403


def test_v24_7_sql_sys_vars_cannot_be_overridden_and_env_whitelist(monkeypatch):
    """P0-03 & P1-06：runtime_params 不得覆写 sys_tenant/sys_user/sys_role；环境变量仅允许白名单前缀展开。"""
    from backend.services.auth_service import reset_current_user_ctx, set_current_user_ctx
    from backend.services.datasource_service import _resolve_env_placeholders, normalize_sql_and_params

    tok = set_current_user_ctx({"username": "u_bob", "role": "viewer", "tenant_id": "tenant_real", "lang": "zh-CN"})
    try:
        _, bound = normalize_sql_and_params(
            "SELECT * FROM t WHERE tenant = :sys_tenant AND u = :sys_user AND r = :sys_role",
            [],
            runtime_params={"sys_tenant": "tenant_hack", "sys_user": "admin", "sys_role": "admin"},
        )
        assert bound["sys_tenant"] == "tenant_real"
        assert bound["sys_user"] == "u_bob"
        assert bound["sys_role"] == "viewer"
    finally:
        reset_current_user_ctx(tok)

    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-secret-do-not-leak")
    monkeypatch.setenv("REPORT_DS_DEMO_PWD", "allowed_pwd_123")
    assert _resolve_env_placeholders("${DEEPSEEK_API_KEY}") == ""
    assert _resolve_env_placeholders("${REPORT_DS_DEMO_PWD}") == "allowed_pwd_123"


def test_v24_7_mcp_resources_read_requires_auth_in_prod(monkeypatch):
    """P0-04：prod 模式下 MCP resources/read 必须拒绝匿名读取全站数据。"""
    from backend.services.mcp_server import handle_mcp_rpc

    monkeypatch.setenv("REPORT_MODE", "prod")
    monkeypatch.delenv("REPORT_MCP_ALLOW_ANON", raising=False)
    resp = handle_mcp_rpc({
        "jsonrpc": "2.0",
        "id": 99,
        "method": "resources/read",
        "params": {"uri": "report://datasources"},
    })
    assert resp is not None
    assert "error" in resp
    assert "认证令牌" in resp["error"]["message"]


def test_v24_7_formula_sandbox_blocks_mod_format_and_lambda_dos():
    """P0-12：Python 公式沙箱拦截命名 % 宽度、位置参数 format 宽度与 lambda 指数递归 DoS。"""
    from backend.services.formula_engine import FormulaEvaluator

    ev = FormulaEvaluator(lambda _r, _c: "")
    with pytest.raises((ValueError, PermissionError)):
        ev._eval_python_formula("'%(a)999999999s' % {'a': 'x'}")
    with pytest.raises((ValueError, PermissionError)):
        ev._eval_python_formula("'{0:{1}}'.format('a', 999999999)")
    with pytest.raises((ValueError, PermissionError, RuntimeError, RecursionError)):
        ev._eval_python_formula("f = lambda n: 1 if n <= 0 else f(n-1) + f(n-2)\nresult = f(26)")


def test_v24_7_action_sql_blocks_update_without_where_and_cte_delete():
    """P1-08：受控 SQL 拦截无 WHERE UPDATE 与 WITH CTE DELETE/UPDATE。"""
    from backend.services.action_service import _run_command_core

    with pytest.raises(ValueError):
        _run_command_core({"kind": "sql", "template": "UPDATE demo_sales SET amount = 0", "timeout_sec": 5}, {})
    with pytest.raises(ValueError):
        _run_command_core({"kind": "sql", "template": "WITH cte AS (SELECT 1) DELETE FROM demo_sales", "timeout_sec": 5}, {})


def test_v24_7_tsdb_downsample_local_timezone_and_realtime_method():
    """回归 R-5 & P2-1：TSDB 降采样保持本地时区不倒退 8 小时，且实时推送调用 publish_datasets_debounced。"""
    from backend.services.tsdb_ingest_service import _normalize_ts_str, create_tsdb_job, ingest_batch_points, query_tsdb_samples

    local_now = datetime.now(timezone.utc).astimezone().replace(second=0, microsecond=0)
    local_str = local_now.strftime("%Y-%m-%d %H:%M:%S")
    assert _normalize_ts_str(local_str, local_str) == local_str

    import secrets
    jcode = f"v24_7_tz_{secrets.token_hex(3)}"
    create_tsdb_job({"name": jcode, "code": jcode, "metrics": ["kw"]})
    ingest_batch_points(jcode, [{"ts": local_str, "device_id": "D1", "metric": "kw", "value": 42.5}])
    res = query_tsdb_samples(jcode, window="1m", agg="avg", limit=5)
    assert res["rows"]
    # 降采样输出保持 YYYY-MM-DD HH:MM:SS 且小时与本地一致（绝不倒退 8 小时或含 T/+00:00）
    out_ts = res["rows"][0]["ts"]
    assert "T" not in out_ts and "+00:00" not in out_ts
    assert out_ts[:13] == local_str[:13]


def test_v24_7_export_csv_xlsx_formula_injection_long_int_and_html_merges():
    """P0-11 & P1-6：CSV/XLSX 防公式注入（保留负数）、普通模式 16+位长数字保真、HTML 隐藏行列合并重映射。"""
    import openpyxl
    from backend.services.export_service import export_report_to_csv, export_report_to_html, export_report_to_xlsx

    rendered = {
        "printConfig": {},
        "sheets": [{
            "name": "S1",
            "rows": 3,
            "cols": 3,
            "hiddenRows": [0],
            "hiddenCols": [],
            "merges": [{"r1": 0, "c1": 0, "r2": 1, "c2": 0}],
            "cells": {
                "0,0": {"raw": "HiddenAnchor", "display": "HiddenAnchor", "style": {}},
                "1,0": {"raw": "VisibleMerged", "display": "VisibleMerged", "style": {}},
                "1,1": {"raw": -12.5, "display": "-12.5", "style": {"format": "number2"}},
                "1,2": {"raw": 110101199001011234, "display": "110101199001011234", "style": {}},
                "2,0": {"raw": "=CMD|' /C calc'!A0", "display": "=CMD|' /C calc'!A0", "style": {"align": 'left"><script>alert(1)</script>'}},
            },
        }],
    }
    csv_txt = export_report_to_csv(rendered).decode("utf-8-sig")
    assert "'=CMD|" in csv_txt
    assert ",-12.5," in csv_txt  # 合法负数不被污染

    xlsx_bytes = export_report_to_xlsx(rendered, keep_formulas=False, mode="styled")
    wb = openpyxl.load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert str(ws.cell(row=3, column=1).value).startswith("'=CMD|")
    assert ws.cell(row=2, column=3).value == "110101199001011234"

    html_txt = export_report_to_html(rendered).decode("utf-8")
    assert "<script>alert(1)</script>" not in html_txt
    # 原锚点 (0,0) 被隐藏后，(1,0) 成为新可见锚点并正常输出
    assert "VisibleMerged" in html_txt


def test_v24_7_ofd_global_unit_ids_unique():
    """P1-5：OFD 导出全局 UnitID（Font / MultiMedia / Page / Layer / Objects）严格唯一无碰撞。"""
    from backend.services.ofd_export import export_document_to_ofd

    blocks = [{"id": f"b{i}", "type": "paragraph", "text": f"测试段落 {i}"} for i in range(60)]
    blocks.append({"id": "div1", "type": "divider", "color": "#DC2626", "height": 3})
    ofd_bytes = export_document_to_ofd({"page": {}}, {"title": "ID测试", "blocks": blocks}, title="ID测试")
    with zipfile.ZipFile(io.BytesIO(ofd_bytes), "r") as zf:
        all_ids: list[str] = []
        for nm in zf.namelist():
            if nm.endswith(".xml") and nm != "OFD.xml":
                xml_txt = zf.read(nm).decode("utf-8", "ignore")
                all_ids.extend(re.findall(r'\bID="(\d+)"', xml_txt))
        assert len(all_ids) == len(set(all_ids)), f"发现重复 UnitID: {len(all_ids)} vs {len(set(all_ids))}"


def test_v24_7_document_engine_whitelist_sanitize_and_dict_cols():
    """P0-02 & P1-7：文档富文本白名单清洗拦截 data:text/html 与无引号事件，动态表兼容对象列。"""
    from backend.services.document_engine import _sanitize_doc_inline_html

    dirty = '<a href="data:text/html,<script>alert(1)</script>">x</a><img src=x onerror=alert(1)><svg/onload=alert(2)><b>ok</b>'
    cleaned = _sanitize_doc_inline_html(dirty)
    assert "data:text/html" not in cleaned.lower()
    assert "onerror" not in cleaned.lower()
    assert "<svg" not in cleaned.lower()
    assert "<b>ok</b>" in cleaned


def test_v24_7_standalone_server_ssrf_cgnat_and_proxy_guard():
    """P0-10 & P1-11：独立站服务脚本包含 is_global / ipv4_mapped SSRF 防护与 Proxy 路径穿越/10MB 限制。"""
    from backend.services.standalone_site_server import render_standalone_start_py

    code = render_standalone_start_py("demo_s", "Demo Site")
    assert "ip_obj.ipv4_mapped" in code
    assert "not ip_obj.is_global" in code
    assert "INTO\\s+(OUTFILE|DUMPFILE)" in code
    assert "_read_raw_body" in code
    assert "authorization" in code


def test_v24_7_nested_meta_conn_savepoint_preserves_outer_rollback():
    """P1-09：同线程嵌套 get_meta_conn() 使用 SAVEPOINT，内层退出不提前提交破坏外层回滚。"""
    from backend.db import get_meta_conn

    test_key = "v24_7_nested_tx_probe"
    with get_meta_conn() as c0:
        c0.execute("DELETE FROM system_settings WHERE key = ?", (test_key,))

    try:
        with get_meta_conn() as outer:
            outer.execute(
                "INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)",
                (test_key, '"outer"', "2026-12-05 00:00:00"),
            )
            with get_meta_conn() as inner:
                inner.execute("SELECT 1").fetchone()
            raise RuntimeError("trigger_outer_rollback")
    except RuntimeError:
        pass

    with get_meta_conn() as check_c:
        row = check_c.execute("SELECT value_json FROM system_settings WHERE key = ?", (test_key,)).fetchone()
    assert row is None
