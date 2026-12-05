"""v24.1 开源王牌可视化组件库旗舰示范大屏种子模块（幂等写入）。

预置 4 套全绑定真实离线 SQLite 数据集的旗舰实战大屏（8 款新增组件每款覆盖 >= 4 次）：
1. bi_v24_scada_digital_twin — 电网能源·SCADA 工艺组态与高频态势数字孪生舱
2. bi_v24_quant_stat_lab     — 通用经营·TradingView 行情与统计归因决策实验室
3. bi_v24_smart_factory_ops  — 智能制造·工厂工艺流与设备巡检全栈监控台
4. bi_v24_station_full_radar — 零碳园区·能效相关性与多维透视指挥中心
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


def _build_v24_screen(
    title: str,
    skin_key: str,
    bg_color: str,
    bg_pattern: str,
    frame: str,
    accent: str,
    scada_preset: str,
    tv_mode: str,
    reg_method: str,
    cam_label: str,
) -> dict[str, Any]:
    st_base = {"frame": frame, "color": accent, "accentColor": accent}
    widgets = [
        _w("v24_top", "decoration", title, 16, 8, 1248, 52, {}, {"decoKind": "title_bar_wing", "text": title, "fontSize": 20, "color": accent}, z=6),
        # 第 1 排（3 列）：SCADA 工艺组态 + TradingView 行情时序 + 视频监控流
        _w("v24_scada", "scada_flow", "工艺流程实时组态", 16, 70, 440, 210, {"datasetCode": "equip_metrics"}, {**st_base, "scadaPreset": scada_preset}),
        _w("v24_tv", "viz_tv_chart", "高频能效/行情趋势 (TV)", 468, 70, 440, 210, {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"}, {**st_base, "tvMode": tv_mode}),
        _w("v24_hls", "viz_hls_video", "安防巡检实时视频流", 920, 70, 344, 210, {}, {**st_base, "streamUrl": "", "camLabel": cam_label}),
        # 第 2 排（3 列）：回归聚类统计 + 小提琴概率分布 + 关系流向弦图
        _w("v24_reg", "ec_regression", "指标回归与聚类拟合", 16, 292, 412, 210, {"datasetCode": "sales", "xField": "amount", "yField": "margin_pct"}, {**st_base, "regMethod": reg_method}),
        _w("v24_vio", "ec_violin", "区域分位小提琴分布", 440, 292, 412, 210, {"datasetCode": "sales", "xField": "region", "yField": "amount"}, {**st_base}),
        _w("v24_chd", "ec_chord", "跨域流量关系弦图", 864, 292, 400, 210, {"datasetCode": "sales"}, {**st_base}),
        # 第 3 排（2 列）：相关性热力矩阵 + 透视迷你图指标矩阵
        _w("v24_corr", "ec_matrix_corr", "多维皮尔逊相关性矩阵", 16, 514, 520, 214, {"datasetCode": "kpi_monthly"}, {**st_base}),
        _w("v24_piv", "pivot_spark", "透视迷你图指标矩阵", 548, 514, 716, 214, {"datasetCode": "region_summary"}, {**st_base}),
    ]
    return {
        "canvas": {
            "width": 1280,
            "height": 740,
            "bgColor": bg_color,
            "bgPattern": bg_pattern,
            "skinKey": skin_key,
            "layoutMode": "fixed",
        },
        "pages": [{"name": "全栈可视化主屏", "widgets": widgets}],
        "widgets": widgets,
    }


def seed_v24_viz_showcase_screens(conn: sqlite3.Connection, ts: str) -> None:
    """幂等写入 v24.1 四套开源可视化王牌组件旗舰示范大屏（确保 8 款新组件均覆盖 >= 4 次）。"""
    screens = [
        (
            "SCADA 工艺组态与高频态势孪生舱 (v24.1)",
            "bi_v24_scada_digital_twin",
            "showcase",
            "power_grid",
            "v24.1 开源组件旗舰模板：集成了 SCADA SVG 工艺组态、TradingView 行情图、ecStat 回归聚类、弦图、小提琴分布、相关性矩阵、透视迷你图与 HLS 视频流。",
            _build_v24_screen(
                "光储充电站 SCADA 工艺组态与高频态势孪生舱",
                "cyber_cyan", "#05131A", "grid_blue", "tech", "#22D3EE",
                "energy_station", "area", "linear", "CAM-01 · 220kV 主变巡检",
            ),
        ),
        (
            "TradingView 行情与统计归因实验室 (v24.1)",
            "bi_v24_quant_stat_lab",
            "showcase",
            "general",
            "v24.1 开源组件旗舰模板：面向经营分析与量化统计，覆盖基线行情图、多项式回归拟合、小提琴概率分布、相关性矩阵与透视迷你图。",
            _build_v24_screen(
                "企业经营高频趋势与多维统计归因实验室",
                "deep_blue", "#071226", "grid_blue", "tech", "#38BDF8",
                "thermal_hvac", "baseline", "polynomial", "CAM-02 · 调度大厅主屏",
            ),
        ),
        (
            "智慧水厂工艺流与巡检监控台 (v24.1)",
            "bi_v24_smart_factory_ops",
            "showcase",
            "manufacturing",
            "v24.1 开源组件旗舰模板：水务泵房 SCADA 工艺动画 + HLS 安防视频监控 + K 线波动区间 + K-Means 聚类诊断。",
            _build_v24_screen(
                "智慧水厂泵房工艺组态与全栈巡检监控台",
                "emerald_industrial", "#071412", "grid_green", "industrial", "#2DD4BF",
                "water_plant", "candlestick", "kmeans", "CAM-03 · 净水泵房 1# 通道",
            ),
        ),
        (
            "零碳园区能效相关性与多维指挥舱 (v24.1)",
            "bi_v24_station_full_radar",
            "showcase",
            "zero_carbon",
            "v24.1 开源组件旗舰模板：零碳园区全链路能效相关性热力矩阵、制冷换热 SCADA、量能柱图与跨域流向弦图。",
            _build_v24_screen(
                "零碳园区多维能效相关性与工艺流指挥舱",
                "carbon_amber", "#111214", "dots_gold", "gold", "#F59E0B",
                "thermal_hvac", "histogram", "exponential", "CAM-04 · 储能舱安防热成像",
            ),
        ),
    ]
    for name, code, cat, scene_code, desc, cfg in screens:
        cfg_json = json.dumps(cfg, ensure_ascii=False)
        existing = conn.execute("SELECT id FROM dashboards WHERE code = ?", (code,)).fetchone()
        if existing:
            conn.execute(
                "UPDATE dashboards SET name=?, category=?, scene_code=?, description=?, config_json=?, updated_at=? WHERE id=?",
                (name, cat, scene_code, desc, cfg_json, ts, existing["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (name, code, cat, scene_code, desc, cfg_json, ts, ts),
            )
