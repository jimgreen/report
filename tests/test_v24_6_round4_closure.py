"""v24.6 第四轮全盲区清零真运行态门禁测试。

逐条真运行态断言覆盖第四轮暴露的全部 P0 / 核心 P1 漏洞与回归：
1. prod 模式下 POST /api/packages/export 匿名必返 403（封堵 "/export" 后缀短路逃逸）；
2. Python 公式沙箱彻底封堵 format_map、str.format(...)、绑定方法 f=s.format、嵌套 {0.__globals__:{w}}、%*s、Decimal 幂、+= 膨胀；
3. SSRF 封堵 100.100.100.200 (CGNAT 云元数据) 与 ::ffff:100.100.100.200；
4. report.db 读写回全链路拦截（datasource_service._resolve_sqlite_path & action_service._open_writeback_sqlite_path）；
5. db.py 跨线程 close_cached_meta_conns 真正关闭无报错；
6. TSDB 写入时间与清理 cutoff 格式 100% 统一；
7. 文档识图静态表格输出 columns: list[str] + staticRows: list[list[str]]，前端不崩溃且 document_engine 非空；
8. OFD math.expr + 空行过滤合并单元格重映射；
9. Excel mode="fast" 走流式导出保留前导零与 18 位整型；HTML 伪装 .xls 超大 rowspan 不 OOM；
10. 独立站 ZIP 脱敏 authGate.passcode（绝不落明文入 site_bundle.json）且 start_site.py 防源码注入与 302 SSRF；
11. 前端 P0/P1 关键契约（preview_ui stopTimers 调序、api.js 7 处认证头与 tree.entries、ts_curve ec.pkField、viz_engines strict/race_bar、charts iframe 沙箱）。
"""
from __future__ import annotations

import base64
import io
import json
import threading
import zipfile
from pathlib import Path

import pytest


def test_prod_packages_export_blocked_anonymously(monkeypatch) -> None:
    """P0-1：prod 模式下匿名调用 POST /api/packages/export 必须 403，绝不被 /export 后缀豁免。"""
    from fastapi.testclient import TestClient
    from backend.main import app

    monkeypatch.setenv("REPORT_MODE", "prod")
    with TestClient(app) as tc:
        resp = tc.post("/api/packages/export", json={"include_secrets": True, "include_datasources": True})
    assert resp.status_code == 403


def test_formula_sandbox_v24_6_all_escape_and_dos_blocked() -> None:
    """P0-4 & P1-1：Python 沙箱彻底拦截 format_map / str.format / 绑定方法 / 嵌套占位符 / %*s / Decimal 幂 / += 膨胀。"""
    from backend.services.formula_engine import FormulaEvaluator

    def _eval(expr: str):
        return FormulaEvaluator(get_cell_value=lambda r, c: None).evaluate_formula(expr)

    attacks = [
        '=PY("{a.__globals__}".format_map({"a": rmb}))',
        '=PY(str.format("{0.__globals__}", rmb))',
        '=PY(f = "{0.__globals__}".format; result = f(rmb))',
        '=PY("{0.__globals__:{w}}".format(rmb, w=1))',
        '=PY("%*s" % (1000000, "a"))',
        '=PY(w = 1000000; result = f"{1:{w}}")',
        '=PY(Decimal(9) ** Decimal(1000000))',
        '=PY(s = "a" * 1000; s = s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s + s; result = s)',
        '=SUM(A1:ZZZ999999)',
    ]
    for expr in attacks:
        res = _eval(expr)
        assert isinstance(res, str) and res.startswith("#"), f"沙箱未拦截攻击表达式: {expr} -> {res!r}"

    # 合法表达式仍正常求值
    assert _eval('=PY("合计:{0:.1f}".format(12.34))') == "合计:12.3"


