/**
 * Report V2.0 后端 REST API 客户端封装与轻量 Toast 提示工具
 */

/** 旧版或内网 HTTP 浏览器 structuredClone 兜底（兼容 Date / RegExp / Map / Set / Array / TypedArray / PlainObject 与循环引用）。 */
if (typeof globalThis.structuredClone !== "function") {
  globalThis.structuredClone = function structuredCloneFallback(value, seen = new WeakMap()) {
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return seen.get(value);
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof RegExp) return new RegExp(value.source, value.flags);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (ArrayBuffer.isView(value)) {
      return new value.constructor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (Array.isArray(value)) {
      const arr = [];
      seen.set(value, arr);
      for (let i = 0; i < value.length; i += 1) {
        arr[i] = structuredCloneFallback(value[i], seen);
      }
      return arr;
    }
    if (value instanceof Map) {
      const map = new Map();
      seen.set(value, map);
      value.forEach((v, k) => {
        map.set(structuredCloneFallback(k, seen), structuredCloneFallback(v, seen));
      });
      return map;
    }
    if (value instanceof Set) {
      const set = new Set();
      seen.set(value, set);
      value.forEach((v) => {
        set.add(structuredCloneFallback(v, seen));
      });
      return set;
    }
    const out = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value)) {
      out[k] = structuredCloneFallback(v, seen);
    }
    return out;
  };
}

/** 内部内存纯文本剪贴板，用于非 HTTPS 局域网 HTTP 下读取剪贴板时的优雅降级。 */
let _memClipboardText = "";

/** 生成兼容非 HTTPS 局域网 HTTP 环境的标准 RFC4122 UUID v4。 */
export function safeRandomUUID() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 兼容非 HTTPS 局域网 HTTP 与模态 <dialog open>（Top Layer）的统一剪贴板纯文本写入。 */
export async function safeCopyText(value) {
  const text = String(value ?? "");
  _memClipboardText = text;
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 非安全上下文或权限受限时回退至隐藏 textarea + execCommand('copy') */
    }
  }
  if (typeof document === "undefined" || !document.body) {
    throw new Error("当前环境不支持剪贴板写入");
  }
  const openDialogs = document.querySelectorAll("dialog[open]");
  const host = openDialogs.length ? openDialogs[openDialogs.length - 1] : document.body;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  host.append(textarea);
  const prevActive = document.activeElement;
  textarea.focus({ preventScroll: true });
  textarea.select();
  let copied = false;
  const onCopy = (event) => {
    if (event.clipboardData) {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      copied = true;
    }
  };
  document.addEventListener("copy", onCopy);
  try {
    copied = document.execCommand("copy") || copied;
  } catch {
    /* 忽略同步复制异常 */
  }
  document.removeEventListener("copy", onCopy);
  textarea.remove();
  if (prevActive && typeof prevActive.focus === "function" && prevActive !== document.body) {
    try { prevActive.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  if (!copied) {
    throw new Error("浏览器拒绝访问剪贴板，请使用 Ctrl+C 或授予页面剪贴板权限");
  }
  return true;
}

/** 兼容非 HTTPS 环境的富剪贴板写入（优先 ClipboardItem HTML+Text，不可用或失败时降级 safeCopyText）。 */
export async function safeWriteClipboardRich(html, plain = "") {
  const plainStr = String(plain ?? "");
  _memClipboardText = plainStr;
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof window !== "undefined" &&
    typeof window.ClipboardItem === "function"
  ) {
    try {
      await navigator.clipboard.write([
        new window.ClipboardItem({
          "text/html": new Blob([String(html ?? "")], { type: "text/html" }),
          "text/plain": new Blob([plainStr], { type: "text/plain" }),
        }),
      ]);
      return true;
    } catch {
      /* 降级纯文本写入 */
    }
  }
  try {
    await safeCopyText(plainStr);
    return true;
  } catch {
    return false;
  }
}

/** 兼容非 HTTPS 环境的剪贴板纯文本读取（不可用或被拒时安全回退内存剪贴板，绝不抛 TypeError）。 */
export async function safeReadClipboardText(fallback = "") {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.readText === "function") {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        _memClipboardText = txt;
        return txt;
      }
    } catch {
      /* 非 HTTPS 或用户未授权读取系统剪贴板，回退内部内存剪贴板 */
    }
  }
  return fallback || _memClipboardText || "";
}

/** 兼容非 HTTPS 环境的富剪贴板条目读取（不可用或被拒时安全返回空数组）。 */
export async function safeReadClipboardItems() {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.read === "function") {
    try {
      return await navigator.clipboard.read();
    } catch {
      /* 非 HTTPS 或权限受限时返回空数组 */
    }
  }
  return [];
}

