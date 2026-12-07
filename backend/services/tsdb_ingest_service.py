"""时序数据库（TDengine / InfluxDB / ClickHouse）高频采集接入、降采样查询与物化数据集引擎。"""

from __future__ import annotations

import asyncio
import json
import math
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from backend.db import (
    get_meta_conn,
    get_tsdb_cache_conn,
    get_tsdb_cache_db_path,
    init_tsdb_cache_db,
    now_iso,
)
from backend.services.auth_service import decrypt_sensitive_config
from backend.services.datasource_service import (
    _clickhouse_http_query,
    _execute_influxdb_query,
    _execute_tdengine_query,
)
from backend.services.realtime_service import realtime_hub

_LAST_PRUNE_MONO: dict[str, float] = {}

SUPPORTED_TSDB_ENGINES = ("tdengine", "influxdb", "clickhouse")
WINDOW_SECONDS: dict[str, int] = {
    "raw": 0,
    "1s": 1,
    "10s": 10,
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "1h": 3600,
}
CH_INTERVAL_MAP: dict[str, str] = {
    "1s": "1 SECOND",
    "10s": "10 SECOND",
    "1m": "1 MINUTE",
    "5m": "5 MINUTE",
    "15m": "15 MINUTE",
    "1h": "1 HOUR",
}
FLUX_AGG_MAP: dict[str, str] = {
    "avg": "mean",
    "max": "max",
    "min": "min",
    "sum": "sum",
    "last": "last",
}
SQL_AGG_MAP: dict[str, str] = {
    "avg": "AVG",
    "max": "MAX",
    "min": "MIN",
    "sum": "SUM",
    "last": "LAST",
}
_SAFE_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.\-]{0,96}$")


def _safe_ident(name: str, fallback: str = "metric") -> str:
    val = (name or "").strip()
    if val and _SAFE_IDENT_RE.match(val):
        return val
    return fallback


def build_tsdb_downsample_query(
    engine: str,
    table: str,
    metric_fields: list[str] | None = None,
    *,
    time_col: str = "ts",
    window: str = "1m",
    agg_fn: str = "avg",
    start_expr: str = "-1h",
    limit: int = 500,
) -> str:
    """为 TDengine / InfluxDB v2 / ClickHouse 生成标准只读降采样查询语句。"""
    eng = (engine or "tdengine").strip().lower()
    if eng not in SUPPORTED_TSDB_ENGINES:
        raise ValueError(f"不支持的时序引擎: {eng}")
    tbl = _safe_ident(table, "telemetry")
    tcol = _safe_ident(time_col, "ts")
    win = window if window in WINDOW_SECONDS else "1m"
    agg = agg_fn.lower() if agg_fn and agg_fn.lower() in SQL_AGG_MAP else "avg"
    lim = max(1, min(int(limit or 500), 10000))
    metrics = [_safe_ident(m, "val") for m in (metric_fields or ["active_power", "voltage"]) if str(m).strip()]
    if not metrics:
        metrics = ["val"]

    safe_start = str(start_expr or "-24h").strip()
    if not re.match(r"^-\d+[smhdwy]$", safe_start):
        safe_start = "-24h"
    start_expr = safe_start
    def _q_col(c: str) -> str:
        clean_c = re.sub(r"[^a-zA-Z0-9_]", "", str(c or ""))
        if not clean_c:
            return "`val`"
        if re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", clean_c):
            return clean_c
        return f"`{clean_c}`"

    if eng == "tdengine":
        sql_fn = SQL_AGG_MAP[agg]
        q_tcol = _q_col(tcol)
        if win == "raw":
            cols = ", ".join([q_tcol] + [_q_col(m) for m in metrics])
            return f"SELECT {cols} FROM {tbl} WHERE {q_tcol} >= NOW - {start_expr.lstrip('-')} ORDER BY {q_tcol} DESC LIMIT {lim}"
        sel = ", ".join(f"{sql_fn}({_q_col(m)}) AS {_q_col(m)}" for m in metrics)
        return (
            f"SELECT _wstart AS {q_tcol}, {sel} FROM {tbl} "
            f"WHERE {q_tcol} >= NOW - {start_expr.lstrip('-')} "
            f"INTERVAL({win}) FILL(PREV) ORDER BY {q_tcol} DESC LIMIT {lim}"
        )

    if eng == "influxdb":
        bucket = tbl.split(".", 1)[0] if "." in tbl else tbl
        meas = tbl.split(".", 1)[1] if "." in tbl else tbl
        flux_fn = FLUX_AGG_MAP[agg]
        field_filter = " or ".join(f'r._field == "{m}"' for m in metrics)
        lines = [
            f'from(bucket: "{bucket}")',
            f"  |> range(start: {start_expr})",
            f'  |> filter(fn: (r) => r._measurement == "{meas}" and ({field_filter}))',
        ]
        if win != "raw":
            lines.append(f"  |> aggregateWindow(every: {win}, fn: {flux_fn}, createEmpty: false)")
        lines.append(f"  |> limit(n: {lim})")
        return "\n".join(lines)

    # ClickHouse
    ch_fn = "argMax" if agg == "last" else SQL_AGG_MAP[agg].lower()
    q_tcol = _q_col(tcol)
    m_st = re.match(r"^-(\d+)([smhdwy])$", safe_start)
    ch_unit_map = {"s": "SECOND", "m": "MINUTE", "h": "HOUR", "d": "DAY", "w": "WEEK", "y": "YEAR"}
    ch_where = f"WHERE {q_tcol} >= now() - INTERVAL {m_st.group(1)} {ch_unit_map[m_st.group(2)]} " if m_st else ""
    if win == "raw":
        cols = ", ".join([q_tcol] + [_q_col(m) for m in metrics])
        return f"SELECT {cols} FROM {tbl} {ch_where}ORDER BY {q_tcol} DESC LIMIT {lim}"
    ch_iv = CH_INTERVAL_MAP.get(win, "1 MINUTE")
    if ch_fn == "argMax":
        sel = ", ".join(f"argMax({_q_col(m)}, {q_tcol}) AS {_q_col(m)}" for m in metrics)
    else:
        sel = ", ".join(f"{ch_fn}({_q_col(m)}) AS {_q_col(m)}" for m in metrics)
    return (
        f"SELECT toStartOfInterval({q_tcol}, INTERVAL {ch_iv}) AS bucket_ts, {sel} "
        f"FROM {tbl} {ch_where}GROUP BY bucket_ts ORDER BY bucket_ts DESC LIMIT {lim}"
    )


