/**
 * v21.1 统一开源免费离线可视化引擎渲染器（零外网 CDN、按需懒加载、严格资源回收）：
 * - Apache ECharts-GL (Apache-2.0): gl_bar3d / gl_surface3d / gl_scatter3d / gl_globe
 * - uPlot (MIT): viz_uplot_scope（百万点级高频时序示波图）
 * - Mermaid.js (MIT): viz_mermaid（流程图 / 时序图 / 状态图 / 架构图）
 * - Cytoscape.js (MIT): viz_cyto_topo（交互式电网/算网/业务拓扑网）
 * - 原生轻量矢量工程排程: viz_gantt（甘特排程图）/ viz_timeline（多轨事件时间轴）
 * - Apache ECharts 商业分析补全: ec_waterfall（瀑布增减图）/ ec_calendar_heat（年度日历热力图）/ ec_bullet（目标达成子弹图）
 */

const VIZ_3D_TYPES = new Set(["gl_bar3d", "gl_surface3d", "gl_scatter3d", "gl_globe"]);
const VIZ_PRO_TYPES = new Set(["viz_uplot_scope", "viz_mermaid", "viz_cyto_topo", "viz_gantt", "viz_timeline"]);
const VIZ_EC_EXTRA_TYPES = new Set([
  "ec_waterfall", "ec_calendar_heat", "ec_bullet", "xy_curve",
  "ec_histogram_pareto", "ec_stacked_bar", "ec_hbar", "ec_area_stack",
  "ec_nested_pie", "ec_radial_bar", "ec_dumbbell", "ec_mindmap", "ec_race_bar",
]);

export function isVizEngineWidget(type) {
  return VIZ_3D_TYPES.has(type) || VIZ_PRO_TYPES.has(type) || VIZ_EC_EXTRA_TYPES.has(type);
}

const _vendorScriptPromises = new Map();
const _vendorUrl = (file) => new URL(`../vendor/${file}`, import.meta.url).href;

function _loadVendorCss(href) {
  if (typeof document === "undefined") return;
  if (document.querySelector(`link[data-viz-css="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.vizCss = href;
  document.head.appendChild(link);
}

function _loadVendorScript(src) {
  if (typeof document === "undefined") return Promise.resolve();
  if (_vendorScriptPromises.has(src)) return _vendorScriptPromises.get(src);
  const p = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-viz-src="${src}"]`);
    if (existing && existing.dataset.loaded === "1") return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.dataset.vizSrc = src;
    s.onload = () => {
      s.dataset.loaded = "1";
      resolve();
    };
    s.onerror = () => reject(new Error(`离线引擎加载失败: ${src}`));
    document.head.appendChild(s);
  });
  _vendorScriptPromises.set(src, p);
  return p;
}

async function _ensureECharts() {
  if (typeof window !== "undefined" && window.echarts) return window.echarts;
  await _loadVendorScript(_vendorUrl("echarts.min.js"));
  return window.echarts;
}

async function _ensureEChartsGL() {
  const ec = await _ensureECharts();
  await _loadVendorScript(_vendorUrl("echarts-gl.min.js"));
  return ec;
}

function _esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function _isDarkTheme() {
  const th = document.documentElement?.getAttribute("data-theme") || "";
  return th.includes("dark") || th.includes("cyber") || th.includes("scifi") || th === "";
}

function _pickNumCols(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const keys = Object.keys(rows[0] || {});
  return keys.filter((k) => {
    if (/^id$|_id$/i.test(k)) return false;
    const sample = rows.slice(0, 8).map((r) => r?.[k]).filter((v) => v !== null && v !== undefined && v !== "");
    return sample.length > 0 && sample.every((v) => Number.isFinite(Number(v)));
  });
}

function _pickStrCols(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const numSet = new Set(_pickNumCols(rows));
  return Object.keys(rows[0] || {}).filter((k) => !numSet.has(k) && !/^id$/i.test(k));
}

function _buildOfflineGlobeTexture(dark) {
  const cv = document.createElement("canvas");
  cv.width = 1024;
  cv.height = 512;
  const ctx = cv.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  if (dark) {
    grad.addColorStop(0, "#041226");
    grad.addColorStop(0.5, "#071E3D");
    grad.addColorStop(1, "#041226");
  } else {
    grad.addColorStop(0, "#DBEAFE");
    grad.addColorStop(0.5, "#BFDBFE");
    grad.addColorStop(1, "#DBEAFE");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1024, 512);

  // 绘制科技感经纬网格与示意大陆轮廓块（100% 离线零外网图片）
  ctx.strokeStyle = dark ? "rgba(56,189,248,0.18)" : "rgba(37,99,235,0.22)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= 1024; x += 64) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 512); ctx.stroke();
  }
  for (let y = 0; y <= 512; y += 64) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1024, y); ctx.stroke();
  }
  ctx.fillStyle = dark ? "rgba(14,165,233,0.22)" : "rgba(37,99,235,0.18)";
  const landBlobs = [
    [160, 120, 140, 80], [230, 260, 95, 110], [490, 110, 110, 70],
    [520, 210, 105, 125], [640, 115, 210, 125], [770, 310, 110, 70],
  ];
  landBlobs.forEach(([x, y, w, h]) => {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0.15, 0, Math.PI * 2);
    ctx.fill();
  });
  return cv;
}

function _mountEChart(container, buildOptionFn, onClickCb, needsGL = false) {
  const host = document.createElement("div");
  host.style.cssText = "width:100%;height:100%;position:relative;";
  container.innerHTML = "";
  container.appendChild(host);
  let chart = null;
  let disposed = false;
  let ro = null;

  const loader = needsGL ? _ensureEChartsGL() : _ensureECharts();
  loader
    .then((ec) => {
      if (disposed || !host.isConnected || !ec) return;
      chart = ec.init(host, null, { renderer: "canvas" });
      const opt = buildOptionFn(ec);
      chart.setOption(opt, true);
      if (typeof onClickCb === "function") {
        chart.on("click", (params) => onClickCb(params));
      }
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(() => {
          if (!host.isConnected) { ro?.disconnect(); try { chart?.dispose(); } catch {} return; }
          try { chart?.resize(); } catch { /* ignore */ }
        });
        ro.observe(host);
      }
    })
    .catch((err) => {
      if (!disposed) {
        host.innerHTML = `<div class="viz-fallback">引擎初始化失败：${_esc(err?.message || "WebGL 不可用")}</div>`;
      }
    });

  container.__vizCleanup = () => {
    disposed = true;
    try { ro?.disconnect(); } catch { /* ignore */ }
    try { chart?.dispose(); } catch { /* ignore */ }
    chart = null;
  };
}

// ==================== 1. Apache ECharts-GL 3D 系列 (4) ====================

function _renderGlBar3D(container, widget, rows, palette, opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const strCols = _pickStrCols(rows);
  const numCols = _pickNumCols(rows);

  let xCats = [];
  let yCats = [];
  let points = [];
  if (rows.length && numCols.length) {
    const xFld = dc.xField || strCols[0] || Object.keys(rows[0])[0];
    const metrics = numCols.slice(0, 4);
    xCats = rows.slice(0, 12).map((r) => String(r?.[xFld] ?? ""));
    yCats = metrics;
    rows.slice(0, 12).forEach((r, xi) => {
      metrics.forEach((m, yi) => {
        points.push([xi, yi, Number(r?.[m] ?? 0) || 0]);
      });
    });
  } else {
    xCats = ["华东", "华南", "华北", "西南", "西北", "华中"];
    yCats = ["光伏", "风电", "储能", "负荷"];
    xCats.forEach((_, xi) => yCats.forEach((__, yi) => points.push([xi, yi, Math.round(30 + ((xi * 17 + yi * 29) % 70))])));
  }
  const maxZ = Math.max(1, ...points.map((p) => p[2]));

  _mountEChart(
    container,
    () => ({
      tooltip: { trigger: "item" },
      visualMap: {
        show: false,
        max: maxZ,
        inRange: { color: ["#0EA5E9", "#22D3EE", "#10B981", "#F59E0B", "#EF4444"] },
      },
      xAxis3D: { type: "category", data: xCats, axisLabel: { color: txtC, fontSize: 10 } },
      yAxis3D: { type: "category", data: yCats, axisLabel: { color: txtC, fontSize: 10 } },
      zAxis3D: { type: "value", axisLabel: { color: txtC, fontSize: 10 } },
      grid3D: {
        boxWidth: 130,
        boxDepth: 75,
        viewControl: { autoRotate: st.autoRotate !== false, autoRotateSpeed: 6, alpha: 24, beta: 35, distance: 210 },
        light: { main: { intensity: 1.25, shadow: true }, ambient: { intensity: 0.4 } },
      },
      series: [{ type: "bar3D", data: points, shading: "lambert", bevelSize: 0.25, emphasis: { label: { show: true, color: "#fff" } } }],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: xCats[p.value?.[0]] || "", series: yCats[p.value?.[1]] || "", val: p.value?.[2] }),
    true
  );
}