export function showToast(message, level = "info", opts = null) {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast-item ${level}`;
  if (opts && opts.actionLabel && typeof opts.onAction === "function") {
    el.style.display = "inline-flex";
    el.style.alignItems = "center";
    el.style.gap = "8px";
    const span = document.createElement("span");
    span.textContent = message;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-xs";
    btn.textContent = opts.actionLabel;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await opts.onAction();
      } finally {
        el.remove();
      }
    });
    el.appendChild(span);
    el.appendChild(btn);
    stack.appendChild(el);
    setTimeout(() => el.remove(), Number(opts.duration || 6500));
    return;
  }
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), Number(opts?.duration || 3200));
}

export function buildAuthHeaders(extra = {}) {
  const token = localStorage.getItem("report_token") || "";
  const shareTok = window.__reportShareToken || "";
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(shareTok ? { "X-Share-Token": shareTok } : {}),
    ...(extra || {}),
  };
}

async function request(url, options = {}) {
  const isForm = options.body instanceof FormData;
  const authHdr = buildAuthHeaders();
  const headers = isForm
    ? { ...authHdr, ...(options.headers || {}) }
    : { "Content-Type": "application/json", ...authHdr, ...(options.headers || {}) };
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    let detailObj = null;
    try {
      const body = await res.json();
      if (body && typeof body.detail === "object" && body.detail !== null) {
        detailObj = body.detail;
        detail = body.detail.message || JSON.stringify(body.detail);
      } else {
        detail = body.detail || JSON.stringify(body);
      }
    } catch {
      // ignore non-json
    }
    const err = new Error(detail);
    err.status = res.status;
    err.detailObj = detailObj;
    throw err;
  }
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json") ? res.json() : res;
}

export const api = {
  overview: () => request("/api/overview"),
  getRuntimeConfig: () => request("/api/config/runtime"),
  clearCache: () => request("/api/cache/clear", { method: "POST" }),

  // v22.0 网站设计器与一键打包发布
  webSitePresets: () => request("/api/web-sites/presets"),
  webSceneTemplates: () => request("/api/web-sites/scene-templates"),
  listWebSites: (sceneCode = "") =>
    request(`/api/web-sites${sceneCode && sceneCode !== "all" ? `?scene_code=${encodeURIComponent(sceneCode)}` : ""}`),
  createWebSite: (data) => request("/api/web-sites", { method: "POST", body: JSON.stringify(data) }),
  updateWebSite: (id, data) => request(`/api/web-sites/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteWebSite: (id) => request(`/api/web-sites/${id}`, { method: "DELETE" }),
  publishWebSite: (id, publish = true) =>
    request(`/api/web-sites/${id}/publish`, { method: "POST", body: JSON.stringify({ publish }) }),
  cloneWebSite: (id, data = {}) =>
    request(`/api/web-sites/${id}/clone`, { method: "POST", body: JSON.stringify(data) }),
  generateWebSiteFromScene: (data) =>
    request("/api/web-sites/generate-from-scene", { method: "POST", body: JSON.stringify(data) }),

  // 数据源
  listDatasourceTypes: () => request("/api/datasources/types"),
  getDatasourceEnvVars: () => request("/api/datasources/env-vars"),
  saveDatasourceEnvVars: (data) => request("/api/datasources/env-vars", { method: "PUT", body: JSON.stringify(data) }),
  scanDatasourceMigration: () => request("/api/datasources/migrate/scan", { method: "POST" }),
  applyDatasourceMigration: (data) => request("/api/datasources/migrate/apply", { method: "POST", body: JSON.stringify(data) }),
  listDatasources: () => request("/api/datasources"),
  createDatasource: (data) => request("/api/datasources", { method: "POST", body: JSON.stringify(data) }),
  updateDatasource: (id, data) => request(`/api/datasources/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteDatasource: (id, checkRefs = false) =>
    request(`/api/datasources/${id}${checkRefs ? "?check_refs=1" : ""}`, { method: "DELETE" }),
  getDatasourceUsage: (id) => request(`/api/datasources/${id}/usage`),
  testDatasource: (data) => request("/api/datasources/test", { method: "POST", body: JSON.stringify(data) }),
  parseDatasourceUri: (uri) => request("/api/datasources/parse-uri", { method: "POST", body: JSON.stringify({ uri }) }),
  datasourceSchema: (id) => request(`/api/datasources/${id}/schema`),
  batchCreateDatasets: (dsId, tables, prefix = "", cache_ttl = 0) =>
    request(`/api/datasources/${dsId}/batch-datasets`, {
      method: "POST",
      body: JSON.stringify({ tables, prefix, cache_ttl }),
    }),

  // 数据集与文件上传
  listDatasets: () => request("/api/datasets"),
  createDataset: (data) => request("/api/datasets", { method: "POST", body: JSON.stringify(data) }),
  updateDataset: (id, data) => request(`/api/datasets/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteDataset: (id, checkRefs = false) =>
    request(`/api/datasets/${id}${checkRefs ? "?check_refs=1" : ""}`, { method: "DELETE" }),
  getDatasetUsage: (code) => request(`/api/datasets/${encodeURIComponent(code)}/usage`),
  rebindTemplateDataset: (targetType, targetId, from_code, to_code) =>
    request(`/api/templates/${targetType}/${targetId}/rebind-dataset`, {
      method: "POST",
      body: JSON.stringify({ from_code, to_code }),
    }),
  notifyRealtime: (payload) => request("/api/realtime/notify", { method: "POST", body: JSON.stringify(payload) }),
  previewDataset: (data) => request("/api/datasets/preview", { method: "POST", body: JSON.stringify(data) }),
  queryDatasetByCode: (code, params = {}) =>
    request(`/api/datasets/code/${encodeURIComponent(code)}/query`, {
      method: "POST",
      body: JSON.stringify({ params, limit: 1000 }),
    }),
  async uploadDatasetFile(file, name = "", code = "") {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const content_base64 = btoa(bin);
    return request("/api/datasets/upload", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_base64, name, code }),
    });
  },
  async quickUploadFileDatasource(file, name = "", code = "") {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    const content_base64 = btoa(chunks.join(""));
    return request("/api/datasources/quick-upload-file", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_base64, name, code }),
    });
  },
  inferDatasetMeta: (code) =>
    request(`/api/datasets/${encodeURIComponent(code)}/infer-meta`, { method: "POST" }),
  buildJoinSql: (spec) =>
    request("/api/datasets/build-join-sql", { method: "POST", body: JSON.stringify(spec) }),
  getSchemaDrift: (datasetCode = "") =>
    request(`/api/models/schema-drift${datasetCode ? `?dataset_code=${encodeURIComponent(datasetCode)}` : ""}`),
  applySchemaSync: (payload) =>
    request("/api/models/schema-sync", { method: "POST", body: JSON.stringify(payload) }),

  // 数据字典
  listDictionaries: () => request("/api/dictionaries"),
  createDictionary: (data) => request("/api/dictionaries", { method: "POST", body: JSON.stringify(data) }),
  updateDictionary: (id, data) => request(`/api/dictionaries/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteDictionary: (id) => request(`/api/dictionaries/${id}`, { method: "DELETE" }),
  getDictionaryItems: (code) => request(`/api/dictionaries/${encodeURIComponent(code)}/items`),

  // 报表
  listReports: () => request("/api/reports"),
  getReport: (id) => request(`/api/reports/${id}`),
  getReportByCode: (code) => request(`/api/reports/code/${encodeURIComponent(code)}`),
  createReport: (data) => request("/api/reports", { method: "POST", body: JSON.stringify(data) }),
  importReport: (data) => request("/api/reports/import", { method: "POST", body: JSON.stringify(data) }),
  updateReport: (id, data) => request(`/api/reports/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  cloneReport: (id) => request(`/api/reports/${id}/clone`, { method: "POST" }),
  deleteReport: (id) => request(`/api/reports/${id}`, { method: "DELETE" }),
  renderReport: (id, params = {}, config = null) =>
    request(`/api/reports/${id}/render`, { method: "POST", body: JSON.stringify({ params, config }) }),

  async downloadReportExport(id, payload, fallbackName) {
    const res = await fetch(`/api/reports/${id}/export`, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`导出失败 (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },

  // 大屏
  listDashboards: () => request("/api/dashboards"),
  getDashboard: (id) => request(`/api/dashboards/${id}`),
  createDashboard: (data) => request("/api/dashboards", { method: "POST", body: JSON.stringify(data) }),
  importDashboard: (data) => request("/api/dashboards/import", { method: "POST", body: JSON.stringify(data) }),
  updateDashboard: (id, data) => request(`/api/dashboards/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  cloneDashboard: (id) => request(`/api/dashboards/${id}/clone`, { method: "POST" }),
  deleteDashboard: (id) => request(`/api/dashboards/${id}`, { method: "DELETE" }),
  fetchDashboardData: (id, params = {}, config = null, opts = {}) =>
    request(`/api/dashboards/${id}/data`, {
      method: "POST",
      body: JSON.stringify({
        params,
        config,
        ...(opts.page_index !== undefined && opts.page_index !== null ? { page_index: opts.page_index } : {}),
        ...(Array.isArray(opts.only_datasets) && opts.only_datasets.length ? { only_datasets: opts.only_datasets } : {}),
      }),
    }),

  // 文档模板设计器与 Word/WPS 母版
  listDocuments: () => request("/api/documents"),
  getDocument: (id) => request(`/api/documents/${id}`),
  createDocument: (data) => request("/api/documents", { method: "POST", body: JSON.stringify(data) }),
  importDocument: (data) => request("/api/documents/import", { method: "POST", body: JSON.stringify(data) }),
  updateDocument: (id, data) => request(`/api/documents/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  cloneDocument: (id) => request(`/api/documents/${id}/clone`, { method: "POST" }),
  deleteDocument: (id) => request(`/api/documents/${id}`, { method: "DELETE" }),
  renderDocument: (id, params = {}, config = null) =>
    request(`/api/documents/${id}/render`, { method: "POST", body: JSON.stringify({ params, config }) }),
  loadSampleDocumentTemplate: (id) =>
    request(`/api/documents/${id}/load-sample-template`, { method: "POST" }),
  async uploadDocumentTemplate(id, file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    const content_base64 = btoa(chunks.join(""));
    return request(`/api/documents/${id}/upload-template`, {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_base64 }),
    });
  },
  async downloadDocumentExport(id, payload, fallbackName) {
    const res = await fetch(`/api/documents/${id}/export`, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`导出失败 (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
  async mailMergeDocument(id, payload) {
    const res = await fetch(`/api/documents/${id}/mail-merge`, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let msg = `邮件合并失败 (${res.status})`;
      try {
        const j = await res.json();
        if (j?.detail) msg = j.detail;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    return await res.blob();
  },

  // 只读安全分享（支持密码、提取码、限次、禁导出与水印）
  createShare: (target_type, target_id, expire_hours = 168, password = "", watermark_text = "", opts = {}) =>
    request("/api/shares", {
      method: "POST",
      body: JSON.stringify({
        target_type,
        target_id,
        expire_hours,
        password,
        watermark_text,
        passcode: opts.passcode || "",
        allow_export: opts.allow_export !== undefined ? !!opts.allow_export : true,
        max_views: Number(opts.max_views || 0),
      }),
    }),
  inspectShare: (token, passcode = "") =>
    request(`/api/shares/${encodeURIComponent(token)}${passcode ? `?passcode=${encodeURIComponent(passcode)}` : ""}`),
  verifyShare: (token, password = "", passcode = "") =>
    request(`/api/shares/${encodeURIComponent(token)}/verify`, {
      method: "POST",
      body: JSON.stringify({ password, passcode }),
    }),

  // 智能生成、可视化 SQL 与 AI 辅助
  smartReport: (dataset_code, title = "", style = "summary", dataset_codes = []) =>
    request("/api/smart/report", { method: "POST", body: JSON.stringify({ dataset_code, title, style, dataset_codes }) }),
  smartDashboard: (dataset_code, title = "", style = "overview", dataset_codes = []) =>
    request("/api/smart/dashboard", { method: "POST", body: JSON.stringify({ dataset_code, title, style, dataset_codes }) }),
  smartDocument: (dataset_code, title = "", style = "report", dataset_codes = []) =>
    request("/api/smart/document", { method: "POST", body: JSON.stringify({ dataset_code, title, style, dataset_codes }) }),
  smartSuite: (dataset_codes, title = "", scenario = "business") =>
    request("/api/smart/suite", { method: "POST", body: JSON.stringify({ dataset_codes, title, scenario }) }),
  buildVisualSql: (spec) => request("/api/smart/sql", { method: "POST", body: JSON.stringify(spec) }),
  aiSql: (prompt, datasource_id = null) =>
    request("/api/smart/ai-sql", { method: "POST", body: JSON.stringify({ prompt, datasource_id }) }),

  // 版本历史与一键回滚 + 结构化差异对比 (Visual Diff)
  listVersions: (targetType, targetId) => request(`/api/versions/${targetType}/${targetId}`),
  getVersionDetail: (versionId) => request(`/api/versions/detail/${versionId}`),
  restoreVersion: (versionId) => request(`/api/versions/${versionId}/restore`, { method: "POST" }),
  getVersionDiff: (targetType, fromVersionId, toVersionId = null) =>
    request(
      `/api/versions/diff?target_type=${encodeURIComponent(targetType)}&from_version_id=${fromVersionId}${
        toVersionId ? `&to_version_id=${toVersionId}` : ""
      }`
    ),

  // v16.0 企业级能力：SSRF / SSO / 附件上传 / 省市区级联 / 集群状态 / MCP
  getSsrfPolicy: () => request("/api/security/ssrf"),
  saveSsrfPolicy: (data) => request("/api/security/ssrf", { method: "PUT", body: JSON.stringify(data) }),
  testSsrfUrl: (url) => request("/api/security/ssrf/test", { method: "POST", body: JSON.stringify({ url }) }),
  listSsoProviders: () => request("/api/sso/providers"),
  listPublicSso: () => request("/api/sso/public"),
  saveSsoProvider: (data) => request("/api/sso/providers", { method: "POST", body: JSON.stringify(data) }),
  deleteSsoProvider: (pid) => request(`/api/sso/providers/${pid}`, { method: "DELETE" }),
  getSsoAuthorize: (pid, redirectUri = "") =>
    request(`/api/sso/authorize/${pid}${redirectUri ? `?redirect_uri=${encodeURIComponent(redirectUri)}` : ""}`),
  exchangeSsoCallback: (pid, data) => request(`/api/sso/callback/${pid}`, { method: "POST", body: JSON.stringify(data) }),
  uploadAttachment: (data) => request("/api/uploads", { method: "POST", body: JSON.stringify(data) }),
  getGeoRegions: () => request("/api/geo/regions"),
  getClusterStatus: () => request("/api/system/cluster-status"),
  getMcpInfo: () => request("/api/mcp/info"),
  submitWritebackApproval: (data) => request("/api/writeback/submissions", { method: "POST", body: JSON.stringify(data) }),
  listWritebackSubmissions: (status = "") =>
    request(`/api/writeback/submissions${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  reviewWritebackSubmission: (subId, data) =>
    request(`/api/writeback/submissions/${subId}/review`, { method: "POST", body: JSON.stringify(data) }),

  // Web 数据填报写回（支持多源、API 处理器与字段校验）
  submitWriteback: (table, pk_field, changes = [], inserts = [], deletes = [], extra = {}) =>
    request("/api/writeback", { method: "POST", body: JSON.stringify({ table, pk_field, changes, inserts, deletes, ...extra }) }),
  getReportParamOptions: (reportId, params = {}, config = null) =>
    request(`/api/reports/${reportId}/param-options`, { method: "POST", body: JSON.stringify({ params, config }) }),

  // 企业数据门户
  listPortals: () => request("/api/portals"),
  getPortal: (id) => request(`/api/portals/${id}`),
  createPortal: (data) => request("/api/portals", { method: "POST", body: JSON.stringify(data) }),
  updatePortal: (id, data) => request(`/api/portals/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deletePortal: (id) => request(`/api/portals/${id}`, { method: "DELETE" }),

  // 离线 GeoJSON 地图
  listGeoMaps: () => request("/api/geo-maps"),
  getGeoMap: (code) => request(`/api/geo-maps/${encodeURIComponent(code)}`),
  saveGeoMap: (data) => request("/api/geo-maps", { method: "POST", body: JSON.stringify(data) }),
  deleteGeoMap: (code) => request(`/api/geo-maps/${encodeURIComponent(code)}`, { method: "DELETE" }),

  // v19.0 Protomaps (.pmtiles) 离线地图包
  listPmtiles: () => request("/api/pmtiles"),
  uploadPmtiles: async (file) => {
    const res = await fetch(`/api/pmtiles/upload?filename=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/octet-stream" }),
      body: file,
    });
    if (!res.ok) {
      let msg = `上传失败 (${res.status})`;
      try { const j = await res.json(); msg = j.detail || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res.json();
  },
  deletePmtiles: (filename) => request(`/api/pmtiles/${encodeURIComponent(filename)}`, { method: "DELETE" }),

  // 行业模板中心
  listTemplateGallery: () => request("/api/templates/gallery"),
  installGalleryTemplate: (key, title = "", dataset_code = "", scene_code = "general") =>
    request(`/api/templates/gallery/${encodeURIComponent(key)}/install`, {
      method: "POST",
      body: JSON.stringify({ title, dataset_code, scene_code }),
    }),

  // 一级业务场景与模板归属管理
  listScenes: () => request("/api/scenes"),
  createScene: (data) => request("/api/scenes", { method: "POST", body: JSON.stringify(data) }),
  updateScene: (sceneId, data) => request(`/api/scenes/${sceneId}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteScene: (sceneId) => request(`/api/scenes/${sceneId}`, { method: "DELETE" }),
  moveAssetScene: (assetType, assetId, scene_code) =>
    request(`/api/assets/${encodeURIComponent(assetType)}/${assetId}/scene`, {
      method: "PATCH",
      body: JSON.stringify({ scene_code }),
    }),

  // 自定义 PDF/文档字体管理
  listFonts: () => request("/api/fonts"),
  async uploadFont(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    return request("/api/fonts/upload", {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_base64: btoa(chunks.join("")) }),
    });
  },
  deleteFont: (filename) => request(`/api/fonts/${encodeURIComponent(filename)}`, { method: "DELETE" }),

  // AI 一句话生成三端模板
  aiGenerateTemplate: (prompt, target_type = "auto") =>
    request("/api/smart/ai-generate", { method: "POST", body: JSON.stringify({ prompt, target_type }) }),

  // 主子表填报、Excel 批导填报、回收站、审计日志与静默打印票据
  submitMasterDetailWriteback: (payload) =>
    request("/api/writeback/master-detail", { method: "POST", body: JSON.stringify(payload) }),
  async fillImportExcel(reportId, file, editable_fields = [], pk_field = "id") {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    return request(`/api/reports/${reportId}/fill-import-excel`, {
      method: "POST",
      body: JSON.stringify({ filename: file.name, content_base64: btoa(chunks.join("")), editable_fields, pk_field }),
    });
  },
  listRecycleBin: () => request("/api/recycle-bin"),
  restoreRecycleItem: (targetType, targetId) =>
    request(`/api/recycle-bin/${encodeURIComponent(targetType)}/${targetId}/restore`, { method: "POST" }),
  purgeRecycleItem: (targetType, targetId) =>
    request(`/api/recycle-bin/${encodeURIComponent(targetType)}/${targetId}`, { method: "DELETE" }),
  emptyRecycleBin: () => request("/api/recycle-bin", { method: "DELETE" }),
  listAuditLogs: (limit = 80, keyword = "") =>
    request(`/api/audit-logs?limit=${limit}${keyword ? `&keyword=${encodeURIComponent(keyword)}` : ""}`),
  createPrintTicket: (target_type, target_id, params = {}) =>
    request("/api/print/ticket", { method: "POST", body: JSON.stringify({ target_type, target_id, params }) }),

  // 服务器多级文件树浏览与模板导出保存
  listFsRoots: () => request("/api/fs/roots"),
  listFsTree: (path = "", ext = "", dirsOnly = false) =>
    request(`/api/fs/tree?path=${encodeURIComponent(path)}&ext=${encodeURIComponent(ext)}&dirs_only=${dirsOnly ? "true" : "false"}`),
  createFsDir: (parent, name) =>
    request("/api/fs/mkdir", { method: "POST", body: JSON.stringify({ parent, name }) }),
  saveJsonFile: (data) =>
    request("/api/fs/save-json", { method: "POST", body: JSON.stringify(data) }),
  readLocalImageBase64: (path) =>
    request("/api/fs/read-image-base64", { method: "POST", body: JSON.stringify({ path }) }),
  health: () => request("/api/health"),

  // 报表 Excel (.xls/.xlsx) 选 Sheet 模板预检与高保真导入
  inspectReportExcelTemplate: (filename, content_base64) =>
    request("/api/reports/excel-template/inspect", {
      method: "POST",
      body: JSON.stringify({ filename, content_base64 }),
    }),
  importReportExcelTemplate: (data) =>
    request("/api/reports/excel-template/import", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  // 定时调度与告警
  listJobs: () => request("/api/jobs"),
  createJob: (data) => request("/api/jobs", { method: "POST", body: JSON.stringify(data) }),
  updateJob: (id, data) => request(`/api/jobs/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteJob: (id) => request(`/api/jobs/${id}`, { method: "DELETE" }),
  runJobNow: (id) => request(`/api/jobs/${id}/run`, { method: "POST" }),
  listJobRuns: () => request("/api/jobs/runs"),

  // 系统诊断、备份与可选 RBAC
  diagnostics: () => request("/api/system/diagnostics"),
  authMe: () => request("/api/auth/me"),
  login: (username, password) => request("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => request("/api/auth/logout", { method: "POST" }),
  refreshToken: () => request("/api/auth/refresh", { method: "POST" }),
  issueEmbedTicket: (data) => request("/api/auth/embed-ticket", { method: "POST", body: JSON.stringify(data || {}) }),
  exchangeEmbedTicket: (ticket) => request("/api/auth/embed-ticket/exchange", { method: "POST", body: JSON.stringify({ ticket }) }),
  getSecurityStatus: () => request("/api/security/status"),
  listAcls: (resourceType = "", resourceId = 0) => {
    const qs = new URLSearchParams();
    if (resourceType) qs.set("resource_type", resourceType);
    if (resourceId) qs.set("resource_id", String(resourceId));
    return request(`/api/security/acls${qs.toString() ? `?${qs}` : ""}`);
  },
  createAcl: (data) => request("/api/security/acls", { method: "POST", body: JSON.stringify(data) }),
  deleteAcl: (id) => request(`/api/security/acls/${id}`, { method: "DELETE" }),
  listRlsRules: (datasetCode = "") =>
    request(`/api/security/rls${datasetCode ? `?dataset_code=${encodeURIComponent(datasetCode)}` : ""}`),
  createRlsRule: (data) => request("/api/security/rls", { method: "POST", body: JSON.stringify(data) }),
  deleteRlsRule: (id) => request(`/api/security/rls/${id}`, { method: "DELETE" }),
  chat2bi: (question, datasetCode = null, limit = 500) =>
    request("/api/ai/chat2bi", { method: "POST", body: JSON.stringify({ question, dataset_code: datasetCode || null, limit }) }),
  pinChat2bi: (data) =>
    request("/api/ai/chat2bi/pin", { method: "POST", body: JSON.stringify(data) }),
  getAiConfig: () => request("/api/ai/config"),
  saveAiConfig: (data) => request("/api/ai/config", { method: "PUT", body: JSON.stringify(data) }),
  testAiConfig: (data = null) => request("/api/ai/config/test", { method: "POST", body: data ? JSON.stringify(data) : undefined }),
  aiFromScreenshot: (data) => request("/api/ai/from-screenshot", { method: "POST", body: JSON.stringify(data) }),
  previewPhotoDeconstruct: (data) => request("/api/ai/deconstruct-preview", { method: "POST", body: JSON.stringify(data) }),
  aiDeconstructScreen: (data) => request("/api/ai/deconstruct-screen", { method: "POST", body: JSON.stringify(data) }),
  aiRefine: (data) => request("/api/ai/refine", { method: "POST", body: JSON.stringify(data) }),
  aiAutoTable: (data) => request("/api/ai/auto-table", { method: "POST", body: JSON.stringify(data) }),
  aiDocAnalyze: (data) => request("/api/ai/doc-analyze", { method: "POST", body: JSON.stringify(data) }),
  aiHarnessStatus: () => request("/api/ai/harness/status"),
  aiHarnessApprove: (data) => request("/api/ai/harness/approve", { method: "POST", body: JSON.stringify(data) }),
  aiHarnessSteer: (data) => request("/api/ai/harness/steer", { method: "POST", body: JSON.stringify(data) }),
  aiHarnessCancel: (data) => request("/api/ai/harness/cancel", { method: "POST", body: JSON.stringify(data) }),
  aiHarnessHistory: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    });
    return request(`/api/ai/harness/history${qs.toString() ? `?${qs.toString()}` : ""}`);
  },
  aiHarnessDeleteHistory: (reqId, clientId = "") =>
    request(
      `/api/ai/harness/history/${encodeURIComponent(reqId)}${clientId ? `?client_id=${encodeURIComponent(clientId)}` : ""}`,
      { method: "DELETE" },
    ),
  aiHarnessClearHistory: (clientId = "") =>
    request(
      `/api/ai/harness/history${clientId ? `?client_id=${encodeURIComponent(clientId)}` : ""}`,
      { method: "DELETE" },
    ),
  aiHarnessClearSession: (sid, clientId = "") =>
    request(
      `/api/ai/harness/session/${encodeURIComponent(sid)}${clientId ? `?client_id=${encodeURIComponent(clientId)}` : ""}`,
      { method: "DELETE" },
    ),
  aiCopilot: (data) => request("/api/ai/copilot", { method: "POST", body: JSON.stringify(data) }),
  async aiCopilotStream(
    data,
    { onAck, onStatus, onReasoning, onToolStart, onToolResult, onApproval, onSteerApplied, onDelta, signal } = {},
  ) {
    try {
      const headers = buildAuthHeaders({ "Content-Type": "application/json" });
      if (data?.client_id) headers["X-Client-Id"] = String(data.client_id);
      const res = await fetch("/api/ai/copilot/stream", {
        method: "POST",
        headers,
        body: JSON.stringify(data),
        signal,
      });
      if (!res.ok || !res.body) {
        return await request("/api/ai/copilot", { method: "POST", body: JSON.stringify(data) });
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let finalPayload = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() || "";
        for (const frame of frames) {
          let ev = "message";
          let dataLine = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) ev = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          let obj = null;
          try { obj = JSON.parse(dataLine); } catch { continue; }
          if (ev === "ack" && onAck) onAck(obj);
          else if (ev === "status" && onStatus) onStatus(obj);
          else if (ev === "reasoning" && onReasoning) onReasoning(obj.text || "");
          else if (ev === "tool_start" && onToolStart) onToolStart(obj);
          else if (ev === "tool_result" && onToolResult) onToolResult(obj);
          else if (ev === "approval_required" && onApproval) onApproval(obj);
          else if (ev === "steer_applied" && onSteerApplied) onSteerApplied(obj);
          else if (ev === "delta" && onDelta) onDelta(obj.text || "");
          else if (ev === "done") finalPayload = obj;
          else if (ev === "error") throw new Error(obj.error || "AI 执行失败");
        }
      }
      if (finalPayload) return finalPayload;
      return await request("/api/ai/copilot", { method: "POST", body: JSON.stringify(data) });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      if (err && /AI 执行失败/.test(String(err.message || ""))) throw err;
      return await request("/api/ai/copilot", { method: "POST", body: JSON.stringify(data) });
    }
  },
  listUsers: () => request("/api/users"),
  createUser: (data) => request("/api/users", { method: "POST", body: JSON.stringify(data) }),
  deleteUser: (id) => request(`/api/users/${id}`, { method: "DELETE" }),

  // v14.0：收藏置顶、常用查询方案书签、写回历史撤销、批量拆出 ZIP、SMTP 测试与 .rpkg 跨环境迁移
  toggleFavorite: (targetType, targetId) =>
    request(`/api/favorites/${encodeURIComponent(targetType)}/${targetId}`, { method: "POST" }),
  listQueryPresets: (targetType, targetId) =>
    request(`/api/query-presets?target_type=${encodeURIComponent(targetType)}&target_id=${targetId}`),
  createQueryPreset: (data) =>
    request("/api/query-presets", { method: "POST", body: JSON.stringify(data) }),
  deleteQueryPreset: (id) =>
    request(`/api/query-presets/${id}`, { method: "DELETE" }),
  listWritebackHistory: (tableName = "", limit = 30) =>
    request(`/api/writeback/history?limit=${limit}${tableName ? `&table_name=${encodeURIComponent(tableName)}` : ""}`),
  rollbackWritebackBatch: (batchId, datasourceId = null) =>
    request(`/api/writeback/rollback/${encodeURIComponent(batchId)}${datasourceId ? `?datasource_id=${datasourceId}` : ""}`, {
      method: "POST",
    }),
  async downloadBatchSplitZip(targetType, id, payload, fallbackName = "batch_export.zip") {
    const endpoint = targetType === "document" ? `/api/documents/${id}/batch-export` : `/api/reports/${id}/batch-export`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let msg = `批量拆分导出失败 (${res.status})`;
      try { const j = await res.json(); if (j?.detail) msg = j.detail; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
  testSmtp: (to_addrs) =>
    request("/api/ops/test-smtp", { method: "POST", body: JSON.stringify({ to_addrs }) }),
  evalPythonFormula: (payload) =>
    request("/api/reports/eval-python-formula", { method: "POST", body: JSON.stringify(payload) }),
  aiGenPyFormula: (payload) =>
    request("/api/ai/gen-py-formula", { method: "POST", body: JSON.stringify(payload) }),
  // v18.0 Qt Signal-Slot 受控动作引擎 API
  listActionCommands: (onlyEnabled = false) =>
    request(`/api/actions/commands${onlyEnabled ? "?only_enabled=true" : ""}`),
  createActionCommand: (data) =>
    request("/api/actions/commands", { method: "POST", body: JSON.stringify(data) }),
  updateActionCommand: (id, data) =>
    request(`/api/actions/commands/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteActionCommand: (id) =>
    request(`/api/actions/commands/${id}`, { method: "DELETE" }),
  execActionCommand: (data) =>
    request("/api/actions/exec-command", { method: "POST", body: JSON.stringify(data) }),
  listActionJobs: (limit = 40) =>
    request(`/api/actions/jobs?limit=${limit}`),

  // v20.0 时序数据库高频采集（TDengine / InfluxDB / ClickHouse）
  tsdbOverview: () => request("/api/tsdb/overview"),
  listTsdbJobs: () => request("/api/tsdb/jobs"),
  createTsdbJob: (data) => request("/api/tsdb/jobs", { method: "POST", body: JSON.stringify(data) }),
  updateTsdbJob: (id, data) => request(`/api/tsdb/jobs/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTsdbJob: (id) => request(`/api/tsdb/jobs/${id}`, { method: "DELETE" }),
  startTsdbJob: (id) => request(`/api/tsdb/jobs/${id}/start`, { method: "POST" }),
  stopTsdbJob: (id) => request(`/api/tsdb/jobs/${id}/stop`, { method: "POST" }),
  pullTsdbJob: (id, simulatePoints = 0) =>
    request(`/api/tsdb/jobs/${id}/pull`, { method: "POST", body: JSON.stringify({ simulate_points: simulatePoints }) }),
  ingestTsdbPoints: (jobCode, data) =>
    request(`/api/tsdb/jobs/${encodeURIComponent(jobCode)}/ingest`, { method: "POST", body: JSON.stringify(data) }),
  queryTsdbSamples: (jobCode, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/tsdb/jobs/${encodeURIComponent(jobCode)}/samples${qs ? `?${qs}` : ""}`);
  },
  materializeTsdbDataset: (id, mode = "pivot") =>
    request(`/api/tsdb/jobs/${id}/materialize?mode=${encodeURIComponent(mode)}`, { method: "POST" }),
  buildTsdbQuery: (data) => request("/api/tsdb/build-query", { method: "POST", body: JSON.stringify(data) }),

  // v20.0 自然语言取数与辅助建模草稿
  nlQuery: (data) => request("/api/nl/query", { method: "POST", body: JSON.stringify(data) }),
  nlDraft: (data) => request("/api/nl/draft", { method: "POST", body: JSON.stringify(data) }),

  // v20.0 边缘站区断网缓存与定时同步
  edgeSyncOverview: () => request("/api/edge-sync/overview"),
  listEdgeNodes: () => request("/api/edge-sync/nodes"),
  createEdgeNode: (data) => request("/api/edge-sync/nodes", { method: "POST", body: JSON.stringify(data) }),
  updateEdgeNode: (code, data) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteEdgeNode: (code) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}`, { method: "DELETE" }),
  setEdgeNetworkMode: (code, networkMode) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}/network`, {
      method: "POST",
      body: JSON.stringify({ network_mode: networkMode }),
    }),
  enqueueEdgeBatch: (code, items) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}/enqueue`, {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  syncEdgeNodeNow: (code) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}/sync`, { method: "POST" }),
  pullEdgeTemplates: (code) =>
    request(`/api/edge-sync/nodes/${encodeURIComponent(code)}/pull-templates`, { method: "POST" }),
  listEdgeOutbox: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/edge-sync/outbox${qs ? `?${qs}` : ""}`);
  },
  listEdgeLogs: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/edge-sync/logs${qs ? `?${qs}` : ""}`);
  },
  listEdgeHqRecords: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/edge-sync/hq-records${qs ? `?${qs}` : ""}`);
  },
  getActionJob: (jobUid) =>
    request(`/api/actions/jobs/${encodeURIComponent(jobUid)}`),
  execDbMutate: (data) =>
    request("/api/actions/db-mutate", { method: "POST", body: JSON.stringify(data) }),
  sendWebMessage: (data) =>
    request("/api/actions/web-message", { method: "POST", body: JSON.stringify(data) }),
  getDatasetWritebackMeta: (datasetCode, tableOverride = "", pkOverride = "") => {
    const qs = new URLSearchParams({ dataset_code: datasetCode || "" });
    if (tableOverride) qs.set("table_override", tableOverride);
    if (pkOverride) qs.set("pk_override", pkOverride);
    return request(`/api/actions/dataset-writeback-meta?${qs.toString()}`);
  },
  execDatasetWriteback: (data) =>
    request("/api/actions/dataset-writeback", { method: "POST", body: JSON.stringify(data) }),
  listWritebackAudits: (limit = 50) =>
    request(`/api/actions/writeback-audit?limit=${limit}`),
  rollbackWriteback: (batchId, datasourceId = null) =>
    request("/api/actions/writeback-rollback", {
      method: "POST",
      body: JSON.stringify({ batch_id: batchId, datasource_id: datasourceId || null }),
    }),
  listWritebackApprovals: (status = "", limit = 50) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (status) qs.set("status", status);
    return request(`/api/actions/writeback-approvals?${qs.toString()}`);
  },
  reviewWritebackApproval: (approvalUid, approve = true, reviewNote = "") =>
    request(`/api/actions/writeback-approvals/${encodeURIComponent(approvalUid)}/review`, {
      method: "POST",
      body: JSON.stringify({ approve: Boolean(approve), review_note: reviewNote }),
    }),
  callReportPy: (data) =>
    request("/api/actions/call-report-py", { method: "POST", body: JSON.stringify(data) }),
  aiGenInteractions: (data) =>
    request("/api/ai/gen-interactions", { method: "POST", body: JSON.stringify(data) }),
  listShares: () => request("/api/shares"),
  revokeShare: (token) => request(`/api/shares/${encodeURIComponent(token)}`, { method: "DELETE" }),
  async exportPackage(payload = {}, fallbackName = "report_bundle.rpkg.zip") {
    const res = await fetch("/api/packages/export", {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`迁移包导出失败 (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fallbackName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
  async inspectPackage(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    return request("/api/packages/inspect", {
      method: "POST",
      body: JSON.stringify({ content_base64: btoa(chunks.join("")) }),
    });
  },
  async importPackage(file, overwrite = false, datasource_id = null, opts = {}) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    return request("/api/packages/import", {
      method: "POST",
      body: JSON.stringify({
        content_base64: btoa(chunks.join("")),
        overwrite: !!overwrite,
        import_datasources: opts.import_datasources !== false,
        import_api_configs: opts.import_api_configs !== false,
        ...(datasource_id ? { datasource_id: Number(datasource_id) } : {}),
      }),
    });
  },
};

/**
 * 统一「插入本地图片（转 Base64 保存）/ 网络图片 / 外部网页」资源选择弹窗（文档与报表共用）。
 * 支持：1) 系统文件对话框选本地图 / 拖拽图片；2) 浏览本机磁盘目录或直接填路径读取转 Base64；3) 网络 URL；4) 外部网页 iframe。
 */
export function openExternalResourceModal(opts = {}) {
  const {
    title = "插入图片 / 外部资源",
    allowIframe = true,
    allowLayout = false,
    defaultLayout = "inline",
    allowClear = false,
    onConfirm,
    onClear,
  } = opts;

  document.getElementById("thExtResModal")?.remove();
  const mask = document.createElement("div");
  mask.id = "thExtResModal";
  mask.className = "modal-backdrop open";
  mask.innerHTML = `
    <div class="modal-card" style="width:650px;max-width:95vw;">
      <div class="modal-head">
        <h3>${title}</h3>
        <button type="button" class="btn btn-xs btn-ghost" id="erClose" title="关闭">✕</button>
      </div>
      <div class="modal-body">
        <div class="er-tabs">
          <button type="button" class="er-tab-btn active" data-er-tab="local">本机图片</button>
          <button type="button" class="er-tab-btn" data-er-tab="url">网络 URL</button>
          ${allowIframe ? `<button type="button" class="er-tab-btn" data-er-tab="iframe">外部网页</button>` : ""}
        </div>

        <!-- 页签 1：本机目录浏览 + 系统文件选择 + 拖拽转 Base64 -->
        <div data-er-pane="local">
          <div class="er-path-bar">
            <input class="ctrl-input mono" id="erPathInp" placeholder="本机图片路径（如 D:\\images\\logo.png）" />
            <button type="button" class="btn" id="erLoadPathBtn">读取</button>
            <button type="button" class="btn btn-primary" id="erPickFileBtn">选择文件</button>
            <input type="file" id="erFileInput" accept="image/*" style="display:none;" />
          </div>
          <div class="er-local-grid">
            <div class="er-fs-panel">
              <div class="er-fs-head">
                <button type="button" class="btn btn-xs" id="erFsUp" title="上一级">↑</button>
                <span class="mono er-fs-path" id="erFsCurPath">本机磁盘</span>
              </div>
              <div id="erFsList" class="er-fs-list"></div>
            </div>
            <div id="erDropZone" class="er-preview-box" title="点击选择文件或拖放图片到此">
              <div class="er-preview-placeholder">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2"/>
                  <circle cx="8.5" cy="8.5" r="1.5"/>
                  <path d="M21 15l-5-5L5 21"/>
                </svg>
                <span>点击或拖放图片到此</span>
              </div>
            </div>
          </div>
          <div id="erMetaLine" class="mono er-meta-line"></div>
        </div>

        <!-- 页签 2：网络图片 URL -->
        <div data-er-pane="url" style="display:none;">
          <div class="er-path-bar">
            <input class="ctrl-input mono" id="erUrlInp" placeholder="https://example.com/chart.png" />
            <button type="button" class="btn" id="erUrlPrevBtn">预览</button>
          </div>
          <div id="erUrlPreview" class="er-preview-box" style="height:210px;cursor:default;">
            <span style="color:var(--text-tertiary);font-size:12px;">—</span>
          </div>
        </div>

        <!-- 页签 3：外部网页 iframe -->
        ${allowIframe ? `
        <div data-er-pane="iframe" style="display:none;">
          <div class="prop-grid" style="gap:8px;">
            <label>网页地址</label>
            <input class="ctrl-input mono" id="erIframeUrl" placeholder="https://..." style="height:28px;" />
            <label>显示高度 (px)</label>
            <input type="number" class="ctrl-input mono" id="erIframeH" value="320" min="120" max="900" style="height:28px;" />
          </div>
        </div>` : ""}
      </div>
      <div class="modal-foot er-foot">
        <div class="er-foot-left">
          <input class="ctrl-input" id="erTitleInp" placeholder="名称 / 图注（可选）" />
          ${allowLayout ? `
          <select class="ctrl-select" id="erLayoutSel">
            <option value="inline" ${defaultLayout === "inline" ? "selected" : ""}>嵌入单元格</option>
            <option value="float_front" ${defaultLayout === "float_front" ? "selected" : ""}>浮于上方</option>
            <option value="float_back" ${defaultLayout === "float_back" ? "selected" : ""}>沉于下方</option>
          </select>` : ""}
        </div>
        <div class="er-foot-right">
          ${allowClear ? `<button type="button" class="btn btn-ghost" id="erClearBtn" style="color:var(--danger);">清除</button>` : ""}
          <button type="button" class="btn" id="erCancel">取消</button>
          <button type="button" class="btn btn-primary" id="erOk">确认插入</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(mask);

  let activeTab = "local";
  let curDir = "";
  let pickedLocal = null; // { dataUrl, filename, width, height, sizeBytes }

  const close = () => mask.remove();
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  mask.querySelector("#erClose").onclick = close;
  mask.querySelector("#erCancel").onclick = close;
  mask.querySelector("#erClearBtn")?.addEventListener("click", () => {
    close();
    if (onClear) onClear();
  });

  mask.querySelectorAll("[data-er-tab]").forEach((btn) => {
    btn.onclick = () => {
      activeTab = btn.dataset.erTab;
      mask.querySelectorAll("[data-er-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      mask.querySelectorAll("[data-er-pane]").forEach((p) => { p.style.display = p.dataset.erPane === activeTab ? "" : "none"; });
    };
  });

  const setLocalPreview = (obj) => {
    pickedLocal = obj;
    const dz = mask.querySelector("#erDropZone");
    dz.innerHTML = `<img src="${obj.dataUrl}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;display:block;" />`;
    const kb = obj.sizeBytes ? `${(obj.sizeBytes / 1024).toFixed(1)} KB` : "";
    const dim = obj.width && obj.height ? `${obj.width}×${obj.height}` : "";
    mask.querySelector("#erMetaLine").textContent = [obj.filename, dim, kb, "Base64 就绪"].filter(Boolean).join(" · ");
    const tInp = mask.querySelector("#erTitleInp");
    if (tInp && !tInp.value.trim() && obj.filename) tInp.value = obj.filename.replace(/\.[^.]+$/, "");
  };

  const readFileObj = (file) => {
    if (!file || !file.type.startsWith("image/")) {
      showToast("请选择有效的图片文件", "info");
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const rawUrl = String(reader.result || "");
      let finalUrl = rawUrl;
      if (rawUrl.startsWith("data:image/") && rawUrl.includes(";base64,")) {
        try {
          const up = await api.uploadAttachment({
            filename: file.name || `img_${Date.now().toString(36)}.png`,
            content_type: file.type || "image/png",
            content_base64: rawUrl,
          });
          if (up && typeof up.url === "string" && up.url.startsWith("/api/uploads/")) {
            finalUrl = up.url;
          }
        } catch { /* 离线降级保留原 dataUrl */ }
      }
      const img = new Image();
      img.onload = () => setLocalPreview({ dataUrl: finalUrl, filename: file.name, width: img.naturalWidth, height: img.naturalHeight, sizeBytes: file.size });
      img.onerror = () => setLocalPreview({ dataUrl: finalUrl, filename: file.name, width: 0, height: 0, sizeBytes: file.size });
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  };

  const fInp = mask.querySelector("#erFileInput");
  mask.querySelector("#erPickFileBtn").onclick = () => fInp.click();
  fInp.onchange = () => { if (fInp.files?.[0]) readFileObj(fInp.files[0]); fInp.value = ""; };

  const dz = mask.querySelector("#erDropZone");
  dz.onclick = () => fInp.click();
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("is-dragover"); };
  dz.ondragleave = () => dz.classList.remove("is-dragover");
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove("is-dragover");
    if (e.dataTransfer?.files?.[0]) readFileObj(e.dataTransfer.files[0]);
  };

  const loadLocalPath = async (p) => {
    const clean = String(p || "").trim();
    if (!clean) return;
    try {
      const res = await api.readLocalImageBase64(clean);
      mask.querySelector("#erPathInp").value = res.path || clean;
      setLocalPreview(res);
    } catch (err) {
      showToast(err.message || "读取图片失败", "danger");
    }
  };
  mask.querySelector("#erLoadPathBtn").onclick = () => loadLocalPath(mask.querySelector("#erPathInp").value);
  mask.querySelector("#erPathInp").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); loadLocalPath(e.target.value); }
  });

  // 浏览本机目录树（复用 /api/fs/roots 与 /api/fs/tree，采用统一矢量图标与高对比度选中态）
  const IMG_EXTS = ".png,.jpg,.jpeg,.gif,.webp,.bmp,.svg";
  const dirSvg = `<svg class="er-fs-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;
  const imgSvg = `<svg class="er-fs-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>`;
  const renderFsDir = async (dirPath = "") => {
    const listEl = mask.querySelector("#erFsList");
    const curLbl = mask.querySelector("#erFsCurPath");
    listEl.innerHTML = `<div style="padding:10px;color:var(--text-tertiary);font-size:12px;">加载中...</div>`;
    try {
      if (!dirPath) {
        const roots = await api.listFsRoots();
        curDir = "";
        curLbl.textContent = "本机磁盘 / 快捷位置";
        listEl.innerHTML = (roots || [])
          .map((rt) => `<button type="button" class="er-fs-row is-dir" data-fs-dir="${String(rt.path).replace(/"/g, "&quot;")}"><span class="er-fs-row-main">${dirSvg}<span class="er-fs-row-name">${String(rt.label || rt.path).replace(/</g, "&lt;")}</span></span></button>`)
          .join("");
      } else {
        const tree = await api.listFsTree(dirPath, IMG_EXTS, false);
        curDir = tree.path || dirPath;
        curLbl.textContent = curDir;
        curLbl.title = curDir;
        const entries = Array.isArray(tree.entries) ? tree.entries : [];
        const rawDirs = Array.isArray(tree.dirs) ? tree.dirs : entries.filter((x) => x.type === "dir");
        const rawFiles = Array.isArray(tree.files) ? tree.files : entries.filter((x) => x.type === "file");
        const dirs = rawDirs.map((d) => `<button type="button" class="er-fs-row is-dir" data-fs-dir="${String(d.path).replace(/"/g, "&quot;")}"><span class="er-fs-row-main">${dirSvg}<span class="er-fs-row-name">${String(d.name).replace(/</g, "&lt;")}</span></span></button>`);
        const files = rawFiles.map((f) => {
          const kb = f.size_kb != null ? Math.max(1, Math.round(Number(f.size_kb))) : Math.max(1, Math.round((f.size || 0) / 1024));
          return `<button type="button" class="er-fs-row is-file" data-fs-file="${String(f.path).replace(/"/g, "&quot;")}"><span class="er-fs-row-main">${imgSvg}<span class="er-fs-row-name">${String(f.name).replace(/</g, "&lt;")}</span></span><span class="mono er-fs-size">${kb}K</span></button>`;
        });
        listEl.innerHTML = [...dirs, ...files].join("") || `<div style="padding:14px;color:var(--text-tertiary);text-align:center;font-size:12px;">—</div>`;
      }
      listEl.querySelectorAll("[data-fs-dir]").forEach((b) => { b.onclick = () => renderFsDir(b.dataset.fsDir); });
      listEl.querySelectorAll("[data-fs-file]").forEach((b) => {
        b.onclick = () => {
          listEl.querySelectorAll(".er-fs-row.active").forEach((n) => n.classList.remove("active"));
          b.classList.add("active");
          loadLocalPath(b.dataset.fsFile);
        };
      });
    } catch (err) {
      listEl.innerHTML = `<div style="padding:8px;color:var(--danger);">${String(err.message || err).replace(/</g, "&lt;")}</div>`;
    }
  };
  mask.querySelector("#erFsUp").onclick = () => {
    if (!curDir) return;
    const norm = curDir.replace(/[\\/]+$/, "");
    const idx = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
    if (idx <= 2) renderFsDir("");
    else renderFsDir(norm.slice(0, idx));
  };
  renderFsDir("");

  mask.querySelector("#erUrlPrevBtn").onclick = () => {
    const u = mask.querySelector("#erUrlInp").value.trim();
    if (!u) return;
    mask.querySelector("#erUrlPreview").innerHTML = `<img src="${u.replace(/"/g, "&quot;")}" alt="" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
  };

  mask.querySelector("#erOk").onclick = () => {
    const titleVal = (mask.querySelector("#erTitleInp").value || "").trim();
    const layoutMode = mask.querySelector("#erLayoutSel")?.value || defaultLayout;
    if (activeTab === "local") {
      if (!pickedLocal?.dataUrl) {
        showToast("请先选择或读取一张本地图片", "info");
        return;
      }
      close();
      onConfirm?.({ kind: "image", url: pickedLocal.dataUrl, title: titleVal || pickedLocal.filename || "本地图片", width: pickedLocal.width, height: pickedLocal.height, layoutMode });
    } else if (activeTab === "url") {
      const u = mask.querySelector("#erUrlInp").value.trim();
      if (!u) { showToast("请输入网络图片 URL", "info"); return; }
      close();
      onConfirm?.({ kind: "image", url: u, title: titleVal || "网络图片", width: 0, height: 0, layoutMode });
    } else if (activeTab === "iframe") {
      const u = mask.querySelector("#erIframeUrl")?.value.trim() || "";
      if (!u) { showToast("请输入外部网页地址", "info"); return; }
      const h = Math.max(120, Number(mask.querySelector("#erIframeH")?.value || 320));
      close();
      onConfirm?.({ kind: "iframe", url: u, title: titleVal || "外部网页", width: 0, height: h, layoutMode });
    }
  };
}

/** 三端设计器通用「快速引表生成数据集」弹窗（选数据源 → 勾表 → 自动注册数据集） */
export async function openQuickImportTableModal({ onCreated }) {
  let sources = [];
  try {
    sources = await api.listDatasources();
  } catch (err) {
    showToast(err.message || "加载数据源失败", "danger");
    return;
  }
  if (!sources.length) {
    showToast("暂无数据源，请先在数据中心新建", "info");
    return;
  }
  document.getElementById("quickImpTblModal")?.remove();
  const mask = document.createElement("div");
  mask.id = "quickImpTblModal";
  mask.className = "modal-backdrop open";
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  mask.innerHTML = `
    <div class="modal-card" style="width:520px;max-width:95vw;">
      <div class="modal-head">
        <h3>从数据源快速引入数据表</h3>
        <button type="button" class="btn btn-xs btn-ghost" id="qiClose">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:8px;">
        <div class="prop-grid" style="grid-template-columns:64px 1fr 64px 100px;gap:6px;align-items:center;">
          <label>数据源</label>
          <select class="ctrl-select" id="qiSrcSel">${sources.map((s) => `<option value="${s.id}">${esc(s.name)} (${esc(s.type)})</option>`).join("")}</select>
          <label>前缀</label>
          <input class="ctrl-input mono" id="qiPrefix" placeholder="可选" />
        </div>
        <div id="qiTblList" style="max-height:240px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;padding:6px;">
          <div style="font-size:12px;color:var(--text-tertiary);">正在读取表结构...</div>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-xs" id="qiCancel">取消</button>
        <button type="button" class="btn btn-xs btn-primary" id="qiOk">生成数据集</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  mask.querySelector("#qiClose").onclick = close;
  mask.querySelector("#qiCancel").onclick = close;

  const listEl = mask.querySelector("#qiTblList");
  const loadTables = async (dsId) => {
    listEl.innerHTML = `<div style="font-size:12px;color:var(--text-tertiary);">读取中...</div>`;
    try {
      const res = await api.datasourceSchema(Number(dsId));
      const tbls = res.tables || [];
      if (!tbls.length) {
        listEl.innerHTML = `<div style="font-size:12px;color:var(--text-tertiary);">—</div>`;
        return;
      }
      listEl.innerHTML = tbls.map((tb, idx) => `
        <label style="display:flex;align-items:center;gap:8px;padding:4px 6px;border-bottom:1px solid var(--border-subtle);cursor:pointer;font-size:12px;">
          <input type="checkbox" class="qi-tbl-chk" value="${esc(tb.name)}" ${idx === 0 ? "checked" : ""} />
          <span class="mono" style="font-weight:600;">${esc(tb.name)}</span>
          <span style="flex:1;font-size:11px;color:var(--text-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${(tb.columns || []).map((c) => c.name).join(", ")}</span>
        </label>`).join("");
    } catch (err) {
      listEl.innerHTML = `<div style="color:var(--danger);font-size:12px;">${esc(err.message)}</div>`;
    }
  };
  const srcSel = mask.querySelector("#qiSrcSel");
  srcSel.onchange = () => loadTables(srcSel.value);
  loadTables(srcSel.value);

  mask.querySelector("#qiOk").onclick = async () => {
    const tables = [...mask.querySelectorAll(".qi-tbl-chk:checked")].map((c) => c.value);
    if (!tables.length) { showToast("请至少选择 1 张表", "info"); return; }
    const prefix = mask.querySelector("#qiPrefix").value.trim();
    try {
      const res = await api.batchCreateDatasets(Number(srcSel.value), tables, prefix, 0);
      showToast(`已生成 ${res.count || tables.length} 个数据集`, "ok");
      close();
      await onCreated?.(res.datasets || []);
    } catch (err) {
      showToast(err.message || "生成失败", "danger");
    }
  };
}

/** 三端模板「一键换源」弹窗（将模板内原数据集引用整体迁移至目标数据集） */
export function openRebindDatasetModal({ targetType, targetId, datasets = [], usedCodes = [], onRebound }) {
  if (!datasets.length) { showToast("暂无可用数据集", "info"); return; }
  document.getElementById("rebindDsModal")?.remove();
  const mask = document.createElement("div");
  mask.id = "rebindDsModal";
  mask.className = "modal-backdrop open";
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const fromList = usedCodes.length ? datasets.filter((d) => usedCodes.includes(d.code)) : datasets;
  const fromOpts = (fromList.length ? fromList : datasets)
    .map((d) => `<option value="${esc(d.code)}">${esc(d.name)} (${esc(d.code)})</option>`)
    .join("");
  const toOpts = datasets.map((d) => `<option value="${esc(d.code)}">${esc(d.name)} (${esc(d.code)})</option>`).join("");
  mask.innerHTML = `
    <div class="modal-card" style="width:420px;max-width:94vw;">
      <div class="modal-head">
        <h3>一键切换模板数据集</h3>
        <button type="button" class="btn btn-xs btn-ghost" id="rbClose">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:8px;">
        <div class="prop-grid" style="grid-template-columns:76px 1fr;gap:8px;align-items:center;">
          <label>原数据集</label><select class="ctrl-select" id="rbFrom">${fromOpts}</select>
          <label>目标数据集</label><select class="ctrl-select" id="rbTo">${toOpts}</select>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-xs" id="rbCancel">取消</button>
        <button type="button" class="btn btn-xs btn-primary" id="rbOk">确认替换</button>
      </div>
    </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
  mask.querySelector("#rbClose").onclick = close;
  mask.querySelector("#rbCancel").onclick = close;
  mask.querySelector("#rbOk").onclick = async () => {
    const fromCode = mask.querySelector("#rbFrom").value;
    const toCode = mask.querySelector("#rbTo").value;
    if (!fromCode || !toCode || fromCode === toCode) {
      showToast("请选择不同的原数据集与目标数据集", "info");
      return;
    }
    try {
      const res = await api.rebindTemplateDataset(targetType, targetId, fromCode, toCode);
      showToast(`已替换 ${res.replaced || 0} 处绑定并生成快照`, "ok");
      close();
      await onRebound?.(res);
    } catch (err) {
      showToast(err.message || "换源失败", "danger");
    }
  };
}

const _ED_SCENE_ICONS = {
  general: "▣",
  power_grid: "⚡",
  microgrid: "☀",
  city_energy: "❖",
  zero_carbon: "✦",
  antarctic_cluster: "❄",
  antarctic_qinling: "▲",
  traffic: "🚄",
  telecom: "📡",
  sports: "🏆",
  entertainment: "🎬",
  hospital: "✚",
  construction: "🏗",
  education: "🎓",
};

const _SCENE_SVG_SPECS = {
  general: { color: "#3B82F6", bg: "rgba(59,130,246,0.12)", path: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>' },
  power_grid: { color: "#F59E0B", bg: "rgba(245,158,11,0.14)", path: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>' },
  microgrid: { color: "#10B981", bg: "rgba(16,185,129,0.14)", path: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1"/>' },
  city_energy: { color: "#0EA5E9", bg: "rgba(14,165,233,0.14)", path: '<path d="M3 21h18M5 21V7l5-3v17M14 21V10l5-2v13M8 10h.01M8 14h.01M17 14h.01"/>' },
  zero_carbon: { color: "#059669", bg: "rgba(5,150,105,0.14)", path: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>' },
  antarctic_cluster: { color: "#06B6D4", bg: "rgba(6,182,212,0.14)", path: '<path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1"/><circle cx="12" cy="12" r="2.5"/>' },
  antarctic_qinling: { color: "#6366F1", bg: "rgba(99,102,241,0.14)", path: '<path d="M3 20l6.5-11 4 6.5 2.5-3.5L21 20H3z"/><path d="M9.5 9l2 3"/>' },
  traffic: { color: "#0284C7", bg: "rgba(2,132,199,0.14)", path: '<rect x="5" y="3" width="14" height="13" rx="3"/><path d="M5 11h14M8 19l-2 2M16 19l2 2M9 14h.01M15 14h.01"/>' },
  telecom: { color: "#8B5CF6", bg: "rgba(139,92,246,0.14)", path: '<path d="M12 12v9M8 21h8M12 12a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/><path d="M8.5 14.5a5 5 0 0 1 0-7M15.5 7.5a5 5 0 0 1 0 7M5.5 17.5a9 9 0 0 1 0-13M18.5 4.5a9 9 0 0 1 0 13"/>' },
  sports: { color: "#E11D48", bg: "rgba(225,29,72,0.14)", path: '<path d="M6 9H4a2 2 0 0 1-2-2V5h4M18 9h2a2 2 0 0 0 2-2V5h-4M6 4h12v6a6 6 0 0 1-12 0V4zM12 16v4M8 20h8"/>' },
  entertainment: { color: "#DB2777", bg: "rgba(219,39,119,0.14)", path: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3V9z"/>' },
  hospital: { color: "#0D9488", bg: "rgba(13,148,136,0.14)", path: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M12 7v10M7 12h10"/>' },
  construction: { color: "#D97706", bg: "rgba(217,119,6,0.14)", path: '<path d="M3 21h18M6 21V5l12 4v12M10 9h.01M10 13h.01M10 17h.01M14 13h.01M14 17h.01"/>' },
  education: { color: "#4F46E5", bg: "rgba(79,70,229,0.14)", path: '<path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5"/>' },
  custom: { color: "#64748B", bg: "rgba(100,116,139,0.14)", path: '<polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"/><path d="M12 22V12M21 7l-9 5-9-5"/>' },
};

/** 返回高质感行业专属彩色矢量 SVG 徽标（自动匹配内置 14 场景及自定义场景关键词） */
export function renderSceneIconSvg(scene) {
  const code = String(scene?.code || "");
  const name = String(scene?.name || "");
  let spec = _SCENE_SVG_SPECS[code];
  if (!spec) {
    if (/交通|出行|轨交|物流/.test(name)) spec = _SCENE_SVG_SPECS.traffic;
    else if (/通信|5G|网络|算网/.test(name)) spec = _SCENE_SVG_SPECS.telecom;
    else if (/体育|赛事|运动/.test(name)) spec = _SCENE_SVG_SPECS.sports;
    else if (/娱乐|影视|文娱|游戏/.test(name)) spec = _SCENE_SVG_SPECS.entertainment;
    else if (/医院|医疗|健康|临床/.test(name)) spec = _SCENE_SVG_SPECS.hospital;
    else if (/建筑|工地|工程|BIM/.test(name)) spec = _SCENE_SVG_SPECS.construction;
    else if (/教育|校园|高校|教学/.test(name)) spec = _SCENE_SVG_SPECS.education;
    else if (/农|林|环保|碳/.test(name)) spec = _SCENE_SVG_SPECS.zero_carbon;
    else if (/电|能|网/.test(name)) spec = _SCENE_SVG_SPECS.power_grid;
    else spec = _SCENE_SVG_SPECS.custom;
  }
  return `<span class="ws-scene-ico-badge" style="color:${spec.color};background:${spec.bg};"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${spec.path}</svg></span>`;
}

/**
 * 渲染编辑器左侧顶部「场景下拉框」及「模板」分页中的两级目录树（1级场景 -> 2级模板）
 */
export function renderEditorSceneControls({
  sceneSelectEl,
  treeEl,
  scenes = [],
  activeScene = "general",
  items = [],
  activeId = null,
  emptyText = "当前场景暂无模板",
  onSceneChange = null,
  onSelectItem = null,
  onCreateItem = null,
  onRenameItem = null,
  onDeleteItem = null,
}) {
  const esc = (s) =>
    String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const iconOf = (sc) => _ED_SCENE_ICONS[sc?.code] || (sc?.icon && sc.icon !== "📁" ? sc.icon : "❖");
  const sceneList = scenes.length
    ? scenes
    : [{ code: "general", name: "通用经营与办公" }];
  const curCode = sceneList.some((s) => s.code === activeScene) ? activeScene : sceneList[0].code;
  const curSceneObj = sceneList.find((s) => s.code === curCode) || sceneList[0];

  const countByScene = (code) =>
    (items || []).filter((it) => (it.scene_code || "general") === code).length;

  if (sceneSelectEl) {
    const optsHtml = sceneList
      .map((s) => `<option value="${esc(s.code)}">${iconOf(s)} ${esc(s.name)} (${countByScene(s.code)})</option>`)
      .join("");
    if (sceneSelectEl.innerHTML !== optsHtml) sceneSelectEl.innerHTML = optsHtml;
    sceneSelectEl.value = curCode;
    sceneSelectEl.onchange = () => {
      const nextCode = sceneSelectEl.value || "general";
      onSceneChange?.(nextCode);
    };
  }

  if (treeEl) {
    const scItems = (items || []).filter((it) => (it.scene_code || "general") === curCode);
    const hasActs = Boolean(onRenameItem || onDeleteItem);
    const rowsHtml = scItems.length
      ? scItems
          .map((it) => {
            const isAct = Number(it.id) === Number(activeId);
            const actsHtml = hasActs
              ? `<span class="ed-tree-tpl-acts">
                   ${onRenameItem ? `<button type="button" class="ed-tree-act-btn" data-ed-rename="${it.id}" title="重命名模板">✎</button>` : ""}
                   ${onDeleteItem ? `<button type="button" class="ed-tree-act-btn danger" data-ed-delete="${it.id}" title="删除模板">✕</button>` : ""}
                 </span>`
              : "";
            return `
              <div class="ed-tree-tpl${isAct ? " active" : ""}" data-ed-tpl-id="${it.id}" title="${esc(it.name)} (${esc(it.code || "")})">
                <span class="ed-tree-tpl-dot"></span>
                <span class="ed-tree-tpl-name">${esc(it.name)}</span>
                ${actsHtml}
              </div>`;
          })
          .join("")
      : `<div class="ed-tree-empty">${esc(emptyText)}</div>`;

    treeEl.innerHTML = `
      <div class="ed-tree-scene" data-ed-scene-toggle="1" title="${esc(curSceneObj.description || curSceneObj.name)}">
        <span class="ed-tree-caret">▾</span>
        ${renderSceneIconSvg(curSceneObj)}
        <span class="ed-tree-scene-name">${esc(curSceneObj.name)}</span>
        <span class="ed-tree-cnt">${scItems.length}</span>
        ${onCreateItem ? `<button type="button" class="ed-tree-add-btn" data-ed-create="1" title="在「${esc(curSceneObj.name)}」下新建模板">+</button>` : ""}
      </div>
      <div class="ed-tree-children">${rowsHtml}</div>
    `;

    const toggleRow = treeEl.querySelector("[data-ed-scene-toggle]");
    const childrenBox = treeEl.querySelector(".ed-tree-children");
    const caret = treeEl.querySelector(".ed-tree-caret");
    toggleRow?.addEventListener("click", (e) => {
      if (e.target.closest("[data-ed-create]")) return;
      const collapsed = childrenBox?.classList.toggle("collapsed");
      if (caret) caret.textContent = collapsed ? "▸" : "▾";
    });
    treeEl.querySelector("[data-ed-create]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      onCreateItem?.(curCode);
    });
    treeEl.querySelectorAll("[data-ed-tpl-id]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-ed-rename]") || e.target.closest("[data-ed-delete]")) return;
        const id = Number(row.dataset.edTplId);
        if (id) onSelectItem?.(id);
      });
    });
    treeEl.querySelectorAll("[data-ed-rename]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const found = scItems.find((x) => Number(x.id) === Number(btn.dataset.edRename));
        if (found) onRenameItem?.(found);
      });
    });
    treeEl.querySelectorAll("[data-ed-delete]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const found = scItems.find((x) => Number(x.id) === Number(btn.dataset.edDelete));
        if (found) onDeleteItem?.(found);
      });
    });
  }
}

/**
 * 解析动态变量表达式（支持 #{ds.field}、#{ds.agg(field)}、#{first(ds.field)}、系统宏与 =RMBUPPER(...)）
 */
export function parseBindExpr(rawExpr) {
  const raw = String(rawExpr || "").trim();
  const sysKeys = new Set(["#{_today}", "#{_now}", "#{_year}", "#{_month}"]);
  if (sysKeys.has(raw)) {
    return { kind: "sys", sysKey: raw, dsCode: "", mode: "list", field: "", rmbUpper: false, raw };
  }
  let inner = raw;
  let rmbUpper = false;
  const rmbM = /^=RMBUPPER\(\s*(#\{[^}]+\})\s*\)$/i.exec(raw);
  if (rmbM) {
    rmbUpper = true;
    inner = rmbM[1].trim();
  }
  let m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(list|group|across|first|sum|avg|max|min|count)\(\s*([a-zA-Z0-9_]*)\s*\)\s*\}$/.exec(inner);
  if (m) {
    return { kind: "dataset", dsCode: m[1], mode: m[2].toLowerCase(), field: m[3] || "", rmbUpper, sysKey: "", raw };
  }
  m = /^#\{\s*(first|sum|avg|max|min|count)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}$/.exec(inner);
  if (m) {
    return { kind: "dataset", dsCode: m[2], mode: m[1].toLowerCase(), field: m[3], rmbUpper, sysKey: "", raw };
  }
  m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\|[^}]+)?\s*\}$/.exec(inner);
  if (m) {
    return { kind: "dataset", dsCode: m[1], mode: "list", field: m[2], rmbUpper, sysKey: "", raw };
  }
  return { kind: "custom", dsCode: "", mode: "list", field: "", rmbUpper: false, sysKey: "", raw };
}

/**
 * 构建按当前业务场景分组的数据集下拉选项 HTML
 */
export function buildDatasetSelectOptionsHtml(datasets = [], selectedCode = "", activeScene = "", allowEmpty = false) {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const list = Array.isArray(datasets) ? datasets : [];
  const optHtml = (d) =>
    `<option value="${esc(d.code)}" ${d.code === selectedCode ? "selected" : ""}>${esc(d.name || d.code)} (${esc(d.code)})</option>`;
  const emptyOpt = allowEmpty ? `<option value="" ${!selectedCode ? "selected" : ""}>— 请选择数据集 —</option>` : "";
  if (!activeScene) {
    return emptyOpt + list.map(optHtml).join("");
  }
  const curList = list.filter((d) => (d.scene_code || "general") === activeScene);
  const othList = list.filter((d) => (d.scene_code || "general") !== activeScene);
  if (!curList.length || !othList.length) {
    return emptyOpt + list.map(optHtml).join("");
  }
  return (
    emptyOpt +
    `<optgroup label="当前场景数据集">${curList.map(optHtml).join("")}</optgroup>` +
    `<optgroup label="其他场景数据集">${othList.map(optHtml).join("")}</optgroup>`
  );
}

/**
 * 构建带中文语义标签的数据集字段下拉选项 HTML
 */
export function buildFieldSelectOptionsHtml(ds, selectedField = "", allowEmpty = false, emptyLabel = "— 不启用 —") {
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const fields = Array.isArray(ds?.fields) ? ds.fields : [];
  const meta = ds?.field_meta || {};
  const parts = [];
  if (allowEmpty) {
    parts.push(`<option value="" ${!selectedField ? "selected" : ""}>${esc(emptyLabel)}</option>`);
  }
  fields.forEach((f) => {
    const lbl = meta[f]?.label && String(meta[f].label).trim();
    const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
    parts.push(`<option value="${esc(f)}" ${f === selectedField ? "selected" : ""}>${esc(text)}</option>`);
  });
  if (selectedField && !fields.includes(selectedField)) {
    parts.push(`<option value="${esc(selectedField)}" selected>${esc(selectedField)} [缺失]</option>`);
  }
  return parts.join("");
}

/**
 * 表单 / 文档通用「选择题式数据源绑定编辑器」弹窗
 */
export function openExprBindModal({
  openModal,
  closeModal,
  title = "修改数据源绑定",
  rawExpr = "",
  datasets = [],
  activeScene = "",
  modes = [],
  allowSysMacro = false,
  allowRmbUpper = false,
  onSwitchTextEdit = null,
  onApply = null,
}) {
  if (!openModal) return;
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const parsed = parseBindExpr(rawExpr);
  const dsList = Array.isArray(datasets) ? datasets : [];
  const defModeList = modes.length
    ? modes
    : [
        { value: "list", label: "明细字段" },
        { value: "first", label: "单值首行 (first)" },
        { value: "sum", label: "求和 (sum)" },
        { value: "avg", label: "均值 (avg)" },
      ];
  const initKind =
    parsed.kind === "sys" && allowSysMacro
      ? "sys"
      : parsed.kind === "custom"
      ? "custom"
      : "dataset";
  const initDs =
    dsList.find((d) => d.code === parsed.dsCode) ||
    dsList.find((d) => activeScene && (d.scene_code || "general") === activeScene) ||
    dsList[0] ||
    null;
  const initDsCode = parsed.dsCode || initDs?.code || "";
  const initField = parsed.field || initDs?.fields?.[0] || "";
  const initMode = defModeList.some((m) => m.value === parsed.mode) ? parsed.mode : defModeList[0].value;

  const bodyHtml = `
    <div style="display:flex;flex-direction:column;gap:8px;">
      <div class="prop-grid" style="grid-template-columns:86px 1fr;">
        <label>绑定类型</label>
        <select class="ctrl-select" id="mdlBindKind">
          <option value="dataset" ${initKind === "dataset" ? "selected" : ""}>数据集字段</option>
          ${allowSysMacro ? `<option value="sys" ${initKind === "sys" ? "selected" : ""}>系统日期时间</option>` : ""}
          <option value="custom" ${initKind === "custom" ? "selected" : ""}>自定义表达式</option>
        </select>
      </div>
      <div id="mdlBindDsArea" class="prop-grid" style="grid-template-columns:86px 1fr;${initKind === "dataset" ? "" : "display:none;"}">
        <label>数据集</label>
        <select class="ctrl-select" id="mdlBindDs">${buildDatasetSelectOptionsHtml(dsList, initDsCode, activeScene, !dsList.length)}</select>
        <label>数据字段</label>
        <select class="ctrl-select" id="mdlBindField">${buildFieldSelectOptionsHtml(initDs, initField, false)}</select>
        <label>绑定方式</label>
        <select class="ctrl-select" id="mdlBindMode">
          ${defModeList.map((m) => `<option value="${esc(m.value)}" ${m.value === initMode ? "selected" : ""}>${esc(m.label)}</option>`).join("")}
        </select>
        ${
          allowRmbUpper
            ? `<label>人民币大写</label>
               <select class="ctrl-select" id="mdlBindRmb">
                 <option value="0" ${!parsed.rmbUpper ? "selected" : ""}>否</option>
                 <option value="1" ${parsed.rmbUpper ? "selected" : ""}>是 (=RMBUPPER)</option>
               </select>`
            : ""
        }
      </div>
      ${
        allowSysMacro
          ? `<div id="mdlBindSysArea" class="prop-grid" style="grid-template-columns:86px 1fr;${initKind === "sys" ? "" : "display:none;"}">
               <label>系统变量</label>
               <select class="ctrl-select" id="mdlBindSys">
                 <option value="#{_today}" ${parsed.sysKey === "#{_today}" ? "selected" : ""}>今日日期 (#{_today})</option>
                 <option value="#{_now}" ${parsed.sysKey === "#{_now}" ? "selected" : ""}>当前时间 (#{_now})</option>
                 <option value="#{_year}" ${parsed.sysKey === "#{_year}" ? "selected" : ""}>当前年份 (#{_year})</option>
                 <option value="#{_month}" ${parsed.sysKey === "#{_month}" ? "selected" : ""}>当前月份 (#{_month})</option>
               </select>
             </div>`
          : ""
      }
      <div id="mdlBindCustomArea" class="prop-grid" style="grid-template-columns:86px 1fr;${initKind === "custom" ? "" : "display:none;"}">
        <label>表达式</label>
        <input class="ctrl-input mono" id="mdlBindCustomInp" value="${esc(rawExpr)}" />
      </div>
      <div class="prop-grid" style="grid-template-columns:86px 1fr;">
        <label>合成预览</label>
        <div class="ds-bind-preview" id="exprBindPreview"></div>
      </div>
    </div>
  `;

  const footHtml = `
    <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:8px;">
      <div>${onSwitchTextEdit ? `<button type="button" class="btn" id="mdlExprSwitchText">普通文本编辑</button>` : ""}</div>
      <div style="display:flex;gap:6px;">
        <button type="button" class="btn" id="mdlExprCancel">取消</button>
        <button type="button" class="btn btn-primary" id="mdlExprOk">应用</button>
      </div>
    </div>
  `;

  openModal(title, bodyHtml, footHtml);

  const kindEl = document.getElementById("mdlBindKind");
  const dsArea = document.getElementById("mdlBindDsArea");
  const sysArea = document.getElementById("mdlBindSysArea");
  const customArea = document.getElementById("mdlBindCustomArea");
  const dsEl = document.getElementById("mdlBindDs");
  const fieldEl = document.getElementById("mdlBindField");
  const modeEl = document.getElementById("mdlBindMode");
  const rmbEl = document.getElementById("mdlBindRmb");
  const sysEl = document.getElementById("mdlBindSys");
  const customInp = document.getElementById("mdlBindCustomInp");
  const previewEl = document.getElementById("exprBindPreview");

  const compose = () => {
    const k = kindEl?.value || "dataset";
    if (k === "sys") return sysEl?.value || "#{_today}";
    if (k === "custom") return String(customInp?.value || "").trim();
    const d = dsEl?.value || "";
    const f = fieldEl?.value || "";
    const m = modeEl?.value || "list";
    if (!d) return "";
    let expr = m === "list" ? `#{${d}.${f}}` : `#{${d}.${m}(${f})}`;
    if (allowRmbUpper && rmbEl?.value === "1") {
      expr = `=RMBUPPER(${expr})`;
    }
    return expr;
  };

  const syncPreview = () => {
    const k = kindEl?.value || "dataset";
    if (dsArea) dsArea.style.display = k === "dataset" ? "" : "none";
    if (sysArea) sysArea.style.display = k === "sys" ? "" : "none";
    if (customArea) customArea.style.display = k === "custom" ? "" : "none";
    if (previewEl) previewEl.textContent = compose() || "—";
  };

  dsEl?.addEventListener("change", () => {
    const dsObj = dsList.find((d) => d.code === dsEl.value);
    const curF = fieldEl?.value || "";
    const nextF = dsObj?.fields?.includes(curF) ? curF : dsObj?.fields?.[0] || "";
    if (fieldEl) fieldEl.innerHTML = buildFieldSelectOptionsHtml(dsObj, nextF, false);
    syncPreview();
  });
  [kindEl, fieldEl, modeEl, rmbEl, sysEl].forEach((el) => el?.addEventListener("change", syncPreview));
  customInp?.addEventListener("input", syncPreview);
  syncPreview();

  document.getElementById("mdlExprSwitchText")?.addEventListener("click", () => {
    closeModal?.();
    onSwitchTextEdit?.();
  });
  document.getElementById("mdlExprCancel")?.addEventListener("click", () => closeModal?.());
  document.getElementById("mdlExprOk")?.addEventListener("click", () => {
    const nextVal = compose();
    if (!nextVal) {
      showToast("请先选择有效的数据集与字段", "err");
      return;
    }
    closeModal?.();
    onApply?.(nextVal);
  });
}

/**
 * 三端通用「数据源探活与绑定合规检查」引擎与告警弹窗
 */
export async function runBindingDiagnosticsAndShow({
  openModal,
  closeModal,
  title = "数据源与绑定健康检查",
  usedDatasetCodes = [],
  datasets = [],
  activeScene = "",
  issues = [],
  datasetLocateMap = {},
  onLocate = null,
}) {
  if (!openModal) return;
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const dsMap = new Map((datasets || []).map((d) => [d.code, d]));
  const uniqCodes = [...new Set((usedDatasetCodes || []).filter(Boolean))];
  const allIssues = [...(issues || [])];
  const probeRows = [];

  await Promise.all(
    uniqCodes.map(async (code) => {
      const ds = dsMap.get(code);
      const dsLoc = datasetLocateMap?.[code] || null;
      if (!ds) {
        probeRows.push({ code, name: "（未注册）", status: "err", label: "不存在", rows: "—", fields: "—" });
        return;
      }
      if (activeScene && activeScene !== "general" && ds.scene_code && ds.scene_code !== "general" && ds.scene_code !== activeScene) {
        allIssues.push({
          level: "warn",
          location: `数据集 · ${ds.name}`,
          category: "跨场景引用",
          message: `数据集「${ds.name} (${code})」归属于场景「${ds.scene_code}」，与当前模板场景不一致，请确认口径。`,
          locate: dsLoc,
        });
      }
      try {
        const res = await api.queryDatasetByCode(code, {});
        const rCnt = Array.isArray(res?.rows) ? res.rows.length : 0;
        const fCnt = Array.isArray(res?.fields) ? res.fields.length : (ds.fields || []).length;
        if (rCnt === 0) {
          probeRows.push({ code, name: ds.name || code, status: "warn", label: "空记录 (0行)", rows: 0, fields: fCnt });
          allIssues.push({
            level: "warn",
            location: `数据集 · ${ds.name || code}`,
            category: "数据源空记录",
            message: `数据集「${ds.name || code}」查询正常但返回 0 行数据，预览或导出将显示为空。`,
            locate: dsLoc,
          });
        } else {
          probeRows.push({ code, name: ds.name || code, status: "ok", label: "正常", rows: rCnt, fields: fCnt });
        }
      } catch (err) {
        const msg = err?.message || String(err || "查询失败");
        probeRows.push({ code, name: ds.name || code, status: "err", label: "查询异常", rows: "—", fields: (ds.fields || []).length });
        allIssues.push({
          level: "error",
          location: `数据集 · ${ds.name || code}`,
          category: "数据源查询异常",
          message: `实时探活失败：${msg}`,
          locate: dsLoc,
        });
      }
    })
  );

  // 错误排在警告之前
  allIssues.sort((a, b) => (a.level === "error" ? 0 : 1) - (b.level === "error" ? 0 : 1));
  const errCnt = allIssues.filter((x) => x.level === "error").length;
  const warnCnt = allIssues.filter((x) => x.level !== "error").length;

  const probeHtml = probeRows.length
    ? `<div class="hc-sec-title">引用数据集实时探活（${probeRows.length}）</div>
       <div class="hc-table-wrap">
         <table class="hc-table">
           <thead><tr><th>数据集名称</th><th>编码</th><th>探活状态</th><th>返回行数</th><th>字段数</th></tr></thead>
           <tbody>
             ${probeRows
               .map(
                 (r) => `<tr>
                   <td>${esc(r.name)}</td>
                   <td class="mono">${esc(r.code)}</td>
                   <td><span class="${r.status === "ok" ? "hc-lvl-ok" : r.status === "warn" ? "hc-lvl-warn" : "hc-lvl-err"}">${esc(r.label)}</span></td>
                   <td class="mono">${esc(r.rows)}</td>
                   <td class="mono">${esc(r.fields)}</td>
                 </tr>`
               )
               .join("")}
           </tbody>
         </table>
       </div>`
    : `<div class="hc-sec-title">引用数据集实时探活（0）</div><div style="font-size:12px;color:var(--text-tertiary);padding:4px 0;">当前模板尚未绑定任何动态数据集。</div>`;

  const issueHtml = allIssues.length
    ? `<div class="hc-sec-title">问题与告警列表（${allIssues.length} · 双击告警行可自动定位）</div>
       <div class="hc-table-wrap">
         <table class="hc-table">
           <thead><tr><th style="width:56px;">级别</th><th style="width:140px;">位置</th><th style="width:130px;">问题类型</th><th>详情与修复建议</th><th style="width:58px;">操作</th></tr></thead>
           <tbody>
             ${allIssues
               .map(
                 (it, idx) => `<tr${it.locate && onLocate ? ` data-hc-row="${idx}" title="双击自动定位到对应控件定义"` : ""}>
                   <td><span class="${it.level === "error" ? "hc-lvl-err" : "hc-lvl-warn"}">${it.level === "error" ? "错误" : "警告"}</span></td>
                   <td class="mono">${esc(it.location || "—")}</td>
                   <td><strong>${esc(it.category || "绑定检查")}</strong></td>
                   <td>${esc(it.message || "")}</td>
                   <td>${it.locate && onLocate ? `<button type="button" class="btn btn-xs" data-hc-loc="${idx}">定位</button>` : "—"}</td>
                 </tr>`
               )
               .join("")}
           </tbody>
         </table>
       </div>`
    : `<div class="hc-ok-banner" style="margin-top:8px;">✓ 全部数据源有效且绑定结构合规，未发现单值/列表混用或字段异常。</div>`;

  const bodyHtml = `
    <div class="hc-summary-bar">
      <span>引用数据集：<strong class="mono">${uniqCodes.length}</strong></span>
      <span>错误：<strong class="mono" style="color:${errCnt ? "#DC2626" : "#059669"};">${errCnt}</strong></span>
      <span>警告：<strong class="mono" style="color:${warnCnt ? "#D97706" : "#059669"};">${warnCnt}</strong></span>
    </div>
    ${probeHtml}
    ${issueHtml}
  `;

  openModal(title, bodyHtml, `<button type="button" class="btn btn-primary" id="mdlHcClose">关闭</button>`, { wide: true });
  document.getElementById("mdlHcClose")?.addEventListener("click", () => closeModal?.());
  const triggerLocate = (idx) => {
    const target = allIssues[idx];
    if (!target || !target.locate) return;
    closeModal?.();
    onLocate?.(target);
  };
  document.querySelectorAll("[data-hc-loc]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerLocate(Number(btn.dataset.hcLoc));
    });
  });
  document.querySelectorAll("tr[data-hc-row]").forEach((tr) => {
    tr.addEventListener("dblclick", () => triggerLocate(Number(tr.dataset.hcRow)));
  });
}

