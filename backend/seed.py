"""预置数据源、数据集、数据字典、报表模板与 大屏种子数据模块（支持幂等升级）。"""

from __future__ import annotations

import json
from backend.db import get_meta_conn, get_sample_db_path, now_iso


SEED_ALL_VERSION = "v24.9.2"
_BUILTIN_SQLITE_NAMES = (
    "sample_business.db",
    "energy_demo.db",
    "industry_demo.db",
    "spatiotemporal_demo.db",
    "v22_showcase.db",
)


def _heal_builtin_sqlite_paths(conn: Any, ts: str) -> None:
    """轻量自愈 5 大内置 SQLite 示范库数据源路径（目录迁移后仍保证零报错）。"""
    from pathlib import Path
    from backend.db import get_data_dir

    data_dir = get_data_dir()
    rows = conn.execute("SELECT id, config_json FROM datasources WHERE type = 'sqlite'").fetchall()
    for row in rows:
        try:
            cfg = json.loads(row["config_json"] or "{}")
        except Exception:
            continue
        cur_p = str(cfg.get("path") or "").strip()
        if not cur_p:
            continue
        fname = Path(cur_p).name.lower()
        if fname in _BUILTIN_SQLITE_NAMES:
            expected = str(data_dir / fname)
            if cur_p != expected and Path(expected).exists():
                cfg["path"] = expected
                conn.execute(
                    "UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(cfg, ensure_ascii=False), ts, row["id"]),
                )


