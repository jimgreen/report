/**
 * 全平台公用可视化组件库（Report Universal Widget Library）：
 * - 从大屏设计器提取的 20 种全离线通用组件单一真源（Single Source of Truth）
 * - 同时供大屏设计器、表单设计器、文档设计器定义、调用、渲染与运行预览
 * - 提供 大屏 <-> 表单 <-> 文档 三向无损结构转换，支撑跨模板与跨模块自由复制粘贴
 */

import { t } from "./i18n.js";

/** 大屏 / 通用组件剪贴板协议标记（与 REPORT_DOC_V1 / REPORT_RPT_V1 协同） */
export const TH_CLIP_BI_TAG = "REPORT_BI_V1";

/** 20 种全平台公用组件元数据清单 */
export const UNIVERSAL_WIDGET_LIBRARY = [
  { type: "title", labelKey: "bi.w.title", fallback: "标题栏", w: 600, h: 42, height: 64, needsData: false },
  { type: "kpi", labelKey: "bi.w.kpi", fallback: "KPI 翻牌器", w: 280, h: 88, height: 120, needsData: true },
  { type: "line", labelKey: "bi.w.line", fallback: "折线图", w: 480, h: 260, height: 220, needsData: true },
  { type: "bar", labelKey: "bi.w.bar", fallback: "柱状图", w: 380, h: 260, height: 220, needsData: true },
  { type: "pie", labelKey: "bi.w.pie", fallback: "环形/饼图", w: 340, h: 260, height: 220, needsData: true },
  { type: "gauge", labelKey: "bi.w.gauge", fallback: "仪表盘", w: 260, h: 260, height: 210, needsData: true },
  { type: "radar", labelKey: "bi.w.radar", fallback: "雷达图", w: 340, h: 260, height: 220, needsData: true },
  { type: "table", labelKey: "bi.w.table", fallback: "滚屏表格", w: 560, h: 260, height: 220, needsData: true },
  { type: "funnel", labelKey: "bi.w.funnel", fallback: "转化漏斗", w: 380, h: 270, height: 220, needsData: true },
  { type: "scatter", labelKey: "bi.w.scatter", fallback: "气泡散点", w: 400, h: 270, height: 220, needsData: true },
  { type: "liquid", labelKey: "bi.w.liquid", fallback: "波浪水球", w: 230, h: 250, height: 200, needsData: true },
  { type: "wordcloud", labelKey: "bi.w.wordcloud", fallback: "权重词云", w: 380, h: 260, height: 200, needsData: true },
  { type: "progress", labelKey: "bi.w.progress", fallback: "进度排行", w: 360, h: 260, height: 210, needsData: true },
  { type: "map", labelKey: "bi.w.map", fallback: "飞线地图", w: 400, h: 270, height: 250, needsData: true },
  { type: "clock", labelKey: "bi.w.clock", fallback: "实时时钟", w: 190, h: 42, height: 96, needsData: false },
  { type: "marquee", labelKey: "bi.w.marquee", fallback: "跑马灯", w: 340, h: 42, height: 64, needsData: false },
  { type: "filter", labelKey: "bi.w.filter", fallback: "联动筛选", w: 210, h: 42, height: 64, needsData: true },
  { type: "image", labelKey: "bi.w.image", fallback: "图片/Logo", w: 260, h: 160, height: 180, needsData: false },
  { type: "iframe", labelKey: "bi.w.iframe", fallback: "Iframe 嵌入", w: 420, h: 260, height: 240, needsData: false },
  { type: "status", labelKey: "bi.w.status", fallback: "状态指示灯", w: 320, h: 120, height: 130, needsData: true },
  { type: "combo", labelKey: "bi.w.combo", fallback: "柱折双轴图", w: 460, h: 270, height: 230, needsData: true },
  { type: "carousel_card", labelKey: "bi.w.carouselCard", fallback: "轮播指标卡", w: 340, h: 200, height: 180, needsData: true },
  // 12 种离线 Apache ECharts 炫酷高阶可视化控件
  { type: "ec_sankey", labelKey: "bi.w.ecSankey", fallback: "桑基流向图", w: 460, h: 280, height: 240, needsData: true },
  { type: "ec_sunburst", labelKey: "bi.w.ecSunburst", fallback: "旭日钻取图", w: 360, h: 280, height: 240, needsData: true },
  { type: "ec_treemap", labelKey: "bi.w.ecTreemap", fallback: "矩形树图", w: 440, h: 270, height: 230, needsData: true },
  { type: "ec_heatmap", labelKey: "bi.w.ecHeatmap", fallback: "热力矩阵图", w: 480, h: 270, height: 230, needsData: true },
  { type: "ec_graph", labelKey: "bi.w.ecGraph", fallback: "关系拓扑图", w: 460, h: 290, height: 250, needsData: true },
  { type: "ec_polar", labelKey: "bi.w.ecPolar", fallback: "极坐标玫瑰", w: 360, h: 280, height: 240, needsData: true },
  { type: "ec_boxplot", labelKey: "bi.w.ecBoxplot", fallback: "盒须分位图", w: 440, h: 270, height: 230, needsData: true },
  { type: "ec_candlestick", labelKey: "bi.w.ecCandlestick", fallback: "波动区间K线", w: 460, h: 270, height: 230, needsData: true },
  { type: "ec_pictorial", labelKey: "bi.w.ecPictorial", fallback: "象形电池柱", w: 440, h: 260, height: 220, needsData: true },
  { type: "ec_parallel", labelKey: "bi.w.ecParallel", fallback: "平行多维图", w: 500, h: 270, height: 230, needsData: true },
  { type: "ec_themeriver", labelKey: "bi.w.ecThemeRiver", fallback: "主题河流图", w: 500, h: 270, height: 230, needsData: true },
  { type: "ec_effect_scatter", labelKey: "bi.w.ecEffectScatter", fallback: "涟漪气泡图", w: 460, h: 280, height: 240, needsData: true },
];

