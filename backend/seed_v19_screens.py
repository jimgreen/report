"""v19.0 全行业时空示范库与 14 应用案例 × 4 套 = 56 套差异化大屏可视化模板种子模块。

覆盖全部 14 个应用案例（业务场景）：
  1. general           - 通用经营与办公
  2. power_grid        - 电力系统在线监控
  3. microgrid         - 新能源微电网监控
  4. city_energy       - 城市能源互联网
  5. zero_carbon       - 多能互补零碳园区
  6. antarctic_cluster - 南极考察站集群微网
  7. antarctic_qinling - 南极某考察站
  8. traffic           - 智慧交通出行
  9. telecom           - 智慧通信算网
 10. sports            - 智慧体育联赛
 11. entertainment     - 文化娱乐生态
 12. hospital          - 智慧医院临床
 13. construction      - 智慧建筑BIM
 14. education         - 智慧教育校园

每个场景新增 4 套结构与视觉完全差异化的大屏模板：
  - 套型 A：Deck.gl 3D 空间态势舱（全量覆盖 8 种 Deck.gl 2D/3D 空间组件 + KPI + 已有图表与明细表）
  - 套型 B：AntV L7 空间态势 + 多维剖析舱（全量覆盖 6 种 AntV L7 组件 + 高阶 ECharts 多维图）
  - 套型 C：时间序列多曲线调度/预测交互屏（双 ts_curve：可拖拽双轴右键回写数据库 + 堆叠柱线混合）
  - 套型 D：Qt 交互式调控台 + 空间/时序融合舱（Qt 交互控件 + 真实 Signal-Slot 联动 + GIS + ts_curve）

配套新建独立 SQLite 数据源「全行业时空与GIS示范库 (SQLite)」与 16 张行业专属空间/多粒度时序表。
全部操作幂等，绝不覆盖用户手工创建的资产。
"""

from __future__ import annotations

import json
import math
import sqlite3
from typing import Any

from backend.db import get_spatiotemporal_db_path
from backend.seed_energy import _w

V19_SCREENS_SEED_VER = "v20.2_14scenes_diverse_r6"


def _make_rect_poly(lon: float, lat: float, dlon: float = 0.45, dlat: float = 0.32) -> str:
    """围绕给定经纬度生成标准闭合 GeoJSON 坐标环（供 2D/3D 面/白模组件渲染）。"""
    pts = [
        [round(lon - dlon, 3), round(lat - dlat, 3)],
        [round(lon + dlon, 3), round(lat - dlat, 3)],
        [round(lon + dlon * 0.9, 3), round(lat + dlat, 3)],
        [round(lon - dlon * 0.9, 3), round(lat + dlat, 3)],
        [round(lon - dlon, 3), round(lat - dlat, 3)],
    ]
    return json.dumps(pts, ensure_ascii=False)


def _make_curve_path(slon: float, slat: float, dlon: float, dlat: float, bend: float = 0.6) -> str:
    """生成两点间 4 点弧形轨迹折线（供 PathLayer / L7 LineLayer 渲染）。"""
    mx = (slon + dlon) / 2.0
    my = (slat + dlat) / 2.0
    pts = [
        [round(slon, 3), round(slat, 3)],
        [round(slon + (dlon - slon) * 0.33, 3), round(slat + (dlat - slat) * 0.33 + bend, 3)],
        [round(mx + (dlon - slon) * 0.17, 3), round(my + (dlat - slat) * 0.17 + bend * 0.7, 3)],
        [round(dlon, 3), round(dlat, 3)],
    ]
    return json.dumps(pts, ensure_ascii=False)


def _build_ts_rows(
    col_defs: list[tuple[str, float, float, float]],
    seed_offset: float = 0.0,
) -> list[tuple[Any, ...]]:
    """生成完整 4 粒度（hour 24点 / day 24点 / month 30点 / year 12点，共 90 行）的仿真时序数据。"""
    rows: list[tuple[Any, ...]] = []
    # 1) hour: 当时 24 个 5 分钟点（锚定 2026-12-02 12:00 ~ 13:55）
    for i in range(24):
        hh = 12 + (i * 5) // 60
        mm = (i * 5) % 60
        tstr = f"2026-12-02 {hh:02d}:{mm:02d}"
        vals = [
            round(base + amp * math.sin((i + seed_offset) * 0.42 + phase) + (amp * 0.12) * math.cos(i * 0.8), 1)
            for _, base, amp, phase in col_defs
        ]
        rows.append((tstr, "hour", *vals))
    # 2) day: 当日 24 小时整点（2026-12-02 00:00 ~ 23:00）
    for h in range(24):
        tstr = f"2026-12-02 {h:02d}:00"
        vals = [
            round(base + amp * math.sin((h - 6 + seed_offset) * math.pi / 12.0 + phase), 1)
            for _, base, amp, phase in col_defs
        ]
        rows.append((tstr, "day", *vals))
    # 3) month: 当月 30 天（2026-12-01 ~ 2026-12-30）
    for d in range(1, 31):
        tstr = f"2026-12-{d:02d}"
        vals = [
            round(base * 1.04 + amp * 0.85 * math.sin((d + seed_offset) * 0.35 + phase), 1)
            for _, base, amp, phase in col_defs
        ]
        rows.append((tstr, "month", *vals))
    # 4) year: 当年 12 个月（2026-01 ~ 2026-12）
    for m in range(1, 13):
        tstr = f"2026-{m:02d}"
        vals = [
            round(base * 1.08 + amp * 1.1 * math.sin((m - 3 + seed_offset) * math.pi / 6.0 + phase), 1)
            for _, base, amp, phase in col_defs
        ]
        rows.append((tstr, "year", *vals))
    return rows


# ======================== 1. 初始化独立时空 SQLite 数据库（16 张表） ========================

