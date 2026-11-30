/**
 * Report V2.0 大屏自由拖拽设计器：
 * - 17 种全离线组件库、8 方向缩放手柄、智能磁吸对齐辅助线
 * - Undo/Redo (Ctrl+Z/Y)、组件快速复刻 (Ctrl+D)、方向键微调、锁定/显隐
 * - 组件间点击联动预览、画布定时刷新配置、JSON 导出与只读分享
 */

import { api, showToast } from "./api.js";
import { renderBiWidget } from "./charts.js";
import {
  UNIVERSAL_WIDGET_LIBRARY,
  TH_CLIP_BI_TAG,
  getUniversalWidgetMeta,
  renderUniversalWidgetPalette,
  toBiWidget,
} from "./widget_library.js";
import {
  TH_CLIP_DOC_TAG,
  TH_CLIP_RPT_TAG,
  encodeThClip,
  decodeThClipFromHtml,
  readCrossTemplateClip,
  wrapCfHtml,
} from "./designer_doc.js";
import { t } from "./i18n.js";

const RESIZE_DIRS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export class BiDesigner {
  constructor(ctx) {
    this.ctx = ctx; // { getDatasets, getDashboards, confirmDanger, onSaved, onPreviewDashboard, onShare }
    this.dashboard = null;
    this.datasetsMap = {};
    this.linkParams = {};
    this.selectedId = null;
    this.multiSelected = new Set();
    this.activePageIdx = 0;
    this.zoomMode = "fit";
    this.zoom = 0.6;
    this.panX = 0;
    this.panY = 0;
    this._spaceDown = false;
    this.undoStack = [];
    this.redoStack = [];
    this._bound = false;
  }

  get pages() {
    if (!this.dashboard || !this.dashboard.config) return [];
    if (!Array.isArray(this.dashboard.config.pages) || !this.dashboard.config.pages.length) {
      this.dashboard.config.pages = [{ name: "主屏", widgets: this.dashboard.config.widgets || [] }];
    }
    return this.dashboard.config.pages;
  }

  get widgets() {
    if (!this.dashboard || !this.dashboard.config) return [];
    const pg = this.pages[this.activePageIdx] || this.pages[0];
    if (!Array.isArray(pg.widgets)) pg.widgets = [];
    this.dashboard.config.widgets = pg.widgets;
    return pg.widgets;
  }

  get selectedWidget() {
    return this.widgets.find((w) => w.id === this.selectedId) || null;
  }

  snapshot() {
    if (!this.dashboard || !this.dashboard.config) return;
    this.undoStack.push(JSON.stringify(this.dashboard.config));
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    if (!this.undoStack.length || !this.dashboard) return;
    this.redoStack.push(JSON.stringify(this.dashboard.config));
    this.dashboard.config = JSON.parse(this.undoStack.pop());
    this.renderAll();
  }

  redo() {
    if (!this.redoStack.length || !this.dashboard) return;
    this.undoStack.push(JSON.stringify(this.dashboard.config));
    this.dashboard.config = JSON.parse(this.redoStack.pop());
    this.renderAll();
  }

  selectAllWidgets() {
    if (!this.dashboard) return;
    const vis = this.widgets.filter((w) => w.visible !== false);
    this.multiSelected.clear();
    vis.forEach((w) => this.multiSelected.add(w.id));
    this.selectedId = vis.length ? vis[vis.length - 1].id : null;
    this.renderCanvas();
    this.renderLayers();
    this.renderInspector();
    if (vis.length) showToast(`已全选当前大屏全部 ${vis.length} 个元素`, "info");
  }

  duplicateSelected() {
    const ids = new Set();
    if (this.multiSelected.size) this.multiSelected.forEach((id) => ids.add(id));
    if (this.selectedId) ids.add(this.selectedId);
    const list = this.widgets.filter((w) => ids.has(w.id));
    if (!list.length) return;
    this.snapshot();
    let maxZ = Math.max(...this.widgets.map((x) => x.zIndex || 1), 1);
    const newIds = [];
    list.forEach((w, i) => {
      const copy = JSON.parse(JSON.stringify(w));
      copy.id = `w_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 4)}`;
      copy.x = (copy.x || 0) + 20;
      copy.y = (copy.y || 0) + 20;
      copy.zIndex = ++maxZ;
      this.widgets.push(copy);
      newIds.push(copy.id);
    });
    this.multiSelected.clear();
    if (newIds.length > 1) newIds.forEach((id) => this.multiSelected.add(id));
    this.selectedId = newIds[newIds.length - 1];
    this.renderAll();
  }

  init() {
    if (this._bound) return;
    this._bound = true;

    document.getElementById("biSelector").addEventListener("change", async (e) => {
      const id = Number(e.target.value);
      if (id) await this.loadDashboard(id);
    });
    document.getElementById("biNameInput").addEventListener("input", (e) => {
      if (this.dashboard) this.dashboard.name = e.target.value;
    });
    document.getElementById("biZoomSelect").addEventListener("change", (e) => {
      this.zoomMode = e.target.value;
      this.panX = 0;
      this.panY = 0;
      this.applyCanvasScale();
    });
    window.addEventListener("resize", () => {
      if (this.zoomMode === "fit" && this.dashboard) this.applyCanvasScale();
    });

    // 画布鼠标滚轮以光标为中心缩放 + 鼠标左键空白处/中键/Space+左键拖动平移显示窗口
    const stageWrap = document.getElementById("biStageWrap");
    if (stageWrap) {
      stageWrap.addEventListener("wheel", (e) => {
        if (!this.dashboard) return;
        e.preventDefault();
        const rect = stageWrap.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;
        const oldZoom = this.zoom || 0.6;
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        const nextZoom = Math.max(0.25, Math.min(2.5, Number((oldZoom * factor).toFixed(3))));
        if (nextZoom === oldZoom) return;
        // 保持光标下的画布坐标不动
        const ratio = nextZoom / oldZoom;
        this.panX = cursorX - (cursorX - this.panX) * ratio;
        this.panY = cursorY - (cursorY - this.panY) * ratio;
        this.zoomMode = "custom";
        this.zoom = nextZoom;
        this.applyCanvasScale();
      }, { passive: false });

      stageWrap.addEventListener("mousedown", (e) => {
        const isBlank = e.target.id === "biStageWrap" || e.target.id === "biCanvas";
        const shouldPan = e.button === 1 || (e.button === 0 && (this._spaceDown || isBlank));
        if (!shouldPan) return;
        e.preventDefault();
        const startX = e.clientX;
        const startY = e.clientY;
        const origPanX = this.panX;
        const origPanY = this.panY;
        let moved = false;
        stageWrap.classList.add("is-panning");

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
          this.panX = origPanX + dx;
          this.panY = origPanY + dy;
          this.applyCanvasScale();
        };
        const onUp = () => {
          stageWrap.classList.remove("is-panning");
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          if (!moved && isBlank && e.button === 0) {
            this.selectedId = null;
            this.multiSelected.clear();
            this.renderCanvas();
            this.renderLayers();
            this.renderInspector();
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }

    window.addEventListener("keydown", (e) => {
      if (e.code === "Space" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
        this._spaceDown = true;
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this._spaceDown = false;
    });

    document.getElementById("btnBiUndo").addEventListener("click", () => this.undo());
    document.getElementById("btnBiRedo").addEventListener("click", () => this.redo());
    document.getElementById("btnBiDup").addEventListener("click", () => this.duplicateSelected());
    document.getElementById("biAlignSelect").addEventListener("change", (e) => {
      if (e.target.value) this.alignSelected(e.target.value);
      e.target.value = "";
    });
    document.getElementById("biSkeletonSelect").addEventListener("change", (e) => {
      if (e.target.value) this.applySkeleton(e.target.value);
      e.target.value = "";
    });
    document.getElementById("btnBiVersions").addEventListener("click", () => {
      if (this.dashboard && this.ctx.onShowVersions) {
        this.ctx.onShowVersions("dashboard", this.dashboard.id, (restored) => {
          this.dashboard = restored;
          this.activePageIdx = 0;
          this.refreshData();
        });
      }
    });
    document.getElementById("btnBiRefreshData").addEventListener("click", () => {
      this.linkParams = {};
      this.refreshData();
    });
    document.getElementById("btnBiSave").addEventListener("click", () => this.save());
    document.getElementById("btnBiExportCfg").addEventListener("click", () => this.exportConfigJson());
    document.getElementById("btnBiShare").addEventListener("click", () => {
      if (this.dashboard && this.ctx.onShare) this.ctx.onShare("dashboard", this.dashboard.id);
    });
    document.getElementById("btnBiPreview").addEventListener("click", () => {
      if (this.dashboard) this.ctx.onPreviewDashboard(this.dashboard.id, this.dashboard.config);
    });
    document.getElementById("btnBiClear").addEventListener("click", () => {
      if (!this.dashboard || !this.widgets.length) return;
      this.ctx.confirmDanger(t("bi.clear"), t("modal.clearCanvas"), () => {
        this.snapshot();
        const pg = this.pages[this.activePageIdx];
        if (pg) pg.widgets = [];
        this.dashboard.config.widgets = [];
        this.selectedId = null;
        this.multiSelected.clear();
        this.renderAll();
      });
    });

    document.getElementById("biCanvas").addEventListener("mousedown", (e) => {
      if (e.target.id === "biCanvas") {
        this.selectedId = null;
        this.renderCanvas();
        this.renderLayers();
        this.renderInspector();
      }
    });

    // 支持从左侧公用组件库拖拽组件直接松手落位到大屏画布精确坐标
    const biStage = document.getElementById("biStageWrap");
    biStage?.addEventListener("dragover", (e) => {
      const types = [...(e.dataTransfer?.types || [])];
      if (types.includes("application/x-report-uwidget")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    });
    biStage?.addEventListener("drop", (e) => {
      const uwidget = e.dataTransfer?.getData?.("application/x-report-uwidget");
      if (!uwidget || !this.dashboard) return;
      e.preventDefault();
      e.stopPropagation();
      const canvasEl = document.getElementById("biCanvas");
      const def = getUniversalWidgetMeta(uwidget);
      const cw = Number(this.canvasCfg?.width || 1920);
      const ch = Number(this.canvasCfg?.height || 1080);
      let pos = null;
      if (canvasEl) {
        const rect = canvasEl.getBoundingClientRect();
        const z = this.zoom || 1;
        const rx = Math.round((e.clientX - rect.left) / z - (def.w || 320) / 2);
        const ry = Math.round((e.clientY - rect.top) / z - (def.h || 200) / 2);
        pos = {
          x: Math.max(0, Math.min(Math.max(0, cw - (def.w || 200)), rx)),
          y: Math.max(0, Math.min(Math.max(0, ch - (def.h || 80)), ry)),
        };
      }
      this.addWidget(uwidget, pos);
    });

    // 快捷键支持（撤销/重做/复刻/方向键微调）
    window.addEventListener("keydown", (e) => {
      const panel = document.getElementById("view-biDesigner");
      if (!panel || !panel.classList.contains("active") || !this.dashboard) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        this.selectAllWidgets();
      }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); this.undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); this.redo(); }
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace") && (this.selectedWidget || this.multiSelected.size)) {
        const targetIds = new Set();
        if (this.multiSelected.size) this.multiSelected.forEach((id) => targetIds.add(id));
        if (this.selectedId) targetIds.add(this.selectedId);
        const removable = new Set(
          this.widgets.filter((w) => targetIds.has(w.id) && !w.locked).map((w) => w.id)
        );
        if (!removable.size) {
          showToast("选中组件已锁定，无法删除", "info");
          return;
        }
        e.preventDefault();
        this.snapshot();
        const pg = this.pages[this.activePageIdx];
        const nextList = this.widgets.filter((w) => !removable.has(w.id));
        if (pg) {
          pg.widgets = nextList;
          this.dashboard.config.widgets = pg.widgets;
        } else {
          this.dashboard.config.widgets = nextList;
        }
        removable.forEach((id) => this.multiSelected.delete(id));
        if (removable.has(this.selectedId)) this.selectedId = (nextList[0] && nextList[0].id) || null;
        this.renderAll();
      }
      else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x") && (this.selectedWidget || this.multiSelected.size)) {
        e.preventDefault();
        this.copySelectedWidgets(e.key.toLowerCase() === "x", null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        // 优先让浏览器原生 paste 事件触发（可读取跨标签/系统剪贴板 HTML）；若焦点未触发 paste 则 40ms 自动兜底
        const fireTs = Date.now();
        setTimeout(() => {
          if (Date.now() - (this._lastBiPasteTs || 0) > 120 && fireTs > (this._lastBiPasteTs || 0)) {
            this.pasteFromClipboard(null);
          }
        }, 40);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); this.duplicateSelected(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); this.save(); }
      else if (e.key === "Escape") { this._hideBiContextMenu(); }
      else if ((this.selectedWidget || this.multiSelected.size) && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        const moveIds = new Set();
        if (this.multiSelected.size) this.multiSelected.forEach((id) => moveIds.add(id));
        if (this.selectedId) moveIds.add(this.selectedId);
        const movables = this.widgets.filter((w) => moveIds.has(w.id) && !w.locked);
        if (!movables.length) return;
        e.preventDefault();
        const step = e.shiftKey ? 1 : 10;
        movables.forEach((w) => {
          if (e.key === "ArrowUp") w.y = Math.max(0, w.y - step);
          if (e.key === "ArrowDown") w.y += step;
          if (e.key === "ArrowLeft") w.x = Math.max(0, w.x - step);
          if (e.key === "ArrowRight") w.x += step;
        });
        this.renderCanvas();
        this.renderInspector();
      }
    });

    // 全局原生 paste 监听：支持大屏 <-> 大屏（跨模板/跨分页/跨标签页）、表单 -> 大屏、文档 -> 大屏全对象无损粘贴
    window.addEventListener("paste", (e) => {
      const panel = document.getElementById("view-biDesigner");
      if (!panel || !panel.classList.contains("active") || !this.dashboard) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      this._lastBiPasteTs = Date.now();
      this.pasteFromClipboard(e.clipboardData);
    });

    // 画布空白处右键菜单：快捷粘贴来自大屏 / 表单 / 文档的公用组件
    document.getElementById("biStageWrap")?.addEventListener("contextmenu", (e) => {
      if (e.target.closest(".bi-widget")) return;
      if (!this.dashboard) return;
      e.preventDefault();
      this._showBiCanvasContextMenu(e.clientX, e.clientY);
    });

    this.renderPalette();
  }

  /** 复制/剪切大屏当前选中的 1 个或多个公用组件，写入跨模板共享剪贴板与系统剪贴板 */
  async copySelectedWidgets(isCut = false, nativeEvent = null) {
    if (!this.dashboard) return false;
    const ids = new Set();
    if (this.multiSelected.size) this.multiSelected.forEach((id) => ids.add(id));
    if (this.selectedId) ids.add(this.selectedId);
    const list = this.widgets.filter((w) => ids.has(w.id));
    if (!list.length) return false;

    const cloned = list.map((w) => JSON.parse(JSON.stringify(w)));
    const title = cloned.length === 1 ? (cloned[0].title || cloned[0].type) : `${cloned.length} 个大屏组件`;
    const plainText = `[公用组件: ${title}]`;
    const payload = { kind: "bi_widgets", widgets: cloned, title, plainText };
    this._biClipboard = payload;
    const marker = encodeThClip(TH_CLIP_BI_TAG, payload);
    const fullHtml = wrapCfHtml(`${marker}<span>${plainText.replace(/</g, "&lt;")}</span>`);

    if (nativeEvent && nativeEvent.clipboardData) {
      nativeEvent.preventDefault();
      nativeEvent.clipboardData.setData("text/html", fullHtml);
      nativeEvent.clipboardData.setData("text/plain", plainText);
    } else if (navigator.clipboard && window.ClipboardItem) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([fullHtml], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" }),
          }),
        ]);
      } catch {
        await navigator.clipboard.writeText(plainText).catch(() => {});
      }
    } else {
      await navigator.clipboard?.writeText(plainText).catch(() => {});
    }

    if (isCut) {
      const removable = new Set(list.filter((w) => !w.locked).map((w) => w.id));
      if (removable.size) {
        this.snapshot();
        const pg = this.pages[this.activePageIdx];
        const nextList = this.widgets.filter((w) => !removable.has(w.id));
        if (pg) {
          pg.widgets = nextList;
          this.dashboard.config.widgets = pg.widgets;
        } else {
          this.dashboard.config.widgets = nextList;
        }
        removable.forEach((id) => this.multiSelected.delete(id));
        if (removable.has(this.selectedId)) this.selectedId = (nextList[0] && nextList[0].id) || null;
        this.renderAll();
      }
    }
    showToast(`${t(isCut ? "ctx.cut" : "ctx.copy")}「${title}」（全模板通用粘贴）`, "ok");
    return true;
  }

  /** 粘贴来自大屏（同模板/跨模板/跨分页/跨标签页）、表单设计器或文档设计器的公用组件 */
  async pasteFromClipboard(clipboardData = null) {
    if (!this.dashboard) return false;
    let htmlStr = clipboardData?.getData?.("text/html") || "";
    let plainStr = clipboardData?.getData?.("text/plain") || "";

    if (!htmlStr && !plainStr && !clipboardData && navigator.clipboard?.read) {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (item.types.includes("text/html")) htmlStr = await (await item.getType("text/html")).text();
          if (item.types.includes("text/plain")) plainStr = await (await item.getType("text/plain")).text();
          if (htmlStr || plainStr) break;
        }
      } catch { /* ignore */ }
    }

    const crossMem = readCrossTemplateClip();
    let biClip = decodeThClipFromHtml(htmlStr, TH_CLIP_BI_TAG);
    let rptClip = decodeThClipFromHtml(htmlStr, TH_CLIP_RPT_TAG);
    let docClip = decodeThClipFromHtml(htmlStr, TH_CLIP_DOC_TAG);

    if (!biClip && !rptClip && !docClip && crossMem?.payload) {
      const clipTxt = String(plainStr || "").trim();
      const fresh = Date.now() - Number(crossMem.ts || 0) < 30_000;
      if (crossMem.tag === TH_CLIP_BI_TAG) {
        const memTxt = String(crossMem.payload.plainText || crossMem.payload.title || "").trim();
        if (!clipTxt || clipTxt === memTxt || fresh) biClip = crossMem.payload;
      } else if (crossMem.tag === TH_CLIP_RPT_TAG) {
        const memTxt = String(crossMem.payload.plainText || crossMem.payload.title || "").trim();
        if (!clipTxt || clipTxt === memTxt || (crossMem.payload.kind === "widget" && fresh)) rptClip = crossMem.payload;
      } else if (crossMem.tag === TH_CLIP_DOC_TAG) {
        const memTxt = String(crossMem.payload.text || "").trim();
        if (!clipTxt || clipTxt === memTxt || fresh) docClip = crossMem.payload;
      }
    }
    if (!biClip && !rptClip && !docClip && this._biClipboard?.widgets?.length) {
      biClip = this._biClipboard;
    }

    let maxZ = Math.max(1, ...this.widgets.map((x) => Number(x.zIndex || 1)));
    const incoming = [];
    if (biClip && Array.isArray(biClip.widgets) && biClip.widgets.length) {
      biClip.widgets.forEach((raw) => {
        const w = toBiWidget(raw, { zIndex: ++maxZ });
        if (w) incoming.push(w);
      });
    } else if (rptClip) {
      if (rptClip.kind === "widget" && rptClip.chart) {
        const w = toBiWidget(rptClip.chart, { zIndex: ++maxZ });
        if (w) incoming.push(w);
      } else if (Array.isArray(rptClip.charts) && rptClip.charts.length) {
        rptClip.charts.forEach((ch) => {
          const w = toBiWidget(ch, { zIndex: ++maxZ });
          if (w) incoming.push(w);
        });
      }
    } else if (docClip && Array.isArray(docClip.blocks) && docClip.blocks.length) {
      docClip.blocks.forEach((b) => {
        if (["chart", "textbox", "shape"].includes(b.type)) {
          const w = toBiWidget(b, { zIndex: ++maxZ });
          if (w) incoming.push(w);
        }
      });
    }

    if (!incoming.length) return false;
    this.snapshot();
    const newIds = [];
    let needRefresh = false;
    incoming.forEach((w, i) => {
      // 同画布已有重叠坐标时自动阶梯偏移 (+24, +24)，跨模板粘贴则保留原坐标
      let nx = Math.max(0, Number(w.x ?? 40 + i * 24));
      let ny = Math.max(0, Number(w.y ?? 40 + i * 24));
      while (this.widgets.some((ex) => Math.abs(Number(ex.x ?? 0) - nx) < 12 && Math.abs(Number(ex.y ?? 0) - ny) < 12)) {
        nx += 24;
        ny += 24;
      }
      w.x = nx;
      w.y = ny;
      const dsCode = w.dataConfig?.datasetCode;
      if (dsCode && !this.datasetsMap[dsCode]) needRefresh = true;
      this.widgets.push(w);
      newIds.push(w.id);
    });

    this.multiSelected.clear();
    if (newIds.length > 1) newIds.forEach((id) => this.multiSelected.add(id));
    this.selectedId = newIds[newIds.length - 1];
    if (needRefresh) await this.refreshData();
    else this.renderAll();
    showToast(`已粘贴 ${incoming.length} 个公用组件`, "ok");
    return true;
  }

  async populateSelector(selectedId = null) {
    const list = this.ctx.getDashboards();
    const sel = document.getElementById("biSelector");
    sel.innerHTML = list.map((d) => `<option value="${d.id}">${d.name}</option>`).join("");
    const targetId = selectedId || (this.dashboard && this.dashboard.id) || (list[0] && list[0].id);
    if (targetId) {
      sel.value = String(targetId);
      await this.loadDashboard(Number(targetId));
    }
  }

  async loadDashboard(id) {
    try {
      this.dashboard = await api.getDashboard(id);
      if (!this.dashboard.config) this.dashboard.config = { canvas: { width: 1280, height: 740, gridSize: 10, refreshSec: 0, carouselSec: 0 }, widgets: [] };
      if (!this.dashboard.config.canvas) this.dashboard.config.canvas = { width: 1280, height: 740, gridSize: 10, refreshSec: 0, carouselSec: 0 };
      this.activePageIdx = 0;
      this.multiSelected.clear();
      this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
      this.linkParams = {};
      this.undoStack = [];
      this.redoStack = [];
      document.getElementById("biSelector").value = String(this.dashboard.id);
      document.getElementById("biNameInput").value = this.dashboard.name;
      await this.refreshData();
      this._captureSavedSnapshot();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  _captureSavedSnapshot() {
    if (!this.dashboard) { this._savedSnapshot = ""; return; }
    this._savedSnapshot = JSON.stringify({ name: this.dashboard.name || "", config: this.dashboard.config || {} });
  }

  hasUnsavedChanges() {
    if (!this.dashboard) return false;
    const curName = document.getElementById("biNameInput")?.value ?? this.dashboard.name ?? "";
    const curSnap = JSON.stringify({ name: curName, config: this.dashboard.config || {} });
    return Boolean(this._savedSnapshot) && curSnap !== this._savedSnapshot;
  }

  async reloadFromDb() {
    if (!this.dashboard) return;
    await this.loadDashboard(this.dashboard.id);
    showToast("已从数据库刷新大屏模板", "ok");
  }

  async refreshData() {
    if (!this.dashboard) return;
    try {
      const res = await api.fetchDashboardData(this.dashboard.id, this.linkParams, this.dashboard.config);
      this.datasetsMap = res.datasets || {};
      this.renderAll();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  renderPalette() {
    const grid = document.getElementById("biPaletteGrid");
    renderUniversalWidgetPalette(grid, (wtype) => this.addWidget(wtype), { itemClass: "palette-item" });
  }

  async addWidget(type, pos = null) {
    if (!this.dashboard) return;
    this.snapshot();
    const def = getUniversalWidgetMeta(type);
    const datasets = this.ctx.getDatasets();
    const pickDs = (pref) => datasets.find((d) => d.code === pref) || datasets[0];
    const defaultDs =
      type === "line" || type === "kpi" || type === "gauge" || type === "liquid" || type === "scatter"
        ? pickDs("kpi_monthly")
        : type === "funnel"
        ? pickDs("funnel_stage")
        : type === "map" || type === "radar"
        ? pickDs("region_geo")
        : type === "progress"
        ? pickDs("dept_budget")
        : type === "wordcloud"
        ? pickDs("sales")
        : type === "table"
        ? pickDs("equip_metrics")
        : pickDs("region_summary");

    const fields = (defaultDs && defaultDs.fields) || [];
    const offset = (this.widgets.length % 6) * 20;
    const noDs = ["title", "clock", "marquee", "filter", "image", "iframe"].includes(type);
    const w = {
      id: `w_${Date.now().toString(36)}`,
      type,
      title: t(def.labelKey) || def.fallback,
      x: pos && Number.isFinite(pos.x) ? pos.x : 20 + offset,
      y: pos && Number.isFinite(pos.y) ? pos.y : 20 + offset,
      w: def.w,
      h: def.h,
      zIndex: this.widgets.length + 1,
      visible: true,
      locked: false,
      style: { unit: "", agg: "sum", max: 100, donut: true, area: true, flyLines: true, autoScroll: false },
      dataConfig: {
        datasetCode: noDs ? "" : (defaultDs && defaultDs.code) || "",
        xField: type === "wordcloud" ? "product_name" : type === "scatter" ? "orders_count" : fields[0] || "",
        yField: type === "wordcloud" ? "amount" : type === "scatter" ? "revenue" : type === "map" ? "revenue" : fields[1] || fields[0] || "",
        yField2: type === "scatter" ? "new_customers" : "",
        valueField: type === "liquid" || type === "gauge" ? "achieve_rate" : fields[1] || fields[0] || "",
        columns: fields.slice(0, 6),
        text: t(def.labelKey) || def.fallback,
        paramName: "region",
        options: ["", "华东", "华北", "华南", "西南"],
      },
    };
    this.widgets.push(w);
    this.selectedId = w.id;
    await this.refreshData();
  }

  renderAll() {
    this.renderPalette();
    this.renderCanvas();
    this.renderPagesBar();
    this.renderLayers();
    this.renderInspector();
  }

  renderPagesBar() {
    const bar = document.getElementById("biPagesBar");
    if (!bar || !this.dashboard) return;
    const pgs = this.pages;
    bar.innerHTML =
      pgs
        .map((p, i) => `<button class="sheet-tab ${i === this.activePageIdx ? "active" : ""}" data-pidx="${i}">${p.name}</button>`)
        .join("") + `<button class="btn btn-xs" id="btnBiAddPage">${t("bi.addPage")}</button>`;
    bar.querySelectorAll("[data-pidx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.activePageIdx = Number(btn.dataset.pidx);
        this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
        this.multiSelected.clear();
        this.renderAll();
      });
    });
    document.getElementById("btnBiAddPage")?.addEventListener("click", () => {
      this.snapshot();
      pgs.push({ name: `第 ${pgs.length + 1} 页`, widgets: [] });
      this.activePageIdx = pgs.length - 1;
      this.selectedId = null;
      this.renderAll();
    });
  }

  alignSelected(mode) {
    const ids = this.multiSelected.size >= 2 ? [...this.multiSelected] : this.selectedId ? [this.selectedId] : [];
    const list = this.widgets.filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) return;
    this.snapshot();
    if (mode === "left") { const m = Math.min(...list.map((w) => w.x)); list.forEach((w) => (w.x = m)); }
    else if (mode === "top") { const m = Math.min(...list.map((w) => w.y)); list.forEach((w) => (w.y = m)); }
    else if (mode === "sameW") { const w0 = list[0].w; list.forEach((w) => (w.w = w0)); }
    else if (mode === "sameH") { const h0 = list[0].h; list.forEach((w) => (w.h = h0)); }
    else if (mode === "distH" && list.length >= 3) {
      list.sort((a, b) => a.x - b.x);
      const minX = list[0].x;
      const maxX = list[list.length - 1].x;
      const step = Math.round((maxX - minX) / (list.length - 1));
      list.forEach((w, i) => (w.x = minX + i * step));
    }
    this.renderAll();
  }

  async applySkeleton(preset) {
    if (!this.dashboard) return;
    this.snapshot();
    const pg = this.pages[this.activePageIdx];
    const mk = (id, type, title, x, y, w, h, dc = {}, st = {}) => ({
      id: `${id}_${Date.now().toString(36).slice(-3)}`, type, title, x, y, w, h, zIndex: 2, visible: true, locked: false,
      style: { frame: "tech", ...st }, dataConfig: dc,
    });
    if (preset === "kpi4_grid2x2") {
      pg.widgets = [
        mk("t", "title", "经营数据总览看板", 16, 10, 1052, 42, { text: "经营数据总览看板" }, { fontSize: 18 }),
        mk("c", "clock", "时钟", 1080, 10, 184, 42),
        mk("k1", "kpi", "累计营收", 16, 62, 300, 88, { datasetCode: "kpi_monthly", valueField: "revenue" }, { agg: "sum", unit: "元" }),
        mk("k2", "kpi", "累计订单", 332, 62, 300, 88, { datasetCode: "kpi_monthly", valueField: "orders_count" }, { agg: "sum", unit: "笔" }),
        mk("k3", "kpi", "达成率", 648, 62, 300, 88, { datasetCode: "kpi_monthly", valueField: "achieve_rate" }, { agg: "avg", unit: "%" }),
        mk("k4", "kpi", "准时率", 964, 62, 300, 88, { datasetCode: "kpi_monthly", valueField: "on_time_rate" }, { agg: "avg", unit: "%" }),
        mk("c1", "line", "月度趋势", 16, 162, 616, 274, { datasetCode: "kpi_monthly", xField: "month", yField: "revenue", yField2: "target" }),
        mk("c2", "bar", "区域对比", 648, 162, 616, 274, { datasetCode: "region_summary", xField: "region", yField: "total_amount" }),
        mk("c3", "pie", "品类结构", 16, 448, 616, 276, { datasetCode: "category_share", xField: "category", yField: "total_amount" }),
        mk("c4", "table", "设备监测", 648, 448, 616, 276, { datasetCode: "equip_metrics", columns: ["station", "device_code", "load_kw", "health_status"] }),
      ];
    } else if (preset === "map_command") {
      pg.widgets = [
        mk("t", "title", "全国能源与销售调度指挥屏", 16, 10, 1052, 42, { text: "全国能源与销售调度指挥屏" }, { fontSize: 18 }),
        mk("c", "clock", "时钟", 1080, 10, 184, 42),
        mk("l1", "funnel", "商机漏斗", 16, 64, 340, 320, { datasetCode: "funnel_stage", xField: "stage", yField: "count" }),
        mk("l2", "liquid", "达成水位", 16, 396, 340, 328, { datasetCode: "kpi_monthly", valueField: "achieve_rate" }, { max: 120, unit: "%" }),
        mk("m1", "map", "全国飞线态势", 368, 64, 544, 410, { datasetCode: "region_geo", xField: "city", yField: "revenue" }, { flyLines: true }),
        mk("m2", "line", "月度走势", 368, 486, 544, 238, { datasetCode: "kpi_monthly", xField: "month", yField: "revenue" }),
        mk("r1", "progress", "预算排行", 924, 64, 340, 320, { datasetCode: "dept_budget", xField: "dept", yField: "rate" }, { max: 120, unit: "%" }),
        mk("r2", "radar", "大区能力", 924, 396, 340, 328, { datasetCode: "region_geo", xField: "region", yField: "revenue" }),
      ];
    }
    this.selectedId = pg.widgets[0] ? pg.widgets[0].id : null;
    await this.refreshData();
  }

  applyCanvasScale() {
    const canvas = document.getElementById("biCanvas");
    const stage = document.getElementById("biStageWrap");
    if (!this.dashboard || !canvas) return;
    const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
    if (this.zoomMode === "fit" && stage) {
      const availW = Math.max(400, stage.clientWidth - 24);
      const availH = Math.max(300, stage.clientHeight - 24);
      this.zoom = Math.min(1, availW / c.width, availH / c.height);
      this.panX = Math.max(0, Math.round((stage.clientWidth - c.width * this.zoom) / 2) - 10);
      this.panY = Math.max(0, Math.round((stage.clientHeight - c.height * this.zoom) / 2) - 10);
    } else if (this.zoomMode !== "custom") {
      this.zoom = Number(this.zoomMode) || 0.8;
    }
    const isResp = c.layoutMode === "responsive";
    canvas.classList.toggle("bi-responsive-grid", isResp);
    canvas.style.width = isResp ? "100%" : `${c.width}px`;
    canvas.style.height = isResp ? "auto" : `${c.height}px`;
    canvas.style.backgroundColor = c.bgColor || "";
    if (c.bgImageUrl) {
      canvas.style.backgroundImage = `url("${c.bgImageUrl.replace(/"/g, '\\"')}")`;
      canvas.style.backgroundSize = "cover";
      canvas.style.backgroundPosition = "center";
    } else {
      canvas.style.backgroundImage = "";
    }
    canvas.style.transformOrigin = "0 0";
    canvas.style.transform = isResp ? "none" : `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px) scale(${this.zoom})`;

    if (stage) {
      let badge = stage.querySelector(".bi-zoom-badge");
      if (!badge) {
        badge = document.createElement("div");
        badge.className = "bi-zoom-badge mono";
        stage.appendChild(badge);
      }
      badge.textContent = `${Math.round(this.zoom * 100)}% · 滚轮缩放 / 拖动平移`;
    }
  }

  _clearSnapLines() {
    document.querySelectorAll("#biCanvas .bi-snap-line").forEach((el) => el.remove());
  }

  _applySmartSnap(w, nx, ny) {
    const threshold = 7;
    let bestX = Math.round(nx / 10) * 10;
    let bestY = Math.round(ny / 10) * 10;
    let snapV = null;
    let snapH = null;

    for (const other of this.widgets) {
      if (other.id === w.id || other.visible === false) continue;
      // 左边对齐 / 右边对齐 / 中心对齐
      if (Math.abs(nx - other.x) <= threshold) { bestX = other.x; snapV = other.x; }
      else if (Math.abs(nx + w.w - (other.x + other.w)) <= threshold) { bestX = other.x + other.w - w.w; snapV = other.x + other.w; }
      if (Math.abs(ny - other.y) <= threshold) { bestY = other.y; snapH = other.y; }
      else if (Math.abs(ny + w.h - (other.y + other.h)) <= threshold) { bestY = other.y + other.h - w.h; snapH = other.y + other.h; }
    }

    this._clearSnapLines();
    const canvas = document.getElementById("biCanvas");
    if (snapV !== null) {
      const l = document.createElement("div");
      l.className = "bi-snap-line v";
      l.style.left = `${snapV}px`;
      canvas.appendChild(l);
    }
    if (snapH !== null) {
      const l = document.createElement("div");
      l.className = "bi-snap-line h";
      l.style.top = `${snapH}px`;
      canvas.appendChild(l);
    }
    return { x: Math.max(0, bestX), y: Math.max(0, bestY) };
  }

  renderCanvas() {
    const canvas = document.getElementById("biCanvas");
    if (!this.dashboard) { canvas.innerHTML = ""; return; }
    this.applyCanvasScale();
    canvas.innerHTML = "";
    const wmTxt = (this.dashboard.config.canvas || {}).watermarkText || "";
    if (wmTxt) {
      const wm = document.createElement("div");
      wm.className = "bi-watermark-layer";
      wm.innerHTML = Array.from({ length: 12 }, () => `<span class="bi-watermark-item">${wmTxt.replace(/</g, "&lt;")}</span>`).join("");
      canvas.appendChild(wm);
    }

    const linkHandler = async (srcWidget, val) => {
      const pName = (srcWidget.dataConfig || {}).paramName || (srcWidget.dataConfig || {}).linkParam;
      if (!pName) return;
      this.linkParams[pName] = this.linkParams[pName] === val ? "" : val;
      await this.refreshData();
    };

    this.widgets
      .filter((w) => w.visible !== false)
      .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
      .forEach((w) => {
        const el = document.createElement("div");
        const isMulti = this.multiSelected.has(w.id);
        const frameCls = (w.style || {}).frame === "tech" ? "frame-tech" : "";
        const isCleanMedia = ["image", "iframe"].includes(w.type);
        el.className = `bi-widget ${w.id === this.selectedId ? "selected" : ""} ${isMulti ? "multi-selected" : ""} ${w.locked ? "locked" : ""} ${frameCls} ${isCleanMedia ? "is-clean-media" : ""}`;
        el.dataset.wid = w.id;
        el.style.left = `${w.x}px`;
        el.style.top = `${w.y}px`;
        el.style.width = `${w.w}px`;
        el.style.height = `${w.h}px`;
        el.style.zIndex = String(w.zIndex || 1);
        if ((this.dashboard.config.canvas || {}).layoutMode === "responsive") {
          const spanCols = Math.max(3, Math.min(12, Math.round((w.w / ((this.dashboard.config.canvas || {}).width || 1280)) * 12)));
          el.style.gridColumn = `span ${spanCols}`;
        }
        el.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.selectedId = w.id;
          this.renderCanvas();
          this.renderLayers();
          this.renderInspector();
          this._showBiContextMenu(e.clientX, e.clientY, w);
        });

        // 悬浮操作栏默认隐藏，悬停或选中时在组件正上方浮现（含复制/锁定/删除）
        const head = document.createElement("div");
        head.className = "bi-widget-head";
        head.innerHTML = `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1;">${(w.title || w.type).replace(/</g, "&lt;")} <span class="mono" style="font-size:9.5px;color:var(--text-tertiary);font-weight:400;">${w.type.toUpperCase()}</span></span>
          <span class="bi-widget-head-ops">
            <button type="button" class="widget-mini-btn" data-bi-act="dup" title="复制组件">⧉</button>
            <button type="button" class="widget-mini-btn" data-bi-act="lock" title="${w.locked ? "解除锁定" : "锁定位置"}">${w.locked ? "🔒" : "○"}</button>
            <button type="button" class="widget-mini-btn" data-bi-act="del" title="删除组件" style="color:var(--danger);">✕</button>
          </span>`;
        head.querySelectorAll("[data-bi-act]").forEach((btn) => {
          btn.addEventListener("mousedown", (e) => e.stopPropagation());
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const act = btn.dataset.biAct;
            if (act === "dup") {
              this.snapshot();
              const copy = structuredClone(w);
              copy.id = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
              copy.x = (copy.x || 0) + 20;
              copy.y = (copy.y || 0) + 20;
              copy.zIndex = Math.max(0, ...this.widgets.map((it) => it.zIndex || 0)) + 1;
              this.widgets.push(copy);
              this.selectedId = copy.id;
              this.renderAll();
            } else if (act === "lock") {
              this.snapshot();
              w.locked = !w.locked;
              this.renderAll();
            } else if (act === "del") {
              this.snapshot();
              const pg = this.pages[this.activePageIdx];
              if (pg) {
                pg.widgets = (pg.widgets || []).filter((x) => x.id !== w.id);
                this.dashboard.config.widgets = pg.widgets;
              } else {
                this.dashboard.config.widgets = this.widgets.filter((x) => x.id !== w.id);
              }
              this.multiSelected.delete(w.id);
              if (this.selectedId === w.id) this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
              this.renderAll();
            }
          });
        });
        el.appendChild(head);

        const body = document.createElement("div");
        body.className = "bi-widget-body";
        el.appendChild(body);

        // 点击对象任意位置均可选中并直接拖拽移动
        this._bindDrag(el, el, w);

        // 8 方向缩放控制点
        if (!w.locked) {
          RESIZE_DIRS.forEach((dir) => {
            const h = document.createElement("div");
            h.className = `bi-handle ${dir}`;
            el.appendChild(h);
            this._bindResize(h, el, w, dir);
          });
        }

        el.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          if (e.shiftKey) {
            if (this.selectedId) this.multiSelected.add(this.selectedId);
            if (this.multiSelected.has(w.id)) this.multiSelected.delete(w.id);
            else this.multiSelected.add(w.id);
            this.selectedId = w.id;
            this.renderCanvas();
            return;
          }
          this.multiSelected.clear();
          if (this.selectedId !== w.id) {
            this.selectedId = w.id;
            canvas.querySelectorAll(".bi-widget").forEach((n) => n.classList.remove("selected", "multi-selected"));
            el.classList.add("selected");
            this.renderLayers();
            this.renderInspector();
          }
        });

        canvas.appendChild(el);
        const renderW = w.type === "image" ? { ...w, style: { ...(w.style || {}), fit: (w.style || {}).fit || "fill" } } : w;
        requestAnimationFrame(() =>
          renderBiWidget(body, renderW, this.datasetsMap, { linkParams: this.linkParams, onLinkClick: linkHandler })
        );
      });
  }

  _hideBiContextMenu() {
    document.getElementById("biContextMenu")?.remove();
  }

  _showBiCanvasContextMenu(clientX, clientY) {
    this._hideBiContextMenu();
    const menu = document.createElement("div");
    menu.id = "biContextMenu";
    menu.className = "ctx-menu open";
    menu.innerHTML = `<button class="ctx-item" data-bctx="paste"><span>粘贴组件</span><span class="ctx-kbd">Ctrl+V</span></button>`;
    document.body.appendChild(menu);
    menu.style.left = `${Math.min(window.innerWidth - 200, Math.max(6, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 100, Math.max(6, clientY))}px`;
    const closeOnOut = (ev) => {
      if (!menu.contains(ev.target)) {
        this._hideBiContextMenu();
        window.removeEventListener("mousedown", closeOnOut, true);
      }
    };
    window.addEventListener("mousedown", closeOnOut, true);
    menu.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-bctx]");
      if (!btn) return;
      this._hideBiContextMenu();
      window.removeEventListener("mousedown", closeOnOut, true);
      if (btn.dataset.bctx === "paste") this.pasteFromClipboard(null);
    });
  }

  _showBiContextMenu(clientX, clientY, w) {
    this._hideBiContextMenu();
    const menu = document.createElement("div");
    menu.id = "biContextMenu";
    menu.className = "ctx-menu open";
    menu.innerHTML = [
      { id: "copy", label: "复制组件", kbd: "Ctrl+C" },
      { id: "cut", label: "剪切组件", kbd: "Ctrl+X" },
      { id: "paste", label: "粘贴组件", kbd: "Ctrl+V" },
      { id: "dup", label: "就地复刻", kbd: "Ctrl+D" },
      { sep: true },
      { id: "top", label: "置于顶层" },
      { id: "bottom", label: "置于底层" },
      { id: "lock", label: w.locked ? "解除锁定" : "锁定位置" },
      { sep: true },
      { id: "del", label: "删除组件", danger: true },
    ]
      .map((it) =>
        it.sep
          ? '<div class="ctx-sep"></div>'
          : `<button class="ctx-item ${it.danger ? "danger" : ""}" data-bctx="${it.id}"><span>${it.label}</span>${it.kbd ? `<span class="ctx-kbd">${it.kbd}</span>` : ""}</button>`
      )
      .join("");
    document.body.appendChild(menu);
    menu.style.left = `${Math.min(window.innerWidth - 200, Math.max(6, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - 280, Math.max(6, clientY))}px`;

    const closeOnOut = (ev) => {
      if (!menu.contains(ev.target)) {
        this._hideBiContextMenu();
        window.removeEventListener("mousedown", closeOnOut, true);
      }
    };
    window.addEventListener("mousedown", closeOnOut, true);

    menu.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-bctx]");
      if (!btn) return;
      const act = btn.dataset.bctx;
      this._hideBiContextMenu();
      window.removeEventListener("mousedown", closeOnOut, true);
      if (act === "copy") {
        this.selectedId = w.id;
        this.copySelectedWidgets(false, null);
      } else if (act === "cut") {
        this.selectedId = w.id;
        this.copySelectedWidgets(true, null);
      } else if (act === "paste") {
        this.pasteFromClipboard(null);
      } else if (act === "dup") {
        this.duplicateSelected();
      } else if (act === "top") {
        this.snapshot();
        w.zIndex = Math.max(...this.widgets.map((x) => x.zIndex || 1), 1) + 1;
        this.renderCanvas();
      } else if (act === "bottom") {
        this.snapshot();
        w.zIndex = Math.max(1, Math.min(...this.widgets.map((x) => x.zIndex || 1), 2) - 1);
        this.renderCanvas();
      } else if (act === "lock") {
        this.snapshot();
        w.locked = !w.locked;
        this.renderAll();
      } else if (act === "del") {
        this._deleteWidgetById(w.id);
      }
    });
  }

  _deleteWidgetById(wid) {
    const w = this.widgets.find((x) => x.id === wid);
    if (!w) return;
    this.ctx.confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: w.title || w.id }), () => {
      this.snapshot();
      const pg = this.pages[this.activePageIdx];
      if (pg) {
        pg.widgets = (pg.widgets || []).filter((x) => x.id !== w.id);
        this.dashboard.config.widgets = pg.widgets;
      } else {
        this.dashboard.config.widgets = this.widgets.filter((x) => x.id !== w.id);
      }
      this.multiSelected.delete(w.id);
      if (this.selectedId === w.id) this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
      this.renderAll();
    });
  }

  _bindDrag(handle, el, w) {
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || w.locked || e.shiftKey) return;
      if (e.target.closest("button, select, input, textarea, .bi-handle")) return;
      if ((this.dashboard.config.canvas || {}).layoutMode === "responsive") return;
      const sx = e.clientX, sy = e.clientY;
      const ox = w.x, oy = w.y;
      let started = false;
      let groupItems = [];
      const canvas = document.getElementById("biCanvas");
      const onMove = (ev) => {
        if (!started) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
          started = true;
          this.snapshot();
          const isGroupDrag = this.multiSelected.size >= 2 && this.multiSelected.has(w.id);
          groupItems = isGroupDrag
            ? this.widgets
                .filter((it) => it.id !== w.id && this.multiSelected.has(it.id) && !it.locked)
                .map((it) => ({ item: it, ox: it.x, oy: it.y, node: canvas?.querySelector(`.bi-widget[data-wid="${it.id}"]`) }))
            : [];
        }
        const rawX = ox + (ev.clientX - sx) / this.zoom;
        const rawY = oy + (ev.clientY - sy) / this.zoom;
        const snapped = this._applySmartSnap(w, rawX, rawY);
        const dx = snapped.x - ox;
        const dy = snapped.y - oy;
        w.x = snapped.x;
        w.y = snapped.y;
        el.style.left = `${w.x}px`;
        el.style.top = `${w.y}px`;
        groupItems.forEach((g) => {
          g.item.x = Math.max(0, Math.round(g.ox + dx));
          g.item.y = Math.max(0, Math.round(g.oy + dy));
          if (g.node) {
            g.node.style.left = `${g.item.x}px`;
            g.node.style.top = `${g.item.y}px`;
          }
        });
      };
      const onUp = () => {
        this._clearSnapLines();
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (started) this.renderInspector();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  _bindResize(handle, el, w, dir) {
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || w.locked) return;
      e.stopPropagation();
      if (this.selectedId !== w.id) {
        this.multiSelected.clear();
        this.selectedId = w.id;
        document.querySelectorAll("#biCanvas .bi-widget").forEach((n) => n.classList.remove("selected", "multi-selected"));
        el.classList.add("selected");
        this.renderLayers();
      }
      this.snapshot();
      const sx = e.clientX, sy = e.clientY;
      const ox = w.x, oy = w.y, ow = w.w, oh = w.h;
      const snap = (v) => Math.round(v / 10) * 10;
      const onMove = (ev) => {
        const dx = (ev.clientX - sx) / this.zoom;
        const dy = (ev.clientY - sy) / this.zoom;
        if (dir.includes("e")) w.w = Math.max(120, snap(ow + dx));
        if (dir.includes("s")) w.h = Math.max(38, snap(oh + dy));
        if (dir.includes("w")) {
          const nw = Math.max(120, snap(ow - dx));
          w.x = Math.max(0, ox + (ow - nw));
          w.w = nw;
        }
        if (dir.includes("n")) {
          const nh = Math.max(38, snap(oh - dy));
          w.y = Math.max(0, oy + (oh - nh));
          w.h = nh;
        }
        el.style.left = `${w.x}px`;
        el.style.top = `${w.y}px`;
        el.style.width = `${w.w}px`;
        el.style.height = `${w.h}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        this.renderCanvas();
        this.renderInspector();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  renderLayers() {
    const box = document.getElementById("biLayerList");
    if (!this.widgets.length) {
      box.innerHTML = `<div style="color:var(--text-tertiary);font-size:12px;">${t("msg.noData")}</div>`;
      return;
    }
    box.innerHTML = this.widgets
      .map(
        (w) => `
      <div class="layer-item ${w.id === this.selectedId || this.multiSelected.has(w.id) ? "active" : ""}" data-wid="${w.id}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:${w.visible === false ? 0.45 : 1};" title="${w.title || w.type}">${w.title || w.type}</span>
        <span class="row-actions">
          <button class="btn btn-xs btn-ghost" data-w-lock="${w.id}" title="Lock">${w.locked ? "🔒" : "○"}</button>
          <button class="btn btn-xs btn-ghost" data-w-top="${w.id}" title="Top">↑</button>
          <button class="btn btn-xs btn-ghost" data-w-del="${w.id}" title="Delete">✕</button>
        </span>
      </div>
    `
      )
      .join("");

    box.querySelectorAll(".layer-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        this.multiSelected.clear();
        this.selectedId = item.dataset.wid;
        this.renderCanvas();
        this.renderLayers();
        this.renderInspector();
      });
    });
    box.querySelectorAll("[data-w-lock]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const w = this.widgets.find((x) => x.id === btn.dataset.wLock);
        if (w) { w.locked = !w.locked; this.renderAll(); }
      });
    });
    box.querySelectorAll("[data-w-top]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const w = this.widgets.find((x) => x.id === btn.dataset.wTop);
        if (!w) return;
        w.zIndex = Math.max(...this.widgets.map((x) => x.zIndex || 1), 1) + 1;
        this.renderCanvas();
      });
    });
    box.querySelectorAll("[data-w-del]").forEach((btn) => {
      btn.addEventListener("click", () => this._deleteWidgetById(btn.dataset.wDel));
    });
  }

  renderInspector() {
    const box = document.getElementById("biPropInspector");
    if (!this.dashboard) { box.innerHTML = ""; return; }

    const canvasCfg = (this.dashboard.config.canvas = this.dashboard.config.canvas || { width: 1280, height: 740, refreshSec: 0 });
    const w = this.selectedWidget;
    if (!w) {
      box.innerHTML = `
        <div class="prop-section">
          <div class="prop-title">${t("bi.canvas")}</div>
          <div class="prop-grid">
            <label>布局模式</label>
            <select class="ctrl-select" id="biCanvasLayout">
              <option value="fixed" ${(canvasCfg.layoutMode || "fixed") !== "responsive" ? "selected" : ""}>固定像素大屏</option>
              <option value="responsive" ${canvasCfg.layoutMode === "responsive" ? "selected" : ""}>流式自适应看板</option>
            </select>
            <label>${t("bi.prop.canvasSize")}</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="biCanvasW" value="${canvasCfg.width}" />
              <input type="number" class="ctrl-input mono" id="biCanvasH" value="${canvasCfg.height}" />
            </div>
            <label>背景色</label>
            <div class="prop-row2">
              <input type="color" class="ctrl-color" id="biCanvasBgColor" value="${canvasCfg.bgColor || "#0F172A"}" style="height:26px;" />
              <button class="btn btn-xs" id="btnBiClearBg">重置</button>
            </div>
            <label>背景图 URL</label>
            <input class="ctrl-input mono" id="biCanvasBgImg" value="${canvasCfg.bgImageUrl || ""}" placeholder="https://..." />
            <label>全局水印</label>
            <input class="ctrl-input" id="biCanvasWm" value="${canvasCfg.watermarkText || ""}" placeholder="Report 内部数据" />
            <label>${t("bi.refreshSec")}</label>
            <select class="ctrl-select" id="biCanvasRefresh">
              ${[0, 5, 10, 30, 60].map((s) => `<option value="${s}" ${(canvasCfg.refreshSec || 0) === s ? "selected" : ""}>${s === 0 ? "OFF" : `${s}s`}</option>`).join("")}
            </select>
            <label>${t("bi.carousel")}</label>
            <select class="ctrl-select" id="biCanvasCarousel">
              ${[0, 10, 20, 30, 60].map((s) => `<option value="${s}" ${(canvasCfg.carouselSec || 0) === s ? "selected" : ""}>${s === 0 ? "OFF" : `${s}s`}</option>`).join("")}
            </select>
          </div>
        </div>
      `;
      document.getElementById("biCanvasLayout")?.addEventListener("change", (e) => { canvasCfg.layoutMode = e.target.value; this.renderCanvas(); });
      document.getElementById("biCanvasW").addEventListener("change", (e) => { canvasCfg.width = Math.max(640, Number(e.target.value) || 1280); this.applyCanvasScale(); });
      document.getElementById("biCanvasH").addEventListener("change", (e) => { canvasCfg.height = Math.max(400, Number(e.target.value) || 740); this.applyCanvasScale(); });
      document.getElementById("biCanvasBgColor").addEventListener("input", (e) => { canvasCfg.bgColor = e.target.value; this.applyCanvasScale(); });
      document.getElementById("btnBiClearBg").addEventListener("click", () => { canvasCfg.bgColor = ""; canvasCfg.bgImageUrl = ""; this.renderCanvas(); this.renderInspector(); });
      document.getElementById("biCanvasBgImg").addEventListener("change", (e) => { canvasCfg.bgImageUrl = e.target.value.trim(); this.applyCanvasScale(); });
      document.getElementById("biCanvasWm").addEventListener("change", (e) => { canvasCfg.watermarkText = e.target.value.trim(); this.renderCanvas(); });
      document.getElementById("biCanvasRefresh").addEventListener("change", (e) => { canvasCfg.refreshSec = Number(e.target.value) || 0; });
      document.getElementById("biCanvasCarousel").addEventListener("change", (e) => { canvasCfg.carouselSec = Number(e.target.value) || 0; });
      return;
    }

    const datasets = this.ctx.getDatasets();
    const dc = (w.dataConfig = w.dataConfig || {});
    const st = (w.style = w.style || {});
    const curDs = datasets.find((d) => d.code === dc.datasetCode);
    const fields = (curDs && curDs.fields) || [];
    const fieldOptions = (selected, allowEmpty = false) =>
      (allowEmpty ? `<option value="">—</option>` : "") +
      fields.map((f) => `<option value="${f}" ${f === selected ? "selected" : ""}>${f}</option>`).join("");

    let dataSection = "";
    if (["title", "marquee"].includes(w.type)) {
      dataSection = `
        <div class="prop-grid">
          <label>${t("bi.prop.title")}</label>
          <input class="ctrl-input" id="biWText" value="${dc.text || w.title || ""}" />
          ${w.type === "title" ? `<label>${t("rpt.fontSize")}</label><input type="number" class="ctrl-input mono" id="biWFontSize" value="${st.fontSize || 18}" />` : ""}
        </div>
      `;
    } else if (w.type === "filter") {
      dataSection = `
        <div class="prop-grid">
          <label>${t("bi.prop.linkParam")}</label>
          <input class="ctrl-input mono" id="biWParamName" value="${dc.paramName || "region"}" />
          <label>Options</label>
          <input class="ctrl-input" id="biWFilterOpts" value="${(dc.options || []).join(",")}" />
        </div>
      `;
    } else if (["image", "iframe"].includes(w.type)) {
      dataSection = `
        <div class="prop-grid">
          <label>URL</label>
          <input class="ctrl-input mono" id="biWUrl" value="${dc.url || ""}" placeholder="https://... 或 /static/..." />
          ${w.type === "image" ? `<label>Fit</label><select class="ctrl-select" id="biWFit"><option value="contain" ${(st.fit || "contain") === "contain" ? "selected" : ""}>Contain</option><option value="cover" ${st.fit === "cover" ? "selected" : ""}>Cover</option></select>` : ""}
        </div>
      `;
    } else if (w.type === "clock") {
      dataSection = `<div style="color:var(--text-secondary);font-size:12px;">Live 1s</div>`;
    } else {
      dataSection = `
        <div class="prop-grid">
          <label>${t("bi.prop.dataset")}</label>
          <select class="ctrl-select" id="biWDs">
            <option value="">—</option>
            ${datasets.map((d) => `<option value="${d.code}" ${d.code === dc.datasetCode ? "selected" : ""}>${d.name}</option>`).join("")}
          </select>
          ${
            ["line", "bar", "pie", "radar", "funnel", "scatter", "wordcloud", "progress", "map", "status"].includes(w.type)
              ? `
            <label>${t("bi.prop.xField")}</label>
            <select class="ctrl-select" id="biWXField">${fieldOptions(dc.xField)}</select>
            <label>${t("bi.prop.yField")}</label>
            <select class="ctrl-select" id="biWYField">${fieldOptions(dc.yField)}</select>
            ${["line", "scatter"].includes(w.type) ? `<label>${t("bi.prop.yField2")}</label><select class="ctrl-select" id="biWYField2">${fieldOptions(dc.yField2, true)}</select>` : ""}
          `
              : ""
          }
          ${
            ["kpi", "gauge", "liquid"].includes(w.type)
              ? `
            <label>${t("bi.prop.valField")}</label>
            <select class="ctrl-select" id="biWValField">${fieldOptions(dc.valueField)}</select>
            <label>${t("bi.prop.agg")}</label>
            <select class="ctrl-select" id="biWAgg">
              ${["sum", "avg", "max", "min", "count"].map((op) => `<option value="${op}" ${(st.agg || "sum") === op ? "selected" : ""}>${op.toUpperCase()}</option>`).join("")}
            </select>
            <label>${t("bi.prop.unit")}</label>
            <input class="ctrl-input" id="biWUnit" value="${st.unit || ""}" />
            ${["gauge", "liquid"].includes(w.type) ? `<label>${t("bi.prop.max")}</label><input type="number" class="ctrl-input mono" id="biWMax" value="${st.max || 100}" />` : ""}
          `
              : ""
          }
          ${
            w.type === "table"
              ? `
            <label>${t("bi.prop.columns")}</label>
            <input class="ctrl-input mono" id="biWCols" value="${(dc.columns || []).join(",")}" />
            <label>${t("bi.prop.autoScroll")}</label>
            <select class="ctrl-select" id="biWAutoScroll">
              <option value="0" ${!st.autoScroll ? "selected" : ""}>OFF</option>
              <option value="1" ${st.autoScroll ? "selected" : ""}>ON</option>
            </select>
          `
              : ""
          }
          ${
            ["bar", "map"].includes(w.type)
              ? `
            <label>${t("bi.prop.linkParam")}</label>
            <input class="ctrl-input mono" id="biWLinkParam" value="${dc.linkParam || ""}" placeholder="region" />
          `
              : ""
          }
          <label>钻取表单</label>
          <select class="ctrl-select" id="biWDrillRpt">
            <option value="">—</option>
            ${(this.ctx.getReports ? this.ctx.getReports() : []).map((r) => `<option value="${r.code}" ${dc.drillReportCode === r.code ? "selected" : ""}>${r.name}</option>`).join("")}
          </select>
          <label>钻取参数</label>
          <input class="ctrl-input mono" id="biWDrillParam" value="${dc.drillParamName || ""}" placeholder="region" />
        </div>
      `;
    }

    box.innerHTML = `
      <div class="prop-section">
        <div class="prop-title">${w.type.toUpperCase()} · ${w.id}</div>
        <div class="prop-grid">
          <label>${t("bi.prop.title")}</label>
          <input class="ctrl-input" id="biWTitle" value="${w.title || ""}" />
          <label>${t("bi.prop.pos")}</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="biWX" value="${w.x}" />
            <input type="number" class="ctrl-input mono" id="biWY" value="${w.y}" />
          </div>
          <label>${t("bi.prop.size")}</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="biWW" value="${w.w}" />
            <input type="number" class="ctrl-input mono" id="biWH" value="${w.h}" />
          </div>
          <label>${t("bi.frame")}</label>
          <select class="ctrl-select" id="biWFrame">
            <option value="" ${st.frame !== "tech" ? "selected" : ""}>Default</option>
            <option value="tech" ${st.frame === "tech" ? "selected" : ""}>Tech Corners</option>
          </select>
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">${t("bi.prop.dataset")}</div>
        ${dataSection}
      </div>
    `;

    const bindVal = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("change", () => fn(el.value)); };
    bindVal("biWTitle", (v) => { w.title = v; this.renderCanvas(); this.renderLayers(); });
    bindVal("biWX", (v) => { w.x = Math.max(0, Number(v) || 0); this.renderCanvas(); });
    bindVal("biWY", (v) => { w.y = Math.max(0, Number(v) || 0); this.renderCanvas(); });
    bindVal("biWW", (v) => { w.w = Math.max(100, Number(v) || 200); this.renderCanvas(); });
    bindVal("biWH", (v) => { w.h = Math.max(38, Number(v) || 120); this.renderCanvas(); });
    bindVal("biWFrame", (v) => { st.frame = v; this.renderCanvas(); });
    bindVal("biWText", (v) => { dc.text = v; w.title = v; this.renderCanvas(); this.renderLayers(); });
    bindVal("biWFontSize", (v) => { st.fontSize = Number(v) || 18; this.renderCanvas(); });
    bindVal("biWParamName", (v) => { dc.paramName = v.trim(); this.renderCanvas(); });
    bindVal("biWFilterOpts", (v) => { dc.options = v.split(",").map((s) => s.trim()); this.renderCanvas(); });
    bindVal("biWUrl", (v) => { dc.url = v.trim(); this.renderCanvas(); });
    bindVal("biWFit", (v) => { st.fit = v; this.renderCanvas(); });
    bindVal("biWLinkParam", (v) => { dc.linkParam = v.trim(); this.renderCanvas(); });
    bindVal("biWDrillRpt", (v) => { dc.drillReportCode = v.trim(); });
    bindVal("biWDrillParam", (v) => { dc.drillParamName = v.trim(); });
    bindVal("biWAutoScroll", (v) => { st.autoScroll = v === "1"; this.renderCanvas(); });

    bindVal("biWDs", async (v) => {
      dc.datasetCode = v;
      const dsObj = datasets.find((d) => d.code === v);
      const fs = (dsObj && dsObj.fields) || [];
      dc.xField = fs[0] || "";
      dc.yField = fs[1] || fs[0] || "";
      dc.valueField = fs[1] || fs[0] || "";
      dc.columns = fs.slice(0, 6);
      await this.refreshData();
    });

    bindVal("biWXField", (v) => { dc.xField = v; this.renderCanvas(); });
    bindVal("biWYField", (v) => { dc.yField = v; this.renderCanvas(); });
    bindVal("biWYField2", (v) => { dc.yField2 = v; this.renderCanvas(); });
    bindVal("biWValField", (v) => { dc.valueField = v; this.renderCanvas(); });
    bindVal("biWAgg", (v) => { st.agg = v; this.renderCanvas(); });
    bindVal("biWUnit", (v) => { st.unit = v; this.renderCanvas(); });
    bindVal("biWMax", (v) => { st.max = Number(v) || 100; this.renderCanvas(); });
    bindVal("biWCols", (v) => { dc.columns = v.split(",").map((s) => s.trim()).filter(Boolean); this.renderCanvas(); });
  }

  exportConfigJson() {
    if (!this.dashboard) return;
    const payload = {
      name: this.dashboard.name,
      code: this.dashboard.code,
      category: this.dashboard.category,
      description: this.dashboard.description,
      config: this.dashboard.config,
    };
    const defaultFilename = `${this.dashboard.code || "dashboard"}.thbi.json`;
    if (this.ctx.onExportTemplate) {
      this.ctx.onExportTemplate({ payload, defaultFilename });
      return;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async save() {
    if (!this.dashboard) return false;
    try {
      const updated = await api.updateDashboard(this.dashboard.id, {
        name: this.dashboard.name,
        code: this.dashboard.code,
        category: this.dashboard.category || "screen",
        description: this.dashboard.description || "",
        config: this.dashboard.config,
      });
      this.dashboard = updated;
      this._captureSavedSnapshot();
      showToast(t("msg.saved"), "ok");
      await this.ctx.onSaved();
      return true;
    } catch (err) {
      showToast(err.message, "danger");
      return false;
    }
  }
}

export { BiDesigner as ScreenDesigner };
