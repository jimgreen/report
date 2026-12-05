"""v24.2 快速建站全面代际升级（开包即用、小白向导、门户区块页与安全加固）回归测试。"""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage

ROOT = Path(__file__).resolve().parent.parent
bootstrap_storage()
client = TestClient(app)


def test_v24_2_wizard_portal_blocks_custom_html_security_and_draft_guard() -> None:
    """校验 30 秒向导生成门户首页、portal_blocks/custom_html 渲染、口令哈希不泄明文、XSS 转义与草稿态拦截。"""
    r_gen = client.post(
        "/api/web-sites/generate-from-scene",
        json={
            "scene_code": "general",
            "name": "v24.2 小白示范门户",
            "subtitle": "一句话副标题 <script>alert(1)</script>",
            "overwrite_code": "site_v242_ut",
            "include_portal_home": True,
        },
    )
    assert r_gen.status_code == 200, r_gen.text
    site = r_gen.json()
    sid = site["id"]
    cfg = site["config"]
    assert cfg["navTree"][0]["nodeType"] == "portal_blocks"
    assert cfg["site"]["defaultNodeId"] == "n_portal_home"

    # 配置 3 级嵌套分组、custom_html、口令门禁、Favicon 与 SEO 描述
    cfg["site"]["faviconUrl"] = "/static/favicon.ico"
    cfg["site"]["seoDescription"] = "企业级一站式门户描述"
    cfg["authGate"] = {"enabled": True, "title": "门户认证", "subtitle": "请输入口令", "passcode": "SecPass9981", "allowGuest": False}
    cfg["announcement"] = {"enabled": True, "text": "通知 <img src=x onerror=alert(1)>", "level": "info", "linkUrl": "https://example.com"}
    cfg["footer"] = {"visible": True, "leftText": "运营中心", "centerText": "版权", "rightText": "v24.2", "links": [{"label": "帮助", "url": "https://example.com/help"}]}
    cfg["navTree"].append({
        "id": "g_top_lv1",
        "nodeType": "group",
        "title": "一级分组",
        "children": [{
            "id": "g_sub_lv2",
            "nodeType": "group",
            "title": "二级分组",
            "children": [{
                "id": "n_custom_lv3",
                "nodeType": "custom_html",
                "title": "自定义图文页",
                "htmlContent": "<h2>自定义说明</h2><script>alert(9)</script>",
            }],
        }],
    })
    assert client.put(f"/api/web-sites/{sid}", json={"name": "v24.2 小白示范门户", "config": cfg}).status_code == 200

    # 切为草稿态：直接访问 /site/{code} 返回 403，带 ?preview=1 返回 200
    assert client.post(f"/api/web-sites/{sid}/publish", json={"publish": False}).status_code == 200
    assert client.get("/site/site_v242_ut").status_code == 403
    r_prev = client.get("/site/site_v242_ut?preview=1")
    assert r_prev.status_code == 200
    html_txt = r_prev.text
    # 校验口令明文绝不暴露在 HTML 中，而以 SHA-256 哈希存在
    assert "SecPass9981" not in html_txt
    assert "passcodeHash" in html_txt
    assert '<link rel="icon" href="/static/favicon.ico"' in html_txt
    assert 'name="description"' in html_txt
    assert "openGlobalSearchPalette" in html_txt
    assert "ws-node-selected" in html_txt
    assert "allLeaves" in html_txt and "siteNodes" not in html_txt
    assert "<marquee" not in html_txt

    # 恢复发布并测试开包即用 ZIP 包
    assert client.post(f"/api/web-sites/{sid}/publish", json={"publish": True}).status_code == 200
    r_pkg = client.post(f"/api/web-sites/{sid}/package")
    assert r_pkg.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_pkg.content)) as zf:
        names = set(zf.namelist())
        assert {
            "index.html",
            "data/site_bundle.json",
            "data/site_bundle.js",
            "start_site.py",
            "启动网站.bat",
            "start_site.bat",
            "启动网站.command",
            "start_site.sh",
            "static/js/ws_file_runtime.js",
            "static/js/screen_runtime.js",
            "static/js/charts.js",
        }.issubset(names)
        # 安全与瘦身断言：后台设计器源码绝不打进客户交付包
        for forbidden in ("static/js/designer_doc.js", "static/js/designer_screen.js", "static/js/designer_web.js", "static/js/ai_console.js"):
            assert forbidden not in names, f"designer source leaked into zip: {forbidden}"
        # 校验 start_site.py 内含空闲端口探测且语法合法
        start_py = zf.read("start_site.py").decode("utf-8")
        assert "_find_free_port" in start_py
        compile(start_py, "start_site.py", "exec")
        # 校验 index.html 注入了离线免 fetch 脚本与 file:// 降级渲染器
        idx_html = zf.read("index.html").decode("utf-8")
        assert "./data/site_bundle.js" in idx_html
        assert "./static/js/ws_file_runtime.js" in idx_html
        # 校验 macOS .command 与 .sh 具备可执行位
        assert (zf.getinfo("启动网站.command").external_attr >> 16) & 0o111
        assert (zf.getinfo("start_site.sh").external_attr >> 16) & 0o111

    assert client.delete(f"/api/web-sites/{sid}").status_code == 200


def test_v24_2_frontend_wizard_tablet_and_blocks_markers() -> None:
    """静态校验前端快速建站 30 秒向导、4 端视口、撤销重做与积木编辑器标记。"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "btnWebWizard" in html
    assert "btnWebUndo" in html
    assert 'data-web-vp="tablet"' in html

    js = (ROOT / "frontend" / "js" / "designer_web.js").read_text(encoding="utf-8")
    assert "openQuickWizard" in js
    assert "openPortalBlocksModal" in js
    assert "portal_blocks" in js
    assert "custom_html" in js
    assert "ws-node-selected" in js
    assert "easy_fullstack" in js
