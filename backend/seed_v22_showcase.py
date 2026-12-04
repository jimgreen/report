"""v22.7 全平台 111 种组件 >= 4 次真实应用覆盖示范库与 9 套跨行业实战大屏种子模块。

新建独立示范数据库 data/v22_showcase.db（6 张真实业务表、19 个带中文 field_meta 的语义数据集），
在智慧交通、通信算网、智慧医院、智慧建筑 BIM、新能源微电网、城市能源 6 大行业场景中预置 9 套高颜值大屏：
1. bi_v22_tr_office_analytics  — 智慧交通：路网经营与客流高阶 Office 图表分析舱
2. bi_v22_tc_office_analytics  — 通信算网：算力集群能效与 SLA 多维分析舱
3. bi_v22_hs_office_analytics  — 智慧医院：临床运营质控与床位效率分析舱
4. bi_v22_tc_3d_topo_gantt     — 通信算网：全球算网 3D 立体态势与液冷改造排程舱
5. bi_v22_tr_3d_topo_gantt     — 智慧交通：跨省高速路网 3D 态势与扩容工程排程舱
6. bi_v22_bm_3d_xy_gantt       — 智慧建筑 BIM：暖通冷机 XY 能效与楼宇 3D 运维排程舱
7. bi_v22_mg_wind_xy_wizard    — 新能源微电网：风机 XY 功率特性与并网向导 MDI 控制台
8. bi_v22_ce_pump_xy_wizard    — 城市能源：管网泵组 XY 扬程特性与多区调度 MDI 向导台
9. bi_v22_hs_qt_ops_workbench  — 智慧医院：急诊排班向导与多病区 MDI 质控工作台
"""

from __future__ import annotations

import datetime as dt
import json
import math
import sqlite3
from typing import Any

from backend.db import get_v22_showcase_db_path

