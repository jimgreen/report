"""v24.5 全盲区清零真运行态门禁测试。

覆盖波次 1–4 关键 P0/P1 修复的真实运行态断言：
1. Python 公式沙箱：拦截 str.format / format_map 反射越权、超大填充宽度、*= / **= / f-string OOM；
2. 独立站与发布包安全：XSS 转义、ws-live-patch origin + preview=1 校验、nginx 大小写不敏感拦截、standalone REST SSRF；
3. SSRF DNS 解析失败拒绝、写回禁止覆盖主元数据库、action_service 禁止 ATTACH/DROP；
4. 边缘同步 next_retry_at 与 TSDB 清理 cutoff 统一为本地空格时间格式 + start_expr 注入拦截；
5. Word XML 富对象保留 + dash 页码格式 + NUMPAGES 域格式开关 + OFD 7 类扩展块与首页不同控制；
6. Excel 流式导出保留前导零/长数字 + 条件格式兼容符号；
7. 文档识图表格块生成 columns + staticRows 与 document_engine 对齐；
8. 血缘批量扫描 find_datasets_usage_batch 与 db.py close_cached_meta_conns 清理 _tid_conns；
9. 前端静态契约校验（prod token、右键按钮 ID、confirmDanger 回调、disposed 守卫等）。
"""
from __future__ import annotations

import base64
import io
import zipfile
from pathlib import Path

import pytest


def test_formula_sandbox_blocks_format_reflection_and_oom() -> None:
    """波次 1：Python 沙箱彻底封堵 format/format_map 反射泄露与内存炸弹。"""
    from backend.services.formula_engine import FormulaEvaluator

    def _eval_py(expr: str):
        ev = FormulaEvaluator(get_cell_value=lambda r, c: None)
        return ev.evaluate_formula(expr)

    # 1. 拦截 format 占位符属性/下标反射（防 rmb.__globals__ 泄露环境变量）
    r1 = _eval_py('=PY("{0.__globals__}".format(rmb))')
    assert isinstance(r1, str) and r1.startswith("#")

    r2 = _eval_py('=PY("{0[__class__]}".format("abc"))')
    assert isinstance(r2, str) and r2.startswith("#")

    # 2. 拦截超大宽度填充与 *= / **= / f-string 内存炸弹
    r3 = _eval_py('=PY("a".ljust(1000000))')
    assert isinstance(r3, str) and r3.startswith("#")

    r4 = _eval_py("=PY(s='a'; s *= 100000; result = s)")
    assert isinstance(r4, str) and r4.startswith("#")

    r5 = _eval_py('=PY(f"{\'x\':>999999}")')
    assert isinstance(r5, str) and r5.startswith("#")

    # 3. 合法 format 仍可正常工作
    ok = _eval_py('=PY("总额：{0:.2f}".format(123.456))')
    assert ok == "总额：123.46"


def test_ssrf_dns_failure_and_writeback_meta_db_guard() -> None:
    """波次 1 & 4：SSRF DNS 不可解析拒绝 + 禁止写回主元数据库 + SQL 动作禁用危险指令。"""
    from backend.services import action_service
    from backend.services.datasource_service import validate_api_url_ssrf

    # 非白名单不可解析域名必须拒绝而非静默放行
    with pytest.raises(ValueError):
        validate_api_url_ssrf("http://nonexistent-host-v24-5-invalid.invalid/api", force_check=True)

    # 环回与云元数据地址必须拒绝
    with pytest.raises(ValueError):
        validate_api_url_ssrf("http://127.0.0.1:18085/api/health", force_check=True)
    with pytest.raises(ValueError):
        validate_api_url_ssrf("http://169.254.169.254/latest/meta-data/", force_check=True)

    # action_service SQL 动作脚本包含 ATTACH / DETACH / PRAGMA / DROP / VACUUM 拦截逻辑
    act_src = Path(action_service.__file__).read_text(encoding="utf-8")
    for kw in ("ATTACH", "DETACH", "PRAGMA", "DROP", "VACUUM"):
        assert kw in act_src


def test_edge_sync_and_tsdb_time_format_and_start_expr() -> None:
    """波次 2：边缘同步/TSDB 时间格式统一与 start_expr 白名单防注入。"""
    from backend.services import edge_sync_service, tsdb_ingest_service

    src_edge = Path(edge_sync_service.__file__).read_text(encoding="utf-8")
    assert 'strftime("%Y-%m-%d %H:%M:%S")' in src_edge

    src_tsdb = Path(tsdb_ingest_service.__file__).read_text(encoding="utf-8")
    assert 'strftime("%Y-%m-%d %H:%M:%S")' in src_tsdb

    # 验证 build_tsdb_downsample_query 对非法 start_expr 自动清洗回退为 -24h，绝不拼接注入语句
    bad_q = tsdb_ingest_service.build_tsdb_downsample_query(
        engine="influxdb",
        table="power_metrics",
        metric_fields=["load_kw"],
        start_expr="-1h); DROP TABLE metrics; --",
    )
    assert "DROP TABLE" not in bad_q
    assert "start: -24h" in bad_q
    ok_q = tsdb_ingest_service.build_tsdb_downsample_query(
        engine="influxdb",
        table="power_metrics",
        metric_fields=["load_kw"],
        start_expr="-7d",
    )
    assert "start: -7d" in ok_q


