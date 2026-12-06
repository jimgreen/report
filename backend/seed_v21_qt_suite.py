"""v21.0 Qt 专业交互控件与工程交互机制（P0+P1+P2）场景实战案例种子模块。

在 4 个典型应用场景中幂等预置 4 套高交互实战大屏：
1. 电力系统 (power_grid): bi_v21_pg_scada_workbench — 电力调度 SCADA 专业调控工作台
2. 新能源微电网 (microgrid): bi_v21_mg_wizard_console — 风光储并网操作向导与排班台
3. 零碳园区 (zero_carbon): bi_v21_zc_mdi_monitor — 零碳园区多机组 MDI 并排监视与参数台
4. 通用经营分析 (general): bi_v21_gen_qt_showcase — Qt 专业控件与工程机制全功能示范台

全覆盖全部 12 种新增控件与状态机联锁、动作中心快捷键、输入校验掩码、本地代理筛选与 Tab 焦点序。
"""

from __future__ import annotations

import json
import math
import sqlite3
from typing import Any

from backend.db import get_sample_db_path

V21_QT_SUITE_SEED_VER = "v24.9_qt_multipage_memvars_r3"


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
    tab_index: int = 0,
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
    if tab_index > 0:
        item["tabIndex"] = tab_index
    return item


def _build_pg_scada_workbench() -> dict[str, Any]:
    """案例 1（power_grid）：多列属性树表 + 旋钮 + 双滑块 + 分割按钮 + 可停靠面板 + 状态机安全联锁 + 动作中心。"""
    widgets = [
        _w("pg_title", "title", "电力调度 SCADA 专业调控工作台", 16, 10, 1248, 44, st={"text": "电力调度 SCADA 专业调控工作台", "subtitle": "多列属性树表 · 旋钮定值 · 状态机联锁 · 可停靠告警面板", "align": "left"}),
        _w("pg_mode", "ctrl_radio", "运行联锁状态", 16, 62, 340, 38, st={"options": [{"label": "正常调度", "value": "normal"}, {"label": "检修闭锁", "value": "maint"}, {"label": "急停闭锁", "value": "estop"}], "defaultValue": "normal"}),
        _w("pg_ip_inp", "ctrl_input", "调度主站IP", 368, 62, 230, 38, st={"label": "主站IP", "defaultValue": "10.32.16.101", "validatorType": "ip", "placeholder": "000.000.000.000"}, tab_index=1),
        _w("pg_code_inp", "ctrl_input", "操作票编号", 608, 62, 220, 38, st={"label": "操作票", "defaultValue": "PG-2026", "inputMask": "AA-9999", "validatorType": "regex", "pattern": "^[A-Z]{2}-\\d{4}$"}, tab_index=2),
        _w("pg_split_btn", "ctrl_split_button", "计划下发指令", 840, 62, 200, 38, st={"text": "下发调度定值", "variant": "primary", "actionCode": "act_dispatch", "menuItems": [{"value": "dry_run", "label": "仅预演潮流校验"}, {"value": "commit", "label": "下发并固化定值"}, {"value": "broadcast", "label": "全站广播同步"}]}),
        _w("pg_range", "ctrl_range_slider", "负荷率筛选区间", 1052, 58, 212, 46, st={"label": "负荷率过滤", "min": 0, "max": 100, "step": 5, "low": 20, "high": 95, "unit": "%"}),
        _w("pg_tree_tbl", "ctrl_tree_table", "变电站片区属性树表", 16, 110, 520, 320, dc={"datasetCode": "energy_power_rt"}, st={"groupField": "region", "labelField": "station_name", "columns": ["active_mw", "load_rate_pct", "status"], "actionLabel": "定位"}),
        _w("pg_curve", "ts_curve", "母线有功负荷与调度计划曲线", 548, 110, 440, 320, dc={"datasetCode": "ts_curve_power", "xField": "ts_time", "yField": "load_mw"}, st={"granularity": "day", "displayMode": "area", "frame": "tech"}),
        _w("pg_dial_p", "ctrl_dial", "有功定值旋钮", 16, 440, 170, 175, st={"label": "有功定值", "min": 50, "max": 350, "step": 5, "defaultValue": 210, "unit": "MW", "accentColor": "#38BDF8"}),
        _w("pg_dial_v", "ctrl_dial", "电压微调旋钮", 196, 440, 170, 175, st={"label": "母线电压", "min": 210, "max": 235, "step": 1, "defaultValue": 221, "unit": "kV", "accentColor": "#10B981"}),
        _w("pg_lcd_set", "ctrl_lcd", "当前设定定值", 376, 440, 210, 82, st={"valueMode": "signal", "defaultValue": 210, "decimals": 1, "unit": "MW", "color": "#22D3EE"}),
        _w("pg_led_lock", "ctrl_led", "合闸闭锁指示", 376, 532, 210, 82, st={"label": "闭锁状态", "status": "ok"}),
        _w("pg_tbl_rt", "table", "变电站实时监测明细", 596, 440, 392, 175, dc={"datasetCode": "energy_power_rt", "columns": ["station_name", "region", "active_mw", "load_rate_pct", "status"]}),
        _w("pg_dock", "ctrl_dock", "可停靠调度回显面板", 1000, 110, 264, 505, st={"dockSide": "right", "collapsed": False}),
        _w("pg_log", "ctrl_log", "调度操作审计终端", 8, 8, 246, 450, parent_id="pg_dock", st={"maxLines": 80}),
        _w("pg_status", "ctrl_status_bar", "调度台底部状态栏", 16, 626, 1248, 36, st={"leftText": "SCADA 链路在线", "centerText": "当前联锁模式：{{var._ui_state}} | 选中变电站：{{var.cur_station}}", "rightText": "快捷键 Alt+R 刷新", "showClock": True}),
    ]
    interactions = [
        {"sourceId": "pg_mode", "signal": "onChange", "slot": "switch_state", "targetId": "", "params": {"stateId": "{{event.value}}"}},
        {"sourceId": "pg_dial_p", "signal": "onChange", "slot": "set_widget_value", "targetId": "pg_lcd_set", "params": {"value": "{{event.value}}"}},
        {"sourceId": "pg_dial_p", "signal": "onChange", "slot": "append_log", "targetId": "pg_log", "params": {"text": "旋钮调节有功定值 -> {{event.value}} MW"}},
        {"sourceId": "pg_tree_tbl", "signal": "onNodeClick", "slot": "set_var", "targetId": "", "params": {"varName": "cur_station", "value": "{{event.value}}"}},
        {"sourceId": "pg_tree_tbl", "signal": "onNodeClick", "slot": "filter_widget", "targetId": "pg_tbl_rt", "params": {"field": "station_name", "op": "contains", "value": "{{event.value}}"}},
        {"sourceId": "pg_range", "signal": "onChange", "slot": "filter_widget", "targetId": "pg_tbl_rt", "params": {"field": "load_rate_pct", "op": "between", "value": "{{event.value}}"}},
        {"sourceId": "pg_split_btn", "signal": "onMenuSelect", "slot": "append_log", "targetId": "pg_log", "params": {"text": "分割按钮子指令：{{event.label}} ({{event.value}})"}},
    ]
    state_machine = {
        "currentState": "normal",
        "states": [
            {"id": "normal", "label": "正常调度", "rules": [
                {"widgetId": "pg_dial_p", "disabled": False},
                {"widgetId": "pg_dial_v", "disabled": False},
                {"widgetId": "pg_split_btn", "disabled": False, "actionCode": "act_dispatch", "actionDisabled": False},
            ]},
            {"id": "maint", "label": "检修闭锁", "rules": [
                {"widgetId": "pg_dial_p", "disabled": True},
                {"widgetId": "pg_dial_v", "disabled": False},
                {"widgetId": "pg_split_btn", "disabled": True, "actionCode": "act_dispatch", "actionDisabled": True},
            ]},
            {"id": "estop", "label": "急停闭锁", "rules": [
                {"widgetId": "pg_dial_p", "disabled": True},
                {"widgetId": "pg_dial_v", "disabled": True},
                {"widgetId": "pg_split_btn", "disabled": True, "actionCode": "act_dispatch", "actionDisabled": True},
            ]},
        ],
    }
    actions = [
        {"code": "act_dispatch", "label": "下发调度定值", "shortcut": "ctrl+d", "slot": "append_log", "targetId": "pg_log", "params": {"text": "[动作中心] 已触发调度定值下发"}},
        {"code": "act_refresh_all", "label": "刷新实时表", "shortcut": "alt+r", "slot": "refresh_widget", "targetId": "pg_tbl_rt", "params": {}},
    ]
    return {
        "width": 1280, "height": 680, "theme": "deep_blue",
        "vars": {"cur_station": "全网", "_ui_state": "正常调度"},
        "widgets": widgets, "interactions": interactions,
        "stateMachine": state_machine, "actions": actions,
    }


