"""v22.7 全平台 111 种注册组件 >= 4 次应用覆盖硬门禁与独立示范库验收单测。"""

from __future__ import annotations

import re
import sqlite3
from collections import Counter
from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import get_v22_showcase_db_path
from backend.main import app

ROOT = Path(__file__).resolve().parent.parent


def test_v227_showcase_db_and_datasets_valid() -> None:
    """校验第 7 套示范库 v22_showcase.db 6 张表非空，且全部 19 个语义数据集可查询返回真实数据。"""
    with TestClient(app) as client:
        db_path = get_v22_showcase_db_path()
        assert db_path.exists(), f"missing showcase db: {db_path}"

        conn = sqlite3.connect(str(db_path))
        try:
            for tbl in (
                "v22_equipment_xy_curves",
                "v22_fin_ops_metrics",
                "v22_calendar_activity",
                "v22_project_milestones",
                "v22_highfreq_waveforms",
                "v22_3d_spatial_nodes",
            ):
                cnt = conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
                assert cnt >= 9, f"showcase table {tbl} has too few rows: {cnt}"
        finally:
            conn.close()

        ds_all = {d["code"]: d for d in client.get("/api/datasets").json()}
        expected_ds = (
            "v22_xy_wind_power",
            "v22_xy_chiller_cop",
            "v22_xy_pump_head",
            "v22_ops_transport",
            "v22_ops_telecom",
            "v22_ops_hospital",
            "v22_cal_transport",
            "v22_cal_telecom",
            "v22_cal_hospital",
            "v22_gantt_telecom",
            "v22_gantt_transport",
            "v22_gantt_bim",
            "v22_wave_telecom",
            "v22_wave_transport",
            "v22_wave_bim",
            "v22_nodes_telecom",
            "v22_nodes_transport",
            "v22_nodes_bim",
            "v22_nodes_hospital",
        )
        for code in expected_ds:
            assert code in ds_all, f"missing dataset {code}"
            r_prev = client.post(f"/api/datasets/code/{code}/query", json={"params": {}})
            assert r_prev.status_code == 200, f"preview failed for {code}: {r_prev.text}"
            rows = r_prev.json().get("rows") or []
            assert len(rows) >= 3, f"dataset {code} returned too few rows: {len(rows)}"


def test_v227_all_111_widgets_covered_at_least_4_times() -> None:
    """硬门禁：全平台 widget_library.js 注册的全部 111 种组件在应用案例中均至少使用 4 次。"""
    wlib_text = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    all_types: list[str] = []
    for t in re.findall(r'\{\s*type:\s*"([^"]+)"', wlib_text):
        if t not in all_types:
            all_types.append(t)
    assert len(all_types) >= 111

    with TestClient(app) as client:
        usage = Counter()

        def walk_widgets(ws: list[dict] | None) -> None:
            for w in ws or []:
                if not isinstance(w, dict):
                    continue
                tp = str(w.get("type") or "")
                if tp.startswith("shape:"):
                    tp = "shape"
                if tp:
                    usage[tp] += 1
                if isinstance(w.get("children"), list):
                    walk_widgets(w["children"])

        dashes = client.get("/api/dashboards").json()
        for d in dashes:
            full = client.get(f"/api/dashboards/{d['id']}").json()
            cfg = full.get("config") or {}
            walk_widgets(cfg.get("widgets") or [])
            for pg in cfg.get("pages") or []:
                walk_widgets((pg or {}).get("widgets") or [])

        for r in client.get("/api/reports").json():
            full = client.get(f"/api/reports/{r['id']}").json()
            cfg = full.get("config") or {}
            for ch in cfg.get("charts") or []:
                tp = str((ch or {}).get("type") or (ch or {}).get("chartType") or "")
                if tp:
                    usage[tp] += 1

        for dc in client.get("/api/documents").json():
            full = client.get(f"/api/documents/{dc['id']}").json()
            cfg = full.get("config") or {}
            for blk in cfg.get("blocks") or []:
                btype = str((blk or {}).get("type") or "")
                if btype == "chart":
                    tp = str((blk or {}).get("chartType") or "")
                    if tp:
                        usage[tp] += 1
                elif btype == "shape":
                    usage["shape"] += 1

        under_4 = {t: usage[t] for t in all_types if usage[t] < 4}
        assert not under_4, f"widgets with usage < 4: {under_4}"


def test_v227_nine_showcase_dashboards_render_data() -> None:
    """校验 9 套新增跨行业实战大屏全部落库且 /data 并发取数返回 200 与非空数据。"""
    expected_codes = (
        "bi_v22_tr_office_analytics",
        "bi_v22_tc_office_analytics",
        "bi_v22_hs_office_analytics",
        "bi_v22_tc_3d_topo_gantt",
        "bi_v22_tr_3d_topo_gantt",
        "bi_v22_bm_3d_xy_gantt",
        "bi_v22_mg_wind_xy_wizard",
        "bi_v22_ce_pump_xy_wizard",
        "bi_v22_hs_qt_ops_workbench",
    )
    with TestClient(app) as client:
        by_code = {d["code"]: d for d in client.get("/api/dashboards").json()}
        for code in expected_codes:
            assert code in by_code, f"missing showcase dashboard: {code}"
            did = by_code[code]["id"]
            r_data = client.post(f"/api/dashboards/{did}/data", json={"params": {}})
            assert r_data.status_code == 200, f"data load failed for {code}: {r_data.text}"
            payload = r_data.json()
            ds_map = payload.get("datasets") or {}
            assert len(ds_map) >= 1, f"{code} returned empty datasets"
            for ds_code, ds_res in ds_map.items():
                rows = (ds_res or {}).get("rows") or []
                assert len(rows) >= 3, f"{code} dataset {ds_code} returned too few rows"
