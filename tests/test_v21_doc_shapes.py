"""v21.3 全平台三端共享 8 大类 151 种 Word/WPS 预设矢量形状与三格式真矢量导出测试。"""

from __future__ import annotations

import io
import json
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from backend.services.doc_shapes_catalog import (
    DOC_SHAPES_BY_ID,
    DOC_SHAPES_FLAT,
    DOC_SHAPES_GROUPS,
    get_shape_ooxml_prst,
    get_shape_pdf_paths,
    render_shape_svg_py,
)
from backend.services.document_export import (
    export_document_to_docx,
    export_document_to_html,
    export_document_to_pdf,
)

ROOT = Path(__file__).resolve().parent.parent


def test_v21_doc_shapes_catalog_and_tri_editor_sync() -> None:
    """校验 8 大类 >= 148 种形状唯一性、前后端 ID 100% 同步及大屏/表单/文档三端共享接入。"""
    assert len(DOC_SHAPES_GROUPS) == 8
    assert len(DOC_SHAPES_FLAT) >= 148
    ids = [it["id"] for it in DOC_SHAPES_FLAT]
    assert len(ids) == len(set(ids)), "存在重复形状 ID"

    for it in DOC_SHAPES_FLAT:
        assert it["prst"], f"{it['id']} 缺少 OOXML prst"
        assert it["paths"], f"{it['id']} 缺少矢量路径"
        svg = render_shape_svg_py({"shapeType": it["id"], "text": "测试"})
        assert "<svg " in svg and "<path " in svg
        assert len(get_shape_pdf_paths(it["id"])) >= 1

    # 校验前端 doc_shapes.js 与后端 doc_shapes_catalog.py ID 100% 对齐
    js_txt = (ROOT / "frontend" / "js" / "doc_shapes.js").read_text(encoding="utf-8")
    m = re.search(r"export const DOC_SHAPE_GROUPS = (\[.*?\]);", js_txt, re.S)
    assert m is not None
    js_groups = json.loads(m.group(1))
    js_ids = [it["id"] for g in js_groups for it in g["items"]]
    assert js_ids == ids, "前后端形状目录 ID 列表不一致"

    # 校验三端共享入口（大屏 / 表单 / 文档）
    wlib = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    d_scr = (ROOT / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    d_sht = (ROOT / "frontend" / "js" / "designer_sheet.js").read_text(encoding="utf-8")
    d_doc = (ROOT / "frontend" / "js" / "designer_doc.js").read_text(encoding="utf-8")
    assert 'data-uwidget="shape:${it.id}"' in wlib
    assert 'rawType.startsWith("shape:")' in d_scr
    assert 'rawType.startsWith("shape:")' in d_sht
    assert 'String(wtype || "").startsWith("shape:")' in d_doc


def test_v21_doc_shapes_tri_format_vector_export() -> None:
    """校验 DOCX 原生 wps:wsp + a:prstGeom、HTML 1:1 SVG 与 PDF 真矢量路径导出。"""
    sample_types = ["rect", "round_rect", "snip1_rect", "star5", "star16", "flow_document", "callout_bubble", "arrow_right", "math_plus", "line_arrow"]
    rendered = {
        "title": "151种矢量形状三格式导出验证",
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {
                "id": f"b_{i}",
                "type": "shape",
                "shapeType": stp,
                "w": 180,
                "height": 84,
                "bg": "#EFF6FF",
                "borderColor": "#2563EB",
                "borderWidth": 2,
                "borderStyle": "solid",
                "color": "#1E3A8A",
                "text": DOC_SHAPES_BY_ID[stp]["name"],
                "rotate": 15 if stp == "star5" else 0,
            }
            for i, stp in enumerate(sample_types)
        ],
    }

    doc_rec = {"id": 999, "name": "151种矢量形状三格式导出验证", "code": "doc_shapes_151_test"}

    # 1. DOCX 原生 OOXML DrawingML wps:wsp + a:prstGeom
    docx_bytes = export_document_to_docx(doc_rec, rendered)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
    ET.fromstring(doc_xml)  # 必须良构
    assert "wordprocessingShape" in doc_xml
    for stp in sample_types:
        prst = get_shape_ooxml_prst(stp)
        assert f'prst="{prst}"' in doc_xml, f"DOCX 缺少原生形状 prst={prst}"

    # 2. HTML 导出含全部矢量 SVG
    html_out = export_document_to_html(rendered, title=doc_rec["name"]).decode("utf-8")
    assert html_out.count("<svg ") >= len(sample_types)

    # 3. PDF 导出生成合法 %PDF- 矢量字节流
    pdf_bytes = export_document_to_pdf(rendered, title=doc_rec["name"])
    assert pdf_bytes.startswith(b"%PDF-") and len(pdf_bytes) > 1500

    # 4. 校验 A4 说明书已收录三端共享矢量形状节
    groups = json.loads((ROOT / "frontend" / "manual_data.json").read_text(encoding="utf-8"))
    all_secs = [it for g in groups for it in g["items"]]
    sec = next((it for it in all_secs if it["id"] == "doc-shared-vector-shapes"), None)
    assert sec is not None and "<img " in sec["html"] and "151" in sec["html"]
