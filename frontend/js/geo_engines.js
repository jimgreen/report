/**
 * v19.0 统一空间地理 2D/3D 可视化引擎：
 * - 底图内核：OpenStreetMap (OSM) + Protomaps（在线/离线 .pmtiles）+ MapLibre GL JS + 离线矢量轮廓零网兜底
 * - 渲染双引擎：
 *   1) Deck.gl（8 种 2D/3D 组件）：geo_point_2d / geo_column_3d / geo_hex_3d / geo_heatmap / geo_arc_3d / geo_path_line / geo_polygon_3d / geo_grid_3d
 *   2) AntV L7（6 种 2D/3D 组件）：l7_point_bubble / l7_point_3d / l7_heatmap_3d / l7_line_arc / l7_line_path / l7_polygon_3d
 * - 特性：按需并发安全懒加载本地 vendor 离线包、WebGL 资源严格回收防上下文泄漏、无 WebGL 自动 Canvas 降级渲染
 */

const DECK_GEO_TYPES = new Set([
  "geo_point_2d",
  "geo_column_3d",
  "geo_hex_3d",
  "geo_heatmap",
  "geo_arc_3d",
  "geo_path_line",
  "geo_polygon_3d",
  "geo_grid_3d",
]);

const L7_GEO_TYPES = new Set([
  "l7_point_bubble",
  "l7_point_3d",
  "l7_heatmap_3d",
  "l7_line_arc",
  "l7_line_path",
  "l7_polygon_3d",
]);

export function isGeoEngineWidget(type) {
  return DECK_GEO_TYPES.has(type) || L7_GEO_TYPES.has(type);
}

export function isL7GeoWidget(type) {
  return L7_GEO_TYPES.has(type);
}

export function getGeoGeomKind(type) {
  if (["geo_arc_3d", "l7_line_arc"].includes(type)) return "arc";
  if (["geo_path_line", "l7_line_path"].includes(type)) return "line";
  if (["geo_polygon_3d", "l7_polygon_3d"].includes(type)) return "polygon";
  return "point";
}

// ======================== 按需并发安全懒加载本地离线引擎 ========================

const _scriptCache = new Map();
let _pmtilesRegistered = false;
let _baseGeoCache = null;
let _baseGeoPromise = null;
const _ofmStyleCache = new Map();

/** 按需加载开源免费免 API Key 的 OpenFreeMap OSM 矢量样式（断网或超时自动返回 null 以便无缝回退离线矢量底图） */
async function _loadOpenFreeMapStyle(variant) {
  if (_ofmStyleCache.has(variant)) {
    const cached = _ofmStyleCache.get(variant);
    return cached ? JSON.parse(JSON.stringify(cached)) : null;
  }
  const url = `https://tiles.openfreemap.org/styles/${variant}`;
  try {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (timer) clearTimeout(timer);
    if (res.ok) {
      const json = await res.json();
      if (json && json.version === 8 && Array.isArray(json.layers)) {
        _ofmStyleCache.set(variant, json);
        return JSON.parse(JSON.stringify(json));
      }
    }
  } catch {
    /* 离线或网络受限时静默回退内置离线矢量底图 */
  }
  _ofmStyleCache.set(variant, null);
  return null;
}

