"""v22.0 Web 场景建站与一键打包发布全链路自动化测试。"""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage

ROOT = Path(__file__).resolve().parent.parent
bootstrap_storage()
client = TestClient(app)


def test_v22_web_sites_presets_and_seed_sites() -> None:
    """校验 12 套主题、12 种布局、10 套底图、10 套 Logo、14 场景模板及 6 套默认开箱示范站点。"""
    r_pre = client.get("/api/web-sites/presets")
    assert r_pre.status_code == 200
    pre = r_pre.json()
    assert len(pre["themes"]) >= 12
    assert len(pre["layouts"]) >= 12
    assert len(pre["backgrounds"]) >= 10
    assert len(pre["logos"]) >= 10
    assert len(pre["sceneTemplates"]) >= 14

    r_tpl = client.get("/api/web-sites/scene-templates")
    assert r_tpl.status_code == 200 and len(r_tpl.json()["items"]) >= 14

    r_list = client.get("/api/web-sites")
    assert r_list.status_code == 200
    codes = {it["code"] for it in r_list.json()["items"]}
    assert {
        "site_power_grid",
        "site_microgrid",
        "site_city_energy",
        "site_zero_carbon",
        "site_general_bi",
        "site_exhibition_wall",
    }.issubset(codes)

    # 校验预置独立发布页可直接 200 访问且正确引入运行时、热更新监听与柔和多态侧栏
    r_live = client.get("/site/site_power_grid")
    assert r_live.status_code == 200
    assert "电力系统调度运行门户" in r_live.text
    assert "WS_SITE" in r_live.text
    assert 'from "/static/js/widget_library.js"' in r_live.text
    assert "/static/css/app.css" in r_live.text
    assert "ws-live-patch" in r_live.text
    assert 'method: "POST"' in r_live.text
    for tok in ("ws-nav-indicator", "ws-side-resizer", "ws-flyout", "wsSidePinBtn", "loadSeq", "ws-subpages", "bi-canvas-scaler", "bi-preview-stage", "data-theme"):
        assert tok in r_live.text, f"missing sidebar/runtime feature: {tok}"
    assert 'el.style.position = "absolute"' not in r_live.text
    assert "backdrop-filter: blur(2px)" not in r_live.text
    # 校验多级目录单调递减字号阶梯：侧栏标题 15.5px > 一级分组 14.5px > 二级分组 13px > 一级子项 12.5px > 二级子项 11.5px > 三级子项 11px
    assert ".ws-side-title { font-size: 15.5px;" in r_live.text
    assert '.ws-grp[data-depth="0"] > .ws-grp-hd { font-size: 14.5px; font-weight: 700;' in r_live.text
    assert '.ws-grp[data-depth="1"] > .ws-grp-hd { font-size: 13px; font-weight: 600;' in r_live.text
    assert '.ws-nav-item[data-depth="1"] { font-size: 12.5px; font-weight: 400;' in r_live.text
    assert '.ws-nav-item[data-depth="2"] { font-size: 11.5px; font-weight: 400;' in r_live.text


