"""Report v16.0 企业级全量升级自动化测试（12 项核心能力全覆盖）。"""

from __future__ import annotations

import base64
import io
import os
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

_TEST_DIR = tempfile.mkdtemp(prefix="report_v16_test_")
os.environ["REPORT_DATA_DIR"] = _TEST_DIR

from backend.main import app, bootstrap_storage  # noqa: E402
from backend.services.datasource_service import DATASOURCE_REGISTRY, validate_api_url_ssrf  # noqa: E402
from backend.services.diff_service import compute_version_diff  # noqa: E402
from backend.services.document_export import export_document_to_docx, export_document_to_pdf  # noqa: E402
from backend.services.export_service import export_report_to_html  # noqa: E402
from backend.services.ofd_export import export_document_to_ofd, export_report_to_ofd  # noqa: E402
from backend.services.scheduler_service import list_active_leases, release_lease, try_acquire_lease  # noqa: E402

bootstrap_storage()
client = TestClient(app)

# 1×1 透明合法 PNG（用于测试 chart_images 直通与附件上传）
_TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
_TINY_PNG_DATA_URL = f"data:image/png;base64,{_TINY_PNG_B64}"


def test_v16_dual_storage_and_diagnostics() -> None:
    resp = client.get("/api/system/diagnostics")
    assert resp.status_code == 200
    data = resp.json()
    assert "meta_storage" in data
    assert data["meta_storage"]["engine"] == "sqlite3"
    assert data["meta_storage"]["distributed_lease"] is True

    cs = client.get("/api/system/cluster-status")
    assert cs.status_code == 200
    assert cs.json()["meta_storage"]["engine"] == "sqlite3"


def test_v16_distributed_scheduler_lease() -> None:
    key = "job:test:202612020100"
    assert try_acquire_lease(key, ttl_sec=30, owner_id="node-A") is True
    # 另一节点在租约未过期时无法抢占
    assert try_acquire_lease(key, ttl_sec=30, owner_id="node-B") is False
    # 同一节点可重入续租
    assert try_acquire_lease(key, ttl_sec=30, owner_id="node-A") is True
    leases = list_active_leases()
    assert any(x["job_key"] == key and x["owner_id"] == "node-A" for x in leases)
    release_lease(key, owner_id="node-A")
    # 释放后 node-B 可立即获取
    assert try_acquire_lease(key, ttl_sec=30, owner_id="node-B") is True
    release_lease(key, owner_id="node-B")


def test_v16_ofd_export_document_and_report() -> None:
    doc_rendered = {
        "title": "国标 OFD 验收文档",
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {"type": "heading", "level": 1, "text": "年度综合运行评估报告"},
            {"type": "paragraph", "text": "本文件用于验证 GB/T 33190-2016 纯 Python OFD 版式导出与电子签章占位。"},
            {"type": "kpi", "items": [{"label": "供电可靠率", "value": "99.98", "unit": "%"}]},
            {"type": "table", "title": "明细表", "columns": [{"field": "name", "label": "名称"}, {"field": "val", "label": "数值"}], "rows": [{"name": "A站", "val": 120}]},
            {"type": "chart", "id": "c1", "title": "负荷趋势", "chartType": "line", "rows": [{"x": "1月", "y": 100}, {"x": "2月", "y": 140}], "xField": "x", "yField": "y"},
        ],
    }
    ofd_bytes = export_document_to_ofd(
        {}, doc_rendered, title="国标 OFD 验收文档", chart_images={"c1": _TINY_PNG_DATA_URL}, seal_box={"signer": "测试单位", "reason": "归档签章"}
    )
    assert len(ofd_bytes) > 500
    with zipfile.ZipFile(io.BytesIO(ofd_bytes), "r") as zf:
        names = set(zf.namelist())
        assert "OFD.xml" in names
        assert "Doc_0/Document.xml" in names
        assert "Doc_0/PublicRes.xml" in names
        assert "Doc_0/DocumentRes.xml" in names
        assert "Doc_0/Pages/Page_0/Content.xml" in names
        assert "Doc_0/Signs/Signatures.xml" in names
        assert any(n.startswith("Doc_0/Res/img_") and n.endswith(".png") for n in names)
        for xml_name in ("OFD.xml", "Doc_0/Document.xml", "Doc_0/Pages/Page_0/Content.xml", "Doc_0/Signs/Signatures.xml"):
            ET.fromstring(zf.read(xml_name))

    # 报表 OFD 导出接口测试
    rpts = client.get("/api/reports").json()
    assert rpts
    rid = rpts[0]["id"]
    r_exp = client.post(f"/api/reports/{rid}/export", json={"format": "ofd", "params": {}})
    assert r_exp.status_code == 200
    assert r_exp.headers["content-type"].startswith("application/ofd")
    with zipfile.ZipFile(io.BytesIO(r_exp.content), "r") as zf:
        assert "OFD.xml" in zf.namelist()

    # 文档 OFD 导出接口测试
    docs = client.get("/api/documents").json()
    assert docs
    did = docs[0]["id"]
    d_exp = client.post(f"/api/documents/{did}/export-ofd", json={"params": {}, "seal_box": {"signer": "值班室"}})
    assert d_exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(d_exp.content), "r") as zf:
        assert "Doc_0/Signs/Signatures.xml" in zf.namelist()


