"""离线智能生成引擎（5 秒生成多场景表单 / 大屏 / 分析文档与三端协同套件）、可视化 SQL 生成器与可选 AI 辅助接口。"""

from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx

from backend.db import get_meta_conn
from backend.services.datasource_service import execute_dataset_by_code, infer_field_meta
from backend.services.formula_engine import index_to_col_letters, to_number


def _classify_fields(fields: list[str], rows: list[dict[str, Any]], fmeta: dict[str, Any] | None = None) -> dict[str, list[str]]:
    """结合语义元数据与样例数据识别维度字段、时间字段、地理字段与数值度量字段。"""
    dims: list[str] = []
    dates: list[str] = []
    metrics: list[str] = []
    geos: list[str] = []
    meta = fmeta if isinstance(fmeta, dict) else {}

    date_re = re.compile(r"^\d{4}[-/]\d{2}([-/]\d{2})?")
    for f in fields:
        fl = f.lower()
        fm = meta.get(f) if isinstance(meta.get(f), dict) else {}
        role = str(fm.get("role") or "").lower()
        if role == "key" or (not role and (fl == "id" or fl.endswith("_id"))):
            continue
        if role == "time":
            dates.append(f)
            continue
        if role == "geo":
            geos.append(f)
            dims.append(f)
            continue
        if role == "metric":
            metrics.append(f)
            continue
        if role == "dim":
            dims.append(f)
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
        if any(k in fl for k in ("region", "province", "city", "area", "station")):
            geos.append(f)
        num_cnt = sum(1 for v in samples if to_number(v) is not None and not isinstance(v, bool))
        if num_cnt >= max(1, len(samples) * 0.8):
            metrics.append(f)
        else:
            dims.append(f)
    return {"dims": dims, "dates": dates, "metrics": metrics, "geos": geos}


def _load_dataset_with_meta(dataset_code: str, limit: int = 60) -> tuple[dict[str, Any], dict[str, dict[str, Any]], dict[str, Any]]:
    """查询数据集记录、自动补齐字段语义元数据并返回样例结果。"""
    res = execute_dataset_by_code(dataset_code, runtime_params={}, limit=limit)
    fields = list(res.get("fields") or [])
    rows = list(res.get("rows") or [])
    if not fields:
        raise ValueError(f"数据集 '{dataset_code}' 无可用字段")
    ds_info: dict[str, Any] = {"code": dataset_code, "name": dataset_code, "query_text": "", "datasource_id": None}
    stored_meta: dict[str, Any] = {}
    with get_meta_conn() as conn:
        row = conn.execute("SELECT name, code, query_text, datasource_id, field_meta_json FROM datasets WHERE code = ?", (dataset_code,)).fetchone()
        if row:
            ds_info = dict(row)
            stored_meta = json.loads(row["field_meta_json"] or "{}")
    meta = infer_field_meta(fields, rows, existing_meta=stored_meta)
    return ds_info, meta, res


