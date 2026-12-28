/**
 * v18.0 Qt Signal-Slot 响应式交互运行时引擎与 4 类 Qt 容器渲染器：
 * - 页面状态变量池 (vars) + 组件实时值 (widgetValues) + 模板插值 ({{vars.x}} / {{event.value}} / {{w_id.value}})
 * - 防环路 Signal -> Slot 事件总线（支持条件守卫、高危二次确认、局部精准刷新）
 * - 阻塞 (sync) / 非阻塞 (async) 后台受控指令、参数化数据库值修改、Web 消息 & SSE 站内实时广播
 * - 4 类 Qt 容器（QTabWidget / QGroupBox / QStackedWidget / QDialog）扁平 parentId+parentTab 逻辑挂载渲染
 */

import { api, showToast, openQuickFormModal } from "./api.js";
import { renderBiWidget } from "./charts.js";
import { t } from "./i18n.js";
import { CONTAINER_WIDGET_TYPES } from "./widget_library.js";

function _esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _resolveWidgetTitle(w, fallback = "") {
  const raw = String(w?.title || "").trim();
  if (raw) {
    if (raw.startsWith("bi.w.")) {
      const tr = t(raw);
      return tr && tr !== raw ? tr : (fallback || raw);
    }
    return raw;
  }
  return fallback;
}

function _getPath(obj, pathStr) {
  if (!obj || !pathStr) return undefined;
  return String(pathStr)
    .split(".")
    .reduce((acc, k) => (acc != null && typeof acc === "object" ? acc[k] : undefined), obj);
}

function _setPath(obj, pathStr, val) {
  if (!obj || !pathStr) return;
  const parts = String(pathStr).split(".").filter(Boolean);
  if (!parts.length) return;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (k === "__proto__" || k === "constructor" || k === "prototype") return;
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  const last = parts[parts.length - 1];
  if (last === "__proto__" || last === "constructor" || last === "prototype") return;
  cur[last] = val;
}

function _coerceVarValue(rawVal, type = "string") {
  if (type === "number") {
    if (rawVal === "" || rawVal === null || rawVal === undefined) return 0;
    const n = Number(rawVal);
    return Number.isFinite(n) ? n : 0;
  }
  if (type === "boolean") {
    if (typeof rawVal === "boolean") return rawVal;
    const s = String(rawVal ?? "").trim().toLowerCase();
    return !(s === "" || s === "false" || s === "0" || s === "no" || s === "off" || s === "null" || s === "undefined");
  }
  if (type === "json") {
    if (typeof rawVal === "object" && rawVal !== null) return rawVal;
    try { return JSON.parse(String(rawVal || "null")); } catch { return rawVal; }
  }
  return rawVal === undefined || rawVal === null ? "" : (typeof rawVal === "object" ? JSON.stringify(rawVal) : String(rawVal));
}

function _cloneSafe(v) {
  if (v === null || v === undefined || typeof v !== "object") return v;
  try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
}

const _GLOBAL_SESSION_KEY = "report_global_mem_vars_v1";

/** 全会话跨大屏/跨门户共享内存变量总线（单例，支持实时订阅与可选 sessionStorage 持久化） */
export function getGlobalMemoryBus() {
  if (globalThis.__REPORT_MEM_BUS) return globalThis.__REPORT_MEM_BUS;
  const persisted = {};
  try {
    if (typeof sessionStorage !== "undefined") {
      const raw = sessionStorage.getItem(_GLOBAL_SESSION_KEY);
      if (raw) Object.assign(persisted, JSON.parse(raw));
    }
  } catch { /* ignore */ }
  const bus = {
    vars: { ...persisted },
    persistedKeys: new Set(Object.keys(persisted)),
    listeners: new Set(),
    get(name) {
      return String(name || "").includes(".") ? _getPath(this.vars, name) : this.vars[name];
    },
    set(name, value, meta = {}) {
      const key = String(name || "").trim();
      if (!key) return;
      const oldValue = this.get(key);
      if (key.includes(".")) _setPath(this.vars, key, value);
      else this.vars[key] = value;
      if (meta.persist) {
        const rootKey = key.split(".")[0];
        this.persistedKeys.add(rootKey);
        this._flushSession();
      } else if (this.persistedKeys.has(key.split(".")[0])) {
        this._flushSession();
      }
      const evt = { scope: "global", name: key, value, oldValue, sourceRuntime: meta.sourceRuntime || null, source: meta.source || "" };
      this.listeners.forEach((fn) => {
        try { fn(evt); } catch { /* ignore */ }
      });
    },
    subscribe(fn) {
      if (typeof fn !== "function") return () => {};
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    },
    clearAll() {
      Object.keys(this.vars).forEach((k) => delete this.vars[k]);
      this.persistedKeys.clear();
      try { if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(_GLOBAL_SESSION_KEY); } catch { /* ignore */ }
    },
    _flushSession() {
      try {
        if (typeof sessionStorage === "undefined") return;
        const dump = {};
        this.persistedKeys.forEach((k) => {
          if (Object.prototype.hasOwnProperty.call(this.vars, k)) dump[k] = this.vars[k];
        });
        sessionStorage.setItem(_GLOBAL_SESSION_KEY, JSON.stringify(dump));
      } catch { /* ignore */ }
    },
  };
  globalThis.__REPORT_MEM_BUS = bus;
  return bus;
}

function _normalizeVarSchema(config = {}) {
  const raw = config?.varSchema;
  const list = [];
  const seen = new Set();
  if (Array.isArray(raw)) {
    raw.forEach((it) => {
      const name = String(it?.name || it?.key || "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      list.push({
        name,
        type: ["string", "number", "boolean", "json"].includes(it.type) ? it.type : "string",
        scope: it.scope === "global" ? "global" : "screen",
        defaultValue: it.defaultValue !== undefined ? it.defaultValue : (config?.vars?.[name] ?? ""),
        persist: Boolean(it.persist),
        label: String(it.label || ""),
      });
    });
  } else if (raw && typeof raw === "object") {
    Object.entries(raw).forEach(([k, it]) => {
      const name = String(k || "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      list.push({
        name,
        type: ["string", "number", "boolean", "json"].includes(it?.type) ? it.type : "string",
        scope: it?.scope === "global" ? "global" : "screen",
        defaultValue: it?.defaultValue !== undefined ? it.defaultValue : (config?.vars?.[name] ?? ""),
        persist: Boolean(it?.persist),
        label: String(it?.label || ""),
      });
    });
  }
  Object.entries(config?.vars || {}).forEach(([k, v]) => {
    const name = String(k || "").trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    const inferredType = typeof v === "boolean" ? "boolean" : typeof v === "number" ? "number" : (v && typeof v === "object" ? "json" : "string");
    list.push({ name, type: inferredType, scope: "screen", defaultValue: _cloneSafe(v), persist: false, label: "" });
  });
  return list;
}

export function createScreenSharedState(config = {}) {
  const varSchema = _normalizeVarSchema(config);
  const vars = {};
  const varDefaults = {};
  const gBus = getGlobalMemoryBus();
  varSchema.forEach((meta) => {
    const defVal = _coerceVarValue(_cloneSafe(meta.defaultValue), meta.type);
    varDefaults[meta.name] = _cloneSafe(defVal);
    if (meta.scope === "global") {
      if (!Object.prototype.hasOwnProperty.call(gBus.vars, meta.name)) {
        gBus.vars[meta.name] = _cloneSafe(defVal);
        if (meta.persist) {
          gBus.persistedKeys.add(meta.name);
          gBus._flushSession();
        }
      }
    } else {
      vars[meta.name] = _cloneSafe(defVal);
    }
  });
  Object.entries(config?.vars || {}).forEach(([k, v]) => {
    const meta = varSchema.find((m) => m.name === k);
    if (meta?.scope === "global") return;
    if (!Object.prototype.hasOwnProperty.call(vars, k)) {
      vars[k] = _cloneSafe(v);
      varDefaults[k] = _cloneSafe(v);
    }
  });
  return {
    vars,
    varSchema,
    varDefaults,
    varHistory: [],
    widgetValues: {},
    widgetLogs: {},
    widgetFlags: {},
    actionDisabled: {},
    proxyFilters: {},
    stateMachine: config?.stateMachine ? JSON.parse(JSON.stringify(config.stateMachine)) : null,
    pageHistory: [],
    pendingPageCalls: [],
    dialogStack: [],
    dialogContexts: {},
    activePageIdx: 0,
  };
}

export class ScreenRuntime {
  constructor(opts = {}) {
    this.config = opts.config || {};
    this.widgets = opts.widgets || [];
    this.datasetsMap = opts.datasetsMap || {};
    this.canvasEl = opts.canvasEl || null;
    this.dashboardId = opts.dashboardId || null;
    this.draftConfig = opts.draftConfig || null;
    this.onSwitchScreenPage = opts.onSwitchScreenPage || null;
    this.onNavigate = opts.onNavigate || null;
    this.confirmDanger = opts.confirmDanger || null;
    this.interactive = opts.interactive !== false;
    this.allowActions = opts.allowActions !== false;
    this.onDataRefreshed = opts.onDataRefreshed || null;

    // 支持跨子页共享持久态：切页不丢 vars / widgetValues / widgetLogs / pageHistory / pendingPageCalls
    this.sharedState = opts.sharedState || createScreenSharedState(this.config);
    if (this.config.vars && typeof this.config.vars === "object") {
      Object.entries(this.config.vars).forEach(([k, v]) => {
        if (!Object.prototype.hasOwnProperty.call(this.sharedState.vars, k)) {
          this.sharedState.vars[k] = v;
        }
      });
    }
    this.vars = this.sharedState.vars;
    this.varSchema = Array.isArray(this.sharedState.varSchema) ? this.sharedState.varSchema : _normalizeVarSchema(this.config);
    this.sharedState.varSchema = this.varSchema;
    this.varDefaults = this.sharedState.varDefaults || {};
    this.sharedState.varDefaults = this.varDefaults;
    this.varHistory = Array.isArray(this.sharedState.varHistory) ? this.sharedState.varHistory : [];
    this.sharedState.varHistory = this.varHistory;
    this.globalBus = getGlobalMemoryBus();
    this._varMonitorListeners = new Set();
    this._unsubGlobalBus = null;
    this.widgetValues = this.sharedState.widgetValues;
    this.widgetLogs = this.sharedState.widgetLogs;
    this.widgetFlags = this.sharedState.widgetFlags;
    this.stateMachine = this.sharedState.stateMachine || this.config.stateMachine || null;
    this.sharedState.stateMachine = this.stateMachine;
    this.actions = Array.isArray(this.config.actions) ? this.config.actions : [];
    this.actionDisabled = this.sharedState.actionDisabled;
    this.proxyFilters = this.sharedState.proxyFilters;
    this.activePageIdx = Number(opts.activePageIdx ?? this.sharedState.activePageIdx ?? 0);
    this.sharedState.activePageIdx = this.activePageIdx;
    this.sharedState.dialogStack = [];
    this._timers = new Map();
    this._pollers = new Set();
    this._throttleMap = new Map();
    this._sse = null;
    this._shortcutHandler = null;
    this._escDialogHandler = null;
    this._emitDepth = 0;
    this._disposed = false;

    // 初始化当前页交互控件默认值与容器激活 Tab（若控件绑定了内存变量 bindVar，则优先与最新内存变量保持一致）
    (this.widgets || []).forEach((w) => {
      const st = w.style || {};
      if (st.bindVar) {
        const bv = this.getVar(st.bindVar);
        if (bv !== undefined) {
          this.widgetValues[w.id] = bv;
        } else if (st.defaultValue !== undefined && !Object.prototype.hasOwnProperty.call(this.widgetValues, w.id)) {
          this.widgetValues[w.id] = st.defaultValue;
        }
      } else if (st.defaultValue !== undefined && !Object.prototype.hasOwnProperty.call(this.widgetValues, w.id)) {
        this.widgetValues[w.id] = st.defaultValue;
      }
      if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container" || w.type === "ctrl_toolbox" || w.type === "ctrl_wizard") {
        const tabs = Array.isArray(st.tabs) ? st.tabs : [];
        if (!this.widgetFlags[w.id]) {
          this.widgetFlags[w.id] = { activeTab: st.activeTab || tabs[0]?.key || "tab_1" };
        }
      } else if (w.type === "ctrl_dialog") {
        this.widgetFlags[w.id] = { ...(this.widgetFlags[w.id] || {}), dialogOpen: false };
      } else if (w.type === "ctrl_group_box") {
        if (!this.widgetFlags[w.id]) this.widgetFlags[w.id] = { collapsed: false, disabled: false };
      } else if (w.type === "ctrl_dock") {
        if (!this.widgetFlags[w.id]) this.widgetFlags[w.id] = { dockSide: st.dockSide || "right", collapsed: Boolean(st.collapsed) };
      } else if (w.type === "ctrl_mdi") {
        if (!this.widgetFlags[w.id]) this.widgetFlags[w.id] = { layoutMode: st.layoutMode || "tile" };
      }
    });
    if (this.stateMachine?.currentState && !this.vars._ui_state) {
      this.vars._ui_state = this.stateMachine.currentState;
    }
    this.vars._page_idx = this.activePageIdx;
    const allPages = this._getAllPages();
    this.vars._page_name = allPages[this.activePageIdx]?.name || `页面 ${this.activePageIdx + 1}`;

