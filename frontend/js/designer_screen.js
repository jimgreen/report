/**
 * Report V2.0 大屏自由拖拽设计器：
 * - 17 种全离线组件库、8 方向缩放手柄、智能磁吸对齐辅助线
 * - Undo/Redo (Ctrl+Z/Y)、组件快速复刻 (Ctrl+D)、方向键微调、锁定/显隐
 * - 组件间点击联动预览、画布定时刷新配置、JSON 导出与只读分享
 */

import {
  api,
  showToast,
  safeWriteClipboardRich,
  safeReadClipboardItems,
  renderEditorSceneControls,
  buildDatasetSelectOptionsHtml,
  buildFieldSelectOptionsHtml,
  runBindingDiagnosticsAndShow,
  bindModalTabs,
  openQuickFormModal,
  openUndoHistoryPopover,
} from "./api.js";
import {
  renderBiWidget,
  openImageTransformModal,
  activateInlineImageEditor,
  dismissInlineImageEditor,
  measureImageUrl,
  computeEffectiveImageBox,
  deriveImageScaleFromBox,
} from "./charts.js";
import { isGeoEngineWidget, getGeoGeomKind } from "./geo_engines.js";
import { DOC_SHAPE_GROUPS, getShapeMeta } from "./doc_shapes.js";
import { getScreenDecorationMeta, renderDecoPaletteHtml, getScreenSkinPreset } from "./screen_skins.js";
import { uploadDataUrlAsAsset } from "./media_assets.js";
import { ScreenRuntime, createScreenSharedState, renderScreenWithContainers, resolveContainerTabs } from "./screen_runtime.js";
import {
  UNIVERSAL_WIDGET_LIBRARY,
  TH_CLIP_BI_TAG,
  CONTAINER_WIDGET_TYPES,
  WIDGET_SIGNALS,
  SLOT_ACTIONS,
  getDefaultWidgetStyle,
  getUniversalWidgetMeta,
  pickDefaultDatasetForWidget,
  renderUniversalWidgetPalette,
  toBiWidget,
} from "./widget_library.js";
import {
  pickSmartDatasetFields,
  TH_CLIP_DOC_TAG,
  TH_CLIP_RPT_TAG,
  encodeThClip,
  decodeThClipFromHtml,
  readCrossTemplateClip,
  wrapCfHtml,
} from "./designer_doc.js";
import { t } from "./i18n.js";

const RESIZE_DIRS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export class ScreenDesigner {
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
    this._canvasOffsetX = 24;
    this._canvasOffsetY = 24;
    this._spaceDown = false;
    this.showRulers = true;
    this.showMinimap = true;
    this.snapEnabled = localStorage.getItem("report_bi_snap") !== "0";
    this.gridStep = Math.max(1, Number(localStorage.getItem("report_bi_grid_step") || 4));
    this.interactiveTestMode = false;
    this._testRuntime = null;
    this._testSharedState = null;
    this.activeDesignDialogId = null; // 设计态当前独占聚焦编辑的弹窗 ID（null = 干净主画布，所有弹窗收起）
    this.styleBrush = null;
    this.mockPreviewMode = false;
    this._carouselTimer = null;
    this._refreshTimers = [];
    this._pendingNarrowToId = null;
    this._layerFilterText = "";
    this._layerTypeFilter = "";
    this._isDraggingWidget = false;
    this._pendingRenderAfterDrag = false;
    this._activeDragCleanup = null;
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

  /** 归一化多页结构与顶层 widgets 引用，确保 pages[activePageIdx].widgets 与 config.widgets 始终指向同一数组 */
  _normalizePagesAndWidgets() {
    if (!this.dashboard || !this.dashboard.config) return;
    const cfg = this.dashboard.config;
    if (!Array.isArray(cfg.pages) || !cfg.pages.length) {
      cfg.pages = [{ name: "主屏", widgets: Array.isArray(cfg.widgets) ? cfg.widgets : [] }];
    }
    if (!Number.isInteger(this.activePageIdx) || this.activePageIdx < 0 || this.activePageIdx >= cfg.pages.length) {
      this.activePageIdx = 0;
    }
    const pg = cfg.pages[this.activePageIdx] || cfg.pages[0];
    if (!Array.isArray(pg.widgets)) pg.widgets = [];
    cfg.widgets = pg.widgets;
  }

  /** 按组件 ID 从当前真相模型 this.widgets 解析最新活对象，防止任意事件闭包误改旧对象引用 */
  _resolveLiveWidget(wOrId) {
    const wid = typeof wOrId === "string" ? wOrId : wOrId?.id;
    if (!wid) return typeof wOrId === "object" ? wOrId : null;
    return this.widgets.find((it) => it.id === wid) || (typeof wOrId === "object" ? wOrId : null);
  }

  /** 构造去重后的规范配置（去掉与 pages 重复的顶层 widgets 副本，用于草稿存档与脏检查，含图体积立减 50%） */
  getDraftConfig() {
    if (!this.dashboard || !this.dashboard.config) return null;
    this._normalizePagesAndWidgets();
    const { widgets: _dupWidgets, ...rest } = this.dashboard.config;
    return rest;
  }

  /** 构造轻量化数据拉取配置（剥离图片 data:image/ Base64，避免每次数据集查询携带数 MB 图片载荷） */
  _buildLightConfigForDataFetch() {
    if (!this.dashboard || !this.dashboard.config) return null;
    const stripList = (arr) =>
      Array.isArray(arr)
        ? arr.map((w) => {
            if (!w || w.type !== "image") return w;
            const dcUrl = String(w.dataConfig?.url || "");
            const stUrl = String(w.style?.url || "");
            if (!dcUrl.startsWith("data:image/") && !stUrl.startsWith("data:image/")) return w;
            return {
              ...w,
              dataConfig: dcUrl.startsWith("data:image/") ? { ...(w.dataConfig || {}), url: "" } : w.dataConfig,
              style: stUrl.startsWith("data:image/") ? { ...(w.style || {}), url: "" } : w.style,
            };
          })
        : arr;
    const cfg = this.dashboard.config;
    return {
      ...cfg,
      widgets: stripList(cfg.widgets),
      ...(Array.isArray(cfg.pages) ? { pages: cfg.pages.map((p) => ({ ...p, widgets: stripList(p.widgets) })) } : {}),
    };
  }

  snapshot(label = "编辑大屏") {
    if (!this.dashboard || !this.dashboard.config) return;
    this.undoStack.push({
      state: JSON.stringify(this.getDraftConfig()),
      label: String(label || "编辑大屏"),
      ts: new Date().toLocaleTimeString().slice(0, 8),
    });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
  }

  _pruneSelectionAfterConfigRestore() {
    const validIds = new Set((this.widgets || []).map((w) => w.id));
    if (this.selectedId && !validIds.has(this.selectedId)) {
      this.selectedId = this.widgets[0]?.id || null;
    }
    [...this.multiSelected].forEach((id) => {
      if (!validIds.has(id)) this.multiSelected.delete(id);
    });
  }

  undo(steps = 1) {
    if (!this.undoStack.length || !this.dashboard) return;
    if (this.interactiveTestMode) this.disposeTestRuntime();
    const n = Math.max(1, Math.min(Number(steps) || 1, this.undoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.undoStack.pop();
      const lbl = typeof item === "string" ? "撤销" : (item?.label || "撤销");
      this.redoStack.push({
        state: rawState ?? JSON.stringify(this.getDraftConfig()),
        label: lbl,
        ts: new Date().toLocaleTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.dashboard.config = JSON.parse(rawState);
    this._normalizePagesAndWidgets();
    this._pruneSelectionAfterConfigRestore();
    this.renderAll();
    if (n > 1) showToast(`已连续撤销 ${n} 步`, "info");
  }

  redo(steps = 1) {
    if (!this.redoStack.length || !this.dashboard) return;
    if (this.interactiveTestMode) this.disposeTestRuntime();
    const n = Math.max(1, Math.min(Number(steps) || 1, this.redoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.redoStack.pop();
      const lbl = typeof item === "string" ? "重做" : (item?.label || "重做");
      this.undoStack.push({
        state: rawState ?? JSON.stringify(this.getDraftConfig()),
        label: lbl,
        ts: new Date().toLocaleTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.dashboard.config = JSON.parse(rawState);
    this._normalizePagesAndWidgets();
    this._pruneSelectionAfterConfigRestore();
    this.renderAll();
    if (n > 1) showToast(`已连续重做 ${n} 步`, "info");
  }

  selectAllWidgets() {
    if (!this.dashboard) return;
    const vis = this.widgets.filter((w) => w.visible !== false);
    this.multiSelected.clear();
    vis.forEach((w) => this.multiSelected.add(w.id));
    this.selectedId = vis.length ? vis[vis.length - 1].id : null;
    this._syncSelectionVisuals();
    this.renderLayers();
    this.renderInspector();
    if (vis.length) showToast(`已全选当前大屏全部 ${vis.length} 个元素`, "info");
  }

  /** 检查 nodeId 是否为 ancestorId 的后代（防止右键移入容器造成循环嵌套死循环） */
  _isDescendantOf(nodeId, ancestorId) {
    if (!nodeId || !ancestorId || nodeId === ancestorId) return false;
    let cur = this.widgets.find((x) => x.id === nodeId)?.parentId;
    let guard = 0;
    while (cur && guard++ < 32) {
      if (cur === ancestorId) return true;
      cur = this.widgets.find((x) => x.id === cur)?.parentId;
    }
    return false;
  }

  /** DFS 静态检测大屏信号-槽有向图环路，提前预警避免运行态级联熔断 */
  _detectInteractionCycles() {
    const ixList = (this.dashboard?.config?.interactions || []).filter((r) => r && r.enabled !== false && r.sourceId && r.targetId);
    const adj = new Map();
    ixList.forEach((r) => {
      if (!adj.has(r.sourceId)) adj.set(r.sourceId, []);
      adj.get(r.sourceId).push(r.targetId);
    });
    const state = new Map(); // 0=未访, 1=栈中, 2=完成
    const path = [];
    const cycles = [];
    const dfs = (u) => {
      state.set(u, 1);
      path.push(u);
      for (const v of adj.get(u) || []) {
        const st = state.get(v) || 0;
        if (st === 1) {
          const idx = path.indexOf(v);
          if (idx >= 0) cycles.push([...path.slice(idx), v]);
        } else if (st === 0) {
          dfs(v);
        }
      }
      path.pop();
      state.set(u, 2);
    };
    for (const k of adj.keys()) {
      if (!state.get(k)) dfs(k);
    }
    return cycles;
  }

  /** 递归收集给定 ID 集合及其内部容器挂载的所有后代子组件 ID */
  _collectWithDescendants(rootIds) {
    const out = new Set(Array.isArray(rootIds) ? rootIds : [...(rootIds || [])]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const w of this.widgets) {
        if (w.parentId && out.has(w.parentId) && !out.has(w.id)) {
          out.add(w.id);
          changed = true;
        }
      }
    }
    return out;
  }

  /** 统一获取 Qt 容器当前激活的页签 / 分区 key（杜绝 "default" 错配导致子组件隐藏） */
  _getContainerActiveTab(cw) {
    if (!cw) return "default";
    if (cw.type === "ctrl_splitter") return "pane_a";
    if (cw.type === "ctrl_tab_container" || cw.type === "ctrl_stack_container" || cw.type === "ctrl_toolbox" || cw.type === "ctrl_wizard") {
      const tabs = resolveContainerTabs(cw, this.datasetsMap);
      const act = cw.style?.activeTab;
      if (act && tabs.some((tb) => tb.key === act)) return act;
      return tabs[0]?.key || "tab_1";
    }
    return "default";
  }

  /** 将组件尺寸与相对坐标自适应钳制到目标容器内部可用区，防止越界裁切 */
  _fitWidgetIntoContainer(w, containerWidget, bodyEl = null, relX = null, relY = null) {
    if (!w || !containerWidget) return;
    if (containerWidget.type === "ctrl_layout_box") {
      w.x = 0;
      w.y = 0;
      return;
    }
    const z = this.zoom || 1;
    let availW = bodyEl ? Math.round(bodyEl.getBoundingClientRect().width / z) : 0;
    let availH = bodyEl ? Math.round(bodyEl.getBoundingClientRect().height / z) : 0;
    if (!availW || availW < 40) availW = Math.max(160, Number(containerWidget.w || 520) - 8);
    if (!availH || availH < 40) availH = Math.max(120, Number(containerWidget.h || 320) - 36);
    const pad = 8;
    const maxW = Math.max(120, availW - pad * 2);
    const maxH = Math.max(44, availH - pad * 2);
    if (Number(w.w || 320) > maxW) w.w = maxW;
    if (Number(w.h || 200) > maxH) w.h = maxH;
    const rawX = relX != null && Number.isFinite(relX) ? relX : pad;
    const rawY = relY != null && Number.isFinite(relY) ? relY : pad;
    w.x = Math.max(pad, Math.min(Math.max(pad, availW - Number(w.w || 120) - pad), Math.round(rawX)));
    w.y = Math.max(pad, Math.min(Math.max(pad, availH - Number(w.h || 44) - pad), Math.round(rawY)));
  }

  /** 清除画布上所有容器拖拽插入指示线与幽灵落点框 */
  _clearContainerDropHint() {
    document.querySelectorAll("#biCanvas .qct-drop-indicator, #biCanvas .qct-drop-ghost").forEach((n) => n.remove());
    document.querySelectorAll("#biCanvas .is-drop-container-hover").forEach((n) => n.classList.remove("is-drop-container-hover"));
  }

  /** 按指针在容器内的相对位置计算拟插入顺序（弹性布局）或精准落点幽灵框（自由/分割容器） */
  _calcContainerDropPlacement(hit, clientX, clientY, draggingW = null, incomingMeta = null) {
    if (!hit || !hit.containerWidget || !hit.bodyEl) return null;
    const cw = hit.containerWidget;
    const bodyEl = hit.bodyEl;
    const bRect = bodyEl.getBoundingClientRect();
    const z = this.zoom || 1;
    const bodyW = Math.max(60, Math.round(bRect.width / z));
    const bodyH = Math.max(40, Math.round(bRect.height / z));

    if (cw.type === "ctrl_layout_box") {
      const dir = cw.style?.direction || "row";
      const kidNodes = [...bodyEl.querySelectorAll(":scope > .bi-widget[data-wid]")].filter(
        (n) => !draggingW || n.dataset.wid !== draggingW.id
      );
      if (!kidNodes.length) {
        return {
          mode: "layout",
          isEmpty: true,
          insertIndex: 0,
          x: 8,
          y: 8,
          w: Math.max(80, bodyW - 16),
          h: Math.max(40, bodyH - 16),
          label: `松手插入「${cw.title || "弹性布局"}」#1`,
        };
      }
      const rects = kidNodes.map((n, idx) => {
        const r = n.getBoundingClientRect();
        return {
          idx,
          left: (r.left - bRect.left) / z,
          right: (r.right - bRect.left) / z,
          top: (r.top - bRect.top) / z,
          bottom: (r.bottom - bRect.top) / z,
          cx: (r.left + r.right) / 2,
          cy: (r.top + r.bottom) / 2,
        };
      });
      let insertIndex = rects.length;
      if (dir === "column") {
        for (let i = 0; i < rects.length; i++) {
          if (clientY < rects[i].cy) { insertIndex = i; break; }
        }
        const yPos = insertIndex === 0
          ? Math.max(4, rects[0].top - 3)
          : insertIndex >= rects.length
          ? Math.min(bodyH - 4, rects[rects.length - 1].bottom + 3)
          : (rects[insertIndex - 1].bottom + rects[insertIndex].top) / 2;
        return {
          mode: "layout",
          orient: "h",
          insertIndex,
          x: 6,
          y: Math.round(yPos),
          len: Math.max(40, bodyW - 12),
          label: `插入位置 #${insertIndex + 1}`,
        };
      }
      if (dir === "grid") {
        // 先按行中线归组，再按列中线判断插入点
        let chosen = rects.length;
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          const sameRow = Math.abs(clientY - r.cy) <= Math.max(24, (r.bottom - r.top) * 0.55);
          if (clientY < r.cy - Math.max(24, (r.bottom - r.top) * 0.55)) { chosen = i; break; }
          if (sameRow && clientX < r.cx) { chosen = i; break; }
        }
        insertIndex = chosen;
        const ref = rects[Math.min(insertIndex, rects.length - 1)];
        const isAfter = insertIndex >= rects.length;
        const xPos = isAfter ? Math.min(bodyW - 4, ref.right + 3) : Math.max(4, ref.left - 3);
        return {
          mode: "layout",
          orient: "v",
          insertIndex,
          x: Math.round(xPos),
          y: Math.round(ref.top),
          len: Math.max(28, Math.round(ref.bottom - ref.top)),
          label: `插入位置 #${insertIndex + 1}`,
        };
      }
      // 默认 row 横向弹性布局
      for (let i = 0; i < rects.length; i++) {
        if (clientX < rects[i].cx) { insertIndex = i; break; }
      }
      const xPos = insertIndex === 0
        ? Math.max(4, rects[0].left - 3)
        : insertIndex >= rects.length
        ? Math.min(bodyW - 4, rects[rects.length - 1].right + 3)
        : (rects[insertIndex - 1].right + rects[insertIndex].left) / 2;
      return {
        mode: "layout",
        orient: "v",
        insertIndex,
        x: Math.round(xPos),
        y: 6,
        len: Math.max(40, bodyH - 12),
        label: `插入位置 #${insertIndex + 1}`,
      };
    }

    // 自由坐标容器 / 分割容器：按指针落点计算钳制后的幽灵预览框
    const pad = 8;
    const rawW = Number(draggingW?.w || incomingMeta?.w || 320);
    const rawH = Number(draggingW?.h || incomingMeta?.h || 200);
    const maxW = Math.max(120, bodyW - pad * 2);
    const maxH = Math.max(44, bodyH - pad * 2);
    const fitW = Math.min(rawW, maxW);
    const fitH = Math.min(rawH, maxH);
    const relX = (clientX - bRect.left) / z - fitW / 2;
    const relY = (clientY - bRect.top) / z - fitH / 2;
    const x = Math.max(pad, Math.min(Math.max(pad, bodyW - fitW - pad), Math.round(relX)));
    const y = Math.max(pad, Math.min(Math.max(pad, bodyH - fitH - pad), Math.round(relY)));
    let tabLabel = "";
    if (cw.type === "ctrl_splitter") tabLabel = hit.tabKey === "pane_b" ? "分区 B" : "分区 A";
    else if (cw.type === "ctrl_tab_container" || cw.type === "ctrl_stack_container") {
      const tb = resolveContainerTabs(cw, this.datasetsMap).find((it) => it.key === hit.tabKey);
      tabLabel = tb?.label || hit.tabKey || "";
    }
    return {
      mode: "ghost",
      x,
      y,
      w: fitW,
      h: fitH,
      label: `${tabLabel ? `${tabLabel} · ` : ""}X:${x} Y:${y}`,
    };
  }

  /** 在目标容器内渲染发光插入指示线或虚线幽灵落点框 */
  _renderContainerDropHint(hit, placement) {
    this._clearContainerDropHint();
    if (!hit || !hit.bodyEl || !placement) return;
    if (hit.containerEl) hit.containerEl.classList.add("is-drop-container-hover");
    if (hit.bodyEl !== hit.containerEl) hit.bodyEl.classList.add("is-drop-container-hover");
    if (placement.mode === "layout" && !placement.isEmpty) {
      const ln = document.createElement("div");
      ln.className = `qct-drop-indicator ${placement.orient === "h" ? "is-h" : "is-v"}`;
      ln.style.left = `${placement.x}px`;
      ln.style.top = `${placement.y}px`;
      if (placement.orient === "h") ln.style.width = `${placement.len}px`;
      else ln.style.height = `${placement.len}px`;
      ln.innerHTML = `<span class="qct-drop-pill">${placement.label || "插入此处"}</span>`;
      hit.bodyEl.appendChild(ln);
    } else {
      const ghost = document.createElement("div");
      ghost.className = "qct-drop-ghost";
      ghost.style.left = `${placement.x}px`;
      ghost.style.top = `${placement.y}px`;
      ghost.style.width = `${placement.w}px`;
      ghost.style.height = `${placement.h}px`;
      ghost.innerHTML = `<span class="qct-drop-ghost-label">${placement.label || "松手插入此处"}</span>`;
      hit.bodyEl.appendChild(ghost);
    }
  }

  /** 按目标序号重排弹性布局容器内所有子组件的 layoutOrder */
  _applyLayoutBoxInsertOrder(containerId, widgetId, insertIndex) {
    const others = this.widgets
      .filter((x) => x.parentId === containerId && x.id !== widgetId && x.visible !== false)
      .sort((a, b) => {
        const oa = Number.isFinite(Number(a.layoutOrder)) ? Number(a.layoutOrder) : 999999;
        const ob = Number.isFinite(Number(b.layoutOrder)) ? Number(b.layoutOrder) : 999999;
        return oa - ob;
      });
    const target = this.widgets.find((x) => x.id === widgetId);
    if (!target) return;
    const idx = Math.max(0, Math.min(others.length, Number.isFinite(insertIndex) ? insertIndex : others.length));
    others.splice(idx, 0, target);
    others.forEach((item, i) => { item.layoutOrder = i; });
  }

  /** 实时同步顶栏「组合」「取消组合」按钮的高亮与禁用状态 */
  _syncGroupToolbarButtons() {
    const btnGrp = document.getElementById("btnBiGroup");
    const btnUngrp = document.getElementById("btnBiUngroup");
    if (!btnGrp && !btnUngrp) return;
    const ids = new Set(this.multiSelected);
    if (this.selectedId) ids.add(this.selectedId);
    const list = this.widgets.filter((w) => ids.has(w.id));
    const hasGrouped = list.some((w) => Boolean(w.groupId));
    const commonParent = list.length ? (list[0].parentId || "") : "";
    const sameParent = list.length >= 2 && list.every((w) => (w.parentId || "") === commonParent);
    const allSameGroup = list.length >= 2 && Boolean(list[0].groupId) && list.every((w) => w.groupId === list[0].groupId);
    if (btnGrp) {
      const canGroup = sameParent && !allSameGroup;
      btnGrp.classList.toggle("btn-primary", canGroup);
      btnGrp.disabled = !canGroup;
    }
    if (btnUngrp) {
      btnUngrp.classList.toggle("btn-primary", hasGrouped);
      btnUngrp.disabled = !hasGrouped;
    }
    const mBar = document.getElementById("biMultiAlignBar");
    if (mBar) {
      mBar.classList.toggle("open", ids.size >= 2);
      const lbl = document.getElementById("biMultiSelCount");
      if (lbl && ids.size >= 2) lbl.textContent = `已选 ${ids.size} 项`;
    }
  }

  /** 批量删除指定组件及其所有容器后代，并清理失效的信号-槽联动规则 */
  _deleteWidgetsByIds(rootIds, skipConfirm = false) {
    const rawSet = new Set(Array.isArray(rootIds) ? rootIds : [...(rootIds || [])]);
    if (!rawSet.size) return;
    const allSet = this._collectWithDescendants(rawSet);
    const lockedInside = this.widgets.filter((w) => allSet.has(w.id) && w.locked);
    if (lockedInside.length && lockedInside.some((w) => w.parentId && allSet.has(w.parentId))) {
      showToast(`容器内包含 ${lockedInside.length} 个已锁定子组件，请先解锁后再删除容器`, "warn");
      return;
    }
    const removable = new Set(this.widgets.filter((w) => allSet.has(w.id) && !w.locked).map((w) => w.id));
    if (!removable.size) {
      showToast("选中组件已锁定，无法删除", "info");
      return;
    }
    const doDelete = () => {
      this.snapshot(`删除 ${removable.size} 个组件`);
      const pg = this.pages[this.activePageIdx];
      const nextList = this.widgets.filter((w) => !removable.has(w.id));
      if (pg) {
        pg.widgets = nextList;
        this.dashboard.config.widgets = pg.widgets;
      } else {
        this.dashboard.config.widgets = nextList;
      }
      if (Array.isArray(this.dashboard?.config?.interactions)) {
        this.dashboard.config.interactions = this.dashboard.config.interactions.filter(
          (ix) => !removable.has(ix.sourceId) && !removable.has(ix.targetId)
        );
      }
      removable.forEach((id) => this.multiSelected.delete(id));
      if (removable.has(this.selectedId)) this.selectedId = (nextList[0] && nextList[0].id) || null;
      this.renderAll();
    };
    if (skipConfirm) {
      doDelete();
      return;
    }
    const rootList = this.widgets.filter((w) => rawSet.has(w.id));
    const descCount = removable.size - rootList.filter((w) => removable.has(w.id)).length;
    const baseName = rootList.length === 1 ? (rootList[0].title || rootList[0].id) : `${rootList.length} 个选中组件`;
    const msg = descCount > 0
      ? `确定删除「${baseName}」吗？（将同时级联删除容器内的 ${descCount} 个子组件）`
      : t("modal.deleteTarget", { name: baseName });
    this.ctx.confirmDanger(t("modal.confirmDelete"), msg, doDelete);
  }

  duplicateSelected() {
    const ids = new Set();
    if (this.multiSelected.size) this.multiSelected.forEach((id) => ids.add(id));
    if (this.selectedId) ids.add(this.selectedId);
    const allIds = this._collectWithDescendants(ids);
    const list = this.widgets.filter((w) => allIds.has(w.id));
    if (!list.length) return;
    this.snapshot("复刻选中组件");
    let maxZ = Math.max(...this.widgets.map((x) => x.zIndex || 1), 1);
    const idMap = new Map();
    const grpMap = new Map();
    const ts = Date.now().toString(36);
    list.forEach((w, i) => {
      idMap.set(w.id, `w_${ts}_${i}_${Math.random().toString(36).slice(2, 4)}`);
      if (w.groupId && !grpMap.has(w.groupId)) grpMap.set(w.groupId, `grp_${ts}_${i}`);
    });
    const usedObjNames = new Set(this.widgets.map((x) => x.objectName).filter(Boolean));
    const allocObjName = (base) => {
      if (!base) return undefined;
      let idx = 2;
      let cand = `${base}_${idx}`;
      while (usedObjNames.has(cand)) { idx += 1; cand = `${base}_${idx}`; }
      usedObjNames.add(cand);
      return cand;
    };
    const newTopIds = [];
    list.forEach((w) => {
      const copy = JSON.parse(JSON.stringify(w));
      copy.id = idMap.get(w.id);
      if (copy.objectName) copy.objectName = allocObjName(copy.objectName);
      if (copy.parentId && idMap.has(copy.parentId)) {
        copy.parentId = idMap.get(copy.parentId);
      } else {
        copy.x = (copy.x || 0) + 20;
        copy.y = (copy.y || 0) + 20;
        newTopIds.push(copy.id);
      }
      if (copy.groupId && grpMap.has(copy.groupId)) copy.groupId = grpMap.get(copy.groupId);
      copy.zIndex = ++maxZ;
      this.widgets.push(copy);
    });
    // 随带并重映射内部信号-槽连线（源和目标均在复刻集合中）
    if (Array.isArray(this.dashboard?.config?.interactions)) {
      const clonedIx = [];
      this.dashboard.config.interactions.forEach((ix, idx) => {
        if (ix && idMap.has(ix.sourceId) && idMap.has(ix.targetId)) {
          const nIx = JSON.parse(JSON.stringify(ix));
          nIx.id = `ix_${ts}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
          nIx.sourceId = idMap.get(ix.sourceId);
          nIx.targetId = idMap.get(ix.targetId);
          clonedIx.push(nIx);
        }
      });
      if (clonedIx.length) this.dashboard.config.interactions.push(...clonedIx);
    }
    this.multiSelected.clear();
    if (newTopIds.length > 1) newTopIds.forEach((id) => this.multiSelected.add(id));
    this.selectedId = newTopIds[newTopIds.length - 1] || list[0].id;
    this.renderAll();
  }

  init() {
    if (this._bound) return;
    this._bound = true;

    document.getElementById("biZoomSelect").addEventListener("change", (e) => {
      const val = e.target.value;
      if (val === "fit") {
        this.zoomMode = "fit";
        this.applyCanvasScale({ resetScroll: true });
      } else {
        this.setZoom(Number(val) || 1, { mode: val, resetScroll: true });
      }
    });
    let _resizeTimer = 0;
    window.addEventListener("resize", () => {
      clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(() => {
        if (this.zoomMode === "fit" && this.dashboard) this.applyCanvasScale({ recalcFit: true });
      }, 120);
    });

    // 画布鼠标滚轮以光标为中心缩放 + 原生滚动条驱动标尺/小地图同步 + 空白处套索框选
    const stageWrap = document.getElementById("biStageWrap");
    if (stageWrap) {
      let scrollRaf = 0;
      stageWrap.addEventListener("scroll", () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          this._renderBiRulers();
          this._updateMinimapViewport();
        });
      }, { passive: true });

      stageWrap.addEventListener("wheel", (e) => {
        if (!this.dashboard) return;
        const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
        if (c.layoutMode === "responsive") return;
        // Qt / 现代画布习惯：仅 Ctrl/Meta + 滚轮执行画布缩放，普通滚轮保持自然视口滚动
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const canvas = document.getElementById("biCanvas");
        if (!canvas) return;
        const sRect = stageWrap.getBoundingClientRect();
        const cRect = canvas.getBoundingClientRect();
        const cursorX = e.clientX - sRect.left;
        const cursorY = e.clientY - sRect.top;
        const oldZoom = this.zoom || 0.6;
        const cx = (e.clientX - cRect.left) / oldZoom;
        const cy = (e.clientY - cRect.top) / oldZoom;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextZoom = Math.max(0.25, Math.min(2.5, Number((oldZoom * factor).toFixed(3))));
        if (Math.abs(nextZoom - oldZoom) < 0.001) return;
        this.setZoom(nextZoom, { mode: "custom", resetScroll: false });
        stageWrap.scrollLeft = Math.max(0, Math.round(this._canvasOffsetX + cx * this.zoom - cursorX));
        stageWrap.scrollTop = Math.max(0, Math.round(this._canvasOffsetY + cy * this.zoom - cursorY));
        this._renderBiRulers();
        this._updateMinimapViewport();
      }, { passive: false });

      stageWrap.addEventListener("mousedown", (e) => {
        if (e.target.closest(".bi-ruler-h, .bi-ruler-v, .bi-ruler-corner, .bi-user-guide, .bi-minimap")) return;
        const isBlank =
          e.target.id === "biStageWrap" ||
          e.target.id === "biCanvasSpacer" ||
          e.target.id === "biCanvas" ||
          e.target.classList?.contains("bi-watermark-layer");
        // 画布空白处：鼠标右键按住拖动平移视口（一直拖到边缘）；原地短击照常弹画布右键菜单
        if (e.button === 2 && isBlank) {
          const sx = e.clientX;
          const sy = e.clientY;
          const origSL = stageWrap.scrollLeft;
          const origST = stageWrap.scrollTop;
          let panned = false;
          const onMove = (ev) => {
            const dx = ev.clientX - sx;
            const dy = ev.clientY - sy;
            if (!panned && Math.hypot(dx, dy) < 4) return;
            if (!panned) {
              panned = true;
              stageWrap.classList.add("is-panning");
            }
            const maxSL = Math.max(0, stageWrap.scrollWidth - stageWrap.clientWidth);
            const maxST = Math.max(0, stageWrap.scrollHeight - stageWrap.clientHeight);
            stageWrap.scrollLeft = Math.max(0, Math.min(maxSL, origSL - dx));
            stageWrap.scrollTop = Math.max(0, Math.min(maxST, origST - dy));
            this._renderBiRulers();
            this._updateMinimapViewport();
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            stageWrap.classList.remove("is-panning");
            if (panned) {
              this._suppressNextStageCtxMenu = true;
              setTimeout(() => { this._suppressNextStageCtxMenu = false; }, 300);
            }
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
          return;
        }
        if (e.button === 1 || (e.button === 0 && (this._spaceDown || stageWrap.classList.contains("is-pan-mode")))) {
          e.preventDefault();
          const startX = e.clientX, startY = e.clientY;
          const origSL = stageWrap.scrollLeft, origST = stageWrap.scrollTop;
          stageWrap.style.cursor = "grabbing";
          const onPanMove = (mv) => {
            stageWrap.scrollLeft = Math.max(0, origSL - (mv.clientX - startX));
            stageWrap.scrollTop = Math.max(0, origST - (mv.clientY - startY));
            this._renderBiRulers();
            this._updateMinimapViewport();
          };
          const onPanUp = () => {
            stageWrap.style.cursor = "";
            window.removeEventListener("mousemove", onPanMove);
            window.removeEventListener("mouseup", onPanUp);
            window.removeEventListener("blur", onPanUp);
          };
          window.addEventListener("mousemove", onPanMove);
          window.addEventListener("mouseup", onPanUp);
          window.addEventListener("blur", onPanUp);
          return;
        }
        if (e.button === 0 && isBlank) {
          e.preventDefault();
          const stageRect = stageWrap.getBoundingClientRect();
          const sx = e.clientX - stageRect.left + stageWrap.scrollLeft;
          const sy = e.clientY - stageRect.top + stageWrap.scrollTop;
          let moved = false;
          let boxEl = null;
          const onMove = (ev) => {
            const cx = ev.clientX - stageRect.left + stageWrap.scrollLeft;
            const cy = ev.clientY - stageRect.top + stageWrap.scrollTop;
            if (!moved && Math.hypot(cx - sx, cy - sy) < 4) return;
            moved = true;
            if (!boxEl) {
              boxEl = document.createElement("div");
              boxEl.className = "bi-marquee-box";
              stageWrap.appendChild(boxEl);
            }
            const l = Math.min(sx, cx), tTop = Math.min(sy, cy);
            const bw = Math.abs(cx - sx), bh = Math.abs(cy - sy);
            boxEl.style.left = `${l}px`;
            boxEl.style.top = `${tTop}px`;
            boxEl.style.width = `${bw}px`;
            boxEl.style.height = `${bh}px`;
          };
          const onUp = (ev) => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (boxEl) {
              const bx = boxEl.getBoundingClientRect();
              boxEl.remove();
              const rawHits = [];
              document.querySelectorAll("#biCanvas .bi-widget[data-wid]").forEach((node) => {
                if (node.style.display === "none") return;
                const r = node.getBoundingClientRect();
                if (!r.width && !r.height) return;
                const hit = !(r.right < bx.left || r.left > bx.right || r.bottom < bx.top || r.top > bx.bottom);
                if (hit) rawHits.push(node.dataset.wid);
              });
              // 父子嵌套去重：若某容器已在命中列表中，剔除其全部后代子组件（避免重复选中与局部坐标混算）
              const rawSet = new Set(rawHits);
              const hits = rawHits.filter((id) => {
                let p = this.widgets.find((x) => x.id === id)?.parentId;
                while (p) {
                  if (rawSet.has(p)) return false;
                  p = this.widgets.find((x) => x.id === p)?.parentId;
                }
                return true;
              });
              if (!ev.shiftKey) this.multiSelected.clear();
              hits.forEach((id) => {
                this.multiSelected.add(id);
                const wObj = this.widgets.find((x) => x.id === id);
                if (wObj?.groupId) {
                  this.widgets.filter((x) => x.groupId === wObj.groupId).forEach((m) => this.multiSelected.add(m.id));
                }
              });
              if (this.multiSelected.size <= 1) this.multiSelected.clear();
              this.selectedId = hits[0] || null;
              this._syncSelectionVisuals();
              this.renderLayers();
              this.renderInspector();
            } else {
              this.selectedId = null;
              this.multiSelected.clear();
              this._syncSelectionVisuals();
              this.renderLayers();
              this.renderInspector();
            }
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        }
      });
    }

    window.addEventListener("keydown", (e) => {
      const activeScreen = document.getElementById("view-screenDesigner")?.classList.contains("active");
      const hasOpenModal = Boolean(document.querySelector(".modal-backdrop.open, .modal-mask.open, .modal-overlay.open, .cmd-palette-backdrop"));
      if (e.code === "Space" && activeScreen && !hasOpenModal && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
        e.preventDefault();
        this._spaceDown = true;
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") this._spaceDown = false;
      if (e.key === "Alt") this._clearAltMeasureOverlay();
    });
    window.addEventListener("blur", () => {
      this._spaceDown = false;
      this._clearAltMeasureOverlay();
    });
    const biCanvasEl = document.getElementById("biCanvas");
    if (biCanvasEl) {
      biCanvasEl.addEventListener("mousemove", (e) => {
        if (!e.altKey || e.buttons !== 0 || this.interactiveTestMode || !this.selectedWidget) {
          if (this._altMeasureActive) this._clearAltMeasureOverlay();
          return;
        }
        this._updateAltHoverMeasure(e);
      });
      biCanvasEl.addEventListener("mouseleave", () => this._clearAltMeasureOverlay());
    }

    document.getElementById("btnBiUndo").addEventListener("click", () => this.undo());
    document.getElementById("btnBiRedo").addEventListener("click", () => this.redo());
    document.getElementById("btnBiUndoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.undoStack, "undo", (k) => this.undo(k));
    });
    document.getElementById("btnBiRedoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.redoStack, "redo", (k) => this.redo(k));
    });
    document.getElementById("btnBiDup").addEventListener("click", () => this.duplicateSelected());
    document.getElementById("biAlignSelect").addEventListener("change", (e) => {
      if (e.target.value) this.alignSelected(e.target.value);
      e.target.value = "";
    });
    document.getElementById("biSkeletonSelect").addEventListener("change", (e) => {
      if (e.target.value) this.applySkeleton(e.target.value);
      e.target.value = "";
    });
    document.getElementById("biThemePresetSelect")?.addEventListener("change", (e) => {
      if (e.target.value) this.applyThemePreset(e.target.value);
      e.target.value = "";
    });
    document.getElementById("btnBiGroup")?.addEventListener("click", () => this.groupSelected());
    document.getElementById("btnBiUngroup")?.addEventListener("click", () => this.ungroupSelected());
    document.getElementById("biMultiAlignBar")?.addEventListener("click", (e) => {
      const mAl = e.target.closest("[data-bi-malign]");
      if (mAl) { this.alignSelected(mAl.dataset.biMalign); return; }
      const mLay = e.target.closest("[data-bi-mlayout]");
      if (mLay) { this.wrapSelectionInLayout(mLay.dataset.biMlayout); return; }
      const mAct = e.target.closest("[data-bi-mact]");
      if (mAct) {
        if (mAct.dataset.biMact === "group") this.groupSelected();
        else if (mAct.dataset.biMact === "snippet") this._saveSelectionAsSnippet();
        else if (mAct.dataset.biMact === "fixed_gap") this.openFixedGapModal();
        else if (mAct.dataset.biMact === "snap_grid") {
          const n = this.snapSelectionToGrid();
          if (n > 0) showToast(`已将 ${n} 个组件对齐至 ${this.gridStep || 8}px 网格`, "ok");
        }
        else if (mAct.dataset.biMact === "center_canvas_h") this.centerSelectionOnCanvas("h");
        else if (mAct.dataset.biMact === "center_canvas_v") this.centerSelectionOnCanvas("v");
        else if (mAct.dataset.biMact === "flip_h") this.flipSelectionLayout("h");
        else if (mAct.dataset.biMact === "flip_v") this.flipSelectionLayout("v");
        else if (mAct.dataset.biMact === "swap_two") this.swapSelectedWidgets();
        else if (mAct.dataset.biMact === "form_layout") this.arrangeAsFormLayout();
        else if (mAct.dataset.biMact === "sync_style") this.syncStyleFromPrimary();
        else if (mAct.dataset.biMact === "grid_arrange") this.openGridArrangeModal();
        else if (mAct.dataset.biMact === "wrap_dialog") this.openWrapDialogModal();
        else if (mAct.dataset.biMact === "fill_canvas_w") this.stretchSelectionToCanvasWidth();
        else if (mAct.dataset.biMact === "bulk_table") this.openBulkPropertyTableModal(true);
        else if (mAct.dataset.biMact === "copy_to_page") this.openTransferToPageModal("copy");
        else if (mAct.dataset.biMact === "move_to_page") this.openTransferToPageModal("move");
        else if (mAct.dataset.biMact === "clone_all_pages") {
          const r = this.cloneSelectionToAllPages();
          if (r && r.targetPages > 0) showToast(`已同步克隆到其余 ${r.targetPages} 个子页（共新增 ${r.createdCount} 项）`, "ok");
        }
      }
    });
    document.getElementById("btnBiLocator")?.addEventListener("click", () => this.openWidgetLocatorModal());
    document.getElementById("btnBiAutoObjName")?.addEventListener("click", () => {
      const n = this.autoAssignObjectNames();
      if (n > 0) showToast(`已为 ${n} 个组件自动规范分配 Qt 对象名`, "ok");
      else showToast("当前页所有组件均已具备规范对象名", "info");
    });
    document.getElementById("btnBiBulkTable")?.addEventListener("click", () => this.openBulkPropertyTableModal(false));
    document.getElementById("btnBiFindReplace")?.addEventListener("click", () => this.openScreenFindReplaceModal());
    document.getElementById("btnBiVarAudit")?.addEventListener("click", () => this.openVarsUsageModal());
    document.getElementById("btnBiLayoutAudit")?.addEventListener("click", () => this.openLayoutAuditModal());
    document.getElementById("btnBiFontScale")?.addEventListener("click", () => this.openGlobalFontScaleModal());
    document.getElementById("btnBiLockBg")?.addEventListener("click", () => this.lockBackgroundWidgets());
    document.getElementById("btnBiGenNav")?.addEventListener("click", () => this.openGeneratePageNavModal());
    document.getElementById("btnBiRecolor")?.addEventListener("click", () => this.openBatchRecolorModal());
    document.getElementById("btnBiExportSpec")?.addEventListener("click", () => this.openScreenSpecModal());
    document.getElementById("btnBiCmdPalette")?.addEventListener("click", () => this.openScreenActionPalette());
    document.getElementById("btnBiStyleBrush")?.addEventListener("click", () => {
      if (this.styleBrush) {
        this._setStyleBrush(null);
      } else {
        const w = this.selectedWidget;
        if (!w) { showToast("请先选中一个源组件再启用样式刷", "info"); return; }
        this._setStyleBrush(w.style || {});
        showToast("样式刷已启用：点击任意目标组件即可套用外观（Esc 取消）", "info");
      }
    });
    document.getElementById("btnBiRulerToggle")?.addEventListener("click", (e) => {
      this.showRulers = !this.showRulers;
      e.currentTarget.classList.toggle("btn-active", this.showRulers);
      this._renderBiRulers();
    });
    document.getElementById("btnBiGuidesMgr")?.addEventListener("click", () => this.openGuidesManagerModal());
    document.getElementById("btnBiCanvasScale")?.addEventListener("click", () => this.openCanvasScaleModal());
    document.getElementById("btnBiMinimapToggle")?.addEventListener("click", (e) => {
      this.showMinimap = !this.showMinimap;
      e.currentTarget.classList.toggle("btn-active", this.showMinimap);
      this._renderMinimap();
    });
    document.getElementById("btnBiHistory")?.addEventListener("click", () => this.openHistoryTimelineModal());
    const decoGridEl = document.getElementById("biDecoGrid");
    if (decoGridEl && !decoGridEl.children.length) {
      decoGridEl.innerHTML = renderDecoPaletteHtml();
    }
    decoGridEl?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bi-deco]");
      if (btn) this.addDecoration(btn.dataset.biDeco);
    });
    decoGridEl?.addEventListener("dragstart", (e) => {
      const btn = e.target.closest("[data-bi-deco]");
      if (!btn) return;
      const decoKind = btn.dataset.biDeco;
      if (!decoKind) return;
      e.dataTransfer?.setData("application/x-report-bi-deco", decoKind);
      e.dataTransfer?.setData("text/plain", decoKind);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
    });
    document.getElementById("btnBiMockData")?.addEventListener("click", (e) => {
      this.mockPreviewMode = !this.mockPreviewMode;
      e.currentTarget.classList.toggle("btn-active", this.mockPreviewMode);
      this.renderCanvas();
      showToast(this.mockPreviewMode ? "已开启模拟数据预览" : "已切回真实数据源", "info");
    });
    document.getElementById("btnBiCarouselToggle")?.addEventListener("click", () => this.toggleCarousel());
    const snapBtn = document.getElementById("btnBiSnapToggle");
    if (snapBtn) {
      snapBtn.classList.toggle("btn-active", this.snapEnabled);
      snapBtn.addEventListener("click", () => {
        this.snapEnabled = !this.snapEnabled;
        localStorage.setItem("report_bi_snap", this.snapEnabled ? "1" : "0");
        snapBtn.classList.toggle("btn-active", this.snapEnabled);
        showToast(this.snapEnabled ? "已开启智能辅助线与磁吸对齐（按住 Alt 可自由微调）" : "已关闭磁吸对齐", "info");
      });
    }
    const gridSel = document.getElementById("biGridStepSelect");
    if (gridSel) {
      gridSel.value = String(this.gridStep || 4);
      gridSel.addEventListener("change", () => {
        this.gridStep = Math.max(1, Number(gridSel.value) || 4);
        localStorage.setItem("report_bi_grid_step", String(this.gridStep));
        showToast(`画布微调网格步长已设为 ${this.gridStep}px`, "info");
      });
    }
    document.getElementById("btnBiInteractions")?.addEventListener("click", () => this.openInteractionsOverviewModal());
    document.getElementById("btnBiInteractiveTest")?.addEventListener("click", () => {
      this.interactiveTestMode = !this.interactiveTestMode;
      const btn = document.getElementById("btnBiInteractiveTest");
      if (btn) {
        btn.classList.toggle("btn-primary", this.interactiveTestMode);
        btn.textContent = this.interactiveTestMode ? "■ 退出试跑" : "▶ 交互试跑";
      }
      if (!this.interactiveTestMode) {
        this._varMonitorOpen = false;
        this._unsubVarMon?.();
        this._unsubVarMon = null;
        document.getElementById("biVarMonitorPanel")?.remove();
        if (this._testRuntime) {
          this._testRuntime.dispose();
          this._testRuntime = null;
        }
        this._testSharedState = null;
      } else {
        this._testSharedState = createScreenSharedState(this.dashboard?.config || {});
      }
      document.getElementById("biCanvas")?.classList.toggle("bi-interactive-mode", this.interactiveTestMode);
      this.renderCanvas();
      this.renderPagesBar();
      showToast(this.interactiveTestMode ? "已进入交互试跑态：可直接点击控件/拖拽曲线/双击单元格验证回写与联动" : "已返回设计编辑态", "info");
    });
    document.getElementById("btnBiWireView")?.addEventListener("click", () => {
      this.wireViewMode = !this.wireViewMode;
      document.getElementById("btnBiWireView")?.classList.toggle("btn-primary", this.wireViewMode);
      this.renderCanvas();
      showToast(this.wireViewMode ? "已开启信号-槽连线视图（点击连线可直接编辑规则）" : "已关闭连线视图", "info");
    });
    const toggleWireConnect = () => {
      this.wireConnectMode = !this.wireConnectMode;
      if (this.wireConnectMode) {
        this.tabOrderMode = false;
        this.wireViewMode = true;
        document.getElementById("btnBiTabOrder")?.classList.remove("btn-primary");
        document.getElementById("btnBiWireView")?.classList.add("btn-primary");
      }
      document.getElementById("btnBiWireConnect")?.classList.toggle("btn-primary", this.wireConnectMode);
      document.getElementById("biCanvas")?.classList.toggle("bi-wire-connect-mode", this.wireConnectMode);
      this.renderCanvas();
      showToast(this.wireConnectMode ? "F4 拖线模式已开启：从任意源控件按住拖至目标控件即可建立信号-槽联动" : "已退出 F4 拖线模式", "info");
    };
    document.getElementById("btnBiWireConnect")?.addEventListener("click", toggleWireConnect);
    document.getElementById("btnBiTabOrder")?.addEventListener("click", () => {
      this.tabOrderMode = !this.tabOrderMode;
      this._tabOrderCursor = 0;
      if (this.tabOrderMode) {
        this.wireConnectMode = false;
        document.getElementById("btnBiWireConnect")?.classList.remove("btn-primary");
        document.getElementById("biCanvas")?.classList.remove("bi-wire-connect-mode");
      }
      document.getElementById("btnBiTabOrder")?.classList.toggle("btn-primary", this.tabOrderMode);
      this.renderCanvas();
      showToast(this.tabOrderMode ? "Tab 焦点序模式：请按期望焦点顺序依次点击画布输入控件" : "已退出 Tab 焦点序模式", "info");
    });
    document.getElementById("btnBiAutoTabOrder")?.addEventListener("click", () => {
      const cnt = this.autoAssignTabOrder();
      if (cnt > 0) showToast(`已按视觉阅读顺序自动重排 ${cnt} 个输入控件的 Tab 焦点序`, "ok");
      else showToast("当前页暂无可聚焦输入控件", "info");
    });
    if (!this._v21F4Bound) {
      this._v21F4Bound = true;
      window.addEventListener("keydown", (ev) => {
        if (ev.key === "F4" && document.getElementById("view-screenDesigner")?.classList.contains("active")) {
          ev.preventDefault();
          toggleWireConnect();
        }
      });
    }
    const layerFilterInp = document.getElementById("biLayerFilter");
    if (layerFilterInp) {
      layerFilterInp.addEventListener("click", (e) => e.stopPropagation());
      layerFilterInp.addEventListener("input", (e) => {
        this._layerFilterText = String(e.target.value || "").trim().toLowerCase();
        this.renderLayers();
      });
    }
    const layerTypeSel = document.getElementById("biLayerTypeFilter");
    if (layerTypeSel) {
      layerTypeSel.addEventListener("click", (e) => e.stopPropagation());
      layerTypeSel.addEventListener("change", (e) => {
        this._layerTypeFilter = String(e.target.value || "");
        this.renderLayers();
      });
    }
    const propFilterInp = document.getElementById("biPropFilter");
    if (propFilterInp) {
      propFilterInp.addEventListener("click", (e) => e.stopPropagation());
      propFilterInp.addEventListener("input", (e) => {
        this._propFilterText = String(e.target.value || "").trim().toLowerCase();
        this._applyPropInspectorFilter();
      });
    }
    const btnPropMod = document.getElementById("btnBiPropModified");
    if (btnPropMod) {
      btnPropMod.addEventListener("click", (e) => {
        e.stopPropagation();
        this._propModifiedOnly = !this._propModifiedOnly;
        btnPropMod.classList.toggle("btn-active", this._propModifiedOnly);
        this._applyPropInspectorFilter();
      });
    }
    const rightSplit = document.getElementById("biRightSplit");
    const rightTopPane = document.getElementById("biRightLayersPane");
    const rightResizer = document.getElementById("biRightSplitResizer");
    if (rightSplit && rightTopPane && rightResizer) {
      const SPLIT_KEY = "report_bi_right_layer_h";
      try {
        const savedH = Number(localStorage.getItem(SPLIT_KEY));
        if (Number.isFinite(savedH) && savedH >= 84) {
          rightSplit.style.setProperty("--bi-right-layer-h", `${Math.round(savedH)}px`);
        }
      } catch { /* ignore */ }
      rightResizer.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const startY = e.clientY;
        const startH = rightTopPane.getBoundingClientRect().height;
        const totalH = rightSplit.getBoundingClientRect().height;
        const maxH = Math.max(120, Math.round(totalH - 140));
        let curH = Math.round(startH);
        rightResizer.classList.add("is-dragging");
        document.body.style.cursor = "row-resize";
        document.body.style.userSelect = "none";
        const onMove = (me) => {
          curH = Math.max(84, Math.min(maxH, Math.round(startH + (me.clientY - startY))));
          rightSplit.style.setProperty("--bi-right-layer-h", `${curH}px`);
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          window.removeEventListener("blur", onUp);
          rightResizer.classList.remove("is-dragging");
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          try { localStorage.setItem(SPLIT_KEY, String(curH)); } catch { /* ignore */ }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        window.addEventListener("blur", onUp);
      });
      rightResizer.addEventListener("dblclick", () => {
        rightSplit.style.setProperty("--bi-right-layer-h", "230px");
        try { localStorage.setItem(SPLIT_KEY, "230"); } catch { /* ignore */ }
      });
    }
    document.querySelectorAll("#biLeftCompPane > details.wlib-group[data-wlib-group]").forEach((det) => {
      const k = det.dataset.wlibGroup;
      try {
        const saved = localStorage.getItem(`report_wlib_grp_${k}`);
        if (saved !== null) det.open = saved === "1";
      } catch { /* ignore */ }
      det.addEventListener("toggle", () => {
        try { localStorage.setItem(`report_wlib_grp_${k}`, det.open ? "1" : "0"); } catch { /* ignore */ }
      });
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
    document.getElementById("btnBiPhotoDeconstruct")?.addEventListener("click", () => this.openPhotoDeconstructModal());
    document.getElementById("btnBiUnboundBadge")?.addEventListener("click", () => this.openBatchBindModal());
    document.getElementById("biPhotoOverlaySlider")?.addEventListener("input", (e) => {
      this._photoOverlayOpacity = Math.max(0, Math.min(85, Number(e.target.value || 0)));
      const valEl = document.getElementById("biPhotoOverlayVal");
      if (valEl) valEl.textContent = `${this._photoOverlayOpacity}%`;
      this._syncPhotoReferenceOverlay();
    });
    document.getElementById("btnBiCheck")?.addEventListener("click", () => this.runDataHealthCheck());
    document.getElementById("btnBiPreview").addEventListener("click", () => {
      if (this.dashboard) this.ctx.onPreviewDashboard(this.dashboard.id, this.dashboard.config);
    });
    document.getElementById("btnBiClear").addEventListener("click", () => {
      if (!this.dashboard || !this.widgets.length) return;
      this.ctx.confirmDanger(t("bi.clear"), t("modal.clearCanvas"), () => {
        this.snapshot();
        const clearedIds = new Set(this.widgets.map((w) => w.id));
        const pg = this.pages[this.activePageIdx];
        if (pg) pg.widgets = [];
        this.dashboard.config.widgets = [];
        if (Array.isArray(this.dashboard?.config?.interactions)) {
          this.dashboard.config.interactions = this.dashboard.config.interactions.filter(
            (ix) => !clearedIds.has(ix.sourceId) && !clearedIds.has(ix.targetId)
          );
        }
        this.selectedId = null;
        this.multiSelected.clear();
        this.renderAll();
      });
    });

    // 画布空白处点击由 stageWrap 统一处理（避免双监听触发两次全量重绘）

    // 支持从左侧公用组件库与科技装饰素材拖拽组件直接松手落位到大屏画布精确坐标或 Qt 容器内
    const biStage = document.getElementById("biStageWrap");
    biStage?.addEventListener("dragover", (e) => {
      const types = [...(e.dataTransfer?.types || [])];
      if (types.includes("application/x-report-uwidget") || types.includes("application/x-report-bi-deco")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        const hit = this._findContainerAtPoint(e.clientX, e.clientY, "");
        if (hit) {
          const placement = this._calcContainerDropPlacement(hit, e.clientX, e.clientY, null, null);
          this._renderContainerDropHint(hit, placement);
        } else {
          this._clearContainerDropHint();
        }
      }
    });
    biStage?.addEventListener("dragleave", (e) => {
      if (e.target === biStage || !biStage.contains(e.relatedTarget)) {
        this._clearContainerDropHint();
      }
    });
    biStage?.addEventListener("drop", (e) => {
      const uwidget = e.dataTransfer?.getData?.("application/x-report-uwidget");
      const decoKind = !uwidget ? e.dataTransfer?.getData?.("application/x-report-bi-deco") : "";
      this._clearContainerDropHint();
      if ((!uwidget && !decoKind) || !this.dashboard) return;
      e.preventDefault();
      e.stopPropagation();
      const canvasEl = document.getElementById("biCanvas");
      const cCfg = this.dashboard?.config?.canvas || {};
      const cw = Number(cCfg.width || 1280);
      const ch = Number(cCfg.height || 740);
      const calcStagePos = (wPx, hPx) => {
        if (!canvasEl) return null;
        const rect = canvasEl.getBoundingClientRect();
        const z = this.zoom || 1;
        const rx = Math.round((e.clientX - rect.left) / z - wPx / 2);
        const ry = Math.round((e.clientY - rect.top) / z - hPx / 2);
        return {
          x: Math.max(0, Math.min(Math.max(0, cw - wPx), rx)),
          y: Math.max(0, Math.min(Math.max(0, ch - hPx), ry)),
        };
      };
      if (decoKind) {
        const decoMeta = this._getDecoMeta(decoKind);
        const hit = this._findContainerAtPoint(e.clientX, e.clientY, "");
        if (hit) {
          const placement = this._calcContainerDropPlacement(hit, e.clientX, e.clientY, null, decoMeta);
          this.addDecoration(decoKind, null, { containerHit: hit, placement });
          return;
        }
        this.addDecoration(decoKind, calcStagePos(decoMeta.w, decoMeta.h));
        return;
      }
      const def = getUniversalWidgetMeta(uwidget);
      const hit = this._findContainerAtPoint(e.clientX, e.clientY, "");
      if (hit) {
        const placement = this._calcContainerDropPlacement(hit, e.clientX, e.clientY, null, def);
        this.addWidget(uwidget, null, { containerHit: hit, placement });
        return;
      }
      this.addWidget(uwidget, calcStagePos(def.w || 320, def.h || 200));
    });

    // 快捷键支持（撤销/重做/复刻/方向键微调）
    window.addEventListener("keydown", (e) => {
      const panel = document.getElementById("view-screenDesigner");
      if (!panel || !panel.classList.contains("active") || !this.dashboard) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        this.selectAllWidgets();
      }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); this.undo(); }
      else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); this.redo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        // Qt Designer 同款 Ctrl+R：快速切换交互试跑预览
        e.preventDefault();
        document.getElementById("btnBiInteractiveTest")?.click();
      }
      else if (e.key === "F2" && this.selectedWidget && !this.selectedWidget.locked) {
        // Qt Designer 同款 F2：快速原地重命名选中组件标题
        e.preventDefault();
        this._openInlineTitleRename(this.selectedWidget);
      }
      else if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey && !this.interactiveTestMode && !document.querySelector(".modal-backdrop.open")) {
        e.preventDefault();
        this.cycleWidgetSelection(e.shiftKey ? -1 : 1);
      }
      else if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "BracketRight" || e.code === "BracketLeft") && (this.selectedWidget || this.multiSelected.size)) {
        e.preventDefault();
        const isUp = e.code === "BracketRight";
        this.adjustSelectionZOrder(e.shiftKey ? (isUp ? "top" : "bottom") : (isUp ? "up" : "down"));
      }
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace") && (this.selectedWidget || this.multiSelected.size)) {
        const targetIds = new Set();
        if (this.multiSelected.size) this.multiSelected.forEach((id) => targetIds.add(id));
        if (this.selectedId) targetIds.add(this.selectedId);
        e.preventDefault();
        this._deleteWidgetsByIds(targetIds, true);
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
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        this.openWidgetLocatorModal();
      } else if (((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") || (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "q")) {
        e.preventDefault();
        this.openScreenActionPalette();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        this.openScreenFindReplaceModal();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        const cur = this.selectedWidget;
        const targetId = cur ? (CONTAINER_WIDGET_TYPES.has(cur.type) ? cur.id : cur.parentId) : null;
        if (targetId) this.adjustContainerSize(targetId);
        else showToast("请先选中一个容器组件（或其内部子组件）再按 Ctrl+J 自适应包裹", "info");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        if (e.shiftKey) this.ungroupSelected();
        else this.groupSelected();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); this.duplicateSelected(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); this.save(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "0") {
        e.preventDefault();
        this.setZoom(1.0, { mode: "custom" });
      } else if ((e.ctrlKey || e.metaKey) && e.key === "1") {
        e.preventDefault();
        this.fitCanvasToStage();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        this.setZoom(Math.min(2.5, Number(((this.zoom || 0.6) * 1.15).toFixed(3))), { mode: "custom", resetScroll: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === "-") {
        e.preventDefault();
        this.setZoom(Math.max(0.25, Number(((this.zoom || 0.6) / 1.15).toFixed(3))), { mode: "custom", resetScroll: false });
      } else if (e.key === "Escape") {
        this._hideBiContextMenu();
        this._setStyleBrush(null);
        if (this.activeDesignDialogId && !this.interactiveTestMode) {
          this.setActiveDesignDialog(null);
        }
        if (this.wireConnectMode) document.getElementById("btnBiWireConnect")?.click();
        if (this.tabOrderMode) document.getElementById("btnBiTabOrder")?.click();
        if (this.interactiveTestMode) document.getElementById("btnBiInteractiveTest")?.click();
      }
      else if ((this.selectedWidget || this.multiSelected.size) && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        const moveIds = new Set();
        if (this.multiSelected.size) this.multiSelected.forEach((id) => moveIds.add(id));
        if (this.selectedId) moveIds.add(this.selectedId);
        const movables = this.widgets.filter((w) => moveIds.has(w.id) && !w.locked);
        if (!movables.length) return;
        e.preventDefault();
        const nowTs = Date.now();
        if (nowTs - (this._lastKbdSnapTs || 0) > 350) {
          this.snapshot(e.shiftKey ? "键盘调整尺寸" : "键盘微调位置");
          this._lastKbdSnapTs = nowTs;
        }
        const baseStep = e.altKey ? 1 : Math.max(1, Number(this.gridStep || 1));
        const step = e.shiftKey ? Math.max(4, Number(this.gridStep || 10)) : baseStep;
        const canvas = document.getElementById("biCanvas");
        movables.forEach((w) => {
          if (e.shiftKey) {
            // Qt Designer 习惯：Shift+方向键微调组件尺寸
            if (e.key === "ArrowUp") w.h = Math.max(24, Number(w.h || 120) - step);
            if (e.key === "ArrowDown") w.h = Number(w.h || 120) + step;
            if (e.key === "ArrowLeft") w.w = Math.max(36, Number(w.w || 160) - step);
            if (e.key === "ArrowRight") w.w = Number(w.w || 160) + step;
          } else {
            if (e.key === "ArrowUp") w.y = Math.max(0, Number(w.y || 0) - step);
            if (e.key === "ArrowDown") w.y = Number(w.y || 0) + step;
            if (e.key === "ArrowLeft") w.x = Math.max(0, Number(w.x || 0) - step);
            if (e.key === "ArrowRight") w.x = Number(w.x || 0) + step;
          }
          this._patchWidgetGeomDom(w);
        });
        const lead = movables[0];
        const xInp = document.getElementById("biWX");
        const yInp = document.getElementById("biWY");
        const wInp = document.getElementById("biWW");
        const hInp = document.getElementById("biWH");
        if (lead && xInp) xInp.value = String(Math.round(lead.x));
        if (lead && yInp) yInp.value = String(Math.round(lead.y));
        if (lead && wInp) wInp.value = String(Math.round(lead.w));
        if (lead && hInp) hInp.value = String(Math.round(lead.h));
        if (canvas && this.multiSelected.size >= 2) this._renderGroupResizeBox(canvas);
        if (this.wireViewMode && canvas) this._renderWireOverlay(canvas);
      }
    });

    // 全局原生 paste 监听：支持大屏 <-> 大屏（跨模板/跨分页/跨标签页）、表单 -> 大屏、文档 -> 大屏全对象无损粘贴
    window.addEventListener("paste", (e) => {
      const panel = document.getElementById("view-screenDesigner");
      if (!panel || !panel.classList.contains("active") || !this.dashboard) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      this._lastBiPasteTs = Date.now();
      this.pasteFromClipboard(e.clipboardData);
    });

    // 画布空白处右键菜单：快捷粘贴来自大屏 / 表单 / 文档的公用组件（右键按住拖动平移后自动抑制菜单）
    document.getElementById("biStageWrap")?.addEventListener("contextmenu", (e) => {
      if (this._suppressNextStageCtxMenu) {
        this._suppressNextStageCtxMenu = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.target.closest(".bi-widget")) return;
      if (!this.dashboard) return;
      e.preventDefault();
      this._showBiCanvasContextMenu(e.clientX, e.clientY);
    });

    document.querySelectorAll("#biLeftTabGroup [data-bi-ltab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.biLtab;
        document.querySelectorAll("#biLeftTabGroup [data-bi-ltab]").forEach((b) => b.classList.toggle("active", b === btn));
        const compPane = document.getElementById("biLeftCompPane");
        const fPane = document.getElementById("biLeftFieldsPane");
        const tPane = document.getElementById("biLeftTemplatesPane");
        if (compPane) compPane.style.display = tab === "comp" ? "" : "none";
        if (fPane) fPane.style.display = tab === "fields" ? "" : "none";
        if (tPane) tPane.style.display = tab === "templates" ? "" : "none";
        if (tab === "fields") this.renderDatasetTree();
        if (tab === "templates") this.renderSceneTemplateTree();
      });
    });

    this.renderPalette();
    this.renderDatasetTree();
  }

  /** 复制/剪切大屏当前选中的 1 个或多个公用组件（含容器后代子组件），写入跨模板共享剪贴板与系统剪贴板 */
  async copySelectedWidgets(isCut = false, nativeEvent = null) {
    if (!this.dashboard) return false;
    const ids = new Set();
    if (this.multiSelected.size) this.multiSelected.forEach((id) => ids.add(id));
    if (this.selectedId) ids.add(this.selectedId);
    const allIds = this._collectWithDescendants(ids);
    const list = this.widgets.filter((w) => allIds.has(w.id));
    if (!list.length) return false;

    const cloned = list.map((w) => JSON.parse(JSON.stringify(w)));
    const internalInteractions = (this.dashboard?.config?.interactions || [])
      .filter((ix) => ix && allIds.has(ix.sourceId) && allIds.has(ix.targetId))
      .map((ix) => JSON.parse(JSON.stringify(ix)));
    const title = cloned.length === 1 ? (cloned[0].title || cloned[0].type) : `${cloned.length} 个大屏组件`;
    const plainText = `[公用组件: ${title}]`;
    const payload = { kind: "bi_widgets", widgets: cloned, interactions: internalInteractions, title, plainText };
    this._biClipboard = payload;
    const marker = encodeThClip(TH_CLIP_BI_TAG, payload);
    const fullHtml = wrapCfHtml(`${marker}<span>${plainText.replace(/</g, "&lt;")}</span>`);

    if (nativeEvent && nativeEvent.clipboardData) {
      nativeEvent.preventDefault();
      nativeEvent.clipboardData.setData("text/html", fullHtml);
      nativeEvent.clipboardData.setData("text/plain", plainText);
    } else {
      await safeWriteClipboardRich(fullHtml, plainText);
    }

    if (isCut) {
      this._deleteWidgetsByIds(ids, true);
    }
    showToast(`${t(isCut ? "ctx.cut" : "ctx.copy")}「${title}」（全模板通用粘贴）`, "ok");
    return true;
  }

  /** 粘贴来自大屏（同模板/跨模板/跨分页/跨标签页）、表单设计器或文档设计器的公用组件 */
  async pasteFromClipboard(clipboardData = null) {
    if (!this.dashboard) return false;
    let htmlStr = clipboardData?.getData?.("text/html") || "";
    let plainStr = clipboardData?.getData?.("text/plain") || "";

    if (!htmlStr && !plainStr && !clipboardData) {
      const items = await safeReadClipboardItems();
      for (const item of items) {
        try {
          if (item.types.includes("text/html")) htmlStr = await (await item.getType("text/html")).text();
          if (item.types.includes("text/plain")) plainStr = await (await item.getType("text/plain")).text();
          if (htmlStr || plainStr) break;
        } catch { /* ignore */ }
      }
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
    const pendingIx = [];
    const idRemap = new Map();
    const grpRemap = new Map();
    if (biClip && Array.isArray(biClip.widgets) && biClip.widgets.length) {
      const ts = Date.now().toString(36);
      const usedObjNames = new Set(this.widgets.map((x) => x.objectName).filter(Boolean));
      biClip.widgets.forEach((raw, idx) => {
        const w = toBiWidget(raw, { zIndex: ++maxZ });
        if (w) {
          if (w.objectName && usedObjNames.has(w.objectName)) {
            let k = 2;
            let cand = `${w.objectName}_${k}`;
            while (usedObjNames.has(cand)) { k += 1; cand = `${w.objectName}_${k}`; }
            w.objectName = cand;
          }
          if (w.objectName) usedObjNames.add(w.objectName);
          if (raw.id) idRemap.set(raw.id, w.id);
          if (raw.parentId) w.parentId = raw.parentId;
          if (raw.parentTab) w.parentTab = raw.parentTab;
          if (Number.isFinite(Number(raw.layoutOrder))) w.layoutOrder = Number(raw.layoutOrder);
          if (raw.groupId) {
            if (!grpRemap.has(raw.groupId)) grpRemap.set(raw.groupId, `grp_${ts}_${idx}`);
            w.groupId = grpRemap.get(raw.groupId);
          }
          incoming.push(w);
        }
      });
      incoming.forEach((w) => {
        if (w.parentId) {
          if (idRemap.has(w.parentId)) w.parentId = idRemap.get(w.parentId);
          else { delete w.parentId; delete w.parentTab; }
        }
      });
      // 先收集待重映射的信号-槽连线，待 snapshot() 之后再统一写入，确保 Undo 可完整回滚
      if (Array.isArray(biClip.interactions) && biClip.interactions.length) {
        biClip.interactions.forEach((ix, i2) => {
          if (idRemap.has(ix.sourceId) && idRemap.has(ix.targetId)) {
            const nIx = JSON.parse(JSON.stringify(ix));
            nIx.id = `ix_${ts}_p${i2}_${Math.random().toString(36).slice(2, 4)}`;
            nIx.sourceId = idRemap.get(ix.sourceId);
            nIx.targetId = idRemap.get(ix.targetId);
            pendingIx.push(nIx);
          }
        });
      }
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
        if (["chart", "textbox", "shape", "kpi"].includes(b.type) || (b.type === "table" && b.datasetCode)) {
          const w = toBiWidget(b, { zIndex: ++maxZ });
          if (w) incoming.push(w);
        }
      });
    }

    if (!incoming.length) return false;
    this.snapshot();
    if (pendingIx.length) {
      this.dashboard.config.interactions = this.dashboard.config.interactions || [];
      this.dashboard.config.interactions.push(...pendingIx);
    }
    const newIds = [];
    let needRefresh = false;
    incoming.forEach((w, i) => {
      if (!w.parentId) {
        // 同画布已有重叠坐标时自动阶梯偏移 (+24, +24)，跨模板粘贴则保留原坐标
        let nx = Math.max(0, Number(w.x ?? 40 + i * 24));
        let ny = Math.max(0, Number(w.y ?? 40 + i * 24));
        while (this.widgets.some((ex) => !ex.parentId && Math.abs(Number(ex.x ?? 0) - nx) < 12 && Math.abs(Number(ex.y ?? 0) - ny) < 12)) {
          nx += 24;
          ny += 24;
        }
        w.x = nx;
        w.y = ny;
        newIds.push(w.id);
      }
      const dsCode = w.dataConfig?.datasetCode;
      if (dsCode && !this.datasetsMap[dsCode]) needRefresh = true;
      this.widgets.push(w);
    });

    this.multiSelected.clear();
    if (newIds.length > 1) newIds.forEach((id) => this.multiSelected.add(id));
    this.selectedId = newIds[newIds.length - 1];
    if (needRefresh) await this.refreshData();
    else this.renderAll();
    showToast(`已粘贴 ${incoming.length} 个公用组件`, "ok");
    return true;
  }

  renderSceneTemplateTree() {
    const list = this.ctx.getDashboards() || [];
    const scenes = this.ctx.getScenes?.() || [];
    const activeScene = this.ctx.getActiveScene?.() || "general";
    renderEditorSceneControls({
      sceneSelectEl: document.getElementById("biSceneSelect"),
      treeEl: document.getElementById("biTemplateTree"),
      scenes,
      activeScene,
      items: list,
      activeId: this.dashboard?.id ?? null,
      emptyText: "当前场景暂无大屏模板",
      onSceneChange: async (nextCode) => {
        this.ctx.setActiveScene?.(nextCode);
        this.renderSceneTemplateTree();
        this.renderDatasetTree();
        await this.syncActiveSceneDashboard(nextCode);
      },
      onSelectItem: async (id) => {
        if (id && id !== this.dashboard?.id) await this.loadDashboard(id);
      },
      onCreateItem: () => this.ctx.onCreateTemplate?.(),
      onRenameItem: (it) => this.ctx.onRenameTemplate?.(it),
      onDeleteItem: (it) => this.ctx.onDeleteTemplate?.(it),
    });
  }

  async populateSelector(selectedId = null) {
    const list = this.ctx.getDashboards() || [];
    const activeScene = this.ctx.getActiveScene?.() || "general";
    const sceneList = list.filter((d) => (d.scene_code || "general") === activeScene);
    const targetId =
      selectedId ||
      (this.dashboard && this.dashboard.id) ||
      (sceneList[0] && sceneList[0].id) ||
      (list[0] && list[0].id);
    this.renderSceneTemplateTree();
    if (targetId) {
      await this.loadDashboard(Number(targetId));
    }
  }

  async loadDashboard(id) {
    try {
      this.disposeTestRuntime();
      if (this._carouselTimer) { clearInterval(this._carouselTimer); this._carouselTimer = null; }
      if (Array.isArray(this._refreshTimers)) {
        this._refreshTimers.forEach((tm) => clearInterval(tm));
        this._refreshTimers = [];
      }
      this._disposeCanvasResources(document.getElementById("biCanvas"));
      this.dashboard = await api.getDashboard(id);
      if (!this.dashboard.config) this.dashboard.config = { canvas: { width: 1280, height: 740, gridSize: 10, refreshSec: 0, carouselSec: 0 }, widgets: [] };
      if (!this.dashboard.config.canvas) this.dashboard.config.canvas = { width: 1280, height: 740, gridSize: 10, refreshSec: 0, carouselSec: 0 };
      this.activePageIdx = 0;
      this.activeDesignDialogId = null;
      this._fitZoomInitialized = false;
      this._photoOverlayOpacity = 0;
      const ovSlider = document.getElementById("biPhotoOverlaySlider");
      const ovVal = document.getElementById("biPhotoOverlayVal");
      if (ovSlider) ovSlider.value = "0";
      if (ovVal) ovVal.textContent = "0%";
      this._normalizePagesAndWidgets();
      this.multiSelected.clear();
      this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
      this.linkParams = {};
      this.undoStack = [];
      this.redoStack = [];
      if (this.dashboard.scene_code && this.ctx.setActiveScene) {
        this.ctx.setActiveScene(this.dashboard.scene_code);
      }
      this.renderSceneTemplateTree();
      const nameEl = document.getElementById("biNameInput");
      if (nameEl) nameEl.value = this.dashboard.name;
      await this.refreshData({ full: true });
      this._captureSavedSnapshot();
      window.dispatchEvent(new CustomEvent("report:context-change"));
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async syncActiveSceneDashboard(sceneCode) {
    if (!sceneCode) return;
    if (this.dashboard && (this.dashboard.scene_code || "general") === sceneCode) return;
    const list = this.ctx.getDashboards ? this.ctx.getDashboards() : [];
    const match = list.find((d) => (d.scene_code || "general") === sceneCode);
    if (!match) return;
    if (this.hasUnsavedChanges?.()) {
      showToast("当前大屏有未保存修改，已保留画布；可在左侧「模板」手动切换", "warn");
      return;
    }
    await this.loadDashboard(match.id);
  }

  _captureSavedSnapshot() {
    if (!this.dashboard) { this._savedSnapshot = ""; return; }
    this._savedSnapshot = JSON.stringify({ name: this.dashboard.name || "", config: this.getDraftConfig() || {} });
  }

  hasUnsavedChanges() {
    if (!this.dashboard) return false;
    const curName = document.getElementById("biNameInput")?.value ?? this.dashboard.name ?? "";
    const curSnap = JSON.stringify({ name: curName, config: this.getDraftConfig() || {} });
    return Boolean(this._savedSnapshot) && curSnap !== this._savedSnapshot;
  }

  async reloadFromDb() {
    if (!this.dashboard) return;
    await this.loadDashboard(this.dashboard.id);
    showToast("已从数据库刷新大屏模板", "ok");
  }

  async refreshData(opts = {}) {
    if (!this.dashboard) return;
    const seq = (this._refreshSeq = (this._refreshSeq || 0) + 1);
    try {
      const lightCfg = this._buildLightConfigForDataFetch();
      const res = await api.fetchDashboardData(this.dashboard.id, this.linkParams, lightCfg);
      if (seq !== this._refreshSeq) return;
      this.datasetsMap = res.datasets || {};
      if (this._isDraggingWidget) {
        this._pendingRenderAfterDrag = true;
        return;
      }
      if (opts.full) this.renderAll();
      else this.renderCanvas();
    } catch (err) {
      if (seq === this._refreshSeq) showToast(err.message, "danger");
    }
  }

  renderPalette() {
    const grid = document.getElementById("biPaletteGrid");
    renderUniversalWidgetPalette(grid, (wtype) => this.addWidget(wtype), { itemClass: "palette-item", includeInteractive: true });
  }

  async addWidget(type, pos = null, opts = {}) {
    if (!this.dashboard) return;
    this.snapshot();
    const rawType = String(type || "");
    const shapeTypeFromPick = rawType.startsWith("shape:") ? rawType.slice(6) : "";
    const normType = shapeTypeFromPick ? "shape" : rawType;
    const def = getUniversalWidgetMeta(rawType);
    const datasets = this.ctx.getDatasets();
    const defaultDs = pickDefaultDatasetForWidget(datasets, normType) || datasets[0] || null;
    const fields = (defaultDs && defaultDs.fields) || [];
    const offset = (this.widgets.length % 6) * 20;
    const noDs = [
      "title", "clock", "marquee", "filter", "image", "iframe", "decoration", "shape",
      "page_nav", "viz_hls_video", "divider", "spacer", "corner_bracket", "kpi_badge", "status_lamp", "tech_border",
      "viz_mermaid", "gl_globe", "textbox",
    ].includes(normType) || normType.startsWith("ctrl_");
    const isGeo = normType.startsWith("geo_") || normType.startsWith("l7_");
    const isTs = normType === "ts_curve";
    const defStyle = getDefaultWidgetStyle(rawType);
    type = normType;
    const rawLabel = shapeTypeFromPick
      ? getShapeMeta(shapeTypeFromPick).name
      : String(t(def.labelKey) || def.fallback || "").replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
    const defaultTitle = type === "ctrl_group_box" ? "分组标题" : type === "ctrl_dialog" ? "弹窗标题" : rawLabel;
    const dataConfig = {
      datasetCode: noDs ? "" : (defaultDs && defaultDs.code) || "",
      xField: isTs ? (fields.find((f) => /ts|time|date/i.test(f)) || fields[0] || "ts") : type === "wordcloud" ? "product_name" : type === "scatter" ? "orders_count" : fields[0] || "",
      yField: type === "wordcloud" ? "amount" : type === "scatter" ? "revenue" : type === "map" ? "revenue" : fields[1] || fields[0] || "",
      yField2: type === "scatter" ? "new_customers" : "",
      valueField: type === "liquid" || type === "gauge" ? "achieve_rate" : isGeo ? (fields.find((f) => /val|load|count|amount|heat|mw|score|revenue/i.test(f)) || fields[3] || fields[1] || "value") : fields[1] || fields[0] || "",
      columns: fields.slice(0, 6),
      text: rawLabel,
      paramName: "region",
      options: ["", "华东", "华北", "华南", "西南"],
    };
    if (isGeo) {
      dataConfig.lonField = fields.find((f) => /^lon|lng|longitude/i.test(f)) || "lon";
      dataConfig.latField = fields.find((f) => /^lat|latitude/i.test(f)) || "lat";
      dataConfig.nameField = fields.find((f) => /name|site|station|city|region|title/i.test(f)) || fields[0] || "name";
      if (["geo_arc_3d", "l7_line_arc"].includes(type)) {
        dataConfig.srcLonField = fields.find((f) => /src_lon/i.test(f)) || "src_lon";
        dataConfig.srcLatField = fields.find((f) => /src_lat/i.test(f)) || "src_lat";
        dataConfig.dstLonField = fields.find((f) => /dst_lon/i.test(f)) || "dst_lon";
        dataConfig.dstLatField = fields.find((f) => /dst_lat/i.test(f)) || "dst_lat";
      }
      if (["geo_path_line", "l7_line_path"].includes(type)) {
        dataConfig.pathField = fields.find((f) => /path|geom|line/i.test(f)) || "path_json";
      }
      if (["geo_polygon_3d", "l7_polygon_3d"].includes(type)) {
        dataConfig.polygonField = fields.find((f) => /poly|geom/i.test(f)) || "polygon_json";
        dataConfig.heightField = fields.find((f) => /height|elev/i.test(f)) || "height_m";
      }
    }
    const w = {
      id: `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      type,
      title: defaultTitle,
      x: pos && Number.isFinite(pos.x) ? pos.x : 20 + offset,
      y: pos && Number.isFinite(pos.y) ? pos.y : 20 + offset,
      w: def.w,
      h: def.h,
      zIndex: this.widgets.length + 1,
      visible: true,
      locked: false,
      style: { unit: "", agg: "sum", max: 100, donut: true, area: true, flyLines: true, autoScroll: false, ...defStyle },
      dataConfig,
    };

    // 支持：1) 从左侧组件区直接拖入容器；2) 选中容器（或其内部子组件）后点击左侧组件库自动挂入
    let targetHit = opts.containerHit || null;
    if (!targetHit && !pos && !CONTAINER_WIDGET_TYPES.has(type)) {
      const sel = this.selectedWidget;
      const hostCont = sel
        ? (CONTAINER_WIDGET_TYPES.has(sel.type) ? sel : (sel.parentId ? this.widgets.find((x) => x.id === sel.parentId) : null))
        : null;
      if (hostCont) {
        const contEl = document.querySelector(`#biCanvas .bi-widget[data-wid="${hostCont.id}"]`);
        const bodyEl = contEl?.querySelector(":scope > .qct-body") || contEl || null;
        targetHit = { containerWidget: hostCont, bodyEl, tabKey: this._getContainerActiveTab(hostCont) };
      }
    }

    this.widgets.push(w);
    if (targetHit && targetHit.containerWidget) {
      const cw = targetHit.containerWidget;
      w.parentId = cw.id;
      w.parentTab = targetHit.tabKey || this._getContainerActiveTab(cw);
      if (cw.type === "ctrl_layout_box") {
        const insIdx = opts.placement?.mode === "layout" && Number.isFinite(opts.placement.insertIndex)
          ? opts.placement.insertIndex
          : this.widgets.filter((x) => x.parentId === cw.id && x.id !== w.id).length;
        this._applyLayoutBoxInsertOrder(cw.id, w.id, insIdx);
        w.x = 0;
        w.y = 0;
        showToast(`已直接插入容器「${cw.title || cw.id}」位置 #${insIdx + 1}`, "ok");
      } else {
        const pl = opts.placement?.mode === "ghost" ? opts.placement : null;
        if (pl) {
          w.w = pl.w;
          w.h = pl.h;
          w.x = pl.x;
          w.y = pl.y;
        } else {
          this._fitWidgetIntoContainer(w, cw, targetHit.bodyEl, null, null);
        }
        showToast(`已直接放入容器「${cw.title || cw.id}」`, "ok");
      }
    }

    this.selectedId = w.id;
    this.multiSelected.clear();
    if (w.type === "ctrl_dialog") {
      this.activeDesignDialogId = w.id;
    }
    // 立即同步落位渲染（不阻塞、不扰动已有组件坐标）；仅当新组件绑定了尚未缓存的数据集时才后台拉取
    this.renderAll();
    const needFetchDs = Boolean(w.dataConfig?.datasetCode && !this.datasetsMap?.[w.dataConfig.datasetCode]);
    if (needFetchDs) {
      await this.refreshData();
    }
  }

  renderAll(opts = {}) {
    if (this._isDraggingWidget) {
      this._pendingRenderAfterDrag = true;
      return;
    }
    const palGrid = document.getElementById("biPaletteGrid");
    if (opts.forcePalette || !palGrid || !palGrid.children.length) {
      this.renderPalette();
    }
    this.renderDatasetTree();
    this.renderSnippets();
    this.renderCanvas();
    this.renderPagesBar();
    this.renderLayers();
    this.renderInspector();
    this._syncWidgetRefreshTimers();
    this._syncGroupToolbarButtons();
  }

  /** 渲染大屏左栏「数据字段」树（按当前场景严格过滤，支持 +引表、换源与点击字段智能生组件） */
  renderDatasetTree() {
    const box = document.getElementById("biDatasetTree");
    if (!box) return;
    const activeScene = this.ctx.getActiveScene?.() || "general";
    const datasets = (this.ctx.getDatasets() || []).filter((d) => (d.scene_code || "general") === activeScene);
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    const topBar = `
      <div style="display:flex;gap:4px;margin-bottom:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-xs btn-primary" id="btnBiQuickImportTbl">+ 引表</button>
        <button type="button" class="btn btn-xs" id="btnBiRebindDs">换源</button>
        <button type="button" class="btn btn-xs" id="btnBiEnhance" title="配置大屏自定义 CSS / JS 增强">增强</button>
      </div>`;
    if (!datasets.length) {
      box.innerHTML = `${topBar}<div class="empty-cell">当前场景暂无数据集</div>`;
    } else {
      const curSceneObj = (this.ctx.getScenes?.() || []).find((s) => s.code === activeScene);
      const sceneTitle = esc(curSceneObj?.name || activeScene);
      const dsAccHtml = datasets.map((ds, i) => `
        <details class="doc-ds-acc" data-bi-dsacc="${esc(ds.code)}" ${i === 0 ? "open" : ""}>
          <summary><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ds.name)}</span><span class="mono" style="font-size:10px;color:var(--text-tertiary);">${esc(ds.code)}</span></summary>
          <div class="doc-ds-field-list">
            ${(ds.fields || []).map((f) => {
              const fm = (ds.field_meta || {})[f] || {};
              const lbl = fm.label && fm.label !== f ? fm.label : f;
              return `
              <div class="doc-ds-field-row" draggable="true" data-bi-addf="${esc(ds.code)}" data-bi-fname="${esc(f)}" style="cursor:grab;" title="点击生成组件，或拖拽到画布已有组件换绑 X/Y 轴 (${esc(f)})">
                <span style="overflow:hidden;text-overflow:ellipsis;">${esc(lbl)}</span>
                <button type="button" class="doc-mini-chip">+图</button>
              </div>`;
            }).join("")}
          </div>
        </details>`).join("");
      box.innerHTML = `${topBar}
        <details class="ds-tree-scene" open>
          <summary><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${sceneTitle}</span><span class="ed-tree-cnt">${datasets.length}</span></summary>
          <div class="ds-tree-scene-body">${dsAccHtml}</div>
        </details>`;
    }
    box.querySelector("#btnBiQuickImportTbl")?.addEventListener("click", () => this.ctx.onQuickImportTable?.());
    box.querySelector("#btnBiRebindDs")?.addEventListener("click", () => {
      if (!this.dashboard?.id) return;
      const allWidgets = (this.pages || []).flatMap((p) => p?.widgets || []);
      const used = [...new Set((allWidgets.length ? allWidgets : this.widgets).map((w) => w.dataConfig?.datasetCode).filter(Boolean))];
      this.ctx.onRebindDataset?.(this.dashboard.id, used, async (res) => {
        if (res?.config) {
          this.dashboard.config = res.config;
          await this.refreshData();
        }
      });
    });
    box.querySelector("#btnBiEnhance")?.addEventListener("click", () => {
      if (!this.dashboard) return;
      const enh = (this.dashboard.config.enhance = this.dashboard.config.enhance || { css: "", js: "" });
      const escA = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
      this.ctx.openModal(
        "大屏 CSS / JS 增强配置",
        `<div style="display:flex;flex-direction:column;gap:6px;">
          <label style="font-size:12px;font-weight:600;">自定义 CSS</label>
          <textarea class="ctrl-textarea mono" id="enhCssInp" rows="4" placeholder="#previewBiCanvas .bi-widget { border-radius: 8px; }">${escA(enh.css)}</textarea>
          <label style="font-size:12px;font-weight:600;">运行态 JS 增强（可用 ctx.params / ctx.setParam / ctx.refresh / ctx.toast）</label>
          <textarea class="ctrl-textarea mono" id="enhJsInp" rows="5" placeholder="// ctx.toast('大屏已加载', 'info');">${escA(enh.js)}</textarea>
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlEnhSave">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlEnhSave").addEventListener("click", () => {
        this.snapshot("更新增强脚本");
        enh.css = document.getElementById("enhCssInp").value;
        enh.js = document.getElementById("enhJsInp").value;
        this.ctx.closeModal();
        showToast("已更新增强脚本（请保存模板）", "ok");
      });
    });
    const hlBiWidgets = (dsCode, fName, on) => {
      const canvas = document.getElementById("biCanvas");
      if (!canvas) return;
      canvas.querySelectorAll(".bi-field-hl").forEach((el) => el.classList.remove("bi-field-hl"));
      if (!on) return;
      this.widgets.forEach((w) => {
        const dc = w.dataConfig || {};
        if (dc.datasetCode !== dsCode) return;
        const used = [dc.xField, dc.yField, dc.yField2, dc.valueField, ...(dc.columns || [])];
        if (used.includes(fName)) {
          canvas.querySelector(`.bi-widget[data-wid="${w.id}"]`)?.classList.add("bi-field-hl");
        }
      });
    };
    box.querySelectorAll("[data-bi-addf]").forEach((row) => {
      const dsCode = row.dataset.biAddf;
      const fName = row.dataset.biFname;
      row.addEventListener("mouseenter", () => hlBiWidgets(dsCode, fName, true));
      row.addEventListener("mouseleave", () => hlBiWidgets(dsCode, fName, false));
      row.addEventListener("dragstart", (e) => {
        e.dataTransfer?.setData("application/x-th-bi-field", JSON.stringify({ datasetCode: dsCode, fieldName: fName }));
      });
      row.addEventListener("click", () => {
        const ds = datasets.find((d) => d.code === dsCode);
        if (ds) this.addWidgetFromField(ds, fName);
      });
    });
  }

  /** 计算新增组件的防重叠阶梯默认位置 */
  _nextWidgetPos() {
    const step = this.widgets.length % 6;
    const row = Math.floor(this.widgets.length / 6) % 3;
    return {
      x: 40 + step * 36,
      y: 40 + step * 28 + row * 120,
    };
  }

  /** 根据点击字段语义（日期/数值/文本）自动向画布生成一个推荐组件并完成字段绑定 */
  async addWidgetFromField(ds, fieldName) {
    if (!this.dashboard || !ds) return;
    const fields = ds.fields || [];
    const fm = (ds.field_meta || {})[fieldName] || {};
    const isNum = fm.role === "metric" || /(amount|revenue|target|qty|count|price|rate|total|budget|value|mw|load|temp|score|num)/i.test(fieldName);
    const timeField = fields.find((f) => (ds.field_meta?.[f]?.role === "time") || /(date|month|time|day|quarter|year)/i.test(f));
    const dimField = timeField || fields.find((f) => f !== fieldName && !/(id|amount|revenue|target|qty|count|price|rate|total)/i.test(f)) || fields[0] || fieldName;
    let wType = "table";
    if (isNum) wType = timeField ? "line" : "bar";
    else if (fields.length <= 2) wType = "kpi";

    this.snapshot(`从字段生成 ${wType}`);
    const pos = this._nextWidgetPos();
    const dims = { kpi: [220, 120], line: [420, 260], bar: [420, 260], table: [460, 260] }[wType] || [400, 240];
    const lbl = fm.label || fieldName;
    const w = {
      id: `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      type: wType,
      title: `${ds.name} · ${lbl}`,
      x: pos.x,
      y: pos.y,
      w: dims[0],
      h: dims[1],
      zIndex: this.widgets.length + 1,
      visible: true,
      locked: false,
      style: { unit: fm.unit || "", agg: fm.agg || "sum", ...getDefaultWidgetStyle(wType) },
      dataConfig: {
        datasetCode: ds.code,
        xField: dimField,
        yField: isNum ? fieldName : (fields.find((f) => /(amount|revenue|count|total|value)/i.test(f)) || fieldName),
        valueField: fieldName,
        columns: fields.slice(0, 6),
        agg: fm.agg || "sum",
      },
    };
    this.widgets.push(w);
    this.selectedId = w.id;
    await this.refreshData();
    showToast(`已生成「${w.title}」(${wType})`, "ok");
  }

  /** 获取科技装饰素材的默认名称与尺寸（v23.0 16 种纯 SVG 装饰） */
  _getDecoMeta(decoKind = "border_tech") {
    return getScreenDecorationMeta(decoKind);
  }

  /** 添加离线 SVG 科技装饰组件（支持点击插入、拖拽至画布精确坐标或直接拖入 Qt 容器） */
  addDecoration(decoKind = "border_tech", pos = null, opts = {}) {
    if (!this.dashboard) return;
    const meta = this._getDecoMeta(decoKind);
    this.snapshot(`插入装饰：${meta.title}`);
    const skin = getScreenSkinPreset(this.dashboard?.config?.canvas?.skinKey || "");
    const defCol = meta.color || skin?.color || "#38BDF8";
    const defAccent = skin?.accent || (decoKind === "sub_title_green" ? "#F59E0B" : decoKind.includes("gold") ? "#B8863B" : "#0EA5E9");
    const w = {
      id: `deco_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 4)}`,
      type: "decoration",
      title: meta.title,
      x: pos && Number.isFinite(pos.x) ? pos.x : 40 + (this.widgets.length % 5) * 24,
      y: pos && Number.isFinite(pos.y) ? pos.y : 40 + (this.widgets.length % 5) * 20,
      w: meta.w,
      h: meta.h,
      zIndex: opts.containerHit?.containerWidget ? this.widgets.length + 2 : (decoKind.startsWith("border") || decoKind === "pedestal_3d" || decoKind === "halo_ring" ? 1 : this.widgets.length + 2),
      visible: true,
      locked: false,
      style: {
        decoKind,
        color: defCol,
        accentColor: defAccent,
        text: decoKind.startsWith("sub_title") ? "核心指标概览" : decoKind === "status_corner" ? "异常告警" : "智慧运营指挥中心",
        subText: decoKind === "sub_title_bar" ? "OVERVIEW" : "",
        fontSize: decoKind.startsWith("sub_title") ? 14 : 20,
      },
      dataConfig: {},
    };
    this.widgets.push(w);
    const targetHit = opts.containerHit || null;
    if (targetHit && targetHit.containerWidget) {
      const cw = targetHit.containerWidget;
      w.parentId = cw.id;
      w.parentTab = targetHit.tabKey || this._getContainerActiveTab(cw);
      if (cw.type === "ctrl_layout_box") {
        const insIdx = opts.placement?.mode === "layout" && Number.isFinite(opts.placement.insertIndex)
          ? opts.placement.insertIndex
          : this.widgets.filter((x) => x.parentId === cw.id && x.id !== w.id).length;
        this._applyLayoutBoxInsertOrder(cw.id, w.id, insIdx);
        w.x = 0;
        w.y = 0;
        showToast(`已将装饰「${meta.title}」插入容器「${cw.title || cw.id}」位置 #${insIdx + 1}`, "ok");
      } else {
        const pl = opts.placement?.mode === "ghost" ? opts.placement : null;
        if (pl) {
          w.w = pl.w;
          w.h = pl.h;
          w.x = pl.x;
          w.y = pl.y;
        } else {
          this._fitWidgetIntoContainer(w, cw, targetHit.bodyEl, null, null);
        }
        showToast(`已将装饰「${meta.title}」放入容器「${cw.title || cw.id}」`, "ok");
      }
    }
    this.selectedId = w.id;
    this.multiSelected.clear();
    this.renderAll();
  }

  /** 个人复用模块收藏夹（保存选中/编组为可跨大屏随时插入的模板块） */
  renderSnippets() {
    const host = document.getElementById("biSnippetsList");
    if (!host) return;
    let list = [];
    try { list = JSON.parse(localStorage.getItem("report_bi_snippets") || "[]"); } catch { list = []; }
    if (!list.length) {
      host.innerHTML = `<div style="font-size:11px;color:var(--text-tertiary);padding:2px 4px;" title="右键编组/组件可收藏">—</div>`;
      return;
    }
    host.innerHTML = list.map((sn, i) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;padding:3px 6px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);font-size:11.5px;">
        <button type="button" class="btn btn-xs btn-ghost" data-sn-use="${i}" style="flex:1;text-align:left;justify-content:flex-start;padding:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="点击插入画布">★ ${String(sn.name || "模块").replace(/</g, "&lt;")} (${(sn.items || []).length})</button>
        <button type="button" class="btn btn-xs btn-ghost" data-sn-del="${i}" style="color:var(--danger);padding:0 3px;" title="删除收藏">✕</button>
      </div>`).join("");
    host.querySelectorAll("[data-sn-use]").forEach((b) => {
      b.onclick = () => this._insertSnippet(Number(b.dataset.snUse));
    });
    host.querySelectorAll("[data-sn-del]").forEach((b) => {
      b.onclick = () => {
        list.splice(Number(b.dataset.snDel), 1);
        localStorage.setItem("report_bi_snippets", JSON.stringify(list));
        this.renderSnippets();
      };
    });
  }

  _saveSelectionAsSnippet() {
    const ids = new Set(this.multiSelected);
    if (this.selectedId) ids.add(this.selectedId);
    const items = this.widgets.filter((w) => ids.has(w.id));
    if (!items.length) { showToast("请先选中要收藏的组件或编组", "info"); return; }
    const defName = items.length > 1 ? `组合模块(${items.length}项)` : (items[0].title || items[0].type);
    openQuickFormModal({
      title: "收藏为复用模块",
      fields: [{ name: "name", label: "模块名称", type: "text", value: defName, placeholder: "输入复用模块名称" }],
      onConfirm: (vals) => {
        const name = String(vals.name || "").trim();
        if (!name) { showToast("请输入模块名称", "warn"); return false; }
        const minX = Math.min(...items.map((w) => w.x));
        const minY = Math.min(...items.map((w) => w.y));
        const norm = items.map((w) => {
          const c = JSON.parse(JSON.stringify(w));
          c._dx = w.x - minX;
          c._dy = w.y - minY;
          return c;
        });
        let list = [];
        try { list = JSON.parse(localStorage.getItem("report_bi_snippets") || "[]"); } catch { list = []; }
        list.push({ name, items: norm });
        localStorage.setItem("report_bi_snippets", JSON.stringify(list.slice(-20)));
        this.renderSnippets();
        showToast(`已保存复用模块「${name}」`, "ok");
      },
    });
  }

  _insertSnippet(idx) {
    if (!this.dashboard) return;
    let list = [];
    try { list = JSON.parse(localStorage.getItem("report_bi_snippets") || "[]"); } catch { list = []; }
    const sn = list[idx];
    if (!sn || !Array.isArray(sn.items) || !sn.items.length) return;
    this.snapshot(`插入复用模块：${sn.name}`);
    const gid = sn.items.length > 1 ? `grp_${Date.now().toString(36).slice(-5)}` : undefined;
    const baseZ = Math.max(0, ...this.widgets.map((x) => x.zIndex || 1));
    this.multiSelected.clear();
    let firstId = null;
    sn.items.forEach((raw, k) => {
      const copy = JSON.parse(JSON.stringify(raw));
      copy.id = `w_${Date.now().toString(36)}_${k}_${Math.random().toString(36).slice(2, 4)}`;
      copy.x = 60 + Number(raw._dx || 0);
      copy.y = 60 + Number(raw._dy || 0);
      delete copy._dx;
      delete copy._dy;
      copy.zIndex = baseZ + k + 1;
      if (gid) copy.groupId = gid;
      else delete copy.groupId;
      this.widgets.push(copy);
      this.multiSelected.add(copy.id);
      if (!firstId) firstId = copy.id;
    });
    this.selectedId = firstId;
    this.refreshData();
    showToast(`已插入复用模块「${sn.name}」`, "ok");
  }

  /** 打开撤销历史时间轴弹窗，点击任意步瞬间跳转到该历史快照 */
  openHistoryTimelineModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biHistoryModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biHistoryModal";
    mask.className = "modal-backdrop open";
    const items = [...this.undoStack].map((it, idx) => ({
      idx,
      label: typeof it === "string" ? `步骤 #${idx + 1}` : (it.label || `步骤 #${idx + 1}`),
      ts: typeof it === "string" ? "" : (it.ts || ""),
    })).reverse();
    mask.innerHTML = `<div class="modal-card" style="width:420px;max-width:94vw;">
      <div class="modal-head"><h3>历史操作时间轴 (${items.length})</h3><button type="button" class="btn btn-xs btn-ghost" id="bihClose">✕</button></div>
      <div class="modal-body" style="max-height:300px;overflow:auto;display:grid;gap:5px;">
        ${items.length ? items.map((it) => `
          <div style="display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border:1px solid var(--border-subtle);border-radius:5px;background:var(--bg-surface);font-size:12px;">
            <span><b>#${it.idx + 1}</b> ${it.label.replace(/</g, "&lt;")} <span class="mono" style="color:var(--text-tertiary);font-size:10.5px;">${it.ts}</span></span>
            <button type="button" class="btn btn-xs btn-primary" data-bih-idx="${it.idx}">恢复至此步</button>
          </div>`).join("") : `<div class="empty-tip" style="padding:16px 0;">暂无历史记录</div>`}
      </div>
      <div class="modal-foot"><button type="button" class="btn btn-xs" id="bihDone">关闭</button></div>
    </div>`;
    document.body.appendChild(mask);
    mask.querySelector("#bihClose").onclick = () => mask.remove();
    mask.querySelector("#bihDone").onclick = () => mask.remove();
    mask.querySelectorAll("[data-bih-idx]").forEach((btn) => {
      btn.onclick = () => {
        const targetIdx = Number(btn.dataset.bihIdx);
        const target = this.undoStack[targetIdx];
        if (!target) return;
        const rawState = typeof target === "string" ? target : target.state;
        this.redoStack.push({ state: JSON.stringify(this.getDraftConfig()), label: "当前态", ts: new Date().toLocaleTimeString().slice(0, 8) });
        this.undoStack = this.undoStack.slice(0, targetIdx);
        this.dashboard.config = JSON.parse(rawState);
        this._normalizePagesAndWidgets();
        mask.remove();
        this.renderAll();
        showToast("已回溯到选定历史节点", "ok");
      };
    });
  }

  /** 启动各组件独立定时刷新策略（w.refreshSec > 0） */
  _syncWidgetRefreshTimers() {
    (this._refreshTimers || []).forEach((tid) => clearInterval(tid));
    this._refreshTimers = [];
    if (!this.dashboard) return;
    this.widgets.forEach((w) => {
      const sec = Number(w.refreshSec || 0);
      if (sec <= 0 || w.visible === false) return;
      const tid = setInterval(async () => {
        if (!document.getElementById("view-screenDesigner")?.classList.contains("active")) return;
        if (!this.dashboard) return;
        try {
          const res = await api.fetchDashboardData(this.dashboard.id, this.linkParams, this.dashboard.config);
          this.datasetsMap = res.datasets || this.datasetsMap;
          const cardBody = document.querySelector(`#biCanvas .bi-widget[data-wid="${w.id}"] .bi-widget-body`);
          if (cardBody) {
            this._disposeCanvasResources(cardBody);
            renderBiWidget(cardBody, w, this._getEffectiveDatasetsMap(), { linkParams: this.linkParams });
          }
        } catch { /* ignore */ }
      }, Math.max(3, sec) * 1000);
      this._refreshTimers.push(tid);
    });
  }

  /** 渲染右下角画布缩略图导航小地图（固定在 #biStageShell 右下角，点击或拖动任意位置精准控制主窗口显示） */
  _renderMinimap() {
    const shell = document.getElementById("biStageShell") || document.getElementById("biStageWrap");
    const stage = document.getElementById("biStageWrap");
    if (!shell || !stage) return;
    shell.querySelector(".bi-minimap")?.remove();
    if (!this.showMinimap || !this.dashboard) return;
    const c = (this.dashboard.config && this.dashboard.config.canvas) || { width: 1280, height: 740 };
    if (c.layoutMode === "responsive") return;
    const cw = Math.max(200, Number(c.width || 1280));
    const ch = Math.max(150, Number(c.height || 740));
    const mmW = 164, mmH = 98, pad = 6;
    const scale = Math.min((mmW - pad * 2) / cw, (mmH - pad * 2) / ch);
    const ox = Math.round((mmW - cw * scale) / 2);
    const oy = Math.round((mmH - ch * scale) / 2);
    this._minimapMeta = { cw, ch, scale, ox, oy };

    const mm = document.createElement("div");
    mm.className = "bi-minimap";
    mm.title = "缩略导航图（点击或拖动控制当前视口位置）";
    const itemsHtml = this.widgets
      .filter((w) => w.visible !== false && !w.parentId)
      .map((w) => {
        const isSel = w.id === this.selectedId || this.multiSelected.has(w.id);
        return `<div class="bi-minimap-item ${isSel ? "is-sel" : ""}" style="left:${Math.round(ox + w.x * scale)}px;top:${Math.round(oy + w.y * scale)}px;width:${Math.max(4, Math.round(w.w * scale))}px;height:${Math.max(3, Math.round(w.h * scale))}px;"></div>`;
      })
      .join("");
    mm.innerHTML = `<div class="bi-minimap-canvas" style="left:${ox}px;top:${oy}px;width:${Math.round(cw * scale)}px;height:${Math.round(ch * scale)}px;"></div>${itemsHtml}<div class="bi-minimap-vp"></div>`;

    const panToEvent = (ev) => {
      const r = mm.getBoundingClientRect();
      const canvasX = Math.max(0, Math.min(cw, (ev.clientX - r.left - ox) / scale));
      const canvasY = Math.max(0, Math.min(ch, (ev.clientY - r.top - oy) / scale));
      const z = this.zoom || 0.6;
      const maxSL = Math.max(0, stage.scrollWidth - stage.clientWidth);
      const maxST = Math.max(0, stage.scrollHeight - stage.clientHeight);
      stage.scrollLeft = Math.max(0, Math.min(maxSL, Math.round(this._canvasOffsetX + canvasX * z - stage.clientWidth / 2)));
      stage.scrollTop = Math.max(0, Math.min(maxST, Math.round(this._canvasOffsetY + canvasY * z - stage.clientHeight / 2)));
      this._renderBiRulers();
      this._updateMinimapViewport();
    };
    mm.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      panToEvent(e);
      const onMove = (mv) => panToEvent(mv);
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
    shell.appendChild(mm);
    this._updateMinimapViewport();
  }

  /** 仅轻量化更新小地图当前黄色视口框位置（不销毁小地图，保证点击与拖动绝对丝滑） */
  _updateMinimapViewport() {
    const shell = document.getElementById("biStageShell") || document.getElementById("biStageWrap");
    const stage = document.getElementById("biStageWrap");
    const vpEl = shell?.querySelector(".bi-minimap-vp");
    const meta = this._minimapMeta;
    if (!stage || !vpEl || !meta) return;
    const z = this.zoom || 0.6;
    const visLeft = (stage.scrollLeft - this._canvasOffsetX) / z;
    const visTop = (stage.scrollTop - this._canvasOffsetY) / z;
    const visW = stage.clientWidth / z;
    const visH = stage.clientHeight / z;
    const cLeft = Math.max(0, Math.min(meta.cw, visLeft));
    const cTop = Math.max(0, Math.min(meta.ch, visTop));
    const cRight = Math.max(cLeft, Math.min(meta.cw, visLeft + visW));
    const cBottom = Math.max(cTop, Math.min(meta.ch, visTop + visH));
    vpEl.style.left = `${Math.round(meta.ox + cLeft * meta.scale)}px`;
    vpEl.style.top = `${Math.round(meta.oy + cTop * meta.scale)}px`;
    vpEl.style.width = `${Math.max(10, Math.round((cRight - cLeft) * meta.scale))}px`;
    vpEl.style.height = `${Math.max(8, Math.round((cBottom - cTop) * meta.scale))}px`;
  }

  /** 渲染编组/多选统一外接框与四角等比缩放控制点 */
  _renderGroupResizeBox(canvas) {
    canvas.querySelector(".bi-group-box")?.remove();
    if (!this.dashboard || (this.dashboard.config?.canvas || {}).layoutMode === "responsive") return;
    if (this.multiSelected.size < 2) return;
    // 剔除祖先容器已在 multiSelected 内的子组件，防止父子重复与局部坐标混入全局包围盒
    const list = this.widgets.filter((w) => {
      if (!this.multiSelected.has(w.id) || w.visible === false) return false;
      let p = w.parentId;
      while (p) {
        if (this.multiSelected.has(p)) return false;
        p = this.widgets.find((x) => x.id === p)?.parentId;
      }
      return true;
    });
    if (list.length < 2) return;
    // 跨不同父容器或弹性自动布局容器(ctrl_layout_box)内的子组件不支持自由包围盒缩放
    const commonParentId = list[0].parentId || "";
    if (list.some((w) => (w.parentId || "") !== commonParentId)) return;
    if (commonParentId) {
      const parentW = this.widgets.find((x) => x.id === commonParentId);
      if (parentW?.type === "ctrl_layout_box") return;
    }

    // 统一按画布真实渲染矩形计算包围盒（兼容容器内相对坐标与画布缩放）
    const cRect = canvas.getBoundingClientRect();
    const z = this.zoom || 1;
    const rects = list
      .map((w) => {
        const node = canvas.querySelector(`.bi-widget[data-wid="${w.id}"]`);
        if (!node || node.style.display === "none") return null;
        const r = node.getBoundingClientRect();
        if (!r.width && !r.height) return null;
        return {
          w,
          node,
          x: (r.left - cRect.left) / z,
          y: (r.top - cRect.top) / z,
          width: r.width / z,
          height: r.height / z,
        };
      })
      .filter(Boolean);
    if (rects.length < 2) return;

    const minX = Math.min(...rects.map((r) => r.x));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxR = Math.max(...rects.map((r) => r.x + r.width));
    const maxB = Math.max(...rects.map((r) => r.y + r.height));
    const bx = Math.round(minX), by = Math.round(minY), bw = Math.max(20, Math.round(maxR - minX)), bh = Math.max(20, Math.round(maxB - minY));

    const box = document.createElement("div");
    box.className = "bi-group-box";
    box.style.left = `${bx}px`;
    box.style.top = `${by}px`;
    box.style.width = `${bw}px`;
    box.style.height = `${bh}px`;
    const isRealGroup = Boolean(list[0]?.groupId) && list.every((it) => it.groupId === list[0].groupId);
    const tagHtml = isRealGroup ? `<div class="bi-group-box-tag">组合 (${list.length})</div>` : "";
    box.innerHTML = tagHtml + ["nw", "ne", "sw", "se"].map((d) => `<div class="bi-grp-hdl ${d}" data-gdir="${d}" title="拖角同步等比缩放选中组合"></div>`).join("");

    box.querySelectorAll("[data-gdir]").forEach((hdl) => {
      hdl.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const dir = hdl.dataset.gdir;
        const sx = e.clientX, sy = e.clientY;
        const hostOffsetX = commonParentId ? (rects[0].x - rects[0].w.x) : 0;
        const hostOffsetY = commonParentId ? (rects[0].y - rects[0].w.y) : 0;
        const snapList = rects.filter((r) => !r.w.locked).map((r) => ({
          w: r.w,
          rx: (r.x - bx) / bw,
          ry: (r.y - by) / bh,
          rw: r.width / bw,
          rh: r.height / bh,
          node: r.node,
        }));
        if (!snapList.length) return;
        this.snapshot("等比缩放组合组件");
        const onMove = (mv) => {
          const dx = (mv.clientX - sx) / (this.zoom || 1);
          const dy = (mv.clientY - sy) / (this.zoom || 1);
          let nx = bx, ny = by, nw = bw, nh = bh;
          if (dir.includes("e")) nw = Math.max(80, Math.round(bw + dx));
          if (dir.includes("s")) nh = Math.max(50, Math.round(bh + dy));
          if (dir.includes("w")) { nw = Math.max(80, Math.round(bw - dx)); nx = Math.max(0, bx + (bw - nw)); }
          if (dir.includes("n")) { nh = Math.max(50, Math.round(bh - dy)); ny = Math.max(0, by + (bh - nh)); }
          box.style.left = `${nx}px`; box.style.top = `${ny}px`;
          box.style.width = `${nw}px`; box.style.height = `${nh}px`;
          snapList.forEach((it) => {
            it.w.x = Math.max(0, Math.round(nx + it.rx * nw - hostOffsetX));
            it.w.y = Math.max(0, Math.round(ny + it.ry * nh - hostOffsetY));
            it.w.w = Math.max(48, Math.round(it.rw * nw));
            it.w.h = Math.max(24, Math.round(it.rh * nh));
            if (it.node) {
              it.node.style.left = `${it.w.x}px`;
              it.node.style.top = `${it.w.y}px`;
              it.node.style.width = `${it.w.w}px`;
              it.node.style.height = `${it.w.h}px`;
            }
          });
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
    });
    canvas.appendChild(box);
  }

  /** 借鉴 Qt Designer：将当前多选组件一键装入水平/垂直/网格弹性布局容器 */
  wrapSelectionInLayout(dir = "row") {
    if (!this.dashboard) return null;
    const ids = new Set(this.multiSelected || []);
    if (this.selectedId) ids.add(this.selectedId);
    const selList = this.widgets.filter((w) => ids.has(w.id) && !w.locked);
    if (selList.length < 2) {
      showToast("请先框选至少 2 个未锁定组件", "info");
      return null;
    }
    const commonParentId = selList[0].parentId || null;
    const commonParentTab = selList[0].parentTab || null;
    const targets = selList.filter((x) => (x.parentId || null) === commonParentId);
    if (targets.length < 2) {
      showToast("请选择同一层级下的组件装入布局容器", "warn");
      return null;
    }
    const ordered = [...targets].sort((a, b) =>
      dir === "row"
        ? (Number(a.x || 0) - Number(b.x || 0)) || (Number(a.y || 0) - Number(b.y || 0))
        : (Number(a.y || 0) - Number(b.y || 0)) || (Number(a.x || 0) - Number(b.x || 0))
    );
    const labelMap = { row: "水平弹性布局", column: "垂直弹性布局", grid: "网格布局" };
    this.snapshot(`一键装入${labelMap[dir] || "布局"}`);
    const minX = Math.min(...ordered.map((t2) => Number(t2.x || 0)));
    const minY = Math.min(...ordered.map((t2) => Number(t2.y || 0)));
    const maxX = Math.max(...ordered.map((t2) => Number(t2.x || 0) + Number(t2.w || 200)));
    const maxY = Math.max(...ordered.map((t2) => Number(t2.y || 0) + Number(t2.h || 80)));
    const cId = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const cols = dir === "grid" ? Math.min(3, Math.max(2, Math.ceil(Math.sqrt(ordered.length)))) : 2;
    const contW = {
      id: cId,
      type: "ctrl_layout_box",
      title: labelMap[dir] || "弹性布局",
      x: Math.max(8, minX - 8),
      y: Math.max(8, minY - 8),
      w: Math.max(280, maxX - minX + 16),
      h: Math.max(120, maxY - minY + 16),
      zIndex: Math.max(1, Math.min(...ordered.map((t2) => Number(t2.zIndex || 2)))),
      visible: true,
      locked: false,
      ...(commonParentId ? { parentId: commonParentId, parentTab: commonParentTab || "default" } : {}),
      style: { ...getDefaultWidgetStyle("ctrl_layout_box"), direction: dir, gap: 8, ...(dir === "grid" ? { columns: cols } : {}) },
      dataConfig: {},
    };
    this.widgets.push(contW);
    ordered.forEach((tw, idx) => {
      tw.parentId = cId;
      tw.parentTab = "default";
      tw.layoutOrder = idx;
      tw.x = 0;
      tw.y = 0;
    });
    this.multiSelected.clear();
    this.selectedId = cId;
    this.renderAll();
    showToast(`已将 ${ordered.length} 个组件装入「${contW.title}」`, "ok");
    return contW;
  }

  /** 借鉴 Qt Creator Locator：跨全页与全弹窗检索组件（匹配标题 / ID / objectName / 类型 / 绑定内存变量） */
  _searchAllPageWidgets(query = "") {
    const kw = String(query || "").trim().toLowerCase();
    const pages = Array.isArray(this.pages) && this.pages.length
      ? this.pages
      : [{ name: "主页面", widgets: this.widgets || [] }];
    const out = [];
    pages.forEach((pg, pageIdx) => {
      const ws = Array.isArray(pg?.widgets) ? pg.widgets : [];
      const wMap = new Map(ws.map((x) => [x.id, x]));
      const findDlg = (wObj) => {
        let cur = wObj;
        let g = 0;
        while (cur && g++ < 16) {
          if (cur.type === "ctrl_dialog") return cur;
          cur = cur.parentId ? wMap.get(cur.parentId) : null;
        }
        return null;
      };
      ws.forEach((w) => {
        const dlg = findDlg(w);
        const hay = `${w.title || ""} ${w.id || ""} ${w.objectName || ""} ${w.type || ""} ${w.style?.bindVar || ""} ${pg?.name || ""}`.toLowerCase();
        if (!kw || hay.includes(kw)) {
          out.push({
            widget: w,
            pageIdx,
            pageName: pg?.name || `第 ${pageIdx + 1} 页`,
            dialogId: dlg ? dlg.id : null,
            dialogTitle: dlg ? String(dlg.title || dlg.id) : "",
          });
        }
      });
    });
    return out;
  }

  /** 跨子页/跨弹窗一键跳转并高亮选中指定组件 */
  locateWidgetAcrossPages(pageIdx, widgetId) {
    if (!this.dashboard || !widgetId) return false;
    const pIdx = Math.max(0, Math.min((this.pages?.length || 1) - 1, Number(pageIdx || 0)));
    if (pIdx !== this.activePageIdx) {
      this.activePageIdx = pIdx;
      this.activeDesignDialogId = null;
    }
    const target = (this.widgets || []).find((x) => x.id === widgetId);
    if (!target) return false;
    const ownerDlgId = this._findOwningDialogId(target);
    this.activeDesignDialogId = ownerDlgId;
    this.multiSelected.clear();
    this.selectedId = target.id;
    this.renderAll();
    requestAnimationFrame(() => {
      const node = document.querySelector(`#biCanvas .bi-widget[data-wid="${CSS.escape(target.id)}"]`);
      node?.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "center" });
    });
    return true;
  }

  /** 弹出 Qt Creator Locator 风格跨页/跨弹窗对象快速定位浮窗 (Ctrl+Shift+O) */
  openWidgetLocatorModal() {
    document.getElementById("biWidgetLocatorMask")?.remove();
    if (!this.dashboard) return;
    const escL = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const mask = document.createElement("div");
    mask.id = "biWidgetLocatorMask";
    mask.className = "bi-locator-mask";
    mask.innerHTML = `
      <div class="bi-locator-box">
        <input type="text" class="bi-locator-inp" id="biLocatorInp" placeholder="搜索全页/弹窗组件：标题、ID、对象名、类型或绑定变量..." autocomplete="off" />
        <div class="bi-locator-list" id="biLocatorList"></div>
      </div>`;
    document.body.appendChild(mask);
    const inp = mask.querySelector("#biLocatorInp");
    const listEl = mask.querySelector("#biLocatorList");
    let items = [];
    let curIdx = 0;

    const cleanup = () => {
      mask.remove();
      window.removeEventListener("keydown", onKey, true);
    };
    const renderList = () => {
      items = this._searchAllPageWidgets(inp.value).slice(0, 30);
      curIdx = Math.max(0, Math.min(curIdx, Math.max(0, items.length - 1)));
      listEl.innerHTML = items.length
        ? items.map((it, i) => {
            const w = it.widget;
            const bVar = w.style?.bindVar ? `<span class="bi-loc-tag is-var mono">📦 ${escL(w.style.bindVar)}</span>` : "";
            const dTag = it.dialogId ? `<span class="bi-loc-tag is-dlg">❏ ${escL(it.dialogTitle.slice(0, 12))}</span>` : "";
            const pTag = this.pages.length > 1 ? `<span class="bi-loc-tag">P${it.pageIdx + 1}</span>` : "";
            return `<button type="button" class="bi-locator-item ${i === curIdx ? "active" : ""}" data-loc-i="${i}">
              <span class="bi-loc-name">${escL(w.title || w.objectName || w.id)}</span>
              <span class="bi-loc-meta">${bVar}${dTag}${pTag}<span class="mono" style="opacity:.6;">${escL(w.type)}</span></span>
            </button>`;
          }).join("")
        : `<div class="empty-cell" style="padding:14px;">无匹配组件</div>`;
      listEl.querySelectorAll("[data-loc-i]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = items[Number(btn.dataset.locI)];
          cleanup();
          if (hit) this.locateWidgetAcrossPages(hit.pageIdx, hit.widget.id);
        });
      });
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cleanup(); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); curIdx = (curIdx + 1) % Math.max(1, items.length); renderList(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); curIdx = (curIdx - 1 + Math.max(1, items.length)) % Math.max(1, items.length); renderList(); }
      else if (ev.key === "Enter" && items[curIdx]) {
        ev.preventDefault();
        const hit = items[curIdx];
        cleanup();
        this.locateWidgetAcrossPages(hit.pageIdx, hit.widget.id);
      }
    };
    mask.addEventListener("mousedown", (e) => { if (e.target === mask) cleanup(); });
    inp.addEventListener("input", () => { curIdx = 0; renderList(); });
    window.addEventListener("keydown", onKey, true);
    renderList();
    inp.focus();
  }

  /** 向上查找组件归属的页面内弹窗 ID（自身为 ctrl_dialog 或处于某 ctrl_dialog 内部时返回其 id，否则 null） */
  _findOwningDialogId(wObj) {
    let cur = wObj;
    let guard = 0;
    while (cur && guard++ < 16) {
      if (cur.type === "ctrl_dialog") return cur.id;
      cur = cur.parentId ? this.widgets.find((x) => x.id === cur.parentId) : null;
    }
    return null;
  }

  /** 设计态切换弹窗聚焦编辑模式：null = 返回干净主画布，dialogId = 仅显示该弹窗并加聚焦遮罩 */
  setActiveDesignDialog(dialogId = null) {
    const valid = dialogId && this.widgets.some((w) => w.id === dialogId && w.type === "ctrl_dialog") ? dialogId : null;
    if (this.activeDesignDialogId === valid) return;
    this.activeDesignDialogId = valid;
    if (valid) {
      this.selectedId = valid;
      this.multiSelected.clear();
    } else if (this.selectedId) {
      const sel = this.widgets.find((w) => w.id === this.selectedId);
      if (sel && this._findOwningDialogId(sel)) {
        const firstMain = this.widgets.find((w) => !this._findOwningDialogId(w));
        this.selectedId = firstMain?.id || null;
        this.multiSelected.clear();
      }
    }
    this.renderCanvas();
    this.renderPagesBar();
    this.renderLayers();
    this.renderInspector();
  }

  renderPagesBar() {
    const bar = document.getElementById("biPagesBar");
    if (!bar || !this.dashboard) return;
    const pgs = this.pages;
    const _escTab = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const pageDialogs = (this.widgets || []).filter((w) => w.type === "ctrl_dialog" && w.visible !== false);
    if (this.activeDesignDialogId && !pageDialogs.some((d) => d.id === this.activeDesignDialogId)) {
      this.activeDesignDialogId = null;
    }
    const dlgBarHtml = !this.interactiveTestMode && pageDialogs.length
      ? `<span class="bi-dlg-bar-sep"></span><span class="bi-dlg-bar-group" title="设计态默认收起弹窗避免遮挡主画面，点击胶囊单独聚焦编辑某一弹窗">
          <button type="button" class="bi-dlg-pill ${!this.activeDesignDialogId ? "active" : ""}" data-dlg-focus="">主画布</button>
          ${pageDialogs.map((d) => {
            const lbl = String(d.title || d.id).replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
            const isAct = this.activeDesignDialogId === d.id;
            return `<button type="button" class="bi-dlg-pill ${isAct ? "active" : ""}" data-dlg-focus="${_escTab(d.id)}" title="独占聚焦编辑弹窗：${_escTab(lbl)}">❏ ${_escTab(lbl)}</button>`;
          }).join("")}
        </span>`
      : "";
    const testVarMonHtml = this.interactiveTestMode
      ? `<span class="bi-dlg-bar-sep"></span><button type="button" class="bi-dlg-pill ${this._varMonitorOpen ? "active" : ""}" id="btnBiVarMonitor" title="查看与实时修改当前本屏/全局内存变量">📦 内存变量监视</button>`
      : "";
    const hiddenCnt = (this.widgets || []).filter((w) => w.visible === false).length;
    const lockedCnt = (this.widgets || []).filter((w) => Boolean(w.locked)).length;
    const zoomPct = Math.round((this.zoom || 0.8) * 100);
    const statusZoomHtml = `
      <span class="bi-bottom-status">
        <button type="button" class="bi-hidden-pill" id="btnBiShowHidden" style="${hiddenCnt > 0 ? "" : "display:none;"}" title="点击一键恢复显示本页全部已隐藏组件（可撤销）">👁 隐藏 ${hiddenCnt}</button>
        <button type="button" class="bi-locked-pill" id="btnBiUnlockAll" style="${lockedCnt > 0 ? "" : "display:none;"}" title="点击一键解锁本页全部已锁定组件（可撤销）">🔒 锁定 ${lockedCnt}</button>
        <span class="bi-bottom-geom mono" id="biBottomGeomHud">${this._formatBottomGeomText()}</span>
        <span class="bi-bottom-zoom">
          <button type="button" class="bi-bz-btn" id="btnBiZoomOut" title="缩小 (Ctrl+-)">−</button>
          <input type="range" class="bi-bz-slider" id="biZoomSlider" min="25" max="200" step="5" value="${Math.max(25, Math.min(200, zoomPct))}" title="拖动缩放画布" />
          <button type="button" class="bi-bz-pct mono" id="btnBiZoomPct" title="点击恢复 100%">${zoomPct}%</button>
          <button type="button" class="bi-bz-btn" id="btnBiZoomIn" title="放大 (Ctrl++)">+</button>
          <button type="button" class="bi-bz-btn ${this.zoomMode === "fit" ? "active" : ""}" id="btnBiZoomFit" title="自适应画布">Fit</button>
        </span>
      </span>`;
    bar.innerHTML =
      pgs
        .map((p, i) => `<button class="sheet-tab ${i === this.activePageIdx ? "active" : ""}" data-pidx="${i}">${_escTab(p.name)}</button>`)
        .join("") + `<button class="btn btn-xs" id="btnBiAddPage">${t("bi.addPage")}</button>${dlgBarHtml}${testVarMonHtml}${statusZoomHtml}`;
    document.getElementById("btnBiVarMonitor")?.addEventListener("click", () => this.toggleVarMonitorPanel());
    document.getElementById("btnBiShowHidden")?.addEventListener("click", () => this.restoreAllHiddenWidgets());
    document.getElementById("btnBiUnlockAll")?.addEventListener("click", () => this.unlockAllWidgets());
    document.getElementById("btnBiZoomOut")?.addEventListener("click", () => {
      this.setZoom(Math.max(0.25, Number(((this.zoom || 0.8) - 0.1).toFixed(2))), { mode: "custom" });
    });
    document.getElementById("btnBiZoomIn")?.addEventListener("click", () => {
      this.setZoom(Math.min(2.5, Number(((this.zoom || 0.8) + 0.1).toFixed(2))), { mode: "custom" });
    });
    document.getElementById("btnBiZoomPct")?.addEventListener("click", () => {
      this.setZoom(1.0, { mode: "1" });
    });
    document.getElementById("btnBiZoomFit")?.addEventListener("click", () => {
      this.zoomMode = "fit";
      this._fitZoomInitialized = false;
      this.applyCanvasScale({ recalcFit: true, resetScroll: true });
    });
    document.getElementById("biZoomSlider")?.addEventListener("input", (e) => {
      const z = Math.max(0.25, Math.min(2.0, Number(e.target.value || 100) / 100));
      this.setZoom(z, { mode: "custom" });
    });
    bar.querySelectorAll("[data-pidx]").forEach((btn) => {
      btn.title = "点击切换 · 双击重命名 · 右键管理子页（复制/排序/删除）";
      btn.addEventListener("click", () => {
        this._hideBiContextMenu();
        this.activePageIdx = Number(btn.dataset.pidx);
        this.activeDesignDialogId = null;
        this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
        this.multiSelected.clear();
        this._groupDrillId = null;
        this.linkParams = {};
        this.renderAll();
      });
      btn.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const pi = Number(btn.dataset.pidx);
        const curName = pgs[pi]?.name || `第 ${pi + 1} 页`;
        openQuickFormModal({
          title: "重命名子页",
          okText: "保存",
          fields: [{ name: "name", label: "子页名称", type: "text", value: curName }],
          onConfirm: (vals) => {
            if (this.renamePage(pi, vals.name)) showToast(`子页已重命名为「${vals.name.trim()}」`, "ok");
          },
        });
      });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._showPageTabContextMenu(Number(btn.dataset.pidx), e.clientX, e.clientY);
      });
    });
    bar.querySelectorAll("[data-dlg-focus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._hideBiContextMenu();
        const did = btn.dataset.dlgFocus || null;
        // 再次点击当前已聚焦的弹窗胶囊可直接退回主画布
        this.setActiveDesignDialog(did && did === this.activeDesignDialogId ? null : did);
      });
    });
    document.getElementById("btnBiAddPage")?.addEventListener("click", () => {
      this._hideBiContextMenu();
      this.snapshot();
      pgs.push({ name: `第 ${pgs.length + 1} 页`, widgets: [] });
      this.activePageIdx = pgs.length - 1;
      this.activeDesignDialogId = null;
      this.selectedId = null;
      this.multiSelected.clear();
      this._groupDrillId = null;
      this.linkParams = {};
      this.renderAll();
    });
  }

  /** 修正全屏 interactions 中 switch_page 指向的子页索引（支持插页/调序/删页后零断链） */
  _remapSwitchPageInteractions(mapperFn) {
    const ixList = this.dashboard?.config?.interactions;
    if (!Array.isArray(ixList)) return;
    ixList.forEach((ix) => {
      if (!ix || ix.slot !== "switch_page" || !ix.params) return;
      const key = ix.params.pageIndex !== undefined ? "pageIndex" : (ix.params.pageIdx !== undefined ? "pageIdx" : null);
      if (!key || ix.params[key] === "" || ix.params[key] === null) return;
      const oldIdx = Number(ix.params[key]);
      if (!Number.isInteger(oldIdx)) return;
      const nextIdx = mapperFn(oldIdx);
      if (Number.isInteger(nextIdx) && nextIdx >= 0) ix.params[key] = nextIdx;
    });
  }

  /** 重命名指定子页 */
  renamePage(idx, nextName) {
    const pgs = this.pages || [];
    const nm = String(nextName || "").trim().slice(0, 32);
    if (!pgs[idx] || !nm) return false;
    this.snapshot(`重命名子页：${nm}`);
    pgs[idx].name = nm;
    this.renderPagesBar?.();
    return true;
  }

  /** 复制整个子页（深拷贝全页组件、重分配唯一 ID/对象名、克隆页内联动并自动修正后续 switch_page 索引） */
  duplicatePage(idx) {
    const pgs = this.pages || [];
    const srcPg = pgs[idx];
    if (!srcPg) return -1;
    this.snapshot(`复制子页：${srcPg.name || `第 ${idx + 1} 页`}`);
    const idMap = new Map();
    const grpMap = new Map();
    const ts = Date.now().toString(36);
    const usedObjNames = new Set(pgs.flatMap((p) => (p.widgets || []).map((w) => w.objectName).filter(Boolean)));
    const allocObjName = (base) => {
      if (!base) return undefined;
      let k = 1;
      let cand = `${base}_p2`;
      while (usedObjNames.has(cand)) cand = `${base}_p${++k}`;
      usedObjNames.add(cand);
      return cand;
    };
    const srcWs = srcPg.widgets || [];
    srcWs.forEach((w, i) => {
      idMap.set(w.id, `w_${ts}_dp${i}_${Math.random().toString(36).slice(2, 5)}`);
      if (w.groupId && !grpMap.has(w.groupId)) grpMap.set(w.groupId, `grp_${ts}_dp${i}`);
    });
    const clonedWs = srcWs.map((w) => {
      const cp = JSON.parse(JSON.stringify(w));
      cp.id = idMap.get(w.id);
      if (cp.parentId && idMap.has(cp.parentId)) cp.parentId = idMap.get(cp.parentId);
      if (cp.groupId && grpMap.has(cp.groupId)) cp.groupId = grpMap.get(cp.groupId);
      if (cp.objectName) cp.objectName = allocObjName(cp.objectName);
      return cp;
    });

    const insertAt = idx + 1;
    this._remapSwitchPageInteractions((oldIdx) => (oldIdx >= insertAt ? oldIdx + 1 : oldIdx));
    pgs.splice(insertAt, 0, { name: `${srcPg.name || `第 ${idx + 1} 页`} (副本)`, widgets: clonedWs });

    // 克隆完全位于源页内部的信号-槽联动
    if (Array.isArray(this.dashboard?.config?.interactions)) {
      const extra = [];
      this.dashboard.config.interactions.forEach((ix, i) => {
        if (ix && idMap.has(ix.sourceId) && idMap.has(ix.targetId)) {
          const cIx = JSON.parse(JSON.stringify(ix));
          cIx.id = `ix_${ts}_dp${i}_${Math.random().toString(36).slice(2, 4)}`;
          cIx.sourceId = idMap.get(ix.sourceId);
          cIx.targetId = idMap.get(ix.targetId);
          extra.push(cIx);
        }
      });
      if (extra.length) this.dashboard.config.interactions.push(...extra);
    }

    this.activePageIdx = insertAt;
    this.activeDesignDialogId = null;
    this.selectedId = clonedWs[0]?.id || null;
    this.multiSelected.clear();
    this.renderAll?.();
    return insertAt;
  }

  /** 左右调整子页顺序（同时自动互换 switch_page 联动中的目标页索引） */
  movePage(idx, dir) {
    const pgs = this.pages || [];
    const target = idx + (dir < 0 ? -1 : 1);
    if (idx < 0 || idx >= pgs.length || target < 0 || target >= pgs.length) return false;
    this.snapshot(`移动子页顺序`);
    const tmp = pgs[idx];
    pgs[idx] = pgs[target];
    pgs[target] = tmp;
    this._remapSwitchPageInteractions((oldIdx) => (oldIdx === idx ? target : (oldIdx === target ? idx : oldIdx)));
    if (this.activePageIdx === idx) this.activePageIdx = target;
    else if (this.activePageIdx === target) this.activePageIdx = idx;
    this.renderPagesBar?.();
    return true;
  }

  /** 删除指定子页（至少保留 1 页，并自动修正后续 switch_page 联动索引） */
  deletePage(idx) {
    const pgs = this.pages || [];
    if (pgs.length <= 1 || idx < 0 || idx >= pgs.length) return false;
    const removedName = pgs[idx].name || `第 ${idx + 1} 页`;
    this.snapshot(`删除子页：${removedName}`);
    pgs.splice(idx, 1);
    this._remapSwitchPageInteractions((oldIdx) => {
      if (oldIdx === idx) return 0;
      return oldIdx > idx ? oldIdx - 1 : oldIdx;
    });
    if (this.activePageIdx >= pgs.length) this.activePageIdx = pgs.length - 1;
    else if (this.activePageIdx > idx) this.activePageIdx--;
    this.activeDesignDialogId = null;
    this.selectedId = (this.widgets[0] && this.widgets[0].id) || null;
    this.multiSelected.clear();
    this.renderAll?.();
    return true;
  }

  /** 弹出底栏子页标签右键管理菜单 */
  _showPageTabContextMenu(idx, clientX, clientY) {
    this._hideBiContextMenu();
    const pgs = this.pages || [];
    if (!pgs[idx]) return;
    const menu = document.createElement("div");
    menu.id = "biContextMenu";
    menu.className = "context-menu open";
    const items = [
      { id: "pg_ren", label: "重命名子页…" },
      { id: "pg_dup", label: "⧉ 复制整页（含组件与联动）" },
      { sep: true },
      { id: "pg_left", label: "← 向左移动", disabled: idx <= 0 },
      { id: "pg_right", label: "→ 向右移动", disabled: idx >= pgs.length - 1 },
      { sep: true },
      { id: "pg_del", label: "✕ 删除此子页", danger: true, disabled: pgs.length <= 1 },
    ];
    menu.innerHTML = items.map((it) =>
      it.sep
        ? '<div class="ctx-sep"></div>'
        : `<button type="button" class="ctx-item ${it.danger ? "danger" : ""}" data-pctx="${it.id}" ${it.disabled ? "disabled" : ""}><span>${it.label}</span></button>`
    ).join("");
    document.body.appendChild(menu);
    const mw = menu.offsetWidth || 190;
    const mh = menu.offsetHeight || 200;
    menu.style.left = `${Math.max(6, Math.min(clientX, window.innerWidth - mw - 8))}px`;
    menu.style.top = `${Math.max(6, Math.min(clientY - mh, window.innerHeight - mh - 8))}px`;
    const closeOnOut = (ev) => { if (!menu.contains(ev.target)) this._hideBiContextMenu(); };
    this._biCtxCloseHandler = closeOnOut;
    window.addEventListener("mousedown", closeOnOut, true);

    menu.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-pctx]");
      if (!b || b.disabled) return;
      const act = b.dataset.pctx;
      this._hideBiContextMenu();
      const pgName = pgs[idx]?.name || `第 ${idx + 1} 页`;
      if (act === "pg_ren") {
        openQuickFormModal({
          title: "重命名子页",
          okText: "保存",
          fields: [{ name: "name", label: "子页名称", type: "text", value: pgName }],
          onConfirm: (vals) => {
            if (this.renamePage(idx, vals.name)) showToast(`子页已重命名为「${vals.name.trim()}」`, "ok");
          },
        });
      } else if (act === "pg_dup") {
        const ni = this.duplicatePage(idx);
        if (ni >= 0) showToast(`已复制整页「${pgName}」`, "ok");
      } else if (act === "pg_left") {
        this.movePage(idx, -1);
      } else if (act === "pg_right") {
        this.movePage(idx, 1);
      } else if (act === "pg_del") {
        openQuickFormModal({
          title: "确认删除子页",
          okText: "确认删除",
          danger: true,
          fields: [{ name: "_info", label: "删除确认", type: "static", value: `将删除子页「${pgName}」及其全部 ${(pgs[idx].widgets || []).length} 个组件（可在撤销历史中恢复）。` }],
          onConfirm: () => {
            if (this.deletePage(idx)) showToast(`已删除子页「${pgName}」`, "ok");
          },
        });
      }
    });
  }

  /** 将选中单个或多个组件（按整体包围盒）一键水平或垂直居中于画布 */
  centerSelectionOnCanvas(axis = "h") {
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const list = (this.widgets || []).filter((w) => rawIds.includes(w.id) && !w.locked && !w.parentId);
    if (!list.length) return 0;
    const c = this.dashboard?.config?.canvas || { width: 1280, height: 740 };
    const cw = Math.max(200, Number(c.width || 1280));
    const ch = Math.max(150, Number(c.height || 740));
    const isH = axis !== "v";
    const minX = Math.min(...list.map((w) => Number(w.x || 0)));
    const maxX = Math.max(...list.map((w) => Number(w.x || 0) + Number(w.w || 0)));
    const minY = Math.min(...list.map((w) => Number(w.y || 0)));
    const maxY = Math.max(...list.map((w) => Number(w.y || 0) + Number(w.h || 0)));
    const dx = isH ? Math.round((cw - (maxX - minX)) / 2 - minX) : 0;
    const dy = !isH ? Math.round((ch - (maxY - minY)) / 2 - minY) : 0;
    this.snapshot(isH ? "画布水平居中" : "画布垂直居中");
    list.forEach((w) => {
      if (isH) w.x = Math.max(0, Math.round(Number(w.x || 0) + dx));
      else w.y = Math.max(0, Math.round(Number(w.y || 0) + dy));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderInspector?.();
    this._syncBottomStatusBar?.();
    return list.length;
  }

  /** 组合（Ctrl+G）：将当前选中的 2 个以上同容器组件绑定为共享 groupId */
  groupSelected() {
    const ids = new Set(this.multiSelected);
    if (this.selectedId) ids.add(this.selectedId);
    // 若同时选中了父容器和其内部子组件，仅保留顶层选中的父容器
    const list = this.widgets.filter((w) => {
      if (!ids.has(w.id)) return false;
      let p = w.parentId;
      while (p) {
        if (ids.has(p)) return false;
        p = this.widgets.find((x) => x.id === p)?.parentId;
      }
      return true;
    });
    if (list.length < 2) {
      showToast("请先选中 2 个以上组件后再执行「组合」(Ctrl+G)", "info");
      return;
    }
    const commonParent = list[0].parentId || "";
    const commonTab = commonParent ? (list[0].parentTab || "") : "";
    if (list.some((w) => (w.parentId || "") !== commonParent || (commonParent && (w.parentTab || "") !== commonTab))) {
      showToast("跨容器或跨页签的组件请先移至同一画布/容器后再组合", "warn");
      return;
    }
    this.snapshot("组合选中组件");
    const gid = `grp_${Date.now().toString(36).slice(-5)}`;
    list.forEach((w) => { w.groupId = gid; });
    this.multiSelected = new Set(list.map((w) => w.id));
    this.selectedId = list[0].id;
    this.renderAll();
    showToast(`已组合 ${list.length} 个组件（支持整体移动/缩放/复制/删除，双击可穿透单选）`, "ok");
  }

  /** 取消组合（Ctrl+Shift+G）：拆散当前选中组件所属组合 */
  ungroupSelected() {
    const ids = new Set(this.multiSelected);
    if (this.selectedId) ids.add(this.selectedId);
    const gids = new Set(this.widgets.filter((w) => ids.has(w.id) && w.groupId).map((w) => w.groupId));
    if (!gids.size) {
      showToast("当前选中组件尚未组合", "info");
      return;
    }
    this.snapshot("取消组合");
    let cnt = 0;
    this.widgets.forEach((w) => {
      if (w.groupId && gids.has(w.groupId)) { delete w.groupId; cnt++; }
    });
    this.renderAll();
    showToast(`已取消组合（释放 ${cnt} 个组件）`, "ok");
  }

  /** 设置/取消大屏组件外观样式刷 */
  _setStyleBrush(stObj) {
    this.styleBrush = stObj ? JSON.parse(JSON.stringify(stObj)) : null;
    document.getElementById("btnBiStyleBrush")?.classList.toggle("btn-active", Boolean(this.styleBrush));
    document.getElementById("biStageWrap")?.classList.toggle("is-style-brushing", Boolean(this.styleBrush));
  }

  /** 一键切换大屏全局精装皮肤（同步画布背景/网格底纹、边框风格、ECharts 渐变色板与分页导航样式） */
  applyThemePreset(presetKey) {
    if (!this.dashboard) return;
    const keyMap = { emerald_grid: "emerald_industrial" };
    const p = getScreenSkinPreset(keyMap[presetKey] || presetKey);
    if (!p) return;
    this.snapshot(`切换大屏皮肤：${p.label}`);
    this.dashboard.config.canvas = {
      ...(this.dashboard.config.canvas || { width: 1280, height: 740 }),
      bgColor: p.bg,
      bgPattern: p.bgPattern,
      skinKey: p.key,
    };
    const allPages = this.pages;
    allPages.forEach((pg) => {
      (pg.widgets || []).forEach((w) => {
        const nextSt = {
          ...(w.style || {}),
          frame: ["decoration", "page_nav"].includes(w.type) ? "" : p.frame,
          accentColor: p.accent,
          color: p.color,
          textColor: p.textColor,
          palette: [...p.palette],
        };
        if (w.type === "page_nav") nextSt.navStyle = p.navStyle;
        if (w.type === "kpi" && p.key === "black_gold") nextSt.variant = "gold_badge";
        else if (w.type === "kpi" && p.key === "emerald_industrial") nextSt.variant = "industrial_tile";
        w.style = nextSt;
      });
    });
    this.renderAll();
    showToast(`已切换大屏精装皮肤「${p.label}」`, "ok");
  }

  /** 多页自动轮播演示开关（按画布配置或默认 8 秒自动切换页面） */
  toggleCarousel() {
    const btn = document.getElementById("btnBiCarouselToggle");
    if (this._carouselTimer) {
      clearInterval(this._carouselTimer);
      this._carouselTimer = null;
      btn?.classList.remove("btn-active");
      showToast("已停止大屏自动轮播", "info");
      return;
    }
    if (this.pages.length < 2) {
      showToast("当前大屏仅有 1 页，请先点击底部「+ 页」添加多页后再开启轮播", "info");
      return;
    }
    const sec = Math.max(3, Number(this.dashboard?.config?.canvas?.carouselSec || 8));
    btn?.classList.add("btn-active");
    this._carouselTimer = setInterval(() => {
      if (!document.getElementById("view-screenDesigner")?.classList.contains("active")) return;
      this.activePageIdx = (this.activePageIdx + 1) % this.pages.length;
      this.selectedId = null;
      this.multiSelected.clear();
      this.renderAll();
    }, sec * 1000);
    showToast(`已开启多页自动轮播（每 ${sec} 秒切换）`, "ok");
  }

  /** 生成有效数据集映射（开启模拟数据预览时自动给空数据源注入样例数据） */
  _getEffectiveDatasetsMap() {
    if (!this.mockPreviewMode) return this.datasetsMap || {};
    const mockRows = [
      { name: "华东", month: "01月", region: "华东", category: "能源", revenue: 420, value: 420, total_amount: 420, target: 380, achieve_rate: 88, count: 120 },
      { name: "华北", month: "02月", region: "华北", category: "制造", revenue: 365, value: 365, total_amount: 365, target: 350, achieve_rate: 82, count: 96 },
      { name: "华南", month: "03月", region: "华南", category: "政务", revenue: 510, value: 510, total_amount: 510, target: 460, achieve_rate: 94, count: 145 },
      { name: "西南", month: "04月", region: "西南", category: "交通", revenue: 295, value: 295, total_amount: 295, target: 310, achieve_rate: 76, count: 78 },
      { name: "西北", month: "05月", region: "西北", category: "金融", revenue: 468, value: 468, total_amount: 468, target: 420, achieve_rate: 91, count: 132 },
    ];
    const merged = { ...(this.datasetsMap || {}) };
    this.widgets.forEach((w) => {
      const code = w.dataConfig?.datasetCode || "__mock";
      if (!merged[code] || !(merged[code].rows || []).length) {
        merged[code] = { fields: Object.keys(mockRows[0]), rows: mockRows };
      }
    });
    merged.__mock = { fields: Object.keys(mockRows[0]), rows: mockRows };
    return merged;
  }

  /** 绘制大屏画布顶/左标尺（固定挂载于 #biStageShell，随滚轮缩放与原生滚动精准同步） */
  _renderBiRulers() {
    const shell = document.getElementById("biStageShell") || document.getElementById("biStageWrap");
    const stage = document.getElementById("biStageWrap");
    if (!shell || !stage) return;
    shell.querySelectorAll(".bi-ruler-h, .bi-ruler-v, .bi-ruler-corner").forEach((el) => el.remove());
    shell.classList.toggle("has-rulers", Boolean(this.showRulers && this.dashboard));
    if (!this.showRulers || !this.dashboard) return;
    const z = this.zoom || 0.6;
    const cw = Number((this.dashboard.config.canvas || {}).width || 1280);
    const ch = Number((this.dashboard.config.canvas || {}).height || 740);
    const corner = document.createElement("div");
    corner.className = "bi-ruler-corner mono";
    corner.textContent = "px";
    corner.title = "点击清除全部自定义参考线";
    corner.addEventListener("click", () => {
      if (!this.dashboard?.config) return;
      this.dashboard.config.guides = { v: [], h: [] };
      this._renderUserGuides(document.getElementById("biCanvas"));
      showToast("已清除全部自定义参考线", "info");
    });
    const rh = document.createElement("div");
    rh.className = "bi-ruler-h mono";
    rh.title = "点击标尺新增垂直参考线";
    const step = z < 0.5 ? 200 : 100;
    const visW = stage.clientWidth || shell.clientWidth || 1200;
    let hHtml = "";
    for (let x = 0; x <= cw; x += step / 2) {
      const px = Math.round(this._canvasOffsetX - stage.scrollLeft + x * z);
      if (px < -20 || px > visW + 20) continue;
      const major = x % step === 0;
      hHtml += `<span class="bi-ruler-tick-h ${major ? "major" : ""}" style="left:${px}px;"></span>`;
      if (major) hHtml += `<span class="bi-ruler-lbl-h" style="left:${px}px;">${x}</span>`;
    }
    rh.innerHTML = hHtml;
    rh.addEventListener("click", (e) => {
      const canvas = document.getElementById("biCanvas");
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const gx = Math.max(0, Math.min(cw, Math.round((e.clientX - rect.left) / (this.zoom || 1))));
      this.dashboard.config.guides = this.dashboard.config.guides || { v: [], h: [] };
      this.dashboard.config.guides.v.push(gx);
      this._renderUserGuides(canvas);
      showToast(`已添加垂直参考线 x=${gx}px`, "info");
    });

    const rv = document.createElement("div");
    rv.className = "bi-ruler-v mono";
    rv.title = "点击标尺新增水平参考线";
    const visH = stage.clientHeight || shell.clientHeight || 800;
    let vHtml = "";
    for (let y = 0; y <= ch; y += step / 2) {
      const py = Math.round(this._canvasOffsetY - stage.scrollTop + y * z);
      if (py < -20 || py > visH + 20) continue;
      const major = y % step === 0;
      vHtml += `<span class="bi-ruler-tick-v ${major ? "major" : ""}" style="top:${py}px;"></span>`;
      if (major) vHtml += `<span class="bi-ruler-lbl-v" style="top:${py}px;">${y}</span>`;
    }
    rv.innerHTML = vHtml;
    rv.addEventListener("click", (e) => {
      const canvas = document.getElementById("biCanvas");
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const gy = Math.max(0, Math.min(ch, Math.round((e.clientY - rect.top) / (this.zoom || 1))));
      this.dashboard.config.guides = this.dashboard.config.guides || { v: [], h: [] };
      this.dashboard.config.guides.h.push(gy);
      this._renderUserGuides(canvas);
      showToast(`已添加水平参考线 y=${gy}px`, "info");
    });

    shell.appendChild(corner);
    shell.appendChild(rh);
    shell.appendChild(rv);
  }

  /** 在画布内渲染可拖拽/双击删除的用户固定参考线 */
  _renderUserGuides(canvas) {
    if (!canvas || !this.dashboard?.config) return;
    canvas.querySelectorAll(".bi-user-guide").forEach((el) => el.remove());
    const guides = this.dashboard.config.guides || { v: [], h: [] };
    (guides.v || []).forEach((gx, idx) => {
      const line = document.createElement("div");
      line.className = "bi-user-guide v";
      line.style.left = `${gx}px`;
      line.title = `垂直参考线 x=${gx}px（拖动微调 / 双击删除）`;
      line.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const sx = e.clientX, ox = guides.v[idx];
        const onMove = (mv) => {
          const nv = Math.max(0, Math.round(ox + (mv.clientX - sx) / (this.zoom || 1)));
          guides.v[idx] = nv;
          line.style.left = `${nv}px`;
        };
        const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      line.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        guides.v.splice(idx, 1);
        this._renderUserGuides(canvas);
      });
      canvas.appendChild(line);
    });
    (guides.h || []).forEach((gy, idx) => {
      const line = document.createElement("div");
      line.className = "bi-user-guide h";
      line.style.top = `${gy}px`;
      line.title = `水平参考线 y=${gy}px（拖动微调 / 双击删除）`;
      line.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        const sy = e.clientY, oy = guides.h[idx];
        const onMove = (mv) => {
          const nv = Math.max(0, Math.round(oy + (mv.clientY - sy) / (this.zoom || 1)));
          guides.h[idx] = nv;
          line.style.top = `${nv}px`;
        };
        const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      line.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        guides.h.splice(idx, 1);
        this._renderUserGuides(canvas);
      });
      canvas.appendChild(line);
    });
  }

  alignSelected(mode) {
    const ids = this.multiSelected.size >= 2 ? [...this.multiSelected] : this.selectedId ? [this.selectedId] : [];
    const list = this.widgets.filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先多选至少 2 个组件（可空白处拖框或 Shift+点击）", "info");
      return;
    }
    this.snapshot();
    if (mode === "left") { const m = Math.min(...list.map((w) => w.x)); list.forEach((w) => (w.x = m)); }
    else if (mode === "right") { const m = Math.max(...list.map((w) => w.x + w.w)); list.forEach((w) => (w.x = Math.max(0, m - w.w))); }
    else if (mode === "centerH") {
      const minX = Math.min(...list.map((w) => w.x));
      const maxR = Math.max(...list.map((w) => w.x + w.w));
      const mid = (minX + maxR) / 2;
      list.forEach((w) => (w.x = Math.max(0, Math.round(mid - w.w / 2))));
    } else if (mode === "top") { const m = Math.min(...list.map((w) => w.y)); list.forEach((w) => (w.y = m)); }
    else if (mode === "bottom") { const m = Math.max(...list.map((w) => w.y + w.h)); list.forEach((w) => (w.y = Math.max(0, m - w.h))); }
    else if (mode === "centerV") {
      const minY = Math.min(...list.map((w) => w.y));
      const maxB = Math.max(...list.map((w) => w.y + w.h));
      const mid = (minY + maxB) / 2;
      list.forEach((w) => (w.y = Math.max(0, Math.round(mid - w.h / 2))));
    } else if (mode === "sameW") {
      const anchor = list.find((x) => x.id === this.selectedId) || list[0];
      const w0 = anchor.w;
      list.forEach((w) => (w.w = w0));
    } else if (mode === "sameH") {
      const anchor = list.find((x) => x.id === this.selectedId) || list[0];
      const h0 = anchor.h;
      list.forEach((w) => (w.h = h0));
    } else if (mode === "sameWH") {
      const anchor = list.find((x) => x.id === this.selectedId) || list[0];
      const w0 = anchor.w;
      const h0 = anchor.h;
      list.forEach((w) => { w.w = w0; w.h = h0; });
    }
    else if (mode === "distH" && list.length >= 3) {
      list.sort((a, b) => a.x - b.x);
      const totalW = list.reduce((acc, w) => acc + w.w, 0);
      const span = (list[list.length - 1].x + list[list.length - 1].w) - list[0].x;
      const gap = Math.round((span - totalW) / (list.length - 1));
      let curX = list[0].x;
      list.forEach((w) => { w.x = Math.max(0, curX); curX += w.w + gap; });
    } else if (mode === "distV" && list.length >= 3) {
      list.sort((a, b) => a.y - b.y);
      const totalH = list.reduce((acc, w) => acc + w.h, 0);
      const span = (list[list.length - 1].y + list[list.length - 1].h) - list[0].y;
      const gap = Math.round((span - totalH) / (list.length - 1));
      let curY = list[0].y;
      list.forEach((w) => { w.y = Math.max(0, curY); curY += w.h + gap; });
    }
    this.renderAll();
  }

  async applySkeleton(preset) {
    if (!this.dashboard) return;
    const runApply = async () => {
      this.snapshot("套用大屏骨架");
      const pg = this.pages[this.activePageIdx];
      const oldIds = new Set((pg?.widgets || this.widgets || []).map((w) => w.id));
      if (Array.isArray(this.dashboard?.config?.interactions) && oldIds.size) {
        this.dashboard.config.interactions = this.dashboard.config.interactions.filter(
          (ix) => !oldIds.has(ix.sourceId) && !oldIds.has(ix.targetId)
        );
      }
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
      this.multiSelected.clear();
      await this.refreshData();
    };
    if (this.widgets.length > 0 && this.ctx?.confirmDanger) {
      this.ctx.confirmDanger("套用布局骨架", `当前画布已有 ${this.widgets.length} 个组件，套用骨架将替换当前页全部组件，是否继续？`, runApply);
      return;
    }
    await runApply();
  }

  /** 同步顶部缩放下拉框与右下角 HUD 百分比显示（全局唯一真理源） */
  _syncZoomControls() {
    const z = Number(this.zoom || 0.6);
    const sel = document.getElementById("biZoomSelect");
    if (sel) {
      if (this.zoomMode === "fit") {
        sel.value = "fit";
      } else {
        const preset = [...sel.options].find((o) => o.value !== "fit" && !o.dataset.customZoom && Math.abs(Number(o.value) - z) < 0.012);
        if (preset) {
          sel.value = preset.value;
        } else {
          let customOpt = sel.querySelector('option[data-custom-zoom="1"]');
          if (!customOpt) {
            customOpt = document.createElement("option");
            customOpt.dataset.customZoom = "1";
            sel.appendChild(customOpt);
          }
          customOpt.value = String(Number(z.toFixed(3)));
          customOpt.textContent = `${Math.round(z * 100)}%`;
          sel.value = customOpt.value;
        }
      }
    }
    this._onZoomHudSync?.(z);
  }

  /** 格式化大屏底栏 Qt 实时坐标/尺寸 HUD 文案 */
  _formatBottomGeomText() {
    if (!this.dashboard) return "";
    if (this.multiSelected && this.multiSelected.size >= 2) {
      return `已选 ${this.multiSelected.size} 项`;
    }
    const w = this.selectedWidget;
    if (w) return `X:${Math.round(w.x || 0)} Y:${Math.round(w.y || 0)} · ${Math.round(w.w || 0)}×${Math.round(w.h || 0)}`;
    const c = this.dashboard.config?.canvas || { width: 1280, height: 740 };
    return `画布 ${c.width || 1280}×${c.height || 740}`;
  }

  /** 轻量同步大屏底栏坐标、隐藏组件计数胶囊与缩放滑块数值（零重绘） */
  _syncBottomStatusBar() {
    const hud = document.getElementById("biBottomGeomHud");
    if (hud) hud.textContent = this._formatBottomGeomText();
    const hidBtn = document.getElementById("btnBiShowHidden");
    if (hidBtn) {
      const hiddenCnt = (this.widgets || []).filter((w) => w.visible === false).length;
      hidBtn.style.display = hiddenCnt > 0 ? "" : "none";
      if (hiddenCnt > 0) hidBtn.textContent = `👁 隐藏 ${hiddenCnt}`;
    }
    const lockBtn = document.getElementById("btnBiUnlockAll");
    if (lockBtn) {
      const lockedCnt = (this.widgets || []).filter((w) => Boolean(w.locked)).length;
      lockBtn.style.display = lockedCnt > 0 ? "" : "none";
      if (lockedCnt > 0) lockBtn.textContent = `🔒 锁定 ${lockedCnt}`;
    }
    const pct = Math.round((this.zoom || 0.8) * 100);
    const pctBtn = document.getElementById("btnBiZoomPct");
    if (pctBtn) pctBtn.textContent = `${pct}%`;
    const slider = document.getElementById("biZoomSlider");
    if (slider) slider.value = String(Math.max(25, Math.min(200, pct)));
    document.getElementById("btnBiZoomFit")?.classList.toggle("active", this.zoomMode === "fit");
  }

  /**
   * 借鉴 Qt Designer「对齐到网格 (Align to Grid)」：将选中组件（或本页全部未锁定组件）的坐标与尺寸规整到网格步长整数倍
   * @param {number|null} stepPx 默认采用当前 this.gridStep
   */
  snapSelectionToGrid(stepPx = null) {
    const step = Math.max(2, Math.round(Number(stepPx ?? this.gridStep) || 8));
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : (this.widgets || []).filter((x) => x.visible !== false).map((x) => x.id));
    const targets = (this.widgets || []).filter((w) => rawIds.includes(w.id) && !w.locked);
    if (!targets.length) return 0;
    this.snapshot(`对齐 ${targets.length} 个组件至 ${step}px 网格`);
    const snap = (v) => Math.round(Number(v || 0) / step) * step;
    targets.forEach((w) => {
      w.x = Math.max(0, snap(w.x));
      w.y = Math.max(0, snap(w.y));
      w.w = Math.max(step * 2, snap(w.w));
      w.h = Math.max(step * 2, snap(w.h));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderInspector?.();
    this._syncBottomStatusBar?.();
    return targets.length;
  }

  /**
   * 借鉴 Qt / 专业图形工具「构图参考线预设」：按画布尺寸生成居中十字、三分构图、24px 安全边距或一键清空
   * @param {"center"|"thirds"|"margin24"|"clear"} preset
   */
  applyGuidePreset(preset) {
    if (!this.dashboard?.config) return null;
    const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
    const cw = Math.max(200, Number(c.width || 1280));
    const ch = Math.max(150, Number(c.height || 740));
    this.snapshot(`参考线预设：${preset}`);
    const g = (this.dashboard.config.guides = this.dashboard.config.guides || { v: [], h: [] });
    g.v = Array.isArray(g.v) ? g.v : [];
    g.h = Array.isArray(g.h) ? g.h : [];
    const addUnique = (arr, vals) => {
      vals.forEach((val) => {
        const rv = Math.max(0, Math.round(val));
        if (!arr.includes(rv)) arr.push(rv);
      });
      arr.sort((a, b) => a - b);
    };
    if (preset === "clear") {
      g.v = [];
      g.h = [];
    } else if (preset === "center") {
      addUnique(g.v, [cw / 2]);
      addUnique(g.h, [ch / 2]);
    } else if (preset === "thirds") {
      addUnique(g.v, [cw / 3, (cw * 2) / 3]);
      addUnique(g.h, [ch / 3, (ch * 2) / 3]);
    } else if (preset === "margin24") {
      addUnique(g.v, [24, cw - 24]);
      addUnique(g.h, [24, ch - 24]);
    }
    const canvas = document.getElementById("biCanvas");
    if (canvas) this._renderUserGuides(canvas);
    return { v: [...g.v], h: [...g.h] };
  }

  /** 打开精确参考线管理弹窗：支持像素/百分比精确添加、一键构图预设与单条删除 */
  openGuidesManagerModal() {
    if (!this.dashboard?.config) return;
    const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
    const cw = Math.max(200, Number(c.width || 1280));
    const ch = Math.max(150, Number(c.height || 740));
    const old = document.getElementById("biGuidesMgrModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biGuidesMgrModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const g = (this.dashboard.config.guides = this.dashboard.config.guides || { v: [], h: [] });
      const vList = g.v || [];
      const hList = g.h || [];
      mask.innerHTML = `
        <div class="modal-card" style="width:480px;max-width:94vw;">
          <div class="modal-head">
            <h3>标尺参考线管理 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${cw}×${ch})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="gmClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:9px;">
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-xs" data-gm-preset="center">+ 居中十字 (50%)</button>
              <button type="button" class="btn btn-xs" data-gm-preset="thirds">+ 三分构图 (33%/66%)</button>
              <button type="button" class="btn btn-xs" data-gm-preset="margin24">+ 24px 安全边距</button>
              <button type="button" class="btn btn-xs" data-gm-preset="clear" style="color:#EF4444;border-color:rgba(239,68,68,0.35);">清空全部</button>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <select class="ctrl-select" id="gmAxis" style="width:92px;">
                <option value="v">垂直 (X)</option>
                <option value="h">水平 (Y)</option>
              </select>
              <input type="number" class="ctrl-input mono" id="gmPos" placeholder="位置数值" style="flex:1;" value="50" />
              <select class="ctrl-select" id="gmUnit" style="width:74px;">
                <option value="pct">%</option>
                <option value="px">px</option>
              </select>
              <button type="button" class="btn btn-xs btn-primary" id="gmAddBtn">+ 添加</button>
            </div>
            <div style="font-size:11.5px;">
              <div style="color:var(--text-secondary);margin-bottom:4px;">垂直参考线 X (${vList.length})</div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;">
                ${vList.length ? vList.map((val, i) => `<span class="badge mono" style="display:inline-flex;align-items:center;gap:4px;">X=${val}px <button type="button" class="btn-ghost" data-gm-del="v:${i}" style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;">×</button></span>`).join("") : `<span style="color:var(--text-tertiary);">—</span>`}
              </div>
              <div style="color:var(--text-secondary);margin-bottom:4px;">水平参考线 Y (${hList.length})</div>
              <div style="display:flex;gap:4px;flex-wrap:wrap;">
                ${hList.length ? hList.map((val, i) => `<span class="badge mono" style="display:inline-flex;align-items:center;gap:4px;">Y=${val}px <button type="button" class="btn-ghost" data-gm-del="h:${i}" style="border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;">×</button></span>`).join("") : `<span style="color:var(--text-tertiary);">—</span>`}
              </div>
            </div>
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs btn-primary" id="gmOk">完成</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#gmClose").onclick = close;
      mask.querySelector("#gmOk").onclick = close;
      mask.querySelectorAll("[data-gm-preset]").forEach((btn) => {
        btn.onclick = () => {
          this.applyGuidePreset(btn.dataset.gmPreset);
          renderBody();
        };
      });
      mask.querySelector("#gmAddBtn").onclick = () => {
        const axis = mask.querySelector("#gmAxis").value;
        const unit = mask.querySelector("#gmUnit").value;
        const raw = Number(mask.querySelector("#gmPos").value);
        if (!Number.isFinite(raw)) return;
        const maxLim = axis === "v" ? cw : ch;
        const px = Math.max(0, Math.min(maxLim, Math.round(unit === "pct" ? (maxLim * raw) / 100 : raw)));
        this.snapshot("添加参考线");
        const arr = axis === "v" ? g.v : g.h;
        if (!arr.includes(px)) { arr.push(px); arr.sort((a, b) => a - b); }
        const canvas = document.getElementById("biCanvas");
        if (canvas) this._renderUserGuides(canvas);
        renderBody();
      };
      mask.querySelectorAll("[data-gm-del]").forEach((btn) => {
        btn.onclick = () => {
          const [ax, idxS] = btn.dataset.gmDel.split(":");
          const arr = ax === "v" ? g.v : g.h;
          this.snapshot("删除参考线");
          arr.splice(Number(idxS), 1);
          const canvas = document.getElementById("biCanvas");
          if (canvas) this._renderUserGuides(canvas);
          renderBody();
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /**
   * 借鉴 Qt Layout / Figma Auto-Layout：按指定方向与固定像素间距等距重排选中组件
   * @param {"h"|"v"} axis 水平排布或垂直堆叠
   * @param {number} gapPx 相邻组件边缘净距（像素）
   */
  distributeSelectionWithGap(axis = "h", gapPx = 12) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = this.widgets.filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) return 0;
    const gap = Math.max(0, Math.round(Number(gapPx) || 0));
    const isH = axis !== "v";
    this.snapshot(`${isH ? "水平" : "垂直"}固定间距排布 (${gap}px)`);
    const sorted = [...list].sort((a, b) => (isH ? (a.x - b.x || a.y - b.y) : (a.y - b.y || a.x - b.x)));
    let cursor = isH ? Number(sorted[0].x || 0) : Number(sorted[0].y || 0);
    sorted.forEach((w, idx) => {
      if (idx > 0) {
        if (isH) w.x = Math.round(cursor);
        else w.y = Math.round(cursor);
        this._patchWidgetGeomDom?.(w);
      }
      cursor = (isH ? Number(w.x || 0) + Number(w.w || 0) : Number(w.y || 0) + Number(w.h || 0)) + gap;
    });
    this.renderInspector?.();
    this._syncBottomStatusBar?.();
    return sorted.length;
  }

  /** 弹出精确像素间距排布配置窗（全选择题下拉） */
  openFixedGapModal() {
    if (!this.multiSelected || this.multiSelected.size < 2) {
      showToast("请先框选或 Shift 多选至少 2 个组件", "info");
      return;
    }
    openQuickFormModal({
      title: `精确间距排布（已选 ${this.multiSelected.size} 项）`,
      okText: "应用排布",
      fields: [
        {
          name: "axis",
          label: "排布方向",
          type: "select",
          value: "h",
          options: [
            { value: "h", label: "水平排列（从左到右按固定间距）" },
            { value: "v", label: "垂直堆叠（从上到下按固定间距）" },
          ],
        },
        {
          name: "gap",
          label: "边缘净距",
          type: "select",
          value: "12",
          options: [
            { value: "0", label: "0 px（无缝紧贴）" },
            { value: "4", label: "4 px（超紧凑）" },
            { value: "8", label: "8 px（紧凑）" },
            { value: "12", label: "12 px（标准间距）" },
            { value: "16", label: "16 px（舒展间距）" },
            { value: "24", label: "24 px（大区块留白）" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const cnt = this.distributeSelectionWithGap(vals.axis || "h", Number(vals.gap || 12));
        if (cnt >= 2) showToast(`已按 ${vals.gap}px 固定间距重排 ${cnt} 个组件`, "ok");
      },
    });
  }

  /**
   * 借鉴 Qt Creator 信号-槽静态分析：扫描全屏所有子页的联动规则与内存变量绑定，诊断断链/越界切页/未声明变量
   */
  auditScreenInteractions() {
    const pages = this.pages || [];
    const allWidgets = pages.flatMap((p) => p.widgets || []);
    const allWidgetIds = new Set(allWidgets.map((w) => w.id));
    const ixList = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    const declaredVars = new Set(Object.keys(this.dashboard?.config?.vars || {}));
    (this.dashboard?.config?.varSchema || []).forEach((s) => { if (s?.key) declaredVars.add(String(s.key)); });

    const SPECIAL_SRCS = new Set(["__var__", "__page__", "__global__", "__timer__", "__state__"]);
    const NO_TARGET_SLOTS = new Set([
      "switch_page", "set_var", "toast", "confirm_dialog", "open_url",
      "copy_text", "emit_event", "call_action", "set_state", "refresh_all", "export_pdf",
    ]);

    const issues = [];
    const brokenRuleIds = [];

    ixList.forEach((ix, idx) => {
      if (!ix) return;
      const ruleId = ix.id || `ix_${idx}`;
      if (ix.sourceId && !SPECIAL_SRCS.has(ix.sourceId) && !allWidgetIds.has(ix.sourceId)) {
        issues.push({
          severity: "error",
          kind: "broken_source",
          ruleId,
          message: `联动 #${idx + 1} 源组件「${ix.sourceId}」已不存在（信号 ${ix.signal || "—"}）`,
        });
        brokenRuleIds.push(ruleId);
      }
      if (
        ix.targetId &&
        !SPECIAL_SRCS.has(ix.targetId) &&
        ix.targetId !== "__self__" &&
        !NO_TARGET_SLOTS.has(ix.slot) &&
        !allWidgetIds.has(ix.targetId)
      ) {
        issues.push({
          severity: "error",
          kind: "broken_target",
          ruleId,
          message: `联动 #${idx + 1} 目标组件「${ix.targetId}」已不存在（槽 ${ix.slot || "—"}）`,
        });
        if (!brokenRuleIds.includes(ruleId)) brokenRuleIds.push(ruleId);
      }
      if (ix.slot === "switch_page") {
        const pIdx = ix.params?.pageIndex ?? ix.params?.pageIdx;
        if (pIdx !== undefined && pIdx !== "" && (Number(pIdx) < 0 || Number(pIdx) >= pages.length)) {
          issues.push({
            severity: "error",
            kind: "invalid_page",
            ruleId,
            message: `联动 #${idx + 1} 切换目标子页索引 ${pIdx} 越界（当前共 ${pages.length} 页）`,
          });
          if (!brokenRuleIds.includes(ruleId)) brokenRuleIds.push(ruleId);
        }
      }
      if (ix.slot === "set_var") {
        const vKey = String(ix.params?.varKey || ix.params?.key || "").trim();
        if (vKey && !vKey.startsWith("global.") && !declaredVars.has(vKey)) {
          issues.push({
            severity: "warn",
            kind: "undeclared_var",
            ruleId,
            message: `联动 #${idx + 1} 写入未声明的本屏内存变量「${vKey}」`,
          });
        }
      }
    });

    allWidgets.forEach((w) => {
      const bv = String(w?.style?.bindVar || "").trim();
      if (bv && !bv.startsWith("global.") && !declaredVars.has(bv)) {
        issues.push({
          severity: "warn",
          kind: "undeclared_bindvar",
          widgetId: w.id,
          message: `组件「${w.title || w.objectName || w.id}」双向绑定了未声明的本屏变量「${bv}」`,
        });
      }
    });

    return {
      totalRules: ixList.length,
      totalWidgets: allWidgets.length,
      issues,
      brokenRuleIds,
    };
  }

  /** 打开信号-槽健康体检结果弹窗，支持一键清理无效断链规则（需显式确认 + 可撤销） */
  openInteractionsAuditModal() {
    const res = this.auditScreenInteractions();
    if (!res.issues.length) {
      showToast(`信号-槽健康体检通过：已检查 ${res.totalRules} 条联动与 ${res.totalWidgets} 个组件，零断链`, "ok");
      return;
    }
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biIxAuditModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biIxAuditModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:540px;max-width:94vw;">
        <div class="modal-head">
          <h3>🩺 信号-槽健康体检（发现 ${res.issues.length} 项）</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="ixaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;max-height:340px;overflow-y:auto;">
          <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="width:64px;text-align:center;padding:4px 6px;">级别</th>
                <th style="text-align:left;padding:4px 6px;">诊断详情</th>
              </tr>
            </thead>
            <tbody>
              ${res.issues.map((it) => `
                <tr>
                  <td style="text-align:center;padding:4px 6px;vertical-align:middle;font-weight:700;color:${it.severity === "error" ? "#EF4444" : "#F59E0B"};">${it.severity === "error" ? "断链" : "提醒"}</td>
                  <td style="padding:4px 6px;vertical-align:middle;">${escH(it.message)}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          ${res.brokenRuleIds.length ? `<button type="button" class="btn btn-xs" id="ixaCleanBtn" style="color:#EF4444;border-color:rgba(239,68,68,0.4);">一键清理 ${res.brokenRuleIds.length} 条断链</button>` : `<span></span>`}
          <button type="button" class="btn btn-xs btn-primary" id="ixaOkBtn">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#ixaClose").onclick = close;
    mask.querySelector("#ixaOkBtn").onclick = close;
    mask.querySelector("#ixaCleanBtn")?.addEventListener("click", () => {
      openQuickFormModal({
        title: "确认清理无效断链",
        okText: "确认清理",
        danger: true,
        fields: [{ name: "_info", label: "清理说明", type: "static", value: `将移除 ${res.brokenRuleIds.length} 条指向已删除组件或越界子页的无效信号-槽规则（可通过撤销恢复）。` }],
        onConfirm: () => {
          const dropSet = new Set(res.brokenRuleIds);
          this.snapshot(`清理 ${dropSet.size} 条无效联动断链`);
          this.dashboard.config.interactions = (this.dashboard.config.interactions || []).filter(
            (ix, idx) => !dropSet.has(ix?.id || `ix_${idx}`)
          );
          close();
          if (this.wireViewMode) this.renderCanvas();
          this.openInteractionsOverviewModal();
          showToast(`已清理 ${dropSet.size} 条无效断链联动`, "ok");
        },
      });
    });
  }

  /**
   * 借鉴 Qt Creator 全工程查找替换：跨全屏全部子页查找并批量替换组件标题、按钮文案与占位符文本
   * @param {string} findText
   * @param {string} replaceText
   * @param {{caseSensitive?:boolean,dryRun?:boolean}} opts
   */
  searchAndReplaceInScreen(findText, replaceText = "", opts = {}) {
    const q = String(findText ?? "");
    if (!q || !this.dashboard?.config) return { replacedCount: 0, touchedWidgets: 0, hits: [] };
    const caseSensitive = Boolean(opts.caseSensitive);
    const dryRun = Boolean(opts.dryRun);
    const escRe = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escRe, caseSensitive ? "g" : "gi");
    const pages = this.pages || [];
    const hits = [];
    const ops = [];

    pages.forEach((pg, pIdx) => {
      const pName = pg.name || `第 ${pIdx + 1} 页`;
      (pg.widgets || []).forEach((w) => {
        const checkField = (fieldName, getVal, setVal) => {
          const cur = getVal();
          if (typeof cur !== "string" || !cur) return;
          re.lastIndex = 0;
          if (!re.test(cur)) return;
          re.lastIndex = 0;
          const next = cur.replace(re, () => String(replaceText ?? ""));
          hits.push({ pageIdx: pIdx, pageName: pName, widgetId: w.id, widgetTitle: w.title || w.type, field: fieldName, before: cur, after: next });
          ops.push({ widgetId: w.id, setVal, next });
        };
        checkField("title", () => w.title, (v) => { w.title = v; });
        if (w.style && typeof w.style === "object") {
          ["text", "label", "placeholder", "subtitle"].forEach((sk) => {
            checkField(`style.${sk}`, () => w.style[sk], (v) => { w.style[sk] = v; });
          });
        }
      });
    });

    if (dryRun || !ops.length) {
      return { replacedCount: ops.length, touchedWidgets: new Set(ops.map((o) => o.widgetId)).size, hits };
    }
    this.snapshot(`全屏批量替换「${q.slice(0, 14)}」→「${String(replaceText).slice(0, 14)}」`);
    ops.forEach((o) => o.setVal(o.next));
    this.renderAll?.();
    return { replacedCount: ops.length, touchedWidgets: new Set(ops.map((o) => o.widgetId)).size, hits };
  }

  /** 打开 Qt 风格「全大屏跨子页查找与批量替换 (Ctrl+H)」弹窗 */
  openScreenFindReplaceModal() {
    if (!this.dashboard) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biFindReplaceModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biFindReplaceModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:560px;max-width:94vw;">
        <div class="modal-head">
          <h3>全大屏查找与批量替换 (Ctrl+H)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bfrClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input" id="bfrFind" placeholder="查找关键字（跨全屏所有子页组件标题/文案/占位符）" style="flex:1;" />
            <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:3px;white-space:nowrap;cursor:pointer;"><input type="checkbox" id="bfrCase" />区分大小写</label>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input" id="bfrRep" placeholder="替换为..." style="flex:1;" />
            <button type="button" class="btn btn-xs btn-primary" id="bfrRunRep">全部替换</button>
          </div>
          <div id="bfrHitsBox" style="max-height:240px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;"></div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bfrClose").onclick = close;
    const findInp = mask.querySelector("#bfrFind");
    const repInp = mask.querySelector("#bfrRep");
    const caseChk = mask.querySelector("#bfrCase");
    const hitsBox = mask.querySelector("#bfrHitsBox");

    const refreshPreview = () => {
      const q = findInp.value;
      if (!q) {
        hitsBox.innerHTML = `<div class="empty-tip" style="padding:12px;font-size:11.5px;">输入关键字实时预览全屏命中项</div>`;
        return;
      }
      const res = this.searchAndReplaceInScreen(q, repInp.value, { caseSensitive: caseChk.checked, dryRun: true });
      if (!res.hits.length) {
        hitsBox.innerHTML = `<div class="empty-tip" style="padding:12px;font-size:11.5px;">未找到匹配组件文本</div>`;
        return;
      }
      hitsBox.innerHTML = `
        <table class="data-table" style="width:100%;font-size:11.5px;border-collapse:collapse;">
          <thead><tr><th style="padding:4px 6px;width:82px;">子页</th><th style="padding:4px 6px;width:72px;">字段</th><th style="padding:4px 6px;">当前文本</th><th style="padding:4px 6px;width:50px;text-align:center;">定位</th></tr></thead>
          <tbody>
            ${res.hits.slice(0, 80).map((h, i) => `
              <tr>
                <td style="padding:3px 6px;color:var(--text-secondary);vertical-align:middle;">${escH(h.pageName)}</td>
                <td class="mono" style="padding:3px 6px;color:var(--accent);vertical-align:middle;">${escH(h.field)}</td>
                <td style="padding:3px 6px;vertical-align:middle;">${escH(h.before.slice(0, 40))}</td>
                <td style="padding:3px 6px;text-align:center;vertical-align:middle;"><button type="button" class="btn btn-xs" data-bfr-loc="${i}">跳</button></td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      hitsBox.querySelectorAll("[data-bfr-loc]").forEach((btn) => {
        btn.onclick = () => {
          const hit = res.hits[Number(btn.dataset.bfrLoc)];
          if (hit) { this.locateWidgetAcrossPages(hit.pageIdx, hit.widgetId); close(); }
        };
      });
    };

    findInp.addEventListener("input", refreshPreview);
    caseChk.addEventListener("change", refreshPreview);
    mask.querySelector("#bfrRunRep").onclick = () => {
      const q = findInp.value;
      if (!q) { showToast("请输入查找关键字", "info"); return; }
      const res = this.searchAndReplaceInScreen(q, repInp.value, { caseSensitive: caseChk.checked, dryRun: false });
      if (res.replacedCount > 0) {
        showToast(`已跨子页替换 ${res.replacedCount} 处文本（涉及 ${res.touchedWidgets} 个组件）`, "ok");
        close();
      } else {
        showToast("未找到可替换的文本", "info");
      }
    };
    refreshPreview();
    setTimeout(() => findInp.focus(), 10);
  }

  /**
   * 借鉴母版组件复用：将当前选中组件（含容器后代与内部联动）按相同坐标一键同步克隆到其余全部子页
   */
  cloneSelectionToAllPages() {
    const pages = this.pages || [];
    if (pages.length < 2) {
      showToast("当前大屏仅有 1 个子页，无需跨页同步", "info");
      return { targetPages: 0, createdCount: 0 };
    }
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    if (!rawIds.length) return { targetPages: 0, createdCount: 0 };

    const allIds = this._collectWithDescendants(rawIds);
    const srcList = (this.widgets || []).filter((x) => allIds.has(x.id));
    if (!srcList.length) return { targetPages: 0, createdCount: 0 };

    this.snapshot(`同步克隆 ${srcList.length} 个组件至其余全部子页`);
    const ts = Date.now().toString(36);
    const usedObjNames = new Set(pages.flatMap((p) => (p.widgets || []).map((x) => x.objectName).filter(Boolean)));
    const allocObjName = (base, pIdx) => {
      if (!base) return undefined;
      let k = pIdx + 1;
      let cand = `${base}_p${k}`;
      while (usedObjNames.has(cand)) cand = `${base}_p${++k}`;
      usedObjNames.add(cand);
      return cand;
    };
    const ixList = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : null;
    const internalIx = ixList ? ixList.filter((ix) => ix && allIds.has(ix.sourceId) && allIds.has(ix.targetId)) : [];

    let targetPages = 0;
    let createdCount = 0;
    pages.forEach((pg, pIdx) => {
      if (pIdx === this.activePageIdx) return;
      pg.widgets = Array.isArray(pg.widgets) ? pg.widgets : [];
      let maxZ = Math.max(1, ...pg.widgets.map((x) => Number(x.zIndex || 1)));
      const idMap = new Map();
      const grpMap = new Map();
      srcList.forEach((src, i) => {
        idMap.set(src.id, `w_${ts}_sp${pIdx}_${i}_${Math.random().toString(36).slice(2, 4)}`);
        if (src.groupId && !grpMap.has(src.groupId)) grpMap.set(src.groupId, `grp_${ts}_sp${pIdx}_${i}`);
      });
      srcList.forEach((src) => {
        const dup = JSON.parse(JSON.stringify(src));
        dup.id = idMap.get(src.id);
        if (dup.parentId && idMap.has(dup.parentId)) dup.parentId = idMap.get(dup.parentId);
        else { delete dup.parentId; delete dup.parentTab; }
        if (dup.groupId && grpMap.has(dup.groupId)) dup.groupId = grpMap.get(dup.groupId);
        if (dup.objectName) dup.objectName = allocObjName(dup.objectName, pIdx);
        dup.zIndex = ++maxZ;
        pg.widgets.push(dup);
        createdCount++;
      });
      if (ixList && internalIx.length) {
        internalIx.forEach((ix, idx) => {
          const cIx = JSON.parse(JSON.stringify(ix));
          cIx.id = `ix_${ts}_sp${pIdx}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
          cIx.sourceId = idMap.get(ix.sourceId);
          cIx.targetId = idMap.get(ix.targetId);
          ixList.push(cIx);
        });
      }
      targetPages++;
    });
    this.renderPagesBar?.();
    return { targetPages, createdCount };
  }

  /**
   * 借鉴 Qt Designer Ctrl+J (Adjust Size)：根据容器全部可见直接子组件的外接矩形，
   * 自动平移子组件贴齐内边距并紧凑适配容器宽高（单步可撤销）
   */
  adjustContainerSize(containerId = null, pad = 12) {
    const cid = containerId || this.selectedId;
    const w = (this.widgets || []).find((x) => x && x.id === cid);
    if (!w || !CONTAINER_WIDGET_TYPES.has(w.type)) return null;
    const kids = (this.widgets || []).filter((x) => x.parentId === w.id && x.visible !== false);
    if (!kids.length) {
      showToast("容器内暂无子组件，无法自适应尺寸", "info");
      return null;
    }
    this.snapshot(`自适应包裹容器「${w.title || w.id}」`);
    const headerH = w.type === "ctrl_layout_box" ? 16 : 36;
    const p = Math.max(4, Number(pad || 12));
    if (w.type === "ctrl_layout_box") {
      const dir = w.style?.direction || "row";
      const gap = Number(w.style?.gap ?? 8);
      if (dir === "column") {
        const maxW = Math.max(...kids.map((k) => Number(k.w || 180)));
        const sumH = kids.reduce((acc, k) => acc + Number(k.h || 60), 0) + gap * Math.max(0, kids.length - 1);
        w.w = Math.max(160, Math.round(maxW + p * 2));
        w.h = Math.max(80, Math.round(sumH + headerH + p * 2));
      } else if (dir === "grid") {
        const cols = Math.max(1, Number(w.style?.columns || 2));
        const rowsCnt = Math.ceil(kids.length / cols);
        const maxW = Math.max(...kids.map((k) => Number(k.w || 180)));
        const maxH = Math.max(...kids.map((k) => Number(k.h || 80)));
        w.w = Math.max(220, Math.round(cols * maxW + gap * Math.max(0, cols - 1) + p * 2));
        w.h = Math.max(120, Math.round(rowsCnt * maxH + gap * Math.max(0, rowsCnt - 1) + headerH + p * 2));
      } else {
        const sumW = kids.reduce((acc, k) => acc + Number(k.w || 160), 0) + gap * Math.max(0, kids.length - 1);
        const maxH = Math.max(...kids.map((k) => Number(k.h || 80)));
        w.w = Math.max(200, Math.round(sumW + p * 2));
        w.h = Math.max(80, Math.round(maxH + headerH + p * 2));
      }
    } else {
      const minX = Math.min(...kids.map((k) => Number(k.x || 0)));
      const minY = Math.min(...kids.map((k) => Number(k.y || 0)));
      const maxR = Math.max(...kids.map((k) => Number(k.x || 0) + Number(k.w || 120)));
      const maxB = Math.max(...kids.map((k) => Number(k.y || 0) + Number(k.h || 60)));
      const dx = minX - p;
      const dy = minY - p;
      kids.forEach((k) => {
        k.x = Math.round(Number(k.x || 0) - dx);
        k.y = Math.round(Number(k.y || 0) - dy);
      });
      if (!w.locked) {
        w.x = Math.max(0, Math.round(Number(w.x || 0) + dx));
        w.y = Math.max(0, Math.round(Number(w.y || 0) + dy));
      }
      w.w = Math.max(160, Math.round((maxR - minX) + p * 2));
      w.h = Math.max(88, Math.round((maxB - minY) + headerH + p * 2));
    }
    this._patchWidgetGeomDom?.(w);
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已自适应包裹容器为 ${w.w}×${w.h}`, "ok");
    return { w: w.w, h: w.h, childCount: kids.length };
  }

  /**
   * 借鉴 Qt Designer Auto Tab Order：按画布视觉阅读顺序（自上而下 16px 行容差、同行自左向右）
   * 一键为当前页全部可见可聚焦交互控件自动重编 tabIndex = 1, 2, 3...
   */
  autoAssignTabOrder() {
    const all = this.widgets || [];
    const byId = new Map(all.map((x) => [x.id, x]));
    const getAbsPos = (item) => {
      let ax = Number(item.x || 0);
      let ay = Number(item.y || 0);
      let cur = item;
      const seen = new Set([cur.id]);
      while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
        cur = byId.get(cur.parentId);
        seen.add(cur.id);
        ax += Number(cur.x || 0);
        ay += Number(cur.y || 0) + (cur.type === "ctrl_layout_box" ? 16 : 36);
      }
      return { ax, ay };
    };
    const focusables = all.filter((w) => {
      if (!w || w.visible === false) return false;
      return (String(w.type || "").startsWith("ctrl_") && !CONTAINER_WIDGET_TYPES.has(w.type))
        || w.type === "filter"
        || w.type === "page_nav";
    });
    if (!focusables.length) return 0;

    this.snapshot(`自动重排 Tab 焦点序 (${focusables.length} 项)`);
    const ranked = focusables.map((w) => ({ w, ...getAbsPos(w) }));
    ranked.sort((a, b) => {
      if (Math.abs(a.ay - b.ay) > 16) return a.ay - b.ay;
      return a.ax - b.ax;
    });
    ranked.forEach((it, idx) => { it.w.tabIndex = idx + 1; });
    this._tabOrderCursor = ranked.length;
    this.renderCanvas?.();
    this.renderInspector?.();
    return ranked.length;
  }

  /**
   * 借鉴 Qt Designer QFormLayout：将多选的标签与输入控件一键排布为左标签(右对齐)+右输入(左对齐同宽)标准双列表单
   */
  arrangeAsFormLayout(opts = {}) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再执行表单双列对齐", "info");
      return { ok: false, rowCount: 0, count: 0 };
    }
    const baseParent = list[0].parentId || null;
    if (list.some((w) => (w.parentId || null) !== baseParent)) {
      showToast("表单双列对齐仅支持同一父容器（或同一画布层级）内的组件", "warn");
      return { ok: false, rowCount: 0, count: 0 };
    }

    const colGap = Number(opts.colGap ?? 12);
    const rowGap = Number(opts.rowGap ?? 10);
    const originX = Math.min(...list.map((w) => Number(w.x || 0)));
    const originY = Math.min(...list.map((w) => Number(w.y || 0)));

    const byPos = (a, b) => (Math.abs((a.y || 0) - (b.y || 0)) > 16 ? (a.y || 0) - (b.y || 0) : (a.x || 0) - (b.x || 0));
    const labels = list.filter((w) => w.type === "ctrl_label").sort(byPos);
    const fields = list.filter((w) => w.type !== "ctrl_label").sort(byPos);
    const pairs = [];
    if (labels.length && fields.length) {
      const rowsCnt = Math.max(labels.length, fields.length);
      for (let i = 0; i < rowsCnt; i++) {
        pairs.push([labels[i] || null, fields[i] || null]);
      }
    } else {
      const sorted = [...list].sort(byPos);
      for (let i = 0; i < sorted.length; i += 2) {
        pairs.push([sorted[i] || null, sorted[i + 1] || null]);
      }
    }

    const leftItems = pairs.map((p) => p[0]).filter(Boolean);
    const rightItems = pairs.map((p) => p[1]).filter(Boolean);
    const labelW = Number(opts.labelWidth || Math.max(72, ...leftItems.map((w) => Number(w.w || 90))));
    const fieldW = Number(opts.fieldWidth || (rightItems.length ? Math.max(120, ...rightItems.map((w) => Number(w.w || 160))) : 160));

    this.snapshot(`表单双列对齐 (${pairs.length} 行)`);
    let curY = originY;
    pairs.forEach(([lbl, fld]) => {
      const lh = lbl ? Number(lbl.h || 32) : 0;
      const fh = fld ? Number(fld.h || 32) : 0;
      const rowH = Math.max(lh, fh, 28);
      if (lbl) {
        lbl.x = Math.round(originX);
        lbl.y = Math.round(curY + (rowH - lh) / 2);
        lbl.w = Math.round(labelW);
        if (lbl.type === "ctrl_label") {
          lbl.style = { ...(lbl.style || {}), align: "right" };
        }
        this._patchWidgetGeomDom?.(lbl);
      }
      if (fld) {
        fld.x = Math.round(originX + labelW + colGap);
        fld.y = Math.round(curY + (rowH - fh) / 2);
        fld.w = Math.round(fieldW);
        this._patchWidgetGeomDom?.(fld);
      }
      curY += rowH + rowGap;
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已按 QFormLayout 双列排布 ${pairs.length} 行表单控件`, "ok");
    return { ok: true, rowCount: pairs.length, count: list.length };
  }

  /**
   * 借鉴 IDE 变量引用追踪：扫描全大屏双作用域内存变量 (config.vars + config.varSchema) 的定义、读取点与写入点，
   * 兼容 vars./var./global. 前缀、bindMode、onVarChange 监听及弹窗嵌套分支，精准检测未定义引用与孤立变量
   */
  inspectMemoryVarsUsage() {
    const cfg = this.dashboard?.config || {};
    const definedVars = (cfg.vars && typeof cfg.vars === "object") ? cfg.vars : {};
    const rawSchema = Array.isArray(cfg.varSchema)
      ? cfg.varSchema
      : (cfg.varSchema && typeof cfg.varSchema === "object"
        ? Object.entries(cfg.varSchema).map(([name, meta]) => ({ name, ...(meta && typeof meta === "object" ? meta : {}) }))
        : []);
    const schemaByName = new Map();
    const globalNames = new Set();
    rawSchema.forEach((m) => {
      if (!m || !m.name) return;
      const base = String(m.name).trim().replace(/^(?:globals?|vars?)\./, "");
      if (!base) return;
      const isGlobal = m.scope === "global" || String(m.name).trim().startsWith("global.");
      if (isGlobal) globalNames.add(base);
      const initV = m.default !== undefined ? m.default : (m.defaultValue !== undefined ? m.defaultValue : m.initValue);
      schemaByName.set(base, { isGlobal, initValue: initV });
    });

    const pages = this.pages || [];
    const widgetLoc = new Map();
    const map = new Map();
    const normVarKey = (rawName, explicitPrefix = "") => {
      let s = String(rawName || "").trim();
      if (!s) return "";
      let isGlobal = explicitPrefix === "global" || explicitPrefix === "globals";
      if (s.startsWith("globals.")) { isGlobal = true; s = s.slice(8); }
      else if (s.startsWith("global.")) { isGlobal = true; s = s.slice(7); }
      else if (s.startsWith("vars.")) { s = s.slice(5); }
      else if (s.startsWith("var.")) { s = s.slice(4); }
      if (!s) return "";
      if (globalNames.has(s)) isGlobal = true;
      return isGlobal ? `global.${s}` : s;
    };

    const ensure = (rawName, explicitPrefix = "") => {
      const k = normVarKey(rawName, explicitPrefix);
      if (!k) return null;
      if (!map.has(k)) {
        const base = k.startsWith("global.") ? k.slice(7) : k;
        const inVars = Object.prototype.hasOwnProperty.call(definedVars, k) || Object.prototype.hasOwnProperty.call(definedVars, base);
        const inSchema = schemaByName.has(base);
        const isDef = inVars || inSchema;
        const initValue = Object.prototype.hasOwnProperty.call(definedVars, k)
          ? definedVars[k]
          : (Object.prototype.hasOwnProperty.call(definedVars, base)
            ? definedVars[base]
            : (inSchema ? schemaByName.get(base).initValue : undefined));
        map.set(k, {
          name: k,
          defined: isDef,
          scope: k.startsWith("global.") ? "global" : "page",
          initValue,
          readCount: 0,
          writeCount: 0,
          refs: [],
        });
      }
      return map.get(k);
    };

    Object.keys(definedVars).forEach((k) => ensure(k));
    schemaByName.forEach((meta, base) => ensure(meta.isGlobal ? `global.${base}` : base));

    const tplRe = /\{\{\s*(globals?|vars?)\.([A-Za-z0-9_\-]+)\s*\}\}/g;
    const scanTpl = (str, pageIdx, pageName, w, source) => {
      if (typeof str !== "string" || !str.includes("{{")) return;
      tplRe.lastIndex = 0;
      let m;
      while ((m = tplRe.exec(str)) !== null) {
        const rec = ensure(m[2], m[1]);
        if (!rec) continue;
        rec.readCount++;
        rec.refs.push({ pageIdx, pageName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.type, kind: "read", source });
      }
    };

    const inputTypes = new Set(["ctrl_input", "ctrl_select", "ctrl_spinbox", "ctrl_slider", "ctrl_switch", "ctrl_checkbox", "ctrl_radio", "ctrl_date", "ctrl_textarea", "ctrl_dial"]);
    pages.forEach((pg, pIdx) => {
      const pName = pg.name || `第 ${pIdx + 1} 页`;
      (pg.widgets || []).forEach((w) => {
        widgetLoc.set(w.id, { pageIdx: pIdx, pageName: pName, widget: w });
        const bv = w.style?.bindVar || w.bindVar;
        if (bv) {
          const rec = ensure(bv);
          if (rec) {
            rec.readCount++;
            rec.refs.push({ pageIdx: pIdx, pageName: pName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.type, kind: "read", source: "bindVar" });
            if (inputTypes.has(w.type) && w.style?.bindMode !== "read") {
              rec.writeCount++;
              rec.refs.push({ pageIdx: pIdx, pageName: pName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.type, kind: "write", source: "bindVar(双向)" });
            }
          }
        }
        scanTpl(w.title, pIdx, pName, w, "title");
        if (w.style && typeof w.style === "object") {
          ["text", "label", "subtitle", "placeholder", "url", "html"].forEach((sk) => {
            scanTpl(w.style[sk], pIdx, pName, w, `style.${sk}`);
          });
        }
      });
    });

    const ixList = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    const exprVarRe = /\b(globals?|vars?)\.([A-Za-z0-9_\-]+)\b/g;
    const scanAction = (sl, params, cond, loc, labelPrefix = "联动") => {
      const w = loc.widget;
      const p = params && typeof params === "object" ? params : {};
      if (["set_var", "toggle_var", "inc_var"].includes(sl)) {
        const vn = p.varName || p.key || p.name;
        const rec = ensure(vn);
        if (rec) {
          rec.writeCount++;
          rec.refs.push({ pageIdx: loc.pageIdx, pageName: loc.pageName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.id, kind: "write", source: `${labelPrefix}:${sl}` });
        }
      } else if (sl === "batch_set_var" && p.vars && typeof p.vars === "object") {
        const keys = Array.isArray(p.vars) ? p.vars.map((x) => x?.name || x?.key) : Object.keys(p.vars);
        keys.forEach((vn) => {
          const rec = ensure(vn);
          if (!rec) return;
          rec.writeCount++;
          rec.refs.push({ pageIdx: loc.pageIdx, pageName: loc.pageName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.id, kind: "write", source: `${labelPrefix}:batch_set_var` });
        });
      }
      const condText = [cond, p.value, p.expr, p.text, p.message, p.title].filter((x) => typeof x === "string").join(" ");
      if (condText && /(?:globals?|vars?)\./.test(condText)) {
        exprVarRe.lastIndex = 0;
        let m;
        while ((m = exprVarRe.exec(condText)) !== null) {
          const rec = ensure(m[2], m[1]);
          if (!rec) continue;
          rec.readCount++;
          rec.refs.push({ pageIdx: loc.pageIdx, pageName: loc.pageName, widgetId: w.id, widgetTitle: w.title || w.objectName || w.id, kind: "read", source: `${labelPrefix}表达式` });
        }
      }
      // 递归检查 confirm_dialog 等嵌套 onConfirm / onCancel 子动作
      ["onConfirm", "onCancel"].forEach((branchKey) => {
        const sub = p[branchKey];
        const subList = Array.isArray(sub) ? sub : (sub && typeof sub === "object" ? [sub] : []);
        subList.forEach((actObj) => {
          if (actObj && typeof actObj === "object") {
            scanAction(String(actObj.slot || actObj.action || ""), actObj.params || actObj, actObj.condition, loc, `${labelPrefix}.${branchKey}`);
          }
        });
      });
    };

    ixList.forEach((ix) => {
      if (!ix) return;
      const loc = widgetLoc.get(ix.sourceId) || { pageIdx: 0, pageName: pages[0]?.name || "第 1 页", widget: { id: ix.sourceId, title: ix.sourceId || "全局联动" } };
      if (ix.sourceId === "__var__" && ix.signal === "onVarChange") {
        const watchVn = ix.params?.watchVar || ix.params?.sourceVar || ix.sourceVar;
        const rec = ensure(watchVn);
        if (rec) {
          rec.readCount++;
          rec.refs.push({ pageIdx: loc.pageIdx, pageName: loc.pageName, widgetId: ix.targetId || "", widgetTitle: `变量监听(${rec.name})`, kind: "read", source: "onVarChange" });
        }
      }
      scanAction(String(ix.slot || ""), ix.params, ix.condition, loc, "联动");
    });

    const items = [...map.values()]
      .map((it) => {
        let status = "ok";
        if (!it.defined) status = "undefined_ref";
        else if (it.readCount === 0 && it.writeCount === 0) status = "unused";
        return { ...it, status };
      })
      .sort((a, b) => {
        const prio = { undefined_ref: 0, unused: 1, ok: 2 };
        return (prio[a.status] - prio[b.status]) || a.name.localeCompare(b.name);
      });

    return {
      items,
      summary: {
        total: items.length,
        definedCount: items.filter((x) => x.defined).length,
        undefinedCount: items.filter((x) => x.status === "undefined_ref").length,
        unusedCount: items.filter((x) => x.status === "unused").length,
      },
    };
  }

  /** 打开 Qt 风格「内存变量读写引用追踪与孤立体检」弹窗 */
  openVarsUsageModal() {
    if (!this.dashboard) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biVarAuditModal");
    if (old) old.remove();
    const audit = this.inspectMemoryVarsUsage();
    const s = audit.summary;

    const mask = document.createElement("div");
    mask.id = "biVarAuditModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:680px;max-width:95vw;">
        <div class="modal-head">
          <h3>内存变量引用追踪与体检</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bvaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;font-size:12px;">
            <select class="ctrl-select" id="bvaFilter" style="width:155px;">
              <option value="">全部变量 (${s.total})</option>
              <option value="undefined_ref">未定义引用 (${s.undefinedCount})</option>
              <option value="unused">孤立未使用 (${s.unusedCount})</option>
              <option value="ok">正常读写 (${s.total - s.undefinedCount - s.unusedCount})</option>
            </select>
            <span class="mono" style="margin-left:auto;font-size:11.5px;color:var(--text-secondary);">已定义 ${s.definedCount} · 未定义引用 ${s.undefinedCount} · 孤立 ${s.unusedCount}</span>
          </div>
          <div id="bvaListWrap" style="max-height:360px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;"></div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bvaDone">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bvaClose").onclick = close;
    mask.querySelector("#bvaDone").onclick = close;

    const filterSel = mask.querySelector("#bvaFilter");
    const listWrap = mask.querySelector("#bvaListWrap");
    const statusBadge = {
      ok: `<span class="badge" style="color:#16a34a;">正常</span>`,
      undefined_ref: `<span class="badge" style="color:#dc2626;">未定义</span>`,
      unused: `<span class="badge" style="color:#d97706;">孤立</span>`,
    };

    const renderList = () => {
      const f = filterSel.value;
      const rows = f ? audit.items.filter((it) => it.status === f) : audit.items;
      if (!rows.length) {
        listWrap.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-tertiary);font-size:12px;">—</div>`;
        return;
      }
      listWrap.innerHTML = `
        <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:5px 8px;text-align:left;vertical-align:middle;">变量名</th>
              <th style="padding:5px 8px;text-align:left;width:96px;vertical-align:middle;">初始值</th>
              <th style="padding:5px 8px;text-align:center;width:72px;vertical-align:middle;">读 / 写</th>
              <th style="padding:5px 8px;text-align:center;width:62px;vertical-align:middle;">状态</th>
              <th style="padding:5px 8px;text-align:left;vertical-align:middle;">引用定位</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((it) => `
              <tr>
                <td class="mono" style="padding:4px 8px;font-weight:700;color:var(--accent);vertical-align:middle;">${escH(it.name)}</td>
                <td class="mono" style="padding:4px 8px;color:var(--text-secondary);vertical-align:middle;">${it.defined ? escH(JSON.stringify(it.initValue)) : "—"}</td>
                <td class="mono" style="padding:4px 8px;text-align:center;vertical-align:middle;">${it.readCount} / ${it.writeCount}</td>
                <td style="padding:4px 8px;text-align:center;vertical-align:middle;">${statusBadge[it.status]}</td>
                <td style="padding:4px 8px;vertical-align:middle;">
                  ${it.refs.length ? it.refs.slice(0, 4).map((rf) => `<button type="button" class="btn btn-xs" style="margin:1px 2px;" data-bva-jump="${rf.pageIdx}:${escH(rf.widgetId)}" title="${escH(rf.pageName)} · ${escH(rf.source)}">${rf.kind === "write" ? "✎" : "👁"} ${escH(String(rf.widgetTitle).slice(0, 10))}</button>`).join("") : "—"}
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      listWrap.querySelectorAll("[data-bva-jump]").forEach((btn) => {
        btn.onclick = () => {
          const raw = btn.dataset.bvaJump;
          const sepIdx = raw.indexOf(":");
          const pIdx = Number(raw.slice(0, sepIdx));
          const wid = raw.slice(sepIdx + 1);
          if (wid && this.locateWidgetAcrossPages(pIdx, wid)) close();
        };
      });
    };
    filterSel.onchange = renderList;
    renderList();
  }

  /**
   * 借鉴 Qt / Figma 批量样式同步：以多选中的主选组件为母版，将其纯视觉样式批量同步至其余未锁定选中组件（不覆盖绑定变量与业务文案）
   */
  syncStyleFromPrimary() {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id));
    if (list.length < 2) {
      showToast("请先多选至少 2 个组件再执行外观样式同步", "info");
      return { ok: false, updatedCount: 0 };
    }
    const src = list.find((w) => w.id === this.selectedId) || list[0];
    const targets = list.filter((w) => w.id !== src.id && !w.locked);
    if (!targets.length) {
      showToast("其余选中组件均已锁定，无法同步外观样式", "info");
      return { ok: false, updatedCount: 0 };
    }
    const visualKeys = [
      "bg", "background", "border", "borderColor", "borderWidth",
      "borderRadius", "radius", "shadow", "boxShadow",
      "color", "textColor", "fontSize", "fontWeight",
      "opacity", "frame", "transparent", "accent", "align", "padding",
    ];
    const srcStyle = src.style && typeof src.style === "object" ? src.style : {};
    const patch = {};
    visualKeys.forEach((k) => {
      if (Object.prototype.hasOwnProperty.call(srcStyle, k)) {
        patch[k] = srcStyle[k];
      }
    });

    this.snapshot(`同步外观样式至 ${targets.length} 个组件`);
    targets.forEach((tw) => {
      const nextSt = { ...(tw.style || {}) };
      visualKeys.forEach((k) => {
        if (Object.prototype.hasOwnProperty.call(patch, k)) nextSt[k] = patch[k];
        else delete nextSt[k];
      });
      tw.style = nextSt;
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将「${src.title || src.objectName || src.type}」外观同步至 ${targets.length} 个组件`, "ok");
    return { ok: true, sourceId: src.id, updatedCount: targets.length };
  }

  /**
   * 借鉴专业工业 HMI 质检：全大屏扫描全部子页组件越界与非容器组件重叠遮挡问题
   */
  auditLayoutGeometry() {
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const pages = this.pages || [];
    const outOfBounds = [];
    const overlaps = [];

    pages.forEach((pg, pIdx) => {
      const pName = pg.name || `第 ${pIdx + 1} 页`;
      const visibleList = (pg.widgets || []).filter((w) => w && w.visible !== false);

      // 1. 顶层组件画布越界检查
      visibleList.forEach((w) => {
        if (w.parentId) return;
        const x = Number(w.x || 0);
        const y = Number(w.y || 0);
        const ww = Number(w.w || 0);
        const hh = Number(w.h || 0);
        const dirs = [];
        if (x < 0) dirs.push(`左越界 ${Math.round(x)}px`);
        if (y < 0) dirs.push(`上越界 ${Math.round(y)}px`);
        if (x + ww > cw) dirs.push(`右越界 +${Math.round(x + ww - cw)}px`);
        if (y + hh > ch) dirs.push(`下越界 +${Math.round(y + hh - ch)}px`);
        if (dirs.length) {
          outOfBounds.push({
            kind: "oob",
            pageIdx: pIdx,
            pageName: pName,
            widgetId: w.id,
            widgetTitle: w.title || w.objectName || w.type,
            detail: dirs.join(" / "),
          });
        }
      });

      // 2. 同父层级非容器可见组件重叠检测（忽略装饰背景件，交集宽高均 >= 8px 才判定实质遮挡）
      const byParent = new Map();
      visibleList.forEach((w) => {
        if (CONTAINER_WIDGET_TYPES.has(w.type) || w.type === "decoration") return;
        const pk = w.parentId || "__root__";
        if (!byParent.has(pk)) byParent.set(pk, []);
        byParent.get(pk).push(w);
      });
      byParent.forEach((grp) => {
        for (let i = 0; i < grp.length; i++) {
          const a = grp[i];
          const ax1 = Number(a.x || 0); const ay1 = Number(a.y || 0);
          const ax2 = ax1 + Number(a.w || 0); const ay2 = ay1 + Number(a.h || 0);
          for (let j = i + 1; j < grp.length; j++) {
            const b = grp[j];
            const bx1 = Number(b.x || 0); const by1 = Number(b.y || 0);
            const bx2 = bx1 + Number(b.w || 0); const by2 = by1 + Number(b.h || 0);
            const ix = Math.min(ax2, bx2) - Math.max(ax1, bx1);
            const iy = Math.min(ay2, by2) - Math.max(ay1, by1);
            if (ix >= 8 && iy >= 8) {
              overlaps.push({
                kind: "overlap",
                pageIdx: pIdx,
                pageName: pName,
                widgetId: a.id,
                peerId: b.id,
                widgetTitle: `${a.title || a.objectName || a.type} ∩ ${b.title || b.objectName || b.type}`,
                detail: `重叠 ${Math.round(ix)}×${Math.round(iy)}px`,
              });
            }
          }
        }
      });
    });

    return {
      canvas: { width: cw, height: ch },
      outOfBounds,
      overlaps,
      summary: {
        total: outOfBounds.length + overlaps.length,
        outOfBoundsCount: outOfBounds.length,
        overlapCount: overlaps.length,
      },
    };
  }

  /** 一键将全大屏所有子页的未锁定越界顶层组件收回画布安全区内（单步可撤销） */
  clampOutOfBoundsWidgets() {
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const pages = this.pages || [];
    const fixes = [];
    pages.forEach((pg) => {
      (pg.widgets || []).forEach((w) => {
        if (!w || w.parentId || w.locked || w.visible === false) return;
        let nw = Math.min(cw, Math.max(20, Number(w.w || 120)));
        let nh = Math.min(ch, Math.max(20, Number(w.h || 40)));
        let nx = Math.max(0, Math.min(cw - nw, Number(w.x || 0)));
        let ny = Math.max(0, Math.min(ch - nh, Number(w.y || 0)));
        if (nx !== Number(w.x || 0) || ny !== Number(w.y || 0) || nw !== Number(w.w || 0) || nh !== Number(w.h || 0)) {
          fixes.push({ w, nx: Math.round(nx), ny: Math.round(ny), nw: Math.round(nw), nh: Math.round(nh) });
        }
      });
    });
    if (!fixes.length) {
      showToast("所有未锁定组件均在画布安全区内", "ok");
      return { fixedCount: 0 };
    }
    this.snapshot(`收回 ${fixes.length} 个越界组件至画布内`);
    fixes.forEach(({ w, nx, ny, nw, nh }) => {
      w.x = nx; w.y = ny; w.w = nw; w.h = nh;
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${fixes.length} 个越界组件收回至 ${cw}×${ch} 画布内`, "ok");
    return { fixedCount: fixes.length };
  }

  /** 打开「全大屏越界与重叠几何体检」弹窗 */
  openLayoutAuditModal() {
    if (!this.dashboard) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biLayoutAuditModal");
    if (old) old.remove();

    const mask = document.createElement("div");
    mask.id = "biLayoutAuditModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:640px;max-width:95vw;">
        <div class="modal-head">
          <h3>大屏布局越界与重叠体检</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="blaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;font-size:12px;">
            <select class="ctrl-select" id="blaFilter" style="width:140px;">
              <option value="">全部问题</option>
              <option value="oob">仅画布越界</option>
              <option value="overlap">仅组件重叠</option>
            </select>
            <span id="blaStat" class="mono" style="margin-left:auto;font-size:11.5px;color:var(--text-secondary);"></span>
          </div>
          <div id="blaListWrap" style="max-height:340px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;"></div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="blaClamp">一键收回越界组件</button>
          <button type="button" class="btn btn-xs" id="blaDone">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#blaClose").onclick = close;
    mask.querySelector("#blaDone").onclick = close;

    const filterSel = mask.querySelector("#blaFilter");
    const statEl = mask.querySelector("#blaStat");
    const listWrap = mask.querySelector("#blaListWrap");

    const renderAudit = () => {
      const res = this.auditLayoutGeometry();
      const s = res.summary;
      statEl.textContent = `画布 ${res.canvas.width}×${res.canvas.height} · 越界 ${s.outOfBoundsCount} · 重叠 ${s.overlapCount}`;
      const f = filterSel.value;
      const rows = [
        ...(f === "overlap" ? [] : res.outOfBounds),
        ...(f === "oob" ? [] : res.overlaps),
      ];
      if (!rows.length) {
        listWrap.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-tertiary);font-size:12px;">布局体检通过，未发现几何冲突</div>`;
        return;
      }
      listWrap.innerHTML = `
        <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:5px 8px;width:66px;text-align:center;vertical-align:middle;">类型</th>
              <th style="padding:5px 8px;width:86px;text-align:left;vertical-align:middle;">子页</th>
              <th style="padding:5px 8px;text-align:left;vertical-align:middle;">涉及组件</th>
              <th style="padding:5px 8px;width:150px;text-align:left;vertical-align:middle;">几何详情</th>
              <th style="padding:5px 8px;width:54px;text-align:center;vertical-align:middle;">定位</th>
            </tr>
          </thead>
          <tbody>
            ${rows.slice(0, 120).map((it) => `
              <tr>
                <td style="padding:4px 8px;text-align:center;vertical-align:middle;">
                  <span class="badge" style="color:${it.kind === "oob" ? "#dc2626" : "#d97706"};">${it.kind === "oob" ? "越界" : "重叠"}</span>
                </td>
                <td style="padding:4px 8px;color:var(--text-secondary);vertical-align:middle;">${escH(it.pageName)}</td>
                <td style="padding:4px 8px;font-weight:600;vertical-align:middle;">${escH(it.widgetTitle)}</td>
                <td class="mono" style="padding:4px 8px;font-size:11px;color:var(--text-secondary);vertical-align:middle;">${escH(it.detail)}</td>
                <td style="padding:4px 8px;text-align:center;vertical-align:middle;">
                  <button type="button" class="btn btn-xs" data-bla-jump="${it.pageIdx}:${escH(it.widgetId)}">跳</button>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      listWrap.querySelectorAll("[data-bla-jump]").forEach((btn) => {
        btn.onclick = () => {
          const raw = btn.dataset.blaJump;
          const idx = raw.indexOf(":");
          if (this.locateWidgetAcrossPages(Number(raw.slice(0, idx)), raw.slice(idx + 1))) close();
        };
      });
    };

    filterSel.onchange = renderAudit;
    mask.querySelector("#blaClamp").onclick = () => {
      this.clampOutOfBoundsWidgets();
      renderAudit();
    };
    renderAudit();
  }

  /**
   * 借鉴专业大屏适配：对当前页或全大屏所有子页组件执行全局字号等量微调（安全限幅 10~72px，单步可撤销）
   * @param {number} deltaPx 字号增量（如 +2 / +1 / -1 / -2）
   * @param {"page"|"all"} scope 作用范围
   */
  scaleScreenFonts(deltaPx = 2, scope = "all") {
    const delta = Number(deltaPx || 0);
    if (!delta || !this.dashboard?.config) return { touchedWidgets: 0, touchedProps: 0 };
    const targetPages = scope === "page"
      ? [this.pages?.[this.activePageIdx]].filter(Boolean)
      : (this.pages || []);
    const widgets = targetPages.flatMap((p) => p?.widgets || []).filter((w) => w && !w.locked);
    if (!widgets.length) {
      showToast("当前范围暂无可调字号的未锁定组件", "info");
      return { touchedWidgets: 0, touchedProps: 0 };
    }
    const fontKeys = ["fontSize", "titleFontSize", "valueFontSize"];
    const clampFs = (v) => Math.max(10, Math.min(72, Math.round(v)));
    this.snapshot(`全局字号调整 (${delta > 0 ? `+${delta}` : delta}px)`);

    let touchedWidgets = 0;
    let touchedProps = 0;
    widgets.forEach((w) => {
      const st = (w.style = w.style && typeof w.style === "object" ? w.style : {});
      let hit = false;
      fontKeys.forEach((fk) => {
        if (st[fk] !== undefined && st[fk] !== null && st[fk] !== "" && Number.isFinite(Number(st[fk]))) {
          st[fk] = clampFs(Number(st[fk]) + delta);
          touchedProps++;
          hit = true;
        }
      });
      if (!hit) {
        const defaultFs = w.type === "title" ? 22 : (w.type === "kpi" ? 26 : 13);
        st.fontSize = clampFs(defaultFs + delta);
        touchedProps++;
        hit = true;
      }
      if (hit) touchedWidgets++;
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${touchedWidgets} 个组件字号整体调整 ${delta > 0 ? `+${delta}` : delta}px`, "ok");
    return { touchedWidgets, touchedProps };
  }

  /** 打开 Qt 风格「全大屏字号全局微调」紧凑弹窗 */
  openGlobalFontScaleModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biFontScaleModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biFontScaleModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>大屏全局字号微调</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bfsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">作用范围</label>
            <select class="ctrl-select" id="bfsScope" style="flex:1;">
              <option value="all">全部子页 (${(this.pages || []).length} 页)</option>
              <option value="page">仅当前子页</option>
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">调整步进</label>
            <select class="ctrl-select" id="bfsDelta" style="flex:1;">
              <option value="2">整体放大 +2 px</option>
              <option value="1">整体放大 +1 px</option>
              <option value="-1">整体缩小 -1 px</option>
              <option value="-2">整体缩小 -2 px</option>
              <option value="4">大屏投影放大 +4 px</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bfsCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bfsRun">立即应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bfsClose").onclick = close;
    mask.querySelector("#bfsCancel").onclick = close;
    mask.querySelector("#bfsRun").onclick = () => {
      this.scaleScreenFonts(Number(mask.querySelector("#bfsDelta").value), mask.querySelector("#bfsScope").value);
      close();
    };
  }

  /**
   * 借鉴专业设计软件图层锁定：一键锁定当前页所有背景/装饰/标题与顶层容器底座，防误拖拽（单步可撤销）
   */
  lockBackgroundWidgets() {
    const list = this.widgets || [];
    const bgTypes = new Set(["decoration", "image", "title", ...CONTAINER_WIDGET_TYPES]);
    const targets = list.filter((w) => w && !w.parentId && !w.locked && bgTypes.has(w.type));
    if (!targets.length) {
      showToast("当前页暂无未锁定的背景、装饰或容器底座", "info");
      return { lockedCount: 0 };
    }
    this.snapshot(`锁定 ${targets.length} 个背景/容器底座`);
    targets.forEach((w) => { w.locked = true; });
    this.renderCanvas?.();
    this.renderLayers?.();
    this._syncBottomStatusBar?.();
    showToast(`已锁定 ${targets.length} 个背景/装饰与容器底座（可从底栏一键解锁）`, "ok");
    return { lockedCount: targets.length };
  }

  /**
   * 借鉴 Figma / Qt 卡片网格排版：无需套入容器，将多选同层未锁定组件按 N 列 + 固定间距整齐排布为自由画布宫格（单步可撤销）
   */
  arrangeSelectionAsGrid(opts = {}) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再执行宫格排布", "info");
      return { ok: false, count: 0, rows: 0, cols: 0 };
    }
    const baseParent = list[0].parentId || null;
    if (list.some((w) => (w.parentId || null) !== baseParent)) {
      showToast("宫格排布仅支持同一父容器（或同一画布层级）内的组件", "warn");
      return { ok: false, count: 0, rows: 0, cols: 0 };
    }
    const cols = Math.max(1, Math.min(list.length, Math.round(Number(opts.cols || Math.min(3, list.length)))));
    const gapX = Math.max(0, Number(opts.gapX ?? 16));
    const gapY = Math.max(0, Number(opts.gapY ?? 16));
    const sameSize = opts.sameSize !== false;

    const sorted = [...list].sort((a, b) => (Math.abs((a.y || 0) - (b.y || 0)) > 16 ? (a.y || 0) - (b.y || 0) : (a.x || 0) - (b.x || 0)));
    const originX = Math.min(...sorted.map((w) => Number(w.x || 0)));
    const originY = Math.min(...sorted.map((w) => Number(w.y || 0)));
    const primary = sorted.find((w) => w.id === this.selectedId) || sorted[0];
    const cellW = sameSize ? Math.max(40, Math.round(Number(primary.w || 200))) : Math.max(...sorted.map((w) => Number(w.w || 200)));
    const cellH = sameSize ? Math.max(24, Math.round(Number(primary.h || 120))) : Math.max(...sorted.map((w) => Number(w.h || 120)));

    this.snapshot(`宫格排布 ${sorted.length} 个组件 (${cols} 列)`);
    sorted.forEach((w, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      w.x = Math.round(originX + c * (cellW + gapX));
      w.y = Math.round(originY + r * (cellH + gapY));
      if (sameSize) {
        w.w = cellW;
        w.h = cellH;
      }
      this._patchWidgetGeomDom?.(w);
    });
    const rows = Math.ceil(sorted.length / cols);
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已按 ${rows} 行 × ${cols} 列宫格整齐排布 ${sorted.length} 个组件`, "ok");
    return { ok: true, count: sorted.length, rows, cols };
  }

  /** 打开「自由画布宫格排布」紧凑配置弹窗 */
  openGridArrangeModal() {
    const cnt = this.multiSelected ? this.multiSelected.size : 0;
    if (cnt < 2) {
      showToast("请先多选至少 2 个组件再执行宫格排布", "info");
      return;
    }
    const old = document.getElementById("biGridArrangeModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biGridArrangeModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>自由画布宫格排布 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${cnt} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bgaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">每行列数</label>
            <select class="ctrl-select" id="bgaCols" style="flex:1;">
              <option value="2" ${cnt <= 4 ? "selected" : ""}>2 列</option>
              <option value="3" ${cnt > 4 && cnt <= 9 ? "selected" : ""}>3 列</option>
              <option value="4" ${cnt > 9 ? "selected" : ""}>4 列</option>
              <option value="5">5 列</option>
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">行列间距</label>
            <input type="number" class="ctrl-input mono" id="bgaGapX" value="16" min="0" max="120" style="width:76px;" title="水平间距(px)" />
            <span style="color:var(--text-tertiary);">×</span>
            <input type="number" class="ctrl-input mono" id="bgaGapY" value="16" min="0" max="120" style="width:76px;" title="垂直间距(px)" />
            <span style="color:var(--text-tertiary);">px</span>
          </div>
          <div style="padding-left:76px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="bgaSame" checked />统一对齐为主选组件宽高</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bgaCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bgaRun">立即排布</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bgaClose").onclick = close;
    mask.querySelector("#bgaCancel").onclick = close;
    mask.querySelector("#bgaRun").onclick = () => {
      this.arrangeSelectionAsGrid({
        cols: Number(mask.querySelector("#bgaCols").value),
        gapX: Number(mask.querySelector("#bgaGapX").value),
        gapY: Number(mask.querySelector("#bgaGapY").value),
        sameSize: mask.querySelector("#bgaSame").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Qt 多页工作台脚手架：一键依据全大屏子页列表生成顶部导航按钮组，并自动写入 switch_page 信号-槽联动（单步可撤销）
   */
  generatePageNavButtons(opts = {}) {
    const pages = this.pages || [];
    if (pages.length < 2) {
      showToast("当前大屏少于 2 个子页，无需生成多页导航条", "info");
      return { ok: false, createdButtons: 0, createdIx: 0, pagesTouched: 0 };
    }
    const syncAllPages = Boolean(opts.syncAllPages);
    const btnW = Math.max(72, Math.round(Number(opts.btnWidth || 116)));
    const btnH = Math.max(28, Math.round(Number(opts.btnHeight || 34)));
    const gap = Math.max(4, Math.round(Number(opts.gap ?? 10)));
    const startX = Math.round(Number(opts.startX ?? 20));
    const startY = Math.round(Number(opts.startY ?? 12));

    this.snapshot(`一键生成多页导航按钮条 (${pages.length} 页)`);
    this.dashboard.config.interactions = Array.isArray(this.dashboard.config.interactions)
      ? this.dashboard.config.interactions
      : [];
    const ixList = this.dashboard.config.interactions;
    const targetPageIndices = syncAllPages
      ? pages.map((_, i) => i)
      : [this.activePageIdx || 0];

    const ts = Date.now().toString(36);
    let createdButtons = 0;
    let createdIx = 0;
    targetPageIndices.forEach((hostIdx) => {
      const hostPg = pages[hostIdx];
      if (!hostPg) return;
      hostPg.widgets = Array.isArray(hostPg.widgets) ? hostPg.widgets : [];
      let maxZ = Math.max(10, ...hostPg.widgets.map((x) => Number(x.zIndex || 1)));
      pages.forEach((targetPg, tIdx) => {
        const wid = `w_nav_${ts}_p${hostIdx}_to${tIdx}`;
        const isCurrent = hostIdx === tIdx;
        const pLabel = targetPg.name || `第 ${tIdx + 1} 页`;
        hostPg.widgets.push({
          id: wid,
          type: "ctrl_button",
          title: pLabel,
          objectName: `btnNav_p${hostIdx + 1}_to${tIdx + 1}`,
          x: startX + tIdx * (btnW + gap),
          y: startY,
          w: btnW,
          h: btnH,
          zIndex: ++maxZ,
          style: {
            label: pLabel,
            bg: isCurrent ? "#2563EB" : "#1E293B",
            color: "#F8FAFC",
            borderRadius: 6,
            fontSize: 13,
          },
        });
        createdButtons++;
        ixList.push({
          id: `ix_nav_${ts}_p${hostIdx}_to${tIdx}`,
          sourceId: wid,
          signal: "click",
          slot: "switch_page",
          targetId: "__page__",
          params: { pageIndex: tIdx },
        });
        createdIx++;
      });
    });

    this.renderAll?.();
    showToast(`已生成 ${createdButtons} 个导航按钮并自动绑定 ${createdIx} 条切页联动`, "ok");
    return { ok: true, createdButtons, createdIx, pagesTouched: targetPageIndices.length };
  }

  /** 打开「一键生成多页导航条」紧凑弹窗 */
  openGeneratePageNavModal() {
    const pages = this.pages || [];
    if (pages.length < 2) {
      showToast("当前大屏少于 2 个子页，请先新建子页再生成导航条", "info");
      return;
    }
    const old = document.getElementById("biGenNavModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biGenNavModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>一键生成子页导航按钮条 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${pages.length} 页)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bgnClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">投放范围</label>
            <select class="ctrl-select" id="bgnScope" style="flex:1;">
              <option value="all">同步投放至全部 ${pages.length} 个子页顶部</option>
              <option value="cur">仅投放至当前子页顶部</option>
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">按钮宽×高</label>
            <input type="number" class="ctrl-input mono" id="bgnW" value="116" min="72" max="260" style="width:76px;" />
            <span style="color:var(--text-tertiary);">×</span>
            <input type="number" class="ctrl-input mono" id="bgnH" value="34" min="28" max="64" style="width:76px;" />
            <span style="color:var(--text-tertiary);">px</span>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bgnCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bgnRun">生成并绑定切页</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bgnClose").onclick = close;
    mask.querySelector("#bgnCancel").onclick = close;
    mask.querySelector("#bgnRun").onclick = () => {
      this.generatePageNavButtons({
        syncAllPages: mask.querySelector("#bgnScope").value === "all",
        btnWidth: Number(mask.querySelector("#bgnW").value),
        btnHeight: Number(mask.querySelector("#bgnH").value),
      });
      close();
    };
  }

  /**
   * 借鉴 Qt QDialog 脚手架：一键将选中组件封装进新建标准确认/取消弹窗 (ctrl_dialog)，
   * 并在原位置自动生成触发按钮与 click -> open_dialog 信号-槽联动（单步可撤销）
   */
  wrapSelectionInDialog(opts = {}) {
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const list = (this.widgets || []).filter((w) => rawIds.includes(w.id) && !w.locked && w.type !== "ctrl_dialog");
    if (!list.length) {
      showToast("请先选中至少 1 个未锁定组件再封装为弹窗", "info");
      return { ok: false, wrappedCount: 0 };
    }
    const cw = Math.max(640, Number(this.dashboard?.config?.canvas?.width || this.dashboard?.config?.width || 1280));
    const ch = Math.max(400, Number(this.dashboard?.config?.canvas?.height || this.dashboard?.config?.height || 720));
    const pad = 16;
    const minX = Math.min(...list.map((w) => Number(w.x || 0)));
    const minY = Math.min(...list.map((w) => Number(w.y || 0)));
    const maxR = Math.max(...list.map((w) => Number(w.x || 0) + Number(w.w || 160)));
    const maxB = Math.max(...list.map((w) => Number(w.y || 0) + Number(w.h || 40)));
    const dlgW = Math.min(cw - 40, Math.max(380, Math.round((maxR - minX) + pad * 2)));
    const dlgH = Math.min(ch - 40, Math.max(220, Math.round((maxB - minY) + 96 + pad * 2)));
    const dlgX = Math.max(20, Math.round((cw - dlgW) / 2));
    const dlgY = Math.max(20, Math.round((ch - dlgH) / 2));

    const ts = Date.now().toString(36);
    const dlgId = `dlg_${ts}`;
    const btnId = `btn_open_${ts}`;
    const title = String(opts.title || "参数配置弹窗").trim();
    const okText = String(opts.okText || "确认执行").trim();
    const cancelText = String(opts.cancelText || "取消").trim();
    const okDanger = Boolean(opts.okDanger);
    const btnText = String(opts.btnText || `打开${title}`).trim();

    this.snapshot(`封装 ${list.length} 个组件为标准弹窗「${title}」`);
    const maxZ = Math.max(20, ...(this.widgets || []).map((x) => Number(x.zIndex || 1)));
    const dlgWidget = {
      id: dlgId,
      type: "ctrl_dialog",
      title,
      objectName: `dlg_${ts}`,
      x: dlgX,
      y: dlgY,
      w: dlgW,
      h: dlgH,
      zIndex: maxZ + 1,
      style: {
        width: dlgW,
        height: dlgH,
        showFooter: true,
        okText,
        cancelText,
        okDanger,
        closeOnMask: true,
        extraButtons: [],
      },
    };
    const triggerBtn = {
      id: btnId,
      type: "ctrl_button",
      title: btnText,
      objectName: `btnOpen_${ts}`,
      x: Math.max(12, Math.round(minX)),
      y: Math.max(12, Math.round(minY)),
      w: Math.max(140, Math.min(260, btnText.length * 14 + 36)),
      h: 38,
      zIndex: maxZ + 2,
      style: {
        label: btnText,
        text: btnText,
        variant: okDanger ? "danger" : "primary",
        borderRadius: 6,
      },
    };

    list.forEach((w) => {
      w.parentId = dlgId;
      delete w.parentTab;
      w.x = Math.round(Number(w.x || 0) - minX + pad);
      w.y = Math.round(Number(w.y || 0) - minY + pad);
    });
    this.widgets.push(dlgWidget, triggerBtn);

    this.dashboard.config.interactions = Array.isArray(this.dashboard.config.interactions)
      ? this.dashboard.config.interactions
      : [];
    this.dashboard.config.interactions.push({
      id: `ix_open_${ts}`,
      sourceId: btnId,
      signal: "click",
      slot: "open_dialog",
      targetId: dlgId,
      params: {},
    });

    this.multiSelected?.clear();
    this.selectedId = dlgId;
    this.renderAll?.();
    showToast(`已封装为标准弹窗「${title}」并生成触发按钮与打开联动`, "ok");
    return { ok: true, dialogId: dlgId, triggerButtonId: btnId, wrappedCount: list.length };
  }

  /** 打开「封装为标准确认/取消弹窗」配置弹窗 */
  openWrapDialogModal() {
    const rawIds = this.multiSelected && this.multiSelected.size ? [...this.multiSelected] : (this.selectedId ? [this.selectedId] : []);
    if (!rawIds.length) {
      showToast("请先选中需要装入弹窗的组件", "info");
      return;
    }
    const old = document.getElementById("biWrapDlgModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biWrapDlgModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:94vw;">
        <div class="modal-head">
          <h3>封装为标准确认/取消弹窗 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${rawIds.length} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bwdClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:72px;color:var(--text-secondary);">弹窗标题</label>
            <input class="ctrl-input" id="bwdTitle" value="参数配置弹窗" style="flex:1;" />
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:72px;color:var(--text-secondary);">触发按钮</label>
            <input class="ctrl-input" id="bwdBtn" value="打开参数配置" style="flex:1;" />
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:72px;color:var(--text-secondary);">底栏按钮</label>
            <input class="ctrl-input" id="bwdOk" value="确认执行" style="flex:1;" />
            <input class="ctrl-input" id="bwdCancel" value="取消" style="width:90px;" />
          </div>
          <div style="padding-left:80px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="bwdDanger" />确认按钮设为高危红色样式</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bwdNo">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bwdGo">生成弹窗与联动</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bwdClose").onclick = close;
    mask.querySelector("#bwdNo").onclick = close;
    mask.querySelector("#bwdGo").onclick = () => {
      this.wrapSelectionInDialog({
        title: mask.querySelector("#bwdTitle").value,
        btnText: mask.querySelector("#bwdBtn").value,
        okText: mask.querySelector("#bwdOk").value,
        cancelText: mask.querySelector("#bwdCancel").value,
        okDanger: mask.querySelector("#bwdDanger").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Figma Selection Colors：扫描全大屏所有子页组件出现过的全部 HEX 颜色值及使用频次
   */
  inspectScreenColors() {
    const colorKeys = ["bg", "background", "color", "textColor", "borderColor", "accent"];
    const normHex = (val) => {
      const s = String(val || "").trim();
      if (/^#[0-9A-Fa-f]{6}$/.test(s)) return s.toUpperCase();
      if (/^#[0-9A-Fa-f]{3}$/.test(s)) {
        return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
      }
      return null;
    };
    const freq = new Map();
    (this.pages || []).forEach((pg) => {
      (pg.widgets || []).forEach((w) => {
        const st = w?.style;
        if (!st || typeof st !== "object") return;
        colorKeys.forEach((ck) => {
          const hex = normHex(st[ck]);
          if (!hex) return;
          if (!freq.has(hex)) freq.set(hex, { hex, count: 0, widgetIds: new Set() });
          const rec = freq.get(hex);
          rec.count++;
          rec.widgetIds.add(w.id);
        });
      });
    });
    return [...freq.values()]
      .map((r) => ({ hex: r.hex, count: r.count, widgetCount: r.widgetIds.size }))
      .sort((a, b) => b.count - a.count || a.hex.localeCompare(b.hex));
  }

  /** 一键跨全大屏所有子页批量替换指定 HEX 主题色（单步可撤销） */
  batchReplaceScreenColor(oldHex, newHex) {
    const normHex = (val) => {
      const s = String(val || "").trim();
      if (/^#[0-9A-Fa-f]{6}$/.test(s)) return s.toUpperCase();
      if (/^#[0-9A-Fa-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
      return null;
    };
    const src = normHex(oldHex);
    const dst = normHex(newHex);
    if (!src || !dst || src === dst) return { replacedCount: 0, touchedWidgets: 0 };
    const colorKeys = ["bg", "background", "color", "textColor", "borderColor", "accent"];
    const ops = [];
    const touched = new Set();
    (this.pages || []).forEach((pg) => {
      (pg.widgets || []).forEach((w) => {
        const st = w?.style;
        if (!st || typeof st !== "object") return;
        colorKeys.forEach((ck) => {
          if (normHex(st[ck]) === src) {
            ops.push({ st, ck });
            touched.add(w.id);
          }
        });
      });
    });
    if (!ops.length) {
      showToast(`全屏未找到颜色 ${src}`, "info");
      return { replacedCount: 0, touchedWidgets: 0 };
    }
    this.snapshot(`全屏主色批量替换 (${src} → ${dst})`);
    ops.forEach(({ st, ck }) => { st[ck] = dst; });
    this.renderAll?.();
    showToast(`已跨子页将 ${ops.length} 处 ${src} 替换为 ${dst}（涉及 ${touched.size} 个组件）`, "ok");
    return { replacedCount: ops.length, touchedWidgets: touched.size };
  }

  /** 打开 Qt / Figma 风格「全大屏配色盘扫描与主色批量换肤」弹窗 */
  openBatchRecolorModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biRecolorModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biRecolorModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const palette = this.inspectScreenColors();
      mask.innerHTML = `
        <div class="modal-card" style="width:520px;max-width:94vw;">
          <div class="modal-head">
            <h3>全大屏配色盘与批量换肤 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${palette.length} 色)</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="brcClose">✕</button>
          </div>
          <div class="modal-body" style="padding:8px 12px;max-height:360px;overflow-y:auto;">
            ${palette.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="padding:5px 8px;text-align:left;vertical-align:middle;">当前色值</th>
                    <th style="padding:5px 8px;width:90px;text-align:center;vertical-align:middle;">出现次数</th>
                    <th style="padding:5px 8px;width:130px;text-align:center;vertical-align:middle;">替换为</th>
                    <th style="padding:5px 8px;width:66px;text-align:center;vertical-align:middle;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${palette.map((c, idx) => `
                    <tr>
                      <td class="mono" style="padding:4px 8px;vertical-align:middle;">
                        <span style="display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid var(--border-color);background:${c.hex};vertical-align:-2px;margin-right:6px;"></span>${c.hex}
                      </td>
                      <td class="mono" style="padding:4px 8px;text-align:center;vertical-align:middle;">${c.count} 处 / ${c.widgetCount} 项</td>
                      <td style="padding:0;text-align:center;vertical-align:middle;">
                        <input type="color" id="brcPick_${idx}" value="${c.hex}" style="width:56px;height:22px;border:none;background:transparent;cursor:pointer;vertical-align:middle;" />
                      </td>
                      <td style="padding:4px 8px;text-align:center;vertical-align:middle;">
                        <button type="button" class="btn btn-xs btn-primary" data-brc-apply="${idx}" data-brc-old="${c.hex}">替换</button>
                      </td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div style="padding:18px;text-align:center;color:var(--text-tertiary);font-size:12px;">—</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs" id="brcResetTheme" title="清除所有硬编码背景/边框/文字色以响应暗色或浅色主题皮肤">还原主题配色</button>
            <button type="button" class="btn btn-xs" id="brcDone">关闭</button>
          </div>
        </div>`;
      const close = () => mask.remove();
      mask.querySelector("#brcClose").onclick = close;
      mask.querySelector("#brcDone").onclick = close;
      mask.querySelector("#brcResetTheme").onclick = () => {
        this.resetInlineColorsToTheme("all");
        renderBody();
      };
      mask.querySelectorAll("[data-brc-apply]").forEach((btn) => {
        btn.onclick = () => {
          const idx = btn.dataset.brcApply;
          const oldH = btn.dataset.brcOld;
          const newH = mask.querySelector(`#brcPick_${idx}`)?.value;
          if (oldH && newH && oldH.toUpperCase() !== newH.toUpperCase()) {
            this.batchReplaceScreenColor(oldH, newH);
            renderBody();
          }
        };
      });
    };
    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /**
   * 借鉴大屏自适应排版：将多选中的顶层未锁定组件按从左到右等宽平分铺满整个画布宽度（留统一边距与间距，单步可撤销）
   */
  stretchSelectionToCanvasWidth(opts = {}) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.parentId && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个顶层未锁定组件再执行铺满画布宽度", "info");
      return { ok: false, count: 0, eachW: 0 };
    }
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const margin = Math.max(0, Math.round(Number(opts.margin ?? 16)));
    const gap = Math.max(0, Math.round(Number(opts.gap ?? 12)));
    const sorted = [...list].sort((a, b) => Number(a.x || 0) - Number(b.x || 0));
    const topY = Math.min(...sorted.map((w) => Number(w.y || 0)));
    const usable = Math.max(sorted.length * 40, cw - margin * 2 - gap * (sorted.length - 1));
    const eachW = Math.floor(usable / sorted.length);
    const rem = usable - eachW * sorted.length;

    this.snapshot(`等宽平分铺满画布宽 (${sorted.length} 项)`);
    let curX = margin;
    sorted.forEach((w, idx) => {
      const wPx = idx === sorted.length - 1 ? eachW + rem : eachW;
      w.x = curX;
      w.y = Math.round(topY);
      w.w = wPx;
      curX += wPx + gap;
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${sorted.length} 个组件等宽平分铺满 ${cw}px 画布（每项 ${eachW}px）`, "ok");
    return { ok: true, count: sorted.length, eachW, canvasWidth: cw };
  }

  /**
   * 借鉴 Qt / HMI 工程交付：一键汇总全大屏子页、组件对象表、双作用域内存变量与信号-槽联动拓扑为 Markdown 工程说明文档
   */
  buildScreenSpecMarkdown() {
    const dash = this.dashboard || {};
    const cfg = dash.config || {};
    const pages = this.pages || [];
    const cw = Number(cfg.canvas?.width || cfg.width || 1280);
    const ch = Number(cfg.canvas?.height || cfg.height || 720);
    const ixList = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    const varAudit = this.inspectMemoryVarsUsage();
    const totalWidgets = pages.reduce((acc, p) => acc + (p?.widgets?.length || 0), 0);
    const mdEsc = (s) => String(s ?? "—").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

    const lines = [
      `# ${dash.name || "可视化大屏"} · 工程交付设计说明书`,
      "",
      `- **画布规格**：${cw} × ${ch} px`,
      `- **子页总数**：${pages.length} 页`,
      `- **组件总数**：${totalWidgets} 个`,
      `- **内存变量**：${varAudit.summary.total} 个（已定义 ${varAudit.summary.definedCount} / 未定义引用 ${varAudit.summary.undefinedCount} / 孤立 ${varAudit.summary.unusedCount}）`,
      `- **信号-槽联动**：${ixList.length} 条`,
      "",
      "## 一、子页与组件对象清单",
      "",
      "| 子页 | objectName | 标题 | 类型 | 坐标/尺寸 | 数据源 | 绑定变量 |",
      "|---|---|---|---|---|---|---|",
    ];
    const idTitleMap = new Map();
    pages.forEach((pg, pIdx) => {
      const pName = pg.name || `第 ${pIdx + 1} 页`;
      (pg.widgets || []).forEach((w) => {
        idTitleMap.set(w.id, w.objectName || w.title || w.id);
        lines.push(
          `| ${mdEsc(pName)} | \`${mdEsc(w.objectName || w.id)}\` | ${mdEsc(w.title || "—")} | \`${mdEsc(w.type)}\` | (${w.x || 0},${w.y || 0}) ${w.w || 0}×${w.h || 0} | ${mdEsc(w.dataConfig?.datasetCode || "—")} | ${mdEsc(w.style?.bindVar || w.bindVar || "—")} |`
        );
      });
    });

    lines.push("", "## 二、双作用域内存变量清单", "", "| 变量名 | 作用域 | 初始值 | 读/写 | 状态 |", "|---|---|---|---|---|");
    if (varAudit.items.length) {
      varAudit.items.forEach((v) => {
        lines.push(`| \`${mdEsc(v.name)}\` | ${v.scope || "page"} | \`${mdEsc(v.defined ? JSON.stringify(v.initValue) : "未定义")}\` | ${v.readCount} / ${v.writeCount} | ${v.status} |`);
      });
    } else {
      lines.push("| — | — | — | — | — |");
    }

    lines.push("", "## 三、信号-槽联动拓扑表", "", "| # | 源组件 | 信号 | 目标 | 槽动作 | 参数摘要 |", "|---|---|---|---|---|---|");
    if (ixList.length) {
      ixList.forEach((ix, idx) => {
        const src = idTitleMap.get(ix.sourceId) || ix.sourceId || "—";
        const tgt = idTitleMap.get(ix.targetId) || ix.targetId || "—";
        const pSum = ix.params ? JSON.stringify(ix.params).slice(0, 60) : "—";
        lines.push(`| ${idx + 1} | ${mdEsc(src)} | \`${mdEsc(ix.signal)}\` | ${mdEsc(tgt)} | \`${mdEsc(ix.slot)}\` | \`${mdEsc(pSum)}\` |`);
      });
    } else {
      lines.push("| — | — | — | — | — | — |");
    }
    return lines.join("\n");
  }

  /** 打开「全大屏工程交付说明书 (Markdown)」预览、复制与下载弹窗 */
  openScreenSpecModal() {
    if (!this.dashboard) return;
    const md = this.buildScreenSpecMarkdown();
    const old = document.getElementById("biSpecModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biSpecModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:680px;max-width:95vw;">
        <div class="modal-head">
          <h3>大屏工程交付说明书 (Markdown)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bsmClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 12px;">
          <textarea class="ctrl-input mono" id="bsmText" rows="18" readonly style="width:100%;font-size:11.5px;line-height:1.5;resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs btn-primary" id="bsmCopy">复制 Markdown</button>
            <button type="button" class="btn btn-xs" id="bsmDown">下载 .md 文件</button>
          </div>
          <button type="button" class="btn btn-xs" id="bsmDone">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const ta = mask.querySelector("#bsmText");
    ta.value = md;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bsmClose").onclick = close;
    mask.querySelector("#bsmDone").onclick = close;
    mask.querySelector("#bsmCopy").onclick = async () => {
      try { await navigator.clipboard.writeText(md); showToast("已复制工程交付说明书到剪贴板", "ok"); }
      catch { ta.select(); document.execCommand?.("copy"); showToast("已复制工程交付说明书", "ok"); }
    };
    mask.querySelector("#bsmDown").onclick = () => {
      const safeName = String(this.dashboard?.name || "screen_spec").replace(/[\\/:*?"<>|]/g, "_");
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${safeName}_设计说明书.md`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已下载「${safeName}_设计说明书.md」`, "ok");
    };
  }

  /**
   * 借鉴专业排版与 Qt 视图比例：保持当前宽度不变，一键将选中组件高度规整为 16:9 / 4:3 / 1:1 标准画幅比例（单步可撤销）
   * @param {"16:9"|"4:3"|"1:1"} ratioKey
   */
  applyAspectRatioToSelection(ratioKey = "16:9") {
    const ratioMap = { "16:9": 16 / 9, "4:3": 4 / 3, "1:1": 1 };
    const ratio = ratioMap[ratioKey] || (16 / 9);
    const key = ratioMap[ratioKey] ? ratioKey : "16:9";
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const list = (this.widgets || []).filter((w) => rawIds.includes(w.id) && !w.locked);
    if (!list.length) {
      showToast("请先选中未锁定组件再规整比例", "info");
      return { ok: false, count: 0, ratioKey: key };
    }
    this.snapshot(`规整组件比例 (${key}, ${list.length} 项)`);
    list.forEach((w) => {
      const curW = Math.max(40, Math.round(Number(w.w || 240)));
      w.h = Math.max(24, Math.round(curW / ratio));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${list.length} 个组件规整为 ${key} 标准比例`, "ok");
    return { ok: true, count: list.length, ratioKey: key };
  }

  /** 返回 Qt 大屏设计器全部可搜索生产力命令目录（驱动 Ctrl+Shift+P / Alt+Q 命令面板） */
  getScreenActionCatalog() {
    return [
      { id: "find_replace", label: "全大屏跨子页查找与批量替换", kbd: "Ctrl+H", kw: "查找 替换 文本 find replace", run: () => this.openScreenFindReplaceModal() },
      { id: "locator", label: "跨页 / 跨弹窗快速定位对象", kbd: "Ctrl+Shift+O", kw: "定位 搜索 组件 locator", run: () => this.openWidgetLocatorModal() },
      { id: "var_audit", label: "双作用域内存变量读写追踪与孤立体检", kbd: "", kw: "变量 vars 内存 追踪 体检", run: () => this.openVarsUsageModal() },
      { id: "gen_var_form", label: "从内存变量一键自动生成参数配置表单面板", kbd: "", kw: "内存变量 表单 自动生成 bindVar form vars", run: () => this.generateFormFromMemoryVars() },
      { id: "batch_transform", label: "多选组件批量像素微调与统一尺寸 (ΔX/ΔY/W/H)", kbd: "", kw: "微调 坐标 偏移 统一 宽高 尺寸 transform delta", run: () => this.openBatchTransformModal() },
      { id: "unify_size", label: "多选组件一键统一宽高 (最大 / 最小 / 平均尺寸)", kbd: "", kw: "统一 尺寸 等宽 等高 最大 最小 平均 unify size", run: () => this.openUnifySizeModal() },
      { id: "batch_refresh", label: "全大屏 / 本页定时刷新周期一键批量调整", kbd: "", kw: "刷新 周期 轮询 定时 频率 refresh interval polling", run: () => this.openBatchRefreshModal() },
      { id: "layout_audit", label: "全大屏组件越界与重叠几何体检", kbd: "", kw: "越界 重叠 几何 体检 audit", run: () => this.openLayoutAuditModal() },
      { id: "audit_placeholders", label: "全大屏上线前交付体检 (死按钮 / 未绑数据 / 占位词)", kbd: "", kw: "体检 死按钮 占位词 未绑定 上线 交付 检查 audit placeholder dead", run: () => this.openScreenPlaceholderAuditModal() },
      { id: "gen_dashboard_skeleton", label: "一键生成经典指挥大屏「整页骨架蓝图」 (总览/四象限/三栏)", kbd: "", kw: "骨架 蓝图 模板 整页 指挥舱 总览 四象限 skeleton layout", run: () => this.openDashboardSkeletonModal() },
      { id: "bulk_table", label: "批量组件属性表格编辑器", kbd: "", kw: "批量 属性 表格 坐标 宽高", run: () => this.openBulkPropertyTableModal(false) },
      { id: "font_scale", label: "全大屏字号一键整体放大 / 缩小", kbd: "", kw: "字号 字体 放大 缩小 font", run: () => this.openGlobalFontScaleModal() },
      { id: "recolor", label: "全大屏配色盘扫描与主色批量换肤", kbd: "", kw: "颜色 配色 换肤 替换 color", run: () => this.openBatchRecolorModal() },
      { id: "card_chrome", label: "组件卡片外观皮肤令牌一键统一 (圆角/边框/投影)", kbd: "", kw: "卡片 圆角 阴影 玻璃 皮肤 边框 chrome card", run: () => this.openCardChromeModal() },
      { id: "replace_url_prefix", label: "跨子页批量替换图片 / 视频 / 外链 URL 前缀", kbd: "", kw: "路径 网址 前缀 迁移 图片 视频 url prefix", run: () => this.openBatchReplaceUrlModal() },
      { id: "gen_nav", label: "一键生成多子页顶部导航按钮条", kbd: "", kw: "导航 子页 按钮 switch_page", run: () => this.openGeneratePageNavModal() },
      { id: "gen_side_nav", label: "一键生成左侧竖向「多子页侧边导航栏」 (可同步全页)", kbd: "", kw: "侧边栏 左侧 导航 菜单 竖向 sidebar nav switch_page", run: () => this.openSideNavBarModal() },
      { id: "vars_preset_io", label: "全大屏内存变量工况预设 JSON 导出 / 导入切换", kbd: "", kw: "变量 工况 预设 场景 导出 导入 vars preset scenario json", run: () => this.openVarsPresetModal() },
      { id: "gen_status_bar", label: "一键生成底部标准 QStatusBar 状态栏 (灯/变量/时钟)", kbd: "", kw: "状态栏 底部 时钟 指示灯 statusbar qstatusbar", run: () => this.generateStatusBar() },
      { id: "gen_header_banner", label: "一键生成顶部「标准指挥主标题栏」 (标题/副标/时钟)", kbd: "", kw: "标题栏 顶部 横幅 时钟 主标题 banner header", run: () => this.openHeaderBannerModal() },
      { id: "gen_kpi_strip", label: "一键生成顶部等宽「N 列 KPI 指标卡横条」 (3~6 卡)", kbd: "", kw: "kpi 指标卡 横条 看板 顶部 等宽 卡片 strip metrics", run: () => this.openKpiStripModal() },
      { id: "gen_filter_bar", label: "一键生成顶部「多维度筛选条件栏」 (自动注册变量与联动)", kbd: "", kw: "筛选 条件栏 查询 下拉 搜索 过滤 重置 filter bar toolbar", run: () => this.openFilterBarModal() },
      { id: "clone_theme_page", label: "当前子页一键克隆为「深色指挥 / 浅色打印」主题副页", kbd: "", kw: "克隆 副页 深色 浅色 打印 换肤 主题 clone theme page", run: () => this.openCloneThemePageModal() },
      { id: "align_key_object", label: "以主选组件为锚点「关键对象精准对齐」 (Align to Key)", kbd: "", kw: "对齐 关键对象 主选 锚点 边线 中心 align key object", run: () => this.openAlignToKeyModal() },
      { id: "snippet_io", label: "选中组件模板片段 JSON 跨大屏导出 / 导入 (含联动)", kbd: "", kw: "片段 模板 导出 导入 复用 跨大屏 json snippet", run: () => this.openSnippetIoModal() },
      { id: "gen_help_dlg", label: "一键生成本页「操作指南弹窗」与右上角帮助按钮", kbd: "", kw: "帮助 操作指南 弹窗 说明书 f1 help dialog", run: () => this.generateHelpOverlayDialog() },
      { id: "batch_chart_opts", label: "选区 / 本页图表视觉开关一键统一 (引擎/平滑/标签/图例)", kbd: "", kw: "图表 视觉 平滑 标签 图例 echarts chart options", run: () => this.openBatchChartOptionsModal() },
      { id: "batch_chart_palette", label: "选区 / 全屏图表系列色板一键统一 (含色盲友好色板)", kbd: "", kw: "色板 配色 系列 颜色 图表 莫兰迪 无障碍 palette colors", run: () => this.openChartPaletteModal() },
      { id: "fix_out_of_bounds", label: "全大屏越界与畸形尺寸组件一键拉回画布安全区", kbd: "", kw: "越界 修复 拉回 画布 安全区 尺寸 溢出 bounds clamp fix", run: () => this.fixOutOfBoundsWidgets("all_pages", 8) },
      { id: "sort_slots_title", label: "多选组件按标题自然序重排原有槽位 (1#→2#→10#)", kbd: "", kw: "排序 槽位 标题 编号 重排 sort slots title", run: () => this.sortSelectionSlotsByTitle(true) },
      { id: "wrap_dialog", label: "封装选中组件为标准确认/取消弹窗", kbd: "", kw: "弹窗 对话框 dialog 封装", run: () => this.openWrapDialogModal() },
      { id: "wrap_tabs", label: "封装多选组件为 QTabWidget 多页签容器", kbd: "", kw: "页签 容器 封装 tab qtabwidget", run: () => this.wrapSelectionAsTabContainer() },
      { id: "rebind_field", label: "跨子页批量重绑定字段名 (数据集字段重构)", kbd: "", kw: "字段 重绑定 替换 数据集 xField yField rebind", run: () => this.openBatchRebindFieldModal() },
      { id: "export_spec", label: "生成大屏工程交付说明书 (Markdown)", kbd: "", kw: "说明书 文档 导出 markdown spec", run: () => this.openScreenSpecModal() },
      { id: "export_mermaid", label: "导出全大屏交互与内存变量 Mermaid 架构拓扑图", kbd: "", kw: "拓扑 架构图 流程图 mermaid 联动 变量", run: () => this.openScreenMermaidModal() },
      { id: "export_widgets_csv", label: "导出全大屏组件资产与绑定台账 (CSV)", kbd: "", kw: "台账 资产 清单 导出 csv excel inventory", run: () => this.exportWidgetsInventoryCsv() },
      { id: "wire_master_detail", label: "多选组件一键生成主从级联联动 (Master-Detail)", kbd: "", kw: "主从 级联 联动 筛选 自动连线 master detail wire", run: () => this.autoWireMasterDetail() },
      { id: "batch_alert_rules", label: "多选 / 同类组件批量同步与下发告警阈值规则", kbd: "", kw: "告警 阈值 预警 规则 批量 同步 alert rules threshold", run: () => this.openBatchAlertRulesModal() },
      { id: "snap_grid", label: "选区 / 本页组件一键网格吸附像素规整 (Snap to Grid)", kbd: "", kw: "网格 吸附 像素 对齐 规整 snap grid align", run: () => this.openSnapGridModal() },
      { id: "select_similar", label: "按特征一键批量选择相似组件 (同类型/同数据集/有告警)", kbd: "", kw: "选择 相似 批量 筛选 同类型 同数据集 select similar filter", run: () => this.openSelectSimilarModal() },
      { id: "wrap_group_box", label: "封装多选组件为 QGroupBox 分组面板 (保留相对布局)", kbd: "", kw: "分组 面板 封装 容器 groupbox qgroupbox wrap", run: () => this.openWrapGroupBoxModal() },
      { id: "unwrap_container", label: "一键解包选中容器并无损释放子组件到顶层 (Break Layout)", kbd: "", kw: "解包 拆散 容器 释放 顶层 unwrap break container ungroup", run: () => this.unwrapSelectedContainer() },
      { id: "gen_reset_filters_btn", label: "一键生成「↺ 重置筛选」按钮 (自动连线复位变量与刷新)", kbd: "", kw: "重置 复位 筛选 按钮 清除 条件 reset filters button", run: () => this.generateResetFiltersButton() },
      { id: "page_organizer", label: "多子页批量排序与重命名整理器 (自动修正跳转索引)", kbd: "", kw: "子页 排序 整理 顺序 重命名 轮播 page organizer reorder", run: () => this.openPageOrganizerModal() },
      { id: "batch_unit_format", label: "选区 / 同类组件数值单位、前后缀与小数位一键统一", kbd: "", kw: "单位 小数位 前缀 后缀 精度 批量 unit decimals prefix suffix", run: () => this.openBatchUnitFormatModal() },
      { id: "sync_data_binding", label: "以主选组件为母版同步数据绑定与刷新周期", kbd: "", kw: "同步 数据源 绑定 刷新周期 sync dataset binding", run: () => this.syncDataBindingFromPrimary() },
      { id: "form_layout", label: "多选组件表单双列对齐 (QFormLayout)", kbd: "", kw: "表单 对齐 双列 form", run: () => this.arrangeAsFormLayout() },
      { id: "grid_arrange", label: "多选组件自由画布宫格排布", kbd: "", kw: "宫格 网格 卡片 grid", run: () => this.openGridArrangeModal() },
      { id: "fill_canvas_w", label: "多选顶层组件等宽平分铺满画布宽度", kbd: "", kw: "铺满 平分 等宽 画布", run: () => this.stretchSelectionToCanvasWidth() },
      { id: "fill_canvas_h", label: "多选顶层组件等高平分铺满画布高度", kbd: "", kw: "铺满 平分 等高 纵向 画布", run: () => this.stretchSelectionToCanvasHeight() },
      { id: "stack_tight_h", label: "多选组件水平零间距无缝紧贴排列", kbd: "", kw: "紧贴 零间距 拼接 水平 堆叠 stack", run: () => this.stackSelectionTightly("horizontal") },
      { id: "stack_tight_v", label: "多选组件垂直零间距无缝紧贴堆叠", kbd: "", kw: "紧贴 零间距 拼接 垂直 堆叠 stack", run: () => this.stackSelectionTightly("vertical") },
      { id: "center_grp_both", label: "选中组件组合整体居中到画布正中心", kbd: "", kw: "居中 画布 组合 整体 center canvas", run: () => this.centerSelectionGroupOnCanvas("both") },
      { id: "center_grp_h", label: "选中组件组合整体水平居中到画布", kbd: "", kw: "水平 居中 画布 组合 center", run: () => this.centerSelectionGroupOnCanvas("h") },
      { id: "dock_grp_top", label: "选中组件组合整体贴靠画布顶边 (留安全距)", kbd: "", kw: "贴边 顶边 停靠 组合 dock top", run: () => this.dockSelectionGroupToEdge("top") },
      { id: "dock_grp_bottom", label: "选中组件组合整体贴靠画布底边 (留安全距)", kbd: "", kw: "贴边 底边 停靠 组合 dock bottom", run: () => this.dockSelectionGroupToEdge("bottom") },
      { id: "mirror_clone_h", label: "选中组件沿画布中轴线水平对称镜像克隆", kbd: "", kw: "镜像 对称 克隆 左右 双翼 mirror clone", run: () => this.mirrorCloneSelectionAcrossCanvas("h") },
      { id: "show_all_hidden", label: "一键恢复显示本页所有隐藏组件", kbd: "", kw: "显示 隐藏 恢复 可见 show all hidden visible", run: () => this.showAllHiddenWidgets(false) },
      { id: "fix_naming", label: "全大屏重复 objectName 去重与空白标题规范修复", kbd: "", kw: "命名 去重 重复 标题 objectName hygiene fix", run: () => this.fixScreenNamingHygiene() },
      { id: "page_tpl_io", label: "当前子页模板 JSON 导出 / 导入为新子页 (含联动)", kbd: "", kw: "子页 模板 导出 导入 复用 page template json", run: () => this.openPageTemplateIoModal() },
      { id: "duplicate_array", label: "选中组件 N×M 等距阵列克隆 (批量生成监测卡)", kbd: "", kw: "阵列 克隆 批量 复制 网格 matrix array duplicate", run: () => this.openDuplicateArrayModal() },
      { id: "morph_widget", label: "组件原地无损转换类型 (保留位置/绑定/联动)", kbd: "", kw: "转换 类型 变形 切换 图表 控件 morph convert", run: () => this.openMorphWidgetModal() },
      { id: "texts_i18n_io", label: "全大屏可翻译文本批量导出 / 回填 JSON", kbd: "", kw: "翻译 文本 多语言 i18n 导出 回填 json linguist", run: () => this.openScreenTextsIoModal() },
      { id: "cleanup_assets", label: "大屏工程瘦身：清理孤立变量、断链联动与空子页", kbd: "", kw: "瘦身 清理 孤立 变量 断链 空页 cleanup", run: () => this.openCleanupAssetsModal() },
      { id: "scale_group", label: "按比例整体缩放多选组合 (0.75× ~ 1.5×)", kbd: "", kw: "缩放 等比 组合 放大 缩小 scale", run: () => this.openScaleSelectionModal() },
      { id: "reset_colors", label: "一键清除硬编码颜色还原当前主题皮肤", kbd: "", kw: "还原 主题 皮肤 清除颜色 reset color", run: () => this.resetInlineColorsToTheme("all") },
      { id: "normalize_z", label: "按角色一键规范全页图层 Z-Order 叠放次序", kbd: "", kw: "图层 层级 zindex 叠放 背景 弹窗", run: () => this.normalizeZOrderByLayerRole() },
      { id: "rename_obj_prefix", label: "批量替换组件 objectName 前缀", kbd: "", kw: "对象名 前缀 批量重命名 objectName rename", run: () => this.openBatchRenameObjModal() },
      { id: "sync_style", label: "以主选组件为母版同步外观样式", kbd: "", kw: "同步 样式 外观 样式刷", run: () => this.syncStyleFromPrimary() },
      { id: "auto_tab", label: "按视觉顺序自动重排全页 Tab 焦点序", kbd: "", kw: "焦点 tab 顺序 输入框", run: () => { const n = this.autoAssignTabOrder(); showToast(n ? `已重排 ${n} 项 Tab 焦点序` : "暂无可聚焦控件", n ? "ok" : "info"); } },
      { id: "auto_objname", label: "批量按 Qt 规范分配 objectName", kbd: "", kw: "对象名 objectName 命名", run: () => { const n = this.autoAssignObjectNames(); showToast(n ? `已规范 ${n} 个对象名` : "全部已规范", n ? "ok" : "info"); } },
      { id: "lock_bg", label: "一键锁定背景图、装饰框与顶层容器底座", kbd: "", kw: "锁定 背景 装饰 防误拖", run: () => this.lockBackgroundWidgets() },
      { id: "unlock_all", label: "一键解除本页全部组件锁定", kbd: "", kw: "解锁 锁定 unlock", run: () => this.unlockAllWidgets() },
      { id: "ratio_16_9", label: "规整选中组件为 16:9 宽屏比例", kbd: "", kw: "比例 16:9 宽高比", run: () => this.applyAspectRatioToSelection("16:9") },
      { id: "ratio_4_3", label: "规整选中组件为 4:3 标准比例", kbd: "", kw: "比例 4:3 宽高比", run: () => this.applyAspectRatioToSelection("4:3") },
      { id: "ratio_1_1", label: "规整选中组件为 1:1 正方比例", kbd: "", kw: "比例 1:1 正方形", run: () => this.applyAspectRatioToSelection("1:1") },
      { id: "adjust_size", label: "容器自适应包裹子组件 (Adjust Size)", kbd: "Ctrl+J", kw: "容器 包裹 自适应 adjust", run: () => this.adjustContainerSize() },
      { id: "clone_all_pages", label: "选中组件一键同步克隆至其余全部子页", kbd: "", kw: "克隆 母版 同步 全部子页", run: () => this.cloneSelectionToAllPages() },
      { id: "guides_mgr", label: "打开参考线管理器与构图预设", kbd: "", kw: "参考线 居中 三分 guides", run: () => this.openGuidesManagerModal() },
    ];
  }

  /** 打开 Qt Creator / Office Tell Me 风格「大屏设计器命令搜索面板 (Ctrl+Shift+P / Alt+Q)」 */
  openScreenActionPalette() {
    if (!this.dashboard) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biActionPaletteModal");
    if (old) { old.remove(); return; }
    const catalog = this.getScreenActionCatalog();
    const mask = document.createElement("div");
    mask.id = "biActionPaletteModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:520px;max-width:94vw;">
        <div class="modal-head">
          <h3>大屏命令面板 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">Ctrl+Shift+P / Alt+Q</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bapClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 10px;display:flex;flex-direction:column;gap:6px;">
          <input class="ctrl-input" id="bapInp" placeholder="输入命令关键词（如：换色、弹窗、字号、宫格、变量、说明书）..." />
          <div id="bapList" style="max-height:320px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"></div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bapClose").onclick = close;

    const inp = mask.querySelector("#bapInp");
    const listEl = mask.querySelector("#bapList");
    let curIdx = 0;
    let filtered = catalog;

    const execItem = (item) => {
      if (!item) return;
      close();
      item.run();
    };
    const render = () => {
      const q = String(inp.value || "").trim().toLowerCase();
      filtered = q ? catalog.filter((it) => `${it.label} ${it.kw} ${it.kbd}`.toLowerCase().includes(q)) : catalog;
      if (curIdx >= filtered.length) curIdx = 0;
      if (!filtered.length) {
        listEl.innerHTML = `<div style="padding:14px;text-align:center;color:var(--text-tertiary);font-size:12px;">—</div>`;
        return;
      }
      listEl.innerHTML = filtered.map((it, i) => `
        <button type="button" class="btn btn-xs ${i === curIdx ? "btn-primary" : "btn-ghost"}" data-bap-i="${i}" style="justify-content:space-between;padding:5px 8px;text-align:left;width:100%;">
          <span>${escH(it.label)}</span>
          ${it.kbd ? `<span class="mono" style="opacity:0.75;font-size:11px;">${escH(it.kbd)}</span>` : ""}
        </button>`).join("");
      listEl.querySelectorAll("[data-bap-i]").forEach((btn) => {
        btn.onclick = () => execItem(filtered[Number(btn.dataset.bapI)]);
      });
    };

    inp.addEventListener("input", () => { curIdx = 0; render(); });
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); close(); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); curIdx = (curIdx + 1) % Math.max(1, filtered.length); render(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); curIdx = (curIdx - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length); render(); }
      else if (ev.key === "Enter") { ev.preventDefault(); execItem(filtered[curIdx]); }
    });
    render();
    setTimeout(() => inp.focus(), 10);
  }

  /**
   * 借鉴 Figma Scale (K) / PowerPoint 组合缩放：以多选外接矩形左上角为原点，按比例同步缩放同层未锁定组件的相对坐标与宽高（单步撤销）
   */
  scaleSelectionGroup(factor = 1.2) {
    const f = Number(factor || 1);
    if (!Number.isFinite(f) || f <= 0.1 || f > 5 || Math.abs(f - 1) < 1e-4) {
      return { ok: false, count: 0, factor: f };
    }
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再执行组合等比缩放", "info");
      return { ok: false, count: 0, factor: f };
    }
    const baseParent = list[0].parentId || null;
    if (list.some((w) => (w.parentId || null) !== baseParent)) {
      showToast("组合等比缩放仅支持同一层级的组件", "warn");
      return { ok: false, count: 0, factor: f };
    }
    const originX = Math.min(...list.map((w) => Number(w.x || 0)));
    const originY = Math.min(...list.map((w) => Number(w.y || 0)));

    this.snapshot(`组合等比缩放 (${f}×, ${list.length} 项)`);
    list.forEach((w) => {
      w.x = Math.round(originX + (Number(w.x || 0) - originX) * f);
      w.y = Math.round(originY + (Number(w.y || 0) - originY) * f);
      w.w = Math.max(24, Math.round(Number(w.w || 120) * f));
      w.h = Math.max(20, Math.round(Number(w.h || 40) * f));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${list.length} 个选中组件整体缩放 ${f}×`, "ok");
    return { ok: true, count: list.length, factor: f };
  }

  /** 打开「多选组合等比缩放」选择弹窗 */
  openScaleSelectionModal() {
    const cnt = this.multiSelected ? this.multiSelected.size : 0;
    if (cnt < 2) {
      showToast("请先多选至少 2 个组件再执行等比缩放", "info");
      return;
    }
    const old = document.getElementById("biScaleGrpModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biScaleGrpModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>多选组合等比缩放 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${cnt} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bsgClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">缩放倍率</label>
            <select class="ctrl-select" id="bsgFactor" style="flex:1;">
              <option value="0.75">0.75×（缩小 25%）</option>
              <option value="0.85">0.85×（缩小 15%）</option>
              <option value="0.9">0.90×（缩小 10%）</option>
              <option value="1.1" selected>1.10×（放大 10%）</option>
              <option value="1.25">1.25×（放大 25%）</option>
              <option value="1.5">1.50×（放大 50%）</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bsgCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bsgRun">立即缩放</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bsgClose").onclick = close;
    mask.querySelector("#bsgCancel").onclick = close;
    mask.querySelector("#bsgRun").onclick = () => {
      this.scaleSelectionGroup(Number(mask.querySelector("#bsgFactor").value));
      close();
    };
  }

  /**
   * 借鉴主题皮肤无痛切换：一键清除组件上残留的硬编码颜色属性 (bg/background/color/textColor/borderColor)，还原由当前大屏主题接管（单步撤销）
   */
  resetInlineColorsToTheme(scope = "all") {
    const pages = scope === "page"
      ? [this.pages?.[this.activePageIdx]].filter(Boolean)
      : (this.pages || []);
    const keys = ["bg", "background", "color", "textColor", "borderColor"];
    const ops = [];
    const touched = new Set();
    pages.forEach((pg) => {
      (pg.widgets || []).forEach((w) => {
        if (!w || w.locked || !w.style || typeof w.style !== "object") return;
        keys.forEach((k) => {
          if (w.style[k] !== undefined && w.style[k] !== "") {
            ops.push({ st: w.style, k });
            touched.add(w.id);
          }
        });
      });
    });
    if (!ops.length) {
      showToast("所有未锁定组件均已遵循主题皮肤，无硬编码颜色", "info");
      return { clearedProps: 0, touchedWidgets: 0 };
    }
    this.snapshot(`清除 ${ops.length} 处硬编码颜色并还原主题`);
    ops.forEach(({ st, k }) => { delete st[k]; });
    this.renderAll?.();
    showToast(`已清除 ${touched.size} 个组件的硬编码颜色并还原主题皮肤`, "ok");
    return { clearedProps: ops.length, touchedWidgets: touched.size };
  }

  /**
   * 借鉴 Qt 视觉层级规范：按组件角色一键重排当前页全部组件 zIndex
   * （背景装饰 1~9 -> 顶层容器 10~29 -> 图表/KPI/数据 30~59 -> 交互控件 60~89 -> 弹窗 ctrl_dialog 100+，单步撤销）
   */
  normalizeZOrderByLayerRole() {
    const list = this.widgets || [];
    if (!list.length) return { updatedCount: 0 };
    const roleTier = (w) => {
      if (w.type === "ctrl_dialog") return 4;
      if (w.type === "decoration" || w.type === "image") return 0;
      if (CONTAINER_WIDGET_TYPES.has(w.type)) return 1;
      if (String(w.type || "").startsWith("ctrl_") || w.type === "filter" || w.type === "page_nav") return 3;
      return 2;
    };
    const bases = [1, 10, 30, 60, 100];
    const cursors = [...bases];
    const ordered = [...list].sort((a, b) => (roleTier(a) - roleTier(b)) || (Number(a.zIndex || 1) - Number(b.zIndex || 1)));
    this.snapshot("按角色规范化全页图层 Z-Order");
    let updatedCount = 0;
    ordered.forEach((w) => {
      const tier = roleTier(w);
      const nextZ = cursors[tier]++;
      if (Number(w.zIndex || 0) !== nextZ) {
        w.zIndex = nextZ;
        updatedCount++;
      }
    });
    this.renderCanvas?.();
    this.renderLayers?.();
    showToast(`已按视觉层级规范重排全页 ${list.length} 个组件叠放次序`, "ok");
    return { updatedCount, total: list.length };
  }

  /**
   * 借鉴 Qt Creator 重构工具：对选中组件（或当前页全部组件）一键批量替换 objectName 前缀并自动去重校验合法标识符（单步撤销）
   */
  batchRenameObjectNamePrefix(oldPrefix, newPrefix, opts = {}) {
    const oldP = String(oldPrefix || "").trim();
    const newP = String(newPrefix || "").trim().replace(/[^A-Za-z0-9_]/g, "_");
    if (!oldP || !newP || oldP === newP) return { renamedCount: 0 };
    const onlySelected = Boolean(opts.onlySelected) && ((this.multiSelected && this.multiSelected.size > 0) || Boolean(this.selectedId));
    const selIds = this.multiSelected && this.multiSelected.size
      ? new Set(this.multiSelected)
      : (this.selectedId ? new Set([this.selectedId]) : null);
    const list = (this.widgets || []).filter((w) => w && (!onlySelected || selIds?.has(w.id)));

    const usedNames = new Set((this.pages || []).flatMap((p) => (p.widgets || []).map((x) => x.objectName).filter(Boolean)));
    const ops = [];
    list.forEach((w) => {
      const cur = String(w.objectName || "").trim();
      if (!cur || !cur.startsWith(oldP)) return;
      const suffix = cur.slice(oldP.length);
      let cand = `${newP}${suffix}`;
      if (!/^[A-Za-z_]/.test(cand)) cand = `w_${cand}`;
      let seq = 2;
      while (usedNames.has(cand) && cand !== cur) cand = `${newP}${suffix}_${seq++}`;
      if (cand !== cur) {
        usedNames.delete(cur);
        usedNames.add(cand);
        ops.push({ w, nextName: cand });
      }
    });
    if (!ops.length) {
      showToast(`未找到以「${oldP}」开头的 objectName`, "info");
      return { renamedCount: 0 };
    }
    this.snapshot(`批量替换对象名前缀 (${oldP} → ${newP})`);
    ops.forEach(({ w, nextName }) => { w.objectName = nextName; });
    this.renderLayers?.();
    this.renderInspector?.();
    showToast(`已重命名 ${ops.length} 个组件的 objectName 前缀`, "ok");
    return { renamedCount: ops.length };
  }

  /** 打开「批量替换 objectName 前缀」弹窗 */
  openBatchRenameObjModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biRenameObjModal");
    if (old) old.remove();
    const hasSel = (this.multiSelected && this.multiSelected.size > 0) || Boolean(this.selectedId);
    const mask = document.createElement("div");
    mask.id = "biRenameObjModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>批量替换 objectName 前缀</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="broClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">原前缀</label>
            <input class="ctrl-input mono" id="broOld" placeholder="如：u1_" style="flex:1;" />
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">新前缀</label>
            <input class="ctrl-input mono" id="broNew" placeholder="如：u2_" style="flex:1;" />
          </div>
          <div style="padding-left:76px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="broOnlySel" ${hasSel ? "checked" : "disabled"} />仅替换当前选中组件</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="broCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="broRun">执行替换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#broClose").onclick = close;
    mask.querySelector("#broCancel").onclick = close;
    mask.querySelector("#broRun").onclick = () => {
      this.batchRenameObjectNamePrefix(
        mask.querySelector("#broOld").value,
        mask.querySelector("#broNew").value,
        { onlySelected: mask.querySelector("#broOnlySel").checked }
      );
      close();
    };
    setTimeout(() => mask.querySelector("#broOld")?.focus(), 10);
  }

  /**
   * 借鉴大屏侧栏纵向自适应排版：将多选顶层未锁定组件按从上到下等高平分铺满画布高度并左对齐（单步撤销）
   */
  stretchSelectionToCanvasHeight(opts = {}) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.parentId && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个顶层未锁定组件再执行铺满画布高度", "info");
      return { ok: false, count: 0, eachH: 0 };
    }
    const cfg = this.dashboard?.config || {};
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const margin = Math.max(0, Math.round(Number(opts.margin ?? 16)));
    const gap = Math.max(0, Math.round(Number(opts.gap ?? 12)));
    const sorted = [...list].sort((a, b) => Number(a.y || 0) - Number(b.y || 0));
    const leftX = Math.min(...sorted.map((w) => Number(w.x || 0)));
    const usable = Math.max(sorted.length * 32, ch - margin * 2 - gap * (sorted.length - 1));
    const eachH = Math.floor(usable / sorted.length);
    const rem = usable - eachH * sorted.length;

    this.snapshot(`等高平分铺满画布高 (${sorted.length} 项)`);
    let curY = margin;
    sorted.forEach((w, idx) => {
      const hPx = idx === sorted.length - 1 ? eachH + rem : eachH;
      w.x = Math.round(leftX);
      w.y = curY;
      w.h = hPx;
      curY += hPx + gap;
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${sorted.length} 个组件等高平分铺满 ${ch}px 画布（每项 ${eachH}px）`, "ok");
    return { ok: true, count: sorted.length, eachH, canvasHeight: ch };
  }

  /**
   * 借鉴 IDE 工程瘦身：清理大屏孤立未用内存变量、断链信号-槽规则及空壳子页（至少保留 1 页，单步可撤销）
   */
  cleanupUnusedScreenAssets(opts = {}) {
    if (!this.dashboard?.config) return { removedVars: 0, removedIx: 0, removedPages: 0 };
    const cfg = this.dashboard.config;
    const cleanVars = opts.cleanVars !== false;
    const cleanBrokenIx = opts.cleanBrokenIx !== false;
    const cleanEmptyPages = Boolean(opts.cleanEmptyPages);

    const varAudit = this.inspectMemoryVarsUsage();
    const unusedVarNames = cleanVars
      ? varAudit.items.filter((v) => v.status === "unused").map((v) => v.name)
      : [];

    const allWidgetIds = new Set((this.pages || []).flatMap((p) => (p.widgets || []).map((w) => w.id)));
    const ixList = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    const brokenIxIds = new Set();
    if (cleanBrokenIx) {
      ixList.forEach((ix) => {
        if (!ix) return;
        const srcOk = !ix.sourceId || ix.sourceId.startsWith("__") || allWidgetIds.has(ix.sourceId);
        const tgtOk = !ix.targetId || ix.targetId.startsWith("__") || allWidgetIds.has(ix.targetId);
        if (!srcOk || !tgtOk) brokenIxIds.add(ix.id || ix);
      });
    }

    const pages = this.pages || [];
    const emptyPageIndices = [];
    if (cleanEmptyPages && pages.length > 1) {
      pages.forEach((pg, idx) => {
        if ((!pg.widgets || pg.widgets.length === 0) && (pages.length - emptyPageIndices.length) > 1) {
          emptyPageIndices.push(idx);
        }
      });
    }

    if (!unusedVarNames.length && !brokenIxIds.size && !emptyPageIndices.length) {
      showToast("当前大屏无多余孤立资产，无需清理", "ok");
      return { removedVars: 0, removedIx: 0, removedPages: 0 };
    }

    if (opts.dryRun) {
      return { removedVars: unusedVarNames.length, removedIx: brokenIxIds.size, removedPages: emptyPageIndices.length, unusedVarNames };
    }

    this.snapshot(`大屏工程瘦身 (变量-${unusedVarNames.length} / 联动-${brokenIxIds.size} / 空页-${emptyPageIndices.length})`);
    // 1. 删除孤立内存变量
    if (unusedVarNames.length) {
      const deadSet = new Set(unusedVarNames);
      const deadBase = new Set(unusedVarNames.map((n) => (n.startsWith("global.") ? n.slice(7) : n)));
      if (cfg.vars && typeof cfg.vars === "object") {
        Object.keys(cfg.vars).forEach((k) => { if (deadSet.has(k) || deadBase.has(k)) delete cfg.vars[k]; });
      }
      if (Array.isArray(cfg.varSchema)) {
        cfg.varSchema = cfg.varSchema.filter((m) => !m || (!deadSet.has(m.name) && !deadBase.has(String(m.name || "").replace(/^global\./, ""))));
      }
    }
    // 2. 删除断链联动
    if (brokenIxIds.size) {
      cfg.interactions = ixList.filter((ix) => !brokenIxIds.has(ix?.id || ix));
    }
    // 3. 删除空子页并同步 switch_page 索引
    if (emptyPageIndices.length) {
      const rmSet = new Set(emptyPageIndices);
      const idxMap = new Map();
      let ni = 0;
      pages.forEach((_, oi) => { if (!rmSet.has(oi)) idxMap.set(oi, ni++); });
      cfg.pages = pages.filter((_, oi) => !rmSet.has(oi));
      this.activePageIdx = idxMap.has(this.activePageIdx) ? idxMap.get(this.activePageIdx) : 0;
      (cfg.interactions || []).forEach((ix) => {
        if (ix?.slot === "switch_page" && ix.params && Number.isFinite(Number(ix.params.pageIndex))) {
          const oldI = Number(ix.params.pageIndex);
          ix.params.pageIndex = idxMap.has(oldI) ? idxMap.get(oldI) : 0;
        }
      });
    }

    this.renderAll?.();
    showToast(`瘦身完成：清理孤立变量 ${unusedVarNames.length} 个、断链联动 ${brokenIxIds.size} 条、空子页 ${emptyPageIndices.length} 页`, "ok");
    return { removedVars: unusedVarNames.length, removedIx: brokenIxIds.size, removedPages: emptyPageIndices.length };
  }

  /** 打开高危确认弹窗：「大屏工程瘦身与孤立资产清理」 */
  openCleanupAssetsModal() {
    if (!this.dashboard) return;
    const pre = this.cleanupUnusedScreenAssets({ cleanVars: true, cleanBrokenIx: true, cleanEmptyPages: true, dryRun: true });
    const old = document.getElementById("biCleanupAssetsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biCleanupAssetsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:94vw;">
        <div class="modal-head">
          <h3>大屏工程瘦身与孤立资产清理</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bcaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="bcaVars" ${pre.removedVars ? "checked" : ""} />
            <span>清理零读写孤立内存变量 <b class="mono">(${pre.removedVars})</b></span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="bcaIx" ${pre.removedIx ? "checked" : ""} />
            <span>清理源/目标已失效的断链信号-槽联动 <b class="mono">(${pre.removedIx})</b></span>
          </label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="bcaPages" />
            <span>删除无任何组件的空壳子页（至少保留 1 页）<b class="mono">(${pre.removedPages})</b></span>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bcaCancel">取消</button>
          <button type="button" class="btn btn-xs btn-danger" id="bcaRun">确认清理</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bcaClose").onclick = close;
    mask.querySelector("#bcaCancel").onclick = close;
    mask.querySelector("#bcaCancel").focus();
    mask.querySelector("#bcaRun").onclick = () => {
      this.cleanupUnusedScreenAssets({
        cleanVars: mask.querySelector("#bcaVars").checked,
        cleanBrokenIx: mask.querySelector("#bcaIx").checked,
        cleanEmptyPages: mask.querySelector("#bcaPages").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Qt QBoxLayout(spacing=0) 理念：将多选同层未锁定组件按水平或垂直方向零间距首尾紧贴拼接（单步撤销）
   * @param {"horizontal"|"vertical"} axis
   */
  stackSelectionTightly(axis = "horizontal") {
    const isVert = axis === "vertical";
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再执行零间距紧贴", "info");
      return { ok: false, count: 0, axis: isVert ? "vertical" : "horizontal", totalSpan: 0 };
    }
    const baseParent = list[0].parentId || null;
    if (list.some((w) => (w.parentId || null) !== baseParent)) {
      showToast("仅支持同一父级容器内的组件执行无缝紧贴排列", "info");
      return { ok: false, count: 0, axis: isVert ? "vertical" : "horizontal", totalSpan: 0 };
    }
    const sorted = [...list].sort((a, b) =>
      isVert
        ? (Number(a.y || 0) - Number(b.y || 0)) || (Number(a.x || 0) - Number(b.x || 0))
        : (Number(a.x || 0) - Number(b.x || 0)) || (Number(a.y || 0) - Number(b.y || 0))
    );
    const anchorX = Math.round(Number(sorted[0].x || 0));
    const anchorY = Math.round(Number(sorted[0].y || 0));
    this.snapshot(isVert ? `垂直零间距紧贴 (${sorted.length} 项)` : `水平零间距紧贴 (${sorted.length} 项)`);
    let cursor = isVert ? anchorY : anchorX;
    let totalSpan = 0;
    sorted.forEach((w) => {
      if (isVert) {
        w.x = anchorX;
        w.y = cursor;
        const hPx = Math.max(16, Math.round(Number(w.h || 40)));
        cursor += hPx;
        totalSpan += hPx;
      } else {
        w.x = cursor;
        w.y = anchorY;
        const wPx = Math.max(16, Math.round(Number(w.w || 120)));
        cursor += wPx;
        totalSpan += wPx;
      }
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${sorted.length} 个组件${isVert ? "垂直" : "水平"}零间距无缝拼接（总跨度 ${totalSpan}px）`, "ok");
    return { ok: true, count: sorted.length, axis: isVert ? "vertical" : "horizontal", totalSpan };
  }

  /**
   * 借鉴 Qt Linguist 本地化工作流：提取全大屏所有子页组件中可翻译展示文案为扁平 JSON 映射
   */
  exportScreenTextsMap() {
    const entries = {};
    const pages = this.pages || [];
    const topFields = ["title", "text", "label", "subtitle", "unit", "placeholder", "okText", "cancelText", "confirmText", "badgeText", "emptyText"];
    const styleFields = ["unit", "label", "text", "prefix", "suffix", "okText", "cancelText", "placeholder"];
    const isTranslatable = (v) => {
      if (typeof v !== "string") return false;
      const s = v.trim();
      if (!s) return false;
      // 跳过纯数字、纯公式或纯变量占位符
      if (/^[+-]?\d+(\.\d+)?%?$/.test(s)) return false;
      if (/^=/.test(s)) return false;
      if (/^\{\{[^{}]+\}\}$/.test(s) || /^#\{[^{}]+\}$/.test(s)) return false;
      return true;
    };
    pages.forEach((pg, pIdx) => {
      if (isTranslatable(pg?.name)) entries[`page[${pIdx}].name`] = pg.name;
      (pg?.widgets || []).forEach((w) => {
        if (!w || !w.id) return;
        topFields.forEach((f) => {
          if (isTranslatable(w[f])) entries[`w:${w.id}.${f}`] = w[f];
        });
        if (w.style && typeof w.style === "object") {
          styleFields.forEach((sf) => {
            if (isTranslatable(w.style[sf])) entries[`w:${w.id}.style.${sf}`] = w.style[sf];
          });
        }
      });
    });
    return {
      version: 1,
      screenId: this.dashboard?.id ?? null,
      count: Object.keys(entries).length,
      entries,
    };
  }

  /**
   * 将翻译或修订后的文本映射 JSON 批量回填至全大屏对应子页与组件字段（单步可撤销）
   */
  importScreenTextsMap(payload) {
    if (!this.dashboard?.config) return { ok: false, updatedCount: 0, skippedCount: 0, unknownKeys: [] };
    let data = payload;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (err) {
        showToast(`JSON 解析失败：${err.message || err}`, "error");
        return { ok: false, updatedCount: 0, skippedCount: 0, unknownKeys: [], error: "invalid_json" };
      }
    }
    const entries = (data && typeof data.entries === "object" && !Array.isArray(data.entries))
      ? data.entries
      : (data && typeof data === "object" && !Array.isArray(data) ? data : null);
    if (!entries) {
      showToast("未检测到合法的文本映射对象", "warn");
      return { ok: false, updatedCount: 0, skippedCount: 0, unknownKeys: [], error: "invalid_payload" };
    }

    const pages = this.pages || [];
    const widgetMap = new Map();
    pages.forEach((pg) => (pg?.widgets || []).forEach((w) => { if (w?.id) widgetMap.set(String(w.id), w); }));
    const allowedTop = new Set(["title", "text", "label", "subtitle", "unit", "placeholder", "okText", "cancelText", "confirmText", "badgeText", "emptyText"]);
    const allowedStyle = new Set(["unit", "label", "text", "prefix", "suffix", "okText", "cancelText", "placeholder"]);

    const ops = [];
    const unknownKeys = [];
    let skippedCount = 0;

    for (const [k, val] of Object.entries(entries)) {
      if (typeof val !== "string") { skippedCount++; continue; }
      const pgM = /^page\[(\d+)\]\.name$/.exec(k);
      if (pgM) {
        const pg = pages[Number(pgM[1])];
        if (!pg) { unknownKeys.push(k); continue; }
        if (pg.name !== val) ops.push(() => { pg.name = val; });
        else skippedCount++;
        continue;
      }
      const wStyleM = /^w:([^.]+)\.style\.([A-Za-z0-9_]+)$/.exec(k);
      if (wStyleM) {
        const w = widgetMap.get(wStyleM[1]);
        const sf = wStyleM[2];
        if (!w || !allowedStyle.has(sf)) { unknownKeys.push(k); continue; }
        const cur = w.style?.[sf];
        if (cur !== val) ops.push(() => { w.style = { ...(w.style || {}), [sf]: val }; });
        else skippedCount++;
        continue;
      }
      const wTopM = /^w:([^.]+)\.([A-Za-z0-9_]+)$/.exec(k);
      if (wTopM) {
        const w = widgetMap.get(wTopM[1]);
        const f = wTopM[2];
        if (!w || !allowedTop.has(f)) { unknownKeys.push(k); continue; }
        if (w[f] !== val) ops.push(() => { w[f] = val; });
        else skippedCount++;
        continue;
      }
      unknownKeys.push(k);
    }

    if (!ops.length) {
      showToast(unknownKeys.length ? `无有效变更（忽略 ${unknownKeys.length} 个未知键）` : "文本内容与当前大屏完全一致，无需回填", "info");
      return { ok: true, updatedCount: 0, skippedCount, unknownKeys };
    }
    this.snapshot(`批量回填大屏翻译文本 (${ops.length} 处)`);
    ops.forEach((fn) => fn());
    this.renderAll?.();
    showToast(`已回填 ${ops.length} 处文案${unknownKeys.length ? `（跳过 ${unknownKeys.length} 个未知键）` : ""}`, "ok");
    return { ok: true, updatedCount: ops.length, skippedCount, unknownKeys };
  }

  /** 打开「全大屏可翻译文本导出 / 回填 JSON」弹窗 */
  openScreenTextsIoModal() {
    if (!this.dashboard) return;
    const exported = this.exportScreenTextsMap();
    const jsonText = JSON.stringify(exported, null, 2);
    const old = document.getElementById("biTextsIoModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biTextsIoModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:620px;max-width:95vw;">
        <div class="modal-head">
          <h3>大屏文案导出 / 批量回填 JSON <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${exported.count} 条)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="btioClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn-xs" id="btioCopy">复制 JSON</button>
            <button type="button" class="btn btn-xs" id="btioDown">下载 .json</button>
            <label class="btn btn-xs" style="cursor:pointer;">导入 .json 文件<input type="file" id="btioFile" accept=".json,application/json" style="display:none;" /></label>
          </div>
          <textarea id="btioArea" class="mono" spellcheck="false" style="width:100%;height:280px;font-size:12px;line-height:1.45;padding:8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="btioCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="btioApply">应用回填 JSON</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const area = mask.querySelector("#btioArea");
    area.value = jsonText;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#btioClose").onclick = close;
    mask.querySelector("#btioCancel").onclick = close;
    mask.querySelector("#btioCopy").onclick = async () => {
      try { await navigator.clipboard?.writeText(area.value); showToast("已复制大屏文案 JSON", "ok"); }
      catch { area.select(); document.execCommand?.("copy"); showToast("已复制大屏文案 JSON", "ok"); }
    };
    mask.querySelector("#btioDown").onclick = () => {
      const blob = new Blob([area.value], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `screen_${this.dashboard?.id || "texts"}_i18n.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    mask.querySelector("#btioFile").onchange = (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => { area.value = String(fr.result || ""); };
      fr.readAsText(f, "utf-8");
    };
    mask.querySelector("#btioApply").onclick = () => {
      const res = this.importScreenTextsMap(area.value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 CAD / Qt 批量实例化理念：以主选组件为母版一键生成 N 行 × M 列等距阵列副本（支持标题智能编号递增与唯一 objectName，单步撤销）
   */
  duplicateWidgetAsArray(rows = 2, cols = 2, opts = {}) {
    const srcId = this.selectedId || [...(this.multiSelected || [])][0];
    const src = (this.widgets || []).find((w) => w.id === srcId);
    if (!src) {
      showToast("请先选中一个母版组件再执行阵列克隆", "info");
      return { ok: false, createdCount: 0, totalCount: 0, ids: [] };
    }
    const rCnt = Math.max(1, Math.min(12, Math.floor(Number(rows || 1))));
    const cCnt = Math.max(1, Math.min(12, Math.floor(Number(cols || 1))));
    if (rCnt * cCnt <= 1) {
      showToast("阵列总数需大于 1（请设置至少 2 行或 2 列）", "info");
      return { ok: false, createdCount: 0, totalCount: 1, ids: [src.id] };
    }
    const gapX = Math.max(0, Math.round(Number(opts.gapX ?? 16)));
    const gapY = Math.max(0, Math.round(Number(opts.gapY ?? 16)));
    const autoNumber = opts.autoNumber !== false;
    const baseX = Math.round(Number(src.x || 0));
    const baseY = Math.round(Number(src.y || 0));
    const baseW = Math.max(20, Math.round(Number(src.w || 180)));
    const baseH = Math.max(20, Math.round(Number(src.h || 100)));

    this.snapshot(`阵列克隆组件 (${rCnt}×${cCnt})`);
    let maxZ = Math.max(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 1);
    const usedObjNames = new Set((this.widgets || []).map((x) => x.objectName).filter(Boolean));
    const allocObjName = (base, seq) => {
      if (!base) return undefined;
      const root = String(base).replace(/_\d+$/, "");
      let idx = seq;
      let cand = `${root}_${idx}`;
      while (usedObjNames.has(cand)) { idx += 1; cand = `${root}_${idx}`; }
      usedObjNames.add(cand);
      return cand;
    };
    const nextTitle = (raw, seq) => {
      if (!autoNumber || typeof raw !== "string" || !raw.trim()) return raw;
      // 优先递增已有序号（如 "1# 机组" -> "2# 机组"、"传感器01" -> "传感器02"）
      const m = raw.match(/^(.*?)(\d+)([#号路台套]?.*)$/);
      if (m) {
        const startNum = Number(m[2]);
        const target = startNum + (seq - 1);
        const padLen = m[2].length > 1 && m[2].startsWith("0") ? m[2].length : 0;
        const numStr = padLen ? String(target).padStart(padLen, "0") : String(target);
        return `${m[1]}${numStr}${m[3]}`;
      }
      return `${raw.trim()} #${seq}`;
    };

    const ts = Date.now().toString(36);
    const allIds = [src.id];
    let createdCount = 0;
    for (let r = 0; r < rCnt; r++) {
      for (let c = 0; c < cCnt; c++) {
        if (r === 0 && c === 0) continue;
        const seq = r * cCnt + c + 1;
        const copy = JSON.parse(JSON.stringify(src));
        copy.id = `w_${ts}_a${r}_${c}_${Math.random().toString(36).slice(2, 4)}`;
        copy.x = baseX + c * (baseW + gapX);
        copy.y = baseY + r * (baseH + gapY);
        copy.zIndex = ++maxZ;
        if (copy.objectName) copy.objectName = allocObjName(copy.objectName, seq);
        if (copy.title) copy.title = nextTitle(copy.title, seq);
        this.widgets.push(copy);
        allIds.push(copy.id);
        createdCount++;
      }
    }
    this.multiSelected = new Set(allIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已生成 ${rCnt}×${cCnt} 阵列（新增 ${createdCount} 个组件）`, "ok");
    return { ok: true, createdCount, totalCount: allIds.length, ids: allIds };
  }

  /** 打开「选中组件 N×M 等距阵列克隆」参数弹窗 */
  openDuplicateArrayModal() {
    const srcId = this.selectedId || [...(this.multiSelected || [])][0];
    const src = (this.widgets || []).find((w) => w.id === srcId);
    if (!src) { showToast("请先选中一个母版组件", "info"); return; }
    const old = document.getElementById("biDupArrayModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biDupArrayModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:370px;max-width:94vw;">
        <div class="modal-head">
          <h3>阵列克隆组件 (N 行 × M 列)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bdaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:80px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>快捷预设</label>
          <select id="bdaPreset" class="input-sm">
            <option value="2x2">2 行 × 2 列 (4 格)</option>
            <option value="1x4" selected>1 行 × 4 列 (横排 4 卡)</option>
            <option value="2x4">2 行 × 4 列 (8 格)</option>
            <option value="3x4">3 行 × 4 列 (12 格)</option>
            <option value="4x1">4 行 × 1 列 (竖排 4 卡)</option>
            <option value="custom">自定义行列…</option>
          </select>
          <label>行数 / 列数</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="bdaRows" type="number" min="1" max="12" value="1" class="input-sm" style="width:68px;" />
            <span>×</span>
            <input id="bdaCols" type="number" min="1" max="12" value="4" class="input-sm" style="width:68px;" />
          </div>
          <label>间距 (px)</label>
          <select id="bdaGap" class="input-sm">
            <option value="0">0 px (无缝紧贴)</option>
            <option value="8">8 px</option>
            <option value="12">12 px</option>
            <option value="16" selected>16 px</option>
            <option value="24">24 px</option>
          </select>
          <label>标题递增</label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="bdaNum" checked />
            <span>按序号自动递增标题编号</span>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bdaCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bdaRun">生成阵列</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bdaClose").onclick = close;
    mask.querySelector("#bdaCancel").onclick = close;
    const rInp = mask.querySelector("#bdaRows");
    const cInp = mask.querySelector("#bdaCols");
    mask.querySelector("#bdaPreset").onchange = (ev) => {
      const m = /^(\d+)x(\d+)$/.exec(ev.target.value);
      if (m) { rInp.value = m[1]; cInp.value = m[2]; }
    };
    mask.querySelector("#bdaRun").onclick = () => {
      const gap = Number(mask.querySelector("#bdaGap").value || 16);
      this.duplicateWidgetAsArray(Number(rInp.value || 1), Number(cInp.value || 1), {
        gapX: gap,
        gapY: gap,
        autoNumber: mask.querySelector("#bdaNum").checked,
      });
      close();
    };
  }

  /**
   * 借鉴专业组态/Qt 原地变形理念：无损转换选中组件类型（100% 保留组件 id、几何坐标、数据源字段绑定及全部 Signal-Slot 联动，单步撤销）
   */
  morphSelectedWidgetType(targetType) {
    const tgt = String(targetType || "").trim();
    if (!tgt) return { ok: false, count: 0, ids: [] };
    const idSet = new Set();
    if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
    else if (this.selectedId) idSet.add(this.selectedId);
    const list = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.locked && w.type !== tgt);
    if (!list.length) {
      showToast("请先选中至少 1 个未锁定且类型不同的组件", "info");
      return { ok: false, count: 0, ids: [] };
    }
    const defStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle(tgt) || {}) : {};
    this.snapshot(`原地转换组件类型为 ${tgt} (${list.length} 项)`);
    list.forEach((w) => {
      w.type = tgt;
      w.style = { ...defStyle, ...(w.style || {}) };
      if (tgt === "ctrl_button" && !w.text) w.text = w.title || "执行";
      if (tgt === "text" && !w.text) w.text = w.title || "文本标签";
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已无损将 ${list.length} 个组件转换为「${tgt}」（坐标、绑定与联动全部保留）`, "ok");
    return { ok: true, count: list.length, targetType: tgt, ids: list.map((w) => w.id) };
  }

  /** 打开「组件原地无损转换类型」弹窗 */
  openMorphWidgetModal() {
    const curId = this.selectedId || [...(this.multiSelected || [])][0];
    const curW = (this.widgets || []).find((w) => w.id === curId);
    if (!curW) { showToast("请先选中要转换类型的组件", "info"); return; }
    const groups = [
      { label: "图表类", items: [
        ["line", "折线图 (line)"], ["bar", "柱状图 (bar)"], ["area", "面积图 (area)"],
        ["pie", "饼图 / 环图 (pie)"], ["radar", "雷达图 (radar)"], ["scatter", "散点图 (scatter)"], ["gauge", "仪表盘 (gauge)"],
      ]},
      { label: "指标与交互控件类", items: [
        ["kpi", "KPI 指标卡 (kpi)"], ["text", "文本标题 (text)"], ["ctrl_led", "状态信号灯 (ctrl_led)"],
        ["ctrl_button", "操作按钮 (ctrl_button)"], ["ctrl_status_bar", "底部状态栏 (ctrl_status_bar)"], ["table", "数据表格 (table)"], ["progress", "进度条 (progress)"],
      ]},
    ];
    const optsHtml = groups.map((g) =>
      `<optgroup label="${g.label}">${g.items.map(([v, lbl]) =>
        `<option value="${v}" ${curW.type === v ? "disabled" : ""}>${lbl}${curW.type === v ? " (当前)" : ""}</option>`
      ).join("")}</optgroup>`
    ).join("");
    const old = document.getElementById("biMorphWidgetModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biMorphWidgetModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>原地无损转换组件类型</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bmwClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>当前类型</label>
          <div class="mono" style="color:var(--text-secondary);">${curW.type}</div>
          <label>目标类型</label>
          <select id="bmwTarget" class="input-sm">${optsHtml}</select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bmwCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bmwRun">确认转换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bmwClose").onclick = close;
    mask.querySelector("#bmwCancel").onclick = close;
    mask.querySelector("#bmwRun").onclick = () => {
      const tgt = mask.querySelector("#bmwTarget").value;
      if (tgt && tgt !== curW.type) this.morphSelectedWidgetType(tgt);
      close();
    };
  }

  /**
   * 借鉴 Qt QTabWidget 空间收拢理念：将多选顶层未锁定组件封装进一个 ctrl_tab_container 多页签容器，
   * 每个组件独立成为一个 Tab 页签（严格写入 parentId + parentTab 与 style.tabs/activeTab 协议，单步撤销）
   */
  wrapSelectionAsTabContainer(opts = {}) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.parentId && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个顶层未锁定组件再封装为多页签容器", "info");
      return { ok: false, containerId: null, tabCount: 0 };
    }
    const sorted = [...list].sort((a, b) => (Number(a.x || 0) - Number(b.x || 0)) || (Number(a.y || 0) - Number(b.y || 0)));
    const minX = Math.min(...sorted.map((w) => Number(w.x || 0)));
    const minY = Math.min(...sorted.map((w) => Number(w.y || 0)));
    const maxChildW = Math.max(...sorted.map((w) => Math.max(120, Number(w.w || 240))));
    const maxChildH = Math.max(...sorted.map((w) => Math.max(80, Number(w.h || 180))));
    const pad = Math.max(8, Math.round(Number(opts.padding ?? 12)));
    const headerH = 40;
    const cw = Math.round(maxChildW + pad * 2);
    const ch = Math.round(maxChildH + headerH + pad * 2);

    this.snapshot(`封装为多页签容器 (${sorted.length} 个页签)`);
    const ts = Date.now().toString(36);
    const containerId = `w_tabs_${ts}_${Math.random().toString(36).slice(2, 5)}`;
    const tabs = sorted.map((w, idx) => ({
      key: `tab_${idx + 1}`,
      label: String(w.title || w.objectName || `页签 ${idx + 1}`).slice(0, 18),
    }));
    const minZ = Math.min(...sorted.map((w) => Number(w.zIndex || 1)));
    const defStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_tab_container") || {}) : {};
    const container = {
      id: containerId,
      type: "ctrl_tab_container",
      title: opts.title || "多视图页签容器",
      objectName: `tabWidget_${ts.slice(-4)}`,
      x: Math.round(minX),
      y: Math.round(minY),
      w: cw,
      h: ch,
      zIndex: Math.max(1, minZ),
      style: { ...defStyle, tabs, activeTab: tabs[0].key },
    };
    this.widgets.push(container);
    sorted.forEach((w, idx) => {
      w.parentId = containerId;
      w.parentTab = tabs[idx].key;
      w.x = pad;
      w.y = pad;
      w.w = cw - pad * 2;
      w.h = ch - headerH - pad * 2;
      w.zIndex = Math.max(Number(w.zIndex || 1), container.zIndex + idx + 1);
    });
    this.selectedId = containerId;
    this.multiSelected = new Set([containerId]);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已将 ${sorted.length} 个组件封装为 QTabWidget 多页签容器`, "ok");
    return { ok: true, containerId, tabCount: tabs.length, tabs };
  }

  /**
   * 借鉴 IDE 重构能力：跨全大屏全部子页批量替换组件绑定字段名（覆盖 xField/yField/yFields/seriesField/valueField/labelField/tabKeyField 与表格 columns，单步撤销）
   */
  batchRebindFieldName(oldField, newField, opts = {}) {
    const oldF = String(oldField || "").trim();
    const newF = String(newField || "").trim();
    const filterDs = String(opts.dataset || "").trim();
    if (!oldF || !newF || oldF === newF) {
      showToast("请输入有效的原字段名与目标新字段名", "info");
      return { ok: false, widgetCount: 0, fieldHits: 0 };
    }
    const pages = this.pages || [];
    const singleKeys = ["xField", "yField", "seriesField", "valueField", "labelField", "colorField", "sizeField", "categoryField"];
    const styleKeys = ["tabKeyField", "tabLabelField", "valueField", "labelField"];
    const ops = [];
    let fieldHits = 0;

    pages.forEach((pg) => {
      (pg?.widgets || []).forEach((w) => {
        if (!w) return;
        const wDs = String(w.dataset || w.datasetCode || w.dataConfig?.dataset || "").trim();
        if (filterDs && wDs !== filterDs) return;
        let hit = false;
        const patchFns = [];
        singleKeys.forEach((k) => {
          if (w[k] === oldF) { hit = true; fieldHits++; patchFns.push(() => { w[k] = newF; }); }
          if (w.dataConfig && w.dataConfig[k] === oldF) { hit = true; fieldHits++; patchFns.push(() => { w.dataConfig[k] = newF; }); }
        });
        if (Array.isArray(w.yFields) && w.yFields.includes(oldF)) {
          const c = w.yFields.filter((x) => x === oldF).length;
          hit = true; fieldHits += c;
          patchFns.push(() => { w.yFields = w.yFields.map((x) => (x === oldF ? newF : x)); });
        }
        if (Array.isArray(w.dataConfig?.yFields) && w.dataConfig.yFields.includes(oldF)) {
          const c = w.dataConfig.yFields.filter((x) => x === oldF).length;
          hit = true; fieldHits += c;
          patchFns.push(() => { w.dataConfig.yFields = w.dataConfig.yFields.map((x) => (x === oldF ? newF : x)); });
        }
        if (w.style && typeof w.style === "object") {
          styleKeys.forEach((sk) => {
            if (w.style[sk] === oldF) { hit = true; fieldHits++; patchFns.push(() => { w.style[sk] = newF; }); }
          });
        }
        if (Array.isArray(w.columns)) {
          w.columns.forEach((col, ci) => {
            if (typeof col === "string" && col === oldF) {
              hit = true; fieldHits++;
              patchFns.push(() => { w.columns[ci] = newF; });
            } else if (col && typeof col === "object" && col.field === oldF) {
              hit = true; fieldHits++;
              patchFns.push(() => { col.field = newF; });
            }
          });
        }
        if (hit) ops.push(...patchFns);
      });
    });

    if (!ops.length) {
      showToast(`全大屏未找到绑定了字段「${oldF}」的组件`, "info");
      return { ok: false, widgetCount: 0, fieldHits: 0 };
    }
    const widgetCount = pages.reduce((acc, pg) => acc + (pg?.widgets || []).filter((w) => {
      if (!w) return false;
      const wDs = String(w.dataset || w.datasetCode || w.dataConfig?.dataset || "").trim();
      if (filterDs && wDs !== filterDs) return false;
      return JSON.stringify(w).includes(`"${oldF}"`);
    }).length, 0);
    this.snapshot(`跨页批量替换字段 ${oldF} → ${newF} (${fieldHits} 处)`);
    ops.forEach((fn) => fn());
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已跨页替换 ${fieldHits} 处字段绑定（${oldF} → ${newF}）`, "ok");
    return { ok: true, widgetCount, fieldHits, oldField: oldF, newField: newF };
  }

  /** 打开「全大屏跨子页批量重绑定字段名」弹窗 */
  openBatchRebindFieldModal() {
    if (!this.dashboard) return;
    const fieldsSet = new Set();
    const dsSet = new Set();
    const singleKeys = ["xField", "yField", "seriesField", "valueField", "labelField", "colorField", "sizeField", "categoryField"];
    (this.pages || []).forEach((pg) => (pg?.widgets || []).forEach((w) => {
      if (!w) return;
      const ds = String(w.dataset || w.datasetCode || w.dataConfig?.dataset || "").trim();
      if (ds) dsSet.add(ds);
      singleKeys.forEach((k) => {
        if (typeof w[k] === "string" && w[k].trim()) fieldsSet.add(w[k].trim());
        if (typeof w.dataConfig?.[k] === "string" && w.dataConfig[k].trim()) fieldsSet.add(w.dataConfig[k].trim());
      });
      (Array.isArray(w.yFields) ? w.yFields : []).forEach((f) => { if (f) fieldsSet.add(String(f)); });
      (Array.isArray(w.columns) ? w.columns : []).forEach((c) => {
        if (typeof c === "string" && c) fieldsSet.add(c);
        else if (c?.field) fieldsSet.add(String(c.field));
      });
    }));
    const fields = [...fieldsSet].sort();
    const dss = [...dsSet].sort();
    const old = document.getElementById("biRebindFieldModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biRebindFieldModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>跨子页批量重绑定字段名</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="brfClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:76px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>限定数据源</label>
          <select id="brfDs" class="input-sm">
            <option value="">全部数据源</option>
            ${dss.map((d) => `<option value="${d}">${d}</option>`).join("")}
          </select>
          <label>原字段名</label>
          ${fields.length
            ? `<select id="brfOld" class="input-sm">${fields.map((f) => `<option value="${f}">${f}</option>`).join("")}</select>`
            : `<input id="brfOld" type="text" class="input-sm" placeholder="如 power_kw" />`}
          <label>新字段名</label>
          <input id="brfNew" type="text" class="input-sm" placeholder="输入重构后的字段名，如 active_mw" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="brfCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="brfRun">批量替换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#brfClose").onclick = close;
    mask.querySelector("#brfCancel").onclick = close;
    mask.querySelector("#brfRun").onclick = () => {
      const res = this.batchRebindFieldName(
        mask.querySelector("#brfOld").value,
        mask.querySelector("#brfNew").value,
        { dataset: mask.querySelector("#brfDs").value }
      );
      if (res.ok) close();
    };
    setTimeout(() => mask.querySelector("#brfNew")?.focus(), 10);
  }

  /**
   * 借鉴 Qt Designer 表单向导理念：自动扫描当前大屏内存变量 (config.vars + config.varSchema)，
   * 一键生成封装在 ctrl_group_box 中的双列 QFormLayout 参数配置表单（自动按类型匹配 switch/select/input 并双向 bindVar，单步撤销）
   */
  generateFormFromMemoryVars(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, fieldCount: 0, containerId: null };
    const cfg = this.dashboard.config;
    const varMap = new Map();
    // 1. 采集 config.varSchema（兼容数组与对象两种形态）
    const rawSchema = Array.isArray(cfg.varSchema)
      ? cfg.varSchema
      : (cfg.varSchema && typeof cfg.varSchema === "object"
        ? Object.entries(cfg.varSchema).map(([name, meta]) => ({ name, ...(meta && typeof meta === "object" ? meta : {}) }))
        : []);
    rawSchema.forEach((s) => {
      const key = String(s?.name || s?.key || "").trim();
      if (!key) return;
      varMap.set(key, {
        key,
        label: String(s.label || s.title || key).trim(),
        type: String(s.type || "").toLowerCase(),
        defaultValue: s.defaultValue ?? s.default ?? "",
        options: Array.isArray(s.options) ? s.options : null,
      });
    });
    // 2. 补充 config.vars 中尚未在 varSchema 声明的变量
    if (cfg.vars && typeof cfg.vars === "object") {
      Object.entries(cfg.vars).forEach(([k, v]) => {
        const key = String(k || "").trim();
        if (!key) return;
        if (!varMap.has(key)) {
          const inferredType = typeof v === "boolean" ? "boolean" : (typeof v === "number" ? "number" : "string");
          varMap.set(key, { key, label: key, type: inferredType, defaultValue: v, options: null });
        } else if (varMap.get(key).defaultValue === "" && v !== undefined) {
          varMap.get(key).defaultValue = v;
        }
      });
    }
    const items = [...varMap.values()];
    if (!items.length) {
      showToast("当前大屏尚未定义任何内存变量（请先在内存变量面板中添加）", "info");
      return { ok: false, fieldCount: 0, containerId: null };
    }

    this.snapshot(`从内存变量自动生成参数表单 (${items.length} 项)`);
    const ts = Date.now().toString(36);
    const padX = 16;
    const topPad = 42;
    const rowH = 42;
    const lblW = 110;
    const ctrlW = 220;
    const colGap = 12;
    const boxW = padX * 2 + lblW + colGap + ctrlW;
    const boxH = topPad + items.length * rowH + 16;
    const startX = Math.round(Number(opts.x ?? 40));
    const startY = Math.round(Number(opts.y ?? 60));
    let maxZ = Math.max(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 1);

    const containerId = `w_varform_${ts}`;
    const defBoxStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_group_box") || {}) : {};
    const groupBox = {
      id: containerId,
      type: "ctrl_group_box",
      title: opts.title || "参数配置面板",
      objectName: `grpVarForm_${ts.slice(-4)}`,
      x: startX,
      y: startY,
      w: boxW,
      h: boxH,
      zIndex: ++maxZ,
      style: { ...defBoxStyle, collapsible: true },
    };
    this.widgets.push(groupBox);

    const createdIds = [containerId];
    items.forEach((it, idx) => {
      const ry = topPad + idx * rowH;
      const lblId = `w_vfl_${ts}_${idx}`;
      this.widgets.push({
        id: lblId,
        type: "text",
        title: it.label,
        text: `${it.label}：`,
        objectName: `lbl_${it.key.replace(/[^A-Za-z0-9_]/g, "_")}`,
        parentId: containerId,
        x: padX,
        y: ry + 4,
        w: lblW,
        h: 30,
        zIndex: ++maxZ,
        style: { fontSize: 13, align: "right" },
      });
      createdIds.push(lblId);

      let ctrlType = "ctrl_input";
      const ctrlStyle = { bindVar: it.key, defaultValue: it.defaultValue };
      if (it.type === "boolean" || typeof it.defaultValue === "boolean") {
        ctrlType = "ctrl_switch";
        ctrlStyle.label = it.label;
      } else if (Array.isArray(it.options) && it.options.length) {
        ctrlType = "ctrl_select";
        ctrlStyle.options = it.options.map((o) => (typeof o === "object" ? o : { label: String(o), value: o }));
      } else {
        ctrlStyle.placeholder = `请输入 ${it.label}`;
      }
      const defCtrl = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle(ctrlType) || {}) : {};
      const ctrlId = `w_vfc_${ts}_${idx}`;
      this.widgets.push({
        id: ctrlId,
        type: ctrlType,
        title: it.label,
        objectName: `inp_${it.key.replace(/[^A-Za-z0-9_]/g, "_")}`,
        parentId: containerId,
        x: padX + lblW + colGap,
        y: ry,
        w: ctrlType === "ctrl_switch" ? 140 : ctrlW,
        h: 36,
        zIndex: ++maxZ,
        style: { ...defCtrl, ...ctrlStyle },
      });
      createdIds.push(ctrlId);
    });

    this.selectedId = containerId;
    this.multiSelected = new Set([containerId]);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已从 ${items.length} 个内存变量自动生成参数配置表单面板`, "ok");
    return { ok: true, fieldCount: items.length, containerId, createdIds };
  }

  /**
   * 借鉴 CAD / Qt 精细像素批量微调：对选中未锁定组件统一施加坐标增量 (dx/dy)、尺寸增量 (dw/dh) 或直接覆盖宽高 (setW/setH)（单步撤销）
   */
  batchTransformSelection(params = {}) {
    const idSet = new Set();
    if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
    else if (this.selectedId) idSet.add(this.selectedId);
    const list = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.locked);
    if (!list.length) {
      showToast("请先选中至少 1 个未锁定组件再执行批量微调", "info");
      return { ok: false, count: 0 };
    }
    const dx = Number(params.dx || 0);
    const dy = Number(params.dy || 0);
    const dw = Number(params.dw || 0);
    const dh = Number(params.dh || 0);
    const hasSetW = params.setW !== undefined && params.setW !== null && String(params.setW).trim() !== "";
    const hasSetH = params.setH !== undefined && params.setH !== null && String(params.setH).trim() !== "";
    const setW = hasSetW ? Math.max(16, Math.round(Number(params.setW))) : null;
    const setH = hasSetH ? Math.max(16, Math.round(Number(params.setH))) : null;
    if (!dx && !dy && !dw && !dh && !setW && !setH) {
      showToast("请输入至少一项有效的坐标偏移或尺寸数值", "info");
      return { ok: false, count: 0 };
    }
    this.snapshot(`批量像素微调 (${list.length} 项)`);
    list.forEach((w) => {
      if (dx) w.x = Math.round(Number(w.x || 0) + dx);
      if (dy) w.y = Math.round(Number(w.y || 0) + dy);
      if (setW !== null) w.w = setW;
      else if (dw) w.w = Math.max(16, Math.round(Number(w.w || 120) + dw));
      if (setH !== null) w.h = setH;
      else if (dh) w.h = Math.max(16, Math.round(Number(w.h || 60) + dh));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已完成 ${list.length} 个组件的批量坐标与尺寸微调`, "ok");
    return { ok: true, count: list.length };
  }

  /** 打开「多选组件批量像素微调与统一尺寸」弹窗 */
  openBatchTransformModal() {
    const cnt = this.multiSelected?.size || (this.selectedId ? 1 : 0);
    if (!cnt) { showToast("请先选中要微调的组件", "info"); return; }
    const old = document.getElementById("biBatchTransformModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biBatchTransformModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>批量坐标微调与统一尺寸 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${cnt} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bbtClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:86px 1fr 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>坐标偏移 Δ</label>
          <input id="bbtDx" type="number" value="0" class="input-sm" placeholder="ΔX (px)" />
          <input id="bbtDy" type="number" value="0" class="input-sm" placeholder="ΔY (px)" />
          <label>尺寸增减 Δ</label>
          <input id="bbtDw" type="number" value="0" class="input-sm" placeholder="ΔW (px)" />
          <input id="bbtDh" type="number" value="0" class="input-sm" placeholder="ΔH (px)" />
          <label>统一覆盖宽高</label>
          <input id="bbtSetW" type="number" min="16" class="input-sm" placeholder="留空不覆盖 W" />
          <input id="bbtSetH" type="number" min="16" class="input-sm" placeholder="留空不覆盖 H" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bbtCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bbtRun">应用微调</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bbtClose").onclick = close;
    mask.querySelector("#bbtCancel").onclick = close;
    mask.querySelector("#bbtRun").onclick = () => {
      const res = this.batchTransformSelection({
        dx: Number(mask.querySelector("#bbtDx").value || 0),
        dy: Number(mask.querySelector("#bbtDy").value || 0),
        dw: Number(mask.querySelector("#bbtDw").value || 0),
        dh: Number(mask.querySelector("#bbtDh").value || 0),
        setW: mask.querySelector("#bbtSetW").value,
        setH: mask.querySelector("#bbtSetH").value,
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴专业排版工具「编组居中」理念：保持选中组件内部相对位置零改变，整体平移联合包围盒至画布水平/垂直/正中心（单步撤销）
   * @param {"h"|"v"|"both"} mode
   */
  centerSelectionGroupOnCanvas(mode = "both") {
    const idSet = new Set();
    if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
    else if (this.selectedId) idSet.add(this.selectedId);
    const list = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.parentId && !w.locked);
    if (!list.length) {
      showToast("请先选中至少 1 个顶层未锁定组件再执行组合居中", "info");
      return { ok: false, count: 0, dx: 0, dy: 0 };
    }
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const minX = Math.min(...list.map((w) => Number(w.x || 0)));
    const minY = Math.min(...list.map((w) => Number(w.y || 0)));
    const maxX = Math.max(...list.map((w) => Number(w.x || 0) + Number(w.w || 0)));
    const maxY = Math.max(...list.map((w) => Number(w.y || 0) + Number(w.h || 0)));
    const grpW = maxX - minX;
    const grpH = maxY - minY;
    const dx = (mode === "h" || mode === "both") ? Math.round((cw - grpW) / 2 - minX) : 0;
    const dy = (mode === "v" || mode === "both") ? Math.round((ch - grpH) / 2 - minY) : 0;
    if (!dx && !dy) {
      showToast("当前选中组合已处于画布居中位置", "info");
      return { ok: true, count: list.length, dx: 0, dy: 0 };
    }
    this.snapshot(`组合整体画布居中 (${list.length} 项)`);
    list.forEach((w) => {
      w.x = Math.round(Number(w.x || 0) + dx);
      w.y = Math.round(Number(w.y || 0) + dy);
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${list.length} 个组件整体居中至画布（平移 ${dx >= 0 ? "+" : ""}${dx}, ${dy >= 0 ? "+" : ""}${dy}px）`, "ok");
    return { ok: true, count: list.length, dx, dy };
  }

  /**
   * 借鉴 Qt Designer .ui 单页面模块化复用：导出当前活跃子页完整模板（含页面组件、页内 Signal-Slot 联动与关联内存变量）
   */
  exportActivePageTemplate() {
    const pages = this.pages || [];
    const pg = pages[this.activePageIdx] || pages[0];
    if (!pg) return { version: 1, pageName: "子页", widgets: [], interactions: [], vars: {} };
    const widgets = JSON.parse(JSON.stringify(pg.widgets || []));
    const idSet = new Set(widgets.map((w) => w.id));
    const allIx = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    const interactions = JSON.parse(JSON.stringify(
      allIx.filter((ix) => ix && idSet.has(ix.sourceId) && (!ix.targetId || ix.targetId.startsWith("__") || idSet.has(ix.targetId)))
    ));
    const allVars = this.dashboard?.config?.vars || {};
    const vars = {};
    const jsonBlob = JSON.stringify({ widgets, interactions });
    Object.entries(allVars).forEach(([k, v]) => {
      if (jsonBlob.includes(k)) vars[k] = v;
    });
    return {
      version: 1,
      kind: "screen_page_template",
      pageName: pg.name || `子页 ${(this.activePageIdx || 0) + 1}`,
      widgets,
      interactions,
      vars,
    };
  }

  /**
   * 导入单子页 JSON 模板并追加为当前大屏的新子页：自动重生成全部组件与联动 ID、无损重映射 parentId 与页内信号-槽（单步撤销）
   */
  importPageTemplate(payload) {
    if (!this.dashboard?.config) return { ok: false, widgetCount: 0, ixCount: 0 };
    let data = payload;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch (err) {
        showToast(`子页模板 JSON 解析失败：${err.message || err}`, "error");
        return { ok: false, widgetCount: 0, ixCount: 0, error: "invalid_json" };
      }
    }
    if (!data || !Array.isArray(data.widgets)) {
      showToast("无效的子页模板格式（缺少 widgets 数组）", "warn");
      return { ok: false, widgetCount: 0, ixCount: 0, error: "invalid_schema" };
    }
    const cfg = this.dashboard.config;
    if (!Array.isArray(cfg.pages)) this._normalizePagesAndWidgets?.();
    const pages = cfg.pages || this.pages;
    const ts = Date.now().toString(36);
    const idMap = new Map();
    const grpMap = new Map();
    data.widgets.forEach((w, idx) => {
      if (!w?.id) return;
      idMap.set(w.id, `w_pt_${ts}_${idx}_${Math.random().toString(36).slice(2, 4)}`);
      if (w.groupId && !grpMap.has(w.groupId)) grpMap.set(w.groupId, `grp_pt_${ts}_${idx}`);
    });
    const newWidgets = data.widgets.map((w, idx) => {
      const copy = JSON.parse(JSON.stringify(w));
      copy.id = idMap.get(w.id) || `w_pt_${ts}_${idx}`;
      if (copy.parentId && idMap.has(copy.parentId)) copy.parentId = idMap.get(copy.parentId);
      if (copy.groupId && grpMap.has(copy.groupId)) copy.groupId = grpMap.get(copy.groupId);
      return copy;
    });
    const newIx = (Array.isArray(data.interactions) ? data.interactions : []).map((ix, idx) => {
      const copy = JSON.parse(JSON.stringify(ix));
      copy.id = `ix_pt_${ts}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
      if (copy.sourceId && idMap.has(copy.sourceId)) copy.sourceId = idMap.get(copy.sourceId);
      if (copy.targetId && idMap.has(copy.targetId)) copy.targetId = idMap.get(copy.targetId);
      return copy;
    });

    const existNames = new Set(pages.map((p) => p?.name));
    let pageName = String(data.pageName || "导入子页").trim() || "导入子页";
    if (existNames.has(pageName)) {
      let k = 2;
      while (existNames.has(`${pageName} (${k})`)) k++;
      pageName = `${pageName} (${k})`;
    }

    this.snapshot(`导入子页模板「${pageName}」`);
    pages.push({ name: pageName, widgets: newWidgets });
    if (newIx.length) {
      cfg.interactions = Array.isArray(cfg.interactions) ? [...cfg.interactions, ...newIx] : [...newIx];
    }
    if (data.vars && typeof data.vars === "object") {
      cfg.vars = { ...(data.vars || {}), ...(cfg.vars || {}) };
    }
    this.activePageIdx = pages.length - 1;
    this.selectedId = null;
    this.multiSelected = new Set();
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已导入子页「${pageName}」（${newWidgets.length} 个组件 / ${newIx.length} 条联动）`, "ok");
    return { ok: true, pageIndex: this.activePageIdx, pageName, widgetCount: newWidgets.length, ixCount: newIx.length, idMap: Object.fromEntries(idMap) };
  }

  /** 打开「单子页模块模板 JSON 导出 / 导入」弹窗 */
  openPageTemplateIoModal() {
    if (!this.dashboard) return;
    const tpl = this.exportActivePageTemplate();
    const jsonStr = JSON.stringify(tpl, null, 2);
    const old = document.getElementById("biPageTplIoModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biPageTplIoModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:620px;max-width:95vw;">
        <div class="modal-head">
          <h3>单子页模板 JSON 导出 / 导入 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${tpl.widgets.length} 组件 / ${tpl.interactions.length} 联动)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bptClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn btn-xs" id="bptCopy">复制当前页 JSON</button>
            <button type="button" class="btn btn-xs" id="bptDown">下载 .json</button>
            <label class="btn btn-xs" style="cursor:pointer;">加载本地 .json<input type="file" id="bptFile" accept=".json,application/json" style="display:none;" /></label>
          </div>
          <textarea id="bptArea" class="mono" spellcheck="false" style="width:100%;height:260px;font-size:12px;line-height:1.4;padding:8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bptCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bptImport">作为新子页导入</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const area = mask.querySelector("#bptArea");
    area.value = jsonStr;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bptClose").onclick = close;
    mask.querySelector("#bptCancel").onclick = close;
    mask.querySelector("#bptCopy").onclick = async () => {
      try { await navigator.clipboard?.writeText(area.value); showToast("已复制子页模板 JSON", "ok"); }
      catch { area.select(); document.execCommand?.("copy"); showToast("已复制子页模板 JSON", "ok"); }
    };
    mask.querySelector("#bptDown").onclick = () => {
      const blob = new Blob([area.value], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `page_${tpl.pageName || "template"}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    mask.querySelector("#bptFile").onchange = (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => { area.value = String(fr.result || ""); };
      fr.readAsText(f, "utf-8");
    };
    mask.querySelector("#bptImport").onclick = () => {
      const res = this.importPageTemplate(area.value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴专业 BI/Qt 设计器：以主选组件为母版，一键将数据源绑定、横轴/分组字段及定时刷新周期同步至其余选中的未锁定组件（保留各组件独有 yField，单步撤销）
   */
  syncDataBindingFromPrimary() {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id));
    if (list.length < 2) {
      showToast("请先选中至少 2 个组件再执行数据绑定同步", "info");
      return { ok: false, updatedCount: 0 };
    }
    const primary = list.find((w) => w.id === this.selectedId) || list[0];
    const targets = list.filter((w) => w.id !== primary.id && !w.locked);
    if (!targets.length) {
      showToast("除母版外其余选中组件均已锁定，无法同步", "info");
      return { ok: false, updatedCount: 0 };
    }
    const syncKeys = ["dataset", "datasetCode", "xField", "seriesField", "labelField", "refreshSec"];
    const hasBinding = syncKeys.some((k) => primary[k] !== undefined && primary[k] !== "") || Boolean(primary.dataConfig?.dataset || primary.dataConfig?.datasetCode);
    if (!hasBinding) {
      showToast("主选组件尚未配置数据源绑定，无法同步", "info");
      return { ok: false, updatedCount: 0 };
    }

    this.snapshot(`同步数据绑定配置 (${targets.length} 项)`);
    targets.forEach((w) => {
      syncKeys.forEach((k) => {
        if (primary[k] !== undefined && primary[k] !== "") w[k] = primary[k];
      });
      if (primary.dataConfig && typeof primary.dataConfig === "object") {
        const prevDc = w.dataConfig && typeof w.dataConfig === "object" ? w.dataConfig : {};
        const nextDc = { ...prevDc };
        ["dataset", "datasetCode", "xField", "seriesField", "labelField", "refreshSec"].forEach((dk) => {
          if (primary.dataConfig[dk] !== undefined && primary.dataConfig[dk] !== "") {
            nextDc[dk] = primary.dataConfig[dk];
          }
        });
        w.dataConfig = nextDc;
      }
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将母版数据源绑定同步至 ${targets.length} 个组件（各自 yField 保持不变）`, "ok");
    return { ok: true, updatedCount: targets.length, primaryId: primary.id };
  }

  /**
   * 借鉴 Qt 工程可视化交底理念：自动扫描全大屏子页、Signal-Slot 联动与内存变量读写关系，生成标准 Mermaid flowchart LR 架构源码
   */
  buildScreenArchitectureMermaid() {
    const cfg = this.dashboard?.config || {};
    const pages = this.pages || [];
    const safeId = (raw, prefix) => `${prefix}_${String(raw || "x").replace(/[^A-Za-z0-9_]/g, "_")}`;
    const safeLbl = (raw) => String(raw || "").replace(/["\r\n]/g, " ").trim().slice(0, 32);

    const lines = ["flowchart LR"];
    const widgetPageMap = new Map();
    const widgetMetaMap = new Map();
    let edgeCount = 0;

    pages.forEach((pg, pIdx) => {
      const pgNodeId = `PG_${pIdx}`;
      lines.push(`  subgraph ${pgNodeId}["子页 ${pIdx + 1}: ${safeLbl(pg?.name || `页面${pIdx + 1}`)}"]`);
      (pg?.widgets || []).forEach((w) => {
        if (!w?.id) return;
        const nId = safeId(w.id, "W");
        widgetPageMap.set(w.id, pIdx);
        widgetMetaMap.set(w.id, { nodeId: nId, widget: w });
        const title = safeLbl(w.title || w.objectName || w.type || w.id);
        lines.push(`    ${nId}["${title} (${w.type})"]`);
      });
      lines.push("  end");
    });

    // 内存变量节点与双向 bindVar 连线
    const varNames = new Set(Object.keys(cfg.vars || {}));
    (Array.isArray(cfg.varSchema) ? cfg.varSchema : []).forEach((s) => {
      const k = String(s?.name || s?.key || "").trim();
      if (k) varNames.add(k);
    });
    if (varNames.size) {
      lines.push('  subgraph VARS["内存变量池"]');
      varNames.forEach((v) => {
        lines.push(`    ${safeId(v, "V")}[("${safeLbl(v)}")]`);
      });
      lines.push("  end");
    }

    widgetMetaMap.forEach(({ nodeId, widget }) => {
      const bv = String(widget.style?.bindVar || widget.bindVar || "").trim();
      if (bv) {
        const vNode = safeId(bv.replace(/^global\./, ""), "V");
        if (!varNames.has(bv) && !varNames.has(bv.replace(/^global\./, ""))) {
          lines.push(`  ${vNode}[("${safeLbl(bv)}")]`);
        }
        lines.push(`  ${nodeId} <-->|"bindVar"| ${vNode}`);
        edgeCount++;
      }
    });

    // Signal-Slot 联动连线
    const ixList = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    ixList.forEach((ix) => {
      if (!ix || !ix.sourceId) return;
      const src = widgetMetaMap.get(ix.sourceId);
      if (!src) return;
      const sig = safeLbl(ix.signal || "event");
      const slt = safeLbl(ix.slot || "action");
      if (ix.slot === "switch_page" && Number.isFinite(Number(ix.params?.pageIndex))) {
        const tPg = Number(ix.params.pageIndex);
        lines.push(`  ${src.nodeId} -->|"${sig} / switch_page"| PG_${tPg}`);
        edgeCount++;
      } else if (ix.slot === "set_var" && ix.params?.varName) {
        const vNode = safeId(String(ix.params.varName).replace(/^global\./, ""), "V");
        lines.push(`  ${src.nodeId} -->|"${sig} / set_var"| ${vNode}`);
        edgeCount++;
      } else if (ix.targetId && widgetMetaMap.has(ix.targetId)) {
        const tgt = widgetMetaMap.get(ix.targetId);
        lines.push(`  ${src.nodeId} -->|"${sig} → ${slt}"| ${tgt.nodeId}`);
        edgeCount++;
      }
    });

    return {
      code: lines.join("\n"),
      pageCount: pages.length,
      widgetCount: widgetMetaMap.size,
      varCount: varNames.size,
      edgeCount,
    };
  }

  /** 打开「全大屏交互与内存变量 Mermaid 架构拓扑图」弹窗 */
  openScreenMermaidModal() {
    if (!this.dashboard) return;
    const built = this.buildScreenArchitectureMermaid();
    const old = document.getElementById("biMermaidArchModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biMermaidArchModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:640px;max-width:95vw;">
        <div class="modal-head">
          <h3>大屏交互与变量架构拓扑 (Mermaid) <span class="mono" style="font-size:11px;color:var(--text-tertiary);">${built.pageCount}页 · ${built.widgetCount}组件 · ${built.edgeCount}连线</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bmaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <textarea id="bmaArea" class="mono" readonly style="width:100%;height:300px;font-size:12px;line-height:1.45;padding:8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bmaCopy">复制 Mermaid</button>
          <button type="button" class="btn btn-xs" id="bmaDown">下载 .mmd</button>
          <button type="button" class="btn btn-xs btn-primary" id="bmaOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const area = mask.querySelector("#bmaArea");
    area.value = built.code;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bmaClose").onclick = close;
    mask.querySelector("#bmaOk").onclick = close;
    mask.querySelector("#bmaCopy").onclick = async () => {
      try { await navigator.clipboard?.writeText(area.value); showToast("已复制 Mermaid 架构源码", "ok"); }
      catch { area.select(); document.execCommand?.("copy"); showToast("已复制 Mermaid 架构源码", "ok"); }
    };
    mask.querySelector("#bmaDown").onclick = () => {
      const blob = new Blob([area.value], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `screen_${this.dashboard?.id || "arch"}_topology.mmd`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  }

  /**
   * 借鉴工程环境迁移能力：全大屏跨子页批量替换画布及组件中的 URL / 媒体路径前缀（覆盖 url/src/imageUrl/bgImage/streamUrl，单步撤销）
   */
  batchReplaceMediaUrlPrefix(oldPrefix, newPrefix) {
    if (!this.dashboard?.config) return { ok: false, replacedCount: 0 };
    const oldP = String(oldPrefix || "").trim();
    const newP = String(newPrefix ?? "").trim();
    if (!oldP || oldP === newP) {
      showToast("请输入有效的原 URL 前缀与目标新前缀", "info");
      return { ok: false, replacedCount: 0 };
    }
    const urlKeys = ["url", "src", "imageUrl", "bgImage", "bgImageUrl", "aiReferenceImageUrl", "streamUrl", "posterUrl", "iconUrl"];
    const ops = [];
    const inspectObj = (obj) => {
      if (!obj || typeof obj !== "object") return;
      urlKeys.forEach((k) => {
        if (typeof obj[k] === "string" && obj[k].startsWith(oldP)) {
          const nextV = newP + obj[k].slice(oldP.length);
          ops.push(() => { obj[k] = nextV; });
        }
      });
    };
    const cfg = this.dashboard.config;
    inspectObj(cfg);
    inspectObj(cfg.canvas);
    (this.pages || []).forEach((pg) => {
      inspectObj(pg);
      (pg?.widgets || []).forEach((w) => {
        inspectObj(w);
        inspectObj(w?.style);
        inspectObj(w?.dataConfig);
      });
    });

    if (!ops.length) {
      showToast(`全大屏未匹配到以「${oldP}」开头的媒体或外链路径`, "info");
      return { ok: false, replacedCount: 0 };
    }
    this.snapshot(`批量替换 URL 前缀 (${ops.length} 处)`);
    ops.forEach((fn) => fn());
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已跨全大屏替换 ${ops.length} 处媒体与外链 URL 前缀`, "ok");
    return { ok: true, replacedCount: ops.length, oldPrefix: oldP, newPrefix: newP };
  }

  /** 打开「全大屏批量替换 URL / 媒体路径前缀」弹窗 */
  openBatchReplaceUrlModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biReplaceUrlModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biReplaceUrlModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>跨子页批量替换 URL / 媒体路径前缀</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bruClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>原前缀</label>
          <input id="bruOld" type="text" class="input-sm mono" placeholder="如 http://127.0.0.1:8080/assets/" />
          <label>新前缀</label>
          <input id="bruNew" type="text" class="input-sm mono" placeholder="如 https://prod.corp.local/assets/" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bruCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bruRun">批量替换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bruClose").onclick = close;
    mask.querySelector("#bruCancel").onclick = close;
    mask.querySelector("#bruRun").onclick = () => {
      const res = this.batchReplaceMediaUrlPrefix(mask.querySelector("#bruOld").value, mask.querySelector("#bruNew").value);
      if (res.ok) close();
    };
    setTimeout(() => mask.querySelector("#bruOld")?.focus(), 10);
  }

  /**
   * 借鉴大屏设计令牌统一：一键为选中组件或当前页全部组件套用标准卡片外观皮肤预设（圆角/边框/投影/背景，单步撤销）
   * @param {"clean_border"|"soft_shadow"|"dark_glass"|"borderless"} presetKey
   * @param {"selected"|"page"} scope
   */
  applyCardChromePreset(presetKey = "clean_border", scope = "selected") {
    const presets = {
      clean_border: { label: "极简细边卡片", patch: { borderRadius: 8, borderWidth: 1, borderColor: "#E2E8F0", boxShadow: "none", cardBg: "#FFFFFF", transparent: false } },
      soft_shadow: { label: "悬浮柔和投影", patch: { borderRadius: 12, borderWidth: 1, borderColor: "#F1F5F9", boxShadow: "0 4px 16px rgba(15,23,42,0.08)", cardBg: "#FFFFFF", transparent: false } },
      dark_glass: { label: "暗色玻璃拟态", patch: { borderRadius: 10, borderWidth: 1, borderColor: "rgba(148,163,184,0.28)", boxShadow: "0 8px 24px rgba(0,0,0,0.32)", cardBg: "rgba(15,23,42,0.72)", transparent: false } },
      borderless: { label: "无边框透明融合", patch: { borderRadius: 0, borderWidth: 0, borderColor: "transparent", boxShadow: "none", cardBg: "transparent", transparent: true } },
    };
    const preset = presets[presetKey] || presets.clean_border;
    let targets = [];
    if (scope === "page") {
      targets = (this.widgets || []).filter((w) => w && !w.locked && w.type !== "decoration");
    } else {
      const idSet = new Set();
      if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
      else if (this.selectedId) idSet.add(this.selectedId);
      targets = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.locked);
    }
    if (!targets.length) {
      showToast("未找到可应用卡片外观的未锁定组件", "info");
      return { ok: false, updatedCount: 0 };
    }
    this.snapshot(`套用卡片外观「${preset.label}」(${targets.length} 项)`);
    targets.forEach((w) => {
      w.style = { ...(w.style || {}), ...preset.patch };
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已为 ${targets.length} 个组件应用「${preset.label}」外观令牌`, "ok");
    return { ok: true, updatedCount: targets.length, presetKey };
  }

  /** 打开「组件卡片外观皮肤令牌一键统一」弹窗 */
  openCardChromeModal() {
    if (!this.dashboard) return;
    const hasSel = (this.multiSelected?.size || 0) > 0 || Boolean(this.selectedId);
    const old = document.getElementById("biCardChromeModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biCardChromeModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:370px;max-width:94vw;">
        <div class="modal-head">
          <h3>组件卡片外观皮肤令牌预设</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bccClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>外观预设</label>
          <select id="bccPreset" class="input-sm">
            <option value="clean_border" selected>极简细边卡片 (8px 圆角 · 1px 细边)</option>
            <option value="soft_shadow">悬浮柔和投影 (12px 圆角 · 柔和阴影)</option>
            <option value="dark_glass">暗色玻璃拟态 (半透明深色 · 蓝灰边)</option>
            <option value="borderless">无边框透明融合 (透明底 · 零边框)</option>
          </select>
          <label>作用范围</label>
          <select id="bccScope" class="input-sm">
            <option value="selected" ${hasSel ? "selected" : ""}>仅当前选中组件</option>
            <option value="page" ${!hasSel ? "selected" : ""}>本页全部未锁定组件</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bccCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bccRun">应用外观</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bccClose").onclick = close;
    mask.querySelector("#bccCancel").onclick = close;
    mask.querySelector("#bccRun").onclick = () => {
      this.applyCardChromePreset(mask.querySelector("#bccPreset").value, mask.querySelector("#bccScope").value);
      close();
    };
  }

  /**
   * 借鉴 Qt QMainWindow::statusBar() 理念：在当前子页底部一键生成 36px 满宽紧凑状态栏（左侧状态指示灯、中间子页与内存变量摘要、右侧实时时钟，单步撤销）
   */
  generateStatusBar(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdIds: [] };
    const cfg = this.dashboard.config;
    const cw = Math.max(480, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(300, Number(cfg.canvas?.height || cfg.height || 720));
    const barH = Math.max(28, Math.min(56, Math.round(Number(opts.height || 36))));
    const barY = ch - barH;
    const pages = this.pages || [];
    const pgIdx = Number(this.activePageIdx || 0);
    const pgName = pages[pgIdx]?.name || `第 ${pgIdx + 1} 页`;

    // 自动采集前 3 个已定义内存变量拼成实时监控摘要
    const varKeys = Object.keys(cfg.vars || {}).slice(0, 3);
    const varSummary = varKeys.length
      ? varKeys.map((k) => `${k}: {{vars.${k}}}`).join("  |  ")
      : "就绪 · 无告警";

    this.snapshot("生成底部 QStatusBar 状态栏");
    const ts = Date.now().toString(36);
    let maxZ = Math.max(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 1);
    const grpId = `grp_sbar_${ts}`;
    const bgId = `w_sbar_bg_${ts}`;
    const ledId = `w_sbar_led_${ts}`;
    const txtId = `w_sbar_txt_${ts}`;
    const clkId = `w_sbar_clk_${ts}`;

    const created = [
      {
        id: bgId,
        type: "shape",
        title: "状态栏底座",
        objectName: `statusBarBg_${ts.slice(-4)}`,
        groupId: grpId,
        x: 0,
        y: barY,
        w: cw,
        h: barH,
        zIndex: ++maxZ,
        style: { shapeType: "rect", bg: "#F8FAFC", borderColor: "#E2E8F0", borderWidth: 1, borderRadius: 0, transparent: true },
      },
      {
        id: ledId,
        type: "ctrl_led",
        title: "系统运行正常",
        objectName: `statusBarLed_${ts.slice(-4)}`,
        groupId: grpId,
        x: 12,
        y: barY + 4,
        w: 152,
        h: barH - 8,
        zIndex: ++maxZ,
        style: { status: "ok", label: "系统运行", fontSize: 12, transparent: true },
      },
      {
        id: txtId,
        type: "text",
        title: "状态栏摘要",
        text: `第 ${pgIdx + 1}/${Math.max(1, pages.length)} 页 · ${pgName}   |   ${varSummary}`,
        objectName: `statusBarSummary_${ts.slice(-4)}`,
        groupId: grpId,
        x: 160,
        y: barY + 4,
        w: Math.max(200, cw - 340),
        h: barH - 8,
        zIndex: ++maxZ,
        style: { fontSize: 12, color: "#475569", align: "left" },
      },
      {
        id: clkId,
        type: "clock",
        title: "实时时钟",
        objectName: `statusBarClock_${ts.slice(-4)}`,
        groupId: grpId,
        x: cw - 168,
        y: barY + 4,
        w: 156,
        h: barH - 8,
        zIndex: ++maxZ,
        style: { fontSize: 12, format: "YYYY-MM-DD HH:mm:ss", align: "right" },
      },
    ];
    created.forEach((w) => this.widgets.push(w));
    const createdIds = created.map((w) => w.id);
    this.selectedId = txtId;
    this.multiSelected = new Set(createdIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已在画布底部生成标准 QStatusBar 状态栏 (${cw}×${barH}px)`, "ok");
    return { ok: true, createdIds, barY, barH, varKeys };
  }

  /**
   * 借鉴卡片阵列快速整理需求：保持选中同父级未锁定组件原有的槽位坐标集合不变，
   * 按组件标题自然数字序（如 1#→2#→10#）重新对号入座（单步撤销）
   */
  sortSelectionSlotsByTitle(asc = true) {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再按标题重排槽位", "info");
      return { ok: false, count: 0, orderedIds: [] };
    }
    const baseParent = list[0].parentId || null;
    if (list.some((w) => (w.parentId || null) !== baseParent)) {
      showToast("仅支持同一父级容器内的组件按标题重排槽位", "info");
      return { ok: false, count: 0, orderedIds: [] };
    }
    // 1. 提取当前视觉阅读顺序槽位（行容差 24px 内按 x 从左到右）
    const slots = [...list]
      .sort((a, b) => (Math.abs(Number(a.y || 0) - Number(b.y || 0)) <= 24
        ? Number(a.x || 0) - Number(b.x || 0)
        : Number(a.y || 0) - Number(b.y || 0)))
      .map((w) => ({ x: Math.round(Number(w.x || 0)), y: Math.round(Number(w.y || 0)) }));

    // 2. 按标题自然数字序排列组件
    const byTitle = [...list].sort((a, b) => {
      const ta = String(a.title || a.objectName || a.id);
      const tb = String(b.title || b.objectName || b.id);
      const cmp = ta.localeCompare(tb, "zh-CN", { numeric: true, sensitivity: "base" });
      return asc ? cmp : -cmp;
    });

    this.snapshot(`按标题自然序重排槽位 (${byTitle.length} 项)`);
    byTitle.forEach((w, idx) => {
      w.x = slots[idx].x;
      w.y = slots[idx].y;
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已按标题自然${asc ? "升序" : "降序"}重排 ${byTitle.length} 个组件槽位`, "ok");
    return { ok: true, count: byTitle.length, orderedIds: byTitle.map((w) => w.id) };
  }

  /**
   * 借鉴专业排版与 Qt 停靠理念：保持选中顶层未锁定组件内部相对位置一丝不变，将联合包围盒整体贴靠画布指定边缘（留安全边距，单步撤销）
   * @param {"top"|"bottom"|"left"|"right"} edge
   */
  dockSelectionGroupToEdge(edge = "top", margin = 16) {
    const idSet = new Set();
    if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
    else if (this.selectedId) idSet.add(this.selectedId);
    const list = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.parentId && !w.locked);
    if (!list.length) {
      showToast("请先选中至少 1 个顶层未锁定组件再执行贴边", "info");
      return { ok: false, count: 0, dx: 0, dy: 0 };
    }
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const m = Math.max(0, Math.round(Number(margin ?? 16)));
    const minX = Math.min(...list.map((w) => Number(w.x || 0)));
    const minY = Math.min(...list.map((w) => Number(w.y || 0)));
    const maxX = Math.max(...list.map((w) => Number(w.x || 0) + Number(w.w || 0)));
    const maxY = Math.max(...list.map((w) => Number(w.y || 0) + Number(w.h || 0)));

    let dx = 0;
    let dy = 0;
    if (edge === "top") dy = m - minY;
    else if (edge === "bottom") dy = (ch - m) - maxY;
    else if (edge === "left") dx = m - minX;
    else if (edge === "right") dx = (cw - m) - maxX;
    dx = Math.round(dx);
    dy = Math.round(dy);
    if (!dx && !dy) {
      showToast("当前选中组合已贴靠指定画布边缘", "info");
      return { ok: true, count: list.length, dx: 0, dy: 0 };
    }
    const edgeLbl = { top: "顶边", bottom: "底边", left: "左边", right: "右边" }[edge] || edge;
    this.snapshot(`组合整体贴靠画布${edgeLbl} (${list.length} 项)`);
    list.forEach((w) => {
      w.x = Math.round(Number(w.x || 0) + dx);
      w.y = Math.round(Number(w.y || 0) + dy);
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${list.length} 个组件整体贴靠画布${edgeLbl}（安全边距 ${m}px）`, "ok");
    return { ok: true, count: list.length, dx, dy, edge };
  }

  /**
   * 借鉴 Qt Creator 工程命名体检：跨全大屏全部子页自动去重冲突的 objectName 并为空白标题的控件补齐可读语义标题（单步撤销）
   */
  fixScreenNamingHygiene() {
    if (!this.dashboard?.config) return { ok: false, dedupedObjNames: 0, filledTitles: 0 };
    const pages = this.pages || [];
    const seenObj = new Set();
    const allWidgets = [];
    pages.forEach((pg) => (pg?.widgets || []).forEach((w) => { if (w) allWidgets.push(w); }));
    // 先登记已有全部 objectName 避免生成新名时撞车
    const existingAll = new Set(allWidgets.map((w) => String(w.objectName || "").trim()).filter(Boolean));
    const ops = [];
    let dedupedObjNames = 0;
    let filledTitles = 0;
    const typeLabelMap = {
      kpi: "KPI 指标", line: "折线图", bar: "柱状图", area: "面积图", pie: "饼图",
      table: "数据表格", ctrl_button: "操作按钮", ctrl_input: "输入框", ctrl_select: "下拉选择",
      ctrl_switch: "拨动开关", ctrl_dialog: "弹窗面板", ctrl_group_box: "分组框", ctrl_tab_container: "多页签容器",
    };

    allWidgets.forEach((w, idx) => {
      const obj = String(w.objectName || "").trim();
      if (obj) {
        if (seenObj.has(obj)) {
          let seq = 2;
          let cand = `${obj}_${seq}`;
          while (seenObj.has(cand) || existingAll.has(cand)) { seq++; cand = `${obj}_${seq}`; }
          seenObj.add(cand);
          existingAll.add(cand);
          dedupedObjNames++;
          ops.push(() => { w.objectName = cand; });
        } else {
          seenObj.add(obj);
        }
      }
      const noTitle = !String(w.title || "").trim();
      if (noTitle && w.type !== "decoration" && w.type !== "shape") {
        const fallbackTitle = `${typeLabelMap[w.type] || w.type || "组件"} ${idx + 1}`;
        filledTitles++;
        ops.push(() => { w.title = fallbackTitle; });
      }
    });

    if (!ops.length) {
      showToast("全大屏组件命名与标题已全部规范，无重复冲突", "ok");
      return { ok: true, dedupedObjNames: 0, filledTitles: 0 };
    }
    this.snapshot(`大屏命名规范修复 (去重${dedupedObjNames} / 补标题${filledTitles})`);
    ops.forEach((fn) => fn());
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`命名体检修复完成：去重 objectName ${dedupedObjNames} 处，补齐空白标题 ${filledTitles} 处`, "ok");
    return { ok: true, dedupedObjNames, filledTitles };
  }

  /**
   * 借鉴双翼对称大屏搭建：将选中顶层组件沿画布水平中轴 (h) 或垂直中轴 (v) 一键镜像克隆出完整对称副本（单步撤销）
   * @param {"h"|"v"} axis
   */
  mirrorCloneSelectionAcrossCanvas(axis = "h") {
    const idSet = new Set();
    if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
    else if (this.selectedId) idSet.add(this.selectedId);
    const list = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.parentId);
    if (!list.length) {
      showToast("请先选中至少 1 个顶层组件再执行画布中轴镜像克隆", "info");
      return { ok: false, createdCount: 0, ids: [] };
    }
    const cfg = this.dashboard?.config || {};
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 720));
    const isV = axis === "v";

    this.snapshot(`沿画布中轴${isV ? "垂直" : "水平"}镜像克隆 (${list.length} 项)`);
    let maxZ = Math.max(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 1);
    const usedObj = new Set((this.widgets || []).map((x) => x.objectName).filter(Boolean));
    const ts = Date.now().toString(36);
    const newIds = [];

    list.forEach((src, idx) => {
      const copy = JSON.parse(JSON.stringify(src));
      copy.id = `w_mir_${ts}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
      if (isV) {
        copy.y = Math.max(0, Math.round(ch - Number(src.y || 0) - Number(src.h || 80)));
      } else {
        copy.x = Math.max(0, Math.round(cw - Number(src.x || 0) - Number(src.w || 160)));
      }
      copy.zIndex = ++maxZ;
      if (copy.objectName) {
        let k = 2;
        let cand = `${copy.objectName}_mir`;
        while (usedObj.has(cand)) cand = `${copy.objectName}_mir${k++}`;
        usedObj.add(cand);
        copy.objectName = cand;
      }
      this.widgets.push(copy);
      newIds.push(copy.id);
    });

    this.selectedId = newIds[0];
    this.multiSelected = new Set(newIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已沿画布中轴${isV ? "垂直" : "水平"}镜像克隆 ${newIds.length} 个对称组件`, "ok");
    return { ok: true, createdCount: newIds.length, ids: newIds, axis: isV ? "v" : "h" };
  }

  /**
   * 借鉴图层显隐快速复位：一键恢复显示本页所有隐藏组件（visible === false，默认不强显弹窗以避免遮挡，单步撤销）
   */
  showAllHiddenWidgets(includeDialogs = false) {
    const hidden = (this.widgets || []).filter((w) =>
      w && w.visible === false && (includeDialogs || w.type !== "ctrl_dialog")
    );
    if (!hidden.length) {
      showToast("当前页无隐藏的常规组件", "info");
      return { ok: false, restoredCount: 0 };
    }
    this.snapshot(`恢复显示本页全部隐藏组件 (${hidden.length} 项)`);
    hidden.forEach((w) => { w.visible = true; });
    this.multiSelected = new Set(hidden.map((w) => w.id));
    this.selectedId = hidden[0].id;
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已恢复显示 ${hidden.length} 个隐藏组件`, "ok");
    return { ok: true, restoredCount: hidden.length, ids: hidden.map((w) => w.id) };
  }

  /**
   * 借鉴专业 UI 排版工具：将多选未锁定组件的宽/高一键统一为选区最大值 (max)、最小值 (min) 或平均值 (avg)（单步撤销）
   * @param {"max"|"min"|"avg"} mode
   * @param {"both"|"w"|"h"} axis
   */
  unifySelectionSize(mode = "max", axis = "both") {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) {
      showToast("请先选中至少 2 个未锁定组件再执行尺寸统一", "info");
      return { ok: false, count: 0 };
    }
    const ws = list.map((w) => Math.max(16, Number(w.w || 120)));
    const hs = list.map((w) => Math.max(16, Number(w.h || 60)));
    const calc = (arr) => {
      if (mode === "min") return Math.round(Math.min(...arr));
      if (mode === "avg") return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
      return Math.round(Math.max(...arr));
    };
    const targetW = calc(ws);
    const targetH = calc(hs);

    this.snapshot(`统一多选组件尺寸 (${mode}/${axis})`);
    list.forEach((w) => {
      if (axis === "both" || axis === "w") w.w = targetW;
      if (axis === "both" || axis === "h") w.h = targetH;
      this._patchWidgetGeomDom?.(w);
    });
    this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已统一 ${list.length} 个组件尺寸（${axis === "w" ? `宽 ${targetW}px` : axis === "h" ? `高 ${targetH}px` : `${targetW}×${targetH}px`}）`, "ok");
    return { ok: true, count: list.length, targetW, targetH, mode, axis };
  }

  /** 打开「多选组件尺寸一键统一」弹窗 */
  openUnifySizeModal() {
    const cnt = this.multiSelected?.size || 0;
    if (cnt < 2) { showToast("请先选中至少 2 个组件", "info"); return; }
    const old = document.getElementById("biUnifySizeModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biUnifySizeModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>多选组件尺寸统一 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${cnt} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="busClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>基准算法</label>
          <select id="busMode" class="input-sm">
            <option value="max" selected>取选区最大尺寸 (Max)</option>
            <option value="min">取选区最小尺寸 (Min)</option>
            <option value="avg">取选区平均尺寸 (Avg)</option>
          </select>
          <label>作用维度</label>
          <select id="busAxis" class="input-sm">
            <option value="both" selected>同时统一宽度与高度</option>
            <option value="w">仅统一宽度</option>
            <option value="h">仅统一高度</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="busCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="busRun">应用统一</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#busClose").onclick = close;
    mask.querySelector("#busCancel").onclick = close;
    mask.querySelector("#busRun").onclick = () => {
      this.unifySelectionSize(mask.querySelector("#busMode").value, mask.querySelector("#busAxis").value);
      close();
    };
  }

  /**
   * 借鉴工业监控大屏运维调优：一键批量调整全大屏或本页全部数据源组件的定时刷新周期 refreshSec（0 表示关闭自动轮询，单步撤销）
   */
  batchSetRefreshInterval(seconds = 30, scope = "all") {
    if (!this.dashboard?.config) return { ok: false, updatedCount: 0 };
    const sec = Math.max(0, Math.min(86400, Math.round(Number(seconds || 0))));
    const pageList = scope === "page"
      ? [this.pages?.[this.activePageIdx]].filter(Boolean)
      : (this.pages || []);
    const targets = [];
    pageList.forEach((pg) => {
      (pg?.widgets || []).forEach((w) => {
        if (!w) return;
        const hasDs = Boolean(w.dataset || w.datasetCode || w.dataConfig?.dataset || w.dataConfig?.datasetCode);
        if (hasDs) targets.push(w);
      });
    });
    if (!targets.length) {
      showToast("未找到已绑定数据源的组件", "info");
      return { ok: false, updatedCount: 0 };
    }
    this.snapshot(`批量调整刷新周期为 ${sec}s (${targets.length} 项)`);
    targets.forEach((w) => {
      w.refreshSec = sec;
      if (w.dataConfig && typeof w.dataConfig === "object") w.dataConfig.refreshSec = sec;
    });
    this.renderInspector?.();
    showToast(`已将 ${targets.length} 个数据源组件的刷新周期统一设为 ${sec === 0 ? "关闭自动刷新" : `${sec} 秒`}`, "ok");
    return { ok: true, updatedCount: targets.length, seconds: sec, scope };
  }

  /** 打开「全大屏 / 本页组件定时刷新周期批量调整」弹窗 */
  openBatchRefreshModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biBatchRefreshModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biBatchRefreshModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:370px;max-width:94vw;">
        <div class="modal-head">
          <h3>批量调整组件定时刷新周期</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bbrClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>刷新间隔</label>
          <select id="bbrSec" class="input-sm">
            <option value="0">关闭自动轮询 (0 秒)</option>
            <option value="5">5 秒 (高频实时)</option>
            <option value="10">10 秒</option>
            <option value="30" selected>30 秒 (标准推荐)</option>
            <option value="60">60 秒 (1 分钟)</option>
            <option value="300">300 秒 (5 分钟)</option>
          </select>
          <label>作用范围</label>
          <select id="bbrScope" class="input-sm">
            <option value="all" selected>全大屏所有子页</option>
            <option value="page">仅当前子页</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bbrCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bbrRun">批量应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bbrClose").onclick = close;
    mask.querySelector("#bbrCancel").onclick = close;
    mask.querySelector("#bbrRun").onclick = () => {
      this.batchSetRefreshInterval(Number(mask.querySelector("#bbrSec").value), mask.querySelector("#bbrScope").value);
      close();
    };
  }

  /**
   * 借鉴专业 BI 图表统一样式：一键批量设置选中图表或本页全部图表的渲染引擎 (echarts/canvas)、平滑曲线、数据标签与图例显隐（与 charts.js 原生打通，单步撤销）
   */
  batchSetChartVisualOptions(opts = {}, scope = "page") {
    const chartTypes = new Set(["line", "bar", "area", "combo", "pie", "radar", "scatter", "gauge", "funnel", "heatmap"]);
    let targets = [];
    if (scope === "selected") {
      const idSet = new Set();
      if (this.multiSelected && this.multiSelected.size) this.multiSelected.forEach((id) => idSet.add(id));
      else if (this.selectedId) idSet.add(this.selectedId);
      targets = (this.widgets || []).filter((w) => idSet.has(w.id) && !w.locked && chartTypes.has(w.type));
    } else {
      targets = (this.widgets || []).filter((w) => w && !w.locked && chartTypes.has(w.type));
    }
    if (!targets.length) {
      showToast("未找到可调整视觉开关的图表组件", "info");
      return { ok: false, updatedCount: 0 };
    }
    this.snapshot(`批量统一图表视觉开关 (${targets.length} 项)`);
    targets.forEach((w) => {
      w.style = { ...(w.style || {}) };
      if (opts.renderer && opts.renderer !== "keep") w.style.renderer = opts.renderer;
      if (opts.smooth !== undefined && opts.smooth !== "keep") w.style.smooth = Boolean(opts.smooth);
      if (opts.showValues !== undefined && opts.showValues !== "keep") w.style.showValues = Boolean(opts.showValues);
      if (opts.showLegend !== undefined && opts.showLegend !== "keep") w.style.showLegend = Boolean(opts.showLegend);
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已批量更新 ${targets.length} 个图表的视觉展示开关`, "ok");
    return { ok: true, updatedCount: targets.length };
  }

  /** 打开「选区 / 本页图表视觉开关一键统一」弹窗 */
  openBatchChartOptionsModal() {
    if (!this.dashboard) return;
    const hasSel = (this.multiSelected?.size || 0) > 0 || Boolean(this.selectedId);
    const old = document.getElementById("biBatchChartOptsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biBatchChartOptsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>图表视觉选项一键批量统一</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bbcoClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:80px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>作用范围</label>
          <select id="bbcoScope" class="input-sm">
            <option value="page" ${!hasSel ? "selected" : ""}>本页全部图表</option>
            <option value="selected" ${hasSel ? "selected" : ""}>仅当前选中图表</option>
          </select>
          <label>渲染引擎</label>
          <select id="bbcoRen" class="input-sm">
            <option value="keep" selected>保持原样</option>
            <option value="echarts">升级为 ECharts 引擎</option>
            <option value="canvas">轻量 Canvas 引擎</option>
          </select>
          <label>平滑曲线</label>
          <select id="bbcoSmooth" class="input-sm">
            <option value="keep">保持原样</option>
            <option value="1" selected>开启平滑曲线</option>
            <option value="0">折线直连 (非平滑)</option>
          </select>
          <label>数值标签</label>
          <select id="bbcoVals" class="input-sm">
            <option value="keep">保持原样</option>
            <option value="1" selected>显示数据数值标签</option>
            <option value="0">隐藏数值标签</option>
          </select>
          <label>图例显示</label>
          <select id="bbcoLeg" class="input-sm">
            <option value="keep">保持原样</option>
            <option value="1" selected>始终显示图例</option>
            <option value="0">隐藏图例</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bbcoCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bbcoRun">批量应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bbcoClose").onclick = close;
    mask.querySelector("#bbcoCancel").onclick = close;
    const parseTri = (v) => (v === "keep" ? "keep" : v === "1");
    mask.querySelector("#bbcoRun").onclick = () => {
      this.batchSetChartVisualOptions({
        renderer: mask.querySelector("#bbcoRen").value,
        smooth: parseTri(mask.querySelector("#bbcoSmooth").value),
        showValues: parseTri(mask.querySelector("#bbcoVals").value),
        showLegend: parseTri(mask.querySelector("#bbcoLeg").value),
      }, mask.querySelector("#bbcoScope").value);
      close();
    };
  }

  /**
   * 借鉴 Qt 工业客户端 F1 操作指南弹窗理念：扫描本页全部交互控件与信号-槽规则，一键生成默认隐藏的 ctrl_dialog 帮助弹窗
   * 及画布右上角「? 操作说明」触发按钮（自动绑定 onClick -> open_dialog 联动，单步撤销）
   */
  generateHelpOverlayDialog() {
    if (!this.dashboard?.config) return { ok: false, dialogId: null, buttonId: null };
    const cfg = this.dashboard.config;
    const cw = Math.max(480, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(300, Number(cfg.canvas?.height || cfg.height || 720));
    const curWidgets = this.widgets || [];
    const ctrlList = curWidgets.filter((w) =>
      w && String(w.type || "").startsWith("ctrl_") && w.type !== "ctrl_dialog" && !String(w.objectName || "").startsWith("btnHelp_")
    );
    const pgName = this.pages?.[this.activePageIdx]?.name || `第 ${(this.activePageIdx || 0) + 1} 页`;
    const guideLines = [`【${pgName} · 交互操作说明】`];
    if (ctrlList.length) {
      ctrlList.slice(0, 10).forEach((w, idx) => {
        const lbl = w.title || w.text || w.objectName || w.type;
        const bindInfo = w.style?.bindVar ? `（绑定变量：${w.style.bindVar}）` : "";
        guideLines.push(`${idx + 1}. ${lbl}${bindInfo}`);
      });
    } else {
      guideLines.push("1. 本页支持图表悬浮查看实时数值与点击下钻；", "2. 按 Esc 可关闭当前打开的弹窗面板。");
    }

    this.snapshot("生成本页交互操作指南弹窗与帮助按钮");
    const ts = Date.now().toString(36);
    let maxZ = Math.max(...curWidgets.map((x) => Number(x.zIndex || 1)), 1);
    const dlgId = `w_helpdlg_${ts}`;
    const txtId = `w_helptxt_${ts}`;
    const btnId = `w_helpbtn_${ts}`;
    const dlgW = Math.min(520, cw - 60);
    const dlgH = Math.min(340, ch - 80);

    const dlgWidget = {
      id: dlgId,
      type: "ctrl_dialog",
      title: `${pgName} · 操作说明`,
      objectName: `dlgHelp_${ts.slice(-4)}`,
      visible: false,
      x: Math.round((cw - dlgW) / 2),
      y: Math.round((ch - dlgH) / 2),
      w: dlgW,
      h: dlgH,
      zIndex: ++maxZ,
      style: { showFooter: true, okText: "我知道了", cancelText: "", closeOnMask: true },
    };
    const txtWidget = {
      id: txtId,
      type: "text",
      title: "操作指南正文",
      text: guideLines.join("\n"),
      objectName: `txtHelp_${ts.slice(-4)}`,
      parentId: dlgId,
      x: 16,
      y: 14,
      w: dlgW - 32,
      h: dlgH - 96,
      zIndex: ++maxZ,
      style: { fontSize: 13, lineHeight: 1.65, align: "left", color: "#334155" },
    };
    const btnWidget = {
      id: btnId,
      type: "ctrl_button",
      title: "? 操作说明",
      text: "? 操作说明",
      objectName: `btnHelp_${ts.slice(-4)}`,
      x: cw - 116,
      y: 12,
      w: 100,
      h: 32,
      zIndex: ++maxZ,
      style: { text: "? 操作说明", variant: "ghost", fontSize: 12 },
    };
    this.widgets.push(dlgWidget, txtWidget, btnWidget);
    cfg.interactions = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    cfg.interactions.push({
      id: `ix_help_${ts}`,
      sourceId: btnId,
      signal: "onClick",
      slot: "open_dialog",
      targetId: dlgId,
      params: {},
    });

    this.selectedId = btnId;
    this.multiSelected = new Set([btnId]);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已生成「${pgName}」操作指南弹窗与右上角「? 操作说明」触发按钮`, "ok");
    return { ok: true, dialogId: dlgId, buttonId: btnId, guideLineCount: guideLines.length };
  }

  /**
   * 借鉴工业大屏主从筛选高频配置：以主选组件作为主控源，自动批量向其余全部选中组件建立 Signal-Slot 级联联动（自动去重已有连线，单步撤销）
   */
  autoWireMasterDetail() {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id));
    if (list.length < 2) {
      showToast("请先选中 1 个主控源组件及至少 1 个目标组件再执行级联联动", "info");
      return { ok: false, addedCount: 0 };
    }
    const master = list.find((w) => w.id === this.selectedId) || list[0];
    const details = list.filter((w) => w.id !== master.id);
    const sigByType = (tp) => {
      if (tp === "ctrl_button" || tp === "ctrl_led") return "onClick";
      if (tp === "ctrl_switch" || tp === "ctrl_checkbox") return "onToggle";
      if (tp === "ctrl_tabs" || tp === "ctrl_tab_container") return "onTabChange";
      if (String(tp || "").startsWith("ctrl_")) return "onChange";
      if (tp === "table") return "onRowClick";
      return "onSeriesClick";
    };
    const sig = sigByType(master.type);
    const cfg = this.dashboard.config;
    const existing = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    const toAdd = [];
    const ts = Date.now().toString(36);

    details.forEach((tgt, idx) => {
      const dup = existing.some((ix) => ix && ix.sourceId === master.id && ix.targetId === tgt.id && ix.signal === sig);
      if (dup) return;
      toAdd.push({
        id: `ix_md_${ts}_${idx}_${Math.random().toString(36).slice(2, 4)}`,
        sourceId: master.id,
        signal: sig,
        slot: "refresh",
        targetId: tgt.id,
        params: { filterValue: "{{event.value}}" },
      });
    });

    if (!toAdd.length) {
      showToast("主选与目标组件间已存在同类型级联联动，无需重复创建", "info");
      return { ok: false, addedCount: 0 };
    }
    this.snapshot(`一键生成主从级联联动 (${toAdd.length} 条)`);
    cfg.interactions = [...existing, ...toAdd];
    this.renderInspector?.();
    showToast(`已建立 ${toAdd.length} 条主从级联联动（${master.title || master.id} → ${toAdd.length} 个目标）`, "ok");
    return { ok: true, addedCount: toAdd.length, masterId: master.id, signal: sig };
  }

  /**
   * 借鉴工程交付资产盘点：生成全大屏所有子页组件的 RFC 4180 UTF-8 BOM CSV 资产与绑定台账
   */
  buildWidgetsInventoryCsv() {
    const csvCell = (v) => {
      const s = String(v ?? "");
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = ["子页名称", "组件ID", "objectName", "组件类型", "标题", "X", "Y", "宽", "高", "数据源", "X字段", "Y字段", "绑定变量", "刷新周期(秒)"];
    const lines = [headers.map(csvCell).join(",")];
    let rowCount = 0;
    (this.pages || []).forEach((pg, pIdx) => {
      const pName = pg?.name || `子页 ${pIdx + 1}`;
      (pg?.widgets || []).forEach((w) => {
        if (!w) return;
        const ds = w.dataset || w.datasetCode || w.dataConfig?.dataset || w.dataConfig?.datasetCode || "";
        const xf = w.xField || w.dataConfig?.xField || "";
        const yf = w.yField || w.dataConfig?.yField || (Array.isArray(w.yFields) ? w.yFields.join("|") : "");
        const bv = w.style?.bindVar || w.bindVar || "";
        const ref = w.refreshSec ?? w.dataConfig?.refreshSec ?? 0;
        lines.push([
          pName, w.id || "", w.objectName || "", w.type || "", w.title || "",
          Math.round(Number(w.x || 0)), Math.round(Number(w.y || 0)),
          Math.round(Number(w.w || 0)), Math.round(Number(w.h || 0)),
          ds, xf, yf, bv, ref,
        ].map(csvCell).join(","));
        rowCount++;
      });
    });
    return { csv: "\uFEFF" + lines.join("\r\n"), rowCount };
  }

  /** 下载全大屏组件资产与绑定台账 CSV 文件 */
  exportWidgetsInventoryCsv() {
    if (!this.dashboard) return { ok: false, rowCount: 0 };
    const built = this.buildWidgetsInventoryCsv();
    if (!built.rowCount) {
      showToast("当前大屏暂无组件可导出台账", "info");
      return { ok: false, rowCount: 0 };
    }
    if (typeof Blob !== "undefined" && typeof URL !== "undefined" && typeof document !== "undefined") {
      const blob = new Blob([built.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `screen_${this.dashboard?.id || "inventory"}_widgets.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    showToast(`已导出全大屏组件资产台账 CSV（共 ${built.rowCount} 个组件）`, "ok");
    return { ok: true, rowCount: built.rowCount, csv: built.csv };
  }

  /**
   * 借鉴工业 SCADA / Qt 批量策略下发：为多选或同类组件批量同步/追加/覆盖/清空真实生效的 w.alertRules 告警阈值规则（单步撤销）
   * @param {object} opts { mode: 'from_primary'|'append'|'replace'|'clear', scope: 'selection'|'page_same_type'|'all_same_type', rule?: { field, op, value, level, label } }
   */
  batchApplyAlertRules(opts = {}) {
    if (!this.dashboard) return { ok: false, updatedCount: 0 };
    const mode = ["from_primary", "append", "replace", "clear"].includes(opts.mode) ? opts.mode : "append";
    const scope = ["selection", "page_same_type", "all_same_type"].includes(opts.scope) ? opts.scope : "selection";
    const allPages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const selIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const primary = (this.widgets || []).find((w) => w.id === this.selectedId)
      || (this.widgets || []).find((w) => selIds.includes(w.id))
      || null;

    let targets = [];
    if (scope === "selection") {
      targets = (this.widgets || []).filter((w) => selIds.includes(w.id));
    } else if (scope === "page_same_type") {
      if (!primary) {
        showToast("请先选中 1 个参考组件以匹配本页同类组件", "info");
        return { ok: false, updatedCount: 0 };
      }
      targets = (this.widgets || []).filter((w) => w.type === primary.type);
    } else {
      if (!primary) {
        showToast("请先选中 1 个参考组件以匹配全屏同类组件", "info");
        return { ok: false, updatedCount: 0 };
      }
      allPages.forEach((pg) => {
        (pg.widgets || []).forEach((w) => {
          if (w && w.type === primary.type) targets.push(w);
        });
      });
    }

    if (!targets.length) {
      showToast("请先选中至少 1 个组件再批量配置告警规则", "info");
      return { ok: false, updatedCount: 0 };
    }

    if (mode === "from_primary") {
      const srcRules = Array.isArray(primary?.alertRules) ? primary.alertRules : [];
      if (!primary || !srcRules.length) {
        showToast("主选组件当前尚未配置告警规则，无法作为母版同步", "warn");
        return { ok: false, updatedCount: 0 };
      }
      const others = targets.filter((w) => w.id !== primary.id);
      if (!others.length) {
        showToast("未找到除主选组件外的其他目标组件", "info");
        return { ok: false, updatedCount: 0 };
      }
      this.snapshot(`同步母版告警规则 (${others.length} 个组件)`);
      others.forEach((w) => {
        w.alertRules = srcRules.map((r) => ({
          field: r.field ?? (w.dataConfig?.valueField || w.dataConfig?.yField || ""),
          op: r.op || "gt",
          value: Number(r.value ?? r.threshold ?? 80),
          level: r.level === "warn" ? "warn" : "crit",
          label: String(r.label || "告警"),
        }));
      });
      this.renderAll ? this.renderAll() : this.renderCanvas?.();
      showToast(`已将主选组件的 ${srcRules.length} 条告警规则同步至 ${others.length} 个组件`, "ok");
      return { ok: true, mode, updatedCount: others.length, ruleCount: srcRules.length };
    }

    if (mode === "clear") {
      const withRules = targets.filter((w) => Array.isArray(w.alertRules) && w.alertRules.length > 0);
      if (!withRules.length) {
        showToast("目标组件当前均无告警规则需要清空", "info");
        return { ok: false, updatedCount: 0 };
      }
      this.snapshot(`批量清空告警规则 (${withRules.length} 个组件)`);
      withRules.forEach((w) => { w.alertRules = []; });
      this.renderAll ? this.renderAll() : this.renderCanvas?.();
      showToast(`已清空 ${withRules.length} 个组件的告警规则`, "ok");
      return { ok: true, mode, updatedCount: withRules.length, ruleCount: 0 };
    }

    const rIn = opts.rule || {};
    const numVal = Number(rIn.value);
    if (!Number.isFinite(numVal)) {
      showToast("请输入有效的数值告警阈值", "warn");
      return { ok: false, updatedCount: 0 };
    }
    const validOps = ["gt", "gte", "lt", "lte", "eq"];
    const op = validOps.includes(rIn.op) ? rIn.op : "gt";
    const level = rIn.level === "warn" ? "warn" : "crit";
    const label = String(rIn.label || (level === "warn" ? "预警" : "严重告警")).trim() || "告警";
    const explicitField = String(rIn.field || "").trim();

    this.snapshot(`批量${mode === "replace" ? "覆盖" : "追加"}告警阈值 (${targets.length} 个组件)`);
    let updatedCount = 0;
    targets.forEach((w) => {
      const dc = w.dataConfig || {};
      const field = explicitField || String(dc.valueField || dc.yField || w.yField || "").trim();
      const newRule = { field, op, value: numVal, level, label };
      if (mode === "replace") {
        w.alertRules = [newRule];
        updatedCount++;
      } else {
        if (!Array.isArray(w.alertRules)) w.alertRules = [];
        const dup = w.alertRules.some((r) =>
          String(r.field || "") === newRule.field &&
          (r.op || "gt") === newRule.op &&
          Number(r.value) === newRule.value &&
          (r.level || "crit") === newRule.level
        );
        if (!dup) {
          w.alertRules.push(newRule);
          updatedCount++;
        }
      }
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已为 ${updatedCount} 个组件${mode === "replace" ? "覆盖" : "追加"}告警阈值规则`, "ok");
    return { ok: true, mode, updatedCount, ruleCount: 1 };
  }

  /** 打开「多选 / 同类组件批量告警阈值下发」弹窗 */
  openBatchAlertRulesModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biBatchAlertModal");
    if (old) old.remove();
    const selCnt = this.multiSelected && this.multiSelected.size ? this.multiSelected.size : (this.selectedId ? 1 : 0);
    const primary = (this.widgets || []).find((w) => w.id === this.selectedId)
      || (selCnt ? (this.widgets || []).find((w) => this.multiSelected?.has(w.id)) : null);
    const primaryRulesCnt = Array.isArray(primary?.alertRules) ? primary.alertRules.length : 0;

    const mask = document.createElement("div");
    mask.id = "biBatchAlertModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:460px;max-width:94vw;">
        <div class="modal-head">
          <h3>批量同步与下发告警阈值</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="balClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>操作模式</span>
              <select id="balMode" class="input-sm">
                <option value="append">追加新阈值规则</option>
                <option value="replace">覆盖全部旧规则</option>
                <option value="from_primary" ${primaryRulesCnt ? "" : "disabled"}>以主选母版同步 (${primaryRulesCnt} 条)</option>
                <option value="clear">清空目标全部告警规则</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>作用范围</span>
              <select id="balScope" class="input-sm">
                <option value="selection">当前选中组件 (${selCnt})</option>
                <option value="page_same_type">本页全部同类组件</option>
                <option value="all_same_type">全大屏全部同类组件</option>
              </select>
            </label>
          </div>
          <div id="balRuleBox" style="display:grid;grid-template-columns:1.2fr 0.7fr 0.9fr;gap:6px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>监测字段</span>
              <input id="balField" class="input-sm mono" placeholder="留空自动继承各组件字段" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>条件</span>
              <select id="balOp" class="input-sm mono">
                <option value="gt">&gt;</option>
                <option value="gte">&gt;=</option>
                <option value="lt">&lt;</option>
                <option value="lte">&lt;=</option>
                <option value="eq">=</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>阈值</span>
              <input id="balVal" type="number" step="any" class="input-sm mono" value="80" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>级别</span>
              <select id="balLevel" class="input-sm">
                <option value="crit">严重 (crit)</option>
                <option value="warn">警告 (warn)</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;grid-column:span 2;">
              <span>告警标签</span>
              <input id="balLabel" class="input-sm" value="越限告警" />
            </label>
          </div>
          <div id="balDangerWarn" style="display:none;padding:6px 8px;border-radius:4px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;">
            清空操作将移除所选范围内组件的全部告警规则（执行后可 Ctrl+Z 撤销）。
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="balCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="balApply">应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    const modeSel = mask.querySelector("#balMode");
    const ruleBox = mask.querySelector("#balRuleBox");
    const dangerWarn = mask.querySelector("#balDangerWarn");
    const applyBtn = mask.querySelector("#balApply");
    const cancelBtn = mask.querySelector("#balCancel");
    const syncModeUi = () => {
      const m = modeSel.value;
      ruleBox.style.display = (m === "append" || m === "replace") ? "grid" : "none";
      dangerWarn.style.display = m === "clear" ? "block" : "none";
      applyBtn.textContent = m === "clear" ? "确认清空" : "应用";
      applyBtn.className = m === "clear" ? "btn btn-xs btn-danger" : "btn btn-xs btn-primary";
      if (m === "clear") cancelBtn.focus();
    };
    modeSel.onchange = syncModeUi;
    syncModeUi();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#balClose").onclick = close;
    cancelBtn.onclick = close;
    applyBtn.onclick = () => {
      const res = this.batchApplyAlertRules({
        mode: modeSel.value,
        scope: mask.querySelector("#balScope").value,
        rule: {
          field: mask.querySelector("#balField").value,
          op: mask.querySelector("#balOp").value,
          value: Number(mask.querySelector("#balVal").value),
          level: mask.querySelector("#balLevel").value,
          label: mask.querySelector("#balLabel").value,
        },
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt Designer Snap to Grid：一键将选中或本页未锁定组件的像素坐标（及可选宽高）规整对齐至标准网格步长（单步撤销）
   * @param {object} opts { gridSize?: number, scope?: 'selection'|'page', includeSize?: boolean }
   */
  snapWidgetsToGrid(opts = {}) {
    if (!this.dashboard) return { ok: false, snappedCount: 0, skippedLocked: 0 };
    const canvas = this.dashboard.config?.canvas || { width: 1280, height: 740, gridSize: 10 };
    const step = Math.max(2, Math.min(64, Math.round(Number(opts.gridSize || canvas.gridSize || 10))));
    const scope = opts.scope === "page" ? "page" : "selection";
    const includeSize = opts.includeSize !== false;
    const cw = Math.max(320, Number(canvas.width || 1280));
    const ch = Math.max(240, Number(canvas.height || 740));

    const selIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const candidates = scope === "page"
      ? (this.widgets || [])
      : (this.widgets || []).filter((w) => selIds.includes(w.id));
    if (!candidates.length) {
      showToast("请先选中组件或切换到「本页全部未锁定组件」", "info");
      return { ok: false, snappedCount: 0, skippedLocked: 0 };
    }

    const snap = (v) => Math.round(Number(v || 0) / step) * step;
    let skippedLocked = 0;
    const plan = [];
    candidates.forEach((w) => {
      if (w.locked) { skippedLocked++; return; }
      const minDim = Math.max(24, step);
      let nw = includeSize ? Math.max(minDim, snap(w.w)) : Number(w.w || minDim);
      let nh = includeSize ? Math.max(minDim, snap(w.h)) : Number(w.h || minDim);
      let nx = Math.max(0, snap(w.x));
      let ny = Math.max(0, snap(w.y));
      if (!w.parentId) {
        nw = Math.min(nw, cw);
        nh = Math.min(nh, ch);
        nx = Math.min(nx, Math.max(0, cw - nw));
        ny = Math.min(ny, Math.max(0, ch - nh));
      }
      if (nx !== Number(w.x) || ny !== Number(w.y) || nw !== Number(w.w) || nh !== Number(w.h)) {
        plan.push({ w, nx, ny, nw, nh });
      }
    });
    if (!plan.length) {
      showToast(`目标组件均已精准对齐 ${step}px 网格`, "info");
      return { ok: true, snappedCount: 0, skippedLocked, gridSize: step };
    }

    this.snapshot(`网格吸附规整 (${step}px · ${plan.length} 个组件)`);
    plan.forEach(({ w, nx, ny, nw, nh }) => {
      w.x = nx;
      w.y = ny;
      w.w = nw;
      w.h = nh;
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已按 ${step}px 网格规整 ${plan.length} 个组件${skippedLocked ? `（跳过 ${skippedLocked} 个锁定项）` : ""}`, "ok");
    return { ok: true, snappedCount: plan.length, skippedLocked, gridSize: step };
  }

  /** 打开「一键网格吸附像素规整」弹窗 */
  openSnapGridModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biSnapGridModal");
    if (old) old.remove();
    const defStep = Number(this.dashboard.config?.canvas?.gridSize || 10);
    const selCnt = this.multiSelected && this.multiSelected.size ? this.multiSelected.size : (this.selectedId ? 1 : 0);
    const mask = document.createElement("div");
    mask.id = "biSnapGridModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>一键网格吸附规整 (Snap to Grid)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bsgClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>网格步长</span>
            <select id="bsgStep" class="input-sm mono">
              ${[4, 8, 10, 16, 20].map((v) => `<option value="${v}" ${v === defStep ? "selected" : ""}>${v} px</option>`).join("")}
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>作用范围</span>
            <select id="bsgScope" class="input-sm">
              <option value="selection" ${selCnt ? "selected" : ""}>当前选中组件 (${selCnt})</option>
              <option value="page" ${!selCnt ? "selected" : ""}>本页全部未锁定组件</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>规整维度</span>
            <select id="bsgDim" class="input-sm">
              <option value="xywh">坐标与尺寸全部规整 (X/Y/W/H)</option>
              <option value="xy">仅规整位置坐标 (X/Y)</option>
            </select>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bsgCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bsgRun">立即吸附</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bsgClose").onclick = close;
    mask.querySelector("#bsgCancel").onclick = close;
    mask.querySelector("#bsgRun").onclick = () => {
      const res = this.snapWidgetsToGrid({
        gridSize: Number(mask.querySelector("#bsgStep").value || 10),
        scope: mask.querySelector("#bsgScope").value,
        includeSize: mask.querySelector("#bsgDim").value !== "xy",
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt / CAD / Visio「选择相似对象 (Select Similar)」：按组件类型、绑定数据集、告警状态、联动关系或锁定状态一键批量多选本页组件
   * @param {"same_type"|"same_dataset"|"has_alerts"|"has_interactions"|"unbound_data"|"unlocked_all"} criteria
   */
  selectSimilarWidgets(criteria = "same_type") {
    if (!this.dashboard) return { ok: false, count: 0, ids: [] };
    const widgets = this.widgets || [];
    if (!widgets.length) {
      showToast("当前子页暂无组件", "info");
      return { ok: false, count: 0, ids: [] };
    }
    const primary = widgets.find((w) => w.id === this.selectedId)
      || (this.multiSelected && this.multiSelected.size ? widgets.find((w) => this.multiSelected.has(w.id)) : null);
    const getDs = (w) => String(w?.dataset || w?.datasetCode || w?.dataConfig?.dataset || w?.dataConfig?.datasetCode || "").trim();
    const dataTypes = new Set(["line", "bar", "pie", "area", "scatter", "radar", "gauge", "kpi", "table", "funnel", "heatmap", "treemap", "map", "sankey"]);
    const interactions = Array.isArray(this.dashboard.config?.interactions) ? this.dashboard.config.interactions : [];
    const linkedIds = new Set();
    interactions.forEach((ix) => {
      if (ix?.sourceId) linkedIds.add(ix.sourceId);
      if (ix?.targetId) linkedIds.add(ix.targetId);
    });

    let matched = [];
    if (criteria === "same_type") {
      if (!primary) {
        showToast("请先选中 1 个参考组件以按同类型筛选", "info");
        return { ok: false, count: 0, ids: [] };
      }
      matched = widgets.filter((w) => w.type === primary.type && !w.hidden);
    } else if (criteria === "same_dataset") {
      const ds = getDs(primary);
      if (!primary || !ds) {
        showToast("请先选中 1 个已绑定数据集的参考组件", "info");
        return { ok: false, count: 0, ids: [] };
      }
      matched = widgets.filter((w) => getDs(w) === ds && !w.hidden);
    } else if (criteria === "has_alerts") {
      matched = widgets.filter((w) => Array.isArray(w.alertRules) && w.alertRules.length > 0 && !w.hidden);
    } else if (criteria === "has_interactions") {
      matched = widgets.filter((w) => linkedIds.has(w.id) && !w.hidden);
    } else if (criteria === "unbound_data") {
      matched = widgets.filter((w) => dataTypes.has(w.type) && !getDs(w) && !w.hidden);
    } else if (criteria === "unlocked_all") {
      matched = widgets.filter((w) => !w.locked && !w.hidden);
    } else {
      matched = primary ? widgets.filter((w) => w.type === primary.type && !w.hidden) : [];
    }

    if (!matched.length) {
      showToast("当前子页未找到符合条件的相似组件", "info");
      return { ok: false, count: 0, ids: [] };
    }
    const ids = matched.map((w) => w.id);
    this.selectedId = (primary && ids.includes(primary.id)) ? primary.id : ids[0];
    this.multiSelected = new Set(ids);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已选中 ${ids.length} 个匹配组件`, "ok");
    return { ok: true, count: ids.length, ids, criteria };
  }

  /** 打开「按特征批量选择相似组件」弹窗 */
  openSelectSimilarModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biSelectSimilarModal");
    if (old) old.remove();
    const primary = (this.widgets || []).find((w) => w.id === this.selectedId);
    const pType = primary?.type || "未选中";
    const pDs = String(primary?.dataset || primary?.datasetCode || primary?.dataConfig?.dataset || primary?.dataConfig?.datasetCode || "").trim();
    const mask = document.createElement("div");
    mask.id = "biSelectSimilarModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:410px;max-width:94vw;">
        <div class="modal-head">
          <h3>选择相似组件 (Select Similar)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bssClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>匹配维度</span>
            <select id="bssCriteria" class="input-sm">
              <option value="same_type">同组件类型 (${esc(pType)})</option>
              <option value="same_dataset">同绑定数据集 (${esc(pDs || "需先选中数据组件")})</option>
              <option value="has_alerts">全部已配置告警规则的组件</option>
              <option value="has_interactions">全部参与交互联动的组件</option>
              <option value="unbound_data">全部尚未绑定数据源的图表 / 卡片</option>
              <option value="unlocked_all">本页全部未锁定组件</option>
            </select>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bssCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bssRun">批量选中</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bssClose").onclick = close;
    mask.querySelector("#bssCancel").onclick = close;
    mask.querySelector("#bssRun").onclick = () => {
      const res = this.selectSimilarWidgets(mask.querySelector("#bssCriteria").value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt Designer「封装为 QGroupBox 分组面板」：按多选顶层组件的最小外接包围盒自动创建 ctrl_group_box 容器，
   * 并将全部选中组件无损迁入作为子组件（精确换算相对坐标 x/y 并写入 parentId，单步撤销）
   * @param {object} opts { title?: string, pad?: number, collapsible?: boolean }
   */
  wrapSelectionAsGroupBox(opts = {}) {
    if (!this.dashboard) return { ok: false };
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const selected = (this.widgets || []).filter((w) => rawIds.includes(w.id) && !w.parentId && !w.locked);
    if (!selected.length) {
      showToast("请先选中至少 1 个顶层未锁定组件再封装为分组面板", "info");
      return { ok: false };
    }
    const pad = Math.max(8, Math.min(40, Math.round(Number(opts.pad ?? 14))));
    const topBar = 34;
    const title = String(opts.title || "功能分区面板").trim() || "功能分区面板";
    const collapsible = opts.collapsible !== false;

    const minX = Math.min(...selected.map((w) => Number(w.x || 0)));
    const minY = Math.min(...selected.map((w) => Number(w.y || 0)));
    const maxX = Math.max(...selected.map((w) => Number(w.x || 0) + Number(w.w || 120)));
    const maxY = Math.max(...selected.map((w) => Number(w.y || 0) + Number(w.h || 60)));

    const boxX = Math.max(0, Math.round(minX - pad));
    const boxY = Math.max(0, Math.round(minY - topBar));
    const boxW = Math.max(160, Math.round((maxX - minX) + pad * 2));
    const boxH = Math.max(100, Math.round((maxY - minY) + topBar + pad));
    const baseZ = Math.max(1, Math.min(...selected.map((w) => Number(w.zIndex || 1))));

    const ts = Date.now().toString(36);
    const boxId = `w_grpbox_${ts}`;
    const defBoxStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_group_box") || {}) : {};
    const groupBox = {
      id: boxId,
      type: "ctrl_group_box",
      title,
      objectName: `grpBox_${ts.slice(-4)}`,
      x: boxX,
      y: boxY,
      w: boxW,
      h: boxH,
      zIndex: baseZ,
      style: { ...defBoxStyle, collapsible },
    };

    this.snapshot(`封装 ${selected.length} 个组件为分组面板「${title}」`);
    this.widgets.push(groupBox);
    selected.forEach((w, idx) => {
      w.parentId = boxId;
      w.x = Math.max(4, Math.round(Number(w.x || 0) - boxX));
      w.y = Math.max(topBar - 4, Math.round(Number(w.y || 0) - boxY));
      w.zIndex = Math.max(baseZ + 1 + idx, Number(w.zIndex || baseZ + 1));
    });
    this.selectedId = boxId;
    this.multiSelected = new Set([boxId]);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${selected.length} 个组件封装为分组面板「${title}」`, "ok");
    return { ok: true, groupBoxId: boxId, childCount: selected.length };
  }

  /** 打开「封装为 QGroupBox 分组面板」弹窗 */
  openWrapGroupBoxModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biWrapGroupBoxModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biWrapGroupBoxModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>封装为 QGroupBox 分组面板</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bwgClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>分组面板标题</span>
            <input id="bwgTitle" class="input-sm" value="功能分区面板" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>内边距</span>
              <select id="bwgPad" class="input-sm mono">
                <option value="10">10 px</option>
                <option value="14" selected>14 px</option>
                <option value="20">20 px</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>支持折叠</span>
              <select id="bwgCollapse" class="input-sm">
                <option value="yes" selected>允许运行态折叠</option>
                <option value="no">固定展开</option>
              </select>
            </label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bwgCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bwgRun">封装分组</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bwgClose").onclick = close;
    mask.querySelector("#bwgCancel").onclick = close;
    mask.querySelector("#bwgRun").onclick = () => {
      const res = this.wrapSelectionAsGroupBox({
        title: mask.querySelector("#bwgTitle").value,
        pad: Number(mask.querySelector("#bwgPad").value || 14),
        collapsible: mask.querySelector("#bwgCollapse").value !== "no",
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt Designer「打散/解包容器 (Break Layout / Unwrap Container)」：
   * 将选中容器（ctrl_group_box / ctrl_tab_container / ctrl_dialog / ctrl_panel / ctrl_layout_box）内的子组件
   * 无损还原绝对画布坐标并释放到父级/顶层，随后移除容器外壳（单步撤销）
   */
  unwrapSelectedContainer() {
    if (!this.dashboard) return { ok: false, releasedCount: 0 };
    const containerTypes = new Set(["ctrl_group_box", "ctrl_tab_container", "ctrl_dialog", "ctrl_panel", "ctrl_layout_box", "ctrl_splitter"]);
    const target = (this.widgets || []).find((w) => w.id === this.selectedId && containerTypes.has(w.type));
    if (!target) {
      showToast("请先选中 1 个容器组件（分组面板 / 多页签 / 弹窗 / 布局盒）再执行解包", "info");
      return { ok: false, releasedCount: 0 };
    }
    if (target.locked) {
      showToast("当前容器已锁定，请先解锁后再解包", "warn");
      return { ok: false, releasedCount: 0 };
    }
    const children = (this.widgets || []).filter((w) => w && w.parentId === target.id);
    const parentOfBox = target.parentId || "";
    const parentTabOfBox = target.parentTab;
    const bx = Number(target.x || 0);
    const by = Number(target.y || 0);
    const cw = Math.max(320, Number(this.dashboard.config?.canvas?.width || 1280));
    const ch = Math.max(240, Number(this.dashboard.config?.canvas?.height || 740));

    this.snapshot(`解包容器「${target.title || target.id}」释放 ${children.length} 个子组件`);
    const releasedIds = [];
    children.forEach((c) => {
      let nx = Math.round(bx + Number(c.x || 0));
      let ny = Math.round(by + Number(c.y || 0));
      if (!parentOfBox) {
        nx = Math.max(0, Math.min(nx, Math.max(0, cw - Number(c.w || 40))));
        ny = Math.max(0, Math.min(ny, Math.max(0, ch - Number(c.h || 30))));
      }
      c.x = nx;
      c.y = ny;
      if (parentOfBox) c.parentId = parentOfBox;
      else delete c.parentId;
      if (parentTabOfBox !== undefined) c.parentTab = parentTabOfBox;
      else delete c.parentTab;
      releasedIds.push(c.id);
    });
    const idx = this.widgets.findIndex((w) => w.id === target.id);
    if (idx >= 0) this.widgets.splice(idx, 1);

    // 清理指向被移除容器外壳的孤立交互（保留子组件自身全部交互）
    if (Array.isArray(this.dashboard.config?.interactions)) {
      this.dashboard.config.interactions = this.dashboard.config.interactions.filter(
        (ix) => ix && ix.sourceId !== target.id && ix.targetId !== target.id
      );
    }

    this.selectedId = releasedIds[0] || null;
    this.multiSelected = new Set(releasedIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已解包容器「${target.title || target.id}」，释放 ${releasedIds.length} 个组件至上层`, "ok");
    return { ok: true, releasedCount: releasedIds.length, releasedIds };
  }

  /**
   * 借鉴 BI / SCADA 筛选工具栏标准能力：一键生成「↺ 重置筛选」按钮并自动连线复位本页全部筛选变量（reset_vars + set_var 默认值）
   * 且联动刷新本页全部数据图表与表格（refresh_widget），单步撤销
   */
  generateResetFiltersButton() {
    if (!this.dashboard) return { ok: false };
    const widgets = this.widgets || [];
    const dataTypes = new Set(["line", "bar", "pie", "area", "scatter", "radar", "gauge", "kpi", "table", "funnel", "heatmap", "treemap", "map", "sankey"]);
    const filterCtrls = widgets.filter((w) => {
      if (!w || !String(w.type || "").startsWith("ctrl_")) return false;
      const bv = String(w.style?.bindVar || w.bindVar || "").trim();
      return Boolean(bv);
    });
    const dataWidgets = widgets.filter((w) => w && dataTypes.has(w.type));

    const canvas = this.dashboard.config?.canvas || { width: 1280, height: 740 };
    const cw = Math.max(480, Number(canvas.width || 1280));
    const btnW = 112;
    const btnH = 34;
    let bx = cw - btnW - 20;
    let by = 16;
    if (filterCtrls.length) {
      const topRow = filterCtrls.filter((w) => !w.parentId);
      if (topRow.length) {
        const rightEdge = Math.max(...topRow.map((w) => Number(w.x || 0) + Number(w.w || 120)));
        const minY = Math.min(...topRow.map((w) => Number(w.y || 16)));
        if (rightEdge + 12 + btnW <= cw - 8) {
          bx = Math.round(rightEdge + 12);
          by = Math.round(minY);
        }
      }
    }

    const ts = Date.now().toString(36);
    const btnId = `w_btn_reset_${ts}`;
    let maxZ = Math.max(...widgets.map((w) => Number(w.zIndex || 1)), 1);
    const defBtnStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_button") || {}) : {};
    const btn = {
      id: btnId,
      type: "ctrl_button",
      title: "↺ 重置筛选",
      objectName: `btnResetFilters_${ts.slice(-4)}`,
      x: bx,
      y: by,
      w: btnW,
      h: btnH,
      zIndex: ++maxZ,
      style: { ...defBtnStyle, label: "↺ 重置筛选", variant: "secondary" },
    };

    this.snapshot("一键生成「重置筛选」按钮与自动联动");
    this.widgets.push(btn);
    if (!Array.isArray(this.dashboard.config.interactions)) this.dashboard.config.interactions = [];
    const ixList = this.dashboard.config.interactions;
    let wireCount = 0;

    // 1) 重置内存变量（优先使用真实运行时支持的 reset_vars，再针对显式 defaultValue 补写 set_var）
    ixList.push({
      id: `ix_rst_vars_${ts}`,
      sourceId: btnId,
      signal: "onClick",
      slot: "reset_vars",
      targetId: "",
      params: {},
    });
    wireCount++;

    const seenVars = new Set();
    filterCtrls.forEach((fc, idx) => {
      const vn = String(fc.style?.bindVar || fc.bindVar || "").trim();
      if (!vn || seenVars.has(vn)) return;
      seenVars.add(vn);
      const defV = fc.style?.defaultValue;
      if (defV !== undefined && defV !== "") {
        ixList.push({
          id: `ix_rst_v_${ts}_${idx}`,
          sourceId: btnId,
          signal: "onClick",
          slot: "set_var",
          targetId: "",
          params: { varName: vn, value: defV },
        });
        wireCount++;
      }
    });

    // 2) 刷新本页全部数据图表与表格
    dataWidgets.forEach((dw, idx) => {
      ixList.push({
        id: `ix_rst_rf_${ts}_${idx}`,
        sourceId: btnId,
        signal: "onClick",
        slot: "refresh_widget",
        targetId: dw.id,
        params: {},
      });
      wireCount++;
    });

    this.selectedId = btnId;
    this.multiSelected = new Set([btnId]);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已生成「↺ 重置筛选」按钮，自动连线 ${seenVars.size} 个筛选变量与 ${dataWidgets.length} 个数据组件`, "ok");
    return { ok: true, buttonId: btnId, varCount: seenVars.size, refreshCount: dataWidgets.length, wireCount };
  }

  /**
   * 借鉴 Qt QTabWidget 页面整理器：按指定顺序批量重排与重命名多子页，
   * 自动同步修正 activePageIdx 与跨页 switch_page 交互中的目标页索引和页名（单步撤销）
   * @param {Array<{oldIdx:number, name:string}>} entries
   */
  applyPageOrganizer(entries = []) {
    if (!this.dashboard) return { ok: false, pageCount: 0 };
    const pages = this.pages && this.pages.length ? this.pages : [];
    if (!pages.length || !Array.isArray(entries) || entries.length !== pages.length) {
      showToast("子页整理参数无效，请重试", "warn");
      return { ok: false, pageCount: pages.length };
    }
    const oldToNew = new Map();
    const nextPages = [];
    for (let newIdx = 0; newIdx < entries.length; newIdx++) {
      const e = entries[newIdx];
      const oi = Number(e?.oldIdx);
      if (!Number.isInteger(oi) || oi < 0 || oi >= pages.length || oldToNew.has(oi)) {
        showToast("子页索引映射异常，操作已取消", "warn");
        return { ok: false, pageCount: pages.length };
      }
      oldToNew.set(oi, newIdx);
      const pg = pages[oi];
      const nextName = String(e?.name || pg.name || `子页 ${newIdx + 1}`).trim() || `子页 ${newIdx + 1}`;
      nextPages.push({ ...pg, name: nextName });
    }

    this.snapshot(`批量整理 ${nextPages.length} 个子页顺序与名称`);
    this.dashboard.config.pages = nextPages;
    const prevActive = Number(this.activePageIdx || 0);
    const nextActive = oldToNew.has(prevActive) ? oldToNew.get(prevActive) : 0;
    this.activePageIdx = nextActive;

    // 同步修正跨页 switch_page 交互的目标页索引与名称
    let fixedIx = 0;
    const ixList = Array.isArray(this.dashboard.config?.interactions) ? this.dashboard.config.interactions : [];
    ixList.forEach((ix) => {
      if (!ix || ix.slot !== "switch_page" || !ix.params) return;
      const pIdx = Number(ix.params.pageIndex);
      if (Number.isInteger(pIdx) && oldToNew.has(pIdx)) {
        const mapped = oldToNew.get(pIdx);
        ix.params.pageIndex = mapped;
        if (ix.params.pageName !== undefined) ix.params.pageName = nextPages[mapped].name;
        fixedIx++;
      }
    });

    this.renderPageTabs?.();
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    showToast(`已更新 ${nextPages.length} 个子页顺序与名称${fixedIx ? `（同步校正 ${fixedIx} 条跨页跳转）` : ""}`, "ok");
    return { ok: true, pageCount: nextPages.length, activePageIdx: nextActive, fixedInteractions: fixedIx };
  }

  /** 打开「多子页批量排序与重命名整理器」弹窗 */
  openPageOrganizerModal() {
    if (!this.dashboard) return;
    const pages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const old = document.getElementById("biPageOrganizerModal");
    if (old) old.remove();
    const draft = pages.map((pg, idx) => ({
      oldIdx: idx,
      name: String(pg.name || `子页 ${idx + 1}`),
      wCount: Array.isArray(pg.widgets) ? pg.widgets.length : 0,
    }));

    const mask = document.createElement("div");
    mask.id = "biPageOrganizerModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:520px;max-width:95vw;">
        <div class="modal-head">
          <h3>多子页排序与批量整理 (${draft.length} 页)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bpoClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="bpoAddNum">统一加序号 (01 )</button>
            <button type="button" class="btn btn-xs" id="bpoStripNum">去除序号前缀</button>
          </div>
          <div style="max-height:280px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;">
            <table class="data-table" style="width:100%;border-collapse:collapse;">
              <thead>
                <tr>
                  <th style="width:44px;text-align:center;">序</th>
                  <th>子页名称</th>
                  <th style="width:66px;text-align:center;">组件数</th>
                  <th style="width:84px;text-align:center;">调序</th>
                </tr>
              </thead>
              <tbody id="bpoBody"></tbody>
            </table>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bpoCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bpoApply">应用整理</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const tbody = mask.querySelector("#bpoBody");
    const renderRows = () => {
      tbody.innerHTML = draft.map((d, i) => `
        <tr>
          <td class="mono" style="text-align:center;">${i + 1}</td>
          <td style="padding:0;"><input data-bpo-name="${i}" class="input-sm" style="border:none;border-radius:0;background:transparent;" value="${esc(d.name)}" /></td>
          <td class="mono" style="text-align:center;">${d.wCount}</td>
          <td style="text-align:center;">
            <button type="button" class="btn btn-xs btn-ghost" data-bpo-up="${i}" ${i === 0 ? "disabled" : ""}>↑</button>
            <button type="button" class="btn btn-xs btn-ghost" data-bpo-dn="${i}" ${i === draft.length - 1 ? "disabled" : ""}>↓</button>
          </td>
        </tr>`).join("");
      tbody.querySelectorAll("[data-bpo-name]").forEach((inp) => {
        inp.oninput = () => { draft[Number(inp.dataset.bpoName)].name = inp.value; };
      });
      tbody.querySelectorAll("[data-bpo-up]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.bpoUp);
          if (i > 0) { [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]]; renderRows(); }
        };
      });
      tbody.querySelectorAll("[data-bpo-dn]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.bpoDn);
          if (i < draft.length - 1) { [draft[i + 1], draft[i]] = [draft[i], draft[i + 1]]; renderRows(); }
        };
      });
    };
    renderRows();
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bpoClose").onclick = close;
    mask.querySelector("#bpoCancel").onclick = close;
    mask.querySelector("#bpoAddNum").onclick = () => {
      draft.forEach((d, i) => {
        const clean = d.name.replace(/^\s*\d{1,2}[\s._\-、]+/, "").trim();
        d.name = `${String(i + 1).padStart(2, "0")} ${clean || `子页${i + 1}`}`;
      });
      renderRows();
    };
    mask.querySelector("#bpoStripNum").onclick = () => {
      draft.forEach((d) => { d.name = d.name.replace(/^\s*\d{1,2}[\s._\-、]+/, "").trim() || d.name; });
      renderRows();
    };
    mask.querySelector("#bpoApply").onclick = () => {
      const res = this.applyPageOrganizer(draft.map((d) => ({ oldIdx: d.oldIdx, name: d.name })));
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 SCADA / BI 批量格式统配：一键批量设置多选或同类数值组件的 unit / decimals / prefix / suffix
   * （直接驱动 charts.js KPI/仪表盘/数码管/进度环真实渲染，支持单步撤销）
   * @param {object} opts { scope?: 'selection'|'page_same_type'|'all_same_type', unit?: string, decimals?: number|string, prefix?: string, suffix?: string }
   */
  batchSetNumericUnitFormat(opts = {}) {
    if (!this.dashboard) return { ok: false, updatedCount: 0 };
    const scope = ["selection", "page_same_type", "all_same_type"].includes(opts.scope) ? opts.scope : "selection";
    const allPages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const selIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const primary = (this.widgets || []).find((w) => w.id === this.selectedId)
      || (this.widgets || []).find((w) => selIds.includes(w.id))
      || null;

    let targets = [];
    if (scope === "selection") {
      targets = (this.widgets || []).filter((w) => selIds.includes(w.id));
    } else if (scope === "page_same_type") {
      if (!primary) { showToast("请先选中 1 个参考组件", "info"); return { ok: false, updatedCount: 0 }; }
      targets = (this.widgets || []).filter((w) => w.type === primary.type);
    } else {
      if (!primary) { showToast("请先选中 1 个参考组件", "info"); return { ok: false, updatedCount: 0 }; }
      allPages.forEach((pg) => (pg.widgets || []).forEach((w) => { if (w && w.type === primary.type) targets.push(w); }));
    }
    if (!targets.length) {
      showToast("请先选中至少 1 个组件再批量设置单位与小数精度", "info");
      return { ok: false, updatedCount: 0 };
    }

    const KEEP = "__keep__";
    const setUnit = opts.unit !== undefined && opts.unit !== KEEP;
    const setDec = opts.decimals !== undefined && opts.decimals !== "" && opts.decimals !== KEEP;
    const setPre = opts.prefix !== undefined && opts.prefix !== KEEP;
    const setSuf = opts.suffix !== undefined && opts.suffix !== KEEP;
    if (!setUnit && !setDec && !setPre && !setSuf) {
      showToast("未指定任何需要修改的单位或精度项", "info");
      return { ok: false, updatedCount: 0 };
    }

    const decNum = setDec ? Math.max(0, Math.min(4, Math.round(Number(opts.decimals)))) : null;
    this.snapshot(`批量统一单位与小数精度 (${targets.length} 个组件)`);
    targets.forEach((w) => {
      w.style = w.style || {};
      if (setUnit) w.style.unit = String(opts.unit);
      if (setDec && Number.isFinite(decNum)) w.style.decimals = decNum;
      if (setPre) w.style.prefix = String(opts.prefix);
      if (setSuf) w.style.suffix = String(opts.suffix);
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已为 ${targets.length} 个组件统一数值单位与小数格式`, "ok");
    return { ok: true, updatedCount: targets.length };
  }

  /** 打开「批量统一数值单位、前后缀与小数精度」弹窗 */
  openBatchUnitFormatModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biBatchUnitFmtModal");
    if (old) old.remove();
    const selCnt = this.multiSelected && this.multiSelected.size ? this.multiSelected.size : (this.selectedId ? 1 : 0);
    const mask = document.createElement("div");
    mask.id = "biBatchUnitFmtModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>批量统一数值单位与小数精度</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bbufClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>作用范围</span>
            <select id="bbufScope" class="input-sm">
              <option value="selection">当前选中组件 (${selCnt})</option>
              <option value="page_same_type">本页全部同类组件</option>
              <option value="all_same_type">全大屏全部同类组件</option>
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>单位预设</span>
              <select id="bbufUnitPreset" class="input-sm">
                <option value="__keep__" selected>保持原单位不变</option>
                <option value="%">%</option>
                <option value="MW">MW</option>
                <option value="kW">kW</option>
                <option value="MWh">MWh</option>
                <option value="kV">kV</option>
                <option value="Hz">Hz</option>
                <option value="℃">℃</option>
                <option value="万元">万元</option>
                <option value="元">元</option>
                <option value="">清空单位</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>小数位数</span>
              <select id="bbufDec" class="input-sm mono">
                <option value="__keep__" selected>保持不变</option>
                <option value="0">0 位（整数）</option>
                <option value="1">1 位小数</option>
                <option value="2">2 位小数</option>
                <option value="3">3 位小数</option>
              </select>
            </label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>数值前缀（留空不改）</span>
              <input id="bbufPrefix" class="input-sm mono" placeholder="如 ¥ / +" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>自定义单位覆盖（选填）</span>
              <input id="bbufCustomUnit" class="input-sm mono" placeholder="覆盖上方单位预设" />
            </label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bbufCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bbufRun">批量应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bbufClose").onclick = close;
    mask.querySelector("#bbufCancel").onclick = close;
    mask.querySelector("#bbufRun").onclick = () => {
      const customU = mask.querySelector("#bbufCustomUnit").value.trim();
      const unitVal = customU ? customU : mask.querySelector("#bbufUnitPreset").value;
      const preVal = mask.querySelector("#bbufPrefix").value;
      const res = this.batchSetNumericUnitFormat({
        scope: mask.querySelector("#bbufScope").value,
        unit: unitVal,
        decimals: mask.querySelector("#bbufDec").value,
        prefix: preVal ? preVal : "__keep__",
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 SCADA / 指挥大屏标准抬头：一键在画布顶部生成成组主标题横幅（底座 shape + 主副标题 text + 右侧实时时钟 clock，单步撤销）
   * @param {object} opts { title?, subtitle?, stylePreset?: 'tech_center'|'clean_left'|'dark_cmd', height?: number }
   */
  generateHeaderBanner(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdIds: [] };
    const cfg = this.dashboard.config;
    const cw = Math.max(480, Number(cfg.canvas?.width || cfg.width || 1280));
    const h = Math.max(44, Math.min(96, Math.round(Number(opts.height || 60))));
    const preset = ["tech_center", "clean_left", "dark_cmd"].includes(opts.stylePreset) ? opts.stylePreset : "tech_center";
    const title = String(opts.title || this.dashboard.name || "综合运行监控指挥大屏").trim() || "综合运行监控指挥大屏";
    const subtitle = String(opts.subtitle ?? "实时监测 · 智能分析 · 调度决策").trim();

    const themes = {
      tech_center: { bg: "#EFF6FF", borderColor: "#93C5FD", titleColor: "#1E3A8A", subColor: "#3B82F6", clkColor: "#1D4ED8", align: "center" },
      clean_left: { bg: "#F8FAFC", borderColor: "#CBD5E1", titleColor: "#0F172A", subColor: "#64748B", clkColor: "#334155", align: "left" },
      dark_cmd: { bg: "#0F172A", borderColor: "#1E40AF", titleColor: "#F8FAFC", subColor: "#93C5FD", clkColor: "#38BDF8", align: "center" },
    };
    const th = themes[preset];
    const ts = Date.now().toString(36);
    const grpId = `grp_hdr_${ts}`;
    let maxZ = Math.max(...(this.widgets || []).map((w) => Number(w.zIndex || 1)), 1);

    const bgId = `w_hdr_bg_${ts}`;
    const titleId = `w_hdr_title_${ts}`;
    const subId = `w_hdr_sub_${ts}`;
    const clkId = `w_hdr_clk_${ts}`;

    const created = [
      {
        id: bgId,
        type: "shape",
        title: "顶部主标题底座",
        objectName: `headerBannerBg_${ts.slice(-4)}`,
        groupId: grpId,
        x: 0,
        y: 0,
        w: cw,
        h,
        zIndex: ++maxZ,
        style: { shapeType: "rect", bg: th.bg, borderColor: th.borderColor, borderWidth: 1, borderRadius: 0 },
      },
      {
        id: titleId,
        type: "text",
        title: "大屏主标题",
        text: title,
        objectName: `headerMainTitle_${ts.slice(-4)}`,
        groupId: grpId,
        x: th.align === "center" ? Math.round(cw * 0.2) : 20,
        y: subtitle ? 6 : Math.round((h - 30) / 2),
        w: th.align === "center" ? Math.round(cw * 0.6) : Math.max(300, cw - 240),
        h: subtitle ? 30 : 32,
        zIndex: ++maxZ,
        style: { fontSize: 22, bold: true, color: th.titleColor, align: th.align, transparent: true },
      },
    ];
    if (subtitle) {
      created.push({
        id: subId,
        type: "text",
        title: "大屏副标题",
        text: subtitle,
        objectName: `headerSubTitle_${ts.slice(-4)}`,
        groupId: grpId,
        x: th.align === "center" ? Math.round(cw * 0.2) : 20,
        y: 36,
        w: th.align === "center" ? Math.round(cw * 0.6) : Math.max(300, cw - 240),
        h: 18,
        zIndex: ++maxZ,
        style: { fontSize: 11, color: th.subColor, align: th.align, transparent: true },
      });
    }
    created.push({
      id: clkId,
      type: "clock",
      title: "顶部实时时钟",
      objectName: `headerClock_${ts.slice(-4)}`,
      groupId: grpId,
      x: cw - 190,
      y: Math.round((h - 26) / 2),
      w: 174,
      h: 26,
      zIndex: ++maxZ,
      style: { fontSize: 13, format: "YYYY-MM-DD HH:mm:ss", color: th.clkColor, align: "right", transparent: true },
    });

    this.snapshot(`生成顶部主标题栏「${title}」`);
    created.forEach((w) => this.widgets.push(w));
    const createdIds = created.map((w) => w.id);
    this.selectedId = titleId;
    this.multiSelected = new Set(createdIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已生成顶部「${title}」指挥主标题栏`, "ok");
    return { ok: true, groupId: grpId, createdIds };
  }

  /** 打开「一键生成顶部指挥主标题栏」弹窗 */
  openHeaderBannerModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biHeaderBannerModal");
    if (old) old.remove();
    const defTitle = String(this.dashboard.name || "综合运行监控指挥大屏");
    const mask = document.createElement("div");
    mask.id = "biHeaderBannerModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:94vw;">
        <div class="modal-head">
          <h3>生成顶部指挥主标题栏</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bhbClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>主标题文案</span>
            <input id="bhbTitle" class="input-sm" value="${esc(defTitle)}" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>副标题（留空则单行居中）</span>
            <input id="bhbSub" class="input-sm" value="实时监测 · 智能分析 · 调度决策" />
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>视觉风格</span>
              <select id="bhbPreset" class="input-sm">
                <option value="tech_center" selected>居中科技浅蓝风</option>
                <option value="clean_left">左对齐极简商务风</option>
                <option value="dark_cmd">深蓝指挥大屏风</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>横幅高度</span>
              <select id="bhbHeight" class="input-sm mono">
                <option value="52">52 px（紧凑）</option>
                <option value="60" selected>60 px（标准）</option>
                <option value="72">72 px（大气）</option>
              </select>
            </label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bhbCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bhbRun">立即生成</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bhbClose").onclick = close;
    mask.querySelector("#bhbCancel").onclick = close;
    mask.querySelector("#bhbRun").onclick = () => {
      const res = this.generateHeaderBanner({
        title: mask.querySelector("#bhbTitle").value,
        subtitle: mask.querySelector("#bhbSub").value,
        stylePreset: mask.querySelector("#bhbPreset").value,
        height: Number(mask.querySelector("#bhbHeight").value || 60),
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt 部件片段库：将当前选中组件（含容器递归子项及内部联动连线）导出为可跨大屏复用的 JSON 片段
   */
  exportSelectionSnippetJson() {
    if (!this.dashboard) return { ok: false, widgetCount: 0, json: "" };
    const widgets = this.widgets || [];
    const selIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    if (!selIds.length) {
      showToast("请先选中至少 1 个组件再导出片段 JSON", "info");
      return { ok: false, widgetCount: 0, json: "" };
    }
    const pickedSet = new Set(selIds);
    // 递归带上被选中容器的全部子组件
    let changed = true;
    while (changed) {
      changed = false;
      widgets.forEach((w) => {
        if (w && w.parentId && pickedSet.has(w.parentId) && !pickedSet.has(w.id)) {
          pickedSet.add(w.id);
          changed = true;
        }
      });
    }
    const picked = widgets.filter((w) => pickedSet.has(w.id)).map((w) => JSON.parse(JSON.stringify(w)));
    const topItems = picked.filter((w) => !w.parentId || !pickedSet.has(w.parentId));
    const minX = topItems.length ? Math.min(...topItems.map((w) => Number(w.x || 0))) : 0;
    const minY = topItems.length ? Math.min(...topItems.map((w) => Number(w.y || 0))) : 0;
    topItems.forEach((w) => {
      if (w.parentId && !pickedSet.has(w.parentId)) delete w.parentId;
      w.x = Math.round(Number(w.x || 0) - minX);
      w.y = Math.round(Number(w.y || 0) - minY);
    });

    const ixAll = Array.isArray(this.dashboard.config?.interactions) ? this.dashboard.config.interactions : [];
    const innerIx = ixAll
      .filter((ix) => ix && pickedSet.has(ix.sourceId) && (!ix.targetId || pickedSet.has(ix.targetId)))
      .map((ix) => JSON.parse(JSON.stringify(ix)));

    const payload = {
      schema: "report_widget_snippet_v1",
      exportedAt: new Date().toISOString(),
      widgets: picked,
      interactions: innerIx,
    };
    return { ok: true, widgetCount: picked.length, interactionCount: innerIx.length, json: JSON.stringify(payload, null, 2) };
  }

  /**
   * 导入组件片段 JSON 到当前子页：自动生成无冲突 ID / objectName、重映射 parentId / groupId / 内部交互连线并做边界安全钳位（单步撤销）
   * @param {string|object} rawJson
   * @param {object} opts { offsetX?: number, offsetY?: number }
   */
  importSelectionSnippetJson(rawJson, opts = {}) {
    if (!this.dashboard) return { ok: false, importedCount: 0 };
    let parsed = null;
    try {
      parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    } catch {
      showToast("片段 JSON 解析失败，请检查格式", "warn");
      return { ok: false, importedCount: 0 };
    }
    const srcWidgets = Array.isArray(parsed?.widgets) ? parsed.widgets : [];
    if (!srcWidgets.length) {
      showToast("JSON 中未包含有效 widgets 数组", "warn");
      return { ok: false, importedCount: 0 };
    }

    const canvas = this.dashboard.config?.canvas || { width: 1280, height: 740 };
    const cw = Math.max(320, Number(canvas.width || 1280));
    const ch = Math.max(240, Number(canvas.height || 740));
    const ox = Math.max(0, Math.round(Number(opts.offsetX ?? 40)));
    const oy = Math.max(0, Math.round(Number(opts.offsetY ?? 60)));

    const existingObjNames = new Set();
    (this.pages || [{ widgets: this.widgets || [] }]).forEach((pg) => {
      (pg.widgets || []).forEach((w) => { if (w?.objectName) existingObjNames.add(w.objectName); });
    });
    const ts = Date.now().toString(36);
    const idMap = new Map();
    const grpMap = new Map();
    let maxZ = Math.max(...(this.widgets || []).map((w) => Number(w.zIndex || 1)), 1);

    srcWidgets.forEach((w, idx) => {
      idMap.set(w.id, `w_snp_${ts}_${idx}`);
      if (w.groupId && !grpMap.has(w.groupId)) grpMap.set(w.groupId, `grp_snp_${ts}_${grpMap.size}`);
    });

    const clones = srcWidgets.map((orig, idx) => {
      const c = JSON.parse(JSON.stringify(orig));
      c.id = idMap.get(orig.id);
      if (c.parentId && idMap.has(c.parentId)) {
        c.parentId = idMap.get(c.parentId);
      } else {
        delete c.parentId;
        c.x = Math.max(0, Math.min(Math.round(Number(c.x || 0) + ox), Math.max(0, cw - Number(c.w || 60))));
        c.y = Math.max(0, Math.min(Math.round(Number(c.y || 0) + oy), Math.max(0, ch - Number(c.h || 40))));
      }
      if (c.groupId && grpMap.has(c.groupId)) c.groupId = grpMap.get(c.groupId);
      if (c.objectName) {
        let cand = c.objectName;
        let k = 2;
        while (existingObjNames.has(cand)) cand = `${c.objectName}_${k++}`;
        c.objectName = cand;
        existingObjNames.add(cand);
      }
      c.zIndex = ++maxZ;
      return c;
    });

    const srcIx = Array.isArray(parsed?.interactions) ? parsed.interactions : [];
    const newIx = srcIx
      .filter((ix) => ix && idMap.has(ix.sourceId) && (!ix.targetId || idMap.has(ix.targetId)))
      .map((ix, idx) => ({
        ...JSON.parse(JSON.stringify(ix)),
        id: `ix_snp_${ts}_${idx}`,
        sourceId: idMap.get(ix.sourceId),
        targetId: ix.targetId ? idMap.get(ix.targetId) : "",
      }));

    this.snapshot(`导入组件片段 (${clones.length} 个组件)`);
    clones.forEach((c) => this.widgets.push(c));
    if (newIx.length) {
      if (!Array.isArray(this.dashboard.config.interactions)) this.dashboard.config.interactions = [];
      newIx.forEach((ix) => this.dashboard.config.interactions.push(ix));
    }
    const newIds = clones.map((c) => c.id);
    this.selectedId = newIds[0] || null;
    this.multiSelected = new Set(newIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已导入 ${clones.length} 个组件${newIx.length ? `与 ${newIx.length} 条内部联动` : ""}`, "ok");
    return { ok: true, importedCount: clones.length, importedIds: newIds, interactionCount: newIx.length };
  }

  /** 打开「组件模板片段 JSON 导出 / 导入」弹窗 */
  openSnippetIoModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biSnippetIoModal");
    if (old) old.remove();
    const exp = this.exportSelectionSnippetJson();
    const mask = document.createElement("div");
    mask.id = "biSnippetIoModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:560px;max-width:95vw;">
        <div class="modal-head">
          <h3>组件模板片段 JSON 导出 / 导入</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bsioClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <textarea id="bsioArea" class="mono" placeholder="粘贴组件片段 JSON 后点击「导入到当前页」" style="width:100%;height:260px;font-size:11px;line-height:1.45;padding:8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bsioCopy">复制片段 JSON</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="bsioCancel">关闭</button>
            <button type="button" class="btn btn-xs btn-primary" id="bsioImport">导入到当前页</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const area = mask.querySelector("#bsioArea");
    if (exp.ok) area.value = exp.json;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bsioClose").onclick = close;
    mask.querySelector("#bsioCancel").onclick = close;
    mask.querySelector("#bsioCopy").onclick = async () => {
      if (!area.value.trim()) { showToast("暂无可复制的片段 JSON", "info"); return; }
      try { await navigator.clipboard?.writeText(area.value); showToast("已复制组件片段 JSON", "ok"); }
      catch { area.select(); document.execCommand?.("copy"); showToast("已复制组件片段 JSON", "ok"); }
    };
    mask.querySelector("#bsioImport").onclick = () => {
      const res = this.importSelectionSnippetJson(area.value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴企业级 SCADA / 监控台左侧菜单布局：一键生成左侧竖向多子页侧边导航栏（底座 shape + 纵向等距子页切换按钮 + 自动连线 switch_page），
   * 可选自动同步铺设至全部子页并各自高亮对应当前页（单步撤销）
   * @param {object} opts { width?: number, theme?: 'dark'|'light', topOffset?: number, syncAllPages?: boolean }
   */
  generateSideNavBar(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdCount: 0, pagesTouched: 0 };
    const cfg = this.dashboard.config;
    const pages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const ch = Math.max(300, Number(cfg.canvas?.height || cfg.height || 720));
    const navW = Math.max(110, Math.min(260, Math.round(Number(opts.width || 164))));
    const topY = Math.max(0, Math.min(120, Math.round(Number(opts.topOffset ?? 0))));
    const theme = opts.theme === "light" ? "light" : "dark";
    const syncAll = opts.syncAllPages !== false;

    const pal = theme === "dark"
      ? { bg: "#0F172A", border: "#1E293B", btnBg: "#1E293B", btnColor: "#CBD5E1", actBg: "#2563EB", actColor: "#FFFFFF" }
      : { bg: "#F8FAFC", border: "#E2E8F0", btnBg: "#FFFFFF", btnColor: "#334155", actBg: "#EFF6FF", actColor: "#1D4ED8" };

    const targetPageIndices = syncAll
      ? pages.map((_, i) => i)
      : [Number(this.activePageIdx || 0)];

    this.snapshot(`生成左侧竖向侧边导航栏 (${targetPageIndices.length} 页)`);
    if (!Array.isArray(cfg.interactions)) cfg.interactions = [];
    const ts = Date.now().toString(36);
    const defBtnStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_button") || {}) : {};
    let createdCount = 0;
    let firstCreatedIds = [];

    targetPageIndices.forEach((pIdx) => {
      const pg = pages[pIdx];
      if (!pg) return;
      if (!Array.isArray(pg.widgets)) pg.widgets = [];
      let maxZ = Math.max(...pg.widgets.map((w) => Number(w.zIndex || 1)), 1);
      const grpId = `grp_snav_${ts}_p${pIdx}`;
      const bgId = `w_snav_bg_${ts}_p${pIdx}`;
      const pageCreated = [bgId];

      pg.widgets.push({
        id: bgId,
        type: "shape",
        title: "侧边导航底座",
        objectName: `sideNavBg_p${pIdx}_${ts.slice(-3)}`,
        groupId: grpId,
        x: 0,
        y: topY,
        w: navW,
        h: Math.max(160, ch - topY),
        zIndex: ++maxZ,
        style: { shapeType: "rect", bg: pal.bg, borderColor: pal.border, borderWidth: 1, borderRadius: 0 },
      });
      createdCount++;

      const btnH = 36;
      const gap = 8;
      const padX = 12;
      pages.forEach((dstPg, dstIdx) => {
        const btnId = `w_snav_b_${ts}_p${pIdx}_${dstIdx}`;
        const isCur = dstIdx === pIdx;
        const label = String(dstPg.name || `子页 ${dstIdx + 1}`).trim();
        pg.widgets.push({
          id: btnId,
          type: "ctrl_button",
          title: label,
          objectName: `btnSideNav_${pIdx}_${dstIdx}_${ts.slice(-3)}`,
          groupId: grpId,
          x: padX,
          y: topY + 14 + dstIdx * (btnH + gap),
          w: navW - padX * 2,
          h: btnH,
          zIndex: ++maxZ,
          style: {
            ...defBtnStyle,
            label,
            variant: isCur ? "primary" : "secondary",
            bg: isCur ? pal.actBg : pal.btnBg,
            color: isCur ? pal.actColor : pal.btnColor,
            align: "left",
          },
        });
        cfg.interactions.push({
          id: `ix_snav_${ts}_p${pIdx}_${dstIdx}`,
          sourceId: btnId,
          signal: "onClick",
          slot: "switch_page",
          targetId: "",
          params: { pageIndex: dstIdx, pageName: label },
        });
        pageCreated.push(btnId);
        createdCount++;
      });

      if (pIdx === Number(this.activePageIdx || 0)) firstCreatedIds = pageCreated;
    });

    if (firstCreatedIds.length) {
      this.selectedId = firstCreatedIds[0];
      this.multiSelected = new Set(firstCreatedIds);
    }
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已生成左侧竖向侧边导航栏（覆盖 ${targetPageIndices.length} 个子页，共 ${createdCount} 个组件）`, "ok");
    return { ok: true, createdCount, pagesTouched: targetPageIndices.length, createdIds: firstCreatedIds };
  }

  /** 打开「一键生成左侧竖向侧边导航栏」弹窗 */
  openSideNavBarModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biSideNavModal");
    if (old) old.remove();
    const pgCnt = (this.pages || []).length || 1;
    const mask = document.createElement("div");
    mask.id = "biSideNavModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:410px;max-width:94vw;">
        <div class="modal-head">
          <h3>生成左侧竖向侧边导航栏 (${pgCnt} 子页)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bsnvClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>侧栏主题风格</span>
              <select id="bsnvTheme" class="input-sm">
                <option value="dark" selected>深蓝工业指挥风</option>
                <option value="light">极简浅灰商务风</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>侧栏宽度</span>
              <select id="bsnvWidth" class="input-sm mono">
                <option value="144">144 px（紧凑）</option>
                <option value="164" selected>164 px（标准）</option>
                <option value="196">196 px（宽屏）</option>
              </select>
            </label>
          </div>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>顶部避让高度（留给顶部主标题栏）</span>
            <select id="bsnvTop" class="input-sm mono">
              <option value="0">0 px（顶天立地）</option>
              <option value="60" selected>60 px（避让顶部标题栏）</option>
              <option value="72">72 px</option>
            </select>
          </label>
          <label style="display:flex;align-items:center;gap:6px;">
            <input type="checkbox" id="bsnvSyncAll" checked /> 同步铺设至全部 ${pgCnt} 个子页（各页自动高亮自身）
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bsnvCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bsnvRun">生成侧边栏</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bsnvClose").onclick = close;
    mask.querySelector("#bsnvCancel").onclick = close;
    mask.querySelector("#bsnvRun").onclick = () => {
      const res = this.generateSideNavBar({
        theme: mask.querySelector("#bsnvTheme").value,
        width: Number(mask.querySelector("#bsnvWidth").value || 164),
        topOffset: Number(mask.querySelector("#bsnvTop").value || 0),
        syncAllPages: mask.querySelector("#bsnvSyncAll").checked,
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 SCADA 工况快照：导出当前大屏全部内存变量 (config.vars + config.varSchema) 为标准 JSON 预设方案
   */
  exportVarsSnapshotJson() {
    if (!this.dashboard?.config) return { ok: false, varCount: 0, json: "" };
    const cfg = this.dashboard.config;
    const vars = (cfg.vars && typeof cfg.vars === "object" && !Array.isArray(cfg.vars)) ? JSON.parse(JSON.stringify(cfg.vars)) : {};
    const varSchema = Array.isArray(cfg.varSchema) ? JSON.parse(JSON.stringify(cfg.varSchema)) : [];
    const payload = {
      schema: "report_screen_vars_v1",
      exportedAt: new Date().toISOString(),
      vars,
      varSchema,
    };
    return { ok: true, varCount: Object.keys(vars).length, schemaCount: varSchema.length, json: JSON.stringify(payload, null, 2) };
  }

  /**
   * 导入内存变量工况预设 JSON：支持「合并更新 (merge)」与「整套替换 (replace)」两种模式（单步撤销）
   * @param {string|object} rawJson
   * @param {"merge"|"replace"} mode
   */
  importVarsSnapshotJson(rawJson, mode = "merge") {
    if (!this.dashboard?.config) return { ok: false, varCount: 0 };
    let parsed = null;
    try {
      parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    } catch {
      showToast("变量预设 JSON 格式有误，无法解析", "warn");
      return { ok: false, varCount: 0 };
    }
    const inVars = (parsed?.vars && typeof parsed.vars === "object" && !Array.isArray(parsed.vars))
      ? parsed.vars
      : (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !parsed.schema ? parsed : null);
    if (!inVars) {
      showToast("JSON 中未包含有效的 vars 键值对象", "warn");
      return { ok: false, varCount: 0 };
    }
    const inSchema = Array.isArray(parsed?.varSchema) ? parsed.varSchema : null;
    const isReplace = mode === "replace";
    const cfg = this.dashboard.config;

    this.snapshot(isReplace ? "整套替换内存变量工况预设" : "合并导入内存变量工况预设");
    if (isReplace) {
      cfg.vars = JSON.parse(JSON.stringify(inVars));
      if (inSchema) cfg.varSchema = JSON.parse(JSON.stringify(inSchema));
    } else {
      cfg.vars = { ...(cfg.vars && typeof cfg.vars === "object" ? cfg.vars : {}), ...JSON.parse(JSON.stringify(inVars)) };
      if (inSchema && inSchema.length) {
        const curArr = Array.isArray(cfg.varSchema) ? cfg.varSchema : [];
        const byKey = new Map(curArr.map((it) => [it?.key, it]));
        inSchema.forEach((it) => { if (it?.key) byKey.set(it.key, JSON.parse(JSON.stringify(it))); });
        cfg.varSchema = [...byKey.values()];
      }
    }
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    const total = Object.keys(cfg.vars || {}).length;
    showToast(`已${isReplace ? "整套替换" : "合并导入"}工况变量预设（当前共 ${total} 个变量）`, "ok");
    return { ok: true, varCount: total, importedKeys: Object.keys(inVars).length, mode: isReplace ? "replace" : "merge" };
  }

  /** 打开「内存变量工况预设 JSON 导出 / 导入」弹窗 */
  openVarsPresetModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biVarsPresetModal");
    if (old) old.remove();
    const exp = this.exportVarsSnapshotJson();
    const mask = document.createElement("div");
    mask.id = "biVarsPresetModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:540px;max-width:95vw;">
        <div class="modal-head">
          <h3>内存变量工况预设 JSON 导出 / 导入 (${exp.varCount} 项)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bvpClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>导入模式</span>
            <select id="bvpMode" class="input-sm">
              <option value="merge" selected>合并更新（保留未列出变量，更新同名默认值）</option>
              <option value="replace">整套替换（覆盖清空当前全部旧变量）</option>
            </select>
          </label>
          <div id="bvpDangerWarn" style="display:none;padding:6px 8px;border-radius:4px;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;">
            整套替换将移除 JSON 中未包含的旧内存变量（执行后可 Ctrl+Z 撤销）。
          </div>
          <textarea id="bvpArea" class="mono" style="width:100%;height:240px;font-size:11px;line-height:1.45;padding:8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-surface);color:var(--text-primary);resize:vertical;"></textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bvpCopy">复制预设 JSON</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="bvpCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="bvpApply">应用导入</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const area = mask.querySelector("#bvpArea");
    const modeSel = mask.querySelector("#bvpMode");
    const warnEl = mask.querySelector("#bvpDangerWarn");
    const applyBtn = mask.querySelector("#bvpApply");
    const cancelBtn = mask.querySelector("#bvpCancel");
    area.value = exp.json;
    const syncMode = () => {
      const rep = modeSel.value === "replace";
      warnEl.style.display = rep ? "block" : "none";
      applyBtn.textContent = rep ? "确认整套替换" : "应用导入";
      applyBtn.className = rep ? "btn btn-xs btn-danger" : "btn btn-xs btn-primary";
      if (rep) cancelBtn.focus();
    };
    modeSel.onchange = syncMode;
    syncMode();
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bvpClose").onclick = close;
    cancelBtn.onclick = close;
    mask.querySelector("#bvpCopy").onclick = async () => {
      try { await navigator.clipboard?.writeText(area.value); showToast("已复制内存变量工况 JSON", "ok"); }
      catch { area.select(); document.execCommand?.("copy"); showToast("已复制内存变量工况 JSON", "ok"); }
    };
    applyBtn.onclick = () => {
      const res = this.importVarsSnapshotJson(area.value, modeSel.value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴专业 BI / 图表主题管理：为选区、本页或全大屏图表一键统配系列配色方案（直接驱动 charts.js w.style.palette，单步撤销）
   * @param {object} opts { scope?: 'selection'|'page_charts'|'all_charts', preset?: string, colors?: string[] }
   */
  batchSetChartPalette(opts = {}) {
    if (!this.dashboard) return { ok: false, updatedCount: 0 };
    const palettes = {
      tech_blue: ["#2563EB", "#0EA5E9", "#06B6D4", "#6366F1", "#14B8A6", "#8B5CF6"],
      energy_grid: ["#0F766E", "#0284C7", "#16A34A", "#F59E0B", "#0EA5E9", "#65A30D"],
      finance_gold: ["#1E3A8A", "#D97706", "#0D9488", "#475569", "#B45309", "#3B82F6"],
      alert_warm: ["#DC2626", "#EA580C", "#D97706", "#E11D48", "#F59E0B", "#7C2D12"],
      morandi_soft: ["#5B7B9A", "#8CA391", "#C69F89", "#8E7C93", "#B5A68E", "#6E8B97"],
      okabe_ito: ["#0072B2", "#E69F00", "#009E73", "#D55E00", "#CC79A7", "#56B4E9"],
    };
    const chartTypes = new Set(["line", "bar", "pie", "area", "scatter", "radar", "gauge", "funnel", "heatmap", "treemap", "sankey", "map"]);
    const scope = ["selection", "page_charts", "all_charts"].includes(opts.scope) ? opts.scope : "page_charts";
    const preset = String(opts.preset || "tech_blue");
    const isReset = preset === "reset";
    const colors = Array.isArray(opts.colors) && opts.colors.length ? opts.colors : (palettes[preset] || palettes.tech_blue);

    const allPages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const selIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);

    let targets = [];
    if (scope === "selection") {
      targets = (this.widgets || []).filter((w) => selIds.includes(w.id) && chartTypes.has(w.type));
    } else if (scope === "page_charts") {
      targets = (this.widgets || []).filter((w) => w && chartTypes.has(w.type));
    } else {
      allPages.forEach((pg) => (pg.widgets || []).forEach((w) => { if (w && chartTypes.has(w.type)) targets.push(w); }));
    }
    if (!targets.length) {
      showToast("所选范围内未找到可配置系列色板的图表组件", "info");
      return { ok: false, updatedCount: 0 };
    }

    this.snapshot(isReset ? `还原 ${targets.length} 个图表默认色板` : `统一 ${targets.length} 个图表系列色板 (${preset})`);
    targets.forEach((w) => {
      w.style = w.style || {};
      if (isReset) delete w.style.palette;
      else w.style.palette = [...colors];
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(isReset ? `已还原 ${targets.length} 个图表为主题默认色板` : `已为 ${targets.length} 个图表应用统一系列色板`, "ok");
    return { ok: true, updatedCount: targets.length, preset };
  }

  /** 打开「选区 / 全屏图表系列色板一键统一」弹窗 */
  openChartPaletteModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biChartPaletteModal");
    if (old) old.remove();
    const selCnt = this.multiSelected && this.multiSelected.size ? this.multiSelected.size : (this.selectedId ? 1 : 0);
    const mask = document.createElement("div");
    mask.id = "biChartPaletteModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:94vw;">
        <div class="modal-head">
          <h3>图表系列色板一键统一</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bcpClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>作用范围</span>
            <select id="bcpScope" class="input-sm">
              <option value="page_charts" selected>当前子页全部图表</option>
              <option value="all_charts">全大屏所有子页全部图表</option>
              <option value="selection">仅当前选中图表 (${selCnt})</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>专业系列色板预设</span>
            <select id="bcpPreset" class="input-sm">
              <option value="tech_blue" selected>科技蓝青（默认大屏推荐）</option>
              <option value="energy_grid">能源电网绿蓝（电力/新能源）</option>
              <option value="finance_gold">财经沉稳蓝金（经营财务）</option>
              <option value="alert_warm">暖色预警橙红（告警/负荷峰值）</option>
              <option value="morandi_soft">莫兰迪柔和低饱和（长时间值守）</option>
              <option value="okabe_ito">Okabe-Ito 无障碍色盲友好</option>
              <option value="reset">清除自定义色板，还原主题默认</option>
            </select>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bcpCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bcpRun">应用色板</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bcpClose").onclick = close;
    mask.querySelector("#bcpCancel").onclick = close;
    mask.querySelector("#bcpRun").onclick = () => {
      const res = this.batchSetChartPalette({
        scope: mask.querySelector("#bcpScope").value,
        preset: mask.querySelector("#bcpPreset").value,
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 CAD / Qt 布局自愈：一键将本页或全大屏中所有越界（负坐标/超出画布边界）与异常过小尺寸的顶层未锁定组件安全拉回画布可视区（单步撤销）
   * @param {"page"|"all_pages"} scope
   * @param {number} pad 画布内缩安全边距（默认 8px）
   */
  fixOutOfBoundsWidgets(scope = "all_pages", pad = 8) {
    if (!this.dashboard?.config) return { ok: false, fixedCount: 0, pagesTouched: 0 };
    const cfg = this.dashboard.config;
    const cw = Math.max(320, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(240, Number(cfg.canvas?.height || cfg.height || 740));
    const safePad = Math.max(0, Math.min(40, Math.round(Number(pad ?? 8))));
    const pages = scope === "page"
      ? [{ name: "当前页", widgets: this.widgets || [] }]
      : (this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }]);

    const plans = [];
    let pagesTouched = 0;
    pages.forEach((pg) => {
      let pgChanged = false;
      (pg.widgets || []).forEach((w) => {
        if (!w || w.parentId || w.locked) return;
        const ox = Number(w.x || 0);
        const oy = Number(w.y || 0);
        const ow = Number(w.w || 0);
        const oh = Number(w.h || 0);
        const maxW = Math.max(32, cw - safePad * 2);
        const maxH = Math.max(24, ch - safePad * 2);
        const nw = Math.max(32, Math.min(Math.round(ow || 32), maxW));
        const nh = Math.max(24, Math.min(Math.round(oh || 24), maxH));
        // 仅在真正越界或尺寸异常时拉回，不扰动已贴边（如 x=0 全宽标题栏/状态栏）的合法组件
        const isOut = ox < 0 || oy < 0 || (ox + nw > cw) || (oy + nh > ch) || ow < 32 || oh < 24 || ow > cw || oh > ch;
        if (!isOut) return;
        const nx = Math.max(safePad, Math.min(Math.round(ox), Math.max(safePad, cw - safePad - nw)));
        const ny = Math.max(safePad, Math.min(Math.round(oy), Math.max(safePad, ch - safePad - nh)));
        if (nx !== ox || ny !== oy || nw !== ow || nh !== oh) {
          plans.push({ w, nx, ny, nw, nh });
          pgChanged = true;
        }
      });
      if (pgChanged) pagesTouched++;
    });

    if (!plans.length) {
      showToast("全大屏组件均处于画布可视边界内，无需拉回修复", "info");
      return { ok: true, fixedCount: 0, pagesTouched: 0 };
    }

    this.snapshot(`拉回 ${plans.length} 个越界/异常尺寸组件至画布安全区`);
    plans.forEach(({ w, nx, ny, nw, nh }) => {
      w.x = nx;
      w.y = ny;
      w.w = nw;
      w.h = nh;
    });
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${plans.length} 个越界/异常尺寸组件安全拉回画布内（涉及 ${pagesTouched} 页）`, "ok");
    return { ok: true, fixedCount: plans.length, pagesTouched };
  }

  /**
   * 借鉴 Qt / Figma / Illustrator「关键对象对齐 (Align to Key Object)」：
   * 固定主选组件 (selectedId) 坐标尺寸纹丝不动，其余多选同层未锁定组件按指定方向精准贴齐主选边线/中线/宽高（单步撤销）
   * @param {"left"|"right"|"top"|"bottom"|"center_h"|"center_v"|"same_w"|"same_h"} mode
   */
  alignSelectionToKeyObject(mode = "left") {
    if (!this.dashboard) return { ok: false, alignedCount: 0 };
    const valid = ["left", "right", "top", "bottom", "center_h", "center_v", "same_w", "same_h"];
    const m = valid.includes(mode) ? mode : "left";
    const selIds = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => selIds.includes(w.id));
    if (list.length < 2) {
      showToast("请先多选至少 2 个组件（最后点选者为主选锚点）再执行关键对象对齐", "info");
      return { ok: false, alignedCount: 0 };
    }
    const key = list.find((w) => w.id === this.selectedId) || list[0];
    const keyParent = key.parentId || "";
    const others = list.filter((w) => w.id !== key.id && !w.locked && (w.parentId || "") === keyParent);
    if (!others.length) {
      showToast("未找到除主选锚点外的同层未锁定组件", "info");
      return { ok: false, alignedCount: 0 };
    }

    const kx = Number(key.x || 0);
    const ky = Number(key.y || 0);
    const kw = Number(key.w || 100);
    const kh = Number(key.h || 60);
    const kCx = kx + kw / 2;
    const kCy = ky + kh / 2;

    const labels = {
      left: "左对齐至锚点", right: "右对齐至锚点", top: "顶对齐至锚点", bottom: "底对齐至锚点",
      center_h: "水平居中至锚点", center_v: "垂直居中至锚点", same_w: "等宽匹配锚点", same_h: "等高匹配锚点",
    };
    this.snapshot(`关键对象${labels[m]} (${others.length} 个组件)`);

    others.forEach((w) => {
      const ww = Number(w.w || 100);
      const wh = Number(w.h || 60);
      if (m === "left") w.x = Math.round(kx);
      else if (m === "right") w.x = Math.max(0, Math.round(kx + kw - ww));
      else if (m === "top") w.y = Math.round(ky);
      else if (m === "bottom") w.y = Math.max(0, Math.round(ky + kh - wh));
      else if (m === "center_h") w.x = Math.max(0, Math.round(kCx - ww / 2));
      else if (m === "center_v") w.y = Math.max(0, Math.round(kCy - wh / 2));
      else if (m === "same_w") w.w = Math.max(24, Math.round(kw));
      else if (m === "same_h") w.h = Math.max(20, Math.round(kh));
    });

    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已将 ${others.length} 个组件${labels[m]}「${key.title || key.id}」`, "ok");
    return { ok: true, keyId: key.id, alignedCount: others.length, mode: m };
  }

  /** 打开「以主选组件为锚点的关键对象精准对齐」弹窗 */
  openAlignToKeyModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biAlignKeyModal");
    if (old) old.remove();
    const key = (this.widgets || []).find((w) => w.id === this.selectedId);
    const mask = document.createElement("div");
    mask.id = "biAlignKeyModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>关键对象精准对齐 (锚点: ${esc((key?.title || key?.id || "未选").slice(0, 14))})</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bakClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>对齐方式（锚点不动，其余组件贴齐）</span>
            <select id="bakMode" class="input-sm">
              <option value="left" selected>左对齐到主选左边线</option>
              <option value="right">右对齐到主选右边线</option>
              <option value="top">顶对齐到主选顶边线</option>
              <option value="bottom">底对齐到主选底边线</option>
              <option value="center_h">水平中线对齐到主选中心</option>
              <option value="center_v">垂直中线对齐到主选中心</option>
              <option value="same_w">宽度统一等于主选宽度</option>
              <option value="same_h">高度统一等于主选高度</option>
            </select>
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bakCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bakRun">执行对齐</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bakClose").onclick = close;
    mask.querySelector("#bakCancel").onclick = close;
    mask.querySelector("#bakRun").onclick = () => {
      const res = this.alignSelectionToKeyObject(mask.querySelector("#bakMode").value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴监控大屏高频布局：一键在画布顶部安全区等宽平分生成 3~6 张成组标准 KPI 指标卡片横条（单步撤销）
   * @param {object} opts { count?: number, preset?: 'energy'|'finance'|'ops'|'blank', topY?: number, height?: number, gap?: number }
   */
  generateKpiStrip(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdIds: [] };
    const cfg = this.dashboard.config;
    const cw = Math.max(480, Number(cfg.canvas?.width || cfg.width || 1280));
    const count = Math.max(2, Math.min(6, Math.round(Number(opts.count || 4))));
    const preset = ["energy", "finance", "ops", "blank"].includes(opts.preset) ? opts.preset : "energy";
    const topY = Math.max(0, Math.min(300, Math.round(Number(opts.topY ?? 72))));
    const cardH = Math.max(64, Math.min(180, Math.round(Number(opts.height || 96))));
    const gap = Math.max(4, Math.min(32, Math.round(Number(opts.gap ?? 12))));
    const padX = 16;

    const presets = {
      energy: [
        { title: "实时总出力", unit: "MW", color: "#2563EB", val: 486.2 },
        { title: "当日累计发电", unit: "MWh", color: "#0F766E", val: 5840.5 },
        { title: "设备等效可用率", unit: "%", color: "#16A34A", val: 99.82 },
        { title: "平均负荷率", unit: "%", color: "#0284C7", val: 76.4 },
        { title: "越限告警数", unit: "条", color: "#DC2626", val: 2 },
        { title: "新能源消纳率", unit: "%", color: "#7C3AED", val: 97.6 },
      ],
      finance: [
        { title: "本期营业收入", unit: "万元", color: "#1D4ED8", val: 4820.5 },
        { title: "综合毛利率", unit: "%", color: "#0F766E", val: 34.6 },
        { title: "回款达成率", unit: "%", color: "#15803D", val: 96.2 },
        { title: "成本节约额", unit: "万元", color: "#D97706", val: 318.0 },
        { title: "净现金流", unit: "万元", color: "#0284C7", val: 1125.4 },
        { title: "客户留存率", unit: "%", color: "#7C3AED", val: 94.8 },
      ],
      ops: [
        { title: "核心服务可用性", unit: "%", color: "#16A34A", val: 99.98 },
        { title: "P99 接口耗时", unit: "ms", color: "#2563EB", val: 42 },
        { title: "在线节点数", unit: "台", color: "#0F766E", val: 128 },
        { title: "待处置高危告警", unit: "项", color: "#DC2626", val: 0 },
        { title: "日请求吞吐", unit: "万次", color: "#0284C7", val: 865.3 },
        { title: "工单闭环率", unit: "%", color: "#7C3AED", val: 98.9 },
      ],
      blank: [
        { title: "核心指标 1", unit: "", color: "#2563EB", val: 100 },
        { title: "核心指标 2", unit: "", color: "#0F766E", val: 200 },
        { title: "核心指标 3", unit: "", color: "#16A34A", val: 300 },
        { title: "核心指标 4", unit: "", color: "#D97706", val: 400 },
        { title: "核心指标 5", unit: "", color: "#0284C7", val: 500 },
        { title: "核心指标 6", unit: "", color: "#7C3AED", val: 600 },
      ],
    };
    const items = presets[preset].slice(0, count);
    const totalAvail = Math.max(200, cw - padX * 2 - gap * (count - 1));
    const cardW = Math.floor(totalAvail / count);

    const ts = Date.now().toString(36);
    const grpId = `grp_kpistrip_${ts}`;
    let maxZ = Math.max(...(this.widgets || []).map((w) => Number(w.zIndex || 1)), 1);
    const defKpiStyle = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("kpi") || {}) : {};
    const createdIds = [];

    this.snapshot(`生成顶部 ${count} 列 KPI 指标卡横条`);
    items.forEach((it, idx) => {
      const id = `w_kstrip_${ts}_${idx}`;
      const x = padX + idx * (cardW + gap);
      const w = idx === count - 1 ? Math.max(cardW, cw - padX - x) : cardW;
      this.widgets.push({
        id,
        type: "kpi",
        title: it.title,
        objectName: `kpiStrip_${idx + 1}_${ts.slice(-3)}`,
        groupId: grpId,
        x,
        y: topY,
        w,
        h: cardH,
        zIndex: ++maxZ,
        style: {
          ...defKpiStyle,
          unit: it.unit,
          color: it.color,
          decimals: Number.isInteger(it.val) ? 0 : 1,
          borderRadius: 8,
        },
        dataConfig: { staticValue: it.val },
      });
      createdIds.push(id);
    });

    this.selectedId = createdIds[0] || null;
    this.multiSelected = new Set(createdIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已等宽生成 ${count} 张顶部 KPI 指标卡片`, "ok");
    return { ok: true, groupId: grpId, count, createdIds };
  }

  /** 打开「一键生成顶部等宽 KPI 指标卡横条」弹窗 */
  openKpiStripModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biKpiStripModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biKpiStripModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:94vw;">
        <div class="modal-head">
          <h3>一键生成顶部 KPI 指标卡横条</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bksClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>行业指标预设</span>
            <select id="bksPreset" class="input-sm">
              <option value="energy" selected>能源电力运行（总出力/发电量/可用率/负荷率）</option>
              <option value="finance">经营财务总览（营收/毛利率/回款率/降本）</option>
              <option value="ops">系统运维监控（可用性/P99/节点数/告警）</option>
              <option value="blank">空白通用 KPI 卡片占位</option>
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>卡片数量</span>
              <select id="bksCount" class="input-sm mono">
                <option value="3">3 张卡片</option>
                <option value="4" selected>4 张卡片</option>
                <option value="5">5 张卡片</option>
                <option value="6">6 张卡片</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>顶部起始位置 Y</span>
              <select id="bksTopY" class="input-sm mono">
                <option value="16">16 px（无顶栏）</option>
                <option value="72" selected>72 px（紧接主标题栏）</option>
                <option value="84">84 px</option>
              </select>
            </label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bksCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bksRun">生成 KPI 横条</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bksClose").onclick = close;
    mask.querySelector("#bksCancel").onclick = close;
    mask.querySelector("#bksRun").onclick = () => {
      const res = this.generateKpiStrip({
        preset: mask.querySelector("#bksPreset").value,
        count: Number(mask.querySelector("#bksCount").value || 4),
        topY: Number(mask.querySelector("#bksTopY").value || 72),
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴企业级 BI / SCADA 顶部查询工具栏：一键生成成组多维度筛选条件栏（底座 + 双下拉 + 关键字框 + 查询/重置按钮），
   * 自动注册缺失的 config.vars 内存变量并自动连线本页全部数据图表/表格刷新与重置，单步撤销
   * @param {object} opts { preset?: 'ops'|'finance', topY?: number, theme?: 'light'|'dark' }
   */
  generateFilterBar(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdIds: [] };
    const cfg = this.dashboard.config;
    const cw = Math.max(640, Number(cfg.canvas?.width || cfg.width || 1280));
    const preset = opts.preset === "finance" ? "finance" : "ops";
    const topY = Math.max(0, Math.min(300, Math.round(Number(opts.topY ?? 70))));
    const isDark = opts.theme === "dark";
    const barH = 48;
    const padX = 16;

    const specs = preset === "finance"
      ? {
          v1: { key: "period", def: "本月", title: "会计期间", options: ["本月", "本季", "本年", "近12月"] },
          v2: { key: "dept", def: "全部部门", title: "责任部门", options: ["全部部门", "生产部", "营销部", "运维部"] },
          v3: { key: "keyword", def: "", title: "项目/科目关键字" },
        }
      : {
          v1: { key: "timeRange", def: "今日", title: "时间范围", options: ["今日", "近7日", "近30日", "本年"] },
          v2: { key: "area", def: "全网", title: "片区/站点", options: ["全网", "东区", "西区", "南区", "北区"] },
          v3: { key: "keyword", def: "", title: "设备/测点搜索" },
        };

    const dataTypes = new Set(["line", "bar", "pie", "area", "scatter", "radar", "gauge", "kpi", "table", "funnel", "heatmap", "treemap", "map", "sankey"]);
    const dataWidgets = (this.widgets || []).filter((w) => w && dataTypes.has(w.type));

    const ts = Date.now().toString(36);
    const grpId = `grp_fbar_${ts}`;
    let maxZ = Math.max(...(this.widgets || []).map((w) => Number(w.zIndex || 1)), 1);
    const bgId = `w_fbar_bg_${ts}`;
    const s1Id = `w_fbar_s1_${ts}`;
    const s2Id = `w_fbar_s2_${ts}`;
    const inpId = `w_fbar_kw_${ts}`;
    const qBtnId = `w_fbar_q_${ts}`;
    const rBtnId = `w_fbar_r_${ts}`;

    const defSelSt = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_select") || {}) : {};
    const defInpSt = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_input") || {}) : {};
    const defBtnSt = typeof getDefaultWidgetStyle === "function" ? (getDefaultWidgetStyle("ctrl_button") || {}) : {};
    const cy = topY + 8;

    const created = [
      {
        id: bgId,
        type: "shape",
        title: "筛选栏底座",
        objectName: `filterBarBg_${ts.slice(-4)}`,
        groupId: grpId,
        x: padX,
        y: topY,
        w: cw - padX * 2,
        h: barH,
        zIndex: ++maxZ,
        style: {
          shapeType: "rect",
          bg: isDark ? "#0F172A" : "#F8FAFC",
          borderColor: isDark ? "#334155" : "#E2E8F0",
          borderWidth: 1,
          borderRadius: 6,
        },
      },
      {
        id: s1Id,
        type: "ctrl_select",
        title: specs.v1.title,
        objectName: `selFilter_${specs.v1.key}_${ts.slice(-3)}`,
        groupId: grpId,
        x: padX + 12,
        y: cy,
        w: 164,
        h: 32,
        zIndex: ++maxZ,
        style: { ...defSelSt, bindVar: specs.v1.key, defaultValue: specs.v1.def, options: specs.v1.options },
      },
      {
        id: s2Id,
        type: "ctrl_select",
        title: specs.v2.title,
        objectName: `selFilter_${specs.v2.key}_${ts.slice(-3)}`,
        groupId: grpId,
        x: padX + 188,
        y: cy,
        w: 164,
        h: 32,
        zIndex: ++maxZ,
        style: { ...defSelSt, bindVar: specs.v2.key, defaultValue: specs.v2.def, options: specs.v2.options },
      },
      {
        id: inpId,
        type: "ctrl_input",
        title: specs.v3.title,
        objectName: `inpFilter_${specs.v3.key}_${ts.slice(-3)}`,
        groupId: grpId,
        x: padX + 364,
        y: cy,
        w: 200,
        h: 32,
        zIndex: ++maxZ,
        style: { ...defInpSt, bindVar: specs.v3.key, defaultValue: "", placeholder: specs.v3.title },
      },
      {
        id: qBtnId,
        type: "ctrl_button",
        title: "🔍 查询刷新",
        objectName: `btnFilterQuery_${ts.slice(-3)}`,
        groupId: grpId,
        x: padX + 576,
        y: cy,
        w: 96,
        h: 32,
        zIndex: ++maxZ,
        style: { ...defBtnSt, label: "🔍 查询", variant: "primary" },
      },
      {
        id: rBtnId,
        type: "ctrl_button",
        title: "↺ 重置",
        objectName: `btnFilterReset_${ts.slice(-3)}`,
        groupId: grpId,
        x: padX + 682,
        y: cy,
        w: 84,
        h: 32,
        zIndex: ++maxZ,
        style: { ...defBtnSt, label: "↺ 重置", variant: "secondary" },
      },
    ];

    this.snapshot("一键生成多维度筛选条件栏与联动");
    cfg.vars = (cfg.vars && typeof cfg.vars === "object" && !Array.isArray(cfg.vars)) ? cfg.vars : {};
    if (cfg.vars[specs.v1.key] === undefined) cfg.vars[specs.v1.key] = specs.v1.def;
    if (cfg.vars[specs.v2.key] === undefined) cfg.vars[specs.v2.key] = specs.v2.def;
    if (cfg.vars[specs.v3.key] === undefined) cfg.vars[specs.v3.key] = "";

    created.forEach((w) => this.widgets.push(w));
    if (!Array.isArray(cfg.interactions)) cfg.interactions = [];
    let wireCount = 0;

    cfg.interactions.push({
      id: `ix_fbar_rst_${ts}`,
      sourceId: rBtnId,
      signal: "onClick",
      slot: "reset_vars",
      targetId: "",
      params: {},
    });
    wireCount++;

    dataWidgets.forEach((dw, idx) => {
      cfg.interactions.push({
        id: `ix_fbar_q_${ts}_${idx}`,
        sourceId: qBtnId,
        signal: "onClick",
        slot: "refresh_widget",
        targetId: dw.id,
        params: {},
      });
      cfg.interactions.push({
        id: `ix_fbar_rr_${ts}_${idx}`,
        sourceId: rBtnId,
        signal: "onClick",
        slot: "refresh_widget",
        targetId: dw.id,
        params: {},
      });
      wireCount += 2;
    });

    const createdIds = created.map((w) => w.id);
    this.selectedId = qBtnId;
    this.multiSelected = new Set(createdIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已生成顶部筛选条件栏（注册 3 个变量，联动 ${dataWidgets.length} 个数据组件）`, "ok");
    return { ok: true, groupId: grpId, createdIds, wireCount, varKeys: [specs.v1.key, specs.v2.key, specs.v3.key] };
  }

  /** 打开「一键生成顶部多维度筛选条件栏」弹窗 */
  openFilterBarModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biFilterBarModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biFilterBarModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:410px;max-width:94vw;">
        <div class="modal-head">
          <h3>生成顶部多维度筛选条件栏</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bfbClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>业务筛选预设</span>
            <select id="bfbPreset" class="input-sm">
              <option value="ops" selected>运行监测筛选（时间范围 / 片区站点 / 设备搜索）</option>
              <option value="finance">经营财务筛选（会计期间 / 责任部门 / 科目搜索）</option>
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>外观风格</span>
              <select id="bfbTheme" class="input-sm">
                <option value="light" selected>极简浅灰卡片</option>
                <option value="dark">深蓝暗夜大屏</option>
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span>顶部起始 Y</span>
              <select id="bfbTopY" class="input-sm mono">
                <option value="12">12 px（最顶部）</option>
                <option value="70" selected>70 px（主标题栏下方）</option>
                <option value="176">176 px（KPI 横条下方）</option>
              </select>
            </label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bfbCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bfbRun">生成筛选栏</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bfbClose").onclick = close;
    mask.querySelector("#bfbCancel").onclick = close;
    mask.querySelector("#bfbRun").onclick = () => {
      const res = this.generateFilterBar({
        preset: mask.querySelector("#bfbPreset").value,
        theme: mask.querySelector("#bfbTheme").value,
        topY: Number(mask.querySelector("#bfbTopY").value || 70),
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴政企/电力大屏双版交付（深色指挥大屏 vs 浅色打印汇报）：
   * 一键将当前子页完整克隆为新子页，自动无冲突重映射 ID/objectName/父子关系/内部联动，并批量翻转色彩令牌为目标主题（单步撤销）
   * @param {"light"|"dark"} variant
   * @param {string} newName
   */
  clonePageWithThemeVariant(variant = "light", newName = "") {
    if (!this.dashboard?.config) return { ok: false, pageIdx: -1, widgetCount: 0 };
    const cfg = this.dashboard.config;
    if (!Array.isArray(cfg.pages) || !cfg.pages.length) {
      cfg.pages = [{ name: "默认页", widgets: this.widgets || [] }];
    }
    const srcIdx = Number(this.activePageIdx || 0);
    const srcPg = cfg.pages[srcIdx] || cfg.pages[0];
    const srcWidgets = Array.isArray(srcPg.widgets) ? srcPg.widgets : [];
    const isDark = variant === "dark";
    const suffix = isDark ? "深色指挥版" : "浅色打印版";
    const baseName = String(srcPg.name || `子页${srcIdx + 1}`).replace(/[\s_-]*(深色指挥版|浅色打印版)$/, "").trim();
    const pageName = String(newName || `${baseName} · ${suffix}`).trim();

    const palette = isDark
      ? { cardBg: "#0F172A", borderColor: "#1E3A8A", textColor: "#F1F5F9", shapeBg: "#1E293B", boxShadow: "0 4px 16px rgba(2,6,23,0.45)" }
      : { cardBg: "#FFFFFF", borderColor: "#CBD5E1", textColor: "#0F172A", shapeBg: "#F8FAFC", boxShadow: "0 1px 3px rgba(15,23,42,0.08)" };

    const existingObjNames = new Set();
    cfg.pages.forEach((pg) => (pg.widgets || []).forEach((w) => { if (w?.objectName) existingObjNames.add(w.objectName); }));

    const ts = Date.now().toString(36);
    const idMap = new Map();
    const grpMap = new Map();
    srcWidgets.forEach((w, i) => {
      idMap.set(w.id, `w_thp_${ts}_${i}`);
      if (w.groupId && !grpMap.has(w.groupId)) grpMap.set(w.groupId, `grp_thp_${ts}_${grpMap.size}`);
    });

    const clonedWidgets = srcWidgets.map((orig) => {
      const c = JSON.parse(JSON.stringify(orig));
      c.id = idMap.get(orig.id);
      if (c.parentId && idMap.has(c.parentId)) c.parentId = idMap.get(c.parentId);
      if (c.groupId && grpMap.has(c.groupId)) c.groupId = grpMap.get(c.groupId);
      if (c.objectName) {
        let cand = `${c.objectName}_${isDark ? "dk" : "lt"}`;
        let k = 2;
        while (existingObjNames.has(cand)) cand = `${c.objectName}_${isDark ? "dk" : "lt"}${k++}`;
        c.objectName = cand;
        existingObjNames.add(cand);
      }
      c.style = c.style || {};
      if (c.type === "shape") {
        c.style.bg = palette.shapeBg;
        c.style.borderColor = palette.borderColor;
      } else if (c.type === "text" || c.type === "clock") {
        c.style.color = palette.textColor;
      } else {
        c.style.cardBg = palette.cardBg;
        c.style.borderColor = palette.borderColor;
        c.style.boxShadow = palette.boxShadow;
      }
      return c;
    });

    const srcIx = Array.isArray(cfg.interactions) ? cfg.interactions : [];
    const clonedIx = srcIx
      .filter((ix) => ix && idMap.has(ix.sourceId) && (!ix.targetId || idMap.has(ix.targetId)))
      .map((ix, i) => ({
        ...JSON.parse(JSON.stringify(ix)),
        id: `ix_thp_${ts}_${i}`,
        sourceId: idMap.get(ix.sourceId),
        targetId: ix.targetId ? idMap.get(ix.targetId) : "",
      }));

    this.snapshot(`克隆子页为「${pageName}」`);
    cfg.pages.push({
      ...JSON.parse(JSON.stringify(srcPg)),
      name: pageName,
      bgColor: isDark ? "#020617" : "#F1F5F9",
      widgets: clonedWidgets,
    });
    if (clonedIx.length) {
      if (!Array.isArray(cfg.interactions)) cfg.interactions = [];
      clonedIx.forEach((ix) => cfg.interactions.push(ix));
    }
    const newPageIdx = cfg.pages.length - 1;
    this.activePageIdx = newPageIdx;
    this.selectedId = clonedWidgets[0]?.id || null;
    this.multiSelected = new Set();
    this.renderPageTabs?.();
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已克隆并切换至「${pageName}」（${clonedWidgets.length} 个组件已切换色彩令牌）`, "ok");
    return { ok: true, pageIdx: newPageIdx, pageName, widgetCount: clonedWidgets.length, interactionCount: clonedIx.length };
  }

  /** 打开「当前子页克隆为深色/浅色主题副页」弹窗 */
  openCloneThemePageModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biCloneThemePageModal");
    if (old) old.remove();
    const curPg = (this.pages || [])[Number(this.activePageIdx || 0)];
    const curName = String(curPg?.name || "当前页").replace(/[\s_-]*(深色指挥版|浅色打印版)$/, "").trim();
    const mask = document.createElement("div");
    mask.id = "biCloneThemePageModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:410px;max-width:94vw;">
        <div class="modal-head">
          <h3>克隆当前子页为双皮肤主题副页</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bctpClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>目标视觉变体</span>
            <select id="bctpVariant" class="input-sm">
              <option value="light" selected>浅色打印汇报版（白卡浅灰底 · 适合 PPT/PDF）</option>
              <option value="dark">深色指挥大屏版（暗蓝深底 · 适合大屏投屏）</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>新子页名称</span>
            <input id="bctpName" class="input-sm" value="${esc(curName)} · 浅色打印版" />
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bctpCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bctpRun">克隆生成副页</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const varSel = mask.querySelector("#bctpVariant");
    const nameInp = mask.querySelector("#bctpName");
    varSel.onchange = () => {
      nameInp.value = `${curName} · ${varSel.value === "dark" ? "深色指挥版" : "浅色打印版"}`;
    };
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bctpClose").onclick = close;
    mask.querySelector("#bctpCancel").onclick = close;
    mask.querySelector("#bctpRun").onclick = () => {
      const res = this.clonePageWithThemeVariant(varSel.value, nameInp.value);
      if (res.ok) close();
    };
  }

  /**
   * 借鉴专业工程上线前交付质检：跨全大屏扫描 3 类高频上线隐患：
   * 1) 零交互连线的死按钮 (ctrl_button)
   * 2) 尚未绑定数据集的图表/表格
   * 3) 标题或文本残留默认占位词 (TODO / TBD / 测试 / 待配置 / 未命名 / 新建组件)
   */
  auditScreenPlaceholders() {
    if (!this.dashboard?.config) return { ok: true, issueCount: 0, issues: [] };
    const pages = this.pages && this.pages.length ? this.pages : [{ name: "默认页", widgets: this.widgets || [] }];
    const ixList = Array.isArray(this.dashboard.config.interactions) ? this.dashboard.config.interactions : [];
    const wiredSources = new Set(ixList.map((ix) => ix?.sourceId).filter(Boolean));
    const dataTypes = new Set(["line", "bar", "pie", "area", "scatter", "radar", "gauge", "table", "funnel", "heatmap", "treemap", "sankey"]);
    const phRe = /(TODO|FIXME|TBD|待配置|待补充|未命名|新建组件|测试数据|示例文本)/i;
    const issues = [];

    pages.forEach((pg, pIdx) => {
      const pgName = String(pg?.name || `子页 ${pIdx + 1}`);
      (pg?.widgets || []).forEach((w) => {
        if (!w) return;
        const wName = String(w.title || w.objectName || w.id);
        if (w.type === "ctrl_button") {
          const hasEvt = wiredSources.has(w.id) || (w.events && Object.keys(w.events).length > 0);
          if (!hasEvt) {
            issues.push({
              pageIdx: pIdx, pageName: pgName, widgetId: w.id, widgetName: wName,
              severity: "error", kind: "死按钮", detail: "按钮未绑定任何交互连线或点击事件",
            });
          }
        }
        if (dataTypes.has(w.type)) {
          const ds = String(w.dataset || w.datasetCode || w.dataConfig?.dataset || w.dataConfig?.datasetCode || "").trim();
          const hasStatic = w.dataConfig?.staticValue !== undefined || (Array.isArray(w.dataConfig?.rows) && w.dataConfig.rows.length > 0);
          if (!ds && !hasStatic) {
            issues.push({
              pageIdx: pIdx, pageName: pgName, widgetId: w.id, widgetName: wName,
              severity: "warn", kind: "未绑数据源", detail: `${w.type} 组件未绑定数据集（运行态仅展示演示数据）`,
            });
          }
        }
        const checkStr = `${w.title || ""} ${w.text || ""} ${w.style?.label || ""}`;
        const mPh = checkStr.match(phRe);
        if (mPh) {
          issues.push({
            pageIdx: pIdx, pageName: pgName, widgetId: w.id, widgetName: wName,
            severity: "warn", kind: "残留占位词", detail: `命中未完稿文案「${mPh[0]}」`,
          });
        }
      });
    });

    return {
      ok: true,
      issueCount: issues.length,
      deadButtons: issues.filter((x) => x.kind === "死按钮").length,
      unboundData: issues.filter((x) => x.kind === "未绑数据源").length,
      placeholders: issues.filter((x) => x.kind === "残留占位词").length,
      issues,
    };
  }

  /** 打开「全大屏上线前交付健康体检」弹窗（支持点击跨页直达定位） */
  openScreenPlaceholderAuditModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biPlaceholderAuditModal");
    if (old) old.remove();
    const res = this.auditScreenPlaceholders();
    const mask = document.createElement("div");
    mask.id = "biPlaceholderAuditModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:620px;max-width:95vw;">
        <div class="modal-head">
          <h3>大屏上线前交付体检 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${res.issueCount} 项：死按钮 ${res.deadButtons} · 未绑数 ${res.unboundData} · 占位词 ${res.placeholders})</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bpaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;">
          <div style="max-height:320px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;">
            <table class="data-table" style="width:100%;border-collapse:collapse;font-size:12px;">
              <thead>
                <tr>
                  <th style="width:88px;">子页</th>
                  <th style="width:82px;text-align:center;">隐患类型</th>
                  <th style="width:120px;">组件</th>
                  <th>详情</th>
                  <th style="width:56px;text-align:center;">操作</th>
                </tr>
              </thead>
              <tbody id="bpaBody">
                ${res.issues.length ? res.issues.map((it, i) => `
                  <tr>
                    <td>${esc(it.pageName)}</td>
                    <td style="text-align:center;color:${it.severity === "error" ? "#B91C1C" : "#B45309"};font-weight:600;">${esc(it.kind)}</td>
                    <td>${esc(it.widgetName.slice(0, 14))}</td>
                    <td>${esc(it.detail)}</td>
                    <td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-bpa-go="${i}">定位</button></td>
                  </tr>`).join("") : `<tr><td colspan="5" style="text-align:center;color:#15803D;padding:14px;">✓ 全大屏无死按钮、无未绑定图表与残留占位词</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="bpaOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.querySelectorAll("[data-bpa-go]").forEach((btn) => {
      btn.onclick = () => {
        const it = res.issues[Number(btn.dataset.bpaGo)];
        if (!it) return;
        if (Number(this.activePageIdx || 0) !== it.pageIdx) {
          this.activePageIdx = it.pageIdx;
          this.renderPageTabs?.();
        }
        this.selectedId = it.widgetId;
        this.multiSelected = new Set([it.widgetId]);
        this.renderAll ? this.renderAll() : this.renderCanvas?.();
        this.renderInspector?.();
        close();
      };
    });
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bpaClose").onclick = close;
    mask.querySelector("#bpaOk").onclick = close;
  }

  /**
   * 借鉴 Grafana / Power BI / Qt 主窗体向导：一键按当前画布尺寸铺设零重叠经典指挥大屏整页骨架
   * （executive 标准总览 / quad2x2 四象限 2×2 / cockpit3 三栏指挥舱，单步撤销）
   * @param {object} opts { layout?: 'executive'|'quad2x2'|'cockpit3', theme?: 'light'|'dark', clearCurrent?: boolean }
   */
  generateDashboardSkeleton(opts = {}) {
    if (!this.dashboard?.config) return { ok: false, createdCount: 0 };
    const cfg = this.dashboard.config;
    const cw = Math.max(800, Number(cfg.canvas?.width || cfg.width || 1280));
    const ch = Math.max(540, Number(cfg.canvas?.height || cfg.height || 720));
    const layout = ["executive", "quad2x2", "cockpit3"].includes(opts.layout) ? opts.layout : "executive";
    const isDark = opts.theme === "dark";
    const clearCurrent = Boolean(opts.clearCurrent);

    const cardSt = isDark
      ? { cardBg: "#0F172A", borderColor: "#1E3A8A", borderRadius: 8 }
      : { cardBg: "#FFFFFF", borderColor: "#CBD5E1", borderRadius: 8 };
    const hdrBg = isDark ? "#0F172A" : "#EFF6FF";
    const hdrColor = isDark ? "#F8FAFC" : "#1E3A8A";
    const pad = 16;
    const gap = 12;
    const hdrH = 56;
    const bodyTop = hdrH + gap;
    const bodyH = ch - bodyTop - pad;
    const bodyW = cw - pad * 2;
    const ts = Date.now().toString(36);

    const built = [
      {
        id: `w_sk_hbg_${ts}`, type: "shape", title: "顶部主标题底座", objectName: `skHeaderBg_${ts.slice(-3)}`,
        x: 0, y: 0, w: cw, h: hdrH, zIndex: 1,
        style: { shapeType: "rect", bg: hdrBg, borderColor: cardSt.borderColor, borderWidth: 1, borderRadius: 0 },
      },
      {
        id: `w_sk_ht_${ts}`, type: "text", title: "主标题", text: this.dashboard.name || "综合运行监控大屏", objectName: `skTitle_${ts.slice(-3)}`,
        x: Math.round(cw * 0.2), y: 12, w: Math.round(cw * 0.6), h: 32, zIndex: 2,
        style: { fontSize: 22, bold: true, color: hdrColor, align: "center", transparent: true },
      },
      {
        id: `w_sk_clk_${ts}`, type: "clock", title: "时钟", objectName: `skClock_${ts.slice(-3)}`,
        x: cw - 190, y: 15, w: 174, h: 26, zIndex: 2,
        style: { fontSize: 13, format: "YYYY-MM-DD HH:mm:ss", color: hdrColor, align: "right", transparent: true },
      },
    ];

    let z = 3;
    if (layout === "executive") {
      const kpiH = 92;
      const kpiW = Math.floor((bodyW - gap * 3) / 4);
      ["实时总负荷", "累计发电量", "设备可用率", "告警总数"].forEach((t, i) => {
        const x = pad + i * (kpiW + gap);
        built.push({
          id: `w_sk_k${i}_${ts}`, type: "kpi", title: t, objectName: `skKpi_${i + 1}_${ts.slice(-3)}`,
          x, y: bodyTop, w: i === 3 ? cw - pad - x : kpiW, h: kpiH, zIndex: z++,
          style: { ...cardSt, unit: i === 0 ? "MW" : (i === 1 ? "MWh" : (i === 2 ? "%" : "条")) },
        });
      });
      const midY = bodyTop + kpiH + gap;
      const midH = Math.floor((bodyH - kpiH - gap * 2) * 0.56);
      const halfW = Math.floor((bodyW - gap) / 2);
      built.push({
        id: `w_sk_c1_${ts}`, type: "line", title: "核心趋势监测", objectName: `skLine_${ts.slice(-3)}`,
        x: pad, y: midY, w: halfW, h: midH, zIndex: z++, style: { ...cardSt, smooth: true },
      });
      built.push({
        id: `w_sk_c2_${ts}`, type: "bar", title: "分项对比分析", objectName: `skBar_${ts.slice(-3)}`,
        x: pad + halfW + gap, y: midY, w: cw - pad - (pad + halfW + gap), h: midH, zIndex: z++, style: { ...cardSt },
      });
      const botY = midY + midH + gap;
      built.push({
        id: `w_sk_tbl_${ts}`, type: "table", title: "实时运行明细台账", objectName: `skTable_${ts.slice(-3)}`,
        x: pad, y: botY, w: bodyW, h: Math.max(120, ch - pad - botY), zIndex: z++, style: { ...cardSt },
      });
    } else if (layout === "quad2x2") {
      const halfW = Math.floor((bodyW - gap) / 2);
      const halfH = Math.floor((bodyH - gap) / 2);
      const quads = [
        { type: "line", title: "象限一 · 实时曲线", r: 0, c: 0 },
        { type: "bar", title: "象限二 · 对比柱图", r: 0, c: 1 },
        { type: "pie", title: "象限三 · 结构占比", r: 1, c: 0 },
        { type: "table", title: "象限四 · 异常明细", r: 1, c: 1 },
      ];
      quads.forEach((q, i) => {
        const x = pad + q.c * (halfW + gap);
        const y = bodyTop + q.r * (halfH + gap);
        built.push({
          id: `w_sk_q${i}_${ts}`, type: q.type, title: q.title, objectName: `skQuad_${i + 1}_${ts.slice(-3)}`,
          x, y,
          w: q.c === 1 ? cw - pad - x : halfW,
          h: q.r === 1 ? ch - pad - y : halfH,
          zIndex: z++,
          style: { ...cardSt },
        });
      });
    } else {
      // cockpit3 三栏指挥舱：左 24% 竖向 3 KPI + 中 48% 核心主图与辅图 + 右 28% 告警与明细
      const leftW = Math.round(bodyW * 0.24);
      const rightW = Math.round(bodyW * 0.28);
      const midW = bodyW - leftW - rightW - gap * 2;
      const kH = Math.floor((bodyH - gap * 2) / 3);
      ["关键指标 A", "关键指标 B", "关键指标 C"].forEach((t, i) => {
        const y = bodyTop + i * (kH + gap);
        built.push({
          id: `w_sk_lk${i}_${ts}`, type: "kpi", title: t, objectName: `skLeftKpi_${i + 1}_${ts.slice(-3)}`,
          x: pad, y, w: leftW, h: i === 2 ? ch - pad - y : kH, zIndex: z++, style: { ...cardSt },
        });
      });
      const midX = pad + leftW + gap;
      const mainH = Math.floor((bodyH - gap) * 0.62);
      built.push({
        id: `w_sk_mc1_${ts}`, type: "line", title: "主监控态势曲线", objectName: `skMainChart_${ts.slice(-3)}`,
        x: midX, y: bodyTop, w: midW, h: mainH, zIndex: z++, style: { ...cardSt, smooth: true },
      });
      built.push({
        id: `w_sk_mc2_${ts}`, type: "bar", title: "分时段对比", objectName: `skSubChart_${ts.slice(-3)}`,
        x: midX, y: bodyTop + mainH + gap, w: midW, h: ch - pad - (bodyTop + mainH + gap), zIndex: z++, style: { ...cardSt },
      });
      const rightX = midX + midW + gap;
      built.push({
        id: `w_sk_rt_${ts}`, type: "table", title: "实时告警与处置台账", objectName: `skRightTable_${ts.slice(-3)}`,
        x: rightX, y: bodyTop, w: cw - pad - rightX, h: bodyH, zIndex: z++, style: { ...cardSt },
      });
    }

    this.snapshot(`生成指挥大屏整页骨架 (${layout})`);
    const curPg = (this.pages || [])[Number(this.activePageIdx || 0)];
    if (clearCurrent && curPg) curPg.widgets = [];
    built.forEach((w) => this.widgets.push(w));
    const createdIds = built.map((w) => w.id);
    this.selectedId = createdIds[0] || null;
    this.multiSelected = new Set(createdIds);
    this.renderAll ? this.renderAll() : this.renderCanvas?.();
    this.renderInspector?.();
    showToast(`已一键生成「${layout}」大屏整页骨架（共 ${built.length} 个组件）`, "ok");
    return { ok: true, layout, createdCount: built.length, createdIds };
  }

  /** 打开「一键生成经典指挥大屏整页骨架」弹窗 */
  openDashboardSkeletonModal() {
    if (!this.dashboard) return;
    const old = document.getElementById("biDashSkeletonModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biDashSkeletonModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>一键生成经典指挥大屏整页骨架</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bdskClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>经典布局骨架</span>
            <select id="bdskLayout" class="input-sm">
              <option value="executive" selected>标准总览骨架（顶标 + 4 KPI + 左折线右柱图 + 底台账）</option>
              <option value="quad2x2">四象限 2×2 监测骨架（顶标 + 4 象限等分图表）</option>
              <option value="cockpit3">三栏指挥舱骨架（左 3 KPI + 中主副图 + 右告警表）</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span>配色风格</span>
            <select id="bdskTheme" class="input-sm">
              <option value="light" selected>浅色清晰报表风</option>
              <option value="dark">深蓝暗夜指挥大屏风</option>
            </select>
          </label>
          <label style="display:flex;align-items:center;gap:6px;">
            <input type="checkbox" id="bdskClear" /> 先清空本页已有组件再铺设骨架（可 Ctrl+Z 撤销）
          </label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="bdskCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="bdskRun">生成骨架</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const clrChk = mask.querySelector("#bdskClear");
    const runBtn = mask.querySelector("#bdskRun");
    const cancelBtn = mask.querySelector("#bdskCancel");
    clrChk.onchange = () => {
      runBtn.textContent = clrChk.checked ? "确认清空并生成" : "生成骨架";
      runBtn.className = clrChk.checked ? "btn btn-xs btn-danger" : "btn btn-xs btn-primary";
      if (clrChk.checked) cancelBtn.focus();
    };
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bdskClose").onclick = close;
    cancelBtn.onclick = close;
    runBtn.onclick = () => {
      const res = this.generateDashboardSkeleton({
        layout: mask.querySelector("#bdskLayout").value,
        theme: mask.querySelector("#bdskTheme").value,
        clearCurrent: clrChk.checked,
      });
      if (res.ok) close();
    };
  }

  /**
   * 借鉴 Qt / 专业排版工具：一键互换恰好选中的 2 个同层级未锁定组件的位置（在弹性布局内同步互换 layoutOrder）
   */
  swapSelectedWidgets() {
    const ids = this.multiSelected && this.multiSelected.size === 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length !== 2) {
      showToast("请先选中恰好 2 个未锁定组件再互换位置", "info");
      return false;
    }
    const [a, b] = list;
    if ((a.parentId || null) !== (b.parentId || null)) {
      showToast("仅支持同层级下的两个组件互换位置", "info");
      return false;
    }
    this.snapshot("互换两组件位置");
    const ax = a.x; const ay = a.y; const ao = a.layoutOrder;
    a.x = b.x; a.y = b.y;
    b.x = ax; b.y = ay;
    if (ao !== undefined || b.layoutOrder !== undefined) {
      a.layoutOrder = b.layoutOrder;
      b.layoutOrder = ao;
    }
    this._patchWidgetGeomDom?.(a);
    this._patchWidgetGeomDom?.(b);
    if (a.parentId) this.renderCanvas?.();
    this.renderInspector?.();
    this._syncBottomStatusBar?.();
    showToast(`已互换「${a.title || a.id}」与「${b.title || b.id}」位置`, "ok");
    return true;
  }

  /**
   * 借鉴 Qt `.ui` 模块跨工程复用：将当前选中组件子树（含容器后代、内部信号-槽与引用到的本屏变量）导出为标准 JSON 片段
   */
  exportSelectionFragment() {
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    if (!rawIds.length) return null;
    const allIds = this._collectWithDescendants(rawIds);
    const widgets = (this.widgets || [])
      .filter((w) => allIds.has(w.id))
      .map((w) => {
        const cp = JSON.parse(JSON.stringify(w));
        if (cp.parentId && !allIds.has(cp.parentId)) {
          delete cp.parentId;
          delete cp.parentTab;
        }
        return cp;
      });
    if (!widgets.length) return null;
    const interactions = (this.dashboard?.config?.interactions || [])
      .filter((ix) => ix && allIds.has(ix.sourceId) && allIds.has(ix.targetId))
      .map((ix) => JSON.parse(JSON.stringify(ix)));
    const allVars = this.dashboard?.config?.vars || {};
    const vars = {};
    widgets.forEach((w) => {
      const bv = String(w.style?.bindVar || "").trim();
      if (bv && !bv.startsWith("global.") && Object.prototype.hasOwnProperty.call(allVars, bv)) {
        vars[bv] = allVars[bv];
      }
    });
    return { format: "report_bi_fragment_v1", exportedAt: Date.now(), widgets, interactions, vars };
  }

  /**
   * 将局部 JSON 组件片段安全导入至当前子页（自动重分配 ID/parentId/objectName 零冲突、同步合并变量与内部联动）
   * @param {object} frag
   */
  importSelectionFragment(frag) {
    if (!frag || !Array.isArray(frag.widgets) || !frag.widgets.length || !this.dashboard?.config) return null;
    this.snapshot(`导入组件片段 (${frag.widgets.length} 项)`);
    const idMap = new Map();
    const grpMap = new Map();
    const ts = Date.now().toString(36);
    let maxZ = Math.max(1, ...(this.widgets || []).map((x) => Number(x.zIndex || 1)));
    const usedObjNames = new Set(
      (this.pages || []).flatMap((p) => (p.widgets || []).map((x) => x.objectName).filter(Boolean))
    );
    const allocObjName = (base) => {
      if (!base) return undefined;
      if (!usedObjNames.has(base)) { usedObjNames.add(base); return base; }
      let k = 2;
      let cand = `${base}_${k}`;
      while (usedObjNames.has(cand)) cand = `${base}_${++k}`;
      usedObjNames.add(cand);
      return cand;
    };

    frag.widgets.forEach((src, i) => {
      idMap.set(src.id, `w_${ts}_imp${i}_${Math.random().toString(36).slice(2, 5)}`);
      if (src.groupId && !grpMap.has(src.groupId)) grpMap.set(src.groupId, `grp_${ts}_imp${i}`);
    });

    const topIds = [];
    const importedIds = [];
    frag.widgets.forEach((src) => {
      const cp = JSON.parse(JSON.stringify(src));
      cp.id = idMap.get(src.id);
      if (cp.parentId && idMap.has(cp.parentId)) {
        cp.parentId = idMap.get(cp.parentId);
      } else {
        delete cp.parentId;
        delete cp.parentTab;
        cp.x = Math.max(0, Math.round(Number(cp.x || 0) + 20));
        cp.y = Math.max(0, Math.round(Number(cp.y || 0) + 20));
        topIds.push(cp.id);
      }
      if (cp.groupId && grpMap.has(cp.groupId)) cp.groupId = grpMap.get(cp.groupId);
      if (cp.objectName) cp.objectName = allocObjName(cp.objectName);
      cp.zIndex = ++maxZ;
      this.widgets.push(cp);
      importedIds.push(cp.id);
    });

    let importedIx = 0;
    if (Array.isArray(frag.interactions) && frag.interactions.length) {
      this.dashboard.config.interactions = this.dashboard.config.interactions || [];
      frag.interactions.forEach((ix, idx) => {
        if (ix && idMap.has(ix.sourceId) && idMap.has(ix.targetId)) {
          const cIx = JSON.parse(JSON.stringify(ix));
          cIx.id = `ix_${ts}_imp${idx}_${Math.random().toString(36).slice(2, 4)}`;
          cIx.sourceId = idMap.get(ix.sourceId);
          cIx.targetId = idMap.get(ix.targetId);
          this.dashboard.config.interactions.push(cIx);
          importedIx++;
        }
      });
    }

    if (frag.vars && typeof frag.vars === "object") {
      this.dashboard.config.vars = this.dashboard.config.vars || {};
      Object.entries(frag.vars).forEach(([k, v]) => {
        if (!Object.prototype.hasOwnProperty.call(this.dashboard.config.vars, k)) {
          this.dashboard.config.vars[k] = v;
        }
      });
    }

    this.selectedId = topIds[0] || importedIds[0] || null;
    this.multiSelected = topIds.length >= 2 ? new Set(topIds) : new Set();
    this.renderAll?.();
    return { importedCount: importedIds.length, importedIx, topIds };
  }

  /** 打开组件子树 JSON 导出/导入弹窗 */
  openFragmentIoModal(mode = "export") {
    const isExp = mode === "export";
    const frag = isExp ? this.exportSelectionFragment() : null;
    if (isExp && !frag) { showToast("请先选中要导出的组件", "info"); return; }
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("biFragIoModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biFragIoModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:560px;max-width:94vw;">
        <div class="modal-head">
          <h3>${isExp ? `导出局部组件片段 (${frag.widgets.length} 项)` : "导入局部组件片段 (JSON)"}</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="fiClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;">
          <textarea class="ctrl-input mono" id="fiJsonText" rows="12" ${isExp ? "readonly" : ""} style="width:100%;box-sizing:border-box;font-size:11.5px;line-height:1.45;resize:vertical;" placeholder='粘贴从其他大屏导出的 {"format":"report_bi_fragment_v1","widgets":[...]} JSON 片段...'>${isExp ? escH(JSON.stringify(frag, null, 2)) : ""}</textarea>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="fiCancel">关闭</button>
          ${isExp
            ? `<button type="button" class="btn btn-xs" id="fiCopy">复制 JSON</button><button type="button" class="btn btn-xs btn-primary" id="fiDownload">下载 .json</button>`
            : `<button type="button" class="btn btn-xs btn-primary" id="fiImport">解析并导入到当前页</button>`}
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#fiClose").onclick = close;
    mask.querySelector("#fiCancel").onclick = close;
    if (isExp) {
      mask.querySelector("#fiCopy").onclick = () => {
        const txt = mask.querySelector("#fiJsonText").value;
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).catch(() => {});
        showToast("已复制组件片段 JSON", "ok");
      };
      mask.querySelector("#fiDownload").onclick = () => {
        const txt = mask.querySelector("#fiJsonText").value;
        const blob = new Blob([txt], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `widget_fragment_${Date.now().toString(36)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast("已下载组件片段 JSON 文件", "ok");
      };
    } else {
      mask.querySelector("#fiImport").onclick = () => {
        try {
          const parsed = JSON.parse(mask.querySelector("#fiJsonText").value.trim());
          const res = this.importSelectionFragment(parsed);
          if (!res) { showToast("JSON 缺少有效 widgets 数组", "warn"); return; }
          close();
          showToast(`已导入 ${res.importedCount} 个组件与 ${res.importedIx} 条内部联动`, "ok");
        } catch {
          showToast("JSON 格式无效，请检查内容", "danger");
        }
      };
    }
  }

  /**
   * 借鉴 Qt Designer 批量属性表格：原子批量应用一组组件属性补丁（标题/对象名/X/Y/W/H/绑定变量/锁定），单条撤销快照
   * @param {Array<{id:string,title?:string,objectName?:string,x?:number,y?:number,w?:number,h?:number,bindVar?:string,locked?:boolean}>} patches
   */
  applyBulkPropertyEdits(patches) {
    if (!Array.isArray(patches) || !patches.length) return { changed: 0, errors: [] };
    const ws = this.widgets || [];
    const byId = new Map(ws.map((w) => [w.id, w]));
    const errors = [];
    const seenObjNames = new Set();
    const validPatches = [];

    patches.forEach((p) => {
      const w = byId.get(p?.id);
      if (!w) return;
      const objN = String(p.objectName ?? "").trim();
      if (objN) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(objN)) {
          errors.push(`组件 ${w.title || w.id} 对象名「${objN}」非法`);
          return;
        }
        if (seenObjNames.has(objN)) {
          errors.push(`对象名「${objN}」重复`);
          return;
        }
        seenObjNames.add(objN);
      }
      validPatches.push({ w, p, objN });
    });
    if (errors.length) return { changed: 0, errors };

    let changed = 0;
    const diffs = [];
    validPatches.forEach(({ w, p, objN }) => {
      const nextTitle = String(p.title ?? w.title ?? "");
      const nextX = Math.max(0, Math.round(Number(p.x ?? w.x ?? 0)));
      const nextY = Math.max(0, Math.round(Number(p.y ?? w.y ?? 0)));
      const nextW = Math.max(24, Math.round(Number(p.w ?? w.w ?? 100)));
      const nextH = Math.max(20, Math.round(Number(p.h ?? w.h ?? 40)));
      const nextBindVar = String(p.bindVar ?? "").trim();
      const nextLocked = Boolean(p.locked);
      const curObjN = String(w.objectName || "");
      const curBindVar = String(w.style?.bindVar || "");
      if (
        nextTitle !== String(w.title || "") ||
        objN !== curObjN ||
        nextX !== Number(w.x || 0) ||
        nextY !== Number(w.y || 0) ||
        nextW !== Number(w.w || 0) ||
        nextH !== Number(w.h || 0) ||
        nextBindVar !== curBindVar ||
        nextLocked !== Boolean(w.locked)
      ) {
        diffs.push({ w, nextTitle, objN, nextX, nextY, nextW, nextH, nextBindVar, nextLocked });
      }
    });
    if (!diffs.length) return { changed: 0, errors: [] };

    this.snapshot(`批量表格编辑 ${diffs.length} 个组件属性`);
    diffs.forEach(({ w, nextTitle, objN, nextX, nextY, nextW, nextH, nextBindVar, nextLocked }) => {
      w.title = nextTitle;
      if (objN) w.objectName = objN;
      else delete w.objectName;
      w.x = nextX;
      w.y = nextY;
      w.w = nextW;
      w.h = nextH;
      w.style = w.style || {};
      if (nextBindVar) w.style.bindVar = nextBindVar;
      else delete w.style.bindVar;
      w.locked = nextLocked;
      changed++;
    });
    this.renderAll?.();
    return { changed, errors: [] };
  }

  /** 打开 Qt 风格「批量组件属性表格编辑器」（无缝内嵌单元格控件，一屏批改全部坐标/尺寸/对象名/绑定变量） */
  openBulkPropertyTableModal(selectedOnly = false) {
    const ws = this.widgets || [];
    if (!ws.length) { showToast("当前子页暂无组件", "info"); return; }
    const list = selectedOnly && this.multiSelected && this.multiSelected.size >= 2
      ? ws.filter((w) => this.multiSelected.has(w.id))
      : ws;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const varNames = Object.keys(this.dashboard?.config?.vars || {});
    const old = document.getElementById("biBulkPropModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biBulkPropModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:860px;max-width:96vw;">
        <div class="modal-head">
          <h3>批量组件属性表 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${list.length} 项)</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="bptClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 10px;max-height:66vh;overflow:auto;">
          <datalist id="bptVarList">${varNames.map((v) => `<option value="${escH(v)}"></option>`).join("")}</datalist>
          <table class="bi-bulk-tbl">
            <thead>
              <tr>
                <th style="width:92px;">类型</th>
                <th style="width:140px;">标题</th>
                <th style="width:118px;">对象名</th>
                <th style="width:62px;">X</th>
                <th style="width:62px;">Y</th>
                <th style="width:62px;">W</th>
                <th style="width:62px;">H</th>
                <th style="width:118px;">绑定变量</th>
                <th style="width:44px;text-align:center;">锁</th>
              </tr>
            </thead>
            <tbody>
              ${list.map((w) => `
                <tr data-bpt-id="${escH(w.id)}">
                  <td class="mono" style="padding:0 6px;color:var(--text-secondary);font-size:11px;">${escH(w.type)}</td>
                  <td><input class="bi-bulk-inp" data-k="title" value="${escH(w.title || "")}" /></td>
                  <td><input class="bi-bulk-inp mono" data-k="objectName" value="${escH(w.objectName || "")}" placeholder="—" /></td>
                  <td><input type="number" class="bi-bulk-inp mono num" data-k="x" value="${Math.round(w.x || 0)}" /></td>
                  <td><input type="number" class="bi-bulk-inp mono num" data-k="y" value="${Math.round(w.y || 0)}" /></td>
                  <td><input type="number" class="bi-bulk-inp mono num" data-k="w" value="${Math.round(w.w || 100)}" /></td>
                  <td><input type="number" class="bi-bulk-inp mono num" data-k="h" value="${Math.round(w.h || 40)}" /></td>
                  <td><input class="bi-bulk-inp mono" data-k="bindVar" list="bptVarList" value="${escH(w.style?.bindVar || "")}" placeholder="—" /></td>
                  <td style="text-align:center;"><input type="checkbox" data-k="locked" ${w.locked ? "checked" : ""} /></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <span id="bptErrTip" style="font-size:11.5px;color:var(--danger);"></span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="bptCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="bptApply">应用全部修改</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#bptClose").onclick = close;
    mask.querySelector("#bptCancel").onclick = close;
    mask.querySelector("#bptApply").onclick = () => {
      const patches = [...mask.querySelectorAll("tbody tr[data-bpt-id]")].map((tr) => ({
        id: tr.dataset.bptId,
        title: tr.querySelector('[data-k="title"]').value,
        objectName: tr.querySelector('[data-k="objectName"]').value,
        x: Number(tr.querySelector('[data-k="x"]').value),
        y: Number(tr.querySelector('[data-k="y"]').value),
        w: Number(tr.querySelector('[data-k="w"]').value),
        h: Number(tr.querySelector('[data-k="h"]').value),
        bindVar: tr.querySelector('[data-k="bindVar"]').value,
        locked: tr.querySelector('[data-k="locked"]').checked,
      }));
      const res = this.applyBulkPropertyEdits(patches);
      if (res.errors.length) {
        mask.querySelector("#bptErrTip").textContent = res.errors[0];
        return;
      }
      close();
      if (res.changed > 0) showToast(`已批量更新 ${res.changed} 个组件属性`, "ok");
      else showToast("未检测到属性变更", "info");
    };
  }

  /**
   * 借鉴 Qt Designer / 专业排版工具：一键切换画布分辨率并按比例同步缩放全屏所有子页组件坐标、尺寸与参考线
   * @param {number} nextW 目标画布宽
   * @param {number} nextH 目标画布高
   * @param {boolean} scaleWidgets 是否同步等比缩放全部组件坐标与尺寸
   */
  scaleCanvasAndWidgets(nextW, nextH, scaleWidgets = true) {
    if (!this.dashboard?.config) return null;
    const nw = Math.max(320, Math.min(7680, Math.round(Number(nextW) || 1280)));
    const nh = Math.max(240, Math.min(4320, Math.round(Number(nextH) || 740)));
    const canvas = (this.dashboard.config.canvas = this.dashboard.config.canvas || { width: 1280, height: 740 });
    const oldW = Math.max(200, Number(canvas.width || 1280));
    const oldH = Math.max(150, Number(canvas.height || 740));
    if (nw === oldW && nh === oldH) return { oldW, oldH, nextW: nw, nextH: nh, scaledCount: 0 };

    const sx = nw / oldW;
    const sy = nh / oldH;
    this.snapshot(`调整画布分辨率 ${oldW}×${oldH} → ${nw}×${nh}`);
    canvas.width = nw;
    canvas.height = nh;
    let scaledCount = 0;

    if (scaleWidgets) {
      (this.pages || []).forEach((pg) => {
        (pg.widgets || []).forEach((w) => {
          w.x = Math.max(0, Math.round(Number(w.x || 0) * sx));
          w.y = Math.max(0, Math.round(Number(w.y || 0) * sy));
          w.w = Math.max(24, Math.round(Number(w.w || 100) * sx));
          w.h = Math.max(20, Math.round(Number(w.h || 40) * sy));
          scaledCount++;
        });
      });
      if (this.dashboard.config.guides) {
        if (Array.isArray(this.dashboard.config.guides.v)) {
          this.dashboard.config.guides.v = this.dashboard.config.guides.v.map((v) => Math.round(Number(v) * sx));
        }
        if (Array.isArray(this.dashboard.config.guides.h)) {
          this.dashboard.config.guides.h = this.dashboard.config.guides.h.map((h) => Math.round(Number(h) * sy));
        }
      }
    }
    this.renderAll?.();
    this.applyCanvasScale?.({ recalcFit: this.zoomMode === "fit", resetScroll: false });
    this._syncBottomStatusBar?.();
    return { oldW, oldH, nextW: nw, nextH: nh, scaledCount };
  }

  /** 弹出全选择题「画布分辨率与组件等比缩放」配置窗 */
  openCanvasScaleModal() {
    if (!this.dashboard?.config) return;
    const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
    const curKey = `${c.width || 1280}x${c.height || 740}`;
    const presets = [
      { value: "1280x740", label: "1280 × 740（默认宽屏）" },
      { value: "1600x900", label: "1600 × 900（HD+ 宽屏）" },
      { value: "1920x1080", label: "1920 × 1080（全高清 1080P）" },
      { value: "2560x1440", label: "2560 × 1440（2K 指挥大屏）" },
      { value: "3840x2160", label: "3840 × 2160（4K 超清大屏）" },
      { value: "1080x1920", label: "1080 × 1920（竖屏展板）" },
    ];
    if (!presets.some((p) => p.value === curKey)) {
      presets.unshift({ value: curKey, label: `${c.width} × ${c.height}（当前分辨率）` });
    }
    openQuickFormModal({
      title: `画布分辨率与等比缩放（当前 ${c.width}×${c.height}）`,
      okText: "应用分辨率",
      fields: [
        { name: "preset", label: "目标分辨率", type: "select", value: curKey, options: presets },
        {
          name: "scaleWidgets",
          label: "组件适配",
          type: "select",
          value: "yes",
          options: [
            { value: "yes", label: "按比例自动缩放全屏全部组件坐标与尺寸" },
            { value: "no", label: "仅改变画布边界，保持组件原像素位置" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const [wS, hS] = String(vals.preset || "1280x740").split("x");
        const res = this.scaleCanvasAndWidgets(Number(wS), Number(hS), vals.scaleWidgets !== "no");
        if (res) {
          showToast(
            vals.scaleWidgets !== "no"
              ? `画布已调整为 ${res.nextW}×${res.nextH}，并等比缩放 ${res.scaledCount} 个组件`
              : `画布已调整为 ${res.nextW}×${res.nextH}`,
            "ok"
          );
        }
      },
    });
  }

  /** 图层 Z-Order 快捷键统一入口（Ctrl+] 上移 / Ctrl+[ 下移 / Ctrl+Shift+] 置顶 / Ctrl+Shift+[ 置底） */
  adjustSelectionZOrder(mode = "up") {
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const selList = (this.widgets || []).filter((w) => rawIds.includes(w.id));
    if (!selList.length) return 0;
    const labels = { up: "上移一层", down: "下移一层", top: "置于顶层", bottom: "置于底层" };
    this.snapshot(labels[mode] || "调整图层层级");
    if (mode === "up") {
      selList.forEach((it) => { it.zIndex = Number(it.zIndex || 1) + 1; this._patchWidgetGeomDom?.(it); });
    } else if (mode === "down") {
      selList.forEach((it) => { it.zIndex = Math.max(1, Number(it.zIndex || 1) - 1); this._patchWidgetGeomDom?.(it); });
    } else if (mode === "top") {
      let topZ = Math.max(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 1);
      selList.forEach((it) => { it.zIndex = ++topZ; this._patchWidgetGeomDom?.(it); });
    } else if (mode === "bottom") {
      const minZ = Math.max(1, Math.min(...(this.widgets || []).map((x) => Number(x.zIndex || 1)), 2) - 1);
      selList.forEach((it) => { it.zIndex = minZ; this._patchWidgetGeomDom?.(it); });
    }
    this.renderLayers?.();
    return selList.length;
  }

  /**
   * 借鉴 Qt / CAD 矩阵阵列克隆：以选中组件（含容器后代与内部联动）为基准，在画布按 R行×C列 + 精确间距批量生成对齐阵列
   * @param {object} baseWidget
   * @param {{rows?:number,cols?:number,gapX?:number,gapY?:number}} opts
   */
  duplicateWidgetArray(baseWidget = null, opts = {}) {
    const baseW = baseWidget || this.selectedWidget;
    if (!baseW) return null;
    const rows = Math.max(1, Math.min(8, Math.round(Number(opts.rows || 1))));
    const cols = Math.max(1, Math.min(8, Math.round(Number(opts.cols || 3))));
    const totalCells = rows * cols;
    if (totalCells <= 1 || totalCells > 48) return null;
    const gapX = Math.max(0, Math.round(Number(opts.gapX ?? 12)));
    const gapY = Math.max(0, Math.round(Number(opts.gapY ?? 12)));

    const allIds = this._collectWithDescendants([baseW.id]);
    const srcList = (this.widgets || []).filter((x) => allIds.has(x.id));
    if (!srcList.length) return null;

    this.snapshot(`矩阵阵列克隆 ${rows}×${cols}`);
    let maxZ = Math.max(1, ...(this.widgets || []).map((x) => Number(x.zIndex || 1)));
    const usedObjNames = new Set(
      (this.pages || []).flatMap((p) => (p.widgets || []).map((x) => x.objectName).filter(Boolean))
    );
    const allocObjName = (base) => {
      if (!base) return undefined;
      const stem = String(base).replace(/_\d+$/, "");
      let seq = 2;
      let cand = `${stem}_${seq}`;
      while (usedObjNames.has(cand)) cand = `${stem}_${++seq}`;
      usedObjNames.add(cand);
      return cand;
    };

    const ts = Date.now().toString(36);
    const createdRootIds = [];
    let createdCount = 0;
    const ixList = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : null;
    const baseInternalIx = ixList
      ? ixList.filter((ix) => ix && allIds.has(ix.sourceId) && allIds.has(ix.targetId))
      : [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r === 0 && c === 0) continue;
        const idMap = new Map();
        const grpMap = new Map();
        srcList.forEach((src, i) => {
          idMap.set(src.id, `w_${ts}_a${r}x${c}_${i}_${Math.random().toString(36).slice(2, 4)}`);
          if (src.groupId && !grpMap.has(src.groupId)) grpMap.set(src.groupId, `grp_${ts}_a${r}x${c}_${i}`);
        });
        const dx = c * (Number(baseW.w || 160) + gapX);
        const dy = r * (Number(baseW.h || 80) + gapY);
        srcList.forEach((src) => {
          const dup = JSON.parse(JSON.stringify(src));
          dup.id = idMap.get(src.id);
          if (src.id === baseW.id) {
            dup.x = Math.max(0, Math.round(Number(baseW.x || 0) + dx));
            dup.y = Math.max(0, Math.round(Number(baseW.y || 0) + dy));
            createdRootIds.push(dup.id);
          }
          if (dup.parentId && idMap.has(dup.parentId)) dup.parentId = idMap.get(dup.parentId);
          if (dup.groupId && grpMap.has(dup.groupId)) dup.groupId = grpMap.get(dup.groupId);
          if (dup.objectName) dup.objectName = allocObjName(dup.objectName);
          dup.zIndex = ++maxZ;
          this.widgets.push(dup);
          createdCount++;
        });
        if (ixList && baseInternalIx.length) {
          baseInternalIx.forEach((ix, idx) => {
            const cIx = JSON.parse(JSON.stringify(ix));
            cIx.id = `ix_${ts}_a${r}x${c}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
            cIx.sourceId = idMap.get(ix.sourceId);
            cIx.targetId = idMap.get(ix.targetId);
            ixList.push(cIx);
          });
        }
      }
    }

    this.selectedId = baseW.id;
    this.multiSelected = new Set([baseW.id, ...createdRootIds]);
    this.renderAll?.();
    return { totalCells, createdRootIds, createdCount };
  }

  /** 弹出全选择题「矩阵阵列克隆」配置窗 */
  openDuplicateArrayModal(baseWidget = null) {
    const w = baseWidget || this.selectedWidget;
    if (!w) { showToast("请先选中要阵列克隆的基准组件", "info"); return; }
    const countOpts = (max) => Array.from({ length: max }, (_, i) => ({ value: String(i + 1), label: `${i + 1}` }));
    const gapOpts = [
      { value: "0", label: "0 px（紧贴）" },
      { value: "8", label: "8 px" },
      { value: "12", label: "12 px（推荐）" },
      { value: "16", label: "16 px" },
      { value: "24", label: "24 px" },
    ];
    openQuickFormModal({
      title: `矩阵阵列克隆：${String(w.title || w.type).slice(0, 16)}`,
      okText: "生成阵列",
      fields: [
        { name: "rows", label: "行数 (R)", type: "select", value: "2", options: countOpts(6) },
        { name: "cols", label: "列数 (C)", type: "select", value: "3", options: countOpts(8) },
        { name: "gapX", label: "水平间距", type: "select", value: "12", options: gapOpts },
        { name: "gapY", label: "垂直间距", type: "select", value: "12", options: gapOpts },
      ],
      onConfirm: (vals) => {
        const res = this.duplicateWidgetArray(w, {
          rows: Number(vals.rows || 1),
          cols: Number(vals.cols || 2),
          gapX: Number(vals.gapX ?? 12),
          gapY: Number(vals.gapY ?? 12),
        });
        if (res) showToast(`已生成 ${vals.rows}×${vals.cols} 矩阵阵列（新增 ${res.createdRootIds.length} 组）`, "ok");
        else showToast("行列乘积须在 2 ~ 48 之间", "info");
      },
    });
  }

  /**
   * 借鉴 Qt Designer 工程命名规范：一键为当前页所有未命名 objectName 的组件按类型标准前缀自动编号分配合法对象名（绝不覆盖已有对象名）
   */
  autoAssignObjectNames() {
    const pages = this.pages || [];
    const curWs = this.widgets || [];
    if (!curWs.length) return 0;
    const PREFIX_MAP = {
      ctrl_button: "btn",
      ctrl_input: "inp",
      ctrl_select: "sel",
      ctrl_spinbox: "spin",
      ctrl_slider: "slider",
      ctrl_switch: "sw",
      ctrl_checkbox: "chk",
      ctrl_radio: "rad",
      ctrl_date: "date",
      ctrl_dialog: "dlg",
      ctrl_groupbox: "grp",
      ctrl_tab_container: "tab",
      ctrl_stack_container: "stack",
      ctrl_layout_box: "box",
      ctrl_splitter: "split",
      ctrl_log_console: "log",
      ctrl_label: "lbl",
      kpi: "kpi",
      table: "tbl",
      title: "title",
      image: "img",
      line: "chartLine",
      bar: "chartBar",
      pie: "chartPie",
      gauge: "gauge",
      radar: "chartRadar",
    };
    const used = new Set(pages.flatMap((p) => (p.widgets || []).map((w) => w.objectName).filter(Boolean)));
    const pending = curWs.filter((w) => !String(w.objectName || "").trim());
    if (!pending.length) return 0;

    this.snapshot(`批量规范化 ${pending.length} 个组件对象名`);
    pending.forEach((w) => {
      const pfx = PREFIX_MAP[w.type] || (String(w.type || "").startsWith("ctrl_") ? "ctrl" : "wgt");
      let seq = 1;
      let cand = `${pfx}_${seq}`;
      while (used.has(cand)) cand = `${pfx}_${++seq}`;
      used.add(cand);
      w.objectName = cand;
    });
    this.renderLayers?.();
    this.renderInspector?.();
    return pending.length;
  }

  /**
   * 借鉴 Qt / 矢量排版「选区水平/垂直镜像翻转」：以整体包围盒中心轴对称互换多选各组件位置（尺寸不变）
   * @param {"h"|"v"} axis
   */
  flipSelectionLayout(axis = "h") {
    const ids = this.multiSelected && this.multiSelected.size >= 2 ? [...this.multiSelected] : [];
    const list = (this.widgets || []).filter((w) => ids.includes(w.id) && !w.locked);
    if (list.length < 2) return 0;
    const isH = axis !== "v";
    const minX = Math.min(...list.map((w) => Number(w.x || 0)));
    const maxX = Math.max(...list.map((w) => Number(w.x || 0) + Number(w.w || 0)));
    const minY = Math.min(...list.map((w) => Number(w.y || 0)));
    const maxY = Math.max(...list.map((w) => Number(w.y || 0) + Number(w.h || 0)));
    this.snapshot(isH ? "选区水平镜像翻转" : "选区垂直镜像翻转");
    list.forEach((w) => {
      if (isH) w.x = Math.max(0, Math.round(minX + maxX - (Number(w.x || 0) + Number(w.w || 0))));
      else w.y = Math.max(0, Math.round(minY + maxY - (Number(w.y || 0) + Number(w.h || 0))));
      this._patchWidgetGeomDom?.(w);
    });
    this.renderInspector?.();
    this._syncBottomStatusBar?.();
    showToast(isH ? `已左右镜像翻转 ${list.length} 个组件` : `已上下镜像翻转 ${list.length} 个组件`, "ok");
    return list.length;
  }

  /** 收集与指定组件通过信号-槽直连的上下游关联组件（支持跨子页查找） */
  _findConnectedPeerWidgets(widgetId) {
    const ixList = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    const pages = this.pages || [];
    const locateInfo = (wid) => {
      for (let pi = 0; pi < pages.length; pi++) {
        const hit = (pages[pi].widgets || []).find((x) => x.id === wid);
        if (hit) return { pageIdx: pi, widget: hit };
      }
      return null;
    };
    const seen = new Set();
    const peers = [];
    ixList.forEach((ix) => {
      if (!ix) return;
      if (ix.sourceId === widgetId && ix.targetId && ix.targetId !== widgetId && !seen.has(`out:${ix.targetId}`)) {
        const info = locateInfo(ix.targetId);
        if (info) {
          seen.add(`out:${ix.targetId}`);
          peers.push({ dir: "out", pageIdx: info.pageIdx, widget: info.widget });
        }
      } else if (ix.targetId === widgetId && ix.sourceId && ix.sourceId !== widgetId && !seen.has(`in:${ix.sourceId}`)) {
        const info = locateInfo(ix.sourceId);
        if (info) {
          seen.add(`in:${ix.sourceId}`);
          peers.push({ dir: "in", pageIdx: info.pageIdx, widget: info.widget });
        }
      }
    });
    return peers;
  }

  /**
   * 借鉴 Qt Designer 键盘 Tab/Shift+Tab 顺次切焦：按阅读序（先 Y 后 X）在当前页可见组件间循环切换选中
   * @param {number} step 1=下一个，-1=上一个
   */
  cycleWidgetSelection(step = 1) {
    let pool = (this.widgets || []).filter((w) => w.visible !== false);
    if (this.activeDesignDialogId) {
      const dlgScope = this._collectWithDescendants([this.activeDesignDialogId]);
      pool = pool.filter((w) => dlgScope.has(w.id));
    } else {
      pool = pool.filter((w) => !this._findOwningDialogId?.(w) && w.type !== "ctrl_dialog");
    }
    if (!pool.length) return null;
    pool.sort((a, b) => {
      const ry = Math.round(Number(a.y || 0) / 16) - Math.round(Number(b.y || 0) / 16);
      if (ry !== 0) return ry;
      return Number(a.x || 0) - Number(b.x || 0);
    });
    const curIdx = pool.findIndex((w) => w.id === this.selectedId);
    const nextIdx = curIdx < 0
      ? (step >= 0 ? 0 : pool.length - 1)
      : (curIdx + (step >= 0 ? 1 : -1) + pool.length) % pool.length;
    const nextW = pool[nextIdx];
    this.selectedId = nextW.id;
    this.multiSelected.clear();
    this._syncSelectionVisuals?.();
    this.renderLayers?.();
    this.renderInspector?.();
    return nextW;
  }

  /** 一键解锁当前页全部已锁定组件（带撤销快照） */
  unlockAllWidgets() {
    const lockedWs = (this.widgets || []).filter((w) => Boolean(w.locked));
    if (!lockedWs.length) return 0;
    this.snapshot(`解锁 ${lockedWs.length} 个锁定组件`);
    lockedWs.forEach((w) => { w.locked = false; });
    this.renderAll?.();
    showToast(`已解锁 ${lockedWs.length} 个组件`, "ok");
    return lockedWs.length;
  }

  /**
   * 借鉴 Qt StyleSheet (QSS) 外观复用：读写个人组件外观样式预设库（持久化到 localStorage）
   */
  _loadStylePresets() {
    try {
      const raw = localStorage.getItem("report_bi_style_presets_v1");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  _persistStylePresets(list) {
    try {
      localStorage.setItem("report_bi_style_presets_v1", JSON.stringify(list || []));
    } catch { /* ignore */ }
  }

  _saveWidgetStylePreset(name, w = null) {
    const src = w || this.selectedWidget;
    const nm = String(name || "").trim().slice(0, 32);
    if (!src || !nm) return null;
    const VISUAL_KEYS = [
      "frame", "transparent", "bg", "color", "borderColor", "borderWidth",
      "borderRadius", "fontSize", "fontWeight", "showHeader", "padding", "shadow", "theme",
    ];
    const picked = {};
    VISUAL_KEYS.forEach((k) => {
      if (src.style && src.style[k] !== undefined && src.style[k] !== "") picked[k] = src.style[k];
    });
    const list = this._loadStylePresets();
    const item = { name: nm, style: picked, savedAt: Date.now() };
    const existIdx = list.findIndex((x) => x.name === nm);
    if (existIdx >= 0) list[existIdx] = item;
    else list.unshift(item);
    this._persistStylePresets(list.slice(0, 30));
    return item;
  }

  _applyStylePresetToSelection(preset) {
    if (!preset?.style) return 0;
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    const targets = (this.widgets || []).filter((w) => rawIds.includes(w.id));
    if (!targets.length) return 0;
    this.snapshot(`套用外观预设：${preset.name}`);
    targets.forEach((w) => {
      w.style = { ...(w.style || {}), ...JSON.parse(JSON.stringify(preset.style)) };
      this._rerenderSingleWidget?.(w);
    });
    this.renderInspector?.();
    return targets.length;
  }

  /** 打开 Qt 风格「组件外观样式预设库」管理与应用弹窗 */
  openStylePresetsModal() {
    const old = document.getElementById("biStylePresetsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "biStylePresetsModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const list = this._loadStylePresets();
      const selW = this.selectedWidget;
      mask.innerHTML = `
        <div class="modal-card" style="width:480px;max-width:94vw;">
          <div class="modal-head">
            <h3>组件外观样式预设库 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${list.length})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="spClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto;">
            <div style="display:flex;gap:6px;align-items:center;">
              <input class="ctrl-input" id="spNameInp" placeholder="预设名（如：玻璃深蓝卡 / 工业荧光框）" style="flex:1;" ${selW ? "" : "disabled"} />
              <button type="button" class="btn btn-xs btn-primary" id="spSaveBtn" ${selW ? "" : "disabled"}>+ 收藏当前外观</button>
            </div>
            ${list.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:130px;">预设名称</th>
                    <th style="text-align:left;padding:4px 6px;">样式键值</th>
                    <th style="text-align:center;padding:4px 6px;width:104px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${list.map((it, idx) => {
                    const summary = Object.entries(it.style || {}).slice(0, 4).map(([k, v]) => `${k}:${v}`).join(" · ") || "默认";
                    return `
                      <tr>
                        <td style="padding:4px 6px;font-weight:600;vertical-align:middle;">${String(it.name).replace(/</g, "&lt;")}</td>
                        <td class="mono" style="padding:4px 6px;font-size:11px;color:var(--text-secondary);vertical-align:middle;">${String(summary).replace(/</g, "&lt;")}</td>
                        <td style="padding:4px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                          <button type="button" class="btn btn-xs btn-primary" data-sp-apply="${idx}">套用</button>
                          <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-sp-del="${idx}">删</button>
                        </td>
                      </tr>`;
                  }).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:16px 8px;">暂无样式预设，可选中已调好外观的组件收藏复用</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs" id="spOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#spClose").onclick = close;
      mask.querySelector("#spOk").onclick = close;
      mask.querySelector("#spSaveBtn")?.addEventListener("click", () => {
        const nm = mask.querySelector("#spNameInp").value.trim();
        if (!nm) { showToast("请输入预设名称", "info"); return; }
        this._saveWidgetStylePreset(nm, this.selectedWidget);
        showToast(`已保存外观预设「${nm}」`, "ok");
        renderBody();
      });
      mask.querySelectorAll("[data-sp-apply]").forEach((btn) => {
        btn.onclick = () => {
          const item = list[Number(btn.dataset.spApply)];
          const n = this._applyStylePresetToSelection(item);
          if (n > 0) {
            showToast(`已为 ${n} 个组件套用外观预设「${item.name}」`, "ok");
            close();
          }
        };
      });
      mask.querySelectorAll("[data-sp-del]").forEach((btn) => {
        btn.onclick = () => {
          const next = this._loadStylePresets();
          next.splice(Number(btn.dataset.spDel), 1);
          this._persistStylePresets(next);
          renderBody();
          showToast("已删除样式预设", "ok");
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /** 一键恢复显示当前页全部隐藏组件（带撤销快照） */
  restoreAllHiddenWidgets() {
    const hiddenWs = (this.widgets || []).filter((w) => w.visible === false);
    if (!hiddenWs.length) return 0;
    this.snapshot(`恢复 ${hiddenWs.length} 个隐藏组件`);
    hiddenWs.forEach((w) => { w.visible = true; });
    this.renderAll();
    showToast(`已恢复显示 ${hiddenWs.length} 个隐藏组件`, "ok");
    return hiddenWs.length;
  }

  /**
   * 借鉴 Qt Designer 批量同类选择：选中当前页同类型全部可见组件（优先同父容器，若仅 1 个则扩展至整页）
   * @param {object} baseWidget
   */
  selectSameTypeWidgets(baseWidget = null) {
    const refW = baseWidget || this.selectedWidget;
    if (!refW) return 0;
    const visSame = (this.widgets || []).filter((x) => x.visible !== false && x.type === refW.type);
    const sameParent = visSame.filter((x) => (x.parentId || null) === (refW.parentId || null));
    const hits = sameParent.length >= 2 ? sameParent : visSame;
    if (!hits.length) return 0;
    this.selectedId = refW.id;
    if (hits.length >= 2) {
      this.multiSelected = new Set(hits.map((x) => x.id));
    } else {
      this.multiSelected.clear();
    }
    this._syncSelectionVisuals?.();
    this.renderLayers?.();
    this.renderInspector?.();
    this._syncGroupToolbarButtons?.();
    showToast(`已选中 ${hits.length} 个同类型组件 (${refW.type})`, "ok");
    return hits.length;
  }

  /**
   * 借鉴 Figma / Qt Designer Alt 悬停测距：计算源矩形与目标矩形（或画布）之间的精确像素净距标尺线
   * @param {{x:number,y:number,w:number,h:number}} src
   * @param {{x:number,y:number,w:number,h:number,isCanvas?:boolean}} tgt
   */
  _computeDistanceGuides(src, tgt) {
    if (!src || !tgt) return [];
    const lines = [];
    const sr = src.x + src.w;
    const sb = src.y + src.h;
    const tr = tgt.x + tgt.w;
    const tb = tgt.y + tgt.h;
    const smx = src.x + src.w / 2;
    const smy = src.y + src.h / 2;

    if (tgt.isCanvas) {
      if (src.x > 0) lines.push({ axis: "h", x1: 0, y1: smy, x2: src.x, y2: smy, dist: Math.round(src.x) });
      if (tr > sr) lines.push({ axis: "h", x1: sr, y1: smy, x2: tr, y2: smy, dist: Math.round(tr - sr) });
      if (src.y > 0) lines.push({ axis: "v", x1: smx, y1: 0, x2: smx, y2: src.y, dist: Math.round(src.y) });
      if (tb > sb) lines.push({ axis: "v", x1: smx, y1: sb, x2: smx, y2: tb, dist: Math.round(tb - sb) });
      return lines;
    }

    const overlapYTop = Math.max(src.y, tgt.y);
    const overlapYBot = Math.min(sb, tb);
    const midY = overlapYBot > overlapYTop ? (overlapYTop + overlapYBot) / 2 : smy;

    const overlapXLeft = Math.max(src.x, tgt.x);
    const overlapXRight = Math.min(sr, tr);
    const midX = overlapXRight > overlapXLeft ? (overlapXLeft + overlapXRight) / 2 : smx;

    // 水平净距（分离或包含内边距）
    if (tgt.x >= sr) {
      lines.push({ axis: "h", x1: sr, y1: midY, x2: tgt.x, y2: midY, dist: Math.round(tgt.x - sr) });
    } else if (src.x >= tr) {
      lines.push({ axis: "h", x1: tr, y1: midY, x2: src.x, y2: midY, dist: Math.round(src.x - tr) });
    } else {
      const dLeft = Math.round(Math.abs(src.x - tgt.x));
      const dRight = Math.round(Math.abs(sr - tr));
      if (dLeft > 0) lines.push({ axis: "h", x1: Math.min(src.x, tgt.x), y1: midY, x2: Math.max(src.x, tgt.x), y2: midY, dist: dLeft });
      if (dRight > 0) lines.push({ axis: "h", x1: Math.min(sr, tr), y1: midY, x2: Math.max(sr, tr), y2: midY, dist: dRight });
    }

    // 垂直净距（分离或包含内边距）
    if (tgt.y >= sb) {
      lines.push({ axis: "v", x1: midX, y1: sb, x2: midX, y2: tgt.y, dist: Math.round(tgt.y - sb) });
    } else if (src.y >= tb) {
      lines.push({ axis: "v", x1: midX, y1: tb, x2: midX, y2: src.y, dist: Math.round(src.y - tb) });
    } else {
      const dTop = Math.round(Math.abs(src.y - tgt.y));
      const dBot = Math.round(Math.abs(sb - tb));
      if (dTop > 0) lines.push({ axis: "v", x1: midX, y1: Math.min(src.y, tgt.y), x2: midX, y2: Math.max(src.y, tgt.y), dist: dTop });
      if (dBot > 0) lines.push({ axis: "v", x1: midX, y1: Math.min(sb, tb), x2: midX, y2: Math.max(sb, tb), dist: dBot });
    }
    return lines.filter((l) => l.dist > 0);
  }

  _clearAltMeasureOverlay() {
    this._altMeasureActive = false;
    document.getElementById("biAltMeasureLayer")?.remove();
  }

  _updateAltHoverMeasure(e) {
    const canvas = document.getElementById("biCanvas");
    const selW = this.selectedWidget;
    if (!canvas || !selW) { this._clearAltMeasureOverlay(); return; }
    const selEl = canvas.querySelector(`.bi-widget[data-wid="${CSS.escape(selW.id)}"]`);
    if (!selEl) { this._clearAltMeasureOverlay(); return; }
    const z = this.zoom || 1;
    const cRect = canvas.getBoundingClientRect();
    const toLocal = (r) => ({
      x: (r.left - cRect.left) / z,
      y: (r.top - cRect.top) / z,
      w: r.width / z,
      h: r.height / z,
    });
    const srcRect = toLocal(selEl.getBoundingClientRect());
    const hoverEl = e.target.closest?.(".bi-widget[data-wid]");
    const tgtRect = hoverEl && hoverEl.dataset.wid !== selW.id
      ? toLocal(hoverEl.getBoundingClientRect())
      : { x: 0, y: 0, w: cRect.width / z, h: cRect.height / z, isCanvas: true };

    const guides = this._computeDistanceGuides(srcRect, tgtRect);
    if (!guides.length) { this._clearAltMeasureOverlay(); return; }

    this._altMeasureActive = true;
    let layer = document.getElementById("biAltMeasureLayer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "biAltMeasureLayer";
      layer.className = "bi-alt-measure-layer";
      canvas.appendChild(layer);
    }
    const cw = Math.round(cRect.width / z);
    const ch = Math.round(cRect.height / z);
    const svgLines = guides.map((g) => {
      const cap = g.axis === "h"
        ? `<line x1="${g.x1}" y1="${g.y1 - 4}" x2="${g.x1}" y2="${g.y1 + 4}" /><line x1="${g.x2}" y1="${g.y2 - 4}" x2="${g.x2}" y2="${g.y2 + 4}" />`
        : `<line x1="${g.x1 - 4}" y1="${g.y1}" x2="${g.x1 + 4}" y2="${g.y1}" /><line x1="${g.x2 - 4}" y1="${g.y2}" x2="${g.x2 + 4}" y2="${g.y2}" />`;
      return `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" />${cap}`;
    }).join("");
    const badges = guides.map((g) => {
      const lx = Math.round((g.x1 + g.x2) / 2);
      const ly = Math.round((g.y1 + g.y2) / 2);
      return `<span class="bi-alt-measure-pill mono" style="left:${lx}px;top:${ly}px;">${g.dist}px</span>`;
    }).join("");
    const tgtBox = !tgtRect.isCanvas
      ? `<div class="bi-alt-measure-tgt" style="left:${tgtRect.x}px;top:${tgtRect.y}px;width:${tgtRect.w}px;height:${tgtRect.h}px;"></div>`
      : "";
    layer.innerHTML = `${tgtBox}<svg class="bi-alt-measure-svg" width="${cw}" height="${ch}" viewBox="0 0 ${cw} ${ch}">${svgLines}</svg>${badges}`;
  }

  /** 统一缩放入口（顶部下拉 / 滚轮 / 右下角 HUD 全部收口于此） */
  setZoom(nextZ, opts = {}) {
    const clamped = Math.max(0.25, Math.min(2.5, Number(nextZ) || 1));
    this.zoom = clamped;
    this.zoomMode = opts.mode || "custom";
    this.applyCanvasScale({ resetScroll: Boolean(opts.resetScroll) });
    this._syncBottomStatusBar();
  }

  applyCanvasScale(opts = {}) {
    const canvas = document.getElementById("biCanvas");
    const stage = document.getElementById("biStageWrap");
    const spacer = document.getElementById("biCanvasSpacer");
    const shell = document.getElementById("biStageShell");
    if (!this.dashboard || !canvas) return;
    const c = this.dashboard.config.canvas || { width: 1280, height: 740 };
    const cw = Math.max(200, Number(c.width || 1280));
    const ch = Math.max(150, Number(c.height || 740));
    if (shell) shell.classList.toggle("has-rulers", Boolean(this.showRulers));
    if (this.zoomMode === "fit" && stage) {
      if (opts.recalcFit || !this._fitZoomInitialized) {
        const availW = Math.max(240, stage.clientWidth - 48);
        const availH = Math.max(200, stage.clientHeight - 48);
        this.zoom = Math.max(0.25, Math.min(1, availW / cw, availH / ch));
        this._fitZoomInitialized = true;
      }
    } else if (this.zoomMode !== "custom") {
      this.zoom = Math.max(0.25, Math.min(2.5, Number(this.zoomMode) || 0.8));
    }
    const isResp = c.layoutMode === "responsive";
    canvas.classList.toggle("bi-responsive-grid", isResp);
    canvas.style.width = isResp ? "100%" : `${cw}px`;
    canvas.style.height = isResp ? "auto" : `${ch}px`;
    canvas.style.backgroundColor = c.bgColor || "";
    if (c.bgImageUrl) {
      canvas.style.backgroundImage = `url("${c.bgImageUrl.replace(/"/g, '\\"')}")`;
      canvas.style.backgroundSize = "cover";
      canvas.style.backgroundPosition = "center";
    } else {
      canvas.style.backgroundImage = "";
    }
    if (isResp) {
      if (spacer) { spacer.style.width = "100%"; spacer.style.height = "auto"; }
      canvas.style.position = "relative";
      canvas.style.left = "0";
      canvas.style.top = "0";
      canvas.style.transform = "none";
      this._canvasOffsetX = 0;
      this._canvasOffsetY = 0;
    } else {
      const z = this.zoom || 0.6;
      const pad = 24;
      const scaledW = Math.round(cw * z);
      const scaledH = Math.round(ch * z);
      const vpW = stage ? stage.clientWidth : scaledW + pad * 2;
      const vpH = stage ? stage.clientHeight : scaledH + pad * 2;
      const spacerW = Math.max(vpW, scaledW + pad * 2);
      const spacerH = Math.max(vpH, scaledH + pad * 2);
      const offX = scaledW + pad * 2 <= vpW ? Math.round((vpW - scaledW) / 2) : pad;
      const offY = scaledH + pad * 2 <= vpH ? Math.round((vpH - scaledH) / 2) : pad;
      this._canvasOffsetX = offX;
      this._canvasOffsetY = offY;
      if (spacer) {
        spacer.style.width = `${spacerW}px`;
        spacer.style.height = `${spacerH}px`;
      }
      canvas.style.position = "absolute";
      canvas.style.left = `${offX}px`;
      canvas.style.top = `${offY}px`;
      canvas.style.transformOrigin = "0 0";
      canvas.style.transform = `scale(${z})`;
      if (stage && opts.resetScroll) {
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
      }
    }
    this._syncBottomStatusBar();
    stage?.querySelector(".bi-zoom-badge")?.remove();
    shell?.querySelector(".bi-zoom-badge")?.remove();
    this._syncZoomControls();
    this._renderBiRulers();
    this._syncPhotoReferenceOverlay();
    this._renderMinimap();
  }

  _clearSnapLines() {
    document.querySelectorAll("#biCanvas .bi-snap-line, #biCanvas .bi-snap-gap, #biCanvas .bi-snap-hud").forEach((el) => el.remove());
  }

  _getSnapHostMetrics(w) {
    const canvas = document.getElementById("biCanvas");
    const cv = this.dashboard?.config?.canvas || { width: 1280, height: 740 };
    if (w?.parentId) {
      const pNode = canvas?.querySelector(`.bi-widget[data-wid="${w.parentId}"] > .qct-body`);
      const pWidget = this.widgets.find((x) => x.id === w.parentId);
      const hostEl = pNode || canvas;
      const cw = pNode ? pNode.clientWidth || Number(pWidget?.w || 400) : Number(cv.width || 1280);
      const ch = pNode ? pNode.clientHeight || Number(pWidget?.h || 240) : Number(cv.height || 740);
      return { hostEl, cw, ch, isSub: Boolean(pNode) };
    }
    return { hostEl: canvas, cw: Number(cv.width || 1280), ch: Number(cv.height || 740), isSub: false };
  }

  _getSnapSiblings(w) {
    return this.widgets.filter((other) => {
      if (other.id === w.id || other.visible === false) return false;
      if (w.groupId && other.groupId === w.groupId) return false;
      if (this.multiSelected.size >= 2 && this.multiSelected.has(w.id) && this.multiSelected.has(other.id)) return false;
      if ((other.parentId || "") !== (w.parentId || "")) return false;
      if (w.parentId && (other.parentTab || "") !== (w.parentTab || "")) return false;
      return true;
    });
  }

  _renderSnapOverlay(hostEl, { vLines = [], hLines = [], gaps = [], hudText = "", hudX = 0, hudY = 0 }) {
    if (!hostEl) return;
    vLines.forEach((ln) => {
      const el = document.createElement("div");
      el.className = `bi-snap-line v ${ln.kind || ""}`.trim();
      el.style.left = `${Math.round(ln.pos)}px`;
      if (ln.start != null && ln.end != null) {
        el.style.top = `${Math.round(Math.min(ln.start, ln.end))}px`;
        el.style.height = `${Math.max(12, Math.round(Math.abs(ln.end - ln.start)))}px`;
        el.style.bottom = "auto";
      }
      hostEl.appendChild(el);
    });
    hLines.forEach((ln) => {
      const el = document.createElement("div");
      el.className = `bi-snap-line h ${ln.kind || ""}`.trim();
      el.style.top = `${Math.round(ln.pos)}px`;
      if (ln.start != null && ln.end != null) {
        el.style.left = `${Math.round(Math.min(ln.start, ln.end))}px`;
        el.style.width = `${Math.max(12, Math.round(Math.abs(ln.end - ln.start)))}px`;
        el.style.right = "auto";
      }
      hostEl.appendChild(el);
    });
    gaps.forEach((g) => {
      const el = document.createElement("div");
      el.className = `bi-snap-gap ${g.dir}`;
      if (g.dir === "h") {
        el.style.left = `${Math.round(g.x1)}px`;
        el.style.top = `${Math.round(g.y)}px`;
        el.style.width = `${Math.max(4, Math.round(g.x2 - g.x1))}px`;
      } else {
        el.style.left = `${Math.round(g.x)}px`;
        el.style.top = `${Math.round(g.y1)}px`;
        el.style.height = `${Math.max(4, Math.round(g.y2 - g.y1))}px`;
      }
      el.innerHTML = `<span class="bi-snap-gap-pill mono">${Math.round(g.dist)}px</span>`;
      hostEl.appendChild(el);
    });
    if (hudText) {
      const hud = document.createElement("div");
      hud.className = "bi-snap-hud mono";
      hud.textContent = hudText;
      hud.style.left = `${Math.max(6, Math.round(hudX))}px`;
      hud.style.top = `${Math.max(6, Math.round(hudY))}px`;
      hostEl.appendChild(hud);
    }
  }

  /** Figma / Qt Designer 级智能拖拽磁吸对齐（最小距离择优 + 9组边/中轴 + 画布中心/安全边距 + 等距分布 + Alt自由微调） */
  _applySmartSnap(w, nx, ny, opts = {}) {
    const { hostEl, cw, ch, isSub } = this._getSnapHostMetrics(w);
    const disableSnap = Boolean(opts.altKey) || !this.snapEnabled;
    const step = Math.max(1, this.gridStep || 4);
    if (disableSnap) {
      this._clearSnapLines();
      const fx = Math.max(0, Math.round(nx));
      const fy = Math.max(0, Math.round(ny));
      this._renderSnapOverlay(hostEl, { hudText: `X:${fx} Y:${fy}${opts.altKey ? " (自由)" : ""}`, hudX: fx, hudY: fy - 24 });
      return { x: fx, y: fy };
    }

    const threshold = Math.max(5, Math.round(7 / Math.max(0.5, this.zoom || 1)));
    let bestX = Math.round(nx / step) * step;
    let bestY = Math.round(ny / step) * step;
    let minDx = threshold + 1;
    let minDy = threshold + 1;
    let vLine = null;
    let hLine = null;

    const trySnapX = (targetX, linePos, kind = "", start = null, end = null) => {
      const d = Math.abs(nx - targetX);
      if (d <= threshold && d < minDx) {
        minDx = d;
        bestX = Math.round(targetX);
        vLine = { pos: linePos, kind, start, end };
      }
    };
    const trySnapY = (targetY, linePos, kind = "", start = null, end = null) => {
      const d = Math.abs(ny - targetY);
      if (d <= threshold && d < minDy) {
        minDy = d;
        bestY = Math.round(targetY);
        hLine = { pos: linePos, kind, start, end };
      }
    };

    // 1. 用户自定义参考线
    if (!isSub) {
      const guides = this.dashboard?.config?.guides || { v: [], h: [] };
      for (const gx of (guides.v || [])) {
        trySnapX(gx, gx, "guide");
        trySnapX(gx - w.w, gx, "guide");
        trySnapX(gx - w.w / 2, gx, "center");
      }
      for (const gy of (guides.h || [])) {
        trySnapY(gy, gy, "guide");
        trySnapY(gy - w.h, gy, "guide");
        trySnapY(gy - w.h / 2, gy, "center");
      }
    }

    // 2. 画布 / 容器边缘、安全留白(12px)与画布中轴线
    const cx = cw / 2;
    const cy = ch / 2;
    trySnapX(0, 0, "edge");
    trySnapX(12, 12, "edge");
    trySnapX(cw - w.w, cw, "edge");
    trySnapX(cw - 12 - w.w, cw - 12, "edge");
    trySnapX(cx - w.w / 2, cx, "center");
    trySnapY(0, 0, "edge");
    trySnapY(12, 12, "edge");
    trySnapY(ch - w.h, ch, "edge");
    trySnapY(ch - 12 - w.h, ch - 12, "edge");
    trySnapY(cy - w.h / 2, cy, "center");

    // 3. 同层兄弟组件 9 组边缘与中心线对齐（区间精准裁剪）
    const siblings = this._getSnapSiblings(w);
    for (const o of siblings) {
      const oR = o.x + o.w;
      const oB = o.y + o.h;
      const oCx = o.x + o.w / 2;
      const oCy = o.y + o.h / 2;
      const spanY1 = Math.min(ny, o.y);
      const spanY2 = Math.max(ny + w.h, oB);
      const spanX1 = Math.min(nx, o.x);
      const spanX2 = Math.max(nx + w.w, oR);

      trySnapX(o.x, o.x, "", spanY1, spanY2);
      trySnapX(oR, oR, "", spanY1, spanY2);
      trySnapX(oR - w.w, oR, "", spanY1, spanY2);
      trySnapX(o.x - w.w, o.x, "", spanY1, spanY2);
      trySnapX(oCx - w.w / 2, oCx, "center", spanY1, spanY2);

      trySnapY(o.y, o.y, "", spanX1, spanX2);
      trySnapY(oB, oB, "", spanX1, spanX2);
      trySnapY(oB - w.h, oB, "", spanX1, spanX2);
      trySnapY(o.y - w.h, o.y, "", spanX1, spanX2);
      trySnapY(oCy - w.h / 2, oCy, "center", spanX1, spanX2);
    }

    // 4. 智能等距分布吸附（检测同行左右等距 & 同列上下等距）
    const gaps = [];
    const curX = Math.max(0, bestX);
    const curY = Math.max(0, bestY);
    const hPeers = siblings.filter((o) => Math.min(curY + w.h, o.y + o.h) - Math.max(curY, o.y) > 8).sort((a, b) => a.x - b.x);
    if (hPeers.length >= 2) {
      const leftPeer = [...hPeers].reverse().find((o) => o.x + o.w <= curX + threshold);
      const rightPeer = hPeers.find((o) => o.x >= curX + w.w - threshold);
      if (leftPeer && rightPeer) {
        const midX = (leftPeer.x + leftPeer.w + rightPeer.x - w.w) / 2;
        if (Math.abs(nx - midX) <= threshold && Math.abs(nx - midX) < minDx) {
          bestX = Math.round(midX);
          vLine = null;
          const d1 = bestX - (leftPeer.x + leftPeer.w);
          const d2 = rightPeer.x - (bestX + w.w);
          if (d1 >= 2 && d2 >= 2) {
            const gy = curY + w.h / 2;
            gaps.push({ dir: "h", x1: leftPeer.x + leftPeer.w, x2: bestX, y: gy, dist: d1 });
            gaps.push({ dir: "h", x1: bestX + w.w, x2: rightPeer.x, y: gy, dist: d2 });
          }
        }
      }
    }
    const vPeers = siblings.filter((o) => Math.min(curX + w.w, o.x + o.w) - Math.max(curX, o.x) > 8).sort((a, b) => a.y - b.y);
    if (vPeers.length >= 2) {
      const topPeer = [...vPeers].reverse().find((o) => o.y + o.h <= curY + threshold);
      const botPeer = vPeers.find((o) => o.y >= curY + w.h - threshold);
      if (topPeer && botPeer) {
        const midY = (topPeer.y + topPeer.h + botPeer.y - w.h) / 2;
        if (Math.abs(ny - midY) <= threshold && Math.abs(ny - midY) < minDy) {
          bestY = Math.round(midY);
          hLine = null;
          const d1 = bestY - (topPeer.y + topPeer.h);
          const d2 = botPeer.y - (bestY + w.h);
          if (d1 >= 2 && d2 >= 2) {
            const gx = curX + w.w / 2;
            gaps.push({ dir: "v", x: gx, y1: topPeer.y + topPeer.h, y2: bestY, dist: d1 });
            gaps.push({ dir: "v", x: gx, y1: bestY + w.h, y2: botPeer.y, dist: d2 });
          }
        }
      }
    }

    const outX = Math.max(0, Math.round(bestX));
    const outY = Math.max(0, Math.round(bestY));
    this._clearSnapLines();
    this._renderSnapOverlay(hostEl, {
      vLines: vLine ? [vLine] : [],
      hLines: hLine ? [hLine] : [],
      gaps,
      hudText: `X:${outX} Y:${outY}`,
      hudX: outX,
      hudY: outY - 24,
    });
    return { x: outX, y: outY };
  }

  /** 八方向缩放智能磁吸（边缘对齐 + 画布中轴 + 同宽/同高磁吸 + 实时尺寸 HUD） */
  _applySmartResizeSnap(w, rect, dir, opts = {}) {
    const { hostEl, cw, ch } = this._getSnapHostMetrics(w);
    const disableSnap = Boolean(opts.altKey) || !this.snapEnabled;
    const step = Math.max(1, this.gridStep || 4);
    let { x, y, w: rw, h: rh } = rect;
    const minW = 80;
    const minH = 30;
    if (disableSnap) {
      if (x < 0) { rw = Math.max(minW, rw + x); x = 0; }
      if (y < 0) { rh = Math.max(minH, rh + y); y = 0; }
      rw = Math.max(minW, Math.round(rw));
      rh = Math.max(minH, Math.round(rh));
      x = Math.max(0, Math.round(x));
      y = Math.max(0, Math.round(y));
      this._clearSnapLines();
      this._renderSnapOverlay(hostEl, { hudText: `${rw} × ${rh}${opts.altKey ? " (自由)" : ""}`, hudX: x, hudY: y - 24 });
      return { x, y, w: rw, h: rh };
    }

    const threshold = Math.max(5, Math.round(7 / Math.max(0.5, this.zoom || 1)));
    const siblings = this._getSnapSiblings(w);
    const vLines = [];
    const hLines = [];
    let sizeHint = "";

    const snapEdgeX = (val) => {
      let best = Math.round(val / step) * step;
      let bestD = threshold + 1;
      let hit = null;
      const candidates = [0, 12, cw / 2, cw - 12, cw];
      siblings.forEach((o) => candidates.push(o.x, o.x + o.w, o.x + o.w / 2));
      for (const c of candidates) {
        const d = Math.abs(val - c);
        if (d <= threshold && d < bestD) { bestD = d; best = Math.round(c); hit = c; }
      }
      if (hit !== null) vLines.push({ pos: hit, kind: hit === cw / 2 ? "center" : "" });
      return best;
    };
    const snapEdgeY = (val) => {
      let best = Math.round(val / step) * step;
      let bestD = threshold + 1;
      let hit = null;
      const candidates = [0, 12, ch / 2, ch - 12, ch];
      siblings.forEach((o) => candidates.push(o.y, o.y + o.h, o.y + o.h / 2));
      for (const c of candidates) {
        const d = Math.abs(val - c);
        if (d <= threshold && d < bestD) { bestD = d; best = Math.round(c); hit = c; }
      }
      if (hit !== null) hLines.push({ pos: hit, kind: hit === ch / 2 ? "center" : "" });
      return best;
    };

    if (dir.includes("e")) {
      const right = snapEdgeX(x + rw);
      rw = Math.max(minW, right - x);
      const sameW = siblings.find((o) => Math.abs(rw - o.w) <= threshold);
      if (sameW && !vLines.length) { rw = sameW.w; sizeHint = ` · 同宽`; }
    }
    if (dir.includes("w")) {
      const rightOrig = x + rw;
      const newX = Math.min(rightOrig - minW, Math.max(0, snapEdgeX(x)));
      rw = rightOrig - newX;
      x = newX;
    }
    if (dir.includes("s")) {
      const bot = snapEdgeY(y + rh);
      rh = Math.max(minH, bot - y);
      const sameH = siblings.find((o) => Math.abs(rh - o.h) <= threshold);
      if (sameH && !hLines.length) { rh = sameH.h; sizeHint += ` · 同高`; }
    }
    if (dir.includes("n")) {
      const botOrig = y + rh;
      const newY = Math.min(botOrig - minH, Math.max(0, snapEdgeY(y)));
      rh = botOrig - newY;
      y = newY;
    }

    this._clearSnapLines();
    this._renderSnapOverlay(hostEl, {
      vLines,
      hLines,
      hudText: `${Math.round(rw)} × ${Math.round(rh)}${sizeHint}`,
      hudX: x,
      hudY: y - 24,
    });
    return { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), w: Math.max(minW, Math.round(rw)), h: Math.max(minH, Math.round(rh)) };
  }

  /** 彻底释放画布内所有 ECharts 实例、3D/GIS WebGL 上下文、ResizeObserver 与微件定时器（根治内存与 WebGL 泄漏） */
  _disposeCanvasResources(rootEl) {
    if (!rootEl) return;
    const ec = window.echarts;
    rootEl.querySelectorAll("[data-ec-host], .bi-widget-body, .bi-widget").forEach((el) => {
      try {
        if (el.__ecRo) { el.__ecRo.disconnect(); el.__ecRo = null; }
        if (ec?.getInstanceByDom) {
          const inst = ec.getInstanceByDom(el);
          if (inst) inst.dispose();
        }
      } catch { /* ignore */ }
      try { if (typeof el.__geoCleanup === "function") { el.__geoCleanup(); el.__geoCleanup = null; } } catch { /* ignore */ }
      try { if (typeof el.__vizCleanup === "function") { el.__vizCleanup(); el.__vizCleanup = null; } } catch { /* ignore */ }
      try { if (el._timerId) { clearInterval(el._timerId); el._timerId = null; } } catch { /* ignore */ }
      try { if (el._decoTimer) { clearInterval(el._decoTimer); el._decoTimer = null; } } catch { /* ignore */ }
    });
  }

  /** 原地局部更新单个组件的几何位置/尺寸/层级（避免触发整张画布重建与 ECharts 闪烁） */
  _patchWidgetGeomDom(w) {
    if (!w) return;
    const canvas = document.getElementById("biCanvas");
    const node = canvas?.querySelector(`.bi-widget[data-wid="${w.id}"]`);
    if (!node) return;
    node.style.left = `${Math.round(Number(w.x || 0))}px`;
    node.style.top = `${Math.round(Number(w.y || 0))}px`;
    node.style.width = `${Math.round(Number(w.w || 320))}px`;
    node.style.height = `${Math.round(Number(w.h || 200))}px`;
    node.style.zIndex = String(Number(w.zIndex || 1));
    this._syncBottomStatusBar();
    const ec = window.echarts;
    if (ec?.getInstanceByDom) {
      node.querySelectorAll("[data-ec-host]").forEach((h) => {
        try { ec.getInstanceByDom(h)?.resize(); } catch { /* ignore */ }
      });
    }
    if (this.wireViewMode) this._renderWireOverlay?.(canvas);
    this._renderMinimap?.();
  }

  /** 单组件局部重绘：仅清理并重建目标组件的内部 body 与外观类，零整屏闪烁 */
  _rerenderSingleWidget(w) {
    if (!w) return;
    if (CONTAINER_WIDGET_TYPES.has(w.type) || this.interactiveTestMode) {
      this.renderCanvas();
      return;
    }
    const canvas = document.getElementById("biCanvas");
    const el = canvas?.querySelector(`.bi-widget[data-wid="${w.id}"]`);
    const body = el?.querySelector(":scope > .bi-widget-body");
    if (!el || !body || !body.isConnected) {
      this.renderCanvas();
      return;
    }
    this._disposeCanvasResources(el);
    const fKey = (w.style || {}).frame || "";
    const isCleanMedia = ["image", "iframe", "page_nav", "decoration"].includes(w.type);
    const isTrans = Boolean((w.style || {}).transparent);
    const isCtrl = String(w.type || "").startsWith("ctrl_");
    const isMulti = this.multiSelected.has(w.id);
    el.className = `bi-widget ${w.id === this.selectedId ? "selected" : ""} ${isMulti ? "multi-selected" : ""} ${w.locked ? "locked" : ""} ${w.groupId ? "is-grouped" : ""} ${fKey ? `frame-${fKey}` : ""} ${isCleanMedia ? "is-clean-media is-deco" : ""} ${isTrans ? "is-transparent" : ""} ${isCtrl ? "is-qctrl" : ""}`.trim();
    el.style.left = `${Math.round(Number(w.x || 0))}px`;
    el.style.top = `${Math.round(Number(w.y || 0))}px`;
    el.style.width = `${Math.round(Number(w.w || 320))}px`;
    el.style.height = `${Math.round(Number(w.h || 200))}px`;
    el.style.zIndex = String(Number(w.zIndex || 1));
    this._applyCardChromeToEl(el, w);
    const effDsMap = this._getEffectiveDatasetsMap();
    const renderW = w.type === "image" ? { ...w, style: { ...(w.style || {}), fit: (w.style || {}).fit || "contain" } } : w;
    const widgetForRender = this.mockPreviewMode && !renderW.dataConfig?.datasetCode
      ? { ...renderW, dataConfig: { ...(renderW.dataConfig || {}), datasetCode: "__mock", xField: renderW.dataConfig?.xField || "name", yField: renderW.dataConfig?.yField || "revenue", valueField: renderW.dataConfig?.valueField || "revenue" } }
      : renderW;
    requestAnimationFrame(() => {
      if (!body.isConnected) return;
      renderBiWidget(body, widgetForRender, effDsMap, {
        linkParams: this.linkParams,
        interactive: false,
        pages: this.pages,
        activePageIdx: this.activePageIdx,
      });
    });
    this._renderMinimap();
  }

  /** 将组件 style 中的卡片外观皮肤令牌 (cardBg/borderRadius/borderWidth/borderColor/boxShadow) 实时应用到外层 DOM 节点 */
  _applyCardChromeToEl(el, w) {
    if (!el || !el.style || !w) return;
    const st = w.style || {};
    if (st.cardBg !== undefined && st.cardBg !== "") el.style.background = String(st.cardBg);
    if (st.borderRadius !== undefined && st.borderRadius !== "") el.style.borderRadius = `${Math.max(0, Number(st.borderRadius) || 0)}px`;
    if (st.borderWidth !== undefined && st.borderWidth !== "") {
      const bw = Math.max(0, Number(st.borderWidth) || 0);
      el.style.borderWidth = `${bw}px`;
      el.style.borderStyle = bw > 0 ? "solid" : "none";
    }
    if (st.borderColor !== undefined && st.borderColor !== "") el.style.borderColor = String(st.borderColor);
    if (st.boxShadow !== undefined && st.boxShadow !== "") el.style.boxShadow = String(st.boxShadow);
  }

  /** 轻量选区同步：仅原地切换选中边框、更新 GroupBox/图层激活态与属性检查器，零画布重建 */
  _syncSelectionVisuals() {
    const canvas = document.getElementById("biCanvas");
    if (!canvas) return;
    const selSet = new Set(this.multiSelected || []);
    if (this.selectedId) selSet.add(this.selectedId);
    canvas.querySelectorAll(".bi-widget[data-wid]").forEach((el) => {
      const wid = el.dataset.wid;
      const isPrimary = wid === this.selectedId;
      const isMulti = this.multiSelected.size >= 2 && selSet.has(wid);
      el.classList.toggle("selected", isPrimary || selSet.has(wid));
      el.classList.toggle("multi-selected", isMulti);
    });
    if (this.multiSelected.size >= 2) this._renderGroupResizeBox(canvas);
    else canvas.querySelector(".bi-group-box")?.remove();
    const multiBar = document.getElementById("biMultiAlignBar");
    if (multiBar) multiBar.style.display = "";
    this._syncGroupToolbarButtons();
    this.renderLayers();
    this.renderInspector();
  }

  /** Qt Designer 同款 F2 快速重命名组件标题（零原生 prompt，即时刷新画布） */
  _openInlineTitleRename(w) {
    if (!w) return;
    const cur = String(w.title || "");
    openQuickFormModal({
      title: "重命名组件标题 (F2)",
      fields: [{ name: "title", label: "组件标题", type: "text", value: cur, placeholder: "输入组件标题" }],
      onConfirm: (vals) => {
        const next = String(vals.title || "").trim();
        if (!next || next === cur) return;
        this.snapshot("重命名组件标题");
        w.title = next;
        this._rerenderSingleWidget(w);
        this.renderLayers();
        this.renderInspector();
        showToast(`已重命名为「${w.title}」`, "ok");
      },
    });
  }

  /** 试跑态内存变量监视抽屉：实时查看并直接手工改值验证跨页/跨控件响应式联动 */
  toggleVarMonitorPanel(forceOpen = null) {
    const next = forceOpen === null ? !this._varMonitorOpen : Boolean(forceOpen);
    this._varMonitorOpen = next && this.interactiveTestMode;
    this._unsubVarMon?.();
    this._unsubVarMon = null;
    document.getElementById("biVarMonitorPanel")?.remove();
    document.getElementById("btnBiVarMonitor")?.classList.toggle("active", Boolean(this._varMonitorOpen));
    if (!this._varMonitorOpen || !this._testRuntime) return;
    const stageHost = document.getElementById("biCanvas")?.parentElement || document.body;
    const panel = document.createElement("div");
    panel.id = "biVarMonitorPanel";
    panel.className = "bi-var-monitor-panel";
    stageHost.appendChild(panel);
    const paint = () => {
      if (!panel.isConnected || !this._testRuntime) return;
      const snap = this._testRuntime.getAllVarsSnapshot();
      const escM = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const renderRows = (obj, scope) => {
        const entries = Object.entries(obj || {}).filter(([k]) => !k.startsWith("_"));
        if (!entries.length) return `<tr><td colspan="3" class="empty-cell">—</td></tr>`;
        return entries.map(([k, v]) => {
          const valStr = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "");
          return `<tr>
            <td class="mono" style="font-size:11px;">${scope === "global" ? "🌐 " : ""}${escM(k)}</td>
            <td style="padding:0;"><input class="bi-vm-inp mono" data-vm-scope="${scope}" data-vm-key="${escM(k)}" value="${escM(valStr)}" /></td>
            <td style="font-size:10px;opacity:.65;">${scope}</td>
          </tr>`;
        }).join("");
      };
      const histHtml = (snap.history || []).slice(-6).reverse().map((h) =>
        `<div class="bi-vm-hist-row mono"><span>[${escM(h.ts)}]</span> <b>${h.scope === "global" ? "🌐" : ""}${escM(h.name)}</b> = ${escM(typeof h.newValue === "object" ? JSON.stringify(h.newValue) : h.newValue)}</div>`
      ).join("") || `<div class="bi-vm-hist-row" style="opacity:.6;">暂无变更记录</div>`;
      panel.innerHTML = `
        <div class="bi-vm-head">
          <span>📦 实时内存变量监视器</span>
          <span style="display:inline-flex;gap:4px;">
            <button type="button" class="btn btn-xs" id="biVmReset" title="重置本屏变量为初始值">重置</button>
            <button type="button" class="btn btn-xs btn-ghost" id="biVmClose">✕</button>
          </span>
        </div>
        <div class="bi-vm-body">
          <table class="data-table">
            <thead><tr><th style="width:110px;">变量名</th><th>当前值（可直接改值）</th><th style="width:48px;">域</th></tr></thead>
            <tbody>${renderRows(snap.screen, "screen")}${renderRows(snap.global, "global")}</tbody>
          </table>
          <div class="bi-vm-subhead">最近变更轨迹</div>
          <div class="bi-vm-hist">${histHtml}</div>
        </div>
      `;
      panel.querySelector("#biVmClose")?.addEventListener("click", () => this.toggleVarMonitorPanel(false));
      panel.querySelector("#biVmReset")?.addEventListener("click", async () => {
        await this._testRuntime?._execSlot({ sourceId: "monitor", slot: "reset_vars", params: {} }, {});
        paint();
      });
      panel.querySelectorAll(".bi-vm-inp").forEach((inp) => {
        inp.addEventListener("change", async () => {
          await this._testRuntime?.setVar(inp.dataset.vmKey, inp.value, { scope: inp.dataset.vmScope, source: "monitor" });
        });
      });
    };
    paint();
    this._unsubVarMon = this._testRuntime.subscribeVarMonitor(() => paint());
  }

  /** 离开大屏设计器或退出试跑时释放交互运行时 SSE 与定时器 */
  disposeTestRuntime() {
    this._varMonitorOpen = false;
    this._unsubVarMon?.();
    this._unsubVarMon = null;
    document.getElementById("biVarMonitorPanel")?.remove();
    if (this._testRuntime) {
      try { this._testRuntime.dispose(); } catch { /* ignore */ }
      this._testRuntime = null;
    }
    this._testSharedState = null;
    const canvas = document.getElementById("biCanvas");
    canvas?.classList.remove("bi-interactive-mode");
    if (this.interactiveTestMode) {
      this.interactiveTestMode = false;
      const btn = document.getElementById("btnBiInteractiveTest");
      if (btn) {
        btn.classList.remove("btn-primary");
        btn.textContent = "▶ 交互试跑";
      }
    }
  }

  renderCanvas() {
    if (this._isDraggingWidget) {
      this._pendingRenderAfterDrag = true;
      return;
    }
    const canvas = document.getElementById("biCanvas");
    if (!this.dashboard) {
      this._disposeCanvasResources(canvas);
      canvas.innerHTML = "";
      return;
    }
    this.applyCanvasScale();
    const cvCfg = this.dashboard.config.canvas || {};
    const lMode = cvCfg.layoutMode || "fixed";
    const isScifi = cvCfg.theme === "scifi";
    canvas.classList.toggle("bi-grid12", lMode === "grid12");
    canvas.classList.toggle("bi-grid24", lMode === "grid24");
    canvas.classList.toggle("bi-responsive-grid", lMode === "responsive");
    canvas.classList.toggle("bi-scifi", isScifi);
    [...canvas.classList].forEach((cls) => {
      if (cls.startsWith("bi-pat-") || cls.startsWith("bi-skin-")) canvas.classList.remove(cls);
    });
    if (cvCfg.bgPattern && !cvCfg.bgImageUrl) canvas.classList.add(`bi-pat-${String(cvCfg.bgPattern).replace(/[^a-zA-Z0-9_-]/g, "")}`);
    if (cvCfg.skinKey) canvas.classList.add(`bi-skin-${String(cvCfg.skinKey).replace(/[^a-zA-Z0-9_-]/g, "")}`);
    if (isScifi) canvas.dataset.palette = cvCfg.palette || "power";
    else delete canvas.dataset.palette;
    this._updateUnboundBadge();
    this._disposeCanvasResources(canvas);
    canvas.innerHTML = "";
    if (this._testRuntime) {
      this._testRuntime.dispose();
      this._testRuntime = null;
    }
    if (this.interactiveTestMode) {
      if (!this._testSharedState) {
        this._testSharedState = createScreenSharedState(this.dashboard.config || {});
      }
      const testRt = new ScreenRuntime({
        config: this.dashboard.config || {},
        widgets: this.widgets || [],
        datasetsMap: this.datasetsMap || {},
        canvasEl: canvas,
        dashboardId: this.dashboard?.id || null,
        draftConfig: this.dashboard?.config || null,
        interactive: true,
        sharedState: this._testSharedState,
        activePageIdx: this.activePageIdx,
        confirmDanger: this.ctx?.confirmDanger,
        onDataRefreshed: (dsMap) => {
          this.datasetsMap = { ...(this.datasetsMap || {}), ...(dsMap || {}) };
        },
        onSwitchScreenPage: (idx) => {
          if (idx >= 0 && idx < this.pages.length) {
            this.activePageIdx = idx;
            this.renderCanvas();
            this.renderPagesBar();
          }
        },
      });
      this._testRuntime = testRt;
      renderScreenWithContainers(
        canvas,
        this.widgets || [],
        (w) => {
          const el = document.createElement("div");
          const fKey = (w.style || {}).frame || "";
          const isDecoOrTrans = ["decoration", "page_nav", "image"].includes(w.type) || Boolean((w.style || {}).transparent);
          el.className = `bi-widget ${fKey ? `frame-${fKey}` : ""} ${isDecoOrTrans ? "is-deco is-transparent" : ""} ${String(w.type || "").startsWith("ctrl_") ? "is-qctrl" : ""}`.trim();
          el.dataset.wid = w.id;
          el.style.left = `${w.x}px`;
          el.style.top = `${w.y}px`;
          el.style.width = `${w.w}px`;
          el.style.height = `${w.h}px`;
          el.style.zIndex = String(w.zIndex || 1);
          this._applyCardChromeToEl(el, w);
          const body = document.createElement("div");
          body.className = "bi-widget-body";
          el.appendChild(body);
          if (!CONTAINER_WIDGET_TYPES.has(w.type)) {
            requestAnimationFrame(() => {
              if (!body.isConnected) return;
              renderBiWidget(body, w, this.datasetsMap || {}, {
                interactive: true,
                runtime: testRt,
                pages: this.pages,
                activePageIdx: this.activePageIdx,
                onSwitchPage: (idx) => {
                  if (idx >= 0 && idx < this.pages.length) {
                    this.activePageIdx = idx;
                    this.renderCanvas();
                    this.renderPagesBar();
                  }
                },
                onSignal: (srcW, sig, payload) => testRt.emit(srcW.id, sig, payload),
                onRequestWriteback: (req) => testRt.openWritebackModal(req),
                onRequestBatchWriteback: (req) => testRt.openBatchWritebackModal(req),
                onRequestInsertRow: (req) => testRt.openInsertRowModal(req),
              });
            });
          }
          return el;
        },
        { runtime: testRt, datasetsMap: this.datasetsMap || {}, designMode: false }
      );
      requestAnimationFrame(() => {
        if (this._testRuntime === testRt) {
          testRt.flushPendingPageCalls();
          if (this._varMonitorOpen) this.toggleVarMonitorPanel(true);
        }
      });
      return;
    }
    this._renderUserGuides(canvas);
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
      const targets = Array.isArray(srcWidget.dataConfig?.linkTargets) ? srcWidget.dataConfig.linkTargets.filter(Boolean) : [];
      if (targets.length) {
        try {
          const res = await api.fetchDashboardData(this.dashboard.id, this.linkParams, this.dashboard.config);
          this.datasetsMap = res.datasets || this.datasetsMap;
          const effMap = this._getEffectiveDatasetsMap();
          targets.forEach((tid) => {
            const targetW = this.widgets.find((item) => item.id === tid);
            const targetBody = canvas.querySelector(`.bi-widget[data-wid="${tid}"] .bi-widget-body`);
            if (targetW && targetBody) {
              renderBiWidget(targetBody, targetW, effMap, { linkParams: this.linkParams, onLinkClick: linkHandler });
            }
          });
          showToast(`已联动更新 ${targets.length} 个目标组件 (${pName}=${this.linkParams[pName] || "全部"})`, "info");
        } catch (err) {
          showToast(err.message, "danger");
        }
        return;
      }
      await this.refreshData();
    };
    const effDsMap = this._getEffectiveDatasetsMap();

    const createDesignWidgetNode = (w) => {
        const el = document.createElement("div");
        const isMulti = this.multiSelected.has(w.id);
        const fKey = (w.style || {}).frame || "";
        const frameCls = fKey ? `frame-${fKey}` : "";
        const isCleanMedia = ["image", "iframe", "page_nav", "decoration"].includes(w.type);
        const isTrans = Boolean((w.style || {}).transparent);
        const isCtrl = String(w.type || "").startsWith("ctrl_");
        const isContainer = CONTAINER_WIDGET_TYPES.has(w.type);
        el.className = `bi-widget ${w.id === this.selectedId ? "selected" : ""} ${isMulti ? "multi-selected" : ""} ${w.locked ? "locked" : ""} ${w.groupId ? "is-grouped" : ""} ${frameCls} ${isCleanMedia ? "is-clean-media is-deco" : ""} ${isTrans ? "is-transparent" : ""} ${isCtrl ? "is-qctrl" : ""} ${isContainer ? "is-container" : ""}`.trim();
        el.dataset.wid = w.id;
        el.style.left = `${w.x}px`;
        el.style.top = `${w.y}px`;
        el.style.width = `${w.w}px`;
        el.style.height = `${w.h}px`;
        el.style.zIndex = String(w.zIndex || 1);
        this._applyCardChromeToEl(el, w);
        const curLayout = (this.dashboard.config.canvas || {}).layoutMode;
        if (!w.parentId) {
          if (curLayout === "grid24") {
            const span24 = Number(w.gridCols || 0) || Math.max(4, Math.min(24, Math.round((w.w / ((this.dashboard.config.canvas || {}).width || 1280)) * 24)));
            el.style.setProperty("--gcol", String(span24));
            el.style.setProperty("--gh", `${Math.max(160, Number(w.h || 220))}px`);
          } else if (["responsive", "grid12"].includes(curLayout)) {
            const spanCols = Number(w.colSpan || 0) || Math.max(3, Math.min(12, Math.round((w.w / ((this.dashboard.config.canvas || {}).width || 1280)) * 12)));
            el.style.gridColumn = `span ${spanCols}`;
          }
        }
        if (Array.isArray(w.alertRules) && w.alertRules.length) {
          const bell = document.createElement("span");
          bell.className = "bi-alert-pill warn";
          bell.style.fontSize = "9.5px";
          bell.textContent = `🔔 ${w.alertRules.length}`;
          el.appendChild(bell);
        }
        el.draggable = false;
        el.addEventListener("dragstart", (ev) => ev.preventDefault());
        el.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const liveW = this._resolveLiveWidget(w);
          if (!liveW) return;
          w = liveW;
          if (this.multiSelected.size >= 2 && this.multiSelected.has(w.id)) {
            this.selectedId = w.id;
          } else if (w.groupId && this._groupDrillId !== w.id) {
            this.multiSelected = new Set(this.widgets.filter((it) => it.groupId === w.groupId).map((it) => it.id));
            this.selectedId = w.id;
          } else {
            this.multiSelected.clear();
            this.selectedId = w.id;
          }
          this._syncSelectionVisuals();
          this._showBiContextMenu(e.clientX, e.clientY, w);
        });
        el.addEventListener("dragover", (e) => {
          if (Array.from(e.dataTransfer?.types || []).includes("application/x-th-bi-field")) {
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
            el.classList.toggle("bi-drop-slot-x", relY < 0.38);
            el.classList.toggle("bi-drop-slot-y", relY >= 0.38);
          }
        });
        el.addEventListener("dragleave", () => {
          el.classList.remove("bi-drop-slot-x", "bi-drop-slot-y");
        });
        el.addEventListener("drop", async (e) => {
          const raw = e.dataTransfer?.getData("application/x-th-bi-field");
          el.classList.remove("bi-drop-slot-x", "bi-drop-slot-y");
          if (!raw) return;
          e.preventDefault();
          e.stopPropagation();
          try {
            const { datasetCode, fieldName } = JSON.parse(raw);
            const ds = (this.ctx.getDatasets() || []).find((d) => d.code === datasetCode);
            const fm = (ds?.field_meta || {})[fieldName] || {};
            const rect = el.getBoundingClientRect();
            const isX = (e.clientY - rect.top) / Math.max(1, rect.height) < 0.38;
            this.snapshot("拖拽换绑字段");
            w.dataConfig = w.dataConfig || {};
            w.dataConfig.datasetCode = datasetCode;
            if (isX) {
              w.dataConfig.xField = fieldName;
            } else if (["kpi", "gauge", "liquid"].includes(w.type)) {
              w.dataConfig.valueField = fieldName;
              if (fm.unit) w.style = { ...(w.style || {}), unit: fm.unit };
              if (fm.agg) w.style = { ...(w.style || {}), agg: fm.agg };
            } else if (w.type === "table") {
              const cols = Array.isArray(w.dataConfig.columns) ? [...w.dataConfig.columns] : [];
              if (!cols.includes(fieldName)) cols.push(fieldName);
              w.dataConfig.columns = cols;
            } else {
              w.dataConfig.yField = fieldName;
              if (fm.unit) w.style = { ...(w.style || {}), unit: fm.unit };
            }
            this.selectedId = w.id;
            await this.refreshData();
            showToast(`已将「${fm.label || fieldName}」绑定到${isX ? "维度轴" : "指标值"}`, "ok");
          } catch { /* ignore */ }
        });

        // v18.2 取消组件上方遮挡视线的悬浮工具栏，复制/锁定/删除等全部收口至右键菜单
        const body = document.createElement("div");
        body.className = "bi-widget-body";
        el.appendChild(body);
        if (w.dataConfig?.datasetCode) {
          const liveDot = document.createElement("span");
          liveDot.className = "bi-live-badge";
          const sec = Number(w.dataConfig?.refreshSec || 0);
          liveDot.title = `已绑定数据集: ${w.dataConfig.datasetCode}${sec >= 3 ? ` · 每${sec}s局部刷新` : " · 支持实时推送"}`;
          el.appendChild(liveDot);
        }

        const isTabFocusable = (String(w.type || "").startsWith("ctrl_") && !CONTAINER_WIDGET_TYPES.has(w.type)) || w.type === "filter" || w.type === "page_nav";
        // 先完成选区切换，再启动自由拖拽（彻底消除两个 mousedown 监听的顺序竞争）
        if (this.tabOrderMode && isTabFocusable) {
          const badge = document.createElement("span");
          badge.className = "bi-tab-order-badge mono";
          badge.textContent = Number(w.tabIndex) > 0 ? String(w.tabIndex) : "·";
          el.appendChild(badge);
        }
        el.addEventListener("mousedown", (e) => {
          // 中键或 Space+左键/平移模式放行事件冒泡给舞台画布执行抓手平移
          if (e.button === 1 || (e.button === 0 && (this._spaceDown || document.getElementById("biStageWrap")?.classList.contains("is-pan-mode")))) {
            return;
          }
          e.stopPropagation();
          const liveW = this._resolveLiveWidget(w);
          if (!liveW) return;
          w = liveW;
          if (this.tabOrderMode) {
            e.preventDefault();
            if (!isTabFocusable) {
              showToast("Tab 焦点序仅支持交互输入/导航控件（图表与纯容器不参与焦点链）", "info");
              return;
            }
            this.snapshot("调整 Tab 焦点序");
            this._tabOrderCursor = (this._tabOrderCursor || 0) + 1;
            w.tabIndex = this._tabOrderCursor;
            this.renderCanvas();
            showToast(`已设置「${w.title || w.id}」焦点序 = ${w.tabIndex}`, "info");
            return;
          }
          if (this.wireConnectMode && e.button === 0) {
            e.preventDefault();
            const cRect = canvas.getBoundingClientRect();
            const z = this.zoom || 1;
            const wRect = el.getBoundingClientRect();
            const x1 = (wRect.left - cRect.left + wRect.width / 2) / z;
            const y1 = (wRect.top - cRect.top + wRect.height / 2) / z;
            let svg = canvas.querySelector(".bi-wire-overlay");
            if (!svg) {
              this._renderWireOverlay(canvas, true);
              svg = canvas.querySelector(".bi-wire-overlay");
            }
            const svgNS = "http://www.w3.org/2000/svg";
            const dragPath = document.createElementNS(svgNS, "path");
            dragPath.setAttribute("fill", "none");
            dragPath.setAttribute("stroke", "#22D3EE");
            dragPath.setAttribute("stroke-width", "2.5");
            dragPath.setAttribute("stroke-dasharray", "6 4");
            svg?.appendChild(dragPath);
            let hoverTargetEl = null;
            const onMove = (me) => {
              const x2 = (me.clientX - cRect.left) / z;
              const y2 = (me.clientY - cRect.top) / z;
              const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
              dragPath.setAttribute("d", `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`);
              canvas.querySelectorAll(".bi-wire-target-hover").forEach((n) => n.classList.remove("bi-wire-target-hover"));
              const elUnder = document.elementFromPoint(me.clientX, me.clientY)?.closest(".bi-widget[data-wid]");
              if (elUnder && elUnder.dataset.wid !== w.id) {
                hoverTargetEl = elUnder;
                elUnder.classList.add("bi-wire-target-hover");
              } else {
                hoverTargetEl = null;
              }
            };
            const onUp = () => {
              window.removeEventListener("mousemove", onMove);
              window.removeEventListener("mouseup", onUp);
              dragPath.remove();
              canvas.querySelectorAll(".bi-wire-target-hover").forEach((n) => n.classList.remove("bi-wire-target-hover"));
              if (hoverTargetEl?.dataset?.wid) {
                this.openAddInteractionModal(w, null, "", hoverTargetEl.dataset.wid);
              }
            };
            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
            return;
          }
          if (this.styleBrush) {
            e.preventDefault();
            this.snapshot();
            const brushCopy = JSON.parse(JSON.stringify(this.styleBrush));
            const bizKeys = [
              "datasetCode", "field", "valueField", "xField", "yField", "title", "text", "content",
              "url", "streamUrl", "camLabel", "imageUrl", "bgImageUrl", "shapeType", "defaultValue", "tabs", "items",
            ];
            bizKeys.forEach((k) => { delete brushCopy[k]; });
            w.style = { ...(w.style || {}), ...brushCopy };
            this._setStyleBrush(null);
            this.selectedId = w.id;
            this.renderAll();
            showToast(`已将样式套用至「${w.title || w.type}」`, "ok");
            return;
          }
          if (e.shiftKey) {
            if (this.selectedId) this.multiSelected.add(this.selectedId);
            if (this.multiSelected.has(w.id)) this.multiSelected.delete(w.id);
            else this.multiSelected.add(w.id);
            this.selectedId = w.id;
            this._syncSelectionVisuals();
            return;
          }
          if (w.groupId && !(this._groupDrillId === w.id)) {
            this._groupDrillId = null;
            this._pendingNarrowToId = null;
            this.multiSelected = new Set(this.widgets.filter((it) => it.groupId === w.groupId).map((it) => it.id));
            this.selectedId = w.id;
            canvas.querySelectorAll(".bi-widget").forEach((n) => {
              n.classList.toggle("selected", n.dataset.wid === w.id);
              n.classList.toggle("multi-selected", this.multiSelected.has(n.dataset.wid));
            });
            this._renderGroupResizeBox(canvas);
            this.renderLayers();
            this.renderInspector();
            this._syncGroupToolbarButtons();
            return;
          }
          if (this.multiSelected.size >= 2 && this.multiSelected.has(w.id)) {
            this._groupDrillId = null;
            this._pendingNarrowToId = w.id;
            this.selectedId = w.id;
            canvas.querySelectorAll(".bi-widget").forEach((n) => {
              n.classList.toggle("selected", n.dataset.wid === w.id);
              n.classList.toggle("multi-selected", this.multiSelected.has(n.dataset.wid));
            });
            this.renderLayers();
            this.renderInspector();
            this._syncGroupToolbarButtons();
            return;
          }
          this._groupDrillId = null;
          this._pendingNarrowToId = null;
          this.multiSelected.clear();
          if (this.selectedId !== w.id) {
            this.selectedId = w.id;
            canvas.querySelectorAll(".bi-widget").forEach((n) => n.classList.remove("selected", "multi-selected"));
            el.classList.add("selected");
            canvas.querySelector(".bi-group-box")?.remove();
            this.renderLayers();
            this.renderInspector();
            this._syncGroupToolbarButtons();
          }
        });

        // 点击对象任意位置均可选中并直接拖拽移动
        this._bindDrag(el, el, w);

        // 8 方向缩放控制点（弹性流式布局容器 ctrl_layout_box 的子项由父布局管理，不挂自由缩放手柄）
        const parentWForHandle = w.parentId ? this.widgets.find((x) => x.id === w.parentId) : null;
        if (!w.locked && parentWForHandle?.type !== "ctrl_layout_box") {
          RESIZE_DIRS.forEach((dir) => {
            const h = document.createElement("div");
            h.className = `bi-handle ${dir}`;
            el.appendChild(h);
            this._bindResize(h, el, w, dir);
          });
        }

        // v18.2 联动连线模式下，右侧渲染拖拽拉线锚点（拖至任意目标组件松手直接建 Connect）
        if (this.wireViewMode) {
          const port = document.createElement("div");
          port.className = "bi-wire-port";
          port.title = "按住拖至目标组件以创建 Signal-Slot Connect";
          el.appendChild(port);
          port.addEventListener("mousedown", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const cRect = canvas.getBoundingClientRect();
            const z = this.zoom || 1;
            const pRect = port.getBoundingClientRect();
            const x1 = (pRect.left - cRect.left + pRect.width / 2) / z;
            const y1 = (pRect.top - cRect.top + pRect.height / 2) / z;
            let svg = canvas.querySelector(".bi-wire-overlay");
            if (!svg) {
              this._renderWireOverlay(canvas, true);
              svg = canvas.querySelector(".bi-wire-overlay");
            }
            const svgNS = "http://www.w3.org/2000/svg";
            const dragPath = document.createElementNS(svgNS, "path");
            dragPath.setAttribute("fill", "none");
            dragPath.setAttribute("stroke", "#F59E0B");
            dragPath.setAttribute("stroke-width", "2.5");
            dragPath.setAttribute("stroke-dasharray", "6 4");
            svg?.appendChild(dragPath);
            let hoverTargetEl = null;
            const onMove = (me) => {
              const x2 = (me.clientX - cRect.left) / z;
              const y2 = (me.clientY - cRect.top) / z;
              const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
              dragPath.setAttribute("d", `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`);
              canvas.querySelectorAll(".is-wire-target-hover").forEach((n) => n.classList.remove("is-wire-target-hover"));
              const elUnder = document.elementFromPoint(me.clientX, me.clientY)?.closest(".bi-widget[data-wid]");
              if (elUnder && elUnder.dataset.wid !== w.id) {
                hoverTargetEl = elUnder;
                elUnder.classList.add("is-wire-target-hover");
              } else {
                hoverTargetEl = null;
              }
            };
            const onUp = () => {
              window.removeEventListener("mousemove", onMove);
              window.removeEventListener("mouseup", onUp);
              dragPath.remove();
              canvas.querySelectorAll(".is-wire-target-hover").forEach((n) => n.classList.remove("is-wire-target-hover"));
              if (hoverTargetEl?.dataset?.wid) {
                this.openAddInteractionModal(w, null, "", hoverTargetEl.dataset.wid);
              }
            };
            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
          });
        }

        el.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const liveW = this._resolveLiveWidget(w);
          if (!liveW) return;
          w = liveW;
          if (w.groupId && this._groupDrillId !== w.id) {
            this._groupDrillId = w.id;
            this.multiSelected.clear();
            this.selectedId = w.id;
            canvas.querySelectorAll(".bi-widget").forEach((n) => {
              n.classList.toggle("selected", n.dataset.wid === w.id);
              n.classList.remove("multi-selected");
            });
            this.renderLayers();
            this.renderInspector();
            showToast("已穿透分组单选该组件，再次双击可修改数据源", "info");
            return;
          }
          this._openWidgetDataModal(w);
        });

        if (!CONTAINER_WIDGET_TYPES.has(w.type)) {
          const wMeta = getUniversalWidgetMeta(w.type);
          if (w.aiDeconstructed && wMeta?.needsData && !(w.dataConfig || {}).datasetCode) {
            const bindTag = document.createElement("button");
            bindTag.type = "button";
            bindTag.className = "bi-need-bind-tag";
            bindTag.title = "点击关联数据集与字段";
            bindTag.textContent = "待绑数据";
            bindTag.addEventListener("mousedown", (ev) => ev.stopPropagation());
            bindTag.addEventListener("click", (ev) => {
              ev.stopPropagation();
              const liveW = this._resolveLiveWidget(w) || w;
              this._openWidgetDataModal(liveW, "data");
            });
            el.appendChild(bindTag);
          }
          const renderW = w.type === "image" ? { ...w, style: { ...(w.style || {}), fit: (w.style || {}).fit || "contain" } } : w;
          const widgetForRender = this.mockPreviewMode && !renderW.dataConfig?.datasetCode
            ? { ...renderW, dataConfig: { ...(renderW.dataConfig || {}), datasetCode: "__mock", xField: renderW.dataConfig?.xField || "name", yField: renderW.dataConfig?.yField || "revenue", valueField: renderW.dataConfig?.valueField || "revenue" } }
            : renderW;
          requestAnimationFrame(() => {
            if (!body.isConnected) return;
            renderBiWidget(body, widgetForRender, effDsMap, {
              linkParams: this.linkParams,
              onLinkClick: linkHandler,
              interactive: false,
              screenVars: this.dashboard?.config?.vars || {},
              pages: this.pages,
              activePageIdx: this.activePageIdx,
              onSwitchPage: (idx) => {
                if (idx >= 0 && idx < this.pages.length && idx !== this.activePageIdx) {
                  this.activePageIdx = idx;
                  this.activeDesignDialogId = null;
                  this.selectedId = null;
                  this.multiSelected.clear();
                  this.renderAll();
                }
              },
            });
          });
        }
        return el;
    };

    if (this.activeDesignDialogId && !this.widgets.some((w) => w.id === this.activeDesignDialogId && w.type === "ctrl_dialog")) {
      this.activeDesignDialogId = null;
    }
    renderScreenWithContainers(canvas, this.widgets, createDesignWidgetNode, {
      designMode: true,
      datasetsMap: effDsMap,
      activeDesignDialogId: this.activeDesignDialogId,
      onExitDesignDialog: () => this.setActiveDesignDialog(null),
      onDesignTabSwitch: () => { this.renderCanvas(); this.renderInspector(); },
      onDesignTabsChange: (cw, act, payload) => this._handleDesignTabsChange(cw, act, payload),
    });
    this._renderGroupResizeBox(canvas);
    this._renderMinimap();
    if (this.wireViewMode) {
      requestAnimationFrame(() => this._renderWireOverlay(canvas));
    }
  }

  _hideBiContextMenu() {
    document.getElementById("biContextMenu")?.remove();
    if (this._biCtxCloseHandler) {
      window.removeEventListener("mousedown", this._biCtxCloseHandler, true);
      this._biCtxCloseHandler = null;
    }
  }

  _showBiCanvasContextMenu(clientX, clientY) {
    this._hideBiContextMenu();
    const menu = document.createElement("div");
    menu.id = "biContextMenu";
    menu.className = "ctx-menu open";
    menu.innerHTML = [
      { id: "paste", label: "粘贴组件", kbd: "Ctrl+V" },
      { id: "import_frag", label: "📥 导入局部组件片段 (JSON)…" },
      { id: "sel_all", label: "全选画布组件", kbd: "Ctrl+A" },
      { sep: true },
      { id: "add_kpi", label: "+ KPI 指标卡" },
      { id: "add_bar", label: "+ 柱状图 (ECharts)" },
      { id: "add_line", label: "+ 折线图 (ECharts)" },
      { id: "add_pie", label: "+ 环形/饼图 (ECharts)" },
      { id: "add_table", label: "+ 明细数据表" },
      { id: "add_title", label: "+ 大屏标题栏" },
      { sep: true },
      { id: "zoom_fit", label: "画布自适应缩放 (Fit)" },
      { id: "canvas_scale", label: "📐 分辨率与组件等比缩放…" },
      { id: "toggle_ruler", label: "显示 / 隐藏标尺参考线" },
      { id: "guides_mgr", label: "参考线精确管理…" },
      { id: "toggle_minimap", label: "显示 / 隐藏导航小地图" },
      { id: "toggle_mock", label: "切换模拟数据预览" },
      { sep: true },
      { id: "photo_deconstruct", label: "📷 AI 照片一键建大屏…" },
      { id: "skin_deep_blue", label: "🎨 精装皮肤：深海科技蓝" },
      { id: "skin_black_gold", label: "🎨 精装皮肤：典雅黑金风" },
      { id: "skin_emerald_industrial", label: "🎨 精装皮肤：黄绿工业风" },
      { id: "skin_cyber_cyan", label: "🎨 精装皮肤：赛博电光青" },
      { id: "skin_carbon_amber", label: "🎨 精装皮肤：碳黑琥珀金" },
      { id: "skin_clean_light", label: "🎨 精装皮肤：极简商务白" },
    ]
      .map((it) =>
        it.sep
          ? '<div class="ctx-sep"></div>'
          : `<button class="ctx-item" data-bctx="${it.id}"><span>${it.label}</span>${it.kbd ? `<span class="ctx-kbd">${it.kbd}</span>` : ""}</button>`
      )
      .join("");
    document.body.appendChild(menu);
    const mh = Math.min(menu.offsetHeight || 360, window.innerHeight - 16);
    menu.style.left = `${Math.min(window.innerWidth - 210, Math.max(6, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(6, clientY))}px`;
    const closeOnOut = (ev) => {
      if (!menu.contains(ev.target)) {
        this._hideBiContextMenu();
      }
    };
    this._biCtxCloseHandler = closeOnOut;
    window.addEventListener("mousedown", closeOnOut, true);
    menu.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-bctx]");
      if (!btn) return;
      const act = btn.dataset.bctx;
      this._hideBiContextMenu();
      if (act === "paste") this.pasteFromClipboard(null);
      else if (act === "import_frag") this.openFragmentIoModal("import");
      else if (act === "sel_all") {
        const topWs = (this.widgets || []).filter((x) => !x.parentId && x.visible !== false);
        this.multiSelected = new Set(topWs.map((x) => x.id));
        this.selectedId = topWs[0]?.id || null;
        this.renderCanvas();
      } else if (act.startsWith("add_")) {
        const wType = act.slice(4);
        if (typeof this.addWidget === "function") this.addWidget(wType);
      } else if (act === "zoom_fit") {
        const zSel = document.getElementById("biZoomSelect");
        if (zSel) { zSel.value = "fit"; zSel.dispatchEvent(new Event("change")); }
      } else if (act === "canvas_scale") this.openCanvasScaleModal();
      else if (act === "toggle_ruler") document.getElementById("btnBiRulerToggle")?.click();
      else if (act === "guides_mgr") this.openGuidesManagerModal();
      else if (act === "toggle_minimap") document.getElementById("btnBiMinimapToggle")?.click();
      else if (act === "toggle_mock") document.getElementById("btnBiMockData")?.click();
      else if (act === "photo_deconstruct") this.openPhotoDeconstructModal();
      else if (act.startsWith("skin_")) {
        const sk = act.slice(5);
        const sel = document.getElementById("biThemePresetSelect");
        if (sel) {
          sel.value = sk;
          sel.dispatchEvent(new Event("change"));
        }
      }
    });
  }

  _updateUnboundBadge() {
    const btn = document.getElementById("btnBiUnboundBadge");
    if (!btn) return;
    const noData = new Set(["title", "text", "textbox", "decoration", "shape", "image", "page_nav", "clock", "marquee", "countdown", "video", "iframe", "filter", "viz_hls_video", "viz_mermaid", "gl_globe"]);
    const unbound = (this.widgets || []).filter((w) => {
      if (!w || w.visible === false) return false;
      const t = String(w.type || "");
      if (noData.has(t) || t.startsWith("ctrl_")) return false;
      const dc = w.dataConfig || {};
      return Boolean(dc.aiNeedBind) || !dc.datasetCode;
    });
    if (unbound.length > 0) {
      btn.style.display = "";
      btn.textContent = `待绑数据 (${unbound.length})`;
    } else {
      btn.style.display = "none";
    }
  }

  _syncPhotoReferenceOverlay() {
    const c = this.config?.canvas || {};
    const refUrl = c.aiReferenceImageUrl || c.bgImageUrl || "";
    const wrap = document.getElementById("biPhotoOverlayWrap");
    if (wrap) wrap.style.display = refUrl ? "inline-flex" : "none";
    const canvas = document.getElementById("biCanvas");
    if (!canvas) return;
    let ov = canvas.querySelector("#biPhotoRefOverlay");
    const op = Number(this._photoOverlayOpacity || 0);
    if (!refUrl || op <= 0) {
      if (ov) ov.remove();
      return;
    }
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "biPhotoRefOverlay";
      ov.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:9990;background-size:cover;background-position:center;background-repeat:no-repeat;";
      canvas.appendChild(ov);
    }
    ov.style.backgroundImage = `url("${refUrl.replace(/"/g, '\\"')}")`;
    ov.style.opacity = String(op / 100);
  }

  openPhotoDeconstructModal() {
    document.getElementById("biPhotoDecModal")?.remove();
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    const wrap = document.createElement("div");
    wrap.id = "biPhotoDecModal";
    wrap.className = "modal-mask open";
    const widgetTypeOpts = [
      "kpi", "line", "bar", "pie", "gauge", "liquid", "table", "map",
      "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp",
      "title", "textbox", "image", "page_nav", "decoration", "clock",
    ];
    wrap.innerHTML = `
      <div class="modal-card" style="width:760px;max-width:96vw;">
        <div class="modal-head">
          <span>📷 AI 照片解构大屏（支持选图 / 拖拽 / Ctrl+V 贴图 · 可视化预检）</span>
          <button type="button" class="btn btn-xs btn-ghost" id="biPhotoDecClose">✕</button>
        </div>
        <div class="modal-body" style="display:grid;gap:8px;max-height:76vh;overflow:auto;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="prop-grid" style="grid-template-columns:76px 1fr;">
              <label>参考照片</label>
              <input type="file" id="biPhotoDecFile" accept="image/png,image/jpeg,image/webp" class="ctrl-input" />
              <label>解构模式</label>
              <select class="ctrl-select" id="biPhotoDecMode">
                <option value="fidelity" selected>高保真复刻（保留构图与主体）</option>
                <option value="inspire">灵感换肤（提炼风格重排组件）</option>
              </select>
              <label>底图策略</label>
              <select class="ctrl-select" id="biPhotoDecBg">
                <option value="clean_blur" selected>无重影柔和氛围底图</option>
                <option value="original">保留原图透底参照</option>
                <option value="skin_only">仅提炼皮肤配色</option>
              </select>
            </div>
            <div class="prop-grid" style="grid-template-columns:76px 1fr;">
              <label>数据绑定</label>
              <select class="ctrl-select" id="biPhotoDecBind">
                <option value="unbound" selected>预留「待绑数据」占位</option>
                <option value="auto_sample">自动智能填充样例数据</option>
              </select>
              <label>主题提示</label>
              <input class="ctrl-input" id="biPhotoDecPrompt" placeholder="可选：如 智慧工厂能源管控驾驶舱" />
              <label>引擎状态</label>
              <div id="biPhotoDecEngineInfo" style="font-size:11px;color:var(--text-secondary);display:flex;align-items:center;gap:6px;min-height:26px;">上传图片后点击「预检识别框」或直接生成</div>
            </div>
          </div>
          <div id="biPhotoDecDrop" style="position:relative;min-height:150px;max-height:250px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;color:var(--text-tertiary);font-size:12px;overflow:hidden;background:var(--bg-muted,#0b1220);">
            <span>点击上方选择图片、将截图拖入此处，或按 Ctrl+V 直接粘贴截图</span>
          </div>
          <div id="biPhotoDecPalette" style="display:none;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);"></div>
          <div id="biPhotoDecBlocksWrap" style="display:none;max-height:180px;overflow:auto;border:1px solid var(--border-subtle);border-radius:6px;">
            <table class="data-table" style="width:100%;font-size:12px;">
              <thead><tr><th style="width:34px;">保留</th><th>识别组件标题</th><th style="width:128px;">组件类型</th><th style="width:62px;">置信度</th><th>检测依据</th></tr></thead>
              <tbody id="biPhotoDecBlocksBody"></tbody>
            </table>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;">
          <button type="button" class="btn btn-sm" id="biPhotoDecPreviewBtn">🔍 预检识别框</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-sm" id="biPhotoDecCancel">取消</button>
            <button type="button" class="btn btn-sm btn-primary" id="biPhotoDecRun">开始解构生成</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    let dataUrl = "";
    let previewBlocks = null;

    const renderPreviewStage = () => {
      const box = wrap.querySelector("#biPhotoDecDrop");
      if (!dataUrl) return;
      const boxColors = ["#38BDF8", "#22C55E", "#F59E0B", "#A855F7", "#FB7185", "#2DD4BF"];
      const overlayHtml = Array.isArray(previewBlocks)
        ? previewBlocks.filter((b) => !b.excluded).map((b, idx) => {
          const col = boxColors[idx % boxColors.length];
          const l = (Number(b.x_pct || 0) * 100).toFixed(2);
          const t = (Number(b.y_pct || 0) * 100).toFixed(2);
          const w = (Number(b.w_pct || 0.2) * 100).toFixed(2);
          const h = (Number(b.h_pct || 0.2) * 100).toFixed(2);
          return `<div title="${esc(b.title)} (${esc(b.type)} · ${Math.round((b.confidence || 0.8) * 100)}%)" style="position:absolute;left:${l}%;top:${t}%;width:${w}%;height:${h}%;border:1.5px solid ${col};background:${col}1f;box-sizing:border-box;pointer-events:none;">
            <span style="position:absolute;left:0;top:0;background:${col};color:#09111f;font-size:10px;line-height:14px;padding:0 4px;font-weight:600;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;">${esc(b.type)}·${Math.round((b.confidence || 0.8) * 100)}%</span>
          </div>`;
        }).join("")
        : "";
      box.innerHTML = `<div style="position:relative;display:inline-block;max-height:242px;max-width:100%;line-height:0;">
        <img src="${dataUrl}" style="max-height:242px;max-width:100%;object-fit:contain;display:block;" />
        ${overlayHtml}
      </div>`;
    };

    const renderBlocksTable = () => {
      const twrap = wrap.querySelector("#biPhotoDecBlocksWrap");
      const tbody = wrap.querySelector("#biPhotoDecBlocksBody");
      if (!Array.isArray(previewBlocks) || !previewBlocks.length) {
        twrap.style.display = "none";
        return;
      }
      twrap.style.display = "block";
      tbody.innerHTML = previewBlocks.map((b, idx) => `
        <tr>
          <td style="text-align:center;"><input type="checkbox" data-pblk-keep="${idx}" ${b.excluded ? "" : "checked"} /></td>
          <td class="meta-cell-edit"><input type="text" data-pblk-title="${idx}" value="${esc(b.title || "")}" /></td>
          <td class="meta-cell-edit"><select data-pblk-type="${idx}">${widgetTypeOpts.map((t) => `<option value="${t}" ${b.type === t ? "selected" : ""}>${t}</option>`).join("")}</select></td>
          <td class="mono" style="text-align:center;">${Math.round((b.confidence || 0.8) * 100)}%</td>
          <td style="font-size:11px;color:var(--text-secondary);">${esc(b.detect_reason || "—")}</td>
        </tr>`).join("");
      tbody.querySelectorAll("[data-pblk-keep]").forEach((el) => {
        el.onchange = () => { previewBlocks[Number(el.dataset.pblkKeep)].excluded = !el.checked; renderPreviewStage(); };
      });
      tbody.querySelectorAll("[data-pblk-title]").forEach((el) => {
        el.oninput = () => {
          const blk = previewBlocks[Number(el.dataset.pblkTitle)];
          blk.title = el.value;
          blk.text = el.value;
        };
      });
      tbody.querySelectorAll("[data-pblk-type]").forEach((el) => {
        el.onchange = () => {
          const blk = previewBlocks[Number(el.dataset.pblkType)];
          blk.type = el.value;
          blk.crop_subject = el.value === "image";
          renderPreviewStage();
        };
      });
    };

    const loadImageFile = (f) => {
      if (!f) return;
      if (f.size > 12 * 1024 * 1024) { showToast("图片体积不能超过 12MB", "err"); return; }
      const fr = new FileReader();
      fr.onload = () => {
        dataUrl = String(fr.result || "");
        previewBlocks = null;
        wrap.querySelector("#biPhotoDecBlocksWrap").style.display = "none";
        wrap.querySelector("#biPhotoDecPalette").style.display = "none";
        renderPreviewStage();
      };
      fr.readAsDataURL(f);
    };

    const onPaste = (ev) => {
      const items = ev.clipboardData?.items || [];
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) { loadImageFile(f); showToast("已从剪贴板粘贴参考图片", "ok"); break; }
        }
      }
    };
    window.addEventListener("paste", onPaste);

    const close = () => {
      window.removeEventListener("paste", onPaste);
      wrap.remove();
    };
    wrap.querySelector("#biPhotoDecClose").onclick = close;
    wrap.querySelector("#biPhotoDecCancel").onclick = close;
    wrap.querySelector("#biPhotoDecFile").onchange = (ev) => loadImageFile(ev.target.files?.[0]);

    const dropEl = wrap.querySelector("#biPhotoDecDrop");
    dropEl.ondragover = (ev) => { ev.preventDefault(); dropEl.style.borderColor = "var(--accent,#38BDF8)"; };
    dropEl.ondragleave = () => { dropEl.style.borderColor = "var(--border-subtle)"; };
    dropEl.ondrop = (ev) => {
      ev.preventDefault();
      dropEl.style.borderColor = "var(--border-subtle)";
      const f = ev.dataTransfer?.files?.[0];
      if (f && f.type.startsWith("image/")) loadImageFile(f);
    };

    wrap.querySelector("#biPhotoDecPreviewBtn").onclick = async () => {
      if (!dataUrl) { showToast("请先选择、拖入或粘贴参考照片", "err"); return; }
      const btn = wrap.querySelector("#biPhotoDecPreviewBtn");
      btn.disabled = true;
      btn.textContent = "预检分析中…";
      try {
        const res = await api.previewPhotoDeconstruct({
          image_base64: dataUrl,
          prompt: wrap.querySelector("#biPhotoDecPrompt").value.trim(),
          mode: wrap.querySelector("#biPhotoDecMode").value,
        });
        previewBlocks = (res.blocks || []).map((b) => ({ ...b, excluded: false }));
        if (Array.isArray(res.valid_types) && res.valid_types.length) {
          res.valid_types.forEach((vt) => { if (!widgetTypeOpts.includes(vt)) widgetTypeOpts.push(vt); });
        }
        const engLabel = res.engine_used === "vlm" ? `多模态 VLM (${res.vlm_model || "已启用"})` : "本地 CV v2 引擎";
        const fbTxt = res.vlm_fallback_reason ? ` · ${res.vlm_fallback_reason}` : "";
        wrap.querySelector("#biPhotoDecEngineInfo").innerHTML = `<span class="badge">${esc(engLabel)}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(res.vlm_fallback_reason || "")}">皮肤: ${esc(res.skin_key)} · ${previewBlocks.length} 区块${esc(fbTxt)}</span>`;
        const palEl = wrap.querySelector("#biPhotoDecPalette");
        const pals = res.palette_hex || [];
        if (pals.length) {
          palEl.style.display = "flex";
          palEl.innerHTML = `<span>提取色板:</span>${pals.map((c) => `<span title="${esc(c)}" style="display:inline-block;width:16px;height:12px;border-radius:2px;border:1px solid rgba(255,255,255,.25);background:${esc(c)};"></span>`).join("")}<span class="mono">${esc(res.detected?.width || 0)}×${esc(res.detected?.height || 0)} (${esc(res.detected?.format || "")})</span>`;
        }
        renderPreviewStage();
        renderBlocksTable();
      } catch (err) {
        showToast(err?.message || "识图预检失败", "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "🔍 预检识别框";
      }
    };

    wrap.querySelector("#biPhotoDecRun").onclick = async () => {
      if (!dataUrl) { showToast("请先选择、拖入或粘贴参考照片", "err"); return; }
      const btn = wrap.querySelector("#biPhotoDecRun");
      btn.disabled = true;
      btn.textContent = "解构中…";
      try {
        const payload = {
          image_base64: dataUrl,
          prompt: wrap.querySelector("#biPhotoDecPrompt").value.trim(),
          bg_mode: wrap.querySelector("#biPhotoDecBg").value,
          bind_mode: wrap.querySelector("#biPhotoDecBind").value,
          mode: wrap.querySelector("#biPhotoDecMode").value,
          scene_code: this.dashboard?.scene_code || "general",
        };
        if (Array.isArray(previewBlocks) && previewBlocks.length) {
          payload.custom_blocks = previewBlocks.filter((b) => !b.excluded);
        }
        const res = await api.aiDeconstructScreen(payload);
        close();
        const engNote = res.engine_used === "vlm" ? "多模态 VLM" : (res.engine_used === "preview_customized" ? "预检微调" : "本地 CV v2");
        showToast(`已生成大屏「${res.title}」（${res.widget_count} 组件 · ${engNote}）`, "ok");
        if (this.ctx?.reloadDashboards) await this.ctx.reloadDashboards();
        if (res.id) await this.loadDashboard(res.id);
      } catch (err) {
        showToast(err?.message || "照片解构失败", "err");
        btn.disabled = false;
        btn.textContent = "开始解构生成";
      }
    };
  }

  openBatchBindModal() {
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    const noData = new Set(["title", "text", "textbox", "decoration", "shape", "image", "page_nav", "clock", "marquee", "countdown", "video", "iframe", "filter", "viz_hls_video", "viz_mermaid", "gl_globe"]);
    const unbound = (this.widgets || []).filter((w) => {
      if (!w || w.visible === false) return false;
      const t = String(w.type || "");
      if (noData.has(t) || t.startsWith("ctrl_")) return false;
      const dc = w.dataConfig || {};
      return Boolean(dc.aiNeedBind) || !dc.datasetCode;
    });
    if (!unbound.length) { showToast("当前大屏所有数据组件均已绑定数据集", "ok"); return; }
    const datasets = this.ctx?.getDatasets ? this.ctx.getDatasets() : [];
    document.getElementById("biBatchBindModal")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "biBatchBindModal";
    wrap.className = "modal-mask open";
    const rowsHtml = unbound.map((w) => `
      <tr>
        <td style="padding:4px 8px;">${esc(w.title || w.id)}</td>
        <td style="padding:4px 8px;" class="mono">${esc(w.type)}</td>
        <td class="meta-cell-edit"><select data-bb-wid="${esc(w.id)}">${buildDatasetSelectOptionsHtml(datasets, (w.dataConfig || {}).datasetCode || "", true)}</select></td>
      </tr>`).join("");
    wrap.innerHTML = `
      <div class="modal-card" style="width:640px;max-width:94vw;">
        <div class="modal-head">
          <span>批量关联数据集（待绑 ${unbound.length} 项）</span>
          <button type="button" class="btn btn-xs btn-ghost" id="biBbClose">✕</button>
        </div>
        <div class="modal-body" style="max-height:60vh;overflow:auto;">
          <table class="data-table" style="width:100%;">
            <thead><tr><th>组件标题</th><th style="width:110px;">类型</th><th style="width:250px;">关联数据集</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;">
          <button type="button" class="btn btn-sm" id="btnBiAutoSmartBind" title="按组件类型与标题关键词自动匹配最优数据集">✨ 一键智能匹配字段</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-sm" id="biBbCancel">取消</button>
            <button type="button" class="btn btn-sm btn-primary" id="biBbApply">应用并刷新数据</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.querySelector("#biBbClose").onclick = close;
    wrap.querySelector("#biBbCancel").onclick = close;
    wrap.querySelector("#btnBiAutoSmartBind").onclick = () => {
      if (!datasets.length) { showToast("当前暂无可用数据集", "err"); return; }
      const pickBestDs = (w) => {
        const title = `${w.title || ""} ${w.type || ""}`.toLowerCase();
        const preferByType = {
          map: ["region_geo", "region_summary"],
          device_lamp: ["equip_metrics"],
          alert_feed: ["equip_metrics"],
          liquid: ["equip_metrics", "kpi_monthly"],
          peak_bar: ["energy_power_monthly", "kpi_monthly"],
          pie: ["category_share", "region_summary"],
          quad_kpi: ["category_share", "kpi_monthly"],
          multi_gauge: ["dept_budget", "kpi_monthly"],
          progress: ["dept_budget"],
          table: ["sales", "equip_metrics"],
          kpi: ["kpi_monthly", "sales"],
          line: ["kpi_monthly", "energy_power_monthly"],
          bar: ["region_summary", "sales"],
          pk_bar: ["region_summary", "dept_budget"],
        };
        for (const ds of datasets) {
          const nm = `${ds.name || ""} ${ds.code || ""}`.toLowerCase();
          if ((title.includes("设备") || title.includes("预警")) && (nm.includes("equip") || nm.includes("设备"))) return ds.code;
          if ((title.includes("地图") || title.includes("区域")) && (nm.includes("region") || nm.includes("区域"))) return ds.code;
          if ((title.includes("能源") || title.includes("电量") || title.includes("峰值")) && (nm.includes("energy") || nm.includes("能"))) return ds.code;
          if ((title.includes("预算") || title.includes("部门")) && (nm.includes("budget") || nm.includes("部门"))) return ds.code;
        }
        const prefs = preferByType[w.type] || [];
        for (const code of prefs) {
          if (datasets.some((d) => d.code === code)) return code;
        }
        return datasets[0].code;
      };
      let matched = 0;
      wrap.querySelectorAll("select[data-bb-wid]").forEach((sel) => {
        const w = (this.widgets || []).find((x) => x.id === sel.dataset.bbWid);
        if (!w) return;
        const best = pickBestDs(w);
        if (best) { sel.value = best; matched += 1; }
      });
      showToast(`已为 ${matched} 个组件智能推荐数据集，点击「应用并刷新数据」生效`, "ok");
    };
    wrap.querySelector("#biBbApply").onclick = async () => {
      this.snapshot("批量绑定数据集");
      let boundCnt = 0;
      wrap.querySelectorAll("select[data-bb-wid]").forEach((sel) => {
        const wid = sel.dataset.bbWid;
        const code = sel.value;
        if (!code) return;
        const w = (this.widgets || []).find((x) => x.id === wid);
        if (!w) return;
        w.dataConfig = w.dataConfig || {};
        w.dataConfig.datasetCode = code;
        delete w.dataConfig.aiNeedBind;
        const ds = datasets.find((d) => d.code === code);
        const flds = (ds?.fields || []).map((f) => (typeof f === "string" ? f : f.name));
        if (flds.length) {
          if (w.type === "kpi" || w.type === "gauge" || w.type === "liquid") {
            w.dataConfig.valueField = flds[flds.length - 1];
          } else if (w.type === "table") {
            w.dataConfig.columns = flds.slice(0, 6);
          } else {
            w.dataConfig.xField = flds[0];
            w.dataConfig.yField = flds[1] || flds[0];
            if (flds[2] && ["line", "bar", "pk_bar", "combo", "multi_gauge"].includes(w.type)) {
              w.dataConfig.yField2 = flds[2];
            }
          }
        }
        boundCnt += 1;
      });
      close();
      if (boundCnt > 0) {
        showToast(`已批量关联 ${boundCnt} 个组件的数据集`, "ok");
        await this.refreshData();
        this.renderAll();
      }
    };
  }

  _showBiContextMenu(clientX, clientY, w) {
    this._hideBiContextMenu();
    const menu = document.createElement("div");
    menu.id = "biContextMenu";
    menu.className = "ctx-menu open";
    const isEc = (w.style || {}).renderer === "echarts";
    const isChart = ["bar", "line", "pie", "combo", "gauge", "radar", "funnel", "scatter"].includes(w.type);
    const isDataEditable = ["table", "line", "bar", "kpi", "ctrl_label", "ctrl_lcd", "ctrl_progress_bar"].includes(w.type);
    const containers = this.widgets.filter((x) => CONTAINER_WIDGET_TYPES.has(x.type) && x.id !== w.id && !this._isDescendantOf(x.id, w.id));
    const hasMulti = this.multiSelected.size >= 2 && this.multiSelected.has(w.id);
    const selList = hasMulti ? this.widgets.filter((x) => this.multiSelected.has(x.id)) : [w];
    const hasGrouped = selList.some((x) => Boolean(x.groupId));
    const allSameGroup = selList.length >= 2 && Boolean(selList[0].groupId) && selList.every((x) => x.groupId === selList[0].groupId);
    const canGroup = selList.length >= 2 && !allSameGroup;
    menu.innerHTML = [
      ...(canGroup ? [{ id: "group", label: `❏ 组合选中组件 (${selList.length})`, kbd: "Ctrl+G" }] : []),
      ...(hasGrouped ? [{ id: "ungroup", label: "⧉ 取消组合", kbd: "Ctrl+Shift+G" }] : []),
      ...(canGroup || hasGrouped ? [{ sep: true }] : []),
      { id: "config_ix", label: "⚡ 配置信号-槽联动…" },
      { id: "view_connect", label: "🔗 查看此控件 Signal / Connect" },
      ...(w.type === "image" ? [{ id: "img_tx", label: "✂ 裁剪 / 缩放 / 旋转" }] : []),
      ...(isDataEditable ? [{ id: "config_wb", label: "✎ 配置数据修改与回写…" }] : []),
      { sep: true },
      ...(CONTAINER_WIDGET_TYPES.has(w.type) ? [
        { id: "adjust_size", label: "⤢ 自适应包裹子组件 (Adjust Size)", kbd: "Ctrl+J" },
        { id: "break_layout", label: "⬚ 拆解容器布局（保留子组件）" },
      ] : []),
      { id: "wrap_in:ctrl_layout_box:row", label: "⊞ 一键装入：水平弹性布局" },
      { id: "wrap_in:ctrl_layout_box:column", label: "⊞ 一键装入：垂直弹性布局" },
      { id: "wrap_in:ctrl_layout_box:grid", label: "⊞ 一键装入：网格布局 (Grid)" },
      { id: "wrap_in:ctrl_group_box", label: "❏ 一键装入：分组框" },
      { id: "wrap_in:ctrl_toolbox", label: "▤ 一键装入：手风琴抽屉" },
      { id: "wrap_in:ctrl_splitter", label: "◫ 一键装入：分割容器" },
      ...((() => {
        const fam = [
          ["ctrl_input", "ctrl_spinbox", "ctrl_select", "ctrl_slider", "ctrl_dial"],
          ["ctrl_label", "ctrl_lcd", "ctrl_led", "ctrl_progress_bar"],
          ["ctrl_button", "ctrl_split_button"],
          ["bar", "line", "combo", "ec_stacked_bar", "ec_hbar", "ec_area_stack", "ec_histogram_pareto", "ec_race_bar"],
          ["pie", "ec_nested_pie", "ec_radial_bar", "ec_sunburst", "ec_treemap"],
          ["ec_dumbbell", "ec_bullet", "ec_waterfall"],
        ].find((grp) => grp.includes(w.type));
        if (!fam || hasMulti) return [];
        return fam
          .filter((t2) => t2 !== w.type)
          .slice(0, 3)
          .map((t2) => {
            const m = UNIVERSAL_WIDGET_LIBRARY.find((x) => x.type === t2);
            return { id: `morph_to:${t2}`, label: `⇄ 变形为：${m?.fallback || t2}` };
          });
      })()),
      ...(w.parentId ? [{ id: "detach_parent", label: "↗ 移出当前 Qt 容器" }] : []),
      ...(!w.parentId && containers.length ? containers.slice(0, 4).map((c) => ({ id: `move_into:${c.id}`, label: `❏ 移入容器：${(c.title || c.id).slice(0, 14)}` })) : []),
      ...(w.parentId || containers.length ? [{ sep: true }] : []),
      ...(hasMulti ? [
        { id: "align:left", label: "⊞ 左对齐选中组件" },
        { id: "align:top", label: "⊞ 顶对齐选中组件" },
        { id: "align:dist_h", label: "⊞ 水平等距分布" },
        { id: "align:dist_v", label: "⊞ 垂直等距分布" },
        { id: "align:same_w", label: "⊞ 统一同宽" },
        { sep: true },
      ] : []),
      { id: "copy", label: hasMulti ? `复制选中 (${selList.length})` : "复制组件", kbd: "Ctrl+C" },
      { id: "cut", label: hasMulti ? `剪切选中 (${selList.length})` : "剪切组件", kbd: "Ctrl+X" },
      { id: "paste", label: "粘贴组件", kbd: "Ctrl+V" },
      { id: "dup", label: "就地复刻", kbd: "Ctrl+D" },
      { id: "dup_array", label: "⊞ 矩阵阵列克隆 (R×C)…" },
      { id: "snap_grid", label: `⊞ 对齐至网格 (${this.gridStep || 8}px)` },
      ...(!w.parentId ? [
        { id: "center_canvas_h", label: "↔ 画布水平居中" },
        { id: "center_canvas_v", label: "↕ 画布垂直居中" },
      ] : []),
      ...((this.widgets || []).filter((x) => x.visible !== false && x.type === w.type).length >= 2
        ? [{ id: "select_same_type", label: `⊞ 选中同类型组件 (${(this.widgets || []).filter((x) => x.visible !== false && x.type === w.type).length} 个)` }]
        : []),
      ...((this.pages || []).length >= 2 ? [
        { id: "copy_to_page", label: "⧉ 复制到其他子页…" },
        { id: "move_to_page", label: "↗ 移动到其他子页…" },
        { id: "clone_all_pages", label: "⊞ 同步克隆到其余全部子页" },
      ] : []),
      { id: "reset_size", label: "重置推荐尺寸" },
      { id: "ratio_16_9", label: "📐 规整为 16:9 画幅" },
      { id: "ratio_4_3", label: "📐 规整为 4:3 画幅" },
      { id: "ratio_1_1", label: "📐 规整为 1:1 正方" },
      { id: "brush", label: "复制外观样式刷" },
      { id: "style_presets", label: "🎨 外观样式预设库…" },
      ...this._findConnectedPeerWidgets(w.id).slice(0, 4).map((p) => ({
        id: `jump_peer:${p.pageIdx}:${p.widget.id}`,
        label: `${p.dir === "out" ? "→ 跳至下游" : "← 跳至上游"}：${String(p.widget.title || p.widget.objectName || p.widget.id).slice(0, 14)}`,
      })),
      { id: "save_snippet", label: "收藏为复用模块" },
      { id: "duplicate_array", label: "⊞ N×M 等距阵列克隆…" },
      { id: "mirror_clone_h", label: "⇆ 沿画布中轴镜像克隆" },
      { id: "morph_widget", label: "⇄ 原地无损转换类型…" },
      { id: "export_frag", label: "📤 导出局部片段 (JSON)…" },
      ...(this.multiSelected && this.multiSelected.size === 2 ? [{ id: "swap_two", label: "⇄ 互换两选中组件位置" }] : []),
      ...(this.multiSelected && this.multiSelected.size >= 2 ? [
        { id: "form_layout", label: "⊟ 表单双列对齐 (QFormLayout)" },
        { id: "grid_arrange", label: "⊞ 自由画布宫格排布…" },
        { id: "sort_slots_title", label: "↕ 按标题自然序重排槽位" },
        { id: "fill_canvas_w", label: "↔ 等宽平分铺满画布宽度" },
        { id: "fill_canvas_h", label: "↕ 等高平分铺满画布高度" },
        { id: "stack_tight_h", label: "⇥ 水平零间距无缝紧贴" },
        { id: "stack_tight_v", label: "⤓ 垂直零间距无缝紧贴" },
        { id: "center_grp_both", label: "⌖ 组合整体居中至画布中心" },
        { id: "dock_grp_top", label: "⤒ 组合整体贴靠画布顶边" },
        { id: "dock_grp_bottom", label: "⤓ 组合整体贴靠画布底边" },
        { id: "scale_group", label: "⤢ 等比缩放选中组合…" },
        { id: "batch_transform", label: "⌖ 批量像素微调与统一尺寸…" },
        { id: "unify_size", label: "⬚ 统一选中宽高 (最大/最小/均值)…" },
        { id: "wrap_dialog", label: "❏ 封装为标准确认/取消弹窗…" },
        { id: "wrap_tabs", label: "🗂 封装为 QTabWidget 多页签容器" },
        { id: "sync_style", label: "🎨 同步主选组件外观样式" },
        { id: "sync_data_binding", label: "🔗 同步主选组件数据源绑定" },
        { id: "wire_master_detail", label: "⚡ 一键生成主从级联联动" },
        { id: "card_chrome", label: "✨ 统一卡片外观皮肤预设…" },
      ] : []),
      ...(isChart ? [{ id: "toggle_ec", label: isEc ? "切换为轻量 Canvas 渲染" : "✦ 升级为 ECharts 渲染" }] : []),
      { id: "export_png", label: "导出此组件为 PNG" },
      { sep: true },
      { id: "up", label: "上移一层" },
      { id: "down", label: "下移一层" },
      { id: "top", label: "置于顶层" },
      { id: "bottom", label: "置于底层" },
      { id: "lock", label: w.locked ? "解除锁定" : "锁定位置" },
      { sep: true },
      { id: "del", label: hasMulti ? `删除选中组件 (${selList.length})` : "删除组件", danger: true },
    ]
      .map((it) =>
        it.sep
          ? '<div class="ctx-sep"></div>'
          : `<button class="ctx-item ${it.danger ? "danger" : ""}" data-bctx="${it.id}"><span>${it.label}</span>${it.kbd ? `<span class="ctx-kbd">${it.kbd}</span>` : ""}</button>`
      )
      .join("");
    menu.classList.add("is-scrollable");
    document.body.appendChild(menu);
    const mh = Math.min(menu.offsetHeight || 420, window.innerHeight - 16);
    menu.style.left = `${Math.min(window.innerWidth - 220, Math.max(6, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - mh - 8, Math.max(6, clientY))}px`;

    if (this._biCtxCloseHandler) {
      window.removeEventListener("mousedown", this._biCtxCloseHandler, true);
    }
    const closeOnOut = (ev) => {
      if (!menu.contains(ev.target)) {
        this._hideBiContextMenu();
      }
    };
    this._biCtxCloseHandler = closeOnOut;
    window.addEventListener("mousedown", closeOnOut, true);

    menu.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-bctx]");
      if (!btn) return;
      const act = btn.dataset.bctx;
      this._hideBiContextMenu();
      window.removeEventListener("mousedown", closeOnOut, true);
      if (act === "config_ix") {
        this.openAddInteractionModal(w);
      } else if (act === "view_connect") {
        this.openInteractionsOverviewModal(w.id);
      } else if (act === "img_tx") {
        this._startBiImageInlineEdit(w);
      } else if (act === "config_wb") {
        this.selectedId = w.id;
        w.editConfig = { ...(w.editConfig || {}), enabled: true };
        this._openWidgetDataModal(w, "data");
      } else if (act === "adjust_size") {
        this.adjustContainerSize(w.id);
      } else if (act === "break_layout") {
        const kids = this.widgets.filter((x) => x.parentId === w.id);
        this.snapshot("拆解容器布局");
        const canvasEl = document.getElementById("biCanvas");
        const z = this.zoom || 1;
        const parentHostEl = w.parentId
          ? canvasEl?.querySelector(`.bi-widget[data-wid="${w.parentId}"] .qct-body, .bi-widget[data-wid="${w.parentId}"] .bi-widget-body`)
          : canvasEl;
        const baseRect = (parentHostEl || canvasEl)?.getBoundingClientRect();
        kids.forEach((cw, idx) => {
          const kidEl = canvasEl?.querySelector(`.bi-widget[data-wid="${cw.id}"]`);
          const kr = kidEl ? kidEl.getBoundingClientRect() : null;
          if (kr && baseRect && kr.width > 0 && kr.height > 0) {
            cw.x = Math.max(8, Math.round((kr.left - baseRect.left) / z));
            cw.y = Math.max(8, Math.round((kr.top - baseRect.top) / z));
            if (w.type === "ctrl_layout_box") {
              cw.w = Math.max(40, Math.round(kr.width / z));
              cw.h = Math.max(28, Math.round(kr.height / z));
            }
          } else {
            cw.x = Math.max(8, Number(w.x || 20) + Number(cw.x || 0) + idx * 14);
            cw.y = Math.max(8, Number(w.y || 20) + Number(cw.y || 0) + idx * 14);
          }
          delete cw.layoutOrder;
          if (w.parentId) {
            cw.parentId = w.parentId;
            cw.parentTab = w.parentTab || "default";
          } else {
            delete cw.parentId;
            delete cw.parentTab;
          }
        });
        // 清理指向被拆解容器的孤儿信号-槽联动
        if (Array.isArray(this.dashboard?.config?.interactions)) {
          this.dashboard.config.interactions = this.dashboard.config.interactions.filter(
            (r) => r.sourceId !== w.id && r.targetId !== w.id
          );
        }
        this.widgets.splice(this.widgets.indexOf(w), 1);
        this.selectedId = kids[0]?.id || null;
        this.renderAll();
        showToast(`已拆解容器并按真实坐标释放 ${kids.length} 个子组件`, "ok");
      } else if (act.startsWith("wrap_in:")) {
        const parts = act.split(":");
        const cType = parts[1];
        const dir = parts[2] || "row";
        const commonParentId = w.parentId || null;
        const commonParentTab = w.parentTab || null;
        const targets = selList.filter((x) => (x.parentId || null) === commonParentId);
        if (!targets.length) {
          showToast("请选择同一层级下的组件装入新容器", "info");
          return;
        }
        this.snapshot("一键装入容器");
        const minX = Math.min(...targets.map((t2) => Number(t2.x || 0)));
        const minY = Math.min(...targets.map((t2) => Number(t2.y || 0)));
        const maxX = Math.max(...targets.map((t2) => Number(t2.x || 0) + Number(t2.w || 200)));
        const maxY = Math.max(...targets.map((t2) => Number(t2.y || 0) + Number(t2.h || 80)));
        const cMeta = UNIVERSAL_WIDGET_LIBRARY.find((m) => m.type === cType);
        const cId = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const cStyle = {
          ...getDefaultWidgetStyle(cType),
          ...(cType === "ctrl_layout_box" ? { direction: dir, gap: 8, ...(dir === "grid" ? { columns: Math.min(3, Math.max(2, Math.ceil(Math.sqrt(targets.length)))) } : {}) } : {}),
        };
        const contW = {
          id: cId,
          type: cType,
          title: cMeta?.fallback || "容器",
          x: Math.max(8, minX - 10),
          y: Math.max(8, minY - 32),
          w: Math.max(280, maxX - minX + 24),
          h: Math.max(180, maxY - minY + 48),
          zIndex: Math.max(1, Math.min(...targets.map((t2) => Number(t2.zIndex || 2)))),
          visible: true,
          locked: false,
          ...(commonParentId ? { parentId: commonParentId, parentTab: commonParentTab || "default" } : {}),
          style: cStyle,
          dataConfig: {},
        };
        this.widgets.push(contW);
        const tabKey = this._getContainerActiveTab(contW);
        targets.forEach((tw, idx) => {
          tw.parentId = cId;
          tw.parentTab = cType === "ctrl_splitter" ? (idx === 0 ? "pane_a" : "pane_b") : tabKey;
          tw.layoutOrder = idx;
          tw.x = cType === "ctrl_layout_box" ? 0 : Math.max(6, Number(tw.x || 0) - contW.x);
          tw.y = cType === "ctrl_layout_box" ? 0 : Math.max(6, Number(tw.y || 0) - contW.y - 24);
        });
        this.multiSelected.clear();
        this.selectedId = cId;
        this.renderAll();
        showToast(`已将 ${targets.length} 个组件装入「${contW.title}」`, "ok");
      } else if (act.startsWith("morph_to:")) {
        const nextType = act.slice("morph_to:".length);
        const m = UNIVERSAL_WIDGET_LIBRARY.find((x) => x.type === nextType);
        if (m) {
          this.snapshot(`控件变形为 ${m.fallback}`);
          w.type = nextType;
          w.style = { ...getDefaultWidgetStyle(nextType), ...(w.style || {}) };
          this.renderAll();
          showToast(`已无损变形为「${m.fallback}」（保留数据绑定与信号槽）`, "ok");
        }
      } else if (act === "detach_parent") {
        this.snapshot("移出容器");
        const canvasEl = document.getElementById("biCanvas");
        const nodeEl = canvasEl?.querySelector(`.bi-widget[data-wid="${w.id}"]`);
        if (canvasEl && nodeEl) {
          const cRect = canvasEl.getBoundingClientRect();
          const nRect = nodeEl.getBoundingClientRect();
          const sc = this._canvasScale || this.zoom || 1;
          w.x = Math.max(0, Math.round((nRect.left - cRect.left) / sc));
          w.y = Math.max(0, Math.round((nRect.top - cRect.top) / sc));
        } else {
          w.x = Math.max(16, Number(w.x || 20));
          w.y = Math.max(16, Number(w.y || 20));
        }
        delete w.parentId;
        delete w.parentTab;
        delete w.layoutOrder;
        this.renderAll();
        showToast("已将组件移出容器并保持画布绝对坐标", "ok");
      } else if (act.startsWith("move_into:")) {
        const cid = act.slice("move_into:".length);
        const cObj = this.widgets.find((x) => x.id === cid);
        if (cObj) {
          const targets = (hasMulti ? selList : [w]).filter((x) => x.id !== cid && !this._isDescendantOf(cid, x.id));
          if (!targets.length) {
            showToast("不能将父容器移入其自身的子容器", "warn");
            return;
          }
          this.snapshot("移入容器");
          const contEl = document.querySelector(`#biCanvas .bi-widget[data-wid="${cid}"]`);
          const bodyEl = contEl?.querySelector(":scope > .qct-body") || contEl || null;
          const activeTab = this._getContainerActiveTab(cObj);
          targets.forEach((tw, idx) => {
            tw.parentId = cid;
            tw.parentTab = activeTab;
            if (cObj.type === "ctrl_layout_box") {
              this._applyLayoutBoxInsertOrder(cid, tw.id, this.widgets.filter((x) => x.parentId === cid).length + idx);
              tw.x = 0;
              tw.y = 0;
            } else {
              this._fitWidgetIntoContainer(tw, cObj, bodyEl, 10 + idx * 14, 10 + idx * 14);
            }
          });
          this.renderAll();
          showToast(`已移入容器「${cObj.title || cid}」`, "ok");
        }
      } else if (act.startsWith("align:")) {
        const mode = act.slice(6);
        const map = { left: "left", top: "top", dist_h: "distH", dist_v: "distV", same_w: "sameW" };
        if (typeof this.alignSelected === "function") this.alignSelected(map[mode] || mode);
      } else if (act === "reset_size") {
        const meta = UNIVERSAL_WIDGET_LIBRARY.find((m) => m.type === w.type);
        if (meta) {
          this.snapshot("重置默认尺寸");
          w.w = meta.w || 320;
          w.h = meta.h || 200;
          this.renderAll();
        }
      } else if (act === "copy") {
        this.selectedId = w.id;
        this.copySelectedWidgets(false, null);
      } else if (act === "cut") {
        this.selectedId = w.id;
        this.copySelectedWidgets(true, null);
      } else if (act === "paste") {
        this.pasteFromClipboard(null);
      } else if (act === "dup") {
        this.duplicateSelected();
      } else if (act === "dup_array") {
        this.selectedId = w.id;
        this.openDuplicateArrayModal(w);
      } else if (act === "snap_grid") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        const n = this.snapSelectionToGrid();
        if (n > 0) showToast(`已将 ${n} 个组件对齐至 ${this.gridStep || 8}px 网格`, "ok");
      } else if (act === "center_canvas_h") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.centerSelectionOnCanvas("h");
      } else if (act === "center_canvas_v") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.centerSelectionOnCanvas("v");
      } else if (act === "select_same_type") {
        this.selectSameTypeWidgets(w);
      } else if (act === "copy_to_page") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openTransferToPageModal("copy");
      } else if (act === "move_to_page") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openTransferToPageModal("move");
      } else if (act === "clone_all_pages") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        const r = this.cloneSelectionToAllPages();
        if (r && r.targetPages > 0) showToast(`已同步克隆到其余 ${r.targetPages} 个子页（共新增 ${r.createdCount} 项）`, "ok");
      } else if (act === "ratio_16_9" || act === "ratio_4_3" || act === "ratio_1_1") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.applyAspectRatioToSelection(act === "ratio_16_9" ? "16:9" : (act === "ratio_4_3" ? "4:3" : "1:1"));
      } else if (act === "brush") {
        this._setStyleBrush(w.style || {});
        showToast("样式刷已启用：点击目标组件应用外观", "info");
      } else if (act === "style_presets") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openStylePresetsModal();
      } else if (act.startsWith("jump_peer:")) {
        const parts = act.split(":");
        const pIdx = Number(parts[1]);
        const peerId = parts.slice(2).join(":");
        if (this.locateWidgetAcrossPages(pIdx, peerId)) {
          showToast("已沿信号-槽链跳转至关联组件", "info");
        }
      } else if (act === "save_snippet") {
        if (!this.multiSelected.size) this.selectedId = w.id;
        this._saveSelectionAsSnippet();
      } else if (act === "duplicate_array") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openDuplicateArrayModal();
      } else if (act === "mirror_clone_h") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.mirrorCloneSelectionAcrossCanvas("h");
      } else if (act === "morph_widget") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openMorphWidgetModal();
      } else if (act === "export_frag") {
        if (!this.multiSelected.has(w.id)) this.selectedId = w.id;
        this.openFragmentIoModal("export");
      } else if (act === "swap_two") {
        this.swapSelectedWidgets();
      } else if (act === "form_layout") {
        this.arrangeAsFormLayout();
      } else if (act === "grid_arrange") {
        this.openGridArrangeModal();
      } else if (act === "sort_slots_title") {
        this.sortSelectionSlotsByTitle(true);
      } else if (act === "fill_canvas_w") {
        this.stretchSelectionToCanvasWidth();
      } else if (act === "fill_canvas_h") {
        this.stretchSelectionToCanvasHeight();
      } else if (act === "stack_tight_h") {
        this.stackSelectionTightly("horizontal");
      } else if (act === "stack_tight_v") {
        this.stackSelectionTightly("vertical");
      } else if (act === "center_grp_both") {
        this.centerSelectionGroupOnCanvas("both");
      } else if (act === "dock_grp_top") {
        this.dockSelectionGroupToEdge("top");
      } else if (act === "dock_grp_bottom") {
        this.dockSelectionGroupToEdge("bottom");
      } else if (act === "scale_group") {
        this.openScaleSelectionModal();
      } else if (act === "batch_transform") {
        this.openBatchTransformModal();
      } else if (act === "unify_size") {
        this.openUnifySizeModal();
      } else if (act === "wrap_dialog") {
        this.openWrapDialogModal();
      } else if (act === "wrap_tabs") {
        this.wrapSelectionAsTabContainer();
      } else if (act === "sync_style") {
        this.syncStyleFromPrimary();
      } else if (act === "sync_data_binding") {
        this.syncDataBindingFromPrimary();
      } else if (act === "wire_master_detail") {
        this.autoWireMasterDetail();
      } else if (act === "card_chrome") {
        this.openCardChromeModal();
      } else if (act === "group") {
        this.groupSelected();
      } else if (act === "ungroup") {
        this.ungroupSelected();
      } else if (act === "up") {
        this.snapshot("上移一层");
        selList.forEach((it) => { it.zIndex = Number(it.zIndex || 1) + 1; this._patchWidgetGeomDom(it); });
        this.renderLayers();
      } else if (act === "down") {
        this.snapshot("下移一层");
        selList.forEach((it) => { it.zIndex = Math.max(1, Number(it.zIndex || 1) - 1); this._patchWidgetGeomDom(it); });
        this.renderLayers();
      } else if (act === "toggle_ec") {
        this.snapshot();
        w.style = w.style || {};
        w.style.renderer = w.style.renderer === "echarts" ? "canvas" : "echarts";
        this.renderAll();
        showToast(`已切换为 ${w.style.renderer === "echarts" ? "ECharts" : "原生 Canvas"} 渲染`, "ok");
      } else if (act === "export_png") {
        const card = document.querySelector(`.bi-widget[data-wid="${w.id}"] canvas`);
        if (card) {
          const a = document.createElement("a");
          a.href = card.toDataURL("image/png");
          a.download = `${w.title || w.id}.png`;
          a.click();
          showToast("已导出组件 PNG 图片", "ok");
        } else {
          showToast("该组件当前无 Canvas 画面可导出", "warn");
        }
      } else if (act === "top") {
        this.snapshot("置于顶层");
        let topZ = Math.max(...this.widgets.map((x) => x.zIndex || 1), 1);
        selList.forEach((it) => { it.zIndex = ++topZ; this._patchWidgetGeomDom(it); });
        this.renderLayers();
      } else if (act === "bottom") {
        this.snapshot("置于底层");
        const minZ = Math.max(1, Math.min(...this.widgets.map((x) => x.zIndex || 1), 2) - 1);
        selList.forEach((it) => { it.zIndex = minZ; this._patchWidgetGeomDom(it); });
        this.renderLayers();
      } else if (act === "lock") {
        this.snapshot();
        const nextLocked = !w.locked;
        selList.forEach((it) => { it.locked = nextLocked; });
        this.renderAll();
      } else if (act === "del") {
        this._deleteWidgetsByIds(hasMulti ? selList.map((it) => it.id) : [w.id], false);
      }
    });
  }

  _deleteWidgetById(wid) {
    this._deleteWidgetsByIds([wid], false);
  }

  _safeBlurInspectorInput(w) {
    const actEl = document.activeElement;
    if (!actEl || !["INPUT", "TEXTAREA", "SELECT"].includes(actEl.tagName)) return;
    const geomMap = { biWX: w?.x, biWY: w?.y, biWW: w?.w, biWH: w?.h };
    if (Object.prototype.hasOwnProperty.call(geomMap, actEl.id)) {
      if (String(actEl.value) === String(geomMap[actEl.id])) {
        actEl.dataset.skipChange = "1";
      }
    }
    try { actEl.blur(); } catch { /* ignore */ }
  }

  _bindDrag(handle, el, w) {
    handle.addEventListener("mousedown", (e) => {
      const liveW = this._resolveLiveWidget(w);
      if (!liveW) return;
      w = liveW;
      if (e.button !== 0 || w.locked || e.shiftKey) return;
      if (e.target.closest(".bi-handle, .bi-wire-port, .qct-tab-btn, .qct-tab-add, .qct-tab-del, .qct-split-handle")) return;
      const lMode = (this.dashboard?.config?.canvas || {}).layoutMode || "fixed";
      if (["responsive", "grid12", "grid24"].includes(lMode)) return;
      // 阻止浏览器原生文本选区/HTML5 拖拽劫持，并先安全失焦属性栏输入框防止旧值 change 回写覆盖新坐标
      e.preventDefault();
      e.stopPropagation();
      this._safeBlurInspectorInput(w);
      if (typeof this._activeDragCleanup === "function") {
        this._activeDragCleanup();
      }
      this._isDraggingWidget = true;
      const sx = e.clientX, sy = e.clientY;
      const ox = Number(w.x || 0), oy = Number(w.y || 0);
      const parentCont = w.parentId ? this.widgets.find((x) => x.id === w.parentId) : null;
      const inLayoutBox = parentCont?.type === "ctrl_layout_box";
      let started = false;
      let finished = false;
      let didCtrlClone = false;
      let groupItems = [];
      let lastHit = null;
      let lastPlacement = null;
      const canvas = document.getElementById("biCanvas");
      const getLiveEl = () => (el.isConnected ? el : canvas?.querySelector(`.bi-widget[data-wid="${w.id}"]`) || el);
      const cleanupListeners = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        this._activeDragCleanup = null;
        this._isDraggingWidget = false;
        document.body.classList.remove("is-bi-dragging");
        this._clearSnapLines();
        this._clearContainerDropHint();
      };
      const hasSelectedAncestor = (item) => {
        let pid = item.parentId;
        let guard = 0;
        while (pid && guard++ < 16) {
          if (this.multiSelected.has(pid) || pid === w.id) return true;
          const p = this.widgets.find((x) => x.id === pid);
          pid = p?.parentId;
        }
        return false;
      };
      const onMove = (ev) => {
        if (finished) return;
        const curEl = getLiveEl();
        if (!started) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
          started = true;
          document.body.classList.add("is-bi-dragging");
          this._pendingNarrowToId = null;
          const isGroupDrag = this.multiSelected.size >= 2 && this.multiSelected.has(w.id);
          this.snapshot((ev.ctrlKey || ev.metaKey) ? "Ctrl+拖拽克隆组件" : (isGroupDrag ? "整体移动多选组件" : `移动「${w.title || w.type}」`));
          groupItems = isGroupDrag
            ? this.widgets
                .filter((it) => {
                  if (it.id === w.id || !this.multiSelected.has(it.id) || it.locked) return false;
                  if (hasSelectedAncestor(it)) return false;
                  const pCont = it.parentId ? this.widgets.find((x) => x.id === it.parentId) : null;
                  if (pCont?.type === "ctrl_layout_box") return false;
                  return true;
                })
                .map((it) => ({ item: it, ox: Number(it.x || 0), oy: Number(it.y || 0), node: canvas?.querySelector(`.bi-widget[data-wid="${it.id}"]`) }))
            : [];
          // Qt Designer 习惯：按住 Ctrl/Meta 起手拖拽，原位留守一份完整克隆副本（含容器全部后代与内部信号-槽连线），拖走当前实体
          if ((ev.ctrlKey || ev.metaKey) && !inLayoutBox) {
            const topIds = [w.id, ...groupItems.map((g) => g.item.id)];
            const allCloneIds = this._collectWithDescendants(topIds);
            const srcList = this.widgets.filter((x) => allCloneIds.has(x.id));
            const idMap = new Map();
            const ts = Date.now().toString(36);
            srcList.forEach((src, i) => idMap.set(src.id, `w_${ts}_c${i}_${Math.random().toString(36).slice(2, 5)}`));
            srcList.forEach((src) => {
              const dup = deepClone(src);
              dup.id = idMap.get(src.id);
              if (dup.parentId && idMap.has(dup.parentId)) dup.parentId = idMap.get(dup.parentId);
              dup.groupId = "";
              this.widgets.push(dup);
            });
            if (Array.isArray(this.dashboard?.config?.interactions)) {
              const clonedIx = [];
              this.dashboard.config.interactions.forEach((ix, idx) => {
                if (ix && idMap.has(ix.sourceId) && idMap.has(ix.targetId)) {
                  const nIx = deepClone(ix);
                  nIx.id = `ix_${ts}_c${idx}_${Math.random().toString(36).slice(2, 4)}`;
                  nIx.sourceId = idMap.get(ix.sourceId);
                  nIx.targetId = idMap.get(ix.targetId);
                  clonedIx.push(nIx);
                }
              });
              if (clonedIx.length) this.dashboard.config.interactions.push(...clonedIx);
            }
            didCtrlClone = true;
          }
        }
        if (!inLayoutBox) {
          const z = this.zoom || 1;
          const rawX = ox + (ev.clientX - sx) / z;
          const rawY = oy + (ev.clientY - sy) / z;
          const snapped = this._applySmartSnap(w, rawX, rawY, { altKey: ev.altKey });
          const dx = snapped.x - ox;
          const dy = snapped.y - oy;
          w.x = snapped.x;
          w.y = snapped.y;
          if (curEl) {
            curEl.style.left = `${w.x}px`;
            curEl.style.top = `${w.y}px`;
          }
          groupItems.forEach((g) => {
            g.item.x = Math.max(0, Math.round(g.ox + dx));
            g.item.y = Math.max(0, Math.round(g.oy + dy));
            if (g.node) {
              g.node.style.left = `${g.item.x}px`;
              g.node.style.top = `${g.item.y}px`;
            }
          });
          if (groupItems.length && canvas) {
            this._renderGroupResizeBox(canvas);
          }
        }
        // 单组件拖动时：实时检测目标容器并绘制相对位置插入指示线 / 幽灵落点框
        if (!groupItems.length && canvas) {
          const hitCont = this._findContainerAtPoint(ev.clientX, ev.clientY, w.id);
          if (hitCont && (hitCont.containerWidget.id !== w.parentId || hitCont.containerWidget.type === "ctrl_layout_box" || (hitCont.containerWidget.type === "ctrl_splitter" && hitCont.tabKey !== w.parentTab))) {
            lastHit = hitCont;
            lastPlacement = this._calcContainerDropPlacement(hitCont, ev.clientX, ev.clientY, w, null);
            this._renderContainerDropHint(hitCont, lastPlacement);
          } else {
            lastHit = hitCont;
            lastPlacement = null;
            this._clearContainerDropHint();
          }
        }
      };
      const onUp = (ev) => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        const curEl = getLiveEl();
        if (!started && this._pendingNarrowToId === w.id && !w.groupId) {
          this._pendingNarrowToId = null;
          this.multiSelected.clear();
          this.selectedId = w.id;
          if (canvas) {
            canvas.querySelectorAll(".bi-widget").forEach((n) => {
              n.classList.toggle("selected", n.dataset.wid === w.id);
              n.classList.remove("multi-selected");
            });
            canvas.querySelector(".bi-group-box")?.remove();
          }
          this.renderLayers();
          this.renderInspector();
          this._syncGroupToolbarButtons();
          return;
        }
        this._pendingNarrowToId = null;
        if (started) {
          const hasPoint = ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY);
          if (!groupItems.length && canvas && hasPoint && curEl?.isConnected) {
            const hit = this._findContainerAtPoint(ev.clientX, ev.clientY, w.id) || lastHit;
            const curElRect = curEl.getBoundingClientRect();
            if (hit && hit.containerWidget.type === "ctrl_layout_box") {
              const pl = this._calcContainerDropPlacement(hit, ev.clientX, ev.clientY, w, null) || lastPlacement;
              const insIdx = pl?.mode === "layout" && Number.isFinite(pl.insertIndex) ? pl.insertIndex : 999999;
              const isNewEnter = hit.containerWidget.id !== w.parentId;
              w.parentId = hit.containerWidget.id;
              w.parentTab = hit.tabKey || "default";
              w.x = 0;
              w.y = 0;
              this._applyLayoutBoxInsertOrder(hit.containerWidget.id, w.id, insIdx);
              this._pendingRenderAfterDrag = false;
              this.renderAll();
              showToast(isNewEnter ? `已放入「${hit.containerWidget.title || "弹性布局"}」位置 #${insIdx + 1}` : `已调整至位置 #${insIdx + 1}`, "ok");
              return;
            }
            if (hit && (hit.containerWidget.id !== w.parentId || (hit.containerWidget.type === "ctrl_splitter" && hit.tabKey !== w.parentTab))) {
              const pl = this._calcContainerDropPlacement(hit, ev.clientX, ev.clientY, w, null) || lastPlacement;
              w.parentId = hit.containerWidget.id;
              w.parentTab = hit.tabKey || this._getContainerActiveTab(hit.containerWidget);
              if (pl?.mode === "ghost") {
                w.w = pl.w;
                w.h = pl.h;
                w.x = pl.x;
                w.y = pl.y;
              } else {
                const hostRect = hit.bodyEl.getBoundingClientRect();
                const rx = (curElRect.left - hostRect.left) / (this.zoom || 1);
                const ry = (curElRect.top - hostRect.top) / (this.zoom || 1);
                this._fitWidgetIntoContainer(w, hit.containerWidget, hit.bodyEl, rx, ry);
              }
              this._pendingRenderAfterDrag = false;
              this.renderAll();
              showToast(`已自动挂载到容器「${hit.containerWidget.title || hit.containerWidget.id}」`, "ok");
              return;
            }
            if (!hit && w.parentId) {
              // 仅当指针与组件中心均离开原容器边界时才移出至主画布，避免抓边拖动误踢出容器
              const oldContEl = canvas.querySelector(`.bi-widget[data-wid="${w.parentId}"]`);
              const oldR = oldContEl?.getBoundingClientRect();
              const cx = (curElRect.left + curElRect.right) / 2;
              const cy = (curElRect.top + curElRect.bottom) / 2;
              const centerStillInside = oldR && !inLayoutBox && cx >= oldR.left && cx <= oldR.right && cy >= oldR.top && cy <= oldR.bottom;
              if (!centerStillInside && curElRect.width > 0) {
                const canvasRect = canvas.getBoundingClientRect();
                delete w.parentId;
                delete w.parentTab;
                delete w.layoutOrder;
                w.x = Math.max(0, Math.round((inLayoutBox ? (ev.clientX - canvasRect.left) / (this.zoom || 1) - (w.w || 240) / 2 : (curElRect.left - canvasRect.left) / (this.zoom || 1))));
                w.y = Math.max(0, Math.round((inLayoutBox ? (ev.clientY - canvasRect.top) / (this.zoom || 1) - (w.h || 160) / 2 : (curElRect.top - canvasRect.top) / (this.zoom || 1))));
                this._pendingRenderAfterDrag = false;
                this.renderAll();
                showToast("已将组件拖出容器至主画布", "info");
                return;
              }
            }
          }
          // 显式回写最新坐标到右侧输入框，避免后续失焦旧值覆盖
          const xInp = document.getElementById("biWX");
          const yInp = document.getElementById("biWY");
          if (xInp && this.selectedId === w.id) xInp.value = String(w.x);
          if (yInp && this.selectedId === w.id) yInp.value = String(w.y);
          this._renderMinimap();
          if (this.wireViewMode && canvas) this._renderWireOverlay(canvas);
          if (didCtrlClone) {
            this._pendingRenderAfterDrag = false;
            this.renderAll();
            showToast(`已通过 Ctrl+拖拽 克隆 ${1 + groupItems.length} 个组件副本`, "ok");
          } else if (this._pendingRenderAfterDrag) {
            this._pendingRenderAfterDrag = false;
            this.renderCanvas();
            this.renderInspector();
          } else {
            this.renderInspector();
          }
        } else if (this._pendingRenderAfterDrag) {
          this._pendingRenderAfterDrag = false;
          this.renderCanvas();
        }
      };
      this._activeDragCleanup = cleanupListeners;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    });
  }

  _bindResize(handle, el, w, dir) {
    handle.addEventListener("mousedown", (e) => {
      const liveW = this._resolveLiveWidget(w);
      if (!liveW) return;
      w = liveW;
      if (e.button !== 0 || w.locked) return;
      // 阻止浏览器原生选区/图片拖拽劫持，并先安全失焦属性栏输入框防止旧值 change 回写覆盖新尺寸
      e.preventDefault();
      e.stopPropagation();
      this._safeBlurInspectorInput(w);
      if (typeof this._activeDragCleanup === "function") {
        this._activeDragCleanup();
      }
      this._isDraggingWidget = true;
      const canvas = document.getElementById("biCanvas");
      const getLiveEl = () => (el.isConnected ? el : canvas?.querySelector(`.bi-widget[data-wid="${w.id}"]`) || el);
      const initEl = getLiveEl();
      if (this.selectedId !== w.id) {
        this.multiSelected.clear();
        this.selectedId = w.id;
        document.querySelectorAll("#biCanvas .bi-widget").forEach((n) => n.classList.remove("selected", "multi-selected"));
        initEl?.classList.add("selected");
        this.renderLayers();
      }
      const sx = e.clientX, sy = e.clientY;
      const ox = Number(w.x || 0), oy = Number(w.y || 0), ow = Number(w.w || 200), oh = Number(w.h || 120);
      const isLayoutBox = w.type === "ctrl_layout_box";
      let started = false;
      let finished = false;
      let lastChildRedrawTs = 0;
      const redrawLayoutKids = () => {
        if (!isLayoutBox) return;
        const curEl = getLiveEl();
        if (!curEl) return;
        const ec = window.echarts;
        if (ec?.getInstanceByDom) {
          curEl.querySelectorAll("[data-ec-host], [_echarts_instance_]").forEach((h) => {
            try { ec.getInstanceByDom(h)?.resize(); } catch { /* ignore */ }
          });
        }
      };
      const cleanupListeners = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onUp);
        this._activeDragCleanup = null;
        this._isDraggingWidget = false;
        document.body.classList.remove("is-bi-dragging");
        this._clearSnapLines();
      };
      const onMove = (ev) => {
        if (finished) return;
        const curEl = getLiveEl();
        if (!started) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 2) return;
          started = true;
          document.body.classList.add("is-bi-dragging");
          this.snapshot(`调整「${w.title || w.type}」尺寸`);
        }
        const z = this.zoom || 1;
        const dx = (ev.clientX - sx) / z;
        const dy = (ev.clientY - sy) / z;
        const rawRect = { x: ox, y: oy, w: ow, h: oh };
        if (dir.includes("e")) rawRect.w = ow + dx;
        if (dir.includes("s")) rawRect.h = oh + dy;
        if (dir.includes("w")) { rawRect.x = ox + dx; rawRect.w = ow - dx; }
        if (dir.includes("n")) { rawRect.y = oy + dy; rawRect.h = oh - dy; }
        const res = this._applySmartResizeSnap(w, rawRect, dir, { altKey: ev.altKey });
        w.x = res.x;
        w.y = res.y;
        w.w = res.w;
        w.h = res.h;
        if (curEl) {
          curEl.style.left = `${w.x}px`;
          curEl.style.top = `${w.y}px`;
          curEl.style.width = `${w.w}px`;
          curEl.style.height = `${w.h}px`;
        }
        if (isLayoutBox) {
          const now = performance.now();
          if (now - lastChildRedrawTs > 90) {
            lastChildRedrawTs = now;
            requestAnimationFrame(redrawLayoutKids);
          }
        }
      };
      const onUp = () => {
        if (finished) return;
        finished = true;
        cleanupListeners();
        if (!started) {
          if (this._pendingRenderAfterDrag) {
            this._pendingRenderAfterDrag = false;
            this.renderCanvas();
          }
          return;
        }
        // 图片组件用原生 8 方向手柄缩放后，同步反算 w.style.scale，避免后续打开裁剪/旋转时弹回旧尺寸
        if (w.type === "image" && w.style?.naturalWidth && w.style?.naturalHeight) {
          w.style.scale = deriveImageScaleFromBox(w.style.naturalWidth, w.style.naturalHeight, w.style, w.w, w.h, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
        }
        const xInp = document.getElementById("biWX");
        const yInp = document.getElementById("biWY");
        const wInp = document.getElementById("biWW");
        const hInp = document.getElementById("biWH");
        if (this.selectedId === w.id) {
          if (xInp) xInp.value = String(w.x);
          if (yInp) yInp.value = String(w.y);
          if (wInp) wInp.value = String(w.w);
          if (hInp) hInp.value = String(w.h);
        }
        this._pendingRenderAfterDrag = false;
        this._rerenderSingleWidget(w);
        this.renderInspector();
      };
      this._activeDragCleanup = cleanupListeners;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onUp);
    });
  }

  renderLayers() {
    const box = document.getElementById("biLayerList");
    if (!this.widgets.length) {
      box.innerHTML = `<div style="color:var(--text-tertiary);font-size:12px;">${t("msg.noData")}</div>`;
      return;
    }
    this._collapsedContainers = this._collapsedContainers || new Set();
    const q = (this._layerFilterText || "").trim().toLowerCase();
    const tFilter = this._layerTypeFilter || "";
    const hasLayerFilter = Boolean(q || tFilter);
    const idSet = new Set(this.widgets.map((w) => w.id));
    const childMap = new Map();
    this.widgets.forEach((w) => {
      if (w.parentId && idSet.has(w.parentId)) {
        if (!childMap.has(w.parentId)) childMap.set(w.parentId, []);
        childMap.get(w.parentId).push(w);
      }
    });
    const matchType = (w) => {
      if (!tFilter) return true;
      if (tFilter === "container") return CONTAINER_WIDGET_TYPES.has(w.type);
      if (tFilter === "ctrl") return String(w.type || "").startsWith("ctrl_") && !CONTAINER_WIDGET_TYPES.has(w.type);
      if (tFilter === "viz") return !String(w.type || "").startsWith("ctrl_");
      if (tFilter === "var") return Boolean(w.style?.bindVar);
      return true;
    };
    const matchSet = new Set();
    if (hasLayerFilter) {
      this.widgets.forEach((w) => {
        const hay = `${w.title || ""} ${w.objectName || ""} ${w.type || ""} ${w.id || ""} ${w.style?.bindVar || ""}`.toLowerCase();
        if ((!q || hay.includes(q)) && matchType(w)) {
          matchSet.add(w.id);
          let pid = w.parentId;
          let guard = 0;
          while (pid && idSet.has(pid) && guard++ < 16) {
            matchSet.add(pid);
            pid = this.widgets.find((x) => x.id === pid)?.parentId;
          }
        }
      });
    }
    const topSorted = [...this.widgets]
      .filter((w) => !w.parentId || !idSet.has(w.parentId))
      .sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0));
    const ordered = [];
    const appendTree = (item, depth = 0) => {
      if (hasLayerFilter && !matchSet.has(item.id)) return;
      const kids = (childMap.get(item.id) || []).slice().sort((a, b) => {
        if (item.type === "ctrl_layout_box") {
          return (Number(a.layoutOrder ?? 999999)) - (Number(b.layoutOrder ?? 999999));
        }
        return (b.zIndex || 0) - (a.zIndex || 0);
      });
      const hasKids = kids.length > 0;
      const isCollapsed = !hasLayerFilter && hasKids && this._collapsedContainers.has(item.id);
      ordered.push({ w: item, depth, hasKids, isCollapsed });
      if (!isCollapsed) {
        kids.forEach((cw) => appendTree(cw, depth + 1));
      }
    };
    topSorted.forEach((tw) => appendTree(tw, 0));
    if (!ordered.length) {
      box.innerHTML = `<div style="color:var(--text-tertiary);font-size:12px;">无匹配图层</div>`;
      return;
    }
    box.innerHTML = ordered
      .map(({ w, depth, hasKids, isCollapsed }) => {
        const isChild = depth > 0;
        const tabChip = isChild && w.parentTab && w.parentTab !== "default"
          ? `<span class="layer-tab-tag">${w.parentTab}</span>`
          : "";
        const foldBtn = hasKids
          ? `<button class="btn btn-xs btn-ghost" data-w-fold="${w.id}" style="padding:0 3px;min-width:16px;font-size:10px;" title="${isCollapsed ? "展开子组件" : "折叠子组件"}">${isCollapsed ? "▸" : "▾"}</button>`
          : "";
        return `
      <div class="layer-item ${isChild ? "is-child-layer" : ""} ${w.id === this.selectedId || this.multiSelected.has(w.id) ? "active" : ""}" style="${depth > 1 ? `padding-left:${10 + depth * 12}px;` : ""}" draggable="true" data-wid="${w.id}">
        <span style="display:flex;align-items:center;gap:2px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:${w.visible === false ? 0.42 : 1};" title="${w.title || w.type}（双击名称可原地重命名）">
          ${foldBtn}
          ${isChild ? `<span class="layer-child-arrow">↳</span>` : ""}
          ${w.groupId ? `<span class="layer-group-tag">组合</span>` : ""}
          ${tabChip}
          <span class="layer-title-txt" data-w-rename="${w.id}" style="overflow:hidden;text-overflow:ellipsis;cursor:text;">${w.title || w.type}</span>
          ${w.objectName ? `<span class="mono" style="font-size:10px;color:var(--text-tertiary);margin-left:3px;flex-shrink:0;">#${w.objectName}</span>` : ""}
        </span>
        <span class="row-actions">
          <button class="btn btn-xs btn-ghost" data-w-vis="${w.id}" title="${w.visible === false ? "显示组件" : "隐藏组件"}">${w.visible === false ? "🙈" : "👁"}</button>
          <button class="btn btn-xs btn-ghost" data-w-lock="${w.id}" title="${w.locked ? "解除锁定" : "锁定位置"}">${w.locked ? "🔒" : "○"}</button>
          <button class="btn btn-xs btn-ghost" data-w-del="${w.id}" title="删除">✕</button>
        </span>
      </div>
    `;
      })
      .join("");

    const syncActiveClass = () => {
      box.querySelectorAll(".layer-item").forEach((el) => {
        const id = el.dataset.wid;
        el.classList.toggle("active", id === this.selectedId || this.multiSelected.has(id));
      });
    };
    const revealParentTab = (wObj) => {
      let changed = false;
      const ownerDlgId = this._findOwningDialogId(wObj);
      if (ownerDlgId !== this.activeDesignDialogId) {
        this.activeDesignDialogId = ownerDlgId;
        changed = true;
      }
      let cur = wObj;
      let guard = 0;
      while (cur?.parentId && guard++ < 16) {
        const parent = this.widgets.find((x) => x.id === cur.parentId);
        if (!parent) break;
        if (
          cur.parentTab && cur.parentTab !== "__shared__" && cur.parentTab !== "default" &&
          ["ctrl_tab_container", "ctrl_stack_container", "ctrl_toolbox", "ctrl_wizard"].includes(parent.type)
        ) {
          if ((parent.style?.activeTab || "") !== cur.parentTab) {
            parent.style = { ...(parent.style || {}), activeTab: cur.parentTab };
            changed = true;
          }
        }
        cur = parent;
      }
      return changed;
    };

    box.querySelectorAll("[data-w-fold]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const cid = btn.dataset.wFold;
        if (this._collapsedContainers.has(cid)) this._collapsedContainers.delete(cid);
        else this._collapsedContainers.add(cid);
        this.renderLayers();
      });
    });

    let dragWid = null;
    box.querySelectorAll(".layer-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest("button, input")) return;
        const wid = item.dataset.wid;
        const wObj = this.widgets.find((x) => x.id === wid);
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (this.selectedId) this.multiSelected.add(this.selectedId);
          if (this.multiSelected.has(wid)) this.multiSelected.delete(wid);
          else this.multiSelected.add(wid);
        } else if (wObj?.groupId) {
          this.multiSelected = new Set(this.widgets.filter((x) => x.groupId === wObj.groupId).map((x) => x.id));
        } else {
          this.multiSelected.clear();
        }
        this.selectedId = wid;
        const tabChanged = revealParentTab(wObj);
        syncActiveClass();
        if (tabChanged) {
          this.renderCanvas();
          this.renderPagesBar();
        }
        else this._syncSelectionVisuals();
        this.renderInspector();
        this._syncGroupToolbarButtons?.();
      });
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wid = item.dataset.wid;
        const wObj = this.widgets.find((x) => x.id === wid);
        if (!wObj) return;
        if (this.multiSelected.size >= 2 && this.multiSelected.has(wObj.id)) {
          this.selectedId = wObj.id;
        } else if (wObj.groupId && this._groupDrillId !== wObj.id) {
          this.multiSelected = new Set(this.widgets.filter((x) => x.groupId === wObj.groupId).map((x) => x.id));
          this.selectedId = wObj.id;
        } else {
          this.multiSelected.clear();
          this.selectedId = wObj.id;
        }
        const tabChanged = revealParentTab(wObj);
        syncActiveClass();
        if (tabChanged) this.renderCanvas();
        else this._syncSelectionVisuals();
        this.renderInspector();
        this._syncGroupToolbarButtons?.();
        this._showBiContextMenu(e.clientX, e.clientY, wObj);
      });
      item.addEventListener("dblclick", (e) => {
        if (e.target.closest("button, input")) return;
        e.stopPropagation();
        const wid = item.dataset.wid;
        const wObj = this.widgets.find((x) => x.id === wid);
        if (!wObj) return;
        // Qt Object Inspector 习惯：双击图层名称直接原地重命名，双击其余区域打开数据配置弹窗
        const renameSpan = e.target.closest(".layer-title-txt");
        if (renameSpan) {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "ctrl-input";
          inp.value = wObj.title || "";
          inp.style.cssText = "height:22px;padding:1px 6px;font-size:12px;width:130px;";
          renameSpan.replaceWith(inp);
          inp.focus();
          inp.select();
          let committed = false;
          const finish = (save) => {
            if (committed) return;
            committed = true;
            const nv = inp.value.trim();
            if (save && nv && nv !== (wObj.title || "")) {
              this.snapshot("图层重命名");
              wObj.title = nv;
              this.renderCanvas();
              this.renderInspector();
            }
            this.renderLayers();
          };
          inp.addEventListener("keydown", (ke) => {
            if (ke.key === "Enter") { ke.preventDefault(); finish(true); }
            else if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
          });
          inp.addEventListener("blur", () => finish(true));
          return;
        }
        if (wObj.groupId) this._groupDrillId = wObj.id;
        this.multiSelected.clear();
        this.selectedId = wObj.id;
        revealParentTab(wObj);
        syncActiveClass();
        this.renderCanvas();
        this.renderInspector();
        this._syncGroupToolbarButtons?.();
        this._openWidgetDataModal(wObj);
      });
      item.addEventListener("dragstart", (e) => {
        dragWid = item.dataset.wid;
        item.classList.add("is-dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      item.addEventListener("dragover", (e) => {
        if (!dragWid || dragWid === item.dataset.wid) return;
        e.preventDefault();
        const r = item.getBoundingClientRect();
        const topHalf = e.clientY < r.top + r.height / 2;
        item.classList.toggle("drag-over-top", topHalf);
        item.classList.toggle("drag-over-bottom", !topHalf);
      });
      item.addEventListener("dragleave", () => {
        item.classList.remove("drag-over-top", "drag-over-bottom");
      });
      item.addEventListener("drop", (e) => {
        e.preventDefault();
        item.classList.remove("drag-over-top", "drag-over-bottom");
        const dstWid = item.dataset.wid;
        if (!dragWid || dragWid === dstWid) return;
        const r = item.getBoundingClientRect();
        const topHalf = e.clientY < r.top + r.height / 2;
        const srcW = this.widgets.find((x) => x.id === dragWid);
        const dstW = this.widgets.find((x) => x.id === dstWid);
        if (!srcW || !dstW) return;
        const pCont = srcW.parentId && srcW.parentId === dstW.parentId ? this.widgets.find((x) => x.id === srcW.parentId) : null;
        if (pCont?.type === "ctrl_layout_box") {
          // 同弹性布局容器内拖拽图层：真实重排 layoutOrder
          this.snapshot("调整弹性布局子项顺序");
          const sibs = this.widgets
            .filter((x) => x.parentId === pCont.id)
            .sort((a, b) => Number(a.layoutOrder ?? 999999) - Number(b.layoutOrder ?? 999999));
          const fi = sibs.findIndex((x) => x.id === dragWid);
          if (fi >= 0) {
            const [mv] = sibs.splice(fi, 1);
            const ti = sibs.findIndex((x) => x.id === dstWid);
            sibs.splice(topHalf ? ti : ti + 1, 0, mv);
            sibs.forEach((x, idx) => { x.layoutOrder = idx; });
          }
          dragWid = null;
          this.renderCanvas();
          this.renderLayers();
          return;
        }
        const order = [...this.widgets].sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0));
        const fromIdx = order.findIndex((x) => x.id === dragWid);
        let toIdx = order.findIndex((x) => x.id === dstWid);
        if (fromIdx < 0 || toIdx < 0) return;
        this.snapshot();
        const [moved] = order.splice(fromIdx, 1);
        toIdx = order.findIndex((x) => x.id === dstWid);
        order.splice(topHalf ? toIdx : toIdx + 1, 0, moved);
        // 顶部图层 zIndex 最大
        const total = order.length;
        order.forEach((wItem, i) => { wItem.zIndex = total - i; });
        dragWid = null;
        this.renderCanvas();
        this.renderLayers();
      });
      item.addEventListener("dragend", () => {
        dragWid = null;
        box.querySelectorAll(".layer-item").forEach((n) => n.classList.remove("is-dragging", "drag-over-top", "drag-over-bottom"));
      });
    });
    box.querySelectorAll("[data-w-vis]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const w = this.widgets.find((x) => x.id === btn.dataset.wVis);
        if (w) { this.snapshot(); w.visible = w.visible === false ? true : false; this.renderAll(); }
      });
    });
    box.querySelectorAll("[data-w-lock]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const w = this.widgets.find((x) => x.id === btn.dataset.wLock);
        if (w) { this.snapshot(); w.locked = !w.locked; this.renderAll(); }
      });
    });
    box.querySelectorAll("[data-w-del]").forEach((btn) => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); this._deleteWidgetById(btn.dataset.wDel); });
    });
  }

  /**
   * 借鉴 Qt 多页对象管理：将当前选中组件（自动包含容器内全部后代子组件）复制到或移动到目标子页
   * - copy：深拷贝并重分配唯一 id/parentId/groupId/objectName，同时克隆内部信号-槽联动
   * - move：保留原 id 与 objectName（无缝维持跨页信号-槽绑定），从当前页迁移至目标页
   */
  transferSelectionToPage(targetPageIdx, mode = "copy") {
    const pages = this.pages || [];
    const tgtIdx = Number(targetPageIdx);
    if (!Number.isInteger(tgtIdx) || tgtIdx < 0 || tgtIdx >= pages.length || tgtIdx === this.activePageIdx) {
      return null;
    }
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    if (!rawIds.length) return null;

    const allIds = this._collectWithDescendants(rawIds);
    const srcList = this.widgets.filter((x) => allIds.has(x.id));
    if (!srcList.length) return null;

    const tgtPage = pages[tgtIdx];
    tgtPage.widgets = Array.isArray(tgtPage.widgets) ? tgtPage.widgets : [];
    const tgtName = tgtPage.name || `页面 ${tgtIdx + 1}`;
    const isMove = mode === "move";
    this.snapshot(`${isMove ? "移动" : "复制"} ${srcList.length} 个组件至「${tgtName}」`);

    let maxZ = Math.max(1, ...tgtPage.widgets.map((x) => Number(x.zIndex || 1)));
    const transferredIds = [];

    if (isMove) {
      const movedItems = srcList.map((src) => {
        if (src.parentId && !allIds.has(src.parentId)) {
          delete src.parentId;
          delete src.parentTab;
        }
        src.zIndex = ++maxZ;
        transferredIds.push(src.id);
        return src;
      });
      const srcPage = pages[this.activePageIdx];
      srcPage.widgets = (srcPage.widgets || []).filter((x) => !allIds.has(x.id));
      tgtPage.widgets.push(...movedItems);
      this.selectedId = null;
      this.multiSelected.clear();
    } else {
      const idMap = new Map();
      const grpMap = new Map();
      const ts = Date.now().toString(36);
      const usedObjNames = new Set(
        pages.flatMap((p) => (p.widgets || []).map((x) => x.objectName).filter(Boolean))
      );
      const allocObjName = (base) => {
        if (!base) return undefined;
        let idx = 1;
        let cand = `${base}_copy`;
        while (usedObjNames.has(cand)) cand = `${base}_copy${++idx}`;
        usedObjNames.add(cand);
        return cand;
      };
      srcList.forEach((src, i) => {
        idMap.set(src.id, `w_${ts}_pg${i}_${Math.random().toString(36).slice(2, 5)}`);
        if (src.groupId && !grpMap.has(src.groupId)) grpMap.set(src.groupId, `grp_${ts}_pg${i}`);
      });
      const clonedItems = srcList.map((src) => {
        const dup = JSON.parse(JSON.stringify(src));
        dup.id = idMap.get(src.id);
        if (dup.parentId && idMap.has(dup.parentId)) {
          dup.parentId = idMap.get(dup.parentId);
        } else {
          delete dup.parentId;
          delete dup.parentTab;
        }
        if (dup.groupId && grpMap.has(dup.groupId)) dup.groupId = grpMap.get(dup.groupId);
        if (dup.objectName) dup.objectName = allocObjName(dup.objectName);
        dup.zIndex = ++maxZ;
        transferredIds.push(dup.id);
        return dup;
      });
      tgtPage.widgets.push(...clonedItems);

      // 同时克隆完全位于选中集合内部的信号-槽联动
      if (Array.isArray(this.dashboard?.config?.interactions)) {
        const extraIx = [];
        this.dashboard.config.interactions.forEach((ix, idx) => {
          if (ix && idMap.has(ix.sourceId) && idMap.has(ix.targetId)) {
            const cIx = JSON.parse(JSON.stringify(ix));
            cIx.id = `ix_${ts}_pg${idx}_${Math.random().toString(36).slice(2, 4)}`;
            cIx.sourceId = idMap.get(ix.sourceId);
            cIx.targetId = idMap.get(ix.targetId);
            extraIx.push(cIx);
          }
        });
        if (extraIx.length) this.dashboard.config.interactions.push(...extraIx);
      }
    }

    this.renderAll?.();
    this.renderPagesBar?.();
    return { count: transferredIds.length, mode: isMove ? "move" : "copy", targetPageIdx: tgtIdx, transferredIds };
  }

  /** 弹出跨子页复制/移动目标页选择弹窗（全选择题下拉） */
  openTransferToPageModal(mode = "copy") {
    const pages = this.pages || [];
    if (pages.length < 2) {
      showToast("当前大屏仅有 1 个子页，请先点击底栏「+」新增子页", "info");
      return;
    }
    const rawIds = this.multiSelected && this.multiSelected.size
      ? [...this.multiSelected]
      : (this.selectedId ? [this.selectedId] : []);
    if (!rawIds.length) {
      showToast("请先选中要跨页操作的组件", "info");
      return;
    }
    const isMove = mode === "move";
    const totalCnt = this._collectWithDescendants(rawIds).size;
    const opts = pages
      .map((p, i) => ({ value: String(i), label: `${i + 1}. ${p.name || `页面 ${i + 1}`}（${(p.widgets || []).length} 个组件）` }))
      .filter((_, i) => i !== this.activePageIdx);

    openQuickFormModal({
      title: isMove ? `移动组件到其他子页（共 ${totalCnt} 项）` : `复制组件到其他子页（共 ${totalCnt} 项）`,
      okText: isMove ? "确认移动" : "确认复制",
      fields: [
        {
          name: "targetPageIdx",
          label: "目标子页",
          type: "select",
          value: opts[0]?.value || "0",
          options: opts,
        },
        {
          name: "jumpAfter",
          label: "完成后",
          type: "select",
          value: isMove ? "yes" : "no",
          options: [
            { value: "yes", label: "立即切换到目标子页并选中" },
            { value: "no", label: "留在当前子页继续编辑" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const tgtIdx = Number(vals.targetPageIdx);
        const res = this.transferSelectionToPage(tgtIdx, mode);
        if (!res) return;
        const tgtName = this.pages[tgtIdx]?.name || `页面 ${tgtIdx + 1}`;
        if (vals.jumpAfter === "yes") {
          this.switchPage(tgtIdx);
          if (res.transferredIds.length === 1) {
            this.selectedId = res.transferredIds[0];
            this.multiSelected.clear();
          } else if (res.transferredIds.length > 1) {
            this.selectedId = res.transferredIds[0];
            this.multiSelected = new Set(res.transferredIds);
          }
          this.renderAll();
        }
        showToast(`已将 ${res.count} 个组件${isMove ? "移动" : "复制"}至「${tgtName}」`, "ok");
      },
    });
  }

  /** Qt Property Editor 属性关键字 + 仅看已改(Δ) 实时过滤 */
  _applyPropInspectorFilter() {
    const box = document.getElementById("biPropInspector");
    if (!box) return;
    box.querySelector(".bi-prop-mod-empty")?.remove();
    const kw = (this._propFilterText || "").trim().toLowerCase();
    const modOnly = Boolean(this._propModifiedOnly);
    let visibleRowTotal = 0;
    box.querySelectorAll(".prop-section").forEach((sec) => {
      const titleHit = !modOnly && (!kw || (sec.querySelector(".prop-title")?.textContent || "").toLowerCase().includes(kw));
      const grid = sec.querySelector(".prop-grid");
      if (!grid) {
        const showSec = !modOnly && titleHit;
        sec.style.display = showSec ? "" : "none";
        if (showSec) visibleRowTotal++;
        return;
      }
      const kids = [...grid.children];
      let anyRow = false;
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i];
        if (el.tagName === "LABEL") {
          const valEl = kids[i + 1];
          const isMod = el.classList.contains("is-prop-modified");
          const kwHit = !kw || titleHit || (el.textContent || "").toLowerCase().includes(kw) || (valEl?.textContent || "").toLowerCase().includes(kw);
          const hit = kwHit && (!modOnly || isMod);
          el.style.display = hit ? "" : "none";
          if (valEl && valEl.tagName !== "LABEL") valEl.style.display = hit ? "" : "none";
          if (hit) {
            anyRow = true;
            visibleRowTotal++;
          }
        }
      }
      sec.style.display = (anyRow || (!modOnly && titleHit && !kids.some((k) => k.tagName === "LABEL"))) ? "" : "none";
    });
    if (modOnly && visibleRowTotal === 0) {
      const tip = document.createElement("div");
      tip.className = "empty-tip bi-prop-mod-empty";
      tip.style.cssText = "padding:14px 8px;font-size:11.5px;";
      tip.textContent = "全部为默认属性";
      box.appendChild(tip);
    }
  }

  renderInspector() {
    const mBar = document.getElementById("biMultiAlignBar");
    if (mBar) {
      const mCnt = this.multiSelected ? this.multiSelected.size : 0;
      mBar.classList.toggle("open", mCnt >= 2);
      const lbl = document.getElementById("biMultiSelCount");
      if (lbl && mCnt >= 2) lbl.textContent = `已选 ${mCnt} 项`;
      const multiPages = (this.pages || []).length >= 2;
      mBar.querySelectorAll('[data-bi-mact="copy_to_page"], [data-bi-mact="move_to_page"], [data-bi-mact="clone_all_pages"]').forEach((btn) => {
        btn.style.display = multiPages ? "" : "none";
      });
      mBar.querySelectorAll('[data-bi-mact="swap_two"]').forEach((btn) => {
        btn.style.display = mCnt === 2 ? "" : "none";
      });
    }
    this._syncBottomStatusBar();
    const box = document.getElementById("biPropInspector");
    if (!this.dashboard) { box.innerHTML = ""; return; }

    // Qt Property Editor 多选公共属性批量编辑模式
    if (this.multiSelected && this.multiSelected.size >= 2) {
      const selWs = this.widgets.filter((x) => this.multiSelected.has(x.id));
      if (selWs.length >= 2) {
        const sameOf = (getter) => {
          const vals = selWs.map(getter);
          return vals.every((v) => v === vals[0]) ? vals[0] : "__MIXED__";
        };
        const wVal = sameOf((x) => Number(x.w || 0));
        const hVal = sameOf((x) => Number(x.h || 0));
        const frameVal = sameOf((x) => String((x.style || {}).frame || ""));
        const transVal = sameOf((x) => Boolean((x.style || {}).transparent));
        const lockVal = sameOf((x) => Boolean(x.locked));
        const visVal = sameOf((x) => x.visible !== false);
        const radiusVal = sameOf((x) => Number((x.style || {}).borderRadius ?? 0));
        const fsVal = sameOf((x) => Number((x.style || {}).fontSize ?? 0));
        const colVal = sameOf((x) => String((x.style || {}).color || ""));
        const bindVarVal = sameOf((x) => String((x.style || {}).bindVar || ""));
        const varChoices = this._collectScreenVars();
        box.innerHTML = `
          <div class="prop-section">
            <div class="prop-title" style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
              <span>Qt 多选公共属性（已选 ${selWs.length} 项）</span>
              <button type="button" class="btn btn-xs" id="btnBiMultiResetStyle" title="批量还原默认外观样式">↺ 还原样式</button>
            </div>
            <div class="prop-grid">
              <label>批量尺寸 W/H</label>
              <div class="prop-row2">
                <input type="number" class="ctrl-input mono" id="biMultiW" value="${wVal === "__MIXED__" ? "" : wVal}" placeholder="${wVal === "__MIXED__" ? "混合值" : ""}" />
                <input type="number" class="ctrl-input mono" id="biMultiH" value="${hVal === "__MIXED__" ? "" : hVal}" placeholder="${hVal === "__MIXED__" ? "混合值" : ""}" />
              </div>
              <label>圆角 / 字号</label>
              <div class="prop-row2">
                <input type="number" class="ctrl-input mono" id="biMultiRadius" min="0" max="48" value="${radiusVal === "__MIXED__" || !radiusVal ? "" : radiusVal}" placeholder="${radiusVal === "__MIXED__" ? "圆角混合" : "圆角px"}" />
                <input type="number" class="ctrl-input mono" id="biMultiFontSize" min="10" max="64" value="${fsVal === "__MIXED__" || !fsVal ? "" : fsVal}" placeholder="${fsVal === "__MIXED__" ? "字号混合" : "字号px"}" />
              </div>
              <label>卡片边框</label>
              <select class="ctrl-select" id="biMultiFrame">
                <option value="__MIXED__" ${frameVal === "__MIXED__" ? "selected" : ""}>— 保持原样 —</option>
                <option value="" ${frameVal === "" ? "selected" : ""}>默认无框</option>
                <option value="tech" ${frameVal === "tech" ? "selected" : ""}>科技发光 (tech)</option>
                <option value="gold" ${frameVal === "gold" ? "selected" : ""}>典雅黑金 (gold)</option>
                <option value="industrial" ${frameVal === "industrial" ? "selected" : ""}>工业荧光绿 (industrial)</option>
                <option value="glass_light" ${frameVal === "glass_light" ? "selected" : ""}>浅色玻璃 (glass_light)</option>
              </select>
              <label>主色调</label>
              <div class="prop-row2">
                <input type="color" class="ctrl-color" id="biMultiColor" value="${colVal && colVal !== "__MIXED__" && colVal.startsWith("#") ? colVal : "#38BDF8"}" style="height:26px;" />
                <button type="button" class="btn btn-xs" id="btnBiMultiApplyColor">批量应用</button>
              </div>
              <label>透明无底</label>
              <select class="ctrl-select" id="biMultiTrans">
                <option value="__MIXED__" ${transVal === "__MIXED__" ? "selected" : ""}>— 混合状态 —</option>
                <option value="1" ${transVal === true ? "selected" : ""}>透明无背景</option>
                <option value="0" ${transVal === false ? "selected" : ""}>显示卡片底色</option>
              </select>
              <label>显隐 / 锁定</label>
              <div class="prop-row2">
                <select class="ctrl-select" id="biMultiVis">
                  <option value="__MIXED__" ${visVal === "__MIXED__" ? "selected" : ""}>显隐：混合</option>
                  <option value="1" ${visVal === true ? "selected" : ""}>全部显示</option>
                  <option value="0" ${visVal === false ? "selected" : ""}>全部隐藏</option>
                </select>
                <select class="ctrl-select" id="biMultiLock">
                  <option value="__MIXED__" ${lockVal === "__MIXED__" ? "selected" : ""}>锁定：混合</option>
                  <option value="1" ${lockVal === true ? "selected" : ""}>全部锁定</option>
                  <option value="0" ${lockVal === false ? "selected" : ""}>全部解锁</option>
                </select>
              </div>
              <label>绑定内存变量</label>
              <select class="ctrl-select mono" id="biMultiBindVar">
                <option value="__MIXED__" ${bindVarVal === "__MIXED__" ? "selected" : ""}>— 保持原样 —</option>
                <option value="" ${bindVarVal === "" ? "selected" : ""}>解除绑定</option>
                ${varChoices.map((vk) => `<option value="${vk}" ${bindVarVal === vk ? "selected" : ""}>${vk.startsWith("global.") ? `🌐 ${vk}` : vk}</option>`).join("")}
              </select>
            </div>
          </div>`;
        const editables = () => selWs.filter((x) => !x.locked);
        document.getElementById("btnBiMultiResetStyle")?.addEventListener("click", () => {
          this.snapshot("批量还原默认样式");
          editables().forEach((x) => { x.style = { ...getDefaultWidgetStyle(x.type) }; });
          this.renderCanvas();
          this.renderInspector();
          showToast(`已还原 ${editables().length} 项默认外观`, "ok");
        });
        document.getElementById("biMultiW")?.addEventListener("change", (e) => {
          const nv = Number(e.target.value);
          if (!Number.isFinite(nv) || nv < 24) return;
          this.snapshot("批量设置宽度");
          editables().forEach((x) => { x.w = Math.round(nv); this._patchWidgetGeomDom(x); });
          this._renderGroupResizeBox(document.getElementById("biCanvas"));
        });
        document.getElementById("biMultiH")?.addEventListener("change", (e) => {
          const nv = Number(e.target.value);
          if (!Number.isFinite(nv) || nv < 24) return;
          this.snapshot("批量设置高度");
          editables().forEach((x) => { x.h = Math.round(nv); this._patchWidgetGeomDom(x); });
          this._renderGroupResizeBox(document.getElementById("biCanvas"));
        });
        document.getElementById("biMultiRadius")?.addEventListener("change", (e) => {
          const nv = Number(e.target.value);
          if (!Number.isFinite(nv) || nv < 0) return;
          this.snapshot("批量设置圆角");
          editables().forEach((x) => { x.style = x.style || {}; x.style.borderRadius = Math.round(nv); });
          this.renderCanvas();
        });
        document.getElementById("biMultiFontSize")?.addEventListener("change", (e) => {
          const nv = Number(e.target.value);
          if (!Number.isFinite(nv) || nv < 10) return;
          this.snapshot("批量设置字号");
          editables().forEach((x) => { x.style = x.style || {}; x.style.fontSize = Math.round(nv); });
          this.renderCanvas();
        });
        document.getElementById("biMultiFrame")?.addEventListener("change", (e) => {
          if (e.target.value === "__MIXED__") return;
          this.snapshot("批量设置边框");
          editables().forEach((x) => { x.style = x.style || {}; x.style.frame = e.target.value; });
          this.renderCanvas();
        });
        document.getElementById("btnBiMultiApplyColor")?.addEventListener("click", () => {
          const c = document.getElementById("biMultiColor")?.value;
          if (!c) return;
          this.snapshot("批量设置主色");
          editables().forEach((x) => { x.style = x.style || {}; x.style.color = c; });
          this.renderCanvas();
        });
        document.getElementById("biMultiTrans")?.addEventListener("change", (e) => {
          if (e.target.value === "__MIXED__") return;
          this.snapshot("批量设置透明");
          const v = e.target.value === "1";
          editables().forEach((x) => { x.style = x.style || {}; x.style.transparent = v; });
          this.renderCanvas();
        });
        document.getElementById("biMultiVis")?.addEventListener("change", (e) => {
          if (e.target.value === "__MIXED__") return;
          this.snapshot("批量设置显隐");
          const v = e.target.value === "1";
          editables().forEach((x) => { x.visible = v; });
          this.renderCanvas();
          this.renderLayers();
        });
        document.getElementById("biMultiLock")?.addEventListener("change", (e) => {
          if (e.target.value === "__MIXED__") return;
          this.snapshot("批量锁定/解锁");
          const v = e.target.value === "1";
          selWs.forEach((x) => { x.locked = v; });
          this.renderCanvas();
          this.renderLayers();
          this.renderInspector();
        });
        document.getElementById("biMultiBindVar")?.addEventListener("change", (e) => {
          if (e.target.value === "__MIXED__") return;
          this.snapshot("批量绑定内存变量");
          const bv = e.target.value;
          editables().forEach((x) => {
            x.style = x.style || {};
            if (bv) { x.style.bindVar = bv; if (!x.style.bindMode) x.style.bindMode = "two_way"; }
            else delete x.style.bindVar;
          });
          this.renderCanvas();
        });
        this._applyPropInspectorFilter();
        return;
      }
    }

    const canvasCfg = (this.dashboard.config.canvas = this.dashboard.config.canvas || { width: 1280, height: 740, refreshSec: 0 });
    let w = this.selectedWidget;
    if (!w) {
      box.innerHTML = `
        <div class="prop-section">
          <div class="prop-title">${t("bi.canvas")}</div>
          <div class="prop-grid">
            <label>布局模式</label>
            <select class="ctrl-select" id="biCanvasLayout">
              <option value="fixed" ${(canvasCfg.layoutMode || "fixed") === "fixed" ? "selected" : ""}>固定像素大屏</option>
              <option value="responsive" ${canvasCfg.layoutMode === "responsive" ? "selected" : ""}>流式自适应看板</option>
              <option value="grid12" ${canvasCfg.layoutMode === "grid12" ? "selected" : ""}>12列自由栅格</option>
              <option value="grid24" ${canvasCfg.layoutMode === "grid24" ? "selected" : ""}>24列响应栅格</option>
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
      this._applyPropInspectorFilter();
      return;
    }

    const datasets = this.ctx.getDatasets();
    let dc = (w.dataConfig = w.dataConfig || {});
    let st = (w.style = w.style || {});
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
    } else if (w.type === "image") {
      const rawUrl = String(dc.url || st.url || "");
      const isLocal = rawUrl.startsWith("data:image/");
      dataSection = `
        <div class="prop-grid">
          <label>图片来源</label>
          <div style="display:flex;gap:4px;align-items:center;">
            <input class="ctrl-input mono" id="biWUrl" value="${isLocal ? "" : rawUrl}" placeholder="${isLocal ? "[已加载本地图片]" : "https://... 或 /static/..."}" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-xs" id="btnBiPickWImg" title="从本地文件目录加载图片">📁</button>
            <button type="button" class="btn btn-xs" id="btnBiWImgTx" title="裁剪 / 放大 / 缩小 / 旋转">✂</button>
            <input type="file" id="biWImgFile" accept="image/*" style="display:none;" />
          </div>
          <label>Fit</label><select class="ctrl-select" id="biWFit"><option value="contain" ${(st.fit || "contain") === "contain" ? "selected" : ""}>Contain</option><option value="cover" ${st.fit === "cover" ? "selected" : ""}>Cover</option></select>
        </div>
      `;
    } else if (w.type === "iframe") {
      dataSection = `
        <div class="prop-grid">
          <label>URL</label>
          <input class="ctrl-input mono" id="biWUrl" value="${dc.url || ""}" placeholder="https://... 或 /static/..." />
        </div>
      `;
    } else if (["textbox", "text"].includes(w.type)) {
      dataSection = `
        <div class="prop-grid">
          <label>文本内容</label>
          <textarea class="ctrl-input" id="biWText" rows="3">${dc.text || w.title || ""}</textarea>
        </div>
      `;
    } else if (w.type === "viz_hls_video") {
      dataSection = `
        <div class="prop-grid">
          <label>视频流 URL</label>
          <input class="ctrl-input mono" id="biWStreamUrl" value="${st.streamUrl || ""}" placeholder="https://.../live.m3u8 或 .mp4" />
          <label>摄像头标签</label>
          <input class="ctrl-input" id="biWCamLabel" value="${st.camLabel || w.title || "实时监控"}" />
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
            ["line", "bar", "pie", "radar", "funnel", "scatter", "wordcloud", "progress", "map", "status", "combo", "carousel_card"].includes(w.type)
              ? `
            <label>${t("bi.prop.xField")}</label>
            <select class="ctrl-select" id="biWXField">${fieldOptions(dc.xField)}</select>
            <label>${t("bi.prop.yField")}</label>
            <select class="ctrl-select" id="biWYField">${fieldOptions(dc.yField)}</select>
            ${["line", "scatter", "combo"].includes(w.type) ? `<label>${t("bi.prop.yField2")}</label><select class="ctrl-select" id="biWYField2">${fieldOptions(dc.yField2, true)}</select>` : ""}
            ${w.type === "carousel_card" ? `<label>${t("bi.prop.unit")}</label><input class="ctrl-input" id="biWUnit" value="${st.unit || ""}" />` : ""}
            ${w.type === "map" ? `<label>离线地图</label><select class="ctrl-select" id="biWGeoCode"><option value="">内置中国轮廓</option>${(this.ctx.getGeoMaps ? this.ctx.getGeoMaps() : []).map((gm) => `<option value="${gm.code}" ${dc.geoMapCode === gm.code ? "selected" : ""}>${gm.name} (${gm.code})</option>`).join("")}</select>` : ""}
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

    const isCtrlW = String(w.type || "").startsWith("ctrl_");
    const isGeoW = isGeoEngineWidget(w.type);
    const isTsW = w.type === "ts_curve";
    if (isGeoW || isTsW) {
      dataSection = `
        <div class="prop-grid">
          <label>${t("bi.prop.dataset")}</label>
          <select class="ctrl-select" id="biWDs">
            <option value="">—</option>
            ${datasets.map((d) => `<option value="${d.code}" ${d.code === dc.datasetCode ? "selected" : ""}>${d.name}</option>`).join("")}
          </select>
        </div>
        <div style="margin-top:6px;">
          <button type="button" class="btn btn-xs btn-primary" id="btnBiOpenDataModal" style="width:100%;">
            ${isGeoW ? "🗺 配置底图引擎与空间字段…" : "📈 配置多曲线系列与时间粒度…"}
          </button>
        </div>
      `;
    } else if (isCtrlW) {
      dataSection = "";
    }
    const hdrVal = st.showHeader === true ? "show" : st.showHeader === false ? "hide" : "auto";
    const defSt = getDefaultWidgetStyle(w.type) || {};
    const modCls = (k) => (st[k] !== undefined && st[k] !== defSt[k] && st[k] !== "" ? ' class="is-prop-modified" style="font-weight:700;color:var(--accent);"' : "");
    const modFlag = (cond) => (cond ? ' class="is-prop-modified" style="font-weight:700;color:var(--accent);"' : "");
    const parentContW = w.parentId ? this.widgets.find((x) => x.id === w.parentId) : null;
    const inLayoutBoxW = parentContW?.type === "ctrl_layout_box";
    const isGridLayoutParent = inLayoutBoxW && (parentContW?.style?.direction === "grid");

    box.innerHTML = `
      <div class="prop-section">
        <div class="prop-title" style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${w.type.toUpperCase()} · ${w.objectName || w.id}</span>
          <span style="display:flex;gap:3px;flex-shrink:0;">
            <button type="button" class="btn btn-xs" id="btnBiResetStyle" title="重置为组件默认样式 (↺)">↺</button>
            <button type="button" class="btn btn-xs btn-primary" id="btnBiOpenFullModal" title="打开一站式完整配置弹窗（含全部属性/数据/回写/联动/预警）">⚙ 配置</button>
          </span>
        </div>
        <div class="prop-grid">
          <label${modFlag(Boolean(w.objectName))} title="Qt 唯一对象名（字母/下划线开头）">对象名</label>
          <input class="ctrl-input mono" id="biWObjName" value="${w.objectName || ""}" placeholder="如 chartLoad" />
          <label${modFlag(Boolean(w.title))}>${t("bi.prop.title")}</label>
          <input class="ctrl-input" id="biWTitle" value="${w.title || ""}" />
          <label${modCls("showHeader")}>显示标题栏</label>
          <select class="ctrl-select" id="biWShowHdr">
            <option value="auto" ${hdrVal === "auto" ? "selected" : ""}>自动</option>
            <option value="show" ${hdrVal === "show" ? "selected" : ""}>始终显示</option>
            <option value="hide" ${hdrVal === "hide" ? "selected" : ""}>隐藏</option>
          </select>
          <label>${t("bi.prop.pos")}${w.locked ? " 🔒" : ""}</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="biWX" value="${w.x}" ${w.locked ? "disabled" : ""} />
            <input type="number" class="ctrl-input mono" id="biWY" value="${w.y}" ${w.locked ? "disabled" : ""} />
          </div>
          <label>${t("bi.prop.size")}</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="biWW" value="${w.w}" ${w.locked ? "disabled" : ""} />
            <input type="number" class="ctrl-input mono" id="biWH" value="${w.h}" ${w.locked ? "disabled" : ""} />
          </div>
          <label${modCls("frame")}>${t("bi.frame")}</label>
          <select class="ctrl-select" id="biWFrame">
            <option value="" ${!st.frame ? "selected" : ""}>默认无框</option>
            <option value="tech" ${st.frame === "tech" ? "selected" : ""}>科技发光</option>
            <option value="gold" ${st.frame === "gold" ? "selected" : ""}>典雅黑金</option>
            <option value="industrial" ${st.frame === "industrial" ? "selected" : ""}>工业荧光绿</option>
            <option value="glass_light" ${st.frame === "glass_light" ? "selected" : ""}>浅色玻璃</option>
          </select>
          ${inLayoutBoxW && !isGridLayoutParent ? `
          <label${modCls("layoutStretch")} title="Qt Layout Stretch 伸缩权重（0=固定，1~12 按比例瓜分剩余空间）">拉伸权重</label>
          <input type="number" class="ctrl-input mono" id="biWStretch" min="0" max="12" value="${Number(st.layoutStretch || 0)}" />` : ""}
          ${isGridLayoutParent ? `
          <label${modCls("gridColSpan")} title="网格布局跨列数">网格跨列</label>
          <select class="ctrl-select" id="biWGridColSpan">
            ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${Number(st.gridColSpan || 1) === n ? "selected" : ""}>${n} 列</option>`).join("")}
          </select>` : ""}
          ${canvasCfg.layoutMode === "grid24" ? `
          <label>栅格列宽(24)</label>
          <select class="ctrl-select" id="biWGridCols">
            <option value="0" ${!w.gridCols ? "selected" : ""}>自动</option>
            ${[4, 6, 8, 12, 16, 24].map((n) => `<option value="${n}" ${Number(w.gridCols) === n ? "selected" : ""}>${n} / 24 列</option>`).join("")}
          </select>` : ["responsive", "grid12"].includes(canvasCfg.layoutMode) ? `
          <label>栅格列宽</label>
          <select class="ctrl-select" id="biWColSpan">
            <option value="0" ${!w.colSpan ? "selected" : ""}>自动</option>
            ${[3, 4, 6, 8, 12].map((n) => `<option value="${n}" ${Number(w.colSpan) === n ? "selected" : ""}>${n} / 12 列</option>`).join("")}
          </select>` : ""}
        </div>
      </div>

      ${dataSection ? `
      <div class="prop-section">
        <div class="prop-title">${t("bi.prop.dataset")}</div>
        ${dataSection}
      </div>` : ""}
    `;

    const bindVal = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", () => {
        if (el.dataset.skipChange === "1") { delete el.dataset.skipChange; return; }
        const liveW = this._resolveLiveWidget(w);
        if (liveW) {
          w = liveW;
          dc = (w.dataConfig = w.dataConfig || {});
          st = (w.style = w.style || {});
        }
        fn(el.value);
      });
    };
    document.getElementById("btnBiOpenFullModal")?.addEventListener("click", () => this._openWidgetDataModal(w, "props"));
    document.getElementById("btnBiOpenDataModal")?.addEventListener("click", () => this._openWidgetDataModal(w, "data"));
    document.getElementById("btnBiResetStyle")?.addEventListener("click", () => {
      this.snapshot("重置组件默认样式");
      const keepKeys = ["url", "streamUrl", "camLabel", "scadaPreset", "regMethod", "tvMode", "options", "layoutStretch", "tabNames", "mermaidCode"];
      const kept = {};
      keepKeys.forEach((k) => { if (w.style && w.style[k] !== undefined) kept[k] = w.style[k]; });
      w.style = { ...getDefaultWidgetStyle(w.type), ...kept };
      this._rerenderSingleWidget(w);
      this.renderInspector();
      showToast("已恢复组件默认视觉样式", "ok");
    });
    bindVal("biWStreamUrl", (v) => { this.snapshot("修改视频流地址"); st.streamUrl = String(v || "").trim(); this._rerenderSingleWidget(w); });
    bindVal("biWCamLabel", (v) => { this.snapshot("修改摄像头标签"); st.camLabel = String(v || "").trim(); this._rerenderSingleWidget(w); });
    bindVal("biWObjName", (v) => {
      const nv = String(v || "").trim();
      if (nv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(nv)) {
        showToast("对象名须以字母或下划线开头，仅含字母/数字/下划线", "warn");
        this.renderInspector();
        return;
      }
      if (nv && this.widgets.some((x) => x.id !== w.id && x.objectName === nv)) {
        showToast(`对象名「${nv}」已被其他组件占用`, "warn");
        this.renderInspector();
        return;
      }
      this.snapshot("修改对象名");
      if (nv) w.objectName = nv;
      else delete w.objectName;
      this.renderLayers();
      this.renderInspector();
    });
    bindVal("biWStretch", (v) => {
      this.snapshot("调整布局拉伸权重");
      st.layoutStretch = Math.max(0, Math.min(12, Math.round(Number(v) || 0)));
      this.renderCanvas();
      this.renderInspector();
    });
    bindVal("biWGridColSpan", (v) => {
      this.snapshot("调整网格跨列");
      st.gridColSpan = Math.max(1, Math.min(4, Math.round(Number(v) || 1)));
      this.renderCanvas();
      this.renderInspector();
    });
    bindVal("biWShowHdr", (v) => {
      this.snapshot("切换标题栏显隐");
      if (v === "show") st.showHeader = true;
      else if (v === "hide") st.showHeader = false;
      else delete st.showHeader;
      this._rerenderSingleWidget(w);
    });
    bindVal("biWColSpan", (v) => { this.snapshot("调整栅格列宽"); w.colSpan = Number(v) || 0; this.renderCanvas(); });
    bindVal("biWGridCols", (v) => { this.snapshot("调整栅格列宽"); w.gridCols = Number(v) || 0; this.renderCanvas(); });
    bindVal("biWGeoCode", (v) => { this.snapshot("切换离线地图"); dc.geoMapCode = v.trim(); this._rerenderSingleWidget(w); });
    bindVal("biWTitle", (v) => { this.snapshot("修改组件标题"); w.title = v; this._rerenderSingleWidget(w); this.renderLayers(); });
    bindVal("biWX", (v) => { this.snapshot("调整坐标尺寸"); w.x = Math.max(0, Number(v) || 0); this._patchWidgetGeomDom(w); });
    bindVal("biWY", (v) => { this.snapshot("调整坐标尺寸"); w.y = Math.max(0, Number(v) || 0); this._patchWidgetGeomDom(w); });
    bindVal("biWW", (v) => {
      this.snapshot("调整坐标尺寸");
      w.w = Math.max(w.type === "image" ? 48 : 80, Number(v) || 200);
      if (w.type === "image" && w.style?.naturalWidth && w.style?.naturalHeight) {
        w.style.scale = deriveImageScaleFromBox(w.style.naturalWidth, w.style.naturalHeight, w.style, w.w, w.h, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
      }
      this._patchWidgetGeomDom(w);
    });
    bindVal("biWH", (v) => {
      this.snapshot("调整坐标尺寸");
      w.h = Math.max(30, Number(v) || 120);
      if (w.type === "image" && w.style?.naturalWidth && w.style?.naturalHeight) {
        w.style.scale = deriveImageScaleFromBox(w.style.naturalWidth, w.style.naturalHeight, w.style, w.w, w.h, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
      }
      this._patchWidgetGeomDom(w);
    });
    bindVal("biWFrame", (v) => { this.snapshot("修改组件边框"); st.frame = v; this._rerenderSingleWidget(w); this.renderInspector(); });
    bindVal("biWText", (v) => { this.snapshot("修改组件文本"); dc.text = v; w.title = v; this._rerenderSingleWidget(w); this.renderLayers(); });
    bindVal("biWFontSize", (v) => { this.snapshot("修改字号"); st.fontSize = Number(v) || 18; this._rerenderSingleWidget(w); });
    bindVal("biWParamName", (v) => { this.snapshot("修改联动参数"); dc.paramName = v.trim(); this._rerenderSingleWidget(w); });
    bindVal("biWFilterOpts", (v) => { this.snapshot("修改筛选项"); dc.options = v.split(",").map((s) => s.trim()); this._rerenderSingleWidget(w); });
    bindVal("biWUrl", (v) => { this.snapshot("修改资源链接"); dc.url = v.trim(); st.url = v.trim(); this._rerenderSingleWidget(w); });
    document.getElementById("btnBiPickWImg")?.addEventListener("click", () => document.getElementById("biWImgFile")?.click());
    document.getElementById("btnBiWImgTx")?.addEventListener("click", () => {
      this._startBiImageInlineEdit(w);
    });
    document.getElementById("biWImgFile")?.addEventListener("change", (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return;
        const assetUrl = await uploadDataUrlAsAsset(dataUrl, f.name);
        this.snapshot("加载本地图片");
        dc.url = assetUrl;
        st.url = assetUrl;
        delete st.naturalWidth;
        delete st.naturalHeight;
        await this._applyScreenImageBoxSize(w);
        this._rerenderSingleWidget(w);
        this.renderInspector();
        showToast(`已加载本地图片 ${f.name}`, "ok");
      };
      reader.readAsDataURL(f);
      ev.target.value = "";
    });
    bindVal("biWFit", (v) => { this.snapshot("修改图片填充"); st.fit = v; this._rerenderSingleWidget(w); });
    bindVal("biWLinkParam", (v) => { this.snapshot("修改联动参数"); dc.linkParam = v.trim(); this._rerenderSingleWidget(w); });
    bindVal("biWDrillRpt", (v) => { this.snapshot("修改钻取表单"); dc.drillReportCode = v.trim(); });
    bindVal("biWDrillParam", (v) => { this.snapshot("修改钻取参数"); dc.drillParamName = v.trim(); });
    bindVal("biWAutoScroll", (v) => { this.snapshot("切换表格轮播"); st.autoScroll = v === "1"; this._rerenderSingleWidget(w); });

    bindVal("biWDs", async (v) => {
      this.snapshot("切换数据集");
      dc.datasetCode = v;
      const dsObj = datasets.find((d) => d.code === v);
      const fs = (dsObj && dsObj.fields) || [];
      dc.xField = fs[0] || "";
      dc.yField = fs[1] || fs[0] || "";
      dc.valueField = fs[1] || fs[0] || "";
      dc.columns = fs.slice(0, 6);
      await this.refreshData();
    });

    bindVal("biWXField", (v) => { this.snapshot("修改维度字段"); dc.xField = v; this._rerenderSingleWidget(w); });
    bindVal("biWYField", (v) => { this.snapshot("修改指标字段"); dc.yField = v; this._rerenderSingleWidget(w); });
    bindVal("biWYField2", (v) => { this.snapshot("修改副指标字段"); dc.yField2 = v; this._rerenderSingleWidget(w); });
    bindVal("biWValField", (v) => { this.snapshot("修改数值字段"); dc.valueField = v; this._rerenderSingleWidget(w); });
    bindVal("biWAgg", (v) => { this.snapshot("修改聚合方式"); st.agg = v; this._rerenderSingleWidget(w); });
    bindVal("biWUnit", (v) => { this.snapshot("修改单位"); st.unit = v; this._rerenderSingleWidget(w); });
    bindVal("biWMax", (v) => { this.snapshot("修改上限值"); st.max = Number(v) || 100; this._rerenderSingleWidget(w); });
    bindVal("biWCols", (v) => { this.snapshot("修改展示列"); dc.columns = v.split(",").map((s) => s.trim()).filter(Boolean); this._rerenderSingleWidget(w); });
    this._appendSignalSlotInspector(box, w);
    this._syncGroupToolbarButtons();
    this._applyPropInspectorFilter();
  }

  /** 设计态容器页签人工增/删/改统一处理器 */
  _handleDesignTabsChange(w, action, payload = {}) {
    if (!w) return;
    const st = (w.style = w.style || {});
    if (!Array.isArray(st.tabs) || !st.tabs.length) st.tabs = [{ key: "tab_1", label: "页签 1" }];
    if (action === "add") {
      this.snapshot("新增容器页签");
      let n = st.tabs.length + 1;
      while (st.tabs.some((tb) => tb.key === `tab_${n}`)) n += 1;
      const newTab = { key: `tab_${n}`, label: `页签 ${n}` };
      st.tabs.push(newTab);
      st.activeTab = newTab.key;
      this.renderCanvas();
      this.renderInspector();
      showToast(`已新增「${newTab.label}」`, "ok");
    } else if (action === "rename" && payload.key && payload.label) {
      const target = st.tabs.find((tb) => tb.key === payload.key);
      if (target) {
        this.snapshot("重命名容器页签");
        target.label = payload.label;
        this.renderCanvas();
        this.renderInspector();
      }
    } else if (action === "delete" && payload.key && st.tabs.length > 1) {
      this.snapshot("删除容器页签");
      st.tabs = st.tabs.filter((tb) => tb.key !== payload.key);
      const fallbackKey = st.tabs[0].key;
      if (st.activeTab === payload.key) st.activeTab = fallbackKey;
      this.widgets.forEach((cw) => {
        if (cw.parentId === w.id && cw.parentTab === payload.key) cw.parentTab = fallbackKey;
      });
      this.renderCanvas();
      this.renderInspector();
      showToast("已删除页签（原页签子组件已安全迁移至首页签）", "info");
    }
  }

  /** v18.1 查找指定屏幕坐标下方的 Qt 容器与挂载体（用于拖拽自动落入容器） */
  _findContainerAtPoint(clientX, clientY, selfId) {
    const canvas = document.getElementById("biCanvas");
    if (!canvas) return null;
    const candidates = [...canvas.querySelectorAll(".bi-widget.is-qt-container")].reverse();
    for (const contEl of candidates) {
      const cid = contEl.dataset.wid;
      if (!cid || cid === selfId) continue;
      const cw = this.widgets.find((x) => x.id === cid);
      if (!cw) continue;
      // 防止循环挂载到自身后代
      let p = cw.parentId;
      let isDesc = false;
      while (p) {
        if (p === selfId) { isDesc = true; break; }
        p = this.widgets.find((x) => x.id === p)?.parentId;
      }
      if (isDesc) continue;
      if (contEl.style.display === "none") continue;
      const r = contEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        if (cw.type === "ctrl_splitter") {
          const paneA = contEl.querySelector(":scope > .qct-split-body > .qct-split-pane-a");
          const paneB = contEl.querySelector(":scope > .qct-split-body > .qct-split-pane-b");
          const rA = paneA?.getBoundingClientRect();
          const inA = rA && clientX >= rA.left && clientX <= rA.right && clientY >= rA.top && clientY <= rA.bottom;
          return { containerEl: contEl, containerWidget: cw, bodyEl: inA ? paneA : (paneB || contEl), tabKey: inA ? "pane_a" : "pane_b" };
        }
        const bodyEl = contEl.querySelector(":scope > .qct-body") || contEl;
        const tabKey = this._getContainerActiveTab(cw);
        return { containerEl: contEl, containerWidget: cw, bodyEl, tabKey };
      }
    }
    return null;
  }

  /** v18.1 在画布顶层渲染 SVG 信号-槽连线拓扑视图（悬停高亮，点击编辑规则） */
  _renderWireOverlay(canvas, forceCreate = false) {
    if (!canvas) return;
    canvas.querySelector(".bi-wire-overlay")?.remove();
    const ixList = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    if (!ixList.length && !forceCreate) return;
    const cRect = canvas.getBoundingClientRect();
    const z = this.zoom || 1;
    const cw = Math.max(400, Math.round(cRect.width / z));
    const ch = Math.max(300, Math.round(cRect.height / z));
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "bi-wire-overlay");
    svg.setAttribute("viewBox", `0 0 ${cw} ${ch}`);
    svg.innerHTML = `
      <defs>
        <marker id="biWireArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,1 L8,4 L0,7 Z" fill="#38BDF8" />
        </marker>
      </defs>
    `;
    const colors = ["#38BDF8", "#34D399", "#F59E0B", "#A78BFA", "#FB7185", "#22D3EE"];
    const centerOf = (wid) => {
      const el = canvas.querySelector(`.bi-widget[data-wid="${wid}"]`);
      if (!el || el.style.display === "none") return null;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      return {
        x: (r.left - cRect.left + r.width / 2) / z,
        y: (r.top - cRect.top + r.height / 2) / z,
      };
    };

    ixList.forEach((ix, idx) => {
      const p1 = centerOf(ix.sourceId);
      const p2 = ix.targetId ? centerOf(ix.targetId) : null;
      if (!p1 || !p2) return;
      const col = colors[idx % colors.length];
      const dx = Math.max(45, Math.abs(p2.x - p1.x) * 0.45);
      const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
      const g = document.createElementNS(svgNS, "g");
      g.setAttribute("class", "bi-wire-item");
      const isFocused = !this.selectedId || ix.sourceId === this.selectedId || ix.targetId === this.selectedId || ix.params?.logTargetId === this.selectedId;
      g.setAttribute("opacity", isFocused ? "1" : "0.26");
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", col);
      path.setAttribute("stroke-width", isFocused && this.selectedId ? "2.6" : "2");
      path.setAttribute("marker-end", "url(#biWireArrow)");
      const mx = (p1.x + p2.x) / 2;
      const my = (p1.y + p2.y) / 2;
      const lbl = `${ix.signal} → ${ix.slot}`;
      const pillW = Math.min(180, Math.max(70, lbl.length * 6.5 + 14));
      const rect = document.createElementNS(svgNS, "rect");
      rect.setAttribute("x", String(mx - pillW / 2));
      rect.setAttribute("y", String(my - 10));
      rect.setAttribute("width", String(pillW));
      rect.setAttribute("height", "20");
      rect.setAttribute("rx", "10");
      rect.setAttribute("fill", "rgba(15,23,42,0.92)");
      rect.setAttribute("stroke", col);
      rect.setAttribute("stroke-width", "1");
      const txt = document.createElementNS(svgNS, "text");
      txt.setAttribute("x", String(mx));
      txt.setAttribute("y", String(my + 3.5));
      txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("fill", "#F8FAFC");
      txt.setAttribute("font-size", "10");
      txt.setAttribute("font-family", "JetBrains Mono, Consolas, monospace");
      txt.textContent = lbl;
      g.appendChild(path);
      g.appendChild(rect);
      g.appendChild(txt);
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const srcW = this.widgets.find((x) => x.id === ix.sourceId);
        if (srcW) this.openAddInteractionModal(srcW, idx);
      });
      svg.appendChild(g);
    });
    canvas.appendChild(svg);
  }

  /** v18.1 在右侧属性栏追加：容器归属 + 全交互控件/Qt容器专属属性 + 数据直改与原路径回写配置 + Signal-Slot 联动区 */
  _appendSignalSlotInspector(box, w) {
    if (!box || !w || !this.dashboard?.config) return;
    const st = (w.style = w.style || {});
    const dc = (w.dataConfig = w.dataConfig || {});
    const ec = (w.editConfig = w.editConfig || {});
    const containers = this.widgets.filter((x) => CONTAINER_WIDGET_TYPES.has(x.type) && x.id !== w.id && !this._isDescendantOf(x.id, w.id));
    const parentObj = containers.find((x) => x.id === w.parentId) || null;
    const pTabs = parentObj?.type === "ctrl_splitter"
      ? [{ key: "pane_a", label: "分区 A (左/上)" }, { key: "pane_b", label: "分区 B (右/下)" }]
      : (Array.isArray(parentObj?.style?.tabs) && parentObj.style.tabs.length ? parentObj.style.tabs : [{ key: "default", label: "默认区域" }]);
    const allIx = Array.isArray(this.dashboard.config.interactions) ? this.dashboard.config.interactions : [];
    const myIx = allIx.map((r, idx) => ({ r, idx })).filter((x) => x.r.sourceId === w.id);
    const inIx = allIx.map((r, idx) => ({ r, idx })).filter((x) => x.r.targetId === w.id || x.r.params?.logTargetId === w.id);
    const availSigs = WIDGET_SIGNALS[w.type] || WIDGET_SIGNALS._chart;
    const sigCountMap = new Map();
    myIx.forEach(({ r }) => sigCountMap.set(r.signal, (sigCountMap.get(r.signal) || 0) + 1));
    const nameShort = (id) => {
      const it = this.widgets.find((x) => x.id === id);
      return it ? this._displayWidgetTitle(it).slice(0, 14) : (id || "—");
    };
    const escA = (v) => String(v ?? "").replace(/"/g, "&quot;");

    // 按控件/容器类型动态拼装专属属性表单
    let ctrlSpecHtml = "";
    if (w.type === "ctrl_label" || w.type === "ctrl_lcd") {
      ctrlSpecHtml = `
        <div class="prop-group-title">${w.type === "ctrl_lcd" ? "QLCDNumber 数码管属性" : "QLabel 实时值源"}</div>
        <div class="prop-row"><label>值源模式</label>
          <select class="ctrl-select" id="biWLblMode">
            <option value="signal" ${(st.valueMode || "signal") === "signal" ? "selected" : ""}>信号传值 (Signal)</option>
            <option value="db" ${st.valueMode === "db" ? "selected" : ""}>数据库实时值 (DB)</option>
            <option value="expr" ${st.valueMode === "expr" ? "selected" : ""}>多变量表达式 (Expr)</option>
          </select>
        </div>
        <div class="prop-row"><label>默认/模板</label><input class="ctrl-input mono" id="biWLblTpl" value="${escA(st.valueMode === "expr" ? (st.template || "") : (st.defaultText || ""))}" placeholder="{{vars.region}} | {{w_slider.value}}" /></div>
        ${w.type === "ctrl_lcd" ? `
          <div class="prop-row"><label>小数位/单位</label><div style="display:flex;gap:4px;"><input type="number" class="ctrl-input mono" id="biWLcdDec" value="${st.decimals ?? 1}" min="0" max="4" style="width:58px;" /><input class="ctrl-input" id="biWLcdUnit" value="${escA(st.unit || "")}" placeholder="MW / kV" /></div></div>
        ` : ""}
      `;
    } else if (w.type === "ctrl_select" || w.type === "ctrl_radio") {
      const optStr = (Array.isArray(st.options) ? st.options : []).map((o) => (typeof o === "object" ? `${o.label || o.value}:${o.value}` : String(o))).join(",");
      ctrlSpecHtml = `
        <div class="prop-group-title">选项与默认值</div>
        <div class="prop-row"><label>选项清单</label><input class="ctrl-input" id="biWCtrlOpts" value="${escA(optStr)}" placeholder="华东,华南 或 标签:值,..." /></div>
        <div class="prop-row"><label>默认值</label><input class="ctrl-input" id="biWCtrlDef" value="${escA(st.defaultValue ?? "")}" /></div>
        ${w.type === "ctrl_select" ? `<div class="prop-row"><label>多选模式</label><input type="checkbox" id="biWCtrlMulti" ${st.multiple ? "checked" : ""} /></div>` : ""}
      `;
    } else if (w.type === "ctrl_slider" || w.type === "ctrl_spinbox") {
      ctrlSpecHtml = `
        <div class="prop-group-title">数值范围与步长</div>
        <div class="prop-row"><label>最小/最大</label><div style="display:flex;gap:4px;"><input type="number" class="ctrl-input mono" id="biWNumMin" value="${st.min ?? 0}" /><input type="number" class="ctrl-input mono" id="biWNumMax" value="${st.max ?? 100}" /></div></div>
        <div class="prop-row"><label>步长/单位</label><div style="display:flex;gap:4px;"><input type="number" step="any" class="ctrl-input mono" id="biWNumStep" value="${st.step ?? 1}" /><input class="ctrl-input" id="biWNumUnit" value="${escA(st.unit || "")}" placeholder="%" /></div></div>
        <div class="prop-row"><label>默认值</label><input type="number" step="any" class="ctrl-input mono" id="biWCtrlDef" value="${st.defaultValue ?? 50}" /></div>
      `;
    } else if (w.type === "ctrl_button") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QPushButton 按钮外观</div>
        <div class="prop-row"><label>按钮文案</label><input class="ctrl-input" id="biWBtnText" value="${escA(st.text || w.title || "执行")}" /></div>
        <div class="prop-row"><label>风格变体</label>
          <select class="ctrl-select" id="biWBtnVar">
            <option value="primary" ${(st.variant || "primary") === "primary" ? "selected" : ""}>主色 (Primary)</option>
            <option value="default" ${st.variant === "default" ? "selected" : ""}>默认 (Default)</option>
            <option value="warn" ${st.variant === "warn" ? "selected" : ""}>警示 (Warn)</option>
            <option value="danger" ${st.variant === "danger" ? "selected" : ""}>危险 (Danger)</option>
          </select>
        </div>
      `;
    } else if (w.type === "ctrl_progress_bar") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QProgressBar 阈值变色</div>
        <div class="prop-row"><label>预警/过载</label><div style="display:flex;gap:4px;"><input type="number" class="ctrl-input mono" id="biWProgWarn" value="${st.warnVal ?? 75}" /><input type="number" class="ctrl-input mono" id="biWProgDanger" value="${st.dangerVal ?? 90}" /></div></div>
        <div class="prop-row"><label>默认/单位</label><div style="display:flex;gap:4px;"><input type="number" class="ctrl-input mono" id="biWCtrlDef" value="${st.defaultValue ?? 50}" /><input class="ctrl-input" id="biWNumUnit" value="${escA(st.unit || "%")}" /></div></div>
      `;
    } else if (w.type === "ctrl_led") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QLed 信号灯配置</div>
        <div class="prop-row"><label>默认状态</label>
          <select class="ctrl-select" id="biWLedSt">
            <option value="ok" ${(st.status || "ok") === "ok" ? "selected" : ""}>正常 (绿)</option>
            <option value="warn" ${st.status === "warn" ? "selected" : ""}>预警 (黄)</option>
            <option value="danger" ${st.status === "danger" ? "selected" : ""}>告警 (红)</option>
            <option value="info" ${st.status === "info" ? "selected" : ""}>运行 (蓝)</option>
            <option value="off" ${st.status === "off" ? "selected" : ""}>离线 (灰)</option>
          </select>
        </div>
        <div class="prop-row"><label>告警闪烁</label><input type="checkbox" id="biWLedBlink" ${st.blink ? "checked" : ""} /></div>
      `;
    } else if (w.type === "ctrl_timer") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QTimer 定时器</div>
        <div class="prop-row"><label>周期(秒)</label><input type="number" class="ctrl-input mono" id="biWTimerSec" value="${st.intervalSec ?? 5}" min="1" /></div>
        <div class="prop-row"><label>自动启动</label><input type="checkbox" id="biWTimerAuto" ${st.autoStart ? "checked" : ""} /></div>
      `;
    } else if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container" || w.type === "ctrl_tabs") {
      const tabSource = st.tabSource === "dataset" ? "dataset" : "manual";
      const allDs = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
      const curDsObj = allDs.find((d) => d.code === dc.datasetCode) || null;
      const dsFields = curDsObj?.fields || [];
      const curTabs = Array.isArray(st.tabs) && st.tabs.length ? st.tabs : [{ key: "tab_1", label: "页签 1" }];
      ctrlSpecHtml = `
        <div class="prop-group-title">📑 页签管理</div>
        <div class="prop-row"><label>页签来源</label>
          <select class="ctrl-select" id="biWTabSource">
            <option value="manual" ${tabSource === "manual" ? "selected" : ""}>人工指定</option>
            <option value="dataset" ${tabSource === "dataset" ? "selected" : ""}>数据集动态</option>
          </select>
        </div>
        ${tabSource === "dataset" ? `
          <div class="prop-row"><label>数据来源</label>
            <select class="ctrl-select" id="biWTabDsCode">
              <option value="">— 选择数据集 —</option>
              ${allDs.map((d) => `<option value="${escA(d.code)}" ${dc.datasetCode === d.code ? "selected" : ""}>${escA(d.name)} (${escA(d.code)})</option>`).join("")}
            </select>
          </div>
          <div class="prop-row"><label>键值列(key)</label>
            <select class="ctrl-select mono" id="biWTabKeyFld">
              ${dsFields.length ? dsFields.map((f) => `<option value="${escA(f)}" ${(st.tabKeyField || dsFields[0]) === f ? "selected" : ""}>${escA(f)}</option>`).join("") : `<option value="${escA(st.tabKeyField || "")}">${escA(st.tabKeyField || "先选数据集")}</option>`}
            </select>
          </div>
          <div class="prop-row"><label>名称列(label)</label>
            <select class="ctrl-select mono" id="biWTabLblFld">
              ${dsFields.length ? dsFields.map((f) => `<option value="${escA(f)}" ${(st.tabLabelField || st.tabKeyField || dsFields[0]) === f ? "selected" : ""}>${escA(f)}</option>`).join("") : `<option value="${escA(st.tabLabelField || "")}">${escA(st.tabLabelField || "同键值列")}</option>`}
            </select>
          </div>
          <div style="margin:4px 0;"><button type="button" class="btn btn-xs" id="btnBiImportDsTabs" style="width:100%;">📥 从当前数据集同步并转为人工页签</button></div>
        ` : `
          <div id="biWTabRows" style="display:flex;flex-direction:column;gap:4px;margin:4px 0;">
            ${curTabs.map((tb, idx) => `
              <div style="display:flex;gap:3px;align-items:center;">
                <input class="ctrl-input" data-tab-lbl-i="${idx}" value="${escA(tb.label || tb.key)}" placeholder="页签名称" style="flex:1;min-width:0;" />
                <input class="ctrl-input mono" data-tab-key-i="${idx}" value="${escA(tb.key)}" placeholder="key" style="width:68px;" />
                <button type="button" class="btn btn-xs btn-ghost" data-tab-del-i="${idx}" ${curTabs.length <= 1 ? "disabled" : ""} style="color:var(--danger);" title="删除页签">✕</button>
              </div>
            `).join("")}
          </div>
          <button type="button" class="btn btn-xs btn-primary" id="btnBiAddManualTab" style="width:100%;margin-bottom:4px;">＋ 添加页签</button>
        `}
      `;
    } else if (w.type === "ctrl_layout_box") {
      ctrlSpecHtml = `
        <div class="prop-group-title">弹性布局</div>
        <div class="prop-row"><label>排布方向</label>
          <select class="ctrl-select" id="biWLayoutDir">
            <option value="row" ${(st.direction || "row") === "row" ? "selected" : ""}>水平行</option>
            <option value="column" ${st.direction === "column" ? "selected" : ""}>垂直列</option>
            <option value="grid" ${st.direction === "grid" ? "selected" : ""}>自动网格</option>
          </select>
        </div>
        <div class="prop-row"><label>网格列/间距</label><div style="display:flex;gap:4px;"><input type="number" class="ctrl-input mono" id="biWLayoutCols" value="${st.columns ?? 2}" min="1" max="6" /><input type="number" class="ctrl-input mono" id="biWLayoutGap" value="${st.gap ?? 8}" min="0" max="40" /></div></div>
      `;
    } else if (w.type === "ctrl_splitter") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QSplitter 分割容器</div>
        <div class="prop-row"><label>分割方向</label>
          <select class="ctrl-select" id="biWSplitOri">
            <option value="horizontal" ${(st.orientation || "horizontal") === "horizontal" ? "selected" : ""}>左右分割</option>
            <option value="vertical" ${st.orientation === "vertical" ? "selected" : ""}>上下分割</option>
          </select>
        </div>
        <div class="prop-row"><label>首区占比%</label><input type="number" class="ctrl-input mono" id="biWSplitRatio" value="${st.splitRatio ?? 42}" min="15" max="85" /></div>
      `;
    } else if (w.type === "ctrl_input" || w.type === "ctrl_textarea") {
      ctrlSpecHtml = `
        <div class="prop-group-title">${w.type === "ctrl_textarea" ? "多行文本" : "单行输入 · 校验与掩码"}</div>
        <div class="prop-row"><label>标签/占位符</label><div style="display:flex;gap:4px;"><input class="ctrl-input" id="biWCtrlLbl" value="${escA(st.label || "")}" placeholder="标签" /><input class="ctrl-input" id="biWCtrlPh" value="${escA(st.placeholder || "")}" placeholder="占位符" /></div></div>
        <div class="prop-row"><label>默认值</label><input class="ctrl-input" id="biWCtrlDef" value="${escA(st.defaultValue ?? "")}" /></div>
        ${w.type === "ctrl_input" ? `
          <div class="prop-row"><label>校验器</label>
            <select class="ctrl-select" id="biWInpValType">
              <option value="none" ${(st.validatorType || "none") === "none" ? "selected" : ""}>无校验</option>
              <option value="int" ${st.validatorType === "int" ? "selected" : ""}>整数 (Int)</option>
              <option value="double" ${st.validatorType === "double" ? "selected" : ""}>小数 (Double)</option>
              <option value="ip" ${st.validatorType === "ip" ? "selected" : ""}>IPv4 地址</option>
              <option value="regex" ${st.validatorType === "regex" ? "selected" : ""}>正则 (Regex)</option>
            </select>
          </div>
          <div class="prop-row"><label>掩码/正则</label><div style="display:flex;gap:4px;"><input class="ctrl-input mono" id="biWInpMask" value="${escA(st.inputMask || "")}" placeholder="如 AAA-9999" /><input class="ctrl-input mono" id="biWInpPat" value="${escA(st.pattern || "")}" placeholder="正则表达式" /></div></div>
        ` : ""}
      `;
    } else if (w.type === "ctrl_date" || w.type === "ctrl_time") {
      ctrlSpecHtml = `
        <div class="prop-group-title">${w.type === "ctrl_date" ? "日期选择器" : "时刻选择器"}</div>
        <div class="prop-row"><label>标签</label><input class="ctrl-input" id="biWCtrlLbl" value="${escA(st.label || "")}" /></div>
        <div class="prop-row"><label>默认值</label><input class="ctrl-input mono" id="biWCtrlDef" value="${escA(st.defaultValue || "")}" placeholder="${w.type === "ctrl_date" ? "2026-12-02" : "09:30:00"}" /></div>
      `;
    } else if (w.type === "ctrl_checkbox" || w.type === "ctrl_switch") {
      ctrlSpecHtml = `
        <div class="prop-group-title">${w.type === "ctrl_switch" ? "QSwitch 拨动开关" : "QCheckBox 复选框"}</div>
        <div class="prop-row"><label>显示标签</label><input class="ctrl-input" id="biWCtrlLbl" value="${escA(st.label || w.title || "")}" /></div>
        <div class="prop-row"><label>默认开启</label><input type="checkbox" id="biWCtrlDefChk" ${st.defaultValue !== false ? "checked" : ""} /></div>
      `;
    } else if (w.type === "ctrl_group_box") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QGroupBox 分组框</div>
        <div class="prop-row"><label>允许折叠</label><input type="checkbox" id="biWGrpCollapse" ${st.collapsible ? "checked" : ""} /></div>
      `;
    } else if (w.type === "ctrl_dialog") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QDialog 页面内弹窗</div>
        <div class="prop-row"><label>底部按钮栏</label><input type="checkbox" id="biWDlgFooter" ${st.showFooter !== false ? "checked" : ""} /></div>
        <div class="prop-row"><label>确认按钮</label><input class="ctrl-input" id="biWDlgOkText" value="${escA(st.okText ?? "确认")}" /></div>
        <div class="prop-row"><label>取消按钮</label><input class="ctrl-input" id="biWDlgCancelText" value="${escA(st.cancelText ?? "取消")}" /></div>
        <div class="prop-row"><label>高危确认</label><input type="checkbox" id="biWDlgOkDanger" ${st.okDanger ? "checked" : ""} /></div>
        <div class="prop-row"><label>遮罩关闭</label><input type="checkbox" id="biWDlgMaskClose" ${st.closeOnMask !== false ? "checked" : ""} /></div>
        <div class="prop-row"><label>附加按钮</label><textarea class="ctrl-textarea mono" id="biWDlgExtraBtns" rows="2" style="font-size:10.5px;" placeholder='[{"key":"draft","label":"暂存"}]'>${escA(JSON.stringify(Array.isArray(st.extraButtons) ? st.extraButtons : []))}</textarea></div>
      `;
    } else if (w.type === "ctrl_date_range") {
      ctrlSpecHtml = `
        <div class="prop-group-title">快捷时间范围</div>
        <div class="prop-row"><label>默认档位</label>
          <select class="ctrl-select" id="biWDrPreset">
            <option value="1h" ${st.defaultPreset === "1h" ? "selected" : ""}>近1小时</option>
            <option value="today" ${(st.defaultPreset || "today") === "today" ? "selected" : ""}>今日</option>
            <option value="7d" ${st.defaultPreset === "7d" ? "selected" : ""}>近7日</option>
            <option value="month" ${st.defaultPreset === "month" ? "selected" : ""}>本月</option>
          </select>
        </div>
      `;
    } else if (w.type === "ctrl_tree") {
      ctrlSpecHtml = `
        <div class="prop-group-title">QTreeWidget 节点树 JSON</div>
        <textarea class="ctrl-textarea mono" id="biWTreeJson" rows="4" style="font-size:10.5px;">${escA(JSON.stringify(st.nodes || [], null, 2))}</textarea>
      `;
    }

    const canBindMemVar = String(w.type || "").startsWith("ctrl_")
      && !CONTAINER_WIDGET_TYPES.has(w.type)
      && !["ctrl_button", "ctrl_split_button", "ctrl_log", "ctrl_timer", "ctrl_status_bar"].includes(w.type);
    const bindVarChoices = canBindMemVar ? this._collectScreenVars() : [];
    const curBindVar = String(st.bindVar || "");
    const bindInList = !curBindVar || bindVarChoices.includes(curBindVar);
    const bindSelVal = !curBindVar ? "" : (bindInList ? curBindVar : "__new__");
    const bindVarHtml = canBindMemVar
      ? `
        <div class="prop-group-title" style="margin-top:8px;">📦 绑定内存变量（零连线跨页同步）</div>
        <div class="prop-row"><label>绑定变量</label>
          <div style="display:flex;gap:4px;flex:1;">
            <select class="ctrl-select mono" id="biWBindVarSel" style="flex:1;">
              <option value="" ${bindSelVal === "" ? "selected" : ""}>— 不绑定 —</option>
              ${bindVarChoices.map((vk) => `<option value="${escA(vk)}" ${bindSelVal === vk ? "selected" : ""}>${vk.startsWith("global.") ? `🌐 ${escA(vk)}` : escA(vk)}</option>`).join("")}
              <option value="__new__" ${bindSelVal === "__new__" ? "selected" : ""}>＋ 新建变量...</option>
            </select>
            <input class="ctrl-input mono" id="biWBindVarNew" value="${escA(bindSelVal === "__new__" ? curBindVar : "")}" placeholder="变量名或 global.xxx" style="width:110px;${bindSelVal === "__new__" ? "" : "display:none;"}" />
          </div>
        </div>
        <div class="prop-row" id="biWBindModeRow" style="${curBindVar ? "" : "display:none;"}"><label>同步方向</label>
          <select class="ctrl-select" id="biWBindMode">
            <option value="two_way" ${st.bindMode !== "read" ? "selected" : ""}>双向读写（改值自动同步全页）</option>
            <option value="read" ${st.bindMode === "read" ? "selected" : ""}>仅读取展示（只读跟随变量）</option>
          </select>
        </div>
      `
      : "";

    const canConfigWriteback = ["table", "line", "bar", "kpi", "ts_curve", "ctrl_label", "ctrl_lcd", "ctrl_progress_bar"].includes(w.type);
    const wbSummary = ec.enabled ? `已启用${ec.tableName ? ` · ${ec.tableName}` : ""}` : "未启用";
    const refLabel = Number(w.refreshSec || 0) > 0 ? `${w.refreshSec}s` : "跟随大屏";
    const alertCnt = Array.isArray(w.alertRules) ? w.alertRules.length : 0;

    const wrap = document.createElement("div");
    wrap.style.cssText = "margin-top:8px;padding-top:8px;border-top:1px solid var(--border-subtle);";
    wrap.innerHTML = `
      ${containers.length ? `
        <div class="prop-group-title">❏ 容器归属</div>
        <div class="prop-row"><label>所属容器</label>
          <select class="ctrl-select" id="biWParentId">
            <option value="">主画布</option>
            ${containers.map((c) => `<option value="${c.id}" ${w.parentId === c.id ? "selected" : ""}>${this._displayWidgetTitle(c)}</option>`).join("")}
          </select>
        </div>
        ${parentObj ? `<div class="prop-row"><label>分区/页签</label>
          <select class="ctrl-select" id="biWParentTab">
            ${pTabs.map((tb) => `<option value="${tb.key}" ${(w.parentTab || pTabs[0].key) === tb.key ? "selected" : ""}>${tb.label || tb.key}</option>`).join("")}
          </select>
        </div>` : ""}
      ` : ""}
      ${bindVarHtml}
      ${ctrlSpecHtml}
      <div class="prop-group-title" style="margin-top:8px;">⚙ 高级配置（与双击弹窗同源）</div>
      ${canConfigWriteback ? `
        <div class="bi-insp-link-row">
          <span class="bi-insp-link-meta">✎ 回写：<b>${escA(wbSummary)}</b></span>
          <button type="button" class="btn btn-xs" id="btnBiGoWbModal">配置</button>
        </div>
      ` : ""}
      <div class="bi-insp-link-row">
        <span class="bi-insp-link-meta">⚡ 联动：<b>出 ${myIx.length} / 入 ${inIx.length}</b></span>
        <span style="display:inline-flex;gap:3px;flex-shrink:0;">
          <button type="button" class="btn btn-xs" id="btnBiInspectConnect" title="打开 Signal / Connect 关系浏览器">🔗</button>
          <button type="button" class="btn btn-xs btn-primary" id="btnBiGoConnModal">配置</button>
        </span>
      </div>
      <div class="ix-sig-chips" style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">
        ${availSigs.map((sg) => {
          const cnt = sigCountMap.get(sg.id) || 0;
          return `<button type="button" class="ix-sig-chip ${cnt ? "is-bound" : ""}" data-sig-add="${sg.id}" title="${sg.label}">${sg.id}${cnt ? ` (${cnt})` : ""}</button>`;
        }).join("")}
      </div>
      <div class="bi-insp-link-row">
        <span class="bi-insp-link-meta">⏱ 策略：<b>${refLabel} · 预警 ${alertCnt}</b></span>
        <button type="button" class="btn btn-xs" id="btnBiGoPolicyModal">配置</button>
      </div>
    `;
    box.appendChild(wrap);
    wrap.querySelector("#btnBiGoWbModal")?.addEventListener("click", () => this._openWidgetDataModal(w, "data"));
    wrap.querySelector("#btnBiGoConnModal")?.addEventListener("click", () => this._openWidgetDataModal(w, "connect"));
    wrap.querySelector("#btnBiGoPolicyModal")?.addEventListener("click", () => this._openWidgetDataModal(w, "policy"));

    // 绑定容器归属
    wrap.querySelector("#biWParentId")?.addEventListener("change", (e) => {
      this.snapshot("调整组件容器归属");
      const pid = e.target.value;
      if (pid) {
        const pObj = containers.find((c) => c.id === pid);
        const contEl = document.querySelector(`#biCanvas .bi-widget[data-wid="${pid}"]`);
        const bodyEl = contEl?.querySelector(":scope > .qct-body") || contEl || null;
        w.parentId = pid;
        w.parentTab = this._getContainerActiveTab(pObj);
        if (pObj?.type === "ctrl_layout_box") {
          this._applyLayoutBoxInsertOrder(pid, w.id, this.widgets.filter((x) => x.parentId === pid && x.id !== w.id).length);
          w.x = 0;
          w.y = 0;
        } else {
          this._fitWidgetIntoContainer(w, pObj, bodyEl, 12, 12);
        }
      } else {
        delete w.parentId;
        delete w.parentTab;
        delete w.layoutOrder;
      }
      this.renderAll();
    });
    wrap.querySelector("#biWParentTab")?.addEventListener("change", (e) => {
      this.snapshot();
      w.parentTab = e.target.value;
      this.renderAll();
    });

    // 绑定控件/容器专属属性
    wrap.querySelector("#biWLblMode")?.addEventListener("change", (e) => { st.valueMode = e.target.value; this.renderCanvas(); this.renderInspector(); });
    wrap.querySelector("#biWLblTpl")?.addEventListener("change", (e) => { if (st.valueMode === "expr") st.template = e.target.value; else st.defaultText = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWLcdDec")?.addEventListener("change", (e) => { st.decimals = Number(e.target.value) || 0; this.renderCanvas(); });
    wrap.querySelector("#biWLcdUnit")?.addEventListener("change", (e) => { st.unit = e.target.value.trim(); this.renderCanvas(); });
    wrap.querySelector("#biWCtrlOpts")?.addEventListener("change", (e) => {
      st.options = e.target.value.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
        if (s.includes(":")) { const [l, v] = s.split(":"); return { label: l.trim(), value: v.trim() }; }
        return s;
      });
      this.renderCanvas();
    });
    wrap.querySelector("#biWCtrlDef")?.addEventListener("change", (e) => { st.defaultValue = e.target.type === "number" ? Number(e.target.value) : e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWCtrlMulti")?.addEventListener("change", (e) => { st.multiple = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWNumMin")?.addEventListener("change", (e) => { st.min = Number(e.target.value); this.renderCanvas(); });
    wrap.querySelector("#biWNumMax")?.addEventListener("change", (e) => { st.max = Number(e.target.value); this.renderCanvas(); });
    wrap.querySelector("#biWNumStep")?.addEventListener("change", (e) => { st.step = Number(e.target.value) || 1; this.renderCanvas(); });
    wrap.querySelector("#biWNumUnit")?.addEventListener("change", (e) => { st.unit = e.target.value.trim(); this.renderCanvas(); });
    wrap.querySelector("#biWBtnText")?.addEventListener("change", (e) => { st.text = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWBtnVar")?.addEventListener("change", (e) => { st.variant = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWProgWarn")?.addEventListener("change", (e) => { st.warnVal = Number(e.target.value); this.renderCanvas(); });
    wrap.querySelector("#biWProgDanger")?.addEventListener("change", (e) => { st.dangerVal = Number(e.target.value); this.renderCanvas(); });
    wrap.querySelector("#biWLedSt")?.addEventListener("change", (e) => { st.status = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWLedBlink")?.addEventListener("change", (e) => { st.blink = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWTimerSec")?.addEventListener("change", (e) => { st.intervalSec = Math.max(1, Number(e.target.value) || 5); this.renderCanvas(); });
    wrap.querySelector("#biWTimerAuto")?.addEventListener("change", (e) => { st.autoStart = e.target.checked; });
    wrap.querySelector("#biWTabSource")?.addEventListener("change", async (e) => {
      this.snapshot("切换容器页签来源");
      st.tabSource = e.target.value;
      if (st.tabSource === "dataset" && dc.datasetCode) await this.refreshData();
      this.renderCanvas();
      this.renderInspector();
    });
    wrap.querySelector("#biWTabDsCode")?.addEventListener("change", async (e) => {
      this.snapshot("绑定页签数据源");
      dc.datasetCode = e.target.value;
      const dsObj = (this.ctx.getDatasets?.() || []).find((d) => d.code === dc.datasetCode);
      if (dsObj?.fields?.length) {
        st.tabKeyField = dsObj.fields[0];
        st.tabLabelField = dsObj.fields[0];
      }
      await this.refreshData();
      this.renderCanvas();
      this.renderInspector();
    });
    wrap.querySelector("#biWTabKeyFld")?.addEventListener("change", (e) => {
      st.tabKeyField = e.target.value;
      if (!st.tabLabelField) st.tabLabelField = e.target.value;
      this.renderCanvas();
    });
    wrap.querySelector("#biWTabLblFld")?.addEventListener("change", (e) => {
      st.tabLabelField = e.target.value;
      this.renderCanvas();
    });
    wrap.querySelector("#btnBiImportDsTabs")?.addEventListener("click", () => {
      const dyn = resolveContainerTabs(w, this._getEffectiveDatasetsMap());
      if (!dyn.length) { showToast("当前数据集暂无可提取行", "warn"); return; }
      this.snapshot("导入数据集页签");
      st.tabSource = "manual";
      st.tabs = dyn;
      st.activeTab = dyn[0].key;
      this.renderCanvas();
      this.renderInspector();
      showToast(`已导入 ${dyn.length} 个页签，可继续人工增删改`, "ok");
    });
    wrap.querySelector("#btnBiAddManualTab")?.addEventListener("click", () => {
      this._handleDesignTabsChange(w, "add", {});
    });
    wrap.querySelectorAll("[data-tab-lbl-i]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const i = Number(inp.dataset.tabLblI);
        if (!Array.isArray(st.tabs) || !st.tabs[i]) return;
        this.snapshot("修改页签名称");
        st.tabs[i].label = inp.value.trim() || st.tabs[i].key;
        this.renderCanvas();
      });
    });
    wrap.querySelectorAll("[data-tab-key-i]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const i = Number(inp.dataset.tabKeyI);
        if (!Array.isArray(st.tabs) || !st.tabs[i]) return;
        const oldKey = st.tabs[i].key;
        const newKey = inp.value.trim();
        if (!newKey || newKey === oldKey) return;
        this.snapshot("修改页签Key");
        st.tabs[i].key = newKey;
        if (st.activeTab === oldKey) st.activeTab = newKey;
        this.widgets.forEach((cw) => { if (cw.parentId === w.id && cw.parentTab === oldKey) cw.parentTab = newKey; });
        this.renderCanvas();
      });
    });
    wrap.querySelectorAll("[data-tab-del-i]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.tabDelI);
        if (!Array.isArray(st.tabs) || st.tabs.length <= 1 || !st.tabs[i]) return;
        this._handleDesignTabsChange(w, "delete", { key: st.tabs[i].key });
      });
    });
    wrap.querySelector("#biWLayoutDir")?.addEventListener("change", (e) => { st.direction = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWLayoutCols")?.addEventListener("change", (e) => { st.columns = Math.max(1, Number(e.target.value) || 2); this.renderCanvas(); });
    wrap.querySelector("#biWLayoutGap")?.addEventListener("change", (e) => { st.gap = Math.max(0, Number(e.target.value) || 0); this.renderCanvas(); });
    wrap.querySelector("#biWSplitOri")?.addEventListener("change", (e) => { st.orientation = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWSplitRatio")?.addEventListener("change", (e) => { st.splitRatio = Math.max(15, Math.min(85, Number(e.target.value) || 42)); this.renderCanvas(); });
    wrap.querySelector("#biWCtrlLbl")?.addEventListener("change", (e) => { st.label = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWCtrlPh")?.addEventListener("change", (e) => { st.placeholder = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWInpValType")?.addEventListener("change", (e) => { st.validatorType = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWInpMask")?.addEventListener("change", (e) => { st.inputMask = e.target.value.trim(); this.renderCanvas(); });
    wrap.querySelector("#biWInpPat")?.addEventListener("change", (e) => { st.pattern = e.target.value.trim(); this.renderCanvas(); });
    wrap.querySelector("#biWCtrlDefChk")?.addEventListener("change", (e) => { st.defaultValue = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWGrpCollapse")?.addEventListener("change", (e) => { st.collapsible = e.target.checked; this.renderCanvas(); });
    const bvSel = wrap.querySelector("#biWBindVarSel");
    const bvNew = wrap.querySelector("#biWBindVarNew");
    const bvModeRow = wrap.querySelector("#biWBindModeRow");
    const applyBindVar = (rawVal) => {
      const cleaned = String(rawVal || "").trim();
      this.snapshot("绑定内存变量");
      if (cleaned) {
        st.bindVar = cleaned;
        if (!st.bindMode) st.bindMode = "two_way";
        if (!cleaned.startsWith("global.")) {
          this.dashboard.config.vars = this.dashboard.config.vars || {};
          if (!Object.prototype.hasOwnProperty.call(this.dashboard.config.vars, cleaned)) {
            this.dashboard.config.vars[cleaned] = st.defaultValue ?? "";
          }
        }
      } else {
        delete st.bindVar;
      }
      if (bvModeRow) bvModeRow.style.display = cleaned ? "" : "none";
      this.renderCanvas();
    };
    bvSel?.addEventListener("change", () => {
      if (bvSel.value === "__new__") {
        if (bvNew) { bvNew.style.display = ""; bvNew.focus(); }
      } else {
        if (bvNew) bvNew.style.display = "none";
        applyBindVar(bvSel.value);
      }
    });
    bvNew?.addEventListener("change", () => applyBindVar(bvNew.value));
    wrap.querySelector("#biWBindMode")?.addEventListener("change", (e) => {
      st.bindMode = e.target.value;
      this.renderCanvas();
    });
    wrap.querySelector("#biWDlgFooter")?.addEventListener("change", (e) => { st.showFooter = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWDlgOkText")?.addEventListener("change", (e) => { st.okText = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWDlgCancelText")?.addEventListener("change", (e) => { st.cancelText = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWDlgOkDanger")?.addEventListener("change", (e) => { st.okDanger = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWDlgMaskClose")?.addEventListener("change", (e) => { st.closeOnMask = e.target.checked; });
    wrap.querySelector("#biWDlgExtraBtns")?.addEventListener("change", (e) => {
      try {
        const arr = JSON.parse(e.target.value || "[]");
        if (Array.isArray(arr)) { st.extraButtons = arr; this.renderCanvas(); }
      } catch { showToast("附加按钮 JSON 格式有误", "warn"); }
    });
    wrap.querySelector("#biWDrPreset")?.addEventListener("change", (e) => { st.defaultPreset = e.target.value; this.renderCanvas(); });
    wrap.querySelector("#biWTreeJson")?.addEventListener("change", (e) => {
      try { const arr = JSON.parse(e.target.value || "[]"); if (Array.isArray(arr)) { st.nodes = arr; this.renderCanvas(); } } catch { showToast("树节点 JSON 格式有误", "warn"); }
    });
    wrap.querySelector("#biWEditApproval")?.addEventListener("change", (e) => { ec.requireApproval = e.target.checked; });

    // 绑定数据修改与原路径回写配置
    wrap.querySelector("#biWEditEnabled")?.addEventListener("change", (e) => {
      ec.enabled = e.target.checked;
      const boxF = wrap.querySelector("#biWEditFields");
      if (boxF) boxF.style.display = ec.enabled ? "" : "none";
      this.renderCanvas();
    });
    wrap.querySelector("#biWEditScope")?.addEventListener("change", (e) => { ec.scope = e.target.value; });
    wrap.querySelector("#biWEditCols")?.addEventListener("change", (e) => { ec.editableFields = e.target.value.split(",").map((s) => s.trim()).filter(Boolean); });
    wrap.querySelector("#biWEditKeys")?.addEventListener("change", (e) => { ec.editableKeys = e.target.value.split(",").map((s) => s.trim()).filter(Boolean); });
    wrap.querySelector("#biWEditTbl")?.addEventListener("change", (e) => { ec.tableName = e.target.value.trim(); });
    wrap.querySelector("#biWEditPk")?.addEventListener("change", (e) => { ec.pkField = e.target.value.trim(); });
    wrap.querySelector("#biWEditMin")?.addEventListener("change", (e) => { ec.minVal = e.target.value === "" ? null : Number(e.target.value); });
    wrap.querySelector("#biWEditMax")?.addEventListener("change", (e) => { ec.maxVal = e.target.value === "" ? null : Number(e.target.value); });
    wrap.querySelector("#biWEditStep")?.addEventListener("change", (e) => { ec.step = e.target.value === "" ? null : Number(e.target.value); });
    wrap.querySelector("#biWEditDragCurve")?.addEventListener("change", (e) => { ec.dragCurve = e.target.checked; this.renderCanvas(); });
    wrap.querySelector("#biWEditReason")?.addEventListener("change", (e) => { ec.requireReason = e.target.checked; });
    wrap.querySelector("#btnBiProbeWbMeta")?.addEventListener("click", async () => {
      if (!dc.datasetCode) { showToast("请先为组件绑定数据集", "warn"); return; }
      try {
        const meta = await api.getDatasetWritebackMeta(dc.datasetCode, ec.tableName || "", ec.pkField || "");
        if (!meta.auto_writable) {
          showToast(meta.reason || "无法自动溯源源表，请手动填写目标表名", "warn");
          return;
        }
        ec.tableName = meta.table_name || "";
        if (!ec.pkField && meta.pk_field) ec.pkField = meta.pk_field;
        const tblInp = wrap.querySelector("#biWEditTbl");
        const pkInp = wrap.querySelector("#biWEditPk");
        if (tblInp) tblInp.value = ec.tableName;
        if (pkInp) pkInp.value = ec.pkField || "";
        showToast(`溯源成功：表 ${meta.table_name}（列: ${(meta.columns || []).slice(0, 6).join(",")}）`, "ok");
      } catch (err) {
        showToast(`探测失败: ${err.message}`, "danger");
      }
    });

    wrap.querySelectorAll("[data-sig-add]").forEach((btn) => {
      btn.addEventListener("click", () => this.openAddInteractionModal(w, null, btn.dataset.sigAdd));
    });
    wrap.querySelector("#btnBiInspectConnect")?.addEventListener("click", () => this.openInteractionsOverviewModal(w.id));
    wrap.querySelectorAll("[data-focus-wid]").forEach((el) => {
      el.addEventListener("click", () => {
        this.selectedId = el.dataset.focusWid;
        this.renderCanvas();
        this.renderLayers();
        this.renderInspector();
      });
    });
    wrap.querySelectorAll("[data-edit-ix-src]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [sid, iStr] = btn.dataset.editIxSrc.split(":");
        const sw = this.widgets.find((x) => x.id === sid);
        if (sw) this.openAddInteractionModal(sw, Number(iStr));
      });
    });
    wrap.querySelectorAll("[data-edit-ix]").forEach((el) => {
      el.addEventListener("click", () => this.openAddInteractionModal(w, Number(el.dataset.editIx)));
    });
    wrap.querySelectorAll("[data-del-ix]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.snapshot("删除联动规则");
        this.dashboard.config.interactions = allIx.filter((r) => r.id !== btn.dataset.delIx);
        this.renderInspector();
        if (this.wireViewMode) this.renderCanvas();
      });
    });
    wrap.querySelector("#btnBiAddIx")?.addEventListener("click", () => this.openAddInteractionModal(w, null));
    this._applyPropInspectorFilter();
  }

  /** v18.2 13 类 Slot 动态表单信号-槽规则配置/编辑弹窗（支持条件守卫、日志终端、call_report_py 与拖线预填目标） */
  /** 解析组件展示名称（自动翻译旧数据中的 bi.w.* 词条键） */
  /** 按图片自然尺寸 + 缩放/裁剪/旋转，自动同步大屏图片组件宽高 */
  async _applyScreenImageBoxSize(w) {
    if (!w || w.type !== "image") return;
    w.dataConfig = w.dataConfig || {};
    w.style = w.style || {};
    const url = String(w.dataConfig.url || w.style.url || "").trim();
    if (!url) return;
    if (!w.style.naturalWidth || !w.style.naturalHeight) {
      const m = await measureImageUrl(url);
      if (m) {
        w.style.naturalWidth = m.naturalWidth;
        w.style.naturalHeight = m.naturalHeight;
      }
    }
    if (!w.style.naturalWidth || !w.style.naturalHeight) return;
    const box = computeEffectiveImageBox(w.style.naturalWidth, w.style.naturalHeight, w.style, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
    w.style.autoSized = true;
    w.w = box.w;
    w.h = box.h;
  }

  /** 启动大屏图片组件画布原地鼠标裁剪 / 缩放 / 旋转直操层（零弹窗） */
  async _startBiImageInlineEdit(w) {
    w = this._resolveLiveWidget(w);
    if (!w || w.type !== "image") return;
    w.dataConfig = w.dataConfig || {};
    w.style = w.style || {};
    const url = String(w.dataConfig.url || w.style.url || "").trim();
    if (!url) {
      showToast("请先加载图片资源", "info");
      return;
    }
    if (!w.style.naturalWidth || !w.style.naturalHeight) {
      const m = await measureImageUrl(url);
      if (m) {
        w.style.naturalWidth = m.naturalWidth;
        w.style.naturalHeight = m.naturalHeight;
      }
    }
    // 启动原地直操前，将当前 .bi-handle 调出的实际 w.w/w.h 同步反算回 w.style.scale，彻底消除旋转/裁剪时弹回旧尺寸
    if (w.style.naturalWidth && w.style.naturalHeight && w.w > 0 && w.h > 0) {
      const curBox = computeEffectiveImageBox(w.style.naturalWidth, w.style.naturalHeight, w.style, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
      if (Math.abs(curBox.w - w.w) > 4 || Math.abs(curBox.h - w.h) > 4) {
        w.style.scale = deriveImageScaleFromBox(w.style.naturalWidth, w.style.naturalHeight, w.style, w.w, w.h, { minW: 48, minH: 36, maxW: 960, maxH: 960 });
      }
    }
    const getTargetEl = () =>
      document.querySelector(`#biCanvas .bi-widget[data-wid="${CSS.escape(w.id)}"] .bi-widget-body`) ||
      document.querySelector(`#biCanvas .bi-widget[data-wid="${CSS.escape(w.id)}"]`);
    activateInlineImageEditor({
      mode: "image",
      getTargetEl,
      url,
      style: w.style,
      zoom: this.zoom || 1,
      onCommit: async (patch) => {
        const liveW = this._resolveLiveWidget(w);
        if (!liveW) return;
        this.snapshot("图片裁剪缩放旋转");
        Object.assign(liveW.style, patch);
        await this._applyScreenImageBoxSize(liveW);
        this.renderCanvas();
        this.renderInspector();
      },
    });
  }

  _displayWidgetTitle(w) {
    if (!w) return "—";
    const raw = String(w.title || "").trim();
    if (raw) {
      if (raw.startsWith("bi.w.")) {
        const tr = t(raw);
        if (tr && tr !== raw) return tr;
      } else {
        return raw;
      }
    }
    const meta = getUniversalWidgetMeta(w.type);
    const metaLabel = meta?.labelKey ? t(meta.labelKey) : "";
    return (metaLabel && metaLabel !== meta?.labelKey ? metaLabel : meta?.fallback) || w.type || w.id;
  }

  _widgetOptionLabel(w) {
    return `${this._displayWidgetTitle(w)} (${w.id})`;
  }

  /** 汇总当前大屏已有内存变量名（含 screen 变量、varSchema 声明的 global.* 变量与控件 bindVar） */
  _collectScreenVars() {
    const set = new Set(Object.keys(this.dashboard?.config?.vars || {}));
    const schema = Array.isArray(this.dashboard?.config?.varSchema) ? this.dashboard.config.varSchema : [];
    schema.forEach((it) => {
      const nm = String(it?.name || "").trim();
      if (!nm) return;
      set.add(it.scope === "global" ? `global.${nm}` : nm);
    });
    const allIx = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    allIx.forEach((r) => {
      if (r.params?.varName) set.add(String(r.params.varName).trim());
      if (r.params?.watchVar) set.add(String(r.params.watchVar).trim());
      if (r.params?.resultVar) set.add(String(r.params.resultVar).trim());
    });
    this._getAllPageWidgets().forEach(({ widget }) => {
      if (widget?.style?.bindVar) set.add(String(widget.style.bindVar).trim());
    });
    return [...set].filter(Boolean);
  }

  /** 缓存拉取可用数据库表及列名（供 db_mutate 下拉选择） */
  async _loadDbSchemaTables() {
    if (this._dbSchemaCache && Date.now() - this._dbSchemaCache.ts < 60000) {
      return this._dbSchemaCache.tables;
    }
    const tables = [];
    try {
      const dsList = (await api.listDatasources()) || [];
      const sqlSources = dsList.filter((d) => ["sqlite", "mysql", "postgresql", "mssql", "oracle", "clickhouse", "duckdb"].includes(String(d.type || "").toLowerCase()));
      const targets = sqlSources.length ? sqlSources.slice(0, 3) : dsList.slice(0, 2);
      for (const ds of targets) {
        try {
          const schema = await api.datasourceSchema(ds.id);
          (schema?.tables || []).forEach((tb) => {
            const name = typeof tb === "string" ? tb : tb?.name;
            if (!name || tables.some((x) => x.name === name)) return;
            const cols = Array.isArray(tb?.columns) ? tb.columns.map((c) => (typeof c === "string" ? c : c.name)).filter(Boolean) : [];
            tables.push({ name, columns: cols });
          });
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    this._dbSchemaCache = { ts: Date.now(), tables };
    return tables;
  }

  /** 收集全部子页组件列表（附带页索引与页名，供跨页交互与弹窗选择） */
  _getAllPageWidgets() {
    const pages = Array.isArray(this.pages) && this.pages.length
      ? this.pages
      : [{ name: "主页面", widgets: this.widgets || [] }];
    const out = [];
    pages.forEach((pg, pi) => {
      const pName = pg?.name || `页面 ${pi + 1}`;
      (pg?.widgets || []).forEach((w) => {
        out.push({ widget: w, pageIdx: pi, pageName: pName });
      });
    });
    return out;
  }

  /** 生成「值来源」全选择题下拉 + 选自定义才展开的短输入 */
  _buildValuePickerHtml(idPrefix, srcWidget, currentVal = "{{event.value}}") {
    const escA = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const cur = String(currentVal ?? "");
    const options = [
      { v: "{{event.value}}", lbl: "当前事件值" },
      { v: "{{event.label}}", lbl: "当前事件文本" },
    ];
    if (srcWidget?.type === "ctrl_dialog") {
      options.push({ v: "{{event.result}}", lbl: "弹窗结果 (accepted/rejected)" });
      options.push({ v: "{{event.buttonKey}}", lbl: "弹窗附加按钮 Key" });
      (this.widgets || [])
        .filter((x) => x.parentId === srcWidget.id && String(x.type || "").startsWith("ctrl_") && !CONTAINER_WIDGET_TYPES.has(x.type))
        .forEach((cw) => {
          options.push({ v: `{{event.form.${cw.id}}}`, lbl: `弹窗表单 · ${this._displayWidgetTitle(cw)}` });
        });
    }
    const allDs = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const srcDsCode = srcWidget?.dataConfig?.datasetCode;
    const srcDs = srcDsCode ? allDs.find((d) => d.code === srcDsCode) : null;
    (srcDs?.fields || []).slice(0, 24).forEach((f) => {
      options.push({ v: `{{event.row.${f}}}`, lbl: `行字段 · ${f}` });
    });
    this._collectScreenVars().forEach((vk) => {
      if (vk.startsWith("global.")) {
        options.push({ v: `{{${vk}}}`, lbl: `全局变量 · ${vk.slice(7)}` });
      } else {
        options.push({ v: `{{vars.${vk}}}`, lbl: `本屏变量 · ${vk}` });
      }
    });
    (this.widgets || [])
      .filter((x) => String(x.type || "").startsWith("ctrl_") && !CONTAINER_WIDGET_TYPES.has(x.type))
      .slice(0, 20)
      .forEach((cw) => {
        options.push({ v: `{{${cw.id}.value}}`, lbl: `控件 · ${this._displayWidgetTitle(cw)}` });
      });
    const matched = options.some((o) => o.v === cur);
    const selVal = matched ? cur : "__custom__";
    return `<div class="ix-val-picker" data-vp-prefix="${escA(idPrefix)}">
      <select class="ctrl-select" id="${escA(idPrefix)}Sel">
        ${options.map((o) => `<option value="${escA(o.v)}" ${selVal === o.v ? "selected" : ""}>${escA(o.lbl)}</option>`).join("")}
        <option value="__custom__" ${selVal === "__custom__" ? "selected" : ""}>固定值 / 自定义...</option>
      </select>
      <input class="ctrl-input mono" id="${escA(idPrefix)}Custom" value="${escA(matched ? "" : cur)}" placeholder="输入值" style="${selVal === "__custom__" ? "" : "display:none;"}" />
    </div>`;
  }

  _bindValuePicker(root, idPrefix) {
    const sel = root?.querySelector(`#${CSS.escape(idPrefix)}Sel`);
    const inp = root?.querySelector(`#${CSS.escape(idPrefix)}Custom`);
    if (!sel || !inp) return;
    sel.addEventListener("change", () => {
      const isCustom = sel.value === "__custom__";
      inp.style.display = isCustom ? "" : "none";
      if (isCustom) inp.focus();
    });
  }

  _readValuePicker(root, idPrefix, fallback = "") {
    const sel = root?.querySelector(`#${CSS.escape(idPrefix)}Sel`);
    const inp = root?.querySelector(`#${CSS.escape(idPrefix)}Custom`);
    if (!sel) return fallback;
    return sel.value === "__custom__" ? (inp?.value ?? fallback) : sel.value;
  }

  /** 可视化键-值选择器（替代手写 JSON） */
  _renderKvPicker(container, keyChoices, pairsObj, srcWidget, opts = {}) {
    if (!container) return;
    const escA = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const rows = Object.entries(pairsObj && typeof pairsObj === "object" ? pairsObj : {});
    let seq = 0;

    const addRow = (k = "", v = "{{event.value}}") => {
      const rid = `kv_${opts.prefix || "p"}_${++seq}`;
      const list = container.querySelector(".ix-kv-rows");
      if (!list) return;
      const rowEl = document.createElement("div");
      rowEl.className = "ix-kv-row";
      rowEl.dataset.kvRid = rid;
      const hasChoices = Array.isArray(keyChoices) && keyChoices.length > 0;
      const keyMatched = hasChoices && keyChoices.includes(k);
      const keySelVal = hasChoices ? (keyMatched ? k : (k ? "__custom__" : keyChoices[0])) : "__custom__";
      const keyHtml = hasChoices
        ? `<div class="ix-kv-key-wrap">
            <select class="ctrl-select mono" data-kv-ksel>
              ${keyChoices.map((kc) => `<option value="${escA(kc)}" ${keySelVal === kc ? "selected" : ""}>${escA(kc)}</option>`).join("")}
              <option value="__custom__" ${keySelVal === "__custom__" ? "selected" : ""}>自定义...</option>
            </select>
            <input class="ctrl-input mono" data-kv-kinp value="${escA(keyMatched ? "" : k)}" placeholder="键名" style="${keySelVal === "__custom__" ? "" : "display:none;"}" />
          </div>`
        : `<input class="ctrl-input mono" data-kv-kinp value="${escA(k)}" placeholder="参数名" />`;
      rowEl.innerHTML = `${keyHtml}${this._buildValuePickerHtml(rid, srcWidget, v)}<button type="button" class="btn btn-xs btn-ghost" data-kv-del style="color:var(--danger);" title="移除">✕</button>`;
      list.appendChild(rowEl);
      const kSel = rowEl.querySelector("[data-kv-ksel]");
      const kInp = rowEl.querySelector("[data-kv-kinp]");
      if (kSel && kInp) {
        kSel.addEventListener("change", () => {
          const isC = kSel.value === "__custom__";
          kInp.style.display = isC ? "" : "none";
          if (isC) kInp.focus();
        });
      }
      this._bindValuePicker(rowEl, rid);
      rowEl.querySelector("[data-kv-del]")?.addEventListener("click", () => rowEl.remove());
    };

    container.innerHTML = `
      <div class="ix-kv-list">
        <div class="ix-kv-rows" style="display:flex;flex-direction:column;gap:4px;"></div>
        <div><button type="button" class="btn btn-xs" data-kv-add>＋ ${escA(opts.addLabel || "添加参数")}</button></div>
      </div>`;
    rows.forEach(([k, v]) => addRow(k, typeof v === "object" ? JSON.stringify(v) : String(v ?? "")));
    container.querySelector("[data-kv-add]")?.addEventListener("click", () => addRow(keyChoices?.[0] || "", "{{event.value}}"));
  }

  _readKvPicker(container) {
    const out = {};
    if (!container) return out;
    container.querySelectorAll(".ix-kv-row").forEach((row) => {
      const kSel = row.querySelector("[data-kv-ksel]");
      const kInp = row.querySelector("[data-kv-kinp]");
      const key = kSel ? (kSel.value === "__custom__" ? (kInp?.value || "").trim() : kSel.value) : (kInp?.value || "").trim();
      if (!key) return;
      const rid = row.dataset.kvRid;
      out[key] = this._readValuePicker(row, rid, "");
    });
    return out;
  }

  async openAddInteractionModal(srcWidget, editRuleIdx = null, presetSignal = "", presetTargetId = "", opts = {}) {
    if (!this.ctx.openModal || !this.dashboard?.config) return;
    const allIx = Array.isArray(this.dashboard.config.interactions) ? this.dashboard.config.interactions : [];
    const editing = editRuleIdx !== null && allIx[editRuleIdx] ? allIx[editRuleIdx] : null;
    const ep = editing?.params || {};
    const ec = editing?.condition || {};
    const [cmdsRes, reportsRes, dashboardsRes, docsRes, dbTables] = await Promise.all([
      api.listActionCommands(true).catch(() => ({ items: [] })),
      api.listReports().catch(() => []),
      api.listDashboards().catch(() => []),
      api.listDocuments().catch(() => []),
      this._loadDbSchemaTables(),
    ]);
    const cmds = cmdsRes?.items || [];
    const reports = Array.isArray(reportsRes) ? reportsRes : [];
    const dashboards = Array.isArray(dashboardsRes) ? dashboardsRes : [];
    const documents = Array.isArray(docsRes) ? docsRes : [];
    const sigs = WIDGET_SIGNALS[srcWidget.type] || WIDGET_SIGNALS._chart;
    const activeSig = editing?.signal || presetSignal || sigs[0]?.id || "onChange";
    const activeSlot = editing?.slot || "set_widget_value";
    let activeTarget = editing?.targetId || presetTargetId || "";
    const escV = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const allPageEntries = this._getAllPageWidgets();
    const allWidgetsFlat = allPageEntries.map((e) => e.widget);
    const logTargets = `<option value="">— 无 —</option>` + allPageEntries
      .filter((e) => e.widget.type === "ctrl_log")
      .map((e) => `<option value="${e.widget.id}" ${ep.logTargetId === e.widget.id ? "selected" : ""}>${e.pageIdx === this.activePageIdx ? "" : `[第${e.pageIdx + 1}页] `}${escV(this._displayWidgetTitle(e.widget))}</option>`)
      .join("");
    const cmdOpts = `<option value="">— 选择指令 —</option>` + cmds.map((c) => `<option value="${c.code}" ${ep.command_code === c.code ? "selected" : ""}>${c.name}</option>`).join("");
    const rptOpts = `<option value="">— 选择报表 —</option>` + reports.map((r) => `<option value="${r.id}" ${Number(ep.report_id) === Number(r.id) ? "selected" : ""}>${r.name}</option>`).join("");
    const allVars = this._collectScreenVars();

    const buildTargetOptsHtml = (slot, curTarget) => {
      const rank = (e) => {
        const x = e.widget;
        const pagePenalty = e.pageIdx === this.activePageIdx ? 0 : 10;
        if (slot === "open_dialog" || slot === "close_dialog") return (x.type === "ctrl_dialog" ? 0 : 20) + pagePenalty;
        if (slot === "switch_tab") return (["ctrl_tab_container", "ctrl_stack_container", "ctrl_tabs"].includes(x.type) ? 0 : 20) + pagePenalty;
        if (slot === "refresh_widget") return (!String(x.type || "").startsWith("ctrl_") ? 0 : 20) + pagePenalty;
        return (x.id === srcWidget.id ? 5 : 0) + pagePenalty;
      };
      const sorted = [...allPageEntries].sort((a, b) => rank(a) - rank(b));
      return `<option value="">— 无 / 自动 —</option>` + sorted.map((e) => {
        const pTag = this.pages.length > 1
          ? (e.pageIdx === this.activePageIdx ? "[当前页] " : `[第${e.pageIdx + 1}页·${e.pageName}] `)
          : "";
        return `<option value="${e.widget.id}" ${curTarget === e.widget.id ? "selected" : ""}>${escV(pTag + this._widgetOptionLabel(e.widget))}</option>`;
      }).join("");
    };

    const confirmPresets = ["", "确认执行此操作？", "确认提交并写入数据库？"];
    const curConfirm = editing?.confirmText || "";
    const confirmSelVal = confirmPresets.includes(curConfirm) ? curConfirm : "__custom__";

    const isVarSrc = srcWidget?.id === "__var__" || srcWidget?.type === "__var__";
    const curWatchVar = ep.watchVar || "";
    const watchVarRowHtml = isVarSrc
      ? `
        <label>监听变量</label>
        <select class="ctrl-select mono" id="ixWatchVar">
          <option value="" ${!curWatchVar ? "selected" : ""}>— 任意内存变量变更 —</option>
          ${allVars.map((v) => `<option value="${escV(v)}" ${curWatchVar === v ? "selected" : ""}>${v.startsWith("global.") ? `🌐 ${escV(v)}` : escV(v)}</option>`).join("")}
        </select>`
      : "";
    const body = `
      <div class="ix-form-grid2">
        <label>源组件</label>
        <div class="ctrl-input" style="display:flex;align-items:center;opacity:.85;background:var(--bg-subtle);">${isVarSrc ? "📦 内存变量变更 (__var__)" : escV(this._widgetOptionLabel(srcWidget))}</div>
        ${watchVarRowHtml}
        <label>Signal</label>
        <select class="ctrl-select" id="ixSig">${sigs.map((s) => `<option value="${s.id}" ${activeSig === s.id ? "selected" : ""}>${escV(s.label)} · ${s.id}</option>`).join("")}</select>
        <label>Slot</label>
        <select class="ctrl-select" id="ixSlot">${SLOT_ACTIONS.map((a) => `<option value="${a.id}" ${activeSlot === a.id ? "selected" : ""}>${escV(a.label)}</option>`).join("")}</select>
        <label>目标组件</label>
        <select class="ctrl-select" id="ixTarget">${buildTargetOptsHtml(activeSlot, activeTarget)}</select>
      </div>
      <div id="ixDynamicArea" class="prop-grid ix-section-box" style="grid-template-columns:86px 1fr;gap:8px 10px;"></div>
      <div class="prop-grid ix-section-box" style="grid-template-columns:86px 1fr;gap:8px 10px;">
        <label>触发条件</label>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <select class="ctrl-select" id="ixCondOp" style="width:110px;">
            <option value="">无条件</option>
            <option value="eq" ${ec.op === "eq" ? "selected" : ""}>等于 (=)</option>
            <option value="ne" ${ec.op === "ne" ? "selected" : ""}>不等于 (≠)</option>
            <option value="gt" ${ec.op === "gt" ? "selected" : ""}>大于 (&gt;)</option>
            <option value="gte" ${ec.op === "gte" ? "selected" : ""}>大于等于 (≥)</option>
            <option value="lt" ${ec.op === "lt" ? "selected" : ""}>小于 (&lt;)</option>
            <option value="lte" ${ec.op === "lte" ? "selected" : ""}>小于等于 (≤)</option>
            <option value="contains" ${ec.op === "contains" ? "selected" : ""}>包含</option>
            <option value="not_empty" ${ec.op === "not_empty" ? "selected" : ""}>非空</option>
          </select>
          <div id="ixCondDetail" style="flex:1;display:${ec.op ? "flex" : "none"};gap:6px;align-items:center;min-width:220px;">
            <div style="flex:1.2;min-width:140px;">${this._buildValuePickerHtml("ixCondL", srcWidget, ec.left || "{{event.value}}")}</div>
            <input class="ctrl-input mono" id="ixCondR" value="${escV(ec.right ?? "")}" placeholder="比较值" style="width:120px;${ec.op === "not_empty" ? "display:none;" : ""}" />
          </div>
        </div>
        <label>执行确认</label>
        <div class="ix-val-picker">
          <select class="ctrl-select" id="ixConfirmSel">
            <option value="" ${confirmSelVal === "" ? "selected" : ""}>直接执行</option>
            <option value="确认执行此操作？" ${confirmSelVal === "确认执行此操作？" ? "selected" : ""}>弹窗确认 · 通用</option>
            <option value="确认提交并写入数据库？" ${confirmSelVal === "确认提交并写入数据库？" ? "selected" : ""}>弹窗确认 · 写库</option>
            <option value="__custom__" ${confirmSelVal === "__custom__" ? "selected" : ""}>自定义文案...</option>
          </select>
          <input class="ctrl-input" id="ixConfirmCustom" value="${escV(confirmSelVal === "__custom__" ? curConfirm : "")}" placeholder="确认提示" style="${confirmSelVal === "__custom__" ? "" : "display:none;"}" />
        </div>
      </div>
    `;
    this.ctx.openModal(
      `⚡ ${editing ? "编辑" : "新增"} Connect · ${this._displayWidgetTitle(srcWidget)}`,
      body,
      `<button type="button" class="btn" id="ixCancel">取消</button><button type="button" class="btn btn-primary" id="ixSave">保存</button>`,
      { wide: true }
    );

    const modalRoot = document.getElementById("modalBody");
    const dynBox = document.getElementById("ixDynamicArea");
    const slotSel = document.getElementById("ixSlot");
    const targetSel = document.getElementById("ixTarget");
    const condOpSel = document.getElementById("ixCondOp");
    const condDetail = document.getElementById("ixCondDetail");
    const condRInp = document.getElementById("ixCondR");
    const confirmSel = document.getElementById("ixConfirmSel");
    const confirmCustom = document.getElementById("ixConfirmCustom");
    this._bindValuePicker(modalRoot, "ixCondL");

    condOpSel?.addEventListener("change", () => {
      const op = condOpSel.value;
      if (condDetail) condDetail.style.display = op ? "flex" : "none";
      if (condRInp) condRInp.style.display = op === "not_empty" ? "none" : "";
    });
    confirmSel?.addEventListener("change", () => {
      if (confirmCustom) confirmCustom.style.display = confirmSel.value === "__custom__" ? "" : "none";
    });

    const renderDyn = () => {
      const sl = slotSel?.value || "set_widget_value";
      const tid = targetSel?.value || "";
      const targetW = allWidgetsFlat.find((x) => x.id === tid) || null;
      if (!dynBox) return;
      dynBox.style.display = "";

      if (sl === "set_var") {
        const curVar = ep.varName || allVars[0] || "";
        const inList = allVars.includes(curVar);
        const varSelVal = inList ? curVar : "__new__";
        const curOp = ep.op || "set";
        const curScope = ep.scope || "";
        const hideVal = curOp === "toggle" || curOp === "reset";
        dynBox.innerHTML = `
          <label>内存变量</label>
          <div class="ix-val-picker">
            <select class="ctrl-select mono" id="ixVarSel">
              ${allVars.map((v) => `<option value="${escV(v)}" ${varSelVal === v ? "selected" : ""}>${v.startsWith("global.") ? `🌐 ${escV(v)}` : escV(v)}</option>`).join("")}
              <option value="__new__" ${varSelVal === "__new__" ? "selected" : ""}>＋ 新建变量...</option>
            </select>
            <input class="ctrl-input mono" id="ixVarNew" value="${escV(inList ? "" : curVar)}" placeholder="变量名或 global.xxx" style="${varSelVal === "__new__" ? "" : "display:none;"}" />
          </div>
          <label>运算 / 作用域</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="ixVarOp">
              <option value="set" ${curOp === "set" ? "selected" : ""}>赋值 (set)</option>
              <option value="inc" ${curOp === "inc" ? "selected" : ""}>数值加减 (inc)</option>
              <option value="toggle" ${curOp === "toggle" ? "selected" : ""}>布尔翻转 (toggle)</option>
              <option value="push" ${curOp === "push" ? "selected" : ""}>列表追加 (push)</option>
              <option value="pop" ${curOp === "pop" ? "selected" : ""}>列表移除 (pop)</option>
              <option value="reset" ${curOp === "reset" ? "selected" : ""}>恢复初值 (reset)</option>
            </select>
            <select class="ctrl-select" id="ixVarScope">
              <option value="" ${curScope === "" ? "selected" : ""}>作用域：自动</option>
              <option value="screen" ${curScope === "screen" ? "selected" : ""}>本屏跨页 (screen)</option>
              <option value="global" ${curScope === "global" ? "selected" : ""}>全局跨屏 (global)</option>
            </select>
          </div>
          <label id="ixValLbl" style="${hideVal ? "display:none;" : ""}">写入/增量值</label>
          <div id="ixValWrap" style="${hideVal ? "display:none;" : ""}">${this._buildValuePickerHtml("ixVal", srcWidget, ep.value ?? (curOp === "inc" ? "1" : "{{event.value}}"))}</div>
        `;
        const vs = document.getElementById("ixVarSel");
        const vn = document.getElementById("ixVarNew");
        const vo = document.getElementById("ixVarOp");
        vs?.addEventListener("change", () => { if (vn) vn.style.display = vs.value === "__new__" ? "" : "none"; });
        vo?.addEventListener("change", () => {
          const hide = vo.value === "toggle" || vo.value === "reset";
          const vl = document.getElementById("ixValLbl");
          const vw = document.getElementById("ixValWrap");
          if (vl) vl.style.display = hide ? "none" : "";
          if (vw) vw.style.display = hide ? "none" : "";
        });
        this._bindValuePicker(dynBox, "ixVal");
      } else if (sl === "batch_set_var") {
        dynBox.innerHTML = `<label style="align-self:start;padding-top:4px;">批量赋值</label><div id="ixBatchVarKv"></div>`;
        this._renderKvPicker(document.getElementById("ixBatchVarKv"), allVars, ep.values || ep.vars || {}, srcWidget, { prefix: "bvar", addLabel: "添加内存变量" });
      } else if (sl === "reset_vars") {
        const incG = Boolean(ep.includeGlobal);
        const curNames = Array.isArray(ep.varNames) ? ep.varNames.join(",") : "";
        dynBox.innerHTML = `
          <label>重置范围</label>
          <div style="display:flex;gap:8px;align-items:center;">
            <input class="ctrl-input mono" id="ixResetVarNames" value="${escV(curNames)}" placeholder="留空重置全部，或填逗号分隔变量名" style="flex:1;" />
            <label style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-size:11.5px;">
              <input type="checkbox" id="ixResetIncGlobal" ${incG ? "checked" : ""} /> 含全局变量
            </label>
          </div>
        `;
      } else if (sl === "set_widget_value") {
        dynBox.innerHTML = `
          <label>写入值</label>
          ${this._buildValuePickerHtml("ixVal", srcWidget, ep.value ?? "{{event.value}}")}
        `;
        this._bindValuePicker(dynBox, "ixVal");
      } else if (sl === "refresh_widget") {
        const allDs = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
        const tDs = targetW?.dataConfig?.datasetCode ? allDs.find((d) => d.code === targetW.dataConfig.datasetCode) : null;
        const paramKeys = [...new Set([...(tDs?.fields || []), ...(tDs?.params || []).map((p) => p.name).filter(Boolean)])];
        dynBox.innerHTML = `<label style="align-self:start;padding-top:4px;">查询参数</label><div id="ixQParamsKv"></div>`;
        this._renderKvPicker(document.getElementById("ixQParamsKv"), paramKeys, ep.queryParams || {}, srcWidget, { prefix: "qp", addLabel: "添加查询参数" });
      } else if (sl === "switch_tab") {
        const tabs = targetW ? resolveContainerTabs(targetW, this._getEffectiveDatasetsMap()) : [];
        const curKey = String(ep.tabKey ?? "{{event.value}}");
        const tabOpts = [{ k: "{{event.value}}", l: "跟随事件值" }, ...tabs.map((tb) => ({ k: tb.key, l: `${tb.label || tb.key} (${tb.key})` }))];
        const matched = tabOpts.some((o) => o.k === curKey);
        const selVal = matched ? curKey : "__custom__";
        dynBox.innerHTML = `
          <label>目标页签</label>
          <div class="ix-val-picker">
            <select class="ctrl-select" id="ixTabSel">
              ${tabOpts.map((o) => `<option value="${escV(o.k)}" ${selVal === o.k ? "selected" : ""}>${escV(o.l)}</option>`).join("")}
              <option value="__custom__" ${selVal === "__custom__" ? "selected" : ""}>自定义 Key...</option>
            </select>
            <input class="ctrl-input mono" id="ixTabCustom" value="${escV(matched ? "" : curKey)}" placeholder="tabKey" style="${selVal === "__custom__" ? "" : "display:none;"}" />
          </div>
        `;
        const ts = document.getElementById("ixTabSel");
        const tc = document.getElementById("ixTabCustom");
        ts?.addEventListener("change", () => { if (tc) tc.style.display = ts.value === "__custom__" ? "" : "none"; });
      } else if (sl === "switch_screen_page") {
        const curIdx = Number(ep.pageIndex ?? 0);
        const pushHist = ep.pushHistory !== false;
        dynBox.innerHTML = `
          <label>目标子页</label>
          <div style="display:flex;gap:8px;align-items:center;">
            <select class="ctrl-select" id="ixPageIdx" style="flex:1;">
              ${this.pages.map((pg, pi) => `<option value="${pi}" ${curIdx === pi ? "selected" : ""}>第 ${pi + 1} 页 · ${escV(pg.name || `页面 ${pi + 1}`)}</option>`).join("")}
            </select>
            <label style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-size:11.5px;">
              <input type="checkbox" id="ixPagePushHist" ${pushHist ? "checked" : ""} /> 记入返回栈
            </label>
          </div>
          <label style="align-self:start;padding-top:4px;">传入参数</label><div id="ixPageParamsKv"></div>
        `;
        this._renderKvPicker(document.getElementById("ixPageParamsKv"), allVars, ep.pageParams || {}, srcWidget, { prefix: "pgp", addLabel: "添加切页变量" });
      } else if (sl === "page_back") {
        const fbIdx = ep.fallbackPageIndex ?? 0;
        dynBox.innerHTML = `
          <label>空栈回落</label>
          <select class="ctrl-select" id="ixBackFallback">
            ${this.pages.map((pg, pi) => `<option value="${pi}" ${Number(fbIdx) === pi ? "selected" : ""}>第 ${pi + 1} 页 · ${escV(pg.name || `页面 ${pi + 1}`)}</option>`).join("")}
          </select>
          <label style="align-self:start;padding-top:4px;">回传参数</label><div id="ixBackParamsKv"></div>
        `;
        this._renderKvPicker(document.getElementById("ixBackParamsKv"), allVars, ep.returnParams || {}, srcWidget, { prefix: "bkp", addLabel: "添加回传变量" });
      } else if (sl === "call_page") {
        const curIdx = Number(ep.pageIndex ?? 0);
        const curAct = ep.action || "set_widget_value";
        const curSw = ep.switchToPage !== false;
        const actionsList = Array.isArray(this.dashboard?.config?.actions) ? this.dashboard.config.actions : [];
        dynBox.innerHTML = `
          <label>目标子页</label>
          <div style="display:flex;gap:8px;align-items:center;">
            <select class="ctrl-select" id="ixCpPageIdx" style="flex:1;">
              ${this.pages.map((pg, pi) => `<option value="${pi}" ${curIdx === pi ? "selected" : ""}>第 ${pi + 1} 页 · ${escV(pg.name || `页面 ${pi + 1}`)}</option>`).join("")}
            </select>
            <label style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-size:11.5px;">
              <input type="checkbox" id="ixCpSwitch" ${curSw ? "checked" : ""} /> 切换至该页
            </label>
          </div>
          <label>调用动作</label>
          <select class="ctrl-select" id="ixCpAction">
            <option value="set_widget_value" ${curAct === "set_widget_value" ? "selected" : ""}>写入目标页组件值</option>
            <option value="open_dialog" ${curAct === "open_dialog" ? "selected" : ""}>打开目标页弹窗</option>
            <option value="refresh_widget" ${curAct === "refresh_widget" ? "selected" : ""}>刷新目标页图表/表格</option>
            <option value="append_log" ${curAct === "append_log" ? "selected" : ""}>追加目标页终端日志</option>
            <option value="switch_tab" ${curAct === "switch_tab" ? "selected" : ""}>切换目标页容器页签</option>
            <option value="exec_action" ${curAct === "exec_action" ? "selected" : ""}>执行已注册动作</option>
            <option value="none" ${curAct === "none" ? "selected" : ""}>仅传参不触发动作</option>
          </select>
          <label id="ixCpTargetLbl">目标页组件</label>
          <select class="ctrl-select" id="ixCpTarget"></select>
          <label id="ixCpValLbl">写入值 / Key</label>
          <div id="ixCpValWrap">${this._buildValuePickerHtml("ixCpVal", srcWidget, ep.value ?? ep.tabKey ?? "{{event.value}}")}</div>
          <label id="ixCpActIdLbl" style="display:none;">动作中心</label>
          <select class="ctrl-select" id="ixCpActId" style="display:none;">
            <option value="">— 选择动作 —</option>
            ${actionsList.map((a) => `<option value="${escV(a.id)}" ${ep.actionId === a.id ? "selected" : ""}>${escV(a.name || a.id)}</option>`).join("")}
          </select>
          <label style="align-self:start;padding-top:4px;">传入参数</label><div id="ixCpParamsKv"></div>
        `;
        this._bindValuePicker(dynBox, "ixCpVal");
        this._renderKvPicker(document.getElementById("ixCpParamsKv"), allVars, ep.pageParams || {}, srcWidget, { prefix: "cpp", addLabel: "添加跨页变量" });
        const cpPageSel = document.getElementById("ixCpPageIdx");
        const cpActSel = document.getElementById("ixCpAction");
        const cpTargetSel = document.getElementById("ixCpTarget");
        const syncCpControls = () => {
          const pi = Number(cpPageSel?.value || 0);
          const act = cpActSel?.value || "set_widget_value";
          const pgWidgets = (this.pages[pi]?.widgets || []);
          const sortedPgW = [...pgWidgets].sort((a, b) => {
            if (act === "open_dialog") return (a.type === "ctrl_dialog" ? 0 : 1) - (b.type === "ctrl_dialog" ? 0 : 1);
            if (act === "append_log") return (a.type === "ctrl_log" ? 0 : 1) - (b.type === "ctrl_log" ? 0 : 1);
            if (act === "switch_tab") return (["ctrl_tab_container", "ctrl_stack_container", "ctrl_tabs"].includes(a.type) ? 0 : 1) - (["ctrl_tab_container", "ctrl_stack_container", "ctrl_tabs"].includes(b.type) ? 0 : 1);
            return 0;
          });
          const curTid = cpTargetSel?.value || ep.targetWidgetId || ep.targetId || tid || "";
          if (cpTargetSel) {
            cpTargetSel.innerHTML = `<option value="">— 自动 / 无 —</option>` + sortedPgW.map((w) => `<option value="${w.id}" ${curTid === w.id ? "selected" : ""}>${escV(this._widgetOptionLabel(w))}</option>`).join("");
          }
          const needTarget = ["set_widget_value", "open_dialog", "refresh_widget", "append_log", "switch_tab"].includes(act);
          const needVal = ["set_widget_value", "append_log", "switch_tab"].includes(act);
          const needActId = act === "exec_action";
          document.getElementById("ixCpTargetLbl").style.display = needTarget ? "" : "none";
          if (cpTargetSel) cpTargetSel.style.display = needTarget ? "" : "none";
          document.getElementById("ixCpValLbl").style.display = needVal ? "" : "none";
          document.getElementById("ixCpValWrap").style.display = needVal ? "" : "none";
          document.getElementById("ixCpActIdLbl").style.display = needActId ? "" : "none";
          document.getElementById("ixCpActId").style.display = needActId ? "" : "none";
        };
        cpPageSel?.addEventListener("change", syncCpControls);
        cpActSel?.addEventListener("change", syncCpControls);
        syncCpControls();
      } else if (sl === "open_dialog") {
        dynBox.innerHTML = `
          <label style="align-self:start;padding-top:4px;">弹窗参数</label><div id="ixDlgParamsKv"></div>
        `;
        this._renderKvPicker(document.getElementById("ixDlgParamsKv"), allVars, ep.dialogParams || {}, srcWidget, { prefix: "dlgp", addLabel: "打开时写入变量" });
      } else if (sl === "close_dialog") {
        const resVal = ep.result || "close";
        dynBox.innerHTML = `
          <label>关闭结果</label>
          <select class="ctrl-select" id="ixDlgCloseRes">
            <option value="close" ${resVal === "close" ? "selected" : ""}>仅关闭 (onClose)</option>
            <option value="accept" ${resVal === "accept" ? "selected" : ""}>确认关闭 (onAccept + 收集表单)</option>
            <option value="reject" ${resVal === "reject" ? "selected" : ""}>取消关闭 (onReject)</option>
          </select>
          <label style="align-self:start;padding-top:4px;">回传参数</label><div id="ixDlgRetParamsKv"></div>
        `;
        this._renderKvPicker(document.getElementById("ixDlgRetParamsKv"), allVars, ep.returnParams || {}, srcWidget, { prefix: "dlgr", addLabel: "关闭时写入变量" });
      } else if (sl === "confirm_branch") {
        const curLvl = ep.level || "warn";
        const curResVar = ep.resultVar || "";
        const rvSelVal = !curResVar ? "" : (allVars.includes(curResVar) ? curResVar : "__new__");
        const firstOk = Array.isArray(ep.onConfirm) && ep.onConfirm[0] ? ep.onConfirm[0] : (ep.confirmSlot ? { slot: ep.confirmSlot, targetId: ep.confirmTargetId || "", params: ep.confirmParams || {} } : null);
        const firstNo = Array.isArray(ep.onCancel) && ep.onCancel[0] ? ep.onCancel[0] : (ep.cancelSlot ? { slot: ep.cancelSlot, targetId: ep.cancelTargetId || "", params: ep.cancelParams || {} } : null);
        const branchSlotOpts = (curS) => `
          <option value="" ${!curS ? "selected" : ""}>— 不执行动作 —</option>
          <option value="open_dialog" ${curS === "open_dialog" ? "selected" : ""}>打开弹窗 (QDialog)</option>
          <option value="switch_screen_page" ${curS === "switch_screen_page" ? "selected" : ""}>切换子页</option>
          <option value="page_back" ${curS === "page_back" ? "selected" : ""}>返回上一子页</option>
          <option value="set_var" ${curS === "set_var" ? "selected" : ""}>写入状态变量</option>
          <option value="set_widget_value" ${curS === "set_widget_value" ? "selected" : ""}>写入组件值</option>
          <option value="refresh_widget" ${curS === "refresh_widget" ? "selected" : ""}>刷新图表/表格</option>
          <option value="send_web_message" ${curS === "send_web_message" ? "selected" : ""}>弹出 Toast 提示</option>
          <option value="exec_command" ${curS === "exec_command" ? "selected" : ""}>执行受控指令</option>
        `;
        const renderBranchRow = (pfx, title, item) => {
          const bs = item?.slot || "";
          const bt = item?.targetId || "";
          const bp = item?.params || {};
          return `
            <label style="align-self:start;padding-top:4px;font-weight:600;color:${pfx === "Ok" ? "var(--accent)" : "var(--text-secondary)"};">${title}</label>
            <div style="display:flex;flex-direction:column;gap:4px;">
              <div style="display:flex;gap:6px;">
                <select class="ctrl-select" id="ixCb${pfx}Slot" style="width:150px;">${branchSlotOpts(bs)}</select>
                <select class="ctrl-select" id="ixCb${pfx}Target" style="flex:1;">${buildTargetOptsHtml(bs || "open_dialog", bt)}</select>
                <select class="ctrl-select" id="ixCb${pfx}Page" style="flex:1;display:none;">
                  ${this.pages.map((pg, pi) => `<option value="${pi}" ${Number(bp.pageIndex ?? 0) === pi ? "selected" : ""}>第 ${pi + 1} 页 · ${escV(pg.name || `页面 ${pi + 1}`)}</option>`).join("")}
                </select>
                <select class="ctrl-select" id="ixCb${pfx}Cmd" style="flex:1;display:none;">${cmdOpts}</select>
              </div>
              <div id="ixCb${pfx}Extra" style="display:none;gap:6px;align-items:center;">
                <input class="ctrl-input mono" id="ixCb${pfx}Var" value="${escV(bp.varName || "")}" placeholder="变量名" style="width:120px;display:none;" />
                <input class="ctrl-input" id="ixCb${pfx}Val" value="${escV(bp.value ?? bp.content ?? "")}" placeholder="写入值 / 提示文案" style="flex:1;" />
              </div>
            </div>
          `;
        };
        dynBox.innerHTML = `
          <label>弹窗等级</label>
          <div style="display:flex;gap:6px;">
            <select class="ctrl-select" id="ixCbLevel" style="width:120px;">
              <option value="info" ${curLvl === "info" ? "selected" : ""}>普通 (info)</option>
              <option value="warn" ${curLvl === "warn" ? "selected" : ""}>警示 (warn)</option>
              <option value="danger" ${curLvl === "danger" ? "selected" : ""}>高危 (danger)</option>
            </select>
            <input class="ctrl-input" id="ixCbTitle" value="${escV(ep.title || "操作确认")}" placeholder="弹窗标题" style="flex:1;" />
          </div>
          <label>提示正文</label>
          <input class="ctrl-input" id="ixCbMsg" value="${escV(ep.message || "确认继续执行此操作？")}" placeholder="支持 {{vars.xxx}} 模板" />
          <label>按钮文案</label>
          <div class="prop-row2">
            <input class="ctrl-input" id="ixCbOkTxt" value="${escV(ep.okText || "确认执行")}" placeholder="确认按钮" />
            <input class="ctrl-input" id="ixCbCancelTxt" value="${escV(ep.cancelText || "取消")}" placeholder="取消按钮" />
          </div>
          <label>结果变量</label>
          <div style="display:flex;gap:6px;">
            <select class="ctrl-select mono" id="ixCbResVarSel" style="flex:1;">
              <option value="" ${rvSelVal === "" ? "selected" : ""}>— 不写变量 —</option>
              ${allVars.map((v) => `<option value="${escV(v)}" ${rvSelVal === v ? "selected" : ""}>${escV(v)}</option>`).join("")}
              <option value="__new__" ${rvSelVal === "__new__" ? "selected" : ""}>＋ 新建变量...</option>
            </select>
            <input class="ctrl-input mono" id="ixCbResVarNew" value="${escV(rvSelVal === "__new__" ? curResVar : "")}" placeholder="变量名" style="width:110px;${rvSelVal === "__new__" ? "" : "display:none;"}" />
            <select class="ctrl-select" id="ixLogTarget" style="flex:1;">${logTargets}</select>
          </div>
          ${renderBranchRow("Ok", "确认后执行", firstOk)}
          ${renderBranchRow("No", "取消后执行", firstNo)}
        `;
        const rvSel = document.getElementById("ixCbResVarSel");
        const rvNew = document.getElementById("ixCbResVarNew");
        rvSel?.addEventListener("change", () => { if (rvNew) rvNew.style.display = rvSel.value === "__new__" ? "" : "none"; });
        const bindBranchRow = (pfx, item) => {
          const sEl = document.getElementById(`ixCb${pfx}Slot`);
          const tEl = document.getElementById(`ixCb${pfx}Target`);
          const pEl = document.getElementById(`ixCb${pfx}Page`);
          const cEl = document.getElementById(`ixCb${pfx}Cmd`);
          const xEl = document.getElementById(`ixCb${pfx}Extra`);
          const vEl = document.getElementById(`ixCb${pfx}Var`);
          if (cEl && item?.params?.command_code) cEl.value = item.params.command_code;
          const syncB = () => {
            const sv = sEl?.value || "";
            if (tEl) {
              tEl.style.display = ["open_dialog", "set_widget_value", "refresh_widget"].includes(sv) ? "" : "none";
              if (tEl.style.display !== "none") {
                const curV = tEl.value || item?.targetId || "";
                tEl.innerHTML = buildTargetOptsHtml(sv, curV);
              }
            }
            if (pEl) pEl.style.display = sv === "switch_screen_page" ? "" : "none";
            if (cEl) cEl.style.display = sv === "exec_command" ? "" : "none";
            if (xEl) xEl.style.display = ["set_var", "set_widget_value", "send_web_message"].includes(sv) ? "flex" : "none";
            if (vEl) vEl.style.display = sv === "set_var" ? "" : "none";
          };
          sEl?.addEventListener("change", syncB);
          syncB();
        };
        bindBranchRow("Ok", firstOk);
        bindBranchRow("No", firstNo);
      } else if (sl === "set_widget_state") {
        dynBox.innerHTML = `
          <label>显隐状态</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="ixVis">
              <option value="">显隐：保持</option>
              <option value="true" ${ep.visible === true ? "selected" : ""}>显示</option>
              <option value="false" ${ep.visible === false ? "selected" : ""}>隐藏</option>
              <option value="toggle" ${ep.visible === "toggle" ? "selected" : ""}>切换显隐</option>
            </select>
            <select class="ctrl-select" id="ixDis">
              <option value="">交互：保持</option>
              <option value="false" ${ep.disabled === false ? "selected" : ""}>启用</option>
              <option value="true" ${ep.disabled === true ? "selected" : ""}>禁用</option>
              <option value="toggle" ${ep.disabled === "toggle" ? "selected" : ""}>切换启禁用</option>
            </select>
          </div>
        `;
      } else if (sl === "exec_command") {
        dynBox.innerHTML = `
          <label>受控指令</label><select class="ctrl-select" id="ixCmdCode">${cmdOpts}</select>
          <label>模式 / 终端</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="ixCmdMode"><option value="sync" ${ep.mode !== "async" ? "selected" : ""}>同步执行</option><option value="async" ${ep.mode === "async" ? "selected" : ""}>后台异步</option></select>
            <select class="ctrl-select" id="ixLogTarget">${logTargets}</select>
          </div>
          <label style="align-self:start;padding-top:4px;">指令参数</label><div id="ixCmdParamsKv"></div>
        `;
        this._renderKvPicker(document.getElementById("ixCmdParamsKv"), [], ep.cmdParams || {}, srcWidget, { prefix: "cmd", addLabel: "添加指令参数" });
      } else if (sl === "db_mutate") {
        const curTbl = ep.table_name || dbTables[0]?.name || "";
        const tblNames = dbTables.map((tb) => tb.name);
        const inTbls = tblNames.includes(curTbl);
        const tblSelVal = inTbls ? curTbl : (tblNames.length && !curTbl ? tblNames[0] : "__custom__");
        dynBox.innerHTML = `
          <label>数据表 / 模式</label>
          <div style="display:flex;gap:6px;">
            <select class="ctrl-select mono" id="ixDbTblSel" style="flex:1;">
              ${tblNames.map((n) => `<option value="${escV(n)}" ${tblSelVal === n ? "selected" : ""}>${escV(n)}</option>`).join("")}
              <option value="__custom__" ${tblSelVal === "__custom__" ? "selected" : ""}>其他表名...</option>
            </select>
            <input class="ctrl-input mono" id="ixDbTblCustom" value="${escV(inTbls ? "" : curTbl)}" placeholder="表名" style="width:130px;${tblSelVal === "__custom__" ? "" : "display:none;"}" />
            <select class="ctrl-select" id="ixDbMode" style="width:96px;"><option value="update" ${ep.mode !== "insert" ? "selected" : ""}>UPDATE</option><option value="insert" ${ep.mode === "insert" ? "selected" : ""}>INSERT</option></select>
          </div>
          <label style="align-self:start;padding-top:4px;">SET 赋值</label><div id="ixDbSetKv"></div>
          <label id="ixDbWhereLbl" style="align-self:start;padding-top:4px;${ep.mode === "insert" ? "display:none;" : ""}">WHERE 条件</label>
          <div id="ixDbWhereKv" style="${ep.mode === "insert" ? "display:none;" : ""}"></div>
          <label>回显终端</label><select class="ctrl-select" id="ixLogTarget">${logTargets}</select>
        `;
        const tSel = document.getElementById("ixDbTblSel");
        const tCust = document.getElementById("ixDbTblCustom");
        const mSel = document.getElementById("ixDbMode");
        const paintCols = (setObj, whereObj) => {
          const tn = tSel?.value === "__custom__" ? (tCust?.value || "") : (tSel?.value || "");
          const cols = dbTables.find((x) => x.name === tn)?.columns || [];
          this._renderKvPicker(document.getElementById("ixDbSetKv"), cols, setObj, srcWidget, { prefix: "dbset", addLabel: "添加赋值列" });
          this._renderKvPicker(document.getElementById("ixDbWhereKv"), cols, whereObj, srcWidget, { prefix: "dbwh", addLabel: "添加条件列" });
        };
        paintCols(ep.set_values || {}, ep.where_values || {});
        tSel?.addEventListener("change", () => {
          if (tCust) tCust.style.display = tSel.value === "__custom__" ? "" : "none";
          paintCols(this._readKvPicker(document.getElementById("ixDbSetKv")), this._readKvPicker(document.getElementById("ixDbWhereKv")));
        });
        mSel?.addEventListener("change", () => {
          const isIns = mSel.value === "insert";
          const wl = document.getElementById("ixDbWhereLbl");
          const wk = document.getElementById("ixDbWhereKv");
          if (wl) wl.style.display = isIns ? "none" : "";
          if (wk) wk.style.display = isIns ? "none" : "";
        });
      } else if (sl === "send_web_message") {
        const chVal = ep.channel || "broadcast";
        dynBox.innerHTML = `
          <label>消息通道</label>
          <select class="ctrl-select" id="ixMsgCh">
            <option value="broadcast" ${chVal !== "webhook" && chVal !== "toast" ? "selected" : ""}>站内 SSE 广播</option>
            <option value="toast" ${chVal === "toast" ? "selected" : ""}>轻量 Toast</option>
            <option value="webhook" ${chVal === "webhook" ? "selected" : ""}>Webhook</option>
          </select>
          <label id="ixMsgUrlLbl" style="${chVal === "webhook" ? "" : "display:none;"}">Webhook URL</label>
          <input class="ctrl-input mono" id="ixMsgTarget" value="${escV(ep.target || "")}" placeholder="https://..." style="${chVal === "webhook" ? "" : "display:none;"}" />
          <label>消息标题</label><input class="ctrl-input" id="ixMsgTitle" value="${escV(ep.title || this._displayWidgetTitle(srcWidget))}" />
          <label>消息内容</label>${this._buildValuePickerHtml("ixMsgBody", srcWidget, ep.content ?? "{{event.value}}")}
        `;
        this._bindValuePicker(dynBox, "ixMsgBody");
        const chSel = document.getElementById("ixMsgCh");
        chSel?.addEventListener("change", () => {
          const isWh = chSel.value === "webhook";
          document.getElementById("ixMsgUrlLbl").style.display = isWh ? "" : "none";
          document.getElementById("ixMsgTarget").style.display = isWh ? "" : "none";
        });
      } else if (sl === "call_report_py") {
        const curV = ep.varName || "";
        const vSelVal = !curV ? "" : (allVars.includes(curV) ? curV : "__new__");
        dynBox.innerHTML = `
          <label>测算报表</label><select class="ctrl-select" id="ixPyRptId">${rptOpts}</select>
          <label>写入变量</label>
          <div class="ix-val-picker">
            <select class="ctrl-select mono" id="ixPyVarSel">
              <option value="" ${vSelVal === "" ? "selected" : ""}>— 不写入 —</option>
              ${allVars.map((v) => `<option value="${escV(v)}" ${vSelVal === v ? "selected" : ""}>${escV(v)}</option>`).join("")}
              <option value="__new__" ${vSelVal === "__new__" ? "selected" : ""}>＋ 新建变量...</option>
            </select>
            <input class="ctrl-input mono" id="ixPyVarNew" value="${escV(vSelVal === "__new__" ? curV : "")}" placeholder="变量名" style="${vSelVal === "__new__" ? "" : "display:none;"}" />
          </div>
          <label>提取单元格</label><input class="ctrl-input mono" id="ixPyCells" value="${escV(Array.isArray(ep.target_cells) ? ep.target_cells.join(",") : (ep.target_cells || ""))}" placeholder="留空自动提取 =PY 格" />
          <label style="align-self:start;padding-top:4px;">传入参数</label><div id="ixPyParamsKv"></div>
        `;
        const pvs = document.getElementById("ixPyVarSel");
        const pvn = document.getElementById("ixPyVarNew");
        pvs?.addEventListener("change", () => { if (pvn) pvn.style.display = pvs.value === "__new__" ? "" : "none"; });
        this._renderKvPicker(document.getElementById("ixPyParamsKv"), [], ep.params || {}, srcWidget, { prefix: "py", addLabel: "添加测算参数" });
      } else if (sl === "navigate") {
        const ntVal = ep.targetType || (ep.url ? "url" : "dashboard");
        dynBox.innerHTML = `
          <label>目标类型</label>
          <select class="ctrl-select" id="ixNavType">
            <option value="dashboard" ${ntVal === "dashboard" ? "selected" : ""}>内部大屏</option>
            <option value="report" ${ntVal === "report" ? "selected" : ""}>内部报表</option>
            <option value="document" ${ntVal === "document" ? "selected" : ""}>内部文档</option>
            <option value="url" ${ntVal === "url" ? "selected" : ""}>外部 URL</option>
          </select>
          <label>跳转目标</label>
          <div id="ixNavTargetWrap"></div>
        `;
        const renderNavTarget = () => {
          const nt = document.getElementById("ixNavType")?.value || "dashboard";
          const wrap = document.getElementById("ixNavTargetWrap");
          if (!wrap) return;
          if (nt === "url") {
            wrap.innerHTML = `<input class="ctrl-input mono" id="ixNavVal" value="${escV(ep.url || "")}" placeholder="https://..." />`;
          } else {
            const list = nt === "report" ? reports : nt === "document" ? documents : dashboards;
            wrap.innerHTML = `<select class="ctrl-select" id="ixNavVal">${list.map((it) => `<option value="${it.id}" ${Number(ep.targetId) === Number(it.id) ? "selected" : ""}>${escV(it.name)}</option>`).join("") || `<option value="">—</option>`}</select>`;
          }
        };
        renderNavTarget();
        document.getElementById("ixNavType")?.addEventListener("change", renderNavTarget);
      }
    };

    slotSel?.addEventListener("change", () => {
      activeTarget = targetSel?.value || activeTarget;
      if (targetSel) targetSel.innerHTML = buildTargetOptsHtml(slotSel.value, activeTarget);
      renderDyn();
    });
    targetSel?.addEventListener("change", () => {
      activeTarget = targetSel.value;
      if (["switch_tab", "refresh_widget"].includes(slotSel?.value)) renderDyn();
    });
    renderDyn();

    document.getElementById("ixCancel")?.addEventListener("click", () => {
      if (opts.onDone) opts.onDone(false);
      else this.ctx.closeModal();
    });
    document.getElementById("ixSave")?.addEventListener("click", () => {
      const slot = slotSel?.value || "set_widget_value";
      const params = {};
      if (slot === "set_var") {
        const vs = document.getElementById("ixVarSel")?.value;
        params.varName = (vs === "__new__" ? document.getElementById("ixVarNew")?.value : vs)?.trim() || "val";
        params.op = document.getElementById("ixVarOp")?.value || "set";
        const sc = document.getElementById("ixVarScope")?.value || "";
        if (sc) params.scope = sc;
        if (params.op !== "toggle" && params.op !== "reset") {
          params.value = this._readValuePicker(dynBox, "ixVal", params.op === "inc" ? "1" : "{{event.value}}");
        }
      } else if (slot === "batch_set_var") {
        params.values = this._readKvPicker(document.getElementById("ixBatchVarKv"));
      } else if (slot === "reset_vars") {
        const rawN = (document.getElementById("ixResetVarNames")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
        if (rawN.length) params.varNames = rawN;
        params.includeGlobal = Boolean(document.getElementById("ixResetIncGlobal")?.checked);
      } else if (slot === "set_widget_value") {
        params.value = this._readValuePicker(dynBox, "ixVal", "{{event.value}}");
      } else if (slot === "refresh_widget") {
        params.queryParams = this._readKvPicker(document.getElementById("ixQParamsKv"));
      } else if (slot === "switch_tab") {
        const ts = document.getElementById("ixTabSel")?.value;
        params.tabKey = ts === "__custom__" ? (document.getElementById("ixTabCustom")?.value || "") : (ts || "{{event.value}}");
      } else if (slot === "switch_screen_page") {
        params.pageIndex = Number(document.getElementById("ixPageIdx")?.value || 0);
        params.pushHistory = document.getElementById("ixPagePushHist")?.checked !== false;
        const pp = this._readKvPicker(document.getElementById("ixPageParamsKv"));
        if (Object.keys(pp).length) params.pageParams = pp;
      } else if (slot === "page_back") {
        params.fallbackPageIndex = Number(document.getElementById("ixBackFallback")?.value || 0);
        const rp = this._readKvPicker(document.getElementById("ixBackParamsKv"));
        if (Object.keys(rp).length) params.returnParams = rp;
      } else if (slot === "call_page") {
        params.pageIndex = Number(document.getElementById("ixCpPageIdx")?.value || 0);
        params.switchToPage = document.getElementById("ixCpSwitch")?.checked !== false;
        params.action = document.getElementById("ixCpAction")?.value || "set_widget_value";
        params.targetWidgetId = document.getElementById("ixCpTarget")?.value || "";
        if (params.action === "switch_tab") params.tabKey = this._readValuePicker(dynBox, "ixCpVal", "{{event.value}}");
        else if (params.action === "set_widget_value" || params.action === "append_log") params.value = this._readValuePicker(dynBox, "ixCpVal", "{{event.value}}");
        else if (params.action === "exec_action") params.actionId = document.getElementById("ixCpActId")?.value || "";
        const cp = this._readKvPicker(document.getElementById("ixCpParamsKv"));
        if (Object.keys(cp).length) params.pageParams = cp;
      } else if (slot === "open_dialog") {
        const dp = this._readKvPicker(document.getElementById("ixDlgParamsKv"));
        if (Object.keys(dp).length) params.dialogParams = dp;
      } else if (slot === "close_dialog") {
        params.result = document.getElementById("ixDlgCloseRes")?.value || "close";
        const dr = this._readKvPicker(document.getElementById("ixDlgRetParamsKv"));
        if (Object.keys(dr).length) params.returnParams = dr;
      } else if (slot === "confirm_branch") {
        params.level = document.getElementById("ixCbLevel")?.value || "warn";
        params.title = document.getElementById("ixCbTitle")?.value.trim() || "操作确认";
        params.message = document.getElementById("ixCbMsg")?.value.trim() || "确认继续执行此操作？";
        params.okText = document.getElementById("ixCbOkTxt")?.value.trim() || "确认";
        params.cancelText = document.getElementById("ixCbCancelTxt")?.value.trim() || "取消";
        const rvs = document.getElementById("ixCbResVarSel")?.value || "";
        const rv = rvs === "__new__" ? (document.getElementById("ixCbResVarNew")?.value.trim() || "") : rvs;
        if (rv) params.resultVar = rv;
        const lt = document.getElementById("ixLogTarget")?.value || "";
        if (lt) params.logTargetId = lt;
        const readBranch = (pfx) => {
          const sv = document.getElementById(`ixCb${pfx}Slot`)?.value || "";
          if (!sv) return [];
          const step = { slot: sv, targetId: "", params: {} };
          if (["open_dialog", "set_widget_value", "refresh_widget"].includes(sv)) {
            step.targetId = document.getElementById(`ixCb${pfx}Target`)?.value || "";
          }
          if (sv === "switch_screen_page") {
            step.params.pageIndex = Number(document.getElementById(`ixCb${pfx}Page`)?.value || 0);
          } else if (sv === "exec_command") {
            step.params.command_code = document.getElementById(`ixCb${pfx}Cmd`)?.value || "";
          } else if (sv === "set_var") {
            step.params.varName = document.getElementById(`ixCb${pfx}Var`)?.value.trim() || "decision";
            step.params.value = document.getElementById(`ixCb${pfx}Val`)?.value ?? "";
          } else if (sv === "set_widget_value") {
            step.params.value = document.getElementById(`ixCb${pfx}Val`)?.value ?? "";
          } else if (sv === "send_web_message") {
            step.params.channel = "toast";
            step.params.content = document.getElementById(`ixCb${pfx}Val`)?.value ?? "";
          }
          return [step];
        };
        const okSteps = readBranch("Ok");
        const noSteps = readBranch("No");
        if (okSteps.length) params.onConfirm = okSteps;
        if (noSteps.length) params.onCancel = noSteps;
      } else if (slot === "set_widget_state") {
        const v = document.getElementById("ixVis")?.value;
        const d = document.getElementById("ixDis")?.value;
        if (v) params.visible = v === "toggle" ? "toggle" : v === "true";
        if (d) params.disabled = d === "toggle" ? "toggle" : d === "true";
      } else if (slot === "exec_command") {
        params.command_code = document.getElementById("ixCmdCode")?.value || "";
        params.mode = document.getElementById("ixCmdMode")?.value || "sync";
        params.logTargetId = document.getElementById("ixLogTarget")?.value || "";
        params.cmdParams = this._readKvPicker(document.getElementById("ixCmdParamsKv"));
      } else if (slot === "db_mutate") {
        const ts = document.getElementById("ixDbTblSel")?.value;
        params.table_name = (ts === "__custom__" ? document.getElementById("ixDbTblCustom")?.value : ts)?.trim() || "";
        params.mode = document.getElementById("ixDbMode")?.value || "update";
        params.set_values = this._readKvPicker(document.getElementById("ixDbSetKv"));
        params.where_values = params.mode === "insert" ? {} : this._readKvPicker(document.getElementById("ixDbWhereKv"));
        params.logTargetId = document.getElementById("ixLogTarget")?.value || "";
      } else if (slot === "send_web_message") {
        params.channel = document.getElementById("ixMsgCh")?.value || "broadcast";
        params.target = params.channel === "webhook" ? (document.getElementById("ixMsgTarget")?.value.trim() || "") : "";
        params.title = document.getElementById("ixMsgTitle")?.value.trim() || this._displayWidgetTitle(srcWidget);
        params.content = this._readValuePicker(dynBox, "ixMsgBody", "{{event.value}}");
      } else if (slot === "call_report_py") {
        params.report_id = Number(document.getElementById("ixPyRptId")?.value || 0);
        params.target_cells = (document.getElementById("ixPyCells")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
        const pvs = document.getElementById("ixPyVarSel")?.value || "";
        params.varName = pvs === "__new__" ? (document.getElementById("ixPyVarNew")?.value.trim() || "") : pvs;
        params.params = this._readKvPicker(document.getElementById("ixPyParamsKv"));
      } else if (slot === "navigate") {
        const nt = document.getElementById("ixNavType")?.value || "url";
        const nv = document.getElementById("ixNavVal")?.value.trim() || "";
        if (nt === "url") params.url = nv;
        else { params.targetType = nt; params.targetId = Number(nv) || 0; }
      }

      if (isVarSrc) {
        const wv = document.getElementById("ixWatchVar")?.value || "";
        if (wv) params.watchVar = wv;
      }
      const condOp = condOpSel?.value || "";
      const condition = condOp
        ? { left: this._readValuePicker(modalRoot, "ixCondL", "{{event.value}}"), op: condOp, right: condOp === "not_empty" ? "" : (condRInp?.value ?? "") }
        : undefined;
      const cfSel = confirmSel?.value || "";
      const confirmText = cfSel === "__custom__" ? (confirmCustom?.value.trim() || "") : cfSel;

      const ruleObj = {
        id: editing?.id || `ix_${Date.now().toString(36).slice(-5)}`,
        sourceId: srcWidget.id,
        signal: document.getElementById("ixSig")?.value || "onChange",
        slot,
        targetId: targetSel?.value || "",
        confirmText,
        ...(condition ? { condition } : {}),
        params,
      };
      this.snapshot(editing ? "编辑信号-槽联动" : "新增信号-槽联动");
      this.dashboard.config.interactions = Array.isArray(this.dashboard.config.interactions) ? this.dashboard.config.interactions : [];
      if (editing && editRuleIdx !== null) this.dashboard.config.interactions[editRuleIdx] = ruleObj;
      else this.dashboard.config.interactions.push(ruleObj);
      this.renderInspector();
      if (this.wireViewMode) this.renderCanvas();
      showToast(editing ? "已更新联动" : "已新增联动", "ok");
      if (opts.onDone) opts.onDone(true);
      else this.ctx.closeModal();
    });
  }

  /** v18.1 Qt Signal-Slot Connect 关系浏览器（宽大可拖拽缩放 + 全选择题筛选 + 结构化变量表） */
  openInteractionsOverviewModal(filterWidgetId = "") {
    if (!this.ctx.openModal || !this.dashboard?.config) return;
    const ixList = Array.isArray(this.dashboard.config.interactions) ? this.dashboard.config.interactions : [];
    const varsObj = this.dashboard.config.vars || {};
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const allEntries = this._getAllPageWidgets();
    const nameOf = (id) => {
      if (id === "__var__") return "📦 内存变量";
      if (id === "__page__") return "📄 进入子页";
      const e = allEntries.find((x) => x.widget.id === id);
      if (!e) return id || "—";
      const prefix = this.pages.length > 1 && e.pageIdx !== this.activePageIdx ? `[P${e.pageIdx + 1}] ` : "";
      return `${prefix}${this._displayWidgetTitle(e.widget)}`;
    };
    const slotLabelOf = (slotId) => SLOT_ACTIONS.find((a) => a.id === slotId)?.label || slotId;
    const paramDigest = (ix) => {
      const p = ix.params || {};
      const watchPfx = ix.sourceId === "__var__" && p.watchVar ? `[监听:${p.watchVar}] ` : "";
      if (ix.slot === "set_var") {
        const opStr = p.op && p.op !== "set" ? ` (${p.op})` : "";
        const scStr = p.scope === "global" ? "🌐" : "";
        return `${watchPfx}${scStr}${p.varName || ""}${opStr}=${p.value ?? ""}`;
      }
      if (ix.slot === "batch_set_var") {
        const n = Object.keys(p.values || p.vars || {}).length;
        return `${watchPfx}批量写入 ${n} 项变量`;
      }
      if (ix.slot === "reset_vars") {
        return `${watchPfx}${Array.isArray(p.varNames) && p.varNames.length ? p.varNames.join(",") : "全部本屏变量"}`;
      }
      if (ix.slot === "set_widget_value") return String(p.value ?? "").slice(0, 32);
      if (ix.slot === "switch_tab") return `${p.tabKey ?? ""}`;
      if (ix.slot === "switch_screen_page") {
        const pn = this.pages[Number(p.pageIndex || 0)]?.name || `第${Number(p.pageIndex || 0) + 1}页`;
        const kv = p.pageParams ? Object.keys(p.pageParams).length : 0;
        return `→ ${pn}${kv ? ` (+${kv}参)` : ""}`;
      }
      if (ix.slot === "page_back") {
        const kv = p.returnParams ? Object.keys(p.returnParams).length : 0;
        return `返回上一页${kv ? ` (+${kv}参)` : ""}`;
      }
      if (ix.slot === "call_page") {
        const pn = this.pages[Number(p.pageIndex || 0)]?.name || `第${Number(p.pageIndex || 0) + 1}页`;
        return `${pn} · ${p.action || "call"}${p.switchToPage === false ? " (静默)" : ""}`;
      }
      if (ix.slot === "open_dialog") {
        const kv = p.dialogParams ? Object.keys(p.dialogParams).length : 0;
        return kv ? `传参 ${kv} 项` : "打开弹窗";
      }
      if (ix.slot === "close_dialog") return `结果:${p.result || "close"}`;
      if (ix.slot === "confirm_branch") {
        const okN = Array.isArray(p.onConfirm) ? p.onConfirm.length : (p.confirmSlot ? 1 : 0);
        const noN = Array.isArray(p.onCancel) ? p.onCancel.length : (p.cancelSlot ? 1 : 0);
        return `[${p.level || "warn"}] ${p.title || "确认"} (✓${okN}/✕${noN})`;
      }
      if (ix.slot === "exec_command") return `${p.command_code || ""} (${p.mode || "sync"})`;
      if (ix.slot === "db_mutate") return `${p.mode || "update"} ${p.table_name || ""}`;
      if (ix.slot === "send_web_message") return `${p.channel || "broadcast"}: ${p.title || ""}`;
      if (ix.slot === "call_report_py") return `报表#${p.report_id || ""}`;
      const raw = JSON.stringify(p);
      return raw === "{}" ? "—" : raw.slice(0, 36);
    };
    const schemaArr = Array.isArray(this.dashboard.config.varSchema) ? this.dashboard.config.varSchema : [];
    const schemaMap = new Map(schemaArr.map((it) => [String(it?.name || ""), it]));
    const allVarKeys = [...new Set([...Object.keys(varsObj), ...schemaArr.map((it) => String(it?.name || "")).filter(Boolean)])];
    const varRows = allVarKeys.map((k) => {
      const m = schemaMap.get(k);
      const rawV = m?.defaultValue !== undefined ? m.defaultValue : varsObj[k];
      const inferredType = typeof rawV === "boolean" ? "boolean" : typeof rawV === "number" ? "number" : (rawV && typeof rawV === "object" ? "json" : "string");
      return {
        key: k,
        type: m?.type || inferredType,
        scope: m?.scope === "global" ? "global" : "screen",
        persist: Boolean(m?.persist),
        val: typeof rawV === "object" && rawV !== null ? JSON.stringify(rawV) : String(rawV ?? ""),
      };
    });

    const cycles = this._detectInteractionCycles();
    const cycleBanner = cycles.length
      ? `<div style="padding:6px 10px;border-radius:6px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#F59E0B;font-size:11.5px;flex-shrink:0;">
          ⚠ 检测到 ${cycles.length} 处信号-槽循环依赖：${cycles.slice(0, 2).map((c) => c.map((id) => escH(nameOf(id))).join(" → ")).join("；")}
        </div>`
      : "";

    const body = `
      <div class="ix-pane-fill">
        ${cycleBanner}
        <div style="display:flex;gap:6px;align-items:center;padding:5px 8px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);flex-shrink:0;">
          <span style="font-size:11.5px;font-weight:600;white-space:nowrap;color:var(--accent);">✦ AI 建联动</span>
          <input type="text" class="ctrl-input" id="ixAiPrompt" placeholder="描述联动关系，如：滑块变化更新负荷条" style="flex:1;" />
          <button type="button" class="btn btn-xs btn-primary" id="btnIxAiGen">生成</button>
        </div>

        <div class="ix-toolbar">
          <div class="ix-toolbar-left">
            <div class="seg-group" id="ixBrowserTabs">
              <button type="button" class="seg-btn active" data-ixb-tab="connects">🔗 Connect (${ixList.length})</button>
              <button type="button" class="seg-btn" data-ixb-tab="signals">📡 Signal (${this.widgets.length})</button>
              <button type="button" class="seg-btn" data-ixb-tab="vars">📦 状态变量 (${varRows.length})</button>
              <button type="button" class="seg-btn" data-ixb-tab="sm">🚦 状态机联锁 (${(this.dashboard.config.stateMachine?.states || []).length})</button>
              <button type="button" class="seg-btn" data-ixb-tab="actions">🎯 动作中心 (${(this.dashboard.config.actions || []).length})</button>
            </div>
          </div>
          <div class="ix-toolbar-right">
            <select class="ctrl-select" id="ixBrowserFilter" style="width:190px;">
              <option value="">全部组件</option>
              ${(this.widgets || []).map((w) => `<option value="${escH(w.id)}" ${filterWidgetId === w.id ? "selected" : ""}>${escH(this._widgetOptionLabel(w))}</option>`).join("")}
            </select>
            <button type="button" class="btn btn-xs" id="btnIxHealthAudit" title="扫描全屏信号-槽断链、越界切页与未声明变量">🩺 体检</button>
            <button type="button" class="btn btn-xs" id="btnIxToggleWireFromModal">${this.wireViewMode ? "隐藏连线" : "⚡ 画布连线"}</button>
            <button type="button" class="btn btn-xs btn-primary" id="btnIxBrowserNew">+ 新增</button>
          </div>
        </div>

        <div id="ixPaneConnects" class="ix-table-fill">
          <table class="data-table">
            <thead><tr><th>源组件</th><th>Signal</th><th>条件</th><th>Slot</th><th>目标组件</th><th>参数</th><th style="width:116px;">操作</th></tr></thead>
            <tbody id="ixConnectsTbody"></tbody>
          </table>
        </div>

        <div id="ixPaneSignals" class="ix-table-fill" style="display:none;">
          <table class="data-table">
            <thead><tr><th>组件</th><th>类型</th><th>Signal</th><th class="num" style="width:68px;">出 / 入</th><th style="width:76px;">操作</th></tr></thead>
            <tbody id="ixSignalsTbody"></tbody>
          </table>
        </div>

        <div id="ixPaneVars" class="ix-pane-fill" style="display:none;">
          <div class="ix-toolbar">
            <span class="ix-toolbar-left" style="font-size:11.5px;color:var(--text-secondary);">支持本屏跨子页 (screen) 与全局跨大屏 (global) 内存共享，控件可在属性面板零连线双向绑定</span>
            <span style="display:inline-flex;gap:6px;">
              <button type="button" class="btn btn-xs" id="btnIxAddVarWatch">⚡ 新增变量变更触发</button>
              <button type="button" class="btn btn-xs btn-primary" id="btnIxAddVarRow">＋ 新增变量</button>
            </span>
          </div>
          <div class="ix-table-fill">
            <table class="data-table">
              <thead><tr><th style="width:140px;">变量名</th><th style="width:88px;">类型</th><th style="width:110px;">作用域</th><th style="width:150px;">初始值</th><th>绑定 / 写入 / 监听</th><th style="width:48px;">操作</th></tr></thead>
              <tbody id="ixVarsTbody"></tbody>
            </table>
          </div>
        </div>

        <div id="ixPaneSm" class="ix-pane-fill" style="display:none;">
          <div class="ix-toolbar">
            <div class="ix-toolbar-left" style="display:flex;align-items:center;gap:6px;">
              <span style="font-size:12px;">默认状态</span>
              <input type="text" class="ctrl-input mono" id="ixSmCurState" style="width:140px;" value="${escH(this.dashboard.config.stateMachine?.currentState || "normal")}" />
            </div>
            <button type="button" class="btn btn-xs btn-primary" id="btnIxAddSmState">＋ 新增状态</button>
          </div>
          <div class="ix-table-fill">
            <table class="data-table">
              <thead><tr><th style="width:120px;">状态 ID</th><th style="width:120px;">状态名称</th><th>联锁规则 (JSON 数组：widgetId / disabled / visible)</th><th style="width:54px;">操作</th></tr></thead>
              <tbody id="ixSmTbody"></tbody>
            </table>
          </div>
        </div>

        <div id="ixPaneActions" class="ix-pane-fill" style="display:none;">
          <div class="ix-toolbar">
            <span class="ix-toolbar-left"></span>
            <button type="button" class="btn btn-xs btn-primary" id="btnIxAddAction">＋ 新增动作</button>
          </div>
          <div class="ix-table-fill">
            <table class="data-table">
              <thead><tr><th style="width:130px;">动作编码</th><th style="width:130px;">动作标题</th><th style="width:110px;">快捷键</th><th style="width:140px;">执行槽</th><th style="width:140px;">目标组件</th><th style="width:54px;">操作</th></tr></thead>
              <tbody id="ixActionsTbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    `;
    this.ctx.openModal(
      "⚡ Signal-Slot Connect 关系浏览器",
      body,
      `<button type="button" class="btn" id="ixOvClose">关闭</button><button type="button" class="btn btn-primary" id="ixOvSaveVars">保存变量</button>`,
      { xl: true }
    );

    const getCurFilter = () => document.getElementById("ixBrowserFilter")?.value || "";

    const renderConnects = (wid = "") => {
      const tb = document.getElementById("ixConnectsTbody");
      if (!tb) return;
      const rows = ixList
        .map((ix, idx) => ({ ix, idx }))
        .filter(({ ix }) => !wid || ix.sourceId === wid || ix.targetId === wid || ix.params?.logTargetId === wid);
      tb.innerHTML = rows.length
        ? rows.map(({ ix, idx }) => `<tr>
            <td>${escH(nameOf(ix.sourceId))}</td>
            <td class="mono"><b>${escH(ix.signal)}</b></td>
            <td class="mono" style="font-size:11px;">${ix.condition?.op ? `${escH(ix.condition.op)} ${escH(ix.condition.right)}` : "—"}</td>
            <td title="${escH(ix.slot)}">${escH(slotLabelOf(ix.slot))}</td>
            <td>${escH(nameOf(ix.targetId))}</td>
            <td class="mono" style="font-size:11px;max-width:180px;overflow:hidden;text-overflow:ellipsis;" title="${escH(paramDigest(ix))}">${escH(paramDigest(ix))}</td>
            <td>
              <span class="row-actions">
                <button type="button" class="btn btn-xs btn-ghost" data-ov-test="${idx}" title="模拟触发此信号-槽测试">▶</button>
                <button type="button" class="btn btn-xs btn-ghost" data-ov-focus="${escH(ix.sourceId)}" title="画布定位">定位</button>
                <button type="button" class="btn btn-xs btn-ghost" data-ov-edit="${idx}">改</button>
                <button type="button" class="btn btn-xs btn-ghost" data-ov-del="${escH(ix.id)}" style="color:var(--danger);">删</button>
              </span>
            </td>
          </tr>`).join("")
        : '<tr><td colspan="7" class="empty-cell">—</td></tr>';

      tb.querySelectorAll("[data-ov-test]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const rule = ixList[Number(btn.dataset.ovTest)];
          if (!rule) return;
          this.ctx.closeModal();
          this.multiSelected.clear();
          if (rule.sourceId) this.multiSelected.add(rule.sourceId);
          if (rule.targetId) this.multiSelected.add(rule.targetId);
          this.selectedId = rule.sourceId || rule.targetId || null;
          this._syncSelectionVisuals();
          if (this._testRuntime?.emit) {
            this._testRuntime.emit(rule.sourceId, rule.signal, { value: rule.params?.value ?? "test", label: "模拟触发" });
            showToast(`已模拟触发「${nameOf(rule.sourceId)}.${rule.signal} → ${nameOf(rule.targetId)}」`, "ok");
          } else {
            showToast(`已高亮联动链「${nameOf(rule.sourceId)} → ${nameOf(rule.targetId)}」（按 Ctrl+R 进入试跑可实时执行）`, "info");
          }
        });
      });
      tb.querySelectorAll("[data-ov-focus]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.selectedId = btn.dataset.ovFocus;
          this.ctx.closeModal();
          this.renderCanvas();
          this.renderLayers();
          this.renderInspector();
        });
      });
      tb.querySelectorAll("[data-ov-edit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const i = Number(btn.dataset.ovEdit);
          const rule = ixList[i];
          const sw = this.widgets.find((x) => x.id === rule?.sourceId);
          if (sw) this.openAddInteractionModal(sw, i, "", "", { onDone: () => this.openInteractionsOverviewModal(getCurFilter()) });
        });
      });
      tb.querySelectorAll("[data-ov-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.snapshot("删除联动规则");
          this.dashboard.config.interactions = ixList.filter((r) => r.id !== btn.dataset.ovDel);
          this.openInteractionsOverviewModal(getCurFilter());
          if (this.wireViewMode) this.renderCanvas();
        });
      });
    };

    const renderSignals = (wid = "") => {
      const tb = document.getElementById("ixSignalsTbody");
      if (!tb) return;
      const ws = (this.widgets || []).filter((w) => !wid || w.id === wid);
      tb.innerHTML = ws.length
        ? ws.map((w) => {
            const sigs = WIDGET_SIGNALS[w.type] || WIDGET_SIGNALS._chart;
            const outList = ixList.filter((r) => r.sourceId === w.id);
            const inCnt = ixList.filter((r) => r.targetId === w.id || r.params?.logTargetId === w.id).length;
            const chips = sigs.map((s) => {
              const cnt = outList.filter((r) => r.signal === s.id).length;
              return `<button type="button" class="ix-sig-chip ${cnt ? "is-bound" : ""}" data-ov-sig-add="${escH(w.id)}:${escH(s.id)}" title="${escH(s.label)}">${escH(s.id)}${cnt ? ` (${cnt})` : ""}</button>`;
            }).join(" ");
            return `<tr>
              <td style="font-weight:600;">${escH(this._displayWidgetTitle(w))} <span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">(${escH(w.id)})</span></td>
              <td class="mono">${escH(w.type)}</td>
              <td><div style="display:flex;flex-wrap:wrap;gap:4px;">${chips}</div></td>
              <td class="num mono">${outList.length} / ${inCnt}</td>
              <td><button type="button" class="btn btn-xs btn-primary" data-ov-new-ix="${escH(w.id)}">+ 连线</button></td>
            </tr>`;
          }).join("")
        : '<tr><td colspan="5" class="empty-cell">—</td></tr>';

      tb.querySelectorAll("[data-ov-sig-add]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const [wId, sigId] = btn.dataset.ovSigAdd.split(":");
          const sw = this.widgets.find((x) => x.id === wId);
          if (sw) this.openAddInteractionModal(sw, null, sigId, "", { onDone: () => this.openInteractionsOverviewModal(getCurFilter()) });
        });
      });
      tb.querySelectorAll("[data-ov-new-ix]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sw = this.widgets.find((x) => x.id === btn.dataset.ovNewIx);
          if (sw) this.openAddInteractionModal(sw, null, "", "", { onDone: () => this.openInteractionsOverviewModal(getCurFilter()) });
        });
      });
    };

    const renderVars = () => {
      const tb = document.getElementById("ixVarsTbody");
      if (!tb) return;
      tb.innerHTML = varRows.length
        ? varRows.map((row, idx) => {
            const fullKey = row.scope === "global" ? `global.${row.key}` : row.key;
            const binders = row.key ? allEntries.filter(({ widget }) => widget.style?.bindVar === row.key || widget.style?.bindVar === fullKey).map(({ widget }) => `绑:${this._displayWidgetTitle(widget)}`) : [];
            const writers = row.key ? ixList.filter((r) => r.slot === "set_var" && (r.params?.varName === row.key || r.params?.varName === fullKey)).map((r) => `写:${nameOf(r.sourceId)}`) : [];
            const watchers = row.key ? ixList.filter((r) => r.sourceId === "__var__" && (!r.params?.watchVar || r.params.watchVar === row.key || r.params.watchVar === fullKey)).map((r) => `听:${slotLabelOf(r.slot)}`) : [];
            const readers = row.key ? allEntries.filter(({ widget }) => JSON.stringify(widget.style || {}).includes(`vars.${row.key}`) || JSON.stringify(widget.style || {}).includes(`global.${row.key}`)).map(({ widget }) => `读:${this._displayWidgetTitle(widget)}`) : [];
            const refs = [...new Set([...binders, ...writers, ...watchers, ...readers])];
            return `<tr>
              <td class="ix-cell-td"><input class="ix-cell-input mono" data-vr-key="${idx}" value="${escH(row.key)}" placeholder="var_name" /></td>
              <td class="ix-cell-td">
                <select class="ix-cell-input" data-vr-type="${idx}">
                  <option value="string" ${row.type === "string" ? "selected" : ""}>文本</option>
                  <option value="number" ${row.type === "number" ? "selected" : ""}>数值</option>
                  <option value="boolean" ${row.type === "boolean" ? "selected" : ""}>布尔</option>
                  <option value="json" ${row.type === "json" ? "selected" : ""}>JSON</option>
                </select>
              </td>
              <td class="ix-cell-td">
                <select class="ix-cell-input" data-vr-scope="${idx}">
                  <option value="screen" ${row.scope !== "global" ? "selected" : ""}>本屏跨页</option>
                  <option value="global" ${row.scope === "global" ? "selected" : ""}>🌐 全局跨屏</option>
                </select>
              </td>
              <td class="ix-cell-td"><input class="ix-cell-input mono" data-vr-val="${idx}" value="${escH(row.val)}" placeholder="初始值" /></td>
              <td style="font-size:11px;">${escH(refs.slice(0, 4).join(" · ") || "—")}</td>
              <td><button type="button" class="btn btn-xs btn-ghost" data-vr-del="${idx}" style="color:var(--danger);">删</button></td>
            </tr>`;
          }).join("")
        : '<tr><td colspan="6" class="empty-cell">—</td></tr>';

      tb.querySelectorAll("[data-vr-key]").forEach((inp) => {
        inp.addEventListener("input", () => { varRows[Number(inp.dataset.vrKey)].key = inp.value; });
      });
      tb.querySelectorAll("[data-vr-type]").forEach((sel) => {
        sel.addEventListener("change", () => { varRows[Number(sel.dataset.vrType)].type = sel.value; });
      });
      tb.querySelectorAll("[data-vr-scope]").forEach((sel) => {
        sel.addEventListener("change", () => {
          const r = varRows[Number(sel.dataset.vrScope)];
          r.scope = sel.value;
          r.persist = sel.value === "global";
        });
      });
      tb.querySelectorAll("[data-vr-val]").forEach((inp) => {
        inp.addEventListener("input", () => { varRows[Number(inp.dataset.vrVal)].val = inp.value; });
      });
      tb.querySelectorAll("[data-vr-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          varRows.splice(Number(btn.dataset.vrDel), 1);
          renderVars();
        });
      });
    };

    const filterSel = document.getElementById("ixBrowserFilter");
    renderConnects(filterWidgetId);
    renderSignals(filterWidgetId);
    renderVars();
    filterSel?.addEventListener("change", () => {
      renderConnects(filterSel.value);
      renderSignals(filterSel.value);
    });

    document.getElementById("btnIxAddVarRow")?.addEventListener("click", () => {
      varRows.push({ key: `var_${varRows.length + 1}`, type: "string", scope: "screen", persist: false, val: "" });
      renderVars();
    });
    document.getElementById("btnIxAddVarWatch")?.addEventListener("click", () => {
      this.openAddInteractionModal({ id: "__var__", type: "__var__", title: "内存变量变更" }, null, "onVarChange", "", {
        onDone: () => this.openInteractionsOverviewModal(getCurFilter()),
      });
    });
    document.getElementById("btnIxBrowserNew")?.addEventListener("click", () => {
      const sw = this.widgets.find((x) => x.id === (getCurFilter() || this.selectedId)) || this.widgets[0];
      if (!sw) { showToast("画布暂无组件", "warn"); return; }
      this.openAddInteractionModal(sw, null, "", "", { onDone: () => this.openInteractionsOverviewModal(getCurFilter()) });
    });

    const smStates = JSON.parse(JSON.stringify(this.dashboard.config.stateMachine?.states || []));
    const actRows = JSON.parse(JSON.stringify(this.dashboard.config.actions || []));
    const renderSm = () => {
      const tb = document.getElementById("ixSmTbody");
      if (!tb) return;
      tb.innerHTML = smStates.length
        ? smStates.map((stItem, i) => `<tr>
            <td style="padding:0;"><input type="text" class="ctrl-input mono" style="border:0;border-radius:0;width:100%;" data-sm-id="${i}" value="${escH(stItem.id || "")}" /></td>
            <td style="padding:0;"><input type="text" class="ctrl-input" style="border:0;border-radius:0;width:100%;" data-sm-lbl="${i}" value="${escH(stItem.label || "")}" /></td>
            <td style="padding:0;"><input type="text" class="ctrl-input mono" style="border:0;border-radius:0;width:100%;" data-sm-rules="${i}" value="${escH(JSON.stringify(stItem.rules || []))}" /></td>
            <td><button type="button" class="btn btn-xs btn-danger" data-sm-del="${i}">删</button></td>
          </tr>`).join("")
        : `<tr><td colspan="4" class="empty-cell">—</td></tr>`;
      tb.querySelectorAll("[data-sm-id]").forEach((el) => el.addEventListener("input", () => { smStates[Number(el.dataset.smId)].id = el.value.trim(); }));
      tb.querySelectorAll("[data-sm-lbl]").forEach((el) => el.addEventListener("input", () => { smStates[Number(el.dataset.smLbl)].label = el.value.trim(); }));
      tb.querySelectorAll("[data-sm-rules]").forEach((el) => el.addEventListener("change", () => {
        try { smStates[Number(el.dataset.smRules)].rules = JSON.parse(el.value || "[]"); } catch { showToast("规则须为合法 JSON 数组", "warn"); }
      }));
      tb.querySelectorAll("[data-sm-del]").forEach((el) => el.addEventListener("click", () => { smStates.splice(Number(el.dataset.smDel), 1); renderSm(); }));
    };
    const renderActions = () => {
      const tb = document.getElementById("ixActionsTbody");
      if (!tb) return;
      tb.innerHTML = actRows.length
        ? actRows.map((a, i) => `<tr>
            <td style="padding:0;"><input type="text" class="ctrl-input mono" style="border:0;border-radius:0;width:100%;" data-act-code="${i}" value="${escH(a.code || "")}" /></td>
            <td style="padding:0;"><input type="text" class="ctrl-input" style="border:0;border-radius:0;width:100%;" data-act-lbl="${i}" value="${escH(a.label || "")}" /></td>
            <td style="padding:0;"><input type="text" class="ctrl-input mono" style="border:0;border-radius:0;width:100%;" data-act-key="${i}" value="${escH(a.shortcut || "")}" placeholder="如 F5 / Ctrl+S" /></td>
            <td style="padding:0;"><select class="ctrl-select" style="border:0;border-radius:0;width:100%;" data-act-slot="${i}">${SLOT_ACTIONS.map((sa) => `<option value="${sa.id}" ${a.slot === sa.id ? "selected" : ""}>${sa.label}</option>`).join("")}</select></td>
            <td style="padding:0;"><select class="ctrl-select" style="border:0;border-radius:0;width:100%;" data-act-tgt="${i}"><option value="">—</option>${(this.widgets || []).map((w) => `<option value="${escH(w.id)}" ${a.targetId === w.id ? "selected" : ""}>${escH(this._widgetOptionLabel(w))}</option>`).join("")}</select></td>
            <td><button type="button" class="btn btn-xs btn-danger" data-act-del="${i}">删</button></td>
          </tr>`).join("")
        : `<tr><td colspan="6" class="empty-cell">—</td></tr>`;
      tb.querySelectorAll("[data-act-code]").forEach((el) => el.addEventListener("input", () => { actRows[Number(el.dataset.actCode)].code = el.value.trim(); }));
      tb.querySelectorAll("[data-act-lbl]").forEach((el) => el.addEventListener("input", () => { actRows[Number(el.dataset.actLbl)].label = el.value.trim(); }));
      tb.querySelectorAll("[data-act-key]").forEach((el) => el.addEventListener("input", () => { actRows[Number(el.dataset.actKey)].shortcut = el.value.trim(); }));
      tb.querySelectorAll("[data-act-slot]").forEach((el) => el.addEventListener("change", () => { actRows[Number(el.dataset.actSlot)].slot = el.value; }));
      tb.querySelectorAll("[data-act-tgt]").forEach((el) => el.addEventListener("change", () => { actRows[Number(el.dataset.actTgt)].targetId = el.value; }));
      tb.querySelectorAll("[data-act-del]").forEach((el) => el.addEventListener("click", () => { actRows.splice(Number(el.dataset.actDel), 1); renderActions(); }));
    };
    renderSm();
    renderActions();
    document.getElementById("btnIxAddSmState")?.addEventListener("click", () => {
      smStates.push({ id: `state_${smStates.length + 1}`, label: `状态${smStates.length + 1}`, rules: [] });
      renderSm();
    });
    document.getElementById("btnIxAddAction")?.addEventListener("click", () => {
      actRows.push({ code: `act_${actRows.length + 1}`, label: `动作${actRows.length + 1}`, shortcut: "", slot: "refresh_widget", targetId: "", params: {} });
      renderActions();
    });
    document.getElementById("ixOvSaveVars")?.addEventListener("click", () => {
      this.dashboard.config.stateMachine = {
        currentState: document.getElementById("ixSmCurState")?.value?.trim() || (smStates[0]?.id || "normal"),
        states: smStates.filter((s) => s.id),
      };
      this.dashboard.config.actions = actRows.filter((a) => a.code);
    }, true);

    document.querySelectorAll("#ixBrowserTabs [data-ixb-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.ixbTab;
        document.querySelectorAll("#ixBrowserTabs [data-ixb-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        document.getElementById("ixPaneConnects").style.display = tab === "connects" ? "" : "none";
        document.getElementById("ixPaneSignals").style.display = tab === "signals" ? "" : "none";
        document.getElementById("ixPaneVars").style.display = tab === "vars" ? "" : "none";
        document.getElementById("ixPaneSm").style.display = tab === "sm" ? "" : "none";
        document.getElementById("ixPaneActions").style.display = tab === "actions" ? "" : "none";
      });
    });

    document.getElementById("btnIxAiGen")?.addEventListener("click", async () => {
      const prompt = document.getElementById("ixAiPrompt")?.value?.trim() || "";
      if (!prompt) { showToast("请输入联动需求", "warn"); return; }
      const btn = document.getElementById("btnIxAiGen");
      if (btn) btn.disabled = true;
      try {
        const res = await api.aiGenInteractions({
          prompt,
          widgets: (this.widgets || []).map((w) => ({ id: w.id, type: w.type, title: this._displayWidgetTitle(w) })),
          vars: this.dashboard?.config?.vars || {},
        });
        const newRules = Array.isArray(res.interactions) ? res.interactions : [];
        if (!newRules.length) {
          showToast("未匹配到可生成的联动规则", "warn");
          return;
        }
        this.snapshot("AI 生成联动");
        this.dashboard.config.interactions = [...ixList, ...newRules];
        showToast(res.explanation || `已生成 ${newRules.length} 条联动`, "ok");
        this.openInteractionsOverviewModal(getCurFilter());
        if (this.wireViewMode) this.renderCanvas();
      } catch (err) {
        showToast(`AI 生成失败: ${err.message}`, "danger");
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById("btnIxHealthAudit")?.addEventListener("click", () => this.openInteractionsAuditModal());
    document.getElementById("btnIxToggleWireFromModal")?.addEventListener("click", () => {
      this.wireViewMode = !this.wireViewMode;
      document.getElementById("btnBiWireView")?.classList.toggle("btn-primary", this.wireViewMode);
      this.ctx.closeModal();
      this.renderCanvas();
    });
    document.getElementById("ixOvClose")?.addEventListener("click", this.ctx.closeModal);
    document.getElementById("ixOvSaveVars")?.addEventListener("click", () => {
      const nextVars = {};
      const nextSchema = [];
      varRows.forEach((r) => {
        const k = String(r.key || "").trim();
        if (!k) return;
        const raw = String(r.val ?? "");
        let parsed = raw;
        if (r.type === "boolean") parsed = raw === "true" || raw === "1";
        else if (r.type === "number") parsed = raw === "" ? 0 : (Number.isFinite(Number(raw)) ? Number(raw) : 0);
        else if (r.type === "json") {
          try { parsed = JSON.parse(raw || "null"); } catch { parsed = raw; }
        } else if (raw === "true") parsed = true;
        else if (raw === "false") parsed = false;
        else if (raw !== "" && !Number.isNaN(Number(raw)) && /^-?\d+(\.\d+)?$/.test(raw.trim())) parsed = Number(raw);
        if (r.scope !== "global") nextVars[k] = parsed;
        nextSchema.push({
          name: k,
          type: r.type || "string",
          scope: r.scope === "global" ? "global" : "screen",
          defaultValue: parsed,
          persist: r.scope === "global",
        });
      });
      this.snapshot("更新自定义内存变量");
      this.dashboard.config.vars = nextVars;
      this.dashboard.config.varSchema = nextSchema;
      showToast(`已保存 ${nextSchema.length} 项内存变量定义`, "ok");
      this.ctx.closeModal();
      this.renderCanvas();
    });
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
    // 保存前主动提交当前聚焦在属性栏/弹窗中的输入框修改，防止未失焦键入漏存
    const actEl = document.activeElement;
    if (actEl && (actEl.tagName === "INPUT" || actEl.tagName === "TEXTAREA" || actEl.tagName === "SELECT")) {
      const inInspector = actEl.closest?.("#biPropInspector, .modal-backdrop");
      if (inInspector) {
        try {
          actEl.dispatchEvent(new Event("change", { bubbles: true }));
          actEl.blur();
        } catch { /* ignore */ }
      }
    }
    try {
      const updated = await api.updateDashboard(this.dashboard.id, {
        name: this.dashboard.name,
        code: this.dashboard.code,
        category: this.dashboard.category || "screen",
        description: this.dashboard.description || "",
        config: this.dashboard.config,
      });
      const curCfg = this.dashboard.config;
      this.dashboard = { ...updated, config: curCfg };
      this._normalizePagesAndWidgets();
      this._captureSavedSnapshot();
      showToast(t("msg.saved"), "ok");
      await this.ctx.onSaved();
      return true;
    } catch (err) {
      showToast(err.message, "danger");
      return false;
    }
  }

  /** 共享生成 Qt 控件/容器专属属性表单 HTML（供双击一站式弹窗与右栏同源使用） */
  _buildCtrlSpecHtml(w, pfx = "biMdl") {
    const st = w.style || {};
    const dc = w.dataConfig || {};
    const escA = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    if (w.type === "ctrl_label" || w.type === "ctrl_lcd") {
      return `
        <div class="bi-mdl-subhead">${w.type === "ctrl_lcd" ? "QLCDNumber 数码管属性" : "QLabel 实时值源"}</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>值源模式</label>
          <select class="ctrl-select" id="${pfx}LblMode">
            <option value="signal" ${(st.valueMode || "signal") === "signal" ? "selected" : ""}>信号传值 (Signal)</option>
            <option value="db" ${st.valueMode === "db" ? "selected" : ""}>数据库实时值 (DB)</option>
            <option value="expr" ${st.valueMode === "expr" ? "selected" : ""}>多变量表达式 (Expr)</option>
          </select>
          <label>默认/模板</label>
          <input class="ctrl-input mono" id="${pfx}LblTpl" value="${escA(st.valueMode === "expr" ? (st.template || "") : (st.defaultText || ""))}" placeholder="{{vars.region}} | {{w_slider.value}}" />
          ${w.type === "ctrl_lcd" ? `
            <label>小数位/单位</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="${pfx}LcdDec" value="${st.decimals ?? 1}" min="0" max="4" />
              <input class="ctrl-input" id="${pfx}LcdUnit" value="${escA(st.unit || "")}" placeholder="MW / kV" />
            </div>
          ` : ""}
        </div>`;
    }
    if (w.type === "ctrl_select" || w.type === "ctrl_radio") {
      const optStr = (Array.isArray(st.options) ? st.options : []).map((o) => (typeof o === "object" ? `${o.label || o.value}:${o.value}` : String(o))).join(",");
      return `
        <div class="bi-mdl-subhead">选项与默认值</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>选项清单</label>
          <input class="ctrl-input" id="${pfx}CtrlOpts" value="${escA(optStr)}" placeholder="华东,华南 或 标签:值,..." />
          <label>默认值</label>
          <input class="ctrl-input" id="${pfx}CtrlDef" value="${escA(st.defaultValue ?? "")}" />
          ${w.type === "ctrl_select" ? `<label>多选模式</label><label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}CtrlMulti" ${st.multiple ? "checked" : ""} /> 允许多选</label>` : ""}
        </div>`;
    }
    if (w.type === "ctrl_slider" || w.type === "ctrl_spinbox") {
      return `
        <div class="bi-mdl-subhead">数值范围与步长</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>最小 / 最大</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="${pfx}NumMin" value="${st.min ?? 0}" />
            <input type="number" class="ctrl-input mono" id="${pfx}NumMax" value="${st.max ?? 100}" />
          </div>
          <label>步长 / 单位</label>
          <div class="prop-row2">
            <input type="number" step="any" class="ctrl-input mono" id="${pfx}NumStep" value="${st.step ?? 1}" />
            <input class="ctrl-input" id="${pfx}NumUnit" value="${escA(st.unit || "")}" placeholder="%" />
          </div>
          <label>默认值</label>
          <input type="number" step="any" class="ctrl-input mono" id="${pfx}CtrlDef" value="${st.defaultValue ?? 50}" />
        </div>`;
    }
    if (w.type === "ctrl_button") {
      return `
        <div class="bi-mdl-subhead">QPushButton 按钮外观</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>按钮文案</label>
          <input class="ctrl-input" id="${pfx}BtnText" value="${escA(st.text || w.title || "执行")}" />
          <label>风格变体</label>
          <select class="ctrl-select" id="${pfx}BtnVar">
            <option value="primary" ${(st.variant || "primary") === "primary" ? "selected" : ""}>主色 (Primary)</option>
            <option value="default" ${st.variant === "default" ? "selected" : ""}>默认 (Default)</option>
            <option value="warn" ${st.variant === "warn" ? "selected" : ""}>警示 (Warn)</option>
            <option value="danger" ${st.variant === "danger" ? "selected" : ""}>危险 (Danger)</option>
          </select>
        </div>`;
    }
    if (w.type === "ctrl_progress_bar") {
      return `
        <div class="bi-mdl-subhead">QProgressBar 阈值变色</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>预警 / 过载</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="${pfx}ProgWarn" value="${st.warnVal ?? 75}" />
            <input type="number" class="ctrl-input mono" id="${pfx}ProgDanger" value="${st.dangerVal ?? 90}" />
          </div>
          <label>默认 / 单位</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="${pfx}CtrlDef" value="${st.defaultValue ?? 50}" />
            <input class="ctrl-input" id="${pfx}NumUnit" value="${escA(st.unit || "%")}" />
          </div>
        </div>`;
    }
    if (w.type === "ctrl_led") {
      return `
        <div class="bi-mdl-subhead">QLed 信号灯配置</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>默认状态</label>
          <select class="ctrl-select" id="${pfx}LedSt">
            <option value="ok" ${(st.status || "ok") === "ok" ? "selected" : ""}>正常 (绿)</option>
            <option value="warn" ${st.status === "warn" ? "selected" : ""}>预警 (黄)</option>
            <option value="danger" ${st.status === "danger" ? "selected" : ""}>告警 (红)</option>
            <option value="info" ${st.status === "info" ? "selected" : ""}>运行 (蓝)</option>
            <option value="off" ${st.status === "off" ? "selected" : ""}>离线 (灰)</option>
          </select>
          <label>告警闪烁</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}LedBlink" ${st.blink ? "checked" : ""} /> 启用闪烁</label>
        </div>`;
    }
    if (w.type === "ctrl_timer") {
      return `
        <div class="bi-mdl-subhead">QTimer 定时器</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>周期(秒)</label>
          <input type="number" class="ctrl-input mono" id="${pfx}TimerSec" value="${st.intervalSec ?? 5}" min="1" />
          <label>自动启动</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}TimerAuto" ${st.autoStart ? "checked" : ""} /> 进入预览自动启动</label>
        </div>`;
    }
    if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container" || w.type === "ctrl_tabs") {
      const tabSource = st.tabSource === "dataset" ? "dataset" : "manual";
      const allDs = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
      const curDsObj = allDs.find((d) => d.code === dc.datasetCode) || null;
      const dsFields = curDsObj?.fields || [];
      const curTabs = Array.isArray(st.tabs) && st.tabs.length ? st.tabs : [{ key: "tab_1", label: "页签 1" }];
      return `
        <div class="bi-mdl-subhead">
          <span>📑 页签管理</span>
          <select class="ctrl-select" id="${pfx}TabSource" style="width:120px;height:22px;">
            <option value="manual" ${tabSource === "manual" ? "selected" : ""}>人工指定</option>
            <option value="dataset" ${tabSource === "dataset" ? "selected" : ""}>数据集动态</option>
          </select>
        </div>
        ${tabSource === "dataset" ? `
          <div class="prop-grid" style="grid-template-columns:86px 1fr;">
            <label>数据来源</label>
            <select class="ctrl-select" id="${pfx}TabDsCode">
              <option value="">— 选择数据集 —</option>
              ${allDs.map((d) => `<option value="${escA(d.code)}" ${dc.datasetCode === d.code ? "selected" : ""}>${escA(d.name)} (${escA(d.code)})</option>`).join("")}
            </select>
            <label>键值 / 名称列</label>
            <div class="prop-row2">
              <select class="ctrl-select mono" id="${pfx}TabKeyFld">
                ${dsFields.length ? dsFields.map((f) => `<option value="${escA(f)}" ${(st.tabKeyField || dsFields[0]) === f ? "selected" : ""}>${escA(f)}</option>`).join("") : `<option value="${escA(st.tabKeyField || "")}">${escA(st.tabKeyField || "先选数据集")}</option>`}
              </select>
              <select class="ctrl-select mono" id="${pfx}TabLblFld">
                ${dsFields.length ? dsFields.map((f) => `<option value="${escA(f)}" ${(st.tabLabelField || st.tabKeyField || dsFields[0]) === f ? "selected" : ""}>${escA(f)}</option>`).join("") : `<option value="${escA(st.tabLabelField || "")}">${escA(st.tabLabelField || "同键值列")}</option>`}
              </select>
            </div>
          </div>
          <div style="margin-top:6px;"><button type="button" class="btn btn-xs" id="${pfx}ImportDsTabs">📥 从数据集导入为人工页签</button></div>
        ` : `
          <div id="${pfx}TabRows" style="display:flex;flex-direction:column;gap:4px;margin-bottom:6px;">
            ${curTabs.map((tb, idx) => `
              <div style="display:flex;gap:4px;align-items:center;" data-mtab-row="${idx}">
                <input class="ctrl-input" data-mtab-lbl value="${escA(tb.label || tb.key)}" placeholder="页签名称" style="flex:1;min-width:0;" />
                <input class="ctrl-input mono" data-mtab-key value="${escA(tb.key)}" placeholder="key" style="width:92px;" />
                <button type="button" class="btn btn-xs btn-ghost" data-mtab-del ${curTabs.length <= 1 ? "disabled" : ""} style="color:var(--danger);" title="删除页签">✕</button>
              </div>`).join("")}
          </div>
          <button type="button" class="btn btn-xs btn-primary" id="${pfx}AddManualTab">＋ 添加页签</button>
        `}`;
    }
    if (w.type === "ctrl_layout_box") {
      return `
        <div class="bi-mdl-subhead">弹性布局容器属性</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>排布方向</label>
          <select class="ctrl-select" id="${pfx}LayoutDir">
            <option value="row" ${(st.direction || "row") === "row" ? "selected" : ""}>水平行 (ROW)</option>
            <option value="column" ${st.direction === "column" ? "selected" : ""}>垂直列 (COLUMN)</option>
            <option value="grid" ${st.direction === "grid" ? "selected" : ""}>自动网格 (GRID)</option>
          </select>
          <label>列数 / 间距</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="${pfx}LayoutCols" value="${st.columns ?? 2}" min="1" max="6" />
            <input type="number" class="ctrl-input mono" id="${pfx}LayoutGap" value="${st.gap ?? 8}" min="0" max="40" />
          </div>
        </div>`;
    }
    if (w.type === "ctrl_splitter") {
      return `
        <div class="bi-mdl-subhead">QSplitter 分割容器属性</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>分割方向</label>
          <select class="ctrl-select" id="${pfx}SplitOri">
            <option value="horizontal" ${(st.orientation || "horizontal") === "horizontal" ? "selected" : ""}>左右分割</option>
            <option value="vertical" ${st.orientation === "vertical" ? "selected" : ""}>上下分割</option>
          </select>
          <label>首区占比(%)</label>
          <input type="number" class="ctrl-input mono" id="${pfx}SplitRatio" value="${st.splitRatio ?? 42}" min="15" max="85" />
        </div>`;
    }
    if (w.type === "ctrl_input" || w.type === "ctrl_textarea") {
      return `
        <div class="bi-mdl-subhead">${w.type === "ctrl_textarea" ? "QTextEdit 多行文本" : "QLineEdit 单行输入"}</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>标签 / 占位符</label>
          <div class="prop-row2">
            <input class="ctrl-input" id="${pfx}CtrlLbl" value="${escA(st.label || "")}" placeholder="标签" />
            <input class="ctrl-input" id="${pfx}CtrlPh" value="${escA(st.placeholder || "")}" placeholder="占位符" />
          </div>
          <label>默认值</label>
          <input class="ctrl-input" id="${pfx}CtrlDef" value="${escA(st.defaultValue ?? "")}" />
        </div>`;
    }
    if (w.type === "ctrl_date" || w.type === "ctrl_time") {
      return `
        <div class="bi-mdl-subhead">${w.type === "ctrl_date" ? "日期选择器" : "时刻选择器"}</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>标签</label>
          <input class="ctrl-input" id="${pfx}CtrlLbl" value="${escA(st.label || "")}" />
          <label>默认值</label>
          <input class="ctrl-input mono" id="${pfx}CtrlDef" value="${escA(st.defaultValue || "")}" placeholder="${w.type === "ctrl_date" ? "2026-12-02" : "09:30:00"}" />
        </div>`;
    }
    if (w.type === "ctrl_checkbox" || w.type === "ctrl_switch") {
      return `
        <div class="bi-mdl-subhead">${w.type === "ctrl_switch" ? "QSwitch 拨动开关" : "QCheckBox 复选框"}</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>显示标签</label>
          <input class="ctrl-input" id="${pfx}CtrlLbl" value="${escA(st.label || w.title || "")}" />
          <label>默认开启</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}CtrlDefChk" ${st.defaultValue !== false ? "checked" : ""} /> 默认开启</label>
        </div>`;
    }
    if (w.type === "ctrl_group_box") {
      return `
        <div class="bi-mdl-subhead">QGroupBox 分组框</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>允许折叠</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}GrpCollapse" ${st.collapsible ? "checked" : ""} /> 显示折叠按钮</label>
        </div>`;
    }
    if (w.type === "ctrl_dialog") {
      return `
        <div class="bi-mdl-subhead">QDialog 页面内弹窗</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>底部按钮栏</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}DlgFooter" ${st.showFooter !== false ? "checked" : ""} /> 显示确认/取消页脚</label>
          <label>确认按钮</label>
          <input class="ctrl-input" id="${pfx}DlgOkText" value="${escA(st.okText ?? "确认")}" />
          <label>取消按钮</label>
          <input class="ctrl-input" id="${pfx}DlgCancelText" value="${escA(st.cancelText ?? "取消")}" />
          <label>高危样式</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}DlgOkDanger" ${st.okDanger ? "checked" : ""} /> 确认按钮标红且默认聚焦取消</label>
          <label>遮罩关闭</label>
          <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="${pfx}DlgMaskClose" ${st.closeOnMask !== false ? "checked" : ""} /> 点击遮罩触发取消关闭</label>
          <label>附加按钮</label>
          <textarea class="ctrl-textarea mono" id="${pfx}DlgExtraBtns" rows="2" style="font-size:11px;" placeholder='[{"key":"draft","label":"暂存草稿"}]'>${escA(JSON.stringify(Array.isArray(st.extraButtons) ? st.extraButtons : []))}</textarea>
        </div>`;
    }
    if (w.type === "ctrl_date_range") {
      return `
        <div class="bi-mdl-subhead">快捷时间范围</div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>默认档位</label>
          <select class="ctrl-select" id="${pfx}DrPreset">
            <option value="1h" ${st.defaultPreset === "1h" ? "selected" : ""}>近1小时</option>
            <option value="today" ${(st.defaultPreset || "today") === "today" ? "selected" : ""}>今日</option>
            <option value="7d" ${st.defaultPreset === "7d" ? "selected" : ""}>近7日</option>
            <option value="month" ${st.defaultPreset === "month" ? "selected" : ""}>本月</option>
          </select>
        </div>`;
    }
    if (w.type === "ctrl_tree") {
      return `
        <div class="bi-mdl-subhead" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span>多级列表节点定义 (JSON)</span>
          <span style="display:inline-flex;gap:4px;">
            <button type="button" class="btn btn-xs" id="${pfx}TreeSampleBtn">填入3级示例</button>
            <button type="button" class="btn btn-xs" id="${pfx}TreeValidBtn">校验格式</button>
          </span>
        </div>
        <textarea class="ctrl-textarea mono" id="${pfx}TreeJson" rows="6" style="font-size:11px;width:100%;">${escA(JSON.stringify(st.nodes || [], null, 2))}</textarea>`;
    }
    return "";
  }

  /** 从弹窗 DOM 读取 Qt 控件/容器专属属性并写回 w */
  _readCtrlSpecFromDom(w, rootEl, pfx = "biMdl") {
    if (!rootEl) return;
    const st = (w.style = w.style || {});
    const dc = (w.dataConfig = w.dataConfig || {});
    const q = (id) => rootEl.querySelector(`#${pfx}${id}`);
    if (w.type === "ctrl_label" || w.type === "ctrl_lcd") {
      if (q("LblMode")) st.valueMode = q("LblMode").value;
      if (q("LblTpl")) {
        if (st.valueMode === "expr") st.template = q("LblTpl").value;
        else st.defaultText = q("LblTpl").value;
      }
      if (q("LcdDec")) st.decimals = Number(q("LcdDec").value) || 0;
      if (q("LcdUnit")) st.unit = q("LcdUnit").value.trim();
    } else if (w.type === "ctrl_select" || w.type === "ctrl_radio") {
      if (q("CtrlOpts")) {
        st.options = q("CtrlOpts").value.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
          if (s.includes(":")) { const [l, v] = s.split(":"); return { label: l.trim(), value: v.trim() }; }
          return s;
        });
      }
      if (q("CtrlDef")) st.defaultValue = q("CtrlDef").value;
      if (q("CtrlMulti")) st.multiple = q("CtrlMulti").checked;
    } else if (w.type === "ctrl_slider" || w.type === "ctrl_spinbox") {
      if (q("NumMin")) st.min = Number(q("NumMin").value);
      if (q("NumMax")) st.max = Number(q("NumMax").value);
      if (q("NumStep")) st.step = Number(q("NumStep").value) || 1;
      if (q("NumUnit")) st.unit = q("NumUnit").value.trim();
      if (q("CtrlDef")) st.defaultValue = Number(q("CtrlDef").value);
    } else if (w.type === "ctrl_button") {
      if (q("BtnText")) st.text = q("BtnText").value;
      if (q("BtnVar")) st.variant = q("BtnVar").value;
    } else if (w.type === "ctrl_progress_bar") {
      if (q("ProgWarn")) st.warnVal = Number(q("ProgWarn").value);
      if (q("ProgDanger")) st.dangerVal = Number(q("ProgDanger").value);
      if (q("CtrlDef")) st.defaultValue = Number(q("CtrlDef").value);
      if (q("NumUnit")) st.unit = q("NumUnit").value.trim();
    } else if (w.type === "ctrl_led") {
      if (q("LedSt")) st.status = q("LedSt").value;
      if (q("LedBlink")) st.blink = q("LedBlink").checked;
    } else if (w.type === "ctrl_timer") {
      if (q("TimerSec")) st.intervalSec = Math.max(1, Number(q("TimerSec").value) || 5);
      if (q("TimerAuto")) st.autoStart = q("TimerAuto").checked;
    } else if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container" || w.type === "ctrl_tabs") {
      if (q("TabSource")) st.tabSource = q("TabSource").value === "dataset" ? "dataset" : "manual";
      if (st.tabSource === "dataset") {
        if (q("TabDsCode")) dc.datasetCode = q("TabDsCode").value;
        if (q("TabKeyFld")) st.tabKeyField = q("TabKeyFld").value;
        if (q("TabLblFld")) st.tabLabelField = q("TabLblFld").value;
      } else {
        const rows = [...rootEl.querySelectorAll(`#${pfx}TabRows [data-mtab-row]`)];
        if (rows.length) {
          const nextTabs = rows.map((row, i) => {
            const lbl = row.querySelector("[data-mtab-lbl]")?.value?.trim() || `页签 ${i + 1}`;
            const key = row.querySelector("[data-mtab-key]")?.value?.trim() || `tab_${i + 1}`;
            return { key, label: lbl };
          });
          st.tabs = nextTabs;
          if (!nextTabs.some((tb) => tb.key === st.activeTab)) st.activeTab = nextTabs[0].key;
        }
      }
    } else if (w.type === "ctrl_layout_box") {
      if (q("LayoutDir")) st.direction = q("LayoutDir").value;
      if (q("LayoutCols")) st.columns = Math.max(1, Number(q("LayoutCols").value) || 2);
      if (q("LayoutGap")) st.gap = Math.max(0, Number(q("LayoutGap").value) || 0);
    } else if (w.type === "ctrl_splitter") {
      if (q("SplitOri")) st.orientation = q("SplitOri").value;
      if (q("SplitRatio")) st.splitRatio = Math.max(15, Math.min(85, Number(q("SplitRatio").value) || 42));
    } else if (w.type === "ctrl_input" || w.type === "ctrl_textarea") {
      if (q("CtrlLbl")) st.label = q("CtrlLbl").value;
      if (q("CtrlPh")) st.placeholder = q("CtrlPh").value;
      if (q("CtrlDef")) st.defaultValue = q("CtrlDef").value;
    } else if (w.type === "ctrl_date" || w.type === "ctrl_time") {
      if (q("CtrlLbl")) st.label = q("CtrlLbl").value;
      if (q("CtrlDef")) st.defaultValue = q("CtrlDef").value;
    } else if (w.type === "ctrl_checkbox" || w.type === "ctrl_switch") {
      if (q("CtrlLbl")) st.label = q("CtrlLbl").value;
      if (q("CtrlDefChk")) st.defaultValue = q("CtrlDefChk").checked;
    } else if (w.type === "ctrl_group_box") {
      if (q("GrpCollapse")) st.collapsible = q("GrpCollapse").checked;
    } else if (w.type === "ctrl_dialog") {
      if (q("DlgFooter")) st.showFooter = q("DlgFooter").checked;
      if (q("DlgOkText")) st.okText = q("DlgOkText").value;
      if (q("DlgCancelText")) st.cancelText = q("DlgCancelText").value;
      if (q("DlgOkDanger")) st.okDanger = q("DlgOkDanger").checked;
      if (q("DlgMaskClose")) st.closeOnMask = q("DlgMaskClose").checked;
      if (q("DlgExtraBtns")) {
        try {
          const arr = JSON.parse(q("DlgExtraBtns").value || "[]");
          if (Array.isArray(arr)) st.extraButtons = arr;
        } catch { showToast("附加按钮 JSON 格式有误，已保留原配置", "warn"); }
      }
    } else if (w.type === "ctrl_date_range") {
      if (q("DrPreset")) st.defaultPreset = q("DrPreset").value;
    } else if (w.type === "ctrl_tree") {
      if (q("TreeJson")) {
        try {
          const arr = JSON.parse(q("TreeJson").value || "[]");
          if (Array.isArray(arr)) st.nodes = arr;
        } catch { showToast("树节点 JSON 格式有误，已保留原配置", "warn"); }
      }
    }
  }

  /** 双击大屏任意组件：弹出「基础与布局 + 数据与回写 + 交互与联动 + 策略与预警」4页签一站式配置中心（100% 涵盖右栏全部属性） */
  _openWidgetDataModal(w, initialTab = "props") {
    if (!w || !this.ctx.openModal) return;
    const esc = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const datasets = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const reports = this.ctx.getReports ? this.ctx.getReports() : [];
    const activeScene = this.ctx.getActiveScene ? this.ctx.getActiveScene() : "";
    const canvasCfg = this.dashboard?.config?.canvas || {};
    const dc = w.dataConfig || {};
    const st = w.style || {};
    const ec = w.editConfig || {};
    const isDeco = ["title", "textbox", "text", "clock", "marquee", "countdown", "video", "image", "iframe", "decoration", "page_nav", "viz_hls_video", "viz_mermaid", "gl_globe"].includes(w.type);
    const isCtrlWidget = String(w.type || "").startsWith("ctrl_");
    const isPureContainer = CONTAINER_WIDGET_TYPES.has(w.type);
    const showDataTab = !isDeco && !isPureContainer;
    const canConfigWriteback = ["table", "line", "bar", "kpi", "ts_curve", "ctrl_label", "ctrl_lcd", "ctrl_progress_bar"].includes(w.type);
    const containers = this.widgets.filter((x) => CONTAINER_WIDGET_TYPES.has(x.type) && x.id !== w.id && !this._isDescendantOf(x.id, w.id));
    const getParentTabOpts = (pid) => {
      const pObj = containers.find((c) => c.id === pid);
      if (!pObj) return [];
      if (pObj.type === "ctrl_splitter") return [{ key: "pane_a", label: "分区 A (左/上)" }, { key: "pane_b", label: "分区 B (右/下)" }];
      if (pObj.type === "ctrl_tab_container" || pObj.type === "ctrl_stack_container") return resolveContainerTabs(pObj, this.datasetsMap);
      return [{ key: "default", label: "默认区域" }];
    };

    const allIx = Array.isArray(this.dashboard?.config?.interactions) ? this.dashboard.config.interactions : [];
    const outIx = allIx.map((r, idx) => ({ r, idx, dir: "out" })).filter((x) => x.r.sourceId === w.id);
    const inIx = allIx.map((r, idx) => ({ r, idx, dir: "in" })).filter((x) => x.r.targetId === w.id || x.r.params?.logTargetId === w.id);
    const totalConn = outIx.length + inIx.length;
    const availSigs = WIDGET_SIGNALS[w.type] || WIDGET_SIGNALS._chart;
    const sigCnt = new Map();
    outIx.forEach(({ r }) => sigCnt.set(r.signal, (sigCnt.get(r.signal) || 0) + 1));
    const widgetNameOf = (id) => {
      const it = this.widgets.find((x) => x.id === id);
      return it ? this._displayWidgetTitle(it) : (id || "—");
    };
    const slotLabelOf = (slotId) => SLOT_ACTIONS.find((a) => a.id === slotId)?.label || slotId;
    const paramBrief = (ix) => {
      const p = ix.params || {};
      if (ix.slot === "set_var") return `${p.varName || ""}=${p.value ?? ""}`;
      if (ix.slot === "set_widget_value") return String(p.value ?? "").slice(0, 30);
      if (ix.slot === "switch_tab") return `${p.tabKey ?? ""}`;
      if (ix.slot === "exec_command") return `${p.command_code || ""} (${p.mode || "sync"})`;
      if (ix.slot === "db_mutate") return `${p.mode || "update"} ${p.table_name || ""}`;
      if (ix.slot === "call_report_py") return `报表#${p.report_id || ""}`;
      const raw = JSON.stringify(p);
      return raw === "{}" ? "—" : raw.slice(0, 32);
    };
    const ixPaneHtml = `
      <div class="ix-pane-fill">
        <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--border-subtle);">
          <label>联动触发参数</label>
          <input class="ctrl-input mono" id="biMdlLinkTrigger" value="${esc(dc.linkParam || dc.paramName || "")}" placeholder="region" />
          <label>联动目标组件</label>
          <input class="ctrl-input mono" id="biMdlLinkTargets" value="${esc(Array.isArray(dc.linkTargets) ? dc.linkTargets.join(",") : "")}" placeholder="留空全屏或填ID,逗号分隔" />
        </div>
        <div class="ix-toolbar">
          <div class="ix-toolbar-left">
            <div class="seg-group" id="biMdlConnScope">
              <button type="button" class="seg-btn active" data-conn-scope="all">全部 (${totalConn})</button>
              <button type="button" class="seg-btn" data-conn-scope="out">↗ 发出 (${outIx.length})</button>
              <button type="button" class="seg-btn" data-conn-scope="in">↙ 接收 (${inIx.length})</button>
            </div>
            ${availSigs.map((sg) => {
              const c = sigCnt.get(sg.id) || 0;
              return `<button type="button" class="ix-sig-chip ${c ? "is-bound" : ""}" data-mdl-sig-add="${esc(sg.id)}" title="${esc(sg.label)} · 点击新增 Connect">${esc(sg.id)}${c ? ` (${c})` : ""}</button>`;
            }).join("")}
          </div>
          <div class="ix-toolbar-right">
            <button type="button" class="btn btn-xs" id="biMdlOpenAllIx">🔗 关系浏览器</button>
            <button type="button" class="btn btn-xs btn-primary" id="biMdlAddIx">+ 新增</button>
          </div>
        </div>
        <div class="ix-table-fill">
          <table class="data-table">
            <thead><tr><th style="width:52px;">方向</th><th>关联组件</th><th>Signal</th><th>Slot</th><th>条件 / 参数</th><th style="width:74px;">操作</th></tr></thead>
            <tbody id="biMdlConnTbody"></tbody>
          </table>
        </div>
      </div>
    `;
    const unitPresets = ["", "%", "kW", "MW", "kWh", "万kWh", "万元", "tCO2", "℃", "V", "台", "次"];
    if (st.unit && !unitPresets.includes(st.unit)) unitPresets.push(st.unit);

    const renderFieldsHtml = (dsCode, autoPick = false) => {
      const ds = datasets.find((d) => d.code === dsCode);
      const fields = ds?.fields || [];
      const meta = ds?.field_meta || {};
      const smart = autoPick ? pickSmartDatasetFields(ds, w.type) : {};
      const curX = autoPick ? (smart.xField || fields[0] || "") : (dc.xField || fields[0] || "");
      const curY = autoPick ? (smart.yField || fields[1] || fields[0] || "") : (dc.yField || fields[1] || fields[0] || "");
      const curY2 = autoPick ? (smart.yField2 || "") : (dc.yField2 || "");
      const curVal = autoPick ? (smart.valueField || fields[1] || fields[0] || "") : (dc.valueField || fields[1] || fields[0] || "");

      if (isGeoEngineWidget(w.type)) {
        const gKind = getGeoGeomKind(w.type);
        const pmtiles = this.ctx.getPmtiles ? this.ctx.getPmtiles() : [];
        const bm = st.basemap || "offline_vector";
        const findCol = (pref, cands) => (pref && fields.includes(pref) ? pref : cands.find((c) => fields.includes(c)) || fields[0] || "");
        const fLon = findCol(dc.lonField, ["lon", "lng", "longitude", "center_lon"]);
        const fLat = findCol(dc.latField, ["lat", "latitude", "center_lat"]);
        const fVal = findCol(dc.valueField, ["capacity_mw", "flow_mw", "load_mw", "revenue", "value", "amount"]);
        const fName = findCol(dc.nameField, ["site_name", "line_name", "zone_name", "city", "name"]);
        const fGeo = findCol(dc.geoField, ["polygon_json", "path_json", "geojson", "geom"]);
        const fHeight = findCol(dc.heightField, ["height_m", "load_mw", "capacity_mw", "value"]);
        const fSLon = findCol(dc.srcLonField, ["src_lon", "from_lon", "lon"]);
        const fSLat = findCol(dc.srcLatField, ["src_lat", "from_lat", "lat"]);
        const fDLon = findCol(dc.dstLonField, ["dst_lon", "to_lon"]);
        const fDLat = findCol(dc.dstLatField, ["dst_lat", "to_lat"]);
        return `
          <label>底图引擎</label>
          <select class="ctrl-select" id="biMdlGeoBasemap">
            <option value="osm_carto_dark" ${bm === "osm_carto_dark" ? "selected" : ""}>OSM 矢量暗色</option>
            <option value="osm_carto_light" ${bm === "osm_carto_light" ? "selected" : ""}>OSM 矢量浅色</option>
            <option value="osm_raster" ${bm === "osm_raster" ? "selected" : ""}>OSM 标准街道</option>
            <option value="offline_vector" ${bm === "offline_vector" ? "selected" : ""}>离线中国/世界矢量</option>
            <option value="protomaps_offline" ${bm === "protomaps_offline" ? "selected" : ""}>Protomaps 离线包</option>
            <option value="protomaps_online" ${bm === "protomaps_online" ? "selected" : ""}>Protomaps 在线 URL</option>
          </select>
          <label id="biMdlPmFileLbl" style="${bm === "protomaps_offline" ? "" : "display:none;"}">离线地图包</label>
          <select class="ctrl-select mono" id="biMdlPmFile" style="${bm === "protomaps_offline" ? "" : "display:none;"}">
            <option value="">— 选择 .pmtiles —</option>
            ${pmtiles.map((p) => `<option value="${esc(p.filename)}" ${st.pmtilesFile === p.filename ? "selected" : ""}>${esc(p.filename)} (${p.size_kb} KB)</option>`).join("")}
          </select>
          <label id="biMdlPmUrlLbl" style="${bm === "protomaps_online" ? "" : "display:none;"}">Protomaps URL</label>
          <input class="ctrl-input mono" id="biMdlPmUrl" value="${esc(st.pmtilesUrl || "")}" placeholder="https://.../map.pmtiles" style="${bm === "protomaps_online" ? "" : "display:none;"}" />
          <label>视角 / 配色</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlGeoPitch">
              <option value="0" ${Number(st.pitch ?? 45) === 0 ? "selected" : ""}>2D 俯视 (0°)</option>
              <option value="45" ${Number(st.pitch ?? 45) === 45 ? "selected" : ""}>3D 倾斜 (45°)</option>
              <option value="60" ${Number(st.pitch ?? 45) === 60 ? "selected" : ""}>3D 低空 (60°)</option>
            </select>
            <select class="ctrl-select" id="biMdlGeoScheme">
              <option value="cyan_blue" ${(st.colorScheme || "cyan_blue") === "cyan_blue" ? "selected" : ""}>科技青蓝</option>
              <option value="fire_heat" ${st.colorScheme === "fire_heat" ? "selected" : ""}>烈焰热力</option>
              <option value="emerald" ${st.colorScheme === "emerald" ? "selected" : ""}>翡翠生态</option>
              <option value="violet_gold" ${st.colorScheme === "violet_gold" ? "selected" : ""}>紫金霓虹</option>
              <option value="load_rag" ${st.colorScheme === "load_rag" ? "selected" : ""}>负荷红黄绿</option>
            </select>
          </div>
          ${gKind === "point" ? `
            <label>经度 / 纬度</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="biMdlGeoLon">${buildFieldSelectOptionsHtml(ds, fLon, false)}</select>
              <select class="ctrl-select" id="biMdlGeoLat">${buildFieldSelectOptionsHtml(ds, fLat, false)}</select>
            </div>
          ` : gKind === "arc" ? `
            <label>起点 经/纬</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="biMdlGeoSLon">${buildFieldSelectOptionsHtml(ds, fSLon, false)}</select>
              <select class="ctrl-select" id="biMdlGeoSLat">${buildFieldSelectOptionsHtml(ds, fSLat, false)}</select>
            </div>
            <label>终点 经/纬</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="biMdlGeoDLon">${buildFieldSelectOptionsHtml(ds, fDLon, false)}</select>
              <select class="ctrl-select" id="biMdlGeoDLat">${buildFieldSelectOptionsHtml(ds, fDLat, false)}</select>
            </div>
          ` : `
            <label>${gKind === "polygon" ? "多边形字段" : "路径字段"}</label>
            <select class="ctrl-select" id="biMdlGeoField">${buildFieldSelectOptionsHtml(ds, fGeo, false)}</select>
            ${gKind === "polygon" ? `<label>3D 高度字段</label><select class="ctrl-select" id="biMdlGeoHeight">${buildFieldSelectOptionsHtml(ds, fHeight, false)}</select>` : ""}
          `}
          <label>指标 / 名称</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlGeoVal">${buildFieldSelectOptionsHtml(ds, fVal, false)}</select>
            <select class="ctrl-select" id="biMdlGeoName">${buildFieldSelectOptionsHtml(ds, fName, false)}</select>
          </div>
        `;
      }
      if (w.type === "ts_curve") {
        const tFld = dc.timeField && fields.includes(dc.timeField) ? dc.timeField : (fields.find((f) => /time|date|ts/i.test(f)) || fields[0] || "");
        const gFld = dc.granularityField && fields.includes(dc.granularityField) ? dc.granularityField : (fields.includes("granularity") ? "granularity" : "");
        const wideCntFld = st.wideCountField && fields.includes(st.wideCountField) ? st.wideCountField : (fields.find((f) => /^(point_count|point_cnt|pt_count|points_count|valid_points|days_count)$/i.test(f)) || "");
        const bandTypeFld = st.bandTypeField && fields.includes(st.bandTypeField) ? st.bandTypeField : (fields.find((f) => /^(curve_type|band_role|line_type|series_type)$/i.test(f)) || "");
        const bandPrefStr = Array.isArray(st.bandPrefixes) ? st.bandPrefixes.join(",") : String(st.bandPrefixes || "");
        const wideKeysStr = Array.isArray(st.wideKeyFields) ? st.wideKeyFields.join(",") : String(st.wideKeyFields || "");
        const wideLblStr = Array.isArray(st.wideLabelFields) ? st.wideLabelFields.join(",") : String(st.wideLabelFields || "");
        const curSeries = Array.isArray(st.series) && st.series.length ? st.series : [
          { field: fields[2] || fields[1] || "", title: fields[2] || "曲线 1", seriesType: "smooth", yAxisIndex: 0, color: "#38BDF8", lineWidth: 2, lineStyle: "solid", pointShape: "circle", pointSize: 3.5, pointColor: "#38BDF8", areaFill: true, stack: false, editable: true },
        ];
        const mkRow = (s, idx) => `
          <tr data-ts-srow="${idx}">
            <td class="ix-cell-td"><select class="ix-cell-input" data-tsc-f>${buildFieldSelectOptionsHtml(ds, s.field || "", false)}</select></td>
            <td class="ix-cell-td"><input class="ix-cell-input" data-tsc-t value="${esc(s.title || s.field || "")}" /></td>
            <td class="ix-cell-td"><select class="ix-cell-input" data-tsc-type>
              ${[["smooth", "平滑"], ["line", "折线"], ["step", "阶梯"], ["bar", "柱状"]].map(([v, l]) => `<option value="${v}" ${(s.seriesType || "line") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select></td>
            <td class="ix-cell-td"><select class="ix-cell-input" data-tsc-axis>
              <option value="0" ${Number(s.yAxisIndex) !== 1 ? "selected" : ""}>左</option>
              <option value="1" ${Number(s.yAxisIndex) === 1 ? "selected" : ""}>右</option>
            </select></td>
            <td class="ix-cell-td" style="text-align:center;"><input type="color" data-tsc-col value="${esc(s.color || "#38BDF8")}" style="width:24px;height:20px;border:0;background:transparent;cursor:pointer;" /></td>
            <td class="ix-cell-td"><select class="ix-cell-input mono" data-tsc-lw>${[1, 1.5, 2, 2.5, 3, 4, 5].map((n) => `<option value="${n}" ${Number(s.lineWidth ?? 2) === n ? "selected" : ""}>${n}</option>`).join("")}</select></td>
            <td class="ix-cell-td"><select class="ix-cell-input" data-tsc-ls>
              ${[["solid", "实"], ["dashed", "虚"], ["dotted", "点"]].map(([v, l]) => `<option value="${v}" ${(s.lineStyle || "solid") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select></td>
            <td class="ix-cell-td"><select class="ix-cell-input" data-tsc-ps>
              ${[["circle", "圆"], ["hollow", "空圆"], ["square", "方"], ["diamond", "菱"], ["triangle", "三角"], ["none", "无"]].map(([v, l]) => `<option value="${v}" ${(s.pointShape || "circle") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select></td>
            <td class="ix-cell-td"><input type="number" step="0.5" min="0" max="10" class="ix-cell-input mono" data-tsc-psz value="${Number(s.pointSize ?? 3.5)}" style="width:42px;" /></td>
            <td class="ix-cell-td" style="text-align:center;"><input type="color" data-tsc-pcol value="${esc(s.pointColor || s.color || "#38BDF8")}" style="width:24px;height:20px;border:0;background:transparent;cursor:pointer;" /></td>
            <td style="text-align:center;"><input type="checkbox" data-tsc-area ${s.areaFill ? "checked" : ""} /></td>
            <td style="text-align:center;"><input type="checkbox" data-tsc-stack ${s.stack ? "checked" : ""} /></td>
            <td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-tsc-del style="color:var(--danger);">✕</button></td>
          </tr>`;
        return `
          <label>数据形态 / 刻度</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlTsRowLayout">
              ${[["auto", "自动识别"], ["tall", "纵表(每行1时刻)"], ["wide_row", "横表(每行1曲线)"]].map(([v, l]) => `<option value="${v}" ${(st.rowLayout || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <select class="ctrl-select" id="biMdlTsTickStyle">
              ${[["start", "起始时刻 00:00"], ["end", "结束时刻 00:15"]].map(([v, l]) => `<option value="${v}" ${(st.wideTickStyle || "start") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </div>
          <label>点列前缀 / 点数列</label>
          <div class="prop-row2">
            <select class="ctrl-select mono" id="biMdlTsWidePrefix">
              ${[["", "自动前缀"], ["v", "v1..vN"], ["val", "val1..valN"], ["pt", "pt1..ptN"], ["p", "p1..pN"], ["d", "d1..d31"], ["h", "h1..h24"], ["m", "m1..m12"], ["t", "t1..tN"]].map(([v, l]) => `<option value="${v}" ${(st.widePointPrefix || "") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <select class="ctrl-select" id="biMdlTsWideCountFld">${buildFieldSelectOptionsHtml(ds, wideCntFld, true, "— 无点数字段 —")}</select>
          </div>
          <label>默认点数 / 定位键</label>
          <div class="prop-row2">
            <input type="number" min="0" max="2000" class="ctrl-input mono" id="biMdlTsWideDefCnt" value="${st.wideDefaultCount ? Number(st.wideDefaultCount) : ""}" placeholder="默认点数(可选)" />
            <input class="ctrl-input mono" id="biMdlTsWideKeys" value="${esc(wideKeysStr)}" placeholder="复合键如 id 或 a,b,c" />
          </div>
          <label>横表图例字段</label>
          <input class="ctrl-input mono" id="biMdlTsWideLabels" value="${esc(wideLblStr)}" placeholder="如 station_name,curve_type" />
          <label>包络带 / 三元组</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlTsBandMode">
              ${[["auto", "包络带:自动"], ["off", "关闭包络带"], ["single_row", "单行三元组(l,p,u)"], ["multi_row", "多行类型配对"]].map(([v, l]) => `<option value="${v}" ${(st.bandMode || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <input class="ctrl-input mono" id="biMdlTsBandPrefixes" value="${esc(bandPrefStr)}" placeholder="下,中,上如 l,p,u" />
          </div>
          <label>包络类型列</label>
          <select class="ctrl-select" id="biMdlTsBandTypeFld">${buildFieldSelectOptionsHtml(ds, bandTypeFld, true, "— 自动识别类型列 —")}</select>
          <label>时间 / 粒度列</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlTsTimeFld">${buildFieldSelectOptionsHtml(ds, tFld, false)}</select>
            <select class="ctrl-select" id="biMdlTsGranFld">${buildFieldSelectOptionsHtml(ds, gFld, true, "— 无粒度列 —")}</select>
          </div>
          <label>默认粒度 / 形态</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlTsGran">
              ${[["hour", "当时"], ["day", "当日"], ["month", "当月"], ["year", "当年"]].map(([v, l]) => `<option value="${v}" ${(st.granularity || "day") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <select class="ctrl-select" id="biMdlTsMode">
              ${[["line", "曲线"], ["area", "阴影面积"], ["stack", "堆叠累积"], ["bar", "柱状图"], ["combo", "柱+线混合"]].map(([v, l]) => `<option value="${v}" ${(st.displayMode || "area") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </div>
          <label style="align-self:start;padding-top:4px;">曲线系列</label>
          <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
            <div><button type="button" class="btn btn-xs btn-primary" id="biMdlTsAddSeries">＋ 添加曲线</button></div>
            <div class="table-wrap" style="max-height:165px;border:1px solid var(--border-subtle);">
              <table class="data-table" style="font-size:11px;">
                <thead><tr><th>字段</th><th>标题</th><th>形态</th><th>轴</th><th>线色</th><th>粗细</th><th>线型</th><th>点型</th><th>点大</th><th>点色</th><th>阴影</th><th>累积</th><th></th></tr></thead>
                <tbody id="biMdlTsSeriesTbody">${curSeries.map(mkRow).join("")}</tbody>
              </table>
            </div>
          </div>
        `;
      }
      if (w.type === "shape") {
        const curStp = st.shapeType || "rect";
        const shpOpts = DOC_SHAPE_GROUPS.map((g) => `<optgroup label="${esc(g.group)}">${g.items.map((it) => `<option value="${esc(it.id)}" ${curStp === it.id ? "selected" : ""}>${esc(it.name)}</option>`).join("")}</optgroup>`).join("");
        return `
          <label>矢量形状 (151)</label>
          <select class="ctrl-select" id="biMdlShapeType">${shpOpts}</select>
          <label>填充 / 轮廓色</label>
          <div class="prop-row2">
            <input type="color" class="ctrl-input" id="biMdlShapeBg" value="${/^#[0-9a-f]{6}$/i.test(String(st.bg || "")) ? st.bg : "#2563EB"}" style="height:28px;padding:2px;" />
            <input type="color" class="ctrl-input" id="biMdlShapeBorder" value="${/^#[0-9a-f]{6}$/i.test(String(st.borderColor || "")) ? st.borderColor : "#38BDF8"}" style="height:28px;padding:2px;" />
          </div>
          <label>无填充 / 线型</label>
          <div class="prop-row2">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;"><input type="checkbox" id="biMdlShapeNoFill" ${st.bg === "none" ? "checked" : ""} /> 透明填充</label>
            <select class="ctrl-select" id="biMdlShapeBStyle">
              ${[["solid", "实线"], ["dashed", "虚线"], ["dotted", "点线"], ["none", "无轮廓"]].map(([v, l]) => `<option value="${v}" ${(st.borderStyle || "solid") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </div>
          <label>线宽 / 旋转(°)</label>
          <div class="prop-row2">
            <input type="number" min="0" max="12" step="0.5" class="ctrl-input mono" id="biMdlShapeBW" value="${Number(st.borderWidth ?? 2)}" />
            <input type="number" min="0" max="359" step="15" class="ctrl-input mono" id="biMdlShapeRot" value="${Number(st.rotate || 0)}" />
          </div>
          <label>内嵌文字 / 字色</label>
          <div class="prop-row2">
            <input class="ctrl-input" id="biMdlShapeText" value="${esc(st.text || "")}" placeholder="可选标注文字" />
            <input type="color" class="ctrl-input" id="biMdlShapeColor" value="${/^#[0-9a-f]{6}$/i.test(String(st.color || "")) ? st.color : "#E2E8F0"}" style="height:28px;padding:2px;" />
          </div>
        `;
      }
      if (w.type === "xy_curve") {
        const xyCntFld = st.xyCountField && fields.includes(st.xyCountField) ? st.xyCountField : (fields.find((f) => /^(point_count|point_cnt|pt_count|points_count|valid_points)$/i.test(f)) || "");
        const xyLblStr = Array.isArray(st.xyLabelFields) ? st.xyLabelFields.join(",") : String(st.xyLabelFields || "");
        return `
          <label>数据形态 / 平滑</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlXyLayout">
              ${[["auto", "自动识别"], ["wide_pairs", "成对横表(p1,o1..pN,oN)"], ["tall", "纵表(X,Y列)"]].map(([v, l]) => `<option value="${v}" ${(st.xyLayout || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}
            </select>
            <select class="ctrl-select" id="biMdlXySmooth">
              <option value="1" ${st.smooth !== false ? "selected" : ""}>平滑样条</option>
              <option value="0" ${st.smooth === false ? "selected" : ""}>直线折线</option>
            </select>
          </div>
          <label>X / Y 列前缀</label>
          <div class="prop-row2">
            <input class="ctrl-input mono" id="biMdlXyXPref" value="${esc(st.xyXPrefix || "")}" placeholder="X前缀如 p / x" />
            <input class="ctrl-input mono" id="biMdlXyYPref" value="${esc(st.xyYPrefix || "")}" placeholder="Y前缀如 o / y" />
          </div>
          <label>点数字段 / 默认点数</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlXyCntFld">${buildFieldSelectOptionsHtml(ds, xyCntFld, true, "— 自动识别 —")}</select>
            <input type="number" min="0" max="2000" class="ctrl-input mono" id="biMdlXyDefCnt" value="${st.xyDefaultCount ? Number(st.xyDefaultCount) : ""}" placeholder="默认点数(可选)" />
          </div>
          <label>X / Y 轴标题</label>
          <div class="prop-row2">
            <input class="ctrl-input" id="biMdlXyXTitle" value="${esc(st.xyXTitle || "")}" placeholder="如 功率 (kW)" />
            <input class="ctrl-input" id="biMdlXyYTitle" value="${esc(st.xyYTitle || "")}" placeholder="如 油耗 (L/h)" />
          </div>
          <label>图例标题字段</label>
          <input class="ctrl-input mono" id="biMdlXyLabels" value="${esc(xyLblStr)}" placeholder="如 unit_name,rated_kw" />
        `;
      }
      if (["kpi", "gauge", "liquid"].includes(w.type)) {
        return `
          <label>数值字段</label>
          <select class="ctrl-select" id="biMdlValField">${buildFieldSelectOptionsHtml(ds, curVal, false)}</select>
          <label>聚合 / 单位</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="biMdlAgg">
              ${[["sum", "求和 SUM"], ["avg", "均值 AVG"], ["max", "最大值 MAX"], ["min", "最小值 MIN"], ["count", "计数 COUNT"]]
                .map(([v, lbl]) => `<option value="${v}" ${(st.agg || "sum") === v ? "selected" : ""}>${lbl}</option>`).join("")}
            </select>
            <select class="ctrl-select" id="biMdlUnit">
              ${unitPresets.map((u) => `<option value="${esc(u)}" ${(st.unit || "") === u ? "selected" : ""}>${u ? esc(u) : "无单位"}</option>`).join("")}
            </select>
          </div>
          ${["gauge", "liquid"].includes(w.type) ? `<label>目标上限</label><input type="number" class="ctrl-input mono" id="biMdlMax" value="${Number(st.max || 100)}" />` : ""}
          <label>精装样式</label>
          <select class="ctrl-select" id="biMdlVariant">
            ${w.type === "kpi"
              ? `<option value="standard" ${(st.variant || "standard") === "standard" ? "selected" : ""}>标准极简翻牌</option>
                 <option value="glow_card" ${st.variant === "glow_card" ? "selected" : ""}>科技蓝发光图标卡</option>
                 <option value="gold_badge" ${st.variant === "gold_badge" ? "selected" : ""}>典雅黑金尊享卡</option>
                 <option value="industrial_tile" ${st.variant === "industrial_tile" ? "selected" : ""}>黄绿工业底座卡</option>
                 <option value="weather_card" ${st.variant === "weather_card" ? "selected" : ""}>气象环境双标卡</option>`
              : w.type === "gauge"
                ? `<option value="standard" ${(st.variant || "standard") === "standard" ? "selected" : ""}>标准环形仪表</option>
                   <option value="arc_tick" ${st.variant === "arc_tick" ? "selected" : ""}>半圆刻度指针盘</option>
                   <option value="black_gold" ${st.variant === "black_gold" ? "selected" : ""}>典雅黑金双弧盘</option>`
                : `<option value="standard" ${(st.variant || "standard") === "standard" ? "selected" : ""}>标准波浪水球</option>
                   <option value="pedestal3d" ${st.variant === "pedestal3d" ? "selected" : ""}>3D全息底座水球</option>
                   <option value="ring_dual" ${st.variant === "ring_dual" ? "selected" : ""}>双光圈工业水球</option>`}
          </select>
        `;
      }
      if (w.type === "table") {
        const curCols = autoPick ? fields.slice(0, 6) : (Array.isArray(dc.columns) && dc.columns.length ? dc.columns : fields.slice(0, 6));
        const colSet = new Set(curCols);
        return `
          <label style="align-self:start;padding-top:4px;">展示列</label>
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-xs" id="biMdlColsAll">全选</button>
              <button type="button" class="btn btn-xs" id="biMdlColsNone">清空</button>
            </div>
            <div class="ds-col-check-grid" id="biMdlColsGrid">
              ${fields.length ? fields.map((f) => {
                const lbl = meta[f]?.label && String(meta[f].label).trim();
                const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
                return `<label class="ds-col-check-item"><input type="checkbox" value="${esc(f)}" ${colSet.has(f) ? "checked" : ""} /><span>${esc(text)}</span></label>`;
              }).join("") : `<div style="font-size:12px;color:var(--text-tertiary);">—</div>`}
            </div>
          </div>
          <label>自动滚屏</label>
          <select class="ctrl-select" id="biMdlAutoScroll">
            <option value="0" ${!st.autoScroll ? "selected" : ""}>关闭</option>
            <option value="1" ${st.autoScroll ? "selected" : ""}>开启</option>
          </select>
          <label>富状态列</label>
          <select class="ctrl-select" id="biMdlRichCells">
            <option value="0" ${!st.richCells ? "selected" : ""}>纯文本数值</option>
            <option value="1" ${st.richCells ? "selected" : ""}>智能进度条/告警灯/涨跌徽章</option>
          </select>
        `;
      }
      if (w.type === "filter") {
        const curF = autoPick ? (fields[0] || "") : (dc.xField || dc.paramName || fields[0] || "");
        return `<label>筛选字段</label><select class="ctrl-select" id="biMdlXField">${buildFieldSelectOptionsHtml(ds, curF, false)}</select>`;
      }
      if (isCtrlWidget) return "";
      const geoMaps = this.ctx.getGeoMaps ? this.ctx.getGeoMaps() : [];
      return `
        <label>维度 / 指标</label>
        <div class="prop-row2">
          <select class="ctrl-select" id="biMdlXField">${buildFieldSelectOptionsHtml(ds, curX, false)}</select>
          <select class="ctrl-select" id="biMdlYField">${buildFieldSelectOptionsHtml(ds, curY, false)}</select>
        </div>
        ${["line", "scatter", "combo", "ec_stacked_bar", "ec_area_stack", "ec_dumbbell", "ec_nested_pie", "pk_bar", "multi_gauge", "device_lamp"].includes(w.type) ? `<label>第二指标 Y2</label><select class="ctrl-select" id="biMdlYField2">${buildFieldSelectOptionsHtml(ds, curY2, true, "—")}</select>` : ""}
        ${w.type === "ec_stacked_bar" ? `<label>堆积模式</label><select class="ctrl-select" id="biMdlStackPct"><option value="0" ${!st.stackPct ? "selected" : ""}>标准绝对值堆积</option><option value="1" ${st.stackPct ? "selected" : ""}>100% 百分比堆积</option></select>` : ""}
        ${w.type === "ec_mindmap" ? `<label>导图布局</label><select class="ctrl-select" id="biMdlMindmapLayout"><option value="orthogonal" ${(st.mindmapLayout || "orthogonal") === "orthogonal" ? "selected" : ""}>正交树状（左右）</option><option value="radial" ${st.mindmapLayout === "radial" ? "selected" : ""}>径向发散（中心辐射）</option></select>` : ""}
        ${w.type === "map" ? `<label>离线地图</label><select class="ctrl-select" id="biMdlGeoCode"><option value="">内置中国轮廓</option>${geoMaps.map((gm) => `<option value="${esc(gm.code)}" ${dc.geoMapCode === gm.code ? "selected" : ""}>${esc(gm.name)}</option>`).join("")}</select>` : ""}
      `;
    };

    let extraPropHtml = "";
    if (["title", "marquee"].includes(w.type)) {
      extraPropHtml = `
        <label>显示文本</label>
        <input class="ctrl-input" id="biMdlText" value="${esc(dc.text || st.text || this._displayWidgetTitle(w))}" />
        ${w.type === "title" ? `<label>字号(px)</label><input type="number" class="ctrl-input mono" id="biMdlFontSize" value="${Number(st.fontSize || 18)}" />` : ""}
      `;
    } else if (w.type === "image") {
      const rawImgUrl = String(dc.url || st.url || "");
      const isLocalImg = rawImgUrl.startsWith("data:image/");
      extraPropHtml = `
        <label>图片来源</label>
        <div style="grid-column:2 / -1;display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input mono" id="biMdlUrl" value="${esc(isLocalImg ? "" : rawImgUrl)}" data-data-url="${isLocalImg ? esc(rawImgUrl) : ""}" placeholder="${isLocalImg ? "[已加载本地图片，可输入云端 URL 覆盖]" : "https://... 或点击右侧从本地加载"}" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-sm" id="btnBiMdlPickImg" title="从本地文件目录选择图片">📁 本地选择</button>
            <button type="button" class="btn btn-sm" id="btnBiMdlImgTx" title="裁剪 / 放大 / 缩小 / 旋转">✂ 裁剪/旋转</button>
            <button type="button" class="btn btn-sm btn-ghost" id="btnBiMdlClearImg" title="清空图片" style="padding:0 8px;">✕</button>
            <input type="file" id="biMdlImgFile" accept="image/*" style="display:none;" />
          </div>
          <div id="biMdlImgPreview" style="min-height:44px;max-height:96px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;gap:10px;padding:4px 6px;background:var(--bg-subtle);overflow:hidden;">
            ${rawImgUrl ? `<img src="${esc(rawImgUrl)}" style="max-height:82px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${isLocalImg ? `本地图片 (${Math.max(1, Math.round(rawImgUrl.length * 0.75 / 1024))} KB)` : "云端 / 站内 URL"}</span>` : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`}
          </div>
        </div>
        <label>填充方式</label><select class="ctrl-select" id="biMdlFit"><option value="contain" ${(st.fit || "contain") === "contain" ? "selected" : ""}>完整适应</option><option value="cover" ${st.fit === "cover" ? "selected" : ""}>裁剪铺满</option><option value="fill" ${st.fit === "fill" ? "selected" : ""}>拉伸填充</option></select>
      `;
    } else if (w.type === "iframe") {
      extraPropHtml = `
        <label>资源 URL</label>
        <input class="ctrl-input mono" id="biMdlUrl" value="${esc(dc.url || st.url || "")}" placeholder="https://..." />
      `;
    } else if (w.type === "decoration") {
      extraPropHtml = `
        <label>装饰文字</label><input class="ctrl-input" id="biMdlDecoText" value="${esc(st.text || this._displayWidgetTitle(w))}" />
        <label>副标题/英文</label><input class="ctrl-input" id="biMdlDecoSub" value="${esc(st.subText || "")}" placeholder="OVERVIEW" />
        <label>主色 / 辅色</label>
        <div class="prop-row2">
          <input type="color" class="ctrl-input" id="biMdlDecoCol" value="${esc(st.color || "#38BDF8")}" style="padding:1px 3px;height:28px;" />
          <input type="color" class="ctrl-input" id="biMdlDecoAcc" value="${esc(st.accentColor || "#0EA5E9")}" style="padding:1px 3px;height:28px;" />
        </div>`;
    } else if (w.type === "page_nav") {
      extraPropHtml = `
        <label>导航皮肤</label>
        <select class="ctrl-select" id="biMdlNavStyle">
          <option value="capsule" ${(st.navStyle || "capsule") === "capsule" ? "selected" : ""}>科技蓝发光胶囊</option>
          <option value="gold_chamfer" ${st.navStyle === "gold_chamfer" ? "selected" : ""}>典雅黑金切角框</option>
          <option value="industrial_pill" ${st.navStyle === "industrial_pill" ? "selected" : ""}>黄绿工业灯条</option>
          <option value="light_pill" ${st.navStyle === "light_pill" ? "selected" : ""}>极简商务白页签</option>
        </select>
        <label>对齐方式</label>
        <select class="ctrl-select" id="biMdlNavAlign">
          <option value="left" ${st.align === "left" ? "selected" : ""}>左对齐</option>
          <option value="center" ${(st.align || "center") === "center" ? "selected" : ""}>居中对齐</option>
          <option value="right" ${st.align === "right" ? "selected" : ""}>右对齐</option>
        </select>`;
    } else if (w.type === "peak_bar") {
      extraPropHtml = `
        <label>峰顶/底色</label>
        <div class="prop-row2">
          <input type="color" class="ctrl-input" id="biMdlPeakTop" value="${esc(st.topColor || "#F59E0B")}" style="padding:1px 3px;height:28px;" title="峰顶高光色" />
          <input type="color" class="ctrl-input" id="biMdlPeakBot" value="${esc(st.bottomColor || "#38BDF8")}" style="padding:1px 3px;height:28px;" title="柱底渐变色" />
        </div>`;
    } else if (w.type === "quad_kpi") {
      extraPropHtml = `
        <label>中心环标题</label><input class="ctrl-input" id="biMdlQuadLabel" value="${esc(st.centerLabel || "总计")}" />
        <label>数值单位</label><input class="ctrl-input" id="biMdlQuadUnit" value="${esc(st.unit || "")}" placeholder="如 元 / kW" />`;
    } else if (w.type === "alert_feed") {
      extraPropHtml = `
        <label>级别字段</label><input class="ctrl-input mono" id="biMdlAlertLevelFld" value="${esc(dc.levelField || "")}" placeholder="health_status" />
        <label>条数 / 滚动</label>
        <div class="prop-row2" style="align-items:center;">
          <input type="number" min="2" max="50" class="ctrl-input mono" id="biMdlAlertMaxRows" value="${Number(st.maxRows || 8)}" />
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;"><input type="checkbox" id="biMdlAlertScroll" ${st.autoScroll !== false ? "checked" : ""} /> 自动滚动</label>
        </div>`;
    } else if (w.type === "viz_tv_chart") {
      extraPropHtml = `
        <label>行情模式</label>
        <select class="ctrl-select" id="biMdlTvMode">
          <option value="area" ${(st.tvMode || "area") === "area" ? "selected" : ""}>面积走势 (Area)</option>
          <option value="baseline" ${st.tvMode === "baseline" ? "selected" : ""}>基线盈亏 (Baseline)</option>
          <option value="candlestick" ${st.tvMode === "candlestick" ? "selected" : ""}>K 线区间 (OHLC)</option>
          <option value="histogram" ${st.tvMode === "histogram" ? "selected" : ""}>柱状量能 (Histogram)</option>
        </select>`;
    } else if (w.type === "ec_regression") {
      extraPropHtml = `
        <label>统计算法</label>
        <select class="ctrl-select" id="biMdlRegMethod">
          <option value="linear" ${(st.regMethod || "linear") === "linear" ? "selected" : ""}>线性回归 (Linear)</option>
          <option value="polynomial" ${st.regMethod === "polynomial" ? "selected" : ""}>多项式回归 (Poly-3)</option>
          <option value="exponential" ${st.regMethod === "exponential" ? "selected" : ""}>指数拟合 (Exp)</option>
          <option value="kmeans" ${st.regMethod === "kmeans" ? "selected" : ""}>K-Means 聚类</option>
        </select>`;
    } else if (w.type === "scada_flow") {
      extraPropHtml = `
        <label>工艺场景</label>
        <select class="ctrl-select" id="biMdlScadaPreset">
          <option value="energy_station" ${(st.scadaPreset || "energy_station") === "energy_station" ? "selected" : ""}>光储充微网电站</option>
          <option value="water_plant" ${st.scadaPreset === "water_plant" ? "selected" : ""}>智慧水厂泵房工艺</option>
          <option value="thermal_hvac" ${st.scadaPreset === "thermal_hvac" ? "selected" : ""}>制冷换热站循环</option>
        </select>`;
    } else if (w.type === "viz_hls_video") {
      extraPropHtml = `
        <label>视频流 URL</label><input class="ctrl-input mono" id="biMdlHlsUrl" value="${esc(st.streamUrl || "")}" placeholder="https://.../live.m3u8 或 .mp4（留空显示模拟巡检）" />
        <label>通道标签</label><input class="ctrl-input" id="biMdlHlsCam" value="${esc(st.camLabel || "")}" placeholder="CAM-01 · 主控巡检通道" />`;
    }

    const hdrVal = st.showHeader === true ? "show" : st.showHeader === false ? "hide" : "auto";
    const curPTabs = getParentTabOpts(w.parentId || "");
    const containerAssignHtml = containers.length ? `
      <div class="bi-mdl-subhead">❏ 容器归属</div>
      <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;">
        <label>所属容器</label>
        <select class="ctrl-select" id="biMdlParentId">
          <option value="">主画布</option>
          ${containers.map((c) => `<option value="${esc(c.id)}" ${w.parentId === c.id ? "selected" : ""}>${esc(this._displayWidgetTitle(c))}</option>`).join("")}
        </select>
        <label id="biMdlParentTabLbl" style="${w.parentId ? "" : "display:none;"}">分区 / 页签</label>
        <select class="ctrl-select" id="biMdlParentTab" style="${w.parentId ? "" : "display:none;"}">
          ${curPTabs.map((tb) => `<option value="${esc(tb.key)}" ${(w.parentTab || curPTabs[0]?.key) === tb.key ? "selected" : ""}>${esc(tb.label || tb.key)}</option>`).join("")}
        </select>
      </div>` : "";
    const ctrlSpecModalHtml = isCtrlWidget ? this._buildCtrlSpecHtml(w, "biMdl") : "";

    const wbModalHtml = canConfigWriteback ? `
      <div class="bi-mdl-subhead">
        <span>✎ 数据修改与原路径回写</span>
        <span style="display:inline-flex;align-items:center;gap:8px;font-weight:400;">
          <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="biMdlEditEnabled" ${ec.enabled ? "checked" : ""} /> 启用回写</label>
          <button type="button" class="btn btn-xs" id="biMdlProbeWbMeta">🔍 自动探测源表</button>
        </span>
      </div>
      <div id="biMdlEditFields" style="${ec.enabled ? "" : "display:none;"}">
        <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;">
          <label>允许范围</label>
          <select class="ctrl-select" id="biMdlEditScope">
            <option value="all" ${(ec.scope || "all") === "all" ? "selected" : ""}>全部可修改</option>
            <option value="columns" ${ec.scope === "columns" ? "selected" : ""}>仅指定列可修改</option>
            <option value="elements" ${ec.scope === "elements" ? "selected" : ""}>仅指定元素/点可修改</option>
          </select>
          <label>目标表 / 主键</label>
          <div class="prop-row2">
            <input class="ctrl-input mono" id="biMdlEditTbl" value="${esc(ec.tableName || "")}" placeholder="自动溯源" />
            <input class="ctrl-input mono" id="biMdlEditPk" value="${esc(ec.pkField || "")}" placeholder="主键/维键" />
          </div>
          <label>可改列白名单</label>
          <input class="ctrl-input mono" id="biMdlEditCols" value="${esc((ec.editableFields || []).join(","))}" placeholder="quantity,amount,status" />
          <label>可改元素键值</label>
          <input class="ctrl-input mono" id="biMdlEditKeys" value="${esc((ec.editableKeys || []).join(","))}" placeholder="2026-01,2026-02" />
          <label>下限/上限/步长</label>
          <div style="display:flex;gap:4px;">
            <input type="number" step="any" class="ctrl-input mono" id="biMdlEditMin" value="${ec.minVal ?? ""}" placeholder="Min" />
            <input type="number" step="any" class="ctrl-input mono" id="biMdlEditMax" value="${ec.maxVal ?? ""}" placeholder="Max" />
            <input type="number" step="any" class="ctrl-input mono" id="biMdlEditStep" value="${ec.step ?? ""}" placeholder="Step" />
          </div>
          <label>管控选项</label>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:11.5px;">
            ${["line", "bar"].includes(w.type) ? `<label style="display:inline-flex;align-items:center;gap:3px;"><input type="checkbox" id="biMdlEditDragCurve" ${ec.dragCurve ? "checked" : ""} /> ${w.type === "bar" ? "拖柱顶改值" : "拖曲线改值"}</label>` : ""}
            <label style="display:inline-flex;align-items:center;gap:3px;"><input type="checkbox" id="biMdlEditReason" ${ec.requireReason ? "checked" : ""} /> 审计备注</label>
            <label style="display:inline-flex;align-items:center;gap:3px;"><input type="checkbox" id="biMdlEditApproval" ${ec.requireApproval ? "checked" : ""} /> 审批落库</label>
          </div>
        </div>
      </div>` : "";

    const defAlertFld = dc.valueField || dc.yField || "";
    const draftAlerts = (Array.isArray(w.alertRules) ? w.alertRules : []).map((r) => ({
      field: r.field ?? defAlertFld,
      op: r.op || "gt",
      value: r.value ?? r.threshold ?? 80,
      level: r.level === "warn" ? "warn" : "crit",
      label: r.label || "告警",
    }));
    const renderAlertRowsHtml = () => draftAlerts.length
      ? draftAlerts.map((r, i) => `
          <tr data-mal-i="${i}">
            <td class="meta-cell-edit"><input class="mono" data-mak="field" value="${esc(r.field)}" placeholder="${esc(defAlertFld || "字段")}" /></td>
            <td class="meta-cell-edit"><select data-mak="op">${[["gt", ">"], ["gte", ">="], ["lt", "<"], ["lte", "<="], ["eq", "="]].map(([v, l]) => `<option value="${v}" ${r.op === v ? "selected" : ""}>${l}</option>`).join("")}</select></td>
            <td class="meta-cell-edit"><input type="number" class="mono" data-mak="value" value="${r.value}" /></td>
            <td class="meta-cell-edit"><select data-mak="level"><option value="warn" ${r.level === "warn" ? "selected" : ""}>警告</option><option value="crit" ${r.level !== "warn" ? "selected" : ""}>严重</option></select></td>
            <td class="meta-cell-edit"><input data-mak="label" value="${esc(r.label)}" /></td>
            <td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-mal-del="${i}" style="color:var(--danger);">✕</button></td>
          </tr>`).join("")
      : `<tr><td colspan="6" class="empty-cell">—</td></tr>`;

    const effTab = (initialTab === "data" && !showDataTab) ? "props" : initialTab;
    const dispTitle = this._displayWidgetTitle(w);
    const bodyHtml = `
      <div class="ix-pane-fill">
        <div class="mdl-tab-bar" style="flex-shrink:0;">
          <button type="button" class="mdl-tab-btn ${effTab === "props" ? "active" : ""}" data-mdl-tab="props">基础与布局</button>
          ${showDataTab ? `<button type="button" class="mdl-tab-btn ${effTab === "data" ? "active" : ""}" data-mdl-tab="data">数据与回写${ec.enabled ? " (✎)" : ""}</button>` : ""}
          <button type="button" class="mdl-tab-btn ${effTab === "connect" ? "active" : ""}" data-mdl-tab="connect">⚡ 交互与联动${totalConn ? ` (${totalConn})` : ""}</button>
          <button type="button" class="mdl-tab-btn ${effTab === "policy" ? "active" : ""}" data-mdl-tab="policy">策略与预警${draftAlerts.length ? ` (${draftAlerts.length})` : ""}</button>
        </div>

        <div data-mdl-pane="props" style="${effTab === "props" ? "" : "display:none;"}overflow:auto;padding-right:2px;">
          <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;">
            <label>组件标题</label>
            <input class="ctrl-input" id="biMdlTitle" value="${esc(dispTitle)}" />
            <label>显示标题栏</label>
            <select class="ctrl-select" id="biMdlShowHdr">
              <option value="auto" ${hdrVal === "auto" ? "selected" : ""}>自动（仅业务标题）</option>
              <option value="show" ${hdrVal === "show" ? "selected" : ""}>始终显示</option>
              <option value="hide" ${hdrVal === "hide" ? "selected" : ""}>隐藏</option>
            </select>
            <label>位置 X / Y</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="biMdlX" value="${Number(w.x || 0)}" />
              <input type="number" class="ctrl-input mono" id="biMdlY" value="${Number(w.y || 0)}" />
            </div>
            <label>尺寸 W / H</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="biMdlW" value="${Number(w.w || 320)}" />
              <input type="number" class="ctrl-input mono" id="biMdlH" value="${Number(w.h || 200)}" />
            </div>
            <label>边框风格</label>
            <select class="ctrl-select" id="biMdlFrame">
              <option value="" ${!st.frame ? "selected" : ""}>默认边框</option>
              <option value="tech" ${st.frame === "tech" ? "selected" : ""}>科技角框</option>
              <option value="gold" ${st.frame === "gold" ? "selected" : ""}>黑金典雅框</option>
              <option value="industrial" ${st.frame === "industrial" ? "selected" : ""}>黄绿工业框</option>
              <option value="glass_light" ${st.frame === "glass_light" ? "selected" : ""}>浅色玻璃卡</option>
            </select>
            ${canvasCfg.layoutMode === "grid24" ? `
              <label>栅格列宽(24)</label>
              <select class="ctrl-select" id="biMdlGridCols">
                <option value="0" ${!w.gridCols ? "selected" : ""}>自动</option>
                ${[4, 6, 8, 12, 16, 24].map((n) => `<option value="${n}" ${Number(w.gridCols) === n ? "selected" : ""}>${n} / 24 列</option>`).join("")}
              </select>` : ["responsive", "grid12"].includes(canvasCfg.layoutMode) ? `
              <label>栅格列宽</label>
              <select class="ctrl-select" id="biMdlColSpan">
                <option value="0" ${!w.colSpan ? "selected" : ""}>自动</option>
                ${[3, 4, 6, 8, 12].map((n) => `<option value="${n}" ${Number(w.colSpan) === n ? "selected" : ""}>${n} / 12 列</option>`).join("")}
              </select>` : `<span></span><span></span>`}
          </div>
          ${extraPropHtml ? `<div class="prop-grid" style="grid-template-columns:86px 1fr;margin-top:6px;">${extraPropHtml}</div>` : ""}
          ${containerAssignHtml}
          <div id="biMdlCtrlSpecHost">${ctrlSpecModalHtml}</div>
        </div>

        ${showDataTab ? `
          <div data-mdl-pane="data" style="${effTab === "data" ? "" : "display:none;"}overflow:auto;padding-right:2px;">
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="prop-grid" style="grid-template-columns:86px 1fr;">
                <label>数据集</label>
                <select class="ctrl-select" id="biMdlDs">${buildDatasetSelectOptionsHtml(datasets, dc.datasetCode || "", activeScene, true)}</select>
              </div>
              <div class="prop-grid" style="grid-template-columns:86px 1fr;" id="biMdlFieldArea">
                ${renderFieldsHtml(dc.datasetCode || "", false)}
              </div>
              <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;">
                <label>钻取表单</label>
                <select class="ctrl-select" id="biMdlDrillRpt">
                  <option value="">—</option>
                  ${reports.map((r) => `<option value="${esc(r.code)}" ${dc.drillReportCode === r.code ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
                </select>
                <label>钻取参数</label>
                <input class="ctrl-input mono" id="biMdlDrillParam" value="${esc(dc.drillParamName || "")}" placeholder="region" />
              </div>
              ${wbModalHtml}
            </div>
          </div>` : ""}

        <div data-mdl-pane="connect" style="${effTab === "connect" ? "flex:1;min-height:0;display:flex;flex-direction:column;" : "display:none;flex:1;min-height:0;"}">
          ${ixPaneHtml}
        </div>

        <div data-mdl-pane="policy" style="${effTab === "policy" ? "" : "display:none;"}overflow:auto;padding-right:2px;">
          <div class="prop-grid" style="grid-template-columns:86px 1fr 86px 1fr;">
            <label>独立刷新</label>
            <select class="ctrl-select" id="biMdlRefreshSec">
              ${[0, 5, 10, 30, 60, 120].map((s) => `<option value="${s}" ${Number(w.refreshSec || 0) === s ? "selected" : ""}>${s === 0 ? "跟随大屏" : `${s} 秒`}</option>`).join("")}
            </select>
            <label>表单引用同步</label>
            <div style="display:flex;gap:4px;">
              <select class="ctrl-select" id="biMdlSourceRpt" style="flex:1;min-width:0;">
                <option value="">— 无引用 —</option>
                ${reports.map((r) => `<option value="${r.id}" ${Number(w.sourceReportId || 0) === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
              </select>
              <button type="button" class="btn btn-xs" id="biMdlSyncFromRpt">同步</button>
            </div>
          </div>
          <div class="bi-mdl-subhead">
            <span>🔔 多级阈值预警规则</span>
            <span style="display:inline-flex;gap:4px;">
              <button type="button" class="btn btn-xs" id="biMdlAlClear">清空</button>
              <button type="button" class="btn btn-xs btn-primary" id="biMdlAlAdd">＋ 添加级别</button>
            </span>
          </div>
          <div class="table-wrap" style="max-height:220px;border:1px solid var(--border-subtle);">
            <table class="data-table meta-inline-table">
              <thead><tr><th style="width:110px;">字段</th><th style="width:60px;">条件</th><th style="width:82px;">阈值</th><th style="width:74px;">级别</th><th>角标文案</th><th style="width:32px;"></th></tr></thead>
              <tbody id="biMdlAlertTbody">${renderAlertRowsHtml()}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;
    const footHtml = `<button type="button" class="btn" id="biMdlCancel">取消</button><button type="button" class="btn btn-primary" id="biMdlOk">应用</button>`;
    this.ctx.openModal(`组件配置 · ${dispTitle}`, bodyHtml, footHtml, { wide: true, height: "560px" });
    const modalRoot = document.getElementById("modalBody") || document;
    bindModalTabs(modalRoot);

    // 绑定容器归属下拉联动
    const pSel = document.getElementById("biMdlParentId");
    const ptSel = document.getElementById("biMdlParentTab");
    const ptLbl = document.getElementById("biMdlParentTabLbl");
    pSel?.addEventListener("change", () => {
      const pid = pSel.value;
      if (ptLbl) ptLbl.style.display = pid ? "" : "none";
      if (ptSel) {
        ptSel.style.display = pid ? "" : "none";
        if (pid) {
          const opts = getParentTabOpts(pid);
          ptSel.innerHTML = opts.map((tb) => `<option value="${esc(tb.key)}">${esc(tb.label || tb.key)}</option>`).join("");
        }
      }
    });

    // 绑定弹窗内页签容器与多级树动态管理事件
    const bindModalTabMgr = () => {
      const host = document.getElementById("biMdlCtrlSpecHost");
      if (!host) return;
      host.querySelector("#biMdlTreeSampleBtn")?.addEventListener("click", () => {
        const ta = host.querySelector("#biMdlTreeJson");
        if (!ta) return;
        const sample = [
          {
            id: "all",
            label: "全部场站",
            value: "",
            children: [
              {
                id: "st_hd",
                label: "华东主站",
                value: "华东",
                children: [
                  { id: "dev_inv101", label: "INV-101 逆变器", value: "华东" },
                  { id: "dev_pcs102", label: "PCS-102 储能变流器", value: "华东" },
                ],
              },
              {
                id: "st_hb",
                label: "华北主站",
                value: "华北",
                children: [
                  { id: "dev_trf201", label: "TRF-201 主变压器", value: "华北" },
                ],
              },
            ],
          },
        ];
        ta.value = JSON.stringify(sample, null, 2);
        showToast("已填入 3 级区域-站房-设备树示例", "ok");
      });
      host.querySelector("#biMdlTreeValidBtn")?.addEventListener("click", () => {
        const ta = host.querySelector("#biMdlTreeJson");
        if (!ta) return;
        try {
          const arr = JSON.parse(ta.value || "[]");
          if (!Array.isArray(arr)) throw new Error("根节点必须为 JSON 数组");
          let count = 0;
          let maxDepth = 0;
          const walk = (list, d) => {
            list.forEach((n) => {
              count += 1;
              if (d > maxDepth) maxDepth = d;
              if (Array.isArray(n.children) && n.children.length) walk(n.children, d + 1);
            });
          };
          walk(arr, 1);
          showToast(`校验通过：共 ${maxDepth} 级，${count} 个节点`, "ok");
        } catch (err) {
          showToast(`JSON 格式有误：${err.message}`, "danger");
        }
      });
      host.querySelector("#biMdlTabSource")?.addEventListener("change", (e) => {
        w.style = { ...(w.style || {}), tabSource: e.target.value === "dataset" ? "dataset" : "manual" };
        host.innerHTML = this._buildCtrlSpecHtml(w, "biMdl");
        bindModalTabMgr();
      });
      host.querySelector("#biMdlTabDsCode")?.addEventListener("change", (e) => {
        w.dataConfig = { ...(w.dataConfig || {}), datasetCode: e.target.value };
        host.innerHTML = this._buildCtrlSpecHtml(w, "biMdl");
        bindModalTabMgr();
      });
      host.querySelector("#biMdlImportDsTabs")?.addEventListener("click", async () => {
        const dsCode = host.querySelector("#biMdlTabDsCode")?.value || w.dataConfig?.datasetCode;
        if (!dsCode) { showToast("请先选择数据集", "warn"); return; }
        w.dataConfig = { ...(w.dataConfig || {}), datasetCode: dsCode };
        w.style = { ...(w.style || {}), tabSource: "dataset", tabKeyField: host.querySelector("#biMdlTabKeyFld")?.value || "", tabLabelField: host.querySelector("#biMdlTabLblFld")?.value || "" };
        if (!this.datasetsMap[dsCode]) {
          try { this.datasetsMap[dsCode] = await api.queryDatasetByCode(dsCode, {}); } catch { /* ignore */ }
        }
        const resolved = resolveContainerTabs(w, this.datasetsMap);
        w.style.tabSource = "manual";
        w.style.tabs = resolved;
        w.style.activeTab = resolved[0]?.key || "tab_1";
        host.innerHTML = this._buildCtrlSpecHtml(w, "biMdl");
        bindModalTabMgr();
        showToast(`已导入 ${resolved.length} 个页签`, "ok");
      });
      host.querySelector("#biMdlAddManualTab")?.addEventListener("click", () => {
        const rowsBox = host.querySelector("#biMdlTabRows");
        if (!rowsBox) return;
        const n = rowsBox.querySelectorAll("[data-mtab-row]").length + 1;
        const div = document.createElement("div");
        div.style.cssText = "display:flex;gap:4px;align-items:center;";
        div.dataset.mtabRow = String(n - 1);
        div.innerHTML = `<input class="ctrl-input" data-mtab-lbl value="页签 ${n}" placeholder="页签名称" style="flex:1;min-width:0;" /><input class="ctrl-input mono" data-mtab-key value="tab_${n}" placeholder="key" style="width:92px;" /><button type="button" class="btn btn-xs btn-ghost" data-mtab-del style="color:var(--danger);" title="删除页签">✕</button>`;
        div.querySelector("[data-mtab-del]")?.addEventListener("click", () => {
          if (rowsBox.querySelectorAll("[data-mtab-row]").length <= 1) return;
          div.remove();
        });
        rowsBox.appendChild(div);
      });
      host.querySelectorAll("[data-mtab-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const rowsBox = host.querySelector("#biMdlTabRows");
          if (!rowsBox || rowsBox.querySelectorAll("[data-mtab-row]").length <= 1) return;
          btn.closest("[data-mtab-row]")?.remove();
        });
      });
    };
    bindModalTabMgr();

    // 绑定弹窗内写回启用开关与自动探测源表
    document.getElementById("biMdlEditEnabled")?.addEventListener("change", (e) => {
      const fBox = document.getElementById("biMdlEditFields");
      if (fBox) fBox.style.display = e.target.checked ? "" : "none";
    });
    document.getElementById("biMdlProbeWbMeta")?.addEventListener("click", async () => {
      const curDsCode = document.getElementById("biMdlDs")?.value || dc.datasetCode || "";
      if (!curDsCode) { showToast("请先为组件绑定数据集", "warn"); return; }
      try {
        const curTbl = document.getElementById("biMdlEditTbl")?.value?.trim() || "";
        const curPk = document.getElementById("biMdlEditPk")?.value?.trim() || "";
        const meta = await api.getDatasetWritebackMeta(curDsCode, curTbl, curPk);
        if (!meta.auto_writable) { showToast(meta.reason || "无法自动溯源源表，请手动填写目标表名", "warn"); return; }
        const enChk = document.getElementById("biMdlEditEnabled");
        if (enChk && !enChk.checked) { enChk.checked = true; const fb = document.getElementById("biMdlEditFields"); if (fb) fb.style.display = ""; }
        const tInp = document.getElementById("biMdlEditTbl");
        const pInp = document.getElementById("biMdlEditPk");
        if (tInp) tInp.value = meta.table_name || "";
        if (pInp && !pInp.value && meta.pk_field) pInp.value = meta.pk_field;
        showToast(`溯源成功：表 ${meta.table_name}（列: ${(meta.columns || []).slice(0, 6).join(",")}）`, "ok");
      } catch (err) {
        showToast(`探测失败: ${err.message}`, "danger");
      }
    });

    // 绑定策略页签：表单引用同步 & 行内预警规则表
    document.getElementById("biMdlSyncFromRpt")?.addEventListener("click", async () => {
      const rptId = Number(document.getElementById("biMdlSourceRpt")?.value || 0);
      if (!rptId) { showToast("请先选择一个上游表单模板", "info"); return; }
      try {
        const rpt = await api.getReport(rptId);
        const charts = (rpt?.config?.sheets || []).flatMap((sh) => sh.charts || []);
        const hit = charts.find((c) => c.type === w.type) || charts[0];
        if (!hit) { showToast("该表单中暂无可同步的图表组件", "info"); return; }
        this.snapshot("从上游表单同步组件配置");
        w.sourceReportId = rptId;
        w.title = hit.title || w.title;
        w.dataConfig = { ...(w.dataConfig || {}), datasetCode: hit.datasetCode || dc.datasetCode || "", xField: hit.xField || dc.xField || "", yField: hit.yField || dc.yField || "", valueField: hit.valueField || dc.valueField || "" };
        if (hit.style) w.style = { ...(w.style || {}), ...hit.style };
        await this.refreshData();
        this._openWidgetDataModal(w, "policy");
        showToast(`已从表单「${rpt.name}」同步最新组件配置`, "ok");
      } catch (err) {
        showToast(err.message || "同步失败", "danger");
      }
    });
    const syncDraftAlertsFromDom = () => {
      document.querySelectorAll("#biMdlAlertTbody tr[data-mal-i]").forEach((tr) => {
        const idx = Number(tr.dataset.malI);
        const it = draftAlerts[idx];
        if (!it) return;
        it.field = tr.querySelector('[data-mak="field"]')?.value?.trim() || "";
        it.op = tr.querySelector('[data-mak="op"]')?.value || "gt";
        it.value = Number(tr.querySelector('[data-mak="value"]')?.value) || 0;
        it.level = tr.querySelector('[data-mak="level"]')?.value || "warn";
        it.label = tr.querySelector('[data-mak="label"]')?.value?.trim() || "告警";
      });
    };
    const repaintAlerts = () => {
      const tb = document.getElementById("biMdlAlertTbody");
      if (!tb) return;
      tb.innerHTML = renderAlertRowsHtml();
      tb.querySelectorAll("[data-mal-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDraftAlertsFromDom();
          draftAlerts.splice(Number(btn.dataset.malDel), 1);
          repaintAlerts();
        });
      });
    };
    repaintAlerts();
    document.getElementById("biMdlAlAdd")?.addEventListener("click", () => {
      syncDraftAlertsFromDom();
      draftAlerts.push({ field: defAlertFld, op: "gt", value: draftAlerts.length ? 95 : 80, level: draftAlerts.length ? "crit" : "warn", label: draftAlerts.length ? "严重" : "警告" });
      repaintAlerts();
    });
    document.getElementById("biMdlAlClear")?.addEventListener("click", () => {
      draftAlerts.length = 0;
      repaintAlerts();
    });

    const renderConnRows = (scope = "all") => {
      const tb = document.getElementById("biMdlConnTbody");
      if (!tb) return;
      const list = scope === "out" ? outIx : scope === "in" ? inIx : [...outIx, ...inIx];
      tb.innerHTML = list.length
        ? list.map(({ r: ix, idx, dir }) => {
            const isOut = dir === "out";
            const peerName = isOut ? widgetNameOf(ix.targetId) : widgetNameOf(ix.sourceId);
            return `<tr>
              <td><span class="badge ${isOut ? "badge-accent" : "badge-ok"}">${isOut ? "↗ 出" : "↙ 入"}</span></td>
              <td>${esc(peerName)}</td>
              <td class="mono"><b>${esc(ix.signal)}</b></td>
              <td title="${esc(ix.slot)}">${esc(slotLabelOf(ix.slot))}</td>
              <td class="mono" style="font-size:10.5px;">${ix.condition?.op ? `[${esc(ix.condition.op)} ${esc(ix.condition.right)}] ` : ""}${esc(paramBrief(ix))}</td>
              <td>
                <span class="row-actions">
                  <button type="button" class="btn btn-xs btn-ghost" data-mdl-edit="${isOut ? `out:${idx}` : `in:${esc(ix.sourceId)}:${idx}`}">改</button>
                  <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-mdl-ix-del="${esc(ix.id)}">删</button>
                </span>
              </td>
            </tr>`;
          }).join("")
        : '<tr><td colspan="6" class="empty-cell">—</td></tr>';

      tb.querySelectorAll("[data-mdl-edit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const parts = btn.dataset.mdlEdit.split(":");
          const onDone = () => this._openWidgetDataModal(w, "connect");
          if (parts[0] === "out") {
            this.openAddInteractionModal(w, Number(parts[1]), "", "", { onDone });
          } else {
            const sw = this.widgets.find((x) => x.id === parts[1]);
            if (sw) this.openAddInteractionModal(sw, Number(parts[2]), "", "", { onDone });
          }
        });
      });
      tb.querySelectorAll("[data-mdl-ix-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.snapshot("删除联动规则");
          this.dashboard.config.interactions = allIx.filter((r) => r.id !== btn.dataset.mdlIxDel);
          this.renderInspector();
          if (this.wireViewMode) this.renderCanvas();
          this._openWidgetDataModal(w, "connect");
        });
      });
    };
    renderConnRows("all");

    document.querySelectorAll("#biMdlConnScope [data-conn-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#biMdlConnScope [data-conn-scope]").forEach((b) => b.classList.toggle("active", b === btn));
        renderConnRows(btn.dataset.connScope);
      });
    });
    document.getElementById("biMdlAddIx")?.addEventListener("click", () =>
      this.openAddInteractionModal(w, null, "", "", { onDone: () => this._openWidgetDataModal(w, "connect") })
    );
    document.getElementById("biMdlOpenAllIx")?.addEventListener("click", () => this.openInteractionsOverviewModal(w.id));
    document.querySelectorAll("[data-mdl-sig-add]").forEach((btn) => {
      btn.addEventListener("click", () =>
        this.openAddInteractionModal(w, null, btn.dataset.mdlSigAdd, "", { onDone: () => this._openWidgetDataModal(w, "connect") })
      );
    });

    const bindTableBtns = () => {
      document.getElementById("biMdlColsAll")?.addEventListener("click", () => {
        document.querySelectorAll('#biMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = true; });
      });
      document.getElementById("biMdlColsNone")?.addEventListener("click", () => {
        document.querySelectorAll('#biMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = false; });
      });
      const bmSel = document.getElementById("biMdlGeoBasemap");
      bmSel?.addEventListener("change", () => {
        const v = bmSel.value;
        const setD = (id, show) => { const el = document.getElementById(id); if (el) el.style.display = show ? "" : "none"; };
        setD("biMdlPmFileLbl", v === "protomaps_offline");
        setD("biMdlPmFile", v === "protomaps_offline");
        setD("biMdlPmUrlLbl", v === "protomaps_online");
        setD("biMdlPmUrl", v === "protomaps_online");
      });
      const tsTb = document.getElementById("biMdlTsSeriesTbody");
      tsTb?.querySelectorAll("[data-tsc-del]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (tsTb.querySelectorAll("tr").length <= 1) return;
          btn.closest("tr")?.remove();
        });
      });
      document.getElementById("biMdlTsAddSeries")?.addEventListener("click", () => {
        if (!tsTb) return;
        const firstTr = tsTb.querySelector("tr");
        if (!firstTr) return;
        const clone = firstTr.cloneNode(true);
        const palette = ["#38BDF8", "#F59E0B", "#34D399", "#A855F7", "#F43F5E"];
        const nextCol = palette[tsTb.querySelectorAll("tr").length % palette.length];
        const cInp = clone.querySelector("[data-tsc-col]");
        const pcInp = clone.querySelector("[data-tsc-pcol]");
        if (cInp) cInp.value = nextCol;
        if (pcInp) pcInp.value = nextCol;
        const tInp = clone.querySelector("[data-tsc-t]");
        if (tInp) tInp.value = `曲线 ${tsTb.querySelectorAll("tr").length + 1}`;
        clone.querySelector("[data-tsc-del]")?.addEventListener("click", () => {
          if (tsTb.querySelectorAll("tr").length <= 1) return;
          clone.remove();
        });
        tsTb.appendChild(clone);
      });
    };
    bindTableBtns();

    const dsSel = document.getElementById("biMdlDs");
    const fieldArea = document.getElementById("biMdlFieldArea");
    dsSel?.addEventListener("change", () => {
      if (fieldArea) {
        fieldArea.innerHTML = renderFieldsHtml(dsSel.value, true);
        bindTableBtns();
      }
    });
    document.getElementById("biMdlCancel")?.addEventListener("click", () => this.ctx.closeModal?.());
    {
      const urlInp = document.getElementById("biMdlUrl");
      const fileInp = document.getElementById("biMdlImgFile");
      const prevBox = document.getElementById("biMdlImgPreview");
      const syncBiImgPrev = (src, label) => {
        if (!prevBox) return;
        prevBox.innerHTML = src
          ? `<img src="${esc(src)}" style="max-height:82px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${esc(label || "")}</span>`
          : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`;
      };
      document.getElementById("btnBiMdlPickImg")?.addEventListener("click", () => fileInp?.click());
      document.getElementById("btnBiMdlImgTx")?.addEventListener("click", () => {
        const curU = (urlInp?.dataset?.dataUrl || urlInp?.value || dc.url || st.url || "").trim();
        w.dataConfig = w.dataConfig || {};
        w.style = w.style || {};
        if (curU) { w.dataConfig.url = curU; w.style.url = curU; }
        this.ctx.closeModal?.();
        this._startBiImageInlineEdit(w);
      });
      document.getElementById("btnBiMdlClearImg")?.addEventListener("click", () => {
        if (urlInp) { urlInp.value = ""; urlInp.dataset.dataUrl = ""; urlInp.placeholder = "https://... 或点击右侧从本地加载"; }
        syncBiImgPrev("", "");
      });
      urlInp?.addEventListener("input", () => {
        if (urlInp.dataset.dataUrl) urlInp.dataset.dataUrl = "";
        const v = urlInp.value.trim();
        syncBiImgPrev(v, v ? "云端 / 站内 URL" : "");
      });
      fileInp?.addEventListener("change", (ev) => {
        const f = ev.target.files?.[0];
        if (!f) return;
        if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          if (urlInp) {
            urlInp.value = "";
            urlInp.dataset.dataUrl = dataUrl;
            urlInp.placeholder = `[本地图片] ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
          }
          syncBiImgPrev(dataUrl, `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`);
          showToast(`已从本地加载 ${f.name}`, "ok");
        };
        reader.readAsDataURL(f);
        ev.target.value = "";
      });
    }
    document.getElementById("biMdlOk")?.addEventListener("click", async () => {
      this.snapshot("修改组件属性与配置");
      w.dataConfig = w.dataConfig || {};
      w.style = w.style || {};
      w.title = document.getElementById("biMdlTitle")?.value ?? w.title;
      const shVal = document.getElementById("biMdlShowHdr")?.value || "auto";
      if (shVal === "show") w.style.showHeader = true;
      else if (shVal === "hide") w.style.showHeader = false;
      else delete w.style.showHeader;
      w.x = Number(document.getElementById("biMdlX")?.value ?? w.x) || 0;
      w.y = Number(document.getElementById("biMdlY")?.value ?? w.y) || 0;
      w.w = Math.max(80, Number(document.getElementById("biMdlW")?.value ?? w.w) || 200);
      w.h = Math.max(36, Number(document.getElementById("biMdlH")?.value ?? w.h) || 120);
      w.style.frame = document.getElementById("biMdlFrame")?.value || "";
      if (document.getElementById("biMdlGridCols")) w.gridCols = Number(document.getElementById("biMdlGridCols").value) || 0;
      if (document.getElementById("biMdlColSpan")) w.colSpan = Number(document.getElementById("biMdlColSpan").value) || 0;
      w.refreshSec = Number(document.getElementById("biMdlRefreshSec")?.value || 0);
      w.sourceReportId = Number(document.getElementById("biMdlSourceRpt")?.value || 0);

      // 保存快捷参数联动
      const ltEl = document.getElementById("biMdlLinkTrigger");
      if (ltEl) w.dataConfig.linkParam = ltEl.value.trim();
      const lgEl = document.getElementById("biMdlLinkTargets");
      if (lgEl) w.dataConfig.linkTargets = lgEl.value.split(",").map((s) => s.trim()).filter(Boolean);

      // 保存容器归属
      if (pSel) {
        const nextPid = pSel.value;
        if (nextPid) {
          const pObj = containers.find((c) => c.id === nextPid);
          const changedParent = w.parentId !== nextPid;
          w.parentId = nextPid;
          w.parentTab = ptSel?.value || this._getContainerActiveTab(pObj);
          if (changedParent) {
            if (pObj?.type === "ctrl_layout_box") {
              this._applyLayoutBoxInsertOrder(nextPid, w.id, this.widgets.filter((x) => x.parentId === nextPid && x.id !== w.id).length);
              w.x = 0;
              w.y = 0;
            } else {
              const contEl = document.querySelector(`#biCanvas .bi-widget[data-wid="${nextPid}"]`);
              const bodyEl = contEl?.querySelector(":scope > .qct-body") || contEl || null;
              this._fitWidgetIntoContainer(w, pObj, bodyEl, 12, 12);
            }
          }
        } else if (w.parentId) {
          delete w.parentId;
          delete w.parentTab;
          delete w.layoutOrder;
        }
      }

      // 保存 Qt 控件/容器专属属性
      if (isCtrlWidget) {
        this._readCtrlSpecFromDom(w, modalRoot, "biMdl");
      }

      if (["title", "marquee"].includes(w.type)) {
        const txt = document.getElementById("biMdlText")?.value ?? "";
        w.dataConfig.text = txt;
        w.style.text = txt;
        const fsEl = document.getElementById("biMdlFontSize");
        if (fsEl) w.style.fontSize = Number(fsEl.value) || 18;
      } else if (["image", "iframe"].includes(w.type)) {
        const urlEl = document.getElementById("biMdlUrl");
        const u = (urlEl?.dataset?.dataUrl || urlEl?.value || "").trim();
        const urlChanged = u !== String(w.dataConfig.url || w.style.url || "");
        w.dataConfig.url = u;
        w.style.url = u;
        const fitEl = document.getElementById("biMdlFit");
        if (fitEl) w.style.fit = fitEl.value || "contain";
        if (w.type === "image" && u && (urlChanged || !w.style.naturalWidth)) {
          delete w.style.naturalWidth;
          delete w.style.naturalHeight;
          await this._applyScreenImageBoxSize(w);
        }
      } else if (w.type === "decoration") {
        w.style.text = document.getElementById("biMdlDecoText")?.value ?? "";
        w.style.subText = document.getElementById("biMdlDecoSub")?.value ?? "";
        const dcol = document.getElementById("biMdlDecoCol")?.value;
        const dacc = document.getElementById("biMdlDecoAcc")?.value;
        if (dcol) w.style.color = dcol;
        if (dacc) w.style.accentColor = dacc;
      } else if (w.type === "page_nav") {
        w.style.navStyle = document.getElementById("biMdlNavStyle")?.value || "capsule";
        w.style.align = document.getElementById("biMdlNavAlign")?.value || "center";
      } else if (w.type === "peak_bar") {
        const tc = document.getElementById("biMdlPeakTop")?.value;
        const bc = document.getElementById("biMdlPeakBot")?.value;
        if (tc) w.style.topColor = tc;
        if (bc) w.style.bottomColor = bc;
      } else if (w.type === "quad_kpi") {
        w.style.centerLabel = document.getElementById("biMdlQuadLabel")?.value?.trim() || "总计";
        w.style.unit = document.getElementById("biMdlQuadUnit")?.value?.trim() || "";
      } else if (w.type === "alert_feed") {
        w.dataConfig.levelField = document.getElementById("biMdlAlertLevelFld")?.value?.trim() || "";
        w.style.maxRows = Math.max(2, Math.min(50, Number(document.getElementById("biMdlAlertMaxRows")?.value || 8)));
        w.style.autoScroll = Boolean(document.getElementById("biMdlAlertScroll")?.checked);
      } else if (w.type === "viz_tv_chart") {
        w.style.tvMode = document.getElementById("biMdlTvMode")?.value || "area";
      } else if (w.type === "ec_regression") {
        w.style.regMethod = document.getElementById("biMdlRegMethod")?.value || "linear";
      } else if (w.type === "scada_flow") {
        w.style.scadaPreset = document.getElementById("biMdlScadaPreset")?.value || "energy_station";
      } else if (w.type === "viz_hls_video") {
        w.style.streamUrl = document.getElementById("biMdlHlsUrl")?.value?.trim() || "";
        w.style.camLabel = document.getElementById("biMdlHlsCam")?.value?.trim() || "";
      }

      if (showDataTab) {
        const nextDs = dsSel?.value || "";
        if (!nextDs && !isCtrlWidget && w.type !== "shape") {
          showToast("请先选择一个有效数据集", "err");
          return;
        }
        w.dataConfig.datasetCode = nextDs;
        w.dataConfig.drillReportCode = document.getElementById("biMdlDrillRpt")?.value || "";
        w.dataConfig.drillParamName = document.getElementById("biMdlDrillParam")?.value?.trim() || "";
        if (isGeoEngineWidget(w.type)) {
          w.style.basemap = document.getElementById("biMdlGeoBasemap")?.value || "offline_vector";
          w.style.pmtilesFile = document.getElementById("biMdlPmFile")?.value || "";
          w.style.pmtilesUrl = document.getElementById("biMdlPmUrl")?.value?.trim() || "";
          w.style.pitch = Number(document.getElementById("biMdlGeoPitch")?.value || 0);
          w.style.extruded = w.style.pitch > 0;
          w.style.colorScheme = document.getElementById("biMdlGeoScheme")?.value || "cyan_blue";
          const gKind = getGeoGeomKind(w.type);
          if (gKind === "point") {
            w.dataConfig.lonField = document.getElementById("biMdlGeoLon")?.value || "";
            w.dataConfig.latField = document.getElementById("biMdlGeoLat")?.value || "";
          } else if (gKind === "arc") {
            w.dataConfig.srcLonField = document.getElementById("biMdlGeoSLon")?.value || "";
            w.dataConfig.srcLatField = document.getElementById("biMdlGeoSLat")?.value || "";
            w.dataConfig.dstLonField = document.getElementById("biMdlGeoDLon")?.value || "";
            w.dataConfig.dstLatField = document.getElementById("biMdlGeoDLat")?.value || "";
          } else {
            w.dataConfig.geoField = document.getElementById("biMdlGeoField")?.value || "";
            const hEl = document.getElementById("biMdlGeoHeight");
            if (hEl) w.dataConfig.heightField = hEl.value || "";
          }
          w.dataConfig.valueField = document.getElementById("biMdlGeoVal")?.value || "";
          w.dataConfig.nameField = document.getElementById("biMdlGeoName")?.value || "";
        } else if (w.type === "ts_curve") {
          w.dataConfig.timeField = document.getElementById("biMdlTsTimeFld")?.value || "ts_time";
          w.dataConfig.granularityField = document.getElementById("biMdlTsGranFld")?.value || "";
          w.style.rowLayout = document.getElementById("biMdlTsRowLayout")?.value || "auto";
          w.style.wideTickStyle = document.getElementById("biMdlTsTickStyle")?.value || "start";
          w.style.widePointPrefix = document.getElementById("biMdlTsWidePrefix")?.value || "";
          w.style.wideCountField = document.getElementById("biMdlTsWideCountFld")?.value || "";
          const defCntRaw = Number(document.getElementById("biMdlTsWideDefCnt")?.value);
          w.style.wideDefaultCount = Number.isInteger(defCntRaw) && defCntRaw > 0 ? defCntRaw : 0;
          const keysStr = document.getElementById("biMdlTsWideKeys")?.value?.trim() || "";
          w.style.wideKeyFields = keysStr ? keysStr.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : [];
          const lblsStr = document.getElementById("biMdlTsWideLabels")?.value?.trim() || "";
          w.style.wideLabelFields = lblsStr ? lblsStr.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : [];
          w.style.bandMode = document.getElementById("biMdlTsBandMode")?.value || "auto";
          const bpStr = document.getElementById("biMdlTsBandPrefixes")?.value?.trim() || "";
          w.style.bandPrefixes = bpStr ? bpStr.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : [];
          w.style.bandTypeField = document.getElementById("biMdlTsBandTypeFld")?.value || "";
          w.style.granularity = document.getElementById("biMdlTsGran")?.value || "day";
          w.style.displayMode = document.getElementById("biMdlTsMode")?.value || "area";
          const nextSeries = [];
          document.querySelectorAll("#biMdlTsSeriesTbody tr").forEach((tr) => {
            const field = tr.querySelector("[data-tsc-f]")?.value || "";
            if (!field) return;
            nextSeries.push({
              field,
              title: tr.querySelector("[data-tsc-t]")?.value?.trim() || field,
              seriesType: tr.querySelector("[data-tsc-type]")?.value || "line",
              yAxisIndex: Number(tr.querySelector("[data-tsc-axis]")?.value || 0),
              color: tr.querySelector("[data-tsc-col]")?.value || "#38BDF8",
              lineWidth: Number(tr.querySelector("[data-tsc-lw]")?.value || 2),
              lineStyle: tr.querySelector("[data-tsc-ls]")?.value || "solid",
              pointShape: tr.querySelector("[data-tsc-ps]")?.value || "circle",
              pointSize: Number(tr.querySelector("[data-tsc-psz]")?.value || 3.5),
              pointColor: tr.querySelector("[data-tsc-pcol]")?.value || "#38BDF8",
              areaFill: Boolean(tr.querySelector("[data-tsc-area]")?.checked),
              stack: Boolean(tr.querySelector("[data-tsc-stack]")?.checked),
              editable: true,
            });
          });
          if (nextSeries.length) w.style.series = nextSeries;
        } else if (w.type === "shape") {
          w.style.shapeType = document.getElementById("biMdlShapeType")?.value || "rect";
          w.style.bg = document.getElementById("biMdlShapeNoFill")?.checked ? "none" : (document.getElementById("biMdlShapeBg")?.value || "#2563EB");
          w.style.borderColor = document.getElementById("biMdlShapeBorder")?.value || "#38BDF8";
          w.style.borderStyle = document.getElementById("biMdlShapeBStyle")?.value || "solid";
          w.style.borderWidth = Number(document.getElementById("biMdlShapeBW")?.value ?? 2);
          w.style.rotate = Number(document.getElementById("biMdlShapeRot")?.value || 0);
          w.style.text = document.getElementById("biMdlShapeText")?.value ?? "";
          w.style.color = document.getElementById("biMdlShapeColor")?.value || "#E2E8F0";
        } else if (w.type === "xy_curve") {
          w.style.xyLayout = document.getElementById("biMdlXyLayout")?.value || "auto";
          w.style.smooth = document.getElementById("biMdlXySmooth")?.value !== "0";
          w.style.xyXPrefix = document.getElementById("biMdlXyXPref")?.value?.trim() || "";
          w.style.xyYPrefix = document.getElementById("biMdlXyYPref")?.value?.trim() || "";
          w.style.xyCountField = document.getElementById("biMdlXyCntFld")?.value || "";
          const xyd = Number(document.getElementById("biMdlXyDefCnt")?.value);
          w.style.xyDefaultCount = Number.isInteger(xyd) && xyd > 0 ? xyd : 0;
          w.style.xyXTitle = document.getElementById("biMdlXyXTitle")?.value?.trim() || "";
          w.style.xyYTitle = document.getElementById("biMdlXyYTitle")?.value?.trim() || "";
          const xyl = document.getElementById("biMdlXyLabels")?.value?.trim() || "";
          w.style.xyLabelFields = xyl ? xyl.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : [];
        } else if (["kpi", "gauge", "liquid"].includes(w.type)) {
          w.dataConfig.valueField = document.getElementById("biMdlValField")?.value || "";
          w.style.agg = document.getElementById("biMdlAgg")?.value || "sum";
          w.style.unit = document.getElementById("biMdlUnit")?.value ?? "";
          const maxEl = document.getElementById("biMdlMax");
          if (maxEl) w.style.max = Number(maxEl.value) || 100;
          const varEl = document.getElementById("biMdlVariant");
          if (varEl) w.style.variant = varEl.value || "standard";
        } else if (w.type === "table") {
          const checked = [...document.querySelectorAll('#biMdlColsGrid input[type="checkbox"]:checked')].map((c) => c.value);
          if (!checked.length) {
            showToast("请至少勾选 1 个展示列", "err");
            return;
          }
          w.dataConfig.columns = checked;
          w.style.autoScroll = document.getElementById("biMdlAutoScroll")?.value === "1";
          w.style.richCells = document.getElementById("biMdlRichCells")?.value === "1";
        } else if (w.type === "filter") {
          const xf = document.getElementById("biMdlXField")?.value || "";
          w.dataConfig.xField = xf;
          w.dataConfig.paramName = xf;
        } else if (!isCtrlWidget) {
          w.dataConfig.xField = document.getElementById("biMdlXField")?.value || "";
          w.dataConfig.yField = document.getElementById("biMdlYField")?.value || "";
          const y2El = document.getElementById("biMdlYField2");
          if (y2El) w.dataConfig.yField2 = y2El.value || "";
          const stackEl = document.getElementById("biMdlStackPct");
          if (stackEl) w.style.stackPct = stackEl.value === "1";
          const mmEl = document.getElementById("biMdlMindmapLayout");
          if (mmEl) w.style.mindmapLayout = mmEl.value || "orthogonal";
          const geoEl = document.getElementById("biMdlGeoCode");
          if (geoEl) w.dataConfig.geoMapCode = geoEl.value || "";
        }

        // 保存数据修改与原路径回写配置
        if (canConfigWriteback) {
          const nextEc = (w.editConfig = w.editConfig || {});
          nextEc.enabled = Boolean(document.getElementById("biMdlEditEnabled")?.checked);
          nextEc.scope = document.getElementById("biMdlEditScope")?.value || "all";
          nextEc.tableName = document.getElementById("biMdlEditTbl")?.value?.trim() || "";
          nextEc.pkField = document.getElementById("biMdlEditPk")?.value?.trim() || "";
          nextEc.editableFields = (document.getElementById("biMdlEditCols")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
          nextEc.editableKeys = (document.getElementById("biMdlEditKeys")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
          const minV = document.getElementById("biMdlEditMin")?.value ?? "";
          const maxV = document.getElementById("biMdlEditMax")?.value ?? "";
          const stepV = document.getElementById("biMdlEditStep")?.value ?? "";
          nextEc.minVal = minV === "" ? null : Number(minV);
          nextEc.maxVal = maxV === "" ? null : Number(maxV);
          nextEc.step = stepV === "" ? null : Number(stepV);
          const dcChk = document.getElementById("biMdlEditDragCurve");
          if (dcChk) nextEc.dragCurve = dcChk.checked;
          nextEc.requireReason = Boolean(document.getElementById("biMdlEditReason")?.checked);
          nextEc.requireApproval = Boolean(document.getElementById("biMdlEditApproval")?.checked);
        }

        if (nextDs && !this.datasetsMap[nextDs]) {
          try { this.datasetsMap[nextDs] = await api.queryDatasetByCode(nextDs, {}); } catch { /* ignore */ }
        }
      }

      // 保存行内多级阈值预警规则
      syncDraftAlertsFromDom();
      w.alertRules = draftAlerts.filter((r) => Number.isFinite(Number(r.value)));

      this.ctx.closeModal?.();
      this.renderCanvas();
      this.renderLayers();
      this.renderInspector();
      this._syncWidgetRefreshTimers();
      showToast("组件全部配置已更新", "ok");
    });
  }

  /** 检查本大屏所有页面组件的数据源有效性、字段存在性与类型匹配合规性 */
  async runDataHealthCheck() {
    if (!this.dashboard || !this.ctx.openModal) return;
    const datasets = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const dsMap = new Map(datasets.map((d) => [d.code, d]));
    const usedCodes = new Set();
    const dsLocMap = {};
    const issues = [];
    const pages = Array.isArray(this.pages) && this.pages.length ? this.pages : [{ name: "主页面", widgets: this.widgets || [] }];
    const allWidgetIds = new Set();
    pages.forEach((p) => (p.widgets || []).forEach((w) => allWidgetIds.add(w.id)));
    const decoTypes = new Set(["title", "clock", "marquee", "image", "iframe", "decoration"]);

    pages.forEach((pg, pi) => {
      const pgName = pg.name || `第${pi + 1}页`;
      (pg.widgets || []).forEach((w) => {
        if (decoTypes.has(w.type)) return;
        if (String(w.type || "").startsWith("ctrl_") && w.style?.valueMode !== "db" && w.style?.tabSource !== "dataset") return;
        const dc = w.dataConfig || {};
        const st = w.style || {};
        const loc = { pageIndex: pi, widgetId: w.id };
        const wLabel = `${pages.length > 1 ? `${pgName} · ` : ""}${w.title || w.type} (${w.id})`;
        const dsCode = dc.datasetCode || "";
        if (!dsCode) {
          issues.push({ level: "error", location: wLabel, category: "未绑定数据集", message: "组件尚未绑定数据集，请双击组件选择有效数据源。", locate: loc });
          return;
        }
        usedCodes.add(dsCode);
        if (!dsLocMap[dsCode]) dsLocMap[dsCode] = loc;
        const ds = dsMap.get(dsCode);
        if (!ds) {
          issues.push({ level: "error", location: wLabel, category: "数据集不存在", message: `引用的数据集「${dsCode}」不存在，请双击组件重新选择。`, locate: loc });
          return;
        }
        const fSet = new Set(ds.fields || []);
        const meta = ds.field_meta || {};

        if (isGeoEngineWidget(w.type) || w.type === "ts_curve") {
          return;
        } else if (["kpi", "gauge", "liquid"].includes(w.type)) {
          const vf = dc.valueField || "";
          if (!vf) {
            issues.push({ level: "error", location: wLabel, category: "数值字段缺失", message: "单值指标组件未选择数值字段，请双击组件配置。", locate: loc });
          } else if (fSet.size && !fSet.has(vf)) {
            issues.push({ level: "error", location: wLabel, category: "字段不存在", message: `数值字段「${vf}」不在数据集「${ds.name}」中。`, locate: loc });
          } else if (meta[vf]?.role === "dimension" && (st.agg || "sum") !== "count") {
            issues.push({
              level: "warn",
              location: wLabel,
              category: "单值组件绑定维度字段",
              message: `字段「${vf}」为文本/维度角色，使用 ${(st.agg || "sum").toUpperCase()} 聚合可能输出 0，建议改选数值字段或切换为 COUNT。`,
              locate: loc,
            });
          }
        } else if (w.type === "table") {
          const cols = Array.isArray(dc.columns) ? dc.columns : [];
          if (!cols.length) {
            issues.push({ level: "error", location: wLabel, category: "表格未配置列", message: "明细表格未勾选任何展示列，请双击组件勾选字段。", locate: loc });
          } else {
            cols.forEach((col) => {
              if (fSet.size && !fSet.has(col)) {
                issues.push({ level: "error", location: wLabel, category: "表格列不存在", message: `展示列「${col}」不在数据集「${ds.name}」中，请双击重新勾选。`, locate: loc });
              }
            });
          }
        } else if (w.type === "filter") {
          const xf = dc.xField || dc.paramName || "";
          if (!xf || (fSet.size && !fSet.has(xf))) {
            issues.push({ level: "error", location: wLabel, category: "筛选字段无效", message: `筛选字段「${xf || "空"}」不存在于数据集「${ds.name}」中。`, locate: loc });
          }
        } else {
          const xf = dc.xField || "";
          const yf = dc.yField || "";
          if (!xf || (fSet.size && !fSet.has(xf))) {
            issues.push({ level: "error", location: wLabel, category: "X轴字段无效", message: `维度/X轴字段「${xf || "空"}」不存在于数据集「${ds.name}」中。`, locate: loc });
          }
          if (!yf || (fSet.size && !fSet.has(yf))) {
            issues.push({ level: "error", location: wLabel, category: "Y轴字段无效", message: `指标/Y轴字段「${yf || "空"}」不存在于数据集「${ds.name}」中。`, locate: loc });
          }
          if (xf && yf && xf === yf) {
            issues.push({ level: "warn", location: wLabel, category: "X/Y轴字段重复", message: `X轴与Y轴同时选择了「${xf}」，建议分别绑定维度和指标字段。`, locate: loc });
          }
          if (dc.yField2 && fSet.size && !fSet.has(dc.yField2)) {
            issues.push({ level: "error", location: wLabel, category: "Y2字段不存在", message: `第二指标字段「${dc.yField2}」不在数据集「${ds.name}」中。`, locate: loc });
          }
          if (w.type === "combo" && !dc.yField2) {
            issues.push({ level: "warn", location: wLabel, category: "双轴图缺第二指标", message: "双轴组合图尚未配置第二指标 Y2，建议双击补充或改用单轴柱图。", locate: loc });
          }
        }

        if (Array.isArray(dc.linkTargets)) {
          dc.linkTargets.filter(Boolean).forEach((tid) => {
            if (!allWidgetIds.has(tid)) {
              issues.push({ level: "warn", location: wLabel, category: "联动目标不存在", message: `联动目标组件「${tid}」已删除或不存在，请检查联动配置。`, locate: loc });
            }
          });
        }
      });
    });

    await runBindingDiagnosticsAndShow({
      openModal: this.ctx.openModal,
      closeModal: this.ctx.closeModal,
      title: `大屏数据源健康检查 · ${this.dashboard?.name || ""}`,
      usedDatasetCodes: [...usedCodes],
      datasets,
      activeScene: this.ctx.getActiveScene ? this.ctx.getActiveScene() : "",
      issues,
      datasetLocateMap: dsLocMap,
      onLocate: (it) => {
        const loc = it?.locate;
        if (!loc) return;
        if (typeof loc.pageIndex === "number" && loc.pageIndex >= 0 && loc.pageIndex < (this.pages?.length || 1) && loc.pageIndex !== this.activePageIdx) {
          this.activePageIdx = loc.pageIndex;
          this.renderPageTabs?.();
        }
        this.multiSelected.clear();
        this.selectedId = loc.widgetId;
        document.getElementById("screenDesignerShell")?.classList.remove("hide-right");
        this.renderCanvas();
        this.renderLayers();
        this.renderInspector();
        requestAnimationFrame(() => {
          const el = document.querySelector(`#biCanvas .bi-widget[data-wid="${CSS.escape(loc.widgetId)}"]`);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
            el.classList.remove("hc-locate-pulse");
            void el.offsetWidth;
            el.classList.add("hc-locate-pulse");
            setTimeout(() => el.classList.remove("hc-locate-pulse"), 2000);
          }
        });
        showToast(`已定位到组件：${it.location || loc.widgetId}`, "info");
      },
    });
  }
}
