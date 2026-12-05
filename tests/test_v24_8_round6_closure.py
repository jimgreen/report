"""v24.8 第六轮 6 处回归止血与全链路安全/独立站/导出/前端清零真运行态门禁测试。"""

from __future__ import annotations

import ast
import io
import json
import os
import re
import subprocess
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def client() -> TestClient:
    bootstrap_storage()
    with TestClient(app) as c:
        yield c


def test_r1_standalone_start_py_sql_and_double_slash_guard() -> None:
    """R-1 门禁：独立站生成的 start_site.py 可通过 ast.parse、真执行 SELECT 1 通过，且拦截双斜杠与编码绕过。"""
    from backend.services.standalone_site_server import render_standalone_start_py

    src = render_standalone_start_py("demo_v248", "演示站点")
    ast.parse(src)
    ns: dict[str, object] = {"__file__": str(ROOT / "start_site.py")}
    exec(compile(src, "start_site.py", "exec"), ns)
    eng = ns["StandaloneDataEngine"]()  # type: ignore[operator]
    assert eng._check_readonly_sql("SELECT 1") == "SELECT 1"
    assert eng._check_readonly_sql("WITH t AS (SELECT 1) SELECT * FROM t")
    with pytest.raises(ValueError):
        eng._check_readonly_sql("/* comment */ DROP TABLE users")
    is_forbid = ns["_is_forbidden_static_path"]  # type: ignore[assignment]
    assert is_forbid("//db/ds1_sample.db") is True
    assert is_forbid("/%2f/db/ds1_sample.db") is True
    assert is_forbid("/config/datasources.json") is True
    assert is_forbid("/index.html") is False


def test_r2_datasource_ui_no_undefined_esc_in_dataset_editor() -> None:
    """R-2 门禁：datasource_ui.js 的 _renderDatasetEditor 中不再存在未定义局部 esc(...) 调用。"""
    src = (ROOT / "frontend/js/datasource_ui.js").read_text(encoding="utf-8")
    idx = src.index("_renderDatasetEditor(panel) {")
    tail = src[idx:]
    assert not re.search(r"(?<![A-Za-z0-9_])esc\(", tail), "检测到 _renderDatasetEditor 中残留未定义 esc(...) 调用"


def test_r3_document_inline_html_blocks_attr_quote_escape_xss() -> None:
    """R-3 门禁：_sanitize_doc_inline_html 必须转义属性值双引号并保留 rel=\"noopener\" 兼容契约。"""
    from backend.services.document_engine import _sanitize_doc_inline_html

    dirty = '<a href="https://example.com/?a=1&quot; onmouseover=alert(1)" title="x&quot; onclick=evil()">点我</a><span style="color:red;background:url(javascript:alert(1))">hi</span><svg><script>alert(1)</script></svg>'
    cleaned = _sanitize_doc_inline_html(dirty)
    assert 'rel="noopener"' in cleaned
    assert '&quot;' in cleaned
    # 确认双引号被严格转义在属性值内部，不存在未转义的属性闭合逃逸
    assert '" onmouseover=' not in cleaned
    assert '" onclick=' not in cleaned
    assert "<svg" not in cleaned.lower()
    assert "javascript:" not in cleaned.lower()
    assert "url(" not in cleaned.lower()


