"""v22.0 Web 场景建站与一键打包发布 API 路由。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from backend.config import get_default_scene_code
from backend.services.web_site_service import (
    build_web_site_package_zip,
    clone_web_site,
    create_web_site,
    delete_web_site,
    generate_site_from_scene,
    get_scene_templates,
    get_web_site,
    get_web_site_presets,
    list_web_sites,
    publish_web_site,
    update_web_site,
)

web_site_router = APIRouter(prefix="/web-sites", tags=["Web 场景建站与发布"])


class WebSiteCreateBody(BaseModel):
    name: str = ""
    code: str = ""
    scene_code: str = Field(default_factory=get_default_scene_code)
    description: str = ""
    status: str = "draft"
    config: dict[str, Any] | None = None


class WebSiteUpdateBody(BaseModel):
    name: str | None = None
    scene_code: str | None = None
    description: str | None = None
    config: dict[str, Any] | None = None


class WebSiteGenerateBody(BaseModel):
    scene_code: str = Field(default_factory=get_default_scene_code)
    name: str = ""
    overwrite_code: str = ""
    layout: str = ""
    theme: str = ""
    subtitle: str = ""
    logo_preset: str = ""
    logo_url: str = ""
    include_portal_home: bool = False


class WebSiteCloneBody(BaseModel):
    name: str = ""
    code: str = ""


class WebSitePublishBody(BaseModel):
    publish: bool = True


@web_site_router.get("/presets")
def api_web_site_presets() -> dict[str, Any]:
    return get_web_site_presets()


@web_site_router.get("/scene-templates")
def api_web_scene_templates() -> dict[str, Any]:
    return {"items": get_scene_templates()}


@web_site_router.get("")
def api_list_web_sites(scene_code: str = Query(default="")) -> dict[str, Any]:
    return {"items": list_web_sites(scene_code=scene_code)}


@web_site_router.post("")
def api_create_web_site(body: WebSiteCreateBody) -> dict[str, Any]:
    return create_web_site(body.model_dump())


@web_site_router.post("/generate-from-scene")
def api_generate_web_site_from_scene(body: WebSiteGenerateBody) -> dict[str, Any]:
    return generate_site_from_scene(
        body.scene_code,
        name=body.name,
        overwrite_code=body.overwrite_code,
        layout=body.layout,
        theme=body.theme,
        subtitle=body.subtitle,
        logo_preset=body.logo_preset,
        logo_url=body.logo_url,
        include_portal_home=body.include_portal_home,
    )


@web_site_router.post("/{site_id}/clone")
def api_clone_web_site(site_id: int, body: WebSiteCloneBody = WebSiteCloneBody()) -> dict[str, Any]:
    item = clone_web_site(site_id, new_name=body.name, new_code=body.code)
    if not item:
        raise HTTPException(status_code=404, detail="Web 站点不存在")
    return item


@web_site_router.get("/{site_id}")
def api_get_web_site(site_id: int) -> dict[str, Any]:
    item = get_web_site(site_id)
    if not item:
        raise HTTPException(status_code=404, detail="Web 站点不存在")
    return item


@web_site_router.put("/{site_id}")
def api_update_web_site(site_id: int, body: WebSiteUpdateBody) -> dict[str, Any]:
    item = update_web_site(site_id, body.model_dump(exclude_unset=True))
    if not item:
        raise HTTPException(status_code=404, detail="Web 站点不存在")
    return item


@web_site_router.delete("/{site_id}")
def api_delete_web_site(site_id: int) -> dict[str, Any]:
    if not delete_web_site(site_id):
        raise HTTPException(status_code=404, detail="Web 站点不存在")
    return {"ok": True, "id": site_id}


@web_site_router.post("/{site_id}/publish")
def api_publish_web_site(site_id: int, body: WebSitePublishBody = WebSitePublishBody()) -> dict[str, Any]:
    item = publish_web_site(site_id, publish=body.publish)
    if not item:
        raise HTTPException(status_code=404, detail="Web 站点不存在")
    return item


@web_site_router.post("/{site_id}/package")
def api_package_web_site(
    site_id: int,
    include_runtime: int = Query(default=1),
    include_datasources: int = Query(default=1),
    include_sqlite_db: int = Query(default=1),
    include_api_configs: int = Query(default=0),
    include_secrets: int = Query(default=0),
) -> Response:
    from backend.services.auth_service import get_current_user_ctx, get_runtime_mode

    if (bool(include_secrets) or bool(include_api_configs)) and get_runtime_mode() == "prod":
        if str(get_current_user_ctx().get("role") or "") != "admin":
            raise HTTPException(status_code=403, detail="生产安全策略：仅管理员可导出含凭据或外部 API 配置的独立站点包")
    try:
        filename, data = build_web_site_package_zip(
            site_id,
            include_runtime=bool(include_runtime),
            include_datasources=bool(include_datasources),
            include_sqlite_db=bool(include_sqlite_db),
            include_api_configs=bool(include_api_configs),
            include_secrets=bool(include_secrets),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
