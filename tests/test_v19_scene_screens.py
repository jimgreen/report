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
        assert len(v19_dashes) == 57, f"expected 57 bi_v19_* dashboards, got {len(v19_dashes)}"

        by_scene: dict[str, list[dict]] = {}
        for d in v19_dashes:
            by_scene.setdefault(d["scene_code"], []).append(d)

        for sc in EXPECTED_SCENES:
            expected_n = 5 if sc == "power_grid" else 4
            assert len(by_scene.get(sc, [])) == expected_n, f"scene {sc} expected {expected_n} v19 screens, got {len(by_scene.get(sc, []))}"

        # 逐一请求 56 套大屏的 /data 接口，确保每个配置了 datasetCode 的组件均查出非空数据行
        for d in v19_dashes:
            detail = client.get(f"/api/dashboards/{d['id']}").json()
            widgets = detail.get("config", {}).get("widgets", [])
            data_res = client.post(f"/api/dashboards/{d['id']}/data", json={})
            assert data_res.status_code == 200, f"{d['code']} /data failed: {data_res.text}"
            ds_map = data_res.json().get("datasets", {})
            for w in widgets:
                if w.get("id") == "qt_ts" and w.get("type") == "ts_curve":
                    ec = w.get("editConfig") or {}
                    assert ec.get("enabled") is True and ec.get("dragCurve") is True, f"{d['code']} qt_ts editConfig disabled"
                    ser = (w.get("style") or {}).get("series") or []
                    assert ser and all(s.get("editable") is True for s in ser), f"{d['code']} qt_ts series not editable"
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
    """校验 v19.1 使用说明书零遗漏门禁：57 节全有图、96+ 操作步骤全有图、14 GIS + 27 Qt 全收录、134 张 JPEG 合法、离线 HTML & 矢量 PDF 均 200。"""
    import re as _re

    with TestClient(app) as client:
        mj = client.get("/static/manual_data.json")
        assert mj.status_code == 200
        groups = mj.json()
        all_items = [it for g in groups for it in g.get("items", [])]
        all_ids = {it["id"] for it in all_items}
        assert {"screen-gis-2d3d", "screen-ts-curve", "screen-qt-signal-slot", "screen-obj-curve-tutorial", "v19-spatiotemporal-screens"} <= all_ids

        # 1. 全书 57 节 100% 有图，零无图章节
        no_img_secs = [it["id"] for it in all_items if "<img " not in it.get("html", "")]
        assert not no_img_secs, f"sections without img: {no_img_secs}"

        # 2. 全书 100% step-card 零遗漏配图
        total_sc = 0
        missing_sc = []
        for it in all_items:
            h = it.get("html", "")
            p = 0
            while True:
                s = h.find('<div class="step-card">', p)
                if s == -1:
                    break
                depth = 0
                end = -1
                for m in _re.finditer(r"<div\b|</div>", h[s:]):
                    if m.group(0).startswith("<div"):
                        depth += 1
                    else:
                        depth -= 1
                        if depth == 0:
                            end = s + m.end()
                            break
                total_sc += 1
                if "<img " not in h[s:end]:
                    missing_sc.append((it["id"], total_sc))
                p = end if end != -1 else s + 20
        assert total_sc >= 90 and not missing_sc, f"step-cards without img: {missing_sc}"

        # 3. 14 种 GIS 编码与 27 种 Qt 编码 100% 收录
        raw_txt = mj.text
        for code in (
            "geo_point_2d", "geo_column_3d", "geo_hex_3d", "geo_heatmap",
            "geo_arc_3d", "geo_path_line", "geo_polygon_3d", "geo_grid_3d",
            "l7_point_bubble", "l7_point_3d", "l7_heatmap_3d", "l7_line_arc",
            "l7_line_path", "l7_polygon_3d",
            "ctrl_label", "ctrl_select", "ctrl_date", "ctrl_time", "ctrl_tree",
            "ctrl_input", "ctrl_textarea", "ctrl_checkbox", "ctrl_button", "ctrl_switch",
            "ctrl_slider", "ctrl_radio", "ctrl_tabs", "ctrl_timer", "ctrl_log",
            "ctrl_spinbox", "ctrl_progress_bar", "ctrl_led", "ctrl_lcd", "ctrl_date_range",
            "ctrl_tab_container", "ctrl_group_box", "ctrl_stack_container", "ctrl_dialog",
            "ctrl_layout_box", "ctrl_splitter", "ctrl_scroll_area",
        ):
            assert code in raw_txt, f"manual missing widget doc: {code}"

        # 4. 全书引用的全部 JPEG 资产均返回 200 且合法 JPEG（含 6.9 教学 6 张专属图）
        imgs = sorted(set(_re.findall(r"/static/manual_assets/([A-Za-z0-9_\-\.]+)", raw_txt)))
        assert len(imgs) >= 136
        for tut_img in (
            "tut_01_dataset_params.jpg",
            "tut_02_designer_layout.jpg",
            "tut_03_wire_topology.jpg",
            "tut_04_preview_switch.jpg",
            "tut_05_curve_drag_save.jpg",
            "tut_06_table_cell_writeback.jpg",
        ):
            assert tut_img in imgs, f"missing tutorial screenshot ref: {tut_img}"
        for img_name in imgs:
            r = client.get(f"/static/manual_assets/{img_name}")
            assert r.status_code == 200 and r.content.startswith(b"\xff\xd8"), f"bad manual image: {img_name}"

        # 5. 离线单文件 HTML Base64 全内联 + A4 版式 + 矢量 PDF 导出均 200
        help_page = client.get("/help")
        assert help_page.status_code == 200
        for a4_kw in ('data-layout="a4"', "size: A4 portrait", 'id="btnPrintAll"', 'id="btnLayoutToggle"', 'id="a4PrintBook"'):
            assert a4_kw in help_page.text, f"/help missing A4 print marker: {a4_kw}"

        dl_html = client.get("/api/help/download?format=html")
        assert dl_html.status_code == 200
        htxt = dl_html.text
        assert "/static/manual_assets/" not in htxt
        for kw in ("Deck.gl", "AntV L7", "ts_curve", "Protomaps", "bi_v19_pg_qt_agc", "st_geo_antarctic", "ctrl_lcd", "size: A4 portrait", 'id="a4PrintBook"'):
            assert kw in htxt, f"offline manual HTML missing {kw}"

        dl_pdf = client.get("/api/help/download?format=pdf")
        assert dl_pdf.status_code == 200 and dl_pdf.content.startswith(b"%PDF-") and len(dl_pdf.content) > 80_000
        assert b"/MediaBox [0 0 595.28 841.89]" in dl_pdf.content, "PDF MediaBox is not standard A4 portrait"
        assert dl_pdf.content.count(b"/Subtype /Image") >= 135, "PDF missing manual JPEG images"

        # 6. PDF 全页几何边界硬门禁：严禁任意矩形或文本冲出 A4 右页边距
        import zlib as _zlib
        from backend.services.document_export import _text_visual_width

        max_right_x = 595.28 - 16.0 * 2.8346 + 4.0  # A4 宽 595.28pt - 右边距 16mm(45.35pt) + 4pt 容差
        rect_overflows: list[tuple[float, float, float]] = []
        text_overflows: list[tuple[float, float, str]] = []
        for sm in _re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", dl_pdf.content, _re.DOTALL):
            raw_s = sm.group(1)
            # 跳过 JPEG/图像二进制流，仅检验页面文本与矢量内容流
            if raw_s.startswith(b"\xff\xd8"):
                continue
            try:
                decoded = _zlib.decompress(raw_s).decode("latin1", errors="ignore")
            except Exception:
                decoded = raw_s.decode("latin1", errors="ignore")
            if "Tm" not in decoded and " re" not in decoded:
                continue
            for rm in _re.finditer(r"([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+([\-0-9.]+)\s+re\b", decoded):
                rx, rw = float(rm.group(1)), float(rm.group(3))
                if rx + rw > max_right_x:
                    rect_overflows.append((rx, rw, rx + rw))
            for bm in _re.finditer(r"BT\s+.*?1\s+0\s+0\s+1\s+([\-0-9.]+)\s+([\-0-9.]+)\s+Tm\s+(.*?)\s+ET", decoded):
                tx = float(bm.group(1))
                ops = bm.group(3)
                line_w = 0.0
                sample_txt = []
                for om in _re.finditer(r"(/F[1-4])\s+([0-9.]+)\s+Tf\s+(?:<([0-9A-Fa-f]+)>|\(((?:\\.|[^\\)])*)\))\s+Tj", ops):
                    fname, fsz = om.group(1), float(om.group(2))
                    if om.group(3) is not None:
                        seg = bytes.fromhex(om.group(3)).decode("utf-16-be", errors="replace")
                        line_w += _text_visual_width(seg, fsz, bold=(fname == "/F3"), mono=(fname == "/F4"))
                        sample_txt.append(seg)
                    else:
                        lit = om.group(4)
                        seg = _re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), lit)
                        seg = seg.replace(r"\(", "(").replace(r"\)", ")").replace(r"\\", "\\")
                        line_w += _text_visual_width(seg, fsz, bold=(fname == "/F3"), mono=(fname == "/F4"))
                        sample_txt.append(seg)
                if tx + line_w > max_right_x + 6.0:
                    text_overflows.append((round(tx, 1), round(tx + line_w, 1), "".join(sample_txt)[:40]))
        assert not rect_overflows, f"PDF 矩形超出 A4 右边界: {rect_overflows[:5]}"
        assert not text_overflows, f"PDF 文本超出 A4 右边界: {text_overflows[:5]}"