def test_v16_chart_images_passthrough_docx_and_pdf() -> None:
    rendered = {
        "title": "ECharts 直通导出验证",
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {"type": "heading", "level": 1, "text": "前端 ECharts 原图直通"},
            {"type": "chart", "id": "ec_1", "title": "直通折线图", "chartType": "line", "rows": []},
        ],
    }
    docx_bytes = export_document_to_docx({}, rendered, title="直通验证", chart_images={"ec_1": _TINY_PNG_DATA_URL})
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        media = [n for n in zf.namelist() if n.startswith("word/media/")]
        assert media, "DOCX 应嵌入前端直通 ECharts PNG"
        assert zf.read(media[0]) == base64.b64decode(_TINY_PNG_B64)

    pdf_bytes = export_document_to_pdf(rendered, title="直通验证", chart_images={"ec_1": _TINY_PNG_DATA_URL})
    assert pdf_bytes.startswith(b"%PDF-")


def test_v16_version_visual_diff() -> None:
    diff_dash = compute_version_diff(
        "dashboard",
        {"widgets": [{"id": "w1", "title": "旧标题", "type": "bar", "x": 0, "y": 0, "w": 300, "h": 200}]},
        {
            "widgets": [
                {"id": "w1", "title": "新标题", "type": "bar", "x": 10, "y": 0, "w": 300, "h": 200},
                {"id": "w2", "title": "新增指标", "type": "kpi", "x": 320, "y": 0, "w": 200, "h": 120},
            ]
        },
    )
    assert diff_dash["summary"]["added"] == 1
    assert diff_dash["summary"]["modified"] == 1
    assert diff_dash["summary"]["total"] == 2

    diff_doc = compute_version_diff(
        "document",
        {"blocks": [{"type": "heading", "text": "第一章"}, {"type": "paragraph", "text": "旧正文"}]},
        {"blocks": [{"type": "heading", "text": "第一章"}]},
    )
    assert diff_doc["summary"]["removed"] == 1


def test_v16_ssrf_policy_and_whitelist() -> None:
    # 开启 SSRF 防护并测试拦截内网/回环地址
    resp = client.put("/api/security/ssrf", json={"enabled": True, "block_private": True, "whitelist": ["10.20.30.0/24"]})
    assert resp.status_code == 200
    assert resp.json()["enabled"] is True

    t1 = client.post("/api/security/ssrf/test", json={"url": "http://127.0.0.1:8000/secret"}).json()
    assert t1["allowed"] is False

    t2 = client.post("/api/security/ssrf/test", json={"url": "http://169.254.169.254/latest/meta-data"}).json()
    assert t2["allowed"] is False

    # 白名单网段放行
    t3 = client.post("/api/security/ssrf/test", json={"url": "http://10.20.30.5/api/data"}).json()
    assert t3["allowed"] is True

    # 恢复默认关闭，避免影响后续本地测试
    client.put("/api/security/ssrf", json={"enabled": False, "block_private": True, "whitelist": []})


def test_v16_new_timeseries_and_realtime_datasources() -> None:
    types = {item["type"] for item in DATASOURCE_REGISTRY}
    for expected in ("tdengine", "influxdb", "websocket", "mqtt"):
        assert expected in types
    assert len(DATASOURCE_REGISTRY) >= 26