def _f_label(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("label") or f


def _f_unit(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("unit") or ""


def _f_agg(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("agg") or "sum"


def _f_fmt(meta: dict[str, dict[str, Any]], f: str) -> str:
    fmt = (meta.get(f) or {}).get("format") or "number2"
    return "number2" if fmt in ("currency", "number2") else fmt


def _build_single_report_sheet(
    dataset_code: str,
    ds_info: dict[str, Any],
    meta: dict[str, dict[str, Any]],
    res: dict[str, Any],
    title: str = "",
    style: str = "summary",
) -> dict[str, Any]:
    fields = res["fields"]
    rows = res["rows"]
    cls = _classify_fields(fields, rows, meta)
    style = (style or "summary").lower()
    ds_title = title or ds_info.get("name") or dataset_code

    if style == "fill":
        ordered = fields[:10]
        from backend.services.realtime_service import extract_tables_from_sql

        tbls = extract_tables_from_sql(str(ds_info.get("query_text") or ""))
        wb_table = tbls[0] if tbls else ""
        pk_col = next((f for f in fields if f.lower() == "id" or f.lower().endswith("_no") or f.lower().endswith("_code")), fields[0])
    else:
        ordered = (cls["dims"][:3] + cls["dates"][:2] + cls["metrics"][:5])[:10]
        if not ordered:
            ordered = fields[:8]
        wb_table = ""
        pk_col = ""

    ncols = len(ordered)
    cells: dict[str, Any] = {
        "0,0": {
            "value": ds_title,
            "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1E3A8A", "color": "#FFFFFF"},
        }
    }
    col_widths: dict[str, int] = {}
    sub_aggs: dict[str, str] = {}
    first_metric_idx: int | None = None

    # 交叉透视模式：首维度纵向分组，次维度/时间横向扩展，首指标作为值单元格
    if style == "crosstab" and len(cls["dims"]) >= 1 and (len(cls["dims"]) + len(cls["dates"]) >= 2) and cls["metrics"]:
        row_f = cls["dims"][0]
        col_f = (cls["dates"][0] if cls["dates"] else cls["dims"][1])
        val_f = cls["metrics"][0]
        cells["1,0"] = {"value": f"{_f_label(meta, row_f)} \\ {_f_label(meta, col_f)}", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}}
        cells["1,1"] = {"value": f"#{{{dataset_code}.across({col_f})}}", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}}
        cells["2,0"] = {"value": f"#{{{dataset_code}.group({row_f})}}", "style": {"bold": True, "border": True, "align": "center"}}
        cells["2,1"] = {"value": f"#{{{dataset_code}.{val_f}}}", "style": {"border": True, "align": "right", "format": _f_fmt(meta, val_f)}}
        cells["3,0"] = {"value": "合计", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}}
        cells["3,1"] = {"value": "=SUM(B3:B3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": _f_fmt(meta, val_f), "border": True}}
        return {
            "name": f"{ds_info.get('name', dataset_code)}·交叉表"[:30],
            "rows": 12,
            "cols": 8,
            "freeze": {"row": 2, "col": 1},
            "colWidths": {"0": 150, "1": 125},
            "rowHeights": {"0": 36, "1": 28, "2": 26, "3": 28},
            "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 5}],
            "groupSubtotal": {"enabled": False, "label": "小计", "labelCol": 0, "bg": "#F1F5F9", "aggregations": {}},
            "conditionalFormats": [],
            "charts": [],
            "cells": cells,
        }

    for c, f in enumerate(ordered):
        is_metric = f in cls["metrics"]
        lbl = _f_label(meta, f)
        unit = _f_unit(meta, f)
        head_txt = f"{lbl}({unit})" if unit and is_metric else lbl
        col_widths[str(c)] = 120 if is_metric else 128
        cells[f"1,{c}"] = {
            "value": head_txt,
            "style": {"bold": True, "bg": "#E2E8F0", "align": "right" if is_metric else "center", "border": True},
        }
        if style != "fill" and c == 0 and f in cls["dims"]:
            expr = f"#{{{dataset_code}.group({f})}}"
        else:
            expr = f"#{{{dataset_code}.{f}}}"
        st: dict[str, Any] = {"align": "right" if is_metric else "center", "border": True}
        if is_metric:
            st["format"] = _f_fmt(meta, f)
            if style == "summary" and first_metric_idx is None:
                first_metric_idx = c
                st["dataBar"] = True
            sub_aggs[str(c)] = _f_agg(meta, f)
        cell_obj: dict[str, Any] = {"value": expr, "style": st}
        if style == "fill" and wb_table and f != pk_col:
            cell_obj["writeback"] = {
                "enabled": True,
                "datasourceId": ds_info.get("datasource_id"),
                "table": wb_table,
                "pkCol": pk_col,
                "pkField": pk_col,
                "targetCol": f,
                "inputType": "number" if is_metric else "text",
            }
        cells[f"2,{c}"] = cell_obj

        col_let = index_to_col_letters(c)
        if c == 0:
            cells[f"3,{c}"] = {"value": "合计", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}}
        elif is_metric:
            fn_name = "AVERAGE" if _f_agg(meta, f) == "avg" else "SUM"
            cells[f"3,{c}"] = {
                "value": f"={fn_name}({col_let}3:{col_let}3)",
                "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": _f_fmt(meta, f), "border": True},
            }
        else:
            cells[f"3,{c}"] = {"value": "", "style": {"bg": "#DBEAFE", "border": True}}

    if style == "slip":
        # 套打单据在右上角附二维码追溯字段
        cells[f"0,{max(0, ncols - 1)}"] = {"value": f"#{{qrcode({dataset_code}.{ordered[0]})}}", "style": {"align": "center"}}

    embedded_charts = []
    if style in ("summary",) and (cls["dims"] or cls["dates"]) and cls["metrics"]:
        m0 = cls["metrics"][0]
        embedded_charts.append({
            "id": "rc_auto_1",
            "type": "bar",
            "title": f"{_f_label(meta, m0)} 分布图",
            "height": 220,
            "datasetCode": dataset_code,
            "xField": (cls["dims"] or cls["dates"])[0],
            "yField": m0,
        })

    sheet_title = {"summary": "智能汇总表", "fill": "在线填报表", "slip": "套打单据"}.get(style, "数据表")
    return {
        "name": (f"{ds_info.get('name', dataset_code)}·{sheet_title}")[:30],
        "rows": 14,
        "cols": max(ncols, 6),
        "freeze": {"row": 2, "col": 1},
        "colWidths": col_widths,
        "rowHeights": {"0": 36, "1": 28, "2": 26, "3": 28},
        "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": max(0, ncols - 2 if style == "slip" else ncols - 1)}],
        "groupSubtotal": {
            "enabled": bool(style == "summary" and cls["dims"] and sub_aggs),
            "label": "小计",
            "labelCol": 1 if ncols > 1 else 0,
            "bg": "#F1F5F9",
            "aggregations": sub_aggs,
        },
        "conditionalFormats": [],
        "charts": embedded_charts,
        "cells": cells,
    }


