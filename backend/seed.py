"""预置数据源、数据集、数据字典、报表模板与 大屏种子数据模块（支持幂等升级）。"""

from __future__ import annotations

import json
from backend.db import get_meta_conn, get_sample_db_path, now_iso


def seed_initial_data() -> None:
    """确保内置示例数据源、数据集、字典、报表模板与 大屏就绪（幂等写入）。"""
    with get_meta_conn() as conn:
        ts = now_iso()
        sample_db = str(get_sample_db_path())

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