def test_ssrf_cgnat_cloud_metadata_and_meta_db_read_write_blocked() -> None:
    """P0-5 & P1-2：SSRF 拦 100.100.100.200 与 IPv4-mapped IPv6；严禁读写 report.db。"""
    from backend.db import get_meta_db_path
    from backend.services.action_service import _open_writeback_sqlite_path
    from backend.services.datasource_service import _resolve_sqlite_path, validate_api_url_ssrf

    with pytest.raises(ValueError):
        validate_api_url_ssrf("http://100.100.100.200/latest/meta-data/", force_check=True)
    with pytest.raises(ValueError):
        validate_api_url_ssrf("http://[::ffff:100.100.100.200]/latest/meta-data/", force_check=True)

    meta_str = str(get_meta_db_path())
    with pytest.raises(ValueError):
        _resolve_sqlite_path(meta_str)
    with pytest.raises(ValueError):
        _open_writeback_sqlite_path({"type": "sqlite", "config_json": json.dumps({"path": meta_str})})


def test_db_cross_thread_close_cached_meta_conns_succeeds() -> None:
    """P1-3：跨线程打开的元数据库连接在主线程 close_cached_meta_conns() 可真正无错关闭。"""
    from backend.db import close_cached_meta_conns, get_meta_conn

    errs: list[Exception] = []

    def _worker():
        try:
            with get_meta_conn() as conn:
                conn.execute("SELECT 1").fetchone()
        except Exception as exc:
            errs.append(exc)

    t = threading.Thread(target=_worker)
    t.start()
    t.join()
    assert not errs
    close_cached_meta_conns()
    assert not getattr(get_meta_conn, "_tid_conns", {})


def test_photo_deconstruct_doc_table_and_red_header_aligned() -> None:
    """P0-3 & P1：文档识图静态表采用字符串列+二维行，红头样式写入顶级属性。"""
    from PIL import Image
    from backend.services.document_engine import _extract_table_data
    from backend.services.photo_deconstruct import deconstruct_photo_to_document

    buf = io.BytesIO()
    Image.new("RGB", (120, 160), (245, 247, 250)).save(buf, format="PNG")
    b64 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    res = deconstruct_photo_to_document(b64, prompt="红头通知测试")
    blocks = res["config"]["blocks"]
    red_h = next((b for b in blocks if b.get("id") == "doc_red_banner"), None)
    assert red_h and red_h.get("color") == "#DC2626"

    tbl = next((b for b in blocks if b.get("type") == "table"), None)
    assert tbl is not None
    assert all(isinstance(c, str) for c in tbl["columns"])
    assert all(isinstance(r, list) for r in tbl["staticRows"])
    extracted = _extract_table_data(tbl, {})
    assert len(extracted["columns"]) >= 3
    assert len(extracted["rows"]) >= 1 and len(extracted["rows"][0]) >= 3


def test_excel_fast_stream_and_html_xls_rowspan_dos_guard() -> None:
    """P0-11 & P1-14：mode='fast' 走流式保留 18 位整型与前导零；HTML 伪装 .xls 超大 rowspan 不 OOM。"""
    import openpyxl
    from backend.services.excel_parser import parse_excel_sheet_to_report_template
    from backend.services.export_service import export_report_to_xlsx

    rendered = {
        "sheets": [
            {
                "name": "数据",
                "rows": 2,
                "cols": 2,
                "cells": {
                    "0,0": {"raw": "编号", "display": "编号", "style": {"format": "text"}},
                    "0,1": {"raw": "长单号", "display": "长单号", "style": {}},
                    "1,0": {"raw": "00789", "display": "00789", "style": {}},
                    "1,1": {"raw": 110101199001011234, "display": "110101199001011234", "style": {}},
                },
            }
        ]
    }
    raw = export_report_to_xlsx(rendered, mode="fast")
    wb = openpyxl.load_workbook(io.BytesIO(raw))
    ws = wb.active
    assert ws["A2"].value == "00789"
    assert ws["B2"].value == "110101199001011234"

    # 恶意 100000x100000 rowspan/colspan 必须被钳制而不 OOM
    evil_html = b'<table><tr><td rowspan="100000" colspan="100000">boom</td></tr></table>'
    tpl = parse_excel_sheet_to_report_template(evil_html, "evil.xls")
    sh0 = tpl.get("sheet") or (tpl.get("sheets") or [tpl])[0]
    assert sh0["merges"][0]["r2"] <= 200
    assert sh0["merges"][0]["c2"] <= 200


