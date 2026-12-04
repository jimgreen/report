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

    # 校验预置独立发布页可直接 200 访问且正确引入运行时与热更新监听
    r_live = client.get("/site/site_power_grid")
    assert r_live.status_code == 200
    assert "电力系统调度运行门户" in r_live.text
    assert "WS_SITE" in r_live.text
    assert 'from "/static/js/widget_library.js"' in r_live.text
    assert "/static/css/app.css" in r_live.text
    assert "ws-live-patch" in r_live.text
    assert 'method: "POST"' in r_live.text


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

    # 4. 一键打包独立部署 ZIP
    r_pkg = client.post(f"/api/web-sites/{sid}/package")
    assert r_pkg.status_code == 200
    assert "application/zip" in r_pkg.headers.get("content-type", "")
    with zipfile.ZipFile(io.BytesIO(r_pkg.content)) as zf:
        names = set(zf.namelist())
        assert {"index.html", "site_config.json", "start_site.py", "nginx.conf.example", "DEPLOY_README.md"}.issubset(names)
        snap = json.loads(zf.read("site_config.json").decode("utf-8"))
        assert snap["site"]["code"] == "site_test_gen_v22"
        assert snap["config"]["theme"] == "gov_red_gold"

    # 4.5 校验含离线静态运行时打包 ZIP
    r_pkg_rt = client.post(f"/api/web-sites/{sid}/package?include_runtime=1")
    assert r_pkg_rt.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_pkg_rt.content)) as zf_rt:
        rt_names = set(zf_rt.namelist())
        assert "static/css/app.css" in rt_names and "static/js/screen_runtime.js" in rt_names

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
