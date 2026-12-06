"""v20.0 核心扩展路由：时序高频采集（TDengine/InfluxDB/ClickHouse）、自然语言取数与建模草稿、边缘断网缓存与定时同步。"""

from __future__ import annotations

from typing import Any

import gzip
import json

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.config import get_default_scene_code
from backend.db import get_meta_conn
from backend.services.auth_service import decrypt_secret_value
from backend.services.edge_sync_service import (
    delete_edge_node,
    enqueue_edge_batch,
    get_edge_sync_overview,
    list_edge_nodes,
    list_edge_outbox,
    list_edge_sync_logs,
    list_hq_records,
    pull_hq_templates_to_edge,
    receive_hq_sync_batch,
    set_edge_network_mode,
    sync_edge_node_now,
    upsert_edge_node,
)
from backend.services.nl_modeling_service import generate_modeling_draft, nl_to_sql_query
from backend.services.tsdb_ingest_service import (
    build_tsdb_downsample_query,
    create_tsdb_job,
    delete_tsdb_job,
    get_tsdb_overview,
    ingest_batch_points,
    list_tsdb_jobs,
    materialize_tsdb_dataset,
    pull_tsdb_job_once,
    query_tsdb_samples,
    tsdb_ingest_manager,
    update_tsdb_job,
)

v20_router = APIRouter(tags=["TSDB / NL Modeling / Edge Sync"])


# ======================== 1. 时序数据库高频采集 API ========================


class TsdbJobPayload(BaseModel):
    code: str = Field(default="")
    name: str = Field(default="")
    engine: str = Field(default="tdengine")
    datasource_id: int = Field(default=0)
    source_target: str = Field(default="")
    tags: list[str] = Field(default_factory=list)
    metrics: list[str] = Field(default_factory=lambda: ["active_mw", "voltage_kv"])
    interval_ms: int = Field(default=2000)
    batch_size: int = Field(default=200)
    downsample_window: str = Field(default="1m")
    agg_fn: str = Field(default="avg")
    retention_hours: int = Field(default=72)
    enabled: bool = Field(default=False)


class TsdbIngestPayload(BaseModel):
    points: list[dict[str, Any]] = Field(default_factory=list)
    line_protocol: str = Field(default="")


class TsdbPullPayload(BaseModel):
    simulate_points: int = Field(default=0)


class TsdbBuildQueryPayload(BaseModel):
    engine: str = Field(default="tdengine")
    table: str = Field(default="telemetry")
    metric_fields: list[str] = Field(default_factory=lambda: ["active_mw", "voltage_kv"])
    time_col: str = Field(default="ts")
    window: str = Field(default="1m")
    agg_fn: str = Field(default="avg")
    start_expr: str = Field(default="-1h")
    limit: int = Field(default=500)


@v20_router.get("/tsdb/overview")
def api_tsdb_overview() -> dict[str, Any]:
    return get_tsdb_overview()


@v20_router.get("/tsdb/jobs")
def api_tsdb_list_jobs() -> list[dict[str, Any]]:
    return list_tsdb_jobs()


