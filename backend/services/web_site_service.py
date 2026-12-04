"""v22.1 Web 场景建站与一键打包发布服务（与 sheet / screen / doc 并列第四大创作与交付引擎）。

v22.1 深度增强：
- 12 套专业主题皮肤 + 12 套布局壳层模板 + 10 套科技底图预设 + 10 套行业 Logo SVG 预设；
- 覆盖平台全部 14 大应用场景的专属建站预设模板（三语标题、推荐皮肤/布局/底图/Logo/页脚）与 6 套不同风格开箱示范站；
- 支持 Design Tokens 自由配色/字体/圆角覆盖、顶部公告跑马灯、底部版权页脚、访问口令门禁页、展厅自动轮播、全局定时刷新、快捷键翻页、目录节点角标/参数透传与站点一键克隆；
- 支持 `/site/{site_code}` 实时在线运行与 `site_{code}.zip` 一键独立部署打包下载。
"""

from __future__ import annotations

import copy
import html
import io
import json
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.db import get_meta_conn, get_uploads_dir


def _now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


WEB_THEME_PRESETS: list[dict[str, Any]] = [
    {"id": "scada_navy", "name": "深空蓝调度舱", "en": "SCADA Navy", "ru": "Тёмно-синий SCADA", "dark": True, "preview": ["#071226", "#0D1E3A", "#38BDF8"],
     "vars": {"--ws-bg": "#071226", "--ws-surface": "rgba(13, 30, 58, 0.88)", "--ws-header": "rgba(9, 22, 46, 0.94)", "--ws-border": "rgba(56, 189, 248, 0.24)", "--ws-accent": "#38BDF8", "--ws-accent2": "#0EA5E9", "--ws-text": "#E2E8F0", "--ws-muted": "#94A3B8"}},
    {"id": "cyber_cyan", "name": "赛博青指挥屏", "en": "Cyber Cyan", "ru": "Кибер-бирюзовый", "dark": True, "preview": ["#04151F", "#082534", "#22D3EE"],
     "vars": {"--ws-bg": "#04151F", "--ws-surface": "rgba(8, 37, 52, 0.86)", "--ws-header": "rgba(4, 24, 36, 0.94)", "--ws-border": "rgba(34, 211, 238, 0.30)", "--ws-accent": "#22D3EE", "--ws-accent2": "#06B6D4", "--ws-text": "#ECFEFF", "--ws-muted": "#7DD3FC"}},
    {"id": "emerald_carbon", "name": "零碳翠绿政务", "en": "Emerald Carbon", "ru": "Изумрудный эко", "dark": True, "preview": ["#051B16", "#0A2E25", "#10B981"],
     "vars": {"--ws-bg": "#051B16", "--ws-surface": "rgba(10, 46, 37, 0.88)", "--ws-header": "rgba(5, 32, 26, 0.95)", "--ws-border": "rgba(16, 185, 129, 0.28)", "--ws-accent": "#10B981", "--ws-accent2": "#34D399", "--ws-text": "#ECFDF5", "--ws-muted": "#6EE7B7"}},
    {"id": "enterprise_light", "name": "极简浅白办公", "en": "Enterprise Light", "ru": "Светлый офис", "dark": False, "preview": ["#F8FAFC", "#FFFFFF", "#2563EB"],
     "vars": {"--ws-bg": "#F1F5F9", "--ws-surface": "rgba(255, 255, 255, 0.96)", "--ws-header": "rgba(255, 255, 255, 0.98)", "--ws-border": "rgba(15, 23, 42, 0.12)", "--ws-accent": "#2563EB", "--ws-accent2": "#1D4ED8", "--ws-text": "#0F172A", "--ws-muted": "#64748B"}},
    {"id": "slate_obsidian", "name": "曜石暗灰工业", "en": "Slate Obsidian", "ru": "Графит SCADA", "dark": True, "preview": ["#0F172A", "#1E293B", "#F59E0B"],
     "vars": {"--ws-bg": "#0F172A", "--ws-surface": "rgba(30, 41, 59, 0.90)", "--ws-header": "rgba(15, 23, 42, 0.95)", "--ws-border": "rgba(245, 158, 11, 0.24)", "--ws-accent": "#F59E0B", "--ws-accent2": "#D97706", "--ws-text": "#F8FAFC", "--ws-muted": "#94A3B8"}},
    {"id": "aurora_violet", "name": "星云紫光孪生", "en": "Aurora Violet", "ru": "Неоновый фиолет", "dark": True, "preview": ["#120B24", "#1E143B", "#A855F7"],
     "vars": {"--ws-bg": "#120B24", "--ws-surface": "rgba(30, 20, 59, 0.88)", "--ws-header": "rgba(18, 11, 36, 0.95)", "--ws-border": "rgba(168, 85, 247, 0.28)", "--ws-accent": "#A855F7", "--ws-accent2": "#C084FC", "--ws-text": "#F5F3FF", "--ws-muted": "#C4B5FD"}},
    {"id": "gov_red_gold", "name": "政务红金汇报", "en": "Gov Red & Gold", "ru": "Гос-красный", "dark": False, "preview": ["#FFFBEB", "#B91C1C", "#D97706"],
     "vars": {"--ws-bg": "#F8F6F2", "--ws-surface": "rgba(255, 255, 255, 0.97)", "--ws-header": "rgba(153, 27, 27, 0.96)", "--ws-border": "rgba(185, 28, 28, 0.22)", "--ws-accent": "#B91C1C", "--ws-accent2": "#D97706", "--ws-text": "#1F2937", "--ws-muted": "#6B7280"}},
    {"id": "industrial_amber", "name": "能源工控琥珀黑", "en": "Industrial Amber", "ru": "Янтарный SCADA", "dark": True, "preview": ["#111111", "#1C1917", "#F97316"],
     "vars": {"--ws-bg": "#0C0A09", "--ws-surface": "rgba(28, 25, 23, 0.92)", "--ws-header": "rgba(18, 16, 15, 0.96)", "--ws-border": "rgba(249, 115, 22, 0.28)", "--ws-accent": "#F97316", "--ws-accent2": "#FB923C", "--ws-text": "#FAFAF9", "--ws-muted": "#A8A29E"}},
    {"id": "ocean_glass", "name": "冰蓝磨砂玻璃", "en": "Ocean Glass", "ru": "Ледяное стекло", "dark": False, "preview": ["#E0F2FE", "#FFFFFF", "#0284C7"],
     "vars": {"--ws-bg": "#E0F2FE", "--ws-surface": "rgba(255, 255, 255, 0.82)", "--ws-header": "rgba(240, 249, 255, 0.92)", "--ws-border": "rgba(2, 132, 199, 0.22)", "--ws-accent": "#0284C7", "--ws-accent2": "#0EA5E9", "--ws-text": "#0C4A6E", "--ws-muted": "#0369A1"}},
    {"id": "warm_sand", "name": "暖雅商务米白", "en": "Warm Sand", "ru": "Тёплый песок", "dark": False, "preview": ["#FAF7F2", "#FFFFFF", "#B45309"],
     "vars": {"--ws-bg": "#F5F0E6", "--ws-surface": "rgba(255, 253, 249, 0.96)", "--ws-header": "rgba(255, 252, 245, 0.98)", "--ws-border": "rgba(120, 53, 15, 0.16)", "--ws-accent": "#B45309", "--ws-accent2": "#D97706", "--ws-text": "#292524", "--ws-muted": "#78716C"}},
    {"id": "matrix_green", "name": "极客监控绿黑", "en": "Matrix Green", "ru": "Матрица", "dark": True, "preview": ["#020B05", "#071C0D", "#22C55E"],
     "vars": {"--ws-bg": "#020B05", "--ws-surface": "rgba(7, 28, 13, 0.90)", "--ws-header": "rgba(3, 16, 7, 0.96)", "--ws-border": "rgba(34, 197, 94, 0.30)", "--ws-accent": "#22C55E", "--ws-accent2": "#4ADE80", "--ws-text": "#DCFCE7", "--ws-muted": "#86EFAC"}},
    {"id": "midnight_indigo", "name": "午夜靛蓝数字舱", "en": "Midnight Indigo", "ru": "Полуночный индиго", "dark": True, "preview": ["#0B1026", "#161E42", "#6366F1"],
     "vars": {"--ws-bg": "#0B1026", "--ws-surface": "rgba(22, 30, 66, 0.88)", "--ws-header": "rgba(11, 16, 38, 0.95)", "--ws-border": "rgba(99, 102, 241, 0.30)", "--ws-accent": "#818CF8", "--ws-accent2": "#6366F1", "--ws-text": "#EEF2FF", "--ws-muted": "#A5B4FC"}},
]

WEB_LAYOUT_MODES: list[dict[str, str]] = [
    {"id": "sidebar_left", "name": "左侧目录树 + 顶栏（经典）", "en": "Left Sidebar + Topbar", "ru": "Левое меню + Шапка"},
    {"id": "top_nav", "name": "顶部横向导航（满宽）", "en": "Top Horizontal Nav", "ru": "Верхняя навигация"},
    {"id": "dual_rail", "name": "左侧窄轨 + 二级树", "en": "Dual Rail Sidebar", "ru": "Двойная панель"},
    {"id": "floating_drawer", "name": "全屏沉浸墙 + 滑出抽屉", "en": "Immersive Wall + Drawer", "ru": "Полноэкранный + Ящик"},
    {"id": "split_portal", "name": "门户卡片主页 + 目录切换", "en": "Portal Cards + Nav", "ru": "Портал-карточки"},
    {"id": "mix_top_side", "name": "顶栏大类 + 左栏子菜单（中后台）", "en": "Top Module + Left Submenu", "ru": "Модули сверху + Меню"},
    {"id": "multi_tabs", "name": "浏览器多页签工作台（MDI Tabs）", "en": "Multi-Tab Workbench", "ru": "Многовкладочный"},
    {"id": "command_center", "name": "指挥舱弧形标题 + 底部浮坞", "en": "Command Center + Dock", "ru": "Командный центр + Док"},
    {"id": "sidebar_right", "name": "右侧目录树 + 左侧主画布", "en": "Right Sidebar + Canvas", "ru": "Правое меню"},
    {"id": "carousel_wall", "name": "展厅自动轮播大屏墙", "en": "Auto Carousel Wall", "ru": "Автокарусель"},
    {"id": "hero_banner", "name": "品牌官网 Hero 横幅门户", "en": "Hero Banner Portal", "ru": "Баннер-портал"},
    {"id": "kiosk_pure", "name": "纯净无框大屏（Kiosk 模式）", "en": "Kiosk Pure Screen", "ru": "Киоск без рамок"},
]

