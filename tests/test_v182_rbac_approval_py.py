"""v18.2 RBAC 角色拦截、精准缓存失效、审批后落库、行内新增回滚、大屏调用报表 =PY() 测算与 AI 一句话建联动测试。"""

from __future__ import annotations

import json
import secrets

from fastapi.testclient import TestClient

from backend.db import get_meta_conn, now_iso
from backend.main import app, bootstrap_storage
from backend.services.auth_service import sign_session
from backend.services.datasource_service import execute_dataset_by_code

bootstrap_storage()
client = TestClient(app)


def test_rbac_viewer_blocked_on_actions() -> None:
    """只读 viewer 账号严禁调用写库、回滚、执行指令与受控指令 CRUD，全部返回 403。"""
    viewer_tok = sign_session("viewer", "viewer", "default", ttl_sec=600)
    hdr = {"Authorization": f"Bearer {viewer_tok}"}

    r1 = client.post(
        "/api/actions/dataset-writeback",
        headers=hdr,
        json={"dataset_code": "sales", "pk_override": "order_no", "updates": [{"field": "quantity", "value": 9, "pk_field": "order_no", "pk_value": "SO-001"}]},
    )
    assert r1.status_code == 403

    r2 = client.post(
        "/api/actions/db-mutate",
        headers=hdr,
        json={"table_name": "sales_orders", "mode": "update", "set_values": {"quantity": 9}, "where_values": {"order_no": "SO-001"}},
    )
    assert r2.status_code == 403

    r3 = client.post(
        "/api/actions/exec-command",
        headers=hdr,
        json={"command_code": "cmd_device_check", "mode": "sync", "params": {}},
    )
    assert r3.status_code == 403

    r4 = client.post(
        "/api/actions/writeback-rollback",
        headers=hdr,
        json={"batch_id": "nonexistent_batch"},
    )
    assert r4.status_code == 403

    r5 = client.post(
        "/api/actions/commands",
        headers=hdr,
        json={"code": "cmd_illegal_viewer", "name": "越权指令", "kind": "python", "template": "result = 1"},
    )
    assert r5.status_code == 403


def test_writeback_approval_workflow_and_insert() -> None:
    """验证审批后落库队列（提交未落库 -> 管理员批准真实落库 -> 一键回滚）与行内新增记录 (mode=insert)。"""
    ds_before = execute_dataset_by_code("sales", {}, limit=10, use_cache=True)
    row0 = ds_before["rows"][0]
    order_no = row0["order_no"]
    orig_qty = int(row0["quantity"])
    target_qty = orig_qty + 5

    # 1. 提交审批单（不直接写库）
    sub = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "allowed_fields": ["quantity"],
            "require_approval": True,
            "reason": "审批流测试",
            "updates": [{"field": "quantity", "value": target_qty, "pk_field": "order_no", "pk_value": order_no}],
        },
    )
    assert sub.status_code == 200, sub.text
    sd = sub.json()
    assert sd["pending_approval"] is True
    uid = sd["approval_uid"]

    # 确认尚未落库
    ds_mid = execute_dataset_by_code("sales", {}, limit=10, use_cache=False)
    assert next(r for r in ds_mid["rows"] if r["order_no"] == order_no)["quantity"] == orig_qty

    # 确认审批列表可见
    apv_list = client.get("/api/actions/writeback-approvals", params={"status": "pending"})
    assert apv_list.status_code == 200
    assert any(a["approval_uid"] == uid for a in apv_list.json()["items"])

    # 2. 管理员批准落库
    rev = client.post(f"/api/actions/writeback-approvals/{uid}/review", json={"approve": True, "review_note": "同意"})
    assert rev.status_code == 200, rev.text
    batch_id = rev.json()["writeback"]["batch_id"]
    ds_after = execute_dataset_by_code("sales", {}, limit=10, use_cache=True)
    assert next(r for r in ds_after["rows"] if r["order_no"] == order_no)["quantity"] == target_qty

    # 3. 回滚恢复原值
    rb = client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})
    assert rb.status_code == 200, rb.text
    ds_res = execute_dataset_by_code("sales", {}, limit=10, use_cache=True)
    assert next(r for r in ds_res["rows"] if r["order_no"] == order_no)["quantity"] == orig_qty

    # 4. 测试行内新增记录 (mode=insert) 及一键撤销删除
    new_ord = f"SO-T{secrets.token_hex(3).upper()}"
    ins = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "mode": "insert",
            "reason": "行内新增测试",
            "updates": [{"values": {"order_no": new_ord, "order_date": "2026-12-02", "quarter": "2026Q4", "region": "华东", "category": "测试", "product_name": "测试设备", "customer": "客户A", "salesperson": "张三", "quantity": 3, "unit_price": 100.0, "amount": 300.0, "profit": 60.0, "margin_pct": 20.0, "status": "正常"}}],
        },
    )
    assert ins.status_code == 200, ins.text
    ins_batch = ins.json()["batch_id"]
    rb_ins = client.post("/api/actions/writeback-rollback", json={"batch_id": ins_batch})
    assert rb_ins.status_code == 200, rb_ins.text


