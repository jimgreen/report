/**
 * Report V2.0 全离线 16 种 BI 可视化控件引擎
 * 零 CDN 依赖，全量响应深浅主题变量，内置动态 Crosshair/Tooltip、点击联动回调、数字翻牌动效与滚屏表格。
 */

import { buildAuthHeaders } from "./api.js";
import { UNIVERSAL_WIDGET_LIBRARY } from "./widget_library.js";
import { renderDocShapeSvg } from "./doc_shapes.js";
import { isGeoEngineWidget, renderGeoEngineWidget } from "./geo_engines.js";
import { isVizEngineWidget, renderVizEngineWidget } from "./viz_engines.js";
import { renderTimeSeriesCurve } from "./ts_curve.js";
import { renderScreenDecoration } from "./screen_skins.js";
import { isScreenProWidget, renderScreenProWidget } from "./screen_pro_widgets.js";

const SCIFI_PALETTES = {
  power: {
    accent: "#38BDF8",
    accent2: "#F59E0B",
    series: ["#38BDF8", "#F59E0B", "#60A5FA", "#34D399", "#94A3B8", "#818CF8"],
  },
  microgrid: {
    accent: "#10B981",
    accent2: "#38BDF8",
    series: ["#10B981", "#38BDF8", "#34D399", "#F59E0B", "#60A5FA", "#2DD4BF"],
  },
  city: {
    accent: "#60A5FA",
    accent2: "#A78BFA",
    series: ["#60A5FA", "#A78BFA", "#38BDF8", "#34D399", "#F59E0B", "#818CF8"],
  },
  carbon: {
    accent: "#34D399",
    accent2: "#2DD4BF",
    series: ["#34D399", "#2DD4BF", "#10B981", "#38BDF8", "#F59E0B", "#60A5FA"],
  },
  polar: {
    accent: "#22D3EE",
    accent2: "#34D399",
    series: ["#22D3EE", "#34D399", "#38BDF8", "#60A5FA", "#F59E0B", "#A78BFA"],
  },
  qinling: {
    accent: "#38BDF8",
    accent2: "#818CF8",
    series: ["#38BDF8", "#818CF8", "#22D3EE", "#34D399", "#F59E0B", "#60A5FA"],
  },
  // 7 大全新行业差异化视觉配色板
  traffic: {
    accent: "#00E5FF",
    accent2: "#FF9F1C",
    series: ["#00E5FF", "#FF9F1C", "#3B82F6", "#10B981", "#F43F5E", "#A855F7"],
  },
  telecom: {
    accent: "#7C3AED",
    accent2: "#06B6D4",
    series: ["#06B6D4", "#A855F7", "#38BDF8", "#EC4899", "#22C55E", "#F59E0B"],
  },
  sports: {
    accent: "#F43F5E",
    accent2: "#FACC15",
    series: ["#F43F5E", "#FACC15", "#38BDF8", "#FB923C", "#22C55E", "#A78BFA"],
  },
  entertainment: {
    accent: "#EC4899",
    accent2: "#8B5CF6",
    series: ["#EC4899", "#8B5CF6", "#F472B6", "#06B6D4", "#FBBF24", "#34D399"],
  },
  hospital: {
    accent: "#14B8A6",
    accent2: "#38BDF8",
    series: ["#14B8A6", "#38BDF8", "#2DD4BF", "#60A5FA", "#F59E0B", "#FB7185"],
  },
  construction: {
    accent: "#F59E0B",
    accent2: "#38BDF8",
    series: ["#F59E0B", "#38BDF8", "#FBBF24", "#10B981", "#60A5FA", "#EF4444"],
  },
  education: {
    accent: "#6366F1",
    accent2: "#10B981",
    series: ["#6366F1", "#10B981", "#38BDF8", "#F59E0B", "#EC4899", "#2DD4BF"],
  },
};

const FIELD_ZH_MAP = {
  station_name: "站点名称",
  region: "供电片区",
  voltage_kv: "电压(kV)",
  bus_voltage_kv: "母线(kV)",
  active_mw: "有功(MW)",
  reactive_mvar: "无功(MVar)",
  load_rate_pct: "负载率(%)",
  power_factor: "功率因数",
  line_loss_pct: "线损率(%)",
  supply_mwh: "供电量(MWh)",
  peak_load_mw: "最大负荷(MW)",
  voltage_qual_pct: "电压合格(%)",
  reliability_pct: "可靠率(%)",
  zone_name: "微网片区",
  run_mode: "运行模式",
  pv_kw: "光伏(kW)",
  wind_kw: "风电(kW)",
  storage_kw: "储能(kW)",
  soc_pct: "SOC(%)",
  load_kw: "负荷(kW)",
  self_use_pct: "自用率(%)",
  grid_kw: "并网(kW)",
  hour_label: "时段",
  district: "城市片区",
  city_zone: "功能区",
  elec_mwh: "用电(MWh)",
  vpp_cap_mw: "VPP(MW)",
  ev_load_mw: "EV负荷(MW)",
  eff_score: "能效分",
  carbon_t: "碳排(t)",
  elec_mw: "电力(MW)",
  heat_mw: "热力(MW)",
  gas_mw: "燃气(MW)",
  cooling_mw: "冷能(MW)",
  clean_share_pct: "绿能(%)",
  carbon_intensity: "碳强度",
  energy_type: "能源类型",
  supply_gwh: "供能(GWh)",
  share_pct: "占比(%)",
  yoy_pct: "同比(%)",
  building_name: "楼宇单元",
  park_zone: "功能区",
  pv_gen_mwh: "光伏(MWh)",
  total_use_mwh: "总耗(MWh)",
  green_ratio_pct: "绿电(%)",
  net_carbon_t: "净碳(t)",
  gross_carbon_t: "总碳(t)",
  offset_carbon_t: "碳抵消(t)",
  green_mwh: "绿电(MWh)",
  total_mwh: "总耗(MWh)",
  achieve_pct: "达成率(%)",
  season_mode: "季节",
  ambient_temp_c: "气温(℃)",
  wind_speed_ms: "风速(m/s)",
  hydrogen_kw: "氢储(kW)",
  diesel_kw: "柴发(kW)",
  battery_soc_pct: "SOC(%)",
  clean_ratio_pct: "清洁(%)",
  wind_mwh: "风电(MWh)",
  pv_mwh: "光伏(MWh)",
  diesel_mwh: "柴发(MWh)",
  fuel_saved_t: "节油(t)",
  temp_avg_c: "均温(℃)",
  unit_name: "设备单元",
  subsystem: "子系统",
  rated_kw: "额定(kW)",
  active_kw: "有功(kW)",
  reactive_kvar: "无功(kVar)",
  voltage_v: "电压(V)",
  temp_c: "温度(℃)",
  soc_or_eff_pct: "SOC/效(%)",
  run_hours: "运行(h)",
  alarm_level: "告警",
  rec_date: "日期",
  wind_kwh: "风电(kWh)",
  pv_kwh: "光伏(kWh)",
  hydrogen_kwh: "氢储(kWh)",
  diesel_kwh: "柴发(kWh)",
  load_kwh: "负荷(kWh)",
  waste_heat_kwh: "余热(kWh)",
  min_soc_pct: "最低SOC(%)",
  min_temp_c: "最低温(℃)",
  clean_pct: "清洁(%)",
  month: "月份",
  status: "状态",
};

// 运行时动态字段标签词典（供业务场景或数据集元数据按需注册，解耦通用图表引擎与硬编码词典）
const RUNTIME_FIELD_LABELS = Object.create(null);

export function registerFieldLabels(labelMap = {}) {
  if (!labelMap || typeof labelMap !== "object") return;
  Object.entries(labelMap).forEach(([k, v]) => {
    if (k && v) RUNTIME_FIELD_LABELS[String(k)] = String(v);
  });
}

function resolveFieldLabel(field, dc = {}, opts = {}) {
  const f = String(field || "");
  if (dc.columnLabels && dc.columnLabels[f]) return dc.columnLabels[f];
  if (opts && opts.fieldMeta && opts.fieldMeta[f]?.label) return opts.fieldMeta[f].label;
  if (RUNTIME_FIELD_LABELS[f]) return RUNTIME_FIELD_LABELS[f];
  return FIELD_ZH_MAP[f] || f;
}

function shortenAxisLabel(raw, maxChars = 6) {
  let s = String(raw ?? "").trim();
  // YYYY-MM 自动转为 MM月，MM-DD 自动保留短格式
  if (/^\d{4}-\d{2}$/.test(s)) return `${s.slice(5)}月`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(5);
  s = s.replace(/220kV变|110kV变|变电站|微电网|考察站/g, "");
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(2, maxChars - 1))}…`;
}

function readThemePalette(container = null) {
  const scifiRoot = container && container.closest ? container.closest(".bi-scifi") : null;
  if (scifiRoot) {
    const palKey = (scifiRoot.dataset && scifiRoot.dataset.palette) || "power";
    const sp = SCIFI_PALETTES[palKey] || SCIFI_PALETTES.power;
    return {
      isScifi: true,
      text: "#F1F5F9",
      secondary: "#CBD5E1",
      muted: "#94A3B8",
      grid: "rgba(148, 163, 184, 0.14)",
      axis: "#94A3B8",
      surface: "rgba(13, 25, 48, 0.86)",
      subtle: "rgba(148, 163, 184, 0.16)",
      accent: sp.accent,
      accent2: sp.accent2,
      ok: "#34D399",
      warn: "#FBBF24",
      danger: "#FB7185",
      labelBg: "rgba(15, 23, 42, 0.88)",
      labelBorder: "rgba(148, 163, 184, 0.28)",
      series: sp.series,
    };
  }
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
  const axisCol = v("--chart-axis", "#64748B");
  return {
    isScifi: false,
    text: v("--text-primary", "#111827"),
    secondary: v("--text-secondary", "#475569"),
    muted: axisCol,
    grid: v("--chart-grid", "#E2E8F0"),
    axis: axisCol,
    surface: v("--bg-surface", "#FAFBFD"),
    subtle: v("--bg-subtle", "#E2E8F0"),
    accent: v("--accent", "#1D4ED8"),
    accent2: v("--chart-2", "#D97706"),
    ok: v("--ok", "#047857"),
    warn: v("--warn", "#B45309"),
    danger: v("--danger", "#DC2626"),
    labelBg: v("--chart-label-bg", "rgba(255,255,255,0.92)"),
    labelBorder: v("--chart-label-border", "#CBD5E1"),
    series: [
      v("--chart-1", "#2563EB"),
      v("--chart-2", "#D97706"),
      v("--chart-3", "#0D9488"),
      v("--chart-4", "#DC2626"),
      v("--chart-5", "#7C3AED"),
      v("--chart-6", "#64748B"),
    ],
  };
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function fmtCompact(n) {
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1)}W`;
  if (Number.isInteger(n)) return n.toLocaleString();
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function aggregate(rows, field, agg = "sum") {
  const nums = rows.map((r) => toNum(r[field])).filter((n) => Number.isFinite(n));
  if (!nums.length) return 0;
  if (agg === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (agg === "max") return Math.max(...nums);
  if (agg === "min") return Math.min(...nums);
  if (agg === "count") return nums.length;
  return nums.reduce((a, b) => a + b, 0);
}

function setupCanvas(container) {
  // 清理旧定时器
  if (container._timerId) {
    clearInterval(container._timerId);
    container._timerId = null;
  }
  container.innerHTML = "";
  const canvas = document.createElement("canvas");
  const tip = document.createElement("div");
  tip.className = "chart-tooltip";
  const w = Math.max(120, Math.floor(container.clientWidth || container.getBoundingClientRect().width || 300));
  const h = Math.max(70, Math.floor(container.clientHeight || container.getBoundingClientRect().height || 180));
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  container.appendChild(canvas);
  container.appendChild(tip);
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  return { canvas, ctx, tip, w, h };
}

function positionTooltip(tip, x, y, w, h, htmlText) {
  tip.innerHTML = htmlText;
  tip.style.display = "block";
  // 测量前先复位坐标并按容器宽约束最大宽度，避免被上次定位挤压变形
  tip.style.left = "0px";
  tip.style.top = "0px";
  tip.style.maxWidth = `${Math.max(120, Math.floor(w - 16))}px`;
  const tw = tip.offsetWidth || 100;
  const th = tip.offsetHeight || 28;
  let left = x + 12;
  if (left + tw > w - 4) left = x - tw - 10;
  left = Math.max(4, Math.min(Math.max(4, w - tw - 4), left));
  const top = Math.max(4, Math.min(Math.max(4, h - th - 4), y - th / 2));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function drawCapsuleLabel(ctx, text, x, y, pal) {
  ctx.save();
  ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
  const tw = ctx.measureText(text).width;
  const pw = tw + 8;
  const ph = 16;
  const rx = x - pw / 2;
  const ry = y - ph - 4;
  ctx.fillStyle = pal.labelBg;
  ctx.strokeStyle = pal.labelBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(rx, ry, pw, ph, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = pal.text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, ry + ph / 2);
  ctx.restore();
}

/* ==================== 1. 折线图（带动态 Crosshair 与 Tooltip） ==================== */
function renderLineChart(container, widget, rows, pal, opts = {}) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const ec = widget.editConfig || {};
  const xField = dc.xField || "month";
  const y1Field = dc.yField || "revenue";
  const y2Field = dc.yField2 || "";
  const canDragCurve = Boolean(ec.enabled && ec.dragCurve && opts?.interactive !== false && typeof opts?.onRequestBatchWriteback === "function");
  const canDblWrite = Boolean(ec.enabled && opts?.interactive !== false && typeof opts?.onRequestWriteback === "function");

  if (!rows.length) {
    ctx.fillStyle = pal.secondary;
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("—", w / 2, h / 2);
    return;
  }

  const labels = rows.map((r) => String(r[xField] ?? ""));
  const origVals1 = rows.map((r) => toNum(r[y1Field]));
  const vals1 = [...origVals1];
  const origVals2 = y2Field ? rows.map((r) => toNum(r[y2Field])) : [];
  const vals2 = [...origVals2];
  let activeSeries = 1; // 1 = y1Field, 2 = y2Field
  let lockTotalMode = false;
  const undoStack = [];
  const getCurVals = () => (activeSeries === 2 && y2Field ? vals2 : vals1);
  const getOrigVals = () => (activeSeries === 2 && y2Field ? origVals2 : origVals1);
  const getActiveField = () => (activeSeries === 2 && y2Field ? y2Field : y1Field);
  const allVals = [...origVals1, ...origVals2];
  const baseMax = Math.max(...allVals, 1) * 1.15;
  const baseMin = Math.min(0, ...allVals);
  const maxVal = ec.maxVal !== undefined && ec.maxVal !== null && ec.maxVal !== "" ? Math.max(Number(ec.maxVal), baseMax * 0.5) : baseMax;
  const minVal = ec.minVal !== undefined && ec.minVal !== null && ec.minVal !== "" ? Math.min(Number(ec.minVal), baseMin) : baseMin;
  const stepVal = Number(ec.step || 0);
  const allowKeys = Array.isArray(ec.editableKeys) ? new Set(ec.editableKeys.map(String)) : null;
  const isPointEditable = (idx) => {
    if (!ec.enabled) return false;
    if (ec.scope === "elements" && allowKeys && allowKeys.size) {
      return allowKeys.has(labels[idx]);
    }
    return true;
  };
  const dirtyIdxSet = new Set();
  const recomputeDirty = () => {
    dirtyIdxSet.clear();
    const cur = getCurVals();
    const org = getOrigVals();
    cur.forEach((v, i) => {
      if (Math.abs(v - org[i]) > 1e-6) dirtyIdxSet.add(i);
    });
  };
  const pushUndo = () => {
    undoStack.push([...getCurVals()]);
    if (undoStack.length > 30) undoStack.shift();
  };
  const clampVal = (v) => {
    let nv = stepVal > 0 ? Math.round(v / stepVal) * stepVal : Math.round(v * 100) / 100;
    if (ec.minVal !== undefined && ec.minVal !== null && ec.minVal !== "") nv = Math.max(Number(ec.minVal), nv);
    if (ec.maxVal !== undefined && ec.maxVal !== null && ec.maxVal !== "") nv = Math.min(Number(ec.maxVal), nv);
    return Number(nv.toFixed(2));
  };

  const pad = { top: canDragCurve ? 32 : 20, right: 24, bottom: 26, left: 52 };
  const plotW = Math.max(40, w - pad.left - pad.right);
  const plotH = Math.max(30, h - pad.top - pad.bottom);
  const xAt = (i) => pad.left + (labels.length === 1 ? plotW / 2 : (plotW * i) / (labels.length - 1));
  const yAt = (v) => pad.top + plotH * (1 - (v - minVal) / (maxVal - minVal || 1));
  const valFromY = (py) => {
    const ratio = 1 - Math.max(0, Math.min(1, (py - pad.top) / (plotH || 1)));
    return clampVal(minVal + (maxVal - minVal) * ratio);
  };

  let editBarEl = null;
  const syncEditBar = () => {
    if (!canDragCurve) return;
    if (!dirtyIdxSet.size) {
      if (editBarEl) { editBarEl.remove(); editBarEl = null; }
      return;
    }
    if (!editBarEl) {
      editBarEl = document.createElement("div");
      editBarEl.className = "curve-edit-bar";
      container.appendChild(editBarEl);
    }
    editBarEl.innerHTML = `
      <span class="curve-edit-count mono">已改 ${dirtyIdxSet.size} 点</span>
      <button type="button" class="btn btn-xs btn-primary" data-ce-act="save">✓ 确认回写</button>
      <button type="button" class="btn btn-xs" data-ce-act="reset">↺ 还原</button>
    `;
    editBarEl.querySelector('[data-ce-act="reset"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cur = getCurVals();
      const org = getOrigVals();
      org.forEach((v, i) => { cur[i] = v; });
      undoStack.length = 0;
      dirtyIdxSet.clear();
      syncEditBar();
      draw(-1);
    });
    editBarEl.querySelector('[data-ce-act="save"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cur = getCurVals();
      const org = getOrigVals();
      const activeFld = getActiveField();
      const changes = [...dirtyIdxSet]
        .sort((a, b) => a - b)
        .map((idx) => ({
          rowIndex: idx,
          xLabel: labels[idx],
          row: rows[idx] || {},
          field: activeFld,
          oldValue: org[idx],
          newValue: cur[idx],
        }));
      opts.onRequestBatchWriteback({
        widget,
        field: activeFld,
        xField,
        pkField: ec.pkField || xField,
        changes,
      });
    });
  };

  // v18.2 工业调度级曲线快捷编辑工具条（等比缩放 / 3点平滑 / 总额守恒 / 局部撤销 / 双曲线切换）
  if (canDragCurve) {
    const toolBar = document.createElement("div");
    toolBar.className = "curve-tool-bar";
    toolBar.innerHTML = `
      ${y2Field ? `<button type="button" class="btn btn-xs" data-ct-act="series" title="切换编辑曲线序列">序列1</button>` : ""}
      <button type="button" class="btn btn-xs" data-ct-act="scale_dn" title="整线缩放 -5%">−5%</button>
      <button type="button" class="btn btn-xs" data-ct-act="scale_up" title="整线缩放 +5%">+5%</button>
      <button type="button" class="btn btn-xs" data-ct-act="smooth" title="3点滑动平均平滑曲线">平滑</button>
      <button type="button" class="btn btn-xs" data-ct-act="lock_total" title="开启后调高单点自动按比例压减其余点，保持总和恒定">🔒 总额守恒</button>
      <button type="button" class="btn btn-xs" data-ct-act="undo" title="撤销上一步曲线调整 (Ctrl+Z)">↶</button>
    `;
    container.appendChild(toolBar);
    toolBar.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-ct-act]");
      if (!btn) return;
      ev.stopPropagation();
      const act = btn.dataset.ctAct;
      const cur = getCurVals();
      if (act === "series" && y2Field) {
        activeSeries = activeSeries === 1 ? 2 : 1;
        btn.textContent = activeSeries === 1 ? "序列1" : "序列2";
        undoStack.length = 0;
        recomputeDirty();
        syncEditBar();
        draw(-1);
      } else if (act === "scale_up" || act === "scale_dn") {
        pushUndo();
        const factor = act === "scale_up" ? 1.05 : 0.95;
        cur.forEach((v, i) => { if (isPointEditable(i)) cur[i] = clampVal(v * factor); });
        recomputeDirty();
        syncEditBar();
        draw(-1);
      } else if (act === "smooth") {
        pushUndo();
        const snap = [...cur];
        for (let i = 1; i < cur.length - 1; i++) {
          if (isPointEditable(i)) cur[i] = clampVal((snap[i - 1] + snap[i] * 2 + snap[i + 1]) / 4);
        }
        recomputeDirty();
        syncEditBar();
        draw(-1);
      } else if (act === "lock_total") {
        lockTotalMode = !lockTotalMode;
        btn.classList.toggle("btn-primary", lockTotalMode);
      } else if (act === "undo") {
        if (undoStack.length) {
          const prev = undoStack.pop();
          prev.forEach((v, i) => { cur[i] = v; });
          recomputeDirty();
          syncEditBar();
          draw(-1);
        }
      }
    });
  }

  const draw = (hoverIdx = -1) => {
    ctx.clearRect(0, 0, w, h);
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const y = pad.top + plotH * (1 - ratio);
      ctx.save();
      ctx.strokeStyle = pal.grid;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pal.axis;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(fmtCompact(minVal + (maxVal - minVal) * ratio), pad.left - 6, y);
    }

    ctx.fillStyle = pal.axis;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    let lastLabelX = -Infinity;
    labels.forEach((lbl, i) => {
      const px = xAt(i);
      if (px - lastLabelX >= 54) {
        ctx.fillText(lbl.slice(-7), px, pad.top + plotH + 6);
        lastLabelX = px;
      }
    });

    if (vals2.length) {
      ctx.save();
      ctx.strokeStyle = pal.series[1];
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      vals2.forEach((v, i) => (i === 0 ? ctx.moveTo(xAt(i), yAt(v)) : ctx.lineTo(xAt(i), yAt(v))));
      ctx.stroke();
      ctx.restore();
    }

    // Ghost Curve：当存在曲线拖拽改动时，用半透明虚线保留原曲线参考影
    if (dirtyIdxSet.size) {
      ctx.save();
      ctx.strokeStyle = pal.secondary || "#94A3B8";
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      origVals1.forEach((v, i) => (i === 0 ? ctx.moveTo(xAt(i), yAt(v)) : ctx.lineTo(xAt(i), yAt(v))));
      ctx.stroke();
      ctx.restore();
    }

    if ((widget.style || {}).area !== false) {
      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      grad.addColorStop(0, `${pal.series[0]}26`);
      grad.addColorStop(1, `${pal.series[0]}00`);
      ctx.beginPath();
      vals1.forEach((v, i) => (i === 0 ? ctx.moveTo(xAt(i), yAt(v)) : ctx.lineTo(xAt(i), yAt(v))));
      ctx.lineTo(xAt(vals1.length - 1), pad.top + plotH);
      ctx.lineTo(xAt(0), pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    ctx.strokeStyle = pal.series[0];
    ctx.lineWidth = 2;
    ctx.beginPath();
    vals1.forEach((v, i) => (i === 0 ? ctx.moveTo(xAt(i), yAt(v)) : ctx.lineTo(xAt(i), yAt(v))));
    ctx.stroke();

    vals1.forEach((v, i) => {
      const px = xAt(i);
      const py = yAt(v);
      const isDirty = dirtyIdxSet.has(i);
      const editable = canDragCurve && isPointEditable(i);
      ctx.beginPath();
      const rad = i === hoverIdx ? (editable ? 6 : 4.5) : (editable ? 4.2 : 2.6);
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      if (isDirty) {
        ctx.fillStyle = "#F59E0B";
        ctx.fill();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (editable) {
        ctx.fillStyle = pal.surface || "#0F172A";
        ctx.fill();
        ctx.strokeStyle = pal.series[0];
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = pal.series[0];
        ctx.fill();
      }
    });

    if (hoverIdx >= 0 && hoverIdx < labels.length) {
      const hx = xAt(hoverIdx);
      ctx.save();
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // 图例
    ctx.font = "11px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let lx = pad.left;
    const drawLegend = (color, text) => {
      ctx.fillStyle = color;
      ctx.fillRect(lx, 6, 10, 3);
      ctx.fillStyle = pal.secondary;
      ctx.fillText(text, lx + 14, 8);
      lx += ctx.measureText(text).width + 28;
    };
    const y1Lbl = dc.yLabel || resolveFieldLabel(y1Field, dc, opts);
    const y2Lbl = dc.yLabel2 || resolveFieldLabel(y2Field, dc, opts);
    drawLegend(pal.series[0], y1Lbl);
    if (y2Field) drawLegend(pal.series[1], y2Lbl);
  };

  const nearestIdx = (mx) => {
    let best = 0;
    let bestDist = Infinity;
    labels.forEach((_, i) => {
      const d = Math.abs(xAt(i) - mx);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  };

  let isDragging = false;
  let lastDragIdx = -1;
  let lastDragVal = 0;

  const applyDragPoint = (idx, newVal) => {
    if (!isPointEditable(idx)) return;
    const cur = getCurVals();
    const org = getOrigVals();
    const prevVal = cur[idx];
    const clamped = clampVal(newVal);
    const delta = clamped - prevVal;
    cur[idx] = clamped;
    // 总额守恒联动模式：单点变化 delta，其余可编辑点按当前权重反向补偿 -delta
    if (lockTotalMode && Math.abs(delta) > 1e-6) {
      const others = [];
      let sumOther = 0;
      for (let i = 0; i < cur.length; i++) {
        if (i !== idx && isPointEditable(i)) {
          others.push(i);
          sumOther += Math.max(0, cur[i]);
        }
      }
      if (others.length) {
        let remaining = -delta;
        others.forEach((oi, k) => {
          const share = sumOther > 1e-6 ? (Math.max(0, cur[oi]) / sumOther) * (-delta) : (-delta / others.length);
          const applied = k === others.length - 1 ? remaining : share;
          const nextV = clampVal(cur[oi] + applied);
          remaining -= (nextV - cur[oi]);
          cur[oi] = nextV;
        });
      }
    }
    if (Math.abs(cur[idx] - org[idx]) > 1e-6 || lockTotalMode) recomputeDirty();
    else dirtyIdxSet.delete(idx);
  };

  draw(-1);
  if (canDragCurve) canvas.style.cursor = "crosshair";

  canvas.addEventListener("mousedown", (e) => {
    if (!canDragCurve || e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    if (my < pad.top - 10 || my > pad.top + plotH + 10) return;
    const idx = nearestIdx(mx);
    if (!isPointEditable(idx)) return;
    e.preventDefault();
    e.stopPropagation();
    pushUndo();
    isDragging = true;
    const nv = valFromY(my);
    applyDragPoint(idx, nv);
    lastDragIdx = idx;
    lastDragVal = nv;
    draw(idx);
    syncEditBar();
  });

  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const best = nearestIdx(mx);
    if (isDragging && canDragCurve) {
      const nv = valFromY(my);
      if (lastDragIdx >= 0 && lastDragIdx !== best) {
        // 横向连续拖动时对中间经过的点做线性插值，实现丝滑曲线塑形
        const stepDir = best > lastDragIdx ? 1 : -1;
        const span = Math.abs(best - lastDragIdx);
        for (let k = 1; k <= span; k++) {
          const ci = lastDragIdx + stepDir * k;
          const interp = lastDragVal + ((nv - lastDragVal) * k) / span;
          const qv = stepVal > 0 ? Math.round(interp / stepVal) * stepVal : Number(interp.toFixed(2));
          applyDragPoint(ci, qv);
        }
      } else {
        applyDragPoint(best, nv);
      }
      lastDragIdx = best;
      lastDragVal = nv;
      syncEditBar();
    }
    draw(best);
    const y1Lbl = dc.yLabel || resolveFieldLabel(y1Field, dc, opts);
    const y2Lbl = dc.yLabel2 || resolveFieldLabel(y2Field, dc, opts);
    const lines = [`<div class="ct-head">${_escW(labels[best])}</div>`];
    if (dirtyIdxSet.has(best)) {
      const delta = Number((vals1[best] - origVals1[best]).toFixed(2));
      lines.push(
        `<div class="ct-row"><span class="ct-lbl">${_escW(y1Lbl)}</span><span class="ct-val">${origVals1[best].toLocaleString()} → <b style="color:#F59E0B;">${vals1[best].toLocaleString()}</b> (${delta >= 0 ? "+" : ""}${delta})</span></div>`
      );
    } else {
      lines.push(`<div class="ct-row"><span class="ct-lbl">${_escW(y1Lbl)}</span><span class="ct-val">${vals1[best].toLocaleString()}</span></div>`);
    }
    if (vals2.length) {
      lines.push(`<div class="ct-row"><span class="ct-lbl">${_escW(y2Lbl)}</span><span class="ct-val">${vals2[best].toLocaleString()}</span></div>`);
    }
    positionTooltip(tip, mx, my, w, h, lines.join(""));
  });

  const finishDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    lastDragIdx = -1;
    syncEditBar();
    if (dirtyIdxSet.size && typeof opts?.onSignal === "function") {
      opts.onSignal(widget, "onCurveDragEnd", {
        count: dirtyIdxSet.size,
        value: dirtyIdxSet.size,
        label: `曲线已调整 ${dirtyIdxSet.size} 个点`,
      });
    }
  };
  canvas.addEventListener("mouseup", finishDrag);
  canvas.addEventListener("mouseleave", () => {
    finishDrag();
    tip.style.display = "none";
    draw(-1);
  });

  if (canDblWrite) {
    canvas.addEventListener("dblclick", (e) => {
      const r = canvas.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * w;
      const best = nearestIdx(mx);
      if (!isPointEditable(best)) return;
      opts.onRequestWriteback({
        widget,
        field: y1Field,
        oldValue: vals1[best],
        row: rows[best] || {},
        rowIndex: best,
        pkField: ec.pkField || xField,
        xLabel: labels[best],
      });
    });
  }

  if (opts && (opts.onLinkClick || opts.onSignal) && !canDragCurve) {
    canvas.style.cursor = "pointer";
    canvas.addEventListener("click", (e) => {
      const r = canvas.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * w;
      const best = nearestIdx(mx);
      if (labels[best] != null) {
        opts.onSignal?.(widget, "onSeriesClick", { name: labels[best], value: vals1[best], label: labels[best], row: rows[best] || {} });
        opts.onLinkClick?.(widget, labels[best]);
      }
    });
  }
}

/* ==================== 2. 柱状图（支持悬停 Tooltip + 点击联动） ==================== */
function renderBarChart(container, widget, rows, pal, opts) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "region";
  const yField = dc.yField || "total_amount";

  if (!rows.length) {
    ctx.fillStyle = pal.secondary;
    ctx.textAlign = "center";
    ctx.fillText("—", w / 2, h / 2);
    return;
  }

  const labels = rows.map((r) => String(r[xField] ?? ""));
  const vals = rows.map((r) => toNum(r[yField]));
  const maxVal = Math.max(...vals, 1) * 1.15;
  const pad = { top: 20, right: 12, bottom: 26, left: 48 };
  const plotW = Math.max(40, w - pad.left - pad.right);
  const plotH = Math.max(30, h - pad.top - pad.bottom);
  const slotW = plotW / labels.length;
  const barW = Math.max(10, Math.min(42, slotW * 0.56));
  const hitBoxes = [];

  const draw = (hoverIdx = -1) => {
    ctx.clearRect(0, 0, w, h);
    hitBoxes.length = 0;
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const y = pad.top + plotH * (1 - ratio);
      ctx.save();
      ctx.strokeStyle = pal.grid;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pal.axis;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(fmtCompact(maxVal * ratio), pad.left - 5, y);
    }

    const maxChars = Math.max(2, Math.floor((slotW - 4) / 11));
    const maxValIdx = vals.indexOf(Math.max(...vals));
    const showAllCapsules = labels.length <= 8;
    const xStep = slotW < 34 ? 2 : 1;

    vals.forEach((v, i) => {
      const cx = pad.left + slotW * (i + 0.5);
      const bh = (v / maxVal) * plotH;
      const bx = cx - barW / 2;
      const by = pad.top + plotH - bh;
      hitBoxes.push({ idx: i, x: bx - 4, y: pad.top, w: barW + 8, h: plotH });

      ctx.save();
      ctx.globalAlpha = hoverIdx >= 0 && hoverIdx !== i ? 0.45 : 1;
      const grad = ctx.createLinearGradient(0, by, 0, pad.top + plotH);
      const isPeak = i === maxValIdx || i === hoverIdx;
      const topCol = isPeak ? (pal.accent2 || pal.series[1]) : (pal.accent || pal.series[0]);
      grad.addColorStop(0, topCol);
      grad.addColorStop(1, pal.isScifi ? "rgba(15, 23, 42, 0.25)" : `${topCol}66`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, Math.max(2, bh), [3, 3, 0, 0]);
      ctx.fill();
      ctx.restore();

      if (showAllCapsules || i === hoverIdx || i === maxValIdx) {
        drawCapsuleLabel(ctx, fmtCompact(v), cx, Math.max(pad.top + 16, by), pal);
      }
      if (i % xStep === 0 || i === labels.length - 1) {
        ctx.fillStyle = pal.axis;
        ctx.font = "10.5px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(shortenAxisLabel(labels[i], maxChars), cx, pad.top + plotH + 6);
      }
    });
  };

  const ec = widget.editConfig || {};
  const canDragBar = Boolean(ec.enabled && ec.dragCurve && opts?.interactive !== false && typeof opts?.onRequestBatchWriteback === "function");
  const canDblBar = Boolean(ec.enabled && opts?.interactive !== false && typeof opts?.onRequestWriteback === "function");
  const origBarVals = [...vals];
  const dirtyBarSet = new Set();
  const barStep = Number(ec.step || 0);
  const clampBar = (v) => {
    let nv = barStep > 0 ? Math.round(v / barStep) * barStep : Math.round(v * 100) / 100;
    if (ec.minVal != null && ec.minVal !== "") nv = Math.max(Number(ec.minVal), nv);
    else nv = Math.max(0, nv);
    if (ec.maxVal != null && ec.maxVal !== "") nv = Math.min(Number(ec.maxVal), nv);
    return Number(nv.toFixed(2));
  };
  let barEditEl = null;
  const syncBarEdit = () => {
    if (!canDragBar) return;
    if (!dirtyBarSet.size) { barEditEl?.remove(); barEditEl = null; return; }
    if (!barEditEl) {
      barEditEl = document.createElement("div");
      barEditEl.className = "curve-edit-bar";
      container.appendChild(barEditEl);
    }
    barEditEl.innerHTML = `
      <span class="curve-edit-count mono">已调 ${dirtyBarSet.size} 柱</span>
      <button type="button" class="btn btn-xs btn-primary" data-be-act="save">✓ 确认回写</button>
      <button type="button" class="btn btn-xs" data-be-act="reset">↺ 还原</button>
    `;
    barEditEl.querySelector('[data-be-act="reset"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      origBarVals.forEach((v, i) => { vals[i] = v; });
      dirtyBarSet.clear();
      syncBarEdit();
      draw(-1);
    });
    barEditEl.querySelector('[data-be-act="save"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const changes = [...dirtyBarSet].sort((a, b) => a - b).map((idx) => ({
        rowIndex: idx,
        xLabel: labels[idx],
        row: rows[idx] || {},
        field: yField,
        oldValue: origBarVals[idx],
        newValue: vals[idx],
      }));
      opts.onRequestBatchWriteback({ widget, field: yField, xField, pkField: ec.pkField || xField, changes });
    });
  };

  draw(-1);
  if (canDragBar) canvas.style.cursor = "ns-resize";
  else if (dc.linkParam && opts && opts.onLinkClick) canvas.style.cursor = "pointer";

  let dragBarIdx = -1;
  canvas.addEventListener("mousedown", (e) => {
    if (!canDragBar || e.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const hit = hitBoxes.find((b) => mx >= b.x - 4 && mx <= b.x + b.w + 4 && my >= pad.top && my <= pad.top + plotH);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    dragBarIdx = hit.idx;
  });

  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    if (dragBarIdx >= 0 && canDragBar) {
      const ratio = 1 - Math.max(0, Math.min(1, (my - pad.top) / (plotH || 1)));
      const nv = clampBar(maxVal * ratio);
      vals[dragBarIdx] = nv;
      if (Math.abs(nv - origBarVals[dragBarIdx]) > 1e-6) dirtyBarSet.add(dragBarIdx);
      else dirtyBarSet.delete(dragBarIdx);
      syncBarEdit();
      draw(dragBarIdx);
      const yLbl = dc.yLabel || resolveFieldLabel(yField, dc, opts);
      positionTooltip(tip, mx, my, w, h, `<strong>${labels[dragBarIdx]}</strong><br>${yLbl}: ${origBarVals[dragBarIdx].toLocaleString()} → <b style="color:#F59E0B;">${nv.toLocaleString()}</b>`);
      return;
    }
    const hit = hitBoxes.find((b) => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      draw(hit.idx);
      const yLbl = dc.yLabel || resolveFieldLabel(yField, dc, opts);
      positionTooltip(tip, mx, my, w, h, `<strong>${labels[hit.idx]}</strong><br>${yLbl}: ${vals[hit.idx].toLocaleString()}`);
    } else {
      tip.style.display = "none";
      draw(-1);
    }
  });
  canvas.addEventListener("mouseup", () => { dragBarIdx = -1; });
  canvas.addEventListener("mouseleave", () => {
    dragBarIdx = -1;
    tip.style.display = "none";
    draw(-1);
  });
  if (canDblBar) {
    canvas.addEventListener("dblclick", (e) => {
      const r = canvas.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * w;
      const my = ((e.clientY - r.top) / r.height) * h;
      const hit = hitBoxes.find((b) => mx >= b.x - 4 && mx <= b.x + b.w + 4 && my >= pad.top && my <= pad.top + plotH);
      if (!hit) return;
      opts.onRequestWriteback({
        widget,
        field: yField,
        oldValue: vals[hit.idx],
        row: rows[hit.idx] || {},
        rowIndex: hit.idx,
        pkField: ec.pkField || xField,
        xLabel: labels[hit.idx],
      });
    });
  }
  canvas.addEventListener("click", (e) => {
    if (canDragBar) return;
    if (!opts || (!opts.onLinkClick && !opts.onSignal)) return;
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const hit = hitBoxes.find((b) => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
    if (hit) {
      opts.onSignal?.(widget, "onSeriesClick", { name: labels[hit.idx], value: vals[hit.idx], label: labels[hit.idx], row: rows[hit.idx] || {} });
      opts.onLinkClick?.(widget, labels[hit.idx]);
    }
  });
}