WEB_BG_PRESETS: list[dict[str, str]] = [
    {"id": "grid_orbit", "name": "星轨科技网格", "css": "radial-gradient(circle at 20% 20%, rgba(56,189,248,0.16), transparent 45%), radial-gradient(circle at 80% 80%, rgba(14,165,233,0.12), transparent 50%), linear-gradient(rgba(56,189,248,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(56,189,248,0.06) 1px, transparent 1px)", "size": "100% 100%, 100% 100%, 36px 36px, 36px 36px"},
    {"id": "cyber_glow", "name": "赛博光晕极光", "css": "radial-gradient(ellipse at 50% 0%, rgba(34,211,238,0.22), transparent 60%), radial-gradient(circle at 85% 90%, rgba(168,85,247,0.16), transparent 45%)", "size": "100% 100%, 100% 100%"},
    {"id": "circuit_dark", "name": "暗夜微电路纹理", "css": "repeating-linear-gradient(45deg, rgba(148,163,184,0.04) 0px, rgba(148,163,184,0.04) 1px, transparent 1px, transparent 18px), repeating-linear-gradient(-45deg, rgba(56,189,248,0.04) 0px, rgba(56,189,248,0.04) 1px, transparent 1px, transparent 18px)", "size": "100% 100%, 100% 100%"},
    {"id": "dot_matrix", "name": "工程拓扑点阵", "css": "radial-gradient(rgba(148,163,184,0.22) 1px, transparent 1px)", "size": "20px 20px"},
    {"id": "mist_light", "name": "极简晨雾浅纹", "css": "linear-gradient(135deg, rgba(37,99,235,0.06) 0%, rgba(14,165,233,0.03) 50%, rgba(16,185,129,0.06) 100%)", "size": "100% 100%"},
    {"id": "deep_ocean", "name": "深海调度渐变", "css": "linear-gradient(160deg, rgba(7,18,38,0.95) 0%, rgba(11,36,71,0.9) 55%, rgba(6,78,59,0.55) 100%)", "size": "100% 100%"},
    {"id": "starfield_nebula", "name": "星海星云深空", "css": "radial-gradient(circle at 18% 25%, rgba(99,102,241,0.22), transparent 40%), radial-gradient(circle at 78% 30%, rgba(236,72,153,0.16), transparent 45%), radial-gradient(rgba(255,255,255,0.18) 1px, transparent 1px)", "size": "100% 100%, 100% 100%, 44px 44px"},
    {"id": "hex_mesh", "name": "蜂窝科技网", "css": "radial-gradient(circle at 50% 50%, rgba(16,185,129,0.12), transparent 60%), linear-gradient(30deg, rgba(56,189,248,0.05) 1px, transparent 1px), linear-gradient(150deg, rgba(56,189,248,0.05) 1px, transparent 1px)", "size": "100% 100%, 28px 28px, 28px 28px"},
    {"id": "sunrise_warm", "name": "晨曦暖阳渐变", "css": "linear-gradient(135deg, rgba(245,158,11,0.12) 0%, rgba(251,191,36,0.05) 45%, rgba(239,68,68,0.08) 100%)", "size": "100% 100%"},
    {"id": "carbon_weave", "name": "碳纤维工业暗纹", "css": "linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%), linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%)", "size": "16px 16px, 16px 16px"},
]