def generate_smart_report_config(
    dataset_code: str,
    title: str = "",
    style: str = "summary",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据数据集语义特征与场景版式（汇总/交叉/填报/套打），离线生成多工作表报表配置。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    sheets: list[dict[str, Any]] = []
    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = _load_dataset_with_meta(code, limit=50)
        sh_title = title if (idx == 0 and title) else ds_info.get("name", code)
        sheets.append(_build_single_report_sheet(code, ds_info, meta, res, title=sh_title, style=style))

    return {
        "datasetCodes": codes[:4],
        "params": [],
        "printConfig": {
            "paper": "A4",
            "orientation": "landscape",
            "marginMm": 10,
            "showPageBreak": True,
            "fixedRowsPerPage": 12 if style == "slip" else 0,
            "headerText": title or codes[0],
            "footerText": "第 &P 页 / 共 &N 页 · Report",
            "watermarkText": "",
            "bgImageUrl": "",
            "bgOpacity": 0.18,
        },
        "sheets": sheets,
    }


def _build_dashboard_page_widgets(
    dataset_code: str,
    ds_info: dict[str, Any],
    meta: dict[str, dict[str, Any]],
    res: dict[str, Any],
    title: str = "",
    style: str = "overview",
    id_prefix: str = "auto",
) -> list[dict[str, Any]]:
    fields = res["fields"]
    rows = res["rows"]
    cls = _classify_fields(fields, rows, meta)
    dim_f = (cls["dims"] or cls["dates"] or fields)[0]
    time_f = (cls["dates"] or cls["dims"] or fields)[0]
    geo_f = (cls["geos"] or cls["dims"] or fields)[0]
    metrics = cls["metrics"] or [fields[-1]]
    m1 = metrics[0]
    m2 = metrics[1] if len(metrics) > 1 else m1
    m3 = metrics[2] if len(metrics) > 2 else m1

    accents = ["#2563EB", "#0D9488", "#D97706", "#7C3AED"]
    ds_title = title or ds_info.get("name") or dataset_code
    widgets: list[dict[str, Any]] = [
        {
            "id": f"{id_prefix}_title", "type": "title", "title": ds_title,
            "x": 16, "y": 10, "w": 1052, "h": 42, "zIndex": 1, "visible": True, "locked": False,
            "style": {"fontSize": 18, "align": "left", "frame": "tech"},
            "dataConfig": {"text": f"{ds_title} · 智能监控大屏"},
        },
        {
            "id": f"{id_prefix}_clock", "type": "clock", "title": "时钟",
            "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2, "visible": True, "locked": False,
            "style": {"frame": "tech"}, "dataConfig": {},
        },
    ]

    l_m1, u_m1 = _f_label(meta, m1), _f_unit(meta, m1)
    l_m2, u_m2 = _f_label(meta, m2), _f_unit(meta, m2)
    kpi_defs = [
        (f"{l_m1}总计", m1, "sum", u_m1),
        (f"{l_m1}均值", m1, "avg", u_m1),
        (f"{l_m2}峰值", m2, "max", u_m2),
        ("记录总数", m3, "count", "条"),
    ]
    for i, (kt, kf, agg, unit) in enumerate(kpi_defs):
        widgets.append({
            "id": f"{id_prefix}_kpi_{i+1}", "type": "kpi", "title": kt,
            "x": 16 + i * 316, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
            "style": {"accent": accents[i], "agg": agg, "unit": unit, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "valueField": kf},
        })

    l_dim = _f_label(meta, dim_f)
    style = (style or "overview").lower()
    if style == "monitor":
        widgets.extend([
            {
                "id": f"{id_prefix}_gauge", "type": "gauge", "title": f"{l_m1} 实时水位",
                "x": 16, "y": 162, "w": 320, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"agg": _f_agg(meta, m1), "unit": u_m1, "max": 100, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "valueField": m1},
            },
            {
                "id": f"{id_prefix}_line", "type": "line", "title": f"{l_m1} 实时走势",
                "x": 348, "y": 162, "w": 600, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"area": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": time_f, "yField": m1, "yField2": m2 if m2 != m1 else ""},
            },
            {
                "id": f"{id_prefix}_status", "type": "status", "title": "运行状态分布",
                "x": 960, "y": 162, "w": 304, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "valueField": m1},
            },
        ])
    elif style == "geo":
        widgets.extend([
            {
                "id": f"{id_prefix}_map", "type": "map", "title": f"{_f_label(meta, geo_f)} · {l_m1} 分布",
                "x": 16, "y": 162, "w": 616, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"flyLines": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": geo_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_bar", "type": "bar", "title": f"{_f_label(meta, geo_f)} × {l_m1}",
                "x": 648, "y": 162, "w": 360, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": geo_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_pie", "type": "pie", "title": f"{l_dim} 占比",
                "x": 1020, "y": 162, "w": 244, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"donut": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
        ])
    else:
        widgets.extend([
            {
                "id": f"{id_prefix}_line", "type": "line", "title": f"{l_m1} 趋势分布",
                "x": 16, "y": 162, "w": 616, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"area": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": time_f, "yField": m1, "yField2": m2 if m2 != m1 else ""},
            },
            {
                "id": f"{id_prefix}_bar", "type": "bar", "title": f"{l_dim} × {l_m1} 对比",
                "x": 648, "y": 162, "w": 360, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_pie", "type": "pie", "title": f"{l_dim} 占比结构",
                "x": 1020, "y": 162, "w": 244, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"donut": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
        ])

    widgets.extend([
        {
            "id": f"{id_prefix}_prog", "type": "progress", "title": f"{l_m1} 排行进度",
            "x": 16, "y": 444, "w": 410, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
        },
        {
            "id": f"{id_prefix}_table", "type": "table", "title": f"{ds_title} 实时明细表",
            "x": 438, "y": 444, "w": 826, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"maxRows": 10, "autoScroll": True, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "columns": fields[:7]},
        },
    ])
    return widgets


def generate_smart_dashboard_config(
    dataset_code: str,
    title: str = "",
    style: str = "overview",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据数据集语义特征与场景模式，离线生成高密度 1280x740 单页或多数据集分页 BI 监控大屏配置。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    pages: list[dict[str, Any]] = []
    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = _load_dataset_with_meta(code, limit=60)
        pg_title = title if (idx == 0 and title) else ds_info.get("name", code)
        wlist = _build_dashboard_page_widgets(
            code,
            ds_info,
            meta,
            res,
            title=pg_title,
            style=style,
            id_prefix=f"auto_p{idx}",
        )
        pages.append({"name": (ds_info.get("name") or code)[:16], "widgets": wlist})

    return {
        "canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 0, "carouselSec": 0},
        "pages": pages,
        "widgets": pages[0]["widgets"] if pages else [],
    }


def generate_smart_document_config(
    dataset_code: str,
    title: str = "",
    style: str = "report",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据模型字段语义自动拼装分析报告（report）或批量邮件合并通知函（letter）。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    primary_info, primary_meta, primary_res = _load_dataset_with_meta(codes[0], limit=60)
    doc_title = title or f"{primary_info.get('name', codes[0])} 分析报告"
    style = (style or "report").lower()

    if style == "letter":
        cls = _classify_fields(primary_res["fields"], primary_res["rows"], primary_meta)
        dim_f = (cls["dims"] or cls["dates"] or primary_res["fields"])[0]
        m0 = (cls["metrics"] or [primary_res["fields"][-1]])[0]
        dim_lbl = _f_label(primary_meta, dim_f)
        m_lbl = _f_label(primary_meta, m0)
        blocks = [
            {"id": "b_title", "type": "heading", "level": 1, "align": "center", "text": title or f"{primary_info.get('name', codes[0])} 通知函"},
            {"id": "b_p1", "type": "paragraph", "text": f"致 #{{{codes[0]}.{dim_f}}}（{dim_lbl}）："},
            {"id": "b_p2", "type": "paragraph", "text": f"截至 #{{_today}}，您所在维度统计的「{m_lbl}」为 #{{{codes[0]}.{m0}}}（大写：=RMBUPPER(#{{{codes[0]}.{m0}}})）。请核对以下关键明细："},
            {"id": "b_tbl", "type": "table", "datasetCode": codes[0], "maxRows": 8, "columns": [{"field": f, "label": _f_label(primary_meta, f)} for f in primary_res["fields"][:6]]},
            {"id": "b_sign", "type": "paragraph", "align": "right", "text": "Report 数据中心自动签发 · #{_today}"},
        ]
        return {
            "mode": "blocks",
            "page": {"paper": "A4", "headerText": doc_title, "footerText": "第 &P 页 / 共 &N 页 · #{_today}", "showPageNumbers": True, "oddEvenHeaders": False},
            "mergeConfig": {"enabled": True, "datasetCode": codes[0], "fileNameField": dim_f},
            "blocks": blocks,
        }

    blocks: list[dict[str, Any]] = [
        {"id": "doc_h0", "type": "heading", "level": 1, "align": "center", "text": doc_title},
        {"id": "doc_meta", "type": "paragraph", "align": "center", "text": f"生成日期：#{{_today}} · 绑定数据集：{', '.join(codes[:4])}"},
    ]

    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = (primary_info, primary_meta, primary_res) if idx == 0 else _load_dataset_with_meta(code, limit=60)
        fields = res["fields"]
        rows = res["rows"]
        cls = _classify_fields(fields, rows, meta)
        dim_f = (cls["dims"] or cls["dates"] or fields)[0]
        time_f = (cls["dates"] or cls["dims"] or fields)[0]
        metrics = cls["metrics"] or [fields[-1]]
        m1 = metrics[0]
        m2 = metrics[1] if len(metrics) > 1 else m1
        ds_name = ds_info.get("name") or code
        l_m1 = _f_label(meta, m1)
        u_m1 = _f_unit(meta, m1)
        l_m2 = _f_label(meta, m2)

        blocks.append({"id": f"doc_sec_{idx}", "type": "heading", "level": 2, "text": f"{idx + 1}. {ds_name} 核心指标与明细分析"})
        blocks.append({
            "id": f"doc_sum_{idx}",
            "type": "callout",
            "datasetCode": code,
            "text": (
                f"「{ds_name}」共纳入 #{{{code}.count({dim_f})}} 条有效样本。"
                f"{l_m1}累计 #{{{code}.sum({m1})}}{u_m1}，均值 #{{{code}.avg({m1})}}{u_m1}，"
                f"峰值达 #{{{code}.max({m1})}}{u_m1}；{l_m2}累计 #{{{code}.sum({m2})}}。"
            ),
        })
        blocks.append({
            "id": f"doc_kpi_{idx}",
            "type": "kpi",
            "datasetCode": code,
            "items": [
                {"label": f"{l_m1}合计", "expr": f"#{{{code}.sum({m1})}}", "unit": u_m1},
                {"label": f"{l_m1}均值", "expr": f"#{{{code}.avg({m1})}}", "unit": u_m1},
                {"label": f"{l_m2}合计", "expr": f"#{{{code}.sum({m2})}}", "unit": _f_unit(meta, m2)},
                {"label": "样本行数", "expr": f"#{{{code}.count({dim_f})}}", "unit": "条"},
            ],
        })
        blocks.append({
            "id": f"doc_ch_{idx}",
            "type": "chart",
            "chartType": "line" if cls["dates"] else "bar",
            "title": f"{ds_name} · {l_m1} 趋势分布",
            "datasetCode": code,
            "xField": time_f if cls["dates"] else dim_f,
            "yField": m1,
            "height": 260,
        })
        blocks.append({
            "id": f"doc_tbl_{idx}",
            "type": "table",
            "datasetCode": code,
            "maxRows": 20,
            "columns": [{"field": f, "label": _f_label(meta, f)} for f in fields[:7]],
        })

    return {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "headerText": doc_title,
            "footerText": "第 &P 页 / 共 &N 页 · #{_today}",
            "showPageNumbers": True,
            "oddEvenHeaders": False,
        },
        "blocks": blocks,
    }


def generate_smart_suite(
    dataset_codes: list[str],
    title: str = "",
    scenario: str = "business",
) -> dict[str, Any]:
    """以数据集模型为中心，一次协同构建口径与标题统一的 表单 + 大屏 + 文档 配置。"""
    codes = [str(c).strip() for c in dataset_codes if str(c).strip()]
    if not codes:
        raise ValueError("请至少选择一个数据集")
    primary = codes[0]
    scen = (scenario or "business").lower()
    rpt_style = "fill" if scen == "fill" else ("crosstab" if scen == "crosstab" else "summary")
    bi_style = "monitor" if scen == "monitor" else ("geo" if scen == "geo" else "overview")

    ds_info, _, _ = _load_dataset_with_meta(primary, limit=10)
    base_title = title or ds_info.get("name") or primary

    report_cfg = generate_smart_report_config(primary, title=f"{base_title} · 明细报表", style=rpt_style, dataset_codes=codes)
    dashboard_cfg = generate_smart_dashboard_config(primary, title=f"{base_title} · 监控大屏", style=bi_style, dataset_codes=codes)
    document_cfg = generate_smart_document_config(primary, title=f"{base_title} · 分析报告", style="report", dataset_codes=codes)
    return {
        "base_title": base_title,
        "dataset_codes": codes[:4],
        "report_config": report_cfg,
        "dashboard_config": dashboard_cfg,
        "document_config": document_cfg,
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


def ai_generate_template_plan(prompt: str, target_type: str = "auto") -> dict[str, Any]:
    """AI 一句话规划生成目标（支持可选 REPORT_AI_URL LLM 规划，未配置时基于数据集语义自动打分离线规划）。"""
    text = (prompt or "").strip()
    if not text:
        raise ValueError("请输入生成描述")
    with get_meta_conn() as conn:
        ds_rows = [dict(r) for r in conn.execute("SELECT code, name, fields_json, field_meta_json FROM datasets ORDER BY id").fetchall()]
    if not ds_rows:
        raise ValueError("当前系统暂无可用数据集，请先创建数据集")

    # 1. 推断目标类型
    tt = (target_type or "auto").strip().lower()
    if tt == "auto":
        if any(k in text for k in ("三端", "套件", "全套", "联动")):
            tt = "suite"
        elif any(k in text for k in ("文档", "报告", "总结", "Word", "通知函", "信函")):
            tt = "document"
        elif any(k in text for k in ("大屏", "驾驶舱", "看板", "监控", "态势", "地图")):
            tt = "dashboard"
        else:
            tt = "report"

    # 2. 推断版式
    style = ""
    if tt == "report":
        if any(k in text for k in ("填报", "录入", "编辑")):
            style = "fill"
        elif any(k in text for k in ("交叉", "透视", "二维")):
            style = "crosstab"
        elif any(k in text for k in ("套打", "单据", "发货", "快递")):
            style = "slip"
        else:
            style = "summary"
    elif tt == "dashboard":
        if any(k in text for k in ("设备", "监控", "温度", "告警", "态势")):
            style = "monitor"
        elif any(k in text for k in ("地图", "地理", "区域分布", "全国")):
            style = "geo"
        else:
            style = "overview"
    elif tt == "document":
        style = "letter" if any(k in text for k in ("通知", "信函", "合并", "回执")) else "report"
    else:
        style = "monitor" if any(k in text for k in ("设备", "监控")) else ("fill" if "填报" in text else "business")

    # 3. 结合数据集名、编码及语义中文名打分挑选最匹配的数据集
    scored: list[tuple[int, str]] = []
    low_txt = text.lower()
    for ds in ds_rows:
        score = 0
        code = ds["code"]
        name = ds["name"] or ""
        if code.lower() in low_txt:
            score += 20
        for kw in re.findall(r"[\u4e00-\u9fa5]{2,}|[a-z0-9_]{3,}", name.lower()):
            if kw in low_txt:
                score += 8
        fm = json.loads(ds.get("field_meta_json") or "{}")
        for f, m in (fm.items() if isinstance(fm, dict) else []):
            lbl = str((m or {}).get("label") or "").lower()
            if lbl and len(lbl) >= 2 and lbl in low_txt:
                score += 5
            if f.lower() in low_txt:
                score += 4
        # 领域词加权
        if ("设备" in text or "温度" in text or "负载" in text) and "equip" in code:
            score += 15
        if ("预算" in text or "填报" in text) and "budget" in code:
            score += 15
        if ("漏斗" in text or "转化" in text) and "funnel" in code:
            score += 15
        if ("区域" in text or "地图" in text or "大区" in text) and ("region" in code or "geo" in code):
            score += 15
        if ("kpi" in low_txt or "月度" in text or "营收" in text or "趋势" in text) and "kpi" in code:
            score += 15
        if ("销售" in text or "订单" in text) and "sales" in code:
            score += 12
        scored.append((score, code))
    scored.sort(key=lambda x: x[0], reverse=True)
    picked = [c for s, c in scored if s > 0][:2] or [ds_rows[0]["code"]]
    title = text[:28].rstrip("。！？.,")
    return {
        "target_type": tt,
        "dataset_codes": picked,
        "style": style,
        "title": title,
        "mode": "offline",
    }
