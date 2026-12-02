"""v20.2 全平台 14 应用场景 × 3 套 = 42 套差异化高交互炫酷大屏模板种子模块。

设计原则：
1. 绝不千篇一律：每个场景结合行业真实业务、数据集与专属配色，新增 3 套布局完全不同的专题大屏：
   - 系列 1（交互实战指挥台）：3 级多级树 + 业务台账表格单元格条件联动设备 + 按钮调用模态窗与受控指令（4 种空间骨架轮换）
   - 系列 2（数字孪生态势舱）：离线高清 SVG 行业拓扑图(image) + 页签/堆叠/滚动/分割容器 + 周期巡检(ctrl_timer) + 同源 iframe（3 种空间骨架轮换）
   - 系列 3（高阶决策推演屏）：全套高阶 ECharts + 轮播指标 + 滑块/单选/复选/开关/日期实时推演 + 站内广播 + 批示弹窗（3 种空间骨架轮换）
2. 全组件高覆盖：叠加已有大屏后，全平台全部 77 种组件 + 5 种科技装饰素材均 >= 4 次以上覆盖。
3. 零旧版 (Q...) 括号噪音、零悬空 datasetCode / interaction 引用、幂等写入绝不覆盖用户自建资产。
"""

from __future__ import annotations

import json
import sqlite3
import urllib.parse
from typing import Any

from backend.db import get_spatiotemporal_db_path

V20_PLAYBOOK_SEED_VER = "v20.2_42screens_diverse_r2"

_GEO_DS_TABLE_MAP = {
    "st_geo_general_hubs": "st_general_hubs",
    "st_geo_energy_grid": "st_energy_grid_geo",
    "st_geo_antarctic": "st_antarctic_geo",
    "st_geo_traffic": "st_traffic_geo",
    "st_geo_telecom": "st_telecom_geo",
    "st_geo_sports_ent": "st_sports_ent_geo",
    "st_geo_hosp_const": "st_hosp_const_geo",
    "st_geo_edu": "st_edu_geo",
}

_CAT_LABEL_MAP = {
    "power_grid": "电力主网",
    "microgrid": "新能源微电网",
    "city_energy": "城市能源互联网",
    "zero_carbon": "零碳园区",
    "cluster": "南极站群微网",
    "single_station": "单站设施单元",
    "hospital": "医联体院区",
    "construction": "BIM工程标段",
}


def _build_live_db_tree(geo_ds_code: str, cat_col: str, root_label: str) -> list[dict[str, Any]]:
    """直接从真实 SQLite 时空示范库动态构建 3 级对象树（1级全部 -> 2级真实分类 -> 3级真实站点名），确保点任意节点右侧表格 100% 精准筛选。"""
    tbl = _GEO_DS_TABLE_MAP.get(geo_ds_code)
    if not tbl:
        return []
    try:
        b = sqlite3.connect(get_spatiotemporal_db_path())
        rows = b.execute(f"SELECT DISTINCT {cat_col}, name FROM {tbl} ORDER BY {cat_col}, id").fetchall()
        b.close()
    except Exception:
        return []
    if not rows:
        return []
    grouped: dict[str, list[str]] = {}
    for cat_val, name_val in rows:
        grouped.setdefault(str(cat_val or ""), []).append(str(name_val or ""))
    cat_children: list[dict[str, Any]] = []
    for ci, (cat_val, names) in enumerate(grouped.items()):
        friendly = _CAT_LABEL_MAP.get(cat_val, cat_val)
        cat_children.append({
            "id": f"cat_{ci}",
            "label": f"{friendly} ({len(names)})",
            "value": cat_val,
            "children": [
                {"id": f"leaf_{ci}_{ni}", "label": nm, "value": nm}
                for ni, nm in enumerate(names)
            ],
        })
    return [{
        "id": "root_all",
        "label": f"{root_label} ({len(rows)}项)",
        "value": "",
        "children": cat_children,
    }]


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


def _svg_diagram_uri(
    title: str,
    subtitle: str,
    nodes: list[tuple[str, str, int, int, str]],
    links: list[tuple[int, int]],
    accent: str = "#38BDF8",
    accent2: str = "#34D399",
) -> str:
    """生成离线自包含暗色科技 SVG 行业工艺/拓扑/平面图 Data URI（100% 无网络依赖、零 404）。"""
    lines_svg = []
    for a, b in links:
        if 0 <= a < len(nodes) and 0 <= b < len(nodes):
            _, _, x1, y1, _ = nodes[a]
            _, _, x2, y2, _ = nodes[b]
            mx = (x1 + x2) // 2
            lines_svg.append(
                f'<path d="M{x1},{y1} C{mx},{y1} {mx},{y2} {x2},{y2}" '
                f'fill="none" stroke="{accent}" stroke-width="2" stroke-opacity="0.72" stroke-dasharray="6 4"/>'
            )
    nodes_svg = []
    for name, metric, cx, cy, col in nodes:
        nodes_svg.append(
            f'<g transform="translate({cx - 64},{cy - 24})">'
            f'<rect width="128" height="48" rx="8" fill="#0F1D36" stroke="{col}" stroke-width="1.6"/>'
            f'<circle cx="14" cy="16" r="4" fill="{col}"/>'
            f'<text x="24" y="20" fill="#E2E8F0" font-size="11.5" font-weight="600" font-family="sans-serif">{name}</text>'
            f'<text x="14" y="38" fill="{col}" font-size="10.5" font-family="monospace">{metric}</text>'
            f"</g>"
        )
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 340">'
        "<defs>"
        '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
        '<stop offset="0%" stop-color="#071122"/><stop offset="100%" stop-color="#0E1E38"/>'
        "</linearGradient>"
        '<pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">'
        '<path d="M24 0 L0 0 0 24" fill="none" stroke="#1E3A5F" stroke-width="0.6" stroke-opacity="0.5"/>'
        "</pattern>"
        "</defs>"
        '<rect width="640" height="340" fill="url(#bg)"/>'
        '<rect width="640" height="340" fill="url(#grid)"/>'
        f'<rect x="12" y="10" width="616" height="40" rx="6" fill="#0B1830" stroke="{accent}" stroke-opacity="0.5"/>'
        f'<text x="26" y="29" fill="#F8FAFC" font-size="13.5" font-weight="700" font-family="sans-serif">{title}</text>'
        f'<text x="26" y="44" fill="{accent2}" font-size="10" font-family="sans-serif">{subtitle}</text>'
        + "".join(lines_svg)
        + "".join(nodes_svg)
        + "</svg>"
    )
    return "data:image/svg+xml;charset=utf-8," + urllib.parse.quote(svg, safe="")


def _pb_shell(
    bg: str,
    page_name: str,
    widgets: list[dict[str, Any]],
    interactions: list[dict[str, Any]],
    vars_map: dict[str, Any],
    palette: str = "power",
) -> dict[str, Any]:
    return {
        "seedVersion": V20_PLAYBOOK_SEED_VER,
        "canvas": {
            "width": 1280,
            "height": 740,
            "bg": bg,
            "bgColor": bg,
            "theme": "scifi",
            "palette": palette,
            "layoutMode": "fixed",
            "gridSize": 10,
            "refreshSec": 0,
            "mobileResponsive": True,
        },
        "vars": vars_map,
        "pages": [{"name": page_name, "widgets": widgets}],
        "interactions": interactions,
    }


def _geo_dc(ds: str, gtype: str, vf: str) -> dict[str, Any]:
    if gtype in ("geo_arc_3d", "l7_line_arc"):
        return {"datasetCode": ds, "srcLonField": "src_lon", "srcLatField": "src_lat", "dstLonField": "dst_lon", "dstLatField": "dst_lat", "valueField": vf, "nameField": "name"}
    if gtype in ("geo_path_line", "l7_line_path"):
        return {"datasetCode": ds, "geoField": "path_json", "valueField": vf, "nameField": "name"}
    if gtype in ("geo_polygon_3d", "l7_polygon_3d"):
        return {"datasetCode": ds, "geoField": "polygon_json", "heightField": "height_m", "valueField": vf, "nameField": "name"}
    return {"datasetCode": ds, "lonField": "lon", "latField": "lat", "valueField": vf, "nameField": "name"}


# ======================== 14 应用场景行业画像配置 ========================

