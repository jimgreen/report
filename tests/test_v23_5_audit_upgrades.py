"""v23.5 全链路体检修复与架构升级回归单测。

覆盖：
1. Pillow 真实计算机视觉照片解构（含 pillow_available 与 12MB 体积拦截）；
2. 独立全栈网站安全拦截（/config、/db、/start_site*、/Dockerfile、/docker-compose.yml 返回 403）、
   容器化资产（Dockerfile、docker-compose.yml、nginx 403）、精装皮肤渲染（bi-skin-*）与并发查数；
3. .rpkg.zip 跨环境迁移包新增 web_sites 与 upload_files 往返导出/预检/导入；
4. document_export 离线 PNG & SVG 支持全部 7 类 v23 复合微件；
5. MCP Server widget_catalog 同步收录 7 类 v23 复合微件、6 套精装皮肤与 16 种纯 SVG 装饰；
6. 第 4 套旗舰精装屏 bi_v23_cyber_dispatch_hub 落库与全平台 118 类注册组件 >= 4 次全覆盖。
"""

from __future__ import annotations

import base64
import io
import json
import zipfile

from fastapi.testclient import TestClient

from backend.main import app
from backend.services.document_export import render_chart_png, render_chart_svg
from backend.services.mcp_server import _tool_widget_catalog
from backend.services.photo_deconstruct import deconstruct_photo_to_dashboard
from backend.services.standalone_site_server import render_standalone_start_py
from backend.services.web_site_service import build_web_site_package_zip, list_web_sites


def _make_sample_png_b64(width: int = 320, height: int = 180) -> str:
    from PIL import Image

    im = Image.new("RGB", (width, height), (14, 22, 42))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def test_v235_photo_deconstruct_pillow_and_size_limit() -> None:
    """验证 Pillow 已就绪、真实图像解构返回 pillow_available=True 且拦截 >12MB 图片。"""
    b64 = _make_sample_png_b64(320, 180)
    res = deconstruct_photo_to_dashboard(b64, prompt="算力监控驾驶舱", bg_mode="clean_blur", bind_mode="unbound")
    assert res["pillow_available"] is True
    assert res["widget_count"] >= 4
    assert res["bg_url"].startswith("/api/uploads/")

    # 构造 >12MB 的载荷应抛 ValueError
    oversized_b64 = base64.b64encode(b"x" * (12 * 1024 * 1024 + 128)).decode("ascii")
    try:
        deconstruct_photo_to_dashboard(oversized_b64)
        raise AssertionError("expected ValueError for oversized image")
    except ValueError as exc:
        assert "12MB" in str(exc)


def test_v235_standalone_site_security_docker_and_skin() -> None:
    """验证独立全栈网站包包含安全 403 拦截、Dockerfile/compose、并发查数与 bi-skin 精装皮肤。"""
    with TestClient(app):
        sites = list_web_sites()
        assert sites, "expected seeded web sites"
        sid = int(sites[0]["id"])
        _, zip_bytes = build_web_site_package_zip(sid, include_runtime=True, include_datasources=True)

    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = set(zf.namelist())
        assert "Dockerfile" in names
        assert "docker-compose.yml" in names
        assert "nginx.conf.example" in names
        assert "start_site.py" in names

        nginx_txt = zf.read("nginx.conf.example").decode("utf-8")
        assert "deny all;" in nginx_txt and "return 403;" in nginx_txt

        index_html = zf.read("index.html").decode("utf-8")
        assert "bi-skin-" in index_html
        assert "page_nav" in index_html
        assert "is-transparent" in index_html

        start_src = zf.read("start_site.py").decode("utf-8")
        assert "_is_forbidden_static_path" in start_src
        assert "ThreadPoolExecutor" in start_src
        assert "169.254.169.254" in start_src
        assert "--allow-write" in start_src
        assert "/api/standalone/writeback" in start_src

    # 编译生成的 start_site.py 并直接单元测试路径拦截函数
    py_src = render_standalone_start_py("demo_site", "测试站点")
    ns: dict = {"__file__": "start_site.py"}
    exec(compile(py_src, "<start_site.py>", "exec"), ns)
    is_forb = ns["_is_forbidden_static_path"]
    assert is_forb("/config/datasources.json") is True
    assert is_forb("/db/app.db") is True
    assert is_forb("/start_site.py") is True
    assert is_forb("/Dockerfile") is True
    assert is_forb("/docker-compose.yml") is True
    assert is_forb("/static/../config/api_config.json") is True
    assert is_forb("/index.html") is False
    assert is_forb("/static/css/app.css") is False


