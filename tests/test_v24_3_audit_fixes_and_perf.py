"""v24.3 全链路深度体检修复与性能代际提速专项回归测试。"""

from __future__ import annotations

import base64
import io
import re
import subprocess
import threading
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import get_meta_conn
from backend.main import app
from backend.seed import SEED_ALL_VERSION, seed_initial_data
from backend.services import datasource_service
from backend.services.document_export import export_document_to_html, format_page_num
from backend.services.mcp_server import _WIDGET_CATALOG_GROUPS
from backend.services.ofd_export import export_document_to_ofd
from backend.services.web_site_service import build_web_site_package_zip, get_web_site_by_code, render_published_site_html

ROOT = Path(__file__).resolve().parents[1]


def _make_tiny_png_b64() -> str:
    from PIL import Image

    im = Image.new("RGB", (120, 80), (14, 30, 56))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _check_inline_scripts_with_node(html_text: str, label: str) -> None:
    matches = re.findall(r"<script([^>]*)>(.*?)</script>", html_text, re.S | re.I)
    checked = 0
    for attrs, body in matches:
        if re.search(r"\bsrc\s*=", attrs, re.I):
            continue
        code = body.strip()
        if not code:
            continue
        is_mod = bool(re.search(r'type\s*=\s*["\']module["\']', attrs, re.I))
        cmd = ["node", "--input-type=module", "--check", "-"] if is_mod else ["node", "--check", "-"]
        proc = subprocess.run(cmd, input=code, text=True, capture_output=True, encoding="utf-8", timeout=15)
        assert proc.returncode == 0, f"{label} inline JS syntax error (module={is_mod}): {proc.stderr}"
        checked += 1
    assert checked >= 1


def test_v24_3_website_html_and_zip_inline_js_node_check_and_safety():
    """快速建站独立运行页与离线 ZIP index.html 的内联 JS 必须 100% 通过 node --check 且具备防截断与顶栏搜索/探活。"""
    seed_initial_data()
    site = get_web_site_by_code("site_power_grid")
    assert site is not None
    html_live = render_published_site_html(site)
    assert "wsGlobalSearchBtn" in html_live
    assert "wsLiveModeBadge" in html_live
    assert "id=\"wsCustomCss\"" in html_live

    _check_inline_scripts_with_node(html_live, "Live site")

    _fname, zip_bytes = build_web_site_package_zip(site["id"], include_runtime=True)
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        idx_html = zf.read("index.html").decode("utf-8")
    _check_inline_scripts_with_node(idx_html, "ZIP index.html")


