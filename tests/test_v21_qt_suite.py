"""v21.0 Qt 专业交互控件与工程交互机制（P0+P1+P2）端到端回归测试。"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import get_meta_conn
from backend.main import app, bootstrap_storage

ROOT = Path(__file__).resolve().parent.parent
bootstrap_storage()
client = TestClient(app)

NEW_QT_WIDGETS = [
    "ctrl_tree_table",
    "ctrl_split_button",
    "ctrl_status_bar",
    "ctrl_dial",
    "ctrl_range_slider",
    "ctrl_calendar",
    "ctrl_transfer",
    "ctrl_prop_table",
    "ctrl_toolbox",
    "ctrl_dock",
    "ctrl_wizard",
    "ctrl_mdi",
]


def test_v21_frontend_qt_pro_registrations() -> None:
    """校验 12 种新增 P0+P1+P2 控件在组件库、渲染器、运行时、设计器与三语词典中全部注册闭环。"""
    wlib = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    charts = (ROOT / "frontend" / "js" / "charts.js").read_text(encoding="utf-8")
    rt = (ROOT / "frontend" / "js" / "screen_runtime.js").read_text(encoding="utf-8")
    ds = (ROOT / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    i18n = (ROOT / "frontend" / "js" / "i18n.js").read_text(encoding="utf-8")

    for wt in NEW_QT_WIDGETS:
        assert f'type: "{wt}"' in wlib, f"widget_library.js 缺少 {wt}"
        assert f"{wt}:" in wlib, f"widget_library.js 缺少 {wt} 图标/配色"

    # 8 个非容器交互控件由 charts.js 渲染
    for wt in NEW_QT_WIDGETS[:8]:
        assert f'widget.type === "{wt}"' in charts, f"charts.js 缺少 {wt} 渲染实现"

    # 4 个容器由 screen_runtime.js 渲染
    for ct in NEW_QT_WIDGETS[8:]:
        assert f'w.type === "{ct}"' in rt, f"screen_runtime.js 缺少容器 {ct} 渲染实现"

    # 工程交互机制符号完整性
    for sym in ("applyUiState", "execAction", "setActionState", "switch_state", "filter_widget"):
        assert sym in rt, f"screen_runtime.js 缺少运行时机制 {sym}"
    for sym in ("wrap_in:", "break_layout", "morph_to:", "wireConnectMode", "tabOrderMode", "ixPaneSm", "ixPaneActions"):
        assert sym in ds, f"designer_screen.js 缺少设计器机制 {sym}"
    for key in ("bi.w.ctrlTreeTable", "bi.w.ctrlDial", "bi.w.ctrlDock", "bi.w.ctrlWizard", "bi.w.ctrlMdi"):
        assert i18n.count(f'"{key}"') >= 3, f"i18n.js 中 {key} 未完整覆盖三语"


def test_v21_scene_case_screens_seeded_and_data_healthy() -> None:
    """校验 4 套场景实战大屏全部落库、100% 覆盖全部 12 种新控件、零悬空数据集且数据接口返回 200 无报错。"""
    expected = {
        "bi_v21_pg_scada_workbench": "power_grid",
        "bi_v21_mg_wizard_console": "microgrid",
        "bi_v21_zc_mdi_monitor": "zero_carbon",
        "bi_v21_gen_qt_showcase": "general",
    }
    covered_types: set[str] = set()
    with get_meta_conn() as conn:
        ds_codes = {r["code"] for r in conn.execute("SELECT code FROM datasets").fetchall()}
        for code, scene_code in expected.items():
            row = conn.execute("SELECT id, name, scene_code, config_json FROM dashboards WHERE code = ? AND deleted_at = ''", (code,)).fetchone()
            assert row is not None, f"缺少场景实战大屏: {code}"
            assert row["scene_code"] == scene_code
            cfg = json.loads(row["config_json"])
            wids = {w["id"] for w in cfg.get("widgets", [])}
            for w in cfg.get("widgets", []):
                covered_types.add(w["type"])
                dsc = (w.get("dataConfig") or {}).get("datasetCode")
                if dsc:
                    assert dsc in ds_codes, f"{code} 存在悬空数据集引用: {dsc}"
            for ix in cfg.get("interactions", []):
                assert ix["sourceId"] in wids, f"{code} 存在悬空交互 sourceId: {ix}"
                if ix.get("targetId"):
                    assert ix["targetId"] in wids, f"{code} 存在悬空交互 targetId: {ix}"
            # 实测 /api/dashboards/{id}/data 全链路返回 200 且零数据集报错
            r = client.post(f"/api/dashboards/{row['id']}/data", json={"params": {}})
            assert r.status_code == 200
            assert r.json().get("errors") == {}, f"{code} 数据加载报错: {r.json().get('errors')}"

    missing = set(NEW_QT_WIDGETS) - covered_types
    assert not missing, f"4 套实战大屏尚未覆盖的新控件: {missing}"


def test_v21_manual_includes_qt_pro_suite() -> None:
    """校验 A4 软件说明书已收录 6.8 Qt 进阶专业控件章节且含合法配图。"""
    groups = json.loads((ROOT / "frontend" / "manual_data.json").read_text(encoding="utf-8"))
    screen_items = next(g["items"] for g in groups if g["id"] == "screen")
    sec = next((it for it in screen_items if it["id"] == "screen-qt-pro-suite"), None)
    assert sec is not None
    html = sec["html"]
    assert "<img " in html
    for kw in ("ctrl_tree_table", "ctrl_dial", "ctrl_dock", "ctrl_wizard", "ctrl_mdi", "bi_v21_pg_scada_workbench"):
        assert kw in html


NEW_VIZ_WIDGETS = [
    "ec_waterfall",
    "ec_calendar_heat",
    "ec_bullet",
    "gl_bar3d",
    "gl_surface3d",
    "gl_scatter3d",
    "gl_globe",
    "viz_uplot_scope",
    "viz_mermaid",
    "viz_cyto_topo",
    "viz_gantt",
    "viz_timeline",
]


def test_v21_open_source_viz_engines_and_screens() -> None:
    """校验 4 大开源离线 vendor 文件、12 款新可视化组件全链路注册、2 套实战大屏覆盖与 A4 说明书收录。"""
    for fn in ("echarts-gl.min.js", "uPlot.iife.min.js", "uPlot.min.css", "mermaid.min.js", "cytoscape.min.js"):
        vp = ROOT / "frontend" / "vendor" / fn
        assert vp.exists() and vp.stat().st_size > 1000, f"离线开源引擎文件缺失或异常: {fn}"

    wlib = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    viz = (ROOT / "frontend" / "js" / "viz_engines.js").read_text(encoding="utf-8")
    charts = (ROOT / "frontend" / "js" / "charts.js").read_text(encoding="utf-8")
    assert "renderVizEngineWidget" in charts
    for wt in NEW_VIZ_WIDGETS:
        assert f'type: "{wt}"' in wlib, f"widget_library.js 缺少 {wt}"
        assert f'case "{wt}":' in viz, f"viz_engines.js 缺少 {wt} 渲染分支"

    covered: set[str] = set()
    with get_meta_conn() as conn:
        for code, scene_code in (
            ("bi_v21_ce_3d_digital_twin", "city_energy"),
            ("bi_v21_gen_viz_pro_gallery", "general"),
        ):
            row = conn.execute("SELECT id, scene_code, config_json FROM dashboards WHERE code = ? AND deleted_at = ''", (code,)).fetchone()
            assert row is not None and row["scene_code"] == scene_code
            cfg = json.loads(row["config_json"])
            for w in cfg.get("widgets", []):
                covered.add(w["type"])
            r = client.post(f"/api/dashboards/{row['id']}/data", json={"params": {}})
            assert r.status_code == 200 and r.json().get("errors") == {}

    assert set(NEW_VIZ_WIDGETS).issubset(covered), f"实战大屏漏覆盖组件: {set(NEW_VIZ_WIDGETS) - covered}"

    groups = json.loads((ROOT / "frontend" / "manual_data.json").read_text(encoding="utf-8"))
    screen_items = next(g["items"] for g in groups if g["id"] == "screen")
    sec = next((it for it in screen_items if it["id"] == "screen-viz-pro-engines"), None)
    assert sec is not None and "<img " in sec["html"] and "gl_globe" in sec["html"]


def test_v21_wide_row_curve_writeback_and_month_days() -> None:
    """校验 v21.2 横表/宽行曲线示范表、月-日 point_count 4级边界、复合键多列合并写回、一键回滚与大屏/说明书。"""
    import sqlite3
    from backend.db import get_sample_db_path

    # 1. 校验 3 张横表数据集与大屏可正常查询
    with get_meta_conn() as conn:
        for ds_code in ("energy_plan_96_wide", "energy_hourly_24_wide", "energy_month_daily_31_wide"):
            ds_row = conn.execute("SELECT id FROM datasets WHERE code = ?", (ds_code,)).fetchone()
            assert ds_row is not None, f"缺少横表数据集: {ds_code}"
        dash = conn.execute(
            "SELECT id, scene_code FROM dashboards WHERE code = 'bi_v21_pg_wide_curve_96' AND deleted_at = ''"
        ).fetchone()
        assert dash is not None and dash["scene_code"] == "power_grid"

    r_dash = client.post(f"/api/dashboards/{dash['id']}/data", json={"params": {}})
    assert r_dash.status_code == 200
    assert r_dash.json().get("errors") == {}

    # 2. 校验月-日横表 4 种 point_count 边界（29 / 28 / 0 / NULL）
    bconn = sqlite3.connect(str(get_sample_db_path()))
    bconn.row_factory = sqlite3.Row
    try:
        mrows = {
            r["biz_month"]: dict(r)
            for r in bconn.execute("SELECT biz_month, point_count, d28, d29, d30, d31 FROM energy_month_daily_31").fetchall()
        }
        assert mrows["2024-02"]["point_count"] == 29 and mrows["2024-02"]["d29"] is not None and mrows["2024-02"]["d30"] is None
        assert mrows["2026-02"]["point_count"] == 28 and mrows["2026-02"]["d28"] is not None and mrows["2026-02"]["d29"] is None
        assert mrows["2026-04"]["point_count"] == 0 and mrows["2026-04"]["d30"] is not None and mrows["2026-04"]["d31"] is None
        assert mrows["2026-12"]["point_count"] is None and mrows["2026-12"]["d31"] is not None

        orig = dict(
            bconn.execute(
                "SELECT v1, v48, v96 FROM energy_day_plan_96 WHERE station_id=? AND curve_date=? AND curve_type=?",
                ("ST01", "2026-12-04", "调度计划"),
            ).fetchone()
        )
    finally:
        bconn.close()

    # 3. 校验复合定位键多点列单条合并写回 + 一键回滚
    wk = {"station_id": "ST01", "curve_date": "2026-12-04", "curve_type": "调度计划"}
    wb_res = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "energy_plan_96_wide",
            "table_override": "energy_day_plan_96",
            "pk_override": "station_id,curve_date,curve_type",
            "reason": "v21.2 横表复合键多点合并写回测试",
            "updates": [
                {"where_keys": wk, "field": "v1", "value": round(orig["v1"] + 11.5, 2)},
                {"where_keys": wk, "field": "v48", "value": round(orig["v48"] - 8.25, 2)},
                {"where_keys": wk, "field": "v96", "value": round(orig["v96"] + 5.0, 2)},
            ],
        },
    )
    assert wb_res.status_code == 200, wb_res.text
    wb_body = wb_res.json()
    assert wb_body.get("affected_rows") == 1
    batch_id = wb_body.get("batch_id")
    assert batch_id

    bconn = sqlite3.connect(str(get_sample_db_path()))
    bconn.row_factory = sqlite3.Row
    try:
        after = dict(
            bconn.execute(
                "SELECT v1, v48, v96 FROM energy_day_plan_96 WHERE station_id=? AND curve_date=? AND curve_type=?",
                ("ST01", "2026-12-04", "调度计划"),
            ).fetchone()
        )
        assert abs(after["v1"] - round(orig["v1"] + 11.5, 2)) < 1e-6
        assert abs(after["v48"] - round(orig["v48"] - 8.25, 2)) < 1e-6
        assert abs(after["v96"] - round(orig["v96"] + 5.0, 2)) < 1e-6
    finally:
        bconn.close()

    rb_res = client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})
    assert rb_res.status_code == 200, rb_res.text

    bconn = sqlite3.connect(str(get_sample_db_path()))
    bconn.row_factory = sqlite3.Row
    try:
        restored = dict(
            bconn.execute(
                "SELECT v1, v48, v96 FROM energy_day_plan_96 WHERE station_id=? AND curve_date=? AND curve_type=?",
                ("ST01", "2026-12-04", "调度计划"),
            ).fetchone()
        )
        assert abs(restored["v1"] - orig["v1"]) < 1e-6
        assert abs(restored["v48"] - orig["v48"]) < 1e-6
        assert abs(restored["v96"] - orig["v96"]) < 1e-6
    finally:
        bconn.close()

    # 4. 校验 A4 说明书已收录 6.10 横表曲线章节
    groups = json.loads((ROOT / "frontend" / "manual_data.json").read_text(encoding="utf-8"))
    screen_items = next(g["items"] for g in groups if g["id"] == "screen")
    sec = next((it for it in screen_items if it["id"] == "screen-wide-row-curve"), None)
    assert sec is not None and "<img " in sec["html"] and "point_count" in sec["html"]


OFFICE9_WIDGETS = [
    "ec_histogram_pareto",
    "ec_stacked_bar",
    "ec_hbar",
    "ec_area_stack",
    "ec_nested_pie",
    "ec_radial_bar",
    "ec_dumbbell",
    "ec_mindmap",
    "ec_race_bar",
]


def test_v21_xy_curve_band_and_office9_charts() -> None:
    """校验 xy_curve、双形态包络带示范表与写回回滚、9 款 Excel/WPS 补缺图表与 2 套实战大屏。"""
    import sqlite3
    from backend.db import get_sample_db_path

    wlib = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    viz = (ROOT / "frontend" / "js" / "viz_engines.js").read_text(encoding="utf-8")
    for wt in ["xy_curve", *OFFICE9_WIDGETS]:
        assert f'type: "{wt}"' in wlib, f"widget_library.js 缺少 {wt}"
        assert f'case "{wt}":' in viz, f"viz_engines.js 缺少 {wt} 渲染分支"

    # 1. 校验 3 张新曲线示范表数据集与 2 套实战大屏
    covered: set[str] = set()
    with get_meta_conn() as conn:
        for ds_code in ("diesel_fuel_xy_wide", "energy_band_single_wide", "energy_band_multi_wide"):
            assert conn.execute("SELECT id FROM datasets WHERE code = ?", (ds_code,)).fetchone() is not None
        for code, scene_code in (
            ("bi_v21_mg_xy_band_studio", "microgrid"),
            ("bi_v21_gen_office_charts_wall", "general"),
        ):
            row = conn.execute("SELECT id, scene_code, config_json FROM dashboards WHERE code = ? AND deleted_at = ''", (code,)).fetchone()
            assert row is not None and row["scene_code"] == scene_code
            for w in json.loads(row["config_json"]).get("widgets", []):
                covered.add(w["type"])
            r = client.post(f"/api/dashboards/{row['id']}/data", json={"params": {}})
            assert r.status_code == 200 and r.json().get("errors") == {}

    assert {"xy_curve", *OFFICE9_WIDGETS}.issubset(covered)

    # 2. 校验单行三元组包络带(l1,p1,u1)复合键写回 + 一键回滚
    bconn = sqlite3.connect(str(get_sample_db_path()))
    bconn.row_factory = sqlite3.Row
    try:
        orig_s = dict(
            bconn.execute(
                "SELECT p1, u1 FROM energy_band_single_row_24 WHERE unit_id=? AND biz_date=?",
                ("PV-BAY-01", "2026-12-04"),
            ).fetchone()
        )
        orig_m = dict(
            bconn.execute(
                "SELECT v1 FROM energy_band_multi_row_24 WHERE station_id=? AND biz_date=? AND curve_type=?",
                ("ST01", "2026-12-04", "实际值"),
            ).fetchone()
        )
    finally:
        bconn.close()

    wk_s = {"unit_id": "PV-BAY-01", "biz_date": "2026-12-04"}
    r1 = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "energy_band_single_wide",
            "table_override": "energy_band_single_row_24",
            "pk_override": "unit_id,biz_date",
            "reason": "单行三元组包络带写回测试",
            "updates": [
                {"where_keys": wk_s, "field": "p1", "value": round(orig_s["p1"] + 3.5, 2)},
                {"where_keys": wk_s, "field": "u1", "value": round(orig_s["u1"] + 4.0, 2)},
            ],
        },
    )
    assert r1.status_code == 200 and r1.json().get("affected_rows") == 1
    assert client.post("/api/actions/writeback-rollback", json={"batch_id": r1.json()["batch_id"]}).status_code == 200

    # 3. 校验多行同对象配对包络带(curve_type='实际值')复合键写回 + 一键回滚
    wk_m = {"station_id": "ST01", "biz_date": "2026-12-04", "curve_type": "实际值"}
    r2 = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "energy_band_multi_wide",
            "table_override": "energy_band_multi_row_24",
            "pk_override": "station_id,biz_date,curve_type",
            "reason": "多行配对包络带写回测试",
            "updates": [{"where_keys": wk_m, "field": "v1", "value": round(orig_m["v1"] + 6.0, 2)}],
        },
    )
    assert r2.status_code == 200 and r2.json().get("affected_rows") == 1
    assert client.post("/api/actions/writeback-rollback", json={"batch_id": r2.json()["batch_id"]}).status_code == 200


