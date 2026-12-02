"""v18.1 交互式组件原刷新路径反向回写、曲线批量原子回写、审计回滚与分享权限门禁自动化测试。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from backend.db import get_meta_conn
from backend.main import app, bootstrap_storage
from backend.services.datasource_service import execute_dataset_by_code

bootstrap_storage()
client = TestClient(app)


def test_resolve_dataset_writeback_meta() -> None:
    """验证单表数据集自动沿原刷新路径溯源物理表与列，聚合查询安全拒绝自动猜表。"""
    r1 = client.get("/api/actions/dataset-writeback-meta", params={"dataset_code": "sales"})
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    assert d1["ok"] is True
    assert d1["auto_writable"] is True
    assert d1["table_name"] == "sales_orders"
    assert "amount" in d1["columns"] and "order_no" in d1["columns"]

    r2 = client.get("/api/actions/dataset-writeback-meta", params={"dataset_code": "kpi_monthly"})
    assert r2.status_code == 200, r2.text
    d2 = r2.json()
    assert d2["auto_writable"] is True
    assert d2["table_name"] == "monthly_kpi"
    assert "month" in d2["columns"] and "revenue" in d2["columns"]

    # region_summary 含 GROUP BY 聚合，必须拒绝自动猜表
    r3 = client.get("/api/actions/dataset-writeback-meta", params={"dataset_code": "region_summary"})
    assert r3.status_code == 200, r3.text
    d3 = r3.json()
    assert d3["auto_writable"] is False


def test_dataset_writeback_single_and_rollback() -> None:
    """验证单条双击修改回写、缓存失效后立即可见新值、审计记录完整、并可一键回滚恢复原值。"""
    # 先查一条原始记录（同时预热 query_cache）
    ds_before = execute_dataset_by_code("sales", {}, limit=20, use_cache=True)
    row0 = ds_before["rows"][0]
    order_no = row0["order_no"]
    orig_qty = row0["quantity"]
    new_qty = int(orig_qty) + 7

    wb = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "allowed_fields": ["quantity", "amount", "status"],
            "reason": "单元测试双击修改数量",
            "widget_id": "w_tbl_orders",
            "widget_type": "table",
            "updates": [{"field": "quantity", "value": new_qty, "pk_field": "order_no", "pk_value": order_no}],
        },
    )
    assert wb.status_code == 200, wb.text
    wdata = wb.json()
    assert wdata["ok"] is True
    assert wdata["table_name"] == "sales_orders"
    assert wdata["affected_rows"] >= 1
    batch_id = wdata["batch_id"]
    assert wdata["diffs"][0]["before"] == orig_qty
    assert wdata["diffs"][0]["after"] == new_qty

    # 验证缓存已失效，重新查询数据集立即拿到新值
    ds_after = execute_dataset_by_code("sales", {}, limit=20, use_cache=True)
    hit_row = next(r for r in ds_after["rows"] if r["order_no"] == order_no)
    assert hit_row["quantity"] == new_qty

    # 验证审计列表包含该批次
    aud = client.get("/api/actions/writeback-audit", params={"limit": 20})
    assert aud.status_code == 200
    assert any(b["batch_id"] == batch_id for b in aud.json()["items"])

    # 一键撤销回滚恢复原值
    rb = client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})
    assert rb.status_code == 200, rb.text
    assert rb.json()["ok"] is True

    ds_restored = execute_dataset_by_code("sales", {}, limit=20, use_cache=True)
    restored_row = next(r for r in ds_restored["rows"] if r["order_no"] == order_no)
    assert restored_row["quantity"] == orig_qty


def test_dataset_writeback_batch_curve_drag() -> None:
    """模拟曲线连续拖拽修改 3 个月份数据点原子提交，并验证一键批量回滚恢复。"""
    ds_before = execute_dataset_by_code("kpi_monthly", {}, limit=12, use_cache=True)
    rows = ds_before["rows"][:3]
    assert len(rows) >= 2

    updates = [
        {"field": "revenue", "value": float(r["revenue"]) + 1234.0, "pk_field": "month", "pk_value": r["month"]}
        for r in rows
    ]
    wb = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "kpi_monthly",
            "pk_override": "month",
            "min_val": 0,
            "reason": "曲线连续拖拽微调测试",
            "widget_id": "w_line_kpi",
            "widget_type": "line",
            "updates": updates,
        },
    )
    assert wb.status_code == 200, wb.text
    res = wb.json()
    assert res["updated_items"] == len(rows)
    assert res["affected_rows"] == len(rows)
    batch_id = res["batch_id"]

    # 校验回滚恢复全部原值
    rb = client.post("/api/actions/writeback-rollback", json={"batch_id": batch_id})
    assert rb.status_code == 200, rb.text
    ds_restored = execute_dataset_by_code("kpi_monthly", {}, limit=12, use_cache=True)
    restored_map = {r["month"]: float(r["revenue"]) for r in ds_restored["rows"]}
    for r in rows:
        assert abs(restored_map[r["month"]] - float(r["revenue"])) < 1e-6


def test_dataset_writeback_security_guards() -> None:
    """验证非白名单字段、数值越界、缺失 WHERE 条件、非法列名与只读分享链接安全拦截。"""
    # 1. 非白名单列拦截
    r_wl = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "allowed_fields": ["quantity"],
            "updates": [{"field": "amount", "value": 999, "pk_field": "order_no", "pk_value": "SO-001"}],
        },
    )
    assert r_wl.status_code == 400

    # 2. 数值越界拦截
    r_rng = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "kpi_monthly",
            "pk_override": "month",
            "min_val": 0,
            "max_val": 1000,
            "updates": [{"field": "revenue", "value": 999999, "pk_field": "month", "pk_value": "2026-01"}],
        },
    )
    assert r_rng.status_code == 400

    # 3. 无 WHERE / 空主键值拦截
    r_no_wh = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "updates": [{"field": "quantity", "value": 10, "pk_field": "order_no", "pk_value": ""}],
        },
    )
    assert r_no_wh.status_code == 400

    # 4. SQL 注入非法列名拦截
    r_inj = client.post(
        "/api/actions/dataset-writeback",
        json={
            "dataset_code": "sales",
            "pk_override": "order_no",
            "updates": [{"field": "quantity; DROP TABLE sales_orders--", "value": 1, "pk_field": "order_no", "pk_value": "SO-001"}],
        },
    )
    assert r_inj.status_code == 400

    # 5. 只读分享链接 (allow_actions=False) 必须 403 拦截写库与受控指令
    with get_meta_conn() as conn:
        dash = conn.execute("SELECT id FROM dashboards LIMIT 1").fetchone()
    assert dash is not None
    sh = client.post(
        "/api/shares",
        json={"target_type": "dashboard", "target_id": int(dash["id"]), "expire_hours": 1, "allow_export": True, "allow_actions": False},
    )
    assert sh.status_code == 200, sh.text
    tok = sh.json()["token"]
    try:
        r_forbid_wb = client.post(
            "/api/actions/dataset-writeback",
            headers={"X-Share-Token": tok},
            json={
                "dataset_code": "sales",
                "pk_override": "order_no",
                "updates": [{"field": "quantity", "value": 5, "pk_field": "order_no", "pk_value": "SO-001"}],
            },
        )
        assert r_forbid_wb.status_code == 403
        r_forbid_cmd = client.post(
            "/api/actions/exec-command",
            headers={"X-Share-Token": tok},
            json={"command_code": "cmd_device_check", "mode": "sync", "params": {}},
        )
        assert r_forbid_cmd.status_code == 403
    finally:
        client.delete(f"/api/shares/{tok}")