def _epoch_to_seconds(num: int) -> float:
    """精确区分纳秒(>=1e17) / 微秒(>=1e14) / 毫秒(>=1e11) / 秒。"""
    if num >= 10**17:
        return num / 1e9
    if num >= 10**14:
        return num / 1e6
    if num >= 10**11:
        return num / 1e3
    return float(num)


def _normalize_ts_str(raw_ts: Any, fallback: str) -> str:
    """将任意 ISO/UTC/epoch 时间戳规整为本地时区 YYYY-MM-DD HH:MM:SS 格式，确保排序与清理一致。"""
    s = str(raw_ts or "").strip()
    if not s:
        return fallback
    local_tz = datetime.now(timezone.utc).astimezone().tzinfo
    try:
        if s.isdigit():
            sec = _epoch_to_seconds(int(s))
            return datetime.fromtimestamp(sec, tz=local_tz).strftime("%Y-%m-%d %H:%M:%S")
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone(local_tz)
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return s[:19].replace("T", " ") if len(s) >= 19 else fallback


def parse_influx_line_protocol(text: str) -> list[dict[str, Any]]:
    """零依赖解析 InfluxDB Line Protocol 文本为标准测点列表。"""
    out: list[dict[str, Any]] = []
    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split(" ")
        if len(parts) < 2:
            continue
        head_parts = parts[0].split(",")
        measurement = head_parts[0]
        tags: dict[str, str] = {}
        for kv in head_parts[1:]:
            if "=" in kv:
                k, v = kv.split("=", 1)
                tags[k.strip()] = v.strip()
        device_id = tags.get("device_id") or tags.get("host") or tags.get("station") or measurement
        ts_iso = now_iso()
        if len(parts) >= 3 and parts[2].strip().isdigit():
            sec = _epoch_to_seconds(int(parts[2].strip()))
            ts_iso = datetime.fromtimestamp(sec, tz=timezone.utc).astimezone().replace(microsecond=0).strftime("%Y-%m-%d %H:%M:%S")
        for fkv in parts[1].split(","):
            if "=" not in fkv:
                continue
            fk, fv = fkv.split("=", 1)
            fv_s = fv.strip().rstrip("iIuU").strip('"')
            try:
                num_v = float(fv_s)
            except ValueError:
                continue
            out.append({
                "ts": ts_iso,
                "device_id": device_id,
                "metric": fk.strip(),
                "value": num_v,
                "quality": "good",
                "tags": tags,
            })
    return out


def _serialize_job_row(r: Any) -> dict[str, Any]:
    d = dict(r)
    try:
        d["tags"] = json.loads(d.get("tags_json") or "[]")
    except Exception:
        d["tags"] = []
    try:
        d["metrics"] = json.loads(d.get("metrics_json") or "[]")
    except Exception:
        d["metrics"] = []
    d["enabled"] = bool(d.get("enabled"))
    return d


