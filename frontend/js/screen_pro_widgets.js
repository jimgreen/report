/**
 * v23.0 大屏精装复合与高颜值业务微件渲染器（全离线、零依赖、三端共享）
 * 包含 7 个高频复合/精装组件：
 * 1. page_nav    — 大屏分页导航栏（4 套风格：胶囊发光 / 黑金切角 / 工业图标 / 极简白，支持直接切换多页）
 * 2. pk_bar      — 双向对称 PK 对比条（左右镜像渐变条 + 顶部双侧汇总 PK 徽标）
 * 3. peak_bar    — 锥形尖峰渐变柱图（平滑尖峰渐变面积柱 + 峰值标记 + 悬浮提示）
 * 4. multi_gauge — 多环并列仪表盘组（2~4 环并列达成率 + 内发光圈 + 底部明细）
 * 5. quad_kpi    — 中心环四象限复合卡（中心总量发光环 + 四周 4 象限带图标指标卡）
 * 6. alert_feed  — 预警事件滚动卡（严重/异常/注意/正常等级灯 + 时间戳 + 自动平滑滚屏）
 * 7. device_lamp — 设备状态灯牌清单（图标 + 正常/异常实时计数 + 健康度灯带）
 */

function _esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function _toNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? "").replace(/[,%\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function _fmtNum(n) {
  const v = Number(n || 0);
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(1)}万`;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export const SCREEN_PRO_WIDGET_TYPES = new Set([
  "page_nav",
  "pk_bar",
  "peak_bar",
  "multi_gauge",
  "quad_kpi",
  "alert_feed",
  "device_lamp",
]);

export function isScreenProWidget(type) {
  return SCREEN_PRO_WIDGET_TYPES.has(type);
}

/** 统一分发 7 个精装复合微件渲染 */
export function renderScreenProWidget(container, widget, rows, pal, opts = {}) {
  if (container._timerId) {
    clearInterval(container._timerId);
    container._timerId = null;
  }
  switch (widget.type) {
    case "page_nav":
      return _renderPageNav(container, widget, pal, opts);
    case "pk_bar":
      return _renderPkBar(container, widget, rows, pal, opts);
    case "peak_bar":
      return _renderPeakBar(container, widget, rows, pal, opts);
    case "multi_gauge":
      return _renderMultiGauge(container, widget, rows, pal, opts);
    case "quad_kpi":
      return _renderQuadKpi(container, widget, rows, pal, opts);
    case "alert_feed":
      return _renderAlertFeed(container, widget, rows, pal, opts);
    case "device_lamp":
      return _renderDeviceLamp(container, widget, rows, pal, opts);
    default:
      return false;
  }
}

/* ==================== 1. 大屏分页导航栏 (page_nav) ==================== */
function _renderPageNav(container, widget, pal, opts = {}) {
  const st = widget.style || {};
  const navStyle = st.navStyle || "capsule"; // capsule | gold_chamfer | industrial_pill | light_pill
  const align = st.align || "center";
  const accent = st.color || st.accentColor || (navStyle === "gold_chamfer" ? "#E8B86D" : navStyle === "industrial_pill" ? "#2DD4BF" : navStyle === "light_pill" ? "#2563EB" : pal?.accent || "#38BDF8");
  const customItems = Array.isArray(st.items) && st.items.length
    ? st.items.map((x) => (typeof x === "string" ? { name: x } : x))
    : null;
  const pages = Array.isArray(opts.pages) && opts.pages.length > 1
    ? opts.pages
    : (customItems || (Array.isArray(opts.pages) && opts.pages.length ? opts.pages : [{ name: "态势总览" }, { name: "运营监控" }, { name: "风险预警" }, { name: "明细台账" }]));
  const activeIdx = Math.max(0, Math.min(pages.length - 1, Number(opts.activePageIdx ?? st.activeIndex ?? 0)));
  const justify = align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center";

  const btnsHtml = pages
    .map((pg, idx) => {
      const name = _esc(pg?.name || `第 ${idx + 1} 页`);
      const isAct = idx === activeIdx;
      return `<button type="button" class="bi-pnav-btn is-${navStyle} ${isAct ? "active" : ""}" data-pnav-idx="${idx}" style="--pnav-c:${accent};">
        ${st.showIcon !== false ? `<span class="bi-pnav-dot"></span>` : ""}
        <span>${name}</span>
      </button>`;
    })
    .join("");

  container.innerHTML = `<div class="bi-pnav-bar is-${navStyle}" style="justify-content:${justify};">${btnsHtml}</div>`;

  container.querySelectorAll("[data-pnav-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.dataset.pnavIdx);
      if (typeof opts.onSwitchPage === "function") {
        opts.onSwitchPage(idx, pages[idx]);
      } else {
        container.querySelectorAll("[data-pnav-idx]").forEach((b, i) => b.classList.toggle("active", i === idx));
      }
    });
  });
}

/* ==================== 2. 双向对称 PK 对比条 (pk_bar) ==================== */
function _renderPkBar(container, widget, rows, pal, opts = {}) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const sample = rows && rows.length
    ? rows
    : [
        { name: "核心产品A", a: 1840, b: 1520 },
        { name: "智慧方案B", a: 1460, b: 1690 },
        { name: "云端服务C", a: 1210, b: 1080 },
        { name: "终端设备D", a: 980, b: 1140 },
        { name: "运维保障E", a: 760, b: 690 },
      ];
  const keys = Object.keys(sample[0] || {});
  const numKeys = keys.filter((k) => typeof sample[0][k] === "number" || (!Number.isNaN(Number(sample[0][k])) && sample[0][k] !== ""));
  const strKeys = keys.filter((k) => !numKeys.includes(k));
  const xField = dc.xField || strKeys[0] || keys[0];
  const f1 = dc.yField || numKeys[0] || keys[1];
  const f2 = dc.yField2 || numKeys[1] || numKeys[0] || keys[2];

  // 按维度聚合
  const map = new Map();
  for (const r of sample) {
    const k = String(r[xField] ?? "—");
    const cur = map.get(k) || { name: k, v1: 0, v2: 0 };
    cur.v1 += _toNum(r[f1]);
    cur.v2 += _toNum(r[f2]);
    map.set(k, cur);
  }
  const items = [...map.values()].slice(0, Number(st.maxRows || 6));
  const max1 = Math.max(1, ...items.map((x) => x.v1));
  const max2 = Math.max(1, ...items.map((x) => x.v2));
  const sum1 = items.reduce((s, x) => s + x.v1, 0);
  const sum2 = items.reduce((s, x) => s + x.v2, 0);
  const c1 = st.leftColor || st.color || pal?.series?.[0] || "#38BDF8";
  const c2 = st.rightColor || st.accentColor || pal?.series?.[1] || "#F59E0B";
  const lbl1 = _esc(st.leftLabel || f1 || "指标A");
  const lbl2 = _esc(st.rightLabel || f2 || "指标B");

  const rowsHtml = items
    .map((it) => {
      const p1 = Math.max(6, Math.round((it.v1 / max1) * 100));
      const p2 = Math.max(6, Math.round((it.v2 / max2) * 100));
      return `<div class="bi-pk-row" data-pk-name="${_esc(it.name)}">
        <div class="bi-pk-side is-left">
          <span class="bi-pk-val mono">${_fmtNum(it.v1)}</span>
          <div class="bi-pk-track"><div class="bi-pk-fill" style="width:${p1}%;background:linear-gradient(90deg,${c1}33,${c1});"></div></div>
        </div>
        <div class="bi-pk-mid" title="${_esc(it.name)}">${_esc(it.name)}</div>
        <div class="bi-pk-side is-right">
          <div class="bi-pk-track"><div class="bi-pk-fill" style="width:${p2}%;background:linear-gradient(90deg,${c2},${c2}33);"></div></div>
          <span class="bi-pk-val mono">${_fmtNum(it.v2)}</span>
        </div>
      </div>`;
    })
    .join("");

  container.innerHTML = `<div class="bi-pk-wrap">
    <div class="bi-pk-head">
      <div class="bi-pk-team" style="color:${c1};"><span>${lbl1}</span><strong class="mono">${_fmtNum(sum1)}</strong></div>
      <span class="bi-pk-vs">VS</span>
      <div class="bi-pk-team is-right" style="color:${c2};"><strong class="mono">${_fmtNum(sum2)}</strong><span>${lbl2}</span></div>
    </div>
    <div class="bi-pk-list">${rowsHtml}</div>
  </div>`;

  if (typeof opts.onDrill === "function") {
    container.querySelectorAll(".bi-pk-row").forEach((el) => {
      el.style.cursor = "pointer";
      el.addEventListener("click", () => opts.onDrill(el.dataset.pkName));
    });
  }
}

/* ==================== 3. 锥形尖峰渐变柱图 (peak_bar) ==================== */
function _renderPeakBar(container, widget, rows, pal, opts = {}) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const sample = rows && rows.length
    ? rows
    : [
        { x: "1月", y: 520 },
        { x: "2月", y: 740 },
        { x: "3月", y: 610 },
        { x: "4月", y: 820 },
        { x: "5月", y: 690 },
        { x: "6月", y: 780 },
      ];
  const keys = Object.keys(sample[0] || {});
  const numKeys = keys.filter((k) => typeof sample[0][k] === "number" || (!Number.isNaN(Number(sample[0][k])) && sample[0][k] !== ""));
  const xField = dc.xField || keys.find((k) => !numKeys.includes(k)) || keys[0];
  const yField = dc.yField || dc.valueField || numKeys[0] || keys[1];

  const aggMap = new Map();
  for (const r of sample) {
    const k = String(r[xField] ?? "—");
    aggMap.set(k, (aggMap.get(k) || 0) + _toNum(r[yField]));
  }
  const items = [...aggMap.entries()].slice(0, 10).map(([label, val]) => ({ label, val }));
  const maxVal = Math.max(1, ...items.map((d) => d.val)) * 1.15;
  const topCol = st.topColor || st.accentColor || "#F59E0B";
  const botCol = st.bottomColor || st.color || pal?.series?.[0] || "#2DD4BF";
  const uid = String(widget.id || "pk").replace(/[^a-zA-Z0-9_]/g, "");

  const vw = 440;
  const vh = 210;
  const padL = 38;
  const padR = 14;
  const padT = 22;
  const padB = 30;
  const plotW = vw - padL - padR;
  const plotH = vh - padT - padB;
  const step = plotW / Math.max(1, items.length);

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((r) => {
      const y = (padT + plotH * (1 - r)).toFixed(1);
      const tick = _fmtNum(maxVal * r);
      return `<line x1="${padL}" y1="${y}" x2="${vw - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.12" stroke-dasharray="3 3"/>
        <text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="9" fill="currentColor" opacity="0.62">${tick}</text>`;
    })
    .join("");

  const peaks = items
    .map((d, i) => {
      const cx = padL + step * (i + 0.5);
      const halfW = Math.min(28, step * 0.44);
      const baseY = padT + plotH;
      const tipY = padT + plotH * (1 - d.val / maxVal);
      const cpY = baseY - (baseY - tipY) * 0.14;
      const pathD = `M ${(cx - halfW).toFixed(1)},${baseY} Q ${(cx - halfW * 0.22).toFixed(1)},${cpY.toFixed(1)} ${cx.toFixed(1)},${tipY.toFixed(1)} Q ${(cx + halfW * 0.22).toFixed(1)},${cpY.toFixed(1)} ${(cx + halfW).toFixed(1)},${baseY} Z`;
      return `<g class="bi-peak-item" data-peak-label="${_esc(d.label)}" style="cursor:pointer;">
        <path d="${pathD}" fill="url(#peak_${uid})" opacity="0.92"/>
        <circle cx="${cx.toFixed(1)}" cy="${tipY.toFixed(1)}" r="2.6" fill="${topCol}"/>
        ${st.showValue !== false ? `<text x="${cx.toFixed(1)}" y="${(tipY - 6).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${topCol}">${_fmtNum(d.val)}</text>` : ""}
        <text x="${cx.toFixed(1)}" y="${baseY + 15}" text-anchor="middle" font-size="9.5" fill="currentColor" opacity="0.78">${_esc(d.label.slice(0, 6))}</text>
      </g>`;
    })
    .join("");

  container.innerHTML = `<div style="width:100%;height:100%;color:${st.textColor || pal?.text || "#E2E8F0"};">
    <svg viewBox="0 0 ${vw} ${vh}" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block;">
      <defs>
        <linearGradient id="peak_${uid}" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="${topCol}" stop-opacity="0.98"/>
          <stop offset="55%" stop-color="${botCol}" stop-opacity="0.82"/>
          <stop offset="100%" stop-color="${botCol}" stop-opacity="0.18"/>
        </linearGradient>
      </defs>
      ${gridLines}
      <line x1="${padL}" y1="${padT + plotH}" x2="${vw - padR}" y2="${padT + plotH}" stroke="currentColor" stroke-opacity="0.28"/>
      ${peaks}
    </svg>
  </div>`;

  if (typeof opts.onDrill === "function") {
    container.querySelectorAll(".bi-peak-item").forEach((g) => {
      g.addEventListener("click", () => opts.onDrill(g.dataset.peakLabel));
    });
  }
}

/* ==================== 4. 多环并列仪表盘组 (multi_gauge) ==================== */
function _renderMultiGauge(container, widget, rows, pal) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const maxVal = _toNum(st.max) || 100;
  const ringCount = Math.max(2, Math.min(4, Number(st.ringCount || 3)));
  const unit = st.unit ?? "%";
  const palette = [
    st.color || pal?.series?.[0] || "#22D3EE",
    st.accentColor || pal?.series?.[1] || "#F59E0B",
    pal?.series?.[2] || "#10B981",
    pal?.series?.[3] || "#818CF8",
  ];

  let items = [];
  if (rows && rows.length) {
    const keys = Object.keys(rows[0] || {});
    const numKeys = keys.filter((k) => typeof rows[0][k] === "number" || (!Number.isNaN(Number(rows[0][k])) && rows[0][k] !== ""));
    const xField = dc.xField || keys.find((k) => !numKeys.includes(k)) || keys[0];
    const yField = dc.valueField || dc.yField || numKeys[0] || keys[1];
    const subField = dc.yField2 || numKeys[1] || "";
    const grouped = new Map();
    for (const r of rows) {
      const k = String(r[xField] ?? "指标");
      const cur = grouped.get(k) || { label: k, sum: 0, cnt: 0, sub: 0 };
      cur.sum += _toNum(r[yField]);
      cur.cnt += 1;
      if (subField) cur.sub += _toNum(r[subField]);
      grouped.set(k, cur);
    }
    const rawItems = [...grouped.values()].slice(0, ringCount);
    const localMax = Math.max(maxVal, ...rawItems.map((x) => x.sum / Math.max(1, x.cnt)));
    items = rawItems.map((x) => {
      const avgVal = x.sum / Math.max(1, x.cnt);
      const pct = localMax > 100 && unit === "%" ? Math.min(100, (avgVal / localMax) * 100) : Math.min(100, Math.max(0, (avgVal / maxVal) * 100));
      return {
        label: x.label,
        display: unit === "%" ? `${pct.toFixed(1)}%` : `${_fmtNum(avgVal)}${unit}`,
        pct,
        subText: subField ? `关联值 ${_fmtNum(x.sub)}` : `样本 ${x.cnt} 项`,
      };
    });
  } else {
    items = [
      { label: "产线达成率", display: "94.2%", pct: 94.2, subText: "实际 2,986 / 计划 3,170" },
      { label: "综合良品率", display: "91.7%", pct: 91.7, subText: "合格 1,834 / 总检 2,000" },
      { label: "设备稼动率", display: "82.5%", pct: 82.5, subText: "在线 165 / 总数 200" },
    ].slice(0, ringCount);
  }

  const r = 36;
  const circ = 2 * Math.PI * r;
  const html = items
    .map((it, idx) => {
      const col = palette[idx % palette.length];
      const offset = (circ * (1 - Math.max(0.02, Math.min(1, it.pct / 100)))).toFixed(1);
      return `<div class="bi-mg-item">
        <div class="bi-mg-ring">
          <svg viewBox="0 0 96 96">
            <circle cx="48" cy="48" r="${r + 6}" fill="none" stroke="${col}" stroke-opacity="0.22" stroke-width="1.2" stroke-dasharray="3 3"/>
            <circle cx="48" cy="48" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.14" stroke-width="7"/>
            <circle cx="48" cy="48" r="${r}" fill="none" stroke="${col}" stroke-width="7" stroke-linecap="round"
              stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset}" transform="rotate(-90 48 48)"
              style="filter:drop-shadow(0 0 5px ${col}88);"/>
          </svg>
          <div class="bi-mg-center">
            <strong class="mono" style="color:${col};">${_esc(it.display)}</strong>
            <span>${_esc(it.label.slice(0, 7))}</span>
          </div>
        </div>
        ${st.showDetail !== false ? `<div class="bi-mg-sub">${_esc(it.subText)}</div>` : ""}
      </div>`;
    })
    .join("");

  container.innerHTML = `<div class="bi-mg-wrap" style="color:${st.textColor || pal?.text || "#E2E8F0"};">${html}</div>`;
}

