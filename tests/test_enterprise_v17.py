"""Report v17.0 深水区全闭环自动化测试（覆盖 PG/MySQL 真方言、4 类工业取数、PDF ECharts 直嵌、组间公式、填报审批流、公文 OFD、路由拆分与前端闭环）。"""

from __future__ import annotations

import io
import json
import os
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

_TEST_DIR = tempfile.mkdtemp(prefix="report_v17_test_")
os.environ["REPORT_DATA_DIR"] = _TEST_DIR

from backend.db import translate_ddl_for_dialect, translate_dml_for_dialect  # noqa: E402
from backend.main import app, bootstrap_storage  # noqa: E402
from backend.services.datasource_service import execute_dataset_by_record  # noqa: E402
from backend.services.document_export import export_document_to_pdf  # noqa: E402
from backend.services.formula_engine import FormulaEvaluator  # noqa: E402
from backend.services.ofd_export import export_report_to_ofd  # noqa: E402

bootstrap_storage()
client = TestClient(app)

_TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
_TINY_PNG_DATA_URL = f"data:image/png;base64,{_TINY_PNG_B64}"


def test_v17_pg_mysql_dialect_translation() -> None:
    ddl = "CREATE TABLE t1 (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, val REAL)"
    pg_ddl = translate_ddl_for_dialect(ddl, "postgresql")
    assert "SERIAL PRIMARY KEY" in pg_ddl
    assert "DOUBLE PRECISION" in pg_ddl
    assert "AUTOINCREMENT" not in pg_ddl

    my_ddl = translate_ddl_for_dialect(ddl, "mysql")
    assert "INT AUTO_INCREMENT PRIMARY KEY" in my_ddl
    assert "VARCHAR(191) NOT NULL UNIQUE" in my_ddl

    dml = "INSERT OR IGNORE INTO users (username, role) VALUES (?, ?)"
    pg_dml = translate_dml_for_dialect(dml, "postgresql")
    assert "ON CONFLICT DO NOTHING" in pg_dml
    assert "%s, %s" in pg_dml

    my_dml = translate_dml_for_dialect(dml, "mysql")
    assert my_dml.startswith("INSERT IGNORE INTO")
    assert "%s, %s" in my_dml


def test_v17_industrial_4_datasources_query_execution() -> None:
    for ds_kind in ("tdengine", "influxdb", "websocket", "mqtt"):
        ds_row = {
            "code": f"ds_{ds_kind}_demo",
            "type": ds_kind,
            "query_text": "SELECT * FROM demo",
            "params_json": "[]",
            "fields_json": '["ts","val"]',
            "config_json": "{}",
        }
        src_row = {
            "type": ds_kind,
            "config_json": json.dumps({"mockRows": [{"ts": "2026-12-02 09:00", "val": 88.5}]}),
        }
        res = execute_dataset_by_record(ds_row, src_row, runtime_params={}, limit=20)
        assert res["total"] == 1
        assert res["rows"][0]["val"] == 88.5


def test_v17_pdf_embeds_frontend_echarts_png() -> None:
    rendered = {
        "title": "PDF 直嵌 ECharts 原图",
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {"type": "heading", "level": 1, "text": "前端高清图直嵌 PDF 验证"},
            {"type": "chart", "id": "ch_pdf_1", "title": "负荷曲线", "chartType": "line", "rows": []},
        ],
    }
    pdf_bytes = export_document_to_pdf(rendered, title="PDF直嵌验证", chart_images={"ch_pdf_1": _TINY_PNG_DATA_URL})
    assert pdf_bytes.startswith(b"%PDF-")
    assert b"/Subtype /Image" in pdf_bytes
    assert b"/Filter /FlateDecode" in pdf_bytes


def test_v17_inter_row_formulas_prev_growth_pct_of() -> None:
    grid = {
        (0, 0): "月份", (0, 1): "发电量",
        (1, 0): "1月", (1, 1): 100.0,
        (2, 0): "2月", (2, 1): 125.0,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c)))
    assert ev.evaluate_expr("PREV(B3)") == 100.0
    assert ev.evaluate_expr("GROWTH(B3, PREV(B3))") == 25.0
    assert ev.evaluate_expr("GROWTH(100, 0)") == 0.0
    assert ev.evaluate_expr("PCT_OF(25, 100)") == 25.0
    assert ev.evaluate_expr("PCT_OF(25, 0)") == 0.0


def test_v17_writeback_validation_and_approval_workflow() -> None:
    # 1. 字段正则校验拦截 422
    bad = client.post(
        "/api/writeback/submissions",
        json={
            "report_id": 1,
            "table": "sales_orders",
            "inserts": [{"order_no": "BAD", "amount": -5}],
            "status": "pending",
            "rules": [
                {"field": "order_no", "required": True, "pattern": "^ORD-[0-9]+$"},
                {"field": "amount", "min": 0},
            ],
        },
    )
    assert bad.status_code == 422
    assert len(bad.json()["detail"]["errors"]) == 2

    # 2. 合法提交 -> 列表可见 -> 驳回流程
    sub = client.post(
        "/api/writeback/submissions",
        json={
            "report_id": 1,
            "table": "sales_orders",
            "changes": [],
            "inserts": [],
            "status": "pending",
        },
    )
    assert sub.status_code == 200
    sid = sub.json()["id"]
    lst = client.get("/api/writeback/submissions?status=pending").json()["items"]
    assert any(x["id"] == sid for x in lst)

    rej = client.post(f"/api/writeback/submissions/{sid}/review", json={"action": "reject", "note": "数值需复核"})
    assert rej.status_code == 200
    assert rej.json()["status"] == "rejected"