/* ==================== 3. 环形/饼图 ==================== */
function renderPieChart(container, widget, rows, pal, opts) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "category";
  const yField = dc.yField || "total_amount";
  if (!rows.length) {
    ctx.fillStyle = pal.secondary;
    ctx.textAlign = "center";
    ctx.fillText("—", w / 2, h / 2);
    return;
  }
  const items = rows.map((r) => ({ name: String(r[xField] ?? ""), val: Math.max(0, toNum(r[yField])) }));
  const total = items.reduce((s, x) => s + x.val, 0) || 1;
  const legendW = Math.min(136, w * 0.44);
  const cx = (w - legendW) / 2;
  const cy = h / 2;
  const radius = Math.max(24, Math.min(cx - 10, cy - 10));
  const donut = (widget.style || {}).donut !== false;

  const slices = [];
  let start = -Math.PI / 2;
  items.forEach((item, i) => {
    const angle = (item.val / total) * Math.PI * 2;
    slices.push({ ...item, start, end: start + angle, color: pal.series[i % pal.series.length] });
    start += angle;
  });

  const draw = (hoverIdx = -1) => {
    ctx.clearRect(0, 0, w, h);
    slices.forEach((sl, i) => {
      const rr = i === hoverIdx ? radius + 4 : radius;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rr, sl.start, sl.end);
      ctx.closePath();
      ctx.fillStyle = sl.color;
      ctx.fill();
    });
    if (donut) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 0.56, 0, Math.PI * 2);
      ctx.fillStyle = pal.surface;
      ctx.fill();
      ctx.fillStyle = pal.text;
      ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(fmtCompact(total), cx, cy);
    }

    const lx = w - legendW + 6;
    const lineH = 20;
    const startY = Math.max(10, cy - (slices.length * lineH) / 2);
    slices.slice(0, 8).forEach((item, i) => {
      const y = startY + i * lineH;
      const pct = ((item.val / total) * 100).toFixed(1);
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, y + 4, 8, 8);
      ctx.fillStyle = pal.text;
      ctx.font = "11px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(item.name.slice(0, 6), lx + 12, y + 2);
      ctx.fillStyle = pal.secondary;
      ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
      ctx.textAlign = "right";
      ctx.fillText(`${pct}%`, w - 6, y + 2);
    });
  };
  draw(-1);

  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const dx = mx - cx, dy = my - cy;
    const dist = Math.hypot(dx, dy);
    if (dist <= radius + 4 && (!donut || dist >= radius * 0.52)) {
      let ang = Math.atan2(dy, dx);
      if (ang < -Math.PI / 2) ang += Math.PI * 2;
      const idx = slices.findIndex((sl) => ang >= sl.start && ang <= sl.end);
      if (idx >= 0) {
        draw(idx);
        const pct = ((slices[idx].val / total) * 100).toFixed(1);
        positionTooltip(tip, mx, my, w, h, `<strong>${slices[idx].name}</strong><br>${slices[idx].val.toLocaleString()} (${pct}%)`);
        return;
      }
    }
    tip.style.display = "none";
    draw(-1);
  });
  canvas.addEventListener("mouseleave", () => {
    tip.style.display = "none";
    draw(-1);
  });
  if (opts && opts.onLinkClick) {
    canvas.style.cursor = "pointer";
    canvas.addEventListener("click", (e) => {
      const r = canvas.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * w;
      const my = ((e.clientY - r.top) / r.height) * h;
      const dx = mx - cx, dy = my - cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= radius + 4 && (!donut || dist >= radius * 0.52)) {
        let ang = Math.atan2(dy, dx);
        if (ang < -Math.PI / 2) ang += Math.PI * 2;
        const idx = slices.findIndex((sl) => ang >= sl.start && ang <= sl.end);
        if (idx >= 0) opts.onLinkClick(widget, slices[idx].name);
      }
    });
  }
}

/* ==================== 4. 仪表盘（支持 standard / arc_tick / black_gold 精装变体） ==================== */
function renderGaugeChart(container, widget, rows, pal) {
  const { ctx, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const hasRows = Array.isArray(rows) && rows.length > 0;
  const val = hasRows
    ? aggregate(rows, dc.valueField || "achieve_rate", st.agg || "avg")
    : (st.demoValue !== undefined && st.demoValue !== null ? toNum(st.demoValue) : 0);
  const maxVal = Math.max(1, toNum(st.max) || (val > 100 ? Math.ceil(val * 1.25) : 100));
  const ratio = Math.max(0, Math.min(1, val / maxVal));
  const variant = st.variant || "standard";

  if (variant === "arc_tick") {
    const cx = w / 2, cy = h * 0.72;
    const r = Math.max(36, Math.min(w * 0.41, h * 0.58));
    const startA = Math.PI, endA = Math.PI * 2;
    const col = st.color || pal.accent || "#38BDF8";
    // 外虚线光弧
    ctx.save();
    ctx.strokeStyle = `${col}66`;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, r + 9, startA, endA);
    ctx.stroke();
    ctx.restore();
    // 刻度线
    for (let i = 0; i <= 20; i++) {
      const a = startA + ((endA - startA) * i) / 20;
      const major = i % 5 === 0;
      const r1 = r - (major ? 12 : 7);
      const r2 = r + 1;
      ctx.strokeStyle = i / 20 <= ratio ? col : `${pal.secondary}66`;
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.stroke();
    }
    // 进度发光弧
    ctx.lineCap = "round";
    ctx.lineWidth = 8;
    ctx.strokeStyle = `${col}22`;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 18, startA, endA);
    ctx.stroke();
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 18, startA, startA + (endA - startA) * ratio);
    ctx.stroke();
    // 指针
    const ang = startA + (endA - startA) * ratio;
    ctx.strokeStyle = "#38BDF8";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * (r - 14), cy + Math.sin(ang) * (r - 14));
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = st.textColor || pal.text;
    ctx.font = '700 22px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const numTxt = Number.isInteger(val) ? String(val) : val.toFixed(1);
    ctx.fillText(`${numTxt}${st.unit || ""}`, cx, cy - r * 0.36);
    if (widget.title) {
      ctx.fillStyle = st.textColor ? `${st.textColor}BB` : pal.secondary;
      ctx.font = "11px sans-serif";
      ctx.fillText(String(widget.title).slice(0, 12), cx, cy + 18);
    }
    return;
  }

  if (variant === "black_gold") {
    const cx = w / 2, cy = h * 0.54;
    const r = Math.max(32, Math.min(w * 0.35, h * 0.42));
    const gold = st.color || "#E8B86D";
    const startA = Math.PI * 0.75, endA = Math.PI * 2.25;
    ctx.save();
    ctx.strokeStyle = `${gold}44`;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, r + 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.lineCap = "round";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(232,184,109,0.14)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, startA, endA);
    ctx.stroke();
    const grad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
    grad.addColorStop(0, "#B8863B");
    grad.addColorStop(1, "#FFE4A3");
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, startA, startA + (endA - startA) * ratio);
    ctx.stroke();
    ctx.fillStyle = "#FFF4D6";
    ctx.font = '700 22px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${val.toFixed(1)}${st.unit || "%"}`, cx, cy - 2);
    ctx.fillStyle = gold;
    ctx.font = "11px sans-serif";
    ctx.fillText(`目标 ${maxVal}${st.unit || ""}`, cx, cy + 22);
    return;
  }

  const cx = w / 2, cy = h * 0.58;
  const r = Math.max(30, Math.min(w * 0.36, h * 0.45));
  const startA = Math.PI * 0.8, endA = Math.PI * 2.2;

  ctx.lineCap = "round";
  ctx.lineWidth = 12;
  ctx.strokeStyle = pal.subtle;
  ctx.beginPath();
  ctx.arc(cx, cy, r, startA, endA);
  ctx.stroke();

  ctx.strokeStyle = ratio >= 0.85 ? pal.ok : ratio >= 0.65 ? pal.accent : pal.warn;
  ctx.beginPath();
  ctx.arc(cx, cy, r, startA, startA + (endA - startA) * ratio);
  ctx.stroke();

  ctx.fillStyle = pal.text;
  ctx.font = '700 22px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${val.toFixed(1)}${st.unit || ""}`, cx, cy - 2);
  ctx.fillStyle = pal.secondary;
  ctx.font = "11px sans-serif";
  ctx.fillText(`0 — ${maxVal}${st.unit || ""}`, cx, cy + 26);
}

/* ==================== 5. 雷达图（支持悬停 Tooltip） ==================== */
function renderRadarChart(container, widget, rows, pal) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "region";
  const yField = dc.yField || "revenue";
  const items = rows.slice(0, 6);
  if (items.length < 3) {
    ctx.fillStyle = pal.secondary;
    ctx.textAlign = "center";
    ctx.fillText("—", w / 2, h / 2);
    return;
  }
  const vals = items.map((r) => toNum(r[yField]));
  const maxVal = Math.max(...vals, 1) * 1.1;
  const cx = w / 2, cy = h / 2 + 4;
  const r = Math.max(28, Math.min(w, h) * 0.33);
  const n = items.length;
  const pts = [];

  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let lv = 1; lv <= 4; lv++) {
    const rr = (r * lv) / 4;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
      i === 0 ? ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr) : ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.stroke();
  }

  ctx.beginPath();
  vals.forEach((v, i) => {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    const rr = (v / maxVal) * r;
    const px = cx + Math.cos(a) * rr;
    const py = cy + Math.sin(a) * rr;
    pts.push({ x: px, y: py, name: String(items[i][xField] ?? ""), val: v });
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = `${pal.series[0]}33`;
  ctx.fill();
  ctx.strokeStyle = pal.series[0];
  ctx.lineWidth = 2;
  ctx.stroke();

  pts.forEach((p) => {
    ctx.fillStyle = pal.series[0];
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = pal.axis;
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  items.forEach((item, i) => {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / n;
    ctx.fillText(String(item[xField] ?? "").slice(0, 6), cx + Math.cos(a) * (r + 18), cy + Math.sin(a) * (r + 15));
  });

  canvas.addEventListener("mousemove", (e) => {
    const rc = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rc.left) / rc.width) * w;
    const my = ((e.clientY - rc.top) / rc.height) * h;
    let best = null, bd = 26;
    pts.forEach((p) => {
      const d = Math.hypot(p.x - mx, p.y - my);
      if (d < bd) { bd = d; best = p; }
    });
    if (best) positionTooltip(tip, mx, my, w, h, `<strong>${best.name}</strong><br>${yField}: ${best.val.toLocaleString()}`);
    else tip.style.display = "none";
  });
  canvas.addEventListener("mouseleave", () => { tip.style.display = "none"; });
}

/* ==================== 6. 转化漏斗图（支持悬停 Tooltip + 点击联动） ==================== */
function renderFunnelChart(container, widget, rows, pal, opts) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "stage";
  const yField = dc.yField || "count";
  const items = rows.slice(0, 7).map((r) => ({ name: String(r[xField] ?? ""), val: Math.max(0, toNum(r[yField])) }));
  if (!items.length) return;
  const maxVal = Math.max(...items.map((x) => x.val), 1);
  const padY = 12, padX = 14;
  const stepH = (h - padY * 2) / items.length;
  const maxW = Math.max(90, w - padX * 2 - 128);
  const cx = padX + maxW / 2;
  const bands = [];

  items.forEach((it, i) => {
    const nextVal = i + 1 < items.length ? items[i + 1].val : it.val * 0.68;
    const topW = Math.max(58, (it.val / maxVal) * maxW);
    const botW = Math.max(44, (nextVal / maxVal) * maxW);
    const y1 = padY + i * stepH + 2;
    const y2 = padY + (i + 1) * stepH - 2;
    const midY = (y1 + y2) / 2;
    const pct = ((it.val / (items[0].val || 1)) * 100).toFixed(1);
    bands.push({ y1, y2, name: it.name, val: it.val, pct });

    ctx.fillStyle = pal.series[i % pal.series.length];
    ctx.beginPath();
    ctx.moveTo(cx - topW / 2, y1);
    ctx.lineTo(cx + topW / 2, y1);
    ctx.lineTo(cx + botW / 2, y2);
    ctx.lineTo(cx - botW / 2, y2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fmtCompact(it.val), cx, midY);

    ctx.fillStyle = pal.text;
    ctx.font = "600 11.5px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(it.name, padX + maxW + 10, midY);
    ctx.fillStyle = pal.secondary;
    ctx.font = '11px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = "right";
    ctx.fillText(`${pct}%`, w - 10, midY);
  });

  canvas.addEventListener("mousemove", (e) => {
    const rc = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rc.left) / rc.width) * w;
    const my = ((e.clientY - rc.top) / rc.height) * h;
    const hit = bands.find((b) => my >= b.y1 && my <= b.y2);
    if (hit) positionTooltip(tip, mx, my, w, h, `<strong>${hit.name}</strong><br>${hit.val.toLocaleString()} (${hit.pct}%)`);
    else tip.style.display = "none";
  });
  canvas.addEventListener("mouseleave", () => { tip.style.display = "none"; });
  if (opts && opts.onLinkClick) {
    canvas.style.cursor = "pointer";
    canvas.addEventListener("click", (e) => {
      const rc = canvas.getBoundingClientRect();
      const my = ((e.clientY - rc.top) / rc.height) * h;
      const hit = bands.find((b) => my >= b.y1 && my <= b.y2);
      if (hit) opts.onLinkClick(widget, hit.name);
    });
  }
}

/* ==================== 7. 气泡散点图（新增） ==================== */
function renderScatterChart(container, widget, rows, pal) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "orders_count";
  const yField = dc.yField || "revenue";
  const sField = dc.yField2 || "";
  if (!rows.length) return;

  const pts = rows.map((r, i) => ({
    x: toNum(r[xField]),
    y: toNum(r[yField]),
    s: sField ? toNum(r[sField]) : 10,
    lbl: String(r.month || r.region || `#${i + 1}`),
  }));
  const maxX = Math.max(...pts.map((p) => p.x), 1) * 1.1;
  const maxY = Math.max(...pts.map((p) => p.y), 1) * 1.1;
  const maxS = Math.max(...pts.map((p) => p.s), 1);
  const pad = { top: 16, right: 18, bottom: 26, left: 50 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const screenPts = pts.map((p, i) => ({
    ...p,
    px: pad.left + (p.x / maxX) * plotW,
    py: pad.top + plotH * (1 - p.y / maxY),
    rad: sField ? 5 + (p.s / maxS) * 10 : 6,
    color: pal.series[i % pal.series.length],
  }));

  const draw = (hi = -1) => {
    ctx.clearRect(0, 0, w, h);
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + plotH * (1 - i / 4);
      ctx.strokeStyle = pal.grid;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillStyle = pal.axis;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(fmtCompact((maxY * i) / 4), pad.left - 5, y);
    }
    screenPts.forEach((p, i) => {
      ctx.beginPath();
      ctx.arc(p.px, p.py, i === hi ? p.rad + 2 : p.rad, 0, Math.PI * 2);
      ctx.fillStyle = `${p.color}AA`;
      ctx.fill();
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  };
  draw(-1);

  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const idx = screenPts.findIndex((p) => Math.hypot(p.px - mx, p.py - my) <= p.rad + 4);
    if (idx >= 0) {
      draw(idx);
      const p = screenPts[idx];
      positionTooltip(tip, mx, my, w, h, `<strong>${p.lbl}</strong><br>${xField}: ${p.x}<br>${yField}: ${p.y.toLocaleString()}`);
    } else {
      tip.style.display = "none";
      draw(-1);
    }
  });
  canvas.addEventListener("mouseleave", () => {
    tip.style.display = "none";
    draw(-1);
  });
}