function _ensureCss(href) {
  if (typeof document === "undefined") return;
  if (document.querySelector(`link[data-geo-css="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.geoCss = href;
  document.head.appendChild(link);
}

function _ensureScript(src, globalCheck) {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (globalCheck && globalCheck()) return Promise.resolve();
  if (_scriptCache.has(src)) return _scriptCache.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      _scriptCache.delete(src);
      reject(new Error(`加载失败: ${src}`));
    };
    document.head.appendChild(s);
  });
  _scriptCache.set(src, p);
  return p;
}

async function _ensureMapLibreCore() {
  const _vendorUrl = (file) => new URL(`../vendor/${file}`, import.meta.url).href;
  _ensureCss(_vendorUrl("maplibre-gl.css"));
  await Promise.all([
    _ensureScript(_vendorUrl("maplibre-gl.js"), () => Boolean(window.maplibregl)),
    _ensureScript(_vendorUrl("pmtiles.js"), () => Boolean(window.pmtiles)),
  ]);
  if (!_pmtilesRegistered && window.maplibregl && window.pmtiles?.Protocol) {
    try {
      const protocol = new window.pmtiles.Protocol();
      window.maplibregl.addProtocol("pmtiles", protocol.tile.bind(protocol));
      _pmtilesRegistered = true;
    } catch {
      /* ignore duplicate protocol */
    }
  }
}

async function _ensureDeckBundle() {
  await _ensureMapLibreCore();
  await _ensureScript(new URL("../vendor/deck.gl.min.js", import.meta.url).href, () => Boolean(window.deck));
}

async function _ensureL7Bundle() {
  await _ensureMapLibreCore();
  await _ensureScript(new URL("../vendor/l7.min.js", import.meta.url).href, () => Boolean(window.L7));
}

async function _loadOfflineBaseGeo() {
  if (_baseGeoCache) return _baseGeoCache;
  if (_baseGeoPromise) return _baseGeoPromise;
  const fallbackChina = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: "中国区域" },
        geometry: {
          type: "Polygon",
          coordinates: [[[73.5, 18.2], [135.0, 18.2], [135.0, 53.5], [73.5, 53.5], [73.5, 18.2]]],
        },
      },
    ],
  };
  const emptyFc = { type: "FeatureCollection", features: [] };
  _baseGeoPromise = (async () => {
    const fetchSafe = async (url, fallback) => {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const data = await res.json();
          if (data && data.type === "FeatureCollection" && Array.isArray(data.features) && data.features.length) {
            return data;
          }
        }
      } catch {
        /* ignore */
      }
      return fallback;
    };
    const [china, world] = await Promise.all([
      fetchSafe(new URL("../vendor/china_provinces.geojson", import.meta.url).href, fallbackChina),
      fetchSafe(new URL("../vendor/world_land.geojson", import.meta.url).href, emptyFc),
    ]);
    _baseGeoCache = { china, world };
    return _baseGeoCache;
  })();
  return _baseGeoPromise;
}

function _buildGraticuleGeoJson() {
  const features = [];
  for (let lon = 70; lon <= 140; lon += 10) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: [[lon, 15], [lon, 55]] },
    });
  }
  for (let lat = 15; lat <= 55; lat += 5) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: [[70, lat], [140, lat]] },
    });
  }
  return { type: "FeatureCollection", features };
}

// ======================== 配色方案与底图样式构建 ========================

const COLOR_SCHEMES = {
  cyan_blue: {
    hex: ["#38BDF8", "#0EA5E9", "#2563EB", "#6366F1", "#A855F7"],
    rgb: [[56, 189, 248], [14, 165, 233], [37, 99, 235], [99, 102, 241], [168, 85, 247]],
  },
  fire_heat: {
    hex: ["#FDE047", "#FB923C", "#F97316", "#EF4444", "#B91C1C"],
    rgb: [[253, 224, 71], [251, 146, 60], [249, 115, 22], [239, 68, 68], [185, 28, 28]],
  },
  emerald: {
    hex: ["#6EE7B7", "#34D399", "#10B981", "#059669", "#047857"],
    rgb: [[110, 231, 183], [52, 211, 153], [16, 185, 129], [5, 150, 105], [4, 120, 87]],
  },
  violet_gold: {
    hex: ["#38BDF8", "#818CF8", "#A855F7", "#EC4899", "#F59E0B"],
    rgb: [[56, 189, 248], [129, 140, 248], [168, 85, 247], [236, 72, 153], [245, 158, 11]],
  },
  load_rag: {
    hex: ["#22C55E", "#84CC16", "#FACC15", "#F97316", "#EF4444"],
    rgb: [[34, 197, 94], [132, 204, 22], [250, 204, 21], [249, 115, 22], [239, 68, 68]],
  },
};

function _getScheme(style) {
  return COLOR_SCHEMES[style?.colorScheme] || COLOR_SCHEMES.cyan_blue;
}

function _lerpRgb(scheme, tNorm, alpha = 220) {
  const arr = scheme.rgb;
  const clamped = Math.max(0, Math.min(1, Number(tNorm) || 0));
  const scaled = clamped * (arr.length - 1);
  const idx = Math.min(arr.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const c0 = arr[idx];
  const c1 = arr[idx + 1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * frac),
    Math.round(c0[1] + (c1[1] - c0[1]) * frac),
    Math.round(c0[2] + (c1[2] - c0[2]) * frac),
    alpha,
  ];
}

function _buildMapLibreStyle(styleCfg, isDark, baseGeo) {
  const mode = styleCfg?.basemap || "osm_carto_dark";
  const chinaGeo = baseGeo?.china || { type: "FeatureCollection", features: [] };
  const worldGeo = baseGeo?.world || { type: "FeatureCollection", features: [] };
  const bg = isDark ? "#061121" : "#DCEBFA";
  const worldFill = isDark ? "#0D1E36" : "#F1F5F9";
  const worldLine = isDark ? "rgba(96,165,250,0.32)" : "#94A3B8";
  const fillCol = isDark ? "#132B4D" : "#E0F2FE";
  const lineCol = isDark ? "#38BDF8" : "#2563EB";
  const gridCol = isDark ? "rgba(56,189,248,0.10)" : "rgba(37,99,235,0.10)";

  const sources = {
    offline_grid: { type: "geojson", data: _buildGraticuleGeoJson() },
    offline_world: { type: "geojson", data: worldGeo },
    offline_china: { type: "geojson", data: chinaGeo },
  };
  const layers = [
    { id: "bg", type: "background", paint: { "background-color": bg } },
    { id: "offline_grid_line", type: "line", source: "offline_grid", paint: { "line-color": gridCol, "line-width": 0.7 } },
    { id: "offline_world_fill", type: "fill", source: "offline_world", paint: { "fill-color": worldFill, "fill-opacity": 0.92 } },
    { id: "offline_world_line", type: "line", source: "offline_world", paint: { "line-color": worldLine, "line-width": 0.8 } },
    { id: "offline_china_fill", type: "fill", source: "offline_china", paint: { "fill-color": fillCol, "fill-opacity": 0.92 } },
    { id: "offline_china_line", type: "line", source: "offline_china", paint: { "line-color": lineCol, "line-width": 1.15, "line-opacity": 0.65 } },
  ];

  if (mode === "osm_raster") {
    sources.osm_tiles = {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    };
    layers.push({
      id: "osm_raster_lyr",
      type: "raster",
      source: "osm_tiles",
      paint: { "raster-opacity": 0.92, "raster-saturation": isDark ? -0.35 : 0 },
    });
  } else if (mode === "protomaps_offline" || mode === "protomaps_online") {
    let pmUrl = "";
    if (mode === "protomaps_offline" && styleCfg?.pmtilesFile) {
      pmUrl = `pmtiles://${window.location.origin}/api/pmtiles/files/${encodeURIComponent(styleCfg.pmtilesFile)}`;
    } else if (mode === "protomaps_online" && styleCfg?.pmtilesUrl) {
      const raw = String(styleCfg.pmtilesUrl).trim();
      pmUrl = raw.startsWith("pmtiles://") ? raw : `pmtiles://${raw}`;
    }
    if (pmUrl) {
      sources.protomaps = { type: "vector", url: pmUrl };
      layers.push(
        { id: "pm_earth", type: "fill", source: "protomaps", "source-layer": "earth", paint: { "fill-color": isDark ? "#0D1B2E" : "#E2E8F0" } },
        { id: "pm_water", type: "fill", source: "protomaps", "source-layer": "water", paint: { "fill-color": isDark ? "#071324" : "#BFDBFE" } },
        { id: "pm_landuse", type: "fill", source: "protomaps", "source-layer": "landuse", paint: { "fill-color": isDark ? "#132944" : "#DCFCE7", "fill-opacity": 0.45 } },
        { id: "pm_buildings", type: "fill", source: "protomaps", "source-layer": "buildings", paint: { "fill-color": isDark ? "#1E3A5F" : "#CBD5E1", "fill-opacity": 0.65 } },
        { id: "pm_roads", type: "line", source: "protomaps", "source-layer": "roads", paint: { "line-color": isDark ? "#334155" : "#94A3B8", "line-width": 0.8 } },
        { id: "pm_boundaries", type: "line", source: "protomaps", "source-layer": "boundaries", paint: { "line-color": isDark ? "#38BDF8" : "#2563EB", "line-width": 1, "line-opacity": 0.6 } }
      );
    }
  }

  return { version: 8, sources, layers };
}