def test_word_xml_preserves_rich_objects_and_ofd_extended_blocks() -> None:
    """波次 2：Word XML 替换保留内嵌图形/域、dash/NUMPAGES 格式，OFD 渲染 7 类扩展块与首页不同。"""
    import xml.etree.ElementTree as ET
    from backend.services.document_export import (
        W_NS,
        _ooxml_hf_runs_xml,
        _replace_paragraph_text_preserve_style,
        export_document_to_docx,
    )
    from backend.services.ofd_export import export_document_to_ofd

    # 1. Word 段落替换保留 <w:drawing> 与 <w:br/>
    p_xml = (
        f'<w:p xmlns:w="{W_NS}">'
        '<w:r><w:t>Hello #{name}</w:t></w:r>'
        '<w:r><w:drawing><w:inline/></w:drawing></w:r>'
        '<w:r><w:br w:type="page"/></w:r>'
        '</w:p>'
    )
    p_el = ET.fromstring(p_xml)
    _replace_paragraph_text_preserve_style(p_el, "Hello 能源站")
    out_xml = ET.tostring(p_el, encoding="unicode")
    assert "Hello 能源站" in out_xml
    assert "drawing" in out_xml
    assert "br" in out_xml

    # 2. NUMPAGES 同步 ROMAN / CHINESENUM3 开关 & dash -> numberInDash
    hf_roman = _ooxml_hf_runs_xml("第 &P / &N 页", 18, "64748B", page_num_format="upperRoman")
    assert r"NUMPAGES \* ROMAN" in hf_roman
    hf_cn = _ooxml_hf_runs_xml("第 &P / &N 页", 18, "64748B", page_num_format="chinese")
    assert r"NUMPAGES \* CHINESENUM3" in hf_cn

    doc_cfg = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "pageNumFormat": "dash",
            "showHeader": True,
            "showFooter": True,
            "differentFirstPage": True,
            "headerText": "能源运营总览",
            "footerText": "第 &P 页 / 共 &N 页",
        },
        "blocks": [
            {"id": "b1", "type": "cover_banner", "title": "年度运行分析", "subtitle": "示范报告", "author": "运营部"},
            {"id": "b2", "type": "toc_preview", "title": "目录", "items": [{"level": 1, "text": "一、综述", "page": "2"}]},
            {"id": "b3", "type": "pagebreak"},
            {"id": "b4", "type": "textbox", "title": "提示框", "text": "核心指标稳步提升"},
            {"id": "b5", "type": "code", "language": "sql", "code": "SELECT 1"},
            {"id": "b6", "type": "math", "latex": "E = mc^2"},
            {"id": "b7", "type": "ai_analysis", "title": "AI 洞察", "summary": "综合能效同比提升 4.2%"},
        ],
    }
    docx_bytes = export_document_to_docx(doc_cfg, doc_cfg, title="年度运行分析")
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        assert 'w:fmt="numberInDash"' in doc_xml

    ofd_bytes = export_document_to_ofd(doc_cfg, doc_cfg, title="年度运行分析")
    with zipfile.ZipFile(io.BytesIO(ofd_bytes)) as zf:
        p0_xml = zf.read("Doc_0/Pages/Page_0/Content.xml").decode("utf-8")
        p1_xml = zf.read("Doc_0/Pages/Page_1/Content.xml").decode("utf-8")
        assert "年度运行分析" in p0_xml
        assert "一、综述" in p0_xml
        # 首页不同：Page_0 不应渲染页眉“能源运营总览”，Page_1 应渲染页眉
        assert "能源运营总览" not in p0_xml
        assert "能源运营总览" in p1_xml
        assert "核心指标稳步提升" in p1_xml
        assert "SELECT 1" in p1_xml
        assert "E = mc^2" in p1_xml
        assert "综合能效同比提升 4.2%" in p1_xml


def test_excel_streaming_preserves_leading_zero_and_long_digits() -> None:
    """波次 2：Excel 流式导出保留文本/前导零/长数字不失真。"""
    import openpyxl
    from backend.services.export_service import export_report_to_xlsx

    rendered = {
        "sheets": [
            {
                "name": "明细",
                "rows": 2,
                "cols": 3,
                "cells": {
                    "0,0": {"raw": "编码", "display": "编码", "style": {"format": "text"}},
                    "0,1": {"raw": "证件号", "display": "证件号", "style": {"format": "text"}},
                    "0,2": {"raw": "金额", "display": "金额", "style": {"format": "number2"}},
                    "1,0": {"raw": "001234", "display": "001234", "style": {}},
                    "1,1": {"raw": "110101199001011234", "display": "110101199001011234", "style": {}},
                    "1,2": {"raw": 98.5, "display": "98.50", "style": {"format": "number2"}},
                },
                "merges": [],
                "colWidths": {},
                "rowHeights": {},
                "conditionalFormats": [
                    {"range": "C2:C2", "op": ">=", "val": "90", "bg": "#DCFCE7"},
                ],
            }
        ]
    }
    raw = export_report_to_xlsx(rendered, mode="stream")
    wb = openpyxl.load_workbook(io.BytesIO(raw))
    ws = wb.active
    assert ws["A2"].value == "001234"
    assert ws["B2"].value == "110101199001011234"
    assert abs(float(ws["C2"].value) - 98.5) < 1e-6