/* ==================== 8. 波浪水球图（支持 standard / pedestal3d / ring_dual 变体） ==================== */
function renderLiquidChart(container, widget, rows, pal) {
  const { ctx, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const hasRows = Array.isArray(rows) && rows.length > 0;
  const val = hasRows
    ? aggregate(rows, dc.valueField || "achieve_rate", st.agg || "avg")
    : (st.demoValue !== undefined && st.demoValue !== null ? toNum(st.demoValue) : 0);
  const maxVal = toNum(st.max) || 100;
  const pct = Math.max(0.05, Math.min(0.95, val / maxVal));
  const variant = st.variant || "standard";
  const mainCol = st.color || pal.series[0] || "#38BDF8";
  const isPedestal = variant === "pedestal3d";
  const cx = w / 2, cy = isPedestal ? h * 0.42 : h / 2;
  const r = Math.max(28, Math.min(w, h) * (isPedestal ? 0.32 : 0.39));
  const waterY = cy + r - pct * (2 * r);

  // 3D 全息悬浮底座
  if (isPedestal) {
    const py = cy + r + Math.max(10, r * 0.22);
    const rx = r * 1.38;
    const ry = Math.max(9, r * 0.28);
    const rg = ctx.createRadialGradient(cx, py, 4, cx, py, rx);
    rg.addColorStop(0, `${mainCol}77`);
    rg.addColorStop(1, `${mainCol}00`);
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(cx, py, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `${mainCol}AA`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(cx, py - 2, rx * 0.78, ry * 0.62, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
  ctx.clip();

  // 后层波浪
  ctx.beginPath();
  ctx.moveTo(cx - r, cy + r);
  for (let x = -r; x <= r; x += 4) {
    ctx.lineTo(cx + x, waterY + Math.sin((x / r) * Math.PI * 2 + 1.2) * 5);
  }
  ctx.lineTo(cx + r, cy + r);
  ctx.closePath();
  ctx.fillStyle = `${mainCol}55`;
  ctx.fill();

  // 前层波浪
  ctx.beginPath();
  ctx.moveTo(cx - r, cy + r);
  for (let x = -r; x <= r; x += 4) {
    ctx.lineTo(cx + x, waterY + Math.cos((x / r) * Math.PI * 2) * 5);
  }
  ctx.lineTo(cx + r, cy + r);
  ctx.closePath();
  ctx.fillStyle = `${mainCol}AA`;
  ctx.fill();
  ctx.restore();

  // 外环与双光圈变体
  if (variant === "ring_dual") {
    ctx.save();
    ctx.strokeStyle = `${st.accentColor || "#F59E0B"}88`;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.strokeStyle = mainCol;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = st.textColor || pal.text;
  ctx.font = '700 20px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${val.toFixed(1)}${st.unit || "%"}`, cx, cy);
}

/* ==================== 9. 权重词云（新增） ==================== */
function renderWordCloud(container, widget, rows, pal) {
  const { ctx, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "product_name";
  const yField = dc.yField || "amount";
  const map = new Map();
  rows.forEach((r) => {
    const k = String(r[xField] ?? "").trim();
    if (!k) return;
    map.set(k, (map.get(k) || 0) + toNum(r[yField]));
  });
  const list = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  if (!list.length) return;

  const maxV = list[0][1] || 1;
  const placed = [];
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  list.forEach(([word, val], idx) => {
    const size = Math.round(11 + (val / maxV) * 14);
    ctx.font = `700 ${size}px sans-serif`;
    const shortWord = word.slice(0, 10);
    const tw = ctx.measureText(shortWord).width + 10;
    const th = size + 6;
    let okX = w / 2, okY = h / 2, placedOk = false;
    for (let step = 0; step < 240; step++) {
      const ang = step * 0.42;
      const rad = step * 1.5;
      const cx = w / 2 + Math.cos(ang) * rad;
      const cy = h / 2 + Math.sin(ang) * rad * 0.62;
      if (cx - tw / 2 < 8 || cx + tw / 2 > w - 8 || cy - th / 2 < 8 || cy + th / 2 > h - 8) continue;
      const hit = placed.some((b) => Math.abs(b.x - cx) < (b.w + tw) / 2 + 4 && Math.abs(b.y - cy) < (b.h + th) / 2 + 3);
      if (!hit) {
        okX = cx;
        okY = cy;
        placed.push({ x: cx, y: cy, w: tw, h: th });
        placedOk = true;
        break;
      }
    }
    if (!placedOk) return;
    ctx.fillStyle = pal.series[idx % pal.series.length];
    ctx.fillText(shortWord, okX, okY);
  });
}

/* ==================== 10. 离线大区气泡与飞线地图（支持离线 GeoJSON 多边形与点击下钻） ==================== */
const _GEOJSON_CACHE = new Map();
const _GEOJSON_NEG_TTL_MS = 60000;

function renderGeoMap(container, widget, rows, pal, opts) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  if (!rows.length) return;

  const geoCode = String(dc.geoMapCode || "").trim();
  const cachedEntry = geoCode ? _GEOJSON_CACHE.get(geoCode) : undefined;
  const hasFreshCache = cachedEntry !== undefined && (
    cachedEntry === null ||
    cachedEntry?.type === "FeatureCollection" ||
    (cachedEntry?.negative && cachedEntry.expireAt > Date.now())
  );
  let customGeo = cachedEntry?.type === "FeatureCollection" ? cachedEntry : null;
  if (geoCode && !hasFreshCache) {
    _GEOJSON_CACHE.set(geoCode, null);
    fetch(`/api/geo-maps/${encodeURIComponent(geoCode)}`, { headers: buildAuthHeaders() })
      .then((r) => {
        if (!r.ok) {
          _GEOJSON_CACHE.set(geoCode, { negative: true, expireAt: Date.now() + _GEOJSON_NEG_TTL_MS });
          return null;
        }
        return r.json();
      })
      .then((data) => {
        const gj = data && data.geojson && Array.isArray(data.geojson.features) && data.geojson.features.length ? data.geojson : null;
        if (gj) _GEOJSON_CACHE.set(geoCode, gj);
        else _GEOJSON_CACHE.set(geoCode, { negative: true, expireAt: Date.now() + _GEOJSON_NEG_TTL_MS });
        if (gj && container.isConnected) renderGeoMap(container, widget, rows, pal, opts);
      })
      .catch(() => { _GEOJSON_CACHE.set(geoCode, { negative: true, expireAt: Date.now() + _GEOJSON_NEG_TTL_MS }); });
  }

  // 若绑定了有效离线 GeoJSON 矢量边界，动态计算包围盒投影；否则用内置中国区域投影
  const pad = 26;
  let minLon = 97, maxLon = 126, minLat = 19, maxLat = 43;
  const customRings = [];
  if (customGeo && Array.isArray(customGeo.features)) {
    let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
    const scanRing = (ring) => ring.forEach(([x, y]) => {
      if (typeof x === "number" && typeof y === "number") {
        bMinX = Math.min(bMinX, x); bMaxX = Math.max(bMaxX, x);
        bMinY = Math.min(bMinY, y); bMaxY = Math.max(bMaxY, y);
      }
    });
    customGeo.features.forEach((ft) => {
      const g = ft.geometry || {};
      const fname = String((ft.properties || {}).name || "");
      if (g.type === "Polygon" && Array.isArray(g.coordinates)) {
        g.coordinates.forEach((ring) => { scanRing(ring); customRings.push({ name: fname, ring }); });
      } else if (g.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
        g.coordinates.forEach((poly) => poly.forEach((ring) => { scanRing(ring); customRings.push({ name: fname, ring }); }));
      }
    });
    if (Number.isFinite(bMinX) && bMaxX > bMinX && bMaxY > bMinY) {
      minLon = bMinX; maxLon = bMaxX; minLat = bMinY; maxLat = bMaxY;
    }
  }
  const projX = (lon) => pad + ((lon - minLon) / Math.max(0.001, maxLon - minLon)) * (w - pad * 2);
  const projY = (lat) => h - pad - ((lat - minLat) / Math.max(0.001, maxLat - minLat)) * (h - pad * 2);
  const maxVal = Math.max(...rows.map((r) => toNum(r[dc.yField || "revenue"])), 1);

  const nodes = rows.map((r, idx) => ({
    region: String(r.region || r[dc.xField || "city"] || ""),
    city: String(r.city || r.region || ""),
    val: toNum(r[dc.yField || "revenue"]),
    px: projX(toNum(r.lon) || (minLon + ((idx + 1) / (rows.length + 1)) * (maxLon - minLon))),
    py: projY(toNum(r.lat) || (minLat + (((idx % 3) + 1) / 4) * (maxLat - minLat))),
    rad: 6 + (toNum(r[dc.yField || "revenue"]) / maxVal) * 11,
    color: pal.series[idx % pal.series.length],
  }));

  const draw = (hi = -1) => {
    ctx.clearRect(0, 0, w, h);
    // 经纬科技网格底图
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const gx = (w * i) / 5;
      const gy = (h * i) / 5;
      ctx.beginPath();
      ctx.moveTo(gx, 8);
      ctx.lineTo(gx, h - 8);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(8, gy);
      ctx.lineTo(w - 8, gy);
      ctx.stroke();
    }

    if (customRings.length) {
      // 绘制用户上传的离线 GeoJSON 矢量行政区多边形
      customRings.forEach(({ name, ring }, idx) => {
        if (!ring.length) return;
        ctx.beginPath();
        ring.forEach(([lon, lat], i) => (i === 0 ? ctx.moveTo(projX(lon), projY(lat)) : ctx.lineTo(projX(lon), projY(lat))));
        ctx.closePath();
        const hitRow = rows.find((r) => name && String(r[dc.xField || "region"] || r.region || "").includes(name.slice(0, 2)));
        const ratio = hitRow ? Math.min(1, toNum(hitRow[dc.yField || "revenue"]) / maxVal) : 0.15;
        ctx.fillStyle = `${pal.series[idx % pal.series.length]}${Math.round(25 + ratio * 75).toString(16).padStart(2, "0")}`;
        ctx.fill();
        ctx.strokeStyle = `${pal.accent}88`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      });
    } else {
      // 简化的中国轮廓示意多边形（全离线零外链）
      const outline = [
        [100, 40], [116, 42], [124, 41], [122, 31], [118, 24], [110, 20], [100, 23], [98, 32],
      ];
      ctx.beginPath();
      outline.forEach(([lon, lat], i) => (i === 0 ? ctx.moveTo(projX(lon), projY(lat)) : ctx.lineTo(projX(lon), projY(lat))));
      ctx.closePath();
      ctx.fillStyle = `${pal.accent}12`;
      ctx.fill();
      ctx.strokeStyle = `${pal.accent}55`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // 飞线（从最高营收中心发散到各大区）
    if ((widget.style || {}).flyLines !== false && nodes.length > 1) {
      const hub = nodes[0];
      nodes.slice(1).forEach((nd) => {
        ctx.save();
        ctx.strokeStyle = `${pal.accent}77`;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(hub.px, hub.py);
        const mx = (hub.px + nd.px) / 2;
        const my = Math.min(hub.py, nd.py) - 22;
        ctx.quadraticCurveTo(mx, my, nd.px, nd.py);
        ctx.stroke();
        ctx.restore();
      });
    }

    // 节点气泡与标注
    nodes.forEach((nd, i) => {
      ctx.beginPath();
      ctx.arc(nd.px, nd.py, nd.rad + (i === hi ? 5 : 3), 0, Math.PI * 2);
      ctx.fillStyle = `${nd.color}28`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(nd.px, nd.py, nd.rad, 0, Math.PI * 2);
      ctx.fillStyle = nd.color;
      ctx.fill();

      ctx.fillStyle = pal.text;
      ctx.font = "600 10.5px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(`${nd.region}·${nd.city}`, nd.px, nd.py + nd.rad + 3);
    });
  };
  draw(-1);
  if (dc.linkParam && opts && opts.onLinkClick) canvas.style.cursor = "pointer";

  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const idx = nodes.findIndex((n) => Math.hypot(n.px - mx, n.py - my) <= n.rad + 6);
    if (idx >= 0) {
      draw(idx);
      const nd = nodes[idx];
      positionTooltip(tip, mx, my, w, h, `<strong>${nd.region} (${nd.city})</strong><br>${dc.yField || "revenue"}: ${nd.val.toLocaleString()}`);
    } else {
      tip.style.display = "none";
      draw(-1);
    }
  });
  canvas.addEventListener("mouseleave", () => {
    tip.style.display = "none";
    draw(-1);
  });
  // 地图下钻面包屑（点击节点下钻聚焦并可一键返回全国视图）
  let drillRegion = widget._drillRegion || "";
  const crumb = document.createElement("div");
  crumb.className = "map-crumb-bar";
  const syncCrumb = () => {
    crumb.style.display = drillRegion ? "inline-flex" : "none";
    crumb.textContent = drillRegion ? `全国 / ${drillRegion} ↩` : "";
  };
  crumb.title = "点击返回全国视图";
  crumb.addEventListener("click", (e) => {
    e.stopPropagation();
    drillRegion = "";
    widget._drillRegion = "";
    syncCrumb();
    draw(-1);
    if (opts && opts.onLinkClick) opts.onLinkClick(widget, "");
  });
  container.style.position = "relative";
  container.appendChild(crumb);
  syncCrumb();

  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const my = ((e.clientY - r.top) / r.height) * h;
    const idx = nodes.findIndex((n) => Math.hypot(n.px - mx, n.py - my) <= n.rad + 6);
    if (idx >= 0) {
      drillRegion = nodes[idx].region;
      widget._drillRegion = drillRegion;
      syncCrumb();
      draw(idx);
      if (opts && opts.onLinkClick) opts.onLinkClick(widget, nodes[idx].region);
    }
  });
}

/* ==================== 10.5 柱折双 Y 轴组合图（combo） ==================== */
function renderComboChart(container, widget, rows, pal, opts) {
  const { canvas, ctx, tip, w, h } = setupCanvas(container);
  const dc = widget.dataConfig || {};
  const xField = dc.xField || "month";
  const yField = dc.yField || "revenue";
  const yField2 = dc.yField2 || "achieve_rate";
  if (!rows.length) return;

  const list = rows.slice(0, 16);
  const padL = 46, padR = 44, padT = 24, padB = 28;
  const cw = Math.max(40, w - padL - padR);
  const ch = Math.max(40, h - padT - padB);
  const v1s = list.map((r) => toNum(r[yField]));
  const v2s = list.map((r) => toNum(r[yField2]));
  const max1 = Math.max(...v1s, 1) * 1.15;
  const max2 = Math.max(...v2s, 1) * 1.15;
  const step = cw / Math.max(1, list.length);
  const barW = Math.max(8, Math.min(28, step * 0.46));

  const draw = (hi = -1) => {
    ctx.clearRect(0, 0, w, h);
    const axisCol = pal.axis || pal.muted || "#94A3B8";
    const barCol = pal.accent || pal.series[0];
    const lineCol = pal.accent2 || pal.series[1] || "#F59E0B";
    const yLbl1 = dc.yLabel || resolveFieldLabel(yField, dc, opts);
    const yLbl2 = dc.yLabel2 || resolveFieldLabel(yField2, dc, opts);
    const xStep = step < 34 ? 2 : 1;
    const maxChars = Math.max(3, Math.floor((step * xStep - 4) / 9));

    // 水平网格与左右双刻度
    ctx.strokeStyle = pal.grid;
    ctx.fillStyle = axisCol;
    ctx.font = '10px "JetBrains Mono", Consolas, monospace';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (ch * i) / 4;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.restore();
      ctx.textAlign = "right";
      ctx.fillText(fmtCompact(max1 * (1 - i / 4)), padL - 5, y + 3);
      ctx.textAlign = "left";
      const rVal = max2 * (1 - i / 4);
      ctx.fillText(rVal >= 100 ? Math.round(rVal).toLocaleString() : rVal.toFixed(1), w - padR + 5, y + 3);
    }
    // 顶部图例（中文优先）
    ctx.font = "10.5px sans-serif";
    ctx.fillStyle = barCol;
    ctx.fillRect(padL, 6, 10, 8);
    ctx.fillStyle = pal.secondary;
    ctx.textAlign = "left";
    ctx.fillText(yLbl1, padL + 14, 14);
    const leg2X = padL + Math.max(96, ctx.measureText(yLbl1).width + 28);
    ctx.fillStyle = lineCol;
    ctx.fillRect(leg2X, 9, 12, 3);
    ctx.fillStyle = pal.secondary;
    ctx.fillText(yLbl2, leg2X + 16, 14);

    // 左轴柱体（主色柔和渐变）
    list.forEach((r, idx) => {
      const cx = padL + step * idx + step / 2;
      const bh = (v1s[idx] / max1) * ch;
      const bx = cx - barW / 2;
      const by = padT + ch - bh;
      const grad = ctx.createLinearGradient(0, by, 0, padT + ch);
      grad.addColorStop(0, idx === hi ? lineCol : barCol);
      grad.addColorStop(1, pal.isScifi ? "rgba(15, 23, 42, 0.22)" : `${barCol}55`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(bx, by, barW, Math.max(2, bh), [3, 3, 0, 0]);
      ctx.fill();
      if (idx % xStep === 0 || idx === list.length - 1) {
        ctx.fillStyle = axisCol;
        ctx.font = "10px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(shortenAxisLabel(r[xField], maxChars), cx, h - 9);
      }
    });

    // 右轴折线（协调辅色）
    ctx.beginPath();
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2;
    list.forEach((_, idx) => {
      const cx = padL + step * idx + step / 2;
      const py = padT + ch - (v2s[idx] / max2) * ch;
      if (idx === 0) ctx.moveTo(cx, py);
      else ctx.lineTo(cx, py);
    });
    ctx.stroke();
    list.forEach((_, idx) => {
      const cx = padL + step * idx + step / 2;
      const py = padT + ch - (v2s[idx] / max2) * ch;
      ctx.beginPath();
      ctx.arc(cx, py, idx === hi ? 4.5 : 2.8, 0, Math.PI * 2);
      ctx.fillStyle = lineCol;
      ctx.fill();
    });
  };
  draw(-1);
  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const idx = Math.floor((mx - padL) / step);
    if (idx >= 0 && idx < list.length) {
      draw(idx);
      const row = list[idx];
      const tipHtml =
        `<div class="ct-head">${_escW(row[xField] ?? "")}</div>` +
        `<div class="ct-row"><span class="ct-lbl">${_escW(yField)}</span><span class="ct-val">${v1s[idx].toLocaleString()}</span></div>` +
        `<div class="ct-row"><span class="ct-lbl">${_escW(yField2)}</span><span class="ct-val">${v2s[idx].toLocaleString()}</span></div>`;
      positionTooltip(tip, mx, 30, w, h, tipHtml);
    } else {
      tip.style.display = "none";
      draw(-1);
    }
  });
  canvas.addEventListener("mouseleave", () => { tip.style.display = "none"; draw(-1); });
  canvas.addEventListener("click", (e) => {
    if (!opts || !opts.onLinkClick) return;
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * w;
    const idx = Math.floor((mx - padL) / step);
    if (idx >= 0 && idx < list.length) opts.onLinkClick(widget, String(list[idx][xField] ?? ""));
  });
}

/* ==================== 10.6 指标轮播卡片（carousel_card） ==================== */
function renderCarouselCard(container, widget, rows, pal) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const list = (rows || []).slice(0, 12);
  if (!list.length) {
    container.innerHTML = `<div class="empty-cell">—</div>`;
    return;
  }
  const fields = Object.keys(list[0] || {});
  const xField = dc.xField || fields[0] || "";
  const yField = dc.yField || dc.valueField || fields[1] || fields[0] || "";
  const yField2 = dc.yField2 || fields[2] || "";
  let cur = 0;

  const paint = () => {
    const row = list[cur] || {};
    const v1 = toNum(row[yField]);
    const v2 = yField2 && row[yField2] !== undefined ? row[yField2] : "";
    container.innerHTML = `
      <div class="carousel-card-box">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:12px;font-weight:600;color:${pal.text};">${String(row[xField] ?? "—").replace(/</g, "&lt;")}</span>
          <span class="mono" style="font-size:11px;color:${pal.muted};">${cur + 1}/${list.length}</span>
        </div>
        <div class="mono" style="font-size:26px;font-weight:700;color:${pal.series[0]};letter-spacing:-0.5px;">
          ${Number.isFinite(v1) ? v1.toLocaleString() : String(row[yField] ?? "—")}
          <span style="font-size:12px;font-weight:500;color:${pal.muted};">${st.unit || ""}</span>
        </div>
        ${v2 !== "" ? `<div style="font-size:11.5px;color:${pal.muted};">${yField2}: <b class="mono" style="color:${pal.text};">${v2}</b></div>` : ""}
        <div class="carousel-dots">
          ${list.map((_, i) => `<span class="carousel-dot ${i === cur ? "active" : ""}" data-ci="${i}"></span>`).join("")}
        </div>
      </div>`;
    container.querySelectorAll(".carousel-dot").forEach((dot) => {
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        cur = Number(dot.dataset.ci);
        paint();
      });
    });
  };
  paint();
  if (container._carouselTimer) clearInterval(container._carouselTimer);
  if (list.length > 1) {
    container._carouselTimer = setInterval(() => {
      if (!document.body.contains(container)) { clearInterval(container._carouselTimer); return; }
      cur = (cur + 1) % list.length;
      paint();
    }, 3500);
  }
}

/* ==================== 11. 多指标进度排行条（新增） ==================== */
function renderProgressList(container, widget, rows, pal, opts) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const xField = dc.xField || "dept";
  const yField = dc.yField || "rate";
  const maxVal = toNum(st.max) || Math.max(...rows.map((r) => toNum(r[yField])), 100);
  const clickable = Boolean(opts && opts.onLinkClick);

  const barGrad = `linear-gradient(90deg, ${pal.accent}, ${pal.accent2 || pal.series[1] || pal.accent})`;
  container.innerHTML = `<div style="flex:1;overflow-y:auto;display:flex;flex-direction:column;justify-content:flex-start;gap:7px;padding:6px 8px;">
    ${rows
      .slice(0, 7)
      .map((r, i) => {
        const val = toNum(r[yField]);
        const pct = Math.max(2, Math.min(100, (val / maxVal) * 100));
        const rankCol = i === 0 ? (pal.accent2 || pal.accent) : i < 3 ? pal.accent : pal.secondary;
        const lbl = String(r[xField] ?? "");
        return `
          <div class="prog-item" data-pval="${lbl.replace(/"/g, "&quot;")}" style="display:flex;flex-direction:column;gap:3px;flex-shrink:0;${clickable ? "cursor:pointer;" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:11.5px;">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong class="mono" style="color:${rankCol};margin-right:5px;">#${i + 1}</strong>${lbl}</span>
              <span class="mono" style="font-weight:600;color:var(--text-primary);flex-shrink:0;">${val.toLocaleString()}${st.unit || ""}</span>
            </div>
            <div style="height:6px;background:var(--bg-subtle);border-radius:3px;overflow:hidden;">
              <div style="height:100%;width:${pct.toFixed(1)}%;background:${barGrad};opacity:${i < 3 ? "0.95" : "0.72"};border-radius:3px;"></div>
            </div>
          </div>
        `;
      })
      .join("")}
  </div>`;
  if (clickable) {
    container.querySelectorAll(".prog-item").forEach((el) => {
      el.addEventListener("click", () => opts.onLinkClick(widget, el.dataset.pval));
    });
  }
}

/* ==================== 12. KPI 数字翻牌器（支持 standard / glow_card / gold_badge / industrial_tile / weather_card） ==================== */
function renderKpiCard(container, widget, rows, pal, opts = {}) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const hasRows = Array.isArray(rows) && rows.length > 0;
  const targetVal = hasRows
    ? aggregate(rows, dc.valueField || "revenue", st.agg || "sum")
    : (st.demoValue !== undefined && st.demoValue !== null ? toNum(st.demoValue) : 0);
  const accent = st.color || st.accent || pal.accent || "#38BDF8";
  const trend = st.trend || "";
  const variant = st.variant || "standard";
  const valId = `kv_${widget.id}_${Math.random().toString(36).slice(2, 6)}`;
  const canEditKpi = Boolean(widget.editConfig?.enabled && opts?.interactive !== false && dc.datasetCode && rows.length && typeof opts?.onRequestWriteback === "function");

  const cardW = container.clientWidth || widget.w || 300;
  const isCompact = cardW < 190;
  const numSize = isCompact ? "19px" : "25px";
  const unitSize = isCompact ? "10.5px" : "11.5px";
  const padX = isCompact ? "8px" : "12px";

  if (variant === "gold_badge" || variant === "industrial_tile" || variant === "glow_card" || variant === "weather_card") {
    const col = variant === "gold_badge" ? (st.color || "#E8B86D") : variant === "industrial_tile" ? (st.color || "#2DD4BF") : accent;
    const iconSvg = variant === "weather_card"
      ? '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="10" r="4"/><path d="M7 18h10a3.5 3.5 0 0 0 0-7h-.4A5 5 0 1 0 7 18z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 18h16"/><rect x="6" y="10" width="3" height="8" rx="0.8"/><rect x="11" y="6" width="3" height="12" rx="0.8"/><rect x="16" y="12" width="3" height="6" rx="0.8"/></svg>';
    container.innerHTML = `
      <div class="bi-kpi-pro is-${variant} ${canEditKpi ? "is-cell-editable" : ""}" style="--kpi-c:${col};">
        <div class="bi-kpi-ico">${iconSvg}</div>
        <div class="bi-kpi-body">
          <div class="bi-kpi-val mono">
            <span id="${valId}">${fmtCompact(targetVal)}</span>
            <small>${_escCtrlHtml(st.unit || "")}</small>
          </div>
          <div class="bi-kpi-meta">
            <span>${_escCtrlHtml(st.subLabel || (st.agg || "sum").toUpperCase())}</span>
            ${trend ? `<span class="badge badge-ok mono">${_escCtrlHtml(trend)}</span>` : ""}
          </div>
        </div>
      </div>`;
  } else {
    container.innerHTML = `
      <div class="${canEditKpi ? "is-cell-editable" : ""}" style="flex:1;display:flex;align-items:center;justify-content:space-between;padding:0 ${padX};border-left:3px solid ${accent};overflow:hidden;">
        <div class="mono" style="font-size:${numSize};font-weight:700;color:var(--text-primary);line-height:1.15;letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
          <span id="${valId}">${fmtCompact(targetVal)}</span>
          <span style="font-size:${unitSize};font-weight:500;color:var(--text-tertiary);margin-left:3px;">${st.unit || ""}</span>
        </div>
        ${
          isCompact
            ? (trend ? `<span class="badge badge-ok mono" style="font-size:10px;">${trend}</span>` : "")
            : `<div style="display:flex;flex-direction:column;align-items:flex-end;gap:3px;flex-shrink:0;">
                <span class="mono" style="font-size:10px;color:var(--text-tertiary);letter-spacing:0.06em;opacity:0.75;">${(st.agg || "sum").toUpperCase()}</span>
                ${trend ? `<span class="badge badge-ok mono">${trend}</span>` : ""}
              </div>`
        }
      </div>
    `;
  }

  // 轻量数字翻牌过渡
  const el = container.querySelector(`#${valId}`);
  if (el && targetVal !== 0) {
    let frame = 0;
    const totalFrames = 14;
    const step = () => {
      frame++;
      const ratio = 1 - Math.pow(1 - frame / totalFrames, 3);
      el.textContent = fmtCompact(targetVal * ratio);
      if (frame < totalFrames) requestAnimationFrame(step);
      else el.textContent = fmtCompact(targetVal);
    };
    requestAnimationFrame(step);
  }
  if (canEditKpi) {
    container.firstElementChild?.addEventListener("dblclick", () => {
      const fld = dc.valueField || Object.keys(rows[0])[0];
      opts.onRequestWriteback({ widget, field: fld, oldValue: rows[0][fld], row: rows[0], rowIndex: 0, pkField: widget.editConfig?.pkField || "" });
    });
  }
}

/* ==================== 13. 自动滚屏数据表格 ==================== */
function renderTableWidget(container, widget, rows, opts = {}) {
  if (container._timerId) {
    clearInterval(container._timerId);
    container._timerId = null;
  }
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const maxRows = st.maxRows || 12;
  const cols = dc.columns && dc.columns.length ? dc.columns : rows.length ? Object.keys(rows[0]).slice(0, 6) : [];

  if (!cols.length) {
    container.innerHTML = '<div style="margin:auto;color:var(--text-tertiary);">—</div>';
    return;
  }

  const ec = widget.editConfig || {};
  const canEditTable = Boolean(ec.enabled && opts?.interactive !== false && typeof opts?.onRequestWriteback === "function");
  const editCols = Array.isArray(ec.editableFields) ? new Set(ec.editableFields.map(String)) : null;
  const editKeys = Array.isArray(ec.editableKeys) ? new Set(ec.editableKeys.map(String)) : null;
  const pkCol = ec.pkField || (cols.includes("id") ? "id" : cols[0]);
  const isCellEditable = (row, colKey) => {
    if (!canEditTable) return false;
    if (colKey === pkCol && ec.scope === "all") return false;
    if (ec.scope === "columns") return Boolean(editCols && editCols.has(colKey));
    if (ec.scope === "elements") {
      const rk = String(row?.[pkCol] ?? "");
      const keyHit = !editKeys || !editKeys.size || editKeys.has(rk);
      const colHit = !editCols || !editCols.size || editCols.has(colKey);
      return keyHit && colHit;
    }
    return true;
  };

  const headHtml = cols.map((c) => {
    const lbl = resolveFieldLabel(c, dc, opts);
    return `<th title="${lbl}">${lbl}</th>`;
  }).join("");
  const slicedRows = rows.slice(0, maxRows);
  // v23.0 富状态监控表单元格渲染器（渐变进度条 bar / 迷你圆环 ring / 状态灯珠 status / 涨跌徽章 delta）
  const cellRenderers = st.cellRenderers && typeof st.cellRenderers === "object" ? st.cellRenderers : {};
  const richAuto = Boolean(st.richCells);
  const colMaxMap = {};
  cols.forEach((c) => {
    const nums = slicedRows.map((r) => toNum(r[c])).filter((n) => Number.isFinite(n));
    colMaxMap[c] = nums.length ? Math.max(1, ...nums) : 100;
  });
  const resolveCellMode = (c) => {
    if (cellRenderers[c]) return cellRenderers[c];
    if (!richAuto) return "";
    const low = String(c).toLowerCase();
    if (/rate|pct|ratio|percent|margin|progress|achieve|pass|yield|share/.test(low)) return "bar";
    if (/yoy|mom|delta|growth|change/.test(low)) return "delta";
    if (/status|state|health|alarm|level/.test(low)) return "status";
    return "";
  };
  const accentBar = st.color || st.accentColor || "#38BDF8";

  const bodyHtml = slicedRows
    .map(
      (r, ri) =>
        `<tr data-ri="${ri}">${cols
          .map((c) => {
            const v = r[c] ?? "";
            const isNum = typeof v === "number";
            const editable = isCellEditable(r, c);
            const mode = resolveCellMode(c);
            let inner = _escCtrlHtml(v);
            if (mode === "bar" && (isNum || (!Number.isNaN(Number(v)) && v !== ""))) {
              const nv = toNum(v);
              const denom = colMaxMap[c] <= 1.05 ? 1 : colMaxMap[c] <= 105 ? 100 : colMaxMap[c];
              const pct = Math.max(2, Math.min(100, (nv / Math.max(1e-6, denom)) * 100));
              const disp = colMaxMap[c] <= 1.05 ? `${(nv * 100).toFixed(1)}%` : (colMaxMap[c] <= 105 ? `${nv.toFixed(1)}%` : fmtCompact(nv));
              inner = `<div class="bi-tcell-bar"><div class="bi-tcell-track"><i style="width:${pct.toFixed(1)}%;background:linear-gradient(90deg,${accentBar}66,${accentBar});"></i></div><span class="mono">${disp}</span></div>`;
            } else if (mode === "ring" && (isNum || (!Number.isNaN(Number(v)) && v !== ""))) {
              const nv = toNum(v);
              const denom = colMaxMap[c] <= 1.05 ? 1 : colMaxMap[c] <= 105 ? 100 : colMaxMap[c];
              const pct = Math.max(0, Math.min(100, (nv / Math.max(1e-6, denom)) * 100));
              const circ = 2 * Math.PI * 8;
              const off = (circ * (1 - pct / 100)).toFixed(1);
              const disp = colMaxMap[c] <= 1.05 ? `${(nv * 100).toFixed(0)}%` : `${nv.toFixed(1)}%`;
              inner = `<div class="bi-tcell-ring"><svg viewBox="0 0 22 22"><circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" stroke-opacity="0.18" stroke-width="2.6"/><circle cx="11" cy="11" r="8" fill="none" stroke="${accentBar}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${off}" transform="rotate(-90 11 11)"/></svg><span class="mono">${disp}</span></div>`;
            } else if (mode === "delta" && (isNum || (!Number.isNaN(Number(v)) && v !== ""))) {
              const nv = toNum(v);
              const cls = nv > 0 ? "badge-ok" : nv < 0 ? "badge-danger" : "";
              inner = `<span class="badge ${cls} mono">${nv > 0 ? "▲ +" : nv < 0 ? "▼ " : ""}${nv.toFixed(1)}%</span>`;
            } else if (v === "告警" || v === "严重" || v === "故障") {
              inner = `<span class="badge badge-danger"><i class="bi-tcell-dot is-err"></i>${_escCtrlHtml(v)}</span>`;
            } else if (v === "预警" || v === "异常" || v === "注意" || v === "繁忙") {
              inner = `<span class="badge badge-warn"><i class="bi-tcell-dot is-warn"></i>${_escCtrlHtml(v)}</span>`;
            } else if (v === "正常" || v === "畅通" || v === "已回款" || v === "优良") {
              inner = `<span class="badge badge-ok"><i class="bi-tcell-dot is-ok"></i>${_escCtrlHtml(v)}</span>`;
            }
            return `<td class="${isNum ? "num mono" : ""} ${editable ? "is-cell-editable" : ""}" data-ri="${ri}" data-ck="${String(c).replace(/"/g, "&quot;")}" ${editable ? 'data-editable="1"' : ""} title="${String(v).replace(/"/g, "&quot;")}">${inner}</td>`;
          })
          .join("")}</tr>`
    )
    .join("");

  container.innerHTML = `
    ${canEditTable ? `<div class="tbl-edit-tools">
      <button type="button" class="btn btn-xs" data-te-act="paste" title="从 Excel 粘贴多行多列数据批量回写">📋 粘贴回写</button>
      ${typeof opts?.onRequestInsertRow === "function" ? `<button type="button" class="btn btn-xs btn-primary" data-te-act="insert" title="新增一条数据库记录">＋ 新增行</button>` : ""}
    </div>` : ""}
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr>${headHtml}</tr></thead>
        <tbody>${bodyHtml || `<tr><td colspan="${cols.length}" class="empty-cell">—</td></tr>`}</tbody>
      </table>
    </div>
  `;

  if (canEditTable) {
    container.querySelector('[data-te-act="insert"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      opts.onRequestInsertRow?.({ widget, columns: cols, pkField: ec.pkField || pkCol });
    });
    container.querySelector('[data-te-act="paste"]')?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      document.getElementById("tblPasteOverlay")?.remove();
      const ov = document.createElement("div");
      ov.id = "tblPasteOverlay";
      ov.className = "modal-overlay open";
      ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.62);";
      const editableColList = cols.filter((c) => c !== pkCol && (!editCols || !editCols.size || editCols.has(c)));
      ov.innerHTML = `
        <div class="modal-dialog" style="width:480px;max-width:94vw;background:var(--bg-elevated,#fff);border:1px solid var(--border);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.35);">
          <div class="modal-head"><span>📋 批量粘贴回写 (${_escCtrlHtml(pkCol)} + 字段)</span><button type="button" class="btn btn-xs btn-ghost" data-tp-close>✕</button></div>
          <div class="modal-body" style="padding:10px 14px;">
            <div class="prop-grid" style="grid-template-columns:86px 1fr;gap:6px 8px;margin-bottom:8px;">
              <label>目标修改列</label>
              <select class="ctrl-select" id="tpColSel">${editableColList.map((c) => `<option value="${_escCtrlHtml(c)}">${_escCtrlHtml(c)}</option>`).join("")}</select>
            </div>
            <textarea class="ctrl-textarea mono" id="tpRawText" rows="6" placeholder="每行：${_escCtrlHtml(pkCol)}[Tab或逗号]新值&#10;例如：SO-001\t25"></textarea>
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 14px;">
            <button type="button" class="btn btn-xs" data-tp-close>取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="tpNextDiff">预览 Diff 并回写</button>
          </div>
        </div>
      `;
      document.body.appendChild(ov);
      ov.querySelectorAll("[data-tp-close]").forEach((b) => b.addEventListener("click", () => ov.remove()));
      ov.querySelector("#tpNextDiff")?.addEventListener("click", () => {
        const targetCol = ov.querySelector("#tpColSel")?.value || editableColList[0];
        const lines = (ov.querySelector("#tpRawText")?.value || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const rowByPk = new Map(slicedRows.map((r) => [String(r[pkCol] ?? ""), r]));
        const changes = [];
        lines.forEach((line, idx) => {
          const parts = line.includes("\t") ? line.split("\t") : line.split(",");
          if (parts.length < 2) return;
          const pkV = parts[0].trim();
          const rawNew = parts[1].trim();
          const matched = rowByPk.get(pkV) || { [pkCol]: pkV };
          const oldV = matched[targetCol] ?? "";
          const newV = typeof oldV === "number" && !Number.isNaN(Number(rawNew)) ? Number(rawNew) : rawNew;
          changes.push({ rowIndex: idx, xLabel: pkV, row: matched, field: targetCol, oldValue: oldV, newValue: newV });
        });
        ov.remove();
        if (changes.length && typeof opts?.onRequestBatchWriteback === "function") {
          opts.onRequestBatchWriteback({ widget, field: targetCol, xField: pkCol, pkField: ec.pkField || pkCol, changes });
        }
      });
    });
  }

  if ((typeof opts?.onSignal === "function" || canEditTable) && opts?.interactive !== false) {
    const tbodyEl = container.querySelector("tbody");
    tbodyEl?.addEventListener("click", (ev) => {
      const td = ev.target.closest("td[data-ri][data-ck]");
      if (!td) return;
      const ri = Number(td.dataset.ri);
      const ck = td.dataset.ck;
      const row = slicedRows[ri] || {};
      const val = row[ck] ?? "";
      tbodyEl.querySelectorAll("td.is-cell-sel").forEach((n) => n.classList.remove("is-cell-sel"));
      td.classList.add("is-cell-sel");
      opts.onSignal?.(widget, "onCellClick", { rowIndex: ri, colKey: ck, value: val, label: String(val), row });
      opts.onSignal?.(widget, "onRowClick", { rowIndex: ri, colKey: ck, value: val, label: String(val), row });
    });
    tbodyEl?.addEventListener("dblclick", (ev) => {
      const td = ev.target.closest("td[data-ri][data-ck]");
      if (!td) return;
      const ri = Number(td.dataset.ri);
      const ck = td.dataset.ck;
      const row = slicedRows[ri] || {};
      const val = row[ck] ?? "";
      opts.onSignal?.(widget, "onCellDblClick", { rowIndex: ri, colKey: ck, value: val, label: String(val), row });
      opts.onSignal?.(widget, "onRowDblClick", { rowIndex: ri, colKey: ck, value: val, label: String(val), row });
      if (td.dataset.editable === "1" && typeof opts?.onRequestWriteback === "function") {
        opts.onRequestWriteback({
          widget,
          field: ck,
          oldValue: val,
          row,
          rowIndex: ri,
          pkField: ec.pkField || pkCol,
        });
      }
    });
  }

  if (st.autoScroll) {
    const wrap = container.querySelector(".table-wrap");
    let paused = false;
    wrap.addEventListener("mouseenter", () => (paused = true));
    wrap.addEventListener("mouseleave", () => (paused = false));
    container._timerId = setInterval(() => {
      if (!container.isConnected) {
        clearInterval(container._timerId);
        container._timerId = null;
        return;
      }
      if (paused || wrap.scrollHeight <= wrap.clientHeight + 4) return;
      if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 2) wrap.scrollTop = 0;
      else wrap.scrollTop += 1;
    }, 65);
  }
}

/* ==================== 14-17. 标题栏 / 实时时钟 / 跑马灯 / 联动筛选器 ==================== */
function _escW(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderTitleWidget(container, widget) {
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const text = dc.text || st.text || widget.title || "";
  container.innerHTML = `<div style="flex:1;display:flex;align-items:center;justify-content:${
    st.align === "left" ? "flex-start" : st.align === "right" ? "flex-end" : "center"
  };font-size:${Number(st.fontSize) || 17}px;font-weight:700;letter-spacing:0.03em;padding:0 10px;">${_escW(text)}</div>`;
}

