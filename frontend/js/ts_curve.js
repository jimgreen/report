/**
 * v19.0 专业工业级时间序列曲线组件引擎 (ts_curve)：
 * - 粒度切换：当时 (hour) / 当日 (day) / 当月 (month) / 当年 (year) + 向左/向右时间平移 + 一键回当前
 * - 1 条或多条曲线 + 左/右双 Y 轴 + 逐条精细样式（颜色/粗细/线型/点型/点大小/点色/标题/阴影面积/堆叠累积/折线-平滑-阶梯-柱状-柱线混合）
 * - 点击图例标题切换曲线显隐（隐藏态标题变灰并带删除线）
 * - 许可下对选中曲线鼠标连续拖拽调整数值，并支持右键菜单保存到数据库（原路径批量 Diff 审计回写）
 */

import { api, showToast, openQuickFormModal } from "./api.js";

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

// ==================== v21.2 横表曲线（每行一条曲线：v1..v96 / val1..val24 / pt1..pt1440 / d1..d31）适配器 ====================

const _WIDE_COUNT_COL_CANDIDATES = ["point_count", "point_cnt", "pt_count", "points_count", "valid_points", "days_count", "curve_points"];

function _splitCsvList(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || "").trim()).filter(Boolean);
  return String(raw || "").split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
}

function _parseYearMonth(val) {
  const s = String(val ?? "").trim();
  let m = /^(\d{4})[-/](\d{1,2})/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    if (y >= 1970 && y <= 2100 && mo >= 1 && mo <= 12) return { year: y, month: mo };
  }
  m = /^(\d{4})(\d{2})(?:\d{2})?$/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]);
    if (y >= 1970 && y <= 2100 && mo >= 1 && mo <= 12) return { year: y, month: mo };
  }
  return null;
}

function _detectBandRole(val) {
  const s = String(val ?? "").trim().toLowerCase();
  if (!s) return "";
  if (/^(下限|最低|最小|lower|low|min|lo|l_?bound|floor)$/.test(s) || /下限|lower|min/.test(s)) return "lower";
  if (/^(上限|最高|最大|upper|high|max|hi|u_?bound|ceil)$/.test(s) || /上限|upper|max/.test(s)) return "upper";
  if (/^(实际值|实际|实测|预测值|预测|中值|基准|目标|actual|mid|mean|avg|val|value|plan|pred|p)$/.test(s) || /实际|预测|中值|actual|mid/.test(s)) return "mid";
  return "";
}

function _detectWideRowSpec(rows, st = {}) {
  const layout = String(st.rowLayout || st.dataLayout || "auto").toLowerCase();
  if (layout === "tall") return null;
  if (!Array.isArray(rows) || !rows.length || typeof rows[0] !== "object") return null;

  const keys = Object.keys(rows[0] || {});
  const byPrefix = new Map();
  keys.forEach((k) => {
    const m = /^([a-zA-Z_]+?)(\d+)$/.exec(k);
    if (!m) return;
    const pref = m[1];
    const num = Number(m[2]);
    if (!byPrefix.has(pref)) byPrefix.set(pref, []);
    byPrefix.get(pref).push({ col: k, num });
  });

  const minPts = layout === "wide_row" ? 2 : 6;
  const bandMode = String(st.bandMode || "auto").toLowerCase();
  let bandTriplet = null;

  // 形态 A：检测单行三元组包络带（如 l1,p1,u1..lN,pN,uN）
  if (bandMode !== "off" && bandMode !== "multi_row") {
    const cfgTriplet = _splitCsvList(st.bandPrefixes);
    const tryTriplet = (lp, mp, up) => {
      const la = byPrefix.get(lp), ma = byPrefix.get(mp), ua = byPrefix.get(up);
      if (!la || !ma || !ua) return null;
      if (la.length < minPts || ma.length < minPts || ua.length < minPts) return null;
      const sortCols = (arr) => [...arr].sort((a, b) => a.num - b.num).map((x) => x.col);
      const lCols = sortCols(la), mCols = sortCols(ma), uCols = sortCols(ua);
      const n = Math.min(lCols.length, mCols.length, uCols.length);
      return {
        lowerPref: lp, midPref: mp, upperPref: up,
        lowerCols: lCols.slice(0, n), midCols: mCols.slice(0, n), upperCols: uCols.slice(0, n),
      };
    };
    if (cfgTriplet.length === 3) {
      bandTriplet = tryTriplet(cfgTriplet[0], cfgTriplet[1], cfgTriplet[2]);
    }
    if (!bandTriplet) {
      const commonTriplets = [
        ["l", "p", "u"], ["low", "mid", "up"], ["lower", "actual", "upper"],
        ["lower", "mid", "upper"], ["min", "val", "max"], ["min", "avg", "max"], ["lo", "act", "hi"],
      ];
      for (const [lp, mp, up] of commonTriplets) {
        bandTriplet = tryTriplet(lp, mp, up);
        if (bandTriplet) break;
      }
    }
  }

  let pickedPref = String(st.widePointPrefix || st.widePrefix || "").trim();
  let pointEntries = pickedPref && byPrefix.has(pickedPref) ? byPrefix.get(pickedPref) : null;
  if (bandTriplet) {
    pickedPref = bandTriplet.midPref;
    pointEntries = byPrefix.get(bandTriplet.midPref);
  }
  if (!pointEntries) {
    let bestPref = "";
    let bestArr = [];
    byPrefix.forEach((arr, pref) => {
      if (arr.length > bestArr.length) {
        bestPref = pref;
        bestArr = arr;
      }
    });
    pickedPref = bestPref;
    pointEntries = bestArr;
  }
  if (!pointEntries || pointEntries.length < minPts) return null;

  pointEntries = [...pointEntries].sort((a, b) => a.num - b.num);
  const pointCols = pointEntries.map((x) => x.col);
  const ptSet = new Set(
    bandTriplet
      ? [...bandTriplet.lowerCols, ...bandTriplet.midCols, ...bandTriplet.upperCols]
      : pointCols
  );
  const dimCols = keys.filter((k) => !ptSet.has(k));

  // 可选的行级有效点数字段（如 point_count）
  let countField = String(st.wideCountField || "").trim();
  if (countField && !dimCols.includes(countField)) countField = "";
  if (!countField) {
    countField = dimCols.find((c) => _WIDE_COUNT_COL_CANDIDATES.includes(c.toLowerCase())) || "";
  }

  // 月份/日期字段（供 28/29/30/31 天月-日曲线历法自适应）
  let dateField = String(st.wideDateField || "").trim();
  if (dateField && !dimCols.includes(dateField)) dateField = "";
  if (!dateField) {
    dateField = dimCols.find((c) => /month|date|day|time|ym/i.test(c) && _parseYearMonth(rows[0]?.[c]))
      || dimCols.find((c) => _parseYearMonth(rows[0]?.[c]))
      || "";
  }

  // 复合定位键字段
  let keyFields = _splitCsvList(st.wideKeyFields).filter((c) => dimCols.includes(c));
  if (!keyFields.length) {
    const nonCountDims = dimCols.filter((c) => c !== countField);
    if (nonCountDims.includes("id")) keyFields = ["id"];
    else keyFields = nonCountDims.slice(0, 3);
  }

  // 图例标题拼接字段
  let labelFields = _splitCsvList(st.wideLabelFields).filter((c) => dimCols.includes(c));
  if (!labelFields.length) {
    const nonIdDims = dimCols.filter((c) => c !== "id" && c !== countField);
    labelFields = nonIdDims.length ? nonIdDims.slice(0, 3) : keyFields;
  }

  // 形态 B：多行同对象按类型字段区分（下限/实际值/上限）
  let bandTypeField = "";
  if (!bandTriplet && bandMode !== "off" && bandMode !== "single_row" && rows.length >= 2) {
    const cfgTypeF = String(st.bandTypeField || "").trim();
    const candFields = cfgTypeF && dimCols.includes(cfgTypeF)
      ? [cfgTypeF]
      : dimCols.filter((c) => /^(curve_type|band_role|line_type|series_type|data_type|type)$/i.test(c));
    for (const cf of candFields) {
      const roles = new Set(rows.map((r) => _detectBandRole(r[cf])).filter(Boolean));
      if (roles.has("lower") && roles.has("upper")) {
        bandTypeField = cf;
        break;
      }
    }
  }

  return { prefix: pickedPref, pointCols, dimCols, countField, dateField, keyFields, labelFields, bandTriplet, bandTypeField };
}