const WIDGET_META_MAP = new Map(UNIVERSAL_WIDGET_LIBRARY.map((m) => [m.type, m]));

/** 按组件类型获取元数据 */
export function getUniversalWidgetMeta(type) {
  return WIDGET_META_MAP.get(type) || UNIVERSAL_WIDGET_LIBRARY[0];
}

/** 获取各组件类型的默认 style 预设（确保插入后立即可见、可用） */
export function getDefaultWidgetStyle(type) {
  if (type === "title") return { text: "数据监控标题栏", subtitle: "实时运行指标总览", align: "center" };
  if (type === "kpi") return { agg: "sum", unit: "" };
  if (type === "gauge" || type === "liquid") return { agg: "avg", max: 100, unit: "%" };
  if (type === "marquee") return { text: "实时数据运行正常 · Report 通用可视化组件" };
  if (type === "filter") return { label: "区域筛选", field: "region", options: ["华东", "华北", "华南", "西南"] };
  if (type === "image") return { url: "", fit: "contain" };
  if (type === "iframe") return { url: "" };
  return {};
}

/** 根据组件类型从可用数据集列表中自动挑选最匹配的默认数据集 */
export function pickDefaultDatasetForWidget(datasets, widgetType) {
  const list = Array.isArray(datasets) ? datasets : [];
  const firstDs = list[0] || null;
  let ds = list.find((d) => d.code === "kpi_monthly") || list.find((d) => d.code === "region_summary") || firstDs;
  if (widgetType === "map") ds = list.find((d) => d.code === "region_geo") || ds;
  else if (widgetType === "funnel") ds = list.find((d) => d.code === "funnel_stage") || ds;
  else if (widgetType === "status") ds = list.find((d) => d.code === "device_telemetry") || ds;
  else if (["bar", "pie", "progress", "wordcloud", "filter"].includes(widgetType)) {
    ds = list.find((d) => d.code === "region_summary") || ds;
  }
  return ds;
}