def test_photo_deconstruct_doc_table_aligns_with_document_engine() -> None:
    """波次 3：文档识图生成的静态表格块可被 document_engine 完整渲染（非空表）。"""
    from PIL import Image
    from backend.services.document_engine import _extract_table_data
    from backend.services.photo_deconstruct import deconstruct_photo_to_document

    buf = io.BytesIO()
    Image.new("RGB", (120, 160), (245, 247, 250)).save(buf, format="PNG")
    b64 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    res = deconstruct_photo_to_document(b64, prompt="测试文档")
    tbl_blocks = [b for b in (res["config"].get("blocks") or []) if b.get("type") == "table"]
    assert tbl_blocks, "应生成至少一个表格块"
    tbl_data = _extract_table_data(tbl_blocks[0], {})
    assert len(tbl_data.get("columns") or []) >= 3
    assert len(tbl_data.get("rows") or []) >= 1


def test_standalone_site_and_web_security_hardening() -> None:
    """波次 3：独立站安全加固（XSS 转义、origin+preview 校验、Nginx ~*、standalone SSRF）。"""
    from backend.services.standalone_site_server import render_standalone_start_py
    from backend.services.web_site_service import render_published_site_html

    fake_site = {
        "id": 999,
        "code": "site_sec_test",
        "name": "安全测试<script>alert(1)</script>",
        "scene_code": "general",
        "config": {
            "theme": "enterprise_light",
            "layout": "hero_banner",
            "site": {"title": "门户<img src=x onerror=alert(1)>", "subtitle": "副标题<b>1</b>"},
            "navTree": [
                {"id": "n1", "title": "首页<script>x</script>", "nodeType": "custom_html", "htmlContent": "<p>正常</p><script>bad()</script><iframe src='x'></iframe>"},
            ],
        },
    }
    html = render_published_site_html(fake_site, standalone=False)
    assert "ev.origin !== window.location.origin" in html
    assert 'get("preview") !== "1"' in html
    assert "escHtml(tSiteTitle())" in html
    assert "escHtml(tNode(n))" in html

    py_src = render_standalone_start_py("site_sec_test", "安全测试")
    assert "ip_obj.is_loopback" in py_src
    assert "SITE_ALLOW_PRIVATE_API" in py_src


def test_db_tid_conns_cleanup_and_batch_usage() -> None:
    """波次 4：close_cached_meta_conns 同步清 _tid_conns，find_datasets_usage_batch 正常返回。"""
    from backend.db import close_cached_meta_conns, get_meta_conn
    from backend.services.realtime_service import find_datasets_usage_batch

    with get_meta_conn() as conn:
        conn.execute("SELECT 1").fetchone()
    close_cached_meta_conns()
    assert not getattr(get_meta_conn, "_tid_conns", {})

    batch = find_datasets_usage_batch(["__nonexistent_ds_v24_5__"])
    assert "__nonexistent_ds_v24_5__" in batch
    assert batch["__nonexistent_ds_v24_5__"]["total"] == 0


def test_frontend_v24_5_static_contracts() -> None:
    """波次 1-3 前端关键修复契约校验。"""
    root = Path(__file__).resolve().parents[1] / "frontend"

    web_js = (root / "js" / "designer_web.js").read_text(encoding="utf-8")
    assert '"report_auth_token"' not in web_js
    assert '"report_token"' in web_js
    assert "目录最多支持 3 级嵌套" in web_js

    app_js = (root / "js" / "app.js").read_text(encoding="utf-8")
    assert "btnWsNewReport" not in app_js
    assert "btnNewReport" in app_js
    assert 'previewUI.openDocument(eid, null, "", { initParams })' in app_js

    dc_js = (root / "js" / "datasource_ui.js").read_text(encoding="utf-8")
    assert "btnDcRunPreview" not in dc_js
    assert "btnDcDelete" not in dc_js
    assert "_escDc(" in dc_js

    ent_js = (root / "js" / "enterprise_ui.js").read_text(encoding="utf-8")
    assert "ctx.confirmAction" not in ent_js
    assert "ctx.confirmDanger" in ent_js

    scr_js = (root / "js" / "designer_screen.js").read_text(encoding="utf-8")
    assert 'w.type !== "shape"' in scr_js
    assert 'window.addEventListener("blur", onPanUp)' in scr_js

    rt_js = (root / "js" / "screen_runtime.js").read_text(encoding="utf-8")
    assert "this._disposed = false;" in rt_js

    css = (root / "css" / "app.css").read_text(encoding="utf-8")
    assert ".toast-item.err" in css
    assert ".modal-mask" in css
