"""v20.0 三大核心能力全链路自动化测试：
1. 时序数据库（TDengine / InfluxDB / ClickHouse）高频采集、行协议写入、降采样查询、元数据发现与一键物化数据集；
2. 自然语言取数（NL2SQL 直连原始库表）与初期建模草稿包生成（预览 + 一键落库生成数据集/报表/大屏/文档）；
3. 边缘站区与总部中心库的断网本地缓存（Outbox）、断网演练、恢复联网补传、冲突裁决策略与定时同步调度。
"""

from __future__ import annotations

import json
import uuid

from fastapi.testclient import TestClient

from backend.main import app
from backend.services.datasource_service import inspect_datasource_schema
from backend.services.scheduler_service import run_scheduled_job_now
from backend.services.tsdb_ingest_service import build_tsdb_downsample_query, parse_influx_line_protocol


def test_v20_tsdb_high_freq_ingest_downsample_and_materialize() -> None:
    """验证 TDengine / InfluxDB / ClickHouse 降采样查询构造、行协议写入、采集、降采样查询与物化数据集闭环。"""
    # 1. 三大时序引擎降采样语句构造
    q_td = build_tsdb_downsample_query("tdengine", "power_grid.st_meters", ["active_mw", "voltage_kv"], window="1m", agg_fn="avg")
    assert "INTERVAL(1m)" in q_td and "FILL(PREV)" in q_td and "AVG(active_mw)" in q_td

    q_ifx = build_tsdb_downsample_query("influxdb", "pv_bucket.inv_rt", ["dc_kw", "ac_kw"], window="10s", agg_fn="max")
    assert 'from(bucket: "pv_bucket")' in q_ifx and "aggregateWindow(every: 10s, fn: max" in q_ifx

    q_ch = build_tsdb_downsample_query("clickhouse", "grid_rt_events", ["load_mw"], window="5m", agg_fn="last")
    assert "toStartOfInterval(ts, INTERVAL 5 MINUTE)" in q_ch and "argMax(load_mw, ts)" in q_ch

    # 2. Influx Line Protocol 零依赖解析
    lp_pts = parse_influx_line_protocol(
        "substation,device_id=BAY-01,region=east active_mw=138.6,voltage_kv=221.4 1733100000000000000\n"
        "substation,device_id=BAY-02 active_mw=96.2i 1733100005000000000"
    )
    assert len(lp_pts) == 3
    assert lp_pts[0]["device_id"] == "BAY-01" and lp_pts[0]["metric"] == "active_mw" and abs(lp_pts[0]["value"] - 138.6) < 1e-6

    # 3. API 全链路：TDengine/InfluxDB 元数据发现、概览、新建任务、高频写入、单次采样、降采样查询、物化数据集、清理
    with TestClient(app) as client:
        ds_td = client.post(
            "/api/datasources",
            json={"name": f"ut_td_{uuid.uuid4().hex[:6]}", "type": "tdengine", "config": {"stable": "st_meters", "mockRows": [{"ts": "2026-12-02 10:00:00", "active_mw": 120.5}]}},
        )
        assert ds_td.status_code == 200
        td_sch = inspect_datasource_schema(ds_td.json()["id"])
        assert td_sch["tables"] and td_sch["tables"][0]["name"] == "st_meters"
        client.delete(f"/api/datasources/{ds_td.json()['id']}")

        ds_ifx = client.post(
            "/api/datasources",
            json={"name": f"ut_ifx_{uuid.uuid4().hex[:6]}", "type": "influxdb", "config": {"measurement": "inv_rt", "mockRows": [{"_time": "2026-12-02T10:00:00Z", "dc_kw": 88.2}]}},
        )
        assert ds_ifx.status_code == 200
        ifx_sch = inspect_datasource_schema(ds_ifx.json()["id"])
        assert ifx_sch["tables"] and ifx_sch["tables"][0]["name"] == "inv_rt"
        client.delete(f"/api/datasources/{ds_ifx.json()['id']}")

        ov = client.get("/api/tsdb/overview")
        assert ov.status_code == 200 and ov.json()["job_count"] >= 3

        code = f"ts_ut_{uuid.uuid4().hex[:6]}"
        cr = client.post(
            "/api/tsdb/jobs",
            json={
                "code": code,
                "name": "单测高频采集任务",
                "engine": "tdengine",
                "source_target": "ut_meters",
                "metrics": ["active_mw", "voltage_kv"],
                "interval_ms": 1000,
                "downsample_window": "1m",
                "agg_fn": "avg",
            },
        )
        assert cr.status_code == 200
        jid = cr.json()["id"]

        # 行协议 + JSON 混合高频推送
        ing = client.post(
            f"/api/tsdb/jobs/{code}/ingest",
            json={
                "points": [{"device_id": "DEV-A", "metric": "active_mw", "value": 102.5}],
                "line_protocol": "meters,device_id=DEV-A active_mw=107.5,voltage_kv=220.8",
            },
        )
        assert ing.status_code == 200 and ing.json()["ingested"] == 3

        # 触发单次高频采样
        pull = client.post(f"/api/tsdb/jobs/{jid}/pull", json={"simulate_points": 10})
        assert pull.status_code == 200 and pull.json()["ingested"] == 10

        # 原始点查询 + 1m 降采样聚合查询
        s_raw = client.get(f"/api/tsdb/jobs/{code}/samples?window=raw&limit=50")
        assert s_raw.status_code == 200 and s_raw.json()["total"] >= 13
        s_agg = client.get(f"/api/tsdb/jobs/{code}/samples?window=1m&agg=max&limit=50")
        assert s_agg.status_code == 200 and s_agg.json()["total"] >= 1 and "points" in s_agg.json()["fields"]

        # 一键宽表透视物化为平台标准数据集（指向独立 tsdb_cache.db），验证含多指标宽表列
        mat = client.post(f"/api/tsdb/jobs/{jid}/materialize?mode=pivot")
        assert mat.status_code == 200 and mat.json()["mode"] == "pivot"
        ds_id = mat.json()["dataset_id"]
        ds_code = mat.json()["dataset_code"]
        pv = client.post(f"/api/datasets/code/{ds_code}/query", json={"params": {}})
        assert pv.status_code == 200 and len(pv.json()["rows"]) >= 1
        assert {"ts", "device_id", "active_mw", "voltage_kv"} <= set(pv.json()["fields"])

        # 清理单测任务与物化数据集
        assert client.delete(f"/api/tsdb/jobs/{jid}").status_code == 200
        assert client.delete(f"/api/datasets/{ds_id}").status_code == 200