/** 34 种全平台组件专属矢量 SVG 图标与分类色系（用于纯图标矩阵 + 悬浮 Tips） */
const WIDGET_SVG_PATHS = {
  title: '<path d="M4 6h16M12 6v12M8 18h8"/>',
  kpi: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 14l3-4 3 2 4-5"/>',
  line: '<path d="M3 19h18M4 15l5-5 4 3 7-8"/>',
  bar: '<path d="M3 20h18M6 20v-7h3v7M11 20V8h3v12M16 20v-10h3v10"/>',
  pie: '<path d="M12 3a9 9 0 1 0 9 9h-9V3z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15V3.5z"/>',
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.5"/>',
  radar: '<polygon points="12 3 20 9 17 19 7 19 4 9"/><polygon points="12 7 16 10 14.5 15 9.5 15 8 10"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>',
  funnel: '<path d="M3 5h18l-6 7v6l-6 2v-8L3 5z"/>',
  scatter: '<path d="M3 19h18M3 4v15"/><circle cx="8" cy="13" r="1.6"/><circle cx="13" cy="8" r="2.2"/><circle cx="17" cy="14" r="1.4"/><circle cx="18" cy="7" r="1.6"/>',
  liquid: '<circle cx="12" cy="12" r="8"/><path d="M4.5 13c2.5-1.8 5 1.8 7.5 0s5 1.8 7.5 0"/>',
  wordcloud: '<path d="M4 10h8M6 14h12M9 6h10M7 18h7"/>',
  progress: '<path d="M4 7h16M4 12h12M4 17h8"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2V6z"/><path d="M9 4v14M15 6v14"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3.5 2"/>',
  marquee: '<rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7 12h7M12 10l2 2-2 2"/>',
  filter: '<path d="M4 5h16l-6 7v6l-4-2v-4L4 5z"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5-6 6-3-3-4 4"/>',
  iframe: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18M8 14l-2-2 2-2M16 10l2 2-2 2"/>',
  status: '<circle cx="7" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="17" cy="12" r="2.2"/>',
  combo: '<path d="M3 20h18M6 20v-6h3v6M11 20v-9h3v9M16 20v-4h3v4"/><path d="M5 10l6-4 7 3"/>',
  carousel_card: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M2 9v6M22 9v6M8 12h8"/>',
  ec_sankey: '<path d="M4 5h3c4 0 5 14 10 14h3M4 12h3c4 0 5-7 10-7h3M4 19h3c4 0 5-7 10-7h3"/>',
  ec_sunburst: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3.5M20.5 7l-3 1.7M20.5 17l-3-1.7M12 18.5V22M3.5 17l3-1.7M3.5 7l3 1.7"/>',
  ec_treemap: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M12 4v16M12 12h9M3 14h9"/>',
  ec_heatmap: '<rect x="3" y="4" width="5" height="4.5" rx="0.8"/><rect x="9.5" y="4" width="5" height="4.5" rx="0.8"/><rect x="16" y="4" width="5" height="4.5" rx="0.8"/><rect x="3" y="10" width="5" height="4.5" rx="0.8"/><rect x="9.5" y="10" width="5" height="4.5" rx="0.8"/><rect x="16" y="10" width="5" height="4.5" rx="0.8"/><rect x="3" y="16" width="5" height="4" rx="0.8"/><rect x="9.5" y="16" width="5" height="4" rx="0.8"/>',
  ec_graph: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="12" cy="18" r="2"/><path d="M7.8 6.8l8.4 0.4M6.8 7.8l4.4 8.4M17 8.8l-4.2 7.4"/>',
  ec_polar: '<circle cx="12" cy="12" r="8"/><path d="M12 12V4a8 8 0 0 1 6.9 4L12 12z"/><path d="M12 12l5 5"/>',
  ec_boxplot: '<path d="M7 4v3M7 17v3M5 7h4v10H5zM5 12h4M17 5v3M17 16v3M15 8h4v8h-4zM15 11h4"/>',
  ec_candlestick: '<path d="M7 4v16M5 8h4v7H5zM13 3v15M11 6h4v6h-4zM19 6v14M17 10h4v6h-4z"/>',
  ec_pictorial: '<path d="M4 7h3M9 7h3M14 7h3M4 12h3M9 12h3M14 12h3M19 12h1M4 17h3M9 17h3"/>',
  ec_parallel: '<path d="M5 4v16M12 4v16M19 4v16M5 7l7 8 7-6M5 15l7-7 7 6"/>',
  ec_themeriver: '<path d="M3 10c4-4 7 4 11 0s4-3 7 0v5c-3 3-6-3-10 1s-5-3-8 0z"/>',
  ec_effect_scatter: '<circle cx="9" cy="13" r="2"/><circle cx="9" cy="13" r="5" opacity="0.5"/><circle cx="16" cy="8" r="1.8"/><circle cx="16" cy="8" r="4" opacity="0.5"/>',
};

