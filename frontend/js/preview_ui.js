/**
 * Report V3.0 运行预览模块：
 * - 报表预览：支持查询、冻结表头、数据条/趋势图标、平铺防伪水印、页眉页脚、内嵌图表浮层、点击钻取与 Web 在线数据填报写回
 * - 大屏预览：支持多页自动轮播、点击联动传参、定时刷新、单图看底层数据、单图导出 PNG、全屏沉浸与只读分享
 */

import { api, showToast, safeCopyText } from "./api.js";
import { captureChartImagesFromDom, getChinaRegions, openPrintCalibrationModal } from "./enterprise_ui.js";
import { shouldUseVirtualTable, mountVirtualTable } from "./virtual_table.js";
import { evaluateWidgetAlerts, exportDashboardCanvasPng, exportReportPaperPng, exportWidgetCanvasPng, renderBiWidget } from "./charts.js";
import { ScreenRuntime, createScreenSharedState, renderScreenWithContainers } from "./screen_runtime.js";
import { CONTAINER_WIDGET_TYPES, UNIVERSAL_WIDGET_LIBRARY } from "./widget_library.js";
import { t } from "./i18n.js";

export class PreviewUI {
  constructor(ctx = {}) {
    this.ctx = ctx; // { onShare, openModal, closeModal }
    this.mode = null;
    this.targetId = null;
    this.draftConfig = null;
    this.runtimeParams = {};
    this.renderedReport = null;
    this.renderedDoc = null;
    this.activeSheetIdx = 0;
    this.dashboard = null;
    this.dashboardData = {};
    this._screenSharedState = null;
    this.linkParams = {};
    this.biPageIdx = 0;
    this.shareWatermark = "";
    this.dirtyFillMap = new Map();
    this.pendingDeletes = new Set();
    this.drillStack = []; // 多级钻取历史栈，支持「← 返回上级」
    this.reportPageSize = 0; // 0 = 全部，或 50 / 100
    this.reportPageNum = 1;
    this.autoFilterEnabled = false;
    this.afFilters = new Map(); // col -> Set<string>
    this.afSort = null; // { col, dir: "asc" | "desc" }
    this._refreshTimer = null;
    this._carouselTimer = null;
    this._sseSource = null;
    this._rtMode = "sse"; // sse | 5 | 15 | 30 | off
    this._rtSubsKey = "";
    this._rtLastSync = "";
    this._rtStale = false;
    this._rtPollTimer = null;
    this._rtReconnectTimer = null;
    this._rtBusy = false;
  }

  _closeAutoFilterPopover() {
    document.getElementById("rptAfPopover")?.remove();
  }

  _disposePreviewResources(rootEl) {
    if (!rootEl) return;
    try {
      const ec = window.echarts;
      rootEl.querySelectorAll("[data-ec-host], [_echarts_instance_]").forEach((el) => {
        if (el.__ecRo) { try { el.__ecRo.disconnect(); } catch { /* ignore */ } el.__ecRo = null; }
        try {
          const inst = ec?.getInstanceByDom?.(el);
          if (inst && !inst.isDisposed?.()) inst.dispose();
        } catch { /* ignore */ }
      });
      rootEl.querySelectorAll("*").forEach((el) => {
        if (typeof el.__geoCleanup === "function") { try { el.__geoCleanup(); } catch { /* ignore */ } el.__geoCleanup = null; }
        if (typeof el.__vizCleanup === "function") { try { el.__vizCleanup(); } catch { /* ignore */ } el.__vizCleanup = null; }
        if (el._timerId) { clearInterval(el._timerId); el._timerId = null; }
        if (el._decoTimer) { clearInterval(el._decoTimer); el._decoTimer = null; }
        if (el._carouselTimer) { clearInterval(el._carouselTimer); el._carouselTimer = null; }
      });
    } catch { /* ignore */ }
  }

  stopTimers() {
    if (this._refreshTimer) { clearInterval(this._refreshTimer); this._refreshTimer = null; }
    if (this._carouselTimer) { clearInterval(this._carouselTimer); this._carouselTimer = null; }
    if (this._rtPollTimer) { clearInterval(this._rtPollTimer); this._rtPollTimer = null; }
    if (this._rtReconnectTimer) { clearTimeout(this._rtReconnectTimer); this._rtReconnectTimer = null; }
    if (this._rtDebounceTimer) { clearTimeout(this._rtDebounceTimer); this._rtDebounceTimer = null; }
    if (this._prevResizeObs) {
      if (Array.isArray(this._prevResizeObs)) {
        this._prevResizeObs.forEach((ro) => { try { ro.disconnect(); } catch { /* ignore */ } });
      } else {
        try { this._prevResizeObs.disconnect(); } catch { /* ignore */ }
      }
      this._prevResizeObs = null;
    }
    document.getElementById("previewEnhanceStyle")?.remove();
    this._lastEnhSig = "";
    if (this._biStageRo) {
      try { this._biStageRo.disconnect(); } catch { /* ignore */ }
      this._biStageRo = null;
    }
    if (this._sseSource) {
      try { this._sseSource.close(); } catch { /* ignore */ }
      this._sseSource = null;
    }
    if (this._screenRuntime) {
      try { this._screenRuntime.dispose(); } catch { /* ignore */ }
      this._screenRuntime = null;
    }
    if (this._docDropClickHandler) {
      document.removeEventListener("click", this._docDropClickHandler);
      this._docDropClickHandler = null;
    }
    this._disposePreviewResources(document.getElementById("previewContainer"));
    this._rtSubsKey = "";
  }

  async openReport(reportId, draftConfig = null, initialParams = {}, shareWatermark = "", opts = {}) {
    if (!opts.keepDrill) this.drillStack = [];
    this.stopTimers();
    this.mode = "report";
    this.targetId = reportId;
    this.draftConfig = draftConfig;
    this.runtimeParams = { ...initialParams };
    this.activeSheetIdx = 0;
    this.afFilters.clear();
    this.afSort = null;
    this._closeAutoFilterPopover();
    this.dirtyFillMap.clear();
    if (typeof shareWatermark === "string" && shareWatermark) this.shareWatermark = shareWatermark;
    await this.runReport();
  }

  async openDashboard(dashId, draftConfig = null, shareWatermark = "", opts = {}) {
    if (!opts.keepDrill) this.drillStack = [];
    this.stopTimers();
    this.mode = "dashboard";
    this.targetId = dashId;
    this.draftConfig = draftConfig;
    this.linkParams = opts?.initParams && typeof opts.initParams === "object" ? { ...opts.initParams } : {};
    this.biPageIdx = 0;
    this._screenSharedState = null;
    if (typeof shareWatermark === "string" && shareWatermark) this.shareWatermark = shareWatermark;
    await this.runDashboard();
  }

  async openDocument(docId, draftConfig = null, shareWatermark = "", opts = {}) {
    if (!opts.keepDrill) this.drillStack = [];
    this.stopTimers();
    this.mode = "document";
    this.targetId = docId;
    this.draftConfig = draftConfig;
    this.runtimeParams = opts?.initParams && typeof opts.initParams === "object" ? { ...opts.initParams } : {};
    if (typeof shareWatermark === "string" && shareWatermark) this.shareWatermark = shareWatermark;
    await this.runDocument();
  }

  /** 打开企业综合数据门户（聚合多个大屏/表单/文档，支持左侧导航菜单、大屏自动隐藏抽屉与四端实时同步） */
  async openPortal(portalId) {
    this.stopTimers();
    this.mode = "portal";
    this.targetId = portalId;
    try {
      const portal = await api.getPortal(portalId);
      document.getElementById("previewTypeBadge").textContent = "PORTAL";
      document.getElementById("previewTitle").textContent = portal.name || "企业门户";
      document.getElementById("previewParamsBar").innerHTML = "";
      document.getElementById("previewExportBar").innerHTML = `
        ${this._renderDeviceModeSwitcher()}
      `;
      this._bindMobileToggle();
      const items = portal.nav_items || [];
      const box = document.getElementById("previewContainer");
      if (!items.length) {
        box.innerHTML = `<div class="empty-cell">该门户尚未配置聚合页面</div>`;
        return;
      }
      const isTabs = portal.layout === "tabs";
      this._portalState = { portal, items, isTabs, activeIdx: 0 };
      const paint = () => {
        const st = this._portalState;
        const cur = st.items[st.activeIdx] || st.items[0];
        const dm = this._getCurrentDeviceMode();
        const extraQs = dm === "mobile" ? "&mobile=1" : dm === "screen" ? "&wall=1" : "";
        const src = `${window.location.origin}/?embed=1&embedType=${encodeURIComponent(cur.targetType)}&embedId=${cur.targetId}&hideToolbar=1${extraQs}`;
        box.innerHTML = `
          <div class="portal-shell ${st.isTabs ? "is-tabs" : ""}" id="portalShell">
            <button type="button" class="portal-nav-edge-tab" id="portalNavEdgeTab" title="展开模板列表">☰ 模板</button>
            <div class="portal-nav" id="portalNavDrawer">
              ${st.items.map((it, i) => `<button type="button" class="portal-nav-btn ${i === st.activeIdx ? "active" : ""}" data-pni="${i}">${String(it.title || `#${it.targetId}`).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}</button>`).join("")}
            </div>
            <div class="portal-stage"><iframe id="portalStageFrame" src="${src}" allowfullscreen></iframe></div>
          </div>`;
        const shell = document.getElementById("portalShell");
        const edgeTab = document.getElementById("portalNavEdgeTab");
        const navDrawer = document.getElementById("portalNavDrawer");
        const iframe = document.getElementById("portalStageFrame");
        let closeTimer = null;
        const openDrawer = () => {
          if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
          shell?.classList.add("is-nav-open");
        };
        const scheduleClose = () => {
          if (closeTimer) clearTimeout(closeTimer);
          closeTimer = setTimeout(() => shell?.classList.remove("is-nav-open"), 220);
        };
        edgeTab?.addEventListener("mouseenter", openDrawer);
        edgeTab?.addEventListener("click", () => shell?.classList.toggle("is-nav-open"));
        navDrawer?.addEventListener("mouseenter", openDrawer);
        navDrawer?.addEventListener("mouseleave", scheduleClose);
        iframe?.addEventListener("load", () => {
          try {
            iframe.contentWindow?.postMessage({ type: "report:setDeviceMode", payload: { mode: this._getCurrentDeviceMode() } }, "*");
          } catch { /* ignore */ }
        });
        box.querySelectorAll("[data-pni]").forEach((btn) => {
          btn.addEventListener("click", () => {
            st.activeIdx = Number(btn.dataset.pni);
            shell?.classList.remove("is-nav-open");
            paint();
          });
        });
      };
      this._paintPortal = paint;
      paint();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  _getCurrentDeviceMode() {
    if (document.body.classList.contains("screen-wall-mode")) return "screen";
    if (document.body.classList.contains("mobile-mode")) return "mobile";
    return document.body.dataset.deviceMode || "pc";
  }

  _syncDeviceSegButtons() {
    const cur = this._getCurrentDeviceMode();
    document.getElementById("previewDeviceSeg")?.querySelectorAll("[data-dev-mode]").forEach((b) => {
      b.classList.toggle("btn-primary", b.dataset.devMode === cur);
    });
  }

  _syncPortalDeviceMode() {
    this._syncDeviceSegButtons();
    const dm = this._getCurrentDeviceMode();
    const shell = document.getElementById("portalShell");
    if (dm !== "screen") shell?.classList.remove("is-nav-open");
    const iframe = document.getElementById("portalStageFrame");
    if (iframe?.contentWindow) {
      try {
        iframe.contentWindow.postMessage({ type: "report:setDeviceMode", payload: { mode: dm } }, "*");
      } catch { /* ignore */ }
    }
  }

  _renderDeviceModeSwitcher() {
    const cur = this._getCurrentDeviceMode();
    const items = [
      ["pc", "PC"],
      ["mobile", "移动"],
      ["screen", "大屏"],
      ["portal", "门户"],
    ];
    return `<div class="device-mode-seg" id="previewDeviceSeg" title="一次开发，PC / 移动 / 大屏 / 门户四端实时切换">
      ${items.map(([k, lbl]) => `<button type="button" class="btn btn-xs ${cur === k ? "btn-primary" : ""}" data-dev-mode="${k}">${lbl}</button>`).join("")}
    </div>`;
  }

  _bindMobileToggle() {
    if (!this._fullscreenChangeBound) {
      this._fullscreenChangeBound = true;
      document.addEventListener("fullscreenchange", () => {
        if (!document.fullscreenElement && document.body.classList.contains("screen-wall-mode") && !document.body.classList.contains("embed-mode")) {
          document.body.dataset.deviceMode = "pc";
          document.body.classList.remove("screen-wall-mode");
          this._syncDeviceSegButtons();
          this.rerender();
          setTimeout(() => window.dispatchEvent(new Event("resize")), 100);
        }
      });
    }
    document.getElementById("previewDeviceSeg")?.querySelectorAll("[data-dev-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.devMode || "pc";
        document.body.dataset.deviceMode = mode;
        document.body.classList.toggle("mobile-mode", mode === "mobile");
        document.body.classList.toggle("mobile-frame", mode === "mobile" && window.innerWidth >= 768 && !document.body.classList.contains("embed-mode"));
        document.body.classList.toggle("screen-wall-mode", mode === "screen");
        this._syncDeviceSegButtons();
        if (mode === "screen") {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else if (document.fullscreenElement) {
          document.exitFullscreen?.().catch(() => {});
        }
        if (mode === "portal" && this.mode !== "portal") {
          const p0 = window.__reportState?.portals?.[0];
          if (p0?.id) {
            this.openPortal(p0.id);
            return;
          }
        }
        this.rerender();
        setTimeout(() => window.dispatchEvent(new Event("resize")), 120);
      });
    });
    document.getElementById("btnPreviewMobileToggle")?.addEventListener("click", () => {
      const next = document.body.classList.contains("mobile-mode") ? "pc" : "mobile";
      document.body.dataset.deviceMode = next;
      document.body.classList.toggle("mobile-mode", next === "mobile");
      document.body.classList.toggle("mobile-frame", next === "mobile" && window.innerWidth >= 768 && !document.body.classList.contains("embed-mode"));
      document.body.classList.remove("screen-wall-mode");
      this._syncDeviceSegButtons();
      this.rerender();
      setTimeout(() => window.dispatchEvent(new Event("resize")), 120);
    });
  }

  /** 安全注入模板级 CSS/JS 增强脚本（作用域样式 + 受控上下文钩子） */
  _applyEnhance(cfg) {
    document.getElementById("previewEnhanceStyle")?.remove();
    const enh = cfg && typeof cfg.enhance === "object" ? cfg.enhance : null;
    if (!enh) return;
    if (enh.css && String(enh.css).trim()) {
      const st = document.createElement("style");
      st.id = "previewEnhanceStyle";
      st.textContent = String(enh.css);
      document.head.appendChild(st);
    }
    if (enh.js && String(enh.js).trim()) {
      // 安全加固：默认禁止预览运行态直接 new Function 执行模板内嵌 JS（防止存储型 XSS 与提权）；
      // 仅当管理员显式开启全局白名单标志 window.__ALLOW_UNSAFE_ENHANCE_JS === true 且非分享态时放行
      if (!window.__ALLOW_UNSAFE_ENHANCE_JS || document.body.classList.contains("share-mode")) {
        return;
      }
      try {
        const ctxObj = {
          mode: this.mode,
          targetId: this.targetId,
          params: this.mode === "dashboard" ? this.linkParams : this.runtimeParams,
          toast: (msg, lv = "info") => showToast(msg, lv),
          refresh: () => (this.mode === "dashboard" ? this.runDashboard() : this.mode === "document" ? this.runDocument() : this.runReport()),
          setParam: (k, v) => {
            if (this.mode === "dashboard") { this.linkParams[k] = v; this.runDashboard(); }
            else { this.runtimeParams[k] = v; this.mode === "document" ? this.runDocument() : this.runReport(); }
          },
        };
        const fn = new Function("ctx", String(enh.js));
        fn(ctxObj);
      } catch (err) {
        showToast(`JS 增强执行异常: ${err.message}`, "warn");
      }
    }
  }

  async _goBackDrill() {
    const prev = this.drillStack.pop();
    if (!prev) return;
    if (prev.mode === "report") {
      await this.openReport(prev.targetId, prev.draftConfig, prev.runtimeParams || {}, prev.shareWatermark || "", { keepDrill: true });
    } else if (prev.mode === "dashboard") {
      await this.openDashboard(prev.targetId, prev.draftConfig, prev.shareWatermark || "", { keepDrill: true });
    }
  }

