"""多行业扩展示范库种子模块（7 大行业 × 3 端 × 3 套 = 63 套创意模板 + 7 套专属门户 + 14 套语义数据集）：
覆盖行业：
  1. traffic       - 智慧交通与城市出行
  2. telecom       - 智慧通信与5G算力网
  3. sports        - 智慧体育与职业联赛
  4. entertainment - 文化娱乐与全媒体生态
  5. hospital      - 智慧医院与临床运营
  6. construction  - 智慧建筑与BIM工地
  7. education     - 智慧教育与数字校园
全量覆盖 12 种离线 Apache ECharts 炫酷高阶控件（桑基、旭日、矩形树图、热力矩阵、关系拓扑、
极坐标玫瑰、盒须分位、波动K线、象形电池柱、平行坐标、主题河流、涟漪气泡）及差异化行业视觉配色。
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from backend.db import get_industry_db_path
from backend.seed_energy import _fm, _make_sheet, _prod_doc, _report_cfg, _w

INDUSTRY_SEED_VER = "v2_7ind_63tpl_echarts_ai_mobile"

_IND_PALETTE_BG = {
    "traffic": "#061322",
    "telecom": "#090A1F",
    "sports": "#160914",
    "entertainment": "#17081C",
    "hospital": "#05191A",
    "construction": "#121008",
    "education": "#0A0D24",
}

_IND_THEME_ACCENT = {
    "traffic": ("#00E5FF", "#FF9F1C"),
    "telecom": ("#06B6D4", "#A855F7"),
    "sports": ("#F43F5E", "#FACC15"),
    "entertainment": ("#EC4899", "#8B5CF6"),
    "hospital": ("#14B8A6", "#38BDF8"),
    "construction": ("#F59E0B", "#38BDF8"),
    "education": ("#6366F1", "#10B981"),
}


def _ind_dash(pages: list[tuple[str, list[dict[str, Any]]]], palette: str) -> dict[str, Any]:
    pg_objs = [{"name": nm, "widgets": ws} for nm, ws in pages]
    return {
        "seedVersion": INDUSTRY_SEED_VER,
        "canvas": {
            "width": 1280,
            "height": 720,
            "bg": _IND_PALETTE_BG.get(palette, "#071122"),
            "theme": "scifi",
            "palette": palette,
            "gridSize": 10,
            "refreshSec": 0,
            "carouselSec": 15 if len(pg_objs) > 1 else 0,
            "mobileResponsive": True,
        },
        "pages": pg_objs,
        "widgets": pg_objs[0]["widgets"],
    }


def _ec(
    wid: str,
    wtype: str,
    title: str,
    x: int,
    y: int,
    w: int,
    h: int,
    dc: dict[str, Any] | None = None,
    style: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """构建启用离线 Apache ECharts 5 炫酷渲染的组件定义。"""
    st = {"renderer": "echarts", **(style or {})}
    return _w(wid, wtype, title, x, y, w, h, dc=dc, style=st, tech=True)


def _hdr_bar(wid: str, text: str, palette: str, badge_text: str) -> list[dict[str, Any]]:
    c1, c2 = _IND_THEME_ACCENT.get(palette, ("#38BDF8", "#818CF8"))
    return [
        _w(f"{wid}_head", "decoration", "主标题栏", 230, 6, 820, 50, {}, {"decoKind": "title_bar", "color": c1, "accentColor": c2, "textColor": "#F8FAFC", "fontSize": 20, "text": text}, tech=False),
        _w(f"{wid}_pulse", "decoration", "实时脉冲", 16, 12, 206, 38, {}, {"decoKind": "corner_pulse", "color": c1, "text": badge_text}, tech=False),
        _w(f"{wid}_clock", "clock", "系统时钟", 1058, 10, 206, 42, {}, {"showDate": True}),
    ]


def _upsert_ind(
    conn: sqlite3.Connection,
    table: str,
    name: str,
    code: str,
    cat: str,
    scene_code: str,
    desc: str,
    cfg: dict[str, Any],
    ts: str,
) -> None:
    cfg_with_ver = {**cfg, "seedVersion": INDUSTRY_SEED_VER}
    cfg_str = json.dumps(cfg_with_ver, ensure_ascii=False)
    row = conn.execute(f"SELECT id, config_json, scene_code FROM {table} WHERE code = ?", (code,)).fetchone()
    if not row:
        conn.execute(
            f"INSERT INTO {table} (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (name, code, cat, scene_code, desc, cfg_str, ts, ts),
        )
    else:
        try:
            old_cfg = json.loads(row["config_json"] or "{}")
            if old_cfg.get("seedVersion") != INDUSTRY_SEED_VER or row["scene_code"] != scene_code:
                conn.execute(
                    f"UPDATE {table} SET name = ?, scene_code = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                    (name, scene_code, desc, cfg_str, ts, row["id"]),
                )
        except Exception:
            pass


def init_industry_business_db() -> None:
    """幂等初始化 7 大行业独立业务示例库（data/industry_demo.db，共 14 张业务表）。"""
    db_path = get_industry_db_path()
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS traffic_corridors (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                corridor TEXT NOT NULL, origin_zone TEXT NOT NULL, dest_zone TEXT NOT NULL,
                flow_w REAL NOT NULL, avg_speed_kmh REAL NOT NULL, congest_idx REAL NOT NULL,
                ontime_pct REAL NOT NULL, incident_cnt INTEGER NOT NULL, lon REAL NOT NULL, lat REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS traffic_hourly (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hour_slot TEXT NOT NULL, metro_w REAL NOT NULL, bus_w REAL NOT NULL,
                ridehail_w REAL NOT NULL, car_w REAL NOT NULL, bike_w REAL NOT NULL,
                min_val REAL NOT NULL, q1_val REAL NOT NULL, med_val REAL NOT NULL, q3_val REAL NOT NULL, max_val REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS telecom_nodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                node_name TEXT NOT NULL, parent_core TEXT NOT NULL, region TEXT NOT NULL,
                throughput_gbps REAL NOT NULL, prb_pct REAL NOT NULL, cov_pct REAL NOT NULL,
                conn_w REAL NOT NULL, open_val REAL NOT NULL, close_val REAL NOT NULL, low_val REAL NOT NULL, high_val REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS telecom_trend (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL, g5_pb REAL NOT NULL, broadband_pb REAL NOT NULL,
                enterprise_pb REAL NOT NULL, iot_pb REAL NOT NULL, sat_pb REAL NOT NULL,
                latency_ms REAL NOT NULL, drop_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sports_athletes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                athlete TEXT NOT NULL, team TEXT NOT NULL, partner TEXT NOT NULL,
                points REAL NOT NULL, assists REAL NOT NULL, sprint_kmh REAL NOT NULL,
                stamina REAL NOT NULL, accuracy_pct REAL NOT NULL,
                open_val REAL NOT NULL, close_val REAL NOT NULL, low_val REAL NOT NULL, high_val REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sports_matches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                round_no TEXT NOT NULL, home_team TEXT NOT NULL, attend_pct REAL NOT NULL,
                ticket_w REAL NOT NULL, tv_view_w REAL NOT NULL, social_w REAL NOT NULL,
                pace_score REAL NOT NULL, convert_k REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ent_ips (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip_name TEXT NOT NULL, genre TEXT NOT NULL, channel TEXT NOT NULL,
                revenue_w REAL NOT NULL, heat_idx REAL NOT NULL, rating REAL NOT NULL,
                pay_rate_pct REAL NOT NULL, open_val REAL NOT NULL, close_val REAL NOT NULL, low_val REAL NOT NULL, high_val REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ent_daily_heat (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day_slot TEXT NOT NULL, movie_idx REAL NOT NULL, variety_idx REAL NOT NULL,
                game_idx REAL NOT NULL, live_idx REAL NOT NULL, anime_idx REAL NOT NULL,
                dau_w REAL NOT NULL, vip_new_w REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS hosp_departments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dept_name TEXT NOT NULL, division TEXT NOT NULL, referral_to TEXT NOT NULL,
                outpatient_cnt INTEGER NOT NULL, bed_occ_pct REAL NOT NULL,
                min_val REAL NOT NULL, q1_val REAL NOT NULL, med_val REAL NOT NULL, q3_val REAL NOT NULL, max_val REAL NOT NULL,
                surgery_cnt INTEGER NOT NULL, satisfy_pct REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS hosp_hourly_ops (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hour_slot TEXT NOT NULL, emergency_cnt INTEGER NOT NULL, clinic_cnt INTEGER NOT NULL,
                online_cnt INTEGER NOT NULL, inpatient_cnt INTEGER NOT NULL,
                wait_min REAL NOT NULL, rescue_pct REAL NOT NULL, insurance_w REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS const_projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                section_name TEXT NOT NULL, work_type TEXT NOT NULL, cost_target TEXT NOT NULL,
                progress_pct REAL NOT NULL, budget_w REAL NOT NULL,
                min_val REAL NOT NULL, q1_val REAL NOT NULL, med_val REAL NOT NULL, q3_val REAL NOT NULL, max_val REAL NOT NULL,
                safety_score REAL NOT NULL, env_score REAL NOT NULL, quality_score REAL NOT NULL, pm10 REAL NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS const_materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL, open_val REAL NOT NULL, close_val REAL NOT NULL,
                low_val REAL NOT NULL, high_val REAL NOT NULL, cement_price REAL NOT NULL,
                output_w REAL NOT NULL, rectify_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS edu_colleges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                college TEXT NOT NULL, discipline TEXT NOT NULL, grad_dest TEXT NOT NULL,
                students INTEGER NOT NULL, employ_pct REAL NOT NULL, faculty_pct REAL NOT NULL,
                moral_sc REAL NOT NULL, intel_sc REAL NOT NULL, phys_sc REAL NOT NULL, art_sc REAL NOT NULL, labor_sc REAL NOT NULL,
                research_w REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS edu_course_stats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                course TEXT NOT NULL, classes INTEGER NOT NULL,
                min_val REAL NOT NULL, q1_val REAL NOT NULL, med_val REAL NOT NULL, q3_val REAL NOT NULL, max_val REAL NOT NULL,
                mooc_k REAL NOT NULL, lab_k REAL NOT NULL, lab_heat REAL NOT NULL, finish_pct REAL NOT NULL
            );
            """
        )

        # 1. 交通数据
        if conn.execute("SELECT COUNT(*) FROM traffic_corridors").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO traffic_corridors (corridor, origin_zone, dest_zone, flow_w, avg_speed_kmh, congest_idx, ontime_pct, incident_cnt, lon, lat, status) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("机场高速主通道", "中心商务区", "国际航空港", 18.6, 72.4, 1.42, 96.8, 1, 121.62, 31.18, "正常"),
                    ("东西横贯快速路", "高新产业园", "中心商务区", 24.8, 34.6, 2.38, 84.5, 4, 121.45, 31.23, "拥堵"),
                    ("地铁1号线核心段", "城北居住区", "中心商务区", 42.5, 58.0, 1.25, 99.4, 0, 121.47, 31.25, "正常"),
                    ("滨江货运专线", "临港自贸区", "铁路物流港", 14.2, 64.8, 1.56, 94.2, 1, 121.74, 30.92, "正常"),
                    ("环城南高架桥", "大学城片区", "高新产业园", 21.4, 41.2, 2.05, 88.6, 3, 121.38, 31.12, "缓行"),
                    ("高铁枢纽接驳环线", "城西枢纽", "中心商务区", 29.3, 46.5, 1.88, 92.4, 2, 121.32, 31.20, "缓行"),
                    ("地铁4号线环线", "高新产业园", "临港自贸区", 33.8, 61.5, 1.18, 99.6, 0, 121.56, 31.15, "正常"),
                    ("跨江隧道北线", "城北居住区", "临港自贸区", 19.7, 38.4, 2.24, 86.1, 3, 121.52, 31.28, "拥堵"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM traffic_hourly").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO traffic_hourly (hour_slot, metro_w, bus_w, ridehail_w, car_w, bike_w, min_val, q1_val, med_val, q3_val, max_val) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("06:00", 8.2, 4.1, 1.8, 5.4, 2.1, 1.2, 2.0, 3.1, 4.2, 5.8),
                    ("08:00", 36.4, 16.2, 8.5, 22.8, 9.6, 4.5, 7.2, 11.4, 15.8, 22.5),
                    ("10:00", 21.5, 10.4, 6.2, 15.6, 6.4, 2.1, 3.6, 5.4, 7.8, 11.2),
                    ("12:00", 19.8, 9.8, 7.4, 14.2, 7.1, 2.4, 4.1, 6.0, 8.2, 12.0),
                    ("14:00", 18.6, 9.2, 6.8, 13.8, 5.9, 1.8, 3.2, 4.9, 6.9, 10.4),
                    ("16:00", 24.2, 11.8, 8.1, 17.5, 7.8, 3.0, 5.4, 8.2, 11.6, 16.8),
                    ("18:00", 39.8, 17.6, 10.4, 25.1, 10.8, 5.2, 8.8, 13.5, 18.4, 26.2),
                    ("20:00", 22.4, 8.9, 9.2, 14.6, 6.2, 2.2, 3.8, 5.6, 8.1, 12.6),
                    ("22:00", 11.6, 3.8, 6.4, 8.2, 3.0, 1.0, 1.8, 2.9, 4.4, 6.8),
                ],
            )

        # 2. 通信数据
        if conn.execute("SELECT COUNT(*) FROM telecom_nodes").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO telecom_nodes (node_name, parent_core, region, throughput_gbps, prb_pct, cov_pct, conn_w, open_val, close_val, low_val, high_val, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("东区5G-A超密簇", "华东算力核心", "华东", 184.5, 78.4, 99.2, 42.6, 6.2, 7.4, 5.1, 9.2, "正常"),
                    ("金融城毫米波站", "华东算力核心", "华东", 216.2, 86.8, 99.6, 54.2, 5.4, 8.1, 4.8, 10.5, "预警"),
                    ("京津干线核心网", "华北骨干核心", "华北", 248.0, 72.1, 98.8, 61.5, 7.8, 6.9, 5.8, 9.4, "正常"),
                    ("雄安算网融合节点", "华北骨干核心", "华北", 162.4, 64.5, 99.5, 34.8, 4.6, 5.2, 3.9, 6.8, "正常"),
                    ("湾区政企专线口", "华南边缘核心", "华南", 198.6, 82.6, 99.1, 48.2, 6.5, 7.9, 5.4, 11.2, "预警"),
                    ("海岛低轨卫星网关", "华南边缘核心", "华南", 94.2, 58.2, 94.6, 16.4, 18.2, 21.6, 15.4, 26.8, "正常"),
                    ("成渝智算中心互联", "西南算力核心", "西南", 176.8, 69.4, 98.4, 39.1, 8.4, 7.6, 6.2, 10.1, "正常"),
                    ("工业互联网专网A", "华东算力核心", "华东", 142.0, 74.2, 99.8, 28.9, 3.2, 3.8, 2.6, 4.9, "正常"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM telecom_trend").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO telecom_trend (month, g5_pb, broadband_pb, enterprise_pb, iot_pb, sat_pb, latency_ms, drop_pct) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("2026-01", 142, 210, 68, 24, 8, 9.4, 0.14),
                    ("2026-02", 156, 218, 72, 28, 9, 9.1, 0.13),
                    ("2026-03", 174, 225, 79, 33, 11, 8.7, 0.12),
                    ("2026-04", 192, 232, 84, 38, 13, 8.4, 0.11),
                    ("2026-05", 215, 240, 91, 44, 15, 8.0, 0.10),
                    ("2026-06", 238, 248, 98, 51, 18, 7.6, 0.09),
                    ("2026-07", 264, 256, 106, 58, 21, 7.3, 0.09),
                    ("2026-08", 289, 262, 114, 65, 24, 7.1, 0.08),
                    ("2026-09", 316, 268, 122, 72, 28, 6.8, 0.08),
                    ("2026-10", 342, 275, 131, 80, 32, 6.5, 0.07),
                ],
            )

        # 3. 体育数据
        if conn.execute("SELECT COUNT(*) FROM sports_athletes").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO sports_athletes (athlete, team, partner, points, assists, sprint_kmh, stamina, accuracy_pct, open_val, close_val, low_val, high_val, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("林锐锋", "星火雄鹰", "陈控卫", 28.4, 6.8, 33.6, 94.2, 54.6, 142, 168, 134, 182, "巅峰"),
                    ("陈控卫", "星火雄鹰", "周中锋", 19.2, 11.4, 32.1, 92.5, 49.8, 138, 161, 128, 176, "正常"),
                    ("周中锋", "星火雄鹰", "林锐锋", 21.6, 4.2, 28.8, 88.4, 62.4, 136, 165, 129, 179, "正常"),
                    ("赵飞翼", "飓风战队", "孙组织", 26.8, 5.9, 34.8, 95.6, 52.1, 145, 174, 138, 188, "巅峰"),
                    ("孙组织", "飓风战队", "吴铁闸", 17.5, 10.6, 31.4, 91.0, 48.2, 134, 158, 126, 171, "正常"),
                    ("吴铁闸", "飓风战队", "赵飞翼", 14.8, 3.8, 30.2, 93.8, 58.6, 132, 155, 122, 169, "正常"),
                    ("韩破军", "雷霆极光", "马核心", 24.9, 7.2, 33.2, 86.5, 51.4, 148, 178, 140, 191, "疲劳预警"),
                    ("马核心", "雷霆极光", "韩破军", 22.1, 8.9, 32.5, 90.4, 53.2, 139, 164, 130, 177, "正常"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM sports_matches").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO sports_matches (round_no, home_team, attend_pct, ticket_w, tv_view_w, social_w, pace_score, convert_k) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("第01轮", "星火雄鹰", 92.4, 486, 820, 310, 88.5, 142),
                    ("第02轮", "飓风战队", 88.6, 442, 760, 285, 86.2, 126),
                    ("第03轮", "雷霆极光", 85.2, 418, 710, 260, 84.8, 112),
                    ("第04轮", "星火雄鹰", 96.8, 562, 980, 420, 92.4, 98),
                    ("第05轮", "飓风战队", 94.1, 524, 910, 390, 90.6, 86),
                    ("第06轮", "雷霆极光", 91.5, 498, 860, 365, 89.2, 74),
                    ("第07轮", "星火雄鹰", 98.5, 648, 1140, 540, 95.1, 64),
                    ("第08轮", "飓风战队", 99.2, 695, 1280, 620, 96.4, 56),
                ],
            )

        # 4. 娱乐数据
        if conn.execute("SELECT COUNT(*) FROM ent_ips").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO ent_ips (ip_name, genre, channel, revenue_w, heat_idx, rating, pay_rate_pct, open_val, close_val, low_val, high_val, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("星际漂流记", "科幻电影", "全国院线", 18400, 96.4, 9.1, 18.6, 420, 560, 390, 610, "爆款"),
                    ("长安夜未央", "古装剧集", "流媒体VIP", 12600, 92.8, 8.8, 22.4, 310, 385, 295, 420, "热播"),
                    ("极光音乐节", "线下演出", "票务大麦", 6800, 88.5, 9.3, 34.2, 180, 240, 165, 268, "售罄"),
                    ("苍穹纪元Online", "开放世界游戏", "全平台商店", 24500, 98.2, 8.9, 14.8, 620, 740, 590, 795, "爆款"),
                    ("山海幻境录", "国风动漫", "流媒体VIP", 7900, 86.2, 9.2, 19.5, 195, 225, 180, 248, "热播"),
                    ("极限挑战营S9", "户外综艺", "短视频+长视频", 9400, 89.4, 8.4, 16.2, 260, 235, 210, 290, "平稳"),
                    ("暗影侦探社", "悬疑剧集", "流媒体VIP", 8600, 87.6, 8.9, 21.0, 210, 268, 198, 286, "热播"),
                    ("交响电音夜", "线下演出", "票务大麦", 4300, 81.4, 9.0, 29.8, 120, 148, 110, 165, "平稳"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM ent_daily_heat").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO ent_daily_heat (day_slot, movie_idx, variety_idx, game_idx, live_idx, anime_idx, dau_w, vip_new_w) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("Day01", 82, 64, 94, 48, 56, 420, 18.4),
                    ("Day02", 88, 68, 98, 54, 60, 448, 21.2),
                    ("Day03", 96, 74, 108, 68, 66, 512, 26.8),
                    ("Day04", 104, 79, 118, 82, 72, 568, 31.5),
                    ("Day05", 98, 76, 112, 74, 70, 534, 28.4),
                    ("Day06", 92, 72, 106, 62, 68, 496, 24.6),
                    ("Day07", 112, 86, 126, 94, 78, 624, 36.2),
                    ("Day08", 118, 90, 132, 98, 84, 658, 39.4),
                ],
            )

        # 5. 医院数据
        if conn.execute("SELECT COUNT(*) FROM hosp_departments").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO hosp_departments (dept_name, division, referral_to, outpatient_cnt, bed_occ_pct, min_val, q1_val, med_val, q3_val, max_val, surgery_cnt, satisfy_pct, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("急诊抢救中心", "急危重症部", "ICU重症监护", 640, 96.4, 1.0, 1.8, 2.6, 4.2, 7.5, 28, 96.2, "高压预警"),
                    ("心血管内科", "大内科部", "介入导管室", 820, 92.8, 3.0, 4.5, 6.2, 8.4, 12.0, 46, 97.4, "正常"),
                    ("骨科与创伤", "大外科部", "康复医学科", 710, 89.5, 4.0, 5.8, 7.6, 10.2, 15.0, 54, 96.8, "正常"),
                    ("肿瘤放化疗", "肿瘤中心", "日间病房", 590, 94.2, 2.0, 3.5, 5.4, 7.8, 14.0, 22, 97.9, "预警"),
                    ("儿科与新生儿", "妇儿医学部", "儿童发热门诊", 930, 86.2, 2.0, 3.0, 4.1, 5.6, 8.5, 14, 95.6, "正常"),
                    ("神经外科", "大外科部", "ICU重症监护", 410, 91.6, 5.0, 7.2, 9.8, 13.5, 21.0, 38, 98.1, "正常"),
                    ("呼吸与危重症", "大内科部", "康复医学科", 760, 93.4, 3.0, 4.8, 6.5, 9.1, 14.5, 16, 96.5, "预警"),
                    ("医学影像中心", "医技平台部", "MDT多学科会诊", 1180, 78.0, 0.5, 1.0, 1.5, 2.2, 3.5, 0, 98.4, "正常"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM hosp_hourly_ops").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO hosp_hourly_ops (hour_slot, emergency_cnt, clinic_cnt, online_cnt, inpatient_cnt, wait_min, rescue_pct, insurance_w) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("00:00", 42, 0, 18, 12, 8.5, 98.2, 14.2),
                    ("04:00", 36, 0, 12, 9, 7.2, 98.6, 11.6),
                    ("08:00", 68, 640, 142, 86, 22.4, 97.8, 92.5),
                    ("10:00", 84, 1120, 218, 114, 28.6, 97.5, 148.4),
                    ("12:00", 72, 420, 165, 58, 16.8, 98.1, 76.2),
                    ("14:00", 78, 960, 198, 94, 24.5, 97.9, 132.8),
                    ("16:00", 86, 780, 176, 72, 19.2, 98.4, 114.6),
                    ("20:00", 94, 180, 134, 38, 14.6, 97.6, 48.2),
                ],
            )

        # 6. 建筑数据
        if conn.execute("SELECT COUNT(*) FROM const_projects").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO const_projects (section_name, work_type, cost_target, progress_pct, budget_w, min_val, q1_val, med_val, q3_val, max_val, safety_score, env_score, quality_score, pm10, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("主塔核心筒标段", "主体结构", "高强钢材采购", 78.4, 12400, 48.2, 51.4, 54.6, 57.2, 60.8, 96.4, 91.2, 97.5, 52.4, "正常"),
                    ("深基坑支护工程", "地基基础", "盾构与支护班组", 94.6, 8600, 42.5, 45.8, 48.2, 50.6, 54.0, 92.8, 86.4, 95.8, 74.8, "预警"),
                    ("幕墙单元装配", "装饰幕墙", "光伏幕墙供应", 62.5, 9200, 44.0, 46.5, 49.4, 52.1, 55.2, 97.2, 94.5, 98.1, 41.2, "正常"),
                    ("机电BIM管综", "机电安装", "智能暖通设备", 69.2, 7400, 46.1, 48.8, 51.2, 53.8, 56.5, 98.0, 95.8, 97.2, 36.8, "正常"),
                    ("地下综合管廊", "市政配套", "预制管片厂", 85.0, 6800, 45.2, 48.0, 50.6, 53.4, 57.1, 95.1, 89.6, 96.4, 61.5, "正常"),
                    ("大跨钢桁架屋盖", "钢结构工程", "高强钢材采购", 54.8, 10800, 50.4, 53.2, 56.0, 58.6, 62.4, 94.5, 90.8, 98.4, 58.2, "正常"),
                    ("绿色屋顶景观", "园林环保", "海绵蓄水模块", 42.0, 3200, 38.4, 41.2, 43.8, 46.2, 49.5, 98.6, 97.4, 96.0, 29.4, "正常"),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM const_materials").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO const_materials (month, open_val, close_val, low_val, high_val, cement_price, output_w, rectify_pct) VALUES (?,?,?,?,?,?,?,?)",
                [
                    ("2026-01", 3820, 3890, 3760, 3940, 428, 3420, 95.4),
                    ("2026-02", 3890, 3960, 3840, 4020, 435, 3680, 96.1),
                    ("2026-03", 3960, 4120, 3910, 4180, 446, 4520, 96.8),
                    ("2026-04", 4120, 4050, 3980, 4190, 442, 4860, 97.2),
                    ("2026-05", 4050, 4180, 4010, 4260, 454, 5240, 97.6),
                    ("2026-06", 4180, 4090, 4020, 4240, 448, 5480, 98.1),
                    ("2026-07", 4090, 3980, 3910, 4140, 436, 5120, 98.4),
                    ("2026-08", 3980, 4140, 3940, 4210, 444, 5690, 98.8),
                ],
            )

        # 7. 教育数据
        if conn.execute("SELECT COUNT(*) FROM edu_colleges").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO edu_colleges (college, discipline, grad_dest, students, employ_pct, faculty_pct, moral_sc, intel_sc, phys_sc, art_sc, labor_sc, research_w) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("人工智能学院", "新工科", "重点科技企业", 2860, 97.4, 96.8, 92.4, 95.8, 86.2, 84.5, 89.0, 6840),
                    ("电气与能源学院", "新工科", "央企电网/深造", 2420, 96.8, 95.4, 94.2, 93.6, 88.4, 82.0, 92.5, 5920),
                    ("临床医学院", "生命医药", "三甲医院/规培", 1980, 95.6, 97.2, 95.8, 94.2, 87.0, 85.4, 93.8, 5480),
                    ("经济管理学院", "社科商学", "金融机构/咨询", 3120, 93.2, 92.6, 91.6, 90.4, 85.8, 88.2, 87.4, 2860),
                    ("数字艺术设计院", "人文艺术", "文创互联网", 1640, 92.4, 91.8, 90.8, 88.6, 84.5, 96.4, 91.2, 1940),
                    ("基础数学与物理", "基础理学", "国内外硕博深造", 1480, 96.2, 98.4, 93.5, 96.9, 85.2, 83.8, 86.5, 4620),
                    ("智能制造工程院", "新工科", "高端装备制造", 2240, 96.5, 94.8, 92.8, 92.4, 89.6, 81.6, 94.2, 4890),
                ],
            )
        if conn.execute("SELECT COUNT(*) FROM edu_course_stats").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO edu_course_stats (course, classes, min_val, q1_val, med_val, q3_val, max_val, mooc_k, lab_k, lab_heat, finish_pct) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [
                    ("机器学习导论", 18, 62, 76, 84, 91, 99, 14.8, 12.6, 94.2, 93.6),
                    ("电力系统分析", 14, 58, 72, 81, 89, 98, 11.2, 10.4, 89.5, 91.4),
                    ("数据结构算法", 24, 54, 71, 80, 88, 99, 18.6, 15.8, 96.4, 90.8),
                    ("临床诊断实训", 12, 66, 78, 86, 92, 98, 9.4, 8.9, 92.8, 96.2),
                    ("微观经济学", 20, 60, 74, 82, 89, 97, 13.5, 9.2, 82.4, 88.6),
                    ("工业数字孪生", 10, 64, 77, 85, 91, 98, 8.8, 8.2, 91.2, 94.5),
                    ("高等数学A", 32, 48, 68, 77, 86, 99, 24.2, 16.4, 87.6, 86.4),
                ],
            )

        conn.commit()
    finally:
        conn.close()