function renderClockWidget(container) {
  if (container._timerId) clearInterval(container._timerId);
  const el = document.createElement("div");
  el.className = "mono";
  el.style.cssText = "flex:1;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:var(--accent);";
  const tick = () => {
    if (!container.isConnected) {
      clearInterval(container._timerId);
      container._timerId = null;
      return;
    }
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    el.textContent = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  tick();
  container.innerHTML = "";
  container.appendChild(el);
  container._timerId = setInterval(tick, 1000);
}

function renderMarqueeWidget(container, widget) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const text = dc.text || st.text || widget.title || "Report Live";
  container.innerHTML = `<div style="flex:1;display:flex;align-items:center;overflow:hidden;padding:0 8px;color:var(--accent);font-size:12.5px;font-weight:600;"><span class="marquee-track">${_escW(text)}</span></div>`;
}

function renderFilterWidget(container, widget, opts) {
  const dc = widget.dataConfig || {};
  const paramName = dc.paramName || "region";
  const options = Array.isArray(dc.options) ? dc.options : ["", "华东", "华北", "华南", "西南"];
  const current = (opts && opts.linkParams && opts.linkParams[paramName]) || "";

  container.innerHTML = `
    <div style="flex:1;display:flex;align-items:center;gap:6px;padding:0 6px;">
      <span style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;">${_escW(widget.title || paramName)}</span>
      <select class="ctrl-select" style="flex:1;height:24px;">
        ${options.map((o) => `<option value="${_escW(o)}" ${String(o) === String(current) ? "selected" : ""}>${o === "" ? "全部" : _escW(o)}</option>`).join("")}
      </select>
    </div>
  `;
  const sel = container.querySelector("select");
  sel.addEventListener("mousedown", (e) => e.stopPropagation());
  sel.addEventListener("change", () => {
    if (opts && opts.onLinkClick) opts.onLinkClick(widget, sel.value);
  });
}

/** 将组件容器内的 Canvas 一键导出为高清 PNG 图片 */
export function exportWidgetCanvasPng(container, filename = "chart.png") {
  const canvas = container && container.querySelector("canvas");
  if (!canvas) return false;
  const url = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/** 将整个 大屏画布合成离线高清 PNG 一键导出（支持背景色、水印、卡片、Canvas 图表与文本 KPI） */
export function exportDashboardCanvasPng(canvasRootEl, filename = "dashboard.png") {
  if (!canvasRootEl) return false;
  const rect = canvasRootEl.getBoundingClientRect();
  const w = Math.max(Math.round(rect.width), 800);
  const h = Math.max(Math.round(rect.height), 480);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const out = document.createElement("canvas");
  out.width = w * dpr;
  out.height = h * dpr;
  const ctx = out.getContext("2d");
  ctx.scale(dpr, dpr);

  const rootStyle = getComputedStyle(canvasRootEl);
  ctx.fillStyle = rootStyle.backgroundColor && rootStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
    ? rootStyle.backgroundColor
    : readThemePalette().bgCanvas;
  ctx.fillRect(0, 0, w, h);

  const cards = canvasRootEl.querySelectorAll(".bi-widget");
  cards.forEach((card) => {
    const cr = card.getBoundingClientRect();
    const x = cr.left - rect.left;
    const y = cr.top - rect.top;
    const cw = cr.width;
    const ch = cr.height;
    const cs = getComputedStyle(card);
    ctx.save();
    ctx.fillStyle = cs.backgroundColor || "#ffffff";
    ctx.strokeStyle = cs.borderColor || "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, cw, ch, 6);
    ctx.fill();
    ctx.stroke();

    const head = card.querySelector(".bi-widget-head");
    if (head) {
      const hr = head.getBoundingClientRect();
      const titleEl = head.querySelector(".bi-widget-title") || head;
      ctx.fillStyle = getComputedStyle(titleEl).color || "#0f172a";
      ctx.font = "600 12px Inter, 'Microsoft YaHei', sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(titleEl.textContent.trim().slice(0, 48), x + 10, (hr.top - rect.top) + hr.height / 2);
    }

    const innerCanvas = card.querySelector("canvas");
    if (innerCanvas && innerCanvas.width > 0 && innerCanvas.height > 0) {
      const ir = innerCanvas.getBoundingClientRect();
      try {
        ctx.drawImage(innerCanvas, ir.left - rect.left, ir.top - rect.top, ir.width, ir.height);
      } catch (_) {}
    } else {
      const body = card.querySelector(".bi-widget-body");
      if (body) {
        const br = body.getBoundingClientRect();
        const txt = (body.innerText || "").trim().split(/\n+/).slice(0, 4);
        ctx.fillStyle = getComputedStyle(body).color || "#0f172a";
        ctx.font = "600 14px Inter, 'Microsoft YaHei', sans-serif";
        ctx.textBaseline = "top";
        txt.forEach((line, i) => {
          ctx.fillText(line.slice(0, 56), (br.left - rect.left) + 10, (br.top - rect.top) + 10 + i * 22);
        });
      }
    }
    ctx.restore();
  });

  const wmText = canvasRootEl.dataset.watermark || "";
  if (wmText) {
    ctx.save();
    ctx.fillStyle = "rgba(148, 163, 184, 0.16)";
    ctx.font = "600 16px Inter, 'Microsoft YaHei', sans-serif";
    for (let wy = 60; wy < h; wy += 160) {
      for (let wx = 40; wx < w; wx += 260) {
        ctx.save();
        ctx.translate(wx, wy);
        ctx.rotate(-Math.PI / 8);
        ctx.fillText(wmText, 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  const url = out.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/** 将报表运行预览纸面（表格 + 内嵌/浮层图表 Canvas）合成离线高清 PNG 一键导出 */
export function exportReportPaperPng(paperEl, filename = "report.png") {
  if (!paperEl) return false;
  const rect = paperEl.getBoundingClientRect();
  const w = Math.max(Math.round(rect.width), 600);
  const h = Math.max(Math.round(rect.height), 320);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const out = document.createElement("canvas");
  out.width = w * dpr;
  out.height = h * dpr;
  const ctx = out.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, w, h);

  // 1. 绘制表格单元格（底色、边框、文字）
  paperEl.querySelectorAll("table.rendered-report td").forEach((td) => {
    const tr = td.getBoundingClientRect();
    const x = tr.left - rect.left;
    const y = tr.top - rect.top;
    const cw = tr.width;
    const ch = tr.height;
    const cs = getComputedStyle(td);
    if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)") {
      ctx.fillStyle = cs.backgroundColor;
      ctx.fillRect(x, y, cw, ch);
    }
    if (parseFloat(cs.borderWidth) > 0) {
      ctx.strokeStyle = cs.borderColor || "#CBD5E1";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
    }
    if (!td.classList.contains("has-cell-widget")) {
      const txt = (td.innerText || "").trim();
      if (txt) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 2, y + 1, cw - 4, ch - 2);
        ctx.clip();
        ctx.fillStyle = cs.color || "#0F172A";
        ctx.font = `${cs.fontWeight || "400"} ${cs.fontSize || "12px"} ${cs.fontFamily || "sans-serif"}`;
        ctx.textBaseline = "middle";
        const align = cs.textAlign === "center" ? "center" : cs.textAlign === "right" ? "right" : "left";
        ctx.textAlign = align;
        const tx = align === "center" ? x + cw / 2 : align === "right" ? x + cw - 6 : x + 6;
        ctx.fillText(txt, tx, y + ch / 2);
        ctx.restore();
      }
    }
  });

  // 2. 叠加全部图表 Canvas（含单元格内嵌与浮层图表）
  paperEl.querySelectorAll("canvas").forEach((cv) => {
    if (!cv.width || !cv.height) return;
    const cr = cv.getBoundingClientRect();
    try {
      ctx.drawImage(cv, cr.left - rect.left, cr.top - rect.top, cr.width, cr.height);
    } catch (_) {}
  });

  const a = document.createElement("a");
  a.href = out.toDataURL("image/png");
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/* ==================== 15. 图片 / Iframe / 多状态指示灯组件 ==================== */
/** 异步测量图片自然像素尺寸（兼容 DataURL、站内相对路径与云端 URL） */
export function measureImageUrl(url) {
  return new Promise((resolve) => {
    const u = String(url || "").trim();
    if (!u || typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight } : null);
    };
    img.onerror = () => resolve(null);
    img.src = u;
  });
}

/** 按自然尺寸 + 裁剪比例 + 旋转角度 + 缩放倍率，精确计算组件目标宽高（先基准适配 bounds 再乘 scale，杜绝高清图缩小弹回） */
export function computeEffectiveImageBox(natW, natH, style = {}, bounds = {}) {
  const nw = Math.max(1, Number(natW || style?.naturalWidth || 240));
  const nh = Math.max(1, Number(natH || style?.naturalHeight || 160));
  const cT = Math.max(0, Math.min(45, Number(style?.cropTop || 0)));
  const cR = Math.max(0, Math.min(45, Number(style?.cropRight || 0)));
  const cB = Math.max(0, Math.min(45, Number(style?.cropBottom || 0)));
  const cL = Math.max(0, Math.min(45, Number(style?.cropLeft || 0)));
  const scale = Math.max(0.15, Math.min(4, Number(style?.scale ?? 1) || 1));
  const rotate = Number(style?.rotate || 0);

  const rad = (Math.abs(rotate % 180) * Math.PI) / 180;
  const minW = Number(bounds.minW ?? 40);
  const minH = Number(bounds.minH ?? 32);
  const maxW = Number(bounds.maxW ?? 720);
  const maxH = Number(bounds.maxH ?? 540);
  // 先基于未裁剪自然图在当前旋转角下的包围盒计算基准适配系数（scale=1 时刚好贴合 bounds；当 maxW===maxH 时 90° 旋转零缩水）
  const rotNatW = Math.abs(nw * Math.cos(rad)) + Math.abs(nh * Math.sin(rad));
  const rotNatH = Math.abs(nw * Math.sin(rad)) + Math.abs(nh * Math.cos(rad));
  const baseK = Math.min(1, maxW / Math.max(1, rotNatW), maxH / Math.max(1, rotNatH));

  const visW = Math.max(0.1, (100 - cL - cR) / 100) * nw;
  const visH = Math.max(0.1, (100 - cT - cB) / 100) * nh;
  const rotVisW = Math.abs(visW * Math.cos(rad)) + Math.abs(visH * Math.sin(rad));
  const rotVisH = Math.abs(visW * Math.sin(rad)) + Math.abs(visH * Math.cos(rad));

  let rawW = rotVisW * baseK * scale;
  let rawH = rotVisH * baseK * scale;
  const maxExpandW = Number(bounds.maxExpandW ?? Math.max(maxW * 2, 1600));
  const maxExpandH = Number(bounds.maxExpandH ?? Math.max(maxH * 2, 1200));
  if (rawW > maxExpandW || rawH > maxExpandH) {
    const k = Math.min(maxExpandW / rawW, maxExpandH / rawH);
    rawW *= k;
    rawH *= k;
  }
  return {
    w: Math.max(minW, Math.round(rawW)),
    h: Math.max(minH, Math.round(rawH)),
  };
}

/** 由外部原生手柄调出的目标宽高反算等价的 w.style.scale，保持原生手柄缩放与原地裁剪/旋转严格同步 */
export function deriveImageScaleFromBox(natW, natH, style = {}, targetW = 0, targetH = 0, bounds = {}) {
  const nw = Math.max(1, Number(natW || style?.naturalWidth || 240));
  const nh = Math.max(1, Number(natH || style?.naturalHeight || 160));
  const tw = Number(targetW || 0);
  const th = Number(targetH || 0);
  if (tw <= 0 || th <= 0) return Math.max(0.15, Math.min(4, Number(style?.scale ?? 1) || 1));
  const base = computeEffectiveImageBox(nw, nh, { ...(style || {}), scale: 1 }, bounds);
  const rx = tw / Math.max(1, base.w);
  const ry = th / Math.max(1, base.h);
  const est = Math.sqrt(Math.max(0.01, rx * ry));
  return Math.max(0.15, Math.min(4, Math.round(est * 1000) / 1000));
}

function renderImageWidget(container, widget) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const url = String(dc.url || st.url || "").trim();
  const fit = st.fit || "contain";
  if (!url) {
    container.innerHTML = `<div style="margin:auto;color:var(--text-tertiary);font-size:12px;">未配置图片</div>`;
    return;
  }
  const scale = Math.max(0.2, Math.min(4, Number(st.scale ?? 1) || 1));
  const rotate = Number(st.rotate || 0);
  const flipX = st.flipX ? -1 : 1;
  const flipY = st.flipY ? -1 : 1;
  const offX = Number(st.offsetX || 0);
  const offY = Number(st.offsetY || 0);
  const cT = Math.max(0, Math.min(45, Number(st.cropTop || 0)));
  const cR = Math.max(0, Math.min(45, Number(st.cropRight || 0)));
  const cB = Math.max(0, Math.min(45, Number(st.cropBottom || 0)));
  const cL = Math.max(0, Math.min(45, Number(st.cropLeft || 0)));
  const rad = Math.max(0, Math.min(120, Number(st.borderRadius ?? 4)));
  const hasCrop = cT > 0 || cR > 0 || cB > 0 || cL > 0;
  const autoSized = Boolean(st.autoSized);

  if (autoSized) {
    // 外框已按 crop + scale + rotate 精准同步尺寸：此处零黑边铺满，避免双重 scale 与旋转后被 object-fit:contain 缩水
    const fx = Math.max(0.1, (100 - cL - cR) / 100);
    const fy = Math.max(0.1, (100 - cT - cB) / 100);
    const imgW = +(100 / fx).toFixed(3);
    const imgH = +(100 / fy).toFixed(3);
    const imgL = +(-cL / fx).toFixed(3);
    const imgT = +(-cT / fy).toFixed(3);
    const natW = Number(st.naturalWidth || 0);
    const natH = Number(st.naturalHeight || 0);
    const rotMod = Math.abs(rotate % 180);

    if (natW > 0 && natH > 0 && rotMod > 0.01) {
      // 关键几何保真：按旋转前可视尺寸与旋转后包围盒之比构造内部居中旋转盒，旋转 90°/270° 或任意角均严丝合缝铺满容器，绝不变小
      const visW = natW * fx;
      const visH = natH * fy;
      const radA = (rotMod * Math.PI) / 180;
      const rotW = Math.abs(visW * Math.cos(radA)) + Math.abs(visH * Math.sin(radA));
      const rotH = Math.abs(visW * Math.sin(radA)) + Math.abs(visH * Math.cos(radA));
      const innerW = +((visW / Math.max(1, rotW)) * 100).toFixed(3);
      const innerH = +((visH / Math.max(1, rotH)) * 100).toFixed(3);
      const txList = ["translate(-50%, -50%)"];
      if (offX || offY) txList.push(`translate(${offX}%, ${offY}%)`);
      txList.push(`rotate(${rotate}deg)`);
      if (flipX !== 1 || flipY !== 1) txList.push(`scale(${flipX}, ${flipY})`);
      const boxCss = `position:absolute;left:50%;top:50%;width:${innerW}%;height:${innerH}%;overflow:hidden;border-radius:${rad}px;transform:${txList.join(" ")};transform-origin:center center;`;
      const innerImg = hasCrop
        ? `<img src="${url.replace(/"/g, "&quot;")}" alt="" draggable="false" style="position:absolute;left:${imgL}%;top:${imgT}%;width:${imgW}%;height:${imgH}%;object-fit:fill;display:block;user-select:none;-webkit-user-drag:none;" />`
        : `<img src="${url.replace(/"/g, "&quot;")}" alt="" draggable="false" style="width:100%;height:100%;object-fit:contain;display:block;user-select:none;-webkit-user-drag:none;" />`;
      container.innerHTML = `<div class="bi-img-stage" style="position:relative;width:100%;height:100%;overflow:hidden;border-radius:${rad}px;"><div style="${boxCss}">${innerImg}</div></div>`;
      return;
    }

    const txParts = [];
    if (offX || offY) txParts.push(`translate(${offX}%, ${offY}%)`);
    if (rotate) txParts.push(`rotate(${rotate}deg)`);
    if (flipX !== 1 || flipY !== 1) txParts.push(`scale(${flipX}, ${flipY})`);
    const txCss = txParts.length ? `transform:${txParts.join(" ")};transform-origin:center center;` : "";
    if (hasCrop) {
      container.innerHTML = `<div class="bi-img-stage" style="position:relative;width:100%;height:100%;overflow:hidden;border-radius:${rad}px;"><div style="position:relative;width:100%;height:100%;${txCss}"><img src="${url.replace(/"/g, "&quot;")}" alt="" draggable="false" style="position:absolute;left:${imgL}%;top:${imgT}%;width:${imgW}%;height:${imgH}%;object-fit:fill;display:block;user-select:none;-webkit-user-drag:none;" /></div></div>`;
    } else {
      container.innerHTML = `<div class="bi-img-stage" style="position:relative;width:100%;height:100%;overflow:hidden;border-radius:${rad}px;"><img src="${url.replace(/"/g, "&quot;")}" alt="" draggable="false" style="width:100%;height:100%;object-fit:contain;display:block;user-select:none;-webkit-user-drag:none;${txCss}" /></div>`;
    }
    return;
  }

  const clipCss = hasCrop ? `clip-path:inset(${cT}% ${cR}% ${cB}% ${cL}% round ${rad}px);` : "";
  const txParts = [];
  if (offX || offY) txParts.push(`translate(${offX}%, ${offY}%)`);
  if (rotate) txParts.push(`rotate(${rotate}deg)`);
  if (scale !== 1 || flipX !== 1 || flipY !== 1) txParts.push(`scale(${+(scale * flipX).toFixed(3)}, ${+(scale * flipY).toFixed(3)})`);
  const txCss = txParts.length ? `transform:${txParts.join(" ")};transform-origin:center center;` : "";
  container.innerHTML = `<div class="bi-img-stage" style="position:relative;width:100%;height:100%;overflow:hidden;border-radius:${rad}px;${clipCss}"><img src="${url.replace(/"/g, "&quot;")}" alt="" draggable="false" style="width:100%;height:100%;object-fit:${fit};display:block;user-select:none;-webkit-user-drag:none;${txCss}" /></div>`;
}