def test_v16_print_calibration_and_repeat_header_footer() -> None:
    rendered = {
        "printConfig": {"paper": "A4", "orientation": "portrait", "marginMm": 10, "offsetXmm": 2.5, "offsetYmm": -1.5},
        "sheets": [
            {
                "name": "套打校准",
                "rows": 4,
                "cols": 2,
                "repeatHeaderRows": 1,
                "repeatFooterRows": 1,
                "pageBreakRows": [2],
                "cells": {
                    "0,0": {"display": "表头A"}, "0,1": {"display": "表头B"},
                    "1,0": {"display": "数据1"}, "1,1": {"display": "100"},
                    "2,0": {"display": "数据2"}, "2,1": {"display": "200"},
                    "3,0": {"display": "表尾合计"}, "3,1": {"display": "300"},
                },
            }
        ],
    }
    html_text = export_report_to_html(rendered, title="校准测试").decode("utf-8")
    assert "translate(2.50mm, -1.50mm)" in html_text
    assert "<thead>" in html_text and "<tfoot>" in html_text
    assert "table-header-group" in html_text and "table-footer-group" in html_text
    assert "page-break-after:always" in html_text


def test_v16_uploads_and_geo_regions() -> None:
    up = client.post(
        "/api/uploads",
        json={"filename": "meter_photo.png", "content_base64": _TINY_PNG_DATA_URL},
    )
    assert up.status_code == 200
    info = up.json()
    assert info["url"].startswith("/api/uploads/")
    dl = client.get(info["url"])
    assert dl.status_code == 200
    assert dl.content == base64.b64decode(_TINY_PNG_B64)

    # 非法后缀拦截
    bad = client.post("/api/uploads", json={"filename": "hack.exe", "content_base64": _TINY_PNG_B64})
    assert bad.status_code == 400

    geo = client.get("/api/geo/regions")
    assert geo.status_code == 200
    assert len(geo.json()["items"]) >= 5


def test_v16_sso_provider_lifecycle_and_callback() -> None:
    created = client.post(
        "/api/sso/providers",
        json={
            "provider_type": "oidc",
            "name": "集团 OIDC",
            "enabled": True,
            "config": {
                "client_id": "report-client",
                "client_secret": "super-secret-xyz",
                "authorize_url": "https://idp.corp.local/oauth2/authorize",
                "default_role": "designer",
            },
        },
    )
    assert created.status_code == 200
    pid = created.json()["id"]
    # 密钥必须脱敏不可明文返回
    assert created.json()["config"].get("client_secret") != "super-secret-xyz"

    pub = client.get("/api/sso/public").json()["items"]
    assert any(x["id"] == pid for x in pub)

    auth = client.get(f"/api/sso/authorize/{pid}?redirect_uri=http://127.0.0.1:18085/cb").json()
    assert "state=" in auth["authorize_url"]
    state = auth["state"]

    cb = client.post(
        f"/api/sso/callback/{pid}",
        json={"code": "mock-code", "state": state, "mock_profile": {"preferred_username": "sso_tester"}},
    )
    assert cb.status_code == 200
    cb_data = cb.json()
    assert cb_data["ok"] is True and cb_data["token"]
    assert cb_data["user"]["username"] == "sso_tester"

    # 重放同一 state 必须失败
    replay = client.post(
        f"/api/sso/callback/{pid}",
        json={"code": "mock-code", "state": state, "mock_profile": {"preferred_username": "sso_tester"}},
    )
    assert replay.status_code == 400

    assert client.delete(f"/api/sso/providers/{pid}").json()["ok"] is True


def test_v16_mcp_server_jsonrpc() -> None:
    info = client.get("/api/mcp/info")
    assert info.status_code == 200
    assert info.json()["tool_count"] >= 8

    init_r = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}).json()
    assert init_r["result"]["serverInfo"]["name"] == "report-mcp-server"

    tools_r = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}).json()
    tool_names = {t["name"] for t in tools_r["result"]["tools"]}
    assert {"dataset_list", "dataset_query", "report_eval_python", "document_export"}.issubset(tool_names)

    # 验证 v16 旧工具名通过兼容别名仍可正常调用
    py_r = client.post(
        "/api/mcp",
        json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "eval_python_formula", "arguments": {"formula": "=PY(sum([10, 20, 30]))"}}},
    ).json()
    assert py_r["result"]["structuredContent"]["result"] == 60

    ds_r = client.post(
        "/api/mcp",
        json={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "list_datasets", "arguments": {}}},
    ).json()
    assert ds_r["result"]["structuredContent"]["count"] >= 1


def test_v16_frontend_build_script() -> None:
    from scripts.build_frontend import build_frontend_assets

    summary = build_frontend_assets()
    assert summary["files"] >= 15
    assert 0 < summary["compression_ratio"] < 0.8
    assert (Path(__file__).resolve().parent.parent / "frontend" / "dist" / "manifest.json").exists()
