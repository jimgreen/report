"""边缘站区与总部中心库的断网本地缓存（Outbox）、断点续传、冲突裁决与定时同步引擎。"""

from __future__ import annotations

import gzip
import hashlib
import json
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from backend.db import get_data_dir, get_meta_conn, now_iso
from backend.services.auth_service import decrypt_secret_value, encrypt_secret_value
from backend.services.datasource_service import validate_api_url_ssrf

VALID_CONFLICT_POLICIES = ("lww", "hq_wins", "edge_wins", "append_only")
VALID_NETWORK_MODES = ("online", "offline_sim")


def _calc_checksum(payload: Any) -> str:
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _serialize_node(r: Any) -> dict[str, Any]:
    d = dict(r)
    try:
        d["sync_tables"] = json.loads(d.get("sync_tables_json") or "[]")
    except Exception:
        d["sync_tables"] = []
    d["has_token"] = bool(str(d.get("auth_token_enc") or "").strip())
    d.pop("auth_token_enc", None)
    return d


def _refresh_node_counters(conn: Any, node_code: str) -> None:
    pending = int(
        conn.execute(
            "SELECT COUNT(*) AS c FROM edge_sync_outbox WHERE node_code = ? AND status IN ('pending', 'failed')",
            (node_code,),
        ).fetchone()["c"]
    )
    conn.execute("UPDATE edge_sync_nodes SET pending_count = ? WHERE node_code = ?", (pending, node_code))


def ensure_default_edge_nodes() -> None:
    """幂等预置 2 个中性命名示范边缘站区节点（高原光伏站 / 近海风电站）与示范缓存。"""
    ts = now_iso()
    defaults = [
        (
            "edge_plateau_pv",
            "高原光伏边缘站（1号子站）",
            "西北高原区",
            "local://hq",
            ["st_obj_daily_curves", "tsdb_ingest_samples", "equipment_metrics"],
            "*/5 * * * *",
            "lww",
        ),
        (
            "edge_offshore_wind",
            "近海风电升压边缘站（2号子站）",
            "华东海域区",
            "local://hq",
            ["tsdb_ingest_samples", "power_grid_realtime"],
            "*/10 * * * *",
            "edge_wins",
        ),
    ]
    with get_meta_conn() as conn:
        for code, name, region, endpoint, tables, cron_e, policy in defaults:
            if conn.execute("SELECT id FROM edge_sync_nodes WHERE node_code = ?", (code,)).fetchone():
                continue
            conn.execute(
                """
                INSERT INTO edge_sync_nodes
                (node_code, node_name, region, role, hq_endpoint, auth_token_enc, sync_tables_json,
                 cron_expr, conflict_policy, batch_limit, network_mode, status,
                 last_heartbeat_at, last_sync_at, pending_count, synced_total, failed_total, created_at, updated_at)
                VALUES (?, ?, ?, 'edge', ?, '', ?, ?, ?, 200, 'online', 'online', ?, '', 0, 0, 0, ?, ?)
                """,
                (code, name, region, endpoint, json.dumps(tables, ensure_ascii=False), cron_e, policy, ts, ts, ts),
            )
            # 写入 2 条示范待同步记录，方便开箱观测
            for idx in range(1, 3):
                pl = {"station": code, "metric": "active_mw", "value": round(85.0 + idx * 12.5, 2), "ts": ts}
                conn.execute(
                    """
                    INSERT INTO edge_sync_outbox
                    (node_code, batch_id, table_name, op_type, record_key, payload_json, checksum, status, retry_count, max_retries, next_retry_at, error_msg, created_at, synced_at)
                    VALUES (?, '', ?, 'upsert', ?, ?, ?, 'pending', 0, 5, '', '', ?, '')
                    """,
                    (code, tables[0], f"{code}_init_{idx}", json.dumps(pl, ensure_ascii=False), _calc_checksum(pl), ts),
                )
            _refresh_node_counters(conn, code)


