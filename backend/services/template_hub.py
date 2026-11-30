"""行业模板中心：内置 6 套高完成度行业预设模板（表单/大屏/文档），支持浏览与一键安装落库。"""

from __future__ import annotations

import json
import secrets
from typing import Any

from backend.db import get_meta_conn, now_iso
from backend.services.smart_generator import (
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
)

TEMPLATE_GALLERY: list[dict[str, Any]] = [
    {
        "key": "bi_exec_combo",
        "name": "经营双轴监控驾驶舱",
        "target_type": "dashboard",
        "category": "经营分析",
        "default_dataset": "kpi_monthly",
        "description": "含柱折双Y轴组合图、KPI翻牌器、指标轮播卡与大区下钻地图",
    },
    {
        "key": "bi_ops_monitor",
        "name": "生产设备实时态势大屏",
        "target_type": "dashboard",
        "category": "工业运维",
        "default_dataset": "equip_metrics",
        "description": "含实时水位仪表、运行状态指示灯与滚屏巡检明细",
    },
    {
        "key": "rpt_finance_summary",
        "name": "部门预算与执行汇总表",
        "target_type": "report",
        "category": "财务核算",
        "default_dataset": "budget_fill",
        "description": "支持在线填报校验、分组小计与自动合计",
    },
    {
        "key": "rpt_dispatch_slip",
        "name": "仓库发货套打单据",
        "target_type": "report",
        "category": "进销存",
        "default_dataset": "sales",
        "description": "固定 12 行补空套打、自带二维码追溯与打印页眉页脚",
    },
    {
        "key": "rpt_asset_cards",
        "name": "双栏资产标签卡片",
        "target_type": "report",
        "category": "标签卡片",
        "default_dataset": "equip_metrics",
        "description": "采用横向 2 列分栏循环块排版，一页自动铺排多张设备资产卡",
    },
    {
        "key": "doc_quarter_exec",
        "name": "季度经营分析自动文档",
        "target_type": "document",
        "category": "分析报告",
        "default_dataset": "kpi_monthly",
        "description": "自动汇总指标摘要、KPI卡片、趋势图表与中文明细表，支持导出 Word/PDF",
    },
]


def list_template_gallery() -> list[dict[str, Any]]:
    return [dict(item) for item in TEMPLATE_GALLERY]


def install_gallery_template(key: str, title: str = "", dataset_code: str = "") -> dict[str, Any]:
    """根据模板中心预设键生成并落库一个全新模板，返回序列化结果。"""
    spec = next((x for x in TEMPLATE_GALLERY if x["key"] == key), None)
    if not spec:
        raise ValueError(f"未找到模板预设: {key}")
    ds_code = (dataset_code or spec["default_dataset"]).strip()
    name = (title or spec["name"]).strip()
    ttype = spec["target_type"]
    ts = now_iso()
    sfx = secrets.token_hex(2)

    if key == "bi_exec_combo":
        cfg = generate_smart_dashboard_config(ds_code, title=name, style="overview")
        # 将主柱图升级为柱折双轴组合图，并在右侧加入轮播指标卡
        widgets = cfg["pages"][0]["widgets"]
        for w in widgets:
            if w.get("type") == "bar":
                w["type"] = "combo"
                w["title"] = "营收与达成率双轴对比"
                w["dataConfig"]["yField2"] = "achieve_rate"
            elif w.get("type") == "pie":
                w["type"] = "carousel_card"
                w["title"] = "月度关键指标轮播"
        cfg["widgets"] = widgets
    elif key == "bi_ops_monitor":
        cfg = generate_smart_dashboard_config(ds_code, title=name, style="monitor")
    elif key == "rpt_finance_summary":
        cfg = generate_smart_report_config(ds_code, title=name, style="fill")
    elif key == "rpt_dispatch_slip":
        cfg = generate_smart_report_config(ds_code, title=name, style="slip")
    elif key == "rpt_asset_cards":
        cfg = {
            "datasetCodes": [ds_code],
            "params": [],
            "printConfig": {"paper": "A4", "orientation": "portrait", "marginMm": 10, "showPageBreak": True, "fixedRowsPerPage": 0},
            "sheets": [{
                "name": "双栏资产卡",
                "rows": 12,
                "cols": 8,
                "colWidths": {"0": 95, "1": 140, "2": 80, "3": 16, "4": 95, "5": 140, "6": 80},
                "rowHeights": {"0": 28, "1": 24, "2": 24, "3": 14},
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 2}],
                "loopBlocks": [{"startRow": 0, "endRow": 3, "startCol": 0, "endCol": 2, "columns": 2, "datasetCode": ds_code}],
                "cells": {
                    "0,0": {"value": f"#{{{ds_code}.station}} · #{{{ds_code}.device_code}}", "style": {"bold": True, "bg": "#1E3A8A", "color": "#FFFFFF", "align": "center", "border": True}},
                    "1,0": {"value": "设备类型", "style": {"bold": True, "bg": "#F1F5F9", "border": True}},
                    "1,1": {"value": f"#{{{ds_code}.device_type}}", "style": {"border": True}},
                    "1,2": {"value": f"#{{qrcode({ds_code}.device_code)}}", "style": {"align": "center", "border": True}},
                    "2,0": {"value": "负载/温度", "style": {"bold": True, "bg": "#F1F5F9", "border": True}},
                    "2,1": {"value": f"#{{{ds_code}.load_kw}} kW / #{{{ds_code}.temp_c}}℃", "style": {"border": True}},
                    "2,2": {"value": f"#{{{ds_code}.health_status}}", "style": {"align": "center", "bold": True, "border": True}},
                },
            }],
        }
    else:
        cfg = generate_smart_document_config(ds_code, title=name, style="report")

    with get_meta_conn() as conn:
        if ttype == "report":
            code = f"rpt_tpl_{key}_{sfx}"
            cur = conn.execute(
                "INSERT INTO reports (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'summary', ?, ?, ?, ?)",
                (name, code, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
        elif ttype == "dashboard":
            code = f"bi_tpl_{key}_{sfx}"
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'screen', ?, ?, ?, ?)",
                (name, code, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
        else:
            code = f"doc_tpl_{key}_{sfx}"
            cur = conn.execute(
                "INSERT INTO documents (name, code, category, description, config_json, created_at, updated_at) VALUES (?, ?, 'report_doc', ?, ?, ?, ?)",
                (name, code, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
    return {"ok": True, "target_type": ttype, "id": tid, "name": name, "code": code, "config": cfg}