def ensure_default_tsdb_jobs() -> None:
    """幂等预置 3 个覆盖 TDengine / InfluxDB / ClickHouse 的高频采集示范任务与初始样本（写入独立 tsdb_cache.db）。"""
    init_tsdb_cache_db()
    ts = now_iso()
    defaults = [
        (
            "ts_td_substation",
            "TDengine 变电站高频遥测采集",
            "tdengine",
            "power_grid.st_substation_meters",
            ["station_id", "bay_no"],
            ["active_mw", "voltage_kv", "freq_hz"],
            2000,
            200,
            "1m",
            "avg",
        ),
        (
            "ts_influx_pv_inv",
            "InfluxDB 光伏逆变器秒级采集",
            "influxdb",
            "pv_bucket.inverter_rt",
            ["array_id", "inv_no"],
            ["dc_kw", "ac_kw", "igbt_temp_c"],
            1000,
            300,
            "10s",
            "avg",
        ),
        (
            "ts_ch_grid_load",
            "ClickHouse 区域负荷高频聚合",
            "clickhouse",
            "grid_rt_load_events",
            ["region", "feeder"],
            ["load_mw", "line_loss_pct", "pf_cos"],
            5000,
            500,
            "5m",
            "max",
        ),
    ]
    with get_meta_conn() as conn:
        for code, name, eng, target, tags, metrics, iv_ms, bsize, dwin, agg in defaults:
            ex = conn.execute("SELECT id FROM tsdb_ingest_jobs WHERE code = ?", (code,)).fetchone()
            if ex:
                jid = int(ex["id"])
                # 若 tsdb_cache.db 刚隔离初始化尚无样本，补齐初始示范样本
                with get_tsdb_cache_conn() as tconn:
                    has_s = int(tconn.execute("SELECT COUNT(*) AS c FROM tsdb_ingest_samples WHERE job_code = ?", (code,)).fetchone()["c"])
                if has_s == 0:
                    _seed_initial_samples(conn, code, metrics, jid)
                continue
            conn.execute(
                """
                INSERT INTO tsdb_ingest_jobs
                (code, name, engine, datasource_id, source_target, tags_json, metrics_json,
                 interval_ms, batch_size, downsample_window, agg_fn, retention_hours,
                 target_dataset_code, enabled, status, total_points, last_lag_ms, last_batch_at, last_error, created_at, updated_at)
                VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 72, '', 0, 'idle', 0, 0, '', '', ?, ?)
                """,
                (code, name, eng, target, json.dumps(tags, ensure_ascii=False), json.dumps(metrics, ensure_ascii=False), iv_ms, bsize, dwin, agg, ts, ts),
            )
            jid = int(conn.execute("SELECT id FROM tsdb_ingest_jobs WHERE code = ?", (code,)).fetchone()["id"])
            _seed_initial_samples(conn, code, metrics, jid)


def _seed_initial_samples(conn: Any, job_code: str, metrics: list[str], seed_offset: int) -> None:
    now_dt = datetime.now(timezone.utc).astimezone().replace(microsecond=0)
    ing_at = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    devs = [f"DEV-{seed_offset}01", f"DEV-{seed_offset}02"]
    rows_to_ins = []
    for step in range(9):
        t_pt = (now_dt - timedelta(seconds=(9 - step) * 20)).strftime("%Y-%m-%d %H:%M:%S")
        for di, dev in enumerate(devs):
            for mi, m in enumerate(metrics):
                base = 220.0 if "voltage" in m else (50.0 if "freq" in m else (48.0 if "temp" in m else 120.0 + di * 25.0 + mi * 8.0))
                amp = 0.08 if "freq" in m else (3.5 if "temp" in m else 14.5)
                val = round(base + amp * math.sin((step + di + mi + seed_offset) * 0.7), 3)
                rows_to_ins.append((job_code, t_pt, dev, m, val, "good", json.dumps({"unit": dev}, ensure_ascii=False), ing_at))
    with get_tsdb_cache_conn() as tconn:
        tconn.executemany(
            "INSERT INTO tsdb_ingest_samples (job_code, ts, device_id, metric, value, quality, tags_json, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            rows_to_ins,
        )
    conn.execute(
        "UPDATE tsdb_ingest_jobs SET total_points = ?, last_lag_ms = 8.6, last_batch_at = ?, updated_at = ? WHERE code = ?",
        (len(rows_to_ins), ing_at, ing_at, job_code),
    )