def _init_spatiotemporal_db() -> str:
    """幂等创建并初始化独立全行业时空示范数据库（8 张空间地理表 + 8 张多粒度时间序列表）。"""
    db_path = get_spatiotemporal_db_path()
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")

        # 8 张空间地理表统一包含点(lon/lat)、OD飞线(src/dst)、轨迹(path_json)、面白模(polygon_json, height_m)及专属指标
        geo_tables: list[tuple[str, list[str], list[tuple[Any, ...]]]] = [
            (
                "st_general_hubs",
                ["name", "region", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "revenue_w", "orders_cnt", "height_m"],
                [
                    ("上海华东总部仓", "华东", 121.47, 31.23, 121.47, 31.23, 116.40, 39.90, _make_curve_path(121.47, 31.23, 116.40, 39.90, 0.8), _make_rect_poly(121.47, 31.23), 4820.5, 18420, 460),
                    ("北京华北运营中心", "华北", 116.40, 39.90, 116.40, 39.90, 113.26, 23.13, _make_curve_path(116.40, 39.90, 113.26, 23.13, -1.1), _make_rect_poly(116.40, 39.90), 4390.2, 16210, 420),
                    ("深圳华南数字港", "华南", 114.06, 22.54, 114.06, 22.54, 121.47, 31.23, _make_curve_path(114.06, 22.54, 121.47, 31.23, 0.9), _make_rect_poly(114.06, 22.54), 4150.0, 15880, 410),
                    ("成都西南枢纽仓", "西南", 104.07, 30.67, 104.07, 30.67, 121.47, 31.23, _make_curve_path(104.07, 30.67, 121.47, 31.23, 1.2), _make_rect_poly(104.07, 30.67), 3280.4, 12450, 340),
                    ("武汉华中分拨中心", "华中", 114.30, 30.59, 114.30, 30.59, 104.07, 30.67, _make_curve_path(114.30, 30.59, 104.07, 30.67, 0.7), _make_rect_poly(114.30, 30.59), 3090.8, 11920, 320),
                    ("杭州跨境电商基地", "华东", 120.15, 30.28, 120.15, 30.28, 114.06, 22.54, _make_curve_path(120.15, 30.28, 114.06, 22.54, 0.6), _make_rect_poly(120.15, 30.28), 3620.0, 14100, 380),
                    ("西安西北结算中心", "西北", 108.94, 34.34, 108.94, 34.34, 116.40, 39.90, _make_curve_path(108.94, 34.34, 116.40, 39.90, 0.8), _make_rect_poly(108.94, 34.34), 2410.5, 9240, 270),
                    ("广州珠江物流港", "华南", 113.26, 23.13, 113.26, 23.13, 114.30, 30.59, _make_curve_path(113.26, 23.13, 114.30, 30.59, -0.7), _make_rect_poly(113.26, 23.13), 3890.1, 14760, 390),
                    ("重庆两江交付仓", "西南", 106.55, 29.56, 106.55, 29.56, 113.26, 23.13, _make_curve_path(106.55, 29.56, 113.26, 23.13, 0.5), _make_rect_poly(106.55, 29.56), 2780.0, 10310, 300),
                    ("南京江北智能仓", "华东", 118.79, 32.06, 118.79, 32.06, 114.30, 30.59, _make_curve_path(118.79, 32.06, 114.30, 30.59, 0.5), _make_rect_poly(118.79, 32.06), 2950.6, 11200, 310),
                    ("沈阳东北冷链中心", "东北", 123.43, 41.80, 123.43, 41.80, 116.40, 39.90, _make_curve_path(123.43, 41.80, 116.40, 39.90, 0.9), _make_rect_poly(123.43, 41.80), 2120.3, 8150, 240),
                    ("郑州中原航空港", "华中", 113.62, 34.75, 113.62, 34.75, 121.47, 31.23, _make_curve_path(113.62, 34.75, 121.47, 31.23, 0.6), _make_rect_poly(113.62, 34.75), 2860.4, 10890, 305),
                ],
            ),
            (
                "st_energy_grid_geo",
                ["name", "domain", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "capacity_mw", "flow_mw", "load_rate", "carbon_t", "height_m"],
                [
                    ("张北柔直换流站", "power_grid", 114.70, 41.15, 114.70, 41.15, 116.40, 39.90, _make_curve_path(114.70, 41.15, 116.40, 39.90, 0.6), _make_rect_poly(114.70, 41.15), 4500, 3820, 84.9, 125.0, 450),
                    ("白鹤滩特高压枢纽", "power_grid", 102.90, 27.22, 102.90, 27.22, 120.15, 30.28, _make_curve_path(102.90, 27.22, 120.15, 30.28, 1.5), _make_rect_poly(102.90, 27.22), 8000, 6940, 86.8, 98.0, 520),
                    ("锡盟1000kV变电站", "power_grid", 116.09, 43.93, 116.09, 43.93, 117.00, 36.65, _make_curve_path(116.09, 43.93, 117.00, 36.65, 1.1), _make_rect_poly(116.09, 43.93), 6000, 4950, 82.5, 210.0, 480),
                    ("苏州工业园微电网", "microgrid", 120.68, 31.32, 120.68, 31.32, 121.47, 31.23, _make_curve_path(120.68, 31.32, 121.47, 31.23, 0.3), _make_rect_poly(120.68, 31.32), 1850, 1460, 78.9, 142.0, 330),
                    ("敦煌光热微网示范", "microgrid", 94.66, 40.14, 94.66, 40.14, 103.82, 36.06, _make_curve_path(94.66, 40.14, 103.82, 36.06, 1.0), _make_rect_poly(94.66, 40.14), 2400, 1980, 82.5, 64.0, 360),
                    ("深圳前海VPP能源港", "city_energy", 113.90, 22.53, 113.90, 22.53, 113.26, 23.13, _make_curve_path(113.90, 22.53, 113.26, 23.13, 0.3), _make_rect_poly(113.90, 22.53), 3120, 2650, 84.9, 310.0, 410),
                    ("上海临港城能枢纽", "city_energy", 121.93, 30.89, 121.93, 30.89, 120.15, 30.28, _make_curve_path(121.93, 30.89, 120.15, 30.28, 0.4), _make_rect_poly(121.93, 30.89), 3680, 3120, 84.8, 285.0, 430),
                    ("雄安新区零碳园区", "zero_carbon", 115.93, 39.05, 115.93, 39.05, 116.40, 39.90, _make_curve_path(115.93, 39.05, 116.40, 39.90, 0.4), _make_rect_poly(115.93, 39.05), 2200, 1790, 81.4, 88.0, 370),
                    ("鄂尔多斯零碳算力园", "zero_carbon", 109.78, 39.61, 109.78, 39.61, 114.70, 41.15, _make_curve_path(109.78, 39.61, 114.70, 41.15, 0.8), _make_rect_poly(109.78, 39.61), 2950, 2410, 81.7, 76.0, 400),
                    ("青海共和光伏集群", "microgrid", 100.62, 36.28, 100.62, 36.28, 113.62, 34.75, _make_curve_path(100.62, 36.28, 113.62, 34.75, 1.3), _make_rect_poly(100.62, 36.28), 5200, 4320, 83.1, 52.0, 470),
                    ("宁东能源互联网节点", "city_energy", 106.64, 38.18, 106.64, 38.18, 117.00, 36.65, _make_curve_path(106.64, 38.18, 117.00, 36.65, 1.1), _make_rect_poly(106.64, 38.18), 4100, 3380, 82.4, 240.0, 440),
                    ("成都天府零碳智谷", "zero_carbon", 104.08, 30.42, 104.08, 30.42, 106.55, 29.56, _make_curve_path(104.08, 30.42, 106.55, 29.56, 0.4), _make_rect_poly(104.08, 30.42), 1960, 1590, 81.1, 95.0, 350),
                ],
            ),
            (
                "st_antarctic_geo",
                ["name", "station_group", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "power_kw", "temp_c", "clean_pct", "height_m"],
                [
                    ("南极某考察站主微网", "single_station", 163.72, -74.93, 163.72, -74.93, 76.37, -69.37, _make_curve_path(163.72, -74.93, 76.37, -69.37, 2.2), _make_rect_poly(163.72, -74.93, 1.2, 0.7), 620.0, -24.5, 68.4, 420),
                    ("单站风电阵列区", "single_station", 164.15, -74.82, 164.15, -74.82, 163.72, -74.93, _make_curve_path(164.15, -74.82, 163.72, -74.93, 0.2), _make_rect_poly(164.15, -74.82, 0.9, 0.5), 340.0, -26.1, 96.2, 360),
                    ("单站氢储冷热舱", "single_station", 163.35, -75.05, 163.35, -75.05, 163.72, -74.93, _make_curve_path(163.35, -75.05, 163.72, -74.93, -0.2), _make_rect_poly(163.35, -75.05, 0.9, 0.5), 280.0, -25.2, 88.5, 310),
                    ("极地东岸主基地A站", "cluster", 76.37, -69.37, 76.37, -69.37, 76.97, -73.85, _make_curve_path(76.37, -69.37, 76.97, -73.85, 0.8), _make_rect_poly(76.37, -69.37, 1.4, 0.8), 780.0, -19.8, 62.1, 460),
                    ("极地半岛观测B站", "cluster", -58.96, -62.22, -58.96, -62.22, 76.37, -69.37, _make_curve_path(-58.96, -62.22, 76.37, -69.37, 3.0), _make_rect_poly(-58.96, -62.22, 1.5, 0.8), 540.0, -8.4, 71.0, 390),
                    ("极地内陆中继C站", "cluster", 76.97, -73.85, 76.97, -73.85, 77.12, -80.42, _make_curve_path(76.97, -73.85, 77.12, -80.42, 0.9), _make_rect_poly(76.97, -73.85, 1.2, 0.7), 210.0, -38.6, 84.3, 290),
                    ("极地冰盖高寒D站", "cluster", 77.12, -80.42, 77.12, -80.42, 163.72, -74.93, _make_curve_path(77.12, -80.42, 163.72, -74.93, 1.8), _make_rect_poly(77.12, -80.42, 1.3, 0.7), 165.0, -52.3, 79.5, 270),
                    ("破冰船罗斯海锚地", "single_station", 165.20, -74.40, 165.20, -74.40, 163.72, -74.93, _make_curve_path(165.20, -74.40, 163.72, -74.93, 0.4), _make_rect_poly(165.20, -74.40, 0.8, 0.5), 410.0, -21.0, 58.0, 330),
                    ("极地内陆无人气象站", "cluster", 75.20, -72.90, 75.20, -72.90, 76.37, -69.37, _make_curve_path(75.20, -72.90, 76.37, -69.37, 0.5), _make_rect_poly(75.20, -72.90, 1.0, 0.6), 95.0, -34.2, 94.0, 210),
                    ("极地海湾浮标观测网", "cluster", 73.50, -68.10, 73.50, -68.10, 76.37, -69.37, _make_curve_path(73.50, -68.10, 76.37, -69.37, 0.4), _make_rect_poly(73.50, -68.10, 1.0, 0.6), 120.0, -16.5, 91.2, 230),
                ],
            ),
            (
                "st_traffic_geo",
                ["name", "corridor_type", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "flow_w", "speed_kmh", "congest_idx", "height_m"],
                [
                    ("京沪高速苏州段", "高速", 120.62, 31.30, 121.47, 31.23, 118.79, 32.06, _make_curve_path(121.47, 31.23, 118.79, 32.06, 0.3), _make_rect_poly(120.62, 31.30), 68.4, 72.5, 2.4, 380),
                    ("沪杭甬智慧走廊", "城际", 120.85, 30.75, 121.47, 31.23, 120.15, 30.28, _make_curve_path(121.47, 31.23, 120.15, 30.28, -0.2), _make_rect_poly(120.85, 30.75), 62.1, 68.0, 2.7, 360),
                    ("京津塘城际干线", "城际", 116.85, 39.45, 116.40, 39.90, 117.20, 39.13, _make_curve_path(116.40, 39.90, 117.20, 39.13, 0.2), _make_rect_poly(116.85, 39.45), 59.8, 64.2, 2.9, 350),
                    ("广深沿江复合廊道", "高速", 113.68, 22.82, 113.26, 23.13, 114.06, 22.54, _make_curve_path(113.26, 23.13, 114.06, 22.54, -0.2), _make_rect_poly(113.68, 22.82), 74.2, 58.6, 3.2, 420),
                    ("成渝双城快轨通道", "轨交", 105.32, 30.12, 104.07, 30.67, 106.55, 29.56, _make_curve_path(104.07, 30.67, 106.55, 29.56, 0.3), _make_rect_poly(105.32, 30.12), 54.6, 86.4, 1.8, 320),
                    ("深中通道跨海干线", "跨海", 113.64, 22.58, 113.39, 22.52, 113.90, 22.62, _make_curve_path(113.39, 22.52, 113.90, 22.62, 0.1), _make_rect_poly(113.64, 22.58), 49.5, 76.8, 2.1, 310),
                    ("武汉长江公铁枢纽", "枢纽", 114.30, 30.59, 114.30, 30.59, 113.62, 34.75, _make_curve_path(114.30, 30.59, 113.62, 34.75, 0.6), _make_rect_poly(114.30, 30.59), 58.0, 61.5, 2.6, 340),
                    ("杭州湾跨海大桥", "跨海", 121.13, 30.45, 121.13, 30.70, 121.55, 29.87, _make_curve_path(121.13, 30.70, 121.55, 29.87, 0.2), _make_rect_poly(121.13, 30.45), 44.3, 81.2, 1.9, 290),
                    ("西安绕城智慧环线", "环线", 108.94, 34.34, 108.94, 34.34, 113.62, 34.75, _make_curve_path(108.94, 34.34, 113.62, 34.75, 0.5), _make_rect_poly(108.94, 34.34), 47.8, 66.0, 2.3, 300),
                    ("南京禄口综合枢纽", "枢纽", 118.86, 31.74, 118.86, 31.74, 117.28, 31.86, _make_curve_path(118.86, 31.74, 117.28, 31.86, 0.3), _make_rect_poly(118.86, 31.74), 51.2, 70.4, 2.2, 315),
                ],
            ),
            (
                "st_telecom_geo",
                ["name", "hub_role", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "throughput_gbps", "pflops", "prb_pct", "height_m"],
                [
                    ("京津冀张家口算力枢纽", "东数西算", 114.88, 40.82, 114.88, 40.82, 116.40, 39.90, _make_curve_path(114.88, 40.82, 116.40, 39.90, 0.4), _make_rect_poly(114.88, 40.82), 920.5, 480.0, 74.2, 460),
                    ("长三角芜湖集群中心", "东数西算", 118.43, 31.35, 118.43, 31.35, 121.47, 31.23, _make_curve_path(118.43, 31.35, 121.47, 31.23, 0.4), _make_rect_poly(118.43, 31.35), 980.0, 520.0, 78.6, 490),
                    ("粤港澳韶关算力港", "东数西算", 113.60, 24.81, 113.60, 24.81, 114.06, 22.54, _make_curve_path(113.60, 24.81, 114.06, 22.54, -0.3), _make_rect_poly(113.60, 24.81), 890.4, 465.0, 76.1, 440),
                    ("成渝天府智算枢纽", "东数西算", 104.07, 30.67, 104.07, 30.67, 121.47, 31.23, _make_curve_path(104.07, 30.67, 121.47, 31.23, 1.3), _make_rect_poly(104.07, 30.67), 860.2, 440.0, 72.5, 430),
                    ("贵州贵安超算节点", "东数西算", 106.63, 26.45, 106.63, 26.45, 113.26, 23.13, _make_curve_path(106.63, 26.45, 113.26, 23.13, 0.7), _make_rect_poly(106.63, 26.45), 940.8, 510.0, 69.8, 470),
                    ("内蒙古和林格尔节点", "东数西算", 111.82, 40.38, 111.82, 40.38, 116.40, 39.90, _make_curve_path(111.82, 40.38, 116.40, 39.90, 0.7), _make_rect_poly(111.82, 40.38), 830.0, 495.0, 68.4, 450),
                    ("甘肃庆阳算力基地", "东数西算", 107.64, 35.71, 107.64, 35.71, 108.94, 34.34, _make_curve_path(107.64, 35.71, 108.94, 34.34, 0.4), _make_rect_poly(107.64, 35.71), 760.5, 410.0, 65.2, 390),
                    ("宁夏中卫云谷中心", "东数西算", 105.19, 37.50, 105.19, 37.50, 116.40, 39.90, _make_curve_path(105.19, 37.50, 116.40, 39.90, 1.2), _make_rect_poly(105.19, 37.50), 810.3, 430.0, 67.0, 410),
                    ("上海5G-A核心网局", "核心网", 121.47, 31.23, 121.47, 31.23, 114.06, 22.54, _make_curve_path(121.47, 31.23, 114.06, 22.54, 1.0), _make_rect_poly(121.47, 31.23), 1120.0, 560.0, 81.2, 510),
                    ("武汉光通信骨干局", "核心网", 114.30, 30.59, 114.30, 30.59, 118.43, 31.35, _make_curve_path(114.30, 30.59, 118.43, 31.35, 0.5), _make_rect_poly(114.30, 30.59), 845.6, 390.0, 73.5, 405),
                ],
            ),
            (
                "st_sports_ent_geo",
                ["name", "venue_type", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "attend_k", "box_office_w", "heat_idx", "height_m"],
                [
                    ("北京鸟巢旗舰主场", "体育演艺", 116.39, 39.99, 116.39, 39.99, 121.47, 31.23, _make_curve_path(116.39, 39.99, 121.47, 31.23, 1.1), _make_rect_poly(116.39, 39.99), 68.5, 5420.0, 96.4, 480),
                    ("上海梅奔演艺中心", "演艺地标", 121.49, 31.19, 121.49, 31.19, 120.15, 30.28, _make_curve_path(121.49, 31.19, 120.15, 30.28, 0.4), _make_rect_poly(121.49, 31.19), 54.2, 4890.0, 94.8, 450),
                    ("成都凤凰山专业球场", "职业联赛", 104.08, 30.77, 104.08, 30.77, 106.55, 29.56, _make_curve_path(104.08, 30.77, 106.55, 29.56, 0.4), _make_rect_poly(104.08, 30.77), 58.0, 4120.0, 93.2, 420),
                    ("深圳大运体育中心", "体育演艺", 114.21, 22.69, 114.21, 22.69, 113.26, 23.13, _make_curve_path(114.21, 22.69, 113.26, 23.13, 0.3), _make_rect_poly(114.21, 22.69), 52.4, 4350.0, 91.5, 430),
                    ("杭州奥体莲花碗", "体育演艺", 120.23, 30.23, 120.23, 30.23, 118.79, 32.06, _make_curve_path(120.23, 30.23, 118.79, 32.06, 0.4), _make_rect_poly(120.23, 30.23), 61.0, 4680.0, 95.0, 460),
                    ("广州天河电竞演艺馆", "电竞文旅", 113.32, 23.14, 113.32, 23.14, 114.30, 30.59, _make_curve_path(113.32, 23.14, 114.30, 30.59, -0.8), _make_rect_poly(113.32, 23.14), 48.6, 3920.0, 89.4, 390),
                    ("西安奥体丝路主场", "职业联赛", 109.02, 34.37, 109.02, 34.37, 116.39, 39.99, _make_curve_path(109.02, 34.37, 116.39, 39.99, 0.8), _make_rect_poly(109.02, 34.37), 45.2, 3360.0, 87.2, 360),
                    ("武汉光谷演艺综合体", "文旅演艺", 114.42, 30.50, 114.42, 30.50, 121.49, 31.19, _make_curve_path(114.42, 30.50, 121.49, 31.19, 0.6), _make_rect_poly(114.42, 30.50), 43.8, 3210.0, 86.0, 345),
                    ("重庆龙兴足球公园", "职业联赛", 106.79, 29.71, 106.79, 29.71, 104.08, 30.77, _make_curve_path(106.79, 29.71, 104.08, 30.77, 0.4), _make_rect_poly(106.79, 29.71), 46.5, 3490.0, 88.5, 370),
                    ("长沙马栏山文创演播", "文创直播", 113.03, 28.23, 113.03, 28.23, 113.32, 23.14, _make_curve_path(113.03, 28.23, 113.32, 23.14, 0.6), _make_rect_poly(113.03, 28.23), 49.1, 4180.0, 92.6, 400),
                ],
            ),
            (
                "st_hosp_const_geo",
                ["name", "sector", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "visits_k", "beds_occ", "progress_pct", "height_m"],
                [
                    ("北京协和医联总院", "hospital", 116.41, 39.91, 116.41, 39.91, 117.20, 39.13, _make_curve_path(116.41, 39.91, 117.20, 39.13, 0.3), _make_rect_poly(116.41, 39.91), 42.8, 94.2, 92.0, 440),
                    ("上海瑞金智慧院区", "hospital", 121.46, 31.21, 121.46, 31.21, 120.62, 31.30, _make_curve_path(121.46, 31.21, 120.62, 31.30, 0.2), _make_rect_poly(121.46, 31.21), 45.6, 95.8, 94.5, 460),
                    ("成都华西区域医疗中心", "hospital", 104.06, 30.64, 104.06, 30.64, 106.55, 29.56, _make_curve_path(104.06, 30.64, 106.55, 29.56, 0.4), _make_rect_poly(104.06, 30.64), 48.2, 96.1, 91.0, 475),
                    ("武汉同济急诊医学港", "hospital", 114.26, 30.58, 114.26, 30.58, 113.62, 34.75, _make_curve_path(114.26, 30.58, 113.62, 34.75, 0.6), _make_rect_poly(114.26, 30.58), 39.4, 91.5, 89.2, 410),
                    ("广州中山医联枢纽", "hospital", 113.29, 23.13, 113.29, 23.13, 114.06, 22.54, _make_curve_path(113.29, 23.13, 114.06, 22.54, -0.2), _make_rect_poly(113.29, 23.13), 41.0, 93.0, 90.5, 425),
                    ("雄安城际枢纽BIM标段", "construction", 115.98, 39.03, 115.98, 39.03, 116.41, 39.91, _make_curve_path(115.98, 39.03, 116.41, 39.91, 0.3), _make_rect_poly(115.98, 39.03), 31.5, 86.0, 84.6, 490),
                    ("上海北外滩超高层BIM", "construction", 121.50, 31.25, 121.50, 31.25, 120.15, 30.28, _make_curve_path(121.50, 31.25, 120.15, 30.28, 0.3), _make_rect_poly(121.50, 31.25), 34.2, 88.4, 79.2, 540),
                    ("深圳前海国际金融塔", "construction", 113.89, 22.52, 113.89, 22.52, 113.29, 23.13, _make_curve_path(113.89, 22.52, 113.29, 23.13, 0.2), _make_rect_poly(113.89, 22.52), 36.8, 90.1, 88.4, 515),
                    ("杭州西站云城综合体", "construction", 119.99, 30.29, 119.99, 30.29, 121.50, 31.25, _make_curve_path(119.99, 30.29, 121.50, 31.25, 0.3), _make_rect_poly(119.99, 30.29), 29.6, 84.5, 91.8, 430),
                    ("南京江北地下空间BIM", "construction", 118.72, 32.11, 118.72, 32.11, 121.46, 31.21, _make_curve_path(118.72, 32.11, 121.46, 31.21, 0.4), _make_rect_poly(118.72, 32.11), 28.4, 82.0, 76.5, 395),
                ],
            ),
            (
                "st_edu_geo",
                ["name", "campus_zone", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "students_k", "research_w", "employ_pct", "height_m"],
                [
                    ("北京海淀高教智算圈", "京津冀", 116.32, 39.99, 116.32, 39.99, 121.47, 31.23, _make_curve_path(116.32, 39.99, 121.47, 31.23, 1.0), _make_rect_poly(116.32, 39.99), 58.6, 6420.0, 96.8, 480),
                    ("上海杨浦复交科教港", "长三角", 121.50, 31.30, 121.50, 31.30, 114.06, 22.54, _make_curve_path(121.50, 31.30, 114.06, 22.54, 0.9), _make_rect_poly(121.50, 31.30), 52.4, 5980.0, 96.2, 460),
                    ("杭州紫金港创新校区", "长三角", 120.08, 30.30, 120.08, 30.30, 121.50, 31.30, _make_curve_path(120.08, 30.30, 121.50, 31.30, 0.3), _make_rect_poly(120.08, 30.30), 49.2, 5650.0, 95.6, 445),
                    ("南京仙林科教大学城", "长三角", 118.92, 32.11, 118.92, 32.11, 120.08, 30.30, _make_curve_path(118.92, 32.11, 120.08, 30.30, 0.4), _make_rect_poly(118.92, 32.11), 44.8, 4720.0, 94.5, 410),
                    ("武汉珞珈光谷大学城", "华中", 114.36, 30.54, 114.36, 30.54, 113.26, 23.13, _make_curve_path(114.36, 30.54, 113.26, 23.13, -0.7), _make_rect_poly(114.36, 30.54), 61.2, 5120.0, 94.1, 435),
                    ("西安西部科技创新港", "西北", 108.65, 34.25, 108.65, 34.25, 116.32, 39.99, _make_curve_path(108.65, 34.25, 116.32, 39.99, 0.8), _make_rect_poly(108.65, 34.25), 43.5, 4480.0, 93.8, 395),
                    ("成都清水河电子高教区", "西南", 103.93, 30.75, 103.93, 30.75, 114.06, 22.54, _make_curve_path(103.93, 30.75, 114.06, 22.54, 1.1), _make_rect_poly(103.93, 30.75), 46.0, 4610.0, 94.4, 405),
                    ("深圳西丽湖国际科教城", "粤港澳", 113.97, 22.59, 113.97, 22.59, 121.50, 31.30, _make_curve_path(113.97, 22.59, 121.50, 31.30, 0.8), _make_rect_poly(113.97, 22.59), 38.4, 5240.0, 96.5, 440),
                    ("合肥科教大科学装置区", "长三角", 117.26, 31.84, 117.26, 31.84, 121.50, 31.30, _make_curve_path(117.26, 31.84, 121.50, 31.30, 0.4), _make_rect_poly(117.26, 31.84), 39.6, 4890.0, 95.1, 420),
                    ("哈尔滨工科国防智造院", "东北", 126.63, 45.74, 126.63, 45.74, 116.32, 39.99, _make_curve_path(126.63, 45.74, 116.32, 39.99, 1.0), _make_rect_poly(126.63, 45.74), 36.2, 4320.0, 94.8, 385),
                ],
            ),
        ]

        for tbl, cols, data_rows in geo_tables:
            col_ddl = ", ".join(
                f"{c} {'TEXT' if c in ('name','region','domain','station_group','corridor_type','hub_role','venue_type','sector','campus_zone','path_json','polygon_json') else 'REAL'}"
                for c in cols
            )
            conn.execute(f"CREATE TABLE IF NOT EXISTS {tbl} (id INTEGER PRIMARY KEY AUTOINCREMENT, {col_ddl})")
            if conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0] == 0:
                ph = ",".join("?" for _ in cols)
                conn.executemany(f"INSERT INTO {tbl} ({','.join(cols)}) VALUES ({ph})", data_rows)

        # 8 张行业专属多粒度时间序列表（每表 90 行：hour/day/month/year，均支持拖拽右键回写）
        ts_tables: list[tuple[str, list[tuple[str, float, float, float]], float]] = [
            ("st_ts_general", [("revenue_w", 680.0, 145.0, 0.1), ("target_w", 650.0, 95.0, 0.3), ("profit_w", 168.0, 42.0, 0.5), ("orders_k", 38.0, 9.5, 0.2), ("avg_price", 182.0, 24.0, 0.9)], 0.5),
            ("st_ts_energy_ops", [("load_mw", 520.0, 130.0, 0.0), ("pv_mw", 165.0, 115.0, -0.4), ("wind_mw", 142.0, 58.0, 1.2), ("storage_mw", 75.0, 48.0, 2.0), ("plan_mw", 510.0, 110.0, 0.15), ("price_yuan", 0.68, 0.32, 0.3)], 1.1),
            ("st_ts_antarctic", [("wind_kw", 285.0, 92.0, 0.4), ("pv_kw", 130.0, 88.0, -0.3), ("hydro_kw", 110.0, 42.0, 1.5), ("diesel_kw", 85.0, 45.0, 2.5), ("load_kw", 460.0, 75.0, 0.2), ("temp_c", -24.0, 9.5, 0.8)], 2.2),
            ("st_ts_traffic", [("metro_w", 46.0, 21.0, 0.0), ("bus_w", 28.0, 11.0, 0.3), ("ridehail_w", 19.0, 8.5, 0.6), ("total_w", 93.0, 36.0, 0.1), ("congest_idx", 2.35, 0.95, 0.2)], 0.8),
            ("st_ts_telecom", [("g5_tb", 420.0, 115.0, 0.1), ("broadband_tb", 360.0, 85.0, 0.4), ("compute_tb", 290.0, 74.0, 0.8), ("plan_tb", 410.0, 95.0, 0.2), ("latency_ms", 14.5, 4.2, 1.6)], 1.7),
            ("st_ts_sports_ent", [("ticket_w", 320.0, 98.0, 0.2), ("live_dau_w", 480.0, 155.0, 0.5), ("social_heat", 82.0, 16.0, 0.7), ("plan_w", 310.0, 78.0, 0.3), ("heart_bpm", 148.0, 26.0, 1.1)], 2.5),
            ("st_ts_hosp_const", [("er_visits", 145.0, 48.0, 0.1), ("clinic_visits", 620.0, 220.0, -0.2), ("surgery_cnt", 58.0, 22.0, 0.4), ("bim_prog", 76.5, 11.5, 0.9), ("pm10_ug", 44.0, 18.0, 1.4)], 1.9),
            ("st_ts_edu", [("mooc_k", 185.0, 68.0, 0.2), ("lab_k", 64.0, 26.0, -0.1), ("lib_k", 92.0, 34.0, 0.5), ("plan_k", 180.0, 52.0, 0.25), ("finish_pct", 88.2, 6.8, 1.0)], 3.1),
        ]

        for tbl, cdefs, seed_off in ts_tables:
            cnames = [c[0] for c in cdefs]
            col_ddl = ", ".join(f"{c} REAL" for c in cnames)
            conn.execute(
                f"CREATE TABLE IF NOT EXISTS {tbl} ("
                f"id INTEGER PRIMARY KEY AUTOINCREMENT, ts_time TEXT NOT NULL, granularity TEXT NOT NULL, {col_ddl})"
            )
            if conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0] == 0:
                ph = ",".join("?" for _ in range(len(cnames) + 2))
                conn.executemany(
                    f"INSERT INTO {tbl} (ts_time, granularity, {','.join(cnames)}) VALUES ({ph})",
                    _build_ts_rows(cdefs, seed_off),
                )

        # 3) 多对象 × 多日期 24 小时曲线联动与双向存库专用表（6 对象 × 7 天 × 24h = 1008 行）
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS st_obj_catalog (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                obj_name TEXT NOT NULL,
                obj_type TEXT NOT NULL,
                region TEXT NOT NULL,
                rated_mw REAL NOT NULL,
                target_mw REAL NOT NULL,
                avg_load_mw REAL NOT NULL,
                load_rate_pct REAL NOT NULL,
                status TEXT NOT NULL
            )
            """
        )
        if conn.execute("SELECT COUNT(*) FROM st_obj_catalog").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO st_obj_catalog (obj_name, obj_type, region, rated_mw, target_mw, avg_load_mw, load_rate_pct, status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("#1主变(220kV)", "变电设备", "华北主网", 240.0, 185.0, 178.5, 74.4, "正常"),
                    ("#2主变(220kV)", "变电设备", "华北主网", 220.0, 165.0, 152.0, 69.1, "正常"),
                    ("东区光伏阵列", "新能源场站", "华东片区", 160.0, 110.0, 68.2, 42.6, "正常"),
                    ("西区风电机组", "新能源场站", "西北片区", 180.0, 125.0, 112.4, 62.4, "正常"),
                    ("储能电站A", "储能调节", "华中片区", 120.0, 90.0, 48.6, 40.5, "充放中"),
                    ("工业园总进线", "重点负荷", "华南片区", 200.0, 160.0, 156.8, 78.4, "重载预警"),
                ],
            )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS st_obj_daily_curves (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                obj_name TEXT NOT NULL,
                biz_date TEXT NOT NULL,
                ts_time TEXT NOT NULL,
                granularity TEXT NOT NULL,
                actual_mw REAL NOT NULL,
                plan_mw REAL NOT NULL,
                target_mw REAL NOT NULL,
                eff_pct REAL NOT NULL
            )
            """
        )
        if conn.execute("SELECT COUNT(*) FROM st_obj_daily_curves").fetchone()[0] == 0:
            days = [
                ("2026-11-28", 0.88), ("2026-11-29", 0.92), ("2026-11-30", 0.96),
                ("2026-12-01", 1.05), ("2026-12-02", 1.00), ("2026-12-03", 1.10), ("2026-12-04", 0.94),
            ]
            curve_rows: list[tuple[Any, ...]] = []
            for d_idx, (bdate, dfactor) in enumerate(days):
                for h in range(24):
                    ts_str = f"{bdate} {h:02d}:00"
                    # 6 个对象各具截然不同的波形特征，便于切换对象/日期时一眼辨识
                    profiles = [
                        ("#1主变(220kV)", 168 + 38 * math.sin((h - 7) * math.pi / 12.0) + 18 * math.sin((h - 16) * math.pi / 6.0), 185.0, 96.2 - 1.5 * math.cos(h * 0.25)),
                        ("#2主变(220kV)", 142 + 30 * math.sin((h - 8) * math.pi / 12.0) + 12 * math.cos(h * 0.4), 165.0, 95.4 - 1.8 * math.sin(h * 0.3)),
                        ("东区光伏阵列", max(0.0, 138 * math.sin((h - 6) * math.pi / 12.0)) if 6 <= h <= 18 else 0.0, 110.0, 94.5 if 7 <= h <= 17 else 78.0),
                        ("西区风电机组", 118 + 42 * math.cos((h - 2) * math.pi / 12.0) + 14 * math.sin(h * 0.5 + d_idx), 125.0, 92.8 + 2.4 * math.cos(h * 0.25)),
                        ("储能电站A", 52 + 44 * math.sin((h - 14) * math.pi / 8.0) - 22 * math.cos((h - 3) * math.pi / 6.0), 90.0, 91.5 + 3.2 * math.sin(h * 0.35)),
                        ("工业园总进线", (174 + 16 * math.sin((h - 9) * math.pi / 10.0)) if 8 <= h <= 20 else (102 + 10 * math.cos(h * 0.4)), 160.0, 93.6 - 2.1 * math.sin(h * 0.3)),
                    ]
                    for oname, raw_act, tgt, eff in profiles:
                        act = round(max(0.0, raw_act * dfactor), 1)
                        pln = round(max(0.0, (raw_act * 0.96 + 4.0) * dfactor), 1)
                        curve_rows.append((oname, bdate, ts_str, "day", act, pln, round(tgt, 1), round(eff, 1)))
            conn.executemany(
                "INSERT INTO st_obj_daily_curves (obj_name, biz_date, ts_time, granularity, actual_mw, plan_mw, target_mw, eff_pct) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                curve_rows,
            )

        conn.commit()
    finally:
        conn.close()
    return str(db_path)


# ======================== 2. 4 种差异化大屏构造工厂 ========================

