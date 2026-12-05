"""v18.0 受控后端动作引擎：支持预注册指令的阻塞(sync)/非阻塞(async)执行、参数化数据库值修改与 Web 消息/SSE 站内实时广播。"""

from __future__ import annotations

import json
import os
from pathlib import Path
import queue
import re
import secrets
import shlex
import sqlite3
import subprocess
import threading
import time
from collections import deque
from typing import Any

import httpx

from backend.db import get_meta_conn, get_sample_db_path, now_iso
from backend.services.datasource_service import validate_api_url_ssrf
from backend.services.formula_engine import FormulaEvaluator

_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]{0,63}$")
_SLEEP_DIRECTIVE_RE = re.compile(r"^\s*#@sleep_ms\s*:\s*(\d{1,5})\s*$", re.MULTILINE)


class WebMessageHub:
    """进程内线程安全站内 Web 消息广播中心（供大屏 SSE 实时接收指令回执与业务通知）。"""

    def __init__(self, max_history: int = 100) -> None:
        self._lock = threading.Lock()
        self._history: deque[dict[str, Any]] = deque(maxlen=max_history)
        self._subscribers: list[queue.Queue[dict[str, Any]]] = []

    def publish(self, msg: dict[str, Any]) -> dict[str, Any]:
        item = {
            "id": msg.get("id") or f"msg_{secrets.token_hex(4)}",
            "channel": msg.get("channel") or "broadcast",
            "title": str(msg.get("title") or "系统消息"),
            "content": str(msg.get("content") or ""),
            "level": str(msg.get("level") or "info"),
            "source": str(msg.get("source") or ""),
            "payload": msg.get("payload") if isinstance(msg.get("payload"), dict) else {},
            "ts": msg.get("ts") or now_iso(),
        }
        with self._lock:
            self._history.append(item)
            dead: list[queue.Queue[dict[str, Any]]] = []
            for q in self._subscribers:
                try:
                    q.put_nowait(item)
                except queue.Full:
                    dead.append(q)
            for dq in dead:
                if dq in self._subscribers:
                    self._subscribers.remove(dq)
        return item

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=64)
        with self._lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def recent(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._history)[-max(1, min(limit, 100)) :]


web_message_hub = WebMessageHub()


def _write_audit(action: str, target_type: str, target_id: str, detail: str, operator: str = "system") -> None:
    try:
        from backend.db import enqueue_audit_log
        from backend.services.auth_service import get_current_user_ctx

        ctx = get_current_user_ctx()
        enqueue_audit_log(
            operator or ctx.get("username") or "system",
            str(ctx.get("role") or "system"),
            str(ctx.get("tenant_id") or "default"),
            "ACTION",
            f"/api/actions/{target_type}/{target_id}",
            200,
            f"[{action}] {detail[:460]}",
            "local",
            now_iso(),
        )
    except Exception:
        pass


# =========================================================================
# 1. 受控指令注册表 CRUD
# =========================================================================

def list_action_commands(*, only_enabled: bool = False) -> list[dict[str, Any]]:
    sql = "SELECT * FROM action_commands"
    if only_enabled:
        sql += " WHERE enabled = 1"
    sql += " ORDER BY id ASC"
    with get_meta_conn() as conn:
        rows = conn.execute(sql).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        try:
            d["params_schema"] = json.loads(d.get("params_schema_json") or "[]")
        except Exception:
            d["params_schema"] = []
        d["enabled"] = bool(d.get("enabled", 1))
        d["allow_async"] = bool(d.get("allow_async", 1))
        out.append(d)
    return out


def get_action_command(code: str) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM action_commands WHERE code = ?", (code.strip(),)).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        d["params_schema"] = json.loads(d.get("params_schema_json") or "[]")
    except Exception:
        d["params_schema"] = []
    d["enabled"] = bool(d.get("enabled", 1))
    d["allow_async"] = bool(d.get("allow_async", 1))
    return d