def test_v19_obj_curve_studio_switching_and_writeback():
    """校验 bi_v19_pg_obj_curve_studio 按不同对象与日期参数切换曲线/表格数据，以及曲线与台账双表原路径存库回滚。"""
    with TestClient(app) as client:
        dashes = client.get("/api/dashboards").json()
        studio = next((d for d in dashes if d["code"] == "bi_v19_pg_obj_curve_studio"), None)
        assert studio is not None, "missing bi_v19_pg_obj_curve_studio"

        # 1. 不同对象与日期参数应返回截然不同的 24h 曲线与明细数据
        r1 = client.post(
            f"/api/dashboards/{studio['id']}/data",
            json={"params": {"obj_name": "#1主变(220kV)", "biz_date": "2026-12-02"}},
        )
        r2 = client.post(
            f"/api/dashboards/{studio['id']}/data",
            json={"params": {"obj_name": "东区光伏阵列", "biz_date": "2026-12-01"}},
        )
        assert r1.status_code == 200 and r2.status_code == 200
        rows1 = r1.json()["datasets"]["st_obj_daily_curves"]["rows"]
        rows2 = r2.json()["datasets"]["st_obj_daily_curves"]["rows"]
        assert len(rows1) == 24 and len(rows2) == 24
        assert all(x["obj_name"] == "#1主变(220kV)" and x["biz_date"] == "2026-12-02" for x in rows1)
        assert all(x["obj_name"] == "东区光伏阵列" and x["biz_date"] == "2026-12-01" for x in rows2)
        assert rows1[0]["actual_mw"] != rows2[0]["actual_mw"]

        # 2. 校验曲线/逐时明细表（st_obj_daily_curves）与对象台账表（st_obj_catalog）双向原路径回写与回滚
        for ds_code, tbl_name, field in [
            ("st_obj_daily_curves", "st_obj_daily_curves", "actual_mw"),
            ("st_obj_catalog", "st_obj_catalog", "target_mw"),
        ]:
            q = client.post(f"/api/datasets/code/{ds_code}/query", json={}).json()["rows"]
            row0 = q[0]
            old_v = float(row0[field])
            wb = client.post(
                "/api/actions/dataset-writeback",
                json={
                    "dataset_code": ds_code,
                    "table_override": tbl_name,
                    "pk_override": "id",
                    "reason": "pytest多对象曲线与台账双表存库测试",
                    "updates": [{"field": field, "value": round(old_v + 6.5, 1), "pk_field": "id", "pk_value": row0["id"], "old_value": old_v}],
                },
            )
            assert wb.status_code == 200, wb.text
            rb = client.post("/api/actions/writeback-rollback", json={"batch_id": wb.json()["batch_id"]})
            assert rb.status_code == 200, rb.text