def _build_mg_wizard_console() -> dict[str, Any]:
    """案例 2（microgrid）：多步向导容器 + 月历排班 + 手风琴抽屉 + 双列穿梭框 + 底部状态栏。"""
    widgets = [
        _w("mg_title", "title", "风光储并网操作向导与排班台", 16, 10, 1248, 44, st={"text": "风光储并网操作向导与排班台", "subtitle": "三步向导校验 · 穿梭框选机组 · 手风琴参数抽屉 · 月历检修排班", "align": "left"}),
        _w("mg_wizard", "ctrl_wizard", "微电网并网操作向导", 16, 64, 590, 380, st={"tabs": [{"key": "step_1", "label": "1. 选择并网单元"}, {"key": "step_2", "label": "2. 设定功率定值"}, {"key": "step_3", "label": "3. 复核并执行"}], "activeTab": "step_1", "finishText": "执行并网"}),
        _w("mg_transfer", "ctrl_transfer", "并网微网单元穿梭框", 12, 12, 560, 260, dc={"datasetCode": "energy_mg_rt", "xField": "zone_name"}, st={"leftTitle": "待并网片区", "rightTitle": "本次并网清单"}, parent_id="mg_wizard", parent_tab="step_1"),
        _w("mg_step2_kw", "ctrl_input", "目标联络线功率(kW)", 16, 20, 260, 42, st={"label": "功率上限", "defaultValue": "450", "validatorType": "int", "min": 50, "max": 2000}, parent_id="mg_wizard", parent_tab="step_2", tab_index=1),
        _w("mg_step2_soc", "ctrl_dial", "储能目标SOC", 300, 16, 170, 170, st={"label": "目标SOC", "min": 10, "max": 95, "step": 5, "defaultValue": 70, "unit": "%"}, parent_id="mg_wizard", parent_tab="step_2"),
        _w("mg_step3_lbl", "ctrl_label", "并网复核摘要", 16, 20, 540, 72, st={"valueMode": "expr", "template": "已选单元：{{var.mg_selected}} | 排班日期：{{var.mg_date}}", "accentColor": "#10B981"}, parent_id="mg_wizard", parent_tab="step_3"),
        _w("mg_calendar", "ctrl_calendar", "微电网月度检修排班历", 618, 64, 310, 380, dc={"datasetCode": "sales", "xField": "order_date"}, st={"dateField": "order_date"}),
        _w("mg_toolbox", "ctrl_toolbox", "微网参数手风琴抽屉", 940, 64, 324, 380, st={"tabs": [{"key": "sec_1", "label": "源网荷储参数"}, {"key": "sec_2", "label": "保护定值"}], "activeTab": "sec_1"}),
        _w("mg_tb_range", "ctrl_range_slider", "SOC安全窗口", 10, 12, 290, 54, st={"label": "SOC窗口", "min": 0, "max": 100, "step": 5, "low": 20, "high": 90, "unit": "%"}, parent_id="mg_toolbox", parent_tab="sec_1"),
        _w("mg_tb_sw", "ctrl_switch", "离网黑启动备投", 10, 78, 220, 38, st={"label": "黑启动备投", "defaultValue": True}, parent_id="mg_toolbox", parent_tab="sec_1"),
        _w("mg_tb_spin", "ctrl_spinbox", "低频切负荷阈值", 10, 16, 240, 42, st={"label": "频差阈值", "min": 48, "max": 50, "step": 0.1, "defaultValue": 49.5, "unit": "Hz"}, parent_id="mg_toolbox", parent_tab="sec_2"),
        _w("mg_bar", "bar", "微电网各片区光伏与储能出力", 16, 454, 820, 166, dc={"datasetCode": "energy_mg_rt", "xField": "zone_name", "yField": "pv_kw"}),
        _w("mg_log", "ctrl_log", "并网向导操作日志", 848, 454, 416, 166, st={"maxLines": 60}),
        _w("mg_status", "ctrl_status_bar", "微网控制台状态栏", 16, 628, 1248, 34, st={"leftText": "微电网协调控制就绪", "centerText": "排班日期：{{var.mg_date}} | 已选单元：{{var.mg_selected}}", "rightText": "在线", "showClock": True}),
    ]
    interactions = [
        {"sourceId": "mg_transfer", "signal": "onChange", "slot": "set_var", "targetId": "", "params": {"varName": "mg_selected", "value": "{{event.value}}"}},
        {"sourceId": "mg_calendar", "signal": "onDateClick", "slot": "set_var", "targetId": "", "params": {"varName": "mg_date", "value": "{{event.value}}"}},
        {"sourceId": "mg_wizard", "signal": "onFinish", "slot": "append_log", "targetId": "mg_log", "params": {"text": "向导确认执行并网 -> 单元：{{var.mg_selected}}"}},
    ]
    return {
        "width": 1280, "height": 680, "theme": "emerald_grid",
        "vars": {"mg_selected": "未选择", "mg_date": "2026-12-04"},
        "widgets": widgets, "interactions": interactions,
    }