def seed_initial_data() -> None:
    """确保内置示例数据源、数据集、字典、报表模板与 大屏就绪（幂等写入，带版本门控快路径与路径自愈）。"""
    with get_meta_conn() as conn:
        ts = now_iso()
        sample_db = str(get_sample_db_path())

        # 版本门控快路径：先自愈内置示例库路径，若已完成当前版本全量初始化且核心三端资产非空，跳过耗时的重复幂等扫描
        try:
            _heal_builtin_sqlite_paths(conn, ts)
            ver_row = conn.execute("SELECT value_json FROM system_settings WHERE key = 'seed_all_ver'").fetchone()
            if ver_row and str(ver_row["value_json"] or "") == SEED_ALL_VERSION:
                c_dash = conn.execute("SELECT COUNT(*) FROM dashboards").fetchone()[0]
                c_rpt = conn.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
                c_doc = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
                if c_dash > 0 and c_rpt > 0 and c_doc > 0:
                    return
        except Exception:
            pass

        # 1. 确保预置数据源存在（若内置示例库指向旧目录路径则自动自愈为当前目录自身 sample_business.db）
        sqlite_row = conn.execute(
            "SELECT id, config_json FROM datasources WHERE type = 'sqlite' ORDER BY id LIMIT 1"
        ).fetchone()
        if sqlite_row:
            sqlite_ds_id = sqlite_row["id"]
            try:
                ds_cfg = json.loads(sqlite_row["config_json"] or "{}")
            except Exception:
                ds_cfg = {}
            cur_p = str(ds_cfg.get("path") or "")
            if cur_p.lower().endswith("sample_business.db") and cur_p != sample_db:
                ds_cfg["path"] = sample_db
                conn.execute(
                    "UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(ds_cfg, ensure_ascii=False), ts, sqlite_ds_id),
                )
        else:
            cur = conn.execute(
                """
                INSERT INTO datasources (name, type, config_json, description, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    "内置业务示例库 (SQLite)",
                    "sqlite",
                    json.dumps({"path": sample_db}, ensure_ascii=False),
                    "内置销售订单、月度KPI、出库单、设备监测与漏斗/区域地理数据",
                    ts,
                    ts,
                ),
            )
            sqlite_ds_id = cur.lastrowid

        json_row = conn.execute(
            "SELECT id FROM datasources WHERE type = 'json' ORDER BY id LIMIT 1"
        ).fetchone()
        if json_row:
            json_ds_id = json_row["id"]
        else:
            cur_json = conn.execute(
                """
                INSERT INTO datasources (name, type, config_json, description, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    "静态指标快照 (JSON)",
                    "json",
                    json.dumps(
                        {
                            "data": [
                                {"dept": "研发中心", "budget": 1800000, "actual": 1620000, "rate": 90.0},
                                {"dept": "华东大区", "budget": 1200000, "actual": 1290000, "rate": 107.5},
                                {"dept": "华北大区", "budget": 950000, "actual": 910000, "rate": 95.8},
                                {"dept": "华南大区", "budget": 1100000, "actual": 1185000, "rate": 107.7},
                                {"dept": "西南大区", "budget": 850000, "actual": 798000, "rate": 93.9},
                            ]
                        },
                        ensure_ascii=False,
                    ),
                    "无需外部数据库的 JSON 数据源示例",
                    ts,
                    ts,
                ),
            )
            json_ds_id = cur_json.lastrowid

        # 2. 幂等补齐预置数据字典
        dicts_seed = [
            (
                "回款状态字典",
                "order_status",
                "static",
                None,
                json.dumps(
                    [
                        {"value": "已回款", "label": "已回款 ✓", "color": "#047857"},
                        {"value": "已发货", "label": "已发货 →", "color": "#1D4ED8"},
                        {"value": "待回款", "label": "待回款 !", "color": "#B45309"},
                    ],
                    ensure_ascii=False,
                ),
                "",
                "销售订单回款状态语义映射",
            ),
            (
                "大区动态字典(SQL)",
                "region_dict",
                "sql",
                sqlite_ds_id,
                "[]",
                "SELECT DISTINCT region AS value, region AS label FROM sales_orders ORDER BY region",
                "由 SQLite 实时读取的销售区域下拉字典",
            ),
            (
                "设备健康度字典",
                "health_status",
                "static",
                None,
                json.dumps(
                    [
                        {"value": "正常", "label": "正常运行", "color": "#047857"},
                        {"value": "预警", "label": "阈值预警", "color": "#B45309"},
                        {"value": "告警", "label": "严重告警", "color": "#DC2626"},
                    ],
                    ensure_ascii=False,
                ),
                "",
                "主站设备健康状态字典",
            ),
        ]
        for d_name, d_code, d_type, d_ds, d_items, d_sql, d_desc in dicts_seed:
            conn.execute(
                """
                INSERT OR IGNORE INTO dictionaries (
                    name, code, type, datasource_id, items_json, sql_text, description, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (d_name, d_code, d_type, d_ds, d_items, d_sql, d_desc, ts, ts),
            )

        # 3. 幂等补齐预置数据集（支持动态参数与缓存 TTL 配置）
        datasets = [
            (
                sqlite_ds_id,
                "销售订单明细",
                "sales",
                "sql",
                (
                    "SELECT order_no, order_date, quarter, region, category, product_name, "
                    "customer, salesperson, quantity, unit_price, amount, profit, margin_pct, status "
                    "FROM sales_orders "
                    "WHERE (:region = '' OR region = :region) "
                    "AND (:quarter = '' OR quarter = :quarter) "
                    "AND (:start_date = '' OR order_date >= :start_date) "
                    "AND (:end_date = '' OR order_date <= :end_date) "
                    "ORDER BY region, order_date"
                ),
                json.dumps(
                    [
                        {"name": "region", "label": "区域", "type": "select", "dictCode": "region_dict", "default": "", "options": ["", "华东", "华北", "华南", "西南"]},
                        {"name": "quarter", "label": "季度", "type": "select", "default": "", "options": ["", "Q1", "Q2", "Q3", "Q4"]},
                        {"name": "start_date", "label": "开始日期", "type": "date", "default": ""},
                        {"name": "end_date", "label": "结束日期", "type": "date", "default": ""},
                    ],
                    ensure_ascii=False,
                ),
                json.dumps(
                    [
                        "order_no", "order_date", "quarter", "region", "category", "product_name",
                        "customer", "salesperson", "quantity", "unit_price", "amount", "profit",
                        "margin_pct", "status",
                    ],
                    ensure_ascii=False,
                ),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "区域季度交叉汇总",
                "sales_cross",
                "sql",
                (
                    "SELECT region, quarter, ROUND(SUM(amount), 2) AS amount, "
                    "ROUND(SUM(profit), 2) AS profit, SUM(quantity) AS qty "
                    "FROM sales_orders "
                    "WHERE (:category = '' OR category = :category) "
                    "GROUP BY region, quarter ORDER BY region, quarter"
                ),
                json.dumps(
                    [
                        {"name": "category", "label": "产品线", "type": "select", "default": "", "options": ["", "智能终端", "传感仪表", "储能控制", "软件平台"]}
                    ],
                    ensure_ascii=False,
                ),
                json.dumps(["region", "quarter", "amount", "profit", "qty"], ensure_ascii=False),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "出库单明细",
                "dispatch",
                "sql",
                (
                    "SELECT dispatch_no, dispatch_date, warehouse, customer, receiver, phone, "
                    "sku_code, item_name, spec, unit, qty, unit_price, line_total, remark "
                    "FROM warehouse_dispatch ORDER BY id"
                ),
                "[]",
                json.dumps(
                    [
                        "dispatch_no", "dispatch_date", "warehouse", "customer", "receiver",
                        "phone", "sku_code", "item_name", "spec", "unit", "qty",
                        "unit_price", "line_total", "remark",
                    ],
                    ensure_ascii=False,
                ),
                json.dumps({"cacheTtl": 60}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "月度经营KPI趋势",
                "kpi_monthly",
                "sql",
                (
                    "SELECT month, revenue, target, achieve_rate, orders_count, "
                    "new_customers, on_time_rate FROM monthly_kpi ORDER BY month"
                ),
                "[]",
                json.dumps(
                    ["month", "revenue", "target", "achieve_rate", "orders_count", "new_customers", "on_time_rate"],
                    ensure_ascii=False,
                ),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "区域营收排行",
                "region_summary",
                "sql",
                (
                    "SELECT region, ROUND(SUM(amount), 2) AS total_amount, "
                    "ROUND(SUM(profit), 2) AS total_profit, COUNT(*) AS order_cnt "
                    "FROM sales_orders "
                    "WHERE (:region = '' OR region = :region) "
                    "GROUP BY region ORDER BY total_amount DESC"
                ),
                json.dumps([{"name": "region", "label": "区域", "type": "select", "default": "", "options": ["", "华东", "华北", "华南", "西南"]}], ensure_ascii=False),
                json.dumps(["region", "total_amount", "total_profit", "order_cnt"], ensure_ascii=False),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "品类营收占比",
                "category_share",
                "sql",
                (
                    "SELECT category, ROUND(SUM(amount), 2) AS total_amount, "
                    "ROUND(AVG(margin_pct), 2) AS avg_margin "
                    "FROM sales_orders "
                    "WHERE (:region = '' OR region = :region) "
                    "GROUP BY category ORDER BY total_amount DESC"
                ),
                json.dumps([{"name": "region", "label": "区域", "type": "select", "default": "", "options": ["", "华东", "华北", "华南", "西南"]}], ensure_ascii=False),
                json.dumps(["category", "total_amount", "avg_margin"], ensure_ascii=False),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "设备负荷监测",
                "equip_metrics",
                "sql",
                (
                    "SELECT station, device_code, device_type, load_kw, efficiency_pct, "
                    "temp_c, uptime_hrs, health_status FROM equipment_metrics "
                    "WHERE (:region = '' OR station LIKE :region || '%') "
                    "ORDER BY id"
                ),
                json.dumps([{"name": "region", "label": "区域", "type": "select", "default": "", "options": ["", "华东", "华北", "华南", "西南"]}], ensure_ascii=False),
                json.dumps(
                    ["station", "device_code", "device_type", "load_kw", "efficiency_pct", "temp_c", "uptime_hrs", "health_status"],
                    ensure_ascii=False,
                ),
                json.dumps({"cacheTtl": 15}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "商机转化漏斗",
                "funnel_stage",
                "sql",
                "SELECT stage, count, conversion_pct FROM sales_funnel ORDER BY id",
                "[]",
                json.dumps(["stage", "count", "conversion_pct"], ensure_ascii=False),
                json.dumps({"cacheTtl": 60}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "全国大区地理节点",
                "region_geo",
                "sql",
                (
                    "SELECT region, city, lon, lat, revenue, orders_cnt, load_mw "
                    "FROM region_geo_nodes "
                    "WHERE (:region = '' OR region = :region) "
                    "ORDER BY revenue DESC"
                ),
                json.dumps([{"name": "region", "label": "区域", "type": "select", "default": "", "options": ["", "华东", "华北", "华南", "西南"]}], ensure_ascii=False),
                json.dumps(["region", "city", "lon", "lat", "revenue", "orders_cnt", "load_mw"], ensure_ascii=False),
                json.dumps({"cacheTtl": 30}, ensure_ascii=False),
            ),
            (
                json_ds_id,
                "部门预算执行(JSON)",
                "dept_budget",
                "json",
                "",
                "[]",
                json.dumps(["dept", "budget", "actual", "rate"], ensure_ascii=False),
                json.dumps({"cacheTtl": 60}, ensure_ascii=False),
            ),
            (
                sqlite_ds_id,
                "部门预算在线填报",
                "budget_fill",
                "sql",
                "SELECT id, dept, quarter, budget_amount, actual_amount, owner, remark FROM budget_entries ORDER BY id",
                "[]",
                json.dumps(["id", "dept", "quarter", "budget_amount", "actual_amount", "owner", "remark"], ensure_ascii=False),
                json.dumps({"cacheTtl": 0, "computedColumns": [{"name": "exec_rate", "expr": "actual_amount * 100 / budget_amount"}]}, ensure_ascii=False),
            ),
        ]

        for ds_id, name, code, ds_type, query_text, params_json, fields_json, cfg_json in datasets:
            exists = conn.execute("SELECT id FROM datasets WHERE code = ?", (code,)).fetchone()
            if not exists:
                conn.execute(
                    """
                    INSERT INTO datasets (
                        datasource_id, name, code, type, query_text, params_json, fields_json,
                        config_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (ds_id, name, code, ds_type, query_text, params_json, fields_json, cfg_json, ts, ts),
                )
            elif code in ("sales", "region_summary", "category_share", "equip_metrics"):
                # 为已有核心数据集补全联动过滤参数与日期区间支持
                conn.execute(
                    "UPDATE datasets SET query_text = ?, params_json = ?, config_json = ? WHERE code = ?",
                    (query_text, params_json, cfg_json, code),
                )

        # 4. 预置报表模板（含组内小计、钻取、字典翻译、矢量条码/二维码）
        report_sales_cfg = {
            "datasetCodes": ["sales"],
            "params": [
                {"name": "region", "label": "区域", "type": "select", "dictCode": "region_dict", "default": "", "options": ["", "华东", "华北", "华南", "西南"]},
                {"name": "quarter", "label": "季度", "type": "select", "default": "", "options": ["", "Q1", "Q2", "Q3", "Q4"]},
                {"name": "start_date", "label": "起始日", "type": "date", "default": ""},
                {"name": "end_date", "label": "截止日", "type": "date", "default": ""},
            ],
            "printConfig": {
                "paper": "A4",
                "orientation": "landscape",
                "marginMm": 10,
                "showPageBreak": True,
                "bgImageUrl": "",
                "bgOpacity": 0.18,
            },
            "sheets": [
                {
                    "name": "销售明细分组汇总",
                    "rows": 14,
                    "cols": 10,
                    "freeze": {"row": 3, "col": 1},
                    "colWidths": {"0": 80, "1": 115, "2": 96, "3": 60, "4": 88, "5": 168, "6": 70, "7": 106, "8": 94, "9": 92},
                    "rowHeights": {"0": 36, "1": 24, "2": 28, "3": 26, "4": 28},
                    "merges": [
                        {"r1": 0, "c1": 0, "r2": 0, "c2": 9},
                        {"r1": 1, "c1": 0, "r2": 1, "c2": 4},
                        {"r1": 1, "c1": 5, "r2": 1, "c2": 9},
                        {"r1": 4, "c1": 0, "r2": 4, "c2": 5},
                    ],
                    "groupSubtotal": {
                        "enabled": True,
                        "label": "小计",
                        "labelCol": 1,
                        "bg": "#F1F5F9",
                        "aggregations": {"6": "sum", "7": "sum", "8": "avg"},
                    },
                    "conditionalFormats": [
                        {"range": "I4:I4", "operator": "lt", "value": 25, "color": "#DC2626", "bg": "#FEE2E2"},
                        {"range": "I4:I4", "operator": "gte", "value": 70, "color": "#047857", "bg": "#DCFCE7"},
                    ],
                    "cells": {
                        "0,0": {"value": "2026 年度销售订单分组小计汇总报表", "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1E3A8A", "color": "#FFFFFF"}},
                        "1,0": {"value": "统计口径：全区域签约订单（含组内小计与字典映射）", "style": {"fontSize": 11, "color": "#475569", "bg": "#F1F5F9", "align": "left"}},
                        "1,5": {"value": "单位：人民币 (元) / 毛利率 (%)", "style": {"fontSize": 11, "color": "#475569", "bg": "#F1F5F9", "align": "right"}},
                        "2,0": {"value": "区域", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "2,1": {"value": "订单号", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "2,2": {"value": "日期", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "2,3": {"value": "季度", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "2,4": {"value": "产品线", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "2,5": {"value": "产品名称", "style": {"bold": True, "bg": "#E2E8F0", "align": "left", "border": True}},
                        "2,6": {"value": "数量", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "2,7": {"value": "销售额 (元)", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "2,8": {"value": "毛利率 (%)", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "2,9": {"value": "回款状态", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "3,0": {"value": "#{sales.group(region)}", "style": {"bold": True, "align": "center", "bg": "#F8FAFC", "border": True}},
                        "3,1": {"value": "#{sales.order_no}", "style": {"align": "center", "border": True}},
                        "3,2": {"value": "#{sales.order_date}", "style": {"align": "center", "border": True}},
                        "3,3": {"value": "#{sales.quarter}", "style": {"align": "center", "border": True}},
                        "3,4": {"value": "#{sales.category}", "style": {"align": "center", "border": True}},
                        "3,5": {"value": "#{sales.product_name}", "style": {"align": "left", "border": True}},
                        "3,6": {"value": "#{sales.quantity}", "style": {"align": "right", "format": "int", "border": True}},
                        "3,7": {"value": "#{sales.amount}", "style": {"align": "right", "format": "currency", "border": True, "dataBar": True}},
                        "3,8": {"value": "#{sales.margin_pct}", "style": {"align": "right", "format": "number2", "border": True, "iconSet": True}},
                        "3,9": {"value": "#{sales.status}", "style": {"align": "center", "border": True, "dictCode": "order_status"}},
                        "4,0": {"value": "总计 / 均值", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "border": True}},
                        "4,6": {"value": "=SUM(G4:G4)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "int", "border": True}},
                        "4,7": {"value": "=SUM(H4:H4)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "currency", "border": True}},
                        "4,8": {"value": "=AVERAGE(I4:I4)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "number2", "border": True}},
                        "4,9": {"value": "=COUNT(B4:B4)", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "format": "int", "border": True}},
                    },
                }
            ],
        }

        report_cross_cfg = {
            "datasetCodes": ["sales_cross"],
            "params": [
                {"name": "category", "label": "产品线", "type": "select", "default": "", "options": ["", "智能终端", "传感仪表", "储能控制", "软件平台"]},
            ],
            "printConfig": {
                "paper": "A4",
                "orientation": "portrait",
                "marginMm": 12,
                "showPageBreak": True,
                "bgImageUrl": "",
                "bgOpacity": 0.18,
            },
            "sheets": [
                {
                    "name": "区域季度交叉表",
                    "rows": 12,
                    "cols": 8,
                    "freeze": {"row": 2, "col": 1},
                    "colWidths": {"0": 110, "1": 118, "2": 118, "3": 118, "4": 118, "5": 125},
                    "rowHeights": {"0": 34, "1": 28, "2": 28, "3": 28},
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 2}],
                    "conditionalFormats": [],
                    "cells": {
                        "0,0": {"value": "区域 × 季度 销售额交叉分析表（点击区域下钻明细）", "style": {"bold": True, "fontSize": 14, "align": "center", "bg": "#0F172A", "color": "#FFFFFF"}},
                        "1,0": {"value": "区域 \\ 季度", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "1,1": {"value": "#{sales_cross.across(quarter)}", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "1,2": {"value": "年度合计", "style": {"bold": True, "bg": "#CBD5E1", "align": "right", "border": True}},
                        "2,0": {
                            "value": "#{sales_cross.group(region)}",
                            "style": {
                                "bold": True,
                                "bg": "#F8FAFC",
                                "align": "center",
                                "border": True,
                                "drillReportCode": "rpt_sales_group",
                                "drillParamName": "region",
                            },
                        },
                        "2,1": {"value": "#{sales_cross.amount}", "style": {"align": "right", "format": "currency", "border": True}},
                        "2,2": {"value": "=SUM(B3:B3)", "style": {"bold": True, "bg": "#EFF6FF", "align": "right", "format": "currency", "border": True}},
                        "3,0": {"value": "全区域汇总", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}},
                        "3,1": {"value": "=SUM(B3:B3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "currency", "border": True}},
                        "3,2": {"value": "=SUM(C3:C3)", "style": {"bold": True, "bg": "#BFDBFE", "align": "right", "format": "currency", "border": True}},
                    },
                }
            ],
        }

        report_dispatch_cfg = {
            "datasetCodes": ["dispatch"],
            "params": [],
            "printConfig": {
                "paper": "A4",
                "orientation": "portrait",
                "marginMm": 10,
                "showPageBreak": True,
                "fixedRowsPerPage": 8,
                "headerText": "智能装备仓储中心 · 发货凭证",
                "footerText": "第 &P 页 / 共 &N 页 · Report",
                "watermarkText": "Report 内部凭证",
                "bgImageUrl": "",
                "bgOpacity": 0.15,
            },
            "sheets": [
                {
                    "name": "发货出库单",
                    "rows": 14,
                    "cols": 8,
                    "freeze": {"row": 0, "col": 0},
                    "colWidths": {"0": 95, "1": 150, "2": 116, "3": 50, "4": 58, "5": 86, "6": 100, "7": 124},
                    "rowHeights": {"0": 42, "1": 28, "2": 48, "3": 28, "4": 26, "5": 28, "6": 28, "7": 28},
                    "merges": [
                        {"r1": 0, "c1": 0, "r2": 0, "c2": 5},
                        {"r1": 0, "c1": 6, "r2": 0, "c2": 7},
                        {"r1": 1, "c1": 1, "r2": 1, "c2": 3},
                        {"r1": 1, "c1": 5, "r2": 1, "c2": 6},
                        {"r1": 1, "c1": 7, "r2": 2, "c2": 7},
                        {"r1": 2, "c1": 1, "r2": 2, "c2": 3},
                        {"r1": 2, "c1": 5, "r2": 2, "c2": 6},
                        {"r1": 5, "c1": 0, "r2": 5, "c2": 3},
                        {"r1": 6, "c1": 0, "r2": 6, "c2": 1},
                        {"r1": 6, "c1": 2, "r2": 6, "c2": 7},
                        {"r1": 7, "c1": 0, "r2": 7, "c2": 2},
                        {"r1": 7, "c1": 3, "r2": 7, "c2": 5},
                        {"r1": 7, "c1": 6, "r2": 7, "c2": 7},
                    ],
                    "conditionalFormats": [],
                    "cells": {
                        "0,0": {"value": "智能装备仓储发货出库单", "style": {"bold": True, "fontSize": 16, "align": "center", "color": "#0F172A"}},
                        "0,6": {"value": "#{barcode(dispatch.dispatch_no)}", "style": {"align": "center"}},
                        "1,0": {"value": "出库单号", "style": {"bold": True, "bg": "#F1F5F9", "align": "center", "border": True}},
                        "1,1": {"value": "#{dispatch.first(dispatch_no)}", "style": {"align": "left", "border": True}},
                        "1,4": {"value": "出库日期", "style": {"bold": True, "bg": "#F1F5F9", "align": "center", "border": True}},
                        "1,5": {"value": "#{dispatch.first(dispatch_date)}", "style": {"align": "left", "border": True}},
                        "1,7": {"value": "#{qrcode(dispatch.dispatch_no)}", "style": {"align": "center", "border": True}},
                        "2,0": {"value": "收货客户", "style": {"bold": True, "bg": "#F1F5F9", "align": "center", "border": True}},
                        "2,1": {"value": "#{dispatch.first(customer)}", "style": {"align": "left", "border": True}},
                        "2,4": {"value": "发货仓库", "style": {"bold": True, "bg": "#F1F5F9", "align": "center", "border": True}},
                        "2,5": {"value": "#{dispatch.first(warehouse)}", "style": {"align": "left", "border": True}},
                        "3,0": {"value": "物料编码", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "3,1": {"value": "物料名称", "style": {"bold": True, "bg": "#E2E8F0", "align": "left", "border": True}},
                        "3,2": {"value": "规格型号", "style": {"bold": True, "bg": "#E2E8F0", "align": "left", "border": True}},
                        "3,3": {"value": "单位", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "3,4": {"value": "数量", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "3,5": {"value": "单价 (元)", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "3,6": {"value": "金额 (元)", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "3,7": {"value": "备注", "style": {"bold": True, "bg": "#E2E8F0", "align": "left", "border": True}},
                        "4,0": {"value": "#{dispatch.sku_code}", "style": {"align": "center", "border": True}},
                        "4,1": {"value": "#{dispatch.item_name}", "style": {"align": "left", "border": True}},
                        "4,2": {"value": "#{dispatch.spec}", "style": {"align": "left", "border": True}},
                        "4,3": {"value": "#{dispatch.unit}", "style": {"align": "center", "border": True}},
                        "4,4": {"value": "#{dispatch.qty}", "style": {"align": "right", "format": "int", "border": True}},
                        "4,5": {"value": "#{dispatch.unit_price}", "style": {"align": "right", "format": "currency", "border": True}},
                        "4,6": {"value": "#{dispatch.line_total}", "style": {"align": "right", "format": "currency", "border": True}},
                        "4,7": {"value": "#{dispatch.remark}", "style": {"align": "left", "border": True}},
                        "5,0": {"value": "合计", "style": {"bold": True, "bg": "#F8FAFC", "align": "right", "border": True}},
                        "5,4": {"value": "=SUM(E5:E5)", "style": {"bold": True, "bg": "#F8FAFC", "align": "right", "format": "int", "border": True}},
                        "5,5": {"value": "", "style": {"bg": "#F8FAFC", "border": True}},
                        "5,6": {"value": "=SUM(G5:G5)", "style": {"bold": True, "bg": "#F8FAFC", "align": "right", "format": "currency", "border": True}},
                        "5,7": {"value": "", "style": {"bg": "#F8FAFC", "border": True}},
                        "6,0": {"value": "金额大写", "style": {"bold": True, "bg": "#F1F5F9", "align": "center", "border": True}},
                        "6,2": {"value": "=RMBUPPER(G6)", "style": {"bold": True, "bg": "#FFFBEB", "color": "#92400E", "align": "left", "border": True}},
                        "7,0": {"value": "制单人：仓管中心", "style": {"align": "left", "fontSize": 11}},
                        "7,3": {"value": "质检复核：___________", "style": {"align": "left", "fontSize": 11}},
                        "7,6": {"value": "客户签收：___________", "style": {"align": "left", "fontSize": 11}},
                    },
                }
            ],
        }

        report_fill_cfg = {
            "datasetCodes": ["budget_fill"],
            "params": [],
            "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 10, "showPageBreak": True, "fixedRowsPerPage": 0, "watermarkText": ""},
            "sheets": [
                {
                    "name": "Q4 预算在线填报",
                    "rows": 10,
                    "cols": 7,
                    "freeze": {"row": 2, "col": 1},
                    "colWidths": {"0": 110, "1": 70, "2": 120, "3": 120, "4": 96, "5": 92, "6": 180},
                    "rowHeights": {"0": 34, "1": 28, "2": 28, "3": 28},
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 6}],
                    "writeback": {
                        "enabled": True,
                        "table": "budget_entries",
                        "pkField": "id",
                        "editableFields": ["budget_amount", "actual_amount", "remark"],
                    },
                    "conditionalFormats": [],
                    "cells": {
                        "0,0": {"value": "2026 Q4 部门预算在线填报与执行核对表（可直接编辑蓝色格并保存写回）", "style": {"bold": True, "fontSize": 14, "align": "center", "bg": "#0F172A", "color": "#FFFFFF"}},
                        "1,0": {"value": "部门", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "1,1": {"value": "季度", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "1,2": {"value": "预算额 (可填报)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "border": True}},
                        "1,3": {"value": "实际执行 (可填报)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "border": True}},
                        "1,4": {"value": "执行率 (%)", "style": {"bold": True, "bg": "#E2E8F0", "align": "right", "border": True}},
                        "1,5": {"value": "负责人", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}},
                        "1,6": {"value": "备注 (可填报)", "style": {"bold": True, "bg": "#DBEAFE", "align": "left", "border": True}},
                        "2,0": {"value": "#{budget_fill.dept}", "style": {"bold": True, "align": "center", "border": True}},
                        "2,1": {"value": "#{budget_fill.quarter}", "style": {"align": "center", "border": True}},
                        "2,2": {"value": "#{budget_fill.budget_amount}", "style": {"align": "right", "format": "number2", "border": True}},
                        "2,3": {"value": "#{budget_fill.actual_amount}", "style": {"align": "right", "format": "number2", "border": True}},
                        "2,4": {"value": "#{budget_fill.exec_rate}", "style": {"align": "right", "format": "percent", "border": True, "dataBar": True}},
                        "2,5": {"value": "#{budget_fill.owner}", "style": {"align": "center", "border": True}},
                        "2,6": {"value": "#{budget_fill.remark}", "style": {"align": "left", "border": True}},
                        "3,0": {"value": "汇总", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}},
                        "3,2": {"value": "=SUM(C3:C3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "currency", "border": True}},
                        "3,3": {"value": "=SUM(D3:D3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "currency", "border": True}},
                        "3,4": {"value": "=AVERAGE(E3:E3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "percent", "border": True}},
                    },
                }
            ],
        }

        reports_seed = [
            ("销售订单分组汇总报表", "rpt_sales_group", "summary", "支持区域/季度/日期区间筛选、组内小计、数据条/图标集、字典映射与毛利率预警", report_sales_cfg),
            ("区域季度交叉分析表", "rpt_sales_cross", "crosstab", "支持横向季度扩展、双向合计与点击区域联动钻取明细报表", report_cross_cfg),
            ("仓库发货出库套打单", "rpt_warehouse_dispatch", "print", "所见即所得 A4 单据打印模板，内置条码/二维码、RMBUPPER 大写与每页 8 行补空行", report_dispatch_cfg),
            ("部门预算在线填报表", "rpt_budget_fill", "fill", "支持 Web 在线编辑并直接写回 SQLite 数据库，同时展示派生执行率数据条", report_fill_cfg),
        ]
        for name, code, category, desc, cfg in reports_seed:
            row = conn.execute("SELECT id FROM reports WHERE code = ?", (code,)).fetchone()
            if not row:
                conn.execute(
                    """
                    INSERT INTO reports (name, code, category, description, config_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (name, code, category, desc, json.dumps(cfg, ensure_ascii=False), ts, ts),
                )
            else:
                conn.execute(
                    "UPDATE reports SET description = ?, config_json = ? WHERE code = ?",
                    (desc, json.dumps(cfg, ensure_ascii=False), code),
                )

        # 5. 预置 大屏（两套：经营与设备联动总览 + 指挥中心全息战情大屏）
        bi_ops_cfg = {
            "canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 0},
            "widgets": [
                {
                    "id": "w_title", "type": "title", "title": "年度经营与设备运行调度大屏",
                    "x": 16, "y": 10, "w": 840, "h": 42, "zIndex": 1, "visible": True, "locked": False,
                    "style": {"fontSize": 18, "align": "left"},
                    "dataConfig": {"datasetCode": "", "text": "年度经营与设备运行调度大屏 · 2026"},
                },
                {
                    "id": "w_filter", "type": "filter", "title": "区域联动筛选",
                    "x": 868, "y": 10, "w": 200, "h": 42, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {
                        "paramName": "region",
                        "options": ["", "华东", "华北", "华南", "西南"],
                        "linkTargets": ["w_bar", "w_pie", "w_table", "w_map"],
                    },
                },
                {
                    "id": "w_clock", "type": "clock", "title": "运行时钟",
                    "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"showDate": True},
                    "dataConfig": {},
                },
                {
                    "id": "w_kpi_1", "type": "kpi", "title": "年度累计营收 (元)",
                    "x": 16, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"accent": "#2563EB", "unit": "元", "agg": "sum", "trend": "+14.2%"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "revenue"},
                },
                {
                    "id": "w_kpi_2", "type": "kpi", "title": "年度签约订单 (笔)",
                    "x": 332, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"accent": "#0D9488", "unit": "笔", "agg": "sum", "trend": "+9.8%"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "orders_count"},
                },
                {
                    "id": "w_kpi_3", "type": "kpi", "title": "平均目标达成率 (%)",
                    "x": 648, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"accent": "#D97706", "unit": "%", "agg": "avg", "trend": "+3.1%"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"},
                },
                {
                    "id": "w_kpi_4", "type": "kpi", "title": "平均准时交付率 (%)",
                    "x": 964, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"accent": "#7C3AED", "unit": "%", "agg": "avg", "trend": "+1.5%"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "on_time_rate"},
                },
                {
                    "id": "w_line", "type": "line", "title": "月度营收 vs 目标趋势 (元)",
                    "x": 16, "y": 162, "w": 510, "h": 268, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"smooth": True, "area": True, "unit": "元"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue", "yField2": "target"},
                },
                {
                    "id": "w_bar", "type": "bar", "title": "各区域营收对比（点击联动）",
                    "x": 538, "y": 162, "w": 330, "h": 268, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"unit": "元"},
                    "dataConfig": {
                        "datasetCode": "region_summary",
                        "xField": "region",
                        "yField": "total_amount",
                        "linkParam": "region",
                        "linkTargets": ["w_pie", "w_table", "w_map"],
                    },
                },
                {
                    "id": "w_map", "type": "map", "title": "全国大区能源与营收飞线分布",
                    "x": 880, "y": 162, "w": 384, "h": 268, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"flyLines": True},
                    "dataConfig": {
                        "datasetCode": "region_geo",
                        "xField": "city",
                        "yField": "revenue",
                        "linkParam": "region",
                        "linkTargets": ["w_bar", "w_pie", "w_table"],
                    },
                },
                {
                    "id": "w_pie", "type": "pie", "title": "产品线营收占比",
                    "x": 16, "y": 442, "w": 310, "h": 282, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"donut": True},
                    "dataConfig": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"},
                },
                {
                    "id": "w_liquid", "type": "liquid", "title": "年度交付达成水位",
                    "x": 338, "y": 442, "w": 220, "h": 282, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"max": 120, "unit": "%", "agg": "avg"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"},
                },
                {
                    "id": "w_table", "type": "table", "title": "主站关键设备负荷实时监测",
                    "x": 570, "y": 442, "w": 694, "h": 282, "zIndex": 3, "visible": True, "locked": False,
                    "style": {"maxRows": 8, "autoScroll": True},
                    "dataConfig": {
                        "datasetCode": "equip_metrics",
                        "columns": ["station", "device_code", "device_type", "load_kw", "efficiency_pct", "temp_c", "health_status"],
                    },
                },
            ],
        }

        bi_sales_cfg = {
            "canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 30},
            "widgets": [
                {
                    "id": "s_title", "type": "title", "title": "商机转化与多维经营分析中心",
                    "x": 16, "y": 10, "w": 920, "h": 42, "zIndex": 1, "visible": True, "locked": False,
                    "style": {"fontSize": 18, "align": "left"},
                    "dataConfig": {"text": "商机转化与多维经营分析中心 · BI V2"},
                },
                {
                    "id": "s_marquee", "type": "marquee", "title": "运行播报",
                    "x": 948, "y": 10, "w": 316, "h": 42, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {"text": "华南大区 Q4 营收突破 201 万 · 储能控制产品线环比 +18.4% · 准时交付率 99.3%"},
                },
                {
                    "id": "s_funnel", "type": "funnel", "title": "商机全链路转化漏斗",
                    "x": 16, "y": 64, "w": 400, "h": 320, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {"datasetCode": "funnel_stage", "xField": "stage", "yField": "count"},
                },
                {
                    "id": "s_scatter", "type": "scatter", "title": "订单量 vs 营收相关性气泡分布",
                    "x": 428, "y": 64, "w": 430, "h": 320, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {"datasetCode": "kpi_monthly", "xField": "orders_count", "yField": "revenue", "yField2": "new_customers"},
                },
                {
                    "id": "s_progress", "type": "progress", "title": "各部门预算执行进度排行",
                    "x": 870, "y": 64, "w": 394, "h": 320, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"max": 120, "unit": "%"},
                    "dataConfig": {"datasetCode": "dept_budget", "xField": "dept", "yField": "rate"},
                },
                {
                    "id": "s_radar", "type": "radar", "title": "大区综合营收能力雷达",
                    "x": 16, "y": 396, "w": 380, "h": 328, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {"datasetCode": "region_geo", "xField": "region", "yField": "revenue"},
                },
                {
                    "id": "s_word", "type": "wordcloud", "title": "核心热销品类与节点权重词云",
                    "x": 408, "y": 396, "w": 430, "h": 328, "zIndex": 2, "visible": True, "locked": False,
                    "style": {},
                    "dataConfig": {"datasetCode": "sales", "xField": "product_name", "yField": "amount"},
                },
                {
                    "id": "s_gauge", "type": "gauge", "title": "年度交付履约指数",
                    "x": 850, "y": 396, "w": 414, "h": 328, "zIndex": 2, "visible": True, "locked": False,
                    "style": {"max": 100, "unit": "%", "agg": "avg"},
                    "dataConfig": {"datasetCode": "kpi_monthly", "valueField": "on_time_rate"},
                },
            ],
        }

        dashes_seed = [
            ("经营与运行调度大屏", "bi_ops_overview", "screen", "支持区域筛选/柱图/地图多向点击联动、离线飞线地图、水球水位与设备监测滚屏表", bi_ops_cfg),
            ("商机转化与多维分析大屏", "bi_sales_analytics", "dashboard", "内置转化漏斗、气泡散点、预算进度排行、能力雷达、产品词云与 30s 定时刷新", bi_sales_cfg),
        ]
        for name, code, category, desc, cfg in dashes_seed:
            row = conn.execute("SELECT id FROM dashboards WHERE code = ?", (code,)).fetchone()
            if not row:
                conn.execute(
                    """
                    INSERT INTO dashboards (name, code, category, description, config_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (name, code, category, desc, json.dumps(cfg, ensure_ascii=False), ts, ts),
                )
            else:
                conn.execute(
                    "UPDATE dashboards SET description = ?, config_json = ? WHERE code = ?",
                    (desc, json.dumps(cfg, ensure_ascii=False), code),
                )

        # 6. 幂等补齐预置文档模板（含经营分析月报 & 主站设备巡检报告）
        doc_monthly_cfg = {
            "mode": "blocks",
            "templateFile": "",
            "templateName": "",
            "templatePlaceholders": [],
            "templateBindings": {},
            "page": {
                "paper": "A4",
                "orientation": "portrait",
                "marginMm": 18,
                "headerText": "Report 企业经营分析中心 · 自动生成文档",
                "footerText": "第 &P 页 / 共 &N 页 · 生成日期 #{_today}",
                "watermarkText": "Report 内部月报",
            },
            "blocks": [
                {"id": "b_h1", "type": "heading", "level": 1, "align": "center", "text": "2026 年度经营分析自动报告"},
                {"id": "b_meta", "type": "paragraph", "align": "center", "color": "#64748B", "text": "报告日期：#{_today}    统计范围：全国四大区业务中心    货币单位：人民币 (元)"},
                {"id": "b_div1", "type": "divider"},
                {"id": "b_h2_1", "type": "heading", "level": 2, "align": "left", "text": "一、核心经营指标摘要"},
                {
                    "id": "b_callout", "type": "callout",
                    "text": "本周期全国累计实现营收 ¥#{kpi_monthly.sum(revenue)}（人民币大写：=RMBUPPER(#{kpi_monthly.sum(revenue)})），累计签约订单 #{kpi_monthly.sum(orders_count)} 笔，平均目标达成率 #{kpi_monthly.avg(achieve_rate)}%，平均准时交付率 #{kpi_monthly.avg(on_time_rate)}%。",
                },
                {
                    "id": "b_kpi", "type": "kpi",
                    "items": [
                        {"label": "累计营收 (元)", "expr": "#{kpi_monthly.sum(revenue)}"},
                        {"label": "签约订单 (笔)", "expr": "#{kpi_monthly.sum(orders_count)}"},
                        {"label": "平均达成率 (%)", "expr": "#{kpi_monthly.avg(achieve_rate)}"},
                        {"label": "平均准时率 (%)", "expr": "#{kpi_monthly.avg(on_time_rate)}"},
                    ],
                },
                {"id": "b_h2_2", "type": "heading", "level": 2, "align": "left", "text": "二、月度营收趋势与大区对比图表"},
                {"id": "b_ch1", "type": "chart", "chartType": "line", "title": "月度营收 vs 目标趋势 (元)", "datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue", "yField2": "target", "height": 220},
                {"id": "b_ch2", "type": "chart", "chartType": "bar", "title": "各大区累计销售额对比 (元)", "datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "height": 210},
                {"id": "b_pb", "type": "pagebreak"},
                {"id": "b_h2_3", "type": "heading", "level": 2, "align": "left", "text": "三、大区销售业绩明细表"},
                {"id": "b_tbl", "type": "table", "title": "大区业绩汇总", "datasetCode": "region_summary", "columns": ["region", "total_amount", "total_profit", "order_cnt"], "maxRows": 20},
                {"id": "b_h2_4", "type": "heading", "level": 2, "align": "left", "text": "四、管理结论与签审"},
                {"id": "b_p_end", "type": "paragraph", "align": "left", "text": "综合来看，华南与华东大区持续领跑营收增长，储能控制及软件平台毛利表现稳健。建议下季度重点跟进待回款订单，强化重点客户履约协同。"},
                {"id": "b_sign", "type": "signature", "left": "编制部门：经营分析部", "center": "复核人：___________", "right": "签发日期：#{_today}"},
            ],
        }

        doc_inspect_cfg = {
            "mode": "blocks",
            "templateFile": "",
            "templateName": "",
            "templatePlaceholders": [],
            "templateBindings": {},
            "page": {
                "paper": "A4",
                "orientation": "portrait",
                "marginMm": 16,
                "headerText": "能源主站设备运行巡检报告",
                "footerText": "第 &P 页 / 共 &N 页 · Report 巡检归档",
                "watermarkText": "",
            },
            "blocks": [
                {"id": "i_h1", "type": "heading", "level": 1, "align": "center", "text": "主站关键设备运行巡检报告"},
                {"id": "i_bc", "type": "barcode", "codeType": "barcode", "text": "INS-20261129-001"},
                {"id": "i_sum", "type": "callout", "text": "本次自动巡检共覆盖 #{equip_metrics.count()} 台主站核心设备，平均转换效率 #{equip_metrics.avg(efficiency_pct)}%，最高监测温度 #{equip_metrics.max(temp_c)}°C。"},
                {"id": "i_tbl", "type": "table", "title": "主站设备实时遥测清单", "datasetCode": "equip_metrics", "columns": ["station", "device_code", "device_type", "load_kw", "efficiency_pct", "temp_c", "health_status"], "maxRows": 30},
                {"id": "i_ch", "type": "chart", "chartType": "bar", "title": "各设备实时负荷 (kW)", "datasetCode": "equip_metrics", "xField": "device_code", "yField": "load_kw", "height": 200},
                {"id": "i_qr", "type": "barcode", "codeType": "qrcode", "text": "Report://inspect/INS-20261129-001"},
                {"id": "i_sign", "type": "signature", "left": "巡检值班：运维中心", "center": "值长确认：___________", "right": "归档时间：#{_now}"},
            ],
        }

        docs_seed = [
            ("年度经营分析自动报告", "doc_monthly_ops", "report_doc", "含动态 KPI 摘要、人民币大写、趋势/柱状矢量图表、大区明细表与分页签审，支持导出 DOCX/DOC/WPS/PDF", doc_monthly_cfg),
            ("主站设备运行巡检报告", "doc_equip_inspect", "inspect_doc", "含条码/二维码、实时遥测明细表、负荷柱状图与签字栏，适合定时自动输出归档", doc_inspect_cfg),
        ]
        for name, code, category, desc, cfg in docs_seed:
            row = conn.execute("SELECT id FROM documents WHERE code = ?", (code,)).fetchone()
            if not row:
                conn.execute(
                    "INSERT INTO documents (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (name, code, category, desc, json.dumps(cfg, ensure_ascii=False), ts, ts),
                )

        # 7. 幂等补齐默认定时任务（定时报表归档 + 定时文档 PDF/DOCX 输出 + 设备高温告警）
        if conn.execute("SELECT COUNT(*) FROM scheduled_jobs").fetchone()[0] == 0:
            rpt_row = conn.execute("SELECT id FROM reports WHERE code = 'rpt_sales_group'").fetchone()
            doc_row = conn.execute("SELECT id FROM documents WHERE code = 'doc_monthly_ops'").fetchone()
            rpt_id = rpt_row["id"] if rpt_row else 1
            doc_id = doc_row["id"] if doc_row else 1
            conn.executemany(
                """
                INSERT INTO scheduled_jobs (
                    name, job_type, target_id, dataset_code, interval_minutes, export_format,
                    webhook_url, alert_field, alert_op, alert_threshold, enabled, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    ("每日销售汇总快照归档", "snapshot", rpt_id, "", 1440, "xlsx", "", "", "gt", 0, 1, ts, ts),
                    ("每月经营分析报告自动输出(DOCX)", "doc_snapshot", doc_id, "", 1440, "docx", "", "", "gt", 0, 1, ts, ts),
                    ("主站设备高温越限巡检(>60°C)", "alert", 0, "equip_metrics", 30, "xlsx", "", "temp_c", "gt", 60.0, 1, ts, ts),
                ],
            )
        else:
            # 老库平滑补齐一条定时文档输出示例任务
            has_doc_job = conn.execute("SELECT COUNT(*) FROM scheduled_jobs WHERE job_type = 'doc_snapshot'").fetchone()[0]
            if has_doc_job == 0:
                doc_row = conn.execute("SELECT id FROM documents WHERE code = 'doc_monthly_ops'").fetchone()
                if doc_row:
                    conn.execute(
                        """
                        INSERT INTO scheduled_jobs (
                            name, job_type, target_id, dataset_code, interval_minutes, export_format,
                            webhook_url, alert_field, alert_op, alert_threshold, enabled, created_at, updated_at
                        ) VALUES (?, 'doc_snapshot', ?, '', 1440, 'docx', '', '', 'gt', 0, 1, ?, ?)
                        """,
                        ("每月经营分析报告自动输出(DOCX)", doc_row["id"], ts, ts),
                    )

        # 幂等预置 1 套示范企业综合数据门户与 1 份离线华东区域 GeoJSON
        if conn.execute("SELECT COUNT(*) FROM portals").fetchone()[0] == 0:
            bi_row = conn.execute("SELECT id, name FROM dashboards ORDER BY id LIMIT 1").fetchone()
            rpt_row = conn.execute("SELECT id, name FROM reports ORDER BY id LIMIT 1").fetchone()
            doc_row = conn.execute("SELECT id, name FROM documents ORDER BY id LIMIT 1").fetchone()
            nav_items: list[dict[str, Any]] = []
            if bi_row:
                nav_items.append({"title": bi_row["name"], "targetType": "dashboard", "targetId": bi_row["id"]})
            if rpt_row:
                nav_items.append({"title": rpt_row["name"], "targetType": "report", "targetId": rpt_row["id"]})
            if doc_row:
                nav_items.append({"title": doc_row["name"], "targetType": "document", "targetId": doc_row["id"]})
            conn.execute(
                """
                INSERT INTO portals (name, code, layout, nav_items_json, description, created_at, updated_at)
                VALUES (?, ?, 'sidebar', ?, ?, ?, ?)
                """,
                (
                    "企业综合数据门户",
                    "portal_exec_center",
                    json.dumps(nav_items, ensure_ascii=False),
                    "一站式聚合经营大屏、核心报表与自动分析文档",
                    ts, ts,
                ),
            )

        if conn.execute("SELECT COUNT(*) FROM geo_maps").fetchone()[0] == 0:
            sample_geo = {
                "type": "FeatureCollection",
                "features": [
                    {"type": "Feature", "properties": {"name": "上海", "center": [121.47, 31.23]}, "geometry": {"type": "Point", "coordinates": [121.47, 31.23]}},
                    {"type": "Feature", "properties": {"name": "杭州", "center": [120.15, 30.28]}, "geometry": {"type": "Point", "coordinates": [120.15, 30.28]}},
                    {"type": "Feature", "properties": {"name": "南京", "center": [118.79, 32.06]}, "geometry": {"type": "Point", "coordinates": [118.79, 32.06]}},
                    {"type": "Feature", "properties": {"name": "苏州", "center": [120.58, 31.30]}, "geometry": {"type": "Point", "coordinates": [120.58, 31.30]}},
                ],
            }
            conn.execute(
                "INSERT INTO geo_maps (name, code, parent_code, geojson_text, created_at) VALUES (?, ?, ?, ?, ?)",
                ("华东重点城市", "east_china", "china", json.dumps(sample_geo, ensure_ascii=False), ts),
            )

        # 8. 幂等预置 7 大一级业务场景（场景-模板两级目录）
        scenes_seed = [
            ("general", "通用经营与办公", "销售、财务预算、仓库套打、经营大屏与综合分析报告", 10),
            ("power_grid", "电力系统在线监控", "220kV/110kV变电站在线遥测、重载预警、线损治理与供电可靠性分析", 20),
            ("microgrid", "新能源微电网监控", "源网荷储24小时运行、储能SOC、峰谷套利与离网保电分析", 30),
            ("city_energy", "城市能源互联网", "城区电/热/冷/气多能耦合、虚拟电厂VPP响应与绿色交通碳效分析", 40),
            ("zero_carbon", "多能互补零碳园区", "屋顶光伏/地源热泵/冰蓄冷多能互补、绿电占比与ESG碳账单核算", 50),
            ("antarctic_cluster", "南极考察站集群微网", "南极多座考察站极昼极夜风光氢储协同与节油分析", 60),
            ("antarctic_qinling", "南极某考察站", "南极某考察站10套发电/储能/负载单元设备级实时监视、余热回收与值班保电", 70),
        ]
        for s_code, s_name, s_desc, s_ord in scenes_seed:
            if not conn.execute("SELECT id FROM scenes WHERE code = ?", (s_code,)).fetchone():
                conn.execute(
                    "INSERT INTO scenes (code, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (s_code, s_name, s_desc, s_ord, ts, ts),
                )
            elif s_code in ("antarctic_cluster", "antarctic_qinling"):
                conn.execute(
                    "UPDATE scenes SET name = ?, description = ?, updated_at = ? WHERE code = ?",
                    (s_name, s_desc, ts, s_code),
                )
        for _tbl in ("reports", "dashboards", "documents", "portals"):
            conn.execute(f"UPDATE {_tbl} SET scene_code = 'general' WHERE scene_code IS NULL OR scene_code = ''")

        # 9. 幂等预置 6 大能源专业领域示例库与 54 套三端生产级模板
        from backend.seed_energy import seed_energy_industry_examples
        seed_energy_industry_examples(conn, ts)

        # 10. 幂等预置 7 大多行业示范库（交通/通信/体育/娱乐/医院/建筑/教育）与 63 套 ECharts 炫酷三端模板
        from backend.seed_industries import seed_seven_industry_examples
        seed_seven_industry_examples(conn, ts)

        # 11. 幂等预置 v18.0 受控指令模板与 Qt Signal-Slot 交互式调控演示大屏
        _seed_signal_slot_demo(conn, ts)

        # 12. 幂等预置 v19.0 空间地理点/线/面数据集与 GIS 2D/3D 全景态势大屏
        _seed_gis_3d_demo(conn, ts)

        # 13. 幂等预置 v19.0 独立时空数据源、16 个行业时空数据集及 14 场景 × 4 套 = 56 套差异化大屏模板
        from backend.seed_v19_screens import seed_v19_scene_screens
        seed_v19_scene_screens(conn, ts)

        # 14. 幂等预置 v20.2 14 场景 × 3 套 = 42 套行业专属高交互炫酷大屏（全平台 77 种组件 + 5 种装饰 >= 4 次覆盖）
        from backend.seed_v20_playbooks import seed_v20_diverse_playbooks
        seed_v20_diverse_playbooks(conn, ts)

        # 15. 幂等预置 v21.0 4 套 Qt P0+P1+P2 专业交互控件与工程机制场景实战大屏
        from backend.seed_v21_qt_suite import seed_v21_qt_pro_screens
        seed_v21_qt_pro_screens(conn, ts)

        # 16. 幂等预置 v22.7 高阶工程与商业分析示范库 + 9 套跨行业实战案例（全平台 111 种组件 >= 4 次全覆盖）
        from backend.seed_v22_showcase import seed_v22_full_coverage_showcase
        seed_v22_full_coverage_showcase(conn, ts)

        # 17. 幂等预置 v23.0 3 套商业级精装皮肤与高频复合微件旗舰示范大屏（黑金 / 黄绿工业超宽屏 / 极简商务白）
        from backend.seed_v23_showcase import seed_v23_pro_screens
        seed_v23_pro_screens(conn, ts)

        # 18. 幂等预置 v24.1 4 套开源王牌可视化组件旗舰示范大屏（确保 8 款新组件全覆盖 >= 4 次）
        from backend.seed_v24_viz_showcase import seed_v24_viz_showcase_screens
        seed_v24_viz_showcase_screens(conn, ts)

        # 写入版本门控标记，后续冷启动命中快路径
        try:
            conn.execute(
                "INSERT INTO system_settings (key, value_json, updated_at) VALUES ('seed_all_ver', ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                (SEED_ALL_VERSION, ts),
            )
        except Exception:
            pass


def _seed_signal_slot_demo(conn: Any, ts: str) -> None:
    """幂等写入 v18.0 受控后台指令模板与「⚡ Qt Signal-Slot 交互式调控台（演示）」大屏。"""
    cmds_seed = [
        (
            "cmd_device_check",
            "区域设备巡检诊断 (同步)",
            "python",
            'reg = str(param("region", "全网"))\nth = num(param("threshold", 80), 80)\nnode = str(param("node", "主控单元"))\nstatus = "正常受控" if th >= 60 else "高敏感预警"\nresult = f"[{reg}/{node}] 巡检完成 · 阈值={th}% · 结论={status}"',
            json.dumps([{"name": "region", "label": "区域"}, {"name": "node", "label": "节点"}, {"name": "threshold", "label": "阈值"}], ensure_ascii=False),
            10, 1, "根据传入区域/节点/阈值在安全沙箱执行同步诊断并返回结论",
        ),
        (
            "cmd_async_dispatch",
            "异步调度任务下发 (非阻塞)",
            "python",
            '#@sleep_ms:600\nreg = str(param("region", "华东"))\nnote = str(param("note", "常规调度"))\nresult = f"异步任务已完成 · 目标区域={reg} · 指令备注={note}"',
            json.dumps([{"name": "region", "label": "区域"}, {"name": "note", "label": "备注"}], ensure_ascii=False),
            15, 1, "模拟 600ms 后台异步作业并在完成后推送站内回执与日志",
        ),
        (
            "cmd_calc_load",
            "滑块负荷预测计算",
            "python",
            'base = num(param("base_val", 1200), 1200)\nfactor = num(param("factor", 80), 80)\npred = round(base * (factor / 100.0), 1)\nlvl = "重载预警" if factor >= 85 else "运行平稳"\nresult = f"预测负荷 {pred} MW ({lvl})"',
            json.dumps([{"name": "base_val", "label": "基准值"}, {"name": "factor", "label": "系数%"}], ensure_ascii=False),
            10, 1, "联动数值滑块实时计算预测负荷与运行等级",
        ),
    ]
    for c_code, c_name, c_kind, c_tpl, c_schema, c_to, c_async, c_desc in cmds_seed:
        if not conn.execute("SELECT id FROM action_commands WHERE code = ?", (c_code,)).fetchone():
            conn.execute(
                """
                INSERT INTO action_commands (code, name, kind, template, params_schema_json, timeout_sec, allow_async, description, enabled, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (c_code, c_name, c_kind, c_tpl, c_schema, c_to, c_async, c_desc, ts, ts),
            )

    # 幂等注册真实 SQLite 参数化月度趋势数据集（支持按 :region 实时联动趋势曲线）
    if not conn.execute("SELECT id FROM datasets WHERE code = 'sales_monthly_trend'").fetchone():
        ds1_row = conn.execute("SELECT id FROM datasources ORDER BY id ASC LIMIT 1").fetchone()
        ds1_id = ds1_row["id"] if ds1_row else 1
        conn.execute(
            """
            INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, scene_code, created_at, updated_at)
            VALUES (?, ?, 'sales_monthly_trend', 'sql', ?, ?, ?, ?, 'general', ?, ?)
            """,
            (
                ds1_id,
                "区域月度营收趋势",
                "SELECT substr(order_date, 1, 7) AS month, ROUND(SUM(amount), 2) AS revenue, ROUND(SUM(profit), 2) AS profit, COUNT(*) AS order_cnt FROM sales_orders WHERE (:region = '' OR region = :region) GROUP BY substr(order_date, 1, 7) ORDER BY month ASC",
                json.dumps([{"name": "region", "label": "区域", "type": "select", "default": "", "options": ["", "华东", "华北", "华南", "西南"]}], ensure_ascii=False),
                json.dumps(["month", "revenue", "profit", "order_cnt"], ensure_ascii=False),
                json.dumps({"cacheTtl": 0}, ensure_ascii=False),
                ts,
                ts,
            ),
        )

    demo_code = "bi_signal_slot_demo"
    existing_demo = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (demo_code,)).fetchone()
    need_demo_seed = (
        (not existing_demo)
        or ("tab_qt_ext" not in str(existing_demo["config_json"] or ""))
        or ('"qty"' in str(existing_demo["config_json"] or ""))
        or ("sales_monthly_trend" not in str(existing_demo["config_json"] or ""))
    )
    if need_demo_seed:
        demo_cfg = {
            "canvas": {"width": 1280, "height": 740, "bgColor": "#071122", "theme": "scifi", "palette": "power", "layoutMode": "fixed"},
            "vars": {
                "region": "",
                "selected_node": "全部片区（全国）",
                "threshold": 75,
                "auto_mode": True,
                "biz_date": "2026-12-02",
                "biz_time": "09:30:00",
                "remark": "常规巡检调度",
                "cell_detail": "双击右侧明细表单元格修改并回写数据库",
                "load_setpoint": 68,
            },
            "pages": [
                {
                    "name": "主控台",
                    "widgets": [
                        {"id": "w_title", "type": "title", "title": "主标题", "x": 16, "y": 10, "w": 1248, "h": 44, "zIndex": 2, "dataConfig": {"text": "⚡ Qt Signal-Slot 交互式调控台（列表框/多级树全联动曲线·饼图·台账）"}, "style": {"text": "⚡ Qt Signal-Slot 交互式调控台（列表框/多级树全联动曲线·饼图·台账）", "align": "center", "frame": "tech"}},
                        # 顶部 3 个实时值标签（数据库值 / 信号传值 / 模板表达式）
                        {"id": "w_lbl_db", "type": "ctrl_label", "title": "数据库实时营收", "x": 16, "y": 64, "w": 300, "h": 72, "zIndex": 3, "dataConfig": {"datasetCode": "region_summary", "valueField": "total_amount"}, "style": {"valueMode": "db", "agg": "sum", "prefix": "¥ ", "suffix": " 元", "accentColor": "#38BDF8", "frame": "tech"}},
                        {"id": "w_lbl_sig", "type": "ctrl_label", "title": "信号传值回显", "x": 328, "y": 64, "w": 450, "h": 72, "zIndex": 3, "style": {"valueMode": "signal", "defaultText": "切换左侧树或下方区域列表框，曲线与饼图实时随数据库变动", "accentColor": "#34D399", "frame": "tech"}},
                        {"id": "w_lbl_expr", "type": "ctrl_label", "title": "多变量状态表达式", "x": 790, "y": 64, "w": 474, "h": 72, "zIndex": 3, "style": {"valueMode": "expr", "template": "区域: {{vars.region}} | 阈值: {{vars.threshold}}% | 日期: {{vars.biz_date}} {{vars.biz_time}}", "accentColor": "#F59E0B", "frame": "tech"}},
                        # 左侧多级列表树
                        {"id": "w_tree", "type": "ctrl_tree", "title": "多级区域设备树", "x": 16, "y": 148, "w": 240, "h": 310, "zIndex": 3, "style": {"frame": "tech", "nodes": [
                            {"id": "n_all", "label": "全部片区（全国）", "value": "", "children": [
                                {"id": "n_hd", "label": "华东片区", "value": "华东", "children": [{"id": "n_hd_1", "label": "上海主站 #1", "value": "华东"}, {"id": "n_hd_2", "label": "杭州储能站 #2", "value": "华东"}]},
                                {"id": "n_hn", "label": "华南片区", "value": "华南", "children": [{"id": "n_hn_1", "label": "深圳前海站 #3", "value": "华南"}, {"id": "n_hn_2", "label": "广州调度站 #4", "value": "华南"}]},
                                {"id": "n_hb", "label": "华北片区", "value": "华北", "children": [{"id": "n_hb_1", "label": "北京亦庄站 #5", "value": "华北"}]},
                                {"id": "n_xn", "label": "西南片区", "value": "西南", "children": [{"id": "n_xn_1", "label": "成都天府站 #6", "value": "西南"}]},
                            ]}
                        ]}},
                        # 左下分组控制区 + 内部子组件
                        {"id": "w_grp_ctrl", "type": "ctrl_group_box", "title": "参数与指令下发区", "x": 16, "y": 468, "w": 240, "h": 260, "zIndex": 3, "style": {"frame": "tech", "collapsible": True}},
                        {"id": "w_sel_region", "type": "ctrl_select", "title": "目标区域", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 8, "y": 8, "w": 222, "h": 36, "zIndex": 4, "style": {"label": "区域", "options": [{"label": "全部区域", "value": ""}, "华东", "华南", "华北", "西南"], "defaultValue": "", "multiple": False}},
                        {"id": "w_slider", "type": "ctrl_slider", "title": "预警阈值", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 8, "y": 50, "w": 222, "h": 38, "zIndex": 4, "style": {"label": "阈值%", "min": 20, "max": 100, "step": 5, "defaultValue": 75, "unit": "%"}},
                        {"id": "w_switch", "type": "ctrl_switch", "title": "自动巡检", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 8, "y": 94, "w": 110, "h": 32, "zIndex": 4, "style": {"label": "自动模式", "defaultValue": True}},
                        {"id": "w_chk", "type": "ctrl_checkbox", "title": "告警推送", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 122, "y": 94, "w": 108, "h": 32, "zIndex": 4, "style": {"label": "开启推送", "defaultValue": True}},
                        {"id": "w_input_note", "type": "ctrl_input", "title": "调度备注", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 8, "y": 132, "w": 222, "h": 32, "zIndex": 4, "style": {"placeholder": "输入调度备注...", "defaultValue": "常规巡检调度"}},
                        {"id": "w_btn_sync", "type": "ctrl_button", "title": "同步巡检", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 8, "y": 172, "w": 108, "h": 32, "zIndex": 4, "style": {"text": "▶ 阻塞巡检", "variant": "primary"}},
                        {"id": "w_btn_async", "type": "ctrl_button", "title": "异步调度", "parentId": "w_grp_ctrl", "parentTab": "default", "x": 122, "y": 172, "w": 108, "h": 32, "zIndex": 4, "style": {"text": "⚡ 非阻塞下发", "variant": "warn"}},
                        # 中上快捷筛选栏
                        {"id": "w_date", "type": "ctrl_date", "title": "业务日期", "x": 268, "y": 148, "w": 156, "h": 40, "zIndex": 3, "style": {"label": "日期", "defaultValue": "2026-12-02"}},
                        {"id": "w_time", "type": "ctrl_time", "title": "执行时刻", "x": 432, "y": 148, "w": 136, "h": 40, "zIndex": 3, "style": {"label": "时刻", "defaultValue": "09:30:00"}},
                        {"id": "w_radio", "type": "ctrl_radio", "title": "视图切换", "x": 576, "y": 148, "w": 336, "h": 40, "zIndex": 3, "style": {"options": [{"label": "曲线饼图", "value": "tab_trend"}, {"label": "台账直改", "value": "tab_table"}, {"label": "指令终端", "value": "tab_log"}, {"label": "工控布局", "value": "tab_qt_ext"}], "defaultValue": "tab_trend"}},
                        {"id": "w_btn_msg", "type": "ctrl_button", "title": "发送Web消息", "x": 920, "y": 148, "w": 162, "h": 40, "zIndex": 3, "style": {"text": "📣 发送站内广播", "variant": "default"}},
                        {"id": "w_btn_dlg", "type": "ctrl_button", "title": "打开弹窗", "x": 1090, "y": 148, "w": 174, "h": 40, "zIndex": 3, "style": {"text": "❏ 调控操作弹窗", "variant": "primary"}},
                        # 主视口多页签容器（4 页签）
                        {"id": "w_tabs_main", "type": "ctrl_tab_container", "title": "多视图工作区", "x": 268, "y": 198, "w": 996, "h": 530, "zIndex": 2, "style": {"frame": "tech", "activeTab": "tab_trend", "tabs": [
                            {"key": "tab_trend", "label": "📈 联动曲线 · 饼图 · 对比"},
                            {"key": "tab_table", "label": "📋 明细台账（双击指定列改值回写）"},
                            {"key": "tab_log", "label": "⌨ 指令回显与 Web 消息终端"},
                            {"key": "tab_qt_ext", "label": "🎛 工控扩展与分屏布局"},
                        ]}},
                        # Tab 1 子组件：品类占比饼图 + 区域月度营收趋势曲线 + 区域对比柱图（均随列表框/多级树真实联动刷新）
                        {"id": "w_pie_cat", "type": "pie", "title": "品类营收占比（随区域联动）", "parentId": "w_tabs_main", "parentTab": "tab_trend", "x": 10, "y": 10, "w": 312, "h": 465, "zIndex": 3, "dataConfig": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}, "style": {"donut": True}},
                        {"id": "w_line_kpi", "type": "line", "title": "区域月度营收趋势（随列表/树联动）", "parentId": "w_tabs_main", "parentTab": "tab_trend", "x": 332, "y": 10, "w": 366, "h": 465, "zIndex": 3, "dataConfig": {"datasetCode": "sales_monthly_trend", "xField": "month", "yField": "revenue"}, "style": {"renderer": "canvas", "area": True}},
                        {"id": "w_bar_reg", "type": "bar", "title": "区域营收对比（点击柱子联动）", "parentId": "w_tabs_main", "parentTab": "tab_trend", "x": 708, "y": 10, "w": 274, "h": 465, "zIndex": 3, "dataConfig": {"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}, "style": {"renderer": "echarts"}},
                        # Tab 2 子组件：明细表
                        {"id": "w_tbl_orders", "type": "table", "title": "销售订单台账（双击 quantity/amount/status 弹窗回写）", "parentId": "w_tabs_main", "parentTab": "tab_table", "x": 10, "y": 10, "w": 972, "h": 465, "zIndex": 3, "dataConfig": {"datasetCode": "sales", "columns": ["order_no", "region", "product_name", "quantity", "amount", "status"]}, "style": {"autoScroll": False}, "editConfig": {"enabled": True, "scope": "columns", "editableFields": ["quantity", "amount", "status"], "pkField": "order_no", "tableName": "", "confirmBeforeSave": True, "requireReason": False}},
                        # Tab 3 子组件：实时执行回显终端 + 文本框
                        {"id": "w_log_console", "type": "ctrl_log", "title": "指令执行与站内消息实时回显终端", "parentId": "w_tabs_main", "parentTab": "tab_log", "x": 10, "y": 10, "w": 660, "h": 465, "zIndex": 3, "style": {"maxLines": 80}},
                        {"id": "w_textarea_cmd", "type": "ctrl_textarea", "title": "多行参数 / 调度说明", "parentId": "w_tabs_main", "parentTab": "tab_log", "x": 682, "y": 10, "w": 300, "h": 465, "zIndex": 3, "style": {"placeholder": "可在此编辑多行调度说明，失焦自动更新 vars.remark...", "defaultValue": "1. 优先保障华东重载节点\n2. 阈值超过85%自动告警"}},
                        # Tab 4 子组件：分屏 + 弹性布局 + 数值微调/信号灯/数码管/进度负荷条
                        {"id": "w_split_ext", "type": "ctrl_splitter", "title": "可拖拽工控分区", "parentId": "w_tabs_main", "parentTab": "tab_qt_ext", "x": 10, "y": 10, "w": 972, "h": 465, "zIndex": 3, "style": {"orientation": "horizontal", "splitRatio": 42}},
                        {"id": "w_layout_left", "type": "ctrl_layout_box", "title": "垂直参数列", "parentId": "w_split_ext", "parentTab": "pane_a", "x": 8, "y": 8, "w": 380, "h": 440, "zIndex": 4, "style": {"direction": "column", "gap": 10}},
                        {"id": "w_spin_load", "type": "ctrl_spinbox", "title": "负荷定值", "parentId": "w_layout_left", "parentTab": "default", "x": 0, "y": 0, "w": 360, "h": 42, "zIndex": 5, "style": {"label": "负荷定值", "min": 0, "max": 120, "step": 5, "defaultValue": 68, "unit": "%"}},
                        {"id": "w_daterange", "type": "ctrl_date_range", "title": "快捷时间范围", "parentId": "w_layout_left", "parentTab": "default", "x": 0, "y": 0, "w": 360, "h": 44, "zIndex": 5, "style": {"defaultPreset": "today"}},
                        {"id": "w_led_state", "type": "ctrl_led", "title": "主站运行状态灯", "parentId": "w_layout_left", "parentTab": "default", "x": 0, "y": 0, "w": 360, "h": 54, "zIndex": 5, "style": {"label": "机组联锁正常", "status": "ok", "blink": False}},
                        {"id": "w_layout_right", "type": "ctrl_layout_box", "title": "工控表显区", "parentId": "w_split_ext", "parentTab": "pane_b", "x": 8, "y": 8, "w": 520, "h": 440, "zIndex": 4, "style": {"direction": "column", "gap": 12}},
                        {"id": "w_lcd_mw", "type": "ctrl_lcd", "title": "实时负荷数码管", "parentId": "w_layout_right", "parentTab": "default", "x": 0, "y": 0, "w": 500, "h": 92, "zIndex": 5, "style": {"valueMode": "expr", "template": "{{vars.load_setpoint}}", "decimals": 1, "unit": "MW", "color": "#22D3EE"}},
                        {"id": "w_prog_load", "type": "ctrl_progress_bar", "title": "实时负荷率", "parentId": "w_layout_right", "parentTab": "default", "x": 0, "y": 0, "w": 500, "h": 68, "zIndex": 5, "style": {"label": "当前通道负荷率", "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 68}},
                        # 模态弹窗容器（运行态默认隐藏）
                        {"id": "w_dlg_detail", "type": "ctrl_dialog", "title": "节点详情与受控操作弹窗", "x": 380, "y": 180, "w": 520, "h": 280, "zIndex": 20, "style": {"width": 520, "height": 260}},
                        {"id": "w_dlg_lbl", "type": "ctrl_label", "title": "当前选中上下文", "parentId": "w_dlg_detail", "parentTab": "default", "x": 12, "y": 10, "w": 492, "h": 72, "zIndex": 21, "style": {"valueMode": "expr", "template": "上下文：{{vars.cell_detail}} | 区域={{vars.region}} | 阈值={{vars.threshold}}%", "accentColor": "#38BDF8"}},
                        {"id": "w_dlg_btn_run", "type": "ctrl_button", "title": "弹窗执行巡检", "parentId": "w_dlg_detail", "parentTab": "default", "x": 12, "y": 100, "w": 236, "h": 36, "zIndex": 21, "style": {"text": "▶ 立即执行同步巡检", "variant": "primary"}},
                        {"id": "w_dlg_btn_close", "type": "ctrl_button", "title": "关闭弹窗", "parentId": "w_dlg_detail", "parentTab": "default", "x": 268, "y": 100, "w": 236, "h": 36, "zIndex": 21, "style": {"text": "关闭窗口", "variant": "default"}},
                    ],
                }
            ],
            "interactions": [
                {"id": "ix_1", "sourceId": "w_tree", "signal": "onNodeClick", "slot": "set_var", "params": {"varName": "region", "value": "{{event.value}}"}},
                {"id": "ix_1b", "sourceId": "w_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "w_sel_region", "params": {"value": "{{event.value}}"}},
                {"id": "ix_1c", "sourceId": "w_tree", "signal": "onNodeClick", "slot": "refresh_widget", "targetId": "w_line_kpi", "params": {"queryParams": {"region": "{{event.value}}"}, "targets": ["w_lbl_db", "w_pie_cat", "w_line_kpi", "w_bar_reg", "w_tbl_orders"]}},
                {"id": "ix_2", "sourceId": "w_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "树节点单击：{{event.label}}（区域={{event.value}}）→ 已刷新曲线与饼图"}},
                {"id": "ix_3", "sourceId": "w_sel_region", "signal": "onChange", "slot": "set_var", "params": {"varName": "region", "value": "{{event.value}}"}},
                {"id": "ix_3b", "sourceId": "w_sel_region", "signal": "onChange", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "列表框切换区域：{{event.label}} → 已同步刷新曲线、饼图与台账"}},
                {"id": "ix_3c", "sourceId": "w_sel_region", "signal": "onChange", "slot": "refresh_widget", "targetId": "w_line_kpi", "params": {"queryParams": {"region": "{{event.value}}"}, "targets": ["w_lbl_db", "w_pie_cat", "w_line_kpi", "w_bar_reg", "w_tbl_orders"]}},
                {"id": "ix_4", "sourceId": "w_slider", "signal": "onChange", "slot": "set_var", "params": {"varName": "threshold", "value": "{{event.value}}"}},
                {"id": "ix_5", "sourceId": "w_date", "signal": "onChange", "slot": "set_var", "params": {"varName": "biz_date", "value": "{{event.value}}"}},
                {"id": "ix_6", "sourceId": "w_time", "signal": "onChange", "slot": "set_var", "params": {"varName": "biz_time", "value": "{{event.value}}"}},
                {"id": "ix_7", "sourceId": "w_input_note", "signal": "onChange", "slot": "set_var", "params": {"varName": "remark", "value": "{{event.value}}"}},
                {"id": "ix_8", "sourceId": "w_radio", "signal": "onChange", "slot": "switch_tab", "targetId": "w_tabs_main", "params": {"tabKey": "{{event.value}}"}},
                {"id": "ix_9", "sourceId": "w_switch", "signal": "onToggle", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "自动模式已切换为：{{event.label}}"}},
                {"id": "ix_10", "sourceId": "w_tbl_orders", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "单击单元格 [{{event.colKey}}] = {{event.value}}"}},
                {"id": "ix_11", "sourceId": "w_tbl_orders", "signal": "onDataWriteback", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "已回写台账：{{event.summary}}（批次 {{event.batch_id}}）"}},
                {"id": "ix_13", "sourceId": "w_btn_sync", "signal": "onClick", "slot": "exec_command", "targetId": "w_lbl_sig", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "w_log_console", "cmdParams": {"region": "{{vars.region}}", "threshold": "{{vars.threshold}}", "node": "{{vars.selected_node}}"}}},
                {"id": "ix_14", "sourceId": "w_btn_async", "signal": "onClick", "slot": "exec_command", "targetId": "w_lbl_sig", "params": {"command_code": "cmd_async_dispatch", "mode": "async", "logTargetId": "w_log_console", "cmdParams": {"region": "{{vars.region}}", "note": "{{vars.remark}}"}}},
                {"id": "ix_15", "sourceId": "w_btn_msg", "signal": "onClick", "slot": "send_web_message", "targetId": "w_log_console", "params": {"channel": "broadcast", "title": "调度广播 · {{vars.region}}", "content": "阈值={{vars.threshold}}%，备注={{vars.remark}}"}},
                {"id": "ix_16", "sourceId": "w_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "w_dlg_detail", "params": {}},
                {"id": "ix_17", "sourceId": "w_dlg_btn_run", "signal": "onClick", "slot": "exec_command", "targetId": "w_lbl_sig", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "w_log_console", "cmdParams": {"region": "{{vars.region}}", "threshold": "{{vars.threshold}}"}}},
                {"id": "ix_18", "sourceId": "w_dlg_btn_close", "signal": "onClick", "slot": "close_dialog", "targetId": "w_dlg_detail", "params": {}},
                {"id": "ix_19", "sourceId": "w_bar_reg", "signal": "onSeriesClick", "slot": "set_var", "params": {"varName": "region", "value": "{{event.name}}"}},
                {"id": "ix_19b", "sourceId": "w_bar_reg", "signal": "onSeriesClick", "slot": "set_widget_value", "targetId": "w_sel_region", "params": {"value": "{{event.name}}"}},
                {"id": "ix_19c", "sourceId": "w_bar_reg", "signal": "onSeriesClick", "slot": "refresh_widget", "targetId": "w_line_kpi", "params": {"queryParams": {"region": "{{event.name}}"}, "targets": ["w_lbl_db", "w_pie_cat", "w_line_kpi", "w_tbl_orders"]}},
                {"id": "ix_20", "sourceId": "w_spin_load", "signal": "onChange", "slot": "set_var", "params": {"varName": "load_setpoint", "value": "{{event.value}}"}},
                {"id": "ix_21", "sourceId": "w_spin_load", "signal": "onChange", "slot": "set_widget_value", "targetId": "w_prog_load", "params": {"value": "{{event.value}}"}},
                {"id": "ix_22", "sourceId": "w_spin_load", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "90"}, "slot": "set_widget_value", "targetId": "w_led_state", "params": {"value": "danger"}},
                {"id": "ix_23", "sourceId": "w_spin_load", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "90"}, "slot": "set_widget_value", "targetId": "w_led_state", "params": {"value": "ok"}},
                {"id": "ix_24", "sourceId": "w_daterange", "signal": "onChange", "slot": "set_widget_value", "targetId": "w_lbl_sig", "params": {"value": "时间范围切换：{{event.start}} ~ {{event.end}}"}},
            ],
        }
        if existing_demo:
            conn.execute(
                "UPDATE dashboards SET config_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(demo_cfg, ensure_ascii=False), ts, existing_demo["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'interactive', 'general', ?, ?, ?, ?)",
                (
                    "⚡ Qt Signal-Slot 交互式调控台（演示）",
                    demo_code,
                    "演示多级树、下拉、日期时刻、QLabel/QLCD/QLed/QProgressBar、QTab/QGroup/QSplitter/QBoxLayout、曲线拖拽与双击原路径安全回写",
                    json.dumps(demo_cfg, ensure_ascii=False),
                    ts,
                    ts,
                ),
            )

    # 幂等预置「⚡ 交互实战样例：多级树·按钮·弹窗·表格联动设备」（面向用户的标准应用案例）
    playbook_code = "bi_interactive_ops_playbook"
    existing_pb = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (playbook_code,)).fetchone()
    need_pb_seed = (not existing_pb) or ("pb_tbl_status_dlg" not in str(existing_pb["config_json"] or ""))
    if need_pb_seed:
        playbook_cfg = {
            "canvas": {"width": 1280, "height": 740, "bgColor": "#071122", "theme": "scifi", "palette": "power", "layoutMode": "fixed"},
            "vars": {
                "region": "",
                "selected_station": "华东主站",
                "selected_device": "INV-101",
                "selected_type": "逆变器",
                "selected_load": "482.5",
                "selected_eff": "97.8",
                "selected_temp": "41.2",
                "selected_health": "正常",
                "cmd_action": "远程巡检诊断",
                "cmd_note": "例行遥控巡检",
            },
            "pages": [
                {
                    "name": "设备交互实战",
                    "widgets": [
                        {"id": "w_pb_title", "type": "title", "title": "主标题", "x": 14, "y": 10, "w": 1252, "h": 44, "zIndex": 2, "style": {"text": "⚡ 交互实战样例：多级树 · 按钮 · 模态弹窗 · 表格联动设备", "subtitle": "左侧 3 级设备树筛选 · 中间点击表格单元格联动右侧负荷/效率/温度/联锁灯/风机 · 顶部按钮调用弹窗与遥控下发", "align": "center", "frame": "tech"}},
                        # 顶部上下文回显 + 5 个典型按钮
                        {"id": "w_pb_ctx", "type": "ctrl_label", "title": "当前设备上下文", "x": 14, "y": 62, "w": 540, "h": 46, "zIndex": 3, "style": {"valueMode": "expr", "template": "当前选中：{{vars.selected_station}} / {{vars.selected_device}} ({{vars.selected_type}}) · 负荷 {{vars.selected_load}}kW · 温度 {{vars.selected_temp}}°C · {{vars.selected_health}}", "accentColor": "#38BDF8", "frame": "tech"}},
                        {"id": "w_pb_btn_dlg", "type": "ctrl_button", "title": "打开设备遥控弹窗", "x": 564, "y": 64, "w": 168, "h": 42, "zIndex": 3, "style": {"text": "❏ 打开设备遥控弹窗", "variant": "primary"}},
                        {"id": "w_pb_btn_diag", "type": "ctrl_button", "title": "同步巡检诊断", "x": 740, "y": 64, "w": 156, "h": 42, "zIndex": 3, "style": {"text": "▶ 同步巡检诊断", "variant": "default"}},
                        {"id": "w_pb_btn_alarm", "type": "ctrl_button", "title": "模拟过温告警", "x": 904, "y": 64, "w": 140, "h": 42, "zIndex": 3, "style": {"text": "⚡ 模拟过温告警", "variant": "danger"}},
                        {"id": "w_pb_btn_reset", "type": "ctrl_button", "title": "复位正常", "x": 1052, "y": 64, "w": 104, "h": 42, "zIndex": 3, "style": {"text": "✓ 复位正常", "variant": "default"}},
                        {"id": "w_pb_btn_all", "type": "ctrl_button", "title": "全部站点", "x": 1164, "y": 64, "w": 102, "h": 42, "zIndex": 3, "style": {"text": "↻ 全部站点", "variant": "default"}},
                        # 左侧 3 级多级列表树
                        {"id": "w_pb_tree", "type": "ctrl_tree", "title": "3级区域-站房-设备树", "x": 14, "y": 118, "w": 246, "h": 608, "zIndex": 3, "style": {"frame": "tech", "nodes": [
                            {
                                "id": "all",
                                "label": "全部场站 (8台)",
                                "value": "",
                                "children": [
                                    {
                                        "id": "st_hd",
                                        "label": "华东主站",
                                        "value": "华东",
                                        "children": [
                                            {"id": "dev_inv101", "label": "INV-101 逆变器", "value": "华东"},
                                            {"id": "dev_pcs102", "label": "PCS-102 储能变流器", "value": "华东"},
                                        ],
                                    },
                                    {
                                        "id": "st_hb",
                                        "label": "华北主站",
                                        "value": "华北",
                                        "children": [
                                            {"id": "dev_trf201", "label": "TRF-201 主变压器", "value": "华北"},
                                            {"id": "dev_pcs202", "label": "PCS-202 储能变流器", "value": "华北"},
                                        ],
                                    },
                                    {
                                        "id": "st_hn",
                                        "label": "华南主站",
                                        "value": "华南",
                                        "children": [
                                            {"id": "dev_inv301", "label": "INV-301 逆变器", "value": "华南"},
                                            {"id": "dev_bms302", "label": "BMS-302 电池簇控制器", "value": "华南"},
                                        ],
                                    },
                                    {
                                        "id": "st_xn",
                                        "label": "西南主站",
                                        "value": "西南",
                                        "children": [
                                            {"id": "dev_tur401", "label": "TUR-401 水轮机组", "value": "西南"},
                                            {"id": "dev_trf402", "label": "TRF-402 升压变压器", "value": "西南"},
                                        ],
                                    },
                                ],
                            }
                        ]}},
                        # 中栏设备遥测台账表格 + 实时联动回显终端
                        {"id": "w_pb_table", "type": "table", "title": "设备遥测台账（点行同步仪表 · 点温度启风机 · 点状态弹遥控窗）", "x": 270, "y": 118, "w": 596, "h": 390, "zIndex": 3, "dataConfig": {"datasetCode": "equip_metrics", "columns": ["station", "device_code", "device_type", "load_kw", "efficiency_pct", "temp_c", "health_status"]}, "style": {"autoScroll": False, "frame": "tech"}},
                        {"id": "w_pb_log", "type": "ctrl_log", "title": "联动动作与设备指令回显终端", "x": 270, "y": 518, "w": 596, "h": 208, "zIndex": 3, "style": {"maxLines": 80, "frame": "tech"}},
                        # 右栏被联动的设备遥测与执行器状态区
                        {"id": "w_pb_lcd_load", "type": "ctrl_lcd", "title": "选中设备实时有功负荷", "x": 876, "y": 118, "w": 390, "h": 108, "zIndex": 3, "style": {"valueMode": "signal", "defaultValue": 482.5, "decimals": 1, "unit": "kW", "color": "#22D3EE", "frame": "tech"}},
                        {"id": "w_pb_prog_eff", "type": "ctrl_progress_bar", "title": "设备转换效率", "x": 876, "y": 236, "w": 390, "h": 72, "zIndex": 3, "style": {"label": "设备运行效率", "min": 0, "max": 100, "warnVal": 95, "dangerVal": 99, "unit": "%", "defaultValue": 97.8, "frame": "tech"}},
                        {"id": "w_pb_prog_temp", "type": "ctrl_progress_bar", "title": "设备绕组温度", "x": 876, "y": 318, "w": 390, "h": 72, "zIndex": 3, "style": {"label": "绕组 / 机柜温度", "min": 0, "max": 85, "warnVal": 50, "dangerVal": 60, "unit": "°C", "defaultValue": 41.2, "frame": "tech"}},
                        {"id": "w_pb_led_health", "type": "ctrl_led", "title": "设备联锁健康灯", "x": 876, "y": 400, "w": 390, "h": 68, "zIndex": 3, "style": {"label": "主设备联锁状态", "status": "ok", "blink": False, "frame": "tech"}},
                        {"id": "w_pb_led_fan", "type": "ctrl_led", "title": "强冷风机执行状态", "x": 876, "y": 478, "w": 390, "h": 68, "zIndex": 3, "style": {"label": "强冷散热风机", "status": "off", "blink": False, "frame": "tech"}},
                        {"id": "w_pb_last_act", "type": "ctrl_label", "title": "最近一次联动响应", "x": 876, "y": 556, "w": 390, "h": 170, "zIndex": 3, "style": {"valueMode": "signal", "defaultText": "等待操作：点击左侧树、中间表格单元格或顶部按钮体验实时联动", "accentColor": "#34D399", "frame": "tech"}},
                        # 模态弹窗容器（运行态默认隐藏，由按钮/双击树节点/点击表格状态列触发）
                        {"id": "w_pb_dlg", "type": "ctrl_dialog", "title": "设备受控操作与指令下发", "x": 380, "y": 170, "w": 520, "h": 300, "zIndex": 30, "style": {"width": 520, "height": 300}},
                        {"id": "w_pb_dlg_ctx", "type": "ctrl_label", "title": "弹窗上下文", "parentId": "w_pb_dlg", "parentTab": "default", "x": 14, "y": 12, "w": 492, "h": 64, "zIndex": 31, "style": {"valueMode": "expr", "template": "目标设备：{{vars.selected_station}} · {{vars.selected_device}} | 负荷 {{vars.selected_load}}kW | 温度 {{vars.selected_temp}}°C | 状态 {{vars.selected_health}}", "accentColor": "#38BDF8"}},
                        {"id": "w_pb_dlg_act", "type": "ctrl_select", "title": "执行动作", "parentId": "w_pb_dlg", "parentTab": "default", "x": 14, "y": 86, "w": 492, "h": 40, "zIndex": 31, "style": {"label": "执行动作", "options": ["远程巡检诊断", "启动强冷风机", "紧急降载 20%", "复位保护告警"], "defaultValue": "远程巡检诊断", "multiple": False}},
                        {"id": "w_pb_dlg_note", "type": "ctrl_input", "title": "操作备注", "parentId": "w_pb_dlg", "parentTab": "default", "x": 14, "y": 136, "w": 492, "h": 38, "zIndex": 31, "style": {"label": "操作备注", "placeholder": "输入遥控操作说明...", "defaultValue": "例行遥控巡检"}},
                        {"id": "w_pb_dlg_ok", "type": "ctrl_button", "title": "确认下发", "parentId": "w_pb_dlg", "parentTab": "default", "x": 14, "y": 194, "w": 238, "h": 38, "zIndex": 31, "style": {"text": "✓ 确认下发并关闭", "variant": "primary"}},
                        {"id": "w_pb_dlg_cancel", "type": "ctrl_button", "title": "取消关闭", "parentId": "w_pb_dlg", "parentTab": "default", "x": 268, "y": 194, "w": 238, "h": 38, "zIndex": 31, "style": {"text": "取消关闭", "variant": "default"}},
                    ],
                }
            ],
            "interactions": [
                # 1. 多级列表树联动
                {"id": "pb_tree_var", "sourceId": "w_pb_tree", "signal": "onNodeClick", "slot": "set_var", "params": {"varName": "region", "value": "{{event.value}}"}},
                {"id": "pb_tree_ref", "sourceId": "w_pb_tree", "signal": "onNodeClick", "slot": "refresh_widget", "targetId": "w_pb_table", "params": {"queryParams": {"region": "{{event.value}}"}}},
                {"id": "pb_tree_lbl", "sourceId": "w_pb_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "w_pb_last_act", "params": {"value": "多级树选中「{{event.label}}」，已按片区「{{event.value}}」刷新设备台账"}},
                {"id": "pb_tree_log", "sourceId": "w_pb_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "info", "value": "[多级树筛选] 节点={{event.label}}，筛选条件 region={{event.value}}"}},
                {"id": "pb_tree_dbl", "sourceId": "w_pb_tree", "signal": "onNodeDblClick", "slot": "open_dialog", "targetId": "w_pb_dlg", "params": {}},
                # 2. 表格单元格联动（整行指标同步 + 按列条件触发设备动作与弹窗）
                {"id": "pb_tbl_v1", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_station", "value": "{{event.row.station}}"}},
                {"id": "pb_tbl_v2", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_device", "value": "{{event.row.device_code}}"}},
                {"id": "pb_tbl_v3", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_type", "value": "{{event.row.device_type}}"}},
                {"id": "pb_tbl_v4", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_load", "value": "{{event.row.load_kw}}"}},
                {"id": "pb_tbl_v5", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_temp", "value": "{{event.row.temp_c}}"}},
                {"id": "pb_tbl_v6", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "selected_health", "value": "{{event.row.health_status}}"}},
                {"id": "pb_tbl_lcd", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_lcd_load", "params": {"value": "{{event.row.load_kw}}"}},
                {"id": "pb_tbl_eff", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_prog_eff", "params": {"value": "{{event.row.efficiency_pct}}"}},
                {"id": "pb_tbl_tmp", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_prog_temp", "params": {"value": "{{event.row.temp_c}}"}},
                {"id": "pb_tbl_led", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_led_health", "params": {"value": "{{event.row.health_status}}"}},
                {"id": "pb_tbl_lbl", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_last_act", "params": {"value": "点击单元格 [{{event.colKey}}={{event.value}}] → 已同步 {{event.row.device_code}} 负荷/效率/温度/联锁灯"}},
                {"id": "pb_tbl_log", "sourceId": "w_pb_table", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "info", "value": "[表格单元格联动] {{event.row.station}}/{{event.row.device_code}} 列={{event.colKey}} 值={{event.value}}"}},
                {"id": "pb_tbl_temp_fan", "sourceId": "w_pb_table", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": "temp_c"}, "slot": "set_widget_value", "targetId": "w_pb_led_fan", "params": {"value": "info"}},
                {"id": "pb_tbl_temp_log", "sourceId": "w_pb_table", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": "temp_c"}, "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "warn", "value": "[热保护联动] 点击温度列({{event.value}}°C) → 自动启动 {{event.row.device_code}} 强冷散热风机"}},
                {"id": "pb_tbl_status_dlg", "sourceId": "w_pb_table", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": "health_status"}, "slot": "open_dialog", "targetId": "w_pb_dlg", "params": {}},
                {"id": "pb_tbl_status_log", "sourceId": "w_pb_table", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": "health_status"}, "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "warn", "value": "[状态列触发] 点击健康状态({{event.value}}) → 自动唤起 {{event.row.device_code}} 遥控弹窗"}},
                {"id": "pb_tbl_dbl", "sourceId": "w_pb_table", "signal": "onCellDblClick", "slot": "open_dialog", "targetId": "w_pb_dlg", "params": {}},
                # 3. 顶部命令按钮联动（调用模态窗 / 同步指令 / 多设备状态模拟 / 全站复位）
                {"id": "pb_btn_open", "sourceId": "w_pb_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "w_pb_dlg", "params": {}},
                {"id": "pb_btn_diag", "sourceId": "w_pb_btn_diag", "signal": "onClick", "slot": "exec_command", "targetId": "w_pb_last_act", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "w_pb_log", "cmdParams": {"region": "{{vars.selected_station}}", "node": "{{vars.selected_device}}", "threshold": "85"}}},
                {"id": "pb_btn_alarm_1", "sourceId": "w_pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_prog_temp", "params": {"value": "68.5"}},
                {"id": "pb_btn_alarm_2", "sourceId": "w_pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_led_health", "params": {"value": "danger"}},
                {"id": "pb_btn_alarm_3", "sourceId": "w_pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_led_fan", "params": {"value": "info"}},
                {"id": "pb_btn_alarm_4", "sourceId": "w_pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "danger", "value": "[过温告警模拟] {{vars.selected_device}} 温度升至 68.5°C → 联锁红灯闪烁 + 强冷风机自动启机"}},
                {"id": "pb_btn_alarm_5", "sourceId": "w_pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_last_act", "params": {"value": "⚠ 过温告警已触发：温度 68.5°C，联锁红灯告警，强冷风机运行中"}},
                {"id": "pb_btn_rst_1", "sourceId": "w_pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_prog_temp", "params": {"value": "41.2"}},
                {"id": "pb_btn_rst_2", "sourceId": "w_pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_led_health", "params": {"value": "ok"}},
                {"id": "pb_btn_rst_3", "sourceId": "w_pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_led_fan", "params": {"value": "off"}},
                {"id": "pb_btn_rst_4", "sourceId": "w_pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "ok", "value": "[一键复位] {{vars.selected_device}} 恢复正常 (41.2°C)，强冷风机已停机"}},
                {"id": "pb_btn_rst_5", "sourceId": "w_pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_last_act", "params": {"value": "✓ 已复位正常：联锁绿灯常亮，风机待机离线"}},
                {"id": "pb_btn_all_1", "sourceId": "w_pb_btn_all", "signal": "onClick", "slot": "set_var", "params": {"varName": "region", "value": ""}},
                {"id": "pb_btn_all_2", "sourceId": "w_pb_btn_all", "signal": "onClick", "slot": "refresh_widget", "targetId": "w_pb_table", "params": {"queryParams": {"region": ""}}},
                {"id": "pb_btn_all_3", "sourceId": "w_pb_btn_all", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "info", "value": "[全站复位] 已清空区域筛选，显示全部 8 台设备"}},
                # 4. 模态弹窗内部闭环（选择动作 -> 下发受控指令 -> 驱动风机灯 -> 写日志 -> 自动关闭弹窗）
                {"id": "pb_dlg_act_var", "sourceId": "w_pb_dlg_act", "signal": "onChange", "slot": "set_var", "params": {"varName": "cmd_action", "value": "{{event.value}}"}},
                {"id": "pb_dlg_note_var", "sourceId": "w_pb_dlg_note", "signal": "onChange", "slot": "set_var", "params": {"varName": "cmd_note", "value": "{{event.value}}"}},
                {"id": "pb_dlg_ok_cmd", "sourceId": "w_pb_dlg_ok", "signal": "onClick", "slot": "exec_command", "targetId": "w_pb_last_act", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "w_pb_log", "cmdParams": {"region": "{{vars.selected_station}}", "node": "{{vars.selected_device}}({{vars.cmd_action}})", "threshold": "80"}}},
                {"id": "pb_dlg_ok_fan", "sourceId": "w_pb_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_led_fan", "params": {"value": "info"}},
                {"id": "pb_dlg_ok_log", "sourceId": "w_pb_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "w_pb_log", "params": {"level": "ok", "value": "[弹窗遥控下发] 目标={{vars.selected_device}} · 动作={{vars.cmd_action}} · 备注={{vars.cmd_note}}"}},
                {"id": "pb_dlg_ok_close", "sourceId": "w_pb_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "w_pb_dlg", "params": {}},
                {"id": "pb_dlg_cancel", "sourceId": "w_pb_dlg_cancel", "signal": "onClick", "slot": "close_dialog", "targetId": "w_pb_dlg", "params": {}},
            ],
        }
        if existing_pb:
            conn.execute(
                "UPDATE dashboards SET name = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (
                    "⚡ 交互实战样例：多级树·按钮·弹窗·表格联动设备",
                    "完整演示：3级多级列表树定义与筛选、命令按钮调用模态弹窗与受控指令、点击设备表格不同单元格联动数码管/进度条/状态灯/风机动作与日志闭环",
                    json.dumps(playbook_cfg, ensure_ascii=False),
                    ts,
                    existing_pb["id"],
                ),
            )
        else:
            conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'interactive', 'general', ?, ?, ?, ?)",
                (
                    "⚡ 交互实战样例：多级树·按钮·弹窗·表格联动设备",
                    playbook_code,
                    "完整演示：3级多级列表树定义与筛选、命令按钮调用模态弹窗与受控指令、点击设备表格不同单元格联动数码管/进度条/状态灯/风机动作与日志闭环",
                    json.dumps(playbook_cfg, ensure_ascii=False),
                    ts,
                    ts,
                ),
            )


def _seed_gis_3d_demo(conn: Any, ts: str) -> None:
    """幂等预置 v19.0 空间地理点/线/面数据集及「🗺 GIS 空间 2D/3D 全景态势大屏」。"""
    ds_row = conn.execute("SELECT id FROM datasources WHERE type = 'sqlite' ORDER BY id ASC LIMIT 1").fetchone()
    if not ds_row:
        ds_row = conn.execute("SELECT id FROM datasources ORDER BY id ASC LIMIT 1").fetchone()
    if not ds_row:
        return
    ds_id = ds_row["id"]

    geo_datasets = [
        (
            "全国能源站点空间点数据",
            "geo_points_sites",
            "SELECT site_code, site_name, province, lon, lat, capacity_mw, load_rate, status FROM geo_power_sites",
            ["site_code", "site_name", "province", "lon", "lat", "capacity_mw", "load_rate", "status"],
            {
                "site_name": {"label": "站点名称", "role": "dimension"},
                "province": {"label": "省份", "role": "dimension"},
                "lon": {"label": "经度", "role": "dimension"},
                "lat": {"label": "纬度", "role": "dimension"},
                "capacity_mw": {"label": "装机容量(MW)", "role": "measure", "unit": "MW"},
                "load_rate": {"label": "负载率(%)", "role": "measure", "unit": "%"},
            },
        ),
        (
            "全国特高压输电走廊线数据",
            "geo_lines_corridor",
            "SELECT line_code, line_name, src_city, dst_city, src_lon, src_lat, dst_lon, dst_lat, path_json, flow_mw, voltage_kv FROM geo_corridor_lines",
            ["line_code", "line_name", "src_city", "dst_city", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "flow_mw", "voltage_kv"],
            {
                "line_name": {"label": "走廊名称", "role": "dimension"},
                "src_city": {"label": "起点城市", "role": "dimension"},
                "dst_city": {"label": "终点城市", "role": "dimension"},
                "flow_mw": {"label": "输送功率(MW)", "role": "measure", "unit": "MW"},
                "voltage_kv": {"label": "电压等级(kV)", "role": "measure", "unit": "kV"},
            },
        ),
        (
            "重点能源示范片区面数据",
            "geo_polygons_zones",
            "SELECT zone_code, zone_name, category, center_lon, center_lat, height_m, load_mw, polygon_json FROM geo_zone_polygons",
            ["zone_code", "zone_name", "category", "center_lon", "center_lat", "height_m", "load_mw", "polygon_json"],
            {
                "zone_name": {"label": "片区名称", "role": "dimension"},
                "category": {"label": "类型", "role": "dimension"},
                "height_m": {"label": "3D高度(m)", "role": "measure", "unit": "m"},
                "load_mw": {"label": "片区负荷(MW)", "role": "measure", "unit": "MW"},
            },
        ),
    ]
    for name, code, sql, fields, fmeta in geo_datasets:
        if not conn.execute("SELECT id FROM datasets WHERE code = ?", (code,)).fetchone():
            conn.execute(
                "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, 'sql', ?, '[]', ?, ?, ?, ?)",
                (
                    ds_id,
                    name,
                    code,
                    sql,
                    json.dumps(fields, ensure_ascii=False),
                    json.dumps({"cacheTtl": 0, "fieldMeta": fmeta}, ensure_ascii=False),
                    ts,
                    ts,
                ),
            )

    bi_code = "bi_gis_3d_panorama"
    existing_gis = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (bi_code,)).fetchone()
    if existing_gis:
        raw_cfg = str(existing_gis["config_json"] or "")
        if '"offline_vector"' in raw_cfg:
            conn.execute(
                "UPDATE dashboards SET config_json = ?, updated_at = ? WHERE id = ?",
                (raw_cfg.replace('"offline_vector"', '"osm_carto_dark"'), ts, existing_gis["id"]),
            )
    else:
        gis_cfg = {
            "canvas": {"width": 1280, "height": 740, "bgColor": "#071122", "layoutMode": "free"},
            "widgets": [
                {
                    "id": "w_gis_title",
                    "type": "title",
                    "title": "🗺 GIS 空间 2D/3D 全景态势（MapLibre + Deck.gl + AntV L7）",
                    "x": 16, "y": 10, "w": 1052, "h": 42, "zIndex": 2,
                    "dataConfig": {"text": "🗺 GIS 空间 2D/3D 全景态势（MapLibre + Deck.gl + AntV L7）"},
                    "style": {"fontSize": 18, "frame": "tech"},
                },
                {
                    "id": "w_gis_clock",
                    "type": "clock",
                    "title": "时钟",
                    "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2,
                    "dataConfig": {},
                    "style": {"frame": "tech"},
                },
                {
                    "id": "w_gis_col3d",
                    "type": "geo_column_3d",
                    "title": "Deck.gl 3D 能源站点立体柱",
                    "x": 16, "y": 62, "w": 616, "h": 324, "zIndex": 2,
                    "dataConfig": {
                        "datasetCode": "geo_points_sites",
                        "lonField": "lon", "latField": "lat",
                        "valueField": "capacity_mw", "nameField": "site_name",
                    },
                    "style": {"frame": "tech", "basemap": "osm_carto_dark", "pitch": 45, "colorScheme": "cyan_blue"},
                },
                {
                    "id": "w_gis_arc3d",
                    "type": "geo_arc_3d",
                    "title": "Deck.gl 3D 特高压输电飞线走廊",
                    "x": 648, "y": 62, "w": 616, "h": 324, "zIndex": 2,
                    "dataConfig": {
                        "datasetCode": "geo_lines_corridor",
                        "srcLonField": "src_lon", "srcLatField": "src_lat",
                        "dstLonField": "dst_lon", "dstLatField": "dst_lat",
                        "valueField": "flow_mw", "nameField": "line_name",
                    },
                    "style": {"frame": "tech", "basemap": "osm_carto_dark", "pitch": 45, "colorScheme": "fire_heat"},
                },
                {
                    "id": "w_gis_poly3d",
                    "type": "geo_polygon_3d",
                    "title": "Deck.gl 3D 示范片区立体白模",
                    "x": 16, "y": 398, "w": 616, "h": 326, "zIndex": 2,
                    "dataConfig": {
                        "datasetCode": "geo_polygons_zones",
                        "geoField": "polygon_json", "heightField": "height_m",
                        "valueField": "load_mw", "nameField": "zone_name",
                    },
                    "style": {"frame": "tech", "basemap": "osm_carto_dark", "pitch": 45, "extruded": True, "colorScheme": "emerald"},
                },
                {
                    "id": "w_gis_l7_pt",
                    "type": "l7_point_bubble",
                    "title": "AntV L7 站点呼吸气泡态势",
                    "x": 648, "y": 398, "w": 616, "h": 326, "zIndex": 2,
                    "dataConfig": {
                        "datasetCode": "geo_points_sites",
                        "lonField": "lon", "latField": "lat",
                        "valueField": "capacity_mw", "nameField": "site_name",
                    },
                    "style": {"frame": "tech", "basemap": "osm_carto_dark", "pitch": 0, "colorScheme": "violet_gold"},
                },
            ],
        }
        conn.execute(
            "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'gis', 'general', ?, ?, ?, ?)",
            (
                "🗺 GIS 空间 2D/3D 全景态势大屏",
                bi_code,
                "基于 OSM + Protomaps（在线/离线）+ MapLibre GL JS + Deck.gl + AntV L7 的点/线/面 2D/3D 空间可视化",
                json.dumps(gis_cfg, ensure_ascii=False),
                ts,
                ts,
            ),
        )

    # 预置时间序列曲线数据集与演示大屏
    if not conn.execute("SELECT id FROM datasets WHERE code = 'ts_curve_power'").fetchone():
        conn.execute(
            "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'ts_curve_power', 'sql', ?, '[]', ?, ?, ?, ?)",
            (
                ds_id,
                "时间序列电力调度曲线数据",
                "SELECT id, ts_time, granularity, load_mw, pv_mw, wind_mw, plan_mw, price_yuan FROM ts_power_curve ORDER BY ts_time ASC",
                json.dumps(["id", "ts_time", "granularity", "load_mw", "pv_mw", "wind_mw", "plan_mw", "price_yuan"], ensure_ascii=False),
                json.dumps(
                    {
                        "cacheTtl": 0,
                        "fieldMeta": {
                            "ts_time": {"label": "时刻", "role": "dimension"},
                            "granularity": {"label": "粒度", "role": "dimension"},
                            "load_mw": {"label": "系统负荷(MW)", "role": "measure", "unit": "MW"},
                            "pv_mw": {"label": "光伏出力(MW)", "role": "measure", "unit": "MW"},
                            "wind_mw": {"label": "风电出力(MW)", "role": "measure", "unit": "MW"},
                            "plan_mw": {"label": "调度计划(MW)", "role": "measure", "unit": "MW"},
                            "price_yuan": {"label": "实时电价(元)", "role": "measure", "unit": "元"},
                        },
                    },
                    ensure_ascii=False,
                ),
                ts,
                ts,
            ),
        )

    ts_bi_code = "bi_ts_curve_demo"
    if not conn.execute("SELECT id FROM dashboards WHERE code = ?", (ts_bi_code,)).fetchone():
        ts_cfg = {
            "canvas": {"width": 1280, "height": 740, "bgColor": "#071122", "layoutMode": "free"},
            "widgets": [
                {
                    "id": "w_ts_title",
                    "type": "title",
                    "title": "📈 时间序列多曲线调度看板（双轴 / 平移 / 样式定制 / 拖拽右键回写）",
                    "x": 16, "y": 10, "w": 1052, "h": 42, "zIndex": 2,
                    "dataConfig": {"text": "📈 时间序列多曲线调度看板（双轴 / 平移 / 样式定制 / 拖拽右键回写）"},
                    "style": {"fontSize": 18, "frame": "tech"},
                },
                {
                    "id": "w_ts_clock",
                    "type": "clock",
                    "title": "时钟",
                    "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2,
                    "dataConfig": {},
                    "style": {"frame": "tech"},
                },
                {
                    "id": "w_ts_main",
                    "type": "ts_curve",
                    "title": "主网负荷与电价双轴曲线（支持连续拖拽+右键保存）",
                    "x": 16, "y": 62, "w": 1248, "h": 340, "zIndex": 2,
                    "dataConfig": {"datasetCode": "ts_curve_power", "timeField": "ts_time", "granularityField": "granularity"},
                    "editConfig": {"enabled": True, "scope": "all", "dragCurve": True, "tableName": "ts_power_curve", "pkField": "id"},
                    "style": {
                        "frame": "tech",
                        "granularity": "day",
                        "displayMode": "area",
                        "series": [
                            {"field": "load_mw", "title": "系统负荷(MW)", "seriesType": "smooth", "yAxisIndex": 0, "color": "#38BDF8", "lineWidth": 2.5, "lineStyle": "solid", "pointShape": "circle", "pointSize": 4, "pointColor": "#38BDF8", "areaFill": True, "stack": False, "editable": True},
                            {"field": "plan_mw", "title": "调度计划(MW)", "seriesType": "line", "yAxisIndex": 0, "color": "#F59E0B", "lineWidth": 2, "lineStyle": "dashed", "pointShape": "hollow", "pointSize": 3.5, "pointColor": "#F59E0B", "areaFill": False, "stack": False, "editable": True},
                            {"field": "price_yuan", "title": "实时电价(元)", "seriesType": "step", "yAxisIndex": 1, "color": "#A855F7", "lineWidth": 2, "lineStyle": "solid", "pointShape": "diamond", "pointSize": 4, "pointColor": "#C084FC", "areaFill": False, "stack": False, "editable": False},
                        ],
                    },
                },
                {
                    "id": "w_ts_mix",
                    "type": "ts_curve",
                    "title": "新能源风光堆叠柱 + 负荷曲线混合视图",
                    "x": 16, "y": 414, "w": 1248, "h": 310, "zIndex": 2,
                    "dataConfig": {"datasetCode": "ts_curve_power", "timeField": "ts_time", "granularityField": "granularity"},
                    "editConfig": {"enabled": False},
                    "style": {
                        "frame": "tech",
                        "granularity": "month",
                        "displayMode": "combo",
                        "series": [
                            {"field": "pv_mw", "title": "光伏出力(MW)", "seriesType": "bar", "yAxisIndex": 0, "color": "#FACC15", "lineWidth": 2, "lineStyle": "solid", "pointShape": "none", "pointSize": 0, "pointColor": "#FACC15", "areaFill": False, "stack": True, "editable": False},
                            {"field": "wind_mw", "title": "风电出力(MW)", "seriesType": "bar", "yAxisIndex": 0, "color": "#34D399", "lineWidth": 2, "lineStyle": "solid", "pointShape": "none", "pointSize": 0, "pointColor": "#34D399", "areaFill": False, "stack": True, "editable": False},
                            {"field": "load_mw", "title": "总负荷(MW)", "seriesType": "smooth", "yAxisIndex": 0, "color": "#38BDF8", "lineWidth": 2.5, "lineStyle": "solid", "pointShape": "square", "pointSize": 4, "pointColor": "#38BDF8", "areaFill": False, "stack": False, "editable": False},
                        ],
                    },
                },
            ],
        }
        conn.execute(
            "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'analytics', 'general', ?, ?, ?, ?)",
            (
                "📈 时间序列多曲线调度看板",
                ts_bi_code,
                "支持当时/当日/当月/当年切换与左右平移、双轴多曲线样式定制、点击图例显隐及鼠标连续拖拽右键回写数据库",
                json.dumps(ts_cfg, ensure_ascii=False),
                ts,
                ts,
            ),
        )