    if (this.interactive) {
      this._connectMessageStream();
      this._bindActionShortcuts();
      this._bindDialogEscHandler();
      // 订阅跨大屏/跨门户全局共享内存总线：其他大屏写入 global 变量时本屏自动同步刷新并触发 onVarChange
      this._unsubGlobalBus = this.globalBus.subscribe((evt) => {
        if (this._disposed || !evt || evt.sourceRuntime === this) return;
        this.rerenderVarSubscribers(`global.${evt.name}`);
        this._notifyVarMonitors();
        this._dispatchVarChangeRules(evt.name, "global", evt.value, evt.oldValue);
      });
      (this.widgets || []).forEach((w) => {
        if (w.type === "ctrl_timer" && w.style?.autoStart) {
          this.toggleTimerWidget(w, true);
        }
      });
      if (this.stateMachine?.currentState) {
        requestAnimationFrame(() => {
          if (this._disposed) return;
          this.applyUiState(this.stateMachine.currentState, true);
        });
      }
    }
  }

  _getAllPages() {
    if (Array.isArray(this.config?.pages) && this.config.pages.length) {
      return this.config.pages;
    }
    return [{ name: "主视图", widgets: this.widgets || [] }];
  }

  _findWidgetPageIndex(widgetId) {
    if (!widgetId) return -1;
    if ((this.widgets || []).some((w) => w.id === widgetId)) return this.activePageIdx;
    const pages = this._getAllPages();
    for (let i = 0; i < pages.length; i++) {
      if ((pages[i]?.widgets || []).some((w) => w.id === widgetId)) return i;
    }
    return -1;
  }

  _findWidgetAcrossPages(widgetId) {
    if (!widgetId) return null;
    const local = (this.widgets || []).find((w) => w.id === widgetId);
    if (local) return local;
    const pages = this._getAllPages();
    for (const pg of pages) {
      const hit = (pg?.widgets || []).find((w) => w.id === widgetId);
      if (hit) return hit;
    }
    return null;
  }

  _bindDialogEscHandler() {
    if (typeof window === "undefined") return;
    this._escDialogHandler = (ev) => {
      if (ev.key !== "Escape") return;
      const stack = this.sharedState.dialogStack || [];
      if (!stack.length) return;
      // 若有 confirm_branch 模态框打开，让其优先处理 Esc
      if (document.querySelector(".qct-msgbox-backdrop")) return;
      const topDlgId = stack[stack.length - 1];
      if (topDlgId) {
        ev.preventDefault();
        this.finishDialog(topDlgId, "reject", { via: "escape" });
      }
    };
    window.addEventListener("keydown", this._escDialogHandler);
  }

  _connectMessageStream() {
    if (typeof EventSource === "undefined" || window.__WS_STANDALONE) return;
    try {
      this._sse = new EventSource("/api/actions/messages/stream");
      let errCnt = 0;
      this._sse.addEventListener("error", () => {
        errCnt += 1;
        if (errCnt >= 2 && this._sse) {
          try { this._sse.close(); } catch { /* ignore */ }
          this._sse = null;
        }
      });
      this._sse.addEventListener("open", () => { errCnt = 0; });
      this._sse.addEventListener("message", (ev) => {
        if (this._disposed) return;
        try {
          const msg = JSON.parse(ev.data || "{}");
          if (msg.title || msg.content) {
            showToast(`${msg.title || "系统消息"}：${msg.content || ""}`, msg.level === "danger" ? "danger" : "info");
            this._broadcastLogToAllConsoles(`[Web消息] ${msg.title}: ${msg.content}`, msg.level || "info");
          }
        } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
  }

  dispose() {
    this._disposed = true;
    if (this._sse) {
      try { this._sse.close(); } catch { /* ignore */ }
      this._sse = null;
    }
    if (this._shortcutHandler && typeof window !== "undefined") {
      window.removeEventListener("keydown", this._shortcutHandler);
      this._shortcutHandler = null;
    }
    if (this._escDialogHandler && typeof window !== "undefined") {
      window.removeEventListener("keydown", this._escDialogHandler);
      this._escDialogHandler = null;
    }
    if (this._unsubGlobalBus) {
      try { this._unsubGlobalBus(); } catch { /* ignore */ }
      this._unsubGlobalBus = null;
    }
    this._varMonitorListeners?.clear();
    this._timers.forEach((tid) => clearInterval(tid));
    this._timers.clear();
    this._pollers.forEach((tid) => clearTimeout(tid));
    this._pollers.clear();
    if (this.canvasEl) {
      this._disposeNodeResources(this.canvasEl);
    }
  }

  _bindActionShortcuts() {
    if (typeof window === "undefined" || !this.actions.length) return;
    const normKey = (ev) => {
      const parts = [];
      if (ev.ctrlKey) parts.push("ctrl");
      if (ev.altKey) parts.push("alt");
      if (ev.shiftKey) parts.push("shift");
      parts.push(String(ev.key || "").toLowerCase());
      return parts.join("+");
    };
    this._shortcutHandler = (ev) => {
      const tag = (ev.target?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const pressed = normKey(ev);
      const act = this.actions.find((a) => a && a.shortcut && String(a.shortcut).trim().toLowerCase() === pressed);
      if (!act || this.isActionDisabled(act.code)) return;
      ev.preventDefault();
      this.execAction(act.code, { value: act.code, label: act.label || act.code, via: "shortcut" });
    };
    window.addEventListener("keydown", this._shortcutHandler);
  }

  isActionDisabled(actionCode) {
    return Boolean(this.actionDisabled[actionCode]);
  }

  setActionState(actionCode, disabled) {
    if (!actionCode) return;
    this.actionDisabled[actionCode] = Boolean(disabled);
    (this.widgets || []).forEach((w) => {
      if (w.style?.actionCode === actionCode) this.rerenderWidget(w.id);
    });
  }

  async execAction(actionCode, payload = {}) {
    const act = this.actions.find((a) => a && a.code === actionCode);
    if (!act || this.isActionDisabled(actionCode)) return;
    if (act.slot) {
      await this._execSlot({ sourceId: `action:${actionCode}`, targetId: act.targetId || "", slot: act.slot, params: act.params || {} }, payload);
    } else {
      showToast(`已触发动作：${act.label || actionCode}`, "info");
    }
  }

  applyUiState(stateId, silent = false) {
    const sm = this.stateMachine;
    if (!sm || !Array.isArray(sm.states)) return;
    const stObj = sm.states.find((s) => s && s.id === stateId);
    if (!stObj) return;
    sm.currentState = stateId;
    this.vars._ui_state = stObj.label || stateId;
    this.vars._ui_state_id = stateId;
    (stObj.rules || []).forEach((r) => {
      if (!r || !r.widgetId) return;
      const card = this.canvasEl?.querySelector(`.bi-widget[data-wid="${r.widgetId}"]`);
      if (r.visible !== undefined && card) {
        card.style.display = r.visible ? "" : "none";
      }
      if (r.disabled !== undefined) {
        this.widgetFlags[r.widgetId] = { ...(this.widgetFlags[r.widgetId] || {}), disabled: Boolean(r.disabled) };
        card?.classList.toggle("is-ctrl-disabled", Boolean(r.disabled));
        this.rerenderWidget(r.widgetId);
      }
      if (r.actionCode && r.actionDisabled !== undefined) {
        this.setActionState(r.actionCode, Boolean(r.actionDisabled));
      }
    });
    this.rerenderVarSubscribers();
    if (!silent) showToast(`界面状态切换至：${stObj.label || stateId}`, "info");
  }

  _getDatasetsForWidget(w) {
    const pf = this.proxyFilters[w.id];
    const code = w.dataConfig?.datasetCode;
    if (!pf || !code || !this.datasetsMap?.[code]?.rows) return this.datasetsMap;
    const orig = this.datasetsMap[code];
    const filtered = (orig.rows || []).filter((row) => {
      const rv = row?.[pf.field];
      if (pf.op === "eq") return String(rv ?? "") === String(pf.value ?? "");
      if (pf.op === "contains") return String(rv ?? "").toLowerCase().includes(String(pf.value ?? "").toLowerCase());
      if (pf.op === "in") {
        const arr = Array.isArray(pf.value) ? pf.value.map(String) : String(pf.value || "").split(",").map((s) => s.trim()).filter(Boolean);
        return !arr.length || arr.includes(String(rv ?? ""));
      }
      if (pf.op === "between") {
        const parts = Array.isArray(pf.value) ? pf.value : String(pf.value || "").split(",");
        const lo = Number(parts[0]);
        const hi = Number(parts[1]);
        const n = Number(rv);
        if (!Number.isFinite(n)) return false;
        return (!Number.isFinite(lo) || n >= lo) && (!Number.isFinite(hi) || n <= hi);
      }
      return true;
    });
    return { ...this.datasetsMap, [code]: { ...orig, rows: filtered } };
  }

  resolveTemplate(input, eventPayload = {}) {
    if (input === null || input === undefined) return "";
    if (typeof input !== "string") return input;
    const fmtVal = (v) => (v === undefined || v === null ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v)));
    return input.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, expr) => {
      const k = String(expr || "").trim();
      if (k.startsWith("global.") || k.startsWith("globals.")) {
        const path = k.slice(k.indexOf(".") + 1);
        return fmtVal(this.globalBus.get(path));
      }
      if (k.startsWith("vars.") || k.startsWith("var.")) {
        const path = k.slice(k.indexOf(".") + 1);
        const v = _getPath(this.vars, path);
        if (v !== undefined) return fmtVal(v);
        const gv = this.globalBus.get(path);
        return fmtVal(gv);
      }
      if (k.startsWith("event.")) {
        return fmtVal(_getPath(eventPayload, k.slice(6)));
      }
      if (eventPayload && Object.prototype.hasOwnProperty.call(eventPayload, k)) {
        return fmtVal(eventPayload[k]);
      }
      if (k.endsWith(".value")) {
        const wid = k.slice(0, -6);
        return fmtVal(this.widgetValues[wid]);
      }
      if (Object.prototype.hasOwnProperty.call(this.vars, k)) {
        return fmtVal(this.vars[k]);
      }
      if (Object.prototype.hasOwnProperty.call(this.globalBus.vars, k)) {
        return fmtVal(this.globalBus.vars[k]);
      }
      return "";
    });
  }

  resolveObjectTemplates(obj, eventPayload = {}) {
    if (!obj || typeof obj !== "object") return {};
    const out = {};
    Object.entries(obj).forEach(([k, v]) => {
      out[k] = typeof v === "string" ? this.resolveTemplate(v, eventPayload) : v;
    });
    return out;
  }

  evalCondition(cond, eventPayload = {}) {
    if (!cond || !cond.op) return true;
    const left = this.resolveTemplate(cond.left ?? "{{event.value}}", eventPayload);
    const right = this.resolveTemplate(cond.right ?? "", eventPayload);
    const ln = Number(left);
    const rn = Number(right);
    const bothNum = left !== "" && right !== "" && !Number.isNaN(ln) && !Number.isNaN(rn);
    switch (cond.op) {
      case "eq": return bothNum ? ln === rn : String(left) === String(right);
      case "ne": return bothNum ? ln !== rn : String(left) !== String(right);
      case "gt": return bothNum && ln > rn;
      case "gte": return bothNum && ln >= rn;
      case "lt": return bothNum && ln < rn;
      case "lte": return bothNum && ln <= rn;
      case "contains": return String(left).includes(String(right));
      case "not_empty": return String(left).trim().length > 0;
      default: return true;
    }
  }

  appendLog(widgetId, text, level = "info") {
    if (!widgetId) return;
    if (!Array.isArray(this.widgetLogs[widgetId])) this.widgetLogs[widgetId] = [];
    const ts = new Date().toTimeString().slice(0, 8);
    const entry = { ts, text: String(text || ""), level };
    this.widgetLogs[widgetId].push(entry);
    if (this.widgetLogs[widgetId].length > 100) this.widgetLogs[widgetId].shift();
    // 性能优化：若终端 DOM 已存在，增量 appendChild 行节点避免整块重建
    const card = this.canvasEl?.querySelector(`.bi-widget[data-wid="${widgetId}"]`);
    const bodyEl = card?.querySelector(".qctrl-log-body");
    if (bodyEl) {
      if (this.widgetLogs[widgetId].length === 1 && !bodyEl.querySelector(".qctrl-log-line")) {
        bodyEl.innerHTML = "";
      }
      const line = document.createElement("div");
      line.className = `qctrl-log-line is-${level}`;
      line.innerHTML = `<span class="qctrl-log-ts">[${_esc(ts)}]</span> ${_esc(entry.text)}`;
      bodyEl.appendChild(line);
      while (bodyEl.children.length > 100) bodyEl.firstElementChild?.remove();
      bodyEl.scrollTop = bodyEl.scrollHeight;
      const barSpan = card.querySelector(".qctrl-log-bar span");
      if (barSpan) barSpan.textContent = `实时执行回显 (${this.widgetLogs[widgetId].length})`;
      return;
    }
    this.rerenderWidget(widgetId);
  }

  _broadcastLogToAllConsoles(text, level = "info") {
    (this.widgets || []).forEach((w) => {
      if (w.type === "ctrl_log") this.appendLog(w.id, text, level);
    });
  }

  toggleTimerWidget(widget, forceStart = null) {
    const wid = widget.id;
    const running = this._timers.has(wid);
    const shouldRun = forceStart !== null ? Boolean(forceStart) : !running;
    if (running) {
      clearInterval(this._timers.get(wid));
      this._timers.delete(wid);
    }
    if (shouldRun) {
      const ms = Math.max(1000, Number(widget.style?.intervalSec || 5) * 1000);
      const tid = setInterval(() => {
        if (this._disposed) { clearInterval(tid); return; }
        this.emit(wid, "onTick", { value: new Date().toTimeString().slice(0, 8), label: "tick" });
      }, ms);
      this._timers.set(wid, tid);
    }
    this.widgetFlags[wid] = { ...(this.widgetFlags[wid] || {}), timerRunning: shouldRun };
    this.rerenderWidget(wid);
  }

  _disposeNodeResources(rootEl) {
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
      });
      if (rootEl._timerId) { clearInterval(rootEl._timerId); rootEl._timerId = null; }
      if (rootEl._decoTimer) { clearInterval(rootEl._decoTimer); rootEl._decoTimer = null; }
    } catch { /* ignore */ }
  }

  _resizeNestedCharts(containerEl) {
    if (!containerEl) return;
    requestAnimationFrame(() => {
      if (this._disposed || !containerEl.isConnected) return;
      const ec = window.echarts;
      if (!ec?.getInstanceByDom) return;
      containerEl.querySelectorAll("[data-ec-host], [_echarts_instance_]").forEach((h) => {
        try {
          const inst = ec.getInstanceByDom(h);
          if (inst && !inst.isDisposed?.()) inst.resize();
        } catch { /* ignore */ }
      });
    });
  }

  rerenderWidget(widgetId) {
    if (!this.canvasEl) return;
    const w = (this.widgets || []).find((x) => x.id === widgetId);
    if (!w) return;
    const card = this.canvasEl.querySelector(`.bi-widget[data-wid="${widgetId}"]`);
    if (!card) return;
    const body = card.querySelector(":scope > .bi-widget-body");
    if (!body || !body.isConnected) return;
    // 性能优化：对纯展示型控件（QLabel/QLCD）做轻量文本直写，避免整块 DOM 重建闪烁
    if (w.type === "ctrl_label" && (w.style?.valueMode === "signal" || w.style?.valueMode === "expr")) {
      const valEl = body.querySelector(".qctrl-label-val");
      if (valEl) {
        const st = w.style || {};
        const txt = st.valueMode === "expr"
          ? this.resolveTemplate(st.template || st.defaultText || "—", {})
          : String(this.widgetValues[w.id] ?? st.defaultText ?? "—");
        const full = `${st.prefix || ""}${txt}${st.suffix || ""}`;
        valEl.textContent = full;
        valEl.title = full;
        return;
      }
    }
    if (w.type === "ctrl_lcd" && (w.style?.valueMode === "signal" || w.style?.valueMode === "expr" || !w.style?.valueMode)) {
      const digEl = body.querySelector(".qctrl-lcd-digits");
      if (digEl) {
        const st = w.style || {};
        const dec = Math.max(0, Math.min(4, Number(st.decimals ?? 1)));
        const hasPushed = Object.prototype.hasOwnProperty.call(this.widgetValues || {}, w.id) && this.widgetValues[w.id] !== undefined;
        const raw = hasPushed
          ? this.widgetValues[w.id]
          : (st.valueMode === "expr" && st.template)
            ? this.resolveTemplate(st.template, {})
            : (st.defaultValue ?? st.defaultText ?? "0");
        const n = Number(raw);
        digEl.textContent = Number.isFinite(n) && String(raw).trim() !== "" ? n.toFixed(dec) : String(raw || "0.0");
        return;
      }
    }
    this._disposeNodeResources(body);
    const pages = Array.isArray(this.config?.pages) && this.config.pages.length
      ? this.config.pages
      : [{ name: "主视图", widgets: this.widgets || [] }];
    renderBiWidget(body, w, this._getDatasetsForWidget(w), {
      interactive: this.interactive,
      runtime: this,
      pages,
      activePageIdx: Number(this.activePageIdx || 0),
      onSwitchPage: (idx) => this.onSwitchScreenPage?.(idx),
      onSignal: (srcW, sig, payload) => this.emit(srcW.id, sig, payload),
      onRequestWriteback: (req) => this.openWritebackModal(req),
      onRequestBatchWriteback: (req) => this.openBatchWritebackModal(req),
      onRequestInsertRow: (req) => this.openInsertRowModal(req),
    });
  }

  /** 解析内存变量名与作用域（支持显式 "global.xxx" / "vars.xxx" 或按 varSchema 自动推断） */
  _parseVarRef(rawName, scopeHint = "") {
    let s = String(rawName || "").trim();
    let scope = scopeHint === "global" || scopeHint === "screen" ? scopeHint : "";
    if (s.startsWith("global.")) { scope = "global"; s = s.slice(7); }
    else if (s.startsWith("globals.")) { scope = "global"; s = s.slice(8); }
    else if (s.startsWith("vars.")) { s = s.slice(5); }
    else if (s.startsWith("var.")) { s = s.slice(4); }
    const rootName = s.split(".")[0];
    const meta = (this.varSchema || []).find((m) => m.name === rootName) || null;
    if (!scope) scope = meta?.scope === "global" ? "global" : "screen";
    return { name: s, rootName, scope, meta };
  }

  getVarMeta(rawName) {
    return this._parseVarRef(rawName).meta;
  }

  /** 读取内存变量值（自动支持 screen / global 双作用域及深层对象点路径） */
  getVar(rawName, scopeHint = "") {
    const { name, scope } = this._parseVarRef(rawName, scopeHint);
    if (!name) return undefined;
    if (scope === "global") return this.globalBus.get(name);
    const localVal = name.includes(".") ? _getPath(this.vars, name) : this.vars[name];
    if (localVal !== undefined) return localVal;
    return this.globalBus.get(name);
  }

  /** 统一写入内存变量：支持类型转换、运算模式(set/inc/toggle/push/pop/reset)、双作用域同步、bindVar 刷新与 onVarChange 触发 */
  async setVar(rawName, rawValue, opts = {}) {
    const { name, rootName, scope, meta } = this._parseVarRef(rawName, opts.scope || "");
    if (!name) return undefined;
    const op = String(opts.op || "set").toLowerCase();
    const oldValue = scope === "global"
      ? this.globalBus.get(name)
      : (name.includes(".") ? _getPath(this.vars, name) : this.vars[name]);

    let nextValue;
    if (op === "reset") {
      nextValue = Object.prototype.hasOwnProperty.call(this.varDefaults, rootName)
        ? _cloneSafe(this.varDefaults[rootName])
        : (meta ? _coerceVarValue(meta.defaultValue, meta.type) : "");
    } else if (op === "inc") {
      const base = Number(oldValue ?? 0);
      const delta = Number(rawValue ?? 1);
      const sum = (Number.isFinite(base) ? base : 0) + (Number.isFinite(delta) ? delta : 0);
      nextValue = Math.round(sum * 1e6) / 1e6;
    } else if (op === "toggle") {
      nextValue = !_coerceVarValue(oldValue, "boolean");
    } else if (op === "push") {
      const arr = Array.isArray(oldValue) ? [...oldValue] : (oldValue !== undefined && oldValue !== "" ? [oldValue] : []);
      arr.push(rawValue);
      nextValue = arr;
    } else if (op === "pop") {
      const arr = Array.isArray(oldValue) ? [...oldValue] : [];
      if (rawValue !== undefined && rawValue !== "") {
        const idx = arr.findIndex((it) => String(it) === String(rawValue));
        if (idx >= 0) arr.splice(idx, 1);
      } else {
        arr.pop();
      }
      nextValue = arr;
    } else {
      nextValue = !name.includes(".") && meta?.type
        ? _coerceVarValue(rawValue, meta.type)
        : rawValue;
    }

    if (scope === "global") {
      this.globalBus.set(name, nextValue, {
        persist: Boolean(opts.persist ?? meta?.persist),
        sourceRuntime: this,
        source: opts.source || "",
      });
    } else if (name.includes(".")) {
      _setPath(this.vars, name, nextValue);
    } else {
      this.vars[name] = nextValue;
    }

    // 记录内存变量变更轨迹（保留最近 40 条供变量监视器查看）
    this.varHistory.push({
      ts: new Date().toTimeString().slice(0, 8),
      scope,
      name,
      op,
      oldValue: _cloneSafe(oldValue),
      newValue: _cloneSafe(nextValue),
      source: String(opts.source || ""),
    });
    if (this.varHistory.length > 40) this.varHistory.shift();

    const fullRef = scope === "global" ? `global.${name}` : name;
    this.rerenderVarSubscribers(fullRef, opts.skipWidgetId || "");
    this._notifyVarMonitors();

    if (!opts.silent) {
      await this._dispatchVarChangeRules(name, scope, nextValue, oldValue);
    }
    return nextValue;
  }

  /** 触发监听该内存变量的响应式规则（sourceId === "__var__" && signal === "onVarChange"） */
  async _dispatchVarChangeRules(varName, scope, newValue, oldValue) {
    if (!this.interactive || this._disposed) return;
    if (this._emitDepth >= 8) {
      showToast("检测到内存变量响应级联超过上限 (8)，已自动中断防死循环", "warn");
      return;
    }
    const fullRef = scope === "global" ? `global.${varName}` : varName;
    const rootName = String(varName).split(".")[0];
    const rules = (this.config.interactions || []).filter((r) => {
      if (!r || r.enabled === false || r.sourceId !== "__var__" || r.signal !== "onVarChange") return false;
      const targetVar = String(r.params?.watchVar || r.params?.varName || r.targetVar || "").trim();
      if (!targetVar) return true;
      const cleanT = targetVar.replace(/^vars?\./, "");
      return cleanT === varName || cleanT === fullRef || cleanT === rootName;
    });
    if (!rules.length) return;
    const payload = { varName, scope, value: newValue, oldValue, label: String(newValue ?? "") };
    this._emitDepth += 1;
    try {
      for (const rule of rules) {
        if (!this.evalCondition(rule.condition, payload)) continue;
        await this._execSlot(rule, payload);
      }
    } finally {
      this._emitDepth -= 1;
    }
  }

  subscribeVarMonitor(fn) {
    if (typeof fn !== "function") return () => {};
    this._varMonitorListeners.add(fn);
    return () => this._varMonitorListeners.delete(fn);
  }

  _notifyVarMonitors() {
    if (!this._varMonitorListeners?.size) return;
    const snap = this.getAllVarsSnapshot();
    this._varMonitorListeners.forEach((fn) => {
      try { fn(snap); } catch { /* ignore */ }
    });
  }

  getAllVarsSnapshot() {
    return {
      screen: _cloneSafe(this.vars),
      global: _cloneSafe(this.globalBus.vars),
      schema: _cloneSafe(this.varSchema || []),
      history: _cloneSafe(this.varHistory || []),
    };
  }

  rerenderVarSubscribers(changedKey = "", skipWidgetId = "") {
    const cleanChanged = String(changedKey || "").replace(/^vars?\./, "");
    const changedRoot = cleanChanged.replace(/^global\./, "").split(".")[0];
    (this.widgets || []).forEach((w) => {
      if (w.id === skipWidgetId) return;
      const st = w.style || {};
      // 1. 显式双向/单向绑定了内存变量的控件：同步 widgetValues 并重绘
      if (st.bindVar) {
        const cleanBind = String(st.bindVar).trim().replace(/^vars?\./, "");
        const bindRoot = cleanBind.replace(/^global\./, "").split(".")[0];
        if (!changedRoot || bindRoot === changedRoot) {
          const nextV = this.getVar(st.bindVar);
          if (nextV !== undefined) this.widgetValues[w.id] = nextV;
          this.rerenderWidget(w.id);
        }
        return;
      }
      // 2. 模板表达式订阅变量的展示类控件
      const tplStr = `${st.template || ""} ${st.text || ""} ${st.leftText || ""} ${st.centerText || ""} ${st.rightText || ""}`;
      if (
        w.type === "ctrl_status_bar" ||
        ((w.type === "ctrl_label" || w.type === "ctrl_lcd") && (st.valueMode === "expr" || tplStr.includes("{{")))
      ) {
        this.rerenderWidget(w.id);
      }
    });
  }

  async emit(sourceId, signalName, payload = {}) {
    if (!this.interactive) return;
    // 对高频滑块拖动信号 onInput 做 50ms 节流，保障丝滑无卡顿
    if (signalName === "onInput") {
      const k = `${sourceId}:${signalName}`;
      const now = performance.now();
      const prev = this._throttleMap.get(k) || 0;
      if (now - prev < 50) return;
      this._throttleMap.set(k, now);
    }
    if (this._emitDepth >= 8) {
      showToast("检测到信号-槽级联深度超过上限 (8)，已自动中断防死循环", "warn");
      return;
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "value")) {
      this.widgetValues[sourceId] = payload.value;
      // 零连线双向内存绑定：控件值变化时自动写回其绑定的自定义内存变量并同步其他控件/子页
      if (["onChange", "onInput", "onSubmit"].includes(signalName)) {
        const srcW = (this.widgets || []).find((x) => x.id === sourceId);
        if (srcW?.style?.bindVar && srcW.style.bindMode !== "read") {
          await this.setVar(srcW.style.bindVar, payload.value, { source: sourceId, skipWidgetId: sourceId });
        }
      }
    }
    const normSig = (s) => {
      const k = String(s || "").trim();
      if (k === "click") return "onClick";
      if (k === "change") return "onChange";
      if (k === "dblclick") return "onDblClick";
      return k;
    };
    const normEmitted = normSig(signalName);
    const rules = (this.config.interactions || []).filter(
      (r) => r && r.enabled !== false && r.sourceId === sourceId && normSig(r.signal) === normEmitted
    );
    if (!rules.length) return;

    this._emitDepth += 1;
    try {
      for (const rule of rules) {
        if (!this.evalCondition(rule.condition, payload)) continue;
        const runRule = async () => {
          await this._execSlot(rule, payload);
        };
        if (rule.confirmText && typeof this.confirmDanger === "function") {
          const msg = this.resolveTemplate(rule.confirmText, payload);
          // 兼容 3 参数回调模式 confirmDanger(title, msg, onOk) 与 Promise<boolean> 模式，彻底杜绝点“取消”时 _emitDepth 永久泄漏
          if (this.confirmDanger.length >= 3) {
            this.confirmDanger("操作确认", msg, async () => {
              this._emitDepth += 1;
              try {
                await runRule();
              } finally {
                this._emitDepth = Math.max(0, this._emitDepth - 1);
              }
            });
          } else {
            const ok = await Promise.resolve(this.confirmDanger(msg, "操作确认"));
            if (ok) await runRule();
          }
        } else {
          await runRule();
        }
      }
    } finally {
      this._emitDepth -= 1;
    }
  }

  async _execSlot(rule, payload) {
    const rawSlot = String(rule.slot || "").trim();
    const slot = rawSlot === "switch_page"
      ? "switch_screen_page"
      : rawSlot === "refresh"
        ? "refresh_widget"
        : rawSlot;
    const p = rule.params || {};
    const targetId = rule.targetId || "";

    if (slot === "set_var") {
      const vName = String(p.varName || "").trim();
      if (!vName) return;
      const op = String(p.op || "set").toLowerCase();
      const rawVal = op === "toggle" || op === "reset"
        ? undefined
        : this.resolveTemplate(p.value ?? (op === "inc" ? 1 : "{{event.value}}"), payload);
      await this.setVar(vName, rawVal, { op, scope: p.scope || "", persist: p.persist, source: rule.sourceId });
      return;
    }

    if (slot === "batch_set_var") {
      const entries = Array.isArray(p.items)
        ? p.items
        : Object.entries(p.values || p.vars || {}).map(([varName, value]) => ({ varName, value, op: "set" }));
      for (const it of entries) {
        const vn = String(it?.varName || it?.name || "").trim();
        if (!vn) continue;
        const val = typeof it.value === "string" ? this.resolveTemplate(it.value, payload) : it.value;
        await this.setVar(vn, val, { op: it.op || "set", scope: it.scope || p.scope || "", source: rule.sourceId });
      }
      return;
    }

    if (slot === "reset_vars") {
      const names = Array.isArray(p.varNames) && p.varNames.length
        ? p.varNames
        : Object.keys(this.varDefaults || {});
      for (const vn of names) {
        if (!vn) continue;
        const meta = this.getVarMeta(vn);
        if (meta?.scope === "global" && !p.includeGlobal && !(Array.isArray(p.varNames) && p.varNames.length)) continue;
        await this.setVar(vn, undefined, { op: "reset", source: rule.sourceId });
      }
      return;
    }

    if (slot === "append_log" && targetId) {
      const msg = this.resolveTemplate(p.text ?? p.value ?? "{{event.value}}", payload);
      this.appendLog(targetId, msg, p.level || "info");
      return;
    }

    if (slot === "set_widget_value" && targetId) {
      const val = this.resolveTemplate(p.value ?? "{{event.value}}", payload);
      const tw = (this.widgets || []).find((x) => x.id === targetId);
      if (tw?.type === "ctrl_log") {
        this.appendLog(targetId, val, p.level || "info");
      } else {
        this.widgetValues[targetId] = val;
        this.rerenderWidget(targetId);
      }
      return;
    }

    if (slot === "refresh_widget") {
      try {
        const qParams = { ...this.vars, ...this.resolveObjectTemplates(p.queryParams || {}, payload) };
        if (this.dashboardId) {
          const res = await api.fetchDashboardData(this.dashboardId, qParams, this.draftConfig);
          if (this._disposed) return;
          this.datasetsMap = { ...this.datasetsMap, ...(res.datasets || {}) };
        }
        const targets = [...new Set([...(targetId ? [targetId] : []), ...(Array.isArray(p.targets) ? p.targets : [])])];
        targets.forEach((tid) => this.rerenderWidget(tid));
      } catch (err) {
        showToast(`局部刷新失败: ${err.message}`, "danger");
      }
      return;
    }

    if (slot === "switch_tab" && targetId) {
      const tabKey = this.resolveTemplate(p.tabKey ?? "{{event.value}}", payload);
      this.switchContainerTab(targetId, tabKey);
      return;
    }

    if (slot === "switch_screen_page") {
      const pages = this._getAllPages();
      let idx = -1;
      if (p.mode === "next" && pages.length > 0) {
        idx = (this.activePageIdx + 1) % pages.length;
      } else if (p.mode === "prev" && pages.length > 0) {
        idx = (this.activePageIdx - 1 + pages.length) % pages.length;
      }
      if (idx < 0 && p.pageName) {
        const pn = String(this.resolveTemplate(String(p.pageName), payload)).trim();
        idx = pages.findIndex((pg) => String(pg?.name || "").trim() === pn);
      }
      if (idx < 0) {
        idx = Number(this.resolveTemplate(String(p.pageIndex ?? 0), payload));
      }
      if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) return;
      const pageParams = this.resolveObjectTemplates(p.pageParams || {}, payload);
      for (const [k, v] of Object.entries(pageParams)) {
        if (k) await this.setVar(k, v, { source: rule.sourceId, silent: true });
      }
      if (p.pushHistory !== false && idx !== this.activePageIdx) {
        this.sharedState.pageHistory.push({
          pageIdx: this.activePageIdx,
          pageName: pages[this.activePageIdx]?.name || `页面 ${this.activePageIdx + 1}`,
          fromWidget: rule.sourceId || "",
        });
        if (this.sharedState.pageHistory.length > 20) this.sharedState.pageHistory.shift();
      }
      if (p.afterSlot && typeof p.afterSlot === "object" && p.afterSlot.slot) {
        this.sharedState.pendingPageCalls.push({
          targetPageIdx: idx,
          rule: {
            sourceId: rule.sourceId,
            targetId: p.afterSlot.targetId || "",
            slot: p.afterSlot.slot,
            params: p.afterSlot.params || {},
          },
          payload: { ...payload, ...pageParams },
        });
      }
      if (idx === this.activePageIdx) {
        this.rerenderVarSubscribers();
        await this.flushPendingPageCalls();
      } else if (typeof this.onSwitchScreenPage === "function") {
        await this.onSwitchScreenPage(idx, pageParams);
      }
      return;
    }

    if (slot === "page_back") {
      const returnParams = this.resolveObjectTemplates(p.returnParams || {}, payload);
      for (const [k, v] of Object.entries(returnParams)) {
        if (k) await this.setVar(k, v, { source: rule.sourceId, silent: true });
      }
      const hist = this.sharedState.pageHistory || [];
      const prev = hist.pop();
      const targetIdx = prev ? Number(prev.pageIdx) : (p.fallbackPageIndex !== undefined && p.fallbackPageIndex !== "" ? Number(p.fallbackPageIndex) : -1);
      if (targetIdx < 0 || !Number.isInteger(targetIdx)) {
        showToast("当前已在首个访问页面，无可返回历史", "info");
        return;
      }
      if (p.afterSlot && typeof p.afterSlot === "object" && p.afterSlot.slot) {
        this.sharedState.pendingPageCalls.push({
          targetPageIdx: targetIdx,
          rule: { sourceId: rule.sourceId, targetId: p.afterSlot.targetId || "", slot: p.afterSlot.slot, params: p.afterSlot.params || {} },
          payload: { ...payload, ...returnParams },
        });
      }
      if (typeof this.onSwitchScreenPage === "function") {
        await this.onSwitchScreenPage(targetIdx, returnParams);
      }
      return;
    }

    if (slot === "call_page") {
      const pages = this._getAllPages();
      let targetPageIdx = p.pageIndex !== undefined && p.pageIndex !== ""
        ? Number(this.resolveTemplate(String(p.pageIndex), payload))
        : -1;
      const callTargetId = p.targetWidgetId || p.callTargetId || targetId || "";
      if (targetPageIdx < 0 && callTargetId) {
        targetPageIdx = this._findWidgetPageIndex(callTargetId);
      }
      if (targetPageIdx < 0 || targetPageIdx >= pages.length) targetPageIdx = this.activePageIdx;

      const callParams = this.resolveObjectTemplates(p.pageParams || {}, payload);
      for (const [k, v] of Object.entries(callParams)) {
        if (k) await this.setVar(k, v, { source: rule.sourceId, silent: true });
      }
      const callSlot = String(p.action || p.callSlot || (callTargetId ? "set_widget_value" : "refresh_widget"));
      const subParams = {
        ...(p.callParams || {}),
        ...(p.value !== undefined ? { value: p.value } : {}),
        ...(p.text !== undefined ? { text: p.text } : (callSlot === "append_log" && p.value !== undefined ? { text: p.value } : {})),
        ...(p.tabKey !== undefined ? { tabKey: p.tabKey } : {}),
        ...(p.actionId !== undefined ? { actionId: p.actionId } : {}),
      };
      const subRule = callSlot === "none" ? null : {
        sourceId: rule.sourceId,
        targetId: callTargetId,
        slot: callSlot,
        params: subParams,
      };
      const mergedPayload = { ...payload, ...callParams };
      const shouldSwitch = p.switchToPage !== false && targetPageIdx !== this.activePageIdx;

      // 静默跨页写值/写日志：无需切页即可更新共享状态，下次切到目标页自动生效
      if (!shouldSwitch && targetPageIdx !== this.activePageIdx) {
        if (subRule) {
          if (callSlot === "set_widget_value" && callTargetId) {
            const val = this.resolveTemplate(subRule.params.value ?? "{{event.value}}", mergedPayload);
            const tw = this._findWidgetAcrossPages(callTargetId);
            if (tw?.type === "ctrl_log") this.appendLog(callTargetId, val, subRule.params.level || "info");
            else this.widgetValues[callTargetId] = val;
          } else if (callSlot === "append_log" && callTargetId) {
            const msg = this.resolveTemplate(subRule.params.text ?? subRule.params.value ?? "{{event.value}}", mergedPayload);
            this.appendLog(callTargetId, msg, subRule.params.level || "info");
          } else if (callSlot === "set_var" && subRule.params.varName) {
            this.vars[subRule.params.varName] = this.resolveTemplate(subRule.params.value ?? "{{event.value}}", mergedPayload);
          } else {
            this.sharedState.pendingPageCalls.push({ targetPageIdx, rule: subRule, payload: mergedPayload });
          }
        }
        this.rerenderVarSubscribers();
        return;
      }

      if (targetPageIdx === this.activePageIdx) {
        if (subRule) await this._execSlot(subRule, mergedPayload);
        return;
      }

      // 切换至目标页并在新页挂载完毕后立即派发调用
      if (p.pushHistory !== false) {
        this.sharedState.pageHistory.push({
          pageIdx: this.activePageIdx,
          pageName: pages[this.activePageIdx]?.name || `页面 ${this.activePageIdx + 1}`,
          fromWidget: rule.sourceId || "",
        });
        if (this.sharedState.pageHistory.length > 20) this.sharedState.pageHistory.shift();
      }
      if (subRule) {
        this.sharedState.pendingPageCalls.push({ targetPageIdx, rule: subRule, payload: mergedPayload });
      }
      if (typeof this.onSwitchScreenPage === "function") {
        await this.onSwitchScreenPage(targetPageIdx, callParams);
      }
      return;
    }

    if (slot === "open_dialog" && targetId) {
      const dlgParams = this.resolveObjectTemplates(p.dialogParams || {}, payload);
      for (const [k, v] of Object.entries(dlgParams)) {
        if (k) await this.setVar(k, v, { source: rule.sourceId });
      }
      this.sharedState.dialogContexts[targetId] = { ...dlgParams, sourceId: rule.sourceId, eventValue: payload?.value };
      const dlgPageIdx = this._findWidgetPageIndex(targetId);
      if (dlgPageIdx >= 0 && dlgPageIdx !== this.activePageIdx && typeof this.onSwitchScreenPage === "function") {
        // 目标弹窗位于其他子页：自动切页并在挂载后打开
        this.sharedState.pageHistory.push({ pageIdx: this.activePageIdx, fromWidget: rule.sourceId || "" });
        this.sharedState.pendingPageCalls.push({
          targetPageIdx: dlgPageIdx,
          rule: { sourceId: rule.sourceId, targetId, slot: "open_dialog", params: { ...p, dialogParams: {} } },
          payload: { ...payload, ...dlgParams },
        });
        await this.onSwitchScreenPage(dlgPageIdx, dlgParams);
        return;
      }
      this.setDialogVisible(targetId, true, { ...payload, ...dlgParams, dialog: dlgParams });
      this.rerenderVarSubscribers();
      return;
    }

    if (slot === "close_dialog") {
      const stack = this.sharedState.dialogStack || [];
      const dlgId = targetId || (stack.length ? stack[stack.length - 1] : "");
      if (!dlgId) return;
      const returnParams = this.resolveObjectTemplates(p.returnParams || {}, payload);
      for (const [k, v] of Object.entries(returnParams)) {
        if (k) await this.setVar(k, v, { source: rule.sourceId });
      }
      const resultMode = String(p.result || "close").toLowerCase();
      await this.finishDialog(dlgId, resultMode, {
        ...payload,
        ...returnParams,
        buttonKey: p.buttonKey || "",
        buttonLabel: p.buttonLabel || "",
      });
      return;
    }

    if (slot === "confirm_branch") {
      const title = this.resolveTemplate(p.title || "操作确认", payload);
      const message = this.resolveTemplate(p.message || "确认执行下一步操作？", payload);
      const level = ["info", "warn", "danger"].includes(p.level) ? p.level : "warn";
      const okText = this.resolveTemplate(p.okText || "确认", payload);
      const cancelText = this.resolveTemplate(p.cancelText || "取消", payload);
      const res = await this.openConfirmBranchModal({ title, message, level, okText, cancelText });
      if (this._disposed) return;
      const resultVal = res.accepted ? "accepted" : "rejected";
      if (p.resultVar) {
        await this.setVar(String(p.resultVar).trim(), resultVal, { source: rule.sourceId });
      }
      const nextPayload = { ...payload, confirmed: res.accepted, result: resultVal, value: resultVal };
      if (p.logTargetId) {
        this.appendLog(
          p.logTargetId,
          `[弹窗确认 · ${title}] 用户选择「${res.accepted ? okText : cancelText}」(${resultVal})`,
          res.accepted ? "ok" : "warn"
        );
      }
      const branchSpec = res.accepted
        ? (p.onConfirm || (p.confirmSlot ? { slot: p.confirmSlot, targetId: p.confirmTargetId || "", params: p.confirmParams || {} } : null))
        : (p.onCancel || (p.cancelSlot ? { slot: p.cancelSlot, targetId: p.cancelTargetId || "", params: p.cancelParams || {} } : null));
      const branchList = Array.isArray(branchSpec) ? branchSpec : (branchSpec ? [branchSpec] : []);
      for (const step of branchList) {
        if (step && step.slot) {
          await this._execSlot({ sourceId: rule.sourceId, targetId: step.targetId || "", slot: step.slot, params: step.params || {} }, nextPayload);
        }
      }
      return;
    }

    if (slot === "set_widget_state" && targetId) {
      const card = this.canvasEl?.querySelector(`.bi-widget[data-wid="${targetId}"]`);
      if (p.visible !== undefined && card) {
        const vis = p.visible === "toggle" ? card.style.display === "none" : Boolean(p.visible);
        card.style.display = vis ? "" : "none";
      }
      if (p.disabled !== undefined) {
        const dis = p.disabled === "toggle" ? !this.widgetFlags[targetId]?.disabled : Boolean(p.disabled);
        this.widgetFlags[targetId] = { ...(this.widgetFlags[targetId] || {}), disabled: dis };
        card?.classList.toggle("is-ctrl-disabled", dis);
        this.rerenderWidget(targetId);
      }
      return;
    }

    if (slot === "exec_command") {
      if (!this.allowActions) {
        showToast("当前只读分享链接未开启后台指令执行权限", "warn");
        return;
      }
      const cmdCode = String(p.command_code || "").trim();
      if (!cmdCode) return;
      const mode = p.mode === "async" ? "async" : "sync";
      const cmdParams = this.resolveObjectTemplates(p.cmdParams || {}, payload);
      const logTargetId = p.logTargetId || "";

      if (mode === "sync") {
        this.widgetFlags[rule.sourceId] = { ...(this.widgetFlags[rule.sourceId] || {}), loading: true };
        this.rerenderWidget(rule.sourceId);
      }
      try {
        const res = await api.execActionCommand({
          command_code: cmdCode,
          mode,
          params: cmdParams,
          trigger_source: rule.sourceId,
        });
        if (this._disposed) return;
        if (mode === "sync") {
          const outText = res.output_value || res.stdout || res.stderr || (res.ok ? "执行成功" : "执行失败");
          if (targetId) {
            this.widgetValues[targetId] = outText;
            this.rerenderWidget(targetId);
          }
          if (logTargetId) {
            this.appendLog(logTargetId, `[同步 ${cmdCode} · ${res.duration_ms}ms] ${outText}`, res.ok ? "ok" : "danger");
          }
          showToast(res.ok ? `指令 ${cmdCode} 执行完成 (${res.duration_ms}ms)` : `指令失败: ${res.stderr}`, res.ok ? "ok" : "danger");
        } else {
          const jobUid = res.job_uid;
          if (logTargetId) this.appendLog(logTargetId, `[异步已提交 ${jobUid}] 正在后台执行 ${cmdCode}…`, "info");
          if (targetId) {
            this.widgetValues[targetId] = `异步任务 ${jobUid} 运行中…`;
            this.rerenderWidget(targetId);
          }
          showToast(`已提交非阻塞任务 ${jobUid}`, "info");
          this._pollAsyncJob(jobUid, targetId, logTargetId, cmdCode);
        }
      } catch (err) {
        if (logTargetId) this.appendLog(logTargetId, `[错误 ${cmdCode}] ${err.message}`, "danger");
        showToast(`指令执行异常: ${err.message}`, "danger");
      } finally {
        if (mode === "sync" && !this._disposed) {
          this.widgetFlags[rule.sourceId] = { ...(this.widgetFlags[rule.sourceId] || {}), loading: false };
          this.rerenderWidget(rule.sourceId);
        }
      }
      return;
    }

    if (slot === "db_mutate") {
      if (!this.allowActions) {
        showToast("当前只读分享链接未开启数据库修改权限", "warn");
        return;
      }
      try {
        const setVals = this.resolveObjectTemplates(p.set_values || {}, payload);
        const whereVals = this.resolveObjectTemplates(p.where_values || {}, payload);
        const res = await api.execDbMutate({
          datasource_id: p.datasource_id || null,
          table_name: p.table_name || "",
          mode: p.mode || "update",
          set_values: setVals,
          where_values: whereVals,
        });
        if (this._disposed) return;
        const msg = `数据库修改成功：${res.table_name} 影响 ${res.affected_rows} 行`;
        showToast(msg, "ok");
        if (targetId) {
          this.widgetValues[targetId] = msg;
          this.rerenderWidget(targetId);
        }
        if (p.logTargetId) this.appendLog(p.logTargetId, `[DB修改] ${msg}`, "ok");
      } catch (err) {
        showToast(`数据库修改失败: ${err.message}`, "danger");
        if (p.logTargetId) this.appendLog(p.logTargetId, `[DB错误] ${err.message}`, "danger");
      }
      return;
    }

    if (slot === "send_web_message") {
      try {
        const title = this.resolveTemplate(p.title || "大屏联动消息", payload);
        const content = this.resolveTemplate(p.content || "", payload);
        await api.sendWebMessage({
          channel: p.channel || "broadcast",
          target: this.resolveTemplate(p.target || "", payload),
          title,
          content,
          level: p.level || "info",
          source: rule.sourceId,
        });
        if (this._disposed) return;
        if (targetId) this.appendLog(targetId, `[Web消息已发] ${title}：${content}`, "ok");
      } catch (err) {
        showToast(`消息发送失败: ${err.message}`, "danger");
      }
      return;
    }

    if (slot === "call_report_py") {
      if (!this.allowActions) {
        showToast("当前只读分享链接未开启报表测算调用权限", "warn");
        return;
      }
      const reportId = Number(p.report_id || 0);
      if (!reportId) return;
      try {
        const callParams = { ...this.vars, ...this.resolveObjectTemplates(p.params || {}, payload) };
        const cells = Array.isArray(p.target_cells)
          ? p.target_cells
          : String(p.target_cells || "").split(",").map((s) => s.trim()).filter(Boolean);
        const res = await api.callReportPy({
          report_id: reportId,
          params: callParams,
          target_cells: cells,
          sheet_index: Number(p.sheet_index || 0),
        });
        if (this._disposed) return;
        const val = res.primary_value ?? JSON.stringify(res.cells || {});
        if (p.varName) {
          this.vars[p.varName] = val;
          this.rerenderVarSubscribers();
        }
        if (targetId) {
          const tw = (this.widgets || []).find((x) => x.id === targetId);
          if (tw?.type === "ctrl_log") this.appendLog(targetId, `[=PY测算 #${reportId} · ${res.elapsed_ms}ms] ${JSON.stringify(res.cells)}`, "ok");
          else {
            this.widgetValues[targetId] = val;
            this.rerenderWidget(targetId);
          }
        }
        showToast(`报表 #${reportId} =PY() 测算完成 (${res.elapsed_ms}ms)`, "ok");
      } catch (err) {
        showToast(`报表 =PY() 测算失败: ${err.message}`, "danger");
      }
      return;
    }

    if (slot === "navigate") {
      const url = this.resolveTemplate(p.url || "", payload);
      if (url && /^https?:\/\//i.test(url)) {
        window.open(url, "_blank", "noopener");
      } else if (typeof this.onNavigate === "function") {
        await this.onNavigate({ targetType: p.targetType, targetId: Number(p.targetId || 0), params: this.vars });
      }
      return;
    }

    if (slot === "switch_state") {
      const stateId = String(this.resolveTemplate(p.stateId ?? "{{event.value}}", payload) || "").trim();
      if (stateId) this.applyUiState(stateId);
      return;
    }

    if (slot === "exec_action") {
      const actCode = String(this.resolveTemplate(p.actionCode ?? "{{event.value}}", payload) || "").trim();
      if (actCode) await this.execAction(actCode, payload);
      return;
    }

    if (slot === "set_action_state") {
      const actCode = String(p.actionCode || "").trim();
      if (actCode) this.setActionState(actCode, p.disabled !== undefined ? Boolean(p.disabled) : !this.isActionDisabled(actCode));
      return;
    }

    if (slot === "filter_widget" && targetId) {
      const val = this.resolveTemplate(p.value ?? "{{event.value}}", payload);
      const fld = String(p.field || "").trim();
      const op = String(p.op || "contains");
      if (!fld || val === "" || val === "全部") {
        delete this.proxyFilters[targetId];
      } else {
        this.proxyFilters[targetId] = { field: fld, op, value: val };
      }
      this.rerenderWidget(targetId);
    }
  }

  _pollAsyncJob(jobUid, resultTargetId, logTargetId, cmdCode, attempt = 0) {
    if (this._disposed || attempt > 40) return;
    const tid = setTimeout(async () => {
      this._pollers.delete(tid);
      if (this._disposed) return;
      try {
        const res = await api.getActionJob(jobUid);
        if (this._disposed) return;
        const job = res.job;
        if (!job || job.status === "running") {
          this._pollAsyncJob(jobUid, resultTargetId, logTargetId, cmdCode, attempt + 1);
          return;
        }
        const outTxt = job.output_value || job.stdout || job.stderr || job.status;
        if (resultTargetId) {
          this.widgetValues[resultTargetId] = outTxt;
          this.rerenderWidget(resultTargetId);
        }
        if (logTargetId) {
          this.appendLog(logTargetId, `[异步完成 ${jobUid} · ${job.duration_ms}ms] ${outTxt}`, job.status === "success" ? "ok" : "danger");
        }
      } catch { /* ignore */ }
    }, 500);
    this._pollers.add(tid);
  }

  switchContainerTab(containerId, tabKey) {
    if (!this.canvasEl) return;
    this.widgetFlags[containerId] = { ...(this.widgetFlags[containerId] || {}), activeTab: tabKey };
    const card = this.canvasEl.querySelector(`.bi-widget[data-wid="${containerId}"]`);
    if (!card) return;
    const containerW = (this.widgets || []).find((x) => x.id === containerId);
    const isDynDs = containerW?.style?.tabSource === "dataset";
    card.querySelectorAll(":scope > .qct-tab-bar [data-qct-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.qctTab === tabKey);
    });
    const childNodes = [...card.querySelectorAll(":scope > .qct-body > .bi-widget[data-parent-tab]")];
    const hasExactMatch = childNodes.some((n) => n.dataset.parentTab === tabKey);
    let shownAny = false;
    childNodes.forEach((childEl) => {
      // 仅当为数据库动态页签且当前页签下无专属子组件时，共享展示默认模板子组件；静态页签严格按页签隔离
      const show = childEl.dataset.parentTab === "__shared__" || (isDynDs && !hasExactMatch ? true : childEl.dataset.parentTab === tabKey);
      childEl.style.display = show ? "" : "none";
      if (show) {
        shownAny = true;
        const cid = childEl.dataset.wid;
        requestAnimationFrame(() => { if (!this._disposed) this.rerenderWidget(cid); });
      }
    });
    if (shownAny) {
      this._resizeNestedCharts(card);
      setTimeout(() => { if (!this._disposed) window.dispatchEvent(new Event("resize")); }, 60);
    }
  }

  /** 切入新子页并完成 DOM 挂载后调用：自动消化跨页挂起指令并触发页面级 onPageEnter 钩子 */
  async flushPendingPageCalls() {
    if (this._disposed) return;
    const queue = this.sharedState.pendingPageCalls || [];
    const mine = [];
    const rest = [];
    for (const item of queue) {
      if (Number(item?.targetPageIdx) === this.activePageIdx) mine.push(item);
      else rest.push(item);
    }
    this.sharedState.pendingPageCalls = rest;
    for (const item of mine) {
      if (this._disposed) return;
      if (item?.rule?.slot) {
        await this._execSlot(item.rule, item.payload || {});
      }
    }
    // 触发页面级生命周期钩子 onPageEnter（sourceId === "__page__"）
    const pageRules = (this.config.interactions || []).filter(
      (r) => r && r.enabled !== false && r.sourceId === "__page__" && r.signal === "onPageEnter"
    );
    const pgPayload = { pageIndex: this.activePageIdx, pageName: this.vars._page_name || "", value: this.activePageIdx };
    for (const r of pageRules) {
      if (r.params?.pageIndex !== undefined && Number(r.params.pageIndex) !== this.activePageIdx) continue;
      if (this.evalCondition(r.condition, pgPayload)) {
        await this._execSlot(r, pgPayload);
      }
    }
  }

  /** 采集指定弹窗容器内所有输入类子控件的当前值（以 objectName 优先，否则以 widget.id 为键） */
  collectDialogFormValues(dialogId) {
    const form = {};
    const byId = {};
    (this.widgets || []).forEach((w) => {
      if (w.parentId === dialogId) {
        const key = String(w.objectName || w.id);
        const val = Object.prototype.hasOwnProperty.call(this.widgetValues, w.id)
          ? this.widgetValues[w.id]
          : w.style?.defaultValue;
        if (val !== undefined) {
          form[key] = val;
          byId[w.id] = val;
        }
      }
    });
    return { form, byId };
  }

  /** 将指定弹窗置顶到叠层栈顶 */
  bringDialogToFront(dialogId) {
    const stack = this.sharedState.dialogStack || [];
    const idx = stack.indexOf(dialogId);
    if (idx >= 0) stack.splice(idx, 1);
    stack.push(dialogId);
    stack.forEach((id, i) => {
      const el = this.canvasEl?.querySelector(`.qct-dialog-backdrop[data-dlg-id="${id}"]`);
      if (el) el.style.zIndex = String(600 + i * 10);
    });
  }

  setDialogVisible(dialogId, open, openPayload = {}) {
    if (!this.canvasEl) return;
    this.widgetFlags[dialogId] = { ...(this.widgetFlags[dialogId] || {}), dialogOpen: !!open };
    const wrap = this.canvasEl.querySelector(`.qct-dialog-backdrop[data-dlg-id="${dialogId}"]`);
    if (!wrap) return;
    wrap.hidden = !open;
    const stack = this.sharedState.dialogStack || [];
    if (open) {
      this.bringDialogToFront(dialogId);
      wrap.querySelectorAll(".bi-widget[data-wid]").forEach((childEl) => {
        requestAnimationFrame(() => { if (!this._disposed) this.rerenderWidget(childEl.dataset.wid); });
      });
      this._resizeNestedCharts(wrap);
      this.emit(dialogId, "onOpen", { dialogId, ...(openPayload || {}), value: "open" });
    } else {
      const idx = stack.indexOf(dialogId);
      if (idx >= 0) stack.splice(idx, 1);
    }
  }

  /** 按 Qt QDialog 结果语义关闭弹窗：自动采集子表单并依次触发 onAccept / onReject / onActionButton / onClose */
  async finishDialog(dialogId, result = "close", extraPayload = {}) {
    if (!dialogId) return;
    const { form, byId } = this.collectDialogFormValues(dialogId);
    const normRes = String(result || "close").toLowerCase();
    const accepted = normRes === "accept" || normRes === "accepted" || normRes === "ok";
    const rejected = normRes === "reject" || normRes === "rejected" || normRes === "cancel";
    const dlgCtx = this.sharedState.dialogContexts?.[dialogId] || {};
    const evPayload = {
      ...dlgCtx,
      ...(extraPayload || {}),
      dialogId,
      result: accepted ? "accepted" : (rejected ? "rejected" : normRes),
      accepted,
      rejected,
      form,
      values: byId,
      value: extraPayload?.buttonKey || (accepted ? "accepted" : (rejected ? "rejected" : normRes)),
    };
    this.vars._last_dialog_id = dialogId;
    this.vars._last_dialog_result = evPayload.result;
    this.setDialogVisible(dialogId, false);
    this.rerenderVarSubscribers();

    if (extraPayload?.buttonKey) {
      await this.emit(dialogId, "onActionButton", evPayload);
    }
    if (accepted) {
      await this.emit(dialogId, "onAccept", evPayload);
    } else if (rejected) {
      await this.emit(dialogId, "onReject", evPayload);
    }
    await this.emit(dialogId, "onClose", evPayload);
  }

  /** 类 Qt QMessageBox 模态确认/取消双分支弹窗（支持三主题与危险默认聚焦安全取消项） */
  openConfirmBranchModal(opts = {}) {
    const title = String(opts.title || "操作确认");
    const message = String(opts.message || "确认执行此操作？");
    const level = ["info", "warn", "danger"].includes(opts.level) ? opts.level : "warn";
    const okText = String(opts.okText || "确认");
    const cancelText = String(opts.cancelText || "取消");

    if (typeof document === "undefined") {
      return Promise.resolve({ accepted: true, result: "accepted" });
    }
    return new Promise((resolve) => {
      document.querySelector(".qct-msgbox-backdrop")?.remove();
      const bd = document.createElement("div");
      bd.className = `qct-msgbox-backdrop is-lvl-${level}`;
      const iconMap = { info: "ℹ", warn: "⚠", danger: "⛔" };
      bd.innerHTML = `
        <div class="qct-msgbox-box" role="dialog" aria-modal="true">
          <div class="qct-msgbox-head">
            <span class="qct-msgbox-title"><span class="qct-msgbox-ico">${iconMap[level] || "⚠"}</span>${_esc(title)}</span>
            <button type="button" class="btn btn-xs btn-ghost" data-mb-act="cancel">✕</button>
          </div>
          <div class="qct-msgbox-body">${_esc(message).replace(/\n/g, "<br>")}</div>
          <div class="qct-msgbox-foot">
            <button type="button" class="btn btn-xs" data-mb-act="cancel">${_esc(cancelText)}</button>
            <button type="button" class="btn btn-xs ${level === "danger" ? "btn-danger" : "btn-primary"}" data-mb-act="ok">${_esc(okText)}</button>
          </div>
        </div>
      `;
      document.body.appendChild(bd);
      let settled = false;
      const done = (accepted) => {
        if (settled) return;
        settled = true;
        window.removeEventListener("keydown", onKey, true);
        bd.remove();
        resolve({ accepted, result: accepted ? "accepted" : "rejected" });
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); done(false); }
        else if (ev.key === "Enter" && level !== "danger") { ev.preventDefault(); ev.stopPropagation(); done(true); }
      };
      window.addEventListener("keydown", onKey, true);
      bd.querySelectorAll('[data-mb-act="cancel"]').forEach((b) => b.addEventListener("click", () => done(false)));
      bd.querySelector('[data-mb-act="ok"]')?.addEventListener("click", () => done(true));
      bd.addEventListener("mousedown", (ev) => { if (ev.target === bd) done(false); });
      // 高危操作默认聚焦安全取消按钮，符合界面防误触规范
      const focusTarget = level === "danger"
        ? bd.querySelector('.qct-msgbox-foot [data-mb-act="cancel"]')
        : bd.querySelector('[data-mb-act="ok"]');
      requestAnimationFrame(() => focusTarget?.focus());
    });
  }

  /** 按数据集原刷新路径局部重拉受影响数据集并刷新同屏所有同源组件（性能优化：only_datasets） */
  async _refreshAfterWriteback(datasetCode) {
    if (!this.dashboardId || this._disposed) return;
    try {
      const opts = datasetCode ? { only_datasets: [datasetCode] } : {};
      const res = await api.fetchDashboardData(this.dashboardId, this.vars, this.draftConfig, opts);
      if (this._disposed) return;
      if (res && res.datasets) {
        this.datasetsMap = { ...this.datasetsMap, ...res.datasets };
        this.onDataRefreshed?.(this.datasetsMap);
        (this.widgets || []).forEach((w) => {
          const wCode = w.dataConfig?.datasetCode || "";
          if (!datasetCode || wCode === datasetCode || w.type === "ctrl_label" || w.type === "ctrl_lcd") {
            this.rerenderWidget(w.id);
          }
        });
      }
    } catch (err) {
      showToast(`回写后刷新失败: ${err.message}`, "warn");
    }
  }

  /** 提交单点/批量更新、行内新增或提交审批队列，含审计日志回执与一键撤销 */
  async executeWritebackCommit(widget, updates, reason = "", mode = "update") {
    if (!this.allowActions) {
      showToast("当前只读分享链接未开启数据回写权限", "warn");
      return null;
    }
    const dc = widget.dataConfig || {};
    const ec = widget.editConfig || {};
    const dsCode = dc.datasetCode || "";
    if (!dsCode) {
      showToast("该组件未绑定数据集，无法沿原路径回写", "warn");
      return null;
    }
    const payload = {
      dataset_code: dsCode,
      updates,
      table_override: ec.tableName || "",
      pk_override: ec.pkField || "",
      allowed_fields: mode === "update" && ec.scope === "columns" && Array.isArray(ec.editableFields) ? ec.editableFields : [],
      min_val: ec.minVal !== undefined && ec.minVal !== null && ec.minVal !== "" ? Number(ec.minVal) : null,
      max_val: ec.maxVal !== undefined && ec.maxVal !== null && ec.maxVal !== "" ? Number(ec.maxVal) : null,
      reason: String(reason || "").trim(),
      dashboard_id: this.dashboardId || null,
      widget_id: widget.id || "",
      widget_type: widget.type || "",
      mode,
      require_approval: Boolean(ec.requireApproval),
    };
    const res = await api.execDatasetWriteback(payload);
    if (this._disposed) return res;
    if (res.pending_approval) {
      this._broadcastLogToAllConsoles(
        `[待审批 ${res.approval_uid}] ${res.table_name} 提交 ${res.updated_items} 项变更等待管理员审核`,
        "info"
      );
      showToast(`已提交审批队列 (${res.approval_uid})，待管理员审核后落库`, "info");
      return res;
    }
    const summary = (res.diffs || [])
      .slice(0, 3)
      .map((d) => `${d.field}: ${d.before}→${d.after}`)
      .join("；");
    this._broadcastLogToAllConsoles(
      `[回写审计 ${res.batch_id}] ${res.table_name} 影响 ${res.affected_rows} 行 | ${summary}${reason ? ` | 备注:${reason}` : ""}`,
      "ok"
    );
    await this._refreshAfterWriteback(dsCode);
    await this.emit(widget.id, "onDataWriteback", {
      batch_id: res.batch_id,
      table_name: res.table_name,
      affected_rows: res.affected_rows,
      updated_items: res.updated_items,
      summary,
      value: summary,
      label: summary,
    });
    showToast(`已回写 ${res.table_name}（${res.affected_rows} 行）`, "ok", {
      actionLabel: "↺ 撤销回滚",
      duration: 7500,
      onAction: async () => {
        try {
          await api.rollbackWriteback(res.batch_id, res.datasource_id || null);
          showToast(`已撤销批次 ${res.batch_id}`, "info");
          await this._refreshAfterWriteback(dsCode);
        } catch (err) {
          showToast(`撤销失败: ${err.message}`, "danger");
        }
      },
    });
    return res;
  }

  /** 双击单元格/单值元素弹窗修改并原路径回写 */
  openWritebackModal(req) {
    if (!this.allowActions) {
      showToast("当前只读分享链接未开启数据回写权限", "warn");
      return;
    }
    const { widget, field, oldValue, row = {}, pkField = "", xLabel = "" } = req || {};
    if (!widget || !field) return;
    const ec = widget.editConfig || {};
    const dc = widget.dataConfig || {};
    const dsCode = dc.datasetCode || "";
    const resolvedPk = pkField || ec.pkField || (Object.prototype.hasOwnProperty.call(row, "id") ? "id" : Object.keys(row)[0] || "");
    const pkVal = resolvedPk ? row[resolvedPk] : "";
    if (!resolvedPk || pkVal === undefined || pkVal === "") {
      showToast("无法定位记录主键，请在组件回写配置中指定主键列", "warn");
      return;
    }
    const isNum = typeof oldValue === "number" || (ec.minVal != null || ec.maxVal != null || ec.step != null);
    document.getElementById("rtWritebackOverlay")?.remove();
    const ov = document.createElement("div");
    ov.id = "rtWritebackOverlay";
    ov.className = "modal-overlay open";
    ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.62);backdrop-filter:blur(2px);";
    ov.innerHTML = `
      <div class="modal-dialog" style="width:420px;max-width:94vw;background:var(--bg-elevated, #ffffff);border:1px solid var(--border);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.35);">
        <div class="modal-head">
          <span>✎ 修改并回写数据库</span>
          <button type="button" class="btn btn-xs btn-ghost" data-wb-close>✕</button>
        </div>
        <div class="modal-body" style="padding:10px 14px;">
          <div class="prop-grid" style="grid-template-columns:82px 1fr;gap:6px 8px;">
            <label>原刷新路径</label>
            <div class="mono" style="font-size:11.5px;color:var(--accent);">${_esc(dsCode)} → ${_esc(ec.tableName || "自动溯源源表")}.${_esc(field)}</div>
            <label>定位记录</label>
            <div class="mono" style="font-size:11.5px;">${_esc(resolvedPk)} = ${_esc(pkVal)}${xLabel ? ` (${_esc(xLabel)})` : ""}</div>
            <label>当前原值</label>
            <div class="mono" style="font-size:12px;color:var(--text-secondary);">${_esc(oldValue ?? "")}</div>
            <label>修改新值</label>
            <input id="rtWbNewVal" class="ctrl-input mono" type="${isNum ? "number" : "text"}" ${ec.step ? `step="${ec.step}"` : 'step="any"'} ${ec.minVal != null && ec.minVal !== "" ? `min="${ec.minVal}"` : ""} ${ec.maxVal != null && ec.maxVal !== "" ? `max="${ec.maxVal}"` : ""} value="${_esc(oldValue ?? "")}" />
            <label>审计备注${ec.requireReason ? " *" : ""}</label>
            <input id="rtWbReason" class="ctrl-input" type="text" placeholder="可选，记录到数据审计日志" />
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 14px;">
          <button type="button" class="btn btn-xs" data-wb-close>取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="rtWbConfirm">✓ 确认回写</button>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelectorAll("[data-wb-close]").forEach((b) => b.addEventListener("click", close));
    const inp = ov.querySelector("#rtWbNewVal");
    inp?.focus();
    inp?.select();
    const doSave = async () => {
      const rawNew = inp?.value ?? "";
      const newVal = isNum && rawNew !== "" && !Number.isNaN(Number(rawNew)) ? Number(rawNew) : rawNew;
      const reason = ov.querySelector("#rtWbReason")?.value?.trim() || "";
      if (ec.requireReason && !reason) {
        showToast("请填写审计备注", "warn");
        return;
      }
      const btn = ov.querySelector("#rtWbConfirm");
      if (btn) btn.disabled = true;
      try {
        await this.executeWritebackCommit(
          widget,
          [{ field, value: newVal, pk_field: resolvedPk, pk_value: pkVal, old_value: oldValue }],
          reason
        );
        close();
      } catch (err) {
        showToast(`回写失败: ${err.message}`, "danger");
        if (btn) btn.disabled = false;
      }
    };
    ov.querySelector("#rtWbConfirm")?.addEventListener("click", doSave);
    inp?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doSave();
      else if (e.key === "Escape") close();
    });
  }

  /** 曲线连续拖拽后批量 Diff 确认弹窗并单事务原路径回写 */
  openBatchWritebackModal(req) {
    if (!this.allowActions) {
      showToast("当前只读分享链接未开启数据回写权限", "warn");
      return;
    }
    const { widget, field, xField = "", pkField = "", changes = [] } = req || {};
    if (!widget || !changes.length) return;
    const ec = widget.editConfig || {};
    const dc = widget.dataConfig || {};
    const dsCode = dc.datasetCode || "";
    const resolvedPk = pkField || ec.pkField || xField || "id";
    const uniqFields = [...new Set(changes.map((c) => c.field || field).filter(Boolean))];
    if (!uniqFields.length) return;
    const isMultiSeries = uniqFields.length > 1;

    document.getElementById("rtWritebackOverlay")?.remove();
    const ov = document.createElement("div");
    ov.id = "rtWritebackOverlay";
    ov.className = "modal-overlay open";
    ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.62);backdrop-filter:blur(2px);";
    const previewChanges = changes.slice(0, 60);
    const rowsHtml = previewChanges
      .map((c, idx) => {
        const delta = Number((Number(c.newValue) - Number(c.oldValue)).toFixed(2));
        const colTag = c.dbField && c.dbField !== c.field ? ` [${c.dbField}]` : "";
        return `<tr>
          <td class="num mono">${idx + 1}</td>
          ${isMultiSeries ? `<td>${_esc((c.seriesTitle || c.field || field) + colTag)}</td>` : ""}
          <td class="mono">${_esc(c.xLabel ?? c.row?.[resolvedPk] ?? "")}${!isMultiSeries && colTag ? _esc(colTag) : ""}</td>
          <td class="num mono">${_esc(c.oldValue)}</td>
          <td class="num mono" style="color:var(--accent);font-weight:700;">${_esc(c.newValue)}</td>
          <td class="num mono" style="color:${delta >= 0 ? "#10B981" : "#EF4444"};">${delta >= 0 ? "+" : ""}${delta}</td>
        </tr>`;
      })
      .join("") + (changes.length > 60 ? `<tr><td colspan="${isMultiSeries ? 6 : 5}" style="text-align:center;color:var(--text-tertiary);">… 其余 ${changes.length - 60} 个点位省略预览，提交时将全部原子写入</td></tr>` : "");
    const modalTitle = isMultiSeries
      ? `📈 确认多曲线批量回写（${uniqFields.length} 条曲线 · ${changes.length} 点）`
      : `📈 确认曲线拖拽批量回写（${changes.length} 点）`;
    ov.innerHTML = `
      <div class="modal-dialog" style="width:${isMultiSeries ? 600 : 520}px;max-width:95vw;background:var(--bg-elevated, #ffffff);border:1px solid var(--border);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.35);">
        <div class="modal-head">
          <span>${modalTitle}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-wb-close>✕</button>
        </div>
        <div class="modal-body" style="padding:10px 14px;">
          <div style="font-size:11.5px;margin-bottom:6px;" class="mono">
            路径：${_esc(dsCode)} → ${_esc(ec.tableName || "自动溯源源表")}.${_esc(uniqFields.join(" / "))}（定位键：${_esc(resolvedPk)}）
          </div>
          <div class="table-wrap" style="max-height:240px;overflow:auto;border:1px solid var(--border);border-radius:4px;">
            <table class="data-table">
              <thead><tr><th style="width:40px;">#</th>${isMultiSeries ? "<th>曲线 / 字段</th>" : ""}<th>点位 (${_esc(resolvedPk)})</th><th>原值</th><th>新值</th><th>差值</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          <div class="prop-grid" style="grid-template-columns:82px 1fr;gap:6px 8px;margin-top:8px;">
            <label>审计备注${ec.requireReason ? " *" : ""}</label>
            <input id="rtWbBatchReason" class="ctrl-input" type="text" placeholder="可选，记录到数据审计日志" />
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 14px;">
          <button type="button" class="btn btn-xs" data-wb-close>取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="rtWbBatchConfirm">✓ 原子提交回写</button>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelectorAll("[data-wb-close]").forEach((b) => b.addEventListener("click", close));
    ov.querySelector("#rtWbBatchConfirm")?.addEventListener("click", async () => {
      const reason = ov.querySelector("#rtWbBatchReason")?.value?.trim() || "";
      if (ec.requireReason && !reason) {
        showToast("请填写审计备注", "warn");
        return;
      }
      const btn = ov.querySelector("#rtWbBatchConfirm");
      if (btn) btn.disabled = true;
      try {
        const updates = changes.map((c) => {
          const targetField = c.dbField || c.field || field;
          if (c.whereKeys && typeof c.whereKeys === "object" && Object.keys(c.whereKeys).length) {
            return {
              field: targetField,
              value: c.newValue,
              where_keys: c.whereKeys,
              old_value: c.oldValue,
            };
          }
          const pkVal = c.row && Object.prototype.hasOwnProperty.call(c.row, resolvedPk) ? c.row[resolvedPk] : c.xLabel;
          return {
            field: targetField,
            value: c.newValue,
            pk_field: resolvedPk,
            pk_value: pkVal,
            old_value: c.oldValue,
          };
        });
        await this.executeWritebackCommit(widget, updates, reason);
        // 清理时间序列曲线等持久化容器上本次涉及的所有曲线脏点，确保未存徽标全部清零
        const tsBody = this.canvasEl?.querySelector(`.bi-widget[data-wid="${widget.id}"] > .bi-widget-body`);
        const tsDirty = tsBody?.__tsState?.dirtyMap;
        if (tsDirty instanceof Map) {
          uniqFields.forEach((f) => {
            const prefix = `${f}::`;
            [...tsDirty.keys()].forEach((k) => {
              if (String(k).startsWith(prefix)) tsDirty.delete(k);
            });
          });
        }
        if (typeof req.onSuccess === "function") req.onSuccess();
        close();
      } catch (err) {
        showToast(`批量回写失败: ${err.message}`, "danger");
        if (btn) btn.disabled = false;
      }
    });
  }

  /** 表格行内快捷新增记录弹窗（mode="insert"） */
  openInsertRowModal(req) {
    if (!this.allowActions) {
      showToast("当前只读分享链接未开启数据写入权限", "warn");
      return;
    }
    const { widget, columns = [] } = req || {};
    if (!widget || !columns.length) return;
    document.getElementById("rtWritebackOverlay")?.remove();
    const ov = document.createElement("div");
    ov.id = "rtWritebackOverlay";
    ov.className = "modal-overlay open";
    ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.62);backdrop-filter:blur(2px);";
    ov.innerHTML = `
      <div class="modal-dialog" style="width:440px;max-width:94vw;background:var(--bg-elevated,#fff);border:1px solid var(--border);border-radius:8px;box-shadow:0 18px 48px rgba(0,0,0,0.35);">
        <div class="modal-head"><span>＋ 新增数据库记录</span><button type="button" class="btn btn-xs btn-ghost" data-wb-close>✕</button></div>
        <div class="modal-body" style="padding:10px 14px;max-height:60vh;overflow:auto;">
          <div class="prop-grid" style="grid-template-columns:96px 1fr;gap:6px 8px;">
            ${columns.map((c) => `<label class="mono">${_esc(c)}</label><input class="ctrl-input mono" data-ins-col="${_esc(c)}" placeholder="${_esc(c)}" />`).join("")}
            <label>审计备注</label><input class="ctrl-input" id="rtInsReason" placeholder="可选" />
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 14px;">
          <button type="button" class="btn btn-xs" data-wb-close>取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="rtInsConfirm">✓ 确认新增</button>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelectorAll("[data-wb-close]").forEach((b) => b.addEventListener("click", close));
    ov.querySelector("#rtInsConfirm")?.addEventListener("click", async () => {
      const values = {};
      ov.querySelectorAll("[data-ins-col]").forEach((inp) => {
        const v = inp.value.trim();
        if (v !== "") values[inp.dataset.insCol] = !Number.isNaN(Number(v)) && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
      });
      if (!Object.keys(values).length) { showToast("请至少填写一个字段值", "warn"); return; }
      const btn = ov.querySelector("#rtInsConfirm");
      if (btn) btn.disabled = true;
      try {
        await this.executeWritebackCommit(widget, [{ values }], ov.querySelector("#rtInsReason")?.value?.trim() || "", "insert");
        close();
      } catch (err) {
        showToast(`新增失败: ${err.message}`, "danger");
        if (btn) btn.disabled = false;
      }
    });
  }
}

/**
 * 解析容器页签列表：支持人工指定 (manual) 与从数据库数据集动态获取 (dataset)
 */
export function resolveContainerTabs(w, datasetsMap = {}) {
  const st = w?.style || {};
  const dc = w?.dataConfig || {};
  if (st.tabSource === "dataset" && dc.datasetCode) {
    const rows = datasetsMap?.[dc.datasetCode]?.rows || [];
    if (rows.length) {
      const keyFld = st.tabKeyField || dc.xField || Object.keys(rows[0])[0];
      const lblFld = st.tabLabelField || keyFld;
      const seen = new Set();
      const dynTabs = [];
      for (const r of rows) {
        const k = String(r?.[keyFld] ?? "").trim();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        dynTabs.push({ key: k, label: String(r?.[lblFld] ?? k) });
        if (dynTabs.length >= 30) break;
      }
      if (dynTabs.length) return dynTabs;
    }
  }
  return Array.isArray(st.tabs) && st.tabs.length ? st.tabs : [{ key: "tab_1", label: "页签 1" }];
}

/**
 * 扁平 parentId + parentTab 逻辑挂载的 Qt 容器与顶级组件统一渲染器（预览态与交互试跑态共用）
 */
export function renderScreenWithContainers(canvasEl, widgets, createWidgetNodeFn, options = {}) {
  const runtime = options.runtime || null;
  const designMode = Boolean(options.designMode);
  const activeDesignDialogId = designMode ? (options.activeDesignDialogId || null) : null;
  const onExitDesignDialog = typeof options.onExitDesignDialog === "function" ? options.onExitDesignDialog : null;
  const datasetsMap = options.datasetsMap || runtime?.datasetsMap || {};
  const visibleList = (widgets || []).filter((w) => w.visible !== false).sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
  const idSet = new Set(visibleList.map((w) => w.id));

  const childrenByParent = new Map();
  const topLevel = [];
  visibleList.forEach((w) => {
    if (w.parentId && idSet.has(w.parentId)) {
      if (!childrenByParent.has(w.parentId)) childrenByParent.set(w.parentId, []);
      childrenByParent.get(w.parentId).push(w);
    } else {
      topLevel.push(w);
    }
  });

  const mountOne = (w, hostEl, forcedTab = null) => {
    if (w.type === "ctrl_dialog" && !designMode) {
      const st = w.style || {};
      const showFooter = st.showFooter !== false;
      const okText = String(st.okText || "确认");
      const cancelText = String(st.cancelText || "取消");
      const okDanger = Boolean(st.okDanger);
      const closeOnMask = st.closeOnMask !== false;
      const extraBtns = Array.isArray(st.extraButtons) ? st.extraButtons : [];

      const bd = document.createElement("div");
      bd.className = "qct-dialog-backdrop";
      bd.dataset.dlgId = w.id;
      bd.hidden = !runtime?.widgetFlags?.[w.id]?.dialogOpen;
      const box = document.createElement("div");
      box.className = "qct-dialog-box";
      box.style.width = `${Number(st.width || w.w || 480)}px`;
      box.style.height = `${Number(st.height || w.h || 280)}px`;
      const extraBtnsHtml = extraBtns
        .filter((eb) => eb && (eb.key || eb.label))
        .map((eb) => {
          const cls = eb.variant === "danger" ? "btn-danger" : (eb.variant === "primary" ? "btn-primary" : "");
          return `<button type="button" class="btn btn-xs ${cls}" data-qct-dlg-extra="${_esc(eb.key || eb.label)}" data-qct-dlg-res="${_esc(eb.result || "close")}">${_esc(eb.label || eb.key)}</button>`;
        })
        .join("");
      box.innerHTML = `
        <div class="qct-dialog-head">
          <span>${_esc(_resolveWidgetTitle(w, "弹窗标题").replace(/\s*\(Q[^)]*\)\s*$/i, ""))}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-qct-dlg-close title="关闭">✕</button>
        </div>
        <div class="qct-body qct-dialog-body"></div>
        ${showFooter ? `
        <div class="qct-dialog-foot">
          <div class="qct-dialog-foot-extra">${extraBtnsHtml}</div>
          <div class="qct-dialog-foot-std">
            ${cancelText ? `<button type="button" class="btn btn-xs" data-qct-dlg-reject>${_esc(cancelText)}</button>` : ""}
            ${okText ? `<button type="button" class="btn btn-xs ${okDanger ? "btn-danger" : "btn-primary"}" data-qct-dlg-accept>${_esc(okText)}</button>` : ""}
          </div>
        </div>` : ""}
      `;
      bd.appendChild(box);
      const dlgBody = box.querySelector(".qct-dialog-body");
      (childrenByParent.get(w.id) || []).forEach((cw) => mountOne(cw, dlgBody));
      box.addEventListener("mousedown", () => {
        runtime?.bringDialogToFront?.(w.id);
      });
      box.querySelector("[data-qct-dlg-close]")?.addEventListener("click", () => {
        runtime?.finishDialog(w.id, "reject", { via: "close_btn" });
      });
      box.querySelector("[data-qct-dlg-reject]")?.addEventListener("click", () => {
        runtime?.finishDialog(w.id, "reject", { via: "cancel_btn", buttonLabel: cancelText });
      });
      box.querySelector("[data-qct-dlg-accept]")?.addEventListener("click", () => {
        runtime?.finishDialog(w.id, "accept", { via: "ok_btn", buttonLabel: okText });
      });
      box.querySelectorAll("[data-qct-dlg-extra]").forEach((eb) => {
        eb.addEventListener("click", () => {
          runtime?.finishDialog(w.id, eb.dataset.qctDlgRes || "close", {
            via: "extra_btn",
            buttonKey: eb.dataset.qctDlgExtra || "",
            buttonLabel: eb.textContent || "",
          });
        });
      });
      bd.addEventListener("mousedown", (e) => {
        if (e.target === bd && closeOnMask) {
          runtime?.finishDialog(w.id, "reject", { via: "mask" });
        }
      });
      canvasEl.appendChild(bd);
      return;
    }

    const node = createWidgetNodeFn(w);
    if (node && node.style && w && w.style) {
      const st = w.style;
      if (st.cardBg !== undefined && st.cardBg !== "") node.style.background = String(st.cardBg);
      if (st.borderRadius !== undefined && st.borderRadius !== "") node.style.borderRadius = `${Math.max(0, Number(st.borderRadius) || 0)}px`;
      if (st.borderWidth !== undefined && st.borderWidth !== "") {
        const bw = Math.max(0, Number(st.borderWidth) || 0);
        node.style.borderWidth = `${bw}px`;
        node.style.borderStyle = bw > 0 ? "solid" : "none";
      }
      if (st.borderColor !== undefined && st.borderColor !== "") node.style.borderColor = String(st.borderColor);
      if (st.boxShadow !== undefined && st.boxShadow !== "") node.style.boxShadow = String(st.boxShadow);
    }
    if (forcedTab !== null) node.dataset.parentTab = forcedTab;
    hostEl.appendChild(node);

    if (CONTAINER_WIDGET_TYPES.has(w.type)) {
      node.classList.add("is-qt-container", `is-${w.type}`);
      const oldBody = node.querySelector(":scope > .bi-widget-body");
      if (oldBody) oldBody.remove();

      const st = w.style || {};
      const kids = childrenByParent.get(w.id) || [];

      if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container") {
        const tabs = resolveContainerTabs(w, datasetsMap);
        const isDynDs = st.tabSource === "dataset";
        const activeTab = runtime?.widgetFlags?.[w.id]?.activeTab || (tabs.some((tb) => tb.key === st.activeTab) ? st.activeTab : tabs[0].key);
        if (w.type === "ctrl_tab_container" || designMode) {
          const bar = document.createElement("div");
          bar.className = "qct-tab-bar";
          bar.innerHTML = tabs
            .map((tb) => {
              const isAct = tb.key === activeTab;
              const delBtn = designMode && !isDynDs && tabs.length > 1
                ? `<span class="qct-tab-del" data-qct-tab-del="${_esc(tb.key)}" title="删除此页签">×</span>`
                : "";
              return `<button type="button" class="qct-tab-btn ${isAct ? "active" : ""}" data-qct-tab="${_esc(tb.key)}" title="${designMode && !isDynDs ? "单击切换，双击改名" : _esc(tb.label || tb.key)}"><span class="qct-tab-lbl">${_esc(tb.label || tb.key)}</span>${delBtn}</button>`;
            })
            .join("") +
            (designMode && !isDynDs ? `<button type="button" class="qct-tab-add" data-qct-tab-add title="新增一个页签">＋</button>` : "") +
            (designMode && isDynDs ? `<span class="qct-tab-ds-tag mono" title="页签由数据库数据集动态生成">DB:${_esc(w.dataConfig?.datasetCode || "未选")}</span>` : "");
          node.appendChild(bar);
          bar.addEventListener("click", (ev) => {
            const addBtn = ev.target.closest("[data-qct-tab-add]");
            if (addBtn && designMode) {
              ev.stopPropagation();
              options.onDesignTabsChange?.(w, "add", {});
              return;
            }
            const delSpan = ev.target.closest("[data-qct-tab-del]");
            if (delSpan && designMode) {
              ev.stopPropagation();
              options.onDesignTabsChange?.(w, "delete", { key: delSpan.dataset.qctTabDel });
              return;
            }
            const btn = ev.target.closest("[data-qct-tab]");
            if (!btn) return;
            ev.stopPropagation();
            const tk = btn.dataset.qctTab;
            if (designMode) {
              w.style = { ...(w.style || {}), activeTab: tk };
              options.onDesignTabSwitch?.(w, tk);
            } else {
              runtime?.switchContainerTab(w.id, tk);
              runtime?.emit(w.id, "onTabChange", { tabKey: tk, value: tk, label: btn.querySelector(".qct-tab-lbl")?.textContent || btn.textContent });
            }
          });
          if (designMode && !isDynDs) {
            bar.addEventListener("dblclick", (ev) => {
              const btn = ev.target.closest("[data-qct-tab]");
              if (!btn) return;
              ev.stopPropagation();
              const tk = btn.dataset.qctTab;
              const curLbl = btn.querySelector(".qct-tab-lbl")?.textContent || tk;
              openQuickFormModal({
                title: "修改页签名称",
                fields: [{ name: "label", label: "页签名称", type: "text", value: curLbl, placeholder: "输入页签标题" }],
                onConfirm: (vals) => {
                  const nextLbl = String(vals.label || "").trim();
                  if (nextLbl) options.onDesignTabsChange?.(w, "rename", { key: tk, label: nextLbl });
                },
              });
            });
          }
        }
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body";
        node.appendChild(bodyDiv);
        const tabKeySet = new Set(tabs.map((tb) => tb.key));
        const normTab = (raw) => {
          if (!raw) return tabs[0].key;
          if (raw === "__shared__" || tabKeySet.has(raw)) return raw;
          return tabs[0].key;
        };
        const hasExactKid = kids.some((cw) => normTab(cw.parentTab) === activeTab);
        kids.forEach((cw) => {
          const cTab = normTab(cw.parentTab);
          mountOne(cw, bodyDiv, cTab);
          const cNode = bodyDiv.querySelector(`:scope > .bi-widget[data-wid="${cw.id}"]`);
          const shouldHide = isDynDs && !hasExactKid ? false : (cTab !== "__shared__" && cTab !== activeTab);
          if (cNode && shouldHide) cNode.style.display = "none";
        });
      } else if (w.type === "ctrl_group_box" || w.type === "ctrl_dialog") {
        const rawTitle = String(w.title || "").trim();
        const cleanTitle = rawTitle.replace(/\s*\(Q[^)]*\)\s*$/i, "").trim();
        const isDefaultGrpTitle = !cleanTitle || /^(分组框|QGroupBox|弹窗容器|模态弹窗)$/i.test(cleanTitle);
        const isDialog = w.type === "ctrl_dialog";
        const showHead = isDialog
          ? st.showHeader !== false
          : (st.showHeader !== false && !!cleanTitle && (designMode || st.showHeader === true || !isDefaultGrpTitle));
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body";
        if (showHead) {
          const head = document.createElement("div");
          head.className = "qct-grp-head";
          const displayTitle = isDialog
            ? (cleanTitle && !/^模态弹窗$/i.test(cleanTitle) ? _resolveWidgetTitle({ ...w, title: cleanTitle }, "弹窗标题") : "弹窗标题")
            : _resolveWidgetTitle({ ...w, title: cleanTitle }, "分组标题");
          const closeDesignBtn = isDialog && designMode
            ? '<button type="button" class="btn btn-xs btn-ghost bi-dlg-design-close" data-qct-dlg-exit title="返回主画布 (Esc)">✕ 返回主画布</button>'
            : "";
          head.innerHTML = `<span>${_esc(displayTitle)}</span>${closeDesignBtn}${st.collapsible ? '<button type="button" class="btn btn-xs btn-ghost" data-qct-collapse>▾</button>' : ""}`;
          node.appendChild(head);
          head.querySelector("[data-qct-dlg-exit]")?.addEventListener("mousedown", (ev) => ev.stopPropagation());
          head.querySelector("[data-qct-dlg-exit]")?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            onExitDesignDialog?.();
          });
          head.querySelector("[data-qct-collapse]")?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const collapsed = bodyDiv.style.display !== "none";
            bodyDiv.style.display = collapsed ? "none" : "";
            ev.currentTarget.textContent = collapsed ? "▸" : "▾";
            runtime?.emit(w.id, "onToggleCollapse", { collapsed, value: collapsed });
          });
        } else if (!isDialog) {
          if (designMode) {
            node.classList.add("is-clean-design-container");
            const tag = document.createElement("span");
            tag.className = "qct-floating-tag";
            tag.textContent = "分组框";
            node.appendChild(tag);
          } else {
            node.classList.add("is-clean-container");
          }
        }
        node.appendChild(bodyDiv);
        kids.forEach((cw) => mountOne(cw, bodyDiv));
        // 设计态弹窗同步预览 QDialogButtonBox 标准页脚，所见即所得
        if (isDialog && designMode && st.showFooter !== false) {
          const okText = String(st.okText ?? "确认");
          const cancelText = String(st.cancelText ?? "取消");
          const okDanger = Boolean(st.okDanger);
          const extraBtns = Array.isArray(st.extraButtons) ? st.extraButtons : [];
          const extraHtml = extraBtns
            .filter((eb) => eb && (eb.key || eb.label))
            .map((eb) => {
              const cls = eb.variant === "danger" ? "btn-danger" : (eb.variant === "primary" ? "btn-primary" : "");
              return `<span class="btn btn-xs ${cls}" style="pointer-events:none;">${_esc(eb.label || eb.key)}</span>`;
            })
            .join("");
          const foot = document.createElement("div");
          foot.className = "qct-dialog-foot is-design-preview";
          foot.innerHTML = `
            <div class="qct-dialog-foot-extra">${extraHtml}</div>
            <div class="qct-dialog-foot-std">
              ${cancelText ? `<span class="btn btn-xs" style="pointer-events:none;">${_esc(cancelText)}</span>` : ""}
              ${okText ? `<span class="btn btn-xs ${okDanger ? "btn-danger" : "btn-primary"}" style="pointer-events:none;">${_esc(okText)}</span>` : ""}
            </div>`;
          node.appendChild(foot);
        }
      } else if (w.type === "ctrl_layout_box") {
        const dir = st.direction || "row";
        const gap = Math.max(0, Number(st.gap ?? 8));
        const cols = Math.max(1, Math.min(6, Number(st.columns || 2)));
        const showHead = st.showHeader === true;
        if (showHead) {
          const head = document.createElement("div");
          head.className = "qct-grp-head";
          head.innerHTML = `<span>${_esc(_resolveWidgetTitle(w, "弹性布局").replace(/\s*\(Q[^)]*\)\s*$/i, ""))}</span><span class="mono" style="font-size:10px;opacity:.7;">${dir === "grid" ? `GRID ${cols}×` : dir.toUpperCase()}</span>`;
          node.appendChild(head);
        } else if (designMode) {
          node.classList.add("is-clean-design-container");
          const tag = document.createElement("span");
          tag.className = "qct-floating-tag";
          tag.textContent = `弹性布局 · ${dir === "grid" ? `GRID ${cols}×` : dir.toUpperCase()}`;
          node.appendChild(tag);
        } else {
          node.classList.add("is-clean-container");
        }
        const bodyDiv = document.createElement("div");
        bodyDiv.className = `qct-body qct-layout-body is-dir-${dir}`;
        bodyDiv.style.gap = `${gap}px`;
        if (dir === "grid") bodyDiv.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
        node.appendChild(bodyDiv);
        const orderedKids = [...kids].sort((a, b) => {
          const oa = Number.isFinite(Number(a.layoutOrder)) ? Number(a.layoutOrder) : 999999;
          const ob = Number.isFinite(Number(b.layoutOrder)) ? Number(b.layoutOrder) : 999999;
          return oa - ob;
        });
        orderedKids.forEach((cw) => {
          mountOne(cw, bodyDiv);
          const cNode = bodyDiv.querySelector(`:scope > .bi-widget[data-wid="${cw.id}"]`);
          const stretch = Number(cw.style?.layoutStretch || 0);
          if (stretch > 0 && dir !== "grid" && cNode) {
            cNode.style.flex = `${stretch} 1 0%`;
          }
          const colSpan = Number(cw.style?.gridColSpan || 0);
          if (colSpan > 1 && dir === "grid" && cNode) {
            cNode.style.gridColumn = `span ${Math.min(4, colSpan)}`;
          }
        });
      } else if (w.type === "ctrl_toolbox") {
        const tabs = resolveContainerTabs(w, datasetsMap);
        const activeTab = runtime?.widgetFlags?.[w.id]?.activeTab || (tabs.some((tb) => tb.key === st.activeTab) ? st.activeTab : tabs[0].key);
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body qct-toolbox-body";
        node.appendChild(bodyDiv);
        const tabKeySet = new Set(tabs.map((tb) => tb.key));
        tabs.forEach((tb) => {
          const isAct = tb.key === activeTab;
          const sec = document.createElement("div");
          sec.className = `qct-tb-sec ${isAct ? "is-open" : ""}`;
          sec.innerHTML = `<button type="button" class="qct-tb-head" data-tb-key="${_esc(tb.key)}"><span>${isAct ? "▾" : "▸"} ${_esc(tb.label || tb.key)}</span></button><div class="qct-tb-pane" ${isAct ? "" : "hidden"}></div>`;
          bodyDiv.appendChild(sec);
          const pane = sec.querySelector(".qct-tb-pane");
          kids
            .filter((cw) => (tabKeySet.has(cw.parentTab) ? cw.parentTab : tabs[0].key) === tb.key)
            .forEach((cw) => mountOne(cw, pane, tb.key));
          sec.querySelector(".qct-tb-head")?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (designMode) {
              w.style = { ...(w.style || {}), activeTab: tb.key };
              options.onDesignTabSwitch?.(w, tb.key);
            } else {
              if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), activeTab: tb.key };
              bodyDiv.querySelectorAll(".qct-tb-sec").forEach((sEl) => {
                const k = sEl.querySelector(".qct-tb-head")?.dataset.tbKey;
                const open = k === tb.key;
                sEl.classList.toggle("is-open", open);
                const pEl = sEl.querySelector(".qct-tb-pane");
                if (pEl) pEl.hidden = !open;
                const hSp = sEl.querySelector(".qct-tb-head span");
                const lbl = tabs.find((x) => x.key === k)?.label || k;
                if (hSp) hSp.textContent = `${open ? "▾" : "▸"} ${lbl}`;
              });
              runtime?._resizeNestedCharts?.(bodyDiv);
              runtime?.emit(w.id, "onTabChange", { tabKey: tb.key, value: tb.key, label: tb.label || tb.key });
            }
          });
        });
      } else if (w.type === "ctrl_dock") {
        const dockSide = runtime?.widgetFlags?.[w.id]?.dockSide || st.dockSide || "right";
        const collapsed = Boolean(runtime?.widgetFlags?.[w.id]?.collapsed ?? st.collapsed);
        const head = document.createElement("div");
        head.className = "qct-grp-head qct-dock-head";
        head.innerHTML = `
          <span>${_esc(_resolveWidgetTitle(w, "可停靠面板"))}</span>
          <span class="qct-dock-btns">
            <button type="button" class="btn btn-xs btn-ghost" data-dock-op="left" title="停靠左侧">◧</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dock-op="right" title="停靠右侧">◨</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dock-op="bottom" title="停靠底部">⬓</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dock-op="float" title="悬浮窗">❐</button>
            <button type="button" class="btn btn-xs btn-ghost" data-dock-op="collapse" title="折叠/展开">${collapsed ? "▸" : "▾"}</button>
          </span>
        `;
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body qct-dock-body";
        if (collapsed) bodyDiv.style.display = "none";
        node.appendChild(head);
        node.appendChild(bodyDiv);
        node.dataset.dockSide = dockSide;
        kids.forEach((cw) => mountOne(cw, bodyDiv));
        head.querySelectorAll("[data-dock-op]").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const op = btn.dataset.dockOp;
            if (op === "collapse") {
              const nextCol = bodyDiv.style.display !== "none";
              bodyDiv.style.display = nextCol ? "none" : "";
              btn.textContent = nextCol ? "▸" : "▾";
              if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), collapsed: nextCol };
              runtime?.emit(w.id, "onDockChange", { side: node.dataset.dockSide, collapsed: nextCol, value: nextCol ? "collapsed" : "expanded" });
              return;
            }
            node.dataset.dockSide = op;
            if (!designMode) {
              node.classList.remove("is-dock-left", "is-dock-right", "is-dock-bottom", "is-dock-float");
              node.classList.add(`is-dock-${op}`);
            } else {
              w.style = { ...(w.style || {}), dockSide: op };
            }
            if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), dockSide: op };
            runtime?.emit(w.id, "onDockChange", { side: op, value: op });
          });
        });
      } else if (w.type === "ctrl_wizard") {
        const tabs = resolveContainerTabs(w, datasetsMap);
        const activeTab = runtime?.widgetFlags?.[w.id]?.activeTab || (tabs.some((tb) => tb.key === st.activeTab) ? st.activeTab : tabs[0].key);
        let curIdx = Math.max(0, tabs.findIndex((tb) => tb.key === activeTab));
        const head = document.createElement("div");
        head.className = "qct-wiz-steps";
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body qct-wiz-body";
        const foot = document.createElement("div");
        foot.className = "qct-wiz-foot";
        node.appendChild(head);
        node.appendChild(bodyDiv);
        node.appendChild(foot);
        const tabKeySet = new Set(tabs.map((tb) => tb.key));
        kids.forEach((cw) => {
          const cTab = tabKeySet.has(cw.parentTab) ? cw.parentTab : tabs[0].key;
          mountOne(cw, bodyDiv, cTab);
        });
        const syncWizard = () => {
          const curTab = tabs[curIdx]?.key || tabs[0].key;
          head.innerHTML = tabs
            .map((tb, i) => `<button type="button" class="qct-wiz-step ${i === curIdx ? "active" : i < curIdx ? "done" : ""}" data-wiz-i="${i}"><span class="qct-wiz-num mono">${i + 1}</span><span>${_esc(tb.label || tb.key)}</span></button>`)
            .join("");
          bodyDiv.querySelectorAll(":scope > .bi-widget[data-parent-tab]").forEach((el) => {
            el.style.display = el.dataset.parentTab === curTab ? "" : "none";
          });
          runtime?._resizeNestedCharts?.(bodyDiv);
          foot.innerHTML = `
            <button type="button" class="btn btn-xs" data-wiz-nav="prev" ${curIdx <= 0 ? "disabled" : ""}>上一步</button>
            <span class="mono" style="font-size:11px;color:var(--text-tertiary);">${curIdx + 1} / ${tabs.length}</span>
            ${curIdx < tabs.length - 1
              ? `<button type="button" class="btn btn-xs btn-primary" data-wiz-nav="next">下一步</button>`
              : `<button type="button" class="btn btn-xs btn-primary" data-wiz-nav="finish">${_esc(st.finishText || "完成")}</button>`}
          `;
          head.querySelectorAll("[data-wiz-i]").forEach((b) => {
            b.addEventListener("click", (ev) => {
              ev.stopPropagation();
              const nextI = Number(b.dataset.wizI);
              curIdx = nextI;
              const tk = tabs[curIdx].key;
              if (designMode) {
                w.style = { ...(w.style || {}), activeTab: tk };
                options.onDesignTabSwitch?.(w, tk);
              } else {
                if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), activeTab: tk };
                syncWizard();
                runtime?.emit(w.id, "onStepChange", { step: curIdx + 1, tabKey: tk, value: tk });
              }
            });
          });
          foot.querySelectorAll("[data-wiz-nav]").forEach((b) => {
            b.addEventListener("click", (ev) => {
              ev.stopPropagation();
              const nav = b.dataset.wizNav;
              if (nav === "prev" && curIdx > 0) {
                curIdx -= 1;
              } else if (nav === "next" || nav === "finish") {
                if (!designMode && bodyDiv.querySelector(".bi-widget:not([style*='display: none']) .is-invalid")) {
                  showToast("当前步骤存在未通过校验的输入项，请修正后再继续", "warn");
                  return;
                }
                if (nav === "finish") {
                  runtime?.emit(w.id, "onFinish", { step: curIdx + 1, value: "finished", label: st.finishText || "完成" });
                  showToast("向导操作已完成", "ok");
                  return;
                }
                curIdx = Math.min(tabs.length - 1, curIdx + 1);
              }
              const tk = tabs[curIdx].key;
              if (designMode) {
                w.style = { ...(w.style || {}), activeTab: tk };
                options.onDesignTabSwitch?.(w, tk);
              } else {
                if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), activeTab: tk };
                syncWizard();
                runtime?.emit(w.id, "onStepChange", { step: curIdx + 1, tabKey: tk, value: tk });
              }
            });
          });
        };
        syncWizard();
      } else if (w.type === "ctrl_mdi") {
        let layoutMode = runtime?.widgetFlags?.[w.id]?.layoutMode || st.layoutMode || "tile";
        const head = document.createElement("div");
        head.className = "qct-grp-head qct-mdi-head";
        head.innerHTML = `
          <span>${_esc(_resolveWidgetTitle(w, "多子窗工作区"))}</span>
          <span class="qct-dock-btns">
            <button type="button" class="btn btn-xs btn-ghost ${layoutMode === "tile" ? "btn-active" : ""}" data-mdi-op="tile">平铺</button>
            <button type="button" class="btn btn-xs btn-ghost ${layoutMode === "cascade" ? "btn-active" : ""}" data-mdi-op="cascade">层叠</button>
            <button type="button" class="btn btn-xs btn-ghost" data-mdi-op="restore">还原</button>
          </span>
        `;
        const bodyDiv = document.createElement("div");
        bodyDiv.className = `qct-body qct-mdi-body is-mdi-${layoutMode}`;
        node.appendChild(head);
        node.appendChild(bodyDiv);
        kids.forEach((cw, idx) => {
          const subWin = document.createElement("div");
          subWin.className = "qct-mdi-win";
          subWin.style.setProperty("--mdi-idx", String(idx));
          subWin.innerHTML = `<div class="qct-mdi-win-bar"><span>${_esc(_resolveWidgetTitle(cw, `子窗 ${idx + 1}`))}</span><span class="qct-dock-btns"><button type="button" class="btn btn-xs btn-ghost" data-mwin="min">_</button><button type="button" class="btn btn-xs btn-ghost" data-mwin="max">□</button></span></div><div class="qct-mdi-win-body"></div>`;
          bodyDiv.appendChild(subWin);
          mountOne(cw, subWin.querySelector(".qct-mdi-win-body"));
          subWin.querySelector('[data-mwin="min"]')?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            subWin.classList.toggle("is-minimized");
            subWin.classList.remove("is-maximized");
          });
          subWin.querySelector('[data-mwin="max"]')?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            subWin.classList.toggle("is-maximized");
            subWin.classList.remove("is-minimized");
            requestAnimationFrame(() => runtime?.rerenderWidget(cw.id));
          });
        });
        head.querySelectorAll("[data-mdi-op]").forEach((btn) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const op = btn.dataset.mdiOp;
            if (op === "restore") {
              bodyDiv.querySelectorAll(".qct-mdi-win").forEach((sw) => sw.classList.remove("is-minimized", "is-maximized"));
              return;
            }
            layoutMode = op;
            bodyDiv.classList.toggle("is-mdi-tile", op === "tile");
            bodyDiv.classList.toggle("is-mdi-cascade", op === "cascade");
            head.querySelectorAll("[data-mdi-op]").forEach((b) => b.classList.toggle("btn-active", b.dataset.mdiOp === op));
            if (runtime) runtime.widgetFlags[w.id] = { ...(runtime.widgetFlags[w.id] || {}), layoutMode: op };
            runtime?.emit(w.id, "onLayoutChange", { layout: op, value: op });
          });
        });
      } else if (w.type === "ctrl_splitter") {
        const orient = st.orientation === "vertical" ? "vertical" : "horizontal";
        const initRatio = Math.max(15, Math.min(85, Number(st.splitRatio || 42)));
        const bodyDiv = document.createElement("div");
        bodyDiv.className = `qct-body qct-split-body is-${orient}`;
        const paneA = document.createElement("div");
        paneA.className = "qct-split-pane qct-split-pane-a";
        paneA.dataset.splitPane = "pane_a";
        paneA.style.flexBasis = `${initRatio}%`;
        const handle = document.createElement("div");
        handle.className = "qct-split-handle";
        handle.title = "拖动调整分区比例";
        const paneB = document.createElement("div");
        paneB.className = "qct-split-pane qct-split-pane-b";
        paneB.dataset.splitPane = "pane_b";
        paneB.style.flex = "1 1 0%";
        bodyDiv.appendChild(paneA);
        bodyDiv.appendChild(handle);
        bodyDiv.appendChild(paneB);
        node.appendChild(bodyDiv);
        kids.forEach((cw, idx) => {
          const paneKey = cw.parentTab === "pane_b" ? "pane_b" : cw.parentTab === "pane_a" ? "pane_a" : (idx === 0 ? "pane_a" : "pane_b");
          mountOne(cw, paneKey === "pane_a" ? paneA : paneB, paneKey);
        });
        handle.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const rect = bodyDiv.getBoundingClientRect();
          const onMove = (me) => {
            const pct = orient === "horizontal"
              ? ((me.clientX - rect.left) / Math.max(1, rect.width)) * 100
              : ((me.clientY - rect.top) / Math.max(1, rect.height)) * 100;
            const clamped = Math.max(15, Math.min(85, Math.round(pct)));
            paneA.style.flexBasis = `${clamped}%`;
            w.style = { ...(w.style || {}), splitRatio: clamped };
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            const finalRatio = Number(w.style?.splitRatio || initRatio);
            runtime?.emit(w.id, "onResize", { ratio: finalRatio, value: finalRatio });
            runtime?._resizeNestedCharts?.(bodyDiv);
            kids.forEach((cw) => requestAnimationFrame(() => runtime?.rerenderWidget(cw.id)));
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
      } else if (w.type === "ctrl_scroll_area") {
        const showHead = st.showHeader === true;
        if (showHead) {
          const head = document.createElement("div");
          head.className = "qct-grp-head";
          head.innerHTML = `<span>${_esc(String(w.title || "滚动区域").replace(/\s*\(Q[^)]*\)\s*$/i, ""))}</span>`;
          node.appendChild(head);
        } else if (designMode) {
          node.classList.add("is-clean-design-container");
          const tag = document.createElement("span");
          tag.className = "qct-floating-tag";
          tag.textContent = "滚动区域";
          node.appendChild(tag);
        } else {
          node.classList.add("is-clean-container");
        }
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body qct-scroll-body";
        node.appendChild(bodyDiv);
        const orderedKids = [...kids].sort((a, b) => {
          const oa = Number.isFinite(Number(a.layoutOrder)) ? Number(a.layoutOrder) : 999999;
          const ob = Number.isFinite(Number(b.layoutOrder)) ? Number(b.layoutOrder) : 999999;
          return oa - ob;
        });
        orderedKids.forEach((cw) => mountOne(cw, bodyDiv));
      }
    }
  };

  if (designMode) {
    // 设计态：先挂载全部主画布组件；ctrl_dialog 默认收起不遮挡原有画面，仅在聚焦编辑某一弹窗时独占显示并加半透明遮罩
    const mainWidgets = topLevel.filter((w) => w.type !== "ctrl_dialog");
    const focusedDialog = activeDesignDialogId
      ? topLevel.find((w) => w.type === "ctrl_dialog" && w.id === activeDesignDialogId)
      : null;
    mainWidgets.forEach((w) => mountOne(w, canvasEl));
    if (focusedDialog) {
      const mask = document.createElement("div");
      mask.className = "bi-dlg-design-mask";
      mask.title = "点击遮罩或按 Esc 返回主画布";
      mask.addEventListener("mousedown", (ev) => {
        if (ev.target === mask) {
          ev.stopPropagation();
          onExitDesignDialog?.();
        }
      });
      canvasEl.appendChild(mask);
      mountOne(focusedDialog, canvasEl);
      const dlgNode = canvasEl.querySelector(`:scope > .bi-widget[data-wid="${focusedDialog.id}"]`);
      if (dlgNode) {
        dlgNode.classList.add("is-design-dialog-active");
        dlgNode.style.zIndex = "500";
      }
    }
  } else {
    topLevel.forEach((w) => mountOne(w, canvasEl));
  }
}
