"""独立部署网站全栈后端生成器（供快速建站打包 ZIP 内嵌使用）。

负责生成零第三方依赖即可运行的独立站点后端服务 `start_site.py` 及 `start_site.sh`：
- 原生支持读取 `config/datasources.json`、`config/datasets.json`、`config/api_config.json`
- 内置实时数据库与 REST API 查询接口：
  - `GET  /api/health`                   健康检查（返回已加载数据源与数据集统计）
  - `GET  /api/datasources`              查看已加载数据源清单（密码自动脱敏）
  - `GET  /api/datasets`                 查看全部数据集定义与字段列表
  - `GET/POST /api/datasets/{code}/query` 实时执行 SQLite / MySQL / PG / REST API / JSON 查询（支持 `:param` 参数与防注入校验）
  - `GET  /api/dashboards/{id}`          获取大屏配置
  - `POST /api/dashboards/{id}/data`     实时并发查询大屏全部绑定数据集（若外部库暂不可达则无缝降级快照）
  - `POST /api/reports/{id}/export`      返回表单 HTML（支持 `--api-proxy` 透传）
  - `POST /api/documents/{id}/export`    返回文档 HTML（支持 `--api-proxy` 透传）
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from backend.config import get_host as _get_default_host, get_port as _get_default_port


def extract_dataset_codes_recursive(obj: Any) -> set[str]:
    """递归提取大屏/表单/文档配置 JSON 中引用的全部 datasetCode 编码。"""
    codes: set[str] = set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("datasetCode", "dataset_code", "dsCode") and isinstance(v, str) and v.strip():
                codes.add(v.strip())
            elif k == "expr" and isinstance(v, str):
                for m in re.finditer(r"#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.", v):
                    codes.add(m.group(1))
            else:
                codes |= extract_dataset_codes_recursive(v)
    elif isinstance(obj, list):
        for item in obj:
            codes |= extract_dataset_codes_recursive(item)
    elif isinstance(obj, str):
        for m in re.finditer(r"(?:\$\{|#\{)\s*([a-zA-Z_][a-zA-Z0-9_]*)\.", obj):
            codes.add(m.group(1))
    return codes


def render_standalone_start_py(site_code: str, site_name: str) -> str:
    """生成完整独立运行的 Python 全栈 Web + 数据库/API 查询服务器源码（零第三方依赖标准库可跑）。"""
    doc_code = re.sub(r'[\r\n"\\]+', " ", str(site_code or "")).strip()[:80]
    doc_name = re.sub(r'[\r\n"\\]+', " ", str(site_name or "")).strip()[:120]
    site_code_lit = json.dumps(str(site_code or ""), ensure_ascii=False)
    site_name_lit = json.dumps(str(site_name or ""), ensure_ascii=False)
    default_host = _get_default_host()
    default_port = _get_default_port("standalone")
    web_port = _get_default_port("web")
    default_host_lit = json.dumps(default_host, ensure_ascii=False)
    return f'''#!/usr/bin/env python3
"""{doc_name} ({doc_code}) — 独立全栈运行服务（静态前端 + 数据源配置 + 实时数据库/REST API 接口）。

特性：
1. 零第三方依赖开箱即跑（标准库支持 SQLite 实时 SQL 查询、REST HTTP API 取数、JSON 数据源与静态快照兜底）；
2. 若目标服务器已安装 pymysql / psycopg2 / sqlalchemy，自动原生直连 MySQL / PostgreSQL / Oracle / MSSQL；
3. 支持 `--api-proxy http://主平台:{web_port}` 将未命中本地的接口透传至主平台。
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import http.server
import ipaddress
import json
import mimetypes
import os
import posixpath
import re
import socket
import socketserver
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("application/geo+json", ".geojson")
mimetypes.add_type("image/svg+xml", ".svg")

BASE_DIR = Path(__file__).resolve().parent
SITE_CODE = {site_code_lit}
SITE_NAME = {site_name_lit}
DEFAULT_HOST = {default_host_lit}
DEFAULT_PORT = {default_port}

_DANGEROUS_SQL_RE = re.compile(
    r"\\b(DROP|DELETE|TRUNCATE|ALTER|INSERT|UPDATE|ATTACH|DETACH|PRAGMA|VACUUM|GRANT|REVOKE|CREATE|CALL|EXEC|EXECUTE|MERGE|COPY|EXPORT|INSTALL|LOAD_FILE|LOAD_EXTENSION|PG_READ_FILE)\\b|\\bINTO\\s+(OUTFILE|DUMPFILE)\\b|\\bREPLACE\\s+INTO\\b",
    re.IGNORECASE,
)


def _strip_sql_comments(sql: str) -> str:
    """剥离 SQL 块注释与行注释，防止注释拆分关键字绕过只读/写回校验。"""
    s = re.sub(r"/\\*.*?\\*/", " ", sql or "", flags=re.S)
    s = re.sub(r"--[^\\r\\n]*", " ", s)
    return s.strip()


def _load_json(rel_path: str, default: Any) -> Any:
    fp = BASE_DIR / rel_path
    if not fp.is_file():
        return default
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return default


def _mask_cfg(obj: Any) -> Any:
    if isinstance(obj, dict):
        out = {{}}
        for k, v in obj.items():
            kl = str(k).lower()
            if any(w in kl for w in ("password", "passwd", "secret", "token", "api_key", "apikey", "authorization", "cookie", "auth", "private_key", "access_key", "credential")) and isinstance(v, str) and v:
                out[k] = "******"
            elif isinstance(v, str) and "://" in v and "@" in v:
                out[k] = re.sub(r"(://[^:/@]+:)[^@]+(@)", r"\\1******\\2", v)
            else:
                out[k] = _mask_cfg(v)
        return out
    if isinstance(obj, list):
        return [_mask_cfg(x) for x in obj]
    return obj


