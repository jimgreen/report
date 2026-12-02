/**
 * v18.0 Qt Signal-Slot 响应式交互运行时引擎与 4 类 Qt 容器渲染器：
 * - 页面状态变量池 (vars) + 组件实时值 (widgetValues) + 模板插值 ({{vars.x}} / {{event.value}} / {{w_id.value}})
 * - 防环路 Signal -> Slot 事件总线（支持条件守卫、高危二次确认、局部精准刷新）
 * - 阻塞 (sync) / 非阻塞 (async) 后台受控指令、参数化数据库值修改、Web 消息 & SSE 站内实时广播
 * - 4 类 Qt 容器（QTabWidget / QGroupBox / QStackedWidget / QDialog）扁平 parentId+parentTab 逻辑挂载渲染
 */

import { api, showToast } from "./api.js";
import { renderBiWidget } from "./charts.js";
import { CONTAINER_WIDGET_TYPES } from "./widget_library.js";

function _esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _getPath(obj, pathStr) {
  if (!obj || !pathStr) return undefined;
  return String(pathStr)
    .split(".")
    .reduce((acc, k) => (acc != null && typeof acc === "object" ? acc[k] : undefined), obj);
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

    this.vars = { ...(this.config.vars || {}) };
    this.widgetValues = {};
    this.widgetLogs = {};
    this.widgetFlags = {};
    this._timers = new Map();
    this._pollers = new Set();
    this._sse = null;
    this._emitDepth = 0;

    // 初始化交互控件默认值与容器激活 Tab
    (this.widgets || []).forEach((w) => {
      const st = w.style || {};
      if (st.defaultValue !== undefined) this.widgetValues[w.id] = st.defaultValue;
      if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container") {
        const tabs = Array.isArray(st.tabs) ? st.tabs : [];
        this.widgetFlags[w.id] = { activeTab: st.activeTab || tabs[0]?.key || "tab_1" };
      } else if (w.type === "ctrl_dialog") {
        this.widgetFlags[w.id] = { dialogOpen: false };
      } else if (w.type === "ctrl_group_box") {
        this.widgetFlags[w.id] = { collapsed: false, disabled: false };
      }
    });

    if (this.interactive) {
      this._connectMessageStream();
      (this.widgets || []).forEach((w) => {
        if (w.type === "ctrl_timer" && w.style?.autoStart) {
          this.toggleTimerWidget(w, true);
        }
      });
    }
  }

  _connectMessageStream() {
    if (typeof EventSource === "undefined") return;
    try {
      this._sse = new EventSource("/api/actions/messages/stream");
      this._sse.addEventListener("message", (ev) => {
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
    if (this._sse) {
      try { this._sse.close(); } catch { /* ignore */ }
      this._sse = null;
    }
    this._timers.forEach((tid) => clearInterval(tid));
    this._timers.clear();
    this._pollers.forEach((tid) => clearTimeout(tid));
    this._pollers.clear();
  }

  resolveTemplate(input, eventPayload = {}) {
    if (input === null || input === undefined) return "";
    if (typeof input !== "string") return input;
    return input.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, expr) => {
      const k = String(expr || "").trim();
      if (k.startsWith("vars.")) {
        const v = _getPath(this.vars, k.slice(5));
        return v === undefined || v === null ? "" : String(v);
      }
      if (k.startsWith("event.")) {
        const v = _getPath(eventPayload, k.slice(6));
        return v === undefined || v === null ? "" : String(v);
      }
      if (k.endsWith(".value")) {
        const wid = k.slice(0, -6);
        const v = this.widgetValues[wid];
        return v === undefined || v === null ? "" : String(v);
      }
      if (Object.prototype.hasOwnProperty.call(this.vars, k)) {
        return String(this.vars[k] ?? "");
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
    this.widgetLogs[widgetId].push({ ts, text: String(text || ""), level });
    if (this.widgetLogs[widgetId].length > 100) this.widgetLogs[widgetId].shift();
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
        this.emit(wid, "onTick", { value: new Date().toTimeString().slice(0, 8), label: "tick" });
      }, ms);
      this._timers.set(wid, tid);
    }
    this.widgetFlags[wid] = { ...(this.widgetFlags[wid] || {}), timerRunning: shouldRun };
    this.rerenderWidget(wid);
  }

  rerenderWidget(widgetId) {
    if (!this.canvasEl) return;
    const w = (this.widgets || []).find((x) => x.id === widgetId);
    if (!w) return;
    const card = this.canvasEl.querySelector(`.bi-widget[data-wid="${widgetId}"]`);
    if (!card) return;
    const body = card.querySelector(":scope > .bi-widget-body");
    if (!body) return;
    renderBiWidget(body, w, this.datasetsMap, {
      interactive: this.interactive,
      runtime: this,
      onSignal: (srcW, sig, payload) => this.emit(srcW.id, sig, payload),
    });
  }

  rerenderVarSubscribers() {
    (this.widgets || []).forEach((w) => {
      if (w.type === "ctrl_label" && (w.style?.valueMode === "expr" || String(w.style?.template || "").includes("{{"))) {
        this.rerenderWidget(w.id);
      }
    });
  }

  async emit(sourceId, signalName, payload = {}) {
    if (!this.interactive) return;
    if (this._emitDepth >= 8) {
      showToast("检测到信号-槽级联深度超过上限 (8)，已自动中断防死循环", "warn");
      return;
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "value")) {
      this.widgetValues[sourceId] = payload.value;
    }
    const rules = (this.config.interactions || []).filter(
      (r) => r && r.enabled !== false && r.sourceId === sourceId && r.signal === signalName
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
          await new Promise((resolve) => {
            this.confirmDanger("操作确认", this.resolveTemplate(rule.confirmText, payload), async () => {
              await runRule();
              resolve();
            });
          });
        } else {
          await runRule();
        }
      }
    } finally {
      this._emitDepth -= 1;
    }
  }

  async _execSlot(rule, payload) {
    const slot = rule.slot;
    const p = rule.params || {};
    const targetId = rule.targetId || "";

    if (slot === "set_var") {
      const vName = String(p.varName || "").trim();
      if (!vName) return;
      this.vars[vName] = this.resolveTemplate(p.value ?? "{{event.value}}", payload);
      this.rerenderVarSubscribers();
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
          this.datasetsMap = { ...this.datasetsMap, ...(res.datasets || {}) };
        }
        const targets = targetId ? [targetId] : (Array.isArray(p.targets) ? p.targets : []);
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
      const idx = Number(this.resolveTemplate(String(p.pageIndex ?? 0), payload));
      if (typeof this.onSwitchScreenPage === "function" && Number.isInteger(idx)) {
        await this.onSwitchScreenPage(idx);
      }
      return;
    }

    if (slot === "open_dialog" && targetId) {
      this.setDialogVisible(targetId, true);
      this.rerenderVarSubscribers();
      return;
    }

    if (slot === "close_dialog" && targetId) {
      this.setDialogVisible(targetId, false);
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
        if (mode === "sync") {
          this.widgetFlags[rule.sourceId] = { ...(this.widgetFlags[rule.sourceId] || {}), loading: false };
          this.rerenderWidget(rule.sourceId);
        }
      }
      return;
    }

    if (slot === "db_mutate") {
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
        if (targetId) this.appendLog(targetId, `[Web消息已发] ${title}：${content}`, "ok");
      } catch (err) {
        showToast(`消息发送失败: ${err.message}`, "danger");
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
    }
  }

  _pollAsyncJob(jobUid, resultTargetId, logTargetId, cmdCode, attempt = 0) {
    if (attempt > 40) return;
    const tid = setTimeout(async () => {
      this._pollers.delete(tid);
      try {
        const res = await api.getActionJob(jobUid);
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
    card.querySelectorAll(":scope > .qct-tab-bar [data-qct-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.qctTab === tabKey);
    });
    card.querySelectorAll(":scope > .qct-body > .bi-widget[data-parent-tab]").forEach((childEl) => {
      const show = childEl.dataset.parentTab === tabKey;
      childEl.style.display = show ? "" : "none";
      if (show) {
        const cid = childEl.dataset.wid;
        requestAnimationFrame(() => this.rerenderWidget(cid));
      }
    });
  }

  setDialogVisible(dialogId, open) {
    if (!this.canvasEl) return;
    this.widgetFlags[dialogId] = { ...(this.widgetFlags[dialogId] || {}), dialogOpen: !!open };
    const wrap = this.canvasEl.querySelector(`.qct-dialog-backdrop[data-dlg-id="${dialogId}"]`);
    if (!wrap) return;
    wrap.hidden = !open;
    if (open) {
      wrap.querySelectorAll(".bi-widget[data-wid]").forEach((childEl) => {
        requestAnimationFrame(() => this.rerenderWidget(childEl.dataset.wid));
      });
    }
  }
}

/**
 * 扁平 parentId + parentTab 逻辑挂载的 Qt 容器与顶级组件统一渲染器（预览态与交互试跑态共用）
 */
export function renderScreenWithContainers(canvasEl, widgets, createWidgetNodeFn, options = {}) {
  const runtime = options.runtime || null;
  const designMode = Boolean(options.designMode);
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
      const bd = document.createElement("div");
      bd.className = "qct-dialog-backdrop";
      bd.dataset.dlgId = w.id;
      bd.hidden = !runtime?.widgetFlags?.[w.id]?.dialogOpen;
      const box = document.createElement("div");
      box.className = "qct-dialog-box";
      box.style.width = `${Number(w.style?.width || w.w || 480)}px`;
      box.style.height = `${Number(w.style?.height || w.h || 260)}px`;
      box.innerHTML = `
        <div class="qct-dialog-head">
          <span>${_esc(w.title || "弹窗容器")}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-qct-dlg-close>✕</button>
        </div>
        <div class="qct-body qct-dialog-body"></div>
      `;
      bd.appendChild(box);
      const dlgBody = box.querySelector(".qct-dialog-body");
      (childrenByParent.get(w.id) || []).forEach((cw) => mountOne(cw, dlgBody));
      box.querySelector("[data-qct-dlg-close]")?.addEventListener("click", () => {
        runtime?.setDialogVisible(w.id, false);
        runtime?.emit(w.id, "onClose", {});
      });
      bd.addEventListener("mousedown", (e) => {
        if (e.target === bd) {
          runtime?.setDialogVisible(w.id, false);
          runtime?.emit(w.id, "onClose", {});
        }
      });
      canvasEl.appendChild(bd);
      return;
    }

    const node = createWidgetNodeFn(w);
    if (forcedTab !== null) node.dataset.parentTab = forcedTab;
    hostEl.appendChild(node);

    if (CONTAINER_WIDGET_TYPES.has(w.type)) {
      node.classList.add("is-qt-container", `is-${w.type}`);
      const oldBody = node.querySelector(":scope > .bi-widget-body");
      if (oldBody) oldBody.remove();

      const st = w.style || {};
      const kids = childrenByParent.get(w.id) || [];

      if (w.type === "ctrl_tab_container" || w.type === "ctrl_stack_container") {
        const tabs = Array.isArray(st.tabs) && st.tabs.length ? st.tabs : [{ key: "tab_1", label: "页签 1" }];
        const activeTab = runtime?.widgetFlags?.[w.id]?.activeTab || st.activeTab || tabs[0].key;
        if (w.type === "ctrl_tab_container" || designMode) {
          const bar = document.createElement("div");
          bar.className = "qct-tab-bar";
          bar.innerHTML = tabs
            .map((tb) => `<button type="button" class="qct-tab-btn ${tb.key === activeTab ? "active" : ""}" data-qct-tab="${_esc(tb.key)}">${_esc(tb.label || tb.key)}</button>`)
            .join("");
          node.appendChild(bar);
          bar.addEventListener("click", (ev) => {
            const btn = ev.target.closest("[data-qct-tab]");
            if (!btn) return;
            ev.stopPropagation();
            const tk = btn.dataset.qctTab;
            if (designMode) {
              w.style = { ...(w.style || {}), activeTab: tk };
              options.onDesignTabSwitch?.(w, tk);
            } else {
              runtime?.switchContainerTab(w.id, tk);
              runtime?.emit(w.id, "onTabChange", { tabKey: tk, value: tk, label: btn.textContent });
            }
          });
        }
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body";
        node.appendChild(bodyDiv);
        kids.forEach((cw) => {
          const cTab = cw.parentTab || tabs[0].key;
          mountOne(cw, bodyDiv, cTab);
          const cNode = bodyDiv.querySelector(`:scope > .bi-widget[data-wid="${cw.id}"]`);
          if (cNode && cTab !== activeTab) cNode.style.display = "none";
        });
      } else if (w.type === "ctrl_group_box" || w.type === "ctrl_dialog") {
        const head = document.createElement("div");
        head.className = "qct-grp-head";
        head.innerHTML = `<span>${_esc(w.title || (w.type === "ctrl_dialog" ? "QDialog 弹窗设计区" : "分组框"))}</span>${st.collapsible ? '<button type="button" class="btn btn-xs btn-ghost" data-qct-collapse>▾</button>' : ""}`;
        const bodyDiv = document.createElement("div");
        bodyDiv.className = "qct-body";
        node.appendChild(head);
        node.appendChild(bodyDiv);
        head.querySelector("[data-qct-collapse]")?.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const collapsed = bodyDiv.style.display !== "none";
          bodyDiv.style.display = collapsed ? "none" : "";
          ev.currentTarget.textContent = collapsed ? "▸" : "▾";
          runtime?.emit(w.id, "onToggleCollapse", { collapsed, value: collapsed });
        });
        kids.forEach((cw) => mountOne(cw, bodyDiv));
      }
    }
  };

  topLevel.forEach((w) => mountOne(w, canvasEl));
}