// ======================== 数据库点 / 线 / 面数据自适应解析 ========================

function _pickField(row, preferred, candidates) {
  if (preferred && row && Object.prototype.hasOwnProperty.call(row, preferred)) return preferred;
  const keys = Object.keys(row || {});
  for (const c of candidates) {
    const hit = keys.find((k) => k.toLowerCase() === c.toLowerCase());
    if (hit) return hit;
  }
  return "";
}

function _parseCoordArray(val) {
  if (!val) return null;
  if (Array.isArray(val)) return val;
  if (typeof val === "object") {
    if (val.type === "Feature" && val.geometry) return _parseCoordArray(val.geometry);
    if (val.type === "LineString" && Array.isArray(val.coordinates)) return val.coordinates;
    if (val.type === "Polygon" && Array.isArray(val.coordinates)) return val.coordinates[0];
    if (val.type === "MultiPolygon" && Array.isArray(val.coordinates)) return val.coordinates[0]?.[0];
    return null;
  }
  const s = String(val).trim();
  if (!s) return null;
  if (s.startsWith("[") || s.startsWith("{")) {
    try {
      return _parseCoordArray(JSON.parse(s));
    } catch {
      return null;
    }
  }
  // 兼容 WKT: LINESTRING(lon lat, ...) / POLYGON((lon lat, ...))
  const m = /(?:LINESTRING|POLYGON)\s*\(\(?([^)]+)\)?\)/i.exec(s);
  if (m) {
    const pts = m[1]
      .split(",")
      .map((pair) => pair.trim().split(/\s+/).map(Number))
      .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    return pts.length >= 2 ? pts : null;
  }
  return null;
}