WEB_LOGO_PRESETS: list[dict[str, str]] = [
    {"id": "bolt", "name": "电力闪电徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>'},
    {"id": "globe", "name": "智慧互联地球", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><ellipse cx="12" cy="12" rx="4.2" ry="9"/></svg>'},
    {"id": "leaf", "name": "零碳绿能徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>'},
    {"id": "grid", "name": "指挥矩阵徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>'},
    {"id": "chart", "name": "数据洞察徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 17l6-6 4 4 8-8"/><path d="M3 21h18"/></svg>'},
    {"id": "factory", "name": "工业制造徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 20V9l6 4V9l6 4V4h8v16H2z"/></svg>'},
    {"id": "hospital", "name": "智慧医疗十字", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10M7 12h10"/></svg>'},
    {"id": "city", "name": "智慧城市天际线", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21h18M5 21V7l5-3v17M10 21V11l4-2v12M14 21V5l5 3v13"/></svg>'},
    {"id": "radar", "name": "雷达监测徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/></svg>'},
    {"id": "shield", "name": "安全护盾徽标", "svg": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l8 4v6c0 5-3.5 9-8 10-4.5-1-8-5-8-10V6l8-4z"/></svg>'},
]

WEB_SCENE_TEMPLATES: list[dict[str, Any]] = [
    {"scene_code": "power_grid", "name": "电力系统调度运行门户", "en": "Power Grid Dispatch Portal", "ru": "Диспетчеризация сетей", "subtitle": "电网态势 · 96点计划修正 · SCADA 调控", "theme": "scada_navy", "layout": "sidebar_left", "logo": "bolt", "bg": "grid_orbit", "badge": "调度在线"},
    {"scene_code": "microgrid", "name": "新能源微电网综合运营平台", "en": "Microgrid Operations Portal", "ru": "Платформа микросети", "subtitle": "风光储协同 · 柴发特性 · 区间包络监测", "theme": "cyber_cyan", "layout": "mix_top_side", "logo": "leaf", "bg": "cyber_glow", "badge": "并网运行"},
    {"scene_code": "city_energy", "name": "城市能源互联网数字孪生站", "en": "City Energy Digital Twin", "ru": "Городская энергосеть", "subtitle": "电热气冷多能互补 · 3D 立体态势", "theme": "aurora_violet", "layout": "command_center", "logo": "city", "bg": "starfield_nebula", "badge": "孪生同步"},
    {"scene_code": "zero_carbon", "name": "零碳园区综合能碳管理门户", "en": "Zero-Carbon Park Portal", "ru": "Портал нулевого углерода", "subtitle": "碳排监测 · 绿电消纳 · 园区降碳驾驶舱", "theme": "emerald_carbon", "layout": "split_portal", "logo": "leaf", "bg": "hex_mesh", "badge": "绿电100%"},
    {"scene_code": "general", "name": "企业经营决策分析门户", "en": "Enterprise BI Portal", "ru": "Корпоративный BI-портал", "subtitle": "经营总览 · 多维报表 · 财务与销售洞察", "theme": "enterprise_light", "layout": "multi_tabs", "logo": "chart", "bg": "mist_light", "badge": "实时同步"},
    {"scene_code": "smart_transport", "name": "智慧交通路网指挥门户", "en": "Smart Transport Command", "ru": "Умный транспорт", "subtitle": "高速路网 · 枢纽客流 · 应急调度指挥", "theme": "midnight_indigo", "layout": "command_center", "logo": "radar", "bg": "grid_orbit", "badge": "路网畅通"},
    {"scene_code": "telecom_net", "name": "通信算网一体化监控门户", "en": "Telecom & Computing Portal", "ru": "Телеком и ЦОД", "subtitle": "骨干带宽 · 算力集群 · 机房能效告警", "theme": "matrix_green", "layout": "dual_rail", "logo": "radar", "bg": "circuit_dark", "badge": "SLA 99.99%"},
    {"scene_code": "sports_league", "name": "体育联赛数据与赛事门户", "en": "Sports League Hub", "ru": "Спортивная лига", "subtitle": "积分榜单 · 球员战力 · 场馆上座实时分析", "theme": "industrial_amber", "layout": "hero_banner", "logo": "shield", "bg": "carbon_weave", "badge": "赛季直播"},
    {"scene_code": "culture_media", "name": "文化娱乐与票务运营门户", "en": "Culture & Media Portal", "ru": "Культура и медиа", "subtitle": "票房趋势 · 热点排期 · 观众画像洞察", "theme": "aurora_violet", "layout": "carousel_wall", "logo": "globe", "bg": "starfield_nebula", "badge": "热点实时"},
    {"scene_code": "smart_hospital", "name": "智慧医院运行与质控门户", "en": "Smart Hospital Portal", "ru": "Умная клиника", "subtitle": "门急诊负荷 · 床位周转 · 医疗质控监管", "theme": "ocean_glass", "layout": "sidebar_left", "logo": "hospital", "bg": "mist_light", "badge": "运行平稳"},
    {"scene_code": "building_bim", "name": "智慧建筑 BIM 运维门户", "en": "Building BIM Operations", "ru": "BIM-эксплуатация", "subtitle": "楼宇自控 · 暖通能耗 · 设备资产全周期", "theme": "slate_obsidian", "layout": "sidebar_right", "logo": "factory", "bg": "dot_matrix", "badge": "BIM在线"},
    {"scene_code": "smart_education", "name": "智慧校园与教学评估门户", "en": "Smart Campus Portal", "ru": "Умный кампус", "subtitle": "教务运行 · 科研产出 · 校园安全态势", "theme": "warm_sand", "layout": "top_nav", "logo": "globe", "bg": "sunrise_warm", "badge": "学期正常"},
    {"scene_code": "polar_cluster", "name": "极端气候多站集群保障门户", "en": "Remote Cluster Ops Portal", "ru": "Кластер станций", "subtitle": "多站联调 · 离网微电 · 极寒通信保障", "theme": "scada_navy", "layout": "floating_drawer", "logo": "shield", "bg": "deep_ocean", "badge": "集群在线"},
    {"scene_code": "polar_station", "name": "独立保障站能源监测门户", "en": "Standalone Station Portal", "ru": "Мониторинг станции", "subtitle": "柴发风机 · 供暖负荷 · 极地气象监测", "theme": "cyber_cyan", "layout": "kiosk_pure", "logo": "bolt", "bg": "grid_orbit", "badge": "站区正常"},
]

_SCENE_TPL_MAP = {t["scene_code"]: t for t in WEB_SCENE_TEMPLATES}


def get_web_site_presets() -> dict[str, Any]:
    return {
        "themes": WEB_THEME_PRESETS,
        "layouts": WEB_LAYOUT_MODES,
        "backgrounds": WEB_BG_PRESETS,
        "logos": WEB_LOGO_PRESETS,
        "sceneTemplates": WEB_SCENE_TEMPLATES,
    }


def get_scene_templates() -> list[dict[str, Any]]:
    return WEB_SCENE_TEMPLATES


def _slugify_code(raw: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(raw or "").strip()).strip("_").lower()
    return s[:48] or f"site_{int(datetime.now().timestamp())}"


def build_default_site_config(
    conn: Any,
    scene_code: str = "general",
    name: str = "",
    layout_override: str = "",
    theme_override: str = "",
) -> dict[str, Any]:
    """按场景自动扫描大屏 / 表单 / 文档，生成开箱即用的完整 Web 站点配置与多级目录树。"""
    sc = str(scene_code or "general").strip() or "general"
    meta = _SCENE_TPL_MAP.get(sc) or {
        "name": f"{sc} 业务门户网站", "en": f"{sc} Portal", "ru": f"Портал {sc}",
        "subtitle": "实时监测 · 交互调控 · 智能分析", "theme": "scada_navy",
        "layout": "sidebar_left", "logo": "grid", "bg": "grid_orbit", "badge": "系统在线",
    }
    site_title = name.strip() or meta["name"]

    dash_rows = conn.execute(
        "SELECT id, code, name, category FROM dashboards WHERE scene_code = ? AND deleted_at = '' ORDER BY id DESC LIMIT 24",
        (sc,),
    ).fetchall()
    if not dash_rows:
        dash_rows = conn.execute(
            "SELECT id, code, name, category FROM dashboards WHERE deleted_at = '' ORDER BY id DESC LIMIT 8"
        ).fetchall()

    rpt_rows = conn.execute(
        "SELECT id, code, name FROM reports WHERE scene_code = ? AND deleted_at = '' ORDER BY id DESC LIMIT 8",
        (sc,),
    ).fetchall()
    doc_rows = conn.execute(
        "SELECT id, code, name FROM documents WHERE scene_code = ? AND deleted_at = '' ORDER BY id DESC LIMIT 8",
        (sc,),
    ).fetchall()

    nav_tree: list[dict[str, Any]] = []
    cat_map: dict[str, list[dict[str, Any]]] = {}
    first_leaf_id = ""
    for d in dash_rows:
        cat = str(d["category"] or "监控大屏").strip() or "监控大屏"
        nid = f"nav_dash_{d['id']}"
        if not first_leaf_id:
            first_leaf_id = nid
        cat_map.setdefault(cat, []).append({
            "id": nid,
            "title": str(d["name"]),
            "titleEn": str(d["name"]),
            "titleRu": str(d["name"]),
            "icon": "screen",
            "nodeType": "dashboard",
            "targetId": int(d["id"]),
            "targetCode": str(d["code"]),
            "url": "",
            "badge": "",
            "openMode": "embed",
            "queryParams": "",
            "hidden": False,
        })
    for g_idx, (cat_name, children) in enumerate(cat_map.items()):
        nav_tree.append({
            "id": f"grp_dash_{g_idx + 1}",
            "title": cat_name,
            "titleEn": cat_name,
            "titleRu": cat_name,
            "icon": "folder",
            "nodeType": "group",
            "children": children,
        })

    if rpt_rows:
        r_children = [
            {
                "id": f"nav_rpt_{r['id']}", "title": str(r["name"]), "titleEn": str(r["name"]), "titleRu": str(r["name"]),
                "icon": "sheet", "nodeType": "report", "targetId": int(r["id"]), "targetCode": str(r["code"]),
                "url": "", "badge": "", "openMode": "embed", "queryParams": "", "hidden": False,
            }
            for r in rpt_rows
        ]
        if not first_leaf_id and r_children:
            first_leaf_id = r_children[0]["id"]
        nav_tree.append({"id": "grp_reports", "title": "数据报表", "titleEn": "Reports", "titleRu": "Отчёты", "icon": "sheet", "nodeType": "group", "children": r_children})

    if doc_rows:
        d_children = [
            {
                "id": f"nav_doc_{d['id']}", "title": str(d["name"]), "titleEn": str(d["name"]), "titleRu": str(d["name"]),
                "icon": "doc", "nodeType": "document", "targetId": int(d["id"]), "targetCode": str(d["code"]),
                "url": "", "badge": "", "openMode": "embed", "queryParams": "", "hidden": False,
            }
            for d in doc_rows
        ]
        if not first_leaf_id and d_children:
            first_leaf_id = d_children[0]["id"]
        nav_tree.append({"id": "grp_docs", "title": "分析文档", "titleEn": "Documents", "titleRu": "Документы", "icon": "doc", "nodeType": "group", "children": d_children})

    return {
        "site": {
            "title": site_title,
            "titleEn": meta["en"],
            "titleRu": meta["ru"],
            "subtitle": meta.get("subtitle") or "实时监测 · 交互调控 · 智能分析",
            "defaultNodeId": first_leaf_id,
            "apiBase": "",
        },
        "theme": theme_override or meta["theme"],
        "layout": layout_override or meta.get("layout", "sidebar_left"),
        "customTokens": {
            "accentColor": "",
            "bgColor": "",
            "headerBg": "",
            "sidebarBg": "",
            "textColor": "",
            "fontFamily": "system",
            "radiusPx": 6,
            "contentPadding": 8,
        },
        "i18n": {"defaultLang": "zh-CN", "enabledLangs": ["zh-CN", "en-US", "ru-RU"]},
        "header": {
            "visible": True,
            "height": 48,
            "style": "glass",
            "logoPreset": meta["logo"],
            "logoUrl": "",
            "titleAlign": "left",
            "showClock": True,
            "showLangSwitch": True,
            "showThemeSwitch": True,
            "showFullscreen": True,
            "showRefresh": True,
            "statusBadge": meta.get("badge", "系统在线"),
        },
        "announcement": {
            "enabled": False,
            "text": "系统运行平稳 · 欢迎使用 Report 场景 Web 门户",
            "level": "info",  # info | warn | danger
        },
        "footer": {
            "visible": True,
            "leftText": f"{site_title} · 实时运行中",
            "centerText": "Powered by Report Platform",
            "rightText": "v22.1",
        },
        "authGate": {
            "enabled": False,
            "title": site_title,
            "subtitle": "请输入访问口令进入门户",
            "passcode": "",
            "allowGuest": True,
        },
        "interaction": {
            "autoPlaySec": 0,
            "autoRefreshSec": 0,
            "enableHotkeys": True,
            "showBreadcrumb": True,
            "customCss": "",
        },
        "sidebar": {
            "width": 236,
            "collapsible": True,
            "defaultCollapsed": False,
            "showSearch": True,
            "style": "frosted",
        },
        "background": {
            "mode": "preset",
            "presetId": meta["bg"],
            "imageUrl": "",
            "color": "#071226",
            "fit": "cover",
            "opacity": 100,
            "blur": 0,
            "overlayColor": "rgba(7,18,38,0.35)",
        },
        "navTree": nav_tree,
    }


def _row_to_dict(row: Any) -> dict[str, Any]:
    try:
        cfg = json.loads(row["config_json"] or "{}")
    except Exception:
        cfg = {}
    return {
        "id": int(row["id"]),
        "code": str(row["code"]),
        "name": str(row["name"]),
        "scene_code": str(row["scene_code"]),
        "status": str(row["status"]),
        "description": str(row["description"] or ""),
        "config": cfg,
        "published_at": str(row["published_at"] or ""),
        "created_at": str(row["created_at"] or ""),
        "updated_at": str(row["updated_at"] or ""),
        "publish_url": f"/site/{row['code']}",
    }


def list_web_sites(scene_code: str = "") -> list[dict[str, Any]]:
    with get_meta_conn() as conn:
        if scene_code and scene_code != "all":
            rows = conn.execute(
                "SELECT * FROM web_sites WHERE deleted_at = '' AND scene_code = ? ORDER BY updated_at DESC, id DESC",
                (scene_code,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM web_sites WHERE deleted_at = '' ORDER BY updated_at DESC, id DESC").fetchall()
        return [_row_to_dict(r) for r in rows]


def get_web_site(site_id: int) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        return _row_to_dict(row) if row else None


def get_web_site_by_code(code: str) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE code = ? AND deleted_at = ''", (str(code),)).fetchone()
        return _row_to_dict(row) if row else None


def create_web_site(payload: dict[str, Any]) -> dict[str, Any]:
    ts = _now_str()
    scene_code = str(payload.get("scene_code") or "general").strip() or "general"
    name = str(payload.get("name") or "").strip() or (_SCENE_TPL_MAP.get(scene_code, {}).get("name", f"{scene_code} 站点"))
    raw_code = str(payload.get("code") or "").strip() or f"site_{scene_code}_{int(datetime.now().timestamp()) % 100000}"
    code = _slugify_code(raw_code)
    desc = str(payload.get("description") or "").strip()
    status = str(payload.get("status") or "draft")
    with get_meta_conn() as conn:
        cfg = payload.get("config")
        if not isinstance(cfg, dict) or not cfg:
            cfg = build_default_site_config(
                conn,
                scene_code,
                name,
                layout_override=str(payload.get("layout") or ""),
                theme_override=str(payload.get("theme") or ""),
            )
        if conn.execute("SELECT id FROM web_sites WHERE code = ?", (code,)).fetchone():
            code = f"{code}_{int(datetime.now().timestamp()) % 10000}"
        cur = conn.execute(
            """
            INSERT INTO web_sites (code, name, scene_code, status, description, config_json, published_at, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')
            """,
            (code, name, scene_code, status, desc, json.dumps(cfg, ensure_ascii=False), ts if status == "published" else "", ts, ts),
        )
        row = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return _row_to_dict(row)


def update_web_site(site_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
    ts = _now_str()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        if not row:
            return None
        name = str(payload.get("name") if payload.get("name") is not None else row["name"]).strip() or row["name"]
        scene_code = str(payload.get("scene_code") or row["scene_code"]).strip() or "general"
        desc = str(payload.get("description") if payload.get("description") is not None else row["description"])
        cfg = payload.get("config")
        cfg_json = json.dumps(cfg, ensure_ascii=False) if isinstance(cfg, dict) else row["config_json"]
        conn.execute(
            "UPDATE web_sites SET name=?, scene_code=?, description=?, config_json=?, updated_at=? WHERE id=?",
            (name, scene_code, desc, cfg_json, ts, int(site_id)),
        )
        updated = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(site_id),)).fetchone()
        return _row_to_dict(updated)


def clone_web_site(site_id: int, new_name: str = "", new_code: str = "") -> dict[str, Any] | None:
    src = get_web_site(site_id)
    if not src:
        return None
    cloned_cfg = copy.deepcopy(src["config"])
    target_name = new_name.strip() or f"{src['name']} (副本)"
    if isinstance(cloned_cfg.get("site"), dict):
        cloned_cfg["site"]["title"] = target_name
    target_code = new_code.strip() or f"{src['code']}_copy_{int(datetime.now().timestamp()) % 10000}"
    return create_web_site({
        "name": target_name,
        "code": target_code,
        "scene_code": src["scene_code"],
        "description": src["description"],
        "status": "draft",
        "config": cloned_cfg,
    })


def publish_web_site(site_id: int, publish: bool = True) -> dict[str, Any] | None:
    ts = _now_str()
    status = "published" if publish else "draft"
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        if not row:
            return None
        conn.execute("UPDATE web_sites SET status=?, published_at=?, updated_at=? WHERE id=?", (status, ts if publish else "", ts, int(site_id)))
        updated = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(site_id),)).fetchone()
        return _row_to_dict(updated)


def delete_web_site(site_id: int) -> bool:
    ts = _now_str()
    with get_meta_conn() as conn:
        cur = conn.execute("UPDATE web_sites SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at=''", (ts, ts, int(site_id)))
        return cur.rowcount > 0


def generate_site_from_scene(
    scene_code: str,
    name: str = "",
    overwrite_code: str = "",
    layout: str = "",
    theme: str = "",
) -> dict[str, Any]:
    sc = str(scene_code or "general").strip() or "general"
    ts = _now_str()
    with get_meta_conn() as conn:
        cfg = build_default_site_config(conn, sc, name, layout_override=layout, theme_override=theme)
        target_code = _slugify_code(overwrite_code or f"site_{sc}")
        existing = conn.execute("SELECT id FROM web_sites WHERE code = ?", (target_code,)).fetchone()
        if existing:
            conn.execute(
                "UPDATE web_sites SET name=?, scene_code=?, config_json=?, status='published', published_at=?, updated_at=?, deleted_at='' WHERE id=?",
                (cfg["site"]["title"], sc, json.dumps(cfg, ensure_ascii=False), ts, ts, existing["id"]),
            )
            row = conn.execute("SELECT * FROM web_sites WHERE id = ?", (existing["id"],)).fetchone()
            return _row_to_dict(row)
        cur = conn.execute(
            """
            INSERT INTO web_sites (code, name, scene_code, status, description, config_json, published_at, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, '')
            """,
            (target_code, cfg["site"]["title"], sc, f"由场景 {sc} 一键自动生成的门户网站", json.dumps(cfg, ensure_ascii=False), ts, ts, ts),
        )
        row = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return _row_to_dict(row)


def seed_default_web_sites(conn: Any, ts: str) -> None:
    """幂等预置 6 套不同布局与皮肤的开箱示范场景门户站点。"""
    presets = [
        ("power_grid", "site_power_grid", "电力系统调度运行门户", "scada_navy", "sidebar_left", "深空蓝 + 经典左树：电力调度监控与横表曲线修正"),
        ("microgrid", "site_microgrid", "新能源微电网综合运营平台", "cyber_cyan", "mix_top_side", "赛博青 + 顶栏大类+左栏子菜单：微电网风光储与柴发特性"),
        ("city_energy", "site_city_energy", "城市能源互联网数字孪生站", "aurora_violet", "command_center", "星云紫光 + 指挥舱底部浮坞：3D 孪生与拓扑排程"),
        ("zero_carbon", "site_zero_carbon", "零碳园区综合能碳管理门户", "emerald_carbon", "split_portal", "零碳翠绿 + 门户卡片主页：园区碳排与机组监视"),
        ("general", "site_general_bi", "企业经营决策分析门户", "enterprise_light", "multi_tabs", "极简浅白 + 多页签工作台：经营 BI 与 Office 图表全览"),
        ("power_grid", "site_exhibition_wall", "数字能源展厅自动轮播大屏墙", "midnight_indigo", "carousel_wall", "午夜靛蓝 + 展厅自动轮播大屏墙（支持自动切屏与暂停）"),
    ]
    for sc, code, name, theme, layout, desc in presets:
        ex = conn.execute("SELECT id FROM web_sites WHERE code = ?", (code,)).fetchone()
        if ex:
            continue
        cfg = build_default_site_config(conn, sc, name=name, layout_override=layout, theme_override=theme)
        if layout == "carousel_wall":
            cfg["interaction"]["autoPlaySec"] = 20
        conn.execute(
            """
            INSERT INTO web_sites (code, name, scene_code, status, description, config_json, published_at, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, 'published', ?, ?, ?, ?, ?, '')
            """,
            (code, name, sc, desc, json.dumps(cfg, ensure_ascii=False), ts, ts, ts),
        )


def _flatten_nav_leaves(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    leaves: list[dict[str, Any]] = []
    for n in nodes or []:
        if n.get("hidden"):
            continue
        if n.get("nodeType") == "group" or isinstance(n.get("children"), list):
            leaves.extend(_flatten_nav_leaves(n.get("children") or []))
        else:
            leaves.append(n)
    return leaves


def render_published_site_html(
    site: dict[str, Any],
    standalone: bool = False,
    snapshot_bundle: dict[str, Any] | None = None,
) -> str:
    """生成完整支持 12 主题、12 布局、公告/页脚/口令门禁/轮播/自定义 Token 的独立网站 HTML。"""
    cfg = copy.deepcopy(site.get("config") or {})
    site_meta = cfg.get("site") or {}
    title = str(site_meta.get("title") or site.get("name") or "Report Web Portal")
    custom_css = str((cfg.get("interaction") or {}).get("customCss") or "")
    themes_json = json.dumps(WEB_THEME_PRESETS, ensure_ascii=False)
    bgs_json = json.dumps(WEB_BG_PRESETS, ensure_ascii=False)
    logos_json = json.dumps(WEB_LOGO_PRESETS, ensure_ascii=False)
    site_json = json.dumps({"id": site.get("id"), "code": site.get("code"), "name": site.get("name"), "scene_code": site.get("scene_code"), "config": cfg}, ensure_ascii=False)
    snap_json = json.dumps(snapshot_bundle or {}, ensure_ascii=False)

    online_head_links = (
        ""
        if standalone
        else """  <link rel="stylesheet" href="/static/css/app.css" />
  <script src="/static/vendor/echarts.min.js"></script>"""
    )
    online_imports = (
        ""
        if standalone
        else """
  <script type="module">
    import { ScreenRuntime, renderScreenWithContainers } from "/static/js/screen_runtime.js";
    import { CONTAINER_WIDGET_TYPES } from "/static/js/widget_library.js";
    import { renderBiWidget } from "/static/js/charts.js";
    window.__WS_RUNTIME = { ScreenRuntime, renderScreenWithContainers, CONTAINER_WIDGET_TYPES, renderBiWidget };
    window.dispatchEvent(new CustomEvent("ws-runtime-ready"));
  </script>"""
    )

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{html.escape(title)}</title>
{online_head_links}
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html, body {{ width: 100%; height: 100%; overflow: hidden; font-family: var(--ws-font, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif); background: var(--ws-bg, #071226); color: var(--ws-text, #E2E8F0); }}
    .ws-bg-layer {{ position: fixed; inset: 0; z-index: 0; pointer-events: none; background-position: center; background-repeat: no-repeat; transition: all .25s ease; }}
    .ws-bg-overlay {{ position: fixed; inset: 0; z-index: 1; pointer-events: none; }}
    .ws-app {{ position: relative; z-index: 2; display: flex; flex-direction: column; width: 100%; height: 100%; }}
    .ws-ann {{ display: none; align-items: center; gap: 8px; padding: 3px 14px; font-size: 11.5px; flex-shrink: 0; border-bottom: 1px solid var(--ws-border); }}
    .ws-ann.info {{ background: rgba(14,165,233,0.16); color: var(--ws-accent); }}
    .ws-ann.warn {{ background: rgba(245,158,11,0.18); color: #FBBF24; }}
    .ws-ann.danger {{ background: rgba(239,68,68,0.20); color: #F87171; }}
    .ws-header {{ display: flex; align-items: center; gap: 10px; padding: 0 14px; background: var(--ws-header); border-bottom: 1px solid var(--ws-border); flex-shrink: 0; backdrop-filter: blur(10px); }}
    .ws-header.tech_border {{ box-shadow: inset 0 -2px 0 var(--ws-accent), 0 4px 18px rgba(0,0,0,0.28); }}
    .ws-header.command-arc {{ justify-content: space-between; border-bottom: 2px solid var(--ws-accent); background: linear-gradient(180deg, rgba(14,165,233,0.16), var(--ws-header)); }}
    .ws-brand {{ display: flex; align-items: center; gap: 9px; min-width: 0; }}
    .ws-logo {{ width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: var(--ws-accent); flex-shrink: 0; }}
    .ws-logo img {{ max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; }}
    .ws-title-wrap {{ display: flex; flex-direction: column; min-width: 0; }}
    .ws-title {{ font-size: 15px; font-weight: 700; letter-spacing: 0.4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .ws-sub {{ font-size: 11px; color: var(--ws-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .ws-header.align-center .ws-brand {{ margin: 0 auto; }}
    .ws-top-nav {{ display: flex; align-items: center; gap: 4px; overflow-x: auto; flex: 1; margin: 0 10px; }}
    .ws-top-nav-btn {{ padding: 4px 10px; border-radius: var(--ws-radius, 6px); border: 1px solid transparent; background: transparent; color: var(--ws-text); font-size: 12px; cursor: pointer; white-space: nowrap; }}
    .ws-top-nav-btn.active, .ws-top-nav-btn:hover {{ background: rgba(56,189,248,0.18); border-color: var(--ws-border); color: var(--ws-accent); font-weight: 600; }}
    .ws-actions {{ display: flex; align-items: center; gap: 6px; margin-left: auto; flex-shrink: 0; }}
    .ws-badge {{ padding: 2px 8px; border-radius: 999px; font-size: 11px; background: rgba(16,185,129,0.16); color: #34D399; border: 1px solid rgba(16,185,129,0.35); }}
    .ws-clock {{ font-family: Consolas, monospace; font-size: 12px; color: var(--ws-muted); padding: 0 4px; }}
    .ws-btn, .ws-sel {{ height: 26px; padding: 0 8px; border-radius: var(--ws-radius, 5px); border: 1px solid var(--ws-border); background: var(--ws-surface); color: var(--ws-text); font-size: 11.5px; cursor: pointer; }}
    .ws-btn:hover {{ border-color: var(--ws-accent); color: var(--ws-accent); }}
    .ws-body {{ flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }}
    .ws-body.side-right {{ flex-direction: row-reverse; }}
    .ws-rail {{ width: 54px; background: var(--ws-header); border-right: 1px solid var(--ws-border); display: none; flex-direction: column; align-items: center; padding: 8px 4px; gap: 6px; flex-shrink: 0; }}
    .ws-rail-btn {{ width: 42px; height: 38px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: var(--ws-muted); font-size: 10.5px; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; }}
    .ws-rail-btn.active, .ws-rail-btn:hover {{ background: rgba(56,189,248,0.16); border-color: var(--ws-border); color: var(--ws-accent); }}
    .ws-sidebar {{ display: flex; flex-direction: column; background: var(--ws-surface); border-right: 1px solid var(--ws-border); flex-shrink: 0; backdrop-filter: blur(12px); transition: width .2s ease; overflow: hidden; z-index: 5; }}
    .ws-body.side-right .ws-sidebar {{ border-right: 0; border-left: 1px solid var(--ws-border); }}
    .ws-sidebar.collapsed {{ width: 0 !important; border: 0; }}
    .ws-sidebar.drawer {{ position: absolute; left: 0; top: 0; bottom: 0; box-shadow: 8px 0 28px rgba(0,0,0,0.45); }}
    .ws-side-search {{ padding: 8px; border-bottom: 1px solid var(--ws-border); }}
    .ws-side-search input {{ width: 100%; height: 26px; padding: 0 8px; border-radius: var(--ws-radius, 5px); border: 1px solid var(--ws-border); background: rgba(0,0,0,0.18); color: var(--ws-text); font-size: 12px; }}
    .ws-nav-list {{ flex: 1; overflow-y: auto; padding: 6px; }}
    .ws-grp-hd {{ font-size: 11px; font-weight: 700; color: var(--ws-muted); padding: 6px 8px 3px; letter-spacing: 0.4px; }}
    .ws-nav-item {{ display: flex; align-items: center; gap: 6px; width: 100%; text-align: left; padding: 6px 9px; margin-bottom: 2px; border-radius: var(--ws-radius, 6px); border: 1px solid transparent; background: transparent; color: var(--ws-text); font-size: 12.5px; cursor: pointer; }}
    .ws-nav-item:hover {{ background: rgba(56,189,248,0.10); }}
    .ws-nav-item.active {{ background: rgba(56,189,248,0.18); border-color: var(--ws-border); color: var(--ws-accent); font-weight: 600; }}
    .ws-node-badge {{ margin-left: auto; font-size: 9.5px; padding: 0 5px; border-radius: 999px; background: rgba(245,158,11,0.2); color: #FBBF24; border: 1px solid rgba(245,158,11,0.4); }}
    .ws-main-col {{ flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; position: relative; }}
    .ws-tabbar {{ display: none; align-items: center; gap: 4px; padding: 4px 8px; background: var(--ws-header); border-bottom: 1px solid var(--ws-border); overflow-x: auto; flex-shrink: 0; }}
    .ws-tab {{ display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: var(--ws-radius, 5px); border: 1px solid var(--ws-border); background: var(--ws-surface); color: var(--ws-text); font-size: 11.5px; cursor: pointer; white-space: nowrap; }}
    .ws-tab.active {{ border-color: var(--ws-accent); color: var(--ws-accent); font-weight: 600; }}
    .ws-hero {{ display: none; padding: 14px 20px; border-bottom: 1px solid var(--ws-border); background: linear-gradient(120deg, rgba(56,189,248,0.18), rgba(168,85,247,0.12)); flex-shrink: 0; }}
    .ws-crumb {{ display: none; padding: 3px 12px; font-size: 11px; color: var(--ws-muted); border-bottom: 1px solid var(--ws-border); background: rgba(0,0,0,0.12); flex-shrink: 0; }}
    .ws-main {{ flex: 1; min-width: 0; position: relative; overflow: auto; display: flex; align-items: stretch; justify-content: center; padding: var(--ws-pad, 8px); }}
    .ws-stage-host {{ width: 100%; height: 100%; position: relative; overflow: auto; display: flex; align-items: center; justify-content: center; }}
    .ws-dock {{ position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); z-index: 8; display: none; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: var(--ws-header); border: 1px solid var(--ws-accent); backdrop-filter: blur(14px); box-shadow: 0 8px 28px rgba(0,0,0,0.45); max-width: 92%; overflow-x: auto; }}
    .ws-kiosk-pill {{ position: fixed; right: 12px; bottom: 12px; z-index: 20; display: none; gap: 4px; padding: 4px 8px; border-radius: 999px; background: rgba(15,23,42,0.72); border: 1px solid var(--ws-border); backdrop-filter: blur(8px); }}
    .ws-footer {{ display: none; align-items: center; justify-content: space-between; padding: 0 14px; height: 26px; font-size: 11px; color: var(--ws-muted); background: var(--ws-header); border-top: 1px solid var(--ws-border); flex-shrink: 0; }}
    .ws-portal-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; padding: 14px; width: 100%; align-content: start; }}
    .ws-portal-card {{ padding: 14px; border-radius: var(--ws-radius, 8px); border: 1px solid var(--ws-border); background: var(--ws-surface); cursor: pointer; }}
    .ws-portal-card:hover {{ border-color: var(--ws-accent); }}
    .ws-auth-gate {{ position: fixed; inset: 0; z-index: 99; display: none; align-items: center; justify-content: center; background: rgba(2,6,23,0.88); backdrop-filter: blur(16px); }}
    .ws-auth-box {{ width: 340px; padding: 24px; border-radius: 12px; border: 1px solid var(--ws-accent); background: var(--ws-surface); display: flex; flex-direction: column; gap: 10px; }}
    .ws-doc-frame, .ws-ext-frame {{ width: 100%; height: 100%; border: 0; background: #fff; border-radius: var(--ws-radius, 6px); }}
    .ws-empty {{ padding: 32px; text-align: center; color: var(--ws-muted); font-size: 13px; }}
    {custom_css}
  </style>
</head>
<body>
  <div class="ws-bg-layer" id="wsBgLayer"></div>
  <div class="ws-bg-overlay" id="wsBgOverlay"></div>
  <div class="ws-auth-gate" id="wsAuthGate"></div>
  <div class="ws-app" id="wsApp">
    <div class="ws-ann" id="wsAnnBar"></div>
    <header class="ws-header" id="wsHeader"></header>
    <div class="ws-hero" id="wsHeroBar"></div>
    <div class="ws-body" id="wsBody">
      <div class="ws-rail" id="wsRail"></div>
      <aside class="ws-sidebar" id="wsSidebar"></aside>
      <div class="ws-main-col">
        <div class="ws-tabbar" id="wsTabbar"></div>
        <div class="ws-crumb" id="wsCrumb"></div>
        <main class="ws-main" id="wsMain">
          <div class="ws-stage-host" id="wsStageHost"><div class="ws-empty">正在加载站点内容...</div></div>
          <div class="ws-dock" id="wsDock"></div>
        </main>
      </div>
    </div>
    <footer class="ws-footer" id="wsFooter"></footer>
  </div>
  <div class="ws-kiosk-pill" id="wsKioskPill"></div>
  {online_imports}
  <script>
    const WS_SITE = {site_json};
    const WS_THEMES = {themes_json};
    const WS_BGS = {bgs_json};
    const WS_LOGOS = {logos_json};
    const WS_STANDALONE = {"true" if standalone else "false"};
    const WS_SNAPSHOT = {snap_json};
    const I18N_UI = {{
      "zh-CN": {{ search: "搜索目录...", refresh: "刷新", full: "全屏", menu: "☰ 目录", empty: "请从目录选择要展示的页面", portal: "门户总览", prev: "◀", next: "▶", pause: "⏸", play: "▶" }},
      "en-US": {{ search: "Search...", refresh: "Refresh", full: "Full", menu: "☰ Menu", empty: "Select a page", portal: "Portal Home", prev: "◀", next: "▶", pause: "⏸", play: "▶" }},
      "ru-RU": {{ search: "Поиск...", refresh: "Обновить", full: "Экран", menu: "☰ Меню", empty: "Выберите страницу", portal: "Главная", prev: "◀", next: "▶", pause: "⏸", play: "▶" }},
    }};
    const FONT_MAP = {{
      system: '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
      mono: 'Consolas, "JetBrains Mono", monospace',
      serif: 'Georgia, "Songti SC", "SimSun", serif',
    }};

    let cfg = WS_SITE.config || {{}};
    let curTheme = cfg.theme || "scada_navy";
    let curLang = cfg.i18n?.defaultLang || "zh-CN";
    let curNodeId = cfg.site?.defaultNodeId || "";
    let activeGroupId = (cfg.navTree || [])[0]?.id || "";
    let sideCollapsed = Boolean(cfg.sidebar?.defaultCollapsed || cfg.layout === "floating_drawer");
    let openTabs = [];
    let carouselPlaying = true;
    let carouselTimer = null;
    let activeRuntime = null;

    function flattenLeaves(nodes) {{
      const out = [];
      (nodes || []).forEach((n) => {{
        if (n.hidden) return;
        if (n.nodeType === "group" || Array.isArray(n.children)) out.push(...flattenLeaves(n.children || []));
        else out.push(n);
      }});
      return out;
    }}
    let allLeaves = flattenLeaves(cfg.navTree || []);
    if (!curNodeId && allLeaves.length) curNodeId = cfg.layout === "split_portal" ? "__portal__" : allLeaves[0].id;
    if (curNodeId && curNodeId !== "__portal__") openTabs = [curNodeId];

    function tNode(n) {{
      if (curLang === "en-US") return n.titleEn || n.title || "";
      if (curLang === "ru-RU") return n.titleRu || n.title || "";
      return n.title || "";
    }}
    function tSiteTitle() {{
      const s = cfg.site || {{}};
      if (curLang === "en-US") return s.titleEn || s.title || WS_SITE.name;
      if (curLang === "ru-RU") return s.titleRu || s.title || WS_SITE.name;
      return s.title || WS_SITE.name;
    }}

    function applyThemeAndBg() {{
      const th = WS_THEMES.find((x) => x.id === curTheme) || WS_THEMES[0];
      Object.entries(th.vars || {{}}).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
      const ct = cfg.customTokens || {{}};
      if (ct.accentColor) document.documentElement.style.setProperty("--ws-accent", ct.accentColor);
      if (ct.bgColor) document.documentElement.style.setProperty("--ws-bg", ct.bgColor);
      if (ct.headerBg) document.documentElement.style.setProperty("--ws-header", ct.headerBg);
      if (ct.sidebarBg) document.documentElement.style.setProperty("--ws-surface", ct.sidebarBg);
      if (ct.textColor) document.documentElement.style.setProperty("--ws-text", ct.textColor);
      if (ct.fontFamily && FONT_MAP[ct.fontFamily]) document.documentElement.style.setProperty("--ws-font", FONT_MAP[ct.fontFamily]);
      if (ct.radiusPx !== undefined) document.documentElement.style.setProperty("--ws-radius", `${{Number(ct.radiusPx)}}px`);
      if (ct.contentPadding !== undefined) document.documentElement.style.setProperty("--ws-pad", `${{Number(ct.contentPadding)}}px`);

      const bg = cfg.background || {{}};
      const bgEl = document.getElementById("wsBgLayer");
      const ovEl = document.getElementById("wsBgOverlay");
      bgEl.style.backgroundImage = "none";
      bgEl.style.backgroundColor = "transparent";
      bgEl.style.filter = bg.blur ? `blur(${{Number(bg.blur)}}px)` : "";
      bgEl.style.opacity = String(Math.max(0.05, Math.min(1, Number(bg.opacity ?? 100) / 100)));
      if (bg.mode === "image" && bg.imageUrl) {{
        bgEl.style.backgroundImage = `url("${{bg.imageUrl}}")`;
        bgEl.style.backgroundSize = bg.fit === "repeat" ? "auto" : (bg.fit || "cover");
        bgEl.style.backgroundRepeat = bg.fit === "repeat" ? "repeat" : "no-repeat";
      }} else if (bg.mode === "preset") {{
        const p = WS_BGS.find((x) => x.id === bg.presetId) || WS_BGS[0];
        bgEl.style.backgroundImage = p.css;
        bgEl.style.backgroundSize = p.size;
      }} else if (bg.mode === "color" && bg.color) {{
        bgEl.style.backgroundColor = bg.color;
      }}
      ovEl.style.background = bg.mode === "image" ? (bg.overlayColor || "rgba(7,18,38,0.4)") : "transparent";
    }}

    function renderAnnouncementAndFooter() {{
      const ann = cfg.announcement || {{}};
      const annEl = document.getElementById("wsAnnBar");
      if (ann.enabled && ann.text) {{
        annEl.style.display = "flex";
        annEl.className = `ws-ann ${{ann.level || "info"}}`;
        annEl.innerHTML = `<b>📣</b><marquee scrollamount="4" style="flex:1;">${{ann.text}}</marquee>`;
      }} else {{
        annEl.style.display = "none";
      }}
      const ft = cfg.footer || {{}};
      const ftEl = document.getElementById("wsFooter");
      if (ft.visible !== false && cfg.layout !== "kiosk_pure") {{
        ftEl.style.display = "flex";
        ftEl.innerHTML = `<span>${{ft.leftText || tSiteTitle()}}</span><span>${{ft.centerText || ""}}</span><span>${{ft.rightText || ""}}</span>`;
      }} else {{
        ftEl.style.display = "none";
      }}
    }}

    function renderAuthGateIfNeeded() {{
      const ag = cfg.authGate || {{}};
      const gate = document.getElementById("wsAuthGate");
      if (!ag.enabled || sessionStorage.getItem(`ws_auth_${{WS_SITE.code}}`) === "1") {{
        gate.style.display = "none";
        return;
      }}
      gate.style.display = "flex";
      gate.innerHTML = `<div class="ws-auth-box">
        <div style="font-size:17px;font-weight:700;color:var(--ws-accent);">${{ag.title || tSiteTitle()}}</div>
        <div style="font-size:12px;color:var(--ws-muted);">${{ag.subtitle || "请输入访问口令"}}</div>
        <input type="password" id="wsGatePass" class="ws-sel" style="height:34px;width:100%;" placeholder="访问口令" />
        <div style="display:flex;gap:8px;">
          <button type="button" id="wsGateEnter" class="ws-btn" style="flex:1;height:32px;border-color:var(--ws-accent);color:var(--ws-accent);font-weight:600;">进入站点</button>
          ${{ag.allowGuest !== false ? `<button type="button" id="wsGateGuest" class="ws-btn" style="height:32px;">演示直通</button>` : ""}}
        </div>
        <div id="wsGateErr" style="font-size:11px;color:#F87171;"></div>
      </div>`;
      gate.querySelector("#wsGateEnter")?.addEventListener("click", () => {{
        const val = gate.querySelector("#wsGatePass")?.value || "";
        if (!ag.passcode || val === ag.passcode) {{
          sessionStorage.setItem(`ws_auth_${{WS_SITE.code}}`, "1");
          gate.style.display = "none";
        }} else {{
          gate.querySelector("#wsGateErr").textContent = "口令不正确";
        }}
      }});
      gate.querySelector("#wsGateGuest")?.addEventListener("click", () => {{
        sessionStorage.setItem(`ws_auth_${{WS_SITE.code}}`, "1");
        gate.style.display = "none";
      }});
    }}

    function renderHeader() {{
      const hd = cfg.header || {{}};
      const el = document.getElementById("wsHeader");
      const heroEl = document.getElementById("wsHeroBar");
      const kioskEl = document.getElementById("wsKioskPill");
      const ly = cfg.layout || "sidebar_left";
      const ui = I18N_UI[curLang] || I18N_UI["zh-CN"];

      if (ly === "kiosk_pure") {{
        el.style.display = "none";
        heroEl.style.display = "none";
        kioskEl.style.display = "flex";
        kioskEl.innerHTML = `<button type="button" class="ws-btn" id="wsKPrev">${{ui.prev}}</button><button type="button" class="ws-btn" id="wsKNext">${{ui.next}}</button><button type="button" class="ws-btn" id="wsKFull">${{ui.full}}</button>`;
        kioskEl.querySelector("#wsKPrev")?.addEventListener("click", () => stepNode(-1));
        kioskEl.querySelector("#wsKNext")?.addEventListener("click", () => stepNode(1));
        kioskEl.querySelector("#wsKFull")?.addEventListener("click", () => document.documentElement.requestFullscreen?.());
        return;
      }}
      kioskEl.style.display = "none";
      if (hd.visible === false) {{ el.style.display = "none"; return; }}
      el.style.display = "flex";
      el.style.height = `${{Math.max(38, Math.min(68, Number(hd.height || 48)))}}px`;
      el.className = `ws-header ${{hd.style || "glass"}} ${{ly === "command_center" ? "command-arc" : ""}} ${{hd.titleAlign === "center" || ly === "command_center" ? "align-center" : ""}}`;

      const logoObj = WS_LOGOS.find((x) => x.id === hd.logoPreset) || WS_LOGOS[0];
      const logoHtml = hd.logoUrl ? `<img src="${{hd.logoUrl}}" alt="logo" />` : (logoObj ? logoObj.svg : "");
      let topNavHtml = "";
      if (ly === "top_nav" || ly === "hero_banner") {{
        topNavHtml = `<div class="ws-top-nav">${{allLeaves.map((n) => `<button type="button" class="ws-top-nav-btn ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{n.id}}">${{tNode(n)}}</button>`).join("")}}</div>`;
      }} else if (ly === "mix_top_side") {{
        topNavHtml = `<div class="ws-top-nav">${{(cfg.navTree || []).map((g) => `<button type="button" class="ws-top-nav-btn ${{g.id === activeGroupId ? "active" : ""}}" data-grp-id="${{g.id}}">${{tNode(g)}}</button>`).join("")}}</div>`;
      }}

      const needMenuBtn = !["top_nav", "command_center", "carousel_wall", "hero_banner"].includes(ly) && cfg.sidebar?.collapsible !== false;
      const langs = cfg.i18n?.enabledLangs || ["zh-CN", "en-US", "ru-RU"];
      el.innerHTML = `
        ${{needMenuBtn ? `<button type="button" class="ws-btn" id="wsToggleSide">${{ui.menu}}</button>` : ""}}
        <div class="ws-brand">
          <div class="ws-logo">${{logoHtml}}</div>
          <div class="ws-title-wrap">
            <div class="ws-title">${{tSiteTitle()}}</div>
            ${{cfg.site?.subtitle ? `<div class="ws-sub">${{cfg.site.subtitle}}</div>` : ""}}
          </div>
        </div>
        ${{topNavHtml}}
        <div class="ws-actions">
          ${{hd.statusBadge ? `<span class="ws-badge">${{hd.statusBadge}}</span>` : ""}}
          ${{hd.showClock !== false ? `<span class="ws-clock" id="wsClock"></span>` : ""}}
          ${{hd.showLangSwitch !== false && langs.length > 1 ? `<select class="ws-sel" id="wsLangSel">${{langs.map((l) => `<option value="${{l}}" ${{l === curLang ? "selected" : ""}}>${{l}}</option>`).join("")}}</select>` : ""}}
          ${{hd.showThemeSwitch !== false ? `<select class="ws-sel" id="wsThemeSel">${{WS_THEMES.map((t) => `<option value="${{t.id}}" ${{t.id === curTheme ? "selected" : ""}}>${{t.name}}</option>`).join("")}}</select>` : ""}}
          ${{hd.showRefresh !== false ? `<button type="button" class="ws-btn" id="wsRefreshBtn">${{ui.refresh}}</button>` : ""}}
          ${{hd.showFullscreen !== false ? `<button type="button" class="ws-btn" id="wsFullBtn">${{ui.full}}</button>` : ""}}
        </div>`;

      if (ly === "hero_banner") {{
        heroEl.style.display = "block";
        heroEl.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div><div style="font-size:18px;font-weight:700;">${{tSiteTitle()}}</div><div style="font-size:12px;color:var(--ws-muted);margin-top:2px;">${{cfg.site?.subtitle || ""}}</div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${{allLeaves.slice(0, 4).map((n) => `<button type="button" class="ws-btn" data-nav-id="${{n.id}}">${{tNode(n)}}</button>`).join("")}}</div>
        </div>`;
        heroEl.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => selectNode(b.dataset.navId)));
      }} else {{
        heroEl.style.display = "none";
      }}

      el.querySelector("#wsToggleSide")?.addEventListener("click", () => {{ sideCollapsed = !sideCollapsed; renderSidebar(); }});
      el.querySelector("#wsLangSel")?.addEventListener("change", (e) => {{ curLang = e.target.value; renderAllChrome(); }});
      el.querySelector("#wsThemeSel")?.addEventListener("change", (e) => {{ curTheme = e.target.value; applyThemeAndBg(); }});
      el.querySelector("#wsRefreshBtn")?.addEventListener("click", () => loadActiveNode());
      el.querySelector("#wsFullBtn")?.addEventListener("click", () => {{
        if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
        else document.exitFullscreen?.();
      }});
      el.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => selectNode(b.dataset.navId)));
      el.querySelectorAll("[data-grp-id]").forEach((b) => b.addEventListener("click", () => {{
        activeGroupId = b.dataset.grpId;
        renderHeader();
        renderSidebar();
      }}));
    }}

    function renderSidebar() {{
      const ly = cfg.layout || "sidebar_left";
      const bodyEl = document.getElementById("wsBody");
      const sb = document.getElementById("wsSidebar");
      const rail = document.getElementById("wsRail");
      const dock = document.getElementById("wsDock");
      const tabbar = document.getElementById("wsTabbar");
      const ui = I18N_UI[curLang] || I18N_UI["zh-CN"];

      bodyEl.className = `ws-body ${{ly === "sidebar_right" ? "side-right" : ""}}`;

      // 指挥舱底部浮坞 & 展厅自动轮播控制坞
      if (ly === "command_center" || ly === "carousel_wall") {{
        sb.style.display = "none";
        rail.style.display = "none";
        dock.style.display = "flex";
        dock.innerHTML = (ly === "carousel_wall"
          ? `<button type="button" class="ws-btn" id="wsCarPrev">${{ui.prev}}</button><button type="button" class="ws-btn" id="wsCarToggle">${{carouselPlaying ? ui.pause : ui.play}}</button><button type="button" class="ws-btn" id="wsCarNext">${{ui.next}}</button>`
          : "") + allLeaves.map((n) => `<button type="button" class="ws-top-nav-btn ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{n.id}}">${{tNode(n)}}</button>`).join("");
        dock.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => selectNode(b.dataset.navId)));
        dock.querySelector("#wsCarPrev")?.addEventListener("click", () => stepNode(-1));
        dock.querySelector("#wsCarNext")?.addEventListener("click", () => stepNode(1));
        dock.querySelector("#wsCarToggle")?.addEventListener("click", () => {{ carouselPlaying = !carouselPlaying; renderSidebar(); }});
        tabbar.style.display = "none";
        return;
      }}
      dock.style.display = "none";

      // 双栏窄轨
      if (ly === "dual_rail") {{
        rail.style.display = "flex";
        rail.innerHTML = (cfg.navTree || []).map((g, i) => `<button type="button" class="ws-rail-btn ${{g.id === activeGroupId ? "active" : ""}}" data-rail-grp="${{g.id}}" title="${{tNode(g)}}"><span>${{["◈","▣","▦","▤"][i%4]}}</span><span style="max-width:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${{tNode(g).slice(0,3)}}</span></button>`).join("");
        rail.querySelectorAll("[data-rail-grp]").forEach((b) => b.addEventListener("click", () => {{ activeGroupId = b.dataset.railGrp; renderSidebar(); }}));
      }} else {{
        rail.style.display = "none";
      }}

      // 多页签工作台 TabBar
      if (ly === "multi_tabs") {{
        tabbar.style.display = "flex";
        tabbar.innerHTML = openTabs.map((tid) => {{
          const nd = allLeaves.find((x) => x.id === tid);
          if (!nd) return "";
          return `<div class="ws-tab ${{tid === curNodeId ? "active" : ""}}" data-tab-open="${{tid}}"><span>${{tNode(nd)}}</span>${{openTabs.length > 1 ? `<span data-tab-close="${{tid}}" style="opacity:0.65;">✕</span>` : ""}}</div>`;
        }}).join("");
        tabbar.querySelectorAll("[data-tab-open]").forEach((tEl) => tEl.addEventListener("click", (e) => {{
          const cls = e.target.closest("[data-tab-close]");
          if (cls) {{
            const cid = cls.dataset.tabClose;
            openTabs = openTabs.filter((x) => x !== cid);
            if (curNodeId === cid && openTabs.length) selectNode(openTabs[openTabs.length - 1]);
            else renderSidebar();
            return;
          }}
          selectNode(tEl.dataset.tabOpen);
        }}));
      }} else {{
        tabbar.style.display = "none";
      }}

      if (["top_nav", "hero_banner", "kiosk_pure"].includes(ly)) {{
        sb.style.display = "none";
        return;
      }}
      sb.style.display = "flex";
      const sw = Math.max(170, Math.min(320, Number(cfg.sidebar?.width || 236)));
      sb.style.width = `${{sw}}px`;
      sb.className = `ws-sidebar ${{ly === "floating_drawer" ? "drawer" : ""}} ${{sideCollapsed ? "collapsed" : ""}}`;

      const treeData = (ly === "mix_top_side" || ly === "dual_rail")
        ? ((cfg.navTree || []).filter((g) => g.id === activeGroupId))
        : (cfg.navTree || []);

      const renderTree = (nodes) => (nodes || []).filter((x) => !x.hidden).map((n) => {{
        if (n.nodeType === "group" || Array.isArray(n.children)) {{
          return `<div class="ws-grp"><div class="ws-grp-hd">${{tNode(n)}}</div>${{renderTree(n.children || [])}}</div>`;
        }}
        const ico = n.icon === "sheet" ? "▦" : n.icon === "doc" ? "▤" : n.icon === "link" ? "↗" : "▣";
        const bdg = n.badge ? `<span class="ws-node-badge">${{n.badge}}</span>` : "";
        return `<button type="button" class="ws-nav-item ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{n.id}}" data-kw="${{(tNode(n) + " " + (n.targetCode || "")).toLowerCase()}}"><span>${{ico}}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${{tNode(n)}}</span>${{bdg}}</button>`;
      }}).join("");

      sb.innerHTML = `
        ${{cfg.sidebar?.showSearch !== false ? `<div class="ws-side-search"><input type="search" id="wsSideSearch" placeholder="${{ui.search}}" /></div>` : ""}}
        <div class="ws-nav-list">
          ${{ly === "split_portal" ? `<button type="button" class="ws-nav-item ${{curNodeId === "__portal__" ? "active" : ""}}" data-nav-id="__portal__"><span>❖</span><span>${{ui.portal}}</span></button>` : ""}}
          ${{renderTree(treeData)}}
        </div>`;

      sb.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => {{
        selectNode(b.dataset.navId);
        if (ly === "floating_drawer") {{ sideCollapsed = true; renderSidebar(); }}
      }}));
      sb.querySelector("#wsSideSearch")?.addEventListener("input", (e) => {{
        const q = e.target.value.trim().toLowerCase();
        sb.querySelectorAll(".ws-nav-item").forEach((it) => {{ it.style.display = !q || (it.dataset.kw || "").includes(q) ? "" : "none"; }});
      }});
    }}

    function renderBreadcrumb() {{
      const el = document.getElementById("wsCrumb");
      if (cfg.interaction?.showBreadcrumb === false || cfg.layout === "kiosk_pure") {{ el.style.display = "none"; return; }}
      const nd = allLeaves.find((x) => x.id === curNodeId);
      if (!nd) {{ el.style.display = "none"; return; }}
      el.style.display = "block";
      el.textContent = `${{tSiteTitle()}}  /  ${{tNode(nd)}}`;
    }}

    function renderAllChrome() {{
      renderAnnouncementAndFooter();
      renderHeader();
      renderSidebar();
      renderBreadcrumb();
    }}

    function stepNode(delta) {{
      if (!allLeaves.length) return;
      const idx = Math.max(0, allLeaves.findIndex((x) => x.id === curNodeId));
      const next = allLeaves[(idx + delta + allLeaves.length) % allLeaves.length];
      if (next) selectNode(next.id);
    }}

    function selectNode(nid) {{
      const nd = allLeaves.find((x) => x.id === nid);
      if (nd && nd.openMode === "newtab" && nd.url) {{ window.open(nd.url, "_blank", "noopener"); return; }}
      curNodeId = nid;
      if (nid !== "__portal__" && !openTabs.includes(nid)) openTabs.push(nid);
      renderAllChrome();
      loadActiveNode();
    }}

    async function loadActiveNode() {{
      if (activeRuntime?.destroy) {{
        try {{ activeRuntime.destroy(); }} catch {{}}
        activeRuntime = null;
      }}
      const host = document.getElementById("wsStageHost");
      if (curNodeId === "__portal__") {{
        host.innerHTML = `<div class="ws-portal-grid">${{allLeaves.map((n) => `<div class="ws-portal-card" data-open-nid="${{n.id}}"><div style="font-weight:700;margin-bottom:6px;">${{tNode(n)}}</div><div style="font-size:11px;color:var(--ws-muted);">${{n.nodeType}} · ${{n.targetCode || ""}}</div></div>`).join("")}}</div>`;
        host.querySelectorAll("[data-open-nid]").forEach((c) => c.addEventListener("click", () => selectNode(c.dataset.openNid)));
        return;
      }}
      const node = allLeaves.find((x) => x.id === curNodeId);
      if (!node) {{ host.innerHTML = `<div class="ws-empty">${{(I18N_UI[curLang] || I18N_UI["zh-CN"]).empty}}</div>`; return; }}
      if (node.nodeType === "iframe" && node.url) {{
        host.innerHTML = `<iframe class="ws-ext-frame" src="${{node.url}}"></iframe>`;
        return;
      }}

      const apiBase = (cfg.site?.apiBase || "").replace(/\\/$/, "");
      if (WS_STANDALONE && !apiBase) {{
        const snap = (WS_SNAPSHOT.pages || {{}})[node.targetCode || node.id] || {{}};
        host.innerHTML = `<div style="padding:20px;max-width:980px;width:100%;margin:0 auto;">
          <h2 style="margin-bottom:8px;">${{tNode(node)}}</h2>
          <div style="font-size:12px;color:var(--ws-muted);margin-bottom:14px;">离线静态发布包快照模式 · 类型: ${{node.nodeType}} · 编码: ${{node.targetCode || "—"}}</div>
          <pre style="padding:14px;border-radius:8px;border:1px solid var(--ws-border);background:var(--ws-surface);overflow:auto;max-height:70vh;font-size:12px;">${{JSON.stringify(snap, null, 2)}}</pre>
        </div>`;
        return;
      }}

      const qParams = {{}};
      if (node.queryParams) {{
        new URLSearchParams(node.queryParams.replace(/^\\?/, "")).forEach((v, k) => {{ qParams[k] = v; }});
      }}

      if (node.nodeType === "dashboard" && node.targetId) {{
        host.innerHTML = `<div class="ws-empty">正在加载大屏...</div>`;
        try {{
          const [dRes, dataRes] = await Promise.all([
            fetch(`${{apiBase}}/api/dashboards/${{node.targetId}}`),
            fetch(`${{apiBase}}/api/dashboards/${{node.targetId}}/data`, {{ method: "POST", headers: {{ "Content-Type": "application/json" }}, body: JSON.stringify({{ params: qParams }}) }}),
          ]);
          if (!dRes.ok) throw new Error(`大屏定义加载失败 HTTP ${{dRes.status}}`);
          const dash = await dRes.json();
          const dataPack = dataRes.ok ? await dataRes.json() : {{}};
          const dcfg = dash.config || {{}};
          const datasetsMap = dataPack.datasets || {{}};
          const pages = Array.isArray(dcfg.pages) && dcfg.pages.length ? dcfg.pages : [{{ widgets: dcfg.widgets || [] }}];
          const widgets = pages[0].widgets || dcfg.widgets || [];
          const cw = Number(dcfg.width || 1280), ch = Number(dcfg.height || 720);
          const bgStyle = dcfg.bgColor || "transparent";
          host.innerHTML = `<div id="wsCanvasStage" class="bi-canvas" style="position:relative;width:${{cw}}px;height:${{ch}}px;background:${{bgStyle}};transform-origin:top left;flex-shrink:0;"></div>`;
          const stage = document.getElementById("wsCanvasStage");
          const fit = () => {{
            const sc = Math.min((host.clientWidth - 12) / cw, (host.clientHeight - 12) / ch);
            stage.style.transform = `scale(${{Math.max(0.25, sc)}})`;
          }};
          fit();
          window.onresize = fit;
          const RT = window.__WS_RUNTIME;
          if (RT?.renderScreenWithContainers && RT?.renderBiWidget) {{
            const runtime = RT.ScreenRuntime ? new RT.ScreenRuntime({{
              config: dcfg,
              widgets,
              datasetsMap,
              canvasEl: stage,
              dashboardId: dash.id,
              interactive: true,
            }}) : null;
            activeRuntime = runtime;
            const containerTypes = RT.CONTAINER_WIDGET_TYPES || new Set(["container_tabs", "container_panel", "container_scroll", "container_splitter"]);
            const noHeadTypes = new Set(["kpi", "text", "decoration", "shape", "image", "clock", "marquee", "countdown", "video", "iframe"]);
            const createWidgetNode = (w) => {{
              const el = document.createElement("div");
              const isDeco = w.type === "decoration" || w.type === "shape";
              const isCtrl = String(w.type || "").startsWith("ctrl_");
              el.className = `bi-widget ${{(w.style || {{}}).frame === "tech" ? "frame-tech" : ""}} ${{isDeco ? "is-deco" : ""}} ${{isCtrl ? "is-qctrl" : ""}}`.trim();
              el.dataset.wid = w.id;
              el.dataset.wtype = w.type || "";
              el.style.position = "absolute";
              el.style.left = `${{w.x || 0}}px`;
              el.style.top = `${{w.y || 0}}px`;
              el.style.width = `${{w.w || 320}}px`;
              el.style.height = `${{w.h || 200}}px`;
              el.style.zIndex = String(w.zIndex || 1);
              const showHead = !noHeadTypes.has(w.type) && (w.style || {{}}).showHeader !== false && w.title;
              if (showHead) {{
                const head = document.createElement("div");
                head.className = "bi-widget-head";
                head.innerHTML = `<span class="bi-widget-title">${{w.title || ""}}</span>`;
                el.appendChild(head);
              }}
              const body = document.createElement("div");
              body.className = "bi-widget-body";
              el.appendChild(body);
              if (!containerTypes.has(w.type)) {{
                requestAnimationFrame(() => RT.renderBiWidget(body, w, datasetsMap, {{
                  interactive: true,
                  runtime,
                  onSignal: (srcW, sig, payload) => runtime?.emit?.(srcW.id, sig, payload),
                }}));
              }}
              return el;
            }};
            RT.renderScreenWithContainers(stage, widgets, createWidgetNode, {{ runtime, datasetsMap, designMode: false }});
            runtime?.startTimers?.();
          }}
        }} catch (err) {{
          host.innerHTML = `<div class="ws-empty">大屏加载失败: ${{err.message || err}}</div>`;
        }}
      }} else if ((node.nodeType === "document" || node.nodeType === "report") && node.targetId) {{
        const label = node.nodeType === "document" ? "文档" : "表单";
        host.innerHTML = `<div class="ws-empty">正在生成${{label}}预览...</div>`;
        try {{
          const ep = node.nodeType === "document"
            ? `${{apiBase}}/api/documents/${{node.targetId}}/export`
            : `${{apiBase}}/api/reports/${{node.targetId}}/export`;
          const resp = await fetch(ep, {{
            method: "POST",
            headers: {{ "Content-Type": "application/json" }},
            body: JSON.stringify({{ format: "html", params: qParams }}),
          }});
          if (!resp.ok) throw new Error(`HTTP ${{resp.status}}`);
          const htmlText = await resp.text();
          host.innerHTML = `<iframe class="ws-doc-frame"></iframe>`;
          host.querySelector("iframe").srcdoc = htmlText;
        }} catch (err) {{
          host.innerHTML = `<div class="ws-empty">${{label}}加载失败: ${{err.message || err}}</div>`;
        }}
      }} else {{
        host.innerHTML = `<div class="ws-empty">未绑定有效模板</div>`;
      }}
    }}

    // 接收网站设计器的实时热更新补丁（0ms 无刷新更新风格、布局、顶栏、底图与目录树）
    window.addEventListener("message", (ev) => {{
      const d = ev.data;
      if (!d || d.type !== "ws-live-patch" || !d.config) return;
      const prevNodeId = curNodeId;
      cfg = d.config;
      curTheme = cfg.theme || curTheme;
      if (cfg.i18n?.defaultLang && !(cfg.i18n.enabledLangs || []).includes(curLang)) curLang = cfg.i18n.defaultLang;
      allLeaves = flattenLeaves(cfg.navTree || []);
      if (!allLeaves.find((x) => x.id === curNodeId) && curNodeId !== "__portal__") {{
        curNodeId = cfg.site?.defaultNodeId || (allLeaves[0]?.id || "");
      }}
      if (!activeGroupId && (cfg.navTree || []).length) activeGroupId = cfg.navTree[0].id;
      applyThemeAndBg();
      renderAuthGateIfNeeded();
      renderAllChrome();
      if (curNodeId !== prevNodeId) loadActiveNode();
    }});

    setInterval(() => {{
      const ck = document.getElementById("wsClock");
      if (ck) ck.textContent = new Date().toLocaleTimeString("zh-CN", {{ hour12: false }});
    }}, 1000);

    const autoPlaySec = Number(cfg.interaction?.autoPlaySec || 0);
    if (autoPlaySec >= 5 || cfg.layout === "carousel_wall") {{
      carouselTimer = setInterval(() => {{ if (carouselPlaying) stepNode(1); }}, Math.max(5, autoPlaySec || 20) * 1000);
    }}
    const autoRefSec = Number(cfg.interaction?.autoRefreshSec || 0);
    if (autoRefSec >= 5) {{
      setInterval(() => loadActiveNode(), autoRefSec * 1000);
    }}
    if (cfg.interaction?.enableHotkeys !== false) {{
      window.addEventListener("keydown", (e) => {{
        if (e.altKey && e.key === "ArrowLeft") {{ e.preventDefault(); stepNode(-1); }}
        else if (e.altKey && e.key === "ArrowRight") {{ e.preventDefault(); stepNode(1); }}
      }});
    }}

    applyThemeAndBg();
    renderAuthGateIfNeeded();
    renderAllChrome();
    if (window.__WS_RUNTIME || WS_STANDALONE) loadActiveNode();
    else window.addEventListener("ws-runtime-ready", () => loadActiveNode(), {{ once: true }});
  </script>
</body>
</html>"""


def build_web_site_package_zip(site_id: int, include_runtime: bool = False) -> tuple[str, bytes]:
    """将指定 Web 站点一键打包为标准可独立部署的 ZIP 发布包（可选内含静态运行时）。"""
    site = get_web_site(site_id)
    if not site:
        raise ValueError("站点不存在")

    cfg = copy.deepcopy(site.get("config") or {})
    assets_to_pack: list[tuple[str, bytes]] = []
    uploads_dir = get_uploads_dir()

    def _bundle_upload_url(url: str, prefix: str) -> str:
        m = re.search(r"/api/uploads/([a-zA-Z0-9._-]+)", str(url or ""))
        if not m:
            return url
        uid = m.group(1)
        for cand in uploads_dir.glob(f"{uid}*"):
            if cand.is_file():
                rel = f"assets/{prefix}_{cand.name}"
                assets_to_pack.append((rel, cand.read_bytes()))
                return rel
        return url

    if isinstance(cfg.get("header"), dict) and cfg["header"].get("logoUrl"):
        cfg["header"]["logoUrl"] = _bundle_upload_url(cfg["header"]["logoUrl"], "logo")
    if isinstance(cfg.get("background"), dict) and cfg["background"].get("imageUrl"):
        cfg["background"]["imageUrl"] = _bundle_upload_url(cfg["background"]["imageUrl"], "bg")

    pages_snapshot: dict[str, Any] = {}
    leaves = _flatten_nav_leaves(cfg.get("navTree") or [])
    with get_meta_conn() as conn:
        for lf in leaves:
            ntype, tid, tcode = lf.get("nodeType"), lf.get("targetId"), lf.get("targetCode") or lf.get("id")
            if ntype == "dashboard" and tid:
                r = conn.execute("SELECT id, code, name, category, config_json FROM dashboards WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    pages_snapshot[tcode] = {"type": "dashboard", "id": r["id"], "code": r["code"], "name": r["name"], "category": r["category"], "config": json.loads(r["config_json"] or "{}")}
            elif ntype == "report" and tid:
                r = conn.execute("SELECT id, code, name FROM reports WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    pages_snapshot[tcode] = {"type": "report", "id": r["id"], "code": r["code"], "name": r["name"]}
            elif ntype == "document" and tid:
                r = conn.execute("SELECT id, code, name FROM documents WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    pages_snapshot[tcode] = {"type": "document", "id": r["id"], "code": r["code"], "name": r["name"]}

    site_for_pkg = {**site, "config": cfg}
    snapshot_bundle = {"exported_at": _now_str(), "site": {"code": site["code"], "name": site["name"], "scene_code": site["scene_code"]}, "config": cfg, "pages": pages_snapshot}
    index_html = render_published_site_html(site_for_pkg, standalone=True, snapshot_bundle=snapshot_bundle)

    start_py = """#!/usr/bin/env python3
\"\"\"一键本地启动已打包的 Report Web 站点（零依赖，默认端口 8088）。\"\"\"
import http.server, socketserver, webbrowser
PORT = 8088
with socketserver.TCPServer(("127.0.0.1", PORT), http.server.SimpleHTTPRequestHandler) as httpd:
    print(f"Report Web Site running at http://127.0.0.1:{PORT}")
    webbrowser.open(f"http://127.0.0.1:{PORT}")
    httpd.serve_forever()
"""
    nginx_conf = f"""# Nginx 独立站点部署示例（站点：{site['code']}）
server {{
    listen 80;
    server_name _;
    root /var/www/site_{site['code']};
    index index.html;
    location / {{ try_files $uri $uri/ /index.html; }}
    # location /api/ {{ proxy_pass http://127.0.0.1:18085/api/; }}
}}
"""
    deploy_md = f"""# {site['name']}（独立发布包）

- 站点编码：`{site['code']}` · 场景：`{site['scene_code']}` · 打包时间：`{_now_str()}`
- 启动方式：解压后运行 `python start_site.py` 或部署至 Nginx/IIS 根目录。
"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("index.html", index_html.encode("utf-8"))
        zf.writestr("site_config.json", json.dumps(snapshot_bundle, ensure_ascii=False, indent=2).encode("utf-8"))
        zf.writestr("start_site.py", start_py.encode("utf-8"))
        zf.writestr("nginx.conf.example", nginx_conf.encode("utf-8"))
        zf.writestr("DEPLOY_README.md", deploy_md.encode("utf-8"))
        for rel_path, raw_bytes in assets_to_pack:
            zf.writestr(rel_path, raw_bytes)
        if include_runtime:
            fe_root = Path(__file__).resolve().parents[2] / "frontend"
            for sub in ("css/app.css", "vendor/echarts.min.js"):
                fp = fe_root / sub
                if fp.is_file():
                    zf.writestr(f"static/{sub}", fp.read_bytes())
            js_dir = fe_root / "js"
            if js_dir.is_dir():
                for jf in js_dir.glob("*.js"):
                    zf.writestr(f"static/js/{jf.name}", jf.read_bytes())

    return f"site_{site['code']}.zip", buf.getvalue()
