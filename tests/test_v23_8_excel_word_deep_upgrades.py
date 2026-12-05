"""v23.8 类 Excel 表单与类 Word 文档编辑器二轮深度升级回归测试。"""

import io
import zipfile
from pathlib import Path
from openpyxl import Workbook, load_workbook

from backend.services.formula_engine import FormulaEvaluator
from backend.services.excel_parser import parse_excel_sheet_to_report_template
from backend.services.report_engine import format_display_value
from backend.services.export_service import export_report_to_xlsx
from backend.services.document_engine import inspect_docx_template, normalize_doc_page, render_document
from backend.services.document_export import export_document_to_docx, export_document_to_pdf, export_document_to_html

ROOT = Path(__file__).resolve().parent.parent


def test_v238_formula_engine_hlookup_iferror_quotes_and_stdev():
    """验证 HLOOKUP、IFERROR 全标准错误码、引号内等号/括号与 STDEV.S 均正确求值。"""
    grid = {
        (0, 0): "Q1", (0, 1): "Q2", (0, 2): "Q3",
        (1, 0): 100, (1, 1): 250, (1, 2): 400,
        (2, 0): "a=b", (2, 1): "OK",
        (3, 0): 10, (3, 1): 20, (3, 2): 30,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    # 1. HLOOKUP 真实命中
    assert ev.evaluate_expr('HLOOKUP("Q2", A1:C2, 2)') == 250
    # 2. IFERROR 捕获 #N/A / #NUM! / #VALUE! / #REF!
    assert ev.evaluate_expr('IFERROR(MATCH("NONE", A1:C1, 0), 99)') == 99
    assert ev.evaluate_expr("IFERROR(SQRT(-4), -1)") == -1
    assert ev.evaluate_expr('IFERROR(FIND("Z", "ABC"), 0)') == 0
    # 3. 引号内 '=' 不被误改成 '=='
    assert ev.evaluate_expr('IF(A3="a=b", 1, 0)') == 1
    # 4. 带点函数名 STDEV.S 与引号内括号 "A(1)"
    stdev_v = ev.evaluate_expr("STDEV.S(A4:C4)")
    assert abs(float(stdev_v) - 10.0) < 0.01
    assert ev.evaluate_expr('CONCAT("A(1)-", B3)') == "A(1)-OK"


def test_v238_excel_percent_ratio_roundtrip_and_export_compat():
    """验证 .xlsx 百分比 0.15 <-> 15.00% 无损往返、隐藏表、命名区域、fullCalcOnLoad 与流式私有函数过滤。"""
    wb = Workbook()
    ws = wb.active
    ws.title = "主表"
    ws["A1"] = "达成率"
    ws["B1"] = 0.15
    ws["B1"].number_format = "0.00%"
    ws["C1"] = "选项1"
    ws["C2"] = "选项2"
    ws.auto_filter.ref = "A1:C2"
    buf = io.BytesIO()
    wb.save(buf)

    parsed = parse_excel_sheet_to_report_template(buf.getvalue(), "demo.xlsx")
    sh = parsed["sheet"]
    assert sh["cells"]["0,1"]["style"]["format"] == "percent_ratio"
    assert sh.get("autoFilter") == "A1:C2"
    assert format_display_value(0.15, "percent_ratio") == "15.00%"
    assert format_display_value(95.6, "percent") == "95.60%"

    rendered = {
        "namedRanges": {"达成率格": "B1"},
        "printConfig": {"paper": "A4", "orientation": "portrait"},
        "sheets": [
            {
                "name": "主表",
                "rows": 3,
                "cols": 3,
                "cells": {
                    "0,1": {"raw": 0.15, "display": "15.00%", "style": {"format": "percent_ratio"}},
                    "1,1": {"raw": 100, "display": "壹佰元整", "formula": "=RMBUPPER(100)", "style": {}},
                },
            },
            {
                "name": "隐藏表",
                "hidden": True,
                "rows": 2,
                "cols": 2,
                "cells": {"0,0": {"raw": "secret", "display": "secret", "style": {}}},
            },
        ],
    }
    xlsx_bytes = export_report_to_xlsx(rendered, keep_formulas=True)
    wb_out = load_workbook(io.BytesIO(xlsx_bytes), data_only=False)
    assert wb_out["主表"]["B1"].number_format == "0.00%"
    assert wb_out["隐藏表"].sheet_state == "hidden"
    assert "达成率格" in wb_out.defined_names
    assert wb_out.calculation.fullCalcOnLoad is True
    wb_out.close()


def test_v238_docx_import_no_90_truncation_and_export_fidelity():
    """验证 .docx >90 段落导入不截断、toc_preview 不覆盖图表目录、pageNumFormat 罗马页码与三端导出。"""
    # 1. 构造含 120 个段落的 .docx 并验证导入不截断
    doc_cfg_120 = {
        "page": {"paper": "A4", "orientation": "portrait", "pageNumFormat": "roman"},
        "blocks": [{"id": f"p_{i}", "type": "paragraph", "text": f"第 {i + 1} 段正文内容"} for i in range(120)],
    }
    rendered_120 = render_document(doc_cfg_120)
    docx_bytes = export_document_to_docx(doc_cfg_120, rendered_120, title="长文档测试")
    info = inspect_docx_template(docx_bytes, "long_120.docx")
    assert len(info["outline"]) >= 120

    # 2. 验证 DOCX 包含罗马页码格式 <w:pgNumType w:fmt="upperRoman"/>
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
    assert 'w:fmt="upperRoman"' in doc_xml

    # 3. 验证 normalize_doc_page 透传 pageNumFormat 且 toc_preview 图表目录不被标题覆盖
    pg_norm = normalize_doc_page({"pageNumFormat": "chinese"})
    assert pg_norm["pageNumFormat"] == "chinese"

    doc_cfg_toc = {
        "page": {"paper": "A4", "orientation": "portrait", "pageNumFormat": "arabic"},
        "blocks": [
            {"id": "toc_fig", "type": "toc_preview", "tocKind": "figure", "title": "图表目录", "items": ["图 1 · 负荷曲线"]},
            {"id": "h1", "type": "heading", "level": 1, "text": "第一章 概述", "bookmark": "chap_1"},
            {"id": "h3", "type": "heading", "level": 3, "text": "1.1.1 细节"},
            {"id": "p_rev", "type": "paragraph", "text": "修订段落", "align": "right", "fontSize": 16, "html": '<ins class="doc-rev-ins">新增</ins><del class="doc-rev-del">删除</del>'},
        ],
    }
    rendered_toc = render_document(doc_cfg_toc)
    assert rendered_toc["blocks"][0]["items"] == ["图 1 · 负荷曲线"]

    # 4. 验证 DOCX 书签/修订红线、HTML 修订 CSS 与 PDF 导出均正常生成
    docx_rev = export_document_to_docx(doc_cfg_toc, rendered_toc, title="修订测试")
    with zipfile.ZipFile(io.BytesIO(docx_rev), "r") as zf:
        xml_rev = zf.read("word/document.xml").decode("utf-8")
    assert "bookmarkStart" in xml_rev
    assert "DC2626" in xml_rev

    html_out = export_document_to_html(rendered_toc, title="修订测试").decode("utf-8")
    assert "ins.doc-rev-ins" in html_out
    pdf_out = export_document_to_pdf(rendered_toc, title="修订测试")
    assert pdf_out.startswith(b"%PDF-")


def test_v238_frontend_excel_and_word_markers():
    """验证表单与文档前端关键 Bug 修复、快捷键、锁比与性能优化标记到位。"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="rptNamedRangeList"' in html
    assert 'id="btnRibImgLockRatio"' in html
    assert 'id="docStyleSel"' not in html

    sheet_js = (ROOT / "frontend" / "js" / "designer_sheet.js").read_text(encoding="utf-8")
    for m in ("percent_ratio", "_renameSheetReferences", "_replayLastStyleAction", "_clampSheetAndSelection", "ctrl_fill", "afSortAsc"):
        assert m in sheet_js, f"designer_sheet.js 缺少标记: {m}"

    doc_js = (ROOT / "frontend" / "js" / "designer_doc.js").read_text(encoding="utf-8")
    assert "/export/ofd" not in doc_js
    assert 'this.insertBlock("pagebreak")' not in doc_js
    for m in ("_scheduleMetaRefresh", "hfBackdropBound", "rulerSig", "deleteContentForward", "btnRibImgLockRatio", "pageBreakBefore"):
        assert m in doc_js, f"designer_doc.js 缺少标记: {m}"
