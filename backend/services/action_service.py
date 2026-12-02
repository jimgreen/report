"""v18.0 受控后端动作引擎：支持预注册指令的阻塞(sync)/非阻塞(async)执行、参数化数据库值修改与 Web 消息/SSE 站内实时广播。"""

from __future__ import annotations

import json
import os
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
        with get_meta_conn() as conn:
            conn.execute(
                "INSERT INTO audit_logs (username, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (operator or "system", action, target_type, str(target_id), detail[:500], now_iso()),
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
        conn = sqlite3.connect(str(get_sample_db_path()), timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            cur = conn.execute(sql_txt, params)
            if sql_txt.lstrip().upper().startswith("SELECT"):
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
        t = threading.Thread(target=_worker, kwargs={"publish_done": True}, daemon=True)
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