def get_edge_sync_overview() -> dict[str, Any]:
    with get_meta_conn() as conn:
        nodes = conn.execute("SELECT * FROM edge_sync_nodes ORDER BY id ASC").fetchall()
        pending_total = int(conn.execute("SELECT COUNT(*) AS c FROM edge_sync_outbox WHERE status IN ('pending', 'failed')").fetchone()["c"])
        conflict_total = int(conn.execute("SELECT COUNT(*) AS c FROM edge_sync_outbox WHERE status = 'conflict'").fetchone()["c"])
        hq_total = int(conn.execute("SELECT COUNT(*) AS c FROM hq_synced_records").fetchone()["c"])
    online_n = sum(1 for n in nodes if n["network_mode"] != "offline_sim" and n["status"] != "offline")
    offline_n = len(nodes) - online_n
    return {
        "node_count": len(nodes),
        "online_nodes": online_n,
        "offline_nodes": offline_n,
        "pending_outbox": pending_total,
        "hq_records_total": hq_total,
        "conflict_total": conflict_total,
    }


def list_edge_nodes() -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        rows = conn.execute("SELECT * FROM edge_sync_nodes ORDER BY id ASC").fetchall()
    return [_serialize_node(r) for r in rows]


def upsert_edge_node(payload: dict[str, Any], *, node_code: str | None = None) -> dict[str, Any]:
    code = (node_code or payload.get("node_code") or "").strip()
    if not code or not re.match(r"^[A-Za-z0-9_\-]{2,64}$", code):
        raise ValueError("节点编码需为 2~64 位字母、数字、下划线或连字符")
    name = (payload.get("node_name") or "").strip() or code
    region = (payload.get("region") or "").strip()
    endpoint = (payload.get("hq_endpoint") or "local://hq").strip() or "local://hq"
    if endpoint != "local://hq":
        validate_api_url_ssrf(endpoint)
    policy = str(payload.get("conflict_policy") or "lww").strip().lower()
    if policy not in VALID_CONFLICT_POLICIES:
        raise ValueError(f"冲突策略仅支持: {', '.join(VALID_CONFLICT_POLICIES)}")
    net_mode = str(payload.get("network_mode") or "online").strip().lower()
    if net_mode not in VALID_NETWORK_MODES:
        net_mode = "online"
    cron_expr = str(payload.get("cron_expr") or "*/5 * * * *").strip()
    batch_limit = max(10, min(5000, int(payload.get("batch_limit") or 200)))
    sync_tables = payload.get("sync_tables") if isinstance(payload.get("sync_tables"), list) else []
    raw_tok = str(payload.get("auth_token") or "").strip()
    ts = now_iso()

    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (code,)).fetchone()
        if old:
            if not sync_tables and old["sync_tables_json"]:
                try:
                    sync_tables = json.loads(old["sync_tables_json"])
                except Exception:
                    sync_tables = []
            old_ep = str(old["hq_endpoint"] or "").strip()
            if endpoint != old_ep and raw_tok in ("", "******"):
                enc_tok = ""
            else:
                enc_tok = old["auth_token_enc"] if raw_tok in ("", "******") else encrypt_secret_value(raw_tok)
            conn.execute(
                """
                UPDATE edge_sync_nodes
                SET node_name = ?, region = ?, hq_endpoint = ?, auth_token_enc = ?,
                    sync_tables_json = ?, cron_expr = ?, conflict_policy = ?,
                    batch_limit = ?, network_mode = ?, status = ?, updated_at = ?
                WHERE node_code = ?
                """,
                (
                    name, region, endpoint, enc_tok,
                    json.dumps(sync_tables, ensure_ascii=False),
                    cron_expr, policy, batch_limit, net_mode,
                    "offline" if net_mode == "offline_sim" else "online",
                    ts, code,
                ),
            )
        else:
            enc_tok = encrypt_secret_value(raw_tok) if raw_tok and raw_tok != "******" else ""
            conn.execute(
                """
                INSERT INTO edge_sync_nodes
                (node_code, node_name, region, role, hq_endpoint, auth_token_enc, sync_tables_json,
                 cron_expr, conflict_policy, batch_limit, network_mode, status,
                 last_heartbeat_at, last_sync_at, pending_count, synced_total, failed_total, created_at, updated_at)
                VALUES (?, ?, ?, 'edge', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, 0, ?, ?)
                """,
                (
                    code, name, region, endpoint, enc_tok,
                    json.dumps(sync_tables, ensure_ascii=False),
                    cron_expr, policy, batch_limit, net_mode,
                    "offline" if net_mode == "offline_sim" else "online",
                    ts, ts, ts,
                ),
            )
        row = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (code,)).fetchone()
    return _serialize_node(row)


