"""数据源连接管理（全面支持国内外主流关系型/信创/NoSQL/向量数据库）、派生计算列、TTL 缓存、字典与 Web 填报写回。"""

from __future__ import annotations

import ast
import csv
import importlib
import importlib.util
import io
import json
import operator
import re
import shlex
import sqlite3
import time
from collections import deque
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
    r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX)\b",
    re.IGNORECASE,
)

HASH_PARAM_RE = re.compile(r"#\{([a-zA-Z_][a-zA-Z0-9_]*)\}")
COLON_PARAM_RE = re.compile(r"(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)")
IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")

# 最近查询耗时日志（最多保留 50 条供系统诊断慢查询 Top 5）
_QUERY_LOG: deque[dict[str, Any]] = deque(maxlen=50)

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


def _resolve_sqlite_path(raw_path: str) -> Path:
    cleaned = (raw_path or "").strip()
    if not cleaned or cleaned == ":sample:":
        return get_sample_db_path()
    return Path(cleaned)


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


def normalize_sql_and_params(
    sql: str,
    param_defs: list[dict[str, Any]],
    runtime_params: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any]]:
    normalized = HASH_PARAM_RE.sub(r":\1", sql.strip().rstrip(";"))
    today = date.today()
    # 内置动态时间上下文变量
    defaults: dict[str, Any] = {
        "_today": today.strftime("%Y-%m-%d"),
        "_month_start": today.strftime("%Y-%m-01"),
        "_year": str(today.year),
        "_now": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    for p in param_defs or []:
        pname = p.get("name")
        if pname:
            defaults[pname] = p.get("default", "")

    bound: dict[str, Any] = dict(defaults)
    multi_lists: dict[str, list[str]] = {}
    if runtime_params:
        for k, v in runtime_params.items():
            if v is None:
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


def _apply_computed_columns(
    fields: list[str],
    rows: list[dict[str, Any]],
    computed_cols: list[dict[str, Any]],
) -> tuple[list[str], list[dict[str, Any]]]:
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
    if not valid:
        return fields, rows
    for row in rows:
        for cname, cexpr in valid:
            try:
                row[cname] = _eval_computed_expr(cexpr, row)
            except Exception:
                row[cname] = 0.0
    return out_fields, rows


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
    protocol = _resolve_protocol(ds_type, config)
    meta = DATASOURCE_META_MAP.get(ds_type, {})
    default_port = (meta.get("default_ports") or {}).get(protocol) or meta.get("default_port") or 3306
    mod_name, mod = _import_protocol_driver(ds_type, protocol)

    if protocol == "duckdb":
        conn = mod.connect(database=config.get("path") or ":memory:", read_only=bool(config.get("path")))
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
    with httpx.Client(timeout=12.0) as client:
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
    with httpx.Client(timeout=12.0) as client:
        resp = client.post(f"{base}{endpoint}", headers=headers, json=req_body)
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
    if ds_type == "sqlite":
        db_path = _resolve_sqlite_path(config.get("path", ""))
        if not db_path.exists():
            return {"ok": False, "message": f"SQLite 文件不存在: {db_path}"}
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
        try:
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
        method = (config.get("method") or "GET").upper()
        headers = config.get("headers") if isinstance(config.get("headers"), dict) else {}
        with httpx.Client(timeout=8.0) as client:
            resp = client.request(method, url, headers=headers)
            resp.raise_for_status()
            return {"ok": True, "message": f"HTTP {resp.status_code} 连接正常"}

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
            txt, enc = read_efile_text(path_str)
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
        header_row = int(config.get("headerRow") or 1)
        parsed = parse_excel_file(path_str, header_row=header_row)
        tables = parsed["tables"]
        total_rows = sum(len(t["rows"]) for t in tables)
        return {
            "ok": True,
            "message": f"Excel ({parsed['format']}) 解析成功，共 {len(tables)} 个工作表、{total_rows} 行",
            "tables": [t["name"] for t in tables],
        }

    return {"ok": False, "message": f"不支持的数据源类型: {ds_type}"}


def inspect_datasource_schema(ds_id: int) -> dict[str, Any]:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM datasources WHERE id = ?", (ds_id,)).fetchone()
    if not row:
        raise ValueError(f"数据源 #{ds_id} 不存在")

    ds_type = (row["type"] or "").lower()
    config = json.loads(row["config_json"] or "{}")

    if ds_type == "sqlite":
        db_path = _resolve_sqlite_path(config.get("path", ""))
        if not db_path.exists():
            return {"tables": []}
        sconn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
        try:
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
            txt = read_efile_text(path_str)[0] if path_str else str(config.get("eText") or "")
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
            parsed = parse_excel_file(path_str, header_row=int(config.get("headerRow") or 1))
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
    source_cfg = json.loads((datasource_row or {}).get("config_json") or "{}")
    query_text = dataset_row.get("query_text") or ""
    cache_ttl = int(ds_cfg.get("cacheTtl") or 0)
    ds_code = dataset_row.get("code") or "preview"
    computed_cols = ds_cfg.get("computedColumns") or []

    cache_key = ""
    if use_cache and cache_ttl > 0:
        cache_key = query_cache.make_key(
            f"ds:{ds_code}",
            {"q": query_text, "p": runtime_params or {}, "lim": limit, "sc": source_cfg.get("path", source_cfg.get("host", "")), "cc": computed_cols},
        )
        hit, cached = query_cache.get(cache_key)
        if hit:
            elapsed = (time.perf_counter() - t0) * 1000.0
            query_cache.record_elapsed(elapsed)
            return {**cached, "cached": True, "elapsed_ms": round(elapsed, 2)}

    # 当数据集指向 NoSQL / 向量 / 文件型多表数据源时，自动路由到对应引擎
    effective_kind = ds_type
    if ds_type == "sql" and src_type in ("mongodb", "redis", "milvus"):
        effective_kind = src_type
    elif ds_type == "sql" and src_type in ("efile", "excel"):
        # 若 query_text 为 SELECT/WITH 语句，则对 E 文件 / Excel 多表执行内存 SQL 联查；否则按表名直读
        effective_kind = src_type

    if effective_kind == "mongodb":
        fields, rows = _execute_mongodb_query(source_cfg, query_text, param_defs, runtime_params, limit)
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "redis":
        fields, rows = _execute_redis_query(source_cfg, query_text, param_defs, runtime_params, limit)
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "milvus":
        fields, rows = _execute_milvus_query(source_cfg, query_text, param_defs, runtime_params, limit)
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "efile":
        qtxt = query_text.strip()
        path_str = (source_cfg.get("path") or "").strip()
        if path_str:
            raw_e = read_efile_text(path_str)[0]
        elif source_cfg.get("eText"):
            raw_e = str(source_cfg.get("eText") or "")
        else:
            raw_e = qtxt
        parsed = parse_efile_text(raw_e)
        tables = parsed["tables"]
        if not tables:
            fields, rows = [], []
        elif qtxt.upper().startswith(("SELECT", "WITH")):
            validate_readonly_sql(qtxt)
            sql, bound_params = normalize_sql_and_params(qtxt, param_defs, runtime_params)
            fields, rows = query_efile_with_sql(parsed, sql, bound_params, limit=limit)
        else:
            want = (qtxt if (qtxt and not qtxt.startswith(("<!", "<", "//", "@", "#"))) else (source_cfg.get("table") or "")).strip()
            chosen = next((t for t in tables if t["name"] == want or t["sql_name"] == want), tables[0]) if want else tables[0]
            fields = list(chosen.get("fields") or [])
            rows = list(chosen.get("rows") or [])[:limit]
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "excel":
        path_str = (source_cfg.get("path") or "").strip()
        if not path_str:
            raise ValueError("Excel 数据源缺少文件路径")
        parsed = parse_excel_file(path_str, header_row=int(source_cfg.get("headerRow") or 1))
        tables = parsed["tables"]
        qtxt = query_text.strip()
        if not tables:
            fields, rows = [], []
        elif qtxt.upper().startswith(("SELECT", "WITH")):
            validate_readonly_sql(qtxt)
            sql, bound_params = normalize_sql_and_params(qtxt, param_defs, runtime_params)
            fields, rows = query_excel_with_sql(parsed, sql, bound_params, limit=limit)
        else:
            want = (qtxt or source_cfg.get("sheet") or "").strip()
            chosen = next((t for t in tables if t["name"] == want or t["sql_name"] == want), tables[0]) if want else tables[0]
            fields = list(chosen.get("fields") or [])
            rows = list(chosen.get("rows") or [])[:limit]
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "sql":
        validate_readonly_sql(query_text)
        sql, bound_params = normalize_sql_and_params(query_text, param_defs, runtime_params)
        if src_type == "clickhouse":
            # ClickHouse HTTP 直接将参数做安全字面量转义替换
            def _ch_lit(m: re.Match[str]) -> str:
                v = bound_params.get(m.group(1), "")
                if isinstance(v, (int, float)):
                    return str(v)
                return "'" + str(v).replace("\\", "\\\\").replace("'", "\\'") + "'"
            ch_sql = COLON_PARAM_RE.sub(_ch_lit, sql)
            fields, rows = _clickhouse_http_query(source_cfg, ch_sql, limit=limit)
        elif src_type in EXTERNAL_SQL_TYPES:
            econn, protocol, driver_name = _open_external_sql(src_type, source_cfg)
            try:
                cur = econn.cursor()
                if protocol == "oracle":
                    # Oracle 原生支持 :param 命名绑定
                    needed = {k: bound_params.get(k, "") for k in set(COLON_PARAM_RE.findall(sql))}
                    cur.execute(sql, needed)
                else:
                    pos_vals: list[Any] = []
                    placeholder = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
                    def _sub_pos(m: re.Match[str]) -> str:
                        pos_vals.append(bound_params.get(m.group(1), ""))
                        return placeholder
                    pos_sql = COLON_PARAM_RE.sub(_sub_pos, sql)
                    cur.execute(pos_sql, tuple(pos_vals))
                fields = [d[0] for d in (cur.description or [])]
                raw_rows = cur.fetchmany(limit)
                rows = [{f: _to_json_safe(v) for f, v in zip(fields, r)} for r in raw_rows]
            finally:
                econn.close()
        else:
            db_path = _resolve_sqlite_path(source_cfg.get("path", ""))
            if not db_path.exists():
                raise FileNotFoundError(f"SQLite 数据库文件不存在: {db_path}")
            sconn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=10.0)
            sconn.row_factory = sqlite3.Row
            try:
                cur = sconn.execute(sql, bound_params)
                fields = [d[0] for d in (cur.description or [])]
                raw_rows = cur.fetchmany(limit)
                rows = [dict(r) for r in raw_rows]
            finally:
                sconn.close()
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "api":
        url = (ds_cfg.get("url") or source_cfg.get("url") or query_text).strip()
        if not url:
            raise ValueError("API 数据集缺少请求 URL")
        method = (ds_cfg.get("method") or source_cfg.get("method") or "GET").upper()
        headers = ds_cfg.get("headers") or source_cfg.get("headers") or {}
        data_path = ds_cfg.get("dataPath") or source_cfg.get("dataPath") or ""
        req_params = dict(runtime_params or {})
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(url, headers=headers, json=req_params) if method == "POST" else client.get(url, headers=headers, params=req_params)
            resp.raise_for_status()
            payload = resp.json()
        fields, rows = _normalize_records(_extract_json_path(payload, data_path))
        fields, rows = _apply_computed_columns(fields, rows[:limit], computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "json":
        raw = query_text.strip()
        parsed = json.loads(raw) if raw else source_cfg.get("data", [])
        if isinstance(parsed, str):
            parsed = json.loads(parsed)
        fields, rows = _normalize_records(parsed)
        fields, rows = _apply_computed_columns(fields, rows[:limit], computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    elif effective_kind == "csv":
        text = query_text if query_text.strip() else source_cfg.get("csvText", "")
        reader = csv.DictReader(io.StringIO(text))
        rows = []
        for idx, row in enumerate(reader):
            if idx >= limit:
                break
            converted: dict[str, Any] = {}
            for k, v in row.items():
                if v is None:
                    converted[k] = ""
                else:
                    try:
                        converted[k] = float(v) if "." in v else int(v)
                    except ValueError:
                        converted[k] = v
            rows.append(converted)
        fields = list(reader.fieldnames or [])
        fields, rows = _apply_computed_columns(fields, rows, computed_cols)
        result = {"fields": fields, "rows": rows, "total": len(rows)}
    else:
        raise ValueError(f"暂不支持的数据集类型: {ds_type}")

    elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
    query_cache.record_elapsed(elapsed)
    _QUERY_LOG.append({"code": ds_code, "rows": result["total"], "elapsed_ms": elapsed, "at": now_iso()})
    if cache_key and cache_ttl > 0:
        query_cache.set(cache_key, result, ttl_sec=cache_ttl)
    return {**result, "cached": False, "elapsed_ms": elapsed}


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
                with httpx.Client(timeout=8.0) as client:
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


def apply_writeback_updates(
    table: str,
    pk_field: str,
    changes: list[dict[str, Any]],
    inserts: list[dict[str, Any]] | None = None,
    deletes: list[Any] | None = None,
) -> dict[str, Any]:
    """受控 Web 填报写回：支持原子批量更新(UPDATE)、新增行(INSERT)与删除行(DELETE)并失效缓存。"""
    if not IDENT_RE.match(table) or not IDENT_RE.match(pk_field):
        raise ValueError("非法的写回表名或主键字段")
    inserts = inserts or []
    deletes = deletes or []
    if not changes and not inserts and not deletes:
        return {"updated": 0, "inserted": 0, "deleted": 0}

    sample_path = get_sample_db_path()
    conn = sqlite3.connect(str(sample_path), timeout=15.0)
    try:
        valid_cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{table}")').fetchall()}
        if not valid_cols or pk_field not in valid_cols:
            raise ValueError(f"目标表 '{table}' 或主键 '{pk_field}' 不存在")

        updated = 0
        for item in changes:
            field = str(item.get("field") or "")
            pk_val = item.get("pkValue")
            new_val = item.get("value")
            if field not in valid_cols or field == pk_field or pk_val is None:
                continue
            cur = conn.execute(f'UPDATE "{table}" SET "{field}" = ? WHERE "{pk_field}" = ?', (new_val, pk_val))
            updated += cur.rowcount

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
            inserted += cur.rowcount

        deleted = 0
        for pk_val in deletes:
            if pk_val is None:
                continue
            cur = conn.execute(f'DELETE FROM "{table}" WHERE "{pk_field}" = ?', (pk_val,))
            deleted += cur.rowcount

        conn.commit()
    finally:
        conn.close()

    query_cache.invalidate_prefix()
    try:
        from backend.services.realtime_service import realtime_hub

        realtime_hub.publish_by_table(table, reason="writeback")
    except Exception:
        pass
    return {"updated": updated, "inserted": inserted, "deleted": deleted}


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
    sconn = sqlite3.connect(str(sample_path), timeout=15.0)
    try:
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