def _build_zc_mdi_monitor() -> dict[str, Any]:
    """案例 3（zero_carbon）：多子窗工作区 (MDI) + 属性键值表 + 手风琴抽屉 + 分割菜单按钮。"""
    widgets = [
        _w("zc_title", "title", "零碳园区多机组 MDI 并排监视与参数台", 16, 10, 1248, 44, st={"text": "零碳园区多机组 MDI 并排监视与参数台", "subtitle": "多子窗平铺/层叠切换 · 属性键值表行内改参 · 分割命令菜单", "align": "left"}),
        _w("zc_mdi", "ctrl_mdi", "园区多楼宇多子窗工作区", 16, 64, 830, 550, st={"layoutMode": "tile"}),
        _w("zc_win_bar", "bar", "楼宇绿电光伏发电量", 0, 0, 380, 220, dc={"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "pv_gen_mwh"}, parent_id="zc_mdi"),
        _w("zc_win_pie", "pie", "园区楼宇净碳排占比", 0, 0, 380, 220, dc={"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "net_carbon_t"}, parent_id="zc_mdi"),
        _w("zc_win_tbl", "table", "楼宇碳账单明细", 0, 0, 380, 220, dc={"datasetCode": "energy_zcp_buildings", "columns": ["building_name", "park_zone", "green_ratio_pct", "net_carbon_t", "status"]}, parent_id="zc_mdi"),
        _w("zc_win_line", "line", "楼宇总用能对比", 0, 0, 380, 220, dc={"datasetCode": "energy_zcp_buildings", "xField": "building_name", "yField": "total_use_mwh"}, parent_id="zc_mdi"),
        _w("zc_prop", "ctrl_prop_table", "选中楼宇调控参数表", 858, 64, 406, 260, dc={"datasetCode": "energy_zcp_buildings"}, st={"fields": [{"key": "target_green_pct", "label": "目标绿电占比(%)", "type": "number", "value": 85}, {"key": "hvac_mode", "label": "暖通策略", "type": "select", "value": "经济节能", "options": ["经济节能", "舒适优先", "零碳强控"]}, {"key": "ice_storage", "label": "冰蓄冷投运", "type": "switch", "value": True}, {"key": "peak_limit_kw", "label": "需量上限(kW)", "type": "number", "value": 620}]}),
        _w("zc_split", "ctrl_split_button", "策略下发按钮", 858, 334, 198, 38, st={"text": "下发楼宇策略", "variant": "primary", "menuItems": [{"value": "apply_one", "label": "仅下发当前楼宇"}, {"value": "apply_zone", "label": "下发全园区"}]}),
        _w("zc_range", "ctrl_range_slider", "绿电占比过滤", 1066, 330, 198, 46, st={"label": "绿电过滤", "min": 0, "max": 100, "step": 5, "low": 30, "high": 100, "unit": "%"}),
        _w("zc_log", "ctrl_log", "园区策略执行回显", 858, 386, 406, 228, st={"maxLines": 60}),
        _w("zc_status", "ctrl_status_bar", "园区状态栏", 16, 624, 1248, 34, st={"leftText": "零碳能管在线", "centerText": "最新策略：{{var.zc_last_op}}", "rightText": "MDI 多子窗就绪", "showClock": True}),
    ]
    interactions = [
        {"sourceId": "zc_prop", "signal": "onApply", "slot": "append_log", "targetId": "zc_log", "params": {"text": "应用参数变更：{{event.value}}"}},
        {"sourceId": "zc_prop", "signal": "onApply", "slot": "set_var", "targetId": "", "params": {"varName": "zc_last_op", "value": "已应用参数表"}},
        {"sourceId": "zc_split", "signal": "onMenuSelect", "slot": "append_log", "targetId": "zc_log", "params": {"text": "策略菜单：{{event.label}}"}},
        {"sourceId": "zc_range", "signal": "onChange", "slot": "filter_widget", "targetId": "zc_win_tbl", "params": {"field": "green_ratio_pct", "op": "between", "value": "{{event.value}}"}},
    ]
    return {
        "width": 1280, "height": 680, "theme": "cyber_cyan",
        "vars": {"zc_last_op": "待命"},
        "widgets": widgets, "interactions": interactions,
    }


def _build_gen_qt_showcase() -> dict[str, Any]:
    """案例 4（general）：Qt 专业交互控件与工程机制全功能示范台（一站体验全部 12 项新控件）。"""
    widgets = [
        _w("qt_title", "title", "Qt 专业交互控件与工程机制全功能示范台", 16, 10, 1248, 44, st={"text": "Qt 专业交互控件与工程机制全功能示范台", "subtitle": "集中演示 P0/P1/P2 全部 12 种新控件 + 状态机联锁 + 动作中心 + 代理筛选 + Tab焦点序", "align": "left"}),
        _w("qt_tree_tbl", "ctrl_tree_table", "区域经营属性树表", 16, 64, 420, 230, dc={"datasetCode": "sales"}, st={"groupField": "region", "labelField": "product_name", "columns": ["category", "amount", "status"], "actionLabel": "查看"}),
        _w("qt_dial", "ctrl_dial", "预算系数旋钮", 448, 64, 150, 150, st={"label": "预算系数", "min": 50, "max": 150, "step": 5, "defaultValue": 100, "unit": "%"}),
        _w("qt_range", "ctrl_range_slider", "毛利区间筛选", 448, 224, 240, 48, st={"label": "金额区间", "min": 0, "max": 50000, "step": 1000, "low": 2000, "high": 40000, "unit": "元"}),
        _w("qt_split", "ctrl_split_button", "导出与分发", 608, 64, 180, 38, st={"text": "一键汇报", "variant": "primary", "actionCode": "act_demo", "menuItems": [{"value": "pdf", "label": "导出 A4 PDF"}, {"value": "xlsx", "label": "导出 Excel"}]}),
        _w("qt_inp", "ctrl_input", "校验掩码输入", 608, 112, 180, 38, st={"label": "单号", "defaultValue": "SO-2026", "inputMask": "AA-9999", "validatorType": "regex", "pattern": "^[A-Z]{2}-\\d{4}$"}, tab_index=1),
        _w("qt_prop", "ctrl_prop_table", "经营参数键值表", 800, 64, 464, 230, dc={"datasetCode": "region_summary"}, st={"fields": [{"key": "target_rev", "label": "年度目标(万)", "type": "number", "value": 2400}, {"key": "region", "label": "重点区域", "type": "select", "value": "华东", "options": ["华东", "华南", "华北", "西南"]}, {"key": "auto_alert", "label": "偏差预警", "type": "switch", "value": True}]}),
        _w("qt_cal", "ctrl_calendar", "销售日历面板", 16, 306, 280, 290, dc={"datasetCode": "sales"}, st={"dateField": "order_date"}),
        _w("qt_transfer", "ctrl_transfer", "区域对比穿梭框", 308, 306, 390, 290, dc={"datasetCode": "region_summary", "xField": "region"}, st={"leftTitle": "备选区域", "rightTitle": "对比区域"}),
        _w("qt_toolbox", "ctrl_toolbox", "手风琴控制抽屉", 710, 306, 260, 290, st={"tabs": [{"key": "sec_1", "label": "趋势视图"}, {"key": "sec_2", "label": "日志回显"}], "activeTab": "sec_1"}),
        _w("qt_tb_bar", "bar", "区域营收柱图", 6, 6, 244, 175, dc={"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}, parent_id="qt_toolbox", parent_tab="sec_1"),
        _w("qt_tb_log", "ctrl_log", "交互事件日志", 6, 6, 244, 175, parent_id="qt_toolbox", parent_tab="sec_2", st={"maxLines": 50}),
        _w("qt_dock", "ctrl_dock", "可停靠指标卡面板", 982, 306, 282, 290, st={"dockSide": "right", "collapsed": False}),
        _w("qt_dock_kpi", "kpi", "月度营收总额", 10, 10, 258, 100, dc={"datasetCode": "kpi_monthly", "valueField": "revenue"}, st={"agg": "sum", "unit": "元"}, parent_id="qt_dock"),
        _w("qt_dock_line", "line", "月度营收趋势", 10, 120, 258, 125, dc={"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"}, parent_id="qt_dock"),
        _w("qt_status", "ctrl_status_bar", "全功能示范状态栏", 16, 608, 1248, 36, st={"leftText": "Qt Pro 控件就绪", "centerText": "选中：{{var.qt_sel}} | 日期：{{var.qt_date}}", "rightText": "快捷键 Alt+D 触发动作", "showClock": True}),
    ]
    interactions = [
        {"sourceId": "qt_tree_tbl", "signal": "onNodeClick", "slot": "set_var", "targetId": "", "params": {"varName": "qt_sel", "value": "{{event.value}}"}},
        {"sourceId": "qt_cal", "signal": "onDateClick", "slot": "set_var", "targetId": "", "params": {"varName": "qt_date", "value": "{{event.value}}"}},
        {"sourceId": "qt_transfer", "signal": "onChange", "slot": "filter_widget", "targetId": "qt_tb_bar", "params": {"field": "region", "op": "in", "value": "{{event.value}}"}},
        {"sourceId": "qt_prop", "signal": "onApply", "slot": "append_log", "targetId": "qt_tb_log", "params": {"text": "更新经营参数：{{event.value}}"}},
    ]
    actions = [
        {"code": "act_demo", "label": "演示动作", "shortcut": "alt+d", "slot": "append_log", "targetId": "qt_tb_log", "params": {"text": "[动作中心] Alt+D 快捷键触发成功"}},
    ]
    return {
        "width": 1280, "height": 660, "theme": "deep_blue",
        "vars": {"qt_sel": "全部", "qt_date": "2026-12-04"},
        "widgets": widgets, "interactions": interactions, "actions": actions,
    }


def _build_ce_3d_digital_twin() -> dict[str, Any]:
    """案例 5（city_energy）：ECharts-GL 3D 地球/3D柱/3D曲面/3D散点 + Cytoscape 拓扑 + uPlot 高频示波。"""
    widgets = [
        _w("ce3d_title", "title", "城市能源 3D 立体态势与拓扑排程舱", 16, 10, 1248, 44, st={"text": "城市能源 3D 立体态势与拓扑排程舱", "subtitle": "Apache ECharts-GL WebGL 3D · Cytoscape 交互拓扑 · uPlot 高频示波", "align": "left"}),
        _w("ce3d_globe", "gl_globe", "跨区能源互联 3D 科技地球", 16, 62, 420, 310),
        _w("ce3d_bar3d", "gl_bar3d", "变电站多指标 3D 立体柱矩阵", 446, 62, 410, 310, dc={"datasetCode": "energy_power_rt", "xField": "station_name"}),
        _w("ce3d_surf3d", "gl_surface3d", "区域负荷峰峦 3D 连续曲面", 866, 62, 398, 310, dc={"datasetCode": "ts_curve_power"}),
        _w("ce3d_scatter3d", "gl_scatter3d", "多因子运行工况 3D 空间散点", 16, 382, 380, 278, dc={"datasetCode": "energy_power_rt"}),
        _w("ce3d_cyto", "viz_cyto_topo", "源网荷储 Cytoscape 交互拓扑", 406, 382, 420, 278, dc={"datasetCode": "energy_power_rt"}),
        _w("ce3d_uplot", "viz_uplot_scope", "母线负荷 uPlot 高频录波示波图", 836, 382, 428, 278, dc={"datasetCode": "ts_curve_power"}),
    ]
    return {"width": 1280, "height": 676, "theme": "deep_blue", "vars": {}, "widgets": widgets, "interactions": []}


def _build_gen_viz_pro_gallery() -> dict[str, Any]:
    """案例 6（general）：瀑布增减图 + 年度日历热力图 + 子弹图 + 甘特排程 + 多轨时间轴 + Mermaid 架构图。"""
    widgets = [
        _w("vp_title", "title", "商业分析与工程排程可视化全览舱", 16, 10, 1248, 44, st={"text": "商业分析与工程排程可视化全览舱", "subtitle": "瀑布增减 · 年度日历热力 · 目标子弹图 · 甘特排程 · 多轨时间轴 · Mermaid 架构图", "align": "left"}),
        _w("vp_waterfall", "ec_waterfall", "区域营收贡献瀑布图", 16, 62, 410, 260, dc={"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}),
        _w("vp_bullet", "ec_bullet", "区域目标达成子弹图", 436, 62, 410, 260, dc={"datasetCode": "region_summary"}),
        _w("vp_mermaid", "viz_mermaid", "平台业务数据流 Mermaid 架构图", 856, 62, 408, 260, st={"mermaidCode": 'flowchart LR\n  A["多源数据中心"] --> B["语义模型"]\n  B --> C["报表/大屏/文档"]\n  C --> D["MCP AI / 导出"]'}),
        _w("vp_calheat", "ec_calendar_heat", "年度销售订单日历热力图", 16, 332, 440, 210, dc={"datasetCode": "sales"}),
        _w("vp_gantt", "viz_gantt", "项目里程碑交互式甘特排程", 466, 332, 395, 210, dc={"datasetCode": "kpi_monthly"}),
        _w("vp_timeline", "viz_timeline", "多区域订单与调度事件时间轴", 871, 332, 393, 210, dc={"datasetCode": "sales"}),
        _w("vp_status", "ctrl_status_bar", "全览舱状态栏", 16, 554, 1248, 34, st={"leftText": "开源可视化全引擎就绪", "centerText": "选中任务：{{var.vp_task}}", "rightText": "100% 离线随包", "showClock": True}),
    ]
    interactions = [
        {"sourceId": "vp_gantt", "signal": "onTaskClick", "slot": "set_var", "targetId": "", "params": {"varName": "vp_task", "value": "{{event.value}}"}},
        {"sourceId": "vp_timeline", "signal": "onEventClick", "slot": "set_var", "targetId": "", "params": {"varName": "vp_task", "value": "{{event.value}}"}},
    ]
    return {"width": 1280, "height": 604, "theme": "cyber_cyan", "vars": {"vp_task": "—"}, "widgets": widgets, "interactions": interactions}


def _seed_wide_row_curve_tables(conn: Any, ts: str) -> None:
    """在内置业务库幂等建 3 张横表/宽行曲线示范表，并在元数据库注册对应数据集。"""
    biz_path = get_sample_db_path()
    biz_path.parent.mkdir(parents=True, exist_ok=True)
    bconn = sqlite3.connect(str(biz_path), timeout=15.0)
    try:
        # 1) 96 点日计划横表（v1..v96 + 复合键 station_id, curve_date, curve_type + 可选 point_count）
        cols_96 = ", ".join(f"v{i} REAL" for i in range(1, 97))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS energy_day_plan_96 (
                station_id TEXT NOT NULL,
                station_name TEXT NOT NULL,
                curve_date TEXT NOT NULL,
                curve_type TEXT NOT NULL,
                point_count INTEGER,
                {cols_96},
                PRIMARY KEY (station_id, curve_date, curve_type)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM energy_day_plan_96").fetchone()[0] == 0:
            rows_96 = [
                ("ST01", "秦岭220kV变", "2026-12-04", "调度计划", 96, 180.0, 55.0, 0.0),
                ("ST01", "秦岭220kV变", "2026-12-04", "预测负荷", 96, 175.0, 62.0, 0.25),
                ("ST02", "渭河110kV变", "2026-12-04", "调度计划", 96, 128.0, 38.0, 0.4),
                ("ST02", "渭河110kV变", "2026-12-04", "预测负荷", 96, 124.0, 44.0, 0.55),
                ("ST03", "终南储能站", "2026-12-04", "充放计划", 96, 45.0, 35.0, 1.1),
                ("ST03", "终南储能站", "2026-12-04", "日前申报", 96, 42.0, 32.0, 1.25),
            ]
            ph96 = ", ".join(["?"] * (5 + 96))
            for sid, sname, cdate, ctype, pcnt, base, amp, phase in rows_96:
                vals = [
                    round(base + amp * math.sin((i - 20) / 96.0 * 2 * math.pi + phase) + 12.0 * math.cos(i / 12.0), 2)
                    for i in range(1, 97)
                ]
                bconn.execute(f"INSERT INTO energy_day_plan_96 VALUES ({ph96})", [sid, sname, cdate, ctype, pcnt, *vals])

        # 2) 24 点小时横表（val1..val24 + 复合键 unit_code, biz_date + point_count）
        cols_24 = ", ".join(f"val{i} REAL" for i in range(1, 25))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS energy_hourly_val24 (
                unit_code TEXT NOT NULL,
                biz_date TEXT NOT NULL,
                point_count INTEGER,
                {cols_24},
                PRIMARY KEY (unit_code, biz_date)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM energy_hourly_val24").fetchone()[0] == 0:
            rows_24 = [
                ("PV-UNIT-01", "2026-12-04", 24, 0.0, 92.0),
                ("WIND-UNIT-02", "2026-12-04", 24, 38.0, 26.0),
                ("BESS-UNIT-03", "2026-12-04", 24, 15.0, 30.0),
            ]
            ph24 = ", ".join(["?"] * (3 + 24))
            for ucode, bdate, pcnt, base, amp in rows_24:
                vals = []
                for h in range(1, 25):
                    if ucode.startswith("PV"):
                        v = max(0.0, round(amp * math.sin(max(0.0, (h - 6) / 13.0) * math.pi), 2)) if 6 <= h <= 19 else 0.0
                    else:
                        v = round(base + amp * math.sin(h / 24.0 * 2 * math.pi + 0.6), 2)
                    vals.append(v)
                bconn.execute(f"INSERT INTO energy_hourly_val24 VALUES ({ph24})", [ucode, bdate, pcnt, *vals])

        # 3) 月-日 31 列横表（d1..d31 + 覆盖 29天/28天/point_count=0回退30天/point_count=NULL回退31天 四种情况）
        cols_31 = ", ".join(f"d{i} REAL" for i in range(1, 32))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS energy_month_daily_31 (
                station_id TEXT NOT NULL,
                station_name TEXT NOT NULL,
                biz_month TEXT NOT NULL,
                curve_type TEXT NOT NULL,
                point_count INTEGER,
                {cols_31},
                PRIMARY KEY (station_id, biz_month, curve_type)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM energy_month_daily_31").fetchone()[0] == 0:
            month_specs = [
                ("ST01", "秦岭220kV变", "2024-02", "闰年2月(29天)", 29, 29, 310.0, 36.0),
                ("ST01", "秦岭220kV变", "2026-02", "平年2月(28天)", 28, 28, 295.0, 32.0),
                ("ST01", "秦岭220kV变", "2026-04", "4月(库值0回退30天)", 0, 30, 340.0, 40.0),
                ("ST01", "秦岭220kV变", "2026-12", "12月(库空回退31天)", None, 31, 380.0, 48.0),
            ]
            ph31 = ", ".join(["?"] * (5 + 31))
            for sid, sname, bmon, ctype, pcnt_col, actual_days, base, amp in month_specs:
                vals = [
                    (round(base + amp * math.sin(d / float(actual_days) * 2 * math.pi), 2) if d <= actual_days else None)
                    for d in range(1, 32)
                ]
                bconn.execute(
                    f"INSERT INTO energy_month_daily_31 VALUES ({ph31})",
                    [sid, sname, bmon, ctype, pcnt_col, *vals],
                )

        # 4) 柴油发电机油耗 XY 成对横表（p1,o1..p12,o12 + point_count，测试 10 / 8 / 0[自动12点]）
        cols_xy = ", ".join(f"p{i} REAL, o{i} REAL" for i in range(1, 13))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS diesel_fuel_curve_xy (
                unit_id TEXT NOT NULL PRIMARY KEY,
                unit_name TEXT NOT NULL,
                rated_kw REAL NOT NULL,
                point_count INTEGER,
                {cols_xy}
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM diesel_fuel_curve_xy").fetchone()[0] == 0:
            xy_specs = [
                ("DG-01", "1# 柴发(500kW)", 500.0, 10, 10, 14.0, 0.245),
                ("DG-02", "2# 柴发(800kW)", 800.0, 8, 8, 22.0, 0.232),
                ("DG-03", "3# 柴发(1200kW)", 1200.0, 0, 12, 31.0, 0.221),
            ]
            ph_xy = ", ".join(["?"] * (4 + 24))
            for uid, uname, rated, pcnt_col, real_n, base_oil, slope in xy_specs:
                pairs: list[Any] = []
                for i in range(1, 13):
                    if i <= real_n:
                        pw = round(rated * (i / float(real_n)), 1)
                        # 非线性微弧油耗特性曲线：空载基础油耗 + 一次项 + 轻度二次项
                        oil = round(base_oil + pw * slope + (pw / rated) ** 2 * (rated * 0.018), 2)
                        pairs.extend([pw, oil])
                    else:
                        pairs.extend([None, None])
                bconn.execute(f"INSERT INTO diesel_fuel_curve_xy VALUES ({ph_xy})", [uid, uname, rated, pcnt_col, *pairs])

        # 5) 单行三元组曲线包络带横表（l1,p1,u1..l24,p24,u24，每行记录下限/实际/上限 3 条曲线）
        cols_bs = ", ".join(f"l{i} REAL, p{i} REAL, u{i} REAL" for i in range(1, 25))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS energy_band_single_row_24 (
                unit_id TEXT NOT NULL,
                unit_name TEXT NOT NULL,
                biz_date TEXT NOT NULL,
                point_count INTEGER,
                {cols_bs},
                PRIMARY KEY (unit_id, biz_date)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM energy_band_single_row_24").fetchone()[0] == 0:
            ph_bs = ", ".join(["?"] * (4 + 72))
            for uid, uname, base, amp, margin in (
                ("PV-BAY-01", "光伏1期出力区间带", 65.0, 48.0, 12.0),
                ("LOAD-Z02", "园区母线负荷置信带", 120.0, 32.0, 14.0),
            ):
                trip: list[float] = []
                for h in range(1, 25):
                    mid_ref = base + amp * math.sin((h - 6) / 24.0 * 2 * math.pi)
                    lo = round(max(5.0, mid_ref - margin), 2)
                    hi = round(mid_ref + margin, 2)
                    # 在第 11 和 18 点制造轻微越限，演示越限红圈高亮
                    if h == 11:
                        act = round(hi + 5.5, 2)
                    elif h == 18:
                        act = round(max(2.0, lo - 4.8), 2)
                    else:
                        act = round(mid_ref + 3.2 * math.cos(h * 0.7), 2)
                    trip.extend([lo, act, hi])
                bconn.execute(
                    f"INSERT INTO energy_band_single_row_24 VALUES ({ph_bs})",
                    [uid, uname, "2026-12-04", 24, *trip],
                )

        # 6) 多行同对象按类型区分的曲线包络带（同对象 3 条记录：下限 / 实际值 / 上限 + v1..v24）
        cols_bm = ", ".join(f"v{i} REAL" for i in range(1, 25))
        bconn.execute(
            f"""
            CREATE TABLE IF NOT EXISTS energy_band_multi_row_24 (
                station_id TEXT NOT NULL,
                station_name TEXT NOT NULL,
                biz_date TEXT NOT NULL,
                curve_type TEXT NOT NULL,
                point_count INTEGER,
                {cols_bm},
                PRIMARY KEY (station_id, biz_date, curve_type)
            )
            """
        )
        if bconn.execute("SELECT COUNT(*) FROM energy_band_multi_row_24").fetchone()[0] == 0:
            ph_bm = ", ".join(["?"] * (5 + 24))
            lo_vals, act_vals, hi_vals = [], [], []
            for h in range(1, 25):
                ref = 210.0 + 45.0 * math.sin((h - 7) / 24.0 * 2 * math.pi)
                lo = round(ref - 16.0, 2)
                hi = round(ref + 16.0, 2)
                act = round(hi + 6.2, 2) if h == 14 else (round(lo - 5.4, 2) if h == 21 else round(ref + 4.0 * math.sin(h), 2))
                lo_vals.append(lo)
                act_vals.append(act)
                hi_vals.append(hi)
            for ctype, vals in (("下限", lo_vals), ("实际值", act_vals), ("上限", hi_vals)):
                bconn.execute(
                    f"INSERT INTO energy_band_multi_row_24 VALUES ({ph_bm})",
                    ["ST01", "秦岭220kV变", "2026-12-04", ctype, 24, *vals],
                )
        bconn.commit()
    finally:
        bconn.close()

    # 注册 3 个横表数据集到元数据库
    ds_row = conn.execute("SELECT id FROM datasources WHERE type='sqlite' ORDER BY id ASC LIMIT 1").fetchone()
    ds_id = int(ds_row["id"]) if ds_row else 1
    wide_datasets = [
        (
            "energy_plan_96_wide",
            "96点日调度计划横表(v1..v96)",
            "SELECT * FROM energy_day_plan_96 ORDER BY station_id, curve_date, curve_type",
            ["station_id", "station_name", "curve_date", "curve_type", "point_count", *[f"v{i}" for i in range(1, 97)]],
            "power_grid",
        ),
        (
            "energy_hourly_24_wide",
            "24点机组小时出力横表(val1..val24)",
            "SELECT * FROM energy_hourly_val24 ORDER BY unit_code, biz_date",
            ["unit_code", "biz_date", "point_count", *[f"val{i}" for i in range(1, 25)]],
            "microgrid",
        ),
        (
            "energy_month_daily_31_wide",
            "月-日自适应横表(d1..d31·28/29/30/31天)",
            "SELECT * FROM energy_month_daily_31 ORDER BY biz_month ASC, station_id ASC",
            ["station_id", "station_name", "biz_month", "curve_type", "point_count", *[f"d{i}" for i in range(1, 32)]],
            "power_grid",
        ),
        (
            "diesel_fuel_xy_wide",
            "柴油发电机油耗XY特性横表(p1,o1..p12,o12)",
            "SELECT * FROM diesel_fuel_curve_xy ORDER BY rated_kw ASC",
            ["unit_id", "unit_name", "rated_kw", "point_count", *[c for i in range(1, 13) for c in (f"p{i}", f"o{i}")]],
            "microgrid",
        ),
        (
            "energy_band_single_wide",
            "单行三元组包络带横表(l1,p1,u1..l24,p24,u24)",
            "SELECT * FROM energy_band_single_row_24 ORDER BY unit_id, biz_date",
            ["unit_id", "unit_name", "biz_date", "point_count", *[c for i in range(1, 25) for c in (f"l{i}", f"p{i}", f"u{i}")]],
            "power_grid",
        ),
        (
            "energy_band_multi_wide",
            "多行同对象包络带横表(下限/实际值/上限·v1..v24)",
            "SELECT * FROM energy_band_multi_row_24 ORDER BY station_id, biz_date, curve_type",
            ["station_id", "station_name", "biz_date", "curve_type", "point_count", *[f"v{i}" for i in range(1, 25)]],
            "power_grid",
        ),
    ]
    for code, name, sql_text, flds, scene in wide_datasets:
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


def _build_pg_wide_curve_96() -> dict[str, Any]:
    """案例 7（power_grid）：96点/24点/月-日(28/29/30/31天)横表曲线交互修正台。"""
    widgets = [
        _w(
            "wc_title", "title", "电力 96 点与月-日横表曲线交互修正台", 16, 10, 1248, 44,
            st={"text": "电力 96 点与月-日横表曲线交互修正台", "subtitle": "行转曲线(v1..v96 / val1..val24 / d1..d31) · 行级 point_count 4级优先 · 复合键原子写回与回滚", "align": "left"},
        ),
        _w(
            "wc_curve_96", "ts_curve", "96点日调度计划横表曲线 (可拖拽复合键原子写回)", 16, 62, 796, 290,
            dc={"datasetCode": "energy_plan_96_wide"},
            st={
                "rowLayout": "wide_row",
                "widePointPrefix": "v",
                "wideCountField": "point_count",
                "wideDefaultCount": 96,
                "wideTickStyle": "start",
                "wideKeyFields": ["station_id", "curve_date", "curve_type"],
                "wideLabelFields": ["station_name", "curve_type"],
                "displayMode": "line",
                "frame": "tech",
            },
        ),
        _w(
            "wc_curve_24", "ts_curve", "24点机组小时出力横表 (val1..val24)", 822, 62, 442, 290,
            dc={"datasetCode": "energy_hourly_24_wide"},
            st={
                "rowLayout": "wide_row",
                "widePointPrefix": "val",
                "wideCountField": "point_count",
                "wideDefaultCount": 24,
                "wideTickStyle": "start",
                "wideKeyFields": ["unit_code", "biz_date"],
                "wideLabelFields": ["unit_code"],
                "displayMode": "area",
            },
        ),
        _w(
            "wc_curve_month", "ts_curve", "月-日 28/29/30/31 天自适应对比 (短月尾部自然断线)", 16, 362, 796, 256,
            dc={"datasetCode": "energy_month_daily_31_wide"},
            st={
                "rowLayout": "wide_row",
                "widePointPrefix": "d",
                "wideCountField": "point_count",
                "wideTickStyle": "start",
                "wideKeyFields": ["station_id", "biz_month", "curve_type"],
                "wideLabelFields": ["biz_month", "curve_type"],
                "displayMode": "line",
            },
        ),
        _w(
            "wc_tbl_month", "table", "月-日横表 point_count 与尾部空值对照", 822, 362, 442, 256,
            dc={
                "datasetCode": "energy_month_daily_31_wide",
                "columns": ["biz_month", "curve_type", "point_count", "d1", "d28", "d29", "d30", "d31"],
            },
        ),
        _w(
            "wc_status", "ctrl_status_bar", "横表曲线状态栏", 16, 626, 1248, 34,
            st={"leftText": "横表适配器就绪 (v/val/pt/d)", "centerText": "点数优先级：行级point_count > 界面默认点数 > 月历天数(28/29/30/31) > 物理列数", "rightText": "支持复合键多列单条SQL合并写回", "showClock": True},
        ),
    ]
    widgets[1]["editConfig"] = {
        "enabled": True,
        "scope": "all",
        "tableName": "energy_day_plan_96",
        "pkField": "station_id,curve_date,curve_type",
    }
    widgets[2]["editConfig"] = {
        "enabled": True,
        "scope": "all",
        "tableName": "energy_hourly_val24",
        "pkField": "unit_code,biz_date",
    }
    widgets[3]["editConfig"] = {
        "enabled": True,
        "scope": "all",
        "tableName": "energy_month_daily_31",
        "pkField": "station_id,biz_month,curve_type",
    }
    return {"width": 1280, "height": 672, "theme": "deep_blue", "vars": {}, "widgets": widgets, "interactions": []}


def _build_mg_xy_band_studio() -> dict[str, Any]:
    """案例 8（microgrid）：柴发 XY 油耗特性曲线 + 单行三元组/多行配对双形态曲线包络带分析台。"""
    widgets = [
        _w(
            "xb_title", "title", "柴发 XY 油耗特性与双形态曲线包络带分析台", 16, 10, 1248, 44,
            st={"text": "柴发 XY 油耗特性与双形态曲线包络带分析台", "subtitle": "成对横表 XY 特性曲线(p1,o1..p12,o12) · 单行三元组(l,p,u)包络带 · 多行同对象(下/中/上)配对包络带 · 越限告警", "align": "left"},
        ),
        _w(
            "xb_xy_diesel", "xy_curve", "柴油发电机功率-油耗 XY 特性曲线 (p1..p12 vs o1..o12)", 16, 62, 616, 290,
            dc={"datasetCode": "diesel_fuel_xy_wide"},
            st={
                "xyLayout": "wide_pairs",
                "xyXPrefix": "p",
                "xyYPrefix": "o",
                "xyCountField": "point_count",
                "xyXTitle": "输出功率 (kW)",
                "xyYTitle": "实时油耗 (L/h)",
                "xyLabelFields": ["unit_name"],
                "smooth": True,
            },
        ),
        _w(
            "xb_band_single", "ts_curve", "单行三元组包络带 (l1,p1,u1..l24,p24,u24 · 越限标红)", 644, 62, 620, 290,
            dc={"datasetCode": "energy_band_single_wide"},
            st={
                "rowLayout": "wide_row",
                "bandMode": "single_row",
                "bandPrefixes": ["l", "p", "u"],
                "wideCountField": "point_count",
                "wideKeyFields": ["unit_id", "biz_date"],
                "wideLabelFields": ["unit_name"],
                "displayMode": "line",
            },
        ),
        _w(
            "xb_band_multi", "ts_curve", "多行同对象配对包络带 (3行: 下限/实际值/上限 · v1..v24)", 16, 362, 740, 256,
            dc={"datasetCode": "energy_band_multi_wide"},
            st={
                "rowLayout": "wide_row",
                "widePointPrefix": "v",
                "bandMode": "multi_row",
                "bandTypeField": "curve_type",
                "wideCountField": "point_count",
                "wideKeyFields": ["station_id", "biz_date", "curve_type"],
                "wideLabelFields": ["station_name", "curve_type"],
                "displayMode": "line",
            },
        ),
        _w(
            "xb_tbl_xy", "table", "柴发油耗成对横表原始点列 (含 point_count 边界)", 768, 362, 496, 256,
            dc={"datasetCode": "diesel_fuel_xy_wide", "columns": ["unit_name", "rated_kw", "point_count", "p1", "o1", "p6", "o6", "p10", "o10"]},
        ),
        _w(
            "xb_status", "ctrl_status_bar", "特性曲线与包络带状态栏", 16, 626, 1248, 34,
            st={"leftText": "XY 特性曲线 + 双形态包络带就绪", "centerText": "越限点自动标红告警 · 支持拖拽写回对应列/行", "rightText": "100% 离线 ECharts & Canvas", "showClock": True},
        ),
    ]
    widgets[2]["editConfig"] = {
        "enabled": True,
        "scope": "all",
        "tableName": "energy_band_single_row_24",
        "pkField": "unit_id,biz_date",
    }
    widgets[3]["editConfig"] = {
        "enabled": True,
        "scope": "all",
        "tableName": "energy_band_multi_row_24",
        "pkField": "station_id,biz_date,curve_type",
    }
    return {"width": 1280, "height": 672, "theme": "deep_blue", "vars": {}, "widgets": widgets, "interactions": []}


def _build_gen_office_charts_wall() -> dict[str, Any]:
    """案例 9（general）：Excel/WPS 补缺 9 款三端共享高颜值图表 + 共享矢量形状全览舱。"""
    widgets = [
        _w(
            "of_title", "title", "Office / WPS 高颜值可视化图表与共享矢量形状全览舱", 16, 10, 1248, 44,
            st={"text": "Office / WPS 高颜值可视化图表与共享矢量形状全览舱", "subtitle": "直方帕累托 · 堆叠百分比柱 · 水平双向对比条 · 堆叠面积 · 嵌套双环 · 玉玦图 · 哑铃差值 · 思维导图 · 动态排位 · 151种共享形状", "align": "left"},
        ),
        _w("of_pareto", "ec_histogram_pareto", "区域营收帕累托分析 (80/20法则)", 16, 62, 408, 220, dc={"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}),
        _w("of_stack_bar", "ec_stacked_bar", "月度指标堆叠柱图", 436, 62, 408, 220, dc={"datasetCode": "kpi_monthly", "xField": "month"}),
        _w("of_hbar", "ec_hbar", "区域业绩水平双向对比条", 856, 62, 408, 220, dc={"datasetCode": "region_summary", "xField": "region"}),
        _w("of_area_stack", "ec_area_stack", "月度营收堆叠面积演进", 16, 292, 408, 220, dc={"datasetCode": "kpi_monthly", "xField": "month"}),
        _w("of_nested_pie", "ec_nested_pie", "大区与品类嵌套双环对比", 436, 292, 408, 220, dc={"datasetCode": "sales", "xField": "region", "yField": "amount"}),
        _w("of_radial_bar", "ec_radial_bar", "区域贡献极坐标玉玦图", 856, 292, 408, 220, dc={"datasetCode": "region_summary", "xField": "region", "yField": "total_amount"}),
        _w("of_dumbbell", "ec_dumbbell", "月度目标与实际哑铃差值图", 16, 522, 408, 220, dc={"datasetCode": "kpi_monthly", "xField": "month"}),
        _w("of_mindmap", "ec_mindmap", "销售大区品类思维导图组织树", 436, 522, 408, 220, dc={"datasetCode": "sales", "xField": "region", "yField": "amount"}),
        _w("of_race_bar", "ec_race_bar", "区域业绩动态排位竞速图", 856, 522, 408, 220, dc={"datasetCode": "sales", "xField": "region", "yField": "amount"}),
        _w("of_shp_star", "shape", "五角星徽标", 1188, 14, 34, 34, st={"shapeType": "star5", "bg": "rgba(250,204,21,0.22)", "borderColor": "#FACC15", "borderWidth": 2}),
        _w("of_shp_arrow", "shape", "右箭头标注", 1226, 16, 38, 30, st={"shapeType": "arrow_right", "bg": "rgba(56,189,248,0.2)", "borderColor": "#38BDF8", "borderWidth": 2}),
    ]
    return {"width": 1280, "height": 756, "theme": "deep_blue", "vars": {}, "widgets": widgets, "interactions": []}


def _build_qt_multipage_dialog_demo() -> dict[str, Any]:
    """案例 10（general）：类 Qt 多页切换互调、同页多按钮多弹窗与确认/取消结果分支示范台（v24.9）。"""
    page1_widgets = [
        _w("mp_title", "title", "类 Qt 多页互调与多弹窗确认/取消分支示范台", 16, 10, 776, 42, st={"text": "类 Qt 多页互调与多弹窗确认/取消分支示范台", "subtitle": "多子页无损保态 · 跨页调用传参 · 同页多按钮多弹窗 · 确认/取消/附加按钮结果分流", "align": "left"}),
        _w("mp_nav", "page_nav", "多子页导航", 804, 12, 460, 38, st={"align": "right"}),
        # 顶部交互动作入口：4 个不同按钮，分别对应 2 个页面内 QDialog、1 个高危双分支 QMessageBox、1 个跨页传参跳转
        _w("btn_open_dispatch", "ctrl_button", "① 参数下发弹窗", 16, 60, 210, 38, st={"text": "① 打开参数下发弹窗", "variant": "primary"}),
        _w("btn_open_approve", "ctrl_button", "② 快速审批弹窗", 236, 60, 210, 38, st={"text": "② 打开快速审批弹窗", "variant": "default"}),
        _w("btn_estop_branch", "ctrl_button", "③ 紧急停机(确认/取消双分支)", 456, 60, 252, 38, st={"text": "③ 紧急停机 (确认/取消双分支)", "variant": "danger"}),
        _w("btn_goto_detail", "ctrl_button", "④ 跨页传参进详情", 718, 60, 220, 38, st={"text": "④ 跨页传参 → 任务详情", "variant": "default"}),
        _w("mp_sel_unit", "ctrl_select", "当前操作机组", 948, 60, 316, 38, st={"label": "操作机组", "options": [{"label": "#1 燃气机组", "value": "#1 燃气机组"}, {"label": "#2 燃气机组", "value": "#2 燃气机组"}, {"label": "#3 储能逆变器", "value": "#3 储能逆变器"}, {"label": "#4 风电变流器", "value": "#4 风电变流器"}], "defaultValue": "#1 燃气机组"}),
        # 左侧状态与跨页回传回显面板（含零连线 bindVar 双向同步与全局跨屏变量示例）
        _w("mp_lcd_mw", "ctrl_lcd", "当前设定出力", 16, 108, 224, 90, st={"valueMode": "signal", "bindVar": "target_mw", "bindMode": "read", "defaultValue": 220, "decimals": 1, "unit": "MW", "color": "#22D3EE"}),
        _w("mp_led_emg", "ctrl_led", "应急联动状态", 250, 108, 174, 90, st={"label": "系统安全状态", "status": "ok"}),
        _w("mp_lbl_decision", "ctrl_label", "最近弹窗决策", 16, 208, 408, 56, st={"label": "最近弹窗决策", "text": "{{vars.last_decision}}", "align": "left"}),
        _w("mp_lbl_approve", "ctrl_label", "工单审批结果", 16, 272, 408, 56, st={"label": "工单审批结果", "text": "{{vars.approve_status}}", "align": "left"}),
        _w("mp_lbl_return", "ctrl_label", "子页回传回执", 16, 336, 408, 56, st={"label": "子页回传回执", "bindVar": "return_note", "bindMode": "read", "text": "{{vars.return_note}}", "align": "left"}),
        _w("mp_slider_mw", "ctrl_slider", "出力双向内存滑块", 16, 402, 408, 54, st={"label": "双向绑定 target_mw (MW)", "bindVar": "target_mw", "bindMode": "two_way", "min": 50, "max": 400, "step": 10, "defaultValue": 220, "unit": "MW"}),
        _w("mp_btn_inc_mw", "ctrl_button", "出力 +10 MW", 16, 466, 198, 38, st={"text": "＋ 内存步进 +10 MW (inc)", "variant": "default"}),
        _w("mp_btn_reset_vars", "ctrl_button", "重置本屏变量", 226, 466, 198, 38, st={"text": "↺ 重置内存变量初值", "variant": "default"}),
        _w("mp_inp_shift", "ctrl_input", "全局值班班组", 16, 514, 408, 44, st={"label": "🌐 全局变量", "bindVar": "global.operator_shift", "bindMode": "two_way", "defaultValue": "早班·调度A组", "placeholder": "跨大屏共享内存变量 global.operator_shift"}),
        _w("mp_lbl_shift_echo", "ctrl_label", "全局变量回显", 16, 568, 408, 64, st={"label": "跨大屏全局共享变量 (global.operator_shift)", "text": "{{global.operator_shift}} · 超过 320MW 自动越限告警", "align": "left"}),
        # 中央运行台账表格
        _w("mp_tbl", "table", "机组实时监测台账", 436, 108, 464, 524, dc={"datasetCode": "energy_power_rt", "columns": ["station_name", "region", "active_mw", "load_rate_pct", "status"]}),
        # 右侧共享审计终端（接收本页弹窗确认/取消及第 2 页静默回写）
        _w("mp_log", "ctrl_log", "跨页交互与弹窗结果审计日志", 912, 108, 352, 524, st={"maxLines": 100}),
        _w("mp_status", "ctrl_status_bar", "总控状态栏", 16, 642, 1248, 34, st={"leftText": "第 1/3 页 · 总控台", "centerText": "机组: {{vars.target_unit}} | 定值: {{vars.target_mw}} MW | 模式: {{vars.dispatch_mode}} | 审批: {{vars.approve_status}}", "rightText": "支持 Esc 逐层关闭弹窗", "showClock": True}),
        # 页面内弹窗 1：参数下发弹窗（确认时收集子表单并跨页调用第 2 页；取消时留在总控台记录取消日志）
        _w("dlg_dispatch", "ctrl_dialog", "① 机组出力参数下发弹窗", 360, 140, 480, 290, st={"width": 480, "height": 290, "showFooter": True, "okText": "确认下发并跳详情", "cancelText": "取消下发", "okDanger": False, "closeOnMask": True, "extraButtons": []}, z=20),
        _w("dlg_d_mw", "ctrl_spinbox", "目标有功出力", 16, 14, 444, 42, parent_id="dlg_dispatch", st={"label": "目标出力 (MW)", "min": 50, "max": 400, "step": 10, "defaultValue": 260, "unit": "MW"}),
        _w("dlg_d_mode", "ctrl_select", "调度控制模式", 16, 68, 444, 42, parent_id="dlg_dispatch", st={"label": "调度模式", "options": [{"label": "自动调频", "value": "自动调频"}, {"label": "经济最优", "value": "经济最优"}, {"label": "削峰填谷", "value": "削峰填谷"}], "defaultValue": "经济最优"}),
        _w("dlg_d_note", "ctrl_input", "下发说明", 16, 122, 444, 42, parent_id="dlg_dispatch", st={"label": "执行备注", "defaultValue": "常规负荷修正", "placeholder": "输入下发备注"}),
        # 页面内弹窗 2：快速审批弹窗（含确认/取消/附加按钮「暂存草稿」三路分流）
        _w("dlg_approve", "ctrl_dialog", "② 调度工单快速审批弹窗", 400, 160, 480, 260, st={"width": 480, "height": 260, "showFooter": True, "okText": "批准通过", "cancelText": "驳回工单", "okDanger": False, "closeOnMask": True, "extraButtons": [{"key": "draft", "label": "暂存草稿"}]}, z=21),
        _w("dlg_a_reviewer", "ctrl_select", "审批责任人", 16, 16, 444, 42, parent_id="dlg_approve", st={"label": "审批人", "options": [{"label": "值长·张工", "value": "值长·张工"}, {"label": "总调·李工", "value": "总调·李工"}, {"label": "安监·王工", "value": "安监·王工"}], "defaultValue": "值长·张工"}),
        _w("dlg_a_comment", "ctrl_input", "审批意见", 16, 72, 444, 42, parent_id="dlg_approve", st={"label": "审批意见", "defaultValue": "核对潮流裕度满足要求", "placeholder": "输入审批意见"}),
    ]

    page2_widgets = [
        _w("p2_title", "title", "子页 2 · 调度任务详情与跨页回传", 16, 10, 776, 42, st={"text": "子页 2 · 调度任务详情与跨页回传", "subtitle": "自动接收第 1 页弹窗传参 · 支持静默回写第 1 页日志或携带回执返回上一页", "align": "left"}),
        _w("p2_nav", "page_nav", "多子页导航", 804, 12, 460, 38, st={"align": "right"}),
        _w("p2_btn_back", "ctrl_button", "← 回传结果并返回上一页", 16, 60, 250, 38, st={"text": "← 回传结果并返回上一页", "variant": "primary"}),
        _w("p2_btn_silent_log", "ctrl_button", "静默回写第 1 页日志", 278, 60, 230, 38, st={"text": "✎ 静默回写第 1 页日志", "variant": "default"}),
        _w("p2_btn_call_emg", "ctrl_button", "跨页直调第 3 页应急弹窗", 520, 60, 260, 38, st={"text": "⚡ 跨页直调第 3 页应急弹窗", "variant": "danger"}),
        _w("p2_inp_reply", "ctrl_input", "现场执行回执", 792, 60, 472, 38, st={"label": "回执备注", "bindVar": "return_note", "bindMode": "two_way", "defaultValue": "现场复核完毕，出力已平稳到位", "placeholder": "双向绑定内存变量 return_note"}),
        _w("p2_lbl_cmd", "ctrl_label", "跨页指令接收区", 16, 110, 616, 72, st={"label": "来自第 1 页的指令", "text": "等待总控台下发指令...", "align": "left"}),
        _w("p2_lbl_ctx", "ctrl_label", "共享上下文参数", 644, 110, 620, 72, st={"label": "跨页/全局共享内存变量", "text": "机组: {{vars.target_unit}} | 出力: {{vars.target_mw}} MW | 班组: {{global.operator_shift}}", "align": "left"}),
        _w("p2_curve", "ts_curve", "机组实时有功负荷跟踪曲线", 16, 194, 1248, 436, dc={"datasetCode": "ts_curve_power", "xField": "ts_time", "yField": "load_mw"}, st={"granularity": "day", "displayMode": "area", "frame": "tech"}),
        _w("p2_status", "ctrl_status_bar", "详情页状态栏", 16, 642, 1248, 34, st={"leftText": "第 2/3 页 · 任务详情", "centerText": "最近决策: {{vars.last_decision}} | 应急等级: {{vars.emergency_level}}", "rightText": "点击返回栈回退第 1 页并自动带回参数", "showClock": True}),
    ]

    page3_widgets = [
        _w("p3_title", "title", "子页 3 · 应急处置与跨页联动回执", 16, 10, 776, 42, st={"text": "子页 3 · 应急处置与跨页联动回执", "subtitle": "可由第 1 页高危确认分支或第 2 页跨页调用自动直达并弹出应急处置弹窗", "align": "left"}),
        _w("p3_nav", "page_nav", "多子页导航", 804, 12, 460, 38, st={"align": "right"}),
        _w("p3_btn_open_emg", "ctrl_button", "打开应急处置弹窗", 16, 60, 230, 38, st={"text": "打开应急处置清单弹窗", "variant": "danger"}),
        _w("p3_btn_back", "ctrl_button", "← 返回上一页", 258, 60, 210, 38, st={"text": "← 返回上一页 (page_back)", "variant": "primary"}),
        _w("p3_lbl_state", "ctrl_label", "应急态势摘要", 16, 110, 1248, 72, st={"label": "当前应急态势", "text": "应急等级: {{vars.emergency_level}} | 触发机组: {{vars.target_unit}} | 最近决策: {{vars.last_decision}}", "align": "left"}),
        _w("p3_log", "ctrl_log", "应急处置操作日志", 16, 194, 1248, 436, st={"maxLines": 100}),
        _w("p3_status", "ctrl_status_bar", "应急页状态栏", 16, 642, 1248, 34, st={"leftText": "第 3/3 页 · 应急处置", "centerText": "应急等级: {{vars.emergency_level}} | 机组: {{vars.target_unit}}", "rightText": "弹窗确认隔离 / 取消解除警报返回", "showClock": True}),
        # 页面内弹窗 3：应急处置弹窗（高危确认样式，点击取消则解除警报并自动返回上一页）
        _w("dlg_emergency", "ctrl_dialog", "③ 应急停机处置清单弹窗", 380, 160, 500, 240, st={"width": 500, "height": 240, "showFooter": True, "okText": "确认执行隔离", "cancelText": "解除警报并返回", "okDanger": True, "closeOnMask": False, "extraButtons": []}, z=22),
        _w("dlg_e_plan", "ctrl_select", "应急隔离方案", 16, 20, 464, 44, parent_id="dlg_emergency", st={"label": "隔离方案", "options": [{"label": "方案A：软停机并切备用母线", "value": "方案A：软停机并切备用母线"}, {"label": "方案B：快速解列并启动储能顶峰", "value": "方案B：快速解列并启动储能顶峰"}], "defaultValue": "方案A：软停机并切备用母线"}),
        _w("dlg_e_note", "ctrl_input", "应急指挥记录", 16, 78, 464, 42, parent_id="dlg_emergency", st={"label": "处置说明", "defaultValue": "已核对备用电源并通知值班员", "placeholder": "输入处置记录"}),
    ]

    interactions = [
        # --- 第 1 页：机组选择与多按钮打开不同弹窗 ---
        {"id": "ix_mp_u1", "sourceId": "mp_sel_unit", "signal": "onChange", "slot": "set_var", "targetId": "", "params": {"varName": "target_unit", "value": "{{event.value}}"}},
        {"id": "ix_mp_u2", "sourceId": "mp_sel_unit", "signal": "onChange", "slot": "append_log", "targetId": "mp_log", "params": {"text": "切换操作对象 -> {{event.value}}"}},
        {"id": "ix_mp_d1", "sourceId": "btn_open_dispatch", "signal": "onClick", "slot": "open_dialog", "targetId": "dlg_dispatch", "params": {"dialogParams": {"last_decision": "正在填写参数下发弹窗"}}},
        {"id": "ix_mp_d2", "sourceId": "btn_open_approve", "signal": "onClick", "slot": "open_dialog", "targetId": "dlg_approve", "params": {"dialogParams": {"last_decision": "正在审批工单弹窗"}}},
        # 按钮 3：高危确认/取消双分支弹窗（confirm_branch）
        {
            "id": "ix_mp_cb1",
            "sourceId": "btn_estop_branch",
            "signal": "onClick",
            "slot": "confirm_branch",
            "targetId": "",
            "params": {
                "level": "danger",
                "title": "确认启动紧急停机预案？",
                "message": "当前机组：{{vars.target_unit}}\n· 点击【确认停机】将置红告警灯、跨页跳转第 3 页并自动弹出应急处置清单；\n· 点击【取消保留】将留在总控台并记录安全取消日志。",
                "okText": "确认停机",
                "cancelText": "取消保留",
                "resultVar": "last_decision",
                "logTargetId": "mp_log",
                "onConfirm": [
                    {"slot": "set_var", "targetId": "", "params": {"varName": "emergency_level", "value": "一级应急"}},
                    {"slot": "set_widget_value", "targetId": "mp_led_emg", "params": {"value": "danger"}},
                    {"slot": "call_page", "targetId": "", "params": {"pageIndex": 2, "switchToPage": True, "action": "open_dialog", "targetWidgetId": "dlg_emergency", "pageParams": {"emergency_level": "一级应急", "last_decision": "已确认启动紧急停机"}}},
                ],
                "onCancel": [
                    {"slot": "set_var", "targetId": "", "params": {"varName": "emergency_level", "value": "正常运行"}},
                    {"slot": "set_widget_value", "targetId": "mp_led_emg", "params": {"value": "ok"}},
                    {"slot": "append_log", "targetId": "mp_log", "params": {"text": "[安全取消] 已取消 {{vars.target_unit}} 停机操作，维持正常调度"}},
                ],
            },
        },
        # 按钮 4：带参直接切到第 2 页
        {"id": "ix_mp_g2", "sourceId": "btn_goto_detail", "signal": "onClick", "slot": "switch_screen_page", "targetId": "", "params": {"pageIndex": 1, "pushHistory": True, "pageParams": {"target_unit": "{{mp_sel_unit.value}}", "last_decision": "总控台直接进入详情页"}}},
        # --- 弹窗 1（dlg_dispatch）：确认 vs 取消分流 ---
        {"id": "ix_d1_ok1", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "target_mw", "value": "{{event.form.dlg_d_mw}}"}},
        {"id": "ix_d1_ok2", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "dispatch_mode", "value": "{{event.form.dlg_d_mode}}"}},
        {"id": "ix_d1_ok3", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "已确认下发 {{event.form.dlg_d_mw}} MW ({{event.form.dlg_d_mode}})"}},
        {"id": "ix_d1_ok4", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "set_widget_value", "targetId": "mp_lcd_mw", "params": {"value": "{{event.form.dlg_d_mw}}"}},
        {"id": "ix_d1_ok5", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "append_log", "targetId": "mp_log", "params": {"text": "[弹窗1·确认] {{vars.target_unit}} 下发 {{event.form.dlg_d_mw}} MW · {{event.form.dlg_d_mode}} · {{event.form.dlg_d_note}}"}},
        {"id": "ix_d1_ok6", "sourceId": "dlg_dispatch", "signal": "onAccept", "slot": "call_page", "targetId": "", "params": {"pageIndex": 1, "switchToPage": True, "action": "set_widget_value", "targetWidgetId": "p2_lbl_cmd", "value": "收到总控指令：{{vars.target_unit}} → {{event.form.dlg_d_mw}} MW ({{event.form.dlg_d_mode}}) · {{event.form.dlg_d_note}}", "pageParams": {"target_mw": "{{event.form.dlg_d_mw}}", "dispatch_mode": "{{event.form.dlg_d_mode}}"}}},
        {"id": "ix_d1_no1", "sourceId": "dlg_dispatch", "signal": "onReject", "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "已取消参数下发"}},
        {"id": "ix_d1_no2", "sourceId": "dlg_dispatch", "signal": "onReject", "slot": "append_log", "targetId": "mp_log", "params": {"text": "[弹窗1·取消] 操作员取消参数下发，保留原定值 {{vars.target_mw}} MW"}},
        # --- 弹窗 2（dlg_approve）：确认 / 取消 / 附加按钮「暂存草稿」三路分流 ---
        {"id": "ix_d2_ok1", "sourceId": "dlg_approve", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "approve_status", "value": "已批准 · {{event.form.dlg_a_reviewer}}"}},
        {"id": "ix_d2_ok2", "sourceId": "dlg_approve", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "工单已批准通过"}},
        {"id": "ix_d2_ok3", "sourceId": "dlg_approve", "signal": "onAccept", "slot": "append_log", "targetId": "mp_log", "params": {"text": "[弹窗2·批准] {{event.form.dlg_a_reviewer}} 批准通过：{{event.form.dlg_a_comment}}"}},
        {"id": "ix_d2_no1", "sourceId": "dlg_approve", "signal": "onReject", "slot": "set_var", "targetId": "", "params": {"varName": "approve_status", "value": "已驳回"}},
        {"id": "ix_d2_no2", "sourceId": "dlg_approve", "signal": "onReject", "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "工单已驳回"}},
        {"id": "ix_d2_no3", "sourceId": "dlg_approve", "signal": "onReject", "slot": "append_log", "targetId": "mp_log", "params": {"text": "[弹窗2·驳回] 审批未通过，工单已驳回"}},
        {"id": "ix_d2_ex1", "sourceId": "dlg_approve", "signal": "onActionButton", "condition": {"left": "{{event.buttonKey}}", "op": "eq", "right": "draft"}, "slot": "set_var", "targetId": "", "params": {"varName": "approve_status", "value": "草稿已暂存"}},
        {"id": "ix_d2_ex2", "sourceId": "dlg_approve", "signal": "onActionButton", "condition": {"left": "{{event.buttonKey}}", "op": "eq", "right": "draft"}, "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "已暂存审批草稿"}},
        {"id": "ix_d2_ex3", "sourceId": "dlg_approve", "signal": "onActionButton", "condition": {"left": "{{event.buttonKey}}", "op": "eq", "right": "draft"}, "slot": "append_log", "targetId": "mp_log", "params": {"text": "[弹窗2·暂存草稿] {{event.form.dlg_a_reviewer}} 已暂存意见：{{event.form.dlg_a_comment}}"}},
        {"id": "ix_d2_ex4", "sourceId": "dlg_approve", "signal": "onActionButton", "condition": {"left": "{{event.buttonKey}}", "op": "eq", "right": "draft"}, "slot": "close_dialog", "targetId": "dlg_approve", "params": {"result": "close"}},
        # --- 第 2 页：返回上一页带回参数 / 静默跨页写第 1 页 / 跨页直调第 3 页弹窗 ---
        {"id": "ix_p2_b1", "sourceId": "p2_btn_back", "signal": "onClick", "slot": "page_back", "targetId": "", "params": {"fallbackPageIndex": 0, "returnParams": {"return_note": "{{p2_inp_reply.value}}", "last_decision": "详情页已回传：{{p2_inp_reply.value}}"}}},
        {"id": "ix_p2_s1", "sourceId": "p2_btn_silent_log", "signal": "onClick", "slot": "call_page", "targetId": "", "params": {"pageIndex": 0, "switchToPage": False, "action": "append_log", "targetWidgetId": "mp_log", "value": "[子页2静默回写] {{vars.target_unit}} 回执：{{p2_inp_reply.value}}", "pageParams": {"return_note": "{{p2_inp_reply.value}}"}}},
        {"id": "ix_p2_s2", "sourceId": "p2_btn_silent_log", "signal": "onClick", "slot": "send_web_message", "targetId": "", "params": {"channel": "toast", "title": "跨页静默回写", "content": "已静默回写第 1 页日志与回执变量"}},
        {"id": "ix_p2_e1", "sourceId": "p2_btn_call_emg", "signal": "onClick", "slot": "call_page", "targetId": "", "params": {"pageIndex": 2, "switchToPage": True, "action": "open_dialog", "targetWidgetId": "dlg_emergency", "pageParams": {"emergency_level": "详情页发起核查", "last_decision": "由详情页直调应急弹窗"}}},
        # --- 第 3 页：应急弹窗与确认/取消分流 ---
        {"id": "ix_p3_o1", "sourceId": "p3_btn_open_emg", "signal": "onClick", "slot": "open_dialog", "targetId": "dlg_emergency", "params": {}},
        {"id": "ix_p3_b1", "sourceId": "p3_btn_back", "signal": "onClick", "slot": "page_back", "targetId": "", "params": {"fallbackPageIndex": 0, "returnParams": {"last_decision": "已从应急处置页返回"}}},
        {"id": "ix_d3_ok1", "sourceId": "dlg_emergency", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "emergency_level", "value": "已执行隔离"}},
        {"id": "ix_d3_ok2", "sourceId": "dlg_emergency", "signal": "onAccept", "slot": "set_var", "targetId": "", "params": {"varName": "last_decision", "value": "应急隔离已确认：{{event.form.dlg_e_plan}}"}},
        {"id": "ix_d3_ok3", "sourceId": "dlg_emergency", "signal": "onAccept", "slot": "append_log", "targetId": "p3_log", "params": {"text": "[应急确认] {{vars.target_unit}} 执行 {{event.form.dlg_e_plan}} · {{event.form.dlg_e_note}}"}},
        {"id": "ix_d3_no1", "sourceId": "dlg_emergency", "signal": "onReject", "slot": "set_var", "targetId": "", "params": {"varName": "emergency_level", "value": "已解除警报"}},
        {"id": "ix_d3_no2", "sourceId": "dlg_emergency", "signal": "onReject", "slot": "append_log", "targetId": "p3_log", "params": {"text": "[应急解除] 解除 {{vars.target_unit}} 警报并返回上一页"}},
        {"id": "ix_d3_no3", "sourceId": "dlg_emergency", "signal": "onReject", "slot": "page_back", "targetId": "", "params": {"fallbackPageIndex": 0, "returnParams": {"emergency_level": "已解除警报", "return_note": "应急警报已解除", "last_decision": "已解除警报并返回总控"}}},
        # --- 内存变量运算与响应式变量变更监听 (__var__ · onVarChange) ---
        {"id": "ix_mv_inc", "sourceId": "mp_btn_inc_mw", "signal": "onClick", "slot": "set_var", "targetId": "", "params": {"varName": "target_mw", "op": "inc", "value": "10"}},
        {"id": "ix_mv_rst", "sourceId": "mp_btn_reset_vars", "signal": "onClick", "slot": "reset_vars", "targetId": "", "params": {"includeGlobal": False}},
        {"id": "ix_mv_w1", "sourceId": "__var__", "signal": "onVarChange", "condition": {"left": "{{event.value}}", "op": "gt", "right": "320"}, "slot": "set_widget_value", "targetId": "mp_led_emg", "params": {"watchVar": "target_mw", "value": "warn"}},
        {"id": "ix_mv_w2", "sourceId": "__var__", "signal": "onVarChange", "condition": {"left": "{{event.value}}", "op": "gt", "right": "320"}, "slot": "append_log", "targetId": "mp_log", "params": {"watchVar": "target_mw", "text": "[变量监听·越限] target_mw={{event.value}} MW 超过 320 MW 预警阈值", "level": "warn"}},
        {"id": "ix_mv_w3", "sourceId": "__var__", "signal": "onVarChange", "condition": {"left": "{{event.value}}", "op": "lte", "right": "320"}, "slot": "set_widget_value", "targetId": "mp_led_emg", "params": {"watchVar": "target_mw", "value": "ok"}},
    ]

    return {
        "canvas": {"width": 1280, "height": 692, "theme": "deep_blue"},
        "width": 1280,
        "height": 692,
        "theme": "deep_blue",
        "vars": {
            "target_unit": "#1 燃气机组",
            "target_mw": 220,
            "dispatch_mode": "自动调频",
            "last_decision": "待操作",
            "approve_status": "待审批",
            "emergency_level": "正常运行",
            "return_note": "暂无回传",
        },
        "varSchema": [
            {"name": "target_unit", "type": "string", "scope": "screen", "defaultValue": "#1 燃气机组", "persist": False},
            {"name": "target_mw", "type": "number", "scope": "screen", "defaultValue": 220, "persist": False},
            {"name": "dispatch_mode", "type": "string", "scope": "screen", "defaultValue": "自动调频", "persist": False},
            {"name": "last_decision", "type": "string", "scope": "screen", "defaultValue": "待操作", "persist": False},
            {"name": "approve_status", "type": "string", "scope": "screen", "defaultValue": "待审批", "persist": False},
            {"name": "emergency_level", "type": "string", "scope": "screen", "defaultValue": "正常运行", "persist": False},
            {"name": "return_note", "type": "string", "scope": "screen", "defaultValue": "暂无回传", "persist": False},
            {"name": "operator_shift", "type": "string", "scope": "global", "defaultValue": "早班·调度A组", "persist": True},
        ],
        "pages": [
            {"id": "pg_main", "name": "1.总控与多弹窗", "widgets": page1_widgets},
            {"id": "pg_detail", "name": "2.任务详情与回传", "widgets": page2_widgets},
            {"id": "pg_emergency", "name": "3.应急处置与回执", "widgets": page3_widgets},
        ],
        "widgets": page1_widgets,
        "interactions": interactions,
    }


def seed_v21_qt_pro_screens(conn: Any, ts: str) -> None:
    """幂等写入 v21.0 + v21.1 + v21.2 + v21.3 共 9 套实战大屏。"""
    ver_row = conn.execute(
        "SELECT value_json FROM system_settings WHERE key = 'v21_qt_suite_seed_ver'"
    ).fetchone()
    if ver_row and ver_row["value_json"] == V21_QT_SUITE_SEED_VER:
        return

    _seed_wide_row_curve_tables(conn, ts)

    specs = [
        ("bi_v21_pg_scada_workbench", "电力调度 SCADA 专业调控工作台", "power_grid", "Qt专业调控台", "多列属性树表、旋转刻度旋钮、双滑块区间条、分割菜单按钮、可停靠面板与状态机安全联锁", _build_pg_scada_workbench()),
        ("bi_v21_mg_wizard_console", "风光储并网操作向导与排班台", "microgrid", "Qt专业调控台", "三步向导校验、双列穿梭框选机组、月历排班面板与手风琴参数抽屉", _build_mg_wizard_console()),
        ("bi_v21_zc_mdi_monitor", "零碳园区多机组 MDI 并排监视与参数台", "zero_carbon", "Qt专业调控台", "多子窗工作区平铺/层叠切换、属性键值表行内改参、分割菜单与双滑块过滤", _build_zc_mdi_monitor()),
        ("bi_v21_gen_qt_showcase", "Qt 专业交互控件与工程机制全功能示范台", "general", "Qt专业调控台", "一站演示 P0+P1+P2 全部 12 种新 Qt 控件、状态机联锁、动作中心快捷键与本地代理筛选", _build_gen_qt_showcase()),
        ("bi_v21_ce_3d_digital_twin", "城市能源 3D 立体态势与拓扑排程舱", "city_energy", "开源3D与专业引擎", "Apache ECharts-GL 3D 地球/3D柱/3D曲面/3D散点、Cytoscape 交互拓扑与 uPlot 高频示波", _build_ce_3d_digital_twin()),
        ("bi_v21_gen_viz_pro_gallery", "商业分析与工程排程可视化全览舱", "general", "开源3D与专业引擎", "瀑布增减图、年度日历热力图、目标子弹图、交互甘特排程、多轨事件时间轴与 Mermaid 架构图", _build_gen_viz_pro_gallery()),
        ("bi_v21_pg_wide_curve_96", "电力 96 点与月-日横表曲线交互修正台", "power_grid", "横表曲线与写回", "原生行转曲线(v1..v96/val1..val24/d1..d31)、point_count 4级有效点数优先、月-日28/29/30/31天断点自适应与复合键单条SQL原子写回", _build_pg_wide_curve_96()),
        ("bi_v21_mg_xy_band_studio", "柴发 XY 油耗特性与双形态曲线包络带分析台", "microgrid", "横表曲线与写回", "成对横表 XY 特性曲线(p1,o1..p12,o12)、单行三元组(l,p,u)与多行同对象(下限/实际值/上限)曲线包络带及越限告警", _build_mg_xy_band_studio()),
        ("bi_v21_gen_office_charts_wall", "Office / WPS 高颜值可视化图表与共享形状全览舱", "general", "开源3D与专业引擎", "直方帕累托、堆叠百分比柱、水平双向对比条、堆叠面积、子母嵌套双环、极坐标玉玦、哑铃差值、思维导图、动态排位与151种三端共享矢量形状", _build_gen_office_charts_wall()),
        ("bi_v24_qt_multipage_dialog_demo", "类 Qt 多页互调与多弹窗确认/取消分支示范台", "general", "Qt专业调控台", "3 子页无损保态切换与跨页互调(switch_screen_page/page_back/call_page)、同页多按钮多弹窗(QDialog)及确认/取消/附加按钮结果分支(confirm_branch)", _build_qt_multipage_dialog_demo()),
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
        "INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES ('v21_qt_suite_seed_ver', ?, ?)",
        (V21_QT_SUITE_SEED_VER, ts),
    )