/**
 * 4 级优先级解析单行曲线有效点数：
 * 1) 数据库行级点数字段（若存在且为正整数 > 0）；
 * 2) 界面配置默认点数 wideDefaultCount（若为正整数 > 0）；
 * 3) 月-日历法天数自适应（28~31 列且能解析出 YYYY-MM，闰年精确算 29 天）；
 * 4) 物理点列总数。
 */
function _resolveRowPointCount(row, spec, st = {}) {
  const maxCols = spec.pointCols.length;
  // 1. 行级点数字段（可选，有效正整数才采纳；<=0 / null / 非法则回退）
  if (spec.countField && Object.prototype.hasOwnProperty.call(row, spec.countField)) {
    const raw = row[spec.countField];
    if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
      const n = Number(raw);
      if (Number.isInteger(n) && n > 0) return Math.min(n, maxCols);
    }
  }
  // 2. 界面配置默认点数
  const defRaw = st.wideDefaultCount;
  if (defRaw !== null && defRaw !== undefined && String(defRaw).trim() !== "") {
    const dn = Number(defRaw);
    if (Number.isInteger(dn) && dn > 0) return Math.min(dn, maxCols);
  }
  // 3. 月-日历法天数自适应（28..31 列）
  if ((maxCols >= 28 && maxCols <= 31) || st.widePeriod === "month_day") {
    const ym = spec.dateField ? _parseYearMonth(row[spec.dateField]) : null;
    if (ym) {
      const days = new Date(ym.year, ym.month, 0).getDate();
      return Math.min(days, maxCols);
    }
  }
  // 4. 兜底物理点列总数
  return maxCols;
}

function _formatWideTick(idx, total, spec, st = {}, uniformYm = null) {
  const mode = String(st.wideTickStyle || st.wideTickMode || "start").toLowerCase();
  if (total === 12) return `${idx + 1}月`;
  if ((spec.pointCols.length >= 28 && spec.pointCols.length <= 31) || st.widePeriod === "month_day") {
    const dStr = _pad2(idx + 1);
    return uniformYm ? `${_pad2(uniformYm.month)}-${dStr}` : `${dStr}日`;
  }
  const stepMap = { 24: 60, 48: 30, 96: 15, 288: 5, 1440: 1 };
  const stepMin = stepMap[spec.pointCols.length] || stepMap[total];
  if (stepMin) {
    const mins = (idx + (mode === "end" ? 1 : 0)) * stepMin;
    const hh = Math.floor(mins / 60);
    const mm = mins % 60;
    return `${_pad2(hh)}:${_pad2(mm)}`;
  }
  return spec.pointCols[idx] || `P${idx + 1}`;
}

