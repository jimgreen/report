/**
 * v19.0 专业工业级时间序列曲线组件引擎 (ts_curve)：
 * - 粒度切换：当时 (hour) / 当日 (day) / 当月 (month) / 当年 (year) + 向左/向右时间平移 + 一键回当前
 * - 1 条或多条曲线 + 左/右双 Y 轴 + 逐条精细样式（颜色/粗细/线型/点型/点大小/点色/标题/阴影面积/堆叠累积/折线-平滑-阶梯-柱状-柱线混合）
 * - 点击图例标题切换曲线显隐（隐藏态标题变灰并带删除线）
 * - 许可下对选中曲线鼠标连续拖拽调整数值，并支持右键菜单保存到数据库（原路径批量 Diff 审计回写）
 */

import { api, showToast } from "./api.js";

const DEFAULT_COLORS = ["#38BDF8", "#F59E0B", "#34D399", "#A855F7", "#F43F5E", "#60A5FA", "#FACC15", "#2DD4BF"];

function _esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _pad2(n) {
  return String(n).padStart(2, "0");
}

function _formatWindowKey(anchor, gran) {
  const y = anchor.getFullYear();
  const m = _pad2(anchor.getMonth() + 1);
  const d = _pad2(anchor.getDate());
  const h = _pad2(anchor.getHours());
  if (gran === "hour") return `${y}-${m}-${d} ${h}`;
  if (gran === "day") return `${y}-${m}-${d}`;
  if (gran === "month") return `${y}-${m}`;
  return `${y}`;
}

function _formatWindowLabel(anchor, gran) {
  const y = anchor.getFullYear();
  const m = _pad2(anchor.getMonth() + 1);
  const d = _pad2(anchor.getDate());
  const h = _pad2(anchor.getHours());
  if (gran === "hour") return `${y}-${m}-${d} ${h}:00`;
  if (gran === "day") return `${y}-${m}-${d}`;
  if (gran === "month") return `${y}-${m}`;
  return `${y}年`;
}

function _shiftAnchor(anchor, gran, delta) {
  const next = new Date(anchor.getTime());
  if (gran === "hour") next.setHours(next.getHours() + delta);
  else if (gran === "day") next.setDate(next.getDate() + delta);
  else if (gran === "month") next.setMonth(next.getMonth() + delta);
  else next.setFullYear(next.getFullYear() + delta);
  return next;
}

function _normalizeSeries(widget, rows) {
  const st = widget.style || {};
  if (Array.isArray(st.series) && st.series.length) {
    return st.series.map((s, idx) => ({
      field: s.field || "",
      title: s.title || s.field || `曲线 ${idx + 1}`,
      seriesType: s.seriesType || "line", // line | smooth | step | bar
      yAxisIndex: Number(s.yAxisIndex) === 1 ? 1 : 0,
      color: s.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
      lineWidth: Math.max(1, Math.min(6, Number(s.lineWidth ?? 2))),
      lineStyle: s.lineStyle || "solid", // solid | dashed | dotted
      pointShape: s.pointShape || "circle", // circle | hollow | square | diamond | triangle | none
      pointSize: Math.max(0, Math.min(10, Number(s.pointSize ?? 3.5))),
      pointColor: s.pointColor || s.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
      areaFill: Boolean(s.areaFill),
      stack: Boolean(s.stack),
      editable: s.editable !== false,
    }));
  }
  const r0 = rows?.[0] || {};
  const dc = widget.dataConfig || {};
  const skip = new Set(["id", "granularity", dc.timeField || "ts_time", dc.xField || ""]);
  const numKeys = Object.keys(r0).filter((k) => !skip.has(k) && Number.isFinite(Number(r0[k])) && r0[k] !== "" && r0[k] !== null);
  const pick = numKeys.length ? numKeys.slice(0, 3) : ["load_mw"];
  return pick.map((f, idx) => ({
    field: f,
    title: f,
    seriesType: "smooth",
    yAxisIndex: idx === 2 ? 1 : 0,
    color: DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
    lineWidth: 2,
    lineStyle: idx === 1 ? "dashed" : "solid",
    pointShape: "circle",
    pointSize: 3.5,
    pointColor: DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
    areaFill: idx === 0,
    stack: false,
    editable: idx === 0,
  }));
}