const WIDGET_SVG_COLORS = {
  title: "#475569", kpi: "#2563EB", line: "#2563EB", bar: "#0284C7", pie: "#0EA5E9",
  gauge: "#10B981", radar: "#14B8A6", table: "#3B82F6", funnel: "#F59E0B", scatter: "#6366F1",
  liquid: "#06B6D4", wordcloud: "#8B5CF6", progress: "#10B981", map: "#0284C7", clock: "#64748B",
  marquee: "#64748B", filter: "#4F46E5", image: "#0D9488", iframe: "#475569", status: "#22C55E",
  combo: "#2563EB", carousel_card: "#7C3AED",
  ec_sankey: "#8B5CF6", ec_sunburst: "#EC4899", ec_treemap: "#F97316", ec_heatmap: "#EF4444",
  ec_graph: "#6366F1", ec_polar: "#DB2777", ec_boxplot: "#D97706", ec_candlestick: "#DC2626",
  ec_pictorial: "#059669", ec_parallel: "#7C3AED", ec_themeriver: "#0891B2", ec_effect_scatter: "#4F46E5",
};

/** 轻量级零延迟全局悬浮 Tips（避免原生 title 延迟与侧栏 overflow 裁剪） */
let _wlibTipEl = null;
let _wlibTipBound = false;
function _ensureWlibTooltip() {
  if (typeof document === "undefined") return;
  if (!_wlibTipEl) {
    _wlibTipEl = document.createElement("div");
    _wlibTipEl.id = "wlibFloatTip";
    _wlibTipEl.className = "wlib-float-tip";
    _wlibTipEl.setAttribute("role", "tooltip");
    document.body.appendChild(_wlibTipEl);
  }
  if (_wlibTipBound) return;
  _wlibTipBound = true;
  const hide = () => {
    if (_wlibTipEl) _wlibTipEl.classList.remove("show");
  };
  const showFor = (el) => {
    if (!el || !_wlibTipEl) return;
    const text = el.getAttribute("data-wlib-tip");
    if (!text) return hide();
    _wlibTipEl.textContent = text;
    _wlibTipEl.classList.add("show");
    const rect = el.getBoundingClientRect();
    const tw = _wlibTipEl.offsetWidth || 72;
    const th = _wlibTipEl.offsetHeight || 26;
    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
    let top = rect.top - th - 8;
    let below = false;
    if (top < 8) {
      top = rect.bottom + 8;
      below = true;
    }
    _wlibTipEl.style.left = `${Math.round(left)}px`;
    _wlibTipEl.style.top = `${Math.round(top)}px`;
    _wlibTipEl.classList.toggle("is-below", below);
  };
  document.addEventListener("pointerover", (e) => {
    const el = e.target?.closest?.("[data-wlib-tip]");
    if (el) showFor(el);
  }, true);
  document.addEventListener("pointerout", (e) => {
    const from = e.target?.closest?.("[data-wlib-tip]");
    if (!from) return;
    const to = e.relatedTarget?.closest?.("[data-wlib-tip]");
    if (to !== from) hide();
  }, true);
  document.addEventListener("focusin", (e) => {
    const el = e.target?.closest?.("[data-wlib-tip]");
    if (el) showFor(el);
  }, true);
  document.addEventListener("focusout", (e) => {
    if (e.target?.closest?.("[data-wlib-tip]")) hide();
  }, true);
  document.addEventListener("dragstart", hide, true);
  window.addEventListener("scroll", hide, true);
}

