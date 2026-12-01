"""能源行业示范库种子模块（v3：6 大能源场景 × 三端 × 3 套 = 54 套差异化生产级模板 + 12 套中文语义数据集）：
覆盖场景：
  1. power_grid        - 电力系统在线监控（3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
  2. microgrid         - 新能源微电网监控（3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
  3. city_energy       - 城市能源互联网  （3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
  4. zero_carbon       - 多能互补零碳园区（3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
  5. antarctic_cluster - 南极考察站集群微网（3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
  6. antarctic_qinling - 南极某考察站微网（3 表单 + 3 科幻大屏 + 3 正式文档 + 1 门户）
全部幂等写入并支持平滑升级，绝不破坏用户手工创建的其他资产。
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from backend.db import get_energy_db_path

SEED_VER = "v7_54_ai_mobile"


def _w(
    wid: str, wtype: str, title: str,
    x: int, y: int, w: int, h: int,
    dc: dict[str, Any] | None = None,
    style: dict[str, Any] | None = None,
    tech: bool = True,
) -> dict[str, Any]:
    st = dict(style or {})
    if tech and wtype not in ("decoration", "title", "clock", "marquee", "filter"):
        st.setdefault("frame", "tech")
    return {
        "id": wid, "type": wtype, "title": title,
        "x": x, "y": y, "w": w, "h": h,
        "zIndex": 2 if wtype != "decoration" else 1,
        "visible": True, "locked": False,
        "style": st, "dataConfig": dc or {},
    }


def _make_sheet(
    sheet_name: str, tab_color: str, title: str, subtitle: str,
    columns: list[tuple[str, str, str, str]],
    summary_cells: dict[int, str],
    warn_col_idx: int | None = None, warn_threshold: float = 80.0,
) -> dict[str, Any]:
    ncols = len(columns)
    cells: dict[str, Any] = {
        "0,0": {"value": title, "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1e3a8a", "color": "#ffffff"}},
        "1,0": {"value": subtitle, "style": {"fontSize": 10, "align": "left", "bg": "#eff6ff", "color": "#1e40af"}},
    }
    col_widths: dict[str, int] = {}
    for ci, (hdr, field_expr, align, fmt) in enumerate(columns):
        col_widths[str(ci)] = 112 if ci > 0 else 148
        cells[f"2,{ci}"] = {"value": hdr, "style": {"bold": True, "align": "center", "bg": "#dbeafe", "color": "#1e3a8a", "border": True}}
        cell_st: dict[str, Any] = {"align": align, "border": True}
        if fmt:
            cell_st["format"] = fmt
        c_obj: dict[str, Any] = {"value": field_expr, "style": cell_st}
        if field_expr.startswith("#{"):
            c_obj["expand"] = "vertical"
        cells[f"3,{ci}"] = c_obj

    cells["4,0"] = {"value": "合计 / 均值", "style": {"bold": True, "align": "center", "bg": "#f1f5f9", "color": "#0f172a", "border": True}}
    for ci in range(1, ncols):
        cells[f"4,{ci}"] = {
            "value": summary_cells.get(ci, ""),
            "style": {"bold": True, "align": "right" if ci in summary_cells else "center", "bg": "#f1f5f9", "color": "#1d4ed8", "border": True},
        }
    cond_formats: list[dict[str, Any]] = []
    if warn_col_idx is not None:
        cond_formats.append({"col": warn_col_idx, "op": "gte", "value": warn_threshold, "bg": "#fee2e2", "color": "#b91c1c", "bold": True})
    return {
        "name": sheet_name, "tabColor": tab_color,
        "rows": 14, "cols": ncols, "colWidths": col_widths,
        "rowHeights": {"0": 36, "1": 24, "2": 30, "3": 28, "4": 30},
        "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": ncols - 1}, {"r1": 1, "c1": 0, "r2": 1, "c2": ncols - 1}],
        "cells": cells, "condFormats": cond_formats,
    }


def _report_cfg(title: str, ds_codes: list[str], params: list[dict[str, Any]], sheets: list[dict[str, Any]], fixed_rows: int = 0) -> dict[str, Any]:
    return {
        "seedVersion": SEED_VER,
        "datasetCodes": ds_codes,
        "params": params,
        "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 12, "showPageBreak": True, "fixedRowsPerPage": fixed_rows},
        "page": {"paper": "A4", "orientation": "landscape", "marginMm": 12, "headerText": title, "footerText": "第 &P 页 / 共 &N 页 · Report 能源生产级统计"},
        "sheets": sheets,
    }


_PALETTE_BG = {
    "power": "#071122",
    "microgrid": "#06151B",
    "city": "#0A1024",
    "carbon": "#071614",
    "polar": "#061324",
    "qinling": "#081326",
}


def _scifi_dash(pages: list[tuple[str, list[dict[str, Any]]]], palette: str = "power") -> dict[str, Any]:
    pg_objs = [{"name": nm, "widgets": ws} for nm, ws in pages]
    return {
        "seedVersion": SEED_VER,
        "canvas": {
            "width": 1280,
            "height": 720,
            "bg": _PALETTE_BG.get(palette, "#071122"),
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


def _prod_doc(
    title: str, doc_no: str, subtitle: str, header: str,
    callout_txt: str, kpi_items: list[dict[str, str]],
    ch1: dict[str, Any], ch2: dict[str, Any],
    tbl1: dict[str, Any], tbl2: dict[str, Any] | None,
    conclusion: str, actions: str, dept: str,
) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = [
        {"id": "e_h1", "type": "heading", "level": 1, "align": "center", "text": title},
        {"id": "e_sub", "type": "paragraph", "align": "center", "text": subtitle},
        {"id": "e_bc", "type": "barcode", "codeType": "barcode", "text": doc_no},
        {"id": "e_call", "type": "callout", "text": callout_txt},
        {"id": "e_h2_1", "type": "heading", "level": 2, "align": "left", "text": "一、核心运行指标摘要"},
        {"id": "e_kpi", "type": "kpi", "items": kpi_items},
        {"id": "e_h2_2", "type": "heading", "level": 2, "align": "left", "text": "二、关键曲线与对比统计图"},
        ch1, ch2,
        {"id": "e_pb", "type": "pagebreak"},
        {"id": "e_h2_3", "type": "heading", "level": 2, "align": "left", "text": "三、在线监测实时明细台账"},
        tbl1,
    ]
    if tbl2:
        blocks.append({"id": "e_h2_4", "type": "heading", "level": 2, "align": "left", "text": "四、周期统计与绩效考核表"})
        blocks.append(tbl2)
        sec_idx = "五"
    else:
        sec_idx = "四"
    blocks.extend([
        {"id": "e_h2_5", "type": "heading", "level": 2, "align": "left", "text": f"{sec_idx}、运行综合评述与下阶段优化措施"},
        {"id": "e_end", "type": "paragraph", "align": "left", "text": conclusion},
        {"id": "e_act", "type": "callout", "text": actions},
        {
            "id": "e_ai",
            "type": "ai_analysis",
            "title": f"AI 智能诊断与辅助决策（{header[:16]}）",
            "style": "executive",
            "datasetCode": str(tbl1.get("datasetCode") or ""),
            "prompt": f"请结合《{title}》上文全部核心指标与明细台账，提炼当前运行亮点、精准指出预警或异常条目，并给出 3 条面向「{dept}」的可落地优化建议。",
        },
        {"id": "e_qr", "type": "barcode", "codeType": "qrcode", "text": f"Report://doc/{doc_no}"},
        {"id": "e_sign", "type": "signature", "left": f"编制部门：{dept}", "center": "审核签字：___________", "right": "签发日期：#{_today}"},
    ])
    return {
        "seedVersion": SEED_VER,
        "mode": "blocks", "templateFile": "", "templateName": "",
        "templatePlaceholders": [], "templateBindings": {},
        "mobileConfig": {"enabled": True, "autoReflow": True, "stickyTableHeader": True},
        "page": {"paper": "A4", "orientation": "portrait", "marginMm": 18, "headerText": header, "footerText": "第 &P 页 / 共 &N 页 · Report 行业生产分析归档", "watermarkText": ""},
        "blocks": blocks,
    }


def _upsert(conn: sqlite3.Connection, table: str, name: str, code: str, cat: str, scene_code: str, desc: str, cfg: dict[str, Any], ts: str) -> None:
    row = conn.execute(f"SELECT id, config_json, scene_code FROM {table} WHERE code = ?", (code,)).fetchone()
    cfg_str = json.dumps(cfg, ensure_ascii=False)
    if not row:
        conn.execute(
            f"INSERT INTO {table} (name, code, category, scene_code, description, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (name, code, cat, scene_code, desc, cfg_str, ts, ts),
        )
    else:
        try:
            old_cfg = json.loads(row["config_json"] or "{}")
            if old_cfg.get("seedVersion") != SEED_VER or row["scene_code"] != scene_code:
                conn.execute(
                    f"UPDATE {table} SET name = ?, scene_code = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?",
                    (name, scene_code, desc, cfg_str, ts, row["id"]),
                )
        except Exception:
            pass


def _fm(mapping: dict[str, str]) -> tuple[str, str]:
    """构建数据集 fields_json 与 field_meta_json，使全站表格/文档语义胶囊自动显示专业中文表头。"""
    fields = list(mapping.keys())
    meta = {k: {"label": v} for k, v in mapping.items()}
    return json.dumps(fields, ensure_ascii=False), json.dumps(meta, ensure_ascii=False)


def seed_energy_industry_examples(conn: sqlite3.Connection, ts: str) -> None:
    """幂等预置能源示例数据源、12 套全中文语义 SQL 数据集、6 场景 × 3 端 × 3 套 = 54 套模板与 6 套场景门户。"""
    energy_db = str(get_energy_db_path())

    # 1. 注册独立数据源「能源行业示例库 (SQLite)」
    ds_name = "能源行业示例库 (SQLite)"
    ds_row = conn.execute("SELECT id, config_json FROM datasources WHERE name = ?", (ds_name,)).fetchone()
    if not ds_row:
        cur = conn.execute(
            "INSERT INTO datasources (name, type, config_json, created_at, updated_at) VALUES (?, 'sqlite', ?, ?, ?)",
            (ds_name, json.dumps({"path": energy_db}, ensure_ascii=False), ts, ts),
        )
        energy_ds_id = cur.lastrowid
    else:
        energy_ds_id = ds_row["id"]
        try:
            cfg_old = json.loads(ds_row["config_json"] or "{}")
            cur_p = str(cfg_old.get("path") or "")
            if cur_p.lower().endswith("energy_demo.db") and cur_p != energy_db:
                conn.execute("UPDATE datasources SET config_json = ?, updated_at = ? WHERE id = ?", (json.dumps({"path": energy_db}, ensure_ascii=False), ts, energy_ds_id))
        except Exception:
            pass

    # 2. 注册并平滑补齐 12 套全中文语义 SQL 数据集
    datasets_seed: list[tuple[str, str, str, list[dict[str, Any]], str, dict[str, str]]] = [
        (
            "电力系统变电站在线监测", "energy_power_rt",
            "SELECT station_name, region, voltage_kv, active_mw, reactive_mvar, load_rate_pct, power_factor, bus_voltage_kv, line_loss_pct, status, sample_time "
            "FROM power_grid_realtime WHERE 1=1 AND (#{region} = '' OR region = #{region}) ORDER BY load_rate_pct DESC",
            [{"name": "region", "label": "供电片区", "type": "select", "default": "", "options": ["", "华东电网", "华北电网", "华南电网", "西南电网"]}],
            "12座220kV/110kV变电站实时有功/无功、负载率、功率因数与线损在线监测",
            {"station_name": "变电站", "region": "片区", "voltage_kv": "电压(kV)", "active_mw": "有功(MW)", "reactive_mvar": "无功(MVar)", "load_rate_pct": "负载率(%)", "power_factor": "功率因数", "bus_voltage_kv": "母线(kV)", "line_loss_pct": "线损(%)", "status": "状态", "sample_time": "采样时间"},
        ),
        (
            "电力系统月度供电与线损统计", "energy_power_monthly",
            "SELECT month, supply_mwh, peak_load_mw, line_loss_pct, voltage_qual_pct, reliability_pct FROM power_grid_monthly ORDER BY month",
            [], "12个月电网供电量、最大负荷、综合线损率、电压合格率与供电可靠率统计",
            {"month": "月份", "supply_mwh": "供电量(MWh)", "peak_load_mw": "最大负荷(MW)", "line_loss_pct": "线损率(%)", "voltage_qual_pct": "电压合格(%)", "reliability_pct": "可靠率(%)"},
        ),
        (
            "新能源微电网片区实时监测", "energy_mg_rt",
            "SELECT zone_name, pv_kw, wind_kw, storage_kw, soc_pct, load_kw, grid_tie_kw, self_use_pct, run_mode, status "
            "FROM microgrid_realtime WHERE 1=1 AND (#{run_mode} = '' OR run_mode = #{run_mode}) ORDER BY load_kw DESC",
            [{"name": "run_mode", "label": "运行模式", "type": "select", "default": "", "options": ["", "并网经济", "削峰填谷", "离网保电"]}],
            "10个新能源微电网片区光伏/风电/储能SOC/负荷与自发自用率实时监测",
            {"zone_name": "微网片区", "pv_kw": "光伏(kW)", "wind_kw": "风电(kW)", "storage_kw": "储能(kW)", "soc_pct": "SOC(%)", "load_kw": "负荷(kW)", "grid_tie_kw": "联络线(kW)", "self_use_pct": "自用率(%)", "run_mode": "模式", "status": "状态"},
        ),
        (
            "新能源微电网24小时源网荷储曲线", "energy_mg_hourly",
            "SELECT hour_slot, pv_kw, wind_kw, load_kw, storage_kw, soc_pct, arbitrage_yuan FROM microgrid_hourly ORDER BY hour_slot",
            [], "典型日24小时光伏、风电、负荷、储能充放电与峰谷套利收益曲线",
            {"hour_slot": "时段", "pv_kw": "光伏(kW)", "wind_kw": "风电(kW)", "load_kw": "负荷(kW)", "storage_kw": "储能(kW)", "soc_pct": "SOC(%)", "arbitrage_yuan": "套利(元)"},
        ),
        (
            "城市能源互联网城区多能态势", "energy_city_district",
            "SELECT district, city_zone, elec_mwh, heat_gj, cool_mwh, gas_km3, vpp_cap_mw, ev_load_mw, eff_score, carbon_t, lon, lat "
            "FROM city_energy_district WHERE 1=1 AND (#{city_zone} = '' OR city_zone = #{city_zone}) ORDER BY elec_mwh DESC",
            [{"name": "city_zone", "label": "城市片区", "type": "select", "default": "", "options": ["", "中心城区", "高新产城", "临港新区"]}],
            "8大城区电/热/冷/气多能消耗、虚拟电厂VPP可调容量、充电负荷与综合能效",
            {"district": "行政区", "city_zone": "片区", "elec_mwh": "用电(MWh)", "heat_gj": "供热(GJ)", "cool_mwh": "供冷(MWh)", "gas_km3": "用气(km3)", "vpp_cap_mw": "VPP(MW)", "ev_load_mw": "EV充电(MW)", "eff_score": "能效分", "carbon_t": "碳排(t)", "lon": "经度", "lat": "纬度"},
        ),
        (
            "城市能源互联网多能结构占比", "energy_city_mix",
            "SELECT energy_type, supply_mwh, share_pct, yoy_pct, cost_index FROM city_energy_mix ORDER BY share_pct DESC",
            [], "城市电、热、冷、天然气、绿电与储能多能供给占比与同比增速",
            {"energy_type": "能源品类", "supply_mwh": "供给(MWh)", "share_pct": "占比(%)", "yoy_pct": "同比(%)", "cost_index": "成本指数"},
        ),
        (
            "零碳园区楼宇多能互补与碳账单", "energy_zcp_buildings",
            "SELECT building_name, park_zone, pv_gen_mwh, heat_pump_mwh, ice_cool_mwh, total_use_mwh, green_ratio_pct, gross_carbon_t, offset_carbon_t, net_carbon_t, status "
            "FROM zero_carbon_buildings WHERE 1=1 AND (#{park_zone} = '' OR park_zone = #{park_zone}) ORDER BY net_carbon_t DESC",
            [{"name": "park_zone", "label": "园区功能区", "type": "select", "default": "", "options": ["", "研发总部区", "智能制造区", "算力数据区"]}],
            "10栋园区建筑屋顶光伏、地源热泵、冰蓄冷、绿电占比与净碳排核算明细",
            {"building_name": "楼宇/厂房", "park_zone": "功能区", "pv_gen_mwh": "光伏(MWh)", "heat_pump_mwh": "热泵(MWh)", "ice_cool_mwh": "冰蓄冷(MWh)", "total_use_mwh": "总用能(MWh)", "green_ratio_pct": "绿电(%)", "gross_carbon_t": "总碳(t)", "offset_carbon_t": "抵消(t)", "net_carbon_t": "净碳(t)", "status": "状态"},
        ),
        (
            "零碳园区月度绿电与净碳排趋势", "energy_zcp_monthly",
            "SELECT month, total_mwh, green_mwh, green_ratio_pct, gross_carbon_t, offset_carbon_t, net_carbon_t, achieve_pct FROM zero_carbon_monthly ORDER BY month",
            [], "12个月多能互补零碳园区绿电消费占比、总碳排、碳抵消与零碳达成率趋势",
            {"month": "月份", "total_mwh": "总耗(MWh)", "green_mwh": "绿电(MWh)", "green_ratio_pct": "绿电(%)", "gross_carbon_t": "总碳(t)", "offset_carbon_t": "抵消(t)", "net_carbon_t": "净碳(t)", "achieve_pct": "达成(%)"},
        ),
        (
            "南极考察站微电网在线遥测", "energy_antarctic_rt",
            "SELECT station_name, season_mode, ambient_temp_c, wind_speed_ms, wind_kw, pv_kw, hydrogen_kw, diesel_kw, battery_soc_pct, load_kw, clean_ratio_pct, status "
            "FROM antarctic_microgrid_rt WHERE 1=1 AND (#{season_mode} = '' OR season_mode = #{season_mode}) ORDER BY load_kw DESC",
            [{"name": "season_mode", "label": "极地季节", "type": "select", "default": "", "options": ["", "极昼期", "过渡期", "极夜期"]}],
            "极地多座考察站（1~5号站）风/光/氢储/柴发、低温与SOC实时遥测",
            {"station_name": "考察站", "season_mode": "季节", "ambient_temp_c": "气温(℃)", "wind_speed_ms": "风速(m/s)", "wind_kw": "风电(kW)", "pv_kw": "光伏(kW)", "hydrogen_kw": "氢储(kW)", "diesel_kw": "柴发(kW)", "battery_soc_pct": "SOC(%)", "load_kw": "负荷(kW)", "clean_ratio_pct": "清洁(%)", "status": "状态"},
        ),
        (
            "南极考察站极昼极夜月度能效", "energy_antarctic_monthly",
            "SELECT month, season_mode, wind_mwh, pv_mwh, diesel_mwh, clean_ratio_pct, fuel_saved_t, temp_avg_c FROM antarctic_microgrid_monthly ORDER BY month",
            [], "12个月极昼/极夜交替下风电/光伏/柴发发电量、清洁能源替代率与燃油节约统计",
            {"month": "月份", "season_mode": "季节", "wind_mwh": "风电(MWh)", "pv_mwh": "光伏(MWh)", "diesel_mwh": "柴发(MWh)", "clean_ratio_pct": "清洁(%)", "fuel_saved_t": "节油(t)", "temp_avg_c": "均温(℃)"},
        ),
        (
            "南极某考察站设备级在线监视", "energy_qinling_devices",
            "SELECT unit_name, subsystem, rated_kw, active_kw, reactive_kvar, voltage_v, temp_c, soc_or_eff_pct, run_hours, alarm_level, status "
            "FROM qinling_station_devices WHERE 1=1 AND (#{subsystem} = '' OR subsystem = #{subsystem}) ORDER BY rated_kw DESC",
            [{"name": "subsystem", "label": "子系统", "type": "select", "default": "", "options": ["", "风力发电", "光伏发电", "氢电储能", "柴发备用", "科考负荷"]}],
            "南极某考察站10套核心发电/储能/柴发/负荷单元设备级在线监控遥测",
            {"unit_name": "设备单元", "subsystem": "子系统", "rated_kw": "额定(kW)", "active_kw": "有功(kW)", "reactive_kvar": "无功(kVar)", "voltage_v": "电压(V)", "temp_c": "温度(℃)", "soc_or_eff_pct": "SOC/效率(%)", "run_hours": "运行(h)", "alarm_level": "告警", "status": "状态"},
        ),
        (
            "南极某考察站近14天单站运行统计", "energy_qinling_daily",
            "SELECT rec_date, wind_kwh, pv_kwh, hydrogen_kwh, diesel_kwh, load_kwh, waste_heat_kwh, min_soc_pct, min_temp_c, clean_pct FROM qinling_station_daily ORDER BY rec_date",
            [], "南极某考察站14天单站每日风/光/氢/柴发电、负荷、余热供暖回收与最低气温统计",
            {"rec_date": "日期", "wind_kwh": "风电(kWh)", "pv_kwh": "光伏(kWh)", "hydrogen_kwh": "氢储(kWh)", "diesel_kwh": "柴发(kWh)", "load_kwh": "负荷(kWh)", "waste_heat_kwh": "余热(kWh)", "min_soc_pct": "最低SOC(%)", "min_temp_c": "最低温(℃)", "clean_pct": "清洁(%)"},
        ),
    ]
    ds_scene_map = {
        "energy_power_rt": "power_grid",
        "energy_power_monthly": "power_grid",
        "energy_mg_rt": "microgrid",
        "energy_mg_hourly": "microgrid",
        "energy_city_district": "city_energy",
        "energy_city_mix": "city_energy",
        "energy_zcp_buildings": "zero_carbon",
        "energy_zcp_monthly": "zero_carbon",
        "energy_antarctic_rt": "antarctic_cluster",
        "energy_antarctic_monthly": "antarctic_cluster",
        "energy_qinling_devices": "antarctic_qinling",
        "energy_qinling_daily": "antarctic_qinling",
    }
    for name, code, sql_text, params, desc, fmeta_map in datasets_seed:
        f_json, fm_json = _fm(fmeta_map)
        ds_sc = ds_scene_map.get(code, "general")
        row = conn.execute("SELECT id, name, field_meta_json, scene_code FROM datasets WHERE code = ?", (code,)).fetchone()
        if not row:
            conn.execute(
                """
                INSERT INTO datasets (
                    datasource_id, name, code, scene_code, type, query_text, params_json, fields_json,
                    field_meta_json, config_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'sql', ?, ?, ?, ?, ?, ?, ?)
                """,
                (energy_ds_id, name, code, ds_sc, sql_text, json.dumps(params, ensure_ascii=False), f_json, fm_json, json.dumps({"description": desc}, ensure_ascii=False), ts, ts),
            )
        else:
            need_fm = not row["field_meta_json"] or row["field_meta_json"] == "{}"
            need_sc = (row["scene_code"] or "general") != ds_sc
            need_nm = (row["name"] or "") != name
            if need_fm or need_sc or need_nm:
                conn.execute(
                    "UPDATE datasets SET name = ?, fields_json = ?, field_meta_json = ?, scene_code = ?, config_json = ?, updated_at = ? WHERE id = ?",
                    (name, f_json, fm_json, ds_sc, json.dumps({"description": desc}, ensure_ascii=False), ts, row["id"]),
                )

    # =========================================================================
    # 3. 6 大能源主题 × 3 端 × 3 套 = 54 套差异化生产级示范模板
    # =========================================================================

    # ---------- 主题 1：电力系统在线监控 (power_grid) ----------
    p_power = [{"name": "region", "label": "供电片区", "type": "select", "default": "", "options": ["", "华东电网", "华北电网", "华南电网", "西南电网"]}]
    s_pg_rt = _make_sheet("变电站实时监控", "#1D4ED8", "电力系统变电站在线监控明细表", "数据源：energy_power_rt · 负载率>=80%红底预警", [
        ("变电站名称", "#{energy_power_rt.station_name}", "left", ""), ("片区", "#{energy_power_rt.region}", "center", ""),
        ("电压(kV)", "#{energy_power_rt.voltage_kv}", "right", "0"), ("有功(MW)", "#{energy_power_rt.active_mw}", "right", "#,##0.0"),
        ("负载率(%)", "#{energy_power_rt.load_rate_pct}", "right", "0.0"), ("功率因数", "#{energy_power_rt.power_factor}", "right", "0.00"),
        ("线损(%)", "#{energy_power_rt.line_loss_pct}", "right", "0.00"), ("判定", '=IF(E4>=80,"重载预警","正常")', "center", ""),
    ], {3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=AVERAGE(G4:G4)"}, warn_col_idx=4, warn_threshold=80.0)
    s_pg_mon = _make_sheet("月度供电考核", "#0D9488", "2026年度电网供电量与可靠性考核表", "数据源：energy_power_monthly", [
        ("月份", "#{energy_power_monthly.month}", "center", ""), ("供电(MWh)", "#{energy_power_monthly.supply_mwh}", "right", "#,##0"),
        ("最大负荷(MW)", "#{energy_power_monthly.peak_load_mw}", "right", "#,##0"), ("线损率(%)", "#{energy_power_monthly.line_loss_pct}", "right", "0.00"),
        ("电压合格(%)", "#{energy_power_monthly.voltage_qual_pct}", "right", "0.00"), ("可靠率(%)", "#{energy_power_monthly.reliability_pct}", "right", "0.000"),
    ], {1: "=SUM(B4:B4)", 2: "=MAX(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=AVERAGE(E4:E4)", 5: "=AVERAGE(F4:F4)"})

    _upsert(conn, "reports", "电力系统运行监控与线损统计分析表", "rpt_energy_power_grid", "energy_power", "power_grid", "双Sheet生产模板：变电站实时监控 + 年度供电线损考核", _report_cfg("电力系统运行监控与线损统计分析表", ["energy_power_rt", "energy_power_monthly"], p_power, [s_pg_rt, s_pg_mon]), ts)
    _upsert(conn, "reports", "变电站重载预警与迎峰调度考核表", "rpt_energy_power_load", "energy_power", "power_grid", "聚焦主变负载率预警、母线电压偏差与迎峰转供考核", _report_cfg("变电站重载预警与迎峰调度考核表", ["energy_power_rt"], p_power, [_make_sheet("重载预警考核", "#DC2626", "220kV/110kV主变重载预警与迎峰考核表", "数据源：energy_power_rt · 自动标识>=80%重载站点", [
        ("变电站", "#{energy_power_rt.station_name}", "left", ""), ("片区", "#{energy_power_rt.region}", "center", ""),
        ("母线电压(kV)", "#{energy_power_rt.bus_voltage_kv}", "right", "0.0"), ("有功(MW)", "#{energy_power_rt.active_mw}", "right", "#,##0.0"),
        ("无功(MVar)", "#{energy_power_rt.reactive_mvar}", "right", "#,##0.0"), ("负载率(%)", "#{energy_power_rt.load_rate_pct}", "right", "0.0"),
        ("调度级别", '=IF(F4>=85,"一级转供",IF(F4>=80,"二级监视","常态"))', "center", ""),
    ], {3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)"}, warn_col_idx=5, warn_threshold=80.0)]), ts)
    _upsert(conn, "reports", "电网电压合格率与无功补偿巡检台账", "rpt_energy_power_fill", "energy_power", "power_grid", "固定12行套打格式：用于调度值班打印归档与无功补偿核查", _report_cfg("电网电压合格率与无功补偿巡检台账", ["energy_power_rt"], p_power, [_make_sheet("无功巡检台账", "#2563EB", "电网功率因数与无功补偿巡检归档单", "固定12行套打格式 · 数据源：energy_power_rt", [
        ("变电站", "#{energy_power_rt.station_name}", "left", ""), ("电压等级", "#{energy_power_rt.voltage_kv}", "center", "0"),
        ("功率因数", "#{energy_power_rt.power_factor}", "right", "0.00"), ("无功(MVar)", "#{energy_power_rt.reactive_mvar}", "right", "0.0"),
        ("线损(%)", "#{energy_power_rt.line_loss_pct}", "right", "0.00"), ("达标结论", '=IF(C4>=0.98,"优良","需补偿")', "center", ""),
    ], {2: "=AVERAGE(C4:C4)", 3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)"})], fixed_rows=12), ts)

    _upsert(conn, "dashboards", "电力系统在线监控与调度分析大屏", "bi_energy_power_grid", "energy_power", "power_grid", "深海蓝金双页指挥舱：特高压保供战报、片区联动、双轴线损与变电站健康矩阵", _scifi_dash([
        ("全网实时调度主战屏", [
            _w("pg_head", "decoration", "电力指挥标题", 260, 6, 760, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#F59E0B", "textColor": "#E0F2FE", "fontSize": 20, "text": "电力系统在线监控与迎峰保供指挥中心"}, tech=False),
            _w("pg_pulse", "decoration", "在线状态", 16, 12, 224, 38, {}, {"decoKind": "corner_pulse", "color": "#34D399", "text": "特高压调度链路 · 实时在线"}, tech=False),
            _w("pg_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("pg_marquee", "marquee", "调度战报", 16, 62, 1012, 34, {}, {"text": "【迎峰保供】全网电压合格率 99.88% · 供电可靠率 99.99% · 京西核心变负载 87.2% 已启动转供预案"}),
            _w("pg_filter", "filter", "片区联动", 1040, 62, 224, 34, {"paramName": "region", "options": ["", "华东电网", "华北电网", "华南电网", "西南电网"]}, {"label": "片区", "field": "region"}),
            _w("pg_kpi1", "kpi", "全网实时总有功 (MW)", 16, 108, 303, 84, {"datasetCode": "energy_power_rt", "yField": "active_mw", "valueField": "active_mw"}, {"agg": "sum", "unit": "MW"}),
            _w("pg_kpi2", "kpi", "主变平均负载率 (%)", 331, 108, 303, 84, {"datasetCode": "energy_power_rt", "yField": "load_rate_pct", "valueField": "load_rate_pct"}, {"agg": "avg", "unit": "%"}),
            _w("pg_kpi3", "kpi", "全网综合线损率 (%)", 646, 108, 303, 84, {"datasetCode": "energy_power_rt", "yField": "line_loss_pct", "valueField": "line_loss_pct"}, {"agg": "avg", "unit": "%"}),
            _w("pg_kpi4", "kpi", "年累计供电量 (MWh)", 961, 108, 303, 84, {"datasetCode": "energy_power_monthly", "yField": "supply_mwh", "valueField": "supply_mwh"}, {"agg": "sum", "unit": "MWh"}),
            _w("pg_combo", "combo", "月度供电量与线损率双轴演进", 16, 204, 540, 246, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh", "yField2": "line_loss_pct", "yLabel": "供电量(MWh)", "yLabel2": "线损率(%)"}),
            _w("pg_gauge", "gauge", "全网电压合格率仪表", 568, 204, 246, 246, {"datasetCode": "energy_power_monthly", "yField": "voltage_qual_pct", "valueField": "voltage_qual_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("pg_status", "status", "重点变电站实时健康矩阵", 826, 204, 438, 246, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "status", "valueField": "status"}),
            _w("pg_bar", "bar", "各变电站实时有功负荷排行 (MW)", 16, 462, 540, 244, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "active_mw"}),
            _w("pg_table", "table", "变电站在线遥测与越限滚屏表", 568, 462, 696, 244, {"datasetCode": "energy_power_rt", "columns": ["station_name", "region", "active_mw", "load_rate_pct", "line_loss_pct", "status"]}),
        ]),
        ("月度线损精益诊断屏", [
            _w("pg2_head", "decoration", "线损诊断标题", 260, 6, 760, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#F59E0B", "textColor": "#E0F2FE", "fontSize": 20, "text": "电力系统月度线损精益诊断与可靠率档案"}, tech=False),
            _w("pg2_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("pg2_line", "line", "12个月网供最大负荷曲线 (MW)", 16, 72, 610, 300, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "peak_load_mw"}, {"smooth": True, "area": True}),
            _w("pg2_liquid", "liquid", "年度综合供电可靠率水位", 638, 72, 264, 300, {"datasetCode": "energy_power_monthly", "yField": "reliability_pct", "valueField": "reliability_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("pg2_car", "carousel_card", "重点变电站巡检轮播卡", 914, 72, 350, 300, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "active_mw", "yField2": "load_rate_pct"}),
            _w("pg2_prog", "progress", "各变电站负载率 TOP 排行 (%)", 16, 384, 610, 322, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct"}),
            _w("pg2_radar", "radar", "主站负载率均衡雷达评估", 638, 384, 626, 322, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct"}),
        ]),
    ], palette="power"), ts)
    _upsert(conn, "dashboards", "220kV主变重载告警与健康诊断大屏", "bi_energy_power_diag", "energy_power", "power_grid", "专注重载告警、无功散点与变电站健康轮播巡检", _scifi_dash([
        ("主变重载诊断屏", [
            _w("pgd_h", "decoration", "标题", 260, 6, 760, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#F59E0B", "textColor": "#E0F2FE", "fontSize": 20, "text": "220kV 主变重载告警与无功健康诊断中心"}, tech=False),
            _w("pgd_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("pgd_prog", "progress", "变电站负载率重载排行榜 (%)", 16, 72, 420, 310, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct"}),
            _w("pgd_scat", "scatter", "有功负荷 vs 线损率关联散点", 448, 72, 424, 310, {"datasetCode": "energy_power_rt", "xField": "active_mw", "yField": "line_loss_pct"}),
            _w("pgd_st", "status", "主变实时告警状态灯", 884, 72, 380, 310, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "status", "valueField": "status"}),
            _w("pgd_car", "carousel_card", "重点主变轮播诊断卡", 16, 394, 420, 312, {"datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct", "yField2": "power_factor"}),
            _w("pgd_tbl", "table", "重载越限处置台账", 448, 394, 816, 312, {"datasetCode": "energy_power_rt", "columns": ["station_name", "region", "bus_voltage_kv", "load_rate_pct", "power_factor", "status"]}),
        ]),
    ], palette="power"), ts)
    _upsert(conn, "dashboards", "年度电网线损精益与供电可靠性大屏", "bi_energy_power_rel", "energy_power", "power_grid", "12个月供电规模、峰荷曲线、电压合格与可靠率全景复盘", _scifi_dash([
        ("年度可靠率复盘屏", [
            _w("pgr_h", "decoration", "标题", 260, 6, 760, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#F59E0B", "textColor": "#E0F2FE", "fontSize": 20, "text": "2026 年度电网线损精益与供电可靠性全景大屏"}, tech=False),
            _w("pgr_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("pgr_l1", "line", "12个月供电量趋势 (MWh)", 16, 72, 618, 300, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh"}, {"smooth": True, "area": True}),
            _w("pgr_l2", "line", "12个月综合线损率压降曲线 (%)", 646, 72, 618, 300, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "line_loss_pct"}, {"smooth": True}),
            _w("pgr_g1", "gauge", "平均电压合格率", 16, 384, 303, 322, {"datasetCode": "energy_power_monthly", "yField": "voltage_qual_pct", "valueField": "voltage_qual_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("pgr_g2", "liquid", "供电可靠率水位", 331, 384, 303, 322, {"datasetCode": "energy_power_monthly", "yField": "reliability_pct", "valueField": "reliability_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("pgr_b", "bar", "各月网供最大峰值负荷 (MW)", 646, 384, 618, 322, {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "peak_load_mw"}),
        ]),
    ], palette="power"), ts)

    _upsert(conn, "documents", "电力系统在线运行监控与统计分析月报", "doc_energy_power_grid", "energy_power", "power_grid", "正式生产月报：编号条码、电网KPI、双图、实时与月度双表、整改措施", _prod_doc(
        "电力系统在线运行监控与统计分析月报", "PWR-2026-1201", "报告周期：2026 年度 · 数据源：能源行业示例库", "电力系统运行监控与统计分析月报",
        "本周期监测 #{energy_power_rt.count()} 座核心变电站，总有功 #{energy_power_rt.sum(active_mw)} MW，平均负载率 #{energy_power_rt.avg(load_rate_pct)}%，综合线损率 #{energy_power_rt.avg(line_loss_pct)}%。",
        [{"label": "总有功(MW)", "expr": "#{energy_power_rt.sum(active_mw)}"}, {"label": "平均负载(%)", "expr": "#{energy_power_rt.avg(load_rate_pct)}"}, {"label": "平均线损(%)", "expr": "#{energy_power_rt.avg(line_loss_pct)}"}, {"label": "可靠率(%)", "expr": "#{energy_power_monthly.avg(reliability_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "12个月供电量趋势 (MWh)", "datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各变电站有功负荷对比 (MW)", "datasetCode": "energy_power_rt", "xField": "station_name", "yField": "active_mw", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：变电站在线遥测明细", "datasetCode": "energy_power_rt", "columns": ["station_name", "region", "active_mw", "load_rate_pct", "power_factor", "line_loss_pct", "status"], "maxRows": 20},
        {"id": "t2", "type": "table", "title": "表 2：年度供电与可靠性考核", "datasetCode": "energy_power_monthly", "columns": ["month", "supply_mwh", "peak_load_mw", "line_loss_pct", "voltage_qual_pct", "reliability_pct"], "maxRows": 12},
        "综合评述：全网电压合格率保持 99.8% 以上，京西核心与浦东枢纽晚高峰触及重载预警红线。",
        "整改措施：1）迎峰前完成重载主变联络线转供演练；2）优化高损台区无功补偿策略。", "电力调度控制中心",
    ), ts)
    _upsert(conn, "documents", "迎峰度冬主变重载专项风险评估报告", "doc_energy_power_risk", "energy_power", "power_grid", "聚焦重载风险排序、无功裕度与紧急转供预案", _prod_doc(
        "迎峰度冬主变重载专项风险评估报告", "PWR-RISK-2026", "专项评估 · 数据源：energy_power_rt", "主变重载专项风险评估报告",
        "当前全网最高主变负载率 #{energy_power_rt.max(load_rate_pct)}%，平均功率因数 #{energy_power_rt.avg(power_factor)}，需重点防范极寒晚高峰过载风险。",
        [{"label": "最高负载(%)", "expr": "#{energy_power_rt.max(load_rate_pct)}"}, {"label": "平均负载(%)", "expr": "#{energy_power_rt.avg(load_rate_pct)}"}, {"label": "功率因数", "expr": "#{energy_power_rt.avg(power_factor)}"}, {"label": "监测站数", "expr": "#{energy_power_rt.count()}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "变电站负载率风险排序 (%)", "datasetCode": "energy_power_rt", "xField": "station_name", "yField": "load_rate_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各站线损率对比 (%)", "datasetCode": "energy_power_rt", "xField": "station_name", "yField": "line_loss_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "重点主变重载风险清单", "datasetCode": "energy_power_rt", "columns": ["station_name", "region", "voltage_kv", "active_mw", "load_rate_pct", "bus_voltage_kv", "status"], "maxRows": 15},
        None,
        "风险评估结论：京西核心220kV变(87.2%)与浦东枢纽(84.6%)列入一级风险清单，需加强红外测温与油色谱在线监视。",
        "应急响应要求：1）负载率超85%自动启动需求侧响应；2）备用移动变压器提前就位。", "电网安全监察部",
    ), ts)
    _upsert(conn, "documents", "年度电网线损治理与供电可靠率白皮书", "doc_energy_power_annual", "energy_power", "power_grid", "年度线损压降成效、峰值负荷演进与下年降损路线图", _prod_doc(
        "年度电网线损治理与供电可靠率白皮书", "PWR-ANN-2026", "2026 年度总评 · 数据源：energy_power_monthly", "年度电网线损治理白皮书",
        "2026 年累计供电 #{energy_power_monthly.sum(supply_mwh)} MWh，年度综合线损率由 3.42% 压降至 2.98%，平均供电可靠率 #{energy_power_monthly.avg(reliability_pct)}%。",
        [{"label": "年供电(MWh)", "expr": "#{energy_power_monthly.sum(supply_mwh)}"}, {"label": "最高峰荷(MW)", "expr": "#{energy_power_monthly.max(peak_load_mw)}"}, {"label": "均线损(%)", "expr": "#{energy_power_monthly.avg(line_loss_pct)}"}, {"label": "电压合格(%)", "expr": "#{energy_power_monthly.avg(voltage_qual_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "全年综合线损率压降走势 (%)", "datasetCode": "energy_power_monthly", "xField": "month", "yField": "line_loss_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "全年各月峰值负荷对比 (MW)", "datasetCode": "energy_power_monthly", "xField": "month", "yField": "peak_load_mw", "height": 200},
        {"id": "t1", "type": "table", "title": "2026 年度电网关键指标月度总表", "datasetCode": "energy_power_monthly", "columns": ["month", "supply_mwh", "peak_load_mw", "line_loss_pct", "voltage_qual_pct", "reliability_pct"], "maxRows": 12},
        None,
        "年度总结：通过经济运行方式调整与配网自动化投运，全年超额完成降损与供电可靠性双目标。",
        "2027 年规划：深化数字孪生配网潮流仿真，推进老旧高耗能变压器全量替换。", "电力发展规划部",
    ), ts)

    # ---------- 主题 2：新能源微电网监控 (microgrid) ----------
    p_mg = [{"name": "run_mode", "label": "运行模式", "type": "select", "default": "", "options": ["", "并网经济", "削峰填谷", "离网保电"]}]
    s_mg_rt = _make_sheet("片区源网荷储", "#059669", "新能源微电网片区源网荷储实时运行表", "数据源：energy_mg_rt", [
        ("微网片区", "#{energy_mg_rt.zone_name}", "left", ""), ("模式", "#{energy_mg_rt.run_mode}", "center", ""),
        ("光伏(kW)", "#{energy_mg_rt.pv_kw}", "right", "#,##0.0"), ("风电(kW)", "#{energy_mg_rt.wind_kw}", "right", "#,##0.0"),
        ("储能(kW)", "#{energy_mg_rt.storage_kw}", "right", "#,##0.0"), ("SOC(%)", "#{energy_mg_rt.soc_pct}", "right", "0.0"),
        ("负荷(kW)", "#{energy_mg_rt.load_kw}", "right", "#,##0.0"), ("自用率(%)", "#{energy_mg_rt.self_use_pct}", "right", "0.0"),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)", 7: "=AVERAGE(H4:H4)"})
    s_mg_hr = _make_sheet("24小时套利台账", "#0EA5E9", "微电网典型日 24 小时充放与套利核算表", "数据源：energy_mg_hourly", [
        ("时段", "#{energy_mg_hourly.hour_slot}", "center", ""), ("光伏(kW)", "#{energy_mg_hourly.pv_kw}", "right", "#,##0"),
        ("风电(kW)", "#{energy_mg_hourly.wind_kw}", "right", "#,##0"), ("负荷(kW)", "#{energy_mg_hourly.load_kw}", "right", "#,##0"),
        ("储能(kW)", "#{energy_mg_hourly.storage_kw}", "right", "#,##0"), ("SOC(%)", "#{energy_mg_hourly.soc_pct}", "right", "0.0"),
        ("套利(元)", "#{energy_mg_hourly.arbitrage_yuan}", "right", "#,##0"),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)"})

    _upsert(conn, "reports", "新能源微电网源网荷储运行统计表", "rpt_energy_microgrid", "energy_microgrid", "microgrid", "双Sheet生产模板：片区源网荷储实时监测 + 24小时峰谷套利台账", _report_cfg("新能源微电网源网荷储运行统计表", ["energy_mg_rt", "energy_mg_hourly"], p_mg, [s_mg_rt, s_mg_hr]), ts)
    _upsert(conn, "reports", "微电网24小时峰谷套利与储能收益核算表", "rpt_energy_mg_arbitrage", "energy_microgrid", "microgrid", "专注分时电价充放电策略、储能SOC与单日套利收益核算", _report_cfg("微电网24小时峰谷套利与储能收益核算表", ["energy_mg_hourly"], [], [s_mg_hr]), ts)
    _upsert(conn, "reports", "海岛与园区微网并离网保电巡检单", "rpt_energy_mg_inspect", "energy_microgrid", "microgrid", "固定10行套打巡检单：用于微网孤岛保电与储能SOC值班核查", _report_cfg("海岛与园区微网并离网保电巡检单", ["energy_mg_rt"], p_mg, [_make_sheet("保电巡检单", "#0D9488", "微电网并离网保电值班巡检套打单", "固定10行套打 · 数据源：energy_mg_rt", [
        ("微网片区", "#{energy_mg_rt.zone_name}", "left", ""), ("运行模式", "#{energy_mg_rt.run_mode}", "center", ""),
        ("SOC(%)", "#{energy_mg_rt.soc_pct}", "right", "0.0"), ("联络线(kW)", "#{energy_mg_rt.grid_tie_kw}", "right", "0.0"),
        ("自用率(%)", "#{energy_mg_rt.self_use_pct}", "right", "0.0"), ("保电评估", '=IF(C4>=60,"备电充足","需补电")', "center", ""),
    ], {2: "=AVERAGE(C4:C4)", 4: "=AVERAGE(E4:E4)"})], fixed_rows=10), ts)

    # 布局 B（左-中-右三栏沉浸态势）：左侧 KPI 纵列 + 自用率排行，中间 24h 核心曲线 + 台账，右侧 SOC 水球 + 状态矩阵
    _upsert(conn, "dashboards", "新能源微电网在线监控与能量管理大屏", "bi_energy_microgrid", "energy_microgrid", "microgrid", "翡翠青绿三栏沉浸指挥舱：源网荷储24h曲线、储能SOC水球、峰谷套利与并离网状态", _scifi_dash([
        ("源网荷储实时驾驶舱", [
            _w("mg_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#10B981", "accentColor": "#38BDF8", "textColor": "#ECFDF5", "fontSize": 20, "text": "新能源微电网源网荷储能量管理指挥舱"}, tech=False),
            _w("mg_pulse", "decoration", "状态", 16, 12, 220, 38, {}, {"decoKind": "corner_pulse", "color": "#10B981", "text": "EMS 削峰填谷 · 智能寻优"}, tech=False),
            _w("mg_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("mg_marquee", "marquee", "战报", 16, 62, 1012, 34, {}, {"text": "【源网荷储】舟山海岛离网自持 96.4% · 宁德储能 SOC 88.6% · 今日峰谷套利 3,788 元"}),
            _w("mg_filter", "filter", "模式联动", 1040, 62, 224, 34, {"paramName": "run_mode", "options": ["", "并网经济", "削峰填谷", "离网保电"]}, {"label": "模式", "field": "run_mode"}),
            # 左栏（宽 312）：2×2 紧凑指标 + 自发自用排行
            _w("mg_kpi1", "kpi", "光伏出力 (kW)", 16, 108, 150, 88, {"datasetCode": "energy_mg_rt", "yField": "pv_kw", "valueField": "pv_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("mg_kpi2", "kpi", "风电出力 (kW)", 178, 108, 150, 88, {"datasetCode": "energy_mg_rt", "yField": "wind_kw", "valueField": "wind_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("mg_kpi3", "kpi", "微网负荷 (kW)", 16, 208, 150, 88, {"datasetCode": "energy_mg_rt", "yField": "load_kw", "valueField": "load_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("mg_kpi4", "kpi", "峰谷套利 (元)", 178, 208, 150, 88, {"datasetCode": "energy_mg_hourly", "yField": "arbitrage_yuan", "valueField": "arbitrage_yuan"}, {"agg": "sum", "unit": "元"}),
            _w("mg_prog", "progress", "各片区新能源自发自用率排行 (%)", 16, 308, 312, 398, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "self_use_pct"}),
            # 中栏（宽 604）：超大 24h 光伏负荷曲线 + 监测台账
            _w("mg_line", "line", "24 小时光伏出力与实时负荷曲线 (kW)", 340, 108, 604, 316, {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "pv_kw", "yField2": "load_kw"}, {"smooth": True, "area": True}),
            _w("mg_table", "table", "微电网源网荷储实时监测台账", 340, 436, 604, 270, {"datasetCode": "energy_mg_rt", "columns": ["zone_name", "run_mode", "pv_kw", "soc_pct", "self_use_pct"]}),
            # 右栏（宽 308）：SOC 水球 + 并离网健康矩阵
            _w("mg_liquid", "liquid", "储能集群平均 SOC 水位", 956, 108, 308, 280, {"datasetCode": "energy_mg_rt", "yField": "soc_pct", "valueField": "soc_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("mg_status", "status", "各片区并离网健康矩阵", 956, 400, 308, 306, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "status", "valueField": "status"}),
        ]),
        ("峰谷套利与充放策略屏", [
            _w("mg2_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#10B981", "accentColor": "#38BDF8", "textColor": "#ECFDF5", "fontSize": 20, "text": "新能源微电网峰谷套利与储能充放策略诊断"}, tech=False),
            _w("mg2_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("mg2_combo", "combo", "24小时储能 SOC 与套利收益双轴", 16, 72, 640, 300, {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "arbitrage_yuan", "yField2": "soc_pct", "yLabel": "套利(元)", "yLabel2": "SOC(%)"}),
            _w("mg2_car", "carousel_card", "微网片区运行指标轮播", 668, 72, 596, 300, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "pv_kw", "yField2": "self_use_pct"}),
            _w("mg2_bar", "bar", "24小时分时峰谷套利收益 (元)", 16, 384, 640, 322, {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "arbitrage_yuan"}),
            _w("mg2_radar", "radar", "片区自发自用均衡雷达", 668, 384, 596, 322, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "self_use_pct"}),
        ]),
    ], palette="microgrid"), ts)
    _upsert(conn, "dashboards", "24小时光储充峰谷套利经济性大屏", "bi_energy_mg_econ", "energy_microgrid", "microgrid", "聚焦峰谷电价套利、两充两放策略与储能经济收益", _scifi_dash([
        ("峰谷套利经济屏", [
            _w("mge_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#10B981", "accentColor": "#38BDF8", "textColor": "#ECFDF5", "fontSize": 20, "text": "微电网 24 小时峰谷套利与储能经济性大屏"}, tech=False),
            _w("mge_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("mge_co", "combo", "分时套利收益与 SOC 双轴演进", 16, 72, 760, 300, {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "arbitrage_yuan", "yField2": "soc_pct", "yLabel": "套利(元)", "yLabel2": "SOC(%)"}),
            _w("mge_lq", "liquid", "平均储能 SOC 水位", 788, 72, 476, 300, {"datasetCode": "energy_mg_hourly", "yField": "soc_pct", "valueField": "soc_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("mge_ln", "line", "24小时光伏与负荷曲线", 16, 384, 618, 322, {"datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "load_kw", "yField2": "pv_kw"}, {"smooth": True, "area": True}),
            _w("mge_tb", "table", "24小时充放与套利明细", 646, 384, 618, 322, {"datasetCode": "energy_mg_hourly", "columns": ["hour_slot", "pv_kw", "load_kw", "storage_kw", "soc_pct", "arbitrage_yuan"]}),
        ]),
    ], palette="microgrid"), ts)
    _upsert(conn, "dashboards", "分布式风光消纳与离网保电监控大屏", "bi_energy_mg_island", "energy_microgrid", "microgrid", "聚焦海岛/园区微网孤岛自持能力与风光消纳评估", _scifi_dash([
        ("离网保电监控屏", [
            _w("mgi_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#10B981", "accentColor": "#38BDF8", "textColor": "#ECFDF5", "fontSize": 20, "text": "分布式风光消纳与微网孤岛保电监控中心"}, tech=False),
            _w("mgi_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("mgi_g", "gauge", "平均自发自用率", 16, 72, 320, 300, {"datasetCode": "energy_mg_rt", "yField": "self_use_pct", "valueField": "self_use_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("mgi_b", "bar", "各片区光伏实时出力 (kW)", 348, 72, 524, 300, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "pv_kw"}),
            _w("mgi_s", "status", "孤岛保电状态矩阵", 884, 72, 380, 300, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "status", "valueField": "status"}),
            _w("mgi_p", "progress", "各片区储能 SOC 备电排行", 16, 384, 618, 322, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "soc_pct"}),
            _w("mgi_r", "radar", "片区风光消纳多维雷达", 646, 384, 618, 322, {"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "self_use_pct"}),
        ]),
    ], palette="microgrid"), ts)

    _upsert(conn, "documents", "新能源微电网运行监测与经济性评估报告", "doc_energy_microgrid", "energy_microgrid", "microgrid", "正式生产月报：风光储KPI、24h曲线与对比图、片区与分时套利双表", _prod_doc(
        "新能源微电网运行监测与经济性评估报告", "MGD-2026-1201", "报告周期：2026 年度 · 数据源：能源行业示例库", "新能源微电网运行监测与经济性评估报告",
        "监测覆盖 #{energy_mg_rt.count()} 个微网片区，光伏 #{energy_mg_rt.sum(pv_kw)} kW、风电 #{energy_mg_rt.sum(wind_kw)} kW，储能平均 SOC #{energy_mg_rt.avg(soc_pct)}%，自用率 #{energy_mg_rt.avg(self_use_pct)}%。",
        [{"label": "光伏(kW)", "expr": "#{energy_mg_rt.sum(pv_kw)}"}, {"label": "风电(kW)", "expr": "#{energy_mg_rt.sum(wind_kw)}"}, {"label": "均SOC(%)", "expr": "#{energy_mg_rt.avg(soc_pct)}"}, {"label": "套利(元)", "expr": "#{energy_mg_hourly.sum(arbitrage_yuan)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "24小时光伏出力曲线 (kW)", "datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "pv_kw", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各片区自发自用率对比 (%)", "datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "self_use_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：微电网片区实时监测清单", "datasetCode": "energy_mg_rt", "columns": ["zone_name", "run_mode", "pv_kw", "wind_kw", "soc_pct", "self_use_pct", "status"], "maxRows": 20},
        {"id": "t2", "type": "table", "title": "表 2：典型日24小时套利核算", "datasetCode": "energy_mg_hourly", "columns": ["hour_slot", "pv_kw", "load_kw", "storage_kw", "soc_pct", "arbitrage_yuan"], "maxRows": 16},
        "运行评述：舟山海岛与宁德片区自用率超 94%，两充两放策略显著提升峰谷收益。",
        "优化措施：1）为低 SOC 节点增配午间充电窗口；2）引入充电桩柔性负荷压降弃光率。", "新能源微网运维部",
    ), ts)
    _upsert(conn, "documents", "储能集群两充两放峰谷套利收益报告", "doc_energy_mg_profit", "energy_microgrid", "microgrid", "专注峰谷电价差套利收益核算与储能循环寿命分析", _prod_doc(
        "储能集群两充两放峰谷套利收益报告", "MGD-PROFIT-2026", "经济性专题 · 数据源：energy_mg_hourly", "储能峰谷套利收益报告",
        "典型日两充两放策略累计实现峰谷套利 #{energy_mg_hourly.sum(arbitrage_yuan)} 元，储能最高 SOC #{energy_mg_hourly.max(soc_pct)}%，最低 SOC #{energy_mg_hourly.min(soc_pct)}%。",
        [{"label": "日套利(元)", "expr": "#{energy_mg_hourly.sum(arbitrage_yuan)}"}, {"label": "最高SOC(%)", "expr": "#{energy_mg_hourly.max(soc_pct)}"}, {"label": "最低SOC(%)", "expr": "#{energy_mg_hourly.min(soc_pct)}"}, {"label": "峰荷(kW)", "expr": "#{energy_mg_hourly.max(load_kw)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "24小时分时套利收益柱图 (元)", "datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "arbitrage_yuan", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "line", "title": "24小时储能 SOC 轨迹 (%)", "datasetCode": "energy_mg_hourly", "xField": "hour_slot", "yField": "soc_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "24小时储能充放与套利结算明细", "datasetCode": "energy_mg_hourly", "columns": ["hour_slot", "pv_kw", "load_kw", "storage_kw", "soc_pct", "arbitrage_yuan"], "maxRows": 16},
        None,
        "收益评估：18:00-20:00 晚高峰放电贡献全日 35% 以上套利收益，储能投资回收期预计缩短至 4.2 年。",
        "策略建议：结合次日光伏辐照度预测动态调整谷电预充上限，避免午间弃光。", "综合能源经营部",
    ), ts)
    _upsert(conn, "documents", "微电网孤岛离网保电应急演练评估书", "doc_energy_mg_drill", "energy_microgrid", "microgrid", "海岛/园区微网黑启动与孤岛切换保电专项评估文档", _prod_doc(
        "微电网孤岛离网保电应急演练评估书", "MGD-DRILL-2026", "安全演练报告 · 数据源：energy_mg_rt", "微电网孤岛保电演练评估书",
        "演练覆盖 #{energy_mg_rt.count()} 个片区，平均储能备电 SOC #{energy_mg_rt.avg(soc_pct)}%，并离网无缝切换耗时小于 15ms，重要负荷零闪断。",
        [{"label": "参演片区", "expr": "#{energy_mg_rt.count()}"}, {"label": "均SOC(%)", "expr": "#{energy_mg_rt.avg(soc_pct)}"}, {"label": "总负荷(kW)", "expr": "#{energy_mg_rt.sum(load_kw)}"}, {"label": "自用率(%)", "expr": "#{energy_mg_rt.avg(self_use_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各片区储能 SOC 备电裕度 (%)", "datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "soc_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各片区实时负荷对比 (kW)", "datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "load_kw", "height": 200},
        {"id": "t1", "type": "table", "title": "孤岛保电演练台账", "datasetCode": "energy_mg_rt", "columns": ["zone_name", "run_mode", "soc_pct", "load_kw", "grid_tie_kw", "status"], "maxRows": 12},
        None,
        "演练结论：舟山海岛微网与宁德片区孤岛自持能力突出，三亚港口微网低 SOC 需加强备用电源协同。",
        "后续改进：每季度开展一次黑启动实战演练，确保持续离网保电时长 >= 8 小时。", "应急保电办公室",
    ), ts)

    # ---------- 主题 3：城市能源互联网 (city_energy) ----------
    p_city = [{"name": "city_zone", "label": "城市片区", "type": "select", "default": "", "options": ["", "中心城区", "高新产城", "临港新区"]}]
    s_ce_d = _make_sheet("城区多能流监控", "#4F46E5", "城市能源互联网城区电热冷气与 VPP 统计表", "数据源：energy_city_district", [
        ("行政区", "#{energy_city_district.district}", "left", ""), ("片区", "#{energy_city_district.city_zone}", "center", ""),
        ("用电(MWh)", "#{energy_city_district.elec_mwh}", "right", "#,##0.0"), ("供热(GJ)", "#{energy_city_district.heat_gj}", "right", "#,##0.0"),
        ("VPP(MW)", "#{energy_city_district.vpp_cap_mw}", "right", "#,##0.0"), ("EV(MW)", "#{energy_city_district.ev_load_mw}", "right", "#,##0.0"),
        ("能效分", "#{energy_city_district.eff_score}", "right", "0.0"), ("碳排(t)", "#{energy_city_district.carbon_t}", "right", "#,##0.0"),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=AVERAGE(G4:G4)", 7: "=SUM(H4:H4)"})
    s_ce_m = _make_sheet("多能供给结构", "#06B6D4", "城市多能供给结构占比与成本指数表", "数据源：energy_city_mix", [
        ("能源品类", "#{energy_city_mix.energy_type}", "left", ""), ("供给(MWh)", "#{energy_city_mix.supply_mwh}", "right", "#,##0.0"),
        ("占比(%)", "#{energy_city_mix.share_pct}", "right", "0.0"), ("同比(%)", "#{energy_city_mix.yoy_pct}", "right", "0.0"),
        ("成本指数", "#{energy_city_mix.cost_index}", "right", "0.00"),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=AVERAGE(E4:E4)"})

    _upsert(conn, "reports", "城市能源互联网多能流统计分析表", "rpt_energy_city_internet", "energy_city", "city_energy", "双Sheet生产模板：城区电热冷气VPP统计 + 城市多能供给结构", _report_cfg("城市能源互联网多能流统计分析表", ["energy_city_district", "energy_city_mix"], p_city, [s_ce_d, s_ce_m]), ts)
    _upsert(conn, "reports", "城市虚拟电厂VPP响应能力与补贴结算表", "rpt_energy_city_vpp", "energy_city", "city_energy", "按城区核算VPP可调容量、单次削峰补贴估算与响应等级", _report_cfg("城市虚拟电厂VPP响应能力与补贴结算表", ["energy_city_district"], p_city, [_make_sheet("VPP补贴结算", "#6366F1", "虚拟电厂 VPP 可调容量与削峰补贴结算表", "数据源：energy_city_district · 自动测算单次响应补贴(=C4*1800)", [
        ("行政区", "#{energy_city_district.district}", "left", ""), ("片区", "#{energy_city_district.city_zone}", "center", ""),
        ("VPP可调(MW)", "#{energy_city_district.vpp_cap_mw}", "right", "#,##0.0"), ("EV柔性(MW)", "#{energy_city_district.ev_load_mw}", "right", "#,##0.0"),
        ("单次补贴(元)", "=C4*1800", "right", "#,##0"), ("响应评级", '=IF(C4>=100,"A级主力","B级协同")', "center", ""),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)"})]), ts)
    _upsert(conn, "reports", "城市绿电与EV充电负荷碳效对比表", "rpt_energy_city_ev", "energy_city", "city_energy", "对比各城区充电负荷、综合能效与单位用电碳排强度", _report_cfg("城市绿电与EV充电负荷碳效对比表", ["energy_city_district"], p_city, [_make_sheet("碳效对比", "#0EA5E9", "城区 EV 充电负荷与碳排强度对比表", "数据源：energy_city_district", [
        ("行政区", "#{energy_city_district.district}", "left", ""), ("用电(MWh)", "#{energy_city_district.elec_mwh}", "right", "#,##0.0"),
        ("EV充电(MW)", "#{energy_city_district.ev_load_mw}", "right", "#,##0.0"), ("碳排(t)", "#{energy_city_district.carbon_t}", "right", "#,##0.0"),
        ("碳强度(t/MWh)", "=D4/B4", "right", "0.000"), ("能效分", "#{energy_city_district.eff_score}", "right", "0.0"),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 5: "=AVERAGE(F4:F4)"})]), ts)

    # 布局 C（上双主图聚焦 + 中四指标横带 + 下左右明细）
    _upsert(conn, "dashboards", "城市能源互联网态势感知与综合分析大屏", "bi_energy_city_internet", "energy_city", "city_energy", "星夜靛紫双页指挥中枢：多能环图、VPP双轴、能效排行与碳效散点", _scifi_dash([
        ("城市多能全景态势屏", [
            _w("ce_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#60A5FA", "accentColor": "#A78BFA", "textColor": "#EEF2FF", "fontSize": 20, "text": "城市能源互联网多能协同与 VPP 指挥中枢"}, tech=False),
            _w("ce_pulse", "decoration", "脉搏", 16, 12, 220, 38, {}, {"decoKind": "corner_pulse", "color": "#60A5FA", "text": "VPP 虚拟电厂 · 秒级响应"}, tech=False),
            _w("ce_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("ce_marquee", "marquee", "战报", 16, 62, 1012, 34, {}, {"text": "【城市多能协同】聚合 VPP 可调容量 773.4 MW · 临港新片区能效 95.1 分居首 · 分布式绿电 +28.5%"}),
            _w("ce_filter", "filter", "片区筛选", 1040, 62, 224, 34, {"paramName": "city_zone", "options": ["", "中心城区", "高新产城", "临港新区"]}, {"label": "片区", "field": "city_zone"}),
            # 上排双主图聚焦（宽 390 + 516 + 318）
            _w("ce_pie", "pie", "城市多能供给结构占比", 16, 108, 390, 252, {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "supply_mwh"}, {"donut": True}),
            _w("ce_combo", "combo", "各城区用电与 VPP 可调容量双轴", 418, 108, 516, 252, {"datasetCode": "energy_city_district", "xField": "district", "yField": "elec_mwh", "yField2": "vpp_cap_mw", "yLabel": "用电(MWh)", "yLabel2": "VPP(MW)"}),
            _w("ce_prog", "progress", "各城区综合能效排行榜", 946, 108, 318, 252, {"datasetCode": "energy_city_district", "xField": "district", "yField": "eff_score"}),
            # 中排四指标横带
            _w("ce_kpi1", "kpi", "城市总用电 (MWh)", 16, 372, 303, 78, {"datasetCode": "energy_city_district", "yField": "elec_mwh", "valueField": "elec_mwh"}, {"agg": "sum", "unit": "MWh"}),
            _w("ce_kpi2", "kpi", "VPP 可调容量 (MW)", 331, 372, 303, 78, {"datasetCode": "energy_city_district", "yField": "vpp_cap_mw", "valueField": "vpp_cap_mw"}, {"agg": "sum", "unit": "MW"}),
            _w("ce_kpi3", "kpi", "EV 充电负荷 (MW)", 646, 372, 303, 78, {"datasetCode": "energy_city_district", "yField": "ev_load_mw", "valueField": "ev_load_mw"}, {"agg": "sum", "unit": "MW"}),
            _w("ce_kpi4", "kpi", "综合能效均分", 961, 372, 303, 78, {"datasetCode": "energy_city_district", "yField": "eff_score", "valueField": "eff_score"}, {"agg": "avg", "unit": "分"}),
            # 下排左柱图 + 右台账
            _w("ce_bar", "bar", "各城区碳排放强度对比 (tCO2)", 16, 462, 540, 244, {"datasetCode": "energy_city_district", "xField": "district", "yField": "carbon_t"}),
            _w("ce_table", "table", "城区电热冷气多能流监控表", 568, 462, 696, 244, {"datasetCode": "energy_city_district", "columns": ["district", "city_zone", "elec_mwh", "vpp_cap_mw", "ev_load_mw", "eff_score"]}),
        ]),
        ("绿色交通与碳效诊断屏", [
            _w("ce2_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#60A5FA", "accentColor": "#A78BFA", "textColor": "#EEF2FF", "fontSize": 20, "text": "城市绿色交通充电负荷与碳效结构诊断"}, tech=False),
            _w("ce2_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("ce2_scat", "scatter", "城区充电负荷 vs 碳排放散点", 16, 72, 618, 300, {"datasetCode": "energy_city_district", "xField": "ev_load_mw", "yField": "carbon_t"}),
            _w("ce2_car", "carousel_card", "重点城区 VPP 轮播卡", 646, 72, 618, 300, {"datasetCode": "energy_city_district", "xField": "district", "yField": "vpp_cap_mw", "yField2": "eff_score"}),
            _w("ce2_bar", "bar", "城市各能源供给品类同比增速 (%)", 16, 384, 1248, 322, {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "yoy_pct"}),
        ]),
    ], palette="city"), ts)
    _upsert(conn, "dashboards", "城市虚拟电厂VPP削峰响应实时大屏", "bi_energy_city_vpp", "energy_city", "city_energy", "聚焦虚拟电厂聚合容量、响应排行与多能结构支撑", _scifi_dash([
        ("VPP削峰响应屏", [
            _w("cv_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#60A5FA", "accentColor": "#A78BFA", "textColor": "#EEF2FF", "fontSize": 20, "text": "城市虚拟电厂 VPP 秒级削峰响应指挥屏"}, tech=False),
            _w("cv_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("cv_p", "progress", "各城区 VPP 可调容量排行 (MW)", 16, 72, 460, 300, {"datasetCode": "energy_city_district", "xField": "district", "yField": "vpp_cap_mw"}),
            _w("cv_r", "radar", "城区多能协同响应能力雷达", 488, 72, 384, 300, {"datasetCode": "energy_city_district", "xField": "district", "yField": "eff_score"}),
            _w("cv_car", "carousel_card", "VPP 聚合节点轮播", 884, 72, 380, 300, {"datasetCode": "energy_city_district", "xField": "district", "yField": "vpp_cap_mw", "yField2": "ev_load_mw"}),
            _w("cv_b", "bar", "城区 EV 柔性充电负荷分布 (MW)", 16, 384, 618, 322, {"datasetCode": "energy_city_district", "xField": "district", "yField": "ev_load_mw"}),
            _w("cv_t", "table", "VPP 聚合资源实时清单", 646, 384, 618, 322, {"datasetCode": "energy_city_district", "columns": ["district", "city_zone", "vpp_cap_mw", "ev_load_mw", "eff_score"]}),
        ]),
    ], palette="city"), ts)
    _upsert(conn, "dashboards", "城市绿色交通充电网与碳效治理大屏", "bi_energy_city_ev", "energy_city", "city_energy", "聚焦新能源汽车充电负荷、多能成本指数与低碳转型", _scifi_dash([
        ("绿色交通碳效屏", [
            _w("cev_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#60A5FA", "accentColor": "#A78BFA", "textColor": "#EEF2FF", "fontSize": 20, "text": "城市绿色交通充电网与碳效治理大屏"}, tech=False),
            _w("cev_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("cev_pi", "pie", "城市清洁能源供给占比", 16, 72, 400, 300, {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "share_pct"}, {"donut": True}),
            _w("cev_co", "combo", "多能供给与同比增速双轴", 428, 72, 836, 300, {"datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "supply_mwh", "yField2": "yoy_pct", "yLabel": "供能(MWh)", "yLabel2": "同比(%)"}),
            _w("cev_sc", "scatter", "城区用电量 vs 碳排放聚类", 16, 384, 618, 322, {"datasetCode": "energy_city_district", "xField": "elec_mwh", "yField": "carbon_t"}),
            _w("cev_br", "bar", "各城区综合能效评分对比", 646, 384, 618, 322, {"datasetCode": "energy_city_district", "xField": "district", "yField": "eff_score"}),
        ]),
    ], palette="city"), ts)

    _upsert(conn, "documents", "城市能源互联网多能协同统计分析报告", "doc_energy_city_internet", "energy_city", "city_energy", "正式生产月报：多能KPI、双图、城区多能与供给结构双表", _prod_doc(
        "城市能源互联网多能协同统计分析报告", "CEI-2026-1201", "报告周期：2026 年度 · 数据源：能源行业示例库", "城市能源互联网多能协同分析报告",
        "全市 #{energy_city_district.count()} 城区累计用电 #{energy_city_district.sum(elec_mwh)} MWh，VPP 可调 #{energy_city_district.sum(vpp_cap_mw)} MW，平均能效 #{energy_city_district.avg(eff_score)} 分。",
        [{"label": "用电(MWh)", "expr": "#{energy_city_district.sum(elec_mwh)}"}, {"label": "VPP(MW)", "expr": "#{energy_city_district.sum(vpp_cap_mw)}"}, {"label": "EV(MW)", "expr": "#{energy_city_district.sum(ev_load_mw)}"}, {"label": "能效分", "expr": "#{energy_city_district.avg(eff_score)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各城区用电规模对比 (MWh)", "datasetCode": "energy_city_district", "xField": "district", "yField": "elec_mwh", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "多能供给结构占比 (%)", "datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "share_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：城区电热冷气多能流明细", "datasetCode": "energy_city_district", "columns": ["district", "city_zone", "elec_mwh", "vpp_cap_mw", "ev_load_mw", "eff_score", "carbon_t"], "maxRows": 15},
        {"id": "t2", "type": "table", "title": "表 2：城市多能供给结构与成本指数", "datasetCode": "energy_city_mix", "columns": ["energy_type", "supply_mwh", "share_pct", "yoy_pct", "cost_index"], "maxRows": 10},
        "综合评述：临港新片区与浦东新区 VPP 聚合能力领先，分布式绿电与 V2G 双向互动增长迅猛。",
        "治理措施：1）升级宝山老旧供热管网；2）扩大商业楼宇晚高峰 V2G 反向放电补贴覆盖面。", "城市能源互联网研究院",
    ), ts)
    _upsert(conn, "documents", "城市虚拟电厂VPP聚合调度运行季报", "doc_energy_city_vpp", "energy_city", "city_energy", "虚拟电厂聚合规模、分城区响应排名与调度收益评估", _prod_doc(
        "城市虚拟电厂VPP聚合调度运行季报", "CEI-VPP-2026Q4", "季度报告 · 数据源：energy_city_district", "虚拟电厂VPP运行季报",
        "本季全市累计聚合 VPP 可调容量 #{energy_city_district.sum(vpp_cap_mw)} MW，单区最高可达 #{energy_city_district.max(vpp_cap_mw)} MW，有效平抑晚高峰尖峰负荷。",
        [{"label": "总VPP(MW)", "expr": "#{energy_city_district.sum(vpp_cap_mw)}"}, {"label": "单区最高(MW)", "expr": "#{energy_city_district.max(vpp_cap_mw)}"}, {"label": "EV负荷(MW)", "expr": "#{energy_city_district.sum(ev_load_mw)}"}, {"label": "覆盖城区", "expr": "#{energy_city_district.count()}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各城区 VPP 可调容量对比 (MW)", "datasetCode": "energy_city_district", "xField": "district", "yField": "vpp_cap_mw", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各城区 EV 充电柔性负荷 (MW)", "datasetCode": "energy_city_district", "xField": "district", "yField": "ev_load_mw", "height": 200},
        {"id": "t1", "type": "table", "title": "城区 VPP 与充电负荷明细", "datasetCode": "energy_city_district", "columns": ["district", "city_zone", "vpp_cap_mw", "ev_load_mw", "elec_mwh", "eff_score"], "maxRows": 12},
        None,
        "季报结论：浦东、临港、闵行三区贡献全市 50% 以上可调容量，秒级指令响应准确率达 99.2%。",
        "下季计划：打通数据中心不间断电源 UPS 参与 VPP 调峰接口。", "虚拟电厂调度运营中心",
    ), ts)
    _upsert(conn, "documents", "城市电热冷气多能耦合降碳白皮书", "doc_energy_city_carbon", "energy_city", "city_energy", "聚焦城市多能供给结构优化、单位成本指数与减碳路线", _prod_doc(
        "城市电热冷气多能耦合降碳白皮书", "CEI-CAR-2026", "年度白皮书 · 数据源：energy_city_mix / energy_city_district", "城市多能耦合降碳白皮书",
        "全市多能总供给 #{energy_city_mix.sum(supply_mwh)} MWh，本地绿电同比增速达 28.5%，储能与 V2G 同比增速 64.2%，综合用能成本持续下行。",
        [{"label": "总供给(MWh)", "expr": "#{energy_city_mix.sum(supply_mwh)}"}, {"label": "平均成本指数", "expr": "#{energy_city_mix.avg(cost_index)}"}, {"label": "总碳排(t)", "expr": "#{energy_city_district.sum(carbon_t)}"}, {"label": "能效均分", "expr": "#{energy_city_district.avg(eff_score)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "多能品类同比增速对比 (%)", "datasetCode": "energy_city_mix", "xField": "energy_type", "yField": "yoy_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各城区碳排放对比 (tCO2)", "datasetCode": "energy_city_district", "xField": "district", "yField": "carbon_t", "height": 200},
        {"id": "t1", "type": "table", "title": "城市多能供给与成本指数总表", "datasetCode": "energy_city_mix", "columns": ["energy_type", "supply_mwh", "share_pct", "yoy_pct", "cost_index"], "maxRows": 10},
        None,
        "白皮书结论：多能互补显著降低了高峰购电边际成本，绿电替代已成为城市降碳第一引擎。",
        "中长期建议：建立市级电-热-冷联合交易市场，引导工业余热跨区互济。", "双碳战略发展委员会",
    ), ts)

    # ---------- 主题 4：多能互补零碳园区 (zero_carbon) ----------
    p_zcp = [{"name": "park_zone", "label": "园区功能区", "type": "select", "default": "", "options": ["", "研发总部区", "智能制造区", "算力数据区"]}]
    s_zc_b = _make_sheet("楼宇能碳账单", "#10B981", "多能互补零碳园区楼宇碳排核算与绿电统计表", "数据源：energy_zcp_buildings · 净碳排自动公式(=G4-H4)", [
        ("楼宇/厂房", "#{energy_zcp_buildings.building_name}", "left", ""), ("功能区", "#{energy_zcp_buildings.park_zone}", "center", ""),
        ("光伏(MWh)", "#{energy_zcp_buildings.pv_gen_mwh}", "right", "#,##0.0"), ("热泵(MWh)", "#{energy_zcp_buildings.heat_pump_mwh}", "right", "#,##0.0"),
        ("总耗(MWh)", "#{energy_zcp_buildings.total_use_mwh}", "right", "#,##0.0"), ("绿电(%)", "#{energy_zcp_buildings.green_ratio_pct}", "right", "0.0"),
        ("总碳(t)", "#{energy_zcp_buildings.gross_carbon_t}", "right", "#,##0.0"), ("抵消(t)", "#{energy_zcp_buildings.offset_carbon_t}", "right", "#,##0.0"),
        ("净碳(t)", "=G4-H4", "right", "#,##0.0"), ("状态", "#{energy_zcp_buildings.status}", "center", ""),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)", 7: "=SUM(H4:H4)", 8: "=SUM(I4:I4)"})
    s_zc_m = _make_sheet("年度零碳追踪", "#F59E0B", "2026 年度零碳园区月度绿电与净碳排追踪表", "数据源：energy_zcp_monthly", [
        ("月份", "#{energy_zcp_monthly.month}", "center", ""), ("总耗(MWh)", "#{energy_zcp_monthly.total_mwh}", "right", "#,##0"),
        ("绿电(MWh)", "#{energy_zcp_monthly.green_mwh}", "right", "#,##0"), ("绿电(%)", "#{energy_zcp_monthly.green_ratio_pct}", "right", "0.0"),
        ("总碳(t)", "#{energy_zcp_monthly.gross_carbon_t}", "right", "#,##0"), ("抵消(t)", "#{energy_zcp_monthly.offset_carbon_t}", "right", "#,##0"),
        ("净碳(t)", "#{energy_zcp_monthly.net_carbon_t}", "right", "#,##0"), ("达成(%)", "#{energy_zcp_monthly.achieve_pct}", "right", "0.0"),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=AVERAGE(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=SUM(G4:G4)", 7: "=AVERAGE(H4:H4)"})

    _upsert(conn, "reports", "多能互补零碳园区碳排核算与绿电统计表", "rpt_energy_zero_carbon", "energy_zerocarbon", "zero_carbon", "双Sheet生产模板：楼宇碳排自动核算 + 年度零碳目标追踪", _report_cfg("多能互补零碳园区碳排核算与绿电统计表", ["energy_zcp_buildings", "energy_zcp_monthly"], p_zcp, [s_zc_b, s_zc_m]), ts)
    _upsert(conn, "reports", "园区屋顶光伏+热泵+冰蓄冷多能互补统计表", "rpt_energy_zcp_multi", "energy_zerocarbon", "zero_carbon", "按楼宇统计屋顶光伏、地源热泵、冰蓄冷三联供分项出力与占比", _report_cfg("园区屋顶光伏+热泵+冰蓄冷多能互补统计表", ["energy_zcp_buildings"], p_zcp, [_make_sheet("多能互补统计", "#059669", "园区光伏/地源热泵/冰蓄冷多能互补供能表", "数据源：energy_zcp_buildings", [
        ("楼宇/厂房", "#{energy_zcp_buildings.building_name}", "left", ""), ("功能区", "#{energy_zcp_buildings.park_zone}", "center", ""),
        ("屋顶光伏(MWh)", "#{energy_zcp_buildings.pv_gen_mwh}", "right", "#,##0.0"), ("地源热泵(MWh)", "#{energy_zcp_buildings.heat_pump_mwh}", "right", "#,##0.0"),
        ("冰蓄冷(MWh)", "#{energy_zcp_buildings.ice_cool_mwh}", "right", "#,##0.0"), ("多能合计(MWh)", "=C4+D4+E4", "right", "#,##0.0"),
        ("绿电占比(%)", "#{energy_zcp_buildings.green_ratio_pct}", "right", "0.0"),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=AVERAGE(G4:G4)"})]), ts)
    _upsert(conn, "reports", "零碳园区ESG碳核查与绿证抵消台账", "rpt_energy_zcp_esg", "energy_zerocarbon", "zero_carbon", "面向第三方ESG碳核查与绿电认证的年度月度汇总台账", _report_cfg("零碳园区ESG碳核查与绿证抵消台账", ["energy_zcp_monthly"], [], [s_zc_m]), ts)

    _upsert(conn, "dashboards", "多能互补零碳园区能碳监控与统计分析大屏", "bi_energy_zero_carbon", "energy_zerocarbon", "zero_carbon", "深松翠绿双页指挥舱：零碳冲刺战报、绿电水球、零碳达成仪与楼宇碳账单", _scifi_dash([
        ("零碳园区能碳双控主屏", [
            _w("zc_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#34D399", "accentColor": "#2DD4BF", "textColor": "#ECFDF5", "fontSize": 20, "text": "多能互补零碳园区能碳双控指挥中心"}, tech=False),
            _w("zc_pulse", "decoration", "脉冲", 16, 12, 220, 38, {}, {"decoKind": "corner_pulse", "color": "#34D399", "text": "零碳冲刺 · 12月达成 99.0%"}, tech=False),
            _w("zc_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("zc_marquee", "marquee", "里程碑", 16, 62, 1012, 34, {}, {"text": "【零碳足迹】总部大厦A1、会议厅A3 实现 100% 净零碳排 · 12月绿电占比 95.4% · 全年抵消 16,740 tCO2"}),
            _w("zc_filter", "filter", "功能区筛选", 1040, 62, 224, 34, {"paramName": "park_zone", "options": ["", "研发总部区", "智能制造区", "算力数据区"]}, {"label": "功能区", "field": "park_zone"}),
            _w("zc_kpi1", "kpi", "园区光伏总发电 (MWh)", 16, 108, 303, 84, {"datasetCode": "energy_zcp_buildings", "yField": "pv_gen_mwh", "valueField": "pv_gen_mwh"}, {"agg": "sum", "unit": "MWh"}),
            _w("zc_kpi2", "kpi", "年度累计碳抵消 (t)", 331, 108, 303, 84, {"datasetCode": "energy_zcp_monthly", "yField": "offset_carbon_t", "valueField": "offset_carbon_t"}, {"agg": "sum", "unit": "t"}),
            _w("zc_kpi3", "kpi", "当前净碳排放 (t)", 646, 108, 303, 84, {"datasetCode": "energy_zcp_buildings", "yField": "net_carbon_t", "valueField": "net_carbon_t"}, {"agg": "sum", "unit": "t"}),
            _w("zc_kpi4", "kpi", "零碳综合达成率 (%)", 961, 108, 303, 84, {"datasetCode": "energy_zcp_monthly", "yField": "achieve_pct", "valueField": "achieve_pct"}, {"agg": "avg", "unit": "%"}),
            _w("zc_combo", "combo", "月度绿电发电与占比双轴走势", 16, 204, 530, 246, {"datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "green_mwh", "yField2": "green_ratio_pct", "yLabel": "绿电(MWh)", "yLabel2": "绿电占比(%)"}),
            _w("zc_liquid", "liquid", "园区平均绿电消费水位", 558, 204, 226, 246, {"datasetCode": "energy_zcp_buildings", "yField": "green_ratio_pct", "valueField": "green_ratio_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("zc_gauge", "gauge", "零碳目标年度达成仪", 796, 204, 222, 246, {"datasetCode": "energy_zcp_monthly", "yField": "achieve_pct", "valueField": "achieve_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("zc_status", "status", "楼宇零碳达标矩阵", 1030, 204, 234, 246, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "status", "valueField": "status"}),
            _w("zc_prog", "progress", "各楼宇绿电消费占比排行 (%)", 16, 462, 530, 244, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "green_ratio_pct"}),
            _w("zc_table", "table", "园区楼宇碳账单明细", 558, 462, 706, 244, {"datasetCode": "energy_zcp_buildings", "columns": ["building_name", "park_zone", "pv_gen_mwh", "green_ratio_pct", "net_carbon_t", "status"]}),
        ]),
        ("月度减碳与楼宇攻坚屏", [
            _w("zc2_head", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#34D399", "accentColor": "#2DD4BF", "textColor": "#ECFDF5", "fontSize": 20, "text": "零碳园区月度减碳曲线与高碳楼宇攻坚看板"}, tech=False),
            _w("zc2_clock", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("zc2_line", "line", "12个月园区净碳排压降曲线 (tCO2)", 16, 72, 618, 300, {"datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "net_carbon_t"}, {"smooth": True, "area": True}),
            _w("zc2_car", "carousel_card", "楼宇能碳轮播卡", 646, 72, 618, 300, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "green_ratio_pct", "yField2": "net_carbon_t"}),
            _w("zc2_bar", "bar", "各楼宇屋顶光伏发电量对比 (MWh)", 16, 384, 1248, 322, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "pv_gen_mwh"}),
        ]),
    ], palette="carbon"), ts)
    _upsert(conn, "dashboards", "园区绿电消纳与屋顶光伏发电全景大屏", "bi_energy_zcp_pv", "energy_zerocarbon", "zero_carbon", "聚焦屋顶光伏、地源热泵、冰蓄冷多能互补发电与绿电消纳", _scifi_dash([
        ("绿电光伏全景屏", [
            _w("zpv_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#34D399", "accentColor": "#2DD4BF", "textColor": "#ECFDF5", "fontSize": 20, "text": "零碳园区屋顶光伏与多能互补消纳全景大屏"}, tech=False),
            _w("zpv_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("zpv_b1", "bar", "各楼宇屋顶光伏发电 (MWh)", 16, 72, 618, 300, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "pv_gen_mwh"}),
            _w("zpv_b2", "bar", "各楼宇地源热泵供能 (MWh)", 646, 72, 618, 300, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "heat_pump_mwh"}),
            _w("zpv_ln", "line", "12个月绿电发电总量增长曲线", 16, 384, 618, 322, {"datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "green_mwh"}, {"smooth": True, "area": True}),
            _w("zpv_lq", "liquid", "12月绿电消费占比", 646, 384, 286, 322, {"datasetCode": "energy_zcp_monthly", "yField": "green_ratio_pct", "valueField": "green_ratio_pct"}, {"agg": "max", "max": 100, "unit": "%"}),
            _w("zpv_rd", "radar", "各楼宇冰蓄冷供冷雷达", 944, 384, 320, 322, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "ice_cool_mwh"}),
        ]),
    ], palette="carbon"), ts)
    _upsert(conn, "dashboards", "园区碳排足迹与算力区降碳攻坚大屏", "bi_energy_zcp_carbon", "energy_zerocarbon", "zero_carbon", "聚焦总碳排、碳抵消、净碳排压降轨迹与高碳楼宇整改", _scifi_dash([
        ("降碳攻坚看板", [
            _w("zca_h", "decoration", "标题", 250, 6, 780, 50, {}, {"decoKind": "title_bar", "color": "#34D399", "accentColor": "#2DD4BF", "textColor": "#ECFDF5", "fontSize": 20, "text": "零碳园区碳排足迹与算力区降碳攻坚看板"}, tech=False),
            _w("zca_c", "clock", "时钟", 1044, 10, 220, 42, {}, {"showDate": True}),
            _w("zca_co", "combo", "月度净碳排 vs 零碳达成率双轴", 16, 72, 760, 300, {"datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "net_carbon_t", "yField2": "achieve_pct", "yLabel": "净碳排(t)", "yLabel2": "达成率(%)"}),
            _w("zca_st", "status", "楼宇零碳达标预警矩阵", 788, 72, 476, 300, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "status", "valueField": "status"}),
            _w("zca_pr", "progress", "高碳楼宇净碳排攻坚排行 (t)", 16, 384, 618, 322, {"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "net_carbon_t"}),
            _w("zca_tb", "table", "园区楼宇碳抵消核查明细", 646, 384, 618, 322, {"datasetCode": "energy_zcp_buildings", "columns": ["building_name", "park_zone", "gross_carbon_t", "offset_carbon_t", "net_carbon_t", "status"]}),
        ]),
    ], palette="carbon"), ts)

    _upsert(conn, "documents", "多能互补零碳园区能碳核算与评估报告", "doc_energy_zero_carbon", "energy_zerocarbon", "zero_carbon", "正式生产月报：零碳KPI、双图、楼宇碳账单与年度追踪双表", _prod_doc(
        "多能互补零碳园区能碳核算与评估报告", "ZCP-2026-1201", "报告周期：2026 年度 · 数据源：能源行业示例库", "零碳园区能碳核算评估报告",
        "园区监测 #{energy_zcp_buildings.count()} 栋建筑，光伏发电 #{energy_zcp_buildings.sum(pv_gen_mwh)} MWh，均绿电占比 #{energy_zcp_buildings.avg(green_ratio_pct)}%，零碳达成率 #{energy_zcp_monthly.avg(achieve_pct)}%。",
        [{"label": "光伏(MWh)", "expr": "#{energy_zcp_buildings.sum(pv_gen_mwh)}"}, {"label": "均绿电(%)", "expr": "#{energy_zcp_buildings.avg(green_ratio_pct)}"}, {"label": "净碳排(t)", "expr": "#{energy_zcp_buildings.sum(net_carbon_t)}"}, {"label": "达成率(%)", "expr": "#{energy_zcp_monthly.avg(achieve_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "12个月绿电消费占比走势 (%)", "datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "green_ratio_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各楼宇绿电消费占比对比 (%)", "datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "green_ratio_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：园区楼宇能碳账单明细", "datasetCode": "energy_zcp_buildings", "columns": ["building_name", "park_zone", "pv_gen_mwh", "total_use_mwh", "green_ratio_pct", "net_carbon_t", "status"], "maxRows": 15},
        {"id": "t2", "type": "table", "title": "表 2：年度绿电与净碳排追踪", "datasetCode": "energy_zcp_monthly", "columns": ["month", "total_mwh", "green_mwh", "green_ratio_pct", "net_carbon_t", "achieve_pct"], "maxRows": 12},
        "综合评述：总部区 A1/A3 实现月度净零碳排，算力数据区 C1/C2 因刚性算力负荷净碳偏高。",
        "减碳措施：1）为算力区匹配跨省绿电直购 PPA 与液冷余热供暖；2）扩容制造区 BIPV 屋顶光伏。", "零碳园区能碳管理中心",
    ), ts)
    _upsert(conn, "documents", "园区多能互补系统运行能效诊断书", "doc_energy_zcp_eff", "energy_zerocarbon", "zero_carbon", "屋顶光伏、地源热泵与冰蓄冷多能协同效率专项诊断", _prod_doc(
        "园区多能互补系统运行能效诊断书", "ZCP-EFF-2026", "专项诊断 · 数据源：energy_zcp_buildings", "园区多能互补能效诊断书",
        "园区屋顶光伏总发电 #{energy_zcp_buildings.sum(pv_gen_mwh)} MWh，地源热泵供能 #{energy_zcp_buildings.sum(heat_pump_mwh)} MWh，冰蓄冷供冷 #{energy_zcp_buildings.sum(ice_cool_mwh)} MWh。",
        [{"label": "光伏(MWh)", "expr": "#{energy_zcp_buildings.sum(pv_gen_mwh)}"}, {"label": "热泵(MWh)", "expr": "#{energy_zcp_buildings.sum(heat_pump_mwh)}"}, {"label": "冰蓄冷(MWh)", "expr": "#{energy_zcp_buildings.sum(ice_cool_mwh)}"}, {"label": "均绿电(%)", "expr": "#{energy_zcp_buildings.avg(green_ratio_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各楼宇地源热泵供能对比 (MWh)", "datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "heat_pump_mwh", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各楼宇冰蓄冷供冷对比 (MWh)", "datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "ice_cool_mwh", "height": 200},
        {"id": "t1", "type": "table", "title": "楼宇多能互补供能分项表", "datasetCode": "energy_zcp_buildings", "columns": ["building_name", "park_zone", "pv_gen_mwh", "heat_pump_mwh", "ice_cool_mwh", "total_use_mwh"], "maxRows": 15},
        None,
        "诊断结论：多能互补协同系数达 0.89，冰蓄冷在夏季高峰时段有效移峰 38%。",
        "优化建议：综合能源站 C3 接入 AI 负荷预测实现热泵出水温度自适应寻优。", "能源动力运维中心",
    ), ts)
    _upsert(conn, "documents", "零碳园区年度ESG碳核查与绿电认证报告", "doc_energy_zcp_esg", "energy_zerocarbon", "zero_carbon", "面向ESG披露与第三方碳核查机构的年度认证报告模板", _prod_doc(
        "零碳园区年度ESG碳核查与绿电认证报告", "ZCP-ESG-2026", "ESG 碳核查 · 数据源：energy_zcp_monthly", "年度ESG碳核查与绿电认证报告",
        "2026 年园区累计消耗能源 #{energy_zcp_monthly.sum(total_mwh)} MWh，其中绿电 #{energy_zcp_monthly.sum(green_mwh)} MWh，年度总碳抵消 #{energy_zcp_monthly.sum(offset_carbon_t)} tCO2，年末零碳达成率达 99.0%。",
        [{"label": "年绿电(MWh)", "expr": "#{energy_zcp_monthly.sum(green_mwh)}"}, {"label": "年碳抵消(t)", "expr": "#{energy_zcp_monthly.sum(offset_carbon_t)}"}, {"label": "年净碳(t)", "expr": "#{energy_zcp_monthly.sum(net_carbon_t)}"}, {"label": "均达成(%)", "expr": "#{energy_zcp_monthly.avg(achieve_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "全年净碳排逐月压降曲线 (tCO2)", "datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "net_carbon_t", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "line", "title": "全年零碳目标达成率曲线 (%)", "datasetCode": "energy_zcp_monthly", "xField": "month", "yField": "achieve_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "2026年度ESG碳排放与绿证抵消总表", "datasetCode": "energy_zcp_monthly", "columns": ["month", "total_mwh", "green_mwh", "gross_carbon_t", "offset_carbon_t", "net_carbon_t", "achieve_pct"], "maxRows": 12},
        None,
        "核查结论：园区碳排放核算边界清晰、绿证与 CCER 抵消凭证齐全，符合零碳园区评价标准。",
        "披露建议：随年报同步对外公开分月绿电占比与净碳排压降曲线，提升品牌 ESG 评级。", "ESG 可持续发展委员会",
    ), ts)

    # ---------- 主题 5：南极考察站集群微网 (antarctic_cluster) ----------
    p_an = [{"name": "season_mode", "label": "极地季节", "type": "select", "default": "", "options": ["", "极昼期", "过渡期", "极夜期"]}]
    s_an_rt = _make_sheet("南极五站遥测", "#0284C7", "南极考察站集群微电网实时遥测统计表", "数据源：energy_antarctic_rt · 南极五座考察站协同", [
        ("考察站", "#{energy_antarctic_rt.station_name}", "left", ""), ("季节", "#{energy_antarctic_rt.season_mode}", "center", ""),
        ("气温(℃)", "#{energy_antarctic_rt.ambient_temp_c}", "right", "0.0"), ("风电(kW)", "#{energy_antarctic_rt.wind_kw}", "right", "#,##0.0"),
        ("光伏(kW)", "#{energy_antarctic_rt.pv_kw}", "right", "#,##0.0"), ("氢储(kW)", "#{energy_antarctic_rt.hydrogen_kw}", "right", "#,##0.0"),
        ("柴发(kW)", "#{energy_antarctic_rt.diesel_kw}", "right", "#,##0.0"), ("SOC(%)", "#{energy_antarctic_rt.battery_soc_pct}", "right", "0.0"),
        ("清洁(%)", "#{energy_antarctic_rt.clean_ratio_pct}", "right", "0.0"), ("状态", "#{energy_antarctic_rt.status}", "center", ""),
    ], {3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=SUM(G4:G4)", 7: "=AVERAGE(H4:H4)", 8: "=AVERAGE(I4:I4)"})
    s_an_mn = _make_sheet("极昼极夜节油", "#7C3AED", "南极考察站12个月极昼极夜发电与节油考核表", "数据源：energy_antarctic_monthly", [
        ("月份", "#{energy_antarctic_monthly.month}", "center", ""), ("季节", "#{energy_antarctic_monthly.season_mode}", "center", ""),
        ("风电(MWh)", "#{energy_antarctic_monthly.wind_mwh}", "right", "#,##0.0"), ("光伏(MWh)", "#{energy_antarctic_monthly.pv_mwh}", "right", "#,##0.0"),
        ("柴发(MWh)", "#{energy_antarctic_monthly.diesel_mwh}", "right", "#,##0.0"), ("清洁(%)", "#{energy_antarctic_monthly.clean_ratio_pct}", "right", "0.0"),
        ("节油(吨)", "#{energy_antarctic_monthly.fuel_saved_t}", "right", "#,##0.0"), ("均温(℃)", "#{energy_antarctic_monthly.temp_avg_c}", "right", "0.0"),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=AVERAGE(F4:F4)", 6: "=SUM(G4:G4)", 7: "=AVERAGE(H4:H4)"})

    _upsert(conn, "reports", "南极考察站微电网运行监控与极地能效统计表", "rpt_energy_antarctic", "energy_antarctic", "antarctic_cluster", "双Sheet生产模板：南极五站实时遥测 + 极昼极夜全年节油考核", _report_cfg("南极考察站微电网运行监控与极地能效统计表", ["energy_antarctic_rt", "energy_antarctic_monthly"], p_an, [s_an_rt, s_an_mn]), ts)
    _upsert(conn, "reports", "南极极夜超低温保电与电池SOC巡检单", "rpt_energy_ant_polar", "energy_antarctic", "antarctic_cluster", "固定10行套打巡检单：重点监测极寒气温、风速、氢储与保温箱SOC", _report_cfg("南极极夜超低温保电与电池SOC巡检单", ["energy_antarctic_rt"], p_an, [_make_sheet("极夜保电巡检", "#0369A1", "南极极夜超低温保电与电池 SOC 值班巡检单", "固定10行套打 · 数据源：energy_antarctic_rt", [
        ("考察站", "#{energy_antarctic_rt.station_name}", "left", ""), ("气温(℃)", "#{energy_antarctic_rt.ambient_temp_c}", "right", "0.0"),
        ("风速(m/s)", "#{energy_antarctic_rt.wind_speed_ms}", "right", "0.0"), ("氢储(kW)", "#{energy_antarctic_rt.hydrogen_kw}", "right", "0.0"),
        ("SOC(%)", "#{energy_antarctic_rt.battery_soc_pct}", "right", "0.0"), ("越冬判定", '=IF(E4>=65,"安全裕度足","需氢柴补能")', "center", ""),
    ], {1: "=AVERAGE(B4:B4)", 3: "=SUM(D4:D4)", 4: "=AVERAGE(E4:E4)"})], fixed_rows=10), ts)
    _upsert(conn, "reports", "南极风光氢储柴发替代率与节油核算表", "rpt_energy_ant_fuel", "energy_antarctic", "antarctic_cluster", "核算12个月极地清洁能源替代率与极地特种燃油节约经济账", _report_cfg("南极风光氢储柴发替代率与节油核算表", ["energy_antarctic_monthly"], [], [s_an_mn]), ts)

    # 布局 B（左-中-右三栏极地指挥舱）：左侧四项指标纵列+清洁排行，中间极昼极夜双轴+五站遥测台账，右侧水位/SOC+健康矩阵
    _upsert(conn, "dashboards", "南极考察站微电网在线监控与统计分析大屏", "bi_energy_antarctic", "energy_antarctic", "antarctic_cluster", "极光冰青三栏指挥舱：零下58℃极夜守护、南极五站风光氢储与节油档案", _scifi_dash([
        ("南极五站极地保电主屏", [
            _w("an_head", "decoration", "标题", 240, 6, 800, 50, {}, {"decoKind": "title_bar", "color": "#22D3EE", "accentColor": "#34D399", "textColor": "#ECFEFF", "fontSize": 20, "text": "南极考察站微电网在线监控与极地保电指挥舱"}, tech=False),
            _w("an_pulse", "decoration", "脉冲", 16, 12, 214, 38, {}, {"decoKind": "corner_pulse", "color": "#22D3EE", "text": "南极五站卫星遥测 · 在线"}, tech=False),
            _w("an_clock", "clock", "时钟", 1050, 10, 214, 42, {}, {"showDate": True}),
            _w("an_marquee", "marquee", "极地战报", 16, 62, 1012, 34, {}, {"text": "【极夜守护】南极某考察站清洁占比 93.2% · 极地2号站抗寒风机满发 182kW · 极地内陆高寒站零断电 · 年节油 603.3 吨"}),
            _w("an_filter", "filter", "季节筛选", 1040, 62, 224, 34, {"paramName": "season_mode", "options": ["", "极昼期", "过渡期", "极夜期"]}, {"label": "季节", "field": "season_mode"}),
            # 左栏（宽 312）：2×2 指标 + 清洁能源占比排行
            _w("an_kpi1", "kpi", "抗寒风电 (kW)", 16, 108, 150, 88, {"datasetCode": "energy_antarctic_rt", "yField": "wind_kw", "valueField": "wind_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("an_kpi2", "kpi", "极地光伏 (kW)", 178, 108, 150, 88, {"datasetCode": "energy_antarctic_rt", "yField": "pv_kw", "valueField": "pv_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("an_kpi3", "kpi", "氢储协同 (kW)", 16, 208, 150, 88, {"datasetCode": "energy_antarctic_rt", "yField": "hydrogen_kw", "valueField": "hydrogen_kw"}, {"agg": "sum", "unit": "kW"}),
            _w("an_kpi4", "kpi", "全年节油 (吨)", 178, 208, 150, 88, {"datasetCode": "energy_antarctic_monthly", "yField": "fuel_saved_t", "valueField": "fuel_saved_t"}, {"agg": "sum", "unit": "吨"}),
            _w("an_prog", "progress", "各考察站清洁能源占比排行 (%)", 16, 308, 312, 398, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "clean_ratio_pct"}),
            # 中栏（宽 604）：双轴演进 + 实时台账
            _w("an_combo", "combo", "极昼极夜月度风电与清洁替代双轴", 340, 108, 604, 316, {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "wind_mwh", "yField2": "clean_ratio_pct", "yLabel": "风电(MWh)", "yLabel2": "清洁替代(%)"}),
            _w("an_table", "table", "南极考察站实时遥测台账", 340, 436, 604, 270, {"datasetCode": "energy_antarctic_rt", "columns": ["station_name", "season_mode", "ambient_temp_c", "wind_kw", "battery_soc_pct"]}),
            # 右栏（宽 308）：水球 + SOC 仪表 + 健康矩阵
            _w("an_liquid", "liquid", "清洁替代水位", 956, 108, 148, 232, {"datasetCode": "energy_antarctic_rt", "yField": "clean_ratio_pct", "valueField": "clean_ratio_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("an_gauge", "gauge", "保温箱均 SOC", 1116, 108, 148, 232, {"datasetCode": "energy_antarctic_rt", "yField": "battery_soc_pct", "valueField": "battery_soc_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("an_status", "status", "南极五站运行健康矩阵", 956, 352, 308, 354, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "status", "valueField": "status"}),
        ]),
        ("极昼极夜全年能效档案屏", [
            _w("an2_head", "decoration", "标题", 240, 6, 800, 50, {}, {"decoKind": "title_bar", "color": "#22D3EE", "accentColor": "#34D399", "textColor": "#ECFEFF", "fontSize": 20, "text": "南极考察站极昼极夜全年能效与节油档案"}, tech=False),
            _w("an2_clock", "clock", "时钟", 1050, 10, 214, 42, {}, {"showDate": True}),
            _w("an2_line", "line", "极昼极夜 12 个月光伏演变 (MWh)", 16, 72, 618, 300, {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "pv_mwh"}, {"smooth": True, "area": True}),
            _w("an2_car", "carousel_card", "南极五站遥测轮播卡", 646, 72, 618, 300, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "clean_ratio_pct", "yField2": "ambient_temp_c"}),
            _w("an2_bar", "bar", "全年各月节约极地特种燃油量 (吨)", 16, 384, 1248, 322, {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "fuel_saved_t"}),
        ]),
    ], palette="polar"), ts)
    _upsert(conn, "dashboards", "南极极昼极夜风光氢储全年演进大屏", "bi_energy_ant_season", "energy_antarctic", "antarctic_cluster", "呈现南极12个月极昼/过渡/极夜交替下风光柴发与节油演变", _scifi_dash([
        ("极昼极夜演进屏", [
            _w("ans_h", "decoration", "标题", 240, 6, 800, 50, {}, {"decoKind": "title_bar", "color": "#22D3EE", "accentColor": "#34D399", "textColor": "#ECFEFF", "fontSize": 20, "text": "南极极昼极夜风光氢储全年能效演进大屏"}, tech=False),
            _w("ans_c", "clock", "时钟", 1050, 10, 214, 42, {}, {"showDate": True}),
            _w("ans_l1", "line", "12个月清洁能源替代率趋势 (%)", 16, 72, 618, 300, {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "clean_ratio_pct"}, {"smooth": True, "area": True}),
            _w("ans_co", "combo", "风电发电量与节油量双轴对比", 646, 72, 618, 300, {"datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "wind_mwh", "yField2": "fuel_saved_t", "yLabel": "风电(MWh)", "yLabel2": "节油(吨)"}),
            _w("ans_sc", "scatter", "极地月均气温 vs 清洁替代率", 16, 384, 618, 322, {"datasetCode": "energy_antarctic_monthly", "xField": "temp_avg_c", "yField": "clean_ratio_pct"}),
            _w("ans_tb", "table", "极昼极夜12个月发电节油档案", 646, 384, 618, 322, {"datasetCode": "energy_antarctic_monthly", "columns": ["month", "season_mode", "wind_mwh", "pv_mwh", "clean_ratio_pct", "fuel_saved_t"]}),
        ]),
    ], palette="polar"), ts)
    _upsert(conn, "dashboards", "极地内陆高寒无人值守站远程监控大屏", "bi_energy_ant_unmanned", "energy_antarctic", "antarctic_cluster", "聚焦内陆超低温无人值守站卫星遥测、电池SOC与氢柴协同", _scifi_dash([
        ("极寒无人监控屏", [
            _w("anu_h", "decoration", "标题", 240, 6, 800, 50, {}, {"decoKind": "title_bar", "color": "#22D3EE", "accentColor": "#34D399", "textColor": "#ECFEFF", "fontSize": 20, "text": "南极内陆极寒无人值守站远程卫星监控大屏"}, tech=False),
            _w("anu_c", "clock", "时钟", 1050, 10, 214, 42, {}, {"showDate": True}),
            _w("anu_st", "status", "各考察站卫星健康灯", 16, 72, 420, 300, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "status", "valueField": "status"}),
            _w("anu_pr", "progress", "各站蓄电池保温箱 SOC 排行 (%)", 448, 72, 424, 300, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "battery_soc_pct"}),
            _w("anu_g", "gauge", "最低安全保电 SOC 均线", 884, 72, 380, 300, {"datasetCode": "energy_antarctic_rt", "yField": "battery_soc_pct", "valueField": "battery_soc_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("anu_b", "bar", "各站氢储能应急出力对比 (kW)", 16, 384, 618, 322, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "hydrogen_kw"}),
            _w("anu_rd", "radar", "五站清洁能源替代均衡雷达", 646, 384, 618, 322, {"datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "clean_ratio_pct"}),
        ]),
    ], palette="polar"), ts)

    _upsert(conn, "documents", "南极考察站微电网在线运行与极地保电分析报告", "doc_energy_antarctic", "energy_antarctic", "antarctic_cluster", "正式生产月报：极地五站KPI、双图、精简7列中文表头遥测与节油双表（A4零越界）", _prod_doc(
        "南极考察站微电网在线运行与极地保电分析报告", "ANT-2026-1201", "报告周期：2026 年度 · 数据源：能源行业示例库", "南极考察站微电网极地保电报告",
        "覆盖 #{energy_antarctic_rt.count()} 座南极考察站节点，抗寒风电 #{energy_antarctic_rt.sum(wind_kw)} kW，氢储 #{energy_antarctic_rt.sum(hydrogen_kw)} kW，均清洁占比 #{energy_antarctic_rt.avg(clean_ratio_pct)}%，年节油 #{energy_antarctic_monthly.sum(fuel_saved_t)} 吨。",
        [{"label": "风电(kW)", "expr": "#{energy_antarctic_rt.sum(wind_kw)}"}, {"label": "氢储(kW)", "expr": "#{energy_antarctic_rt.sum(hydrogen_kw)}"}, {"label": "均SOC(%)", "expr": "#{energy_antarctic_rt.avg(battery_soc_pct)}"}, {"label": "年节油(t)", "expr": "#{energy_antarctic_monthly.sum(fuel_saved_t)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "极昼极夜12个月清洁替代率走势 (%)", "datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "clean_ratio_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各南极考察站抗寒风电出力 (kW)", "datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "wind_kw", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：南极考察站实时遥测明细表", "datasetCode": "energy_antarctic_rt", "columns": ["station_name", "season_mode", "ambient_temp_c", "wind_kw", "hydrogen_kw", "battery_soc_pct", "clean_ratio_pct"], "maxRows": 15},
        {"id": "t2", "type": "table", "title": "表 2：极昼极夜全年发电与节油考核", "datasetCode": "energy_antarctic_monthly", "columns": ["month", "season_mode", "wind_mwh", "pv_mwh", "clean_ratio_pct", "fuel_saved_t"], "maxRows": 12},
        "综合评述：极昼期极地1号站/3号站清洁替代率超 90%；极夜深寒期极地4号站/5号站依托抗寒风机、氢燃料电池与柴发余热守住零断电底线。",
        "极地保电措施：1）极夜前将无人值守站电池保温箱 SOC 预充至 85% 以上；2）加密暴风雪期间风机覆冰卫星巡检。", "极地科考能源保障中心",
    ), ts)
    _upsert(conn, "documents", "南极极夜越冬能源安全与氢储保电专项报告", "doc_energy_ant_winter", "energy_antarctic", "antarctic_cluster", "聚焦 -38℃~-58℃ 极夜越冬期氢储热电联供与保温电池安全", _prod_doc(
        "南极极夜越冬能源安全与氢储保电专项报告", "ANT-WIN-2026", "越冬专项 · 数据源：energy_antarctic_rt", "南极极夜越冬保电专项报告",
        "极夜低温期光伏归零，抗寒风电与氢储能承担 65% 以上主供电任务，当前各站平均蓄电池保温箱 SOC 为 #{energy_antarctic_rt.avg(battery_soc_pct)}%。",
        [{"label": "氢储总出力(kW)", "expr": "#{energy_antarctic_rt.sum(hydrogen_kw)}"}, {"label": "柴发备用(kW)", "expr": "#{energy_antarctic_rt.sum(diesel_kw)}"}, {"label": "最低气温(℃)", "expr": "#{energy_antarctic_rt.min(ambient_temp_c)}"}, {"label": "均SOC(%)", "expr": "#{energy_antarctic_rt.avg(battery_soc_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各站氢储能应急出力 (kW)", "datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "hydrogen_kw", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各站电池保温箱 SOC (%)", "datasetCode": "energy_antarctic_rt", "xField": "station_name", "yField": "battery_soc_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "极夜保电遥测核查表", "datasetCode": "energy_antarctic_rt", "columns": ["station_name", "ambient_temp_c", "wind_speed_ms", "hydrogen_kw", "diesel_kw", "battery_soc_pct", "status"], "maxRows": 12},
        None,
        "专项结论：氢燃料电池在无光超低温环境下供电稳定且余热可用于舱体保温，显著减少极地航空煤油消耗。",
        "越冬指令：极地5号站与极地4号站启动双冗余氢堆热备模式，维持舱内温度 >= 15℃。", "极地越冬保障组",
    ), ts)
    _upsert(conn, "documents", "南极考察站清洁能源替代与节油评估年报", "doc_energy_ant_fuel", "energy_antarctic", "antarctic_cluster", "全年风电/光伏替代柴发发电量与极地燃油运输降本年报", _prod_doc(
        "南极考察站清洁能源替代与节油评估年报", "ANT-FUEL-2026", "年度评估 · 数据源：energy_antarctic_monthly", "南极清洁能源节油评估年报",
        "2026 年极地抗寒风电累计发电 #{energy_antarctic_monthly.sum(wind_mwh)} MWh、光伏 #{energy_antarctic_monthly.sum(pv_mwh)} MWh，全年累计节约极地特种燃油 #{energy_antarctic_monthly.sum(fuel_saved_t)} 吨。",
        [{"label": "年风电(MWh)", "expr": "#{energy_antarctic_monthly.sum(wind_mwh)}"}, {"label": "年光伏(MWh)", "expr": "#{energy_antarctic_monthly.sum(pv_mwh)}"}, {"label": "均清洁(%)", "expr": "#{energy_antarctic_monthly.avg(clean_ratio_pct)}"}, {"label": "年节油(吨)", "expr": "#{energy_antarctic_monthly.sum(fuel_saved_t)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "全年各月节约燃油量 (吨)", "datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "fuel_saved_t", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "line", "title": "全年各月平均气温变化 (℃)", "datasetCode": "energy_antarctic_monthly", "xField": "month", "yField": "temp_avg_c", "height": 200},
        {"id": "t1", "type": "table", "title": "2026 年度极地发电与节油统计总表", "datasetCode": "energy_antarctic_monthly", "columns": ["month", "season_mode", "wind_mwh", "pv_mwh", "diesel_mwh", "fuel_saved_t"], "maxRows": 12},
        None,
        "年报总结：清洁能源微网大幅降低了破冰船极地运油成本与碳足迹，成为绿色南极科考典范。",
        "明年目标：继续扩建高海拔制氢储氢装置，力争全年综合清洁替代率突破 85%。", "国家极地能源课题组",
    ), ts)

    # ---------- 主题 6：南极某考察站微网 (antarctic_qinling) ----------
    p_ql = [{"name": "subsystem", "label": "子系统", "type": "select", "default": "", "options": ["", "风力发电", "光伏发电", "氢电储能", "柴发备用", "科考负荷"]}]
    s_ql_dev = _make_sheet("南极某考察站10套设备监视", "#0284C7", "南极某考察站微电网设备级在线监控明细表", "数据源：energy_qinling_devices · 单站10套核心发电/储能/柴发/负荷单元精细化遥测", [
        ("设备单元", "#{energy_qinling_devices.unit_name}", "left", ""), ("子系统", "#{energy_qinling_devices.subsystem}", "center", ""),
        ("额定(kW)", "#{energy_qinling_devices.rated_kw}", "right", "0.0"), ("有功(kW)", "#{energy_qinling_devices.active_kw}", "right", "0.0"),
        ("电压(V)", "#{energy_qinling_devices.voltage_v}", "right", "0.0"), ("温度(℃)", "#{energy_qinling_devices.temp_c}", "right", "0.0"),
        ("SOC/效率(%)", "#{energy_qinling_devices.soc_or_eff_pct}", "right", "0.0"), ("运行(h)", "#{energy_qinling_devices.run_hours}", "right", "#,##0"),
        ("状态", "#{energy_qinling_devices.status}", "center", ""),
    ], {2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 6: "=AVERAGE(G4:G4)", 7: "=SUM(H4:H4)"})
    s_ql_day = _make_sheet("南极某考察站14天运行统计", "#0EA5E9", "南极某考察站近 14 天单站发电、余热回收与清洁占比统计表", "数据源：energy_qinling_daily", [
        ("日期", "#{energy_qinling_daily.rec_date}", "center", ""), ("风电(kWh)", "#{energy_qinling_daily.wind_kwh}", "right", "#,##0"),
        ("光伏(kWh)", "#{energy_qinling_daily.pv_kwh}", "right", "#,##0"), ("氢储(kWh)", "#{energy_qinling_daily.hydrogen_kwh}", "right", "#,##0"),
        ("柴发(kWh)", "#{energy_qinling_daily.diesel_kwh}", "right", "#,##0"), ("负荷(kWh)", "#{energy_qinling_daily.load_kwh}", "right", "#,##0"),
        ("余热(kWh)", "#{energy_qinling_daily.waste_heat_kwh}", "right", "#,##0"), ("清洁(%)", "#{energy_qinling_daily.clean_pct}", "right", "0.0"),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=SUM(G4:G4)", 7: "=AVERAGE(H4:H4)"})

    _upsert(conn, "reports", "南极某考察站微电网设备级在线监控与运行统计表", "rpt_energy_qinling_rt", "energy_qinling", "antarctic_qinling", "双Sheet单站生产模板：Sheet1 南极某考察站10套核心设备实时监控 + Sheet2 近14天发电余热日统计", _report_cfg("南极某考察站微电网设备级在线监控与运行统计表", ["energy_qinling_devices", "energy_qinling_daily"], p_ql, [s_ql_dev, s_ql_day]), ts)
    _upsert(conn, "reports", "南极某考察站源网荷储与柴发余热联供平衡表", "rpt_energy_qinling_dispatch", "energy_qinling", "antarctic_qinling", "单站日度风/光/氢/柴供电平衡、余热供暖回收率与清洁达标自动计算", _report_cfg("南极某考察站源网荷储与柴发余热联供平衡表", ["energy_qinling_daily"], [], [_make_sheet("单站多能平衡", "#0D9488", "南极某考察站风-光-氢-柴与余热联供日平衡表", "数据源：energy_qinling_daily · 自动核算总发电(=B4+C4+D4+E4)与达标判定", [
        ("日期", "#{energy_qinling_daily.rec_date}", "center", ""), ("风电(kWh)", "#{energy_qinling_daily.wind_kwh}", "right", "#,##0"),
        ("光伏(kWh)", "#{energy_qinling_daily.pv_kwh}", "right", "#,##0"), ("氢储(kWh)", "#{energy_qinling_daily.hydrogen_kwh}", "right", "#,##0"),
        ("柴发(kWh)", "#{energy_qinling_daily.diesel_kwh}", "right", "#,##0"), ("总发电(kWh)", "=B4+C4+D4+E4", "right", "#,##0"),
        ("余热回收(kWh)", "#{energy_qinling_daily.waste_heat_kwh}", "right", "#,##0"), ("清洁达标", '=IF(H4>=90,"优","良")', "center", ""),
    ], {1: "=SUM(B4:B4)", 2: "=SUM(C4:C4)", 3: "=SUM(D4:D4)", 4: "=SUM(E4:E4)", 5: "=SUM(F4:F4)", 6: "=SUM(G4:G4)"})]), ts)
    _upsert(conn, "reports", "南极某考察站极地微网值班巡检与缺陷登记单", "rpt_energy_qinling_inspect", "energy_qinling", "antarctic_qinling", "固定10行套打值班巡检单：南极某考察站每日机房巡检、温度与告警登记", _report_cfg("南极某考察站极地微网值班巡检与缺陷登记单", ["energy_qinling_devices"], p_ql, [_make_sheet("南极某考察站值班单", "#1E40AF", "南极某考察站微电网每日值班巡检登记单", "固定10行套打 · 数据源：energy_qinling_devices", [
        ("设备单元", "#{energy_qinling_devices.unit_name}", "left", ""), ("子系统", "#{energy_qinling_devices.subsystem}", "center", ""),
        ("电压(V)", "#{energy_qinling_devices.voltage_v}", "right", "0.0"), ("温度(℃)", "#{energy_qinling_devices.temp_c}", "right", "0.0"),
        ("SOC/效率(%)", "#{energy_qinling_devices.soc_or_eff_pct}", "right", "0.0"), ("告警等级", "#{energy_qinling_devices.alarm_level}", "center", ""),
        ("运行状态", "#{energy_qinling_devices.status}", "center", ""),
    ], {4: "=AVERAGE(E4:E4)"})], fixed_rows=10), ts)

    # 布局 C（上双主图+健康矩阵 + 中四 KPI 横带 + 下左右明细）
    _upsert(conn, "dashboards", "南极某考察站微电网单站在线监控与统计指挥舱", "bi_energy_qinling_main", "energy_qinling", "antarctic_qinling", "极地天青紫双页单站指挥舱：南极某考察站10套设备实时监视、14天发电曲线、电池簇SOC与余热回收", _scifi_dash([
        ("南极某考察站设备实时监视主屏", [
            _w("ql_head", "decoration", "南极某考察站标题", 230, 6, 820, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#818CF8", "textColor": "#EEF2FF", "fontSize": 20, "text": "南极某考察站微电网 · 单站在线监控指挥舱"}, tech=False),
            _w("ql_pulse", "decoration", "单站脉冲", 16, 12, 206, 38, {}, {"decoKind": "corner_pulse", "color": "#34D399", "text": "南极某考察站能源舱 · 实时在线"}, tech=False),
            _w("ql_clock", "clock", "南极某考察站时钟", 1058, 10, 206, 42, {}, {"showDate": True}),
            _w("ql_marquee", "marquee", "南极某考察站战报", 16, 62, 1012, 34, {}, {"text": "【南极某考察站实时】1#/2# 风机 168.5kW · 光伏 112kW · 电池簇 SOC 86.4% · 清洁占比 95.3% · 余热回收 1,050 kWh"}),
            _w("ql_filter", "filter", "子系统筛选", 1040, 62, 224, 34, {"paramName": "subsystem", "options": ["", "风力发电", "光伏发电", "氢电储能", "柴发备用", "科考负荷"]}, {"label": "子系统", "field": "subsystem"}),
            # 上排：14天风电清洁双轴 + SOC水位 + 设备综合效率 + 10套设备健康矩阵
            _w("ql_combo", "combo", "近14天风电发电与清洁占比双轴", 16, 108, 530, 252, {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "wind_kwh", "yField2": "clean_pct", "yLabel": "风电(kWh)", "yLabel2": "清洁(%)"}),
            _w("ql_liquid", "liquid", "电池簇最低 SOC 水位", 558, 108, 222, 252, {"datasetCode": "energy_qinling_daily", "yField": "min_soc_pct", "valueField": "min_soc_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("ql_gauge", "gauge", "单站设备综合效率仪", 792, 108, 222, 252, {"datasetCode": "energy_qinling_devices", "yField": "soc_or_eff_pct", "valueField": "soc_or_eff_pct"}, {"agg": "avg", "max": 100, "unit": "%"}),
            _w("ql_status", "status", "南极某考察站10套设备健康矩阵", 1026, 108, 238, 252, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "status", "valueField": "status"}),
            # 中排四 KPI 横带
            _w("ql_kpi1", "kpi", "14天风电累计 (kWh)", 16, 372, 303, 78, {"datasetCode": "energy_qinling_daily", "yField": "wind_kwh", "valueField": "wind_kwh"}, {"agg": "sum", "unit": "kWh"}),
            _w("ql_kpi2", "kpi", "14天光伏累计 (kWh)", 331, 372, 303, 78, {"datasetCode": "energy_qinling_daily", "yField": "pv_kwh", "valueField": "pv_kwh"}, {"agg": "sum", "unit": "kWh"}),
            _w("ql_kpi3", "kpi", "14天余热回收 (kWh)", 646, 372, 303, 78, {"datasetCode": "energy_qinling_daily", "yField": "waste_heat_kwh", "valueField": "waste_heat_kwh"}, {"agg": "sum", "unit": "kWh"}),
            _w("ql_kpi4", "kpi", "站内平均清洁占比 (%)", 961, 372, 303, 78, {"datasetCode": "energy_qinling_daily", "yField": "clean_pct", "valueField": "clean_pct"}, {"agg": "avg", "unit": "%"}),
            # 下排左柱图 + 右设备台账
            _w("ql_bar", "bar", "各发电与负荷单元额定容量 (kW)", 16, 462, 530, 244, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "rated_kw"}),
            _w("ql_table", "table", "南极某考察站单站设备级实时遥测台账", 558, 462, 706, 244, {"datasetCode": "energy_qinling_devices", "columns": ["unit_name", "subsystem", "active_kw", "temp_c", "soc_or_eff_pct", "status"]}),
        ]),
        ("南极某考察站余热回收与多能平衡屏", [
            _w("ql2_head", "decoration", "标题", 230, 6, 820, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#818CF8", "textColor": "#EEF2FF", "fontSize": 20, "text": "南极某考察站近 14 天余热供暖回收与极寒运行档案"}, tech=False),
            _w("ql2_clock", "clock", "时钟", 1058, 10, 206, 42, {}, {"showDate": True}),
            _w("ql2_line", "line", "近14天站内总负荷与光伏发电曲线 (kWh)", 16, 72, 618, 300, {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "load_kwh", "yField2": "pv_kwh"}, {"smooth": True, "area": True}),
            _w("ql2_car", "carousel_card", "南极某考察站核心设备轮播卡", 646, 72, 618, 300, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "active_kw", "yField2": "soc_or_eff_pct"}),
            _w("ql2_bar", "bar", "近14天每日柴发余热供暖回收量 (kWh)", 16, 384, 1248, 322, {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "waste_heat_kwh"}),
        ]),
    ], palette="qinling"), ts)
    _upsert(conn, "dashboards", "南极某考察站风-光-氢-储-柴多能平衡大屏", "bi_energy_qinling_power", "energy_qinling", "antarctic_qinling", "专注南极某考察站单站各子系统容量配比、运行小时与实时出力平衡", _scifi_dash([
        ("单站多能平衡屏", [
            _w("qlp_h", "decoration", "标题", 230, 6, 820, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#818CF8", "textColor": "#EEF2FF", "fontSize": 20, "text": "南极某考察站风-光-氢-储-柴多能平衡实时大屏"}, tech=False),
            _w("qlp_c", "clock", "时钟", 1058, 10, 206, 42, {}, {"showDate": True}),
            _w("qlp_pi", "pie", "南极某考察站各设备额定容量配比", 16, 72, 400, 300, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "rated_kw"}, {"donut": True}),
            _w("qlp_co", "combo", "各设备额定容量 vs 效率/SOC 双轴", 428, 72, 836, 300, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "rated_kw", "yField2": "soc_or_eff_pct", "yLabel": "额定(kW)", "yLabel2": "效率/SOC(%)"}),
            _w("qlp_pr", "progress", "单站核心设备累计运行小时排行 (h)", 16, 384, 618, 322, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "run_hours"}),
            _w("qlp_rd", "radar", "10套设备健康效率雷达评估", 646, 384, 618, 322, {"datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "soc_or_eff_pct"}),
        ]),
    ], palette="qinling"), ts)
    _upsert(conn, "dashboards", "南极某考察站近14天能效、余热与极寒统计大屏", "bi_energy_qinling_daily", "energy_qinling", "antarctic_qinling", "专注南极某考察站14天逐日发电结构、余热供暖、最低气温与SOC追踪", _scifi_dash([
        ("14天能效统计屏", [
            _w("qld_h", "decoration", "标题", 230, 6, 820, 50, {}, {"decoKind": "title_bar", "color": "#38BDF8", "accentColor": "#818CF8", "textColor": "#EEF2FF", "fontSize": 20, "text": "南极某考察站近 14 天能效、余热与极寒统计大屏"}, tech=False),
            _w("qld_c", "clock", "时钟", 1058, 10, 206, 42, {}, {"showDate": True}),
            _w("qld_ln", "line", "14天清洁能源占比与最低SOC走势", 16, 72, 618, 300, {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "clean_pct", "yField2": "min_soc_pct"}, {"smooth": True, "area": True}),
            _w("qld_sc", "scatter", "日最低气温 vs 清洁能源占比散点", 646, 72, 618, 300, {"datasetCode": "energy_qinling_daily", "xField": "min_temp_c", "yField": "clean_pct"}),
            _w("qld_br", "bar", "14天氢储能日发电对比 (kWh)", 16, 384, 618, 322, {"datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "hydrogen_kwh"}),
            _w("qld_tb", "table", "南极某考察站14天运行统计台账", 646, 384, 618, 322, {"datasetCode": "energy_qinling_daily", "columns": ["rec_date", "wind_kwh", "pv_kwh", "waste_heat_kwh", "min_soc_pct", "clean_pct"]}),
        ]),
    ], palette="qinling"), ts)

    _upsert(conn, "documents", "南极某考察站微电网在线运行监控与统计分析报告", "doc_energy_qinling_ops", "energy_qinling", "antarctic_qinling", "南极某考察站单站正式月报：10套设备清单 + 14天日统计双表 + 余热评估", _prod_doc(
        "南极某考察站微电网在线运行监控与统计分析报告", "ANT-2026-1201", "单站监视周期：近 14 天 · 数据源：能源行业示例库 (energy_qinling_*)", "南极某考察站微电网运行分析报告",
        "南极某考察站当前在线监测 #{energy_qinling_devices.count()} 套核心发电/储能/负荷单元，近 14 天累计风电 #{energy_qinling_daily.sum(wind_kwh)} kWh、光伏 #{energy_qinling_daily.sum(pv_kwh)} kWh、余热供暖回收 #{energy_qinling_daily.sum(waste_heat_kwh)} kWh，平均清洁占比 #{energy_qinling_daily.avg(clean_pct)}%。",
        [{"label": "14天风电(kWh)", "expr": "#{energy_qinling_daily.sum(wind_kwh)}"}, {"label": "14天光伏(kWh)", "expr": "#{energy_qinling_daily.sum(pv_kwh)}"}, {"label": "余热回收(kWh)", "expr": "#{energy_qinling_daily.sum(waste_heat_kwh)}"}, {"label": "清洁占比(%)", "expr": "#{energy_qinling_daily.avg(clean_pct)}"}],
        {"id": "c1", "type": "chart", "chartType": "line", "title": "南极某考察站14天清洁能源占比走势 (%)", "datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "clean_pct", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "10套核心单元额定容量分布 (kW)", "datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "rated_kw", "height": 200},
        {"id": "t1", "type": "table", "title": "表 1：南极某考察站10套设备实时遥测清单", "datasetCode": "energy_qinling_devices", "columns": ["unit_name", "subsystem", "rated_kw", "active_kw", "temp_c", "soc_or_eff_pct", "status"], "maxRows": 15},
        {"id": "t2", "type": "table", "title": "表 2：南极某考察站近14天单站运行日统计", "datasetCode": "energy_qinling_daily", "columns": ["rec_date", "wind_kwh", "pv_kwh", "hydrogen_kwh", "waste_heat_kwh", "clean_pct"], "maxRows": 14},
        "单站运行评述：南极某考察站 1#/2# 抗寒风机与主楼立面/南坡光伏运行高效，两簇磷酸铁锂保温电池均温稳定在 18℃ 附近；采暖与海水淡化负荷偏高触发预警提示，已通过柴发余热回收协同分担供暖负荷。",
        "站内调度建议：1）大风时段优先满充电池簇 A/B 至 90% SOC 并启动制氢储氢；2）优化海水淡化错峰运行时段，进一步提升站内绿电自持率。", "南极某考察站能源保障班",
    ), ts)
    _upsert(conn, "documents", "南极某考察站风-光-氢-储多能平衡与余热回收报告", "doc_energy_qinling_balance", "energy_qinling", "antarctic_qinling", "专注南极某考察站单站多能平衡、氢燃料电池协同与柴发余热供暖收益", _prod_doc(
        "南极某考察站风-光-氢-储多能平衡与余热回收报告", "ANT-BAL-2026", "多能平衡专题 · 数据源：energy_qinling_daily", "南极某考察站多能平衡与余热报告",
        "近 14 天南极某考察站累计用电负荷 #{energy_qinling_daily.sum(load_kwh)} kWh，氢储发电 #{energy_qinling_daily.sum(hydrogen_kwh)} kWh，柴发余热回收供暖 #{energy_qinling_daily.sum(waste_heat_kwh)} kWh，极大缓解极地采暖能耗压力。",
        [{"label": "总负荷(kWh)", "expr": "#{energy_qinling_daily.sum(load_kwh)}"}, {"label": "氢储(kWh)", "expr": "#{energy_qinling_daily.sum(hydrogen_kwh)}"}, {"label": "余热(kWh)", "expr": "#{energy_qinling_daily.sum(waste_heat_kwh)}"}, {"label": "最低温(℃)", "expr": "#{energy_qinling_daily.min(min_temp_c)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "近14天每日余热回收量 (kWh)", "datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "waste_heat_kwh", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "line", "title": "近14天最低蓄电池 SOC 曲线 (%)", "datasetCode": "energy_qinling_daily", "xField": "rec_date", "yField": "min_soc_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "南极某考察站14天多能平衡与余热回收表", "datasetCode": "energy_qinling_daily", "columns": ["rec_date", "wind_kwh", "pv_kwh", "hydrogen_kwh", "diesel_kwh", "waste_heat_kwh", "clean_pct"], "maxRows": 14},
        None,
        "平衡评估：11-24 寒潮日（-21.4℃）氢储与柴发无缝补位，保障了站区 100% 持续供暖与科考实验供电。",
        "技术优化：建议对氢燃料电池余热换热器加装旁路阀，实现电热解耦按需分配。", "南极某考察站热电联供运行组",
    ), ts)
    _upsert(conn, "documents", "南极某考察站极地微电网越冬值班交接与巡检报告", "doc_energy_qinling_handover", "energy_qinling", "antarctic_qinling", "南极某考察站设备级健康台账、运行小时与值班交接签审报告", _prod_doc(
        "南极某考察站极地微电网越冬值班交接与巡检报告", "ANT-SHIFT-2026", "值班交接归档 · 数据源：energy_qinling_devices", "南极某考察站越冬值班交接报告",
        "本班次共巡检南极某考察站 #{energy_qinling_devices.count()} 套关键设备，平均设备效率/SOC 为 #{energy_qinling_devices.avg(soc_or_eff_pct)}%，仅采暖与海水淡化负荷回路存在负荷预警提示，其余 9 套设备运行正常。",
        [{"label": "巡检设备", "expr": "#{energy_qinling_devices.count()}"}, {"label": "均效率/SOC(%)", "expr": "#{energy_qinling_devices.avg(soc_or_eff_pct)}"}, {"label": "最高运行(h)", "expr": "#{energy_qinling_devices.max(run_hours)}"}, {"label": "额定总容(kW)", "expr": "#{energy_qinling_devices.sum(rated_kw)}"}],
        {"id": "c1", "type": "chart", "chartType": "bar", "title": "各设备累计运行小时 (h)", "datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "run_hours", "height": 200},
        {"id": "c2", "type": "chart", "chartType": "bar", "title": "各设备效率 / SOC 状态 (%)", "datasetCode": "energy_qinling_devices", "xField": "unit_name", "yField": "soc_or_eff_pct", "height": 200},
        {"id": "t1", "type": "table", "title": "南极某考察站值班交接设备巡检总表", "datasetCode": "energy_qinling_devices", "columns": ["unit_name", "subsystem", "voltage_v", "temp_c", "soc_or_eff_pct", "alarm_level", "status"], "maxRows": 12},
        None,
        "交接确认：各开关柜母线电压 397V~402V 处于标准范围，电池舱保温空调运行正常。",
        "接班重点关注：密切观察采暖与海水淡化回路晚间负荷峰值，必要时手动切换至错峰模式。", "南极某考察站越冬值班室",
    ), ts)

    # =========================================================================
    # 4. 为 6 大能源场景各预置 1 套专属数据门户（挂载本场景全部 9 套模板）
    # =========================================================================
    scene_portals = [
        ("portal_scene_power", "电力系统在线监控示范门户", "power_grid", ["bi_energy_power_grid", "bi_energy_power_diag", "bi_energy_power_rel"], ["rpt_energy_power_grid", "rpt_energy_power_load", "rpt_energy_power_fill"], ["doc_energy_power_grid", "doc_energy_power_risk", "doc_energy_power_annual"]),
        ("portal_scene_microgrid", "新能源微电网综合示范门户", "microgrid", ["bi_energy_microgrid", "bi_energy_mg_econ", "bi_energy_mg_island"], ["rpt_energy_microgrid", "rpt_energy_mg_arbitrage", "rpt_energy_mg_inspect"], ["doc_energy_microgrid", "doc_energy_mg_profit", "doc_energy_mg_drill"]),
        ("portal_scene_city", "城市能源互联网综合示范门户", "city_energy", ["bi_energy_city_internet", "bi_energy_city_vpp", "bi_energy_city_ev"], ["rpt_energy_city_internet", "rpt_energy_city_vpp", "rpt_energy_city_ev"], ["doc_energy_city_internet", "doc_energy_city_vpp", "doc_energy_city_carbon"]),
        ("portal_scene_zerocarbon", "多能互补零碳园区示范门户", "zero_carbon", ["bi_energy_zero_carbon", "bi_energy_zcp_pv", "bi_energy_zcp_carbon"], ["rpt_energy_zero_carbon", "rpt_energy_zcp_multi", "rpt_energy_zcp_esg"], ["doc_energy_zero_carbon", "doc_energy_zcp_eff", "doc_energy_zcp_esg"]),
        ("portal_scene_antarctic", "南极考察站集群微网示范门户", "antarctic_cluster", ["bi_energy_antarctic", "bi_energy_ant_season", "bi_energy_ant_unmanned"], ["rpt_energy_antarctic", "rpt_energy_ant_polar", "rpt_energy_ant_fuel"], ["doc_energy_antarctic", "doc_energy_ant_winter", "doc_energy_ant_fuel"]),
        ("portal_scene_qinling", "南极某考察站微网示范门户", "antarctic_qinling", ["bi_energy_qinling_main", "bi_energy_qinling_power", "bi_energy_qinling_daily"], ["rpt_energy_qinling_rt", "rpt_energy_qinling_dispatch", "rpt_energy_qinling_inspect"], ["doc_energy_qinling_ops", "doc_energy_qinling_balance", "doc_energy_qinling_handover"]),
    ]
    for p_code, p_name, sc, bi_codes, rpt_codes, doc_codes in scene_portals:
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
                    (p_name, p_code, sc, json.dumps(nav_items, ensure_ascii=False), f"一键浏览本场景下全部 3 大屏 + 3 表单 + 3 文档生产级示范模板", ts, ts),
                )
            else:
                conn.execute(
                    "UPDATE portals SET name = ?, scene_code = ?, nav_items_json = ?, updated_at = ? WHERE id = ?",
                    (p_name, sc, json.dumps(nav_items, ensure_ascii=False), ts, p_row["id"]),
                )