function _extractPoints(rows, dc) {
  if (!rows?.length) return [];
  const r0 = rows[0];
  const lonF = _pickField(r0, dc.lonField || dc.xField, ["lon", "lng", "longitude", "center_lon", "src_lon", "x"]);
  const latF = _pickField(r0, dc.latField, ["lat", "latitude", "center_lat", "src_lat", "y"]);
  const valF = _pickField(r0, dc.valueField || dc.yField, ["capacity_mw", "load_mw", "flow_mw", "load_rate", "revenue", "amount", "value", "height_m"]);
  const nameF = _pickField(r0, dc.nameField, ["site_name", "zone_name", "line_name", "city", "name", "region", "site_code"]);
  const pts = [];
  rows.forEach((r, idx) => {
    const lon = Number(r[lonF]);
    const lat = Number(r[latF]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return;
    pts.push({
      lon,
      lat,
      value: Number(r[valF]) || 1,
      name: String(r[nameF] || `#${idx + 1}`),
      raw: r,
    });
  });
  return pts;
}

function _extractArcs(rows, dc) {
  if (!rows?.length) return [];
  const r0 = rows[0];
  const sLonF = _pickField(r0, dc.srcLonField, ["src_lon", "from_lon", "start_lon", "lon"]);
  const sLatF = _pickField(r0, dc.srcLatField, ["src_lat", "from_lat", "start_lat", "lat"]);
  const dLonF = _pickField(r0, dc.dstLonField, ["dst_lon", "to_lon", "end_lon"]);
  const dLatF = _pickField(r0, dc.dstLatField, ["dst_lat", "to_lat", "end_lat"]);
  const valF = _pickField(r0, dc.valueField || dc.yField, ["flow_mw", "capacity_mw", "value", "amount", "voltage_kv"]);
  const nameF = _pickField(r0, dc.nameField, ["line_name", "name", "line_code"]);
  const arcs = [];
  rows.forEach((r, idx) => {
    const slon = Number(r[sLonF]);
    const slat = Number(r[sLatF]);
    const dlon = Number(r[dLonF]);
    const dlat = Number(r[dLatF]);
    if (![slon, slat, dlon, dlat].every(Number.isFinite)) return;
    arcs.push({
      src: [slon, slat],
      dst: [dlon, dlat],
      value: Number(r[valF]) || 1,
      name: String(r[nameF] || `${r.src_city || ""}→${r.dst_city || `#${idx + 1}`}`),
      raw: r,
    });
  });
  return arcs;
}

function _extractPaths(rows, dc) {
  if (!rows?.length) return [];
  const r0 = rows[0];
  const geoF = _pickField(r0, dc.geoField, ["path_json", "path", "geom", "geojson", "coordinates"]);
  const valF = _pickField(r0, dc.valueField || dc.yField, ["flow_mw", "voltage_kv", "value", "capacity_mw"]);
  const nameF = _pickField(r0, dc.nameField, ["line_name", "name", "line_code"]);
  const lines = [];
  rows.forEach((r, idx) => {
    let path = geoF ? _parseCoordArray(r[geoF]) : null;
    if (!path || path.length < 2) {
      const slon = Number(r.src_lon ?? r.from_lon);
      const slat = Number(r.src_lat ?? r.from_lat);
      const dlon = Number(r.dst_lon ?? r.to_lon);
      const dlat = Number(r.dst_lat ?? r.to_lat);
      if ([slon, slat, dlon, dlat].every(Number.isFinite)) {
        path = [[slon, slat], [dlon, dlat]];
      }
    }
    if (!path || path.length < 2) return;
    lines.push({
      path,
      value: Number(r[valF]) || 1,
      name: String(r[nameF] || `#${idx + 1}`),
      raw: r,
    });
  });
  return lines;
}

function _extractPolygons(rows, dc) {
  if (!rows?.length) return [];
  const r0 = rows[0];
  const geoF = _pickField(r0, dc.geoField, ["polygon_json", "polygon", "geom", "geojson", "coordinates"]);
  const hF = _pickField(r0, dc.heightField, ["height_m", "height", "elevation", "load_mw", "capacity_mw", "value"]);
  const valF = _pickField(r0, dc.valueField || dc.yField, ["load_mw", "capacity_mw", "value", "height_m", "revenue"]);
  const nameF = _pickField(r0, dc.nameField, ["zone_name", "name", "province", "city", "zone_code"]);
  const polys = [];
  rows.forEach((r, idx) => {
    const ring = geoF ? _parseCoordArray(r[geoF]) : null;
    if (!ring || ring.length < 3) return;
    polys.push({
      polygon: ring,
      height: Number(r[hF]) || 200,
      value: Number(r[valF]) || 1,
      name: String(r[nameF] || `#${idx + 1}`),
      raw: r,
    });
  });
  return polys;
}

function _computeCenterZoom(coords, style) {
  if (Number.isFinite(Number(style?.centerLon)) && Number.isFinite(Number(style?.centerLat))) {
    return { center: [Number(style.centerLon), Number(style.centerLat)], zoom: Number(style.zoom || 4.2) };
  }
  if (!coords.length) return { center: [106.5, 34.5], zoom: 3.3 };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  coords.forEach(([lon, lat]) => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
    if (lon < minX) minX = lon;
    if (lon > maxX) maxX = lon;
    if (lat < minY) minY = lat;
    if (lat > maxY) maxY = lat;
  });
  if (!Number.isFinite(minX)) return { center: [106.5, 34.5], zoom: 3.3 };
  const span = Math.max(maxX - minX, maxY - minY, 0.5);
  let z = 3.2;
  if (span < 2) z = 7.5;
  else if (span < 6) z = 5.8;
  else if (span < 15) z = 4.6;
  else if (span < 30) z = 3.7;
  return { center: [(minX + maxX) / 2, (minY + maxY) / 2], zoom: Number(style?.zoom || z) };
}

function _defaultPitchFor(type, style) {
  if (style && style.pitch !== undefined && style.pitch !== "") return Number(style.pitch);
  if (["geo_column_3d", "geo_hex_3d", "geo_arc_3d", "geo_polygon_3d", "geo_grid_3d", "l7_point_3d", "l7_heatmap_3d", "l7_line_arc", "l7_polygon_3d"].includes(type)) {
    return 45;
  }
  return 0;
}

// ======================== Deck.gl 图层构建（8 种 2D/3D） ========================

function _buildDeckLayers(type, dataBundle, style, onPick) {
  const D = window.deck;
  if (!D) return [];
  const scheme = _getScheme(style);
  const { points, arcs, paths, polygons } = dataBundle;

  if (type === "geo_point_2d") {
    const maxV = Math.max(1, ...points.map((p) => p.value));
    const layers = [
      new D.ScatterplotLayer({
        id: "geo-pt-2d",
        data: points,
        pickable: true,
        opacity: 0.88,
        stroked: true,
        filled: true,
        radiusScale: 1,
        radiusMinPixels: 5,
        radiusMaxPixels: 28,
        lineWidthMinPixels: 1.2,
        getPosition: (d) => [d.lon, d.lat],
        getRadius: (d) => 18000 + (d.value / maxV) * 62000,
        getFillColor: (d) => _lerpRgb(scheme, d.value / maxV, 215),
        getLineColor: [255, 255, 255, 190],
        onClick: onPick,
      }),
    ];
    if (D.TextLayer && points.length <= 40) {
      layers.push(
        new D.TextLayer({
          id: "geo-pt-lbl",
          data: points,
          getPosition: (d) => [d.lon, d.lat],
          getText: (d) => d.name,
          getSize: 11,
          getColor: [226, 232, 240, 220],
          getPixelOffset: [0, -14],
          fontFamily: "system-ui, sans-serif",
        })
      );
    }
    return layers;
  }

  if (type === "geo_column_3d") {
    const maxV = Math.max(1, ...points.map((p) => p.value));
    return [
      new D.ColumnLayer({
        id: "geo-col-3d",
        data: points,
        diskResolution: 12,
        radius: 36000,
        extruded: true,
        pickable: true,
        elevationScale: 1,
        getPosition: (d) => [d.lon, d.lat],
        getFillColor: (d) => _lerpRgb(scheme, d.value / maxV, 230),
        getLineColor: [255, 255, 255, 100],
        getElevation: (d) => Math.max(20000, (d.value / maxV) * 420000),
        onClick: onPick,
      }),
    ];
  }

  if (type === "geo_hex_3d") {
    return [
      new D.HexagonLayer({
        id: "geo-hex-3d",
        data: points,
        pickable: true,
        extruded: true,
        radius: 95000,
        elevationScale: 1600,
        colorRange: scheme.rgb,
        getPosition: (d) => [d.lon, d.lat],
        getColorWeight: (d) => d.value,
        getElevationWeight: (d) => d.value,
        onClick: onPick,
      }),
    ];
  }

  if (type === "geo_grid_3d") {
    return [
      new D.GridLayer({
        id: "geo-grid-3d",
        data: points,
        pickable: true,
        extruded: true,
        cellSize: 120000,
        elevationScale: 1600,
        colorRange: scheme.rgb,
        getPosition: (d) => [d.lon, d.lat],
        getColorWeight: (d) => d.value,
        getElevationWeight: (d) => d.value,
        onClick: onPick,
      }),
    ];
  }

  if (type === "geo_heatmap") {
    return [
      new D.HeatmapLayer({
        id: "geo-heat",
        data: points,
        getPosition: (d) => [d.lon, d.lat],
        getWeight: (d) => d.value,
        radiusPixels: 46,
        intensity: 1.25,
        threshold: 0.05,
        colorRange: scheme.rgb,
      }),
    ];
  }

  if (type === "geo_arc_3d") {
    const maxV = Math.max(1, ...arcs.map((a) => a.value));
    const srcCol = scheme.rgb[0];
    const dstCol = scheme.rgb[scheme.rgb.length - 1];
    return [
      new D.ArcLayer({
        id: "geo-arc-3d",
        data: arcs,
        pickable: true,
        getWidth: (d) => 2 + (d.value / maxV) * 5,
        getSourcePosition: (d) => d.src,
        getTargetPosition: (d) => d.dst,
        getSourceColor: [...srcCol, 225],
        getTargetColor: [...dstCol, 235],
        greatCircle: true,
        onClick: onPick,
      }),
    ];
  }

  if (type === "geo_path_line") {
    const maxV = Math.max(1, ...paths.map((l) => l.value));
    return [
      new D.PathLayer({
        id: "geo-path-line",
        data: paths,
        pickable: true,
        widthScale: 1,
        widthMinPixels: 2.5,
        widthMaxPixels: 10,
        rounded: true,
        getPath: (d) => d.path,
        getColor: (d) => _lerpRgb(scheme, d.value / maxV, 230),
        getWidth: (d) => 12000 + (d.value / maxV) * 28000,
        onClick: onPick,
      }),
    ];
  }

  if (type === "geo_polygon_3d") {
    const maxV = Math.max(1, ...polygons.map((p) => p.value));
    const maxH = Math.max(1, ...polygons.map((p) => p.height));
    const isExtruded = style?.extruded !== false && _defaultPitchFor(type, style) > 0;
    return [
      new D.PolygonLayer({
        id: "geo-poly-3d",
        data: polygons,
        pickable: true,
        stroked: true,
        filled: true,
        extruded: isExtruded,
        wireframe: isExtruded,
        lineWidthMinPixels: 1.5,
        getPolygon: (d) => d.polygon,
        getElevation: (d) => Math.max(30000, (d.height / maxH) * 320000),
        getFillColor: (d) => _lerpRgb(scheme, d.value / maxV, 195),
        getLineColor: [255, 255, 255, 200],
        onClick: onPick,
      }),
    ];
  }
  return [];
}

// ======================== AntV L7 图层挂载（6 种 2D/3D） ========================

function _mountL7Layers(scene, type, dataBundle, style, onFeatureClick) {
  const L7 = window.L7;
  if (!L7 || !scene) return;
  const scheme = _getScheme(style);
  const { points, arcs, paths, polygons } = dataBundle;
  let mainLayer = null;

  if (type === "l7_point_bubble") {
    const maxV = Math.max(1, ...points.map((p) => p.value));
    mainLayer = new L7.PointLayer({})
      .source(points, { parser: { type: "json", x: "lon", y: "lat" } })
      .shape("circle")
      .size("value", [8, 26])
      .color("value", scheme.hex)
      .animate(true)
      .style({ opacity: 0.85, strokeWidth: 1, stroke: "#ffffff" });
    void maxV;
  } else if (type === "l7_point_3d") {
    mainLayer = new L7.PointLayer({})
      .source(points, { parser: { type: "json", x: "lon", y: "lat" } })
      .shape("cylinder")
      .size("value", (v) => [6, 6, Math.max(12, Math.min(85, Number(v) / 18))])
      .color("value", scheme.hex)
      .active(true)
      .style({ opacity: 0.92 });
  } else if (type === "l7_heatmap_3d") {
    const fc = {
      type: "FeatureCollection",
      features: points.map((p) => ({
        type: "Feature",
        properties: { value: p.value, name: p.name },
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      })),
    };
    mainLayer = new L7.HeatmapLayer({})
      .source(fc)
      .shape("heatmap3D")
      .size("value", [0, 1.0])
      .style({
        intensity: 3,
        radius: 26,
        opacity: 0.92,
        rampColors: {
          colors: scheme.hex,
          positions: [0, 0.25, 0.5, 0.75, 1.0],
        },
      });
  } else if (type === "l7_line_arc") {
    const rows = arcs.map((a) => ({
      slon: a.src[0], slat: a.src[1], dlon: a.dst[0], dlat: a.dst[1], value: a.value, name: a.name,
    }));
    mainLayer = new L7.LineLayer({})
      .source(rows, { parser: { type: "json", x: "slon", y: "slat", x1: "dlon", y1: "dlat" } })
      .shape("arc3d")
      .size("value", [1.5, 4.5])
      .color("value", scheme.hex)
      .animate({ interval: 0.8, duration: 3.5, trailLength: 1.5 })
      .style({ opacity: 0.88 });
  } else if (type === "l7_line_path") {
    const fc = {
      type: "FeatureCollection",
      features: paths.map((l) => ({
        type: "Feature",
        properties: { value: l.value, name: l.name },
        geometry: { type: "LineString", coordinates: l.path },
      })),
    };
    mainLayer = new L7.LineLayer({})
      .source(fc)
      .shape("line")
      .size("value", [2, 5])
      .color("value", scheme.hex)
      .animate({ interval: 1, duration: 4, trailLength: 2 })
      .style({ opacity: 0.9 });
  } else if (type === "l7_polygon_3d") {
    const fc = {
      type: "FeatureCollection",
      features: polygons.map((p) => ({
        type: "Feature",
        properties: { value: p.value, height: p.height, name: p.name },
        geometry: { type: "Polygon", coordinates: [p.polygon] },
      })),
    };
    const is3d = style?.extruded !== false && _defaultPitchFor(type, style) > 0;
    mainLayer = new L7.PolygonLayer({})
      .source(fc)
      .shape(is3d ? "extrude" : "fill")
      .size("height", (h) => (is3d ? Math.max(15000, Number(h || 200) * 450) : 1))
      .color("value", scheme.hex)
      .active(true)
      .style({ opacity: 0.82 });
    const borderLayer = new L7.LineLayer({})
      .source(fc)
      .color("#E2E8F0")
      .size(1.2)
      .style({ opacity: 0.85 });
    scene.addLayer(mainLayer);
    scene.addLayer(borderLayer);
    mainLayer.on("click", (ev) => onFeatureClick?.(ev?.feature?.properties || {}));
    return;
  }

  if (mainLayer) {
    scene.addLayer(mainLayer);
    mainLayer.on("click", (ev) => onFeatureClick?.(ev?.feature || ev?.feature?.properties || {}));
  }
}

// ======================== 无 WebGL 自动 Canvas 地理投影降级渲染 ========================

function _renderGeoCanvasFallback(container, widget, dataBundle, chinaGeo, pal) {
  const w = Math.max(120, container.clientWidth || 360);
  const h = Math.max(80, container.clientHeight || 220);
  const dpr = window.devicePixelRatio || 1;
  container.innerHTML = "";
  const cvs = document.createElement("canvas");
  cvs.width = Math.round(w * dpr);
  cvs.height = Math.round(h * dpr);
  cvs.style.cssText = "width:100%;height:100%;display:block;";
  container.appendChild(cvs);
  const ctx = cvs.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = pal?.dark ? "#081426" : "#EFF6FF";
  ctx.fillRect(0, 0, w, h);

  const scheme = _getScheme(widget.style);
  const minLon = 73, maxLon = 136, minLat = 17, maxLat = 54;
  const pad = 16;
  const proj = (lon, lat) => [
    pad + ((lon - minLon) / (maxLon - minLon)) * (w - pad * 2),
    h - pad - ((lat - minLat) / (maxLat - minLat)) * (h - pad * 2),
  ];

  // 绘制离线中国轮廓
  ctx.strokeStyle = pal?.dark ? "rgba(56,189,248,0.45)" : "rgba(37,99,235,0.4)";
  ctx.fillStyle = pal?.dark ? "rgba(16,35,63,0.75)" : "rgba(219,234,254,0.85)";
  ctx.lineWidth = 1;
  (chinaGeo?.features || []).forEach((f) => {
    const geom = f.geometry;
    if (!geom) return;
    const rings = geom.type === "Polygon" ? [geom.coordinates[0]] : geom.type === "MultiPolygon" ? geom.coordinates.map((p) => p[0]) : [];
    rings.forEach((ring) => {
      if (!ring?.length) return;
      ctx.beginPath();
      ring.forEach(([lon, lat], i) => {
        const [x, y] = proj(lon, lat);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    });
  });

  // 绘制多边形面
  dataBundle.polygons.forEach((poly, i) => {
    ctx.beginPath();
    poly.polygon.forEach(([lon, lat], idx) => {
      const [x, y] = proj(lon, lat);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = `${scheme.hex[i % scheme.hex.length]}99`;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1;
    ctx.fill();
    ctx.stroke();
  });

  // 绘制线 / 飞线
  dataBundle.arcs.forEach((a, i) => {
    const [x1, y1] = proj(a.src[0], a.src[1]);
    const [x2, y2] = proj(a.dst[0], a.dst[1]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo((x1 + x2) / 2, Math.min(y1, y2) - 24, x2, y2);
    ctx.strokeStyle = scheme.hex[i % scheme.hex.length];
    ctx.lineWidth = 2;
    ctx.stroke();
  });
  dataBundle.paths.forEach((l, i) => {
    ctx.beginPath();
    l.path.forEach(([lon, lat], idx) => {
      const [x, y] = proj(lon, lat);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = scheme.hex[i % scheme.hex.length];
    ctx.lineWidth = 2;
    ctx.stroke();
  });

  // 绘制点 / 3D 柱
  const maxV = Math.max(1, ...dataBundle.points.map((p) => p.value));
  const is3dCol = ["geo_column_3d", "l7_point_3d", "geo_hex_3d", "geo_grid_3d"].includes(widget.type);
  dataBundle.points.forEach((pt) => {
    const [x, y] = proj(pt.lon, pt.lat);
    const ratio = pt.value / maxV;
    const col = scheme.hex[Math.min(scheme.hex.length - 1, Math.floor(ratio * scheme.hex.length))];
    if (is3dCol) {
      const bh = 8 + ratio * 34;
      ctx.fillStyle = col;
      ctx.fillRect(x - 3, y - bh, 6, bh);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, 4 + ratio * 8, 0, Math.PI * 2);
      ctx.fillStyle = `${col}CC`;
      ctx.fill();
    }
  });
}

// ======================== 统一渲染入口 ========================

export function renderGeoEngineWidget(container, widget, rows, pal, opts = {}) {
  if (!container || !widget) return;
  if (typeof container.__geoCleanup === "function") {
    try { container.__geoCleanup(); } catch { /* ignore */ }
    container.__geoCleanup = null;
  }

  const renderToken = (container.__geoToken = (container.__geoToken || 0) + 1);
  const dc = widget.dataConfig || {};
  const style = widget.style || {};
  const skinLight = Boolean(container.closest?.(".bi-skin-clean_light"));
  const docTheme = document.documentElement?.getAttribute?.("data-theme") || "";
  const themeLight = ["minimalist-light", "paper-ink", "gov-red"].includes(docTheme);
  const isDark = pal?.dark !== undefined ? Boolean(pal.dark) : !(skinLight || (themeLight && !container.closest?.(".bi-scifi")));
  const interactive = opts.interactive !== false;

  const dataBundle = {
    points: _extractPoints(rows, dc),
    arcs: _extractArcs(rows, dc),
    paths: _extractPaths(rows, dc),
    polygons: _extractPolygons(rows, dc),
  };

  const allCoords = [];
  dataBundle.points.forEach((p) => allCoords.push([p.lon, p.lat]));
  dataBundle.arcs.forEach((a) => { allCoords.push(a.src, a.dst); });
  dataBundle.paths.forEach((l) => l.path.forEach((c) => allCoords.push(c)));
  dataBundle.polygons.forEach((p) => p.polygon.forEach((c) => allCoords.push(c)));

  const { center, zoom } = _computeCenterZoom(allCoords, style);
  const initPitch = _defaultPitchFor(widget.type, style);
  const initBearing = Number(style.bearing || 0);

  const basemapCycle = [
    { id: "osm_carto_dark", label: "OSM暗" },
    { id: "osm_carto_light", label: "OSM浅" },
    { id: "osm_raster", label: "OSM" },
    { id: "offline_vector", label: "离线" },
  ];
  const curBm = style.basemap || "osm_carto_dark";
  const curBmLabel = basemapCycle.find((b) => b.id === curBm)?.label || "底图";

  container.innerHTML = `<div class="geo-widget-root">
    <div class="geo-map-canvas"></div>
    <div class="geo-tooltip" style="display:none;"></div>
    ${interactive ? `<div class="geo-hud-ops">
      <button type="button" class="geo-hud-btn" data-geo-act="basemap" title="切换地图底图">${curBmLabel}</button>
      <button type="button" class="geo-hud-btn" data-geo-act="pitch" title="切换 2D / 3D 视角">${initPitch > 0 ? "3D" : "2D"}</button>
      <button type="button" class="geo-hud-btn" data-geo-act="reset" title="重置视角">↺</button>
    </div>` : ""}
  </div>`;

  const root = container.querySelector(".geo-widget-root");
  const mapHost = container.querySelector(".geo-map-canvas");
  const tipEl = container.querySelector(".geo-tooltip");

  const useL7 = isL7GeoWidget(widget.type);
  const isStale = () => container.__geoToken !== renderToken || !container.isConnected;

  (async () => {
    const baseGeo = await _loadOfflineBaseGeo();
    if (isStale()) return;

    try {
      if (useL7) await _ensureL7Bundle();
      else await _ensureDeckBundle();
      if (isStale()) return;

      let mapStyle = null;
      const bmMode = style?.basemap || "osm_carto_dark";
      if (bmMode === "osm_carto_dark") {
        mapStyle = await _loadOpenFreeMapStyle("dark");
      } else if (bmMode === "osm_carto_light") {
        mapStyle = await _loadOpenFreeMapStyle("positron");
      }
      if (isStale()) return;
      if (!mapStyle) {
        mapStyle = _buildMapLibreStyle(style, isDark, baseGeo);
      }
      const map = new window.maplibregl.Map({
        container: mapHost,
        style: mapStyle,
        center,
        zoom,
        pitch: initPitch,
        bearing: initBearing,
        interactive,
        attributionControl: false,
        preserveDrawingBuffer: true,
      });

      let deckOverlay = null;
      let l7Scene = null;
      let disposed = false;

      const ro = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!disposed) {
              try { map.resize(); } catch { /* ignore */ }
            }
          })
        : null;
      if (ro && root) ro.observe(root);

      const cleanup = () => {
        if (disposed) return;
        disposed = true;
        if (ro) try { ro.disconnect(); } catch { /* ignore */ }
        if (deckOverlay) {
          try { map.removeControl(deckOverlay); } catch { /* ignore */ }
          try { deckOverlay.finalize(); } catch { /* ignore */ }
          deckOverlay = null;
        }
        if (l7Scene) {
          try { l7Scene.destroy(); } catch { /* ignore */ }
          l7Scene = null;
        }
        try { map.remove(); } catch { /* ignore */ }
      };
      container.__geoCleanup = cleanup;

      // 2D/3D 视角切换、底图快切与重置
      root?.querySelector('[data-geo-act="basemap"]')?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const curIdx = basemapCycle.findIndex((b) => b.id === (widget.style?.basemap || "osm_carto_dark"));
        const nextBm = basemapCycle[(curIdx + 1) % basemapCycle.length];
        widget.style = { ...(widget.style || {}), basemap: nextBm.id };
        renderGeoEngineWidget(container, widget, rows, pal, opts);
      });
      root?.querySelector('[data-geo-act="pitch"]')?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const nextP = map.getPitch() > 10 ? 0 : 45;
        map.easeTo({ pitch: nextP, duration: 360 });
        ev.currentTarget.textContent = nextP > 0 ? "3D" : "2D";
      });
      root?.querySelector('[data-geo-act="reset"]')?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        map.easeTo({ center, zoom, pitch: initPitch, bearing: initBearing, duration: 420 });
      });

      const emitClick = (props) => {
        if (!props || !opts.onLinkClick) return;
        const val = props.name ?? props.site_name ?? props.zone_name ?? props.line_name ?? "";
        opts.onLinkClick(dc.nameField || "name", val, props.raw || props);
      };

      map.on("load", () => {
        if (disposed || isStale()) return;
        if (useL7) {
          try {
            const l7Map = window.L7.MapLibre
              ? new window.L7.MapLibre({ mapInstance: map })
              : new window.L7.Map({ mapInstance: map });
            l7Scene = new window.L7.Scene({
              id: mapHost,
              map: l7Map,
              logoVisible: false,
            });
            l7Scene.on("loaded", () => {
              if (!disposed && !isStale()) {
                _mountL7Layers(l7Scene, widget.type, dataBundle, style, emitClick);
              }
            });
          } catch {
            // 若 L7 封装异常，先释放已创建的 MapLibre 上下文再平滑回退 Canvas 保证零泄漏
            cleanup();
            _renderGeoCanvasFallback(container, widget, dataBundle, baseGeo.china, pal);
          }
        } else {
          try {
            const layers = _buildDeckLayers(widget.type, dataBundle, style, (info) => {
              if (info?.object) emitClick(info.object);
            });
            deckOverlay = new window.deck.MapboxOverlay({
              interleaved: false,
              layers,
              getTooltip: ({ object }) => {
                if (!object || !tipEl) return null;
                const title = object.name || object.site_name || object.zone_name || object.line_name || "";
                const val = object.value ?? object.elevationValue ?? object.colorValue ?? "";
                return title || val !== "" ? `${title}${val !== "" ? ` · ${val}` : ""}` : null;
              },
            });
            map.addControl(deckOverlay);
          } catch {
            cleanup();
            _renderGeoCanvasFallback(container, widget, dataBundle, baseGeo.china, pal);
          }
        }
      });

      map.on("error", () => {
        /* 瓦片离线超时时保留离线中国矢量底图与 Deck/L7 图层，不中断渲染 */
      });
    } catch {
      if (!isStale()) {
        _renderGeoCanvasFallback(container, widget, dataBundle, baseGeo.china, pal);
      }
    }
  })();
}