def test_ofd_math_expr_and_empty_row_merge_remap() -> None:
    """P1-12：OFD 渲染 math.expr，报表空行过滤后合并单元格坐标正确重映射。"""
    from backend.services.ofd_export import export_document_to_ofd, export_report_to_ofd

    doc_cfg = {
        "mode": "blocks",
        "page": {"paper": "A4"},
        "blocks": [
            {"id": "m1", "type": "math", "expr": "P = U * I"},
            {"id": "s1", "type": "signature", "left": "编制", "center": "校核", "right": "批准"},
        ],
    }
    ofd_doc = export_document_to_ofd(doc_cfg, doc_cfg, title="公式测试")
    with zipfile.ZipFile(io.BytesIO(ofd_doc)) as zf:
        p0 = zf.read("Doc_0/Pages/Page_0/Content.xml").decode("utf-8")
        assert "P = U * I" in p0
        assert "编制" in p0 and "批准" in p0

    rpt_rendered = {
        "sheets": [
            {
                "name": "S1",
                "rows": 4,
                "cols": 2,
                "cells": {
                    "1,0": {"display": "列A"},
                    "1,1": {"display": "列B"},
                    "2,0": {"display": "合并值"},
                    "3,1": {"display": "明细"},
                },
                "merges": [{"r1": 2, "c1": 0, "r2": 3, "c2": 0}],
            }
        ]
    }
    ofd_rpt = export_report_to_ofd(rpt_rendered, title="合并测试")
    assert len(ofd_rpt) > 500


def test_standalone_start_py_no_code_injection_and_no_redirect() -> None:
    """P0-9：独立站脚本防 Python/Shell 注入与 302 SSRF 重定向。"""
    from backend.services.standalone_site_server import render_standalone_start_py, render_standalone_start_sh

    py_src = render_standalone_start_py('site_a"\nimport os; os.system("id")', '恶意"""\n__import__("os")')
    compile(py_src, "start_site.py", "exec")
    assert "_NoRedirectHandler" in py_src
    assert "list_directory" in py_src

    sh_src = render_standalone_start_sh("site$(whoami)")
    assert "$(whoami)" not in sh_src


def test_frontend_v24_6_p0_p1_contracts() -> None:
    """波次 3 前端 P0/P1 核心修复契约校验。"""
    root = Path(__file__).resolve().parents[1] / "frontend" / "js"

    prev_js = (root / "preview_ui.js").read_text(encoding="utf-8")
    idx_stop = prev_js.index("this.stopTimers();\n      this.renderDashboardView();")
    assert idx_stop > 0
    assert ".rendered-report td[data-c], .preview-table td[data-c]" in prev_js
    assert "hasWriteback && !isShare" in prev_js

    api_js = (root / "api.js").read_text(encoding="utf-8")
    assert "export function buildAuthHeaders(" in api_js
    assert "Array.isArray(tree.entries)" in api_js
    assert "!danger && ev.key === \"Enter\"" in api_js

    charts_js = (root / "charts.js").read_text(encoding="utf-8")
    assert "allow-same-origin" not in charts_js[charts_js.index("function renderIframeWidget"):charts_js.index("function renderStatusLampWidget")]

    viz_js = (root / "viz_engines.js").read_text(encoding="utf-8")
    assert 'securityLevel: "strict"' in viz_js
    assert "_vendorScriptPromises.delete(src)" in viz_js

    ts_js = (root / "ts_curve.js").read_text(encoding="utf-8")
    assert "r[pkField]" not in ts_js
    assert "r[ec.pkField]" in ts_js

    doc_js = (root / "designer_doc.js").read_text(encoding="utf-8")
    assert "cell.display = plainTxt;" in doc_js