@v20_router.post("/tsdb/jobs")
def api_tsdb_create_job(payload: TsdbJobPayload) -> dict[str, Any]:
    try:
        return create_tsdb_job(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.put("/tsdb/jobs/{job_id}")
def api_tsdb_update_job(job_id: int, payload: TsdbJobPayload) -> dict[str, Any]:
    try:
        return update_tsdb_job(job_id, payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.delete("/tsdb/jobs/{job_id}")
def api_tsdb_delete_job(job_id: int) -> dict[str, Any]:
    try:
        return delete_tsdb_job(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/tsdb/jobs/{job_id}/start")
def api_tsdb_start_job(job_id: int) -> dict[str, Any]:
    try:
        return tsdb_ingest_manager.start_job(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/tsdb/jobs/{job_id}/stop")
def api_tsdb_stop_job(job_id: int) -> dict[str, Any]:
    try:
        return tsdb_ingest_manager.stop_job(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/tsdb/jobs/{job_id}/pull")
def api_tsdb_pull_job(job_id: int, payload: TsdbPullPayload | None = None) -> dict[str, Any]:
    try:
        sim = payload.simulate_points if payload else 0
        return pull_tsdb_job_once(job_id, simulate_points=sim)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"时序采集失败: {exc}") from exc


@v20_router.post("/tsdb/jobs/{job_code}/ingest")
def api_tsdb_ingest_points(job_code: str, payload: TsdbIngestPayload) -> dict[str, Any]:
    try:
        return ingest_batch_points(job_code, payload.points, line_protocol=payload.line_protocol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.get("/tsdb/jobs/{job_code}/samples")
def api_tsdb_samples(
    job_code: str,
    window: str = Query(default="raw"),
    agg: str = Query(default="avg"),
    device_id: str = Query(default=""),
    metric: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=5000),
) -> dict[str, Any]:
    return query_tsdb_samples(job_code, window=window, agg=agg, device_id=device_id, metric=metric, limit=limit)


@v20_router.post("/tsdb/jobs/{job_id}/materialize")
def api_tsdb_materialize(job_id: int, mode: str = Query(default="pivot", pattern="^(pivot|long)$")) -> dict[str, Any]:
    try:
        return materialize_tsdb_dataset(job_id, mode=mode)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/tsdb/build-query")
def api_tsdb_build_query(payload: TsdbBuildQueryPayload) -> dict[str, Any]:
    try:
        q = build_tsdb_downsample_query(
            payload.engine,
            payload.table,
            payload.metric_fields,
            time_col=payload.time_col,
            window=payload.window,
            agg_fn=payload.agg_fn,
            start_expr=payload.start_expr,
            limit=payload.limit,
        )
        return {"ok": True, "engine": payload.engine, "query": q}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ======================== 2. 自然语言取数与辅助草稿生成 API ========================


class NlQueryPayload(BaseModel):
    question: str = Field(..., min_length=1)
    datasource_id: int | None = Field(default=None)
    limit: int = Field(default=200, ge=1, le=2000)


class NlDraftPayload(BaseModel):
    prompt: str = Field(..., min_length=1)
    datasource_id: int | None = Field(default=None)
    sql: str | None = Field(default=None)
    targets: list[str] = Field(default_factory=lambda: ["dataset", "report", "dashboard", "document"])
    scene_code: str = Field(default_factory=get_default_scene_code)
    save: bool = Field(default=False)


@v20_router.post("/nl/query")
def api_nl_query(payload: NlQueryPayload) -> dict[str, Any]:
    try:
        return nl_to_sql_query(payload.question, datasource_id=payload.datasource_id, limit=payload.limit)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"自然语言取数执行失败: {exc}") from exc


@v20_router.post("/nl/draft")
def api_nl_draft(payload: NlDraftPayload) -> dict[str, Any]:
    try:
        return generate_modeling_draft(
            payload.prompt,
            datasource_id=payload.datasource_id,
            sql=payload.sql,
            targets=payload.targets,
            scene_code=payload.scene_code,
            save=payload.save,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"辅助建模草稿生成失败: {exc}") from exc


# ======================== 3. 边缘站区断网缓存与定时同步 API ========================


class EdgeNodePayload(BaseModel):
    node_code: str = Field(default="")
    node_name: str = Field(default="")
    region: str = Field(default="")
    hq_endpoint: str = Field(default="local://hq")
    auth_token: str = Field(default="")
    sync_tables: list[str] = Field(default_factory=list)
    cron_expr: str = Field(default="*/5 * * * *")
    conflict_policy: str = Field(default="lww")
    batch_limit: int = Field(default=200)
    network_mode: str = Field(default="online")


class EdgeNetworkModePayload(BaseModel):
    network_mode: str = Field(default="online")


class EdgeEnqueuePayload(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)


class EdgeHqReceivePayload(BaseModel):
    node_code: str
    batch_id: str
    conflict_policy: str = Field(default="lww")
    records: list[dict[str, Any]] = Field(default_factory=list)


@v20_router.get("/edge-sync/overview")
def api_edge_overview() -> dict[str, Any]:
    return get_edge_sync_overview()


@v20_router.get("/edge-sync/nodes")
def api_edge_list_nodes() -> list[dict[str, Any]]:
    return list_edge_nodes()


@v20_router.post("/edge-sync/nodes")
def api_edge_create_node(payload: EdgeNodePayload) -> dict[str, Any]:
    try:
        return upsert_edge_node(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.put("/edge-sync/nodes/{node_code}")
def api_edge_update_node(node_code: str, payload: EdgeNodePayload) -> dict[str, Any]:
    try:
        return upsert_edge_node(payload.model_dump(), node_code=node_code)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.delete("/edge-sync/nodes/{node_code}")
def api_edge_delete_node(node_code: str) -> dict[str, Any]:
    try:
        return delete_edge_node(node_code)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/edge-sync/nodes/{node_code}/network")
def api_edge_network_mode(node_code: str, payload: EdgeNetworkModePayload) -> dict[str, Any]:
    try:
        return set_edge_network_mode(node_code, payload.network_mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.post("/edge-sync/nodes/{node_code}/enqueue")
def api_edge_enqueue(node_code: str, payload: EdgeEnqueuePayload) -> dict[str, Any]:
    try:
        return enqueue_edge_batch(node_code, payload.items)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@v20_router.post("/edge-sync/nodes/{node_code}/sync")
def api_edge_sync_now(node_code: str) -> dict[str, Any]:
    try:
        return sync_edge_node_now(node_code, respect_backoff=False)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.get("/edge-sync/outbox")
def api_edge_outbox(
    node_code: str = Query(default=""),
    status: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=1000),
) -> list[dict[str, Any]]:
    return list_edge_outbox(node_code=node_code, status=status, limit=limit)


@v20_router.get("/edge-sync/logs")
def api_edge_logs(
    node_code: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=500),
) -> list[dict[str, Any]]:
    return list_edge_sync_logs(node_code=node_code, limit=limit)


@v20_router.get("/edge-sync/hq-records")
def api_edge_hq_records(
    node_code: str = Query(default=""),
    table_name: str = Query(default=""),
    limit: int = Query(default=200, ge=1, le=1000),
) -> list[dict[str, Any]]:
    return list_hq_records(node_code=node_code, table_name=table_name, limit=limit)


@v20_router.post("/edge-sync/nodes/{node_code}/pull-templates")
def api_edge_pull_templates(node_code: str) -> dict[str, Any]:
    try:
        return pull_hq_templates_to_edge(node_code)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@v20_router.post("/edge-sync/hq-receive")
async def api_edge_hq_receive(
    request: Request,
    x_edge_token: str | None = Header(default=None),
) -> dict[str, Any]:
    import asyncio
    import hmac
    import zlib
    from backend.services.auth_service import get_runtime_mode

    raw_body = await request.body()
    max_body = 10 * 1024 * 1024
    if len(raw_body) > max_body:
        raise HTTPException(status_code=413, detail="边缘同步请求体超过 10MB 上限")
    if (request.headers.get("content-encoding") or "").lower() == "gzip":
        try:
            def _safe_gunzip(data_b: bytes) -> bytes:
                dc = zlib.decompressobj(16 + zlib.MAX_WBITS)
                out = dc.decompress(data_b, max_body + 1)
                if len(out) > max_body or dc.unconsumed_tail:
                    raise ValueError("解压体积超过 10MB 上限")
                return out

            raw_body = await asyncio.to_thread(_safe_gunzip, raw_body)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"GZip 解压失败: {exc}") from exc
    try:
        data = json.loads(raw_body.decode("utf-8"))
        payload = EdgeHqReceivePayload(**data)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"请求体解析失败: {exc}") from exc

    def _verify_and_receive() -> dict[str, Any]:
        with get_meta_conn() as conn:
            node = conn.execute("SELECT auth_token_enc FROM edge_sync_nodes WHERE node_code = ?", (payload.node_code,)).fetchone()
        if get_runtime_mode() == "prod":
            if not node or not str(node["auth_token_enc"] or "").strip():
                raise HTTPException(status_code=403, detail="生产模式要求已注册边缘节点并配置鉴权令牌")
        if node and str(node["auth_token_enc"] or "").strip():
            expected = decrypt_secret_value(str(node["auth_token_enc"]))
            if not x_edge_token or not hmac.compare_digest(x_edge_token.strip(), expected):
                raise HTTPException(status_code=403, detail="边缘同步令牌校验失败")
        return receive_hq_sync_batch(
            payload.node_code,
            payload.batch_id,
            payload.records,
            conflict_policy=payload.conflict_policy,
        )

    return await asyncio.to_thread(_verify_and_receive)