/* ==================== 5. 中心环四象限复合卡 (quad_kpi) ==================== */
function _renderQuadKpi(container, widget, rows, pal) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const palette = [
    st.color || pal?.series?.[0] || "#38BDF8",
    st.accentColor || pal?.series?.[1] || "#F59E0B",
    pal?.series?.[2] || "#2DD4BF",
    pal?.series?.[3] || "#818CF8",
  ];
  let items = [];
  if (rows && rows.length) {
    const keys = Object.keys(rows[0] || {});
    const numKeys = keys.filter((k) => typeof rows[0][k] === "number" || (!Number.isNaN(Number(rows[0][k])) && rows[0][k] !== ""));
    const xField = dc.xField || keys.find((k) => !numKeys.includes(k)) || keys[0];
    const yField = dc.valueField || dc.yField || numKeys[0] || keys[1];
    const agg = new Map();
    for (const r of rows) {
      const k = String(r[xField] ?? "指标");
      agg.set(k, (agg.get(k) || 0) + _toNum(r[yField]));
    }
    items = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([label, val]) => ({ label, val }));
  } else {
    items = [
      { label: "金融板块", val: 3040 },
      { label: "贸易流通", val: 2360 },
      { label: "现代服务", val: 2380 },
      { label: "文旅产业", val: 2120 },
    ];
  }
  while (items.length < 4) items.push({ label: `指标 ${items.length + 1}`, val: 0 });
  const total = Math.max(1, items.reduce((s, x) => s + x.val, 0));
  const unit = st.unit || "";

  // 构建中心分段圆环 SVG
  const r = 34;
  const circ = 2 * Math.PI * r;
  let acc = 0;
  const segs = items
    .map((it, idx) => {
      const frac = Math.max(0.03, it.val / total);
      const len = Math.max(2, circ * frac - 3);
      const dashOffset = -acc;
      acc += circ * frac;
      return `<circle cx="48" cy="48" r="${r}" fill="none" stroke="${palette[idx]}" stroke-width="8"
        stroke-dasharray="${len.toFixed(1)} ${(circ - len).toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" transform="rotate(-90 48 48)"/>`;
    })
    .join("");

  const card = (idx, alignRight = false) => {
    const it = items[idx];
    const col = palette[idx];
    const pct = ((it.val / total) * 100).toFixed(1);
    return `<div class="bi-qk-card ${alignRight ? "is-right" : ""}" style="--qk-c:${col};">
      <div class="bi-qk-label">${_esc(it.label)}</div>
      <div class="bi-qk-val mono" style="color:${col};">${_fmtNum(it.val)}<small>${_esc(unit)}</small></div>
      <div class="bi-qk-pct mono">${pct}%</div>
    </div>`;
  };

  container.innerHTML = `<div class="bi-qk-wrap" style="color:${st.textColor || pal?.text || "#E2E8F0"};">
    <div class="bi-qk-col">${card(0, false)}${card(2, false)}</div>
    <div class="bi-qk-hub">
      <svg viewBox="0 0 96 96">
        <circle cx="48" cy="48" r="${r + 8}" fill="none" stroke="${palette[0]}" stroke-opacity="0.25" stroke-width="1.2" stroke-dasharray="4 3"/>
        ${segs}
      </svg>
      <div class="bi-qk-hub-txt">
        <strong class="mono">${_fmtNum(total)}</strong>
        <span>${_esc(st.centerLabel || "核心总量")}</span>
      </div>
    </div>
    <div class="bi-qk-col">${card(1, true)}${card(3, true)}</div>
  </div>`;
}