def delete_edge_node(node_code: str) -> dict[str, Any]:
    with get_meta_conn() as conn:
        old = conn.execute("SELECT id FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
        if not old:
            raise ValueError(f"边缘节点 '{node_code}' 不存在")
        conn.execute("DELETE FROM edge_sync_outbox WHERE node_code = ?", (node_code,))
        conn.execute("DELETE FROM edge_sync_logs WHERE node_code = ?", (node_code,))
        conn.execute("DELETE FROM edge_sync_nodes WHERE node_code = ?", (node_code,))
    return {"ok": True, "deleted_node": node_code}


def set_edge_network_mode(node_code: str, network_mode: str) -> dict[str, Any]:
    mode = (network_mode or "online").strip().lower()
    if mode not in VALID_NETWORK_MODES:
        raise ValueError(f"网络模式仅支持: {', '.join(VALID_NETWORK_MODES)}")
    ts = now_iso()
    with get_meta_conn() as conn:
        old = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
        if not old:
            raise ValueError(f"边缘节点 '{node_code}' 不存在")
        st = "offline" if mode == "offline_sim" else "online"
        conn.execute(
            "UPDATE edge_sync_nodes SET network_mode = ?, status = ?, last_heartbeat_at = ?, updated_at = ? WHERE node_code = ?",
            (mode, st, ts if st == "online" else old["last_heartbeat_at"], ts, node_code),
        )
        row = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
    return _serialize_node(row)


def enqueue_edge_batch(node_code: str, items: list[dict[str, Any]]) -> dict[str, Any]:
    """将边缘站区产生的变更写入持久化 Outbox 断网缓存队列（带 SHA-256 幂等校验）。"""
    if not items:
        raise ValueError("待入队变更列表不能为空")
    ts = now_iso()
    inserted_ids: list[int] = []
    with get_meta_conn() as conn:
        node = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
        if not node:
            raise ValueError(f"边缘节点 '{node_code}' 不存在")
        for it in items:
            tbl = str(it.get("table_name") or "edge_telemetry").strip()
            rkey = str(it.get("record_key") or f"rec_{uuid.uuid4().hex[:10]}").strip()
            op = str(it.get("op_type") or "upsert").strip().lower()
            pl = it.get("payload") if isinstance(it.get("payload"), dict) else {"value": it.get("payload")}
            ck = _calc_checksum(pl)
            # 若已有完全相同 checksum 的 pending 记录，跳过重复入队
            dup = conn.execute(
                "SELECT id FROM edge_sync_outbox WHERE node_code = ? AND table_name = ? AND record_key = ? AND checksum = ? AND status = 'pending'",
                (node_code, tbl, rkey, ck),
            ).fetchone()
            if dup:
                inserted_ids.append(int(dup["id"]))
                continue
            cur = conn.execute(
                """
                INSERT INTO edge_sync_outbox
                (node_code, batch_id, table_name, op_type, record_key, payload_json, checksum, status, retry_count, max_retries, next_retry_at, error_msg, created_at, synced_at)
                VALUES (?, '', ?, ?, ?, ?, ?, 'pending', 0, 5, '', '', ?, '')
                """,
                (node_code, tbl, op, rkey, json.dumps(pl, ensure_ascii=False), ck, ts),
            )
            inserted_ids.append(int(cur.lastrowid))
        _refresh_node_counters(conn, node_code)
        pending_now = int(conn.execute("SELECT pending_count FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()["pending_count"])
    return {
        "ok": True,
        "node_code": node_code,
        "enqueued": len(inserted_ids),
        "ids": inserted_ids,
        "pending_count": pending_now,
        "buffered_offline": node["network_mode"] == "offline_sim",
    }


def receive_hq_sync_batch(
    node_code: str,
    batch_id: str,
    records: list[dict[str, Any]],
    *,
    conflict_policy: str = "lww",
) -> dict[str, Any]:
    """总部中心库批量接收端点：按冲突策略（lww / hq_wins / edge_wins / append_only）幂等落盘。"""
    policy = conflict_policy if conflict_policy in VALID_CONFLICT_POLICIES else "lww"
    ts = now_iso()
    acked_ids: list[int] = []
    conflict_ids: list[int] = []
    with get_meta_conn() as conn:
        for rec in records:
            oid = int(rec.get("outbox_id") or 0)
            tbl = str(rec.get("table_name") or "edge_telemetry")
            rkey = str(rec.get("record_key") or "")
            op = str(rec.get("op_type") or "upsert")
            pl_raw = rec.get("payload_json")
            if isinstance(pl_raw, dict):
                pl_str = json.dumps(pl_raw, ensure_ascii=False)
                ck = str(rec.get("checksum") or _calc_checksum(pl_raw))
            else:
                pl_str = str(pl_raw or "{}")
                ck = str(rec.get("checksum") or hashlib.sha256(pl_str.encode("utf-8")).hexdigest()[:32])
            if not rkey:
                continue
            existing = conn.execute(
                "SELECT id, checksum, version FROM hq_synced_records WHERE node_code = ? AND table_name = ? AND record_key = ?",
                (node_code, tbl, rkey),
            ).fetchone()
            if not existing:
                conn.execute(
                    """
                    INSERT INTO hq_synced_records (node_code, table_name, record_key, op_type, payload_json, checksum, version, received_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                    """,
                    (node_code, tbl, rkey, op, pl_str, ck, ts, ts),
                )
                acked_ids.append(oid)
            elif existing["checksum"] == ck:
                # 幂等重放，直接 ACK
                acked_ids.append(oid)
            else:
                # 发生内容冲突：按既定策略裁决
                if policy == "hq_wins":
                    conflict_ids.append(oid)
                elif policy == "append_only":
                    new_ver = int(existing["version"] or 1) + 1
                    ver_key = f"{rkey}#v{new_ver}_{batch_id[-4:]}"
                    conn.execute(
                        """
                        INSERT INTO hq_synced_records (node_code, table_name, record_key, op_type, payload_json, checksum, version, received_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (node_code, tbl, ver_key, op, pl_str, ck, new_ver, ts, ts),
                    )
                    acked_ids.append(oid)
                else:
                    # lww / edge_wins 覆盖并递增版本号
                    new_ver = int(existing["version"] or 1) + 1
                    conn.execute(
                        "UPDATE hq_synced_records SET op_type = ?, payload_json = ?, checksum = ?, version = ?, updated_at = ? WHERE id = ?",
                        (op, pl_str, ck, new_ver, ts, existing["id"]),
                    )
                    acked_ids.append(oid)
    return {
        "ok": True,
        "node_code": node_code,
        "batch_id": batch_id,
        "conflict_policy": policy,
        "acked_ids": acked_ids,
        "conflict_ids": conflict_ids,
        "received_count": len(acked_ids),
    }


def sync_edge_node_now(
    node_code: str,
    *,
    direction: str = "edge_to_hq",
    respect_backoff: bool = False,
    max_batches: int = 20,
) -> dict[str, Any]:
    """立即执行边缘站区到总部中心库的补传同步（循环分批排空、GZip 弱网压缩、断网自动保底缓存）。"""
    t0 = time.perf_counter()
    batch_id = f"sync_{uuid.uuid4().hex[:10]}"
    ts = now_iso()

    with get_meta_conn() as conn:
        node = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
        if not node:
            raise ValueError(f"边缘节点 '{node_code}' 不存在")
        lim = max(10, int(node["batch_limit"] or 200))

    def _fetch_batch() -> list[Any]:
        with get_meta_conn() as conn:
            if respect_backoff:
                return conn.execute(
                    """
                    SELECT * FROM edge_sync_outbox
                    WHERE node_code = ? AND status IN ('pending', 'failed') AND retry_count < max_retries
                      AND (next_retry_at = '' OR next_retry_at <= ?)
                    ORDER BY id ASC LIMIT ?
                    """,
                    (node_code, now_iso(), lim),
                ).fetchall()
            return conn.execute(
                """
                SELECT * FROM edge_sync_outbox
                WHERE node_code = ? AND status IN ('pending', 'failed') AND retry_count < max_retries
                ORDER BY id ASC LIMIT ?
                """,
                (node_code, lim),
            ).fetchall()

    first_batch = _fetch_batch()
    if not first_batch:
        elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
        with get_meta_conn() as conn:
            conn.execute(
                "UPDATE edge_sync_nodes SET last_heartbeat_at = ?, updated_at = ? WHERE node_code = ?",
                (ts, ts, node_code),
            )
            conn.execute(
                "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, ?, ?, 0, 0, 0, 0, 'ok', ?, '无待同步缓存记录', ?)",
                (node_code, direction, batch_id, elapsed, ts),
            )
        return {"ok": True, "node_code": node_code, "batch_id": batch_id, "status": "ok", "attempted": 0, "synced": 0, "conflicts": 0, "failed": 0, "batches": 0, "message": "无待同步缓存记录"}

    # 1. 若处于断网缓存演练模式，保留全部 Outbox 零丢失并记断网日志
    if node["network_mode"] == "offline_sim":
        with get_meta_conn() as conn:
            total_pending = int(
                conn.execute(
                    "SELECT COUNT(*) AS c FROM edge_sync_outbox WHERE node_code = ? AND status IN ('pending', 'failed')",
                    (node_code,),
                ).fetchone()["c"]
            )
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            msg = f"节点离线，{total_pending} 条变更已稳妥留存本地断网缓存队列，待联网自动补传"
            conn.execute("UPDATE edge_sync_nodes SET status = 'offline', updated_at = ? WHERE node_code = ?", (ts, node_code))
            conn.execute(
                "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, ?, ?, ?, 0, 0, 0, 'offline_buffered', ?, ?, ?)",
                (node_code, direction, batch_id, total_pending, elapsed, msg, ts),
            )
            _refresh_node_counters(conn, node_code)
        return {"ok": True, "node_code": node_code, "batch_id": batch_id, "status": "offline_buffered", "attempted": total_pending, "synced": 0, "conflicts": 0, "failed": 0, "batches": 0, "message": msg}

    # 2. 循环分批排空（支持跨区 HTTP GZip 弱网压缩）
    endpoint = str(node["hq_endpoint"] or "local://hq").strip()
    policy = str(node["conflict_policy"] or "lww")
    total_attempted = 0
    total_synced = 0
    total_conflicts = 0
    batches_done = 0
    cur_batch = first_batch

    while cur_batch and batches_done < max(1, int(max_batches)):
        batches_done += 1
        sub_batch_id = f"{batch_id}_b{batches_done}"
        records_payload = [
            {
                "outbox_id": int(r["id"]),
                "table_name": r["table_name"],
                "record_key": r["record_key"],
                "op_type": r["op_type"],
                "payload_json": r["payload_json"],
                "checksum": r["checksum"],
            }
            for r in cur_batch
        ]
        total_attempted += len(cur_batch)

        try:
            if endpoint == "local://hq":
                hq_res = receive_hq_sync_batch(node_code, sub_batch_id, records_payload, conflict_policy=policy)
            else:
                validate_api_url_ssrf(endpoint)
                url = endpoint.rstrip("/") + "/api/edge-sync/hq-receive"
                body_bytes = gzip.compress(
                    json.dumps(
                        {"node_code": node_code, "batch_id": sub_batch_id, "conflict_policy": policy, "records": records_payload},
                        ensure_ascii=False,
                    ).encode("utf-8"),
                    compresslevel=6,
                )
                headers = {"Content-Type": "application/json", "Content-Encoding": "gzip"}
                if node["auth_token_enc"]:
                    headers["X-Edge-Token"] = decrypt_secret_value(str(node["auth_token_enc"]))
                with httpx.Client(timeout=15.0) as client:
                    resp = client.post(url, headers=headers, content=body_bytes)
                    resp.raise_for_status()
                    hq_res = resp.json()
        except Exception as exc:
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            err_s = str(exc)[:240]
            now_dt = datetime.now(timezone.utc).astimezone()
            with get_meta_conn() as conn:
                for r in cur_batch:
                    next_retry = int(r["retry_count"] or 0) + 1
                    backoff_s = min(600, 30 * (2 ** min(4, next_retry - 1)))
                    next_at = (now_dt + timedelta(seconds=backoff_s)).strftime("%Y-%m-%d %H:%M:%S")
                    conn.execute(
                        "UPDATE edge_sync_outbox SET status = 'failed', retry_count = ?, next_retry_at = ?, error_msg = ? WHERE id = ?",
                        (next_retry, next_at, err_s, r["id"]),
                    )
                conn.execute(
                    "UPDATE edge_sync_nodes SET status = 'offline', failed_total = failed_total + ?, updated_at = ? WHERE node_code = ?",
                    (len(cur_batch), ts, node_code),
                )
                conn.execute(
                    "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'error', ?, ?, ?)",
                    (node_code, direction, batch_id, total_attempted, total_synced, total_conflicts, len(cur_batch), elapsed, f"总部暂不可达，已退避缓存：{err_s}", ts),
                )
                _refresh_node_counters(conn, node_code)
            return {
                "ok": False, "node_code": node_code, "batch_id": batch_id, "status": "error",
                "attempted": total_attempted, "synced": total_synced, "conflicts": total_conflicts,
                "failed": len(cur_batch), "batches": batches_done, "message": err_s,
            }

        acked = set(int(x) for x in (hq_res.get("acked_ids") or []))
        conflicts = set(int(x) for x in (hq_res.get("conflict_ids") or []))
        total_synced += len(acked)
        total_conflicts += len(conflicts)
        now_s = now_iso()
        with get_meta_conn() as conn:
            for oid in acked:
                conn.execute(
                    "UPDATE edge_sync_outbox SET status = 'synced', batch_id = ?, error_msg = '', synced_at = ? WHERE id = ?",
                    (sub_batch_id, now_s, oid),
                )
            for oid in conflicts:
                conn.execute(
                    "UPDATE edge_sync_outbox SET status = 'conflict', batch_id = ?, error_msg = 'hq_wins 保留总部版本', synced_at = ? WHERE id = ?",
                    (sub_batch_id, now_s, oid),
                )
        if len(cur_batch) < lim:
            break
        cur_batch = _fetch_batch()

    elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
    now_done = now_iso()
    with get_meta_conn() as conn:
        conn.execute(
            """
            UPDATE edge_sync_nodes
            SET status = 'online', last_heartbeat_at = ?, last_sync_at = ?,
                synced_total = synced_total + ?, updated_at = ?
            WHERE node_code = ?
            """,
            (now_done, now_done, total_synced, now_done, node_code),
        )
        _refresh_node_counters(conn, node_code)
        st_final = "partial" if total_conflicts else "ok"
        msg = (
            f"批次 {batch_id} 补传完成（{batches_done} 批）：成功 {total_synced} 条"
            + (f"，冲突保留总部 {total_conflicts} 条" if total_conflicts else "")
        )
        conn.execute(
            "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)",
            (node_code, direction, batch_id, total_attempted, total_synced, total_conflicts, st_final, elapsed, msg, now_done),
        )
    return {
        "ok": True,
        "node_code": node_code,
        "batch_id": batch_id,
        "status": st_final,
        "attempted": total_attempted,
        "synced": total_synced,
        "conflicts": total_conflicts,
        "failed": 0,
        "batches": batches_done,
        "elapsed_ms": elapsed,
        "message": msg,
    }


def bridge_writeback_to_edge_nodes(table_name: str, batch_id: str, diffs: list[dict[str, Any]]) -> int:
    """将平台业务填报/曲线存库变更自动桥接至订阅了该表的边缘站区 Outbox（断网照常写入，联网自动补传）。"""
    tbl = (table_name or "").strip()
    if not tbl or not diffs:
        return 0
    enqueued_total = 0
    for node in list_edge_nodes():
        tables = [str(x).strip() for x in (node.get("sync_tables") or [])]
        if tbl not in tables and "*" not in tables:
            continue
        items = []
        for idx, d in enumerate(diffs):
            if isinstance(d.get("where"), dict) and d["where"]:
                pk_val = json.dumps(d["where"], sort_keys=True, ensure_ascii=False)
            else:
                pk_val = str(d.get("pk_value") or f"{batch_id}_{idx}")
            fld = str(d.get("field") or "val")
            items.append({
                "table_name": tbl,
                "record_key": f"{pk_val}:{fld}",
                "op_type": "writeback",
                "payload": {
                    "batch_id": batch_id,
                    "pk_field": d.get("pk_field") or "id",
                    "pk_value": pk_val,
                    "field": fld,
                    "before": d.get("before"),
                    "after": d.get("after"),
                },
            })
        try:
            res = enqueue_edge_batch(node["node_code"], items)
            enqueued_total += int(res.get("enqueued") or 0)
        except Exception:
            pass
    return enqueued_total


def pull_hq_templates_to_edge(
    node_code: str,
    *,
    template_types: tuple[str, ...] = ("dashboards", "reports", "documents"),
) -> dict[str, Any]:
    """总部 → 边缘站区模板增量包下发（HQ -> Edge 双向同步，生成离线模板快照包并记录审计日志）。"""
    t0 = time.perf_counter()
    ts = now_iso()
    batch_id = f"tpl_{uuid.uuid4().hex[:10]}"
    with get_meta_conn() as conn:
        node = conn.execute("SELECT * FROM edge_sync_nodes WHERE node_code = ?", (node_code,)).fetchone()
        if not node:
            raise ValueError(f"边缘节点 '{node_code}' 不存在")
        if node["network_mode"] == "offline_sim":
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            msg = "节点离线，暂无法从总部拉取最新模板包（继续使用边缘本地缓存模板）"
            conn.execute(
                "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, 'hq_to_edge', ?, 0, 0, 0, 0, 'offline_buffered', ?, ?, ?)",
                (node_code, batch_id, elapsed, msg, ts),
            )
            return {"ok": True, "node_code": node_code, "batch_id": batch_id, "status": "offline_buffered", "template_count": 0, "message": msg}

        bundle: dict[str, list[dict[str, Any]]] = {}
        total_cnt = 0
        for tbl in template_types:
            if tbl not in ("dashboards", "reports", "documents"):
                continue
            rows = conn.execute(
                f"SELECT id, code, name, scene_code, updated_at FROM {tbl} WHERE deleted_at = '' ORDER BY id ASC LIMIT 200"
            ).fetchall()
            bundle[tbl] = [dict(r) for r in rows]
            total_cnt += len(bundle[tbl])

        pkg = {
            "node_code": node_code,
            "batch_id": batch_id,
            "generated_at": ts,
            "counts": {k: len(v) for k, v in bundle.items()},
            "templates": bundle,
        }
        ck = _calc_checksum(pkg["counts"])
        pkg_dir = get_data_dir() / "edge_packages"
        pkg_dir.mkdir(parents=True, exist_ok=True)
        pkg_file = pkg_dir / f"{node_code}_templates.json"
        pkg_file.write_text(json.dumps(pkg, ensure_ascii=False, indent=2), encoding="utf-8")

        elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
        msg = f"总部模板下发完成：共 {total_cnt} 套（大屏 {len(bundle.get('dashboards', []))} / 报表 {len(bundle.get('reports', []))} / 文档 {len(bundle.get('documents', []))}）"
        conn.execute(
            "INSERT INTO edge_sync_logs (node_code, direction, batch_id, attempted, synced, conflicts, failed, status, elapsed_ms, message, ran_at) VALUES (?, 'hq_to_edge', ?, ?, ?, 0, 0, 'ok', ?, ?, ?)",
            (node_code, batch_id, total_cnt, total_cnt, elapsed, msg, ts),
        )
        conn.execute("UPDATE edge_sync_nodes SET last_heartbeat_at = ?, updated_at = ? WHERE node_code = ?", (ts, ts, node_code))
    return {
        "ok": True,
        "node_code": node_code,
        "batch_id": batch_id,
        "direction": "hq_to_edge",
        "status": "ok",
        "template_count": total_cnt,
        "counts": pkg["counts"],
        "checksum": ck,
        "package_file": pkg_file.name,
        "elapsed_ms": elapsed,
        "message": msg,
    }


def list_edge_outbox(node_code: str = "", status: str = "", limit: int = 200) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []
    if node_code:
        where.append("node_code = ?")
        params.append(node_code)
    if status:
        where.append("status = ?")
        params.append(status)
    wsql = ("WHERE " + " AND ".join(where)) if where else ""
    with get_meta_conn() as conn:
        rows = conn.execute(f"SELECT * FROM edge_sync_outbox {wsql} ORDER BY id DESC LIMIT ?", (*params, max(1, min(limit, 1000)))).fetchall()
    return [dict(r) for r in rows]


def list_edge_sync_logs(node_code: str = "", limit: int = 100) -> list[dict[str, Any]]:
    wsql = "WHERE node_code = ?" if node_code else ""
    params: tuple[Any, ...] = (node_code, max(1, min(limit, 500))) if node_code else (max(1, min(limit, 500)),)
    with get_meta_conn() as conn:
        rows = conn.execute(f"SELECT * FROM edge_sync_logs {wsql} ORDER BY id DESC LIMIT ?", params).fetchall()
    return [dict(r) for r in rows]


def list_hq_records(node_code: str = "", table_name: str = "", limit: int = 200) -> list[dict[str, Any]]:
    where: list[str] = []
    params: list[Any] = []
    if node_code:
        where.append("node_code = ?")
        params.append(node_code)
    if table_name:
        where.append("table_name = ?")
        params.append(table_name)
    wsql = ("WHERE " + " AND ".join(where)) if where else ""
    with get_meta_conn() as conn:
        rows = conn.execute(f"SELECT * FROM hq_synced_records {wsql} ORDER BY updated_at DESC, id DESC LIMIT ?", (*params, max(1, min(limit, 1000)))).fetchall()
    return [dict(r) for r in rows]


def run_due_edge_sync_nodes(now_dt: datetime | None = None) -> list[dict[str, Any]]:
    """供定时调度器周期扫描：自动对满足 Cron 且存在待传缓存的边缘节点执行补传同步。"""
    from backend.services.scheduler_service import cron_matches

    dt = now_dt or datetime.now(timezone.utc).astimezone()
    results: list[dict[str, Any]] = []
    for n in list_edge_nodes():
        if int(n.get("pending_count") or 0) <= 0:
            continue
        cron_e = str(n.get("cron_expr") or "").strip()
        if cron_e and not cron_matches(cron_e, dt):
            continue
        try:
            results.append(sync_edge_node_now(n["node_code"], respect_backoff=True))
        except Exception as exc:
            from backend.services.runtime_log import get_runtime_logger
            get_runtime_logger().log_throttled(f"report:edge:{n.get('node_code')}", "ERROR", "edge_sync", "node_sync_failed", f"边缘节点 {n.get('node_code')} 同步失败", cooldown_sec=60.0, exc=exc)
    return results
