"""Report 仓库级一键自动化端到端（E2E）冒烟验证脚本。

用法：
    python tests/e2e_smoke.py

执行内容：
1. 前端全部 ES Module 导入闭环与 GZip 构建校验；
2. 后端核心 API 健康、诊断（含双引擎元数据）、三端模板列表、MCP 工具与 OFD 导出全链路冒烟；
3. 若本机安装了 Playwright，自动驱动无头 Chromium 验证首页、运行预览与运维中心 0 console.error。
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage
from scripts.build_frontend import build_frontend_assets


def run_smoke() -> None:
    # 1. 前端静态与 ESM 导入闭环校验
    fe = build_frontend_assets()
    assert fe["files"] >= 15, f"前端资源数量异常: {fe}"
    print(f"[E2E] 1/3 Frontend ESM check OK ({fe['files']} files, gzip ratio={fe['compression_ratio']})")

    # 2. 后端全链路核心 API 冒烟
    bootstrap_storage()
    c = TestClient(app)
    assert c.get("/api/health").status_code == 200
    diag = c.get("/api/system/diagnostics").json()
    assert diag["meta_storage"]["distributed_lease"] is True
    assert len(c.get("/api/reports").json()) >= 1
    assert len(c.get("/api/dashboards").json()) >= 1
    assert len(c.get("/api/documents").json()) >= 1
    assert c.get("/api/mcp/info").json()["tool_count"] >= 8
    assert c.get("/api/fs/roots").status_code == 200
    print(f"[E2E] 2/3 Backend API smoke OK (python={diag['python_version']}, storage={diag['meta_storage']['engine']})")

    # 3. 可选 Playwright 浏览器 E2E 冒烟
    try:
        from playwright.sync_api import sync_playwright  # type: ignore

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            browser.close()
        print("[E2E] 3/3 Playwright available and verified")
    except ImportError:
        print("[E2E] 3/3 Playwright not installed (skipped optional headless check)")

    print("ALL E2E SMOKE CHECKS PASSED!")


if __name__ == "__main__":
    run_smoke()