/* ==================== 6. 预警事件滚动卡 (alert_feed) ==================== */
function _renderAlertFeed(container, widget, rows, pal) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const maxRows = Number(st.maxRows || 8);
  const sample = rows && rows.length
    ? rows.slice(0, maxRows)
    : [
        { target: "1号主变 A相", msg: "绕组温度接近阈值上限", level: "严重", time: "10:24:18" },
        { target: "东区供水管网 #04", msg: "管压瞬时波动 +0.18MPa", level: "异常", time: "10:19:42" },
        { target: "SMT 2号线贴片机", msg: "供料器余量低于 15%", level: "预警", time: "10:11:05" },
        { target: "冷水机组 #02", msg: "运行工况恢复稳定", level: "正常", time: "09:58:30" },
        { target: "配电室开关柜 #08", msg: "谐波畸变率轻度偏高", level: "注意", time: "09:42:11" },
      ];

  const keys = Object.keys(sample[0] || {});
  const levelKey = dc.levelField || keys.find((k) => /status|level|state|grade|alarm/i.test(k)) || keys[keys.length - 1];
  const titleKey = dc.xField || keys.find((k) => k !== levelKey) || keys[0];
  const msgKey = dc.yField || keys.find((k) => k !== levelKey && k !== titleKey) || titleKey;
  const timeKey = keys.find((k) => /time|date|ts|at/i.test(k)) || "";

  const classifyLevel = (raw) => {
    const s = String(raw ?? "");
    if (/严重|告警|故障|危|error|critical|high/i.test(s)) return { cls: "danger", text: s || "告警" };
    if (/异常|预警|注意|偏高|繁忙|warn|medium/i.test(s)) return { cls: "warn", text: s || "预警" };
    return { cls: "ok", text: s || "正常" };
  };

  const rowsHtml = sample
    .map((r) => {
      const lv = classifyLevel(r[levelKey]);
      const title = _esc(r[titleKey] ?? "监测点");
      const detail = msgKey !== titleKey ? _esc(r[msgKey] ?? "") : "";
      const tm = timeKey ? _esc(String(r[timeKey] ?? "").slice(0, 19)) : "";
      return `<div class="bi-af-item is-${lv.cls}">
        <span class="bi-af-dot"></span>
        <div class="bi-af-main">
          <div class="bi-af-top">
            <strong class="bi-af-title" title="${title}">${title}</strong>
            <span class="bi-af-badge">${_esc(lv.text)}</span>
          </div>
          <div class="bi-af-sub">
            <span title="${detail}">${detail || "运行状态实时监测"}</span>
            ${tm ? `<span class="mono">${tm}</span>` : ""}
          </div>
        </div>
      </div>`;
    })
    .join("");

  container.innerHTML = `<div class="bi-af-wrap" style="color:${st.textColor || pal?.text || "#E2E8F0"};"><div class="bi-af-list">${rowsHtml}</div></div>`;

  // 自动温和滚屏
  const wrap = container.querySelector(".bi-af-wrap");
  if (wrap && st.autoScroll !== false && sample.length > 3) {
    let pos = 0;
    container._timerId = setInterval(() => {
      if (!document.body.contains(wrap)) {
        clearInterval(container._timerId);
        return;
      }
      if (wrap.scrollHeight <= wrap.clientHeight + 4) return;
      pos += 1;
      if (pos >= wrap.scrollHeight - wrap.clientHeight) pos = 0;
      wrap.scrollTop = pos;
    }, 65);
  }
}