def get_tsdb_overview() -> dict[str, Any]:
    with get_meta_conn() as conn:
        jobs = conn.execute("SELECT * FROM tsdb_ingest_jobs ORDER BY id ASC").fetchall()
    with get_tsdb_cache_conn() as tconn:
        sample_cnt = int(tconn.execute("SELECT COUNT(*) AS c FROM tsdb_ingest_samples").fetchone()["c"])
    running = sum(1 for j in jobs if j["status"] == "running" or int(j["enabled"] or 0) == 1)
    total_pts = sum(int(j["total_points"] or 0) for j in jobs)
    lags = [float(j["last_lag_ms"] or 0) for j in jobs if float(j["last_lag_ms"] or 0) > 0]
    avg_lag = round(sum(lags) / len(lags), 2) if lags else 0.0
    by_engine = {e: sum(1 for j in jobs if j["engine"] == e) for e in SUPPORTED_TSDB_ENGINES}
    return {
        "job_count": len(jobs),
        "running_count": running,
        "total_points": total_pts,
        "cached_samples": sample_cnt,
        "avg_lag_ms": avg_lag,
        "by_engine": by_engine,
    }


def list_tsdb_jobs() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM tsdb_ingest_jobs ORDER BY id ASC").fetchall()
    return [_serialize_job_row(r) for r in rows]


def create_tsdb_job(payload: dict[str, Any]) -> dict[str, Any]:
    code = (payload.get("code") or "").strip()
    name = (payload.get("name") or "").strip()
    engine = (payload.get("engine") or "tdengine").strip().lower()
    if not code or not re.match(r"^[A-Za-z0-9_\-]{2,64}$", code):
        raise ValueError("任务编码需为 2~64 位字母、数字、下划线或连字符")
    if not name:
        raise ValueError("任务名称不能为空")
    if engine not in SUPPORTED_TSDB_ENGINES:
        raise ValueError(f"引擎仅支持: {', '.join(SUPPORTED_TSDB_ENGINES)}")
    iv_ms = max(100, min(60000, int(payload.get("interval_ms") or 2000)))
    bsize = max(1, min(50000, int(payload.get("batch_size") or 200)))
    dwin = str(payload.get("downsample_window") or "1m")
    if dwin not in WINDOW_SECONDS:
        dwin = "1m"
    agg = str(payload.get("agg_fn") or "avg").lower()
    if agg not in SQL_AGG_MAP:
        agg = "avg"
    ret_h = max(1, min(8760, int(payload.get("retention_hours") or 72)))
    tags = payload.get("tags") if isinstance(payload.get("tags"), list) else []
    metrics = payload.get("metrics") if isinstance(payload.get("metrics"), list) else ["value"]
    ts = now_iso()
    with get_meta_conn() as conn:
        if conn.execute("SELECT id FROM tsdb_ingest_jobs WHERE code = ?", (code,)).fetchone():
            raise ValueError(f"采集任务编码 '{code}' 已存在")
        cur = conn.execute(
            """
            INSERT INTO tsdb_ingest_jobs
            (code, name, engine, datasource_id, source_target, tags_json, metrics_json,
             interval_ms, batch_size, downsample_window, agg_fn, retention_hours,
             target_dataset_code, enabled, status, total_points, last_lag_ms, last_batch_at, last_error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '', '', ?, ?)
            """,
            (
                code, name, engine, int(payload.get("datasource_id") or 0),
                str(payload.get("source_target") or "").strip(),
                json.dumps(tags, ensure_ascii=False),
                json.dumps(metrics, ensure_ascii=False),
                iv_ms, bsize, dwin, agg, ret_h,
                str(payload.get("target_dataset_code") or "").strip(),
                1 if payload.get("enabled") else 0,
                "running" if payload.get("enabled") else "idle",
                ts, ts,
            ),
        )
        row = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _serialize_job_row(row)