class StandaloneDataEngine:
    """独立站内置实时数据库 & REST API 查询引擎（带快照兜底）。"""

    def __init__(self) -> None:
        self.datasources: list[dict[str, Any]] = _load_json("config/datasources.json", [])
        self.datasets: list[dict[str, Any]] = _load_json("config/datasets.json", [])
        self.api_config: dict[str, Any] = _load_json("config/api_config.json", {{}})
        self.env_vars: dict[str, Any] = _load_json("config/env_vars.json", {{}})
        self.bundle: dict[str, Any] = _load_json("data/site_bundle.json", {{}})
        self.ds_by_id: dict[int, dict[str, Any]] = {{int(s["id"]): s for s in self.datasources if s.get("id") is not None}}
        self.dset_by_code: dict[str, dict[str, Any]] = {{str(d["code"]): d for d in self.datasets if d.get("code")}}
        self.dash_by_id: dict[str, dict[str, Any]] = {{}}
        self.snapshot_ds_by_code: dict[str, dict[str, Any]] = {{}}
        for _, pg in (self.bundle.get("pages") or {{}}).items():
            if not isinstance(pg, dict):
                continue
            if pg.get("type") == "dashboard" and pg.get("id") is not None:
                self.dash_by_id[str(pg["id"])] = pg
                for code, ds_obj in (pg.get("datasets") or {{}}).items():
                    if isinstance(ds_obj, dict):
                        self.snapshot_ds_by_code[str(code)] = ds_obj

    def _resolve_params(self, dset: dict[str, Any], runtime_params: dict[str, Any]) -> dict[str, Any]:
        params: dict[str, Any] = {{}}
        for pdef in (dset.get("params") or []):
            if isinstance(pdef, dict) and pdef.get("name"):
                params[str(pdef["name"])] = pdef.get("default", "")
        for k, v in (runtime_params or {{}}).items():
            params[str(k)] = "" if v is None else v
        return params

    def _check_readonly_sql(self, sql: str) -> str:
        clean = (sql or "").strip().rstrip(";")
        if not clean:
            raise ValueError("SQL 语句为空")
        stripped = _strip_sql_comments(clean).rstrip(";")
        if not stripped:
            raise ValueError("SQL 语句为空")
        if ";" in stripped or not re.match(r"^(SELECT|WITH)\\b", stripped, re.IGNORECASE):
            raise ValueError("独立站点仅允许单条只读 SELECT / WITH 查询")
        if _DANGEROUS_SQL_RE.search(stripped):
            raise ValueError("独立站点仅允许只读 SELECT / WITH 查询")
        return clean

    def _query_sqlite(self, src_cfg: dict[str, Any], sql: str, params: dict[str, Any], limit: int) -> tuple[list[str], list[dict[str, Any]]]:
        raw_p = str(src_cfg.get("path") or "").strip()
        db_path = (BASE_DIR / raw_p).resolve() if not Path(raw_p).is_absolute() else Path(raw_p).resolve()
        if not db_path.is_file():
            # 兜底尝试 db/<basename>
            cand = (BASE_DIR / "db" / Path(raw_p).name).resolve()
            if cand.is_file():
                db_path = cand
            else:
                raise FileNotFoundError(f"SQLite 数据库文件不存在: {{raw_p}}")
        safe_sql = self._check_readonly_sql(sql)
        # 补齐 SQL 中所有 :param 占位符默认空串，防止绑定缺参报错
        bind = dict(params)
        for pname in set(re.findall(r":([a-zA-Z_][a-zA-Z0-9_]*)", safe_sql)):
            bind.setdefault(pname, "")
        conn = sqlite3.connect(f"{{db_path.as_uri()}}?mode=ro", uri=True, timeout=10.0)
        conn.row_factory = sqlite3.Row
        try:
            cur = conn.execute(safe_sql, bind)
            raw_rows = cur.fetchmany(max(1, min(limit, 5000)))
            fields = [d[0] for d in (cur.description or [])]
            rows = [{{k: r[k] for k in fields}} for r in raw_rows]
            return fields, rows
        finally:
            conn.close()

    def _query_sqlalchemy(self, s_type: str, src_cfg: dict[str, Any], sql: str, params: dict[str, Any], limit: int) -> tuple[list[str], list[dict[str, Any]]]:
        import sqlalchemy as sa

        url = str(src_cfg.get("url") or "").strip()
        if not url:
            host = src_cfg.get("host", "127.0.0.1")
            port = src_cfg.get("port")
            user = urllib.parse.quote_plus(str(src_cfg.get("user") or src_cfg.get("username") or ""))
            pwd = urllib.parse.quote_plus(str(src_cfg.get("password") or ""))
            dbn = src_cfg.get("database") or src_cfg.get("dbname") or ""
            driver = {{"mysql": "mysql+pymysql", "postgresql": "postgresql+psycopg2", "postgres": "postgresql+psycopg2"}}.get(s_type, s_type)
            auth = f"{{user}}:{{pwd}}@" if user else ""
            p_part = f":{{port}}" if port else ""
            url = f"{{driver}}://{{auth}}{{host}}{{p_part}}/{{dbn}}"
        safe_sql = self._check_readonly_sql(sql)
        bind = dict(params)
        for pname in set(re.findall(r":([a-zA-Z_][a-zA-Z0-9_]*)", safe_sql)):
            bind.setdefault(pname, "")
        eng = sa.create_engine(url, pool_pre_ping=True)
        try:
            with eng.connect() as conn:
                res = conn.execute(sa.text(safe_sql), bind)
                fields = list(res.keys())
                rows = [dict(zip(fields, r)) for r in res.fetchmany(max(1, min(limit, 5000)))]
                return fields, rows
        finally:
            eng.dispose()

    def _query_rest_api(self, src_cfg: dict[str, Any], dset: dict[str, Any], params: dict[str, Any], limit: int) -> tuple[list[str], list[dict[str, Any]]]:
        base_url = str(src_cfg.get("base_url") or src_cfg.get("url") or "").rstrip("/")
        path = str(dset.get("query_text") or "").strip()
        full_url = path if path.startswith(("http://", "https://")) else (f"{{base_url}}/{{path.lstrip('/')}}" if path else base_url)
        for k, v in params.items():
            full_url = full_url.replace(f"{{{{{{k}}}}}}", urllib.parse.quote(str(v), safe="")).replace(f":{{k}}", urllib.parse.quote(str(v), safe=""))
        parsed_u = urllib.parse.urlparse(full_url)
        if parsed_u.scheme not in ("http", "https"):
            raise ValueError("REST API 仅允许 http/https 协议")
        host_l = (parsed_u.hostname or "").strip().lower()
        if not host_l or host_l in ("169.254.169.254", "metadata.google.internal", "100.100.100.200"):
            raise ValueError(f"安全拦截：禁止访问云元数据地址 ({{host_l}})")
        if os.environ.get("SITE_ALLOW_PRIVATE_API", "").strip() != "1":
            if host_l in ("localhost", "0.0.0.0") or host_l.endswith((".local", ".internal")):
                raise ValueError(f"安全拦截：禁止访问本机/内网地址 ({{host_l}})")
            try:
                infos = socket.getaddrinfo(host_l, parsed_u.port or (443 if parsed_u.scheme == "https" else 80), type=socket.SOCK_STREAM)
                if not infos:
                    raise ValueError(f"安全拦截：域名无法解析 ({{host_l}})")
                for info in infos:
                    ip_obj = ipaddress.ip_address(info[4][0])
                    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped:
                        ip_obj = ip_obj.ipv4_mapped
                    if not ip_obj.is_global or ip_obj.is_loopback:
                        raise ValueError(f"安全拦截：禁止访问非公网/内网/元数据地址 ({{ip_obj}})")
            except ValueError:
                raise
            except OSError as exc:
                raise ValueError(f"安全拦截：域名解析失败 ({{host_l}}): {{exc}}") from exc
        headers = dict(src_cfg.get("headers") or {{}}) if isinstance(src_cfg.get("headers"), dict) else {{}}
        token = str(src_cfg.get("token") or src_cfg.get("api_key") or "").strip()
        if token and "Authorization" not in headers:
            headers["Authorization"] = f"Bearer {{token}}"
        class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                raise ValueError(f"安全拦截：REST API 禁止自动跟随 HTTP 重定向 ({{code}})")

        req = urllib.request.Request(full_url, headers=headers, method=str(src_cfg.get("method") or "GET").upper())
        opener = urllib.request.build_opener(_NoRedirectHandler())
        with opener.open(req, timeout=15) as resp:
            raw_bytes = resp.read(10 * 1024 * 1024 + 1)
            if len(raw_bytes) > 10 * 1024 * 1024:
                raise ValueError("REST API 响应体超过 10MB 安全上限")
            payload = json.loads(raw_bytes.decode("utf-8"))
        data_path = str((dset.get("config") or {{}}).get("dataPath") or src_cfg.get("dataPath") or "").strip()
        cur = payload
        if data_path:
            for seg in data_path.split("."):
                cur = cur.get(seg, []) if isinstance(cur, dict) else []
        elif isinstance(cur, dict):
            cur = cur.get("rows") or cur.get("data") or cur.get("items") or [cur]
        rows = [r for r in (cur if isinstance(cur, list) else []) if isinstance(r, dict)][:limit]
        fields = list(rows[0].keys()) if rows else list(dset.get("fields") or [])
        return fields, rows

    def _resolve_env_cfg(self, obj: Any) -> Any:
        """按 config/env_vars.json（当前激活环境）与白名单环境变量 REPORT_DS_* 动态解析数据源配置中的占位符。"""
        active = str((self.env_vars or {{}}).get("active_profile") or "default")
        var_map: dict[str, str] = {{}}
        for item in ((self.env_vars or {{}}).get("vars") or []):
            if not isinstance(item, dict) or not item.get("name"):
                continue
            vn = str(item["name"])
            vals = item.get("values") or {{}}
            v = str(vals.get(active) or vals.get("default") or item.get("effective_value") or "").strip()
            var_map[vn] = v

        def _sub(x: Any) -> Any:
            if isinstance(x, str):
                if "${{" not in x:
                    return x
                def _rep(m: re.Match) -> str:
                    k = m.group(1)
                    if k.startswith(("REPORT_DS_", "DS_ENV_")) and k in os.environ:
                        rv = os.environ.get(k, "")
                    elif k in var_map:
                        rv = os.environ.get(f"REPORT_DS_{{k}}", "") or var_map.get(k, "")
                    else:
                        return ""
                    if rv and m.end() < len(x) and x[m.end()] in ("/", "\\\\"):
                        rv = rv.rstrip("/\\\\") or rv
                    return rv
                return re.sub(r"\\$\\{{([A-Za-z_][A-Za-z0-9_]*)\\}}", _rep, x)
            if isinstance(x, dict):
                return {{kk: _sub(vv) for kk, vv in x.items()}}
            if isinstance(x, list):
                return [_sub(vv) for vv in x]
            return x

        return _sub(obj)

    def execute_dataset(self, code: str, runtime_params: dict[str, Any] | None = None, limit: int = 1000) -> dict[str, Any]:
        dset = self.dset_by_code.get(code)
        if not dset:
            snap = self.snapshot_ds_by_code.get(code)
            if snap:
                return {{**snap, "source": "snapshot_only"}}
            raise KeyError(f"数据集不存在: {{code}}")
        params = self._resolve_params(dset, runtime_params or {{}})
        src = self.ds_by_id.get(int(dset["datasource_id"])) if dset.get("datasource_id") is not None else None
        s_type = str((src or {{}}).get("type") or dset.get("type") or "sqlite").lower()
        src_cfg = self._resolve_env_cfg((src or {{}}).get("config") or {{}})
        try:
            if s_type == "json":
                raw_data = src_cfg.get("data") or []
                rows = [r for r in raw_data if isinstance(r, dict)][:limit]
                fields = list(rows[0].keys()) if rows else list(dset.get("fields") or [])
            elif s_type == "sqlite":
                fields, rows = self._query_sqlite(src_cfg, str(dset.get("query_text") or ""), params, limit)
            elif s_type in ("rest", "http", "api"):
                fields, rows = self._query_rest_api(src_cfg, dset, params, limit)
            elif s_type in ("mysql", "postgresql", "postgres", "oracle", "mssql", "clickhouse"):
                fields, rows = self._query_sqlalchemy(s_type, src_cfg, str(dset.get("query_text") or ""), params, limit)
            else:
                raise RuntimeError(f"暂不支持直连的数据源类型: {{s_type}}")
            return {{
                "code": code,
                "name": dset.get("name", code),
                "fields": fields,
                "field_meta": dset.get("field_meta") or {{}},
                "rows": rows,
                "row_count": len(rows),
                "source": f"live:{{s_type}}",
            }}
        except Exception as exc:
            snap = self.snapshot_ds_by_code.get(code)
            if snap:
                return {{**snap, "source": "snapshot_fallback", "fallback_reason": str(exc)}}
            raise

    def query_dashboard_data(self, dash_id: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        dash = self.dash_by_id.get(str(dash_id))
        if not dash:
            raise KeyError(f"大屏不存在: {{dash_id}}")
        ds_codes = set((dash.get("datasets") or {{}}).keys())
        cfg = dash.get("config") or {{}}
        for w in list(cfg.get("widgets") or []) + [ww for pg in (cfg.get("pages") or []) for ww in (pg.get("widgets") or [])]:
            dc = (w or {{}}).get("dataConfig") or {{}}
            if dc.get("datasetCode"):
                ds_codes.add(str(dc["datasetCode"]))
        result: dict[str, Any] = {{}}
        codes_sorted = sorted(ds_codes)
        if len(codes_sorted) <= 1:
            for code in codes_sorted:
                try:
                    result[code] = self.execute_dataset(code, runtime_params=params or {{}})
                except Exception as exc:
                    result[code] = {{"fields": [], "rows": [], "error": str(exc)}}
        else:
            with ThreadPoolExecutor(max_workers=min(8, len(codes_sorted))) as pool:
                fut_map = {{
                    pool.submit(self.execute_dataset, code, params or {{}}): code
                    for code in codes_sorted
                }}
                for fut in as_completed(fut_map):
                    code = fut_map[fut]
                    try:
                        result[code] = fut.result()
                    except Exception as exc:
                        result[code] = {{"fields": [], "rows": [], "error": str(exc)}}
        return {{"dashboard_id": dash.get("id"), "datasets": result}}

    def execute_writeback(self, datasource_id: int, sql_text: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        """受控写回接口（仅当以 --allow-write 启动时开放）：仅允许单条 UPDATE ... WHERE ... 语句。"""
        clean_sql = (sql_text or "").strip().rstrip(";")
        stripped_sql = _strip_sql_comments(clean_sql).rstrip(";")
        if not re.match(r"^UPDATE\\s+[a-zA-Z_][a-zA-Z0-9_]*\\s+SET\\s+.+\\s+WHERE\\s+.+$", stripped_sql, re.I | re.S):
            raise ValueError("安全拦截：独立站写回仅允许带 WHERE 条件的单表 UPDATE 语句")
        if ";" in stripped_sql or re.search(r"\\b(DROP|ALTER|ATTACH|DETACH|DELETE|INSERT|PRAGMA|UNION|VACUUM|LOAD_EXTENSION)\\b", stripped_sql, re.I):
            raise ValueError("安全拦截：包含禁止执行的危险 SQL 关键字")
        src = self.ds_by_id.get(int(datasource_id))
        if not src:
            raise KeyError(f"数据源不存在: {{datasource_id}}")
        if str(src.get("type") or "").lower() != "sqlite":
            raise ValueError("受控写回当前仅支持内嵌 SQLite 数据源")
        src_cfg = src.get("config") or {{}}
        db_fp = Path(str(src_cfg.get("path") or ""))
        if not db_fp.is_absolute():
            db_fp = (BASE_DIR / db_fp).resolve()
        if not db_fp.is_file():
            raise FileNotFoundError(f"SQLite 数据库文件不存在: {{db_fp}}")
        conn = sqlite3.connect(str(db_fp), timeout=10)
        try:
            cur = conn.execute(clean_sql, params or {{}})
            conn.commit()
            return {{"ok": True, "affected_rows": cur.rowcount}}
        finally:
            conn.close()


_FORBIDDEN_PREFIXES = (
    "/config", "/db", "/start_site", "/dockerfile", "/docker-compose",
    "/site_config.json", "/deploy_readme.md", "/nginx.conf.example",
    "/启动网站.bat", "/启动网站.command",
)


def _is_forbidden_static_path(raw_path: str) -> bool:
    """拦截对敏感配置、数据库文件与启动/容器脚本的直接 HTTP 静态下载（防双斜杠/编码/反斜杠绕过）。"""
    path_only = str(raw_path or "/").split("?", 1)[0].split("#", 1)[0]
    dec = path_only
    for _ in range(3):
        nxt = urllib.parse.unquote(dec)
        if nxt == dec:
            break
        dec = nxt
    dec = re.sub(r"/+", "/", dec.replace("\\\\", "/"))
    norm = posixpath.normpath(dec).lower()
    if not norm.startswith("/"):
        norm = "/" + norm
    for pref in _FORBIDDEN_PREFIXES:
        if norm == pref or norm.startswith(pref + "/") or norm.startswith(pref + "."):
            return True
    return False


def _is_forbidden_resolved_file(fs_path: str) -> bool:
    """基于 translate_path 真实解析路径二次兜底拦截受保护目录与敏感文件。"""
    try:
        rp = Path(fs_path).resolve()
        rel = rp.relative_to(BASE_DIR)
    except Exception:
        return True
    rel_posix = "/" + rel.as_posix().lstrip("/").lower()
    for pref in _FORBIDDEN_PREFIXES:
        if rel_posix == pref or rel_posix.startswith(pref + "/") or rel_posix.startswith(pref + "."):
            return True
    return False


def make_handler(engine: StandaloneDataEngine, api_proxy: str, allow_write: bool = False, write_token: str = ""):
    class SiteHandler(http.server.SimpleHTTPRequestHandler):
        extensions_map = {{
            **http.server.SimpleHTTPRequestHandler.extensions_map,
            ".js": "application/javascript; charset=utf-8",
            ".mjs": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".geojson": "application/json; charset=utf-8",
            ".svg": "image/svg+xml",
        }}

        def end_headers(self):
            p = urllib.parse.urlparse(self.path or "/").path
            if p.startswith(("/static/", "/assets/")):
                self.send_header("Cache-Control", "public, max-age=3600")
            super().end_headers()

        def _send_json(self, obj: Any, status: int = 200) -> None:
            raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def list_directory(self, path):
            self.send_error(403, "Forbidden")
            return None

        def _read_raw_body(self, max_bytes: int = 10 * 1024 * 1024) -> bytes | None:
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
            except ValueError:
                return b""
            if length < 0 or length > max_bytes:
                return None
            return self.rfile.read(length) if length > 0 else b""

        def _read_json_body(self) -> dict[str, Any]:
            raw = self._read_raw_body(10 * 1024 * 1024)
            if not raw:
                return {{}}
            try:
                return json.loads(raw.decode("utf-8"))
            except Exception:
                return {{}}

        def _proxy_api(self, body: bytes | None = None) -> None:
            parsed_p = urllib.parse.urlparse(self.path or "/")
            dec_p = parsed_p.path or "/"
            for _ in range(3):
                nxt = urllib.parse.unquote(dec_p)
                if nxt == dec_p:
                    break
                dec_p = nxt
            dec_p = dec_p.replace("\\\\", "/")
            if any(ord(ch) < 32 for ch in dec_p) or ".." in dec_p.split("/"):
                self._send_json({{"detail": "非法代理路径"}}, status=403)
                return
            norm_p = posixpath.normpath(dec_p)
            if not norm_p.startswith("/api/"):
                self._send_json({{"detail": "非法代理路径"}}, status=403)
                return
            qs_part = f"?{{parsed_p.query}}" if parsed_p.query else ""
            target = api_proxy.rstrip("/") + norm_p + qs_part
            req = urllib.request.Request(target, data=body, method=self.command)
            if self.headers.get("Content-Type"):
                req.add_header("Content-Type", self.headers["Content-Type"])
            class _ProxyNoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    raise ValueError(f"代理禁止自动重定向 ({{code}})")
            try:
                opener = urllib.request.build_opener(_ProxyNoRedirect())
                with opener.open(req, timeout=20) as resp:
                    raw = resp.read(20 * 1024 * 1024 + 1)
                    if len(raw) > 20 * 1024 * 1024:
                        self._send_json({{"detail": "代理响应超过 20MB 安全上限"}}, status=502)
                        return
                    self.send_response(resp.status)
                    self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
            except Exception as exc:
                self._send_json({{"detail": str(exc)}}, status=502)

        def _handle_local_api(self, method: str) -> bool:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path
            qs = {{k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items() if v}}

            if path == "/api/health":
                self._send_json({{
                    "status": "ok",
                    "mode": "standalone_live_api",
                    "site_code": SITE_CODE,
                    "site_name": SITE_NAME,
                    "datasources": len(engine.datasources),
                    "datasets": len(engine.datasets),
                    "dashboards": len(engine.dash_by_id),
                }})
                return True

            if path == "/api/datasources" and method == "GET":
                self._send_json([
                    {{"id": s.get("id"), "name": s.get("name"), "type": s.get("type"), "description": s.get("description", ""), "config": _mask_cfg(s.get("config") or {{}})}}
                    for s in engine.datasources
                ])
                return True

            if path == "/api/datasets" and method == "GET":
                self._send_json([
                    {{"code": d.get("code"), "name": d.get("name"), "type": d.get("type"), "datasource_id": d.get("datasource_id"), "fields": d.get("fields") or []}}
                    for d in engine.datasets
                ])
                return True

            m_ds = re.match(r"^/api/datasets/([^/]+)/query$", path)
            if m_ds:
                code = urllib.parse.unquote(m_ds.group(1))
                body = self._read_json_body() if method == "POST" else {{}}
                params = {{**qs, **(body.get("params") if isinstance(body.get("params"), dict) else body)}}
                try:
                    limit = int(body.get("limit") or qs.get("limit") or 1000)
                    self._send_json(engine.execute_dataset(code, runtime_params=params, limit=limit))
                except KeyError as exc:
                    self._send_json({{"detail": str(exc)}}, status=404)
                except Exception as exc:
                    self._send_json({{"detail": str(exc)}}, status=400)
                return True

            m_dash = re.match(r"^/api/dashboards/([^/]+)$", path)
            if m_dash and method == "GET":
                dash = engine.dash_by_id.get(m_dash.group(1))
                if not dash:
                    self._send_json({{"detail": "大屏不存在"}}, status=404)
                else:
                    self._send_json({{"id": dash["id"], "code": dash["code"], "name": dash["name"], "category": dash.get("category", ""), "config": dash["config"]}})
                return True

            m_dash_data = re.match(r"^/api/dashboards/([^/]+)/data$", path)
            if m_dash_data and method == "POST":
                body = self._read_json_body()
                params = body.get("params") if isinstance(body.get("params"), dict) else {{}}
                try:
                    self._send_json(engine.query_dashboard_data(m_dash_data.group(1), params=params))
                except KeyError as exc:
                    self._send_json({{"detail": str(exc)}}, status=404)
                except Exception as exc:
                    self._send_json({{"detail": str(exc)}}, status=500)
                return True

            if path == "/api/standalone/writeback" and method == "POST":
                if not allow_write:
                    self._send_json({{"detail": "当前独立站为只读模式；如需启用受控写回请以 --allow-write 启动"}}, status=403)
                    return True
                eff_token = write_token or os.environ.get("SITE_WRITE_TOKEN", "").strip()
                if eff_token:
                    hdr_tok = (self.headers.get("X-Write-Token") or "").strip()
                    if not hdr_tok:
                        auth_h = (self.headers.get("Authorization") or "").strip()
                        if auth_h.lower().startswith("bearer "):
                            hdr_tok = auth_h[7:].strip()
                    if hdr_tok != eff_token:
                        self._send_json({{"detail": "写回令牌无效或缺失（需携带 X-Write-Token 或 Bearer 令牌）"}}, status=401)
                        return True
                body = self._read_json_body()
                try:
                    res = engine.execute_writeback(
                        int(body.get("datasource_id") or 0),
                        str(body.get("sql") or ""),
                        body.get("params") if isinstance(body.get("params"), dict) else {{}},
                    )
                    self._send_json(res)
                except KeyError as exc:
                    self._send_json({{"detail": str(exc)}}, status=404)
                except Exception as exc:
                    self._send_json({{"detail": str(exc)}}, status=400)
                return True

            m_exp = re.match(r"^/api/(reports|documents)/([^/]+)/export$", path)
            if m_exp and method == "POST":
                kind = "report" if m_exp.group(1) == "reports" else "document"
                tid = m_exp.group(2)
                pg = (engine.bundle.get("pages") or {{}}).get(f"{{kind}}:{{tid}}")
                if pg and pg.get("htmlPath"):
                    fp = BASE_DIR / str(pg["htmlPath"]).lstrip("./")
                    if fp.is_file():
                        raw_h = fp.read_bytes()
                        self.send_response(200)
                        self.send_header("Content-Type", "text/html; charset=utf-8")
                        self.send_header("Content-Length", str(len(raw_h)))
                        self.end_headers()
                        self.wfile.write(raw_h)
                        return True
                return False

            return False

        def do_GET(self):
            if self.path.startswith("/api/"):
                if self._handle_local_api("GET"):
                    return
                if api_proxy:
                    return self._proxy_api()
                return self._send_json({{"detail": "API Endpoint Not Found"}}, status=404)
            if _is_forbidden_static_path(self.path) or _is_forbidden_resolved_file(self.translate_path(self.path)):
                self.send_error(403, "Forbidden: protected server resource")
                return
            return super().do_GET()

        def do_HEAD(self):
            if _is_forbidden_static_path(self.path) or _is_forbidden_resolved_file(self.translate_path(self.path)):
                self.send_error(403, "Forbidden: protected server resource")
                return
            return super().do_HEAD()

        def do_POST(self):
            if self.path.startswith("/api/"):
                if self._handle_local_api("POST"):
                    return
                if api_proxy:
                    raw_body = self._read_raw_body(10 * 1024 * 1024)
                    if raw_body is None:
                        return self._send_json({{"detail": "请求体超过 10MB 限制"}}, status=413)
                    return self._proxy_api(raw_body if raw_body else None)
                return self._send_json({{"detail": "API Endpoint Not Found"}}, status=404)
            self.send_error(405, "Method Not Allowed")

    return SiteHandler


def _find_free_port(host: str, start_port: int, max_tries: int = 50) -> int:
    """自动顺延探测可用空闲端口，避免 8088 被占用导致启动崩溃。"""
    import socket

    bind_host = host if host not in ("", "0.0.0.0", "::") else "127.0.0.1"
    for offset in range(max_tries):
        cand = start_port + offset
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((bind_host, cand))
                return cand
            except OSError:
                continue
    return start_port


def _maybe_daemonize_standalone(raw_argv: list[str], *, url_hint: str) -> bool:
    """独立导出站零依赖后台脱离助手：关闭终端窗口不停止服务，支持 --foreground 留在前台。"""
    cleaned = [tok for tok in raw_argv if tok not in ("--daemon", "--background", "--foreground")]
    explicit_daemon = any(tok in ("--daemon", "--background") for tok in raw_argv)
    explicit_foreground = any(tok == "--foreground" for tok in raw_argv)
    if any(tok in ("-h", "--help", "--version") for tok in cleaned):
        return False
    if os.environ.get("_SCADA_WEB_DAEMON_CHILD") == "1":
        return False
    if explicit_foreground or os.environ.get("SCADA_FOREGROUND", "").strip().lower() in ("1", "true", "yes", "on"):
        return False
    try:
        is_tty = bool(sys.stdin and sys.stdin.isatty() and sys.stdout and sys.stdout.isatty())
    except Exception:
        is_tty = False
    want_daemon = explicit_daemon or os.environ.get("SCADA_DAEMON", "").strip().lower() in ("1", "true", "yes", "on") or is_tty
    if not want_daemon:
        return False
    log_dir = BASE_DIR / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    stdout_path = log_dir / "standalone_site.stdout.log"
    stderr_path = log_dir / "standalone_site.stderr.log"
    pid_path = log_dir / "standalone_site.pid"
    child_env = dict(os.environ)
    child_env["_SCADA_WEB_DAEMON_CHILD"] = "1"
    child_env["PYTHONIOENCODING"] = "utf-8"
    popen_kwargs: dict[str, Any]
    if os.name == "nt":
        flags = (
            getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        )
        popen_kwargs = {{"creationflags": flags, "close_fds": True}}
    else:
        popen_kwargs = {{"start_new_session": True, "close_fds": True}}
    cmd = [sys.executable, "-X", "utf8", "-B", str(Path(__file__).resolve()), *cleaned]
    with open(stdout_path, "ab") as out_fp, open(stderr_path, "ab") as err_fp:
        banner = f"\\n=== [{{time.strftime('%Y-%m-%d %H:%M:%S')}}] starting standalone site {{SITE_CODE}} ===\\n".encode("utf-8")
        out_fp.write(banner)
        out_fp.flush()
        proc = subprocess.Popen(
            cmd,
            cwd=str(BASE_DIR),
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=out_fp,
            stderr=err_fp,
            **popen_kwargs,
        )
    deadline = time.monotonic() + 0.8
    while time.monotonic() < deadline:
        rc = proc.poll()
        if rc is not None:
            print(f"[启动失败] 独立站点后台进程已退出 (code={{rc}})，日志: {{stderr_path}}", flush=True)
            raise SystemExit(rc if rc != 0 else 1)
        time.sleep(0.05)
    try:
        pid_path.write_text(f"{{proc.pid}}\\n", encoding="utf-8")
    except OSError:
        pass
    print(
        f"[后台运行] {{SITE_NAME}} ({{SITE_CODE}}) 已脱离终端启动 (PID={{proc.pid}}) | 地址: {{url_hint}} | 日志: {{stdout_path}} | 关闭当前窗口不会停止服务（前台调试请加 --foreground）",
        flush=True,
    )
    return True


def main():
    os.chdir(str(BASE_DIR))
    raw_argv = list(sys.argv[1:])
    ap = argparse.ArgumentParser(description="Report 独立全栈网站启动器（内置数据库与 API 实时查询引擎）")
    ap.add_argument("--port", type=int, default=None, help=f"起始监听端口（默认 {{DEFAULT_PORT}}，占用时自动顺延；支持 0 随机分配）")
    ap.add_argument("--host", default=None, help=f"监听地址（默认 {{DEFAULT_HOST}}）")
    ap.add_argument("--api-proxy", default="", help="可选：未命中本地接口时代理至主平台，如 http://{default_host}:{web_port}")
    ap.add_argument("--no-browser", action="store_true", help="启动时不自动打开浏览器")
    ap.add_argument("--allow-write", action="store_true", help="允许受控的单表 UPDATE 写回接口（默认只读）")
    ap.add_argument("--write-token", default="", help="可选：开启 --allow-write 时的写回鉴权令牌（也可用 SITE_WRITE_TOKEN 环境变量）")
    ap.add_argument("--daemon", "--background", dest="daemon", action="store_true", help="强制转入脱离终端窗口的后台守护运行")
    ap.add_argument("--foreground", action="store_true", help="强制留在当前终端前台运行（便于调试）")
    args = ap.parse_args(raw_argv)
    host = (args.host or "").strip() or DEFAULT_HOST
    if args.port == 0:
        port = 0
    else:
        req_port = int(args.port) if args.port is not None else DEFAULT_PORT
        port = _find_free_port(host, req_port)
        if port != req_port:
            print(f"[Info] 端口 {{req_port}} 已被占用，已自动切换至空闲端口 {{port}}")
    open_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    if _maybe_daemonize_standalone(raw_argv, url_hint=f"http://{{open_host}}:{{port}}/"):
        return
    engine = StandaloneDataEngine()
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    with socketserver.ThreadingTCPServer((host, port), make_handler(engine, args.api_proxy, allow_write=bool(args.allow_write), write_token=str(args.write_token or "").strip())) as httpd:
        actual_port = httpd.server_address[1]
        url = f"http://{{open_host}}:{{actual_port}}/"
        print(f"[Report Standalone Fullstack] {{SITE_NAME}} ({{SITE_CODE}}) running at {{url}}")
        print(f"  - Datasources: {{len(engine.datasources)}} | Datasets: {{len(engine.datasets)}} | Live API: {{url}}api/health")
        print("  - 按 Ctrl+C 停止服务")
        if not args.no_browser:
            webbrowser.open(url)
        httpd.serve_forever()


if __name__ == "__main__":
    main()
'''


def _sanitize_shell_label(text: str, fallback: str = "WebPortal") -> str:
    """严格剥离批处理与 Shell 元字符，防止站点名触发 .bat / .command 命令注入。"""
    import re as _re
    cleaned = _re.sub(r'[&|><^%"!`$;\\\r\n\t]+', " ", str(text or "")).strip()
    return cleaned[:60] or fallback


def render_standalone_start_bat(site_name: str, site_code: str) -> str:
    """生成 Windows 小白双击启动脚本（默认后台脱离运行，支持 --foreground 前台调试；无 Python 自动降级打开静态 index.html）。"""
    safe_name = _sanitize_shell_label(site_name or site_code or "Web门户")
    safe_code = _sanitize_shell_label(site_code or "site")
    default_port = _get_default_port("standalone")
    return (
        "@echo off\r\n"
        "chcp 65001 >nul\r\n"
        f"title {safe_name} - 一键启动\r\n"
        "cd /d \"%~dp0\"\r\n"
        f"echo ====================================================\r\n"
        f"echo   正在启动：{safe_name} ({safe_code})\r\n"
        f"echo ====================================================\r\n"
        "set FOREGROUND_MODE=0\r\n"
        "for %%A in (%*) do (\r\n"
        "  if /I \"%%~A\"==\"--foreground\" set FOREGROUND_MODE=1\r\n"
        ")\r\n"
        "set PY_CMD=\r\n"
        "where py >nul 2>nul && (py -3 --version >nul 2>nul && set PY_CMD=py -3)\r\n"
        "if not defined PY_CMD (where python >nul 2>nul && (python --version >nul 2>nul && set PY_CMD=python))\r\n"
        "if not defined PY_CMD (where python3 >nul 2>nul && (python3 --version >nul 2>nul && set PY_CMD=python3))\r\n"
        "if defined PY_CMD (\r\n"
        "  if \"%FOREGROUND_MODE%\"==\"1\" (\r\n"
        "    echo [OK] 前台调试模式启动全栈本地服务（按 Ctrl+C 停止）...\r\n"
        f"    %PY_CMD% start_site.py --port {default_port} %*\r\n"
        "    exit /b %ERRORLEVEL%\r\n"
        "  )\r\n"
        "  echo [OK] 已检测到 Python 环境，正在以后台脱离模式启动全栈本地服务（关闭本窗口不会停止服务）...\r\n"
        f"  %PY_CMD% start_site.py --port {default_port} --daemon %*\r\n"
        "  if errorlevel 1 (\r\n"
        "    pause\r\n"
        "    exit /b 1\r\n"
        "  )\r\n"
        "  timeout /t 3 >nul\r\n"
        "  exit /b 0\r\n"
        ")\r\n"
        "echo [提示] 本机未检测到 Python 环境，已自动降级为纯静态离线模式直接用浏览器打开 index.html ...\r\n"
        "echo [提示] 如需启用内置数据库实时查询，安装 Python 3 后再次双击本脚本即可。\r\n"
        "start \"\" \"%~dp0index.html\"\r\n"
        "timeout /t 4 >nul\r\n"
    )


def render_standalone_start_command(site_name: str, site_code: str) -> str:
    """生成 macOS 双击即用的 .command 启动脚本。"""
    safe_name = _sanitize_shell_label(site_name or site_code or "Web门户")
    safe_code = _sanitize_shell_label(site_code or "site")
    default_port = _get_default_port("standalone")
    return (
        "#!/usr/bin/env bash\n"
        'cd "$(dirname "$0")"\n'
        f'echo "正在启动：{safe_name} ({safe_code}) ..."\n'
        "if command -v python3 >/dev/null 2>&1; then\n"
        f"  python3 start_site.py --port {default_port}\n"
        "elif command -v python >/dev/null 2>&1; then\n"
        f"  python start_site.py --port {default_port}\n"
        "else\n"
        '  echo "未检测到 Python 3，正在降级直接打开纯静态 index.html ..."\n'
        "  open index.html\n"
        "fi\n"
    )


def render_standalone_start_sh(site_code: str) -> str:
    safe_sc = _sanitize_shell_label(site_code)
    default_port = _get_default_port("standalone")
    return (
        "#!/usr/bin/env bash\n"
        "set -e\n"
        'cd "$(dirname "$0")"\n'
        'PY_BIN="$(command -v python3 || command -v python || true)"\n'
        'if [ -z "$PY_BIN" ]; then\n'
        '  echo "[Error] 未检测到 Python 3，请安装后重试，或直接用浏览器打开 index.html 浏览静态快照。"\n'
        "  exit 1\n"
        "fi\n"
        f'echo "Starting Report Standalone Fullstack Site ({safe_sc}) ..."\n'
        f'"$PY_BIN" start_site.py --host 0.0.0.0 --port {default_port} --no-browser "$@"\n'
    )