/** 统一渲染 34 种公用组件库纯图标网格（大屏 / 表单 / 文档三大设计器共用，分组 + 极速检索 + 即时悬浮 Tips） */
export function renderUniversalWidgetPalette(container, onPick, opts = {}) {
  if (!container) return;
  _ensureWlibTooltip();
  container.classList.remove("wlib-icon-grid");
  container.classList.add("wlib-palette-wrap");

  const renderBtn = (item) => {
    const label = t(item.labelKey) || item.fallback;
    const svgInner = WIDGET_SVG_PATHS[item.type] || WIDGET_SVG_PATHS.bar;
    const color = WIDGET_SVG_COLORS[item.type] || "#3B82F6";
    return `<button type="button" class="wlib-icon-btn" data-uwidget="${item.type}" data-wlib-kw="${(label + " " + item.type).toLowerCase()}" data-wlib-tip="${label}" aria-label="${label}" draggable="true" style="--wlib-c:${color};">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgInner}</svg>
    </button>`;
  };

  const basicItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => !it.type.startsWith("ec_"));
  const ecItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.type.startsWith("ec_"));

  container.innerHTML = `
    <input type="search" class="ctrl-input wlib-search" placeholder="筛选组件..." aria-label="筛选组件" />
    <div class="wlib-group" data-wlib-group="basic">
      <div class="wlib-group-hd">基础组件 (${basicItems.length})</div>
      <div class="wlib-icon-grid">${basicItems.map(renderBtn).join("")}</div>
    </div>
    <div class="wlib-group" data-wlib-group="echarts">
      <div class="wlib-group-hd">ECharts 高阶 (${ecItems.length})</div>
      <div class="wlib-icon-grid">${ecItems.map(renderBtn).join("")}</div>
    </div>
  `;

  const searchInp = container.querySelector(".wlib-search");
  if (searchInp) {
    searchInp.oninput = () => {
      const q = searchInp.value.trim().toLowerCase();
      container.querySelectorAll(".wlib-group").forEach((grp) => {
        let vis = 0;
        grp.querySelectorAll(".wlib-icon-btn").forEach((btn) => {
          const hit = !q || (btn.dataset.wlibKw || "").includes(q);
          btn.style.display = hit ? "" : "none";
          if (hit) vis += 1;
        });
        grp.style.display = vis > 0 ? "" : "none";
      });
    };
  }

  container.onclick = (e) => {
    const btn = e.target.closest("[data-uwidget]");
    if (btn && onPick) onPick(btn.dataset.uwidget);
  };
  container.ondragstart = (e) => {
    const btn = e.target.closest("[data-uwidget]");
    if (!btn || !e.dataTransfer) return;
    const wtype = btn.dataset.uwidget;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("application/x-report-uwidget", wtype);
    e.dataTransfer.setData("text/plain", wtype);
  };
}

function _cloneDataConfig(src) {
  const dc = src?.dataConfig && typeof src.dataConfig === "object" ? JSON.parse(JSON.stringify(src.dataConfig)) : {};
  if (src?.datasetCode !== undefined && !dc.datasetCode) dc.datasetCode = src.datasetCode;
  if (src?.xField !== undefined && !dc.xField) dc.xField = src.xField;
  if (src?.yField !== undefined && !dc.yField) dc.yField = src.yField;
  if (src?.yField2 !== undefined && !dc.yField2) dc.yField2 = src.yField2;
  if (src?.valueField !== undefined && !dc.valueField) dc.valueField = src.valueField;
  if (Array.isArray(src?.columns) && !Array.isArray(dc.columns)) dc.columns = [...src.columns];
  if (src?.geoMapCode && !dc.geoMapCode) dc.geoMapCode = src.geoMapCode;
  if (src?.linkParam && !dc.linkParam) dc.linkParam = src.linkParam;
  if (Array.isArray(src?.linkTargets) && !Array.isArray(dc.linkTargets)) dc.linkTargets = [...src.linkTargets];
  if (src?.drillReportCode && !dc.drillReportCode) dc.drillReportCode = src.drillReportCode;
  if (src?.drillParamName && !dc.drillParamName) dc.drillParamName = src.drillParamName;
  if (src?.url && !dc.url) dc.url = src.url;
  if (dc.valueField === undefined) dc.valueField = dc.yField || "";
  if (!Array.isArray(dc.columns)) dc.columns = [];
  return dc;
}