def upsert_action_command(data: dict[str, Any], *, cmd_id: int | None = None) -> dict[str, Any]:
    code = str(data.get("code") or "").strip()
    if not _IDENT_RE.fullmatch(code):
        raise ValueError("指令编码必须为字母/数字/下划线且以字母或下划线开头")
    name = str(data.get("name") or code).strip()
    kind = str(data.get("kind") or "python").strip().lower()
    if kind not in ("python", "http", "sql", "shell"):
        raise ValueError(f"不支持的指令类型: {kind}")
    template = str(data.get("template") or "")
    params_schema = data.get("params_schema") if isinstance(data.get("params_schema"), list) else []
    timeout_sec = max(1, min(120, int(data.get("timeout_sec") or 15)))
    allow_async = 1 if data.get("allow_async", True) else 0
    enabled = 1 if data.get("enabled", True) else 0
    desc = str(data.get("description") or "").strip()
    ts = now_iso()

    with get_meta_conn() as conn:
        if cmd_id:
            conn.execute(
                """
                UPDATE action_commands
                SET code=?, name=?, kind=?, template=?, params_schema_json=?, timeout_sec=?, allow_async=?, description=?, enabled=?, updated_at=?
                WHERE id=?
                """,
                (code, name, kind, template, json.dumps(params_schema, ensure_ascii=False), timeout_sec, allow_async, desc, enabled, ts, cmd_id),
            )
        else:
            conn.execute(
                """
                INSERT INTO action_commands (code, name, kind, template, params_schema_json, timeout_sec, allow_async, description, enabled, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (code, name, kind, template, json.dumps(params_schema, ensure_ascii=False), timeout_sec, allow_async, desc, enabled, ts, ts),
            )
    res = get_action_command(code)
    assert res is not None
    return res


def delete_action_command(cmd_id: int) -> bool:
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM action_commands WHERE id = ?", (cmd_id,))
        return cur.rowcount > 0


def list_action_jobs(limit: int = 40) -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM action_jobs ORDER BY id DESC LIMIT ?", (max(1, min(limit, 200)),)).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        try:
            d["params"] = json.loads(d.get("params_json") or "{}")
        except Exception:
            d["params"] = {}
        out.append(d)
    return out


def get_action_job(job_uid: str) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM action_jobs WHERE job_uid = ?", (job_uid.strip(),)).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        d["params"] = json.loads(d.get("params_json") or "{}")
    except Exception:
        d["params"] = {}
    return d


# =========================================================================
# 2. 受控指令执行器（支持 sync 阻塞 / async 非阻塞）
# =========================================================================

def _render_simple_tpl(tpl: str, params: dict[str, Any]) -> str:
    def _sub(m: re.Match[str]) -> str:
        key = m.group(1).strip()
        val = params.get(key, "")
        return "" if val is None else str(val)

    return re.sub(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}", _sub, tpl)


def _run_command_core(cmd: dict[str, Any], params: dict[str, Any]) -> tuple[int, str, str, str]:
    """执行单个已注册受控指令，返回 (exit_code, stdout, stderr, output_value)。"""
    kind = str(cmd.get("kind") or "python").lower()
    tpl = str(cmd.get("template") or "")
    timeout_sec = max(1, min(120, int(cmd.get("timeout_sec") or 15)))

    if kind == "python":
        # 允许通过注释指令 #@sleep_ms:800 模拟异步耗时（上限 3000ms，不阻塞沙箱单步预算）
        m_sleep = _SLEEP_DIRECTIVE_RE.search(tpl)
        if m_sleep:
            ms = min(3000, max(0, int(m_sleep.group(1))))
            if ms > 0:
                time.sleep(ms / 1000.0)
            tpl_exec = _SLEEP_DIRECTIVE_RE.sub("", tpl).strip()
        else:
            tpl_exec = tpl.strip()

        eng = FormulaEvaluator(lambda _r, _c: "", py_params=dict(params or {}))
        res = eng._eval_python_formula(tpl_exec, extra_vars=dict(params or {}))
        out_str = json.dumps(res, ensure_ascii=False) if isinstance(res, (dict, list)) else ("" if res is None else str(res))
        return 0, out_str, "", out_str

    if kind == "http":
        rendered = _render_simple_tpl(tpl, params).strip()
        try:
            spec = json.loads(rendered) if rendered.startswith("{") else {"method": "POST", "url": rendered, "json": params}
        except Exception:
            spec = {"method": "POST", "url": rendered, "json": params}
        url = str(spec.get("url") or "").strip()
        validate_api_url_ssrf(url)
        method = str(spec.get("method") or "POST").upper()
        headers = spec.get("headers") if isinstance(spec.get("headers"), dict) else {}
        body_json = spec.get("json")
        with httpx.Client(timeout=float(timeout_sec)) as client:
            resp = client.request(method, url, headers=headers, json=body_json)
            txt = resp.text[:4000]
            return (0 if resp.status_code < 400 else 1), f"HTTP {resp.status_code}: {txt}", ("" if resp.status_code < 400 else txt), txt

    if kind == "sql":
        sql_txt = tpl.strip()
        if ";" in sql_txt.rstrip(";"):
            raise ValueError("受控 SQL 指令禁止多语句执行")
        cleaned_sql = re.sub(r"/\*[\s\S]*?\*/", " ", sql_txt)
        cleaned_sql = re.sub(r"--[^\r\n]*", " ", cleaned_sql).strip()
        sql_no_str = re.sub(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"", "''", cleaned_sql)
        if re.search(r"\b(ATTACH|DETACH|PRAGMA|DROP|VACUUM|ALTER|CREATE|REINDEX|REPLACE)\b", sql_no_str, re.IGNORECASE):
            raise ValueError("受控 SQL 指令禁止执行 DDL / ATTACH / PRAGMA / DROP / VACUUM 等高危语句")
        if re.match(r"^WITH\b", sql_no_str, re.IGNORECASE) and re.search(r"\b(DELETE|UPDATE|INSERT)\b", sql_no_str, re.IGNORECASE):
            raise ValueError("受控 SQL 指令禁止使用 WITH CTE 执行写回/删除语句")
        if re.search(r"\b(DELETE|UPDATE)\b", sql_no_str, re.IGNORECASE) and not re.search(r"\bWHERE\b", sql_no_str, re.IGNORECASE):
            raise ValueError("受控 SQL 指令禁止无 WHERE 条件的全表 DELETE 或 UPDATE")
        conn = sqlite3.connect(str(get_sample_db_path()), timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            cur = conn.execute(sql_txt, params)
            is_readonly_q = bool(re.match(r"^(SELECT|WITH)\b", cleaned_sql, re.IGNORECASE)) and not re.search(
                r"\b(INSERT|UPDATE|DELETE)\b", cleaned_sql, re.IGNORECASE
            )
            if is_readonly_q:
                rows = [dict(r) for r in cur.fetchall()[:100]]
                txt = json.dumps(rows, ensure_ascii=False)
                return 0, txt, "", txt
            conn.commit()
            msg = f"SQL 执行成功，影响 {cur.rowcount} 行"
            return 0, msg, "", str(cur.rowcount)
        finally:
            conn.close()

    if kind == "shell":
        if os.environ.get("REPORT_ALLOW_SHELL_COMMANDS", "").strip() != "1":
            raise PermissionError("出于安全默认策略，系统 Shell 指令未启用（需设置环境变量 REPORT_ALLOW_SHELL_COMMANDS=1）")
        rendered = _render_simple_tpl(tpl, params).strip()
        argv = shlex.split(rendered)
        if not argv:
            raise ValueError("Shell 指令模板为空")
        proc = subprocess.run(argv, shell=False, capture_output=True, text=True, timeout=timeout_sec)
        stdout = (proc.stdout or "")[:4000]
        stderr = (proc.stderr or "")[:2000]
        return int(proc.returncode), stdout, stderr, stdout.strip()

    raise ValueError(f"未知指令类型: {kind}")


def execute_action_command(
    command_code: str,
    params: dict[str, Any] | None = None,
    *,
    mode: str = "sync",
    trigger_source: str = "",
    operator: str = "system",
) -> dict[str, Any]:
    """执行预注册受控指令：支持 sync（阻塞等待结果）与 async（非阻塞后台执行+轮询/SSE回执）。"""
    cmd = get_action_command(command_code)
    if not cmd:
        raise ValueError(f"未找到受控指令: {command_code}")
    if not cmd.get("enabled"):
        raise PermissionError(f"受控指令「{cmd['name']}」已禁用")
    run_mode = "async" if str(mode or "sync").lower() == "async" else "sync"
    if run_mode == "async" and not cmd.get("allow_async"):
        run_mode = "sync"

    safe_params = dict(params or {})
    job_uid = f"job_{secrets.token_hex(5)}"
    ts = now_iso()

    with get_meta_conn() as conn:
        conn.execute(
            """
            INSERT INTO action_jobs (job_uid, command_code, mode, status, params_json, trigger_source, operator, created_at)
            VALUES (?, ?, ?, 'running', ?, ?, ?, ?)
            """,
            (job_uid, cmd["code"], run_mode, json.dumps(safe_params, ensure_ascii=False), trigger_source[:120], operator or "system", ts),
        )

    def _finish_job(status: str, exit_code: int, stdout: str, stderr: str, output_value: str, duration_ms: int) -> None:
        fin_ts = now_iso()
        with get_meta_conn() as conn:
            conn.execute(
                """
                UPDATE action_jobs
                SET status=?, exit_code=?, stdout=?, stderr=?, output_value=?, duration_ms=?, finished_at=?
                WHERE job_uid=?
                """,
                (status, exit_code, stdout[:8000], stderr[:4000], output_value[:4000], duration_ms, fin_ts, job_uid),
            )
        _write_audit("action.exec_command", "action_command", cmd["code"], f"mode={run_mode} status={status} ms={duration_ms}", operator)

    def _worker(publish_done: bool = False) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            exit_code, stdout, stderr, out_val = _run_command_core(cmd, safe_params)
            dur = int((time.perf_counter() - t0) * 1000)
            st = "success" if exit_code == 0 else "failed"
            _finish_job(st, exit_code, stdout, stderr, out_val, dur)
            if publish_done:
                web_message_hub.publish({
                    "channel": "broadcast",
                    "title": f"异步指令完成 · {cmd['name']}",
                    "content": stdout[:240] or f"退出码 {exit_code}",
                    "level": "ok" if exit_code == 0 else "danger",
                    "source": trigger_source or cmd["code"],
                    "payload": {"job_uid": job_uid, "command_code": cmd["code"], "status": st, "output_value": out_val},
                })
            return {
                "ok": exit_code == 0,
                "job_uid": job_uid,
                "command_code": cmd["code"],
                "mode": run_mode,
                "status": st,
                "exit_code": exit_code,
                "stdout": stdout,
                "stderr": stderr,
                "output_value": out_val,
                "duration_ms": dur,
            }
        except subprocess.TimeoutExpired:
            dur = int((time.perf_counter() - t0) * 1000)
            err = f"指令执行超时 ({cmd['timeout_sec']}s)"
            _finish_job("timeout", -1, "", err, "", dur)
            return {"ok": False, "job_uid": job_uid, "command_code": cmd["code"], "mode": run_mode, "status": "timeout", "exit_code": -1, "stdout": "", "stderr": err, "output_value": "", "duration_ms": dur}
        except Exception as exc:
            dur = int((time.perf_counter() - t0) * 1000)
            err = f"{type(exc).__name__}: {exc}"
            _finish_job("failed", 1, "", err, "", dur)
            if publish_done:
                web_message_hub.publish({
                    "channel": "broadcast",
                    "title": f"异步指令失败 · {cmd['name']}",
                    "content": err[:240],
                    "level": "danger",
                    "source": trigger_source or cmd["code"],
                    "payload": {"job_uid": job_uid, "command_code": cmd["code"], "status": "failed"},
                })
            return {"ok": False, "job_uid": job_uid, "command_code": cmd["code"], "mode": run_mode, "status": "failed", "exit_code": 1, "stdout": "", "stderr": err, "output_value": "", "duration_ms": dur}

    if run_mode == "async":
        import contextvars as _cv
        t = threading.Thread(target=_cv.copy_context().run, args=(_worker,), kwargs={"publish_done": True}, daemon=True)
        t.start()
        return {
            "ok": True,
            "job_uid": job_uid,
            "command_code": cmd["code"],
            "mode": "async",
            "status": "running",
            "stdout": f"已提交后台非阻塞任务 {job_uid}",
            "stderr": "",
            "output_value": "",
            "duration_ms": 0,
        }

    return _worker(publish_done=False)


# =========================================================================
# 3. 受控参数化数据库值修改（防 SQL 注入 + 禁止无 WHERE 全表修改）
# =========================================================================

def execute_db_mutate(
    table_name: str,
    set_values: dict[str, Any],
    where_values: dict[str, Any] | None = None,
    *,
    datasource_id: int | None = None,
    mode: str = "update",
    operator: str = "system",
) -> dict[str, Any]:
    """安全参数化修改数据库值（仅支持合法表名/列名，update 强制 WHERE 条件，全程写入审计日志）。"""
    tbl = str(table_name or "").strip()
    if not _IDENT_RE.fullmatch(tbl):
        raise ValueError(f"非法表名: {tbl}")
    if not isinstance(set_values, dict) or not set_values:
        raise ValueError("set_values 不能为空")
    op_mode = str(mode or "update").strip().lower()
    if op_mode not in ("update", "insert"):
        raise ValueError(f"不支持的写库模式: {op_mode}")

    for col in set_values.keys():
        if not _IDENT_RE.fullmatch(str(col)):
            raise ValueError(f"非法更新列名: {col}")

    wh = dict(where_values or {})
    if op_mode == "update":
        if not wh:
            raise ValueError("安全拦截：UPDATE 操作必须提供 WHERE 条件，禁止全表更新")
        for col in wh.keys():
            if not _IDENT_RE.fullmatch(str(col)):
                raise ValueError(f"非法条件列名: {col}")

    db_path = str(get_sample_db_path())
    if datasource_id:
        with get_meta_conn() as mconn:
            ds_row = mconn.execute("SELECT type, config_json FROM datasources WHERE id = ?", (int(datasource_id),)).fetchone()
        if ds_row and ds_row["type"] == "sqlite":
            cfg = json.loads(ds_row["config_json"] or "{}")
            if cfg.get("path"):
                db_path = str(cfg["path"])
    from backend.services.datasource_service import _is_meta_db_file
    if _is_meta_db_file(Path(db_path)):
        raise ValueError("安全拦截：禁止通过受控写库修改系统主元数据库 (report.db)")

    conn = sqlite3.connect(db_path, timeout=10)
    try:
        exists = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (tbl,)).fetchone()
        if not exists:
            raise ValueError(f"目标数据表不存在: {tbl}")

        if op_mode == "update":
            set_clause = ", ".join(f'"{k}" = ?' for k in set_values.keys())
            where_clause = " AND ".join(f'"{k}" = ?' for k in wh.keys())
            sql = f'UPDATE "{tbl}" SET {set_clause} WHERE {where_clause}'
            bind = list(set_values.values()) + list(wh.values())
            cur = conn.execute(sql, bind)
            conn.commit()
            affected = int(cur.rowcount)
        else:
            cols_sql = ", ".join(f'"{k}"' for k in set_values.keys())
            phs = ", ".join("?" for _ in set_values)
            sql = f'INSERT INTO "{tbl}" ({cols_sql}) VALUES ({phs})'
            cur = conn.execute(sql, list(set_values.values()))
            conn.commit()
            affected = int(cur.rowcount)
    finally:
        conn.close()

    _write_audit(
        "action.db_mutate",
        "table",
        tbl,
        f"mode={op_mode} set={json.dumps(set_values, ensure_ascii=False)[:180]} where={json.dumps(wh, ensure_ascii=False)[:120]} affected={affected}",
        operator,
    )
    return {"ok": True, "table_name": tbl, "mode": op_mode, "affected_rows": affected}


# =========================================================================
# 4. Web 消息发送（站内实时广播 / Webhook SSRF 校验回调 / 轻量通知）
# =========================================================================

def send_web_message(
    *,
    channel: str = "broadcast",
    target: str = "",
    title: str = "大屏联动消息",
    content: str = "",
    level: str = "info",
    payload: dict[str, Any] | None = None,
    source: str = "",
    operator: str = "system",
) -> dict[str, Any]:
    """发送 Web 消息：支持站内 SSE 实时广播与 SSRF 防护后的 Webhook HTTP 推送。"""
    ch = str(channel or "broadcast").strip().lower()
    extra = dict(payload or {})

    if ch == "webhook":
        url = str(target or "").strip()
        if not url:
            raise ValueError("Webhook 模式必须提供目标 URL")
        validate_api_url_ssrf(url)
        body = {
            "event": "screen.web_message",
            "title": title,
            "content": content,
            "level": level,
            "source": source,
            "payload": extra,
            "ts": now_iso(),
        }
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(url, json=body)
            resp.raise_for_status()
        _write_audit("action.web_message", "webhook", url[:120], f"{title}: {content[:160]}", operator)
        return {"ok": True, "channel": "webhook", "status_code": resp.status_code, "title": title, "content": content}

    msg = web_message_hub.publish({
        "channel": ch,
        "title": title,
        "content": content,
        "level": level,
        "source": source,
        "payload": extra,
    })
    _write_audit("action.web_message", ch, source or "screen", f"{title}: {content[:160]}", operator)
    return {"ok": True, "channel": ch, "message": msg}


# =========================================================================
# 5. v18.1 分享链接只读权限校验 + 按原刷新路径安全反向回写与审计回滚
# =========================================================================

_FROM_TABLE_RE = re.compile(
    r'\bFROM\s+(?:["`\[]?[a-zA-Z_][a-zA-Z0-9_]*["`\]]?\.)?["`\[]?([a-zA-Z_][a-zA-Z0-9_]*)["`\]]?',
    re.IGNORECASE,
)
_COMPLEX_SQL_RE = re.compile(r"\b(JOIN|UNION|GROUP\s+BY)\b", re.IGNORECASE)


def assert_share_actions_allowed(share_token: str | None) -> None:
    """若请求携带外链分享令牌，则必须显式开启 allow_actions=1 才允许写库或执行受控指令。"""
    tok = str(share_token or "").strip()
    if not tok:
        return
    with get_meta_conn() as conn:
        row = conn.execute("SELECT expires_at, allow_actions FROM share_links WHERE token = ?", (tok,)).fetchone()
    if not row:
        raise PermissionError("分享链接已失效或已吊销，禁止执行写库与受控指令")
    if row["expires_at"] and row["expires_at"] < now_iso():
        raise PermissionError("分享链接已过期，禁止执行写库与受控指令")
    allow_act = int(row["allow_actions"] or 0) if "allow_actions" in row.keys() else 0
    if not allow_act:
        raise PermissionError("当前只读分享链接未开启写库与后台指令执行权限")


def assert_action_role_allowed(
    user: dict[str, Any] | None,
    *,
    allowed_roles: tuple[str, ...] = ("admin", "designer", "dba", "operator"),
) -> None:
    """RBAC 角色守卫：禁止只读 viewer 账号执行写库、回滚、审批或后台受控指令。"""
    role = str((user or {}).get("role") or "viewer").strip().lower()
    if role not in allowed_roles:
        raise PermissionError(f"当前角色 ({role}) 无权执行写库、回滚或受控指令操作")


def _invalidate_dataset_cache_by_table(dataset_code: str = "", table_name: str = "") -> int:
    """按受影响数据集及引用目标物理表的关联数据集精准失效缓存，避免全站缓存击穿。"""
    from backend.services.cache_service import query_cache

    codes: set[str] = set()
    if dataset_code:
        codes.add(str(dataset_code).strip())
    tbl = str(table_name or "").strip().lower()
    if tbl:
        try:
            with get_meta_conn() as conn:
                rows = conn.execute("SELECT code, query_text FROM datasets").fetchall()
            for r in rows:
                qt = str(r["query_text"] or "").lower()
                if re.search(rf"\b{re.escape(tbl)}\b", qt):
                    codes.add(str(r["code"]).strip())
        except Exception:
            pass
    if not codes:
        return query_cache.invalidate_prefix()
    cleared = 0
    for c in codes:
        cleared += query_cache.invalidate_prefix(f"ds:{c}:")
    return cleared


def _open_writeback_sqlite_path(datasource_row: dict[str, Any] | None) -> str:
    """解析数据集对应的 SQLite 物理文件路径（严禁指向系统主元数据库 report.db）。"""
    from backend.services.datasource_service import _is_meta_db_file
    db_path = str(get_sample_db_path())
    if datasource_row and str(datasource_row.get("type") or "").lower() == "sqlite":
        try:
            cfg = json.loads(datasource_row.get("config_json") or "{}")
            if cfg.get("path"):
                db_path = str(cfg["path"])
        except Exception:
            pass
    if _is_meta_db_file(Path(db_path)):
        raise ValueError("安全拦截：禁止将系统主元数据库 (report.db) 作为大屏回写目标库")
    return db_path


def _inspect_table_schema(datasource_row: dict[str, Any] | None, table_name: str) -> tuple[list[str], str]:
    """探测目标数据源中物理表的真实列清单与主键列。"""
    from backend.services.datasource_service import EXTERNAL_SQL_TYPES, _resolve_env_placeholders, ext_conn_pool

    src_type = str((datasource_row or {}).get("type") or "sqlite").lower()
    if datasource_row and src_type in EXTERNAL_SQL_TYPES:
        src_cfg = _resolve_env_placeholders(json.loads(datasource_row.get("config_json") or "{}"))
        pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, src_cfg)
        healthy = True
        try:
            cur = econn.cursor()
            ph = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
            cur.execute(f"SELECT column_name FROM information_schema.columns WHERE table_name = {ph}", (table_name,))
            cols = [str(r[0]) for r in cur.fetchall()]
            cur.close()
            if not cols:
                raise ValueError(f"目标外部数据表不存在或无列信息: {table_name}")
            pk = "id" if "id" in cols else cols[0]
            return cols, pk
        except Exception:
            healthy = False
            raise
        finally:
            ext_conn_pool.release(pool_key, econn, protocol, driver_name, healthy=healthy)

    db_path = _open_writeback_sqlite_path(datasource_row)
    conn = sqlite3.connect(db_path, timeout=10)
    try:
        exists = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table_name,)).fetchone()
        if not exists:
            raise ValueError(f"目标数据表不存在: {table_name}")
        info_rows = conn.execute(f'PRAGMA table_info("{table_name}")').fetchall()
        cols = [str(r[1]) for r in info_rows]
        pk = ""
        for r in info_rows:
            if int(r[5] or 0) == 1:
                pk = str(r[1])
                break
        if not pk and "id" in cols:
            pk = "id"
        return cols, pk
    finally:
        conn.close()


def resolve_dataset_writeback_target(
    dataset_code: str,
    *,
    table_override: str = "",
    pk_override: str = "",
) -> dict[str, Any]:
    """按数据集原刷新路径自动溯源出源数据源、物理表名、主键列与真实列清单。"""
    code = str(dataset_code or "").strip()
    if not code:
        raise ValueError("缺少 dataset_code")
    with get_meta_conn() as mconn:
        ds_row = mconn.execute("SELECT * FROM datasets WHERE code = ?", (code,)).fetchone()
        if not ds_row:
            raise ValueError(f"数据集 '{code}' 不存在")
        ds_dict = dict(ds_row)
        source_dict: dict[str, Any] | None = None
        if ds_dict.get("datasource_id"):
            sr = mconn.execute("SELECT * FROM datasources WHERE id = ?", (int(ds_dict["datasource_id"]),)).fetchone()
            if sr:
                source_dict = dict(sr)

    ds_type = str(ds_dict.get("type") or "sql").lower()
    src_type = str((source_dict or {}).get("type") or "sqlite").lower()
    query_text = str(ds_dict.get("query_text") or "").strip()
    tbl = str(table_override or "").strip()
    pk_ov = str(pk_override or "").strip()

    if not tbl:
        if ds_type != "sql":
            return {
                "ok": True,
                "dataset_code": code,
                "datasource_id": ds_dict.get("datasource_id"),
                "datasource_type": src_type,
                "table_name": "",
                "pk_field": pk_ov,
                "columns": [],
                "auto_writable": False,
                "reason": f"非 SQL 数据集（{ds_type}）不支持自动溯源，请显式指定目标表",
            }
        if _COMPLEX_SQL_RE.search(query_text):
            return {
                "ok": True,
                "dataset_code": code,
                "datasource_id": ds_dict.get("datasource_id"),
                "datasource_type": src_type,
                "table_name": "",
                "pk_field": pk_ov,
                "columns": [],
                "auto_writable": False,
                "reason": "检测到聚合/多表 JOIN/UNION 查询，为保障安全禁止自动猜表，请显式指定目标物理表与定位键",
            }
        m = _FROM_TABLE_RE.search(query_text)
        if not m:
            return {
                "ok": True,
                "dataset_code": code,
                "datasource_id": ds_dict.get("datasource_id"),
                "datasource_type": src_type,
                "table_name": "",
                "pk_field": pk_ov,
                "columns": [],
                "auto_writable": False,
                "reason": "无法从 SQL 中解析源物理表，请显式指定目标表名",
            }
        tbl = m.group(1).strip()

    if not _IDENT_RE.fullmatch(tbl):
        raise ValueError(f"非法目标表名: {tbl}")

    cols, auto_pk = _inspect_table_schema(source_dict, tbl)
    final_pk = pk_ov if pk_ov else auto_pk
    if final_pk:
        pk_parts = [p.strip() for p in final_pk.split(",") if p.strip()]
        for part in pk_parts:
            if part not in cols:
                raise ValueError(f"定位键列 '{part}' 不存在于表 '{tbl}'")

    return {
        "ok": True,
        "dataset_code": code,
        "datasource_id": ds_dict.get("datasource_id"),
        "datasource_type": src_type,
        "table_name": tbl,
        "pk_field": final_pk,
        "columns": cols,
        "auto_writable": True,
        "reason": "",
        "_source_row": source_dict,
    }


def execute_dataset_writeback(
    dataset_code: str,
    updates: list[dict[str, Any]],
    *,
    table_override: str = "",
    pk_override: str = "",
    allowed_fields: list[str] | None = None,
    min_val: float | None = None,
    max_val: float | None = None,
    reason: str = "",
    dashboard_id: int | None = None,
    widget_id: str = "",
    widget_type: str = "",
    mode: str = "update",
    require_approval: bool = False,
    operator: str = "system",
) -> dict[str, Any]:
    """按数据集原刷新路径执行单点/批量更新、行内新增或提交审批队列，记录前后值快照、审计日志、精准清缓存并实时广播。"""
    from backend.services.datasource_service import EXTERNAL_SQL_TYPES, _resolve_env_placeholders, ext_conn_pool

    if not isinstance(updates, list) or not updates:
        raise ValueError("updates 不能为空")
    if len(updates) > 2000:
        raise ValueError("单次批量回写最多允许 2000 个数据点")
    op_mode = str(mode or "update").strip().lower()
    if op_mode not in ("update", "insert"):
        raise ValueError(f"不支持的回写模式: {op_mode}")

    meta = resolve_dataset_writeback_target(dataset_code, table_override=table_override, pk_override=pk_override)
    if not meta.get("auto_writable") or not meta.get("table_name"):
        raise ValueError(meta.get("reason") or "无法确定回写目标物理表")

    tbl = str(meta["table_name"])
    cols_set = set(meta["columns"])
    default_pk = str(meta.get("pk_field") or "")
    source_dict = meta.get("_source_row")
    ds_id = meta.get("datasource_id")
    src_type = str((source_dict or {}).get("type") or "sqlite").lower()
    allow_set = {str(f).strip() for f in (allowed_fields or []) if str(f).strip()}

    # 若启用「审批后落库」模式：校验通过后写入待审批队列，不直接写业务库
    if require_approval:
        approval_uid = f"apv_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
        saved_payload = {
            "dataset_code": dataset_code,
            "updates": updates,
            "table_override": table_override,
            "pk_override": pk_override,
            "allowed_fields": list(allow_set),
            "min_val": min_val,
            "max_val": max_val,
            "reason": reason,
            "dashboard_id": dashboard_id,
            "widget_id": widget_id,
            "widget_type": widget_type,
            "mode": op_mode,
        }
        summary = f"[{op_mode.upper()}] {tbl} 共 {len(updates)} 项"
        ts = now_iso()
        with get_meta_conn() as mconn:
            mconn.execute(
                """
                INSERT INTO writeback_approvals (
                    approval_uid, dataset_code, table_name, payload_json, summary, reason, status, submitter, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
                """,
                (approval_uid, dataset_code, tbl, json.dumps(saved_payload, ensure_ascii=False), summary, reason[:300], operator or "system", ts),
            )
        _write_audit("screen.writeback_submit_approval", "dataset", f"{dataset_code}->{tbl}", f"uid={approval_uid} {summary} reason={reason[:80]}", operator)
        web_message_hub.publish({
            "channel": "broadcast",
            "title": f"待审批数据变更 · {tbl}",
            "content": f"{operator} 提交了 {len(updates)} 项变更待管理员审核（{approval_uid}）",
            "level": "info",
            "source": widget_id or dataset_code,
            "payload": {"approval_uid": approval_uid, "table_name": tbl},
        })
        return {
            "ok": True,
            "pending_approval": True,
            "approval_uid": approval_uid,
            "dataset_code": dataset_code,
            "table_name": tbl,
            "updated_items": len(updates),
            "affected_rows": 0,
            "diffs": [],
            "reason": reason,
        }

    # 行内新增记录模式 (mode="insert")
    if op_mode == "insert":
        from backend.services.datasource_service import EXTERNAL_SQL_TYPES
        if source_dict and str(source_dict.get("type") or "").lower() in EXTERNAL_SQL_TYPES:
            raise ValueError("当前外部 SQL 数据源的行内新增请使用标准表单填报接口，禁止降级写入本地示例库")
        batch_id = f"swb_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
        insert_rows: list[dict[str, Any]] = []
        for idx, item in enumerate(updates):
            vals = item.get("values") if isinstance(item, dict) and isinstance(item.get("values"), dict) else item
            if not isinstance(vals, dict) or not vals:
                raise ValueError(f"第 {idx + 1} 条新增记录不能为空")
            clean_row: dict[str, Any] = {}
            for k, v in vals.items():
                sk = str(k).strip()
                if not _IDENT_RE.fullmatch(sk) or sk not in cols_set:
                    raise ValueError(f"非法新增列名: {sk}")
                clean_row[sk] = v
            insert_rows.append(clean_row)

        db_path = _open_writeback_sqlite_path(source_dict)
        conn = sqlite3.connect(db_path, timeout=10)
        hist_entries: list[tuple[str, str, str, str, str, str, str]] = []
        diffs: list[dict[str, Any]] = []
        total_affected = 0
        try:
            # 自动为未在前端表单中展示的 NOT NULL 且无默认值的列补齐安全零值，防止行内新增被隐藏列拦截
            info_rows = conn.execute(f'PRAGMA table_info("{tbl}")').fetchall()
            notnull_defaults: dict[str, Any] = {}
            for r_info in info_rows:
                c_name, c_type, c_notnull, c_dflt, c_pk = str(r_info[1]), str(r_info[2] or "").upper(), int(r_info[3] or 0), r_info[4], int(r_info[5] or 0)
                if c_notnull and c_dflt is None and not c_pk:
                    notnull_defaults[c_name] = 0 if any(t in c_type for t in ("INT", "REAL", "NUM", "DEC", "FLOAT", "DOUBLE")) else ""
            for row_dict in insert_rows:
                for req_col, fb_val in notnull_defaults.items():
                    if req_col not in row_dict:
                        row_dict[req_col] = fb_val
                cols_sql = ", ".join(f'"{k}"' for k in row_dict.keys())
                phs = ", ".join("?" for _ in row_dict)
                cur = conn.execute(f'INSERT INTO "{tbl}" ({cols_sql}) VALUES ({phs})', list(row_dict.values()))
                total_affected += int(cur.rowcount or 1)
                pk_f = default_pk if default_pk and default_pk in row_dict else (default_pk or "rowid")
                pk_v = row_dict.get(pk_f, cur.lastrowid)
                diffs.append({"where": {pk_f: pk_v}, "field": "INSERT", "before": None, "after": row_dict, "affected": 1})
                hist_entries.append((
                    batch_id, tbl, pk_f, str(pk_v), "insert", "{}", json.dumps(row_dict, ensure_ascii=False, default=str),
                ))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

        ts = now_iso()
        with get_meta_conn() as mconn:
            for b_id, t_name, pk_f, pk_v, op_t, bef_j, aft_j in hist_entries:
                mconn.execute(
                    "INSERT INTO writeback_history (batch_id, table_name, pk_field, pk_value, action, before_json, after_json, username, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (b_id, t_name, pk_f, pk_v, op_t, bef_j, aft_j, operator or "system", ts),
                )
        _write_audit("screen.data_writeback", "dataset", f"{dataset_code}->{tbl}", f"batch={batch_id} mode=insert affected={total_affected} reason={reason[:80]}", operator)
        _invalidate_dataset_cache_by_table(dataset_code=dataset_code, table_name=tbl)
        try:
            from backend.services.realtime_service import realtime_hub
            realtime_hub.publish_by_table(tbl, datasource_id=ds_id, reason="screen_writeback_insert")
        except Exception:
            pass
        return {
            "ok": True,
            "batch_id": batch_id,
            "dataset_code": dataset_code,
            "datasource_id": ds_id,
            "table_name": tbl,
            "updated_items": len(diffs),
            "affected_rows": total_affected,
            "diffs": diffs,
            "reason": reason,
        }

    normalized_ops: list[dict[str, Any]] = []
    for idx, item in enumerate(updates):
        if not isinstance(item, dict):
            raise ValueError(f"第 {idx + 1} 条更新项格式错误")
        field = str(item.get("field") or "").strip()
        if not _IDENT_RE.fullmatch(field):
            raise ValueError(f"非法修改列名: {field}")
        if field not in cols_set:
            raise ValueError(f"列 '{field}' 不存在于源表 '{tbl}'")
        if allow_set and field not in allow_set:
            raise ValueError(f"列 '{field}' 不在允许修改白名单内")

        val = item.get("value")
        if min_val is not None or max_val is not None:
            try:
                num_v = float(val)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"列 '{field}' 要求数值，收到: {val}") from exc
            if min_val is not None and num_v < float(min_val):
                raise ValueError(f"列 '{field}' 数值 {num_v} 低于下限 {min_val}")
            if max_val is not None and num_v > float(max_val):
                raise ValueError(f"列 '{field}' 数值 {num_v} 超过上限 {max_val}")

        where_keys = item.get("where_keys")
        pk_field_used = ""
        pk_val_used: Any = None
        if isinstance(where_keys, dict) and where_keys:
            wh_clean: dict[str, Any] = {}
            for wk, wv in where_keys.items():
                sk = str(wk).strip()
                if not _IDENT_RE.fullmatch(sk) or sk not in cols_set:
                    raise ValueError(f"非法定位条件列: {sk}")
                if wv is None or str(wv) == "":
                    raise ValueError(f"定位条件列 '{sk}' 不能为空")
                wh_clean[sk] = wv
            if len(wh_clean) == 1:
                only_k, only_v = next(iter(wh_clean.items()))
                pk_field_used = only_k
                pk_val_used = only_v
            else:
                pk_field_used = "__where__"
                pk_val_used = json.dumps(wh_clean, ensure_ascii=False, sort_keys=True)
        else:
            pk_f = str(item.get("pk_field") or default_pk).strip()
            pk_v = item.get("pk_value")
            if not pk_f or not _IDENT_RE.fullmatch(pk_f) or pk_f not in cols_set:
                raise ValueError(f"安全拦截：第 {idx + 1} 条更新缺少合法定位键（WHERE 条件）")
            if pk_v is None or str(pk_v) == "":
                raise ValueError(f"安全拦截：第 {idx + 1} 条更新定位键值不能为空")
            wh_clean = {pk_f: pk_v}
            pk_field_used = pk_f
            pk_val_used = pk_v

        normalized_ops.append({
            "field": field,
            "value": val,
            "where": wh_clean,
            "pk_field": pk_field_used,
            "pk_value": pk_val_used,
        })

    batch_id = f"swb_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
    diffs: list[dict[str, Any]] = []
    hist_entries: list[tuple[str, str, str, str, str, str, str]] = []
    total_affected = 0

    # 按相同定位键（where）合并同一行的多列更新，横表一次改 96/1440 点仅执行 1 条多列 UPDATE
    grouped_rows: list[dict[str, Any]] = []
    group_idx_map: dict[str, int] = {}
    for op in normalized_ops:
        gkey = json.dumps(op["where"], ensure_ascii=False, sort_keys=True, default=str)
        if gkey not in group_idx_map:
            group_idx_map[gkey] = len(grouped_rows)
            grouped_rows.append({
                "where": op["where"],
                "pk_field": op["pk_field"],
                "pk_value": op["pk_value"],
                "fields": {},
            })
        grouped_rows[group_idx_map[gkey]]["fields"][op["field"]] = op["value"]

    if source_dict and src_type in EXTERNAL_SQL_TYPES:
        src_cfg = _resolve_env_placeholders(json.loads(source_dict.get("config_json") or "{}"))
        pool_key, econn, protocol, driver_name = ext_conn_pool.acquire(src_type, src_cfg)
        ph = "?" if (protocol in ("duckdb", "dm") or (protocol == "mssql" and driver_name == "pyodbc")) else "%s"
        healthy = True
        try:
            cur = econn.cursor()
            for grp in grouped_rows:
                f_names = list(grp["fields"].keys())
                f_vals = [grp["fields"][fn] for fn in f_names]
                wh = grp["where"]
                wh_sql = " AND ".join(f'"{k}" = {ph}' for k in wh.keys())
                wh_vals = list(wh.values())
                sel_cols = ", ".join(f'"{fn}"' for fn in f_names)
                cur.execute(f'SELECT {sel_cols} FROM "{tbl}" WHERE {wh_sql} LIMIT 1', tuple(wh_vals))
                before_row = cur.fetchone()
                before_map = {fn: (before_row[i] if before_row else None) for i, fn in enumerate(f_names)}
                set_sql = ", ".join(f'"{fn}" = {ph}' for fn in f_names)
                cur.execute(f'UPDATE "{tbl}" SET {set_sql} WHERE {wh_sql}', tuple(f_vals + wh_vals))
                aff = int(cur.rowcount or 0)
                total_affected += aff
                for fn in f_names:
                    diffs.append({"where": wh, "field": fn, "before": before_map[fn], "after": grp["fields"][fn], "affected": aff})
                hist_entries.append((
                    batch_id,
                    tbl,
                    grp["pk_field"],
                    str(grp["pk_value"]),
                    "update",
                    json.dumps(before_map, ensure_ascii=False, default=str),
                    json.dumps(grp["fields"], ensure_ascii=False, default=str),
                ))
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
        db_path = _open_writeback_sqlite_path(source_dict)
        conn = sqlite3.connect(db_path, timeout=10)
        try:
            for grp in grouped_rows:
                f_names = list(grp["fields"].keys())
                f_vals = [grp["fields"][fn] for fn in f_names]
                wh = grp["where"]
                wh_sql = " AND ".join(f'"{k}" = ?' for k in wh.keys())
                wh_vals = list(wh.values())
                sel_cols = ", ".join(f'"{fn}"' for fn in f_names)
                before_row = conn.execute(f'SELECT {sel_cols} FROM "{tbl}" WHERE {wh_sql} LIMIT 1', wh_vals).fetchone()
                before_map = {fn: (before_row[i] if before_row else None) for i, fn in enumerate(f_names)}
                set_sql = ", ".join(f'"{fn}" = ?' for fn in f_names)
                cur = conn.execute(f'UPDATE "{tbl}" SET {set_sql} WHERE {wh_sql}', f_vals + wh_vals)
                aff = int(cur.rowcount or 0)
                total_affected += aff
                for fn in f_names:
                    diffs.append({"where": wh, "field": fn, "before": before_map[fn], "after": grp["fields"][fn], "affected": aff})
                hist_entries.append((
                    batch_id,
                    tbl,
                    grp["pk_field"],
                    str(grp["pk_value"]),
                    "update",
                    json.dumps(before_map, ensure_ascii=False, default=str),
                    json.dumps(grp["fields"], ensure_ascii=False, default=str),
                ))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # 写入 writeback_history 供一键撤销回滚与审计追踪
    ts = now_iso()
    with get_meta_conn() as mconn:
        for b_id, t_name, pk_f, pk_v, op_t, bef_j, aft_j in hist_entries:
            mconn.execute(
                """
                INSERT INTO writeback_history (batch_id, table_name, pk_field, pk_value, action, before_json, after_json, username, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (b_id, t_name, pk_f, pk_v, op_t, bef_j, aft_j, operator or "system", ts),
            )

    summary_parts = [f"{d['field']}:{d['before']}->{d['after']}" for d in diffs[:4]]
    if len(diffs) > 4:
        summary_parts.append(f"...共{len(diffs)}项")
    audit_detail = (
        f"batch={batch_id} dash={dashboard_id or ''} widget={widget_id}({widget_type}) "
        f"affected={total_affected} reason={reason[:80]} changes=[{', '.join(summary_parts)}]"
    )
    _write_audit("screen.data_writeback", "dataset", f"{dataset_code}->{tbl}", audit_detail, operator)

    # 精准失效受影响数据集与关联表缓存 + 实时广播
    _invalidate_dataset_cache_by_table(dataset_code=dataset_code, table_name=tbl)
    try:
        from backend.services.realtime_service import realtime_hub
        realtime_hub.publish_by_table(tbl, datasource_id=ds_id, reason="screen_writeback")
    except Exception:
        pass
    try:
        from backend.services.edge_sync_service import bridge_writeback_to_edge_nodes
        bridge_writeback_to_edge_nodes(tbl, batch_id, diffs)
    except Exception:
        pass
    web_message_hub.publish({
        "channel": "broadcast",
        "title": f"数据回写审计 · {tbl}",
        "content": f"{operator} 修改 {len(diffs)} 项（影响 {total_affected} 行）：{', '.join(summary_parts)}",
        "level": "ok",
        "source": widget_id or dataset_code,
        "payload": {"batch_id": batch_id, "table_name": tbl, "dataset_code": dataset_code, "affected_rows": total_affected},
    })

    return {
        "ok": True,
        "batch_id": batch_id,
        "dataset_code": dataset_code,
        "datasource_id": ds_id,
        "table_name": tbl,
        "updated_items": len(diffs),
        "affected_rows": total_affected,
        "diffs": diffs,
        "reason": reason,
    }


def list_dataset_writeback_audits(limit: int = 50) -> list[dict[str, Any]]:
    """按批次聚合返回最近数据回写审计记录（含前后值 Diff），供运维中心追溯与一键撤销。"""
    lim = max(1, min(int(limit or 50), 200))
    with get_meta_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM writeback_history ORDER BY id DESC LIMIT ?",
            (lim * 8,),
        ).fetchall()
    grouped: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for r in rows:
        d = dict(r)
        bid = str(d.get("batch_id") or "")
        if bid not in grouped:
            if len(order) >= lim:
                continue
            order.append(bid)
            grouped[bid] = {
                "batch_id": bid,
                "table_name": d.get("table_name") or "",
                "username": d.get("username") or "system",
                "created_at": d.get("created_at") or "",
                "count": 0,
                "items": [],
            }
        try:
            bef = json.loads(d.get("before_json") or "{}")
        except Exception:
            bef = {}
        try:
            aft = json.loads(d.get("after_json") or "{}")
        except Exception:
            aft = {}
        grouped[bid]["count"] += 1
        grouped[bid]["items"].append({
            "id": d.get("id"),
            "pk_field": d.get("pk_field"),
            "pk_value": d.get("pk_value"),
            "op_type": d.get("action") or d.get("op_type") or "update",
            "before": bef,
            "after": aft,
        })
    return [grouped[b] for b in order]


def rollback_dataset_writeback(
    batch_id: str,
    *,
    datasource_id: int | None = None,
    operator: str = "system",
) -> dict[str, Any]:
    """按批次号一键撤销数据回写（兼容常规单主键与 __where__ 复合维键），恢复修改前快照并记录审计。"""
    from backend.services.cache_service import query_cache
    from backend.services.datasource_service import rollback_writeback_batch

    bid = str(batch_id or "").strip()
    if not bid:
        raise ValueError("缺少 batch_id")
    with get_meta_conn() as mconn:
        rows = mconn.execute(
            "SELECT * FROM writeback_history WHERE batch_id = ? ORDER BY id DESC",
            (bid,),
        ).fetchall()
    if not rows:
        raise ValueError(f"未找到可撤销的回写批次: {bid}")

    has_compound = any(str(r["pk_field"]) == "__where__" for r in rows)
    if not has_compound:
        res = rollback_writeback_batch(bid, datasource_id=datasource_id)
        _write_audit("screen.data_writeback_rollback", "writeback_batch", bid, f"rolled_back={res.get('rolled_back', 0)}", operator)
        return {"ok": True, **res}

    # 复合维键 (__where__) 批次恢复
    source_dict: dict[str, Any] | None = None
    if datasource_id:
        with get_meta_conn() as mconn:
            sr = mconn.execute("SELECT * FROM datasources WHERE id = ?", (int(datasource_id),)).fetchone()
            if sr:
                source_dict = dict(sr)
    db_path = _open_writeback_sqlite_path(source_dict)
    conn = sqlite3.connect(db_path, timeout=10)
    rolled = 0
    touched_tables: set[str] = set()
    try:
        for r in rows:
            tbl = str(r["table_name"])
            if not _IDENT_RE.fullmatch(tbl):
                continue
            bef = json.loads(r["before_json"] or "{}")
            if not isinstance(bef, dict) or not bef:
                continue
            pk_f = str(r["pk_field"])
            if pk_f == "__where__":
                wh = json.loads(r["pk_value"] or "{}")
            else:
                wh = {pk_f: r["pk_value"]}
            if not wh:
                continue
            set_sql = ", ".join(f'"{k}" = ?' for k in bef.keys() if _IDENT_RE.fullmatch(str(k)))
            wh_sql = " AND ".join(f'"{k}" = ?' for k in wh.keys() if _IDENT_RE.fullmatch(str(k)))
            if not set_sql or not wh_sql:
                continue
            conn.execute(f'UPDATE "{tbl}" SET {set_sql} WHERE {wh_sql}', list(bef.values()) + list(wh.values()))
            rolled += 1
            touched_tables.add(tbl)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    with get_meta_conn() as mconn:
        mconn.execute("DELETE FROM writeback_history WHERE batch_id = ?", (bid,))

    for tb in touched_tables:
        _invalidate_dataset_cache_by_table(table_name=tb)
    try:
        from backend.services.realtime_service import realtime_hub
        for tb in touched_tables:
            realtime_hub.publish_by_table(tb, datasource_id=datasource_id, reason="screen_writeback_rollback")
    except Exception:
        pass
    _write_audit("screen.data_writeback_rollback", "writeback_batch", bid, f"rolled_back={rolled} tables={sorted(touched_tables)}", operator)
    return {"ok": True, "batch_id": bid, "rolled_back": rolled, "tables": sorted(touched_tables)}


# =========================================================================
# 6. v18.2 回写审批队列管理 & 大屏调用报表 =PY() 模型测算引擎
# =========================================================================

def list_writeback_approvals(status: str = "", limit: int = 50) -> list[dict[str, Any]]:
    """查询待审批/已处理的数据回写申请列表。"""
    lim = max(1, min(int(limit or 50), 200))
    st = str(status or "").strip().lower()
    with get_meta_conn() as conn:
        if st:
            rows = conn.execute(
                "SELECT * FROM writeback_approvals WHERE status = ? ORDER BY id DESC LIMIT ?",
                (st, lim),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM writeback_approvals ORDER BY id DESC LIMIT ?",
                (lim,),
            ).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        try:
            d["payload"] = json.loads(d.get("payload_json") or "{}")
        except Exception:
            d["payload"] = {}
        out.append(d)
    return out


def review_writeback_approval(
    approval_uid: str,
    *,
    approve: bool,
    reviewer: str = "admin",
    review_note: str = "",
) -> dict[str, Any]:
    """审批通过（执行真实落库与审计）或驳回待审批的数据回写申请。"""
    uid = str(approval_uid or "").strip()
    if not uid:
        raise ValueError("缺少 approval_uid")
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM writeback_approvals WHERE approval_uid = ?", (uid,)).fetchone()
    if not row:
        raise ValueError(f"审批单不存在: {uid}")
    if row["status"] != "pending":
        raise ValueError(f"审批单 {uid} 已处理（当前状态: {row['status']}）")

    ts = now_iso()
    if not approve:
        with get_meta_conn() as conn:
            cur = conn.execute(
                "UPDATE writeback_approvals SET status='rejected', reviewer=?, review_note=?, reviewed_at=? WHERE approval_uid=? AND status='pending'",
                (reviewer or "admin", review_note[:300], ts, uid),
            )
            if (cur.rowcount or 0) != 1:
                raise ValueError(f"审批单 {uid} 已被其他请求处理")
        _write_audit("screen.writeback_reject", "writeback_approval", uid, f"note={review_note[:120]}", reviewer)
        return {"ok": True, "approval_uid": uid, "status": "rejected"}

    # 原子 CAS 抢占 pending 状态，彻底防止双击并发重复落库
    with get_meta_conn() as conn:
        cur = conn.execute(
            "UPDATE writeback_approvals SET status='approving', reviewer=?, review_note=?, reviewed_at=? WHERE approval_uid=? AND status='pending'",
            (reviewer or "admin", review_note[:300], ts, uid),
        )
        if (cur.rowcount or 0) != 1:
            raise ValueError(f"审批单 {uid} 已被其他请求处理")

    try:
        payload = json.loads(row["payload_json"] or "{}")
        res = execute_dataset_writeback(
            payload.get("dataset_code") or row["dataset_code"],
            payload.get("updates") or [],
            table_override=payload.get("table_override") or "",
            pk_override=payload.get("pk_override") or "",
            allowed_fields=payload.get("allowed_fields") or None,
            min_val=payload.get("min_val"),
            max_val=payload.get("max_val"),
            reason=f"[审批通过:{uid}] {payload.get('reason') or review_note}".strip(),
            dashboard_id=payload.get("dashboard_id"),
            widget_id=payload.get("widget_id") or "",
            widget_type=payload.get("widget_type") or "",
            mode=payload.get("mode") or "update",
            require_approval=False,
            operator=reviewer or "admin",
        )
    except Exception:
        with get_meta_conn() as conn:
            conn.execute("UPDATE writeback_approvals SET status='pending' WHERE approval_uid=? AND status='approving'", (uid,))
        raise
    with get_meta_conn() as conn:
        conn.execute(
            "UPDATE writeback_approvals SET status='approved', reviewer=?, review_note=?, batch_id=?, reviewed_at=? WHERE approval_uid=?",
            (reviewer or "admin", review_note[:300], str(res.get("batch_id") or ""), ts, uid),
        )
    _write_audit("screen.writeback_approve", "writeback_approval", uid, f"batch={res.get('batch_id')} affected={res.get('affected_rows')}", reviewer)
    return {"ok": True, "approval_uid": uid, "status": "approved", "writeback": res}


def _a1_to_rc(a1: str) -> tuple[int, int] | None:
    m = re.fullmatch(r"\s*([A-Za-z]{1,3})(\d{1,5})\s*", str(a1 or ""))
    if not m:
        return None
    col_str, row_str = m.group(1).upper(), int(m.group(2))
    col_idx = 0
    for ch in col_str:
        col_idx = col_idx * 26 + (ord(ch) - ord("A") + 1)
    return row_str - 1, col_idx - 1


def execute_call_report_py(
    report_id: int,
    params: dict[str, Any] | None = None,
    *,
    target_cells: list[str] | None = None,
    sheet_index: int = 0,
    operator: str = "system",
) -> dict[str, Any]:
    """将大屏状态变量作为多变量传入指定含 =PY() 的报表进行实时测算，提取目标单元格值回填大屏。"""
    from backend.services.report_engine import render_report

    t0 = time.perf_counter()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT id, name, config_json FROM reports WHERE id = ?", (int(report_id),)).fetchone()
    if not row:
        raise ValueError(f"报表 #{report_id} 不存在")
    cfg = json.loads(row["config_json"] or "{}")
    rendered = render_report(cfg, runtime_params=dict(params or {}))
    sheets = rendered.get("sheets") or []
    if not sheets:
        raise ValueError("报表无可用工作表")
    s_idx = max(0, min(int(sheet_index or 0), len(sheets) - 1))
    sheet = sheets[s_idx]
    cells_map = sheet.get("cells") or {}

    req_cells = [str(c).strip().upper() for c in (target_cells or []) if str(c).strip()]
    out_cells: dict[str, Any] = {}
    if req_cells:
        for a1 in req_cells:
            rc = _a1_to_rc(a1)
            if not rc:
                continue
            cell = cells_map.get(f"{rc[0]},{rc[1]}") or {}
            out_cells[a1] = cell.get("raw") if "raw" in cell else cell.get("value")
    else:
        # 未指定单元格时自动收集所有含 =PY 公式的单元格结果
        orig_cells = ((cfg.get("sheets") or [{}])[s_idx].get("cells") or {})
        for k, v in orig_cells.items():
            raw_v = str((v or {}).get("value") or "").strip().upper()
            if raw_v.startswith("=PY"):
                rc_parts = k.split(",")
                if len(rc_parts) == 2:
                    r_i, c_i = int(rc_parts[0]), int(rc_parts[1])
                    col_lbl = chr(ord("A") + (c_i % 26))
                    a1_lbl = f"{col_lbl}{r_i + 1}"
                    cell = cells_map.get(k) or {}
                    out_cells[a1_lbl] = cell.get("raw") if "raw" in cell else cell.get("value")

    primary_val = next(iter(out_cells.values()), "")
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    _write_audit("action.call_report_py", "report", str(report_id), f"cells={list(out_cells.keys())} ms={elapsed_ms}", operator)
    return {
        "ok": True,
        "report_id": int(report_id),
        "report_name": row["name"],
        "cells": out_cells,
        "primary_value": primary_val,
        "elapsed_ms": elapsed_ms,
    }