def test_precise_cache_invalidation() -> None:
    """验证回写 sales 仅失效 sales 缓存，不误伤无关数据集 kpi_monthly 的缓存命中。"""
    execute_dataset_by_code("sales", {}, limit=10, use_cache=True)
    execute_dataset_by_code("kpi_monthly", {}, limit=10, use_cache=True)
    # 二次读取确认 kpi_monthly 已命中缓存
    kpi_hit1 = execute_dataset_by_code("kpi_monthly", {}, limit=10, use_cache=True)
    assert kpi_hit1["cached"] is True

    # 回写 sales 一条记录
    sales_row = execute_dataset_by_code("sales", {}, limit=5, use_cache=True)["rows"][0]
    wb = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "updates": [{"field": "quantity", "value": int(sales_row["quantity"]) + 1, "pk_field": "order_no", "pk_value": sales_row["order_no"]}],
        },
    )
    assert wb.status_code == 200, wb.text
    batch_id = wb.json()["batch_id"]
    try:
        # sales 缓存必须失效 (cached=False)，但 kpi_monthly 缓存应仍命中 (cached=True)
        sales_after = execute_dataset_by_code("sales", {}, limit=10, use_cache=True)
        kpi_after = execute_dataset_by_code("kpi_monthly", {}, limit=10, use_cache=True)
        assert sales_after["cached"] is False
        assert kpi_after["cached"] is True
    finally:
        client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})


def test_call_report_py_and_ai_gen_interactions() -> None:
    """验证大屏调用含 =PY() 报表多变量测算接口与 AI 一句话生成 Signal-Slot 联动接口。"""
    # 1. 创建一张临时含 =PY() 的测算报表
    ts = now_iso()
    code = f"rpt_py_calc_{secrets.token_hex(3)}"
    cfg = {
        "sheets": [
            {
                "name": "测算",
                "rows": 3,
                "cols": 3,
                "cells": {
                    "0,0": {"value": "基准"},
                    "0,1": {"value": 100},
                    "0,2": {"value": "=PY: def f(x, rate): return round(x * (1 + rate / 100.0), 2)\nresult = f(B1, num(param('rate', 10), 10))"},
                },
            }
        ]
    }
    with get_meta_conn() as conn:
        cur = conn.execute(
            "INSERT INTO reports (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'report', 'general', '', ?, ?, ?)",
            ("临时PY测算表", code, json.dumps(cfg, ensure_ascii=False), ts, ts),
        )
        rpt_id = int(cur.lastrowid)
    try:
        resp = client.post(
            "/api/actions/call-report-py",
            json={"report_id": rpt_id, "params": {"rate": 25}, "target_cells": ["C1"]},
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["ok"] is True
        assert data["cells"]["C1"] == 125.0
        assert data["primary_value"] == 125.0
    finally:
        with get_meta_conn() as conn:
            conn.execute("DELETE FROM reports WHERE id = ?", (rpt_id,))

    # 2. 验证 AI 一句话生成 Signal-Slot 联动规则
    ai_res = client.post(
        "/api/ai/gen-interactions",
        json={
            "prompt": "滑块变化时更新负荷条，超过 90 把状态灯变红并写入终端",
            "widgets": [
                {"id": "w_slider", "type": "ctrl_slider", "title": "预警阈值"},
                {"id": "w_prog", "type": "ctrl_progress_bar", "title": "当前负荷条"},
                {"id": "w_led", "type": "ctrl_led", "title": "运行状态灯"},
                {"id": "w_log", "type": "ctrl_log", "title": "指令回显终端"},
            ],
            "vars": {"threshold": 75},
        },
    )
    assert ai_res.status_code == 200, ai_res.text
    rules = ai_res.json()["interactions"]
    assert len(rules) >= 3
    assert any(r["sourceId"] == "w_slider" and r["targetId"] == "w_prog" for r in rules)
    led_rule = next(r for r in rules if r["targetId"] == "w_led")
    assert led_rule["params"]["value"] == "danger"
    assert led_rule["condition"]["op"] == "gt" and led_rule["condition"]["right"] == "90"