/** 三端统一可视化图片编辑弹窗：支持交互式裁剪、放大/缩小（按钮/滑块/滚轮）、旋转（±90°/任意角度）、水平/垂直翻转、平移与一键重置 */
export function openImageTransformModal({ openModal, closeModal, url = "", style = {}, title = "图片裁剪 · 缩放 · 旋转", onApply }) {
  if (!openModal) return;
  const cleanUrl = String(url || "").trim();
  if (!cleanUrl) {
    if (typeof window !== "undefined" && window.alert) {
      // 尽量通过轻量提示，若有外部 toast 由调用方或弹窗提示
    }
  }
  const state = {
    scale: Math.max(0.15, Math.min(4, Number(style?.scale ?? 1) || 1)),
    rotate: Number(style?.rotate || 0),
    flipX: Boolean(style?.flipX),
    flipY: Boolean(style?.flipY),
    offsetX: Number(style?.offsetX || 0),
    offsetY: Number(style?.offsetY || 0),
    cropTop: Math.max(0, Math.min(45, Number(style?.cropTop || 0))),
    cropRight: Math.max(0, Math.min(45, Number(style?.cropRight || 0))),
    cropBottom: Math.max(0, Math.min(45, Number(style?.cropBottom || 0))),
    cropLeft: Math.max(0, Math.min(45, Number(style?.cropLeft || 0))),
    borderRadius: Math.max(0, Math.min(120, Number(style?.borderRadius ?? 4))),
    fit: style?.fit || "contain",
  };

  const bodyHtml = `
    <div style="display:flex;flex-direction:column;gap:8px;min-width:460px;">
      <div id="imgTxStage" style="position:relative;width:100%;height:240px;border:1px solid var(--border-subtle);border-radius:6px;overflow:hidden;background:repeating-conic-gradient(rgba(148,163,184,0.16) 0% 25%, transparent 0% 50%) 50% / 16px 16px;cursor:grab;user-select:none;">
        ${cleanUrl
          ? `<div id="imgTxClip" style="position:absolute;inset:0;overflow:hidden;"><img id="imgTxPreview" src="${cleanUrl.replace(/"/g, "&quot;")}" draggable="false" style="width:100%;height:100%;object-fit:${state.fit};display:block;pointer-events:none;" /></div>`
          : `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:var(--text-tertiary);font-size:12px;">请先配置图片 URL 或从本地加载图片</div>`}
        <div id="imgTxSizeBadge" class="mono" style="position:absolute;top:6px;right:8px;z-index:5;padding:1px 6px;border-radius:4px;font-size:11px;background:rgba(15,23,42,0.72);color:#E2E8F0;pointer-events:none;">—</div>
        <div id="imgTxCropBox" style="position:absolute;border:1.5px dashed #38BDF8;box-shadow:0 0 0 9999px rgba(15,23,42,0.42);pointer-events:none;box-sizing:border-box;">
          <div data-crop-edge="top" style="position:absolute;left:0;right:0;top:-5px;height:10px;cursor:ns-resize;pointer-events:auto;"></div>
          <div data-crop-edge="bottom" style="position:absolute;left:0;right:0;bottom:-5px;height:10px;cursor:ns-resize;pointer-events:auto;"></div>
          <div data-crop-edge="left" style="position:absolute;top:0;bottom:0;left:-5px;width:10px;cursor:ew-resize;pointer-events:auto;"></div>
          <div data-crop-edge="right" style="position:absolute;top:0;bottom:0;right:-5px;width:10px;cursor:ew-resize;pointer-events:auto;"></div>
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-xs" id="btnImgTxZoomOut" title="缩小 10%">− 缩小</button>
        <input type="range" id="imgTxScaleRng" min="20" max="300" step="5" value="${Math.round(state.scale * 100)}" style="flex:1;min-width:90px;" />
        <button type="button" class="btn btn-xs" id="btnImgTxZoomIn" title="放大 10%">+ 放大</button>
        <span class="mono" id="imgTxScaleLbl" style="font-size:11.5px;min-width:42px;text-align:right;">${Math.round(state.scale * 100)}%</span>
        <button type="button" class="btn btn-xs" id="btnImgTxZoom100" title="还原 100%">100%</button>
      </div>

      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <button type="button" class="btn btn-xs" id="btnImgTxRotL">↶ -90°</button>
        <button type="button" class="btn btn-xs" id="btnImgTxRotR">↷ +90°</button>
        <input type="number" class="ctrl-input mono" id="imgTxRotInp" min="-360" max="360" step="5" value="${state.rotate}" style="width:68px;height:24px;font-size:11.5px;" title="旋转角度(°)" />
        <span style="font-size:11px;color:var(--text-tertiary);">°</span>
        <button type="button" class="btn btn-xs ${state.flipX ? "btn-active" : ""}" id="btnImgTxFlipX">⇄ 水平翻转</button>
        <button type="button" class="btn btn-xs ${state.flipY ? "btn-active" : ""}" id="btnImgTxFlipY">⇅ 垂直翻转</button>
        <button type="button" class="btn btn-xs" id="btnImgTxReset" style="margin-left:auto;">↺ 全部重置</button>
      </div>

      <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;align-items:center;">
        <label style="font-size:11px;display:flex;flex-direction:column;gap:2px;">上裁剪%<input type="number" class="ctrl-input mono" id="imgTxCropT" min="0" max="45" value="${state.cropTop}" style="height:24px;font-size:11.5px;" /></label>
        <label style="font-size:11px;display:flex;flex-direction:column;gap:2px;">下裁剪%<input type="number" class="ctrl-input mono" id="imgTxCropB" min="0" max="45" value="${state.cropBottom}" style="height:24px;font-size:11.5px;" /></label>
        <label style="font-size:11px;display:flex;flex-direction:column;gap:2px;">左裁剪%<input type="number" class="ctrl-input mono" id="imgTxCropL" min="0" max="45" value="${state.cropLeft}" style="height:24px;font-size:11.5px;" /></label>
        <label style="font-size:11px;display:flex;flex-direction:column;gap:2px;">右裁剪%<input type="number" class="ctrl-input mono" id="imgTxCropR" min="0" max="45" value="${state.cropRight}" style="height:24px;font-size:11.5px;" /></label>
        <label style="font-size:11px;display:flex;flex-direction:column;gap:2px;">圆角px<input type="number" class="ctrl-input mono" id="imgTxRad" min="0" max="120" value="${state.borderRadius}" style="height:24px;font-size:11.5px;" /></label>
      </div>
    </div>
  `;

  openModal(
    title,
    bodyHtml,
    `<button type="button" class="btn" id="btnImgTxCancel">取消</button><button type="button" class="btn btn-primary" id="btnImgTxApply">✓ 应用</button>`
  );

  const stage = document.getElementById("imgTxStage");
  const clipEl = document.getElementById("imgTxClip");
  const imgEl = document.getElementById("imgTxPreview");
  const cropBox = document.getElementById("imgTxCropBox");
  const scaleRng = document.getElementById("imgTxScaleRng");
  const scaleLbl = document.getElementById("imgTxScaleLbl");
  const rotInp = document.getElementById("imgTxRotInp");
  const flipXBtn = document.getElementById("btnImgTxFlipX");
  const flipYBtn = document.getElementById("btnImgTxFlipY");
  const cTInp = document.getElementById("imgTxCropT");
  const cBInp = document.getElementById("imgTxCropB");
  const cLInp = document.getElementById("imgTxCropL");
  const cRInp = document.getElementById("imgTxCropR");
  const radInp = document.getElementById("imgTxRad");
  const sizeBadge = document.getElementById("imgTxSizeBadge");
  let natW = Number(style?.naturalWidth || 0);
  let natH = Number(style?.naturalHeight || 0);

  const syncView = () => {
    const pct = Math.round(state.scale * 100);
    if (scaleRng) scaleRng.value = String(Math.min(300, Math.max(20, pct)));
    if (scaleLbl) scaleLbl.textContent = `${pct}%`;
    if (rotInp) rotInp.value = String(state.rotate);
    flipXBtn?.classList.toggle("btn-active", state.flipX);
    flipYBtn?.classList.toggle("btn-active", state.flipY);
    if (cTInp) cTInp.value = String(Math.round(state.cropTop));
    if (cBInp) cBInp.value = String(Math.round(state.cropBottom));
    if (cLInp) cLInp.value = String(Math.round(state.cropLeft));
    if (cRInp) cRInp.value = String(Math.round(state.cropRight));
    if (radInp) radInp.value = String(Math.round(state.borderRadius));
    if (sizeBadge && natW > 0 && natH > 0) {
      const eff = computeEffectiveImageBox(natW, natH, state, { minW: 40, minH: 32, maxW: 960, maxH: 640 });
      sizeBadge.textContent = `${eff.w} × ${eff.h} px`;
    }
    if (cropBox) {
      cropBox.style.top = `${state.cropTop}%`;
      cropBox.style.right = `${state.cropRight}%`;
      cropBox.style.bottom = `${state.cropBottom}%`;
      cropBox.style.left = `${state.cropLeft}%`;
      cropBox.style.borderRadius = `${state.borderRadius}px`;
    }
    if (clipEl) {
      clipEl.style.borderRadius = `${state.borderRadius}px`;
      const hasCrop = state.cropTop > 0 || state.cropRight > 0 || state.cropBottom > 0 || state.cropLeft > 0;
      clipEl.style.clipPath = hasCrop ? `inset(${state.cropTop}% ${state.cropRight}% ${state.cropBottom}% ${state.cropLeft}% round ${state.borderRadius}px)` : "";
    }
    if (imgEl) {
      const fx = state.flipX ? -1 : 1;
      const fy = state.flipY ? -1 : 1;
      imgEl.style.transform = `translate(${state.offsetX}%, ${state.offsetY}%) rotate(${state.rotate}deg) scale(${+(state.scale * fx).toFixed(3)}, ${+(state.scale * fy).toFixed(3)})`;
      imgEl.style.transformOrigin = "center center";
    }
  };
  syncView();
  if (imgEl) {
    const captureNat = () => {
      if (imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        natW = imgEl.naturalWidth;
        natH = imgEl.naturalHeight;
        syncView();
      }
    };
    if (imgEl.complete) captureNat();
    else imgEl.addEventListener("load", captureNat, { once: true });
  }

  // 滚轮缩放
  stage?.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const delta = ev.deltaY < 0 ? 0.1 : -0.1;
    state.scale = Math.max(0.15, Math.min(4, Math.round((state.scale + delta) * 100) / 100));
    syncView();
  }, { passive: false });

  // 拖拽裁剪边或平移画面
  stage?.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const edge = ev.target?.dataset?.cropEdge || "";
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ev.preventDefault();
    const sx = ev.clientX;
    const sy = ev.clientY;
    const orig = { ...state };
    const onMove = (mv) => {
      const dxPct = ((mv.clientX - sx) / rect.width) * 100;
      const dyPct = ((mv.clientY - sy) / rect.height) * 100;
      if (edge === "top") state.cropTop = Math.max(0, Math.min(45, Math.round(orig.cropTop + dyPct)));
      else if (edge === "bottom") state.cropBottom = Math.max(0, Math.min(45, Math.round(orig.cropBottom - dyPct)));
      else if (edge === "left") state.cropLeft = Math.max(0, Math.min(45, Math.round(orig.cropLeft + dxPct)));
      else if (edge === "right") state.cropRight = Math.max(0, Math.min(45, Math.round(orig.cropRight - dxPct)));
      else {
        state.offsetX = Math.max(-50, Math.min(50, Math.round(orig.offsetX + dxPct)));
        state.offsetY = Math.max(-50, Math.min(50, Math.round(orig.offsetY + dyPct)));
      }
      syncView();
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  document.getElementById("btnImgTxZoomOut")?.addEventListener("click", () => {
    state.scale = Math.max(0.2, Math.round((state.scale - 0.1) * 100) / 100);
    syncView();
  });
  document.getElementById("btnImgTxZoomIn")?.addEventListener("click", () => {
    state.scale = Math.min(4, Math.round((state.scale + 0.1) * 100) / 100);
    syncView();
  });
  document.getElementById("btnImgTxZoom100")?.addEventListener("click", () => {
    state.scale = 1;
    state.offsetX = 0;
    state.offsetY = 0;
    syncView();
  });
  scaleRng?.addEventListener("input", () => {
    state.scale = Math.max(0.2, Math.min(4, Number(scaleRng.value || 100) / 100));
    syncView();
  });
  document.getElementById("btnImgTxRotL")?.addEventListener("click", () => {
    state.rotate = ((state.rotate - 90) % 360);
    syncView();
  });
  document.getElementById("btnImgTxRotR")?.addEventListener("click", () => {
    state.rotate = ((state.rotate + 90) % 360);
    syncView();
  });
  rotInp?.addEventListener("input", () => {
    state.rotate = Number(rotInp.value || 0) % 360;
    syncView();
  });
  flipXBtn?.addEventListener("click", () => { state.flipX = !state.flipX; syncView(); });
  flipYBtn?.addEventListener("click", () => { state.flipY = !state.flipY; syncView(); });
  [
    [cTInp, "cropTop", 45],
    [cBInp, "cropBottom", 45],
    [cLInp, "cropLeft", 45],
    [cRInp, "cropRight", 45],
    [radInp, "borderRadius", 120],
  ].forEach(([el, k, mx]) => {
    el?.addEventListener("input", () => {
      state[k] = Math.max(0, Math.min(mx, Number(el.value || 0)));
      syncView();
    });
  });
  document.getElementById("btnImgTxReset")?.addEventListener("click", () => {
    Object.assign(state, { scale: 1, rotate: 0, flipX: false, flipY: false, offsetX: 0, offsetY: 0, cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0, borderRadius: 4 });
    syncView();
  });
  document.getElementById("btnImgTxCancel")?.addEventListener("click", () => closeModal?.());
  document.getElementById("btnImgTxApply")?.addEventListener("click", () => {
    closeModal?.();
    onApply?.({
      ...state,
      ...(natW > 0 && natH > 0 ? { naturalWidth: natW, naturalHeight: natH } : {}),
      autoSized: true,
    });
  });
}

let _activeInlineImgGizmoCleanup = null;

/** 主动关闭当前激活的画布原地直操层（拖拽跨格/打开弹窗/删除组件时调用） */
export function dismissInlineImageEditor() {
  if (_activeInlineImgGizmoCleanup) {
    _activeInlineImgGizmoCleanup();
    _activeInlineImgGizmoCleanup = null;
  }
}

/**
 * 三端统一原地所见即所得（WYSIWYG）鼠标直操层：
 * - mode="image"：四角等比缩放、四边实时暗影裁剪、顶部 360° 磁性吸附旋转柄、滚轮缩放、快捷胶囊（↶ ↷ ⇄ ↺ ✓）
 * - mode="box-resize"（allowCrop=false, allowRotate=false）：仅四角自由/等比缩放 + 四边单轴缩放，禁用裁剪与旋转，适用于文档表格/表单单元格普通组件
 */
export function activateInlineImageEditor({
  targetEl,
  getTargetEl,
  mode = "image",
  allowCrop,
  allowRotate,
  url = "",
  style = {},
  zoom = 1,
  minW = 48,
  minH = 36,
  maxW = 680,
  maxH = 560,
  bounds = null,
  defaultBox = { w: 220, h: 160 },
  onCommit,
}) {
  dismissInlineImageEditor();
  const isBoxResize = mode === "box-resize";
  const canCrop = allowCrop !== undefined ? Boolean(allowCrop) : !isBoxResize;
  const canRotate = allowRotate !== undefined ? Boolean(allowRotate) : !isBoxResize;
  const zoomScale = Math.max(0.25, Number(zoom || 1));
  const effBounds = bounds && typeof bounds === "object" ? bounds : { minW, minH, maxW, maxH };

  const resolveEl = () => {
    const el = getTargetEl?.() || targetEl;
    return el && document.body.contains(el) ? el : null;
  };
  const initEl = resolveEl();
  const cleanUrl = String(url || "").trim();
  if (!initEl) return null;
  if (!isBoxResize && !cleanUrl) return null;

  const state = {
    scale: Math.max(0.15, Math.min(4, Number(style?.scale ?? 1) || 1)),
    rotate: Number(style?.rotate || 0),
    flipX: Boolean(style?.flipX),
    flipY: Boolean(style?.flipY),
    offsetX: Number(style?.offsetX || 0),
    offsetY: Number(style?.offsetY || 0),
    cropTop: Math.max(0, Math.min(45, Number(style?.cropTop || 0))),
    cropRight: Math.max(0, Math.min(45, Number(style?.cropRight || 0))),
    cropBottom: Math.max(0, Math.min(45, Number(style?.cropBottom || 0))),
    cropLeft: Math.max(0, Math.min(45, Number(style?.cropLeft || 0))),
    borderRadius: Math.max(0, Math.min(120, Number(style?.borderRadius ?? 4))),
    fit: style?.fit || "contain",
  };
  let natW = Number(style?.naturalWidth || 0);
  let natH = Number(style?.naturalHeight || 0);
  if (!isBoxResize && (!natW || !natH) && cleanUrl) {
    measureImageUrl(cleanUrl).then((m) => {
      if (m) {
        natW = m.naturalWidth;
        natH = m.naturalHeight;
        if (!isInteracting && document.body.contains(gizmo)) anchorToTarget();
      }
    });
  }

  const gizmo = document.createElement("div");
  gizmo.id = "imgInlineGizmo";
  gizmo.className = `img-inline-gizmo${isBoxResize ? " is-box-resize" : ""}`;
  gizmo.dataset.gizmoMode = isBoxResize ? "box-resize" : "image";

  const barBtnsHtml = isBoxResize
    ? `
      <button type="button" data-ig-act="reset" title="重置默认尺寸">↺</button>
      <button type="button" data-ig-act="done" class="is-done" title="完成退出 (Esc)">✓</button>
    `
    : `
      ${canRotate ? `<button type="button" data-ig-act="rotL" title="逆时针旋转 90°">↶</button>
      <button type="button" data-ig-act="rotR" title="顺时针旋转 90°">↷</button>
      <button type="button" data-ig-act="flipX" title="水平翻转">⇄</button>` : ""}
      <button type="button" data-ig-act="reset" title="重置原图大小/裁剪/旋转">↺</button>
      <button type="button" data-ig-act="done" class="is-done" title="完成退出 (Esc)">✓</button>
    `;

  const cropHtml = !isBoxResize && canCrop
    ? `
      <div class="img-gizmo-crop-mask" style="display:none;">
        <div class="img-gizmo-crop-window"></div>
      </div>
      <div class="img-gizmo-crop is-t" data-ig-crop="top" title="按住向下拖动裁剪上边缘"></div>
      <div class="img-gizmo-crop is-b" data-ig-crop="bottom" title="按住向上拖动裁剪下边缘"></div>
      <div class="img-gizmo-crop is-l" data-ig-crop="left" title="按住向右拖动裁剪左边缘"></div>
      <div class="img-gizmo-crop is-r" data-ig-crop="right" title="按住向左拖动裁剪右边缘"></div>
    `
    : "";

  const rotHtml = !isBoxResize && canRotate
    ? `
      <div class="img-gizmo-rot-stem"></div>
      <div class="img-gizmo-rot" data-ig-rot="1" title="按住拖动 360° 旋转（靠近 90° 自动吸附）">↻</div>
    `
    : "";

  const boxEdgeHtml = isBoxResize
    ? `
      <div class="img-gizmo-resize-edge is-t" data-ig-edge="n" title="拖动调整高度"></div>
      <div class="img-gizmo-resize-edge is-b" data-ig-edge="s" title="拖动调整高度"></div>
      <div class="img-gizmo-resize-edge is-l" data-ig-edge="w" title="拖动调整宽度"></div>
      <div class="img-gizmo-resize-edge is-r" data-ig-edge="e" title="拖动调整宽度"></div>
    `
    : "";

  const scaleTip = isBoxResize ? "按住拖动缩放（按住 Shift 等比）" : "按住拖动等比缩放";
  gizmo.innerHTML = `
    ${cropHtml}
    <div class="img-gizmo-hud mono" style="display:none;"></div>
    <div class="img-gizmo-bar" title="${isBoxResize ? "缩放操作" : "原地图片快捷操作"}">
      ${barBtnsHtml}
    </div>
    ${rotHtml}
    <div class="img-gizmo-scale is-nw" data-ig-scale="nw" title="${scaleTip}"></div>
    <div class="img-gizmo-scale is-ne" data-ig-scale="ne" title="${scaleTip}"></div>
    <div class="img-gizmo-scale is-sw" data-ig-scale="sw" title="${scaleTip}"></div>
    <div class="img-gizmo-scale is-se" data-ig-scale="se" title="${scaleTip}"></div>
    ${boxEdgeHtml}
  `;
  document.body.appendChild(gizmo);

  const hudEl = gizmo.querySelector(".img-gizmo-hud");
  const cropMask = gizmo.querySelector(".img-gizmo-crop-mask");
  const cropWin = gizmo.querySelector(".img-gizmo-crop-window");
  let isInteracting = false;
  let wheelTimer = 0;

  const setHud = (txt) => {
    if (!hudEl) return;
    if (txt) {
      hudEl.textContent = txt;
      hudEl.style.display = "block";
    } else {
      hudEl.style.display = "none";
    }
  };

  /** 计算目标图片在视口中的真实可见内容矩形（自动扣除 object-fit:contain 产生的上下/左右留白，杜绝选框长出空边） */
  const getRenderedImageRect = (el) => {
    const base = el.getBoundingClientRect();
    if (isBoxResize || !base.width || !base.height) return base;
    const hasCrop = state.cropTop > 0 || state.cropRight > 0 || state.cropBottom > 0 || state.cropLeft > 0;
    const rotMod = Math.abs((state.rotate || 0) % 180);
    if (hasCrop || rotMod > 0.01) return base;
    const imgEl = el.tagName === "IMG" ? el : el.querySelector("img");
    if (!imgEl) return base;
    const ir = imgEl.getBoundingClientRect();
    const fitVal = String(imgEl.style?.objectFit || getComputedStyle(imgEl).objectFit || "").toLowerCase();
    const iw = imgEl.naturalWidth || natW;
    const ih = imgEl.naturalHeight || natH;
    if (fitVal === "contain" && iw > 0 && ih > 0 && ir.width > 0 && ir.height > 0) {
      const k = Math.min(ir.width / iw, ir.height / ih);
      const rw = iw * k;
      const rh = ih * k;
      return {
        left: ir.left + (ir.width - rw) / 2,
        top: ir.top + (ir.height - rh) / 2,
        width: rw,
        height: rh,
        right: ir.left + (ir.width + rw) / 2,
        bottom: ir.top + (ir.height + rh) / 2,
      };
    }
    return ir.width > 0 && ir.height > 0 ? ir : base;
  };

  const anchorToTarget = () => {
    const el = resolveEl();
    if (!el) {
      cleanup();
      return;
    }
    const r = getRenderedImageRect(el);
    gizmo.style.left = `${Math.round(r.left)}px`;
    gizmo.style.top = `${Math.round(r.top)}px`;
    gizmo.style.width = `${Math.max(24, Math.round(r.width))}px`;
    gizmo.style.height = `${Math.max(24, Math.round(r.height))}px`;
    gizmo.style.transform = "";
  };
  anchorToTarget();

  let isCommitting = false;
  const commitImageAndReanchor = async () => {
    if (isCommitting) return;
    isCommitting = true;
    try {
      const patch = {
        ...state,
        ...(natW > 0 && natH > 0 ? { naturalWidth: natW, naturalHeight: natH } : {}),
        autoSized: true,
      };
      await onCommit?.(patch);
      requestAnimationFrame(() => {
        if (document.body.contains(gizmo)) anchorToTarget();
        requestAnimationFrame(() => {
          if (document.body.contains(gizmo)) anchorToTarget();
        });
      });
    } finally {
      isCommitting = false;
    }
  };

  const commitBoxAndReanchor = async (w, h, reset = false) => {
    const logicW = Math.max(minW, Math.min(maxW, Math.round(w)));
    const logicH = Math.max(minH, Math.min(maxH, Math.round(h)));
    await onCommit?.({ w: logicW, h: logicH, reset });
    requestAnimationFrame(() => {
      if (document.body.contains(gizmo)) anchorToTarget();
    });
  };

  // 阻止操控层手柄/胶囊上的 mousedown 穿透到底层表格/卡片触发拖拽
  gizmo.addEventListener("mousedown", (ev) => {
    ev.stopPropagation();
  });

  // 迷你快捷胶囊按钮
  gizmo.querySelectorAll("[data-ig-act]").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.dataset.igAct;
      if (act === "done") {
        cleanup();
        return;
      }
      if (isBoxResize) {
        if (act === "reset") {
          await commitBoxAndReanchor(defaultBox?.w || 220, defaultBox?.h || 160, true);
        }
        return;
      }
      if (act === "rotL") state.rotate = (state.rotate - 90) % 360;
      else if (act === "rotR") state.rotate = (state.rotate + 90) % 360;
      else if (act === "flipX") state.flipX = !state.flipX;
      else if (act === "reset") {
        Object.assign(state, { scale: 1, rotate: 0, flipX: false, flipY: false, offsetX: 0, offsetY: 0, cropTop: 0, cropRight: 0, cropBottom: 0, cropLeft: 0 });
      }
      await commitImageAndReanchor();
    });
  });

  // 图片模式：滚轮在目标图片区域直接放大 / 缩小（所见即所得，窄列受限时从当前实际显示倍率起步）
  const onTargetWheel = (ev) => {
    if (isBoxResize || !document.body.contains(gizmo)) return;
    const el = resolveEl();
    if (!el) return;
    const r = getRenderedImageRect(el);
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!wheelTimer && natW > 0 && natH > 0 && r.width > 0 && r.height > 0) {
      const dispScale = deriveImageScaleFromBox(natW, natH, state, r.width / zoomScale, r.height / zoomScale, effBounds);
      if (Math.abs(dispScale - state.scale) > 0.08) {
        state.scale = dispScale;
      }
    }
    const delta = ev.deltaY < 0 ? 0.1 : -0.1;
    state.scale = Math.max(0.15, Math.min(4, Math.round((state.scale + delta) * 100) / 100));
    setHud(`${Math.round(state.scale * 100)}%`);
    if (wheelTimer) clearTimeout(wheelTimer);
    wheelTimer = setTimeout(async () => {
      wheelTimer = 0;
      await commitImageAndReanchor();
      setHud("");
    }, 120);
  };
  if (!isBoxResize) {
    window.addEventListener("wheel", onTargetWheel, { passive: false, capture: true });
  }

  // 四角缩放手柄
  gizmo.querySelectorAll("[data-ig-scale]").forEach((h) => {
    h.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      isInteracting = true;
      const corner = h.dataset.igScale;
      const rect = gizmo.getBoundingClientRect();
      const origW = Math.max(24, rect.width);
      const origH = Math.max(24, rect.height);
      const origScale = state.scale;
      const sx = ev.clientX;
      const sy = ev.clientY;
      const signX = corner.includes("w") ? -1 : 1;
      const signY = corner.includes("n") ? -1 : 1;
      let curLogicW = Math.round(origW / zoomScale);
      let curLogicH = Math.round(origH / zoomScale);

      const onMove = (mv) => {
        const dx = (mv.clientX - sx) * signX;
        const dy = (mv.clientY - sy) * signY;
        if (isBoxResize) {
          let nextW = origW + dx;
          let nextH = origH + dy;
          if (mv.shiftKey) {
            const ratio = Math.max(0.2, (nextW / origW + nextH / origH) / 2);
            nextW = origW * ratio;
            nextH = origH * ratio;
          }
          curLogicW = Math.max(minW, Math.min(maxW, Math.round(nextW / zoomScale)));
          curLogicH = Math.max(minH, Math.min(maxH, Math.round(nextH / zoomScale)));
          const dispW = Math.round(curLogicW * zoomScale);
          const dispH = Math.round(curLogicH * zoomScale);
          gizmo.style.width = `${dispW}px`;
          gizmo.style.height = `${dispH}px`;
          if (corner.includes("w")) gizmo.style.left = `${Math.round(rect.right - dispW)}px`;
          if (corner.includes("n")) gizmo.style.top = `${Math.round(rect.bottom - dispH)}px`;
          setHud(`${curLogicW} × ${curLogicH} px`);
          return;
        }
        const ratio = Math.max(0.15, Math.min(6, (origW + dx + (origH + dy) * (origW / origH)) / (2 * origW)));
        const rawNw = Math.max(28, Math.round(origW * ratio));
        const rawNh = Math.max(20, Math.round(origH * ratio));
        let nextScale;
        if (natW > 0 && natH > 0) {
          // 按拖拽后的实际逻辑像素宽高反算精确 scale，确保窄列/受限格缩放指哪打哪、零跳变
          nextScale = deriveImageScaleFromBox(natW, natH, state, rawNw / zoomScale, rawNh / zoomScale, effBounds);
        } else {
          nextScale = Math.max(0.15, Math.min(4, Math.round(origScale * ratio * 100) / 100));
        }
        state.scale = nextScale;
        let nw = rawNw;
        let nh = rawNh;
        if (natW > 0 && natH > 0) {
          const effBox = computeEffectiveImageBox(natW, natH, state, effBounds);
          nw = Math.max(28, Math.round(effBox.w * zoomScale));
          nh = Math.max(20, Math.round(effBox.h * zoomScale));
        }
        gizmo.style.width = `${nw}px`;
        gizmo.style.height = `${nh}px`;
        if (corner.includes("w")) gizmo.style.left = `${Math.round(rect.right - nw)}px`;
        if (corner.includes("n")) gizmo.style.top = `${Math.round(rect.bottom - nh)}px`;
        setHud(`${Math.round(nextScale * 100)}% · ${Math.round(nw / zoomScale)}×${Math.round(nh / zoomScale)}`);
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        isInteracting = false;
        setHud("");
        if (isBoxResize) {
          await commitBoxAndReanchor(curLogicW, curLogicH, false);
        } else {
          await commitImageAndReanchor();
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  });

  // 普通组件纯缩放模式：四边单轴缩放手柄（n / s / w / e）
  if (isBoxResize) {
    gizmo.querySelectorAll("[data-ig-edge]").forEach((h) => {
      h.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        isInteracting = true;
        const edge = h.dataset.igEdge;
        const rect = gizmo.getBoundingClientRect();
        const origW = Math.max(24, rect.width);
        const origH = Math.max(24, rect.height);
        const sx = ev.clientX;
        const sy = ev.clientY;
        let curLogicW = Math.round(origW / zoomScale);
        let curLogicH = Math.round(origH / zoomScale);

        const onMove = (mv) => {
          const dx = mv.clientX - sx;
          const dy = mv.clientY - sy;
          if (edge === "e") {
            curLogicW = Math.max(minW, Math.min(maxW, Math.round((origW + dx) / zoomScale)));
            gizmo.style.width = `${Math.round(curLogicW * zoomScale)}px`;
          } else if (edge === "w") {
            curLogicW = Math.max(minW, Math.min(maxW, Math.round((origW - dx) / zoomScale)));
            const dispW = Math.round(curLogicW * zoomScale);
            gizmo.style.width = `${dispW}px`;
            gizmo.style.left = `${Math.round(rect.right - dispW)}px`;
          } else if (edge === "s") {
            curLogicH = Math.max(minH, Math.min(maxH, Math.round((origH + dy) / zoomScale)));
            gizmo.style.height = `${Math.round(curLogicH * zoomScale)}px`;
          } else if (edge === "n") {
            curLogicH = Math.max(minH, Math.min(maxH, Math.round((origH - dy) / zoomScale)));
            const dispH = Math.round(curLogicH * zoomScale);
            gizmo.style.height = `${dispH}px`;
            gizmo.style.top = `${Math.round(rect.bottom - dispH)}px`;
          }
          setHud(`${curLogicW} × ${curLogicH} px`);
        };
        const onUp = async () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          isInteracting = false;
          setHud("");
          await commitBoxAndReanchor(curLogicW, curLogicH, false);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });
  }

  // 图片模式：四边鼠标直接实时裁剪
  if (!isBoxResize && canCrop) {
    gizmo.querySelectorAll("[data-ig-crop]").forEach((h) => {
      h.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        isInteracting = true;
        const edge = h.dataset.igCrop;
        const rect = gizmo.getBoundingClientRect();
        const origW = Math.max(24, rect.width);
        const origH = Math.max(24, rect.height);
        const sx = ev.clientX;
        const sy = ev.clientY;
        const orig = { ...state };
        const origFx = Math.max(0.1, (100 - orig.cropLeft - orig.cropRight) / 100);
        const origFy = Math.max(0.1, (100 - orig.cropTop - orig.cropBottom) / 100);
        let dTop = 0, dBottom = 0, dLeft = 0, dRight = 0;

        if (cropMask && cropWin) {
          cropMask.style.display = "block";
          cropWin.style.inset = "0%";
        }

        const onMove = (mv) => {
          const dxPct = ((mv.clientX - sx) / origW) * 100;
          const dyPct = ((mv.clientY - sy) / origH) * 100;
          if (edge === "top") {
            dTop = Math.max(0, Math.min(80, dyPct));
            state.cropTop = Math.max(0, Math.min(45, Math.round(orig.cropTop + dTop * origFy)));
            setHud(`裁剪上 ${state.cropTop}%`);
          } else if (edge === "bottom") {
            dBottom = Math.max(0, Math.min(80, -dyPct));
            state.cropBottom = Math.max(0, Math.min(45, Math.round(orig.cropBottom + dBottom * origFy)));
            setHud(`裁剪下 ${state.cropBottom}%`);
          } else if (edge === "left") {
            dLeft = Math.max(0, Math.min(80, dxPct));
            state.cropLeft = Math.max(0, Math.min(45, Math.round(orig.cropLeft + dLeft * origFx)));
            setHud(`裁剪左 ${state.cropLeft}%`);
          } else if (edge === "right") {
            dRight = Math.max(0, Math.min(80, -dxPct));
            state.cropRight = Math.max(0, Math.min(45, Math.round(orig.cropRight + dRight * origFx)));
            setHud(`裁剪右 ${state.cropRight}%`);
          }
          if (cropWin) {
            cropWin.style.top = `${Math.max(0, Math.min(80, dTop))}%`;
            cropWin.style.bottom = `${Math.max(0, Math.min(80, dBottom))}%`;
            cropWin.style.left = `${Math.max(0, Math.min(80, dLeft))}%`;
            cropWin.style.right = `${Math.max(0, Math.min(80, dRight))}%`;
          }
        };
        const onUp = async () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          if (cropMask) cropMask.style.display = "none";
          isInteracting = false;
          setHud("");
          await commitImageAndReanchor();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });
  }

  // 图片模式：顶部旋转柄 360° 鼠标直接旋转（靠近 0/90/180/270 ±5° 自动吸附）
  if (!isBoxResize && canRotate) {
    gizmo.querySelector("[data-ig-rot]")?.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      isInteracting = true;
      const rect = gizmo.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const startAngle = Math.atan2(ev.clientY - cy, ev.clientX - cx) * (180 / Math.PI);
      const origRot = state.rotate;

      const onMove = (mv) => {
        const curAngle = Math.atan2(mv.clientY - cy, mv.clientX - cx) * (180 / Math.PI);
        let nextRot = Math.round(origRot + (curAngle - startAngle));
        nextRot = ((nextRot % 360) + 360) % 360;
        for (const snap of [0, 90, 180, 270, 360]) {
          if (Math.abs(nextRot - snap) <= 5) {
            nextRot = snap % 360;
            break;
          }
        }
        state.rotate = nextRot;
        gizmo.style.transform = `rotate(${nextRot - origRot}deg)`;
        setHud(`${nextRot}°`);
      };
      const onUp = async () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        gizmo.style.transform = "";
        isInteracting = false;
        setHud("");
        await commitImageAndReanchor();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  const onOutsideDown = (ev) => {
    if (isInteracting) return;
    if (gizmo.contains(ev.target)) return;
    const curEl = resolveEl();
    if (curEl && curEl.contains(ev.target)) return;
    cleanup();
  };
  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      if (document.querySelector(".modal-backdrop.open")) return;
      cleanup();
    }
  };
  const onScrollOrResize = () => {
    if (!isInteracting) anchorToTarget();
  };

  setTimeout(() => {
    window.addEventListener("mousedown", onOutsideDown, true);
  }, 0);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("scroll", onScrollOrResize, true);
  window.addEventListener("resize", onScrollOrResize);

  function cleanup() {
    if (wheelTimer) clearTimeout(wheelTimer);
    if (!isBoxResize) window.removeEventListener("wheel", onTargetWheel, { capture: true });
    window.removeEventListener("mousedown", onOutsideDown, true);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("scroll", onScrollOrResize, true);
    window.removeEventListener("resize", onScrollOrResize);
    gizmo.remove();
    if (_activeInlineImgGizmoCleanup === cleanup) _activeInlineImgGizmoCleanup = null;
  }
  _activeInlineImgGizmoCleanup = cleanup;
  return cleanup;
}

function renderIframeWidget(container, widget) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const rawUrl = String(dc.url || st.url || "").trim();
  const safeUrl = /^(https?:\/\/|\/(?!\/))/i.test(rawUrl) ? rawUrl : "";
  container.innerHTML = safeUrl
    ? `<iframe src="${safeUrl.replace(/"/g, "&quot;")}" style="width:100%;height:100%;border:0;border-radius:4px;background:var(--bg-surface);" sandbox="allow-scripts allow-forms allow-popups"></iframe>`
    : `<div style="margin:auto;color:var(--text-tertiary);font-size:12px;">${rawUrl ? "已拦截不安全的 Iframe 链接协议" : "Iframe 嵌入 · 请在右侧填写 URL"}</div>`;
}

