"""数据源连接管理（全面支持国内外主流关系型/信创/NoSQL/向量数据库）、派生计算列、TTL 缓存、字典与 Web 填报写回。"""

from __future__ import annotations

import ast
import contextvars
import csv
import hashlib
import importlib
import importlib.util
import io
import json
import operator
import os
import re
import shlex
import sqlite3
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime
from pathlib import Path
from typing import Any

import httpx
from openpyxl import load_workbook

from backend.db import get_meta_conn, get_sample_db_path, now_iso
from backend.services.cache_service import query_cache
from backend.services.efile_parser import (
    decode_efile_bytes,
    parse_efile_text,
    query_efile_with_sql,
    read_efile_text,
)
from backend.services.excel_parser import (
    parse_excel_bytes,
    parse_excel_file,
    query_excel_with_sql,
)

FORBIDDEN_SQL_PATTERN = re.compile(
    r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|PRAGMA|COPY|LOAD|INSTALL|EXPORT)\b",
    re.IGNORECASE,
)

HASH_PARAM_RE = re.compile(r"#\{([a-zA-Z_][a-zA-Z0-9_]*)\}")
COLON_PARAM_RE = re.compile(r"(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)")
IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")

# 最近查询耗时日志（最多保留 50 条供系统诊断慢查询 Top 5）
_QUERY_LOG: deque[dict[str, Any]] = deque(maxlen=50)

_ENV_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
_DS_VAR_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
_DS_VAR_KINDS = ("dir", "db_host", "api_base", "general")
DS_ENV_VARS_SETTING_KEY = "ds_env_vars"
_MIGRATE_CONFIG_FIELDS = ("path", "file_path", "host", "url", "base_url", "uri", "dsn")
_FILE_PARSE_LOCK = threading.Lock()
_FILE_PARSE_CACHE: dict[str, tuple[tuple[str, int, int], Any]] = {}
_DS_ENV_CACHE_LOCK = threading.Lock()
_DS_ENV_CACHE: tuple[str, dict[str, Any]] | None = None


def invalidate_ds_env_vars_cache() -> None:
    """清空数据源路径/连接变量表内存缓存，确保修改或切换环境后立即热生效。"""
    global _DS_ENV_CACHE
    with _DS_ENV_CACHE_LOCK:
        _DS_ENV_CACHE = None


def _default_ds_env_vars_doc() -> dict[str, Any]:
    return {
        "active_profile": "default",
        "profiles": ["default", "test", "prod"],
        "vars": [],
    }


def _normalize_ds_env_vars_doc(raw: Any) -> dict[str, Any]:
    """归一化并校验平台多目录/多数据库变量表结构。"""
    doc = raw if isinstance(raw, dict) else {}
    raw_profiles = doc.get("profiles") if isinstance(doc.get("profiles"), list) else []
    profiles: list[str] = []
    for p in raw_profiles:
        pn = str(p or "").strip()
        if pn and len(pn) <= 32 and re.match(r"^[A-Za-z0-9_\-\u4e00-\u9fa5]+$", pn) and pn not in profiles:
            profiles.append(pn)
    if "default" not in profiles:
        profiles.insert(0, "default")
    active = str(doc.get("active_profile") or "default").strip()
    if active not in profiles:
        active = "default"

    raw_vars = doc.get("vars") if isinstance(doc.get("vars"), list) else []
    seen_names: set[str] = set()
    norm_vars: list[dict[str, Any]] = []
    for item in raw_vars:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name or not _DS_VAR_NAME_RE.match(name):
            continue
        if name in seen_names:
            continue
        seen_names.add(name)
        kind = str(item.get("kind") or "general").strip().lower()
        if kind not in _DS_VAR_KINDS:
            kind = "general"
        desc = str(item.get("description") or "").strip()[:160]
        raw_vals = item.get("values") if isinstance(item.get("values"), dict) else {}
        vals: dict[str, str] = {}
        for p in profiles:
            vals[p] = str(raw_vals.get(p) if raw_vals.get(p) is not None else "").strip()
        # 兼容单值简写 value
        if not vals.get(active) and item.get("value") is not None:
            vals[active] = str(item.get("value") or "").strip()
        norm_vars.append({
            "name": name,
            "kind": kind,
            "description": desc,
            "values": vals,
        })
    return {
        "active_profile": active,
        "profiles": profiles,
        "vars": norm_vars,
    }


def _load_ds_env_vars_doc_cached() -> dict[str, Any]:
    """读取元库中的 `ds_env_vars`（按当前数据目录隔离缓存，避免测试切换临时库串数据）。"""
    global _DS_ENV_CACHE
    try:
        scope_key = str(get_sample_db_path().parent.resolve())
    except Exception:
        scope_key = ""
    with _DS_ENV_CACHE_LOCK:
        if _DS_ENV_CACHE is not None and _DS_ENV_CACHE[0] == scope_key:
            return _DS_ENV_CACHE[1]
    doc = _default_ds_env_vars_doc()
    try:
        with get_meta_conn() as conn:
            row = conn.execute(
                "SELECT value_json FROM system_settings WHERE key = ?",
                (DS_ENV_VARS_SETTING_KEY,),
            ).fetchone()
        if row and row["value_json"]:
            doc = _normalize_ds_env_vars_doc(json.loads(row["value_json"]))
    except Exception:
        doc = _default_ds_env_vars_doc()
    with _DS_ENV_CACHE_LOCK:
        _DS_ENV_CACHE = (scope_key, doc)
    return doc


def get_active_ds_env_map() -> tuple[dict[str, str], set[str]]:
    """返回当前激活环境下的变量值映射及目录类型变量集合。"""
    doc = _load_ds_env_vars_doc_cached()
    active = doc.get("active_profile") or "default"
    val_map: dict[str, str] = {}
    dir_names: set[str] = set()
    for item in doc.get("vars") or []:
        name = str(item.get("name") or "")
        if not name:
            continue
        vals = item.get("values") or {}
        v = str(vals.get(active) or "").strip()
        if not v and active != "default":
            v = str(vals.get("default") or "").strip()
        val_map[name] = v
        if item.get("kind") == "dir":
            dir_names.add(name)
    return val_map, dir_names


def _resolve_env_placeholders(val: Any) -> Any:
    """递归透明解密 enc:v1: 静态密文并解析 `${VAR}` 占位符（白名单宿主环境变量优先于平台变量表，严守密钥隔离）。"""
    if isinstance(val, str):
        if val.startswith("enc:v1:"):
            from backend.services.auth_service import decrypt_secret_value
            val = decrypt_secret_value(val)
        if "${" not in val:
            return val
        platform_map, dir_names = get_active_ds_env_map()

        def _safe_env_sub(m: re.Match) -> str:
            var_name = m.group(1)
            resolved_v = ""
            # 1. 白名单前缀宿主环境变量（保留原安全边界，彻底阻断宿主敏感密钥外泄）
            if var_name.startswith(("REPORT_DS_", "DS_ENV_", "REPORT_TEST_")):
                if var_name in os.environ:
                    resolved_v = os.environ.get(var_name, "")
                elif var_name in platform_map:
                    resolved_v = platform_map.get(var_name, "")
            elif var_name in platform_map:
                # 2. 平台已显式注册的命名变量，支持宿主 REPORT_DS_<NAME> 覆盖以便容器/运维注入
                env_override_key = f"REPORT_DS_{var_name}"
                if env_override_key in os.environ and os.environ.get(env_override_key, "") != "":
                    resolved_v = os.environ.get(env_override_key, "")
                else:
                    resolved_v = platform_map.get(var_name, "")
            else:
                return ""
            # 若目录变量值末尾带斜杠且紧随其后是 `/` 或 `\`，自动去掉末尾斜杠防止拼接出双斜杠
            end_pos = m.end()
            if resolved_v and (var_name in dir_names or (end_pos < len(val) and val[end_pos] in ("/", "\\"))):
                if end_pos < len(val) and val[end_pos] in ("/", "\\"):
                    stripped = resolved_v.rstrip("/\\")
                    # 保留纯根路径如 `C:` -> `C:` 拼 `/foo` 成为 `C:/foo`
                    if stripped:
                        resolved_v = stripped
            return resolved_v

        return _ENV_VAR_RE.sub(_safe_env_sub, val)
    if isinstance(val, dict):
        return {k: _resolve_env_placeholders(v) for k, v in val.items()}
    if isinstance(val, list):
        return [_resolve_env_placeholders(x) for x in val]
    return val


def _get_cached_excel_parsed(path_str: str, header_row: int = 1) -> dict[str, Any]:
    """按 `(绝对路径, mtime_ns, size, headerRow)` 缓存 Excel 解析结果，避免重复解析大文件。"""
    p = _assert_safe_local_data_path(path_str)
    if p.exists():
        st = p.stat()
        sig = (str(p), int(st.st_mtime_ns), int(st.st_size))
        ck = f"xlsx:{sig[0]}:{header_row}"
        with _FILE_PARSE_LOCK:
            hit = _FILE_PARSE_CACHE.get(ck)
            if hit and hit[0] == sig:
                return hit[1]
        parsed = parse_excel_file(str(p), header_row=header_row)
        with _FILE_PARSE_LOCK:
            if len(_FILE_PARSE_CACHE) >= 32:
                _FILE_PARSE_CACHE.pop(next(iter(_FILE_PARSE_CACHE)), None)
            _FILE_PARSE_CACHE[ck] = (sig, parsed)
        return parsed
    return parse_excel_file(str(p), header_row=header_row)


def _get_cached_efile_parsed(path_str: str) -> dict[str, Any]:
    """按 `(绝对路径, mtime_ns, size)` 缓存 E 文件解析结果。"""
    p = _assert_safe_local_data_path(path_str)
    if p.exists():
        st = p.stat()
        sig = (str(p), int(st.st_mtime_ns), int(st.st_size))
        ck = f"efile:{sig[0]}"
        with _FILE_PARSE_LOCK:
            hit = _FILE_PARSE_CACHE.get(ck)
            if hit and hit[0] == sig:
                return hit[1]
        parsed = parse_efile_text(read_efile_text(str(p))[0])
        with _FILE_PARSE_LOCK:
            if len(_FILE_PARSE_CACHE) >= 32:
                _FILE_PARSE_CACHE.pop(next(iter(_FILE_PARSE_CACHE)), None)
            _FILE_PARSE_CACHE[ck] = (sig, parsed)
        return parsed
    return parse_efile_text(read_efile_text(str(p))[0])


class ExternalConnPool:
    """线程安全的轻量级外部 SQL 连接池（按源类型+配置摘要分组，支持健康检查与空闲淘汰）。"""

    def __init__(self, max_idle_per_key: int = 4, idle_ttl_sec: float = 180.0) -> None:
        self._max_idle = max_idle_per_key
        self._idle_ttl = idle_ttl_sec
        self._lock = threading.Lock()
        self._buckets: dict[str, list[tuple[float, Any, str, str]]] = {}
        self.reused = 0
        self.created = 0

    @staticmethod
    def _make_key(ds_type: str, config: dict[str, Any]) -> str:
        raw = json.dumps({"t": ds_type, "c": config}, ensure_ascii=False, sort_keys=True, default=str)
        return f"{ds_type}:{hashlib.sha256(raw.encode('utf-8')).hexdigest()[:20]}"

    @staticmethod
    def _is_alive(conn: Any, protocol: str) -> bool:
        try:
            cur = conn.cursor()
            cur.execute("SELECT 1 FROM DUAL" if protocol == "oracle" else "SELECT 1")
            cur.fetchone()
            cur.close()
            return True
        except Exception:
            return False

    @staticmethod
    def _close_quiet(conn: Any) -> None:
        try:
            conn.close()
        except Exception:
            pass

    def acquire(self, ds_type: str, config: dict[str, Any]) -> tuple[str, Any, str, str]:
        resolved = _resolve_env_placeholders(config)
        key = self._make_key(ds_type, resolved)
        now = time.monotonic()
        stale: list[Any] = []
        cand: tuple[Any, str, str] | None = None
        with self._lock:
            bucket = self._buckets.get(key) or []
            kept: list[tuple[float, Any, str, str]] = []
            for ts, c, p, drv in bucket:
                if now - ts > self._idle_ttl:
                    stale.append(c)
                else:
                    kept.append((ts, c, p, drv))
            if kept:
                _, c, p, drv = kept.pop()
                cand = (c, p, drv)
            self._buckets[key] = kept
        for sc in stale:
            self._close_quiet(sc)
        if cand is not None:
            if self._is_alive(cand[0], cand[1]):
                with self._lock:
                    self.reused += 1
                return key, cand[0], cand[1], cand[2]
            self._close_quiet(cand[0])
        conn, protocol, driver_name = _open_external_sql(ds_type, resolved)
        with self._lock:
            self.created += 1
        return key, conn, protocol, driver_name

    def release(self, key: str, conn: Any, protocol: str, driver_name: str, healthy: bool = True) -> None:
        if not healthy:
            self._close_quiet(conn)
            return
        with self._lock:
            bucket = self._buckets.setdefault(key, [])
            if len(bucket) >= self._max_idle:
                self._close_quiet(conn)
                return
            bucket.append((time.monotonic(), conn, protocol, driver_name))

    def invalidate(self, ds_type: str = "", config: dict[str, Any] | None = None) -> int:
        with self._lock:
            if ds_type and config is not None:
                key = self._make_key(ds_type, _resolve_env_placeholders(config))
                items = self._buckets.pop(key, [])
            elif ds_type:
                keys = [k for k in self._buckets if k.startswith(f"{ds_type}:")]
                items = []
                for k in keys:
                    items.extend(self._buckets.pop(k, []))
            else:
                items = [it for b in self._buckets.values() for it in b]
                self._buckets.clear()
        for _, c, _, _ in items:
            self._close_quiet(c)
        return len(items)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            idle = sum(len(v) for v in self._buckets.values())
            return {
                "buckets": len(self._buckets),
                "idle_connections": idle,
                "reused": self.reused,
                "created": self.created,
            }


ext_conn_pool = ExternalConnPool()

# 底层协议对应的候选 Python 驱动列表（按优先级探测）
PROTOCOL_DRIVERS: dict[str, tuple[tuple[str, ...], str]] = {
    "mysql": (("pymysql",), "pip install pymysql"),
    "postgresql": (("psycopg", "psycopg2"), "pip install psycopg[binary]"),
    "kingbase": (("ksycopg2", "psycopg", "psycopg2"), "pip install psycopg[binary]"),
    "oracle": (("oracledb", "cx_Oracle"), "pip install oracledb"),
    "mssql": (("pyodbc", "pymssql"), "pip install pymssql  (或 pip install pyodbc)"),
    "dm": (("dmPython",), "pip install dmPython"),
    "duckdb": (("duckdb",), "pip install duckdb"),
    "mongodb": (("pymongo",), "pip install pymongo"),
    "redis": (("redis",), "pip install redis"),
    "milvus": (("pymilvus",), "内置 REST v2 开箱可用；或 pip install pymilvus"),
}

# 国内外主流数据源统一注册表
DATASOURCE_REGISTRY: list[dict[str, Any]] = [
    # 国产云原生与信创
    {
        "type": "polardb",
        "label": "PolarDB (阿里云)",
        "group": "domestic",
        "protocol": "mysql",
        "compat_modes": ["mysql", "postgresql", "oracle"],
        "default_port": 3306,
        "default_ports": {"mysql": 3306, "postgresql": 5432, "oracle": 1521},
        "query_kind": "sql",
    },
    {
        "type": "oceanbase",
        "label": "OceanBase (蚂蚁集团)",
        "group": "domestic",
        "protocol": "mysql",
        "compat_modes": ["mysql", "oracle"],
        "default_port": 2881,
        "default_ports": {"mysql": 2881, "oracle": 2881},
        "query_kind": "sql",
    },
    {
        "type": "gaussdb",
        "label": "GaussDB (华为云)",
        "group": "domestic",
        "protocol": "postgresql",
        "compat_modes": [],
        "default_port": 8000,
        "query_kind": "sql",
    },
    {
        "type": "tdsql",
        "label": "TDSQL (腾讯云)",
        "group": "domestic",
        "protocol": "mysql",
        "compat_modes": ["mysql", "postgresql"],
        "default_port": 3306,
        "default_ports": {"mysql": 3306, "postgresql": 5432},
        "query_kind": "sql",
    },
    {
        "type": "dm",
        "label": "达梦数据库 (DM)",
        "group": "domestic",
        "protocol": "dm",
        "compat_modes": [],
        "default_port": 5236,
        "query_kind": "sql",
    },
    {
        "type": "kingbase",
        "label": "人大金仓 (KingbaseES)",
        "group": "domestic",
        "protocol": "kingbase",
        "compat_modes": [],
        "default_port": 54321,
        "query_kind": "sql",
    },
    {
        "type": "tidb",
        "label": "TiDB",
        "group": "domestic",
        "protocol": "mysql",
        "compat_modes": [],
        "default_port": 4000,
        "query_kind": "sql",
    },
    # 国际主流关系型 / 分析型
    {
        "type": "mysql",
        "label": "MySQL / MariaDB",
        "group": "relational",
        "protocol": "mysql",
        "compat_modes": [],
        "default_port": 3306,
        "query_kind": "sql",
    },
    {
        "type": "postgresql",
        "label": "PostgreSQL",
        "group": "relational",
        "protocol": "postgresql",
        "compat_modes": [],
        "default_port": 5432,
        "query_kind": "sql",
    },
    {
        "type": "oracle",
        "label": "Oracle Database",
        "group": "relational",
        "protocol": "oracle",
        "compat_modes": [],
        "default_port": 1521,
        "query_kind": "sql",
    },
    {
        "type": "mssql",
        "label": "SQL Server (MSSQL)",
        "group": "relational",
        "protocol": "mssql",
        "compat_modes": [],
        "default_port": 1433,
        "query_kind": "sql",
    },
    {
        "type": "clickhouse",
        "label": "ClickHouse",
        "group": "relational",
        "protocol": "clickhouse_http",
        "compat_modes": [],
        "default_port": 8123,
        "builtin": True,
        "query_kind": "sql",
    },
    # NoSQL / 缓存 / 向量数据库
    {
        "type": "mongodb",
        "label": "MongoDB",
        "group": "nosql",
        "protocol": "mongodb",
        "compat_modes": [],
        "default_port": 27017,
        "query_kind": "mongodb",
    },
    {
        "type": "redis",
        "label": "Redis",
        "group": "nosql",
        "protocol": "redis",
        "compat_modes": [],
        "default_port": 6379,
        "query_kind": "redis",
    },
    {
        "type": "milvus",
        "label": "Milvus (向量数据库)",
        "group": "nosql",
        "protocol": "milvus",
        "compat_modes": [],
        "default_port": 19530,
        "builtin": True,
        "query_kind": "milvus",
    },
    # 本地文件与接口
    {
        "type": "sqlite",
        "label": "SQLite3",
        "group": "local",
        "protocol": "sqlite",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "sql",
    },
    {
        "type": "duckdb",
        "label": "DuckDB",
        "group": "local",
        "protocol": "duckdb",
        "compat_modes": [],
        "default_port": 0,
        "query_kind": "sql",
    },
    {
        "type": "api",
        "label": "REST API",
        "group": "local",
        "protocol": "api",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "api",
    },
    {
        "type": "json",
        "label": "JSON",
        "group": "local",
        "protocol": "json",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "json",
    },
    {
        "type": "csv",
        "label": "CSV",
        "group": "local",
        "protocol": "csv",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "csv",
    },
    {
        "type": "efile",
        "label": "E 文件 (.e / .qs / .dt)",
        "group": "local",
        "protocol": "efile",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "efile",
    },
    {
        "type": "excel",
        "label": "Excel 文件 (.xlsx / .xls)",
        "group": "local",
        "protocol": "excel",
        "compat_modes": [],
        "default_port": 0,
        "builtin": True,
        "query_kind": "excel",
    },
    {
        "type": "tdengine",
        "label": "TDengine 时序库",
        "group": "timeseries",
        "protocol": "tdengine",
        "compat_modes": [],
        "default_port": 6041,
        "builtin": True,
        "query_kind": "timeseries",
    },
    {
        "type": "influxdb",
        "label": "InfluxDB v2 时序库",
        "group": "timeseries",
        "protocol": "influxdb",
        "compat_modes": [],
        "default_port": 8086,
        "builtin": True,
        "query_kind": "timeseries",
    },
    {
        "type": "websocket",
        "label": "WebSocket 实时流",
        "group": "realtime",
        "protocol": "websocket",
        "compat_modes": [],
        "default_port": 80,
        "builtin": True,
        "query_kind": "realtime",
    },
    {
        "type": "mqtt",
        "label": "MQTT 物联网主题",
        "group": "realtime",
        "protocol": "mqtt",
        "compat_modes": [],
        "default_port": 1883,
        "builtin": False,
        "query_kind": "realtime",
    },
]

DATASOURCE_META_MAP: dict[str, dict[str, Any]] = {item["type"]: item for item in DATASOURCE_REGISTRY}
SUPPORTED_DATASOURCE_TYPES: tuple[str, ...] = tuple(item["type"] for item in DATASOURCE_REGISTRY)
EXTERNAL_SQL_TYPES: set[str] = {
    item["type"]
    for item in DATASOURCE_REGISTRY
    if item["query_kind"] == "sql" and item["type"] != "sqlite"
}
REDIS_READONLY_COMMANDS: set[str] = {
    "SCAN", "KEYS", "GET", "MGET", "HGETALL", "HGET", "HMGET", "HKEYS", "HLEN",
    "LRANGE", "LLEN", "SMEMBERS", "SCARD", "ZRANGE", "ZREVRANGE", "ZCARD",
    "TYPE", "TTL", "DBSIZE", "INFO",
}

_SSRF_SETTING_KEY = "security.ssrf_policy"


def get_ssrf_policy() -> dict[str, Any]:
    """读取 API 数据集与 Webhook 的 SSRF 防护策略（支持环境变量 REPORT_API_IP_WHITELIST 与持久化配置）。"""
    env_wl = [x.strip() for x in (os.environ.get("REPORT_API_IP_WHITELIST") or "").split(",") if x.strip()]
    env_force = (os.environ.get("REPORT_SSRF_PROTECT") or "").strip().lower()
    mode = (os.environ.get("REPORT_MODE") or "dev").strip().lower()
    default_enabled = True if (env_force in ("1", "true", "on") or mode == "prod") else False
    policy: dict[str, Any] = {
        "enabled": default_enabled,
        "block_private": True,
        "whitelist": list(env_wl),
    }
    try:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT value_json FROM system_settings WHERE key = ?", (_SSRF_SETTING_KEY,)).fetchone()
        if row and row["value_json"]:
            saved = json.loads(row["value_json"])
            if isinstance(saved, dict):
                if "enabled" in saved:
                    policy["enabled"] = bool(saved["enabled"])
                if "block_private" in saved:
                    policy["block_private"] = bool(saved["block_private"])
                if isinstance(saved.get("whitelist"), list):
                    merged = []
                    for item in list(saved["whitelist"]) + env_wl:
                        s = str(item or "").strip()
                        if s and s not in merged:
                            merged.append(s)
                    policy["whitelist"] = merged
    except Exception:
        pass
    return policy


