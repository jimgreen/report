"""SQLite3 元数据库与内置示例业务库管理模块（V3.0：版本快照、定时调度、填报与可选 RBAC）。"""

from __future__ import annotations

import atexit
import json
import os
import queue
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from backend.config import get_data_dir as _cfg_get_data_dir, get_workspace_dir

PROJECT_ROOT = get_workspace_dir()


def get_data_dir() -> Path:
    """获取数据存储目录（统一由 config.py 解析：支持 --data-dir / --workspace / 环境变量 / config.py 默认值）。"""
    return _cfg_get_data_dir()


def get_snapshots_dir() -> Path:
    """获取定时任务历史报表归档快照目录。"""
    p = get_data_dir() / "snapshots"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_doc_templates_dir() -> Path:
    """获取用户上传的 Word/WPS 原生标准模板存储目录。"""
    p = get_data_dir() / "doc_templates"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_uploads_dir() -> Path:
    """获取在线填报附件与图片上传存储目录。"""
    p = get_data_dir() / "uploads"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_tsdb_cache_db_path() -> Path:
    """获取独立的高频时序采样缓存库路径（与主元数据库 meta.db 物理隔离，防写锁与备份膨胀）。"""
    return get_meta_db_path().parent / "tsdb_cache.db"


def get_ai_history_db_path() -> Path:
    """获取独立的 AI 多人交互历史库路径（与主元数据库 meta.db 物理隔离，支撑 50+ 并发零写锁冲突）。"""
    return get_meta_db_path().parent / "ai_history.db"


@contextmanager
def get_ai_history_conn() -> Iterator[sqlite3.Connection]:
    """打开独立的 AI 交互历史库连接（WAL + 30s busy_timeout，支持 50+ 并发读写不阻塞主业务）。"""
    db_path = get_ai_history_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=30000;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_ai_history_db() -> None:
    """幂等初始化独立 AI 多人历史库表与索引。"""
    with get_ai_history_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS ai_harness_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                req_id TEXT NOT NULL UNIQUE,
                client_id TEXT NOT NULL,
                session_id TEXT NOT NULL DEFAULT '',
                prompt TEXT NOT NULL,
                steers_json TEXT NOT NULL DEFAULT '[]',
                reply TEXT NOT NULL DEFAULT '',
                reasoning TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'done',
                model TEXT NOT NULL DEFAULT '',
                mode TEXT NOT NULL DEFAULT '',
                tool_trace_json TEXT NOT NULL DEFAULT '[]',
                actions_json TEXT NOT NULL DEFAULT '[]',
                data_json TEXT NOT NULL DEFAULT '{}',
                elapsed_ms INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_hist_client_ts ON ai_harness_history(client_id, id DESC);
            """
        )


@contextmanager
def get_tsdb_cache_conn() -> Iterator[sqlite3.Connection]:
    """打开独立的高频时序缓存库连接（WAL + NORMAL 同步，高吞吐低锁竞争）。"""
    db_path = get_tsdb_cache_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=10000;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_tsdb_cache_db() -> None:
    """幂等初始化独立高频时序缓存库表与时间复合索引。"""
    with get_tsdb_cache_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS tsdb_ingest_samples (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_code TEXT NOT NULL,
                ts TEXT NOT NULL,
                device_id TEXT NOT NULL DEFAULT '',
                metric TEXT NOT NULL DEFAULT '',
                value REAL NOT NULL DEFAULT 0,
                quality TEXT NOT NULL DEFAULT 'good',
                tags_json TEXT NOT NULL DEFAULT '{}',
                ingested_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_tsdb_samples_job_ts ON tsdb_ingest_samples(job_code, ts DESC);
            """
        )


def get_meta_db_url() -> str:
    """获取外部元数据连接 URL（留空或 sqlite:// 默认使用单机零配置 SQLite3）。"""
    return (os.environ.get("REPORT_META_DB_URL") or "").strip()


def get_meta_storage_info() -> dict[str, object]:
    """返回当前元数据存储引擎状态（供系统诊断与集群巡检展示）。"""
    url = get_meta_db_url()
    if url.startswith(("postgresql://", "postgres://")):
        return {
            "engine": "postgresql",
            "cluster_ready": True,
            "distributed_lease": True,
            "target": url.split("@")[-1] if "@" in url else "postgresql",
            "mode": "external-cluster",
        }
    if url.startswith(("mysql://", "mysql+pymysql://")):
        return {
            "engine": "mysql",
            "cluster_ready": True,
            "distributed_lease": True,
            "target": url.split("@")[-1] if "@" in url else "mysql",
            "mode": "external-cluster",
        }
    meta_p = get_meta_db_path()
    return {
        "engine": "sqlite3",
        "cluster_ready": False,
        "distributed_lease": True,
        "journal_mode": "WAL",
        "target": str(meta_p),
        "mode": "standalone-zero-config",
    }


class _DictRow(dict):
    """兼容 sqlite3.Row 的双模行对象（同时支持 row['col'] 与 row[0] 访问）。"""

    def __init__(self, columns: list[str], values: tuple):
        super().__init__(zip(columns, values))
        self._values = tuple(values)

    def __getitem__(self, key):
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


class _MetaCursorProxy:
    """将 PostgreSQL/MySQL DB-API 游标适配为与 sqlite3.Cursor 一致的接口。"""

    def __init__(self, cur):
        self._cur = cur
        self.lastrowid = getattr(cur, "lastrowid", None)
        self.rowcount = getattr(cur, "rowcount", 0)

    def _wrap(self, row):
        if row is None:
            return None
        cols = [d[0] for d in (self._cur.description or [])]
        return _DictRow(cols, row)

    def fetchone(self):
        return self._wrap(self._cur.fetchone())

    def fetchall(self):
        cols = [d[0] for d in (self._cur.description or [])]
        return [_DictRow(cols, r) for r in (self._cur.fetchall() or [])]


def translate_ddl_for_dialect(sql: str, dialect: str) -> str:
    """将 SQLite DDL 幂等翻译为 PostgreSQL 或 MySQL 兼容建表语句。"""
    d = (dialect or "sqlite").lower()
    if d == "sqlite":
        return sql
    out = sql
    if d == "postgresql":
        out = re.sub(r"\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b", "SERIAL PRIMARY KEY", out, flags=re.IGNORECASE)
        out = re.sub(r"\bREAL\b", "DOUBLE PRECISION", out, flags=re.IGNORECASE)
    elif d == "mysql":
        out = re.sub(r"\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b", "INT AUTO_INCREMENT PRIMARY KEY", out, flags=re.IGNORECASE)
        out = re.sub(r"\bTEXT\s+PRIMARY\s+KEY\b", "VARCHAR(191) PRIMARY KEY", out, flags=re.IGNORECASE)
        out = re.sub(r"\bTEXT\s+NOT\s+NULL\s+UNIQUE\b", "VARCHAR(191) NOT NULL UNIQUE", out, flags=re.IGNORECASE)
    return out


