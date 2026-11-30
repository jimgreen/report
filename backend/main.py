"""Report V3.0 FastAPI 主应用装配入口（含 GZip 压缩与轻量后台定时调度器）。"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.api.routes import router as api_router
from backend.db import init_meta_db, init_sample_business_db
from backend.seed import seed_initial_data
from backend.services.auth_service import ensure_default_users, get_runtime_mode, verify_session
from backend.services.realtime_service import realtime_hub
from backend.services.scheduler_service import scheduler_loop

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


def bootstrap_storage() -> None:
    """确保 SQLite 元数据库、内置示例库、预置模板与默认账户已初始化。"""
    init_meta_db()
    init_sample_business_db()
    seed_initial_data()
    ensure_default_users()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    bootstrap_storage()
    stop_event = asyncio.Event()
    realtime_hub.set_loop(asyncio.get_running_loop())
    bg_task = asyncio.create_task(scheduler_loop(stop_event))
    rt_task = asyncio.create_task(realtime_hub.poll_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        bg_task.cancel()
        rt_task.cancel()
        for t in (bg_task, rt_task):
            try:
                await t
            except asyncio.CancelledError:
                pass


app = FastAPI(
    title="Report",
    description="基于 Python + SQLite3 的轻量化企业级报表、大屏与文档报告设计平台",
    version="6.0.0",
    lifespan=lifespan,
)

_PROD_PUBLIC_POST_SUFFIXES = ("/render", "/export", "/query", "/data", "/preview", "/verify", "/auth/login", "/realtime/notify")


@app.middleware("http")
async def prod_rbac_guard(request: Request, call_next):
    """在 REPORT_MODE=prod 生产模式下对全部非只读写接口强制校验 admin 角色；对前端页面与静态资源附加防缓存头。"""
    if get_runtime_mode() == "prod" and request.method in ("POST", "PUT", "DELETE") and request.url.path.startswith("/api/"):
        path = request.url.path
        if not any(path.endswith(sfx) for sfx in _PROD_PUBLIC_POST_SUFFIXES):
            token = (request.headers.get("authorization") or "").replace("Bearer ", "").strip()
            sess = verify_session(token)
            if not sess or sess.get("role") != "admin":
                return JSONResponse(status_code=403, content={"detail": "生产只读模式：仅管理员可执行修改操作"})
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
    return response


app.add_middleware(GZipMiddleware, minimum_size=500)
app.include_router(api_router)

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_index() -> FileResponse:
    return FileResponse(str(FRONTEND_DIR / "index.html"))