def save_ssrf_policy(policy: dict[str, Any]) -> dict[str, Any]:
    """持久化保存 SSRF 防护开关与受信内网 IP/CIDR/域名白名单。"""
    wl = [str(x).strip() for x in (policy.get("whitelist") or []) if str(x).strip()]
    data = {
        "enabled": bool(policy.get("enabled", True)),
        "block_private": bool(policy.get("block_private", True)),
        "whitelist": wl,
    }
    with get_meta_conn() as conn:
        conn.execute(
            "INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            (_SSRF_SETTING_KEY, json.dumps(data, ensure_ascii=False), now_iso()),
        )
    return get_ssrf_policy()


def _host_in_whitelist(host: str, ip_objs: list[Any], whitelist: list[str]) -> bool:
    import ipaddress

    h_low = (host or "").strip().lower()
    for entry in whitelist:
        e = entry.strip().lower()
        if not e:
            continue
        if e == "*" or e == h_low or (e.startswith("*.") and h_low.endswith(e[1:])):
            return True
        try:
            net = ipaddress.ip_network(e, strict=False)
            for ip_o in ip_objs:
                if ip_o in net:
                    return True
        except ValueError:
            pass
    return False


def validate_api_url_ssrf(url: str, *, force_check: bool = False) -> None:
    """校验外部 API / Webhook URL 是否触犯 SSRF 内网访问策略。"""
    import ipaddress
    import socket
    from urllib.parse import urlparse

    u = (url or "").strip()
    parsed = urlparse(u)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("仅允许 http:// 或 https:// 协议访问")
    host = (parsed.hostname or "").strip()
    if not host:
        raise ValueError("目标主机地址不能为空")

    policy = get_ssrf_policy()
    if not force_check and not policy.get("enabled"):
        return

    ip_objs: list[Any] = []
    try:
        ip_objs.append(ipaddress.ip_address(host))
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
            for info in infos:
                addr = info[4][0]
                try:
                    ip_objs.append(ipaddress.ip_address(addr))
                except ValueError:
                    pass
        except OSError as exc:
            if not _host_in_whitelist(host, [], policy.get("whitelist") or []):
                raise ValueError(f"SSRF 防护拦截：目标主机 DNS 解析失败 ({host}): {exc}") from exc

    if _host_in_whitelist(host, ip_objs, policy.get("whitelist") or []):
        return

    if policy.get("block_private", True):
        if host.lower() in ("localhost", "ip6-localhost"):
            raise ValueError(f"SSRF 防护拦截：禁止访问本地回环地址 ({host})，如需放行请加入白名单")
        for ip_o in ip_objs:
            mapped = getattr(ip_o, "ipv4_mapped", None)
            check_ips = [ip_o] + ([mapped] if mapped is not None else [])
            for cip in check_ips:
                if (
                    cip.is_private
                    or cip.is_loopback
                    or cip.is_link_local
                    or cip.is_reserved
                    or cip.is_multicast
                    or cip.is_unspecified
                    or not cip.is_global
                ):
                    raise ValueError(f"SSRF 防护拦截：禁止访问内网、云元数据或非公网地址 ({host} -> {ip_o})，如需放行请加入白名单")


def _find_installed_driver(protocol: str) -> str | None:
    """探测某协议下本机首个可用的 Python 驱动模块名。"""
    entry = PROTOCOL_DRIVERS.get(protocol)
    if not entry:
        return None
    for mod_name in entry[0]:
        if importlib.util.find_spec(mod_name) is not None:
            return mod_name
    return None


def list_supported_datasource_types() -> list[dict[str, Any]]:
    """返回全部支持的数据源类型元数据及本机驱动就绪状态。"""
    out: list[dict[str, Any]] = []
    for item in DATASOURCE_REGISTRY:
        proto = item["protocol"]
        builtin = bool(item.get("builtin"))
        installed_mod = _find_installed_driver(proto)
        hint = PROTOCOL_DRIVERS.get(proto, ((), ""))[1]
        if item["type"] == "milvus":
            available = True
            driver_note = f"pymilvus ({installed_mod})" if installed_mod else "REST v2 (内置免驱动)"
        elif item["type"] == "clickhouse":
            available = True
            driver_note = "HTTP API (内置免驱动)"
        elif builtin:
            available = True
            driver_note = "内置就绪"
        else:
            available = installed_mod is not None
            driver_note = installed_mod or hint
        out.append({
            "type": item["type"],
            "label": item["label"],
            "group": item["group"],
            "protocol": proto,
            "compat_modes": item.get("compat_modes", []),
            "default_port": item.get("default_port", 0),
            "default_ports": item.get("default_ports", {}),
            "query_kind": item.get("query_kind", "sql"),
            "available": available,
            "driver": installed_mod or ("builtin" if builtin else ""),
            "driver_note": driver_note,
            "install_hint": "" if available else hint,
        })
    return out


def get_slow_queries(top_n: int = 5) -> list[dict[str, Any]]:
    """返回最近耗时最高的 Top N 查询记录。"""
    return sorted(list(_QUERY_LOG), key=lambda x: x["elapsed_ms"], reverse=True)[:top_n]


def _is_meta_db_file(target_path: Path) -> bool:
    """严格判断目标路径是否指向系统主元数据库 report.db（防硬链接/符号链接/大小写绕过）。"""
    try:
        from backend.db import get_meta_db_path
        meta_p = get_meta_db_path()
        if target_path.resolve() == meta_p.resolve():
            return True
        if target_path.exists() and meta_p.exists() and os.path.samefile(target_path, meta_p):
            return True
    except Exception:
        pass
    return False


_FORBIDDEN_LOCAL_FILENAMES = frozenset({
    "report.db",
    "ai_history.db",
    ".report_secret.key",
    ".env",
})


def _assert_safe_local_data_path(raw_path: str) -> Path:
    """校验本地数据文件路径安全边界：无条件封禁元库/密钥/系统目录，prod 或配置沙箱时强制白名单目录。"""
    cleaned = str(raw_path or "").strip()
    if not cleaned:
        raise ValueError("本地数据文件路径不能为空")
    p = Path(cleaned).expanduser()
    try:
        rp = p.resolve()
    except Exception:
        rp = p.absolute()

    if _is_meta_db_file(rp):
        raise ValueError("安全拦截：禁止将系统主元数据库 (report.db) 作为业务数据源读写")

    low_name = rp.name.lower()
    if low_name in _FORBIDDEN_LOCAL_FILENAMES or low_name.endswith(("-wal", "-shm", ".key", ".pem")):
        for base_bad in ("report.db", "ai_history.db", ".report_secret.key", ".env"):
            if low_name == base_bad or low_name.startswith(base_bad + "-"):
                raise ValueError(f"安全拦截：禁止读取系统内部敏感文件 ({rp.name})")
        if low_name in _FORBIDDEN_LOCAL_FILENAMES:
            raise ValueError(f"安全拦截：禁止读取系统内部敏感文件 ({rp.name})")

    rp_posix = rp.as_posix().lower()
    raw_posix = cleaned.replace("\\", "/").lower()
    rp_no_drive = re.sub(r"^[a-z]:", "", rp_posix)
    for sys_prefix in ("/etc/", "/proc/", "/sys/", "/root/", "c:/windows/", "c:/programdata/"):
        bare = sys_prefix.rstrip("/")
        if (
            rp_posix.startswith(sys_prefix) or rp_posix == bare
            or raw_posix.startswith(sys_prefix) or raw_posix == bare
            or rp_no_drive.startswith(sys_prefix) or rp_no_drive == bare
        ):
            raise ValueError(f"安全拦截：禁止访问系统敏感目录 ({rp})")

    from backend.services.auth_service import get_runtime_mode

    sandbox_env = (os.environ.get("REPORT_DATA_SANDBOX_DIR") or "").strip()
    if get_runtime_mode() == "prod" or sandbox_env:
        allowed_roots: list[Path] = []
        if sandbox_env:
            for seg in sandbox_env.split(os.pathsep):
                if seg.strip():
                    allowed_roots.append(Path(seg.strip()).expanduser().resolve())
        sample_p = get_sample_db_path().resolve()
        data_root = sample_p.parent
        allowed_roots.extend([
            (data_root / "uploads").resolve(),
            (data_root / "demo_db").resolve(),
        ])
        is_allowed = (rp == sample_p) or any(
            rp == root or root in rp.parents for root in allowed_roots
        )
        if not is_allowed:
            raise ValueError("安全拦截：当前文件不在允许的数据沙箱目录内（仅允许示例库、data/uploads、data/demo_db 或 REPORT_DATA_SANDBOX_DIR）")

    return rp


def _resolve_sqlite_path(raw_path: str) -> Path:
    cleaned = (raw_path or "").strip()
    if not cleaned or cleaned == ":sample:":
        return get_sample_db_path()
    return _assert_safe_local_data_path(cleaned)


def validate_readonly_sql(sql: str) -> None:
    stripped = (sql or "").strip().lstrip("(")
    if not stripped:
        raise ValueError("SQL 查询语句不能为空")
    upper = stripped.upper()
    if not (upper.startswith("SELECT") or upper.startswith("WITH")):
        raise ValueError("仅允许执行 SELECT / WITH 只读查询语句")
    if ";" in stripped.rstrip(";"):
        raise ValueError("不支持在单条数据集中执行多条分号分隔 SQL")
    if FORBIDDEN_SQL_PATTERN.search(stripped):
        raise ValueError("检测到非只读 SQL 关键字，已拦截执行")


_MACRO_IN_RE = re.compile(r"#\{\s*(in|inNum)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}")
_MACRO_LIKE_RE = re.compile(r"#\{\s*like\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}")
_MACRO_CONCAT_RE = re.compile(r"#\{\s*concat\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*,\s*(['\"])(.*?)\2\s*\)\s*\}")


def normalize_sql_and_params(
    sql: str,
    param_defs: list[dict[str, Any]],
    runtime_params: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any]]:
    raw_sql = sql.strip().rstrip(";")
    today = date.today()
    from backend.services.auth_service import get_current_user_ctx

    uctx = get_current_user_ctx()
    # 内置动态时间与只读用户/多租户系统上下文变量
    defaults: dict[str, Any] = {
        "_today": today.strftime("%Y-%m-%d"),
        "_month_start": today.strftime("%Y-%m-01"),
        "_year": str(today.year),
        "_now": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "sys_user": uctx.get("username", "anonymous"),
        "sys_role": uctx.get("role", "viewer"),
        "sys_tenant": uctx.get("tenant_id", "default"),
        "sys_lang": uctx.get("lang", "zh-CN"),
    }
    for p in param_defs or []:
        pname = p.get("name")
        if pname:
            defaults[pname] = p.get("default", "")

    _SYS_RESERVED_PARAMS = frozenset({"sys_user", "sys_role", "sys_tenant", "sys_lang"})
    bound: dict[str, Any] = dict(defaults)
    multi_lists: dict[str, list[str]] = {}
    if runtime_params:
        for k, v in runtime_params.items():
            if v is None or k == "__filters" or str(k) in _SYS_RESERVED_PARAMS:
                continue
            if isinstance(v, list):
                cleaned = [str(x).strip() for x in v if str(x).strip() != ""]
                bound[k] = ",".join(cleaned)
                if cleaned:
                    multi_lists[k] = cleaned
            else:
                sv = str(v)
                bound[k] = sv
                # 日期范围支持 "2026-01-01|2026-03-31" 自动展开为 k_start / k_end
                if "|" in sv:
                    p0, p1 = sv.split("|", 1)
                    bound[f"{k}_start"] = p0.strip()
                    bound[f"{k}_end"] = p1.strip()
                elif "," in sv:
                    parts = [x.strip() for x in sv.split(",") if x.strip()]
                    if len(parts) > 1:
                        multi_lists[k] = parts
    # 强制还原系统只读上下文变量，杜绝任何参数定义或请求载荷覆写
    for _sk in _SYS_RESERVED_PARAMS:
        bound[_sk] = defaults[_sk]

    macro_idx = 0

    def _expand_in_macro(m: re.Match[str]) -> str:
        nonlocal macro_idx
        kind, pname = m.group(1), m.group(2)
        vals = multi_lists.get(pname)
        if not vals:
            raw_v = str(bound.get(pname, "")).strip()
            vals = [x.strip() for x in raw_v.split(",") if x.strip()] if raw_v else []
        if not vals:
            mk = f"_m_{macro_idx}"
            macro_idx += 1
            bound[mk] = -999999999 if kind == "inNum" else "__EMPTY__"
            return f":{mk}"
        phs: list[str] = []
        for item in vals[:100]:
            mk = f"_m_{macro_idx}"
            macro_idx += 1
            if kind == "inNum":
                try:
                    bound[mk] = float(item) if "." in item else int(item)
                except ValueError:
                    bound[mk] = 0
            else:
                bound[mk] = item
            phs.append(f":{mk}")
        return ", ".join(phs)

    def _expand_like_macro(m: re.Match[str]) -> str:
        nonlocal macro_idx
        pname = m.group(1)
        val = str(bound.get(pname, "")).strip()
        mk = f"_m_{macro_idx}"
        macro_idx += 1
        bound[mk] = f"%{val}%"
        return f":{mk}"

    def _expand_concat_macro(m: re.Match[str]) -> str:
        nonlocal macro_idx
        pname, suffix = m.group(1), m.group(3)
        val = str(bound.get(pname, "")).strip()
        mk = f"_m_{macro_idx}"
        macro_idx += 1
        bound[mk] = f"{val}{suffix}" if val else ""
        return f":{mk}"

    normalized = _MACRO_IN_RE.sub(_expand_in_macro, raw_sql)
    normalized = _MACRO_LIKE_RE.sub(_expand_like_macro, normalized)
    normalized = _MACRO_CONCAT_RE.sub(_expand_concat_macro, normalized)
    normalized = HASH_PARAM_RE.sub(r":\1", normalized)

    # 对 SQL 中的 `IN (:param)` 自动安全展开为多参数绑定 `IN (:param__0, :param__1)`
    for k, vals in multi_lists.items():
        in_re = re.compile(rf"\bIN\s*\(\s*:{re.escape(k)}\s*\)", re.IGNORECASE)
        if in_re.search(normalized):
            phs = []
            for idx, item in enumerate(vals):
                sub_k = f"{k}__{idx}"
                bound[sub_k] = item
                phs.append(f":{sub_k}")
            normalized = in_re.sub(f"IN ({', '.join(phs)})", normalized)

    for pname in COLON_PARAM_RE.findall(normalized):
        bound.setdefault(pname, "")

    return normalized, bound


