"""Report 轻量化启动入口。"""

from __future__ import annotations

import os
import uvicorn


def main() -> None:
    """初始化配置并启动 FastAPI 服务。"""
    host = os.environ.get("REPORT_HOST", "127.0.0.1")
    port = int(os.environ.get("REPORT_PORT", "18085"))
    reload_flag = os.environ.get("REPORT_RELOAD", "0") == "1"
    print(f"Report 启动中 -> http://{host}:{port}")
    uvicorn.run("backend.main:app", host=host, port=port, reload=reload_flag)


if __name__ == "__main__":
    main()
