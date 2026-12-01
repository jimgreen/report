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

/** 统一渲染 20 种公用组件库网格（大屏 / 表单 / 文档三大设计器共用，支持点击插入与拖拽落位） */
export function renderUniversalWidgetPalette(container, onPick, opts = {}) {
  if (!container) return;
  const itemClass = opts.itemClass || "palette-item";
  const withIcon = Boolean(opts.withIcon);
  container.innerHTML = UNIVERSAL_WIDGET_LIBRARY.map((item) => {
    const label = t(item.labelKey) || item.fallback;
    if (withIcon) {
      return `<button type="button" class="${itemClass}" data-uwidget="${item.type}" draggable="true" title="${label}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M6 16v-5M11 16V8M16 16v-3M20 16V5"/></svg>
        <span>${label}</span>
      </button>`;
    }
    return `<button type="button" class="${itemClass}" data-uwidget="${item.type}" draggable="true" title="${label}">${label}</button>`;
  }).join("");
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