def test_v20_nl_to_sql_and_modeling_draft_generation() -> None:
    """验证自然语言直连原始表取数（NL2SQL 精准字段与表匹配）及一键辅助建模草稿包（预览 + 落库四件套）。"""
    with TestClient(app) as client:
        # 1. 自然语言按区域聚合排行：必须精准命中 amount（销售额）而非 quantity
        r1 = client.post("/api/nl/query", json={"question": "按区域统计销售额汇总并降序排行前5", "limit": 50})
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["ok"] is True
        assert d1["table_name"] == "sales_orders"
        assert "SUM(amount)" in d1["sql"], f"expected SUM(amount), got: {d1['sql']}"
        assert d1["row_count"] >= 1 and len(d1["fields"]) >= 2

        # 2. 自然语言带数值筛选条件：必须精准命中 temp_c > 50 而非 load_kw
        r2 = client.post("/api/nl/query", json={"question": "查询温度超过50的设备列表", "limit": 50})
        assert r2.status_code == 200 and r2.json()["ok"] is True
        assert "temp_c > 50" in r2.json()["sql"], f"expected temp_c > 50, got: {r2.json()['sql']}"

        # 3. 自然语言跨库匹配监测对象实测出力：必须精准命中 st_obj_daily_curves.actual_mw
        r3 = client.post("/api/nl/query", json={"question": "按监测对象统计实测出力最大值前6", "limit": 50})
        assert r3.status_code == 200 and r3.json()["ok"] is True
        assert r3.json()["table_name"] == "st_obj_daily_curves"
        assert "MAX(actual_mw)" in r3.json()["sql"], f"expected MAX(actual_mw), got: {r3.json()['sql']}"

        # 3. 草稿包预审模式（save=False 不落库）
        pr = client.post(
            "/api/nl/draft",
            json={
                "prompt": "按区域统计销售额汇总前5",
                "targets": ["dataset", "report", "dashboard", "document"],
                "scene_code": "general",
                "save": False,
            },
        )
        assert pr.status_code == 200
        pd = pr.json()
        assert pd["saved"] is False
        assert {"dataset", "report", "dashboard", "document"} <= set(pd["drafts"].keys())

        # 4. 草稿包一键落库模式（save=True 原子创建四件套且全部可渲染）
        sv = client.post(
            "/api/nl/draft",
            json={
                "prompt": "按区域统计销售额汇总前5",
                "targets": ["dataset", "report", "dashboard", "document"],
                "scene_code": "general",
                "save": True,
            },
        )
        assert sv.status_code == 200
        created = sv.json()["created"]
        assert {"dataset", "report", "dashboard", "document"} <= set(created.keys())

        # 验证生成的报表、大屏、文档均可正常渲染
        assert client.post(f"/api/reports/{created['report']['id']}/render", json={"params": {}}).status_code == 200
        assert client.post(f"/api/dashboards/{created['dashboard']['id']}/data", json={"params": {}}).status_code == 200
        assert client.post(f"/api/documents/{created['document']['id']}/render", json={"params": {}}).status_code == 200

        # 清理测试创建的模板与数据集
        client.delete(f"/api/reports/{created['report']['id']}")
        client.delete(f"/api/dashboards/{created['dashboard']['id']}")
        client.delete(f"/api/documents/{created['document']['id']}")
        client.delete(f"/api/datasets/{created['dataset']['id']}")