def test_v24_3_ai_copilot_image_dispatch_non_screen_no_typeerror():
    """AI 主对话带图生成表单/文档不得因未 await 异步端点而抛 TypeError。"""
    client = TestClient(app)
    img_b64 = _make_tiny_png_b64()
    resp = client.post(
        "/api/ai/copilot",
        json={
            "prompt": "请根据这张截图生成一份月度统计表单报表",
            "context": {"active_view": "sheetDesigner", "active_scene": "power_grid"},
            "image_base64": img_b64,
            "session_id": "test_v24_3_img_sheet",
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data.get("reply") or data.get("actions") is not None


def test_v24_3_mcp_widget_catalog_126_full_coverage():
    """MCP 组件目录必须 100% 覆盖前端 UNIVERSAL_WIDGET_LIBRARY 的全部 126 种组件。"""
    wl = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    m = re.search(r"export const UNIVERSAL_WIDGET_LIBRARY\s*=\s*\[(.*?)\];", wl, re.S)
    assert m is not None
    fe_types = set(re.findall(r'type:\s*"([a-zA-Z0-9_]+)"', m.group(1)))
    mcp_types = {it["type"] for g in _WIDGET_CATALOG_GROUPS for it in g["items"]}
    missing = fe_types - mcp_types
    assert len(fe_types) >= 126
    assert not missing, f"MCP catalog missing widgets: {sorted(missing)}"


def test_v24_3_page_num_format_across_html_and_ofd():
    """页码格式函数与 HTML/OFD 导出必须一致支持 roman / chinese / dash。"""
    assert format_page_num(4, "roman") == "IV"
    assert format_page_num(4, "lowerRoman") == "iv"
    assert format_page_num(12, "chinese") == "十二"
    assert format_page_num(3, "dash") == "- 3 -"

    rendered = {
        "title": "页码格式验证文档",
        "page": {
            "paper": "A4",
            "showHeader": True,
            "showFooter": True,
            "headerText": "测试页眉",
            "footerText": "第 &P 页 / 共 &N 页",
            "pageNumberStart": 3,
            "pageNumFormat": "roman",
        },
        "blocks": [{"type": "paragraph", "text": "正文段落内容"}],
    }
    html_out = export_document_to_html(rendered, title="页码格式验证文档").decode("utf-8")
    assert "第 III 页" in html_out

    ofd_bytes = export_document_to_ofd(rendered, rendered, title="页码格式验证文档")
    with zipfile.ZipFile(io.BytesIO(ofd_bytes), "r") as zf:
        content_xml = zf.read("Doc_0/Pages/Page_0/Content.xml").decode("utf-8")
    assert "III" in content_xml


def test_v24_3_sqlite_conn_pool_and_dead_thread_cleanup():
    """短命线程使用 get_meta_conn() 退出后，新线程调用应自动清理死线程连接，且数据集并发池持久化复用。"""
    ds_map, _errs = datasource_service.execute_datasets_parallel(["kpi_monthly", "region_summary"], {}, limit=5)
    assert "kpi_monthly" in ds_map and "region_summary" in ds_map
    assert getattr(datasource_service, "_DATASET_EXECUTOR", None) is not None

    def _worker():
        with get_meta_conn() as c:
            c.execute("SELECT 1").fetchone()

    threads = [threading.Thread(target=_worker) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    # 触发一个新线程获取连接，自动清理上述 6 个已退出线程的死连接
    t_clean = threading.Thread(target=_worker)
    t_clean.start()
    t_clean.join()
    tid_map = getattr(get_meta_conn, "_tid_conns", {})
    alive_tids = {t.ident for t in threading.enumerate()}
    dead_left = [tid for tid in list(tid_map.keys()) if tid not in alive_tids]
    assert len(dead_left) <= 1, f"Found leaked dead-thread SQLite connections: {dead_left}"


def test_v24_3_static_vendor_cache_and_seed_version_gate():
    """静态 vendor 资源返回长效缓存头，seed_initial_data 写入版本门控且幂等快速返回。"""
    seed_initial_data()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT value_json FROM system_settings WHERE key = 'seed_all_ver'").fetchone()
    assert row is not None and row["value_json"] == SEED_ALL_VERSION

    client = TestClient(app)
    resp = client.get("/static/vendor/echarts.min.js")
    assert resp.status_code == 200
    cc = resp.headers.get("cache-control", "")
    assert "max-age=604800" in cc and "immutable" in cc


def test_v24_3_frontend_critical_fixes_regression_guards():
    """前端关键 P0/P1 修复防回退源码门禁断言。"""
    sheet_js = (ROOT / "frontend" / "js" / "designer_sheet.js").read_text(encoding="utf-8")
    assert "_formatPreviewVal(" not in sheet_js
    assert "confirmDanger(`确认删除工作表" not in sheet_js
    assert "sortSelection(asc = true, keepHeader = false, sortColIdx = null)" in sheet_js

    doc_js = (ROOT / "frontend" / "js" / "designer_doc.js").read_text(encoding="utf-8")
    assert "_pickFormatBrush" not in doc_js
    assert "_applyFormatBrushToTarget" not in doc_js
    assert "this._captureFormatBrush" in doc_js
    assert "await confirmDanger(" not in doc_js

    scr_js = (ROOT / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    assert '"viz_hls_video"' in scr_js
    assert "this._renderWireOverlay?.(canvas);" in scr_js

    wl_js = (ROOT / "frontend" / "js" / "widget_library.js").read_text(encoding="utf-8")
    assert 'it.group !== "viz_pro"' in wl_js

    rt_js = (ROOT / "frontend" / "js" / "screen_runtime.js").read_text(encoding="utf-8")
    assert "this._disposed = true;" in rt_js