/** 将任意来源组件（大屏组件 / 表单对象 / 文档块）无损转换为标准大屏组件结构 */
export function toBiWidget(src, opts = {}) {
  if (!src) return null;
  const uid = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const zIndex = Number(opts.zIndex || 2);

  // 1. 已是大屏组件格式（含 dataConfig 与 w/h）
  if (src.dataConfig && typeof src.w === "number" && typeof src.h === "number" && src.type !== "chart") {
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = uid;
    copy.zIndex = zIndex;
    copy.locked = false;
    copy.hidden = false;
    copy.visible = true;
    return copy;
  }

  // 2. 文档动态表格块（带 datasetCode -> 大屏数据表格组件）
  if (src.type === "table" && src.datasetCode) {
    const meta = getUniversalWidgetMeta("table");
    return {
      id: uid,
      type: "table",
      title: src.title || "数据表格",
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(240, Math.round(Number(src.w || meta.w || 480))),
      h: Math.max(120, Math.round(Number(src.height || meta.h || 260))),
      zIndex,
      dataConfig: {
        datasetCode: src.datasetCode || "",
        columns: Array.isArray(src.columns) ? [...src.columns] : [],
      },
      style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle("table"))),
    };
  }

  // 2.1 文档 KPI 指标条块 -> 大屏 KPI 翻牌器组件（自动解析首项 #{ds.agg(field)}）
  if (src.type === "kpi" && Array.isArray(src.items) && src.items.length) {
    const first = src.items[0] || {};
    const m = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(sum|avg|max|min|count|first)\(\s*([a-zA-Z0-9_]*)\s*\)\s*\}/.exec(String(first.expr || ""));
    const meta = getUniversalWidgetMeta("kpi");
    return {
      id: uid,
      type: "kpi",
      title: first.label || src.title || "核心指标",
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(160, Math.round(Number(src.w || meta.w || 240))),
      h: Math.max(80, Math.round(Number(src.height || meta.h || 120))),
      zIndex,
      dataConfig: {
        datasetCode: m ? m[1] : "",
        valueField: m ? (m[3] || "") : "",
        agg: m ? m[2] : "sum",
      },
      style: { ...getDefaultWidgetStyle("kpi"), agg: m ? m[2] : "sum" },
    };
  }

  // 2.2 文档可视化组件块（chart）
  if (src.type === "chart" && src.chartType) {
    const wType = src.chartType === "donut" ? "pie" : src.chartType;
    const meta = getUniversalWidgetMeta(wType);
    const dc = _cloneDataConfig(src);
    return {
      id: uid,
      type: wType,
      title: src.title || t(meta.labelKey) || meta.fallback,
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(120, Math.round(Number(src.w || meta.w || 380))),
      h: Math.max(40, Math.round(Number(src.height || meta.h || 240))),
      zIndex,
      ...(Array.isArray(src.alertRules) ? { alertRules: JSON.parse(JSON.stringify(src.alertRules)) } : {}),
      ...(src.refreshSec ? { refreshSec: Number(src.refreshSec) } : {}),
      ...(src.colSpan ? { colSpan: Number(src.colSpan) } : {}),
      dataConfig: dc,
      style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle(wType))),
    };
  }
  if (src.type === "textbox" || src.type === "shape") {
    const st = src.style && typeof src.style === "object" ? src.style : {};
    return {
      id: uid,
      type: src.type,
      title: src.title || (src.type === "textbox" ? "文本框" : "形状"),
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(100, Math.round(Number(src.w || 280))),
      h: Math.max(42, Math.round(Number(src.height || src.h || 90))),
      zIndex,
      dataConfig: { datasetCode: "" },
      style: {
        text: st.text ?? src.text ?? "",
        shapeType: st.shapeType || src.shapeType || "rect",
        bg: st.bg || src.bg || (src.type === "textbox" ? "#F8FAFC" : "#EFF6FF"),
        color: st.color || src.color || "#0F172A",
        borderColor: st.borderColor || src.borderColor || "#2563EB",
        borderWidth: st.borderWidth ?? src.borderWidth ?? 1.5,
        borderStyle: st.borderStyle || src.borderStyle || "solid",
        fontSize: st.fontSize || src.fontSize || 13,
      },
    };
  }

  // 3. 表单对象（this.sheet.charts 元素）
  const rType = src.type || "bar";
  const meta = getUniversalWidgetMeta(rType);
  const dc = _cloneDataConfig(src);
  return {
    id: uid,
    type: rType,
    title: src.title || t(meta.labelKey) || meta.fallback,
    x: Math.max(0, Math.round(Number(src.x ?? 80))),
    y: Math.max(0, Math.round(Number(src.y ?? 80))),
    w: Math.max(100, Math.round(Number(src.w || meta.w || 380))),
    h: Math.max(40, Math.round(Number(src.height || src.h || meta.h || 240))),
    zIndex,
    ...(Array.isArray(src.alertRules) ? { alertRules: JSON.parse(JSON.stringify(src.alertRules)) } : {}),
    ...(src.refreshSec ? { refreshSec: Number(src.refreshSec) } : {}),
    ...(src.colSpan ? { colSpan: Number(src.colSpan) } : {}),
    dataConfig: dc,
    style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle(rType))),
  };
}