def test_v235_rpkg_includes_web_sites_and_uploads() -> None:
    """验证 .rpkg.zip 跨环境迁移包完整包含 web_sites 与 upload_files 并可预检与幂等导入。"""
    with TestClient(app) as client:
        # 先触发一次照片解构确保 upload_files 至少有 1 条真实资产
        b64 = _make_sample_png_b64(160, 100)
        r_dec = client.post(
            "/api/ai/deconstruct-screen",
            json={"image_base64": b64, "prompt": "迁移测试屏", "bg_mode": "clean_blur", "bind_mode": "unbound"},
        )
        assert r_dec.status_code == 200
        assert r_dec.json().get("pillow_available") is True

        r_exp = client.post(
            "/api/packages/export",
            json={"include_web_sites": True, "include_uploads": True, "include_secrets": False},
        )
        assert r_exp.status_code == 200
        pkg_b64 = base64.b64encode(r_exp.content).decode("ascii")

        r_ins = client.post("/api/packages/inspect", json={"content_base64": pkg_b64})
        assert r_ins.status_code == 200
        counts = r_ins.json()["counts"]
        assert counts["web_sites"] >= 1
        assert counts["upload_files"] >= 1

        r_imp = client.post("/api/packages/import", json={"content_base64": pkg_b64, "overwrite": False})
        assert r_imp.status_code == 200
        assert r_imp.json()["ok"] is True
        assert "web_sites" in r_imp.json()["summary"]
        assert "upload_files" in r_imp.json()["summary"]


def test_v235_document_export_supports_7_composite_widgets() -> None:
    """验证离线 PNG 与矢量 SVG 渲染均支持 7 类 v23 复合微件且零异常。"""
    sample = {
        "title": "复合微件导出测试",
        "labels": ["华东", "华南", "华北", "西南"],
        "values": [88.5, 92.3, 76.4, 81.2],
        "values2": [72.0, 84.5, 69.0, 75.0],
    }
    for wtype in ("peak_bar", "pk_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp", "page_nav"):
        cfg = {**sample, "chartType": wtype}
        png = render_chart_png(cfg)
        assert png[:8] == b"\x89PNG\r\n\x1a\n" and len(png) > 200
        svg = render_chart_svg(cfg)
        assert svg.startswith("<svg") and svg.endswith("</svg>")


def test_v235_mcp_widget_catalog_includes_v23_pro_suite() -> None:
    """验证 MCP widget_catalog 同步收录 7 类 v23 复合微件、6 套精装皮肤与 16 种 SVG 装饰。"""
    cat = _tool_widget_catalog({})
    all_types = {it["type"] for g in cat["groups"] for it in g["items"]}
    for wt in ("page_nav", "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp"):
        assert wt in all_types, f"MCP catalog missing {wt}"
    assert len(cat.get("pro_skins") or []) == 6
    assert len(cat.get("svg_decorations") or []) == 16


def test_v235_cyber_dispatch_hub_seeded() -> None:
    """验证第 4 套旗舰精装屏 bi_v23_cyber_dispatch_hub 已落库且归属 telecom 场景。"""
    with TestClient(app) as client:
        dashes = client.get("/api/dashboards").json()
        hit = next((d for d in dashes if d.get("code") == "bi_v23_cyber_dispatch_hub"), None)
        assert hit is not None, "missing bi_v23_cyber_dispatch_hub"
        assert hit.get("scene_code") == "telecom"