def test_v20_edge_sync_offline_buffer_resume_and_conflicts() -> None:
    """验证边缘站区断网缓存、断网演练保底、恢复联网补传、冲突策略（hq_wins/lww/append_only）与定时同步。"""
    with TestClient(app) as client:
        ov = client.get("/api/edge-sync/overview")
        assert ov.status_code == 200 and ov.json()["node_count"] >= 2

        ncode = f"edge_ut_{uuid.uuid4().hex[:6]}"
        cr = client.post(
            "/api/edge-sync/nodes",
            json={
                "node_code": ncode,
                "node_name": "单测野外边缘站",
                "region": "测试片区",
                "hq_endpoint": "local://hq",
                "cron_expr": "*/5 * * * *",
                "conflict_policy": "lww",
                "sync_tables": ["edge_telemetry"],
            },
        )
        assert cr.status_code == 200

        # 1. 切换为断网模式并写入 2 条边缘变更
        net_off = client.post(f"/api/edge-sync/nodes/{ncode}/network", json={"network_mode": "offline_sim"})
        assert net_off.status_code == 200 and net_off.json()["status"] == "offline"

        enq = client.post(
            f"/api/edge-sync/nodes/{ncode}/enqueue",
            json={
                "items": [
                    {"table_name": "edge_telemetry", "record_key": "k1", "payload": {"mw": 101.2}},
                    {"table_name": "edge_telemetry", "record_key": "k2", "payload": {"mw": 118.4}},
                ]
            },
        )
        assert enq.status_code == 200 and enq.json()["buffered_offline"] is True and enq.json()["pending_count"] == 2

        # 2. 断网状态下尝试同步：返回 offline_buffered 且缓存 0 丢失
        s_off = client.post(f"/api/edge-sync/nodes/{ncode}/sync")
        assert s_off.status_code == 200 and s_off.json()["status"] == "offline_buffered" and s_off.json()["synced"] == 0
        outbox_before = client.get(f"/api/edge-sync/outbox?node_code={ncode}&status=pending").json()
        assert len(outbox_before) == 2

        # 3. 恢复在线并触发补传：2 条全部同步落盘总部归档库
        net_on = client.post(f"/api/edge-sync/nodes/{ncode}/network", json={"network_mode": "online"})
        assert net_on.status_code == 200 and net_on.json()["status"] == "online"

        s_on = client.post(f"/api/edge-sync/nodes/{ncode}/sync")
        assert s_on.status_code == 200 and s_on.json()["status"] == "ok" and s_on.json()["synced"] == 2
        hq_recs = client.get(f"/api/edge-sync/hq-records?node_code={ncode}").json()
        assert len(hq_recs) == 2

        # 4. 验证 hq_wins 冲突策略：更新同一 record_key=k1，总部应保留旧值并标为 conflict
        client.put(f"/api/edge-sync/nodes/{ncode}", json={"node_name": "单测野外边缘站", "conflict_policy": "hq_wins"})
        client.post(
            f"/api/edge-sync/nodes/{ncode}/enqueue",
            json={"items": [{"table_name": "edge_telemetry", "record_key": "k1", "payload": {"mw": 999.9}}]},
        )
        s_conf = client.post(f"/api/edge-sync/nodes/{ncode}/sync")
        assert s_conf.status_code == 200 and s_conf.json()["conflicts"] == 1 and s_conf.json()["status"] == "partial"
        k1_hq = next(r for r in client.get(f"/api/edge-sync/hq-records?node_code={ncode}").json() if r["record_key"] == "k1")
        assert json.loads(k1_hq["payload_json"])["mw"] == 101.2

        # 5. 验证定时任务 job_type='edge_sync' 调度执行闭环
        client.put(f"/api/edge-sync/nodes/{ncode}", json={"node_name": "单测野外边缘站", "conflict_policy": "lww"})
        client.post(
            f"/api/edge-sync/nodes/{ncode}/enqueue",
            json={"items": [{"table_name": "edge_telemetry", "record_key": "k3", "payload": {"mw": 132.0}}]},
        )
        jb = client.post(
            "/api/jobs",
            json={
                "name": f"边缘定时补传_{ncode}",
                "job_type": "edge_sync",
                "dataset_code": ncode,
                "params_json": json.dumps({"node_code": ncode}),
                "cron_expr": "*/5 * * * *",
                "interval_minutes": 5,
            },
        )
        assert jb.status_code == 200
        job_id = jb.json()["id"]
        run_res = run_scheduled_job_now(job_id)
        assert run_res["status"] == "ok" and "成功 1 条" in run_res["message"]

        # 6. 验证循环分批排空（batch_limit=10，一次同步 23 条自动分 3 批清空）与 HQ→Edge 模板下发
        client.put(f"/api/edge-sync/nodes/{ncode}", json={"node_name": "单测野外边缘站", "batch_limit": 10, "conflict_policy": "lww"})
        bulk_items = [{"table_name": "edge_telemetry", "record_key": f"bulk_{i}", "payload": {"mw": 50 + i}} for i in range(23)]
        client.post(f"/api/edge-sync/nodes/{ncode}/enqueue", json={"items": bulk_items})
        s_bulk = client.post(f"/api/edge-sync/nodes/{ncode}/sync")
        assert s_bulk.status_code == 200 and s_bulk.json()["synced"] == 23 and s_bulk.json()["batches"] >= 3

        tpl_res = client.post(f"/api/edge-sync/nodes/{ncode}/pull-templates")
        assert tpl_res.status_code == 200 and tpl_res.json()["direction"] == "hq_to_edge" and tpl_res.json()["template_count"] >= 10

        # 7. 验证业务回写自动桥接 Outbox 钩子
        from backend.services.edge_sync_service import bridge_writeback_to_edge_nodes
        bridged = bridge_writeback_to_edge_nodes("edge_telemetry", "wb_test_01", [{"pk_field": "id", "pk_value": "99", "field": "mw", "before": 10, "after": 20}])
        assert bridged >= 1

        # 清理单测节点与定时任务
        client.delete(f"/api/jobs/{job_id}")
        assert client.delete(f"/api/edge-sync/nodes/{ncode}").status_code == 200


def test_v20_manual_pdf_fingerprint_cache_hit() -> None:
    """验证 A4 说明书 PDF 指纹缓存：二次请求命中 X-Manual-Cache: HIT 且极速响应。"""
    import time as _time

    with TestClient(app) as client:
        r1 = client.get("/api/help/download?format=pdf")
        assert r1.status_code == 200 and r1.content.startswith(b"%PDF-")
        t0 = _time.perf_counter()
        r2 = client.get("/api/help/download?format=pdf")
        dt_ms = (_time.perf_counter() - t0) * 1000.0
        assert r2.status_code == 200 and r2.headers.get("x-manual-cache") == "HIT"
        assert len(r2.content) == len(r1.content)
        assert dt_ms < 1500.0, f"cached PDF too slow: {dt_ms:.1f}ms"
