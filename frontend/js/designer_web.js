/**
 * v22.0 Web 场景建站与一键打包发布设计器（与 sheet / screen / doc 并列）
 * - 按场景一键生成站点与多级目录树
 * - 支持 6 套风格皮肤、5 种布局壳层、6 套预设底图、自定义上传 Logo/底图、顶栏与多语言灵活定制
 * - 支持三端视口实时预览、平台内一键发布 `/site/{code}` 与下载独立部署 `.zip` 压缩包
 */

import { api, buildAuthHeaders, showToast, openQuickFormModal } from "./api.js";
import { uploadDataUrlAsAsset } from "./media_assets.js";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

export class WebSiteDesigner {
  constructor(ctx = {}) {
    this.ctx = ctx;
    this.presets = { themes: [], layouts: [], backgrounds: [], logos: [] };
    this.sites = [];
    this.currentSite = null;
    this.selectedNodeId = "";
    this.activeTab = "style";
    this.viewportMode = "desktop";
    this.bound = false;
    this._previewTimer = null;
  }

  async init(targetSiteId = null, preferScene = "") {
    this._bindEventsOnce();
    if (!this.presets.themes.length) {
      try {
        this.presets = await api.webSitePresets();
      } catch (e) {
        showToast(`加载站点预设失败: ${e.message}`, "err");
      }
    }
    this._renderSceneFilter(preferScene);
    await this.reloadSites(targetSiteId);
  }

  _applyDesignerLeftPanel() {
    const aside = document.getElementById("webLeftAside");
    const modeBtn = document.getElementById("btnWebLeftMode");
    const togBtn = document.getElementById("btnWebLeftToggle");
    if (!aside) return;
    const isFloat = this._leftMode === "floating";
    const isHidden = Boolean(this._leftHidden);
    const w = Math.max(180, Math.min(380, Number(this._leftWidth || 256)));
    if (isHidden) {
      aside.style.width = "0px";
      aside.style.minWidth = "0px";
      aside.style.opacity = "0";
      aside.style.pointerEvents = "none";
      aside.style.borderRight = "0";
      aside.style.overflow = "hidden";
    } else {
      aside.style.width = `${w}px`;
      aside.style.minWidth = "180px";
      aside.style.opacity = "1";
      aside.style.pointerEvents = "auto";
      aside.style.borderRight = isFloat ? "1px solid var(--border-subtle)" : "1px solid var(--border-subtle)";
      aside.style.overflow = "visible";
    }
    if (isFloat) {
      aside.style.position = "absolute";
      aside.style.left = "8px";
      aside.style.top = "8px";
      aside.style.bottom = "8px";
      aside.style.borderRadius = "10px";
      aside.style.boxShadow = "0 14px 36px rgba(0,0,0,0.34)";
      aside.style.backdropFilter = "blur(16px)";
    } else {
      aside.style.position = "relative";
      aside.style.left = "";
      aside.style.top = "";
      aside.style.bottom = "";
      aside.style.borderRadius = "0";
      aside.style.boxShadow = "";
      aside.style.backdropFilter = "";
    }
    if (modeBtn) {
      modeBtn.classList.toggle("active", isFloat);
      modeBtn.title = isFloat ? "当前：悬浮抽屉（点击切回嵌入）" : "当前：嵌入固定（点击切为悬浮抽屉）";
    }
    if (togBtn) togBtn.classList.toggle("active", !isHidden);
  }

  _bindEventsOnce() {
    if (this.bound) return;
    this.bound = true;
    this._leftWidth = Number(localStorage.getItem("report_web_left_w") || 256);
    this._leftMode = localStorage.getItem("report_web_left_mode") || "docked";
    this._leftHidden = false;
    this._applyDesignerLeftPanel();

    document.getElementById("btnWebLeftToggle")?.addEventListener("click", () => {
      this._leftHidden = !this._leftHidden;
      this._applyDesignerLeftPanel();
    });
    document.getElementById("btnWebWizard")?.addEventListener("click", () => this.openQuickWizard());
    document.getElementById("btnWebUndo")?.addEventListener("click", () => this.undoConfig());
    document.getElementById("btnWebRedo")?.addEventListener("click", () => this.redoConfig());
    this._undoStack = [];
    this._redoStack = [];
    this._lastSavedSnap = "";
    window.addEventListener("keydown", (e) => {
      if (!document.getElementById("view-webDesigner")?.classList.contains("active")) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        this.saveCurrentSite(false);
        return;
      }
      const tag = document.activeElement?.tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;
      if (k === "z" && !e.shiftKey) { e.preventDefault(); this.undoConfig(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); this.redoConfig(); }
    });
    // 监听预览区点击目录发来的双向联动消息，反向选中左栏节点
    window.addEventListener("message", (ev) => {
      if (ev.origin !== window.location.origin) return;
      const d = ev.data;
      if (d && d.type === "ws-node-selected" && d.nodeId && this.currentSite) {
        if (this.selectedNodeId !== d.nodeId) {
          this.selectedNodeId = d.nodeId;
          this.renderNavTree();
          this.renderNodeEditor();
        }
      }
    });
    document.getElementById("btnWebLeftMode")?.addEventListener("click", () => {
      this._leftMode = this._leftMode === "floating" ? "docked" : "floating";
      this._leftHidden = false;
      try { localStorage.setItem("report_web_left_mode", this._leftMode); } catch { /* ignore */ }
      this._applyDesignerLeftPanel();
    });