def _dash_shell(bg: str, widgets: list[dict[str, Any]], interactions: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    cfg: dict[str, Any] = {
        "seedVersion": V19_SCREENS_SEED_VER,
        "canvas": {
            "width": 1280,
            "height": 720,
            "bg": bg,
            "bgColor": bg,
            "theme": "scifi",
            "gridSize": 10,
            "layoutMode": "free",
            "refreshSec": 0,
            "mobileResponsive": True,
        },
        "widgets": widgets,
    }
    if interactions:
        cfg["interactions"] = interactions
    return cfg


def _w_child(
    wid: str,
    wtype: str,
    title: str,
    x: int,
    y: int,
    w: int,
    h: int,
    parent_id: str,
    parent_tab: str = "default",
    dc: dict[str, Any] | None = None,
    st: dict[str, Any] | None = None,
    z: int = 4,
) -> dict[str, Any]:
    item = _w(wid, wtype, title, x, y, w, h, dc or {}, st or {}, z)
    item["parentId"] = parent_id
    item["parentTab"] = parent_tab
    return item


def _build_deck3d_screen(s: dict[str, Any], variant: int = 0) -> dict[str, Any]:
    """套型 A：Deck.gl 3D 空间态势舱（3 种差异化空间骨架 + 科技装饰 + 表格单元格实时联动回显）。"""
    geo_ds = s["geo_ds"]
    val1, val2 = s["geo_v1"], s["geo_v2"]
    m1_type, m1_title, m1_scheme = s["deck1"]
    m2_type, m2_title, m2_scheme = s["deck2"]
    extra_geo_style = dict(s.get("geo_view") or {})
    bm1 = s.get("bm_a1", "osm_carto_dark")
    bm2 = s.get("bm_a2", "offline_vector")
    v = variant % 3

    def _geo_dc(gt: str, vf: str) -> dict[str, Any]:
        if gt == "geo_arc_3d":
            return {"datasetCode": geo_ds, "srcLonField": "src_lon", "srcLatField": "src_lat", "dstLonField": "dst_lon", "dstLatField": "dst_lat", "valueField": vf, "nameField": "name"}
        if gt == "geo_path_line":
            return {"datasetCode": geo_ds, "geoField": "path_json", "valueField": vf, "nameField": "name"}
        if gt == "geo_polygon_3d":
            return {"datasetCode": geo_ds, "geoField": "polygon_json", "heightField": "height_m", "valueField": vf, "nameField": "name"}
        return {"datasetCode": geo_ds, "lonField": "lon", "latField": "lat", "valueField": vf, "nameField": "name"}

    kpis = s["kpis_a"]
    aux_chart = s["aux_a"]
    interactions = [
        {
            "id": "ix_a_tbl_echo",
            "enabled": True,
            "sourceId": "tb_geo",
            "signal": "onCellClick",
            "targetId": "w_a_echo",
            "slot": "set_widget_value",
            "params": {"value": "已定位 {{event.row.name}} · {{event.colKey}}={{event.value}}"},
        },
    ]

    if v == 0:
        # 变体 0：巨幅左主 3D 图 + 右侧上下双辅图 + 顶部流光标题底座与脉冲徽标
        widgets = [
            _w("d_tbar", "decoration", "标题底座", 14, 6, 910, 44, {}, {"decoKind": "title_bar", "color": s["accent"], "accentColor": s["accent2"], "text": s["title_a"], "fontSize": 17}, 1),
            _w("d_pulse", "decoration", "实时脉冲", 932, 10, 152, 36, {}, {"decoKind": "corner_pulse", "color": s["accent2"], "text": "3D 空间在线"}, 2),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("k1", "kpi", kpis[0][0], 14, 56, 224, 68, {"datasetCode": kpis[0][1], "valueField": kpis[0][2]}, {"agg": kpis[0][3], "unit": kpis[0][4], "accentColor": s["accent"]}),
            _w("k2", "kpi", kpis[1][0], 246, 56, 224, 68, {"datasetCode": kpis[1][1], "valueField": kpis[1][2]}, {"agg": kpis[1][3], "unit": kpis[1][4], "accentColor": s["accent2"]}),
            _w("k3", "kpi", kpis[2][0], 478, 56, 224, 68, {"datasetCode": kpis[2][1], "valueField": kpis[2][2]}, {"agg": kpis[2][3], "unit": kpis[2][4], "accentColor": s["accent"]}),
            _w("w_a_echo", "ctrl_label", "空间点选回显", 710, 56, 556, 68, {}, {"valueMode": "signal", "defaultText": "点击底部空间台账任意单元格可实时高亮并定位详情", "accentColor": s["accent"], "frame": "tech"}),
            _w("g1", m1_type, m1_title, 14, 132, 720, 384, _geo_dc(m1_type, val1), {"basemap": bm1, "pitch": 48, "extruded": True, "colorScheme": m1_scheme, **extra_geo_style}),
            _w("g2", m2_type, m2_title, 744, 132, 522, 188, _geo_dc(m2_type, val2), {"basemap": bm2, "pitch": 42, "extruded": True, "colorScheme": m2_scheme, **extra_geo_style}),
            _w("c_aux", aux_chart["type"], aux_chart["title"], 744, 328, 522, 188, aux_chart["dc"], aux_chart.get("st", {})),
            _w("tb_geo", "table", s["tbl_a_title"], 14, 524, 1252, 184, {"datasetCode": geo_ds, "columns": ["name", s["geo_cat"], val1, val2, "height_m"]}, {"frame": "tech"}),
        ]
    elif v == 1:
        # 变体 1：对称双 3D 舱 + 科技角框包边 + 底部三栏融合
        widgets = [
            _w("d_b1", "decoration", "科技角框左", 10, 132, 628, 352, {}, {"decoKind": "border_tech", "color": s["accent"], "accentColor": s["accent2"]}, 1),
            _w("d_b2", "decoration", "科技角框右", 642, 132, 628, 352, {}, {"decoKind": "border_tech", "color": s["accent2"], "accentColor": s["accent"]}, 1),
            _w("t_hdr", "title", s["title_a"], 14, 8, 1068, 40, {"text": s["title_a"]}, {"fontSize": 17, "frame": "tech"}),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("k1", "kpi", kpis[0][0], 14, 56, 304, 68, {"datasetCode": kpis[0][1], "valueField": kpis[0][2]}, {"agg": kpis[0][3], "unit": kpis[0][4], "accentColor": s["accent"]}),
            _w("k2", "kpi", kpis[1][0], 330, 56, 304, 68, {"datasetCode": kpis[1][1], "valueField": kpis[1][2]}, {"agg": kpis[1][3], "unit": kpis[1][4], "accentColor": s["accent2"]}),
            _w("k3", "kpi", kpis[2][0], 646, 56, 304, 68, {"datasetCode": kpis[2][1], "valueField": kpis[2][2]}, {"agg": kpis[2][3], "unit": kpis[2][4], "accentColor": s["accent"]}),
            _w("k4", "kpi", kpis[3][0], 962, 56, 304, 68, {"datasetCode": kpis[3][1], "valueField": kpis[3][2]}, {"agg": kpis[3][3], "unit": kpis[3][4], "accentColor": s["accent2"]}),
            _w("g1", m1_type, m1_title, 16, 138, 616, 340, _geo_dc(m1_type, val1), {"basemap": bm1, "pitch": 45, "extruded": True, "colorScheme": m1_scheme, **extra_geo_style}),
            _w("g2", m2_type, m2_title, 648, 138, 616, 340, _geo_dc(m2_type, val2), {"basemap": bm2, "pitch": 45, "extruded": True, "colorScheme": m2_scheme, **extra_geo_style}),
            _w("c_aux", aux_chart["type"], aux_chart["title"], 14, 492, 420, 216, aux_chart["dc"], aux_chart.get("st", {})),
            _w("w_a_echo", "ctrl_label", "点选联动回显", 444, 492, 822, 40, {}, {"valueMode": "signal", "defaultText": "点击下方台账单元格联动显示选中节点数据", "accentColor": s["accent2"], "frame": "tech"}),
            _w("tb_geo", "table", s["tbl_a_title"], 444, 538, 822, 170, {"datasetCode": geo_ds, "columns": ["name", s["geo_cat"], val1, val2, "height_m"]}, {}),
        ]
    else:
        # 变体 2：左侧 KPI 竖条 + 流光分割线 + 右侧上下双空间舱与分析台账
        widgets = [
            _w("t_hdr", "title", s["title_a"], 14, 8, 916, 40, {"text": s["title_a"]}, {"fontSize": 17, "frame": "tech"}),
            _w("d_pulse", "decoration", "态势徽标", 938, 10, 148, 36, {}, {"decoKind": "corner_pulse", "color": s["accent"], "text": "实时遥测"}, 2),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("d_div", "decoration", "流光分割", 14, 49, 1252, 12, {}, {"decoKind": "divider_flow", "color": s["accent"], "accentColor": s["accent2"]}, 2),
            _w("k1", "kpi", kpis[0][0], 14, 66, 250, 82, {"datasetCode": kpis[0][1], "valueField": kpis[0][2]}, {"agg": kpis[0][3], "unit": kpis[0][4], "accentColor": s["accent"]}),
            _w("k2", "kpi", kpis[1][0], 14, 156, 250, 82, {"datasetCode": kpis[1][1], "valueField": kpis[1][2]}, {"agg": kpis[1][3], "unit": kpis[1][4], "accentColor": s["accent2"]}),
            _w("k3", "kpi", kpis[2][0], 14, 246, 250, 82, {"datasetCode": kpis[2][1], "valueField": kpis[2][2]}, {"agg": kpis[2][3], "unit": kpis[2][4], "accentColor": s["accent"]}),
            _w("k4", "kpi", kpis[3][0], 14, 336, 250, 82, {"datasetCode": kpis[3][1], "valueField": kpis[3][2]}, {"agg": kpis[3][3], "unit": kpis[3][4], "accentColor": s["accent2"]}),
            _w("w_a_echo", "ctrl_label", "选中节点信息", 14, 426, 250, 74, {}, {"valueMode": "signal", "defaultText": "点击右侧台账单元格联动查看详情", "accentColor": s["accent"], "frame": "tech"}),
            _w("c_aux", aux_chart["type"], aux_chart["title"], 14, 508, 250, 200, aux_chart["dc"], aux_chart.get("st", {})),
            _w("g1", m1_type, m1_title, 274, 66, 492, 360, _geo_dc(m1_type, val1), {"basemap": bm1, "pitch": 46, "extruded": True, "colorScheme": m1_scheme, **extra_geo_style}),
            _w("g2", m2_type, m2_title, 774, 66, 492, 360, _geo_dc(m2_type, val2), {"basemap": bm2, "pitch": 46, "extruded": True, "colorScheme": m2_scheme, **extra_geo_style}),
            _w("tb_geo", "table", s["tbl_a_title"], 274, 434, 992, 274, {"datasetCode": geo_ds, "columns": ["name", s["geo_cat"], val1, val2, "height_m"]}, {"frame": "tech"}),
        ]

    return _dash_shell(s["bg_a"], widgets, interactions)


def _build_l7_analytics_screen(s: dict[str, Any], variant: int = 0) -> dict[str, Any]:
    """套型 B：AntV L7 空间态势 + 多维剖析舱（3 种差异化布局 + 发光边框/流光分割视觉增强）。"""
    geo_ds = s["geo_ds"]
    val1, val2 = s["geo_v1"], s["geo_v2"]
    l1_type, l1_title, l1_scheme = s["l7_1"]
    l2_type, l2_title, l2_scheme = s["l7_2"]
    extra_geo_style = dict(s.get("geo_view") or {})
    v = variant % 3

    def _l7_dc(gt: str, vf: str) -> dict[str, Any]:
        if gt == "l7_line_arc":
            return {"datasetCode": geo_ds, "srcLonField": "src_lon", "srcLatField": "src_lat", "dstLonField": "dst_lon", "dstLatField": "dst_lat", "valueField": vf, "nameField": "name"}
        if gt == "l7_line_path":
            return {"datasetCode": geo_ds, "geoField": "path_json", "valueField": vf, "nameField": "name"}
        if gt == "l7_polygon_3d":
            return {"datasetCode": geo_ds, "geoField": "polygon_json", "heightField": "height_m", "valueField": vf, "nameField": "name"}
        return {"datasetCode": geo_ds, "lonField": "lon", "latField": "lat", "valueField": vf, "nameField": "name"}

    b1, b2, b3 = s["aux_b"]
    if v == 0:
        # 变体 0：左巨幅 L7 主图 + 右双高阶图纵排 + 底部 L7 副图与第三图
        widgets = [
            _w("d_tbar", "decoration", "标题底座", 14, 6, 1068, 42, {}, {"decoKind": "title_bar", "color": s["accent"], "accentColor": s["accent2"], "text": s["title_b"], "fontSize": 17}, 1),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("l7_1", l1_type, l1_title, 14, 56, 750, 392, _l7_dc(l1_type, val1), {"basemap": "osm_carto_dark", "pitch": 42 if "3d" in l1_type or "arc" in l1_type else 0, "extruded": True, "colorScheme": l1_scheme, **extra_geo_style}),
            _w("ec_1", b1["type"], b1["title"], 774, 56, 492, 192, b1["dc"], b1.get("st", {})),
            _w("ec_2", b2["type"], b2["title"], 774, 256, 492, 192, b2["dc"], b2.get("st", {})),
            _w("d_div", "decoration", "流光分割", 14, 452, 1252, 10, {}, {"decoKind": "divider_flow", "color": s["accent2"], "accentColor": s["accent"]}, 2),
            _w("l7_2", l2_type, l2_title, 14, 466, 620, 242, _l7_dc(l2_type, val2), {"basemap": "osm_carto_light", "pitch": 36 if "3d" in l2_type or "arc" in l2_type else 0, "extruded": True, "colorScheme": l2_scheme, **extra_geo_style}),
            _w("ec_3", b3["type"], b3["title"], 644, 466, 622, 242, b3["dc"], b3.get("st", {})),
        ]
    elif v == 1:
        # 变体 1：中轴巨幅 L7 焦点图（发光边框）+ 左右对称侧翼高阶 ECharts
        widgets = [
            _w("t_hdr", "title", s["title_b"], 14, 8, 1068, 40, {"text": s["title_b"]}, {"fontSize": 17, "frame": "tech"}),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("d_glow", "decoration", "中轴发光框", 350, 52, 580, 412, {}, {"decoKind": "border_glow", "color": s["accent"], "accentColor": s["accent2"]}, 1),
            _w("ec_1", b1["type"], b1["title"], 14, 56, 326, 316, b1["dc"], b1.get("st", {})),
            _w("ec_2", b2["type"], b2["title"], 14, 382, 326, 326, b2["dc"], b2.get("st", {})),
            _w("l7_1", l1_type, l1_title, 356, 58, 568, 400, _l7_dc(l1_type, val1), {"basemap": "osm_carto_dark", "pitch": 42 if "3d" in l1_type or "arc" in l1_type else 0, "extruded": True, "colorScheme": l1_scheme, **extra_geo_style}),
            _w("l7_2", l2_type, l2_title, 356, 472, 568, 236, _l7_dc(l2_type, val2), {"basemap": "osm_carto_light", "pitch": 36 if "3d" in l2_type or "arc" in l2_type else 0, "extruded": True, "colorScheme": l2_scheme, **extra_geo_style}),
            _w("ec_3", b3["type"], b3["title"], 940, 56, 326, 652, b3["dc"], b3.get("st", {})),
        ]
    else:
        # 变体 2：上双 L7 + 脉冲徽标 + 下三高阶 ECharts
        widgets = [
            _w("t_hdr", "title", s["title_b"], 14, 8, 916, 40, {"text": s["title_b"]}, {"fontSize": 17, "frame": "tech"}),
            _w("d_pulse", "decoration", "L7 脉冲", 938, 10, 148, 36, {}, {"decoKind": "corner_pulse", "color": s["accent2"], "text": "时空多维剖析"}, 2),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("l7_1", l1_type, l1_title, 14, 56, 620, 382, _l7_dc(l1_type, val1), {"basemap": "osm_carto_dark", "pitch": 40 if "3d" in l1_type or "arc" in l1_type else 0, "extruded": True, "colorScheme": l1_scheme, **extra_geo_style}),
            _w("l7_2", l2_type, l2_title, 646, 56, 620, 382, _l7_dc(l2_type, val2), {"basemap": "osm_carto_light", "pitch": 40 if "3d" in l2_type or "arc" in l2_type else 0, "extruded": True, "colorScheme": l2_scheme, **extra_geo_style}),
            _w("ec_1", b1["type"], b1["title"], 14, 448, 408, 260, b1["dc"], b1.get("st", {})),
            _w("ec_2", b2["type"], b2["title"], 434, 448, 412, 260, b2["dc"], b2.get("st", {})),
            _w("ec_3", b3["type"], b3["title"], 858, 448, 408, 260, b3["dc"], b3.get("st", {})),
        ]
    return _dash_shell(s["bg_b"], widgets)


def _build_ts_dispatch_screen(s: dict[str, Any], variant: int = 0) -> dict[str, Any]:
    """套型 C：时间序列多曲线调度/预测交互屏（2 种差异化布局 + 快捷时间范围 + 一键刷新交互）。"""
    ts_ds = s["ts_ds"]
    ts_tbl = s["ts_ds"]
    s1, s2, s3 = s["ts_main_series"]
    c1, c2, c3 = s["ts_combo_series"]
    kpis = s["kpis_c"]
    side_w = s["aux_c"]
    v = variant % 2

    main_y, main_h = (136, 296) if v == 0 else (110, 326)
    main_curve = _w(
        "ts_main",
        "ts_curve",
        s["ts_main_title"],
        14, main_y, 1252, main_h,
        {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"},
        {
            "granularity": "day",
            "displayMode": "area",
            "series": [
                {"field": s1[0], "title": s1[1], "seriesType": "smooth", "yAxisIndex": 0, "color": s["accent"], "lineWidth": 2.5, "lineStyle": "solid", "pointShape": "circle", "pointSize": 4, "pointColor": s["accent"], "areaFill": True, "stack": False, "editable": True},
                {"field": s2[0], "title": s2[1], "seriesType": "line", "yAxisIndex": 0, "color": "#F59E0B", "lineWidth": 2, "lineStyle": "dashed", "pointShape": "hollow", "pointSize": 3.5, "pointColor": "#F59E0B", "areaFill": False, "stack": False, "editable": True},
                {"field": s3[0], "title": s3[1], "seriesType": "step", "yAxisIndex": 1, "color": s["accent2"], "lineWidth": 2, "lineStyle": "solid", "pointShape": "diamond", "pointSize": 4, "pointColor": s["accent2"], "areaFill": False, "stack": False, "editable": False},
            ],
        },
    )
    main_curve["editConfig"] = {"enabled": True, "scope": "all", "dragCurve": True, "tableName": ts_tbl, "pkField": "id"}

    combo_x, combo_w, side_x, side_w_px = (14, 824, 850, 416) if v == 0 else (442, 824, 14, 416)
    combo_curve = _w(
        "ts_combo",
        "ts_curve",
        s["ts_combo_title"],
        combo_x, 444, combo_w, 264,
        {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"},
        {
            "granularity": "month",
            "displayMode": "combo",
            "series": [
                {"field": c1[0], "title": c1[1], "seriesType": "bar", "yAxisIndex": 0, "color": "#38BDF8", "lineWidth": 2, "lineStyle": "solid", "pointShape": "none", "pointSize": 0, "pointColor": "#38BDF8", "areaFill": False, "stack": True, "editable": False},
                {"field": c2[0], "title": c2[1], "seriesType": "bar", "yAxisIndex": 0, "color": "#34D399", "lineWidth": 2, "lineStyle": "solid", "pointShape": "none", "pointSize": 0, "pointColor": "#34D399", "areaFill": False, "stack": True, "editable": False},
                {"field": c3[0], "title": c3[1], "seriesType": "smooth", "yAxisIndex": 0, "color": "#FACC15", "lineWidth": 2.4, "lineStyle": "solid", "pointShape": "square", "pointSize": 3.5, "pointColor": "#FACC15", "areaFill": False, "stack": False, "editable": False},
            ],
        },
    )
    combo_curve["editConfig"] = {"enabled": False}

    widgets = [
        _w("t_hdr", "title", s["title_c"], 14, 8, 760, 40, {"text": s["title_c"]}, {"fontSize": 17, "frame": "tech"}),
        _w("ts_dr", "ctrl_date_range", "时间范围", 784, 8, 300, 40, {}, {"defaultPreset": "today"}),
        _w("ts_btn_ref", "ctrl_button", "刷新曲线", 1094, 8, 172, 40, {}, {"text": "↻ 刷新双轴曲线", "variant": "primary"}),
    ]
    if v == 0:
        widgets.extend([
            _w("k1", "kpi", kpis[0][0], 14, 56, 304, 72, {"datasetCode": kpis[0][1], "valueField": kpis[0][2]}, {"agg": kpis[0][3], "unit": kpis[0][4], "accentColor": s["accent"]}),
            _w("k2", "kpi", kpis[1][0], 330, 56, 304, 72, {"datasetCode": kpis[1][1], "valueField": kpis[1][2]}, {"agg": kpis[1][3], "unit": kpis[1][4], "accentColor": s["accent2"]}),
            _w("k3", "kpi", kpis[2][0], 646, 56, 304, 72, {"datasetCode": kpis[2][1], "valueField": kpis[2][2]}, {"agg": kpis[2][3], "unit": kpis[2][4], "accentColor": s["accent"]}),
            _w("k4", "kpi", kpis[3][0], 962, 56, 304, 72, {"datasetCode": kpis[3][1], "valueField": kpis[3][2]}, {"agg": kpis[3][3], "unit": kpis[3][4], "accentColor": s["accent2"]}),
        ])
    else:
        widgets.extend([
            _w("d_div", "decoration", "流光分割", 14, 50, 1252, 10, {}, {"decoKind": "divider_flow", "color": s["accent"], "accentColor": s["accent2"]}, 2),
            _w("k1", "kpi", kpis[0][0], 14, 62, 304, 42, {"datasetCode": kpis[0][1], "valueField": kpis[0][2]}, {"agg": kpis[0][3], "unit": kpis[0][4], "accentColor": s["accent"]}),
            _w("k2", "kpi", kpis[1][0], 330, 62, 304, 42, {"datasetCode": kpis[1][1], "valueField": kpis[1][2]}, {"agg": kpis[1][3], "unit": kpis[1][4], "accentColor": s["accent2"]}),
            _w("k3", "kpi", kpis[2][0], 646, 62, 304, 42, {"datasetCode": kpis[2][1], "valueField": kpis[2][2]}, {"agg": kpis[2][3], "unit": kpis[2][4], "accentColor": s["accent"]}),
            _w("k4", "kpi", kpis[3][0], 962, 62, 304, 42, {"datasetCode": kpis[3][1], "valueField": kpis[3][2]}, {"agg": kpis[3][3], "unit": kpis[3][4], "accentColor": s["accent2"]}),
        ])
    widgets.extend([
        main_curve,
        combo_curve,
        _w("c_side", side_w["type"], side_w["title"], side_x, 444, side_w_px, 264, side_w["dc"], side_w.get("st", {})),
    ])
    interactions = [
        {"id": "ix_ts_ref1", "enabled": True, "sourceId": "ts_btn_ref", "signal": "onClick", "targetId": "ts_main", "slot": "refresh_widget", "params": {}},
        {"id": "ix_ts_ref2", "enabled": True, "sourceId": "ts_btn_ref", "signal": "onClick", "targetId": "ts_combo", "slot": "refresh_widget", "params": {}},
        {"id": "ix_ts_dr", "enabled": True, "sourceId": "ts_dr", "signal": "onChange", "targetId": "ts_main", "slot": "refresh_widget", "params": {}},
    ]
    return _dash_shell(s["bg_c"], widgets, interactions)


def _build_qt_control_screen(s: dict[str, Any], variant: int = 0) -> dict[str, Any]:
    """套型 D：交互式调控台 + 空间/时序融合舱（3 种完全不同的交互架构 + 模态弹窗闭环）。"""
    geo_ds = s["geo_ds"]
    ts_ds = s["ts_ds"]
    q_geo_type = s["qt_geo_type"]
    extra_geo_style = dict(s.get("geo_view") or {})
    s1, s2, _ = s["ts_main_series"]
    v = variant % 3

    if q_geo_type in ("geo_polygon_3d", "l7_polygon_3d"):
        q_geo_dc = {"datasetCode": geo_ds, "geoField": "polygon_json", "heightField": "height_m", "valueField": s["geo_v1"], "nameField": "name"}
    else:
        q_geo_dc = {"datasetCode": geo_ds, "lonField": "lon", "latField": "lat", "valueField": s["geo_v1"], "nameField": "name"}

    ts_st = {
        "granularity": "hour",
        "displayMode": "area",
        "series": [
            {"field": s1[0], "title": s1[1], "seriesType": "smooth", "yAxisIndex": 0, "color": s["accent"], "lineWidth": 2.4, "lineStyle": "solid", "pointShape": "circle", "pointSize": 3.5, "pointColor": s["accent"], "areaFill": True, "stack": False, "editable": True},
            {"field": s2[0], "title": s2[1], "seriesType": "line", "yAxisIndex": 0, "color": s["accent2"], "lineWidth": 2.0, "lineStyle": "dashed", "pointShape": "hollow", "pointSize": 3.0, "pointColor": s["accent2"], "areaFill": False, "stack": False, "editable": True},
        ],
    }

    # 共享模态弹窗组件（每个变体都可由按钮呼出并完成确认下发闭环）
    dlg_widgets = [
        _w("qt_dlg", "ctrl_dialog", f"{s['qt_btn_lbl']} · 确认弹窗", 390, 190, 500, 260, {}, {"width": 500, "height": 260}, 30),
        _w_child("qt_dlg_lbl", "ctrl_label", "参数预览", 14, 14, 472, 68, "qt_dlg", "default", {}, {"valueMode": "expr", "template": f"{s['qt_select_lbl']}={{vars.qt_mode_v}} | {s['qt_slider_lbl']}={{vars.qt_set_v}}%", "accentColor": s["accent"]}, 31),
        _w_child("qt_dlg_note", "ctrl_input", "执行备注", 14, 92, 472, 38, "qt_dlg", "default", {}, {"label": "备注", "placeholder": "输入操作说明...", "defaultValue": "常规调度下发"}, 31),
        _w_child("qt_dlg_ok", "ctrl_button", "确认执行", 14, 150, 228, 38, "qt_dlg", "default", {}, {"text": "✓ 确认下发并关闭", "variant": "primary"}, 31),
        _w_child("qt_dlg_cancel", "ctrl_button", "取消", 258, 150, 228, 38, "qt_dlg", "default", {}, {"text": "取消关闭", "variant": "default"}, 31),
    ]

    if v == 0:
        # 变体 0：左侧分组框调控区 + 状态灯/数码管 + 右侧空间地图与可拖拽曲线
        qt_ts_w = _w("qt_ts", "ts_curve", s["qt_ts_title"], 352, 410, 914, 298, {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"}, ts_st)
        qt_ts_w["editConfig"] = {"enabled": True, "scope": "all", "dragCurve": True, "tableName": ts_ds, "pkField": "id"}
        widgets = [
            _w("d_b1", "decoration", "角框", 10, 52, 334, 660, {}, {"decoKind": "border_tech", "color": s["accent"], "accentColor": s["accent2"]}, 1),
            _w("t_hdr", "title", s["title_d"], 14, 8, 1068, 40, {"text": s["title_d"]}, {"fontSize": 17, "frame": "tech"}),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("qt_grp", "ctrl_group_box", "参数与遥控操作", 14, 56, 326, 250, {}, {"collapsible": True, "frame": "tech"}, 2),
            _w_child("qt_mode", "ctrl_select", s["qt_select_lbl"], 8, 8, 308, 38, "qt_grp", "default", {}, {"label": s["qt_select_lbl"], "options": s["qt_options"], "defaultValue": s["qt_options"][0]}),
            _w_child("qt_slider", "ctrl_slider", s["qt_slider_lbl"], 8, 54, 308, 44, "qt_grp", "default", {}, {"label": s["qt_slider_lbl"], "min": 0, "max": 100, "step": 1, "defaultValue": 72, "unit": "%"}),
            _w_child("qt_switch", "ctrl_switch", s["qt_switch_lbl"], 8, 106, 150, 38, "qt_grp", "default", {}, {"label": s["qt_switch_lbl"], "defaultValue": True}),
            _w_child("qt_btn", "ctrl_button", s["qt_btn_lbl"], 166, 106, 150, 38, "qt_grp", "default", {}, {"text": s["qt_btn_lbl"], "variant": "primary"}),
            _w_child("qt_btn_dlg", "ctrl_button", "打开弹窗", 8, 154, 308, 38, "qt_grp", "default", {}, {"text": "❏ 受控确认弹窗", "variant": "warn"}),
            _w("qt_lcd", "ctrl_lcd", s["qt_lcd_lbl"], 14, 314, 326, 80, {}, {"valueMode": "signal", "defaultValue": "72.0", "unit": "%", "decimals": 1, "color": s["accent"], "frame": "tech"}),
            _w("qt_led", "ctrl_led", "联锁状态灯", 14, 402, 326, 54, {}, {"label": "运行联锁", "status": "ok", "blink": False, "frame": "tech"}),
            _w("qt_prog", "ctrl_progress_bar", s["qt_prog_lbl"], 14, 464, 326, 58, {"datasetCode": s["aux_d"]["ds"], "valueField": s["aux_d"]["vf"]}, {"label": s["qt_prog_lbl"], "valueMode": "db", "min": 0, "max": 100, "warnVal": 80, "dangerVal": 92, "defaultValue": 72, "unit": "%"}),
            _w("qt_log", "ctrl_log", "指令与联动日志", 14, 530, 326, 178, {}, {"maxLines": 40, "frame": "tech"}),
            _w("qt_geo", q_geo_type, s["qt_geo_title"], 352, 56, 914, 344, q_geo_dc, {"basemap": "osm_carto_dark", "pitch": 35 if "3d" in q_geo_type else 0, "extruded": True, "colorScheme": s["qt_scheme"], **extra_geo_style}),
            qt_ts_w,
            *dlg_widgets,
        ]
    elif v == 1:
        # 变体 1：顶部水平弹性控制条 + 下方左右可拖拽分割容器（左图+日志 / 右曲线+负荷条）
        qt_ts_w = _w_child("qt_ts", "ts_curve", s["qt_ts_title"], 8, 8, 560, 380, "qt_split", "pane_b", {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"}, ts_st)
        qt_ts_w["editConfig"] = {"enabled": True, "scope": "all", "dragCurve": True, "tableName": ts_ds, "pkField": "id"}
        widgets = [
            _w("t_hdr", "title", s["title_d"], 14, 8, 1068, 40, {"text": s["title_d"]}, {"fontSize": 17, "frame": "tech"}),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("qt_bar", "ctrl_layout_box", "顶部调控条", 14, 56, 1252, 58, {}, {"direction": "row", "gap": 8}, 2),
            _w_child("qt_mode", "ctrl_select", s["qt_select_lbl"], 0, 0, 210, 44, "qt_bar", "default", {}, {"label": s["qt_select_lbl"], "options": s["qt_options"], "defaultValue": s["qt_options"][0]}),
            _w_child("qt_slider", "ctrl_spinbox", s["qt_slider_lbl"], 0, 0, 200, 44, "qt_bar", "default", {}, {"label": s["qt_slider_lbl"], "min": 0, "max": 100, "step": 5, "defaultValue": 72, "unit": "%"}),
            _w_child("qt_switch", "ctrl_switch", s["qt_switch_lbl"], 0, 0, 150, 44, "qt_bar", "default", {}, {"label": s["qt_switch_lbl"], "defaultValue": True}),
            _w_child("qt_led", "ctrl_led", "联锁状态", 0, 0, 170, 44, "qt_bar", "default", {}, {"label": "联锁", "status": "ok", "blink": False}),
            _w_child("qt_btn", "ctrl_button", s["qt_btn_lbl"], 0, 0, 140, 44, "qt_bar", "default", {}, {"text": s["qt_btn_lbl"], "variant": "primary"}),
            _w_child("qt_btn_dlg", "ctrl_button", "确认弹窗", 0, 0, 150, 44, "qt_bar", "default", {}, {"text": "❏ 遥控确认窗", "variant": "warn"}),
            _w("qt_split", "ctrl_splitter", "时空分屏区", 14, 122, 1252, 586, {}, {"orientation": "horizontal", "splitRatio": 48}, 2),
            _w_child("qt_geo", q_geo_type, s["qt_geo_title"], 8, 8, 574, 370, "qt_split", "pane_a", q_geo_dc, {"basemap": "osm_carto_dark", "pitch": 35 if "3d" in q_geo_type else 0, "extruded": True, "colorScheme": s["qt_scheme"], **extra_geo_style}),
            _w_child("qt_log", "ctrl_log", "指令与联动日志", 8, 386, 574, 186, "qt_split", "pane_a", {}, {"maxLines": 40, "frame": "tech"}),
            qt_ts_w,
            _w_child("qt_lcd", "ctrl_lcd", s["qt_lcd_lbl"], 8, 396, 260, 82, "qt_split", "pane_b", {}, {"valueMode": "signal", "defaultValue": "72.0", "unit": "%", "decimals": 1, "color": s["accent"], "frame": "tech"}),
            _w_child("qt_prog", "ctrl_progress_bar", s["qt_prog_lbl"], 276, 396, 354, 82, "qt_split", "pane_b", {"datasetCode": s["aux_d"]["ds"], "valueField": s["aux_d"]["vf"]}, {"label": s["qt_prog_lbl"], "valueMode": "db", "min": 0, "max": 100, "warnVal": 80, "dangerVal": 92, "defaultValue": 72, "unit": "%"}),
            *dlg_widgets,
        ]
    else:
        # 变体 2：左多级树 + 滚动遥测区 + 右侧多页签工作区（地图/曲线/日志三页签）
        qt_ts_w = _w_child("qt_ts", "ts_curve", s["qt_ts_title"], 10, 10, 892, 588, "qt_tabs_main", "tab_curve", {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"}, ts_st)
        qt_ts_w["editConfig"] = {"enabled": True, "scope": "all", "dragCurve": True, "tableName": ts_ds, "pkField": "id"}
        tree_nodes = [
            {"id": "root_all", "label": s["qt_select_lbl"], "value": s["qt_options"][0], "children": [
                {"id": f"opt_{i}", "label": opt, "value": opt} for i, opt in enumerate(s["qt_options"])
            ]}
        ]
        widgets = [
            _w("d_div", "decoration", "流光分割", 14, 49, 1252, 10, {}, {"decoKind": "divider_flow", "color": s["accent"], "accentColor": s["accent2"]}, 2),
            _w("t_hdr", "title", s["title_d"], 14, 8, 1068, 40, {"text": s["title_d"]}, {"fontSize": 17, "frame": "tech"}),
            _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
            _w("qt_mode", "ctrl_tree", s["qt_select_lbl"], 14, 62, 326, 210, {}, {"nodes": tree_nodes, "frame": "tech"}),
            _w("qt_scroll", "ctrl_scroll_area", "滚动调控面板", 14, 280, 326, 428, {}, {}, 2),
            _w_child("qt_slider", "ctrl_slider", s["qt_slider_lbl"], 8, 8, 304, 46, "qt_scroll", "default", {}, {"label": s["qt_slider_lbl"], "min": 0, "max": 100, "step": 1, "defaultValue": 72, "unit": "%"}),
            _w_child("qt_switch", "ctrl_switch", s["qt_switch_lbl"], 8, 62, 148, 38, "qt_scroll", "default", {}, {"label": s["qt_switch_lbl"], "defaultValue": True}),
            _w_child("qt_btn", "ctrl_button", s["qt_btn_lbl"], 164, 62, 148, 38, "qt_scroll", "default", {}, {"text": s["qt_btn_lbl"], "variant": "primary"}),
            _w_child("qt_btn_dlg", "ctrl_button", "确认弹窗", 8, 108, 304, 38, "qt_scroll", "default", {}, {"text": "❏ 打开遥控确认弹窗", "variant": "warn"}),
            _w_child("qt_lcd", "ctrl_lcd", s["qt_lcd_lbl"], 8, 154, 304, 80, "qt_scroll", "default", {}, {"valueMode": "signal", "defaultValue": "72.0", "unit": "%", "decimals": 1, "color": s["accent"], "frame": "tech"}),
            _w_child("qt_led", "ctrl_led", "状态灯", 8, 242, 304, 52, "qt_scroll", "default", {}, {"label": "运行联锁", "status": "ok", "blink": False, "frame": "tech"}),
            _w_child("qt_prog", "ctrl_progress_bar", s["qt_prog_lbl"], 8, 302, 304, 62, "qt_scroll", "default", {"datasetCode": s["aux_d"]["ds"], "valueField": s["aux_d"]["vf"]}, {"label": s["qt_prog_lbl"], "valueMode": "db", "min": 0, "max": 100, "warnVal": 80, "dangerVal": 92, "defaultValue": 72, "unit": "%"}),
            _w("qt_tabs_main", "ctrl_tab_container", "融合态势区", 352, 62, 914, 646, {}, {"frame": "tech", "activeTab": "tab_geo", "tabs": [{"key": "tab_geo", "label": "🌐 空间态势"}, {"key": "tab_curve", "label": "📈 可拖拽时序曲线"}, {"key": "tab_log", "label": "⌨ 指令回显终端"}]}, 2),
            _w_child("qt_geo", q_geo_type, s["qt_geo_title"], 10, 10, 892, 588, "qt_tabs_main", "tab_geo", q_geo_dc, {"basemap": "osm_carto_dark", "pitch": 35 if "3d" in q_geo_type else 0, "extruded": True, "colorScheme": s["qt_scheme"], **extra_geo_style}),
            qt_ts_w,
            _w_child("qt_log", "ctrl_log", "指令与联动日志", 10, 10, 892, 588, "qt_tabs_main", "tab_log", {}, {"maxLines": 50}),
            *dlg_widgets,
        ]

    mode_sig = "onNodeClick" if v == 2 else "onChange"
    interactions = [
        {"id": "ix_sld_var", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "slot": "set_var", "params": {"varName": "qt_set_v", "value": "{{event.value}}"}},
        {"id": "ix_sld_lcd", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "targetId": "qt_lcd", "slot": "set_widget_value", "params": {"value": "{{event.value}}"}},
        {"id": "ix_sld_prog", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "targetId": "qt_prog", "slot": "set_widget_value", "params": {"value": "{{event.value}}"}},
        {"id": "ix_sld_led_hi", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "85"}, "targetId": "qt_led", "slot": "set_widget_value", "params": {"value": "danger"}},
        {"id": "ix_sld_led_ok", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "85"}, "targetId": "qt_led", "slot": "set_widget_value", "params": {"value": "ok"}},
        {"id": "ix_sld_log", "enabled": True, "sourceId": "qt_slider", "signal": "onChange", "targetId": "qt_log", "slot": "set_widget_value", "params": {"level": "info", "value": f"{s['qt_slider_lbl']} 设定为 {{{{event.value}}}}%"}},
        {"id": "ix_sw_log", "enabled": True, "sourceId": "qt_switch", "signal": "onToggle", "targetId": "qt_log", "slot": "set_widget_value", "params": {"level": "info", "value": f"{s['qt_switch_lbl']} 状态切换 -> {{{{event.value}}}}"}},
        {"id": "ix_sel_var", "enabled": True, "sourceId": "qt_mode", "signal": mode_sig, "slot": "set_var", "params": {"varName": "qt_mode_v", "value": "{{event.value}}"}},
        {"id": "ix_sel_log", "enabled": True, "sourceId": "qt_mode", "signal": mode_sig, "targetId": "qt_log", "slot": "set_widget_value", "params": {"level": "info", "value": f"{s['qt_select_lbl']} 切换为 {{{{event.value}}}}"}},
        {"id": "ix_btn_ref", "enabled": True, "sourceId": "qt_btn", "signal": "onClick", "targetId": "qt_ts", "slot": "refresh_widget", "params": {}},
        {"id": "ix_btn_log", "enabled": True, "sourceId": "qt_btn", "signal": "onClick", "targetId": "qt_log", "slot": "set_widget_value", "params": {"level": "ok", "value": f"已执行 [{s['qt_btn_lbl']}] 并刷新态势曲线"}},
        {"id": "ix_open_dlg", "enabled": True, "sourceId": "qt_btn_dlg", "signal": "onClick", "targetId": "qt_dlg", "slot": "open_dialog", "params": {}},
        {"id": "ix_dlg_ok_log", "enabled": True, "sourceId": "qt_dlg_ok", "signal": "onClick", "targetId": "qt_log", "slot": "set_widget_value", "params": {"level": "ok", "value": "[确认弹窗下发] 已提交最新定值并刷新曲线"}},
        {"id": "ix_dlg_ok_ref", "enabled": True, "sourceId": "qt_dlg_ok", "signal": "onClick", "targetId": "qt_ts", "slot": "refresh_widget", "params": {}},
        {"id": "ix_dlg_ok_cls", "enabled": True, "sourceId": "qt_dlg_ok", "signal": "onClick", "targetId": "qt_dlg", "slot": "close_dialog", "params": {}},
        {"id": "ix_dlg_cancel", "enabled": True, "sourceId": "qt_dlg_cancel", "signal": "onClick", "targetId": "qt_dlg", "slot": "close_dialog", "params": {}},
    ]
    cfg = _dash_shell(s["bg_d"], widgets, interactions)
    cfg["vars"] = {"qt_mode_v": s["qt_options"][0], "qt_set_v": "72"}
    return cfg


# ======================== 3. 14 个应用案例差异化配置清单 ========================

SCENE_SPECS: list[dict[str, Any]] = [
    {
        "scene": "general",
        "codes": ("bi_v19_gen_geo3d", "bi_v19_gen_l7_heat", "bi_v19_gen_ts_plan", "bi_v19_gen_qt_cmd"),
        "names": ("全国经营网点3D立体柱与物流飞线舱", "AntV L7 消费热力峰峦与大区钻取屏", "经营预算与营收多粒度时序调度屏", "经营目标 Qt 交互式模拟推演台"),
        "title_a": "全国经营网点 3D 立体柱与干线物流 OD 飞线舱",
        "title_b": "AntV L7 消费热力峰峦与大区经营多维剖析屏",
        "title_c": "经营营收与预算目标多粒度时序拖拽调度屏",
        "title_d": "经营目标 Qt 交互式模拟推演与时空联动台",
        "bg_a": "#071122", "bg_b": "#0A1428", "bg_c": "#081726", "bg_d": "#091220",
        "accent": "#38BDF8", "accent2": "#F59E0B",
        "geo_ds": "st_geo_general_hubs", "geo_cat": "region", "geo_v1": "revenue_w", "geo_v2": "orders_cnt",
        "ts_ds": "st_ts_general",
        "deck1": ("geo_column_3d", "Deck.gl 区域营收 3D 立体柱", "cyan_blue"),
        "deck2": ("geo_arc_3d", "Deck.gl 干线物流 3D OD 飞线", "fire_heat"),
        "l7_1": ("l7_heatmap_3d", "AntV L7 经营热力 3D 峰峦图", "fire_heat"),
        "l7_2": ("l7_point_bubble", "AntV L7 枢纽订单呼吸气泡", "violet_gold"),
        "kpis_a": [("区域总营收", "region_summary", "total_amount", "sum", "元"), ("总订单量", "region_summary", "order_cnt", "sum", "单"), ("枢纽营收均值", "st_geo_general_hubs", "revenue_w", "avg", "万"), ("达成率均值", "kpi_monthly", "achieve_rate", "avg", "%")],
        "aux_a": {"type": "bar", "title": "大区营收对比", "dc": {"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}},
        "tbl_a_title": "全国经营枢纽空间台账",
        "aux_b": [
            {"type": "ec_sunburst", "title": "品类营收旭日图", "dc": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}},
            {"type": "ec_treemap", "title": "大区利润树图", "dc": {"datasetCode": "region_summary", "xField": "region", "yField": "total_profit"}},
            {"type": "ec_funnel", "title": "商机转化漏斗", "dc": {"datasetCode": "funnel_stage", "xField": "stage", "yField": "count"}},
        ],
        "ts_main_title": "营收实绩与预算目标双轴曲线（支持连续拖拽+右键保存）",
        "ts_combo_title": "营收/利润堆叠柱 + 订单规模趋势混合视图",
        "ts_main_series": [("revenue_w", "实绩营收(万)"), ("target_w", "预算目标(万)"), ("avg_price", "客单价(元)")],
        "ts_combo_series": [("revenue_w", "营收(万)"), ("profit_w", "利润(万)"), ("target_w", "目标线(万)")],
        "kpis_c": [("月度营收合计", "kpi_monthly", "revenue", "sum", "元"), ("预算目标合计", "kpi_monthly", "target", "sum", "元"), ("准时交付率", "kpi_monthly", "on_time_rate", "avg", "%"), ("新增客户数", "kpi_monthly", "new_customers", "sum", "家")],
        "aux_c": {"type": "pie", "title": "品类营收占比", "dc": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "全国经营节点 2D 态势分布", "qt_ts_title": "实时经营营收波动监测曲线", "qt_scheme": "cyan_blue",
        "qt_select_lbl": "经营区域视角", "qt_options": ["全国汇总", "华东大区", "华北大区", "华南大区"], "qt_slider_lbl": "目标达成率预设", "qt_switch_lbl": "自动预警推送", "qt_btn_lbl": "刷新推演", "qt_lcd_lbl": "当前达成率目标", "qt_prog_lbl": "全网准时交付率",
        "aux_d": {"ds": "kpi_monthly", "vf": "on_time_rate"},
    },
    {
        "scene": "power_grid",
        "codes": ("bi_v19_pg_uhv3d", "bi_v19_pg_l7_net", "bi_v19_pg_ts_disp", "bi_v19_pg_qt_agc"),
        "names": ("特高压输电走廊3D飞线与站点立体柱舱", "AntV L7 电网负荷3D柱与走廊轨迹屏", "电网日前日内负荷双轴时序拖拽调度屏", "AGC 有功无功 Qt 交互式调度仿真台"),
        "title_a": "特高压输电走廊 3D 飞线与变电站立体柱态势舱",
        "title_b": "AntV L7 电网负荷 3D 柱与输电走廊流光轨迹屏",
        "title_c": "主网日前/日内负荷与现货电价双轴拖拽调度屏",
        "title_d": "电网 AGC 有功/无功 Qt 交互式调度仿真控制台",
        "bg_a": "#05101F", "bg_b": "#081529", "bg_c": "#061322", "bg_d": "#07111F",
        "accent": "#00E5FF", "accent2": "#F59E0B",
        "geo_ds": "st_geo_energy_grid", "geo_cat": "domain", "geo_v1": "capacity_mw", "geo_v2": "flow_mw",
        "ts_ds": "st_ts_energy_ops",
        "deck1": ("geo_arc_3d", "Deck.gl 特高压跨区 3D 飞线走廊", "fire_heat"),
        "deck2": ("geo_column_3d", "Deck.gl 变电站装机容量 3D 柱", "cyan_blue"),
        "l7_1": ("l7_line_path", "AntV L7 输电主干网流光轨迹", "cyan_blue"),
        "l7_2": ("l7_point_3d", "AntV L7 能源节点 3D 立体柱", "load_rag"),
        "kpis_a": [("变电站有功合计", "energy_power_rt", "active_mw", "sum", "MW"), ("平均负载率", "energy_power_rt", "load_rate_pct", "avg", "%"), ("月度供电量", "energy_power_monthly", "supply_mwh", "sum", "MWh"), ("供电可靠率", "energy_power_monthly", "reliability_pct", "avg", "%")],
        "aux_a": {"type": "bar", "title": "各变电站有功负荷", "dc": {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "active_mw"}},
        "tbl_a_title": "特高压与能源节点空间遥测表",
        "aux_b": [
            {"type": "ec_radar", "title": "变电站健康多维雷达", "dc": {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct"}},
            {"type": "gauge", "title": "供电可靠率仪表", "dc": {"datasetCode": "energy_power_monthly", "valueField": "reliability_pct"}, "st": {"agg": "avg", "max": 100, "unit": "%"}},
            {"type": "line", "title": "月度线损率走势", "dc": {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "line_loss_pct"}},
        ],
        "ts_main_title": "主网负荷与现货电价双轴曲线（支持连续拖拽+右键回写）",
        "ts_combo_title": "光伏/风电新能源堆叠出力 + 系统负荷混合视图",
        "ts_main_series": [("load_mw", "系统负荷(MW)"), ("plan_mw", "调度计划(MW)"), ("price_yuan", "现货电价(元)")],
        "ts_combo_series": [("pv_mw", "光伏出力(MW)"), ("wind_mw", "风电出力(MW)"), ("load_mw", "总负荷(MW)")],
        "kpis_c": [("峰值负荷均值", "energy_power_monthly", "peak_load_mw", "avg", "MW"), ("电压合格率", "energy_power_monthly", "voltage_qual_pct", "avg", "%"), ("平均线损率", "energy_power_monthly", "line_loss_pct", "avg", "%"), ("站端功率因数", "energy_power_rt", "power_factor", "avg", "")],
        "aux_c": {"type": "table", "title": "变电站实时运行工况", "dc": {"datasetCode": "energy_power_rt", "columns": ["station_name", "voltage_kv", "active_mw", "load_rate_pct", "status"]}},
        "qt_geo_type": "geo_heatmap", "qt_geo_title": "电网负荷密度热力分布", "qt_ts_title": "AGC 有功出力实时跟踪曲线", "qt_scheme": "load_rag",
        "qt_select_lbl": "调度控制区", "qt_options": ["华北主网", "华东主网", "华中主网", "西北主网"], "qt_slider_lbl": "AGC 出力指令", "qt_switch_lbl": "AVC 自动调压", "qt_btn_lbl": "下发定值", "qt_lcd_lbl": "AGC 设定占比", "qt_prog_lbl": "主网平均负载率",
        "aux_d": {"ds": "energy_power_rt", "vf": "load_rate_pct"},
    },
    {
        "scene": "microgrid",
        "codes": ("bi_v19_mg_geo_hex", "bi_v19_mg_l7_flow", "bi_v19_mg_ts_ems", "bi_v19_mg_qt_ems"),
        "names": ("分布式风光储3D蜂窝六边形态势舱", "AntV L7 微网能量弧线与站点监控屏", "光储充多周期时序策略优化拖拽屏", "微电网离并网 Qt 交互式能量管理台"),
        "title_a": "分布式风光储 3D 六边形蜂窝与示范片区态势舱",
        "title_b": "AntV L7 微网能量流向弧线与站点呼吸监控屏",
        "title_c": "光储充多周期源网荷储时序策略拖拽优化屏",
        "title_d": "新能源微电网离/并网 Qt 交互式 EMS 调控台",
        "bg_a": "#051914", "bg_b": "#061C18", "bg_c": "#051612", "bg_d": "#071B16",
        "accent": "#10B981", "accent2": "#FACC15",
        "geo_ds": "st_geo_energy_grid", "geo_cat": "domain", "geo_v1": "capacity_mw", "geo_v2": "load_rate",
        "ts_ds": "st_ts_energy_ops",
        "deck1": ("geo_hex_3d", "Deck.gl 分布式装机 3D 六边形蜂窝", "emerald"),
        "deck2": ("geo_polygon_3d", "Deck.gl 微网片区 3D 白模", "cyan_blue"),
        "l7_1": ("l7_line_arc", "AntV L7 源网荷储能量流向弧线", "emerald"),
        "l7_2": ("l7_point_bubble", "AntV L7 微网站点出力呼吸气泡", "violet_gold"),
        "kpis_a": [("微网光伏出力", "energy_mg_rt", "pv_kw", "sum", "kW"), ("微网风电出力", "energy_mg_rt", "wind_kw", "sum", "kW"), ("平均储能SOC", "energy_mg_rt", "soc_pct", "avg", "%"), ("自发自用率", "energy_mg_rt", "self_use_pct", "avg", "%")],
        "aux_a": {"type": "bar", "title": "片区风光与负荷对比", "dc": {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "load_kw"}},
        "tbl_a_title": "微电网空间站点与片区明细",
        "aux_b": [
            {"type": "ec_liquid", "title": "储能系统平均 SOC", "dc": {"datasetCode": "energy_mg_rt", "valueField": "soc_pct"}, "st": {"agg": "avg", "max": 100}},
            {"type": "bar", "title": "24小时峰谷套利收益", "dc": {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "arbitrage_yuan"}},
            {"type": "line", "title": "24小时SOC充放曲线", "dc": {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "soc_pct"}},
        ],
        "ts_main_title": "微网储能充放计划与电价双轴曲线（可拖拽+右键保存）",
        "ts_combo_title": "光伏/风电绿电堆叠 + 储能调节混合视图",
        "ts_main_series": [("storage_mw", "储能调节(MW)"), ("plan_mw", "微网计划(MW)"), ("price_yuan", "分时电价(元)")],
        "ts_combo_series": [("pv_mw", "光伏(MW)"), ("wind_mw", "风电(MW)"), ("load_mw", "微网负荷(MW)")],
        "kpis_c": [("储能总出力", "energy_mg_rt", "storage_kw", "sum", "kW"), ("微网总负荷", "energy_mg_rt", "load_kw", "sum", "kW"), ("并网联络功率", "energy_mg_rt", "grid_tie_kw", "sum", "kW"), ("日均套利收益", "energy_mg_hourly", "arbitrage_yuan", "sum", "元")],
        "aux_c": {"type": "table", "title": "微网片区实时运行表", "dc": {"datasetCode": "energy_mg_rt", "columns": ["zone_name", "pv_kw", "soc_pct", "run_mode", "status"]}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "微电网分布式节点 2D 态势", "qt_ts_title": "微电网实时功率平衡曲线", "qt_scheme": "emerald",
        "qt_select_lbl": "微网运行模式", "qt_options": ["并网经济模式", "离网保电模式", "削峰填谷模式", "黑启动模式"], "qt_slider_lbl": "储能 SOC 保底阈值", "qt_switch_lbl": "并网开关合闸", "qt_btn_lbl": "下发EMS策略", "qt_lcd_lbl": "SOC 保护下限", "qt_prog_lbl": "当前微网平均SOC",
        "aux_d": {"ds": "energy_mg_rt", "vf": "soc_pct"},
    },
    {
        "scene": "city_energy",
        "codes": ("bi_v19_ce_geo_grid", "bi_v19_ce_l7_pipe", "bi_v19_ce_ts_vpp", "bi_v19_ce_qt_vpp"),
        "names": ("城市多能栅格3D矩阵与片区白模舱", "AntV L7 城市电热冷气管网轨迹屏", "城市VPP虚拟电厂多时段时序调峰屏", "城市能源互联网 Qt 削峰填谷控制舱"),
        "title_a": "城市能源互联网 3D 栅格矩阵与城区白模态势舱",
        "title_b": "AntV L7 城市多能管网流光轨迹与热力峰峦屏",
        "title_c": "城市虚拟电厂 VPP 多时段时序调峰拖拽调度屏",
        "title_d": "城市能源互联网 Qt 虚拟电厂削峰填谷控制舱",
        "bg_a": "#071226", "bg_b": "#0A152C", "bg_c": "#081428", "bg_d": "#091324",
        "accent": "#0EA5E9", "accent2": "#A855F7",
        "geo_ds": "st_geo_energy_grid", "geo_cat": "domain", "geo_v1": "flow_mw", "geo_v2": "carbon_t",
        "ts_ds": "st_ts_energy_ops",
        "deck1": ("geo_grid_3d", "Deck.gl 城市多能负荷 3D 栅格", "violet_gold"),
        "deck2": ("geo_polygon_3d", "Deck.gl 城区能源枢纽 3D 白模", "cyan_blue"),
        "l7_1": ("l7_line_path", "AntV L7 城市电热冷气管网轨迹", "violet_gold"),
        "l7_2": ("l7_heatmap_3d", "AntV L7 城区碳排密度 3D 热力", "fire_heat"),
        "kpis_a": [("城区总用电量", "energy_city_district", "elec_mwh", "sum", "MWh"), ("VPP 可调容量", "energy_city_district", "vpp_cap_mw", "sum", "MW"), ("充电桩总负荷", "energy_city_district", "ev_load_mw", "sum", "MW"), ("综合能效评分", "energy_city_district", "eff_score", "avg", "分")],
        "aux_a": {"type": "pie", "title": "城市多能结构占比", "dc": {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "supply_mwh"}},
        "tbl_a_title": "城市多能枢纽与碳效空间表",
        "aux_b": [
            {"type": "ec_polar", "title": "多能品种同比极坐标", "dc": {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "share_pct"}},
            {"type": "bar", "title": "各城区 VPP 聚合容量", "dc": {"datasetCode": "energy_city_district", "xField": "district", "yField": "vpp_cap_mw"}},
            {"type": "bar", "title": "各城区充电网负荷", "dc": {"datasetCode": "energy_city_district", "xField": "district", "yField": "ev_load_mw"}},
        ],
        "ts_main_title": "城市 VPP 削峰响应与实时电价双轴曲线（可拖拽+右键保存）",
        "ts_combo_title": "绿电光伏/风电堆叠 + 城市综合负荷混合视图",
        "ts_main_series": [("load_mw", "城市负荷(MW)"), ("plan_mw", "VPP削峰计划(MW)"), ("price_yuan", "需求响应电价(元)")],
        "ts_combo_series": [("pv_mw", "分布式光伏(MW)"), ("wind_mw", "区外风电(MW)"), ("storage_mw", "VPP储能(MW)")],
        "kpis_c": [("多能总供给", "energy_city_mix", "supply_mwh", "sum", "MWh"), ("城区供热总量", "energy_city_district", "heat_gj", "sum", "GJ"), ("城区供冷总量", "energy_city_district", "cool_mwh", "sum", "MWh"), ("城区碳排总量", "energy_city_district", "carbon_t", "sum", "t")],
        "aux_c": {"type": "table", "title": "城区多能互联网监测表", "dc": {"datasetCode": "energy_city_district", "columns": ["district", "elec_mwh", "vpp_cap_mw", "ev_load_mw", "eff_score"]}},
        "qt_geo_type": "geo_heatmap", "qt_geo_title": "城市负荷热力与 VPP 资源分布", "qt_ts_title": "VPP 实时削峰响应曲线", "qt_scheme": "violet_gold",
        "qt_select_lbl": "VPP 响应场景", "qt_options": ["午间光伏消纳", "晚高峰削峰", "极端高温保供", "常规经济运行"], "qt_slider_lbl": "VPP 邀约削峰比例", "qt_switch_lbl": "自动邀约广播", "qt_btn_lbl": "发起削峰响应", "qt_lcd_lbl": "削峰指令比例", "qt_prog_lbl": "城市综合能效分",
        "aux_d": {"ds": "energy_city_district", "vf": "eff_score"},
    },
    {
        "scene": "zero_carbon",
        "codes": ("bi_v19_zc_bim3d", "bi_v19_zc_l7_bld", "bi_v19_zc_ts_carb", "bi_v19_zc_qt_ctrl"),
        "names": ("零碳园区楼宇3D白模与碳汇空间舱", "AntV L7 园区3D建筑能耗体块屏", "园区绿电消纳与净碳排全周期时序屏", "零碳园区能碳 Qt 交互调控台"),
        "title_a": "多能互补零碳园区 3D 建筑白模与碳排立体柱舱",
        "title_b": "AntV L7 园区 3D 建筑体块与绿电呼吸气泡屏",
        "title_c": "园区绿电消纳与净碳排全周期多粒度时序调度屏",
        "title_d": "零碳园区能碳 Qt 交互式控碳与碳中和调控台",
        "bg_a": "#051916", "bg_b": "#061D19", "bg_c": "#051714", "bg_d": "#071B17",
        "accent": "#34D399", "accent2": "#38BDF8",
        "geo_ds": "st_geo_energy_grid", "geo_cat": "domain", "geo_v1": "carbon_t", "geo_v2": "capacity_mw",
        "ts_ds": "st_ts_energy_ops",
        "deck1": ("geo_polygon_3d", "Deck.gl 园区楼宇 3D 碳排白模", "emerald"),
        "deck2": ("geo_column_3d", "Deck.gl 园区光伏装机 3D 立体柱", "cyan_blue"),
        "l7_1": ("l7_polygon_3d", "AntV L7 园区 3D 建筑能耗体块", "emerald"),
        "l7_2": ("l7_point_bubble", "AntV L7 绿电消纳呼吸气泡", "cyan_blue"),
        "kpis_a": [("园区总绿电", "energy_zcp_monthly", "green_mwh", "sum", "MWh"), ("平均绿电占比", "energy_zcp_monthly", "green_ratio_pct", "avg", "%"), ("碳抵消总量", "energy_zcp_monthly", "offset_carbon_t", "sum", "t"), ("净碳排总量", "energy_zcp_monthly", "net_carbon_t", "sum", "t")],
        "aux_a": {"type": "bar", "title": "楼宇屋顶光伏发电排行", "dc": {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "pv_gen_mwh"}},
        "tbl_a_title": "零碳园区空间片区与碳汇台账",
        "aux_b": [
            {"type": "ec_treemap", "title": "楼宇总能耗树图", "dc": {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "total_use_mwh"}},
            {"type": "ec_radar", "title": "楼宇绿电占比雷达", "dc": {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "green_ratio_pct"}},
            {"type": "ec_liquid", "title": "月度零碳达成率", "dc": {"datasetCode": "energy_zcp_monthly", "valueField": "achieve_pct"}, "st": {"agg": "avg", "max": 100}},
        ],
        "ts_main_title": "园区降碳负荷与绿电计划双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "屋顶光伏/绿风堆叠 + 储能削峰混合视图",
        "ts_main_series": [("load_mw", "园区总荷(MW)"), ("plan_mw", "零碳基线(MW)"), ("price_yuan", "碳电综合价(元)")],
        "ts_combo_series": [("pv_mw", "屋顶光伏(MW)"), ("wind_mw", "绿电直供(MW)"), ("storage_mw", "储能调蓄(MW)")],
        "kpis_c": [("楼宇光伏总发电", "energy_zcp_buildings", "pv_gen_mwh", "sum", "MWh"), ("地源热泵出力", "energy_zcp_buildings", "heat_pump_mwh", "sum", "MWh"), ("冰蓄冷供冷量", "energy_zcp_buildings", "ice_cool_mwh", "sum", "MWh"), ("平均绿电率", "energy_zcp_buildings", "green_ratio_pct", "avg", "%")],
        "aux_c": {"type": "table", "title": "园区楼宇碳账单明细", "dc": {"datasetCode": "energy_zcp_buildings", "columns": ["building_name", "pv_gen_mwh", "green_ratio_pct", "net_carbon_t", "status"]}},
        "qt_geo_type": "l7_polygon_3d", "qt_geo_title": "园区楼宇 3D 碳排体块实时监测", "qt_ts_title": "园区绿电消纳实时曲线", "qt_scheme": "emerald",
        "qt_select_lbl": "园区控碳分区", "qt_options": ["全园区统筹", "算力中心区", "研发办公区", "智造厂房区"], "qt_slider_lbl": "绿电消纳目标", "qt_switch_lbl": "冰蓄冷自动投运", "qt_btn_lbl": "执行降碳调度", "qt_lcd_lbl": "目标绿电占比", "qt_prog_lbl": "当前月度零碳达成率",
        "aux_d": {"ds": "energy_zcp_monthly", "vf": "achieve_pct"},
    },
    {
        "scene": "antarctic_cluster",
        "codes": ("bi_v19_ac_geo_pole", "bi_v19_ac_l7_route", "bi_v19_ac_ts_polar", "bi_v19_ac_qt_remote"),
        "names": ("南极洲科考站集群3D空间与补给飞线舱", "AntV L7 南极科考航线轨迹与极地柱屏", "极昼极夜风光氢储全年多粒度时序屏", "南极无人站群 Qt 远程卫星测控台"),
        "title_a": "南极洲考察站集群 3D 立体柱与雪龙补给飞线舱",
        "title_b": "AntV L7 南极科考补给航线轨迹与站群 3D 出力屏",
        "title_c": "南极极昼/极夜风光氢储全周期多粒度时序调度屏",
        "title_d": "南极考察站集群 Qt 远程卫星遥测与保电控制台",
        "bg_a": "#041224", "bg_b": "#06162B", "bg_c": "#051426", "bg_d": "#041020",
        "accent": "#38BDF8", "accent2": "#A855F7",
        "geo_ds": "st_geo_antarctic", "geo_cat": "station_group", "geo_v1": "power_kw", "geo_v2": "clean_pct",
        "geo_view": {"centerLon": 92.0, "centerLat": -72.0, "zoom": 1.7},
        "bm_a1": "offline_vector", "bm_a2": "osm_carto_dark",
        "ts_ds": "st_ts_antarctic",
        "deck1": ("geo_arc_3d", "Deck.gl 南极站群 3D 补给与通信飞线", "cyan_blue"),
        "deck2": ("geo_column_3d", "Deck.gl 南极考察站发电出力 3D 柱", "violet_gold"),
        "l7_1": ("l7_line_path", "AntV L7 雪龙号极地补给航线流光", "cyan_blue"),
        "l7_2": ("l7_point_3d", "AntV L7 极地站群清洁能源占比柱", "emerald"),
        "kpis_a": [("站群风电总出力", "energy_antarctic_rt", "wind_kw", "sum", "kW"), ("站群总负荷", "energy_antarctic_rt", "load_kw", "sum", "kW"), ("平均电池SOC", "energy_antarctic_rt", "battery_soc_pct", "avg", "%"), ("清洁能源占比", "energy_antarctic_rt", "clean_ratio_pct", "avg", "%")],
        "aux_a": {"type": "bar", "title": "各考察站清洁能源占比", "dc": {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "clean_ratio_pct"}},
        "tbl_a_title": "南极考察站集群空间遥测明细",
        "aux_b": [
            {"type": "ec_polar", "title": "极昼极夜月度清洁占比", "dc": {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "clean_ratio_pct"}},
            {"type": "ec_radar", "title": "站群微网负荷多维雷达", "dc": {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "load_kw"}},
            {"type": "bar", "title": "月度节油量统计(吨)", "dc": {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "fuel_saved_t"}},
        ],
        "ts_main_title": "南极微网风电/负荷与极寒气温双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "极地风电/光伏/氢储堆叠 + 微网总负荷混合视图",
        "ts_main_series": [("load_kw", "微网负荷(kW)"), ("wind_kw", "极地风电(kW)"), ("temp_c", "极寒气温(℃)")],
        "ts_combo_series": [("wind_kw", "风电(kW)"), ("pv_kw", "极昼光伏(kW)"), ("hydro_kw", "氢储出力(kW)")],
        "kpis_c": [("年风电发电", "energy_antarctic_monthly", "wind_mwh", "sum", "MWh"), ("年光伏发电", "energy_antarctic_monthly", "pv_mwh", "sum", "MWh"), ("年节油总量", "energy_antarctic_monthly", "fuel_saved_t", "sum", "吨"), ("年均极地气温", "energy_antarctic_monthly", "temp_avg_c", "avg", "℃")],
        "aux_c": {"type": "table", "title": "南极各考察站实时工况", "dc": {"datasetCode": "energy_antarctic_rt", "columns": ["station_name", "ambient_temp_c", "wind_kw", "battery_soc_pct", "status"]}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "南极洲站群 2D 卫星测控分布", "qt_ts_title": "南极微网实时风电与负荷曲线", "qt_scheme": "cyan_blue",
        "qt_select_lbl": "目标考察站", "qt_options": ["全站群联控", "极地东岸A站", "南极某考察站", "内陆中继C站", "冰盖高寒D站"], "qt_slider_lbl": "氢储保电备用率", "qt_switch_lbl": "无人站自动防冻", "qt_btn_lbl": "卫星遥测巡检", "qt_lcd_lbl": "备用电量设定", "qt_prog_lbl": "站群平均电池SOC",
        "aux_d": {"ds": "energy_antarctic_rt", "vf": "battery_soc_pct"},
    },
    {
        "scene": "antarctic_qinling",
        "codes": ("bi_v19_aq_geo_site", "bi_v19_aq_l7_zone", "bi_v19_aq_ts_bal", "bi_v19_aq_qt_ems"),
        "names": ("南极单站微网功能区3D白模与风机舱", "AntV L7 单站建筑3D体块与余热热力屏", "南极单站风光氢储柴实时拖拽平衡屏", "极寒单站 Qt 独立微网联锁控制舱"),
        "title_a": "南极某考察站微网功能区 3D 白模与风机阵列态势舱",
        "title_b": "AntV L7 南极某考察站 3D 建筑体块与余热回收热力屏",
        "title_c": "南极某考察站风-光-氢-储-柴实时平衡拖拽调度屏",
        "title_d": "南极某考察站极寒微网 Qt 独立联锁控制与保电舱",
        "bg_a": "#051428", "bg_b": "#071830", "bg_c": "#051324", "bg_d": "#041122",
        "accent": "#22D3EE", "accent2": "#F59E0B",
        "geo_ds": "st_geo_antarctic", "geo_cat": "station_group", "geo_v1": "power_kw", "geo_v2": "clean_pct",
        "geo_view": {"centerLon": 163.72, "centerLat": -74.93, "zoom": 5.0},
        "bm_a1": "offline_vector", "bm_a2": "osm_carto_dark",
        "ts_ds": "st_ts_antarctic",
        "deck1": ("geo_polygon_3d", "Deck.gl 南极单站功能区 3D 白模", "cyan_blue"),
        "deck2": ("geo_point_2d", "Deck.gl 罗斯海站区设备 2D 点位", "emerald"),
        "l7_1": ("l7_polygon_3d", "AntV L7 南极单站 3D 舱体能耗模型", "cyan_blue"),
        "l7_2": ("l7_heatmap_3d", "AntV L7 站区余热与风光热力峰峦", "fire_heat"),
        "kpis_a": [("单站有功总出力", "energy_qinling_devices", "active_kw", "sum", "kW"), ("设备平均效率/SOC", "energy_qinling_devices", "soc_or_eff_pct", "avg", "%"), ("14日风电累计", "energy_qinling_daily", "wind_kwh", "sum", "kWh"), ("14日清洁占比", "energy_qinling_daily", "clean_pct", "avg", "%")],
        "aux_a": {"type": "bar", "title": "单站各子系统有功出力", "dc": {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "active_kw"}},
        "tbl_a_title": "南极某考察站与周边空间节点表",
        "aux_b": [
            {"type": "ec_liquid", "title": "单站清洁能源占比", "dc": {"datasetCode": "energy_qinling_daily", "valueField": "clean_pct"}, "st": {"agg": "avg", "max": 100}},
            {"type": "gauge", "title": "14日最低SOC水平", "dc": {"datasetCode": "energy_qinling_daily", "valueField": "min_soc_pct"}, "st": {"agg": "avg", "max": 100, "unit": "%"}},
            {"type": "bar", "title": "14日余热回收(kWh)", "dc": {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "waste_heat_kwh"}},
        ],
        "ts_main_title": "单站柴发/氢储平衡与气温双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "风电/氢储堆叠 + 极地负荷平衡混合视图",
        "ts_main_series": [("diesel_kw", "柴发补能(kW)"), ("hydro_kw", "氢燃料电池(kW)"), ("temp_c", "站区气温(℃)")],
        "ts_combo_series": [("wind_kw", "风电(kW)"), ("hydro_kw", "氢储(kW)"), ("load_kw", "站区负荷(kW)")],
        "kpis_c": [("14日氢能发电", "energy_qinling_daily", "hydrogen_kwh", "sum", "kWh"), ("14日柴发补能", "energy_qinling_daily", "diesel_kwh", "sum", "kWh"), ("14日余热回收", "energy_qinling_daily", "waste_heat_kwh", "sum", "kWh"), ("14日平均低温", "energy_qinling_daily", "min_temp_c", "avg", "℃")],
        "aux_c": {"type": "table", "title": "南极某考察站设备级在线监视", "dc": {"datasetCode": "energy_qinling_devices", "columns": ["unit_name", "subsystem", "active_kw", "temp_c", "status"]}},
        "qt_geo_type": "geo_polygon_3d", "qt_geo_title": "单站 3D 功能舱区实时态势", "qt_ts_title": "单站风-氢-柴实时功率曲线", "qt_scheme": "cyan_blue",
        "qt_select_lbl": "单站保电工况", "qt_options": ["极昼风光主供", "极夜风氢互补", "暴风雪保电", "柴发应急并机"], "qt_slider_lbl": "制氢功率上限", "qt_switch_lbl": "柴发自动热备", "qt_btn_lbl": "执行能量平衡", "qt_lcd_lbl": "制氢设定比例", "qt_prog_lbl": "设备平均效率/SOC",
        "aux_d": {"ds": "energy_qinling_devices", "vf": "soc_or_eff_pct"},
    },
    {
        "scene": "traffic",
        "codes": ("bi_v19_tr_geo_od", "bi_v19_tr_l7_heat", "bi_v19_tr_ts_flow", "bi_v19_tr_qt_sig"),
        "names": ("城市交通3D走廊OD飞线与拥堵轨迹舱", "AntV L7 交通热点3D峰峦与路网流光屏", "全方式出行客流与准点率多粒度时序屏", "智慧交通信号配时 Qt 交互调度台"),
        "title_a": "智慧交通 3D 城际 OD 飞线与主干道拥堵轨迹舱",
        "title_b": "AntV L7 交通拥堵 3D 峰峦热力与路网流光屏",
        "title_c": "全方式出行潮汐客流与拥堵指数多粒度拖拽调度屏",
        "title_d": "智慧交通绿波配时 Qt 交互式调度与态势台",
        "bg_a": "#061322", "bg_b": "#081728", "bg_c": "#051120", "bg_d": "#071424",
        "accent": "#00E5FF", "accent2": "#FF9F1C",
        "geo_ds": "st_geo_traffic", "geo_cat": "corridor_type", "geo_v1": "flow_w", "geo_v2": "congest_idx",
        "ts_ds": "st_ts_traffic",
        "deck1": ("geo_arc_3d", "Deck.gl 城际交通 3D OD 客流飞线", "cyan_blue"),
        "deck2": ("geo_path_line", "Deck.gl 主干道拥堵态势轨迹线", "fire_heat"),
        "l7_1": ("l7_heatmap_3d", "AntV L7 交通热点 3D 峰峦热力", "fire_heat"),
        "l7_2": ("l7_line_path", "AntV L7 智慧高速流光路网", "cyan_blue"),
        "kpis_a": [("走廊总客流", "ind_traffic_corridors", "flow_w", "sum", "万"), ("平均通行车速", "ind_traffic_corridors", "avg_speed_kmh", "avg", "km/h"), ("平均拥堵指数", "ind_traffic_corridors", "congest_idx", "avg", ""), ("枢纽准点率", "ind_traffic_corridors", "ontime_pct", "avg", "%")],
        "aux_a": {"type": "bar", "title": "各走廊车速对比(km/h)", "dc": {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "avg_speed_kmh"}},
        "tbl_a_title": "城际主干道与枢纽实时空间台账",
        "aux_b": [
            {"type": "ec_sankey", "title": "起讫区 OD 客流桑基", "dc": {"datasetCode": "ind_traffic_corridors", "xField": "origin_zone", "yField": "flow_w", "targetField": "dest_zone"}},
            {"type": "ec_boxplot", "title": "时段延误分位箱线图", "dc": {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yField": "med_val"}},
            {"type": "bar", "title": "枢纽准点率排行", "dc": {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "ontime_pct"}},
        ],
        "ts_main_title": "全域出行总客流与拥堵指数双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "地铁/公交堆叠客流 + 网约车趋势混合视图",
        "ts_main_series": [("total_w", "全方式客流(万)"), ("metro_w", "地铁客流(万)"), ("congest_idx", "拥堵指数")],
        "ts_combo_series": [("metro_w", "地铁(万)"), ("bus_w", "公交(万)"), ("ridehail_w", "网约车(万)")],
        "kpis_c": [("地铁24h客流", "ind_traffic_hourly", "metro_w", "sum", "万"), ("公交24h客流", "ind_traffic_hourly", "bus_w", "sum", "万"), ("网约车客流", "ind_traffic_hourly", "ridehail_w", "sum", "万"), ("交通事件数", "ind_traffic_corridors", "incident_cnt", "sum", "起")],
        "aux_c": {"type": "table", "title": "重点交通走廊实时态势", "dc": {"datasetCode": "ind_traffic_corridors", "columns": ["corridor", "flow_w", "avg_speed_kmh", "congest_idx", "status"]}},
        "qt_geo_type": "geo_heatmap", "qt_geo_title": "全域交通拥堵热力态势", "qt_ts_title": "实时潮汐客流监测曲线", "qt_scheme": "fire_heat",
        "qt_select_lbl": "调控交通走廊", "qt_options": ["京沪走廊", "沪杭甬走廊", "广深沿江", "京津塘干线"], "qt_slider_lbl": "绿波带周期配时", "qt_switch_lbl": "潮汐车道开启", "qt_btn_lbl": "下发信号方案", "qt_lcd_lbl": "绿波配时占比", "qt_prog_lbl": "全网枢纽准点率",
        "aux_d": {"ds": "ind_traffic_corridors", "vf": "ontime_pct"},
    },
    {
        "scene": "telecom",
        "codes": ("bi_v19_tc_geo_bone", "bi_v19_tc_l7_cov", "bi_v19_tc_ts_sla", "bi_v19_tc_qt_noc"),
        "names": ("东数西算3D光缆骨干飞线与算力柱舱", "AntV L7 5G-A基站3D覆盖与算力弧线屏", "全网流量带宽与时延抖动双轴时序屏", "算力网络 NOC Qt 交互弹性扩容台"),
        "title_a": "东数西算 3D 光缆骨干飞线与智算枢纽立体柱舱",
        "title_b": "AntV L7 5G-A 核心网 3D 算力柱与跨区调度弧线屏",
        "title_c": "全网 5G/算力带宽与时延抖动多粒度拖拽调度屏",
        "title_d": "算力网络 NOC Qt 交互式弹性切片扩容调控台",
        "bg_a": "#090A1F", "bg_b": "#0C0D26", "bg_c": "#08091C", "bg_d": "#0A0B22",
        "accent": "#06B6D4", "accent2": "#A855F7",
        "geo_ds": "st_geo_telecom", "geo_cat": "hub_role", "geo_v1": "throughput_gbps", "geo_v2": "pflops",
        "ts_ds": "st_ts_telecom",
        "deck1": ("geo_arc_3d", "Deck.gl 东数西算 3D 光缆骨干飞线", "violet_gold"),
        "deck2": ("geo_column_3d", "Deck.gl 算力枢纽吞吐 3D 立体柱", "cyan_blue"),
        "l7_1": ("l7_point_3d", "AntV L7 枢纽算力规模 3D 柱(PFLOPS)", "violet_gold"),
        "l7_2": ("l7_line_arc", "AntV L7 跨省算力调度动态弧线", "cyan_blue"),
        "kpis_a": [("核心网总吞吐", "ind_telecom_nodes", "throughput_gbps", "sum", "Gbps"), ("平均 PRB 利用率", "ind_telecom_nodes", "prb_pct", "avg", "%"), ("5G 覆盖率", "ind_telecom_nodes", "cov_pct", "avg", "%"), ("端到端平均时延", "ind_telecom_trend", "latency_ms", "avg", "ms")],
        "aux_a": {"type": "ec_graph", "title": "核心网元拓扑关系", "dc": {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "throughput_gbps", "targetField": "parent_core"}},
        "tbl_a_title": "东数西算与核心网空间节点表",
        "aux_b": [
            {"type": "ec_parallel", "title": "基站多维性能平行坐标", "dc": {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "throughput_gbps"}},
            {"type": "bar", "title": "月度5G流量演进(PB)", "dc": {"datasetCode": "ind_telecom_trend", "xField": "month", "yField": "g5_pb"}},
            {"type": "line", "title": "全网丢包率趋势", "dc": {"datasetCode": "ind_telecom_trend", "xField": "month", "yField": "drop_pct"}},
        ],
        "ts_main_title": "5G/算力总带宽与端到端时延双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "5G/宽带堆叠流量 + 智算专线带宽混合视图",
        "ts_main_series": [("g5_tb", "5G流量(TB)"), ("plan_tb", "扩容计划(TB)"), ("latency_ms", "端到端时延(ms)")],
        "ts_combo_series": [("g5_tb", "5G流量(TB)"), ("broadband_tb", "家宽流量(TB)"), ("compute_tb", "算力网(TB)")],
        "kpis_c": [("月均5G流量", "ind_telecom_trend", "g5_pb", "avg", "PB"), ("家宽月均流量", "ind_telecom_trend", "broadband_pb", "avg", "PB"), ("政企专线流量", "ind_telecom_trend", "enterprise_pb", "avg", "PB"), ("在线连接总数", "ind_telecom_nodes", "conn_w", "sum", "万")],
        "aux_c": {"type": "table", "title": "5G基站与核心网元监测", "dc": {"datasetCode": "ind_telecom_nodes", "columns": ["node_name", "region", "throughput_gbps", "prb_pct", "status"]}},
        "qt_geo_type": "geo_hex_3d", "qt_geo_title": "算力枢纽 3D 六边形负荷分布", "qt_ts_title": "NOC 实时带宽与容量规划曲线", "qt_scheme": "violet_gold",
        "qt_select_lbl": "算力调度区域", "qt_options": ["全国东数西算", "京津冀枢纽", "长三角枢纽", "粤港澳枢纽"], "qt_slider_lbl": "弹性带宽扩容比例", "qt_switch_lbl": "5G-A 切片自动保障", "qt_btn_lbl": "执行算网扩容", "qt_lcd_lbl": "扩容阈值设定", "qt_prog_lbl": "全网 5G 覆盖率",
        "aux_d": {"ds": "ind_telecom_nodes", "vf": "cov_pct"},
    },
    {
        "scene": "sports",
        "codes": ("bi_v19_sp_geo_tour", "bi_v19_sp_l7_fan", "bi_v19_sp_ts_perf", "bi_v19_sp_qt_tac"),
        "names": ("全国联赛主场3D上座柱与巡回飞线舱", "AntV L7 球迷热度3D峰峦与赛区气泡屏", "赛季票务热度与体能心率双轴时序屏", "联赛战术模拟 Qt 交互式数据指挥台"),
        "title_a": "职业联赛主场 3D 上座立体柱与客场巡回飞线舱",
        "title_b": "AntV L7 球迷声量 3D 峰峦热力与赛区气泡屏",
        "title_c": "赛季票务营收与运动员心率负荷多粒度拖拽时序屏",
        "title_d": "职业联赛战术模拟 Qt 交互式数据指挥与监控台",
        "bg_a": "#160914", "bg_b": "#1B0B18", "bg_c": "#140812", "bg_d": "#180A16",
        "accent": "#F43F5E", "accent2": "#FACC15",
        "geo_ds": "st_geo_sports_ent", "geo_cat": "venue_type", "geo_v1": "attend_k", "geo_v2": "heat_idx",
        "ts_ds": "st_ts_sports_ent",
        "deck1": ("geo_column_3d", "Deck.gl 联赛主场 3D 上座规模柱", "fire_heat"),
        "deck2": ("geo_arc_3d", "Deck.gl 客场巡回赛 3D 航线飞线", "violet_gold"),
        "l7_1": ("l7_heatmap_3d", "AntV L7 全国球迷热度 3D 峰峦", "fire_heat"),
        "l7_2": ("l7_point_bubble", "AntV L7 赛区场馆声量呼吸气泡", "violet_gold"),
        "kpis_a": [("场均上座率", "ind_sports_matches", "attend_pct", "avg", "%"), ("赛季票务总营收", "ind_sports_matches", "ticket_w", "sum", "万"), ("电视转播触达", "ind_sports_matches", "tv_view_w", "sum", "万"), ("核心球员场均得分", "ind_sports_athletes", "points", "avg", "分")],
        "aux_a": {"type": "bar", "title": "各轮次票务营收(万)", "dc": {"datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "ticket_w"}},
        "tbl_a_title": "联赛主场与巡演场馆空间明细",
        "aux_b": [
            {"type": "ec_radar", "title": "球员战力多维雷达", "dc": {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "points"}},
            {"type": "ec_funnel", "title": "赛事观赛转化漏斗", "dc": {"datasetCode": "ind_sports_matches", "xField": "home_team", "yField": "convert_k"}},
            {"type": "ec_candlestick", "title": "球员心率区间波动K线", "dc": {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "close_val"}},
        ],
        "ts_main_title": "赛事票务营收与运动员心率双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "票务/直播观赛堆叠 + 社媒热度混合视图",
        "ts_main_series": [("ticket_w", "票务营收(万)"), ("plan_w", "票务目标(万)"), ("heart_bpm", "平均心率(bpm)")],
        "ts_combo_series": [("ticket_w", "票务(万)"), ("live_dau_w", "直播观赛(万)"), ("social_heat", "社媒热度")],
        "kpis_c": [("社媒互动总量", "ind_sports_matches", "social_w", "sum", "万"), ("平均冲刺速度", "ind_sports_athletes", "sprint_kmh", "avg", "km/h"), ("平均投射命中率", "ind_sports_athletes", "accuracy_pct", "avg", "%"), ("平均体能指数", "ind_sports_athletes", "stamina", "avg", "分")],
        "aux_c": {"type": "table", "title": "核心球员实时战力榜", "dc": {"datasetCode": "ind_sports_athletes", "columns": ["athlete", "team", "points", "assists", "accuracy_pct"]}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "联赛主场馆 2D 态势总览", "qt_ts_title": "实时票务与体能负荷监控曲线", "qt_scheme": "fire_heat",
        "qt_select_lbl": "战术监测赛区", "qt_options": ["全国总决赛", "北方赛区", "南方赛区", "西部赛区"], "qt_slider_lbl": "高强度逼抢强度", "qt_switch_lbl": "心率红线告警", "qt_btn_lbl": "模拟战术推演", "qt_lcd_lbl": "战术强度设定", "qt_prog_lbl": "赛季平均上座率",
        "aux_d": {"ds": "ind_sports_matches", "vf": "attend_pct"},
    },
    {
        "scene": "entertainment",
        "codes": ("bi_v19_en_geo_box", "bi_v19_en_l7_ip", "bi_v19_en_ts_dau", "bi_v19_en_qt_ops"),
        "names": ("全国演艺票房3D蜂窝热力与巡演飞线舱", "AntV L7 文旅商圈3D声量气泡屏", "全媒体DAU潮汐与宣发排期拖拽时序屏", "内容生态 Qt 交互式排片热度调控台"),
        "title_a": "全国文旅演艺票房 3D 蜂窝热力与巡演 OD 飞线舱",
        "title_b": "AntV L7 演艺商圈 3D 票房柱与声量呼吸气泡屏",
        "title_c": "全媒体 DAU 潮汐与宣发排期多粒度拖拽调控屏",
        "title_d": "文化娱乐生态 Qt 交互式排片与宣发热度调控台",
        "bg_a": "#17081C", "bg_b": "#1C0A24", "bg_c": "#15071A", "bg_d": "#190920",
        "accent": "#EC4899", "accent2": "#8B5CF6",
        "geo_ds": "st_geo_sports_ent", "geo_cat": "venue_type", "geo_v1": "box_office_w", "geo_v2": "heat_idx",
        "ts_ds": "st_ts_sports_ent",
        "deck1": ("geo_hex_3d", "Deck.gl 演艺票房 3D 六边形蜂窝", "violet_gold"),
        "deck2": ("geo_arc_3d", "Deck.gl 全国巡演 3D 客流飞线", "fire_heat"),
        "l7_1": ("l7_point_3d", "AntV L7 商圈票房 3D 立体柱", "violet_gold"),
        "l7_2": ("l7_point_bubble", "AntV L7 文旅地标热度呼吸气泡", "fire_heat"),
        "kpis_a": [("IP 累计总营收", "ind_ent_ips", "revenue_w", "sum", "万"), ("平均热度指数", "ind_ent_ips", "heat_idx", "avg", ""), ("平均付费转化", "ind_ent_ips", "pay_rate_pct", "avg", "%"), ("日均全媒体DAU", "ind_ent_daily", "dau_w", "avg", "万")],
        "aux_a": {"type": "ec_sankey", "title": "品类→渠道变现桑基", "dc": {"datasetCode": "ind_ent_ips", "xField": "genre", "yField": "revenue_w", "targetField": "channel"}},
        "tbl_a_title": "全国演艺与文旅地标空间榜单",
        "aux_b": [
            {"type": "ec_candlestick", "title": "IP 热度波动 K 线图", "dc": {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "close_val"}},
            {"type": "ec_polar", "title": "每日直播热度极坐标", "dc": {"datasetCode": "ind_ent_daily", "xField": "day_slot", "yField": "live_idx"}},
            {"type": "bar", "title": "头部 IP 营收排行", "dc": {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "revenue_w"}},
        ],
        "ts_main_title": "全媒体 DAU 潮汐与宣发目标双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "票房/直播DAU堆叠 + 社交声量混合视图",
        "ts_main_series": [("live_dau_w", "全媒体DAU(万)"), ("plan_w", "宣发目标(万)"), ("social_heat", "社媒声量指数")],
        "ts_combo_series": [("ticket_w", "演艺票房(万)"), ("live_dau_w", "直播DAU(万)"), ("plan_w", "目标线(万)")],
        "kpis_c": [("影视热度均值", "ind_ent_daily", "movie_idx", "avg", ""), ("综艺热度均值", "ind_ent_daily", "variety_idx", "avg", ""), ("游戏热度均值", "ind_ent_daily", "game_idx", "avg", ""), ("新增VIP会员", "ind_ent_daily", "vip_new_w", "sum", "万")],
        "aux_c": {"type": "table", "title": "头部 IP 营收与口碑监测", "dc": {"datasetCode": "ind_ent_ips", "columns": ["ip_name", "genre", "revenue_w", "rating", "status"]}},
        "qt_geo_type": "geo_heatmap", "qt_geo_title": "全国文旅演艺声量热力分布", "qt_ts_title": "实时全媒体 DAU 与宣发监测", "qt_scheme": "violet_gold",
        "qt_select_lbl": "重点运营品类", "qt_options": ["全品类统筹", "院线电影", "大型演唱会", "头部电竞直播"], "qt_slider_lbl": "黄金档排片占比", "qt_switch_lbl": "热点联推加速", "qt_btn_lbl": "应用排片策略", "qt_lcd_lbl": "排片权重设定", "qt_prog_lbl": "IP 平均口碑热度",
        "aux_d": {"ds": "ind_ent_ips", "vf": "heat_idx"},
    },
    {
        "scene": "hospital",
        "codes": ("bi_v19_hs_geo_ems", "bi_v19_hs_l7_net", "bi_v19_hs_ts_er", "bi_v19_hs_qt_triage"),
        "names": ("区域医联体3D转诊飞线与急救点位舱", "AntV L7 院区急救热力与救护轨迹屏", "门急诊潮汐与手术排程多粒度时序屏", "临床资源调度 Qt 交互式分级诊疗台"),
        "title_a": "区域医联体 3D 分级转诊飞线与院区接诊立体柱舱",
        "title_b": "AntV L7 区域急救 3D 峰峦热力与救护车流光轨迹屏",
        "title_c": "门急诊潮汐流量与手术排程多粒度拖拽调度屏",
        "title_d": "智慧医院分级诊疗 Qt 交互式临床资源调度台",
        "bg_a": "#05191A", "bg_b": "#062022", "bg_c": "#041618", "bg_d": "#051C1E",
        "accent": "#14B8A6", "accent2": "#38BDF8",
        "geo_ds": "st_geo_hosp_const", "geo_cat": "sector", "geo_v1": "visits_k", "geo_v2": "beds_occ",
        "ts_ds": "st_ts_hosp_const",
        "deck1": ("geo_arc_3d", "Deck.gl 区域医联体 3D 转诊飞线", "emerald"),
        "deck2": ("geo_column_3d", "Deck.gl 院区接诊量 3D 立体柱", "cyan_blue"),
        "l7_1": ("l7_heatmap_3d", "AntV L7 急救需求 3D 峰峦热力", "fire_heat"),
        "l7_2": ("l7_line_path", "AntV L7 120 急救绿色通道轨迹", "emerald"),
        "kpis_a": [("临床门诊总量", "ind_hosp_depts", "outpatient_cnt", "sum", "人次"), ("平均床位占用", "ind_hosp_depts", "bed_occ_pct", "avg", "%"), ("手术台次合计", "ind_hosp_depts", "surgery_cnt", "sum", "台"), ("患者满意度", "ind_hosp_depts", "satisfy_pct", "avg", "%")],
        "aux_a": {"type": "ec_treemap", "title": "科室门诊量资源树图", "dc": {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "outpatient_cnt"}},
        "tbl_a_title": "区域医联体空间院区与负荷台账",
        "aux_b": [
            {"type": "ec_boxplot", "title": "科室住院日分位箱线", "dc": {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "med_val"}},
            {"type": "ec_liquid", "title": "急诊抢救成功率", "dc": {"datasetCode": "ind_hosp_hourly", "valueField": "rescue_pct"}, "st": {"agg": "avg", "max": 100}},
            {"type": "bar", "title": "24小时急诊接诊峰值", "dc": {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yField": "emergency_cnt"}},
        ],
        "ts_main_title": "门急诊潮汐接诊量与手术排程双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "急诊/门诊堆叠接诊量 + 手术排程混合视图",
        "ts_main_series": [("clinic_visits", "门诊接诊(人)"), ("er_visits", "急诊接诊(人)"), ("surgery_cnt", "手术台次(台)")],
        "ts_combo_series": [("er_visits", "急诊(人)"), ("clinic_visits", "门诊(人)"), ("surgery_cnt", "手术排程(台)")],
        "kpis_c": [("24h急诊人次", "ind_hosp_hourly", "emergency_cnt", "sum", "人"), ("24h互联网诊疗", "ind_hosp_hourly", "online_cnt", "sum", "人"), ("平均候诊时长", "ind_hosp_hourly", "wait_min", "avg", "分"), ("医保结算总额", "ind_hosp_hourly", "insurance_w", "sum", "万")],
        "aux_c": {"type": "table", "title": "临床科室床位与手术状态", "dc": {"datasetCode": "ind_hosp_depts", "columns": ["dept_name", "outpatient_cnt", "bed_occ_pct", "surgery_cnt", "status"]}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "区域医联体 2D 急救节点态势", "qt_ts_title": "门急诊实时接诊与分流曲线", "qt_scheme": "emerald",
        "qt_select_lbl": "分级诊疗院区", "qt_options": ["全医联体统筹", "中心总院区", "东区急救中心", "互联网医院"], "qt_slider_lbl": "床位预警阈值", "qt_switch_lbl": "胸痛绿色通道", "qt_btn_lbl": "启动应急分流", "qt_lcd_lbl": "床位红线阈值", "qt_prog_lbl": "全院平均床位占用",
        "aux_d": {"ds": "ind_hosp_depts", "vf": "bed_occ_pct"},
    },
    {
        "scene": "construction",
        "codes": ("bi_v19_cn_geo_bim", "bi_v19_cn_l7_site", "bi_v19_cn_ts_prog", "bi_v19_cn_qt_safe"),
        "names": ("工程项目群3D建筑白模与标段立体柱舱", "AntV L7 工地3D体块进度与物流轨迹屏", "工程产值进度与PM10扬尘双轴时序屏", "智慧工地安全喷淋 Qt 交互智控台"),
        "title_a": "智慧建筑工程群 3D BIM 白模与标段进度立体柱舱",
        "title_b": "AntV L7 工地 3D 建筑体块进度与建材物流轨迹屏",
        "title_c": "工程施工进度与 PM10 扬尘环保双轴拖拽调度屏",
        "title_d": "智慧工地安全环保 Qt 交互式喷淋智控与监测台",
        "bg_a": "#121008", "bg_b": "#17140A", "bg_c": "#110F07", "bg_d": "#141209",
        "accent": "#F59E0B", "accent2": "#38BDF8",
        "geo_ds": "st_geo_hosp_const", "geo_cat": "sector", "geo_v1": "progress_pct", "geo_v2": "height_m",
        "ts_ds": "st_ts_hosp_const",
        "deck1": ("geo_polygon_3d", "Deck.gl 工程项目群 3D 建筑白模", "fire_heat"),
        "deck2": ("geo_column_3d", "Deck.gl 标段施工进度 3D 立体柱", "cyan_blue"),
        "l7_1": ("l7_polygon_3d", "AntV L7 标段 3D 建筑进度体块", "fire_heat"),
        "l7_2": ("l7_line_path", "AntV L7 建材运输物流轨迹线", "cyan_blue"),
        "kpis_a": [("标段平均进度", "ind_const_projects", "progress_pct", "avg", "%"), ("项目总预算", "ind_const_projects", "budget_w", "sum", "万"), ("平均安全评分", "ind_const_projects", "safety_score", "avg", "分"), ("隐患整改率", "ind_const_materials", "rectify_pct", "avg", "%")],
        "aux_a": {"type": "ec_candlestick", "title": "大宗钢材价格波动K线", "dc": {"datasetCode": "ind_const_materials", "xField": "month", "yField": "close_val"}},
        "tbl_a_title": "工程项目群与标段空间进度表",
        "aux_b": [
            {"type": "ec_parallel", "title": "标段安全/环保/质量平行坐标", "dc": {"datasetCode": "ind_const_projects", "xField": "section_name", "yField": "safety_score"}},
            {"type": "ec_boxplot", "title": "混凝土强度分位箱线图", "dc": {"datasetCode": "ind_const_projects", "xField": "section_name", "yField": "med_val"}},
            {"type": "bar", "title": "月度产值完成(万)", "dc": {"datasetCode": "ind_const_materials", "xField": "month", "yField": "output_w"}},
        ],
        "ts_main_title": "BIM 形象进度与 PM10 扬尘双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "施工投入/作业量堆叠 + BIM 进度趋势混合视图",
        "ts_main_series": [("bim_prog", "BIM形象进度(%)"), ("pm10_ug", "PM10扬尘(μg/m³)"), ("surgery_cnt", "危大工程作业数")],
        "ts_combo_series": [("er_visits", "钢筋作业量"), ("surgery_cnt", "吊装班次"), ("bim_prog", "形象进度(%)")],
        "kpis_c": [("月度累计产值", "ind_const_materials", "output_w", "sum", "万"), ("水泥均价", "ind_const_materials", "cement_price", "avg", "元"), ("平均质量评分", "ind_const_projects", "quality_score", "avg", "分"), ("平均PM10浓度", "ind_const_projects", "pm10", "avg", "μg")],
        "aux_c": {"type": "table", "title": "重点标段安全与进度表", "dc": {"datasetCode": "ind_const_projects", "columns": ["section_name", "progress_pct", "safety_score", "pm10", "status"]}},
        "qt_geo_type": "geo_polygon_3d", "qt_geo_title": "工地标段 3D BIM 白模态势", "qt_ts_title": "BIM 进度与扬尘实时监测曲线", "qt_scheme": "fire_heat",
        "qt_select_lbl": "监控施工标段", "qt_options": ["全部标段统筹", "一标段主塔楼", "二标段裙房", "三标段地下空间"], "qt_slider_lbl": "PM10 喷淋启动阈值", "qt_switch_lbl": "塔吊防碰撞联锁", "qt_btn_lbl": "启动全域喷淋", "qt_lcd_lbl": "扬尘阈值设定", "qt_prog_lbl": "工程平均施工进度",
        "aux_d": {"ds": "ind_const_projects", "vf": "progress_pct"},
    },
    {
        "scene": "education",
        "codes": ("bi_v19_ed_geo_grad", "bi_v19_ed_l7_camp", "bi_v19_ed_ts_mooc", "bi_v19_ed_qt_lab"),
        "names": ("校园教学区3D白模与毕业去向飞线舱", "AntV L7 校园场馆3D体块与双一流气泡屏", "慕课学习潮汐与实验室排期时序屏", "数字校园 Qt 交互式教务资源调配台"),
        "title_a": "智慧教育高校集群 3D 白模与毕业生去向 OD 飞线舱",
        "title_b": "AntV L7 高校科教园区 3D 体块与科研产出气泡屏",
        "title_c": "慕课在线潮汐与实验室排期多粒度拖拽调度屏",
        "title_d": "数字校园 Qt 交互式教务排课与资源调配台",
        "bg_a": "#0A0D24", "bg_b": "#0D112C", "bg_c": "#090C20", "bg_d": "#0B0E26",
        "accent": "#6366F1", "accent2": "#10B981",
        "geo_ds": "st_geo_edu", "geo_cat": "campus_zone", "geo_v1": "students_k", "geo_v2": "research_w",
        "ts_ds": "st_ts_edu",
        "deck1": ("geo_polygon_3d", "Deck.gl 高教园区 3D 校园白模", "violet_gold"),
        "deck2": ("geo_arc_3d", "Deck.gl 毕业生就业去向 3D 飞线", "emerald"),
        "l7_1": ("l7_polygon_3d", "AntV L7 科教基地 3D 体块规模", "violet_gold"),
        "l7_2": ("l7_point_bubble", "AntV L7 科研产出声量呼吸气泡", "cyan_blue"),
        "kpis_a": [("在校学生总数", "ind_edu_colleges", "students", "sum", "人"), ("平均就业率", "ind_edu_colleges", "employ_pct", "avg", "%"), ("科研经费总计", "ind_edu_colleges", "research_w", "sum", "万"), ("慕课平均完课率", "ind_edu_courses", "finish_pct", "avg", "%")],
        "aux_a": {"type": "ec_sankey", "title": "学院→毕业去向流向桑基", "dc": {"datasetCode": "ind_edu_colleges", "xField": "college", "yField": "students", "targetField": "grad_dest"}},
        "tbl_a_title": "全国重点科教园区空间台账",
        "aux_b": [
            {"type": "ec_parallel", "title": "学院五育综合画像平行坐标", "dc": {"datasetCode": "ind_edu_colleges", "xField": "college", "yField": "intel_sc"}},
            {"type": "ec_boxplot", "title": "核心课程成绩分位箱线", "dc": {"datasetCode": "ind_edu_courses", "xField": "course", "yField": "med_val"}},
            {"type": "bar", "title": "各学院科研经费排行", "dc": {"datasetCode": "ind_edu_colleges", "xField": "college", "yField": "research_w"}},
        ],
        "ts_main_title": "慕课在线并发与完课率双轴曲线（支持拖拽+右键保存）",
        "ts_combo_title": "实验室/图书馆人流堆叠 + 慕课在线趋势混合视图",
        "ts_main_series": [("mooc_k", "慕课在线(千人)"), ("plan_k", "排课容量(千人)"), ("finish_pct", "课程完课率(%)")],
        "ts_combo_series": [("lab_k", "实验室(千人)"), ("lib_k", "图书馆(千人)"), ("mooc_k", "慕课在线(千人)")],
        "kpis_c": [("慕课选课总量", "ind_edu_courses", "mooc_k", "sum", "千人"), ("实验室总人次", "ind_edu_courses", "lab_k", "sum", "千人"), ("实验热度均值", "ind_edu_courses", "lab_heat", "avg", "分"), ("高级职称占比", "ind_edu_colleges", "faculty_pct", "avg", "%")],
        "aux_c": {"type": "table", "title": "各学院教学与就业概况", "dc": {"datasetCode": "ind_edu_colleges", "columns": ["college", "students", "employ_pct", "research_w", "grad_dest"]}},
        "qt_geo_type": "geo_point_2d", "qt_geo_title": "双一流科教节点 2D 态势分布", "qt_ts_title": "慕课与实验室实时负载曲线", "qt_scheme": "violet_gold",
        "qt_select_lbl": "教务调配学院", "qt_options": ["全校统筹", "人工智能学院", "计算机学院", "能源动力学院"], "qt_slider_lbl": "实验室预约容量", "qt_switch_lbl": "智慧教室节能模式", "qt_btn_lbl": "下发排课调配", "qt_lcd_lbl": "实验室容量占比", "qt_prog_lbl": "全校慕课平均完课率",
        "aux_d": {"ds": "ind_edu_courses", "vf": "finish_pct"},
    },
]


# ======================== 4. 种子主入口（幂等注册数据源 + 16 数据集 + 56 套大屏） ========================

def seed_v19_scene_screens(conn: Any, ts: str) -> None:
    """幂等初始化独立全行业时空示范库、16 个时空数据集以及 14 场景 × 4 套 = 56 套差异化大屏。"""
    db_path = _init_spatiotemporal_db()

    # 1. 幂等注册独立数据源「全行业时空与GIS示范库 (SQLite)」
    ds_name = "全行业时空与GIS示范库 (SQLite)"
    ds_row = conn.execute("SELECT id, config_json FROM datasources WHERE name = ?", (ds_name,)).fetchone()
    if not ds_row:
        cur = conn.execute(
            "INSERT INTO datasources (name, type, config_json, created_at, updated_at) VALUES (?, 'sqlite', ?, ?, ?)",
            (ds_name, json.dumps({"path": db_path}, ensure_ascii=False), ts, ts),
        )
        st_ds_id = cur.lastrowid
    else:
        st_ds_id = ds_row["id"]
        try:
            cfg_old = json.loads(ds_row["config_json"] or "{}")
            cur_p = str(cfg_old.get("path") or "")
            if cur_p.lower().endswith("spatiotemporal_demo.db") and cur_p != db_path:
                conn.execute(
                    "UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?",
                    (json.dumps({"path": db_path}, ensure_ascii=False), ts, st_ds_id),
                )
        except Exception:
            pass

    # 2. 幂等注册 16 个行业时空数据集（8 空间支持 :region 过滤 + 8 多粒度时序）
    dataset_specs: list[tuple[str, str, str, list[str], dict[str, Any]]] = [
        ("通用经营全国空间枢纽", "st_geo_general_hubs", "SELECT * FROM st_general_hubs WHERE (:region = '' OR region = :region OR name LIKE '%' || :region || '%')", ["id", "name", "region", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "revenue_w", "orders_cnt", "height_m"], {"name": {"label": "枢纽名称"}, "revenue_w": {"label": "营收(万)", "unit": "万"}, "orders_cnt": {"label": "订单数", "unit": "单"}}),
        ("全能源空间节点与走廊", "st_geo_energy_grid", "SELECT * FROM st_energy_grid_geo WHERE (:region = '' OR domain = :region OR name LIKE '%' || :region || '%')", ["id", "name", "domain", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "capacity_mw", "flow_mw", "load_rate", "carbon_t", "height_m"], {"name": {"label": "站点名称"}, "capacity_mw": {"label": "装机(MW)", "unit": "MW"}, "flow_mw": {"label": "输送潮流(MW)", "unit": "MW"}, "carbon_t": {"label": "碳排(t)", "unit": "t"}}),
        ("南极洲考察站空间与航线", "st_geo_antarctic", "SELECT * FROM st_antarctic_geo WHERE (:region = '' OR station_group = :region OR name LIKE '%' || :region || '%')", ["id", "name", "station_group", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "power_kw", "temp_c", "clean_pct", "height_m"], {"name": {"label": "考察站/设施"}, "power_kw": {"label": "发电出力(kW)", "unit": "kW"}, "clean_pct": {"label": "清洁占比(%)", "unit": "%"}}),
        ("智慧交通空间走廊与OD", "st_geo_traffic", "SELECT * FROM st_traffic_geo WHERE (:region = '' OR corridor_type = :region OR name LIKE '%' || :region || '%')", ["id", "name", "corridor_type", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "flow_w", "speed_kmh", "congest_idx", "height_m"], {"name": {"label": "交通走廊"}, "flow_w": {"label": "客流(万)", "unit": "万"}, "congest_idx": {"label": "拥堵指数"}}),
        ("东数西算与5G空间骨干", "st_geo_telecom", "SELECT * FROM st_telecom_geo WHERE (:region = '' OR hub_role = :region OR name LIKE '%' || :region || '%')", ["id", "name", "hub_role", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "throughput_gbps", "pflops", "prb_pct", "height_m"], {"name": {"label": "算力枢纽"}, "throughput_gbps": {"label": "吞吐(Gbps)", "unit": "Gbps"}, "pflops": {"label": "算力(PFLOPS)", "unit": "PFLOPS"}}),
        ("全国体育场馆与演艺空间", "st_geo_sports_ent", "SELECT * FROM st_sports_ent_geo WHERE (:region = '' OR venue_type = :region OR name LIKE '%' || :region || '%')", ["id", "name", "venue_type", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "attend_k", "box_office_w", "heat_idx", "height_m"], {"name": {"label": "场馆/地标"}, "attend_k": {"label": "上座(千人)", "unit": "千人"}, "box_office_w": {"label": "票房(万)", "unit": "万"}}),
        ("医联体与BIM工程空间", "st_geo_hosp_const", "SELECT * FROM st_hosp_const_geo WHERE (:region = '' OR sector = :region OR name LIKE '%' || :region || '%')", ["id", "name", "sector", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "visits_k", "beds_occ", "progress_pct", "height_m"], {"name": {"label": "院区/标段"}, "visits_k": {"label": "接诊(千人)", "unit": "千人"}, "progress_pct": {"label": "施工进度(%)", "unit": "%"}}),
        ("全国高教园区与就业空间", "st_geo_edu", "SELECT * FROM st_edu_geo WHERE (:region = '' OR campus_zone = :region OR name LIKE '%' || :region || '%')", ["id", "name", "campus_zone", "lon", "lat", "src_lon", "src_lat", "dst_lon", "dst_lat", "path_json", "polygon_json", "students_k", "research_w", "employ_pct", "height_m"], {"name": {"label": "科教园区"}, "students_k": {"label": "学生(千人)", "unit": "千人"}, "research_w": {"label": "科研(万)", "unit": "万"}}),
        ("通用经营多粒度时序曲线", "st_ts_general", "SELECT * FROM st_ts_general ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "revenue_w", "target_w", "profit_w", "orders_k", "avg_price"], {"ts_time": {"label": "时刻"}, "revenue_w": {"label": "实绩营收(万)"}, "target_w": {"label": "预算目标(万)"}}),
        ("能源电网多粒度时序曲线", "st_ts_energy_ops", "SELECT * FROM st_ts_energy_ops ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "load_mw", "pv_mw", "wind_mw", "storage_mw", "plan_mw", "price_yuan"], {"ts_time": {"label": "时刻"}, "load_mw": {"label": "负荷(MW)"}, "plan_mw": {"label": "计划(MW)"}}),
        ("南极极地微网多粒度时序", "st_ts_antarctic", "SELECT * FROM st_ts_antarctic ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "wind_kw", "pv_kw", "hydro_kw", "diesel_kw", "load_kw", "temp_c"], {"ts_time": {"label": "时刻"}, "load_kw": {"label": "负荷(kW)"}, "temp_c": {"label": "气温(℃)"}}),
        ("智慧交通多粒度客流时序", "st_ts_traffic", "SELECT * FROM st_ts_traffic ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "metro_w", "bus_w", "ridehail_w", "total_w", "congest_idx"], {"ts_time": {"label": "时刻"}, "total_w": {"label": "总客流(万)"}, "congest_idx": {"label": "拥堵指数"}}),
        ("智慧通信多粒度流量时序", "st_ts_telecom", "SELECT * FROM st_ts_telecom ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "g5_tb", "broadband_tb", "compute_tb", "plan_tb", "latency_ms"], {"ts_time": {"label": "时刻"}, "g5_tb": {"label": "5G流量(TB)"}, "latency_ms": {"label": "时延(ms)"}}),
        ("文体演艺多粒度热度时序", "st_ts_sports_ent", "SELECT * FROM st_ts_sports_ent ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "ticket_w", "live_dau_w", "social_heat", "plan_w", "heart_bpm"], {"ts_time": {"label": "时刻"}, "ticket_w": {"label": "票房(万)"}, "live_dau_w": {"label": "直播DAU(万)"}}),
        ("医疗建筑多粒度运营时序", "st_ts_hosp_const", "SELECT * FROM st_ts_hosp_const ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "er_visits", "clinic_visits", "surgery_cnt", "bim_prog", "pm10_ug"], {"ts_time": {"label": "时刻"}, "clinic_visits": {"label": "门诊(人)"}, "bim_prog": {"label": "BIM进度(%)"}}),
        ("智慧教育多粒度慕课时序", "st_ts_edu", "SELECT * FROM st_ts_edu ORDER BY ts_time ASC", ["id", "ts_time", "granularity", "mooc_k", "lab_k", "lib_k", "plan_k", "finish_pct"], {"ts_time": {"label": "时刻"}, "mooc_k": {"label": "慕课在线(千人)"}, "finish_pct": {"label": "完课率(%)"}}),
    ]

    for name, code, sql, fields, fmeta in dataset_specs:
        p_json = json.dumps([{"name": "region", "label": "分组/节点", "type": "text", "default": ""}], ensure_ascii=False) if code.startswith("st_geo_") else "[]"
        exist_ds = conn.execute("SELECT id, query_text FROM datasets WHERE code = ?", (code,)).fetchone()
        if not exist_ds:
            conn.execute(
                "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, 'sql', ?, ?, ?, ?, ?, ?)",
                (
                    st_ds_id,
                    name,
                    code,
                    sql,
                    p_json,
                    json.dumps(fields, ensure_ascii=False),
                    json.dumps({"cacheTtl": 0, "fieldMeta": fmeta}, ensure_ascii=False),
                    ts,
                    ts,
                ),
            )
        elif code.startswith("st_geo_") and ":region" not in str(exist_ds["query_text"] or ""):
            conn.execute(
                "UPDATE datasets SET query_text = ?, params_json = ?, updated_at = ? WHERE id = ?",
                (sql, p_json, ts, exist_ds["id"]),
            )

    # 3. 幂等写入 14 场景 × 4 套 = 56 套差异化大屏模板
    builders = (
        ("gis_deck", _build_deck3d_screen),
        ("gis_l7", _build_l7_analytics_screen),
        ("ts_curve", _build_ts_dispatch_screen),
        ("qt_interactive", _build_qt_control_screen),
    )
    for spec_idx, spec in enumerate(SCENE_SPECS):
        sc = spec["scene"]
        for idx, (cat, builder) in enumerate(builders):
            code = spec["codes"][idx]
            name = spec["names"][idx]
            cfg = builder(spec, spec_idx)
            cfg_str = json.dumps(cfg, ensure_ascii=False)
            exist = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (code,)).fetchone()
            if not exist:
                conn.execute(
                    "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (name, code, cat, sc, f"{name}（v19.0 空间GIS/时间曲线/Qt联动示范模板）", cfg_str, ts, ts),
                )
            else:
                try:
                    old_ver = json.loads(exist["config_json"] or "{}").get("seedVersion", "")
                except Exception:
                    old_ver = ""
                if old_ver != V19_SCREENS_SEED_VER:
                    conn.execute(
                        "UPDATE dashboards SET name = ?, category = ?, scene_code = ?, config_json = ?, updated_at = ? WHERE id = ?",
                        (name, cat, sc, cfg_str, ts, exist["id"]),
                    )

    # 4. 幂等注册多对象多日期参数化数据集与标杆交互存库大屏（bi_v19_pg_obj_curve_studio）
    if not conn.execute("SELECT id FROM datasets WHERE code = 'st_obj_catalog'").fetchone():
        conn.execute(
            "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'st_obj_catalog', 'sql', ?, '[]', ?, ?, ?, ?)",
            (
                st_ds_id,
                "监测对象台账列表（支持双击切对象/改目标存库）",
                "SELECT id, obj_name, obj_type, region, rated_mw, target_mw, avg_load_mw, load_rate_pct, status FROM st_obj_catalog ORDER BY id ASC",
                json.dumps(["id", "obj_name", "obj_type", "region", "rated_mw", "target_mw", "avg_load_mw", "load_rate_pct", "status"], ensure_ascii=False),
                json.dumps({"cacheTtl": 0, "fieldMeta": {"obj_name": {"label": "监测对象"}, "obj_type": {"label": "类别"}, "rated_mw": {"label": "额定(MW)"}, "target_mw": {"label": "目标值(MW)"}, "avg_load_mw": {"label": "均负荷(MW)"}, "load_rate_pct": {"label": "负载率(%)"}}}, ensure_ascii=False),
                ts,
                ts,
            ),
        )

    if not conn.execute("SELECT id FROM datasets WHERE code = 'st_obj_daily_curves'").fetchone():
        conn.execute(
            "INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'st_obj_daily_curves', 'sql', ?, ?, ?, ?, ?, ?)",
            (
                st_ds_id,
                "多对象多日期24小时曲线与明细（按对象/日期联动）",
                "SELECT id, obj_name, biz_date, ts_time, granularity, actual_mw, plan_mw, target_mw, eff_pct "
                "FROM st_obj_daily_curves "
                "WHERE (:obj_name = '' OR obj_name = :obj_name) AND (:biz_date = '' OR biz_date = :biz_date) "
                "ORDER BY ts_time ASC",
                json.dumps([
                    {"name": "obj_name", "label": "监测对象", "type": "select", "default": "#1主变(220kV)", "options": ["#1主变(220kV)", "#2主变(220kV)", "东区光伏阵列", "西区风电机组", "储能电站A", "工业园总进线"]},
                    {"name": "biz_date", "label": "业务日期", "type": "date", "default": "2026-12-02"},
                ], ensure_ascii=False),
                json.dumps(["id", "obj_name", "biz_date", "ts_time", "granularity", "actual_mw", "plan_mw", "target_mw", "eff_pct"], ensure_ascii=False),
                json.dumps({"cacheTtl": 0, "fieldMeta": {"ts_time": {"label": "时刻"}, "obj_name": {"label": "对象"}, "actual_mw": {"label": "实测出力(MW)"}, "plan_mw": {"label": "调度计划(MW)"}, "target_mw": {"label": "目标基线(MW)"}, "eff_pct": {"label": "效率(%)"}}}, ensure_ascii=False),
                ts,
                ts,
            ),
        )

    studio_code = "bi_v19_pg_obj_curve_studio"
    studio_name = "多对象多日期曲线与表格双向存库控制台"
    obj_curve_w = _w(
        "w_obj_curve",
        "ts_curve",
        "选中对象 24h 双轴曲线（支持鼠标连续拖拽 + 右键保存到数据库）",
        316, 106, 950, 306,
        {"datasetCode": "st_obj_daily_curves", "timeField": "ts_time", "granularityField": "granularity"},
        {
            "granularity": "day",
            "displayMode": "area",
            "series": [
                {"field": "actual_mw", "title": "实测出力(MW)", "seriesType": "smooth", "yAxisIndex": 0, "color": "#38BDF8", "lineWidth": 2.6, "lineStyle": "solid", "pointShape": "circle", "pointSize": 4, "pointColor": "#38BDF8", "areaFill": True, "stack": False, "editable": True},
                {"field": "plan_mw", "title": "调度计划(MW)", "seriesType": "line", "yAxisIndex": 0, "color": "#F59E0B", "lineWidth": 2.0, "lineStyle": "dashed", "pointShape": "hollow", "pointSize": 3.5, "pointColor": "#F59E0B", "areaFill": False, "stack": False, "editable": True},
                {"field": "target_mw", "title": "目标基线(MW)", "seriesType": "line", "yAxisIndex": 0, "color": "#10B981", "lineWidth": 1.6, "lineStyle": "dotted", "pointShape": "none", "pointSize": 0, "pointColor": "#10B981", "areaFill": False, "stack": False, "editable": False},
                {"field": "eff_pct", "title": "运行效率(%)", "seriesType": "step", "yAxisIndex": 1, "color": "#A855F7", "lineWidth": 1.8, "lineStyle": "solid", "pointShape": "diamond", "pointSize": 3.5, "pointColor": "#C084FC", "areaFill": False, "stack": False, "editable": False},
            ],
        },
    )
    obj_curve_w["editConfig"] = {"enabled": True, "scope": "all", "dragCurve": True, "tableName": "st_obj_daily_curves", "pkField": "id"}

    tbl_objects_w = _w(
        "tbl_objects",
        "table",
        "监测对象台账（双击任意行切对象 · 双击目标值/均负荷可改存库）",
        316, 422, 456, 286,
        {"datasetCode": "st_obj_catalog", "columns": ["obj_name", "obj_type", "rated_mw", "target_mw", "avg_load_mw", "status"]},
        {},
    )
    tbl_objects_w["editConfig"] = {"enabled": True, "scope": "selected", "fields": ["target_mw", "avg_load_mw"], "tableName": "st_obj_catalog", "pkField": "id"}

    tbl_detail_w = _w(
        "tbl_detail",
        "table",
        "逐时运行明细（随对象/日期联动 · 双击数值单元格修改并存库）",
        784, 422, 482, 286,
        {"datasetCode": "st_obj_daily_curves", "columns": ["ts_time", "obj_name", "actual_mw", "plan_mw", "target_mw", "eff_pct"]},
        {},
    )
    tbl_detail_w["editConfig"] = {"enabled": True, "scope": "selected", "fields": ["actual_mw", "plan_mw", "target_mw", "eff_pct"], "tableName": "st_obj_daily_curves", "pkField": "id"}

    studio_widgets = [
        _w("t_hdr", "title", "多对象 × 多日期交互曲线与双向存库控制台", 14, 8, 1068, 40, {"text": "多对象 × 多日期交互曲线与双向存库控制台"}, {"fontSize": 17, "frame": "tech"}),
        _w("t_clk", "clock", "时钟", 1094, 8, 172, 40, {}, {"frame": "tech"}),
        _w("ctrl_obj_sel", "ctrl_select", "选择监测对象", 14, 56, 290, 62, {}, {"options": ["#1主变(220kV)", "#2主变(220kV)", "东区光伏阵列", "西区风电机组", "储能电站A", "工业园总进线"], "defaultValue": "#1主变(220kV)"}),
        _w("ctrl_biz_date", "ctrl_date", "切换业务日期", 14, 126, 290, 62, {}, {"defaultValue": "2026-12-02"}),
        _w("ctrl_obj_tree", "ctrl_tree", "对象分组列表", 14, 196, 290, 260, {}, {
            "nodes": [
                {"id": "g_sub", "label": "变电设备", "value": "#1主变(220kV)", "children": [
                    {"id": "n_t1", "label": "#1主变(220kV)", "value": "#1主变(220kV)"},
                    {"id": "n_t2", "label": "#2主变(220kV)", "value": "#2主变(220kV)"},
                ]},
                {"id": "g_ren", "label": "新能源场站", "value": "东区光伏阵列", "children": [
                    {"id": "n_pv", "label": "东区光伏阵列", "value": "东区光伏阵列"},
                    {"id": "n_wd", "label": "西区风电机组", "value": "西区风电机组"},
                ]},
                {"id": "g_es", "label": "储能与重点负荷", "value": "储能电站A", "children": [
                    {"id": "n_es", "label": "储能电站A", "value": "储能电站A"},
                    {"id": "n_ld", "label": "工业园总进线", "value": "工业园总进线"},
                ]},
            ],
        }),
        _w("ctrl_log_box", "ctrl_log", "联动与存库日志", 14, 466, 290, 242, {}, {"maxLines": 50}),
        _w("lbl_cur_sel", "ctrl_label", "当前视图", 316, 56, 950, 42, {}, {"valueMode": "expr", "template": "当前监测对象：{{vars.obj_name}}    |    业务日期：{{vars.biz_date}}", "fontSize": 14, "color": "#38BDF8"}),
        obj_curve_w,
        tbl_objects_w,
        tbl_detail_w,
    ]
    studio_interactions = [
        {"id": "ix_sel_var", "enabled": True, "sourceId": "ctrl_obj_sel", "signal": "onChange", "targetId": "", "slot": "set_var", "params": {"varName": "obj_name", "value": "{{event.value}}"}},
        {"id": "ix_sel_ref", "enabled": True, "sourceId": "ctrl_obj_sel", "signal": "onChange", "targetId": "", "slot": "refresh_widget", "params": {"targets": ["w_obj_curve", "tbl_detail"]}},
        {"id": "ix_sel_log", "enabled": True, "sourceId": "ctrl_obj_sel", "signal": "onChange", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "下拉切换对象 -> {{event.value}}"}},
        {"id": "ix_tree_var", "enabled": True, "sourceId": "ctrl_obj_tree", "signal": "onNodeClick", "targetId": "", "slot": "set_var", "params": {"varName": "obj_name", "value": "{{event.value}}"}},
        {"id": "ix_tree_sel", "enabled": True, "sourceId": "ctrl_obj_tree", "signal": "onNodeClick", "targetId": "ctrl_obj_sel", "slot": "set_widget_value", "params": {"value": "{{event.value}}"}},
        {"id": "ix_tree_ref", "enabled": True, "sourceId": "ctrl_obj_tree", "signal": "onNodeClick", "targetId": "", "slot": "refresh_widget", "params": {"targets": ["w_obj_curve", "tbl_detail"]}},
        {"id": "ix_tree_log", "enabled": True, "sourceId": "ctrl_obj_tree", "signal": "onNodeClick", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "列表树切换对象 -> {{event.value}}"}},
        {"id": "ix_date_var", "enabled": True, "sourceId": "ctrl_biz_date", "signal": "onChange", "targetId": "", "slot": "set_var", "params": {"varName": "biz_date", "value": "{{event.value}}"}},
        {"id": "ix_date_ref", "enabled": True, "sourceId": "ctrl_biz_date", "signal": "onChange", "targetId": "", "slot": "refresh_widget", "params": {"targets": ["w_obj_curve", "tbl_detail"]}},
        {"id": "ix_date_log", "enabled": True, "sourceId": "ctrl_biz_date", "signal": "onChange", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "日期控件切换 -> {{event.value}}"}},
        {"id": "ix_tbl_var", "enabled": True, "sourceId": "tbl_objects", "signal": "onCellDblClick", "targetId": "", "slot": "set_var", "params": {"varName": "obj_name", "value": "{{event.row.obj_name}}"}},
        {"id": "ix_tbl_sel", "enabled": True, "sourceId": "tbl_objects", "signal": "onCellDblClick", "targetId": "ctrl_obj_sel", "slot": "set_widget_value", "params": {"value": "{{event.row.obj_name}}"}},
        {"id": "ix_tbl_ref", "enabled": True, "sourceId": "tbl_objects", "signal": "onCellDblClick", "targetId": "", "slot": "refresh_widget", "params": {"targets": ["w_obj_curve", "tbl_detail"]}},
        {"id": "ix_tbl_log", "enabled": True, "sourceId": "tbl_objects", "signal": "onCellDblClick", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "双击台账切对象 -> {{event.row.obj_name}}"}},
        {"id": "ix_det_wb", "enabled": True, "sourceId": "tbl_detail", "signal": "onDataWriteback", "targetId": "", "slot": "refresh_widget", "params": {"targets": ["w_obj_curve", "tbl_detail"]}},
        {"id": "ix_det_log", "enabled": True, "sourceId": "tbl_detail", "signal": "onDataWriteback", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "逐时明细数值已存库并同步刷新曲线"}},
        {"id": "ix_obj_wb", "enabled": True, "sourceId": "tbl_objects", "signal": "onDataWriteback", "targetId": "ctrl_log_box", "slot": "append_log", "params": {"text": "对象台账参数已存库"}},
    ]
    studio_cfg = _dash_shell("#061224", studio_widgets, studio_interactions)
    studio_cfg["vars"] = {"obj_name": "#1主变(220kV)", "biz_date": "2026-12-02"}
    studio_cfg_str = json.dumps(studio_cfg, ensure_ascii=False)
    ex_st = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (studio_code,)).fetchone()
    if not ex_st:
        conn.execute(
            "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
            "VALUES (?, ?, 'qt_interactive', 'power_grid', ?, ?, ?, ?)",
            (studio_name, studio_code, "下拉框/列表树/日期控件/双击台账单元格四路联动切换曲线与明细表，支持曲线连续拖拽存库与表格数值修改存库", studio_cfg_str, ts, ts),
        )
    else:
        try:
            old_v = json.loads(ex_st["config_json"] or "{}").get("seedVersion", "")
        except Exception:
            old_v = ""
        if old_v != V19_SCREENS_SEED_VER:
            conn.execute(
                "UPDATE dashboards SET name = ?, config_json = ?, updated_at = ? WHERE id = ?",
                (studio_name, studio_cfg_str, ts, ex_st["id"]),
            )
