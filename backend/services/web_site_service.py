"""v22.1 Web 场景建站与一键打包发布服务（与 sheet / screen / doc 并列第四大创作与交付引擎）。

v22.1 深度增强：
- 12 套专业主题皮肤 + 12 套布局壳层模板 + 10 套科技底图预设 + 10 套行业 Logo SVG 预设；
- 覆盖平台全部 14 大应用场景的专属建站预设模板（三语标题、推荐皮肤/布局/底图/Logo/页脚）与 6 套不同风格开箱示范站；
- 支持 Design Tokens 自由配色/字体/圆角覆盖、顶部公告跑马灯、底部版权页脚、访问口令门禁页、展厅自动轮播、全局定时刷新、快捷键翻页、目录节点角标/参数透传与站点一键克隆；
- 支持 `/site/{site_code}` 实时在线运行与 `site_{code}.zip` 一键独立部署打包下载。
"""

from __future__ import annotations

import copy
import hashlib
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


_CATEGORY_CN_MAP: dict[str, str] = {
    "screen": "监控大屏",
    "overview": "监控大屏",
    "dashboard": "监控大屏",
    "monitor": "监控大屏",
    "bi": "监控大屏",
    "analytics": "经营分析",
    "business": "经营分析",
    "finance": "经营分析",
    "sales": "经营分析",
    "interactive": "交互调控台",
    "qt_interactive": "交互调控台",
    "qt": "交互调控台",
    "control": "交互调控台",
    "qt专业调控台": "交互调控台",
    "ts_curve": "时序曲线",
    "curve": "时序曲线",
    "tsdb": "时序曲线",
    "digital_twin": "三维与拓扑",
    "topo": "三维与拓扑",
    "3d": "三维与拓扑",
    "开源3d与专业引擎": "三维与拓扑",
    "gis": "空间地理",
    "gis_l7": "空间地理",
    "gis_deck": "空间地理",
    "map": "空间地理",
    "ai_auto": "AI 智能看板",
    "ai": "AI 智能看板",
}

_LEADING_EMOJI_RE = re.compile(r"^[\U0001F300-\U0001FAFF\u2600-\u27BF\u2300-\u23FF\s]+")


def _normalize_category_label(raw_cat: str) -> str:
    s = str(raw_cat or "").strip()
    if not s:
        return "监控大屏"
    return _CATEGORY_CN_MAP.get(s.lower(), s)


def _clean_node_title(raw_title: str) -> str:
    s = _LEADING_EMOJI_RE.sub("", str(raw_title or "")).strip()
    return s or str(raw_title or "").strip()