function _renderGlSurface3D(container, widget, rows, _palette, _opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const numCols = _pickNumCols(rows);
  const seedVals = rows.length && numCols.length ? rows.slice(0, 24).map((r) => Number(r?.[numCols[0]] || 0)) : [];
  const baseAmp = seedVals.length ? Math.max(1, Math.max(...seedVals.map(Math.abs))) : 100;

  _mountEChart(
    container,
    () => ({
      tooltip: {},
      visualMap: {
        show: false,
        dimension: 2,
        min: -baseAmp,
        max: baseAmp,
        inRange: { color: ["#1D4ED8", "#0EA5E9", "#10B981", "#F59E0B", "#EF4444"] },
      },
      xAxis3D: { type: "value", axisLabel: { color: txtC, fontSize: 10 } },
      yAxis3D: { type: "value", axisLabel: { color: txtC, fontSize: 10 } },
      zAxis3D: { type: "value", axisLabel: { color: txtC, fontSize: 10 } },
      grid3D: {
        viewControl: { autoRotate: true, autoRotateSpeed: 5, alpha: 28, beta: 40, distance: 200 },
        light: { main: { intensity: 1.2 }, ambient: { intensity: 0.45 } },
      },
      series: [
        {
          type: "surface",
          wireframe: { show: true, lineStyle: { color: "rgba(255,255,255,0.12)" } },
          equation: {
            x: { step: 0.25, min: -3, max: 3 },
            y: { step: 0.25, min: -3, max: 3 },
            z: (x, y) => Math.sin(x * x + y * y) * baseAmp * 0.65 + Math.cos(x - y) * baseAmp * 0.35,
          },
        },
      ],
    }),
    null,
    true
  );
}

function _renderGlScatter3D(container, widget, rows, _palette, opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const numCols = _pickNumCols(rows);
  const strCols = _pickStrCols(rows);
  let data = [];
  const xName = numCols[0] || "X";
  const yName = numCols[1] || "Y";
  const zName = numCols[2] || numCols[0] || "Z";
  if (rows.length && numCols.length >= 2) {
    data = rows.slice(0, 80).map((r, i) => ({
      name: String(r?.[strCols[0]] || `P${i + 1}`),
      value: [Number(r?.[xName] || i), Number(r?.[yName] || 0), Number(r?.[zName] || (i * 7) % 100)],
    }));
  } else {
    for (let i = 0; i < 36; i += 1) {
      data.push({ name: `节点 ${i + 1}`, value: [Math.round(10 + (i * 19) % 90), Math.round(15 + (i * 31) % 85), Math.round(20 + (i * 23) % 80)] });
    }
  }
  const maxZ = Math.max(1, ...data.map((d) => d.value[2]));

  _mountEChart(
    container,
    () => ({
      tooltip: { trigger: "item" },
      visualMap: { show: false, dimension: 2, max: maxZ, inRange: { color: ["#38BDF8", "#818CF8", "#EC4899", "#F59E0B"] } },
      xAxis3D: { name: xName, type: "value", axisLabel: { color: txtC, fontSize: 10 }, nameTextStyle: { color: txtC, fontSize: 10 } },
      yAxis3D: { name: yName, type: "value", axisLabel: { color: txtC, fontSize: 10 }, nameTextStyle: { color: txtC, fontSize: 10 } },
      zAxis3D: { name: zName, type: "value", axisLabel: { color: txtC, fontSize: 10 }, nameTextStyle: { color: txtC, fontSize: 10 } },
      grid3D: { viewControl: { autoRotate: true, autoRotateSpeed: 6, distance: 205 } },
      series: [{ type: "scatter3D", symbolSize: 10, data, itemStyle: { opacity: 0.88 } }],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name || "", val: p.value }),
    true
  );
}

function _renderGlGlobe(container, widget, _rows, _palette, _opts) {
  const dark = _isDarkTheme();
  const tex = _buildOfflineGlobeTexture(dark);
  const arcs = [
    [[116.4, 39.9], [121.5, 31.2]],
    [[121.5, 31.2], [114.1, 22.5]],
    [[116.4, 39.9], [104.1, 30.7]],
    [[114.1, 22.5], [103.8, 1.35]],
    [[121.5, 31.2], [139.7, 35.7]],
    [[116.4, 39.9], [8.7, 50.1]],
    [[104.1, 30.7], [87.6, 43.8]],
  ];
  const hubs = [
    { name: "北京枢纽", value: [116.4, 39.9, 95] },
    { name: "上海枢纽", value: [121.5, 31.2, 88] },
    { name: "深圳前海", value: [114.1, 22.5, 82] },
    { name: "成都西南", value: [104.1, 30.7, 74] },
    { name: "新疆新能源基地", value: [87.6, 43.8, 92] },
  ];

  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      globe: {
        baseTexture: tex,
        shading: "color",
        atmosphere: { show: true, color: "#38BDF8" },
        viewControl: { autoRotate: true, autoRotateSpeed: 6, targetCoord: [108, 32], distance: 165 },
      },
      series: [
        {
          type: "lines3D",
          coordinateSystem: "globe",
          effect: { show: true, trailWidth: 2.2, trailLength: 0.28, trailOpacity: 0.9, trailColor: "#38BDF8" },
          lineStyle: { width: 1.3, color: "#0EA5E9", opacity: 0.55 },
          data: arcs,
        },
        {
          type: "scatter3D",
          coordinateSystem: "globe",
          symbolSize: 8,
          itemStyle: { color: "#F59E0B", opacity: 0.95 },
          data: hubs,
        },
      ],
    }),
    null,
    true
  );
}

// ==================== 2. 专业开源引擎与工程排程系列 (5) ====================

