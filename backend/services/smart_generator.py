"""离线智能生成引擎（5 秒生成报表与 BI 大屏）、可视化 SQL 生成器与可选 AI 辅助接口。"""

from __future__ import annotations

import os
import re
from typing import Any

import httpx

from backend.services.datasource_service import execute_dataset_by_code
from backend.services.formula_engine import index_to_col_letters, to_number


def _classify_fields(fields: list[str], rows: list[dict[str, Any]]) -> dict[str, list[str]]:
    """根据样例数据自动识别维度字段、时间字段与数值度量字段。"""
    dims: list[str] = []
    dates: list[str] = []
    metrics: list[str] = []

    date_re = re.compile(r"^\d{4}[-/]\d{2}([-/]\d{2})?")
    for f in fields:
        fl = f.lower()
        if fl == "id" or fl.endswith("_id"):
            continue
        samples = [r.get(f) for r in rows[:30] if r.get(f) not in (None, "")]
        if not samples:
            dims.append(f)
            continue
        if any(k in fl for k in ("date", "month", "time", "quarter", "year")) or all(
            date_re.match(str(v)) for v in samples[:5]
        ):
            dates.append(f)
            continue
        num_cnt = sum(1 for v in samples if to_number(v) is not None and not isinstance(v, bool))
        if num_cnt >= max(1, len(samples) * 0.8):
            metrics.append(f)
        else:
            dims.append(f)
    return {"dims": dims, "dates": dates, "metrics": metrics}


def generate_smart_report_config(dataset_code: str, title: str = "") -> dict[str, Any]:
    """根据指定数据集采样特征，纯离线自动构建生产级分组汇总报表配置。"""
    res = execute_dataset_by_code(dataset_code, runtime_params={}, limit=50)
    fields = res["fields"]
    rows = res["rows"]
    if not fields:
        raise ValueError(f"数据集 '{dataset_code}' 无可用字段")

    cls = _classify_fields(fields, rows)
    ordered = (cls["dims"][:3] + cls["dates"][:2] + cls["metrics"][:5])[:10]
    if not ordered:
        ordered = fields[:8]

    ncols = len(ordered)
    cells: dict[str, Any] = {
        "0,0": {
            "value": title or f"{dataset_code} 智能分析汇总报表",
            "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1E3A8A", "color": "#FFFFFF"},
        }
    }
    col_widths: dict[str, int] = {}
    sub_aggs: dict[str, str] = {}
    first_metric_idx: int | None = None

    for c, f in enumerate(ordered):
        is_metric = f in cls["metrics"]
        col_widths[str(c)] = 115 if is_metric else 125
        # 表头行
        cells[f"1,{c}"] = {
            "value": f,
            "style": {"bold": True, "bg": "#E2E8F0", "align": "right" if is_metric else "center", "border": True},
        }
        # 明细数据行：首列维度自动分组，首数值列启用数据条
        if c == 0 and f in cls["dims"]:
            expr = f"#{{{dataset_code}.group({f})}}"
        else:
            expr = f"#{{{dataset_code}.{f}}}"
        st: dict[str, Any] = {"align": "right" if is_metric else "center", "border": True}
        if is_metric:
            st["format"] = "number2"
            if first_metric_idx is None:
                first_metric_idx = c
                st["dataBar"] = True
            sub_aggs[str(c)] = "sum"
        cells[f"2,{c}"] = {"value": expr, "style": st}

        # 总计行
        col_let = index_to_col_letters(c)
        if c == 0:
            cells[f"3,{c}"] = {"value": "总计", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}}
        elif is_metric:
            cells[f"3,{c}"] = {
                "value": f"=SUM({col_let}3:{col_let}3)",
                "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": "number2", "border": True},
            }
        else:
            cells[f"3,{c}"] = {"value": "", "style": {"bg": "#DBEAFE", "border": True}}

    # 若同时具备维度与数值，自动附带 1 张嵌入式柱状图表浮层
    embedded_charts = []
    if (cls["dims"] or cls["dates"]) and cls["metrics"]:
        embedded_charts.append({
            "id": "rc_auto_1",
            "type": "bar",
            "title": f"{cls['metrics'][0]} 分布图",
            "height": 220,
            "datasetCode": dataset_code,
            "xField": (cls["dims"] or cls["dates"])[0],
            "yField": cls["metrics"][0],
        })

    return {
        "datasetCodes": [dataset_code],
        "params": [],
        "printConfig": {
            "paper": "A4",
            "orientation": "landscape",
            "marginMm": 10,
            "showPageBreak": True,
            "fixedRowsPerPage": 0,
            "headerText": title or dataset_code,
            "footerText": "第 &P 页 / 共 &N 页 · Report",
            "watermarkText": "",
            "bgImageUrl": "",
            "bgOpacity": 0.18,
        },
        "sheets": [
            {
                "name": "智能汇总表",
                "rows": 12,
                "cols": max(ncols, 6),
                "freeze": {"row": 2, "col": 1},
                "colWidths": col_widths,
                "rowHeights": {"0": 36, "1": 28, "2": 26, "3": 28},
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": max(0, ncols - 1)}],
                "groupSubtotal": {
                    "enabled": bool(cls["dims"] and sub_aggs),
                    "label": "小计",
                    "labelCol": 1 if ncols > 1 else 0,
                    "bg": "#F1F5F9",
                    "aggregations": sub_aggs,
                },
                "conditionalFormats": [],
                "charts": embedded_charts,
                "cells": cells,
            }
        ],
    }