def _normalize_nav_tree_items(nav_tree: list[dict[str, Any]], depth: int = 0) -> list[dict[str, Any]]:
    """递归清洗多级目录树（支持最多 3 级嵌套）：合并同义分组、清理冗余 Emoji、自动去除空分组。"""
    grouped: dict[str, dict[str, Any]] = {}
    out: list[dict[str, Any]] = []
    for n in (nav_tree or []):
        if not isinstance(n, dict) or n.get("hidden"):
            continue
        if (n.get("nodeType") == "group" or isinstance(n.get("children"), list)) and depth < 2:
            cleaned_children = _normalize_nav_tree_items(n.get("children") or [], depth + 1)
            if not cleaned_children:
                continue
            cn_title = _normalize_category_label(str(n.get("title") or "监控大屏")) if depth == 0 else _clean_node_title(str(n.get("title") or "子分组"))
            if depth == 0 and cn_title in grouped:
                grouped[cn_title]["children"].extend(cleaned_children)
            else:
                g_copy = {**n, "nodeType": "group", "title": cn_title, "children": cleaned_children}
                if depth == 0:
                    grouped[cn_title] = g_copy
                out.append(g_copy)
        else:
            cc = dict(n)
            cc["title"] = _clean_node_title(str(cc.get("title") or ""))
            out.append(cc)
    return out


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
        cat = _normalize_category_label(str(d["category"] or "监控大屏"))
        nid = f"nav_dash_{d['id']}"
        clean_t = _clean_node_title(str(d["name"]))
        if not first_leaf_id:
            first_leaf_id = nid
        cat_map.setdefault(cat, []).append({
            "id": nid,
            "title": clean_t,
            "titleEn": clean_t,
            "titleRu": clean_t,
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
        if not children:
            continue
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
            "bundleRuntime": True,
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
            "minWidth": 170,
            "maxWidth": 380,
            "displayMode": "docked",  # docked | floating
            "collapsible": True,
            "resizable": True,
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


def _prepare_site_config_for_store(cfg: dict[str, Any], site_code: str, prev_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """落库前将 authGate.passcode 哈希化为站点加盐 SHA-256，保留既有哈希并永不落盘明文口令。"""
    out = copy.deepcopy(cfg or {})
    ag = out.get("authGate")
    if isinstance(ag, dict):
        raw_pass = str(ag.get("passcode") or "")
        prev_ag = (prev_cfg or {}).get("authGate") if isinstance(prev_cfg, dict) else {}
        if raw_pass:
            ag["passcodeHash"] = hashlib.sha256(f"ws_gate_v24:{site_code}:{raw_pass}".encode("utf-8")).hexdigest()
        elif not ag.get("passcodeHash") and isinstance(prev_ag, dict) and prev_ag.get("passcodeHash"):
            ag["passcodeHash"] = prev_ag["passcodeHash"]
        ag.pop("passcode", None)
        ag.pop("passcodeFnv", None)
        ag["hasPasscode"] = bool(ag.get("passcodeHash"))
    return out


def _assert_site_tenant(row: Any) -> None:
    """生产模式下校验站点多租户归属，阻断跨租户读写与删除。"""
    from backend.services.auth_service import get_current_user_ctx, get_runtime_mode

    if get_runtime_mode() != "prod":
        return
    uctx = get_current_user_ctx()
    if str(uctx.get("role") or "") == "admin":
        return
    row_tenant = str(row["tenant_id"] or "default") if "tenant_id" in row.keys() else "default"
    user_tenant = str(uctx.get("tenant_id") or "default")
    if row_tenant != user_tenant and row_tenant != "default":
        raise PermissionError("跨租户访问被拒绝：无权操作其他租户的 Web 站点")


def _row_to_dict(row: Any) -> dict[str, Any]:
    try:
        cfg = json.loads(row["config_json"] or "{}")
    except Exception:
        cfg = {}
    if isinstance(cfg, dict) and isinstance(cfg.get("authGate"), dict):
        ag = cfg["authGate"]
        raw_pass = str(ag.get("passcode") or "")
        if raw_pass and not ag.get("passcodeHash"):
            ag["passcodeHash"] = hashlib.sha256(f"ws_gate_v24:{row['code']}:{raw_pass}".encode("utf-8")).hexdigest()
        ag.pop("passcode", None)
        ag.pop("passcodeFnv", None)
        ag["hasPasscode"] = bool(ag.get("passcodeHash"))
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
    from backend.services.auth_service import get_current_user_ctx, get_runtime_mode

    clauses = ["deleted_at = ''"]
    params: list[Any] = []
    if scene_code and scene_code != "all":
        clauses.append("scene_code = ?")
        params.append(scene_code)
    if get_runtime_mode() == "prod":
        uctx = get_current_user_ctx()
        if str(uctx.get("role") or "") != "admin":
            clauses.append("(tenant_id = ? OR tenant_id = '' OR tenant_id = 'default')")
            params.append(str(uctx.get("tenant_id") or "default"))
    sql = f"SELECT * FROM web_sites WHERE {' AND '.join(clauses)} ORDER BY updated_at DESC, id DESC"
    with get_meta_conn() as conn:
        rows = conn.execute(sql, tuple(params)).fetchall()
        return [_row_to_dict(r) for r in rows]


def get_web_site(site_id: int) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        if not row:
            return None
        _assert_site_tenant(row)
        return _row_to_dict(row)


def get_web_site_by_code(code: str) -> dict[str, Any] | None:
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE code = ? AND deleted_at = ''", (str(code),)).fetchone()
        return _row_to_dict(row) if row else None


def create_web_site(payload: dict[str, Any]) -> dict[str, Any]:
    from backend.services.auth_service import get_current_user_ctx

    ts = _now_str()
    uctx = get_current_user_ctx()
    cur_tenant = str(uctx.get("tenant_id") or "default")
    cur_owner = str(uctx.get("username") or "admin")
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
        safe_cfg = _prepare_site_config_for_store(cfg, code)
        cur = conn.execute(
            """
            INSERT INTO web_sites (code, name, scene_code, status, description, config_json, published_at, tenant_id, owner_id, created_at, updated_at, deleted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
            """,
            (code, name, scene_code, status, desc, json.dumps(safe_cfg, ensure_ascii=False), ts if status == "published" else "", cur_tenant, cur_owner, ts, ts),
        )
        row = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(cur.lastrowid),)).fetchone()
        return _row_to_dict(row)


def update_web_site(site_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
    ts = _now_str()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        if not row:
            return None
        _assert_site_tenant(row)
        name = str(payload.get("name") if payload.get("name") is not None else row["name"]).strip() or row["name"]
        scene_code = str(payload.get("scene_code") or row["scene_code"]).strip() or "general"
        desc = str(payload.get("description") if payload.get("description") is not None else row["description"])
        cfg = payload.get("config")
        if isinstance(cfg, dict):
            try:
                prev_cfg = json.loads(row["config_json"] or "{}")
            except Exception:
                prev_cfg = {}
            safe_cfg = _prepare_site_config_for_store(cfg, str(row["code"]), prev_cfg=prev_cfg)
            cfg_json = json.dumps(safe_cfg, ensure_ascii=False)
        else:
            cfg_json = row["config_json"]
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
        _assert_site_tenant(row)
        conn.execute("UPDATE web_sites SET status=?, published_at=?, updated_at=? WHERE id=?", (status, ts if publish else "", ts, int(site_id)))
        updated = conn.execute("SELECT * FROM web_sites WHERE id = ?", (int(site_id),)).fetchone()
        return _row_to_dict(updated)


def delete_web_site(site_id: int) -> bool:
    ts = _now_str()
    with get_meta_conn() as conn:
        row = conn.execute("SELECT * FROM web_sites WHERE id = ? AND deleted_at = ''", (int(site_id),)).fetchone()
        if not row:
            return False
        _assert_site_tenant(row)
        cur = conn.execute("UPDATE web_sites SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at=''", (ts, ts, int(site_id)))
        return cur.rowcount > 0


def _build_default_portal_home_node(cfg: dict[str, Any]) -> dict[str, Any]:
    """生成高展示度可视化门户欢迎首页节点（Hero + KPI 数字墙 + 业务卡片入口 + 联系信息）。"""
    site_m = cfg.get("site") or {}
    leaves = _flatten_nav_leaves(cfg.get("navTree") or [])
    first_dash = next((x for x in leaves if x.get("nodeType") == "dashboard"), leaves[0] if leaves else {})
    dash_cnt = sum(1 for x in leaves if x.get("nodeType") == "dashboard")
    rpt_cnt = sum(1 for x in leaves if x.get("nodeType") == "report")
    doc_cnt = sum(1 for x in leaves if x.get("nodeType") == "document")
    return {
        "id": "n_portal_home",
        "nodeType": "portal_blocks",
        "title": "门户首页",
        "titleEn": "Portal Home",
        "titleRu": "Главная",
        "icon": "home",
        "blocks": [
            {
                "kind": "hero",
                "title": site_m.get("title") or "可视化业务门户",
                "subtitle": site_m.get("subtitle") or "实时监测 · 交互调控 · 报表分析 · 动态文档一站式平台",
                "ctaText": f"立即进入 {first_dash.get('title') or '核心大屏'}",
                "ctaNodeId": first_dash.get("id") or "",
            },
            {
                "kind": "kpi_strip",
                "items": [
                    {"label": "可视化大屏", "value": str(dash_cnt), "unit": "套"},
                    {"label": "统计报表", "value": str(rpt_cnt), "unit": "张"},
                    {"label": "动态文档", "value": str(doc_cnt), "unit": "份"},
                    {"label": "系统可用率", "value": "99.9", "unit": "%"},
                ],
            },
            {
                "kind": "feature_cards",
                "title": "核心业务快捷入口",
                "items": [
                    {
                        "title": lf.get("title") or "业务页面",
                        "desc": f"{lf.get('nodeType')} · {lf.get('targetCode') or '点击直达'}",
                        "targetNodeId": lf.get("id") or "",
                    }
                    for lf in leaves[:6]
                ],
            },
            {
                "kind": "contact_card",
                "title": f"{site_m.get('title') or '运行保障中心'} · 值班与技术支持",
                "address": "7×24 小时实时运行监控与数据服务",
                "phone": "400-800-2026",
                "email": "ops@portal.local",
            },
        ],
    }


def generate_site_from_scene(
    scene_code: str,
    name: str = "",
    overwrite_code: str = "",
    layout: str = "",
    theme: str = "",
    subtitle: str = "",
    logo_preset: str = "",
    logo_url: str = "",
    include_portal_home: bool = False,
) -> dict[str, Any]:
    sc = str(scene_code or "general").strip() or "general"
    ts = _now_str()
    with get_meta_conn() as conn:
        cfg = build_default_site_config(conn, sc, name, layout_override=layout, theme_override=theme)
        if subtitle.strip():
            cfg.setdefault("site", {})["subtitle"] = subtitle.strip()
        if logo_url.strip():
            cfg.setdefault("header", {})["logoMode"] = "image"
            cfg["header"]["logoUrl"] = logo_url.strip()
        elif logo_preset.strip():
            cfg.setdefault("header", {})["logoMode"] = "preset"
            cfg["header"]["logoPreset"] = logo_preset.strip()
        if include_portal_home:
            home_node = _build_default_portal_home_node(cfg)
            cfg["navTree"] = [home_node] + list(cfg.get("navTree") or [])
            cfg.setdefault("site", {})["defaultNodeId"] = home_node["id"]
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


def _sanitize_auth_gate_cfg(cfg: dict[str, Any], site_code: str) -> None:
    """统一脱敏 authGate.passcode（无论 enabled 真假），生成带站点盐的 SHA-256 哈希并移除明文口令。"""
    if not isinstance(cfg, dict):
        return
    ag = cfg.get("authGate")
    if isinstance(ag, dict):
        raw_pass = str(ag.get("passcode") or "")
        if raw_pass:
            ag["passcodeHash"] = hashlib.sha256(f"ws_gate_v24:{site_code}:{raw_pass}".encode("utf-8")).hexdigest()
        ag.pop("passcode", None)
        ag.pop("passcodeFnv", None)


def render_published_site_html(
    site: dict[str, Any],
    standalone: bool = False,
    snapshot_bundle: dict[str, Any] | None = None,
    include_runtime: bool = True,
) -> str:
    """生成完整支持 12 主题、12 布局、门户区块页、Ctrl+K 全局搜索、安全门禁及开包即用双轨离线的独立网站 HTML。"""
    cfg = copy.deepcopy(site.get("config") or {})
    if isinstance(cfg.get("navTree"), list):
        cfg["navTree"] = _normalize_nav_tree_items(cfg["navTree"])

    # 安全加固：口令门禁不在前端 HTML 中暴露明文 passcode，统一使用站点加盐 SHA-256
    _sanitize_auth_gate_cfg(cfg, str(site.get("code") or ""))

    site_meta = cfg.get("site") or {}
    title = str(site_meta.get("title") or site.get("name") or "Report Web Portal")
    seo_desc = str(site_meta.get("seoDescription") or site_meta.get("subtitle") or "")
    favicon_url = str(site_meta.get("faviconUrl") or "").strip()
    custom_css = str((cfg.get("interaction") or {}).get("customCss") or "")
    custom_css_safe = re.sub(r"</\s*style", "<\\/style", custom_css, flags=re.IGNORECASE)
    themes_json = json.dumps(WEB_THEME_PRESETS, ensure_ascii=False)
    bgs_json = json.dumps(WEB_BG_PRESETS, ensure_ascii=False)
    logos_json = json.dumps(WEB_LOGO_PRESETS, ensure_ascii=False)
    site_json = json.dumps({"id": site.get("id"), "code": site.get("code"), "name": site.get("name"), "scene_code": site.get("scene_code"), "config": cfg}, ensure_ascii=False).replace("</", "<\\/")
    snap_json = json.dumps(snapshot_bundle or {}, ensure_ascii=False).replace("</", "<\\/")

    static_prefix = "./static" if standalone else "/static"
    load_runtime = (not standalone) or bool(include_runtime)
    favicon_tag = f'\n  <link rel="icon" href="{html.escape(favicon_url)}" />' if favicon_url else ""
    seo_tag = f'\n  <meta name="description" content="{html.escape(seo_desc[:200])}" />' if seo_desc else ""
    standalone_data_script = '\n  <script src="./data/site_bundle.js"></script>' if standalone else ""
    file_fallback_script = f'\n  <script src="{static_prefix}/js/ws_file_runtime.js"></script>' if (standalone and load_runtime) else ""
    online_head_links = (
        f"""  <link rel="stylesheet" href="{static_prefix}/css/themes.css" />
  <link rel="stylesheet" href="{static_prefix}/css/app.css" />
  <script src="{static_prefix}/vendor/echarts.min.js"></script>{standalone_data_script}{file_fallback_script}"""
        if load_runtime
        else f"{standalone_data_script}"
    )
    online_imports = (
        f"""
  <script type="module">
    import {{ ScreenRuntime, createScreenSharedState, getGlobalMemoryBus, renderScreenWithContainers }} from "{static_prefix}/js/screen_runtime.js";
    import {{ CONTAINER_WIDGET_TYPES }} from "{static_prefix}/js/widget_library.js";
    import {{ renderBiWidget }} from "{static_prefix}/js/charts.js";
    window.__WS_RUNTIME = {{ ScreenRuntime, createScreenSharedState, getGlobalMemoryBus, renderScreenWithContainers, CONTAINER_WIDGET_TYPES, renderBiWidget }};
    window.dispatchEvent(new CustomEvent("ws-runtime-ready"));
  </script>"""
        if load_runtime
        else ""
    )

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />{seo_tag}{favicon_tag}
  <title>{html.escape(title)}</title>
{online_head_links}
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html, body {{ width: 100%; height: 100%; overflow: hidden; font-size: 13px; font-family: var(--ws-font, "PingFang SC", "Microsoft YaHei", "Inter", system-ui, -apple-system, sans-serif); -webkit-font-smoothing: antialiased; background: var(--ws-bg, #071226); color: var(--ws-text, #E2E8F0); }}
    .ws-app button, .ws-app input, .ws-app select {{ font-family: inherit; }}
    ::-webkit-scrollbar {{ width: 6px; height: 6px; }}
    ::-webkit-scrollbar-track {{ background: transparent; }}
    ::-webkit-scrollbar-thumb {{ background: rgba(148,163,184,0.28); border-radius: 999px; }}
    ::-webkit-scrollbar-thumb:hover {{ background: rgba(148,163,184,0.48); }}
    .ws-bg-layer {{ position: fixed; inset: 0; z-index: 0; pointer-events: none; background-position: center; background-repeat: no-repeat; transition: all .25s ease; }}
    .ws-bg-overlay {{ position: fixed; inset: 0; z-index: 1; pointer-events: none; }}
    .ws-app {{ position: relative; z-index: 2; display: flex; flex-direction: column; width: 100%; height: 100%; }}
    .ws-ann {{ display: none; align-items: center; gap: 8px; padding: 3px 14px; font-size: 11.5px; flex-shrink: 0; border-bottom: 1px solid var(--ws-border); }}
    .ws-ann.info {{ background: rgba(14,165,233,0.14); color: var(--ws-accent); }}
    .ws-ann.warn {{ background: rgba(245,158,11,0.16); color: #FBBF24; }}
    .ws-ann.danger {{ background: rgba(239,68,68,0.18); color: #F87171; }}
    .ws-header {{ display: flex; align-items: center; gap: 10px; padding: 0 14px; background: var(--ws-header); border-bottom: 1px solid var(--ws-border); flex-shrink: 0; backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }}
    .ws-header.tech_border {{ box-shadow: inset 0 -2px 0 var(--ws-accent), 0 4px 18px rgba(0,0,0,0.22); }}
    .ws-header.command-arc {{ justify-content: space-between; border-bottom: 2px solid var(--ws-accent); background: linear-gradient(180deg, rgba(14,165,233,0.14), var(--ws-header)); }}
    .ws-brand {{ display: flex; align-items: center; gap: 9px; min-width: 0; }}
    .ws-logo {{ width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; color: var(--ws-accent); flex-shrink: 0; }}
    .ws-logo img {{ max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 6px; }}
    .ws-title-wrap {{ display: flex; flex-direction: column; min-width: 0; }}
    .ws-title {{ font-size: 16px; font-weight: 700; letter-spacing: 0.3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .ws-sub {{ font-size: 11px; color: var(--ws-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .ws-header.align-center .ws-brand {{ margin: 0 auto; }}
    .ws-top-nav {{ display: flex; align-items: center; gap: 4px; overflow-x: auto; flex: 1; margin: 0 10px; }}
    .ws-top-nav-btn {{ padding: 4px 10px; border-radius: var(--ws-radius, 7px); border: 1px solid transparent; background: transparent; color: var(--ws-text); font-size: 12px; cursor: pointer; white-space: nowrap; transition: background .16s ease, color .16s ease; }}
    .ws-top-nav-btn.active, .ws-top-nav-btn:hover {{ background: rgba(56,189,248,0.14); color: var(--ws-accent); font-weight: 600; }}
    .ws-actions {{ display: flex; align-items: center; gap: 6px; margin-left: auto; flex-shrink: 0; }}
    .ws-badge {{ padding: 2px 8px; border-radius: 999px; font-size: 11px; background: rgba(16,185,129,0.14); color: #34D399; border: 1px solid rgba(16,185,129,0.28); }}
    .ws-clock {{ font-family: "JetBrains Mono", Consolas, monospace; font-variant-numeric: tabular-nums; font-size: 12px; color: var(--ws-muted); padding: 0 4px; }}
    .ws-btn, .ws-sel {{ height: 26px; padding: 0 8px; border-radius: var(--ws-radius, 6px); border: 1px solid var(--ws-border); background: var(--ws-surface); color: var(--ws-text); font-size: 11.5px; cursor: pointer; transition: border-color .16s ease, color .16s ease, background .16s ease, box-shadow .16s ease; }}
    .ws-btn:hover {{ border-color: var(--ws-accent); color: var(--ws-accent); }}
    .ws-menu-btn {{ display: inline-flex; align-items: center; gap: 5px; font-weight: 600; flex-shrink: 0; }}
    .ws-menu-btn.is-collapsed {{ border-color: var(--ws-accent); color: var(--ws-accent); background: rgba(56,189,248,0.16); box-shadow: 0 0 0 1px rgba(56,189,248,0.24); }}
    .ws-menu-btn.is-open {{ border-color: rgba(56,189,248,0.38); color: var(--ws-accent); }}
    .ws-body {{ flex: 1; min-height: 0; display: flex; position: relative; overflow: hidden; }}
    .ws-body.side-right {{ flex-direction: row-reverse; }}
    .ws-rail {{ width: 54px; background: var(--ws-header); border-right: 1px solid var(--ws-border); display: none; flex-direction: column; align-items: center; padding: 8px 4px; gap: 6px; flex-shrink: 0; }}
    .ws-rail-btn {{ width: 42px; height: 38px; border-radius: 8px; border: 1px solid transparent; background: transparent; color: var(--ws-muted); font-size: 10.5px; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; transition: background .16s ease, color .16s ease; }}
    .ws-rail-btn.active, .ws-rail-btn:hover {{ background: rgba(56,189,248,0.14); color: var(--ws-accent); }}
    /* 高质感柔和多态侧边栏（嵌入 / 悬浮 / 图标轨 / 隐藏 + 滑动指示器 + 手风琴 + 拖拽调宽） */
    .ws-sidebar-backdrop {{ position: absolute; inset: 0; z-index: 28; background: rgba(2,6,23,0.16); opacity: 0; pointer-events: none; transition: opacity 180ms ease; }}
    .ws-sidebar-backdrop.show {{ opacity: 1; pointer-events: auto; }}
    .ws-sidebar {{ position: relative; display: flex; flex-direction: column; background: var(--ws-surface); border-right: 1px solid var(--ws-border); flex-shrink: 0; backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); box-shadow: 2px 0 18px rgba(0,0,0,0.08); transition: width 210ms cubic-bezier(0.2,0,0,1), transform 220ms cubic-bezier(0.2,0,0,1), opacity 180ms ease; overflow: visible; z-index: 30; }}
    .ws-body.side-right .ws-sidebar {{ border-right: 0; border-left: 1px solid var(--ws-border); box-shadow: -2px 0 18px rgba(0,0,0,0.08); }}
    .ws-sidebar.is-hidden {{ width: 0 !important; border: 0 !important; opacity: 0; pointer-events: none; overflow: hidden; }}
    .ws-sidebar.is-floating {{ position: absolute; left: 10px; top: 10px; bottom: 10px; border-radius: 12px; border: 1px solid var(--ws-border); box-shadow: 0 14px 40px rgba(0,0,0,0.34), 0 2px 8px rgba(0,0,0,0.18); }}
    .ws-body.side-right .ws-sidebar.is-floating {{ left: auto; right: 10px; }}
    .ws-sidebar.is-floating.is-hidden {{ transform: translateX(-18px); }}
    .ws-body.side-right .ws-sidebar.is-floating.is-hidden {{ transform: translateX(18px); }}
    .ws-sidebar.is-rail {{ width: 56px !important; }}
    .ws-sidebar.is-rail .ws-side-search, .ws-sidebar.is-rail .ws-grp-hd-lbl, .ws-sidebar.is-rail .ws-grp-caret, .ws-sidebar.is-rail .ws-nav-lbl, .ws-sidebar.is-rail .ws-node-badge, .ws-sidebar.is-rail .ws-side-title {{ opacity: 0; width: 0; overflow: hidden; pointer-events: none; margin: 0; padding: 0; }}
    .ws-sidebar.is-rail .ws-side-head {{ justify-content: center; padding: 8px 4px; }}
    .ws-sidebar.is-rail .ws-side-head .ws-side-act-pin, .ws-sidebar.is-rail .ws-side-head .ws-side-act-hide {{ display: none; }}
    .ws-sidebar.is-rail .ws-nav-item {{ justify-content: center; padding: 8px 0; }}
    .ws-sidebar.is-rail .ws-grp-hd {{ justify-content: center; padding: 6px 0; }}
    .ws-sidebar.is-rail .ws-grp-inner {{ margin-left: 0; padding-left: 0; border-left: 0; }}
    .ws-side-head {{ display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 8px 10px 6px; flex-shrink: 0; }}
    .ws-side-title {{ font-size: 15.5px; font-weight: 700; color: var(--ws-text); letter-spacing: 0.2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .ws-side-acts {{ display: flex; align-items: center; gap: 2px; flex-shrink: 0; }}
    .ws-side-ico-btn {{ width: 24px; height: 24px; border-radius: 6px; border: 0; background: transparent; color: var(--ws-muted); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: background .15s ease, color .15s ease; }}
    .ws-side-ico-btn:hover, .ws-side-ico-btn.active {{ background: rgba(56,189,248,0.14); color: var(--ws-accent); }}
    .ws-side-search {{ padding: 2px 10px 8px; flex-shrink: 0; }}
    .ws-side-search input {{ width: 100%; height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--ws-border); background: rgba(128,128,128,0.08); color: var(--ws-text); font-size: 12px; outline: none; transition: border-color .16s ease, box-shadow .16s ease; }}
    .ws-side-search input:focus {{ border-color: var(--ws-accent); box-shadow: 0 0 0 2px rgba(56,189,248,0.16); }}
    .ws-nav-list {{ position: relative; flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 4px 8px 10px; scrollbar-width: thin; }}
    .ws-nav-indicator {{ position: absolute; left: 8px; top: 0; width: 3px; border-radius: 999px; background: var(--ws-accent); box-shadow: 0 0 8px rgba(56,189,248,0.45); pointer-events: none; opacity: 0; transform: translate3d(0,0,0); transition: transform 200ms cubic-bezier(0.2,0,0,1), height 200ms cubic-bezier(0.2,0,0,1), opacity 150ms ease; z-index: 2; }}
    .ws-nav-indicator.is-ready {{ opacity: 1; }}
    .ws-grp {{ margin-bottom: 4px; }}
    .ws-grp-hd {{ display: flex; align-items: center; gap: 6px; width: 100%; border: 0; background: transparent; font-size: 14.5px; font-weight: 700; color: var(--ws-text); padding: 7px 8px; border-radius: 7px; cursor: pointer; text-align: left; letter-spacing: 0.2px; transition: background .15s ease, color .15s ease; }}
    .ws-grp[data-depth="0"] > .ws-grp-hd {{ font-size: 14.5px; font-weight: 700; color: var(--ws-text); padding: 8px 8px; }}
    .ws-grp[data-depth="1"] > .ws-grp-hd {{ font-size: 13px; font-weight: 600; color: var(--ws-text); opacity: 0.92; padding: 6px 8px; }}
    .ws-grp[data-depth="2"] > .ws-grp-hd, .ws-grp[data-depth="3"] > .ws-grp-hd {{ font-size: 12px; font-weight: 600; color: var(--ws-muted); padding: 5px 8px; }}
    .ws-grp-hd:hover {{ background: rgba(148,163,184,0.12); color: var(--ws-accent); }}
    .ws-grp-hd-lbl {{ flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .ws-grp-cnt {{ font-size: 11px; font-weight: 400; color: var(--ws-muted); opacity: 0.72; font-variant-numeric: tabular-nums; flex-shrink: 0; }}
    .ws-grp-caret {{ width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--ws-muted); opacity: 0.85; transition: transform 180ms cubic-bezier(0.2,0,0,1); }}
    .ws-grp.is-open > .ws-grp-hd .ws-grp-caret {{ transform: rotate(90deg); }}
    .ws-grp-children {{ display: grid; grid-template-rows: 0fr; transition: grid-template-rows 200ms cubic-bezier(0.2,0,0,1); }}
    .ws-grp.is-open > .ws-grp-children {{ grid-template-rows: 1fr; }}
    .ws-grp-inner {{ min-height: 0; overflow: hidden; margin-left: 11px; padding: 2px 0 4px 10px; border-left: 1px solid rgba(148,163,184,0.22); }}
    .ws-nav-item {{ position: relative; display: flex; align-items: center; gap: 7px; width: 100%; text-align: left; padding: 6px 10px; margin-bottom: 2px; border-radius: 8px; border: 0; background: transparent; color: var(--ws-muted); font-size: 12.5px; font-weight: 400; line-height: 1.35; cursor: pointer; transition: background .16s ease, color .16s ease; }}
    .ws-nav-item[data-depth="0"] {{ font-size: 13.5px; font-weight: 500; color: var(--ws-text); }}
    .ws-nav-item[data-depth="1"] {{ font-size: 12.5px; font-weight: 400; color: var(--ws-muted); }}
    .ws-nav-item[data-depth="2"] {{ font-size: 11.5px; font-weight: 400; color: var(--ws-muted); opacity: 0.92; padding: 5px 9px; }}
    .ws-nav-item[data-depth="3"] {{ font-size: 11px; font-weight: 400; color: var(--ws-muted); opacity: 0.88; padding: 4px 8px; }}
    .ws-nav-item:hover {{ background: rgba(56,189,248,0.10); color: var(--ws-text); opacity: 1; }}
    .ws-nav-item.active {{ background: rgba(56,189,248,0.15); color: var(--ws-accent); font-weight: 600; opacity: 1; }}
    .ws-nav-ico {{ width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; opacity: 0.8; }}
    .ws-nav-ico svg {{ width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }}
    .ws-nav-lbl {{ flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: opacity 150ms ease; }}
    .ws-node-badge {{ margin-left: auto; font-size: 9.5px; padding: 1px 6px; border-radius: 999px; background: rgba(245,158,11,0.16); color: #FBBF24; flex-shrink: 0; }}
    /* 外缘拖拽调宽热区（双击恢复默认宽度） */
    .ws-side-resizer {{ position: absolute; top: 0; right: -3px; bottom: 0; width: 6px; cursor: col-resize; z-index: 25; }}
    .ws-body.side-right .ws-side-resizer {{ right: auto; left: -3px; }}
    .ws-side-resizer::after {{ content: ""; position: absolute; top: 8px; bottom: 8px; left: 2px; width: 2px; border-radius: 999px; background: transparent; transition: background 150ms ease; }}
    .ws-side-resizer:hover::after, .ws-side-resizer.is-dragging::after {{ background: var(--ws-accent); }}
    body.is-resizing-col {{ cursor: col-resize !important; user-select: none !important; }}
    body.is-resizing-col .ws-sidebar {{ transition: none !important; }}
    /* 图标轨浮出子菜单 */
    .ws-flyout {{ position: fixed; z-index: 60; min-width: 196px; max-width: 260px; max-height: 70vh; overflow-y: auto; padding: 6px; border-radius: 10px; background: var(--ws-header); border: 1px solid var(--ws-border); backdrop-filter: blur(18px); box-shadow: 0 12px 32px rgba(0,0,0,0.36); }}
    .ws-flyout-hd {{ font-size: 11px; font-weight: 700; color: var(--ws-muted); padding: 4px 8px 6px; border-bottom: 1px solid var(--ws-border); margin-bottom: 4px; }}
    /* 隐藏态高辨识度贴边「目录」胶囊拉耳 */
    .ws-edge-peek {{ position: absolute; left: 0; top: 50%; transform: translateY(-50%); z-index: 35; min-width: 28px; padding: 10px 5px; border-radius: 0 10px 10px 0; border: 1px solid var(--ws-accent); border-left: 0; background: var(--ws-header); color: var(--ws-accent); display: none; flex-direction: column; align-items: center; justify-content: center; gap: 4px; cursor: pointer; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); box-shadow: 2px 4px 16px rgba(0,0,0,0.32); font-size: 11px; font-weight: 600; line-height: 1.15; transition: padding-left .15s ease, padding-right .15s ease, background .15s ease, box-shadow .15s ease; }}
    .ws-edge-peek:hover {{ padding-left: 9px; background: rgba(56,189,248,0.18); box-shadow: 4px 6px 20px rgba(56,189,248,0.28); }}
    .ws-edge-peek .ws-peek-txt {{ writing-mode: vertical-rl; letter-spacing: 2px; }}
    .ws-body.side-right .ws-edge-peek {{ left: auto; right: 0; border-left: 1px solid var(--ws-accent); border-right: 0; border-radius: 10px 0 0 10px; }}
    .ws-body.side-right .ws-edge-peek:hover {{ padding-left: 5px; padding-right: 9px; }}
    .ws-main-col {{ flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; position: relative; }}
    .ws-tabbar {{ display: none; align-items: center; gap: 4px; padding: 4px 8px; background: var(--ws-header); border-bottom: 1px solid var(--ws-border); overflow-x: auto; flex-shrink: 0; }}
    .ws-tab {{ display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: var(--ws-radius, 6px); border: 1px solid var(--ws-border); background: var(--ws-surface); color: var(--ws-text); font-size: 11.5px; cursor: pointer; white-space: nowrap; }}
    .ws-tab.active {{ border-color: var(--ws-accent); color: var(--ws-accent); font-weight: 600; }}
    .ws-hero {{ display: none; padding: 14px 20px; border-bottom: 1px solid var(--ws-border); background: linear-gradient(120deg, rgba(56,189,248,0.16), rgba(168,85,247,0.10)); flex-shrink: 0; }}
    .ws-crumb {{ display: none; padding: 3px 12px; font-size: 11px; color: var(--ws-muted); border-bottom: 1px solid var(--ws-border); background: rgba(0,0,0,0.08); flex-shrink: 0; }}
    .ws-main {{ flex: 1; min-width: 0; position: relative; overflow: auto; display: flex; flex-direction: column; align-items: stretch; justify-content: center; padding: var(--ws-pad, 8px); }}
    .ws-stage-host {{ width: 100%; height: 100%; flex: 1; min-height: 0; position: relative; overflow: auto; display: flex; align-items: center; justify-content: center; }}
    .ws-subpages {{ display: none; align-items: center; justify-content: center; gap: 6px; padding: 4px 10px; border-top: 1px solid var(--ws-border); background: var(--ws-header); flex-shrink: 0; }}
    .ws-subpage-btn {{ padding: 2px 10px; border-radius: 999px; border: 1px solid var(--ws-border); background: transparent; color: var(--ws-muted); font-size: 11.5px; cursor: pointer; }}
    .ws-subpage-btn.active, .ws-subpage-btn:hover {{ border-color: var(--ws-accent); color: var(--ws-accent); background: rgba(56,189,248,0.14); font-weight: 600; }}
    .ws-dock {{ position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); z-index: 8; display: none; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: var(--ws-header); border: 1px solid var(--ws-accent); backdrop-filter: blur(14px); box-shadow: 0 8px 28px rgba(0,0,0,0.45); max-width: 92%; overflow-x: auto; }}
    .ws-kiosk-pill {{ position: fixed; right: 12px; bottom: 12px; z-index: 20; display: none; gap: 4px; padding: 4px 8px; border-radius: 999px; background: rgba(15,23,42,0.72); border: 1px solid var(--ws-border); backdrop-filter: blur(8px); }}
    .ws-footer {{ display: none; align-items: center; justify-content: space-between; padding: 0 14px; height: 26px; font-size: 11px; color: var(--ws-muted); background: var(--ws-header); border-top: 1px solid var(--ws-border); flex-shrink: 0; }}
    .ws-portal-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; padding: 14px; width: 100%; align-content: start; }}
    .ws-portal-card {{ padding: 14px; border-radius: var(--ws-radius, 10px); border: 1px solid var(--ws-border); background: var(--ws-surface); cursor: pointer; transition: border-color .16s ease, transform .16s ease; }}
    .ws-portal-card:hover {{ border-color: var(--ws-accent); transform: translateY(-1px); }}
    .ws-auth-gate {{ position: fixed; inset: 0; z-index: 99; display: none; align-items: center; justify-content: center; background: rgba(2,6,23,0.88); backdrop-filter: blur(16px); }}
    .ws-auth-box {{ width: 340px; padding: 24px; border-radius: 12px; border: 1px solid var(--ws-accent); background: var(--ws-surface); display: flex; flex-direction: column; gap: 10px; }}
    .ws-doc-frame, .ws-ext-frame {{ width: 100%; height: 100%; border: 0; background: #fff; border-radius: var(--ws-radius, 8px); }}
    .ws-empty {{ padding: 32px; text-align: center; color: var(--ws-muted); font-size: 13px; }}
    @media (prefers-reduced-motion: reduce) {{ .ws-sidebar, .ws-nav-indicator, .ws-grp-children, .ws-grp-caret {{ transition: none !important; }} }}
  </style>
  <style id="wsCustomCss">{custom_css_safe}</style>
</head>
<body>
  <div class="ws-bg-layer" id="wsBgLayer"></div>
  <div class="ws-bg-overlay" id="wsBgOverlay"></div>
  <div class="ws-auth-gate" id="wsAuthGate"></div>
  <div class="ws-flyout" id="wsFlyout" hidden></div>
  <div class="ws-app" id="wsApp">
    <div class="ws-ann" id="wsAnnBar"></div>
    <header class="ws-header" id="wsHeader"></header>
    <div class="ws-hero" id="wsHeroBar"></div>
    <div class="ws-body" id="wsBody">
      <div class="ws-sidebar-backdrop" id="wsSideBackdrop"></div>
      <div class="ws-rail" id="wsRail"></div>
      <aside class="ws-sidebar" id="wsSidebar"></aside>
      <button type="button" class="ws-edge-peek" id="wsEdgePeek" title="展开导航栏">›</button>
      <div class="ws-main-col">
        <div class="ws-tabbar" id="wsTabbar"></div>
        <div class="ws-crumb" id="wsCrumb"></div>
        <main class="ws-main" id="wsMain">
          <div class="ws-stage-host" id="wsStageHost"><div class="ws-empty">正在加载站点内容...</div></div>
          <div class="ws-subpages" id="wsSubpages"></div>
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
    const _lsKey = (k) => `ws_${{WS_SITE.code}}_${{k}}`;
    const _isDrawerOnlyLayout = (ly) => ["top_nav", "command_center", "carousel_wall", "hero_banner", "kiosk_pure", "floating_drawer"].includes(ly);
    let sideDisplayMode = localStorage.getItem(_lsKey("side_mode")) || (_isDrawerOnlyLayout(cfg.layout || "sidebar_left") ? "floating" : (cfg.sidebar?.displayMode || "docked"));
    let sideHidden = Boolean(cfg.sidebar?.defaultCollapsed || sideDisplayMode === "floating" || _isDrawerOnlyLayout(cfg.layout || "sidebar_left"));
    let sideRailMode = localStorage.getItem(_lsKey("side_rail")) === "1";
    let sideWidth = Number(localStorage.getItem(_lsKey("side_w")) || cfg.sidebar?.width || 236);
    function syncMenuBtnState() {{
      const btn = document.getElementById("wsToggleSide");
      if (btn) {{
        btn.classList.toggle("is-collapsed", sideHidden);
        btn.classList.toggle("is-open", !sideHidden);
        btn.title = sideHidden ? "展开左侧目录栏 (Ctrl+B / Alt+M)" : "收起左侧目录栏 (Ctrl+B / Alt+M)";
      }}
    }}
    function toggleSidebarOpen(forceOpen = null) {{
      if (forceOpen === true || (forceOpen === null && (sideHidden || sideRailMode))) {{
        sideHidden = false;
        sideRailMode = false;
      }} else {{
        sideHidden = true;
      }}
      renderSidebar();
      syncMenuBtnState();
      setTimeout(() => window.dispatchEvent(new Event("resize")), 230);
    }}
    const openGroups = new Set();
    let openTabs = [];
    let carouselPlaying = true;
    let carouselTimer = null;
    let activeRuntime = null;
    let loadSeq = 0;
    let offlineBundlePromise = null;
    let curDashSubPageIdx = 0;
    let curDashSharedState = null;
    let curDashSharedId = null;
    let linkParams = {{}};

    function getOfflineBundle() {{
      if (!WS_STANDALONE) return Promise.resolve(null);
      if (typeof window !== "undefined" && window.__WS_OFFLINE_BUNDLE__ && window.__WS_OFFLINE_BUNDLE__.pages) {{
        return Promise.resolve(window.__WS_OFFLINE_BUNDLE__);
      }}
      if (!offlineBundlePromise) {{
        offlineBundlePromise = fetch(WS_SNAPSHOT.bundleUrl || "./data/site_bundle.json")
          .then((r) => (r.ok ? r.json() : WS_SNAPSHOT))
          .catch(() => WS_SNAPSHOT);
      }}
      return offlineBundlePromise;
    }}
    function escHtml(s) {{
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }}
    function safeUrl(u) {{
      const s = String(u || "").trim();
      if (!s) return "";
      if (/^(https?:\\/\\/|\\/(?!\\/)|\\.\\/|#)/i.test(s)) return s;
      return "";
    }}
    function _sha256Hex(str) {{
      const bytes = new TextEncoder().encode(String(str || ""));
      const K = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
      ];
      let H0=0x6a09e667,H1=0xbb67ae85,H2=0x3c6ef372,H3=0xa54ff53a,H4=0x510e527f,H5=0x9b05688c,H6=0x1f83d9ab,H7=0x5be0cd19;
      const bitLen = bytes.length * 8;
      const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
      const buf = new Uint8Array(padLen);
      buf.set(bytes);
      buf[bytes.length] = 0x80;
      const dv = new DataView(buf.buffer);
      dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
      dv.setUint32(padLen - 4, bitLen >>> 0, false);
      const W = new Uint32Array(64);
      const rotr = (x, n) => (x >>> n) | (x << (32 - n));
      for (let off = 0; off < padLen; off += 64) {{
        for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
        for (let i = 16; i < 64; i++) {{
          const s0 = rotr(W[i-15], 7) ^ rotr(W[i-15], 18) ^ (W[i-15] >>> 3);
          const s1 = rotr(W[i-2], 17) ^ rotr(W[i-2], 19) ^ (W[i-2] >>> 10);
          W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
        }}
        let a=H0,b=H1,c=H2,d=H3,e=H4,f=H5,g=H6,h=H7;
        for (let i = 0; i < 64; i++) {{
          const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
          const ch = (e & f) ^ (~e & g);
          const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
          const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const t2 = (S0 + maj) >>> 0;
          h=g; g=f; f=e; e=(d + t1) >>> 0; d=c; c=b; b=a; a=(t1 + t2) >>> 0;
        }}
        H0=(H0+a)>>>0; H1=(H1+b)>>>0; H2=(H2+c)>>>0; H3=(H3+d)>>>0;
        H4=(H4+e)>>>0; H5=(H5+f)>>>0; H6=(H6+g)>>>0; H7=(H7+h)>>>0;
      }}
      return [H0,H1,H2,H3,H4,H5,H6,H7].map((x) => x.toString(16).padStart(8, "0")).join("");
    }}
    async function _verifyGatePass(ag, inputVal) {{
      if (!ag || !ag.enabled) return true;
      if (ag.passcodeHash) {{
        const salted = "ws_gate_v24:" + String(WS_SITE.code || "") + ":" + String(inputVal || "");
        return _sha256Hex(salted) === String(ag.passcodeHash);
      }}
      // Fail-Closed：启用门禁但无有效哈希时绝不放行
      return false;
    }}
    function _sanitizeCssUrl(u) {{
      const s = safeUrl(u);
      return s ? s.replace(/['"()\\\\\\s<>]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")) : "";
    }}
    function _sanitizeCustomHtml(raw) {{
      const s = String(raw || "").trim();
      if (!s) return "";
      try {{
        const doc = new DOMParser().parseFromString(s, "text/html");
        const ALLOWED_TAGS = new Set(["DIV","P","SPAN","H1","H2","H3","H4","H5","H6","UL","OL","LI","TABLE","THEAD","TBODY","TFOOT","TR","TH","TD","A","IMG","STRONG","B","EM","I","U","S","BR","HR","BLOCKQUOTE","PRE","CODE","SMALL","SUB","SUP","MARK","SECTION","ARTICLE","HEADER","FOOTER"]);
        const ALLOWED_ATTRS = new Set(["class","title","alt","colspan","rowspan","target","rel","width","height","href","src"]);
        const walk = (node) => {{
          Array.from(node.childNodes).forEach((ch) => {{
            if (ch.nodeType === 1) {{
              if (!ALLOWED_TAGS.has(ch.tagName)) {{
                ch.remove();
                return;
              }}
              Array.from(ch.attributes).forEach((attr) => {{
                const an = attr.name.toLowerCase();
                if (!ALLOWED_ATTRS.has(an)) {{
                  ch.removeAttribute(attr.name);
                  return;
                }}
                if (an === "href" || an === "src") {{
                  const su = safeUrl(attr.value);
                  if (!su) ch.removeAttribute(attr.name);
                  else ch.setAttribute(attr.name, su);
                }}
                if (an === "target" && attr.value === "_blank") {{
                  ch.setAttribute("rel", "noopener noreferrer");
                }}
              }});
              walk(ch);
            }}
          }});
        }};
        walk(doc.body);
        return doc.body.innerHTML;
      }} catch {{
        return escHtml(s);
      }}
    }}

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
    const _readHashNode = () => {{
      try {{
        const h = (window.location.hash || "").replace(/^#/, "");
        return new URLSearchParams(h).get("node") || "";
      }} catch {{ return ""; }}
    }};
    const _initHashNode = _readHashNode();
    if (_initHashNode && (_initHashNode === "__portal__" || allLeaves.some((x) => x.id === _initHashNode))) {{
      curNodeId = _initHashNode;
    }}
    if (!curNodeId && allLeaves.length) curNodeId = cfg.layout === "split_portal" ? "__portal__" : allLeaves[0].id;
    if (curNodeId && curNodeId !== "__portal__") openTabs = [curNodeId];
    (cfg.navTree || []).forEach((g) => {{ if (g.nodeType === "group" || Array.isArray(g.children)) openGroups.add(g.id); }});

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
      const isLight = th.dark === false;
      document.documentElement.style.colorScheme = isLight ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", isLight ? "minimal-light" : "precision-dark");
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
        const safeBgUrl = _sanitizeCssUrl(bg.imageUrl);
        if (safeBgUrl) {{
          bgEl.style.backgroundImage = `url("${{safeBgUrl}}")`;
          bgEl.style.backgroundSize = bg.fit === "repeat" ? "auto" : (bg.fit || "cover");
          bgEl.style.backgroundRepeat = bg.fit === "repeat" ? "repeat" : "no-repeat";
        }}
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
      if (ann.enabled && ann.text && !window.__wsAnnDismissed) {{
        annEl.style.display = "flex";
        annEl.className = `ws-ann ${{ann.level || "info"}}`;
        const annLink = safeUrl(ann.linkUrl);
        const annTxt = annLink
          ? `<a href="${{escHtml(annLink)}}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;">${{escHtml(ann.text)}}</a>`
          : `<span>${{escHtml(ann.text)}}</span>`;
        annEl.innerHTML = `<b>📣</b><div style="flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">${{annTxt}}</div><button type="button" id="wsAnnClose" style="background:none;border:none;color:inherit;cursor:pointer;opacity:.75;padding:0 4px;" title="关闭公告">✕</button>`;
        annEl.querySelector("#wsAnnClose")?.addEventListener("click", () => {{ window.__wsAnnDismissed = true; annEl.style.display = "none"; }});
      }} else {{
        annEl.style.display = "none";
      }}
      const ft = cfg.footer || {{}};
      const ftEl = document.getElementById("wsFooter");
      if (ft.visible !== false && cfg.layout !== "kiosk_pure") {{
        ftEl.style.display = "flex";
        const linksHtml = Array.isArray(ft.links) && ft.links.length
          ? `<span style="display:inline-flex;gap:10px;align-items:center;">${{ft.links.slice(0, 6).map((lk) => {{
              const lu = safeUrl(lk?.url);
              return lu ? `<a href="${{escHtml(lu)}}" target="_blank" rel="noopener" style="color:var(--ws-accent);text-decoration:none;">${{escHtml(lk.label || lu)}}</a>` : "";
            }}).join("")}}</span>`
          : "";
        const rightTxt = [ft.rightText || "", ft.icp || ""].filter(Boolean).join(" · ");
        ftEl.innerHTML = `<span>${{escHtml(ft.leftText || tSiteTitle())}}</span><span style="display:inline-flex;gap:12px;align-items:center;">${{escHtml(ft.centerText || "")}}${{linksHtml}}</span><span>${{escHtml(rightTxt)}}</span>`;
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
        <div style="font-size:17px;font-weight:700;color:var(--ws-accent);">${{escHtml(ag.title || tSiteTitle())}}</div>
        <div style="font-size:12px;color:var(--ws-muted);">${{escHtml(ag.subtitle || "请输入访问口令")}}</div>
        <input type="password" id="wsGatePass" class="ws-sel" style="height:34px;width:100%;" placeholder="访问口令" />
        <div style="display:flex;gap:8px;">
          <button type="button" id="wsGateEnter" class="ws-btn" style="flex:1;height:32px;border-color:var(--ws-accent);color:var(--ws-accent);font-weight:600;">进入站点</button>
          ${{ag.allowGuest !== false ? `<button type="button" id="wsGateGuest" class="ws-btn" style="height:32px;">演示直通</button>` : ""}}
        </div>
        <div id="wsGateErr" style="font-size:11px;color:#F87171;"></div>
      </div>`;
      const doEnter = async () => {{
        const val = gate.querySelector("#wsGatePass")?.value || "";
        const ok = await _verifyGatePass(ag, val);
        if (ok) {{
          sessionStorage.setItem(`ws_auth_${{WS_SITE.code}}`, "1");
          gate.style.display = "none";
          renderAllChrome();
          if (typeof _bootLoadOnce === "function") _bootLoadOnce();
        }} else {{
          const errEl = gate.querySelector("#wsGateErr");
          if (errEl) errEl.textContent = "访问口令不正确，请重试";
        }}
      }};
      gate.querySelector("#wsGateEnter")?.addEventListener("click", doEnter);
      gate.querySelector("#wsGatePass")?.addEventListener("keydown", (e) => {{ if (e.key === "Enter") doEnter(); }});
      gate.querySelector("#wsGateGuest")?.addEventListener("click", () => {{
        sessionStorage.setItem(`ws_auth_${{WS_SITE.code}}`, "1");
        gate.style.display = "none";
        renderAllChrome();
        if (typeof _bootLoadOnce === "function") _bootLoadOnce();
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
        kioskEl.innerHTML = `<button type="button" class="ws-btn ws-menu-btn" id="wsKMenu">${{ui.menu}}</button><button type="button" class="ws-btn" id="wsKPrev">${{ui.prev}}</button><button type="button" class="ws-btn" id="wsKNext">${{ui.next}}</button><button type="button" class="ws-btn" id="wsKFull">${{ui.full}}</button>`;
        kioskEl.querySelector("#wsKMenu")?.addEventListener("click", () => toggleSidebarOpen());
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
      const logoH = Math.max(22, Math.min(44, Number(hd.logoHeight || 28)));
      const logoRad = hd.logoShape === "circle" ? "50%" : (hd.logoShape === "square" ? "2px" : "6px");
      const safeLogo = safeUrl(hd.logoUrl);
      const logoHtml = safeLogo
        ? `<img src="${{escHtml(safeLogo)}}" alt="logo" style="width:${{logoH}}px;height:${{logoH}}px;border-radius:${{logoRad}};object-fit:cover;" />`
        : (logoObj ? logoObj.svg : "");
      let topNavHtml = "";
      if (ly === "top_nav" || ly === "hero_banner") {{
        topNavHtml = `<div class="ws-top-nav">${{allLeaves.map((n) => `<button type="button" class="ws-top-nav-btn ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{escHtml(n.id)}}">${{escHtml(tNode(n))}}</button>`).join("")}}</div>`;
      }} else if (ly === "mix_top_side") {{
        topNavHtml = `<div class="ws-top-nav">${{(cfg.navTree || []).map((g) => `<button type="button" class="ws-top-nav-btn ${{g.id === activeGroupId ? "active" : ""}}" data-grp-id="${{escHtml(g.id)}}">${{escHtml(tNode(g))}}</button>`).join("")}}</div>`;
      }}

      const needMenuBtn = _isDrawerOnlyLayout(ly) || cfg.sidebar?.collapsible !== false;
      const langs = cfg.i18n?.enabledLangs || ["zh-CN", "en-US", "ru-RU"];
      const showGlobalSearch = cfg.interaction?.globalSearch !== false;
      el.innerHTML = `
        ${{needMenuBtn ? `<button type="button" class="ws-btn ws-menu-btn ${{sideHidden ? "is-collapsed" : "is-open"}}" id="wsToggleSide" title="${{sideHidden ? "展开左侧目录栏 (Ctrl+B / Alt+M)" : "收起左侧目录栏 (Ctrl+B / Alt+M)"}}">${{ui.menu}}</button>` : ""}}
        <div class="ws-brand">
          <div class="ws-logo" style="width:${{logoH}}px;height:${{logoH}}px;border-radius:${{logoRad}};">${{logoHtml}}</div>
          <div class="ws-title-wrap">
            <div class="ws-title">${{escHtml(tSiteTitle())}}</div>
            ${{cfg.site?.subtitle ? `<div class="ws-sub">${{escHtml(cfg.site.subtitle)}}</div>` : ""}}
          </div>
        </div>
        ${{topNavHtml}}
        <div class="ws-actions">
          ${{WS_STANDALONE ? `<span class="ws-badge" id="wsLiveModeBadge" style="display:none;font-size:10.5px;"></span>` : ""}}
          ${{hd.statusBadge ? `<span class="ws-badge">${{escHtml(hd.statusBadge)}}</span>` : ""}}
          ${{showGlobalSearch ? `<button type="button" class="ws-btn" id="wsGlobalSearchBtn" title="全站快捷搜索 (Ctrl+K)">🔍</button>` : ""}}
          ${{hd.showClock !== false ? `<span class="ws-clock" id="wsClock"></span>` : ""}}
          ${{hd.showLangSwitch !== false && langs.length > 1 ? `<select class="ws-sel" id="wsLangSel">${{langs.map((l) => `<option value="${{escHtml(l)}}" ${{l === curLang ? "selected" : ""}}>${{escHtml(l)}}</option>`).join("")}}</select>` : ""}}
          ${{hd.showThemeSwitch !== false ? `<select class="ws-sel" id="wsThemeSel">${{WS_THEMES.map((t) => `<option value="${{escHtml(t.id)}}" ${{t.id === curTheme ? "selected" : ""}}>${{escHtml(t.name)}}</option>`).join("")}}</select>` : ""}}
          ${{hd.showRefresh !== false ? `<button type="button" class="ws-btn" id="wsRefreshBtn">${{ui.refresh}}</button>` : ""}}
          ${{hd.showFullscreen !== false ? `<button type="button" class="ws-btn" id="wsFullBtn">${{ui.full}}</button>` : ""}}
        </div>`;
      el.querySelector("#wsGlobalSearchBtn")?.addEventListener("click", () => openGlobalSearchPalette());
      if (WS_STANDALONE) {{
        const modeEl = el.querySelector("#wsLiveModeBadge");
        if (modeEl) {{
          if (/^file:/i.test(window.location.protocol)) {{
            modeEl.style.display = "inline-flex";
            modeEl.textContent = "静态快照";
            modeEl.title = "纯静态离线模式（双击 启动网站.bat 可解锁实时数据库）";
          }} else if (window.__wsLiveProbeState) {{
            modeEl.style.display = "inline-flex";
            modeEl.textContent = window.__wsLiveProbeState;
          }} else {{
            const _ab = (cfg.site?.apiBase || "").replace(/\\/$/, "");
            fetch(`${{_ab}}/api/health`).then((r) => {{
              window.__wsLiveProbeState = r.ok ? "● 实时库" : "静态快照";
              modeEl.style.display = "inline-flex";
              modeEl.textContent = window.__wsLiveProbeState;
            }}).catch(() => {{
              window.__wsLiveProbeState = "静态快照";
              modeEl.style.display = "inline-flex";
              modeEl.textContent = "静态快照";
            }});
          }}
        }}
      }}

      if (ly === "hero_banner") {{
        heroEl.style.display = "block";
        heroEl.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div><div style="font-size:18px;font-weight:700;">${{escHtml(tSiteTitle())}}</div><div style="font-size:12px;color:var(--ws-muted);margin-top:2px;">${{escHtml(cfg.site?.subtitle || "")}}</div></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${{allLeaves.slice(0, 4).map((n) => `<button type="button" class="ws-btn" data-nav-id="${{escHtml(n.id)}}">${{escHtml(tNode(n))}}</button>`).join("")}}</div>
        </div>`;
        heroEl.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => selectNode(b.dataset.navId)));
      }} else {{
        heroEl.style.display = "none";
      }}

      el.querySelector("#wsToggleSide")?.addEventListener("click", () => toggleSidebarOpen());
      el.querySelector("#wsLangSel")?.addEventListener("change", (e) => {{ curLang = e.target.value; renderAllChrome(); }});
      el.querySelector("#wsThemeSel")?.addEventListener("change", (e) => {{
        curTheme = e.target.value;
        applyThemeAndBg();
        const nd = allLeaves.find((x) => x.id === curNodeId);
        if (nd && nd.nodeType === "dashboard") loadActiveNode();
      }});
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

    const _flyoutEl = document.getElementById("wsFlyout");
    let _flyoutTimer = null;
    function hideFlyoutNow() {{ if (_flyoutEl) _flyoutEl.hidden = true; }}
    function scheduleHideFlyout() {{
      if (_flyoutTimer) clearTimeout(_flyoutTimer);
      _flyoutTimer = setTimeout(hideFlyoutNow, 150);
    }}
    _flyoutEl?.addEventListener("mouseenter", () => {{ if (_flyoutTimer) clearTimeout(_flyoutTimer); }});
    _flyoutEl?.addEventListener("mouseleave", scheduleHideFlyout);

    function showFlyoutFor(triggerEl, title, items) {{
      if (!_flyoutEl || !items.length) return;
      if (_flyoutTimer) clearTimeout(_flyoutTimer);
      _flyoutEl.innerHTML = `<div class="ws-flyout-hd">${{escHtml(title)}}</div>` + items.map((n) => `<button type="button" class="ws-nav-item ${{n.id === curNodeId ? "active" : ""}}" data-fly-nid="${{escHtml(n.id)}}"><span class="ws-nav-ico">${{n.icon === "sheet" ? "▦" : n.icon === "doc" ? "▤" : n.icon === "link" ? "↗" : "▣"}}</span><span class="ws-nav-lbl">${{escHtml(tNode(n))}}</span></button>`).join("");
      _flyoutEl.hidden = false;
      const r = triggerEl.getBoundingClientRect();
      const fh = _flyoutEl.offsetHeight || 180;
      const fw = _flyoutEl.offsetWidth || 210;
      const top = Math.min(window.innerHeight - fh - 8, Math.max(8, r.top));
      const left = (r.right + 8 + fw <= window.innerWidth) ? (r.right + 8) : Math.max(8, r.left - fw - 8);
      _flyoutEl.style.top = `${{top}}px`;
      _flyoutEl.style.left = `${{left}}px`;
      _flyoutEl.querySelectorAll("[data-fly-nid]").forEach((b) => b.addEventListener("click", () => {{
        hideFlyoutNow();
        selectNode(b.dataset.flyNid);
      }}));
    }}

    function syncNavIndicator(instant = false) {{
      const navEl = document.querySelector("#wsSidebar .ws-nav-list");
      const indEl = document.getElementById("wsNavIndicator");
      if (!navEl || !indEl) return;
      const actEl = navEl.querySelector(".ws-nav-item.active");
      if (!actEl || actEl.offsetParent === null) {{ indEl.style.opacity = "0"; return; }}
      const nr = navEl.getBoundingClientRect();
      const ir = actEl.getBoundingClientRect();
      const y = ir.top - nr.top + navEl.scrollTop + 4;
      const h = Math.max(16, ir.height - 8);
      if (instant) indEl.style.transition = "none";
      indEl.style.transform = `translate3d(0, ${{Math.round(y)}}px, 0)`;
      indEl.style.height = `${{Math.round(h)}}px`;
      indEl.classList.add("is-ready");
      indEl.style.opacity = "1";
      if (instant) {{ indEl.getBoundingClientRect(); indEl.style.transition = ""; }}
    }}

    function renderSidebar() {{
      const ly = cfg.layout || "sidebar_left";
      const bodyEl = document.getElementById("wsBody");
      const sb = document.getElementById("wsSidebar");
      const bd = document.getElementById("wsSideBackdrop");
      const peek = document.getElementById("wsEdgePeek");
      const rail = document.getElementById("wsRail");
      const dock = document.getElementById("wsDock");
      const tabbar = document.getElementById("wsTabbar");
      const ui = I18N_UI[curLang] || I18N_UI["zh-CN"];
      hideFlyoutNow();

      bodyEl.className = `ws-body ${{ly === "sidebar_right" ? "side-right" : ""}}`;

      // 指挥舱底部浮坞 & 展厅自动轮播控制坞（同时保留可随时呼出的悬浮目录抽屉）
      if (ly === "command_center" || ly === "carousel_wall") {{
        rail.style.display = "none";
        dock.style.display = "flex";
        dock.innerHTML = (ly === "carousel_wall"
          ? `<button type="button" class="ws-btn" id="wsCarPrev">${{escHtml(ui.prev)}}</button><button type="button" class="ws-btn" id="wsCarToggle">${{escHtml(carouselPlaying ? ui.pause : ui.play)}}</button><button type="button" class="ws-btn" id="wsCarNext">${{escHtml(ui.next)}}</button>`
          : "") + allLeaves.map((n) => `<button type="button" class="ws-top-nav-btn ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{escHtml(n.id)}}">${{escHtml(tNode(n))}}</button>`).join("");
        dock.querySelectorAll("[data-nav-id]").forEach((b) => b.addEventListener("click", () => selectNode(b.dataset.navId)));
        dock.querySelector("#wsCarPrev")?.addEventListener("click", () => stepNode(-1));
        dock.querySelector("#wsCarNext")?.addEventListener("click", () => stepNode(1));
        dock.querySelector("#wsCarToggle")?.addEventListener("click", () => {{ carouselPlaying = !carouselPlaying; renderSidebar(); }});
        tabbar.style.display = "none";
      }} else {{
        dock.style.display = "none";

        // 双栏窄轨
        if (ly === "dual_rail") {{
          rail.style.display = "flex";
          rail.innerHTML = (cfg.navTree || []).map((g, i) => `<button type="button" class="ws-rail-btn ${{g.id === activeGroupId ? "active" : ""}}" data-rail-grp="${{escHtml(g.id)}}" title="${{escHtml(tNode(g))}}"><span>${{["◈","▣","▦","▤"][i%4]}}</span><span style="max-width:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${{escHtml(tNode(g).slice(0,3))}}</span></button>`).join("");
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
            return `<div class="ws-tab ${{tid === curNodeId ? "active" : ""}}" data-tab-open="${{escHtml(tid)}}"><span>${{escHtml(tNode(nd))}}</span>${{openTabs.length > 1 ? `<span data-tab-close="${{escHtml(tid)}}" style="opacity:0.65;">✕</span>` : ""}}</div>`;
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
      }}

      const isDrawerOnly = _isDrawerOnlyLayout(ly);
      const isFloating = isDrawerOnly ? (sideDisplayMode !== "docked") : (sideDisplayMode === "floating");
      const minW = Number(cfg.sidebar?.minWidth || 170);
      const maxW = Number(cfg.sidebar?.maxWidth || 380);
      const sw = Math.max(minW, Math.min(maxW, Number(sideWidth || cfg.sidebar?.width || 236)));
      sb.style.display = "flex";
      sb.style.width = sideRailMode ? "56px" : `${{sw}}px`;
      sb.className = `ws-sidebar ${{isFloating ? "is-floating" : ""}} ${{sideRailMode ? "is-rail" : ""}} ${{sideHidden ? "is-hidden" : ""}}`;
      bd.classList.toggle("show", isFloating && !sideHidden);
      peek.style.display = sideHidden ? "flex" : "none";
      const shortMenu = ui.menu.replace(/^☰\\s*/, "");
      peek.innerHTML = `<span>☰</span><span class="ws-peek-txt">${{shortMenu}}</span><span>${{ly === "sidebar_right" ? "‹" : "›"}}</span>`;
      peek.title = `展开${{shortMenu}} (Ctrl+B / Alt+M)`;
      peek.onclick = () => toggleSidebarOpen(true);
      bd.onclick = () => toggleSidebarOpen(false);
      syncMenuBtnState();

      const treeData = (ly === "mix_top_side" || ly === "dual_rail")
        ? ((cfg.navTree || []).filter((g) => g.id === activeGroupId))
        : (cfg.navTree || []);

      // 递归确保当前激活页所属全部祖先分组自动展开
      const ensureActiveGroupOpen = (nodes) => (nodes || []).forEach((n) => {{
        if (n.nodeType === "group" || Array.isArray(n.children)) {{
          const hasAct = flattenLeaves(n.children || []).some((lf) => lf.id === curNodeId);
          if (hasAct) openGroups.add(n.id);
          ensureActiveGroupOpen(n.children || []);
        }}
      }});
      ensureActiveGroupOpen(treeData);

      const _findGrpById = (nodes, gid) => {{
        for (const n of (nodes || [])) {{
          if (n.id === gid) return n;
          if (Array.isArray(n.children)) {{
            const hit = _findGrpById(n.children, gid);
            if (hit) return hit;
          }}
        }}
        return null;
      }};

      const _icoSvg = (kind) => {{
        if (kind === "sheet") return '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/></svg>';
        if (kind === "doc") return '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/></svg>';
        if (kind === "link") return '<svg viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3"/></svg>';
        return '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 20h8M12 18v2"/></svg>';
      }};
      const _caretSvg = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';

      const renderTree = (nodes, depth = 0) => (nodes || []).filter((x) => !x.hidden).map((n) => {{
        const lv = Math.min(3, depth);
        if (n.nodeType === "group" || Array.isArray(n.children)) {{
          const visKids = (n.children || []).filter((c) => !c.hidden);
          if (!visKids.length) return "";
          const isOpen = openGroups.has(n.id);
          return `<div class="ws-grp ${{isOpen ? "is-open" : ""}}" data-grp-box="${{escHtml(n.id)}}" data-depth="${{lv}}">
            <button type="button" class="ws-grp-hd" data-grp-toggle="${{escHtml(n.id)}}" aria-expanded="${{isOpen ? "true" : "false"}}" title="${{escHtml(tNode(n))}}">
              <span class="ws-grp-caret">${{_caretSvg}}</span>
              <span class="ws-grp-hd-lbl">${{escHtml(tNode(n))}}</span>
              <span class="ws-grp-cnt">${{visKids.length}}</span>
            </button>
            <div class="ws-grp-children"><div class="ws-grp-inner">${{renderTree(visKids, depth + 1)}}</div></div>
          </div>`;
        }}
        const bdg = n.badge ? `<span class="ws-node-badge">${{escHtml(n.badge)}}</span>` : "";
        return `<button type="button" class="ws-nav-item ${{n.id === curNodeId ? "active" : ""}}" data-nav-id="${{escHtml(n.id)}}" data-depth="${{lv}}" data-kw="${{escHtml((tNode(n) + " " + (n.targetCode || "")).toLowerCase())}}" title="${{escHtml(tNode(n))}}"><span class="ws-nav-ico">${{_icoSvg(n.icon || n.nodeType)}}</span><span class="ws-nav-lbl">${{escHtml(tNode(n))}}</span>${{bdg}}</button>`;
      }}).join("");

      const canResize = cfg.sidebar?.resizable !== false && !sideRailMode;
      sb.innerHTML = `
        <div class="ws-side-head">
          <span class="ws-side-title">${{ui.menu.replace(/^☰\\s*/, "")}}</span>
          <div class="ws-side-acts">
            <button type="button" class="ws-side-ico-btn ws-side-act-pin ${{isFloating ? "active" : ""}}" id="wsSidePinBtn" title="${{isFloating ? "切换为嵌入模式" : "切换为悬浮抽屉"}}">${{isFloating ? "📌" : "⧉"}}</button>
            <button type="button" class="ws-side-ico-btn" id="wsSideRailBtn" title="${{sideRailMode ? "展开完整侧栏" : "折叠为图标轨"}}">${{sideRailMode ? "»" : "«"}}</button>
            <button type="button" class="ws-side-ico-btn ws-side-act-hide" id="wsSideHideBtn" title="隐藏导航栏">✕</button>
          </div>
        </div>
        ${{cfg.sidebar?.showSearch !== false ? `<div class="ws-side-search"><input type="search" id="wsSideSearch" placeholder="${{ui.search}}" /></div>` : ""}}
        <div class="ws-nav-list">
          <div class="ws-nav-indicator" id="wsNavIndicator"></div>
          ${{ly === "split_portal" ? `<button type="button" class="ws-nav-item ${{curNodeId === "__portal__" ? "active" : ""}}" data-nav-id="__portal__" data-depth="0" title="${{ui.portal}}"><span class="ws-nav-ico">❖</span><span class="ws-nav-lbl">${{ui.portal}}</span></button>` : ""}}
          ${{renderTree(treeData, 0)}}
        </div>
        ${{canResize ? `<div class="ws-side-resizer" id="wsSideResizer" title="拖拽调节宽度（双击复位）"></div>` : ""}}`;

      sb.querySelector("#wsSidePinBtn")?.addEventListener("click", () => {{
        sideDisplayMode = isFloating ? "docked" : "floating";
        try {{ localStorage.setItem(_lsKey("side_mode"), sideDisplayMode); }} catch {{}}
        renderSidebar();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 230);
      }});
      sb.querySelector("#wsSideRailBtn")?.addEventListener("click", () => {{
        sideRailMode = !sideRailMode;
        try {{ localStorage.setItem(_lsKey("side_rail"), sideRailMode ? "1" : "0"); }} catch {{}}
        renderSidebar();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 230);
      }});
      sb.querySelector("#wsSideHideBtn")?.addEventListener("click", () => {{
        sideHidden = true;
        renderSidebar();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 230);
      }});

      // 手风琴展开/收起 & 图标轨浮出菜单
      sb.querySelectorAll("[data-grp-toggle]").forEach((btn) => {{
        const gid = btn.dataset.grpToggle;
        btn.addEventListener("click", () => {{
          if (sideRailMode) {{
            const gObj = _findGrpById(cfg.navTree || [], gid);
            if (gObj) showFlyoutFor(btn, tNode(gObj), flattenLeaves(gObj.children || []));
            return;
          }}
          if (openGroups.has(gid)) openGroups.delete(gid);
          else openGroups.add(gid);
          const box = btn.closest("[data-grp-box]");
          const isNowOpen = openGroups.has(gid);
          box?.classList.toggle("is-open", isNowOpen);
          btn.setAttribute("aria-expanded", isNowOpen ? "true" : "false");
          setTimeout(() => syncNavIndicator(false), 210);
        }});
        if (sideRailMode) {{
          btn.addEventListener("mouseenter", () => {{
            const gObj = _findGrpById(cfg.navTree || [], gid);
            if (gObj) showFlyoutFor(btn, tNode(gObj), flattenLeaves(gObj.children || []));
          }});
          btn.addEventListener("mouseleave", scheduleHideFlyout);
        }}
      }});

      sb.querySelectorAll("[data-nav-id]").forEach((b) => {{
        b.addEventListener("click", () => {{
          selectNode(b.dataset.navId);
          if (isFloating) {{ sideHidden = true; renderSidebar(); }}
        }});
      }});

      sb.querySelector("#wsSideSearch")?.addEventListener("input", (e) => {{
        const q = e.target.value.trim().toLowerCase();
        sb.querySelectorAll(".ws-nav-item").forEach((it) => {{ it.style.display = !q || (it.dataset.kw || "").includes(q) ? "" : "none"; }});
        if (q) sb.querySelectorAll("[data-grp-box]").forEach((g) => g.classList.add("is-open"));
        syncNavIndicator(true);
      }});

      // 拖拽调节宽度（Pointer Events + 双击复位）
      const resizer = sb.querySelector("#wsSideResizer");
      if (resizer) {{
        resizer.addEventListener("dblclick", () => {{
          sideWidth = Number(cfg.sidebar?.width || 236);
          try {{ localStorage.removeItem(_lsKey("side_w")); }} catch {{}}
          sb.style.width = `${{sideWidth}}px`;
          window.dispatchEvent(new Event("resize"));
        }});
        resizer.addEventListener("pointerdown", (e) => {{
          e.preventDefault();
          const startX = e.clientX;
          const startW = sb.getBoundingClientRect().width;
          const dir = ly === "sidebar_right" ? -1 : 1;
          resizer.classList.add("is-dragging");
          document.body.classList.add("is-resizing-col");
          resizer.setPointerCapture?.(e.pointerId);
          const onMove = (mv) => {{
            const nextW = Math.max(minW, Math.min(maxW, Math.round(startW + (mv.clientX - startX) * dir)));
            sideWidth = nextW;
            sb.style.width = `${{nextW}}px`;
          }};
          const onUp = () => {{
            resizer.classList.remove("is-dragging");
            document.body.classList.remove("is-resizing-col");
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            try {{ localStorage.setItem(_lsKey("side_w"), String(sideWidth)); }} catch {{}}
            window.dispatchEvent(new Event("resize"));
          }};
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        }});
      }}

      const navListEl = sb.querySelector(".ws-nav-list");
      navListEl?.addEventListener("scroll", () => syncNavIndicator(true), {{ passive: true }});
      navListEl?.addEventListener("transitionend", () => syncNavIndicator(true));
      requestAnimationFrame(() => {{ syncNavIndicator(true); setTimeout(() => syncNavIndicator(true), 230); }});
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
      if (_isGateLocked()) return;
      if (!allLeaves.length) return;
      const idx = Math.max(0, allLeaves.findIndex((x) => x.id === curNodeId));
      const next = allLeaves[(idx + delta + allLeaves.length) % allLeaves.length];
      if (next) selectNode(next.id);
    }}

    function selectNode(nid) {{
      if (_isGateLocked()) return;
      const nd = allLeaves.find((x) => x.id === nid);
      if (nd && nd.openMode === "newtab" && nd.url) {{
        const u = safeUrl(nd.url);
        if (u) window.open(u, "_blank", "noopener");
        return;
      }}
      curNodeId = nid;
      curDashSubPageIdx = 0;
      curDashSharedState = null;
      curDashSharedId = null;
      linkParams = {{}};
      if (nid !== "__portal__" && !openTabs.includes(nid)) openTabs.push(nid);
      try {{ history.replaceState(null, "", `#node=${{encodeURIComponent(nid)}}`); }} catch {{}}
      try {{ if (window.parent && window.parent !== window) window.parent.postMessage({{ type: "ws-node-selected", nodeId: nid }}, "*"); }} catch {{}}
      renderAllChrome();
      loadActiveNode();
    }}

    function openGlobalSearchPalette() {{
      if (_isGateLocked()) return;
      document.getElementById("wsCmdSearchMask")?.remove();
      const mask = document.createElement("div");
      mask.id = "wsCmdSearchMask";
      mask.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,.6);backdrop-filter:blur(4px);display:flex;align-items:flex-start;justify-content:center;padding-top:12vh;";
      mask.innerHTML = `<div style="width:460px;max-width:92vw;background:var(--ws-surface,#0F1D35);border:1px solid var(--ws-border,rgba(56,189,248,.25));border-radius:10px;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.5);">
        <div style="display:flex;align-items:center;padding:8px 12px;border-bottom:1px solid var(--ws-border,rgba(148,163,184,.18));gap:8px;">
          <span>🔍</span>
          <input id="wsCmdSearchInp" placeholder="搜索全站页面 / 大屏 / 报表 / 文档 (Esc 关闭)..." style="flex:1;background:transparent;border:none;outline:none;color:var(--ws-text,#E2E8F0);font-size:13px;" />
        </div>
        <div id="wsCmdSearchList" style="max-height:300px;overflow:auto;padding:6px;"></div>
      </div>`;
      document.body.appendChild(mask);
      const inp = mask.querySelector("#wsCmdSearchInp");
      const listEl = mask.querySelector("#wsCmdSearchList");
      const drawList = () => {{
        const kw = (inp.value || "").trim().toLowerCase();
        const hits = allLeaves.filter((n) => !kw || tNode(n).toLowerCase().includes(kw) || String(n.nodeType || "").toLowerCase().includes(kw));
        listEl.innerHTML = hits.length
          ? hits.slice(0, 20).map((n) => `<div data-cs-id="${{escHtml(n.id)}}" style="padding:7px 10px;border-radius:6px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-size:12.5px;">
              <span>${{escHtml(tNode(n))}}</span><span style="font-size:10.5px;opacity:.65;">${{escHtml(n.nodeType)}}</span>
            </div>`).join("")
          : `<div style="padding:18px;text-align:center;opacity:.6;font-size:12px;">无匹配页面</div>`;
        listEl.querySelectorAll("[data-cs-id]").forEach((row) => {{
          row.onmouseenter = () => {{ row.style.background = "rgba(56,189,248,.16)"; }};
          row.onmouseleave = () => {{ row.style.background = ""; }};
          row.onclick = () => {{ mask.remove(); selectNode(row.dataset.csId); }};
        }});
      }};
      drawList();
      inp.focus();
      inp.oninput = drawList;
      mask.onclick = (e) => {{ if (e.target === mask) mask.remove(); }};
      inp.onkeydown = (e) => {{ if (e.key === "Escape") mask.remove(); }};
    }}
    window.addEventListener("keydown", (e) => {{
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && cfg.interaction?.globalSearch !== false) {{
        e.preventDefault();
        openGlobalSearchPalette();
      }}
    }});

    window.addEventListener("hashchange", () => {{
      if (_isGateLocked()) return;
      const hNode = _readHashNode();
      if (hNode && hNode !== curNodeId && (hNode === "__portal__" || allLeaves.some((x) => x.id === hNode))) {{
        selectNode(hNode);
      }}
    }});

    let _wsStageRo = null;
    let _wsResizeHandler = null;
    function _disposeStageResources() {{
      if (activeRuntime) {{
        try {{ activeRuntime.dispose?.(); activeRuntime.destroy?.(); }} catch {{}}
        activeRuntime = null;
      }}
      if (_wsStageRo) {{
        try {{ _wsStageRo.disconnect(); }} catch {{}}
        _wsStageRo = null;
      }}
      if (_wsResizeHandler) {{
        try {{ window.removeEventListener("resize", _wsResizeHandler); }} catch {{}}
        _wsResizeHandler = null;
      }}
      const hostEl = document.getElementById("wsStageHost");
      if (hostEl) {{
        hostEl.querySelectorAll("[data-ec-host], [_echarts_instance_], .bi-widget-body, .bi-widget-body *").forEach((el) => {{
          if (el.__ecRo) {{ try {{ el.__ecRo.disconnect(); }} catch {{}} el.__ecRo = null; }}
          if (typeof el.__geoCleanup === "function") {{ try {{ el.__geoCleanup(); }} catch {{}} el.__geoCleanup = null; }}
          if (typeof el.__vizCleanup === "function") {{ try {{ el.__vizCleanup(); }} catch {{}} el.__vizCleanup = null; }}
          if (el._timerId) {{ clearInterval(el._timerId); el._timerId = null; }}
          if (el._decoTimer) {{ clearInterval(el._decoTimer); el._decoTimer = null; }}
          if (window.echarts?.getInstanceByDom) {{
            try {{
              const inst = window.echarts.getInstanceByDom(el);
              if (inst && !inst.isDisposed?.()) inst.dispose();
            }} catch {{}}
          }}
        }});
      }}
    }}

    function _renderDashboardStage(host, subEl, dash, datasetsMap, seq) {{
      if (seq !== loadSeq) return;
      _disposeStageResources();
      const dcfg = dash.config || {{}};
      const c = dcfg.canvas || dcfg;
      const pages = Array.isArray(dcfg.pages) && dcfg.pages.length ? dcfg.pages : [{{ name: "主视图", widgets: dcfg.widgets || [] }}];
      const pIdx = Math.max(0, Math.min(pages.length - 1, curDashSubPageIdx));
      curDashSubPageIdx = pIdx;
      const widgets = pages[pIdx].widgets || dcfg.widgets || [];
      const cw = Math.max(320, Number(c.width || dcfg.width || 1280));
      const ch = Math.max(240, Number(c.height || dcfg.height || 720));
      const isResp = c.layoutMode === "responsive";
      const isGrid12 = c.layoutMode === "grid12";
      const isGrid24 = c.layoutMode === "grid24";
      const isFixedCanvas = !isResp && !isGrid12 && !isGrid24;
      const isScifi = c.theme === "scifi";
      const palAttr = isScifi ? ` data-palette="${{String(c.palette || "power").replace(/"/g, "")}}"` : "";
      const skinKey = String(c.skinKey || "").replace(/[^a-z0-9_-]/gi, "");
      const bgPat = String(c.bgPattern || "").replace(/[^a-z0-9_-]/gi, "");
      const modeCls = [
        isGrid24 ? "bi-grid24" : isGrid12 ? "bi-grid12" : isResp ? "bi-responsive-grid" : "",
        isScifi ? "bi-scifi" : "",
        skinKey ? `bi-skin-${{skinKey}}` : "",
        (bgPat && !c.bgImageUrl) ? `bi-pat-${{bgPat}}` : "",
      ].filter(Boolean).join(" ");
      const safeBgColor = /^#[0-9a-fA-F]{{3,8}}$|^rgba?\\([0-9.,\\s%]+\\)$|^[a-zA-Z]{{3,24}}$/.test(String(c.bgColor || "").trim()) ? String(c.bgColor).trim() : "";
      const safeDashBgImg = c.bgImageUrl ? _sanitizeCssUrl(c.bgImageUrl) : "";
      const bgCss = [
        safeBgColor ? `background-color:${{safeBgColor}}` : "background-color:transparent",
        safeDashBgImg ? `background-image:url('${{escHtml(safeDashBgImg)}}');background-size:cover;background-position:center` : (bgPat ? "" : "background-image:none"),
      ].filter(Boolean).join(";");

      if (pages.length > 1) {{
        subEl.style.display = "flex";
        subEl.innerHTML = pages.map((pg, i) => `<button type="button" class="ws-subpage-btn ${{i === pIdx ? "active" : ""}}" data-sub-idx="${{i}}">${{escHtml(pg.name || `页面 ${{i + 1}}`)}}</button>`).join("");
        subEl.querySelectorAll("[data-sub-idx]").forEach((b) => b.addEventListener("click", () => {{
          curDashSubPageIdx = Number(b.dataset.subIdx) || 0;
          _disposeStageResources();
          _renderDashboardStage(host, subEl, dash, datasetsMap, seq);
        }}));
      }} else {{
        subEl.style.display = "none";
      }}

      const wmText = String(c.watermarkText || dcfg.watermarkText || "").trim();
      const wmHtml = wmText
        ? `<div class="bi-watermark-layer" style="pointer-events:none;position:absolute;inset:0;overflow:hidden;z-index:99;display:grid;grid-template-columns:repeat(3,1fr);align-items:center;justify-items:center;opacity:0.08;font-size:16px;font-weight:600;">${{Array(6).fill(`<span>${{wmText.replace(/&/g, "&amp;").replace(/</g, "&lt;")}}</span>`).join("")}}</div>`
        : "";
      host.innerHTML = `<div class="bi-preview-stage ${{isFixedCanvas ? "is-fixed" : ""}}" id="wsPreviewStage" style="width:100%;height:100%;${{safeBgColor ? `background-color:${{safeBgColor}};` : ""}}"><div class="bi-canvas-scaler" id="wsCanvasScaler"><div id="wsCanvasStage" class="bi-canvas ${{modeCls}}"${{palAttr}} style="${{isFixedCanvas ? `width:${{cw}}px;height:${{ch}}px;` : ""}}${{bgCss}};">${{wmHtml}}</div></div></div>`;
      const previewStage = document.getElementById("wsPreviewStage");
      const scaler = document.getElementById("wsCanvasScaler");
      const stage = document.getElementById("wsCanvasStage");
      if (isFixedCanvas && previewStage && scaler && stage) {{
        const fit = () => {{
          if (!previewStage || !scaler || !stage) return;
          const availW = Math.max(240, previewStage.clientWidth - 16);
          const availH = Math.max(200, previewStage.clientHeight - 16);
          const sc = Math.max(0.2, Math.min(2.0, availW / cw, availH / ch));
          stage.style.transformOrigin = "0 0";
          stage.style.transform = `scale(${{sc}})`;
          scaler.style.width = `${{Math.round(cw * sc)}}px`;
          scaler.style.height = `${{Math.round(ch * sc)}}px`;
        }};
        fit();
        requestAnimationFrame(fit);
        _wsResizeHandler = fit;
        window.addEventListener("resize", _wsResizeHandler);
        if (typeof ResizeObserver === "function") {{
          let rafId = 0;
          _wsStageRo = new ResizeObserver(() => {{
            if (rafId) cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(fit);
          }});
          _wsStageRo.observe(previewStage);
        }}
      }}

      const RT = window.__WS_RUNTIME;
      if (!RT?.renderScreenWithContainers || !RT?.renderBiWidget) {{
        if (window.__WS_FILE_FALLBACK_RUNTIME?.renderDashboard) {{
          activeRuntime = window.__WS_FILE_FALLBACK_RUNTIME.renderDashboard(stage, widgets, datasetsMap);
        }}
        return;
      }}
      if (!curDashSharedState || curDashSharedId !== dash.id) {{
        curDashSharedState = RT.createScreenSharedState ? RT.createScreenSharedState(dcfg) : null;
        curDashSharedId = dash.id;
      }}
      const runtime = RT.ScreenRuntime ? new RT.ScreenRuntime({{
        config: dcfg,
        widgets,
        datasetsMap,
        canvasEl: stage,
        dashboardId: dash.id,
        interactive: true,
        sharedState: curDashSharedState,
        activePageIdx: pIdx,
        confirmDanger: (msg) => Promise.resolve(window.confirm(String(msg || "确认执行此操作？"))),
        onDataRefreshed: (dsMap) => {{ Object.assign(datasetsMap, dsMap || {{}}); }},
        onNavigate: (nav) => {{
          if (nav?.targetId) {{
            const hit = (allLeaves || []).find((n) => String(n.targetId) === String(nav.targetId));
            if (hit) selectNode(hit.id);
          }}
        }},
        onSwitchScreenPage: (idx) => {{
          curDashSubPageIdx = Number(idx) || 0;
          _disposeStageResources();
          _renderDashboardStage(host, subEl, dash, datasetsMap, seq);
        }},
      }}) : null;
      activeRuntime = runtime;
      const containerTypes = RT.CONTAINER_WIDGET_TYPES || new Set(["ctrl_tab_container", "ctrl_group_box", "ctrl_stack_container", "ctrl_dialog", "ctrl_layout_box", "ctrl_splitter", "ctrl_scroll_area", "ctrl_toolbox", "ctrl_dock", "ctrl_wizard", "ctrl_mdi"]);
      const noHeadTypes = new Set([
        "title", "kpi", "text", "textbox", "decoration", "shape", "image", "page_nav", "clock", "marquee", "countdown", "video", "iframe", "filter",
        "ctrl_select", "ctrl_date", "ctrl_time", "ctrl_input", "ctrl_textarea", "ctrl_checkbox",
        "ctrl_button", "ctrl_switch", "ctrl_slider", "ctrl_radio", "ctrl_tabs", "ctrl_timer",
        "ctrl_spinbox", "ctrl_progress_bar", "ctrl_led", "ctrl_date_range", "ctrl_label",
        "ctrl_split_button", "ctrl_status_bar", "ctrl_dial", "ctrl_range_slider", "ctrl_calendar",
        "ctrl_prop_table",
        ...containerTypes,
      ]);
      const createWidgetNode = (w) => {{
        const el = document.createElement("div");
        const stObj = w.style || {{}};
        const isTrans = Boolean(stObj.transparent);
        const isDeco = w.type === "decoration" || w.type === "shape" || w.type === "page_nav" || w.type === "image" || isTrans;
        const isCtrl = String(w.type || "").startsWith("ctrl_");
        const frameCls = stObj.frame ? `frame-${{String(stObj.frame).replace(/[^a-z0-9_-]/gi, "")}}` : "";
        el.className = `bi-widget ${{frameCls}} ${{isDeco ? "is-deco" : ""}} ${{isTrans ? "is-transparent" : ""}} ${{isCtrl ? "is-qctrl" : ""}}`.trim();
        el.dataset.wid = w.id;
        el.dataset.wtype = w.type || "";
        el.style.left = `${{w.x || 0}}px`;
        el.style.top = `${{w.y || 0}}px`;
        el.style.width = `${{w.w || 320}}px`;
        el.style.height = `${{w.h || 200}}px`;
        el.style.zIndex = String(w.zIndex || 1);
        if (!w.parentId) {{
          if (isGrid24) {{
            const span24 = Number(w.gridCols || 0) || Math.max(4, Math.min(24, Math.round(((w.w || 320) / cw) * 24)));
            el.style.setProperty("--gcol", String(span24));
            el.style.setProperty("--gh", `${{Math.max(160, Number(w.h || 220))}}px`);
          }} else if (isResp || isGrid12) {{
            const spanCols = Number(w.colSpan || 0) || Math.max(3, Math.min(12, Math.round(((w.w || 320) / cw) * 12)));
            el.style.gridColumn = `span ${{spanCols}}`;
          }}
        }}
        const stShowHdr = (w.style || {{}}).showHeader;
        const showHead = !noHeadTypes.has(w.type) && stShowHdr !== false && Boolean(w.title);
        if (showHead) {{
          const head = document.createElement("div");
          head.className = "bi-widget-head";
          head.style.cursor = "default";
          const escWTitle = String(w.title || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
          head.innerHTML = `<span class="bi-widget-title">${{escWTitle}}</span>`;
          el.appendChild(head);
        }}
        const body = document.createElement("div");
        body.className = "bi-widget-body";
        el.appendChild(body);
        if (!containerTypes.has(w.type)) {{
          requestAnimationFrame(() => {{
            if (!body.isConnected) return;
            RT.renderBiWidget(body, w, datasetsMap, {{
              linkParams,
              interactive: true,
              runtime,
              pages,
              activePageIdx: pIdx,
              onSwitchPage: (ni) => {{
                curDashSubPageIdx = Math.max(0, Math.min(pages.length - 1, Number(ni) || 0));
                _disposeStageResources();
                _renderDashboardStage(host, subEl, dash, datasetsMap, seq);
              }},
              onLinkClick: async (srcW, val) => {{
                const lp = (srcW.dataConfig || {{}}).linkParam;
                if (lp) {{
                  linkParams[lp] = linkParams[lp] === val ? "" : val;
                  try {{
                    const _apiBase = (cfg.site?.apiBase || "").replace(/\\/$/, "");
                    const _canLive = !WS_STANDALONE || Boolean(_apiBase) || /^https?:$/i.test(window.location.protocol);
                    if (dash.id && _canLive) {{
                      const r = await fetch(`${{_apiBase}}/api/dashboards/${{dash.id}}/data`, {{
                        method: "POST",
                        headers: {{ "Content-Type": "application/json" }},
                        body: JSON.stringify({{ params: linkParams }}),
                      }});
                      if (r.ok) {{
                        const j = await r.json();
                        if (j?.datasets) Object.assign(datasetsMap, j.datasets);
                      }}
                    }}
                  }} catch {{}}
                  _renderDashboardStage(host, subEl, dash, datasetsMap, seq);
                }}
              }},
              onSignal: (srcW, sig, payload) => runtime?.emit?.(srcW.id, sig, payload),
              onRequestWriteback: (req) => runtime?.openWritebackModal?.(req),
              onRequestBatchWriteback: (req) => runtime?.openBatchWritebackModal?.(req),
              onRequestInsertRow: (req) => runtime?.openInsertRowModal?.(req),
            }});
          }});
        }}
        return el;
      }};
      RT.renderScreenWithContainers(stage, widgets, createWidgetNode, {{ runtime, datasetsMap, designMode: false }});
      requestAnimationFrame(() => {{
        if (activeRuntime === runtime) runtime?.flushPendingPageCalls?.();
      }});
    }}

    async function loadActiveNode() {{
      if (_isGateLocked()) return;
      const seq = ++loadSeq;
      _disposeStageResources();
      const host = document.getElementById("wsStageHost");
      const subEl = document.getElementById("wsSubpages");
      if (subEl) subEl.style.display = "none";

      if (curNodeId === "__portal__") {{
        const dashCnt = allLeaves.filter((n) => n.nodeType === "dashboard").length;
        const rptCnt = allLeaves.filter((n) => n.nodeType === "report").length;
        const docCnt = allLeaves.filter((n) => n.nodeType === "document").length;
        host.innerHTML = `<div style="padding:20px;max-width:1280px;margin:0 auto;overflow:auto;height:100%;">
          <div style="padding:24px 28px;border-radius:12px;background:linear-gradient(135deg,color-mix(in srgb,var(--ws-accent,#38BDF8) 22%,transparent),rgba(15,23,42,.55));border:1px solid var(--ws-border,rgba(56,189,248,.22));margin-bottom:18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:14px;">
            <div>
              <div style="font-size:22px;font-weight:800;letter-spacing:.3px;">${{escHtml(tSiteTitle())}}</div>
              <div style="font-size:13px;opacity:.8;margin-top:6px;">${{escHtml(cfg.site?.subtitle || "一站式可视化监测、报表分析与动态文档门户")}}</div>
            </div>
            <div style="display:flex;gap:14px;">
              <div style="text-align:center;padding:8px 14px;border-radius:8px;background:rgba(15,23,42,.45);"><div style="font-size:20px;font-weight:800;color:var(--ws-accent);">${{dashCnt}}</div><div style="font-size:11px;opacity:.75;">大屏看板</div></div>
              <div style="text-align:center;padding:8px 14px;border-radius:8px;background:rgba(15,23,42,.45);"><div style="font-size:20px;font-weight:800;color:#10B981;">${{rptCnt}}</div><div style="font-size:11px;opacity:.75;">统计表单</div></div>
              <div style="text-align:center;padding:8px 14px;border-radius:8px;background:rgba(15,23,42,.45);"><div style="font-size:20px;font-weight:800;color:#F59E0B;">${{docCnt}}</div><div style="font-size:11px;opacity:.75;">动态文档</div></div>
            </div>
          </div>
          <div class="ws-portal-grid">${{allLeaves.map((n) => `<div class="ws-portal-card" data-open-nid="${{escHtml(n.id)}}"><div style="font-weight:700;margin-bottom:6px;">${{escHtml(tNode(n))}}</div><div style="font-size:11px;color:var(--ws-muted);">${{escHtml(n.nodeType)}} · ${{escHtml(n.targetCode || "")}}</div></div>`).join("")}}</div>
        </div>`;
        host.querySelectorAll("[data-open-nid]").forEach((c) => c.addEventListener("click", () => selectNode(c.dataset.openNid)));
        return;
      }}
      const node = allLeaves.find((x) => x.id === curNodeId);
      if (!node) {{ host.innerHTML = `<div class="ws-empty">${{(I18N_UI[curLang] || I18N_UI["zh-CN"]).empty}}</div>`; return; }}
      if (node.nodeType === "portal_blocks") {{
        const blocks = Array.isArray(node.blocks) && node.blocks.length ? node.blocks : [
          {{ kind: "hero", title: tSiteTitle(), subtitle: cfg.site?.subtitle || "实时监测 · 交互调控 · 智能分析", ctaText: "进入核心大屏", ctaNodeId: (allLeaves.find((x) => x.nodeType === "dashboard") || {{}}).id || "" }},
          {{ kind: "kpi_strip", items: [{{ label: "在线页面", value: String(allLeaves.length), unit: "个" }}, {{ label: "数据大屏", value: String(allLeaves.filter((x) => x.nodeType === "dashboard").length), unit: "套" }}, {{ label: "统计报表", value: String(allLeaves.filter((x) => x.nodeType === "report").length), unit: "张" }}, {{ label: "运行状态", value: "99.9", unit: "%" }}] }},
          {{ kind: "feature_cards", title: "快速业务入口", items: allLeaves.filter((x) => x.id !== node.id).slice(0, 6).map((x) => ({{ title: tNode(x), desc: `${{x.nodeType}} · ${{x.targetCode || "业务模块"}}`, targetNodeId: x.id }})) }},
        ];
        const renderBlock = (bk) => {{
          const k = bk?.kind || "hero";
          if (k === "hero") {{
            const bgImg = _sanitizeCssUrl(bk.imageUrl);
            const ctaBtn = bk.ctaText ? `<button type="button" class="ws-btn" data-pb-goto="${{escHtml(bk.ctaNodeId || "")}}" style="height:34px;padding:0 16px;border-color:var(--ws-accent);background:var(--ws-accent);color:#061224;font-weight:700;margin-top:12px;">${{escHtml(bk.ctaText)}} →</button>` : "";
            return `<section style="padding:28px 32px;border-radius:12px;margin-bottom:16px;border:1px solid var(--ws-border,rgba(56,189,248,.22));background:${{bgImg ? `linear-gradient(90deg,rgba(7,18,38,.86),rgba(7,18,38,.55)),url('${{escHtml(bgImg)}}') center/cover` : "linear-gradient(135deg,color-mix(in srgb,var(--ws-accent,#38BDF8) 24%,transparent),rgba(15,23,42,.6))"}};">
              <div style="font-size:24px;font-weight:800;">${{escHtml(bk.title || tSiteTitle())}}</div>
              <div style="font-size:13.5px;opacity:.85;margin-top:6px;max-width:680px;line-height:1.6;">${{escHtml(bk.subtitle || "")}}</div>
              ${{ctaBtn}}
            </section>`;
          }}
          if (k === "kpi_strip") {{
            const its = Array.isArray(bk.items) ? bk.items : [];
            return `<section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px;">${{its.map((it) => `<div style="padding:14px 16px;border-radius:10px;background:var(--ws-surface,rgba(15,23,42,.55));border:1px solid var(--ws-border,rgba(148,163,184,.18));">
              <div style="font-size:11.5px;opacity:.75;">${{escHtml(it.label || "")}}</div>
              <div style="font-size:22px;font-weight:800;color:var(--ws-accent);margin-top:4px;font-family:monospace;">${{escHtml(it.value || "0")}}<span style="font-size:12px;margin-left:3px;opacity:.8;">${{escHtml(it.unit || "")}}</span></div>
            </div>`).join("")}}</section>`;
          }}
          if (k === "feature_cards") {{
            const its = Array.isArray(bk.items) ? bk.items : [];
            return `<section style="margin-bottom:16px;">${{bk.title ? `<div style="font-size:15px;font-weight:700;margin-bottom:10px;">${{escHtml(bk.title)}}</div>` : ""}}
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;">${{its.map((it) => `<div data-pb-goto="${{escHtml(it.targetNodeId || "")}}" style="padding:14px 16px;border-radius:10px;cursor:pointer;background:var(--ws-surface,rgba(15,23,42,.5));border:1px solid var(--ws-border,rgba(148,163,184,.18));">
                <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">${{escHtml(it.title || "")}}</div>
                <div style="font-size:12px;opacity:.75;line-height:1.5;">${{escHtml(it.desc || "")}}</div>
              </div>`).join("")}}</div></section>`;
          }}
          if (k === "split_media") {{
            const img = safeUrl(bk.imageUrl);
            return `<section style="display:grid;grid-template-columns:1.1fr 0.9fr;gap:16px;padding:18px;border-radius:10px;margin-bottom:16px;background:var(--ws-surface,rgba(15,23,42,.5));border:1px solid var(--ws-border,rgba(148,163,184,.18));align-items:center;">
              <div><div style="font-size:16px;font-weight:700;margin-bottom:6px;">${{escHtml(bk.title || "")}}</div><div style="font-size:13px;opacity:.85;line-height:1.65;">${{escHtml(bk.body || "")}}</div></div>
              <div>${{img ? `<img src="${{escHtml(img)}}" style="width:100%;max-height:200px;object-fit:cover;border-radius:8px;" />` : `<div style="height:140px;border-radius:8px;background:rgba(56,189,248,.1);display:flex;align-items:center;justify-content:center;opacity:.65;">图文展示区</div>`}}</div>
            </section>`;
          }}
          if (k === "timeline_news") {{
            const its = Array.isArray(bk.items) ? bk.items : [];
            return `<section style="padding:16px;border-radius:10px;margin-bottom:16px;background:var(--ws-surface,rgba(15,23,42,.5));border:1px solid var(--ws-border,rgba(148,163,184,.18));">
              <div style="font-size:14px;font-weight:700;margin-bottom:8px;">${{escHtml(bk.title || "最新动态")}}</div>
              ${{its.map((it) => `<div style="display:flex;gap:12px;padding:6px 0;border-bottom:1px dashed rgba(148,163,184,.16);font-size:12.5px;"><span style="opacity:.65;font-family:monospace;min-width:86px;">${{escHtml(it.date || "")}}</span><span>${{escHtml(it.text || "")}}</span></div>`).join("")}}
            </section>`;
          }}
          if (k === "contact_card") {{
            return `<section style="padding:16px 20px;border-radius:10px;margin-bottom:16px;background:var(--ws-surface,rgba(15,23,42,.5));border:1px solid var(--ws-border,rgba(148,163,184,.18));display:flex;justify-content:space-between;flex-wrap:wrap;gap:12px;font-size:12.5px;">
              <div><b>${{escHtml(bk.title || "联系与值班信息")}}</b><div style="opacity:.8;margin-top:4px;">${{escHtml(bk.address || "")}}</div></div>
              <div style="opacity:.85;">📞 ${{escHtml(bk.phone || "—")}} &nbsp; ✉ ${{escHtml(bk.email || "—")}}</div>
            </section>`;
          }}
          return "";
        }};
        host.innerHTML = `<div style="padding:18px 22px;max-width:1280px;margin:0 auto;overflow:auto;height:100%;">${{blocks.map(renderBlock).join("")}}</div>`;
        host.querySelectorAll("[data-pb-goto]").forEach((el) => {{
          el.addEventListener("click", () => {{ if (el.dataset.pbGoto) selectNode(el.dataset.pbGoto); }});
        }});
        return;
      }}
      if (node.nodeType === "custom_html") {{
        const rawHtml = _sanitizeCustomHtml(node.htmlContent || node.content || "");
        host.innerHTML = `<div style="padding:20px 26px;max-width:1180px;margin:0 auto;overflow:auto;height:100%;line-height:1.7;">${{rawHtml || '<div class="ws-empty">请在设计器中编辑自定义图文内容</div>'}}</div>`;
        return;
      }}
      if (node.nodeType === "iframe" && node.url) {{
        const su = safeUrl(node.url);
        if (!su) {{ host.innerHTML = `<div class="ws-empty">已拦截不安全的外部链接协议</div>`; return; }}
        host.innerHTML = `<iframe class="ws-ext-frame" src="${{escHtml(su)}}"></iframe>`;
        return;
      }}

      const apiBase = (cfg.site?.apiBase || "").replace(/\\/$/, "");
      const qParams = {{}};
      if (node.queryParams) {{
        new URLSearchParams(node.queryParams.replace(/^\\?/, "")).forEach((v, k) => {{ qParams[k] = v; }});
      }}

      // 大屏：在线模式或通过独立全栈 start_site.py (http/https) 启动时优先请求实时数据库/API 接口，纯静态或断连时无缝降级快照
      if (node.nodeType === "dashboard" && (node.targetId || node.targetCode)) {{
        host.innerHTML = `<div class="ws-empty">正在加载大屏...</div>`;
        let dash = null, datasetsMap = {{}};
        const canTryLiveApi = !WS_STANDALONE || Boolean(apiBase) || /^https?:$/i.test(window.location.protocol);
        if (canTryLiveApi) {{
          try {{
            const [dRes, dataRes] = await Promise.all([
              fetch(`${{apiBase}}/api/dashboards/${{node.targetId}}`),
              fetch(`${{apiBase}}/api/dashboards/${{node.targetId}}/data`, {{ method: "POST", headers: {{ "Content-Type": "application/json" }}, body: JSON.stringify({{ params: qParams }}) }}),
            ]);
            if (dRes.ok) {{
              dash = await dRes.json();
              datasetsMap = dataRes.ok ? ((await dataRes.json()).datasets || {{}}) : {{}};
            }}
          }} catch {{}}
        }}
        if (!dash && WS_STANDALONE) {{
          const bundle = await getOfflineBundle();
          const pagesMap = (bundle && bundle.pages) || {{}};
          const snap = pagesMap[node.targetCode] || pagesMap[`dashboard:${{node.targetId}}`] || pagesMap[node.id] || null;
          if (snap && snap.config) {{
            dash = snap;
            datasetsMap = snap.datasets || {{}};
          }}
        }}
        if (seq !== loadSeq) return;
        if (!dash) {{ host.innerHTML = `<div class="ws-empty">大屏加载失败或未打包该大屏快照</div>`; return; }}
        _renderDashboardStage(host, subEl, dash, datasetsMap, seq);
      }} else if ((node.nodeType === "document" || node.nodeType === "report") && (node.targetId || node.targetCode)) {{
        const label = node.nodeType === "document" ? "文档" : "表单";
        host.innerHTML = `<div class="ws-empty">正在加载${{label}}...</div>`;
        const canLiveDoc = !WS_STANDALONE || Boolean(apiBase) || /^https?:$/i.test(window.location.protocol);
        if (canLiveDoc) {{
          try {{
            const ep = node.nodeType === "document"
              ? `${{apiBase}}/api/documents/${{node.targetId}}/export`
              : `${{apiBase}}/api/reports/${{node.targetId}}/export`;
            const resp = await fetch(ep, {{
              method: "POST",
              headers: {{ "Content-Type": "application/json" }},
              body: JSON.stringify({{ format: "html", params: qParams }}),
            }});
            if (seq !== loadSeq) return;
            if (resp.ok) {{
              const htmlText = await resp.text();
              host.innerHTML = `<iframe class="ws-doc-frame"></iframe>`;
              host.querySelector("iframe").srcdoc = htmlText;
              return;
            }}
          }} catch {{}}
        }}
        if (WS_STANDALONE) {{
          const bundle = await getOfflineBundle();
          const pagesMap = (bundle && bundle.pages) || {{}};
          const snap = pagesMap[node.targetCode] || pagesMap[`${{node.nodeType}}:${{node.targetId}}`] || pagesMap[node.id] || null;
          if (seq !== loadSeq) return;
          if (snap && snap.htmlPath) {{
            const shp = safeUrl(snap.htmlPath);
            if (shp) {{
              host.innerHTML = `<iframe class="ws-doc-frame" src="${{escHtml(shp)}}"></iframe>`;
              return;
            }}
          }}
        }}
        host.innerHTML = `<div class="ws-empty">${{label}}加载失败</div>`;
      }} else {{
        host.innerHTML = `<div class="ws-empty">未绑定有效模板</div>`;
      }}
    }}

    function _curNodeSig() {{
      const nd = allLeaves.find((x) => x.id === curNodeId);
      if (!nd) return "";
      return [
        nd.id, nd.nodeType, nd.targetId, nd.targetCode, nd.url, nd.queryParams,
        nd.htmlContent || "",
        Array.isArray(nd.blocks) ? JSON.stringify(nd.blocks) : "",
      ].join("|");
    }}

    // 接收网站设计器的实时热更新补丁（仅允许同源预览态，0ms 无刷新更新风格、布局、顶栏、底图、侧栏与目录树；当前节点内容变化时自动重载）
    window.addEventListener("message", (ev) => {{
      if (ev.origin !== window.location.origin) return;
      if (new URLSearchParams(window.location.search).get("preview") !== "1") return;
      const d = ev.data;
      if (!d || d.type !== "ws-live-patch" || !d.config) return;
      const prevSig = _curNodeSig();
      const prevNodeId = curNodeId;
      const prevLayout = cfg.layout || "sidebar_left";
      cfg = d.config;
      curTheme = cfg.theme || curTheme;
      const nextLayout = cfg.layout || "sidebar_left";
      if (nextLayout !== prevLayout) {{
        if (_isDrawerOnlyLayout(nextLayout)) {{
          sideDisplayMode = "floating";
          sideHidden = true;
        }} else {{
          sideDisplayMode = cfg.sidebar?.displayMode || "docked";
          sideHidden = Boolean(cfg.sidebar?.defaultCollapsed || sideDisplayMode === "floating");
        }}
      }} else {{
        if (cfg.sidebar?.displayMode) sideDisplayMode = cfg.sidebar.displayMode;
      }}
      if (cfg.sidebar?.width) sideWidth = Number(cfg.sidebar.width) || sideWidth;
      if (cfg.i18n?.defaultLang && !(cfg.i18n.enabledLangs || []).includes(curLang)) curLang = cfg.i18n.defaultLang;
      allLeaves = flattenLeaves(cfg.navTree || []);
      if (!allLeaves.find((x) => x.id === curNodeId) && curNodeId !== "__portal__") {{
        curNodeId = cfg.site?.defaultNodeId || (allLeaves[0]?.id || "");
      }}
      if (!activeGroupId && (cfg.navTree || []).length) activeGroupId = cfg.navTree[0].id;
      applyThemeAndBg();
      renderAuthGateIfNeeded();
      renderAllChrome();
      // 热更新自定义 CSS 与自动轮播定时器
      const cssEl = document.getElementById("wsCustomCss");
      if (cssEl) cssEl.textContent = String(cfg.interaction?.customCss || "");
      if (carouselTimer) {{ clearInterval(carouselTimer); carouselTimer = null; }}
      const nextAutoPlay = Number(cfg.interaction?.autoPlaySec || 0);
      if (nextAutoPlay >= 5 || cfg.layout === "carousel_wall") {{
        carouselTimer = setInterval(() => {{ if (carouselPlaying && !document.hidden) stepNode(1); }}, Math.max(5, nextAutoPlay || 20) * 1000);
      }}
      if (autoRefreshTimer) {{ clearInterval(autoRefreshTimer); autoRefreshTimer = null; }}
      const nextRefSec = Number(cfg.interaction?.autoRefreshSec || 0);
      if (nextRefSec >= 5) {{
        autoRefreshTimer = setInterval(() => {{ if (!document.hidden) loadActiveNode(); }}, nextRefSec * 1000);
      }}
      if (curNodeId !== prevNodeId || _curNodeSig() !== prevSig) loadActiveNode();
    }});

    setInterval(() => {{
      const ck = document.getElementById("wsClock");
      if (ck) ck.textContent = new Date().toLocaleTimeString("zh-CN", {{ hour12: false }});
    }}, 1000);

    let autoRefreshTimer = null;
    const autoPlaySec = Number(cfg.interaction?.autoPlaySec || 0);
    if (autoPlaySec >= 5 || cfg.layout === "carousel_wall") {{
      carouselTimer = setInterval(() => {{ if (carouselPlaying && !document.hidden) stepNode(1); }}, Math.max(5, autoPlaySec || 20) * 1000);
    }}
    const autoRefSec = Number(cfg.interaction?.autoRefreshSec || 0);
    if (autoRefSec >= 5) {{
      autoRefreshTimer = setInterval(() => {{ if (!document.hidden) loadActiveNode(); }}, autoRefSec * 1000);
    }}
    window.addEventListener("keydown", (e) => {{
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : "";
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target && e.target.isContentEditable);
      if (!inInput && (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") || (e.altKey && e.key.toLowerCase() === "m"))) {{
        e.preventDefault();
        toggleSidebarOpen();
        return;
      }}
      if (e.key === "Escape" && !sideHidden) {{
        const lyNow = cfg.layout || "sidebar_left";
        const isFloatNow = _isDrawerOnlyLayout(lyNow) ? (sideDisplayMode !== "docked") : (sideDisplayMode === "floating");
        if (isFloatNow) {{ toggleSidebarOpen(false); return; }}
      }}
      if (cfg.interaction?.enableHotkeys !== false && !inInput) {{
        if (e.altKey && e.key === "ArrowLeft") {{ e.preventDefault(); stepNode(-1); }}
        else if (e.altKey && e.key === "ArrowRight") {{ e.preventDefault(); stepNode(1); }}
      }}
    }});

    let _bootLoaded = false;
    const _isGateLocked = () => Boolean(cfg.authGate?.enabled && sessionStorage.getItem(`ws_auth_${{WS_SITE.code}}`) !== "1");
    const _bootLoadOnce = () => {{ if (_bootLoaded || _isGateLocked()) return; _bootLoaded = true; loadActiveNode(); }};
    applyThemeAndBg();
    renderAuthGateIfNeeded();
    if (!_isGateLocked()) {{
      renderAllChrome();
      if (window.__WS_RUNTIME || (WS_STANDALONE && /^file:/i.test(window.location.protocol))) {{
        _bootLoadOnce();
      }} else {{
        window.addEventListener("ws-runtime-ready", _bootLoadOnce, {{ once: true }});
        if (WS_STANDALONE) setTimeout(_bootLoadOnce, 1500);
      }}
    }}
  </script>
</body>
</html>"""


def _collect_dashboard_dataset_codes(dcfg: dict[str, Any]) -> list[str]:
    """提取大屏所有单页与多子页引用的数据集编码列表。"""
    all_w: list[dict[str, Any]] = list(dcfg.get("widgets") or [])
    for pg in (dcfg.get("pages") or []):
        if isinstance(pg, dict):
            all_w.extend(pg.get("widgets") or [])
    codes = {
        str((w.get("dataConfig") or {}).get("datasetCode") or "").strip()
        for w in all_w
        if isinstance(w, dict) and (w.get("dataConfig") or {}).get("datasetCode")
    }
    return sorted(codes)


def _detect_extra_vendors(all_widget_types: set[str]) -> list[str]:
    """根据大屏实际使用的组件类型，按需补充对应的离线 vendor 资源。"""
    out = [
        "vendor/echarts.min.js",
        "vendor/china_provinces.geojson",
        "vendor/world_land.geojson",
    ]
    if any(t.startswith("gl_") for t in all_widget_types):
        out.append("vendor/echarts-gl.min.js")
    if "viz_uplot_scope" in all_widget_types:
        out.extend(["vendor/uPlot.iife.min.js", "vendor/uPlot.min.css"])
    if "viz_mermaid" in all_widget_types:
        out.append("vendor/mermaid.min.js")
    if "viz_cyto_topo" in all_widget_types:
        out.extend(["vendor/cytoscape.min.js", "vendor/dagre.min.js", "vendor/cytoscape-dagre.js"])
    if "viz_tv_chart" in all_widget_types:
        out.append("vendor/lightweight-charts.standalone.production.js")
    if "ec_regression" in all_widget_types:
        out.append("vendor/ecStat.min.js")
    if "viz_hls_video" in all_widget_types:
        out.append("vendor/hls.min.js")
    if any(t.startswith("geo_") for t in all_widget_types):
        out.extend(["vendor/deck.gl.min.js", "vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "vendor/pmtiles.js"])
    if any(t.startswith("l7_") for t in all_widget_types):
        out.extend(["vendor/l7.min.js", "vendor/maplibre-gl.js", "vendor/maplibre-gl.css"])
    return list(dict.fromkeys(out))


def build_web_site_package_zip(
    site_id: int,
    include_runtime: bool = True,
    include_datasources: bool = True,
    include_sqlite_db: bool = True,
    include_api_configs: bool = False,
    include_secrets: bool = False,
) -> tuple[str, bytes]:
    """将指定站点一键打包为可独立部署运行的完整全栈发布包：
    - 静态前端与全量离线运行时（index.html + static/）
    - 完整数据源定义（config/datasources.json）、数据集定义（config/datasets.json）、API 配置（config/api_config.json）
    - 关联 SQLite 业务库文件（db/*.db，自动改写相对路径）
    - 零第三方依赖独立后端服务 start_site.py（内置实时 SQLite/关系库/REST API 查询接口 + 快照自动兜底）
    """
    from urllib.parse import parse_qs

    from backend.services.auth_service import decrypt_sensitive_config, mask_sensitive_config
    from backend.services.datasource_service import execute_datasets_parallel
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_html
    from backend.services.export_service import export_report_to_html
    from backend.services.report_engine import render_report
    from backend.services.smart_generator import get_ai_runtime_config
    from backend.services.standalone_site_server import (
        extract_dataset_codes_recursive,
        render_standalone_start_py,
        render_standalone_start_sh,
    )

    site = get_web_site(site_id)
    if not site:
        raise ValueError("站点不存在")

    cfg = copy.deepcopy(site.get("config") or {})
    assets_to_pack: list[tuple[str, bytes]] = []
    packed_asset_names: set[str] = set()
    uploads_dir = get_uploads_dir()

    def _bundle_upload_url(url: str, prefix: str) -> str:
        m = re.search(r"/api/uploads/([a-zA-Z0-9._-]+)", str(url or ""))
        if not m:
            return url
        uid = re.sub(r"[^a-zA-Z0-9._-]+", "", m.group(1)).lstrip(".")
        safe_pref = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(prefix or "asset"))[:40] or "asset"
        if not uid or ".." in uid:
            return url
        uploads_root = uploads_dir.resolve()
        for cand in uploads_dir.glob(f"{uid}*"):
            try:
                rp = cand.resolve()
            except Exception:
                continue
            if rp.is_file() and uploads_root in rp.parents:
                safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", rp.name).lstrip(".") or "file"
                rel = f"assets/{safe_pref}_{safe_name}"
                if rel not in packed_asset_names:
                    packed_asset_names.add(rel)
                    assets_to_pack.append((rel, rp.read_bytes()))
                return f"./{rel}"
        return url

    if isinstance(cfg.get("site"), dict) and cfg["site"].get("faviconUrl"):
        cfg["site"]["faviconUrl"] = _bundle_upload_url(cfg["site"]["faviconUrl"], "favicon")
    if isinstance(cfg.get("header"), dict) and cfg["header"].get("logoUrl"):
        cfg["header"]["logoUrl"] = _bundle_upload_url(cfg["header"]["logoUrl"], "logo")
    if isinstance(cfg.get("background"), dict) and cfg["background"].get("imageUrl"):
        cfg["background"]["imageUrl"] = _bundle_upload_url(cfg["background"]["imageUrl"], "bg")
    for lf_img in _flatten_nav_leaves(cfg.get("navTree") or []):
        if lf_img.get("nodeType") == "portal_blocks" and isinstance(lf_img.get("blocks"), list):
            for bi_idx, blk in enumerate(lf_img["blocks"]):
                if isinstance(blk, dict) and isinstance(blk.get("imageUrl"), str) and "/api/uploads/" in blk["imageUrl"]:
                    blk["imageUrl"] = _bundle_upload_url(blk["imageUrl"], f"pb_{lf_img.get('id', 'p')}_{bi_idx}")
        elif lf_img.get("nodeType") == "custom_html" and isinstance(lf_img.get("html"), str) and "/api/uploads/" in lf_img["html"]:
            lf_img["html"] = re.sub(
                r"/api/uploads/[a-zA-Z0-9._-]+",
                lambda mm: _bundle_upload_url(mm.group(0), f"ch_{lf_img.get('id', 'h')}"),
                lf_img["html"],
            )

    pages_snapshot: dict[str, Any] = {}
    pages_inline_index: dict[str, Any] = {}
    html_pages_to_pack: list[tuple[str, bytes]] = []
    all_widget_types: set[str] = set()
    all_dataset_codes: set[str] = set()
    leaves = _flatten_nav_leaves(cfg.get("navTree") or [])

    with get_meta_conn() as conn:
        for lf in leaves:
            ntype, tid, tcode = lf.get("nodeType"), lf.get("targetId"), lf.get("targetCode") or lf.get("id")
            q_raw = str(lf.get("queryParams") or "").lstrip("?")
            q_params = {k: v[-1] for k, v in parse_qs(q_raw).items() if v} if q_raw else {}

            if ntype == "dashboard" and tid:
                r = conn.execute("SELECT id, code, name, category, config_json FROM dashboards WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    dcfg = json.loads(r["config_json"] or "{}")
                    # 收集组件类型以便按需打包 vendor，并改写大屏底图与图片资源路径
                    if isinstance(dcfg.get("canvas"), dict) and isinstance(dcfg["canvas"].get("bgImageUrl"), str) and "/api/uploads/" in dcfg["canvas"]["bgImageUrl"]:
                        dcfg["canvas"]["bgImageUrl"] = _bundle_upload_url(dcfg["canvas"]["bgImageUrl"], f"bg_{r['id']}")
                    for w in list(dcfg.get("widgets") or []) + [ww for pg in (dcfg.get("pages") or []) for ww in (pg.get("widgets") or [])]:
                        if isinstance(w, dict):
                            if w.get("type"):
                                all_widget_types.add(str(w["type"]))
                            st = w.get("style") or {}
                            if isinstance(st, dict) and isinstance(st.get("url"), str) and "/api/uploads/" in st["url"]:
                                st["url"] = _bundle_upload_url(st["url"], f"w_{r['id']}")
                            dc = w.get("dataConfig") or {}
                            if isinstance(dc, dict) and isinstance(dc.get("url"), str) and "/api/uploads/" in dc["url"]:
                                dc["url"] = _bundle_upload_url(dc["url"], f"w_{r['id']}")
                    ds_codes = _collect_dashboard_dataset_codes(dcfg)
                    all_dataset_codes.update(ds_codes)
                    ds_map: dict[str, Any] = {}
                    if ds_codes:
                        try:
                            ds_map, _ = execute_datasets_parallel(ds_codes, runtime_params=q_params, limit=1000)
                        except Exception:
                            ds_map = {}
                    page_entry = {
                        "type": "dashboard",
                        "id": int(r["id"]),
                        "code": str(r["code"]),
                        "name": str(r["name"]),
                        "category": str(r["category"] or ""),
                        "config": dcfg,
                        "datasets": ds_map,
                    }
                    pages_snapshot[tcode] = page_entry
                    pages_snapshot[f"dashboard:{r['id']}"] = page_entry
                    pages_inline_index[tcode] = {"type": "dashboard", "id": int(r["id"]), "code": str(r["code"]), "name": str(r["name"])}
            elif ntype == "report" and tid:
                r = conn.execute("SELECT id, code, name, config_json FROM reports WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    rel_html = f"pages/report_{r['id']}.html"
                    try:
                        rcfg = json.loads(r["config_json"] or "{}")
                        all_dataset_codes |= extract_dataset_codes_recursive(rcfg)
                        rendered_r = render_report(rcfg, runtime_params=q_params)
                        html_bytes = export_report_to_html(rendered_r, title=str(r["name"]))
                        if isinstance(html_bytes, str):
                            html_bytes = html_bytes.encode("utf-8")
                        html_pages_to_pack.append((rel_html, html_bytes))
                    except Exception as exc:
                        html_pages_to_pack.append((rel_html, f"<!doctype html><meta charset='utf-8'><body style='padding:24px;font-family:sans-serif'><h3>{html.escape(str(r['name']))}</h3><p>离线预渲染降级：{html.escape(str(exc))}</p></body>".encode("utf-8")))
                    entry = {"type": "report", "id": int(r["id"]), "code": str(r["code"]), "name": str(r["name"]), "htmlPath": f"./{rel_html}"}
                    pages_snapshot[tcode] = entry
                    pages_snapshot[f"report:{r['id']}"] = entry
                    pages_inline_index[tcode] = entry
            elif ntype == "document" and tid:
                r = conn.execute("SELECT id, code, name, config_json FROM documents WHERE id = ?", (int(tid),)).fetchone()
                if r:
                    rel_html = f"pages/doc_{r['id']}.html"
                    try:
                        doc_cfg = json.loads(r["config_json"] or "{}")
                        all_dataset_codes |= extract_dataset_codes_recursive(doc_cfg)
                        rendered_d = render_document(doc_cfg, runtime_params=q_params)
                        html_bytes = export_document_to_html(rendered_d, title=str(r["name"]))
                        if isinstance(html_bytes, str):
                            html_bytes = html_bytes.encode("utf-8")
                        html_pages_to_pack.append((rel_html, html_bytes))
                    except Exception as exc:
                        html_pages_to_pack.append((rel_html, f"<!doctype html><meta charset='utf-8'><body style='padding:24px;font-family:sans-serif'><h3>{html.escape(str(r['name']))}</h3><p>离线预渲染降级：{html.escape(str(exc))}</p></body>".encode("utf-8")))
                    entry = {"type": "document", "id": int(r["id"]), "code": str(r["code"]), "name": str(r["name"]), "htmlPath": f"./{rel_html}"}
                    pages_snapshot[tcode] = entry
                    pages_snapshot[f"document:{r['id']}"] = entry
                    pages_inline_index[tcode] = entry

        # 收集站点关联数据集（含联邦子数据集）、数据源连接定义、SQLite 数据库文件与 API 配置
        exported_datasets: list[dict[str, Any]] = []
        exported_datasources: list[dict[str, Any]] = []
        sqlite_dbs_to_pack: list[tuple[str, bytes]] = []
        packed_db_names: set[str] = set()
        exported_api_configs: dict[str, Any] = {}

        if include_datasources:
            all_dset_rows = conn.execute("SELECT * FROM datasets ORDER BY id ASC").fetchall()
            dset_by_code = {str(r["code"]): dict(r) for r in all_dset_rows}
            # 递归展开联邦数据集依赖
            q_codes = list(all_dataset_codes)
            while q_codes:
                cur_c = q_codes.pop(0)
                rec = dset_by_code.get(cur_c)
                if rec and rec.get("type") == "federated":
                    try:
                        fs = json.loads(rec.get("query_text") or "{}")
                        for sub in (fs.get("left"), fs.get("right")):
                            if sub and sub not in all_dataset_codes:
                                all_dataset_codes.add(str(sub))
                                q_codes.append(str(sub))
                    except Exception:
                        pass
            needed_src_ids: set[int] = set()
            for c_code in sorted(all_dataset_codes):
                rec = dset_by_code.get(c_code)
                if not rec:
                    continue
                if rec.get("datasource_id") is not None:
                    needed_src_ids.add(int(rec["datasource_id"]))
                try:
                    p_list = json.loads(rec.get("params_json") or "[]")
                except Exception:
                    p_list = []
                try:
                    f_list = json.loads(rec.get("fields_json") or "[]")
                except Exception:
                    f_list = []
                try:
                    f_meta = json.loads(rec.get("field_meta_json") or "{}")
                except Exception:
                    f_meta = {}
                try:
                    d_cfg = json.loads(rec.get("config_json") or "{}")
                except Exception:
                    d_cfg = {}
                exported_datasets.append({
                    "id": int(rec["id"]),
                    "code": str(rec["code"]),
                    "name": str(rec.get("name") or rec["code"]),
                    "type": str(rec.get("type") or "sql"),
                    "datasource_id": rec.get("datasource_id"),
                    "scene_code": str(rec.get("scene_code") or "general"),
                    "query_text": str(rec.get("query_text") or ""),
                    "params": p_list,
                    "fields": f_list,
                    "field_meta": f_meta,
                    "config": d_cfg,
                })

            if needed_src_ids:
                src_rows = conn.execute("SELECT * FROM datasources ORDER BY id ASC").fetchall()
            else:
                src_rows = []
            for sr in src_rows:
                sid = int(sr["id"])
                if sid not in needed_src_ids:
                    continue
                try:
                    raw_cfg = json.loads(sr["config_json"] or "{}")
                except Exception:
                    raw_cfg = {}
                dec_cfg = decrypt_sensitive_config(raw_cfg)
                out_cfg = copy.deepcopy(dec_cfg) if include_secrets else mask_sensitive_config(dec_cfg)
                s_type = str(sr["type"] or "sqlite").lower()
                # 若为本地 SQLite 文件且开启打包数据库文件，则先解析变量路径再拷贝至 db/ds<id>_<name> 并改写为相对路径（严禁打包主元数据库 report.db）
                if s_type == "sqlite" and include_sqlite_db and isinstance(out_cfg, dict):
                    from backend.services.datasource_service import _is_meta_db_file, _resolve_env_placeholders, _resolve_sqlite_path
                    raw_p = str(_resolve_env_placeholders(out_cfg.get("path") or "")).strip()
                    try:
                        db_fp = _resolve_sqlite_path(raw_p)
                    except Exception:
                        db_fp = Path(raw_p) if raw_p else Path("__invalid__")
                    if db_fp.is_file() and not _is_meta_db_file(db_fp) and db_fp.stat().st_size <= 50 * 1024 * 1024:
                        rel_db = f"db/ds{sid}_{db_fp.name}"
                        if rel_db not in packed_db_names:
                            packed_db_names.add(rel_db)
                            sqlite_dbs_to_pack.append((rel_db, db_fp))
                        out_cfg["path"] = f"./{rel_db}"
                exported_datasources.append({
                    "id": sid,
                    "name": str(sr["name"]),
                    "type": s_type,
                    "description": str(sr["description"] or ""),
                    "config": out_cfg,
                })

        if include_api_configs:
            exported_api_configs["ai_config"] = get_ai_runtime_config(mask_key=not include_secrets)
            for srow in conn.execute("SELECT key, value_json FROM system_settings ORDER BY key ASC").fetchall():
                sk = str(srow["key"] or "")
                if not sk or sk == "ai_config" or sk.endswith("_seed_ver"):
                    continue
                raw_v = srow["value_json"] or ""
                try:
                    parsed_v = json.loads(raw_v)
                    dec_v = decrypt_sensitive_config(parsed_v)
                    exported_api_configs[sk] = dec_v if include_secrets else mask_sensitive_config(dec_v)
                except Exception:
                    exported_api_configs[sk] = raw_v

    # 打包前统一脱敏 authGate.passcode（无论 enabled 真假），严禁明文口令写入 data/site_bundle.json 或 site_bundle.js
    bundle_cfg = copy.deepcopy(cfg)
    _sanitize_auth_gate_cfg(bundle_cfg, str(site.get("code") or ""))
    site_for_pkg = {**site, "config": bundle_cfg}
    full_bundle = {
        "exported_at": _now_str(),
        "site": {"code": site["code"], "name": site["name"], "scene_code": site["scene_code"]},
        "config": bundle_cfg,
        "pages": pages_snapshot,
        "meta": {
            "datasources": len(exported_datasources),
            "datasets": len(exported_datasets),
            "sqlite_dbs": len(sqlite_dbs_to_pack),
            "api_configs": len(exported_api_configs),
            "includes_secrets": bool(include_secrets),
        },
    }
    inline_stub = {
        "exported_at": full_bundle["exported_at"],
        "bundleUrl": "./data/site_bundle.json",
        "site": full_bundle["site"],
        "pages": pages_inline_index,
        "meta": full_bundle["meta"],
    }
    index_html = render_published_site_html(
        site_for_pkg,
        standalone=True,
        snapshot_bundle=inline_stub,
        include_runtime=include_runtime,
    )

    from backend.services.standalone_site_server import (
        render_standalone_start_bat,
        render_standalone_start_command,
    )
    start_py = render_standalone_start_py(str(site["code"]), str(site["name"]))
    start_sh = render_standalone_start_sh(str(site["code"]))
    start_bat = render_standalone_start_bat(str(site["name"]), str(site["code"]))
    start_cmd = render_standalone_start_command(str(site["name"]), str(site["code"]))
    nginx_conf = f"""# Nginx 独立全栈站点部署示例（站点：{site['code']}）
server {{
    listen 80;
    server_name _;
    root /var/www/site_{site['code']};
    index index.html;
    # 安全防护：禁止公网直接下载配置、内嵌数据库、部署脚本与说明文件（不区分大小写）
    location ~* ^/(config|db|start_site|启动网站|Dockerfile|docker-compose|site_config\\.json|nginx\\.conf|DEPLOY_README\\.md) {{
        deny all;
        return 403;
    }}
    location / {{ try_files $uri $uri/ /index.html; }}
    # 反向代理至本站点自带的 start_site.py 数据库与 API 查询服务：
    location /api/ {{
        proxy_pass http://127.0.0.1:8088/api/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }}
}}
"""
    dockerfile_txt = """FROM python:3.11-slim
WORKDIR /app
COPY . /app
EXPOSE 8088
CMD ["python", "start_site.py", "--host", "0.0.0.0", "--port", "8088", "--no-browser"]
"""
    docker_compose_yml = f"""services:
  site_{re.sub(r'[^a-zA-Z0-9_]', '_', str(site['code']))}:
    build: .
    container_name: report_site_{re.sub(r'[^a-zA-Z0-9_-]', '_', str(site['code']))}
    ports:
      - "8088:8088"
    restart: unless-stopped
"""
    deploy_md = f"""# {site['name']}（完整独立全栈发布包）

- **站点编码**：`{site['code']}` · **场景**：`{site['scene_code']}` · **打包时间**：`{_now_str()}`
- **随包完整资产**：
  - `index.html` & `static/`：独立门户前端与全量离线运行时（优先调用本包实时数据库 API，断连或纯静态打开时自动降级快照）
  - `config/datasources.json`：**{len(exported_datasources)} 个数据源连接定义**（SQLite 路径已自动映射为 `./db/*.db`，MySQL/PG/REST API 可直接按生产环境修改连接）
  - `config/datasets.json`：**{len(exported_datasets)} 个数据集 SQL / REST API 查询与字段定义**
  - `config/api_config.json`：系统与 AI API 配置（`includes_secrets={include_secrets}`）
  - `db/`：**{len(sqlite_dbs_to_pack)} 个内嵌 SQLite 业务数据库文件**（开箱直连实时 SQL 查询）
  - `data/site_bundle.json`：所有关联大屏配置与打包时刻的静态数据快照兜底
  - `pages/` & `assets/`：预渲染表单/文档 HTML 及自定义 Logo/底图/上传图片
- **内置数据库与 API 接口（启动 `start_site.py` 即刻生效）**：
  - `GET  /api/health` — 健康检查与数据源/数据集统计
  - `GET  /api/datasources` — 查看已加载数据源清单（密码自动脱敏）
  - `GET  /api/datasets` — 查看全部数据集定义与字段列表
  - `GET/POST /api/datasets/{{code}}/query` — 实时执行 SQLite / 关系库 / REST API / JSON 查询（支持 URL 或 JSON 参数）
  - `GET  /api/dashboards/{{id}}` & `POST /api/dashboards/{{id}}/data` — 实时并发拉取大屏最新数据
- **一键启动**：
  - Windows：双击 `start_site.bat` 或运行 `python start_site.py`（默认 `http://127.0.0.1:8088`）
  - Linux/macOS：执行 `bash start_site.sh`
  - 若连接 MySQL / PostgreSQL，请在目标服务器安装对应驱动：`pip install sqlalchemy pymysql psycopg2-binary`
"""

    def _write_exec_file(zf_obj: zipfile.ZipFile, arcname: str, content_bytes: bytes) -> None:
        zi = zipfile.ZipInfo(arcname)
        zi.compress_type = zipfile.ZIP_DEFLATED
        zi.external_attr = (0o100755 & 0xFFFF) << 16
        zf_obj.writestr(zi, content_bytes)

    _RUNTIME_JS_ALLOWLIST = {
        "screen_runtime.js", "widget_library.js", "charts.js", "viz_engines.js",
        "geo_engines.js", "ts_curve.js", "screen_pro_widgets.js", "screen_skins.js",
        "doc_shapes.js", "i18n.js", "api.js", "virtual_table.js", "ws_file_runtime.js",
    }

    full_bundle_json_str = json.dumps(full_bundle, ensure_ascii=False)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("index.html", index_html.encode("utf-8"))
        zf.writestr("site_config.json", json.dumps(inline_stub, ensure_ascii=False, indent=2).encode("utf-8"))
        zf.writestr("data/site_bundle.json", full_bundle_json_str.encode("utf-8"))
        zf.writestr("data/site_bundle.js", f"window.__WS_OFFLINE_BUNDLE__ = {full_bundle_json_str};\n".encode("utf-8"))
        if include_datasources:
            from backend.services.datasource_service import get_ds_env_vars_config
            zf.writestr("config/datasources.json", json.dumps(exported_datasources, ensure_ascii=False, indent=2).encode("utf-8"))
            zf.writestr("config/datasets.json", json.dumps(exported_datasets, ensure_ascii=False, indent=2).encode("utf-8"))
            zf.writestr("config/env_vars.json", json.dumps(get_ds_env_vars_config(include_refs=False), ensure_ascii=False, indent=2).encode("utf-8"))
        if include_api_configs:
            zf.writestr("config/api_config.json", json.dumps(exported_api_configs, ensure_ascii=False, indent=2).encode("utf-8"))
        for rel_db, db_fp in sqlite_dbs_to_pack:
            zf.write(db_fp, arcname=rel_db)
        zf.writestr("start_site.py", start_py.encode("utf-8"))
        zf.writestr("启动网站.bat", start_bat.encode("utf-8"))
        zf.writestr("start_site.bat", start_bat.encode("utf-8"))
        _write_exec_file(zf, "启动网站.command", start_cmd.encode("utf-8"))
        _write_exec_file(zf, "start_site.sh", start_sh.encode("utf-8"))
        zf.writestr("nginx.conf.example", nginx_conf.encode("utf-8"))
        zf.writestr("Dockerfile", dockerfile_txt.encode("utf-8"))
        zf.writestr("docker-compose.yml", docker_compose_yml.encode("utf-8"))
        zf.writestr("DEPLOY_README.md", deploy_md.encode("utf-8"))
        for rel_path, raw_bytes in assets_to_pack:
            zf.writestr(rel_path, raw_bytes)
        for rel_path, raw_bytes in html_pages_to_pack:
            zf.writestr(rel_path, raw_bytes)
        if include_runtime:
            fe_root = Path(__file__).resolve().parents[2] / "frontend"
            for css_name in ("themes.css", "app.css"):
                css_fp = fe_root / "css" / css_name
                if css_fp.is_file():
                    zf.writestr(f"static/css/{css_name}", css_fp.read_bytes())
            js_dir = fe_root / "js"
            if js_dir.is_dir():
                for jname in sorted(_RUNTIME_JS_ALLOWLIST):
                    jf = js_dir / jname
                    if jf.is_file():
                        zf.writestr(f"static/js/{jf.name}", jf.read_bytes())
            for v_rel in _detect_extra_vendors(all_widget_types):
                v_fp = fe_root / v_rel
                if v_fp.is_file():
                    zf.writestr(f"static/{v_rel}", v_fp.read_bytes())

    return f"site_{site['code']}.zip", buf.getvalue()