/* ==================== 7. 设备状态灯牌清单 (device_lamp) ==================== */
function _renderDeviceLamp(container, widget, rows, pal) {
  const dc = widget.dataConfig || {};
  const st = widget.style || {};
  const maxRows = Number(st.maxRows || 6);
  const accent = st.color || pal?.accent || "#38BDF8";

  let items = [];
  if (rows && rows.length) {
    const keys = Object.keys(rows[0] || {});
    const numKeys = keys.filter((k) => typeof rows[0][k] === "number" || (!Number.isNaN(Number(rows[0][k])) && rows[0][k] !== ""));
    const xField = dc.xField || keys.find((k) => !numKeys.includes(k)) || keys[0];
    const okField = dc.yField || numKeys[0] || "";
    const errField = dc.yField2 || numKeys[1] || "";
    const statusKey = keys.find((k) => /status|state|health/i.test(k));

    if (okField && errField) {
      items = rows.slice(0, maxRows).map((r) => ({
        name: String(r[xField] ?? "设备"),
        ok: Math.round(_toNum(r[okField])),
        err: Math.round(_toNum(r[errField])),
      }));
    } else {
      // 按类别聚合统计正常/异常数量
      const map = new Map();
      for (const r of rows) {
        const k = String(r[xField] ?? "设备组");
        const cur = map.get(k) || { name: k, ok: 0, err: 0 };
        const stTxt = statusKey ? String(r[statusKey] ?? "") : "";
        if (/告警|异常|故障|预警|离线|err|warn/i.test(stTxt)) cur.err += 1;
        else cur.ok += okField ? Math.max(1, Math.round(_toNum(r[okField]))) : 1;
        map.set(k, cur);
      }
      items = [...map.values()].slice(0, maxRows);
    }
  } else {
    items = [
      { name: "消防栓监测", ok: 48, err: 0 },
      { name: "烟感传感器", ok: 120, err: 1 },
      { name: "高清摄像头", ok: 99, err: 0 },
      { name: "温湿度节点", ok: 64, err: 2 },
    ];
  }

  const html = items
    .map((it) => {
      const total = Math.max(1, it.ok + it.err);
      const rate = ((it.ok / total) * 100).toFixed(0);
      return `<div class="bi-dl-row" style="--dl-c:${accent};">
        <span class="bi-dl-ico"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="12" cy="12" r="3"/></svg></span>
        <span class="bi-dl-name" title="${_esc(it.name)}">${_esc(it.name)}</span>
        <span class="bi-dl-stat"><i class="bi-dl-dot is-ok"></i>正常 <strong class="mono">${it.ok}</strong></span>
        <span class="bi-dl-stat"><i class="bi-dl-dot is-err"></i>异常 <strong class="mono">${it.err}</strong></span>
        ${st.showRatio !== false ? `<span class="bi-dl-pct mono">${rate}%</span>` : ""}
      </div>`;
    })
    .join("");

  container.innerHTML = `<div class="bi-dl-wrap" style="color:${st.textColor || pal?.text || "#E2E8F0"};">${html}</div>`;
}