V20_SCENE_PROFILES: list[dict[str, Any]] = [
    {
        "scene": "general",
        "codes": ("bi_v20_gen_exec_hub", "bi_v20_gen_twin_portal", "bi_v20_gen_decision_matrix"),
        "names": ("集团经营指挥与多级机构联控屏", "企业业务架构拓扑与跨区门户融合舱", "经营目标多维推演与高阶决策看板"),
        "bg": ("#061021", "#08162B", "#0A1326"),
        "accent": "#38BDF8", "accent2": "#F59E0B", "palette": "power",
        "geo_ds": "st_geo_general_hubs", "ts_ds": "st_ts_general", "cat_f": "region",
        "v1_f": "revenue_w", "v1_lbl": "节点营收", "v1_unit": "万",
        "v2_f": "orders_cnt", "v2_lbl": "订单规模", "v2_unit": "单",
        "ts_f1": ("revenue_w", "实绩营收(万)"), "ts_f2": ("target_w", "目标预算(万)"),
        "twin_geo": "geo_grid_3d", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_sankey", "ec_sunburst", "ec_treemap"),
        "actions": ["下发经营督办单", "启动大区促销", "调整季度预算", "导出审计简报"],
        "tree": [
            {"id": "g_all", "label": "集团总部", "value": "全国", "children": [
                {"id": "g_hd", "label": "华东事业部", "value": "华东", "children": [{"id": "g_sh", "label": "上海运营中心", "value": "上海"}, {"id": "g_hz", "label": "杭州数字枢纽", "value": "杭州"}]},
                {"id": "g_hn", "label": "华南事业部", "value": "华南", "children": [{"id": "g_sz", "label": "深圳前海总部", "value": "深圳"}, {"id": "g_gz", "label": "广州交付中心", "value": "广州"}]},
                {"id": "g_hb", "label": "华北事业部", "value": "华北", "children": [{"id": "g_bj", "label": "北京政企中心", "value": "北京"}]},
            ]}
        ],
        "diag_nodes": [("集团决策中枢", "KPI 104%", 110, 175, "#38BDF8"), ("华东营收枢纽", "928.9万", 310, 105, "#34D399"), ("华南交付枢纽", "945.2万", 310, 245, "#F59E0B"), ("智能供应链", "准时98.4%", 520, 175, "#A855F7")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "power_grid",
        "codes": ("bi_v20_pg_substation_cmd", "bi_v20_pg_twin_scada", "bi_v20_pg_dispatch_eval"),
        "names": ("变电站多级巡检与保护定值联动台", "特高压主接线拓扑与全网孪生监控舱", "电网负荷多维剖析与AGC策略推演屏"),
        "bg": ("#040F1E", "#061528", "#071122"),
        "accent": "#00E5FF", "accent2": "#F59E0B", "palette": "power",
        "geo_ds": "st_geo_energy_grid", "ts_ds": "st_ts_energy_ops", "cat_f": "domain",
        "v1_f": "capacity_mw", "v1_lbl": "变电容量", "v1_unit": "MW",
        "v2_f": "load_rate", "v2_lbl": "实时负载率", "v2_unit": "%",
        "ts_f1": ("load_mw", "全网负荷(MW)"), "ts_f2": ("plan_mw", "日前计划(MW)"),
        "twin_geo": "geo_path_line", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_heatmap", "ec_graph", "ec_polar"),
        "actions": ["投切主变冷却器", "AGC有功调峰", "切换备用母线", "保护定值核查"],
        "tree": [
            {"id": "pg_all", "label": "省级电网调度", "value": "主网", "children": [
                {"id": "pg_500", "label": "500kV超高压网", "value": "500kV", "children": [{"id": "pg_t1", "label": "东郊站#1主变", "value": "东郊站"}, {"id": "pg_t2", "label": "西山站#2主变", "value": "西山站"}]},
                {"id": "pg_220", "label": "220kV枢纽网", "value": "220kV", "children": [{"id": "pg_t3", "label": "滨海变220kV母线", "value": "滨海变"}, {"id": "pg_t4", "label": "高新站SVC装置", "value": "高新站"}]},
            ]}
        ],
        "diag_nodes": [("500kV主母线", "502.4kV", 105, 175, "#00E5FF"), ("#1主变压器", "负载 82%", 305, 110, "#34D399"), ("#2主变压器", "负载 91%", 305, 240, "#F59E0B"), ("220kV馈线群", "潮流正常", 525, 175, "#38BDF8")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "microgrid",
        "codes": ("bi_v20_mg_ems_cmd", "bi_v20_mg_twin_topology", "bi_v20_mg_storage_sim"),
        "names": ("光储充微网多级设备与并离网联控台", "源网荷储单线拓扑与能量路由态势舱", "储能SOC峰谷套利与消纳决策看板"),
        "bg": ("#05161B", "#071D24", "#06141B"),
        "accent": "#10B981", "accent2": "#38BDF8", "palette": "emerald",
        "geo_ds": "st_geo_energy_grid", "ts_ds": "st_ts_energy_ops", "cat_f": "domain",
        "v1_f": "flow_mw", "v1_lbl": "微网交换功率", "v1_unit": "MW",
        "v2_f": "load_rate", "v2_lbl": "储能SOC率", "v2_unit": "%",
        "ts_f1": ("pv_mw", "光伏出力(MW)"), "ts_f2": ("storage_mw", "储能充放(MW)"),
        "twin_geo": "geo_hex_3d", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_boxplot", "ec_candlestick", "ec_pictorial"),
        "actions": ["切换孤岛保电", "启动谷电充电", "限制光伏反送", "PCS一键复位"],
        "tree": [
            {"id": "mg_all", "label": "源网荷储微网", "value": "全网", "children": [
                {"id": "mg_pv", "label": "分布式光伏群", "value": "光伏", "children": [{"id": "mg_inv1", "label": "屋顶逆变器#1", "value": "INV-1"}, {"id": "mg_inv2", "label": "车棚逆变器#2", "value": "INV-2"}]},
                {"id": "mg_ess", "label": "液冷储能电站", "value": "储能", "children": [{"id": "mg_pcs1", "label": "PCS变流器#A", "value": "PCS-A"}, {"id": "mg_bms1", "label": "BMS电池簇#1", "value": "BMS-1"}]},
            ]}
        ],
        "diag_nodes": [("分布式光伏阵", "4.8 MW", 105, 110, "#F59E0B"), ("液冷储能PCS", "SOC 76%", 105, 240, "#10B981"), ("微网交流母线", "400V/50Hz", 320, 175, "#38BDF8"), ("超充与柔性负荷", "3.9 MW", 530, 175, "#A855F7")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "city_energy",
        "codes": ("bi_v20_ce_vpp_cmd", "bi_v20_ce_vpp_workbench", "bi_v20_ce_multi_energy"),
        "names": ("城市能源站多级台账与削峰联控台", "城市虚拟电厂（VPP）分层堆叠指挥台", "电热冷气耦合碳效多维分析决策屏"),
        "bg": ("#091026", "#0B142E", "#0D1229"),
        "accent": "#818CF8", "accent2": "#06B6D4", "palette": "cyber",
        "geo_ds": "st_geo_energy_grid", "ts_ds": "st_ts_energy_ops", "cat_f": "domain",
        "v1_f": "capacity_mw", "v1_lbl": "聚合可调容量", "v1_unit": "MW",
        "v2_f": "carbon_t", "v2_lbl": "碳排强度", "v2_unit": "t",
        "ts_f1": ("load_mw", "城区总负荷(MW)"), "ts_f2": ("price_yuan", "现货电价(元)"),
        "twin_geo": "geo_grid_3d", "twin_geo2": "geo_path_line",
        "ec_pair": ("ec_parallel", "ec_themeriver", "ec_effect_scatter"),
        "actions": ["下发VPP削峰令", "启动冰蓄冷释冷", "调高热网回温", "充电桩有序降载"],
        "tree": [
            {"id": "ce_all", "label": "城市能源互联网", "value": "全市", "children": [
                {"id": "ce_vpp", "label": "虚拟电厂聚合商", "value": "VPP", "children": [{"id": "ce_cbd", "label": "CBD楼宇空调群", "value": "CBD群"}, {"id": "ce_ev", "label": "光储充放站群", "value": "超充群"}]},
                {"id": "ce_heat", "label": "综合供热冷网", "value": "热冷网", "children": [{"id": "ce_h1", "label": "北区能源中心", "value": "北区站"}]},
            ]}
        ],
        "diag_nodes": [("城市VPP云脑", "可调 185MW", 105, 175, "#818CF8"), ("商业楼宇群", "削峰 62MW", 315, 105, "#38BDF8"), ("区域热冷管网", "供温 86°C", 315, 245, "#F59E0B"), ("电网需求响应", "响应率99%", 530, 175, "#34D399")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "zero_carbon",
        "codes": ("bi_v20_zc_carbon_cmd", "bi_v20_zc_twin_flow", "bi_v20_zc_esg_studio"),
        "names": ("零碳园区楼宇多级树与碳警联动台", "零碳园区源网荷储碳流数字孪生舱", "园区绿电消纳与ESG碳账单推演屏"),
        "bg": ("#051714", "#071F1B", "#061916"),
        "accent": "#34D399", "accent2": "#FBBF24", "palette": "emerald",
        "geo_ds": "st_geo_energy_grid", "ts_ds": "st_ts_energy_ops", "cat_f": "domain",
        "v1_f": "carbon_t", "v1_lbl": "碳减排量", "v1_unit": "t",
        "v2_f": "load_rate", "v2_lbl": "绿电占比", "v2_unit": "%",
        "ts_f1": ("pv_mw", "绿电发电(MW)"), "ts_f2": ("wind_mw", "风电消纳(MW)"),
        "twin_geo": "geo_polygon_3d", "twin_geo2": "geo_hex_3d",
        "ec_pair": ("ec_sankey", "ec_polar", "ec_treemap"),
        "actions": ["开启地源热泵", "切换全绿电模式", "冻结高耗能车间", "生成ESG碳核查单"],
        "tree": [
            {"id": "zc_all", "label": "零碳示范园区", "value": "全园", "children": [
                {"id": "zc_a", "label": "A区科创研发楼", "value": "A区", "children": [{"id": "zc_a1", "label": "A1光储一体化楼", "value": "A1楼"}, {"id": "zc_a2", "label": "A2冰蓄冷机房", "value": "A2机房"}]},
                {"id": "zc_b", "label": "B区智能制造区", "value": "B区", "children": [{"id": "zc_b1", "label": "B1零碳总装车间", "value": "B1车间"}]},
            ]}
        ],
        "diag_nodes": [("屋顶光伏/风电", "绿电 88%", 105, 110, "#34D399"), ("地源热泵+蓄冷", "COP 4.6", 105, 240, "#38BDF8"), ("园区碳排核算核", "净排 0.4t", 320, 175, "#FBBF24"), ("绿证与碳交易", "余量+120t", 530, 175, "#10B981")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "antarctic_cluster",
        "codes": ("bi_v20_ac_polar_cmd", "bi_v20_ac_sat_twin", "bi_v20_ac_polar_eval"),
        "names": ("南极站群多级测控与极寒告警联控台", "极地站群卫星航线与补给孪生指挥舱", "极昼极夜风光氢储节油推演决策屏"),
        "bg": ("#051126", "#081833", "#071329"),
        "accent": "#38BDF8", "accent2": "#A78BFA", "palette": "power",
        "geo_ds": "st_geo_antarctic", "ts_ds": "st_ts_antarctic", "cat_f": "station_group",
        "v1_f": "power_kw", "v1_lbl": "站群出力", "v1_unit": "kW",
        "v2_f": "clean_pct", "v2_lbl": "清洁占比", "v2_unit": "%",
        "ts_f1": ("wind_kw", "极地风电(kW)"), "ts_f2": ("load_kw", "站群负荷(kW)"),
        "twin_geo": "geo_path_line", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_sunburst", "ec_heatmap", "ec_effect_scatter"),
        "actions": ["启动抗寒柴发备用", "切换极轨卫星链路", "开启氢燃料电池", "下发雪龙号补给单"],
        "tree": [
            {"id": "ac_all", "label": "南极考察站群", "value": "全洲", "children": [
                {"id": "ac_east", "label": "东南极片区", "value": "东南极", "children": [{"id": "ac_zs", "label": "中山站主微网", "value": "中山站"}, {"id": "ac_ts", "label": "泰山站无人微网", "value": "泰山站"}]},
                {"id": "ac_ross", "label": "罗斯海片区", "value": "罗斯海", "children": [{"id": "ac_ql", "label": "秦岭站综合微网", "value": "秦岭站"}, {"id": "ac_cc", "label": "长城站风光储网", "value": "长城站"}]},
            ]}
        ],
        "diag_nodes": [("极轨卫星测控", "时延 420ms", 105, 175, "#A78BFA"), ("秦岭站微网", "清洁 78%", 315, 105, "#38BDF8"), ("中山站微网", "清洁 64%", 315, 245, "#34D399"), ("雪龙号补给链", "燃油储备85%", 530, 175, "#F59E0B")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "antarctic_qinling",
        "codes": ("bi_v20_aq_cabin_cmd", "bi_v20_aq_cabin_scada", "bi_v20_aq_heat_eval"),
        "names": ("秦岭站舱室设备树与值班保电联控台", "秦岭站主楼能源舱平面 SCADA 孪生舱", "极地单站风氢柴余热回收推演屏"),
        "bg": ("#061326", "#091A30", "#071529"),
        "accent": "#22D3EE", "accent2": "#34D399", "palette": "cyber",
        "geo_ds": "st_geo_antarctic", "ts_ds": "st_ts_antarctic", "cat_f": "station_group",
        "v1_f": "power_kw", "v1_lbl": "单元出力", "v1_unit": "kW",
        "v2_f": "clean_pct", "v2_lbl": "余热效率", "v2_unit": "%",
        "ts_f1": ("wind_kw", "风机出力(kW)"), "ts_f2": ("diesel_kw", "柴发保电(kW)"),
        "twin_geo": "geo_polygon_3d", "twin_geo2": "map",
        "ec_pair": ("ec_graph", "ec_boxplot", "ec_themeriver"),
        "actions": ["投入极寒伴热", "启用氢储供暖", "切换#2保电柴发", "执行舱室巡检"],
        "tree": [
            {"id": "aq_all", "label": "秦岭站主楼", "value": "全站", "children": [
                {"id": "aq_pwr", "label": "新能源发电舱", "value": "发电舱", "children": [{"id": "aq_w1", "label": "抗极寒风机#1", "value": "风机#1"}, {"id": "aq_h2", "label": "制氢储氢单元", "value": "氢能舱"}]},
                {"id": "aq_life", "label": "科考生活保障区", "value": "保障区", "children": [{"id": "aq_heat", "label": "余热回收换热站", "value": "换热站"}]},
            ]}
        ],
        "diag_nodes": [("极寒风机阵", "185 kW", 105, 110, "#22D3EE"), ("氢储+锂电舱", "SOC 84%", 105, 240, "#34D399"), ("主楼配电母排", "母线正常", 320, 175, "#38BDF8"), ("生活舱余热供暖", "+21.5°C", 530, 175, "#F59E0B")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "traffic",
        "codes": ("bi_v20_tr_corridor_ops", "bi_v20_tr_twin_signal", "bi_v20_tr_flow_eval"),
        "names": ("城际路网多级树与拥堵绿波联控屏", "智慧高速绿波路网与信号孪生指挥舱", "多模式潮汐客流剖析与疏导推演屏"),
        "bg": ("#0A1120", "#0C1628", "#0E1322"),
        "accent": "#F97316", "accent2": "#38BDF8", "palette": "amber",
        "geo_ds": "st_geo_traffic", "ts_ds": "st_ts_traffic", "cat_f": "corridor_type",
        "v1_f": "flow_w", "v1_lbl": "走廊客流", "v1_unit": "万",
        "v2_f": "speed_kmh", "v2_lbl": "平均车速", "v2_unit": "km/h",
        "ts_f1": ("total_w", "全域客流(万)"), "ts_f2": ("metro_w", "轨交客流(万)"),
        "twin_geo": "geo_grid_3d", "twin_geo2": "geo_path_line",
        "ec_pair": ("ec_candlestick", "ec_parallel", "ec_heatmap"),
        "actions": ["一键绿波放行", "开启潮汐可变车道", "发布情报板绕行", "调派铁骑疏导"],
        "tree": [
            {"id": "tr_all", "label": "全域交通路网", "value": "全网", "children": [
                {"id": "tr_hw", "label": "城际高速走廊", "value": "高速", "children": [{"id": "tr_g2", "label": "京沪干线段", "value": "京沪段"}, {"id": "tr_g15", "label": "沈海沿海段", "value": "沈海段"}]},
                {"id": "tr_sub", "label": "轨道交通枢纽", "value": "轨交", "children": [{"id": "tr_l1", "label": "地铁1号线枢纽", "value": "1号线"}]},
            ]}
        ],
        "diag_nodes": [("高速入口收费站", "车流 4.2万", 105, 110, "#F97316"), ("枢纽换乘中心", "拥堵 1.8", 105, 240, "#F59E0B"), ("AI信号绿波脑", "配时优化", 320, 175, "#38BDF8"), ("主干道疏导走廊", "均速 54km/h", 530, 175, "#34D399")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "telecom",
        "codes": ("bi_v20_tc_noc_cmd", "bi_v20_tc_noc_studio", "bi_v20_tc_compute_eval"),
        "names": ("东数西算节点树与故障割接联控台", "骨干算网 NOC 多视图堆叠数字孪生舱", "5G切片吞吐与算力时延多维决策屏"),
        "bg": ("#090D24", "#0D1230", "#0A0E26"),
        "accent": "#A855F7", "accent2": "#22D3EE", "palette": "cyber",
        "geo_ds": "st_geo_telecom", "ts_ds": "st_ts_telecom", "cat_f": "hub_role",
        "v1_f": "throughput_gbps", "v1_lbl": "骨干吞吐", "v1_unit": "Gbps",
        "v2_f": "prb_pct", "v2_lbl": "PRB利用率", "v2_unit": "%",
        "ts_f1": ("g5_tb", "5G流量(TB)"), "ts_f2": ("compute_tb", "算网流量(TB)"),
        "twin_geo": "geo_hex_3d", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_graph", "ec_pictorial", "ec_effect_scatter"),
        "actions": ["切换备用光缆路由", "扩容5G切片带宽", "隔离异常BGP节点", "下发割接审批单"],
        "tree": [
            {"id": "tc_all", "label": "东数西算骨干网", "value": "全网", "children": [
                {"id": "tc_e", "label": "东部热点算力圈", "value": "东部", "children": [{"id": "tc_sh", "label": "长三角核心路由器", "value": "长三角"}, {"id": "tc_gd", "label": "大湾区智算枢纽", "value": "大湾区"}]},
                {"id": "tc_w", "label": "西部绿电集群", "value": "西部", "children": [{"id": "tc_gz", "label": "贵安智算中心", "value": "贵安"}, {"id": "tc_nx", "label": "中卫算力集群", "value": "中卫"}]},
            ]}
        ],
        "diag_nodes": [("东部业务接入", "时延 4.8ms", 105, 175, "#22D3EE"), ("400G骨干光缆", "吞吐 840G", 315, 105, "#A855F7"), ("5G行业专网切片", "PRB 68%", 315, 245, "#38BDF8"), ("西部智算集群", "420 PFLOPS", 530, 175, "#34D399")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "sports",
        "codes": ("bi_v20_sp_arena_cmd", "bi_v20_sp_arena_live", "bi_v20_sp_perf_eval"),
        "names": ("联赛场馆树与赛中安保体能联控台", "主场看台分区与赛事孪生多页签舱", "票务声量与球员体能多维推演屏"),
        "bg": ("#140A18", "#180D21", "#120B1C"),
        "accent": "#F43F5E", "accent2": "#FBBF24", "palette": "amber",
        "geo_ds": "st_geo_sports_ent", "ts_ds": "st_ts_sports_ent", "cat_f": "venue_type",
        "v1_f": "attend_k", "v1_lbl": "上座规模", "v1_unit": "千人",
        "v2_f": "heat_idx", "v2_lbl": "赛场热度", "v2_unit": "分",
        "ts_f1": ("ticket_w", "票务营收(万)"), "ts_f2": ("live_dau_w", "直播DAU(万)"),
        "twin_geo": "geo_grid_3d", "twin_geo2": "map",
        "ec_pair": ("ec_polar", "ec_sunburst", "ec_boxplot"),
        "actions": ["开启北门分流通道", "推送现场大屏字幕", "增派看台安保组", "触发VAR回放联动"],
        "tree": [
            {"id": "sp_all", "label": "全国职业联赛", "value": "全联盟", "children": [
                {"id": "sp_n", "label": "北区主场馆", "value": "北区", "children": [{"id": "sp_bj", "label": "工体主赛场", "value": "北京"}, {"id": "sp_qd", "label": "青春足球场", "value": "青岛"}]},
                {"id": "sp_s", "label": "南区主场馆", "value": "南区", "children": [{"id": "sp_sh", "label": "浦东专业球场", "value": "上海"}, {"id": "sp_cd", "label": "凤凰山体育公园", "value": "成都"}]},
            ]}
        ],
        "diag_nodes": [("东看台检票口", "入场 96%", 105, 110, "#F43F5E"), ("西VIP包厢区", "满座 99%", 105, 240, "#FBBF24"), ("中央草坪赛场", "实时心率168", 320, 175, "#34D399"), ("全媒体转播车", "DAU 860万", 530, 175, "#38BDF8")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "entertainment",
        "codes": ("bi_v20_en_tour_hub", "bi_v20_en_stage_twin", "bi_v20_en_boxoffice_sim"),
        "names": ("全国巡演场馆树与加场审批联控屏", "演艺舞台声光矩阵与文旅孪生态势舱", "票房热度与全媒体宣发推演决策屏"),
        "bg": ("#150924", "#1B0C2E", "#120921"),
        "accent": "#D946EF", "accent2": "#38BDF8", "palette": "cyber",
        "geo_ds": "st_geo_sports_ent", "ts_ds": "st_ts_sports_ent", "cat_f": "venue_type",
        "v1_f": "box_office_w", "v1_lbl": "票房规模", "v1_unit": "万",
        "v2_f": "heat_idx", "v2_lbl": "全网声量", "v2_unit": "分",
        "ts_f1": ("ticket_w", "演出票房(万)"), "ts_f2": ("social_heat", "社媒声量"),
        "twin_geo": "geo_hex_3d", "twin_geo2": "l7_line_arc",
        "ec_pair": ("ec_themeriver", "ec_sankey", "ec_effect_scatter"),
        "actions": ["审批开启加场票池", "启动热搜宣发包", "切换舞台声光预案", "联动商圈导流"],
        "tree": [
            {"id": "en_all", "label": "全国巡演排期", "value": "全国", "children": [
                {"id": "en_e", "label": "华东巡演站", "value": "华东", "children": [{"id": "en_sh", "label": "梅赛德斯演艺中心", "value": "上海"}, {"id": "en_hz", "label": "奥体网球中心", "value": "杭州"}]},
                {"id": "en_w", "label": "西南巡演站", "value": "西南", "children": [{"id": "en_cd", "label": "东安湖大剧院", "value": "成都"}]},
            ]}
        ],
        "diag_nodes": [("票务核销系统", "售罄 99.2%", 105, 110, "#D946EF"), ("社媒直播矩阵", "热搜 Top3", 105, 240, "#38BDF8"), ("舞台声光总控", "DMX在线", 320, 175, "#F59E0B"), ("场馆周边商圈", "客流+48%", 530, 175, "#34D399")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "hospital",
        "codes": ("bi_v20_hs_er_triage", "bi_v20_hs_clinical_twin", "bi_v20_hs_ops_eval"),
        "names": ("医联体急诊分流与危急值联动指挥台", "院区临床动线与120绿通数字孪生舱", "门急诊床位周转与手术效能决策屏"),
        "bg": ("#051921", "#072029", "#06161F"),
        "accent": "#14B8A6", "accent2": "#F43F5E", "palette": "emerald",
        "geo_ds": "st_geo_hosp_const", "ts_ds": "st_ts_hosp_const", "cat_f": "sector",
        "v1_f": "visits_k", "v1_lbl": "日均接诊", "v1_unit": "千人",
        "v2_f": "beds_occ", "v2_lbl": "床位占用率", "v2_unit": "%",
        "ts_f1": ("clinic_visits", "门诊量(人)"), "ts_f2": ("er_visits", "急诊量(人)"),
        "twin_geo": "geo_path_line", "twin_geo2": "map",
        "ec_pair": ("ec_treemap", "ec_parallel", "ec_pictorial"),
        "actions": ["发起MDT急诊会诊", "开启胸痛绿色通道", "协调ICU备用床位", "推送危急值提醒"],
        "tree": [
            {"id": "hs_all", "label": "区域医联体总院", "value": "全院", "children": [
                {"id": "hs_er", "label": "急诊急救中心", "value": "急诊", "children": [{"id": "hs_r1", "label": "抢救室一区", "value": "抢救区"}, {"id": "hs_icu", "label": "重症监护ICU", "value": "ICU"}]},
                {"id": "hs_op", "label": "外科手术中心", "value": "手术室", "children": [{"id": "hs_or1", "label": "杂交手术间#1", "value": "手术间1"}]},
            ]}
        ],
        "diag_nodes": [("120院前急救", "在途 4车", 105, 110, "#F43F5E"), ("急诊分诊台", "待诊 18人", 105, 240, "#F59E0B"), ("抢救/ICU监护", "床位 86%", 320, 175, "#14B8A6"), ("医联体转诊中心", "绿通畅通", 530, 175, "#38BDF8")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
    {
        "scene": "construction",
        "codes": ("bi_v20_cs_safety_cmd", "bi_v20_cs_bim_site", "bi_v20_cs_progress_eval"),
        "names": ("工程标段多级树与安全整改联控台", "智慧工地 BIM 总平与扬尘塔吊孪生舱", "工期产值进度与安全风险多维决策屏"),
        "bg": ("#131108", "#1A160B", "#12131A"),
        "accent": "#F59E0B", "accent2": "#38BDF8", "palette": "amber",
        "geo_ds": "st_geo_hosp_const", "ts_ds": "st_ts_hosp_const", "cat_f": "sector",
        "v1_f": "progress_pct", "v1_lbl": "BIM施工进度", "v1_unit": "%",
        "v2_f": "height_m", "v2_lbl": "结构高度", "v2_unit": "m",
        "ts_f1": ("bim_prog", "BIM进度(%)"), "ts_f2": ("pm10_ug", "扬尘PM10(μg)"),
        "twin_geo": "geo_grid_3d", "twin_geo2": "geo_polygon_3d",
        "ec_pair": ("ec_candlestick", "ec_heatmap", "ec_sankey"),
        "actions": ["开启围挡喷淋降尘", "塔吊防碰撞锁止", "下发安全停工整改", "验收隐蔽工程"],
        "tree": [
            {"id": "cs_all", "label": "总承包工程群", "value": "全标段", "children": [
                {"id": "cs_1", "label": "一标段超高层", "value": "一标段", "children": [{"id": "cs_t1", "label": "#1动臂塔吊", "value": "塔吊1"}, {"id": "cs_d1", "label": "基坑位移监测", "value": "基坑1"}]},
                {"id": "cs_2", "label": "二标段地下空间", "value": "二标段", "children": [{"id": "cs_m1", "label": "盾构掘进机#2", "value": "盾构2"}]},
            ]}
        ],
        "diag_nodes": [("BIM数字孪生核", "进度 78.5%", 105, 175, "#F59E0B"), ("塔吊防碰撞群", "力矩 64%", 315, 105, "#38BDF8"), ("扬尘噪声喷淋", "PM10 42μg", 315, 245, "#34D399"), ("安全监理整改", "隐患清零", 530, 175, "#F43F5E")],
        "diag_links": [(0, 1), (0, 2), (1, 3), (2, 3)],
    },
    {
        "scene": "education",
        "codes": ("bi_v20_ed_campus_ops", "bi_v20_ed_lab_twin", "bi_v20_ed_mooc_eval"),
        "names": ("双一流高教园区教研与实验室联控台", "智慧校园实验楼宇与算力预约孪生舱", "慕课完课率与科研产出多维决策屏"),
        "bg": ("#0C0E24", "#101330", "#0A0E22"),
        "accent": "#6366F1", "accent2": "#22D3EE", "palette": "cyber",
        "geo_ds": "st_geo_edu", "ts_ds": "st_ts_edu", "cat_f": "campus_zone",
        "v1_f": "students_k", "v1_lbl": "在学规模", "v1_unit": "千人",
        "v2_f": "employ_pct", "v2_lbl": "就业深造率", "v2_unit": "%",
        "ts_f1": ("mooc_k", "慕课在线(千人)"), "ts_f2": ("finish_pct", "完课率(%)"),
        "twin_geo": "geo_hex_3d", "twin_geo2": "map",
        "ec_pair": ("ec_sunburst", "ec_parallel", "ec_graph"),
        "actions": ["审批GPU算力预约", "开放夜间自习楼", "推送课程预警提醒", "导出教务排课表"],
        "tree": [
            {"id": "ed_all", "label": "高教园区总控", "value": "全校", "children": [
                {"id": "ed_ai", "label": "人工智能学部", "value": "AI学部", "children": [{"id": "ed_gpu", "label": "智算实验中心", "value": "智算中心"}, {"id": "ed_rob", "label": "机器人重点实验室", "value": "机器人室"}]},
                {"id": "ed_ee", "label": "电气与能源学院", "value": "电气学院", "children": [{"id": "ed_hv", "label": "高电压仿真大厅", "value": "高压大厅"}]},
            ]}
        ],
        "diag_nodes": [("慕课教务平台", "在线 4.6万", 105, 110, "#6366F1"), ("智算GPU集群", "占用 82%", 105, 240, "#22D3EE"), ("重点实验室群", "预约 36组", 320, 175, "#34D399"), ("就业与科研成果", "深造 94.2%", 530, 175, "#F59E0B")],
        "diag_links": [(0, 2), (1, 2), (2, 3)],
    },
]


# ======================== 系列 1：多级树·表格单元格联动·按钮模态窗指挥台（4种骨架） ========================

def _build_playbook_interactive_cmd(p: dict[str, Any], idx: int) -> dict[str, Any]:
    """系列 1：4 种不同空间骨架，完整演示 3 级多级树 + 表格单元格条件联动设备 + 按钮调用模态窗。"""
    v = idx % 4
    ds = p["geo_ds"]
    cat_f, v1_f, v2_f = p["cat_f"], p["v1_f"], p["v2_f"]
    ac, ac2 = p["accent"], p["accent2"]
    acts = p["actions"]

    # 隐藏模态弹窗（每个场景定制业务标题与动作选项）
    dlg_widgets = [
        _w("pb_dlg", "ctrl_dialog", f"{p['names'][0][:8]} · 受控操作窗", 380, 170, 520, 300, {}, {"width": 520, "height": 300}, z=30),
        _w("pb_dlg_ctx", "ctrl_label", "目标上下文", 14, 12, 492, 62, {}, {"valueMode": "expr", "template": f"目标：{{{{vars.sel_name}}}} ({{{{vars.sel_cat}}}}) | {p['v1_lbl']} {{{{vars.sel_v1}}}}{p['v1_unit']} | {p['v2_lbl']} {{{{vars.sel_v2}}}}{p['v2_unit']}", "accentColor": ac}, "pb_dlg", "default", 31),
        _w("pb_dlg_act", "ctrl_select", "执行指令", 14, 84, 492, 40, {}, {"label": "指令", "options": acts, "defaultValue": acts[0], "multiple": False}, "pb_dlg", "default", 31),
        _w("pb_dlg_note", "ctrl_input", "操作备注", 14, 134, 492, 38, {}, {"label": "备注", "placeholder": "输入审批/处置说明...", "defaultValue": "常规联控处置"}, "pb_dlg", "default", 31),
        _w("pb_dlg_ok", "ctrl_button", "确认下发", 14, 192, 238, 38, {}, {"text": "✓ 确认下发并关闭", "variant": "primary"}, "pb_dlg", "default", 31),
        _w("pb_dlg_cancel", "ctrl_button", "取消关闭", 268, 192, 238, 38, {}, {"text": "取消关闭", "variant": "default"}, "pb_dlg", "default", 31),
    ]

    if v == 0:
        # 骨架 0：左 3 级树 + 中部台账表与终端 + 右侧高密度仪表灯墙
        widgets = [
            _w("d_tb", "decoration", "标题底座", 14, 6, 980, 44, {}, {"decoKind": "title_bar", "color": ac, "accentColor": ac2, "text": p["names"][0], "fontSize": 17}, z=1),
            _w("d_ps", "decoration", "在线脉冲", 1002, 10, 126, 36, {}, {"decoKind": "corner_pulse", "color": ac2, "text": "联控就绪"}, z=2),
            _w("w_clk", "clock", "时钟", 1136, 8, 130, 40, {}, {"frame": "tech"}),
            _w("pb_ctx", "ctrl_label", "当前选中上下文", 14, 58, 530, 44, {}, {"valueMode": "expr", "template": f"选中：{{{{vars.sel_name}}}} ({{{{vars.sel_cat}}}}) · {p['v1_lbl']} {{{{vars.sel_v1}}}}{p['v1_unit']} · {p['v2_lbl']} {{{{vars.sel_v2}}}}{p['v2_unit']}", "accentColor": ac, "frame": "tech"}),
            _w("pb_btn_dlg", "ctrl_button", "打开弹窗", 554, 60, 162, 40, {}, {"text": "❏ 受控操作弹窗", "variant": "primary"}),
            _w("pb_btn_diag", "ctrl_button", "同步诊断", 724, 60, 146, 40, {}, {"text": "▶ 同步巡检诊断", "variant": "default"}),
            _w("pb_btn_alarm", "ctrl_button", "模拟告警", 878, 60, 132, 40, {}, {"text": "⚡ 模拟告警", "variant": "danger"}),
            _w("pb_btn_reset", "ctrl_button", "一键复位", 1018, 60, 118, 40, {}, {"text": "✓ 复位正常", "variant": "default"}),
            _w("pb_time", "ctrl_time", "执行时刻", 1144, 60, 122, 40, {}, {"label": "时刻", "defaultValue": "09:30:00"}),
            _w("pb_tree", "ctrl_tree", "3级业务对象树", 14, 112, 248, 614, {}, {"nodes": p["tree"], "frame": "tech"}),
            _w("pb_tbl", "table", f"实时台账（点行同步仪表 · 点{p['v2_lbl']}启联动 · 双击弹遥控窗）", 272, 112, 604, 396, {"datasetCode": ds, "columns": ["name", cat_f, v1_f, v2_f, "height_m"]}, {"frame": "tech"}),
            _w("pb_log", "ctrl_log", "联动与指令回显终端", 272, 518, 604, 208, {}, {"maxLines": 80, "frame": "tech"}),
            _w("d_bg", "decoration", "角框", 882, 108, 388, 622, {}, {"decoKind": "border_tech", "color": ac, "accentColor": ac2}, z=1),
            _w("pb_lcd", "ctrl_lcd", p["v1_lbl"], 888, 116, 376, 106, {}, {"valueMode": "signal", "defaultValue": 520.0, "decimals": 1, "unit": p["v1_unit"], "color": ac, "frame": "tech"}),
            _w("pb_prog", "ctrl_progress_bar", p["v2_lbl"], 888, 232, 376, 76, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 70, "dangerVal": 88, "unit": p["v2_unit"], "defaultValue": 68, "frame": "tech"}),
            _w("pb_led1", "ctrl_led", "主设备联锁灯", 888, 318, 376, 68, {}, {"label": "主单元联锁状态", "status": "ok", "blink": False, "frame": "tech"}),
            _w("pb_led2", "ctrl_led", "备用执行器状态", 888, 396, 376, 68, {}, {"label": "联控执行装置", "status": "off", "blink": False, "frame": "tech"}),
            _w("pb_echo", "ctrl_label", "最近联动反馈", 888, 474, 376, 248, {}, {"valueMode": "signal", "defaultText": "等待交互：点击左侧 3 级树、中间表格单元格或顶部按钮体验实时联动", "accentColor": ac2, "frame": "tech"}),
            *dlg_widgets,
        ]
    elif v == 1:
        # 骨架 1：顶部水平弹性控制条 + 中部左右可拖拽分割容器（左表+树 / 右曲线+仪表墙）+ 底部横通终端
        widgets = [
            _w("w_hdr", "title", p["names"][0], 14, 8, 956, 40, {"text": p["names"][0]}, {"fontSize": 17, "frame": "tech"}),
            _w("pb_dr", "ctrl_date_range", "快捷时间", 980, 8, 286, 40, {}, {"defaultPreset": "today"}),
            _w("pb_bar", "ctrl_layout_box", "弹性指令条", 14, 56, 1252, 54, {}, {"direction": "row", "gap": 8}, z=2),
            _w("pb_ctx", "ctrl_label", "选中对象", 0, 0, 380, 42, {}, {"valueMode": "expr", "template": f"{{{{vars.sel_name}}}} · {p['v1_lbl']}={{{{vars.sel_v1}}}}{p['v1_unit']}", "accentColor": ac}, "pb_bar", "default", 4),
            _w("pb_btn_dlg", "ctrl_button", "遥控弹窗", 0, 0, 150, 42, {}, {"text": "❏ 打开遥控窗", "variant": "primary"}, "pb_bar", "default", 4),
            _w("pb_btn_diag", "ctrl_button", "同步巡检", 0, 0, 140, 42, {}, {"text": "▶ 同步巡检", "variant": "default"}, "pb_bar", "default", 4),
            _w("pb_btn_alarm", "ctrl_button", "模拟告警", 0, 0, 130, 42, {}, {"text": "⚡ 告警演练", "variant": "danger"}, "pb_bar", "default", 4),
            _w("pb_btn_reset", "ctrl_button", "复位正常", 0, 0, 120, 42, {}, {"text": "✓ 一键复位", "variant": "default"}, "pb_bar", "default", 4),
            _w("pb_split", "ctrl_splitter", "主从分屏工作区", 14, 118, 1252, 434, {}, {"orientation": "horizontal", "splitRatio": 56}, z=2),
            _w("pb_tree", "ctrl_tree", "3级对象树", 8, 8, 224, 412, {}, {"nodes": p["tree"], "frame": "tech"}, "pb_split", "pane_a", 4),
            _w("pb_tbl", "table", f"台账联动表（点{p['v2_lbl']}列启联控）", 240, 8, 444, 412, {"datasetCode": ds, "columns": ["name", cat_f, v1_f, v2_f]}, {"frame": "tech"}, "pb_split", "pane_a", 4),
            _w("pb_lcd", "ctrl_lcd", p["v1_lbl"], 8, 8, 250, 110, {}, {"valueMode": "signal", "defaultValue": 520.0, "decimals": 1, "unit": p["v1_unit"], "color": ac, "frame": "tech"}, "pb_split", "pane_b", 4),
            _w("pb_prog", "ctrl_progress_bar", p["v2_lbl"], 266, 8, 260, 110, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 70, "dangerVal": 88, "unit": p["v2_unit"], "defaultValue": 68, "frame": "tech"}, "pb_split", "pane_b", 4),
            _w("pb_led1", "ctrl_led", "联锁状态灯", 8, 126, 250, 64, {}, {"label": "主单元状态", "status": "ok", "blink": False, "frame": "tech"}, "pb_split", "pane_b", 4),
            _w("pb_led2", "ctrl_led", "执行器灯", 266, 126, 260, 64, {}, {"label": "备用联控器", "status": "off", "blink": False, "frame": "tech"}, "pb_split", "pane_b", 4),
            _w("pb_echo", "ctrl_label", "联动回显", 8, 198, 518, 222, {}, {"valueMode": "signal", "defaultText": "拖动中间分割条可自由调节左右区比例；点击左侧表格同步驱动右侧仪表", "accentColor": ac2, "frame": "tech"}, "pb_split", "pane_b", 4),
            _w("d_div", "decoration", "流光分割", 14, 556, 1252, 10, {}, {"decoKind": "divider_flow", "color": ac, "accentColor": ac2}, z=2),
            _w("pb_log", "ctrl_log", "指令回显与联控日志", 14, 570, 1252, 156, {}, {"maxLines": 80, "frame": "tech"}),
            *dlg_widgets,
        ]
    elif v == 2:
        # 骨架 2：左宽台账表+发光边框 + 中部垂直状态指标流 + 右侧 3 级对象树与分组遥控台
        widgets = [
            _w("d_glow", "decoration", "发光框", 10, 56, 566, 466, {}, {"decoKind": "border_glow", "color": ac, "accentColor": ac2}, z=1),
            _w("w_hdr", "title", p["names"][0], 14, 8, 930, 40, {"text": p["names"][0]}, {"fontSize": 17, "frame": "tech"}),
            _w("d_ps", "decoration", "状态脉冲", 954, 10, 140, 36, {}, {"decoKind": "corner_pulse", "color": ac, "text": "实时联控"}, z=2),
            _w("pb_time", "ctrl_time", "执行时刻", 1104, 8, 162, 40, {}, {"label": "时刻", "defaultValue": "10:00:00"}),
            _w("pb_tbl", "table", f"核心监测台账（点击单元格联动中栏仪表，点{p['v2_lbl']}启执行器）", 16, 62, 554, 454, {"datasetCode": ds, "columns": ["name", cat_f, v1_f, v2_f, "height_m"]}, {"frame": "tech"}),
            _w("pb_log", "ctrl_log", "联控执行终端", 14, 530, 558, 196, {}, {"maxLines": 80, "frame": "tech"}),
            _w("pb_ctx", "ctrl_label", "对象上下文", 584, 58, 376, 66, {}, {"valueMode": "expr", "template": f"{{{{vars.sel_name}}}} ({{{{vars.sel_cat}}}}) | {p['v1_lbl']} {{{{vars.sel_v1}}}}{p['v1_unit']}", "accentColor": ac, "frame": "tech"}),
            _w("pb_lcd", "ctrl_lcd", p["v1_lbl"], 584, 134, 376, 114, {}, {"valueMode": "signal", "defaultValue": 520.0, "decimals": 1, "unit": p["v1_unit"], "color": ac, "frame": "tech"}),
            _w("pb_prog", "ctrl_progress_bar", p["v2_lbl"], 584, 258, 376, 80, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 70, "dangerVal": 88, "unit": p["v2_unit"], "defaultValue": 68, "frame": "tech"}),
            _w("pb_led1", "ctrl_led", "主联锁灯", 584, 348, 376, 68, {}, {"label": "主单元健康联锁", "status": "ok", "blink": False, "frame": "tech"}),
            _w("pb_led2", "ctrl_led", "联动执行器", 584, 426, 376, 68, {}, {"label": "应急执行装置", "status": "off", "blink": False, "frame": "tech"}),
            _w("pb_echo", "ctrl_label", "实时响应", 584, 504, 376, 222, {}, {"valueMode": "signal", "defaultText": "点击左侧表格或右侧多级树与按钮组触发全链路响应", "accentColor": ac2, "frame": "tech"}),
            _w("pb_tree", "ctrl_tree", "3级区域对象树", 970, 58, 296, 360, {}, {"nodes": p["tree"], "frame": "tech"}),
            _w("pb_grp", "ctrl_group_box", "快捷遥控指令", 970, 428, 296, 298, {}, {"collapsible": True, "frame": "tech"}, z=2),
            _w("pb_btn_dlg", "ctrl_button", "打开弹窗", 10, 12, 274, 42, {}, {"text": "❏ 受控操作弹窗", "variant": "primary"}, "pb_grp", "default", 4),
            _w("pb_btn_diag", "ctrl_button", "同步诊断", 10, 64, 274, 40, {}, {"text": "▶ 同步巡检诊断", "variant": "default"}, "pb_grp", "default", 4),
            _w("pb_btn_alarm", "ctrl_button", "模拟告警", 10, 114, 274, 40, {}, {"text": "⚡ 模拟超限告警", "variant": "danger"}, "pb_grp", "default", 4),
            _w("pb_btn_reset", "ctrl_button", "复位正常", 10, 164, 274, 40, {}, {"text": "✓ 一键复位正常", "variant": "default"}, "pb_grp", "default", 4),
            *dlg_widgets,
        ]
    else:
        # 骨架 3：顶部双指标横幅 + 左 26% 多级树与按钮 + 右 74% 上台账下仪表日志交错布局
        widgets = [
            _w("d_tb", "decoration", "标题底座", 14, 6, 1252, 44, {}, {"decoKind": "title_bar", "color": ac, "accentColor": ac2, "text": p["names"][0], "fontSize": 17}, z=1),
            _w("pb_tree", "ctrl_tree", "3级业务对象树", 14, 58, 286, 412, {}, {"nodes": p["tree"], "frame": "tech"}),
            _w("pb_grp", "ctrl_group_box", "指令下发区", 14, 480, 286, 246, {}, {"collapsible": True, "frame": "tech"}, z=2),
            _w("pb_btn_dlg", "ctrl_button", "打开弹窗", 10, 10, 264, 38, {}, {"text": "❏ 唤起受控弹窗", "variant": "primary"}, "pb_grp", "default", 4),
            _w("pb_btn_diag", "ctrl_button", "同步巡检", 10, 56, 264, 36, {}, {"text": "▶ 同步诊断指令", "variant": "default"}, "pb_grp", "default", 4),
            _w("pb_btn_alarm", "ctrl_button", "模拟告警", 10, 100, 128, 36, {}, {"text": "⚡ 告警演练", "variant": "danger"}, "pb_grp", "default", 4),
            _w("pb_btn_reset", "ctrl_button", "复位正常", 146, 100, 128, 36, {}, {"text": "✓ 复位正常", "variant": "default"}, "pb_grp", "default", 4),
            _w("pb_ctx", "ctrl_label", "状态摘要", 310, 58, 956, 44, {}, {"valueMode": "expr", "template": f"选中：{{{{vars.sel_name}}}} ({{{{vars.sel_cat}}}}) | {p['v1_lbl']} {{{{vars.sel_v1}}}}{p['v1_unit']} | {p['v2_lbl']} {{{{vars.sel_v2}}}}{p['v2_unit']}", "accentColor": ac, "frame": "tech"}),
            _w("pb_tbl", "table", f"实时监测明细（点击单元格同步下方仪表，点击{p['v2_lbl']}列触发联控）", 310, 110, 956, 306, {"datasetCode": ds, "columns": ["name", cat_f, v1_f, v2_f, "height_m"]}, {"frame": "tech"}),
            _w("pb_lcd", "ctrl_lcd", p["v1_lbl"], 310, 426, 236, 118, {}, {"valueMode": "signal", "defaultValue": 520.0, "decimals": 1, "unit": p["v1_unit"], "color": ac, "frame": "tech"}),
            _w("pb_prog", "ctrl_progress_bar", p["v2_lbl"], 556, 426, 236, 118, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 70, "dangerVal": 88, "unit": p["v2_unit"], "defaultValue": 68, "frame": "tech"}),
            _w("pb_led1", "ctrl_led", "联锁灯", 802, 426, 226, 54, {}, {"label": "主单元联锁", "status": "ok", "blink": False, "frame": "tech"}),
            _w("pb_led2", "ctrl_led", "执行器灯", 802, 490, 226, 54, {}, {"label": "应急执行器", "status": "off", "blink": False, "frame": "tech"}),
            _w("pb_echo", "ctrl_label", "响应回显", 1038, 426, 228, 118, {}, {"valueMode": "signal", "defaultText": "等待操作触发", "accentColor": ac2, "frame": "tech"}),
            _w("pb_log", "ctrl_log", "联控执行日志终端", 310, 554, 956, 172, {}, {"maxLines": 80, "frame": "tech"}),
            *dlg_widgets,
        ]

    interactions = [
        # 多级树联动（点击任意 1/2/3 级节点实时向 SQLite 按 :region 参数筛选刷新右侧台账表）
        {"id": "ix_t_var", "sourceId": "pb_tree", "signal": "onNodeClick", "slot": "set_var", "params": {"varName": "sel_name", "value": "{{event.label}}"}},
        {"id": "ix_t_cat", "sourceId": "pb_tree", "signal": "onNodeClick", "slot": "set_var", "params": {"varName": "sel_cat", "value": "{{event.value}}"}},
        {"id": "ix_t_ref", "sourceId": "pb_tree", "signal": "onNodeClick", "slot": "refresh_widget", "targetId": "pb_tbl", "params": {"queryParams": {"region": "{{event.value}}"}}},
        {"id": "ix_t_echo", "sourceId": "pb_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "pb_echo", "params": {"value": "多级树选中「{{event.label}}」→ 已从数据库实时筛选右侧台账"}},
        {"id": "ix_t_log", "sourceId": "pb_tree", "signal": "onNodeClick", "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "info", "value": "[多级树筛选] 节点={{event.label}} (region={{event.value}})"}},
        {"id": "ix_t_dbl", "sourceId": "pb_tree", "signal": "onNodeDblClick", "slot": "open_dialog", "targetId": "pb_dlg", "params": {}},
        # 表格单元格联动（整行同步 + 条件分流驱动执行器与弹窗）
        {"id": "ix_tb_v1", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "sel_name", "value": "{{event.row.name}}"}},
        {"id": "ix_tb_v2", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "sel_cat", "value": f"{{{{event.row.{cat_f}}}}}"}},
        {"id": "ix_tb_v3", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "sel_v1", "value": f"{{{{event.row.{v1_f}}}}}"}},
        {"id": "ix_tb_v4", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "sel_v2", "value": f"{{{{event.row.{v2_f}}}}}"}},
        {"id": "ix_tb_lcd", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "pb_lcd", "params": {"value": f"{{{{event.row.{v1_f}}}}}"}},
        {"id": "ix_tb_prg", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "pb_prog", "params": {"value": f"{{{{event.row.{v2_f}}}}}"}},
        {"id": "ix_tb_echo", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "pb_echo", "params": {"value": "点击单元格 [{{event.colKey}}={{event.value}}] → 已同步 {{event.row.name}} 实时仪表"}},
        {"id": "ix_tb_log", "sourceId": "pb_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "info", "value": "[表格联动] {{event.row.name}} 列={{event.colKey}} 值={{event.value}}"}},
        {"id": "ix_tb_c1", "sourceId": "pb_tbl", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": v2_f}, "slot": "set_widget_value", "targetId": "pb_led2", "params": {"value": "info"}},
        {"id": "ix_tb_c2", "sourceId": "pb_tbl", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": v2_f}, "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "warn", "value": f"[条件联动] 点击 {p['v2_lbl']} 列({{{{event.value}}}}) → 自动投入 {{{{event.row.name}}}} 联控执行器"}},
        {"id": "ix_tb_c3", "sourceId": "pb_tbl", "signal": "onCellClick", "condition": {"left": "{{event.colKey}}", "op": "eq", "right": "height_m"}, "slot": "open_dialog", "targetId": "pb_dlg", "params": {}},
        {"id": "ix_tb_dbl", "sourceId": "pb_tbl", "signal": "onCellDblClick", "slot": "open_dialog", "targetId": "pb_dlg", "params": {}},
        # 按钮联动
        {"id": "ix_b_dlg", "sourceId": "pb_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "pb_dlg", "params": {}},
        {"id": "ix_b_diag", "sourceId": "pb_btn_diag", "signal": "onClick", "slot": "exec_command", "targetId": "pb_echo", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "pb_log", "cmdParams": {"region": "{{vars.sel_cat}}", "node": "{{vars.sel_name}}", "threshold": "85"}}},
        {"id": "ix_b_al1", "sourceId": "pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_prog", "params": {"value": "94"}},
        {"id": "ix_b_al2", "sourceId": "pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_led1", "params": {"value": "danger"}},
        {"id": "ix_b_al3", "sourceId": "pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_led2", "params": {"value": "info"}},
        {"id": "ix_b_al4", "sourceId": "pb_btn_alarm", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "danger", "value": "[告警演练] {{vars.sel_name}} 超限 94% → 主联锁红灯闪烁 + 备用执行器自动投入"}},
        {"id": "ix_b_rs1", "sourceId": "pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_prog", "params": {"value": "68"}},
        {"id": "ix_b_rs2", "sourceId": "pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_led1", "params": {"value": "ok"}},
        {"id": "ix_b_rs3", "sourceId": "pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_led2", "params": {"value": "off"}},
        {"id": "ix_b_rs4", "sourceId": "pb_btn_reset", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "ok", "value": "[复位完成] {{vars.sel_name}} 恢复正常运行并显示全量台账"}},
        {"id": "ix_b_rs5", "sourceId": "pb_btn_reset", "signal": "onClick", "slot": "refresh_widget", "targetId": "pb_tbl", "params": {"queryParams": {"region": ""}}},
        # 模态弹窗闭环
        {"id": "ix_d_act", "sourceId": "pb_dlg_act", "signal": "onChange", "slot": "set_var", "params": {"varName": "cmd_action", "value": "{{event.value}}"}},
        {"id": "ix_d_note", "sourceId": "pb_dlg_note", "signal": "onChange", "slot": "set_var", "params": {"varName": "cmd_note", "value": "{{event.value}}"}},
        {"id": "ix_d_ok1", "sourceId": "pb_dlg_ok", "signal": "onClick", "slot": "exec_command", "targetId": "pb_echo", "params": {"command_code": "cmd_device_check", "mode": "sync", "logTargetId": "pb_log", "cmdParams": {"region": "{{vars.sel_cat}}", "node": "{{vars.sel_name}}({{vars.cmd_action}})", "threshold": "80"}}},
        {"id": "ix_d_ok2", "sourceId": "pb_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_led2", "params": {"value": "info"}},
        {"id": "ix_d_ok3", "sourceId": "pb_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "pb_log", "params": {"level": "ok", "value": "[弹窗下发] {{vars.sel_name}} · 动作={{vars.cmd_action}} · 备注={{vars.cmd_note}}"}},
        {"id": "ix_d_ok4", "sourceId": "pb_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "pb_dlg", "params": {}},
        {"id": "ix_d_cls", "sourceId": "pb_dlg_cancel", "signal": "onClick", "slot": "close_dialog", "targetId": "pb_dlg", "params": {}},
    ]
    vars_map = {
        "sel_name": p["tree"][0]["label"],
        "sel_cat": p["tree"][0]["value"],
        "sel_v1": "520.0",
        "sel_v2": "68",
        "cmd_action": acts[0],
        "cmd_note": "常规联控处置",
    }
    return _pb_shell(p["bg"][0], "多级树与设备联控", widgets, interactions, vars_map, p["palette"])


# ======================== 系列 2：行业数字孪生拓扑·多视图堆叠/页签·定时巡检舱（3种骨架） ========================

def _build_playbook_twin_studio(p: dict[str, Any], idx: int) -> dict[str, Any]:
    """系列 2：覆盖 image(离线SVG拓扑) + ctrl_tabs/ctrl_stack_container/ctrl_tab_container + ctrl_scroll_area + ctrl_timer + ctrl_spinbox + ctrl_textarea + iframe + map/geo_*。"""
    v = idx % 3
    ds = p["geo_ds"]
    ts_ds = p["ts_ds"]
    ac, ac2 = p["accent"], p["accent2"]
    g1, g2 = p["twin_geo"], p["twin_geo2"]
    svg_url = _svg_diagram_uri(p["names"][1], "离线实时数字孪生工艺与拓扑示意图", p["diag_nodes"], p["diag_links"], ac, ac2)
    f1, f2 = p["ts_f1"], p["ts_f2"]
    ts_st = {
        "granularity": "hour",
        "displayMode": "area",
        "series": [
            {"field": f1[0], "title": f1[1], "seriesType": "smooth", "yAxisIndex": 0, "color": ac, "lineWidth": 2.4, "lineStyle": "solid", "pointShape": "circle", "pointSize": 3.5, "pointColor": ac, "areaFill": True, "stack": False, "editable": True},
            {"field": f2[0], "title": f2[1], "seriesType": "line", "yAxisIndex": 0, "color": ac2, "lineWidth": 2.0, "lineStyle": "dashed", "pointShape": "hollow", "pointSize": 3.0, "pointColor": ac2, "areaFill": False, "stack": False, "editable": False},
        ],
    }

    dlg_widgets = [
        _w("tw_dlg", "ctrl_dialog", "孪生应急审批弹窗", 390, 190, 500, 250, {}, {"width": 500, "height": 250}, z=30),
        _w("tw_dlg_lbl", "ctrl_label", "审批摘要", 14, 14, 472, 62, {}, {"valueMode": "expr", "template": "目标阈值={{vars.tw_sp}}% · 选中节点={{vars.tw_node}} · 预案={{vars.tw_plan}}", "accentColor": ac}, "tw_dlg", "default", 31),
        _w("tw_dlg_ok", "ctrl_button", "批准执行", 14, 140, 228, 38, {}, {"text": "✓ 批准并记录日志", "variant": "primary"}, "tw_dlg", "default", 31),
        _w("tw_dlg_cls", "ctrl_button", "关闭", 258, 140, 228, 38, {}, {"text": "取消关闭", "variant": "default"}, "tw_dlg", "default", 31),
    ]

    if v == 0:
        # 骨架 0：顶部独立 ctrl_tabs 驱动中央巨幅 ctrl_stack_container（4 层视图）+ 右侧分组控制 + 底部日志
        g1_widget = _w("tw_geo1", g1, "3D 空间态势层", 10, 10, 868, 412, _geo_dc(ds, g1, p["v1_f"]), {"basemap": "osm_carto_dark", "pitch": 42, "extruded": True, "colorScheme": "cyan_blue"}, "tw_stack", "l_geo", 4)
        widgets = [
            _w("d_tb", "decoration", "标题底座", 14, 6, 860, 42, {}, {"decoKind": "title_bar", "color": ac, "accentColor": ac2, "text": p["names"][1], "fontSize": 17}, z=1),
            _w("tw_timer", "ctrl_timer", "周期巡检", 884, 8, 200, 38, {}, {"intervalSec": 5, "autoStart": False, "label": "5s自动巡检"}),
            _w("tw_btn_dlg", "ctrl_button", "应急审批", 1094, 8, 172, 38, {}, {"text": "❏ 应急审批弹窗", "variant": "primary"}),
            _w("tw_tabs", "ctrl_tabs", "视图切换条", 14, 56, 892, 38, {}, {"tabs": [{"key": "l_topo", "label": "🧩 行业拓扑图"}, {"key": "l_geo", "label": "🌐 空间态势"}, {"key": "l_tbl", "label": "📋 台账联动"}, {"key": "l_web", "label": "🔗 服务健康页"}], "activeTab": "l_topo"}),
            _w("tw_stack", "ctrl_stack_container", "多层堆叠视口", 14, 100, 892, 434, {}, {"activeTab": "l_topo", "tabs": [{"key": "l_topo", "label": "行业拓扑图"}, {"key": "l_geo", "label": "空间态势"}, {"key": "l_tbl", "label": "台账联动"}, {"key": "l_web", "label": "服务健康页"}], "frame": "tech"}, z=2),
            _w("tw_img", "image", "行业拓扑图", 10, 10, 868, 412, {"url": svg_url}, {"fit": "contain"}, "tw_stack", "l_topo", 4),
            g1_widget,
            _w("tw_tbl", "table", "台账数据联动", 10, 10, 868, 412, {"datasetCode": ds, "columns": ["name", p["cat_f"], p["v1_f"], p["v2_f"]]}, {}, "tw_stack", "l_tbl", 4),
            _w("tw_web", "iframe", "服务健康监测", 10, 10, 868, 412, {"url": "/api/health"}, {}, "tw_stack", "l_web", 4),
            _w("tw_grp", "ctrl_group_box", "阈值与预案区", 916, 56, 350, 310, {}, {"collapsible": True, "frame": "tech"}, z=2),
            _w("tw_spin", "ctrl_spinbox", "告警定值", 10, 10, 326, 40, {}, {"label": "告警定值", "min": 10, "max": 120, "step": 5, "defaultValue": 80, "unit": "%"}, "tw_grp", "default", 4),
            _w("tw_led", "ctrl_led", "联锁状态", 10, 58, 326, 48, {}, {"label": "系统联锁", "status": "ok", "blink": False}, "tw_grp", "default", 4),
            _w("tw_lcd", "ctrl_lcd", p["v1_lbl"], 10, 114, 326, 70, {}, {"valueMode": "signal", "defaultValue": 80.0, "decimals": 1, "unit": "%", "color": ac}, "tw_grp", "default", 4),
            _w("tw_ta", "ctrl_textarea", "应急预案", 10, 192, 326, 74, {}, {"placeholder": "输入行业应急预案...", "defaultValue": f"1. {p['actions'][0]}\n2. {p['actions'][1]}"}, "tw_grp", "default", 4),
            _w("tw_prog", "ctrl_progress_bar", p["v2_lbl"], 916, 376, 350, 68, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 80, "frame": "tech"}),
            _w("tw_map", "map", "全国区域分布", 916, 452, 350, 274, {"datasetCode": "region_geo", "xField": "region", "yField": "revenue"}, {"flyLines": True, "frame": "tech"}),
            _w("tw_log", "ctrl_log", "巡检与堆叠切换日志", 14, 544, 892, 182, {}, {"maxLines": 80, "frame": "tech"}),
            *dlg_widgets,
        ]
        interactions = [
            {"id": "ix_tw_tab", "sourceId": "tw_tabs", "signal": "onTabChange", "slot": "switch_tab", "targetId": "tw_stack", "params": {"tabKey": "{{event.value}}"}},
            {"id": "ix_tw_tablog", "sourceId": "tw_tabs", "signal": "onTabChange", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "info", "value": "[视图切换] 已切至层 {{event.label}}"}},
            {"id": "ix_tw_tmr", "sourceId": "tw_timer", "signal": "onTick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[自动巡检] {{event.value}} 全网拓扑与指标心跳正常"}},
            {"id": "ix_tw_sp1", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_var", "params": {"varName": "tw_sp", "value": "{{event.value}}"}},
            {"id": "ix_tw_sp2", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_lcd", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp3", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_prog", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp4", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "danger"}},
            {"id": "ix_tw_sp5", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "ok"}},
            {"id": "ix_tw_ta", "sourceId": "tw_ta", "signal": "onBlur", "slot": "set_var", "params": {"varName": "tw_plan", "value": "{{event.value}}"}},
            {"id": "ix_tw_tbl", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "tw_node", "value": "{{event.row.name}}"}},
            {"id": "ix_tw_tbl2", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "info", "value": "[台账点选] {{event.row.name}} · {{event.colKey}}={{event.value}}"}},
            {"id": "ix_tw_dlg", "sourceId": "tw_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_ok", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[审批通过] 定值={{vars.tw_sp}}% 节点={{vars.tw_node}}"}},
            {"id": "ix_tw_okc", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_cls", "sourceId": "tw_dlg_cls", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
        ]
    elif v == 1:
        # 骨架 1：左侧滚动遥测流(ctrl_scroll_area) + 离线拓扑图(image) + 右侧多页签容器(ctrl_tab_container)
        g2_w = (
            _w("tw_geo2", "map", "全国地理分布", 10, 10, 720, 560, {"datasetCode": "region_geo", "xField": "region", "yField": "revenue"}, {"flyLines": True}, "tw_tcont", "t_geo", 4)
            if g2 == "map"
            else _w("tw_geo2", g2, "空间流向与态势", 10, 10, 720, 560, _geo_dc(ds, g2, p["v1_f"]), {"basemap": "osm_carto_dark", "pitch": 40, "extruded": True, "colorScheme": "violet_gold"}, "tw_tcont", "t_geo", 4)
        )
        widgets = [
            _w("d_glow", "decoration", "发光框", 10, 56, 496, 266, {}, {"decoKind": "border_glow", "color": ac, "accentColor": ac2}, z=1),
            _w("w_hdr", "title", p["names"][1], 14, 8, 860, 40, {"text": p["names"][1]}, {"fontSize": 17, "frame": "tech"}),
            _w("tw_timer", "ctrl_timer", "定时巡检", 884, 8, 196, 40, {}, {"intervalSec": 5, "autoStart": False, "label": "自动巡检"}),
            _w("tw_btn_dlg", "ctrl_button", "审批弹窗", 1090, 8, 176, 40, {}, {"text": "❏ 应急审批弹窗", "variant": "primary"}),
            _w("tw_img", "image", "行业工艺拓扑图", 16, 62, 484, 254, {"url": svg_url}, {"fit": "contain"}),
            _w("tw_scroll", "ctrl_scroll_area", "滚动遥测与参数区", 14, 330, 490, 396, {}, {}, z=2),
            _w("tw_spin", "ctrl_spinbox", "目标定值", 8, 8, 466, 40, {}, {"label": "定值", "min": 10, "max": 120, "step": 5, "defaultValue": 78, "unit": "%"}, "tw_scroll", "default", 4),
            _w("tw_lcd", "ctrl_lcd", p["v1_lbl"], 8, 56, 466, 78, {}, {"valueMode": "signal", "defaultValue": 78.0, "decimals": 1, "unit": "%", "color": ac, "frame": "tech"}, "tw_scroll", "default", 4),
            _w("tw_prog", "ctrl_progress_bar", p["v2_lbl"], 8, 142, 466, 64, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 78}, "tw_scroll", "default", 4),
            _w("tw_led", "ctrl_led", "运行联锁灯", 8, 214, 466, 52, {}, {"label": "主系统联锁", "status": "ok", "blink": False}, "tw_scroll", "default", 4),
            _w("tw_ta", "ctrl_textarea", "预案备忘", 8, 274, 466, 98, {}, {"placeholder": "输入预案...", "defaultValue": f"优先执行：{p['actions'][0]}"}, "tw_scroll", "default", 4),
            _w("tw_tcont", "ctrl_tab_container", "孪生多视图舱", 516, 56, 750, 670, {}, {"frame": "tech", "activeTab": "t_tbl", "tabs": [{"key": "t_tbl", "label": "📋 台账联动与日志"}, {"key": "t_geo", "label": "🌐 空间态势"}, {"key": "t_curve", "label": "📈 实时曲线"}, {"key": "t_web", "label": "🔗 服务健康"}]}, z=2),
            _w("tw_tbl", "table", "节点遥测台账", 10, 10, 724, 370, {"datasetCode": ds, "columns": ["name", p["cat_f"], p["v1_f"], p["v2_f"]]}, {}, "tw_tcont", "t_tbl", 4),
            _w("tw_log", "ctrl_log", "巡检日志终端", 10, 390, 724, 232, {}, {"maxLines": 80}, "tw_tcont", "t_tbl", 4),
            g2_w,
            _w("tw_ts", "ts_curve", "时序趋势监测", 10, 10, 724, 608, {"datasetCode": ts_ds, "timeField": "ts_time", "granularityField": "granularity"}, ts_st, "tw_tcont", "t_curve", 4),
            _w("tw_web", "iframe", "服务健康页", 10, 10, 724, 608, {"url": "/api/health"}, {}, "tw_tcont", "t_web", 4),
            *dlg_widgets,
        ]
        interactions = [
            {"id": "ix_tw_tmr", "sourceId": "tw_timer", "signal": "onTick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[定时巡检] {{event.value}} 拓扑节点状态正常"}},
            {"id": "ix_tw_sp1", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_var", "params": {"varName": "tw_sp", "value": "{{event.value}}"}},
            {"id": "ix_tw_sp2", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_lcd", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp3", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_prog", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp4", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "danger"}},
            {"id": "ix_tw_sp5", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "ok"}},
            {"id": "ix_tw_ta", "sourceId": "tw_ta", "signal": "onBlur", "slot": "set_var", "params": {"varName": "tw_plan", "value": "{{event.value}}"}},
            {"id": "ix_tw_tbl", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "tw_node", "value": "{{event.row.name}}"}},
            {"id": "ix_tw_tbl2", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "info", "value": "[台账联动] 选中 {{event.row.name}} ({{event.colKey}}={{event.value}})"}},
            {"id": "ix_tw_dlg", "sourceId": "tw_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_ok", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[应急批准] 定值={{vars.tw_sp}}% 节点={{vars.tw_node}}"}},
            {"id": "ix_tw_okc", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_cls", "sourceId": "tw_dlg_cls", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
        ]
    else:
        # 骨架 2：中央拓扑图 + 垂直可拖拽分割容器(ctrl_splitter) + 四周工控参数环绕
        widgets = [
            _w("d_div", "decoration", "流光分割", 14, 49, 1252, 10, {}, {"decoKind": "divider_flow", "color": ac, "accentColor": ac2}, z=2),
            _w("w_hdr", "title", p["names"][1], 14, 8, 720, 40, {"text": p["names"][1]}, {"fontSize": 17, "frame": "tech"}),
            _w("tw_dr", "ctrl_date_range", "时间窗", 744, 8, 250, 40, {}, {"defaultPreset": "today"}),
            _w("tw_timer", "ctrl_timer", "自动巡检", 1004, 8, 126, 40, {}, {"intervalSec": 5, "autoStart": False, "label": "巡检"}),
            _w("tw_btn_dlg", "ctrl_button", "审批弹窗", 1140, 8, 126, 40, {}, {"text": "❏ 审批窗", "variant": "primary"}),
            _w("tw_split", "ctrl_splitter", "上下蓝图分屏", 14, 64, 920, 662, {}, {"orientation": "vertical", "splitRatio": 50}, z=2),
            _w("tw_img", "image", "行业拓扑图", 8, 8, 444, 306, {"url": svg_url}, {"fit": "contain"}, "tw_split", "pane_a", 4),
            _w("tw_geo1", g1, "空间态势视图", 460, 8, 444, 306, _geo_dc(ds, g1, p["v1_f"]), {"basemap": "osm_carto_dark", "pitch": 42, "extruded": True, "colorScheme": "cyan_blue"}, "tw_split", "pane_a", 4),
            _w("tw_tbl", "table", "对象台账联动表", 8, 8, 540, 304, {"datasetCode": ds, "columns": ["name", p["cat_f"], p["v1_f"], p["v2_f"]]}, {}, "tw_split", "pane_b", 4),
            _w("tw_log", "ctrl_log", "执行回显终端", 556, 8, 348, 304, {}, {"maxLines": 80}, "tw_split", "pane_b", 4),
            _w("d_bt", "decoration", "科技角框", 940, 60, 330, 668, {}, {"decoKind": "border_tech", "color": ac, "accentColor": ac2}, z=1),
            _w("tw_spin", "ctrl_spinbox", "告警定值", 948, 68, 314, 42, {}, {"label": "定值", "min": 10, "max": 120, "step": 5, "defaultValue": 76, "unit": "%"}, z=3),
            _w("tw_lcd", "ctrl_lcd", p["v1_lbl"], 948, 118, 314, 82, {}, {"valueMode": "signal", "defaultValue": 76.0, "decimals": 1, "unit": "%", "color": ac, "frame": "tech"}, z=3),
            _w("tw_prog", "ctrl_progress_bar", p["v2_lbl"], 948, 208, 314, 68, {}, {"label": p["v2_lbl"], "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 76}, z=3),
            _w("tw_led", "ctrl_led", "联锁状态", 948, 284, 314, 54, {}, {"label": "安全联锁", "status": "ok", "blink": False, "frame": "tech"}, z=3),
            _w("tw_ta", "ctrl_textarea", "处置预案", 948, 346, 314, 130, {}, {"placeholder": "输入预案...", "defaultValue": f"预案：{p['actions'][0]}"}, z=3),
            _w("tw_web", "iframe", "内网健康页", 948, 484, 314, 236, {"url": "/api/health"}, {}, z=3),
            *dlg_widgets,
        ]
        interactions = [
            {"id": "ix_tw_tmr", "sourceId": "tw_timer", "signal": "onTick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[自动巡检] {{event.value}} 拓扑与服务在线"}},
            {"id": "ix_tw_sp1", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_var", "params": {"varName": "tw_sp", "value": "{{event.value}}"}},
            {"id": "ix_tw_sp2", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_lcd", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp3", "sourceId": "tw_spin", "signal": "onChange", "slot": "set_widget_value", "targetId": "tw_prog", "params": {"value": "{{event.value}}"}},
            {"id": "ix_tw_sp4", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "danger"}},
            {"id": "ix_tw_sp5", "sourceId": "tw_spin", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "90"}, "slot": "set_widget_value", "targetId": "tw_led", "params": {"value": "ok"}},
            {"id": "ix_tw_ta", "sourceId": "tw_ta", "signal": "onBlur", "slot": "set_var", "params": {"varName": "tw_plan", "value": "{{event.value}}"}},
            {"id": "ix_tw_tbl", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_var", "params": {"varName": "tw_node", "value": "{{event.row.name}}"}},
            {"id": "ix_tw_tbl2", "sourceId": "tw_tbl", "signal": "onCellClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "info", "value": "[蓝图台账] {{event.row.name}} · {{event.colKey}}={{event.value}}"}},
            {"id": "ix_tw_dlg", "sourceId": "tw_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_ok", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "set_widget_value", "targetId": "tw_log", "params": {"level": "ok", "value": "[审批确认] 定值={{vars.tw_sp}}% 节点={{vars.tw_node}}"}},
            {"id": "ix_tw_okc", "sourceId": "tw_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
            {"id": "ix_tw_cls", "sourceId": "tw_dlg_cls", "signal": "onClick", "slot": "close_dialog", "targetId": "tw_dlg", "params": {}},
        ]

    return _pb_shell(p["bg"][1], "数字孪生态势舱", widgets, interactions, {"tw_sp": "78", "tw_node": p["tree"][0]["label"], "tw_plan": p["actions"][0]}, p["palette"])


# ======================== 系列 3：高阶决策分析与互动推演大屏（3种骨架） ========================

def _build_playbook_decision_cockpit(p: dict[str, Any], idx: int) -> dict[str, Any]:
    """系列 3：高阶 ECharts + 轮播指标 + 滑块/单选/复选/开关/日期推演 + 站内广播 + 批示弹窗。"""
    v = idx % 3
    ds = p["geo_ds"]
    ac, ac2 = p["accent"], p["accent2"]
    ec1, ec2, ec3 = p["ec_pair"]
    cat_f, v1_f, v2_f = p["cat_f"], p["v1_f"], p["v2_f"]
    dc1 = {"datasetCode": ds, "xField": "name", "yField": v1_f}
    dc2 = {"datasetCode": ds, "xField": cat_f, "yField": v2_f}
    dc3 = {"datasetCode": ds, "xField": "name", "yField": v2_f}

    dlg_widgets = [
        _w("dc_dlg", "ctrl_dialog", "决策批示下发", 390, 190, 500, 260, {}, {"width": 500, "height": 260}, z=30),
        _w("dc_dlg_ctx", "ctrl_label", "推演结论", 14, 14, 472, 60, {}, {"valueMode": "expr", "template": "日期={{vars.dc_date}} | 推演系数={{vars.dc_sim}}% | 方案={{vars.dc_plan}}", "accentColor": ac}, "dc_dlg", "default", 31),
        _w("dc_dlg_inp", "ctrl_input", "批示意见", 14, 84, 472, 38, {}, {"label": "批示", "placeholder": "输入决策批示...", "defaultValue": "同意按当前推演方案执行"}, "dc_dlg", "default", 31),
        _w("dc_dlg_ok", "ctrl_button", "发送广播并关闭", 14, 146, 228, 38, {}, {"text": "📣 广播并关闭", "variant": "primary"}, "dc_dlg", "default", 31),
        _w("dc_dlg_cls", "ctrl_button", "关闭", 258, 146, 228, 38, {}, {"text": "取消", "variant": "default"}, "dc_dlg", "default", 31),
    ]

    if v == 0:
        # 骨架 0：黄金三列非对称流光框 + 底部推演控制条
        widgets = [
            _w("d_tb", "decoration", "标题底座", 14, 6, 1068, 44, {}, {"decoKind": "title_bar", "color": ac, "accentColor": ac2, "text": p["names"][2], "fontSize": 17}, z=1),
            _w("d_ps", "decoration", "推演脉冲", 1092, 10, 174, 36, {}, {"decoKind": "corner_pulse", "color": ac2, "text": "AI 推演在线"}, z=2),
            _w("dc_ec1", ec1, f"{p['v1_lbl']}高阶剖析", 14, 58, 412, 270, dc1, {"frame": "tech"}),
            _w("dc_ec2", ec2, f"{p['v2_lbl']}结构分布", 14, 336, 412, 256, dc2, {"frame": "tech"}),
            _w("d_gl", "decoration", "中核发光框", 432, 54, 416, 336, {}, {"decoKind": "border_glow", "color": ac, "accentColor": ac2}, z=1),
            _w("dc_car", "carousel_card", "核心指标轮播", 438, 60, 404, 152, {"datasetCode": ds, "xField": "name", "yField": v1_f}, {"unit": p["v1_unit"], "accentColor": ac}),
            _w("dc_ec3", ec3, "多维关联态势", 438, 220, 404, 164, dc3, {"frame": "tech"}),
            _w("dc_log", "ctrl_log", "推演与广播日志", 438, 398, 404, 194, {}, {"maxLines": 60, "frame": "tech"}),
            _w("dc_gauge", "gauge", "综合达成率", 856, 58, 200, 170, {"datasetCode": ds, "valueField": v2_f}, {"max": 100, "unit": "%", "frame": "tech"}),
            _w("dc_liq", "liquid", "健康饱和度", 1066, 58, 200, 170, {"datasetCode": ds, "valueField": v2_f}, {"max": 100, "unit": "%", "frame": "tech"}),
            _w("dc_prog", "ctrl_progress_bar", "推演负荷预览", 856, 236, 410, 68, {}, {"label": "模拟目标负荷", "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 74, "frame": "tech"}),
            _w("dc_lcd", "ctrl_lcd", "推演输出读数", 856, 312, 410, 84, {}, {"valueMode": "signal", "defaultValue": 74.0, "decimals": 1, "unit": "%", "color": ac, "frame": "tech"}),
            _w("dc_led", "ctrl_led", "风险评估灯", 856, 404, 410, 56, {}, {"label": "方案风险等级", "status": "ok", "blink": False, "frame": "tech"}),
            _w("dc_marq", "marquee", "动态播报条", 856, 468, 410, 124, {}, {"text": f"实时监测正常 · 正在推演 {p['names'][2]} 最优运行策略", "frame": "tech"}),
            _w("d_div", "decoration", "流光分割", 14, 598, 1252, 10, {}, {"decoKind": "divider_flow", "color": ac, "accentColor": ac2}, z=2),
            _w("dc_bar", "ctrl_layout_box", "底部推演控制栏", 14, 612, 1252, 114, {}, {"direction": "row", "gap": 8}, z=2),
            _w("dc_date", "ctrl_date", "基准日期", 0, 0, 160, 44, {}, {"label": "日期", "defaultValue": "2026-12-02"}, "dc_bar", "default", 4),
            _w("dc_radio", "ctrl_radio", "推演方案", 0, 0, 260, 44, {}, {"options": [{"label": "稳健", "value": "稳健"}, {"label": "均衡", "value": "均衡"}, {"label": "激进", "value": "激进"}], "defaultValue": "均衡"}, "dc_bar", "default", 4),
            _w("dc_sld", "ctrl_slider", "推演系数", 0, 0, 250, 44, {}, {"label": "系数", "min": 20, "max": 100, "step": 2, "defaultValue": 74, "unit": "%"}, "dc_bar", "default", 4),
            _w("dc_chk", "ctrl_checkbox", "联动告警", 0, 0, 120, 44, {}, {"label": "超限告警", "defaultValue": True}, "dc_bar", "default", 4),
            _w("dc_sw", "ctrl_switch", "自动广播", 0, 0, 120, 44, {}, {"label": "广播", "defaultValue": True}, "dc_bar", "default", 4),
            _w("dc_btn_dlg", "ctrl_button", "决策批示", 0, 0, 150, 44, {}, {"text": "❏ 批示与广播", "variant": "primary"}, "dc_bar", "default", 4),
            *dlg_widgets,
        ]
    elif v == 1:
        # 骨架 1：上双核高阶 ECharts + 下左推演控制分组 + 下右仪表与日志
        widgets = [
            _w("w_hdr", "title", p["names"][2], 14, 8, 920, 40, {"text": p["names"][2]}, {"fontSize": 17, "frame": "tech"}),
            _w("dc_date", "ctrl_date", "基准日期", 944, 8, 166, 40, {}, {"label": "日期", "defaultValue": "2026-12-02"}),
            _w("dc_btn_dlg", "ctrl_button", "批示弹窗", 1120, 8, 146, 40, {}, {"text": "❏ 决策批示", "variant": "primary"}),
            _w("dc_ec1", ec1, f"{p['v1_lbl']}多维视图", 14, 56, 412, 316, dc1, {"frame": "tech"}),
            _w("dc_ec2", ec2, f"{p['v2_lbl']}对比剖析", 436, 56, 412, 316, dc2, {"frame": "tech"}),
            _w("dc_ec3", ec3, "高阶关联分析", 858, 56, 408, 316, dc3, {"frame": "tech"}),
            _w("d_bt", "decoration", "角框", 10, 380, 420, 348, {}, {"decoKind": "border_tech", "color": ac, "accentColor": ac2}, z=1),
            _w("dc_grp", "ctrl_group_box", "参数推演控制", 14, 384, 412, 340, {}, {"collapsible": True, "frame": "tech"}, z=2),
            _w("dc_radio", "ctrl_radio", "推演模式", 10, 10, 390, 40, {}, {"options": [{"label": "稳健", "value": "稳健"}, {"label": "均衡", "value": "均衡"}, {"label": "激进", "value": "激进"}], "defaultValue": "均衡"}, "dc_grp", "default", 4),
            _w("dc_sld", "ctrl_slider", "推演系数", 10, 58, 390, 48, {}, {"label": "系数%", "min": 20, "max": 100, "step": 2, "defaultValue": 74, "unit": "%"}, "dc_grp", "default", 4),
            _w("dc_chk", "ctrl_checkbox", "超限预警", 10, 114, 190, 36, {}, {"label": "超限自动预警", "defaultValue": True}, "dc_grp", "default", 4),
            _w("dc_sw", "ctrl_switch", "站内广播", 206, 114, 194, 36, {}, {"label": "自动推送", "defaultValue": True}, "dc_grp", "default", 4),
            _w("dc_led", "ctrl_led", "风险灯", 10, 158, 390, 54, {}, {"label": "方案风险评估", "status": "ok", "blink": False}, "dc_grp", "default", 4),
            _w("dc_prog", "ctrl_progress_bar", "负荷预览", 10, 220, 390, 68, {}, {"label": "模拟负荷率", "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 74}, "dc_grp", "default", 4),
            _w("dc_lcd", "ctrl_lcd", "推演结果", 436, 384, 260, 118, {}, {"valueMode": "signal", "defaultValue": 74.0, "decimals": 1, "unit": "%", "color": ac, "frame": "tech"}),
            _w("dc_car", "carousel_card", "指标轮播", 706, 384, 560, 118, {"datasetCode": ds, "xField": "name", "yField": v1_f}, {"unit": p["v1_unit"], "accentColor": ac2, "frame": "tech"}),
            _w("dc_log", "ctrl_log", "推演与批示日志终端", 436, 512, 830, 212, {}, {"maxLines": 80, "frame": "tech"}),
            *dlg_widgets,
        ]
    else:
        # 骨架 2：左侧轮播+仪表竖墙 + 右侧上下双层高阶图表与弹性推演条
        widgets = [
            _w("d_tb", "decoration", "标题底座", 14, 6, 1080, 44, {}, {"decoKind": "title_bar", "color": ac2, "accentColor": ac, "text": p["names"][2], "fontSize": 17}, z=1),
            _w("dc_btn_dlg", "ctrl_button", "批示广播", 1104, 8, 162, 40, {}, {"text": "❏ 批示广播窗", "variant": "primary"}),
            _w("dc_car", "carousel_card", "指标轮播卡", 14, 58, 330, 138, {"datasetCode": ds, "xField": "name", "yField": v1_f}, {"unit": p["v1_unit"], "accentColor": ac, "frame": "tech"}),
            _w("dc_lcd", "ctrl_lcd", "推演输出", 14, 206, 330, 92, {}, {"valueMode": "signal", "defaultValue": 74.0, "decimals": 1, "unit": "%", "color": ac, "frame": "tech"}),
            _w("dc_prog", "ctrl_progress_bar", "目标负荷率", 14, 308, 330, 72, {}, {"label": "模拟负荷率", "min": 0, "max": 100, "warnVal": 75, "dangerVal": 90, "unit": "%", "defaultValue": 74, "frame": "tech"}),
            _w("dc_led", "ctrl_led", "风险状态灯", 14, 390, 330, 60, {}, {"label": "风险评估状态", "status": "ok", "blink": False, "frame": "tech"}),
            _w("dc_log", "ctrl_log", "推演回显日志", 14, 460, 330, 266, {}, {"maxLines": 60, "frame": "tech"}),
            _w("dc_bar", "ctrl_layout_box", "推演参数条", 354, 58, 912, 54, {}, {"direction": "row", "gap": 8}, z=2),
            _w("dc_date", "ctrl_date", "基准日期", 0, 0, 150, 42, {}, {"label": "日期", "defaultValue": "2026-12-02"}, "dc_bar", "default", 4),
            _w("dc_radio", "ctrl_radio", "策略", 0, 0, 230, 42, {}, {"options": [{"label": "稳健", "value": "稳健"}, {"label": "均衡", "value": "均衡"}, {"label": "激进", "value": "激进"}], "defaultValue": "均衡"}, "dc_bar", "default", 4),
            _w("dc_sld", "ctrl_slider", "系数", 0, 0, 240, 42, {}, {"label": "系数", "min": 20, "max": 100, "step": 2, "defaultValue": 74, "unit": "%"}, "dc_bar", "default", 4),
            _w("dc_chk", "ctrl_checkbox", "告警", 0, 0, 110, 42, {}, {"label": "告警", "defaultValue": True}, "dc_bar", "default", 4),
            _w("dc_sw", "ctrl_switch", "广播", 0, 0, 110, 42, {}, {"label": "广播", "defaultValue": True}, "dc_bar", "default", 4),
            _w("dc_ec1", ec1, f"{p['v1_lbl']}高阶图", 354, 120, 450, 296, dc1, {"frame": "tech"}),
            _w("dc_ec2", ec2, f"{p['v2_lbl']}结构图", 814, 120, 452, 296, dc2, {"frame": "tech"}),
            _w("dc_ec3", ec3, "关联态势图", 354, 426, 600, 300, dc3, {"frame": "tech"}),
            _w("dc_rad", "radar", "综合能力雷达", 964, 426, 302, 300, {"datasetCode": ds, "xField": "name", "yField": v2_f}, {"frame": "tech"}),
            *dlg_widgets,
        ]

    interactions = [
        {"id": "ix_dc_dt", "sourceId": "dc_date", "signal": "onChange", "slot": "set_var", "params": {"varName": "dc_date", "value": "{{event.value}}"}},
        {"id": "ix_dc_rd", "sourceId": "dc_radio", "signal": "onChange", "slot": "set_var", "params": {"varName": "dc_plan", "value": "{{event.value}}"}},
        {"id": "ix_dc_rdl", "sourceId": "dc_radio", "signal": "onChange", "slot": "set_widget_value", "targetId": "dc_log", "params": {"level": "info", "value": "[策略切换] 推演方案已切至 {{event.value}}"}},
        {"id": "ix_dc_sv", "sourceId": "dc_sld", "signal": "onChange", "slot": "set_var", "params": {"varName": "dc_sim", "value": "{{event.value}}"}},
        {"id": "ix_dc_sl1", "sourceId": "dc_sld", "signal": "onInput", "slot": "set_widget_value", "targetId": "dc_lcd", "params": {"value": "{{event.value}}"}},
        {"id": "ix_dc_sl2", "sourceId": "dc_sld", "signal": "onInput", "slot": "set_widget_value", "targetId": "dc_prog", "params": {"value": "{{event.value}}"}},
        {"id": "ix_dc_sl3", "sourceId": "dc_sld", "signal": "onChange", "slot": "set_widget_value", "targetId": "dc_lcd", "params": {"value": "{{event.value}}"}},
        {"id": "ix_dc_sl4", "sourceId": "dc_sld", "signal": "onChange", "slot": "set_widget_value", "targetId": "dc_prog", "params": {"value": "{{event.value}}"}},
        {"id": "ix_dc_hi", "sourceId": "dc_sld", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "gte", "right": "88"}, "slot": "set_widget_value", "targetId": "dc_led", "params": {"value": "danger"}},
        {"id": "ix_dc_ok", "sourceId": "dc_sld", "signal": "onChange", "condition": {"left": "{{event.value}}", "op": "lt", "right": "88"}, "slot": "set_widget_value", "targetId": "dc_led", "params": {"value": "ok"}},
        {"id": "ix_dc_chk", "sourceId": "dc_chk", "signal": "onChange", "slot": "set_widget_value", "targetId": "dc_log", "params": {"level": "info", "value": "[超限告警开关] {{event.value}}"}},
        {"id": "ix_dc_sw", "sourceId": "dc_sw", "signal": "onToggle", "slot": "set_widget_value", "targetId": "dc_log", "params": {"level": "info", "value": "[自动广播开关] {{event.label}}"}},
        {"id": "ix_dc_dlg", "sourceId": "dc_btn_dlg", "signal": "onClick", "slot": "open_dialog", "targetId": "dc_dlg", "params": {}},
        {"id": "ix_dc_inp", "sourceId": "dc_dlg_inp", "signal": "onChange", "slot": "set_var", "params": {"varName": "dc_note", "value": "{{event.value}}"}},
        {"id": "ix_dc_ok1", "sourceId": "dc_dlg_ok", "signal": "onClick", "slot": "send_web_message", "targetId": "dc_log", "params": {"channel": "broadcast", "title": f"决策批示 · {p['names'][2][:8]}", "content": "方案={{vars.dc_plan}} 系数={{vars.dc_sim}}% 意见={{vars.dc_note}}"}},
        {"id": "ix_dc_ok2", "sourceId": "dc_dlg_ok", "signal": "onClick", "slot": "close_dialog", "targetId": "dc_dlg", "params": {}},
        {"id": "ix_dc_cls", "sourceId": "dc_dlg_cls", "signal": "onClick", "slot": "close_dialog", "targetId": "dc_dlg", "params": {}},
    ]
    return _pb_shell(p["bg"][2], "多维决策推演", widgets, interactions, {"dc_date": "2026-12-02", "dc_sim": "74", "dc_plan": "均衡", "dc_note": "同意按当前推演方案执行"}, p["palette"])


# ======================== 幂等注册入口 ========================

def seed_v20_diverse_playbooks(conn: Any, ts: str) -> None:
    """幂等写入全部 14 应用场景 × 3 套 = 42 套差异化高交互炫酷大屏模板。"""
    builders = (
        ("interactive", _build_playbook_interactive_cmd),
        ("digital_twin", _build_playbook_twin_studio),
        ("analytics", _build_playbook_decision_cockpit),
    )
    for idx, profile in enumerate(V20_SCENE_PROFILES):
        sc = profile["scene"]
        live_tree = _build_live_db_tree(profile["geo_ds"], profile["cat_f"], profile["tree"][0]["label"])
        eff_profile = {**profile, "tree": live_tree} if live_tree else profile
        for b_idx, (cat, fn) in enumerate(builders):
            code = eff_profile["codes"][b_idx]
            name = eff_profile["names"][b_idx]
            cfg = fn(eff_profile, idx)
            cfg_str = json.dumps(cfg, ensure_ascii=False)
            exist = conn.execute("SELECT id, config_json FROM dashboards WHERE code = ?", (code,)).fetchone()
            desc = f"{name}（v20.2 行业专属差异化布局与全链路 Signal-Slot 交互样例）"
            if not exist:
                conn.execute(
                    "INSERT INTO dashboards (name, code, category, scene_code, description, config_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (name, code, cat, sc, desc, cfg_str, ts, ts),
                )
            else:
                try:
                    old_ver = json.loads(exist["config_json"] or "{}").get("seedVersion", "")
                except Exception:
                    old_ver = ""
                if old_ver != V20_PLAYBOOK_SEED_VER:
                    conn.execute(
                        "UPDATE dashboards SET name = ?, category = ?, scene_code = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                        (name, cat, sc, desc, cfg_str, ts, exist["id"]),
                    )
