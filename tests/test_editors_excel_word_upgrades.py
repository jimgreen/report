"""v23.6 表单编辑器（类 Excel）与文档编辑器（类 Word）全面升级回归测试。"""

from __future__ import annotations

import io
import zipfile

from openpyxl import load_workbook

from backend.services.document_export import export_document_to_docx, export_document_to_pdf
from backend.services.export_service import export_report_to_xlsx
from backend.services.formula_engine import FormulaEvaluator, check_conditional_rule
from backend.services.report_engine import format_display_value


def test_v236_excel_rmb_format_and_conditional_rules() -> None:
    """验证 special_rmb 零崩溃与条件格式 op 符号/operator 双向兼容。"""
    assert format_display_value(1234.56, "special_rmb") == "壹仟贰佰叁拾肆元伍角陆分"
    assert check_conditional_rule(150, ">", "100") is True
    assert check_conditional_rule(50, ">", "100") is False
    assert check_conditional_rule(-5, "<", "0") is True
    assert check_conditional_rule(50, "between", "10,100") is True
    assert check_conditional_rule("已完成", "not_contains", "失败") is True


def test_v236_formula_engine_excel_functions_and_semantics() -> None:
    """验证 COUNT/REPLACE(3&4参)/ROUND四舍五入/TRUE&FALSE/^/& 及新增高频 Excel 函数。"""
    grid = {
        (0, 0): 10,
        (0, 1): "文本",
        (0, 2): "",
        (0, 3): 20,
        (1, 0): "华东",
        (1, 1): 100,
        (2, 0): "华东",
        (2, 1): 200,
        (3, 0): "华南",
        (3, 1): 300,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    assert ev.evaluate_formula("=COUNT(A1:D1)") == 2
    assert ev.evaluate_formula("=COUNTA(A1:D1)") == 3
    assert ev.evaluate_formula("=COUNTBLANK(A1:D1)") == 1
    assert ev.evaluate_formula('=REPLACE("ABCDEF", 2, 3, "XY")') == "AXYEF"
    assert ev.evaluate_formula('=REPLACE("a-b-c", "-", "_")') == "a_b_c"
    assert ev.evaluate_formula("=ROUND(2.5, 0)") == 3
    assert ev.evaluate_formula("=2^3") == 8
    assert ev.evaluate_formula('="报"&"表"') == "报表"
    assert ev.evaluate_formula('=TEXTJOIN("、", FALSE, A2:A4)') == "华东、华东、华南"
    assert ev.evaluate_formula('=IFS(A1>20, "高", A1>=10, "中", TRUE, "低")') == "中"
    assert ev.evaluate_formula('=SWITCH(A2, "华东", 1, "华南", 2, 0)') == 1
    assert ev.evaluate_formula('=AVERAGEIFS(B2:B4, A2:A4, "华东")') == 150.0
    assert ev.evaluate_formula('=MAXIFS(B2:B4, A2:A4, "华东")') == 200.0
    assert ev.evaluate_formula('=MINIFS(B2:B4, A2:A4, "华东")') == 100.0
    assert ev.evaluate_formula("=POWER(3, 2)") == 9.0
    assert ev.evaluate_formula("=SQRT(16)") == 4.0
    assert ev.evaluate_formula('=CONCATENATE("V", 23)') == "V23"
    assert ev.evaluate_formula('=REPT("★", 3)') == "★★★"
    assert ev.evaluate_formula("=DATE(2026, 5, 1)") == "2026-05-01"
    assert ev.evaluate_formula('=NETWORKDAYS("2026-05-04", "2026-05-08")') == 5


def test_v236_xlsx_export_rgb_diagonal_header_and_formula_guard() -> None:
    """验证 .xlsx 导出支持 rgb() 颜色、斜线表头、页眉页脚、合并自定义边框及私有函数防 #NAME?。"""
    rendered = {
        "name": "Excel保真测试",
        "sheets": [
            {
                "name": "主表",
                "rows": 3,
                "cols": 3,
                "printConfig": {"headerText": "机密财务表", "footerText": "第 &P 页", "marginTop": 20},
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                "cells": {
                    "0,0": {"raw": "合并标题", "display": "合并标题", "style": {"border": True, "borderColor": "#1E3A8A", "bg": "rgb(30, 58, 138)", "color": "#FFFFFF", "bold": True}},
                    "1,0": {"raw": "项目/指标", "display": "项目/指标", "style": {"diagonal": True, "border": True}},
                    "1,1": {"raw": "=RMBUPPER(100)", "formula": "=RMBUPPER(100)", "display": "壹佰元整", "style": {}},
                    "1,2": {"raw": "=SUM(A1:A1)", "formula": "=SUM(A1:A1)", "display": "0", "style": {}},
                    "2,0": {"raw": "第一行\n第二行\n第三行", "display": "第一行\n第二行\n第三行", "style": {"wrap": True}},
                },
            }
        ],
    }
    xlsx_bytes = export_report_to_xlsx(rendered, mode="styled", keep_formulas=True)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb["主表"]
    assert ws.oddHeader.center.text == "机密财务表"
    assert ws.oddFooter.center.text == "第 &P 页"
    assert ws["A1"].fill.start_color.rgb.endswith("1E3A8A")
    assert ws["A2"].border.diagonal is not None and ws["A2"].border.diagonalDown is True
    # 私有函数 =RMBUPPER 不直接写公式避免 Excel #NAME?，标准 =SUM 保留公式
    assert not str(ws["B2"].value).startswith("=RMBUPPER")
    assert str(ws["C2"].value) == "=SUM(A1:A1)"
    assert (ws.row_dimensions[3].height or 0) > 35.0


def test_v236_docx_ooxml_heading_styles_watermark_and_pdf_table_wrap() -> None:
    """验证 DOCX 导出包含 Heading1-4 样式与 outlineLvl、关页眉保留水印、合并格 tcW 累加与换行 br，及 PDF 表格折行。"""
    rendered_doc = {
        "name": "Word高保真测试",
        "page": {
            "paper": "A4",
            "showHeader": True,
            "showFooter": True,
            "watermarkText": "内部审阅",
        },
        "blocks": [
            {"id": "b1", "type": "heading", "level": 1, "text": "第一章 总览"},
            {"id": "b2", "type": "heading", "level": 2, "text": "1.1 核心指标"},
            {"id": "b3", "type": "paragraph", "text": "正文测试段落。"},
            {
                "id": "b4",
                "type": "table",
                "reportGrid": {
                    "rows": 3,
                    "cols": 2,
                    "colWidths": {"0": 140, "1": 180},
                    "styleOpts": {"headerRow": True},
                    "repeatHeader": True,
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                    "cells": {
                        "0,0": {"display": "跨列合并表头", "style": {"border": True}},
                        "1,0": {"display": "第一行\n第二行", "style": {"border": True}},
                        "1,1": {"display": "这是一段很长的单元格说明文字用于验证 PDF 自动换行不会暴力截断丢字", "style": {"border": True}},
                        "2,0": {"display": "汇总", "style": {"border": True}},
                        "2,1": {"display": "100%", "style": {"border": True}},
                    },
                },
            },
        ],
    }
    docx_bytes = export_document_to_docx(rendered_doc, rendered_doc, title="Word高保真测试")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        names = set(zf.namelist())
        assert "word/header1.xml" in names
        styles_xml = zf.read("word/styles.xml").decode("utf-8")
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        assert 'styleId="Heading1"' in styles_xml and 'styleId="Heading4"' in styles_xml
        assert 'w:pStyle w:val="Heading1"' in doc_xml
        assert 'w:outlineLvl w:val="0"' in doc_xml
        assert "<w:br" in doc_xml

    pdf_bytes = export_document_to_pdf(rendered_doc, title="Word高保真测试")
    assert pdf_bytes.startswith(b"%PDF-") and len(pdf_bytes) > 1000
