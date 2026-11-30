"""轻量级 asyncio 定时调度、历史报表快照归档、阈值告警与 Webhook/邮件推送服务。"""

from __future__ import annotations

import asyncio
import json
import smtplib
import time
from datetime import datetime, timezone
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
from backend.services.report_engine import render_report


def _send_webhook(url: str, title: str, content: str) -> str:
    """向钉钉 / 企业微信 / 飞书 / 通用 Webhook 发送结构化通知。"""
    if not url.strip():
        return ""
    payload = {
        "msgtype": "text",
        "text": {"content": f"[Report] {title}\n{content}"},
        "title": title,
        "content": content,
    }
    with httpx.Client(timeout=8.0) as client:
        resp = client.post(url.strip(), json=payload)
        resp.raise_for_status()
        return f"Webhook HTTP {resp.status_code}"


def _send_smtp_optional(to_addr: str, subject: str, body: str) -> str:
    """当环境变量配置了 REPORT_SMTP_HOST 时通过标准 smtplib 发送邮件。"""
    import os

    host = os.environ.get("REPORT_SMTP_HOST", "").strip()
    if not host or not to_addr:
        return ""
    port = int(os.environ.get("REPORT_SMTP_PORT", "25"))
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = os.environ.get("REPORT_SMTP_FROM", "report@localhost")
    msg["To"] = to_addr
    msg.set_content(body)
    with smtplib.SMTP(host, port, timeout=8) as s:
        user = os.environ.get("REPORT_SMTP_USER", "")
        pwd = os.environ.get("REPORT_SMTP_PASS", "")
        if user and pwd:
            s.login(user, pwd)
        s.send_message(msg)
    return "SMTP sent"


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

    try:
        if job["job_type"] == "alert":
            res = execute_dataset_by_code(job["dataset_code"], runtime_params={}, limit=500, use_cache=False)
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
            # 文档模板定时渲染并按指定格式（DOCX/WPS/DOC/PDF/HTML）归档输出
            with get_meta_conn() as conn:
                doc = conn.execute("SELECT * FROM documents WHERE id = ?", (job["target_id"],)).fetchone()
            if not doc:
                raise ValueError(f"目标文档模板 #{job['target_id']} 不存在")
            cfg = json.loads(doc["config_json"] or "{}")
            rendered = render_document(cfg, runtime_params={})
            ts_tag = datetime.now(timezone.utc).astimezone().strftime("%Y%m%d_%H%M%S")
            fmt = (job["export_format"] or "docx").lower()
            snap_dir = get_snapshots_dir()
            if fmt == "pdf":
                fname = f"{doc['code']}_{ts_tag}.pdf"
                (snap_dir / fname).write_bytes(export_document_to_pdf(rendered, title=doc["name"]))
            elif fmt == "wps":
                fname = f"{doc['code']}_{ts_tag}.wps"
                (snap_dir / fname).write_bytes(export_document_to_wps(cfg, rendered, title=doc["name"]))
            elif fmt == "doc":
                fname = f"{doc['code']}_{ts_tag}.doc"
                (snap_dir / fname).write_bytes(export_document_to_doc(rendered, title=doc["name"]))
            elif fmt == "html":
                fname = f"{doc['code']}_{ts_tag}.html"
                (snap_dir / fname).write_bytes(export_document_to_html(rendered, title=doc["name"]))
            else:
                fname = f"{doc['code']}_{ts_tag}.docx"
                (snap_dir / fname).write_bytes(export_document_to_docx(cfg, rendered, title=doc["name"]))
            artifact_file = fname
            messages.append(f"已定时输出文档 {fname}")
            if job["webhook_url"]:
                messages.append(_send_webhook(job["webhook_url"], f"定时文档 · {doc['name']}", f"文档已生成：{fname}"))
        else:
            # 报表定时渲染并归档快照
            with get_meta_conn() as conn:
                rpt = conn.execute("SELECT * FROM reports WHERE id = ?", (job["target_id"],)).fetchone()
            if not rpt:
                raise ValueError(f"目标报表 #{job['target_id']} 不存在")
            cfg = json.loads(rpt["config_json"] or "{}")
            rendered = render_report(cfg, runtime_params={})
            ts_tag = datetime.now(timezone.utc).astimezone().strftime("%Y%m%d_%H%M%S")
            fmt = (job["export_format"] or "xlsx").lower()
            snap_dir = get_snapshots_dir()
            if fmt == "html":
                fname = f"{rpt['code']}_{ts_tag}.html"
                (snap_dir / fname).write_bytes(export_report_to_html(rendered, title=rpt["name"]))
            else:
                fname = f"{rpt['code']}_{ts_tag}.xlsx"
                (snap_dir / fname).write_bytes(export_report_to_xlsx(rendered, mode="styled"))
            artifact_file = fname
            messages.append(f"已归档快照 {fname}")
            if job["webhook_url"]:
                messages.append(_send_webhook(job["webhook_url"], f"定时报表 · {rpt['name']}", f"快照已生成：{fname}"))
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


async def scheduler_loop(stop_event: asyncio.Event) -> None:
    """后台极轻定时循环：每 30 秒检查一次到期任务，空闲时几乎零 CPU 占用。"""
    while not stop_event.is_set():
        try:
            with get_meta_conn() as conn:
                jobs = conn.execute("SELECT * FROM scheduled_jobs WHERE enabled = 1").fetchall()
            now_dt = datetime.now(timezone.utc).astimezone()
            for j in jobs:
                interval = max(1, int(j["interval_minutes"] or 60))
                should_run = False
                if not j["last_run_at"]:
                    should_run = False  # 首次新建不抢跑，等待用户手动触发或到期
                else:
                    try:
                        last_dt = datetime.strptime(j["last_run_at"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=now_dt.tzinfo)
                        if (now_dt - last_dt).total_seconds() >= interval * 60:
                            should_run = True
                    except ValueError:
                        should_run = False
                if should_run:
                    await asyncio.to_thread(run_scheduled_job_now, int(j["id"]))
        except Exception:
            pass

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=30.0)
        except asyncio.TimeoutError:
            continue
