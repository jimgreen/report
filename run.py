"""Report 轻量化独立启动入口（自动锚定当前目录，零外部路径依赖）。"""

from __future__ import annotations

import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import uvicorn


def main() -> None:
    """初始化配置并启动 FastAPI 服务。"""
    os.chdir(PROJECT_ROOT)
    host = os.environ.get("REPORT_HOST") or os.environ.get("THREPORT_HOST", "127.0.0.1")
    port = int(os.environ.get("REPORT_PORT") or os.environ.get("THREPORT_PORT", "18085"))
    reload_flag = (os.environ.get("REPORT_RELOAD") or os.environ.get("THREPORT_RELOAD", "0")) == "1"
    print(f"Report 启动中 -> http://{host}:{port} (root={PROJECT_ROOT})")
    uvicorn.run("backend.main:app", host=host, port=port, reload=reload_flag, limit_concurrency=256, backlog=2048)


if __name__ == "__main__":
    main()