function renderStatusLampWidget(container, widget, rows) {
  const dc = widget.dataConfig || {};
  const labelField = dc.xField || "device_code";
  const stateField = dc.yField || "health_status";
  const items = (rows || []).slice(0, 8);
  if (!items.length) {
    container.innerHTML = `<div style="margin:auto;color:var(--text-tertiary);font-size:12px;">状态灯 · 请绑定数据集</div>`;
    return;
  }
  const colorOf = (v) => {
    const s = String(v ?? "").toLowerCase();
    if (/err|fault|alarm|danger|离线|故障|告警|异常/.test(s)) return "var(--danger)";
    if (/warn|注意|预警|待/.test(s)) return "var(--warn)";
    return "var(--ok)";
  };
  container.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;width:100%;padding:4px;align-content:center;">
    ${items
      .map((r) => {
        const lbl = String(r[labelField] ?? "—");
        const st = String(r[stateField] ?? "OK");
        const col = colorOf(st);
        return `<div style="display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:5px;background:var(--bg-subtle);">
          <span style="width:8px;height:8px;border-radius:50%;background:${col};box-shadow:0 0 8px ${col};flex-shrink:0;"></span>
          <span style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;">${lbl}</span>
          <span class="mono" style="font-size:10.5px;color:${col};font-weight:600;">${st}</span>
        </div>`;
      })
      .join("")}
  </div>`;
}

/** 全平台公用可视化组件目录（20 种全离线组件，大屏 / 表单 / 文档单一真源） */
export const SHARED_BI_WIDGET_TYPES = UNIVERSAL_WIDGET_LIBRARY;

/** 评估大屏组件级阈值条件预警规则，返回最高命中的告警级别、文案与触发值 */
export function evaluateWidgetAlerts(widget, rows) {
  const rules = Array.isArray(widget?.alertRules) ? widget.alertRules : [];
  if (!rules.length || !Array.isArray(rows) || !rows.length) return null;
  const fallbackField = widget?.dataConfig?.valueField || widget?.dataConfig?.yField || "";
  let best = null;
  for (const r of rules) {
    const f = String(r.field || fallbackField || "").trim();
    const op = String(r.op || "gt").toLowerCase();
    const rawThr = r.value !== undefined && r.value !== "" ? r.value : r.threshold;
    const thr = Number(rawThr);
    if (!f || !Number.isFinite(thr)) continue;
    let hitVal = null;
    for (const row of rows) {
      if (row[f] === undefined || row[f] === null || row[f] === "") continue;
      const v = toNum(row[f]);
      let ok = false;
      if (op === "gt" || op === ">") ok = v > thr;
      else if (op === "gte" || op === ">=") ok = v >= thr;
      else if (op === "lt" || op === "<") ok = v < thr;
      else if (op === "lte" || op === "<=") ok = v <= thr;
      else if (op === "eq" || op === "==") ok = Math.abs(v - thr) < 1e-6;
      if (ok) { hitVal = v; break; }
    }
    if (hitVal !== null) {
      const lv = r.level === "warn" ? "warn" : "crit";
      if (!best || (best.level === "warn" && lv === "crit")) {
        best = { level: lv, label: r.label || `${f} ${op} ${thr}`, value: hitVal };
      }
    }
  }
  return best;
}

/** 全量离线 Apache ECharts 5 炫酷渲染引擎（零 CDN：覆盖 12 种高阶炫酷控件 + 基础图表炫酷视觉增强） */
function _tryRenderWithLocalECharts(container, widget, rows, pal, opts = {}) {
  const wtype = String(widget?.type || "");
  const isNativeEc = wtype.startsWith("ec_");
  const renderer = String(widget?.styleConfig?.renderer || widget?.style?.renderer || widget?.renderer || "").toLowerCase();
  const ec = typeof window !== "undefined" ? window.echarts : null;
  if (!isNativeEc && renderer !== "echarts") return false;
  if (!ec || typeof ec.init !== "function") {
    if (isNativeEc) {
      container.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;color:${pal.muted};font-size:12px;">离线 ECharts 引擎加载中…</div>`;
      return true;
    }
    return false;
  }

  const supportedBase = new Set(["line", "bar", "pie", "gauge", "radar", "funnel", "scatter", "combo"]);
  if (!isNativeEc && !supportedBase.has(wtype)) return false;

  const dc = widget.dataConfig || {};
  const st = widget.style || widget.styleConfig || {};
  if (wtype === "gauge" && (st.variant === "arc_tick" || st.variant === "black_gold")) return false;
  const sampleKeys = rows[0] ? Object.keys(rows[0]) : [];
  const numKeys = sampleKeys.filter((k) => rows.some((r) => typeof r[k] === "number" || (!Number.isNaN(Number(r[k])) && r[k] !== "" && r[k] !== null)));
  const strKeys = sampleKeys.filter((k) => !numKeys.includes(k));
  const xField = dc.xField || dc.nameField || strKeys[0] || sampleKeys[0] || "";
  const yField = dc.yField || dc.valueField || numKeys[0] || sampleKeys[1] || sampleKeys[0] || "";
  const yField2 = dc.yField2 || numKeys[1] || "";
  const yFields = Array.isArray(dc.yFields) && dc.yFields.length ? dc.yFields : (yField2 && (wtype === "line" || wtype === "combo" || wtype === "bar") ? [yField, yField2] : [yField]);

  try {
    const oldHost = container.querySelector("[data-ec-host]") || container.firstElementChild;
    const prev = (oldHost && ec.getInstanceByDom?.(oldHost)) || ec.getInstanceByDom?.(container);
    if (oldHost?.__ecRo) {
      oldHost.__ecRo.disconnect();
      oldHost.__ecRo = null;
    }
    if (prev) prev.dispose();
  } catch { /* ignore */ }
  container.innerHTML = "";
  const host = document.createElement("div");
  host.dataset.ecHost = "1";
  host.style.cssText = "width:100%;height:100%;min-height:110px;";
  container.appendChild(host);
  const chart = ec.init(host, null, { renderer: "canvas" });

  const colors = (Array.isArray(st.palette) && st.palette.length ? st.palette : null) || pal.series || ["#38BDF8", "#F59E0B", "#10B981", "#A855F7", "#EC4899", "#60A5FA"];
  const tipStyle = {
    confine: true,
    backgroundColor: pal.isScifi ? "rgba(8, 17, 36, 0.94)" : "rgba(15, 23, 42, 0.92)",
    borderColor: pal.accent || "#38BDF8",
    borderWidth: 1,
    textStyle: { color: "#F8FAFC", fontSize: 12 },
  };
  const gradV = (hex) => new ec.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: hex },
    { offset: 1, color: `${hex}28` },
  ]);

  let option = null;

  // ---------- 12 种 ECharts 专属炫酷高阶控件 ----------
  if (wtype === "ec_sankey") {
    const srcF = dc.sourceField || strKeys[0] || xField;
    const tgtF = dc.targetField || strKeys[1] || strKeys[0] || xField;
    const valF = dc.valueField || yField;
    const nodeSet = new Set();
    const links = [];
    rows.slice(0, 18).forEach((r, idx) => {
      let s = String(r[srcF] ?? `源${idx + 1}`);
      let t = String(r[tgtF] ?? `目标${idx + 1}`);
      if (s === t) t = `${t}→`;
      const v = Math.max(1, Number(r[valF] ?? 10) || 10);
      nodeSet.add(s);
      nodeSet.add(t);
      links.push({ source: s, target: t, value: Number(v.toFixed(2)) });
    });
    const nodes = [...nodeSet].map((name, i) => ({ name, itemStyle: { color: colors[i % colors.length], borderColor: "#0f172a", borderWidth: 1 } }));
    option = {
      color: colors,
      tooltip: { trigger: "item", triggerOn: "mousemove", ...tipStyle },
      series: [{
        type: "sankey",
        left: 12, right: 86, top: 10, bottom: 10,
        emphasis: { focus: "adjacency" },
        nodeAlign: "justify",
        data: nodes,
        links,
        lineStyle: { color: "gradient", curveness: 0.5, opacity: 0.48 },
        label: { color: pal.text, fontSize: 11 },
      }],
    };
  } else if (wtype === "ec_sunburst") {
    const grpF = dc.groupField || strKeys[1] || strKeys[0] || xField;
    const itemF = dc.xField || strKeys[0] || xField;
    const valF = dc.yField || yField;
    const treeMap = new Map();
    rows.slice(0, 24).forEach((r) => {
      const g = String(r[grpF] ?? "分类");
      const nm = String(r[itemF] ?? "项");
      const v = Math.max(1, Number(r[valF] ?? 1) || 1);
      if (!treeMap.has(g)) treeMap.set(g, []);
      treeMap.get(g).push({ name: shortenAxisLabel(nm, 8), value: Number(v.toFixed(2)) });
    });
    const data = [...treeMap.entries()].map(([g, children], idx) => ({
      name: shortenAxisLabel(g, 8),
      itemStyle: { color: colors[idx % colors.length] },
      children: children.map((ch, ci) => ({
        ...ch,
        itemStyle: { color: colors[(idx + ci) % colors.length], opacity: 0.85 },
      })),
    }));
    option = {
      tooltip: { trigger: "item", ...tipStyle },
      series: [{
        type: "sunburst",
        radius: ["16%", "90%"],
        sort: null,
        emphasis: { focus: "ancestor" },
        data,
        itemStyle: { borderRadius: 5, borderWidth: 1.5, borderColor: pal.isScifi ? "#071122" : "#ffffff" },
        label: { color: "#F8FAFC", fontSize: 10, minAngle: 14 },
      }],
    };
  } else if (wtype === "ec_treemap") {
    const grpF = dc.groupField || strKeys[1] || "";
    const itemF = dc.xField || strKeys[0] || xField;
    const valF = dc.yField || yField;
    let data = [];
    if (grpF && grpF !== itemF) {
      const mp = new Map();
      rows.slice(0, 24).forEach((r) => {
        const g = String(r[grpF] ?? "分组");
        if (!mp.has(g)) mp.set(g, []);
        mp.get(g).push({ name: String(r[itemF] ?? ""), value: Math.max(1, Number(r[valF] ?? 1) || 1) });
      });
      data = [...mp.entries()].map(([name, children], idx) => ({
        name,
        itemStyle: { color: colors[idx % colors.length] },
        children,
      }));
    } else {
      data = rows.slice(0, 20).map((r, idx) => ({
        name: String(r[itemF] ?? `项${idx + 1}`),
        value: Math.max(1, Number(r[valF] ?? 1) || 1),
        itemStyle: { color: colors[idx % colors.length] },
      }));
    }
    option = {
      color: colors,
      tooltip: { ...tipStyle },
      series: [{
        type: "treemap",
        roam: false,
        breadcrumb: { show: false },
        left: 6, right: 6, top: 6, bottom: 6,
        data,
        label: { show: true, formatter: "{b}\n{c}", color: "#FFFFFF", fontSize: 11, fontWeight: 600 },
        itemStyle: { borderColor: pal.isScifi ? "#081326" : "#FFFFFF", borderWidth: 2, gapWidth: 2, borderRadius: 4 },
      }],
    };
  } else if (wtype === "ec_heatmap") {
    const xList = rows.slice(0, 12).map((r) => shortenAxisLabel(r[xField], 6));
    const metricCols = (Array.isArray(dc.yFields) && dc.yFields.length ? dc.yFields : numKeys.slice(0, 5));
    const yLabels = metricCols.map((f) => shortenAxisLabel(resolveFieldLabel(f, dc, opts), 6));
    const heatData = [];
    let maxV = 1;
    metricCols.forEach((mf, yi) => {
      const colVals = rows.slice(0, 12).map((r) => Number(r[mf] ?? 0) || 0);
      const colMax = Math.max(...colVals, 1);
      colVals.forEach((v, xi) => {
        const norm = Math.round((v / colMax) * 100);
        if (norm > maxV) maxV = norm;
        heatData.push([xi, yi, norm, v]);
      });
    });
    option = {
      tooltip: {
        ...tipStyle,
        formatter: (p) => `${xList[p.value[0]]} · ${yLabels[p.value[1]]}<br/>实测值：<b>${p.value[3]}</b>（热度 ${p.value[2]}）`,
      },
      grid: { left: 66, right: 16, top: 12, bottom: 32 },
      xAxis: { type: "category", data: xList, axisLabel: { color: pal.muted, fontSize: 10 }, splitArea: { show: true, areaStyle: { color: ["rgba(255,255,255,0.02)", "rgba(255,255,255,0.05)"] } } },
      yAxis: { type: "category", data: yLabels, axisLabel: { color: pal.muted, fontSize: 10 } },
      visualMap: {
        min: 0, max: maxV, show: false,
        inRange: { color: [pal.isScifi ? "#0B2447" : "#E0F2FE", colors[0], colors[1], "#F43F5E"] },
      },
      series: [{
        type: "heatmap",
        data: heatData,
        label: { show: xList.length <= 10, color: "#FFFFFF", fontSize: 10, formatter: (p) => p.value[2] },
        itemStyle: { borderRadius: 3, borderColor: pal.isScifi ? "#071122" : "#FFFFFF", borderWidth: 2 },
      }],
    };
  } else if (wtype === "ec_graph") {
    const srcF = dc.sourceField || strKeys[0] || xField;
    const tgtF = dc.targetField || strKeys[1] || strKeys[0] || xField;
    const valF = dc.valueField || yField;
    const nodeMap = new Map();
    const links = [];
    rows.slice(0, 14).forEach((r, idx) => {
      const s = String(r[srcF] ?? `节点${idx + 1}`);
      const t = String(r[tgtF] ?? `核心枢纽`);
      const v = Math.max(1, Number(r[valF] ?? 20) || 20);
      if (!nodeMap.has(s)) nodeMap.set(s, { name: s, value: v, cat: idx % colors.length });
      if (!nodeMap.has(t)) nodeMap.set(t, { name: t, value: v * 1.2, cat: (idx + 2) % colors.length });
      if (s !== t) links.push({ source: s, target: t, value: v, lineStyle: { width: Math.max(1.2, Math.min(4, v / 40)) } });
    });
    const maxN = Math.max(...[...nodeMap.values()].map((n) => n.value), 1);
    const nodes = [...nodeMap.values()].map((n) => ({
      name: shortenAxisLabel(n.name, 7),
      value: Number(n.value.toFixed(1)),
      symbolSize: Math.round(18 + (n.value / maxN) * 24),
      itemStyle: { color: colors[n.cat], shadowBlur: 14, shadowColor: colors[n.cat] },
    }));
    option = {
      tooltip: { ...tipStyle },
      series: [{
        type: "graph",
        layout: st.graphLayout || "circular",
        circular: { rotateLabel: true },
        roam: true,
        data: nodes,
        links: links.map((l) => ({ ...l, source: shortenAxisLabel(l.source, 7), target: shortenAxisLabel(l.target, 7) })),
        edgeSymbol: ["circle", "arrow"],
        edgeSymbolSize: [4, 8],
        label: { show: true, position: "right", color: pal.text, fontSize: 10 },
        lineStyle: { color: "source", curveness: 0.25, opacity: 0.65 },
        emphasis: { focus: "adjacency" },
      }],
    };
  } else if (wtype === "ec_polar") {
    const xData = rows.slice(0, 12).map((r) => shortenAxisLabel(r[xField], 6));
    const sFields = (Array.isArray(dc.yFields) && dc.yFields.length ? dc.yFields : [yField, yField2].filter(Boolean)).slice(0, 3);
    option = {
      color: colors,
      tooltip: { trigger: "axis", ...tipStyle },
      polar: { radius: ["16%", "80%"] },
      angleAxis: { type: "category", data: xData, axisLabel: { color: pal.muted, fontSize: 10 }, axisLine: { lineStyle: { color: pal.grid } } },
      radiusAxis: { axisLabel: { color: pal.muted, fontSize: 9 }, splitLine: { lineStyle: { color: pal.grid } } },
      series: sFields.map((sf, idx) => ({
        type: "bar",
        coordinateSystem: "polar",
        stack: "polar_stk",
        name: resolveFieldLabel(sf, dc, opts),
        roundCap: true,
        data: rows.slice(0, 12).map((r) => Number(r[sf] ?? 0) || 0),
        itemStyle: { color: colors[idx % colors.length], shadowBlur: 8, shadowColor: `${colors[idx % colors.length]}66` },
      })),
    };
  } else if (wtype === "ec_boxplot") {
    const cats = rows.slice(0, 10).map((r) => shortenAxisLabel(r[xField], 6));
    const minF = dc.minField || "min_val";
    const q1F = dc.q1Field || "q1_val";
    const medF = dc.medField || "med_val";
    const q3F = dc.q3Field || "q3_val";
    const maxF = dc.maxField || "max_val";
    const boxData = rows.slice(0, 10).map((r) => {
      if (r[minF] !== undefined && r[maxF] !== undefined) {
        return [Number(r[minF]), Number(r[q1F] ?? r[minF]), Number(r[medF] ?? r[minF]), Number(r[q3F] ?? r[maxF]), Number(r[maxF])];
      }
      const base = Number(r[yField] ?? 50) || 50;
      const spread = Math.max(2, base * 0.18);
      return [
        Number((base - spread * 1.4).toFixed(1)),
        Number((base - spread * 0.6).toFixed(1)),
        Number(base.toFixed(1)),
        Number((base + spread * 0.65).toFixed(1)),
        Number((base + spread * 1.35).toFixed(1)),
      ];
    });
    option = {
      tooltip: { trigger: "item", ...tipStyle },
      grid: { left: 46, right: 16, top: 18, bottom: 28 },
      xAxis: { type: "category", data: cats, axisLabel: { color: pal.muted, fontSize: 10 }, axisLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: "value", axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [{
        type: "boxplot",
        data: boxData,
        itemStyle: { color: `${colors[0]}44`, borderColor: colors[0], borderWidth: 2, shadowBlur: 10, shadowColor: `${colors[0]}55` },
      }],
    };
  } else if (wtype === "ec_candlestick") {
    const cats = rows.slice(0, 14).map((r) => shortenAxisLabel(r[xField], 6));
    const openF = dc.openField || "open_val";
    const closeF = dc.closeField || "close_val";
    const lowF = dc.lowField || "low_val";
    const highF = dc.highField || "high_val";
    const kData = rows.slice(0, 14).map((r) => {
      if (r[openF] !== undefined && r[closeF] !== undefined) {
        return [Number(r[openF]), Number(r[closeF]), Number(r[lowF] ?? r[openF]), Number(r[highF] ?? r[closeF])];
      }
      const v = Number(r[yField] ?? 100) || 100;
      return [Number((v * 0.96).toFixed(1)), Number((v * 1.03).toFixed(1)), Number((v * 0.91).toFixed(1)), Number((v * 1.08).toFixed(1))];
    });
    option = {
      tooltip: { trigger: "axis", axisPointer: { type: "cross" }, ...tipStyle },
      grid: { left: 50, right: 16, top: 18, bottom: 28 },
      xAxis: { type: "category", data: cats, axisLabel: { color: pal.muted, fontSize: 10 } },
      yAxis: { scale: true, axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [{
        type: "candlestick",
        data: kData,
        itemStyle: { color: "#10B981", color0: "#F43F5E", borderColor: "#34D399", borderColor0: "#FB7185" },
      }],
    };
  } else if (wtype === "ec_pictorial") {
    const cats = rows.slice(0, 8).map((r) => shortenAxisLabel(r[xField], 7));
    const vals = rows.slice(0, 8).map((r) => Number(r[yField] ?? 0) || 0);
    const maxV = Math.max(...vals, 100);
    option = {
      tooltip: { trigger: "axis", ...tipStyle },
      grid: { left: 76, right: 44, top: 12, bottom: 16 },
      xAxis: { type: "value", max: maxV, show: false },
      yAxis: { type: "category", inverse: true, data: cats, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: pal.text, fontSize: 11 } },
      series: [
        {
          type: "pictorialBar",
          symbol: "roundRect",
          symbolRepeat: true,
          symbolSize: [8, 12],
          symbolMargin: 3,
          z: 3,
          data: vals.map((v, i) => ({ value: v, itemStyle: { color: colors[i % colors.length], shadowBlur: 8, shadowColor: `${colors[i % colors.length]}88` } })),
          label: { show: true, position: "right", color: pal.text, fontSize: 11, fontWeight: 700 },
        },
        {
          type: "pictorialBar",
          symbol: "roundRect",
          symbolRepeat: true,
          symbolSize: [8, 12],
          symbolMargin: 3,
          z: 1,
          silent: true,
          itemStyle: { color: pal.isScifi ? "rgba(148,163,184,0.14)" : "rgba(148,163,184,0.22)" },
          data: vals.map(() => maxV),
        },
      ],
    };
  } else if (wtype === "ec_parallel") {
    const dims = (Array.isArray(dc.yFields) && dc.yFields.length >= 3 ? dc.yFields : numKeys.slice(0, 5));
    const pAxes = dims.map((df, i) => ({
      dim: i,
      name: shortenAxisLabel(resolveFieldLabel(df, dc, opts), 6),
      nameTextStyle: { color: pal.text, fontSize: 10 },
      axisLine: { lineStyle: { color: pal.muted } },
      axisLabel: { color: pal.muted, fontSize: 9 },
    }));
    const pData = rows.slice(0, 14).map((r, idx) => ({
      name: String(r[xField] ?? `样本${idx + 1}`),
      value: dims.map((df) => Number(r[df] ?? 0) || 0),
      lineStyle: { color: colors[idx % colors.length], width: 2, opacity: 0.78 },
    }));
    option = {
      tooltip: { ...tipStyle },
      parallel: { left: 32, right: 32, top: 32, bottom: 18 },
      parallelAxis: pAxes,
      series: [{ type: "parallel", smooth: true, data: pData }],
    };
  } else if (wtype === "ec_themeriver") {
    const sFields = (Array.isArray(dc.yFields) && dc.yFields.length >= 2 ? dc.yFields : numKeys.slice(0, 4));
    const riverData = [];
    rows.slice(0, 16).forEach((r, idx) => {
      const tVal = idx + 1;
      sFields.forEach((sf) => {
        riverData.push([tVal, Math.max(1, Number(r[sf] ?? 0) || 0), resolveFieldLabel(sf, dc, opts)]);
      });
    });
    option = {
      color: colors,
      tooltip: { trigger: "axis", axisPointer: { type: "line" }, ...tipStyle },
      legend: { top: 2, textStyle: { color: pal.text, fontSize: 10 } },
      singleAxis: {
        top: 28, bottom: 24, left: 20, right: 20, type: "value",
        axisLabel: { color: pal.muted, fontSize: 10, formatter: (v) => shortenAxisLabel(rows[Math.round(v) - 1]?.[xField] ?? v, 6) },
        splitLine: { lineStyle: { color: pal.grid } },
      },
      series: [{
        type: "themeRiver",
        data: riverData,
        label: { color: "#FFFFFF", fontSize: 10 },
        emphasis: { itemStyle: { shadowBlur: 18, shadowColor: "rgba(0,0,0,0.5)" } },
      }],
    };
  } else if (wtype === "ec_effect_scatter") {
    const xNumF = dc.xNumField || numKeys[0] || yField;
    const yNumF = dc.yNumField || numKeys[1] || yField;
    const szF = dc.sizeField || numKeys[2] || yNumF;
    const maxSz = Math.max(...rows.map((r) => Math.abs(Number(r[szF] ?? 10) || 10)), 1);
    const pts = rows.slice(0, 16).map((r, idx) => ({
      name: String(r[xField] ?? `点${idx + 1}`),
      value: [Number(r[xNumF] ?? idx + 1) || (idx + 1), Number(r[yNumF] ?? 0) || 0, Number(r[szF] ?? 10) || 10],
      itemStyle: { color: colors[idx % colors.length], shadowBlur: 14, shadowColor: colors[idx % colors.length] },
    }));
    option = {
      tooltip: {
        ...tipStyle,
        formatter: (p) => `<b>${p.name}</b><br/>${resolveFieldLabel(xNumF, dc, opts)}: ${p.value[0]}<br/>${resolveFieldLabel(yNumF, dc, opts)}: ${p.value[1]}`,
      },
      grid: { left: 46, right: 20, top: 20, bottom: 30 },
      xAxis: { type: "value", name: shortenAxisLabel(resolveFieldLabel(xNumF, dc, opts), 6), nameLocation: "middle", nameGap: 18, nameTextStyle: { color: pal.muted, fontSize: 10 }, axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
      yAxis: { type: "value", name: shortenAxisLabel(resolveFieldLabel(yNumF, dc, opts), 6), nameTextStyle: { color: pal.muted, fontSize: 10 }, axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
      series: [{
        type: "effectScatter",
        rippleEffect: { brushType: "stroke", scale: 3.4, period: 3.2 },
        symbolSize: (val) => Math.max(10, Math.min(30, 10 + (Math.abs(val[2]) / maxSz) * 20)),
        label: { show: true, position: "top", formatter: (p) => shortenAxisLabel(p.name, 5), color: pal.text, fontSize: 10 },
        data: pts,
      }],
    };
  } else if (wtype === "pie" || wtype === "funnel") {
    const data = rows.slice(0, 12).map((r) => ({ name: shortenAxisLabel(r[xField], 8), value: Number(r[yField] ?? 0) || 0 }));
    option = {
      color: colors,
      tooltip: { trigger: "item", ...tipStyle },
      series: [{
        type: wtype,
        roseType: wtype === "pie" && st.rose ? "radius" : undefined,
        radius: wtype === "pie" ? (st.rose ? ["18%", "78%"] : ["42%", "74%"]) : undefined,
        itemStyle: { borderRadius: 6, borderColor: pal.isScifi ? "#071122" : "#FFFFFF", borderWidth: 2, shadowBlur: 12, shadowColor: "rgba(0,0,0,0.28)" },
        data,
        label: { color: pal.text, fontSize: 11 },
      }],
    };
  } else if (wtype === "gauge") {
    const vals = rows.map((r) => Number(r[yField] ?? 0)).filter((v) => !Number.isNaN(v));
    const val = vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : 0;
    const maxV = Number(st.max || 100);
    option = {
      series: [{
        type: "gauge",
        min: 0, max: maxV,
        progress: { show: true, width: 12, roundCap: true, itemStyle: { color: gradV(colors[0]) } },
        axisLine: { roundCap: true, lineStyle: { width: 12, color: [[1, pal.isScifi ? "rgba(148,163,184,0.16)" : "#E2E8F0"]] } },
        pointer: { itemStyle: { color: colors[1] } },
        axisTick: { show: false },
        splitLine: { length: 8, lineStyle: { width: 1.5, color: pal.muted } },
        axisLabel: { color: pal.muted, fontSize: 9, distance: 14 },
        title: { color: pal.muted, fontSize: 11, offsetCenter: [0, "68%"] },
        detail: { valueAnimation: true, color: pal.text, fontSize: 20, fontWeight: 800, formatter: `{value}${st.unit || "%"}`, offsetCenter: [0, "34%"] },
        data: [{ value: val, name: resolveFieldLabel(yField, dc, opts) }],
      }],
    };
  } else if (wtype === "radar") {
    const items = rows.slice(0, 7);
    const vals = items.map((r) => Number(r[yField] ?? 0) || 0);
    const mx = Math.max(...vals, 100);
    option = {
      color: colors,
      tooltip: { ...tipStyle },
      radar: {
        radius: "66%",
        indicator: items.map((r) => ({ name: shortenAxisLabel(r[xField], 6), max: Math.ceil(mx * 1.15) })),
        axisName: { color: pal.text, fontSize: 10 },
        splitArea: { areaStyle: { color: pal.isScifi ? ["rgba(56,189,248,0.03)", "rgba(56,189,248,0.08)"] : ["rgba(15,23,42,0.02)", "rgba(15,23,42,0.05)"] } },
        splitLine: { lineStyle: { color: pal.grid } },
      },
      series: [{
        type: "radar",
        data: [{ value: vals, name: resolveFieldLabel(yField, dc, opts), areaStyle: { color: `${colors[0]}44` }, lineStyle: { width: 2.5, shadowBlur: 10, shadowColor: colors[0] } }],
      }],
    };
  } else {
    const xData = rows.slice(0, 16).map((r) => shortenAxisLabel(r[xField], 6));
    const isScatter = wtype === "scatter";
    const effSmooth = st.smooth !== undefined ? Boolean(st.smooth) : true;
    const showVals = Boolean(st.showValues);
    const showLeg = st.showLegend === false ? false : (st.showLegend === true || yFields.length > 1);
    const series = yFields.map((yf, idx) => {
      const stype = wtype === "combo" ? (idx === 0 ? "bar" : "line") : wtype;
      return {
        name: resolveFieldLabel(yf, dc, opts),
        type: stype,
        yAxisIndex: wtype === "combo" && idx > 0 ? 1 : 0,
        smooth: stype === "line" ? effSmooth : false,
        label: showVals ? { show: true, position: "top", color: pal.text, fontSize: 10 } : undefined,
        areaStyle: stype === "line" ? { color: gradV(colors[idx % colors.length]) } : undefined,
        barMaxWidth: 24,
        showBackground: stype === "bar",
        backgroundStyle: stype === "bar" ? { color: "rgba(148,163,184,0.09)", borderRadius: [5, 5, 0, 0] } : undefined,
        itemStyle: stype === "bar" ? { borderRadius: [5, 5, 0, 0], color: gradV(colors[idx % colors.length]) } : { color: colors[idx % colors.length] },
        data: isScatter
          ? rows.slice(0, 16).map((r) => [Number(r[xField] ?? 0) || 0, Number(r[yf] ?? 0) || 0])
          : rows.slice(0, 16).map((r) => Number(r[yf] ?? 0) || 0),
      };
    });
    option = {
      color: colors,
      tooltip: { trigger: isScatter ? "item" : "axis", ...tipStyle },
      legend: showLeg ? { top: 2, textStyle: { color: pal.text, fontSize: 10 } } : { show: false },
      grid: { left: 46, right: wtype === "combo" ? 44 : 16, top: showLeg ? 28 : 16, bottom: 26 },
      xAxis: isScatter ? { type: "value", axisLabel: { color: pal.muted, fontSize: 10 } } : { type: "category", data: xData, axisLabel: { color: pal.muted, fontSize: 10 } },
      yAxis: wtype === "combo"
        ? [
          { type: "value", axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
          { type: "value", axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { show: false } },
        ]
        : { type: "value", axisLabel: { color: pal.muted, fontSize: 10 }, splitLine: { lineStyle: { color: pal.grid } } },
      series,
    };
  }

  chart.setOption(option);
  if (typeof ResizeObserver !== "undefined") {
    try { host.__ecRo?.disconnect(); } catch { /* ignore */ }
    const ro = new ResizeObserver(() => {
      try { if (!chart.isDisposed()) chart.resize(); } catch { /* ignore */ }
    });
    ro.observe(host);
    host.__ecRo = ro;
    const origDispose = chart.dispose?.bind(chart);
    if (origDispose) {
      chart.dispose = () => {
        try { ro.disconnect(); } catch { /* ignore */ }
        if (host.__ecRo === ro) host.__ecRo = null;
        return origDispose();
      };
    }
  }
  if (typeof opts.onClickItem === "function" || typeof opts.onSignal === "function" || typeof opts.onLinkClick === "function") {
    chart.on("click", (params) => {
      const idx = typeof params.dataIndex === "number" ? params.dataIndex : -1;
      const rec = idx >= 0 ? rows[idx] : null;
      if (typeof opts.onClickItem === "function") {
        opts.onClickItem({ field: xField, value: params.name, record: rec, widget });
      }
      if (typeof opts.onSignal === "function" && opts.interactive !== false) {
        opts.onSignal(widget, "onSeriesClick", {
          name: params.name,
          value: params.value,
          label: params.name,
          seriesName: params.seriesName || "",
          row: rec || {},
        });
      } else if (typeof opts.onLinkClick === "function" && params.name != null) {
        opts.onLinkClick(widget, params.name);
      }
    });
  }
  return true;
}

/** 统一渲染入口：支持 20 种全离线 BI 公用组件 + 可选本地离线 ECharts 双引擎 + 跨模板对象 */
function _applyWidgetTabIndex(container, widget) {
  const ti = Number(widget?.tabIndex || 0);
  if (!container || !(ti > 0)) return;
  container.querySelectorAll('input, select, textarea, button, [role="slider"], [role="tree"]').forEach((el) => {
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", String(ti));
  });
}

function _safeCssColorCh(val, fallback) {
  const s = String(val || "").trim();
  return /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,\s%]+\)$|^transparent$|^[a-zA-Z]{3,20}$/.test(s) ? s : fallback;
}

export function renderBiWidget(container, widget, datasetsMap, opts = {}) {
  // 入口统一释放旧引擎实例/定时器/轮播/ECharts，防止组件类型切换时内存与句柄泄漏
  if (typeof container?.__geoCleanup === "function") {
    try { container.__geoCleanup(); } catch { /* ignore */ }
    container.__geoCleanup = null;
  }
  if (typeof container?.__vizCleanup === "function") {
    try { container.__vizCleanup(); } catch { /* ignore */ }
    container.__vizCleanup = null;
  }
  if (container?._clockTimer) {
    clearInterval(container._clockTimer);
    container._clockTimer = null;
  }
  if (container?._carouselTimer) {
    clearInterval(container._carouselTimer);
    container._carouselTimer = null;
  }
  if (container?._echartsInstance) {
    try { container._echartsInstance.dispose(); } catch { /* ignore */ }
    container._echartsInstance = null;
  }
  const pal = readThemePalette(container);
  const code = (widget.dataConfig || {}).datasetCode || "";
  const rows = (datasetsMap[code] && datasetsMap[code].rows) || [];

  if (isGeoEngineWidget(widget.type)) {
    renderGeoEngineWidget(container, widget, rows, pal, opts);
    return;
  }
  if (isVizEngineWidget(widget.type)) {
    renderVizEngineWidget(container, widget, rows, pal, opts);
    return;
  }

  if (widget.type === "ts_curve") {
    renderTimeSeriesCurve(container, widget, rows, pal, opts);
    return;
  }

  if (isScreenProWidget(widget.type)) {
    renderScreenProWidget(container, widget, rows, pal, opts);
    _applyWidgetTabIndex(container, widget);
    return;
  }

  if (String(widget.type || "").startsWith("ctrl_")) {
    _renderInteractiveControlWidget(container, widget, rows, pal, opts);
    _applyWidgetTabIndex(container, widget);
    return;
  }

  // v18.1 + v18.2 曲线或柱状图开启数据直改/拖拽时强制走自研交互式 Canvas 编辑器
  if (widget.type === "line" && widget.editConfig?.enabled && widget.editConfig?.dragCurve && opts?.interactive !== false) {
    return renderLineChart(container, widget, rows, pal, opts);
  }
  if (widget.type === "bar" && widget.editConfig?.enabled && opts?.interactive !== false) {
    return renderBarChart(container, widget, rows, pal, opts);
  }

  if (_tryRenderWithLocalECharts(container, widget, rows, pal, opts)) return;

  switch (widget.type) {
    case "title": return renderTitleWidget(container, widget);
    case "clock": return renderClockWidget(container);
    case "marquee": return renderMarqueeWidget(container, widget);
    case "filter": {
      const r = renderFilterWidget(container, widget, opts);
      _applyWidgetTabIndex(container, widget);
      return r;
    }
    case "image": return renderImageWidget(container, widget);
    case "iframe": return renderIframeWidget(container, widget);
    case "status": return renderStatusLampWidget(container, widget, rows);
    case "kpi": return renderKpiCard(container, widget, rows, pal, opts);
    case "line": return renderLineChart(container, widget, rows, pal, opts);
    case "bar": return renderBarChart(container, widget, rows, pal, opts);
    case "pie": return renderPieChart(container, widget, rows, pal, opts);
    case "gauge": return renderGaugeChart(container, widget, rows, pal);
    case "radar": return renderRadarChart(container, widget, rows, pal);
    case "funnel": return renderFunnelChart(container, widget, rows, pal, opts);
    case "scatter": return renderScatterChart(container, widget, rows, pal);
    case "liquid": return renderLiquidChart(container, widget, rows, pal);
    case "wordcloud": return renderWordCloud(container, widget, rows, pal);
    case "progress": return renderProgressList(container, widget, rows, pal, opts);
    case "map": return renderGeoMap(container, widget, rows, pal, opts);
    case "combo": return renderComboChart(container, widget, rows, pal, opts);
    case "carousel_card": return renderCarouselCard(container, widget, rows, pal);
    case "table": return renderTableWidget(container, widget, rows, opts);
    case "textbox": {
      const st = widget.style || {};
      const txt = String(st.text ?? widget.title ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
      const isTrans = st.transparent || st.bg === "transparent";
      const bg = isTrans ? "transparent" : _safeCssColorCh(st.bg, "#F8FAFC");
      const bw = isTrans ? 0 : Math.max(0, Math.min(12, Number(st.borderWidth ?? 1.5)));
      const bcol = isTrans ? "transparent" : _safeCssColorCh(st.borderColor, "#2563EB");
      const tcol = _safeCssColorCh(st.color || st.textColor, pal.text);
      const bstyle = ["solid", "dashed", "dotted", "double", "none"].includes(st.borderStyle) ? st.borderStyle : "solid";
      const align = ["left", "center", "right"].includes(st.align) ? st.align : (isTrans ? "center" : "left");
      container.innerHTML = `<div style="width:100%;height:100%;padding:4px 8px;display:flex;align-items:center;justify-content:${align === "center" ? "center" : align === "right" ? "flex-end" : "flex-start"};text-align:${align};overflow:auto;background:${bg};color:${tcol};border:${bw}px ${bstyle} ${bcol};border-radius:4px;font-size:${Number(st.fontSize || 13)}px;line-height:1.45;">${txt || "—"}</div>`;
      return;
    }
    case "stamp": {
      const st = widget.style || {};
      const txt = String(st.text ?? widget.title ?? "已审核").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const scol = _safeCssColorCh(st.color, "#DC2626");
      container.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;"><span style="padding:4px 14px;border:2px solid ${scol};color:${scol};border-radius:6px;font-weight:700;font-size:16px;transform:rotate(-8deg);">${txt}</span></div>`;
      return;
    }
    case "shape": {
      const st = widget.style || {};
      const cw = Math.max(40, container.clientWidth || Number(widget.w || 180));
      const ch = Math.max(24, container.clientHeight || Number(widget.h || 80));
      const isDark = pal?.dark !== false;
      const svg = renderDocShapeSvg({
        shapeType: st.shapeType || "rect",
        w: cw,
        h: ch,
        bg: st.bg !== undefined && st.bg !== "" ? st.bg : (isDark ? "rgba(37,99,235,0.18)" : "#EFF6FF"),
        borderColor: st.borderColor ?? (isDark ? "#38BDF8" : "#2563EB"),
        borderWidth: st.borderWidth ?? 2,
        borderStyle: st.borderStyle || "solid",
        color: st.color || (isDark ? "#E2E8F0" : "#1E3A8A"),
        text: st.text || "",
        rotate: Number(st.rotate || 0),
        opacity: st.opacity,
        fontSize: st.fontSize || 13,
        showText: true,
      });
      container.innerHTML = `<div style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;">${svg}</div>`;
      return;
    }
    case "decoration": {
      renderScreenDecoration(container, widget);
      return;
    }
    default:
      container.innerHTML = '<div style="margin:auto;color:var(--text-tertiary);">—</div>';
  }
}

/* ==================== v18.0 Qt Signal-Slot 15 种交互与实时值控件渲染器 ==================== */
function _escCtrlHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _renderInteractiveControlWidget(container, widget, rows, pal, opts = {}) {
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const rt = opts.runtime || null;
  const interactive = opts.interactive === true;
  const emit = (sig, payload) => {
    if (!interactive) return;
    if (typeof opts.onSignal === "function") opts.onSignal(widget, sig, payload);
  };
  const _readPreviewVar = (rawRef) => {
    const ref = String(rawRef || "").trim();
    if (!ref) return undefined;
    if (rt && typeof rt.getVar === "function") return rt.getVar(ref);
    const sv = opts.screenVars && typeof opts.screenVars === "object" ? opts.screenVars : {};
    const gv = (typeof globalThis !== "undefined" && globalThis.__REPORT_MEM_BUS?.vars) || {};
    const isGlobal = ref.startsWith("global.") || ref.startsWith("globals.");
    const clean = ref.replace(/^(globals?|vars?)\./, "");
    const pick = (obj, path) => String(path).split(".").reduce((acc, k) => (acc != null && typeof acc === "object" ? acc[k] : undefined), obj);
    if (isGlobal) {
      const v = pick(gv, clean);
      return v !== undefined ? v : pick(sv, clean);
    }
    const v = pick(sv, clean);
    return v !== undefined ? v : pick(gv, clean);
  };
  const getCurVal = (fallback) => {
    if (st.bindVar) {
      const bv = _readPreviewVar(st.bindVar);
      if (bv !== undefined) return bv;
    }
    if (rt && Object.prototype.hasOwnProperty.call(rt.widgetValues, widget.id)) {
      return rt.widgetValues[widget.id];
    }
    return fallback;
  };
  const isDisabled = Boolean(rt?.widgetFlags?.[widget.id]?.disabled) || Boolean(st.bindVar && st.bindMode === "read");

  const resolvePreviewVars = (rawTpl) => {
    const s = String(rawTpl ?? "");
    if (!s.includes("{{")) return s;
    if (rt && typeof rt.resolveTemplate === "function") return rt.resolveTemplate(s, {});
    return s.replace(/\{\{\s*((?:globals?|vars?)\.[a-zA-Z0-9_.]+)\s*\}\}/g, (_, expr) => {
      const v = _readPreviewVar(expr);
      if (v !== undefined && v !== null && v !== "") {
        return typeof v === "object" ? JSON.stringify(v) : String(v);
      }
      return expr.endsWith("._ui_state") ? "运行态" : "—";
    });
  };

  if (widget.type === "ctrl_label") {
    const mode = st.valueMode || "signal";
    const rawFallback = st.template ?? st.text ?? st.defaultText ?? "—";
    let displayVal = "";
    if (mode === "db") {
      const fld = dc.valueField || dc.yField || (rows[0] ? Object.keys(rows[0])[0] : "");
      const nums = rows.map((r) => Number(r?.[fld])).filter((n) => !Number.isNaN(n));
      if (nums.length) {
        const agg = st.agg || "sum";
        const v = agg === "avg" ? nums.reduce((a, b) => a + b, 0) / nums.length
          : agg === "max" ? Math.max(...nums)
          : agg === "min" ? Math.min(...nums)
          : agg === "first" ? nums[0]
          : nums.reduce((a, b) => a + b, 0);
        displayVal = v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
      } else if (rows[0] && fld) {
        displayVal = String(rows[0][fld] ?? "—");
      } else {
        displayVal = resolvePreviewVars(rawFallback) || "—";
      }
      if (rt && Object.prototype.hasOwnProperty.call(rt.widgetValues, widget.id) && rt.widgetValues[widget.id] !== "") {
        displayVal = String(rt.widgetValues[widget.id]);
      }
    } else if (st.bindVar) {
      const bv = getCurVal(rawFallback);
      displayVal = bv === undefined || bv === null || bv === "" ? "—" : (typeof bv === "object" ? JSON.stringify(bv) : String(bv));
    } else if (mode === "expr" || String(rawFallback).includes("{{")) {
      const runtimeVal = rt && Object.prototype.hasOwnProperty.call(rt.widgetValues, widget.id) ? rt.widgetValues[widget.id] : undefined;
      displayVal = runtimeVal !== undefined && runtimeVal !== "" ? String(runtimeVal) : resolvePreviewVars(rawFallback);
    } else {
      const v = getCurVal(rawFallback);
      displayVal = v === undefined || v === null || v === "" ? (resolvePreviewVars(rawFallback) || "—") : String(v);
    }
    const accent = st.accentColor || pal.accent || "#38BDF8";
    const fullText = `${st.prefix || ""}${displayVal}${st.suffix || ""}`;
    const lblTitle = String(st.label || "").trim();
    const align = st.align === "center" ? "center" : st.align === "right" ? "flex-end" : "flex-start";
    const canEditLbl = Boolean(interactive && widget.editConfig?.enabled && dc.datasetCode && rows.length && typeof opts.onRequestWriteback === "function");
    container.innerHTML = `
      <div class="qctrl-label ${canEditLbl ? "is-cell-editable" : ""}" style="color:${accent};display:flex;flex-direction:column;justify-content:center;align-items:${align};${canEditLbl ? "cursor:pointer;" : ""}">
        ${lblTitle ? `<div class="qctrl-label-head">${_escCtrlHtml(lblTitle)}</div>` : ""}
        <div class="qctrl-label-val mono" title="${_escCtrlHtml(fullText)}">${_escCtrlHtml(fullText)}</div>
      </div>
    `;
    if (canEditLbl) {
      container.querySelector(".qctrl-label")?.addEventListener("dblclick", () => {
        const fld = dc.valueField || dc.yField || Object.keys(rows[0])[0];
        opts.onRequestWriteback({ widget, field: fld, oldValue: rows[0][fld], row: rows[0], rowIndex: 0, pkField: widget.editConfig?.pkField || "" });
      });
    }
    return;
  }

  if (widget.type === "ctrl_select") {
    let options = Array.isArray(st.options) ? st.options : [];
    if (!options.length && rows.length) {
      const fld = dc.xField || dc.valueField || Object.keys(rows[0])[0];
      options = [...new Set(rows.map((r) => String(r?.[fld] ?? "")).filter(Boolean))];
    }
    const normOpts = options.map((o) => (o && typeof o === "object" ? { label: String(o.label ?? o.value ?? ""), value: String(o.value ?? "") } : { label: String(o), value: String(o) }));
    const cur = getCurVal(st.defaultValue ?? (normOpts[0]?.value || ""));
    const isMulti = Boolean(st.multiple);
    const curStr = String(cur ?? "");
    const selectedSet = new Set(Array.isArray(cur) ? cur.map(String) : curStr.split(",").filter(Boolean));
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <div class="qctrl-inline">
        ${st.label ? `<span class="qctrl-lbl">${_escCtrlHtml(st.label)}</span>` : ""}
        <select class="ctrl-select qctrl-fill" ${tabAttr} ${isMulti ? "multiple" : ""} ${isDisabled || !interactive ? "disabled" : ""}>
          ${normOpts.map((o) => `<option value="${_escCtrlHtml(o.value)}" ${(isMulti ? selectedSet.has(o.value) : curStr === o.value) ? "selected" : ""}>${_escCtrlHtml(o.label)}</option>`).join("")}
        </select>
      </div>
    `;
    const sel = container.querySelector("select");
    sel?.addEventListener("change", () => {
      if (isMulti) {
        const vals = [...sel.selectedOptions].map((o) => o.value);
        emit("onChange", { value: vals.join(","), values: vals, label: [...sel.selectedOptions].map((o) => o.textContent).join(",") });
      } else {
        const opt = sel.selectedOptions[0];
        emit("onChange", { value: sel.value, label: opt?.textContent || sel.value, values: [sel.value] });
      }
    });
    return;
  }

  if (widget.type === "ctrl_date" || widget.type === "ctrl_time") {
    const isDate = widget.type === "ctrl_date";
    const cur = String(getCurVal(st.defaultValue || (isDate ? "2026-12-02" : "09:00:00")));
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <div class="qctrl-inline">
        ${st.label ? `<span class="qctrl-lbl">${_escCtrlHtml(st.label)}</span>` : ""}
        <input type="${isDate ? "date" : "time"}" ${isDate ? "" : 'step="1"'} class="ctrl-input mono qctrl-fill" ${tabAttr} value="${_escCtrlHtml(cur)}" ${isDisabled || !interactive ? "disabled" : ""} />
      </div>
    `;
    const inp = container.querySelector("input");
    inp?.addEventListener("change", () => emit("onChange", { value: inp.value, label: inp.value }));
    return;
  }

  if (widget.type === "ctrl_input" || widget.type === "ctrl_textarea") {
    const cur = String(getCurVal(st.defaultValue ?? ""));
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    if (widget.type === "ctrl_textarea") {
      container.innerHTML = `<textarea class="ctrl-textarea qctrl-fill" style="width:100%;height:100%;resize:none;" placeholder="${_escCtrlHtml(st.placeholder || "")}" ${tabAttr} ${isDisabled || !interactive ? "disabled" : ""}>${_escCtrlHtml(cur)}</textarea>`;
    } else {
      const dlId = `qdl_${String(widget.id || "inp").replace(/[^a-zA-Z0-9_-]/g, "")}`;
      let suggs = Array.isArray(st.suggestions) ? st.suggestions.map(String) : [];
      if (!suggs.length && rows.length && (st.autocompleteField || dc.xField)) {
        const af = st.autocompleteField || dc.xField;
        suggs = [...new Set(rows.map((r) => String(r?.[af] ?? "").trim()).filter(Boolean))].slice(0, 40);
      }
      const listAttr = suggs.length ? `list="${dlId}"` : "";
      const dlHtml = suggs.length ? `<datalist id="${dlId}">${suggs.map((s) => `<option value="${_escCtrlHtml(s)}"></option>`).join("")}</datalist>` : "";
      container.innerHTML = `
        <div class="qctrl-inline">
          ${st.label ? `<span class="qctrl-lbl">${_escCtrlHtml(st.label)}</span>` : ""}
          <input type="text" class="ctrl-input qctrl-fill" value="${_escCtrlHtml(cur)}" placeholder="${_escCtrlHtml(st.placeholder || st.inputMask || "")}" ${listAttr} ${tabAttr} ${isDisabled || !interactive ? "disabled" : ""} />
          ${dlHtml}
        </div>
      `;
    }
    const inp = container.querySelector("input, textarea");
    const applyMask = (raw) => {
      const mask = String(st.inputMask || "").trim();
      if (!mask || !raw) return raw;
      const clean = raw.replace(/[^a-zA-Z0-9]/g, "");
      let out = "";
      let ci = 0;
      for (let i = 0; i < mask.length && ci < clean.length; i += 1) {
        const m = mask[i];
        if (m === "9" || m === "0") {
          while (ci < clean.length && !/\d/.test(clean[ci])) ci += 1;
          if (ci < clean.length) out += clean[ci++];
        } else if (m === "A" || m === "a") {
          while (ci < clean.length && !/[a-zA-Z]/.test(clean[ci])) ci += 1;
          if (ci < clean.length) out += m === "A" ? clean[ci++].toUpperCase() : clean[ci++].toLowerCase();
        } else {
          out += m;
        }
      }
      return out || raw;
    };
    const validateVal = (val) => {
      const vt = String(st.validatorType || "none").toLowerCase();
      if (vt === "none" || val === "") return { ok: true, msg: "" };
      if (vt === "int") {
        if (!/^-?\d+$/.test(val)) return { ok: false, msg: "须为整数" };
        const n = Number(val);
        if (st.min !== undefined && st.min !== "" && n < Number(st.min)) return { ok: false, msg: `不能小于 ${st.min}` };
        if (st.max !== undefined && st.max !== "" && n > Number(st.max)) return { ok: false, msg: `不能大于 ${st.max}` };
      } else if (vt === "double") {
        if (!/^-?\d+(\.\d+)?$/.test(val)) return { ok: false, msg: "须为数值" };
        const n = Number(val);
        if (st.min !== undefined && st.min !== "" && n < Number(st.min)) return { ok: false, msg: `不能小于 ${st.min}` };
        if (st.max !== undefined && st.max !== "" && n > Number(st.max)) return { ok: false, msg: `不能大于 ${st.max}` };
      } else if (vt === "ip") {
        const parts = val.split(".");
        const okIp = parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
        if (!okIp) return { ok: false, msg: "IPv4 格式错误" };
      } else if (vt === "regex" && st.pattern) {
        try {
          if (!new RegExp(st.pattern).test(val)) return { ok: false, msg: `不匹配规则 ${st.pattern}` };
        } catch { /* ignore invalid regex */ }
      }
      return { ok: true, msg: "" };
    };
    const syncValidity = (notify = true) => {
      if (!inp || widget.type !== "ctrl_input") return true;
      const res = validateVal(inp.value);
      inp.classList.toggle("is-invalid", !res.ok);
      inp.title = res.ok ? "" : res.msg;
      if (notify) emit("onValidityChange", { valid: res.ok, value: inp.value, message: res.msg });
      return res.ok;
    };
    if (widget.type === "ctrl_input") syncValidity(false);
    inp?.addEventListener("input", () => {
      if (widget.type === "ctrl_input" && st.inputMask) {
        const masked = applyMask(inp.value);
        if (masked !== inp.value) inp.value = masked;
      }
      syncValidity(true);
    });
    inp?.addEventListener("change", () => {
      if (syncValidity(true)) emit("onChange", { value: inp.value, label: inp.value });
    });
    inp?.addEventListener("blur", () => {
      if (syncValidity(false)) emit("onBlur", { value: inp.value, label: inp.value });
    });
    inp?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && widget.type === "ctrl_input" && syncValidity(true)) {
        emit("onEnter", { value: inp.value, label: inp.value });
      }
    });
    return;
  }

  if (widget.type === "ctrl_checkbox" || widget.type === "ctrl_switch") {
    const checked = Boolean(getCurVal(st.defaultValue ?? true));
    const isSw = widget.type === "ctrl_switch";
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <label class="qctrl-check ${isSw ? "is-switch" : ""}">
        <input type="checkbox" ${tabAttr} ${checked ? "checked" : ""} ${isDisabled || !interactive ? "disabled" : ""} />
        ${isSw ? '<span class="qctrl-sw-track"></span>' : ""}
        <span>${_escCtrlHtml(st.label || widget.title || "开关")}</span>
      </label>
    `;
    const chk = container.querySelector("input");
    chk?.addEventListener("change", () => {
      const payload = { value: chk.checked, checked: chk.checked, label: chk.checked ? "已开启" : "已关闭" };
      emit(isSw ? "onToggle" : "onChange", payload);
    });
    return;
  }

  if (widget.type === "ctrl_slider") {
    const minV = Number(st.min ?? 0);
    const maxV = Number(st.max ?? 100);
    const stepV = Number(st.step ?? 1);
    const cur = Number(getCurVal(st.defaultValue ?? Math.round((minV + maxV) / 2)));
    const unit = st.unit || "";
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <div class="qctrl-inline">
        ${st.label ? `<span class="qctrl-lbl">${_escCtrlHtml(st.label)}</span>` : ""}
        <input type="range" class="qctrl-slider" ${tabAttr} min="${minV}" max="${maxV}" step="${stepV}" value="${cur}" ${isDisabled || !interactive ? "disabled" : ""} />
        <span class="qctrl-slider-val mono">${cur}${_escCtrlHtml(unit)}</span>
      </div>
    `;
    const rng = container.querySelector("input");
    const valEl = container.querySelector(".qctrl-slider-val");
    rng?.addEventListener("input", () => {
      const n = Number(rng.value);
      if (valEl) valEl.textContent = `${n}${unit}`;
      emit("onInput", { value: n, label: `${n}${unit}` });
    });
    rng?.addEventListener("change", () => {
      const n = Number(rng.value);
      if (valEl) valEl.textContent = `${n}${unit}`;
      emit("onChange", { value: n, label: `${n}${unit}` });
    });
    return;
  }

  if (widget.type === "ctrl_radio" || widget.type === "ctrl_tabs") {
    let rawList = widget.type === "ctrl_tabs" ? (st.tabs || []) : (st.options || []);
    if (widget.type === "ctrl_tabs" && st.tabSource === "dataset" && rows.length) {
      const kFld = st.tabKeyField || dc.xField || Object.keys(rows[0])[0];
      const lFld = st.tabLabelField || kFld;
      const seen = new Set();
      rawList = [];
      for (const r of rows) {
        const k = String(r?.[kFld] ?? "").trim();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        rawList.push({ key: k, value: k, label: String(r?.[lFld] ?? k) });
        if (rawList.length >= 30) break;
      }
    }
    const list = rawList.map((o) => (o && typeof o === "object" ? { label: String(o.label ?? o.value ?? o.key ?? ""), value: String(o.value ?? o.key ?? o.label ?? "") } : { label: String(o), value: String(o) }));
    const cur = String(getCurVal(st.defaultValue ?? st.activeTab ?? (list[0]?.value || "")));
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <div class="qctrl-seg-group">
        ${list.map((o) => `<button type="button" class="qctrl-seg-btn ${o.value === cur ? "active" : ""}" ${tabAttr} data-qval="${_escCtrlHtml(o.value)}" ${isDisabled || !interactive ? "disabled" : ""}>${_escCtrlHtml(o.label)}</button>`).join("")}
      </div>
    `;
    container.querySelectorAll("[data-qval]").forEach((btn) => {
      btn.addEventListener("click", () => {
        container.querySelectorAll("[data-qval]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const val = btn.dataset.qval;
        emit(widget.type === "ctrl_tabs" ? "onTabChange" : "onChange", { value: val, tabKey: val, label: btn.textContent });
      });
    });
    return;
  }

  if (widget.type === "ctrl_button") {
    const variant = st.variant || "primary";
    const loading = Boolean(rt?.widgetFlags?.[widget.id]?.loading);
    const actCode = String(st.actionCode || "").trim();
    const actDisabled = Boolean(actCode && rt?.isActionDisabled?.(actCode));
    const btnCls = variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-danger" : variant === "warn" ? "btn-warn" : "";
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <button type="button" class="btn qctrl-btn ${btnCls}" ${tabAttr} ${isDisabled || actDisabled || loading || !interactive ? "disabled" : ""}>
        ${loading ? "执行中…" : _escCtrlHtml(st.text || widget.title || "执行")}
      </button>
    `;
    container.querySelector("button")?.addEventListener("click", () => {
      const pl = { value: st.text || widget.title || "click", label: st.text || widget.title || "" };
      if (actCode && rt?.execAction) rt.execAction(actCode, pl);
      emit("onClick", pl);
    });
    return;
  }

  if (widget.type === "ctrl_tree") {
    let nodes = Array.isArray(st.nodes) ? st.nodes : [];
    if (!nodes.length && rows.length) {
      const f0 = dc.xField || Object.keys(rows[0])[0];
      nodes = [...new Set(rows.map((r) => String(r?.[f0] ?? "")).filter(Boolean))].map((v, i) => ({ id: `n_${i}`, label: v, value: v }));
    }
    const activeNodeId = String(rt?.widgetFlags?.[widget.id]?.activeNodeId || "");
    const renderBranch = (arr, depth = 0) =>
      arr
        .map((n) => {
          const kids = Array.isArray(n.children) && n.children.length ? renderBranch(n.children, depth + 1) : "";
          const isAct = activeNodeId && activeNodeId === String(n.id);
          return `
            <div class="qctrl-tree-item">
              <div class="qctrl-tree-row ${isAct ? "active" : ""}" style="padding-left:${8 + depth * 14}px;" data-nid="${_escCtrlHtml(n.id)}" data-nval="${_escCtrlHtml(n.value ?? n.label)}" data-nlbl="${_escCtrlHtml(n.label)}">
                <span class="qctrl-tree-dot" ${kids ? 'data-tree-toggle="1" style="cursor:pointer;"' : ""}>${kids ? "▾" : "•"}</span>
                <span>${_escCtrlHtml(n.label)}</span>
              </div>
              ${kids ? `<div class="qctrl-tree-kids">${kids}</div>` : ""}
            </div>
          `;
        })
        .join("");
    container.innerHTML = `
      <div class="qctrl-tree-wrap">
        <input type="search" class="ctrl-input qctrl-tree-search" placeholder="筛选树节点..." ${!interactive ? "disabled" : ""} />
        <div class="qctrl-tree-body">${renderBranch(nodes)}</div>
      </div>
    `;
    const searchInp = container.querySelector(".qctrl-tree-search");
    searchInp?.addEventListener("input", () => {
      const kw = searchInp.value.trim().toLowerCase();
      container.querySelectorAll(".qctrl-tree-row").forEach((r) => {
        const hit = !kw || (r.dataset.nlbl || "").toLowerCase().includes(kw);
        r.style.display = hit ? "" : "none";
      });
    });
    container.querySelectorAll('[data-tree-toggle="1"]').forEach((dot) => {
      dot.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const itemEl = dot.closest(".qctrl-tree-item");
        const kidsEl = itemEl?.querySelector(":scope > .qctrl-tree-kids");
        if (!kidsEl) return;
        const collapsed = kidsEl.style.display !== "none";
        kidsEl.style.display = collapsed ? "none" : "";
        dot.textContent = collapsed ? "▸" : "▾";
      });
    });
    container.querySelectorAll(".qctrl-tree-row").forEach((r) => {
      r.addEventListener("click", () => {
        container.querySelectorAll(".qctrl-tree-row").forEach((x) => x.classList.remove("active"));
        r.classList.add("active");
        if (rt) {
          rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), activeNodeId: r.dataset.nid };
        }
        emit("onNodeClick", { id: r.dataset.nid, value: r.dataset.nval, label: r.dataset.nlbl });
      });
      r.addEventListener("dblclick", () => {
        emit("onNodeDblClick", { id: r.dataset.nid, value: r.dataset.nval, label: r.dataset.nlbl });
      });
    });
    return;
  }

  if (widget.type === "ctrl_timer") {
    const sec = Math.max(1, Number(st.intervalSec || 5));
    const running = Boolean(rt?.widgetFlags?.[widget.id]?.timerRunning);
    container.innerHTML = `
      <div class="qctrl-inline">
        <span class="qctrl-lbl">⏱ ${_escCtrlHtml(st.label || "定时")} (${sec}s)</span>
        <button type="button" class="btn btn-xs ${running ? "btn-primary" : ""}" ${!interactive ? "disabled" : ""}>${running ? "运行中 · 暂停" : "启动"}</button>
      </div>
    `;
    container.querySelector("button")?.addEventListener("click", () => {
      if (rt) rt.toggleTimerWidget(widget);
    });
    return;
  }

  if (widget.type === "ctrl_log") {
    const logs = (rt?.widgetLogs?.[widget.id] || []);
    container.innerHTML = `
      <div class="qctrl-log-wrap">
        <div class="qctrl-log-bar">
          <span>实时执行回显 (${logs.length})</span>
          <button type="button" class="btn btn-xs btn-ghost" data-qlog-clear ${!interactive ? "disabled" : ""}>清空</button>
        </div>
        <div class="qctrl-log-body mono">
          ${logs.length
            ? logs.map((l) => `<div class="qctrl-log-line is-${_escCtrlHtml(l.level || "info")}"><span class="qctrl-log-ts">[${_escCtrlHtml(l.ts)}]</span> ${_escCtrlHtml(l.text)}</div>`).join("")
            : '<div style="color:#64748B;">等待按钮触发后台指令或接收 Web 消息…</div>'}
        </div>
      </div>
    `;
    const bodyEl = container.querySelector(".qctrl-log-body");
    if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
    container.querySelector("[data-qlog-clear]")?.addEventListener("click", () => {
      if (rt) {
        rt.widgetLogs[widget.id] = [];
        _renderInteractiveControlWidget(container, widget, rows, pal, opts);
      }
    });
    return;
  }

  if (widget.type === "ctrl_spinbox") {
    const minV = Number(st.min ?? 0);
    const maxV = Number(st.max ?? 100);
    const stepV = Number(st.step ?? 1) || 1;
    const decimals = Math.max(0, Math.min(4, Number(st.decimals ?? (Number.isInteger(stepV) ? 0 : 1))));
    const cur = Number(getCurVal(st.defaultValue ?? minV));
    const unit = st.unit || "";
    const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";
    container.innerHTML = `
      <div class="qctrl-inline qctrl-spinbox">
        ${st.label ? `<span class="qctrl-lbl">${_escCtrlHtml(st.label)}</span>` : ""}
        <button type="button" class="btn btn-xs qctrl-spin-btn" data-spin="-1" ${isDisabled || !interactive ? "disabled" : ""}>−</button>
        <input type="number" class="ctrl-input mono qctrl-spin-inp" ${tabAttr} min="${minV}" max="${maxV}" step="${stepV}" value="${Number.isFinite(cur) ? cur.toFixed(decimals) : minV}" ${isDisabled || !interactive ? "disabled" : ""} />
        <button type="button" class="btn btn-xs qctrl-spin-btn" data-spin="1" ${isDisabled || !interactive ? "disabled" : ""}>+</button>
        ${unit ? `<span class="qctrl-unit mono">${_escCtrlHtml(unit)}</span>` : ""}
      </div>
    `;
    const inp = container.querySelector(".qctrl-spin-inp");
    const commitVal = (raw) => {
      let n = Number(raw);
      if (!Number.isFinite(n)) n = minV;
      n = Math.max(minV, Math.min(maxV, n));
      n = Number(n.toFixed(decimals));
      if (inp) inp.value = n.toFixed(decimals);
      emit("onChange", { value: n, label: `${n}${unit}` });
    };
    container.querySelectorAll("[data-spin]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dir = Number(btn.dataset.spin);
        commitVal((Number(inp?.value || cur) || 0) + dir * stepV);
      });
    });
    inp?.addEventListener("change", () => commitVal(inp.value));
    return;
  }

  if (widget.type === "ctrl_progress_bar") {
    const minV = Number(st.min ?? 0);
    const maxV = Math.max(minV + 1, Number(st.max ?? 100));
    const warnV = Number(st.warnVal ?? 75);
    const dangerV = Number(st.dangerVal ?? 90);
    const unit = st.unit || "%";
    let rawV = getCurVal(st.defaultValue ?? 50);
    if (st.valueMode === "db" && rows.length) {
      const fld = dc.valueField || dc.yField || Object.keys(rows[0])[0];
      const n = Number(rows[0][fld]);
      if (Number.isFinite(n)) rawV = n;
    }
    const numV = Number(rawV);
    const val = Number.isFinite(numV) ? numV : minV;
    const pct = Math.max(0, Math.min(100, ((val - minV) / (maxV - minV)) * 100));
    const lvl = val >= dangerV ? "danger" : val >= warnV ? "warn" : "ok";
    const canEditProg = Boolean(interactive && widget.editConfig?.enabled && dc.datasetCode && rows.length && typeof opts.onRequestWriteback === "function");
    container.innerHTML = `
      <div class="qctrl-progress ${canEditProg ? "is-cell-editable" : ""}">
        <div class="qctrl-progress-head">
          <span class="qctrl-lbl">${_escCtrlHtml(st.label || widget.title || "进度")}</span>
          <span class="qctrl-progress-val mono is-${lvl}">${val.toFixed(Number.isInteger(val) ? 0 : 1)}${_escCtrlHtml(unit)}</span>
        </div>
        <div class="qctrl-progress-track">
          <div class="qctrl-progress-fill is-${lvl}" style="width:${pct.toFixed(1)}%;"></div>
        </div>
      </div>
    `;
    if (canEditProg) {
      container.querySelector(".qctrl-progress")?.addEventListener("dblclick", () => {
        const fld = dc.valueField || dc.yField || Object.keys(rows[0])[0];
        opts.onRequestWriteback({ widget, field: fld, oldValue: rows[0][fld], row: rows[0], rowIndex: 0, pkField: widget.editConfig?.pkField || "" });
      });
    }
    return;
  }

  if (widget.type === "ctrl_led") {
    const rawSt = String(getCurVal(st.status || "ok") || "ok").toLowerCase();
    const mapTone = (v) => {
      if (["danger", "red", "alarm", "error", "告警", "故障", "2"].includes(v)) return "danger";
      if (["warn", "yellow", "amber", "预警", "警告", "1"].includes(v)) return "warn";
      if (["info", "blue", "运行", "待机"].includes(v)) return "info";
      if (["off", "gray", "grey", "停止", "关闭", "false", "0"].includes(v)) return "off";
      return "ok";
    };
    const tone = mapTone(rawSt);
    const blink = Boolean(st.blink) || tone === "danger";
    const lblMap = { ok: "正常", warn: "预警", danger: "告警", info: "运行", off: "离线" };
    const lblText = st.label ? `${st.label} · ${lblMap[tone]}` : lblMap[tone];
    container.innerHTML = `
      <div class="qctrl-led ${interactive ? "is-clickable" : ""}" data-led-tone="${tone}">
        <span class="qctrl-led-lamp is-${tone} ${blink ? "is-blink" : ""}"></span>
        <span class="qctrl-led-text">${_escCtrlHtml(lblText)}</span>
      </div>
    `;
    if (interactive) {
      container.querySelector(".qctrl-led")?.addEventListener("click", () => {
        emit("onClick", { value: tone, label: lblText });
      });
    }
    return;
  }

  if (widget.type === "ctrl_lcd") {
    const mode = st.valueMode || "signal";
    const decimals = Math.max(0, Math.min(4, Number(st.decimals ?? 1)));
    const hasPushed = Boolean(rt && Object.prototype.hasOwnProperty.call(rt.widgetValues || {}, widget.id) && rt.widgetValues[widget.id] !== undefined);
    let rawVal = "";
    if (hasPushed) {
      rawVal = rt.widgetValues[widget.id];
    } else if (mode === "db" && rows.length) {
      const fld = dc.valueField || dc.yField || Object.keys(rows[0])[0];
      rawVal = rows[0][fld];
    } else if (mode === "expr" && st.template) {
      rawVal = rt ? rt.resolveTemplate(st.template, {}) : st.template;
    } else {
      rawVal = getCurVal(st.defaultValue ?? st.defaultText ?? "0");
    }
    const n = Number(rawVal);
    const fmtText = Number.isFinite(n) && String(rawVal).trim() !== "" ? n.toFixed(decimals) : String(rawVal || "0.0");
    const color = st.color || "#22D3EE";
    const canEditLcd = Boolean(interactive && widget.editConfig?.enabled && dc.datasetCode && rows.length && typeof opts.onRequestWriteback === "function");
    container.innerHTML = `
      <div class="qctrl-lcd ${canEditLcd ? "is-cell-editable" : ""}" style="--lcd-color:${color};">
        <span class="qctrl-lcd-digits mono">${_escCtrlHtml(fmtText)}</span>
        ${st.unit ? `<span class="qctrl-lcd-unit mono">${_escCtrlHtml(st.unit)}</span>` : ""}
      </div>
    `;
    if (canEditLcd) {
      container.querySelector(".qctrl-lcd")?.addEventListener("dblclick", () => {
        const fld = dc.valueField || dc.yField || Object.keys(rows[0])[0];
        opts.onRequestWriteback({ widget, field: fld, oldValue: rows[0][fld], row: rows[0], rowIndex: 0, pkField: widget.editConfig?.pkField || "" });
      });
    }
    return;
  }

  if (widget.type === "ctrl_date_range") {
    const presets = [
      { id: "1h", label: "近1h" },
      { id: "today", label: "今日" },
      { id: "7d", label: "近7日" },
      { id: "month", label: "本月" },
    ];
    const curPreset = String(rt?.widgetFlags?.[widget.id]?.preset || st.defaultPreset || "today");
    const calcRange = (pid) => {
      const now = new Date();
      const pad2 = (x) => String(x).padStart(2, "0");
      const fmtD = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      const end = fmtD(now);
      const s = new Date(now);
      if (pid === "7d") s.setDate(s.getDate() - 6);
      else if (pid === "month") s.setDate(1);
      else if (pid === "1h") return { start: `${end} ${pad2(Math.max(0, now.getHours() - 1))}:00`, end: `${end} ${pad2(now.getHours())}:${pad2(now.getMinutes())}` };
      return { start: fmtD(s), end };
    };
    const initR = calcRange(curPreset);
    container.innerHTML = `
      <div class="qctrl-daterange">
        <div class="qctrl-seg-group">
          ${presets.map((p) => `<button type="button" class="qctrl-seg-btn ${p.id === curPreset ? "active" : ""}" data-dr-p="${p.id}" ${isDisabled || !interactive ? "disabled" : ""}>${p.label}</button>`).join("")}
        </div>
        <span class="qctrl-dr-badge mono">${initR.start} ~ ${initR.end}</span>
      </div>
    `;
    const badge = container.querySelector(".qctrl-dr-badge");
    container.querySelectorAll("[data-dr-p]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.drP;
        const rng = calcRange(pid);
        container.querySelectorAll("[data-dr-p]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        if (badge) badge.textContent = `${rng.start} ~ ${rng.end}`;
        if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), preset: pid };
        emit("onChange", { value: `${rng.start}~${rng.end}`, start: rng.start, end: rng.end, preset: pid, label: btn.textContent });
      });
    });
    return;
  }

  // ==================== v21.0 P0/P1/P2 Qt 进阶交互控件 ====================

  if (widget.type === "ctrl_tree_table") {
    const srcRows = rows.length ? rows : [
      { area: "华东片区", name: "1号主变", load_mw: 182.4, status: "正常" },
      { area: "华东片区", name: "2号主变", load_mw: 164.8, status: "正常" },
      { area: "华南片区", name: "储能阵列A", load_mw: 92.5, status: "预警" },
      { area: "华南片区", name: "光伏逆变B", load_mw: 76.2, status: "正常" },
    ];
    const allKeys = Object.keys(srcRows[0] || {});
    const grpFld = st.groupField && allKeys.includes(st.groupField) ? st.groupField : allKeys[0];
    const lblFld = st.labelField && allKeys.includes(st.labelField) ? st.labelField : (allKeys[1] || allKeys[0]);
    const extraCols = (Array.isArray(st.columns) && st.columns.length ? st.columns : allKeys.filter((k) => k !== grpFld && k !== lblFld).slice(0, 3));
    const actLbl = st.actionLabel !== undefined ? String(st.actionLabel) : "操控";
    const groups = new Map();
    srcRows.slice(0, 80).forEach((r, idx) => {
      const gk = String(r?.[grpFld] ?? "默认分组");
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push({ row: r, idx });
    });
    const collapsedSet = new Set(rt?.widgetFlags?.[widget.id]?.collapsedGroups || []);
    const activeVal = String(rt?.widgetFlags?.[widget.id]?.activeRowVal || "");
    const renderTreeTable = () => {
      let bodyHtml = "";
      groups.forEach((items, gk) => {
        const isCol = collapsedSet.has(gk);
        bodyHtml += `<tr class="qctrl-tt-group" data-tt-grp="${_escCtrlHtml(gk)}">
          <td colspan="${extraCols.length + (actLbl ? 2 : 1)}"><span class="qctrl-tt-arrow">${isCol ? "▸" : "▾"}</span><strong>${_escCtrlHtml(gk)}</strong> <span class="qctrl-tt-cnt mono">(${items.length})</span></td>
        </tr>`;
        if (!isCol) {
          items.forEach(({ row: r, idx }) => {
            const val = String(r?.[lblFld] ?? "");
            const isAct = activeVal && activeVal === val;
            bodyHtml += `<tr class="qctrl-tt-leaf ${isAct ? "active" : ""}" data-tt-idx="${idx}" data-tt-val="${_escCtrlHtml(val)}" data-tt-grpval="${_escCtrlHtml(gk)}">
              <td class="qctrl-tt-name">${_escCtrlHtml(val)}</td>
              ${extraCols.map((c) => `<td class="mono">${_escCtrlHtml(r?.[c] ?? "—")}</td>`).join("")}
              ${actLbl ? `<td class="qctrl-tt-act-cell"><button type="button" class="btn btn-xs btn-primary qctrl-tt-act" data-tt-act="${idx}" ${isDisabled || !interactive ? "disabled" : ""}>${_escCtrlHtml(actLbl)}</button></td>` : ""}
            </tr>`;
          });
        }
      });
      container.innerHTML = `
        <div class="qctrl-tree-table-wrap">
          <table class="qctrl-tree-table">
            <thead><tr><th>${_escCtrlHtml(lblFld)}</th>${extraCols.map((c) => `<th>${_escCtrlHtml(c)}</th>`).join("")}${actLbl ? "<th>操作</th>" : ""}</tr></thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
      `;
      container.querySelectorAll("[data-tt-grp]").forEach((tr) => {
        tr.addEventListener("click", () => {
          const gk = tr.dataset.ttGrp;
          if (collapsedSet.has(gk)) collapsedSet.delete(gk);
          else collapsedSet.add(gk);
          if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), collapsedGroups: [...collapsedSet] };
          renderTreeTable();
        });
      });
      container.querySelectorAll(".qctrl-tt-leaf").forEach((tr) => {
        tr.addEventListener("click", (ev) => {
          if (ev.target.closest("[data-tt-act]")) return;
          const idx = Number(tr.dataset.ttIdx);
          const row = srcRows[idx] || {};
          const val = tr.dataset.ttVal;
          if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), activeRowVal: val };
          container.querySelectorAll(".qctrl-tt-leaf").forEach((x) => x.classList.toggle("active", x === tr));
          emit("onNodeClick", { value: val, label: val, group: tr.dataset.ttGrpval, row });
        });
      });
      container.querySelectorAll("[data-tt-act]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const idx = Number(btn.dataset.ttAct);
          const row = srcRows[idx] || {};
          const val = String(row?.[lblFld] ?? "");
          emit("onRowAction", { value: val, label: val, action: actLbl, row });
        });
      });
    };
    renderTreeTable();
    return;
  }

  if (widget.type === "ctrl_split_button") {
    const variant = st.variant || "primary";
    const btnCls = variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-danger" : variant === "warn" ? "btn-warn" : "";
    const actCode = String(st.actionCode || "").trim();
    const actDisabled = Boolean(actCode && rt?.isActionDisabled?.(actCode));
    const menuItems = (Array.isArray(st.menuItems) && st.menuItems.length ? st.menuItems : [
      { value: "dry_run", label: "仅预演校验" },
      { value: "commit", label: "下发并固化" },
    ]).map((m) => (typeof m === "object" ? { value: String(m.value ?? m.label ?? ""), label: String(m.label ?? m.value ?? ""), actionCode: m.actionCode || "" } : { value: String(m), label: String(m), actionCode: "" }));
    const dis = isDisabled || actDisabled || !interactive;
    container.innerHTML = `
      <div class="qctrl-split-btn">
        <button type="button" class="btn qctrl-split-main ${btnCls}" ${dis ? "disabled" : ""}>${_escCtrlHtml(st.text || widget.title || "执行")}</button>
        <button type="button" class="btn qctrl-split-caret ${btnCls}" ${dis ? "disabled" : ""} title="更多动作">▾</button>
        <div class="qctrl-split-menu" hidden>
          ${menuItems.map((m, i) => `<button type="button" class="qctrl-split-item" data-sp-idx="${i}">${_escCtrlHtml(m.label)}</button>`).join("")}
        </div>
      </div>
    `;
    const menuEl = container.querySelector(".qctrl-split-menu");
    container.querySelector(".qctrl-split-main")?.addEventListener("click", () => {
      const pl = { value: st.text || "click", label: st.text || widget.title || "" };
      if (actCode && rt?.execAction) rt.execAction(actCode, pl);
      emit("onClick", pl);
    });
    container.querySelector(".qctrl-split-caret")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (menuEl) menuEl.hidden = !menuEl.hidden;
    });
    container.querySelectorAll("[data-sp-idx]").forEach((itemBtn) => {
      itemBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const item = menuItems[Number(itemBtn.dataset.spIdx)];
        if (menuEl) menuEl.hidden = true;
        if (!item) return;
        if (item.actionCode && rt?.execAction) rt.execAction(item.actionCode, item);
        emit("onMenuSelect", { value: item.value, label: item.label });
      });
    });
    return;
  }

  if (widget.type === "ctrl_status_bar") {
    const resolveTpl = (raw) => resolvePreviewVars(raw);
    const uiState = rt?.vars?._ui_state || st.stateLabel || "正常";
    const leftTxt = resolveTpl(st.leftText || "系统在线");
    const centerTxt = resolveTpl(st.centerText || `当前联锁状态：${uiState}`);
    const rightTxt = resolveTpl(st.rightText || "就绪");
    const clockTxt = st.showClock !== false ? new Date().toLocaleTimeString("zh-CN", { hour12: false }) : "";
    container.innerHTML = `
      <div class="qctrl-statusbar">
        <span class="qctrl-sb-left"><span class="qctrl-sb-dot"></span>${_escCtrlHtml(leftTxt)}</span>
        <span class="qctrl-sb-center">${_escCtrlHtml(centerTxt)}</span>
        <span class="qctrl-sb-right mono">${_escCtrlHtml(rightTxt)}${clockTxt ? ` · ${clockTxt}` : ""}</span>
      </div>
    `;
    return;
  }

  if (widget.type === "ctrl_dial") {
    const minV = Number(st.min ?? 0);
    const maxV = Math.max(minV + 1, Number(st.max ?? 100));
    const stepV = Math.max(0.01, Number(st.step ?? 5) || 1);
    const unit = st.unit || "";
    const accent = st.accentColor || "#38BDF8";
    const curVal = Math.max(minV, Math.min(maxV, Number(getCurVal(st.defaultValue ?? Math.round((minV + maxV) / 2))) || minV));
    const valToDeg = (v) => -135 + ((v - minV) / (maxV - minV)) * 270;
    const renderDialSvg = (val) => {
      const deg = valToDeg(val);
      const ratio = (val - minV) / (maxV - minV);
      const r = 42;
      const arcLen = 2 * Math.PI * r * 0.75;
      const dash = `${(arcLen * ratio).toFixed(1)} ${(arcLen * 2).toFixed(1)}`;
      return `
        <div class="qctrl-dial ${isDisabled || !interactive ? "is-disabled" : ""}">
          <svg viewBox="0 0 120 120" class="qctrl-dial-svg">
            <circle cx="60" cy="60" r="${r}" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="8" stroke-dasharray="${arcLen.toFixed(1)} 999" stroke-linecap="round" transform="rotate(135 60 60)"/>
            <circle cx="60" cy="60" r="${r}" fill="none" stroke="${accent}" stroke-width="8" stroke-dasharray="${dash}" stroke-linecap="round" transform="rotate(135 60 60)"/>
            <g transform="rotate(${deg.toFixed(1)} 60 60)">
              <circle cx="60" cy="60" r="26" fill="var(--bg-elevated)" stroke="var(--border)" stroke-width="1.5"/>
              <line x1="60" y1="60" x2="60" y2="38" stroke="${accent}" stroke-width="3" stroke-linecap="round"/>
            </g>
            <text x="60" y="65" text-anchor="middle" class="qctrl-dial-val mono">${Number.isInteger(stepV) ? Math.round(val) : val.toFixed(1)}</text>
            <text x="60" y="106" text-anchor="middle" class="qctrl-dial-lbl">${_escCtrlHtml((st.label || widget.title || "定值") + (unit ? ` (${unit})` : ""))}</text>
          </svg>
        </div>
      `;
    };
    let liveVal = curVal;
    container.innerHTML = renderDialSvg(liveVal);
    if (interactive && !isDisabled) {
      const updateVal = (next, isFinal) => {
        const snapped = Math.round((Math.max(minV, Math.min(maxV, next)) - minV) / stepV) * stepV + minV;
        liveVal = Number(snapped.toFixed(2));
        container.innerHTML = renderDialSvg(liveVal);
        bindDial();
        emit(isFinal ? "onChange" : "onInput", { value: liveVal, label: `${liveVal}${unit}` });
      };
      const bindDial = () => {
        const svg = container.querySelector(".qctrl-dial-svg");
        if (!svg) return;
        svg.addEventListener("wheel", (ev) => {
          ev.preventDefault();
          updateVal(liveVal + (ev.deltaY < 0 ? stepV : -stepV), true);
        }, { passive: false });
        svg.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          const rect = svg.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const calcFromPtr = (me) => {
            let ang = (Math.atan2(me.clientY - cy, me.clientX - cx) * 180) / Math.PI + 90;
            if (ang > 180) ang -= 360;
            const clamped = Math.max(-135, Math.min(135, ang));
            return minV + ((clamped + 135) / 270) * (maxV - minV);
          };
          const onMove = (me) => updateVal(calcFromPtr(me), false);
          const onUp = (me) => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            updateVal(calcFromPtr(me), true);
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
      };
      bindDial();
    }
    return;
  }

  if (widget.type === "ctrl_range_slider") {
    const minV = Number(st.min ?? 0);
    const maxV = Math.max(minV + 1, Number(st.max ?? 100));
    const stepV = Math.max(0.1, Number(st.step ?? 1) || 1);
    const unit = st.unit || "";
    const curObj = rt?.widgetFlags?.[widget.id]?.range || { low: Number(st.low ?? 20), high: Number(st.high ?? 80) };
    let lo = Math.max(minV, Math.min(maxV, curObj.low));
    let hi = Math.max(lo, Math.min(maxV, curObj.high));
    const pct = (v) => ((v - minV) / (maxV - minV)) * 100;
    container.innerHTML = `
      <div class="qctrl-range-wrap">
        <div class="qctrl-range-head">
          <span class="qctrl-lbl">${_escCtrlHtml(st.label || widget.title || "区间")}</span>
          <span class="qctrl-range-val mono">${lo} ~ ${hi}${_escCtrlHtml(unit)}</span>
        </div>
        <div class="qctrl-range-track-box">
          <div class="qctrl-range-track"></div>
          <div class="qctrl-range-fill" style="left:${pct(lo).toFixed(1)}%;width:${Math.max(0, pct(hi) - pct(lo)).toFixed(1)}%;"></div>
          <input type="range" class="qctrl-range-inp" data-rng="lo" min="${minV}" max="${maxV}" step="${stepV}" value="${lo}" ${isDisabled || !interactive ? "disabled" : ""} />
          <input type="range" class="qctrl-range-inp" data-rng="hi" min="${minV}" max="${maxV}" step="${stepV}" value="${hi}" ${isDisabled || !interactive ? "disabled" : ""} />
        </div>
      </div>
    `;
    const loInp = container.querySelector('[data-rng="lo"]');
    const hiInp = container.querySelector('[data-rng="hi"]');
    const fillEl = container.querySelector(".qctrl-range-fill");
    const valEl = container.querySelector(".qctrl-range-val");
    const syncRange = (commit) => {
      lo = Number(loInp?.value ?? lo);
      hi = Number(hiInp?.value ?? hi);
      if (lo > hi) {
        const tmp = lo;
        lo = hi;
        hi = tmp;
      }
      if (fillEl) {
        fillEl.style.left = `${pct(lo).toFixed(1)}%`;
        fillEl.style.width = `${Math.max(0, pct(hi) - pct(lo)).toFixed(1)}%`;
      }
      if (valEl) valEl.textContent = `${lo} ~ ${hi}${unit}`;
      if (commit) {
        if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), range: { low: lo, high: hi } };
        emit("onChange", { low: lo, high: hi, value: `${lo},${hi}`, label: `${lo}~${hi}${unit}` });
      }
    };
    [loInp, hiInp].forEach((el) => {
      el?.addEventListener("input", () => syncRange(false));
      el?.addEventListener("change", () => syncRange(true));
    });
    return;
  }

  if (widget.type === "ctrl_calendar") {
    const now = new Date();
    const state = rt?.widgetFlags?.[widget.id]?.cal || { year: now.getFullYear(), month: now.getMonth(), selected: now.toISOString().slice(0, 10) };
    const eventCounts = new Map();
    if (rows.length) {
      const df = st.dateField || Object.keys(rows[0]).find((k) => /date|day|time|ts/i.test(k)) || Object.keys(rows[0])[0];
      rows.forEach((r) => {
        const raw = String(r?.[df] ?? "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) eventCounts.set(raw, (eventCounts.get(raw) || 0) + 1);
      });
    }
    const renderCal = () => {
      const y = state.year;
      const m = state.month;
      const firstDay = new Date(y, m, 1).getDay();
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const pad2 = (n) => String(n).padStart(2, "0");
      let cellsHtml = ["日", "一", "二", "三", "四", "五", "六"].map((d) => `<span class="qctrl-cal-wk">${d}</span>`).join("");
      for (let i = 0; i < firstDay; i += 1) cellsHtml += `<span class="qctrl-cal-day is-empty"></span>`;
      for (let d = 1; d <= daysInMonth; d += 1) {
        const ds = `${y}-${pad2(m + 1)}-${pad2(d)}`;
        const cnt = eventCounts.get(ds) || 0;
        const isSel = state.selected === ds;
        cellsHtml += `<button type="button" class="qctrl-cal-day ${isSel ? "active" : ""} ${cnt ? "has-ev" : ""}" data-cal-d="${ds}" ${isDisabled || !interactive ? "disabled" : ""}><span>${d}</span>${cnt ? `<i class="qctrl-cal-dot" title="${cnt}条记录"></i>` : ""}</button>`;
      }
      container.innerHTML = `
        <div class="qctrl-calendar">
          <div class="qctrl-cal-head">
            <button type="button" class="btn btn-xs btn-ghost" data-cal-nav="-1" ${!interactive ? "disabled" : ""}>◀</button>
            <span class="mono">${y}-${pad2(m + 1)}</span>
            <button type="button" class="btn btn-xs btn-ghost" data-cal-nav="0" ${!interactive ? "disabled" : ""}>今</button>
            <button type="button" class="btn btn-xs btn-ghost" data-cal-nav="1" ${!interactive ? "disabled" : ""}>▶</button>
          </div>
          <div class="qctrl-cal-grid">${cellsHtml}</div>
        </div>
      `;
      container.querySelectorAll("[data-cal-nav]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const dir = Number(btn.dataset.calNav);
          if (dir === 0) {
            state.year = now.getFullYear();
            state.month = now.getMonth();
          } else {
            const dt = new Date(state.year, state.month + dir, 1);
            state.year = dt.getFullYear();
            state.month = dt.getMonth();
          }
          if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), cal: state };
          renderCal();
        });
      });
      container.querySelectorAll("[data-cal-d]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const ds = btn.dataset.calD;
          state.selected = ds;
          if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), cal: state };
          renderCal();
          emit("onDateClick", { value: ds, date: ds, count: eventCounts.get(ds) || 0, label: ds });
        });
      });
    };
    renderCal();
    return;
  }

  if (widget.type === "ctrl_transfer") {
    let allItems = Array.isArray(st.items) && st.items.length ? st.items.map(String) : [];
    if (rows.length) {
      const f0 = dc.xField || Object.keys(rows[0])[0];
      const fromDs = [...new Set(rows.map((r) => String(r?.[f0] ?? "").trim()).filter(Boolean))].slice(0, 40);
      if (fromDs.length) allItems = fromDs;
    }
    if (!allItems.length) allItems = ["1号机组", "2号机组", "3号机组", "储能单元A", "光伏阵列B"];
    const initSel = Array.isArray(rt?.widgetFlags?.[widget.id]?.selected)
      ? rt.widgetFlags[widget.id].selected
      : (Array.isArray(st.selected) ? st.selected.map(String).filter((x) => allItems.includes(x)) : allItems.slice(0, 2));
    let selected = [...initSel];
    let kw = "";
    const renderTransfer = () => {
      const selSet = new Set(selected);
      const leftList = allItems.filter((x) => !selSet.has(x) && (!kw || x.toLowerCase().includes(kw)));
      const rightList = selected.filter((x) => !kw || x.toLowerCase().includes(kw));
      container.innerHTML = `
        <div class="qctrl-transfer">
          <div class="qctrl-tf-col">
            <div class="qctrl-tf-head">${_escCtrlHtml(st.leftTitle || "待选")} <span class="mono">(${leftList.length})</span></div>
            <input type="text" class="ctrl-input qctrl-tf-search" value="${_escCtrlHtml(kw)}" placeholder="过滤…" ${!interactive ? "disabled" : ""} />
            <div class="qctrl-tf-list" data-tf-side="left">
              ${leftList.map((x) => `<label class="qctrl-tf-item"><input type="checkbox" value="${_escCtrlHtml(x)}" ${isDisabled || !interactive ? "disabled" : ""} /><span>${_escCtrlHtml(x)}</span></label>`).join("")}
            </div>
          </div>
          <div class="qctrl-tf-ops">
            <button type="button" class="btn btn-xs" data-tf-op="add" ${isDisabled || !interactive ? "disabled" : ""}>&gt;</button>
            <button type="button" class="btn btn-xs" data-tf-op="add_all" ${isDisabled || !interactive ? "disabled" : ""}>&gt;&gt;</button>
            <button type="button" class="btn btn-xs" data-tf-op="rem" ${isDisabled || !interactive ? "disabled" : ""}>&lt;</button>
            <button type="button" class="btn btn-xs" data-tf-op="rem_all" ${isDisabled || !interactive ? "disabled" : ""}>&lt;&lt;</button>
          </div>
          <div class="qctrl-tf-col">
            <div class="qctrl-tf-head">${_escCtrlHtml(st.rightTitle || "已选")} <span class="mono">(${rightList.length})</span></div>
            <div class="qctrl-tf-list" data-tf-side="right">
              ${rightList.map((x) => `<label class="qctrl-tf-item"><input type="checkbox" value="${_escCtrlHtml(x)}" ${isDisabled || !interactive ? "disabled" : ""} /><span>${_escCtrlHtml(x)}</span></label>`).join("")}
            </div>
          </div>
        </div>
      `;
      container.querySelector(".qctrl-tf-search")?.addEventListener("input", (ev) => {
        kw = ev.target.value.trim().toLowerCase();
        renderTransfer();
      });
      container.querySelectorAll("[data-tf-op]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const op = btn.dataset.tfOp;
          if (op === "add") {
            const picks = [...container.querySelectorAll('[data-tf-side="left"] input:checked')].map((c) => c.value);
            selected = [...new Set([...selected, ...picks])];
          } else if (op === "add_all") {
            selected = [...allItems];
          } else if (op === "rem") {
            const drops = new Set([...container.querySelectorAll('[data-tf-side="right"] input:checked')].map((c) => c.value));
            selected = selected.filter((x) => !drops.has(x));
          } else if (op === "rem_all") {
            selected = [];
          }
          if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), selected };
          renderTransfer();
          emit("onChange", { selected, value: selected.join(","), count: selected.length, label: `已选 ${selected.length} 项` });
        });
      });
    };
    renderTransfer();
    return;
  }

  if (widget.type === "ctrl_prop_table") {
    let fields = Array.isArray(st.fields) && st.fields.length ? st.fields.map((f) => ({ ...f })) : [];
    if (!fields.length && rows.length) {
      fields = Object.entries(rows[0]).slice(0, 8).map(([k, v]) => ({
        key: k,
        label: k,
        type: typeof v === "boolean" ? "switch" : typeof v === "number" ? "number" : "text",
        value: v,
      }));
    }
    const liveMap = { ...(rt?.widgetFlags?.[widget.id]?.propValues || {}) };
    fields.forEach((f) => {
      if (liveMap[f.key] === undefined) liveMap[f.key] = f.value ?? "";
    });
    const renderCellCtrl = (f) => {
      const val = liveMap[f.key];
      const dis = isDisabled || !interactive ? "disabled" : "";
      if (f.type === "select" && Array.isArray(f.options)) {
        return `<select class="qctrl-pt-ctrl" data-pt-key="${_escCtrlHtml(f.key)}" ${dis}>${f.options.map((o) => `<option value="${_escCtrlHtml(o)}" ${String(o) === String(val) ? "selected" : ""}>${_escCtrlHtml(o)}</option>`).join("")}</select>`;
      }
      if (f.type === "switch" || f.type === "boolean") {
        return `<label class="qctrl-pt-chk"><input type="checkbox" data-pt-key="${_escCtrlHtml(f.key)}" ${val ? "checked" : ""} ${dis} /><span>${val ? "开" : "关"}</span></label>`;
      }
      return `<input type="${f.type === "number" ? "number" : "text"}" class="qctrl-pt-ctrl mono" data-pt-key="${_escCtrlHtml(f.key)}" value="${_escCtrlHtml(val)}" ${dis} />`;
    };
    container.innerHTML = `
      <div class="qctrl-prop-table-wrap">
        <div class="qctrl-pt-head">
          <span>${_escCtrlHtml(widget.title || "属性键值表")}</span>
          <button type="button" class="btn btn-xs btn-primary qctrl-pt-apply" ${isDisabled || !interactive ? "disabled" : ""}>应用</button>
        </div>
        <table class="qctrl-prop-table">
          <tbody>
            ${fields.map((f) => `<tr><th>${_escCtrlHtml(f.label || f.key)}</th><td>${renderCellCtrl(f)}</td></tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
    container.querySelectorAll("[data-pt-key]").forEach((el) => {
      el.addEventListener("change", () => {
        const k = el.dataset.ptKey;
        const v = el.type === "checkbox" ? el.checked : (el.type === "number" ? Number(el.value) : el.value);
        liveMap[k] = v;
        if (el.type === "checkbox" && el.nextElementSibling) el.nextElementSibling.textContent = v ? "开" : "关";
        if (rt) rt.widgetFlags[widget.id] = { ...(rt.widgetFlags[widget.id] || {}), propValues: { ...liveMap } };
        emit("onChange", { key: k, value: v, values: { ...liveMap }, label: `${k}=${v}` });
      });
    });
    container.querySelector(".qctrl-pt-apply")?.addEventListener("click", () => {
      emit("onApply", { values: { ...liveMap }, value: JSON.stringify(liveMap), label: "已应用属性变更" });
    });
    return;
  }

  // Qt 容器组件由 screen_runtime / 设计器外层渲染，此处给设计态兜底提示
  container.innerHTML = `<div style="margin:auto;font-size:11.5px;color:var(--text-tertiary);">${_escCtrlHtml(widget.title || widget.type)}</div>`;
}