def seed_seven_industry_examples(conn: sqlite3.Connection, ts: str) -> None:
    """幂等预置 7 大全新行业场景（交通/通信/体育/娱乐/医院/建筑/教育）、14 套数据集、63 套模板与 7 套门户。"""
    init_industry_business_db()
    ind_db = str(get_industry_db_path())

    # 1. 注册 7 大新行业一级场景
    new_scenes = [
        ("traffic", "智慧交通出行", "城市全域路网态势、OD流向桑基、多方式潮汐客流、枢纽拓扑与高速公路拥堵热力分析", 80),
        ("telecom", "智慧通信算网", "5G-A/核心网拓扑、流量路由桑基、时延抖动K线、制式演进河流与基站健康热力监控", 90),
        ("sports", "智慧体育联赛", "职业联赛战况、球员五维平行坐标、传球力导拓扑、心率波动K线与票务转化分析", 100),
        ("entertainment", "文化娱乐生态", "影视/游戏/演出IP旭日分类、票房矩形树图、渠道归因桑基、热点词云与观众钟表玫瑰", 110),
        ("hospital", "智慧医院临床", "门急诊热力态势、科室病种旭日图、转诊桑基流向、住院日分位箱线与急诊抢救监控", 120),
        ("construction", "智慧建筑BIM", "工地塔吊/基坑安全涟漪、工程预算桑基、建材价格K线、混凝土强度箱线与多维质量评估", 130),
        ("education", "智慧教育校园", "学院专业旭日钻取、升学就业桑基、五育平行坐标画像、成绩箱线分布与慕课河流分析", 140),
    ]
    for sc, sn, sd, sord in new_scenes:
        if not conn.execute("SELECT id FROM scenes WHERE code = ?", (sc,)).fetchone():
            conn.execute(
                "INSERT INTO scenes (code, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (sc, sn, sd, sord, ts, ts),
            )

    # 2. 注册独立数据源「多行业综合示范库 (SQLite)」
    ds_name = "多行业综合示范库 (SQLite)"
    ds_row = conn.execute("SELECT id, config_json FROM datasources WHERE name = ?", (ds_name,)).fetchone()
    if not ds_row:
        cur = conn.execute(
            "INSERT INTO datasources (name, type, config_json, description, created_at, updated_at) VALUES (?, 'sqlite', ?, ?, ?, ?)",
            (ds_name, json.dumps({"path": ind_db}, ensure_ascii=False), "交通/通信/体育/娱乐/医院/建筑/教育 7大行业业务示范库", ts, ts),
        )
        ind_ds_id = cur.lastrowid
    else:
        ind_ds_id = ds_row["id"]
        try:
            cfg_old = json.loads(ds_row["config_json"] or "{}")
            if str(cfg_old.get("path") or "").lower().endswith("industry_demo.db") and cfg_old.get("path") != ind_db:
                conn.execute("UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?", (json.dumps({"path": ind_db}, ensure_ascii=False), ts, ind_ds_id))
        except Exception:
            pass

    # 3. 注册 14 套全中文语义 SQL 数据集（每行业 2 套）
    datasets_seed: list[tuple[str, str, str, str, dict[str, str]]] = [
        ("交通主干道与枢纽实时态势", "ind_traffic_corridors", "traffic", "SELECT corridor, origin_zone, dest_zone, flow_w, avg_speed_kmh, congest_idx, ontime_pct, incident_cnt, lon, lat, status FROM traffic_corridors ORDER BY flow_w DESC",
         {"corridor": "主通道", "origin_zone": "起点片区", "dest_zone": "终点片区", "flow_w": "流量(万)", "avg_speed_kmh": "均速(km/h)", "congest_idx": "拥堵指数", "ontime_pct": "准点率(%)", "incident_cnt": "事件数", "lon": "经度", "lat": "纬度", "status": "状态"}),
        ("交通24小时多方式客流与延误分位", "ind_traffic_hourly", "traffic", "SELECT hour_slot, metro_w, bus_w, ridehail_w, car_w, bike_w, min_val, q1_val, med_val, q3_val, max_val FROM traffic_hourly ORDER BY hour_slot",
         {"hour_slot": "时段", "metro_w": "地铁(万)", "bus_w": "公交(万)", "ridehail_w": "网约车(万)", "car_w": "自驾(万)", "bike_w": "慢行(万)", "min_val": "最小延误", "q1_val": "P25延误", "med_val": "中位延误", "q3_val": "P75延误", "max_val": "最大延误"}),

        ("通信5G基站与核心网元实时监测", "ind_telecom_nodes", "telecom", "SELECT node_name, parent_core, region, throughput_gbps, prb_pct, cov_pct, conn_w, open_val, close_val, low_val, high_val, status FROM telecom_nodes ORDER BY throughput_gbps DESC",
         {"node_name": "网元节点", "parent_core": "上级核心", "region": "大区", "throughput_gbps": "吞吐(Gbps)", "prb_pct": "PRB(%)", "cov_pct": "覆盖率(%)", "conn_w": "连接(万)", "open_val": "时延初", "close_val": "时延末", "low_val": "最低时延", "high_val": "峰值时延", "status": "状态"}),
        ("通信多制式流量演进与时延趋势", "ind_telecom_trend", "telecom", "SELECT month, g5_pb, broadband_pb, enterprise_pb, iot_pb, sat_pb, latency_ms, drop_pct FROM telecom_trend ORDER BY month",
         {"month": "月份", "g5_pb": "5G(PB)", "broadband_pb": "宽带(PB)", "enterprise_pb": "专线(PB)", "iot_pb": "物联网(PB)", "sat_pb": "卫星(PB)", "latency_ms": "均时延(ms)", "drop_pct": "掉话率(%)"}),

        ("体育运动员多维战力与心率区间", "ind_sports_athletes", "sports", "SELECT athlete, team, partner, points, assists, sprint_kmh, stamina, accuracy_pct, open_val, close_val, low_val, high_val, status FROM sports_athletes ORDER BY points DESC",
         {"athlete": "球员", "team": "战队", "partner": "搭档核心", "points": "场均得分", "assists": "助攻", "sprint_kmh": "冲刺(km/h)", "stamina": "体能分", "accuracy_pct": "命中率(%)", "open_val": "赛前心率", "close_val": "赛末心率", "low_val": "低谷心率", "high_val": "峰值心率", "status": "状态"}),
        ("体育赛季上座率、票务与转化统计", "ind_sports_matches", "sports", "SELECT round_no, home_team, attend_pct, ticket_w, tv_view_w, social_w, pace_score, convert_k FROM sports_matches ORDER BY round_no",
         {"round_no": "轮次", "home_team": "主场战队", "attend_pct": "上座率(%)", "ticket_w": "票房(万)", "tv_view_w": "收视(万)", "social_w": "社媒(万)", "pace_score": "节奏分", "convert_k": "转化(千)"}),

        ("娱乐全媒体IP营收、口碑与波动", "ind_ent_ips", "entertainment", "SELECT ip_name, genre, channel, revenue_w, heat_idx, rating, pay_rate_pct, open_val, close_val, low_val, high_val, status FROM ent_ips ORDER BY revenue_w DESC",
         {"ip_name": "IP名称", "genre": "赛道品类", "channel": "发行渠道", "revenue_w": "营收(万)", "heat_idx": "热度指数", "rating": "评分", "pay_rate_pct": "付费率(%)", "open_val": "日初热度", "close_val": "日末热度", "low_val": "日低谷", "high_val": "日峰值", "status": "状态"}),
        ("娱乐多品类每日热度潮汐与DAU", "ind_ent_daily", "entertainment", "SELECT day_slot, movie_idx, variety_idx, game_idx, live_idx, anime_idx, dau_w, vip_new_w FROM ent_daily_heat ORDER BY day_slot",
         {"day_slot": "周期", "movie_idx": "电影热度", "variety_idx": "综艺热度", "game_idx": "游戏热度", "live_idx": "演出热度", "anime_idx": "动漫热度", "dau_w": "DAU(万)", "vip_new_w": "新增VIP(万)"}),

        ("医院临床科室运营、转诊与住院日", "ind_hosp_depts", "hospital", "SELECT dept_name, division, referral_to, outpatient_cnt, bed_occ_pct, min_val, q1_val, med_val, q3_val, max_val, surgery_cnt, satisfy_pct, status FROM hosp_departments ORDER BY outpatient_cnt DESC",
         {"dept_name": "科室", "division": "学部", "referral_to": "转诊去向", "outpatient_cnt": "日均门诊", "bed_occ_pct": "床位率(%)", "min_val": "最短住院", "q1_val": "P25住院", "med_val": "中位住院", "q3_val": "P75住院", "max_val": "最长住院", "surgery_cnt": "手术台次", "satisfy_pct": "满意度(%)", "status": "状态"}),
        ("医院24小时门急诊流量与抢救监测", "ind_hosp_hourly", "hospital", "SELECT hour_slot, emergency_cnt, clinic_cnt, online_cnt, inpatient_cnt, wait_min, rescue_pct, insurance_w FROM hosp_hourly_ops ORDER BY hour_slot",
         {"hour_slot": "时段", "emergency_cnt": "急诊量", "clinic_cnt": "门诊量", "online_cnt": "互联网诊疗", "inpatient_cnt": "住院收治", "wait_min": "候诊(分)", "rescue_pct": "抢救成功(%)", "insurance_w": "医保(万)"}),

        ("建筑工地BIM标段进度、安全与强度", "ind_const_projects", "construction", "SELECT section_name, work_type, cost_target, progress_pct, budget_w, min_val, q1_val, med_val, q3_val, max_val, safety_score, env_score, quality_score, pm10, status FROM const_projects ORDER BY budget_w DESC",
         {"section_name": "标段名称", "work_type": "工程大类", "cost_target": "资金流向", "progress_pct": "进度(%)", "budget_w": "预算(万)", "min_val": "强度Min", "q1_val": "强度Q1", "med_val": "强度Med", "q3_val": "强度Q3", "max_val": "强度Max", "safety_score": "安全分", "env_score": "环保分", "quality_score": "质量分", "pm10": "扬尘PM10", "status": "状态"}),
        ("建筑大宗建材价格K线与产值统计", "ind_const_materials", "construction", "SELECT month, open_val, close_val, low_val, high_val, cement_price, output_w, rectify_pct FROM const_materials ORDER BY month",
         {"month": "月份", "open_val": "钢材月初", "close_val": "钢材月末", "low_val": "月最低", "high_val": "月最高", "cement_price": "水泥均价", "output_w": "产值(万)", "rectify_pct": "整改率(%)"}),

        ("教育学院五育综合画像与毕业去向", "ind_edu_colleges", "education", "SELECT college, discipline, grad_dest, students, employ_pct, faculty_pct, moral_sc, intel_sc, phys_sc, art_sc, labor_sc, research_w FROM edu_colleges ORDER BY students DESC",
         {"college": "学院名称", "discipline": "学科门类", "grad_dest": "毕业去向", "students": "在校生", "employ_pct": "就业率(%)", "faculty_pct": "师资达标(%)", "moral_sc": "德育分", "intel_sc": "智育分", "phys_sc": "体育分", "art_sc": "美育分", "labor_sc": "劳育分", "research_w": "科研(万)"}),
        ("教育核心课程成绩箱线与慕课活跃", "ind_edu_courses", "education", "SELECT course, classes, min_val, q1_val, med_val, q3_val, max_val, mooc_k, lab_k, lab_heat, finish_pct FROM edu_course_stats ORDER BY mooc_k DESC",
         {"course": "课程名称", "classes": "班级数", "min_val": "最低分", "q1_val": "P25分", "med_val": "中位分", "q3_val": "P75分", "max_val": "最高分", "mooc_k": "慕课(千)", "lab_k": "实训(千)", "lab_heat": "实验热度", "finish_pct": "完课率(%)"}),
    ]
    for nm, cd, sc, sql_txt, fdict in datasets_seed:
        fj, fmj = _fm(fdict)
        ex = conn.execute("SELECT id FROM datasets WHERE code = ?", (cd,)).fetchone()
        if not ex:
            conn.execute(
                """
                INSERT INTO datasets (datasource_id, name, code, type, scene_code, query_text, params_json, fields_json, field_meta_json, config_json, created_at, updated_at)
                VALUES (?, ?, ?, 'sql', ?, ?, '[]', ?, ?, '{"cacheTtl":30}', ?, ?)
                """,
                (ind_ds_id, nm, cd, sc, sql_txt, fj, fmj, ts, ts),
            )
        else:
            conn.execute(
                "UPDATE datasets SET datasource_id = ?, name = ?, scene_code = ?, query_text = ?, fields_json = ?, field_meta_json = ?, updated_at = ? WHERE id = ?",
                (ind_ds_id, nm, sc, sql_txt, fj, fmj, ts, ex["id"]),
            )

    # =========================================================================
    # 4. 逐行业构建 3 大屏 + 3 表单 + 3 正式文档（7 × 9 = 63 套）+ 7 套门户
    # =========================================================================
    portals_spec: list[tuple[str, str, str, list[str], list[str], list[str]]] = []

    def _seed_one_industry(
        sc: str,
        cn_name: str,
        palette: str,
        ds1: str,
        ds2: str,
        dashboards: list[tuple[str, str, str, list[tuple[str, list[dict[str, Any]]]]]],
        reports: list[tuple[str, str, str, list[dict[str, Any]]]],
        docs: list[tuple[str, str, str, dict[str, Any]]],
    ) -> None:
        bi_codes, rpt_codes, doc_codes = [], [], []
        for nm, cd, desc, pages in dashboards:
            _upsert_ind(conn, "dashboards", nm, cd, f"ind_{sc}", sc, desc, _ind_dash(pages, palette), ts)
            bi_codes.append(cd)
        for nm, cd, desc, sheets in reports:
            _upsert_ind(conn, "reports", nm, cd, f"ind_{sc}", sc, desc, _report_cfg(nm, [ds1, ds2], [], sheets), ts)
            rpt_codes.append(cd)
        for nm, cd, desc, dcfg in docs:
            _upsert_ind(conn, "documents", nm, cd, f"ind_{sc}", sc, desc, dcfg, ts)
            doc_codes.append(cd)
        portals_spec.append((f"portal_ind_{sc}", f"{cn_name}综合示范门户", sc, bi_codes, rpt_codes, doc_codes))

    # ==================== 行业 1：智慧交通出行 (traffic) ====================
    _seed_one_industry(
        "traffic", "智慧交通出行", "traffic", "ind_traffic_corridors", "ind_traffic_hourly",
        dashboards=[
            ("城市全域交通态势与OD流向指挥舱", "bi_ind_traffic_cmd", "霓虹琥珀双页指挥舱：桑基OD客流 + 涟漪拥堵气泡 + 多方式主题河流 + 热力矩阵", [
                ("全域交通OD态势主屏", [
                    *_hdr_bar("tr1", "城市全域交通态势与 OD 流向指挥舱", "traffic", "交管中枢 · 实时感知"),
                    _w("tr1_mq", "marquee", "路况播报", 16, 62, 1248, 32, {}, {"text": "【实时路况】地铁1/4号线准点率 99.5% · 东西横贯快速路晚高峰拥堵指数 2.38 建议绕行 · 机场高速通行畅通 72.4 km/h"}),
                    _ec("tr1_sk", "ec_sankey", "片区 OD 通勤流向桑基图", 16, 104, 430, 290, {"datasetCode": "ind_traffic_corridors", "sourceField": "origin_zone", "targetField": "dest_zone", "valueField": "flow_w"}),
                    _ec("tr1_es", "ec_effect_scatter", "通道车速 vs 拥堵涟漪告警图", 458, 104, 412, 290, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "xNumField": "avg_speed_kmh", "yNumField": "congest_idx", "sizeField": "flow_w"}),
                    _ec("tr1_gg", "gauge", "路网综合准点率仪表", 882, 104, 186, 188, {"datasetCode": "ind_traffic_corridors", "yField": "ontime_pct"}, {"max": 100, "unit": "%"}),
                    _w("tr1_st", "status", "主干道告警状态灯", 1080, 104, 184, 188, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "status"}),
                    _w("tr1_k1", "kpi", "总监测客流 (万)", 882, 304, 186, 90, {"datasetCode": "ind_traffic_corridors", "valueField": "flow_w"}, {"agg": "sum", "unit": "万"}),
                    _w("tr1_k2", "kpi", "路网均速 (km/h)", 1080, 304, 184, 90, {"datasetCode": "ind_traffic_corridors", "valueField": "avg_speed_kmh"}, {"agg": "avg", "unit": "km/h"}),
                    _ec("tr1_rv", "ec_themeriver", "24小时多方式出行潮汐主题河流", 16, 406, 720, 300, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yFields": ["metro_w", "bus_w", "ridehail_w", "car_w", "bike_w"]}),
                    _w("tr1_tb", "table", "核心通道实时监测台账", 748, 406, 516, 300, {"datasetCode": "ind_traffic_corridors", "columns": ["corridor", "flow_w", "avg_speed_kmh", "congest_idx", "ontime_pct", "status"]}),
                ]),
                ("多方式客流延误分位屏", [
                    *_hdr_bar("tr1b", "24小时多方式出行结构与高峰延误分析", "traffic", "潮汐分析 · 双页轮播"),
                    _ec("tr1b_hm", "ec_heatmap", "时段 × 出行方式热度矩阵", 16, 70, 620, 310, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yFields": ["metro_w", "bus_w", "ridehail_w", "car_w", "bike_w"]}),
                    _ec("tr1b_bx", "ec_boxplot", "全天各时段通行延误五数箱线 (分)", 648, 70, 616, 310, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot"}),
                    _ec("tr1b_ln", "line", "地铁与自驾高峰对比流光曲线", 16, 392, 1248, 314, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yFields": ["metro_w", "car_w", "bus_w"]}),
                ]),
            ]),
            ("交通枢纽换乘拓扑与准点象形大屏", "bi_ind_traffic_hub", "中心环形换乘拓扑 + 极坐标客流玫瑰 + 象形准点电池柱 + 双轴流光图", [
                ("枢纽拓扑与准点屏", [
                    *_hdr_bar("tr2", "城市交通枢纽换乘拓扑与准点率评估大屏", "traffic", "枢纽调度 · 拓扑可视"),
                    _ec("tr2_gr", "ec_graph", "片区走廊换乘网络关系拓扑", 16, 70, 440, 315, {"datasetCode": "ind_traffic_corridors", "sourceField": "origin_zone", "targetField": "dest_zone", "valueField": "flow_w"}),
                    _ec("tr2_pl", "ec_polar", "全天时段极坐标客流放射玫瑰", 468, 70, 380, 315, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yFields": ["metro_w", "car_w"]}),
                    _ec("tr2_pc", "ec_pictorial", "各主通道准点率象形电池柱 (%)", 860, 70, 404, 315, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "ontime_pct"}),
                    _ec("tr2_cb", "combo", "通道流量与平均车速双轴分析", 16, 398, 760, 308, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yFields": ["flow_w", "avg_speed_kmh"]}),
                    _ec("tr2_pi", "pie", "走廊流量南丁格尔玫瑰占比", 788, 398, 476, 308, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "flow_w"}, {"rose": True}),
                ]),
            ]),
            ("高速与主干道拥堵热力诊断屏", "bi_ind_traffic_diag", "全幅二维热力 + 延误箱线 + 走廊流量矩形树图 + 告警轮播卡", [
                ("拥堵诊断与预警屏", [
                    *_hdr_bar("tr3", "主干道拥堵热力诊断与高峰延误预警屏", "traffic", "拥堵诊断 · 精准治堵"),
                    _ec("tr3_hm", "ec_heatmap", "24小时多模式交通负荷热力图", 16, 70, 720, 310, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yFields": ["metro_w", "bus_w", "ridehail_w", "car_w", "bike_w"]}),
                    _ec("tr3_tm", "ec_treemap", "各主通道运力流量矩形树图", 748, 70, 516, 310, {"datasetCode": "ind_traffic_corridors", "groupField": "origin_zone", "xField": "corridor", "yField": "flow_w"}),
                    _ec("tr3_bx", "ec_boxplot", "各时段路网延误箱线离群分布", 16, 392, 620, 314, {"datasetCode": "ind_traffic_hourly", "xField": "hour_slot"}),
                    _w("tr3_cc", "carousel_card", "重点走廊实时指标轮播卡", 648, 392, 616, 314, {"datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "avg_speed_kmh", "yField2": "congest_idx"}),
                ]),
            ]),
        ],
        reports=[
            ("城市交通主通道实时路况监测表", "rpt_ind_traffic_rt", "8大主干道流量、均速、拥堵指数与准点率实时汇总表", [
                _make_sheet("路况实时台账", "#00E5FF", "城市主干道与枢纽实时运行监测表", "数据来源：ind_traffic_corridors · 拥堵指数 >= 2.0 自动红色预警", [
                    ("通道名称", "#{ind_traffic_corridors.corridor}", "left", ""), ("起点片区", "#{ind_traffic_corridors.origin_zone}", "center", ""), ("终点片区", "#{ind_traffic_corridors.dest_zone}", "center", ""),
                    ("流量(万)", "#{ind_traffic_corridors.flow_w}", "right", "number1"), ("均速(km/h)", "#{ind_traffic_corridors.avg_speed_kmh}", "right", "number1"), ("拥堵指数", "#{ind_traffic_corridors.congest_idx}", "right", "number2"),
                    ("准点率(%)", "#{ind_traffic_corridors.ontime_pct}", "right", "number1"), ("状态", "#{ind_traffic_corridors.status}", "center", ""),
                ], {3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=AVERAGE(G4:G4)"}, warn_col_idx=5, warn_threshold=2.0),
            ]),
            ("全天多方式客流分担与延误统计表", "rpt_ind_traffic_hourly", "地铁/公交/网约车/自驾/慢行分时段客流及延误中位数统计表", [
                _make_sheet("分时客流", "#3B82F6", "24小时多方式交通客流分担统计表", "数据来源：ind_traffic_hourly", [
                    ("时段", "#{ind_traffic_hourly.hour_slot}", "center", ""), ("地铁(万)", "#{ind_traffic_hourly.metro_w}", "right", "number1"), ("公交(万)", "#{ind_traffic_hourly.bus_w}", "right", "number1"),
                    ("网约车(万)", "#{ind_traffic_hourly.ridehail_w}", "right", "number1"), ("自驾(万)", "#{ind_traffic_hourly.car_w}", "right", "number1"), ("中位延误(分)", "#{ind_traffic_hourly.med_val}", "right", "number1"),
                ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)"}),
            ]),
            ("重点拥堵点治理与运力调度台账", "rpt_ind_traffic_dispatch", "面向交管与公交集团的联动疏导与事件处置归档表", [
                _make_sheet("疏导调度", "#FF9F1C", "重点通道事件处置与运力调度台账", "数据来源：ind_traffic_corridors", [
                    ("通道名称", "#{ind_traffic_corridors.corridor}", "left", ""), ("起点片区", "#{ind_traffic_corridors.origin_zone}", "center", ""), ("事件数", "#{ind_traffic_corridors.incident_cnt}", "right", "number0"),
                    ("拥堵指数", "#{ind_traffic_corridors.congest_idx}", "right", "number2"), ("准点率(%)", "#{ind_traffic_corridors.ontime_pct}", "right", "number1"), ("处置状态", "#{ind_traffic_corridors.status}", "center", ""),
                ], {2: "=SUM(C4:C4)", 3: "=MAX(D4:D4)", 4: "=AVERAGE(E4:E4)"}),
            ]),
        ],
        docs=[
            ("城市全域交通运行月度综合分析报告", "doc_ind_traffic_monthly", "含OD流量摘要、拥堵对比图、双业务明细表与治堵建议", _prod_doc(
                "城市全域交通运行月度综合分析报告", "TRF-2026-12", "智慧交通运行监测中心 · 数据源：ind_traffic_*", "城市交通月度运行报告",
                "监测 #{ind_traffic_corridors.count()} 条核心通道总客流 #{ind_traffic_corridors.sum(flow_w)} 万人次，平均车速 #{ind_traffic_corridors.avg(avg_speed_kmh)} km/h，平均准点率 #{ind_traffic_corridors.avg(ontime_pct)}%。",
                [{"label": "总流量(万)", "expr": "#{ind_traffic_corridors.sum(flow_w)}"}, {"label": "均速(km/h)", "expr": "#{ind_traffic_corridors.avg(avg_speed_kmh)}"}, {"label": "准点率(%)", "expr": "#{ind_traffic_corridors.avg(ontime_pct)}"}, {"label": "高峰延误(分)", "expr": "#{ind_traffic_hourly.max(max_val)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各主干道交通流量对比 (万)", "datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "flow_w", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "24小时地铁客流潮汐走势 (万)", "datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yField": "metro_w", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：核心通道运行实时清单", "datasetCode": "ind_traffic_corridors", "columns": ["corridor", "origin_zone", "dest_zone", "flow_w", "avg_speed_kmh", "congest_idx", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：分时段多方式客流分担表", "datasetCode": "ind_traffic_hourly", "columns": ["hour_slot", "metro_w", "bus_w", "ridehail_w", "car_w", "med_val"], "maxRows": 10},
                "整体运行平稳，轨道交通承担核心通勤主力，东西横贯快速路与跨江隧道北线早晚高峰仍呈潮汐式拥堵。",
                "建议：1）晚高峰增开地铁1/4号线加密班次；2）对东西横贯快速路实施动态可变车道与匝道信号协调。", "智慧交通运行监测中心",
            )),
            ("主干道拥堵成因与信号配时优化专报", "doc_ind_traffic_congest", "聚焦常发拥堵瓶颈与延误分位评估", _prod_doc(
                "主干道拥堵成因与信号配时优化专报", "TRF-OPT-2026", "拥堵治理专题 · 数据源：ind_traffic_corridors", "主干道治堵专报",
                "当前路网最高拥堵指数达 #{ind_traffic_corridors.max(congest_idx)}，累计监测事件 #{ind_traffic_corridors.sum(incident_cnt)} 起，需重点攻坚快速路合流区。",
                [{"label": "最高拥堵", "expr": "#{ind_traffic_corridors.max(congest_idx)}"}, {"label": "累计事件", "expr": "#{ind_traffic_corridors.sum(incident_cnt)}"}, {"label": "最低均速", "expr": "#{ind_traffic_corridors.min(avg_speed_kmh)}"}, {"label": "最高延误", "expr": "#{ind_traffic_hourly.max(max_val)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各通道拥堵指数排行", "datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "congest_idx", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "全天中位延误变化曲线 (分)", "datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yField": "med_val", "height": 190},
                {"id": "t1", "type": "table", "title": "拥堵瓶颈与事件排查清单", "datasetCode": "ind_traffic_corridors", "columns": ["corridor", "avg_speed_kmh", "congest_idx", "incident_cnt", "status"], "maxRows": 10}, None,
                "拥堵高度集中于 08:00 与 18:00 双峰时段，小客车单车占道效率偏低是核心诱因。",
                "措施：推进公交专用道潮汐开放与高架入口绿波自适应控制。", "交通信号优化专班",
            )),
            ("重大节假日综合交通保通应急预案", "doc_ind_traffic_plan", "含枢纽接驳保障清单与应急签审栏", _prod_doc(
                "重大节假日综合交通保通应急预案", "TRF-EMG-2026", "应急保障归档 · 数据源：ind_traffic_hourly", "节假日保通应急预案",
                "节假日预计轨道与枢纽接驳客流增幅超 35%，已全面梳理 #{ind_traffic_corridors.count()} 条主通道应急分流方案。",
                [{"label": "地铁峰值(万)", "expr": "#{ind_traffic_hourly.max(metro_w)}"}, {"label": "自驾峰值(万)", "expr": "#{ind_traffic_hourly.max(car_w)}"}, {"label": "准点基线(%)", "expr": "#{ind_traffic_corridors.avg(ontime_pct)}"}, {"label": "保障走廊", "expr": "#{ind_traffic_corridors.count()}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各时段网约车与公交运力需求", "datasetCode": "ind_traffic_hourly", "xField": "hour_slot", "yField": "bus_w", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "核心走廊准点率基线 (%)", "datasetCode": "ind_traffic_corridors", "xField": "corridor", "yField": "ontime_pct", "height": 190},
                {"id": "t1", "type": "table", "title": "保通重点走廊责任矩阵", "datasetCode": "ind_traffic_corridors", "columns": ["corridor", "origin_zone", "dest_zone", "ontime_pct", "status"], "maxRows": 10}, None,
                "机场高速与高铁枢纽接驳环线为核心保通节点，须确保应急清障 10 分钟内到场。",
                "执行：建立公安交管、地铁集团与气象局三方联合值守机制。", "市综合交通应急指挥部",
            )),
        ],
    )

    # ==================== 行业 2：智慧通信算网 (telecom) ====================
    _seed_one_industry(
        "telecom", "智慧通信算网", "telecom", "ind_telecom_nodes", "ind_telecom_trend",
        dashboards=[
            ("5G-A与算力核心网拓扑指挥中心", "bi_ind_telecom_cmd", "赛博量子紫青双页大屏：力导核心网拓扑 + 流量桑基 + 带宽矩形树图 + PRB仪表", [
                ("核心网拓扑与流量主屏", [
                    *_hdr_bar("tc1", "5G-A 与算力核心网拓扑态势指挥中心", "telecom", "算网中枢 · 毫秒感知"),
                    _ec("tc1_gr", "ec_graph", "核心网元与骨干算力拓扑图", 16, 68, 430, 320, {"datasetCode": "ind_telecom_nodes", "sourceField": "node_name", "targetField": "parent_core", "valueField": "throughput_gbps"}),
                    _ec("tc1_sk", "ec_sankey", "区域网元→骨干核心流量桑基", 458, 68, 420, 320, {"datasetCode": "ind_telecom_nodes", "sourceField": "region", "targetField": "parent_core", "valueField": "throughput_gbps"}),
                    _ec("tc1_gg", "gauge", "全网平均 PRB 利用率", 890, 68, 184, 198, {"datasetCode": "ind_telecom_nodes", "yField": "prb_pct"}, {"max": 100, "unit": "%"}),
                    _w("tc1_st", "status", "核心节点健康矩阵", 1086, 68, 178, 198, {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "status"}),
                    _w("tc1_k1", "kpi", "总吞吐量 (Gbps)", 890, 278, 184, 110, {"datasetCode": "ind_telecom_nodes", "valueField": "throughput_gbps"}, {"agg": "sum", "unit": "G"}),
                    _w("tc1_k2", "kpi", "在线终端 (万)", 1086, 278, 178, 110, {"datasetCode": "ind_telecom_nodes", "valueField": "conn_w"}, {"agg": "sum", "unit": "万"}),
                    _ec("tc1_tm", "ec_treemap", "各网元吞吐容量矩形树图", 16, 400, 610, 306, {"datasetCode": "ind_telecom_nodes", "groupField": "region", "xField": "node_name", "yField": "throughput_gbps"}),
                    _ec("tc1_es", "ec_effect_scatter", "PRB负荷 vs 连接规模涟漪热点", 638, 400, 626, 306, {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "xNumField": "prb_pct", "yNumField": "throughput_gbps", "sizeField": "conn_w"}),
                ]),
                ("多制式算网演进副屏", [
                    *_hdr_bar("tc1b", "5G / 宽带 / 政企专线 / 物联网 / 卫星流量演进", "telecom", "制式迁移 · 趋势洞察"),
                    _ec("tc1b_rv", "ec_themeriver", "多制式通信流量主题河流演变 (PB)", 16, 70, 1248, 320, {"datasetCode": "ind_telecom_trend", "xField": "month", "yFields": ["g5_pb", "broadband_pb", "enterprise_pb", "iot_pb", "sat_pb"]}),
                    _ec("tc1b_cb", "combo", "5G流量增长与端到端时延下降双轴", 16, 402, 760, 304, {"datasetCode": "ind_telecom_trend", "xField": "month", "yFields": ["g5_pb", "latency_ms"]}),
                    _w("tc1b_tb", "table", "月度网络质量考核台账", 788, 402, 476, 304, {"datasetCode": "ind_telecom_trend", "columns": ["month", "g5_pb", "enterprise_pb", "latency_ms", "drop_pct"]}),
                ]),
            ]),
            ("全网时延抖动K线与制式迁移河流屏", "bi_ind_telecom_jitter", "时延波动K线 + 5G覆盖象形电池柱 + 多制式主题河流 + 水球可用率", [
                ("时延K线与覆盖屏", [
                    *_hdr_bar("tc2", "全网端到端时延抖动 K 线与 5G 覆盖态势屏", "telecom", "SLA 保障 · 抖动追踪"),
                    _ec("tc2_kd", "ec_candlestick", "各核心节点时延抖动区间 K 线 (ms)", 16, 70, 650, 310, {"datasetCode": "ind_telecom_nodes", "xField": "node_name"}),
                    _ec("tc2_pc", "ec_pictorial", "各节点 5G 覆盖率象形柱 (%)", 678, 70, 380, 310, {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "cov_pct"}),
                    _w("tc2_lq", "liquid", "平均覆盖水位", 1070, 70, 194, 310, {"datasetCode": "ind_telecom_nodes", "valueField": "cov_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
                    _ec("tc2_rv", "ec_themeriver", "10个月多制式业务流量主题河流 (PB)", 16, 392, 1248, 314, {"datasetCode": "ind_telecom_trend", "xField": "month", "yFields": ["g5_pb", "broadband_pb", "enterprise_pb", "iot_pb", "sat_pb"]}),
                ]),
            ]),
            ("基站多维性能平行坐标与热力监控屏", "bi_ind_telecom_heat", "多维平行坐标剖析 + 节点多指标热力矩阵 + 极坐标吞吐玫瑰 + 实时台账", [
                ("多维性能剖析屏", [
                    *_hdr_bar("tc3", "基站集群多维性能平行坐标与热力监控屏", "telecom", "网络优化 · 多维画像"),
                    _ec("tc3_pr", "ec_parallel", "8大核心网元多维性能平行坐标", 16, 70, 740, 310, {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yFields": ["throughput_gbps", "prb_pct", "cov_pct", "conn_w", "high_val"]}),
                    _ec("tc3_pl", "ec_polar", "核心节点吞吐量极坐标玫瑰", 768, 70, 496, 310, {"datasetCode": "ind_telecom_nodes", "xField": "node_name", "yFields": ["throughput_gbps", "prb_pct"]}),
                    _ec("tc3_hm", "ec_heatmap", "月度各制式业务负载热力矩阵", 16, 392, 620, 314, {"datasetCode": "ind_telecom_trend", "xField": "month", "yFields": ["g5_pb", "broadband_pb", "enterprise_pb", "iot_pb", "sat_pb"]}),
                    _w("tc3_tb", "table", "网元节点实时性能遥测表", 648, 392, 616, 314, {"datasetCode": "ind_telecom_nodes", "columns": ["node_name", "region", "throughput_gbps", "prb_pct", "cov_pct", "status"]}),
                ]),
            ]),
        ],
        reports=[
            ("5G核心网元吞吐与PRB负荷实时表", "rpt_ind_telecom_nodes", "网元吞吐、PRB利用率、覆盖率与时延峰值汇总表", [
                _make_sheet("网元监测", "#06B6D4", "5G-A 与核心网元实时性能监测表", "数据来源：ind_telecom_nodes · PRB >= 80% 自动标红预警", [
                    ("网元节点", "#{ind_telecom_nodes.node_name}", "left", ""), ("上级核心", "#{ind_telecom_nodes.parent_core}", "center", ""), ("大区", "#{ind_telecom_nodes.region}", "center", ""),
                    ("吞吐(Gbps)", "#{ind_telecom_nodes.throughput_gbps}", "right", "number1"), ("PRB(%)", "#{ind_telecom_nodes.prb_pct}", "right", "number1"), ("覆盖率(%)", "#{ind_telecom_nodes.cov_pct}", "right", "number1"),
                    ("连接(万)", "#{ind_telecom_nodes.conn_w}", "right", "number1"), ("状态", "#{ind_telecom_nodes.status}", "center", ""),
                ], {3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)"}, warn_col_idx=4, warn_threshold=80.0),
            ]),
            ("多制式业务流量与SLA质量月报", "rpt_ind_telecom_trend", "5G/宽带/政企专线/物联网/卫星月度流量与时延考核表", [
                _make_sheet("月度流量SLA", "#A855F7", "多制式通信流量与端到端 SLA 统计表", "数据来源：ind_telecom_trend", [
                    ("月份", "#{ind_telecom_trend.month}", "center", ""), ("5G(PB)", "#{ind_telecom_trend.g5_pb}", "right", "number1"), ("宽带(PB)", "#{ind_telecom_trend.broadband_pb}", "right", "number1"),
                    ("专线(PB)", "#{ind_telecom_trend.enterprise_pb}", "right", "number1"), ("物联网(PB)", "#{ind_telecom_trend.iot_pb}", "right", "number1"), ("均时延(ms)", "#{ind_telecom_trend.latency_ms}", "right", "number2"),
                ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)"}),
            ]),
            ("高负荷基站扩容与频谱调优台账", "rpt_ind_telecom_expand", "面向网络优化部的扩容清单与峰值时延跟踪表", [
                _make_sheet("扩容台账", "#38BDF8", "高负荷基站扩容与频谱调优工单表", "数据来源：ind_telecom_nodes", [
                    ("网元节点", "#{ind_telecom_nodes.node_name}", "left", ""), ("PRB(%)", "#{ind_telecom_nodes.prb_pct}", "right", "number1"), ("最低时延", "#{ind_telecom_nodes.low_val}", "right", "number1"),
                    ("峰值时延", "#{ind_telecom_nodes.high_val}", "right", "number1"), ("状态", "#{ind_telecom_nodes.status}", "center", ""),
                ], {1: "=MAX(B4:B4)", 2: "=MIN(C4:C4)", 3: "=MAX(D4:D4)"}),
            ]),
        ],
        docs=[
            ("5G-A与算力网络运行质量月度报告", "doc_ind_telecom_monthly", "网元吞吐、时延SLA与制式演进正式报告", _prod_doc(
                "5G-A与算力网络运行质量月度报告", "TEL-2026-12", "网络运营中心 NOC · 数据源：ind_telecom_*", "通信算网月度质量报告",
                "全网 #{ind_telecom_nodes.count()} 座骨干网元总吞吐 #{ind_telecom_nodes.sum(throughput_gbps)} Gbps，平均 PRB 利用率 #{ind_telecom_nodes.avg(prb_pct)}%，5G 累计流量达 #{ind_telecom_trend.sum(g5_pb)} PB。",
                [{"label": "总吞吐(G)", "expr": "#{ind_telecom_nodes.sum(throughput_gbps)}"}, {"label": "均PRB(%)", "expr": "#{ind_telecom_nodes.avg(prb_pct)}"}, {"label": "5G流量(PB)", "expr": "#{ind_telecom_trend.sum(g5_pb)}"}, {"label": "均时延(ms)", "expr": "#{ind_telecom_trend.avg(latency_ms)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "10个月5G流量增长曲线 (PB)", "datasetCode": "ind_telecom_trend", "xField": "month", "yField": "g5_pb", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "核心网元吞吐量排行 (Gbps)", "datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "throughput_gbps", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：骨干网元实时性能清单", "datasetCode": "ind_telecom_nodes", "columns": ["node_name", "parent_core", "throughput_gbps", "prb_pct", "cov_pct", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：多制式流量与时延统计表", "datasetCode": "ind_telecom_trend", "columns": ["month", "g5_pb", "broadband_pb", "enterprise_pb", "latency_ms", "drop_pct"], "maxRows": 10},
                "全网掉话率稳定下降至 0.07%，端到端时延进入 6.5ms 级别；金融城毫米波站与湾区政企口 PRB 超 82% 需扩容。",
                "建议：1）开启金融城载波聚合与动态频谱共享；2）为海岛低轨卫星网关增加边缘缓存以降低抖动。", "算力网络运营中心",
            )),
            ("高负荷核心网元扩容与切片评估报告", "doc_ind_telecom_slice", "工业专网与毫米波站点扩容专项评估", _prod_doc(
                "高负荷核心网元扩容与切片评估报告", "TEL-CAP-2026", "容量规划专题 · 数据源：ind_telecom_nodes", "网络扩容评估报告",
                "监测到最高 PRB 负荷 #{ind_telecom_nodes.max(prb_pct)}%，总连接规模 #{ind_telecom_nodes.sum(conn_w)} 万终端，需提前部署 5G-A 三载波聚合。",
                [{"label": "峰值PRB(%)", "expr": "#{ind_telecom_nodes.max(prb_pct)}"}, {"label": "均覆盖(%)", "expr": "#{ind_telecom_nodes.avg(cov_pct)}"}, {"label": "总连接(万)", "expr": "#{ind_telecom_nodes.sum(conn_w)}"}, {"label": "最大抖动", "expr": "#{ind_telecom_nodes.max(high_val)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各节点 PRB 利用率对比 (%)", "datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "prb_pct", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各节点覆盖率分布 (%)", "datasetCode": "ind_telecom_nodes", "xField": "node_name", "yField": "cov_pct", "height": 190},
                {"id": "t1", "type": "table", "title": "网元扩容优先级清单", "datasetCode": "ind_telecom_nodes", "columns": ["node_name", "region", "prb_pct", "conn_w", "high_val", "status"], "maxRows": 10}, None,
                "华东与华南核心商圈潮汐话务突出，工业互联网专网时延控制在 4.9ms 以内达到产线级 SLA。",
                "计划：下月完成金融城与湾区政企口 200MHz 带宽升级。", "无线网络规划部",
            )),
            ("骨干光缆与核心网元容灾演练报告", "doc_ind_telecom_dr", "多活容灾切换与掉话率保障归档", _prod_doc(
                "骨干光缆与核心网元容灾演练报告", "TEL-DR-2026", "安全容灾归档 · 数据源：ind_telecom_trend", "核心网容灾演练报告",
                "本季度全网平均掉话率 #{ind_telecom_trend.avg(drop_pct)}%，最低端到端时延 #{ind_telecom_trend.min(latency_ms)} ms，双平面倒换业务零感知。",
                [{"label": "均掉话(%)", "expr": "#{ind_telecom_trend.avg(drop_pct)}"}, {"label": "最低时延", "expr": "#{ind_telecom_trend.min(latency_ms)}"}, {"label": "专线总量", "expr": "#{ind_telecom_trend.sum(enterprise_pb)}"}, {"label": "物联网PB", "expr": "#{ind_telecom_trend.sum(iot_pb)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "端到端平均时延优化趋势 (ms)", "datasetCode": "ind_telecom_trend", "xField": "month", "yField": "latency_ms", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "全网掉话率压降曲线 (%)", "datasetCode": "ind_telecom_trend", "xField": "month", "yField": "drop_pct", "height": 190},
                {"id": "t1", "type": "table", "title": "月度SLA指标核验明细", "datasetCode": "ind_telecom_trend", "columns": ["month", "enterprise_pb", "sat_pb", "latency_ms", "drop_pct"], "maxRows": 10}, None,
                "卫星回传与陆地光缆异构冗余链路在模拟中断演练中 38ms 内完成保护倒换。",
                "持续完善自动化 AIOps 根因定位规则库。", "网络安全生产委员会",
            )),
        ],
    )

    # ==================== 行业 3：智慧体育联赛 (sports) ====================
    _seed_one_industry(
        "sports", "智慧体育联赛", "sports", "ind_sports_athletes", "ind_sports_matches",
        dashboards=[
            ("职业联赛实时战况与球员多维战力舱", "bi_ind_sports_cmd", "热血竞技红金双页舱：平行坐标多维战力 + 传球力导拓扑 + 极坐标玫瑰 + 涟漪得分热点", [
                ("球员多维战力指挥屏", [
                    *_hdr_bar("sp1", "职业联赛实时战况与球员多维战力指挥舱", "sports", "赛事数据 · 鹰眼追踪"),
                    _ec("sp1_pr", "ec_parallel", "核心球员五维战力平行坐标画像", 16, 68, 630, 310, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yFields": ["points", "assists", "sprint_kmh", "stamina", "accuracy_pct"]}),
                    _ec("sp1_gr", "ec_graph", "场上战术传球与搭档连线拓扑", 658, 68, 390, 310, {"datasetCode": "ind_sports_athletes", "sourceField": "athlete", "targetField": "partner", "valueField": "assists"}),
                    _w("sp1_k1", "kpi", "场均最高得分", 1060, 68, 204, 96, {"datasetCode": "ind_sports_athletes", "valueField": "points"}, {"agg": "max", "unit": "分"}),
                    _w("sp1_k2", "kpi", "最高冲刺时速", 1060, 174, 204, 96, {"datasetCode": "ind_sports_athletes", "valueField": "sprint_kmh"}, {"agg": "max", "unit": "km/h"}),
                    _w("sp1_st", "status", "球员体能状态灯", 1060, 280, 204, 98, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "status"}),
                    _ec("sp1_es", "ec_effect_scatter", "冲刺速度 vs 得分效率涟漪热点", 16, 390, 440, 316, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "xNumField": "sprint_kmh", "yNumField": "points", "sizeField": "accuracy_pct"}),
                    _ec("sp1_pl", "ec_polar", "球员得分与体能极坐标放射玫瑰", 468, 390, 370, 316, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yFields": ["points", "assists"]}),
                    _w("sp1_tb", "table", "联赛核心球员实时技术统计", 850, 390, 414, 316, {"datasetCode": "ind_sports_athletes", "columns": ["athlete", "team", "points", "assists", "accuracy_pct", "status"]}),
                ]),
                ("赛事商业与收视副屏", [
                    *_hdr_bar("sp1b", "赛季上座率、票务营收与全网收视热度", "sports", "商业运营 · 实时同步"),
                    _ec("sp1b_cb", "combo", "轮次票房营收与上座率双轴", 16, 70, 740, 310, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yFields": ["ticket_w", "attend_pct"]}),
                    _ec("sp1b_fn", "funnel", "赛事观赛粉丝商业转化漏斗", 768, 70, 496, 310, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "convert_k"}),
                    _ec("sp1b_rv", "ec_themeriver", "票务 / 收视 / 社媒热度主题河流", 16, 392, 1248, 314, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yFields": ["ticket_w", "tv_view_w", "social_w"]}),
                ]),
            ]),
            ("赛事票务营收、转化漏斗与热度波浪屏", "bi_ind_sports_biz", "象形上座率电池柱 + 粉丝漏斗 + 主题河流 + 战队票房树图", [
                ("商业票务运营屏", [
                    *_hdr_bar("sp2", "职业联赛票务营收、上座率与全网传播屏", "sports", "票务商业 · 热度追踪"),
                    _ec("sp2_pc", "ec_pictorial", "各轮次球场满座率象形电池柱 (%)", 16, 70, 460, 310, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "attend_pct"}),
                    _ec("sp2_fn", "funnel", "轮次商业购票转化漏斗", 488, 70, 360, 310, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "convert_k"}),
                    _ec("sp2_tm", "ec_treemap", "各主场战队票房贡献矩形树图", 860, 70, 404, 310, {"datasetCode": "ind_sports_matches", "groupField": "home_team", "xField": "round_no", "yField": "ticket_w"}),
                    _ec("sp2_rv", "ec_themeriver", "8轮赛事票房/收视/社媒声量河流", 16, 392, 820, 314, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yFields": ["ticket_w", "tv_view_w", "social_w"]}),
                    _ec("sp2_gg", "gauge", "赛季平均上座率仪表", 848, 392, 416, 314, {"datasetCode": "ind_sports_matches", "yField": "attend_pct"}, {"max": 100, "unit": "%"}),
                ]),
            ]),
            ("运动员心率区间K线与体能监测评估屏", "bi_ind_sports_bio", "心率波动K线 + 得分分布箱线 + 六维雷达 + 冲刺排行", [
                ("运动科学体能屏", [
                    *_hdr_bar("sp3", "运动员赛中生理心率区间 K 线与体能评估屏", "sports", "运动科学 · 伤病预警"),
                    _ec("sp3_kd", "ec_candlestick", "主力球员赛中心率波动 K 线 (bpm)", 16, 70, 640, 310, {"datasetCode": "ind_sports_athletes", "xField": "athlete"}),
                    _ec("sp3_rd", "radar", "核心球员体能雷达对比", 668, 70, 320, 310, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "stamina"}),
                    _w("sp3_lq", "liquid", "全队平均体能储备", 1000, 70, 264, 310, {"datasetCode": "ind_sports_athletes", "valueField": "stamina"}, {"agg": "avg", "max": 100, "unit": "%"}),
                    _ec("sp3_bx", "ec_boxplot", "各轮次比赛节奏分箱线离散度", 16, 392, 620, 314, {"datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "pace_score"}),
                    _w("sp3_pg", "progress", "球员场均得分排行榜", 648, 392, 616, 314, {"datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "points"}),
                ]),
            ]),
        ],
        reports=[
            ("职业联赛主力球员技术统计总表", "rpt_ind_sports_stats", "得分、助攻、冲刺、体能与命中率综合统计表", [
                _make_sheet("球员技术统计", "#F43F5E", "职业联赛核心球员赛季技术统计表", "数据来源：ind_sports_athletes", [
                    ("球员", "#{ind_sports_athletes.athlete}", "left", ""), ("所属战队", "#{ind_sports_athletes.team}", "center", ""), ("得分", "#{ind_sports_athletes.points}", "right", "number1"),
                    ("助攻", "#{ind_sports_athletes.assists}", "right", "number1"), ("冲刺(km/h)", "#{ind_sports_athletes.sprint_kmh}", "right", "number1"), ("体能分", "#{ind_sports_athletes.stamina}", "right", "number1"),
                    ("命中率(%)", "#{ind_sports_athletes.accuracy_pct}", "right", "number1"), ("状态", "#{ind_sports_athletes.status}", "center", ""),
                ], {2: "=AVERAGE(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=MAX(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=AVERAGE(G4:G4)"}),
            ]),
            ("赛季轮次票务营收与收视统计表", "rpt_ind_sports_biz", "8轮比赛上座率、票务与转播数据核算表", [
                _make_sheet("票务收视", "#FACC15", "职业联赛轮次票务营收与全网收视表", "数据来源：ind_sports_matches", [
                    ("轮次", "#{ind_sports_matches.round_no}", "center", ""), ("主场战队", "#{ind_sports_matches.home_team}", "center", ""), ("上座率(%)", "#{ind_sports_matches.attend_pct}", "right", "number1"),
                    ("票房(万)", "#{ind_sports_matches.ticket_w}", "right", "number1"), ("收视(万)", "#{ind_sports_matches.tv_view_w}", "right", "number0"), ("社媒互动(万)", "#{ind_sports_matches.social_w}", "right", "number0"),
                ], {2: "=AVERAGE(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)"}),
            ]),
            ("运动员心率负荷与疲劳预警台账", "rpt_ind_sports_bio", "峰值心率超 185bpm 预警提示的队医巡检台账", [
                _make_sheet("体能预警", "#FB923C", "运动员生理心率与伤病防控巡检台账", "数据来源：ind_sports_athletes · 峰值心率 >= 185 自动预警", [
                    ("球员", "#{ind_sports_athletes.athlete}", "left", ""), ("战队", "#{ind_sports_athletes.team}", "center", ""), ("赛前心率", "#{ind_sports_athletes.open_val}", "right", "number0"),
                    ("峰值心率", "#{ind_sports_athletes.high_val}", "right", "number0"), ("体能分", "#{ind_sports_athletes.stamina}", "right", "number1"), ("医疗评估", "#{ind_sports_athletes.status}", "center", ""),
                ], {2: "=AVERAGE(C4:C4)", 3: "=MAX(D4:D4)", 4: "=AVERAGE(E4:E4)"}, warn_col_idx=3, warn_threshold=185.0),
            ]),
        ],
        docs=[
            ("职业联赛阶段技战术与商业运营报告", "doc_ind_sports_season", "含球员效率、票务汇总双表与战术分析", _prod_doc(
                "职业联赛阶段技战术与商业运营报告", "SPT-2026-S1", "联赛数据实验室 · 数据源：ind_sports_*", "职业联赛综合分析报告",
                "本阶段共统计 #{ind_sports_matches.count()} 轮焦点赛事，累计票房 #{ind_sports_matches.sum(ticket_w)} 万元，平均上座率 #{ind_sports_matches.avg(attend_pct)}%，主力球员场均得分 #{ind_sports_athletes.avg(points)} 分。",
                [{"label": "累计票房(万)", "expr": "#{ind_sports_matches.sum(ticket_w)}"}, {"label": "均上座(%)", "expr": "#{ind_sports_matches.avg(attend_pct)}"}, {"label": "均得分", "expr": "#{ind_sports_athletes.avg(points)}"}, {"label": "最高冲刺", "expr": "#{ind_sports_athletes.max(sprint_kmh)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "主力球员场均得分对比", "datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "points", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "赛季各轮次票房营收走势 (万)", "datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "ticket_w", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：主力球员技术统计清单", "datasetCode": "ind_sports_athletes", "columns": ["athlete", "team", "points", "assists", "sprint_kmh", "accuracy_pct", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：轮次商业运营与收视台账", "datasetCode": "ind_sports_matches", "columns": ["round_no", "home_team", "attend_pct", "ticket_w", "tv_view_w", "social_w"], "maxRows": 10},
                "星火雄鹰与飓风战队双核连线效率领先联盟，第 7/8 轮焦点战上座率突破 98% 创赛季新高。",
                "建议：1）针对韩破军峰值心率偏高安排轮休恢复；2）决赛阶段开放二层看台联名票套提升客单价。", "联盟竞赛与数据中心",
            )),
            ("重点运动员生理机能与伤病预警报告", "doc_ind_sports_bio", "队医与体能教练专用生理监测评估报告", _prod_doc(
                "重点运动员生理机能与伤病预警报告", "SPT-BIO-2026", "运动医学中心 · 数据源：ind_sports_athletes", "体能与伤病预警报告",
                "监测 #{ind_sports_athletes.count()} 名主力球员，平均体能分 #{ind_sports_athletes.avg(stamina)}，最高心率达 #{ind_sports_athletes.max(high_val)} bpm。",
                [{"label": "均体能分", "expr": "#{ind_sports_athletes.avg(stamina)}"}, {"label": "峰值心率", "expr": "#{ind_sports_athletes.max(high_val)}"}, {"label": "均命中(%)", "expr": "#{ind_sports_athletes.avg(accuracy_pct)}"}, {"label": "监测人数", "expr": "#{ind_sports_athletes.count()}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "球员赛中峰值心率对比 (bpm)", "datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "high_val", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "球员体能储备评估", "datasetCode": "ind_sports_athletes", "xField": "athlete", "yField": "stamina", "height": 190},
                {"id": "t1", "type": "table", "title": "运动员生理负荷明细表", "datasetCode": "ind_sports_athletes", "columns": ["athlete", "team", "open_val", "high_val", "stamina", "status"], "maxRows": 10}, None,
                "雷霆极光核心韩破军连续高强度对抗触发疲劳预警，需介入冷疗与营养补剂方案。",
                "执行：严格控制训练心率区间不超过 175bpm，赛后 24 小时复测乳酸指标。", "联盟运动医学组",
            )),
            ("联赛票务增长与全网媒体传播复盘", "doc_ind_sports_media", "面向赞助商与媒体版权方的复盘报告", _prod_doc(
                "联赛票务增长与全网媒体传播复盘", "SPT-MED-2026", "商业版权中心 · 数据源：ind_sports_matches", "商业传播复盘报告",
                "8 轮累计全网收视 #{ind_sports_matches.sum(tv_view_w)} 万人次，社媒互动 #{ind_sports_matches.sum(social_w)} 万次，单轮最高票房 #{ind_sports_matches.max(ticket_w)} 万元。",
                [{"label": "总收视(万)", "expr": "#{ind_sports_matches.sum(tv_view_w)}"}, {"label": "社媒互动", "expr": "#{ind_sports_matches.sum(social_w)}"}, {"label": "峰值票房", "expr": "#{ind_sports_matches.max(ticket_w)}"}, {"label": "最高上座", "expr": "#{ind_sports_matches.max(attend_pct)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "全网转播收视增长趋势 (万)", "datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "tv_view_w", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各轮次社媒互动量 (万)", "datasetCode": "ind_sports_matches", "xField": "round_no", "yField": "social_w", "height": 190},
                {"id": "t1", "type": "table", "title": "商业传播KPI达标核验表", "datasetCode": "ind_sports_matches", "columns": ["round_no", "home_team", "ticket_w", "tv_view_w", "social_w", "attend_pct"], "maxRows": 10}, None,
                "短视频二创与球星连线集锦显著拉动社媒曝光，带动后半程票房环比攀升 43%。",
                "规划：下赛季推出虚拟观赛席位与 AI 实时战术弹幕权益包。", "商业开发与版权部",
            )),
        ],
    )

    # ==================== 行业 4：文化娱乐生态 (entertainment) ====================
    _seed_one_industry(
        "entertainment", "文化娱乐生态", "entertainment", "ind_ent_ips", "ind_ent_daily",
        dashboards=[
            ("全媒体内容生态与IP票房矩阵大屏", "bi_ind_ent_cmd", "霓虹流光洋红双页屏：多层旭日品类 + 矩形树图票房矩阵 + 主题河流 + 热门IP词云", [
                ("IP生态全景主屏", [
                    *_hdr_bar("en1", "全媒体内容生态与 IP 票房热度矩阵大屏", "entertainment", "文娱大盘 · 实时脉冲"),
                    _ec("en1_sb", "ec_sunburst", "全媒体赛道 → 头部 IP 旭日钻取图", 16, 68, 390, 316, {"datasetCode": "ind_ent_ips", "groupField": "genre", "xField": "ip_name", "yField": "revenue_w"}),
                    _ec("en1_tm", "ec_treemap", "头部 IP 综合营收面积矩阵 (万)", 418, 68, 490, 316, {"datasetCode": "ind_ent_ips", "groupField": "genre", "xField": "ip_name", "yField": "revenue_w"}),
                    _w("en1_wc", "wordcloud", "爆款 IP 权重热词云", 920, 68, 344, 210, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "heat_idx"}),
                    _w("en1_k1", "kpi", "大盘总营收 (万)", 920, 290, 166, 94, {"datasetCode": "ind_ent_ips", "valueField": "revenue_w"}, {"agg": "sum", "unit": "万"}),
                    _w("en1_k2", "kpi", "平均口碑评分", 1098, 290, 166, 94, {"datasetCode": "ind_ent_ips", "valueField": "rating"}, {"agg": "avg", "unit": "分"}),
                    _ec("en1_rv", "ec_themeriver", "电影 / 综艺 / 游戏 / 演出 / 动漫热度主题河流", 16, 396, 820, 310, {"datasetCode": "ind_ent_daily", "xField": "day_slot", "yFields": ["movie_idx", "variety_idx", "game_idx", "live_idx", "anime_idx"]}),
                    _w("en1_tb", "table", "实时爆款 IP 综合榜单", 848, 396, 416, 310, {"datasetCode": "ind_ent_ips", "columns": ["ip_name", "genre", "revenue_w", "rating", "status"]}),
                ]),
                ("用户增长与VIP转化副屏", [
                    *_hdr_bar("en1b", "流媒体 DAU 走势与新增 VIP 商业变现", "entertainment", "用户增长 · 付费洞察"),
                    _ec("en1b_cb", "combo", "日活 DAU 与新增 VIP 会员双轴", 16, 70, 760, 310, {"datasetCode": "ind_ent_daily", "xField": "day_slot", "yFields": ["dau_w", "vip_new_w"]}),
                    _ec("en1b_pi", "pie", "各发行渠道营收南丁格尔玫瑰", 788, 70, 476, 310, {"datasetCode": "ind_ent_ips", "xField": "channel", "yField": "revenue_w"}, {"rose": True}),
                    _ec("en1b_hm", "ec_heatmap", "8日各内容赛道热度矩阵", 16, 392, 1248, 314, {"datasetCode": "ind_ent_daily", "xField": "day_slot", "yFields": ["movie_idx", "variety_idx", "game_idx", "live_idx", "anime_idx"]}),
                ]),
            ]),
            ("渠道归因桑基与IP热度波动K线屏", "bi_ind_ent_flow", "品类→渠道桑基归因 + 热度日波动K线 + 付费率转化漏斗 + IP关系图谱", [
                ("渠道归因与波动屏", [
                    *_hdr_bar("en2", "全渠道发行归因桑基与 IP 热度 K 线大屏", "entertainment", "宣发归因 · 波动监测"),
                    _ec("en2_sk", "ec_sankey", "内容品类 → 发行渠道营收归因桑基", 16, 70, 450, 312, {"datasetCode": "ind_ent_ips", "sourceField": "genre", "targetField": "channel", "valueField": "revenue_w"}),
                    _ec("en2_kd", "ec_candlestick", "各头部 IP 单日热度波动 K 线", 478, 70, 460, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name"}),
                    _ec("en2_fn", "funnel", "头部 IP 付费转化漏斗 (%)", 950, 70, 314, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "pay_rate_pct"}),
                    _ec("en2_gr", "ec_graph", "IP × 发行渠道生态关联拓扑", 16, 394, 610, 312, {"datasetCode": "ind_ent_ips", "sourceField": "ip_name", "targetField": "channel", "valueField": "heat_idx"}),
                    _ec("en2_pc", "ec_pictorial", "各 IP 热度指数象形能量柱", 638, 394, 626, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "heat_idx"}),
                ]),
            ]),
            ("演出热点涟漪与观众活跃钟表玫瑰屏", "bi_ind_ent_live", "口碑×热度涟漪气泡 + 极坐标活跃玫瑰 + 营收分位箱线 + 热门轮播卡", [
                ("热点涟漪与口碑屏", [
                    *_hdr_bar("en3", "文娱热点涟漪气泡与观众活跃极坐标玫瑰屏", "entertainment", "口碑洞察 · 爆款预测"),
                    _ec("en3_es", "ec_effect_scatter", "口碑评分 vs 热度指数涟漪气泡", 16, 70, 520, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "xNumField": "rating", "yNumField": "heat_idx", "sizeField": "revenue_w"}),
                    _ec("en3_pl", "ec_polar", "8日电影与游戏热度极坐标玫瑰", 548, 70, 360, 312, {"datasetCode": "ind_ent_daily", "xField": "day_slot", "yFields": ["movie_idx", "game_idx"]}),
                    _ec("en3_bx", "ec_boxplot", "多赛道热度分位盒须图", 920, 70, 344, 312, {"datasetCode": "ind_ent_ips", "xField": "genre", "yField": "heat_idx"}),
                    _w("en3_cc", "carousel_card", "爆款 IP 核心指标轮播卡", 16, 394, 610, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "revenue_w", "yField2": "rating"}),
                    _ec("en3_pr", "ec_parallel", "头部 IP 多维商业表现平行坐标", 638, 394, 626, 312, {"datasetCode": "ind_ent_ips", "xField": "ip_name", "yFields": ["revenue_w", "heat_idx", "rating", "pay_rate_pct"]}),
                ]),
            ]),
        ],
        reports=[
            ("全媒体头部IP票房营收与口碑明细表", "rpt_ind_ent_ips", "影视/游戏/综艺/演出多赛道营收、热度与付费率汇总", [
                _make_sheet("IP商业总账", "#EC4899", "全媒体头部 IP 营收与口碑监测明细表", "数据来源：ind_ent_ips", [
                    ("IP名称", "#{ind_ent_ips.ip_name}", "left", ""), ("赛道品类", "#{ind_ent_ips.genre}", "center", ""), ("发行渠道", "#{ind_ent_ips.channel}", "center", ""),
                    ("营收(万)", "#{ind_ent_ips.revenue_w}", "right", "number0"), ("热度指数", "#{ind_ent_ips.heat_idx}", "right", "number1"), ("口碑评分", "#{ind_ent_ips.rating}", "right", "number1"),
                    ("付费率(%)", "#{ind_ent_ips.pay_rate_pct}", "right", "number1"), ("状态", "#{ind_ent_ips.status}", "center", ""),
                ], {3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=AVERAGE(G4:G4)"}),
            ]),
            ("多赛道每日热度与VIP会员增长表", "rpt_ind_ent_daily", "8周期五大赛道热度指数与DAU/新增VIP报表", [
                _make_sheet("每日大盘", "#8B5CF6", "文娱多赛道每日热度与会员拉新统计表", "数据来源：ind_ent_daily", [
                    ("周期", "#{ind_ent_daily.day_slot}", "center", ""), ("电影热度", "#{ind_ent_daily.movie_idx}", "right", "number1"), ("游戏热度", "#{ind_ent_daily.game_idx}", "right", "number1"),
                    ("演出热度", "#{ind_ent_daily.live_idx}", "right", "number1"), ("DAU(万)", "#{ind_ent_daily.dau_w}", "right", "number1"), ("新增VIP(万)", "#{ind_ent_daily.vip_new_w}", "right", "number1"),
                ], {1: "=AVERAGE(B4:B4)", 2: "=AVERAGE(C4:C4)", 4: "=AVERAGE(E4:E4)", 5: "=SUM(F4:F4)"}),
            ]),
            ("文娱宣发渠道ROI与付费转化评估表", "rpt_ind_ent_roi", "渠道归因、日峰值热度与商业转化评估台账", [
                _make_sheet("渠道转化", "#F472B6", "全渠道发行宣发转化与峰值监测表", "数据来源：ind_ent_ips", [
                    ("IP名称", "#{ind_ent_ips.ip_name}", "left", ""), ("发行渠道", "#{ind_ent_ips.channel}", "center", ""), ("日低谷", "#{ind_ent_ips.low_val}", "right", "number0"),
                    ("日峰值", "#{ind_ent_ips.high_val}", "right", "number0"), ("付费率(%)", "#{ind_ent_ips.pay_rate_pct}", "right", "number1"),
                ], {2: "=MIN(C4:C4)", 3: "=MAX(D4:D4)", 4: "=AVERAGE(E4:E4)"}),
            ]),
        ],
        docs=[
            ("全媒体文娱IP商业化运营月度报告", "doc_ind_ent_monthly", "跨赛道营收、DAU拉新与爆款复盘报告", _prod_doc(
                "全媒体文娱IP商业化运营月度报告", "ENT-2026-12", "内容生态研究院 · 数据源：ind_ent_*", "文娱生态运营月报",
                "监测 #{ind_ent_ips.count()} 部重点 IP 累计创收 #{ind_ent_ips.sum(revenue_w)} 万元，平均口碑 #{ind_ent_ips.avg(rating)} 分；流媒体累计新增 VIP #{ind_ent_daily.sum(vip_new_w)} 万人。",
                [{"label": "总营收(万)", "expr": "#{ind_ent_ips.sum(revenue_w)}"}, {"label": "均口碑", "expr": "#{ind_ent_ips.avg(rating)}"}, {"label": "新增VIP(万)", "expr": "#{ind_ent_daily.sum(vip_new_w)}"}, {"label": "峰值DAU", "expr": "#{ind_ent_daily.max(dau_w)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "头部 IP 综合营收排行 (万)", "datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "revenue_w", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "平台 DAU 增长曲线 (万)", "datasetCode": "ind_ent_daily", "xField": "day_slot", "yField": "dau_w", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：头部IP商业表现总表", "datasetCode": "ind_ent_ips", "columns": ["ip_name", "genre", "channel", "revenue_w", "rating", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：每日活跃与会员增长表", "datasetCode": "ind_ent_daily", "columns": ["day_slot", "movie_idx", "game_idx", "dau_w", "vip_new_w"], "maxRows": 10},
                "开放世界游戏《苍穹纪元Online》与科幻片《星际漂流记》领跑双赛道，线下音乐节售罄率 100% 展现高溢价能力。",
                "建议：推动高口碑动漫与游戏跨界联动皮肤，延长头部 IP 生命周期。", "文娱战略与内容运营部",
            )),
            ("流媒体付费转化与内容排播优化专报", "doc_ind_ent_vip", "VIP转化率与日波动宣发窗口分析", _prod_doc(
                "流媒体付费转化与内容排播优化专报", "ENT-VIP-2026", "会员增长中心 · 数据源：ind_ent_ips", "付费转化优化专报",
                "平均付费转化率 #{ind_ent_ips.avg(pay_rate_pct)}%，最高达 #{ind_ent_ips.max(pay_rate_pct)}%，优质剧集与线下演出复购黏性最强。",
                [{"label": "均付费(%)", "expr": "#{ind_ent_ips.avg(pay_rate_pct)}"}, {"label": "最高付费(%)", "expr": "#{ind_ent_ips.max(pay_rate_pct)}"}, {"label": "均热度", "expr": "#{ind_ent_ips.avg(heat_idx)}"}, {"label": "高分IP", "expr": "#{ind_ent_ips.max(rating)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各 IP 付费转化率对比 (%)", "datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "pay_rate_pct", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各 IP 热度峰值对比", "datasetCode": "ind_ent_ips", "xField": "ip_name", "yField": "high_val", "height": 190},
                {"id": "t1", "type": "table", "title": "IP付费与热度波动明细", "datasetCode": "ind_ent_ips", "columns": ["ip_name", "channel", "heat_idx", "pay_rate_pct", "rating"], "maxRows": 10}, None,
                "周末档（Day07-Day08）拉新转化效率较工作日高 52%，适宜安排大结局超前点映。",
                "策略：建立口碑 9.0+ 内容自动加权推荐池。", "流媒体增长实验室",
            )),
            ("线下演出与影游联动风险合规审查报告", "doc_ind_ent_audit", "票务大盘与合规风控归档文档", _prod_doc(
                "线下演出与影游联动风险合规审查报告", "ENT-AUD-2026", "合规与风控中心 · 数据源：ind_ent_daily", "文娱风控审查报告",
                "周期内演出热度峰值 #{ind_ent_daily.max(live_idx)}，日活最高 #{ind_ent_daily.max(dau_w)} 万，票务防黄牛与未成年人防沉迷核验全达标。",
                [{"label": "演出峰值", "expr": "#{ind_ent_daily.max(live_idx)}"}, {"label": "游戏峰值", "expr": "#{ind_ent_daily.max(game_idx)}"}, {"label": "总新增VIP", "expr": "#{ind_ent_daily.sum(vip_new_w)}"}, {"label": "均DAU", "expr": "#{ind_ent_daily.avg(dau_w)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "演出与动漫热度走势", "datasetCode": "ind_ent_daily", "xField": "day_slot", "yField": "live_idx", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "每日新增 VIP 会员 (万)", "datasetCode": "ind_ent_daily", "xField": "day_slot", "yField": "vip_new_w", "height": 190},
                {"id": "t1", "type": "table", "title": "每日合规监测数据表", "datasetCode": "ind_ent_daily", "columns": ["day_slot", "movie_idx", "game_idx", "live_idx", "dau_w"], "maxRows": 10}, None,
                "各项版权授权与强实名电子票核验通过率 99.9%，未发生黄牛异常刷单。",
                "保持热点档期 CDN 弹性扩容与防刷限流策略。", "文娱法务与安全风控部",
            )),
        ],
    )

    # ==================== 行业 5：智慧医院临床 (hospital) ====================
    _seed_one_industry(
        "hospital", "智慧医院临床", "hospital", "ind_hosp_depts", "ind_hosp_hourly",
        dashboards=[
            ("智慧医院临床运营与急诊态势总览舱", "bi_ind_hosp_cmd", "生命医疗青翠双页舱：科室旭日图 + 转诊桑基 + 急诊涟漪预警 + 床位水球", [
                ("临床态势与转诊主屏", [
                    *_hdr_bar("hp1", "智慧医院临床运营与急诊救治态势总览舱", "hospital", "智慧医务 · 生命护航"),
                    _w("hp1_k1", "kpi", "日均总门诊 (人次)", 16, 66, 303, 74, {"datasetCode": "ind_hosp_depts", "valueField": "outpatient_cnt"}, {"agg": "sum", "unit": "人"}),
                    _w("hp1_k2", "kpi", "日均手术台次", 331, 66, 303, 74, {"datasetCode": "ind_hosp_depts", "valueField": "surgery_cnt"}, {"agg": "sum", "unit": "台"}),
                    _w("hp1_k3", "kpi", "平均床位使用率", 646, 66, 303, 74, {"datasetCode": "ind_hosp_depts", "valueField": "bed_occ_pct"}, {"agg": "avg", "unit": "%"}),
                    _w("hp1_k4", "kpi", "危重症抢救成功率", 961, 66, 303, 74, {"datasetCode": "ind_hosp_hourly", "valueField": "rescue_pct"}, {"agg": "avg", "unit": "%"}),
                    _ec("hp1_sb", "ec_sunburst", "学部 → 科室门诊量旭日钻取图", 16, 152, 370, 270, {"datasetCode": "ind_hosp_depts", "groupField": "division", "xField": "dept_name", "yField": "outpatient_cnt"}),
                    _ec("hp1_sk", "ec_sankey", "院内临床科室 → 平台/重症转诊桑基", 398, 152, 430, 270, {"datasetCode": "ind_hosp_depts", "sourceField": "dept_name", "targetField": "referral_to", "valueField": "outpatient_cnt"}),
                    _w("hp1_lq", "liquid", "全院床位负荷水位", 840, 152, 200, 270, {"datasetCode": "ind_hosp_depts", "valueField": "bed_occ_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
                    _w("hp1_st", "status", "科室负载预警灯阵", 1052, 152, 212, 270, {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "status"}),
                    _ec("hp1_es", "ec_effect_scatter", "床位率 vs 门诊量高负荷涟漪预警", 16, 434, 610, 272, {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "xNumField": "bed_occ_pct", "yNumField": "outpatient_cnt", "sizeField": "surgery_cnt"}),
                    _w("hp1_tb", "table", "临床科室实时运行监控台账", 638, 434, 626, 272, {"datasetCode": "ind_hosp_depts", "columns": ["dept_name", "outpatient_cnt", "bed_occ_pct", "surgery_cnt", "satisfy_pct", "status"]}),
                ]),
                ("24小时门急诊潮汐副屏", [
                    *_hdr_bar("hp1b", "24小时门急诊潮汐、互联网医院与医保结算", "hospital", "门急诊调度 · 实时联动"),
                    _ec("hp1b_rv", "ec_themeriver", "急诊/门诊/互联网/住院 24h 主题河流", 16, 70, 1248, 310, {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yFields": ["emergency_cnt", "clinic_cnt", "online_cnt", "inpatient_cnt"]}),
                    _ec("hp1b_cb", "combo", "门诊接诊量与平均候诊时长双轴", 16, 392, 760, 314, {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yFields": ["clinic_cnt", "wait_min"]}),
                    _ec("hp1b_gg", "gauge", "急诊危重症抢救成功率仪表", 788, 392, 476, 314, {"datasetCode": "ind_hosp_hourly", "yField": "rescue_pct"}, {"max": 100, "unit": "%"}),
                ]),
            ]),
            ("门急诊时段热力与住院日分位质量屏", "bi_ind_hosp_qual", "分时接诊热力矩阵 + 平均住院日五数箱线 + 多维临床平行坐标", [
                ("医疗质量与分位屏", [
                    *_hdr_bar("hp2", "医疗质量管控：平均住院日箱线与门急诊热力屏", "hospital", "DRG 质控 · 精细管理"),
                    _ec("hp2_bx", "ec_boxplot", "各临床科室平均住院日五数箱线 (天)", 16, 70, 640, 310, {"datasetCode": "ind_hosp_depts", "xField": "dept_name"}),
                    _ec("hp2_hm", "ec_heatmap", "24小时多渠道诊疗流量热力矩阵", 668, 70, 596, 310, {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yFields": ["emergency_cnt", "clinic_cnt", "online_cnt", "inpatient_cnt"]}),
                    _ec("hp2_pr", "ec_parallel", "科室门诊/床位/手术/满意度平行坐标", 16, 392, 760, 314, {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "yFields": ["outpatient_cnt", "bed_occ_pct", "med_val", "surgery_cnt", "satisfy_pct"]}),
                    _ec("hp2_gg", "gauge", "全院患者综合满意度仪表", 788, 392, 476, 314, {"datasetCode": "ind_hosp_depts", "yField": "satisfy_pct"}, {"max": 100, "unit": "%"}),
                ]),
            ]),
            ("医疗资源配置树图与床位象形监控屏", "bi_ind_hosp_res", "科室门诊矩形树图 + 床位象形柱 + 院内转诊拓扑 + 极坐标时段玫瑰", [
                ("资源配置与效率屏", [
                    *_hdr_bar("hp3", "全院医疗资源配置矩阵与手术室效率屏", "hospital", "资源调度 · 均衡提效"),
                    _ec("hp3_tm", "ec_treemap", "各学部及科室门诊规模矩形树图", 16, 70, 520, 310, {"datasetCode": "ind_hosp_depts", "groupField": "division", "xField": "dept_name", "yField": "outpatient_cnt"}),
                    _ec("hp3_pc", "ec_pictorial", "各科室床位使用率象形电池柱 (%)", 548, 70, 370, 310, {"datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "bed_occ_pct"}),
                    _ec("hp3_pl", "ec_polar", "24小时门急诊与互联网极坐标玫瑰", 930, 70, 334, 310, {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yFields": ["clinic_cnt", "online_cnt"]}),
                    _ec("hp3_gr", "ec_graph", "多学科 MDT 会诊与转诊拓扑图", 16, 392, 620, 314, {"datasetCode": "ind_hosp_depts", "sourceField": "dept_name", "targetField": "referral_to", "valueField": "surgery_cnt"}),
                    _ec("hp3_cb", "combo", "医保实时结算与候诊时长双轴", 648, 392, 616, 314, {"datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yFields": ["insurance_w", "wait_min"]}),
                ]),
            ]),
        ],
        reports=[
            ("医院临床科室运营与床位周转明细表", "rpt_ind_hosp_depts", "各科室门诊、床位率、中位住院日、手术与满意度总表", [
                _make_sheet("科室运营表", "#14B8A6", "三甲医院临床科室日常运营与床位监控表", "数据来源：ind_hosp_depts · 床位率 >= 93% 红色预警", [
                    ("科室", "#{ind_hosp_depts.dept_name}", "left", ""), ("所属学部", "#{ind_hosp_depts.division}", "center", ""), ("日均门诊", "#{ind_hosp_depts.outpatient_cnt}", "right", "number0"),
                    ("床位率(%)", "#{ind_hosp_depts.bed_occ_pct}", "right", "number1"), ("中位住院(天)", "#{ind_hosp_depts.med_val}", "right", "number1"), ("手术台次", "#{ind_hosp_depts.surgery_cnt}", "right", "number0"),
                    ("满意度(%)", "#{ind_hosp_depts.satisfy_pct}", "right", "number1"), ("状态", "#{ind_hosp_depts.status}", "center", ""),
                ], {2: "=SUM(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=SUM(F4:F4)", 6: "=AVERAGE(G4:G4)"}, warn_col_idx=3, warn_threshold=93.0),
            ]),
            ("24小时门急诊接诊与医保结算日报", "rpt_ind_hosp_hourly", "急诊、门诊、互联网诊疗与候诊时长分时报表", [
                _make_sheet("分时诊疗", "#38BDF8", "24小时门急诊流量、候诊与医保结算日报", "数据来源：ind_hosp_hourly", [
                    ("时段", "#{ind_hosp_hourly.hour_slot}", "center", ""), ("急诊量", "#{ind_hosp_hourly.emergency_cnt}", "right", "number0"), ("门诊量", "#{ind_hosp_hourly.clinic_cnt}", "right", "number0"),
                    ("互联网诊疗", "#{ind_hosp_hourly.online_cnt}", "right", "number0"), ("候诊(分)", "#{ind_hosp_hourly.wait_min}", "right", "number1"), ("医保(万)", "#{ind_hosp_hourly.insurance_w}", "right", "number1"),
                ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=SUM(F4:F4)"}),
            ]),
            ("全院平均住院日分位DRG质控考核表", "rpt_ind_hosp_drg", "面向医务处的住院日五数分位与转诊台账", [
                _make_sheet("DRG质控", "#2DD4BF", "临床科室平均住院日五数分位质控表", "数据来源：ind_hosp_depts", [
                    ("科室", "#{ind_hosp_depts.dept_name}", "left", ""), ("转诊去向", "#{ind_hosp_depts.referral_to}", "center", ""), ("最短住院", "#{ind_hosp_depts.min_val}", "right", "number1"),
                    ("中位住院", "#{ind_hosp_depts.med_val}", "right", "number1"), ("最长住院", "#{ind_hosp_depts.max_val}", "right", "number1"), ("满意度(%)", "#{ind_hosp_depts.satisfy_pct}", "right", "number1"),
                ], {2: "=MIN(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=MAX(E4:E4)", 5: "=AVERAGE(F4:F4)"}),
            ]),
        ],
        docs=[
            ("智慧医院临床运营与医疗质量月度报告", "doc_ind_hosp_monthly", "院级医疗质量、床位周转与急诊救治正式月报", _prod_doc(
                "智慧医院临床运营与医疗质量月度报告", "HSP-2026-12", "医务处与运营管理部 · 数据源：ind_hosp_*", "医院医疗质量月报",
                "全院 #{ind_hosp_depts.count()} 大核心科室日均门诊 #{ind_hosp_depts.sum(outpatient_cnt)} 人次、手术 #{ind_hosp_depts.sum(surgery_cnt)} 台，平均床位使用率 #{ind_hosp_depts.avg(bed_occ_pct)}%，急诊抢救成功率 #{ind_hosp_hourly.avg(rescue_pct)}%。",
                [{"label": "日均门诊", "expr": "#{ind_hosp_depts.sum(outpatient_cnt)}"}, {"label": "手术台次", "expr": "#{ind_hosp_depts.sum(surgery_cnt)}"}, {"label": "均床位(%)", "expr": "#{ind_hosp_depts.avg(bed_occ_pct)}"}, {"label": "抢救率(%)", "expr": "#{ind_hosp_hourly.avg(rescue_pct)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "重点科室日均门诊量对比", "datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "outpatient_cnt", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "24小时门诊与候诊高峰曲线", "datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yField": "clinic_cnt", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：临床科室核心运行指标", "datasetCode": "ind_hosp_depts", "columns": ["dept_name", "division", "outpatient_cnt", "bed_occ_pct", "surgery_cnt", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：24小时门急诊与医保结算明细", "datasetCode": "ind_hosp_hourly", "columns": ["hour_slot", "emergency_cnt", "clinic_cnt", "online_cnt", "wait_min", "insurance_w"], "maxRows": 10},
                "全院医疗运行安全高效，患者综合满意度保持在 97% 以上；急诊与肿瘤科床位使用率偏高需跨科动态调配。",
                "建议：1）扩大日间手术与日间化疗床位池；2）10:00 门诊高峰前增派分诊与自助机引导人力。", "医院运营管理委员会",
            )),
            ("急诊绿色通道与候诊时长改善专项报告", "doc_ind_hosp_er", "急危重症救治效率与候诊优化专报", _prod_doc(
                "急诊绿色通道与候诊时长改善专项报告", "HSP-ER-2026", "急诊质控中心 · 数据源：ind_hosp_hourly", "急诊绿道改善专报",
                "全天累计急诊 #{ind_hosp_hourly.sum(emergency_cnt)} 人次，平均候诊 #{ind_hosp_hourly.avg(wait_min)} 分钟，危重症抢救成功率达 #{ind_hosp_hourly.avg(rescue_pct)}%。",
                [{"label": "急诊总量", "expr": "#{ind_hosp_hourly.sum(emergency_cnt)}"}, {"label": "均候诊(分)", "expr": "#{ind_hosp_hourly.avg(wait_min)}"}, {"label": "互联网诊疗", "expr": "#{ind_hosp_hourly.sum(online_cnt)}"}, {"label": "医保(万)", "expr": "#{ind_hosp_hourly.sum(insurance_w)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "24小时平均候诊时长走势 (分)", "datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yField": "wait_min", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各时段急诊接诊负荷", "datasetCode": "ind_hosp_hourly", "xField": "hour_slot", "yField": "emergency_cnt", "height": 190},
                {"id": "t1", "type": "table", "title": "急诊与互联网分流监测表", "datasetCode": "ind_hosp_hourly", "columns": ["hour_slot", "emergency_cnt", "online_cnt", "wait_min", "rescue_pct"], "maxRows": 10}, None,
                "互联网医院有效分流 20% 复诊开药患者，晚间 20:00 急诊小高峰需保障二线听班响应。",
                "落实胸痛/卒中中心 15 分钟快速影像通道考核。", "急诊医学中心",
            )),
            ("临床DRG住院日控制与床位统筹方案", "doc_ind_hosp_drg", "精细化床位统筹与平均住院日压降归档", _prod_doc(
                "临床DRG住院日控制与床位统筹方案", "HSP-DRG-2026", "病案与DRG质控办 · 数据源：ind_hosp_depts", "DRG床位统筹方案",
                "全院中位住院日 #{ind_hosp_depts.avg(med_val)} 天，最长住院日 #{ind_hosp_depts.max(max_val)} 天，平均满意度 #{ind_hosp_depts.avg(satisfy_pct)}%。",
                [{"label": "中位住院(天)", "expr": "#{ind_hosp_depts.avg(med_val)}"}, {"label": "最长住院", "expr": "#{ind_hosp_depts.max(max_val)}"}, {"label": "峰值床位(%)", "expr": "#{ind_hosp_depts.max(bed_occ_pct)}"}, {"label": "均满意度", "expr": "#{ind_hosp_depts.avg(satisfy_pct)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各科室中位住院日对比 (天)", "datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "med_val", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各科室床位使用率 (%)", "datasetCode": "ind_hosp_depts", "xField": "dept_name", "yField": "bed_occ_pct", "height": 190},
                {"id": "t1", "type": "table", "title": "DRG住院日与手术效率对照表", "datasetCode": "ind_hosp_depts", "columns": ["dept_name", "med_val", "max_val", "bed_occ_pct", "surgery_cnt"], "maxRows": 10}, None,
                "神经外科与骨科术前等待时间压缩 0.8 天即可释放约 12% 周转床位。",
                "推行全院一张床智慧预约与加速康复外科（ERAS）临床路径。", "病案统计与DRG办公室",
            )),
        ],
    )

    # ==================== 行业 6：智慧建筑BIM (construction) ====================
    _seed_one_industry(
        "construction", "智慧建筑BIM", "construction", "ind_const_projects", "ind_const_materials",
        dashboards=[
            ("智慧工地BIM进度与安全监测指挥舱", "bi_ind_const_cmd", "工程金钢暗岩双页舱：成本桑基 + 分部分项旭日 + 基坑安全涟漪 + 隐患整改仪表", [
                ("工地BIM安全与资金主屏", [
                    *_hdr_bar("cs1", "智慧工地 BIM 进度与安全态势指挥舱", "construction", "BIM 孪生 · 零事故"),
                    _ec("cs1_sk", "ec_sankey", "标段工程 → 供应链资金流向桑基", 16, 68, 440, 300, {"datasetCode": "ind_const_projects", "sourceField": "section_name", "targetField": "cost_target", "valueField": "budget_w"}),
                    _ec("cs1_sb", "ec_sunburst", "工程大类 → 标段预算旭日图", 468, 68, 360, 300, {"datasetCode": "ind_const_projects", "groupField": "work_type", "xField": "section_name", "yField": "budget_w"}),
                    _ec("cs1_gg", "gauge", "安全隐患按期整改率", 840, 68, 206, 186, {"datasetCode": "ind_const_materials", "yField": "rectify_pct"}, {"max": 100, "unit": "%"}),
                    _w("cs1_st", "status", "标段安全巡检灯阵", 1058, 68, 206, 186, {"datasetCode": "ind_const_projects", "xField": "section_name", "yField": "status"}),
                    _w("cs1_k1", "kpi", "在建总预算 (万)", 840, 266, 206, 102, {"datasetCode": "ind_const_projects", "valueField": "budget_w"}, {"agg": "sum", "unit": "万"}),
                    _w("cs1_k2", "kpi", "累计产值 (万)", 1058, 266, 206, 102, {"datasetCode": "ind_const_materials", "valueField": "output_w"}, {"agg": "sum", "unit": "万"}),
                    _ec("cs1_es", "ec_effect_scatter", "进度 vs 扬尘PM10安全涟漪监测", 16, 380, 580, 326, {"datasetCode": "ind_const_projects", "xField": "section_name", "xNumField": "progress_pct", "yNumField": "pm10", "sizeField": "budget_w"}),
                    _w("cs1_tb", "table", "BIM 标段实时进度与安全环保台账", 608, 380, 656, 326, {"datasetCode": "ind_const_projects", "columns": ["section_name", "work_type", "progress_pct", "safety_score", "pm10", "status"]}),
                ]),
                ("大宗建材价格与产值副屏", [
                    *_hdr_bar("cs1b", "钢材大宗采购 K 线与月度产值爬坡监控", "construction", "成本管控 · 产值追踪"),
                    _ec("cs1b_kd", "ec_candlestick", "钢材采购价格月度波动 K 线 (元/吨)", 16, 70, 740, 310, {"datasetCode": "ind_const_materials", "xField": "month"}),
                    _ec("cs1b_cb", "combo", "月度完成产值与隐患整改率双轴", 768, 70, 496, 310, {"datasetCode": "ind_const_materials", "xField": "month", "yFields": ["output_w", "rectify_pct"]}),
                    _ec("cs1b_bx", "ec_boxplot", "各标段混凝土抗压强度五数箱线 (MPa)", 16, 392, 1248, 314, {"datasetCode": "ind_const_projects", "xField": "section_name"}),
                ]),
            ]),
            ("大宗建材价格K线与质量强度箱线屏", "bi_ind_const_cost", "钢材K线 + 混凝土强度箱线 + 标段进度象形电池柱 + 预算矩形树图", [
                ("成本与工程质量屏", [
                    *_hdr_bar("cs2", "工程成本管控：建材 K 线与混凝土强度质检屏", "construction", "成本精算 · 百年品质"),
                    _ec("cs2_kd", "ec_candlestick", "月度钢材集采价格区间 K 线 (元/吨)", 16, 70, 620, 310, {"datasetCode": "ind_const_materials", "xField": "month"}),
                    _ec("cs2_bx", "ec_boxplot", "标段混凝土试块强度分布箱线 (MPa)", 648, 70, 616, 310, {"datasetCode": "ind_const_projects", "xField": "section_name"}),
                    _ec("cs2_pc", "ec_pictorial", "各标段施工形象进度象形柱 (%)", 16, 392, 620, 314, {"datasetCode": "ind_const_projects", "xField": "section_name", "yField": "progress_pct"}),
                    _ec("cs2_tm", "ec_treemap", "工程分部分项预算矩形树图 (万)", 648, 392, 616, 314, {"datasetCode": "ind_const_projects", "groupField": "work_type", "xField": "section_name", "yField": "budget_w"}),
                ]),
            ]),
            ("标段多维评价平行坐标与绿色工地屏", "bi_ind_const_env", "安全/环保/质量/进度平行坐标 + 多标段热力 + 极坐标环保玫瑰 + 供应链拓扑", [
                ("绿色文明施工屏", [
                    *_hdr_bar("cs3", "绿色文明工地多维评价与环境扬尘监测屏", "construction", "绿色建造 · 智慧环保"),
                    _ec("cs3_pr", "ec_parallel", "标段进度/安全/环保/质量/PM10平行坐标", 16, 70, 740, 310, {"datasetCode": "ind_const_projects", "xField": "section_name", "yFields": ["progress_pct", "safety_score", "env_score", "quality_score", "pm10"]}),
                    _ec("cs3_pl", "ec_polar", "各标段安全与环保极坐标玫瑰", 768, 70, 496, 310, {"datasetCode": "ind_const_projects", "xField": "section_name", "yFields": ["safety_score", "env_score"]}),
                    _ec("cs3_hm", "ec_heatmap", "标段多维绩效与扬尘热力矩阵", 16, 392, 620, 314, {"datasetCode": "ind_const_projects", "xField": "section_name", "yFields": ["progress_pct", "safety_score", "env_score", "quality_score", "pm10"]}),
                    _ec("cs3_gr", "ec_graph", "工程标段与核心供应班组关系拓扑", 648, 392, 616, 314, {"datasetCode": "ind_const_projects", "sourceField": "section_name", "targetField": "cost_target", "valueField": "budget_w"}),
                ]),
            ]),
        ],
        reports=[
            ("智慧工地BIM标段进度与质量总表", "rpt_ind_const_proj", "标段预算、形象进度、混凝土强度与扬尘监测台账", [
                _make_sheet("标段台账", "#F59E0B", "在建工程标段进度、质量与安全环保总表", "数据来源：ind_const_projects · 扬尘 PM10 >= 70 自动预警", [
                    ("标段名称", "#{ind_const_projects.section_name}", "left", ""), ("工程大类", "#{ind_const_projects.work_type}", "center", ""), ("进度(%)", "#{ind_const_projects.progress_pct}", "right", "number1"),
                    ("预算(万)", "#{ind_const_projects.budget_w}", "right", "number0"), ("强度中位", "#{ind_const_projects.med_val}", "right", "number1"), ("安全分", "#{ind_const_projects.safety_score}", "right", "number1"),
                    ("扬尘PM10", "#{ind_const_projects.pm10}", "right", "number1"), ("状态", "#{ind_const_projects.status}", "center", ""),
                ], {2: "=AVERAGE(C4:C4)", 3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=AVERAGE(G4:G4)"}, warn_col_idx=6, warn_threshold=70.0),
            ]),
            ("月度大宗建材集采价格与产值表", "rpt_ind_const_mat", "钢材价格区间、水泥均价、月度产值与整改率统计表", [
                _make_sheet("建材与产值", "#38BDF8", "月度大宗建材价格波动与产值核算表", "数据来源：ind_const_materials", [
                    ("月份", "#{ind_const_materials.month}", "center", ""), ("钢材月初", "#{ind_const_materials.open_val}", "right", "number0"), ("钢材月末", "#{ind_const_materials.close_val}", "right", "number0"),
                    ("水泥均价", "#{ind_const_materials.cement_price}", "right", "number0"), ("产值(万)", "#{ind_const_materials.output_w}", "right", "number0"), ("整改率(%)", "#{ind_const_materials.rectify_pct}", "right", "number1"),
                ], {1: "=AVERAGE(B4:B4)", 2: "=AVERAGE(C4:C4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)"}),
            ]),
            ("混凝土试块抗压强度抽检质控表", "rpt_ind_const_qa", "面向监理单位的五数分位强度验评台账", [
                _make_sheet("质量验评", "#10B981", "混凝土抗压强度五数分位质检归档表", "数据来源：ind_const_projects", [
                    ("标段名称", "#{ind_const_projects.section_name}", "left", ""), ("强度Min", "#{ind_const_projects.min_val}", "right", "number1"), ("强度Med", "#{ind_const_projects.med_val}", "right", "number1"),
                    ("强度Max", "#{ind_const_projects.max_val}", "right", "number1"), ("质量分", "#{ind_const_projects.quality_score}", "right", "number1"),
                ], {1: "=MIN(B4:B4)", 2: "=AVERAGE(C4:C4)", 3: "=MAX(D4:D4)", 4: "=AVERAGE(E4:E4)"}),
            ]),
        ],
        docs=[
            ("智慧工地工程进度与安全质量月报", "doc_ind_const_monthly", "总监理工程师与业主方月度综合审签报告", _prod_doc(
                "智慧工地工程进度与安全质量月报", "CST-2026-12", "项目总承包部 · 数据源：ind_const_*", "智慧建筑工程月报",
                "在建 #{ind_const_projects.count()} 大标段总预算 #{ind_const_projects.sum(budget_w)} 万元，平均形象进度 #{ind_const_projects.avg(progress_pct)}%，累计完成产值 #{ind_const_materials.sum(output_w)} 万元，隐患整改率 #{ind_const_materials.avg(rectify_pct)}%。",
                [{"label": "总预算(万)", "expr": "#{ind_const_projects.sum(budget_w)}"}, {"label": "均进度(%)", "expr": "#{ind_const_projects.avg(progress_pct)}"}, {"label": "累计产值", "expr": "#{ind_const_materials.sum(output_w)}"}, {"label": "均安全分", "expr": "#{ind_const_projects.avg(safety_score)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各标段形象进度完成情况 (%)", "datasetCode": "ind_const_projects", "xField": "section_name", "yField": "progress_pct", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "line", "title": "月度产值爬坡曲线 (万)", "datasetCode": "ind_const_materials", "xField": "month", "yField": "output_w", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：标段进度与质量安全台账", "datasetCode": "ind_const_projects", "columns": ["section_name", "work_type", "progress_pct", "budget_w", "safety_score", "status"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：大宗建材价格与产值明细", "datasetCode": "ind_const_materials", "columns": ["month", "open_val", "close_val", "cement_price", "output_w", "rectify_pct"], "maxRows": 10},
                "深基坑支护工程即将封底，混凝土强度中位数全部超设计标号 12% 以上；深基坑扬尘 PM10 略高已启动自动雾炮联动降尘。",
                "建议：1）抓住 7-8 月钢材价格回落窗口锁定屋盖桁架备料；2）加强幕墙吊装大风预警联锁。", "工程总承包项目指挥部",
            )),
            ("大宗建材价格波动与成本节超专报", "doc_ind_const_cost", "成本合约部集采锁价专项分析报告", _prod_doc(
                "大宗建材价格波动与成本节超专报", "CST-COST-2026", "合约成本部 · 数据源：ind_const_materials", "建材成本节超专报",
                "监测 8 个月钢材价格区间 #{ind_const_materials.min(low_val)}~#{ind_const_materials.max(high_val)} 元/吨，水泥均价 #{ind_const_materials.avg(cement_price)} 元/吨。",
                [{"label": "钢材最低", "expr": "#{ind_const_materials.min(low_val)}"}, {"label": "钢材最高", "expr": "#{ind_const_materials.max(high_val)}"}, {"label": "水泥均价", "expr": "#{ind_const_materials.avg(cement_price)}"}, {"label": "累计产值", "expr": "#{ind_const_materials.sum(output_w)}"}],
                {"id": "c1", "type": "chart", "chartType": "line", "title": "钢材月末价格走势 (元/吨)", "datasetCode": "ind_const_materials", "xField": "month", "yField": "close_val", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各标段预算分配 (万)", "datasetCode": "ind_const_projects", "xField": "section_name", "yField": "budget_w", "height": 190},
                {"id": "t1", "type": "table", "title": "月度建材行情与产值核算表", "datasetCode": "ind_const_materials", "columns": ["month", "low_val", "high_val", "cement_price", "output_w"], "maxRows": 10}, None,
                "通过分批锁价策略，主体结构与钢桁架标段综合采购成本较概算节约 3.8%。",
                "继续执行 BIM 算量限额领料制度，严控钢筋损耗率在 1.5% 以内。", "成本合约与集采中心",
            )),
            ("绿色文明工地扬尘监测与安全验收报告", "doc_ind_const_env", "住建安监站巡检与绿色工地验收归档", _prod_doc(
                "绿色文明工地扬尘监测与安全验收报告", "CST-ENV-2026", "安全环保部 · 数据源：ind_const_projects", "绿色工地安全验收报告",
                "各标段平均安全分 #{ind_const_projects.avg(safety_score)}、平均环保分 #{ind_const_projects.avg(env_score)}、最高扬尘 PM10 为 #{ind_const_projects.max(pm10)} ug/m3。",
                [{"label": "均安全分", "expr": "#{ind_const_projects.avg(safety_score)}"}, {"label": "均环保分", "expr": "#{ind_const_projects.avg(env_score)}"}, {"label": "均质量分", "expr": "#{ind_const_projects.avg(quality_score)}"}, {"label": "峰值PM10", "expr": "#{ind_const_projects.max(pm10)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各标段扬尘 PM10 监测对比", "datasetCode": "ind_const_projects", "xField": "section_name", "yField": "pm10", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各标段质量综合评分", "datasetCode": "ind_const_projects", "xField": "section_name", "yField": "quality_score", "height": 190},
                {"id": "t1", "type": "table", "title": "安全环保评分与整改验评表", "datasetCode": "ind_const_projects", "columns": ["section_name", "safety_score", "env_score", "quality_score", "pm10", "status"], "maxRows": 10}, None,
                "全工地实现 100% 裸土覆盖、洗车台自动冲洗与深基坑自动化测斜预警。",
                "持续保持零重伤、零环保处罚的安全文明标杆记录。", "安全环保监督部",
            )),
        ],
    )

    # ==================== 行业 7：智慧教育校园 (education) ====================
    _seed_one_industry(
        "education", "智慧教育校园", "education", "ind_edu_colleges", "ind_edu_courses",
        dashboards=[
            ("智慧校园教学质量与毕业去向总控舱", "bi_ind_edu_cmd", "学术星河靛蓝双页舱：学科专业旭日 + 就业去向桑基 + 成绩箱线 + 师资象形柱", [
                ("教学质量与就业去向主屏", [
                    *_hdr_bar("ed1", "智慧校园教学质量与毕业去向总控舱", "education", "智慧教务 · 育人全景"),
                    _ec("ed1_sb", "ec_sunburst", "学科门类 → 学院人数旭日钻取图", 16, 68, 370, 310, {"datasetCode": "ind_edu_colleges", "groupField": "discipline", "xField": "college", "yField": "students"}),
                    _ec("ed1_sk", "ec_sankey", "各学院 → 毕业生去向流向桑基图", 398, 68, 450, 310, {"datasetCode": "ind_edu_colleges", "sourceField": "college", "targetField": "grad_dest", "valueField": "students"}),
                    _ec("ed1_pc", "ec_pictorial", "各学院师资达标率象形电池柱 (%)", 860, 68, 404, 210, {"datasetCode": "ind_edu_colleges", "xField": "college", "yField": "faculty_pct"}),
                    _w("ed1_k1", "kpi", "在校总生数", 860, 288, 196, 90, {"datasetCode": "ind_edu_colleges", "valueField": "students"}, {"agg": "sum", "unit": "人"}),
                    _w("ed1_k2", "kpi", "平均就业率", 1068, 288, 196, 90, {"datasetCode": "ind_edu_colleges", "valueField": "employ_pct"}, {"agg": "avg", "unit": "%"}),
                    _ec("ed1_bx", "ec_boxplot", "7门核心课程考试成绩五数箱线分布", 16, 390, 640, 316, {"datasetCode": "ind_edu_courses", "xField": "course"}),
                    _w("ed1_tb", "table", "各学院招生、就业与科研经费台账", 668, 390, 596, 316, {"datasetCode": "ind_edu_colleges", "columns": ["college", "discipline", "students", "employ_pct", "faculty_pct", "research_w"]}),
                ]),
                ("五育综合画像副屏", [
                    *_hdr_bar("ed1b", "德智体美劳五育综合画像与慕课学习热力", "education", "五育并举 · 质量诊断"),
                    _ec("ed1b_pr", "ec_parallel", "各学院德智体美劳五育平行坐标", 16, 70, 740, 310, {"datasetCode": "ind_edu_colleges", "xField": "college", "yFields": ["moral_sc", "intel_sc", "phys_sc", "art_sc", "labor_sc"]}),
                    _ec("ed1b_tm", "ec_treemap", "各学院科研经费矩形树图 (万)", 768, 70, 496, 310, {"datasetCode": "ind_edu_colleges", "groupField": "discipline", "xField": "college", "yField": "research_w"}),
                    _ec("ed1b_hm", "ec_heatmap", "课程成绩与实验活跃度热力矩阵", 16, 392, 1248, 314, {"datasetCode": "ind_edu_courses", "xField": "course", "yFields": ["med_val", "mooc_k", "lab_k", "lab_heat", "finish_pct"]}),
                ]),
            ]),
            ("五育平行坐标画像与慕课学习潮汐屏", "bi_ind_edu_mooc", "五育平行坐标 + 慕课/实训主题河流 + 完课转化漏斗 + 学科就业拓扑", [
                ("五育与数字教学屏", [
                    *_hdr_bar("ed2", "学生五育综合画像与在线慕课学习潮汐大屏", "education", "数字教学 · 慕课分析"),
                    _ec("ed2_pr", "ec_parallel", "学院五育发展均衡度平行坐标", 16, 70, 660, 310, {"datasetCode": "ind_edu_colleges", "xField": "college", "yFields": ["moral_sc", "intel_sc", "phys_sc", "art_sc", "labor_sc"]}),
                    _ec("ed2_fn", "funnel", "核心慕课课程完课率转化漏斗 (%)", 688, 70, 576, 310, {"datasetCode": "ind_edu_courses", "xField": "course", "yField": "finish_pct"}),
                    _ec("ed2_rv", "ec_themeriver", "各核心课程慕课在线 vs 实训学习河流", 16, 392, 740, 314, {"datasetCode": "ind_edu_courses", "xField": "course", "yFields": ["mooc_k", "lab_k", "classes"]}),
                    _ec("ed2_gr", "ec_graph", "学院与重点就业领域关联拓扑", 768, 392, 496, 314, {"datasetCode": "ind_edu_colleges", "sourceField": "college", "targetField": "grad_dest", "valueField": "employ_pct"}),
                ]),
            ]),
            ("实验室热力矩阵与科研产出大屏", "bi_ind_edu_lab", "实验室热力 + 科研经费矩形树图 + 专业极坐标玫瑰 + 课程热词云与涟漪气泡", [
                ("实验科研态势屏", [
                    *_hdr_bar("ed3", "高校实验室热力监控与科研经费产出大屏", "education", "科研双创 · 资源洞察"),
                    _ec("ed3_tm", "ec_treemap", "各学院年度科研经费矩阵 (万)", 16, 70, 520, 310, {"datasetCode": "ind_edu_colleges", "groupField": "discipline", "xField": "college", "yField": "research_w"}),
                    _ec("ed3_es", "ec_effect_scatter", "慕课规模 vs 实验室热度涟漪气泡", 548, 70, 400, 310, {"datasetCode": "ind_edu_courses", "xField": "course", "xNumField": "mooc_k", "yNumField": "lab_heat", "sizeField": "finish_pct"}),
                    _w("ed3_wc", "wordcloud", "热门课程学习权重词云", 960, 70, 304, 310, {"datasetCode": "ind_edu_courses", "xField": "course", "yField": "mooc_k"}),
                    _ec("ed3_hm", "ec_heatmap", "课程成绩分位与完课率热力矩阵", 16, 392, 740, 314, {"datasetCode": "ind_edu_courses", "xField": "course", "yFields": ["min_val", "q1_val", "med_val", "q3_val", "max_val"]}),
                    _ec("ed3_pl", "ec_polar", "学院就业率与师资达标极坐标玫瑰", 768, 392, 496, 314, {"datasetCode": "ind_edu_colleges", "xField": "college", "yFields": ["employ_pct", "faculty_pct"]}),
                ]),
            ]),
        ],
        reports=[
            ("高校各学院办学规模、就业与科研总表", "rpt_ind_edu_colleges", "在校生、就业率、师资达标、五育与科研经费综合台账", [
                _make_sheet("学院综合表", "#6366F1", "全校各学院办学质量与就业科研统计总表", "数据来源：ind_edu_colleges", [
                    ("学院名称", "#{ind_edu_colleges.college}", "left", ""), ("学科门类", "#{ind_edu_colleges.discipline}", "center", ""), ("在校人数", "#{ind_edu_colleges.students}", "right", "number0"),
                    ("就业率(%)", "#{ind_edu_colleges.employ_pct}", "right", "number1"), ("师资达标(%)", "#{ind_edu_colleges.faculty_pct}", "right", "number1"), ("智育均分", "#{ind_edu_colleges.intel_sc}", "right", "number1"),
                    ("科研(万)", "#{ind_edu_colleges.research_w}", "right", "number0"), ("主要去向", "#{ind_edu_colleges.grad_dest}", "left", ""),
                ], {2: "=SUM(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)"}),
            ]),
            ("核心课程考试成绩五数分位与慕课统计表", "rpt_ind_edu_courses", "成绩分布、慕课人数、实验热度与完课率教务报表", [
                _make_sheet("课程教学质量", "#10B981", "核心课程考试分位与数字化教学统计表", "数据来源：ind_edu_courses", [
                    ("课程名称", "#{ind_edu_courses.course}", "left", ""), ("班级数", "#{ind_edu_courses.classes}", "right", "number0"), ("最低分", "#{ind_edu_courses.min_val}", "right", "number0"),
                    ("中位分", "#{ind_edu_courses.med_val}", "right", "number0"), ("最高分", "#{ind_edu_courses.max_val}", "right", "number0"), ("慕课(千)", "#{ind_edu_courses.mooc_k}", "right", "number1"),
                    ("完课率(%)", "#{ind_edu_courses.finish_pct}", "right", "number1"),
                ], {1: "=SUM(B4:B4)", 2: "=MIN(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=MAX(E4:E4)", 5: "=SUM(F4:F4)", 6: "=AVERAGE(G4:G4)"}),
            ]),
            ("学生德智体美劳五育综合测评表", "rpt_ind_edu_five", "面向学工处与教务处的五育均衡评估报表", [
                _make_sheet("五育测评", "#38BDF8", "各学院德智体美劳五育综合素质测评表", "数据来源：ind_edu_colleges", [
                    ("学院名称", "#{ind_edu_colleges.college}", "left", ""), ("德育", "#{ind_edu_colleges.moral_sc}", "right", "number1"), ("智育", "#{ind_edu_colleges.intel_sc}", "right", "number1"),
                    ("体育", "#{ind_edu_colleges.phys_sc}", "right", "number1"), ("美育", "#{ind_edu_colleges.art_sc}", "right", "number1"), ("劳育", "#{ind_edu_colleges.labor_sc}", "right", "number1"),
                ], {1: "=AVERAGE(B4:B4)", 2: "=AVERAGE(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)"}),
            ]),
        ],
        docs=[
            ("智慧校园本科教学质量与就业年度报告", "doc_ind_edu_annual", "含学院规模、课程成绩双表与教学评估建议", _prod_doc(
                "智慧校园本科教学质量与就业年度报告", "EDU-2026-12", "教务处与招生就业处 · 数据源：ind_edu_*", "教学质量年度报告",
                "全校 #{ind_edu_colleges.count()} 所学院在校生总计 #{ind_edu_colleges.sum(students)} 人，平均毕业去向落实率 #{ind_edu_colleges.avg(employ_pct)}%，年度科研经费 #{ind_edu_colleges.sum(research_w)} 万元，核心慕课平均完课率 #{ind_edu_courses.avg(finish_pct)}%。",
                [{"label": "在校生数", "expr": "#{ind_edu_colleges.sum(students)}"}, {"label": "均就业(%)", "expr": "#{ind_edu_colleges.avg(employ_pct)}"}, {"label": "科研(万)", "expr": "#{ind_edu_colleges.sum(research_w)}"}, {"label": "均完课(%)", "expr": "#{ind_edu_courses.avg(finish_pct)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各学院年度科研经费排行 (万)", "datasetCode": "ind_edu_colleges", "xField": "college", "yField": "research_w", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "核心课程考试中位分对比", "datasetCode": "ind_edu_courses", "xField": "course", "yField": "med_val", "height": 190},
                {"id": "t1", "type": "table", "title": "表1：各学院办学与就业科研总览", "datasetCode": "ind_edu_colleges", "columns": ["college", "discipline", "students", "employ_pct", "faculty_pct", "research_w"], "maxRows": 10},
                {"id": "t2", "type": "table", "title": "表2：核心课程成绩与慕课统计", "datasetCode": "ind_edu_courses", "columns": ["course", "classes", "med_val", "mooc_k", "lab_heat", "finish_pct"], "maxRows": 10},
                "新工科与生命医药学科产学研结合紧密，人工智能与电气能源学院科研与高质量就业指标领跑全校。",
                "建议：1）强化高等数学A等大类基础课分层辅导与助教答疑；2）开放跨学科数字孪生微专业提升复合竞争力。", "学校教学指导委员会",
            )),
            ("核心课程数字教学与实验室利用分析专报", "doc_ind_edu_mooc", "线上线下混合式教学与实验热度评估", _prod_doc(
                "核心课程数字教学与实验室利用分析专报", "EDU-LAB-2026", "实验与信息化中心 · 数据源：ind_edu_courses", "数字教学分析专报",
                "7 门示范课程累计覆盖 #{ind_edu_courses.sum(mooc_k)} 千人次慕课学习与 #{ind_edu_courses.sum(lab_k)} 千人次实训，实验室平均热度 #{ind_edu_courses.avg(lab_heat)}。",
                [{"label": "慕课(千)", "expr": "#{ind_edu_courses.sum(mooc_k)}"}, {"label": "实训(千)", "expr": "#{ind_edu_courses.sum(lab_k)}"}, {"label": "实验热度", "expr": "#{ind_edu_courses.avg(lab_heat)}"}, {"label": "均中位分", "expr": "#{ind_edu_courses.avg(med_val)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各课程慕课学习人数 (千)", "datasetCode": "ind_edu_courses", "xField": "course", "yField": "mooc_k", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各课程完课率对比 (%)", "datasetCode": "ind_edu_courses", "xField": "course", "yField": "finish_pct", "height": 190},
                {"id": "t1", "type": "table", "title": "课程慕课与实验利用率明细", "datasetCode": "ind_edu_courses", "columns": ["course", "classes", "mooc_k", "lab_k", "lab_heat", "finish_pct"], "maxRows": 10}, None,
                "《数据结构算法》与《机器学习导论》实验排课饱和度超 94%，建议错峰开放晚间虚拟仿真算力池。",
                "推广 AI 编程助教与自动化实验批改系统。", "现代教育技术中心",
            )),
            ("高校学生五育并举与师资队伍建设报告", "doc_ind_edu_five", "五育素质均衡度与师资结构归档报告", _prod_doc(
                "高校学生五育并举与师资队伍建设报告", "EDU-FIV-2026", "人事处与学生工作部 · 数据源：ind_edu_colleges", "五育与师资建设报告",
                "全校平均师资达标率 #{ind_edu_colleges.avg(faculty_pct)}%，德育均分 #{ind_edu_colleges.avg(moral_sc)}、智育均分 #{ind_edu_colleges.avg(intel_sc)}、体育均分 #{ind_edu_colleges.avg(phys_sc)}。",
                [{"label": "师资达标(%)", "expr": "#{ind_edu_colleges.avg(faculty_pct)}"}, {"label": "德育均分", "expr": "#{ind_edu_colleges.avg(moral_sc)}"}, {"label": "智育均分", "expr": "#{ind_edu_colleges.avg(intel_sc)}"}, {"label": "美育均分", "expr": "#{ind_edu_colleges.avg(art_sc)}"}],
                {"id": "c1", "type": "chart", "chartType": "bar", "title": "各学院师资达标率 (%)", "datasetCode": "ind_edu_colleges", "xField": "college", "yField": "faculty_pct", "height": 190},
                {"id": "c2", "type": "chart", "chartType": "bar", "title": "各学院劳育实践评分", "datasetCode": "ind_edu_colleges", "xField": "college", "yField": "labor_sc", "height": 190},
                {"id": "t1", "type": "table", "title": "各学院五育综合素质一览表", "datasetCode": "ind_edu_colleges", "columns": ["college", "moral_sc", "intel_sc", "phys_sc", "art_sc", "labor_sc"], "maxRows": 10}, None,
                "数字艺术设计院美育评分领跑，工科与医学院劳育及科研实践特色鲜明，体育评分仍有提升空间。",
                "举措：将校园智慧跑道打卡与体育俱乐部纳入学分激励体系。", "党委学生工作部",
            )),
        ],
    )

    # 5. 为 7 大新行业各预置 1 套专属数据门户（挂载本行业全部 9 套模板）
    for p_code, p_name, sc, bi_codes, rpt_codes, doc_codes in portals_spec:
        nav_items: list[dict[str, Any]] = []
        for tbl_n, tt, cds in (("dashboards", "dashboard", bi_codes), ("reports", "report", rpt_codes), ("documents", "document", doc_codes)):
            for cd in cds:
                r = conn.execute(f"SELECT id, name FROM {tbl_n} WHERE code = ?", (cd,)).fetchone()
                if r:
                    nav_items.append({"title": r["name"], "targetType": tt, "targetId": r["id"]})
        if nav_items:
            p_row = conn.execute("SELECT id FROM portals WHERE code = ?", (p_code,)).fetchone()
            if not p_row:
                conn.execute(
                    "INSERT INTO portals (name, code, layout, scene_code, nav_items_json, description, created_at, updated_at) VALUES (?, ?, 'sidebar', ?, ?, ?, ?, ?)",
                    (p_name, p_code, sc, json.dumps(nav_items, ensure_ascii=False), "一键浏览本行业 3 套 ECharts 炫酷大屏 + 3 表单 + 3 文档生产级示范模板", ts, ts),
                )
            else:
                conn.execute(
                    "UPDATE portals SET name = ?, scene_code = ?, nav_items_json = ?, updated_at = ? WHERE id = ?",
                    (p_name, sc, json.dumps(nav_items, ensure_ascii=False), ts, p_row["id"]),
                )
