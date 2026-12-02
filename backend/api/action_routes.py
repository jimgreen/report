"""v18.0 Qt Signal-Slot 受控动作执行、受控指令库、数据库值修改与 Web 消息 SSE 路由。"""

from __future__ import annotations

import json
import queue
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.services.action_service import (
    delete_action_command,
    execute_action_command,
    execute_db_mutate,
    get_action_job,
    list_action_commands,
    list_action_jobs,
    send_web_message,
    upsert_action_command,
    web_message_hub,
)
from backend.services.auth_service import get_current_user_ctx

action_router = APIRouter(prefix="/actions", tags=["actions"])


class ActionCommandPayload(BaseModel):
    code: str = Field(..., min_length=2, max_length=64)
    name: str = Field(..., min_length=1, max_length=120)
    kind: str = Field(default="python", pattern="^(python|http|sql|shell)$")
    template: str = Field(default="", max_length=8000)
    params_schema: list[dict[str, Any]] = Field(default_factory=list)
    timeout_sec: int = Field(default=15, ge=1, le=120)
    allow_async: bool = True
    enabled: bool = True
    description: str = Field(default="", max_length=400)


class ExecCommandPayload(BaseModel):
    command_code: str = Field(..., min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    mode: str = Field(default="sync", pattern="^(sync|async)$")
    trigger_source: str = Field(default="", max_length=120)


class DbMutatePayload(BaseModel):
    datasource_id: int | None = Field(default=None, ge=1)
    table_name: str = Field(..., min_length=1, max_length=64)
    mode: str = Field(default="update", pattern="^(update|insert)$")
    set_values: dict[str, Any] = Field(default_factory=dict)
    where_values: dict[str, Any] = Field(default_factory=dict)


class WebMessagePayload(BaseModel):
    channel: str = Field(default="broadcast", pattern="^(broadcast|webhook|toast)$")
    target: str = Field(default="", max_length=500)
    title: str = Field(default="大屏联动消息", max_length=120)
    content: str = Field(default="", max_length=2000)
    level: str = Field(default="info", max_length=20)
    source: str = Field(default="", max_length=120)
    payload: dict[str, Any] = Field(default_factory=dict)


@action_router.get("/commands")
def api_list_action_commands(only_enabled: bool = Query(default=False)) -> dict[str, Any]:
    return {"items": list_action_commands(only_enabled=only_enabled)}


@action_router.post("/commands")
def api_create_action_command(payload: ActionCommandPayload) -> dict[str, Any]:
    try:
        item = upsert_action_command(payload.model_dump())
        return {"ok": True, "item": item}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@action_router.put("/commands/{cmd_id}")
def api_update_action_command(cmd_id: int, payload: ActionCommandPayload) -> dict[str, Any]:
    try:
        item = upsert_action_command(payload.model_dump(), cmd_id=cmd_id)
        return {"ok": True, "item": item}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@action_router.delete("/commands/{cmd_id}")
def api_delete_action_command(cmd_id: int) -> dict[str, Any]:
    if not delete_action_command(cmd_id):
        raise HTTPException(status_code=404, detail="受控指令不存在")
    return {"ok": True}


@action_router.post("/exec-command")
def api_exec_action_command(payload: ExecCommandPayload) -> dict[str, Any]:
    user = get_current_user_ctx()
    try:
        return execute_action_command(
            payload.command_code,
            payload.params,
            mode=payload.mode,
            trigger_source=payload.trigger_source,
            operator=str(user.get("username") or "system"),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@action_router.get("/jobs")
def api_list_action_jobs(limit: int = Query(default=40, ge=1, le=200)) -> dict[str, Any]:
    return {"items": list_action_jobs(limit=limit)}


@action_router.get("/jobs/{job_uid}")
def api_get_action_job(job_uid: str) -> dict[str, Any]:
    job = get_action_job(job_uid)
    if not job:
        raise HTTPException(status_code=404, detail=f"任务 {job_uid} 不存在")
    return {"ok": True, "job": job}


@action_router.post("/db-mutate")
def api_exec_db_mutate(payload: DbMutatePayload) -> dict[str, Any]:
    user = get_current_user_ctx()
    try:
        return execute_db_mutate(
            payload.table_name,
            payload.set_values,
            payload.where_values,
            datasource_id=payload.datasource_id,
            mode=payload.mode,
            operator=str(user.get("username") or "system"),
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@action_router.post("/web-message")
def api_send_web_message(payload: WebMessagePayload) -> dict[str, Any]:
    user = get_current_user_ctx()
    try:
        return send_web_message(
            channel=payload.channel,
            target=payload.target,
            title=payload.title,
            content=payload.content,
            level=payload.level,
            source=payload.source,
            payload=payload.payload,
            operator=str(user.get("username") or "system"),
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@action_router.get("/messages/stream")
def api_stream_web_messages() -> StreamingResponse:
    """站内实时 Web 消息 SSE 推送流（供交互式大屏自动接收广播与异步指令回执）。"""
    q = web_message_hub.subscribe()

    def _gen():
        try:
            yield f"event: ready\ndata: {json.dumps({'ok': True}, ensure_ascii=False)}\n\n"
            while True:
                try:
                    msg = q.get(timeout=20.0)
                    yield f"event: message\ndata: {json.dumps(msg, ensure_ascii=False)}\n\n"
                except queue.Empty:
                    yield ": keepalive\n\n"
        finally:
            web_message_hub.unsubscribe(q)

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