def _eval_computed_expr(expr: str, row: dict[str, Any]) -> Any:
    """安全求值单行派生计算列算术表达式（支持防除零）。"""
    ops = {
        ast.Add: operator.add,
        ast.Sub: operator.sub,
        ast.Mult: operator.mul,
        ast.Div: lambda a, b: a / b if b != 0 else 0.0,
        ast.Mod: lambda a, b: a % b if b != 0 else 0.0,
    }
    tree = ast.parse(expr, mode="eval")

    def _visit(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return _visit(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return float(node.value)
        if isinstance(node, ast.Name):
            val = row.get(node.id, 0)
            try:
                return float(val)
            except (TypeError, ValueError):
                return 0.0
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -_visit(node.operand)
        if isinstance(node, ast.BinOp) and type(node.op) in ops:
            return ops[type(node.op)](_visit(node.left), _visit(node.right))
        raise ValueError("派生列表达式仅支持字段名与基础四则运算")

    return round(_visit(tree), 4)


_WIN_FN_RE = re.compile(r"^\s*(RUNNING_SUM|PCT_TOTAL|RANK|MOM|YOY)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*$", re.IGNORECASE)


def _apply_computed_columns(
    fields: list[str],
    rows: list[dict[str, Any]],
    computed_cols: list[dict[str, Any]],
) -> tuple[list[str], list[dict[str, Any]]]:
    """计算单行四则派生列与零 SQL 窗口分析算子（RUNNING_SUM / PCT_TOTAL / RANK / MOM / YOY）。"""
    if not computed_cols:
        return fields, rows
    out_fields = list(fields)
    valid = []
    for c in computed_cols:
        cname = str(c.get("name") or "").strip()
        cexpr = str(c.get("expr") or "").strip()
        if cname and cexpr and IDENT_RE.match(cname):
            valid.append((cname, cexpr))
            if cname not in out_fields:
                out_fields.append(cname)
    if not valid or not rows:
        return out_fields, rows

    def _fnum(v: Any) -> float:
        try:
            return float(str(v).replace(",", ""))
        except (TypeError, ValueError):
            return 0.0

    for cname, cexpr in valid:
        wm = _WIN_FN_RE.match(cexpr)
        if wm:
            wfn = wm.group(1).upper()
            src_col = wm.group(2)
            vals = [_fnum(r.get(src_col)) for r in rows]
            if wfn == "RUNNING_SUM":
                acc = 0.0
                for r, v in zip(rows, vals):
                    acc += v
                    r[cname] = round(acc, 2)
            elif wfn == "PCT_TOTAL":
                tot = sum(vals)
                for r, v in zip(rows, vals):
                    r[cname] = round((v / tot) * 100.0, 2) if abs(tot) > 1e-12 else 0.0
            elif wfn == "RANK":
                order = sorted(vals, reverse=True)
                for r, v in zip(rows, vals):
                    r[cname] = order.index(v) + 1
            elif wfn == "MOM":
                for idx, (r, v) in enumerate(zip(rows, vals)):
                    if idx == 0 or abs(vals[idx - 1]) < 1e-12:
                        r[cname] = 0.0
                    else:
                        r[cname] = round(((v - vals[idx - 1]) / abs(vals[idx - 1])) * 100.0, 2)
            elif wfn == "YOY":
                lag = 12 if len(vals) > 12 else max(1, len(vals) // 2)
                for idx, (r, v) in enumerate(zip(rows, vals)):
                    if idx < lag or abs(vals[idx - lag]) < 1e-12:
                        r[cname] = 0.0
                    else:
                        r[cname] = round(((v - vals[idx - lag]) / abs(vals[idx - lag])) * 100.0, 2)
        else:
            for row in rows:
                try:
                    row[cname] = _eval_computed_expr(cexpr, row)
                except Exception:
                    row[cname] = 0.0
    return out_fields, rows


def _mask_value(val: Any, rule: str) -> Any:
    """按脱敏规则对敏感字段值做不可逆展示脱敏。"""
    if val is None or not rule or rule == "none":
        return val
    s = str(val)
    if not s:
        return val
    r = rule.lower()
    if r == "phone":
        return f"{s[:3]}****{s[-4:]}" if len(s) >= 7 else f"{s[:1]}***"
    if r == "idcard":
        return f"{s[:6]}********{s[-4:]}" if len(s) >= 12 else f"{s[:2]}****{s[-2:]}"
    if r == "bankcard":
        return f"{s[:4]} **** **** {s[-4:]}" if len(s) >= 10 else f"****{s[-4:]}"
    if r == "email" and "@" in s:
        local, dom = s.split("@", 1)
        return f"{local[:2]}***@{dom}"
    if r == "name":
        return f"{s[0]}{'*' * max(1, len(s) - 1)}"
    return s


def _apply_field_masking(
    rows: list[dict[str, Any]],
    field_meta: dict[str, Any] | None,
    force_mask: bool = False,
) -> list[dict[str, Any]]:
    """根据 field_meta.maskRule 对非管理员角色或强制脱敏请求自动脱敏返回行。"""
    if not rows or not isinstance(field_meta, dict):
        return rows
    rules = {
        k: str((v or {}).get("maskRule") or "none").strip().lower()
        for k, v in field_meta.items()
        if isinstance(v, dict) and str((v or {}).get("maskRule") or "none").strip().lower() not in ("", "none")
    }
    if not rules:
        return rows
    from backend.services.auth_service import get_current_user_ctx

    uctx = get_current_user_ctx()
    if not force_mask and uctx.get("role") == "admin":
        return rows
    out: list[dict[str, Any]] = []
    for r in rows:
        nr = dict(r)
        for col, mrule in rules.items():
            if col in nr:
                nr[col] = _mask_value(nr[col], mrule)
        out.append(nr)
    return out


def _resolve_protocol(ds_type: str, config: dict[str, Any]) -> str:
    """解析数据源实际使用的底层连接协议（支持 PolarDB/OceanBase/TDSQL 多兼容模式）。"""
    ds_type = (ds_type or "").lower()
    meta = DATASOURCE_META_MAP.get(ds_type)
    if not meta:
        raise ValueError(f"不支持的数据源类型: {ds_type}")
    compat = str(config.get("compatMode") or "").lower().strip()
    if compat and compat in (meta.get("compat_modes") or []):
        return compat
    return str(meta["protocol"])


def _import_protocol_driver(ds_type: str, protocol: str) -> tuple[str, Any]:
    """按候选列表延迟导入第三方数据库驱动；缺失时返回清晰的安装指引。"""
    entry = PROTOCOL_DRIVERS.get(protocol)
    if not entry:
        raise ValueError(f"未知协议: {protocol}")
    candidates, hint = entry
    for mod_name in candidates:
        try:
            return mod_name, importlib.import_module(mod_name)
        except ImportError:
            continue
    label = (DATASOURCE_META_MAP.get(ds_type) or {}).get("label", ds_type.upper())
    raise RuntimeError(f"连接 {label}（{protocol.upper()} 协议）需要可选驱动，请先执行: {hint}")


def _to_json_safe(val: Any) -> Any:
    """将数据库常见非 JSON 原生对象（日期、Decimal、向量、ObjectId 等）转为可展示值。"""
    if val is None or isinstance(val, (str, int, float, bool)):
        return val
    if isinstance(val, (datetime, date)):
        return val.isoformat(sep=" ") if isinstance(val, datetime) else val.isoformat()
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace")
    if isinstance(val, list):
        if len(val) > 12 and all(isinstance(x, (int, float)) for x in val[:6]):
            head = ", ".join(f"{x:.4f}" if isinstance(x, float) else str(x) for x in val[:4])
            return f"vec[{len(val)}]({head}, ...)"
        return json.dumps([_to_json_safe(x) for x in val], ensure_ascii=False)
    if isinstance(val, dict):
        return json.dumps({str(k): _to_json_safe(v) for k, v in val.items()}, ensure_ascii=False)
    return str(val)


def _flatten_doc(doc: dict[str, Any], prefix: str = "", max_depth: int = 2) -> dict[str, Any]:
    """将嵌套文档（MongoDB / Milvus）轻度展平为适合表格渲染的一维行字典。"""
    out: dict[str, Any] = {}
    for k, v in doc.items():
        key = f"{prefix}.{k}" if prefix else str(k)
        if isinstance(v, dict) and max_depth > 0 and len(v) <= 8:
            out.update(_flatten_doc(v, key, max_depth - 1))
        else:
            out[key] = _to_json_safe(v)
    return out


def _compose_oceanbase_user(config: dict[str, Any]) -> str:
    """自动组装 OceanBase 用户名格式：user@tenant#cluster。"""
    user = str(config.get("user") or "root").strip()
    tenant = str(config.get("tenant") or "").strip()
    cluster = str(config.get("cluster") or "").strip()
    if tenant and "@" not in user:
        user = f"{user}@{tenant}"
    if cluster and "#" not in user:
        user = f"{user}#{cluster}"
    return user


def _open_external_sql(ds_type: str, config: dict[str, Any]) -> tuple[Any, str, str]:
    """打开外部 SQL 数据库连接，返回 (conn, protocol, driver_name)。"""
    config = _resolve_env_placeholders(config or {})
    protocol = _resolve_protocol(ds_type, config)
    meta = DATASOURCE_META_MAP.get(ds_type, {})
    default_port = (meta.get("default_ports") or {}).get(protocol) or meta.get("default_port") or 3306
    mod_name, mod = _import_protocol_driver(ds_type, protocol)

    if protocol == "duckdb":
        raw_duck_path = str(config.get("path") or "").strip()
        if raw_duck_path and raw_duck_path != ":memory:":
            duck_db_arg = str(_assert_safe_local_data_path(raw_duck_path))
            read_only = True
        else:
            duck_db_arg = ":memory:"
            read_only = False
        conn = mod.connect(database=duck_db_arg, read_only=read_only)
        try:
            conn.execute("SET enable_external_access = false")
        except Exception as exc:
            try:
                conn.close()
            except Exception:
                pass
            raise ValueError(f"安全拦截：DuckDB 无法启用外部访问隔离 (enable_external_access=false): {exc}") from exc
        return conn, protocol, mod_name

    if protocol == "mysql":
        user = _compose_oceanbase_user(config) if ds_type == "oceanbase" else (config.get("user") or "root")
        kwargs: dict[str, Any] = {
            "host": config.get("host") or "127.0.0.1",
            "port": int(config.get("port") or default_port),
            "user": user,
            "password": config.get("password") or "",
            "database": config.get("database") or "",
            "charset": config.get("charset") or "utf8mb4",
            "connect_timeout": 6,
        }
        if config.get("ssl"):
            kwargs["ssl"] = {"ssl": {}}
        return mod.connect(**kwargs), protocol, mod_name

    if protocol in ("postgresql", "kingbase"):
        conn = mod.connect(
            host=config.get("host") or "127.0.0.1",
            port=int(config.get("port") or default_port),
            user=config.get("user") or "postgres",
            password=config.get("password") or "",
            dbname=config.get("database") or "",
            connect_timeout=6,
        )
        schema = str(config.get("schema") or "").strip()
        if schema and IDENT_RE.match(schema):
            try:
                cur = conn.cursor()
                cur.execute(f'SET search_path TO "{schema}", public')
                cur.close()
            except Exception:
                pass
        return conn, protocol, mod_name

    if protocol == "oracle":
        host = config.get("host") or "127.0.0.1"
        port = int(config.get("port") or default_port)
        svc = (config.get("serviceName") or config.get("database") or "ORCL").strip()
        user = _compose_oceanbase_user(config) if ds_type == "oceanbase" else (config.get("user") or "")
        dsn = config.get("dsn") or f"{host}:{port}/{svc}"
        return mod.connect(user=user, password=config.get("password") or "", dsn=dsn), protocol, mod_name

    if protocol == "dm":
        conn = mod.connect(
            user=config.get("user") or "SYSDBA",
            password=config.get("password") or "",
            server=config.get("host") or "127.0.0.1",
            port=int(config.get("port") or default_port),
        )
        schema = str(config.get("schema") or config.get("database") or "").strip()
        if schema and IDENT_RE.match(schema):
            try:
                cur = conn.cursor()
                cur.execute(f'SET SCHEMA "{schema}"')
                cur.close()
            except Exception:
                pass
        return conn, protocol, mod_name

    if protocol == "mssql":
        if mod_name == "pymssql":
            conn = mod.connect(
                server=config.get("host") or "127.0.0.1",
                port=int(config.get("port") or default_port),
                user=config.get("user") or "sa",
                password=config.get("password") or "",
                database=config.get("database") or "",
                login_timeout=6,
            )
            return conn, protocol, mod_name
        dsn = config.get("dsn") or (
            f"DRIVER={{ODBC Driver 17 for SQL Server}};SERVER={config.get('host', '127.0.0.1')},{config.get('port', default_port)};"
            f"DATABASE={config.get('database', '')};UID={config.get('user', '')};PWD={config.get('password', '')}"
        )
        return mod.connect(dsn, timeout=6), protocol, mod_name

    raise ValueError(f"不支持的外部 SQL 协议: {protocol}")


def _clickhouse_http_query(config: dict[str, Any], sql: str, limit: int = 2000) -> tuple[list[str], list[dict[str, Any]]]:
    """零依赖通过 ClickHouse HTTP Interface 执行只读查询并返回标准列与行。"""
    scheme = "https" if config.get("ssl") else "http"
    host = (config.get("host") or "127.0.0.1").strip()
    port = int(config.get("port") or 8123)
    base_url = (config.get("url") or f"{scheme}://{host}:{port}/").rstrip("/") + "/"
    params: dict[str, str] = {}
    if config.get("database"):
        params["database"] = str(config["database"])
    headers: dict[str, str] = {}
    if config.get("user"):
        headers["X-ClickHouse-User"] = str(config["user"])
    if config.get("password"):
        headers["X-ClickHouse-Key"] = str(config["password"])
    body_sql = sql.strip().rstrip(";")
    if "FORMAT " not in body_sql.upper():
        body_sql = f"{body_sql} FORMAT JSON"
    validate_api_url_ssrf(base_url)
    with httpx.Client(timeout=12.0, follow_redirects=False) as client:
        resp = client.post(base_url, params=params, headers=headers, content=body_sql.encode("utf-8"))
        if resp.status_code >= 400:
            raise RuntimeError(f"ClickHouse HTTP {resp.status_code}: {resp.text[:300]}")
        payload = resp.json()
    fields = [m["name"] for m in (payload.get("meta") or [])]
    data_rows = (payload.get("data") or [])[:limit]
    rows = [{k: _to_json_safe(r.get(k)) for k in fields} for r in data_rows] if fields else []
    return fields, rows


def _open_mongodb(config: dict[str, Any]) -> tuple[Any, Any]:
    """打开 MongoDB 客户端与目标数据库。"""
    _, pymongo = _import_protocol_driver("mongodb", "mongodb")
    uri = (config.get("uri") or "").strip()
    if uri:
        client = pymongo.MongoClient(uri, serverSelectionTimeoutMS=5000)
    else:
        kwargs: dict[str, Any] = {
            "host": config.get("host") or "127.0.0.1",
            "port": int(config.get("port") or 27017),
            "serverSelectionTimeoutMS": 5000,
        }
        if config.get("user"):
            kwargs["username"] = str(config["user"])
            kwargs["password"] = str(config.get("password") or "")
            if config.get("authSource"):
                kwargs["authSource"] = str(config["authSource"])
        client = pymongo.MongoClient(**kwargs)
    db_name = str(config.get("database") or "").strip()
    db = client[db_name] if db_name else client.get_default_database()
    return client, db


def _open_redis(config: dict[str, Any]) -> Any:
    """打开 Redis 客户端连接。"""
    _, redis_mod = _import_protocol_driver("redis", "redis")
    return redis_mod.Redis(
        host=config.get("host") or "127.0.0.1",
        port=int(config.get("port") or 6379),
        password=(config.get("password") or None),
        db=int(config.get("db") or 0),
        ssl=bool(config.get("ssl")),
        decode_responses=True,
        socket_connect_timeout=5,
        socket_timeout=8,
    )


def _milvus_rest_base(config: dict[str, Any]) -> tuple[str, dict[str, str], str]:
    """构造 Milvus v2 RESTful HTTP API 基础地址、认证头与库名。"""
    uri = (config.get("uri") or "").strip()
    if uri:
        base = uri.rstrip("/")
    else:
        scheme = "https" if config.get("ssl") else "http"
        host = (config.get("host") or "127.0.0.1").strip()
        port = int(config.get("port") or 19530)
        base = f"{scheme}://{host}:{port}"
    headers: dict[str, str] = {"Content-Type": "application/json"}
    token = (config.get("token") or "").strip()
    if not token and config.get("user"):
        token = f"{config.get('user')}:{config.get('password') or ''}"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    db_name = str(config.get("database") or "default").strip() or "default"
    return base, headers, db_name


def _milvus_rest_call(config: dict[str, Any], endpoint: str, body: dict[str, Any]) -> Any:
    """零依赖调用 Milvus v2 RESTful 接口。"""
    base, headers, db_name = _milvus_rest_base(config)
    req_body = dict(body)
    if db_name and "dbName" not in req_body:
        req_body["dbName"] = db_name
    target_url = f"{base}{endpoint}"
    validate_api_url_ssrf(target_url)
    with httpx.Client(timeout=12.0, follow_redirects=False) as client:
        resp = client.post(target_url, headers=headers, json=req_body)
        if resp.status_code >= 400:
            raise RuntimeError(f"Milvus HTTP {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
    code = data.get("code", 0)
    if code not in (0, 200):
        raise RuntimeError(f"Milvus 错误({code}): {data.get('message') or data}")
    return data.get("data")


def _subst_query_params(raw_text: str, param_defs: list[dict[str, Any]], runtime_params: dict[str, Any] | None) -> str:
    """将非 SQL 查询文本（MongoDB / Redis / Milvus）中的 #{param} 替换为安全值。"""
    _, bound = normalize_sql_and_params("SELECT 1", param_defs, runtime_params)
    def _rep(m: re.Match[str]) -> str:
        return str(bound.get(m.group(1), ""))
    return HASH_PARAM_RE.sub(_rep, raw_text or "")


def _execute_mongodb_query(
    config: dict[str, Any],
    query_text: str,
    param_defs: list[dict[str, Any]],
    runtime_params: dict[str, Any] | None,
    limit: int,
) -> tuple[list[str], list[dict[str, Any]]]:
    """执行 MongoDB 只读查询（支持 find 与只读 aggregate pipeline）。"""
    text = _subst_query_params(query_text, param_defs, runtime_params).strip()
    if not text:
        raise ValueError('MongoDB 查询不能为空，示例：{"collection":"orders","filter":{},"limit":100}')
    spec = json.loads(text)
    if not isinstance(spec, dict) or not spec.get("collection"):
        raise ValueError("MongoDB 查询 JSON 必须包含 collection 字段")
    coll_name = str(spec["collection"])
    eff_limit = min(int(spec.get("limit") or limit), limit)
    client, db = _open_mongodb(config)
    try:
        coll = db[coll_name]
        if "pipeline" in spec:
            pipeline = spec["pipeline"]
            if not isinstance(pipeline, list):
                raise ValueError("pipeline 必须为 JSON 数组")
            for stage in pipeline:
                if isinstance(stage, dict) and any(k in ("$out", "$merge") for k in stage.keys()):
                    raise ValueError("禁止在聚合管道中使用 $out / $merge 写操作")
            docs = list(coll.aggregate(pipeline + [{"$limit": eff_limit}]))
        else:
            filt = spec.get("filter") if isinstance(spec.get("filter"), dict) else {}
            proj = spec.get("projection") if isinstance(spec.get("projection"), dict) else None
            cursor = coll.find(filt, proj)
            if isinstance(spec.get("sort"), dict) and spec["sort"]:
                cursor = cursor.sort(list(spec["sort"].items()))
            docs = list(cursor.limit(eff_limit))
        flat_rows = [_flatten_doc(d) if isinstance(d, dict) else {"value": _to_json_safe(d)} for d in docs]
        return _normalize_records(flat_rows)
    finally:
        client.close()


def _execute_redis_query(
    config: dict[str, Any],
    query_text: str,
    param_defs: list[dict[str, Any]],
    runtime_params: dict[str, Any] | None,
    limit: int,
) -> tuple[list[str], list[dict[str, Any]]]:
    """执行 Redis 安全只读命令并将键值结构转换为二维表格。"""
    text = _subst_query_params(query_text, param_defs, runtime_params).strip() or "SCAN * 100"
    if text.startswith("{"):
        spec = json.loads(text)
        cmd = str(spec.get("command") or "SCAN").upper()
        args = [str(a) for a in (spec.get("args") or [])]
    else:
        tokens = shlex.split(text)
        cmd = tokens[0].upper()
        args = tokens[1:]

    if cmd not in REDIS_READONLY_COMMANDS:
        raise ValueError(f"Redis 仅允许只读命令（已拦截 {cmd}），支持: {', '.join(sorted(REDIS_READONLY_COMMANDS))}")

    r = _open_redis(config)
    try:
        rows: list[dict[str, Any]] = []
        if cmd in ("SCAN", "KEYS"):
            pattern = args[0] if args else "*"
            max_cnt = min(int(args[1]) if len(args) > 1 and args[1].isdigit() else 100, limit)
            for k in r.scan_iter(match=pattern, count=min(max_cnt, 200)):
                ktype = r.type(k)
                ttl = r.ttl(k)
                if ktype == "string":
                    val = r.get(k)
                elif ktype == "hash":
                    val = json.dumps(r.hgetall(k), ensure_ascii=False)
                elif ktype == "list":
                    val = json.dumps(r.lrange(k, 0, 20), ensure_ascii=False)
                elif ktype == "set":
                    val = json.dumps(list(r.smembers(k))[:20], ensure_ascii=False)
                elif ktype == "zset":
                    val = json.dumps(r.zrange(k, 0, 20, withscores=True), ensure_ascii=False)
                else:
                    val = ""
                rows.append({"key": k, "type": ktype, "ttl": ttl, "value": val})
                if len(rows) >= max_cnt:
                    break
        elif cmd == "HGETALL" and args:
            data = r.hgetall(args[0])
            rows = [{"field": k, "value": v} for k, v in list(data.items())[:limit]]
        elif cmd == "LRANGE" and args:
            start = int(args[1]) if len(args) > 1 else 0
            stop = int(args[2]) if len(args) > 2 else min(limit - 1, 200)
            items = r.lrange(args[0], start, stop)
            rows = [{"index": start + idx, "value": v} for idx, v in enumerate(items[:limit])]
        elif cmd in ("ZRANGE", "ZREVRANGE") and args:
            start = int(args[1]) if len(args) > 1 else 0
            stop = int(args[2]) if len(args) > 2 else min(limit - 1, 200)
            fn = r.zrange if cmd == "ZRANGE" else r.zrevrange
            items = fn(args[0], start, stop, withscores=True)
            rows = [{"rank": idx + 1, "member": m, "score": sc} for idx, (m, sc) in enumerate(items[:limit])]
        elif cmd == "SMEMBERS" and args:
            rows = [{"member": m} for m in list(r.smembers(args[0]))[:limit]]
        elif cmd == "INFO":
            info = r.info(args[0] if args else None)
            rows = [{"metric": k, "value": _to_json_safe(v)} for k, v in list(info.items())[:limit]]
        elif cmd == "GET" and args:
            rows = [{"key": args[0], "value": r.get(args[0])}]
        else:
            res = r.execute_command(cmd, *args)
            rows = [{"command": cmd, "result": _to_json_safe(res)}]
        return _normalize_records(rows)
    finally:
        r.close()


def _execute_milvus_query(
    config: dict[str, Any],
    query_text: str,
    param_defs: list[dict[str, Any]],
    runtime_params: dict[str, Any] | None,
    limit: int,
) -> tuple[list[str], list[dict[str, Any]]]:
    """执行 Milvus 标量查询(query)或向量相似度检索(search)，自动兼容 pymilvus 与内置 REST v2。"""
    text = _subst_query_params(query_text, param_defs, runtime_params).strip()
    if not text:
        raise ValueError('Milvus 查询不能为空，示例：{"collection":"docs","action":"query","filter":"","output_fields":["id","title"],"limit":50}')
    spec = json.loads(text)
    if not isinstance(spec, dict) or not spec.get("collection"):
        raise ValueError("Milvus 查询 JSON 必须包含 collection 字段")

    coll = str(spec["collection"])
    action = str(spec.get("action") or ("search" if spec.get("data") else "query")).lower()
    eff_limit = min(int(spec.get("limit") or 50), limit)
    out_fields = spec.get("output_fields") or spec.get("outputFields") or ["*"]
    filt = str(spec.get("filter") or "")

    use_rest = bool(config.get("useRestApi")) or (_find_installed_driver("milvus") is None)
    raw_items: list[dict[str, Any]] = []

    if not use_rest:
        _, pymilvus = _import_protocol_driver("milvus", "milvus")
        base_uri, _, db_name = _milvus_rest_base(config)
        token = (config.get("token") or "").strip()
        if not token and config.get("user"):
            token = f"{config.get('user')}:{config.get('password') or ''}"
        client = pymilvus.MilvusClient(uri=base_uri, token=token, db_name=db_name)
        try:
            if action == "search":
                res = client.search(
                    collection_name=coll,
                    data=spec.get("data") or [],
                    anns_field=spec.get("anns_field") or spec.get("annsField") or "",
                    filter=filt,
                    limit=eff_limit,
                    output_fields=out_fields,
                )
                for q_idx, hits in enumerate(res or []):
                    for h in hits:
                        item = {"query_idx": q_idx, "id": h.get("id"), "distance": h.get("distance")}
                        if isinstance(h.get("entity"), dict):
                            item.update(h["entity"])
                        raw_items.append(item)
            else:
                raw_items = list(client.query(collection_name=coll, filter=filt or "id >= 0", output_fields=out_fields, limit=eff_limit) or [])
        finally:
            client.close()
    else:
        if action == "search":
            body: dict[str, Any] = {
                "collectionName": coll,
                "data": spec.get("data") or [],
                "limit": eff_limit,
                "outputFields": out_fields,
            }
            if spec.get("anns_field") or spec.get("annsField"):
                body["annsField"] = spec.get("anns_field") or spec.get("annsField")
            if filt:
                body["filter"] = filt
            data = _milvus_rest_call(config, "/v2/vectordb/entities/search", body) or []
            raw_items = list(data) if isinstance(data, list) else []
        else:
            body = {
                "collectionName": coll,
                "filter": filt,
                "limit": eff_limit,
                "outputFields": out_fields,
            }
            data = _milvus_rest_call(config, "/v2/vectordb/entities/query", body) or []
            raw_items = list(data) if isinstance(data, list) else []

    flat_rows = [_flatten_doc(item) if isinstance(item, dict) else {"value": _to_json_safe(item)} for item in raw_items]
    return _normalize_records(flat_rows)


def _extract_json_path(payload: Any, path: str) -> Any:
    if not path:
        return payload
    cur = payload
    for seg in path.split("."):
        seg = seg.strip()
        if not seg:
            continue
        if isinstance(cur, dict) and seg in cur:
            cur = cur[seg]
        elif isinstance(cur, list) and seg.isdigit():
            cur = cur[int(seg)]
        else:
            return []
    return cur


def _normalize_records(data: Any) -> tuple[list[str], list[dict[str, Any]]]:
    if isinstance(data, dict):
        rows = [data]
    elif isinstance(data, list):
        rows = [item if isinstance(item, dict) else {"value": item} for item in data]
    else:
        rows = []

    fields: list[str] = []
    seen: set[str] = set()
    for r in rows[:50]:
        for k in r.keys():
            ks = str(k)
            if ks not in seen:
                seen.add(ks)
                fields.append(ks)
    return fields, rows


def test_datasource_connection(ds_type: str, config: dict[str, Any]) -> dict[str, Any]:
    ds_type = (ds_type or "").lower()
    config = _resolve_env_placeholders(config or {})
    if ds_type == "sqlite":
        db_path = _resolve_sqlite_path(config.get("path", ""))
        if not db_path.exists():
            return {"ok": False, "message": f"SQLite 文件不存在: {db_path}"}
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=10.0)
        try:
            conn.execute("PRAGMA busy_timeout = 10000")
            tables = [
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
                ).fetchall()
            ]
            return {"ok": True, "message": f"连接成功，共发现 {len(tables)} 张表/视图", "tables": tables}
        finally:
            conn.close()

    if ds_type == "clickhouse":
        _clickhouse_http_query(config, "SELECT 1 AS ok", limit=1)
        return {"ok": True, "message": "ClickHouse HTTP 连接成功"}

    if ds_type in EXTERNAL_SQL_TYPES:
        conn, protocol, driver_name = _open_external_sql(ds_type, config)
        try:
            cur = conn.cursor()
            ping_sql = "SELECT 1 FROM DUAL" if protocol in ("oracle", "dm") else "SELECT 1"
            cur.execute(ping_sql)
            cur.fetchone()
            label = (DATASOURCE_META_MAP.get(ds_type) or {}).get("label", ds_type.upper())
            return {"ok": True, "message": f"{label} 连接成功 ({protocol.upper()} / {driver_name})"}
        finally:
            conn.close()

    if ds_type == "mongodb":
        client, db = _open_mongodb(config)
        try:
            client.admin.command("ping")
            colls = db.list_collection_names()
            return {"ok": True, "message": f"MongoDB 连接成功，共 {len(colls)} 个集合", "tables": colls[:100]}
        finally:
            client.close()

    if ds_type == "redis":
        r = _open_redis(config)
        try:
            r.ping()
            size = r.dbsize()
            return {"ok": True, "message": f"Redis 连接成功，当前库共 {size} 个键"}
        finally:
            r.close()

    if ds_type == "milvus":
        use_rest = bool(config.get("useRestApi")) or (_find_installed_driver("milvus") is None)
        if not use_rest:
            _, pymilvus = _import_protocol_driver("milvus", "milvus")
            base_uri, _, db_name = _milvus_rest_base(config)
            token = (config.get("token") or "").strip()
            if not token and config.get("user"):
                token = f"{config.get('user')}:{config.get('password') or ''}"
            client = pymilvus.MilvusClient(uri=base_uri, token=token, db_name=db_name)
            try:
                colls = list(client.list_collections() or [])
                return {"ok": True, "message": f"Milvus (pymilvus) 连接成功，共 {len(colls)} 个集合", "tables": colls}
            finally:
                client.close()
        colls = _milvus_rest_call(config, "/v2/vectordb/collections/list", {}) or []
        return {"ok": True, "message": f"Milvus (REST v2) 连接成功，共 {len(colls)} 个集合", "tables": list(colls)}

    if ds_type == "api":
        url = (config.get("url") or "").strip()
        if not url:
            return {"ok": False, "message": "API 地址不能为空"}
        validate_api_url_ssrf(url)
        method = (config.get("method") or "GET").upper()
        headers = config.get("headers") if isinstance(config.get("headers"), dict) else {}
        with httpx.Client(timeout=8.0) as client:
            resp = client.request(method, url, headers=headers)
            resp.raise_for_status()
            return {"ok": True, "message": f"HTTP {resp.status_code} 连接正常"}

    if ds_type == "tdengine":
        host = (config.get("host") or "127.0.0.1").strip()
        port = int(config.get("port") or 6041)
        db_name = (config.get("database") or "").strip()
        url = f"http://{host}:{port}/rest/sql/{db_name}" if db_name else f"http://{host}:{port}/rest/sql"
        validate_api_url_ssrf(url)
        auth = (str(config.get("user") or "root"), str(config.get("password") or "taosdata"))
        with httpx.Client(timeout=8.0) as client:
            resp = client.post(url, content="SELECT SERVER_VERSION()", auth=auth)
            resp.raise_for_status()
            return {"ok": True, "message": f"TDengine REST 连接成功 (HTTP {resp.status_code})"}

    if ds_type == "influxdb":
        url = (config.get("url") or f"http://{config.get('host', '127.0.0.1')}:{int(config.get('port') or 8086)}").rstrip("/")
        validate_api_url_ssrf(url)
        headers = {}
        if config.get("token"):
            headers["Authorization"] = f"Token {config['token']}"
        with httpx.Client(timeout=8.0) as client:
            resp = client.get(f"{url}/health", headers=headers)
            resp.raise_for_status()
            return {"ok": True, "message": f"InfluxDB v2 连接成功 (HTTP {resp.status_code})"}

    if ds_type == "websocket":
        url = (config.get("url") or "").strip()
        if not url.startswith(("ws://", "wss://")):
            return {"ok": False, "message": "WebSocket 地址必须以 ws:// 或 wss:// 开头"}
        return {"ok": True, "message": f"WebSocket 实时流地址校验通过 ({url})"}

    if ds_type == "mqtt":
        host = (config.get("host") or "").strip()
        if not host:
            return {"ok": False, "message": "MQTT Broker 主机地址不能为空"}
        return {"ok": True, "message": f"MQTT Broker 配置有效 ({host}:{int(config.get('port') or 1883)})"}

    if ds_type == "json":
        raw = config.get("data", [])
        if isinstance(raw, str):
            raw = json.loads(raw)
        fields, rows = _normalize_records(raw)
        return {"ok": True, "message": f"JSON 解析有效，共 {len(rows)} 行、{len(fields)} 列"}

    if ds_type == "csv":
        text = config.get("csvText", "")
        reader = csv.DictReader(io.StringIO(text))
        rows = list(reader)
        fields = list(reader.fieldnames or [])
        return {"ok": True, "message": f"CSV 解析有效，共 {len(rows)} 行、{len(fields)} 列"}

    if ds_type == "efile":
        path_str = (config.get("path") or "").strip()
        if path_str:
            safe_p = _assert_safe_local_data_path(path_str)
            txt, enc = read_efile_text(str(safe_p))
        else:
            txt, enc = str(config.get("eText") or ""), "inline"
        if not txt.strip():
            return {"ok": False, "message": "请指定 E 文件路径或填写 E 文件文本内容"}
        parsed = parse_efile_text(txt)
        tables = parsed["tables"]
        total_rows = sum(len(t["rows"]) for t in tables)
        return {
            "ok": True,
            "message": f"E 文件解析成功 ({enc})，共 {len(tables)} 张表、{total_rows} 行",
            "tables": [t["name"] for t in tables],
        }

    if ds_type == "excel":
        path_str = (config.get("path") or "").strip()
        if not path_str:
            return {"ok": False, "message": "请先选择 .xlsx 或 .xls 文件路径"}
        safe_p = _assert_safe_local_data_path(path_str)
        header_row = int(config.get("headerRow") or 1)
        parsed = parse_excel_file(str(safe_p), header_row=header_row)
        tables = parsed["tables"]
        total_rows = sum(len(t["rows"]) for t in tables)
        return {
            "ok": True,
            "message": f"Excel ({parsed['format']}) 解析成功，共 {len(tables)} 个工作表、{total_rows} 行",
            "tables": [t["name"] for t in tables],
        }

    return {"ok": False, "message": f"不支持的数据源类型: {ds_type}"}


def _execute_tdengine_query(source_cfg: dict[str, Any], query_text: str, limit: int) -> tuple[list[str], list[dict[str, Any]]]:
    """执行 TDengine REST API (/rest/sql) 查询，支持离线 mockRows 测试回退。"""
    if isinstance(source_cfg.get("mockRows"), list):
        fields, rows = _normalize_records(source_cfg["mockRows"])
        return fields, rows[:limit]
    sql = (query_text or "").strip()
    if not sql:
        raise ValueError("TDengine 查询语句不能为空")
    validate_readonly_sql(sql)
    host = (source_cfg.get("host") or "127.0.0.1").strip()
    port = int(source_cfg.get("port") or 6041)
    db_name = (source_cfg.get("database") or "").strip()
    url = f"http://{host}:{port}/rest/sql/{db_name}" if db_name else f"http://{host}:{port}/rest/sql"
    validate_api_url_ssrf(url)
    auth = (str(source_cfg.get("user") or "root"), str(source_cfg.get("password") or "taosdata"))
    with httpx.Client(timeout=10.0) as client:
        resp = client.post(url, content=sql, auth=auth)
        resp.raise_for_status()
        payload = resp.json()
    cols = [c[0] for c in (payload.get("column_meta") or []) if isinstance(c, list) and c]
    raw_rows = payload.get("data") or []
    rows = [dict(zip(cols, r)) for r in raw_rows[:limit]]
    return cols, rows


def _execute_influxdb_query(source_cfg: dict[str, Any], query_text: str, limit: int) -> tuple[list[str], list[dict[str, Any]]]:
    """执行 InfluxDB v2 Flux REST 查询（/api/v2/query），支持离线 mockRows 回退。"""
    if isinstance(source_cfg.get("mockRows"), list):
        fields, rows = _normalize_records(source_cfg["mockRows"])
        return fields, rows[:limit]
    flux = (query_text or "").strip()
    if not flux:
        raise ValueError("InfluxDB Flux 查询不能为空")
    base = (source_cfg.get("url") or f"http://{source_cfg.get('host', '127.0.0.1')}:{int(source_cfg.get('port') or 8086)}").rstrip("/")
    validate_api_url_ssrf(base)
    org = str(source_cfg.get("org") or source_cfg.get("database") or "")
    headers = {"Accept": "application/csv", "Content-Type": "application/vnd.flux"}
    if source_cfg.get("token"):
        headers["Authorization"] = f"Token {source_cfg['token']}"
    with httpx.Client(timeout=10.0) as client:
        resp = client.post(f"{base}/api/v2/query", params={"org": org}, content=flux, headers=headers)
        resp.raise_for_status()
        text = resp.text
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("#")]
    if not lines:
        return [], []
    reader = csv.DictReader(io.StringIO("\n".join(lines)))
    rows = [dict(r) for _, r in zip(range(limit), reader)]
    fields = [f for f in (reader.fieldnames or []) if f]
    return fields, rows


def _execute_websocket_query(source_cfg: dict[str, Any], query_text: str, limit: int) -> tuple[list[str], list[dict[str, Any]]]:
    """读取 WebSocket 实时流最新快照（支持 lastPayload / mockRows 或单帧采集）。"""
    snap = source_cfg.get("mockRows") or source_cfg.get("lastPayload")
    if snap is not None:
        if isinstance(snap, str):
            snap = json.loads(snap)
        fields, rows = _normalize_records(snap)
        return fields, rows[:limit]
    url = (query_text or source_cfg.get("url") or "").strip()
    if not url.startswith(("ws://", "wss://")):
        raise ValueError("WebSocket 地址必须以 ws:// 或 wss:// 开头")
    # 将 ws/wss 映射为 http/https 复用统一 SSRF 防护策略
    http_equiv = ("https://" + url[6:]) if url.startswith("wss://") else ("http://" + url[5:])
    validate_api_url_ssrf(http_equiv)
    try:
        import websockets.sync.client as ws_sync  # type: ignore
        with ws_sync.connect(url, open_timeout=4, close_timeout=2) as ws:
            msg = ws.recv(timeout=4)
        parsed = json.loads(msg) if isinstance(msg, (str, bytes)) else msg
        fields, rows = _normalize_records(parsed)
        return fields, rows[:limit]
    except Exception as exc:
        raise ValueError(f"WebSocket 实时流采样失败: {exc}") from exc


def _execute_mqtt_query(source_cfg: dict[str, Any], query_text: str, limit: int) -> tuple[list[str], list[dict[str, Any]]]:
    """读取 MQTT 物联网主题快照（支持 lastPayload / mockRows 或 paho-mqtt 单消息订阅）。"""
    snap = source_cfg.get("mockRows") or source_cfg.get("lastPayload")
    if snap is not None:
        if isinstance(snap, str):
            snap = json.loads(snap)
        fields, rows = _normalize_records(snap)
        return fields, rows[:limit]
    host = (source_cfg.get("host") or "").strip()
    topic = (query_text or source_cfg.get("topic") or "#").strip()
    if not host:
        raise ValueError("MQTT Broker 主机地址不能为空")
    port = int(source_cfg.get("port") or 1883)
    validate_api_url_ssrf(f"http://{host}:{port}")
    try:
        import paho.mqtt.subscribe as mqtt_sub  # type: ignore
        msg = mqtt_sub.simple(topic, hostname=host, port=port)
        parsed = json.loads(msg.payload.decode("utf-8"))
        fields, rows = _normalize_records(parsed)
        return fields, rows[:limit]
    except Exception as exc:
        raise ValueError(f"MQTT 主题采样失败: {exc}") from exc


def inspect_datasource_schema(ds_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM datasources WHERE id = ?", (ds_id,)).fetchone()
    if not row:
        raise ValueError(f"数据源 #{ds_id} 不存在")

    ds_type = (row["type"] or "").lower()
    config = _resolve_env_placeholders(json.loads(row["config_json"] or "{}"))

    if ds_type == "sqlite":
        db_path = _resolve_sqlite_path(config.get("path", ""))
        if not db_path.exists():
            return {"tables": []}
        sconn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=10.0)
        try:
            sconn.execute("PRAGMA busy_timeout = 10000")
            tables_info = []
            tbl_rows = sconn.execute(
                "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()
            for tname, ttype in tbl_rows:
                safe_name = tname.replace('"', '""')
                cols = sconn.execute(f'PRAGMA table_info("{safe_name}")').fetchall()
                tables_info.append({
                    "name": tname,
                    "type": ttype,
                    "columns": [{"name": c[1], "type": c[2] or "TEXT"} for c in cols],
                })
            return {"tables": tables_info}
        finally:
            sconn.close()

    if ds_type == "json":
        raw = config.get("data", [])
        if isinstance(raw, str):
            raw = json.loads(raw)
        fields, _ = _normalize_records(raw)
        return {"tables": [{"name": "json_root", "type": "json", "columns": [{"name": f, "type": "ANY"} for f in fields]}]}

    if ds_type == "csv":
        text = config.get("csvText", "")
        reader = csv.DictReader(io.StringIO(text))
        fields = list(reader.fieldnames or [])
        return {"tables": [{"name": "csv_data", "type": "csv", "columns": [{"name": f, "type": "TEXT"} for f in fields]}]}

    if ds_type == "efile":
        try:
            path_str = (config.get("path") or "").strip()
            txt = read_efile_text(str(_assert_safe_local_data_path(path_str)))[0] if path_str else str(config.get("eText") or "")
            parsed = parse_efile_text(txt)
            tables_info = []
            for t in parsed["tables"]:
                aliases = t.get("aliases") or []
                cols = [
                    {"name": f, "type": aliases[i] if i < len(aliases) else "E_FIELD"}
                    for i, f in enumerate(t.get("fields") or [])
                ]
                tables_info.append({"name": t["name"], "type": f"efile ({len(t['rows'])}行)", "columns": cols})
            return {"tables": tables_info}
        except Exception as exc:
            return {"tables": [], "warning": str(exc)}

    if ds_type == "excel":
        try:
            path_str = (config.get("path") or "").strip()
            if not path_str:
                return {"tables": []}
            parsed = parse_excel_file(str(_assert_safe_local_data_path(path_str)), header_row=int(config.get("headerRow") or 1))
            return {
                "tables": [
                    {
                        "name": t["name"],
                        "type": f"sheet ({len(t['rows'])}行)",
                        "columns": [{"name": f, "type": "CELL"} for f in (t.get("fields") or [])],
                    }
                    for t in parsed["tables"]
                ]
            }
        except Exception as exc:
            return {"tables": [], "warning": str(exc)}

    try:
        if ds_type == "clickhouse":
            _, rows = _clickhouse_http_query(
                config,
                "SELECT table, name, type FROM system.columns WHERE database = currentDatabase() ORDER BY table, position LIMIT 1000",
                limit=1000,
            )
            grouped: dict[str, list[dict[str, str]]] = {}
            for r in rows:
                grouped.setdefault(str(r.get("table", "")), []).append({"name": str(r.get("name", "")), "type": str(r.get("type", ""))})
            return {"tables": [{"name": t, "type": "table", "columns": cols} for t, cols in grouped.items()]}

        if ds_type == "tdengine":
            if isinstance(config.get("mockRows"), list) and config["mockRows"]:
                flds, _ = _normalize_records(config["mockRows"])
                tname = str(config.get("stable") or config.get("table") or "meters")
                return {"tables": [{"name": tname, "type": "stable", "columns": [{"name": c, "type": "DOUBLE" if c != "ts" else "TIMESTAMP"} for c in flds]}]}
            _, st_rows = _execute_tdengine_query(config, "SHOW STABLES", limit=100)
            out_tables: list[dict[str, Any]] = []
            for r in st_rows[:50]:
                tname = str(r.get("stable_name") or r.get("name") or next(iter(r.values()), "")).strip()
                if not tname or not re.match(r"^[A-Za-z0-9_]+$", tname):
                    continue
                cols_info: list[dict[str, str]] = []
                try:
                    _, d_rows = _execute_tdengine_query(config, f"DESCRIBE {tname}", limit=100)
                    for dr in d_rows:
                        cols_info.append({"name": str(dr.get("field") or dr.get("Field") or ""), "type": str(dr.get("type") or dr.get("Type") or "")})
                except Exception:
                    pass
                out_tables.append({"name": tname, "type": "stable", "columns": cols_info})
            return {"tables": out_tables}

        if ds_type == "influxdb":
            if isinstance(config.get("mockRows"), list) and config["mockRows"]:
                flds, _ = _normalize_records(config["mockRows"])
                mname = str(config.get("measurement") or config.get("bucket") or "telemetry")
                return {"tables": [{"name": mname, "type": "measurement", "columns": [{"name": c, "type": "float" if c not in ("ts", "_time") else "time"} for c in flds]}]}
            bucket = str(config.get("bucket") or config.get("database") or "default").replace('"', "")
            flux = f'import "influxdata/influxdb/schema"\nschema.measurements(bucket: "{bucket}")'
            _, m_rows = _execute_influxdb_query(config, flux, limit=100)
            out_m: list[dict[str, Any]] = []
            for r in m_rows:
                mname = str(r.get("_value") or r.get("measurement") or "").strip()
                if mname:
                    out_m.append({"name": mname, "type": "measurement", "columns": [{"name": "_time", "type": "time"}, {"name": "_field", "type": "string"}, {"name": "_value", "type": "float"}]})
            return {"tables": out_m}

        if ds_type in EXTERNAL_SQL_TYPES:
            conn, protocol, _ = _open_external_sql(ds_type, config)
            try:
                cur = conn.cursor()
                if protocol == "mysql":
                    cur.execute(
                        "SELECT table_name, column_name, data_type FROM information_schema.columns "
                        "WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position LIMIT 1000"
                    )
                elif protocol in ("postgresql", "kingbase"):
                    schema = config.get("schema") or "public"
                    cur.execute(
                        "SELECT table_name, column_name, data_type FROM information_schema.columns "
                        "WHERE table_schema = %s ORDER BY table_name, ordinal_position LIMIT 1000",
                        (schema,),
                    )
                elif protocol in ("oracle", "dm"):
                    cur.execute(
                        "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM USER_TAB_COLUMNS ORDER BY TABLE_NAME, COLUMN_ID"
                    )
                elif protocol == "mssql":
                    cur.execute(
                        "SELECT TOP 1000 TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_NAME, ORDINAL_POSITION"
                    )
                elif protocol == "duckdb":
                    cur.execute(
                        "SELECT table_name, column_name, data_type FROM information_schema.columns ORDER BY table_name, ordinal_position LIMIT 1000"
                    )
                else:
                    return {"tables": []}
                grouped_sql: dict[str, list[dict[str, str]]] = {}
                for tname, cname, dtype in cur.fetchmany(1000):
                    grouped_sql.setdefault(str(tname), []).append({"name": str(cname), "type": str(dtype)})
                return {"tables": [{"name": t, "type": "table", "columns": cols} for t, cols in grouped_sql.items()]}
            finally:
                conn.close()

        if ds_type == "mongodb":
            client, db = _open_mongodb(config)
            try:
                tables_info = []
                for cname in db.list_collection_names()[:50]:
                    sample = list(db[cname].find({}, limit=5))
                    fields, _ = _normalize_records([_flatten_doc(d) for d in sample if isinstance(d, dict)])
                    tables_info.append({
                        "name": cname,
                        "type": "collection",
                        "columns": [{"name": f, "type": "BSON"} for f in fields],
                    })
                return {"tables": tables_info}
            finally:
                client.close()

        if ds_type == "redis":
            r = _open_redis(config)
            try:
                type_samples: dict[str, list[str]] = {}
                for k in r.scan_iter(count=80):
                    kt = r.type(k)
                    arr = type_samples.setdefault(kt, [])
                    if len(arr) < 10:
                        arr.append(k)
                    if sum(len(v) for v in type_samples.values()) >= 40:
                        break
                return {
                    "tables": [
                        {"name": f"redis:{kt}", "type": kt, "columns": [{"name": k, "type": kt} for k in keys]}
                        for kt, keys in type_samples.items()
                    ]
                }
            finally:
                r.close()

        if ds_type == "milvus":
            colls = _milvus_rest_call(config, "/v2/vectordb/collections/list", {}) or []
            tables_info = []
            for cname in list(colls)[:30]:
                desc = _milvus_rest_call(config, "/v2/vectordb/collections/describe", {"collectionName": cname}) or {}
                cols = [
                    {"name": f.get("name", ""), "type": f.get("type", "")}
                    for f in (desc.get("fields") or [])
                ]
                tables_info.append({"name": cname, "type": "vector_collection", "columns": cols})
            return {"tables": tables_info}
    except Exception as exc:
        return {"tables": [], "warning": str(exc)}

    return {"tables": []}


_ALLOWED_FILTER_OPS = {"=", "!=", ">", ">=", "<", "<=", "contains", "in", "between"}


def _extract_auto_filters(
    runtime_params: dict[str, Any] | None,
    explicit_sql: str,
    known_fields: set[str],
) -> list[dict[str, Any]]:
    """提取免写 SQL 动态筛选条件：来自 `__filters` 显式列表，或未被 SQL `:param` 消费的同列名参数。"""
    if not runtime_params:
        return []
    out: list[dict[str, Any]] = []
    explicit_names = set(COLON_PARAM_RE.findall(explicit_sql or "")) | set(HASH_PARAM_RE.findall(explicit_sql or ""))
    raw_list = runtime_params.get("__filters")
    if isinstance(raw_list, list):
        for it in raw_list:
            if not isinstance(it, dict):
                continue
            f = str(it.get("field") or "").strip()
            op = str(it.get("op") or "=").strip().lower()
            val = it.get("value")
            if not f or not IDENT_RE.match(f) or op not in _ALLOWED_FILTER_OPS:
                continue
            if val is None or (isinstance(val, str) and not val.strip()):
                continue
            out.append({"field": f, "op": op, "value": val, "explicit": True})

    for k, v in runtime_params.items():
        if k == "__filters" or k in explicit_names or not IDENT_RE.match(str(k)):
            continue
        if v is None or (isinstance(v, str) and not v.strip()) or (isinstance(v, list) and not v):
            continue
        if known_fields and k not in known_fields:
            continue
        if isinstance(v, list):
            out.append({"field": k, "op": "in", "value": v, "explicit": False})
        else:
            out.append({"field": k, "op": "=", "value": v, "explicit": False})
    return out


def _coerce_cmp_pair(a: Any, b: Any) -> tuple[Any, Any]:
    try:
        return float(str(a).replace(",", "")), float(str(b).replace(",", ""))
    except (TypeError, ValueError):
        return str(a), str(b)


def _apply_auto_filters_rows(
    fields: list[str],
    rows: list[dict[str, Any]],
    auto_filters: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """内存级安全动态筛选兜底：严格按字段存在性与白名单操作符过滤行数据。"""
    if not auto_filters or not rows:
        return rows
    fset = set(fields)
    active = [f for f in auto_filters if f["field"] in fset]
    if not active:
        return rows
    res: list[dict[str, Any]] = []
    for r in rows:
        ok = True
        for flt in active:
            col = flt["field"]
            op = flt["op"]
            target = flt["value"]
            val = r.get(col)
            if op == "=":
                if str(val if val is not None else "") != str(target):
                    ok = False
            elif op == "!=":
                if str(val if val is not None else "") == str(target):
                    ok = False
            elif op == "contains":
                if str(target).lower() not in str(val if val is not None else "").lower():
                    ok = False
            elif op == "in":
                vals = {str(x).strip() for x in (target if isinstance(target, (list, tuple, set)) else str(target).split(","))}
                if str(val if val is not None else "") not in vals:
                    ok = False
            elif op == "between":
                pair = target if isinstance(target, (list, tuple)) else str(target).split(",")
                if len(pair) >= 2:
                    v_cmp, lo = _coerce_cmp_pair(val, pair[0])
                    _, hi = _coerce_cmp_pair(val, pair[1])
                    if not (lo <= v_cmp <= hi):
                        ok = False
            elif op in (">", ">=", "<", "<="):
                va, vb = _coerce_cmp_pair(val, target)
                if op == ">" and not (va > vb):
                    ok = False
                elif op == ">=" and not (va >= vb):
                    ok = False
                elif op == "<" and not (va < vb):
                    ok = False
                elif op == "<=" and not (va <= vb):
                    ok = False
            if not ok:
                break
        if ok:
            res.append(r)
    return res


def _build_sql_pushdown_query(
    sql: str,
    bound_params: dict[str, Any],
    auto_filters: list[dict[str, Any]],
    known_fields: set[str],
) -> tuple[str, dict[str, Any], bool]:
    """尝试把免写 SQL 筛选安全包成参数化子查询下推；若不具备下推条件则原样返回。"""
    if not auto_filters:
        return sql, bound_params, False
    clean_sql = (sql or "").strip().rstrip(";").strip()
    if not clean_sql.upper().startswith(("SELECT", "WITH")):
        return sql, bound_params, False
    clauses: list[str] = []
    next_params = dict(bound_params)
    idx = 0
    for flt in auto_filters:
        col = flt["field"]
        if known_fields and col not in known_fields:
            continue
        op = flt["op"]
        val = flt["value"]
        qcol = f'"{col}"'
        if op in ("=", "!=", ">", ">=", "<", "<="):
            pname = f"_af_{idx}"
            idx += 1
            clauses.append(f"{qcol} {op} :{pname}")
            next_params[pname] = val
        elif op == "contains":
            pname = f"_af_{idx}"
            idx += 1
            clauses.append(f"LOWER(CAST({qcol} AS TEXT)) LIKE :{pname}")
            next_params[pname] = f"%{str(val).lower()}%"
        elif op == "in":
            items = list(val) if isinstance(val, (list, tuple, set)) else [x.strip() for x in str(val).split(",") if x.strip()]
            if not items:
                continue
            pnames: list[str] = []
            for it in items[:50]:
                pname = f"_af_{idx}"
                idx += 1
                next_params[pname] = it
                pnames.append(f":{pname}")
            clauses.append(f"{qcol} IN ({', '.join(pnames)})")
        elif op == "between":
            pair = list(val) if isinstance(val, (list, tuple)) else [x.strip() for x in str(val).split(",")]
            if len(pair) >= 2:
                p1, p2 = f"_af_{idx}", f"_af_{idx + 1}"
                idx += 2
                next_params[p1] = pair[0]
                next_params[p2] = pair[1]
                clauses.append(f"{qcol} BETWEEN :{p1} AND :{p2}")
    if not clauses:
        return sql, bound_params, False
    pushed_sql = f"SELECT * FROM ({clean_sql}) AS _q_af WHERE " + " AND ".join(clauses)
    return pushed_sql, next_params, True


def execute_dataset_by_record(
    dataset_row: dict[str, Any],
    datasource_row: dict[str, Any] | None,
    runtime_params: dict[str, Any] | None = None,
    limit: int = 2000,
    use_cache: bool = True,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    ds_type = (dataset_row.get("type") or "sql").lower()
    src_type = ((datasource_row or {}).get("type") or "sqlite").lower()
    param_defs = json.loads(dataset_row.get("params_json") or "[]")
    ds_cfg = json.loads(dataset_row.get("config_json") or "{}")
    raw_source_cfg = json.loads((datasource_row or {}).get("config_json") or "{}")
    source_cfg = _resolve_env_placeholders(raw_source_cfg)
    query_text = dataset_row.get("query_text") or ""
    cache_ttl = int(ds_cfg.get("cacheTtl") or 0)
    ds_code = dataset_row.get("code") or "preview"
    computed_cols = ds_cfg.get("computedColumns") or []
    known_fields: set[str] = {str(f) for f in json.loads(dataset_row.get("fields_json") or "[]") if f}

    def _compute() -> dict[str, Any]:
        # 当数据集指向 NoSQL / 向量 / 文件 / 工业时序与实时流数据源时，自动路由到对应引擎
        effective_kind = ds_type
        if ds_type == "sql" and src_type in ("mongodb", "redis", "milvus", "tdengine", "influxdb", "websocket", "mqtt"):
            effective_kind = src_type
        elif ds_type == "sql" and src_type in ("efile", "excel"):
            # 若 query_text 为 SELECT/WITH 语句，则对 E 文件 / Excel 多表执行内存 SQL 联查；否则按表名直读
            effective_kind = src_type

        auto_filters = _extract_auto_filters(runtime_params, query_text, known_fields)
        truncated = False

        if effective_kind == "tdengine":
            fields, rows = _execute_tdengine_query(source_cfg, query_text, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": len(rows) >= limit}
        if effective_kind == "influxdb":
            fields, rows = _execute_influxdb_query(source_cfg, query_text, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": len(rows) >= limit}
        if effective_kind == "websocket":
            fields, rows = _execute_websocket_query(source_cfg, query_text, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": len(rows) >= limit}
        if effective_kind == "mqtt":
            fields, rows = _execute_mqtt_query(source_cfg, query_text, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": len(rows) >= limit}

        if effective_kind == "mongodb":
            fields, rows = _execute_mongodb_query(source_cfg, query_text, param_defs, runtime_params, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": False}
        if effective_kind == "redis":
            fields, rows = _execute_redis_query(source_cfg, query_text, param_defs, runtime_params, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": False}
        if effective_kind == "milvus":
            fields, rows = _execute_milvus_query(source_cfg, query_text, param_defs, runtime_params, limit)
            rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": False}
        if effective_kind == "efile":
            qtxt = query_text.strip()
            path_str = (source_cfg.get("path") or "").strip()
            if path_str:
                parsed = _get_cached_efile_parsed(path_str)
            elif source_cfg.get("eText"):
                parsed = parse_efile_text(str(source_cfg.get("eText") or ""))
            else:
                parsed = parse_efile_text(qtxt)
            tables = parsed["tables"]
            if not tables:
                fields, rows = [], []
            elif qtxt.upper().startswith(("SELECT", "WITH")):
                validate_readonly_sql(qtxt)
                sql, bound_params = normalize_sql_and_params(qtxt, param_defs, runtime_params)
                fields, rows = query_efile_with_sql(parsed, sql, bound_params, limit=limit + 1)
                if len(rows) > limit:
                    truncated = True
                    rows = rows[:limit]
            else:
                want = (qtxt if (qtxt and not qtxt.startswith(("<!", "<", "//", "@", "#"))) else (source_cfg.get("table") or "")).strip()
                chosen = next((t for t in tables if t["name"] == want or t["sql_name"] == want), tables[0]) if want else tables[0]
                fields = list(chosen.get("fields") or [])
                all_r = list(chosen.get("rows") or [])
                all_r = _apply_auto_filters_rows(fields, all_r, auto_filters)
                truncated = len(all_r) > limit
                rows = all_r[:limit]
            if qtxt.upper().startswith(("SELECT", "WITH")):
                rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "excel":
            path_str = (source_cfg.get("path") or "").strip()
            if not path_str:
                raise ValueError("Excel 数据源缺少文件路径")
            parsed = _get_cached_excel_parsed(path_str, header_row=int(source_cfg.get("headerRow") or 1))
            tables = parsed["tables"]
            qtxt = query_text.strip()
            if not tables:
                fields, rows = [], []
            elif qtxt.upper().startswith(("SELECT", "WITH")):
                validate_readonly_sql(qtxt)
                sql, bound_params = normalize_sql_and_params(qtxt, param_defs, runtime_params)
                fields, rows = query_excel_with_sql(parsed, sql, bound_params, limit=limit + 1)
                if len(rows) > limit:
                    truncated = True
                    rows = rows[:limit]
                rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            else:
                want = (qtxt or source_cfg.get("sheet") or "").strip()
                chosen = next((t for t in tables if t["name"] == want or t["sql_name"] == want), tables[0]) if want else tables[0]
                fields = list(chosen.get("fields") or [])
                all_r = _apply_auto_filters_rows(fields, list(chosen.get("rows") or []), auto_filters)
                truncated = len(all_r) > limit
                rows = all_r[:limit]
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "sql":
            validate_readonly_sql(query_text)
            sql, bound_params = normalize_sql_and_params(query_text, param_defs, runtime_params)
            pushed_sql, pushed_params, was_pushed = _build_sql_pushdown_query(sql, bound_params, auto_filters, known_fields)
            if src_type == "clickhouse":
                # ClickHouse HTTP 直接将参数做安全字面量转义替换（跳过单引号字符串字面量，防止破坏 '12:30:00' 等）
                _ch_tok_re = re.compile(r"'(?:''|\\'|[^'])*'|(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)")

                def _run_ch(s_txt: str, p_dict: dict[str, Any]) -> tuple[list[str], list[dict[str, Any]]]:
                    def _ch_lit(m: re.Match[str]) -> str:
                        pname = m.group(1)
                        if pname is None:
                            return m.group(0)
                        v = p_dict.get(pname, "")
                        if isinstance(v, (int, float)) and not isinstance(v, bool):
                            return str(v)
                        return "'" + str(v).replace("\\", "\\\\").replace("'", "\\'") + "'"
                    return _clickhouse_http_query(source_cfg, _ch_tok_re.sub(_ch_lit, s_txt), limit=limit + 1)

                try:
                    fields, raw_rows = _run_ch(pushed_sql if was_pushed else sql, pushed_params if was_pushed else bound_params)
                except Exception:
                    if not was_pushed:
                        raise
                    fields, raw_rows = _run_ch(sql, bound_params)
                    raw_rows = _apply_auto_filters_rows(fields, raw_rows, auto_filters)
                if len(raw_rows) > limit:
                    truncated = True
                    rows = raw_rows[:limit]
                else:
                    rows = raw_rows
            elif src_type in EXTERNAL_SQL_TYPES:
                def _exec_ext(s_txt: str, p_dict: dict[str, Any]) -> tuple[list[str], list[dict[str, Any]]]:
                    pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, source_cfg)
                    healthy = True
                    try:
                        cur = econn.cursor()
                        if protocol == "oracle":
                            needed = {k: p_dict.get(k, "") for k in set(COLON_PARAM_RE.findall(s_txt))}
                            cur.execute(s_txt, needed)
                        else:
                            pos_vals: list[Any] = []
                            placeholder = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
                            def _sub_pos(m: re.Match[str]) -> str:
                                pos_vals.append(p_dict.get(m.group(1), ""))
                                return placeholder
                            pos_sql = COLON_PARAM_RE.sub(_sub_pos, s_txt)
                            cur.execute(pos_sql, tuple(pos_vals))
                        f_list = [d[0] for d in (cur.description or [])]
                        raw_r = cur.fetchmany(limit + 1)
                        cur.close()
                        return f_list, [{f: _to_json_safe(v) for f, v in zip(f_list, r)} for r in raw_r]
                    except Exception:
                        healthy = False
                        raise
                    finally:
                        ext_conn_pool.release(pool_key, econn, protocol, driver_name, healthy=healthy)

                try:
                    fields, raw_rows = _exec_ext(pushed_sql if was_pushed else sql, pushed_params if was_pushed else bound_params)
                except Exception:
                    if not was_pushed:
                        raise
                    fields, raw_rows = _exec_ext(sql, bound_params)
                    raw_rows = _apply_auto_filters_rows(fields, raw_rows, auto_filters)
                if len(raw_rows) > limit:
                    truncated = True
                    rows = raw_rows[:limit]
                else:
                    rows = raw_rows
            else:
                db_path = _resolve_sqlite_path(source_cfg.get("path", ""))
                if not db_path.exists():
                    raise FileNotFoundError(f"SQLite 数据库文件不存在: {db_path}")
                sconn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=10.0)
                sconn.row_factory = sqlite3.Row
                try:
                    sconn.execute("PRAGMA busy_timeout = 10000")
                    try:
                        cur = sconn.execute(pushed_sql if was_pushed else sql, pushed_params if was_pushed else bound_params)
                        fields = [d[0] for d in (cur.description or [])]
                        raw_rows = [dict(r) for r in cur.fetchmany(limit + 1)]
                    except Exception:
                        if not was_pushed:
                            raise
                        cur = sconn.execute(sql, bound_params)
                        fields = [d[0] for d in (cur.description or [])]
                        raw_rows = [dict(r) for r in cur.fetchmany(limit + 1)]
                        raw_rows = _apply_auto_filters_rows(fields, raw_rows, auto_filters)
                finally:
                    sconn.close()
                if len(raw_rows) > limit:
                    truncated = True
                    rows = raw_rows[:limit]
                else:
                    rows = raw_rows
                if not was_pushed and auto_filters:
                    rows = _apply_auto_filters_rows(fields, rows, auto_filters)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "api":
            url = (ds_cfg.get("url") or source_cfg.get("url") or query_text).strip()
            if not url:
                raise ValueError("API 数据集缺少请求 URL")
            method = (ds_cfg.get("method") or source_cfg.get("method") or "GET").upper()
            headers = ds_cfg.get("headers") or source_cfg.get("headers") or {}
            data_path = ds_cfg.get("dataPath") or source_cfg.get("dataPath") or ""
            req_params = {k: v for k, v in (runtime_params or {}).items() if k != "__filters"}
            validate_api_url_ssrf(url)
            with httpx.Client(timeout=10.0, follow_redirects=False) as client:
                resp = client.post(url, headers=headers, json=req_params) if method == "POST" else client.get(url, headers=headers, params=req_params)
                resp.raise_for_status()
                payload = resp.json()
            fields, all_r = _normalize_records(_extract_json_path(payload, data_path))
            all_r = _apply_auto_filters_rows(fields, all_r, auto_filters)
            truncated = len(all_r) > limit
            fields, rows = _apply_computed_columns(fields, all_r[:limit], computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "json":
            raw = query_text.strip()
            parsed = json.loads(raw) if raw else source_cfg.get("data", [])
            if isinstance(parsed, str):
                parsed = json.loads(parsed)
            fields, all_r = _normalize_records(parsed)
            all_r = _apply_auto_filters_rows(fields, all_r, auto_filters)
            truncated = len(all_r) > limit
            fields, rows = _apply_computed_columns(fields, all_r[:limit], computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "csv":
            text = query_text if query_text.strip() else source_cfg.get("csvText", "")
            reader = csv.DictReader(io.StringIO(text))
            all_r: list[dict[str, Any]] = []
            for row in reader:
                converted: dict[str, Any] = {}
                for k, v in row.items():
                    if v is None:
                        converted[k] = ""
                    else:
                        try:
                            converted[k] = float(v) if "." in v else int(v)
                        except ValueError:
                            converted[k] = v
                all_r.append(converted)
            fields = list(reader.fieldnames or [])
            all_r = _apply_auto_filters_rows(fields, all_r, auto_filters)
            truncated = len(all_r) > limit
            fields, rows = _apply_computed_columns(fields, all_r[:limit], computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if effective_kind == "procedure":
            q_call = query_text.strip().rstrip(";")
            if not re.match(r"^CALL\s+[a-zA-Z_][a-zA-Z0-9_\.]*\s*\(.*\)$", q_call, re.IGNORECASE):
                raise ValueError("存储过程仅允许单条 CALL proc_name(...) 安全调用")
            if src_type not in EXTERNAL_SQL_TYPES:
                raise ValueError("当前 SQLite 数据源不支持存储过程，请绑定 MySQL/PostgreSQL/Oracle/MSSQL/达梦等外部数据源")
            sql_p, bound_p = normalize_sql_and_params(q_call, param_defs, runtime_params)
            pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, source_cfg)
            healthy = True
            try:
                cur = econn.cursor()
                pos_vals: list[Any] = []
                ph = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
                pos_sql = COLON_PARAM_RE.sub(lambda m: (pos_vals.append(bound_p.get(m.group(1), "")) or ph), sql_p)
                cur.execute(pos_sql, tuple(pos_vals))
                fields = [d[0] for d in (cur.description or [])]
                raw_rows = cur.fetchmany(limit + 1)
                rows = [{f: _to_json_safe(v) for f, v in zip(fields, r)} for r in raw_rows[:limit]]
                truncated = len(raw_rows) > limit
                cur.close()
            except Exception:
                healthy = False
                raise
            finally:
                ext_conn_pool.release(pool_key, econn, protocol, driver_name, healthy=healthy)
            fields, rows = _apply_computed_columns(fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": truncated}
        if ds_type == "federated":
            try:
                fspec = json.loads(query_text or "{}")
            except json.JSONDecodeError as exc:
                raise ValueError(f"联邦数据集配置 JSON 非法: {exc}") from exc

            # 模式 B：多源任意 SQL 联邦查询（优先使用 DuckDB，未安装时无缝回落内置内存 SQLite）
            fed_sql = str(fspec.get("sql") or "").strip()
            raw_sources = fspec.get("sources")
            if fed_sql and isinstance(raw_sources, list) and raw_sources:
                clean_sql = fed_sql.rstrip("; \t\r\n")
                validate_readonly_sql(clean_sql)
                src_entries: list[tuple[str, str]] = []
                for item in raw_sources:
                    if isinstance(item, str) and item.strip():
                        c = item.strip()
                        src_entries.append((c, c))
                    elif isinstance(item, dict):
                        c = str(item.get("code") or "").strip()
                        al = str(item.get("alias") or c).strip()
                        if c:
                            src_entries.append((c, al))
                if not src_entries:
                    raise ValueError("联邦 SQL 模式必须指定至少一个源数据集 (sources)")
                for c, al in src_entries:
                    if c == ds_code:
                        raise ValueError("联邦数据集不能自引用自身")
                    if not IDENT_RE.match(al):
                        raise ValueError(f"非法联邦表别名: {al}")

                src_codes = [c for c, _ in src_entries]
                sub_limit = max(limit, int(fspec.get("sourceLimit") or 10000))
                ds_map, errs = execute_datasets_parallel(src_codes, runtime_params=runtime_params, limit=sub_limit)
                if errs:
                    first_k = next(iter(errs))
                    raise ValueError(f"联邦子数据集 '{first_k}' 执行失败: {errs[first_k]}")

                def _sql_col_type(col_name: str, sample_rows: list[dict[str, Any]]) -> str:
                    vals = [r.get(col_name) for r in sample_rows[:50] if r.get(col_name) is not None and r.get(col_name) != ""]
                    if not vals:
                        return "TEXT"
                    if all(isinstance(v, bool) for v in vals):
                        return "INTEGER"
                    if all(isinstance(v, int) and not isinstance(v, bool) for v in vals):
                        return "INTEGER"
                    if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in vals):
                        return "REAL"
                    return "TEXT"

                def _normalize_cell(v: Any, col_t: str) -> Any:
                    if v is None:
                        return None
                    if isinstance(v, (dict, list)):
                        return json.dumps(v, ensure_ascii=False)
                    if col_t == "INTEGER":
                        try:
                            return int(v)
                        except Exception:
                            return v
                    if col_t == "REAL":
                        try:
                            return float(v)
                        except Exception:
                            return v
                    return v

                engine_used = "sqlite_memory"
                fed_rows: list[dict[str, Any]] = []
                fed_fields: list[str] = []
                use_duckdb = bool(fspec.get("preferDuckdb", True)) and importlib.util.find_spec("duckdb") is not None
                if use_duckdb:
                    try:
                        import duckdb  # type: ignore

                        dconn = duckdb.connect(":memory:")
                        try:
                            for c, al in src_entries:
                                sub = ds_map.get(c) or {"fields": [], "rows": []}
                                s_fields = [str(f) for f in (sub.get("fields") or []) if IDENT_RE.match(str(f))]
                                s_rows = list(sub.get("rows") or [])
                                if not s_fields:
                                    dconn.execute(f'CREATE TABLE "{al}" ("_empty" VARCHAR)')
                                    continue
                                col_types = {f: _sql_col_type(f, s_rows) for f in s_fields}
                                duck_t = {"INTEGER": "BIGINT", "REAL": "DOUBLE", "TEXT": "VARCHAR"}
                                ddl = ", ".join(f'"{f}" {duck_t[col_types[f]]}' for f in s_fields)
                                dconn.execute(f'CREATE TABLE "{al}" ({ddl})')
                                if s_rows:
                                    ph_sql = ", ".join("?" for _ in s_fields)
                                    dconn.executemany(
                                        f'INSERT INTO "{al}" VALUES ({ph_sql})',
                                        [tuple(_normalize_cell(r.get(f), col_types[f]) for f in s_fields) for r in s_rows],
                                    )
                            # Fail-Closed：若无法关闭 DuckDB 外部访问隔离，直接中止回退到 SQLite 内存库
                            dconn.execute("SET enable_external_access = false")
                            cur = dconn.execute(clean_sql)
                            fed_fields = [d[0] for d in (cur.description or [])]
                            raw_fetched = cur.fetchmany(limit + 1)
                            truncated_fed = len(raw_fetched) > limit
                            fed_rows = [dict(zip(fed_fields, row)) for row in raw_fetched[:limit]]
                            engine_used = "duckdb"
                        finally:
                            dconn.close()
                    except Exception:
                        use_duckdb = False

                if not use_duckdb:
                    mconn = sqlite3.connect(":memory:")
                    try:
                        for c, al in src_entries:
                            sub = ds_map.get(c) or {"fields": [], "rows": []}
                            s_fields = [str(f) for f in (sub.get("fields") or []) if IDENT_RE.match(str(f))]
                            s_rows = list(sub.get("rows") or [])
                            if not s_fields:
                                mconn.execute(f'CREATE TABLE "{al}" ("_empty" TEXT)')
                                continue
                            col_types = {f: _sql_col_type(f, s_rows) for f in s_fields}
                            ddl = ", ".join(f'"{f}" {col_types[f]}' for f in s_fields)
                            mconn.execute(f'CREATE TABLE "{al}" ({ddl})')
                            if s_rows:
                                ph_sql = ", ".join("?" for _ in s_fields)
                                mconn.executemany(
                                    f'INSERT INTO "{al}" VALUES ({ph_sql})',
                                    [tuple(_normalize_cell(r.get(f), col_types[f]) for f in s_fields) for r in s_rows],
                                )
                        cur = mconn.execute(clean_sql)
                        fed_fields = [d[0] for d in (cur.description or [])]
                        raw_fetched = cur.fetchmany(limit + 1)
                        truncated_fed = len(raw_fetched) > limit
                        fed_rows = [dict(zip(fed_fields, row)) for row in raw_fetched[:limit]]
                        engine_used = "sqlite_memory"
                    finally:
                        mconn.close()

                fields, rows = _apply_computed_columns(fed_fields, fed_rows, computed_cols)
                return {
                    "fields": fields,
                    "rows": rows,
                    "total": len(rows),
                    "truncated": truncated_fed,
                    "federated_engine": engine_used,
                }

            # 模式 A：兼容原双表单键快速关联（left/right/joinType/leftKey/rightKey）
            left_code = str(fspec.get("left") or "").strip()
            right_code = str(fspec.get("right") or "").strip()
            join_type = str(fspec.get("joinType") or "left").strip().lower()
            left_key = str(fspec.get("leftKey") or "").strip()
            right_key = str(fspec.get("rightKey") or left_key).strip()
            right_prefix = str(fspec.get("rightPrefix") if fspec.get("rightPrefix") is not None else "r_")
            if not left_code or not right_code:
                raise ValueError("联邦数据集必须指定左表数据集 (left) 与右表数据集 (right)")
            if left_code == ds_code or right_code == ds_code:
                raise ValueError("联邦数据集不能自引用自身")
            if not left_key or not right_key:
                raise ValueError("联邦数据集必须指定关联键 leftKey / rightKey")
            if join_type not in ("left", "inner", "right"):
                join_type = "left"

            ds_map, errs = execute_datasets_parallel([left_code, right_code], runtime_params=runtime_params, limit=limit)
            if errs:
                first_k = next(iter(errs))
                raise ValueError(f"联邦子数据集 '{first_k}' 执行失败: {errs[first_k]}")
            l_res = ds_map.get(left_code) or {"fields": [], "rows": []}
            r_res = ds_map.get(right_code) or {"fields": [], "rows": []}
            l_fields = list(l_res.get("fields") or [])
            r_fields = list(r_res.get("fields") or [])
            l_rows = list(l_res.get("rows") or [])
            r_rows = list(r_res.get("rows") or [])

            l_set = set(l_fields)
            r_col_map: list[tuple[str, str]] = []
            for rf in r_fields:
                if rf == right_key and right_key == left_key and rf in l_set:
                    continue
                out_rf = f"{right_prefix}{rf}" if rf in l_set else rf
                r_col_map.append((rf, out_rf))
            out_fields = list(l_fields) + [out_rf for _, out_rf in r_col_map]

            # 构建哈希索引并执行 O(M+N) 内存 Join
            rows: list[dict[str, Any]] = []
            if join_type == "right":
                l_idx: dict[str, list[dict[str, Any]]] = {}
                for lr in l_rows:
                    k = "" if lr.get(left_key) is None else str(lr.get(left_key)).strip()
                    l_idx.setdefault(k, []).append(lr)
                for rr in r_rows:
                    k = "" if rr.get(right_key) is None else str(rr.get(right_key)).strip()
                    matched = l_idx.get(k) or [None]
                    for lr in matched:
                        merged = {lf: (lr.get(lf) if lr else None) for lf in l_fields}
                        if lr is None and left_key in merged:
                            merged[left_key] = rr.get(right_key)
                        for rf, out_rf in r_col_map:
                            merged[out_rf] = rr.get(rf)
                        rows.append(merged)
                        if len(rows) >= limit:
                            break
                    if len(rows) >= limit:
                        break
            else:
                r_idx: dict[str, list[dict[str, Any]]] = {}
                for rr in r_rows:
                    k = "" if rr.get(right_key) is None else str(rr.get(right_key)).strip()
                    r_idx.setdefault(k, []).append(rr)
                for lr in l_rows:
                    k = "" if lr.get(left_key) is None else str(lr.get(left_key)).strip()
                    matched = r_idx.get(k)
                    if not matched:
                        if join_type == "inner":
                            continue
                        merged = {lf: lr.get(lf) for lf in l_fields}
                        for _, out_rf in r_col_map:
                            merged[out_rf] = None
                        rows.append(merged)
                    else:
                        for rr in matched:
                            merged = {lf: lr.get(lf) for lf in l_fields}
                            for rf, out_rf in r_col_map:
                                merged[out_rf] = rr.get(rf)
                            rows.append(merged)
                            if len(rows) >= limit:
                                break
                    if len(rows) >= limit:
                        break
            fields, rows = _apply_computed_columns(out_fields, rows, computed_cols)
            return {"fields": fields, "rows": rows, "total": len(rows), "truncated": len(rows) >= limit}
        raise ValueError(f"暂不支持的数据集类型: {ds_type}")

    raw_fmeta = json.loads(dataset_row.get("field_meta_json") or "{}") if dataset_row.get("field_meta_json") else {}
    force_mask = str((runtime_params or {}).get("__force_mask") or "") in ("1", "true", "True")

    def _compute_with_mask() -> dict[str, Any]:
        from backend.services.auth_service import apply_dataset_rls_rows
        res = _compute()
        cur_rows = list(res.get("rows") or [])
        rls_rows = apply_dataset_rls_rows(ds_code, cur_rows)
        if len(rls_rows) != len(cur_rows):
            res = {**res, "rows": rls_rows, "total": len(rls_rows), "rls_applied": True}
        if raw_fmeta:
            res = {**res, "rows": _apply_field_masking(res.get("rows") or [], raw_fmeta, force_mask=force_mask)}
        return res

    if use_cache and cache_ttl > 0:
        from backend.services.auth_service import get_current_user_ctx, get_saas_mode, has_dataset_rls_rules
        uctx = get_current_user_ctx()
        role_tag = "masked" if (force_mask or uctx.get("role") != "admin") else "raw"
        has_sys_var = bool(re.search(r"(?::|#\{)\s*sys_(?:user|role|tenant|lang)\b", query_text or "", re.IGNORECASE))
        need_scope = has_dataset_rls_rules(ds_code) or has_sys_var or get_saas_mode() != "none"
        rls_scope = f"{uctx.get('username')}:{uctx.get('role')}:{uctx.get('tenant_id')}" if need_scope else ""
        cache_key = query_cache.make_key(
            f"ds:{ds_code}",
            {"q": query_text, "p": runtime_params or {}, "lim": limit, "sc": source_cfg.get("path", source_cfg.get("host", "")), "cc": computed_cols, "mk": role_tag, "rls": rls_scope},
        )
        hit, result = query_cache.singleflight(cache_key, _compute_with_mask, ttl_sec=cache_ttl)
        elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
        query_cache.record_elapsed(elapsed)
        if not hit:
            _QUERY_LOG.append({"code": ds_code, "rows": result["total"], "elapsed_ms": elapsed, "at": now_iso()})
        return {**result, "cached": hit, "elapsed_ms": elapsed}

    result = _compute_with_mask()
    elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
    query_cache.record_elapsed(elapsed)
    _QUERY_LOG.append({"code": ds_code, "rows": result["total"], "elapsed_ms": elapsed, "at": now_iso()})
    return {**result, "cached": False, "elapsed_ms": elapsed}


def execute_datasets_parallel(
    codes: list[str],
    runtime_params: dict[str, Any] | None = None,
    limit: int = 2000,
    max_workers: int = 6,
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """多线程并发执行多个数据集查询（单个直接同步执行），大幅降低多图表大屏与复杂报表首屏耗时。"""
    clean = []
    seen: set[str] = set()
    for c in codes:
        sc = str(c or "").strip()
        if sc and sc not in seen:
            seen.add(sc)
            clean.append(sc)
    datasets_map: dict[str, dict[str, Any]] = {}
    errors: dict[str, str] = {}
    if not clean:
        return datasets_map, errors
    if len(clean) == 1:
        code = clean[0]
        try:
            datasets_map[code] = execute_dataset_by_code(code, runtime_params=runtime_params, limit=limit)
        except Exception as exc:
            datasets_map[code] = {"fields": [], "rows": [], "total": 0, "truncated": False}
            errors[code] = str(exc)
        return datasets_map, errors

    global _DATASET_EXECUTOR
    # 防止嵌套联邦数据集查询在固定线程池内排队引发死锁：已在工作线程中时降级为串行执行
    if threading.current_thread().name.startswith("ds_exec"):
        for code in clean:
            try:
                datasets_map[code] = execute_dataset_by_code(code, runtime_params, limit=limit)
            except Exception as exc:
                datasets_map[code] = {"fields": [], "rows": [], "total": 0, "truncated": False}
                errors[code] = str(exc)
        return datasets_map, errors
    if "_DATASET_EXECUTOR" not in globals() or _DATASET_EXECUTOR is None:
        _DATASET_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="ds_exec")
    fut_map = {
        _DATASET_EXECUTOR.submit(contextvars.copy_context().run, execute_dataset_by_code, code, runtime_params, limit): code
        for code in clean
    }
    for fut in as_completed(fut_map):
        code = fut_map[fut]
        try:
            datasets_map[code] = fut.result()
        except Exception as exc:
            datasets_map[code] = {"fields": [], "rows": [], "total": 0, "truncated": False}
            errors[code] = str(exc)
    return datasets_map, errors


_COMMON_FIELD_CN_MAP: dict[str, tuple[str, str, str, str]] = {
    # 字段名关键词: (中文标签, 默认格式, 默认单位, 默认聚合)
    "month": ("月份", "text", "", "count"),
    "order_date": ("订单日期", "text", "", "count"),
    "date": ("日期", "text", "", "count"),
    "quarter": ("季度", "text", "", "count"),
    "year": ("年份", "text", "", "count"),
    "region": ("区域", "text", "", "count"),
    "dept": ("部门", "text", "", "count"),
    "category": ("品类", "text", "", "count"),
    "product_name": ("产品名称", "text", "", "count"),
    "status": ("状态", "text", "", "count"),
    "owner": ("负责人", "text", "", "count"),
    "stage": ("阶段", "text", "", "count"),
    "station": ("站点", "text", "", "count"),
    "device_code": ("设备编码", "text", "", "count"),
    "device_type": ("设备类型", "text", "", "count"),
    "health_status": ("健康状态", "text", "", "count"),
    "revenue": ("营收", "currency", "元", "sum"),
    "target": ("目标额", "currency", "元", "sum"),
    "amount": ("金额", "currency", "元", "sum"),
    "profit": ("利润", "currency", "元", "sum"),
    "budget_amount": ("预算金额", "currency", "元", "sum"),
    "actual_amount": ("实际金额", "currency", "元", "sum"),
    "price": ("单价", "currency", "元", "avg"),
    "quantity": ("数量", "number0", "件", "sum"),
    "qty": ("数量", "number0", "件", "sum"),
    "orders_count": ("订单数", "number0", "笔", "sum"),
    "count": ("数量", "number0", "", "sum"),
    "achieve_rate": ("达成率", "percent", "%", "avg"),
    "on_time_rate": ("准时率", "percent", "%", "avg"),
    "conversion_pct": ("转化率", "percent", "%", "avg"),
    "efficiency_pct": ("效率", "percent", "%", "avg"),
    "margin_pct": ("毛利率", "percent", "%", "avg"),
    "load_kw": ("负载功率", "number2", "kW", "avg"),
    "temp_c": ("温度", "number1", "℃", "avg"),
}


def infer_field_meta(
    fields: list[str],
    rows: list[dict[str, Any]],
    existing_meta: dict[str, Any] | None = None,
    column_comments: dict[str, str] | None = None,
) -> dict[str, dict[str, Any]]:
    """根据字段名字典、样例数据及表注释自动推导字段中文语义元数据（保留已人工编辑项）。"""
    prev = existing_meta if isinstance(existing_meta, dict) else {}
    comments = column_comments if isinstance(column_comments, dict) else {}
    date_re = re.compile(r"^\d{4}[-/]\d{2}([-/]\d{2})?")
    out: dict[str, dict[str, Any]] = {}

    for f in fields:
        fname = str(f or "").strip()
        if not fname:
            continue
        fl = fname.lower()
        old = prev.get(fname) if isinstance(prev.get(fname), dict) else {}
        samples = [r.get(fname) for r in rows[:30] if r.get(fname) not in (None, "")]

        # 1. 推导角色与默认格式
        if fl == "id" or fl.endswith("_id") or fl in ("order_no",):
            role = "key"
        elif any(k in fl for k in ("date", "month", "time", "quarter", "year")) or (
            samples and all(date_re.match(str(v)) for v in samples[:5])
        ):
            role = "time"
        elif any(k in fl for k in ("region", "province", "city", "area", "station")):
            role = "geo"
        else:
            num_cnt = 0
            for v in samples:
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    num_cnt += 1
                elif isinstance(v, str):
                    try:
                        float(v.replace(",", ""))
                        num_cnt += 1
                    except ValueError:
                        pass
            role = "metric" if (samples and num_cnt >= max(1, len(samples) * 0.8)) else "dim"

        preset = _COMMON_FIELD_CN_MAP.get(fl)
        default_label = (comments.get(fname) or (preset[0] if preset else "") or fname).strip()
        if preset:
            def_fmt, def_unit, def_agg = preset[1], preset[2], preset[3]
        elif role == "metric":
            if any(k in fl for k in ("rate", "pct", "ratio")):
                def_fmt, def_unit, def_agg = "percent", "%", "avg"
            elif any(k in fl for k in ("amount", "revenue", "price", "budget", "profit", "cost")):
                def_fmt, def_unit, def_agg = "currency", "元", "sum"
            else:
                def_fmt, def_unit, def_agg = "number2", "", "sum"
        else:
            def_fmt, def_unit, def_agg = "text", "", "count"

        filter_type = "date_range" if role == "time" else ("range" if role == "metric" else "select")
        out[fname] = {
            "label": str(old.get("label") or default_label),
            "role": str(old.get("role") or role),
            "agg": str(old.get("agg") or def_agg),
            "format": str(old.get("format") or def_fmt),
            "unit": str(old.get("unit") if old.get("unit") is not None else def_unit),
            "dictCode": str(old.get("dictCode") or ""),
            "filterType": str(old.get("filterType") or filter_type),
        }
    return out


def execute_dataset_by_code(
    code: str,
    runtime_params: dict[str, Any] | None = None,
    limit: int = 2000,
    use_cache: bool = True,
) -> dict[str, Any]:
    with get_meta_conn() as conn:
        ds_row = conn.execute("SELECT * FROM datasets WHERE code = ?", (code,)).fetchone()
        if not ds_row:
            raise ValueError(f"数据集 '{code}' 不存在")
        source_row = None
        if ds_row["datasource_id"]:
            source_row = conn.execute("SELECT * FROM datasources WHERE id = ?", (ds_row["datasource_id"],)).fetchone()
    return execute_dataset_by_record(
        dict(ds_row),
        dict(source_row) if source_row else None,
        runtime_params=runtime_params,
        limit=limit,
        use_cache=use_cache,
    )


def resolve_dictionary(code: str) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM dictionaries WHERE code = ?", (code,)).fetchone()
        if not row:
            return {"code": code, "items": [], "map": {}}
        source_row = None
        if row["datasource_id"]:
            source_row = conn.execute("SELECT * FROM datasources WHERE id = ?", (row["datasource_id"],)).fetchone()

    items: list[dict[str, Any]] = []
    dtype = (row["type"] or "static").lower()
    if dtype == "sql" and (row["sql_text"] or "").strip():
        validate_readonly_sql(row["sql_text"])
        try:
            ds_res = execute_dataset_by_record(
                {"code": f"dict_{code}", "type": "sql", "query_text": row["sql_text"], "params_json": "[]", "config_json": "{}"},
                dict(source_row) if source_row else None,
                limit=500,
                use_cache=False,
            )
            for rd in ds_res.get("rows") or []:
                val = rd.get("value", next(iter(rd.values()), ""))
                lbl = rd.get("label", rd.get("text", val))
                items.append({"value": str(val), "label": str(lbl), "color": str(rd.get("color", ""))})
        except Exception:
            items = []
    elif dtype == "api" and (row["sql_text"] or "").strip():
        raw_api = row["sql_text"].strip()
        api_cfg: dict[str, Any] = {"url": raw_api, "dataPath": "", "valueField": "value", "labelField": "label"}
        if raw_api.startswith("{"):
            try:
                api_cfg.update(json.loads(raw_api))
            except Exception:
                pass
        url = str(api_cfg.get("url") or "").strip()
        if url:
            try:
                validate_api_url_ssrf(url)
                with httpx.Client(timeout=8.0, follow_redirects=False) as client:
                    resp = client.get(url)
                    resp.raise_for_status()
                    payload = resp.json()
                _, api_rows = _normalize_records(_extract_json_path(payload, str(api_cfg.get("dataPath") or "")))
                vf = str(api_cfg.get("valueField") or "value")
                lf = str(api_cfg.get("labelField") or "label")
                for rd in api_rows[:500]:
                    val = rd.get(vf, next(iter(rd.values()), ""))
                    lbl = rd.get(lf, rd.get("text", val))
                    items.append({"value": str(val), "label": str(lbl), "color": str(rd.get("color", ""))})
            except Exception:
                items = []
    else:
        items = json.loads(row["items_json"] or "[]")

    return {"code": code, "name": row["name"], "items": items, "map": {str(it.get("value", "")): it for it in items}}


class WritebackValidationError(ValueError):
    """填报数据服务端校验失败（携带字段级定位明细列表，供前端逐格标红）。"""

    def __init__(self, errors: list[dict[str, Any]]) -> None:
        self.errors = errors
        msg = "; ".join(f"{e.get('field', '')}: {e.get('message', '')}" for e in errors[:5]) or "数据校验失败"
        super().__init__(msg)


def _validate_writeback_payload(
    changes: list[dict[str, Any]],
    inserts: list[dict[str, Any]],
    field_rules: dict[str, Any] | None,
    unique_checker: Any = None,
) -> None:
    """对填报修改与新增行执行必填(required)、正则(regex)、数值范围(min/max)及库内唯一性(unique)校验。"""
    rules = field_rules if isinstance(field_rules, dict) else {}
    if not rules:
        return
    errors: list[dict[str, Any]] = []

    def _check_one(field: str, val: Any, row_key: Any = None, pk_val: Any = None) -> None:
        rule = rules.get(field)
        if not isinstance(rule, dict):
            return
        sval = "" if val is None else str(val).strip()
        if rule.get("required") and not sval:
            errors.append({"rowKey": row_key, "field": field, "message": "不能为空"})
            return
        if not sval:
            return
        pat = str(rule.get("regex") or "").strip()
        if pat:
            try:
                if not re.fullmatch(pat, sval):
                    errors.append({"rowKey": row_key, "field": field, "message": str(rule.get("regexMsg") or "格式不符合要求")})
            except re.error:
                pass
        if rule.get("min") is not None or rule.get("max") is not None:
            try:
                num = float(sval.replace(",", ""))
                if rule.get("min") is not None and num < float(rule["min"]):
                    errors.append({"rowKey": row_key, "field": field, "message": f"不能小于 {rule['min']}"})
                if rule.get("max") is not None and num > float(rule["max"]):
                    errors.append({"rowKey": row_key, "field": field, "message": f"不能大于 {rule['max']}"})
            except ValueError:
                errors.append({"rowKey": row_key, "field": field, "message": "必须为有效数字"})
        if rule.get("unique") and callable(unique_checker):
            if unique_checker(field, val, pk_val):
                errors.append({"rowKey": row_key, "field": field, "message": f"值 '{sval}' 已存在（不允许重复）"})

    for item in changes:
        _check_one(str(item.get("field") or ""), item.get("value"), row_key=item.get("pkValue"), pk_val=item.get("pkValue"))
    for idx, rec in enumerate(inserts):
        if not isinstance(rec, dict):
            continue
        for f in set(rules.keys()) | set(rec.keys()):
            _check_one(f, rec.get(f), row_key=f"insert_{idx}", pk_val=None)

    if errors:
        raise WritebackValidationError(errors)


def _save_writeback_history(hist_entries: list[tuple[str, str, str, str, str, str, str]]) -> None:
    """将一批填报写回前后快照安全落库至 writeback_history。"""
    if not hist_entries:
        return
    try:
        from backend.services.auth_service import get_current_user_ctx
        uname = str(get_current_user_ctx().get("username") or "anonymous")
        ts_h = now_iso()
        with get_meta_conn() as mconn:
            mconn.executemany(
                """
                INSERT INTO writeback_history (
                    batch_id, table_name, pk_field, pk_value, action, before_json, after_json, username, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [(*e, uname, ts_h) for e in hist_entries],
            )
    except Exception:
        pass


def apply_writeback_updates(
    table: str,
    pk_field: str,
    changes: list[dict[str, Any]],
    inserts: list[dict[str, Any]] | None = None,
    deletes: list[Any] | None = None,
    datasource_id: int | None = None,
    handler_type: str = "sql",
    api_config: dict[str, Any] | None = None,
    field_rules: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """受控 Web 填报写回：支持多源 SQLite/外部 SQL 事务写回、API 处理器转发与字段级校验并触发实时广播。"""
    inserts = inserts or []
    deletes = deletes or []
    if not changes and not inserts and not deletes:
        return {"updated": 0, "inserted": 0, "deleted": 0}

    htype = str(handler_type or "sql").strip().lower()
    if htype == "api":
        _validate_writeback_payload(changes, inserts, field_rules, unique_checker=None)
        acfg = _resolve_env_placeholders(api_config or {})
        url = str(acfg.get("url") or "").strip()
        if not url:
            raise ValueError("API 写回处理器缺少提交 URL")
        validate_api_url_ssrf(url)
        method = str(acfg.get("method") or "POST").upper()
        if method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
            raise ValueError(f"不支持的 API 写回 HTTP 方法: {method}")
        headers = acfg.get("headers") if isinstance(acfg.get("headers"), dict) else {}
        body = {"table": table, "pk_field": pk_field, "changes": changes, "inserts": inserts, "deletes": deletes}
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.request(method, url, headers=headers, json=body)
            resp.raise_for_status()
            data = resp.json() if resp.content else {"ok": True}
        if isinstance(data, dict) and data.get("ok") is False or (isinstance(data, dict) and data.get("success") is False):
            raise ValueError(str(data.get("message") or "API 写回处理器返回失败"))
        query_cache.invalidate_prefix()
        try:
            from backend.services.realtime_service import realtime_hub
            realtime_hub.publish_by_table(table, datasource_id=datasource_id, reason="writeback_api")
        except Exception:
            pass
        return {
            "updated": len(changes),
            "inserted": len(inserts),
            "deleted": len(deletes),
            "handler": "api",
            "api_response": data,
        }

    if not IDENT_RE.match(table) or not IDENT_RE.match(pk_field):
        raise ValueError("非法的写回表名或主键字段")

    src_row: dict[str, Any] | None = None
    if datasource_id:
        with get_meta_conn() as mconn:
            r = mconn.execute("SELECT * FROM datasources WHERE id = ?", (datasource_id,)).fetchone()
            if r:
                src_row = dict(r)
    src_type = str((src_row or {}).get("type") or "sqlite").lower()
    src_cfg = _resolve_env_placeholders(json.loads((src_row or {}).get("config_json") or "{}")) if src_row else {}

    if src_row and src_type in EXTERNAL_SQL_TYPES:
        pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, src_cfg)
        ph = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
        healthy = True
        try:
            def _ext_unique(field: str, val: Any, pk_val: Any) -> bool:
                if not IDENT_RE.match(field):
                    return False
                cur_u = econn.cursor()
                if pk_val is not None:
                    cur_u.execute(f'SELECT 1 FROM "{table}" WHERE "{field}" = {ph} AND "{pk_field}" != {ph} LIMIT 1', (val, pk_val))
                else:
                    cur_u.execute(f'SELECT 1 FROM "{table}" WHERE "{field}" = {ph} LIMIT 1', (val,))
                hit = cur_u.fetchone() is not None
                cur_u.close()
                return hit

            _validate_writeback_payload(changes, inserts, field_rules, unique_checker=_ext_unique)
            import uuid as _uuid
            batch_id = f"wb_{int(time.time() * 1000)}_{_uuid.uuid4().hex[:6]}"
            hist_entries: list[tuple[str, str, str, str, str, str, str]] = []
            cur = econn.cursor()
            updated = 0
            for item in changes:
                field = str(item.get("field") or "")
                pk_val = item.get("pkValue")
                if not IDENT_RE.match(field) or field == pk_field or pk_val is None:
                    continue
                before_dict: dict[str, Any] = {}
                try:
                    cur.execute(f'SELECT * FROM "{table}" WHERE "{pk_field}" = {ph}', (pk_val,))
                    old_r = cur.fetchone()
                    if old_r is not None and cur.description:
                        before_dict = {d[0]: _to_json_safe(old_r[i]) for i, d in enumerate(cur.description)}
                except Exception:
                    pass
                cur.execute(f'UPDATE "{table}" SET "{field}" = {ph} WHERE "{pk_field}" = {ph}', (item.get("value"), pk_val))
                rc = max(0, cur.rowcount or 0)
                if rc > 0:
                    updated += rc
                    after_dict = dict(before_dict)
                    after_dict[field] = item.get("value")
                    hist_entries.append((batch_id, table, pk_field, str(pk_val), "update", json.dumps(before_dict, ensure_ascii=False, default=str), json.dumps(after_dict, ensure_ascii=False, default=str)))
            inserted = 0
            for row_obj in inserts:
                if not isinstance(row_obj, dict):
                    continue
                cols = [k for k in row_obj.keys() if IDENT_RE.match(str(k)) and k != pk_field]
                if not cols:
                    continue
                quoted_cols = ", ".join('"' + c + '"' for c in cols)
                placeholders = ", ".join(ph for _ in cols)
                cur.execute(
                    f'INSERT INTO "{table}" ({quoted_cols}) VALUES ({placeholders})',
                    tuple(row_obj[c] for c in cols),
                )
                rc = max(0, cur.rowcount or 0)
                if rc > 0:
                    inserted += rc
                    new_pk = getattr(cur, "lastrowid", None)
                    after_dict = {c: row_obj[c] for c in cols}
                    if new_pk is not None:
                        after_dict[pk_field] = new_pk
                    hist_entries.append((batch_id, table, pk_field, str(new_pk or ""), "insert", "{}", json.dumps(after_dict, ensure_ascii=False, default=str)))
            deleted = 0
            for pk_val in deletes:
                if pk_val is None:
                    continue
                before_dict = {}
                try:
                    cur.execute(f'SELECT * FROM "{table}" WHERE "{pk_field}" = {ph}', (pk_val,))
                    old_r = cur.fetchone()
                    if old_r is not None and cur.description:
                        before_dict = {d[0]: _to_json_safe(old_r[i]) for i, d in enumerate(cur.description)}
                except Exception:
                    pass
                cur.execute(f'DELETE FROM "{table}" WHERE "{pk_field}" = {ph}', (pk_val,))
                rc = max(0, cur.rowcount or 0)
                if rc > 0:
                    deleted += rc
                    hist_entries.append((batch_id, table, pk_field, str(pk_val), "delete", json.dumps(before_dict, ensure_ascii=False, default=str), "{}"))
            econn.commit()
            cur.close()
            _save_writeback_history(hist_entries)
        except Exception:
            healthy = False
            try:
                econn.rollback()
            except Exception:
                pass
            raise
        finally:
            ext_conn_pool.release(pool_key, econn, protocol, driver_name, healthy=healthy)
    else:
        from backend.db import get_meta_db_path
        target_path = _resolve_sqlite_path(src_cfg.get("path", "")) if (src_row and src_cfg.get("path")) else get_sample_db_path()
        if Path(target_path).resolve() == get_meta_db_path().resolve():
            raise ValueError("安全策略拦截：禁止将平台系统元数据库 (report.db) 作为业务填报写回目标")
        conn = sqlite3.connect(str(target_path), timeout=15.0, isolation_level="IMMEDIATE")
        try:
            conn.execute("PRAGMA busy_timeout = 15000")
            valid_cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()}
            if not valid_cols or pk_field not in valid_cols:
                raise ValueError(f"目标表 '{table}' 或主键 '{pk_field}' 不存在")

            def _sqlite_unique(field: str, val: Any, pk_val: Any) -> bool:
                if field not in valid_cols:
                    return False
                if pk_val is not None:
                    row_u = conn.execute(
                        f'SELECT 1 FROM "{table}" WHERE "{field}" = ? AND "{pk_field}" != ? LIMIT 1',
                        (val, pk_val),
                    ).fetchone()
                else:
                    row_u = conn.execute(f'SELECT 1 FROM "{table}" WHERE "{field}" = ? LIMIT 1', (val,)).fetchone()
                return row_u is not None

            _validate_writeback_payload(changes, inserts, field_rules, unique_checker=_sqlite_unique)

            import uuid as _uuid
            batch_id = f"wb_{int(time.time() * 1000)}_{_uuid.uuid4().hex[:6]}"
            hist_entries: list[tuple[str, str, str, str, str, str, str]] = []

            updated = 0
            for item in changes:
                field = str(item.get("field") or "")
                pk_val = item.get("pkValue")
                new_val = item.get("value")
                if field not in valid_cols or field == pk_field or pk_val is None:
                    continue
                old_row = conn.execute(f'SELECT * FROM "{table}" WHERE "{pk_field}" = ?', (pk_val,)).fetchone()
                old_cols = [d[0] for d in conn.execute(f'PRAGMA table_info("{table}")').fetchall()] if False else None
                before_dict: dict[str, Any] = {}
                if old_row is not None:
                    col_names = [r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]
                    before_dict = {c: old_row[idx] for idx, c in enumerate(col_names)}
                cur = conn.execute(f'UPDATE "{table}" SET "{field}" = ? WHERE "{pk_field}" = ?', (new_val, pk_val))
                if cur.rowcount > 0:
                    updated += cur.rowcount
                    after_dict = dict(before_dict)
                    after_dict[field] = new_val
                    hist_entries.append((
                        batch_id, table, pk_field, str(pk_val), "update",
                        json.dumps(before_dict, ensure_ascii=False, default=str),
                        json.dumps(after_dict, ensure_ascii=False, default=str),
                    ))

            inserted = 0
            for row_obj in inserts:
                if not isinstance(row_obj, dict):
                    continue
                cols = [k for k in row_obj.keys() if k in valid_cols and k != pk_field]
                if not cols:
                    continue
                vals = [row_obj[k] for k in cols]
                col_sql = ", ".join(f'"{c}"' for c in cols)
                ph_sql = ", ".join("?" for _ in cols)
                cur = conn.execute(f'INSERT INTO "{table}" ({col_sql}) VALUES ({ph_sql})', vals)
                if cur.rowcount > 0:
                    inserted += cur.rowcount
                    new_pk = cur.lastrowid
                    after_dict = {k: row_obj[k] for k in cols}
                    after_dict[pk_field] = new_pk
                    hist_entries.append((
                        batch_id, table, pk_field, str(new_pk), "insert",
                        "{}",
                        json.dumps(after_dict, ensure_ascii=False, default=str),
                    ))

            deleted = 0
            for pk_val in deletes:
                if pk_val is None:
                    continue
                old_row = conn.execute(f'SELECT * FROM "{table}" WHERE "{pk_field}" = ?', (pk_val,)).fetchone()
                before_dict = {}
                if old_row is not None:
                    col_names = [r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()]
                    before_dict = {c: old_row[idx] for idx, c in enumerate(col_names)}
                cur = conn.execute(f'DELETE FROM "{table}" WHERE "{pk_field}" = ?', (pk_val,))
                if cur.rowcount > 0:
                    deleted += cur.rowcount
                    hist_entries.append((
                        batch_id, table, pk_field, str(pk_val), "delete",
                        json.dumps(before_dict, ensure_ascii=False, default=str),
                        "{}",
                    ))

            conn.commit()
            if hist_entries:
                try:
                    from backend.services.auth_service import get_current_user_ctx
                    uname = str(get_current_user_ctx().get("username") or "anonymous")
                    ts_h = now_iso()
                    with get_meta_conn() as mconn:
                        mconn.executemany(
                            """
                            INSERT INTO writeback_history (
                                batch_id, table_name, pk_field, pk_value, action, before_json, after_json, username, created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            [(*e, uname, ts_h) for e in hist_entries],
                        )
                except Exception:
                    pass
        finally:
            conn.close()

    query_cache.invalidate_prefix()
    try:
        from backend.services.realtime_service import realtime_hub

        realtime_hub.publish_by_table(table, datasource_id=datasource_id, reason="writeback")
    except Exception:
        pass
    out_res = {"updated": updated, "inserted": inserted, "deleted": deleted, "handler": "sql"}
    if "batch_id" in locals():
        out_res["batch_id"] = batch_id
    return out_res


def list_writeback_history(table_name: str = "", limit: int = 50) -> list[dict[str, Any]]:
    """按批次返回最近填报写回历史快照（供一键撤销与审计追溯）。"""
    with get_meta_conn() as conn:
        if table_name:
            rows = conn.execute(
                "SELECT * FROM writeback_history WHERE table_name = ? ORDER BY id DESC LIMIT ?",
                (table_name, max(1, min(limit * 5, 500))),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM writeback_history ORDER BY id DESC LIMIT ?",
                (max(1, min(limit * 5, 500)),),
            ).fetchall()
    batches: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for r in rows:
        bid = r["batch_id"]
        if bid not in batches:
            if len(order) >= limit:
                continue
            order.append(bid)
            batches[bid] = {
                "batch_id": bid,
                "table_name": r["table_name"],
                "pk_field": r["pk_field"],
                "username": r["username"],
                "created_at": r["created_at"],
                "counts": {"insert": 0, "update": 0, "delete": 0},
                "items": [],
            }
        act = str(r["action"] or "")
        if act in batches[bid]["counts"]:
            batches[bid]["counts"][act] += 1
        batches[bid]["items"].append({
            "id": r["id"],
            "table_name": r["table_name"],
            "pk_field": r["pk_field"],
            "pk_value": r["pk_value"],
            "action": act,
            "before": json.loads(r["before_json"] or "{}"),
            "after": json.loads(r["after_json"] or "{}"),
        })
    return [batches[b] for b in order]


def rollback_writeback_batch(batch_id: str, datasource_id: int | None = None) -> dict[str, Any]:
    """按批次号逆序撤销一次填报写回（insert->DELETE、update->恢复 before、delete->重新 INSERT）。"""
    bid = str(batch_id or "").strip()
    if not bid:
        raise ValueError("缺少撤销批次号 batch_id")
    with get_meta_conn() as mconn:
        items = mconn.execute(
            "SELECT * FROM writeback_history WHERE batch_id = ? ORDER BY id DESC",
            (bid,),
        ).fetchall()
        if not items:
            raise ValueError(f"未找到写回批次 '{bid}' 或该批次已被撤销")
        src_row: dict[str, Any] | None = None
        if datasource_id:
            sr = mconn.execute("SELECT * FROM datasources WHERE id = ?", (datasource_id,)).fetchone()
            if sr:
                src_row = dict(sr)
    src_type = str((src_row or {}).get("type") or "sqlite").lower()
    src_cfg: dict[str, Any] = _resolve_env_placeholders(json.loads((src_row or {}).get("config_json") or "{}")) if src_row else {}

    touched_tables: set[str] = set()
    reverted = 0
    if src_row and src_type in EXTERNAL_SQL_TYPES:
        pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, src_cfg)
        ph = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
        healthy = True
        try:
            cur = econn.cursor()
            for it in items:
                tbl = str(it["table_name"] or "")
                pk_f = str(it["pk_field"] or "id")
                pk_v = it["pk_value"]
                act = str(it["action"] or "")
                if not IDENT_RE.match(tbl) or not IDENT_RE.match(pk_f):
                    continue
                touched_tables.add(tbl)
                before_obj = json.loads(it["before_json"] or "{}")
                if act == "insert" and pk_v:
                    cur.execute(f'DELETE FROM "{tbl}" WHERE "{pk_f}" = {ph}', (pk_v,))
                    reverted += max(0, cur.rowcount or 0)
                elif act == "update" and isinstance(before_obj, dict) and before_obj:
                    upd_cols = [c for c in before_obj.keys() if IDENT_RE.match(str(c)) and c != pk_f]
                    if upd_cols:
                        set_sql = ", ".join(f'"{c}" = {ph}' for c in upd_cols)
                        cur.execute(f'UPDATE "{tbl}" SET {set_sql} WHERE "{pk_f}" = {ph}', tuple(before_obj[c] for c in upd_cols) + (pk_v,))
                        reverted += max(0, cur.rowcount or 0)
                elif act == "delete" and isinstance(before_obj, dict) and before_obj:
                    ins_cols = [c for c in before_obj.keys() if IDENT_RE.match(str(c))]
                    if ins_cols:
                        col_sql = ", ".join(f'"{c}"' for c in ins_cols)
                        ph_sql = ", ".join(ph for _ in ins_cols)
                        cur.execute(f'INSERT INTO "{tbl}" ({col_sql}) VALUES ({ph_sql})', tuple(before_obj[c] for c in ins_cols))
                        reverted += max(0, cur.rowcount or 0)
            econn.commit()
            cur.close()
        except Exception:
            healthy = False
            try:
                econn.rollback()
            except Exception:
                pass
            raise
        finally:
            ext_conn_pool.release(pool_key, econn, protocol, driver_name, healthy=healthy)
    else:
        target_path = _resolve_sqlite_path(src_cfg.get("path", "")) if src_cfg.get("path") else get_sample_db_path()
        conn = sqlite3.connect(str(target_path), timeout=15.0, isolation_level="IMMEDIATE")
        try:
            conn.execute("PRAGMA busy_timeout = 15000")
            for it in items:
                tbl = str(it["table_name"] or "")
                pk_f = str(it["pk_field"] or "id")
                pk_v = it["pk_value"]
                act = str(it["action"] or "")
                if not IDENT_RE.match(tbl) or not IDENT_RE.match(pk_f):
                    continue
                valid_cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{tbl}")').fetchall()}
                if not valid_cols or pk_f not in valid_cols:
                    continue
                touched_tables.add(tbl)
                before_obj = json.loads(it["before_json"] or "{}")
                if act == "insert":
                    cur = conn.execute(f'DELETE FROM "{tbl}" WHERE "{pk_f}" = ?', (pk_v,))
                    reverted += max(0, cur.rowcount)
                elif act == "update" and isinstance(before_obj, dict) and before_obj:
                    upd_cols = [c for c in before_obj.keys() if c in valid_cols and c != pk_f]
                    if upd_cols:
                        set_sql = ", ".join(f'"{c}" = ?' for c in upd_cols)
                        cur = conn.execute(
                            f'UPDATE "{tbl}" SET {set_sql} WHERE "{pk_f}" = ?',
                            [before_obj[c] for c in upd_cols] + [pk_v],
                        )
                        reverted += max(0, cur.rowcount)
                elif act == "delete" and isinstance(before_obj, dict) and before_obj:
                    ins_cols = [c for c in before_obj.keys() if c in valid_cols]
                    if ins_cols:
                        col_sql = ", ".join(f'"{c}"' for c in ins_cols)
                        ph_sql = ", ".join("?" for _ in ins_cols)
                        cur = conn.execute(
                            f'INSERT OR REPLACE INTO "{tbl}" ({col_sql}) VALUES ({ph_sql})',
                            [before_obj[c] for c in ins_cols],
                        )
                        reverted += max(0, cur.rowcount)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    with get_meta_conn() as mconn:
        mconn.execute("DELETE FROM writeback_history WHERE batch_id = ?", (bid,))
    query_cache.invalidate_prefix()
    try:
        from backend.services.realtime_service import realtime_hub
        for tb in touched_tables:
            realtime_hub.publish_by_table(tb, datasource_id=datasource_id, reason="writeback_rollback")
    except Exception:
        pass
    return {"ok": True, "batch_id": bid, "reverted": reverted, "tables": sorted(touched_tables)}


def _sanitize_ident(raw: str, fallback: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_]", "_", raw.strip())
    if not cleaned or cleaned[0].isdigit():
        cleaned = f"{fallback}_{cleaned}" if cleaned else fallback
    return cleaned[:48].lower()


def import_uploaded_file_as_dataset(
    filename: str,
    raw_bytes: bytes,
    dataset_name: str = "",
    dataset_code: str = "",
) -> dict[str, Any]:
    ext = Path(filename).suffix.lower()
    headers: list[str] = []
    records: list[list[Any]] = []

    if ext == ".csv":
        text = raw_bytes.decode("utf-8-sig", errors="replace")
        all_rows = list(csv.reader(io.StringIO(text)))
        if not all_rows:
            raise ValueError("CSV 文件内容为空")
        headers = [h.strip() or f"col_{i+1}" for i, h in enumerate(all_rows[0])]
        records = all_rows[1:]
    elif ext in (".xlsx", ".xlsm", ".xls"):
        parsed = parse_excel_bytes(raw_bytes, filename=filename)
        tables = parsed["tables"]
        if not tables or not tables[0]["fields"]:
            raise ValueError("Excel 工作表内容为空")
        first = tables[0]
        headers = list(first["fields"])
        records = [[r.get(f, "") for f in headers] for r in first["rows"]]
    elif ext in (".e", ".qs", ".dt", ".dat", ".txt"):
        txt, _ = decode_efile_bytes(raw_bytes)
        parsed = parse_efile_text(txt)
        tables = parsed["tables"]
        if not tables or not tables[0]["fields"]:
            raise ValueError("E 文件未解析到有效表数据")
        first = tables[0]
        headers = list(first["fields"])
        records = [[r.get(f, "") for f in headers] for r in first["rows"]]
    else:
        raise ValueError("仅支持上传 .csv / .xls / .xlsx / E文件(.e/.qs/.dt) 格式")

    safe_cols: list[str] = []
    seen: set[str] = set()
    for idx, h in enumerate(headers):
        col = _sanitize_ident(h, f"col_{idx+1}")
        orig = col
        n = 2
        while col in seen:
            col = f"{orig}_{n}"
            n += 1
        seen.add(col)
        safe_cols.append(col)

    stem = Path(filename).stem
    ts_suffix = str(int(time.time()))[-5:]
    tbl_name = _sanitize_ident(f"imp_{dataset_code or stem}_{ts_suffix}", "imp_tbl")
    code = _sanitize_ident(dataset_code or f"imp_{stem}_{ts_suffix}", "imp_ds")
    name = (dataset_name or f"导入表 · {stem}")[:100]

    col_types = []
    for c_idx in range(len(safe_cols)):
        is_num = True
        has_val = False
        for r in records[:100]:
            val = r[c_idx] if c_idx < len(r) else None
            if val is None or str(val).strip() == "":
                continue
            has_val = True
            try:
                float(str(val).replace(",", ""))
            except ValueError:
                is_num = False
                break
        col_types.append("REAL" if (has_val and is_num) else "TEXT")

    sample_path = get_sample_db_path()
    sconn = sqlite3.connect(str(sample_path), timeout=15.0, isolation_level="IMMEDIATE")
    try:
        sconn.execute("PRAGMA busy_timeout = 15000")
        cols_ddl = ", ".join(f'"{c}" {t}' for c, t in zip(safe_cols, col_types))
        sconn.execute(f'CREATE TABLE "{tbl_name}" ({cols_ddl})')
        placeholders = ", ".join("?" for _ in safe_cols)
        batch = []
        for r in records[:10000]:
            vals = []
            for c_idx, c_type in enumerate(col_types):
                raw_v = r[c_idx] if c_idx < len(r) else None
                if raw_v is None or str(raw_v).strip() == "":
                    vals.append(None)
                elif c_type == "REAL":
                    try:
                        vals.append(float(str(raw_v).replace(",", "")))
                    except ValueError:
                        vals.append(None)
                else:
                    vals.append(str(raw_v))
            batch.append(tuple(vals))
        if batch:
            sconn.executemany(f'INSERT INTO "{tbl_name}" VALUES ({placeholders})', batch)
        sconn.commit()
    finally:
        sconn.close()

    ts = now_iso()
    sql_text = f"SELECT {', '.join(safe_cols)} FROM {tbl_name}"
    with get_meta_conn() as conn:
        ds_src = conn.execute("SELECT id FROM datasources WHERE type = 'sqlite' ORDER BY id LIMIT 1").fetchone()
        ds_id = ds_src["id"] if ds_src else None
        cur = conn.execute(
            """
            INSERT INTO datasets (
                datasource_id, name, code, type, query_text, params_json, fields_json,
                config_json, created_at, updated_at
            ) VALUES (?, ?, ?, 'sql', ?, '[]', ?, '{"cacheTtl":30}', ?, ?)
            """,
            (ds_id, name, code, sql_text, json.dumps(safe_cols, ensure_ascii=False), ts, ts),
        )
        row = conn.execute("SELECT * FROM datasets WHERE id = ?", (cur.lastrowid,)).fetchone()
    query_cache.invalidate_prefix()
    try:
        from backend.services.realtime_service import realtime_hub

        realtime_hub.publish_datasets([code], reason="file_upload")
    except Exception:
        pass
    return {
        "id": row["id"],
        "datasource_id": row["datasource_id"],
        "name": row["name"],
        "code": row["code"],
        "type": row["type"],
        "query_text": row["query_text"],
        "params": [],
        "fields": safe_cols,
        "config": {"cacheTtl": 30},
        "table_name": tbl_name,
        "imported_rows": len(batch),
    }


def apply_master_detail_writeback(
    master: dict[str, Any],
    details: list[dict[str, Any]],
    datasource_id: int | None = None,
) -> dict[str, Any]:
    """主子表联动单事务写回：先写主表获取主键值，再自动回填外键批量写子表并触发实时广播。"""
    m_table = str(master.get("table") or "").strip()
    m_pk = str(master.get("pk_field") or "id").strip()
    m_record = master.get("record") if isinstance(master.get("record"), dict) else {}
    m_pk_val = master.get("pk_value")
    if not IDENT_RE.match(m_table) or not IDENT_RE.match(m_pk):
        raise ValueError("主表名或主键字段非法")

    src_cfg: dict[str, Any] = {}
    src_type = "sqlite"
    if datasource_id:
        with get_meta_conn() as mconn:
            r = mconn.execute("SELECT type, config_json FROM datasources WHERE id = ?", (datasource_id,)).fetchone()
            if r:
                src_type = str(r["type"] or "sqlite").lower()
                src_cfg = _resolve_env_placeholders(json.loads(r["config_json"] or "{}"))
    if src_type != "sqlite":
        raise ValueError(f"主子表联动写回当前仅支持 SQLite 业务库，禁止对外部数据源 ({src_type}) 静默降级写入本地示例库")
    from backend.db import get_meta_db_path
    target_path = _resolve_sqlite_path(src_cfg.get("path", "")) if src_cfg.get("path") else get_sample_db_path()
    if Path(target_path).resolve() == get_meta_db_path().resolve():
        raise ValueError("安全策略拦截：禁止将平台系统元数据库 (report.db) 作为主子表填报写回目标")

    touched_tables: set[str] = {m_table}
    detail_summary: list[dict[str, Any]] = []
    import uuid as _uuid
    batch_id = f"wb_md_{int(time.time() * 1000)}_{_uuid.uuid4().hex[:6]}"
    hist_entries: list[tuple[str, str, str, str, str, str, str]] = []
    conn = sqlite3.connect(str(target_path), timeout=15.0, isolation_level="IMMEDIATE")
    try:
        conn.execute("PRAGMA busy_timeout = 15000")
        m_cols_list = [r[1] for r in conn.execute(f'PRAGMA table_info("{m_table}")').fetchall()]
        m_cols = set(m_cols_list)
        if not m_cols or m_pk not in m_cols:
            raise ValueError(f"主表 '{m_table}' 或主键 '{m_pk}' 不存在")

        if m_pk_val is not None and str(m_pk_val) != "":
            upd_cols = [k for k in m_record.keys() if k in m_cols and k != m_pk]
            if upd_cols:
                old_m = conn.execute(f'SELECT * FROM "{m_table}" WHERE "{m_pk}" = ?', (m_pk_val,)).fetchone()
                before_m = {c: old_m[i] for i, c in enumerate(m_cols_list)} if old_m is not None else {}
                set_sql = ", ".join(f'"{c}" = ?' for c in upd_cols)
                conn.execute(f'UPDATE "{m_table}" SET {set_sql} WHERE "{m_pk}" = ?', [m_record[c] for c in upd_cols] + [m_pk_val])
                after_m = dict(before_m)
                for c in upd_cols:
                    after_m[c] = m_record[c]
                hist_entries.append((batch_id, m_table, m_pk, str(m_pk_val), "update", json.dumps(before_m, ensure_ascii=False, default=str), json.dumps(after_m, ensure_ascii=False, default=str)))
            resolved_pk = m_pk_val
        else:
            ins_cols = [k for k in m_record.keys() if k in m_cols and k != m_pk]
            if not ins_cols:
                raise ValueError("主表新增记录缺少有效字段")
            col_sql = ", ".join(f'"{c}"' for c in ins_cols)
            ph_sql = ", ".join("?" for _ in ins_cols)
            cur = conn.execute(f'INSERT INTO "{m_table}" ({col_sql}) VALUES ({ph_sql})', [m_record[c] for c in ins_cols])
            resolved_pk = cur.lastrowid
            after_m = {c: m_record[c] for c in ins_cols}
            after_m[m_pk] = resolved_pk
            hist_entries.append((batch_id, m_table, m_pk, str(resolved_pk), "insert", "{}", json.dumps(after_m, ensure_ascii=False, default=str)))

        for d_spec in details or []:
            d_tbl = str(d_spec.get("table") or "").strip()
            d_pk = str(d_spec.get("pk_field") or "id").strip()
            fk_field = str(d_spec.get("fk_field") or "").strip()
            if not (IDENT_RE.match(d_tbl) and IDENT_RE.match(d_pk)):
                continue
            d_cols_list = [r[1] for r in conn.execute(f'PRAGMA table_info("{d_tbl}")').fetchall()]
            d_cols = set(d_cols_list)
            if not d_cols or d_pk not in d_cols:
                raise ValueError(f"子表 '{d_tbl}' 或主键 '{d_pk}' 不存在")
            touched_tables.add(d_tbl)
            d_ins, d_upd, d_del = 0, 0, 0
            for ch in d_spec.get("changes") or []:
                fld = str(ch.get("field") or "")
                pv = ch.get("pkValue")
                if fld in d_cols and fld != d_pk and pv is not None:
                    old_d = conn.execute(f'SELECT * FROM "{d_tbl}" WHERE "{d_pk}" = ?', (pv,)).fetchone()
                    before_d = {c: old_d[i] for i, c in enumerate(d_cols_list)} if old_d is not None else {}
                    c2 = conn.execute(f'UPDATE "{d_tbl}" SET "{fld}" = ? WHERE "{d_pk}" = ?', (ch.get("value"), pv))
                    if c2.rowcount > 0:
                        d_upd += c2.rowcount
                        after_d = dict(before_d)
                        after_d[fld] = ch.get("value")
                        hist_entries.append((batch_id, d_tbl, d_pk, str(pv), "update", json.dumps(before_d, ensure_ascii=False, default=str), json.dumps(after_d, ensure_ascii=False, default=str)))
            for row_obj in d_spec.get("inserts") or []:
                if not isinstance(row_obj, dict):
                    continue
                rec = dict(row_obj)
                if fk_field and fk_field in d_cols:
                    rec[fk_field] = resolved_pk
                cols = [k for k in rec.keys() if k in d_cols and k != d_pk]
                if not cols:
                    continue
                quoted_cols = ", ".join('"' + c + '"' for c in cols)
                placeholders = ", ".join("?" for _ in cols)
                c2 = conn.execute(
                    f'INSERT INTO "{d_tbl}" ({quoted_cols}) VALUES ({placeholders})',
                    [rec[c] for c in cols],
                )
                if c2.rowcount > 0:
                    d_ins += c2.rowcount
                    after_d = {c: rec[c] for c in cols}
                    after_d[d_pk] = c2.lastrowid
                    hist_entries.append((batch_id, d_tbl, d_pk, str(c2.lastrowid), "insert", "{}", json.dumps(after_d, ensure_ascii=False, default=str)))
            for pv in d_spec.get("deletes") or []:
                if pv is not None:
                    old_d = conn.execute(f'SELECT * FROM "{d_tbl}" WHERE "{d_pk}" = ?', (pv,)).fetchone()
                    before_d = {c: old_d[i] for i, c in enumerate(d_cols_list)} if old_d is not None else {}
                    c2 = conn.execute(f'DELETE FROM "{d_tbl}" WHERE "{d_pk}" = ?', (pv,))
                    if c2.rowcount > 0:
                        d_del += c2.rowcount
                        hist_entries.append((batch_id, d_tbl, d_pk, str(pv), "delete", json.dumps(before_d, ensure_ascii=False, default=str), "{}"))
            detail_summary.append({"table": d_tbl, "inserted": d_ins, "updated": d_upd, "deleted": d_del})

        conn.commit()
        _save_writeback_history(hist_entries)
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    query_cache.invalidate_prefix()
    try:
        from backend.services.realtime_service import realtime_hub
        for tb in touched_tables:
            realtime_hub.publish_by_table(tb, datasource_id=datasource_id, reason="writeback_master_detail")
    except Exception:
        pass
    return {"ok": True, "batch_id": batch_id, "master_table": m_table, "master_pk": resolved_pk, "details": detail_summary}


def parse_excel_for_fill_import(
    filename: str,
    raw_bytes: bytes,
    editable_fields: list[str],
    pk_field: str = "id",
) -> dict[str, Any]:
    """解析上传的 Excel/CSV 文件为填报批量新增/修改记录，供在线填报界面校验与提交。"""
    ext = Path(filename or "").suffix.lower()
    if ext == ".csv":
        txt = raw_bytes.decode("utf-8-sig", errors="replace")
        reader = csv.DictReader(io.StringIO(txt))
        headers = [str(h or "").strip() for h in (reader.fieldnames or []) if str(h or "").strip()]
        rows = [dict(r) for r in reader]
    elif ext in (".xlsx", ".xlsm"):
        parsed = parse_excel_bytes(raw_bytes)
        tables = parsed.get("tables") or []
        if not tables:
            raise ValueError("Excel 文件中未发现有效工作表数据")
        headers = list(tables[0].get("fields") or [])
        rows = list(tables[0].get("rows") or [])
    else:
        raise ValueError(f"填报批量导入仅支持 .xlsx/.csv 文件，收到: {ext}")

    allowed = set(editable_fields or headers)
    matched_cols = [h for h in headers if h in allowed]
    unmatched_cols = [h for h in headers if h not in allowed and h != pk_field]
    changes: list[dict[str, Any]] = []
    inserts: list[dict[str, Any]] = []
    for r in rows[:2000]:
        pk_v = r.get(pk_field)
        if pk_v not in (None, ""):
            for col in matched_cols:
                if col == pk_field:
                    continue
                changes.append({"pkValue": pk_v, "field": col, "value": r.get(col)})
        else:
            rec = {col: r.get(col) for col in matched_cols if col != pk_field}
            if any(v not in (None, "") for v in rec.values()):
                inserts.append(rec)
    return {
        "ok": True,
        "total_rows": len(rows),
        "matched_columns": matched_cols,
        "unmatched_columns": unmatched_cols,
        "changes": changes,
        "inserts": inserts,
    }


def _collect_var_references() -> dict[str, list[dict[str, Any]]]:
    """扫描所有数据源配置中的 `${VAR}` 引用，统计每个变量关联的数据源清单。"""
    refs: dict[str, list[dict[str, Any]]] = {}
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, name, type, config_json FROM datasources ORDER BY id ASC").fetchall()
    for r in rows:
        raw_json = str(r["config_json"] or "")
        if "${" not in raw_json:
            continue
        found = set(_ENV_VAR_RE.findall(raw_json))
        for vn in found:
            refs.setdefault(vn, []).append({
                "id": int(r["id"]),
                "name": str(r["name"] or ""),
                "type": str(r["type"] or ""),
            })
    return refs


def get_ds_env_vars_config(include_refs: bool = True) -> dict[str, Any]:
    """获取平台数据源全局路径与连接变量配置（含当前生效值与引用统计）。"""
    doc = _load_ds_env_vars_doc_cached()
    active = doc.get("active_profile") or "default"
    refs_map = _collect_var_references() if include_refs else {}
    out_vars: list[dict[str, Any]] = []
    for item in doc.get("vars") or []:
        name = str(item.get("name") or "")
        vals = dict(item.get("values") or {})
        raw_val = str(vals.get(active) or "").strip()
        fallback_used = False
        if not raw_val and active != "default":
            raw_val = str(vals.get("default") or "").strip()
            fallback_used = bool(raw_val)
        env_key = name if name.startswith(("REPORT_DS_", "DS_ENV_", "REPORT_TEST_")) else f"REPORT_DS_{name}"
        env_override = os.environ.get(env_key, "")
        overridden_by_env = bool(env_override)
        eff_val = env_override if overridden_by_env else raw_val
        ref_list = refs_map.get(name) or []
        out_vars.append({
            "name": name,
            "kind": item.get("kind") or "general",
            "description": item.get("description") or "",
            "values": vals,
            "effective_value": eff_val,
            "fallback_to_default": fallback_used and not overridden_by_env,
            "overridden_by_env": overridden_by_env,
            "env_override_key": env_key,
            "ref_count": len(ref_list),
            "refs": ref_list,
        })
    return {
        "active_profile": active,
        "profiles": list(doc.get("profiles") or ["default"]),
        "vars": out_vars,
    }


def _validate_dir_var_value(name: str, raw_val: str) -> None:
    """校验目录挂载点路径安全边界：阻断系统敏感目录与元库敏感文件。"""
    cleaned = str(raw_val or "").strip()
    if not cleaned:
        return
    low_posix = cleaned.replace("\\", "/").lower()
    no_drive = re.sub(r"^[a-z]:", "", low_posix)
    for sys_prefix in ("/etc/", "/proc/", "/sys/", "/root/", "c:/windows/", "c:/programdata/"):
        bare = sys_prefix.rstrip("/")
        if (
            low_posix.startswith(sys_prefix) or low_posix == bare
            or no_drive.startswith(sys_prefix) or no_drive == bare
        ):
            raise ValueError(f"目录变量 {name} 禁止指向系统敏感目录: {cleaned}")
    low_name = Path(cleaned).name.lower()
    if low_name in ("report.db", "ai_history.db", ".report_secret.key", ".env"):
        raise ValueError(f"目录变量 {name} 禁止指向系统内部敏感文件: {cleaned}")


def save_ds_env_vars_config(payload: dict[str, Any]) -> dict[str, Any]:
    """保存多环境、多目录与多数据库连接变量配置，并热刷新连接池与缓存。"""
    if not isinstance(payload, dict):
        raise ValueError("变量配置格式非法")
    raw_vars = payload.get("vars")
    if raw_vars is not None and not isinstance(raw_vars, list):
        raise ValueError("vars 必须为数组")
    seen_check: set[str] = set()
    for item in (raw_vars or []):
        if not isinstance(item, dict):
            continue
        vn = str(item.get("name") or "").strip()
        if not vn:
            continue
        if not _DS_VAR_NAME_RE.match(vn):
            raise ValueError(f"变量名非法（仅支持字母/数字/下划线且不能以数字开头）: {vn}")
        if vn in seen_check:
            raise ValueError(f"存在重复的变量名: {vn}")
        seen_check.add(vn)
        if str(item.get("kind") or "general").strip().lower() == "dir":
            vals = item.get("values") if isinstance(item.get("values"), dict) else {}
            for _, dv in vals.items():
                _validate_dir_var_value(vn, str(dv or ""))
            if item.get("value"):
                _validate_dir_var_value(vn, str(item.get("value") or ""))

    norm = _normalize_ds_env_vars_doc(payload)
    ts = now_iso()
    with get_meta_conn() as conn:
        conn.execute(
            "INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            (DS_ENV_VARS_SETTING_KEY, json.dumps(norm, ensure_ascii=False), ts),
        )
    invalidate_ds_env_vars_cache()
    ext_conn_pool.invalidate()
    query_cache.invalidate_prefix()
    with _FILE_PARSE_LOCK:
        _FILE_PARSE_CACHE.clear()
    return get_ds_env_vars_config(include_refs=True)


def _suggest_var_name(kind: str, prefix: str, used: set[str]) -> str:
    """按目录名或主机名自动生成易读且不冲突的变量名建议。"""
    if kind == "dir":
        leaf = Path(prefix.rstrip("/\\")).name or "ROOT"
        slug = re.sub(r"[^A-Za-z0-9]+", "_", leaf).strip("_").upper()[:24]
        base = f"DIR_{slug or 'DATA'}"
    elif kind == "db_host":
        slug = re.sub(r"[^A-Za-z0-9]+", "_", prefix).strip("_").upper()[:24]
        base = f"DB_HOST_{slug or 'MAIN'}"
    elif kind == "api_base":
        cleaned = re.sub(r"^https?://", "", prefix, flags=re.IGNORECASE)
        slug = re.sub(r"[^A-Za-z0-9]+", "_", cleaned).strip("_").upper()[:24]
        base = f"API_{slug or 'BASE'}"
    else:
        base = "VAR_CUSTOM"
    if not _DS_VAR_NAME_RE.match(base):
        base = "VAR_" + re.sub(r"[^A-Za-z0-9_]", "_", base)
    cand = base
    idx = 2
    while cand in used:
        cand = f"{base}_{idx}"
        idx += 1
    used.add(cand)
    return cand


def scan_datasource_migration_clusters() -> dict[str, Any]:
    """自动扫描全部存量数据源，聚类提取高频文件目录前缀、数据库主机与 API 基址，供一键变量化/迁移。"""
    from urllib.parse import urlparse

    existing_doc = _load_ds_env_vars_doc_cached()
    used_names = {str(v.get("name") or "") for v in (existing_doc.get("vars") or [])}

    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, name, type, config_json FROM datasources ORDER BY id DESC").fetchall()

    # 聚类桶：(kind, normalized_key) -> {prefix, kind, items}
    buckets: dict[tuple[str, str], dict[str, Any]] = {}
    ds_summary: list[dict[str, Any]] = []

    for r in rows:
        sid = int(r["id"])
        sname = str(r["name"] or "")
        stype = str(r["type"] or "")
        try:
            cfg = json.loads(r["config_json"] or "{}")
        except Exception:
            cfg = {}
        if not isinstance(cfg, dict):
            cfg = {}

        endpoint_preview = ""
        for fk in _MIGRATE_CONFIG_FIELDS:
            val = cfg.get(fk)
            if not isinstance(val, str) or not val.strip():
                continue
            sval = val.strip()
            if not endpoint_preview:
                endpoint_preview = sval
            # 已使用变量占位符或内置示例库标记则跳过聚类推荐
            if "${" in sval or sval == ":sample:" or sval.startswith("enc:v1:"):
                continue

            if fk in ("path", "file_path"):
                norm_s = sval.replace("\\", "/")
                parent_str = ""
                if "/" in norm_s:
                    # 保留用户原始路径风格作为展示与查找前缀
                    sep = "\\" if "\\" in sval and "/" not in sval else ("\\" if sval.count("\\") >= sval.count("/") else "/")
                    parts = re.split(r"[\\/]+", sval.rstrip("/\\"))
                    if len(parts) >= 2:
                        parent_str = sep.join(parts[:-1])
                if not parent_str or len(parent_str) <= 2:
                    continue
                bkey = ("dir", parent_str.replace("\\", "/").lower().rstrip("/"))
                bucket = buckets.setdefault(bkey, {"kind": "dir", "prefix": parent_str, "fields": set(), "items": []})
                bucket["fields"].add(fk)
                bucket["items"].append({"id": sid, "name": sname, "type": stype, "field": fk, "sample": sval})
            elif fk == "host":
                bkey = ("db_host", sval.lower())
                bucket = buckets.setdefault(bkey, {"kind": "db_host", "prefix": sval, "fields": set(), "items": []})
                bucket["fields"].add(fk)
                bucket["items"].append({"id": sid, "name": sname, "type": stype, "field": fk, "sample": sval})
            elif fk in ("url", "base_url", "uri"):
                try:
                    pu = urlparse(sval)
                    if pu.scheme in ("http", "https", "ws", "wss") and pu.netloc:
                        base_u = f"{pu.scheme}://{pu.netloc}"
                        bkey = ("api_base", base_u.lower())
                        bucket = buckets.setdefault(bkey, {"kind": "api_base", "prefix": base_u, "fields": set(), "items": []})
                        bucket["fields"].add(fk)
                        bucket["items"].append({"id": sid, "name": sname, "type": stype, "field": fk, "sample": sval})
                except Exception:
                    pass

        ds_summary.append({
            "id": sid,
            "name": sname,
            "type": stype,
            "endpoint": endpoint_preview,
            "uses_vars": sorted(set(_ENV_VAR_RE.findall(json.dumps(cfg, ensure_ascii=False)))),
        })

    clusters: list[dict[str, Any]] = []
    for _, b in buckets.items():
        # 按数据源 id 去重统计
        uniq_ids = {it["id"] for it in b["items"]}
        clusters.append({
            "kind": b["kind"],
            "prefix": b["prefix"],
            "fields": sorted(b["fields"]),
            "count": len(uniq_ids),
            "suggested_var": _suggest_var_name(b["kind"], b["prefix"], used_names),
            "datasources": b["items"][:20],
        })
    clusters.sort(key=lambda x: (-x["count"], x["kind"], x["prefix"]))
    return {
        "total_datasources": len(ds_summary),
        "clusters": clusters,
        "datasources": ds_summary,
    }


def _replace_field_prefix_or_substr(field: str, orig_val: str, find_text: str, replace_text: str) -> str:
    """对路径字段支持跨斜杠与 Windows 盘符大小写无关的前缀替换；对主机/URL 做精确替换。"""
    if not orig_val or not find_text:
        return orig_val
    if field in ("path", "file_path"):
        norm_orig = orig_val.replace("\\", "/")
        norm_find = find_text.replace("\\", "/").rstrip("/")
        if not norm_find:
            return orig_val
        cmp_orig = norm_orig.lower() if (len(norm_orig) >= 2 and norm_orig[1] == ":") else norm_orig
        cmp_find = norm_find.lower() if (len(norm_find) >= 2 and norm_find[1] == ":") else norm_find
        if cmp_orig == cmp_find:
            return replace_text
        if cmp_orig.startswith(cmp_find + "/"):
            rest = norm_orig[len(norm_find) + 1 :]
            rep_clean = replace_text.rstrip("/\\")
            if rep_clean.startswith("${") and rep_clean.endswith("}"):
                return f"{rep_clean}/{rest}"
            sep = "\\" if ("\\" in replace_text and "/" not in replace_text) else "/"
            return f"{rep_clean}{sep}{rest}" if rep_clean else rest
        return orig_val
    if find_text in orig_val:
        return orig_val.replace(find_text, replace_text)
    return orig_val


def apply_datasource_batch_migration(
    find_text: str,
    replace_text: str = "",
    fields: list[str] | None = None,
    datasource_ids: list[int] | None = None,
    extract_var: dict[str, Any] | None = None,
    dry_run: bool = True,
    test_after: bool = False,
) -> dict[str, Any]:
    """批量迁移/替换数据源路径前缀或主机地址，支持一键提取为命名变量、Dry-Run 预览与变更后批量测通。"""
    clean_find = str(find_text or "").strip()
    if not clean_find:
        raise ValueError("待替换的旧路径前缀或主机地址不能为空")

    eff_replace = str(replace_text or "").strip()
    var_to_create: dict[str, Any] | None = None
    if isinstance(extract_var, dict) and str(extract_var.get("name") or "").strip():
        vname = str(extract_var.get("name") or "").strip()
        if not _DS_VAR_NAME_RE.match(vname):
            raise ValueError(f"提取的变量名非法: {vname}")
        vkind = str(extract_var.get("kind") or "dir").strip().lower()
        if vkind not in _DS_VAR_KINDS:
            vkind = "general"
        vval = str(extract_var.get("value") if extract_var.get("value") is not None else clean_find).strip()
        if vkind == "dir":
            _validate_dir_var_value(vname, vval)
        var_to_create = {
            "name": vname,
            "kind": vkind,
            "description": str(extract_var.get("description") or "").strip()[:160],
            "value": vval,
        }
        eff_replace = f"${{{vname}}}"

    if not eff_replace:
        raise ValueError("替换目标值或提取的变量名不能为空")

    target_fields = [f for f in (fields or list(_MIGRATE_CONFIG_FIELDS)) if f in _MIGRATE_CONFIG_FIELDS]
    if not target_fields:
        target_fields = list(_MIGRATE_CONFIG_FIELDS)
    allow_ids = {int(x) for x in datasource_ids} if datasource_ids else None

    with get_meta_conn() as conn:
        rows = conn.execute("SELECT id, name, type, config_json FROM datasources ORDER BY id ASC").fetchall()

    plan: list[dict[str, Any]] = []
    updates: list[tuple[int, str, str, dict[str, Any]]] = []
    for r in rows:
        sid = int(r["id"])
        if allow_ids is not None and sid not in allow_ids:
            continue
        sname = str(r["name"] or "")
        stype = str(r["type"] or "")
        try:
            raw_cfg = json.loads(r["config_json"] or "{}")
        except Exception:
            raw_cfg = {}
        if not isinstance(raw_cfg, dict):
            continue
        next_cfg = dict(raw_cfg)
        field_changes: list[dict[str, str]] = []
        for fk in target_fields:
            orig_v = next_cfg.get(fk)
            if not isinstance(orig_v, str) or not orig_v.strip() or orig_v.startswith("enc:v1:"):
                continue
            new_v = _replace_field_prefix_or_substr(fk, orig_v, clean_find, eff_replace)
            if new_v != orig_v:
                next_cfg[fk] = new_v
                field_changes.append({"field": fk, "before": orig_v, "after": new_v})
        if field_changes:
            plan.append({
                "id": sid,
                "name": sname,
                "type": stype,
                "changes": field_changes,
            })
            updates.append((sid, sname, stype, next_cfg))

    if dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "affected_count": len(plan),
            "replace_text": eff_replace,
            "extract_var": var_to_create,
            "items": plan,
        }

    # 非 dry_run：若需要提取变量，先写入变量表再原子更新数据源
    if var_to_create:
        cur_doc = _load_ds_env_vars_doc_cached()
        active = cur_doc.get("active_profile") or "default"
        profiles = list(cur_doc.get("profiles") or ["default"])
        vars_list = [dict(v) for v in (cur_doc.get("vars") or [])]
        matched = next((v for v in vars_list if v.get("name") == var_to_create["name"]), None)
        if matched is not None:
            vals = dict(matched.get("values") or {})
            vals[active] = var_to_create["value"]
            if not vals.get("default"):
                vals["default"] = var_to_create["value"]
            matched["values"] = vals
            matched["kind"] = var_to_create["kind"]
            if var_to_create["description"]:
                matched["description"] = var_to_create["description"]
        else:
            vals = {p: "" for p in profiles}
            vals[active] = var_to_create["value"]
            vals["default"] = var_to_create["value"]
            vars_list.append({
                "name": var_to_create["name"],
                "kind": var_to_create["kind"],
                "description": var_to_create["description"],
                "values": vals,
            })
        save_ds_env_vars_config({
            "active_profile": active,
            "profiles": profiles,
            "vars": vars_list,
        })

    ts = now_iso()
    if updates:
        with get_meta_conn() as conn:
            for sid, _, _, next_cfg in updates:
                conn.execute(
                    "UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(next_cfg, ensure_ascii=False), ts, sid),
                )
        ext_conn_pool.invalidate()
        query_cache.invalidate_prefix()
        with _FILE_PARSE_LOCK:
            _FILE_PARSE_CACHE.clear()

    test_results: list[dict[str, Any]] = []
    if test_after and updates:
        for sid, sname, stype, next_cfg in updates:
            try:
                res = test_datasource_connection(stype, next_cfg)
                test_results.append({
                    "id": sid,
                    "name": sname,
                    "ok": bool(res.get("ok")),
                    "message": str(res.get("message") or ""),
                })
            except Exception as exc:
                test_results.append({
                    "id": sid,
                    "name": sname,
                    "ok": False,
                    "message": str(exc),
                })

    return {
        "ok": True,
        "dry_run": False,
        "affected_count": len(plan),
        "replace_text": eff_replace,
        "extract_var": var_to_create,
        "items": plan,
        "test_results": test_results,
    }