  async runDocument() {
    try {
      this.renderedDoc = await api.renderDocument(this.targetId, this.runtimeParams, this.draftConfig);
      this.renderDocumentView();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async runReport() {
    try {
      this.dirtyFillMap.clear();
      this.renderedReport = await api.renderReport(this.targetId, this.runtimeParams, this.draftConfig);
      this.renderReportView();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async runDashboard() {
    try {
      const curId = this.targetId;
      const dash = await api.getDashboard(curId);
      if (this.mode !== "dashboard" || this.targetId !== curId) return;
      this.dashboard = this.draftConfig ? { ...dash, config: this.draftConfig } : dash;
      const res = await api.fetchDashboardData(curId, this.linkParams, this.dashboard.config, { page_index: this.biPageIdx });
      if (this.mode !== "dashboard" || this.targetId !== curId) return;
      this.dashboardData = res.datasets || {};
      this.dashboardParams = res.params || [];
      this._loadedBiPages = new Set([this.biPageIdx]);

      // 必须先停止旧定时器与旧运行时，再渲染新大屏视图（避免刚建好的 ScreenRuntime/SSE/ResizeObserver 被立刻销毁）
      this.stopTimers();
      this.renderDashboardView();
      this._bindVisibilityResume();

      const canvasCfg = (this.dashboard.config || {}).canvas || {};
      const sec = Number(canvasCfg.refreshSec || 0);
      if (sec >= 5) {
        this._refreshTimer = setInterval(async () => {
          if (document.hidden) { this._rtPendingWhileHidden = true; return; }
          const panel = document.getElementById("view-preview");
          if (!panel || !panel.classList.contains("active") || this.mode !== "dashboard" || this.targetId !== curId) { this.stopTimers(); return; }
          const latest = await api.fetchDashboardData(curId, this.linkParams, this.dashboard.config, { page_index: this.biPageIdx });
          if (this.mode !== "dashboard" || this.targetId !== curId) return;
          this.dashboardData = { ...this.dashboardData, ...(latest.datasets || {}) };
          this.renderDashboardView();
        }, sec * 1000);
      }

      const pages = (this.dashboard.config || {}).pages || [];
      const cSec = Number(canvasCfg.carouselSec || 0);
      if (pages.length > 1 && cSec >= 5) {
        this._carouselTimer = setInterval(async () => {
          if (document.hidden) return;
          const panel = document.getElementById("view-preview");
          if (!panel || !panel.classList.contains("active") || this.mode !== "dashboard") { this.stopTimers(); return; }
          this.biPageIdx = (this.biPageIdx + 1) % pages.length;
          await this._ensureBiPageLoaded(this.biPageIdx);
          this.renderDashboardView();
        }, cSec * 1000);
      }
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async _ensureBiPageLoaded(pageIdx) {
    if (!this.dashboard) return;
    if (this._loadedBiPages?.has(pageIdx)) return;
    try {
      const res = await api.fetchDashboardData(this.targetId, this.linkParams, this.dashboard.config, { page_index: pageIdx });
      this.dashboardData = { ...(this.dashboardData || {}), ...(res.datasets || {}) };
      if (!this._loadedBiPages) this._loadedBiPages = new Set();
      this._loadedBiPages.add(pageIdx);
    } catch { /* ignore */ }
  }

  _bindVisibilityResume() {
    if (this._visBound) return;
    this._visBound = true;
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && this._rtPendingWhileHidden) {
        this._rtPendingWhileHidden = false;
        this._handleRealtimeDatasetUpdate("*");
      }
    });
  }

  rerender() {
    if (this.mode === "report" && this.renderedReport) this.renderReportView();
    if (this.mode === "dashboard" && this.dashboard) this.renderDashboardView();
    if (this.mode === "document" && this.renderedDoc) this.renderDocumentView();
    if (this.mode === "portal") this._syncPortalDeviceMode();
  }

  /** 弹出类 Excel 列筛选与升降序排序浮窗（支持搜索、全选/反选、升序/降序、清除此列） */
  _openAutoFilterPopover(sheet, dataRowIndices, colIdx, anchorEl) {
    this._closeAutoFilterPopover();
    const escH = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    const uniqVals = [...new Set(dataRowIndices.map((r) => String(((sheet.cells || {})[`${r},${colIdx}`] || {}).display ?? "").trim()))].sort((a, b) =>
      a.localeCompare(b, "zh-CN")
    );
    const curSet = this.afFilters.get(colIdx) || new Set(uniqVals);

    const pop = document.createElement("div");
    pop.id = "rptAfPopover";
    pop.className = "af-popover no-print";
    pop.innerHTML = `
      <div style="display:flex;gap:4px;">
        <button type="button" class="btn btn-xs ${this.afSort?.col === colIdx && this.afSort.dir === "asc" ? "btn-primary" : ""}" data-af-sort="asc" style="flex:1;">▲ 升序</button>
        <button type="button" class="btn btn-xs ${this.afSort?.col === colIdx && this.afSort.dir === "desc" ? "btn-primary" : ""}" data-af-sort="desc" style="flex:1;">▼ 降序</button>
      </div>
      <input class="ctrl-input" id="afSearchInp" style="height:24px;" placeholder="搜索值..." />
      <label class="af-val-item" style="font-weight:600;border-bottom:1px solid var(--border-subtle);padding-bottom:4px;">
        <input type="checkbox" id="afChkAll" ${curSet.size >= uniqVals.length ? "checked" : ""} /> 全选 (${uniqVals.length})
      </label>
      <div class="af-val-list" id="afValList">
        ${uniqVals
          .map(
            (v) => `<label class="af-val-item" data-af-txt="${escH(v.toLowerCase())}">
              <input type="checkbox" class="af-val-chk" value="${escH(v)}" ${curSet.has(v) ? "checked" : ""} />
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escH(v || "（空白）")}</span>
            </label>`
          )
          .join("")}
      </div>
      <div style="display:flex;justify-content:space-between;gap:6px;">
        <button type="button" class="btn btn-xs btn-ghost" id="afClearCol">清除</button>
        <button type="button" class="btn btn-xs btn-primary" id="afApplyCol">确定</button>
      </div>`;

    document.body.appendChild(pop);
    const rect = anchorEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 230));
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 310));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    const onOutside = (e) => {
      if (!pop.contains(e.target) && e.target !== anchorEl) {
        pop.remove();
        window.removeEventListener("mousedown", onOutside, true);
      }
    };
    window.addEventListener("mousedown", onOutside, true);

    pop.querySelectorAll("[data-af-sort]").forEach((b) => {
      b.addEventListener("click", () => {
        const dir = b.dataset.afSort;
        this.afSort = this.afSort?.col === colIdx && this.afSort.dir === dir ? null : { col: colIdx, dir };
        pop.remove();
        window.removeEventListener("mousedown", onOutside, true);
        this.renderReportView();
      });
    });

    const searchInp = pop.querySelector("#afSearchInp");
    searchInp?.addEventListener("input", () => {
      const q = searchInp.value.trim().toLowerCase();
      pop.querySelectorAll("#afValList [data-af-txt]").forEach((row) => {
        row.style.display = !q || row.dataset.afTxt.includes(q) ? "" : "none";
      });
    });

    const chkAll = pop.querySelector("#afChkAll");
    chkAll?.addEventListener("change", () => {
      pop.querySelectorAll("#afValList .af-val-chk").forEach((c) => {
        if (c.closest("[data-af-txt]")?.style.display !== "none") c.checked = chkAll.checked;
      });
    });

    pop.querySelector("#afClearCol")?.addEventListener("click", () => {
      this.afFilters.delete(colIdx);
      if (this.afSort?.col === colIdx) this.afSort = null;
      pop.remove();
      window.removeEventListener("mousedown", onOutside, true);
      this.renderReportView();
    });

    pop.querySelector("#afApplyCol")?.addEventListener("click", () => {
      const checked = new Set([...pop.querySelectorAll("#afValList .af-val-chk:checked")].map((c) => c.value));
      if (checked.size >= uniqVals.length) this.afFilters.delete(colIdx);
      else this.afFilters.set(colIdx, checked);
      this.reportPageNum = 1;
      pop.remove();
      window.removeEventListener("mousedown", onOutside, true);
      this.renderReportView();
    });
  }

  _escAttr(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  _safeHref(u) {
    const s = String(u || "").trim();
    return /^(https?:\/\/|mailto:|\/(?!\/)|\.\/)/i.test(s) ? s : "";
  }

  /** 供外部嵌入 SDK report:export 调用的公共报表导出入口 */
  async exportReport(fmt = "xlsx") {
    const f = String(fmt || "xlsx").toLowerCase();
    const ext = f === "xlsx_fast" ? "xlsx" : f;
    const baseName = (this.renderedReport && this.renderedReport.report && this.renderedReport.report.name) || "report";
    const chart_images = ["pdf", "docx", "ofd"].includes(f)
      ? captureChartImagesFromDom(document.getElementById("previewContainer") || document)
      : undefined;
    await api.downloadReportExport(
      this.targetId,
      { format: f, params: this.runtimeParams, config: this.draftConfig, sheet_index: this.activeSheetIdx, chart_images },
      `${baseName}.${ext}`
    );
  }

  /** 供外部嵌入 SDK report:export 调用的公共文档导出入口 */
  async exportDocument(fmt = "docx") {
    const f = String(fmt || "docx").toLowerCase();
    const baseName = (this.renderedDoc && this.renderedDoc.document && this.renderedDoc.document.name) || "document";
    const chart_images = captureChartImagesFromDom(document.getElementById("previewContainer") || document);
    await api.downloadDocumentExport(
      this.targetId,
      { format: f, params: this.runtimeParams, config: this.draftConfig, chart_images },
      `${baseName}.${f}`
    );
  }

  /** 通用查询参数栏（报表 & 文档预览共享）：支持 text / select / multi_select / date / date_range 以及 {value,label} 字典选项 */
  _renderParamsBar(pBar, params, onQuery, onReset) {
    if (!pBar) return;
    const esc = (s) => this._escAttr(s);
    const normOpt = (o) => (o && typeof o === "object" ? { v: String(o.value ?? ""), l: String(o.label ?? o.value ?? "") } : { v: String(o ?? ""), l: String(o ?? "") });
    const backBtnHtml = this.drillStack.length
      ? `<button class="btn btn-xs" id="btnDrillBack">${t("act.drillBack")} (${this.drillStack.length})</button>`
      : "";
    if (!Array.isArray(params) || !params.length) {
      pBar.innerHTML = backBtnHtml;
      document.getElementById("btnDrillBack")?.addEventListener("click", () => this._goBackDrill());
      return;
    }
    pBar.innerHTML =
      backBtnHtml +
      params
        .map((p) => {
          const val = this.runtimeParams[p.name] ?? p.default ?? "";
          const pName = esc(p.name);
          const pLabel = esc(p.label || p.name);
          if (p.type === "select" && Array.isArray(p.options)) {
            const opts = p.options
              .map((raw) => {
                const { v, l } = normOpt(raw);
                return `<option value="${esc(v)}" ${v === String(val) ? "selected" : ""}>${v === "" ? `${pLabel}: ${t("msg.all")}` : esc(l)}</option>`;
              })
              .join("");
            return `<select class="ctrl-select" data-rparam="${pName}" style="width:122px;">${opts}</select>`;
          }
          if (p.type === "multi_select") {
            const opts = Array.isArray(p.options) ? p.options.map(normOpt).filter((o) => o.v !== "") : [];
            const chosen = Array.isArray(val) ? new Set(val.map(String)) : new Set(String(val || "").split(",").map((s) => s.trim()).filter(Boolean));
            return `<div class="param-multi-box" data-rmulti="${pName}" title="${pLabel}">
              <span style="font-size:11px;color:var(--text-secondary);">${pLabel}:</span>
              ${opts.map((o) => `<label class="param-multi-item"><input type="checkbox" value="${esc(o.v)}" ${chosen.has(o.v) ? "checked" : ""} />${esc(o.l)}</label>`).join("") || "—"}
            </div>`;
          }
          if (p.type === "date") {
            return `<input type="date" class="ctrl-input mono" data-rparam="${pName}" value="${esc(val)}" title="${pLabel}" style="width:124px;" />`;
          }
          if (p.type === "date_range") {
            const [sVal = "", eVal = ""] = String(val || "").split("|");
            return `<span class="param-date-range" data-rrange="${pName}" title="${pLabel}">
              <input type="date" class="ctrl-input mono" data-range-s value="${esc(sVal)}" style="width:118px;" />
              <span style="font-size:11px;color:var(--text-tertiary);">~</span>
              <input type="date" class="ctrl-input mono" data-range-e value="${esc(eVal)}" style="width:118px;" />
            </span>`;
          }
          return `<input class="ctrl-input" data-rparam="${pName}" value="${esc(val)}" placeholder="${pLabel}" style="width:105px;" />`;
        })
        .join("") +
      `<button class="btn btn-primary" id="btnPreviewQuery">${t("act.query")}</button>` +
      `<button class="btn" id="btnPreviewReset">${t("act.reset")}</button>` +
      `<span class="toolbar-inline" id="queryPresetWrap" style="gap:4px;margin-left:4px;"></span>`;

    const collectParams = () => {
      const collected = { ...this.runtimeParams };
      pBar.querySelectorAll("[data-rparam]").forEach((el) => { collected[el.dataset.rparam] = el.value; });
      pBar.querySelectorAll("[data-rmulti]").forEach((box) => {
        const vals = [...box.querySelectorAll("input:checked")].map((i) => i.value);
        collected[box.dataset.rmulti] = vals;
      });
      pBar.querySelectorAll("[data-rrange]").forEach((box) => {
        const s = box.querySelector("[data-range-s]")?.value || "";
        const e = box.querySelector("[data-range-e]")?.value || "";
        collected[box.dataset.rrange] = s || e ? `${s}|${e}` : "";
      });
      return collected;
    };

    document.getElementById("btnDrillBack")?.addEventListener("click", () => this._goBackDrill());
    document.getElementById("btnPreviewQuery").addEventListener("click", () => {
      this.runtimeParams = collectParams();
      onQuery();
    });
    document.getElementById("btnPreviewReset").addEventListener("click", () => {
      this.runtimeParams = {};
      onReset();
    });
    this._attachQueryPresets(pBar.querySelector("#queryPresetWrap"), collectParams, (newP) => {
      this.runtimeParams = { ...newP };
      onQuery();
    });

    // 级联查询参数：当报表存在多个下拉参数时，切换任一下拉自动拉取最新级联候选集
    const selectEls = [...pBar.querySelectorAll("select[data-rparam]")];
    if (this.mode === "report" && selectEls.length >= 2 && this.targetId) {
      selectEls.forEach((sel) => {
        sel.addEventListener("change", async () => {
          const curP = { ...this.runtimeParams };
          pBar.querySelectorAll("[data-rparam]").forEach((el) => { curP[el.dataset.rparam] = el.value; });
          try {
            const optRes = await api.getReportParamOptions(this.targetId, curP, this.draftConfig);
            const optMap = (optRes && optRes.options) || {};
            selectEls.forEach((targetSel) => {
              const pname = targetSel.dataset.rparam;
              if (pname === sel.dataset.rparam || !Array.isArray(optMap[pname])) return;
              const prevVal = targetSel.value;
              const meta = params.find((x) => x.name === pname) || {};
              targetSel.innerHTML = optMap[pname]
                .map((raw) => {
                  const { v, l } = normOpt(raw);
                  return `<option value="${v.replace(/"/g, "&quot;")}" ${v === prevVal ? "selected" : ""}>${v === "" ? `${meta.label || pname}: ${t("msg.all")}` : l}</option>`;
                })
                .join("");
            });
          } catch { /* ignore cascade errors */ }
        });
      });
    }
  }

  renderReportView() {
    const r = this.renderedReport;
    document.getElementById("previewTypeBadge").textContent = "REPORT";
    document.getElementById("previewTitle").textContent = (r.report && r.report.name) || "—";

    const pBar = document.getElementById("previewParamsBar");
    this._renderParamsBar(pBar, r.params || [], () => this.runReport(), () => this.runReport());

    const sheets = r.sheets || [];
    const sheet = sheets[this.activeSheetIdx] || sheets[0];
    const hasWriteback = Boolean(sheet && sheet.writeback && sheet.writeback.enabled);
    const isShare = document.body.classList.contains("share-mode");

    const hasMasterDetail = Boolean(hasWriteback && sheet.writeback.detailTable && sheet.writeback.detailFkField);
    const hasAfActive = this.afFilters.size > 0 || Boolean(this.afSort);
    const eBar = document.getElementById("previewExportBar");
    eBar.innerHTML = `
      ${this._renderRealtimeControlHtml()}
      ${hasWriteback && !isShare ? `<input type="file" id="fillImportFileInp" accept=".xlsx,.csv" style="display:none;" /><button class="btn" id="btnAddFillRow">+新增行</button>${hasMasterDetail ? `<button class="btn" id="btnMasterDetailFill">主子表</button>` : ""}<button class="btn" id="btnFillImportExcel" title="上传 Excel/CSV 批量导入填报">导入</button><button class="btn" id="btnWbHistory" title="查看填报写回历史并支持一键撤销">历史</button><button class="btn" id="btnSubmitApproval" title="提交至运维中心审批入库">提交审核</button><button class="btn btn-primary" id="btnSubmitFill">${t("act.writeback")}</button>` : ""}
      <button class="btn ${this.autoFilterEnabled ? "btn-active" : ""}" id="btnPrevAutoFilter" title="开启 / 关闭表头交互筛选与排序">筛选${hasAfActive ? " ●" : ""}</button>
      ${hasAfActive ? `<button class="btn btn-ghost" id="btnPrevClearFilter" title="清除全部筛选与排序">清筛选</button>` : ""}
      <div class="btn-drop-wrap" data-drop-wrap>
        <button type="button" class="btn" data-drop-trigger>导出 ▾</button>
        <div class="btn-drop-menu">
          <button class="btn" id="btnExpXlsx">${t("act.exportXlsx")}</button>
          <button class="btn" id="btnExpXlsxFast">${t("act.exportXlsxFast")}</button>
          <button class="btn" id="btnExpPdf">PDF</button>
          <button class="btn" id="btnExpOfd" title="导出国家标准 OFD 版式文件">OFD (国标)</button>
          <button class="btn" id="btnExpDocx">Word (.docx)</button>
          <button class="btn" id="btnExpCsv">${t("act.exportCsv")}</button>
          <button class="btn" id="btnExpHtml">${t("act.exportHtml")}</button>
          <button class="btn" id="btnExpRptPng">PNG 图片</button>
          <button class="btn" id="btnBatchSplitExport" title="按参数字段值列表批量拆分导出 ZIP">批量拆出 ZIP</button>
        </div>
      </div>
      <div class="btn-drop-wrap" data-drop-wrap>
        <button type="button" class="btn btn-primary" data-drop-trigger>打印 ▾</button>
        <div class="btn-drop-menu">
          <button class="btn" id="btnPrintReport">${t("act.print")}</button>
          <button class="btn" id="btnSilentPrint" title="静默直连本地打印机">直连打印</button>
          <button class="btn" id="btnPrintCalibrate" title="毫米级套打偏移与跨页重复表头校准">毫米校准</button>
        </div>
      </div>
      ${!isShare ? `<button class="btn" id="btnPrevShare">${t("act.share")}</button>` : ""}
    `;
    eBar.querySelectorAll("[data-drop-trigger]").forEach((trBtn) => {
      trBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const wrap = trBtn.closest("[data-drop-wrap]");
        const wasOpen = wrap?.classList.contains("open");
        eBar.querySelectorAll("[data-drop-wrap].open").forEach((w) => w.classList.remove("open"));
        if (!wasOpen) wrap?.classList.add("open");
      });
    });
    if (this._docDropClickHandler) {
      document.removeEventListener("click", this._docDropClickHandler);
    }
    this._docDropClickHandler = () => {
      document.getElementById("previewExportBar")?.querySelectorAll("[data-drop-wrap].open").forEach((w) => w.classList.remove("open"));
    };
    document.addEventListener("click", this._docDropClickHandler);
    this._bindRealtimeControl();
    this._syncRealtimeSubscription();

    const doExport = async (fmt, ext) => {
      try {
        showToast(t("msg.exported"), "ok");
        const baseName = (r.report && r.report.name) || "report";
        const chart_images = ["pdf", "docx", "ofd"].includes(fmt)
          ? captureChartImagesFromDom(document.getElementById("previewContainer") || document)
          : undefined;
        await api.downloadReportExport(
          this.targetId,
          { format: fmt, params: this.runtimeParams, config: this.draftConfig, sheet_index: this.activeSheetIdx, chart_images },
          `${baseName}.${ext}`
        );
      } catch (err) { showToast(err.message, "danger"); }
    };

    document.getElementById("btnPrevAutoFilter")?.addEventListener("click", () => {
      this._closeAutoFilterPopover();
      this.autoFilterEnabled = !this.autoFilterEnabled;
      if (!this.autoFilterEnabled) {
        this.afFilters.clear();
        this.afSort = null;
      }
      this.renderReportView();
    });
    document.getElementById("btnPrevClearFilter")?.addEventListener("click", () => {
      this._closeAutoFilterPopover();
      this.afFilters.clear();
      this.afSort = null;
      this.renderReportView();
    });
    document.getElementById("btnExpXlsx").addEventListener("click", () => doExport("xlsx", "xlsx"));
    document.getElementById("btnExpXlsxFast").addEventListener("click", () => doExport("xlsx_fast", "xlsx"));
    document.getElementById("btnExpPdf").addEventListener("click", () => doExport("pdf", "pdf"));
    document.getElementById("btnExpOfd")?.addEventListener("click", () => doExport("ofd", "ofd"));
    document.getElementById("btnExpDocx").addEventListener("click", () => doExport("docx", "docx"));
    document.getElementById("btnPrintCalibrate")?.addEventListener("click", () => {
      const curSetup = {
        ...(r.printConfig || {}),
        repeatHeaderRows: sheet.repeatHeaderRows || 0,
        repeatFooterRows: sheet.repeatFooterRows || 0,
        pageBreakRows: sheet.pageBreakRows || [],
      };
      openPrintCalibrationModal(this.ctx, curSetup, (next) => {
        if (!this.draftConfig) this.draftConfig = JSON.parse(JSON.stringify(r.report?.config || {}));
        this.draftConfig.printConfig = { ...(this.draftConfig.printConfig || {}), offsetXmm: next.offsetXmm, offsetYmm: next.offsetYmm };
        const s0 = (this.draftConfig.sheets || [])[this.activeSheetIdx];
        if (s0) {
          s0.repeatHeaderRows = next.repeatHeaderRows;
          s0.repeatFooterRows = next.repeatFooterRows;
          s0.pageBreakRows = next.pageBreakRows;
        }
      });
    });
    document.getElementById("btnExpCsv").addEventListener("click", () => doExport("csv", "csv"));
    document.getElementById("btnExpHtml").addEventListener("click", () => doExport("html", "html"));
    document.getElementById("btnExpRptPng").addEventListener("click", () => {
      const paper = document.querySelector("#previewContainer .print-paper");
      if (exportReportPaperPng(paper, `${(r.report && r.report.name) || "report"}.png`)) showToast(t("msg.exported"), "ok");
    });
    document.getElementById("btnBatchSplitExport")?.addEventListener("click", () => {
      this._openBatchSplitExportModal("report", (r.report && r.report.name) || "report", r.params || []);
    });
    document.getElementById("btnWbHistory")?.addEventListener("click", () => {
      if (sheet.writeback?.table) this._openWritebackHistoryModal(sheet.writeback.table, sheet.writeback.datasourceId || null);
    });
    document.getElementById("btnSubmitApproval")?.addEventListener("click", async () => {
      const wb = sheet.writeback;
      if (!wb?.table) return;
      if (document.querySelector("#previewContainer .wb-invalid")) {
        showToast("存在未通过格式/范围校验的单元格，请修正后再提交审核", "warn");
        return;
      }
      const changes = [...this.dirtyFillMap.values()];
      const deletes = [...this.pendingDeletes.values()];
      if (!changes.length && !deletes.length) {
        showToast("暂无待送审修改项", "info");
        return;
      }
      const rules = Object.entries(wb.fieldRules || {}).map(([field, cfg]) => ({
        field,
        required: !!cfg.required,
        pattern: cfg.pattern || "",
        min: cfg.min != null ? Number(cfg.min) : null,
        max: cfg.max != null ? Number(cfg.max) : null,
      }));
      try {
        const res = await api.submitWritebackApproval({
          report_id: this.targetId || 0,
          table: wb.table,
          pk_field: wb.pkField || "id",
          datasource_id: wb.datasourceId || null,
          changes,
          inserts: [],
          deletes,
          status: "pending",
          rules,
        });
        this.dirtyFillMap.clear();
        this.pendingDeletes.clear();
        showToast(`已提交审核单 #${res.id}，请在「运维与调度 → 企业安全与审批」处理`, "ok");
      } catch (err) {
        showToast(`送审失败：${err.message}`, "danger");
      }
    });
    document.getElementById("btnPrintReport").addEventListener("click", () => window.print());
    document.getElementById("btnSilentPrint")?.addEventListener("click", () => this._triggerSilentPrint("report"));
    document.getElementById("btnPrevShare")?.addEventListener("click", () => {
      if (this.ctx.onShare) this.ctx.onShare("report", this.targetId);
    });
    const fillImpInp = document.getElementById("fillImportFileInp");
    document.getElementById("btnFillImportExcel")?.addEventListener("click", () => fillImpInp?.click());
    fillImpInp?.addEventListener("change", async () => {
      const file = fillImpInp.files?.[0];
      fillImpInp.value = "";
      if (!file || !sheet.writeback) return;
      try {
        const res = await api.fillImportExcel(this.targetId, file, sheet.writeback.editableFields || [], sheet.writeback.pkField || "id");
        const chCnt = res.changes?.length || 0;
        const insCnt = res.inserts?.length || 0;
        if (!chCnt && !insCnt) { showToast("未解析到可写回数据行", "warn"); return; }
        const sampleCols = (res.matched_columns || []).slice(0, 6);
        const sampleRows = (res.inserts || []).slice(0, 8);
        const doCommit = async () => {
          const wb = await api.submitWriteback(sheet.writeback.table, sheet.writeback.pkField || "id", res.changes || [], res.inserts || [], []);
          showToast(`Excel 批导完成：更新 ${wb.updated} 行，新增 ${wb.inserted} 行`, "ok");
          await this.runReport();
        };
        if (this.ctx.openModal) {
          this.ctx.openModal(
            `Excel 批导写回确认 · ${file.name}`,
            `<div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
              <div>目标表：<strong class="mono">${sheet.writeback.table}</strong> · 匹配列：<span class="mono">${sampleCols.join(", ") || "—"}</span></div>
              <div>将更新 <strong>${chCnt}</strong> 处单元格，新增 <strong>${insCnt}</strong> 条记录${(res.unmatched_columns || []).length ? `（忽略未匹配列：${res.unmatched_columns.join(", ")}）` : ""}。</div>
              ${sampleRows.length && sampleCols.length ? `<div class="table-wrap" style="max-height:180px;border:1px solid var(--border-subtle);"><table class="data-table"><thead><tr>${sampleCols.map((c) => `<th class="mono">${c}</th>`).join("")}</tr></thead><tbody>${sampleRows.map((r) => `<tr>${sampleCols.map((c) => `<td>${String(r[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : ""}
            </div>`,
            `<button class="btn" id="mdlImpCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlImpOk">确认写回</button>`
          );
          document.getElementById("mdlImpCancel")?.addEventListener("click", this.ctx.closeModal);
          document.getElementById("mdlImpOk")?.addEventListener("click", async () => {
            this.ctx.closeModal();
            try { await doCommit(); } catch (e) { showToast(e.message, "danger"); }
          });
        } else {
          await doCommit();
        }
      } catch (err) { showToast(err.message, "danger"); }
    });
    document.getElementById("btnMasterDetailFill")?.addEventListener("click", () => {
      const wb = sheet.writeback;
      if (!wb || !wb.detailTable || !this.ctx.openModal) return;
      const mFields = wb.editableFields || [];
      const dFields = (wb.detailFields && wb.detailFields.length) ? wb.detailFields : ["item_name", "qty"];
      const detRows = [Object.fromEntries(dFields.map((f) => [f, ""]))];
      const paintMd = () => {
        this.ctx.openModal(
          `主子表联动录入 · ${wb.table} + ${wb.detailTable}`,
          `<div style="display:flex;flex-direction:column;gap:8px;">
            <div class="prop-title" style="margin:0;">主单 (${wb.table})</div>
            <div class="prop-grid" style="grid-template-columns:96px 1fr;">
              ${mFields.map((f) => `<label class="mono">${f}</label><input class="ctrl-input" data-md-mf="${f}" />`).join("")}
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span class="prop-title" style="margin:0;">子明细 (${wb.detailTable} · FK=${wb.detailFkField})</span>
              <button type="button" class="btn btn-xs" id="btnMdAddDet">+明细行</button>
            </div>
            <div class="table-wrap" style="max-height:170px;border:1px solid var(--border-subtle);">
              <table class="data-table meta-inline-table">
                <thead><tr>${dFields.map((f) => `<th class="mono">${f}</th>`).join("")}<th style="width:32px;"></th></tr></thead>
                <tbody id="mdDetBody">
                  ${detRows.map((row, ri) => `<tr data-md-ri="${ri}">${dFields.map((f) => `<td class="meta-cell-edit"><input data-md-df="${f}" value="${String(row[f] ?? "").replace(/"/g, "&quot;")}" /></td>`).join("")}<td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-md-del="${ri}">✕</button></td></tr>`).join("")}
                </tbody>
              </table>
            </div>
          </div>`,
          `<button class="btn" id="mdlMdCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlMdOk">单事务提交</button>`
        );
        const syncDet = () => {
          document.querySelectorAll("#mdDetBody tr[data-md-ri]").forEach((tr) => {
            const ri = Number(tr.dataset.mdRi);
            tr.querySelectorAll("[data-md-df]").forEach((inp) => {
              const v = inp.value.trim();
              detRows[ri][inp.dataset.mdDf] = v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v;
            });
          });
        };
        document.getElementById("btnMdAddDet")?.addEventListener("click", () => {
          syncDet();
          detRows.push(Object.fromEntries(dFields.map((f) => [f, ""])));
          paintMd();
        });
        document.querySelectorAll("[data-md-del]").forEach((b) => {
          b.addEventListener("click", () => { syncDet(); detRows.splice(Number(b.dataset.mdDel), 1); paintMd(); });
        });
        document.getElementById("mdlMdCancel")?.addEventListener("click", this.ctx.closeModal);
        document.getElementById("mdlMdOk")?.addEventListener("click", async () => {
          syncDet();
          const mRec = {};
          document.querySelectorAll("[data-md-mf]").forEach((inp) => {
            const v = inp.value.trim();
            mRec[inp.dataset.mdMf] = v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v;
          });
          try {
            const r = await api.submitMasterDetailWriteback({
              master: { table: wb.table, pk_field: wb.pkField || "id", action: "insert", record: mRec },
              details: [{ table: wb.detailTable, fk_field: wb.detailFkField, pk_field: "id", inserts: detRows.filter((row) => Object.values(row).some((x) => x !== "")) }],
            });
            this.ctx.closeModal();
            showToast(`主子表已提交 (主ID=${r.master_pk}, 明细=${r.details?.[0]?.inserted || 0}行)`, "ok");
            await this.runReport();
          } catch (err) { showToast(err.message, "danger"); }
        });
      };
      paintMd();
    });
    document.getElementById("btnAddFillRow")?.addEventListener("click", () => {
      if (!sheet.writeback || !this.ctx.openModal) return;
      const fields = sheet.writeback.editableFields || [];
      this.ctx.openModal(
        `新增记录 · ${sheet.writeback.table}`,
        `<div class="prop-grid" style="grid-template-columns:100px 1fr;">
          ${fields.map((f) => `<label class="mono">${f}</label><input class="ctrl-input" data-new-fld="${f}" />`).join("")}
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlAddRowOk">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlAddRowOk").addEventListener("click", async () => {
        const rec = {};
        document.querySelectorAll("[data-new-fld]").forEach((inp) => {
          const v = inp.value.trim();
          rec[inp.dataset.newFld] = v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v;
        });
        try {
          await api.submitWriteback(sheet.writeback.table, sheet.writeback.pkField || "id", [], [rec], []);
          this.ctx.closeModal();
          showToast(t("msg.saved"), "ok");
          await this.runReport();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    document.getElementById("btnSubmitFill")?.addEventListener("click", async () => {
      if ((!this.dirtyFillMap.size && !this.pendingDeletes.size) || !sheet.writeback) return;
      const badEl = document.querySelector("#previewContainer .wb-invalid");
      if (badEl) {
        badEl.focus();
        showToast("存在未通过校验的填报单元格（已标红）", "danger");
        return;
      }
      try {
        const res = await api.submitWriteback(
          sheet.writeback.table,
          sheet.writeback.pkField || "id",
          [...this.dirtyFillMap.values()],
          [],
          [...this.pendingDeletes]
        );
        this.pendingDeletes.clear();
        showToast(`${t("msg.saved")} (改${res.updated} 删${res.deleted || 0})`, "ok");
        await this.runReport();
      } catch (err) { showToast(err.message, "danger"); }
    });

    const box = document.getElementById("previewContainer");
    if (!sheet) { box.innerHTML = `<div class="empty-cell">${t("msg.noData")}</div>`; return; }

    const merges = sheet.merges || [];
    const mergeMap = new Map();
    const covered = new Set();
    merges.forEach((m) => {
      mergeMap.set(`${m.r1},${m.c1}`, { rs: m.r2 - m.r1 + 1, cs: m.c2 - m.c1 + 1 });
      for (let rr = m.r1; rr <= m.r2; rr++) {
        for (let cc = m.c1; cc <= m.c2; cc++) {
          if (rr !== m.r1 || cc !== m.c1) covered.add(`${rr},${cc}`);
        }
      }
    });

    const cols = sheet.cols || 1;
    const rows = sheet.rows || 1;
    const hiddenRowSet = new Set(sheet.hiddenRows || []);
    const hiddenColSet = new Set(sheet.hiddenCols || []);
    const freezeRow = Number((sheet.freeze || {}).row || 0);
    const freezeCol = Number((sheet.freeze || {}).col || 0);
    const colWidthsArr = Array.from({ length: cols }, (_, c) => Number((sheet.colWidths || {})[String(c)] || 100));
    const colLeftOffsets = [];
    let accLeft = 0;
    for (let c = 0; c < cols; c++) {
      colLeftOffsets.push(accLeft);
      if (!hiddenColSet.has(c)) accLeft += colWidthsArr[c];
    }
    const visibleColIndices = Array.from({ length: cols }, (_, c) => c).filter((c) => !hiddenColSet.has(c));
    const colgroup =
      visibleColIndices.map((c) => `<col style="width:${colWidthsArr[c]}px">`).join("") +
      (hasWriteback && !isShare ? `<col style="width:32px">` : "");

    const repeatHdr = Number(sheet.repeatHeaderRows || 0);
    // 探测表头行用于表头交互筛选与升降序排序（AutoFilter），自动保留表头行上方标题与底部总计行不动
    let afHeaderRow = -1;
    let afDataRowIndices = [];
    if (this.autoFilterEnabled && rows >= 2) {
      if (freezeRow > 0) afHeaderRow = freezeRow - 1;
      else if (repeatHdr > 0) afHeaderRow = repeatHdr - 1;
      else {
        for (let rr = 0; rr < Math.min(4, rows - 1); rr++) {
          if (hiddenRowSet.has(rr)) continue;
          let filledCols = 0;
          let fullSpan = false;
          for (const cc of visibleColIndices) {
            const sp = mergeMap.get(`${rr},${cc}`);
            if (sp && sp.cs >= Math.max(2, visibleColIndices.length - 1)) { fullSpan = true; break; }
            const txt = String(((sheet.cells || {})[`${rr},${cc}`] || {}).display ?? "").trim();
            if (txt) filledCols++;
          }
          if (!fullSpan && filledCols >= 2) { afHeaderRow = rr; break; }
        }
      }
    }

    // 构建经过表头筛选/排序与大数据分页后的可见行序列
    const pSize = Number(this.reportPageSize || 0);
    let visibleRowIndices = [];
    let totalPages = 1;
    if (afHeaderRow >= 0) {
      const topFixed = [];
      for (let r0 = 0; r0 <= afHeaderRow; r0++) if (!hiddenRowSet.has(r0)) topFixed.push(r0);
      const rawData = [];
      const tailFixed = [];
      for (let r1 = afHeaderRow + 1; r1 < rows; r1++) {
        if (hiddenRowSet.has(r1)) continue;
        // 识别尾部汇总/合计/总计行，避免被排序打乱到数据中间
        const firstTexts = visibleColIndices.slice(0, 3).map((cc) => String(((sheet.cells || {})[`${r1},${cc}`] || {}).display ?? "")).join(" ");
        if (/合计|总计|汇总|小计/.test(firstTexts) && r1 >= rows - 2) tailFixed.push(r1);
        else rawData.push(r1);
      }
      afDataRowIndices = rawData;

      let filtered = rawData.filter((rIdx) => {
        for (const [colIdx, allowedSet] of this.afFilters.entries()) {
          const val = String(((sheet.cells || {})[`${rIdx},${colIdx}`] || {}).display ?? "").trim();
          if (!allowedSet.has(val)) return false;
        }
        return true;
      });
      if (this.afSort) {
        const { col: sCol, dir } = this.afSort;
        const mul = dir === "desc" ? -1 : 1;
        filtered = [...filtered].sort((ra, rb) => {
          const ca = (sheet.cells || {})[`${ra},${sCol}`] || {};
          const cb = (sheet.cells || {})[`${rb},${sCol}`] || {};
          const na = typeof ca.raw === "number" ? ca.raw : Number(String(ca.display ?? "").replace(/[,¥$￥%\s]/g, ""));
          const nb = typeof cb.raw === "number" ? cb.raw : Number(String(cb.display ?? "").replace(/[,¥$￥%\s]/g, ""));
          const aIsNum = String(ca.display ?? "").trim() !== "" && !Number.isNaN(na);
          const bIsNum = String(cb.display ?? "").trim() !== "" && !Number.isNaN(nb);
          if (aIsNum && bIsNum) return (na - nb) * mul;
          return String(ca.display ?? "").localeCompare(String(cb.display ?? ""), "zh-CN") * mul;
        });
      }
      totalPages = pSize > 0 ? Math.max(1, Math.ceil(filtered.length / pSize)) : 1;
      this.reportPageNum = Math.min(Math.max(1, this.reportPageNum), totalPages);
      const pagedData = pSize > 0 ? filtered.slice((this.reportPageNum - 1) * pSize, this.reportPageNum * pSize) : filtered;
      visibleRowIndices = [...topFixed, ...pagedData, ...tailFixed];
    } else {
      const dataRowsCount = Math.max(0, rows - freezeRow);
      totalPages = pSize > 0 ? Math.max(1, Math.ceil(dataRowsCount / pSize)) : 1;
      this.reportPageNum = Math.min(Math.max(1, this.reportPageNum), totalPages);
      const rowStart = pSize > 0 ? freezeRow + (this.reportPageNum - 1) * pSize : freezeRow;
      const rowEnd = pSize > 0 ? Math.min(rows, rowStart + pSize) : rows;
      for (let r0 = 0; r0 < Math.min(freezeRow, rows); r0++) if (!hiddenRowSet.has(r0)) visibleRowIndices.push(r0);
      for (let r1 = rowStart; r1 < rowEnd; r1++) if (!hiddenRowSet.has(r1)) visibleRowIndices.push(r1);
    }

    const charts = sheet.charts || [];
    // 构建报表运行态单元格内嵌控件映射（key: "renderedRow,renderedCol"）
    const cellChartMap = new Map();
    const unanchoredInlineCharts = [];
    const floatCharts = [];
    charts.forEach((ch, idx) => {
      const mode = ch.layoutMode || "inline";
      if (mode === "float_front" || mode === "float_back") {
        floatCharts.push({ ch, idx });
      } else {
        const cr = ch.renderedRow != null ? Number(ch.renderedRow) : ch.cellRow != null ? Number(ch.cellRow) : null;
        const cc = ch.renderedCol != null ? Number(ch.renderedCol) : ch.cellCol != null ? Number(ch.cellCol) : null;
        if (cr != null && cc != null) {
          cellChartMap.set(`${cr},${cc}`, { ch, idx });
        } else {
          unanchoredInlineCharts.push({ ch, idx });
        }
      }
    });
    const hasBackWidget = floatCharts.some(({ ch }) => ch.layoutMode === "float_back");

    const pageBreakSet = new Set(sheet.pageBreakRows || []);
    let stickyTop = 0;
    let theadTrs = "";
    let trs = "";
    for (const row of visibleRowIndices) {
      const rh = Number((sheet.rowHeights || {})[String(row)] || 26);
      const isSticky = freezeRow > 0 && row < freezeRow;
      let tds = "";
      let rowPkVal = null;
      for (const col of visibleColIndices) {
        const key = `${row},${col}`;
        if (covered.has(key)) continue;
        const cell = (sheet.cells || {})[key] || { display: "", style: {} };
        const st = cell.style || {};
        if (cell.editable && cell.editable.pkValue != null) rowPkVal = cell.editable.pkValue;
        const isStickyCol = freezeCol > 0 && col < freezeCol;
        const css = [`text-align:${st.align || "left"}`];
        if (st.valign) css.push(`vertical-align:${st.valign}`);
        if (st.fontFamily) css.push(`font-family:${st.fontFamily}`);
        if (st.bold) css.push("font-weight:700");
        if (st.italic) css.push("font-style:italic");
        const decos = [];
        if (st.underline) decos.push("underline");
        if (st.strike) decos.push("line-through");
        if (decos.length) css.push(`text-decoration:${decos.join(" ")}`);
        if (st.fontSize) css.push(`font-size:${st.fontSize}px`);
        if (st.color) css.push(`color:${st.color}`);
        if (st.pattern && st.pattern !== "none") {
          const pCol = st.patternColor || "rgba(100,116,139,0.28)";
          const base = st.bg || "";
          const tail = base ? `, ${base}` : "";
          const patMap = {
            diag: `repeating-linear-gradient(45deg, ${pCol} 0 1px, transparent 1px 6px)${tail}`,
            rdiag: `repeating-linear-gradient(-45deg, ${pCol} 0 1px, transparent 1px 6px)${tail}`,
            grid: `repeating-linear-gradient(45deg, ${pCol} 0 1px, transparent 1px 7px), repeating-linear-gradient(-45deg, ${pCol} 0 1px, transparent 1px 7px)${tail}`,
            dots: `radial-gradient(${pCol} 1px, transparent 1px)${tail}`,
            horiz: `repeating-linear-gradient(0deg, ${pCol} 0 1px, transparent 1px 5px)${tail}`,
            vert: `repeating-linear-gradient(90deg, ${pCol} 0 1px, transparent 1px 5px)${tail}`,
          };
          css.push(`background:${patMap[st.pattern] || base}`);
          if (st.pattern === "dots") css.push("background-size:8px 8px");
        } else if (st.bg) css.push(`background:${st.bg}`);
        else if (cell.dataBarPct) css.push(`background:linear-gradient(90deg, rgba(37,99,235,0.16) ${cell.dataBarPct}%, transparent ${cell.dataBarPct}%)`);
        else if (isSticky || isStickyCol) css.push("background:#FFFFFF");
        const bCol = st.borderColor || "#CBD5E1";
        if (st.border) css.push(`border:1px solid ${bCol}`);
        const sideRule = (v) =>
          v === "double" ? `3px double ${bCol}` :
          v === "thick" ? `2px solid ${st.borderColor || "#334155"}` :
          v === "dashed" ? `1px dashed ${bCol}` :
          v ? `1px solid ${bCol}` : "";
        if (st.borderTop) css.push(`border-top:${sideRule(st.borderTop)}`);
        if (st.borderBottom) css.push(`border-bottom:${sideRule(st.borderBottom)}`);
        if (st.borderLeft) css.push(`border-left:${sideRule(st.borderLeft)}`);
        if (st.borderRight) css.push(`border-right:${sideRule(st.borderRight)}`);
        if (st.wrap) css.push("white-space:pre-wrap;word-break:break-word");
        else css.push("white-space:nowrap");
        if (st.indent) css.push(`padding-left:${8 + Number(st.indent) * 12}px`);
        if (st.textRotate === "vertical") css.push("writing-mode:vertical-rl;text-orientation:upright");
        if (isSticky) css.push(`top:${stickyTop}px`);
        if (isStickyCol) css.push(`left:${colLeftOffsets[col]}px`);

        const span = mergeMap.get(key);
        const spanAttrs = span ? `${span.rs > 1 ? ` rowspan="${span.rs}"` : ""}${span.cs > 1 ? ` colspan="${span.cs}"` : ""}` : "";
        const extraCls = [];
        if (isStickyCol) extraCls.push("sticky-col");
        if (cell.comment) extraCls.push("has-comment");
        if (cell.formulaError) extraCls.push("has-formula-err");
        const titleParts = [];
        if (cell.formulaError) titleParts.push(`公式错误: ${cell.formulaError}`);
        if (cell.comment) titleParts.push(String(cell.comment));
        const cmtTitleAttr = titleParts.length ? ` title="${titleParts.join("\n").replace(/"/g, "&quot;")}"` : "";

        const cwEntry = cellChartMap.get(key);
        if (cwEntry) {
          extraCls.push("has-cell-widget");
          const isImgCw = cwEntry.ch?.type === "image";
          const wrapCls = isImgCw ? "cell-widget-wrap is-image-wrap" : "cell-widget-wrap";
          const hostCls = isImgCw ? "cell-widget-canvas-host is-image-host" : "cell-widget-canvas-host";
          tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}"><div class="${wrapCls}"><div class="${hostCls}" id="rptEmbCh_${cwEntry.idx}"></div></div></td>`;
        } else if (cell.editable && !isShare) {
          const ed = cell.editable;
          const isNum = typeof cell.raw === "number";
          const reqAttr = ed.required ? ' data-wb-req="1"' : "";
          const minAttr = ed.min != null ? ` data-wb-min="${ed.min}"` : "";
          const maxAttr = ed.max != null ? ` data-wb-max="${ed.max}"` : "";
          extraCls.push("cell-fill");
          if (Array.isArray(ed.dictOptions) && ed.dictOptions.length) {
            const curV = String(cell.raw ?? "");
            const optHtml = ed.dictOptions
              .map((o) => `<option value="${String(o.value).replace(/"/g, "&quot;")}" ${String(o.value) === curV ? "selected" : ""}>${String(o.label).replace(/</g, "&lt;")}</option>`)
              .join("");
            tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}"><select data-wb-pk="${ed.pkValue}" data-wb-field="${ed.field}" data-wb-num="${isNum ? "1" : "0"}"${reqAttr}>${optHtml}</select></td>`;
          } else if (ed.inputType === "file" || ed.inputType === "image") {
            const curUrl = String(cell.raw ?? "");
            const safeFileHref = this._safeHref(curUrl);
            const pkEsc = this._escAttr(ed.pkValue);
            const fldEsc = this._escAttr(ed.field);
            tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}">
              <div style="display:flex;align-items:center;gap:4px;padding:0 4px;">
                <input type="hidden" data-wb-pk="${pkEsc}" data-wb-field="${fldEsc}" data-wb-num="0"${reqAttr} value="${this._escAttr(curUrl)}" />
                <input type="file" data-wb-file-inp="${pkEsc}:${fldEsc}" style="display:none;" ${ed.inputType === "image" ? 'accept="image/*"' : ""} />
                <button type="button" class="btn btn-xs" data-wb-file-btn="${pkEsc}:${fldEsc}">上传</button>
                <a data-wb-file-link="${pkEsc}:${fldEsc}" href="${safeFileHref ? this._escAttr(safeFileHref) : "#"}" target="_blank" rel="noopener noreferrer" style="font-size:11px;${safeFileHref ? "" : "display:none;"}">查看</a>
              </div>
            </td>`;
          } else if (ed.inputType === "region_cascade") {
            tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}"><input type="text" readonly data-wb-region="1" data-wb-pk="${ed.pkValue}" data-wb-field="${ed.field}" data-wb-num="0"${reqAttr} placeholder="选择省/市/区" style="cursor:pointer;" value="${String(cell.raw ?? "").replace(/"/g, "&quot;")}" /></td>`;
          } else {
            const inpType = ed.inputType === "date" ? "date" : "text";
            const patAttr = ed.pattern ? ` data-wb-pattern="${String(ed.pattern).replace(/"/g, "&quot;")}"` : "";
            tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}"><input type="${inpType}" class="${isNum ? "num mono" : ""}" data-wb-pk="${ed.pkValue}" data-wb-field="${ed.field}" data-wb-num="${isNum ? "1" : "0"}"${reqAttr}${minAttr}${maxAttr}${patAttr} value="${String(cell.raw ?? "").replace(/"/g, "&quot;")}" /></td>`;
          }
        } else if (st.diagonal) {
          const [topTxt, botTxt] = String(cell.display ?? "").split(/[\\/]/);
          extraCls.push("diag-cell");
          tds += `<td class="${extraCls.join(" ")}" ${spanAttrs} style="${css.join(";")}"><span class="diag-top">${String(topTxt || "").replace(/</g, "&lt;")}</span><span class="diag-bottom">${String(botTxt || "").replace(/</g, "&lt;")}</span></td>`;
        } else {
          if (cell.drill) extraCls.push("drill-cell");
          const drillAttr = cell.drill
            ? ` data-drill-code="${cell.drill.reportCode}" data-drill-param="${cell.drill.paramName}" data-drill-val="${String(cell.drill.paramValue).replace(/"/g, "&quot;")}"`
            : "";
          const clsAttr = extraCls.length ? ` class="${extraCls.join(" ")}"` : "";
          let iconHtml = "";
          if (cell.iconTrend === "up") iconHtml = '<span style="color:#047857;margin-right:3px;">▲</span>';
          else if (cell.iconTrend === "down") iconHtml = '<span style="color:#DC2626;margin-right:3px;">▼</span>';
          let inner = cell.svg ? cell.svg : `${iconHtml}${String(cell.display ?? "").replace(/</g, "&lt;")}`;
          if (cell.linkUrl && !cell.svg) {
            const rawHref = String(cell.linkUrl).trim();
            if (/^(https?:\/\/|mailto:|\/(?!\/))/i.test(rawHref)) {
              inner = `<a href="${rawHref.replace(/"/g, "&quot;")}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">${inner}</a>`;
            }
          }
          if (["90", "45", "-45"].includes(String(st.textRotate || "")) && !cell.svg) {
            inner = `<span style="display:inline-block;transform:rotate(${-Number(st.textRotate)}deg);">${inner}</span>`;
          }
          if (afHeaderRow === row && (!span || span.cs === 1)) {
            const isFlt = this.afFilters.has(col);
            const isSrt = this.afSort && this.afSort.col === col;
            const sym = isSrt ? (this.afSort.dir === "asc" ? "▲" : "▼") : (isFlt ? "⧩" : "▾");
            inner += `<button type="button" class="af-th-btn no-print ${isFlt || isSrt ? "is-active" : ""}" data-af-col="${col}" title="筛选 / 排序">${sym}</button>`;
          }
          tds += `<td data-r="${row}" data-c="${col}"${clsAttr}${drillAttr}${cmtTitleAttr}${spanAttrs} style="${css.join(";")}">${inner}</td>`;
        }
      }
      if (hasWriteback && !isShare) {
        if (rowPkVal != null) {
          const pkKey = Number(rowPkVal) || rowPkVal;
          const marked = this.pendingDeletes.has(pkKey);
          tds += `<td class="no-print" style="text-align:center;border:1px solid #CBD5E1;padding:0;"><button type="button" class="wb-del-btn ${marked ? "active" : ""}" data-wb-del="${String(rowPkVal).replace(/"/g, "&quot;")}" title="标记删除该行">✕</button></td>`;
        } else {
          tds += `<td class="no-print" style="border:none;"></td>`;
        }
      }
      const isDelRow = rowPkVal != null && this.pendingDeletes.has(Number(rowPkVal) || rowPkVal);
      const pbStyle = pageBreakSet.has(row) ? "page-break-after:always;break-after:page;" : "";
      const trHtml = `<tr class="${isSticky ? "sticky-row" : ""} ${isDelRow ? "row-pending-del" : ""} ${pageBreakSet.has(row) ? "rpt-page-break-row" : ""}" style="height:${rh}px;${pbStyle}">${tds}</tr>`;
      if (repeatHdr > 0 && row < repeatHdr) theadTrs += trHtml;
      else trs += trHtml;
      if (isSticky) stickyTop += rh;
    }

    const pc = r.printConfig || {};
    const multiColCls = pc.columns === 2 ? "report-multi-col cols-2" : pc.columns === 3 ? "report-multi-col cols-3" : "";
    const pagerHtml =
      rows > 25
        ? `<div class="no-print toolbar-inline" style="margin-top:8px;justify-content:flex-end;">
            <span style="font-size:11.5px;color:var(--text-secondary);">共 ${rows} 行</span>
            <select class="ctrl-select" id="rptPageSizeSel" style="width:76px;height:22px;">
              <option value="0" ${pSize === 0 ? "selected" : ""}>全部</option>
              <option value="50" ${pSize === 50 ? "selected" : ""}>50行/页</option>
              <option value="100" ${pSize === 100 ? "selected" : ""}>100行/页</option>
            </select>
            ${totalPages > 1 ? `<button class="btn btn-xs" id="btnRptPrevPg" ${this.reportPageNum <= 1 ? "disabled" : ""}>‹</button><span class="mono" style="font-size:11.5px;">${this.reportPageNum}/${totalPages}</span><button class="btn btn-xs" id="btnRptNextPg" ${this.reportPageNum >= totalPages ? "disabled" : ""}>›</button>` : ""}
          </div>`
        : "";
    const _escPrev = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const _safePrevUrl = (u) => {
      const s = String(u || "").trim();
      return /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp);base64,|\/(?!\/))/i.test(s) ? s : "";
    };
    const safePcBg = _safePrevUrl(pc.bgImageUrl);
    const bgHtml = safePcBg ? `<img class="print-bg-img" src="${_escPrev(safePcBg)}" style="opacity:${Number(pc.bgOpacity ?? 0.18)};" alt="" />` : "";
    const wmText = this.shareWatermark || pc.watermarkText || "";
    const wmHtml = wmText ? `<div class="watermark-layer">${Array.from({ length: 9 }, () => `<span>${_escPrev(wmText)}</span>`).join("")}</div>` : "";
    const hdrHtml = pc.headerText ? `<div style="font-size:11px;color:#64748B;margin-bottom:6px;">${_escPrev(pc.headerText)}</div>` : "";
    const ftrHtml = pc.footerText ? `<div style="font-size:11px;color:#64748B;margin-top:6px;text-align:right;">${_escPrev(String(pc.footerText).replace("&P", "1").replace("&N", "1"))}</div>` : "";

    const sheetSwitcher =
      sheets.length > 1
        ? `<div class="no-print" style="margin-bottom:8px;display:flex;gap:4px;">${sheets
            .map((s, i) => `<button class="btn btn-xs ${i === this.activeSheetIdx ? "btn-primary" : ""}" data-psidx="${i}"${s.tabColor && /^#[0-9a-fA-F]{3,8}$|^[a-zA-Z]{3,24}$/.test(String(s.tabColor).trim()) ? ` style="border-bottom:3px solid ${String(s.tabColor).trim()};"` : ""}>${_escPrev(s.name)}</button>`)
            .join("")}</div>`
        : "";

    const floatChartsHtml = floatCharts
      .map(({ ch, idx }) => {
        const mode = ch.layoutMode || "float_front";
        const w = Number(ch.w || 360);
        const h = Number(ch.height || 200);
        const x = Number(ch.x ?? 60);
        const y = Number(ch.y ?? 48);
        return `<div class="widget-overlay-card mode-${mode}" style="left:${x}px;top:${y}px;width:${w}px;height:${h + 26}px;">
          <div class="panel-head" style="height:26px;"><span style="font-size:11.5px;font-weight:600;">${_escPrev(ch.title || ch.type)}</span></div>
          <div id="rptEmbCh_${idx}" style="height:${h}px;position:relative;padding:4px;overflow:hidden;"></div>
        </div>`;
      })
      .join("");

    // 仅对未锚定单元格的历史旧控件在表格下方兜底渲染
    const chartsHtml = unanchoredInlineCharts.length
      ? `<div class="rpt-embedded-charts">${unanchoredInlineCharts
          .map(({ ch, idx }) => {
            const wCss = ch.w && Number(ch.w) > 0 && Number(ch.span) !== 2 ? `style="width:${Number(ch.w)}px;max-width:100%;"` : "";
            return `<div class="rpt-chart-card ${Number(ch.span) === 2 ? "span-2" : ""}" ${wCss}><div class="panel-head" style="height:28px;"><span style="font-size:12px;font-weight:600;">${_escPrev(ch.title || ch.type)}</span></div><div id="rptEmbCh_${idx}" style="height:${ch.height || 220}px;position:relative;padding:6px;"></div></div>`;
          })
          .join("")}</div>`
      : "";

    const canVirtual =
      !this.forceFullTable
      && !hasWriteback
      && shouldUseVirtualTable(visibleRowIndices.length)
      && !(sheet.merges || []).some((m) => Number(m.r2) > Number(m.r1));

    const bodyTrList = trs ? trs.split("</tr>").filter((x) => x.trim()).map((x) => `${x}</tr>`) : [];
    box.oncontextmenu = (ev) => {
      const td = ev.target.closest("td[data-r][data-c]");
      if (!td || typeof window.__openGlobalCtxMenu !== "function") return;
      ev.preventDefault();
      const rr = Number(td.dataset.r);
      const cc = Number(td.dataset.c);
      const cObj = (sheet.cells || {})[`${rr},${cc}`] || {};
      const cellTxt = String(cObj.display ?? td.textContent ?? "").trim();
      const trEl = td.closest("tr");
      const items = [
        {
          label: "复制单元格内容",
          kbd: "Ctrl+C",
          onClick: () => safeCopyText(cellTxt).then(() => showToast("已复制单元格内容", "ok")).catch(() => showToast("复制失败", "warn")),
        },
        {
          label: "复制整行 (TSV)",
          onClick: () => {
            const rowTxt = trEl ? [...trEl.querySelectorAll("td[data-c]")].map((el) => el.textContent.trim()).join("\t") : cellTxt;
            safeCopyText(rowTxt).then(() => showToast("已复制整行数据", "ok")).catch(() => showToast("复制失败", "warn"));
          },
        },
        { sep: true },
        {
          label: cellTxt ? `高亮匹配「${cellTxt.slice(0, 12)}」` : "高亮匹配空值",
          onClick: () => {
            let hit = 0;
            box.querySelectorAll(".rendered-report td[data-c], .preview-table td[data-c]").forEach((el) => {
              const matched = el.textContent.trim() === cellTxt;
              el.style.outline = matched ? "2px solid var(--accent)" : "";
              el.style.outlineOffset = matched ? "-2px" : "";
              if (matched) hit++;
            });
            showToast(`已高亮 ${hit} 个相同值单元格`, "ok");
          },
        },
        {
          label: "清除高亮",
          onClick: () => {
            box.querySelectorAll(".rendered-report td[data-c], .preview-table td[data-c]").forEach((el) => { el.style.outline = ""; });
          },
        },
      ];
      if (cObj.formulaError) {
        items.push({ sep: true });
        items.push({
          label: "查看公式错误详情",
          danger: true,
          onClick: () => showToast(`公式错误：${cObj.formulaError}`, "danger"),
        });
      }
      window.__openGlobalCtxMenu(ev.clientX, ev.clientY, items);
    };
    box.innerHTML = `
      ${sheetSwitcher}
      <div class="print-paper ${multiColCls}">
        ${hdrHtml}${bgHtml}${wmHtml}
        <div class="rpt-grid-stage ${hasBackWidget ? "has-back-widget" : ""}" style="${pc.fitToWidth ? "max-width:100%;overflow-x:auto;" : ""}">
          ${
            canVirtual && bodyTrList.length >= 300
              ? `<div id="rptVirtualHost"></div>`
              : `<table class="rendered-report sheet-table" style="${pc.fitToWidth ? "width:100%;table-layout:fixed;" : ""}"><colgroup>${colgroup}</colgroup>${theadTrs ? `<thead>${theadTrs}</thead>` : ""}<tbody>${trs}</tbody></table>`
          }
          ${floatChartsHtml}
        </div>
        ${chartsHtml}${ftrHtml}${pagerHtml}
      </div>
    `;
    const vtHost = box.querySelector("#rptVirtualHost");
    if (vtHost) {
      mountVirtualTable(vtHost, {
        totalRows: bodyTrList.length,
        rowHeight: 28,
        colgroupHtml: `<colgroup>${colgroup}</colgroup>`,
        theadHtml: theadTrs ? `<thead>${theadTrs}</thead>` : "",
        renderRowHtml: (idx) => bodyTrList[idx] || "",
        onDisableVirtual: () => {
          this.forceFullTable = true;
          this.renderReportView();
        },
      });
    }
    // 绑定填报附件上传与省市区三级级联选择
    box.querySelectorAll("[data-wb-file-btn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.wbFileBtn;
        box.querySelector(`[data-wb-file-inp="${key}"]`)?.click();
      });
    });
    box.querySelectorAll("[data-wb-file-inp]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const file = inp.files?.[0];
        if (!file) return;
        const key = inp.dataset.wbFileInp;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const up = await api.uploadAttachment({ filename: file.name, content_base64: String(reader.result || "") });
            const [pk, fld] = key.split(":");
            const hid = box.querySelector(`input[type="hidden"][data-wb-pk="${pk}"][data-wb-field="${fld}"]`);
            if (hid) {
              hid.value = up.url;
              hid.dispatchEvent(new Event("change", { bubbles: true }));
            }
            const lnk = box.querySelector(`[data-wb-file-link="${key}"]`);
            if (lnk) {
              lnk.href = up.url;
              lnk.style.display = "";
            }
            showToast(`已上传：${file.name}`, "ok");
          } catch (err) {
            showToast(`上传失败：${err.message}`, "danger");
          }
        };
        reader.readAsDataURL(file);
      });
    });
    box.querySelectorAll("[data-wb-region]").forEach((inp) => {
      inp.addEventListener("click", async () => {
        const tree = await getChinaRegions();
        if (!tree.length) return;
        const bHtml = `<div class="prop-grid" style="grid-template-columns:64px 1fr;">
          <label>省/直辖市</label><select class="ctrl-select" id="regProv">${tree.map((p, i) => `<option value="${i}">${p.name}</option>`).join("")}</select>
          <label>地级市</label><select class="ctrl-select" id="regCity"></select>
          <label>区/县</label><select class="ctrl-select" id="regDist"></select>
        </div>`;
        this.ctx.openModal("选择省市区", bHtml, `<button class="btn" id="regCancel">取消</button><button class="btn btn-primary" id="regOk">确定</button>`);
        const pSel = document.getElementById("regProv");
        const cSel = document.getElementById("regCity");
        const dSel = document.getElementById("regDist");
        const syncDist = () => {
          const prov = tree[Number(pSel.value)] || tree[0];
          const city = (prov.children || [])[Number(cSel.value)] || (prov.children || [])[0];
          dSel.innerHTML = (city?.children || []).map((d) => `<option value="${d.name}">${d.name}</option>`).join("");
        };
        const syncCity = () => {
          const prov = tree[Number(pSel.value)] || tree[0];
          cSel.innerHTML = (prov.children || []).map((c, i) => `<option value="${i}">${c.name}</option>`).join("");
          syncDist();
        };
        pSel.addEventListener("change", syncCity);
        cSel.addEventListener("change", syncDist);
        syncCity();
        document.getElementById("regCancel")?.addEventListener("click", () => this.ctx.closeModal());
        document.getElementById("regOk")?.addEventListener("click", () => {
          const prov = tree[Number(pSel.value)]?.name || "";
          const city = tree[Number(pSel.value)]?.children?.[Number(cSel.value)]?.name || "";
          const dist = dSel.value || "";
          inp.value = [prov, city, dist].filter(Boolean).join("/");
          inp.dispatchEvent(new Event("change", { bubbles: true }));
          this.ctx.closeModal();
        });
      });
    });

    document.getElementById("rptPageSizeSel")?.addEventListener("change", (e) => {
      this.reportPageSize = Number(e.target.value) || 0;
      this.reportPageNum = 1;
      this.renderReportView();
    });
    document.getElementById("btnRptPrevPg")?.addEventListener("click", () => { this.reportPageNum--; this.renderReportView(); });
    document.getElementById("btnRptNextPg")?.addEventListener("click", () => { this.reportPageNum++; this.renderReportView(); });

    // 渲染内嵌单元格控件 / 浮层控件（全 18 种离线控件透传 style 与 dataConfig，并绑定 ResizeObserver 随单元格缩放重绘）
    if (this._prevResizeObs) {
      this._prevResizeObs.forEach((ro) => ro.disconnect());
    }
    this._prevResizeObs = [];
    charts.forEach((ch, idx) => {
      const host = document.getElementById(`rptEmbCh_${idx}`);
      if (!host) return;
      const wrap = host.closest(".cell-widget-wrap");
      const fitImgBox = () => {
        if (ch.type !== "image" || !wrap) return;
        const aw = Math.max(20, (wrap.clientWidth || 0) - 4);
        const ah = Math.max(16, (wrap.clientHeight || 0) - 4);
        const tw = Number(ch.w || 0);
        const th = Number(ch.height || 0);
        if (tw > 0 && th > 0 && aw > 0 && ah > 0) {
          const k = Math.min(1, aw / tw, ah / th);
          host.style.width = `${Math.max(20, Math.round(tw * k))}px`;
          host.style.height = `${Math.max(16, Math.round(th * k))}px`;
        } else if (aw > 0 && ah > 0) {
          host.style.width = `${aw}px`;
          host.style.height = `${ah}px`;
        }
      };
      const dsCode = ch.datasetCode || "__rpt_empty";
      const paint = () => {
        if (!document.body.contains(host)) return;
        fitImgBox();
        renderBiWidget(
          host,
          {
            id: ch.id || `ec_${idx}`,
            type: ch.type || "bar",
            title: ch.title || "",
            style: ch.style || {},
            dataConfig: {
              datasetCode: dsCode,
              xField: ch.xField || "",
              yField: ch.yField || "",
              yField2: ch.yField2 || "",
              valueField: ch.valueField || ch.yField || "",
              columns: ch.columns || [],
            },
          },
          { [dsCode]: { rows: ch.rows || [] } }
        );
      };
      requestAnimationFrame(paint);
      if (typeof ResizeObserver !== "undefined" && host.classList.contains("cell-widget-canvas-host")) {
        let raf = 0;
        const obsTarget = ch.type === "image" && wrap ? wrap : host;
        let lw = obsTarget.clientWidth;
        let lh = obsTarget.clientHeight;
        const ro = new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          if (!rect) return;
          const nw = Math.round(rect.width), nh = Math.round(rect.height);
          if (Math.abs(nw - lw) < 2 && Math.abs(nh - lh) < 2) return;
          lw = nw; lh = nh;
          if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); });
        });
        ro.observe(obsTarget);
        this._prevResizeObs.push(ro);
      }
    });

    box.querySelectorAll("[data-psidx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._closeAutoFilterPopover();
        this.afFilters.clear();
        this.afSort = null;
        this.activeSheetIdx = Number(btn.dataset.psidx);
        this.renderReportView();
      });
    });

    // 绑定表头交互筛选/排序浮窗事件（AutoFilter）
    box.querySelectorAll("[data-af-col]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const colIdx = Number(btn.dataset.afCol);
        this._openAutoFilterPopover(sheet, afDataRowIndices, colIdx, btn);
      });
    });

    box.querySelectorAll("td.cell-fill input, td.cell-fill select").forEach((inp) => {
      inp.addEventListener("change", () => {
        const pk = inp.dataset.wbPk;
        const field = inp.dataset.wbField;
        const rawStr = inp.value;
        let invalid = false;
        if (inp.dataset.wbReq === "1" && !String(rawStr).trim()) invalid = true;
        if (inp.dataset.wbNum === "1" && String(rawStr).trim() !== "") {
          const num = Number(rawStr);
          if (!Number.isFinite(num)) invalid = true;
          if (inp.dataset.wbMin != null && num < Number(inp.dataset.wbMin)) invalid = true;
          if (inp.dataset.wbMax != null && num > Number(inp.dataset.wbMax)) invalid = true;
        }
        if (inp.dataset.wbPattern && String(rawStr).trim() !== "") {
          try {
            if (!new RegExp(inp.dataset.wbPattern).test(String(rawStr).trim())) invalid = true;
          } catch { /* ignore invalid regex */ }
        }
        inp.classList.toggle("wb-invalid", invalid);
        const val = inp.dataset.wbNum === "1" ? Number(rawStr) : rawStr;
        this.dirtyFillMap.set(`${pk}:${field}`, { pkValue: Number(pk) || pk, field, value: val });
        inp.closest("td").classList.add("dirty");
      });
    });

    // 在线填报删行标记按钮
    box.querySelectorAll("[data-wb-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rawPk = btn.dataset.wbDel;
        const pkKey = Number(rawPk) || rawPk;
        const tr = btn.closest("tr");
        if (this.pendingDeletes.has(pkKey)) {
          this.pendingDeletes.delete(pkKey);
          btn.classList.remove("active");
          tr?.classList.remove("row-pending-del");
        } else {
          this.pendingDeletes.add(pkKey);
          btn.classList.add("active");
          tr?.classList.add("row-pending-del");
        }
      });
    });

    // 使用事件委托处理钻取点击，确保虚拟滚动动态新渲染的数据行点击同样生效
    box.querySelector(".print-paper")?.addEventListener("click", async (ev) => {
      const td = ev.target?.closest?.("td.drill-cell");
      if (!td) return;
      try {
        const targetRpt = await api.getReportByCode(td.dataset.drillCode);
        this.drillStack.push({ mode: "report", targetId: this.targetId, draftConfig: this.draftConfig, runtimeParams: { ...this.runtimeParams }, shareWatermark: this.shareWatermark });
        showToast(t("modal.drillTitle", { val: td.dataset.drillVal }), "ok");
        await this.openReport(targetRpt.id, null, { [td.dataset.drillParam]: td.dataset.drillVal }, "", { keepDrill: true });
      } catch (err) { showToast(err.message, "danger"); }
    });
  }

  renderDashboardView() {
    const dash = this.dashboard;
    const cfg = dash.config || {};
    const pages = Array.isArray(cfg.pages) && cfg.pages.length ? cfg.pages : [{ name: "主屏", widgets: cfg.widgets || [] }];
    const activePage = pages[this.biPageIdx] || pages[0];
    const activeLinks = Object.entries(this.linkParams).filter(([, v]) => v);

    document.getElementById("previewTypeBadge").textContent = "SCREEN";
    document.getElementById("previewTitle").textContent = dash.name || "—";

    const pBar = document.getElementById("previewParamsBar");
    const esc = (s) => this._escAttr(s);
    const biParams = Array.isArray(this.dashboardParams) ? this.dashboardParams : [];
    const biParamsHtml = biParams.length
      ? biParams.map((p) => {
          const val = this.linkParams[p.name] ?? p.default ?? "";
          const pName = esc(p.name);
          const pLabel = esc(p.label || p.name);
          if (p.type === "select" && Array.isArray(p.options)) {
            const opts = p.options.map((o) => {
              const v = o && typeof o === "object" ? String(o.value ?? "") : String(o ?? "");
              const l = o && typeof o === "object" ? String(o.label ?? v) : v;
              return `<option value="${esc(v)}" ${v === String(val) ? "selected" : ""}>${v === "" ? `${pLabel}: 全部` : esc(l)}</option>`;
            }).join("");
            return `<select class="ctrl-select" data-biparam="${pName}" style="width:116px;">${opts}</select>`;
          }
          if (p.type === "date") {
            return `<input type="date" class="ctrl-input mono" data-biparam="${pName}" value="${esc(val)}" title="${pLabel}" style="width:120px;" />`;
          }
          return `<input class="ctrl-input" data-biparam="${pName}" value="${esc(val)}" placeholder="${pLabel}" style="width:100px;" />`;
        }).join("") +
        `<button class="btn btn-xs btn-primary" id="btnBiGlobalQuery">${t("act.query")}</button>` +
        `<span class="toolbar-inline" id="biQueryPresetWrap" style="gap:4px;"></span>`
      : `<span class="toolbar-inline" id="biQueryPresetWrap" style="gap:4px;"></span>`;

    pBar.innerHTML =
      (pages.length > 1
        ? pages.map((p, i) => `<button class="btn btn-xs ${i === this.biPageIdx ? "btn-primary" : ""}" data-bipg="${i}">${esc(p.name)}</button>`).join("")
        : "") +
      biParamsHtml +
      (activeLinks.length
        ? activeLinks.map(([k, v]) => `<span class="badge badge-accent">${esc(k)}: ${esc(v)}</span>`).join("") +
          `<button class="btn btn-xs" id="btnBiClearLink">${t("msg.linkClear")}</button>`
        : "");
    pBar.querySelectorAll("[data-bipg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        this.biPageIdx = Number(btn.dataset.bipg);
        await this._ensureBiPageLoaded(this.biPageIdx);
        this.renderDashboardView();
      });
    });
    const collectBiParams = () => {
      const next = { ...this.linkParams };
      pBar.querySelectorAll("[data-biparam]").forEach((el) => {
        const v = el.value.trim();
        if (v) next[el.dataset.biparam] = v;
        else delete next[el.dataset.biparam];
      });
      return next;
    };
    document.getElementById("btnBiGlobalQuery")?.addEventListener("click", () => {
      this.linkParams = collectBiParams();
      this.runDashboard();
    });
    document.getElementById("btnBiClearLink")?.addEventListener("click", () => { this.linkParams = {}; this.runDashboard(); });
    if (biParams.length || activeLinks.length) {
      this._attachQueryPresets(pBar.querySelector("#biQueryPresetWrap"), collectBiParams, (newP) => {
        this.linkParams = { ...newP };
        this.runDashboard();
      });
    }

    const isShare = document.body.classList.contains("share-mode");
    const eBar = document.getElementById("previewExportBar");
    eBar.innerHTML = `
      ${this._renderRealtimeControlHtml()}
      <button class="btn" id="btnBiPrevRefresh">${t("act.refresh")}</button>
      <button class="btn" id="btnBiPrevPng">${t("act.exportFullPng")}</button>
      ${!isShare ? `<button class="btn" id="btnBiPrevShare">${t("act.share")}</button>` : ""}
      <button class="btn" id="btnBiPrevFs">${t("act.fullscreen")}</button>
      <button class="btn btn-primary" id="btnBiPrevPrint">${t("act.print")}</button>
    `;
    this._bindRealtimeControl();
    this._syncRealtimeSubscription();
    document.getElementById("btnBiPrevRefresh").addEventListener("click", () => this.runDashboard());
    document.getElementById("btnBiPrevPng").addEventListener("click", () => {
      const cEl = document.getElementById("previewBiCanvas");
      if (exportDashboardCanvasPng(cEl, `${dash.name || "dashboard"}.png`)) showToast(t("msg.exported"), "ok");
    });
    document.getElementById("btnBiPrevPrint").addEventListener("click", () => window.print());
    document.getElementById("btnBiPrevShare")?.addEventListener("click", () => { if (this.ctx.onShare) this.ctx.onShare("dashboard", this.targetId); });
    document.getElementById("btnBiPrevFs").addEventListener("click", () => {
      const box = document.getElementById("previewContainer");
      if (!document.fullscreenElement) box.requestFullscreen?.();
      else document.exitFullscreen?.();
    });

    if (this._biStageRo) {
      this._biStageRo.disconnect();
      this._biStageRo = null;
    }
    const box = document.getElementById("previewContainer");
    const c = cfg.canvas || { width: 1280, height: 740 };
    const wmText = this.shareWatermark || c.watermarkText || "";
    const wmHtml = wmText ? `<div class="bi-watermark-layer">${Array.from({ length: 12 }, () => `<span class="bi-watermark-item">${wmText.replace(/</g, "&lt;")}</span>`).join("")}</div>` : "";
    const safeBgColor = /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,\s%]+\)$|^[a-zA-Z]{3,24}$/.test(String(c.bgColor || "").trim()) ? String(c.bgColor).trim() : "";
    const rawBgImg = String(c.bgImageUrl || "").trim();
    const safeBgImg = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp);base64,|\/(?!\/))/i.test(rawBgImg)
      ? rawBgImg.replace(/['"()\\\s<>]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"))
      : "";
    const rawBgGrad = String(c.bgGradient || "").trim();
    const safeBgGrad = /^(?:linear|radial)-gradient\([^;<>"{}]+\)$/i.test(rawBgGrad) && !/url\s*\(/i.test(rawBgGrad) ? rawBgGrad : "";
    const bgCss = [
      safeBgColor ? `background-color:${safeBgColor}` : "",
      safeBgImg
        ? `background-image:url('${safeBgImg}');background-size:cover;background-position:center`
        : (safeBgGrad ? `background-image:${safeBgGrad}` : (c.bgPattern ? "" : "background-image:none")),
    ].filter(Boolean).join(";");

    const isResp = c.layoutMode === "responsive";
    const isGrid12 = c.layoutMode === "grid12";
    const isGrid24 = c.layoutMode === "grid24";
    const isFixedCanvas = !isResp && !isGrid12 && !isGrid24;
    const isScifi = c.theme === "scifi";
    const palAttr = isScifi ? ` data-palette="${String(c.palette || "power").replace(/[^a-zA-Z0-9_-]/g, "")}"` : "";
    const patCls = c.bgPattern && !c.bgImageUrl ? `bi-pat-${String(c.bgPattern).replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
    const skinCls = c.skinKey ? `bi-skin-${String(c.skinKey).replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
    const modeCls = [isGrid24 ? "bi-grid24" : isGrid12 ? "bi-grid12" : isResp ? "bi-responsive-grid" : "", isScifi ? "bi-scifi" : "", patCls, skinCls].filter(Boolean).join(" ");
    const stageBg = safeBgColor ? `background-color:${safeBgColor};` : "";
    this._disposePreviewResources(box);
    box.innerHTML = `<div class="bi-preview-stage ${isFixedCanvas ? "is-fixed" : ""}" id="previewBiStage" style="${stageBg}"><div class="bi-canvas-scaler" id="previewBiScaler"><div class="bi-canvas ${modeCls}" id="previewBiCanvas"${palAttr} data-watermark="${wmText.replace(/"/g, "&quot;")}" style="${isFixedCanvas ? `width:${c.width}px;height:${c.height}px;` : ""}${bgCss};">${wmHtml}</div></div></div>`;
    const stage = document.getElementById("previewBiStage");
    const scaler = document.getElementById("previewBiScaler");
    const canvas = document.getElementById("previewBiCanvas");
    if (isFixedCanvas && stage && scaler && canvas) {
      const applyScale = () => this._applyBiPreviewScale(stage, canvas, scaler, c);
      applyScale();
      requestAnimationFrame(applyScale);
      if (typeof ResizeObserver === "function") {
        let rafId = 0;
        this._biStageRo = new ResizeObserver(() => {
          if (rafId) cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(applyScale);
        });
        this._biStageRo.observe(stage);
      }
    }

    const linkHandler = async (srcWidget, val) => {
      const dc = srcWidget.dataConfig || {};
      if (dc.drillReportCode) {
        try {
          const targetRpt = await api.getReportByCode(dc.drillReportCode);
          const pKey = dc.drillParamName || dc.linkParam || "region";
          this.drillStack.push({ mode: "dashboard", targetId: this.targetId, draftConfig: this.draftConfig, shareWatermark: this.shareWatermark });
          showToast(`钻取表单：${targetRpt.name} (${pKey}=${val})`, "ok");
          await this.openReport(targetRpt.id, null, val ? { [pKey]: val } : {}, "", { keepDrill: true });
          return;
        } catch (err) {
          showToast(err.message, "danger");
        }
      }
      const pName = dc.paramName || dc.linkParam;
      if (!pName) return;
      this.linkParams[pName] = this.linkParams[pName] === val ? "" : val;
      const targets = Array.isArray(dc.linkTargets) ? dc.linkTargets.filter(Boolean) : [];
      if (targets.length) {
        try {
          const res = await api.fetchDashboardData(this.targetId, this.linkParams, this.draftConfig, { page_index: this.biPageIdx });
          this.dashboardData = res.datasets || this.dashboardData;
          const rt = this._screenRuntime;
          if (rt) rt.datasetsMap = this.dashboardData;
          targets.forEach((tid) => {
            const tw = (activePage.widgets || []).find((it) => it.id === tid);
            const tbody = canvas.querySelector(`.bi-widget[data-wid="${tid}"] .bi-widget-body`);
            if (tw && tbody) {
              rt?._disposeNodeResources?.(tbody);
              renderBiWidget(tbody, tw, this.dashboardData, {
                linkParams: this.linkParams,
                onLinkClick: linkHandler,
                interactive: true,
                runtime: rt,
                pages,
                activePageIdx: this.biPageIdx,
                onSignal: rt ? (srcW, sig, payload) => rt.emit(srcW.id, sig, payload) : undefined,
                onRequestWriteback: rt ? (req) => rt.openWritebackModal(req) : undefined,
                onRequestBatchWriteback: rt ? (req) => rt.openBatchWritebackModal(req) : undefined,
                onRequestInsertRow: rt ? (req) => rt.openInsertRowModal(req) : undefined,
              });
            }
          });
          showToast(`已联动刷新 ${targets.length} 个指定组件`, "info");
        } catch (err) {
          showToast(err.message, "danger");
        }
        return;
      }
      await this.runDashboard();
    };
    this._dashboardLinkHandler = linkHandler;

    if (this._screenRuntime) {
      this._screenRuntime.dispose();
      this._screenRuntime = null;
    }
    if (!this._screenSharedState) {
      this._screenSharedState = createScreenSharedState(cfg);
    }
    const isShareReadonly = Boolean(window.__reportShareToken) && !window.__reportShareAllowActions;
    const screenRuntime = new ScreenRuntime({
      config: cfg,
      widgets: activePage.widgets || [],
      datasetsMap: this.dashboardData,
      canvasEl: canvas,
      dashboardId: this.targetId,
      draftConfig: this.draftConfig,
      interactive: true,
      allowActions: !isShareReadonly,
      sharedState: this._screenSharedState,
      activePageIdx: this.biPageIdx,
      confirmDanger: this.ctx?.confirmDanger,
      onDataRefreshed: (dsMap) => {
        this.dashboardData = { ...(this.dashboardData || {}), ...(dsMap || {}) };
      },
      onSwitchScreenPage: async (idx) => {
        if (idx >= 0 && idx < pages.length) {
          this.biPageIdx = idx;
          await this._ensureBiPageLoaded(idx);
          this.renderDashboardView();
        }
      },
      onNavigate: async ({ targetType, targetId, params }) => {
        if (targetType === "report" && targetId) await this.openReport(targetId, null, params || {});
        else if (targetType === "dashboard" && targetId) await this.openDashboard(targetId, null, "", { initParams: params || {} });
        else if (targetType === "document" && targetId) await this.openDocument(targetId, null, params || {});
      },
    });
    this._screenRuntime = screenRuntime;

    const noHeadTypes = new Set([
      "title", "kpi", "clock", "marquee", "filter", "decoration", "image", "iframe", "page_nav",
      "ctrl_select", "ctrl_date", "ctrl_time", "ctrl_input", "ctrl_textarea", "ctrl_checkbox",
      "ctrl_button", "ctrl_switch", "ctrl_slider", "ctrl_radio", "ctrl_tabs", "ctrl_timer",
      "ctrl_spinbox", "ctrl_progress_bar", "ctrl_led", "ctrl_date_range", "ctrl_label",
      "ctrl_split_button", "ctrl_status_bar", "ctrl_dial", "ctrl_range_slider", "ctrl_calendar",
      "ctrl_prop_table",
      ...CONTAINER_WIDGET_TYPES,
    ]);
    const isDefaultTypeTitle = (w) => {
      const raw = String(w.title || "").trim();
      if (!raw) return true;
      const cleaned = raw.replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
      const meta = UNIVERSAL_WIDGET_LIBRARY.find((m) => m.type === w.type);
      if (!meta) return false;
      const lbl = String(t(meta.labelKey) || "").replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
      const fb = String(meta.fallback || "").replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
      return cleaned === fb || (lbl && cleaned === lbl);
    };

    const createPreviewWidgetNode = (w) => {
      const el = document.createElement("div");
      const isDeco = ["decoration", "page_nav", "image"].includes(w.type) || Boolean((w.style || {}).transparent);
      const isCtrl = String(w.type || "").startsWith("ctrl_");
      const fKey = (w.style || {}).frame || "";
      const frameCls = fKey ? `frame-${fKey}` : "";
      el.className = `bi-widget ${frameCls} ${isDeco ? "is-deco is-transparent" : ""} ${isCtrl ? "is-qctrl" : ""}`.trim();
      el.dataset.wid = w.id;
      el.dataset.wtype = w.type || "";
      el.style.left = `${w.x}px`;
      el.style.top = `${w.y}px`;
      el.style.width = `${w.w}px`;
      el.style.height = `${w.h}px`;
      el.style.zIndex = String(w.zIndex || 1);
      if (Number(w.focusOrder) > 0) {
        const fo = Math.round(Number(w.focusOrder));
        el.tabIndex = fo;
        el.dataset.focusOrder = String(fo);
      }
      if (!w.parentId) {
        if (isGrid24) {
          const span24 = Number(w.gridCols || 0) || Math.max(4, Math.min(24, Math.round((w.w / (c.width || 1280)) * 24)));
          el.style.setProperty("--gcol", String(span24));
          el.style.setProperty("--gh", `${Math.max(160, Number(w.h || 220))}px`);
        } else if (isResp || isGrid12) {
          const spanCols = Number(w.colSpan || 0) || Math.max(3, Math.min(12, Math.round((w.w / (c.width || 1280)) * 12)));
          el.style.gridColumn = `span ${spanCols}`;
        }
      }

      const dsCode = (w.dataConfig || {}).datasetCode || "";
      const dsRows = (this.dashboardData[dsCode] && this.dashboardData[dsCode].rows) || [];
      const alertHit = evaluateWidgetAlerts(w, dsRows);
      if (alertHit) {
        const isCrit = alertHit.level === "crit" || alertHit.level === "critical";
        el.classList.add(isCrit ? "bi-alert-crit" : "bi-alert-warn");
        const pill = document.createElement("span");
        pill.className = `bi-alert-pill ${isCrit ? "crit" : "warn"}`;
        pill.textContent = alertHit.value != null ? `${alertHit.label} (${alertHit.value})` : alertHit.label;
        el.appendChild(pill);
      }

      const body = document.createElement("div");
      body.className = "bi-widget-body";

      const stShowHdr = (w.style || {}).showHeader;
      const shouldRenderHead = !noHeadTypes.has(w.type) && stShowHdr !== false && (stShowHdr === true || !isDefaultTypeTitle(w));
      if (shouldRenderHead) {
        const head = document.createElement("div");
        head.className = "bi-widget-head";
        head.style.cursor = "default";
        const escTitle = String(w.title || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        head.innerHTML = `<span class="bi-widget-title" style="overflow:hidden;text-overflow:ellipsis;">${escTitle}</span>
          ${!isCtrl ? `<span class="widget-head-acts no-print">
            ${(w.dataConfig || {}).drillReportCode ? `<button class="widget-mini-btn" data-act="drill" title="钻取明细表单">↗</button>` : ""}
            <button class="widget-mini-btn" data-act="data" title="View Data">⊞</button>
            <button class="widget-mini-btn" data-act="png" title="Export PNG">⤓</button>
          </span>` : ""}`;
        head.querySelector('[data-act="drill"]')?.addEventListener("click", () => linkHandler(w, ""));
        head.querySelector('[data-act="png"]')?.addEventListener("click", () => {
          if (!exportWidgetCanvasPng(body, `${w.title || w.id}.png`)) showToast("当前控件无 Canvas 图表", "warn");
        });
        head.querySelector('[data-act="data"]')?.addEventListener("click", () => this._showWidgetDataModal(w));
        el.appendChild(head);
      }

      el.appendChild(body);
      if (!CONTAINER_WIDGET_TYPES.has(w.type)) {
        requestAnimationFrame(() => {
          if (!body.isConnected) return;
          renderBiWidget(body, w, this.dashboardData, {
            linkParams: this.linkParams,
            onLinkClick: linkHandler,
            interactive: true,
            runtime: screenRuntime,
            pages,
            activePageIdx: this.biPageIdx,
            onSwitchPage: async (idx) => {
              if (idx >= 0 && idx < pages.length && idx !== this.biPageIdx) {
                this.biPageIdx = idx;
                await this._ensureBiPageLoaded(idx);
                this.renderDashboardView();
              }
            },
            onSignal: (srcW, sig, payload) => screenRuntime.emit(srcW.id, sig, payload),
            onRequestWriteback: (req) => screenRuntime.openWritebackModal(req),
            onRequestBatchWriteback: (req) => screenRuntime.openBatchWritebackModal(req),
            onRequestInsertRow: (req) => screenRuntime.openInsertRowModal(req),
          });
        });
      }
      return el;
    };

    const rawWidgets = activePage.widgets || [];
    const orderedWidgets = document.body.classList.contains("mobile-mode")
      ? [...rawWidgets].sort((a, b) => (Number(a.y || 0) - Number(b.y || 0)) || (Number(a.x || 0) - Number(b.x || 0)))
      : rawWidgets;

    renderScreenWithContainers(canvas, orderedWidgets, createPreviewWidgetNode, {
      runtime: screenRuntime,
      designMode: false,
    });
    requestAnimationFrame(() => {
      if (this._screenRuntime === screenRuntime) screenRuntime.flushPendingPageCalls();
    });
    if (document.body.classList.contains("mobile-mode")) {
      setTimeout(() => window.dispatchEvent(new Event("resize")), 140);
    }
  }

  /** 根据容器尺寸动态等比缩放固定大屏画布（大屏墙/嵌入自动放大居中铺满，移动端交由流式卡片布局） */
  _applyBiPreviewScale(stage, canvas, scaler, c) {
    if (!stage || !canvas || !scaler) return;
    if (document.body.classList.contains("mobile-mode")) {
      scaler.style.width = "100%";
      scaler.style.height = "auto";
      canvas.style.transform = "";
      canvas.style.transformOrigin = "";
      return;
    }
    const cw = Math.max(320, Number(c.width || 1280));
    const ch = Math.max(240, Number(c.height || 720));
    const isWall = document.body.classList.contains("screen-wall-mode");
    const isEmbed = document.body.classList.contains("embed-mode");
    const pad = isWall || isEmbed ? 8 : 20;
    const availW = Math.max(200, stage.clientWidth - pad);
    const availH = Math.max(200, stage.clientHeight - pad);
    const maxScale = isWall || isEmbed ? 2.5 : 1.6;
    const scale = Math.max(0.2, Math.min(maxScale, availW / cw, availH / ch));
    canvas.style.transformOrigin = "0 0";
    canvas.style.transform = `scale(${scale})`;
    scaler.style.width = `${Math.round(cw * scale)}px`;
    scaler.style.height = `${Math.round(ch * scale)}px`;
  }

  _showWidgetDataModal(w) {
    if (!this.ctx.openModal) return;
    const code = (w.dataConfig || {}).datasetCode || "";
    const ds = this.dashboardData[code] || { fields: [], rows: [] };
    const cols = ds.fields && ds.fields.length ? ds.fields : ds.rows[0] ? Object.keys(ds.rows[0]) : [];
    const _escCell = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const tbl = cols.length
      ? `<div class="table-wrap" style="max-height:320px;border:1px solid var(--border-subtle);">
          <table class="data-table">
            <thead><tr>${cols.map((c) => `<th class="mono">${_escCell(c)}</th>`).join("")}</tr></thead>
            <tbody>${ds.rows.slice(0, 50).map((r) => `<tr>${cols.map((c) => `<td class="${typeof r[c] === "number" ? "num mono" : ""}">${_escCell(r[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>
          </table>
        </div>`
      : `<div class="empty-cell">${t("msg.noData")}</div>`;
    this.ctx.openModal(`${w.title || w.id} (${code})`, tbl, `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>`);
    document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
  }

  renderDocumentView() {
    const doc = this.renderedDoc;
    if (!doc) return;
    const escH = (s) =>
      String(s ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");

    document.getElementById("previewTypeBadge").textContent = doc.mode === "template" ? "WORD TPL" : "DOC";
    document.getElementById("previewTitle").textContent = (doc.document && doc.document.name) || "—";
    this._renderParamsBar(
      document.getElementById("previewParamsBar"),
      doc.params || [],
      () => this.runDocument(),
      () => this.runDocument()
    );

    const isShare = document.body.classList.contains("share-mode");
    const eBar = document.getElementById("previewExportBar");
    eBar.innerHTML = `
      ${this._renderRealtimeControlHtml()}
      <div class="btn-drop-wrap" data-drop-wrap>
        <button type="button" class="btn btn-primary" data-drop-trigger>导出 ▾</button>
        <div class="btn-drop-menu">
          <button class="btn" id="btnExpDocx">DOCX (Word)</button>
          <button class="btn" id="btnExpWps">WPS 文字</button>
          <button class="btn" id="btnExpDoc">DOC (兼容)</button>
          <button class="btn" id="btnExpPdf">PDF (矢量)</button>
          <button class="btn" id="btnExpDocOfd" title="导出国家标准 OFD 版式文件">OFD (国标)</button>
          <button class="btn" id="btnExpDocHtml">HTML (离线)</button>
          <button class="btn" id="btnBatchSplitExport" title="按参数字段值列表批量拆分导出 ZIP">批量拆出 ZIP</button>
        </div>
      </div>
      <div class="btn-drop-wrap" data-drop-wrap>
        <button type="button" class="btn" data-drop-trigger>打印 ▾</button>
        <div class="btn-drop-menu">
          <button class="btn" id="btnPrintDoc">${t("act.print")}</button>
          <button class="btn" id="btnSilentPrint" title="静默直连本地打印机">直连打印</button>
        </div>
      </div>
      ${!isShare ? `<button class="btn" id="btnPrevDocShare">${t("act.share")}</button>` : ""}
    `;
    eBar.querySelectorAll("[data-drop-trigger]").forEach((trBtn) => {
      trBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const wrap = trBtn.closest("[data-drop-wrap]");
        const wasOpen = wrap?.classList.contains("open");
        eBar.querySelectorAll("[data-drop-wrap].open").forEach((w) => w.classList.remove("open"));
        if (!wasOpen) wrap?.classList.add("open");
      });
    });
    if (this._docDropClickHandler) {
      document.removeEventListener("click", this._docDropClickHandler);
    }
    this._docDropClickHandler = () => {
      document.getElementById("previewExportBar")?.querySelectorAll("[data-drop-wrap].open").forEach((w) => w.classList.remove("open"));
    };
    document.addEventListener("click", this._docDropClickHandler);
    this._bindRealtimeControl();
    this._syncRealtimeSubscription();

    const doExport = async (fmt) => {
      try {
        showToast(`${t("msg.exported")} (.${fmt.toUpperCase()})`, "ok");
        const baseName = (doc.document && doc.document.name) || "document";
        const chart_images = captureChartImagesFromDom(document.getElementById("previewContainer") || document);
        await api.downloadDocumentExport(
          this.targetId,
          { format: fmt, params: this.runtimeParams, config: this.draftConfig, chart_images },
          `${baseName}.${fmt}`
        );
      } catch (err) {
        showToast(err.message, "danger");
      }
    };

    document.getElementById("btnExpDocx").addEventListener("click", () => doExport("docx"));
    document.getElementById("btnExpWps").addEventListener("click", () => doExport("wps"));
    document.getElementById("btnExpDoc").addEventListener("click", () => doExport("doc"));
    document.getElementById("btnExpPdf").addEventListener("click", () => doExport("pdf"));
    document.getElementById("btnExpDocOfd")?.addEventListener("click", () => doExport("ofd"));
    document.getElementById("btnExpDocHtml").addEventListener("click", () => doExport("html"));
    document.getElementById("btnBatchSplitExport")?.addEventListener("click", () => {
      this._openBatchSplitExportModal("document", (doc.document && doc.document.name) || "document", doc.params || []);
    });
    document.getElementById("btnPrintDoc").addEventListener("click", () => window.print());
    document.getElementById("btnSilentPrint")?.addEventListener("click", () => this._triggerSilentPrint("document"));
    document.getElementById("btnPrevDocShare")?.addEventListener("click", () => {
      if (this.ctx.onShare) this.ctx.onShare("document", this.targetId);
    });

    const stage = document.getElementById("previewContainer");
    if (!stage) return;
    const pg = doc.page || {};
    const wm = (typeof this.shareWatermark === "string" ? this.shareWatermark : "") || (typeof pg.watermarkText === "string" ? pg.watermarkText : "");
    const isLand = pg.orientation === "landscape";
    const chartQueue = [];

    const fmtOlLabel = (lvl, cnt) => {
      const n = Math.max(1, Number(cnt || 1));
      const mod = ((lvl % 3) + 3) % 3;
      if (mod === 0) return `${n}. `;
      if (mod === 1) {
        let v = n;
        let s = "";
        while (v > 0) { v -= 1; s = String.fromCharCode(97 + (v % 26)) + s; v = Math.floor(v / 26); }
        return `${s}. `;
      }
      const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
      const syms = ["m", "cm", "d", "cd", "c", "xc", "l", "xl", "x", "ix", "v", "iv", "i"];
      let rem = n;
      let rom = "";
      for (let i = 0; i < vals.length; i++) { while (rem >= vals[i]) { rom += syms[i]; rem -= vals[i]; } }
      return `${rom || "i"}. `;
    };
    const fmtUlMark = (lvl) => `${["•", "◦", "▪"][((lvl % 3) + 3) % 3]} `;

    const olCounters = [0, 0, 0, 0, 0, 0];
    const mlCounters = [0, 0, 0, 0, 0, 0];
    let figCounter = 0;
    const blockItems = (doc.blocks || []).map((blk, idx) => {
      let curOlPfx = "";
      let curUlPfx = "";
      if (blk.type === "paragraph" && blk.listType === "ol") {
        const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        if (lvl === 0) {
          if (Number(blk.olStart || 0) > 0) olCounters[0] = Number(blk.olStart) - 1;
          else if (blk.olReset) olCounters[0] = 0;
        }
        olCounters[lvl] += 1;
        for (let k = lvl + 1; k < 6; k++) olCounters[k] = 0;
        curOlPfx = fmtOlLabel(lvl, olCounters[lvl]);
      } else if (blk.type === "paragraph" && blk.listType === "ul") {
        const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        curUlPfx = fmtUlMark(lvl);
        olCounters.fill(0);
      } else if (!(blk.type === "chart" && blk.chartType === "image")) {
        olCounters.fill(0);
      }
      let curMlPfx = "";
      if (blk.type === "paragraph" && blk.listType === "ml") {
        const lvlIdx = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        mlCounters[lvlIdx] += 1;
        for (let k = lvlIdx + 1; k < 6; k++) mlCounters[k] = 0;
        curMlPfx = mlCounters.slice(0, lvlIdx + 1).map((n) => Math.max(1, n)).join(".") + ". ";
      } else if (blk.type === "heading") {
        mlCounters.fill(0);
      }
      const isFloat = (blk.type === "chart" || blk.isReport) && (blk.layoutMode === "float_front" || blk.layoutMode === "float_back");
      let html = "";
      if (blk.type === "cover_banner") {
        html = `<div class="doc-cover-banner">
            <div style="font-size:11px;color:var(--accent);font-weight:700;letter-spacing:1.5px;">WORD / WPS STANDARD COVER</div>
            <h1 style="margin:10px 0 6px;font-size:22px;color:var(--text-primary);">${escH(blk.title)}</h1>
            <div style="font-size:12px;color:var(--text-secondary);">${escH(blk.subtitle)} · ${escH(blk.date)}</div>
          </div>`;
      } else if (blk.type === "toc_preview") {
        const lis = (blk.items || [])
          .map((x) => `<li>${escH(typeof x === "object" && x ? (x.text || x.title || x.label || "") : x)}</li>`)
          .join("");
        html = `<div class="doc-toc-card">
            <div style="font-weight:700;margin-bottom:4px;font-size:13px;">自动目录（Word/WPS 自动更新页码）</div>
            <ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--text-secondary);">${lis}</ul>
          </div>`;
      } else {
        const buildRichCss = (b, defaultSz) => {
          const css = [
            `font-size:${b.fontSize || defaultSz}px`,
            `text-align:${b.align || "left"}`,
            `line-height:${b.lineHeight || 1.75}`,
          ];
          if (b.fontFamily) css.push(`font-family:${b.fontFamily}`);
          if (b.type === "heading" || b.bold) css.push("font-weight:700");
          if (b.italic) css.push("font-style:italic");
          const decos = [];
          if (b.underline) decos.push("underline");
          if (b.strike) decos.push("line-through");
          if (decos.length) css.push(`text-decoration:${decos.join(" ")}`);
          if (b.color) css.push(`color:${b.color}`);
          if (b.bg) css.push(`background:${b.bg};padding:2px 6px;border-radius:3px`);
          if (b.indent) css.push(`padding-left:${Number(b.indent) * 24}px`);
          if (b.hangingIndent) {
            const padBase = (Number(b.indent || 0) * 24) + Math.round(Number(b.hangingIndent) * 14);
            css.push(`padding-left:${padBase}px`);
            css.push(`text-indent:-${Number(b.hangingIndent)}em`);
          } else if (b.firstLineIndent) {
            css.push(`text-indent:${Number(b.firstLineIndent)}em`);
          }
          if (b.letterSpacing) css.push(`letter-spacing:${Number(b.letterSpacing)}px`);
          if (b.spaceBefore != null && b.spaceBefore !== "") css.push(`margin-top:${Number(b.spaceBefore)}px`);
          if (b.spaceAfter != null && b.spaceAfter !== "") css.push(`margin-bottom:${Number(b.spaceAfter)}px`);
          return css.join(";");
        };
        const buildWordBox = (b, defaultFloatW = 420) => {
          const mode = b.layoutMode || "inline";
          const align = b.align || "left";
          const wPx = Number(b.w || 0);
          let cls = "doc-block-card";
          let style = "";
          if (mode === "float_front") {
            cls += " is-float-front";
            style = `left:${Number(b.x ?? 36)}px;top:${Number(b.y ?? 80)}px;width:${wPx || defaultFloatW}px;padding:6px;`;
          } else if (mode === "float_back") {
            cls += " is-float-back";
            style = `left:${Number(b.x ?? 36)}px;top:${Number(b.y ?? 80)}px;width:${wPx || defaultFloatW}px;padding:6px;`;
          } else if (mode === "wrap_left") {
            cls += " is-wrap-left";
            style = `width:${wPx || 340}px;padding:6px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);`;
          } else if (mode === "wrap_right") {
            cls += " is-wrap-right";
            style = `width:${wPx || 340}px;padding:6px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);`;
          } else if (mode === "top_bottom") {
            cls += " is-top-bottom doc-preview-chart-wrap";
            if (align === "center") cls += " align-center";
            else if (align === "right") cls += " align-right";
            if (wPx > 0) style = `width:${wPx}px;max-width:100%;`;
          } else {
            cls += " doc-preview-chart-wrap";
            if (align === "center") cls += " align-center";
            else if (align === "right") cls += " align-right";
            if (wPx > 0) style = `width:${wPx}px;max-width:100%;`;
          }
          return { cls, style };
        };

        if (blk.type === "heading") {
          const defSz = blk.level === 1 ? 21 : blk.level === 2 ? 16 : 13.5;
          const bdr = blk.level === 2 ? "border-bottom:1.5px solid var(--accent);padding-bottom:4px;" : "";
          const inner = blk.html ? blk.html : escH(blk.text);
          html = `<div style="${buildRichCss(blk, defSz)};margin:10px 0 4px;${bdr}">${inner}</div>`;
        } else if (blk.type === "paragraph") {
          const listPfx = blk.listType === "ul" ? curUlPfx : blk.listType === "ol" ? curOlPfx : blk.listType === "ml" ? curMlPfx : "";
          const inner = blk.html ? `${escH(listPfx)}${blk.html}` : escH(listPfx + (blk.text || ""));
          html = `<p style="margin:4px 0;${buildRichCss(blk, 13.5)};">${inner || "&nbsp;"}</p>`;
        } else if (blk.type === "callout") {
          const inner = blk.html ? blk.html : escH(blk.text);
          html = `<div class="doc-callout-box" style="${buildRichCss(blk, 13)}">${inner}</div>`;
        } else if (blk.type === "ai_analysis") {
          const aiTitle = escH(blk.title || "AI 智能分析结论");
          const aiBody = escH(blk.text || "").replace(/\n/g, "<br/>");
          const modeTag = blk.mode === "llm" ? "LLM 深度分析" : "离线智能分析";
          html = `<div class="doc-ai-box" style="background:linear-gradient(135deg,#EEF2FF,#F5F3FF);border:1px solid #C7D2FE;border-left:4px solid #4F46E5;border-radius:6px;padding:12px 14px;margin:12px 0;color:#1E1B4B;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
              <strong style="font-size:13.5px;color:#4338CA;">✦ ${aiTitle}</strong>
              <span class="mono" style="font-size:10px;padding:1px 7px;border-radius:10px;background:#E0E7FF;color:#3730A3;">${modeTag}</span>
            </div>
            <div style="font-size:13px;line-height:1.72;">${aiBody}</div>
          </div>`;
        } else if (blk.type === "kpi") {
          const cells = (blk.items || [])
            .map((it) => `<div class="doc-kpi-cell"><div class="doc-kpi-lbl">${escH(it.label)}</div><div class="doc-kpi-val mono">${escH(it.value)}</div></div>`)
            .join("");
          html = `<div class="doc-kpi-row">${cells}</div>`;
        } else if (blk.type === "table") {
          const tTitle = blk.title ? `<div class="doc-mini-title">${escH(blk.title)}${blk.isReport ? ` <span class="badge badge-ok" style="margin-left:6px;">REPORT</span>` : ""}</div>` : "";
          let tblHtml = "";
          if (blk.reportGrid && blk.reportGrid.cells) {
            const g = blk.reportGrid;
            const skip = new Set();
            const spanMap = new Map();
            (g.merges || []).forEach((m) => {
              const rs = Math.min(m.r2, g.rows - 1) - m.r1 + 1;
              const cs = Math.min(m.c2, g.cols - 1) - m.c1 + 1;
              spanMap.set(`${m.r1},${m.c1}`, { rs, cs });
              for (let rr = m.r1; rr < m.r1 + rs; rr++) {
                for (let cc = m.c1; cc < m.c1 + cs; cc++) {
                  if (rr !== m.r1 || cc !== m.c1) skip.add(`${rr},${cc}`);
                }
              }
            });
            let trs = "";
            for (let r = 0; r < g.rows; r++) {
              let tds = "";
              for (let c = 0; c < g.cols; c++) {
                const k = `${r},${c}`;
                if (skip.has(k)) continue;
                const cell = g.cells[k] || {};
                const st = cell.style || {};
                const sp = spanMap.get(k);
                const spAttr = sp ? `${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ""}${sp.cs > 1 ? ` colspan="${sp.cs}"` : ""}` : "";
                const css = [
                  st.bg ? `background:${st.bg}` : "",
                  st.color ? `color:${st.color}` : "",
                  st.bold ? "font-weight:700" : "",
                  st.align ? `text-align:${st.align}` : "",
                ].filter(Boolean).join(";");
                tds += `<td${spAttr} style="${css}">${cell.svg || cell.html || escH(cell.display ?? "")}</td>`;
              }
              trs += `<tr>${tds}</tr>`;
            }
            tblHtml = `${tTitle}<div style="${Number(blk.height || 0) > 0 ? `height:${Number(blk.height)}px;overflow:auto;` : "overflow-x:auto;"}"><table class="doc-preview-tbl"><tbody>${trs}</tbody></table></div>`;
          } else {
            const ths = (blk.columns || []).map((c) => `<th>${escH(c)}</th>`).join("");
            const trs = (blk.rows || [])
              .map((row) => `<tr>${row.map((v) => `<td>${escH(v)}</td>`).join("")}</tr>`)
              .join("");
            tblHtml = `${tTitle}<table class="doc-preview-tbl"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
          }
          if (blk.isReport && ((blk.layoutMode && blk.layoutMode !== "inline") || Number(blk.w || 0) > 0 || (blk.align && blk.align !== "left"))) {
            const wb = buildWordBox(blk, 460);
            html = `<div class="${wb.cls}" style="${wb.style}">${tblHtml}</div>`;
          } else {
            html = tblHtml;
          }
        } else if (blk.type === "chart") {
          const cid = `docPrevChart_${idx}`;
          chartQueue.push({ cid, blk });
          const wb = buildWordBox(blk, 420);
          const hPx = Number(blk.height || 220);
          const rotDeg = Number(blk.rotate || 0);
          const rotCss = rotDeg ? `transform:rotate(${rotDeg}deg);` : "";
          figCounter++;
          const capHtml = blk.autoCaption ? `<div class="doc-caption-line">图 ${figCounter} · ${escH(blk.title || "")}</div>` : "";
          html = `<div class="${wb.cls}" style="${wb.style}">
            <div class="doc-mini-title">${escH(blk.title || "")}</div>
            <div id="${cid}" class="doc-chart-host" data-chart-idx="${idx}" data-chart-id="${escH(blk.id || "")}" data-chart-title="${escH(blk.title || "")}" style="width:100%;height:${hPx}px;overflow:hidden;${rotCss}"></div>
            ${capHtml}
          </div>`;
        } else if (blk.type === "textbox") {
          const wPx = Number(blk.w || 320);
          const hPx = Number(blk.height || 84);
          const bdr = `${Number(blk.borderWidth ?? 1.5)}px ${blk.borderStyle || "solid"} ${blk.borderColor || "#2563EB"}`;
          html = `<div class="doc-textbox-card" style="width:${wPx}px;max-width:100%;min-height:${hPx}px;background:${blk.bg || "#F8FAFC"};border:${bdr};color:${blk.color || "#0F172A"};text-align:${blk.align || "left"};margin:${blk.align === "center" ? "8px auto" : blk.align === "right" ? "8px 0 8px auto" : "8px 0"};">${escH(blk.text || "").replace(/\n/g, "<br>")}</div>`;
        } else if (blk.type === "shape") {
          const wPx = Number(blk.w || 220);
          const hPx = Number(blk.height || 76);
          const fill = blk.bg || "#EFF6FF";
          const stroke = blk.borderColor || "#2563EB";
          const sw = Number(blk.borderWidth ?? 2);
          const stp = blk.shapeType || "rect";
          let svgShape = `<rect x="${sw}" y="${sw}" width="${Math.max(10, wPx - sw * 2)}" height="${Math.max(10, hPx - sw * 2)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
          if (stp === "round_rect") svgShape = `<rect x="${sw}" y="${sw}" width="${Math.max(10, wPx - sw * 2)}" height="${Math.max(10, hPx - sw * 2)}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
          else if (stp === "ellipse") svgShape = `<ellipse cx="${wPx / 2}" cy="${hPx / 2}" rx="${Math.max(5, wPx / 2 - sw)}" ry="${Math.max(5, hPx / 2 - sw)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
          else if (stp === "arrow_right") svgShape = `<polygon points="${sw},${hPx * 0.28} ${wPx * 0.68},${hPx * 0.28} ${wPx * 0.68},${sw} ${wPx - sw},${hPx / 2} ${wPx * 0.68},${hPx - sw} ${wPx * 0.68},${hPx * 0.72} ${sw},${hPx * 0.72}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
          else if (stp === "arrow_both") svgShape = `<polygon points="${sw},${hPx / 2} ${wPx * 0.22},${sw} ${wPx * 0.22},${hPx * 0.3} ${wPx * 0.78},${hPx * 0.3} ${wPx * 0.78},${sw} ${wPx - sw},${hPx / 2} ${wPx * 0.78},${hPx - sw} ${wPx * 0.78},${hPx * 0.7} ${wPx * 0.22},${hPx * 0.7} ${wPx * 0.22},${hPx - sw}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
          else if (stp === "line") svgShape = `<line x1="${sw}" y1="${hPx / 2}" x2="${wPx - sw}" y2="${hPx / 2}" stroke="${stroke}" stroke-width="${Math.max(2, sw)}"/>`;
          html = `<div class="doc-shape-card" style="width:${wPx}px;max-width:100%;height:${hPx}px;margin:${blk.align === "center" ? "8px auto" : blk.align === "right" ? "8px 0 8px auto" : "8px 0"};">
            <svg class="doc-shape-svg" viewBox="0 0 ${wPx} ${hPx}" preserveAspectRatio="none">${svgShape}</svg>
            ${stp !== "line" ? `<div class="doc-shape-lbl" style="color:${blk.color || "#1E3A8A"};">${escH(blk.text || "")}</div>` : ""}
          </div>`;
        } else if (blk.type === "section_break") {
          html = "";
        } else if (blk.type === "barcode") {
          html = `<div class="doc-barcode-box" style="flex-direction:column;">${blk.svg || ""}<div class="mono" style="font-size:11px;color:var(--text-tertiary);">${escH(blk.text)}</div></div>`;
        } else if (blk.type === "divider") {
          const dColor = /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,\s%]+\)$/.test(String(blk.color || "").trim()) ? String(blk.color).trim() : "";
          const dHeight = Math.max(1, Math.min(12, Number(blk.height) || 1));
          const dStyle = dColor ? `border:none;border-top:${dHeight}px solid ${dColor};` : (blk.height ? `border:none;border-top:${dHeight}px solid var(--border-subtle);` : "");
          html = `<hr class="doc-divider-line" style="${dStyle}" />`;
        } else if (blk.type === "image") {
          const imgSrc = String(blk.url || blk.src || "").trim();
          const okSrc = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp);base64,|\/(?!\/)|\.\/)/i.test(imgSrc) ? this._escAttr(imgSrc) : "";
          const imgW = Math.max(60, Math.min(900, Number(blk.width) || 480));
          const alignCss = blk.align === "left" ? "text-align:left;" : blk.align === "right" ? "text-align:right;" : "text-align:center;";
          html = okSrc
            ? `<figure class="doc-img-block" style="margin:10px 0;${alignCss}"><img src="${okSrc}" alt="${this._escAttr(blk.caption || blk.alt || "")}" style="max-width:100%;width:${imgW}px;height:auto;border-radius:4px;" />${blk.caption ? `<figcaption style="font-size:11px;color:var(--text-tertiary);margin-top:4px;">${escH(blk.caption)}</figcaption>` : ""}</figure>`
            : `<div class="doc-img-block" style="margin:8px 0;padding:12px;border:1px dashed var(--border-subtle);text-align:center;font-size:12px;color:var(--text-tertiary);">图片地址无效</div>`;
        } else if (blk.type === "pagebreak") {
          html = "";
        } else if (blk.type === "signature") {
          html = `<div class="doc-sign-row"><span>${escH(blk.left)}</span><span style="text-align:center;">${escH(blk.center)}</span><span style="text-align:right;">${escH(blk.right)}</span></div>`;
        }
      }
      return { blk, html, isFloat };
    });

    const wmOverlay = wm
      ? `<div style="position:absolute;inset:0;pointer-events:none;display:flex;align-items:center;justify-content:center;overflow:hidden;z-index:1;">
          <span style="transform:rotate(-26deg);font-size:42px;font-weight:700;color:var(--text-tertiary);opacity:0.12;white-space:nowrap;">${escH(wm)}</span>
         </div>`
      : "";

    const hasDocBackWidget = (doc.blocks || []).some((b) => (b.type === "chart" || b.isReport) && b.layoutMode === "float_back");
    const paperMapMm = { A3: [297, 420], A4: [210, 297], A5: [148, 210], B5: [176, 250], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
    let pwMm = 210, phMm = 297;
    if (pg.paper === "Custom") {
      pwMm = Math.max(80, Math.min(600, Number(pg.customWidthMm || 210)));
      phMm = Math.max(80, Math.min(600, Number(pg.customHeightMm || 297)));
    } else {
      const sz = paperMapMm[pg.paper] || paperMapMm.A4;
      pwMm = sz[0]; phMm = sz[1];
    }
    if (isLand && pwMm < phMm) [pwMm, phMm] = [phMm, pwMm];
    else if (!isLand && pwMm > phMm && pg.paper !== "Custom") [pwMm, phMm] = [phMm, pwMm];
    const mm2px = (mm) => Math.round(Number(mm || 0) * 3.7795);
    const baseM = Number(pg.marginMm ?? 18) || 18;
    const mT = mm2px(pg.marginTopMm ?? baseM);
    const mB = mm2px(pg.marginBottomMm ?? baseM);
    const mL = mm2px(pg.marginLeftMm ?? baseM);
    const mR = mm2px(pg.marginRightMm ?? baseM);
    const padTop = Math.max(12, mT);
    const padBottom = Math.max(12, mB);
    const padLeft = Math.max(14, mL);
    const padRight = Math.max(14, mR);
    const wPx = mm2px(pwMm);
    const pageH = Math.max(520, mm2px(phMm));
    const contentW = Math.max(200, wPx - padLeft - padRight);
    const hDist = Math.max(6, mm2px(Math.min(pg.marginTopMm ?? baseM, pg.headerDistanceMm ?? 12)));
    const fDist = Math.max(6, mm2px(Math.min(pg.marginBottomMm ?? baseM, pg.footerDistanceMm ?? 12)));
    const effPadTop = pg.showHeader ? Math.max(padTop, hDist + 38) : padTop;
    const effPadBottom = pg.showFooter ? Math.max(padBottom, fDist + 38) : padBottom;
    const bodyH = Math.max(160, pageH - effPadTop - effPadBottom);
    const pStart = Math.max(1, Number(pg.pageNumberStart || 1));

    const hasHSlots = "headerLeft" in pg || "headerCenter" in pg || "headerRight" in pg;
    const hL = hasHSlots ? (pg.headerLeft || "") : "";
    const hC = hasHSlots ? (pg.headerCenter || "") : "";
    const hR = hasHSlots ? (pg.headerRight || "") : (pg.headerText || (doc.document && doc.document.name) || "");
    const hasFSlots = "footerLeft" in pg || "footerCenter" in pg || "footerRight" in pg;
    const fL = hasFSlots ? (pg.footerLeft || "") : "";
    const fC = hasFSlots ? (pg.footerCenter || "") : (pg.footerText || "");
    const fR = hasFSlots ? (pg.footerRight || "") : "";

    // 离屏测量每个内容块在真实版心宽度下的像素高度，严格按物理页高自动拆页
    const measHost = document.createElement("div");
    measHost.className = `doc-paper-body ${Number(pg.columns) === 2 ? "doc-cols-2" : ""}`;
    measHost.style.cssText = `position:fixed;left:-99999px;top:0;width:${contentW}px;visibility:hidden;pointer-events:none;box-sizing:border-box;`;
    measHost.innerHTML = blockItems
      .map((it, i) => (it.isFloat || !it.html ? "" : `<div data-m-idx="${i}" style="display:flow-root;">${it.html}</div>`))
      .join("");
    document.body.appendChild(measHost);
    const measuredH = new Map();
    measHost.querySelectorAll("[data-m-idx]").forEach((node) => {
      measuredH.set(Number(node.dataset.mIdx), node.offsetHeight || 22);
    });
    measHost.remove();

    const pages = [];
    let curPage = [];
    let curH = 0;
    let curOverflowSingle = false;
    let curSectionLand = isLand;
    const flushPage = () => {
      if (curPage.length) {
        pages.push({ items: curPage, overflowSingle: curOverflowSingle, landscape: curSectionLand });
        curPage = [];
        curH = 0;
        curOverflowSingle = false;
      }
    };

    blockItems.forEach((it, i) => {
      if (it.blk.type === "pagebreak") {
        flushPage();
        return;
      }
      if (it.blk.type === "section_break") {
        flushPage();
        curSectionLand = it.blk.orientation === "landscape";
        return;
      }
      if (it.blk.type === "cover_banner") {
        flushPage();
        pages.push({ items: [it], overflowSingle: false, landscape: curSectionLand });
        return;
      }
      if (!it.html) return;
      if (it.isFloat) {
        curPage.push(it);
        return;
      }
      const h = measuredH.get(i) || 22;
      const effBodyH = curSectionLand !== isLand ? Math.max(160, wPx - effPadTop - effPadBottom) : bodyH;
      if (curPage.length > 0 && curH + h > effBodyH + 1) {
        flushPage();
      }
      curPage.push(it);
      curH += h;
      if (h > effBodyH + 1) curOverflowSingle = true;
    });
    flushPage();
    if (!pages.length) pages.push({ items: [], overflowSingle: false, landscape: isLand });

    const totalPages = pages.length;
    const pnFmt = String(pg.pageNumFormat || "arabic");
    const fmtPn = (num) => {
      const n = Math.max(1, Number(num) || 1);
      if (pnFmt === "roman" || pnFmt === "upperRoman" || pnFmt === "ROMAN" || pnFmt === "lowerRoman") {
        const pairs = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
        let rem = n, out = "";
        for (const [v, s] of pairs) { while (rem >= v) { out += s; rem -= v; } }
        return pnFmt === "lowerRoman" ? out.toLowerCase() : out;
      }
      if (pnFmt === "chinese" || pnFmt === "zh") {
        const d = "零一二三四五六七八九";
        if (n < 10) return d[n];
        if (n < 100) return `${Math.floor(n / 10) === 1 ? "" : d[Math.floor(n / 10)]}十${n % 10 ? d[n % 10] : ""}`;
        return String(n).split("").map((c) => d[Number(c)] || c).join("");
      }
      if (pnFmt === "dash") return `- ${n} -`;
      return String(n);
    };
    const colsCls = Number(pg.columns) === 2 ? "doc-cols-2" : "";
    const pagesHtml = pages
      .map((pgObj, pi) => {
        const pgIsLand = Boolean(pgObj.landscape);
        const pgWPx = pgIsLand !== isLand ? pageH : wPx;
        const pgHPx = pgIsLand !== isLand ? wPx : pageH;
        const curNo = pStart + pi;
        const subPn = (s) => {
          const raw = s && typeof s === "object" ? (s.text || s.title || s.label || "") : (s || "");
          return escH(String(raw).replaceAll("&P", fmtPn(curNo)).replaceAll("&N", fmtPn(totalPages)));
        };
        const skipFirstHf = Boolean(pg.differentFirstPage) && pi === 0;
        const isEvenPg = Boolean(pg.differentOddEven) && curNo % 2 === 0;
        const hasEvH = isEvenPg && Boolean(pg.evenHeaderLeft || pg.evenHeaderCenter || pg.evenHeaderRight);
        const hasEvF = isEvenPg && Boolean(pg.evenFooterLeft || pg.evenFooterCenter || pg.evenFooterRight);
        const pgHL = isEvenPg ? (hasEvH ? (pg.evenHeaderLeft || "") : hR) : hL;
        const pgHC = isEvenPg ? (hasEvH ? (pg.evenHeaderCenter || "") : hC) : hC;
        const pgHR = isEvenPg ? (hasEvH ? (pg.evenHeaderRight || "") : hL) : hR;
        const pgFL = isEvenPg ? (hasEvF ? (pg.evenFooterLeft || "") : fR) : fL;
        const pgFC = isEvenPg ? (hasEvF ? (pg.evenFooterCenter || "") : fC) : fC;
        const pgFR = isEvenPg ? (hasEvF ? (pg.evenFooterRight || "") : fL) : fR;
        const hdrCenterW = Math.min(82, Math.max(14, Number(pg.headerCenterWidth || 34)));
        const ftrCenterW = Math.min(82, Math.max(14, Number(pg.footerCenterWidth || 34)));
        const prevHdrHtml =
          pg.showHeader !== false && !skipFirstHf
            ? `<div class="doc-hf-zone is-header ${pg.headerBorder === false ? "no-border" : ""}" style="--hf-center:${hdrCenterW}%;font-size:${Number(pg.headerFontSize || 11)}px;color:${escH(pg.headerColor || "var(--text-tertiary)")};margin-top:-${Math.max(0, padTop - hDist)}px;margin-bottom:${Math.max(8, Math.round(padTop * 0.35))}px;cursor:default;">
                <span class="doc-hf-slot slot-left">${subPn(pgHL)}</span>
                <span class="doc-hf-slot slot-center">${subPn(pgHC)}</span>
                <span class="doc-hf-slot slot-right">${subPn(pgHR)}</span>
              </div>`
            : "";
        const prevFtrHtml =
          pg.showFooter !== false && !skipFirstHf
            ? `<div class="doc-hf-zone is-footer ${pg.footerBorder === false ? "no-border" : ""}" style="--hf-center:${ftrCenterW}%;font-size:${Number(pg.footerFontSize || 11)}px;color:${escH(pg.footerColor || "var(--text-tertiary)")};margin-bottom:-${Math.max(0, padBottom - fDist)}px;margin-top:auto;cursor:default;">
                <span class="doc-hf-slot slot-left">${subPn(pgFL)}</span>
                <span class="doc-hf-slot slot-center">${subPn(pgFC)}</span>
                <span class="doc-hf-slot slot-right">${subPn(pgFR)}</span>
              </div>`
            : "";
        const pageBody = pgObj.items.map((x) => x.html).join("");
        const paperStyle = [
          `width:${pgWPx}px`,
          pgObj.overflowSingle ? `min-height:${pgHPx}px` : `height:${pgHPx}px`,
          `padding:${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`,
          pg.pageBg ? `background:${pg.pageBg}` : "",
        ].filter(Boolean).join(";");

        return `<div class="doc-paper doc-paper-real print-paper ${pgIsLand ? "landscape" : ""} ${hasDocBackWidget ? "has-back-widget" : ""} ${pg.showPageBorder ? "has-page-border" : ""}" data-page-no="${curNo}" style="${paperStyle}">
          ${wmOverlay}
          ${prevHdrHtml}
          <div class="doc-paper-body ${colsCls}">${pageBody || `<div class="empty-tip">—</div>`}</div>
          ${prevFtrHtml}
        </div>`;
      })
      .join(`<div class="doc-page-gap-toggle" data-tip="双击隐藏空白（合并页面）" title="双击隐藏空白（合并页面）"></div>`);

    stage.innerHTML = `<div class="doc-preview-pages">${pagesHtml}</div>`;
    const previewPagesEl = stage.querySelector(".doc-preview-pages");
    previewPagesEl?.querySelectorAll(".doc-page-gap-toggle").forEach((gapEl) => {
      gapEl.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const isCompact = previewPagesEl.classList.toggle("is-compact-pages");
        const nextTip = isCompact ? "双击显示空白（分割页面）" : "双击隐藏空白（合并页面）";
        previewPagesEl.querySelectorAll(".doc-page-gap-toggle").forEach((g) => {
          g.dataset.tip = nextTip;
          g.title = nextTip;
        });
      });
    });

    // 复用离线高精度大屏控件引擎绘制文档内嵌全量可视化控件
    requestAnimationFrame(() => {
      chartQueue.forEach(({ cid, blk }) => {
        const host = document.getElementById(cid);
        if (!host) return;
        const rows =
          Array.isArray(blk.rows) && blk.rows.length
            ? blk.rows
            : (blk.labels || []).map((lbl, i) => {
                const row = { [blk.xField || "x"]: lbl, [blk.yField || "y"]: (blk.values || [])[i] ?? 0 };
                if (blk.yField2) row[blk.yField2] = (blk.values2 || [])[i] ?? 0;
                return row;
              });
        const dsCode = blk.datasetCode || "__doc_chart";
        const widget = {
          id: cid,
          type: blk.chartType === "donut" ? "pie" : blk.chartType || "bar",
          title: blk.title || "",
          style: blk.style || {},
          dataConfig: {
            datasetCode: dsCode,
            xField: blk.xField || "x",
            yField: blk.yField || "y",
            yField2: blk.yField2 || "",
            valueField: blk.valueField || blk.yField || "y",
            columns: blk.columns || blk.fields || Object.keys(rows[0] || {}),
          },
        };
        renderBiWidget(host, widget, { [dsCode]: { fields: blk.fields || Object.keys(rows[0] || {}), rows } }, {});
      });
    });
  }

  /** 收集当前运行预览页面所绑定的全部数据集编码（空时回退通配 *） */
  _collectActiveDatasetCodes() {
    const out = new Set();
    const scanText = (txt) => {
      if (typeof txt !== "string") return;
      const re = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\.|(?:\(|\}))/g;
      let m;
      while ((m = re.exec(txt)) !== null) {
        if (!m[1].startsWith("_")) out.add(m[1]);
      }
    };
    if (this.mode === "dashboard" && this.dashboard?.config) {
      const cfg = this.dashboard.config;
      (cfg.widgets || []).forEach((w) => { if (w.dataConfig?.datasetCode) out.add(w.dataConfig.datasetCode); });
      (cfg.pages || []).forEach((pg) => (pg.widgets || []).forEach((w) => { if (w.dataConfig?.datasetCode) out.add(w.dataConfig.datasetCode); }));
      Object.keys(this.dashboardData || {}).forEach((k) => { if (k && k !== "__mock__") out.add(k); });
    } else if (this.mode === "report") {
      const cfg = this.draftConfig || {};
      (cfg.datasetCodes || []).forEach((c) => out.add(c));
      (cfg.sheets || []).forEach((sh) => {
        Object.values(sh.cells || {}).forEach((cell) => scanText(cell?.value));
        (sh.charts || []).forEach((ch) => { if (ch.datasetCode) out.add(ch.datasetCode); });
      });
      ((this.renderedReport?.sheets) || []).forEach((sh) => {
        (sh.charts || []).forEach((ch) => { if (ch.datasetCode) out.add(ch.datasetCode); });
        Object.values(sh.cells || {}).forEach((cell) => { if (cell?.editable?.datasetCode) out.add(cell.editable.datasetCode); });
      });
    } else if (this.mode === "document" && this.renderedDoc) {
      const blocks = this.draftConfig?.blocks || this.renderedDoc.blocks || [];
      blocks.forEach((b) => {
        if (b.datasetCode) out.add(b.datasetCode);
        scanText(b.text);
        scanText(b.expr);
        (b.items || []).forEach((it) => scanText(it?.expr));
      });
    }
    return out.size ? [...out].sort() : ["*"];
  }

  /** 生成紧凑实时连接状态胶囊（含 SSE/轮询周期切换与时间戳） */
  _renderRealtimeControlHtml() {
    const isOff = this._rtMode === "off";
    const cls = isOff ? "is-paused" : (this._rtStale ? "is-stale" : "");
    const statusTxt = this._rtStale
      ? "库已更新·点击同步"
      : isOff
      ? "已暂停"
      : (this._rtLastSync ? `实时 ${this._rtLastSync}` : "实时");
    const truncList = (this.mode === "report" && Array.isArray(this.renderedReport?.truncatedDatasets))
      ? this.renderedReport.truncatedDatasets
      : [];
    const truncHtml = truncList.length
      ? `<span class="rt-trunc-badge" title="以下数据集行数超过单次上限已截断：${truncList.join(", ")}">已截断(${truncList.length})</span>`
      : "";
    return `
      ${truncHtml}
      ${this._renderDeviceModeSwitcher()}
      <span class="rt-status-pill ${cls}" id="rtStatusPill" title="数据库实时变更通道">
        <span class="rt-dot"></span>
        <span class="mono" id="rtSyncText">${statusTxt}</span>
        <select class="ctrl-select" id="selPreviewRtMode" style="height:18px;border:none;background:transparent;padding:0 2px;font-size:11px;width:62px;" title="切换实时更新策略">
          <option value="sse" ${this._rtMode === "sse" ? "selected" : ""}>实时</option>
          <option value="5" ${this._rtMode === "5" ? "selected" : ""}>5s</option>
          <option value="15" ${this._rtMode === "15" ? "selected" : ""}>15s</option>
          <option value="30" ${this._rtMode === "30" ? "selected" : ""}>30s</option>
          <option value="off" ${this._rtMode === "off" ? "selected" : ""}>暂停</option>
        </select>
      </span>`;
  }

  _bindRealtimeControl() {
    const sel = document.getElementById("selPreviewRtMode");
    if (sel) {
      sel.onchange = () => {
        this._rtMode = sel.value || "sse";
        this._rtStale = false;
        this._syncRealtimeSubscription();
        const pill = document.getElementById("rtStatusPill");
        pill?.classList.toggle("is-paused", this._rtMode === "off");
        const txt = document.getElementById("rtSyncText");
        if (txt) txt.textContent = this._rtMode === "off" ? "已暂停" : (this._rtLastSync ? `实时 ${this._rtLastSync}` : "实时");
      };
    }
    document.getElementById("rtStatusPill")?.addEventListener("click", (e) => {
      if (e.target.tagName === "SELECT" || !this._rtStale) return;
      this._rtStale = false;
      this._handleRealtimeDatasetUpdate("*");
    });
    this._bindMobileToggle();
    const enhCfg = this.mode === "dashboard"
      ? this.dashboard?.config
      : (this.draftConfig || this.renderedReport?.report?.config || this.renderedDoc?.document?.config || null);
    if (enhCfg?.enhance) {
      const sig = `${this.mode}:${this.targetId}:${enhCfg.enhance.js || ""}`;
      if (this._lastEnhSig !== sig) {
        this._lastEnhSig = sig;
        this._applyEnhance(enhCfg);
      } else if (enhCfg.enhance.css) {
        this._applyEnhance({ enhance: { css: enhCfg.enhance.css, js: "" } });
      }
    } else {
      document.getElementById("previewEnhanceStyle")?.remove();
      this._lastEnhSig = "";
    }
  }

  /** 建立或复用单一 SSE 连接，并在切换为秒级轮询时平滑切换定时器 */
  _syncRealtimeSubscription() {
    const panel = document.getElementById("view-preview");
    const isShare = document.body.classList.contains("share-mode");
    const visible = Boolean((panel && panel.classList.contains("active")) || isShare);
    if (!visible || this._rtMode === "off") {
      if (this._sseSource) { try { this._sseSource.close(); } catch { /* ignore */ } this._sseSource = null; }
      if (this._rtPollTimer) { clearInterval(this._rtPollTimer); this._rtPollTimer = null; }
      this._rtSubsKey = "";
      return;
    }

    if (/^\d+$/.test(this._rtMode)) {
      if (this._sseSource) { try { this._sseSource.close(); } catch { /* ignore */ } this._sseSource = null; }
      this._rtSubsKey = "";
      if (this._rtPollTimer) clearInterval(this._rtPollTimer);
      const ms = Math.max(2000, Number(this._rtMode) * 1000);
      this._rtPollTimer = setInterval(() => this._handleRealtimeDatasetUpdate("*"), ms);
      return;
    }

    if (this._rtPollTimer) { clearInterval(this._rtPollTimer); this._rtPollTimer = null; }
    const codes = this._collectActiveDatasetCodes();
    const key = `${this.mode}:${this.targetId}:${codes.join(",")}`;
    if (this._sseSource && this._rtSubsKey === key && this._sseSource.readyState !== 2) return;
    if (this._sseSource) { try { this._sseSource.close(); } catch { /* ignore */ } this._sseSource = null; }

    this._rtSubsKey = key;
    const url = `/api/realtime/stream?datasets=${encodeURIComponent(codes.join(","))}`;
    try {
      const es = new EventSource(url);
      this._sseSource = es;
      es.addEventListener("connected", () => {
        const nowStr = new Date().toLocaleTimeString([], { hour12: false });
        this._rtLastSync = nowStr;
        const txt = document.getElementById("rtSyncText");
        if (txt && !this._rtStale) txt.textContent = `实时 ${nowStr}`;
      });
      es.addEventListener("dataset_updated", (ev) => {
        try {
          const data = JSON.parse(ev.data || "{}");
          this._handleRealtimeDatasetUpdate(data.dataset_code || "*");
        } catch {
          this._handleRealtimeDatasetUpdate("*");
        }
      });
      es.onerror = () => {
        if (this._sseSource !== es) return;
        try { es.close(); } catch { /* ignore */ }
        this._sseSource = null;
        this._rtSubsKey = "";
        if (this._rtReconnectTimer) clearTimeout(this._rtReconnectTimer);
        this._rtReconnectTimer = setTimeout(() => {
          if (this._rtMode === "sse") this._syncRealtimeSubscription();
        }, 4000);
      };
    } catch { /* ignore */ }
  }

  /** 收到数据集变更事件后执行 350ms 合并节流，并按运行态类型执行局部无闪烁增量刷新 */
  async _handleRealtimeDatasetUpdate(datasetCode = "*") {
    if (document.hidden) {
      this._rtPendingWhileHidden = true;
      return;
    }
    this._rtBatchCodes = this._rtBatchCodes || new Set();
    this._rtBatchCodes.add(datasetCode || "*");
    if (this._rtDebounceTimer) return;
    this._rtDebounceTimer = setTimeout(() => {
      this._rtDebounceTimer = null;
      const batch = [...(this._rtBatchCodes || [])];
      this._rtBatchCodes = new Set();
      const targetCode = batch.includes("*") ? "*" : (batch.length === 1 ? batch[0] : batch);
      this._flushRealtimeDatasetUpdate(targetCode);
    }, 320);
  }

  async _flushRealtimeDatasetUpdate(datasetCode = "*") {
    if (this._rtBusy) return;
    const panel = document.getElementById("view-preview");
    const isShare = document.body.classList.contains("share-mode");
    if (!((panel && panel.classList.contains("active")) || isShare)) {
      this.stopTimers();
      return;
    }
    this._rtBusy = true;
    const nowStr = new Date().toLocaleTimeString([], { hour12: false });
    try {
      if (this.mode === "dashboard" && this.dashboard) {
        const hitList = datasetCode === "*" ? [] : (Array.isArray(datasetCode) ? datasetCode : [datasetCode]);
        const res = await api.fetchDashboardData(this.targetId, this.linkParams, this.dashboard.config, {
          page_index: this.biPageIdx,
          only_datasets: hitList.length ? hitList : undefined,
        });
        this.dashboardData = { ...(this.dashboardData || {}), ...(res.datasets || {}) };
        const cfg = this.dashboard.config || {};
        const pages = Array.isArray(cfg.pages) && cfg.pages.length ? cfg.pages : [{ name: "主屏", widgets: cfg.widgets || [] }];
        const activePage = pages[this.biPageIdx] || pages[0];
        const canvas = document.getElementById("previewBiCanvas");
        if (canvas) {
          const rt = this._screenRuntime;
          if (rt) rt.datasetsMap = this.dashboardData;
          (activePage.widgets || []).forEach((w) => {
            const ds = w.dataConfig?.datasetCode || "";
            if (hitList.length && !hitList.includes(ds)) return;
            const tbody = canvas.querySelector(`.bi-widget[data-wid="${w.id}"] .bi-widget-body`);
            if (tbody) {
              rt?._disposeNodeResources?.(tbody);
              renderBiWidget(tbody, w, this.dashboardData, {
                linkParams: this.linkParams,
                onLinkClick: this._dashboardLinkHandler,
                interactive: true,
                runtime: rt,
                pages,
                activePageIdx: this.biPageIdx,
                onSignal: rt ? (srcW, sig, payload) => rt.emit(srcW.id, sig, payload) : undefined,
                onRequestWriteback: rt ? (req) => rt.openWritebackModal(req) : undefined,
                onRequestBatchWriteback: rt ? (req) => rt.openBatchWritebackModal(req) : undefined,
                onRequestInsertRow: rt ? (req) => rt.openInsertRowModal(req) : undefined,
              });
            }
          });
        }
      } else if (this.mode === "report" && this.renderedReport) {
        if (this.dirtyFillMap.size > 0) {
          this._rtStale = true;
          const pill = document.getElementById("rtStatusPill");
          pill?.classList.add("is-stale");
          const txt = document.getElementById("rtSyncText");
          if (txt) txt.textContent = "库已更新·点击同步";
          return;
        }
        const box = document.getElementById("previewContainer");
        const prevScrollTop = box ? box.scrollTop : 0;
        const prevScrollLeft = box ? box.scrollLeft : 0;
        const nextRendered = await api.renderReport(this.targetId, this.runtimeParams, this.draftConfig);
        const oldSheet = (this.renderedReport.sheets || [])[this.activeSheetIdx];
        const newSheet = (nextRendered.sheets || [])[this.activeSheetIdx];
        this.renderedReport = nextRendered;
        if (oldSheet && newSheet && oldSheet.rows === newSheet.rows && oldSheet.cols === newSheet.cols) {
          let patched = 0;
          Object.entries(newSheet.cells || {}).forEach(([k, nCell]) => {
            const oCell = (oldSheet.cells || {})[k];
            const nDisp = String(nCell.display ?? "");
            if (oCell && String(oCell.display ?? "") === nDisp) return;
            const [r, c] = k.split(",");
            const td = box?.querySelector(`td[data-r="${r}"][data-c="${c}"]`);
            if (td && !td.querySelector("input,select")) {
              td.textContent = nDisp;
              td.classList.remove("cell-live-flash");
              void td.offsetWidth;
              td.classList.add("cell-live-flash");
              patched++;
            }
          });
          if (patched === 0) this.renderReportView();
        } else {
          this.renderReportView();
        }
        if (box) { box.scrollTop = prevScrollTop; box.scrollLeft = prevScrollLeft; }
      } else if (this.mode === "document" && this.renderedDoc) {
        const box = document.getElementById("previewContainer");
        const prevScrollTop = box ? box.scrollTop : 0;
        this.renderedDoc = await api.renderDocument(this.targetId, this.runtimeParams, this.draftConfig);
        this.renderDocumentView();
        if (box) box.scrollTop = prevScrollTop;
      }
      this._rtStale = false;
      this._rtLastSync = nowStr;
      document.getElementById("rtStatusPill")?.classList.remove("is-stale");
      const txt = document.getElementById("rtSyncText");
      if (txt) txt.textContent = `实时 ${nowStr}`;
    } catch { /* ignore transient refresh errors */ } finally {
      this._rtBusy = false;
    }
  }

  /** 无预览静默直连打印：先向后端签发短期 PDF 票据，再送达本地打印桥 (127.0.0.1:18099) */
  async _triggerSilentPrint(targetType) {
    try {
      const tk = await api.createPrintTicket(targetType, this.targetId, this.runtimeParams || {});
      const pdfRel = tk.url_path || tk.pdf_url || "";
      const absPdfUrl = `${window.location.origin}${pdfRel}`;
      const title = document.getElementById("previewTitle")?.textContent || "report";
      try {
        const res = await fetch("http://127.0.0.1:18099/print", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pdf_url: absPdfUrl, title }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast("已静默送达本地打印桥", "ok");
        return;
      } catch {
        if (this.ctx.openModal) {
          this.ctx.openModal(
            "本地直连打印桥未启动",
            `<div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
              <div>请在本机终端启动轻量打印桥后再点击「直连打印」：</div>
              <pre class="mono" style="margin:0;padding:8px;background:var(--bg-subtle);border-radius:4px;">python tools/print_bridge.py</pre>
              <div>或直接打开本次已签发的矢量 PDF 票据：</div>
              <a class="btn btn-primary" href="${pdfRel}" target="_blank" style="align-self:flex-start;">打开 PDF 票据</a>
            </div>`,
            `<button class="btn" id="mdlSpClose">${t("act.cancel")}</button>`
          );
          document.getElementById("mdlSpClose")?.addEventListener("click", this.ctx.closeModal);
        } else {
          window.open(pdfRel, "_blank");
        }
      }
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  /** 三端通用：加载并渲染常用查询方案书签（下拉切换 / 存方案 / 删除，保留当前选中态） */
  async _attachQueryPresets(hostEl, getCurParams, onApply) {
    if (!hostEl || !this.targetId || !this.mode) return;
    const scopeKey = `${this.mode}:${this.targetId}`;
    this._activePresetByScope = this._activePresetByScope || new Map();
    const renderBox = (list) => {
      const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
      const activeId = this._activePresetByScope.get(scopeKey) || 0;
      const validActive = list.some((p) => p.id === activeId) ? activeId : 0;
      if (!validActive) this._activePresetByScope.delete(scopeKey);
      const isShareMode = document.body.classList.contains("share-mode");
      hostEl.innerHTML = `
        <select class="ctrl-select" id="selQueryPreset" style="width:118px;height:24px;" title="常用查询方案书签">
          <option value="">查询方案 (${list.length})</option>
          ${list.map((p) => `<option value="${p.id}" ${p.id === validActive ? "selected" : ""}>${escH(p.name)}</option>`).join("")}
        </select>
        ${isShareMode ? "" : `<button type="button" class="btn btn-xs" id="btnSaveQueryPreset" title="将当前查询条件存为书签">存方案</button>`}
        ${!isShareMode && list.length ? `<button type="button" class="btn btn-xs btn-ghost" id="btnDelQueryPreset" style="color:var(--danger);" title="删除选中的查询方案">✕</button>` : ""}
      `;
      const sel = hostEl.querySelector("#selQueryPreset");
      sel?.addEventListener("change", () => {
        const pid = Number(sel.value);
        if (!pid) { this._activePresetByScope.delete(scopeKey); return; }
        const found = list.find((x) => x.id === pid);
        if (found) {
          this._activePresetByScope.set(scopeKey, pid);
          onApply(found.params || {});
        }
      });
      hostEl.querySelector("#btnSaveQueryPreset")?.addEventListener("click", () => {
        if (!this.ctx.openModal) return;
        this.ctx.openModal(
          "保存常用查询方案",
          `<div class="prop-grid" style="grid-template-columns:80px 1fr;">
            <label>方案名称</label><input class="ctrl-input" id="qpNameInp" placeholder="如：华东Q4高优订单" />
          </div>`,
          `<button class="btn" id="mdlQpCancel">${t("act.cancel")}</button>
           <button class="btn btn-primary" id="mdlQpOk">${t("act.save")}</button>`
        );
        document.getElementById("mdlQpCancel")?.addEventListener("click", this.ctx.closeModal);
        document.getElementById("mdlQpOk")?.addEventListener("click", async () => {
          const name = document.getElementById("qpNameInp")?.value.trim() || "";
          if (!name) { showToast("请输入方案名称", "warn"); return; }
          try {
            const created = await api.createQueryPreset({
              target_type: this.mode,
              target_id: this.targetId,
              name,
              params: getCurParams() || {},
            });
            if (created?.id) this._activePresetByScope.set(scopeKey, created.id);
            this.ctx.closeModal();
            showToast("已保存查询方案", "ok");
            const nextList = await api.listQueryPresets(this.mode, this.targetId).catch(() => []);
            renderBox(nextList);
          } catch (err) { showToast(err.message, "danger"); }
        });
      });
      hostEl.querySelector("#btnDelQueryPreset")?.addEventListener("click", () => {
        const pid = Number(sel?.value || this._activePresetByScope.get(scopeKey) || 0);
        if (!pid) { showToast("请先在下拉框中选择要删除的方案", "warn"); return; }
        const hit = list.find((x) => x.id === pid);
        const doDel = async () => {
          try {
            await api.deleteQueryPreset(pid);
            this._activePresetByScope.delete(scopeKey);
            showToast("已删除查询方案", "ok");
            const nextList = await api.listQueryPresets(this.mode, this.targetId).catch(() => []);
            renderBox(nextList);
          } catch (err) { showToast(err.message, "danger"); }
        };
        if (this.ctx.confirmDanger) {
          this.ctx.confirmDanger("删除查询方案", `确定删除查询方案「${hit?.name || pid}」吗？`, doDel);
        } else {
          doDel();
        }
      });
    };
    const presets = await api.listQueryPresets(this.mode, this.targetId).catch(() => []);
    renderBox(presets);
  }

  /** 填报写回历史与一键批次撤销弹窗（含字段前后值 Diff 摘要与二次高危确认） */
  async _openWritebackHistoryModal(tableName, datasourceId = null) {
    if (!this.ctx.openModal) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const fmtDiff = (batch) => {
      const items = batch.items || [];
      const lines = items.slice(0, 4).map((it) => {
        if (it.action === "update") {
          const b = it.before || {};
          const a = it.after || {};
          const chg = Object.keys(a).filter((k) => String(b[k] ?? "") !== String(a[k] ?? ""));
          const desc = chg.slice(0, 3).map((k) => `${k}: ${b[k] ?? "∅"} → ${a[k] ?? "∅"}`).join("; ");
          return `#${it.pk_value} ${desc || "更新"}`;
        }
        if (it.action === "insert") return `+新增 #${it.pk_value}`;
        if (it.action === "delete") return `-删除 #${it.pk_value}`;
        return `${it.action} #${it.pk_value}`;
      });
      if (items.length > 4) lines.push(`...共 ${items.length} 条`);
      return lines.join(" | ");
    };
    const paint = async () => {
      const batches = await api.listWritebackHistory(tableName, 20).catch(() => []);
      this.ctx.openModal(
        `填报写回历史 · ${tableName} (${batches.length})`,
        `<div class="table-wrap" style="max-height:340px;border:1px solid var(--border-subtle);">
          <table class="data-table">
            <thead><tr><th style="width:132px;">时间</th><th style="width:66px;">操作人</th><th>变更明细 (Before → After)</th><th style="width:82px;">操作</th></tr></thead>
            <tbody>${batches.map((b) => `
              <tr>
                <td class="mono" style="font-size:11px;">${escH(b.created_at)}</td>
                <td>${escH(b.username || "anonymous")}</td>
                <td style="font-size:11.5px;">
                  <div><strong>改 ${b.counts?.update || 0} / 增 ${b.counts?.insert || 0} / 删 ${b.counts?.delete || 0}</strong></div>
                  <div class="mono" style="color:var(--text-secondary);font-size:11px;">${escH(fmtDiff(b))}</div>
                </td>
                <td><button type="button" class="btn btn-xs btn-danger" data-wb-rb="${escH(b.batch_id)}">撤销</button></td>
              </tr>`).join("") || `<tr><td colspan="4" class="empty-cell">暂无写回历史记录</td></tr>`}
            </tbody>
          </table>
        </div>`,
        `<button class="btn" id="mdlWbhClose">关闭</button>`
      );
      document.getElementById("mdlWbhClose")?.addEventListener("click", this.ctx.closeModal);
      document.querySelectorAll("[data-wb-rb]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const bid = btn.dataset.wbRb;
          const doRollback = async () => {
            try {
              const res = await api.rollbackWritebackBatch(bid, datasourceId);
              showToast(`已撤销批次 ${bid}（还原 ${res.reverted || 0} 条记录）`, "ok");
              await this.runReport();
            } catch (err) { showToast(err.message, "danger"); }
          };
          if (this.ctx.confirmDanger) {
            this.ctx.confirmDanger("确认撤销写回批次", `确认逆序撤销批次 ${bid}？将按历史快照覆盖还原目标表「${tableName}」中的数据。`, doRollback);
          } else {
            this.ctx.closeModal();
            doRollback();
          }
        });
      });
    };
    await paint();
  }

  /** 按参数字段值列表批量拆分导出 ZIP 弹窗（切换参数自动联动候选值复选勾选） */
  _openBatchSplitExportModal(targetType, title, paramsDef = []) {
    if (!this.ctx.openModal) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    const pList = Array.isArray(paramsDef) ? paramsDef.filter((p) => p && p.name) : [];
    const defaultParam = pList[0]?.name || "region";
    const fmtOpts = targetType === "document"
      ? `<option value="pdf">PDF (矢量)</option><option value="docx">DOCX (Word)</option><option value="html">HTML</option>`
      : `<option value="pdf">PDF (矢量)</option><option value="xlsx">Excel (.xlsx)</option><option value="docx">Word (.docx)</option><option value="html">HTML</option>`;
    this.ctx.openModal(
      `按字段批量拆分导出 ZIP · ${title}`,
      `<div class="prop-grid" style="grid-template-columns:92px 1fr;">
        <label>拆分参数名</label>
        ${pList.length
          ? `<select class="ctrl-select mono" id="bsParamSel">${pList.map((p) => `<option value="${escH(p.name)}">${escH(p.label || p.name)} (${escH(p.name)})</option>`).join("")}</select>`
          : `<input class="ctrl-input mono" id="bsParamSel" value="${escH(defaultParam)}" placeholder="如 region / dept" />`}
        <label>候选值勾选</label>
        <div id="bsOptChecks" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;"></div>
        <label>拆分值列表</label>
        <textarea class="ctrl-textarea mono" id="bsValuesInp" rows="3" placeholder="逗号或换行分隔，如：华东, 华北, 华南"></textarea>
        <label>输出格式</label>
        <select class="ctrl-select" id="bsFmtSel">${fmtOpts}</select>
      </div>`,
      `<button class="btn" id="mdlBsCancel">${t("act.cancel")}</button>
       <button class="btn btn-primary" id="mdlBsConfirm">开始拆分并下载 ZIP</button>`
    );

    const syncParamOptions = (pName) => {
      const pObj = pList.find((p) => p.name === pName);
      const opts = (pObj?.options || [])
        .map((o) => (o && typeof o === "object" ? { v: String(o.value ?? ""), l: String(o.label ?? o.value ?? "") } : { v: String(o ?? ""), l: String(o ?? "") }))
        .filter((o) => o.v !== "");
      const box = document.getElementById("bsOptChecks");
      const ta = document.getElementById("bsValuesInp");
      if (!box || !ta) return;
      if (!opts.length) {
        box.innerHTML = `<span style="color:var(--text-tertiary);">无预置枚举，请在下方手工输入值列表</span>`;
        return;
      }
      box.innerHTML = opts.map((o) => `<label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" class="bs-opt-chk" value="${escH(o.v)}" checked />${escH(o.l)}</label>`).join("");
      const syncText = () => {
        ta.value = [...box.querySelectorAll(".bs-opt-chk:checked")].map((c) => c.value).join(", ");
      };
      box.querySelectorAll(".bs-opt-chk").forEach((c) => c.addEventListener("change", syncText));
      syncText();
    };
    const pSel = document.getElementById("bsParamSel");
    syncParamOptions(pSel?.value || defaultParam);
    pSel?.addEventListener("change", () => syncParamOptions(pSel.value));

    document.getElementById("mdlBsCancel")?.addEventListener("click", this.ctx.closeModal);
    document.getElementById("mdlBsConfirm")?.addEventListener("click", async () => {
      const split_param = (document.getElementById("bsParamSel")?.value || "").trim();
      const rawVals = document.getElementById("bsValuesInp")?.value || "";
      const values = rawVals.split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean);
      const format = document.getElementById("bsFmtSel")?.value || "pdf";
      if (!split_param || !values.length) { showToast("请填写拆分参数名与至少一个拆分值", "warn"); return; }
      try {
        showToast(`正在批量生成 ${values.length} 份文件...`, "info");
        await api.downloadBatchSplitZip(
          targetType,
          this.targetId,
          { split_param, values, format, base_params: this.runtimeParams || {}, config: this.draftConfig },
          `${title}_batch_${split_param}.zip`
        );
        this.ctx.closeModal();
        showToast(`批量拆分导出完成（共 ${values.length} 份）`, "ok");
      } catch (err) { showToast(err.message, "danger"); }
    });
  }
}