function _renderUplotScope(container, widget, rows, _palette, _opts) {
  _loadVendorCss(_vendorUrl("uPlot.min.css"));
  const st = widget.style || {};
  const numCols = _pickNumCols(rows);
  const dark = _isDarkTheme();
  const colors = ["#38BDF8", "#F59E0B", "#10B981", "#A855F7"];

  const xs = [];
  const yCols = numCols.length ? numCols.slice(0, 3) : ["ch1_mw", "ch2_kv"];
  const ys = yCols.map(() => []);
  if (rows.length && numCols.length) {
    rows.slice(0, 2000).forEach((r, idx) => {
      xs.push(idx);
      yCols.forEach((c, ci) => ys[ci].push(Number(r?.[c] ?? 0)));
    });
  } else {
    for (let i = 0; i < 240; i += 1) {
      xs.push(i);
      ys[0].push(Number((120 + Math.sin(i / 12) * 35 + Math.cos(i / 5) * 8).toFixed(2)));
      ys[1].push(Number((85 + Math.cos(i / 15) * 22 + Math.sin(i / 4) * 5).toFixed(2)));
    }
  }

  container.innerHTML = `<div class="viz-uplot-shell"><div class="viz-toolbar"><span class="mono">uPlot 高频示波 · ${xs.length} 点 · 拖拽拉框缩放 / 双击复位</span></div><div class="viz-uplot-host"></div></div>`;
  const host = container.querySelector(".viz-uplot-host");
  let plot = null;
  let disposed = false;
  let ro = null;

  _loadVendorScript(_vendorUrl("uPlot.iife.min.js"))
    .then(() => {
      if (disposed || !host.isConnected || !window.uPlot) return;
      const rect = host.getBoundingClientRect();
      const w = Math.max(220, Math.floor(rect.width || 420));
      const h = Math.max(130, Math.floor((rect.height || 200) - 24));
      const optsU = {
        width: w,
        height: h,
        scales: { x: { time: false } },
        axes: [
          { stroke: dark ? "#94A3B8" : "#475569", grid: { stroke: dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)" } },
          { stroke: dark ? "#94A3B8" : "#475569", grid: { stroke: dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)" } },
        ],
        series: [
          { label: st.xLabel || "采样点" },
          ...yCols.map((c, idx) => ({ label: c, stroke: colors[idx % colors.length], width: 2 })),
        ],
      };
      plot = new window.uPlot(optsU, [xs, ...ys], host);
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(() => {
          if (!host.isConnected) { ro?.disconnect(); try { plot?.destroy(); } catch {} return; }
          const r2 = host.getBoundingClientRect();
          if (plot && r2.width > 80 && r2.height > 60) {
            plot.setSize({ width: Math.floor(r2.width), height: Math.floor(r2.height - 24) });
          }
        });
        ro.observe(host);
      }
    })
    .catch((err) => {
      if (!disposed) host.innerHTML = `<div class="viz-fallback">uPlot 加载失败：${_esc(err?.message)}</div>`;
    });

  container.__vizCleanup = () => {
    disposed = true;
    try { ro?.disconnect(); } catch { /* ignore */ }
    try { plot?.destroy(); } catch { /* ignore */ }
    plot = null;
  };
}

function _renderMermaidWidget(container, widget, rows, _palette, _opts) {
  const st = widget.style || {};
  const dark = _isDarkTheme();
  let code = String(st.mermaidCode || "").trim();
  if (!code) {
    if (rows.length >= 2) {
      const strCols = _pickStrCols(rows);
      const c0 = strCols[0] || Object.keys(rows[0])[0];
      const names = [...new Set(rows.slice(0, 6).map((r) => String(r?.[c0] || "").replace(/["\[\]()]/g, "")))].filter(Boolean);
      const links = names.slice(1).map((nm, i) => `  N0["${names[0]}"] --> N${i + 1}["${nm}"]`).join("\n");
      code = `flowchart LR\n${links || '  A["数据源"] --> B["指标计算"] --> C["大屏交付"]'}`;
    } else {
      code = `flowchart LR\n  A["多源数据接入"] --> B["语义模型/SQL"]\n  B --> C["报表/大屏/文档"]\n  C --> D["调度/MCP/导出"]`;
    }
  }
  container.innerHTML = `<div class="viz-mermaid-host"></div>`;
  const host = container.querySelector(".viz-mermaid-host");
  let disposed = false;

  _loadVendorScript(_vendorUrl("mermaid.min.js"))
    .then(async () => {
      if (disposed || !host.isConnected || !window.mermaid) return;
      window.mermaid.initialize({ startOnLoad: false, theme: dark ? "dark" : "default", securityLevel: "loose" });
      const uid = `mmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const { svg } = await window.mermaid.render(uid, code);
      if (!disposed && host.isConnected) host.innerHTML = svg;
    })
    .catch((err) => {
      if (!disposed) host.innerHTML = `<div class="viz-fallback">Mermaid 渲染失败：${_esc(err?.message)}</div>`;
    });

  container.__vizCleanup = () => { disposed = true; };
}

function _renderCytoTopo(container, widget, rows, _palette, opts) {
  const st = widget.style || {};
  const dark = _isDarkTheme();
  const strCols = _pickStrCols(rows);
  let elements = [];
  if (Array.isArray(st.nodes) && st.nodes.length) {
    elements = [
      ...st.nodes.map((n) => ({ data: { id: String(n.id), label: String(n.label || n.id), tone: n.tone || "ok" } })),
      ...(Array.isArray(st.edges) ? st.edges.map((e, i) => ({ data: { id: `e${i}`, source: String(e.source), target: String(e.target) } })) : []),
    ];
  } else if (rows.length) {
    const grpCol = strCols[1] || strCols[0] || Object.keys(rows[0])[0];
    const nameCol = strCols[0] || Object.keys(rows[0])[0];
    const seen = new Set(["hub_root"]);
    elements.push({ data: { id: "hub_root", label: widget.title || "主控中心", tone: "hub" } });
    rows.slice(0, 14).forEach((r, idx) => {
      const g = String(r?.[grpCol] || "默认区");
      const gid = `g_${g}`;
      if (!seen.has(gid)) {
        seen.add(gid);
        elements.push({ data: { id: gid, label: g, tone: "group" } });
        elements.push({ data: { id: `er_${gid}`, source: "hub_root", target: gid } });
      }
      const nid = `n_${idx}`;
      const nm = String(r?.[nameCol] || `节点${idx + 1}`);
      const isWarn = String(r?.status || "").includes("警") || String(r?.status || "").includes("故障");
      elements.push({ data: { id: nid, label: nm, tone: isWarn ? "warn" : "ok" } });
      elements.push({ data: { id: `en_${idx}`, source: gid, target: nid } });
    });
  } else {
    elements = [
      { data: { id: "n0", label: "220kV 主站", tone: "hub" } },
      { data: { id: "n1", label: "光伏电站A", tone: "ok" } },
      { data: { id: "n2", label: "储能阵列B", tone: "ok" } },
      { data: { id: "n3", label: "工业负荷C", tone: "warn" } },
      { data: { id: "e1", source: "n0", target: "n1" } },
      { data: { id: "e2", source: "n0", target: "n2" } },
      { data: { id: "e3", source: "n0", target: "n3" } },
    ];
  }

  let curLayout = st.layout || "breadthfirst";
  container.innerHTML = `
    <div class="viz-cyto-shell">
      <div class="viz-toolbar">
        <span>Cytoscape 交互拓扑</span>
        <span class="viz-tb-btns">
          <button type="button" class="btn btn-xs btn-ghost" data-cy-lay="breadthfirst">层次</button>
          <button type="button" class="btn btn-xs btn-ghost" data-cy-lay="concentric">同心圆</button>
          <button type="button" class="btn btn-xs btn-ghost" data-cy-lay="circle">环形</button>
          <button type="button" class="btn btn-xs btn-ghost" data-cy-lay="grid">网格</button>
        </span>
      </div>
      <div class="viz-cyto-host"></div>
    </div>
  `;
  const host = container.querySelector(".viz-cyto-host");
  let cy = null;
  let disposed = false;

  _loadVendorScript(_vendorUrl("cytoscape.min.js"))
    .then(() => {
      if (disposed || !host.isConnected || !window.cytoscape) return;
      cy = window.cytoscape({
        container: host,
        elements,
        style: [
          {
            selector: "node",
            style: {
              label: "data(label)",
              "font-size": 10,
              color: dark ? "#E2E8F0" : "#1E293B",
              "text-valign": "bottom",
              "text-margin-y": 4,
              "background-color": "#0EA5E9",
              width: 24,
              height: 24,
              "border-width": 2,
              "border-color": "#38BDF8",
            },
          },
          { selector: 'node[tone="hub"]', style: { "background-color": "#6366F1", width: 32, height: 32, "border-color": "#A5B4FC" } },
          { selector: 'node[tone="group"]', style: { "background-color": "#10B981", width: 26, height: 26, "border-color": "#6EE7B7" } },
          { selector: 'node[tone="warn"]', style: { "background-color": "#F59E0B", "border-color": "#FDE68A" } },
          { selector: "node:selected", style: { "border-width": 3, "border-color": "#F43F5E" } },
          { selector: "edge", style: { width: 1.6, "line-color": dark ? "rgba(56,189,248,0.45)" : "rgba(37,99,235,0.4)", "target-arrow-shape": "triangle", "target-arrow-color": "#38BDF8", "curve-style": "bezier" } },
        ],
        layout: { name: curLayout, padding: 14 },
      });
      cy.on("tap", "node", (ev) => {
        const d = ev.target.data();
        opts.onSignal?.(widget, "onNodeClick", { id: d.id, value: d.label, label: d.label });
      });
      container.querySelectorAll("[data-cy-lay]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          curLayout = btn.dataset.cyLay;
          cy?.layout({ name: curLayout, padding: 14, animate: true }).run();
        });
      });
    })
    .catch((err) => {
      if (!disposed) host.innerHTML = `<div class="viz-fallback">Cytoscape 加载失败：${_esc(err?.message)}</div>`;
    });

  container.__vizCleanup = () => {
    disposed = true;
    try { cy?.destroy(); } catch { /* ignore */ }
    cy = null;
  };
}

function _renderGanttWidget(container, widget, rows, _palette, opts) {
  const st = widget.style || {};
  let tasks = Array.isArray(st.tasks) && st.tasks.length ? st.tasks : [];
  if (!tasks.length && rows.length) {
    const strCols = _pickStrCols(rows);
    const numCols = _pickNumCols(rows);
    const nameF = strCols[0] || Object.keys(rows[0])[0];
    const ownerF = strCols[1] || "";
    const progF = numCols[0] || "";
    tasks = rows.slice(0, 8).map((r, i) => ({
      name: String(r?.[nameF] || `任务 ${i + 1}`),
      owner: ownerF ? String(r?.[ownerF] || "") : "",
      start: i * 10,
      duration: 24 + ((i * 11) % 30),
      progress: progF ? Math.max(10, Math.min(100, Math.round(Number(r?.[progF]) || 60))) : (40 + i * 8) % 100,
    }));
  }
  if (!tasks.length) {
    tasks = [
      { name: "需求调研与建模", owner: "产品组", start: 0, duration: 22, progress: 100 },
      { name: "数据中台对接", owner: "数据组", start: 16, duration: 30, progress: 85 },
      { name: "大屏与报表研发", owner: "前端组", start: 34, duration: 35, progress: 65 },
      { name: "联调验收上线", owner: "运维组", start: 64, duration: 24, progress: 30 },
    ];
  }
  const maxSpan = Math.max(100, ...tasks.map((t2) => Number(t2.start || 0) + Number(t2.duration || 20)));
  const colors = ["#0EA5E9", "#10B981", "#6366F1", "#F59E0B", "#EC4899"];
  container.innerHTML = `
    <div class="viz-gantt">
      <div class="viz-gantt-head"><span>任务 / 阶段</span><span>排程进度轴（红线：今日）</span></div>
      <div class="viz-gantt-body">
        <div class="viz-gantt-today" style="left:58%;"></div>
        ${tasks.map((tk, i) => {
          const left = ((Number(tk.start || 0) / maxSpan) * 100).toFixed(1);
          const width = Math.max(8, (Number(tk.duration || 20) / maxSpan) * 100).toFixed(1);
          const prog = Math.max(0, Math.min(100, Number(tk.progress ?? 50)));
          const c = colors[i % colors.length];
          return `
            <div class="viz-gantt-row" data-gt-idx="${i}">
              <div class="viz-gantt-lbl" title="${_esc(tk.name)}"><b>${_esc(tk.name)}</b>${tk.owner ? `<small>${_esc(tk.owner)}</small>` : ""}</div>
              <div class="viz-gantt-track">
                <div class="viz-gantt-bar" style="left:${left}%;width:${width}%;border-color:${c};">
                  <div class="viz-gantt-fill" style="width:${prog}%;background:${c};"></div>
                  <span class="viz-gantt-pct mono">${prog}%</span>
                </div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `;
  container.querySelectorAll("[data-gt-idx]").forEach((rowEl) => {
    rowEl.addEventListener("click", () => {
      const tk = tasks[Number(rowEl.dataset.gtIdx)];
      if (tk) opts.onSignal?.(widget, "onTaskClick", { value: tk.name, label: tk.name, progress: tk.progress });
    });
  });
  container.__vizCleanup = null;
}

function _renderTimelineWidget(container, widget, rows, _palette, opts) {
  const st = widget.style || {};
  let lanes = Array.isArray(st.lanes) && st.lanes.length ? st.lanes : [];
  if (!lanes.length && rows.length) {
    const strCols = _pickStrCols(rows);
    const laneF = strCols[1] || strCols[0] || Object.keys(rows[0])[0];
    const lblF = strCols[0] || Object.keys(rows[0])[0];
    const map = new Map();
    rows.slice(0, 18).forEach((r, i) => {
      const ln = String(r?.[laneF] || "轨道1");
      if (!map.has(ln)) map.set(ln, []);
      const isWarn = String(r?.status || "").includes("警");
      map.get(ln).push({ label: String(r?.[lblF] || `事件${i + 1}`), start: (i * 13) % 72, span: 18 + (i % 3) * 6, tone: isWarn ? "warn" : "ok" });
    });
    lanes = [...map.entries()].slice(0, 5).map(([lane, events]) => ({ lane, events }));
  }
  if (!lanes.length) {
    lanes = [
      { lane: "1号主变", events: [{ label: "正常带载", start: 4, span: 42, tone: "ok" }, { label: "负荷峰值预警", start: 52, span: 24, tone: "warn" }] },
      { lane: "储能阵列", events: [{ label: "谷电充电", start: 8, span: 30, tone: "info" }, { label: "峰电放电", start: 48, span: 38, tone: "ok" }] },
      { lane: "联络开关", events: [{ label: "计划巡检", start: 22, span: 20, tone: "info" }, { label: "保护动作告警", start: 68, span: 18, tone: "danger" }] },
    ];
  }
  let scale = 1;
  const draw = () => {
    container.innerHTML = `
      <div class="viz-timeline">
        <div class="viz-toolbar">
          <span>多轨事件时间轴</span>
          <span class="viz-tb-btns">
            <button type="button" class="btn btn-xs btn-ghost ${scale === 1 ? "btn-active" : ""}" data-tl-z="1">1×</button>
            <button type="button" class="btn btn-xs btn-ghost ${scale === 2 ? "btn-active" : ""}" data-tl-z="2">2×</button>
          </span>
        </div>
        <div class="viz-tl-scroll">
          <div class="viz-tl-canvas" style="width:${scale * 100}%;">
            ${lanes.map((ln, li) => `
              <div class="viz-tl-lane">
                <div class="viz-tl-name">${_esc(ln.lane)}</div>
                <div class="viz-tl-track">
                  ${(ln.events || []).map((ev, ei) => `<button type="button" class="viz-tl-pill is-${ev.tone || "ok"}" style="left:${ev.start}%;width:${ev.span}%;" data-tl-l="${li}" data-tl-e="${ei}" title="${_esc(ev.label)}">${_esc(ev.label)}</button>`).join("")}
                </div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>
    `;
    container.querySelectorAll("[data-tl-z]").forEach((b) => b.addEventListener("click", () => { scale = Number(b.dataset.tlZ) || 1; draw(); }));
    container.querySelectorAll("[data-tl-l]").forEach((b) => {
      b.addEventListener("click", () => {
        const ln = lanes[Number(b.dataset.tlL)];
        const ev = ln?.events?.[Number(b.dataset.tlE)];
        if (ev) opts.onSignal?.(widget, "onEventClick", { lane: ln.lane, value: ev.label, label: ev.label, tone: ev.tone });
      });
    });
  };
  draw();
  container.__vizCleanup = null;
}

// ==================== 3. Apache ECharts 商业分析补全系列 (3) ====================

function _renderEcWaterfall(container, widget, rows, _palette, opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const dc = widget.dataConfig || {};
  const strCols = _pickStrCols(rows);
  const numCols = _pickNumCols(rows);
  let cats = [];
  let deltas = [];
  if (rows.length && numCols.length) {
    const xf = dc.xField || strCols[0] || Object.keys(rows[0])[0];
    const yf = dc.yField || dc.valueField || numCols[0];
    cats = rows.slice(0, 8).map((r) => String(r?.[xf] || ""));
    deltas = rows.slice(0, 8).map((r) => Number(r?.[yf] || 0));
  } else {
    cats = ["总发电", "光伏增发", "线损扣除", "厂用电", "储能套利", "净上网"];
    deltas = [420, 110, -45, -35, 60, 0];
  }
  const base = [];
  const pos = [];
  const neg = [];
  let acc = 0;
  deltas.forEach((v, idx) => {
    if (idx === deltas.length - 1 && v === 0) {
      base.push(0);
      pos.push(Number(acc.toFixed(1)));
      neg.push("-");
    } else if (v >= 0) {
      base.push(Number(acc.toFixed(1)));
      pos.push(Number(v.toFixed(1)));
      neg.push("-");
      acc += v;
    } else {
      acc += v;
      base.push(Number(acc.toFixed(1)));
      pos.push("-");
      neg.push(Number(Math.abs(v).toFixed(1)));
    }
  });

  _mountEChart(
    container,
    () => ({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      grid: { left: 44, right: 16, top: 22, bottom: 28 },
      xAxis: { type: "category", data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      yAxis: { type: "value", axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)" } } },
      series: [
        { name: "辅助", type: "bar", stack: "wf", itemStyle: { color: "transparent" }, emphasis: { itemStyle: { color: "transparent" } }, data: base },
        { name: "正向/汇总", type: "bar", stack: "wf", itemStyle: { color: "#10B981", borderRadius: [3, 3, 0, 0] }, label: { show: true, position: "top", color: txtC, fontSize: 10 }, data: pos },
        { name: "扣减", type: "bar", stack: "wf", itemStyle: { color: "#EF4444", borderRadius: [3, 3, 0, 0] }, label: { show: true, position: "bottom", color: txtC, fontSize: 10 }, data: neg },
      ],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcCalendarHeat(container, widget, rows, _palette, _opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const numCols = _pickNumCols(rows);
  const byDay = new Map();
  let year = "2026";
  if (rows.length) {
    const df = Object.keys(rows[0]).find((k) => /date|day|time/i.test(k)) || "";
    const vf = numCols[0] || "";
    if (df) {
      rows.forEach((r) => {
        const d = String(r?.[df] || "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          year = d.slice(0, 4);
          byDay.set(d, (byDay.get(d) || 0) + (vf ? Number(r?.[vf] || 1) : 1));
        }
      });
    }
  }
  const data = [];
  if (byDay.size >= 5) {
    byDay.forEach((v, k) => data.push([k, Number(v.toFixed(1))]));
  } else {
    const start = new Date(`${year}-01-01`).getTime();
    for (let i = 0; i < 180; i += 1) {
      const ds = new Date(start + i * 86400000).toISOString().slice(0, 10);
      data.push([ds, Math.round(10 + ((i * 37) % 90))]);
    }
  }
  const maxV = Math.max(1, ...data.map((d) => d[1]));

  _mountEChart(
    container,
    () => ({
      tooltip: { position: "top" },
      visualMap: { min: 0, max: maxV, show: false, inRange: { color: dark ? ["#0F172A", "#0369A1", "#0EA5E9", "#38BDF8", "#F59E0B"] : ["#EFF6FF", "#93C5FD", "#3B82F6", "#1D4ED8", "#F59E0B"] } },
      calendar: {
        top: 28, left: 26, right: 12, bottom: 10, cellSize: ["auto", 13],
        range: [`${year}-01-01`, `${year}-06-30`],
        itemStyle: { borderWidth: 1.5, borderColor: dark ? "#0B1220" : "#FFFFFF" },
        yearLabel: { show: false },
        monthLabel: { color: txtC, fontSize: 10 },
        dayLabel: { color: txtC, fontSize: 9, nameMap: "cn" },
      },
      series: [{ type: "heatmap", coordinateSystem: "calendar", data }],
    }),
    null,
    false
  );
}

function _renderEcBullet(container, widget, rows, _palette, opts) {
  const dark = _isDarkTheme();
  const txtC = dark ? "#CBD5E1" : "#334155";
  const strCols = _pickStrCols(rows);
  const numCols = _pickNumCols(rows);
  let cats = [];
  let actuals = [];
  let targets = [];
  if (rows.length && numCols.length) {
    const xf = strCols[0] || Object.keys(rows[0])[0];
    cats = rows.slice(0, 5).map((r) => String(r?.[xf] || ""));
    actuals = rows.slice(0, 5).map((r) => Number(r?.[numCols[0]] || 0));
    targets = rows.slice(0, 5).map((r, i) => (numCols[1] ? Number(r?.[numCols[1]] || actuals[i] * 1.1) : Number((actuals[i] * 1.12).toFixed(1))));
  } else {
    cats = ["华东区", "华南区", "华北区", "西南区"];
    actuals = [88, 94, 72, 81];
    targets = [85, 90, 80, 85];
  }
  const maxVal = Math.max(100, ...actuals, ...targets) * 1.15;

  _mountEChart(
    container,
    () => ({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      grid: { left: 68, right: 20, top: 16, bottom: 24 },
      xAxis: { type: "value", max: Math.ceil(maxVal), axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: dark ? "rgba(148,163,184,0.1)" : "rgba(15,23,42,0.08)" } } },
      yAxis: { type: "category", data: cats, axisLabel: { color: txtC, fontSize: 11 } },
      series: [
        { name: "满额背景", type: "bar", barWidth: 18, barGap: "-100%", silent: true, itemStyle: { color: dark ? "rgba(148,163,184,0.16)" : "rgba(148,163,184,0.22)", borderRadius: 3 }, data: cats.map(() => Math.ceil(maxVal)) },
        { name: "实际达成", type: "bar", barWidth: 10, z: 3, itemStyle: { color: "#0EA5E9", borderRadius: 2 }, label: { show: true, position: "right", color: txtC, fontSize: 10 }, data: actuals },
        { name: "目标线", type: "scatter", symbol: "rect", symbolSize: [3, 20], z: 5, itemStyle: { color: "#F59E0B" }, data: targets },
      ],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

// ==================== v21.3 成对横表 XY 特性曲线（如柴油油耗 p1,o1..pN,oN + 纵表） ====================

const _XY_COUNT_COLS = ["point_count", "point_cnt", "pt_count", "points_count", "valid_points"];
const _XY_COMMON_PAIRS = [
  ["p", "o"], ["p", "f"], ["x", "y"], ["load", "fuel"], ["power", "oil"], ["power", "fuel"],
  ["flow", "head"], ["flow", "eff"], ["speed", "power"], ["v", "p"],
];

function _detectXyWidePairs(rows, st = {}) {
  const layout = String(st.xyLayout || "auto").toLowerCase();
  if (layout === "tall" || !rows.length || typeof rows[0] !== "object") return null;
  const keys = Object.keys(rows[0] || {});
  const byPref = new Map();
  keys.forEach((k) => {
    const m = /^([a-zA-Z_]+?)(\d+)$/.exec(k);
    if (!m) return;
    const pref = m[1];
    const num = Number(m[2]);
    if (!byPref.has(pref)) byPref.set(pref, new Map());
    byPref.get(pref).set(num, k);
  });

  const minPairs = layout === "wide_pairs" ? 2 : 3;
  const tryPair = (xp, yp) => {
    const xm = byPref.get(xp), ym = byPref.get(yp);
    if (!xm || !ym) return null;
    const nums = [...xm.keys()].filter((n) => ym.has(n)).sort((a, b) => a - b);
    if (nums.length < minPairs) return null;
    return { xPref: xp, yPref: yp, pairs: nums.map((n) => ({ num: n, xCol: xm.get(n), yCol: ym.get(n) })) };
  };

  let spec = null;
  const cfgX = String(st.xyXPrefix || "").trim();
  const cfgY = String(st.xyYPrefix || "").trim();
  if (cfgX && cfgY) spec = tryPair(cfgX, cfgY);
  if (!spec) {
    for (const [xp, yp] of _XY_COMMON_PAIRS) {
      spec = tryPair(xp, yp);
      if (spec) break;
    }
  }
  if (!spec) {
    // 自动兜底：找任意两组具有 >= minPairs 相同编号的前缀
    const cands = [...byPref.entries()].filter(([, mp]) => mp.size >= minPairs);
    if (cands.length >= 2) spec = tryPair(cands[0][0], cands[1][0]);
  }
  if (!spec) return null;

  const usedCols = new Set(spec.pairs.flatMap((p) => [p.xCol, p.yCol]));
  const dimCols = keys.filter((k) => !usedCols.has(k));
  let countField = String(st.xyCountField || "").trim();
  if (countField && !dimCols.includes(countField)) countField = "";
  if (!countField) countField = dimCols.find((c) => _XY_COUNT_COLS.includes(c.toLowerCase())) || "";

  const cfgLabels = (Array.isArray(st.xyLabelFields) ? st.xyLabelFields : String(st.xyLabelFields || "").split(/[,，\s]+/))
    .map((s) => String(s || "").trim())
    .filter((c) => dimCols.includes(c));
  const labelFields = cfgLabels.length
    ? cfgLabels
    : dimCols.filter((c) => c !== "id" && c !== countField).slice(0, 2);

  return { ...spec, dimCols, countField, labelFields };
}

function _renderXyCurve(container, widget, rows, palette, opts) {
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.14)" : "rgba(15,23,42,0.1)";
  const colors = ["#38BDF8", "#F59E0B", "#34D399", "#A855F7", "#F43F5E", "#60A5FA", "#FACC15", "#2DD4BF"];

  const wideSpec = _detectXyWidePairs(rows, st);
  const seriesData = [];

  if (wideSpec) {
    const defCnt = Number(st.xyDefaultCount);
    rows.slice(0, 24).forEach((row, idx) => {
      let limit = wideSpec.pairs.length;
      if (wideSpec.countField && row[wideSpec.countField] !== null && row[wideSpec.countField] !== undefined && String(row[wideSpec.countField]).trim() !== "") {
        const cn = Number(row[wideSpec.countField]);
        if (Number.isInteger(cn) && cn > 0) limit = Math.min(cn, wideSpec.pairs.length);
        else if (Number.isInteger(defCnt) && defCnt > 0) limit = Math.min(defCnt, wideSpec.pairs.length);
      } else if (Number.isInteger(defCnt) && defCnt > 0) {
        limit = Math.min(defCnt, wideSpec.pairs.length);
      }
      const pts = [];
      for (let i = 0; i < limit; i++) {
        const { xCol, yCol } = wideSpec.pairs[i];
        const rx = row[xCol], ry = row[yCol];
        if (rx === null || rx === undefined || rx === "" || ry === null || ry === undefined || ry === "") continue;
        const xv = Number(rx), yv = Number(ry);
        if (Number.isFinite(xv) && Number.isFinite(yv)) pts.push([xv, yv]);
      }
      pts.sort((a, b) => a[0] - b[0]);
      const name = wideSpec.labelFields.map((lf) => String(row[lf] ?? "").trim()).filter(Boolean).join(" · ") || `曲线 ${idx + 1}`;
      seriesData.push({ name, pts, color: colors[idx % colors.length] });
    });
  } else {
    // 常规纵表 XY（可按分组列拆多线）
    const keys = rows.length ? Object.keys(rows[0]) : [];
    const xf = dc.xField || keys[0] || "x";
    const yf = dc.yField || keys[1] || "y";
    const gf = dc.groupField || "";
    const buckets = new Map();
    rows.forEach((r) => {
      const xv = Number(r[xf]), yv = Number(r[yf]);
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) return;
      const g = gf ? String(r[gf] ?? "默认") : (widget.title || "特性曲线");
      if (!buckets.has(g)) buckets.set(g, []);
      buckets.get(g).push([xv, yv]);
    });
    let idx = 0;
    buckets.forEach((pts, name) => {
      pts.sort((a, b) => a[0] - b[0]);
      seriesData.push({ name, pts, color: colors[idx++ % colors.length] });
    });
  }

  const xName = st.xyXTitle || (wideSpec && wideSpec.xPref === "p" ? "功率 (kW)" : "X");
  const yName = st.xyYTitle || (wideSpec && wideSpec.yPref === "o" ? "油耗 (L/h)" : "Y");
  const smooth = st.smooth !== false;

  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        axisPointer: { type: "cross" },
        formatter: (p) => {
          const [xv, yv] = Array.isArray(p.value) ? p.value : [0, 0];
          const ratio = xv > 0 ? `<div style="color:#94A3B8;font-size:11px;">比值 Y/X: <b>${(yv / xv).toFixed(4)}</b></div>` : "";
          return `<div style="font-weight:600;margin-bottom:2px;">${_esc(p.seriesName)}</div>
            <div>${_esc(xName)}: <b class="mono">${xv}</b></div>
            <div>${_esc(yName)}: <b class="mono">${yv}</b></div>${ratio}`;
        },
      },
      legend: { top: 4, textStyle: { color: txtC, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
      grid: { left: 54, right: 24, top: 34, bottom: 38 },
      dataZoom: [{ type: "inside", xAxisIndex: 0 }],
      xAxis: {
        type: "value",
        name: xName,
        nameLocation: "middle",
        nameGap: 22,
        nameTextStyle: { color: txtC, fontSize: 11 },
        axisLabel: { color: txtC, fontSize: 10 },
        splitLine: { lineStyle: { color: gridC } },
      },
      yAxis: {
        type: "value",
        name: yName,
        nameTextStyle: { color: txtC, fontSize: 11 },
        axisLabel: { color: txtC, fontSize: 10 },
        splitLine: { lineStyle: { color: gridC } },
      },
      series: seriesData.map((s) => ({
        name: s.name,
        type: "line",
        smooth,
        showSymbol: true,
        symbolSize: 6,
        lineStyle: { width: 2.2, color: s.color },
        itemStyle: { color: s.color },
        data: s.pts,
      })),
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.seriesName, x: p.value?.[0], y: p.value?.[1] }),
    false
  );
}

// ==================== v21.3 Excel / WPS 9 款补缺高颜值三端共享图表 ====================

const _OFFICE_PALETTE = ["#38BDF8", "#F59E0B", "#10B981", "#A855F7", "#F43F5E", "#6366F1", "#14B8A6", "#FACC15"];

function _pickDimAndNums(rows, dc = {}) {
  const keys = rows.length ? Object.keys(rows[0] || {}) : [];
  const skip = new Set(["id", "created_at", "updated_at"]);
  const numCols = keys.filter((k) => !skip.has(k) && rows.some((r) => r[k] !== null && r[k] !== "" && Number.isFinite(Number(r[k]))));
  const dimCols = keys.filter((k) => !numCols.includes(k) && !skip.has(k));
  const dim = (dc.xField && keys.includes(dc.xField)) ? dc.xField : (dimCols[0] || keys[0] || "name");
  const y1 = (dc.yField && keys.includes(dc.yField)) ? dc.yField : (numCols[0] || "");
  return { dim, dimCols, numCols, y1 };
}

function _renderEcHistogramPareto(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const dc = widget.dataConfig || {};
  const { dim, y1 } = _pickDimAndNums(rows, dc);
  let pairs = [];
  if (rows.length && y1) {
    const agg = new Map();
    rows.forEach((r) => {
      const k = String(r[dim] ?? "项").slice(0, 12);
      agg.set(k, (agg.get(k) || 0) + (Number(r[y1]) || 0));
    });
    pairs = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  } else {
    pairs = [["华东", 420], ["华南", 310], ["华北", 240], ["西南", 150], ["华中", 95], ["西北", 55]];
  }
  const total = Math.max(1e-6, pairs.reduce((s, [, v]) => s + Math.max(0, v), 0));
  let acc = 0;
  const cats = pairs.map(([k]) => k);
  const vals = pairs.map(([, v]) => Number(v.toFixed(2)));
  const cumPct = pairs.map(([, v]) => {
    acc += Math.max(0, v);
    return Number(((acc / total) * 100).toFixed(1));
  });
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" },
      legend: { top: 2, textStyle: { color: txtC, fontSize: 11 } },
      grid: { left: 48, right: 46, top: 32, bottom: 26 },
      xAxis: { type: "category", data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      yAxis: [
        { type: "value", axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: gridC } } },
        { type: "value", min: 0, max: 100, axisLabel: { color: txtC, fontSize: 10, formatter: "{value}%" }, splitLine: { show: false } },
      ],
      series: [
        { name: y1 || "频次/数值", type: "bar", barMaxWidth: 28, itemStyle: { color: "#0EA5E9", borderRadius: [3, 3, 0, 0] }, data: vals },
        {
          name: "累计占比",
          type: "line",
          yAxisIndex: 1,
          smooth: true,
          symbolSize: 6,
          lineStyle: { color: "#F59E0B", width: 2.2 },
          itemStyle: { color: "#F59E0B" },
          markLine: { silent: true, symbol: "none", lineStyle: { color: "#EF4444", type: "dashed" }, data: [{ yAxis: 80, name: "80%线" }] },
          data: cumPct,
        },
      ],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcStackedBar(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  const { dim, numCols } = _pickDimAndNums(rows, dc);
  const cats = rows.length ? rows.slice(0, 12).map((r) => String(r[dim] ?? "")) : ["Q1", "Q2", "Q3", "Q4"];
  const cols = numCols.length >= 2 ? numCols.slice(0, 4) : (numCols.length === 1 ? [numCols[0]] : ["系列A", "系列B", "系列C"]);
  const rawSeries = rows.length && numCols.length
    ? cols.map((c) => ({ name: c, data: rows.slice(0, 12).map((r) => Math.max(0, Number(r[c]) || 0)) }))
    : [
      { name: "光伏", data: [120, 165, 210, 145] },
      { name: "风电", data: [95, 110, 88, 130] },
      { name: "储能", data: [45, 52, 68, 74] },
    ];
  const isPct = Boolean(st.stackPct);
  const series = rawSeries.map((s, idx) => ({
    name: s.name,
    type: "bar",
    stack: "total",
    barMaxWidth: 30,
    itemStyle: { color: _OFFICE_PALETTE[idx % _OFFICE_PALETTE.length] },
    data: s.data.map((v, i) => {
      if (!isPct) return Number(v.toFixed(2));
      const sum = Math.max(1e-6, rawSeries.reduce((a, b) => a + b.data[i], 0));
      return Number(((v / sum) * 100).toFixed(1));
    }),
  }));
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      legend: { top: 2, textStyle: { color: txtC, fontSize: 11 } },
      grid: { left: 48, right: 16, top: 32, bottom: 26 },
      xAxis: { type: "category", data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      yAxis: { type: "value", max: isPct ? 100 : null, axisLabel: { color: txtC, fontSize: 10, formatter: isPct ? "{value}%" : "{value}" }, splitLine: { lineStyle: { color: gridC } } },
      series,
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcHbar(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const dc = widget.dataConfig || {};
  const { dim, numCols } = _pickDimAndNums(rows, dc);
  const slice = rows.slice(0, 10);
  const cats = slice.length ? slice.map((r) => String(r[dim] ?? "")) : ["华东", "华南", "华北", "西南", "西北"];
  const isDual = numCols.length >= 2;
  const series = isDual
    ? [
      {
        name: numCols[0],
        type: "bar",
        stack: "cmp",
        barMaxWidth: 16,
        itemStyle: { color: "#38BDF8", borderRadius: [0, 3, 3, 0] },
        data: slice.map((r) => Number((Number(r[numCols[0]]) || 0).toFixed(2))),
      },
      {
        name: numCols[1],
        type: "bar",
        stack: "cmp",
        barMaxWidth: 16,
        itemStyle: { color: "#F59E0B", borderRadius: [3, 0, 0, 3] },
        data: slice.map((r) => -Math.abs(Number((Number(r[numCols[1]]) || 0).toFixed(2)))),
      },
    ]
    : [
      {
        name: numCols[0] || "数值",
        type: "bar",
        barMaxWidth: 18,
        itemStyle: { color: "#14B8A6", borderRadius: [0, 4, 4, 0] },
        label: { show: true, position: "right", color: txtC, fontSize: 10 },
        data: slice.length ? slice.map((r) => Number(r[numCols[0]]) || 0) : [420, 360, 290, 210, 155],
      },
    ];
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      legend: { top: 2, textStyle: { color: txtC, fontSize: 11 } },
      grid: { left: 68, right: 26, top: 30, bottom: 22 },
      xAxis: { type: "value", axisLabel: { color: txtC, fontSize: 10, formatter: (v) => Math.abs(v) }, splitLine: { lineStyle: { color: gridC } } },
      yAxis: { type: "category", inverse: true, data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      series,
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: Math.abs(Number(p.value) || 0) }),
    false
  );
}

function _renderEcAreaStack(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const dc = widget.dataConfig || {};
  const { dim, numCols } = _pickDimAndNums(rows, dc);
  const slice = rows.slice(0, 16);
  const cats = slice.length ? slice.map((r) => String(r[dim] ?? "")) : ["1月", "2月", "3月", "4月", "5月", "6月"];
  const cols = numCols.length ? numCols.slice(0, 4) : [];
  const series = cols.length
    ? cols.map((c, idx) => ({
      name: c,
      type: "line",
      stack: "area",
      smooth: true,
      showSymbol: false,
      lineStyle: { width: 1.6, color: _OFFICE_PALETTE[idx % _OFFICE_PALETTE.length] },
      areaStyle: { opacity: 0.35, color: _OFFICE_PALETTE[idx % _OFFICE_PALETTE.length] },
      data: slice.map((r) => Number(r[c]) || 0),
    }))
    : [
      { name: "线上", type: "line", stack: "area", smooth: true, areaStyle: { opacity: 0.35 }, data: [120, 150, 180, 210, 240, 290] },
      { name: "渠道", type: "line", stack: "area", smooth: true, areaStyle: { opacity: 0.35 }, data: [80, 95, 110, 130, 125, 160] },
    ];
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" },
      legend: { top: 2, textStyle: { color: txtC, fontSize: 11 } },
      grid: { left: 48, right: 16, top: 30, bottom: 24 },
      xAxis: { type: "category", boundaryGap: false, data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      yAxis: { type: "value", axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: gridC } } },
      series,
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcNestedPie(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const dc = widget.dataConfig || {};
  const { dim, dimCols, y1 } = _pickDimAndNums(rows, dc);
  const subDim = dimCols.find((c) => c !== dim) || dim;
  let innerData = [];
  let outerData = [];
  if (rows.length && y1) {
    const g1 = new Map();
    const g2 = new Map();
    rows.forEach((r) => {
      const k1 = String(r[dim] ?? "大类");
      const k2 = String(r[subDim] ?? k1);
      const v = Math.max(0, Number(r[y1]) || 0);
      g1.set(k1, (g1.get(k1) || 0) + v);
      g2.set(k2, (g2.get(k2) || 0) + v);
    });
    innerData = [...g1.entries()].slice(0, 6).map(([name, value]) => ({ name, value: Number(value.toFixed(2)) }));
    outerData = [...g2.entries()].slice(0, 10).map(([name, value]) => ({ name, value: Number(value.toFixed(2)) }));
  } else {
    innerData = [{ name: "华东", value: 420 }, { name: "华南", value: 310 }, { name: "华北", value: 220 }];
    outerData = [{ name: "上海", value: 240 }, { name: "杭州", value: 180 }, { name: "深圳", value: 190 }, { name: "广州", value: 120 }, { name: "北京", value: 220 }];
  }
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      color: _OFFICE_PALETTE,
      tooltip: { trigger: "item", formatter: "{a}<br/>{b}: {c} ({d}%)" },
      series: [
        { name: "大类汇总", type: "pie", radius: [0, "42%"], label: { position: "inner", fontSize: 10, color: "#fff" }, data: innerData },
        { name: "细分明细", type: "pie", radius: ["54%", "76%"], label: { color: txtC, fontSize: 10 }, data: outerData },
      ],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcRadialBar(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const dc = widget.dataConfig || {};
  const { dim, y1 } = _pickDimAndNums(rows, dc);
  const slice = rows.slice(0, 6);
  const cats = slice.length ? slice.map((r) => String(r[dim] ?? "")) : ["华东", "华南", "华北", "西南", "西北"];
  const vals = slice.length && y1 ? slice.map((r) => Math.max(0, Number(r[y1]) || 0)) : [92, 85, 76, 68, 54];
  const maxV = Math.max(100, ...vals) * 1.15;
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "item" },
      polar: { radius: ["18%", "84%"] },
      angleAxis: { max: Math.ceil(maxV), startAngle: 90, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: false } },
      radiusAxis: { type: "category", data: cats, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: txtC, fontSize: 10 } },
      series: [{
        type: "bar",
        coordinateSystem: "polar",
        roundCap: true,
        barWidth: 10,
        showBackground: true,
        backgroundStyle: { color: dark ? "rgba(148,163,184,0.14)" : "rgba(15,23,42,0.08)" },
        data: vals.map((v, i) => ({ value: Number(v.toFixed(2)), itemStyle: { color: _OFFICE_PALETTE[i % _OFFICE_PALETTE.length] } })),
      }],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcDumbbell(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const dc = widget.dataConfig || {};
  const { dim, numCols } = _pickDimAndNums(rows, dc);
  const slice = rows.slice(0, 8);
  const cats = slice.length ? slice.map((r) => String(r[dim] ?? "")) : ["华东", "华南", "华北", "西南", "西北"];
  const f1 = numCols[0], f2 = numCols[1];
  const v1 = slice.length && f1 ? slice.map((r) => Number(r[f1]) || 0) : [180, 145, 160, 120, 95];
  const v2 = slice.length && f2 ? slice.map((r) => Number(r[f2]) || 0) : v1.map((x, i) => Number((x * (i % 2 === 0 ? 1.18 : 0.86)).toFixed(2)));
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "axis" },
      legend: { top: 2, textStyle: { color: txtC, fontSize: 11 } },
      grid: { left: 66, right: 24, top: 30, bottom: 22 },
      xAxis: { type: "value", axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: gridC } } },
      yAxis: { type: "category", data: cats, axisLabel: { color: txtC, fontSize: 10 } },
      series: [
        {
          type: "custom",
          silent: true,
          renderItem: (_params, api) => {
            const y = api.coord([0, api.value(0)])[1];
            const x1 = api.coord([api.value(1), 0])[0];
            const x2 = api.coord([api.value(2), 0])[0];
            return {
              type: "line",
              shape: { x1, y1: y, x2, y2: y },
              style: { stroke: api.value(2) >= api.value(1) ? "#10B981" : "#EF4444", lineWidth: 2.6 },
            };
          },
          data: cats.map((_, i) => [i, v1[i], v2[i]]),
        },
        { name: f1 || "基准值", type: "scatter", symbolSize: 9, itemStyle: { color: "#94A3B8" }, data: v1 },
        { name: f2 || "实际值", type: "scatter", symbolSize: 10, itemStyle: { color: "#38BDF8" }, data: v2 },
      ],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
}

function _renderEcMindmap(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#E2E8F0" : "#1E293B";
  const st = widget.style || {};
  const dc = widget.dataConfig || {};
  let root = st.treeData || null;
  if (!root) {
    const { dim, dimCols, y1 } = _pickDimAndNums(rows, dc);
    const sub = dimCols.find((c) => c !== dim);
    if (rows.length && dim) {
      const map = new Map();
      rows.slice(0, 30).forEach((r) => {
        const g = String(r[dim] ?? "分组");
        if (!map.has(g)) map.set(g, []);
        const leafName = sub ? String(r[sub] ?? "") : (y1 ? `${r[y1]}` : "节点");
        map.get(g).push({ name: leafName.slice(0, 14) });
      });
      root = {
        name: widget.title || "主题总览",
        children: [...map.entries()].slice(0, 6).map(([k, ch]) => ({ name: k, children: ch.slice(0, 4) })),
      };
    } else {
      root = {
        name: "Report 平台",
        children: [
          { name: "数据中心", children: [{ name: "SQLite / PG" }, { name: "时序 TSDB" }] },
          { name: "三端设计器", children: [{ name: "大屏设计器" }, { name: "表单 / 文档" }] },
          { name: "导出与 AI", children: [{ name: "DOCX / PDF" }, { name: "MCP Server" }] },
        ],
      };
    }
  }
  _mountEChart(
    container,
    () => ({
      backgroundColor: "transparent",
      tooltip: { trigger: "item", triggerOn: "mousemove" },
      series: [{
        type: "tree",
        data: [root],
        layout: st.mindmapLayout || "orthogonal",
        orient: st.mindmapOrient || "LR",
        top: "6%", left: "14%", bottom: "6%", right: "20%",
        symbolSize: 8,
        initialTreeDepth: 2,
        expandAndCollapse: true,
        lineStyle: { color: dark ? "#475569" : "#94A3B8", width: 1.5, curveness: 0.45 },
        itemStyle: { color: "#38BDF8", borderColor: "#0EA5E9" },
        label: { position: "left", verticalAlign: "middle", align: "right", fontSize: 11, color: txtC },
        leaves: { label: { position: "right", verticalAlign: "middle", align: "left", color: txtC } },
      }],
    }),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name }),
    false
  );
}

function _renderEcRaceBar(container, widget, rows, palette, opts) {
  const dark = palette?.dark !== false;
  const txtC = dark ? "#CBD5E1" : "#334155";
  const gridC = dark ? "rgba(148,163,184,0.12)" : "rgba(15,23,42,0.08)";
  const dc = widget.dataConfig || {};
  const { dim, dimCols, y1 } = _pickDimAndNums(rows, dc);
  const frameCol = dimCols.find((c) => /month|date|time|year|period/i.test(c)) || dimCols[1] || "";

  let frames = [];
  if (rows.length && y1 && frameCol && frameCol !== dim) {
    const byF = new Map();
    rows.forEach((r) => {
      const f = String(r[frameCol] ?? "T1");
      const k = String(r[dim] ?? "项");
      if (!byF.has(f)) byF.set(f, new Map());
      byF.get(f).set(k, (byF.get(f).get(k) || 0) + (Number(r[y1]) || 0));
    });
    frames = [...byF.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 12).map(([label, mp]) => ({
      label,
      entries: [...mp.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    }));
  }
  if (frames.length < 2) {
    const baseCats = ["华东", "华南", "华北", "西南", "华中", "西北"];
    frames = ["2026-01", "2026-03", "2026-06", "2026-09", "2026-12"].map((m, fi) => ({
      label: m,
      entries: baseCats.map((c, ci) => [c, Math.round(120 + fi * 42 + ((ci * 37 + fi * 29) % 95))]).sort((a, b) => b[1] - a[1]),
    }));
  }

  container.innerHTML = `<div style="display:flex;flex-direction:column;width:100%;height:100%;">
    <div style="display:flex;align-items:center;gap:6px;padding:2px 6px;font-size:11px;color:${txtC};">
      <button type="button" class="btn btn-xs" data-race-toggle style="padding:1px 6px;">⏸ 暂停</button>
      <span class="mono" data-race-lbl style="font-weight:700;color:#38BDF8;">${_esc(frames[0].label)}</span>
    </div>
    <div class="viz-race-canvas" style="flex:1;min-height:0;"></div>
  </div>`;
  const host = container.querySelector(".viz-race-canvas");
  const lblEl = container.querySelector("[data-race-lbl]");
  const btnEl = container.querySelector("[data-race-toggle]");
  let curIdx = 0;
  let playing = true;
  let ecInst = null;
  let timerId = null;

  const buildOpt = (fr) => ({
    backgroundColor: "transparent",
    grid: { left: 60, right: 34, top: 8, bottom: 20 },
    xAxis: { max: "dataMax", axisLabel: { color: txtC, fontSize: 10 }, splitLine: { lineStyle: { color: gridC } } },
    yAxis: { type: "category", inverse: true, data: fr.entries.map(([k]) => k), axisLabel: { color: txtC, fontSize: 10 }, animationDuration: 300, animationDurationUpdate: 300 },
    series: [{
      realtimeSort: true,
      type: "bar",
      barMaxWidth: 18,
      label: { show: true, position: "right", color: txtC, fontSize: 10, valueAnimation: true },
      data: fr.entries.map(([k, v], i) => ({ value: Number(v.toFixed(1)), itemStyle: { color: _OFFICE_PALETTE[i % _OFFICE_PALETTE.length], borderRadius: [0, 4, 4, 0] } })),
    }],
    animationDuration: 400,
    animationDurationUpdate: 900,
    animationEasing: "linear",
    animationEasingUpdate: "linear",
  });

  _mountEChart(
    host,
    () => buildOpt(frames[0]),
    (p) => opts.onSignal?.(widget, "onSeriesClick", { value: p.name, val: p.value }),
    false
  );
  // 延迟获取挂载后的实例并启动轮播
  const startTimer = () => {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      if (!host.isConnected) {
        clearInterval(timerId);
        timerId = null;
        return;
      }
      if (!playing) return;
      if (!ecInst && typeof window !== "undefined" && window.echarts) {
        ecInst = window.echarts.getInstanceByDom(host);
      }
      if (!ecInst || ecInst.isDisposed?.()) return;
      curIdx = (curIdx + 1) % frames.length;
      const fr = frames[curIdx];
      if (lblEl) lblEl.textContent = fr.label;
      ecInst.setOption(buildOpt(fr));
    }, 1200);
  };
  startTimer();
  btnEl?.addEventListener("click", (e) => {
    e.stopPropagation();
    playing = !playing;
    btnEl.textContent = playing ? "⏸ 暂停" : "▶ 播放";
  });
  const origClean = host.__vizCleanup;
  container.__vizCleanup = () => {
    if (timerId) { clearInterval(timerId); timerId = null; }
    if (typeof origClean === "function") origClean();
  };
}

// ==================== 统一派发入口 ====================

export function renderVizEngineWidget(container, widget, rows, palette, opts = {}) {
  if (typeof container?.__vizCleanup === "function") {
    try { container.__vizCleanup(); } catch { /* ignore */ }
    container.__vizCleanup = null;
  }
  const safeRows = Array.isArray(rows) ? rows : [];
  switch (widget.type) {
    case "gl_bar3d": return _renderGlBar3D(container, widget, safeRows, palette, opts);
    case "gl_surface3d": return _renderGlSurface3D(container, widget, safeRows, palette, opts);
    case "gl_scatter3d": return _renderGlScatter3D(container, widget, safeRows, palette, opts);
    case "gl_globe": return _renderGlGlobe(container, widget, safeRows, palette, opts);
    case "viz_uplot_scope": return _renderUplotScope(container, widget, safeRows, palette, opts);
    case "viz_mermaid": return _renderMermaidWidget(container, widget, safeRows, palette, opts);
    case "viz_cyto_topo": return _renderCytoTopo(container, widget, safeRows, palette, opts);
    case "viz_gantt": return _renderGanttWidget(container, widget, safeRows, palette, opts);
    case "viz_timeline": return _renderTimelineWidget(container, widget, safeRows, palette, opts);
    case "ec_waterfall": return _renderEcWaterfall(container, widget, safeRows, palette, opts);
    case "ec_calendar_heat": return _renderEcCalendarHeat(container, widget, safeRows, palette, opts);
    case "ec_bullet": return _renderEcBullet(container, widget, safeRows, palette, opts);
    case "xy_curve": return _renderXyCurve(container, widget, safeRows, palette, opts);
    case "ec_histogram_pareto": return _renderEcHistogramPareto(container, widget, safeRows, palette, opts);
    case "ec_stacked_bar": return _renderEcStackedBar(container, widget, safeRows, palette, opts);
    case "ec_hbar": return _renderEcHbar(container, widget, safeRows, palette, opts);
    case "ec_area_stack": return _renderEcAreaStack(container, widget, safeRows, palette, opts);
    case "ec_nested_pie": return _renderEcNestedPie(container, widget, safeRows, palette, opts);
    case "ec_radial_bar": return _renderEcRadialBar(container, widget, safeRows, palette, opts);
    case "ec_dumbbell": return _renderEcDumbbell(container, widget, safeRows, palette, opts);
    case "ec_mindmap": return _renderEcMindmap(container, widget, safeRows, palette, opts);
    case "ec_race_bar": return _renderEcRaceBar(container, widget, safeRows, palette, opts);
    default:
      container.innerHTML = `<div class="viz-fallback">未知可视化组件: ${_esc(widget.type)}</div>`;
  }
}
