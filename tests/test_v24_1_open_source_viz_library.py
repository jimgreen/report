"""v24.1 开源高评价可视化组件库代际升级自动化回归测试。"""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app
from backend.services.document_export import render_chart_png, render_chart_svg
from backend.services.mcp_server import _WIDGET_CATALOG_GROUPS
from backend.services.web_site_service import _detect_extra_vendors

ROOT = Path(__file__).resolve().parent.parent

NEW_V24_WIDGETS = [
    "viz_tv_chart",
    "ec_regression",
    "ec_chord",
    "ec_violin",
    "ec_matrix_corr",
    "scada_flow",
    "pivot_spark",
    "viz_hls_video",
]


def test_v24_1_vendor_offline_bundles_exist_and_valid() -> None:
    """校验 5 个新增 MIT/Apache-2.0 开源库离线包均存在、非空且为合法 JS。"""
    vdir = ROOT / "frontend" / "vendor"
    expected = [
        ("lightweight-charts.standalone.production.js", 50_000),
        ("ecStat.min.js", 5_000),
        ("dagre.min.js", 50_000),
        ("cytoscape-dagre.js", 2_000),
        ("hls.min.js", 100_000),
    ]
    for fname, min_bytes in expected:
        fp = vdir / fname
        assert fp.exists(), f"missing vendor file: {fname}"
        data = fp.read_bytes()
        assert len(data) >= min_bytes, f"{fname} too small: {len(data)}"
        head = data[:80].decode("utf-8", errors="ignore").strip().lower()
        assert not head.startswith("<!doctype") and not head.startswith("<html")


def test_v24_1_widget_library_i18n_and_mcp_catalog() -> None:
    """校验 126 种组件注册、三语 i18n 词条全覆盖、MCP 目录收录与独立站 vendor 检测。"""
    wlib = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    all_types = list(dict.fromkeys(re.findall(r'\{\s*type:\s*"([^"]+)"', wlib)))
    assert len(all_types) >= 126
    for wt in NEW_V24_WIDGETS:
        assert wt in all_types, f"{wt} not registered in widget_library.js"

    i18n_txt = (ROOT / "frontend" / "js" / "i18n.js").read_text(encoding="utf-8")
    for key in (
        "bi.w.vizTvChart", "bi.w.ecRegression", "bi.w.ecChord", "bi.w.ecViolin",
        "bi.w.ecMatrixCorr", "bi.w.scadaFlow", "bi.w.pivotSpark", "bi.w.vizHlsVideo",
    ):
        assert i18n_txt.count(f'"{key}"') >= 3, f"i18n missing 3 locales for {key}"

    mcp_types = {it["type"] for g in _WIDGET_CATALOG_GROUPS for it in g.get("items", [])}
    for wt in NEW_V24_WIDGETS:
        assert wt in mcp_types, f"{wt} missing in MCP _WIDGET_CATALOG_GROUPS"

    vendors = _detect_extra_vendors({"viz_tv_chart", "ec_regression", "viz_cyto_topo", "viz_hls_video"})
    assert "vendor/lightweight-charts.standalone.production.js" in vendors
    assert "vendor/ecStat.min.js" in vendors
    assert "vendor/dagre.min.js" in vendors
    assert "vendor/cytoscape-dagre.js" in vendors
    assert "vendor/hls.min.js" in vendors


def test_v24_1_offline_png_and_svg_export_for_new_widgets() -> None:
    """校验 8 款新组件离线 PNG 与 SVG 导出均返回合法图形数据。"""
    sample_rows = [
        {"name": "华东", "val": 120, "val2": 95},
        {"name": "华南", "val": 148, "val2": 112},
        {"name": "华北", "val": 96, "val2": 84},
        {"name": "西南", "val": 132, "val2": 105},
    ]
    for wt in NEW_V24_WIDGETS:
        chart = {"type": wt, "title": f"测试 {wt}", "xField": "name", "yField": "val", "yField2": "val2", "rows": sample_rows}
        png = render_chart_png(chart, width=420, height=220)
        assert png[:8] == b"\x89PNG\r\n\x1a\n" and len(png) > 400
        svg = render_chart_svg(chart, width=420, height=220)
        assert "<svg" in svg and "</svg>" in svg


def test_v24_1_four_showcase_dashboards_data_ready() -> None:
    """校验 4 套 v24.1 开源王牌组件旗舰示范大屏全部落库且 /data 并发取数返回 200。"""
    codes = {
        "bi_v24_scada_digital_twin",
        "bi_v24_quant_stat_lab",
        "bi_v24_smart_factory_ops",
        "bi_v24_station_full_radar",
    }
    with TestClient(app) as client:
        dashes = client.get("/api/dashboards").json()
        by_code = {d["code"]: d for d in dashes}
        for c in codes:
            assert c in by_code, f"missing v24.1 showcase dashboard: {c}"
            r = client.post(f"/api/dashboards/{by_code[c]['id']}/data", json={"params": {}})
            assert r.status_code == 200
            body = r.json()
            assert body.get("datasets"), f"empty datasets for {c}"