function _shortTickLabel(tsStr, gran) {
  const s = String(tsStr || "");
  if (gran === "hour") return s.length >= 16 ? s.slice(11, 16) : s;
  if (gran === "day") return s.length >= 16 ? s.slice(11, 16) : s;
  if (gran === "month") return s.length >= 10 ? s.slice(5, 10) : s;
  if (gran === "year") return s.length >= 7 ? s.slice(5, 7) + "月" : s;
  return s;
}

function _drawPointShape(ctx, shape, x, y, r, color, bgFill) {
  if (!shape || shape === "none" || r <= 0) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  if (shape === "circle") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (shape === "hollow") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = bgFill;
    ctx.fill();
    ctx.stroke();
  } else if (shape === "square") {
    ctx.rect(x - r, y - r, r * 2, r * 2);
    ctx.fill();
  } else if (shape === "diamond") {
    ctx.moveTo(x, y - r * 1.2);
    ctx.lineTo(x + r * 1.2, y);
    ctx.lineTo(x, y + r * 1.2);
    ctx.lineTo(x - r * 1.2, y);
    ctx.closePath();
    ctx.fill();
  } else if (shape === "triangle") {
    ctx.moveTo(x, y - r * 1.25);
    ctx.lineTo(x + r * 1.15, y + r);
    ctx.lineTo(x - r * 1.15, y + r);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function _hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return `rgba(56,189,248,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function renderTimeSeriesCurve(container, widget, rows, pal, opts = {}) {
  if (!container || !widget) return;
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const ec = widget.editConfig || {};
  const interactive = opts.interactive !== false;
  const canEdit = Boolean(ec.enabled && interactive);
  const timeField = dc.timeField || dc.xField || (rows?.[0] && Object.prototype.hasOwnProperty.call(rows[0], "ts_time") ? "ts_time" : Object.keys(rows?.[0] || {})[0] || "ts_time");
  const granField = dc.granularityField || (rows?.[0] && Object.prototype.hasOwnProperty.call(rows[0], "granularity") ? "granularity" : "");
  const seriesList = _normalizeSeries(widget, rows);

  // 持久保存组件交互态（粒度 / 时间锚点 / 隐藏系列 / 选中编辑系列 / 未保存改动）
  const state = (container.__tsState = container.__tsState || {
    granularity: st.granularity || "day",
    anchor: new Date(),
    displayMode: st.displayMode || "line", // line | area | stack | bar | combo
    hiddenSet: new Set(),
    activeEditIdx: Math.max(0, seriesList.findIndex((s) => s.editable)),
    dirtyMap: new Map(), // key: `${seriesField}::${rowIdOrTs}` -> { row, field, xLabel, origVal, newVal, pkVal }
  });
  if (!interactive) {
    state.granularity = st.granularity || state.granularity || "day";
    state.displayMode = st.displayMode || state.displayMode || "line";
  }
  if (state.activeEditIdx >= seriesList.length || state.activeEditIdx < 0) state.activeEditIdx = 0;

  const getFilteredRows = () => {
    const src = Array.isArray(rows) ? rows : [];
    if (!src.length) return [];
    const g = state.granularity;
    let pool = granField ? src.filter((r) => String(r[granField] || "").toLowerCase() === g) : src;
    if (!pool.length) pool = src;
    const prefix = _formatWindowKey(state.anchor, g);
    let matched = pool.filter((r) => String(r[timeField] || "").startsWith(prefix));
    if (matched.length) return matched;
    // 若外部日期控件刷新了新日期的数据集，自动将锚点同步到新数据首行日期
    const firstTs = String(pool[0]?.[timeField] || "");
    const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(firstTs);
    if (dm) {
      const synced = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), state.anchor.getHours(), 0, 0);
      if (!Number.isNaN(synced.getTime())) {
        state.anchor = synced;
        const nextPrefix = _formatWindowKey(state.anchor, g);
        matched = pool.filter((r) => String(r[timeField] || "").startsWith(nextPrefix));
        if (matched.length) return matched;
      }
    }
    // 若所选时间窗刚好超出样例范围，按最接近的窗口分组切片并展示
    const sliceLen = g === "hour" ? 12 : g === "day" ? 24 : g === "month" ? 28 : 12;
    return pool.slice(0, sliceLen);
  };

  const getEffectiveVal = (row, field) => {
    const pkVal = row.id ?? row[ec.pkField] ?? row[timeField];
    const k = `${field}::${pkVal}`;
    if (state.dirtyMap.has(k)) return state.dirtyMap.get(k).newVal;
    const v = Number(row[field]);
    return Number.isFinite(v) ? v : 0;
  };

  const setDirtyVal = (row, field, newVal) => {
    const pkVal = row.id ?? row[ec.pkField] ?? row[timeField];
    const origVal = Number(row[field]) || 0;
    const step = Number(ec.step || 0);
    let v = Number(newVal);
    if (ec.minVal !== undefined && ec.minVal !== "" && ec.minVal !== null) v = Math.max(Number(ec.minVal), v);
    if (ec.maxVal !== undefined && ec.maxVal !== "" && ec.maxVal !== null) v = Math.min(Number(ec.maxVal), v);
    if (step > 0) v = Math.round(v / step) * step;
    v = Number(v.toFixed(3));
    const k = `${field}::${pkVal}`;
    if (Math.abs(v - origVal) < 1e-6) {
      state.dirtyMap.delete(k);
    } else {
      state.dirtyMap.set(k, { row, field, xLabel: String(row[timeField] || ""), origVal, newVal: v, pkVal });
    }
  };

  const getDirtyForField = (field) => {
    const list = [];
    state.dirtyMap.forEach((item) => {
      if (item.field === field) list.push(item);
    });
    return list;
  };

  const hideCtxMenu = () => {
    document.getElementById("tsCurveCtxMenu")?.remove();
  };

  const triggerSaveToDb = async () => {
    const activeSeries = seriesList[state.activeEditIdx] || seriesList[0];
    if (!activeSeries) return;
    const items = getDirtyForField(activeSeries.field);
    if (!items.length) {
      showToast("当前曲线无待保存的修改", "info");
      return;
    }
    const changes = items.map((it) => ({
      pkValue: it.pkVal,
      xLabel: it.xLabel,
      oldValue: it.origVal,
      newValue: it.newVal,
      row: it.row,
    }));
    const clearSavedDirty = () => {
      items.forEach((it) => {
        it.row[activeSeries.field] = it.newVal;
        state.dirtyMap.delete(`${activeSeries.field}::${it.pkVal}`);
      });
      repaint();
    };
    const req = {
      widget,
      field: activeSeries.field,
      xField: timeField,
      pkField: ec.pkField || (items[0].row?.id !== undefined ? "id" : timeField),
      changes,
      onSuccess: clearSavedDirty,
    };
    if (typeof opts.onRequestBatchWriteback === "function") {
      opts.onRequestBatchWriteback(req);
      return;
    }
    try {
      const res = await api.execDatasetWriteback({
        dataset_code: dc.datasetCode || "",
        table_override: ec.tableName || "",
        pk_override: req.pkField,
        require_approval: Boolean(ec.requireApproval),
        reason: "时间序列曲线拖拽修改",
        updates: changes.map((c) => ({
          field: activeSeries.field,
          value: c.newValue,
          pk_field: req.pkField,
          pk_value: c.pkValue,
          old_value: c.oldValue,
        })),
      });
      clearSavedDirty();
      showToast(res.pending_approval ? `已提交审批 (${res.approval_uid})` : `已保存 ${changes.length} 个数据点到数据库`, "ok");
    } catch (err) {
      showToast(`保存失败: ${err.message}`, "danger");
    }
  };

  const renderShell = () => {
    const activeSeries = seriesList[state.activeEditIdx] || seriesList[0];
    const dirtyCnt = activeSeries ? getDirtyForField(activeSeries.field).length : 0;
    container.innerHTML = `
      <div class="ts-curve-root">
        <div class="ts-curve-bar">
          <div class="ts-seg-group">
            ${[["hour", "当时"], ["day", "当日"], ["month", "当月"], ["year", "当年"]]
              .map(([g, lbl]) => `<button type="button" class="ts-seg-btn ${state.granularity === g ? "active" : ""}" data-ts-gran="${g}">${lbl}</button>`)
              .join("")}
          </div>
          <div class="ts-nav-group">
            <button type="button" class="ts-icon-btn" data-ts-shift="-1" title="向左平移">◀</button>
            <span class="ts-win-lbl mono">${_esc(_formatWindowLabel(state.anchor, state.granularity))}</span>
            <button type="button" class="ts-icon-btn" data-ts-shift="1" title="向右平移">▶</button>
            <button type="button" class="ts-icon-btn" data-ts-now="1" title="回到当前">◎</button>
          </div>
          <div class="ts-right-ops">
            ${canEdit && dirtyCnt ? `<span class="ts-dirty-pill" data-ts-save="1" title="右键菜单或点击保存到数据库">● ${dirtyCnt}点未存</span>` : ""}
            <select class="ts-mode-sel" data-ts-mode="1" title="切换显示样式">
              <option value="line" ${state.displayMode === "line" ? "selected" : ""}>曲线</option>
              <option value="area" ${state.displayMode === "area" ? "selected" : ""}>阴影</option>
              <option value="stack" ${state.displayMode === "stack" ? "selected" : ""}>累积</option>
              <option value="bar" ${state.displayMode === "bar" ? "selected" : ""}>柱状</option>
              <option value="combo" ${state.displayMode === "combo" ? "selected" : ""}>柱+线</option>
            </select>
          </div>
        </div>
        <div class="ts-legend-bar">
          ${seriesList.map((s, idx) => {
            const isHidden = state.hiddenSet.has(s.field);
            const isEditTarget = canEdit && s.editable && state.activeEditIdx === idx;
            return `<span class="ts-leg-item ${isHidden ? "is-hidden" : ""} ${isEditTarget ? "is-edit-active" : ""}" data-ts-leg="${idx}" title="点击隐藏/显示${canEdit && s.editable ? " · 点 ✎ 切换拖拽曲线" : ""}">
              <span class="ts-leg-swatch" style="background:${_esc(s.color)};${s.lineStyle === "dashed" ? "border-top:2px dashed " + _esc(s.color) + ";background:transparent;height:0;" : ""}"></span>
              <span class="ts-leg-title">${_esc(s.title)}${s.yAxisIndex === 1 ? " (右)" : ""}</span>
              ${canEdit && s.editable ? `<button type="button" class="ts-leg-edit-btn ${isEditTarget ? "active" : ""}" data-ts-pick-edit="${idx}" title="选中此曲线拖拽改值">✎</button>` : ""}
            </span>`;
          }).join("")}
        </div>
        <div class="ts-canvas-wrap">
          <canvas class="ts-canvas"></canvas>
          <div class="ts-hover-tip" style="display:none;"></div>
        </div>
      </div>
    `;
  };

  let lastPlotMeta = null;

  const paintCanvas = () => {
    const wrap = container.querySelector(".ts-canvas-wrap");
    const cvs = container.querySelector(".ts-canvas");
    if (!wrap || !cvs) return;
    const W = Math.max(160, wrap.clientWidth || 400);
    const H = Math.max(100, wrap.clientHeight || 200);
    const dpr = window.devicePixelRatio || 1;
    cvs.width = Math.round(W * dpr);
    cvs.height = Math.round(H * dpr);
    const ctx = cvs.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);

    const viewRows = getFilteredRows();
    if (!viewRows.length) {
      ctx.fillStyle = pal?.muted || "#94A3B8";
      ctx.font = "12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("—", W / 2, H / 2);
      lastPlotMeta = null;
      return;
    }

    const visibleSeries = seriesList
      .map((s, idx) => ({ ...s, _idx: idx }))
      .filter((s) => !state.hiddenSet.has(s.field));

    const hasRightAxis = visibleSeries.some((s) => s.yAxisIndex === 1);
    const padL = 46;
    const padR = hasRightAxis ? 46 : 16;
    const padT = 14;
    const padB = 26;
    const plotW = Math.max(40, W - padL - padR);
    const plotH = Math.max(40, H - padT - padB);
    const n = viewRows.length;

    // 根据全局显示模式计算每条系列的实际形态与堆叠
    const resolved = visibleSeries.map((s, vIdx) => {
      let effType = s.seriesType;
      let effArea = s.areaFill;
      let effStack = s.stack;
      if (state.displayMode === "bar") {
        effType = "bar";
        effArea = false;
      } else if (state.displayMode === "area") {
        if (effType === "bar") effType = "smooth";
        effArea = true;
      } else if (state.displayMode === "stack") {
        effStack = true;
        if (effType !== "bar") effArea = true;
      } else if (state.displayMode === "combo") {
        if (!visibleSeries.some((x) => x.seriesType === "bar") && vIdx === 0 && visibleSeries.length > 1) {
          effType = "bar";
        }
      }
      return { ...s, effType, effArea, effStack };
    });

    // 计算左右双 Y 轴量程（考虑堆叠累积最大值）
    const calcRange = (axisIdx) => {
      const list = resolved.filter((s) => s.yAxisIndex === axisIdx);
      if (!list.length) return { min: 0, max: 100 };
      let mn = Infinity;
      let mx = -Infinity;
      const stackedList = list.filter((s) => s.effStack);
      const normalList = list.filter((s) => !s.effStack);
      for (let i = 0; i < n; i++) {
        let sumPos = 0;
        stackedList.forEach((s) => {
          const v = getEffectiveVal(viewRows[i], s.field);
          sumPos += Math.max(0, v);
          if (v < mn) mn = v;
        });
        if (stackedList.length && sumPos > mx) mx = sumPos;
        normalList.forEach((s) => {
          const v = getEffectiveVal(viewRows[i], s.field);
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        });
      }
      if (!Number.isFinite(mn) || !Number.isFinite(mx)) return { min: 0, max: 100 };
      if (mn > 0 && (list.some((s) => s.effType === "bar" || s.effStack))) mn = 0;
      if (Math.abs(mx - mn) < 1e-6) { mx = mn + 10; }
      const span = mx - mn;
      return { min: mn - (mn === 0 ? 0 : span * 0.08), max: mx + span * 0.12 };
    };

    const rangeL = calcRange(0);
    const rangeR = hasRightAxis ? calcRange(1) : rangeL;
    const xAt = (i) => (n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
    const yAt = (v, axisIdx) => {
      const rg = axisIdx === 1 ? rangeR : rangeL;
      return padT + plotH - ((v - rg.min) / Math.max(1e-6, rg.max - rg.min)) * plotH;
    };

    // 1. 网格线与双 Y 轴刻度
    const ticks = 4;
    ctx.font = "10px ui-monospace, Consolas, monospace";
    ctx.strokeStyle = pal?.grid || "rgba(148,163,184,0.16)";
    ctx.lineWidth = 1;
    for (let tIdx = 0; tIdx <= ticks; tIdx++) {
      const y = padT + (plotH * tIdx) / ticks;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      const lv = rangeL.max - ((rangeL.max - rangeL.min) * tIdx) / ticks;
      ctx.fillStyle = pal?.secondary || "#94A3B8";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(Math.abs(lv) >= 100 ? Math.round(lv).toString() : lv.toFixed(1), padL - 6, y);

      if (hasRightAxis) {
        const rv = rangeR.max - ((rangeR.max - rangeR.min) * tIdx) / ticks;
        ctx.textAlign = "left";
        ctx.fillText(Math.abs(rv) >= 100 ? Math.round(rv).toString() : rv.toFixed(2), padL + plotW + 6, y);
      }
    }

    // 2. X 轴时刻刻度
    const stepX = Math.max(1, Math.ceil(n / Math.max(4, Math.floor(plotW / 56))));
    ctx.fillStyle = pal?.secondary || "#94A3B8";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i < n; i += stepX) {
      ctx.fillText(_shortTickLabel(viewRows[i][timeField], state.granularity), xAt(i), padT + plotH + 6);
    }

    // 3. 绘制柱状系列（支持普通并排柱 & 堆叠柱）
    const barSeries = resolved.filter((s) => s.effType === "bar");
    const stackBaseBar = { 0: new Array(n).fill(0), 1: new Array(n).fill(0) };
    const nonStackBars = barSeries.filter((s) => !s.effStack);
    const barGroups = Math.max(1, nonStackBars.length + (barSeries.some((s) => s.effStack) ? 1 : 0));
    const slotW = Math.max(4, Math.min(28, (plotW / Math.max(1, n)) * 0.72));
    const singleBarW = Math.max(3, slotW / barGroups);
    let nonStackBarIdx = 0;

    barSeries.forEach((s) => {
      const isSt = s.effStack;
      const gIdx = isSt ? barGroups - 1 : nonStackBarIdx++;
      const xShift = (gIdx - (barGroups - 1) / 2) * singleBarW;
      ctx.fillStyle = _hexToRgba(s.color, 0.78);
      for (let i = 0; i < n; i++) {
        const val = getEffectiveVal(viewRows[i], s.field);
        const base = isSt ? stackBaseBar[s.yAxisIndex][i] : 0;
        const top = base + val;
        if (isSt) stackBaseBar[s.yAxisIndex][i] = top;
        const yTop = yAt(top, s.yAxisIndex);
        const yBot = yAt(base, s.yAxisIndex);
        const cx = xAt(i) + xShift;
        ctx.fillRect(cx - singleBarW / 2, Math.min(yTop, yBot), singleBarW - 1, Math.max(1, Math.abs(yBot - yTop)));
      }
    });

    // 4. 绘制曲线/平滑/阶梯/面积阴影/堆叠曲线系列
    const lineSeries = resolved.filter((s) => s.effType !== "bar");
    const stackBaseLine = { 0: new Array(n).fill(0), 1: new Array(n).fill(0) };
    const bgFill = pal?.dark === false ? "#FFFFFF" : "#0B1528";

    lineSeries.forEach((s) => {
      const isEditTarget = canEdit && s.editable && s._idx === state.activeEditIdx;
      const pts = [];
      const basePts = [];
      for (let i = 0; i < n; i++) {
        const val = getEffectiveVal(viewRows[i], s.field);
        const base = s.effStack ? stackBaseLine[s.yAxisIndex][i] : 0;
        const top = base + val;
        if (s.effStack) stackBaseLine[s.yAxisIndex][i] = top;
        pts.push([xAt(i), yAt(top, s.yAxisIndex), val]);
        basePts.push([xAt(i), s.effStack ? yAt(base, s.yAxisIndex) : padT + plotH]);
      }

      // 若当前曲线存在未保存拖拽改动，先画原值虚线参考基线
      if (isEditTarget && getDirtyForField(s.field).length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = _hexToRgba(s.color, 0.42);
        ctx.lineWidth = 1.4;
        for (let i = 0; i < n; i++) {
          const ov = Number(viewRows[i][s.field]) || 0;
          const ox = xAt(i), oy = yAt(ov, s.yAxisIndex);
          if (i === 0) ctx.moveTo(ox, oy);
          else ctx.lineTo(ox, oy);
        }
        ctx.stroke();
        ctx.restore();
      }

      const traceCurve = () => {
        ctx.beginPath();
        pts.forEach(([x, y], i) => {
          if (i === 0) {
            ctx.moveTo(x, y);
          } else if (s.effType === "step") {
            ctx.lineTo(x, pts[i - 1][1]);
            ctx.lineTo(x, y);
          } else if (s.effType === "smooth") {
            const [px, py] = pts[i - 1];
            const mx = (px + x) / 2;
            ctx.bezierCurveTo(mx, py, mx, y, x, y);
          } else {
            ctx.lineTo(x, y);
          }
        });
      };

      // 面积阴影填充
      if (s.effArea && pts.length >= 2) {
        ctx.save();
        traceCurve();
        for (let i = basePts.length - 1; i >= 0; i--) {
          ctx.lineTo(basePts[i][0], basePts[i][1]);
        }
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, _hexToRgba(s.color, 0.36));
        grad.addColorStop(1, _hexToRgba(s.color, 0.03));
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }

      // 曲线描边
      ctx.save();
      traceCurve();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = isEditTarget ? s.lineWidth + 0.8 : s.lineWidth;
      if (s.lineStyle === "dashed") ctx.setLineDash([7, 4]);
      else if (s.lineStyle === "dotted") ctx.setLineDash([2, 3]);
      ctx.stroke();
      ctx.restore();

      // 节点点型
      const effPointSize = isEditTarget ? Math.max(4.5, s.pointSize) : s.pointSize;
      const effPointShape = isEditTarget && s.pointShape === "none" ? "circle" : s.pointShape;
      pts.forEach(([x, y], i) => {
        const pkVal = viewRows[i].id ?? viewRows[i][ec.pkField] ?? viewRows[i][timeField];
        const isDirty = state.dirtyMap.has(`${s.field}::${pkVal}`);
        _drawPointShape(ctx, effPointShape, x, y, isDirty ? effPointSize + 1.4 : effPointSize, isDirty ? "#F59E0B" : s.pointColor, bgFill);
      });
    });

    lastPlotMeta = { viewRows, padL, padR, padT, padB, plotW, plotH, rangeL, rangeR, xAt, yAt, resolved };
  };

  const repaint = () => {
    renderShell();
    bindShellEvents();
    paintCanvas();
  };

  const bindShellEvents = () => {
    // 粒度切换：当时 / 当日 / 当月 / 当年
    container.querySelectorAll("[data-ts-gran]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.granularity = btn.dataset.tsGran;
        repaint();
      });
    });
    // 向左 / 向右平移
    container.querySelectorAll("[data-ts-shift]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.anchor = _shiftAnchor(state.anchor, state.granularity, Number(btn.dataset.tsShift));
        repaint();
      });
    });
    // 回到当前当时/当日/当月/当年
    container.querySelector("[data-ts-now]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      state.anchor = new Date();
      repaint();
    });
    // 切换显示模式（曲线/阴影/累积/柱状/柱+线）
    container.querySelector("[data-ts-mode]")?.addEventListener("change", (e) => {
      e.stopPropagation();
      state.displayMode = e.target.value;
      repaint();
    });
    // 未保存徽标直接保存
    container.querySelector("[data-ts-save]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerSaveToDb();
    });
    // 点击图例标题：显隐控制（隐藏态灰显 + 删除线）
    container.querySelectorAll("[data-ts-leg]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-ts-pick-edit]")) return;
        e.stopPropagation();
        const s = seriesList[Number(el.dataset.tsLeg)];
        if (!s) return;
        if (state.hiddenSet.has(s.field)) state.hiddenSet.delete(s.field);
        else state.hiddenSet.add(s.field);
        repaint();
      });
    });
    // 切换待拖拽编辑的目标曲线
    container.querySelectorAll("[data-ts-pick-edit]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.activeEditIdx = Number(btn.dataset.tsPickEdit);
        const s = seriesList[state.activeEditIdx];
        if (s) state.hiddenSet.delete(s.field);
        repaint();
      });
    });

    const cvs = container.querySelector(".ts-canvas");
    const tipEl = container.querySelector(".ts-hover-tip");
    if (!cvs) return;

    // 悬停十字准星 Tooltip
    const updateHover = (ev) => {
      if (!lastPlotMeta || !tipEl) return;
      const rect = cvs.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const { viewRows, padL, plotW, padT, plotH, resolved } = lastPlotMeta;
      if (mx < padL || mx > padL + plotW || my < padT || my > padT + plotH) {
        tipEl.style.display = "none";
        return;
      }
      const n = viewRows.length;
      const idx = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((mx - padL) / plotW) * (n - 1))));
      const row = viewRows[idx];
      tipEl.innerHTML = `<div class="mono" style="font-weight:600;margin-bottom:2px;">${_esc(row[timeField])}</div>` +
        resolved.map((s) => `<div style="display:flex;align-items:center;gap:5px;font-size:11px;">
          <span style="width:7px;height:7px;border-radius:50%;background:${_esc(s.color)};display:inline-block;"></span>
          <span>${_esc(s.title)}</span>
          <b class="mono" style="margin-left:auto;">${getEffectiveVal(row, s.field)}</b>
        </div>`).join("");
      tipEl.style.display = "block";
      tipEl.style.left = `${Math.min(rect.width - 155, Math.max(8, mx + 12))}px`;
      tipEl.style.top = `${Math.max(6, my - 12)}px`;
    };
    cvs.addEventListener("mousemove", updateHover);
    cvs.addEventListener("mouseleave", () => { if (tipEl) tipEl.style.display = "none"; });

    // 许可下：鼠标左键连续拖拽调整选中曲线数值
    if (canEdit) {
      cvs.style.cursor = "ns-resize";
      cvs.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || !lastPlotMeta) return;
        const activeSeries = seriesList[state.activeEditIdx];
        if (!activeSeries || !activeSeries.editable || state.hiddenSet.has(activeSeries.field)) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = cvs.getBoundingClientRect();
        const { viewRows, padL, plotW, padT, plotH, rangeL, rangeR } = lastPlotMeta;
        const rg = activeSeries.yAxisIndex === 1 ? rangeR : rangeL;
        const n = viewRows.length;
        let prevIdx = -1;
        let prevVal = null;

        const applyAt = (ev) => {
          const mx = ev.clientX - rect.left;
          const my = ev.clientY - rect.top;
          const idx = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((mx - padL) / plotW) * (n - 1))));
          const normY = Math.max(0, Math.min(1, 1 - (my - padT) / plotH));
          const val = rg.min + normY * (rg.max - rg.min);
          if (prevIdx >= 0 && Math.abs(idx - prevIdx) > 1 && prevVal !== null) {
            const stepDir = idx > prevIdx ? 1 : -1;
            const span = Math.abs(idx - prevIdx);
            for (let k = 1; k <= span; k++) {
              const ii = prevIdx + stepDir * k;
              const interp = prevVal + ((val - prevVal) * k) / span;
              setDirtyVal(viewRows[ii], activeSeries.field, interp);
            }
          } else {
            setDirtyVal(viewRows[idx], activeSeries.field, val);
          }
          prevIdx = idx;
          prevVal = val;
          paintCanvas();
          updateHover(ev);
        };

        applyAt(e);
        const onMove = (mv) => applyAt(mv);
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          repaint();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }

    // 交互态右键菜单：保存到数据库 / 撤销 / 平滑 / 整体微调 / 切换显示模式
    if (interactive) {
      cvs.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideCtxMenu();
        const activeSeries = seriesList[state.activeEditIdx] || seriesList[0];
        const dirtyCnt = activeSeries ? getDirtyForField(activeSeries.field).length : 0;
        const menu = document.createElement("div");
        menu.id = "tsCurveCtxMenu";
        menu.className = "ctx-menu open";
        menu.style.cssText = `position:fixed;z-index:2600;left:${Math.min(window.innerWidth - 190, e.clientX)}px;top:${Math.min(window.innerHeight - 240, e.clientY)}px;`;
        menu.innerHTML = `
          ${canEdit ? `
            <button type="button" class="ctx-item" data-tsc="save" ${dirtyCnt ? "" : "disabled"}>💾 保存到数据库${dirtyCnt ? ` (${dirtyCnt})` : ""}</button>
            <button type="button" class="ctx-item" data-tsc="undo" ${dirtyCnt ? "" : "disabled"}>↶ 撤销拖拽修改</button>
            <button type="button" class="ctx-item" data-tsc="smooth">〰 3点平滑选中曲线</button>
            <button type="button" class="ctx-item" data-tsc="up5">↑ 选中曲线 +5%</button>
            <button type="button" class="ctx-item" data-tsc="dn5">↓ 选中曲线 -5%</button>
            <div class="ctx-sep"></div>
          ` : ""}
          <button type="button" class="ctx-item" data-tsc="mode_line">📈 折线图</button>
          <button type="button" class="ctx-item" data-tsc="mode_area">🌊 阴影面积</button>
          <button type="button" class="ctx-item" data-tsc="mode_stack">📚 堆叠累积</button>
          <button type="button" class="ctx-item" data-tsc="mode_bar">📊 柱状图</button>
          <button type="button" class="ctx-item" data-tsc="mode_combo">🔀 柱状 + 曲线</button>
          <div class="ctx-sep"></div>
          <button type="button" class="ctx-item" data-tsc="now">◎ 回到当前时刻</button>
        `;
        document.body.appendChild(menu);

        const closeOnOutside = (ev) => {
          if (!menu.contains(ev.target)) {
            hideCtxMenu();
            window.removeEventListener("mousedown", closeOnOutside);
          }
        };
        setTimeout(() => window.addEventListener("mousedown", closeOnOutside), 0);

        menu.querySelectorAll("[data-tsc]").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const act = btn.dataset.tsc;
            hideCtxMenu();
            const viewRows = getFilteredRows();
            if (act === "save") {
              triggerSaveToDb();
            } else if (act === "undo") {
              state.dirtyMap.clear();
              repaint();
            } else if (act === "smooth" && activeSeries && viewRows.length >= 3) {
              const vals = viewRows.map((r) => getEffectiveVal(r, activeSeries.field));
              for (let i = 1; i < vals.length - 1; i++) {
                setDirtyVal(viewRows[i], activeSeries.field, (vals[i - 1] + vals[i] + vals[i + 1]) / 3);
              }
              repaint();
            } else if ((act === "up5" || act === "dn5") && activeSeries) {
              const factor = act === "up5" ? 1.05 : 0.95;
              viewRows.forEach((r) => setDirtyVal(r, activeSeries.field, getEffectiveVal(r, activeSeries.field) * factor));
              repaint();
            } else if (act.startsWith("mode_")) {
              state.displayMode = act.slice(5);
              repaint();
            } else if (act === "now") {
              state.anchor = new Date();
              repaint();
            }
          });
        });
      });
    }
  };

  repaint();
}