def update_tsdb_job(job_id: int, payload: dict[str, Any]) -> dict[str, Any]:
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (job_id,)).fetchone()
        if not old:
            raise ValueError(f"采集任务 #{job_id} 不存在")
        engine = str(payload.get("engine") or old["engine"]).strip().lower()
        if engine not in SUPPORTED_TSDB_ENGINES:
            raise ValueError(f"不支持的引擎: {engine}")
        iv_ms = max(100, min(60000, int(payload.get("interval_ms") or old["interval_ms"])))
        bsize = max(1, min(50000, int(payload.get("batch_size") or old["batch_size"])))
        dwin = str(payload.get("downsample_window") or old["downsample_window"])
        if dwin not in WINDOW_SECONDS:
            dwin = old["downsample_window"]
        agg = str(payload.get("agg_fn") or old["agg_fn"]).lower()
        if agg not in SQL_AGG_MAP:
            agg = old["agg_fn"]
        ret_h = max(1, min(8760, int(payload.get("retention_hours") or old["retention_hours"])))
        tags = payload.get("tags") if isinstance(payload.get("tags"), list) else json.loads(old["tags_json"] or "[]")
        metrics = payload.get("metrics") if isinstance(payload.get("metrics"), list) else json.loads(old["metrics_json"] or "[]")
        enabled = int(bool(payload["enabled"])) if "enabled" in payload else int(old["enabled"])
        status = "running" if enabled else ("idle" if old["status"] == "running" else old["status"])
        conn.execute(
            """
            UPDATE tsdb_ingest_jobs
            SET name = ?, engine = ?, datasource_id = ?, source_target = ?,
                tags_json = ?, metrics_json = ?, interval_ms = ?, batch_size = ?,
                downsample_window = ?, agg_fn = ?, retention_hours = ?,
                enabled = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                str(payload.get("name") or old["name"]).strip(),
                engine,
                int(payload.get("datasource_id") if payload.get("datasource_id") is not None else old["datasource_id"]),
                str(payload.get("source_target") if payload.get("source_target") is not None else old["source_target"]).strip(),
                json.dumps(tags, ensure_ascii=False),
                json.dumps(metrics, ensure_ascii=False),
                iv_ms, bsize, dwin, agg, ret_h, enabled, status, now_iso(), job_id,
            ),
        )
        row = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (job_id,)).fetchone()
    return _serialize_job_row(row)


def delete_tsdb_job(job_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (job_id,)).fetchone()
        if not old:
            raise ValueError(f"采集任务 #{job_id} 不存在")
        conn.execute("DELETE FROM tsdb_ingest_jobs WHERE id = ?", (job_id,))
    with get_tsdb_cache_conn() as tconn:
        tconn.execute("DELETE FROM tsdb_ingest_samples WHERE job_code = ?", (old["code"],))
    return {"ok": True, "deleted_id": job_id, "code": old["code"]}


def ingest_batch_points(
    job_code: str,
    points: list[dict[str, Any]] | None = None,
    *,
    line_protocol: str = "",
) -> dict[str, Any]:
    """高频批量写入测点至独立 tsdb_cache.db（低频节流过期清理，杜绝主库写锁争抢）。"""
    t0 = time.perf_counter()
    parsed = list(points or [])
    if line_protocol:
        parsed.extend(parse_influx_line_protocol(line_protocol))
    if not parsed:
        raise ValueError("未提供有效测点数据")

    ing_at = now_iso()
    with get_meta_conn() as conn:
        job = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE code = ?", (job_code,)).fetchone()
        if not job:
            raise ValueError(f"采集任务 '{job_code}' 不存在")
        ret_hours = int(job["retention_hours"] or 72)
        ds_code = str(job["target_dataset_code"] or "")

    batch_rows = []
    for p in parsed:
        try:
            val = float(p.get("value", 0))
        except (TypeError, ValueError):
            continue
        ts_val = _normalize_ts_str(p.get("ts"), ing_at)
        dev = str(p.get("device_id") or p.get("device") or "DEV-01")[:64]
        met = str(p.get("metric") or p.get("field") or "value")[:64]
        qual = str(p.get("quality") or "good")[:24]
        tags_s = json.dumps(p.get("tags") or {}, ensure_ascii=False)
        batch_rows.append((job_code, ts_val, dev, met, val, qual, tags_s, ing_at))
    if not batch_rows:
        raise ValueError("测点均缺少有效数值")

    with get_tsdb_cache_conn() as tconn:
        tconn.executemany(
            "INSERT INTO tsdb_ingest_samples (job_code, ts, device_id, metric, value, quality, tags_json, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            batch_rows,
        )
        # 节流过期清理：同一任务每 60 秒最多执行一次 DELETE，保护高频吞吐
        now_m = time.monotonic()
        if now_m - _LAST_PRUNE_MONO.get(job_code, 0.0) >= 60.0:
            _LAST_PRUNE_MONO[job_code] = now_m
            cutoff = (datetime.now(timezone.utc).astimezone() - timedelta(hours=ret_hours)).strftime("%Y-%m-%d %H:%M:%S")
            tconn.execute("DELETE FROM tsdb_ingest_samples WHERE job_code = ? AND ts < ?", (job_code, cutoff))

    lag_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    with get_meta_conn() as conn:
        conn.execute(
            "UPDATE tsdb_ingest_jobs SET total_points = total_points + ?, last_lag_ms = ?, last_batch_at = ?, last_error = '', updated_at = ? WHERE code = ?",
            (len(batch_rows), lag_ms, ing_at, ing_at, job_code),
        )
    if ds_code:
        try:
            realtime_hub.publish_datasets_debounced([ds_code], reason="tsdb_ingest")
        except Exception:
            pass
    return {"ok": True, "job_code": job_code, "ingested": len(batch_rows), "lag_ms": lag_ms, "ingested_at": ing_at, "storage": "tsdb_cache.db"}


def pull_tsdb_job_once(job_id: int, *, simulate_points: int = 0) -> dict[str, Any]:
    """执行一次高频采集：绑定真实数据源且未强制仿真时通过 HTTP/REST 拉取，否则生成高保真高频波形样本。"""
    t0 = time.perf_counter()
    with get_meta_conn() as conn:
        job_row = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (job_id,)).fetchone()
        if not job_row:
            raise ValueError(f"采集任务 #{job_id} 不存在")
        job = _serialize_job_row(job_row)
        ds_row = (
            conn.execute("SELECT * FROM datasources WHERE id = ?", (job["datasource_id"],)).fetchone()
            if int(job["datasource_id"] or 0) > 0
            else None
        )

    points: list[dict[str, Any]] = []
    mode = "simulate"
    query_used = build_tsdb_downsample_query(
        job["engine"],
        job["source_target"] or job["code"],
        job["metrics"] or ["value"],
        window=job["downsample_window"] or "1m",
        agg_fn=job["agg_fn"] or "avg",
        limit=min(int(job["batch_size"] or 200), 500),
    )

    if ds_row and simulate_points <= 0:
        cfg = decrypt_sensitive_config(json.loads(ds_row["config_json"] or "{}"))
        ds_type = str(ds_row["type"]).lower()
        try:
            if ds_type == "tdengine":
                _, rows = _execute_tdengine_query(cfg, query_used, limit=int(job["batch_size"] or 200))
            elif ds_type == "influxdb":
                _, rows = _execute_influxdb_query(cfg, query_used, limit=int(job["batch_size"] or 200))
            elif ds_type == "clickhouse":
                _, rows = _clickhouse_http_query(cfg, query_used, limit=int(job["batch_size"] or 200))
            else:
                rows = []
            mode = "live"
            for r in rows:
                ts_v = _normalize_ts_str(r.get("ts") or r.get("_time") or r.get("bucket_ts"), now_iso())
                dev = str(r.get("device_id") or r.get("station_id") or r.get("host") or job["source_target"] or "NODE-01")
                for k, v in r.items():
                    if k in ("ts", "_time", "bucket_ts", "device_id", "station_id", "host", "result", "table", "_start", "_stop", "_measurement"):
                        continue
                    try:
                        points.append({"ts": ts_v, "device_id": dev, "metric": k, "value": float(v), "quality": "good"})
                    except (TypeError, ValueError):
                        continue
        except Exception as exc:
            with get_meta_conn() as conn:
                conn.execute("UPDATE tsdb_ingest_jobs SET last_error = ?, status = 'error', updated_at = ? WHERE id = ?", (str(exc)[:300], now_iso(), job_id))
            raise

    if not points:
        cnt = max(6, min(200, int(simulate_points or 12)))
        metrics = job["metrics"] or ["active_mw", "voltage_kv"]
        now_dt = datetime.now(timezone.utc).astimezone().replace(microsecond=0)
        seed_phase = int(time.time()) % 360
        for i in range(cnt):
            t_pt = (now_dt - timedelta(seconds=(cnt - i) * 2)).strftime("%Y-%m-%d %H:%M:%S")
            dev = f"DEV-{(job_id % 9) + 1}0{(i % 3) + 1}"
            met = metrics[i % len(metrics)]
            base = 220.0 if "voltage" in met else (50.0 if "freq" in met else (46.0 if "temp" in met else 135.0))
            amp = 0.06 if "freq" in met else (4.2 if "temp" in met else 18.0)
            val = round(base + amp * math.sin((seed_phase + i * 17) * 0.12), 3)
            points.append({"ts": t_pt, "device_id": dev, "metric": met, "value": val, "quality": "good", "tags": {"engine": job["engine"]}})

    res = ingest_batch_points(job["code"], points)
    res["mode"] = mode
    res["query"] = query_used
    res["elapsed_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
    return res


def query_tsdb_samples(
    job_code: str,
    *,
    window: str = "raw",
    agg: str = "avg",
    device_id: str = "",
    metric: str = "",
    limit: int = 200,
) -> dict[str, Any]:
    """查询时序采集本地物化样本，支持原始点查询与按时间窗（10s/1m/5m/15m/1h）降采样聚合。"""
    lim = max(1, min(int(limit or 200), 5000))
    win = window if window in WINDOW_SECONDS else "raw"
    agg_l = agg.lower() if agg and agg.lower() in SQL_AGG_MAP else "avg"
    where_parts = ["job_code = ?"]
    params: list[Any] = [job_code]
    if device_id:
        where_parts.append("device_id = ?")
        params.append(device_id)
    if metric:
        where_parts.append("metric = ?")
        params.append(metric)
    where_sql = " AND ".join(where_parts)

    with get_tsdb_cache_conn() as conn:
        raw_rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT ts, device_id, metric, value, quality, ingested_at FROM tsdb_ingest_samples WHERE {where_sql} ORDER BY ts DESC, id DESC LIMIT ?",
                (*params, lim if win == "raw" else min(lim * 10, 10000)),
            ).fetchall()
        ]

    if win == "raw" or not raw_rows:
        return {
            "job_code": job_code,
            "window": win,
            "agg": agg_l,
            "fields": ["ts", "device_id", "metric", "value", "quality", "ingested_at"],
            "rows": raw_rows[:lim],
            "total": len(raw_rows[:lim]),
        }

    step_s = WINDOW_SECONDS[win]
    local_tz = datetime.now(timezone.utc).astimezone().tzinfo
    buckets: dict[tuple[str, str, str], list[float]] = {}
    for r in raw_rows:
        try:
            dt = datetime.fromisoformat(str(r["ts"]).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=local_tz)
            else:
                dt = dt.astimezone(local_tz)
            epoch = int(dt.timestamp())
            b_epoch = (epoch // step_s) * step_s
            b_ts = datetime.fromtimestamp(b_epoch, tz=local_tz).strftime("%Y-%m-%d %H:%M:%S")
        except Exception:
            b_ts = str(r["ts"])[:19].replace("T", " ")
        key = (b_ts, str(r["device_id"]), str(r["metric"]))
        buckets.setdefault(key, []).append(float(r["value"]))

    out_rows: list[dict[str, Any]] = []
    for (b_ts, dev, met), vals in sorted(buckets.items(), key=lambda x: x[0][0], reverse=True)[:lim]:
        if agg_l == "max":
            v = max(vals)
        elif agg_l == "min":
            v = min(vals)
        elif agg_l == "sum":
            v = sum(vals)
        elif agg_l == "last":
            v = vals[0]
        else:
            v = sum(vals) / len(vals)
        out_rows.append({"ts": b_ts, "device_id": dev, "metric": met, "value": round(v, 3), "points": len(vals), "quality": "good"})
    return {
        "job_code": job_code,
        "window": win,
        "agg": agg_l,
        "fields": ["ts", "device_id", "metric", "value", "points", "quality"],
        "rows": out_rows,
        "total": len(out_rows),
    }


def materialize_tsdb_dataset(job_id: int, *, mode: str = "pivot") -> dict[str, Any]:
    """将高频时序采集任务一键物化为平台标准语义数据集（默认宽表透视模式，直连 ts_curve 多曲线）。"""
    ts = now_iso()
    cache_db_path = str(get_tsdb_cache_db_path())
    mat_mode = "long" if str(mode or "pivot").lower() == "long" else "pivot"
    with get_meta_conn() as conn:
        job_row = conn.execute("SELECT * FROM tsdb_ingest_jobs WHERE id = ?", (job_id,)).fetchone()
        if not job_row:
            raise ValueError(f"采集任务 #{job_id} 不存在")
        job = _serialize_job_row(job_row)
        # 确保存在指向独立 tsdb_cache.db 的只读物化数据源，并同步最新路径
        ds_src = conn.execute("SELECT id FROM datasources WHERE name = '时序高频物化库 (TSDB Cache)'").fetchone()
        if ds_src:
            ds_src_id = int(ds_src["id"])
            conn.execute(
                "UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps({"path": cache_db_path}, ensure_ascii=False), ts, ds_src_id),
            )
        else:
            cur_s = conn.execute(
                "INSERT INTO datasources (name, type, config_json, created_at, updated_at) VALUES (?, 'sqlite', ?, ?, ?)",
                ("时序高频物化库 (TSDB Cache)", json.dumps({"path": cache_db_path}, ensure_ascii=False), ts, ts),
            )
            ds_src_id = int(cur_s.lastrowid)

        ds_code = job["target_dataset_code"] or f"ds_{job['code']}"
        safe_code = re.sub(r"[^A-Za-z0-9_]", "_", ds_code)[:48]
        metrics = [_safe_ident(m, "val") for m in (job.get("metrics") or []) if str(m).strip()]

        if mat_mode == "pivot" and metrics:
            pivot_cols = ", ".join(
                f'ROUND(MAX(CASE WHEN metric = \'{m}\' THEN value END), 3) AS "{m}"' for m in metrics[:12]
            )
            sql_txt = (
                f"SELECT substr(ts, 1, 19) AS ts, device_id, {pivot_cols} "
                f"FROM tsdb_ingest_samples "
                f"WHERE job_code = '{job['code']}' "
                f"AND (:device_id = '' OR device_id = :device_id) "
                f"GROUP BY substr(ts, 1, 19), device_id "
                f"ORDER BY ts ASC LIMIT 500"
            )
            field_meta: dict[str, dict[str, Any]] = {
                "ts": {"label": "采集时间", "role": "date"},
                "device_id": {"label": "测点设备", "role": "dimension"},
            }
            for m in metrics[:12]:
                field_meta[m] = {"label": m, "role": "metric"}
            params_def = [{"name": "device_id", "label": "设备筛选", "default": ""}]
        else:
            sql_txt = (
                f"SELECT ts, device_id, metric, value, quality FROM tsdb_ingest_samples "
                f"WHERE job_code = '{job['code']}' "
                f"AND (:metric = '' OR metric = :metric) "
                f"AND (:device_id = '' OR device_id = :device_id) "
                f"ORDER BY ts DESC LIMIT 500"
            )
            field_meta = {
                "ts": {"label": "采集时间", "role": "date"},
                "device_id": {"label": "测点设备", "role": "dimension"},
                "metric": {"label": "监测指标", "role": "dimension"},
                "value": {"label": "采集数值", "role": "metric"},
                "quality": {"label": "质量码", "role": "dimension"},
            }
            params_def = [
                {"name": "metric", "label": "指标筛选", "default": ""},
                {"name": "device_id", "label": "设备筛选", "default": ""},
            ]
        ex_ds = conn.execute("SELECT id FROM datasets WHERE code = ?", (safe_code,)).fetchone()
        if ex_ds:
            conn.execute(
                "UPDATE datasets SET name = ?, datasource_id = ?, query_text = ?, params_json = ?, field_meta_json = ?, updated_at = ? WHERE id = ?",
                (
                    f"{job['name']}·物化视图", ds_src_id, sql_txt,
                    json.dumps(params_def, ensure_ascii=False),
                    json.dumps(field_meta, ensure_ascii=False), ts, ex_ds["id"],
                ),
            )
            dataset_id = int(ex_ds["id"])
        else:
            cur_d = conn.execute(
                """
                INSERT INTO datasets (name, code, datasource_id, type, query_text, params_json, field_meta_json, scene_code, created_at, updated_at)
                VALUES (?, ?, ?, 'sql', ?, ?, ?, 'power_grid', ?, ?)
                """,
                (
                    f"{job['name']}·物化视图", safe_code, ds_src_id, sql_txt,
                    json.dumps(params_def, ensure_ascii=False),
                    json.dumps(field_meta, ensure_ascii=False), ts, ts,
                ),
            )
            dataset_id = int(cur_d.lastrowid)
        conn.execute(
            "UPDATE tsdb_ingest_jobs SET target_dataset_code = ?, updated_at = ? WHERE id = ?",
            (safe_code, ts, job_id),
        )
    return {"ok": True, "job_id": job_id, "dataset_id": dataset_id, "dataset_code": safe_code, "mode": mat_mode, "sql": sql_txt}


class TsdbIngestManager:
    """轻量高频采集后台循环：按任务 interval_ms 调度已启用的 TSDB 采集任务。"""

    def __init__(self) -> None:
        self._last_run_mono: dict[int, float] = {}

    def start_job(self, job_id: int) -> dict[str, Any]:
        return update_tsdb_job(job_id, {"enabled": True})

    def stop_job(self, job_id: int) -> dict[str, Any]:
        return update_tsdb_job(job_id, {"enabled": False})

    async def ingest_loop(self, stop_event: asyncio.Event) -> None:
        while not stop_event.is_set():
            try:
                now_m = time.monotonic()
                jobs = await asyncio.to_thread(list_tsdb_jobs)
                for j in jobs:
                    if not j.get("enabled"):
                        continue
                    jid = int(j["id"])
                    iv_sec = max(0.5, float(j.get("interval_ms") or 2000) / 1000.0)
                    if now_m - self._last_run_mono.get(jid, 0.0) >= iv_sec:
                        self._last_run_mono[jid] = now_m
                        try:
                            await asyncio.to_thread(pull_tsdb_job_once, jid)
                        except Exception as exc:
                            from backend.services.runtime_log import get_runtime_logger
                            get_runtime_logger().log_throttled(f"report:tsdb:job:{jid}", "ERROR", "tsdb", "ingest_job_failed", f"TSDB 高频采集任务 #{jid} 执行失败", cooldown_sec=60.0, exc=exc)
            except Exception as exc:
                from backend.services.runtime_log import get_runtime_logger
                get_runtime_logger().log_throttled("report:tsdb:loop", "ERROR", "tsdb", "ingest_loop_error", "TSDB 采集主循环异常", cooldown_sec=60.0, exc=exc)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass


tsdb_ingest_manager = TsdbIngestManager()