    const resizer = document.getElementById("webLeftResizer");
    const aside = document.getElementById("webLeftAside");
    if (resizer && aside) {
      resizer.addEventListener("dblclick", () => {
        this._leftWidth = 256;
        try { localStorage.removeItem("report_web_left_w"); } catch { /* ignore */ }
        this._applyDesignerLeftPanel();
      });
      resizer.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = aside.getBoundingClientRect().width;
        aside.style.transition = "none";
        document.body.style.userSelect = "none";
        document.body.style.cursor = "col-resize";
        resizer.setPointerCapture?.(e.pointerId);
        const onMove = (mv) => {
          this._leftWidth = Math.max(180, Math.min(380, Math.round(startW + (mv.clientX - startX))));
          aside.style.width = `${this._leftWidth}px`;
        };
        const onUp = () => {
          aside.style.transition = "width .18s cubic-bezier(0.2,0,0,1),transform .18s cubic-bezier(0.2,0,0,1),opacity .16s ease";
          document.body.style.userSelect = "";
          document.body.style.cursor = "";
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          try { localStorage.setItem("report_web_left_w", String(this._leftWidth)); } catch { /* ignore */ }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    window.addEventListener("click", (e) => {
      const m = document.getElementById("webNavCtxMenu");
      if (m && m.classList.contains("open") && !m.contains(e.target)) m.classList.remove("open");
    });

    document.getElementById("webSceneFilter")?.addEventListener("change", () => this.reloadSites());
    document.getElementById("webSiteSelect")?.addEventListener("change", async (e) => {
      const sid = Number(e.target.value);
      if (this._previewTimer) {
        clearTimeout(this._previewTimer);
        this._previewTimer = null;
        if (this.currentSite && this.currentSite.id !== sid) {
          await this.saveCurrentSite(true);
        }
      }
      const hit = this.sites.find((s) => s.id === sid);
      if (hit) this.loadSite(hit);
    });
    document.getElementById("btnWebGenScene")?.addEventListener("click", () => this.generateForCurrentScene());
    document.getElementById("webQuickAction")?.addEventListener("change", (e) => {
      const act = e.target.value;
      e.target.value = "";
      if (act === "gallery") this.openSceneTemplateGallery();
      else if (act === "new") this.openCreateModal();
      else if (act === "clone") this.cloneCurrentSite();
      else if (act === "refresh") this.refreshPreview();
      else if (act === "delete") this.confirmDeleteCurrentSite();
    });
    document.getElementById("btnWebTplGallery")?.addEventListener("click", () => this.openSceneTemplateGallery());
    document.getElementById("btnWebNew")?.addEventListener("click", () => this.openCreateModal());
    document.getElementById("btnWebClone")?.addEventListener("click", () => this.cloneCurrentSite());
    document.getElementById("btnWebSave")?.addEventListener("click", () => this.saveCurrentSite());
    document.getElementById("btnWebPublish")?.addEventListener("click", () => this.togglePublish());
    document.getElementById("btnWebOpenLive")?.addEventListener("click", () => {
      if (!this.currentSite) return;
      window.open(`/site/${encodeURIComponent(this.currentSite.code)}`, "_blank", "noopener");
    });
    document.getElementById("btnWebPackage")?.addEventListener("click", () => this.downloadPackage());
    document.getElementById("btnWebDelete")?.addEventListener("click", () => this.confirmDeleteCurrentSite());
    document.getElementById("btnWebAddGrp")?.addEventListener("click", () => this.addNavNode("group"));
    document.getElementById("btnWebAddNode")?.addEventListener("click", () => this.addNavNode("dashboard"));
    document.getElementById("btnWebImportScene")?.addEventListener("click", () => {
      const sName = this.currentSite?.name || "当前站点";
      if (this.currentSite && this.ctx?.confirmDanger) {
        this.ctx.confirmDanger("按场景重置目录", `确认用所选场景模板覆盖站点「${sName}」的现有目录与配置？`, () => this.generateForCurrentScene(true));
      } else {
        this.generateForCurrentScene(true);
      }
    });

    document.querySelectorAll("[data-web-vp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.viewportMode = btn.dataset.webVp || "desktop";
        document.querySelectorAll("[data-web-vp]").forEach((b) => b.classList.toggle("active", b === btn));
        this._applyViewportSize();
      });
    });

    document.getElementById("webPropTabs")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-wptab]");
      if (!btn) return;
      this.activeTab = btn.dataset.wptab;
      document.querySelectorAll("#webPropTabs [data-wptab]").forEach((b) => b.classList.toggle("active", b === btn));
      this.renderPropPanel();
    });
  }

  _renderSceneFilter(preferScene = "") {
    const sel = document.getElementById("webSceneFilter");
    if (!sel) return;
    const scenes = this.ctx.getScenes?.() || [
      { code: "power_grid", name: "电力系统" },
      { code: "microgrid", name: "新能源微电网" },
      { code: "city_energy", name: "城市能源互联网" },
      { code: "zero_carbon", name: "零碳园区" },
      { code: "general", name: "通用经营分析" },
    ];
    const cur = sel.value || "all";
    sel.innerHTML = `<option value="all">全部场景</option>` + scenes.map((s) => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join("");
    if (preferScene && preferScene !== "all" && scenes.some((s) => s.code === preferScene)) {
      sel.value = preferScene;
    } else {
      sel.value = cur;
    }
  }

  _syncTopActionState() {
    const has = Boolean(this.currentSite);
    ["btnWebSave", "btnWebPublish", "btnWebOpenLive", "btnWebPackage"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = !has;
    });
    const pubBtn = document.getElementById("btnWebPublish");
    if (pubBtn) {
      const isPub = this.currentSite?.status === "published";
      pubBtn.textContent = isPub ? "⏸ 撤回草稿" : "🚀 发布";
      pubBtn.title = isPub ? "当前已发布，点击撤回为草稿状态" : "发布上线 /site/{code}";
    }
  }

  async reloadSites(preferId = null) {
    const sc = document.getElementById("webSceneFilter")?.value || "all";
    try {
      const res = await api.listWebSites(sc && sc !== "all" ? sc : "");
      this.sites = res.items || [];
    } catch (e) {
      showToast(`加载站点列表失败: ${e.message}`, "err");
      this.sites = [];
    }
    const sel = document.getElementById("webSiteSelect");
    if (sel) {
      sel.innerHTML = this.sites.length
        ? this.sites.map((s) => `<option value="${s.id}">${esc(s.name)} (${s.status === "published" ? "已发布" : "草稿"})</option>`).join("")
        : `<option value="">— 暂无站点，请一键建站 —</option>`;
    }
    const pick = (preferId && this.sites.find((s) => s.id === Number(preferId)))
      || (this.currentSite && this.sites.find((s) => s.id === this.currentSite.id))
      || this.sites[0]
      || null;
    if (pick) {
      if (sel) sel.value = String(pick.id);
      this.loadSite(pick);
    } else {
      this.currentSite = null;
      this._syncTopActionState();
      this.renderNavTree();
      this.renderNodeEditor();
      this.renderPropPanel();
    }
  }

  loadSite(site) {
    if (this._previewTimer) {
      clearTimeout(this._previewTimer);
      this._previewTimer = null;
    }
    this.currentSite = JSON.parse(JSON.stringify(site));
    this.currentSite.config = this.currentSite.config || {};
    this.currentSite.config.navTree = this.currentSite.config.navTree || [];
    this._undoStack = [];
    this._redoStack = [];
    this._lastSavedSnap = JSON.stringify(this.currentSite.config);
    const firstLeaf = this._flattenLeaves(this.currentSite.config.navTree)[0];
    this.selectedNodeId = firstLeaf ? firstLeaf.id : (this.currentSite.config.navTree[0]?.id || "");
    this._syncTopActionState();
    this.renderNavTree();
    this.renderNodeEditor();
    this.renderPropPanel();
    this.refreshPreview();
  }

  _flattenLeaves(nodes) {
    const out = [];
    (nodes || []).forEach((n) => {
      if (n.nodeType === "group" || Array.isArray(n.children)) out.push(...this._flattenLeaves(n.children || []));
      else out.push(n);
    });
    return out;
  }

  _findNodeAndParent(nodes, targetId, parent = null) {
    for (let i = 0; i < (nodes || []).length; i++) {
      const n = nodes[i];
      if (n.id === targetId) return { node: n, parent, list: nodes, index: i };
      if (Array.isArray(n.children)) {
        const hit = this._findNodeAndParent(n.children, targetId, n);
        if (hit) return hit;
      }
    }
    return null;
  }

  async generateForCurrentScene(overwriteCurrent = false, confirmed = false) {
    const sc = document.getElementById("webSceneFilter")?.value;
    const targetScene = (sc && sc !== "all") ? sc : (this.currentSite?.scene_code || "power_grid");
    const targetCode = overwriteCurrent && this.currentSite ? this.currentSite.code : `site_${targetScene}`;
    const existing = (this.sites || []).find((s) => s.code === targetCode);
    if (!confirmed && !overwriteCurrent && existing && this.ctx?.confirmDanger) {
      this.ctx.confirmDanger(
        "覆盖已有场景站点",
        `站点「${existing.name}」(${existing.code}) 已存在，按场景重新生成将覆盖其目录与配置，是否继续？`,
        () => this.generateForCurrentScene(overwriteCurrent, true),
      );
      return;
    }
    try {
      const created = await api.generateWebSiteFromScene({
        scene_code: targetScene,
        overwrite_code: overwriteCurrent && this.currentSite ? this.currentSite.code : "",
      });
      showToast(`已按场景 [${targetScene}] 生成门户站点：${created.name}`, "ok");
      await this.reloadSites(created.id);
    } catch (e) {
      showToast(`按场景建站失败: ${e.message}`, "err");
    }
  }

  async cloneCurrentSite() {
    if (!this.currentSite) return;
    await this.saveCurrentSite(true);
    try {
      const cloned = await api.cloneWebSite(this.currentSite.id, {});
      showToast(`已克隆站点：${cloned.name}`, "ok");
      await this.reloadSites(cloned.id);
    } catch (e) {
      showToast(`克隆失败: ${e.message}`, "err");
    }
  }

  _pushHistorySnapshot() {
    if (!this.currentSite?.config) return;
    const curSnap = JSON.stringify(this.currentSite.config);
    if (this._lastSavedSnap && this._lastSavedSnap !== curSnap) {
      if (!this._undoStack.length || this._undoStack[this._undoStack.length - 1] !== this._lastSavedSnap) {
        this._undoStack.push(this._lastSavedSnap);
        if (this._undoStack.length > 30) this._undoStack.shift();
      }
      this._redoStack = [];
    }
    this._lastSavedSnap = curSnap;
  }

  undoConfig() {
    if (!this.currentSite || !this._undoStack?.length) { showToast("暂无可撤销的历史步骤", "info"); return; }
    if (this._previewTimer) { clearTimeout(this._previewTimer); this._previewTimer = null; }
    this._redoStack.push(JSON.stringify(this.currentSite.config));
    this.currentSite.config = JSON.parse(this._undoStack.pop());
    this._lastSavedSnap = JSON.stringify(this.currentSite.config);
    this.renderNavTree();
    this.renderNodeEditor();
    this.renderPropPanel();
    this._pushLivePatch();
    this.saveCurrentSite(true, false);
    showToast("已撤销上一步网站配置", "ok");
  }

  redoConfig() {
    if (!this.currentSite || !this._redoStack?.length) { showToast("暂无可重做的步骤", "info"); return; }
    if (this._previewTimer) { clearTimeout(this._previewTimer); this._previewTimer = null; }
    this._undoStack.push(JSON.stringify(this.currentSite.config));
    this.currentSite.config = JSON.parse(this._redoStack.pop());
    this._lastSavedSnap = JSON.stringify(this.currentSite.config);
    this.renderNavTree();
    this.renderNodeEditor();
    this.renderPropPanel();
    this._pushLivePatch();
    this.saveCurrentSite(true, false);
    showToast("已重做网站配置", "ok");
  }

  /** 30 秒小白可视化建站向导（选行业卡片 -> 站名与Logo -> 皮肤与布局 -> 门户首页一键生成） */
  openQuickWizard() {
    const tpls = this.presets.sceneTemplates || [];
    const themes = this.presets.themes || [];
    const layouts = this.presets.layouts || [];
    const logos = this.presets.logos || [];
    if (!tpls.length) { showToast("暂无可用场景模板", "err"); return; }
    document.getElementById("wsQuickWizardModal")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "wsQuickWizardModal";
    wrap.className = "modal-mask open";

    let selScene = this.currentSite?.scene_code || tpls[0].scene_code;
    const initTpl = tpls.find((x) => x.scene_code === selScene) || tpls[0];
    let selTheme = initTpl.theme || themes[0]?.id || "scada_navy";
    let selLayout = initTpl.layout || layouts[0]?.id || "sidebar_left";
    let selLogo = initTpl.logo || logos[0]?.id || "grid";

    const themeMap = Object.fromEntries(themes.map((t) => [t.id, t]));
    const layoutMap = Object.fromEntries(layouts.map((l) => [l.id, l.name]));

    wrap.innerHTML = `
      <div class="modal-card" style="width:760px;max-width:95vw;">
        <div class="modal-head">
          <span>✨ 30 秒小白快速建站向导（所见即所得 · 开包即用）</span>
          <button type="button" class="btn btn-xs btn-ghost" id="wswClose">✕</button>
        </div>
        <div class="modal-body" style="display:grid;gap:10px;max-height:74vh;overflow:auto;">
          <div>
            <b style="font-size:12px;">① 选择行业场景模板（点击卡片即套用推荐配色与布局）</b>
            <div id="wswSceneGrid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:6px;">
              ${tpls.map((tp) => {
                const th = themeMap[tp.theme] || themes[0];
                const cols = th?.preview || ["#071226", "#0F1D35", "#38BDF8"];
                return `<button type="button" class="btn btn-xs" data-wsw-sc="${esc(tp.scene_code)}" style="display:flex;flex-direction:column;align-items:flex-start;gap:3px;padding:7px 8px;height:auto;text-align:left;border-color:${tp.scene_code === selScene ? "var(--accent)" : "var(--border-subtle)"};background:${tp.scene_code === selScene ? "rgba(56,189,248,.14)" : "transparent"};">
                  <div style="display:flex;align-items:center;gap:5px;width:100%;">
                    <span style="width:14px;height:10px;border-radius:2px;background:linear-gradient(90deg,${cols[0]} 50%,${cols[2]} 50%);flex-shrink:0;"></span>
                    <b style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(tp.name)}</b>
                  </div>
                  <span style="font-size:10px;color:var(--text-tertiary);">${esc(layoutMap[tp.layout] || tp.layout)} · ${esc(th?.name || tp.theme)}</span>
                </button>`;
              }).join("")}
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="prop-grid" style="grid-template-columns:72px 1fr;">
              <label>站点名称</label><input class="ctrl-input" id="wswName" value="${esc(initTpl.name)}" placeholder="输入您的门户网站标题" />
              <label>副标题</label><input class="ctrl-input" id="wswSub" value="${esc(initTpl.subtitle || "")}" placeholder="一句话展示门户定位" />
            </div>
            <div class="prop-grid" style="grid-template-columns:72px 1fr;">
              <label>主题皮肤</label>
              <select class="ctrl-select" id="wswTheme">${themes.map((th) => `<option value="${esc(th.id)}" ${th.id === selTheme ? "selected" : ""}>${esc(th.name)}</option>`).join("")}</select>
              <label>布局壳层</label>
              <select class="ctrl-select" id="wswLayout">${layouts.map((l) => `<option value="${esc(l.id)}" ${l.id === selLayout ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 10px;border-radius:6px;background:var(--bg-elevated);border:1px solid var(--border-subtle);">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-size:11.5px;font-weight:600;">图标：</span>
              ${logos.slice(0, 8).map((lg) => `<button type="button" class="btn btn-xs" data-wsw-logo="${esc(lg.id)}" title="${esc(lg.name)}" style="border-color:${lg.id === selLogo ? "var(--accent)" : "var(--border-subtle)"};">${esc(lg.name.slice(0, 4))}</button>`).join("")}
            </div>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:var(--accent);cursor:pointer;">
              <input type="checkbox" id="wswPortalHome" checked /> 自动生成高展示度门户欢迎首页（Hero + KPI + 业务入口）
            </label>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-sm" id="wswCancel">取消</button>
          <button type="button" class="btn btn-sm btn-primary" id="wswRun">🚀 一键生成门户网站</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.querySelector("#wswClose").onclick = close;
    wrap.querySelector("#wswCancel").onclick = close;

    wrap.querySelectorAll("[data-wsw-sc]").forEach((btn) => {
      btn.onclick = () => {
        selScene = btn.dataset.wswSc;
        const tp = tpls.find((x) => x.scene_code === selScene);
        if (tp) {
          selTheme = tp.theme || selTheme;
          selLayout = tp.layout || selLayout;
          selLogo = tp.logo || selLogo;
          wrap.querySelector("#wswName").value = tp.name || "";
          wrap.querySelector("#wswSub").value = tp.subtitle || "";
          wrap.querySelector("#wswTheme").value = selTheme;
          wrap.querySelector("#wswLayout").value = selLayout;
        }
        wrap.querySelectorAll("[data-wsw-sc]").forEach((b) => {
          b.style.borderColor = b === btn ? "var(--accent)" : "var(--border-subtle)";
          b.style.background = b === btn ? "rgba(56,189,248,.14)" : "transparent";
        });
      };
    });
    wrap.querySelectorAll("[data-wsw-logo]").forEach((btn) => {
      btn.onclick = () => {
        selLogo = btn.dataset.wswLogo;
        wrap.querySelectorAll("[data-wsw-logo]").forEach((b) => { b.style.borderColor = b === btn ? "var(--accent)" : "var(--border-subtle)"; });
      };
    });
    const doWizardCreate = async () => {
      const btn = wrap.querySelector("#wswRun");
      btn.disabled = true;
      btn.textContent = "生成中…";
      try {
        const created = await api.generateWebSiteFromScene({
          scene_code: selScene,
          name: wrap.querySelector("#wswName").value.trim(),
          subtitle: wrap.querySelector("#wswSub").value.trim(),
          theme: wrap.querySelector("#wswTheme").value,
          layout: wrap.querySelector("#wswLayout").value,
          logo_preset: selLogo,
          include_portal_home: Boolean(wrap.querySelector("#wswPortalHome")?.checked),
        });
        close();
        showToast(`已生成门户网站「${created.name}」`, "ok");
        await this.reloadSites(created.id);
      } catch (e) {
        showToast(`生成失败: ${e.message}`, "err");
        btn.disabled = false;
        btn.textContent = "🚀 一键生成门户网站";
      }
    };
    wrap.querySelector("#wswRun").onclick = () => {
      const dupSite = (this.sites || []).find((s) => s.code === `site_${selScene}`);
      if (dupSite && this.ctx?.confirmDanger) {
        this.ctx.confirmDanger(
          "覆盖已有场景站点",
          `已存在同场景站点「${dupSite.name}」(${dupSite.code})，继续生成将覆盖其目录与主题配置，确认继续？`,
          () => { doWizardCreate(); },
        );
        return;
      }
      doWizardCreate();
    };
  }

  openSceneTemplateGallery() {
    this.openQuickWizard();
  }

  openCreateModal() {
    const scenes = this.ctx.getScenes?.() || [{ code: "general", name: "通用经营分析" }, { code: "power_grid", name: "电力系统" }, { code: "microgrid", name: "新能源微电网" }];
    openQuickFormModal({
      title: "新建场景网站",
      fields: [
        { name: "scene_code", label: "所属场景", type: "select", value: this.currentSite?.scene_code || "power_grid", options: scenes.map((s) => ({ value: s.code, label: s.name })) },
        { name: "name", label: "网站名称", type: "text", value: "", placeholder: "如 华东电网调度运行门户" },
        { name: "code", label: "访问路径编码", type: "text", value: "", placeholder: "如 east_grid（留空自动生成）" },
      ],
      onConfirm: async (vals) => {
        try {
          const created = await api.createWebSite({ scene_code: vals.scene_code, name: vals.name, code: vals.code });
          showToast(`已创建站点：${created.name}`, "ok");
          await this.reloadSites(created.id);
        } catch (e) {
          showToast(`创建失败: ${e.message}`, "err");
          return false;
        }
      },
    });
  }

  async saveCurrentSite(silent = false, reloadFrame = false) {
    if (!this.currentSite) return;
    const seq = (this._saveSeq = (this._saveSeq || 0) + 1);
    const siteId = this.currentSite.id;
    try {
      const saved = await api.updateWebSite(siteId, {
        name: this.currentSite.config?.site?.title || this.currentSite.name,
        scene_code: this.currentSite.scene_code,
        description: this.currentSite.description || "",
        config: this.currentSite.config,
      });
      if (seq !== this._saveSeq || !this.currentSite || this.currentSite.id !== siteId) return;
      this.currentSite.updated_at = saved.updated_at;
      this.currentSite.name = saved.name;
      this.currentSite.status = saved.status;
      // 同步回写 sites 缓存与下拉选项，防止切站后回滚旧配置
      const idx = this.sites.findIndex((s) => s.id === siteId);
      if (idx >= 0) {
        this.sites[idx] = JSON.parse(JSON.stringify(this.currentSite));
      }
      const selOpt = document.querySelector(`#webSiteSelect option[value="${siteId}"]`);
      if (selOpt) {
        selOpt.textContent = `${this.currentSite.name} [${this.currentSite.status === "published" ? "已发布" : "草稿"}]`;
      }
      if (!silent) showToast("站点配置已保存", "ok");
      if (reloadFrame) this.refreshPreview();
      else this._pushLivePatch();
    } catch (e) {
      showToast(`保存失败: ${e.message}`, "err");
    }
  }

  async togglePublish() {
    if (!this.currentSite) return;
    await this.saveCurrentSite(true);
    try {
      const nextPub = this.currentSite.status !== "published";
      const res = await api.publishWebSite(this.currentSite.id, nextPub);
      this.currentSite = res;
      showToast(nextPub ? `已发布上线：${res.publish_url}` : "已切换为草稿状态", "ok");
      await this.reloadSites(res.id);
    } catch (e) {
      showToast(`发布操作失败: ${e.message}`, "err");
    }
  }

  async downloadPackage() {
    if (!this.currentSite) return;
    await this.saveCurrentSite(true);
    openQuickFormModal({
      title: `导出开包即用独立网站 · ${this.currentSite.name}`,
      confirmText: "📦 一键打包下载 ZIP",
      fields: [
        {
          name: "pack_preset",
          label: "导出模式",
          type: "select",
          value: "easy_fullstack",
          options: [
            { value: "easy_fullstack", label: "一键小白开包即用包（双击「启动网站.bat」或直接双击 index.html）" },
            { value: "prod_masked", label: "生产服务器部署包（Docker+Nginx，密钥自动脱敏）" },
            { value: "static_lite", label: "纯静态演示快照包（不含数据库 .db，体积最小）" },
          ],
        },
      ],
      onConfirm: async (vals) => {
        const mode = vals.pack_preset || "easy_fullstack";
        try {
          const bundleRt = this.currentSite.config?.site?.bundleRuntime !== false ? "1" : "0";
          const qs = new URLSearchParams({
            include_runtime: bundleRt,
            include_datasources: mode === "static_lite" ? "0" : "1",
            include_sqlite_db: mode === "static_lite" ? "0" : "1",
            include_api_configs: "0",
            include_secrets: "0",
          });
          const headers = buildAuthHeaders();
          const resp = await fetch(`/api/web-sites/${this.currentSite.id}/package?${qs.toString()}`, { method: "POST", headers });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `site_${this.currentSite.code}.zip`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          showToast(`已导出 site_${this.currentSite.code}.zip（解压双击「启动网站.bat」或直接打开 index.html 即可访问）`, "ok");
        } catch (e) {
          showToast(`打包下载失败: ${e.message}`, "err");
        }
      },
    });
  }

  confirmDeleteCurrentSite() {
    if (!this.currentSite) return;
    openQuickFormModal({
      title: `确认删除网站「${this.currentSite.name}」？`,
      confirmText: "确认删除",
      danger: true,
      fields: [{ name: "confirm_note", label: "后果提示", type: "text", value: "删除后将无法通过 /site/ 访问该站点", readonly: true }],
      onConfirm: async () => {
        try {
          await api.deleteWebSite(this.currentSite.id);
          showToast("站点已删除", "ok");
          this.currentSite = null;
          await this.reloadSites();
        } catch (e) {
          showToast(`删除失败: ${e.message}`, "err");
        }
      },
    });
  }

  addNavNode(kind) {
    if (!this.currentSite) return;
    const tree = (this.currentSite.config.navTree = this.currentSite.config.navTree || []);
    const nid = `nav_${Date.now().toString(36)}`;
    if (kind === "group") {
      tree.push({ id: nid, title: "新建分组", titleEn: "New Group", titleRu: "Группа", icon: "folder", nodeType: "group", children: [] });
    } else {
      const dash0 = (this.ctx.getDashboards?.() || [])[0];
      const leaf = {
        id: nid,
        title: dash0 ? dash0.name : "新建大屏页",
        titleEn: dash0 ? dash0.name : "New Page",
        titleRu: dash0 ? dash0.name : "Страница",
        icon: "screen",
        nodeType: "dashboard",
        targetId: dash0 ? dash0.id : 0,
        targetCode: dash0 ? dash0.code : "",
        url: "",
      };
      const selInfo = this._findNodeAndParent(tree, this.selectedNodeId);
      if (selInfo?.node?.nodeType === "group") {
        selInfo.node.children = selInfo.node.children || [];
        selInfo.node.children.push(leaf);
      } else if (selInfo?.parent) {
        selInfo.parent.children.push(leaf);
      } else {
        tree.push(leaf);
      }
    }
    this.selectedNodeId = nid;
    this.renderNavTree();
    this.renderNodeEditor();
    this._scheduleSaveAndPreview();
  }

  renderNavTree() {
    const host = document.getElementById("webNavTreeHost");
    if (!host) return;
    if (!this.currentSite) {
      host.innerHTML = `<div style="color:var(--text-tertiary);font-size:12px;padding:12px;text-align:center;">—</div>`;
      return;
    }
    const defId = this.currentSite.config?.site?.defaultNodeId || "";
    const renderList = (nodes, depth = 0) => (nodes || []).map((n) => {
      const active = n.id === this.selectedNodeId;
      const isGrp = n.nodeType === "group" || Array.isArray(n.children);
      const ico = isGrp ? "▾" : (n.nodeType === "report" ? "▦" : n.nodeType === "document" ? "▤" : n.nodeType === "iframe" ? "↗" : "▣");
      const homeMark = !isGrp && n.id === defId ? `<span class="badge" style="font-size:9.5px;padding:0 4px;">首</span>` : "";
      const fz = isGrp ? (depth === 0 ? 14 : depth === 1 ? 13 : 12) : (depth === 0 ? 13 : depth === 1 ? 12 : depth === 2 ? 11.5 : 11);
      const fw = isGrp ? (depth === 0 ? 700 : 600) : (active ? 600 : depth === 0 ? 500 : 400);
      const col = active ? "var(--accent)" : (isGrp || depth === 0 ? "var(--text-primary)" : "var(--text-secondary)");
      const indentBorder = depth > 0 ? "border-left:1px solid rgba(148,163,184,0.25);" : "";
      return `
        <div data-wnode="${esc(n.id)}" data-depth="${Math.min(3, depth)}" draggable="true" style="position:relative;display:flex;align-items:center;gap:5px;padding:5px 7px;padding-left:${7 + depth * 14}px;border-radius:7px;cursor:pointer;font-size:${fz}px;font-weight:${fw};color:${col};${indentBorder}background:${active ? "rgba(56,189,248,0.14)" : "transparent"};box-shadow:${active ? "inset 3px 0 0 var(--accent)" : "none"};margin-bottom:2px;transition:background .15s ease;">
          <span style="color:var(--text-tertiary);cursor:grab;font-size:10px;opacity:0.65;" title="拖拽排序">⋮⋮</span>
          <span style="color:var(--text-tertiary);">${ico}</span>
          <span class="wn-title" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(n.title)}</span>
          ${homeMark}
          <button type="button" class="btn btn-xs btn-ghost" data-wmove-up="${esc(n.id)}" title="上移" style="padding:0 3px;">↑</button>
          <button type="button" class="btn btn-xs btn-ghost" data-wmove-dn="${esc(n.id)}" title="下移" style="padding:0 3px;">↓</button>
          <button type="button" class="btn btn-xs btn-ghost" data-wdel="${esc(n.id)}" title="删除" style="padding:0 3px;color:var(--danger);">✕</button>
        </div>
        ${isGrp ? renderList(n.children || [], depth + 1) : ""}`;
    }).join("");

    host.innerHTML = renderList(this.currentSite.config.navTree || []);
    let dragSrcId = "";
    host.querySelectorAll("[data-wnode]").forEach((row) => {
      const nid = row.dataset.wnode;
      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        this.selectedNodeId = nid;
        this.renderNavTree();
        this.renderNodeEditor();
      });
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.selectedNodeId = nid;
        this.renderNavTree();
        this.renderNodeEditor();
        this._showNavContextMenu(e.clientX, e.clientY, nid);
      });
      row.addEventListener("dragstart", (e) => {
        dragSrcId = nid;
        row.style.opacity = "0.42";
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", nid); }
      });
      row.addEventListener("dragend", () => {
        dragSrcId = "";
        row.style.opacity = "1";
        host.querySelectorAll("[data-wnode]").forEach((r) => { r.style.borderTop = ""; r.style.borderBottom = ""; });
      });
      row.addEventListener("dragover", (e) => {
        if (!dragSrcId || dragSrcId === nid) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        row.style.borderTop = after ? "" : "2px solid var(--accent)";
        row.style.borderBottom = after ? "2px solid var(--accent)" : "";
      });
      row.addEventListener("dragleave", () => { row.style.borderTop = ""; row.style.borderBottom = ""; });
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.style.borderTop = "";
        row.style.borderBottom = "";
        if (!dragSrcId || dragSrcId === nid) return;
        const srcHit = this._findNodeAndParent(this.currentSite.config.navTree, dragSrcId);
        const dstHit = this._findNodeAndParent(this.currentSite.config.navTree, nid);
        if (!srcHit || !dstHit) return;
        const srcIsGrp = srcHit.node.nodeType === "group" || Array.isArray(srcHit.node.children);
        const dstIsGrp = dstHit.node.nodeType === "group" || Array.isArray(dstHit.node.children);
        // 阻止把分组拖进自己的后代节点（防循环引用）
        const isDescendant = (root, tid) => {
          if (!root || !Array.isArray(root.children)) return false;
          return root.children.some((ch) => ch.id === tid || isDescendant(ch, tid));
        };
        if (srcIsGrp && isDescendant(srcHit.node, nid)) return;
        const getDepth = (list, targetId, d = 1) => {
          for (const it of (list || [])) {
            if (it.id === targetId) return d;
            if (Array.isArray(it.children)) {
              const found = getDepth(it.children, targetId, d + 1);
              if (found > 0) return found;
            }
          }
          return 0;
        };
        const getSubtreeHeight = (node) => {
          if (!node || !Array.isArray(node.children) || !node.children.length) return 1;
          return 1 + Math.max(...node.children.map((ch) => getSubtreeHeight(ch)));
        };
        const rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        const dstDepth = getDepth(this.currentSite.config.navTree, nid, 1) || 1;
        const insertIntoDst = dstIsGrp && !srcIsGrp && after;
        const targetStartDepth = insertIntoDst ? (dstDepth + 1) : dstDepth;
        const srcHeight = getSubtreeHeight(srcHit.node);
        if (targetStartDepth + srcHeight - 1 > 3) {
          showToast("目录最多支持 3 级嵌套，请调整拖拽落点", "warn");
          return;
        }
        srcHit.list.splice(srcHit.index, 1);
        const freshDst = this._findNodeAndParent(this.currentSite.config.navTree, nid);
        if (!freshDst) return;
        if (insertIntoDst) {
          freshDst.node.children = freshDst.node.children || [];
          freshDst.node.children.unshift(srcHit.node);
        } else {
          freshDst.list.splice(freshDst.index + (after ? 1 : 0), 0, srcHit.node);
        }
        this.renderNavTree();
        this.renderNodeEditor();
        this._scheduleSaveAndPreview();
      });
    });
    host.querySelectorAll("[data-wmove-up],[data-wmove-dn]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nid = btn.dataset.wmoveUp || btn.dataset.wmoveDn;
        const delta = btn.dataset.wmoveUp ? -1 : 1;
        const hit = this._findNodeAndParent(this.currentSite.config.navTree, nid);
        if (!hit) return;
        const ni = hit.index + delta;
        if (ni < 0 || ni >= hit.list.length) return;
        [hit.list[hit.index], hit.list[ni]] = [hit.list[ni], hit.list[hit.index]];
        this.renderNavTree();
        this._scheduleSaveAndPreview();
      });
    });
    host.querySelectorAll("[data-wdel]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const nid = btn.dataset.wdel;
        const hit = this._findNodeAndParent(this.currentSite.config.navTree, nid);
        if (!hit) return;
        openQuickFormModal({
          title: `确认删除目录节点「${hit.node.title}」？`,
          confirmText: "确认删除",
          danger: true,
          fields: [],
          onConfirm: () => {
            hit.list.splice(hit.index, 1);
            this.selectedNodeId = "";
            this.renderNavTree();
            this.renderNodeEditor();
            this._scheduleSaveAndPreview();
          },
        });
      });
    });
  }

  _showNavContextMenu(x, y, nid) {
    const menu = document.getElementById("webNavCtxMenu");
    if (!menu || !this.currentSite) return;
    const hit = this._findNodeAndParent(this.currentSite.config.navTree, nid);
    if (!hit) return;
    const isGrp = hit.node.nodeType === "group" || Array.isArray(hit.node.children);
    menu.innerHTML = [
      !isGrp ? `<button type="button" class="ctx-item" data-wctx="home"><span>★ 设为默认首页</span></button>` : "",
      `<button type="button" class="ctx-item" data-wctx="rename"><span>✎ 重命名节点</span></button>`,
      `<button type="button" class="ctx-item" data-wctx="dup"><span>⧉ 复制节点</span></button>`,
      `<div class="ctx-sep"></div>`,
      `<button type="button" class="ctx-item" data-wctx="up"><span>↑ 上移一位</span></button>`,
      `<button type="button" class="ctx-item" data-wctx="down"><span>↓ 下移一位</span></button>`,
      `<div class="ctx-sep"></div>`,
      `<button type="button" class="ctx-item danger" data-wctx="del"><span>✕ 删除节点</span></button>`,
    ].filter(Boolean).join("");
    menu.classList.add("open");
    const mw = menu.offsetWidth || 180;
    const mh = menu.offsetHeight || 220;
    menu.style.left = `${Math.min(window.innerWidth - mw - 8, Math.max(8, x))}px`;
    menu.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(8, y))}px`;
    if (this._navCtxKeyHandler) {
      document.removeEventListener("keydown", this._navCtxKeyHandler);
      this._navCtxKeyHandler = null;
    }
    const closeNavMenu = () => {
      menu.classList.remove("open");
      if (this._navCtxKeyHandler) {
        document.removeEventListener("keydown", this._navCtxKeyHandler);
        this._navCtxKeyHandler = null;
      }
    };
    this._navCtxKeyHandler = (kev) => {
      if (kev.key === "Escape") closeNavMenu();
    };
    document.addEventListener("keydown", this._navCtxKeyHandler);
    menu.onclick = (ev) => {
      const btn = ev.target.closest("[data-wctx]");
      if (!btn) return;
      const act = btn.dataset.wctx;
      closeNavMenu();
      if (act === "home") {
        this.currentSite.config.site = this.currentSite.config.site || {};
        this.currentSite.config.site.defaultNodeId = nid;
        this.renderNavTree();
        this._scheduleSaveAndPreview();
        showToast(`已设「${hit.node.title}」为默认首页`, "ok");
      } else if (act === "rename") {
        document.getElementById("wnTitle")?.focus();
        document.getElementById("wnTitle")?.select();
      } else if (act === "dup") {
        const clone = JSON.parse(JSON.stringify(hit.node));
        const baseId = `nav_${Date.now().toString(36)}`;
        let seq = 0;
        const rewriteIds = (node) => {
          node.id = seq === 0 ? baseId : `${baseId}_${seq}`;
          seq++;
          if (Array.isArray(node.children)) {
            node.children.forEach((ch) => rewriteIds(ch));
          }
        };
        rewriteIds(clone);
        clone.title = `${clone.title} 副本`;
        hit.list.splice(hit.index + 1, 0, clone);
        this.selectedNodeId = clone.id;
        this.renderNavTree();
        this.renderNodeEditor();
        this._scheduleSaveAndPreview();
      } else if (act === "up" || act === "down") {
        const ni = hit.index + (act === "up" ? -1 : 1);
        if (ni >= 0 && ni < hit.list.length) {
          [hit.list[hit.index], hit.list[ni]] = [hit.list[ni], hit.list[hit.index]];
          this.renderNavTree();
          this._scheduleSaveAndPreview();
        }
      } else if (act === "del") {
        document.querySelector(`[data-wdel="${CSS.escape(nid)}"]`)?.click();
      }
    };
  }

  renderNodeEditor() {
    const host = document.getElementById("webNodeEditorHost");
    if (!host || !this.currentSite) { if (host) host.innerHTML = ""; return; }
    const hit = this._findNodeAndParent(this.currentSite.config.navTree, this.selectedNodeId);
    if (!hit) { host.innerHTML = `<div style="font-size:11.5px;color:var(--text-tertiary);">选择上方目录节点编辑</div>`; return; }
    const n = hit.node;
    const isGrp = n.nodeType === "group" || Array.isArray(n.children);
    const dashes = this.ctx.getDashboards?.() || [];
    const rpts = this.ctx.getReports?.() || [];
    const docs = this.ctx.getDocuments?.() || [];
    const curPool = n.nodeType === "report" ? rpts : (n.nodeType === "document" ? docs : dashes);
    const groups = [];
    const maxParentDepth = isGrp ? 2 : 3;
    const collectGroups = (arr, prefix = "", depth = 1) => {
      (arr || []).forEach((x) => {
        if ((x.nodeType === "group" || Array.isArray(x.children)) && x.id !== n.id) {
          if (depth < maxParentDepth) {
            groups.push({ id: x.id, title: prefix + (x.title || "分组"), ref: x });
          }
          collectGroups(x.children || [], `${prefix}↳ `, depth + 1);
        }
      });
    };
    collectGroups(this.currentSite.config.navTree || [], "", 1);
    const curParentId = hit.parent ? hit.parent.id : "";

    const typeOpts = [
      ["dashboard", "关联大屏模板"],
      ["report", "关联表单模板"],
      ["document", "关联文档模板"],
      ["portal_blocks", "🏠 门户区块页 (Hero/KPI/入口)"],
      ["custom_html", "📝 自定义图文 / HTML 页"],
      ["iframe", "外部链接 URL"],
    ];
    let targetEditorHtml = "";
    if (n.nodeType === "iframe") {
      targetEditorHtml = `<input class="ctrl-input mono" id="wnUrl" value="${esc(n.url || "")}" placeholder="https://..." />`;
    } else if (n.nodeType === "portal_blocks") {
      const blks = Array.isArray(n.blocks) ? n.blocks : [];
      targetEditorHtml = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
          <span>已配区块：<b>${blks.length}</b> 个</span>
          <button type="button" class="btn btn-xs btn-primary" id="btnWnEditBlocks">🧩 编辑门户积木</button>
        </div>`;
    } else if (n.nodeType === "custom_html") {
      targetEditorHtml = `<textarea class="ctrl-input mono" id="wnCustomHtml" rows="3" placeholder="输入安全 HTML 图文内容，如 <h2>欢迎访问</h2><p>...</p>">${esc(n.htmlContent || "")}</textarea>`;
    } else {
      targetEditorHtml = `<select class="ctrl-select" id="wnTarget">${curPool.map((it) => `<option value="${it.id}|${esc(it.code)}" ${Number(n.targetId) === Number(it.id) ? "selected" : ""}>${esc(it.name)} (${esc(it.scene_code || "")})</option>`).join("")}</select>`;
    }

    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:5px;font-size:11.5px;">
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <b>节点属性</b>
          ${!isGrp ? `<button type="button" class="btn btn-xs" id="btnWebSetHome">设为首页</button>` : ""}
        </div>
        <input class="ctrl-input" id="wnTitle" value="${esc(n.title || "")}" placeholder="中文名称" />
        <div class="prop-row2">
          <input class="ctrl-input" id="wnTitleEn" value="${esc(n.titleEn || "")}" placeholder="English" />
          <input class="ctrl-input" id="wnTitleRu" value="${esc(n.titleRu || "")}" placeholder="Русский" />
        </div>
        <select class="ctrl-select" id="wnParent" title="所属目录分组（支持最多 3 级目录）">
          <option value="" ${!curParentId ? "selected" : ""}>目录归属：顶层</option>
          ${groups.map((g) => `<option value="${esc(g.id)}" ${curParentId === g.id ? "selected" : ""}>归属分组：${esc(g.title)}</option>`).join("")}
        </select>
        ${!isGrp ? `
          <select class="ctrl-select" id="wnType">
            ${typeOpts.map(([v, l]) => `<option value="${v}" ${n.nodeType === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
          ${targetEditorHtml}
          <div class="prop-row2">
            <input class="ctrl-input" id="wnBadge" value="${esc(n.badge || "")}" placeholder="角标如 NEW/HOT" />
            <select class="ctrl-select" id="wnOpenMode">
              <option value="embed" ${(n.openMode || "embed") === "embed" ? "selected" : ""}>页内展示</option>
              <option value="newtab" ${n.openMode === "newtab" ? "selected" : ""}>新标签页</option>
            </select>
          </div>
          <div class="prop-row2">
            <input class="ctrl-input mono" id="wnParams" value="${esc(n.queryParams || "")}" placeholder="参数如 region=华东" />
            <label style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="wnHidden" ${n.hidden ? "checked" : ""} />隐藏</label>
          </div>
        ` : ""}
      </div>`;

    host.querySelector("#wnTitle")?.addEventListener("input", (e) => {
      n.title = e.target.value;
      const titleEl = document.querySelector(`#webNavTreeHost [data-wnode="${CSS.escape(n.id)}"] .wn-title`);
      if (titleEl) titleEl.textContent = n.title || "未命名";
      else this.renderNavTree();
      this._scheduleSaveAndPreview();
    });
    host.querySelector("#wnTitleEn")?.addEventListener("input", (e) => { n.titleEn = e.target.value; this._scheduleSaveAndPreview(); });
    host.querySelector("#wnTitleRu")?.addEventListener("input", (e) => { n.titleRu = e.target.value; this._scheduleSaveAndPreview(); });
    host.querySelector("#wnParent")?.addEventListener("change", (e) => {
      const targetPid = e.target.value;
      if (targetPid === curParentId) return;
      hit.list.splice(hit.index, 1);
      if (!targetPid) {
        this.currentSite.config.navTree.push(n);
      } else {
        const gHit = groups.find((g) => g.id === targetPid)?.ref;
        if (gHit) {
          gHit.children = gHit.children || [];
          gHit.children.push(n);
        } else {
          this.currentSite.config.navTree.push(n);
        }
      }
      this.renderNavTree();
      this.renderNodeEditor();
      this._scheduleSaveAndPreview();
    });
    host.querySelector("#wnType")?.addEventListener("change", (e) => {
      n.nodeType = e.target.value;
      n.icon = n.nodeType === "report" ? "sheet" : (n.nodeType === "document" ? "doc" : (n.nodeType === "iframe" ? "link" : (n.nodeType === "portal_blocks" ? "home" : "screen")));
      if (n.nodeType === "dashboard" || n.nodeType === "report" || n.nodeType === "document") {
        const pool = n.nodeType === "dashboard"
          ? (this.ctx.getDashboards?.() || [])
          : (n.nodeType === "report" ? (this.ctx.getReports?.() || []) : (this.ctx.getDocuments?.() || []));
        const first = pool[0];
        n.targetId = first ? Number(first.id) || 0 : 0;
        n.targetCode = first ? String(first.code || "") : "";
      }
      if (n.nodeType === "portal_blocks" && !Array.isArray(n.blocks)) {
        n.blocks = [
          { kind: "hero", title: this.currentSite?.name || "业务门户首页", subtitle: "实时监测 · 智能决策 · 一站式数据门户", ctaText: "查看核心大屏", ctaNodeId: "" },
          { kind: "kpi_strip", items: [{ label: "核心指标", value: "99.8", unit: "%" }, { label: "在线站点", value: "24", unit: "座" }, { label: "日均请求", value: "12.6", unit: "万" }] },
        ];
      }
      this.renderNodeEditor();
      this.renderNavTree();
      this._scheduleSaveAndPreview();
    });
    host.querySelector("#wnCustomHtml")?.addEventListener("input", (e) => { n.htmlContent = e.target.value; this._scheduleSaveAndPreview(); });
    host.querySelector("#btnWnEditBlocks")?.addEventListener("click", () => this.openPortalBlocksModal(n));
    host.querySelector("#wnTarget")?.addEventListener("change", (e) => {
      const [tid, tcode] = String(e.target.value || "").split("|");
      n.targetId = Number(tid) || 0;
      n.targetCode = tcode || "";
      this._scheduleSaveAndPreview();
    });
    host.querySelector("#wnUrl")?.addEventListener("input", (e) => { n.url = e.target.value; this._scheduleSaveAndPreview(); });
    host.querySelector("#wnBadge")?.addEventListener("input", (e) => { n.badge = e.target.value.trim(); this._scheduleSaveAndPreview(); });
    host.querySelector("#wnOpenMode")?.addEventListener("change", (e) => { n.openMode = e.target.value; this._scheduleSaveAndPreview(); });
    host.querySelector("#wnParams")?.addEventListener("input", (e) => { n.queryParams = e.target.value.trim(); this._scheduleSaveAndPreview(); });
    host.querySelector("#wnHidden")?.addEventListener("change", (e) => { n.hidden = e.target.checked; this._scheduleSaveAndPreview(); });
    host.querySelector("#btnWebSetHome")?.addEventListener("click", () => {
      this.currentSite.config.site = this.currentSite.config.site || {};
      this.currentSite.config.site.defaultNodeId = n.id;
      this.renderNavTree();
      this._scheduleSaveAndPreview();
      showToast(`已设「${n.title}」为默认首页`, "ok");
    });
  }

  renderPropPanel() {
    const body = document.getElementById("webPropBody");
    if (!body || !this.currentSite) { if (body) body.innerHTML = ""; return; }
    const cfg = this.currentSite.config;
    cfg.site = cfg.site || {};
    cfg.customTokens = cfg.customTokens || {};
    cfg.header = cfg.header || {};
    cfg.announcement = cfg.announcement || {};
    cfg.footer = cfg.footer || {};
    cfg.authGate = cfg.authGate || {};
    cfg.interaction = cfg.interaction || {};
    cfg.sidebar = cfg.sidebar || {};
    cfg.background = cfg.background || {};
    cfg.i18n = cfg.i18n || { defaultLang: "zh-CN", enabledLangs: ["zh-CN", "en-US", "ru-RU"] };

    if (this.activeTab === "style") {
      const ct = cfg.customTokens;
      body.innerHTML = `
        <b>主题皮肤预设（12套）</b>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
          ${(this.presets.themes || []).map((th) => `
            <button type="button" class="btn btn-xs" data-pick-theme="${esc(th.id)}" style="display:flex;align-items:center;gap:5px;padding:5px;border-color:${cfg.theme === th.id ? "var(--accent)" : "var(--border-subtle)"};background:${cfg.theme === th.id ? "rgba(56,189,248,0.14)" : "transparent"};">
              <span style="width:12px;height:12px;border-radius:3px;background:${th.preview[0]};border:2px solid ${th.preview[2]};flex-shrink:0;"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;">${esc(th.name)}</span>
            </button>`).join("")}
        </div>
        <b>布局壳层模板（12种）</b>
        <select class="ctrl-select" id="wpLayout">
          ${(this.presets.layouts || []).map((l) => `<option value="${esc(l.id)}" ${cfg.layout === l.id ? "selected" : ""}>${esc(l.name)}</option>`).join("")}
        </select>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <b>视觉微调（Token 覆盖）</b>
          <button type="button" class="btn btn-xs" id="btnWpResetTokens">重置</button>
        </div>
        <div class="prop-row2">
          <label>主强调色<input type="color" class="ctrl-input" id="wtAccent" value="${/^#[0-9a-f]{6}$/i.test(ct.accentColor || "") ? ct.accentColor : "#38BDF8"}" style="height:26px;padding:1px;" /></label>
          <label>字体族<select class="ctrl-select" id="wtFont">
            ${[["system", "现代无衬线"], ["mono", "等宽科技体"], ["serif", "公文衬线体"]].map(([v, l]) => `<option value="${v}" ${(ct.fontFamily || "system") === v ? "selected" : ""}>${l}</option>`).join("")}
          </select></label>
        </div>
        <div class="prop-row2">
          <label>圆角(px)<input type="number" min="0" max="16" class="ctrl-input mono" id="wtRadius" value="${Number(ct.radiusPx ?? 6)}" /></label>
          <label>内容边距(px)<input type="number" min="0" max="24" class="ctrl-input mono" id="wtPad" value="${Number(ct.contentPadding ?? 8)}" /></label>
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;">
          <label style="font-size:10px;">背景<input type="color" class="ctrl-input" id="wtBg" value="${/^#[0-9a-f]{6}$/i.test(ct.bgColor || "") ? ct.bgColor : "#071226"}" style="height:24px;padding:1px;" /></label>
          <label style="font-size:10px;">顶栏<input type="color" class="ctrl-input" id="wtHdr" value="${/^#[0-9a-f]{6}$/i.test(ct.headerBg || "") ? ct.headerBg : "#0B192E"}" style="height:24px;padding:1px;" /></label>
          <label style="font-size:10px;">侧栏<input type="color" class="ctrl-input" id="wtSide" value="${/^#[0-9a-f]{6}$/i.test(ct.sidebarBg || "") ? ct.sidebarBg : "#0F1D35"}" style="height:24px;padding:1px;" /></label>
          <label style="font-size:10px;">文字<input type="color" class="ctrl-input" id="wtTxt" value="${/^#[0-9a-f]{6}$/i.test(ct.textColor || "") ? ct.textColor : "#E2E8F0"}" style="height:24px;padding:1px;" /></label>
        </div>
        <b>左栏目录配置</b>
        <div class="prop-row2">
          <select class="ctrl-select" id="wpSideMode" title="左栏呈现方式">
            <option value="docked" ${(cfg.sidebar.displayMode || "docked") === "docked" ? "selected" : ""}>嵌入固定</option>
            <option value="floating" ${cfg.sidebar.displayMode === "floating" ? "selected" : ""}>悬浮抽屉</option>
          </select>
          <input type="number" min="170" max="380" class="ctrl-input mono" id="wpSideW" value="${Number(cfg.sidebar.width || 236)}" placeholder="宽度px" />
        </div>
        <div class="prop-row2">
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wpSideSearch" ${cfg.sidebar.showSearch !== false ? "checked" : ""} />目录搜索</label>
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wpSideResize" ${cfg.sidebar.resizable !== false ? "checked" : ""} />拖拽调宽</label>
        </div>
        <div class="prop-row2">
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wpSideCollapse" ${cfg.sidebar.collapsible !== false ? "checked" : ""} />允许折叠</label>
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wpSideDefCol" ${cfg.sidebar.defaultCollapsed ? "checked" : ""} />默认隐藏</label>
        </div>`;
      body.querySelectorAll("[data-pick-theme]").forEach((b) => b.addEventListener("click", () => { cfg.theme = b.dataset.pickTheme; this.renderPropPanel(); this._scheduleSaveAndPreview(); }));
      body.querySelector("#wpLayout")?.addEventListener("change", (e) => { cfg.layout = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#btnWpResetTokens")?.addEventListener("click", () => { cfg.customTokens = { fontFamily: "system", radiusPx: 6, contentPadding: 8 }; this.renderPropPanel(); this._scheduleSaveAndPreview(); });
      body.querySelector("#wtAccent")?.addEventListener("input", (e) => { ct.accentColor = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wtFont")?.addEventListener("change", (e) => { ct.fontFamily = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wtRadius")?.addEventListener("change", (e) => { ct.radiusPx = Number(e.target.value); this._scheduleSaveAndPreview(); });
      body.querySelector("#wtPad")?.addEventListener("change", (e) => { ct.contentPadding = Number(e.target.value); this._scheduleSaveAndPreview(); });
      body.querySelector("#wtBg")?.addEventListener("input", (e) => { ct.bgColor = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wtHdr")?.addEventListener("input", (e) => { ct.headerBg = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wtSide")?.addEventListener("input", (e) => { ct.sidebarBg = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wtTxt")?.addEventListener("input", (e) => { ct.textColor = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideMode")?.addEventListener("change", (e) => { cfg.sidebar.displayMode = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideW")?.addEventListener("change", (e) => { cfg.sidebar.width = Number(e.target.value) || 236; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideSearch")?.addEventListener("change", (e) => { cfg.sidebar.showSearch = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideResize")?.addEventListener("change", (e) => { cfg.sidebar.resizable = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideCollapse")?.addEventListener("change", (e) => { cfg.sidebar.collapsible = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpSideDefCol")?.addEventListener("change", (e) => { cfg.sidebar.defaultCollapsed = e.target.checked; this._scheduleSaveAndPreview(); });
    } else if (this.activeTab === "header") {
      body.innerHTML = `
        <div class="prop-row2">
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="whVis" ${cfg.header.visible !== false ? "checked" : ""} />显示顶栏</label>
          <input type="number" min="38" max="68" class="ctrl-input mono" id="whH" value="${Number(cfg.header.height || 48)}" placeholder="高度px" />
        </div>
        <div class="prop-row2">
          <select class="ctrl-select" id="whStyle">
            ${[["glass", "毛玻璃态"], ["solid", "纯色实底"], ["tech_border", "科技光效底边"]].map(([v, l]) => `<option value="${v}" ${(cfg.header.style || "glass") === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
          <select class="ctrl-select" id="whAlign">
            <option value="left" ${(cfg.header.titleAlign || "left") === "left" ? "selected" : ""}>标题左对齐</option>
            <option value="center" ${cfg.header.titleAlign === "center" ? "selected" : ""}>标题居中</option>
          </select>
        </div>
        <b>顶栏主 / 副标题</b>
        <input class="ctrl-input" id="whTitle" value="${esc(cfg.site.title || this.currentSite.name)}" placeholder="主标题（中文）" />
        <input class="ctrl-input" id="whSub" value="${esc(cfg.site.subtitle || "")}" placeholder="副标题 / 站区标识" />
        <b>Logo 图标（10预设或本地上传）</b>
        <div class="prop-row2">
          <select class="ctrl-select" id="whLogoPreset">
            ${(this.presets.logos || []).map((lg) => `<option value="${esc(lg.id)}" ${cfg.header.logoPreset === lg.id ? "selected" : ""}>${esc(lg.name)}</option>`).join("")}
          </select>
          <label class="btn btn-xs" style="text-align:center;cursor:pointer;">上传Logo<input type="file" id="whLogoFile" accept="image/*" style="display:none;" /></label>
        </div>
        <input class="ctrl-input mono" id="whLogoUrl" value="${esc(cfg.header.logoUrl || "")}" placeholder="自定义 Logo URL（留空用预设）" />
        <div class="prop-row2">
          <select class="ctrl-select" id="whLogoShape" title="Logo 裁剪形态">
            <option value="rounded" ${(cfg.header.logoShape || "rounded") === "rounded" ? "selected" : ""}>Logo 圆角</option>
            <option value="circle" ${cfg.header.logoShape === "circle" ? "selected" : ""}>Logo 圆形</option>
            <option value="square" ${cfg.header.logoShape === "square" ? "selected" : ""}>Logo 方形</option>
          </select>
          <input type="number" min="20" max="48" class="ctrl-input mono" id="whLogoHeight" value="${Number(cfg.header.logoHeight || 28)}" title="Logo 高度(px)" placeholder="高度28px" />
        </div>
        <div class="prop-row2">
          <input class="ctrl-input mono" id="whFavUrl" value="${esc(cfg.site.faviconUrl || "")}" placeholder="浏览器标签 Favicon URL" />
          <label class="btn btn-xs" style="text-align:center;cursor:pointer;">上传图标<input type="file" id="whFavFile" accept="image/*" style="display:none;" /></label>
        </div>
        <input class="ctrl-input" id="whBadge" value="${esc(cfg.header.statusBadge || "")}" placeholder="右上状态徽标（如 系统在线）" />
        <b>顶栏交互控件</b>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
          <label><input type="checkbox" id="whClk" ${cfg.header.showClock !== false ? "checked" : ""} /> 实时时钟</label>
          <label><input type="checkbox" id="whLang" ${cfg.header.showLangSwitch !== false ? "checked" : ""} /> 语言切换</label>
          <label><input type="checkbox" id="whTh" ${cfg.header.showThemeSwitch !== false ? "checked" : ""} /> 皮肤切换</label>
          <label><input type="checkbox" id="whFull" ${cfg.header.showFullscreen !== false ? "checked" : ""} /> 一键全屏</label>
          <label><input type="checkbox" id="whRef" ${cfg.header.showRefresh !== false ? "checked" : ""} /> 手动刷新</label>
        </div>
        <b>顶部滚动公告条</b>
        <div class="prop-row2">
          <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="waEn" ${cfg.announcement.enabled ? "checked" : ""} />开启公告</label>
          <select class="ctrl-select" id="waLvl">
            ${[["info", "通知蓝"], ["warn", "预警橙"], ["danger", "告警红"]].map(([v, l]) => `<option value="${v}" ${(cfg.announcement.level || "info") === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
        </div>
        <input class="ctrl-input" id="waTxt" value="${esc(cfg.announcement.text || "")}" placeholder="公告内容（支持关闭与点击跳转）" />
        <input class="ctrl-input mono" id="waLink" value="${esc(cfg.announcement.linkUrl || "")}" placeholder="可选：公告点击跳转链接 https://..." />
        <b>底部版权与备案页脚</b>
        <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wfVis" ${cfg.footer.visible !== false ? "checked" : ""} />显示底部页脚</label>
        <input class="ctrl-input" id="wfLeft" value="${esc(cfg.footer.leftText || "")}" placeholder="左下角文案" />
        <div class="prop-row2">
          <input class="ctrl-input" id="wfCenter" value="${esc(cfg.footer.centerText || "")}" placeholder="居中版权" />
          <input class="ctrl-input" id="wfRight" value="${esc(cfg.footer.rightText || "")}" placeholder="右侧版本 / 备案号" />
        </div>
        <input class="ctrl-input" id="wfIcp" value="${esc(cfg.footer.icp || "")}" placeholder="ICP 备案号（如 京ICP备20260001号）" />
        <textarea class="ctrl-input mono" id="wfLinks" rows="2" placeholder="页脚外链（每行一条：名称|URL）">${esc((Array.isArray(cfg.footer.links) ? cfg.footer.links : []).map((x) => `${x.label || x.text || ""}|${x.url || ""}`).join("\n"))}</textarea>`;
      body.querySelector("#whVis")?.addEventListener("change", (e) => { cfg.header.visible = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#whH")?.addEventListener("change", (e) => { cfg.header.height = Number(e.target.value) || 48; this._scheduleSaveAndPreview(); });
      body.querySelector("#whStyle")?.addEventListener("change", (e) => { cfg.header.style = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whAlign")?.addEventListener("change", (e) => { cfg.header.titleAlign = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whTitle")?.addEventListener("input", (e) => { cfg.site.title = e.target.value; this.currentSite.name = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whSub")?.addEventListener("input", (e) => { cfg.site.subtitle = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whLogoPreset")?.addEventListener("change", (e) => { cfg.header.logoPreset = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whLogoUrl")?.addEventListener("input", (e) => { cfg.header.logoUrl = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#whLogoShape")?.addEventListener("change", (e) => { cfg.header.logoShape = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#whLogoHeight")?.addEventListener("change", (e) => { cfg.header.logoHeight = Math.max(20, Math.min(48, Number(e.target.value) || 28)); this._scheduleSaveAndPreview(); });
      body.querySelector("#whFavUrl")?.addEventListener("input", (e) => { cfg.site.faviconUrl = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#whFavFile")?.addEventListener("change", async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const dataUrl = await readFileAsDataUrl(f);
          const url = await uploadDataUrlAsAsset(dataUrl, f.name);
          cfg.site.faviconUrl = url;
          this.renderPropPanel();
          this._scheduleSaveAndPreview();
          showToast("浏览器 Favicon 已上传", "ok");
        } catch (err) {
          showToast(`上传失败: ${err.message}`, "err");
        }
      });
      body.querySelector("#whLogoFile")?.addEventListener("change", async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const dataUrl = await readFileAsDataUrl(f);
          const url = await uploadDataUrlAsAsset(dataUrl, f.name);
          cfg.header.logoUrl = url;
          this.renderPropPanel();
          this._scheduleSaveAndPreview();
          showToast("Logo 已上传", "ok");
        } catch (err) {
          showToast(`上传失败: ${err.message}`, "err");
        }
      });
      body.querySelector("#whBadge")?.addEventListener("input", (e) => { cfg.header.statusBadge = e.target.value; this._scheduleSaveAndPreview(); });
      [["#whClk", "showClock"], ["#whLang", "showLangSwitch"], ["#whTh", "showThemeSwitch"], ["#whFull", "showFullscreen"], ["#whRef", "showRefresh"]].forEach(([sel, key]) => {
        body.querySelector(sel)?.addEventListener("change", (e) => { cfg.header[key] = e.target.checked; this._scheduleSaveAndPreview(); });
      });
      body.querySelector("#waEn")?.addEventListener("change", (e) => { cfg.announcement.enabled = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#waLvl")?.addEventListener("change", (e) => { cfg.announcement.level = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#waTxt")?.addEventListener("input", (e) => { cfg.announcement.text = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#waLink")?.addEventListener("input", (e) => { cfg.announcement.linkUrl = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#wfVis")?.addEventListener("change", (e) => { cfg.footer.visible = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wfLeft")?.addEventListener("input", (e) => { cfg.footer.leftText = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wfCenter")?.addEventListener("input", (e) => { cfg.footer.centerText = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wfRight")?.addEventListener("input", (e) => { cfg.footer.rightText = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wfIcp")?.addEventListener("input", (e) => { cfg.footer.icp = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#wfLinks")?.addEventListener("input", (e) => {
        cfg.footer.links = String(e.target.value || "").split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean).map((ln) => {
          const [label, url] = ln.split("|");
          return { label: (label || "").trim(), url: (url || "#").trim() };
        }).filter((x) => x.label);
        this._scheduleSaveAndPreview();
      });
    } else if (this.activeTab === "interact") {
      body.innerHTML = `
        <b>大屏轮播与自动刷新</b>
        <div class="prop-row2">
          <label>轮播间隔(秒)<input type="number" min="0" max="600" class="ctrl-input mono" id="wiPlay" value="${Number(cfg.interaction.autoPlaySec || 0)}" placeholder="0=关闭" /></label>
          <label>自动刷新(秒)<input type="number" min="0" max="3600" class="ctrl-input mono" id="wiRef" value="${Number(cfg.interaction.autoRefreshSec || 0)}" placeholder="0=关闭" /></label>
        </div>
        <div class="prop-row2">
          <label><input type="checkbox" id="wiKeys" ${cfg.interaction.enableHotkeys !== false ? "checked" : ""} /> Alt+←/→ 翻页</label>
          <label><input type="checkbox" id="wiCrumb" ${cfg.interaction.showBreadcrumb !== false ? "checked" : ""} /> 面包屑导航</label>
        </div>
        <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wiGlobalSearch" ${cfg.interaction.globalSearch !== false ? "checked" : ""} /> 启用 Ctrl+K 全站快捷搜索面板</label>
        <input class="ctrl-input" id="wiSeoDesc" value="${esc(cfg.site.seoDescription || "")}" placeholder="站点 SEO / 分享摘要描述" />
        <b>访问口令门禁 / 演示欢迎页</b>
        <div class="prop-row2">
          <label><input type="checkbox" id="wgEn" ${cfg.authGate.enabled ? "checked" : ""} /> 开启访问门禁</label>
          <label><input type="checkbox" id="wgGuest" ${cfg.authGate.allowGuest !== false ? "checked" : ""} /> 允许演示直通</label>
        </div>
        <input class="ctrl-input" id="wgTitle" value="${esc(cfg.authGate.title || "")}" placeholder="欢迎页标题" />
        <input class="ctrl-input" id="wgSub" value="${esc(cfg.authGate.subtitle || "")}" placeholder="欢迎页副标题" />
        <input class="ctrl-input mono" id="wgPass" type="password" autocomplete="new-password" value="" placeholder="${cfg.authGate.hasPasscode ? "已设置访问口令（留空保持不变，输入新值可重置）" : "访问口令（留空任意进入）"}" />
        <b>高级自定义 CSS 注入</b>
        <textarea class="ctrl-input mono" id="wiCss" rows="4" placeholder="/* 可覆盖 .ws-header / .ws-sidebar 等任意样式 */">${esc(cfg.interaction.customCss || "")}</textarea>`;
      body.querySelector("#wiPlay")?.addEventListener("change", (e) => { cfg.interaction.autoPlaySec = Number(e.target.value) || 0; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiRef")?.addEventListener("change", (e) => { cfg.interaction.autoRefreshSec = Number(e.target.value) || 0; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiKeys")?.addEventListener("change", (e) => { cfg.interaction.enableHotkeys = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiCrumb")?.addEventListener("change", (e) => { cfg.interaction.showBreadcrumb = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiGlobalSearch")?.addEventListener("change", (e) => { cfg.interaction.globalSearch = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiSeoDesc")?.addEventListener("input", (e) => { cfg.site.seoDescription = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#wgEn")?.addEventListener("change", (e) => { cfg.authGate.enabled = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wgGuest")?.addEventListener("change", (e) => { cfg.authGate.allowGuest = e.target.checked; this._scheduleSaveAndPreview(); });
      body.querySelector("#wgTitle")?.addEventListener("input", (e) => { cfg.authGate.title = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wgSub")?.addEventListener("input", (e) => { cfg.authGate.subtitle = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wgPass")?.addEventListener("input", (e) => { cfg.authGate.passcode = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wiCss")?.addEventListener("input", (e) => { cfg.interaction.customCss = e.target.value; this._scheduleSaveAndPreview(); });
    } else if (this.activeTab === "bg") {
      body.innerHTML = `
        <b>底图模式</b>
        <select class="ctrl-select" id="wbMode">
          ${[["preset", "内置科技底图预设"], ["image", "自定义底图图片"], ["color", "纯色背景"], ["theme_default", "跟随主题默认"]].map(([v, l]) => `<option value="${v}" ${(cfg.background.mode || "preset") === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <b>预设底图（点击缩略图直换）</b>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
          ${(this.presets.backgrounds || []).map((b) => `
            <button type="button" class="btn btn-xs" data-pick-bg="${esc(b.id)}" style="display:flex;align-items:center;gap:6px;padding:4px 6px;border-color:${cfg.background.presetId === b.id && (cfg.background.mode || "preset") === "preset" ? "var(--accent)" : "var(--border-subtle)"};">
              <span style="width:22px;height:14px;border-radius:2px;background-color:#071226;background-image:${b.css};background-size:10px 10px;border:1px solid rgba(148,163,184,.3);flex-shrink:0;"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;">${esc(b.name)}</span>
            </button>`).join("")}
        </div>
        <b>自定义底图（上传或 URL）</b>
        <div class="prop-row2">
          <input class="ctrl-input mono" id="wbImgUrl" value="${esc(cfg.background.imageUrl || "")}" placeholder="/api/uploads/..." />
          <label class="btn btn-xs" style="text-align:center;cursor:pointer;">上传底图<input type="file" id="wbImgFile" accept="image/*" style="display:none;" /></label>
        </div>
        <div class="prop-row2">
          <select class="ctrl-select" id="wbFit">
            ${[["cover", "铺满裁切"], ["contain", "完整适配"], ["repeat", "平铺纹理"]].map(([v, l]) => `<option value="${v}" ${(cfg.background.fit || "cover") === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
          <input type="color" class="ctrl-input" id="wbColor" value="${/^#[0-9a-f]{6}$/i.test(cfg.background.color || "") ? cfg.background.color : "#071226"}" style="height:28px;padding:2px;" />
        </div>
        <div class="prop-row2">
          <label>透明度(%)<input type="number" min="5" max="100" class="ctrl-input mono" id="wbOp" value="${Number(cfg.background.opacity ?? 100)}" /></label>
          <label>模糊(px)<input type="number" min="0" max="20" class="ctrl-input mono" id="wbBlur" value="${Number(cfg.background.blur || 0)}" /></label>
        </div>
        <input class="ctrl-input mono" id="wbOverlay" value="${esc(cfg.background.overlayColor || "rgba(7,18,38,0.35)")}" placeholder="前景遮罩色 rgba(...)" />`;
      body.querySelector("#wbMode")?.addEventListener("change", (e) => { cfg.background.mode = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelectorAll("[data-pick-bg]").forEach((btn) => btn.addEventListener("click", () => {
        cfg.background.presetId = btn.dataset.pickBg;
        cfg.background.mode = "preset";
        this.renderPropPanel();
        this._scheduleSaveAndPreview();
      }));
      body.querySelector("#wbImgUrl")?.addEventListener("input", (e) => { cfg.background.imageUrl = e.target.value.trim(); if (cfg.background.imageUrl) cfg.background.mode = "image"; this._scheduleSaveAndPreview(); });
      body.querySelector("#wbImgFile")?.addEventListener("change", async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const dataUrl = await readFileAsDataUrl(f);
          const url = await uploadDataUrlAsAsset(dataUrl, f.name);
          cfg.background.imageUrl = url;
          cfg.background.mode = "image";
          this.renderPropPanel();
          this._scheduleSaveAndPreview();
          showToast("底图已上传", "ok");
        } catch (err) {
          showToast(`上传失败: ${err.message}`, "err");
        }
      });
      body.querySelector("#wbFit")?.addEventListener("change", (e) => { cfg.background.fit = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wbColor")?.addEventListener("input", (e) => { cfg.background.color = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wbOp")?.addEventListener("change", (e) => { cfg.background.opacity = Number(e.target.value); this._scheduleSaveAndPreview(); });
      body.querySelector("#wbBlur")?.addEventListener("change", (e) => { cfg.background.blur = Number(e.target.value); this._scheduleSaveAndPreview(); });
      body.querySelector("#wbOverlay")?.addEventListener("input", (e) => { cfg.background.overlayColor = e.target.value; this._scheduleSaveAndPreview(); });
    } else {
      const enLangs = new Set(cfg.i18n.enabledLangs || ["zh-CN", "en-US", "ru-RU"]);
      body.innerHTML = `
        <b>默认语言与启用语种</b>
        <select class="ctrl-select" id="wpDefLang">
          ${[["zh-CN", "简体中文"], ["en-US", "English"], ["ru-RU", "Русский"]].map(([v, l]) => `<option value="${v}" ${(cfg.i18n.defaultLang || "zh-CN") === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
        <div style="display:flex;gap:10px;">
          ${[["zh-CN", "中文"], ["en-US", "EN"], ["ru-RU", "RU"]].map(([v, l]) => `<label><input type="checkbox" data-wlang="${v}" ${enLangs.has(v) ? "checked" : ""} /> ${l}</label>`).join("")}
        </div>
        <b>多语言网站标题</b>
        <input class="ctrl-input" id="wpTitleEn" value="${esc(cfg.site.titleEn || "")}" placeholder="English Title" />
        <input class="ctrl-input" id="wpTitleRu" value="${esc(cfg.site.titleRu || "")}" placeholder="Русское название" />
        <b>发布地址与独立打包 API 指向</b>
        <input class="ctrl-input mono" value="${esc(this.currentSite.publish_url || `/site/${this.currentSite.code}`)}" readonly />
        <input class="ctrl-input mono" id="wpApiBase" value="${esc(cfg.site.apiBase || "")}" placeholder="独立部署包后端地址(可选如 http://host:18085)" />
        <label style="display:flex;align-items:center;gap:5px;"><input type="checkbox" id="wpBundleRt" ${cfg.site.bundleRuntime !== false ? "checked" : ""} />ZIP 打包内含完整离线运行时与数据</label>`;
      body.querySelector("#wpDefLang")?.addEventListener("change", (e) => { cfg.i18n.defaultLang = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelectorAll("[data-wlang]").forEach((cb) => cb.addEventListener("change", () => {
        const picked = [...body.querySelectorAll("[data-wlang]:checked")].map((x) => x.dataset.wlang);
        cfg.i18n.enabledLangs = picked.length ? picked : ["zh-CN"];
        this._scheduleSaveAndPreview();
      }));
      body.querySelector("#wpTitleEn")?.addEventListener("input", (e) => { cfg.site.titleEn = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpTitleRu")?.addEventListener("input", (e) => { cfg.site.titleRu = e.target.value; this._scheduleSaveAndPreview(); });
      body.querySelector("#wpApiBase")?.addEventListener("input", (e) => { cfg.site.apiBase = e.target.value.trim(); this._scheduleSaveAndPreview(); });
      body.querySelector("#wpBundleRt")?.addEventListener("change", (e) => { cfg.site.bundleRuntime = e.target.checked; this._scheduleSaveAndPreview(); });
    }
  }

  /** 门户区块积木编辑器弹窗（支持 6 种高展示度区块增删改序） */
  openPortalBlocksModal(node) {
    document.getElementById("wsPortalBlocksModal")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "wsPortalBlocksModal";
    wrap.className = "modal-mask open";
    const blks = Array.isArray(node.blocks) ? JSON.parse(JSON.stringify(node.blocks)) : [];
    const kindLabels = {
      hero: "巨幕横幅 (Hero)", kpi_strip: "成果数字墙 (KPI)", feature_cards: "业务入口卡片",
      split_media: "左右图文介绍", timeline_news: "动态时间轴", contact_card: "联系与值班卡",
    };
    const draw = () => {
      wrap.innerHTML = `
        <div class="modal-card" style="width:660px;max-width:94vw;">
          <div class="modal-head">
            <span>🧩 门户区块积木编排 · ${esc(node.title || "门户首页")}</span>
            <button type="button" class="btn btn-xs btn-ghost" id="wpbClose">✕</button>
          </div>
          <div class="modal-body" style="display:grid;gap:8px;max-height:68vh;overflow:auto;">
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              ${Object.entries(kindLabels).map(([k, l]) => `<button type="button" class="btn btn-xs" data-wpb-add="${k}">+ ${l}</button>`).join("")}
            </div>
            <div style="display:grid;gap:6px;">
              ${blks.map((b, idx) => `
                <div style="padding:8px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-elevated);display:grid;gap:5px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <b style="font-size:12px;">#${idx + 1} ${esc(kindLabels[b.kind] || b.kind)}</b>
                    <div style="display:flex;gap:3px;">
                      <button type="button" class="btn btn-xs" data-wpb-up="${idx}">↑</button>
                      <button type="button" class="btn btn-xs" data-wpb-dn="${idx}">↓</button>
                      <button type="button" class="btn btn-xs btn-ghost" data-wpb-del="${idx}" style="color:var(--danger);">✕</button>
                    </div>
                  </div>
                  <div class="prop-row2">
                    <input class="ctrl-input" data-wpb-f="title" data-wpb-i="${idx}" value="${esc(b.title || "")}" placeholder="区块标题" />
                    <input class="ctrl-input" data-wpb-f="subtitle" data-wpb-i="${idx}" value="${esc(b.subtitle || b.body || b.address || "")}" placeholder="副标题 / 正文 / 地址" />
                  </div>
                </div>`).join("") || `<div style="padding:20px;text-align:center;color:var(--text-tertiary);">点击上方按钮添加展示区块</div>`}
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn btn-sm" id="wpbCancel">取消</button>
            <button type="button" class="btn btn-sm btn-primary" id="wpbSave">应用区块配置</button>
          </div>
        </div>`;
      wrap.querySelector("#wpbClose").onclick = () => wrap.remove();
      wrap.querySelector("#wpbCancel").onclick = () => wrap.remove();
      wrap.querySelectorAll("[data-wpb-add]").forEach((btn) => {
        btn.onclick = () => {
          const k = btn.dataset.wpbAdd;
          if (k === "kpi_strip") blks.push({ kind: k, items: [{ label: "核心指标", value: "99.9", unit: "%" }, { label: "活跃终端", value: "128", unit: "台" }, { label: "日吞吐量", value: "4.8", unit: "GWh" }] });
          else if (k === "feature_cards") blks.push({ kind: k, title: "业务快捷入口", items: [{ title: "实时监控大屏", desc: "全网态势一览" }, { title: "统计分析报表", desc: "多维经营台账" }] });
          else if (k === "timeline_news") blks.push({ kind: k, title: "最新运行动态", items: [{ date: "2026-12-05", text: "全网调度指标平稳达标" }, { date: "2026-12-01", text: "完成新版本大屏上线" }] });
          else if (k === "contact_card") blks.push({ kind: k, title: "运行值班中心", address: "全天候运维保障", phone: "400-800-2026", email: "ops@portal.local" });
          else blks.push({ kind: k, title: kindLabels[k], subtitle: "输入展示描述文案" });
          draw();
        };
      });
      wrap.querySelectorAll("[data-wpb-up]").forEach((btn) => {
        btn.onclick = () => { const i = Number(btn.dataset.wpbUp); if (i > 0) { [blks[i - 1], blks[i]] = [blks[i], blks[i - 1]]; draw(); } };
      });
      wrap.querySelectorAll("[data-wpb-dn]").forEach((btn) => {
        btn.onclick = () => { const i = Number(btn.dataset.wpbDn); if (i < blks.length - 1) { [blks[i + 1], blks[i]] = [blks[i], blks[i + 1]]; draw(); } };
      });
      wrap.querySelectorAll("[data-wpb-del]").forEach((btn) => {
        btn.onclick = () => { blks.splice(Number(btn.dataset.wpbDel), 1); draw(); };
      });
      wrap.querySelectorAll("[data-wpb-f]").forEach((inp) => {
        inp.oninput = () => {
          const i = Number(inp.dataset.wpbI);
          const f = inp.dataset.wpbF;
          if (f === "subtitle" && blks[i].kind === "split_media") blks[i].body = inp.value;
          else if (f === "subtitle" && blks[i].kind === "contact_card") blks[i].address = inp.value;
          else blks[i][f] = inp.value;
        };
      });
      wrap.querySelector("#wpbSave").onclick = () => {
        node.blocks = blks;
        wrap.remove();
        this.renderNodeEditor();
        this._scheduleSaveAndPreview();
        showToast(`已更新 ${blks.length} 个门户区块`, "ok");
      };
    };
    document.body.appendChild(wrap);
    draw();
  }

  _applyViewportSize() {
    const frame = document.getElementById("webPreviewFrame");
    if (!frame) return;
    if (this.viewportMode === "mobile") {
      frame.style.width = "412px";
      frame.style.maxWidth = "412px";
      frame.style.height = "94%";
      frame.style.aspectRatio = "";
    } else if (this.viewportMode === "tablet") {
      frame.style.width = "768px";
      frame.style.maxWidth = "768px";
      frame.style.height = "96%";
      frame.style.aspectRatio = "";
    } else if (this.viewportMode === "wall") {
      frame.style.width = "100%";
      frame.style.maxWidth = "1280px";
      frame.style.height = "auto";
      frame.style.maxHeight = "100%";
      frame.style.aspectRatio = "16 / 9";
    } else {
      frame.style.width = "100%";
      frame.style.maxWidth = "100%";
      frame.style.height = "100%";
      frame.style.maxHeight = "100%";
      frame.style.aspectRatio = "";
    }
  }

  _pushLivePatch() {
    const frame = document.getElementById("webPreviewFrame");
    if (!frame || !frame.contentWindow || !this.currentSite) return false;
    try {
      frame.contentWindow.postMessage({ type: "ws-live-patch", config: this.currentSite.config }, window.location.origin);
      return true;
    } catch {
      return false;
    }
  }

  _scheduleSaveAndPreview() {
    this._pushHistorySnapshot();
    this._pushLivePatch();
    if (this._previewTimer) clearTimeout(this._previewTimer);
    this._previewTimer = setTimeout(() => {
      this._previewTimer = null;
      this.saveCurrentSite(true, false);
    }, 600);
  }

  refreshPreview() {
    const frame = document.getElementById("webPreviewFrame");
    if (!frame || !this.currentSite) return;
    this._applyViewportSize();
    // 同源预览 iframe 共享 localStorage 中的 "report_token" 鉴权态，严禁将其明文拼入 URL 查询串
    frame.src = `/site/${encodeURIComponent(this.currentSite.code)}?preview=1&_t=${Date.now()}`;
  }
}