/** 将大屏组件无损转换为标准表单悬浮/内嵌对象（this.sheet.charts 元素） */
export function toReportWidgetFromBi(biWidget, opts = {}) {
  if (!biWidget) return null;
  const dc = _cloneDataConfig(biWidget);
  const meta = getUniversalWidgetMeta(biWidget.type || "bar");
  const w = Math.max(120, Math.min(720, Math.round(Number(biWidget.w || meta.w || 360))));
  const h = Math.max(42, Math.min(460, Math.round(Number(biWidget.h || meta.h || 220))));
  return {
    id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    type: biWidget.type || "bar",
    title: biWidget.title || t(meta.labelKey) || meta.fallback,
    layoutMode: opts.layoutMode || "float_front",
    x: Number(opts.x ?? Math.max(40, Math.min(420, Math.round(Number(biWidget.x ?? 60))))),
    y: Number(opts.y ?? Math.max(32, Math.min(360, Math.round(Number(biWidget.y ?? 48))))),
    w,
    height: h,
    datasetCode: dc.datasetCode || "",
    xField: dc.xField || "",
    yField: dc.yField || "",
    yField2: dc.yField2 || "",
    valueField: dc.valueField || dc.yField || "",
    columns: Array.isArray(dc.columns) ? [...dc.columns] : [],
    dataConfig: dc,
    ...(Array.isArray(biWidget.alertRules) ? { alertRules: JSON.parse(JSON.stringify(biWidget.alertRules)) } : {}),
    ...(biWidget.refreshSec ? { refreshSec: Number(biWidget.refreshSec) } : {}),
    ...(biWidget.colSpan ? { colSpan: Number(biWidget.colSpan) } : {}),
    style: JSON.parse(JSON.stringify(biWidget.style || getDefaultWidgetStyle(biWidget.type))),
  };
}

