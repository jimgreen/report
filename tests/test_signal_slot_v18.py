"""v18.0 专项自动化测试：覆盖 Qt Signal-Slot 受控指令(阻塞/非阻塞)、参数化改库、Web消息/SSRF 与预置交互演示大屏。"""

from __future__ import annotations

import json
import sqlite3
import time
import pytest
from fastapi.testclient import TestClient

from backend.db import get_meta_conn, get_sample_db_path
from backend.main import app, bootstrap_storage


@pytest.fixture(scope="module")
def client() -> TestClient:
    bootstrap_storage()
    return TestClient(app)


def test_action_commands_crud_and_sync_exec(client: TestClient) -> None:
    """验证受控指令注册表 CRUD 及 sync 阻塞执行携带多变量返回结果并落库 action_jobs。"""
    r_list = client.get("/api/actions/commands")
    assert r_list.status_code == 200
    codes = {c["code"] for c in r_list.json()["items"]}
    assert {"cmd_device_check", "cmd_async_dispatch", "cmd_calc_load"}.issubset(codes)

    r_exec = client.post(
        "/api/actions/exec-command",
        json={
            "command_code": "cmd_device_check",
            "mode": "sync",
            "params": {"region": "华东", "node": "上海主站", "threshold": 82},
            "trigger_source": "test_btn",
        },
    )
    assert r_exec.status_code == 200
    body = r_exec.json()
    assert body["ok"] is True
    assert body["status"] == "success"
    assert "华东/上海主站" in body["output_value"]
    assert body["job_uid"].startswith("job_")

    r_job = client.get(f"/api/actions/jobs/{body['job_uid']}")
    assert r_job.status_code == 200
    assert r_job.json()["job"]["status"] == "success"


def test_action_command_async_non_blocking_exec(client: TestClient) -> None:
    """验证 async 非阻塞模式立即返回 running，后台执行完成后轮询变为 success。"""
    t0 = time.perf_counter()
    r_exec = client.post(
        "/api/actions/exec-command",
        json={
            "command_code": "cmd_async_dispatch",
            "mode": "async",
            "params": {"region": "华南", "note": "自动压测"},
            "trigger_source": "test_async_btn",
        },
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert r_exec.status_code == 200
    body = r_exec.json()
    assert body["ok"] is True
    assert body["mode"] == "async"
    assert body["status"] == "running"
    assert elapsed_ms < 500  # 必须立即返回不阻塞主请求

    job_uid = body["job_uid"]
    final_job = None
    for _ in range(25):
        time.sleep(0.1)
        rj = client.get(f"/api/actions/jobs/{job_uid}")
        if rj.status_code == 200 and rj.json()["job"]["status"] != "running":
            final_job = rj.json()["job"]
            break
    assert final_job is not None
    assert final_job["status"] == "success"
    assert "华南" in final_job["output_value"]


def test_action_security_guards(client: TestClient) -> None:
    """验证未注册指令拦截、无 WHERE 全表改库拦截、非法表名拦截及 Webhook SSRF 拦截。"""
    # 1) 未注册指令拒绝
    r1 = client.post("/api/actions/exec-command", json={"command_code": "not_exist_cmd", "mode": "sync"})
    assert r1.status_code == 400

    # 2) UPDATE 无 WHERE 拦截
    r2 = client.post("/api/actions/db-mutate", json={"table_name": "sales_orders", "mode": "update", "set_values": {"status": "已审核"}, "where_values": {}})
    assert r2.status_code == 400
    assert "WHERE" in r2.json()["detail"]

    # 3) 非法表名 SQL 注入拦截
    r3 = client.post("/api/actions/db-mutate", json={"table_name": "sales_orders; DROP TABLE users", "mode": "update", "set_values": {"status": "x"}, "where_values": {"id": 1}})
    assert r3.status_code == 400

    # 4) Webhook SSRF 元数据地址拦截
    r4 = client.post("/api/actions/web-message", json={"channel": "webhook", "target": "http://169.254.169.254/latest/meta-data", "title": "t", "content": "c"})
    assert r4.status_code == 400


def test_action_db_mutate_and_web_message_broadcast(client: TestClient) -> None:
    """验证参数化数据库值修改（含自动还原）与站内 Web 消息广播。"""
    sconn = sqlite3.connect(str(get_sample_db_path()))
    sconn.row_factory = sqlite3.Row
    row = sconn.execute("SELECT id, status FROM sales_orders ORDER BY id LIMIT 1").fetchone()
    assert row is not None
    orig_id, orig_status = int(row["id"]), str(row["status"])
    sconn.close()

    try:
        r_mut = client.post(
            "/api/actions/db-mutate",
            json={
                "table_name": "sales_orders",
                "mode": "update",
                "set_values": {"status": "已调度"},
                "where_values": {"id": orig_id},
            },
        )
        assert r_mut.status_code == 200
        assert r_mut.json()["affected_rows"] == 1
    finally:
        client.post(
            "/api/actions/db-mutate",
            json={
                "table_name": "sales_orders",
                "mode": "update",
                "set_values": {"status": orig_status},
                "where_values": {"id": orig_id},
            },
        )

    r_msg = client.post(
        "/api/actions/web-message",
        json={"channel": "broadcast", "title": "测试广播", "content": "节点状态更新", "level": "ok"},
    )
    assert r_msg.status_code == 200
    assert r_msg.json()["ok"] is True
    assert r_msg.json()["message"]["title"] == "测试广播"


def test_seeded_signal_slot_demo_dashboard_integrity() -> None:
    """验证预置演示大屏 bi_signal_slot_demo 完整包含交互控件、Qt 容器与信号-槽连接表。"""
    with get_meta_conn() as conn:
        row = conn.execute("SELECT name, config_json FROM dashboards WHERE code = 'bi_signal_slot_demo'").fetchone()
    assert row is not None
    cfg = json.loads(row["config_json"])
    widgets = cfg["pages"][0]["widgets"]
    wtypes = {w["type"] for w in widgets}
    for req in ("ctrl_label", "ctrl_tree", "ctrl_select", "ctrl_date", "ctrl_time", "ctrl_slider", "ctrl_switch", "ctrl_button", "ctrl_log", "ctrl_group_box", "ctrl_tab_container", "ctrl_dialog", "table"):
        assert req in wtypes, f"缺少预置演示组件: {req}"
    assert len(cfg.get("interactions") or []) >= 15
    assert "region" in (cfg.get("vars") or {})