function _buildWideVirtualData(rows, spec, widget) {
  const st = widget.style || {};
  const maxRows = Math.min(rows.length, 24);
  const srcRows = rows.slice(0, maxRows);
  const ymList = srcRows.map((r) => (spec.dateField ? _parseYearMonth(r[spec.dateField]) : null)).filter(Boolean);
  const uniformYm = ymList.length === srcRows.length && ymList.length > 0 && ymList.every((x) => x.year === ymList[0].year && x.month === ymList[0].month)
    ? ymList[0]
    : null;

  const seriesList = [];
  const bandGroups = []; // { id, title, color, lowerField, midField, upperField }

  if (spec.bandTriplet) {
    // 形态 A：单行三元组横表（l1,p1,u1..lN,pN,uN）
    const bt = spec.bandTriplet;
    srcRows.forEach((row, idx) => {
      const whereKeys = {};
      spec.keyFields.forEach((kf) => { whereKeys[kf] = row[kf]; });
      const baseKey = spec.keyFields.length
        ? `wb_${spec.keyFields.map((kf) => String(row[kf] ?? "")).join("|")}`
        : `wb_${idx}`;
      const baseTitle = spec.labelFields.map((lf) => String(row[lf] ?? "").trim()).filter(Boolean).join(" · ") || `区间带 ${idx + 1}`;
      const validCount = _resolveRowPointCount(row, spec, st);
      const col = DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      const bandId = `band_${idx}`;
      const lFld = `${baseKey}::L`;
      const mFld = `${baseKey}::M`;
      const uFld = `${baseKey}::U`;
      bandGroups.push({ id: bandId, title: baseTitle, color: col, lowerField: lFld, midField: mFld, upperField: uFld });
      const mkMember = (field, title, role, cols) => ({
        field,
        title,
        seriesType: st.seriesType || "smooth",
        yAxisIndex: 0,
        color: col,
        lineWidth: role === "mid" ? 2.4 : 1.2,
        lineStyle: role === "mid" ? "solid" : "dashed",
        pointShape: role === "mid" && spec.pointCols.length <= 120 ? "circle" : "none",
        pointSize: role === "mid" && spec.pointCols.length <= 120 ? 3.2 : 0,
        pointColor: col,
        areaFill: false,
        stack: false,
        editable: true,
        isWideRow: true,
        sourceRow: row,
        whereKeys,
        validCount,
        pointCols: cols,
        bandId,
        bandRole: role,
      });
      seriesList.push(
        mkMember(lFld, `${baseTitle}·下限`, "lower", bt.lowerCols),
        mkMember(mFld, `${baseTitle}·实际`, "mid", bt.midCols),
        mkMember(uFld, `${baseTitle}·上限`, "upper", bt.upperCols)
      );
    });
  } else {
    // 常规单序列横表 & 形态 B（多行同对象按类型字段配对包络带）
    const groupBucket = new Map();
    const objKeyFields = spec.bandTypeField
      ? spec.keyFields.filter((k) => k !== spec.bandTypeField)
      : [];
    const objLabelFields = spec.bandTypeField
      ? spec.labelFields.filter((k) => k !== spec.bandTypeField)
      : [];

    srcRows.forEach((row, idx) => {
      const whereKeys = {};
      spec.keyFields.forEach((kf) => { whereKeys[kf] = row[kf]; });
      const rowKey = spec.keyFields.length
        ? `wr_${spec.keyFields.map((kf) => String(row[kf] ?? "")).join("|")}`
        : `wr_${idx}`;
      const title = spec.labelFields.map((lf) => String(row[lf] ?? "").trim()).filter(Boolean).join(" · ") || `曲线 ${idx + 1}`;
      const validCount = _resolveRowPointCount(row, spec, st);
      const sObj = {
        field: rowKey,
        title,
        seriesType: st.seriesType || "smooth",
        yAxisIndex: 0,
        color: DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
        lineWidth: 2,
        lineStyle: idx === 1 ? "dashed" : "solid",
        pointShape: spec.pointCols.length > 120 ? "none" : "circle",
        pointSize: spec.pointCols.length > 120 ? 0 : 3,
        pointColor: DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
        areaFill: idx === 0 && srcRows.length <= 3,
        stack: false,
        editable: true,
        isWideRow: true,
        sourceRow: row,
        whereKeys,
        validCount,
        pointCols: spec.pointCols,
      };
      seriesList.push(sObj);

      if (spec.bandTypeField) {
        const role = _detectBandRole(row[spec.bandTypeField]);
        if (role) {
          const gKey = objKeyFields.length
            ? objKeyFields.map((k) => String(row[k] ?? "")).join("|")
            : "__all__";
          if (!groupBucket.has(gKey)) {
            const gTitle = objLabelFields.map((k) => String(row[k] ?? "").trim()).filter(Boolean).join(" · ") || gKey;
            groupBucket.set(gKey, { title: gTitle, lower: null, mid: null, upper: null });
          }
          groupBucket.get(gKey)[role] = sObj;
        }
      }
    });

    if (spec.bandTypeField) {
      let bIdx = 0;
      groupBucket.forEach((g) => {
        if (g.lower && g.upper) {
          const col = DEFAULT_COLORS[bIdx % DEFAULT_COLORS.length];
          const bandId = `mband_${bIdx++}`;
          bandGroups.push({
            id: bandId,
            title: g.title,
            color: col,
            lowerField: g.lower.field,
            midField: g.mid ? g.mid.field : "",
            upperField: g.upper.field,
          });
          [
            [g.lower, "lower"],
            [g.mid, "mid"],
            [g.upper, "upper"],
          ].forEach(([m, role]) => {
            if (!m) return;
            m.bandId = bandId;
            m.bandRole = role;
            m.color = col;
            m.pointColor = col;
            m.areaFill = false;
            m.lineWidth = role === "mid" ? 2.4 : 1.2;
            m.lineStyle = role === "mid" ? "solid" : "dashed";
            m.pointShape = role === "mid" && spec.pointCols.length <= 120 ? "circle" : "none";
            m.pointSize = role === "mid" && spec.pointCols.length <= 120 ? 3.2 : 0;
          });
        }
      });
    }
  }

  // 整图 X 轴有效点数 = 所有可见曲线 validCount 的最大值
  let effectiveTotal = Math.max(1, ...seriesList.map((s) => s.validCount));
  // 若未由点数字段或月份缩小，且开启尾部全空自动裁剪，则裁掉全行末尾 NULL
  if (st.trimTrailingNulls !== false) {
    while (effectiveTotal > 1) {
      const allEmpty = seriesList.every((s) => {
        if (effectiveTotal > s.validCount) return true;
        const col = s.pointCols[effectiveTotal - 1];
        const v = s.sourceRow[col];
        return v === null || v === undefined || v === "";
      });
      if (!allEmpty) break;
      effectiveTotal -= 1;
    }
  }

  const virtualRows = [];
  for (let i = 0; i < effectiveTotal; i += 1) {
    const ptCol = spec.pointCols[i];
    const xLabel = _formatWideTick(i, effectiveTotal, spec, st, uniformYm);
    const vr = { id: ptCol, __ptIdx: i, __ptCol: ptCol, __xLabel: xLabel };
    seriesList.forEach((s) => {
      if (i >= s.validCount) {
        vr[s.field] = null;
      } else {
        const colName = s.pointCols[i];
        const raw = s.sourceRow[colName];
        vr[s.field] = (raw === null || raw === undefined || raw === "") ? null : Number(raw);
      }
    });
    virtualRows.push(vr);
  }
  return { seriesList, virtualRows, effectiveTotal, uniformYm, bandGroups };
}