/** 将大屏组件无损转换为标准文档可视化控件/文本框/形状块 */
export function toDocBlockFromBi(biWidget) {
  if (!biWidget) return null;
  const uid = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  if (biWidget.type === "textbox") {
    const st = biWidget.style || {};
    return {
      id: uid,
      type: "textbox",
      text: st.text ?? biWidget.title ?? "在此输入文本框内容...",
      bg: st.bg || "#F8FAFC",
      color: st.color || "#0F172A",
      borderColor: st.borderColor || "#2563EB",
      borderWidth: st.borderWidth ?? 1.5,
      borderStyle: st.borderStyle || "solid",
      layoutMode: "float_front",
      x: 48,
      y: 80,
      w: Math.max(120, Math.min(620, Math.round(Number(biWidget.w || 300)))),
      height: Math.max(48, Math.min(360, Math.round(Number(biWidget.h || 90)))),
    };
  }
  if (biWidget.type === "shape") {
    const st = biWidget.style || {};
    return {
      id: uid,
      type: "shape",
      shapeType: st.shapeType || "rect",
      text: st.text ?? "",
      bg: st.bg || "#EFF6FF",
      color: st.color || "#1E3A8A",
      borderColor: st.borderColor || "#2563EB",
      borderWidth: st.borderWidth ?? 2,
      borderStyle: st.borderStyle || "solid",
      layoutMode: "float_front",
      x: 48,
      y: 80,
      w: Math.max(80, Math.min(540, Math.round(Number(biWidget.w || 180)))),
      height: Math.max(40, Math.min(360, Math.round(Number(biWidget.h || 80)))),
    };
  }
  const dc = _cloneDataConfig(biWidget);
  const meta = getUniversalWidgetMeta(biWidget.type || "bar");
  return {
    id: uid,
    type: "chart",
    chartType: biWidget.type || "bar",
    title: biWidget.title || t(meta.labelKey) || meta.fallback,
    datasetCode: dc.datasetCode || "",
    xField: dc.xField || "",
    yField: dc.yField || "",
    yField2: dc.yField2 || "",
    valueField: dc.valueField || dc.yField || "",
    columns: Array.isArray(dc.columns) ? [...dc.columns] : [],
    dataConfig: dc,
    ...(Array.isArray(biWidget.alertRules) ? { alertRules: JSON.parse(JSON.stringify(biWidget.alertRules)) } : {}),
    ...(biWidget.refreshSec ? { refreshSec: Number(biWidget.refreshSec) } : {}),
    ...(biWidget.colSpan ? { colSpan: Number(biWidget.colSpan) } : {}),
    style: JSON.parse(JSON.stringify(biWidget.style || getDefaultWidgetStyle(biWidget.type))),
    layoutMode: "inline",
    align: "center",
    x: 36,
    y: 80,
    w: Math.max(0, Math.min(680, Math.round(Number(biWidget.w || 0)))),
    height: Math.max(48, Math.min(420, Math.round(Number(biWidget.h || meta.height || 220)))),
  };
}

/** 将文档可视化块无损转换为标准表单对象 */
export function toReportWidgetFromDoc(docBlk, opts = {}) {
  const bi = toBiWidget(docBlk);
  if (!bi) return null;
  const rpt = toReportWidgetFromBi(bi, opts);
  if (docBlk?.layoutMode && docBlk.layoutMode !== "inline") {
    rpt.layoutMode = docBlk.layoutMode;
  } else if (opts.cellRow != null && opts.cellCol != null) {
    rpt.layoutMode = "inline";
    rpt.cellRow = opts.cellRow;
    rpt.cellCol = opts.cellCol;
  }
  return rpt;
}

/** 将表单对象无损转换为标准文档可视化块 */
export function toDocBlockFromReport(rptChart) {
  const bi = toBiWidget(rptChart);
  if (!bi) return null;
  const docBlk = toDocBlockFromBi(bi);
  if (rptChart?.layoutMode && rptChart.layoutMode !== "inline") {
    docBlk.layoutMode = rptChart.layoutMode;
    docBlk.x = Number(rptChart.x ?? docBlk.x);
    docBlk.y = Number(rptChart.y ?? docBlk.y);
  }
  return docBlk;
}
