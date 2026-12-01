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
    # ---- 4 大能源行业专业示范模板（12 套，支持一键克隆并替换数据源直接投产） ----
    {
        "key": "rpt_energy_power_grid",
        "name": "电力系统运行监控与线损统计表",
        "target_type": "report",
        "category": "电力系统",
        "default_dataset": "energy_power_rt",
        "source_code": "rpt_energy_power_grid",
        "description": "220kV/110kV变电站有功负荷、负载率红底预警、功率因数与综合线损自动汇总",
    },
    {
        "key": "bi_energy_power_grid",
        "name": "电力系统在线监控与调度大屏",
        "target_type": "dashboard",
        "category": "电力系统",
        "default_dataset": "energy_power_rt",
        "source_code": "bi_energy_power_grid",
        "description": "全网有功KPI、供电/线损双轴、电压合格仪表、变电站状态矩阵与越限滚屏表",
    },
    {
        "key": "doc_energy_power_grid",
        "name": "电力系统运行监控与统计分析月报",
        "target_type": "document",
        "category": "电力系统",
        "default_dataset": "energy_power_rt",
        "source_code": "doc_energy_power_grid",
        "description": "含电网KPI摘要、供电趋势与负荷柱图、变电站明细表与调度评述（Word/PDF）",
    },
    {
        "key": "rpt_energy_microgrid",
        "name": "新能源微电网源网荷储运行统计表",
        "target_type": "report",
        "category": "新能源微电网",
        "default_dataset": "energy_mg_rt",
        "source_code": "rpt_energy_microgrid",
        "description": "光伏/风电/储能充放、SOC 与自发自用率在线统计，支持按运行模式筛选",
    },
    {
        "key": "bi_energy_microgrid",
        "name": "新能源微电网在线监控与能量管理大屏",
        "target_type": "dashboard",
        "category": "新能源微电网",
        "default_dataset": "energy_mg_rt",
        "source_code": "bi_energy_microgrid",
        "description": "风光实时出力、24小时源网荷储曲线、储能SOC水球、自发自用排行与状态矩阵",
    },
    {
        "key": "doc_energy_microgrid",
        "name": "新能源微电网运行监测与经济性报告",
        "target_type": "document",
        "category": "新能源微电网",
        "default_dataset": "energy_mg_rt",
        "source_code": "doc_energy_microgrid",
        "description": "含风光储KPI卡片、24小时典型日曲线、微网监测台账与峰谷套利优化建议",
    },
    {
        "key": "rpt_energy_city_internet",
        "name": "城市能源互联网多能流统计分析表",
        "target_type": "report",
        "category": "城市能源互联网",
        "default_dataset": "energy_city_district",
        "source_code": "rpt_energy_city_internet",
        "description": "城区电/热/冷/气多能流、虚拟电厂VPP可调容量、充电负荷与碳排汇总",
    },
    {
        "key": "bi_energy_city_internet",
        "name": "城市能源互联网态势感知分析大屏",
        "target_type": "dashboard",
        "category": "城市能源互联网",
        "default_dataset": "energy_city_district",
        "source_code": "bi_energy_city_internet",
        "description": "多能供给结构环图、用电与VPP双轴对比、综合能效排行与城区多能流监控表",
    },
    {
        "key": "doc_energy_city_internet",
        "name": "城市能源互联网多能协同分析报告",
        "target_type": "document",
        "category": "城市能源互联网",
        "default_dataset": "energy_city_district",
        "source_code": "doc_energy_city_internet",
        "description": "含多能协同KPI摘要、城区用电与供给结构图表、多能明细与治理建议",
    },
    {
        "key": "rpt_energy_zero_carbon",
        "name": "多能互补零碳园区碳排核算统计表",
        "target_type": "report",
        "category": "零碳园区",
        "default_dataset": "energy_zcp_buildings",
        "source_code": "rpt_energy_zero_carbon",
        "description": "园区屋顶光伏、地源热泵、绿电占比与总碳排/碳抵消/净碳排公式核算",
    },
    {
        "key": "bi_energy_zero_carbon",
        "name": "多能互补零碳园区能碳监控大屏",
        "target_type": "dashboard",
        "category": "零碳园区",
        "default_dataset": "energy_zcp_buildings",
        "source_code": "bi_energy_zero_carbon",
        "description": "绿电消费水球、零碳达成仪表、绿电/净碳双轴趋势、楼宇减碳排行与碳账单",
    },
    {
        "key": "doc_energy_zero_carbon",
        "name": "多能互补零碳园区能碳评估报告",
        "target_type": "document",
        "category": "零碳园区",
        "default_dataset": "energy_zcp_buildings",
        "source_code": "doc_energy_zero_carbon",
        "description": "含零碳KPI摘要、绿电走势与楼宇对比图、碳账单明细与碳核查签审",
    },
    {
        "key": "rpt_energy_antarctic",
        "name": "南极考察站微电网运行监控统计表",
        "target_type": "report",
        "category": "极地微电网",
        "default_dataset": "energy_antarctic_rt",
        "source_code": "rpt_energy_antarctic",
        "description": "秦岭/中山/长城/泰山/昆仑站风/光/氢储/柴发出力、环境温度、SOC与清洁替代率统计",
    },
    {
        "key": "bi_energy_antarctic",
        "name": "南极考察站微电网在线监控大屏",
        "target_type": "dashboard",
        "category": "极地微电网",
        "default_dataset": "energy_antarctic_rt",
        "source_code": "bi_energy_antarctic",
        "description": "极地风光氢储总出力、清洁替代率水球、电池保温SOC仪表、极昼极夜双轴曲线与站态矩阵",
    },
    {
        "key": "doc_energy_antarctic",
        "name": "南极考察站微电网极地保电分析报告",
        "target_type": "document",
        "category": "极地微电网",
        "default_dataset": "energy_antarctic_rt",
        "source_code": "doc_energy_antarctic",
        "description": "含极地微网KPI摘要、极昼极夜清洁替代曲线、各站出力对比、遥测清单与保电评估",
    },
    {
        "key": "rpt_energy_qinling_rt",
        "name": "南极秦岭站微电网设备级监控统计表",
        "target_type": "report",
        "category": "南极秦岭站",
        "default_dataset": "energy_qinling_devices",
        "source_code": "rpt_energy_qinling_rt",
        "description": "单站10套核心发电/储能/柴发/负荷单元实时遥测 + 近14天发电余热日统计双Sheet表",
    },
    {
        "key": "bi_energy_qinling_main",
        "name": "南极秦岭站微电网单站监控指挥舱",
        "target_type": "dashboard",
        "category": "南极秦岭站",
        "default_dataset": "energy_qinling_devices",
        "source_code": "bi_energy_qinling_main",
        "description": "极光冰青单站双页科幻指挥舱：秦岭站10套设备监视、14天发电曲线、SOC与余热回收",
    },
    {
        "key": "doc_energy_qinling_ops",
        "name": "南极秦岭站微电网运行监控分析报告",
        "target_type": "document",
        "category": "南极秦岭站",
        "default_dataset": "energy_qinling_devices",
        "source_code": "doc_energy_qinling_ops",
        "description": "秦岭站单站正式报告：KPI、双矢量图、10套设备清单与14天日统计双表及保电建议",
    },
]


