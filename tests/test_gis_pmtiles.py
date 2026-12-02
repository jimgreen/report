"""v19.0 GIS Protomaps (.pmtiles) HTTP 206 Range 服务、空间点/线/面数据集与时间序列曲线回写测试。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.main import app


def test_pmtiles_upload_list_range_and_delete():
    with TestClient(app) as client:
        # 1. 拒绝非法扩展名
        bad_ext = client.post(
            "/api/pmtiles/upload?filename=bad.txt",
            content=b"PMTiles\x03" + b"\x00" * 64,
            headers={"Content-Type": "application/octet-stream"},
        )
        assert bad_ext.status_code == 400

        # 2. 拒绝非法魔数头
        bad_magic = client.post(
            "/api/pmtiles/upload?filename=bad.pmtiles",
            content=b"NOT_PMTILES_HEADER" * 4,
            headers={"Content-Type": "application/octet-stream"},
        )
        assert bad_magic.status_code == 400

        # 3. 上传合法 PMTiles 魔数文件
        sample_payload = b"PMTiles\x03" + bytes(range(64))
        up = client.post(
            "/api/pmtiles/upload?filename=test_china_mini.pmtiles",
            content=sample_payload,
            headers={"Content-Type": "application/octet-stream"},
        )
        assert up.status_code == 200
        body = up.json()
        assert body["ok"] is True
        assert body["filename"] == "test_china_mini.pmtiles"
        assert body["size_bytes"] == len(sample_payload)

        # 4. 列表查询
        lst = client.get("/api/pmtiles")
        assert lst.status_code == 200
        assert any(x["filename"] == "test_china_mini.pmtiles" for x in lst.json())

        # 5. HEAD 校验 Accept-Ranges 与 Content-Length
        hd = client.head("/api/pmtiles/files/test_china_mini.pmtiles")
        assert hd.status_code == 200
        assert hd.headers.get("accept-ranges") == "bytes"
        assert int(hd.headers.get("content-length", "0")) == len(sample_payload)

        # 6. GET Range: bytes=0-15 返回 206 Partial Content
        rg = client.get("/api/pmtiles/files/test_china_mini.pmtiles", headers={"Range": "bytes=0-15"})
        assert rg.status_code == 206
        assert rg.headers.get("accept-ranges") == "bytes"
        assert rg.headers.get("content-range") == f"bytes 0-15/{len(sample_payload)}"
        assert rg.content == sample_payload[:16]

        # 7. 越界 Range 返回 416
        oob = client.get("/api/pmtiles/files/test_china_mini.pmtiles", headers={"Range": "bytes=9999-10000"})
        assert oob.status_code == 416

        # 8. 删除清理
        dl = client.delete("/api/pmtiles/test_china_mini.pmtiles")
        assert dl.status_code == 200
        assert client.get("/api/pmtiles/files/test_china_mini.pmtiles").status_code == 404


def test_gis_and_timeseries_datasets_and_dashboards():
    with TestClient(app) as client:
        for code, expected_col in [
            ("geo_points_sites", "lon"),
            ("geo_lines_corridor", "path_json"),
            ("geo_polygons_zones", "polygon_json"),
            ("ts_curve_power", "ts_time"),
        ]:
            res = client.post(f"/api/datasets/code/{code}/query", json={})
            assert res.status_code == 200, f"{code} query failed: {res.text}"
            data = res.json()
            assert len(data["rows"]) >= 10
            assert expected_col in data["rows"][0]

        dashes = client.get("/api/dashboards").json()
        codes = {d["code"] for d in dashes}
        assert "bi_gis_3d_panorama" in codes
        assert "bi_ts_curve_demo" in codes

        # 验证时间序列曲线原路径安全回写与一键回滚
        ts_rows = client.post("/api/datasets/code/ts_curve_power/query", json={}).json()["rows"]
        r0 = ts_rows[0]
        orig_load = float(r0["load_mw"])
        wb = client.post(
            "/api/actions/dataset-writeback",
            json={
                "dataset_code": "ts_curve_power",
                "table_override": "ts_power_curve",
                "pk_override": "id",
                "reason": "pytest时间曲线拖拽回写测试",
                "updates": [
                    {
                        "field": "load_mw",
                        "value": round(orig_load + 12.5, 1),
                        "pk_field": "id",
                        "pk_value": r0["id"],
                        "old_value": orig_load,
                    }
                ],
            },
        )
        assert wb.status_code == 200, wb.text
        batch_id = wb.json()["batch_id"]
        rb = client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})
        assert rb.status_code == 200, rb.text
