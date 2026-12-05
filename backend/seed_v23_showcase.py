"""v23.0 精装视觉皮肤与高频复合微件旗舰示范大屏种子模块（幂等写入）。

预置 3 套高颜值商业级示范大屏（全绑定内置离线 SQLite 真实数据集，支持多页联动切换）：
1. bi_v23_black_gold_exec     — 典雅黑金·企业经营与项目管控驾驶舱（双页 + 黑金切角导航 + 多环仪表 + 四象限卡 + 富状态表）
2. bi_v23_green_factory_wide  — 黄绿工业·智慧工厂与设备超宽管控台（1920×740 双页宽屏 + 一体顶栏 + 尖峰柱 + 设备灯牌 + 预警流 + 3D底座水球）
3. bi_v23_light_ops_board     — 极简商务白·全渠道运营与区域 PK 分析看板（浅色玻璃卡 + 双向 PK 条 + 弧形刻度盘 + 富状态圆环表）
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any


def _w(
    wid: str,
    wtype: str,
    title: str,
    x: int,
    y: int,
    w: int,
    h: int,
    dc: dict[str, Any] | None = None,
    st: dict[str, Any] | None = None,
    z: int = 3,
) -> dict[str, Any]:
    return {
        "id": wid,
        "type": wtype,
        "title": title,
        "x": x,
        "y": y,
        "w": w,
        "h": h,
        "zIndex": z,
        "visible": True,
        "locked": False,
        "style": st or {},
        "dataConfig": dc or {},
    }


def _build_black_gold_exec() -> dict[str, Any]:
    """旗舰模板 1：典雅黑金·企业经营与项目管控驾驶舱（1280×740 双页）"""
    gold_pal = ["#F5C77E", "#D99B43", "#FDE68A", "#FB923C", "#B45309", "#A8A29E"]
    p1_widgets = [
        _w("bg_title", "decoration", "企业经营管控驾驶舱", 160, 8, 960, 56, {}, {
            "decoKind": "title_bar_gold", "text": "企业经营与项目管控驾驶舱", "color": "#E8B86D", "accentColor": "#C58B32", "fontSize": 22,
        }, z=5),
        _w("bg_nav", "page_nav", "大屏分页导航", 420, 68, 440, 38, {}, {
            "navStyle": "gold_chamfer", "align": "center", "color": "#E8B86D", "showIcon": True,
        }, z=5),
        _w("bg_kpi1", "kpi", "年度累计营收", 20, 114, 296, 86, {"datasetCode": "kpi_monthly", "valueField": "revenue"}, {
            "frame": "gold", "variant": "gold_badge", "agg": "sum", "unit": "元", "trend": "+14.8%", "color": "#E8B86D", "subLabel": "ANNUAL REVENUE",
        }),
        _w("bg_kpi2", "kpi", "预算执行均值", 332, 114, 296, 86, {"datasetCode": "dept_budget", "valueField": "rate"}, {
            "frame": "gold", "variant": "gold_badge", "agg": "avg", "unit": "%", "trend": "+3.2%", "color": "#FDE68A", "subLabel": "BUDGET RATE",
        }),
        _w("bg_kpi3", "kpi", "累计签约订单", 644, 114, 296, 86, {"datasetCode": "region_summary", "valueField": "order_cnt"}, {
            "frame": "gold", "variant": "gold_badge", "agg": "sum", "unit": "单", "trend": "+9.6%", "color": "#F5C77E", "subLabel": "TOTAL ORDERS",
        }),
        _w("bg_kpi4", "kpi", "准时交付率", 956, 114, 304, 86, {"datasetCode": "kpi_monthly", "valueField": "on_time_rate"}, {
            "frame": "gold", "variant": "gold_badge", "agg": "avg", "unit": "%", "trend": "优良", "color": "#FB923C", "subLabel": "ON-TIME DELIVERY",
        }),
        _w("bg_quad", "quad_kpi", "核心品类营收四象限", 20, 214, 412, 246, {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}, {
            "frame": "gold", "centerLabel": "品类总营收", "color": "#E8B86D", "accentColor": "#D99B43", "textColor": "#FDF6E9", "palette": gold_pal,
        }),
        _w("bg_line", "line", "月度营收与目标走势", 446, 214, 468, 246, {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue", "yField2": "target"}, {
            "frame": "gold", "renderer": "echarts", "color": "#E8B86D", "textColor": "#FDF6E9", "palette": gold_pal,
        }),
        _w("bg_gauge", "gauge", "整体目标达成率", 928, 214, 332, 246, {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"}, {
            "frame": "gold", "variant": "black_gold", "agg": "avg", "max": 120, "unit": "%", "color": "#E8B86D",
        }),
        _w("bg_mgauge", "multi_gauge", "各部门预算达成三环监控", 20, 474, 520, 246, {"datasetCode": "dept_budget", "xField": "dept", "yField": "rate", "yField2": "actual"}, {
            "frame": "gold", "ringCount": 3, "max": 120, "unit": "%", "color": "#F5C77E", "accentColor": "#FB923C", "textColor": "#FDF6E9",
        }),
        _w("bg_table", "table", "大区经营与回款监控台账", 554, 474, 706, 246, {
            "datasetCode": "sales", "columns": ["order_no", "region", "product_name", "amount", "margin_pct", "status"],
        }, {
            "frame": "gold", "richCells": True, "autoScroll": True, "maxRows": 10, "color": "#E8B86D",
            "cellRenderers": {"margin_pct": "bar", "status": "status"},
        }),
    ]
    p2_widgets = [
        _w("bg2_title", "decoration", "区域预算与毛利深析", 160, 8, 960, 56, {}, {
            "decoKind": "title_bar_gold", "text": "区域经营对比与毛利深析", "color": "#E8B86D", "accentColor": "#C58B32", "fontSize": 22,
        }, z=5),
        _w("bg2_nav", "page_nav", "大屏分页导航", 420, 68, 440, 38, {}, {
            "navStyle": "gold_chamfer", "align": "center", "color": "#E8B86D", "showIcon": True,
        }, z=5),
        _w("bg2_pk", "pk_bar", "各部门预算 vs 实际执行 PK", 20, 120, 610, 290, {"datasetCode": "dept_budget", "xField": "dept", "yField": "budget", "yField2": "actual"}, {
            "frame": "gold", "leftLabel": "年度预算", "rightLabel": "实际完成", "leftColor": "#E8B86D", "rightColor": "#FB923C", "textColor": "#FDF6E9",
        }),
        _w("bg2_peak", "peak_bar", "月度营收峰值走势", 650, 120, 610, 290, {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"}, {
            "frame": "gold", "topColor": "#FFE4A3", "bottomColor": "#B8863B", "textColor": "#FDF6E9",
        }),
        _w("bg2_tbl", "table", "部门预算达成明细（环形进度）", 20, 426, 1240, 292, {
            "datasetCode": "dept_budget", "columns": ["dept", "budget", "actual", "rate"],
        }, {
            "frame": "gold", "richCells": True, "color": "#E8B86D",
            "cellRenderers": {"rate": "ring"},
        }),
    ]
    return {
        "canvas": {"width": 1280, "height": 740, "bgColor": "#0E0C0A", "bgPattern": "dots_gold", "skinKey": "black_gold", "layoutMode": "fixed"},
        "pages": [
            {"name": "经营总览", "widgets": p1_widgets},
            {"name": "预算深析", "widgets": p2_widgets},
        ],
        "widgets": p1_widgets,
    }


def _build_green_factory_wide() -> dict[str, Any]:
    """旗舰模板 2：黄绿工业·智慧工厂与设备超宽管控台（1920×740 双页带鱼屏）"""
    ind_pal = ["#2DD4BF", "#F59E0B", "#10B981", "#38BDF8", "#FBBF24", "#34D399"]
    p1_widgets = [
        _w("gf_top", "decoration", "智慧工厂与设备运行监控大屏", 16, 8, 1888, 52, {}, {
            "decoKind": "title_bar_nav", "text": "智慧工厂与设备运行监控大屏", "subText": "SMART FACTORY COMMAND", "color": "#2DD4BF", "accentColor": "#F59E0B", "fontSize": 20,
        }, z=5),
        _w("gf_nav", "page_nav", "产线切页导航", 1360, 12, 340, 40, {}, {
            "navStyle": "industrial_pill", "align": "right", "color": "#2DD4BF", "showIcon": True,
        }, z=6),
        _w("gf_sub1", "decoration", "设备健康灯牌总览", 18, 70, 420, 32, {}, {
            "decoKind": "sub_title_green", "text": "设备健康状态灯牌", "color": "#2DD4BF", "accentColor": "#F59E0B", "fontSize": 14,
        }, z=4),
        _w("gf_lamp", "device_lamp", "设备状态灯牌", 18, 108, 420, 270, {"datasetCode": "equip_metrics", "xField": "device_type"}, {
            "frame": "industrial", "color": "#2DD4BF", "textColor": "#ECFDF5", "showHeader": False,
        }),
        _w("gf_sub2", "decoration", "实时告警事件流", 18, 390, 420, 32, {}, {
            "decoKind": "sub_title_green", "text": "实时预警事件滚动流", "color": "#2DD4BF", "accentColor": "#F59E0B", "fontSize": 14,
        }, z=4),
        _w("gf_alert", "alert_feed", "预警事件滚动卡", 18, 428, 420, 294, {"datasetCode": "equip_metrics", "xField": "station", "yField": "device_code", "levelField": "health_status"}, {
            "frame": "industrial", "autoScroll": True, "maxRows": 8, "textColor": "#ECFDF5", "showHeader": False,
        }),
        # 中央核心区：3 个工业底座 KPI + 3D 底座水球 + 尖峰供电趋势柱
        _w("gf_k1", "kpi", "实时总负荷", 456, 72, 316, 86, {"datasetCode": "equip_metrics", "valueField": "load_kw"}, {
            "frame": "industrial", "variant": "industrial_tile", "agg": "sum", "unit": "kW", "color": "#2DD4BF", "trend": "平稳", "subLabel": "TOTAL LOAD",
        }),
        _w("gf_k2", "kpi", "平均设备能效", 786, 72, 316, 86, {"datasetCode": "equip_metrics", "valueField": "efficiency_pct"}, {
            "frame": "industrial", "variant": "industrial_tile", "agg": "avg", "unit": "%", "color": "#F59E0B", "trend": "+1.9%", "subLabel": "AVG EFFICIENCY",
        }),
        _w("gf_k3", "kpi", "月度供电总量", 1116, 72, 316, 86, {"datasetCode": "energy_power_monthly", "valueField": "supply_mwh"}, {
            "frame": "industrial", "variant": "industrial_tile", "agg": "sum", "unit": "MWh", "color": "#10B981", "trend": "+6.4%", "subLabel": "POWER SUPPLY",
        }),
        _w("gf_peak", "peak_bar", "月度供电量尖峰趋势", 456, 172, 666, 266, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh"}, {
            "frame": "industrial", "topColor": "#F59E0B", "bottomColor": "#2DD4BF", "textColor": "#ECFDF5",
        }),
        _w("gf_liq", "liquid", "综合能效水球 (3D底座)", 1136, 172, 296, 266, {"datasetCode": "equip_metrics", "valueField": "efficiency_pct"}, {
            "frame": "industrial", "variant": "pedestal3d", "agg": "avg", "max": 100, "unit": "%", "color": "#2DD4BF",
        }),
        _w("gf_tbl", "table", "重点设备负荷与健康监控表", 456, 452, 976, 270, {
            "datasetCode": "equip_metrics", "columns": ["station", "device_code", "device_type", "load_kw", "efficiency_pct", "temp_c", "health_status"],
        }, {
            "frame": "industrial", "richCells": True, "autoScroll": True, "color": "#2DD4BF",
            "cellRenderers": {"efficiency_pct": "bar", "health_status": "status"},
        }),
        # 右侧区：多环指标 + 负荷/峰值对比
        _w("gf_mg", "multi_gauge", "关键站点运行效率环", 1450, 72, 452, 276, {"datasetCode": "equip_metrics", "xField": "station", "yField": "efficiency_pct", "yField2": "load_kw"}, {
            "frame": "industrial", "ringCount": 3, "max": 100, "unit": "%", "color": "#2DD4BF", "accentColor": "#F59E0B", "textColor": "#ECFDF5",
        }),
        _w("gf_pk", "pk_bar", "供电量 vs 峰值负荷月度对比", 1450, 362, 452, 360, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh", "yField2": "peak_load_mw"}, {
            "frame": "industrial", "leftLabel": "供电(MWh)", "rightLabel": "峰荷(MW)", "leftColor": "#2DD4BF", "rightColor": "#F59E0B", "textColor": "#ECFDF5",
        }),
    ]
    p2_widgets = [
        _w("gf2_top", "decoration", "智慧工厂能效与线损分析", 16, 8, 1888, 52, {}, {
            "decoKind": "title_bar_nav", "text": "智慧工厂能效与线损深度分析", "subText": "ENERGY & LOSS ANALYTICS", "color": "#2DD4BF", "accentColor": "#F59E0B", "fontSize": 20,
        }, z=5),
        _w("gf2_nav", "page_nav", "产线切页导航", 1360, 12, 340, 40, {}, {
            "navStyle": "industrial_pill", "align": "right", "color": "#2DD4BF", "showIcon": True,
        }, z=6),
        _w("gf2_line", "line", "电压合格率与供电可靠性趋势", 18, 76, 930, 310, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "voltage_qual_pct", "yField2": "reliability_pct"}, {
            "frame": "industrial", "renderer": "echarts", "color": "#2DD4BF", "palette": ind_pal,
        }),
        _w("gf2_quad", "quad_kpi", "站点负荷四象限分布", 968, 76, 936, 310, {"datasetCode": "equip_metrics", "xField": "station", "yField": "load_kw"}, {
            "frame": "industrial", "centerLabel": "站点总负荷", "unit": "kW", "color": "#2DD4BF", "accentColor": "#F59E0B", "textColor": "#ECFDF5", "palette": ind_pal,
        }),
        _w("gf2_tbl", "table", "月度供电质量与线损台账", 18, 402, 1886, 320, {
            "datasetCode": "energy_power_monthly", "columns": ["month", "supply_mwh", "peak_load_mw", "line_loss_pct", "voltage_qual_pct", "reliability_pct"],
        }, {
            "frame": "industrial", "richCells": True, "color": "#2DD4BF",
            "cellRenderers": {"voltage_qual_pct": "ring", "reliability_pct": "bar"},
        }),
    ]
    return {
        "canvas": {"width": 1920, "height": 740, "bgColor": "#071412", "bgPattern": "grid_green", "skinKey": "emerald_industrial", "layoutMode": "fixed"},
        "pages": [
            {"name": "运行总控", "widgets": p1_widgets},
            {"name": "能效线损", "widgets": p2_widgets},
        ],
        "widgets": p1_widgets,
    }


def _build_light_ops_board() -> dict[str, Any]:
    """旗舰模板 3：极简商务白·全渠道运营与区域 PK 分析看板（1280×740 浅色玻璃风）"""
    light_pal = ["#2563EB", "#0EA5E9", "#10B981", "#F59E0B", "#8B5CF6", "#EC4899"]
    widgets = [
        _w("lo_title", "title", "全渠道运营与区域经营看板", 16, 12, 820, 44, {
            "text": "全渠道运营与区域经营分析看板", "subtitle": "LIVE OPERATIONS · BUSINESS EDITION",
        }, {"frame": "glass_light", "align": "left", "color": "#2563EB", "textColor": "#0F172A"}),
        _w("lo_clock", "clock", "实时时钟", 850, 12, 414, 44, {}, {"frame": "glass_light", "textColor": "#0F172A"}),
        _w("lo_k1", "kpi", "累计销售总额", 16, 68, 298, 84, {"datasetCode": "region_summary", "valueField": "total_amount"}, {
            "frame": "glass_light", "variant": "glow_card", "agg": "sum", "unit": "元", "trend": "+18.4%", "color": "#2563EB", "subLabel": "GMV TOTAL",
        }),
        _w("lo_k2", "kpi", "累计经营利润", 328, 68, 298, 84, {"datasetCode": "region_summary", "valueField": "total_profit"}, {
            "frame": "glass_light", "variant": "glow_card", "agg": "sum", "unit": "元", "trend": "+12.1%", "color": "#10B981", "subLabel": "NET PROFIT",
        }),
        _w("lo_k3", "kpi", "总成交单量", 640, 68, 298, 84, {"datasetCode": "region_summary", "valueField": "order_cnt"}, {
            "frame": "glass_light", "variant": "glow_card", "agg": "sum", "unit": "单", "trend": "+9.3%", "color": "#0EA5E9", "subLabel": "ORDER COUNT",
        }),
        _w("lo_k4", "kpi", "目标达成均值", 952, 68, 312, 84, {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"}, {
            "frame": "glass_light", "variant": "weather_card", "agg": "avg", "unit": "%", "trend": "超额", "color": "#F59E0B", "subLabel": "ACHIEVE RATE",
        }),
        _w("lo_pk", "pk_bar", "大区营收 vs 利润双向 PK", 16, 166, 444, 266, {"datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "yField2": "total_profit"}, {
            "frame": "glass_light", "leftLabel": "营收", "rightLabel": "利润", "leftColor": "#2563EB", "rightColor": "#10B981", "textColor": "#0F172A",
        }),
        _w("lo_quad", "quad_kpi", "核心品类贡献四象限", 474, 166, 464, 266, {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}, {
            "frame": "glass_light", "centerLabel": "全渠道营收", "color": "#2563EB", "accentColor": "#10B981", "textColor": "#0F172A", "palette": light_pal,
        }),
        _w("lo_gauge", "gauge", "月度综合达成速度表", 952, 166, 312, 266, {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"}, {
            "frame": "glass_light", "variant": "arc_tick", "agg": "avg", "max": 120, "unit": "%", "color": "#2563EB", "textColor": "#0F172A",
        }),
        _w("lo_bar", "bar", "月度营收与目标柱折分析", 16, 446, 540, 278, {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue", "yField2": "target"}, {
            "frame": "glass_light", "renderer": "echarts", "color": "#2563EB", "textColor": "#0F172A", "palette": light_pal,
        }),
        _w("lo_tbl", "table", "大区销售明细（富状态进度环/状态灯）", 570, 446, 694, 278, {
            "datasetCode": "sales", "columns": ["order_no", "region", "category", "amount", "margin_pct", "status"],
        }, {
            "frame": "glass_light", "richCells": True, "autoScroll": False, "maxRows": 8, "color": "#2563EB",
            "cellRenderers": {"margin_pct": "ring", "status": "status"},
        }),
    ]
    return {
        "canvas": {"width": 1280, "height": 740, "bgColor": "#F1F5F9", "bgPattern": "grid_light", "skinKey": "clean_light", "layoutMode": "fixed"},
        "pages": [{"name": "运营总览", "widgets": widgets}],
        "widgets": widgets,
    }


def _build_cyber_dispatch_hub() -> dict[str, Any]:
    """旗舰模板 4：赛博电光青·算力网络与全栈应急调度指挥中心（1280×740 双页，补齐 peak_bar / alert_feed / device_lamp ≥4 次全覆盖）"""
    cyber_pal = ["#38BDF8", "#A855F7", "#22D3EE", "#F472B6", "#34D399", "#FACC15"]
    p1_widgets = [
        _w("cy_top", "decoration", "算力网络与全栈应急调度指挥中心", 16, 8, 1248, 52, {}, {
            "decoKind": "title_bar_wing", "text": "算力网络与全栈应急调度指挥中心", "subText": "CYBER DISPATCH COMMAND", "color": "#38BDF8", "accentColor": "#A855F7", "fontSize": 20,
        }, z=5),
        _w("cy_nav", "page_nav", "调度分页导航", 860, 12, 390, 40, {}, {
            "navStyle": "capsule", "align": "right", "color": "#38BDF8", "showIcon": True,
        }, z=6),
        _w("cy_lamp1", "device_lamp", "核心集群节点状态灯牌", 16, 70, 396, 206, {"datasetCode": "equip_metrics", "xField": "device_type"}, {
            "frame": "tech", "color": "#38BDF8", "accentColor": "#A855F7", "textColor": "#F0F9FF",
        }),
        _w("cy_alert1", "alert_feed", "实时链路告警滚动流", 16, 288, 396, 212, {"datasetCode": "equip_metrics", "xField": "station", "yField": "device_code", "levelField": "health_status"}, {
            "frame": "tech", "autoScroll": True, "maxRows": 8, "color": "#F472B6", "textColor": "#F0F9FF",
        }),
        _w("cy_quad", "quad_kpi", "算力区域负载四象限", 16, 512, 396, 212, {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}, {
            "frame": "tech", "centerLabel": "全网算力", "color": "#38BDF8", "accentColor": "#A855F7", "textColor": "#F0F9FF", "palette": cyber_pal,
        }),
        _w("cy_k1", "kpi", "集群总吞吐", 426, 70, 206, 80, {"datasetCode": "equip_metrics", "valueField": "load_kw"}, {
            "frame": "tech", "variant": "glow_card", "agg": "sum", "unit": "TFLOPS", "trend": "+11.2%", "color": "#38BDF8", "subLabel": "THROUGHPUT",
        }),
        _w("cy_k2", "kpi", "平均健康度", 644, 70, 206, 80, {"datasetCode": "equip_metrics", "valueField": "efficiency_pct"}, {
            "frame": "tech", "variant": "glow_card", "agg": "avg", "unit": "%", "trend": "稳定", "color": "#A855F7", "subLabel": "HEALTH AVG",
        }),
        _w("cy_peak", "peak_bar", "月度算力峰值脉冲趋势", 426, 162, 424, 274, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh"}, {
            "frame": "tech", "topColor": "#F472B6", "bottomColor": "#38BDF8", "textColor": "#F0F9FF",
        }),
        _w("cy_tbl", "table", "核心节点在线监控台账", 426, 448, 424, 276, {
            "datasetCode": "equip_metrics", "columns": ["station", "device_code", "load_kw", "efficiency_pct", "health_status"],
        }, {
            "frame": "tech", "richCells": True, "autoScroll": True, "maxRows": 8, "color": "#38BDF8",
            "cellRenderers": {"efficiency_pct": "bar", "health_status": "status"},
        }),
        _w("cy_mg", "multi_gauge", "多区容灾 SLA 达标环组", 864, 70, 400, 206, {"datasetCode": "dept_budget", "xField": "dept", "yField": "rate", "yField2": "actual"}, {
            "frame": "tech", "ringCount": 3, "max": 120, "unit": "%", "color": "#38BDF8", "accentColor": "#F472B6", "textColor": "#F0F9FF",
        }),
        _w("cy_pk", "pk_bar", "主备中心吞吐 vs 峰荷 PK", 864, 288, 400, 212, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh", "yField2": "peak_load_mw"}, {
            "frame": "tech", "leftLabel": "主中心", "rightLabel": "备中心", "leftColor": "#38BDF8", "rightColor": "#A855F7", "textColor": "#F0F9FF",
        }),
        _w("cy_lamp2", "device_lamp", "边缘网关灯牌阵列", 864, 512, 400, 212, {"datasetCode": "equip_metrics", "xField": "station"}, {
            "frame": "tech", "color": "#22D3EE", "accentColor": "#34D399", "textColor": "#F0F9FF",
        }),
    ]
    p2_widgets = [
        _w("cy2_top", "decoration", "应急告警处置与容灾演练看板", 16, 8, 1248, 52, {}, {
            "decoKind": "title_bar_wing", "text": "应急告警处置与容灾演练看板", "subText": "INCIDENT & RECOVERY", "color": "#38BDF8", "accentColor": "#A855F7", "fontSize": 20,
        }, z=5),
        _w("cy2_nav", "page_nav", "调度分页导航", 860, 12, 390, 40, {}, {
            "navStyle": "capsule", "align": "right", "color": "#38BDF8", "showIcon": True,
        }, z=6),
        _w("cy2_alert2", "alert_feed", "高优先级安全应急事件流", 16, 74, 616, 310, {"datasetCode": "equip_metrics", "xField": "station", "yField": "device_type", "levelField": "health_status"}, {
            "frame": "tech", "autoScroll": True, "maxRows": 10, "color": "#F472B6", "textColor": "#F0F9FF",
        }),
        _w("cy2_line", "line", "全网可用性与响应延迟趋势", 648, 74, 616, 310, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "voltage_qual_pct", "yField2": "reliability_pct"}, {
            "frame": "tech", "renderer": "echarts", "color": "#38BDF8", "palette": cyber_pal,
        }),
        _w("cy2_tbl", "table", "应急处置与演练记录明细", 16, 398, 1248, 326, {
            "datasetCode": "energy_power_monthly", "columns": ["month", "supply_mwh", "peak_load_mw", "line_loss_pct", "voltage_qual_pct", "reliability_pct"],
        }, {
            "frame": "tech", "richCells": True, "color": "#38BDF8",
            "cellRenderers": {"voltage_qual_pct": "ring", "reliability_pct": "bar"},
        }),
    ]
    return {
        "canvas": {"width": 1280, "height": 740, "bgColor": "#070B1A", "bgPattern": "scan_cyan", "skinKey": "cyber_cyan", "layoutMode": "fixed"},
        "pages": [
            {"name": "算力总控", "widgets": p1_widgets},
            {"name": "应急处置", "widgets": p2_widgets},
        ],
        "widgets": p1_widgets,
    }


def seed_v23_pro_screens(conn: sqlite3.Connection, ts: str) -> None:
    """幂等写入 4 套 v23.x 精装皮肤与复合微件旗舰示范大屏。"""
    items = [
        (
            "bi_v23_black_gold_exec",
            "✨ 典雅黑金·企业经营与项目管控驾驶舱",
            "analytics",
            "general",
            "典雅黑金皮肤 + 双页切角分页导航 + 中心环四象限 + 多环仪表盘组 + 富状态监控表",
            _build_black_gold_exec(),
        ),
        (
            "bi_v23_green_factory_wide",
            "🏭 黄绿工业·智慧工厂超宽管控台 (1920×740)",
            "monitor",
            "energy",
            "黄绿工业风超宽带鱼屏 + 一体化时钟顶栏 + 尖峰渐变柱 + 设备状态灯牌 + 预警滚动流 + 3D底座水球",
            _build_green_factory_wide(),
        ),
        (
            "bi_v23_light_ops_board",
            "☀ 极简商务白·全渠道运营与区域 PK 看板",
            "analytics",
            "general",
            "极简商务白浅色玻璃皮肤 + 双向对称 PK 条 + 四象限指标卡 + 半圆刻度指针盘 + 环形进度表",
            _build_light_ops_board(),
        ),
        (
            "bi_v23_cyber_dispatch_hub",
            "⚡ 霓虹赛博·算力网络与全栈应急调度指挥中心",
            "monitor",
            "telecom",
            "霓虹赛博皮肤 + 双页调度导航 + 尖峰脉冲柱 + 双预警事件流 + 双设备状态灯牌 + 多环 SLA 仪表",
            _build_cyber_dispatch_hub(),
        ),
    ]
    for code, name, cat, scene, desc, cfg in items:
        exists = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (code,)).fetchone()
        if not exists:
            conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (name, code, cat, scene, desc, json.dumps(cfg, ensure_ascii=False), ts, ts),
            )
        elif code == "bi_v23_cyber_dispatch_hub" and '"cyber_neon"' in str(exists[1] or ""):
            conn.execute(
                "UPDATE dashboards SET config_json = ?, description = ?, updated_at = ? WHERE code = ?",
                (json.dumps(cfg, ensure_ascii=False), desc, ts, code),
            )
