/**
 * Report V2.0 后端 REST API 客户端封装与轻量 Toast 提示工具
 */

export function showToast(message, level = "info") {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast-item ${level}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function request(url, options = {}) {
  const isForm = options.body instanceof FormData;
  const token = localStorage.getItem("report_token") || "";
  const authHdr = token ? { Authorization: `Bearer ${token}` } : {};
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
  clearCache: () => request("/api/cache/clear", { method: "POST" }),

  // 数据源
  listDatasourceTypes: () => request("/api/datasources/types"),
  listDatasources: () => request("/api/datasources"),
  createDatasource: (data) => request("/api/datasources", { method: "POST", body: JSON.stringify(data) }),
  updateDatasource: (id, data) => request(`/api/datasources/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteDatasource: (id) => request(`/api/datasources/${id}`, { method: "DELETE" }),
  testDatasource: (data) => request("/api/datasources/test", { method: "POST", body: JSON.stringify(data) }),
  datasourceSchema: (id) => request(`/api/datasources/${id}/schema`),

  // 数据集与文件上传
  listDatasets: () => request("/api/datasets"),
  createDataset: (data) => request("/api/datasets", { method: "POST", body: JSON.stringify(data) }),
  updateDataset: (id, data) => request(`/api/datasets/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteDataset: (id) => request(`/api/datasets/${id}`, { method: "DELETE" }),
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
      headers: { "Content-Type": "application/json" },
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
  fetchDashboardData: (id, params = {}, config = null) =>
    request(`/api/dashboards/${id}/data`, { method: "POST", body: JSON.stringify({ params, config }) }),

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
      headers: { "Content-Type": "application/json" },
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
      headers: { "Content-Type": "application/json" },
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

  // 只读安全分享（支持密码与水印）
  createShare: (target_type, target_id, expire_hours = 168, password = "", watermark_text = "") =>
    request("/api/shares", {
      method: "POST",
      body: JSON.stringify({ target_type, target_id, expire_hours, password, watermark_text }),
    }),
  inspectShare: (token) => request(`/api/shares/${encodeURIComponent(token)}`),
  verifyShare: (token, password) =>
    request(`/api/shares/${encodeURIComponent(token)}/verify`, { method: "POST", body: JSON.stringify({ password }) }),

  // 智能生成、可视化 SQL 与 AI 辅助
  smartReport: (dataset_code, title = "") =>
    request("/api/smart/report", { method: "POST", body: JSON.stringify({ dataset_code, title }) }),
  smartDashboard: (dataset_code, title = "") =>
    request("/api/smart/dashboard", { method: "POST", body: JSON.stringify({ dataset_code, title }) }),
  buildVisualSql: (spec) => request("/api/smart/sql", { method: "POST", body: JSON.stringify(spec) }),
  aiSql: (prompt, datasource_id = null) =>
    request("/api/smart/ai-sql", { method: "POST", body: JSON.stringify({ prompt, datasource_id }) }),

  // 版本历史与一键回滚
  listVersions: (targetType, targetId) => request(`/api/versions/${targetType}/${targetId}`),
  getVersionDetail: (versionId) => request(`/api/versions/detail/${versionId}`),
  restoreVersion: (versionId) => request(`/api/versions/${versionId}/restore`, { method: "POST" }),

  // Web 数据填报写回（支持增/改/删）
  submitWriteback: (table, pk_field, changes = [], inserts = [], deletes = []) =>
    request("/api/writeback", { method: "POST", body: JSON.stringify({ table, pk_field, changes, inserts, deletes }) }),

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
  listUsers: () => request("/api/users"),
  createUser: (data) => request("/api/users", { method: "POST", body: JSON.stringify(data) }),
  deleteUser: (id) => request(`/api/users/${id}`, { method: "DELETE" }),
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
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const img = new Image();
      img.onload = () => setLocalPreview({ dataUrl, filename: file.name, width: img.naturalWidth, height: img.naturalHeight, sizeBytes: file.size });
      img.onerror = () => setLocalPreview({ dataUrl, filename: file.name, width: 0, height: 0, sizeBytes: file.size });
      img.src = dataUrl;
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
        const dirs = (tree.dirs || []).map((d) => `<button type="button" class="er-fs-row is-dir" data-fs-dir="${String(d.path).replace(/"/g, "&quot;")}"><span class="er-fs-row-main">${dirSvg}<span class="er-fs-row-name">${String(d.name).replace(/</g, "&lt;")}</span></span></button>`);
        const files = (tree.files || []).map((f) => `<button type="button" class="er-fs-row is-file" data-fs-file="${String(f.path).replace(/"/g, "&quot;")}"><span class="er-fs-row-main">${imgSvg}<span class="er-fs-row-name">${String(f.name).replace(/</g, "&lt;")}</span></span><span class="mono er-fs-size">${Math.max(1, Math.round((f.size || 0) / 1024))}K</span></button>`);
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