export function renderTimeSeriesCurve(container, widget, rows, pal, opts = {}) {
  if (!container || !widget) return;
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const ec = widget.editConfig || {};
  const interactive = opts.interactive !== false;
  const canEdit = Boolean(ec.enabled && interactive);
  const wideSpec = _detectWideRowSpec(rows, st);
  const isWideMode = Boolean(wideSpec);
  const widePack = isWideMode ? _buildWideVirtualData(rows, wideSpec, widget) : null;
  const timeField = isWideMode
    ? "__xLabel"
    : (dc.timeField || dc.xField || (rows?.[0] && Object.prototype.hasOwnProperty.call(rows[0], "ts_time") ? "ts_time" : Object.keys(rows?.[0] || {})[0] || "ts_time"));
  const granField = isWideMode ? "" : (dc.granularityField || (rows?.[0] && Object.prototype.hasOwnProperty.call(rows[0], "granularity") ? "granularity" : ""));
  const seriesList = isWideMode ? widePack.seriesList : _normalizeSeries(widget, rows);
  const bandGroups = isWideMode && Array.isArray(widePack?.bandGroups) ? widePack.bandGroups : [];
  const bandByMidField = new Map(bandGroups.filter((b) => b.midField).map((b) => [b.midField, b]));
  const seriesMapByField = new Map(seriesList.map((s) => [s.field, s]));

  // 持久保存组件交互态（粒度 / 时间锚点 / 隐藏系列 / 选中编辑系列 / 未保存改动 / 横表视窗缩放）
  // 默认不自动选中任何编辑曲线（activeEditIdx = -1），只有显式选中某条曲线后才允许拖拽改值
  const curDsCode = String(dc.datasetCode || "");
  const state = (container.__tsState = container.__tsState || {
    datasetCode: curDsCode,
    granularity: st.granularity || "day",
    anchor: new Date(),
    displayMode: st.displayMode || "line", // line | area | stack | bar | combo
    hiddenSet: new Set(),
    activeEditIdx: -1,
    dirtyMap: new Map(), // key: `${seriesField}::${rowIdOrTs}` -> { row, field, xLabel, origVal, newVal, pkVal }
    dragUndoStack: [], // 拖拽/批量改值单次撤销历史栈（支持 Ctrl+Z）
    zoomStart: 0,
    zoomEnd: 1,
  });
  if (state.datasetCode !== curDsCode) {
    state.datasetCode = curDsCode;
    state.dirtyMap.clear();
    state.dragUndoStack = [];
    state.activeEditIdx = -1;
  }
  if (typeof state.zoomStart !== "number") state.zoomStart = 0;
  if (typeof state.zoomEnd !== "number") state.zoomEnd = 1;
  if (!Array.isArray(state.dragUndoStack)) state.dragUndoStack = [];
  const pushDragUndo = () => {
    const snap = new Map();
    state.dirtyMap.forEach((v, k) => snap.set(k, { ...v }));
    state.dragUndoStack.push(snap);
    if (state.dragUndoStack.length > 30) state.dragUndoStack.shift();
  };
  const popDragUndo = () => {
    if (!state.dragUndoStack.length) return false;
    const prev = state.dragUndoStack.pop();
    state.dirtyMap.clear();
    prev.forEach((v, k) => state.dirtyMap.set(k, v));
    return true;
  };
  if (interactive && !container.__tsUndoKeyBound) {
    container.__tsUndoKeyBound = true;
    container.tabIndex = container.tabIndex >= 0 ? container.tabIndex : 0;
    container.addEventListener("keydown", (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z" && state.dragUndoStack.length) {
        ev.preventDefault();
        ev.stopPropagation();
        if (popDragUndo()) container.__tsRepaint?.();
      }
    });
  }
  if (!interactive) {
    state.granularity = st.granularity || state.granularity || "day";
    state.displayMode = st.displayMode || state.displayMode || "line";
  }
  if (state.activeEditIdx >= seriesList.length || state.activeEditIdx < -1) state.activeEditIdx = -1;

  const getFilteredRows = () => {
    if (isWideMode && widePack) {
      const full = widePack.virtualRows;
      const total = full.length;
      if (total <= 2 || (state.zoomStart <= 0 && state.zoomEnd >= 1)) return full;
      const sIdx = Math.max(0, Math.min(total - 2, Math.floor(state.zoomStart * total)));
      const eIdx = Math.max(sIdx + 2, Math.min(total, Math.ceil(state.zoomEnd * total)));
      return full.slice(sIdx, eIdx);
    }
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
    const pkVal = isWideMode ? row.__ptCol : (row.id ?? row[ec.pkField] ?? row[timeField]);
    const k = `${field}::${pkVal}`;
    if (state.dirtyMap.has(k)) return state.dirtyMap.get(k).newVal;
    const raw = row[field];
    if (raw === null || raw === undefined || raw === "") return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  };

  const setDirtyVal = (row, field, newVal) => {
    const sObj = seriesMapByField.get(field);
    // 横表模式：禁止拖拽/修改超出该行有效点数（如 2 月禁止修改 d30/d31）
    if (isWideMode && sObj && Number.isInteger(row.__ptIdx) && row.__ptIdx >= sObj.validCount) {
      return;
    }
    const pkVal = isWideMode ? row.__ptCol : (row.id ?? row[ec.pkField] ?? row[timeField]);
    const rawOrig = row[field];
    const origVal = rawOrig === null || rawOrig === undefined || rawOrig === "" ? 0 : (Number(rawOrig) || 0);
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
      state.dirtyMap.set(k, {
        row,
        field,
        dbField: isWideMode ? (sObj?.pointCols?.[row.__ptIdx] || row.__ptCol) : field,
        whereKeys: isWideMode && sObj ? sObj.whereKeys : null,
        sourceRow: isWideMode && sObj ? sObj.sourceRow : row,
        xLabel: String(row[timeField] || ""),
        origVal,
        newVal: v,
        pkVal,
      });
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

  const getActiveEditSeries = () => {
    if (!canEdit || state.activeEditIdx < 0) return null;
    const s = seriesList[state.activeEditIdx];
    if (!s || !s.editable || state.hiddenSet.has(s.field)) return null;
    return s;
  };

  const getDirtySummary = () => {
    const byField = new Map();
    state.dirtyMap.forEach((item) => {
      if (!byField.has(item.field)) byField.set(item.field, []);
      byField.get(item.field).push(item);
    });
    const parts = [];
    byField.forEach((arr, fld) => {
      const s = seriesList.find((x) => x.field === fld);
      parts.push(`${s?.title || fld}: ${arr.length}点`);
    });
    return {
      totalCnt: state.dirtyMap.size,
      byField,
      seriesCount: byField.size,
      tipText: parts.length ? `${parts.join(" / ")} · 点击保存全部修改` : "点击保存到数据库",
    };
  };

  const triggerSaveToDb = async (scope = "all") => {
    const activeSeries = getActiveEditSeries();
    const items = scope === "active" && activeSeries
      ? getDirtyForField(activeSeries.field)
      : [...state.dirtyMap.values()];
    if (!items.length) {
      showToast("当前无待保存的曲线修改", "info");
      return;
    }
    const seriesTitleMap = new Map(seriesList.map((s) => [s.field, s.title || s.field]));
    const uniqFields = [...new Set(items.map((it) => it.field))];
    const changes = items.map((it) => ({
      field: it.field,
      dbField: it.dbField || it.field,
      whereKeys: it.whereKeys || null,
      seriesTitle: seriesTitleMap.get(it.field) || it.field,
      pkValue: it.pkVal,
      xLabel: it.xLabel,
      oldValue: it.origVal,
      newValue: it.newVal,
      row: it.row,
    }));
    const clearSavedDirty = () => {
      items.forEach((it) => {
        it.row[it.field] = it.newVal;
        if (isWideMode && it.sourceRow && it.dbField) {
          it.sourceRow[it.dbField] = it.newVal;
        }
        state.dirtyMap.delete(`${it.field}::${it.pkVal}`);
      });
      repaint();
    };
    const widePkLabel = isWideMode && wideSpec?.keyFields?.length ? wideSpec.keyFields.join(",") : "";
    const req = {
      widget,
      field: uniqFields.length === 1 ? uniqFields[0] : uniqFields.join(","),
      fields: uniqFields,
      xField: timeField,
      pkField: ec.pkField || widePkLabel || (items[0].row?.id !== undefined ? "id" : timeField),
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
        reason: uniqFields.length > 1 ? `时间序列多曲线(${uniqFields.length}条)拖拽修改` : "时间序列曲线拖拽修改",
        updates: changes.map((c) => (
          c.whereKeys
            ? { field: c.dbField, value: c.newValue, where_keys: c.whereKeys, old_value: c.oldValue }
            : { field: c.dbField || c.field, value: c.newValue, pk_field: req.pkField, pk_value: c.pkValue, old_value: c.oldValue }
        )),
      });
      clearSavedDirty();
      showToast(res.pending_approval ? `已提交审批 (${res.approval_uid})` : `已保存 ${uniqFields.length} 条曲线共 ${changes.length} 个数据点到数据库`, "ok");
    } catch (err) {
      showToast(`保存失败: ${err.message}`, "danger");
    }
  };

  const renderShell = () => {
    container.__tsRepaint = repaint;
    const dirtySum = getDirtySummary();
    const dirtyLabel = dirtySum.seriesCount > 1
      ? `● ${dirtySum.seriesCount}线·${dirtySum.totalCnt}点未存`
      : `● ${dirtySum.totalCnt}点未存`;
    container.innerHTML = `
      <div class="ts-curve-root">
        <div class="ts-curve-bar">
          ${isWideMode ? `
            <span class="ts-win-lbl mono" title="横表自适应模式（每行一条曲线）">横表 · ${widePack.effectiveTotal}点 · ${seriesList.length}线</span>
            <div class="ts-nav-group">
              <button type="button" class="ts-icon-btn" data-ts-zoom="left" title="视窗左移">◀</button>
              <button type="button" class="ts-icon-btn" data-ts-zoom="in" title="放大局部时段">＋</button>
              <button type="button" class="ts-icon-btn" data-ts-zoom="out" title="缩小视窗">－</button>
              <button type="button" class="ts-icon-btn" data-ts-zoom="right" title="视窗右移">▶</button>
              <button type="button" class="ts-icon-btn" data-ts-zoom="reset" title="显示全段">全段</button>
            </div>
          ` : `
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
          `}
          <div class="ts-right-ops">
            ${canEdit && dirtySum.totalCnt ? `<span class="ts-dirty-pill" data-ts-save="1" title="${_esc(dirtySum.tipText)}">${dirtyLabel}</span>` : ""}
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
            const sDirtyCnt = canEdit ? getDirtyForField(s.field).length : 0;
            return `<span class="ts-leg-item ${isHidden ? "is-hidden" : ""} ${isEditTarget ? "is-edit-active" : ""}" data-ts-leg="${idx}" title="点击隐藏/显示${canEdit && s.editable ? " · 点 ✎ 切换拖拽曲线" : ""}">
              <span class="ts-leg-swatch" style="background:${_esc(s.color)};${s.lineStyle === "dashed" ? "border-top:2px dashed " + _esc(s.color) + ";background:transparent;height:0;" : ""}"></span>
              <span class="ts-leg-title">${_esc(s.title)}${s.yAxisIndex === 1 ? " (右)" : ""}</span>
              ${sDirtyCnt ? `<span class="ts-leg-dirty-dot mono" title="未保存 ${sDirtyCnt} 点">${sDirtyCnt}</span>` : ""}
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
          if (v === null) return;
          sumPos += Math.max(0, v);
          if (v < mn) mn = v;
        });
        if (stackedList.length && sumPos > mx) mx = sumPos;
        normalList.forEach((s) => {
          const v = getEffectiveVal(viewRows[i], s.field);
          if (v === null) return;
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
        if (val === null) continue;
        const base = isSt ? stackBaseBar[s.yAxisIndex][i] : 0;
        const top = base + val;
        if (isSt) stackBaseBar[s.yAxisIndex][i] = top;
        const yTop = yAt(top, s.yAxisIndex);
        const yBot = yAt(base, s.yAxisIndex);
        const cx = xAt(i) + xShift;
        ctx.fillRect(cx - singleBarW / 2, Math.min(yTop, yBot), singleBarW - 1, Math.max(1, Math.abs(yBot - yTop)));
      }
    });

    // 4. 绘制曲线包络带阴影（上下限区间带，遇 null 断点分段闭合，绝不乱连）
    if (bandGroups.length) {
      bandGroups.forEach((bg) => {
        if (state.hiddenSet.has(bg.lowerField) || state.hiddenSet.has(bg.upperField)) return;
        const uPts = [];
        const lPts = [];
        const segs = [];
        let segS = -1;
        for (let i = 0; i < n; i++) {
          const lv = getEffectiveVal(viewRows[i], bg.lowerField);
          const uv = getEffectiveVal(viewRows[i], bg.upperField);
          if (lv !== null && uv !== null) {
            const lo = Math.min(lv, uv);
            const hi = Math.max(lv, uv);
            uPts.push([xAt(i), yAt(hi, 0)]);
            lPts.push([xAt(i), yAt(lo, 0)]);
            if (segS < 0) segS = i;
          } else {
            uPts.push([xAt(i), null]);
            lPts.push([xAt(i), null]);
            if (segS >= 0) {
              segs.push([segS, i - 1]);
              segS = -1;
            }
          }
        }
        if (segS >= 0) segs.push([segS, n - 1]);
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, _hexToRgba(bg.color, 0.28));
        grad.addColorStop(1, _hexToRgba(bg.color, 0.08));
        segs.forEach(([a, b]) => {
          if (b - a < 1) return;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(uPts[a][0], uPts[a][1]);
          for (let i = a + 1; i <= b; i++) ctx.lineTo(uPts[i][0], uPts[i][1]);
          for (let i = b; i >= a; i--) ctx.lineTo(lPts[i][0], lPts[i][1]);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        });
      });
    }

    // 4.5 绘制曲线/平滑/阶梯/面积阴影/堆叠曲线系列
    const lineSeries = resolved.filter((s) => s.effType !== "bar");
    const stackBaseLine = { 0: new Array(n).fill(0), 1: new Array(n).fill(0) };
    const bgFill = pal?.dark === false ? "#FFFFFF" : "#0B1528";
    const seriesPtsMap = new Map();

    lineSeries.forEach((s) => {
      const isEditTarget = canEdit && s.editable && s._idx === state.activeEditIdx;
      const pts = [];
      const basePts = [];
      for (let i = 0; i < n; i++) {
        const val = getEffectiveVal(viewRows[i], s.field);
        if (val === null) {
          pts.push([xAt(i), null, null]);
          basePts.push([xAt(i), padT + plotH]);
          continue;
        }
        const base = s.effStack ? stackBaseLine[s.yAxisIndex][i] : 0;
        const top = base + val;
        if (s.effStack) stackBaseLine[s.yAxisIndex][i] = top;
        pts.push([xAt(i), yAt(top, s.yAxisIndex), val]);
        basePts.push([xAt(i), s.effStack ? yAt(base, s.yAxisIndex) : padT + plotH]);
      }
      seriesPtsMap.set(s._idx, pts);

      // 若曲线存在未保存拖拽改动，先画原值虚线参考基线（支持多曲线同时展示原值参考，遇 null 自然断开）
      if (canEdit && getDirtyForField(s.field).length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = _hexToRgba(s.color, 0.42);
        ctx.lineWidth = 1.4;
        let origStarted = false;
        for (let i = 0; i < n; i++) {
          const rawO = viewRows[i][s.field];
          if (rawO === null || rawO === undefined || rawO === "") {
            origStarted = false;
            continue;
          }
          const ov = Number(rawO);
          if (!Number.isFinite(ov)) {
            origStarted = false;
            continue;
          }
          const ox = xAt(i), oy = yAt(ov, s.yAxisIndex);
          if (!origStarted) {
            ctx.moveTo(ox, oy);
            origStarted = true;
          } else {
            ctx.lineTo(ox, oy);
          }
        }
        ctx.stroke();
        ctx.restore();
      }

      const traceSegment = (startIdx, endIdx) => {
        for (let i = startIdx; i <= endIdx; i++) {
          const [x, y] = pts[i];
          if (i === startIdx) {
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
        }
      };

      // 提取连续有效点段（用于断点折线与分段面积填充，避免短月尾部掉崖到 0）
      const validSegs = [];
      let segS = -1;
      for (let i = 0; i < pts.length; i++) {
        if (pts[i][1] !== null) {
          if (segS < 0) segS = i;
        } else if (segS >= 0) {
          validSegs.push([segS, i - 1]);
          segS = -1;
        }
      }
      if (segS >= 0) validSegs.push([segS, pts.length - 1]);

      // 面积阴影填充（按连续有效段独立闭合）
      if (s.effArea && validSegs.length) {
        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, _hexToRgba(s.color, 0.36));
        grad.addColorStop(1, _hexToRgba(s.color, 0.03));
        validSegs.forEach(([a, b]) => {
          if (b - a < 1) return;
          ctx.save();
          ctx.beginPath();
          traceSegment(a, b);
          for (let i = b; i >= a; i--) {
            ctx.lineTo(basePts[i][0], basePts[i][1]);
          }
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        });
      }

      // 曲线描边（选中编辑态增加外发光高亮提示）
      ctx.save();
      ctx.beginPath();
      validSegs.forEach(([a, b]) => {
        if (b >= a) traceSegment(a, b);
      });
      ctx.strokeStyle = s.color;
      ctx.lineWidth = isEditTarget ? s.lineWidth + 1.0 : s.lineWidth;
      if (isEditTarget) {
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 8;
      }
      if (s.lineStyle === "dashed") ctx.setLineDash([7, 4]);
      else if (s.lineStyle === "dotted") ctx.setLineDash([2, 3]);
      ctx.stroke();
      ctx.restore();

      // 节点点型（高密点数自动收敛，null 断点跳过；包络带主线越限时高亮红色告警圈）
      const effPointSize = isEditTarget ? Math.max(4.5, s.pointSize) : s.pointSize;
      const effPointShape = isEditTarget && s.pointShape === "none" ? "circle" : (n > 180 && !isEditTarget ? "none" : s.pointShape);
      const midBand = bandByMidField.get(s.field) || null;
      pts.forEach(([x, y, val], i) => {
        if (y === null) return;
        const pkVal = isWideMode ? viewRows[i].__ptCol : (viewRows[i].id ?? viewRows[i][ec.pkField] ?? viewRows[i][timeField]);
        const isDirty = state.dirtyMap.has(`${s.field}::${pkVal}`);
        let isOutOfBand = false;
        if (midBand && val !== null) {
          const lv = getEffectiveVal(viewRows[i], midBand.lowerField);
          const uv = getEffectiveVal(viewRows[i], midBand.upperField);
          if (lv !== null && uv !== null && (val < Math.min(lv, uv) || val > Math.max(lv, uv))) {
            isOutOfBand = true;
          }
        }
        if (isOutOfBand) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(x, y, Math.max(5.5, effPointSize + 2.2), 0, Math.PI * 2);
          ctx.strokeStyle = "#EF4444";
          ctx.lineWidth = 2;
          ctx.fillStyle = "rgba(239,68,68,0.22)";
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        _drawPointShape(
          ctx,
          isOutOfBand ? "circle" : effPointShape,
          x,
          y,
          isDirty ? effPointSize + 1.4 : (isOutOfBand ? Math.max(3.8, effPointSize) : effPointSize),
          isDirty ? "#F59E0B" : (isOutOfBand ? "#EF4444" : s.pointColor),
          bgFill
        );
      });
    });

    lastPlotMeta = { viewRows, padL, padR, padT, padB, plotW, plotH, rangeL, rangeR, xAt, yAt, resolved, seriesPtsMap };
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
    // 横表高密点视窗缩放和平移（放大/缩小/左移/右移/全段，state.zoomStart/zoomEnd 为 0..1 归一化比例）
    const applyWideZoom = (action) => {
      const total = isWideMode && widePack ? widePack.virtualRows.length : rows.length;
      if (total <= 2) return;
      let s = Math.max(0, Math.min(1, Number(state.zoomStart) || 0));
      let e = Math.max(0, Math.min(1, Number(state.zoomEnd) || 1));
      if (e <= s) { s = 0; e = 1; }
      const minSpan = Math.min(1, Math.max(10 / total, 0.04));
      let span = Math.max(minSpan, e - s);
      if (action === "reset") {
        s = 0;
        e = 1;
      } else if (action === "in") {
        const nextSpan = Math.max(minSpan, span * 0.5);
        const mid = (s + e) / 2;
        s = Math.max(0, mid - nextSpan / 2);
        e = Math.min(1, s + nextSpan);
      } else if (action === "out") {
        const nextSpan = Math.min(1, span * 2);
        const mid = (s + e) / 2;
        s = Math.max(0, mid - nextSpan / 2);
        e = Math.min(1, s + nextSpan);
        if (e - s < nextSpan) s = Math.max(0, e - nextSpan);
      } else if (action === "left") {
        const step = Math.max(0.02, span * 0.35);
        s = Math.max(0, s - step);
        e = Math.min(1, s + span);
      } else if (action === "right") {
        const step = Math.max(0.02, span * 0.35);
        e = Math.min(1, e + step);
        s = Math.max(0, e - span);
      }
      state.zoomStart = Number(s.toFixed(4));
      state.zoomEnd = Number(e.toFixed(4));
      repaint();
    };
    container.querySelectorAll("[data-ts-zoom]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        applyWideZoom(btn.dataset.tsZoom);
      });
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
    // 点击图例标题：显隐控制（隐藏态灰显 + 删除线；若隐藏正在选中的编辑曲线则自动退出编辑态）
    container.querySelectorAll("[data-ts-leg]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-ts-pick-edit]")) return;
        e.stopPropagation();
        const legIdx = Number(el.dataset.tsLeg);
        const s = seriesList[legIdx];
        if (!s) return;
        const nextHide = !state.hiddenSet.has(s.field);
        const midBand = bandByMidField.get(s.field);
        const toggleFields = midBand ? [midBand.lowerField, midBand.midField, midBand.upperField].filter(Boolean) : [s.field];
        toggleFields.forEach((f) => {
          if (nextHide) state.hiddenSet.add(f);
          else state.hiddenSet.delete(f);
        });
        if (nextHide && state.activeEditIdx === legIdx) state.activeEditIdx = -1;
        repaint();
      });
    });
    // 切换待拖拽编辑的目标曲线（再次点击已选中的 ✎ 则退出选中态）
    container.querySelectorAll("[data-ts-pick-edit]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nextIdx = Number(btn.dataset.tsPickEdit);
        state.activeEditIdx = state.activeEditIdx === nextIdx ? -1 : nextIdx;
        if (state.activeEditIdx >= 0) {
          const s = seriesList[state.activeEditIdx];
          if (s) state.hiddenSet.delete(s.field);
        }
        repaint();
      });
    });

    const cvs = container.querySelector(".ts-canvas");
    const tipEl = container.querySelector(".ts-hover-tip");
    if (!cvs) return;

    // 命中检测：计算鼠标 (mx, my) 到各可见可编辑曲线像素线的最近垂直距离
    const hitTestEditableSeries = (mx, my) => {
      const out = { activeDist: Infinity, nearestIdx: -1, nearestDist: Infinity, inPlot: false };
      if (!lastPlotMeta) return out;
      const { padL, plotW, padT, plotH, viewRows, seriesPtsMap } = lastPlotMeta;
      if (mx < padL - 8 || mx > padL + plotW + 8 || my < padT - 8 || my > padT + plotH + 8) return out;
      out.inPlot = true;
      const n = viewRows.length;
      if (!n) return out;
      const tPos = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, ((mx - padL) / Math.max(1, plotW)) * (n - 1)));
      const i0 = Math.floor(tPos);
      const i1 = Math.min(n - 1, Math.ceil(tPos));
      const frac = tPos - i0;
      seriesList.forEach((s, idx) => {
        if (!s.editable || state.hiddenSet.has(s.field)) return;
        const pts = seriesPtsMap?.get(idx);
        if (!pts || !pts.length) return;
        const p0 = pts[i0], p1 = pts[i1];
        const nearPtIdx = Math.round(tPos);
        const pNear = pts[nearPtIdx];
        if (!pNear || pNear[1] === null) return;
        const yInterp = (p0[1] === null || p1[1] === null)
          ? pNear[1]
          : (i0 === i1 ? p0[1] : p0[1] + (p1[1] - p0[1]) * frac);
        const ptDist = Math.hypot(mx - pNear[0], my - pNear[1]);
        const dist = Math.min(Math.abs(my - yInterp), ptDist);
        if (idx === state.activeEditIdx) out.activeDist = dist;
        if (dist < out.nearestDist) {
          out.nearestDist = dist;
          out.nearestIdx = idx;
        }
      });
      return out;
    };

    // 悬停十字准星 Tooltip + 智能编辑光标
    const updateHover = (ev) => {
      if (!lastPlotMeta || !tipEl) return;
      const rect = cvs.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      if (canEdit) {
        const hit = hitTestEditableSeries(mx, my);
        if (getActiveEditSeries() && hit.activeDist <= 28) cvs.style.cursor = "ns-resize";
        else if (hit.nearestIdx >= 0 && hit.nearestDist <= 16) cvs.style.cursor = "pointer";
        else cvs.style.cursor = "default";
      }
      const { viewRows, padL, plotW, padT, plotH, resolved } = lastPlotMeta;
      if (mx < padL || mx > padL + plotW || my < padT || my > padT + plotH) {
        tipEl.style.display = "none";
        return;
      }
      const n = viewRows.length;
      const idx = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((mx - padL) / plotW) * (n - 1))));
      const row = viewRows[idx];
      tipEl.innerHTML = `<div class="mono ts-tip-head">${_esc(row[timeField])}</div>` +
        resolved.map((s) => {
          const evVal = getEffectiveVal(row, s.field);
          const mb = bandByMidField.get(s.field);
          let bandTag = "";
          if (mb && evVal !== null) {
            const lv = getEffectiveVal(row, mb.lowerField);
            const uv = getEffectiveVal(row, mb.upperField);
            if (lv !== null && uv !== null) {
              const lo = Math.min(lv, uv), hi = Math.max(lv, uv);
              const over = evVal < lo || evVal > hi;
              bandTag = `<span class="mono ts-tip-band" style="color:${over ? "#F87171" : "#94A3B8"};">[${lo}~${hi}]${over ? " 越限" : ""}</span>`;
            }
          }
          return `<div class="ts-tip-row">
          <span class="ts-tip-dot" style="background:${_esc(s.color)};"></span>
          <span class="ts-tip-lbl">${_esc(s.title)}</span>
          <b class="mono ts-tip-val">${evVal === null ? "—" : evVal}</b>${bandTag}
        </div>`;
        }).join("");
      // 先复位坐标并按容器宽度设置上限，再实测真实宽高做翻转与四边安全钳位
      tipEl.style.display = "block";
      tipEl.style.left = "0px";
      tipEl.style.top = "0px";
      tipEl.style.maxWidth = `${Math.max(140, Math.floor(rect.width - 16))}px`;
      const tw = tipEl.offsetWidth || 126;
      const th = tipEl.offsetHeight || 40;
      let left = mx + 12;
      if (left + tw > rect.width - 8) left = mx - tw - 12;
      left = Math.max(8, Math.min(Math.max(8, rect.width - tw - 8), left));
      let top = my - 12;
      if (top + th > rect.height - 6) top = my - th - 10;
      top = Math.max(6, Math.min(Math.max(6, rect.height - th - 6), top));
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };
    cvs.addEventListener("mousemove", updateHover);
    cvs.addEventListener("mouseleave", () => { if (tipEl) tipEl.style.display = "none"; });
    if (isWideMode) {
      cvs.addEventListener("wheel", (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        ev.stopPropagation();
        applyWideZoom(ev.deltaY < 0 ? "in" : "out");
      }, { passive: false });
    }

    // 严格守卫：只有对曲线处于选中状态，且鼠标按在该选中曲线上，才允许做拖拽改值操作
    if (canEdit) {
      cvs.style.cursor = "default";
      cvs.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || !lastPlotMeta) return;
        const rect = cvs.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const hit = hitTestEditableSeries(mx, my);
        if (!hit.inPlot) return;

        const activeSeries = getActiveEditSeries();
        // 情况 A：当前未选中任何曲线 -> 严禁拖拽；仅在点击可编辑曲线本体时选中它
        if (!activeSeries) {
          if (hit.nearestIdx >= 0 && hit.nearestDist <= 16) {
            e.preventDefault();
            e.stopPropagation();
            state.activeEditIdx = hit.nearestIdx;
            repaint();
          }
          return;
        }
        // 情况 B：已选中某条曲线，但鼠标未按在该选中曲线附近 -> 切换选中或退出选中，绝不误拽
        if (hit.activeDist > 28) {
          e.preventDefault();
          e.stopPropagation();
          if (hit.nearestIdx >= 0 && hit.nearestIdx !== state.activeEditIdx && hit.nearestDist <= 16) {
            state.activeEditIdx = hit.nearestIdx;
          } else {
            state.activeEditIdx = -1;
          }
          repaint();
          return;
        }

        // 情况 C：曲线已处于选中状态且鼠标按在选中曲线上 -> 允许连续拖拽修改数值
        e.preventDefault();
        e.stopPropagation();
        const { viewRows, padL, plotW, padT, plotH, rangeL, rangeR } = lastPlotMeta;
        const rg = activeSeries.yAxisIndex === 1 ? rangeR : rangeL;
        const n = viewRows.length;
        pushDragUndo();
        let prevIdx = -1;
        let prevVal = null;
        let dragRafId = 0;
        let lastMoveEv = null;

        const scheduleDragPaint = () => {
          if (dragRafId) return;
          dragRafId = requestAnimationFrame(() => {
            dragRafId = 0;
            paintCanvas();
            if (lastMoveEv) updateHover(lastMoveEv);
          });
        };

        const applyAt = (ev) => {
          const curX = ev.clientX - rect.left;
          const curY = ev.clientY - rect.top;
          const idx = n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((curX - padL) / plotW) * (n - 1))));
          const normY = Math.max(0, Math.min(1, 1 - (curY - padT) / plotH));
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
          lastMoveEv = ev;
          scheduleDragPaint();
        };

        applyAt(e);
        const onMove = (mv) => applyAt(mv);
        const onUp = () => {
          if (dragRafId) {
            cancelAnimationFrame(dragRafId);
            dragRafId = 0;
          }
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", onUp);
          repaint();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", onUp);
      });
    }

    // 交互态右键菜单：保存到数据库 / 撤销 / 平滑 / 整体微调 / 切换显示模式
    if (interactive) {
      cvs.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideCtxMenu();
        const activeSeries = getActiveEditSeries();
        const dirtySum = getDirtySummary();
        const activeDirtyCnt = activeSeries ? getDirtyForField(activeSeries.field).length : 0;
        const hasSel = Boolean(activeSeries);
        const menu = document.createElement("div");
        menu.id = "tsCurveCtxMenu";
        menu.className = "ctx-menu open";
        menu.style.cssText = `position:fixed;z-index:2600;left:${Math.min(window.innerWidth - 210, e.clientX)}px;top:${Math.min(window.innerHeight - 280, e.clientY)}px;`;
        const saveAllLbl = dirtySum.seriesCount > 1
          ? `💾 保存全部修改 (${dirtySum.seriesCount}线·${dirtySum.totalCnt}点)`
          : `💾 保存到数据库${dirtySum.totalCnt ? ` (${dirtySum.totalCnt})` : ""}`;
        menu.innerHTML = `
          ${canEdit ? `
            <button type="button" class="ctx-item" data-tsc="save_all" ${dirtySum.totalCnt ? "" : "disabled"}>${saveAllLbl}</button>
            ${dirtySum.seriesCount > 1 && activeDirtyCnt ? `<button type="button" class="ctx-item" data-tsc="save_active">💾 仅保存当前曲线 (${activeDirtyCnt}点)</button>` : ""}
            <button type="button" class="ctx-item" data-tsc="undo_step" ${state.dragUndoStack.length ? "" : "disabled"}>↩ 撤销上次改值 (Ctrl+Z)</button>
            ${dirtySum.seriesCount > 1 && activeDirtyCnt ? `<button type="button" class="ctx-item" data-tsc="undo_active">↶ 撤销当前曲线 (${activeDirtyCnt}点)</button>` : ""}
            <button type="button" class="ctx-item" data-tsc="undo_all" ${dirtySum.totalCnt ? "" : "disabled"}>↶ 撤销${dirtySum.seriesCount > 1 ? "全部" : "拖拽"}修改</button>
            <div class="ctx-sep"></div>
            <button type="button" class="ctx-item" data-tsc="interp_seg" ${hasSel ? "" : "disabled"}>📈 区段线性插值</button>
            <button type="button" class="ctx-item" data-tsc="shift_offset" ${hasSel ? "" : "disabled"}>↕ 整段整体平移...</button>
            <button type="button" class="ctx-item" data-tsc="smooth" ${hasSel ? "" : "disabled"}>〰 3点平滑选中曲线</button>
            <button type="button" class="ctx-item" data-tsc="up5" ${hasSel ? "" : "disabled"}>↑ 选中曲线 +5%</button>
            <button type="button" class="ctx-item" data-tsc="dn5" ${hasSel ? "" : "disabled"}>↓ 选中曲线 -5%</button>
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
            window.removeEventListener("mousedown", closeOnOutside);
            hideCtxMenu();
            const viewRows = getFilteredRows();
            if (act === "save_all") {
              triggerSaveToDb("all");
            } else if (act === "save_active") {
              triggerSaveToDb("active");
            } else if (act === "undo_step") {
              if (popDragUndo()) repaint();
            } else if (act === "undo_active" && activeSeries) {
              pushDragUndo();
              const prefix = `${activeSeries.field}::`;
              [...state.dirtyMap.keys()].forEach((k) => { if (k.startsWith(prefix)) state.dirtyMap.delete(k); });
              repaint();
            } else if (act === "undo_all") {
              pushDragUndo();
              state.dirtyMap.clear();
              repaint();
            } else if (act === "interp_seg" && activeSeries && viewRows.length >= 2) {
              pushDragUndo();
              const dirtyIndices = [];
              viewRows.forEach((r, idx) => {
                const pk = isWideMode ? r.__ptCol : (r.id ?? r[ec.pkField] ?? r[timeField] ?? idx);
                if (state.dirtyMap.has(`${activeSeries.field}::${pk}`)) dirtyIndices.push(idx);
              });
              const anchors = dirtyIndices.length >= 2 ? dirtyIndices : [0, viewRows.length - 1];
              for (let a = 0; a < anchors.length - 1; a++) {
                const i1 = anchors[a], i2 = anchors[a + 1];
                if (i2 - i1 <= 1) continue;
                const v1 = getEffectiveVal(viewRows[i1], activeSeries.field);
                const v2 = getEffectiveVal(viewRows[i2], activeSeries.field);
                if (v1 === null || v2 === null) continue;
                for (let ii = i1 + 1; ii < i2; ii++) {
                  if (getEffectiveVal(viewRows[ii], activeSeries.field) === null) continue;
                  setDirtyVal(viewRows[ii], activeSeries.field, v1 + ((v2 - v1) * (ii - i1)) / (i2 - i1));
                }
              }
              repaint();
            } else if (act === "shift_offset" && activeSeries && viewRows.length) {
              openQuickFormModal({
                title: "整段整体平移 / 缩放",
                fields: [
                  {
                    name: "mode",
                    label: "调整方式",
                    type: "select",
                    value: "add",
                    options: [
                      { value: "add", label: "整体加减平移 (+ / -)" },
                      { value: "pct", label: "按比例增减 (%)" },
                    ],
                  },
                  { name: "val", label: "调整数值", type: "number", value: "5", step: "any", placeholder: "如 5 或 -10" },
                ],
                onConfirm: (vals) => {
                  const num = Number(vals.val);
                  if (!Number.isFinite(num)) return false;
                  pushDragUndo();
                  if (vals.mode === "pct") {
                    const fac = 1 + num / 100;
                    viewRows.forEach((r) => {
                      const cur = getEffectiveVal(r, activeSeries.field);
                      if (cur !== null) setDirtyVal(r, activeSeries.field, cur * fac);
                    });
                  } else {
                    viewRows.forEach((r) => {
                      const cur = getEffectiveVal(r, activeSeries.field);
                      if (cur !== null) setDirtyVal(r, activeSeries.field, cur + num);
                    });
                  }
                  repaint();
                },
              });
            } else if (act === "smooth" && activeSeries && viewRows.length >= 3) {
              pushDragUndo();
              const vals = viewRows.map((r) => getEffectiveVal(r, activeSeries.field));
              for (let i = 1; i < vals.length - 1; i++) {
                if (vals[i - 1] === null || vals[i] === null || vals[i + 1] === null) continue;
                setDirtyVal(viewRows[i], activeSeries.field, (vals[i - 1] + vals[i] + vals[i + 1]) / 3);
              }
              repaint();
            } else if ((act === "up5" || act === "dn5") && activeSeries) {
              pushDragUndo();
              const factor = act === "up5" ? 1.05 : 0.95;
              viewRows.forEach((r) => {
                const cur = getEffectiveVal(r, activeSeries.field);
                if (cur !== null) setDirtyVal(r, activeSeries.field, cur * factor);
              });
              repaint();
            } else if (act.startsWith("mode_")) {
              state.displayMode = act.slice(5);
              repaint();
            } else if (act === "now") {
              if (isWideMode) {
                state.zoomStart = 0;
                state.zoomEnd = 1;
              } else {
                state.anchor = new Date();
              }
              repaint();
            }
          });
        });
      });
    }
  };

  repaint();
}