def _replace_qmark_outside_strings(sql: str) -> str:
    """将 SQL 中不在单引号字面量内的 '?' 占位符安全替换为 '%s'。"""
    out: list[str] = []
    in_sq = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch == "'":
            out.append(ch)
            if in_sq and i + 1 < n and sql[i + 1] == "'":
                out.append("'")
                i += 2
                continue
            in_sq = not in_sq
        elif ch == "?" and not in_sq:
            out.append("%s")
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def translate_dml_for_dialect(sql: str, dialect: str) -> str:
    """将 SQLite 风格占位符与 INSERT OR IGNORE 翻译为 PostgreSQL / MySQL 方言。"""
    d = (dialect or "sqlite").lower()
    if d == "sqlite":
        return sql
    out = sql
    if d == "postgresql":
        if re.match(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", out, flags=re.IGNORECASE):
            out = re.sub(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT INTO", out, count=1, flags=re.IGNORECASE)
            if "ON CONFLICT" not in out.upper():
                out = out.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
        out = _replace_qmark_outside_strings(out)
    elif d == "mysql":
        out = re.sub(r"^\s*INSERT\s+OR\s+IGNORE\s+INTO\b", "INSERT IGNORE INTO", out, count=1, flags=re.IGNORECASE)
        out = _replace_qmark_outside_strings(out)
    return out


class MetaConnProxy:
    """外部 PostgreSQL/MySQL 元数据连接适配器（支持 DDL/DML 真方言翻译与 PG RETURNING id）。"""

    def __init__(self, raw_conn, dialect: str):
        self._conn = raw_conn
        self.dialect = dialect

    def _translate_sql(self, sql: str) -> str:
        up = sql.lstrip().upper()
        if up.startswith(("CREATE ", "ALTER ", "DROP ")):
            return translate_ddl_for_dialect(sql, self.dialect)
        return translate_dml_for_dialect(sql, self.dialect)

    def execute(self, sql: str, params=()):
        cur = self._conn.cursor()
        tsql = self._translate_sql(sql)
        auto_returning = (
            self.dialect == "postgresql"
            and tsql.lstrip().upper().startswith("INSERT INTO ")
            and "RETURNING" not in tsql.upper()
            and "ON CONFLICT" not in tsql.upper()
        )
        if auto_returning:
            try:
                cur.execute("SAVEPOINT _sp_auto_ret")
                cur.execute(tsql.rstrip().rstrip(";") + " RETURNING id", tuple(params) if params else ())
                row = cur.fetchone()
                cur.execute("RELEASE SAVEPOINT _sp_auto_ret")
                proxy_cur = _MetaCursorProxy(cur)
                if row:
                    proxy_cur.lastrowid = row[0]
                return proxy_cur
            except Exception as exc:
                try:
                    cur.execute("ROLLBACK TO SAVEPOINT _sp_auto_ret")
                    cur.execute("RELEASE SAVEPOINT _sp_auto_ret")
                except Exception:
                    pass
                err_low = str(exc).lower()
                if "column \"id\" does not exist" not in err_low and "undefinedcolumn" not in err_low:
                    raise
        cur.execute(tsql, tuple(params) if params else ())
        return _MetaCursorProxy(cur)

    def executemany(self, sql: str, seq_of_params):
        cur = self._conn.cursor()
        tsql = self._translate_sql(sql)
        cur.executemany(tsql, [tuple(p) if p else () for p in seq_of_params])
        return _MetaCursorProxy(cur)

    def executescript(self, script: str):
        cur = self._conn.cursor()
        for stmt in script.split(";"):
            s = stmt.strip()
            if s:
                cur.execute(self._translate_sql(s))

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        self._conn.close()


def get_meta_db_path() -> Path:
    return get_data_dir() / "report.db"


def get_sample_db_path() -> Path:
    return get_data_dir() / "sample_business.db"


def get_energy_db_path() -> Path:
    """获取独立的能源行业示范业务数据库路径（电力系统/微电网/城市能源互联网/零碳园区）。"""
    return get_data_dir() / "energy_demo.db"


def get_industry_db_path() -> Path:
    """获取独立的多行业综合示范业务数据库路径（交通/通信/体育/娱乐/医院/建筑/教育）。"""
    return get_data_dir() / "industry_demo.db"


def get_spatiotemporal_db_path() -> Path:
    """获取独立的全行业时空与 GIS 示范业务数据库路径（覆盖全部 14 个应用案例的点/线/面空间数据与多粒度时序数据）。"""
    return get_data_dir() / "spatiotemporal_demo.db"


def get_v22_showcase_db_path() -> Path:
    """获取独立的高阶工程与商业分析示范业务数据库路径（覆盖 Office 补缺图表 / 3D WebGL / 专业引擎 / XY 特性曲线 / Qt 控件）。"""
    return get_data_dir() / "v22_showcase.db"


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")


_META_CONN_LOCAL = threading.local()
_META_CONN_LOCK = threading.Lock()
_ALL_CACHED_CONNS: list[tuple[str, sqlite3.Connection]] = []
_WAL_READY_PATHS: set[str] = set()
_IN_USE_CONNS: set[int] = set()
_PENDING_CLOSE_CONNS: set[int] = set()

_AUDIT_QUEUE: queue.Queue[tuple[str, str, str, str, str, int, str, str, str]] = queue.Queue(maxsize=4096)
_AUDIT_WORKER_LOCK = threading.Lock()
_AUDIT_WORKER_STARTED = False


def _use_sqlite_pool() -> bool:
    return str(os.environ.get("REPORT_SQLITE_POOL", "1")).strip().lower() not in ("0", "false", "off", "no")


def close_cached_meta_conns(target_path: str | None = None) -> None:
    """线程安全地关闭已缓存的线程局部 SQLite 元数据库连接（正在执行中的连接延迟到持有线程退出时自行关闭，杜绝跨线程 C 级崩溃）。"""
    norm_target = str(Path(target_path).resolve()) if target_path else None
    to_close_now: list[sqlite3.Connection] = []
    with _META_CONN_LOCK:
        kept: list[tuple[str, sqlite3.Connection]] = []
        for p_str, conn in _ALL_CACHED_CONNS:
            if norm_target is None or p_str == norm_target:
                cid = id(conn)
                if cid in _IN_USE_CONNS:
                    _PENDING_CLOSE_CONNS.add(cid)
                else:
                    to_close_now.append(conn)
            else:
                kept.append((p_str, conn))
        _ALL_CACHED_CONNS[:] = kept
        if hasattr(get_meta_conn, "_tid_conns"):
            tid_map = get_meta_conn._tid_conns
            if norm_target is None:
                tid_map.clear()
            else:
                for k_tid in [k for k, (p_s, _) in tid_map.items() if p_s == norm_target]:
                    tid_map.pop(k_tid, None)
        if norm_target is None:
            _WAL_READY_PATHS.clear()
        else:
            _WAL_READY_PATHS.discard(norm_target)
    for c in to_close_now:
        try:
            c.close()
        except Exception:
            pass
    cur_p = getattr(_META_CONN_LOCAL, "db_path", None)
    cur_c = getattr(_META_CONN_LOCAL, "conn", None)
    if (norm_target is None or cur_p == norm_target) and (cur_c is None or id(cur_c) not in _IN_USE_CONNS):
        _META_CONN_LOCAL.db_path = None
        _META_CONN_LOCAL.conn = None


def _open_meta_sqlite_conn(cur_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(cur_path, timeout=15.0, check_same_thread=False, isolation_level="IMMEDIATE")
    conn.row_factory = sqlite3.Row
    need_wal = cur_path not in _WAL_READY_PATHS
    if need_wal:
        conn.execute("PRAGMA journal_mode=WAL;")
        with _META_CONN_LOCK:
            _WAL_READY_PATHS.add(cur_path)
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA cache_size=-16000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    return conn


def _audit_worker_loop() -> None:
    """后台单线程批量落盘审计日志，彻底消除主请求链路同步 fsync 阻塞。"""
    while True:
        first = _AUDIT_QUEUE.get()
        batch = [first]
        while len(batch) < 64:
            try:
                batch.append(_AUDIT_QUEUE.get_nowait())
            except queue.Empty:
                break
        try:
            with get_meta_conn() as conn:
                conn.executemany(
                    "INSERT INTO audit_logs (username, role, tenant_id, method, path, status_code, summary, client_ip, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    batch,
                )
        except Exception as exc:
            try:
                from backend.services.runtime_log import get_runtime_logger
                get_runtime_logger().log_throttled("report:audit_worker", "ERROR", "audit", "audit_batch_write_failed", "异步审计日志批量写库失败", cooldown_sec=60.0, exc=exc)
            except Exception:
                pass
        finally:
            for _ in batch:
                try:
                    _AUDIT_QUEUE.task_done()
                except ValueError:
                    break


def _ensure_audit_worker() -> None:
    global _AUDIT_WORKER_STARTED
    if _AUDIT_WORKER_STARTED:
        return
    with _AUDIT_WORKER_LOCK:
        if _AUDIT_WORKER_STARTED:
            return
        t = threading.Thread(target=_audit_worker_loop, name="report-audit-writer", daemon=True)
        t.start()
        _AUDIT_WORKER_STARTED = True


def enqueue_audit_log(
    username: str,
    role: str,
    tenant_id: str,
    method: str,
    path: str,
    status_code: int,
    summary: str,
    client_ip: str = "",
    created_at: str = "",
) -> None:
    """非阻塞异步入队一条审计日志（主链路耗时 < 0.01 ms）。"""
    try:
        _ensure_audit_worker()
        _AUDIT_QUEUE.put_nowait(
            (
                username or "anonymous",
                role or "dev",
                tenant_id or "default",
                method or "MCP",
                path or "",
                int(status_code),
                (summary or "")[:240],
                client_ip or "",
                created_at or now_iso(),
            )
        )
    except queue.Full:
        pass
    except Exception:
        pass


def flush_audit_logs(timeout: float = 2.0) -> None:
    """等待后台审计队列落盘完成（供审计查询接口与进程退出前强一致读取）。"""
    if not _AUDIT_WORKER_STARTED:
        return
    deadline = time.monotonic() + max(0.05, float(timeout))
    while _AUDIT_QUEUE.unfinished_tasks > 0 and time.monotonic() < deadline:
        time.sleep(0.005)


def _shutdown_meta_resources() -> None:
    try:
        flush_audit_logs(1.0)
    except Exception:
        pass
    close_cached_meta_conns()


atexit.register(_shutdown_meta_resources)


@contextmanager
def get_meta_conn() -> Iterator[sqlite3.Connection]:
    url = get_meta_db_url()
    if url.startswith(("postgresql://", "postgres://", "mysql://", "mysql+pymysql://")):
        ext_depth = int(getattr(_META_CONN_LOCAL, "ext_depth", 0) or 0)
        ext_proxy = getattr(_META_CONN_LOCAL, "ext_proxy", None)
        ext_url = getattr(_META_CONN_LOCAL, "ext_url", None)
        reused_ext = ext_depth > 0 and ext_proxy is not None and ext_url == url
        if reused_ext:
            proxy = ext_proxy
        elif url.startswith(("postgresql://", "postgres://")):
            try:
                import psycopg  # type: ignore
                raw_conn = psycopg.connect(url)
            except ImportError:
                import psycopg2  # type: ignore
                raw_conn = psycopg2.connect(url)
            proxy = MetaConnProxy(raw_conn, "postgresql")
        else:
            from urllib.parse import urlparse
            import pymysql  # type: ignore

            pu = urlparse(url.replace("mysql+pymysql://", "mysql://", 1))
            raw_conn = pymysql.connect(
                host=pu.hostname or "127.0.0.1",
                port=pu.port or 3306,
                user=pu.username or "root",
                password=pu.password or "",
                database=(pu.path or "").lstrip("/"),
                charset="utf8mb4",
            )
            proxy = MetaConnProxy(raw_conn, "mysql")

        new_ext_depth = ext_depth + 1
        _META_CONN_LOCAL.ext_depth = new_ext_depth
        _META_CONN_LOCAL.ext_proxy = proxy
        _META_CONN_LOCAL.ext_url = url
        sp_ext = f"_meta_ext_sp_{new_ext_depth}" if new_ext_depth > 1 else ""
        try:
            if sp_ext:
                proxy.execute(f"SAVEPOINT {sp_ext}")
            yield proxy  # type: ignore[misc]
            if sp_ext:
                proxy.execute(f"RELEASE SAVEPOINT {sp_ext}")
            else:
                proxy.commit()
        except Exception:
            try:
                if sp_ext:
                    proxy.execute(f"ROLLBACK TO SAVEPOINT {sp_ext}")
                    proxy.execute(f"RELEASE SAVEPOINT {sp_ext}")
                else:
                    proxy.rollback()
            except Exception:
                pass
            raise
        finally:
            rem_ext = max(0, int(getattr(_META_CONN_LOCAL, "ext_depth", 1) or 1) - 1)
            _META_CONN_LOCAL.ext_depth = rem_ext
            if rem_ext == 0:
                _META_CONN_LOCAL.ext_proxy = None
                _META_CONN_LOCAL.ext_url = None
                try:
                    proxy.close()
                except Exception:
                    pass
        return

    cur_path = str(get_meta_db_path().resolve())
    if not _use_sqlite_pool():
        conn = _open_meta_sqlite_conn(cur_path)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    cached_path = getattr(_META_CONN_LOCAL, "db_path", None)
    conn: sqlite3.Connection | None = getattr(_META_CONN_LOCAL, "conn", None)
    now_mono = time.monotonic()
    swept: list[sqlite3.Connection] = []
    with _META_CONN_LOCK:
        last_sweep = float(getattr(get_meta_conn, "_last_dead_sweep", 0.0) or 0.0)
        if now_mono - last_sweep >= 60.0:
            get_meta_conn._last_dead_sweep = now_mono
            if hasattr(get_meta_conn, "_tid_conns") and get_meta_conn._tid_conns:
                alive_now = {t.ident for t in threading.enumerate()}
                tmap = get_meta_conn._tid_conns
                for old_tid in list(tmap.keys()):
                    if old_tid not in alive_now:
                        _, old_c = tmap.pop(old_tid)
                        swept.append(old_c)
                if swept:
                    swept_ids = {id(c) for c in swept}
                    _ALL_CACHED_CONNS[:] = [(p, c) for p, c in _ALL_CACHED_CONNS if id(c) not in swept_ids]
    for sc in swept:
        try:
            sc.close()
        except Exception:
            pass
    if swept and conn is not None:
        # 周期性回收死连接后轻量推进 WAL 截断，防止 report.db-wal 长期膨胀
        try:
            if not conn.in_transaction:
                conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
        except Exception:
            pass
    # 原子校验本地缓存连接是否仍有效并注册为 in-use，防止并发 close_cached_meta_conns 跨线程关闭
    need_reopen = cached_path != cur_path or conn is None
    if not need_reopen and conn is not None:
        with _META_CONN_LOCK:
            cid_chk = id(conn)
            still_alive = any(c is conn for _, c in _ALL_CACHED_CONNS)
            if cid_chk in _PENDING_CLOSE_CONNS or not still_alive:
                _PENDING_CLOSE_CONNS.discard(cid_chk)
                need_reopen = True
            else:
                _IN_USE_CONNS.add(cid_chk)

    if need_reopen:
        if conn is not None and cached_path:
            close_cached_meta_conns(cached_path)
        # 在锁内枚举活跃线程并回收死连接，消除 TOCTOU 竞态
        dead_conns: list[sqlite3.Connection] = []
        with _META_CONN_LOCK:
            alive_tids = {t.ident for t in threading.enumerate()}
            stale_paths = {p for p, _ in _ALL_CACHED_CONNS if p != cur_path}
            if hasattr(get_meta_conn, "_tid_conns"):
                tid_map: dict[int, tuple[str, sqlite3.Connection]] = get_meta_conn._tid_conns
                for old_tid in list(tid_map.keys()):
                    if old_tid not in alive_tids:
                        _, old_c = tid_map.pop(old_tid)
                        if id(old_c) not in _IN_USE_CONNS:
                            dead_conns.append(old_c)
                if dead_conns:
                    dead_ids = {id(c) for c in dead_conns}
                    _ALL_CACHED_CONNS[:] = [(p, c) for p, c in _ALL_CACHED_CONNS if id(c) not in dead_ids]
            else:
                get_meta_conn._tid_conns = {}
        for dc in dead_conns:
            try:
                dc.close()
            except Exception:
                pass
        for sp in stale_paths:
            close_cached_meta_conns(sp)
        conn = _open_meta_sqlite_conn(cur_path)
        _META_CONN_LOCAL.db_path = cur_path
        _META_CONN_LOCAL.conn = conn
        with _META_CONN_LOCK:
            _ALL_CACHED_CONNS.append((cur_path, conn))
            get_meta_conn._tid_conns[threading.get_ident()] = (cur_path, conn)
            _IN_USE_CONNS.add(id(conn))

    depth = int(getattr(_META_CONN_LOCAL, "depth", 0) or 0) + 1
    _META_CONN_LOCAL.depth = depth
    sp_name = f"_meta_sp_{depth}" if depth > 1 else ""
    broken = False
    try:
        if sp_name:
            conn.execute(f"SAVEPOINT {sp_name}")
        yield conn
        if sp_name:
            conn.execute(f"RELEASE SAVEPOINT {sp_name}")
        else:
            conn.commit()
    except sqlite3.ProgrammingError:
        broken = True
        raise
    except Exception:
        try:
            if sp_name:
                conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                conn.execute(f"RELEASE SAVEPOINT {sp_name}")
            else:
                conn.rollback()
        except Exception:
            broken = True
        raise
    finally:
        rem_depth = max(0, int(getattr(_META_CONN_LOCAL, "depth", 1) or 1) - 1)
        _META_CONN_LOCAL.depth = rem_depth
        if broken:
            _META_CONN_LOCAL.broken = True
        if rem_depth == 0:
            cid_end = id(conn)
            should_close = False
            with _META_CONN_LOCK:
                _IN_USE_CONNS.discard(cid_end)
                if getattr(_META_CONN_LOCAL, "broken", False) or cid_end in _PENDING_CLOSE_CONNS:
                    should_close = True
                    _PENDING_CLOSE_CONNS.discard(cid_end)
                    _ALL_CACHED_CONNS[:] = [(p, c) for p, c in _ALL_CACHED_CONNS if c is not conn]
                    if hasattr(get_meta_conn, "_tid_conns"):
                        tid_cur = threading.get_ident()
                        if get_meta_conn._tid_conns.get(tid_cur, (None, None))[1] is conn:
                            get_meta_conn._tid_conns.pop(tid_cur, None)
            if should_close:
                _META_CONN_LOCAL.broken = False
                try:
                    conn.close()
                except Exception:
                    pass
                if getattr(_META_CONN_LOCAL, "conn", None) is conn:
                    _META_CONN_LOCAL.db_path = None
                    _META_CONN_LOCAL.conn = None


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, col_ddl: str) -> None:
    """幂等为老表补充新列（兼容 SQLite PRAGMA 与 PostgreSQL/MySQL information_schema）。"""
    dialect = getattr(conn, "dialect", "sqlite")
    if dialect in ("postgresql", "mysql"):
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_name = ?",
            (table,),
        ).fetchall()
        cols = {str(r[0]).lower() for r in rows}
        if column.lower() not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {col_ddl}")
        return
    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {col_ddl}")


def init_meta_db() -> None:
    """初始化 Report V3.0 元数据表结构（幂等迁移）。"""
    with get_meta_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS datasources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                config_json TEXT NOT NULL DEFAULT '{}',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS datasets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                datasource_id INTEGER,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                type TEXT NOT NULL,
                query_text TEXT NOT NULL DEFAULT '',
                params_json TEXT NOT NULL DEFAULT '[]',
                fields_json TEXT NOT NULL DEFAULT '[]',
                config_json TEXT NOT NULL DEFAULT '{}',
                realtime_json TEXT NOT NULL DEFAULT '{}',
                field_meta_json TEXT NOT NULL DEFAULT '{}',
                model_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (datasource_id) REFERENCES datasources(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'general',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dashboards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'screen',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'report_doc',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS web_sites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                scene_code TEXT NOT NULL DEFAULT 'general',
                status TEXT NOT NULL DEFAULT 'draft',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                published_at TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                deleted_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS dictionaries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                type TEXT NOT NULL DEFAULT 'static',
                datasource_id INTEGER,
                items_json TEXT NOT NULL DEFAULT '[]',
                sql_text TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (datasource_id) REFERENCES datasources(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS share_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token TEXT NOT NULL UNIQUE,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                expires_at TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL DEFAULT '',
                watermark_text TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                version_no INTEGER NOT NULL,
                name TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS scheduled_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                job_type TEXT NOT NULL DEFAULT 'snapshot',
                target_id INTEGER NOT NULL DEFAULT 0,
                dataset_code TEXT NOT NULL DEFAULT '',
                interval_minutes INTEGER NOT NULL DEFAULT 60,
                export_format TEXT NOT NULL DEFAULT 'xlsx',
                webhook_url TEXT NOT NULL DEFAULT '',
                alert_field TEXT NOT NULL DEFAULT '',
                alert_op TEXT NOT NULL DEFAULT 'gt',
                alert_threshold REAL NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT NOT NULL DEFAULT '',
                last_status TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS job_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id INTEGER NOT NULL,
                status TEXT NOT NULL,
                message TEXT NOT NULL DEFAULT '',
                artifact_file TEXT NOT NULL DEFAULT '',
                elapsed_ms REAL NOT NULL DEFAULT 0,
                ran_at TEXT NOT NULL,
                FOREIGN KEY (job_id) REFERENCES scheduled_jobs(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'viewer',
                display_name TEXT NOT NULL DEFAULT '',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS portals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                layout TEXT NOT NULL DEFAULT 'sidebar',
                nav_items_json TEXT NOT NULL DEFAULT '[]',
                description TEXT NOT NULL DEFAULT '',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                owner_id TEXT NOT NULL DEFAULT 'admin',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS geo_maps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                parent_code TEXT NOT NULL DEFAULT '',
                geojson_text TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL DEFAULT 'anonymous',
                role TEXT NOT NULL DEFAULT 'viewer',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                status_code INTEGER NOT NULL DEFAULT 200,
                summary TEXT NOT NULL DEFAULT '',
                client_ip TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS writeback_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id TEXT NOT NULL,
                table_name TEXT NOT NULL,
                pk_field TEXT NOT NULL,
                pk_value TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL,
                before_json TEXT NOT NULL DEFAULT '{}',
                after_json TEXT NOT NULL DEFAULT '{}',
                username TEXT NOT NULL DEFAULT 'anonymous',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS query_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                params_json TEXT NOT NULL DEFAULT '{}',
                is_default INTEGER NOT NULL DEFAULT 0,
                username TEXT NOT NULL DEFAULT 'anonymous',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_datasets_code ON datasets(code);
            CREATE INDEX IF NOT EXISTS idx_reports_code ON reports(code);
            CREATE INDEX IF NOT EXISTS idx_dashboards_code ON dashboards(code);
            CREATE INDEX IF NOT EXISTS idx_documents_code ON documents(code);
            CREATE INDEX IF NOT EXISTS idx_dictionaries_code ON dictionaries(code);
            CREATE INDEX IF NOT EXISTS idx_portals_code ON portals(code);
            CREATE INDEX IF NOT EXISTS idx_geo_maps_code ON geo_maps(code);
            CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_share_token ON share_links(token);
            CREATE INDEX IF NOT EXISTS idx_versions_target ON versions(target_type, target_id, version_no DESC);
            CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job_id, id DESC);
            CREATE INDEX IF NOT EXISTS idx_wb_hist_batch ON writeback_history(batch_id, id DESC);
            CREATE INDEX IF NOT EXISTS idx_query_presets_target ON query_presets(target_type, target_id, id DESC);

            CREATE TABLE IF NOT EXISTS scenes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 100,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS revoked_tokens (
                jti TEXT PRIMARY KEY,
                username TEXT NOT NULL DEFAULT '',
                expires_at INTEGER NOT NULL DEFAULT 0,
                revoked_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS resource_acls (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                resource_type TEXT NOT NULL,
                resource_id INTEGER NOT NULL,
                principal_type TEXT NOT NULL,
                principal_id TEXT NOT NULL,
                permission TEXT NOT NULL DEFAULT 'view',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_resource_acls_res ON resource_acls(resource_type, resource_id);

            CREATE TABLE IF NOT EXISTS dataset_rls_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dataset_code TEXT NOT NULL,
                role_match TEXT NOT NULL DEFAULT '*',
                field_name TEXT NOT NULL,
                operator TEXT NOT NULL DEFAULT '=',
                value_expr TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_dataset_rls_code ON dataset_rls_rules(dataset_code);

            CREATE TABLE IF NOT EXISTS embed_tickets (
                ticket TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                role TEXT NOT NULL,
                tenant_id TEXT NOT NULL DEFAULT 'default',
                target_type TEXT NOT NULL DEFAULT '',
                target_id INTEGER NOT NULL DEFAULT 0,
                params_json TEXT NOT NULL DEFAULT '{}',
                expires_at INTEGER NOT NULL,
                max_uses INTEGER NOT NULL DEFAULT 1,
                used_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS system_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS scheduler_leases (
                job_key TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                expires_at REAL NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sso_providers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider_type TEXT NOT NULL,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 0,
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS upload_files (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                storage_path TEXT NOT NULL,
                uploader TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS writeback_submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                report_id INTEGER NOT NULL DEFAULT 0,
                table_name TEXT NOT NULL,
                datasource_id INTEGER,
                payload_json TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'pending',
                submitter TEXT NOT NULL DEFAULT '',
                reviewer TEXT NOT NULL DEFAULT '',
                review_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS action_commands (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'python',
                template TEXT NOT NULL DEFAULT '',
                params_schema_json TEXT NOT NULL DEFAULT '[]',
                timeout_sec INTEGER NOT NULL DEFAULT 15,
                allow_async INTEGER NOT NULL DEFAULT 1,
                description TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS action_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_uid TEXT UNIQUE NOT NULL,
                command_code TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'sync',
                status TEXT NOT NULL DEFAULT 'running',
                params_json TEXT NOT NULL DEFAULT '{}',
                exit_code INTEGER NOT NULL DEFAULT 0,
                stdout TEXT NOT NULL DEFAULT '',
                stderr TEXT NOT NULL DEFAULT '',
                output_value TEXT NOT NULL DEFAULT '',
                duration_ms INTEGER NOT NULL DEFAULT 0,
                trigger_source TEXT NOT NULL DEFAULT '',
                operator TEXT NOT NULL DEFAULT 'system',
                created_at TEXT NOT NULL,
                finished_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS writeback_approvals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                approval_uid TEXT NOT NULL UNIQUE,
                dataset_code TEXT NOT NULL,
                table_name TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                submitter TEXT NOT NULL DEFAULT 'system',
                reviewer TEXT NOT NULL DEFAULT '',
                review_note TEXT NOT NULL DEFAULT '',
                batch_id TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                reviewed_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS tsdb_ingest_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                code TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                engine TEXT NOT NULL DEFAULT 'tdengine',
                datasource_id INTEGER NOT NULL DEFAULT 0,
                source_target TEXT NOT NULL DEFAULT '',
                tags_json TEXT NOT NULL DEFAULT '[]',
                metrics_json TEXT NOT NULL DEFAULT '[]',
                interval_ms INTEGER NOT NULL DEFAULT 2000,
                batch_size INTEGER NOT NULL DEFAULT 200,
                downsample_window TEXT NOT NULL DEFAULT '1m',
                agg_fn TEXT NOT NULL DEFAULT 'avg',
                retention_hours INTEGER NOT NULL DEFAULT 72,
                target_dataset_code TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'idle',
                total_points INTEGER NOT NULL DEFAULT 0,
                last_lag_ms REAL NOT NULL DEFAULT 0,
                last_batch_at TEXT NOT NULL DEFAULT '',
                last_error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tsdb_ingest_samples (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_code TEXT NOT NULL,
                ts TEXT NOT NULL,
                device_id TEXT NOT NULL DEFAULT '',
                metric TEXT NOT NULL DEFAULT '',
                value REAL NOT NULL DEFAULT 0,
                quality TEXT NOT NULL DEFAULT 'good',
                tags_json TEXT NOT NULL DEFAULT '{}',
                ingested_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_tsdb_samples_job_ts ON tsdb_ingest_samples(job_code, ts DESC);

            CREATE TABLE IF NOT EXISTS edge_sync_nodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_code TEXT NOT NULL UNIQUE,
                node_name TEXT NOT NULL,
                region TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'edge',
                hq_endpoint TEXT NOT NULL DEFAULT 'local://hq',
                auth_token_enc TEXT NOT NULL DEFAULT '',
                sync_tables_json TEXT NOT NULL DEFAULT '[]',
                cron_expr TEXT NOT NULL DEFAULT '*/5 * * * *',
                conflict_policy TEXT NOT NULL DEFAULT 'lww',
                batch_limit INTEGER NOT NULL DEFAULT 200,
                network_mode TEXT NOT NULL DEFAULT 'online',
                status TEXT NOT NULL DEFAULT 'online',
                last_heartbeat_at TEXT NOT NULL DEFAULT '',
                last_sync_at TEXT NOT NULL DEFAULT '',
                pending_count INTEGER NOT NULL DEFAULT 0,
                synced_total INTEGER NOT NULL DEFAULT 0,
                failed_total INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS edge_sync_outbox (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_code TEXT NOT NULL,
                batch_id TEXT NOT NULL DEFAULT '',
                table_name TEXT NOT NULL,
                op_type TEXT NOT NULL DEFAULT 'upsert',
                record_key TEXT NOT NULL,
                payload_json TEXT NOT NULL DEFAULT '{}',
                checksum TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                retry_count INTEGER NOT NULL DEFAULT 0,
                max_retries INTEGER NOT NULL DEFAULT 5,
                next_retry_at TEXT NOT NULL DEFAULT '',
                error_msg TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                synced_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_edge_outbox_node_st ON edge_sync_outbox(node_code, status, id);

            CREATE TABLE IF NOT EXISTS edge_sync_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_code TEXT NOT NULL,
                direction TEXT NOT NULL DEFAULT 'edge_to_hq',
                batch_id TEXT NOT NULL DEFAULT '',
                attempted INTEGER NOT NULL DEFAULT 0,
                synced INTEGER NOT NULL DEFAULT 0,
                conflicts INTEGER NOT NULL DEFAULT 0,
                failed INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'ok',
                elapsed_ms REAL NOT NULL DEFAULT 0,
                message TEXT NOT NULL DEFAULT '',
                ran_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS hq_synced_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_code TEXT NOT NULL,
                table_name TEXT NOT NULL,
                record_key TEXT NOT NULL,
                op_type TEXT NOT NULL DEFAULT 'upsert',
                payload_json TEXT NOT NULL DEFAULT '{}',
                checksum TEXT NOT NULL DEFAULT '',
                version INTEGER NOT NULL DEFAULT 1,
                received_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS idx_hq_records_uniq ON hq_synced_records(node_code, table_name, record_key);

            CREATE TABLE IF NOT EXISTS ai_harness_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                req_id TEXT NOT NULL UNIQUE,
                client_id TEXT NOT NULL,
                session_id TEXT NOT NULL DEFAULT '',
                prompt TEXT NOT NULL,
                steers_json TEXT NOT NULL DEFAULT '[]',
                reply TEXT NOT NULL DEFAULT '',
                reasoning TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'done',
                model TEXT NOT NULL DEFAULT '',
                mode TEXT NOT NULL DEFAULT '',
                tool_trace_json TEXT NOT NULL DEFAULT '[]',
                actions_json TEXT NOT NULL DEFAULT '[]',
                data_json TEXT NOT NULL DEFAULT '{}',
                elapsed_ms INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_hist_client_ts ON ai_harness_history(client_id, id DESC);
            """
        )

        # 为旧表幂等补齐字段
        _ensure_column(conn, "share_links", "password_hash", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "watermark_text", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "passcode", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "allow_export", "INTEGER NOT NULL DEFAULT 1")
        _ensure_column(conn, "share_links", "allow_actions", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "share_links", "max_views", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "share_links", "view_count", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "datasets", "realtime_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "datasets", "field_meta_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "datasets", "model_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "users", "tenant_id", "TEXT NOT NULL DEFAULT 'default'")
        _ensure_column(conn, "scheduled_jobs", "cron_expr", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "scheduled_jobs", "mail_to", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "scheduled_jobs", "params_json", "TEXT NOT NULL DEFAULT '{}'")
        for _tbl in ("datasources", "datasets", "reports", "dashboards", "documents", "portals", "web_sites"):
            _ensure_column(conn, _tbl, "tenant_id", "TEXT NOT NULL DEFAULT 'default'")
            _ensure_column(conn, _tbl, "owner_id", "TEXT NOT NULL DEFAULT 'admin'")
        for _soft_tbl in ("reports", "dashboards", "documents", "portals"):
            _ensure_column(conn, _soft_tbl, "deleted_at", "TEXT NOT NULL DEFAULT ''")
            _ensure_column(conn, _soft_tbl, "is_favorite", "INTEGER NOT NULL DEFAULT 0")
            _ensure_column(conn, _soft_tbl, "scene_code", "TEXT NOT NULL DEFAULT 'general'")
        _ensure_column(conn, "datasets", "scene_code", "TEXT NOT NULL DEFAULT 'general'")
    init_tsdb_cache_db()


def init_sample_business_db() -> None:
    """初始化内置业务示例库（含销售、KPI、出库、设备、转化漏斗、大区节点与预算填报表）。"""
    sample_path = get_sample_db_path()
    conn = sqlite3.connect(str(sample_path), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sales_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_no TEXT NOT NULL,
                order_date TEXT NOT NULL,
                quarter TEXT NOT NULL,
                region TEXT NOT NULL,
                category TEXT NOT NULL,
                product_name TEXT NOT NULL,
                customer TEXT NOT NULL,
                salesperson TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                amount REAL NOT NULL,
                cost REAL NOT NULL,
                profit REAL NOT NULL,
                margin_pct REAL NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS monthly_kpi (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                revenue REAL NOT NULL,
                target REAL NOT NULL,
                achieve_rate REAL NOT NULL,
                orders_count INTEGER NOT NULL,
                new_customers INTEGER NOT NULL,
                on_time_rate REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS warehouse_dispatch (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dispatch_no TEXT NOT NULL,
                dispatch_date TEXT NOT NULL,
                warehouse TEXT NOT NULL,
                customer TEXT NOT NULL,
                receiver TEXT NOT NULL,
                phone TEXT NOT NULL,
                sku_code TEXT NOT NULL,
                item_name TEXT NOT NULL,
                spec TEXT NOT NULL,
                unit TEXT NOT NULL,
                qty INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                line_total REAL NOT NULL,
                remark TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS equipment_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station TEXT NOT NULL,
                device_code TEXT NOT NULL,
                device_type TEXT NOT NULL,
                load_kw REAL NOT NULL,
                efficiency_pct REAL NOT NULL,
                temp_c REAL NOT NULL,
                uptime_hrs REAL NOT NULL,
                health_status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sales_funnel (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stage TEXT NOT NULL,
                count INTEGER NOT NULL,
                conversion_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS region_geo_nodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                region TEXT NOT NULL,
                city TEXT NOT NULL,
                lon REAL NOT NULL,
                lat REAL NOT NULL,
                revenue REAL NOT NULL,
                orders_cnt INTEGER NOT NULL,
                load_mw REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS budget_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dept TEXT NOT NULL,
                quarter TEXT NOT NULL,
                budget_amount REAL NOT NULL,
                actual_amount REAL NOT NULL,
                owner TEXT NOT NULL,
                remark TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS geo_power_sites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                site_code TEXT NOT NULL,
                site_name TEXT NOT NULL,
                province TEXT NOT NULL,
                lon REAL NOT NULL,
                lat REAL NOT NULL,
                capacity_mw REAL NOT NULL,
                load_rate REAL NOT NULL,
                status TEXT NOT NULL DEFAULT 'normal'
            );

            CREATE TABLE IF NOT EXISTS geo_corridor_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                line_code TEXT NOT NULL,
                line_name TEXT NOT NULL,
                src_city TEXT NOT NULL,
                dst_city TEXT NOT NULL,
                src_lon REAL NOT NULL,
                src_lat REAL NOT NULL,
                dst_lon REAL NOT NULL,
                dst_lat REAL NOT NULL,
                path_json TEXT NOT NULL,
                flow_mw REAL NOT NULL,
                voltage_kv INTEGER NOT NULL DEFAULT 500
            );

            CREATE TABLE IF NOT EXISTS geo_zone_polygons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                zone_code TEXT NOT NULL,
                zone_name TEXT NOT NULL,
                category TEXT NOT NULL,
                center_lon REAL NOT NULL,
                center_lat REAL NOT NULL,
                height_m REAL NOT NULL,
                load_mw REAL NOT NULL,
                polygon_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ts_power_curve (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts_time TEXT NOT NULL,
                granularity TEXT NOT NULL,
                load_mw REAL NOT NULL,
                pv_mw REAL NOT NULL,
                wind_mw REAL NOT NULL,
                plan_mw REAL NOT NULL,
                price_yuan REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_sales_region_q ON sales_orders(region, quarter);
            CREATE INDEX IF NOT EXISTS idx_sales_date ON sales_orders(order_date);
            CREATE INDEX IF NOT EXISTS idx_sales_cat ON sales_orders(category);
            """
        )

        if conn.execute("SELECT COUNT(*) FROM sales_orders").fetchone()[0] == 0:
            sales_rows = [
                ("SO-20260101", "2026-01-12", "Q1", "华东", "智能终端", "边缘算力网关 EG-400", "沪能电力科技", "林致远", 18, 4200.0, 75600.0, 48600.0, 27000.0, 35.71, "已回款"),
                ("SO-20260102", "2026-02-08", "Q1", "华东", "传感仪表", "高精度三相电表 PM-90", "苏控自动化", "林致远", 65, 1150.0, 74750.0, 46800.0, 27950.0, 37.39, "已回款"),
                ("SO-20260103", "2026-04-15", "Q2", "华东", "储能控制", "储能 BMS 主控模块", "浙电新能源", "陈嘉禾", 24, 6800.0, 163200.0, 108000.0, 55200.0, 33.82, "已回款"),
                ("SO-20260104", "2026-05-22", "Q2", "华东", "软件平台", "SCADA 监控授权包", "宁港物流集团", "陈嘉禾", 3, 38000.0, 114000.0, 29000.0, 85000.0, 74.56, "已回款"),
                ("SO-20260105", "2026-07-19", "Q3", "华东", "智能终端", "边缘算力网关 EG-400", "杭城轨交装备", "林致远", 32, 4150.0, 132800.0, 86400.0, 46400.0, 34.94, "已发货"),
                ("SO-20260106", "2026-08-28", "Q3", "华东", "传感仪表", "红外测温在线探头", "无锡精工制造", "林致远", 45, 1680.0, 75600.0, 51300.0, 24300.0, 32.14, "已回款"),
                ("SO-20260107", "2026-10-14", "Q4", "华东", "储能控制", "储能 BMS 主控模块", "常州光储电站", "陈嘉禾", 28, 6750.0, 189000.0, 126000.0, 63000.0, 33.33, "待回款"),
                ("SO-20260108", "2026-11-09", "Q4", "华东", "软件平台", "报表与大屏企业版", "沪能电力科技", "林致远", 4, 26000.0, 104000.0, 24000.0, 80000.0, 76.92, "已回款"),
                ("SO-20260201", "2026-01-20", "Q1", "华北", "传感仪表", "高精度三相电表 PM-90", "京津冀热力总公司", "赵明哲", 50, 1180.0, 59000.0, 36000.0, 23000.0, 38.98, "已回款"),
                ("SO-20260202", "2026-03-11", "Q1", "华北", "智能终端", "工业协议转换器 GT-20", "冀北风电运维", "赵明哲", 40, 2450.0, 98000.0, 66000.0, 32000.0, 32.65, "已回款"),
                ("SO-20260203", "2026-04-26", "Q2", "华北", "储能控制", "微网能量管理器 EMS", "津门智慧园区", "周静宜", 12, 9200.0, 110400.0, 79200.0, 31200.0, 28.26, "已回款"),
                ("SO-20260204", "2026-06-15", "Q2", "华北", "软件平台", "SCADA 监控授权包", "太原重工能源", "周静宜", 2, 39000.0, 78000.0, 21000.0, 57000.0, 73.08, "已发货"),
                ("SO-20260205", "2026-07-25", "Q3", "华北", "智能终端", "边缘算力网关 EG-400", "张家口绿电基地", "赵明哲", 26, 4200.0, 109200.0, 70200.0, 39000.0, 35.71, "已回款"),
                ("SO-20260206", "2026-09-10", "Q3", "华北", "传感仪表", "局部放电监测终端", "保定输变电公司", "周静宜", 15, 5400.0, 81000.0, 66000.0, 15000.0, 18.52, "待回款"),
                ("SO-20260207", "2026-10-21", "Q4", "华北", "储能控制", "微网能量管理器 EMS", "京津冀热力总公司", "赵明哲", 16, 9100.0, 145600.0, 102400.0, 43200.0, 29.67, "已回款"),
                ("SO-20260208", "2026-11-18", "Q4", "华北", "软件平台", "报表与大屏企业版", "津门智慧园区", "周静宜", 3, 28000.0, 84000.0, 19500.0, 64500.0, 76.79, "待回款"),
                ("SO-20260301", "2026-01-27", "Q1", "华南", "储能控制", "储能 BMS 主控模块", "深南电池系统", "黄启明", 20, 6850.0, 137000.0, 90000.0, 47000.0, 34.31, "已回款"),
                ("SO-20260302", "2026-02-24", "Q1", "华南", "智能终端", "边缘算力网关 EG-400", "穗港智慧水务", "黄启明", 22, 4180.0, 91960.0, 59400.0, 32560.0, 35.41, "已回款"),
                ("SO-20260303", "2026-05-06", "Q2", "华南", "传感仪表", "红外测温在线探头", "佛山陶业集团", "陆思远", 60, 1650.0, 99000.0, 71400.0, 27600.0, 27.88, "已回款"),
                ("SO-20260304", "2026-06-19", "Q2", "华南", "软件平台", "SCADA 监控授权包", "东莞智能工厂", "陆思远", 3, 37500.0, 112500.0, 28500.0, 84000.0, 74.67, "已回款"),
                ("SO-20260305", "2026-08-03", "Q3", "华南", "储能控制", "微网能量管理器 EMS", "珠海海岛微网", "黄启明", 14, 9300.0, 130200.0, 91000.0, 39200.0, 30.11, "已发货"),
                ("SO-20260306", "2026-09-17", "Q3", "华南", "智能终端", "工业协议转换器 GT-20", "南宁轨道能源", "陆思远", 35, 2400.0, 84000.0, 65100.0, 18900.0, 22.50, "已回款"),
                ("SO-20260307", "2026-10-28", "Q4", "华南", "传感仪表", "高精度三相电表 PM-90", "惠州石化园区", "黄启明", 80, 1120.0, 89600.0, 57600.0, 32000.0, 35.71, "已回款"),
                ("SO-20260308", "2026-11-22", "Q4", "华南", "储能控制", "储能 BMS 主控模块", "深南电池系统", "黄启明", 30, 6700.0, 201000.0, 138000.0, 63000.0, 31.34, "待回款"),
                ("SO-20260401", "2026-02-14", "Q1", "西南", "传感仪表", "水电站振动传感器", "川西水电开发", "唐志恒", 30, 2900.0, 87000.0, 57000.0, 30000.0, 34.48, "已回款"),
                ("SO-20260402", "2026-03-26", "Q1", "西南", "智能终端", "工业协议转换器 GT-20", "渝江智慧配网", "唐志恒", 28, 2500.0, 70000.0, 49000.0, 21000.0, 30.00, "已回款"),
                ("SO-20260403", "2026-05-14", "Q2", "西南", "软件平台", "报表与大屏企业版", "滇能调度中心", "宋雅雯", 2, 27500.0, 55000.0, 13000.0, 42000.0, 76.36, "已回款"),
                ("SO-20260404", "2026-06-27", "Q2", "西南", "储能控制", "微网能量管理器 EMS", "贵阳算力枢纽", "宋雅雯", 10, 9150.0, 91500.0, 76000.0, 15500.0, 16.94, "待回款"),
                ("SO-20260405", "2026-08-12", "Q3", "西南", "传感仪表", "水电站振动传感器", "金沙江梯级电站", "唐志恒", 42, 2850.0, 119700.0, 79800.0, 39900.0, 33.33, "已回款"),
                ("SO-20260406", "2026-09-25", "Q3", "西南", "智能终端", "边缘算力网关 EG-400", "成都高新产城", "宋雅雯", 19, 4220.0, 80180.0, 51300.0, 28880.0, 36.02, "已发货"),
                ("SO-20260407", "2026-10-30", "Q4", "西南", "储能控制", "储能 BMS 主控模块", "雅砻江光储项目", "唐志恒", 22, 6800.0, 149600.0, 101200.0, 48400.0, 32.35, "已回款"),
                ("SO-20260408", "2026-11-25", "Q4", "西南", "软件平台", "SCADA 监控授权包", "渝江智慧配网", "宋雅雯", 2, 38500.0, 77000.0, 19000.0, 58000.0, 75.32, "待回款"),
            ]
            conn.executemany(
                """
                INSERT INTO sales_orders (
                    order_no, order_date, quarter, region, category, product_name,
                    customer, salesperson, quantity, unit_price, amount, cost,
                    profit, margin_pct, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                sales_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM monthly_kpi").fetchone()[0] == 0:
            kpi_rows = [
                ("2026-01", 271600.0, 260000.0, 104.46, 38, 6, 97.4),
                ("2026-02", 253710.0, 250000.0, 101.48, 34, 5, 96.8),
                ("2026-03", 289400.0, 280000.0, 103.36, 42, 8, 98.1),
                ("2026-04", 312600.0, 300000.0, 104.20, 46, 9, 97.9),
                ("2026-05", 298500.0, 310000.0, 96.29, 41, 7, 95.6),
                ("2026-06", 346800.0, 330000.0, 105.09, 51, 11, 98.5),
                ("2026-07", 331900.0, 320000.0, 103.72, 49, 8, 97.2),
                ("2026-08", 358400.0, 350000.0, 102.40, 54, 10, 98.0),
                ("2026-09", 342100.0, 360000.0, 95.03, 48, 7, 94.8),
                ("2026-10", 424200.0, 400000.0, 106.05, 62, 13, 98.7),
                ("2026-11", 466000.0, 430000.0, 108.37, 67, 15, 99.1),
                ("2026-12", 492500.0, 460000.0, 107.07, 71, 16, 99.3),
            ]
            conn.executemany(
                "INSERT INTO monthly_kpi (month, revenue, target, achieve_rate, orders_count, new_customers, on_time_rate) VALUES (?, ?, ?, ?, ?, ?, ?)",
                kpi_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM warehouse_dispatch").fetchone()[0] == 0:
            disp_rows = [
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "EG-400-STD", "边缘算力网关 EG-400", "4G/RS485/导轨式", "台", 12, 4200.0, 50400.0, "含电源适配器"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "PM-90-PRO", "高精度三相电表 PM-90", "0.2S级/互感接入", "只", 30, 1150.0, 34500.0, "出厂检定报告随箱"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "BMS-M100", "储能 BMS 主控模块", "1500V/CAN-FD", "套", 6, 6800.0, 40800.0, "防静电木箱封装"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "IR-T20", "红外测温在线探头", "-20~200°C/IP67", "支", 20, 1680.0, 33600.0, "标配 5m 屏蔽线"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "SW-LIC-01", "SCADA 监控授权加密狗", "2000点/永久版", "个", 2, 18500.0, 37000.0, "含纸质授权证书"),
            ]
            conn.executemany(
                "INSERT INTO warehouse_dispatch (dispatch_no, dispatch_date, warehouse, customer, receiver, phone, sku_code, item_name, spec, unit, qty, unit_price, line_total, remark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                disp_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM equipment_metrics").fetchone()[0] == 0:
            eq_rows = [
                ("华东主站", "INV-101", "逆变器", 482.5, 97.8, 41.2, 4120.5, "正常"),
                ("华东主站", "PCS-102", "储能变流器", 620.0, 96.4, 44.8, 3890.0, "正常"),
                ("华北主站", "TRF-201", "主变压器", 845.2, 98.6, 58.3, 5210.2, "预警"),
                ("华北主站", "PCS-202", "储能变流器", 510.4, 95.9, 46.1, 3640.8, "正常"),
                ("华南主站", "INV-301", "逆变器", 538.9, 97.2, 43.5, 4310.0, "正常"),
                ("华南主站", "BMS-302", "电池簇控制器", 295.0, 94.1, 52.6, 2980.4, "预警"),
                ("西南主站", "TUR-401", "水轮机组", 1120.8, 93.8, 49.0, 6120.0, "正常"),
                ("西南主站", "TRF-402", "升压变压器", 968.4, 98.1, 61.7, 5780.6, "告警"),
            ]
            conn.executemany(
                "INSERT INTO equipment_metrics (station, device_code, device_type, load_kw, efficiency_pct, temp_c, uptime_hrs, health_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                eq_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM sales_funnel").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO sales_funnel (stage, count, conversion_pct) VALUES (?, ?, ?)",
                [
                    ("线索触达", 1420, 100.0), ("技术交流", 860, 60.6), ("方案报价", 490, 34.5),
                    ("商务评审", 268, 18.9), ("合同签约", 164, 11.5), ("全款回款", 138, 9.7),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM region_geo_nodes").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO region_geo_nodes (region, city, lon, lat, revenue, orders_cnt, load_mw) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    ("华东", "上海", 121.47, 31.23, 928950.0, 8, 184.5),
                    ("华北", "北京", 116.40, 39.90, 765200.0, 8, 162.0),
                    ("华南", "深圳", 114.06, 22.54, 945260.0, 8, 198.4),
                    ("西南", "成都", 104.07, 30.67, 729980.0, 8, 146.2),
                    ("华中", "武汉", 114.31, 30.59, 412000.0, 5, 112.8),
                    ("西北", "西安", 108.94, 34.34, 326000.0, 4, 94.6),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM budget_entries").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO budget_entries (dept, quarter, budget_amount, actual_amount, owner, remark) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    ("研发中心", "Q4", 480000.0, 452000.0, "王晨曦", "算力平台研发"),
                    ("华东大区", "Q4", 360000.0, 381000.0, "林致远", "电网大客户交付"),
                    ("华北大区", "Q4", 280000.0, 265000.0, "赵明哲", "冬季供热扩容"),
                    ("华南大区", "Q4", 340000.0, 356000.0, "黄启明", "储能站并网"),
                    ("西南大区", "Q4", 240000.0, 228000.0, "唐志恒", "水电巡检项目"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM geo_power_sites").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO geo_power_sites (site_code, site_name, province, lon, lat, capacity_mw, load_rate, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("ST-SH01", "上海临港储能枢纽", "上海", 121.91, 30.89, 860.0, 82.5, "normal"),
                    ("ST-NJ02", "南京江北500kV主变", "江苏", 118.78, 32.06, 720.0, 78.4, "normal"),
                    ("ST-HZ03", "杭州滨江能源站", "浙江", 120.21, 30.21, 640.0, 74.2, "normal"),
                    ("ST-BJ04", "北京通州综合能源中心", "北京", 116.66, 39.91, 910.0, 86.1, "warn"),
                    ("ST-TJ05", "天津滨海风电汇集站", "天津", 117.71, 39.01, 580.0, 69.5, "normal"),
                    ("ST-SZ06", "深圳前海超充微网", "广东", 113.89, 22.53, 820.0, 88.7, "warn"),
                    ("ST-GZ07", "广州南沙智慧电网", "广东", 113.53, 22.80, 690.0, 76.0, "normal"),
                    ("ST-CD08", "成都天府水电外送站", "四川", 104.07, 30.57, 1120.0, 91.2, "alarm"),
                    ("ST-CQ09", "重庆两江调控枢纽", "重庆", 106.55, 29.56, 750.0, 81.0, "normal"),
                    ("ST-WH10", "武汉光谷直流配网", "湖北", 114.40, 30.51, 680.0, 79.3, "normal"),
                    ("ST-XA11", "西安高新风光储站", "陕西", 108.89, 34.23, 620.0, 73.8, "normal"),
                    ("ST-LZ12", "酒泉千万千瓦风电基地", "甘肃", 98.49, 39.73, 1480.0, 84.6, "normal"),
                    ("ST-XN13", "青海格尔木光伏基地", "青海", 94.90, 36.41, 1360.0, 79.0, "normal"),
                    ("ST-UR14", "哈密直流换流站", "新疆", 93.51, 42.82, 1620.0, 87.5, "warn"),
                    ("ST-HH15", "锡林郭勒风电送出站", "内蒙古", 116.09, 43.93, 1290.0, 82.1, "normal"),
                    ("ST-SY16", "沈阳浑南热电联产", "辽宁", 123.45, 41.72, 540.0, 71.4, "normal"),
                    ("ST-HR17", "哈尔滨冰城供热枢纽", "黑龙江", 126.64, 45.75, 490.0, 77.2, "normal"),
                    ("ST-KM18", "昆明滇中绿电中心", "云南", 102.71, 25.04, 980.0, 85.4, "normal"),
                    ("ST-ZZ19", "郑州中原特高压站", "河南", 113.62, 34.75, 840.0, 83.2, "normal"),
                    ("ST-JN20", "济南齐鲁电网节点", "山东", 117.12, 36.65, 760.0, 80.1, "normal"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM geo_corridor_lines").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO geo_corridor_lines (line_code, line_name, src_city, dst_city, src_lon, src_lat, dst_lon, dst_lat, path_json, flow_mw, voltage_kv) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("LN-01", "哈密—郑州 ±800kV特高压", "哈密", "郑州", 93.51, 42.82, 113.62, 34.75, "[[93.51,42.82],[98.49,39.73],[103.83,36.06],[108.94,34.34],[113.62,34.75]]", 6420.0, 800),
                    ("LN-02", "白鹤滩—上海 清洁水电通道", "成都", "上海", 104.07, 30.57, 121.91, 30.89, "[[104.07,30.57],[106.55,29.56],[114.40,30.51],[118.78,32.06],[121.91,30.89]]", 7250.0, 800),
                    ("LN-03", "锡盟—山东 1000kV交流走廊", "锡林郭勒", "济南", 116.09, 43.93, 117.12, 36.65, "[[116.09,43.93],[116.66,39.91],[117.71,39.01],[117.12,36.65]]", 4880.0, 1000),
                    ("LN-04", "青海—河南 绿电直流工程", "格尔木", "郑州", 94.90, 36.41, 113.62, 34.75, "[[94.90,36.41],[101.78,36.62],[108.89,34.23],[113.62,34.75]]", 5640.0, 800),
                    ("LN-05", "云南—粤港澳 西电东送主干", "昆明", "深圳", 102.71, 25.04, 113.89, 22.53, "[[102.71,25.04],[108.37,22.82],[113.53,22.80],[113.89,22.53]]", 6890.0, 800),
                    ("LN-06", "酒泉—湖南 风光外送走廊", "酒泉", "武汉", 98.49, 39.73, 114.40, 30.51, "[[98.49,39.73],[103.83,36.06],[108.89,34.23],[114.40,30.51]]", 5120.0, 800),
                    ("LN-07", "京津唐 环网联络线", "北京", "天津", 116.66, 39.91, 117.71, 39.01, "[[116.66,39.91],[117.20,39.42],[117.71,39.01]]", 3210.0, 500),
                    ("LN-08", "长三角 沪宁杭环网", "南京", "杭州", 118.78, 32.06, 120.21, 30.21, "[[118.78,32.06],[120.62,31.30],[121.91,30.89],[120.21,30.21]]", 4360.0, 500),
                    ("LN-09", "东北—华北 跨区互济通道", "沈阳", "北京", 123.45, 41.72, 116.66, 39.91, "[[123.45,41.72],[120.45,40.82],[117.71,39.01],[116.66,39.91]]", 3650.0, 500),
                    ("LN-10", "川渝 1000kV特高压环网", "成都", "重庆", 104.07, 30.57, 106.55, 29.56, "[[104.07,30.57],[105.50,30.10],[106.55,29.56]]", 4120.0, 1000),
                    ("LN-11", "华中—华东 跨省直流", "武汉", "杭州", 114.40, 30.51, 120.21, 30.21, "[[114.40,30.51],[117.28,31.86],[120.21,30.21]]", 3980.0, 500),
                    ("LN-12", "黑龙江—辽宁 北电南送", "哈尔滨", "沈阳", 126.64, 45.75, 123.45, 41.72, "[[126.64,45.75],[125.32,43.82],[123.45,41.72]]", 2740.0, 500),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM geo_zone_polygons").fetchone()[0] == 0:
            def _mk_rect(lon: float, lat: float, dx: float = 0.85, dy: float = 0.62) -> str:
                ring = [
                    [round(lon - dx, 4), round(lat - dy, 4)],
                    [round(lon + dx, 4), round(lat - dy, 4)],
                    [round(lon + dx, 4), round(lat + dy, 4)],
                    [round(lon - dx, 4), round(lat + dy, 4)],
                    [round(lon - dx, 4), round(lat - dy, 4)],
                ]
                return json.dumps(ring)

            conn.executemany(
                "INSERT INTO geo_zone_polygons (zone_code, zone_name, category, center_lon, center_lat, height_m, load_mw, polygon_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("ZN-SH", "长三角零碳示范区", "零碳园区", 121.20, 31.10, 420.0, 960.0, _mk_rect(121.20, 31.10, 1.15, 0.82)),
                    ("ZN-BJ", "京津冀算力负荷片区", "算力中心", 116.55, 39.85, 380.0, 880.0, _mk_rect(116.55, 39.85, 1.10, 0.78)),
                    ("ZN-GD", "粤港澳大湾区能源圈", "综合能源", 113.70, 22.70, 460.0, 1080.0, _mk_rect(113.70, 22.70, 1.15, 0.76)),
                    ("ZN-SC", "成渝清洁能源示范带", "水电消纳", 104.90, 30.15, 340.0, 820.0, _mk_rect(104.90, 30.15, 1.25, 0.84)),
                    ("ZN-HB", "武汉都市圈配网片区", "智慧电网", 114.35, 30.55, 290.0, 690.0, _mk_rect(114.35, 30.55, 1.05, 0.75)),
                    ("ZN-SN", "关中风光储一体化片区", "新能源基地", 108.92, 34.28, 260.0, 610.0, _mk_rect(108.92, 34.28, 1.08, 0.74)),
                    ("ZN-HN", "中原特高压受端片区", "特高压枢纽", 113.65, 34.72, 310.0, 740.0, _mk_rect(113.65, 34.72, 1.05, 0.76)),
                    ("ZN-SD", "胶东海上风电并网区", "海上风电", 118.20, 36.85, 275.0, 670.0, _mk_rect(118.20, 36.85, 1.12, 0.74)),
                    ("ZN-QH", "柴达木光伏生态园区", "光伏基地", 95.20, 36.50, 510.0, 1240.0, _mk_rect(95.20, 36.50, 1.45, 0.95)),
                    ("ZN-NM", "锡林郭勒绿氢风电片区", "风光制氢", 116.10, 43.80, 440.0, 1120.0, _mk_rect(116.10, 43.80, 1.40, 0.92)),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM ts_power_curve").fetchone()[0] == 0:
            import math
            from datetime import timedelta

            now_dt = datetime.now()
            base_day = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
            ts_rows: list[tuple] = []

            # 1) 当时（当前小时及前后各 1 小时，每 5 分钟一点）
            for h_off in (-1, 0, 1):
                h_start = now_dt.replace(minute=0, second=0, microsecond=0) + timedelta(hours=h_off)
                for m in range(0, 60, 5):
                    t_str = (h_start + timedelta(minutes=m)).strftime("%Y-%m-%d %H:%M")
                    phase = (h_start.hour + m / 60.0) / 24.0 * math.pi * 2
                    load_v = round(420 + 135 * math.sin(phase - 1.2) + 18 * math.cos(m / 6.0) + h_off * 14, 1)
                    pv_v = round(max(0.0, 180 * math.sin(max(0.0, (h_start.hour + m / 60.0 - 6) / 12.0 * math.pi))), 1)
                    wind_v = round(95 + 32 * math.cos(phase + 0.5 + h_off * 0.4), 1)
                    plan_v = round(load_v * 0.98 + 8, 1)
                    price_v = round(0.42 + (0.38 if 8 <= h_start.hour <= 20 else 0.08) + 0.04 * math.sin(m / 10.0), 3)
                    ts_rows.append((t_str, "hour", load_v, pv_v, wind_v, plan_v, price_v))

            # 2) 当日（当日及前后各 2 天，共 5 天 × 24 小时）
            for d_off in (-2, -1, 0, 1, 2):
                d_start = base_day + timedelta(days=d_off)
                for hr in range(24):
                    t_str = (d_start + timedelta(hours=hr)).strftime("%Y-%m-%d %H:00")
                    load_v = round(380 + 165 * math.sin((hr - 6) / 24.0 * math.pi * 2) + 42 * math.cos(hr / 3.2) + d_off * 22, 1)
                    pv_v = round(max(0.0, 210 * math.sin((hr - 6) / 12.0 * math.pi)) if 6 <= hr <= 18 else 0.0, 1)
                    wind_v = round(88 + 38 * math.cos((hr + d_off * 2) / 4.5), 1)
                    plan_v = round(load_v + 12 * math.sin(hr / 2.8), 1)
                    price_v = round(0.35 + (0.48 if 9 <= hr <= 12 or 17 <= hr <= 21 else 0.22 if 7 <= hr <= 22 else 0.05), 3)
                    ts_rows.append((t_str, "day", load_v, pv_v, wind_v, plan_v, price_v))

            # 3) 当月（当月及前后各 1 月，每月 28 天）
            cur_ym_y, cur_ym_m = now_dt.year, now_dt.month
            for m_off in (-1, 0, 1):
                mm = cur_ym_m + m_off
                yy = cur_ym_y
                if mm <= 0:
                    mm += 12
                    yy -= 1
                elif mm > 12:
                    mm -= 12
                    yy += 1
                for dd in range(1, 29):
                    t_str = f"{yy:04d}-{mm:02d}-{dd:02d}"
                    load_v = round(460 + 85 * math.sin(dd / 4.5 + m_off) + m_off * 25, 1)
                    pv_v = round(140 + 45 * math.cos(dd / 3.8), 1)
                    wind_v = round(105 + 36 * math.sin(dd / 3.1 + 1.0), 1)
                    plan_v = round(load_v * 1.01, 1)
                    price_v = round(0.56 + 0.14 * math.sin(dd / 5.0), 3)
                    ts_rows.append((t_str, "month", load_v, pv_v, wind_v, plan_v, price_v))

            # 4) 当年（当年及前 1 年，共 2 年 × 12 月）
            for y_off in (-1, 0):
                yy = cur_ym_y + y_off
                for mm in range(1, 13):
                    t_str = f"{yy:04d}-{mm:02d}"
                    load_v = round(520 + 120 * math.sin((mm - 3) / 12.0 * math.pi * 2) + y_off * 35, 1)
                    pv_v = round(160 + 75 * math.sin((mm - 2) / 12.0 * math.pi * 2), 1)
                    wind_v = round(118 + 42 * math.cos(mm / 2.2), 1)
                    plan_v = round(load_v * 0.99 + 10, 1)
                    price_v = round(0.52 + 0.16 * math.sin((mm - 5) / 6.0 * math.pi), 3)
                    ts_rows.append((t_str, "year", load_v, pv_v, wind_v, plan_v, price_v))

            conn.executemany(
                "INSERT INTO ts_power_curve (ts_time, granularity, load_mw, pv_mw, wind_mw, plan_mw, price_yuan) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ts_rows,
            )

        conn.commit()
    finally:
        conn.close()
    # 同步初始化独立的能源行业示范数据库 energy_demo.db
    init_energy_demo_db()


def init_energy_demo_db() -> None:
    """初始化独立能源行业示范数据库（8 张高仿真业务表：电力系统/新能源微电网/城市能源互联网/多能互补零碳园区）。"""
    energy_path = get_energy_db_path()
    conn = sqlite3.connect(str(energy_path), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS power_grid_realtime (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station_name TEXT NOT NULL,
                region TEXT NOT NULL,
                voltage_kv INTEGER NOT NULL,
                active_mw REAL NOT NULL,
                reactive_mvar REAL NOT NULL,
                load_rate_pct REAL NOT NULL,
                power_factor REAL NOT NULL,
                bus_voltage_kv REAL NOT NULL,
                line_loss_pct REAL NOT NULL,
                status TEXT NOT NULL,
                sample_time TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS power_grid_monthly (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                supply_mwh REAL NOT NULL,
                peak_load_mw REAL NOT NULL,
                line_loss_pct REAL NOT NULL,
                voltage_qual_pct REAL NOT NULL,
                reliability_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS microgrid_realtime (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                zone_name TEXT NOT NULL,
                pv_kw REAL NOT NULL,
                wind_kw REAL NOT NULL,
                storage_kw REAL NOT NULL,
                soc_pct REAL NOT NULL,
                load_kw REAL NOT NULL,
                grid_tie_kw REAL NOT NULL,
                self_use_pct REAL NOT NULL,
                run_mode TEXT NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS microgrid_hourly (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hour_slot TEXT NOT NULL,
                pv_kw REAL NOT NULL,
                wind_kw REAL NOT NULL,
                load_kw REAL NOT NULL,
                storage_kw REAL NOT NULL,
                soc_pct REAL NOT NULL,
                arbitrage_yuan REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS city_energy_district (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                district TEXT NOT NULL,
                city_zone TEXT NOT NULL,
                elec_mwh REAL NOT NULL,
                heat_gj REAL NOT NULL,
                cool_mwh REAL NOT NULL,
                gas_km3 REAL NOT NULL,
                vpp_cap_mw REAL NOT NULL,
                ev_load_mw REAL NOT NULL,
                eff_score REAL NOT NULL,
                carbon_t REAL NOT NULL,
                lon REAL NOT NULL,
                lat REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS city_energy_mix (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                energy_type TEXT NOT NULL,
                supply_mwh REAL NOT NULL,
                share_pct REAL NOT NULL,
                yoy_pct REAL NOT NULL,
                cost_index REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS zero_carbon_buildings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                building_name TEXT NOT NULL,
                park_zone TEXT NOT NULL,
                pv_gen_mwh REAL NOT NULL,
                heat_pump_mwh REAL NOT NULL,
                ice_cool_mwh REAL NOT NULL,
                total_use_mwh REAL NOT NULL,
                green_ratio_pct REAL NOT NULL,
                gross_carbon_t REAL NOT NULL,
                offset_carbon_t REAL NOT NULL,
                net_carbon_t REAL NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS zero_carbon_monthly (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                total_mwh REAL NOT NULL,
                green_mwh REAL NOT NULL,
                green_ratio_pct REAL NOT NULL,
                gross_carbon_t REAL NOT NULL,
                offset_carbon_t REAL NOT NULL,
                net_carbon_t REAL NOT NULL,
                achieve_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS antarctic_microgrid_rt (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station_name TEXT NOT NULL,
                season_mode TEXT NOT NULL,
                ambient_temp_c REAL NOT NULL,
                wind_speed_ms REAL NOT NULL,
                wind_kw REAL NOT NULL,
                pv_kw REAL NOT NULL,
                hydrogen_kw REAL NOT NULL,
                diesel_kw REAL NOT NULL,
                battery_soc_pct REAL NOT NULL,
                load_kw REAL NOT NULL,
                clean_ratio_pct REAL NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS antarctic_microgrid_monthly (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                season_mode TEXT NOT NULL,
                wind_mwh REAL NOT NULL,
                pv_mwh REAL NOT NULL,
                diesel_mwh REAL NOT NULL,
                clean_ratio_pct REAL NOT NULL,
                fuel_saved_t REAL NOT NULL,
                temp_avg_c REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS qinling_station_devices (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                unit_name TEXT NOT NULL,
                subsystem TEXT NOT NULL,
                rated_kw REAL NOT NULL,
                active_kw REAL NOT NULL,
                reactive_kvar REAL NOT NULL,
                voltage_v REAL NOT NULL,
                temp_c REAL NOT NULL,
                soc_or_eff_pct REAL NOT NULL,
                run_hours REAL NOT NULL,
                alarm_level TEXT NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS qinling_station_daily (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rec_date TEXT NOT NULL,
                wind_kwh REAL NOT NULL,
                pv_kwh REAL NOT NULL,
                hydrogen_kwh REAL NOT NULL,
                diesel_kwh REAL NOT NULL,
                load_kwh REAL NOT NULL,
                waste_heat_kwh REAL NOT NULL,
                min_soc_pct REAL NOT NULL,
                min_temp_c REAL NOT NULL,
                clean_pct REAL NOT NULL
            );
            """
        )

        if conn.execute("SELECT COUNT(*) FROM power_grid_realtime").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO power_grid_realtime (station_name, region, voltage_kv, active_mw, reactive_mvar, load_rate_pct, power_factor, bus_voltage_kv, line_loss_pct, status, sample_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("浦东枢纽220kV变", "华东电网", 220, 218.5, 32.4, 84.6, 0.98, 224.2, 3.12, "预警", "2026-12-01 11:30"),
                    ("苏州园区220kV变", "华东电网", 220, 196.2, 26.8, 76.2, 0.99, 223.8, 2.84, "正常", "2026-12-01 11:30"),
                    ("杭州滨江110kV变", "华东电网", 110, 92.4, 14.1, 68.5, 0.97, 112.1, 3.45, "正常", "2026-12-01 11:30"),
                    ("京西核心220kV变", "华北电网", 220, 234.8, 38.6, 87.2, 0.96, 221.5, 3.68, "告警", "2026-12-01 11:30"),
                    ("雄安新区220kV变", "华北电网", 220, 168.0, 19.5, 64.0, 0.99, 225.0, 2.42, "正常", "2026-12-01 11:30"),
                    ("天津滨海110kV变", "华北电网", 110, 108.6, 18.2, 79.4, 0.97, 111.4, 3.55, "正常", "2026-12-01 11:30"),
                    ("深圳前海220kV变", "华南电网", 220, 226.4, 31.0, 82.8, 0.98, 224.6, 2.95, "预警", "2026-12-01 11:30"),
                    ("广州南沙220kV变", "华南电网", 220, 184.5, 24.3, 71.5, 0.98, 223.1, 3.08, "正常", "2026-12-01 11:30"),
                    ("佛山顺德110kV变", "华南电网", 110, 96.8, 15.6, 72.1, 0.97, 111.8, 3.36, "正常", "2026-12-01 11:30"),
                    ("成都天府220kV变", "西南电网", 220, 174.2, 22.8, 67.8, 0.99, 224.0, 2.76, "正常", "2026-12-01 11:30"),
                    ("重庆两江220kV变", "西南电网", 220, 188.6, 28.4, 74.9, 0.98, 222.7, 3.21, "正常", "2026-12-01 11:30"),
                    ("昆明呈贡110kV变", "西南电网", 110, 82.5, 11.4, 61.3, 0.99, 112.4, 2.65, "正常", "2026-12-01 11:30"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM power_grid_monthly").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO power_grid_monthly (month, supply_mwh, peak_load_mw, line_loss_pct, voltage_qual_pct, reliability_pct) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    ("2026-01", 128400, 1890, 3.42, 99.82, 99.985),
                    ("2026-02", 116200, 1760, 3.38, 99.85, 99.988),
                    ("2026-03", 124800, 1820, 3.25, 99.88, 99.991),
                    ("2026-04", 129500, 1865, 3.18, 99.90, 99.992),
                    ("2026-05", 136200, 1940, 3.12, 99.87, 99.989),
                    ("2026-06", 148600, 2120, 3.28, 99.81, 99.984),
                    ("2026-07", 164200, 2340, 3.46, 99.76, 99.981),
                    ("2026-08", 168500, 2395, 3.49, 99.74, 99.980),
                    ("2026-09", 146800, 2080, 3.21, 99.86, 99.989),
                    ("2026-10", 135400, 1920, 3.09, 99.91, 99.993),
                    ("2026-11", 138900, 1985, 3.04, 99.92, 99.994),
                    ("2026-12", 145600, 2090, 2.98, 99.93, 99.995),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM microgrid_realtime").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO microgrid_realtime (zone_name, pv_kw, wind_kw, storage_kw, soc_pct, load_kw, grid_tie_kw, self_use_pct, run_mode, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("临港光储微网1区", 1240.5, 380.0, -240.0, 78.4, 1320.0, -60.5, 89.2, "并网经济", "正常"),
                    ("张江科创微网2区", 860.2, 120.5, 185.0, 62.1, 1140.0, 25.7, 84.6, "削峰填谷", "正常"),
                    ("舟山海岛风光微网", 640.0, 920.8, -310.0, 84.5, 1210.0, 0.0, 96.4, "离网保电", "正常"),
                    ("崇明生态农业微网", 980.4, 410.2, -160.0, 74.2, 1080.0, -150.6, 81.5, "并网经济", "正常"),
                    ("昆山精密制造微网", 1120.0, 180.0, 320.0, 51.8, 1680.0, 60.0, 92.8, "削峰填谷", "预警"),
                    ("宁德储能示范微网", 1460.8, 260.0, -420.0, 88.6, 1280.0, -20.8, 94.1, "并网经济", "正常"),
                    ("雄安政务零碳微网", 780.5, 150.0, 110.0, 69.5, 1020.0, -20.5, 91.3, "并网经济", "正常"),
                    ("敦煌戈壁风光微网", 1820.0, 1140.0, -680.0, 91.2, 1960.0, -320.0, 76.8, "并网经济", "正常"),
                    ("大理文旅智慧微网", 540.6, 290.4, 95.0, 58.3, 910.0, -16.0, 86.5, "削峰填谷", "正常"),
                    ("三亚港口岸电微网", 920.0, 210.0, 240.0, 44.2, 1410.0, 40.0, 88.0, "离网保电", "预警"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM microgrid_hourly").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO microgrid_hourly (hour_slot, pv_kw, wind_kw, load_kw, storage_kw, soc_pct, arbitrage_yuan) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    ("00:00", 0, 580, 720, -280, 42.0, 120), ("02:00", 0, 610, 680, -320, 54.0, 145),
                    ("04:00", 0, 590, 660, -290, 66.0, 138), ("06:00", 85, 520, 790, -120, 72.0, 95),
                    ("08:00", 420, 460, 1180, 210, 68.0, 310), ("10:00", 1180, 410, 1460, 160, 62.0, 480),
                    ("12:00", 1680, 390, 1420, -420, 75.0, 260), ("14:00", 1590, 430, 1510, -340, 86.0, 290),
                    ("16:00", 980, 480, 1580, 190, 78.0, 420), ("18:00", 240, 540, 1790, 520, 61.0, 680),
                    ("20:00", 0, 620, 1620, 480, 44.0, 640), ("22:00", 0, 600, 1080, 120, 38.0, 210),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM city_energy_district").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO city_energy_district (district, city_zone, elec_mwh, heat_gj, cool_mwh, gas_km3, vpp_cap_mw, ev_load_mw, eff_score, carbon_t, lon, lat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("浦东新区", "高新产城", 4860.5, 18420.0, 1420.0, 680.5, 142.8, 96.4, 93.4, 2410.2, 121.54, 31.22),
                    ("徐汇区", "中心城区", 2940.2, 11240.0, 980.5, 420.0, 86.5, 64.2, 91.8, 1462.5, 121.43, 31.18),
                    ("黄浦区", "中心城区", 2480.0, 9680.0, 860.0, 350.2, 74.2, 52.8, 92.6, 1218.0, 121.49, 31.23),
                    ("闵行区", "高新产城", 3620.8, 14850.0, 1120.4, 540.8, 112.4, 78.6, 89.5, 1865.4, 121.38, 31.11),
                    ("嘉定区", "高新产城", 3180.4, 12600.0, 890.0, 495.0, 98.0, 84.5, 90.2, 1624.0, 121.26, 31.38),
                    ("临港新片区", "临港新区", 3420.0, 13400.0, 1040.0, 410.0, 128.6, 72.0, 95.1, 1480.6, 121.92, 30.89),
                    ("宝山区", "临港新区", 2890.6, 15200.0, 740.2, 580.4, 68.4, 48.2, 85.8, 1742.8, 121.48, 31.40),
                    ("青浦区", "临港新区", 2150.0, 8640.0, 680.0, 310.5, 62.5, 44.6, 90.8, 1086.2, 121.12, 31.15),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM city_energy_mix").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO city_energy_mix (energy_type, supply_mwh, share_pct, yoy_pct, cost_index) VALUES (?, ?, ?, ?, ?)",
                [
                    ("市政电网供电", 14820.0, 42.6, 4.2, 1.00),
                    ("本地分布式绿电", 6940.0, 19.9, 28.5, 0.72),
                    ("区域热电联产", 5680.0, 16.3, 6.8, 0.88),
                    ("天然气三联供", 3840.0, 11.0, -3.4, 1.12),
                    ("区域集中供冷", 2160.0, 6.2, 11.5, 0.85),
                    ("储能与V2G互动", 1390.0, 4.0, 64.2, 0.78),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM zero_carbon_buildings").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO zero_carbon_buildings (building_name, park_zone, pv_gen_mwh, heat_pump_mwh, ice_cool_mwh, total_use_mwh, green_ratio_pct, gross_carbon_t, offset_carbon_t, net_carbon_t, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("总部科创大厦A1", "研发总部区", 186.4, 62.0, 48.5, 240.0, 96.8, 92.4, 92.4, 0.0, "正常"),
                    ("数字研发中心A2", "研发总部区", 164.2, 58.5, 44.0, 228.0, 94.5, 88.2, 86.0, 2.2, "正常"),
                    ("国际会议展示厅A3", "研发总部区", 112.0, 41.2, 36.8, 152.0, 98.2, 58.6, 58.6, 0.0, "正常"),
                    ("精密电驱车间B1", "智能制造区", 310.5, 84.0, 62.0, 468.0, 84.2, 196.5, 168.0, 28.5, "正常"),
                    ("储能Pack产线B2", "智能制造区", 295.0, 76.5, 58.0, 442.0, 86.5, 182.0, 162.5, 19.5, "正常"),
                    ("光伏组件厂房B3", "智能制造区", 342.8, 72.0, 54.0, 410.0, 92.4, 164.2, 156.0, 8.2, "正常"),
                    ("智能立体仓储B4", "智能制造区", 224.0, 32.0, 24.0, 260.0, 95.6, 98.0, 96.5, 1.5, "正常"),
                    ("智算数据中心C1", "算力数据区", 148.0, 96.0, 128.0, 620.0, 72.4, 284.0, 212.0, 72.0, "预警"),
                    ("液冷算力机房C2", "算力数据区", 136.5, 88.0, 118.5, 540.0, 76.8, 242.5, 194.0, 48.5, "预警"),
                    ("综合能源站C3", "算力数据区", 192.0, 114.0, 92.0, 290.0, 93.1, 112.0, 108.0, 4.0, "正常"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM zero_carbon_monthly").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO zero_carbon_monthly (month, total_mwh, green_mwh, green_ratio_pct, gross_carbon_t, offset_carbon_t, net_carbon_t, achieve_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("2026-01", 3420, 2680, 78.4, 1480, 1220, 260, 82.4),
                    ("2026-02", 3180, 2560, 80.5, 1360, 1150, 210, 84.6),
                    ("2026-03", 3360, 2820, 83.9, 1420, 1245, 175, 87.7),
                    ("2026-04", 3490, 3040, 87.1, 1460, 1310, 150, 89.7),
                    ("2026-05", 3620, 3240, 89.5, 1510, 1390, 120, 92.1),
                    ("2026-06", 3840, 3490, 90.9, 1590, 1480, 110, 93.1),
                    ("2026-07", 4120, 3790, 92.0, 1680, 1585, 95, 94.3),
                    ("2026-08", 4180, 3860, 92.3, 1710, 1620, 90, 94.7),
                    ("2026-09", 3760, 3480, 92.6, 1540, 1475, 65, 95.8),
                    ("2026-10", 3580, 3360, 93.9, 1470, 1425, 45, 96.9),
                    ("2026-11", 3640, 3440, 94.5, 1490, 1460, 30, 98.0),
                    ("2026-12", 3720, 3550, 95.4, 1520, 1505, 15, 99.0),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM antarctic_microgrid_rt").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO antarctic_microgrid_rt (station_name, season_mode, ambient_temp_c, wind_speed_ms, wind_kw, pv_kw, hydrogen_kw, diesel_kw, battery_soc_pct, load_kw, clean_ratio_pct, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("极地1号站主能源舱", "极昼期", -8.4, 14.2, 168.5, 112.0, 42.0, 24.0, 86.4, 315.0, 93.1, "正常"),
                    ("极地1号站科考实验区", "极昼期", -9.1, 13.8, 124.0, 96.5, 28.0, 18.0, 82.0, 248.0, 93.2, "正常"),
                    ("极地2号站风光储微网", "过渡期", -16.5, 16.4, 182.0, 48.5, 36.0, 45.0, 74.8, 296.0, 85.6, "正常"),
                    ("极地2号站内陆出发基地", "过渡期", -21.2, 15.1, 118.4, 32.0, 24.0, 52.0, 68.5, 218.0, 77.0, "正常"),
                    ("极地3号站综合微电网", "极昼期", -2.6, 11.8, 142.0, 84.0, 22.0, 36.0, 79.2, 272.0, 87.3, "正常"),
                    ("极地4号站无人值守微网", "极夜期", -38.6, 18.5, 76.0, 0.0, 34.0, 28.0, 61.4, 128.0, 79.7, "预警"),
                    ("极地5号站高寒保电微网", "极夜期", -54.2, 9.6, 42.5, 0.0, 38.0, 46.0, 52.8, 118.0, 63.6, "预警"),
                    ("内陆高寒气象观测节点", "极夜期", -58.4, 8.2, 28.0, 0.0, 18.5, 12.0, 66.0, 54.0, 79.5, "正常"),
                ],
            )
        for _old_n, _new_n in (
            ("秦岭站", "极地1号站"),
            ("南极某站", "极地1号站"),
            ("中山站", "极地2号站"),
            ("长城站", "极地3号站"),
            ("泰山站", "极地4号站"),
            ("昆仑站", "极地5号站"),
            ("冰穹A", "内陆高寒"),
        ):
            conn.execute(
                "UPDATE antarctic_microgrid_rt SET station_name = REPLACE(station_name, ?, ?) WHERE station_name LIKE ?",
                (_old_n, _new_n, f"%{_old_n}%"),
            )

        if conn.execute("SELECT COUNT(*) FROM antarctic_microgrid_monthly").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO antarctic_microgrid_monthly (month, season_mode, wind_mwh, pv_mwh, diesel_mwh, clean_ratio_pct, fuel_saved_t, temp_avg_c) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("2026-01", "极昼期", 118.4, 96.2, 18.5, 92.1, 61.4, -4.2),
                    ("2026-02", "极昼期", 124.0, 78.5, 22.0, 90.2, 58.2, -7.8),
                    ("2026-03", "过渡期", 136.5, 42.0, 38.0, 82.4, 51.0, -14.6),
                    ("2026-04", "过渡期", 142.8, 14.2, 54.0, 74.4, 44.8, -22.5),
                    ("2026-05", "极夜期", 138.0, 0.0, 68.5, 66.8, 39.4, -31.2),
                    ("2026-06", "极夜期", 129.5, 0.0, 76.0, 63.0, 37.0, -38.4),
                    ("2026-07", "极夜期", 134.2, 0.0, 74.2, 64.4, 38.3, -41.6),
                    ("2026-08", "极夜期", 141.0, 2.4, 69.0, 67.5, 41.0, -39.2),
                    ("2026-09", "过渡期", 148.6, 26.8, 48.5, 78.3, 50.2, -28.4),
                    ("2026-10", "过渡期", 139.2, 58.4, 32.0, 86.1, 56.5, -18.1),
                    ("2026-11", "极昼期", 126.4, 88.6, 21.0, 91.1, 61.5, -9.5),
                    ("2026-12", "极昼期", 121.0, 102.4, 16.5, 93.1, 64.0, -5.1),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM qinling_station_devices").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO qinling_station_devices (unit_name, subsystem, rated_kw, active_kw, reactive_kvar, voltage_v, temp_c, soc_or_eff_pct, run_hours, alarm_level, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("1#抗寒风机(100kW)", "风力发电", 100.0, 86.4, 11.2, 402.5, -14.2, 96.4, 4820.5, "无", "正常"),
                    ("2#抗寒风机(100kW)", "风力发电", 100.0, 82.1, 10.6, 401.8, -14.8, 95.8, 4760.0, "无", "正常"),
                    ("主楼立面光伏阵", "光伏发电", 75.0, 62.5, 4.2, 399.4, -10.5, 97.2, 3120.0, "无", "正常"),
                    ("南坡屋顶光伏阵", "光伏发电", 65.0, 49.5, 3.8, 398.9, -11.2, 96.8, 3080.5, "无", "正常"),
                    ("氢燃料电池子系统", "氢电储能", 60.0, 42.0, 2.4, 400.2, 54.6, 91.5, 2180.0, "无", "正常"),
                    ("磷酸铁锂电池簇A", "氢电储能", 150.0, -28.0, 1.5, 768.0, 18.4, 88.2, 5420.0, "无", "正常"),
                    ("磷酸铁锂电池簇B", "氢电储能", 150.0, -24.5, 1.2, 766.5, 17.8, 84.6, 5390.0, "无", "正常"),
                    ("1#极地柴发(余热回收)", "柴发备用", 120.0, 24.0, 6.8, 400.0, 78.5, 89.4, 1240.0, "提示", "正常"),
                    ("科考综合实验楼负荷", "科考负荷", 180.0, 152.0, 21.5, 398.2, 21.0, 94.2, 8640.0, "无", "正常"),
                    ("采暖与海水淡化负荷", "科考负荷", 160.0, 142.0, 18.4, 397.6, 19.5, 92.8, 8640.0, "预警", "预警"),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM qinling_station_daily").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO qinling_station_daily (rec_date, wind_kwh, pv_kwh, hydrogen_kwh, diesel_kwh, load_kwh, waste_heat_kwh, min_soc_pct, min_temp_c, clean_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("11-18", 2980, 1680, 620, 410, 5420, 1180, 74.2, -16.8, 92.8),
                    ("11-19", 3120, 1740, 580, 380, 5510, 1140, 76.5, -15.4, 93.5),
                    ("11-20", 2640, 1520, 740, 520, 5380, 1290, 71.0, -18.9, 90.4),
                    ("11-21", 3340, 1810, 540, 310, 5620, 1080, 79.4, -14.2, 94.8),
                    ("11-22", 3480, 1890, 510, 280, 5710, 1020, 81.2, -12.6, 95.4),
                    ("11-23", 2890, 1620, 660, 460, 5490, 1220, 73.8, -17.5, 91.8),
                    ("11-24", 2420, 1380, 820, 640, 5260, 1380, 67.4, -21.4, 87.8),
                    ("11-25", 2760, 1590, 690, 480, 5440, 1240, 72.1, -18.2, 91.3),
                    ("11-26", 3210, 1780, 560, 340, 5580, 1110, 78.0, -14.8, 94.2),
                    ("11-27", 3560, 1940, 490, 260, 5790, 990, 82.6, -11.5, 95.8),
                    ("11-28", 3390, 1860, 520, 290, 5680, 1040, 80.5, -12.9, 95.2),
                    ("11-29", 3080, 1720, 610, 390, 5540, 1160, 75.9, -15.6, 93.3),
                    ("11-30", 3280, 1820, 550, 320, 5640, 1090, 78.8, -13.8, 94.6),
                    ("12-01", 3420, 1910, 520, 285, 5720, 1050, 81.4, -12.1, 95.3),
                ],
            )

        conn.commit()
    finally:
        conn.close()
