"""Report 实时数据引擎、URI 速解析、三端模板数据血缘扫描与一键换源模块。"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from backend.db import get_meta_conn, now_iso
from backend.services.cache_service import query_cache

DEFAULT_REALTIME_CFG: dict[str, Any] = {
    "enabled": True,
    "mode": "event",          # event (默认：写回/Webhook触发) | poll_hash | poll_watermark | off
    "interval_sec": 5,
    "watermark_sql": "",
    "source_tables": [],
}

_SQL_TABLE_RE = re.compile(r"\b(?:FROM|JOIN)\s+[`\"\[\]]*([a-zA-Z_][a-zA-Z0-9_\.]*)[`\"\]]*", re.IGNORECASE)
_EXPR_DS_RE = re.compile(r"#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\.|(?:\(|\)|\}))")
_IDENT_SIMPLE_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")


def normalize_realtime_cfg(raw: dict[str, Any] | None, query_text: str = "") -> dict[str, Any]:
    """标准化数据集实时配置，默认采用写回/Webhook 事件驱动模式 (mode='event')。"""
    src = raw if isinstance(raw, dict) else {}
    mode = str(src.get("mode") or "event").strip().lower()
    if mode not in ("event", "poll_hash", "poll_watermark", "off"):
        mode = "event"
    try:
        interval = max(2, min(3600, int(src.get("interval_sec") or 5)))
    except Exception:
        interval = 5
    tables = src.get("source_tables")
    if isinstance(tables, list) and tables:
        clean_tables = sorted({str(t).strip() for t in tables if str(t).strip()})
    else:
        clean_tables = extract_tables_from_sql(query_text)
    return {
        "enabled": bool(src.get("enabled", True)) and mode != "off",
        "mode": mode,
        "interval_sec": interval,
        "watermark_sql": str(src.get("watermark_sql") or "").strip(),
        "source_tables": clean_tables,
    }


def extract_tables_from_sql(sql: str) -> list[str]:
    """从只读 SQL 中提取 FROM / JOIN 引用的数据表名（去重保序）。"""
    if not sql:
        return []
    seen: list[str] = []
    for m in _SQL_TABLE_RE.finditer(sql):
        tbl = m.group(1).strip().split(".")[-1]
        if tbl and tbl.upper() not in ("SELECT", "DUAL", "UNNEST", "VALUES") and tbl not in seen:
            seen.append(tbl)
    return seen


def parse_datasource_uri(raw_uri: str) -> dict[str, Any]:
    """智能解析连接字符串（URI / JDBC / 本地文件路径）为数据源标准配置。"""
    text = str(raw_uri or "").strip()
    if not text:
        raise ValueError("连接字符串或路径不能为空")

    # 1. 本地文件直连 (.db/.sqlite/.duckdb/.xlsx/.xls/.qs/.txt/.json/.csv)
    if "://" not in text and not text.lower().startswith("jdbc:"):
        p = Path(text)
        ext = p.suffix.lower()
        stem = p.stem or "local_source"
        if ext in (".db", ".sqlite", ".sqlite3"):
            return {"type": "sqlite", "name": f"SQLite_{stem}", "config": {"path": text}}
        if ext == ".duckdb":
            return {"type": "duckdb", "name": f"DuckDB_{stem}", "config": {"path": text}}
        if ext in (".xlsx", ".xls", ".xlsm"):
            return {"type": "excel", "name": f"Excel_{stem}", "config": {"path": text, "sheet": "", "headerRow": 1}}
        if ext in (".qs", ".efile", ".txt"):
            return {"type": "efile", "name": f"EFile_{stem}", "config": {"path": text, "table": ""}}
        raise ValueError("无法识别的本地文件路径或格式")

    # 2. JDBC 常见前缀归一化
    norm = text
    is_jdbc = norm.lower().startswith("jdbc:")
    if is_jdbc:
        norm = norm[5:]
        if norm.lower().startswith("oracle:thin:@"):
            rest = norm[len("oracle:thin:@"):].lstrip("/")
            host_port, _, svc = rest.partition("/")
            if ":" in host_port and not svc:
                parts = host_port.split(":")
                if len(parts) >= 3:
                    host, port_s, svc = parts[0], parts[1], parts[2]
                else:
                    host, port_s = parts[0], parts[1]
            else:
                host, _, port_s = host_port.partition(":")
            return {
                "type": "oracle",
                "name": f"Oracle_{svc or host}",
                "config": {
                    "host": host or "127.0.0.1",
                    "port": int(port_s or 1521),
                    "serviceName": svc or "ORCL",
                    "user": "",
                    "password": "",
                },
            }

    u = urlparse(norm)
    scheme = (u.scheme or "").lower().split("+")[0]
    qs = parse_qs(u.query or "")
    host = u.hostname or "127.0.0.1"
    user = unquote(u.username or "")
    password = unquote(u.password or "")
    db_name = unquote((u.path or "").lstrip("/"))

    if scheme in ("sqlite", "duckdb"):
        raw_p = unquote(u.path or "")
        if len(raw_p) > 2 and raw_p[0] == "/" and raw_p[2] == ":":
            raw_p = raw_p[1:]
        return {"type": scheme, "name": f"{scheme.upper()}_{Path(raw_p).stem or 'db'}", "config": {"path": raw_p}}

    if scheme in ("http", "https"):
        return {"type": "api", "name": f"API_{host}", "config": {"url": text, "method": "GET"}}

    if scheme in ("mongodb", "mongodb+srv"):
        return {
            "type": "mongodb",
            "name": f"Mongo_{db_name or host}",
            "config": {
                "host": host,
                "port": u.port or 27017,
                "database": db_name,
                "user": user,
                "password": password,
                "authSource": (qs.get("authSource") or ["admin"])[0],
                "uri": text,
            },
        }

    if scheme in ("redis", "rediss"):
        db_idx = int(db_name) if db_name.isdigit() else 0
        return {
            "type": "redis",
            "name": f"Redis_{host}_{db_idx}",
            "config": {
                "host": host,
                "port": u.port or 6379,
                "db": db_idx,
                "password": password,
                "ssl": scheme == "rediss",
            },
        }

    scheme_map = {
        "mysql": ("mysql", 3306),
        "mariadb": ("mysql", 3306),
        "polardb": ("polardb", 3306),
        "oceanbase": ("oceanbase", 2881),
        "tidb": ("tidb", 4000),
        "doris": ("doris", 9030),
        "starrocks": ("starrocks", 9030),
        "postgresql": ("postgresql", 5432),
        "postgres": ("postgresql", 5432),
        "kingbase": ("kingbase", 54321),
        "opengauss": ("opengauss", 5432),
        "gaussdb": ("gaussdb", 8000),
        "oracle": ("oracle", 1521),
        "dm": ("dm", 5236),
        "mssql": ("mssql", 1433),
        "sqlserver": ("mssql", 1433),
        "clickhouse": ("clickhouse", 8123),
        "milvus": ("milvus", 19530),
    }
    ds_type, def_port = scheme_map.get(scheme, ("", 0))
    if not ds_type:
        raise ValueError(f"暂不支持的连接串协议: {scheme or text[:24]}")

    cfg: dict[str, Any] = {
        "host": host,
        "port": u.port or def_port,
        "database": db_name,
        "user": user,
        "password": password,
    }
    if ds_type == "oracle":
        cfg["serviceName"] = db_name or "ORCL"
    elif ds_type == "milvus":
        cfg["uri"] = text
        cfg["database"] = db_name or "default"
    return {"type": ds_type, "name": f"{ds_type.upper()}_{db_name or host}", "config": cfg}


def _collect_datasets_in_report_cfg(cfg: dict[str, Any]) -> set[str]:
    out: set[str] = {str(x) for x in (cfg.get("datasetCodes") or []) if x}
    for sh in cfg.get("sheets") or []:
        for cell in (sh.get("cells") or {}).values():
            val = str(cell.get("value") or "")
            for m in _EXPR_DS_RE.finditer(val):
                if not m.group(1).startswith("_"):
                    out.add(m.group(1))
        for ch in sh.get("charts") or []:
            if ch.get("datasetCode"):
                out.add(str(ch["datasetCode"]))
        for lb in sh.get("loopBlocks") or []:
            if lb.get("datasetCode"):
                out.add(str(lb["datasetCode"]))
    return out


def _collect_datasets_in_dashboard_cfg(cfg: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for w in cfg.get("widgets") or []:
        ds = (w.get("dataConfig") or {}).get("datasetCode") or w.get("datasetCode")
        if ds:
            out.add(str(ds))
    for pg in cfg.get("pages") or []:
        for w in pg.get("widgets") or []:
            ds = (w.get("dataConfig") or {}).get("datasetCode") or w.get("datasetCode")
            if ds:
                out.add(str(ds))
    return out


def _collect_datasets_in_document_cfg(cfg: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for blk in cfg.get("blocks") or []:
        if blk.get("datasetCode"):
            out.add(str(blk["datasetCode"]))
        for key in ("text", "title", "subtitle", "expr"):
            v = str(blk.get(key) or "")
            for m in _EXPR_DS_RE.finditer(v):
                if not m.group(1).startswith("_"):
                    out.add(m.group(1))
        for it in blk.get("items") or []:
            if isinstance(it, dict):
                for m in _EXPR_DS_RE.finditer(str(it.get("expr") or "")):
                    if not m.group(1).startswith("_"):
                        out.add(m.group(1))
    for k, bind in (cfg.get("templateBindings") or {}).items():
        if isinstance(bind, dict) and bind.get("datasetCode"):
            out.add(str(bind["datasetCode"]))
    return out


def find_datasets_usage_batch(dataset_codes: list[str]) -> dict[str, dict[str, Any]]:
    """一次扫描全站未删除的表单、大屏、文档模板，批量返回多个数据集的引用血缘（消除 N+1）。"""
    clean_codes = [str(c or "").strip() for c in dataset_codes if str(c or "").strip()]
    target_set = set(clean_codes)
    result: dict[str, dict[str, Any]] = {
        c: {"dataset_code": c, "reports": [], "dashboards": [], "documents": [], "total": 0}
        for c in clean_codes
    }
    if not target_set:
        return result

    with get_meta_conn() as conn:
        for row in conn.execute("SELECT id, name, code, config_json FROM reports WHERE deleted_at = '' ORDER BY id").fetchall():
            cfg = json.loads(row["config_json"] or "{}")
            hits = target_set & _collect_datasets_in_report_cfg(cfg)
            if hits:
                item = {"id": row["id"], "name": row["name"], "code": row["code"]}
                for c in hits:
                    result[c]["reports"].append(item)

        for row in conn.execute("SELECT id, name, code, config_json FROM dashboards WHERE deleted_at = '' ORDER BY id").fetchall():
            cfg = json.loads(row["config_json"] or "{}")
            hits = target_set & _collect_datasets_in_dashboard_cfg(cfg)
            if hits:
                item = {"id": row["id"], "name": row["name"], "code": row["code"]}
                for c in hits:
                    result[c]["dashboards"].append(item)

        for row in conn.execute("SELECT id, name, code, config_json FROM documents WHERE deleted_at = '' ORDER BY id").fetchall():
            cfg = json.loads(row["config_json"] or "{}")
            hits = target_set & _collect_datasets_in_document_cfg(cfg)
            if hits:
                item = {"id": row["id"], "name": row["name"], "code": row["code"]}
                for c in hits:
                    result[c]["documents"].append(item)

    for entry in result.values():
        entry["total"] = len(entry["reports"]) + len(entry["dashboards"]) + len(entry["documents"])
    return result


def find_dataset_usage(dataset_code: str) -> dict[str, Any]:
    """扫描全站表单、大屏、文档模板，返回指定数据集的引用血缘清单。"""
    code = str(dataset_code or "").strip()
    if not code:
        return {"dataset_code": "", "reports": [], "dashboards": [], "documents": [], "total": 0}
    return find_datasets_usage_batch([code]).get(
        code, {"dataset_code": code, "reports": [], "dashboards": [], "documents": [], "total": 0}
    )


def _replace_ds_in_text(text: str, from_code: str, to_code: str) -> tuple[str, int]:
    pattern = re.compile(rf"(#\{{\s*){re.escape(from_code)}(\s*(?:\.|\(|\}}))")
    new_text, cnt = pattern.subn(rf"\g<1>{to_code}\g<2>", text)
    return new_text, cnt


def rebind_template_dataset(target_type: str, target_id: int, from_code: str, to_code: str) -> dict[str, Any]:
    """将表单/大屏/文档模板内对旧数据集的引用批量切换为新数据集，并生成版本快照。"""
    if not from_code or not to_code or from_code == to_code:
        raise ValueError("源数据集与目标数据集编码不可为空且不能相同")

    table_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    tbl = table_map.get(target_type)
    if not tbl:
        raise ValueError("不支持的模板类型")

    replaced = 0
    ts = now_iso()
    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (target_id,)).fetchone()
        if not row:
            raise ValueError("目标模板不存在")
        ds_ok = conn.execute("SELECT id FROM datasets WHERE code = ?", (to_code,)).fetchone()
        if not ds_ok:
            raise ValueError(f"目标数据集 '{to_code}' 不存在")

        cfg = json.loads(row["config_json"] or "{}")

        if target_type == "report":
            if isinstance(cfg.get("datasetCodes"), list):
                cfg["datasetCodes"] = [to_code if x == from_code else x for x in cfg["datasetCodes"]]
            for sh in cfg.get("sheets") or []:
                for cell in (sh.get("cells") or {}).values():
                    val = cell.get("value")
                    if isinstance(val, str) and from_code in val:
                        nv, c = _replace_ds_in_text(val, from_code, to_code)
                        if c:
                            cell["value"] = nv
                            replaced += c
                for ch in sh.get("charts") or []:
                    if ch.get("datasetCode") == from_code:
                        ch["datasetCode"] = to_code
                        replaced += 1
                for lb in sh.get("loopBlocks") or []:
                    if lb.get("datasetCode") == from_code:
                        lb["datasetCode"] = to_code
                        replaced += 1
        elif target_type == "dashboard":
            def _rebind_widget(w: dict[str, Any]) -> int:
                cnt = 0
                if w.get("datasetCode") == from_code:
                    w["datasetCode"] = to_code
                    cnt += 1
                dc = w.get("dataConfig")
                if isinstance(dc, dict) and dc.get("datasetCode") == from_code:
                    dc["datasetCode"] = to_code
                    cnt += 1
                return cnt

            for w in cfg.get("widgets") or []:
                replaced += _rebind_widget(w)
            for pg in cfg.get("pages") or []:
                for w in pg.get("widgets") or []:
                    replaced += _rebind_widget(w)
        else:
            for blk in cfg.get("blocks") or []:
                if blk.get("datasetCode") == from_code:
                    blk["datasetCode"] = to_code
                    replaced += 1
                for k in ("text", "title", "subtitle", "expr"):
                    v = blk.get(k)
                    if isinstance(v, str) and from_code in v:
                        nv, c = _replace_ds_in_text(v, from_code, to_code)
                        if c:
                            blk[k] = nv
                            replaced += c
                for it in blk.get("items") or []:
                    if isinstance(it, dict) and isinstance(it.get("expr"), str) and from_code in it["expr"]:
                        nv, c = _replace_ds_in_text(it["expr"], from_code, to_code)
                        if c:
                            it["expr"] = nv
                            replaced += c
            for bind in (cfg.get("templateBindings") or {}).values():
                if isinstance(bind, dict) and bind.get("datasetCode") == from_code:
                    bind["datasetCode"] = to_code
                    replaced += 1

        cfg_json = json.dumps(cfg, ensure_ascii=False)
        conn.execute(f"UPDATE {tbl} SET config_json = ?, updated_at = ? WHERE id = ?", (cfg_json, ts, target_id))
        max_v = conn.execute(
            "SELECT COALESCE(MAX(version_no), 0) FROM versions WHERE target_type = ? AND target_id = ?",
            (target_type, target_id),
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (target_type, target_id, int(max_v) + 1, row["name"], f"切换数据源: {from_code} → {to_code}", cfg_json, ts),
        )
        updated_row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (target_id,)).fetchone()

    return {
        "ok": True,
        "replaced": replaced,
        "target_type": target_type,
        "target_id": target_id,
        "config": json.loads(updated_row["config_json"] or "{}"),
    }


class RealtimeHub:
    """进程内 SSE 实时订阅与数据变更广播中心（仅在有订阅者时按需轻量探测）。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._subs: dict[str, tuple[set[str], asyncio.Queue[dict[str, Any]]]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._versions: dict[str, str] = {}
        self._last_probe_ts: dict[str, float] = {}
        self._last_fp: dict[str, str] = {}
        self._debounce_pending: set[str] = set()
        self._debounce_reason: str = "update"
        self._debounce_handle: asyncio.TimerHandle | None = None
        self.total_events = 0

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        with self._lock:
            self._loop = loop

    def subscribe(self, dataset_codes: set[str]) -> tuple[str, asyncio.Queue[dict[str, Any]]]:
        sub_id = uuid.uuid4().hex[:12]
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=64)
        codes = {str(c).strip() for c in dataset_codes if str(c).strip()}
        with self._lock:
            self._subs[sub_id] = (codes, q)
        return sub_id, q

    def unsubscribe(self, sub_id: str) -> None:
        with self._lock:
            self._subs.pop(sub_id, None)

    def active_dataset_codes(self) -> set[str]:
        with self._lock:
            out: set[str] = set()
            for codes, _ in self._subs.values():
                if "*" in codes:
                    return {"*"}
                out.update(codes)
            return out

    def _enqueue_on_loop(self, q: asyncio.Queue[dict[str, Any]], payload: dict[str, Any]) -> None:
        def _put() -> None:
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                pass

        with self._lock:
            loop = self._loop
        if loop and loop.is_running():
            try:
                running = asyncio.get_running_loop()
                if running is loop:
                    _put()
                    return
            except RuntimeError:
                pass
            loop.call_soon_threadsafe(_put)
        else:
            _put()

    def publish_datasets(self, dataset_codes: list[str], reason: str = "event", meta: dict[str, Any] | None = None) -> int:
        clean = [str(c).strip() for c in dataset_codes if str(c).strip()]
        if not clean:
            return 0
        delivered = 0
        ts = now_iso()
        for code in clean:
            query_cache.invalidate_prefix(f"ds:{code}:")
            ver = hashlib.sha1(f"{code}:{time.time_ns()}".encode()).hexdigest()[:10]
            with self._lock:
                self._versions[code] = ver
                targets = [q for codes, q in self._subs.values() if "*" in codes or code in codes]
                self.total_events += 1
            evt = {
                "event": "dataset_updated",
                "dataset_code": code,
                "reason": reason,
                "version": ver,
                "ts": ts,
                "meta": meta or {},
            }
            for q in targets:
                self._enqueue_on_loop(q, evt)
                delivered += 1
        return delivered

    def publish_datasets_debounced(
        self,
        dataset_codes: list[str],
        reason: str = "update",
        delay_ms: int = 350,
    ) -> None:
        """高频事件防抖聚合投递：在指定毫秒窗口内合并同一批数据集更新通知，降低广播频次。"""
        clean = [str(c).strip() for c in dataset_codes if str(c).strip()]
        if not clean:
            return
        with self._lock:
            self._debounce_pending.update(clean)
            self._debounce_reason = reason
            loop = self._loop
            if not (loop and loop.is_running()):
                pending = sorted(self._debounce_pending)
                self._debounce_pending.clear()
                loop = None
            else:
                def _schedule() -> None:
                    with self._lock:
                        if self._debounce_handle is not None:
                            self._debounce_handle.cancel()
                        def _flush() -> None:
                            with self._lock:
                                batch = sorted(self._debounce_pending)
                                rs = self._debounce_reason
                                self._debounce_pending.clear()
                                self._debounce_handle = None
                            if batch:
                                self.publish_datasets(batch, reason=rs)
                        self._debounce_handle = loop.call_later(max(0.05, delay_ms / 1000.0), _flush)
                loop.call_soon_threadsafe(_schedule)
                return
        if loop is None:
            self.publish_datasets(pending, reason=reason)

    def publish_by_table(self, table: str, datasource_id: int | None = None, reason: str = "writeback") -> list[str]:
        tbl = str(table or "").strip()
        if not tbl:
            return []
        matched: list[str] = []
        with get_meta_conn() as conn:
            rows = conn.execute("SELECT code, datasource_id, query_text, realtime_json FROM datasets").fetchall()
        for r in rows:
            if datasource_id is not None and r["datasource_id"] != datasource_id:
                continue
            rt = normalize_realtime_cfg(json.loads(r["realtime_json"] or "{}"), r["query_text"] or "")
            src_tbls = {t.lower() for t in rt.get("source_tables") or []}
            if tbl.lower() in src_tbls or re.search(rf"\b{re.escape(tbl)}\b", r["query_text"] or "", re.IGNORECASE):
                matched.append(r["code"])
        if matched:
            self.publish_datasets(matched, reason=reason, meta={"table": tbl})
        return matched

    def _probe_single_dataset(self, ds_row: dict[str, Any], ds_src_row: dict[str, Any] | None, rt: dict[str, Any]) -> bool:
        """同步执行单次轻量水线/指纹检测；返回数据指纹是否发生变更。"""
        from backend.services.datasource_service import execute_dataset_by_record

        code = ds_row["code"]
        mode = rt.get("mode", "event")
        wm_sql = (rt.get("watermark_sql") or "").strip()
        if mode == "poll_watermark" and wm_sql:
            probe_rec = dict(ds_row)
            probe_rec["query_text"] = wm_sql
            res = execute_dataset_by_record(probe_rec, ds_src_row, runtime_params={}, limit=20, use_cache=False)
            fp_src = json.dumps(res.get("rows") or [], ensure_ascii=False, sort_keys=True, default=str)
        else:
            res = execute_dataset_by_record(ds_row, ds_src_row, runtime_params={}, limit=200, use_cache=False)
            fp_src = json.dumps(
                {"t": res.get("total", 0), "rows": (res.get("rows") or [])[:50]},
                ensure_ascii=False,
                sort_keys=True,
                default=str,
            )
        fp = hashlib.sha1(fp_src.encode("utf-8")).hexdigest()
        with self._lock:
            prev = self._last_fp.get(code)
            self._last_fp[code] = fp
        return prev is not None and prev != fp

    async def poll_loop(self, stop_event: asyncio.Event) -> None:
        """后台按需轻量探测协程：仅对有在线观众且显式启用轮询的数据集做低开销探测。"""
        def _fetch_poll_meta() -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]]]:
            with get_meta_conn() as conn:
                ds_rows_l = [dict(r) for r in conn.execute("SELECT * FROM datasets").fetchall()]
                src_map_l = {
                    r["id"]: dict(r)
                    for r in conn.execute("SELECT * FROM datasources").fetchall()
                }
            return ds_rows_l, src_map_l

        while not stop_event.is_set():
            try:
                active = self.active_dataset_codes()
                if active:
                    ds_rows, src_map = await asyncio.to_thread(_fetch_poll_meta)
                    now_ts = time.monotonic()
                    for ds in ds_rows:
                        try:
                            code = ds["code"]
                            if "*" not in active and code not in active:
                                continue
                            rt = normalize_realtime_cfg(json.loads(ds.get("realtime_json") or "{}"), ds.get("query_text") or "")
                            if not rt.get("enabled") or rt.get("mode") not in ("poll_hash", "poll_watermark"):
                                continue
                            last_t = self._last_probe_ts.get(code, 0.0)
                            if now_ts - last_t < float(rt.get("interval_sec", 5)):
                                continue
                            self._last_probe_ts[code] = now_ts
                            src_row = src_map.get(ds.get("datasource_id"))
                            changed = await asyncio.to_thread(self._probe_single_dataset, ds, src_row, rt)
                            if changed:
                                self.publish_datasets([code], reason=rt["mode"])
                        except Exception as exc:
                            from backend.services.runtime_log import get_runtime_logger
                            get_runtime_logger().log_throttled(f"report:rt:probe:{code}", "WARNING", "realtime", "dataset_probe_failed", f"实时数据集 {code} 水线/指纹探测失败", cooldown_sec=60.0, exc=exc)
                            continue
            except Exception as exc:
                from backend.services.runtime_log import get_runtime_logger
                get_runtime_logger().log_throttled("report:rt:poll_loop", "ERROR", "realtime", "poll_loop_error", "实时数据轮询主循环异常", cooldown_sec=60.0, exc=exc)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass

    def stats(self) -> dict[str, Any]:
        with self._lock:
            return {
                "subscribers": len(self._subs),
                "total_events": self.total_events,
                "active_datasets": sorted(self.active_dataset_codes()),
            }


realtime_hub = RealtimeHub()