def test_r4_embed_portal_scope_allows_bound_children_and_blocks_refresh(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-4 门禁：嵌入门户 Token 放行门户内绑定子资源，拒绝未绑定资源与 /api/auth/refresh 续期洗白。"""
    from backend.db import get_meta_conn
    from backend.services.auth_service import issue_embed_ticket

    with get_meta_conn() as conn:
        rpt = conn.execute("SELECT id FROM reports WHERE deleted_at = '' ORDER BY id ASC LIMIT 1").fetchone()
        dash = conn.execute("SELECT id FROM dashboards WHERE deleted_at = '' ORDER BY id ASC LIMIT 1").fetchone()
    assert rpt and dash
    rid, did = int(rpt["id"]), int(dash["id"])

    # 创建一个绑定上述报表的门户（使用随机编码并自动清理）
    import uuid
    p_code = f"portal_v248_{uuid.uuid4().hex[:8]}"
    resp_p = client.post(
        "/api/portals",
        json={
            "name": "v248嵌入测试门户",
            "code": p_code,
            "layout": "sidebar",
            "nav_items": [{"title": "子报表", "targetType": "report", "targetId": rid}],
            "description": "门禁测试",
        },
    )
    assert resp_p.status_code == 200
    pid = int(resp_p.json()["id"])

    try:
        monkeypatch.setenv("REPORT_MODE", "prod")
        tkt = issue_embed_ticket(username="admin", role="admin", tenant_id="default", target_type="portal", target_id=pid)
        ex = client.post("/api/auth/embed-ticket/exchange", json={"ticket": tkt["ticket"]})
        assert ex.status_code == 200
        ex_data = ex.json()
        assert ex_data.get("role") == "viewer" or (ex_data.get("user") or {}).get("role") == "viewer"
        embed_tok = ex_data["token"]
        hdr = {"Authorization": f"Bearer {embed_tok}"}

        # 门户本身与已绑定子报表放行
        assert client.get(f"/api/portals/{pid}", headers=hdr).status_code == 200
        assert client.get(f"/api/reports/{rid}", headers=hdr).status_code == 200
        # 未绑定的大屏与刷新端点必须被 403 拒绝
        assert client.get(f"/api/dashboards/{did}", headers=hdr).status_code == 403
        assert client.post("/api/auth/refresh", headers=hdr).status_code == 403
    finally:
        with get_meta_conn() as conn:
            conn.execute("DELETE FROM portals WHERE id = ?", (pid,))


def test_r5_and_r6_frontend_regressions_fixed() -> None:
    """R-5 & R-6 门禁：designer_web.js 调用 getDashboards()；charts.js 404 GeoJSON 使用 60s 负缓存。"""
    dw = (ROOT / "frontend/js/designer_web.js").read_text(encoding="utf-8")
    assert "this.ctx.getDashboards?.()" in dw
    assert "this.ctx.dashboards ||" not in dw

    ch = (ROOT / "frontend/js/charts.js").read_text(encoding="utf-8")
    assert "_GEOJSON_NEG_TTL_MS" in ch
    assert "negative: true, expireAt:" in ch


def test_v2_token_colon_encoding_and_secret_status() -> None:
    """V2 Token 用户名/租户含冒号不触发 7 段字段错位；持久密钥文件被识别为非默认密钥。"""
    from backend.services.auth_service import get_secret_security_status, sign_session, verify_session

    tok = sign_session("alice:ops", "viewer", tenant_id="t:01")
    assert len(tok.split(":")) == 6
    sess = verify_session(tok)
    assert sess is not None
    assert sess["username"] == "alice:ops"
    assert sess["role"] == "viewer"
    assert sess["tenant_id"] == "t:01"

    st = get_secret_security_status()
    assert "secret_source" in st
    assert isinstance(st["using_default_secret"], bool)


def test_local_data_path_sandbox_blocks_sensitive_files() -> None:
    """本地文件数据源必须无条件封禁 report.db / .report_secret.key / /etc/passwd。"""
    from backend.db import get_meta_db_path
    from backend.services.datasource_service import _assert_safe_local_data_path

    with pytest.raises(ValueError):
        _assert_safe_local_data_path(str(get_meta_db_path()))
    with pytest.raises(ValueError):
        _assert_safe_local_data_path(str(get_meta_db_path().parent / ".report_secret.key"))
    with pytest.raises(ValueError):
        _assert_safe_local_data_path("/etc/passwd")


def test_formula_sandbox_blocks_7_dos_vectors() -> None:
    """公式沙箱必须拦截 translate/裸方法引用/Counter.elements/sum 序列拼接/Starred 放大/超大 int 与 Decimal。"""
    from backend.services.formula_engine import FormulaEvaluator

    ev = FormulaEvaluator(lambda r, c: 0)
    bad_exprs = [
        "=PY('a'.translate({97: 'x' * 50000}))",
        "=PY(fn = 'a'.replace; fn('a', 'b'))",
        "=PY(list(Counter({'a': 999999}).elements()))",
        "=PY(sum([[1] * 100 for _ in range(5)], []))",
        "=PY([*range(5000), *range(5000), *range(5000)])",
        "=PY(int('9' * 2000))",
        "=PY(Decimal('9' * 2000))",
    ]
    for expr in bad_exprs:
        res = ev.evaluate_formula(expr)
        assert res == "#ERR", f"沙箱未拦截 DoS 表达式: {expr} -> {res}"


def test_web_site_passcode_never_leaked_and_tenant_isolated(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """快速建站落库与查询永不泄露明文 passcode，且跨租户访问返回 403。"""
    from backend.services.auth_service import sign_session

    monkeypatch.setenv("REPORT_MODE", "prod")
    tok_a = sign_session("u_a", "designer", tenant_id="tenant_a")
    tok_b = sign_session("u_b", "designer", tenant_id="tenant_b")

    res_create = client.post(
        "/api/web-sites",
        headers={"Authorization": f"Bearer {tok_a}"},
        json={
            "name": "租户A保密站点",
            "code": "tenant_a_secret_site",
            "config": {
                "site": {"title": "租户A保密站点"},
                "authGate": {"enabled": True, "passcode": "TopSecret#248"},
                "navTree": [],
            },
        },
    )
    assert res_create.status_code == 200
    site_obj = res_create.json()
    ag = site_obj["config"]["authGate"]
    assert "passcode" not in ag
    assert ag.get("hasPasscode") is True
    assert ag.get("passcodeHash")

    # 租户 B 访问租户 A 的站点必须返回 403
    try:
        res_cross = client.get(f"/api/web-sites/{site_obj['id']}", headers={"Authorization": f"Bearer {tok_b}"})
        assert res_cross.status_code == 403
    finally:
        from backend.db import get_meta_conn
        with get_meta_conn() as conn:
            conn.execute("DELETE FROM web_sites WHERE id = ?", (int(site_obj["id"]),))


def test_mcp_prod_viewer_blocked_for_internal_admin_tools(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """生产模式下 MCP viewer 角色禁止调用 datasource_list 等内部管理类只读工具。"""
    from backend.services.auth_service import sign_session

    monkeypatch.setenv("REPORT_MODE", "prod")
    tok_v = sign_session("v_user", "viewer", tenant_id="default")
    resp = client.post(
        "/mcp",
        headers={"Authorization": f"Bearer {tok_v}"},
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "datasource_list", "arguments": {}},
        },
    )
    assert resp.status_code in (200, 403)
    if resp.status_code == 200:
        text_blob = json.dumps(resp.json(), ensure_ascii=False)
        assert "insufficient_role" in text_blob or "无权调用" in text_blob


def test_embed_sdk_is_classic_script_and_rejects_javascript_base_url() -> None:
    """report_embed_sdk.js 必须为无顶层 export 的经典脚本，且拒绝 javascript: 协议 baseUrl。"""
    sdk_path = ROOT / "frontend/js/report_embed_sdk.js"
    src = sdk_path.read_text(encoding="utf-8")
    assert not re.search(r"^\s*export\s+", src, re.MULTILINE)
    js_check = (
        "const sdk = require('./frontend/js/report_embed_sdk.js');"
        "let blocked = false;"
        "try { sdk.mount({ innerHTML: '', appendChild() {} }, { baseUrl: 'javascript:alert(1)' }); }"
        "catch (e) { blocked = /http/i.test(String(e.message)); }"
        "if (!blocked) process.exit(2);"
        "console.log('SDK_OK');"
    )
    proc = subprocess.run(["node", "-e", js_check], cwd=str(ROOT), capture_output=True, text=True, check=False)
    assert proc.returncode == 0 and "SDK_OK" in proc.stdout, proc.stderr


def test_document_export_xml_safety_and_divider_image_fidelity() -> None:
    """DOCX/HTML/PDF 导出含双引号与非法控制字符不损坏 XML，且完整支持 divider 颜色/高度与独立 image 块。"""
    import xml.etree.ElementTree as ET
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )

    # 1x1 PNG base64
    tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    rendered = {
        "mode": "blocks",
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {"type": "heading", "level": 1, "text": '含"双引号"与\x00控制字符标题'},
            {"type": "divider", "color": "#2563EB", "height": 3},
            {"type": "image", "url": tiny_png, "width": 200, "align": "center", "caption": '图1 "示意图"'},
        ],
    }
    docx_bytes = export_document_to_docx({}, rendered, title='测试"文档"\x0b')
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        doc_xml = zf.read("word/document.xml")
        ET.fromstring(doc_xml)
        assert b"2563EB" in doc_xml
        assert any(n.startswith("word/media/") for n in zf.namelist())

    html_bytes = export_document_to_html(rendered, title="测试HTML")
    html_text = html_bytes.decode("utf-8")
    assert "border-top:3px solid #2563EB" in html_text
    assert "<img " in html_text

    pdf_bytes = export_document_to_pdf(rendered, title="测试PDF")
    assert pdf_bytes.startswith(b"%PDF-")


def test_tsdb_epoch_4_levels_parsing() -> None:
    """TSDB 时间戳解析必须准确区分秒 / 毫秒 / 微秒 / 纳秒 4 个量级，不把微秒误判成 1970 年。"""
    from backend.services.tsdb_ingest_service import _normalize_ts_str

    # 2025-01-01 00:00:00 UTC = 1735689600
    s_sec = _normalize_ts_str("1735689600", "")
    s_ms = _normalize_ts_str("1735689600000", "")
    s_us = _normalize_ts_str("1735689600000000", "")
    s_ns = _normalize_ts_str("1735689600000000000", "")
    assert s_sec == s_ms == s_us == s_ns
    assert s_us.startswith("2025-01-01")


def test_export_service_formula_injection_and_long_number_fidelity() -> None:
    """导出引擎必须阻断前导空格公式注入，且 XLSX 保真 16 位以上长数字与前导零编码。"""
    from openpyxl import load_workbook
    from backend.services.export_service import _sanitize_spreadsheet_formula_text, export_report_to_xlsx

    assert _sanitize_spreadsheet_formula_text("   =CMD|' /C calc'!A0").startswith("'")
    assert _sanitize_spreadsheet_formula_text(" +1+1").startswith("'")
    assert _sanitize_spreadsheet_formula_text("-123.45") == "-123.45"

    rendered = {
        "sheets": [
            {
                "name": "S1",
                "rows": 2,
                "cols": 3,
                "cells": {
                    "0,0": {"raw": "  =HYPERLINK(\"http://x\")", "display": "  =HYPERLINK(\"http://x\")", "style": {}},
                    "0,1": {"raw": "110101199001011234", "display": "110101199001011234", "style": {"format": "number0"}},
                    "0,2": {"raw": "001234", "display": "001234", "style": {"format": "number0"}},
                },
            }
        ]
    }
    xlsx_bytes = export_report_to_xlsx(rendered, mode="styled")
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb["S1"]
    assert str(ws["A1"].value).startswith("'")
    assert ws["B1"].value == "110101199001011234"
    assert ws["B1"].number_format == "@"
    assert ws["C1"].value == "001234"
    assert ws["C1"].number_format == "@"
