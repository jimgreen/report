"""轻量级 asyncio 定时调度、历史报表快照归档、阈值告警与 Webhook/邮件推送服务。"""

from __future__ import annotations

import asyncio
import json
import os
import re
import smtplib
import socket
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any

import httpx

from backend.db import get_meta_conn, get_snapshots_dir, now_iso
from backend.services.datasource_service import execute_dataset_by_code
from backend.services.document_engine import render_document
from backend.services.document_export import (
    export_document_to_doc,
    export_document_to_docx,
    export_document_to_html,
    export_document_to_pdf,
    export_document_to_wps,
)
from backend.services.export_service import export_report_to_html, export_report_to_xlsx
from backend.services.formula_engine import check_conditional_rule
from backend.services.ofd_export import export_document_to_ofd, export_report_to_ofd
from backend.services.report_engine import render_report

NODE_OWNER_ID = f"{socket.gethostname()}:{os.getpid()}"


def try_acquire_lease(job_key: str, ttl_sec: int = 55, owner_id: str | None = None) -> bool:
    """基于元数据表 scheduler_leases 原子获取分布式调度租约锁，防止多副本集群并发抢跑。"""
    owner = owner_id or NODE_OWNER_ID
    now_ts = time.time()
    exp_ts = now_ts + max(5, int(ttl_sec))
    ts_str = now_iso()
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO scheduler_leases (job_key, owner_id, expires_at, updated_at) "
            "VALUES (?, ?, ?, ?) "
            "ON CONFLICT(job_key) DO UPDATE SET owner_id = excluded.owner_id, expires_at = excluded.expires_at, updated_at = excluded.updated_at "
            "WHERE scheduler_leases.expires_at <= ? OR scheduler_leases.owner_id = ?",
            (job_key, owner, exp_ts, ts_str, now_ts, owner),
        )
        return (cur.rowcount or 0) > 0


def release_lease(job_key: str, owner_id: str | None = None) -> None:
    """释放当前节点持有的分布式调度租约锁。"""
    owner = owner_id or NODE_OWNER_ID
    with get_meta_conn() as conn:
        conn.execute(
            "DELETE FROM scheduler_leases WHERE job_key = ? AND owner_id = ?",
            (job_key, owner),
        )