/**
 * 弹窗双页签/多页签切换绑定（保留非激活页 DOM，切页不丢已改值）
 */
export function bindModalTabs(container = document) {
  const btns = [...container.querySelectorAll("[data-mdl-tab]")];
  const panes = [...container.querySelectorAll("[data-mdl-pane]")];
  if (!btns.length || !panes.length) return;
  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.mdlTab;
      btns.forEach((b) => b.classList.toggle("active", b === btn));
      panes.forEach((p) => {
        p.style.display = p.dataset.mdlPane === target ? "" : "none";
      });
    });
  });
}

/**
 * 平台统一轻量化表单模态窗（全面替代浏览器原生 window.prompt）：
 * 支持 text / number / select / textarea / color 字段，自动聚焦、Enter 提交、Esc 关闭。
 */
export function openQuickFormModal({
  title = "参数设置",
  fields = [],
  okText = "确定",
  confirmText = "",
  cancelText = "取消",
  danger = false,
  width = 390,
  onRender = null,
  onConfirm = null,
} = {}) {
  const effOkText = confirmText || okText;
  const escA = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const prevMask = document.getElementById("appQuickFormMask");
  if (prevMask) {
    if (typeof prevMask._cleanup === "function") prevMask._cleanup();
    else prevMask.remove();
  }
  const mask = document.createElement("div");
  mask.id = "appQuickFormMask";
  mask.className = "modal-backdrop open";
  mask.style.zIndex = "3200";
  const rowsHtml = fields
    .map((f, idx) => {
      const id = `qfm_f_${idx}`;
      const lbl = `<label for="${id}" style="font-size:12px;color:var(--text-secondary);">${escA(f.label || f.name)}</label>`;
      let ctrl = "";
      if (f.type === "select") {
        const opts = (f.options || [])
          .map((o) => {
            const v = typeof o === "object" ? o.value : o;
            const l = typeof o === "object" ? (o.label ?? o.value) : o;
            return `<option value="${escA(v)}" ${String(f.value ?? "") === String(v) ? "selected" : ""}>${escA(l)}</option>`;
          })
          .join("");
        ctrl = `<select class="ctrl-select" id="${id}" data-qfm-key="${escA(f.name)}">${opts}</select>`;
      } else if (f.type === "textarea") {
        ctrl = `<textarea class="ctrl-input" id="${id}" data-qfm-key="${escA(f.name)}" rows="${Number(f.rows || 3)}" style="height:auto;resize:vertical;" placeholder="${escA(f.placeholder || "")}">${escA(f.value ?? "")}</textarea>`;
      } else if (f.type === "number") {
        const minA = f.min != null ? ` min="${f.min}"` : "";
        const maxA = f.max != null ? ` max="${f.max}"` : "";
        const stepA = f.step != null ? ` step="${f.step}"` : "";
        ctrl = `<input type="number" class="ctrl-input mono" id="${id}" data-qfm-key="${escA(f.name)}" value="${escA(f.value ?? "")}" placeholder="${escA(f.placeholder || "")}"${minA}${maxA}${stepA} />`;
      } else if (f.type === "color") {
        ctrl = `<input type="color" id="${id}" data-qfm-key="${escA(f.name)}" value="${escA(f.value || "#2563EB")}" style="width:42px;height:26px;padding:0;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;" />`;
      } else {
        const ro = f.readonly ? " readonly" : "";
        ctrl = `<input type="text" class="ctrl-input${f.mono ? " mono" : ""}" id="${id}" data-qfm-key="${escA(f.name)}" value="${escA(f.value ?? "")}" placeholder="${escA(f.placeholder || "")}"${ro} />`;
      }
      return `<div class="qfm-row" data-qfm-row="${escA(f.name)}" style="display:grid;grid-template-columns:84px 1fr;gap:8px;align-items:center;">${lbl}${ctrl}</div>`;
    })
    .join("");

  const okBtnStyle = danger ? ' style="background:#DC2626;border-color:#DC2626;color:#fff;"' : "";
  mask.innerHTML = `
    <div class="modal-box no-resize" style="width:${width}px;max-width:92vw;">
      <div class="modal-head">
        <span>${escA(title)}</span>
        <div class="modal-head-actions"><button type="button" class="btn btn-xs btn-ghost" data-qfm-close="1">✕</button></div>
      </div>
      <div class="modal-body" style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;">
        ${rowsHtml}
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" data-qfm-close="1">${escA(cancelText)}</button>
        <button type="button" class="btn btn-primary" data-qfm-ok="1"${okBtnStyle}>${escA(effOkText)}</button>
      </div>
    </div>`;
  document.body.appendChild(mask);

  const cleanup = () => {
    window.removeEventListener("keydown", onKey, true);
    mask.remove();
  };
  mask._cleanup = cleanup;
  const collect = () => {
    const out = {};
    mask.querySelectorAll("[data-qfm-key]").forEach((el) => {
      out[el.dataset.qfmKey] = el.value;
    });
    return out;
  };
  const submit = async () => {
    const vals = collect();
    if (typeof onConfirm === "function") {
      try {
        const keepOpen = await onConfirm(vals, mask);
        if (keepOpen === false) return;
      } catch (err) {
        showToast(err?.message || "操作失败", "danger");
        return;
      }
    }
    cleanup();
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
    } else if (!danger && ev.key === "Enter" && document.activeElement?.tagName !== "TEXTAREA") {
      ev.preventDefault();
      ev.stopPropagation();
      submit();
    }
  };
  window.addEventListener("keydown", onKey, true);
  mask.addEventListener("click", (ev) => {
    if (ev.target === mask || ev.target.closest("[data-qfm-close]")) cleanup();
    else if (ev.target.closest("[data-qfm-ok]")) submit();
  });
  if (typeof onRender === "function") onRender(mask);
  if (danger) {
    // 高危不可逆操作默认聚焦安全取消项，防止误按 Enter 销毁
    mask.querySelector(".modal-foot [data-qfm-close]")?.focus();
  } else {
    const firstInp = mask.querySelector("input:not([readonly]), select, textarea");
    firstInp?.focus();
    if (firstInp && (firstInp.type === "text" || firstInp.type === "number")) firstInp.select?.();
  }
  return mask;
}