def test_v22_web_site_scene_generate_customize_publish_and_package() -> None:
    """校验按场景一键建站 -> 定制顶栏/底图/目录树/多语言 -> 发布访问 -> 一键打包 ZIP -> 删除。"""
    # 1. 按场景一键生成站点
    r_gen = client.post(
        "/api/web-sites/generate-from-scene",
        json={"scene_code": "general", "name": "通用经营门户测试站", "overwrite_code": "site_test_gen_v22"},
    )
    assert r_gen.status_code == 200, r_gen.text
    site = r_gen.json()
    sid = site["id"]
    assert site["code"] == "site_test_gen_v22"
    assert len(site["config"]["navTree"]) >= 1

    # 2. 自定义主题、布局、Token、公告、页脚、口令门禁、顶栏与底图
    cfg = site["config"]
    cfg["theme"] = "gov_red_gold"
    cfg["layout"] = "command_center"
    cfg["customTokens"] = {"accentColor": "#F59E0B", "fontFamily": "mono", "radiusPx": 8, "contentPadding": 10}
    cfg["site"]["title"] = "定制经营指挥门户"
    cfg["site"]["titleEn"] = "Custom Ops Portal"
    cfg["header"]["statusBadge"] = "全部在线"
    cfg["announcement"] = {"enabled": True, "text": "迎峰度夏值班通知", "level": "warn"}
    cfg["footer"] = {"visible": True, "leftText": "调度中心", "centerText": "内部版权", "rightText": "v22.1"}
    cfg["authGate"] = {"enabled": True, "title": "门户认证", "subtitle": "请输入口令", "passcode": "2026", "allowGuest": True}
    cfg["background"] = {"mode": "preset", "presetId": "starfield_nebula", "opacity": 90, "blur": 2}
    r_upd = client.put(f"/api/web-sites/{sid}", json={"name": "定制经营指挥门户", "config": cfg})
    assert r_upd.status_code == 200
    assert r_upd.json()["name"] == "定制经营指挥门户"

    # 2.5 测试一键克隆站点并清理克隆副本
    r_clone = client.post(f"/api/web-sites/{sid}/clone", json={"name": "克隆指挥门户"})
    assert r_clone.status_code == 200
    cloned_id = r_clone.json()["id"]
    assert r_clone.json()["name"] == "克隆指挥门户"
    assert client.delete(f"/api/web-sites/{cloned_id}").status_code == 200

    # 3. 发布并访问独立运行页 /site/{code}
    r_pub = client.post(f"/api/web-sites/{sid}/publish", json={"publish": True})
    assert r_pub.status_code == 200 and r_pub.json()["status"] == "published"
    r_html = client.get("/site/site_test_gen_v22")
    assert r_html.status_code == 200
    assert "定制经营指挥门户" in r_html.text
    assert "gov_red_gold" in r_html.text
    assert "迎峰度夏值班通知" in r_html.text
    assert "/static/css/themes.css" in r_html.text
    assert "dispose?.()" in r_html.text
    assert "hashchange" in r_html.text
    assert '"ctrl_prop_table"' in r_html.text

    # 4. 一键打包真正可离线独立运行的完整 ZIP（默认 include_runtime=1）
    r_pkg = client.post(f"/api/web-sites/{sid}/package")
    assert r_pkg.status_code == 200
    assert "application/zip" in r_pkg.headers.get("content-type", "")
    with zipfile.ZipFile(io.BytesIO(r_pkg.content)) as zf:
        names = set(zf.namelist())
        assert {
            "index.html",
            "site_config.json",
            "data/site_bundle.json",
            "start_site.py",
            "start_site.bat",
            "nginx.conf.example",
            "DEPLOY_README.md",
            "static/css/themes.css",
            "static/css/app.css",
            "static/vendor/echarts.min.js",
            "static/js/screen_runtime.js",
            "static/js/widget_library.js",
            "static/js/charts.js",
        }.issubset(names)
        idx_pkg_html = zf.read("index.html").decode("utf-8")
        assert "./static/css/themes.css" in idx_pkg_html
        assert "./static/css/app.css" in idx_pkg_html
        assert "./static/vendor/echarts.min.js" in idx_pkg_html
        assert './static/js/screen_runtime.js' in idx_pkg_html
        bundle = json.loads(zf.read("data/site_bundle.json").decode("utf-8"))
        assert bundle["site"]["code"] == "site_test_gen_v22"
        assert bundle["config"]["theme"] == "gov_red_gold"
        assert len(bundle["pages"]) >= 1
        # 校验至少有预渲染的报表/文档离线 HTML 或大屏真实数据集
        has_dash_ds = any(isinstance(v, dict) and v.get("type") == "dashboard" and isinstance(v.get("datasets"), dict) for v in bundle["pages"].values())
        has_html_pages = any(n.startswith("pages/") and n.endswith(".html") for n in names)
        assert has_dash_ds or has_html_pages

    # 5. 软删除测试站
    r_del = client.delete(f"/api/web-sites/{sid}")
    assert r_del.status_code == 200 and r_del.json().get("ok") is True

    # 6. 校验前端并列入口与 A4 说明书收录
    idx_html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-view="webDesigner"' in idx_html and 'id="view-webDesigner"' in idx_html
    assert "WebSiteDesigner" in app_js
    groups = json.loads((ROOT / "frontend" / "manual_data.json").read_text(encoding="utf-8"))
    all_secs = [it for g in groups for it in g["items"]]
    sec = next((it for it in all_secs if it["id"] == "web-site-builder"), None)
    assert sec is not None and "<img " in sec["html"] and "/site/" in sec["html"]


def test_v223_document_export_office_charts_and_xy_curve() -> None:
    """校验文档离线导出（SVG 与 PNG）原生支持 xy_curve 与 9 款 Office 补缺图表。"""
    from backend.services.document_export import render_chart_png, render_chart_svg

    chart_types = [
        "xy_curve",
        "ec_hbar",
        "ec_race_bar",
        "ec_stacked_bar",
        "ec_waterfall",
        "ec_bullet",
        "ec_area_stack",
        "ec_nested_pie",
        "ec_radial_bar",
        "ec_histogram_pareto",
        "ec_dumbbell",
        "ec_mindmap",
    ]
    for ct in chart_types:
        sample = {
            "chartType": ct,
            "title": f"测试_{ct}",
            "labels": ["华东", "华北", "华南", "西南"],
            "values": [120.0, 95.0, 82.0, 64.0],
            "values2": [90.0, 70.0, 68.0, 50.0],
        }
        svg = render_chart_svg(sample)
        png = render_chart_png(sample)
        assert svg.startswith("<svg") and svg.endswith("</svg>"), f"{ct} SVG invalid"
        assert png.startswith(b"\x89PNG\r\n\x1a\n") and len(png) > 500, f"{ct} PNG invalid"


def test_v226_website_sidebar_always_accessible_all_layouts() -> None:
    """校验所有布局（含 command_center / carousel_wall / multi_tabs）均具备顶栏目录按钮、贴边拉耳与快捷键调出左栏。"""
    with TestClient(app) as client:
        for code in ("site_city_energy", "site_exhibition_wall", "site_general_bi"):
            r = client.get(f"/site/{code}")
            assert r.status_code == 200, f"/site/{code} failed: {r.status_code}"
            html = r.text
            assert "wsToggleSide" in html
            assert "wsEdgePeek" in html
            assert "ws-peek-txt" in html
            assert "toggleSidebarOpen" in html
            assert "_isDrawerOnlyLayout" in html
            assert "Ctrl+B" in html
            # 校验多级目录逐级字号阶梯（一级 > 二级 > 三级 > 叶子节点）
            assert '.ws-grp[data-depth="0"] > .ws-grp-hd' in html and "14.5px" in html
            assert '.ws-grp[data-depth="1"] > .ws-grp-hd' in html and "13px" in html
            assert '.ws-nav-item[data-depth="1"]' in html and "12.5px" in html
            assert '.ws-nav-item[data-depth="2"]' in html and "11.5px" in html