def list_active_leases() -> list[dict[str, Any]]:
    """列出当前未过期的调度租约记录（供运维诊断查看）。"""
    now_ts = time.time()
    with get_meta_conn() as conn:
        rows = conn.execute(
            "SELECT job_key, owner_id, expires_at, updated_at FROM scheduler_leases WHERE expires_at > ? ORDER BY updated_at DESC",
            (now_ts,),
        ).fetchall()
    return [
        {
            "job_key": r["job_key"],
            "owner_id": r["owner_id"],
            "remaining_sec": round(max(0.0, float(r["expires_at"]) - now_ts), 1),
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]


def _send_webhook(url: str, title: str, content: str) -> str:
    """向钉钉 / 企业微信 / 飞书 / 通用 Webhook 发送结构化通知（强制 SSRF 校验）。"""
    if not url.strip():
        return ""
    from backend.services.datasource_service import validate_api_url_ssrf

    validate_api_url_ssrf(url.strip())
    payload = {
        "msgtype": "text",
        "text": {"content": f"[Report] {title}\n{content}"},
        "title": title,
        "content": content,
    }
    with httpx.Client(timeout=8.0, follow_redirects=False) as client:
        resp = client.post(url.strip(), json=payload)
        resp.raise_for_status()
        return f"Webhook HTTP {resp.status_code}"


def _cron_field_matches(field: str, value: int, min_v: int, max_v: int) -> bool:
    """解析单个 CRON 字段（支持 `*`、`*/n`、`a-b`、`a,b,c`）。"""
    f = (field or "*").strip()
    if f == "*":
        return True
    for part in f.split(","):
        part = part.strip()
        if not part:
            continue
        step = 1
        if "/" in part:
            base, step_s = part.split("/", 1)
            if not step_s.isdigit() or int(step_s) <= 0:
                continue
            step = int(step_s)
        else:
            base = part
        if base == "*":
            if (value - min_v) % step == 0:
                return True
        elif "-" in base:
            lo_s, hi_s = base.split("-", 1)
            if lo_s.isdigit() and hi_s.isdigit():
                lo, hi = int(lo_s), int(hi_s)
                if lo <= value <= hi and (value - lo) % step == 0:
                    return True
        elif base.isdigit():
            if value == int(base):
                return True
    return False


def cron_matches(expr: str, dt: datetime) -> bool:
    """零依赖 5 段标准 CRON 表达式匹配（分 时 日 月 周，周 0/7 均为周日）。"""
    parts = (expr or "").strip().split()
    if len(parts) != 5:
        return False
    # Python weekday(): Monday=0..Sunday=6 -> CRON: Sunday=0, Monday=1..Saturday=6
    cron_dow = (dt.weekday() + 1) % 7
    dow_ok = _cron_field_matches(parts[4], cron_dow, 0, 7) or (cron_dow == 0 and _cron_field_matches(parts[4], 7, 0, 7))
    return (
        _cron_field_matches(parts[0], dt.minute, 0, 59)
        and _cron_field_matches(parts[1], dt.hour, 0, 23)
        and _cron_field_matches(parts[2], dt.day, 1, 31)
        and _cron_field_matches(parts[3], dt.month, 1, 12)
        and dow_ok
    )


def _send_smtp_optional(
    to_addr: str,
    subject: str,
    body: str,
    attachment_path: Any = None,
) -> str:
    """当环境变量配置了 REPORT_SMTP_HOST 时通过标准 smtplib 发送邮件（支持多收件人与真文件附件）。"""
    import mimetypes
    import os
    from pathlib import Path

    host = os.environ.get("REPORT_SMTP_HOST", "").strip()
    recipients = [x.strip() for x in str(to_addr or "").split(",") if x.strip()]
    if not host or not recipients:
        return ""
    port = int(os.environ.get("REPORT_SMTP_PORT", "25"))
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.environ.get("REPORT_SMTP_FROM", "report@localhost")
    msg["To"] = ", ".join(recipients)
    msg.set_content(body)
    if attachment_path:
        p = Path(attachment_path)
        if p.exists() and p.is_file():
            ctype, _ = mimetypes.guess_type(str(p))
            maintype, subtype = (ctype.split("/", 1) if ctype and "/" in ctype else ("application", "octet-stream"))
            msg.add_attachment(p.read_bytes(), maintype=maintype, subtype=subtype, filename=p.name)
    with smtplib.SMTP(host, port, timeout=8) as s:
        user = os.environ.get("REPORT_SMTP_USER", "")
        pwd = os.environ.get("REPORT_SMTP_PASS", "")
        if user and pwd:
            s.login(user, pwd)
        s.send_message(msg)
    return f"SMTP sent ({len(recipients)}人)"


def _resolve_job_params(params_json: str) -> dict[str, Any]:
    """解析定时任务参数 JSON 中的动态日期宏（#{_today}/#{_yesterday}/#{_month}/#{_last_month}/#{_year}）。"""
    if not params_json or not str(params_json).strip():
        return {}
    try:
        raw = json.loads(params_json)
    except Exception:
        return {}
    if not isinstance(raw, dict):
        return {}
    now_dt = datetime.now(timezone.utc).astimezone()
    yest = now_dt - timedelta(days=1)
    first_of_month = now_dt.replace(day=1)
    last_month_dt = first_of_month - timedelta(days=1)
    macros = {
        "#{_today}": now_dt.strftime("%Y-%m-%d"),
        "#{_yesterday}": yest.strftime("%Y-%m-%d"),
        "#{_month}": now_dt.strftime("%Y-%m"),
        "#{_last_month}": last_month_dt.strftime("%Y-%m"),
        "#{_year}": str(now_dt.year),
    }
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if isinstance(v, str):
            sv = v
            for mk, mv in macros.items():
                sv = sv.replace(mk, mv)
            out[str(k)] = sv
        else:
            out[str(k)] = v
    return out


def test_smtp_delivery(to_addrs: str) -> dict[str, Any]:
    """一键测试当前环境变量 REPORT_SMTP_* 邮件通道连通性。"""
    import os

    host = os.environ.get("REPORT_SMTP_HOST", "").strip()
    recipients = [x.strip() for x in str(to_addrs or "").split(",") if x.strip()]
    if not recipients:
        raise ValueError("请输入至少一个测试收件人邮箱")
    if not host:
        return {
            "ok": False,
            "configured": False,
            "message": "未配置环境变量 REPORT_SMTP_HOST（示例：REPORT_SMTP_HOST=smtp.example.com REPORT_SMTP_PORT=25）",
        }
    res = _send_smtp_optional(
        ",".join(recipients),
        "[Report] SMTP 邮件通道测试",
        f"这是一封来自 Report 系统的测试邮件，发送时间：{now_iso()}",
    )
    return {"ok": True, "configured": True, "message": res or "已发送"}


def run_scheduled_job_now(job_id: int) -> dict[str, Any]:
    """立即执行一条定时归档或阈值告警任务，并记录执行历史。"""
    t0 = time.perf_counter()
    with get_meta_conn() as conn:
        job = conn.execute("SELECT * FROM scheduled_jobs WHERE id = ?", (job_id,)).fetchone()
    if not job:
        raise ValueError(f"定时任务 #{job_id} 不存在")

    status = "ok"
    artifact_file = ""
    messages: list[str] = []
    job_params = _resolve_job_params(job["params_json"] if "params_json" in job.keys() else "{}")

    try:
        if job["job_type"] == "edge_sync":
            from backend.services.edge_sync_service import sync_edge_node_now

            node_code = str(job_params.get("node_code") or job["dataset_code"] or "").strip()
            if not node_code:
                raise ValueError("边缘同步任务缺少目标节点编码 (node_code)")
            sres = sync_edge_node_now(node_code, respect_backoff=False)
            status = "ok" if sres.get("ok") else "error"
            messages.append(str(sres.get("message") or f"边缘同步 {node_code} 完成"))
        elif job["job_type"] == "alert":
            res = execute_dataset_by_code(job["dataset_code"], runtime_params=job_params, limit=500, use_cache=False)
            field = job["alert_field"]
            op = job["alert_op"]
            thresh = job["alert_threshold"]
            hits = [r for r in res["rows"] if check_conditional_rule(r.get(field), op, thresh)]
            if hits:
                status = "alert"
                msg = f"命中 {len(hits)} 条越限记录（{field} {op} {thresh}）"
                messages.append(msg)
                if job["webhook_url"]:
                    messages.append(_send_webhook(job["webhook_url"], f"告警 · {job['name']}", msg))
            else:
                messages.append(f"巡检正常（共 {len(res['rows'])} 条，无越限）")
        elif job["job_type"] == "doc_snapshot":
            # 文档模板定时渲染并按指定格式（DOCX/WPS/DOC/PDF/OFD/HTML）归档输出
            with get_meta_conn() as conn:
                doc = conn.execute("SELECT * FROM documents WHERE id = ? AND deleted_at = ''", (job["target_id"],)).fetchone()
            if not doc:
                raise ValueError(f"目标文档模板 #{job['target_id']} 不存在")
            cfg = json.loads(doc["config_json"] or "{}")
            rendered = render_document(cfg, runtime_params=job_params)
            ts_tag = datetime.now(timezone.utc).astimezone().strftime("%Y%m%d_%H%M%S")
            safe_code = re.sub(r"[^A-Za-z0-9_-]", "_", str(doc["code"] or f"doc_{job['target_id']}"))[:48]
            fmt = (job["export_format"] or "docx").lower()
            snap_dir = get_snapshots_dir()
            if fmt == "pdf":
                fname = f"{safe_code}_{ts_tag}.pdf"
                (snap_dir / fname).write_bytes(export_document_to_pdf(rendered, title=doc["name"]))
            elif fmt == "ofd":
                fname = f"{safe_code}_{ts_tag}.ofd"
                (snap_dir / fname).write_bytes(export_document_to_ofd(cfg, rendered, title=doc["name"]))
            elif fmt == "wps":
                fname = f"{safe_code}_{ts_tag}.wps"
                (snap_dir / fname).write_bytes(export_document_to_wps(cfg, rendered, title=doc["name"]))
            elif fmt == "doc":
                fname = f"{safe_code}_{ts_tag}.doc"
                (snap_dir / fname).write_bytes(export_document_to_doc(rendered, title=doc["name"]))
            elif fmt == "html":
                fname = f"{safe_code}_{ts_tag}.html"
                (snap_dir / fname).write_bytes(export_document_to_html(rendered, title=doc["name"]))
            else:
                fname = f"{safe_code}_{ts_tag}.docx"
                (snap_dir / fname).write_bytes(export_document_to_docx(cfg, rendered, title=doc["name"]))
            artifact_file = fname
            messages.append(f"已定时输出文档 {fname}")
            if job["webhook_url"]:
                messages.append(_send_webhook(job["webhook_url"], f"定时文档 · {doc['name']}", f"文档已生成：{fname}"))
            mail_to = job["mail_to"] if "mail_to" in job.keys() else ""
            if mail_to:
                messages.append(_send_smtp_optional(mail_to, f"[Report] 定时文档 · {doc['name']}", f"附件为系统自动生成的文档：{fname}", attachment_path=snap_dir / fname))
        else:
            # 报表定时渲染并归档快照
            with get_meta_conn() as conn:
                rpt = conn.execute("SELECT * FROM reports WHERE id = ? AND deleted_at = ''", (job["target_id"],)).fetchone()
            if not rpt:
                raise ValueError(f"目标报表 #{job['target_id']} 不存在")
            cfg = json.loads(rpt["config_json"] or "{}")
            rendered = render_report(cfg, runtime_params=job_params)
            ts_tag = datetime.now(timezone.utc).astimezone().strftime("%Y%m%d_%H%M%S")
            safe_rc = re.sub(r"[^A-Za-z0-9_-]", "_", str(rpt["code"] or f"rpt_{job['target_id']}"))[:48]
            fmt = (job["export_format"] or "xlsx").lower()
            snap_dir = get_snapshots_dir()
            if fmt == "html":
                fname = f"{safe_rc}_{ts_tag}.html"
                (snap_dir / fname).write_bytes(export_report_to_html(rendered, title=rpt["name"]))
            elif fmt == "ofd":
                fname = f"{safe_rc}_{ts_tag}.ofd"
                (snap_dir / fname).write_bytes(export_report_to_ofd(rendered, title=rpt["name"]))
            else:
                fname = f"{safe_rc}_{ts_tag}.xlsx"
                (snap_dir / fname).write_bytes(export_report_to_xlsx(rendered, mode="styled"))
            artifact_file = fname
            messages.append(f"已归档快照 {fname}")
            if job["webhook_url"]:
                messages.append(_send_webhook(job["webhook_url"], f"定时报表 · {rpt['name']}", f"快照已生成：{fname}"))
            mail_to = job["mail_to"] if "mail_to" in job.keys() else ""
            if mail_to:
                messages.append(_send_smtp_optional(mail_to, f"[Report] 定时报表 · {rpt['name']}", f"附件为系统自动归档的报表：{fname}", attachment_path=snap_dir / fname))
    except Exception as exc:
        status = "error"
        messages.append(str(exc))

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    ran_at = now_iso()
    final_msg = " | ".join(m for m in messages if m)

    with get_meta_conn() as conn:
        conn.execute(
            "INSERT INTO job_runs (job_id, status, message, artifact_file, elapsed_ms, ran_at) VALUES (?, ?, ?, ?, ?, ?)",
            (job_id, status, final_msg, artifact_file, elapsed_ms, ran_at),
        )
        conn.execute(
            "UPDATE scheduled_jobs SET last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?",
            (ran_at, status, ran_at, job_id),
        )
    return {
        "job_id": job_id,
        "status": status,
        "message": final_msg,
        "artifact_file": artifact_file,
        "elapsed_ms": elapsed_ms,
        "ran_at": ran_at,
    }


def prune_expired_leases(grace_sec: int = 120) -> int:
    """清理已过期超过 grace_sec 秒的调度租约记录，防止表膨胀。"""
    cutoff = time.time() - max(0, int(grace_sec))
    with get_meta_conn() as conn:
        cur = conn.execute("DELETE FROM scheduler_leases WHERE expires_at < ?", (cutoff,))
        return int(cur.rowcount or 0)


async def scheduler_loop(stop_event: asyncio.Event) -> None:
    """后台极轻定时循环：每 30 秒检查一次到期任务，空闲时几乎零 CPU 占用。"""
    def _fetch_enabled_jobs_and_prune() -> list[dict[str, Any]]:
        prune_expired_leases(120)
        with get_meta_conn() as conn:
            rows = conn.execute("SELECT * FROM scheduled_jobs WHERE enabled = 1").fetchall()
        return [dict(r) for r in rows]

    while not stop_event.is_set():
        try:
            jobs = await asyncio.to_thread(_fetch_enabled_jobs_and_prune)
            now_dt = datetime.now(timezone.utc).astimezone()
            slot_min = now_dt.strftime("%Y%m%d%H%M")
            for j in jobs:
                interval = max(1, int(j["interval_minutes"] or 60))
                cron_expr = (j.get("cron_expr") or "")
                should_run = False
                if cron_expr.strip():
                    if cron_matches(cron_expr, now_dt):
                        # 同一分钟不重复执行
                        last_min = str(j["last_run_at"] or "")[:16]
                        cur_min = now_dt.strftime("%Y-%m-%d %H:%M")
                        should_run = last_min != cur_min
                elif not j["last_run_at"]:
                    should_run = False  # 首次新建不抢跑，等待用户手动触发或到期
                else:
                    try:
                        last_dt = datetime.strptime(j["last_run_at"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=now_dt.tzinfo)
                        if (now_dt - last_dt).total_seconds() >= interval * 60:
                            should_run = True
                    except ValueError:
                        should_run = False
                if should_run:
                    # 按分钟时间槽持锁（TTL=55s，不立即删锁，防止同分钟 30s 重入与多副本双跑）
                    lease_key = f"job:{int(j['id'])}:{slot_min}"
                    if await asyncio.to_thread(try_acquire_lease, lease_key, 55):
                        await asyncio.to_thread(run_scheduled_job_now, int(j["id"]))

            # 每分钟检查一次存在待传缓存且到期 Cron 的边缘站区节点（按分钟槽防 30s 重入，过期由 prune_expired_leases 清理）
            edge_lease_key = f"edge_sync_tick:{slot_min}"
            if await asyncio.to_thread(try_acquire_lease, edge_lease_key, 55):
                try:
                    from backend.services.edge_sync_service import run_due_edge_sync_nodes

                    await asyncio.to_thread(run_due_edge_sync_nodes, now_dt)
                except Exception as exc:
                    from backend.services.runtime_log import get_runtime_logger
                    get_runtime_logger().log_throttled("report:sched:edge_tick", "ERROR", "scheduler", "edge_sync_tick_error", "边缘同步周期巡检异常", cooldown_sec=60.0, exc=exc)
                    print(f"[scheduler] edge_sync_tick error: {exc}")
        except Exception as exc:
            from backend.services.runtime_log import get_runtime_logger
            get_runtime_logger().log_throttled("report:sched:loop", "ERROR", "scheduler", "loop_error", "报表定时调度主循环异常", cooldown_sec=60.0, exc=exc)
            print(f"[scheduler] loop error: {exc}")

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=30.0)
        except asyncio.TimeoutError:
            continue