def list_template_gallery() -> list[dict[str, Any]]:
    return [dict(item) for item in TEMPLATE_GALLERY]


def install_gallery_template(
    key: str, title: str = "", dataset_code: str = "", scene_code: str = "general"
) -> dict[str, Any]:
    """根据模板中心预设键生成并落库一个全新模板，返回序列化结果。"""
    spec = next((x for x in TEMPLATE_GALLERY if x["key"] == key), None)
    if not spec:
        raise ValueError(f"未找到模板预设: {key}")
    ds_code = (dataset_code or spec["default_dataset"]).strip()
    name = (title or spec["name"]).strip()
    sc = (scene_code or "general").strip() or "general"
    ttype = spec["target_type"]
    ts = now_iso()
    sfx = secrets.token_hex(2)

    if spec.get("source_code"):
        tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
        with get_meta_conn() as conn_src:
            src_row = conn_src.execute(
                f"SELECT config_json FROM {tbl_map[ttype]} WHERE code = ?",
                (spec["source_code"],),
            ).fetchone()
        if src_row and src_row["config_json"]:
            cfg = json.loads(src_row["config_json"])
        elif ttype == "report":
            cfg = generate_smart_report_config(ds_code, title=name, style="summary")
        elif ttype == "dashboard":
            cfg = generate_smart_dashboard_config(ds_code, title=name, style="overview")
        else:
            cfg = generate_smart_document_config(ds_code, title=name, style="report")
    elif key == "bi_exec_combo":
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
                "INSERT INTO reports (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'summary', ?, ?, ?, ?, ?)",
                (name, code, sc, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
        elif ttype == "dashboard":
            code = f"bi_tpl_{key}_{sfx}"
            cur = conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'screen', ?, ?, ?, ?, ?)",
                (name, code, sc, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
        else:
            code = f"doc_tpl_{key}_{sfx}"
            cur = conn.execute(
                "INSERT INTO documents (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, 'report_doc', ?, ?, ?, ?, ?)",
                (name, code, sc, spec["description"], json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
            tid = cur.lastrowid
    return {"ok": True, "target_type": ttype, "id": tid, "name": name, "code": code, "scene_code": sc, "config": cfg}