/**
 * 三端通用可视化撤销 / 重做历史下拉列表（借鉴 Qt QUndoView 与 Word/Excel 撤销下拉箭头）。
 * 悬停第 k 项连续高亮 1..k 步，点击一次直跳目标历史版本。
 */
export function openUndoHistoryPopover(anchorEl, stack, kind = "undo", onJumpSteps) {
  document.getElementById("globalUndoHistPopover")?.remove();
  if (!anchorEl) return;
  const list = Array.isArray(stack) ? stack : [];
  const isUndo = kind !== "redo";
  const verb = isUndo ? "撤销" : "重做";
  if (!list.length) {
    showToast(`暂无可${verb}的历史记录`, "info");
    return;
  }
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const maxShow = Math.min(20, list.length);
  const items = [];
  for (let i = 0; i < maxShow; i++) {
    const raw = list[list.length - 1 - i];
    const lbl = (raw && typeof raw === "object" ? raw.label : "") || (isUndo ? "历史编辑" : "重做操作");
    const ts = raw && typeof raw === "object" ? (raw.ts || "") : "";
    items.push({ step: i + 1, label: lbl, ts });
  }
  const pop = document.createElement("div");
  pop.id = "globalUndoHistPopover";
  pop.className = "undo-hist-pop";
  pop.innerHTML = `
    <div class="undo-hist-list">
      ${items.map((it) => `
        <button type="button" class="undo-hist-item" data-uh-step="${it.step}">
          <span class="undo-hist-idx mono">${it.step}</span>
          <span class="undo-hist-lbl">${esc(it.label)}</span>
          ${it.ts ? `<span class="undo-hist-ts mono">${esc(it.ts)}</span>` : ""}
        </button>`).join("")}
    </div>
    <div class="undo-hist-foot mono" id="undoHistFoot">共 ${list.length} 步可${verb}</div>
  `;
  document.body.appendChild(pop);

  const rect = anchorEl.getBoundingClientRect();
  const popW = 240;
  const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
  const top = Math.min(window.innerHeight - 260, rect.bottom + 4);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  const btns = [...pop.querySelectorAll(".undo-hist-item")];
  const foot = pop.querySelector("#undoHistFoot");
  const highlightTo = (n) => {
    btns.forEach((b) => b.classList.toggle("is-range", Number(b.dataset.uhStep) <= n));
    if (foot) foot.textContent = n > 0 ? `${verb} ${n} 步操作` : `共 ${list.length} 步可${verb}`;
  };
  btns.forEach((b) => {
    b.addEventListener("mouseenter", () => highlightTo(Number(b.dataset.uhStep)));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const steps = Number(b.dataset.uhStep) || 1;
      cleanup();
      onJumpSteps?.(steps);
    });
  });
  pop.addEventListener("mouseleave", () => highlightTo(0));

  const onDown = (ev) => {
    if (!pop.contains(ev.target) && ev.target !== anchorEl && !anchorEl.contains(ev.target)) cleanup();
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") { ev.preventDefault(); cleanup(); }
  };
  function cleanup() {
    pop.remove();
    window.removeEventListener("mousedown", onDown, true);
    window.removeEventListener("keydown", onKey, true);
  }
  window.addEventListener("mousedown", onDown, true);
  window.addEventListener("keydown", onKey, true);
}