def test_v17_official_ofd_merges_header_footer_and_signer_hook() -> None:
    cb_called: list[int] = []

    def _mock_sm2_signer(doc_bytes: bytes) -> dict[str, str]:
        cb_called.append(len(doc_bytes))
        return {"method": "SM2-with-SM3", "signer": "国网调度中心", "signature_base64": "TU9DS19TTTJfU0lH"}

    rendered = {
        "printConfig": {"headerText": "能源调度运行归档", "footerText": "内部公开"},
        "sheets": [
            {
                "name": "合并表",
                "rows": 3,
                "cols": 3,
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 2}],
                "cells": {
                    "0,0": {"display": "2026年电网运行总表"},
                    "1,0": {"display": "站名"}, "1,1": {"display": "有功(MW)"}, "1,2": {"display": "状态"},
                    "2,0": {"display": "华东主站"}, "2,1": {"display": "240.5"}, "2,2": {"display": "正常"},
                },
            }
        ],
    }
    ofd_bytes = export_report_to_ofd(rendered, title="公文OFD测试", signer_callback=_mock_sm2_signer)
    assert cb_called and cb_called[0] > 50
    with zipfile.ZipFile(io.BytesIO(ofd_bytes), "r") as zf:
        page0 = zf.read("Doc_0/Pages/Page_0/Content.xml").decode("utf-8")
        assert "第 1 页 / 共 1 页" in page0
        assert "能源调度运行归档" in page0
        sig_xml = zf.read("Doc_0/Signs/Sign_0/Signature.xml").decode("utf-8")
        assert "SM2-with-SM3" in sig_xml
        assert "TU9DS19TTTJfU0lH" in sig_xml
        ET.fromstring(page0.encode("utf-8"))
        ET.fromstring(sig_xml.encode("utf-8"))


def test_v17_split_fs_routes_regression() -> None:
    r = client.get("/api/fs/roots")
    assert r.status_code == 200
    assert isinstance(r.json(), list) and len(r.json()) >= 1


def test_v17_frontend_full_wiring_assertions() -> None:
    root = Path(__file__).resolve().parent.parent
    prev_js = (root / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    app_js = (root / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    css = (root / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    ds_js = (root / "frontend" / "js" / "datasource_ui.js").read_text(encoding="utf-8")
    scr_js = (root / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")

    assert "mountVirtualTable(vtHost" in prev_js
    assert "bi-grid24" in prev_js and ".bi-canvas.bi-grid24" in css
    assert 'value="grid24"' in scr_js
    assert "uploadAttachment" in prev_js and "region_cascade" in prev_js
    assert "listPublicSso" in app_js and "lgSsoArea" in app_js
    for k in ("tdengine", "influxdb", "websocket", "mqtt"):
        assert f'"{k}"' in ds_js


def test_v171_full_loop_closure_and_ui_refinements() -> None:
    root = Path(__file__).resolve().parent.parent
    prev_js = (root / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    ent_js = (root / "frontend" / "js" / "enterprise_ui.js").read_text(encoding="utf-8")
    app_js = (root / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    ops_js = (root / "frontend" / "js" / "ops_ui.js").read_text(encoding="utf-8")
    sht_js = (root / "frontend" / "js" / "designer_sheet.js").read_text(encoding="utf-8")
    scr_js = (root / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    i18n_js = (root / "frontend" / "js" / "i18n.js").read_text(encoding="utf-8")
    vdiff_js = (root / "frontend" / "js" / "version_diff_ui.js").read_text(encoding="utf-8")

    # 1. 图表直通导出 DOM 对齐 + Canvas 兜底
    assert 'class="doc-chart-host"' in prev_js and "data-chart-idx=" in prev_js
    assert "cvs.toDataURL" in ent_js
    # 2. grid24 预览 --gcol + 设计器 24 列宽选择器
    assert "if (isGrid24)" in prev_js and "--gcol" in prev_js
    assert "biWGridCols" in scr_js
    # 3. 虚拟滚动事件委托钻取 + 填报正则校验
    assert 'closest?.("td.drill-cell")' in prev_js
    assert "inp.dataset.wbPattern" in prev_js
    # 4. 填报审批流前端全链路
    assert "btnSubmitApproval" in prev_js and "submitWritebackApproval" in prev_js
    assert "reviewWritebackSubmission" in ent_js and "entSsrfTestBtn" in ent_js
    # 5. SSO 回调自动换票
    assert "exchangeSsoCallback" in app_js and "sso_token" in app_js
    # 6. 设计器填报新控件/正则/毫米偏移/公式向导
    assert "region_cascade" in sht_js and "propOffXmm" in sht_js and "PCT_OF" in sht_js
    # 7. UI 精修：预览单行分组菜单、运维独立企业 Tab、Visual Diff 返回按钮与三语
    assert "btn-drop-menu" in prev_js
    assert 'data-ops-tab="enterprise"' in ops_js and 'value="ofd"' in ops_js
    assert "vdiffBack" in vdiff_js
    assert '"ops.enterprise": "Enterprise & Approval"' in i18n_js
    assert '"ops.enterprise": "Безопасность и согласование"' in i18n_js
