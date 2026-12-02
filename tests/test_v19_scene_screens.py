"""v19.0 全部 14 个应用案例 × 4 套差异化大屏（共 56 套）与独立时空数据源自动化全量验证。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app


EXPECTED_SCENES = [
    "general",
    "power_grid",
    "microgrid",
    "city_energy",
    "zero_carbon",
    "antarctic_cluster",
    "antarctic_qinling",
    "traffic",
    "telecom",
    "sports",
    "entertainment",
    "hospital",
    "construction",
    "education",
]

EXPECTED_GEO_DATASETS = [
    "st_geo_general_hubs",
    "st_geo_energy_grid",
    "st_geo_antarctic",
    "st_geo_traffic",
    "st_geo_telecom",
    "st_geo_sports_ent",
    "st_geo_hosp_const",
    "st_geo_edu",
]

EXPECTED_TS_DATASETS = [
    "st_ts_general",
    "st_ts_energy_ops",
    "st_ts_antarctic",
    "st_ts_traffic",
    "st_ts_telecom",
    "st_ts_sports_ent",
    "st_ts_hosp_const",
    "st_ts_edu",
]


def test_v19_spatiotemporal_datasource_and_16_datasets():
    """校验独立时空 SQLite 数据源与 16 个行业空间/多粒度时序数据集均正常可查询且非空。"""
    with TestClient(app) as client:
        dss = client.get("/api/datasources").json()
        assert any(d["name"] == "全行业时空与GIS示范库 (SQLite)" for d in dss)

        for code in EXPECTED_GEO_DATASETS:
            res = client.post(f"/api/datasets/code/{code}/query", json={})
            assert res.status_code == 200, f"{code} query failed: {res.text}"
            rows = res.json()["rows"]
            assert len(rows) >= 10, f"{code} rows < 10"
            assert {"lon", "lat", "path_json", "polygon_json", "height_m"}.issubset(rows[0].keys())

        for code in EXPECTED_TS_DATASETS:
            res = client.post(f"/api/datasets/code/{code}/query", json={})
            assert res.status_code == 200, f"{code} query failed: {res.text}"
            rows = res.json()["rows"]
            assert len(rows) == 90, f"{code} expected 90 multi-granularity rows, got {len(rows)}"
            grans = {r["granularity"] for r in rows}
            assert grans == {"hour", "day", "month", "year"}


def test_v19_all_14_scenes_56_screens_data_render_and_writeback():
    """逐一校验全部 14 场景 × 4 套 = 56 套差异化大屏数据接口 200 且零空图，并校验行业时序表原路径回写与回滚。"""
    with TestClient(app) as client:
        dashes = client.get("/api/dashboards").json()
        v19_dashes = [d for d in dashes if str(d.get("code") or "").startswith("bi_v19_")]
        assert len(v19_dashes) == 56, f"expected 56 bi_v19_* dashboards, got {len(v19_dashes)}"

        by_scene: dict[str, list[dict]] = {}
        for d in v19_dashes:
            by_scene.setdefault(d["scene_code"], []).append(d)

        for sc in EXPECTED_SCENES:
            assert len(by_scene.get(sc, [])) == 4, f"scene {sc} expected 4 v19 screens, got {len(by_scene.get(sc, []))}"

        # 逐一请求 56 套大屏的 /data 接口，确保每个配置了 datasetCode 的组件均查出非空数据行
        for d in v19_dashes:
            detail = client.get(f"/api/dashboards/{d['id']}").json()
            widgets = detail.get("config", {}).get("widgets", [])
            data_res = client.post(f"/api/dashboards/{d['id']}/data", json={})
            assert data_res.status_code == 200, f"{d['code']} /data failed: {data_res.text}"
            ds_map = data_res.json().get("datasets", {})
            for w in widgets:
                dc_code = (w.get("dataConfig") or {}).get("datasetCode")
                if dc_code:
                    assert dc_code in ds_map, f"{d['code']} widget {w['id']} missing dataset {dc_code}"
                    rows = ds_map[dc_code].get("rows", [])
                    assert len(rows) > 0, f"{d['code']} widget {w['id']} dataset {dc_code} returned 0 rows"

        # 抽检 2 个行业专属多粒度时序表的原路径回写与一键回滚
        for ds_code, tbl_name, field in [
            ("st_ts_traffic", "st_ts_traffic", "total_w"),
            ("st_ts_antarctic", "st_ts_antarctic", "load_kw"),
        ]:
            ts_rows = client.post(f"/api/datasets/code/{ds_code}/query", json={}).json()["rows"]
            r0 = ts_rows[0]
            orig_v = float(r0[field])
            wb = client.post(
                "/api/actions/dataset-writeback",
                json={
                    "dataset_code": ds_code,
                    "table_override": tbl_name,
                    "pk_override": "id",
                    "reason": "pytest行业时序曲线拖拽回写测试",
                    "updates": [
                        {
                            "field": field,
                            "value": round(orig_v + 5.5, 1),
                            "pk_field": "id",
                            "pk_value": r0["id"],
                            "old_value": orig_v,
                        }
                    ],
                },
            )
            assert wb.status_code == 200, wb.text
            rb = client.post("/api/actions/writeback-rollback", json={"batch_id": wb.json()["batch_id"]})
            assert rb.status_code == 200, rb.text


def test_v19_manual_updated_html_and_pdf():
    """校验 v19.1 更新后的使用说明书（在线 /help、JSON 真源、6 张新实景 JPEG、离线单文件 HTML 与矢量 PDF）。"""
    with TestClient(app) as client:
        mj = client.get("/static/manual_data.json")
        assert mj.status_code == 200
        groups = mj.json()
        all_ids = {it["id"] for g in groups for it in g.get("items", [])}
        assert {"screen-gis-2d3d", "screen-ts-curve", "screen-qt-signal-slot", "v19-spatiotemporal-screens"} <= all_ids

        for img_name in (
            "v19_palette_collapse.jpg",
            "v19_gis_panorama.jpg",
            "v19_ts_curve_diff.jpg",
            "v19_traffic_l7.jpg",
            "v19_powergrid_qt.jpg",
            "v19_ops_pmtiles.jpg",
        ):
            r = client.get(f"/static/manual_assets/{img_name}")
            assert r.status_code == 200 and r.content.startswith(b"\xff\xd8"), f"bad manual image: {img_name}"

        dl_html = client.get("/api/help/download?format=html")
        assert dl_html.status_code == 200
        htxt = dl_html.text
        assert "/static/manual_assets/" not in htxt
        for kw in ("Deck.gl", "AntV L7", "ts_curve", "Protomaps", "bi_v19_pg_qt_agc", "st_geo_antarctic"):
            assert kw in htxt, f"offline manual HTML missing {kw}"

        dl_pdf = client.get("/api/help/download?format=pdf")
        assert dl_pdf.status_code == 200 and dl_pdf.content.startswith(b"%PDF-") and len(dl_pdf.content) > 80_000