V22_SHOWCASE_SEED_VER = "v22.7_full_111_widgets_ge4_r2"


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
    parent_id: str = "",
    parent_tab: str = "default",
    z: int = 3,
) -> dict[str, Any]:
    item: dict[str, Any] = {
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
    if parent_id:
        item["parentId"] = parent_id
        item["parentTab"] = parent_tab
    return item


def _init_showcase_db() -> str:
    """初始化独立示范库 data/v22_showcase.db 的 6 张高仿真业务表。"""
    db_path = get_v22_showcase_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    bconn = sqlite3.connect(str(db_path), timeout=15.0)
    try:
        bconn.execute("PRAGMA journal_mode=WAL;")
        bconn.execute("PRAGMA synchronous=NORMAL;")

        # 1) 成对横表 XY 特性曲线（风机风速-功率 / 冷机负载-COP / 水泵流量-扬程）
        xy_cols = ", ".join(f"p{i} REAL, o{i} REAL" for i in range(1, 13))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS v22_equipment_xy_curves (
                domain TEXT NOT NULL,
                unit_id TEXT NOT NULL,
                unit_name TEXT NOT NULL,
                rated_val REAL NOT NULL,
                point_count INTEGER NOT NULL,
                {xy_cols},
                PRIMARY KEY (domain, unit_id)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_equipment_xy_curves").fetchone()[0] == 0:
            xy_rows: list[list[Any]] = []
            # 风电机组：风速(m/s) -> 发电功率(kW)
            for uid, uname, rated, scale in (
                ("WT01", "WT-5.0MW 陆上主力机型", 5000.0, 1.0),
                ("WT02", "WT-6.2MW 高风速机型", 6200.0, 1.24),
                ("WT03", "WT-8.0MW 沿海大容量机型", 8000.0, 1.6),
            ):
                pts = []
                for i in range(1, 13):
                    ws = round(2.5 + i * 1.4, 1)
                    if ws < 3.5:
                        pw = 0.0
                    elif ws <= 12.0:
                        pw = round(rated * ((ws - 3.0) / 9.0) ** 2.2, 1)
                    else:
                        pw = rated
                    pts.extend([ws, min(rated, pw)])
                xy_rows.append(["wind_turbine", uid, uname, rated, 12, *pts])

            # BIM 冷水机组：负载率(%) -> COP 能效比
            for uid, uname, rated, peak_cop in (
                ("CH01", "1号磁悬浮变频冷机", 1800.0, 6.8),
                ("CH02", "2号二级压缩离心冷机", 2200.0, 6.1),
                ("CH03", "3号高效螺杆调峰冷机", 1200.0, 5.4),
            ):
                pts = []
                for i in range(1, 13):
                    load_pct = round(15.0 + (i - 1) * 7.7, 1)
                    cop = round(peak_cop - 0.00095 * ((load_pct - 68.0) ** 2), 2)
                    pts.extend([load_pct, max(3.1, cop)])
                xy_rows.append(["chiller_cop", uid, uname, rated, 12, *pts])

            # 市政管网水泵：流量(m3/h) -> 扬程(m)
            for uid, uname, rated, h0 in (
                ("PM01", "东站1号主给水泵", 1200.0, 68.0),
                ("PM02", "东站2号调峰泵", 950.0, 62.0),
                ("PM03", "西站3号变频加压泵", 1450.0, 74.0),
            ):
                pts = []
                for i in range(1, 13):
                    flow = round(100.0 + (i - 1) * 110.0, 1)
                    head = round(h0 - 0.000018 * (flow ** 2) - 0.003 * flow, 2)
                    pts.extend([flow, max(18.0, head)])
                xy_rows.append(["pump_head", uid, uname, rated, 12, *pts])

            ph = ", ".join(["?"] * (5 + 24))
            bconn.executemany(f"INSERT INTO v22_equipment_xy_curves VALUES ({ph})", xy_rows)

        # 2) 多行业区域/单元月度经营与运行指标表（驱动 11 款 Office/ECharts 高阶图表）
        bconn.execute(
            """
            CREATE TABLE IF NOT EXISTS v22_fin_ops_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL,
                unit_name TEXT NOT NULL,
                category TEXT NOT NULL,
                month TEXT NOT NULL,
                actual_val REAL NOT NULL,
                target_val REAL NOT NULL,
                prev_val REAL NOT NULL,
                delta_val REAL NOT NULL,
                score_pct REAL NOT NULL
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_fin_ops_metrics").fetchone()[0] == 0:
            domain_units = {
                "smart_transport": [
                    ("京沪高速走廊", "干线通道", 860.0),
                    ("长三角环线", "都市圈网", 780.0),
                    ("珠三角枢纽段", "都市圈网", 720.0),
                    ("成渝双城干线", "西部干线", 610.0),
                    ("京港澳中部段", "干线通道", 690.0),
                    ("沿海货运专线", "货运专线", 540.0),
                ],
                "telecom_net": [
                    ("华东智算集群", "核心算力", 940.0),
                    ("华南液冷节点", "核心算力", 830.0),
                    ("京津冀骨干群", "骨干传输", 790.0),
                    ("成渝东数节点", "西部算力", 660.0),
                    ("华中边缘枢纽", "边缘计算", 580.0),
                    ("西北绿电算力", "西部算力", 510.0),
                ],
                "smart_hospital": [
                    ("心血管医学中心", "重点专科", 880.0),
                    ("急诊创伤中心", "急危重症", 810.0),
                    ("肿瘤精准放疗科", "重点专科", 740.0),
                    ("骨科与运动医学", "外科中心", 670.0),
                    ("神经内科病区", "内科中心", 620.0),
                    ("智慧检验影像部", "医技平台", 550.0),
                ],
            }
            months = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]
            rows_ops = []
            for dom, units in domain_units.items():
                for u_idx, (uname, cat, base) in enumerate(units):
                    for m_idx, mon in enumerate(months):
                        wave = 1.0 + 0.08 * math.sin(m_idx * 0.9 + u_idx * 0.6) + 0.025 * m_idx
                        actual = round(base * wave, 1)
                        target = round(base * (1.03 + 0.018 * m_idx), 1)
                        prev = round(actual * (0.93 + 0.02 * ((u_idx + m_idx) % 3)), 1)
                        delta = round(actual - prev, 1)
                        score = round(min(118.0, (actual / max(1.0, target)) * 100.0), 1)
                        rows_ops.append((dom, uname, cat, mon, actual, target, prev, delta, score))
            bconn.executemany(
                "INSERT INTO v22_fin_ops_metrics (domain, unit_name, category, month, actual_val, target_val, prev_val, delta_val, score_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rows_ops,
            )

        # 3) 跨月 180 天日粒度日历热力与事件表（驱动 ec_calendar_heat & viz_timeline）
        bconn.execute(
            """
            CREATE TABLE IF NOT EXISTS v22_calendar_activity (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL,
                biz_date TEXT NOT NULL,
                unit_name TEXT NOT NULL,
                activity_val REAL NOT NULL,
                event_title TEXT NOT NULL,
                level TEXT NOT NULL
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_calendar_activity").fetchone()[0] == 0:
            start_d = dt.date(2026, 6, 1)
            dom_meta = {
                "smart_transport": ("京沪高速走廊", "长三角环线", "高峰保畅调度", 120.0),
                "telecom_net": ("华东智算集群", "华南液冷节点", "算力弹性扩容", 85.0),
                "smart_hospital": ("急诊创伤中心", "心血管医学中心", "门急诊高峰响应", 95.0),
            }
            cal_rows = []
            for dom, (u1, u2, evt_prefix, base) in dom_meta.items():
                for d_i in range(180):
                    cur_d = (start_d + dt.timedelta(days=d_i)).isoformat()
                    val = round(base + 38.0 * math.sin(d_i / 11.0) + (d_i % 7) * 6.5, 1)
                    lv = "高负荷" if val > base + 42 else ("正常" if val > base - 10 else "低谷")
                    cal_rows.append((dom, cur_d, u1 if d_i % 2 == 0 else u2, val, f"{evt_prefix}#{d_i + 1}", lv))
            bconn.executemany(
                "INSERT INTO v22_calendar_activity (domain, biz_date, unit_name, activity_val, event_title, level) VALUES (?, ?, ?, ?, ?, ?)",
                cal_rows,
            )

        # 4) 工程建设与改造里程碑排程表（驱动 viz_gantt & viz_timeline）
        bconn.execute(
            """
            CREATE TABLE IF NOT EXISTS v22_project_milestones (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL,
                task_name TEXT NOT NULL,
                phase TEXT NOT NULL,
                start_date TEXT NOT NULL,
                end_date TEXT NOT NULL,
                progress_pct REAL NOT NULL,
                owner TEXT NOT NULL
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_project_milestones").fetchone()[0] == 0:
            ms_rows = [
                # telecom_net 算力液冷改造
                ("telecom_net", "机房冷板管网勘测", "准备期", "2026-07-01", "2026-07-20", 100.0, "基建组"),
                ("telecom_net", "CDU 液冷分配单元到货", "采购期", "2026-07-18", "2026-08-12", 100.0, "供应链"),
                ("telecom_net", "A区 120 机柜冷板安装", "施工期", "2026-08-10", "2026-09-18", 92.0, "机电一队"),
                ("telecom_net", "骨干 400G 光模块割接", "联调期", "2026-09-15", "2026-10-10", 85.0, "网络组"),
                ("telecom_net", "PUE 1.15 满载压测", "验收期", "2026-10-08", "2026-11-05", 70.0, "运维中心"),
                ("telecom_net", "全集群投产与监控纳管", "投产期", "2026-11-01", "2026-12-01", 55.0, "总控中心"),
                # smart_transport 高速智慧扩容
                ("smart_transport", "沿线毫米波雷达布点设计", "准备期", "2026-07-05", "2026-07-28", 100.0, "设计院"),
                ("smart_transport", "收费站自由流门架吊装", "施工期", "2026-08-01", "2026-09-05", 100.0, "工程一局"),
                ("smart_transport", "隧道机电与可变情报板联网", "施工期", "2026-08-25", "2026-10-02", 88.0, "机电队"),
                ("smart_transport", "路网数字孪生态势平台联调", "联调期", "2026-09-25", "2026-10-28", 76.0, "信息部"),
                ("smart_transport", "应急保畅与清障联动演练", "验收期", "2026-10-20", "2026-11-18", 62.0, "指挥中心"),
                ("smart_transport", "全线智慧通行正式上线", "投产期", "2026-11-15", "2026-12-10", 40.0, "运营公司"),
                # building_bim 智慧楼宇自控改造
                ("building_bim", "BIM 全专业模型轻量化梳理", "准备期", "2026-07-02", "2026-07-25", 100.0, "BIM中心"),
                ("building_bim", "冷站磁悬浮机组吊装就位", "施工期", "2026-07-22", "2026-08-30", 100.0, "暖通组"),
                ("building_bim", "BACnet 末端传感与阀门接入", "施工期", "2026-08-20", "2026-09-25", 90.0, "自控组"),
                ("building_bim", "冷机群控 COP 寻优算法联调", "联调期", "2026-09-20", "2026-10-22", 80.0, "算法组"),
                ("building_bim", "能源站消防与防排烟联锁测试", "验收期", "2026-10-18", "2026-11-15", 65.0, "安环部"),
                ("building_bim", "楼宇零碳托管正式交付", "投产期", "2026-11-12", "2026-12-08", 45.0, "物业运维"),
            ]
            bconn.executemany(
                "INSERT INTO v22_project_milestones (domain, task_name, phase, start_date, end_date, progress_pct, owner) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ms_rows,
            )

        # 5) 高频采样录波表（驱动 viz_uplot_scope & gl_surface3d）
        bconn.execute(
            """
            CREATE TABLE IF NOT EXISTS v22_highfreq_waveforms (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL,
                ts_time TEXT NOT NULL,
                ch1_val REAL NOT NULL,
                ch2_val REAL NOT NULL,
                ch3_val REAL NOT NULL
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_highfreq_waveforms").fetchone()[0] == 0:
            wf_rows = []
            t0 = dt.datetime(2026, 12, 4, 8, 0, 0)
            for dom, b1, b2, b3 in (
                ("telecom_net", 420.0, 285.0, 115.0),
                ("smart_transport", 1680.0, 920.0, 410.0),
                ("building_bim", 54.0, 42.0, 18.5),
            ):
                for i in range(120):
                    ts_s = (t0 + dt.timedelta(minutes=i * 2)).strftime("%Y-%m-%d %H:%M")
                    c1 = round(b1 + b1 * 0.16 * math.sin(i / 8.5) + b1 * 0.05 * math.cos(i / 2.8), 2)
                    c2 = round(b2 + b2 * 0.14 * math.cos(i / 10.0) + b2 * 0.04 * math.sin(i / 3.2), 2)
                    c3 = round(b3 + b3 * 0.18 * math.sin(i / 6.0 + 0.9), 2)
                    wf_rows.append((dom, ts_s, c1, c2, c3))
            bconn.executemany(
                "INSERT INTO v22_highfreq_waveforms (domain, ts_time, ch1_val, ch2_val, ch3_val) VALUES (?, ?, ?, ?, ?)",
                wf_rows,
            )

        # 6) 多维 3D 工况与拓扑/树表节点表（驱动 gl_bar3d / gl_scatter3d / gl_globe / viz_cyto_topo / ctrl_tree_table）
        bconn.execute(
            """
            CREATE TABLE IF NOT EXISTS v22_3d_spatial_nodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL,
                zone TEXT NOT NULL,
                node_name TEXT NOT NULL,
                x_val REAL NOT NULL,
                y_val REAL NOT NULL,
                z_val REAL NOT NULL,
                load_val REAL NOT NULL,
                latency_ms REAL NOT NULL,
                status TEXT NOT NULL
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM v22_3d_spatial_nodes").fetchone()[0] == 0:
            node_specs = {
                "telecom_net": [
                    ("华东算力域", "上海临港核心节点", 121.8, 30.9, 92.4, 86.5, 4.2, "正常"),
                    ("华东算力域", "杭州未来液冷中心", 120.1, 30.3, 84.1, 79.2, 5.1, "正常"),
                    ("华南算力域", "深圳前海智算枢纽", 113.9, 22.5, 88.6, 82.0, 6.4, "正常"),
                    ("华南算力域", "广州琶洲骨干节点", 113.3, 23.1, 76.2, 71.4, 5.8, "正常"),
                    ("京津冀域", "北京亦庄算网主站", 116.5, 39.8, 95.0, 91.2, 3.6, "高负荷"),
                    ("西部绿电域", "成都天府东数节点", 104.1, 30.5, 72.5, 65.8, 8.9, "正常"),
                    ("西部绿电域", "贵安绿色液冷集群", 106.6, 26.4, 68.0, 62.1, 9.5, "正常"),
                    ("华中枢纽域", "武汉光谷中继核心", 114.4, 30.5, 79.4, 74.6, 6.0, "正常"),
                ],
                "smart_transport": [
                    ("华东路网", "京沪苏州收费枢纽", 120.6, 31.3, 88.0, 84.5, 18.2, "繁忙"),
                    ("华东路网", "沪杭嘉兴智慧门架", 120.8, 30.7, 79.5, 76.2, 14.6, "畅通"),
                    ("京津冀网", "京港澳涿州主线站", 115.9, 39.5, 91.2, 88.0, 22.4, "繁忙"),
                    ("华南路网", "广深虎门跨海大桥", 113.6, 22.8, 94.5, 92.1, 26.8, "预警"),
                    ("华南路网", "深中通道东人工岛", 113.8, 22.6, 82.3, 78.9, 15.0, "畅通"),
                    ("成渝路网", "成渝内江智慧服务区", 105.0, 29.6, 66.4, 61.5, 11.2, "畅通"),
                    ("华中路网", "京港澳郑州枢纽立交", 113.7, 34.7, 85.1, 80.3, 19.5, "繁忙"),
                    ("沿海走廊", "沈海宁波跨海通道", 121.5, 29.9, 73.8, 69.0, 12.8, "畅通"),
                ],
                "building_bim": [
                    ("冷热源机房", "B2层1号磁悬浮冷机", 12.0, 8.0, 6.8, 78.5, 2.1, "高效"),
                    ("冷热源机房", "B2层2号离心式冷机", 18.0, 8.0, 6.1, 72.0, 2.4, "高效"),
                    ("冷热源机房", "B2层一次冷冻水泵群", 24.0, 10.0, 5.4, 68.4, 1.8, "正常"),
                    ("主塔楼低区", "F06 综合办公新风机", 15.0, 22.0, 4.9, 64.2, 3.2, "正常"),
                    ("主塔楼中区", "F18 变风量VAV主箱", 21.0, 35.0, 5.2, 74.8, 3.6, "正常"),
                    ("主塔楼高区", "F32 屋顶冷却塔阵列", 28.0, 48.0, 5.9, 81.3, 2.9, "高负荷"),
                    ("裙楼商业区", "L02 中庭智能照明控柜", 8.0, 16.0, 4.2, 58.6, 1.5, "正常"),
                    ("配电监控室", "B1层 10kV 智能微断柜", 6.0, 6.0, 6.4, 70.1, 1.2, "正常"),
                ],
                "smart_hospital": [
                    ("急危重症楼", "急诊抢救室1病区", 10.0, 12.0, 94.0, 91.5, 3.5, "繁忙"),
                    ("急危重症楼", "综合 ICU 重症监护", 14.0, 14.0, 89.2, 87.0, 2.8, "高负荷"),
                    ("内科住院楼", "心内科一病区", 22.0, 18.0, 86.5, 83.4, 4.2, "正常"),
                    ("内科住院楼", "神经内科二病区", 26.0, 20.0, 78.0, 75.2, 4.8, "正常"),
                    ("外科手术楼", "洁净复合手术中心", 32.0, 24.0, 91.0, 88.6, 3.1, "运行中"),
                    ("外科手术楼", "骨科精准病房", 36.0, 26.0, 74.5, 71.0, 5.0, "正常"),
                    ("医技楼", "3.0T 核磁影像中心", 18.0, 30.0, 83.2, 80.5, 6.2, "繁忙"),
                    ("医技楼", "全自动流水线检验科", 24.0, 32.0, 79.8, 76.9, 4.5, "正常"),
                ],
            }
            n_rows = []
            for dom, items in node_specs.items():
                for z, nm, xv, yv, zv, lv, lat, st in items:
                    n_rows.append((dom, z, nm, xv, yv, zv, lv, lat, st))
            bconn.executemany(
                "INSERT INTO v22_3d_spatial_nodes (domain, zone, node_name, x_val, y_val, z_val, load_val, latency_ms, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                n_rows,
            )

        bconn.commit()
    finally:
        bconn.close()
    return str(db_path)


def _register_showcase_datasource_and_datasets(conn: Any, db_path_str: str, ts: str) -> None:
    """在元数据库幂等注册第 7 套示范数据源与 19 个语义数据集。"""
    ds_name = "高阶工程与商业分析示范库 (SQLite)"
    cfg_json = json.dumps({"path": db_path_str}, ensure_ascii=False)
    row = conn.execute("SELECT id FROM datasources WHERE name = ?", (ds_name,)).fetchone()
    if row:
        ds_id = int(row["id"])
        conn.execute(
            "UPDATE datasources SET config_json=?, updated_at=? WHERE id=?",
            (cfg_json, ts, ds_id),
        )
    else:
        cur = conn.execute(
            """
            INSERT INTO datasources (name, type, config_json, description, created_at, updated_at)
            VALUES (?, 'sqlite', ?, ?, ?, ?)
            """,
            (
                ds_name,
                cfg_json,
                "v22.7 全平台 111 种组件 >= 4 次覆盖专用示范库（含设备 XY 曲线、多行业月度指标、180天日历、工程排程、高频录波与 3D 空间拓扑节点）",
                ts,
                ts,
            ),
        )
        ds_id = int(cur.lastrowid)

    xy_fields = ["domain", "unit_id", "unit_name", "rated_val", "point_count", *[c for i in range(1, 13) for c in (f"p{i}", f"o{i}")]]
    ops_fields = ["unit_name", "category", "month", "actual_val", "target_val", "prev_val", "delta_val", "score_pct"]
    cal_fields = ["biz_date", "unit_name", "activity_val", "event_title", "level"]
    gantt_fields = ["task_name", "phase", "start_date", "end_date", "progress_pct", "owner"]
    wave_fields = ["ts_time", "ch1_val", "ch2_val", "ch3_val"]
    node_fields = ["zone", "node_name", "x_val", "y_val", "z_val", "load_val", "latency_ms", "status"]

    datasets_spec = [
        ("v22_xy_wind_power", "风电机组风速-功率 XY 特性横表", "SELECT * FROM v22_equipment_xy_curves WHERE domain='wind_turbine' ORDER BY rated_val ASC", xy_fields, "microgrid"),
        ("v22_xy_chiller_cop", "BIM 冷水机组负载-COP 能效 XY 横表", "SELECT * FROM v22_equipment_xy_curves WHERE domain='chiller_cop' ORDER BY rated_val ASC", xy_fields, "construction"),
        ("v22_xy_pump_head", "市政管网泵组流量-扬程 XY 特性横表", "SELECT * FROM v22_equipment_xy_curves WHERE domain='pump_head' ORDER BY rated_val ASC", xy_fields, "city_energy"),
        ("v22_ops_transport", "智慧交通高速走廊月度运营指标", "SELECT unit_name, category, month, actual_val, target_val, prev_val, delta_val, score_pct FROM v22_fin_ops_metrics WHERE domain='smart_transport' ORDER BY month, actual_val DESC", ops_fields, "traffic"),
        ("v22_ops_telecom", "通信算网集群能效与 SLA 月度指标", "SELECT unit_name, category, month, actual_val, target_val, prev_val, delta_val, score_pct FROM v22_fin_ops_metrics WHERE domain='telecom_net' ORDER BY month, actual_val DESC", ops_fields, "telecom"),
        ("v22_ops_hospital", "智慧医院临床科室质控与床位指标", "SELECT unit_name, category, month, actual_val, target_val, prev_val, delta_val, score_pct FROM v22_fin_ops_metrics WHERE domain='smart_hospital' ORDER BY month, actual_val DESC", ops_fields, "hospital"),
        ("v22_cal_transport", "智慧交通 180 天路网高峰日历", "SELECT biz_date, unit_name, activity_val, event_title, level FROM v22_calendar_activity WHERE domain='smart_transport' ORDER BY biz_date", cal_fields, "traffic"),
        ("v22_cal_telecom", "通信算网 180 天算力调度日历", "SELECT biz_date, unit_name, activity_val, event_title, level FROM v22_calendar_activity WHERE domain='telecom_net' ORDER BY biz_date", cal_fields, "telecom"),
        ("v22_cal_hospital", "智慧医院 180 天急诊响应日历", "SELECT biz_date, unit_name, activity_val, event_title, level FROM v22_calendar_activity WHERE domain='smart_hospital' ORDER BY biz_date", cal_fields, "hospital"),
        ("v22_gantt_telecom", "算力中心液冷改造工程排程", "SELECT task_name, phase, start_date, end_date, progress_pct, owner FROM v22_project_milestones WHERE domain='telecom_net' ORDER BY start_date", gantt_fields, "telecom"),
        ("v22_gantt_transport", "高速智慧扩容改造工程排程", "SELECT task_name, phase, start_date, end_date, progress_pct, owner FROM v22_project_milestones WHERE domain='smart_transport' ORDER BY start_date", gantt_fields, "traffic"),
        ("v22_gantt_bim", "智慧楼宇自控节能改造排程", "SELECT task_name, phase, start_date, end_date, progress_pct, owner FROM v22_project_milestones WHERE domain='building_bim' ORDER BY start_date", gantt_fields, "construction"),
        ("v22_wave_telecom", "算网骨干吞吐高频采样录波", "SELECT ts_time, ch1_val, ch2_val, ch3_val FROM v22_highfreq_waveforms WHERE domain='telecom_net' ORDER BY ts_time", wave_fields, "telecom"),
        ("v22_wave_transport", "高速车流密度高频监测录波", "SELECT ts_time, ch1_val, ch2_val, ch3_val FROM v22_highfreq_waveforms WHERE domain='smart_transport' ORDER BY ts_time", wave_fields, "traffic"),
        ("v22_wave_bim", "暖通管网压差与冷量高频录波", "SELECT ts_time, ch1_val, ch2_val, ch3_val FROM v22_highfreq_waveforms WHERE domain='building_bim' ORDER BY ts_time", wave_fields, "construction"),
        ("v22_nodes_telecom", "全国算网集群 3D 空间与拓扑节点", "SELECT zone, node_name, x_val, y_val, z_val, load_val, latency_ms, status FROM v22_3d_spatial_nodes WHERE domain='telecom_net'", node_fields, "telecom"),
        ("v22_nodes_transport", "跨省高速路网 3D 空间与拓扑节点", "SELECT zone, node_name, x_val, y_val, z_val, load_val, latency_ms, status FROM v22_3d_spatial_nodes WHERE domain='smart_transport'", node_fields, "traffic"),
        ("v22_nodes_bim", "智慧楼宇设备 3D 空间与拓扑节点", "SELECT zone, node_name, x_val, y_val, z_val, load_val, latency_ms, status FROM v22_3d_spatial_nodes WHERE domain='building_bim'", node_fields, "construction"),
        ("v22_nodes_hospital", "智慧医院多病区运营与质控节点", "SELECT zone, node_name, x_val, y_val, z_val, load_val, latency_ms, status FROM v22_3d_spatial_nodes WHERE domain='smart_hospital'", node_fields, "hospital"),
    ]

    for code, name, sql_text, flds, scene in datasets_spec:
        fjson = json.dumps(flds, ensure_ascii=False)
        ex = conn.execute("SELECT id FROM datasets WHERE code = ?", (code,)).fetchone()
        if ex:
            conn.execute(
                "UPDATE datasets SET datasource_id=?, name=?, query_text=?, fields_json=?, scene_code=?, updated_at=? WHERE id=?",
                (ds_id, name, sql_text, fjson, scene, ts, ex["id"]),
            )
        else:
            conn.execute(
                """
                INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, config_json, scene_code, created_at, updated_at)
                VALUES (?, ?, ?, 'sql', ?, '[]', ?, '{"cacheTtl": 0}', ?, ?, ?)
                """,
                (ds_id, name, code, sql_text, fjson, scene, ts, ts),
            )


def _build_office_analytics_screen(
    prefix: str,
    title: str,
    subtitle: str,
    ops_ds: str,
    cal_ds: str,
    theme: str,
) -> dict[str, Any]:
    """构建覆盖全部 12 款 Office/ECharts 高阶图表 + 2 个共享矢量形状的行业分析大屏。"""
    widgets = [
        _w(f"{prefix}_title", "title", title, 16, 10, 1160, 44, st={"text": title, "subtitle": subtitle, "align": "left"}),
        _w(f"{prefix}_shp1", "shape", "行业星标", 1188, 14, 34, 34, st={"shapeType": "star5", "bg": "rgba(250,204,21,0.22)", "borderColor": "#FACC15", "borderWidth": 2}),
        _w(f"{prefix}_shp2", "shape", "趋势指示箭头", 1228, 16, 36, 30, st={"shapeType": "arrow_right", "bg": "rgba(56,189,248,0.22)", "borderColor": "#38BDF8", "borderWidth": 2}),
        _w(f"{prefix}_waterfall", "ec_waterfall", "核心单元增减贡献瀑布图", 16, 62, 304, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "delta_val"}),
        _w(f"{prefix}_bullet", "ec_bullet", "目标达成率 KPI 子弹图", 330, 62, 304, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "actual_val"}),
        _w(f"{prefix}_pareto", "ec_histogram_pareto", "核心贡献帕累托分布 (80/20)", 644, 62, 304, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "actual_val"}),
        _w(f"{prefix}_hbar", "ec_hbar", "单元实绩水平双向对比条", 958, 62, 306, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "actual_val"}),
        _w(f"{prefix}_stackbar", "ec_stacked_bar", "月度实绩与目标堆叠柱图", 16, 282, 304, 210, dc={"datasetCode": ops_ds, "xField": "month", "yField": "actual_val"}),
        _w(f"{prefix}_areastk", "ec_area_stack", "月度运营规模堆叠面积演进", 330, 282, 304, 210, dc={"datasetCode": ops_ds, "xField": "month", "yField": "actual_val"}),
        _w(f"{prefix}_nested", "ec_nested_pie", "分类与单元子母嵌套双环图", 644, 282, 304, 210, dc={"datasetCode": ops_ds, "xField": "category", "yField": "actual_val"}),
        _w(f"{prefix}_radial", "ec_radial_bar", "综合达成度极坐标玉玦图", 958, 282, 306, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "score_pct"}),
        _w(f"{prefix}_dumbbell", "ec_dumbbell", "上期与本期哑铃差值对比", 16, 502, 304, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "actual_val"}),
        _w(f"{prefix}_mindmap", "ec_mindmap", "业务结构思维导图组织树", 330, 502, 304, 210, dc={"datasetCode": ops_ds, "xField": "category", "yField": "actual_val"}),
        _w(f"{prefix}_race", "ec_race_bar", "月度排名动态竞速条形图", 644, 502, 304, 210, dc={"datasetCode": ops_ds, "xField": "unit_name", "yField": "actual_val"}),
        _w(f"{prefix}_calheat", "ec_calendar_heat", "180 天运行强度日历热力图", 958, 502, 306, 210, dc={"datasetCode": cal_ds, "xField": "biz_date", "yField": "activity_val"}),
    ]
    return {"width": 1280, "height": 728, "theme": theme, "vars": {}, "widgets": widgets, "interactions": []}


def _build_3d_topo_gantt_screen(
    prefix: str,
    title: str,
    subtitle: str,
    nodes_ds: str,
    wave_ds: str,
    gantt_ds: str,
    mermaid_code: str,
    theme: str,
    xy_ds: str = "",
    xy_x_title: str = "",
    xy_y_title: str = "",
) -> dict[str, Any]:
    """构建覆盖全部 4 款 3D WebGL + 5 款专业开源引擎（+ 可选 XY 特性曲线）+ 2 个矢量形状的工程态势舱。"""
    widgets = [
        _w(f"{prefix}_title", "title", title, 16, 10, 1160, 44, st={"text": title, "subtitle": subtitle, "align": "left"}),
        _w(f"{prefix}_shp1", "shape", "流程节点标记", 1188, 14, 34, 34, st={"shapeType": "hexagon", "bg": "rgba(16,185,129,0.22)", "borderColor": "#10B981", "borderWidth": 2}),
        _w(f"{prefix}_shp2", "shape", "流向箭头", 1228, 16, 36, 30, st={"shapeType": "arrow_right", "bg": "rgba(56,189,248,0.22)", "borderColor": "#38BDF8", "borderWidth": 2}),
        _w(f"{prefix}_globe", "gl_globe", "跨区互联 3D 科技地球", 16, 62, 304, 224, dc={"datasetCode": nodes_ds}),
        _w(f"{prefix}_bar3d", "gl_bar3d", "节点负载 3D 立体柱矩阵", 330, 62, 304, 224, dc={"datasetCode": nodes_ds, "xField": "node_name", "yField": "load_val"}),
        _w(f"{prefix}_surf3d", "gl_surface3d", "高频运行工况 3D 峰峦曲面", 644, 62, 304, 224, dc={"datasetCode": wave_ds}),
        _w(f"{prefix}_scat3d", "gl_scatter3d", "多维指标 3D 空间散点聚类", 958, 62, 306, 224, dc={"datasetCode": nodes_ds}),
        _w(f"{prefix}_cyto", "viz_cyto_topo", "核心节点 Cytoscape 交互拓扑", 16, 296, 408, 214, dc={"datasetCode": nodes_ds}),
        _w(f"{prefix}_uplot", "viz_uplot_scope", "毫秒级高频通道 uPlot 录波示波", 434, 296, 412, 214, dc={"datasetCode": wave_ds, "xField": "ts_time", "yField": "ch1_val"}),
        _w(f"{prefix}_mermaid", "viz_mermaid", "业务协同架构 Mermaid 流程图", 856, 296, 408, 214, st={"mermaidCode": mermaid_code}),
        _w(f"{prefix}_gantt", "viz_gantt", "重点工程改造交互甘特排程", 16, 520, 416 if xy_ds else 618, 206, dc={"datasetCode": gantt_ds}),
        _w(f"{prefix}_timeline", "viz_timeline", "阶段里程碑多轨事件时间轴", 442 if xy_ds else 644, 520, 404 if xy_ds else 620, 206, dc={"datasetCode": gantt_ds}),
    ]
    if xy_ds:
        widgets.append(
            _w(
                f"{prefix}_xy",
                "xy_curve",
                "设备工况成对横表 XY 特性曲线",
                856,
                520,
                408,
                206,
                dc={"datasetCode": xy_ds},
                st={
                    "xyLayout": "wide_pairs",
                    "xyXPrefix": "p",
                    "xyYPrefix": "o",
                    "xyCountField": "point_count",
                    "xyXTitle": xy_x_title,
                    "xyYTitle": xy_y_title,
                    "xyLabelFields": ["unit_name"],
                    "smooth": True,
                },
            )
        )
    return {"width": 1280, "height": 740, "theme": theme, "vars": {}, "widgets": widgets, "interactions": []}


def _build_qt_xy_wizard_mdi_screen(
    prefix: str,
    title: str,
    subtitle: str,
    nodes_ds: str,
    cal_ds: str,
    theme: str,
    xy_ds: str = "",
    xy_x_title: str = "",
    xy_y_title: str = "",
    include_split: bool = False,
) -> dict[str, Any]:
    """构建覆盖 Qt 向导/MDI/树表/月历/穿梭框/属性表/手风琴/停靠栏（+ 可选 XY 特性曲线与分割按钮）+ 2 个矢量形状的工程工作台。"""
    widgets = [
        _w(f"{prefix}_title", "title", title, 16, 10, 1160, 44, st={"text": title, "subtitle": subtitle, "align": "left"}),
        _w(f"{prefix}_shp1", "shape", "状态菱形标", 1188, 14, 34, 34, st={"shapeType": "diamond", "bg": "rgba(16,185,129,0.22)", "borderColor": "#10B981", "borderWidth": 2}),
        _w(f"{prefix}_shp2", "shape", "流程箭头", 1228, 16, 36, 30, st={"shapeType": "arrow_right", "bg": "rgba(56,189,248,0.22)", "borderColor": "#38BDF8", "borderWidth": 2}),
        _w(
            f"{prefix}_wizard",
            "ctrl_wizard",
            "三步标准作业向导",
            16,
            62,
            430,
            290,
            st={
                "tabs": [{"key": "s1", "label": "1. 选择对象"}, {"key": "s2", "label": "2. 设定阈值"}, {"key": "s3", "label": "3. 复核下发"}],
                "activeTab": "s1",
                "finishText": "确认下发",
            },
        ),
        _w(
            f"{prefix}_transfer",
            "ctrl_transfer",
            "作业单元双列穿梭框",
            10,
            10,
            406,
            195,
            dc={"datasetCode": nodes_ds, "xField": "node_name"},
            st={"leftTitle": "备选单元", "rightTitle": "已选队列"},
            parent_id=f"{prefix}_wizard",
            parent_tab="s1",
        ),
        _w(
            f"{prefix}_step2_in",
            "ctrl_input",
            "目标运行限值",
            14,
            16,
            240,
            40,
            st={"label": "安全限值", "defaultValue": "85", "validatorType": "int", "min": 10, "max": 100},
            parent_id=f"{prefix}_wizard",
            parent_tab="s2",
        ),
        _w(
            f"{prefix}_step3_lbl",
            "ctrl_label",
            "作业复核摘要",
            14,
            16,
            380,
            64,
            st={"valueMode": "expr", "template": "已选单元：{{var.sel_units}} | 排班日期：{{var.sel_date}}", "accentColor": "#10B981"},
            parent_id=f"{prefix}_wizard",
            parent_tab="s3",
        ),
        _w(
            f"{prefix}_tree",
            "ctrl_tree_table",
            "分区设备多列属性树表",
            456,
            62,
            468,
            290,
            dc={"datasetCode": nodes_ds},
            st={"groupField": "zone", "labelField": "node_name", "columns": ["load_val", "latency_ms", "status"], "actionLabel": "定位"},
        ),
        _w(
            f"{prefix}_dock",
            "ctrl_dock",
            "可停靠排班与日志侧栏",
            934,
            62,
            330,
            650,
            st={"dockSide": "right", "collapsed": False},
        ),
        _w(
            f"{prefix}_cal",
            "ctrl_calendar",
            "月度值守排班日历",
            8,
            8,
            312,
            275,
            dc={"datasetCode": cal_ds, "xField": "biz_date"},
            st={"dateField": "biz_date"},
            parent_id=f"{prefix}_dock",
        ),
        _w(
            f"{prefix}_toolbox",
            "ctrl_toolbox",
            "运行参数手风琴抽屉",
            8,
            292,
            312,
            220,
            st={"tabs": [{"key": "p1", "label": "运行定值"}, {"key": "p2", "label": "告警阈值"}], "activeTab": "p1"},
            parent_id=f"{prefix}_dock",
        ),
        _w(
            f"{prefix}_prop",
            "ctrl_prop_table",
            "选中节点属性键值表",
            6,
            6,
            296,
            150,
            dc={"datasetCode": nodes_ds},
            st={
                "fields": [
                    {"key": "target_load", "label": "目标负载(%)", "type": "number", "value": 80},
                    {"key": "mode", "label": "调控模式", "type": "select", "value": "自动寻优", "options": ["自动寻优", "经济优先", "安全闭锁"]},
                    {"key": "auto_guard", "label": "越限联锁", "type": "switch", "value": True},
                ]
            },
            parent_id=f"{prefix}_toolbox",
            parent_tab="p1",
        ),
        _w(
            f"{prefix}_log",
            "ctrl_log",
            "指令回显审计流",
            8,
            520,
            312,
            88,
            st={"maxLines": 50},
            parent_id=f"{prefix}_dock",
        ),
        _w(
            f"{prefix}_mdi",
            "ctrl_mdi",
            "多机组多子窗并排监视区 (MDI)",
            16,
            362,
            908,
            350,
            st={"layoutMode": "tile"},
        ),
    ]
    if xy_ds:
        widgets.append(
            _w(
                f"{prefix}_mdi_xy",
                "xy_curve",
                "机组运行 XY 特性曲线",
                0,
                0,
                430,
                280,
                dc={"datasetCode": xy_ds},
                st={
                    "xyLayout": "wide_pairs",
                    "xyXPrefix": "p",
                    "xyYPrefix": "o",
                    "xyCountField": "point_count",
                    "xyXTitle": xy_x_title,
                    "xyYTitle": xy_y_title,
                    "xyLabelFields": ["unit_name"],
                    "smooth": True,
                },
                parent_id=f"{prefix}_mdi",
            )
        )
    else:
        widgets.append(
            _w(
                f"{prefix}_mdi_bar",
                "bar",
                "各单元运行负荷对比",
                0,
                0,
                430,
                280,
                dc={"datasetCode": nodes_ds, "xField": "node_name", "yField": "load_val"},
                parent_id=f"{prefix}_mdi",
            )
        )
    widgets.append(
        _w(
            f"{prefix}_mdi_tbl",
            "table",
            "在线监测指标明细表",
            0,
            0,
            430,
            280,
            dc={"datasetCode": nodes_ds, "columns": ["zone", "node_name", "load_val", "latency_ms", "status"]},
            parent_id=f"{prefix}_mdi",
        )
    )
    if include_split:
        widgets.append(
            _w(
                f"{prefix}_split",
                "ctrl_split_button",
                "一键调度指令",
                948,
                14,
                220,
                36,
                st={
                    "text": "执行并网方案",
                    "variant": "primary",
                    "menuItems": [
                        {"value": "sim", "label": "仅潮流仿真预演"},
                        {"value": "exec", "label": "下发并固化定值"},
                    ],
                },
            )
        )

    interactions = [
        {"sourceId": f"{prefix}_transfer", "signal": "onChange", "slot": "set_var", "targetId": "", "params": {"varName": "sel_units", "value": "{{event.value}}"}},
        {"sourceId": f"{prefix}_cal", "signal": "onDateClick", "slot": "set_var", "targetId": "", "params": {"varName": "sel_date", "value": "{{event.value}}"}},
        {"sourceId": f"{prefix}_wizard", "signal": "onFinish", "slot": "append_log", "targetId": f"{prefix}_log", "params": {"text": "向导下发成功 -> {{var.sel_units}}"}},
        {"sourceId": f"{prefix}_prop", "signal": "onApply", "slot": "append_log", "targetId": f"{prefix}_log", "params": {"text": "应用参数变更：{{event.value}}"}},
    ]
    return {
        "width": 1280,
        "height": 728,
        "theme": theme,
        "vars": {"sel_units": "待选", "sel_date": "2026-12-04"},
        "widgets": widgets,
        "interactions": interactions,
    }


def seed_v22_full_coverage_showcase(conn: Any, ts: str) -> None:
    """幂等初始化 v22.7 示范库与 9 套跨行业高阶实战大屏，保证全平台 111 种组件均 >= 4 次应用覆盖。"""
    db_path_str = _init_showcase_db()
    ver_row = conn.execute(
        "SELECT value_json FROM system_settings WHERE key = 'v22_showcase_seed_ver'"
    ).fetchone()
    if ver_row and ver_row["value_json"] == V22_SHOWCASE_SEED_VER:
        return

    _register_showcase_datasource_and_datasets(conn, db_path_str, ts)

    specs = [
        (
            "bi_v22_tr_office_analytics",
            "智慧交通路网经营与客流高阶 Office 图表分析舱",
            "traffic",
            "开源3D与专业引擎",
            "全量展示 12 款 Office/ECharts 高阶图表（瀑布/子弹/帕累托/双向条/堆叠/双环/玉玦/哑铃/导图/竞速/日历热力）与矢量形状在高速路网经营中的实战应用",
            _build_office_analytics_screen(
                "tr_of",
                "智慧交通路网经营与客流高阶分析舱",
                "12 款 Office 补缺图表全量实景 · 6 大高速走廊真实指标驱动 · 支持离线导出",
                "v22_ops_transport",
                "v22_cal_transport",
                "deep_blue",
            ),
        ),
        (
            "bi_v22_tc_office_analytics",
            "通信算网集群能效与 SLA 多维分析舱",
            "telecom",
            "开源3D与专业引擎",
            "全量展示 12 款 Office/ECharts 高阶图表与矢量形状在算力集群能效、SLA 达成率与月度竞速排名中的实战应用",
            _build_office_analytics_screen(
                "tc_of",
                "通信算网集群能效与 SLA 多维分析舱",
                "12 款 Office 补缺图表全量实景 · 6 大算力集群真实指标驱动",
                "v22_ops_telecom",
                "v22_cal_telecom",
                "cyber_cyan",
            ),
        ),
        (
            "bi_v22_hs_office_analytics",
            "智慧医院临床运营质控与床位效率分析舱",
            "hospital",
            "开源3D与专业引擎",
            "全量展示 12 款 Office/ECharts 高阶图表与矢量形状在临床科室床位周转、质控评分与 180 天急诊热力分析中的实战应用",
            _build_office_analytics_screen(
                "hs_of",
                "智慧医院临床运营质控与床位效率分析舱",
                "12 款 Office 补缺图表全量实景 · 6 大临床科室真实数据驱动",
                "v22_ops_hospital",
                "v22_cal_hospital",
                "emerald_grid",
            ),
        ),
        (
            "bi_v22_tc_3d_topo_gantt",
            "通信算网 3D 立体态势与液冷改造排程舱",
            "telecom",
            "开源3D与专业引擎",
            "融合 3D 地球/3D柱/3D曲面/3D散点、Cytoscape 算网拓扑、uPlot 高频吞吐录波、Mermaid 架构图、甘特排程与事件时间轴",
            _build_3d_topo_gantt_screen(
                "tc3d",
                "通信算网 3D 立体态势与液冷改造排程舱",
                "4 款 3D WebGL + 5 款专业开源可视化引擎 · 算力液冷改造全流程监控",
                "v22_nodes_telecom",
                "v22_wave_telecom",
                "v22_gantt_telecom",
                'flowchart LR\n  A["骨干 400G 光网"] --> B["液冷算力集群"]\n  B --> C["AI 调度与 PUE 监控"]\n  C --> D["多租户 SLA 保障"]',
                "deep_blue",
            ),
        ),
        (
            "bi_v22_tr_3d_topo_gantt",
            "跨省高速路网 3D 态势与扩容工程排程舱",
            "traffic",
            "开源3D与专业引擎",
            "融合 4 款 3D WebGL 态势视图、Cytoscape 路网枢纽拓扑、uPlot 车流高频录波、Mermaid 保畅流程与高速扩容甘特排程",
            _build_3d_topo_gantt_screen(
                "tr3d",
                "跨省高速路网 3D 态势与扩容工程排程舱",
                "4 款 3D WebGL + 5 款专业开源引擎 · 高速路网与扩容工程双维度态势",
                "v22_nodes_transport",
                "v22_wave_transport",
                "v22_gantt_transport",
                'flowchart LR\n  A["毫米波雷达感知"] --> B["自由流门架融合"]\n  B --> C["路网态势推演"]\n  C --> D["应急保畅联动"]',
                "cyber_cyan",
            ),
        ),
        (
            "bi_v22_bm_3d_xy_gantt",
            "智慧建筑 BIM 冷机 XY 能效与 3D 运维排程舱",
            "construction",
            "开源3D与专业引擎",
            "融合 BIM 冷水机组负载-COP 成对横表 XY 特性曲线、4 款 3D WebGL 楼宇态势、Cytoscape 设备拓扑、uPlot 压差录波与节能改造甘特排程",
            _build_3d_topo_gantt_screen(
                "bm3d",
                "智慧建筑 BIM 冷机 XY 能效与 3D 运维排程舱",
                "冷机 COP 成对横表 XY 特性曲线 + 4 款 3D WebGL + 5 款专业引擎",
                "v22_nodes_bim",
                "v22_wave_bim",
                "v22_gantt_bim",
                'flowchart LR\n  A["磁悬浮冷站"] --> B["BACnet 末端传感"]\n  B --> C["COP 在线寻优"]\n  C --> D["零碳楼宇托管"]',
                "emerald_grid",
                xy_ds="v22_xy_chiller_cop",
                xy_x_title="冷机负载率 (%)",
                xy_y_title="实时能效 COP",
            ),
        ),
        (
            "bi_v22_mg_wind_xy_wizard",
            "新能源微电网风机 XY 功率特性与并网向导 MDI 台",
            "microgrid",
            "Qt专业调控台",
            "融合风电机组风速-功率成对横表 XY 特性曲线与多步向导、MDI 多子窗、多列属性树表、穿梭框、月历排班、属性键值表、手风琴、停靠栏及分割命令按钮",
            _build_qt_xy_wizard_mdi_screen(
                "mgxy",
                "新能源微电网风机 XY 功率特性与并网向导 MDI 控制台",
                "风速-功率 XY 特性曲线 · 三步并网向导 · MDI 多子窗监视 · Qt 全套工程控件",
                "v22_nodes_bim",
                "v22_cal_telecom",
                "emerald_grid",
                xy_ds="v22_xy_wind_power",
                xy_x_title="轮毂风速 (m/s)",
                xy_y_title="发电功率 (kW)",
                include_split=True,
            ),
        ),
        (
            "bi_v22_ce_pump_xy_wizard",
            "城市能源管网泵组 XY 扬程特性与多区调度 MDI 向导台",
            "city_energy",
            "Qt专业调控台",
            "融合市政管网泵组流量-扬程成对横表 XY 特性曲线与多步调度向导、MDI 多子窗、树表、月历排班、穿梭框、属性表、手风琴与可停靠侧栏",
            _build_qt_xy_wizard_mdi_screen(
                "cexy",
                "城市能源管网泵组 XY 扬程特性与多区调度 MDI 向导台",
                "流量-扬程 XY 特性曲线 · 多区泵站调度向导 · MDI 并排监视与参数表",
                "v22_nodes_telecom",
                "v22_cal_transport",
                "deep_blue",
                xy_ds="v22_xy_pump_head",
                xy_x_title="供水流量 (m³/h)",
                xy_y_title="泵组扬程 (m)",
                include_split=False,
            ),
        ),
        (
            "bi_v22_hs_qt_ops_workbench",
            "智慧医院急诊排班向导与多病区 MDI 质控工作台",
            "hospital",
            "Qt专业调控台",
            "融合急诊排班三步向导、多病区 MDI 并排监视、科室多列属性树表、穿梭框、月历值守、属性键值表、手风琴抽屉与可停靠审计侧栏",
            _build_qt_xy_wizard_mdi_screen(
                "hsqt",
                "智慧医院急诊排班向导与多病区 MDI 质控工作台",
                "三步排班向导 · 多病区 MDI 并排监控 · 科室属性树表与实时值守日历",
                "v22_nodes_hospital",
                "v22_cal_hospital",
                "cyber_cyan",
                include_split=False,
            ),
        ),
    ]

    for code, name, scene_code, category, desc, cfg in specs:
        cfg_json = json.dumps(cfg, ensure_ascii=False)
        existing = conn.execute("SELECT id FROM dashboards WHERE code = ?", (code,)).fetchone()
        if existing:
            conn.execute(
                "UPDATE dashboards SET name=?, category=?, description=?, config_json=?, scene_code=?, deleted_at='', updated_at=? WHERE id=?",
                (name, category, desc, cfg_json, scene_code, ts, existing["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO dashboards (name, code, category, description, config_json, scene_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (name, code, category, desc, cfg_json, scene_code, ts, ts),
            )

    conn.execute(
        "INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES ('v22_showcase_seed_ver', ?, ?)",
        (V22_SHOWCASE_SEED_VER, ts),
    )