def generate_smart_dashboard_config(dataset_code: str, title: str = "") -> dict[str, Any]:
    """根据数据集字段特征，纯离线自动排版生成高密度 1280x740 BI 监控大屏配置。"""
    res = execute_dataset_by_code(dataset_code, runtime_params={}, limit=60)
    fields = res["fields"]
    rows = res["rows"]
    if not fields:
        raise ValueError(f"数据集 '{dataset_code}' 无可用字段")

    cls = _classify_fields(fields, rows)
    dim_f = (cls["dims"] or cls["dates"] or fields)[0]
    time_f = (cls["dates"] or cls["dims"] or fields)[0]
    metrics = cls["metrics"] or [fields[-1]]
    m1 = metrics[0]
    m2 = metrics[1] if len(metrics) > 1 else m1
    m3 = metrics[2] if len(metrics) > 2 else m1

    accents = ["#2563EB", "#0D9488", "#D97706", "#7C3AED"]
    widgets: list[dict[str, Any]] = [
        {
            "id": "auto_title", "type": "title", "title": title or f"{dataset_code} 智能分析大屏",
            "x": 16, "y": 10, "w": 1052, "h": 42, "zIndex": 1, "visible": True, "locked": False,
            "style": {"fontSize": 18, "align": "left", "frame": "tech"},
            "dataConfig": {"text": title or f"{dataset_code} · 智能可视化监控大屏"},
        },
        {
            "id": "auto_clock", "type": "clock", "title": "时钟",
            "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2, "visible": True, "locked": False,
            "style": {"frame": "tech"}, "dataConfig": {},
        },
    ]

    kpi_defs = [
        (f"{m1} 总计", m1, "sum"),
        (f"{m1} 均值", m1, "avg"),
        (f"{m2} 峰值", m2, "max"),
        ("记录总数", m3, "count"),
    ]
    for i, (kt, kf, agg) in enumerate(kpi_defs):
        widgets.append({
            "id": f"auto_kpi_{i+1}", "type": "kpi", "title": kt,
            "x": 16 + i * 316, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
            "style": {"accent": accents[i], "agg": agg, "unit": "", "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "valueField": kf},
        })

    widgets.extend([
        {
            "id": "auto_line", "type": "line", "title": f"{m1} 趋势分布",
            "x": 16, "y": 162, "w": 616, "h": 270, "zIndex": 3, "visible": True, "locked": False,
            "style": {"area": True, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": time_f, "yField": m1, "yField2": m2 if m2 != m1 else ""},
        },
        {
            "id": "auto_bar", "type": "bar", "title": f"{dim_f} × {m1} 对比",
            "x": 648, "y": 162, "w": 360, "h": 270, "zIndex": 3, "visible": True, "locked": False,
            "style": {"frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
        },
        {
            "id": "auto_pie", "type": "pie", "title": f"{dim_f} 占比结构",
            "x": 1020, "y": 162, "w": 244, "h": 270, "zIndex": 3, "visible": True, "locked": False,
            "style": {"donut": True, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
        },
        {
            "id": "auto_prog", "type": "progress", "title": f"{m1} 排行进度",
            "x": 16, "y": 444, "w": 410, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
        },
        {
            "id": "auto_table", "type": "table", "title": f"{dataset_code} 实时明细表",
            "x": 438, "y": 444, "w": 826, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"maxRows": 10, "autoScroll": True, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "columns": fields[:7]},
        },
    ])

    return {
        "canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 0, "carouselSec": 0},
        "pages": [{"name": "总览页", "widgets": widgets}],
        "widgets": widgets,
    }


def build_visual_sql(spec: dict[str, Any]) -> str:
    """可视化 SQL 生成器：由表名、列、聚合、分组、筛选与排序拼装安全只读 SELECT 语句。"""
    ident_re = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
    table = str(spec.get("table") or "").strip()
    if not ident_re.match(table):
        raise ValueError("非法的表名标识")

    select_parts: list[str] = []
    dims = [c for c in (spec.get("columns") or []) if ident_re.match(str(c))]
    aggs = spec.get("aggregations") or []
    valid_ops = {"SUM", "AVG", "COUNT", "MAX", "MIN"}

    for d in dims:
        select_parts.append(d)
    for ag in aggs:
        col = str(ag.get("column") or "").strip()
        op = str(ag.get("op") or "SUM").upper()
        alias = str(ag.get("alias") or f"{op.lower()}_{col}").strip()
        if op in valid_ops and (col == "*" or ident_re.match(col)) and ident_re.match(alias):
            expr = f"ROUND({op}({col}), 2)" if op in ("SUM", "AVG") else f"{op}({col})"
            select_parts.append(f"{expr} AS {alias}")

    if not select_parts:
        select_parts = ["*"]

    where_parts: list[str] = []
    valid_cmp = {"=", "!=", ">", ">=", "<", "<=", "LIKE"}
    for flt in spec.get("filters") or []:
        col = str(flt.get("column") or "").strip()
        op = str(flt.get("op") or "=").upper()
        val = str(flt.get("value") or "").strip()
        if not (ident_re.match(col) and op in valid_cmp):
            continue
        if val.startswith(":"):
            where_parts.append(f"({val} = '' OR {col} {op} {val})")
        else:
            escaped = val.replace("'", "''")
            where_parts.append(f"{col} {op} '{escaped}'")

    sql = f"SELECT {', '.join(select_parts)} FROM {table}"
    if where_parts:
        sql += " WHERE " + " AND ".join(where_parts)
    if aggs and dims:
        sql += " GROUP BY " + ", ".join(dims)

    order_col = str(spec.get("orderBy") or "").strip()
    order_dir = "DESC" if str(spec.get("orderDir") or "ASC").upper() == "DESC" else "ASC"
    if order_col and ident_re.match(order_col):
        sql += f" ORDER BY {order_col} {order_dir}"

    limit = int(spec.get("limit") or 200)
    sql += f" LIMIT {max(1, min(limit, 5000))}"
    return sql


def ai_suggest_sql(prompt: str, schema_summary: str) -> dict[str, Any]:
    """可选 AI SQL 辅助：配置了 REPORT_AI_URL 时调用 OpenAI/Ollama 兼容接口，否则离线规则匹配。"""
    api_url = os.environ.get("REPORT_AI_URL", "").strip()
    if api_url:
        api_key = os.environ.get("REPORT_AI_KEY", "").strip()
        model = os.environ.get("REPORT_AI_MODEL", "gpt-4o-mini")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        try:
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(
                    api_url,
                    headers=headers,
                    json={
                        "model": model,
                        "messages": [
                            {"role": "system", "content": f"仅返回一条 SQLite 只读 SELECT 语句，不要解释。库表结构:\n{schema_summary}"},
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": 0.1,
                    },
                )
                resp.raise_for_status()
                content = resp.json()["choices"][0]["message"]["content"].strip()
                sql = re.sub(r"^```sql\s*|\s*```$", "", content, flags=re.IGNORECASE).strip()
                return {"sql": sql, "mode": "llm"}
        except Exception as exc:
            return {"sql": _offline_prompt_to_sql(prompt), "mode": "offline_fallback", "note": str(exc)}

    return {"sql": _offline_prompt_to_sql(prompt), "mode": "offline"}


def _offline_prompt_to_sql(prompt: str) -> str:
    p = prompt or ""
    if "设备" in p or "能耗" in p or "温度" in p:
        return "SELECT station, device_code, device_type, load_kw, efficiency_pct, temp_c, health_status FROM equipment_metrics ORDER BY load_kw DESC"
    if "漏斗" in p or "转化" in p:
        return "SELECT stage, count, conversion_pct FROM sales_funnel ORDER BY id"
    if "预算" in p:
        return "SELECT dept, quarter, budget_amount, actual_amount, ROUND(actual_amount * 100.0 / budget_amount, 2) AS rate, owner FROM budget_entries ORDER BY id"
    if "月" in p or "趋势" in p or "kpi" in p.lower():
        return "SELECT month, revenue, target, achieve_rate, orders_count, on_time_rate FROM monthly_kpi ORDER BY month"
    if "区域" in p and ("汇总" in p or "统计" in p or "排行" in p):
        return "SELECT region, ROUND(SUM(amount), 2) AS total_amount, ROUND(SUM(profit), 2) AS total_profit, COUNT(*) AS order_cnt FROM sales_orders GROUP BY region ORDER BY total_amount DESC"
    return "SELECT order_no, order_date, quarter, region, category, product_name, quantity, amount, margin_pct, status FROM sales_orders ORDER BY order_date DESC LIMIT 50"
