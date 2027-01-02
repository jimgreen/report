/**
 * Report V3.0 前端主控入口：
 * 管理全局视图路由、工作台智能生成、版本历史回滚、带密码分享、轻量登录态与运维调度中心。
 */

import { api, showToast, safeCopyText, bindModalTabs, renderSceneIconSvg, openQuickImportTableModal, openRebindDatasetModal } from "./api.js";
import { initAiConsole } from "./ai_console.js";
import { renderBiWidget } from "./charts.js";
import { ScreenDesigner } from "./designer_screen.js";
import { DataCenterUI } from "./datasource_ui.js";
import { DocDesigner } from "./designer_doc.js";
import { WebSiteDesigner } from "./designer_web.js";
import { SheetDesigner } from "./designer_sheet.js";
import { applyI18nDOM, getLang, setLang, t } from "./i18n.js";
import { OpsUI } from "./ops_ui.js";
import { PreviewUI } from "./preview_ui.js";
import { openVersionDiffModal } from "./version_diff_ui.js";

const state = {
  activeView: "workspace",
  wsTab: "reports",
  wsFilter: "",
  scenes: [],
  defaultScene: "general",
  workspaceConfig: { code: "default", name: "Report", default_view: "workspace", default_tab: "reports" },
  activeScene: localStorage.getItem("report_active_scene") || "",
  reports: [],
  dashboards: [],
  documents: [],
  portals: [],
  datasets: [],
  datasources: [],
  dictionaries: [],
  user: { username: "guest", role: "admin", mode: "dev" },
};
if (typeof window !== "undefined") window.__reportState = state;

// ======================== 通用模态框（确认 / 新建 / 分享 / 版本 / 登录 / 智能生成） ========================

let _modalInteractiveBound = false;
let _modalOffset = { x: 0, y: 0 };

function _initModalInteractions() {
  if (_modalInteractiveBound) return;
  const modal = document.getElementById("appModal");
  const box = modal?.querySelector(".modal-box");
  const head = box?.querySelector(".modal-head");
  const maxBtn = document.getElementById("modalMaxBtn");
  if (!modal || !box || !head) return;
  _modalInteractiveBound = true;

  const toggleMaximize = () => {
    if (box.classList.contains("no-resize")) return;
    const next = !box.classList.contains("is-maximized");
    box.classList.toggle("is-maximized", next);
    if (maxBtn) maxBtn.textContent = next ? "❐" : "⛶";
  };

  maxBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMaximize();
  });
  head.addEventListener("dblclick", (e) => {
    if (e.target.closest("button,input,select,a")) return;
    toggleMaximize();
  });

  // 标题栏拖拽移动弹窗
  head.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button,input,select,a")) return;
    if (box.classList.contains("is-maximized")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = _modalOffset.x;
    const baseY = _modalOffset.y;
    const onMove = (ev) => {
      const maxX = Math.max(80, window.innerWidth * 0.44);
      const maxY = Math.max(60, window.innerHeight * 0.42);
      _modalOffset.x = Math.max(-maxX, Math.min(maxX, baseX + (ev.clientX - startX)));
      _modalOffset.y = Math.max(-maxY, Math.min(maxY, baseY + (ev.clientY - startY)));
      box.style.transform = `translate(${Math.round(_modalOffset.x)}px, ${Math.round(_modalOffset.y)}px)`;
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  // 右边 / 底边 / 右下角平滑拖拽调整宽高
  box.querySelectorAll("[data-modal-resize]").forEach((handle) => {
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || box.classList.contains("no-resize")) return;
      e.preventDefault();
      e.stopPropagation();
      const dir = handle.dataset.modalResize || "se";
      if (box.classList.contains("is-maximized")) {
        box.classList.remove("is-maximized");
        if (maxBtn) maxBtn.textContent = "⛶";
      }
      const rect = box.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = rect.width;
      const startH = rect.height;
      box.style.width = `${Math.round(startW)}px`;
      box.style.height = `${Math.round(startH)}px`;
      box.style.maxWidth = "96vw";
      box.style.maxHeight = "94vh";
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const maxW = Math.floor(window.innerWidth * 0.96);
        const maxH = Math.floor(window.innerHeight * 0.94);
        if (dir === "e" || dir === "se") {
          box.style.width = `${Math.max(420, Math.min(maxW, Math.round(startW + dx * 2)))}px`;
        }
        if (dir === "s" || dir === "se") {
          box.style.height = `${Math.max(260, Math.min(maxH, Math.round(startH + dy * 2)))}px`;
        }
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  });
}

/** 采集模态框内当前所有可编辑字段值快照，用于关闭/按 Esc 时判断是否含未保存修改 */
function _snapshotModalFields(modalEl) {
  if (!modalEl) return "";
  const nodes = modalEl.querySelectorAll("input, textarea, select, [contenteditable='true']");
  const arr = [];
  let idx = 0;
  nodes.forEach((el) => {
    if (el.disabled) return;
    const tag = el.tagName;
    if (tag === "INPUT") {
      const tp = (el.type || "text").toLowerCase();
      if (["file", "button", "submit", "reset", "hidden"].includes(tp)) return;
      if (tp === "checkbox" || tp === "radio") {
        arr.push([idx++, el.id || el.name || tp, Boolean(el.checked)]);
      } else {
        arr.push([idx++, el.id || el.name || tp, String(el.value ?? "")]);
      }
    } else if (tag === "TEXTAREA" || tag === "SELECT") {
      arr.push([idx++, el.id || el.name || tag, String(el.value ?? "")]);
    } else {
      arr.push([idx++, el.id || "ce", String(el.textContent ?? "")]);
    }
  });
  return JSON.stringify(arr);
}

/** 判定弹窗是否存在用户未保存的编辑改动 */
function _isModalDirty(modalEl) {
  if (!modalEl || modalEl.dataset.noDirtyGuard === "1") return false;
  if (typeof modalEl.dataset.initSnap !== "string") return false;
  return _snapshotModalFields(modalEl) !== modalEl.dataset.initSnap;
}

/** 弹出独立顶层未保存修改警告确认框（绝不覆盖底层正在编辑的弹窗） */
function _showUnsavedModalConfirm(onDiscard) {
  const existing = document.getElementById("unsavedCloseConfirm");
  if (existing) return;
  const mask = document.createElement("div");
  mask.id = "unsavedCloseConfirm";
  mask.className = "modal-backdrop open";
  mask.dataset.noDirtyGuard = "1";
  mask.style.zIndex = "10800";
  mask.innerHTML = `
    <div class="modal-box no-resize" style="width:380px;max-width:92vw;">
      <div class="modal-head">
        <span>未保存的修改</span>
        <div class="modal-head-actions">
          <button type="button" class="btn btn-xs btn-ghost" data-uc-act="stay" title="继续编辑">✕</button>
        </div>
      </div>
      <div class="modal-body" style="padding:14px 16px;font-size:13px;color:var(--text-primary);">
        当前窗口存在未保存的修改，确定放弃修改并关闭吗？
      </div>
      <div class="modal-foot">
        <button type="button" class="btn" id="btnUcStay" data-uc-act="stay">继续编辑</button>
        <button type="button" class="btn btn-danger" id="btnUcDiscard" data-uc-act="discard">放弃关闭</button>
      </div>
    </div>
  `;
  document.body.appendChild(mask);
  const stayBtn = mask.querySelector("#btnUcStay");
  stayBtn?.focus();
  mask.addEventListener("click", (ev) => {
    const act = ev.target.closest("[data-uc-act]")?.dataset?.ucAct;
    if (act === "stay") {
      mask.remove();
    } else if (act === "discard") {
      mask.remove();
      onDiscard?.();
    }
  });
}

/** 强制关闭指定模态框（不弹未保存提示） */
function _forceCloseModalEl(modalEl) {
  if (!modalEl) return;
  if (modalEl.id === "appModal") {
    closeModal();
    return;
  }
  const closeBtn =
    modalEl.querySelector("[data-close], .modal-close, #btnClose, #btnCancel, #mdlCancel") ||
    [...modalEl.querySelectorAll("button")].find((b) => {
      if (b.classList.contains("btn-primary") || b.classList.contains("btn-danger")) return false;
      const txt = (b.textContent || "").trim();
      return txt === "✕" || txt === "×" || txt === "取消" || txt === "关闭";
    });
  if (closeBtn) {
    try { closeBtn.click(); } catch { /* ignore */ }
  }
  if (document.body.contains(modalEl)) {
    modalEl.classList.remove("open");
    modalEl.remove();
  }
}

/** 统一请求关闭模态框（Esc 键与点击关闭按钮 ✕ 100% 等效；含未保存改动时先弹警告） */
function _requestCloseModalEl(modalEl) {
  if (!modalEl) return;
  if (_isModalDirty(modalEl)) {
    _showUnsavedModalConfirm(() => _forceCloseModalEl(modalEl));
  } else {
    _forceCloseModalEl(modalEl);
  }
}

let _globalModalGuardBound = false;
function _initGlobalModalEscAndDirtyGuard() {
  if (_globalModalGuardBound) return;
  _globalModalGuardBound = true;

  const scheduleSnap = (el) => {
    if (!el || el.id === "unsavedCloseConfirm" || el.dataset.noDirtyGuard === "1") return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (document.body.contains(el) && el.classList.contains("open") && el.dataset.noDirtyGuard !== "1") {
          el.dataset.initSnap = _snapshotModalFields(el);
        }
      });
    });
  };

  // 监听所有动态创建的独立弹窗（api.js / designer_sheet.js / designer_doc.js / designer_screen.js）
  if (typeof MutationObserver !== "undefined") {
    const mo = new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        m.addedNodes.forEach((node) => {
          if (node.nodeType === 1 && node.classList?.contains("modal-backdrop") && node.id !== "unsavedCloseConfirm") {
            scheduleSnap(node);
          }
        });
      });
    });
    mo.observe(document.body, { childList: true });
  }

  // 全站捕获阶段监听 Esc：最顶层弹窗直接等效点击关闭按钮（含未保存警告）
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const uc = document.getElementById("unsavedCloseConfirm");
    if (uc) {
      e.preventDefault();
      e.stopPropagation();
      uc.remove();
      return;
    }
    const openModals = [...document.querySelectorAll(".modal-backdrop.open, .modal-mask.open")].filter((el) => {
      if (el.id === "unsavedCloseConfirm") return false;
      const cs = window.getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    });
    if (!openModals.length) return;
    const topModal = openModals[openModals.length - 1];
    e.preventDefault();
    e.stopPropagation();
    _requestCloseModalEl(topModal);
  }, true);
}

function closeModal() {
  const modal = document.getElementById("appModal");
  modal.classList.remove("open");
  delete modal.dataset.initSnap;
  delete modal.dataset.noDirtyGuard;
  const box = modal.querySelector(".modal-box");
  if (box) {
    box.classList.remove("modal-wide", "modal-xl", "is-maximized", "no-resize");
    box.style.width = "";
    box.style.height = "";
    box.style.maxWidth = "";
    box.style.maxHeight = "";
    box.style.transform = "";
  }
  const maxBtn = document.getElementById("modalMaxBtn");
  if (maxBtn) maxBtn.textContent = "⛶";
  _modalOffset = { x: 0, y: 0 };
}

function openModal(title, bodyHtml, footHtml, opts = {}) {
  _initModalInteractions();
  _initGlobalModalEscAndDirtyGuard();
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  document.getElementById("modalFoot").innerHTML = footHtml;
  const modal = document.getElementById("appModal");
  delete modal.dataset.initSnap;
  delete modal.dataset.noDirtyGuard;
  if (opts.skipDirtyGuard) {
    modal.dataset.noDirtyGuard = "1";
  }
  const box = modal.querySelector(".modal-box");
  if (box) {
    box.classList.remove("modal-wide", "modal-xl", "is-maximized", "no-resize");
    box.style.width = "";
    box.style.height = "";
    box.style.maxWidth = "";
    box.style.maxHeight = "";
    box.style.transform = "";
    _modalOffset = { x: 0, y: 0 };
    if (opts.xl) box.classList.add("modal-xl");
    else if (opts.wide) box.classList.add("modal-wide");
    if (opts.resizable === false) box.classList.add("no-resize");
    if (opts.width) box.style.width = typeof opts.width === "number" ? `${opts.width}px` : String(opts.width);
    if (opts.height) box.style.height = typeof opts.height === "number" ? `${opts.height}px` : String(opts.height);
  }
  const maxBtn = document.getElementById("modalMaxBtn");
  if (maxBtn) maxBtn.textContent = "⛶";
  modal.classList.add("open");
  if (!opts.skipDirtyGuard) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (modal.classList.contains("open") && modal.dataset.noDirtyGuard !== "1") {
          modal.dataset.initSnap = _snapshotModalFields(modal);
        }
      });
    });
  }
}

function confirmDanger(title, message, onConfirm) {
  const safeMsg = String(message ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>");
  openModal(
    title,
    `<div style="font-size:13px;color:var(--text-primary);line-height:1.6;">${safeMsg}</div>`,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-danger" id="mdlConfirm">${t("act.confirm")}</button>`,
    { resizable: false, skipDirtyGuard: true }
  );
  const cancelBtn = document.getElementById("mdlCancel");
  cancelBtn.focus();
  cancelBtn.addEventListener("click", closeModal);
  document.getElementById("mdlConfirm").addEventListener("click", async () => {
    closeModal();
    try {
      await onConfirm();
    } catch (err) {
      showToast(err?.message || "操作执行失败", "danger");
    }
  });
}

function openShareModal(targetType, targetId) {
  openModal(
    t("modal.shareTitle"),
    `
      <div class="prop-grid" style="grid-template-columns:92px 1fr;">
        <label>有效期(小时)</label><input type="number" class="ctrl-input mono" id="shHours" value="168" min="1" />
        <label>提取码</label><input class="ctrl-input mono" id="shPasscode" placeholder="提取码" maxlength="32" />
        <label>访问密码</label><input type="password" class="ctrl-input" id="shPwd" placeholder="密码" />
        <label>次数上限</label><input type="number" class="ctrl-input mono" id="shMaxViews" value="0" min="0" title="0 表示不限次数" />
        <label>允许导出</label><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="允许外链下载 Excel / PDF / Word"><input type="checkbox" id="shAllowExport" checked /> 开启</label>
        <label>受控动作</label><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;" title="允许外链写库、数据回写与执行后台指令"><input type="checkbox" id="shAllowActions" /> 开启</label>
        <label>防泄密水印</label><input class="ctrl-input" id="shWm" placeholder="水印文案" />
      </div>
      <div id="shResultBox"></div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlGenShare">${t("act.confirm")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlGenShare").addEventListener("click", async () => {
    try {
      const passcode = (document.getElementById("shPasscode")?.value || "").trim();
      const maxViews = Math.max(0, Number(document.getElementById("shMaxViews")?.value || 0));
      const allowExport = !!document.getElementById("shAllowExport")?.checked;
      const allowActions = !!document.getElementById("shAllowActions")?.checked;
      const share = await api.createShare(
        targetType, targetId,
        Number(document.getElementById("shHours").value) || 168,
        document.getElementById("shPwd").value,
        document.getElementById("shWm").value,
        { passcode, max_views: maxViews, allow_export: allowExport, allow_actions: allowActions }
      );
      const fullUrl = `${window.location.origin}${share.url_path}`;
      const embedUrl = `${window.location.origin}/?embed=1&embedType=${targetType}&embedId=${targetId}&hideToolbar=1`;
      const iframeCode = `<iframe src="${embedUrl}" width="100%" height="720" frameborder="0"></iframe>`;
      const sdkCode = `<script src="${window.location.origin}/static/js/report_embed_sdk.js"></script><script>ReportEmbed.mount("#box",{baseUrl:"${window.location.origin}",targetType:"${targetType}",targetId:${targetId},hideToolbar:true});</script>`;
      document.getElementById("shResultBox").innerHTML = `
        <div class="prop-grid" style="grid-template-columns:64px 1fr;margin-top:6px;">
          <label>分享URL</label><input class="ctrl-input mono" value="${fullUrl}" readonly />
          ${passcode ? `<label>提取码</label><input class="ctrl-input mono" value="${passcode}" readonly />` : ""}
          <label>iframe</label><input class="ctrl-input mono" value='${iframeCode}' readonly />
          <label>JS SDK</label><input class="ctrl-input mono" value='${sdkCode.replace(/'/g, "&apos;")}' readonly />
        </div>
      `;
      await safeCopyText(passcode ? `${fullUrl} 提取码:${passcode}` : fullUrl).catch(() => {});
      showToast(t("msg.copied"), "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
}

const _draftPrompted = new Set();

function draftStorageKey(kind, id) {
  return `report_draft_${kind}_${id}`;
}

function clearLocalDraft(kind, id) {
  if (!kind || !id) return;
  try { localStorage.removeItem(draftStorageKey(kind, id)); } catch { /* ignore */ }
  _draftPrompted.delete(`${kind}:${id}`);
  document.querySelector(`.draft-recovery-bar[data-draft-key="${kind}:${id}"]`)?.remove();
}

function dismissDraftRecoveryBanners(keepTag = "") {
  document.querySelectorAll(".draft-recovery-bar").forEach((bar) => {
    if (!keepTag || bar.dataset.draftKey !== keepTag) bar.remove();
  });
}

function saveLocalDraft(kind, id, name, cfg) {
  if (!kind || !id || !cfg) return;
  const key = draftStorageKey(kind, id);
  let raw = "";
  try {
    raw = JSON.stringify({ kind, id, name: name || "", ts: Date.now(), config: cfg });
  } catch { return; }
  if (raw.length > 3_800_000) return;
  try {
    localStorage.setItem(key, raw);
    return;
  } catch {
    // QuotaExceededError：按 ts 从旧到新 LRU 淘汰其他模板草稿并重试写入，避免静默丢档
    try {
      const others = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith("report_draft_") || k === key) continue;
        let ts = 0;
        try { ts = Number(JSON.parse(localStorage.getItem(k) || "{}").ts || 0); } catch { ts = 0; }
        others.push({ k, ts });
      }
      others.sort((a, b) => a.ts - b.ts);
      for (const item of others) {
        localStorage.removeItem(item.k);
        try {
          localStorage.setItem(key, raw);
          return;
        } catch { /* 继续清理更旧草稿 */ }
      }
    } catch { /* ignore */ }
  }
}

function maybeShowDraftRecoveryBanner(kind, id, containerEl, curConfig, onRestore) {
  if (!kind || !id || !containerEl) return;
  const tag = `${kind}:${id}`;
  if (_draftPrompted.has(tag)) return;
  let draft = null;
  try {
    const raw = localStorage.getItem(draftStorageKey(kind, id));
    if (raw) draft = JSON.parse(raw);
  } catch { return; }
  if (!draft || !draft.config) return;
  if (JSON.stringify(draft.config) === JSON.stringify(curConfig || {})) {
    clearLocalDraft(kind, id);
    return;
  }
  _draftPrompted.add(tag);
  document.querySelector(`.draft-recovery-bar[data-draft-key="${tag}"]`)?.remove();
  const bar = document.createElement("div");
  bar.className = "draft-recovery-bar";
  bar.dataset.draftKey = tag;
  const tmStr = draft.ts ? new Date(draft.ts).toLocaleTimeString() : "";
  bar.innerHTML = `
    <span>检测到未保存本地草稿 ${tmStr ? `(${tmStr})` : ""}</span>
    <span style="display:inline-flex;gap:6px;">
      <button type="button" class="btn btn-xs btn-primary" data-dr-act="restore">恢复草稿</button>
      <button type="button" class="btn btn-xs" data-dr-act="ignore">忽略</button>
    </span>`;
  document.body.appendChild(bar);
  bar.querySelector('[data-dr-act="restore"]')?.addEventListener("click", () => {
    bar.remove();
    onRestore?.(draft.config);
    showToast("已恢复本地未保存草稿", "ok");
  });
  bar.querySelector('[data-dr-act="ignore"]')?.addEventListener("click", () => {
    clearLocalDraft(kind, id);
    bar.remove();
  });
}

function buildVersionDiffHtml(targetType, vDetail, curCfg) {
  const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const oldCfg = vDetail?.config || {};
  const diffs = [];
  if (targetType === "report") {
    const oSheets = oldCfg.sheets || [];
    const cSheets = curCfg?.sheets || [];
    const maxLen = Math.max(oSheets.length, cSheets.length);
    for (let i = 0; i < maxLen; i++) {
      const os = oSheets[i];
      const cs = cSheets[i];
      if (!os && cs) { diffs.push({ kind: "新增", key: cs.name || `Sheet${i + 1}`, oldV: "—", newV: `${cs.rows || 0}×${cs.cols || 0}` }); continue; }
      if (os && !cs) { diffs.push({ kind: "删除", key: os.name || `Sheet${i + 1}`, oldV: `${os.rows || 0}×${os.cols || 0}`, newV: "—" }); continue; }
      const sName = cs.name || os.name || `Sheet${i + 1}`;
      const oCells = os.cells || {};
      const cCells = cs.cells || {};
      const keys = new Set([...Object.keys(oCells), ...Object.keys(cCells)]);
      keys.forEach((k) => {
        const ov = String(oCells[k]?.value ?? "");
        const nv = String(cCells[k]?.value ?? "");
        if (ov !== nv) {
          const [rr, cc] = k.split(",").map(Number);
          const colL = Number.isFinite(cc) ? String.fromCharCode(65 + (cc % 26)) : "";
          diffs.push({ kind: ov === "" ? "新增" : nv === "" ? "删除" : "修改", key: `${sName}!${colL}${(rr || 0) + 1}`, oldV: ov || "—", newV: nv || "—" });
        }
      });
    }
  } else if (targetType === "dashboard") {
    const oMap = new Map((oldCfg.widgets || []).map((w) => [w.id, w]));
    const cMap = new Map((curCfg?.widgets || []).map((w) => [w.id, w]));
    cMap.forEach((cw, id) => {
      const ow = oMap.get(id);
      if (!ow) diffs.push({ kind: "新增", key: `${cw.title || cw.type} (${id})`, oldV: "—", newV: `${cw.x},${cw.y} ${cw.w}×${cw.h}` });
      else if (JSON.stringify(ow) !== JSON.stringify(cw)) {
        diffs.push({ kind: "修改", key: `${cw.title || cw.type}`, oldV: `${ow.x},${ow.y} ${ow.w}×${ow.h}`, newV: `${cw.x},${cw.y} ${cw.w}×${cw.h}` });
      }
    });
    oMap.forEach((ow, id) => {
      if (!cMap.has(id)) diffs.push({ kind: "删除", key: `${ow.title || ow.type} (${id})`, oldV: `${ow.x},${ow.y} ${ow.w}×${ow.h}`, newV: "—" });
    });
  } else {
    const oMap = new Map((oldCfg.blocks || []).map((b) => [b.id, b]));
    const cMap = new Map((curCfg?.blocks || []).map((b) => [b.id, b]));
    cMap.forEach((cb, id) => {
      const ob = oMap.get(id);
      const preview = (b) => String(b?.title || b?.text || b?.expr || b?.code || b?.type || "").slice(0, 36);
      if (!ob) diffs.push({ kind: "新增", key: `[${cb.type}]`, oldV: "—", newV: preview(cb) || "—" });
      else if (JSON.stringify(ob) !== JSON.stringify(cb)) diffs.push({ kind: "修改", key: `[${cb.type}]`, oldV: preview(ob) || "—", newV: preview(cb) || "—" });
    });
    oMap.forEach((ob, id) => {
      if (!cMap.has(id)) diffs.push({ kind: "删除", key: `[${ob.type}]`, oldV: String(ob.title || ob.text || ob.type).slice(0, 36), newV: "—" });
    });
  }
  const rowsHtml = diffs.slice(0, 40).map((d) => {
    const badgeCls = d.kind === "新增" ? "badge-ok" : d.kind === "删除" ? "badge-danger" : "";
    return `<tr>
      <td><span class="badge ${badgeCls}">${d.kind}</span></td>
      <td class="mono">${escH(d.key)}</td>
      <td class="mono" style="color:var(--text-tertiary);max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escH(d.oldV)}</td>
      <td class="mono" style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escH(d.newV)}</td>
    </tr>`;
  }).join("");
  return `
    <div style="font-size:12px;margin-bottom:8px;color:var(--text-secondary);">历史版本 <b class="mono">v${vDetail.version_no}</b> (${escH(vDetail.created_at)}) → 当前编辑态：共 <b>${diffs.length}</b> 处差异</div>
    <div class="table-wrap" style="max-height:300px;border:1px solid var(--border-subtle);">
      <table class="data-table">
        <thead><tr><th style="width:54px;">操作</th><th>对象 / 位置</th><th>历史版本</th><th>当前态</th></tr></thead>
        <tbody>${rowsHtml || `<tr><td colspan="4" class="empty-cell">与当前编辑态完全一致</td></tr>`}</tbody>
      </table>
    </div>`;
}

async function openVersionsModal(targetType, targetId, onRestored) {
  try {
    const list = await api.listVersions(targetType, targetId);
    const rows = list
      .map(
        (v) => `
      <tr>
        <td class="mono" style="font-weight:700;">v${v.version_no}</td>
        <td>${v.note}</td>
        <td class="mono" style="color:var(--text-secondary);">${v.created_at}</td>
        <td style="display:flex;gap:4px;">
          <button class="btn btn-xs" data-vdiff="${v.id}">对比</button>
          <button class="btn btn-xs btn-primary" data-vrest="${v.id}">${t("act.restore")}</button>
        </td>
      </tr>
    `
      )
      .join("");
    openModal(
      t("act.versions"),
      `<div class="table-wrap" style="max-height:280px;border:1px solid var(--border-subtle);">
        <table class="data-table">
          <thead><tr><th style="width:54px;">Ver</th><th>Note</th><th style="width:142px;">Time</th><th style="width:116px;"></th></tr></thead>
          <tbody>${rows || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
        </table>
      </div>`,
      `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>`
    );
    document.getElementById("mdlCancel").addEventListener("click", closeModal);
    document.querySelectorAll("[data-vdiff]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await openVersionDiffModal(
          { openModal, closeModal },
          targetType,
          Number(btn.dataset.vdiff),
          null,
          () => openVersionsModal(targetType, targetId, onRestored)
        );
      });
    });
    document.querySelectorAll("[data-vrest]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const restored = await api.restoreVersion(Number(btn.dataset.vrest));
          closeModal();
          showToast(t("act.restore"), "ok");
          if (onRestored) onRestored(restored);
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
  } catch (err) { showToast(err.message, "danger"); }
}

async function runSmartGenerate(kind, datasetCode, title = "", style = "", datasetCodes = []) {
  try {
    let created;
    if (kind === "report") created = await api.smartReport(datasetCode, title, style || "summary", datasetCodes);
    else if (kind === "document") created = await api.smartDocument(datasetCode, title, style || "report", datasetCodes);
    else created = await api.smartDashboard(datasetCode, title, style || "overview", datasetCodes);
    await loadAllMeta();
    if (kind === "report") {
      await switchView("sheetDesigner");
      await sheetDesigner.populateSelector(created.id);
    } else if (kind === "document") {
      await switchView("docDesigner");
      await docDesigner.populateSelector(created.id);
    } else {
      await switchView("screenDesigner");
      await screenDesigner.populateSelector(created.id);
    }
    showToast(`${created.name}`, "ok");
  } catch (err) { showToast(err.message, "danger"); }
}

function openSmartModal(kind) {
  if (!state.datasets.length) { showToast("请先创建数据集", "warn"); return; }
  const styleMap = {
    report: [
      ["summary", "分组汇总表"],
      ["crosstab", "交叉透视表"],
      ["fill", "在线填报表"],
      ["slip", "套打单据"],
    ],
    dashboard: [
      ["overview", "KPI 经营总览"],
      ["monitor", "实时监控态势"],
      ["geo", "地理分布驾驶舱"],
    ],
    document: [
      ["report", "周期分析报告"],
      ["letter", "邮件合并通知函"],
    ],
  };
  const styles = styleMap[kind] || styleMap.report;
  const titleTxt = kind === "report" ? t("act.smartReport") : (kind === "document" ? "智能建文档" : t("act.smartBi"));
  openModal(
    titleTxt,
    `
      <div class="prop-grid" style="grid-template-columns:80px 1fr;">
        <label>${t("bi.prop.dataset")}</label>
        <div id="smDsBox" style="max-height:140px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;padding:4px 6px;display:flex;flex-direction:column;gap:3px;">
          ${state.datasets.map((d, i) => `<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" class="sm-ds-chk" value="${d.code}" ${i === 0 ? "checked" : ""} /><span>${d.name}</span><span class="mono" style="color:var(--text-tertiary);font-size:11px;">${d.code}</span></label>`).join("")}
        </div>
        <label>版式</label>
        <select class="ctrl-select" id="smStyle">${styles.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        <label>${t("col.name")}</label>
        <input class="ctrl-input" id="smTitle" placeholder="自动命名" />
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlSmOk">${t("act.confirm")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlSmOk").addEventListener("click", async () => {
    const codes = Array.from(document.querySelectorAll(".sm-ds-chk:checked")).map((el) => el.value);
    if (!codes.length) { showToast("请至少勾选 1 个数据集", "warn"); return; }
    const style = document.getElementById("smStyle").value;
    const title = document.getElementById("smTitle").value.trim();
    closeModal();
    await runSmartGenerate(kind, codes[0], title, style, codes);
  });
}

function openSmartSuiteModal() {
  if (!state.datasets.length) { showToast("请先创建数据集", "warn"); return; }
  openModal(
    "单模型三端联建（表单 + 大屏 + 文档）",
    `
      <div class="prop-grid" style="grid-template-columns:80px 1fr;">
        <label>模型数据集</label>
        <div style="max-height:150px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;padding:4px 6px;display:flex;flex-direction:column;gap:3px;">
          ${state.datasets.map((d, i) => `<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" class="suite-ds-chk" value="${d.code}" ${i === 0 ? "checked" : ""} /><span>${d.name}</span><span class="mono" style="color:var(--text-tertiary);font-size:11px;">${d.code}</span></label>`).join("")}
        </div>
        <label>业务场景</label>
        <select class="ctrl-select" id="suiteScenario">
          <option value="business">经营分析</option>
          <option value="monitor">实时监控</option>
          <option value="geo">区域态势</option>
          <option value="fill">填报台账</option>
        </select>
        <label>套件名称</label>
        <input class="ctrl-input" id="suiteTitle" placeholder="自动命名" />
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlSuiteOk">一键联建</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlSuiteOk").addEventListener("click", async () => {
    const codes = Array.from(document.querySelectorAll(".suite-ds-chk:checked")).map((el) => el.value);
    if (!codes.length) { showToast("请至少勾选 1 个数据集", "warn"); return; }
    const scenario = document.getElementById("suiteScenario").value;
    const title = document.getElementById("suiteTitle").value.trim();
    try {
      const res = await api.smartSuite(codes, title, scenario);
      await loadAllMeta();
      openModal(
        "三端联建完成",
        `
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
            <div style="padding:8px;border:1px solid var(--border-subtle);border-radius:4px;display:flex;flex-direction:column;gap:6px;">
              <b style="font-size:12px;">表单模板</b>
              <div style="font-size:11.5px;color:var(--text-secondary);">${res.report.name}</div>
              <button class="btn btn-xs btn-primary" id="suiteGoRpt">打开设计器</button>
            </div>
            <div style="padding:8px;border:1px solid var(--border-subtle);border-radius:4px;display:flex;flex-direction:column;gap:6px;">
              <b style="font-size:12px;">大屏模板</b>
              <div style="font-size:11.5px;color:var(--text-secondary);">${res.dashboard.name}</div>
              <button class="btn btn-xs btn-primary" id="suiteGoBi">打开设计器</button>
            </div>
            <div style="padding:8px;border:1px solid var(--border-subtle);border-radius:4px;display:flex;flex-direction:column;gap:6px;">
              <b style="font-size:12px;">文档模板</b>
              <div style="font-size:11.5px;color:var(--text-secondary);">${res.document.name}</div>
              <button class="btn btn-xs btn-primary" id="suiteGoDoc">打开设计器</button>
            </div>
          </div>
        `,
        `<button class="btn" id="mdlSuiteClose">完成</button>`
      );
      document.getElementById("mdlSuiteClose")?.addEventListener("click", closeModal);
      document.getElementById("suiteGoRpt")?.addEventListener("click", async () => { closeModal(); await switchView("sheetDesigner"); await sheetDesigner.populateSelector(res.report.id); });
      document.getElementById("suiteGoBi")?.addEventListener("click", async () => { closeModal(); await switchView("screenDesigner"); await screenDesigner.populateSelector(res.dashboard.id); });
      document.getElementById("suiteGoDoc")?.addEventListener("click", async () => { closeModal(); await switchView("docDesigner"); await docDesigner.populateSelector(res.document.id); });
    } catch (err) { showToast(err.message, "danger"); }
  });
}

function openLoginModal() {
  openModal(
    t("act.login"),
    `
      <div class="prop-grid" style="grid-template-columns:76px 1fr;">
        <label>User</label><input class="ctrl-input mono" id="lgUser" placeholder="请输入用户名（如 admin）" />
        <label>Pass</label><input type="password" class="ctrl-input" id="lgPass" placeholder="请输入密码" />
      </div>
      <div id="lgSsoArea" style="margin-top:10px;"></div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlLgOk">${t("act.login")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlLgOk").addEventListener("click", async () => {
    try {
      const res = await api.login(document.getElementById("lgUser").value.trim(), document.getElementById("lgPass").value);
      localStorage.setItem("report_token", res.token);
      closeModal();
      await refreshAuthUI();
      showToast(`${res.display_name || res.username} (${res.role})`, "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
  api.listPublicSso().then((res) => {
    const items = res?.items || [];
    const box = document.getElementById("lgSsoArea");
    if (!box || !items.length) return;
    box.innerHTML = `<div style="border-top:1px solid var(--border-subtle);padding-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
      <span style="font-size:11.5px;color:var(--text-tertiary);">企业单点登录：</span>
      ${items.map((p) => `<button type="button" class="btn btn-xs" data-sso-go="${p.id}">${String(p.name).replace(/</g, "&lt;")}</button>`).join("")}
    </div>`;
    box.querySelectorAll("[data-sso-go]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const pid = Number(btn.dataset.ssoGo);
          sessionStorage.setItem("report_sso_pid", String(pid));
          const auth = await api.getSsoAuthorize(pid, `${window.location.origin}${window.location.pathname}`);
          if (auth?.authorize_url) window.location.href = auth.authorize_url;
        } catch (err) {
          showToast(err.message, "danger");
        }
      });
    });
  }).catch(() => {});
}

function openCreateModal(kind) {
  const isReport = kind === "report";
  const isDoc = kind === "document";
  const defaultCode = `${isReport ? "rpt_" : isDoc ? "doc_" : "bi_"}${Date.now().toString(36).slice(-5)}`;
  const kindLabel = isReport ? t("ws.tabReports") : isDoc ? t("ws.tabDocuments") : t("ws.tabDashboards");
  const defaultName = isReport ? "新业务表单" : isDoc ? "新文档分析报告" : "新监控大屏";
  const catOpts = isReport
    ? `<option value="summary">summary</option><option value="crosstab">crosstab</option><option value="print">print</option><option value="fill">fill</option>`
    : isDoc
    ? `<option value="report_doc">report_doc</option><option value="inspect_doc">inspect_doc</option><option value="word_tpl">word_tpl</option>`
    : `<option value="screen">screen</option><option value="dashboard">dashboard</option>`;
  openModal(
    t("modal.createTitle", { kind: kindLabel }),
    `
      <div class="prop-grid" style="grid-template-columns:80px 1fr;">
        <label>${t("col.name")}</label><input class="ctrl-input" id="crtName" value="${defaultName}" />
        <label>${t("col.code")}</label><input class="ctrl-input mono" id="crtCode" value="${defaultCode}" />
        <label>${t("col.category")}</label>
        <select class="ctrl-select" id="crtCategory">${catOpts}</select>
        <label>${t("col.desc")}</label><input class="ctrl-input" id="crtDesc" value="" />
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlCreateOk">${t("act.confirm")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlCreateOk").addEventListener("click", async () => {
    const payload = {
      name: document.getElementById("crtName").value.trim(),
      code: document.getElementById("crtCode").value.trim(),
      category: document.getElementById("crtCategory").value,
      scene_code: state.activeScene || "general",
      description: document.getElementById("crtDesc").value.trim(),
      config: {},
    };
    if (!payload.name || !payload.code) return;
    try {
      const created = isReport
        ? await api.createReport(payload)
        : isDoc
        ? await api.createDocument(payload)
        : await api.createDashboard(payload);
      closeModal();
      await loadAllMeta();
      if (isReport) { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(created.id); }
      else if (isDoc) { await switchView("docDesigner"); await docDesigner.init(created.id); }
      else { await switchView("screenDesigner"); await screenDesigner.populateSelector(created.id); }
      showToast(t("msg.saved"), "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
}

async function openExportTemplateModal({ payload, defaultFilename = "template.json" }) {
  const escH = (s) =>
    String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  let roots = [];
  try {
    roots = await api.listFsRoots();
  } catch (err) {
    showToast(err.message, "danger");
  }

  let selectedDir = localStorage.getItem("report_last_export_dir") || (roots[0]?.path || "");
  let activeRoot = roots[0]?.path || selectedDir;
  const expanded = new Set();
  const childrenCache = new Map();

  openModal(
    t("exp.title"),
    `
      <div style="display:flex;flex-direction:column;gap:8px;width:100%;min-width:0;">
        <div class="fs-roots-bar" id="expRootsBar">
          ${roots.map((r) => `<button type="button" class="btn btn-xs" data-exp-root="${escH(r.path)}">${escH(r.label)}</button>`).join("")}
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <input class="ctrl-input" id="expNewFolderInput" placeholder="${t("exp.newFolderPlaceholder")}" style="flex:1;min-width:0;" />
          <button type="button" class="btn btn-xs" id="btnExpMkdir" style="flex-shrink:0;">+ ${t("exp.newFolder")}</button>
        </div>
        <div class="fs-tree-box" id="expDirTree" style="height:220px;"></div>
        <div class="prop-grid" style="grid-template-columns:72px minmax(0,1fr);">
          <label>${t("exp.directory")}</label>
          <input class="ctrl-input mono" id="expDirInput" value="${escH(selectedDir)}" />
          <label>${t("exp.filename")}</label>
          <input class="ctrl-input mono" id="expFilenameInput" value="${escH(defaultFilename)}" />
        </div>
      </div>
    `,
    `<button class="btn" id="mdlExpCancel">${t("act.cancel")}</button>
     <button class="btn" id="mdlExpBrowserSave">${t("exp.browserSaveAs")}</button>
     <button class="btn btn-primary" id="mdlExpSaveDir">${t("exp.saveToDir")}</button>`,
    { wide: true }
  );

  const treeBox = document.getElementById("expDirTree");
  const dirInput = document.getElementById("expDirInput");
  const nameInput = document.getElementById("expFilenameInput");

  const loadDir = async (dirPath, force = false) => {
    if (!force && childrenCache.has(dirPath)) return childrenCache.get(dirPath);
    try {
      const res = await api.listFsTree(dirPath, "", true);
      const dirs = (res.entries || []).filter((e) => e.type === "dir");
      childrenCache.set(dirPath, dirs);
      return dirs;
    } catch (err) {
      showToast(err.message, "danger");
      return [];
    }
  };

  const renderNodes = (dirPath, depth) => {
    const list = childrenCache.get(dirPath) || [];
    const out = [];
    for (const node of list) {
      const isOpen = expanded.has(node.path);
      const isSel = selectedDir === node.path;
      const pad = 8 + depth * 16;
      out.push(
        `<div class="fs-node-row ${isSel ? "selected" : ""}" data-exp-dir="${escH(node.path)}" style="padding-left:${pad}px;">
          <span class="fs-node-toggle" data-exp-toggle="${escH(node.path)}">${node.has_children ? (isOpen ? "▾" : "▸") : "·"}</span>
          <span>📁 ${escH(node.name)}</span>
        </div>`
      );
      if (isOpen) out.push(renderNodes(node.path, depth + 1));
    }
    return out.join("");
  };

  const repaint = () => {
    const rootSel = selectedDir === activeRoot;
    const rootRow = activeRoot
      ? `<div class="fs-node-row ${rootSel ? "selected" : ""}" data-exp-dir="${escH(activeRoot)}" style="padding-left:6px;font-weight:600;">
          <span class="fs-node-toggle">▾</span>
          <span>📂 ${escH(activeRoot)}</span>
        </div>`
      : "";
    const childrenHtml = renderNodes(activeRoot, 1);
    treeBox.innerHTML = rootRow + (childrenHtml || `<div class="empty-cell" style="padding:10px;">${t("exp.noSubdir")}</div>`);
  };

  const openRoot = async (rootPath) => {
    activeRoot = rootPath;
    selectedDir = rootPath;
    dirInput.value = rootPath;
    expanded.add(rootPath);
    await loadDir(rootPath);
    document.querySelectorAll("#expRootsBar [data-exp-root]").forEach((b) => {
      b.classList.toggle("btn-primary", b.dataset.expRoot === rootPath);
    });
    repaint();
  };

  treeBox.addEventListener("click", async (e) => {
    const toggle = e.target.closest("[data-exp-toggle]");
    if (toggle) {
      e.stopPropagation();
      const dp = toggle.dataset.expToggle;
      if (expanded.has(dp)) expanded.delete(dp);
      else {
        expanded.add(dp);
        await loadDir(dp);
      }
      repaint();
      return;
    }
    const row = e.target.closest("[data-exp-dir]");
    if (row) {
      selectedDir = row.dataset.expDir;
      dirInput.value = selectedDir;
      repaint();
    }
  });

  treeBox.addEventListener("dblclick", async (e) => {
    const row = e.target.closest("[data-exp-dir]");
    if (!row) return;
    const dp = row.dataset.expDir;
    selectedDir = dp;
    dirInput.value = dp;
    if (expanded.has(dp)) expanded.delete(dp);
    else {
      expanded.add(dp);
      await loadDir(dp);
    }
    repaint();
  });

  document.getElementById("expRootsBar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-exp-root]");
    if (btn) openRoot(btn.dataset.expRoot);
  });

  document.getElementById("btnExpMkdir").addEventListener("click", async () => {
    const parent = dirInput.value.trim() || selectedDir || activeRoot;
    const inp = document.getElementById("expNewFolderInput");
    const folderName = inp.value.trim();
    if (!parent || !folderName) return;
    try {
      const res = await api.createFsDir(parent, folderName);
      inp.value = "";
      expanded.add(parent);
      await loadDir(parent, true);
      selectedDir = res.path;
      dirInput.value = res.path;
      repaint();
      showToast(`${t("exp.folderCreated")}: ${res.name}`, "ok");
    } catch (err) {
      showToast(err.message, "danger");
    }
  });

  document.getElementById("mdlExpCancel").addEventListener("click", closeModal);

  const ensureJsonName = (raw) => {
    const s = (raw || defaultFilename || "template.json").trim();
    return s.toLowerCase().endsWith(".json") ? s : `${s}.json`;
  };

  document.getElementById("mdlExpBrowserSave").addEventListener("click", async () => {
    const fname = ensureJsonName(nameInput.value);
    const jsonText = JSON.stringify(payload, null, 2);
    if (typeof window.showSaveFilePicker === "function") {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: fname,
          types: [{ description: "Report Template JSON", accept: { "application/json": [".json"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(jsonText);
        await writable.close();
        closeModal();
        showToast(`${t("msg.exported")}: ${handle.name || fname}`, "ok");
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const blob = new Blob([jsonText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    closeModal();
    showToast(`${t("msg.exported")}: ${fname}`, "ok");
  });

  const doSaveToDir = async (overwrite = false) => {
    const directory = dirInput.value.trim();
    const filename = ensureJsonName(nameInput.value);
    if (!directory) {
      showToast(t("exp.dirRequired"), "danger");
      return;
    }
    try {
      const res = await api.saveJsonFile({ directory, filename, content: payload, overwrite, create_dirs: true });
      localStorage.setItem("report_last_export_dir", res.directory);
      closeModal();
      showToast(`${t("msg.exported")}: ${res.path}`, "ok");
    } catch (err) {
      if (err.status === 409 && !overwrite) {
        confirmDanger(
          t("exp.overwriteTitle"),
          t("exp.overwriteBody", { path: (err.detailObj && err.detailObj.path) || `${directory}/${filename}` }),
          async () => {
            const res = await api.saveJsonFile({ directory, filename, content: payload, overwrite: true, create_dirs: true });
            localStorage.setItem("report_last_export_dir", res.directory);
            showToast(`${t("msg.exported")}: ${res.path}`, "ok");
          }
        );
      } else {
        showToast(err.message, "danger");
      }
    }
  };

  document.getElementById("mdlExpSaveDir").addEventListener("click", () => doSaveToDir(false));

  if (activeRoot) {
    await openRoot(activeRoot);
    if (selectedDir && selectedDir !== activeRoot) {
      dirInput.value = selectedDir;
    }
  }
}

// ======================== 子模块实例化 ========================

const previewUI = new PreviewUI({ onShare: openShareModal, openModal, closeModal });

const syncGlobalActiveScene = (code) => {
  if (!code || code === state.activeScene) return;
  state.activeScene = code;
  state.wsCatFilter = "";
  try { localStorage.setItem("report_active_scene", code); } catch { /* ignore */ }
  renderSceneSidebar();
  renderWorkspaceTable();
  try { sheetDesigner?.renderSceneTemplateTree?.(); sheetDesigner?.renderDatasetTree?.(); } catch { /* ignore */ }
  try { screenDesigner?.renderSceneTemplateTree?.(); screenDesigner?.renderDatasetTree?.(); } catch { /* ignore */ }
  try { docDesigner?._renderSelector?.(); docDesigner?._renderLeftSidebar?.(); } catch { /* ignore */ }
  try { dataCenterUI?.render?.(); } catch { /* ignore */ }
  _refreshAiFloatContextBadge();
};

function openRenameTemplateModal(kind, item, onRenamed) {
  if (!item) return;
  const escV = String(item.name || "").replace(/"/g, "&quot;");
  openModal(
    "重命名模板",
    `<div class="prop-grid" style="grid-template-columns:72px 1fr;">
       <label>新名称</label><input class="ctrl-input" id="rnTplName" value="${escV}" />
     </div>`,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlRnOk">${t("act.confirm")}</button>`
  );
  const inp = document.getElementById("rnTplName");
  inp?.focus();
  inp?.select();
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlRnOk").addEventListener("click", async () => {
    const newName = (inp?.value || "").trim();
    if (!newName) { showToast("请输入模板名称", "warn"); return; }
    try {
      const payload = {
        name: newName,
        code: item.code,
        category: item.category || "",
        scene_code: item.scene_code || state.activeScene || "general",
        description: item.description || "",
        config: item.config || {},
      };
      if (kind === "report") {
        const full = await api.getReport(item.id);
        await api.updateReport(item.id, { ...payload, config: full.config || {} });
      } else if (kind === "dashboard") {
        const full = await api.getDashboard(item.id);
        await api.updateDashboard(item.id, { ...payload, config: full.config || {} });
      } else {
        const full = await api.getDocument(item.id);
        await api.updateDocument(item.id, { ...payload, config: full.config || {} });
      }
      closeModal();
      await loadAllMeta();
      await onRenamed?.(newName);
      showToast("已重命名", "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
}

function deleteTemplateFromTree(kind, item, onDeleted) {
  if (!item) return;
  confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: item.name }), async () => {
    try {
      if (kind === "report") await api.deleteReport(item.id);
      else if (kind === "dashboard") await api.deleteDashboard(item.id);
      else await api.deleteDocument(item.id);
      await loadAllMeta();
      await onDeleted?.(item.id);
      showToast(t("msg.deleted"), "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
}

const sheetDesigner = new SheetDesigner({
  getDatasets: () => state.datasets,
  getReports: () => state.reports,
  getDictionaries: () => state.dictionaries,
  getScenes: () => state.scenes,
  getActiveScene: () => state.activeScene,
  setActiveScene: syncGlobalActiveScene,
  onCreateTemplate: () => openCreateModal("report"),
  onRenameTemplate: (it) => openRenameTemplateModal("report", it, async (nm) => {
    if (sheetDesigner.report && sheetDesigner.report.id === it.id) {
      sheetDesigner.report.name = nm;
      sheetDesigner._captureSavedSnapshot?.();
    }
    sheetDesigner.renderSceneTemplateTree();
  }),
  onDeleteTemplate: (it) => deleteTemplateFromTree("report", it, async (delId) => {
    if (sheetDesigner.report && sheetDesigner.report.id === delId) sheetDesigner.report = null;
    await sheetDesigner.populateSelector();
  }),
  refreshDatasets: async () => {
    state.datasets = await api.listDatasets();
    state.dictionaries = await api.listDictionaries();
  },
  onSaved: async () => {
    if (sheetDesigner.report?.id) clearLocalDraft("report", sheetDesigner.report.id);
    await loadAllMeta();
  },
  onPreviewReport: async (id, cfg) => { await switchView("preview"); await previewUI.openReport(id, cfg); },
  confirmDanger,
  onShare: openShareModal,
  onShowVersions: openVersionsModal,
  onExportTemplate: openExportTemplateModal,
  onQuickImportTable: (cb) => openQuickImportTableModal({
    onCreated: async (list) => {
      await loadAllMeta();
      sheetDesigner.renderDatasetTree();
      cb?.(list);
    },
  }),
  onRebindDataset: (id, usedCodes, onRebound) => openRebindDatasetModal({
    targetType: "report",
    targetId: id,
    datasets: state.datasets,
    usedCodes,
    onRebound,
  }),
  openModal,
  closeModal,
});

const screenDesigner = new ScreenDesigner({
  getDatasets: () => state.datasets,
  getDashboards: () => state.dashboards,
  getReports: () => state.reports,
  getGeoMaps: () => state.geoMaps || [],
  getPmtiles: () => state.pmtiles || [],
  getScenes: () => state.scenes,
  getActiveScene: () => state.activeScene,
  setActiveScene: syncGlobalActiveScene,
  onCreateTemplate: () => openCreateModal("dashboard"),
  onRenameTemplate: (it) => openRenameTemplateModal("dashboard", it, async (nm) => {
    if (screenDesigner.dashboard && screenDesigner.dashboard.id === it.id) {
      screenDesigner.dashboard.name = nm;
      screenDesigner._captureSavedSnapshot?.();
    }
    screenDesigner.renderSceneTemplateTree();
  }),
  onDeleteTemplate: (it) => deleteTemplateFromTree("dashboard", it, async (delId) => {
    if (screenDesigner.dashboard && screenDesigner.dashboard.id === delId) screenDesigner.dashboard = null;
    await screenDesigner.populateSelector();
  }),
  confirmDanger,
  refreshDatasets: async () => { await loadAllMeta(); },
  onSaved: async () => {
    if (screenDesigner.dashboard?.id) clearLocalDraft("dashboard", screenDesigner.dashboard.id);
    await loadAllMeta();
  },
  onPreviewDashboard: async (id, cfg) => { await switchView("preview"); await previewUI.openDashboard(id, cfg); },
  onShare: openShareModal,
  onShowVersions: openVersionsModal,
  onExportTemplate: openExportTemplateModal,
  onQuickImportTable: (cb) => openQuickImportTableModal({
    onCreated: async (list) => {
      await loadAllMeta();
      screenDesigner.renderDatasetTree?.();
      cb?.(list);
    },
  }),
  onRebindDataset: (id, usedCodes, onRebound) => openRebindDatasetModal({
    targetType: "dashboard",
    targetId: id,
    datasets: state.datasets,
    usedCodes,
    onRebound,
  }),
  openModal,
  closeModal,
});

const webDesigner = new WebSiteDesigner({
  getDashboards: () => state.dashboards,
  getReports: () => state.reports,
  getDocuments: () => state.documents,
  getScenes: () => state.scenes,
  confirmDanger,
});

const docDesigner = new DocDesigner({
  getScenes: () => state.scenes,
  getActiveScene: () => state.activeScene,
  setActiveScene: syncGlobalActiveScene,
  onCreateTemplate: () => openCreateModal("document"),
  onRenameTemplate: (it) => openRenameTemplateModal("document", it, async (nm) => {
    if (docDesigner.currentDoc && docDesigner.currentDoc.id === it.id) {
      docDesigner.currentDoc.name = nm;
      docDesigner._captureSavedSnapshot?.();
    }
    await docDesigner.reloadLists?.();
  }),
  onDeleteTemplate: (it) => deleteTemplateFromTree("document", it, async (delId) => {
    if (docDesigner.currentDoc && docDesigner.currentDoc.id === delId) docDesigner.currentDoc = null;
    await docDesigner.init();
  }),
  onSaved: async () => {
    if (docDesigner.currentDoc?.id) clearLocalDraft("document", docDesigner.currentDoc.id);
    await loadAllMeta();
  },
  onPreview: async (id, cfg) => { await switchView("preview"); await previewUI.openDocument(id, cfg); },
  onShare: (type, id) => openShareModal(type, id),
  onVersions: openVersionsModal,
  onConfirm: confirmDanger,
  refreshDatasets: async () => {
    await loadAllMeta();
    await docDesigner.refreshCatalog?.();
  },
  onQuickImportTable: (cb) => openQuickImportTableModal({
    onCreated: async (list) => {
      await loadAllMeta();
      await docDesigner.refreshCatalog?.();
      cb?.(list);
    },
  }),
  onRebindDataset: (id, usedCodes, onRebound) => openRebindDatasetModal({
    targetType: "document",
    targetId: id,
    datasets: state.datasets,
    usedCodes,
    onRebound,
  }),
  openModal,
  closeModal,
});

const dataCenterUI = new DataCenterUI({
  getSources: () => state.datasources,
  getDatasets: () => state.datasets,
  getDictionaries: () => state.dictionaries,
  getScenes: () => state.scenes,
  getActiveScene: () => state.activeScene,
  setActiveScene: syncGlobalActiveScene,
  refreshAll: async () => { await loadAllMeta(); },
  reloadAll: async () => { await loadAllMeta(); },
  openAsset: async (kind, id) => {
    await loadAllMeta();
    if (kind === "report") {
      await switchView("sheetDesigner");
      await sheetDesigner.populateSelector(id);
    } else if (kind === "dashboard") {
      await switchView("screenDesigner");
      await screenDesigner.populateSelector(id);
    } else if (kind === "document") {
      await switchView("docDesigner");
      await docDesigner.populateSelector(id);
    } else if (kind === "dataset") {
      dataCenterUI.tab = "datasets";
      document.querySelectorAll("#dcTabGroup .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.dcTab === "datasets"));
      const found = (state.datasets || []).find((x) => x.id === id);
      if (found) dataCenterUI.selectItem(found);
      dataCenterUI.render();
    }
  },
  confirmDanger,
  openModal,
  closeModal,
  onSmartGenerate: runSmartGenerate,
});

const opsUI = new OpsUI({
  getReports: () => state.reports,
  getDocuments: () => state.documents,
  getDatasets: () => state.datasets,
  confirmDanger,
  openModal,
  closeModal,
  onFontsChanged: () => loadAllMeta(),
  onGeoMapsChanged: () => loadAllMeta(),
  onRecycleChanged: () => loadAllMeta(),
});

// ======================== 元数据加载与工作台渲染 ========================

async function refreshAuthUI() {
  try {
    state.user = await api.authMe();
    const btn = document.getElementById("btnAuthToggle");
    if (btn) {
      btn.textContent = state.user.authenticated ? `${state.user.username} (${state.user.role})` : t("act.login");
    }
  } catch { /* ignore */ }
}

function syncCustomFontsStyle(fonts) {
  let st = document.getElementById("customFontsStyle");
  if (!st) {
    st = document.createElement("style");
    st.id = "customFontsStyle";
    document.head.appendChild(st);
  }
  st.textContent = (fonts || [])
    .filter((f) => f && f.family && f.url)
    .map((f) => `@font-face { font-family: '${String(f.family).replace(/'/g, "")}'; src: url('${f.url}'); font-display: swap; }`)
    .join("\n");
}

async function loadAllMeta() {
  try {
    const [ov, scenes, reports, dashboards, documents, datasets, datasources, dictionaries, portals, geoMaps, fonts, recycleItems, pmtiles] = await Promise.all([
      api.overview(), api.listScenes().catch(() => []), api.listReports(), api.listDashboards(), api.listDocuments(), api.listDatasets(), api.listDatasources(), api.listDictionaries(),
      api.listPortals().catch(() => []), api.listGeoMaps().catch(() => []), api.listFonts().catch(() => []), api.listRecycleBin().catch(() => []), api.listPmtiles().catch(() => []),
    ]);
    state.scenes = Array.isArray(scenes) ? scenes : [];
    const fallbackScene = state.defaultScene || "general";
    if (!state.activeScene) state.activeScene = fallbackScene;
    if (state.scenes.length && !state.scenes.some((s) => s.code === state.activeScene)) {
      state.activeScene = state.scenes.some((s) => s.code === fallbackScene) ? fallbackScene : state.scenes[0].code;
      try { localStorage.setItem("report_active_scene", state.activeScene); } catch { /* ignore */ }
    }
    _refreshAiFloatContextBadge();
    state.reports = reports;
    state.dashboards = dashboards;
    state.documents = documents;
    state.datasets = datasets;
    state.datasources = datasources;
    state.dictionaries = dictionaries;
    state.portals = portals || [];
    state.geoMaps = geoMaps || [];
    state.pmtiles = pmtiles || [];
    state.fonts = fonts || [];
    state.recycleItems = recycleItems || [];
    syncCustomFontsStyle(state.fonts);
    const recBtn = document.getElementById("btnWsRecycle");
    if (recBtn) {
      recBtn.textContent = state.recycleItems.length ? `回收站 (${state.recycleItems.length})` : "回收站";
      recBtn.classList.toggle("btn-active", state.recycleItems.length > 0);
    }

    document.getElementById("kpiReports").textContent = String(ov.reports);
    document.getElementById("kpiDashboards").textContent = String(ov.dashboards);
    const kpiDoc = document.getElementById("kpiDocuments");
    if (kpiDoc) kpiDoc.textContent = String(ov.documents || documents.length || 0);
    document.getElementById("kpiDatasets").textContent = String(ov.datasets);
    document.getElementById("kpiDatasources").textContent = String(ov.datasources);
    document.getElementById("kpiDicts").textContent = String(ov.dictionaries || 0);
    document.getElementById("kpiCache").textContent = `${(ov.cache && ov.cache.hit_rate_pct) || 0}%`;
    document.getElementById("kpiDbSize").textContent = String(ov.db_size_kb);
    document.getElementById("kpiMem").textContent = String(ov.memory_mb || 0);

    renderSceneSidebar();
    renderWorkspaceTable();
  } catch (err) { showToast(err.message, "danger"); }
}

function openPortalEditorModal(existing = null) {
  const p = existing || { name: "企业数据门户", code: `portal_${Date.now().toString(36).slice(-4)}`, layout: "sidebar", description: "", nav_items: [] };
  const allTargets = [
    ...state.dashboards.map((x) => ({ type: "dashboard", id: x.id, label: `[大屏] ${x.name}` })),
    ...state.reports.map((x) => ({ type: "report", id: x.id, label: `[表单] ${x.name}` })),
    ...state.documents.map((x) => ({ type: "document", id: x.id, label: `[文档] ${x.name}` })),
  ];
  const checkedSet = new Set((p.nav_items || []).map((it) => `${it.targetType}:${it.targetId}`));
  openModal(
    existing ? "编辑数据门户" : "新建数据门户",
    `
      <div class="prop-grid" style="grid-template-columns:76px 1fr;">
        <label>名称</label><input class="ctrl-input" id="ptName" value="${p.name || ""}" />
        <label>编码</label><input class="ctrl-input mono" id="ptCode" value="${p.code || ""}" />
        <label>布局</label>
        <select class="ctrl-select" id="ptLayout">
          <option value="sidebar" ${p.layout === "sidebar" ? "selected" : ""}>左侧导航菜单</option>
          <option value="tabs" ${p.layout === "tabs" ? "selected" : ""}>顶部多标签页</option>
        </select>
        <label>聚合页面</label>
        <div style="max-height:170px;overflow:auto;border:1px solid var(--border-subtle);border-radius:4px;padding:5px 7px;display:flex;flex-direction:column;gap:4px;">
          ${allTargets.map((tg) => `<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" class="pt-nav-chk" data-tt="${tg.type}" data-tid="${tg.id}" data-title="${tg.label.replace(/^\[.*?\]\s*/, "")}" ${checkedSet.has(`${tg.type}:${tg.id}`) ? "checked" : ""} /><span>${tg.label}</span></label>`).join("")}
        </div>
        <label>说明</label><input class="ctrl-input" id="ptDesc" value="${p.description || ""}" />
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlPtSave">${t("act.save")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlPtSave").addEventListener("click", async () => {
    const nav_items = Array.from(document.querySelectorAll(".pt-nav-chk:checked")).map((el) => ({
      title: el.dataset.title,
      targetType: el.dataset.tt,
      targetId: Number(el.dataset.tid),
    }));
    const payload = {
      name: document.getElementById("ptName").value.trim(),
      code: document.getElementById("ptCode").value.trim(),
      scene_code: existing?.scene_code || state.activeScene || "general",
      layout: document.getElementById("ptLayout").value,
      description: document.getElementById("ptDesc").value.trim(),
      nav_items,
    };
    try {
      if (existing?.id) await api.updatePortal(existing.id, payload);
      else await api.createPortal(payload);
      closeModal();
      showToast(t("msg.saved"), "ok");
      await loadAllMeta();
    } catch (err) { showToast(err.message, "danger"); }
  });
}

async function openTemplateGalleryModal() {
  try {
    const items = await api.listTemplateGallery();
    openModal(
      "行业模板中心（一键套用）",
      `
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;max-height:380px;overflow:auto;">
          ${items.map((it) => `
            <div style="padding:10px;border:1px solid var(--border-subtle);border-radius:6px;display:flex;flex-direction:column;gap:6px;background:var(--bg-surface);">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <b style="font-size:12.5px;">${it.name}</b>
                <span class="badge badge-accent">${it.category}</span>
              </div>
              <div style="font-size:11.5px;color:var(--text-secondary);flex:1;">${it.description}</div>
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span class="mono" style="font-size:11px;color:var(--text-tertiary);">${it.target_type} · ${it.default_dataset}</span>
                <button type="button" class="btn btn-xs btn-primary" data-gal-key="${it.key}">一键安装</button>
              </div>
            </div>`).join("")}
        </div>
      `,
      `<button class="btn" id="mdlCancel">关闭</button>`,
      { wide: true }
    );
    document.getElementById("mdlCancel").addEventListener("click", closeModal);
    document.querySelectorAll("[data-gal-key]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.installGalleryTemplate(btn.dataset.galKey, "", "", state.activeScene || "general");
          closeModal();
          await loadAllMeta();
          showToast(`已安装：${res.name}`, "ok");
          if (res.target_type === "report") { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(res.id); }
          else if (res.target_type === "dashboard") { await switchView("screenDesigner"); await screenDesigner.populateSelector(res.id); }
          else { await switchView("docDesigner"); await docDesigner.populateSelector(res.id); }
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
  } catch (err) { showToast(err.message, "danger"); }
}

async function openAiGenerateModal(defaultTab = "gen") {
  // 自动识别当前正在编辑的画布上下文（如果在设计器中点开，优先切到「对话优化」或预选当前模板）
  let ctxType = "dashboard";
  let ctxId = 0;
  if (state.activeView === "sheetDesigner" && sheetDesigner.report?.id) { ctxType = "report"; ctxId = sheetDesigner.report.id; }
  else if (state.activeView === "screenDesigner" && screenDesigner.dashboard?.id) { ctxType = "dashboard"; ctxId = screenDesigner.dashboard.id; }
  else if (state.activeView === "docDesigner" && (docDesigner.currentDoc?.id || docDesigner.doc?.id)) { ctxType = "document"; ctxId = docDesigner.currentDoc?.id || docDesigner.doc?.id; }

  let aiCfg = { provider: "offline", api_url: "", api_key: "", model: "offline-semantic-v2", vision_model: "offline-vision-v1", temperature: 0.2, max_tokens: 2048, auto_table_enabled: false, presets: [] };
  try { aiCfg = await api.getAiConfig(); } catch { /* ignore */ }

  const dsOpts = `<option value="">自动语义匹配数据集</option>` + (state.datasets || []).map((d) => `<option value="${d.code}">${d.name} (${d.code})</option>`).join("");
  const sceneOpts = (state.scenes || []).map((s) => `<option value="${s.code}" ${s.code === state.activeScene ? "selected" : ""}>${s.name}</option>`).join("");
  const buildTplOpts = (tt) => {
    const list = tt === "report" ? state.reports : tt === "document" ? state.documents : state.dashboards;
    return (list || []).map((x) => `<option value="${x.id}" ${x.id === ctxId && tt === ctxType ? "selected" : ""}>${x.name} (#${x.id})</option>`).join("") || `<option value="">—</option>`;
  };
  const presetOpts = (aiCfg.presets || []).map((p) => `<option value="${p.provider}" ${p.provider === aiCfg.provider ? "selected" : ""}>${p.label}</option>`).join("");

  openModal(
    "✦ AI 智能助手",
    `
      <div class="mdl-tab-bar">
        <button type="button" class="mdl-tab-btn ${defaultTab === "gen" ? "active" : ""}" data-mdl-tab="gen">生成 / 还原</button>
        <button type="button" class="mdl-tab-btn ${defaultTab === "chat2bi" ? "active" : ""}" data-mdl-tab="chat2bi">Chat2BI</button>
        <button type="button" class="mdl-tab-btn ${defaultTab === "refine" ? "active" : ""}" data-mdl-tab="refine">对话优化</button>
        <button type="button" class="mdl-tab-btn ${defaultTab === "cfg" ? "active" : ""}" data-mdl-tab="cfg">模型配置</button>
      </div>

      <!-- 页签 1：一句话 / 截图还原 / 自动建表生成 -->
      <div data-mdl-pane="gen" style="${defaultTab === "gen" ? "" : "display:none;"}">
        <div class="ai-hub-grid">
          <label>生成目标</label>
          <div class="ai-hub-row2">
            <select class="ctrl-select" id="aiGenType">
              <option value="auto">智能自动识别</option>
              <option value="report">AI 报表（分组/交叉/填报）</option>
              <option value="dashboard">AI 大屏 / 仪表盘</option>
              <option value="document">AI 动态分析文档</option>
              <option value="suite">三端协同套件</option>
            </select>
            <select class="ctrl-select" id="aiGenScene">${sceneOpts}</select>
          </div>
          <label>快捷提示</label>
          <select class="ctrl-select" id="aiGenPresetPrompt">
            <option value="">— 选择典型场景提示词 —</option>
            <option value="做一个按部门分组的工资统计报表">按部门分组的工资统计报表</option>
            <option value="做一个智慧物流监控大屏">智慧物流监控大屏</option>
            <option value="生成一个销售运营 KPI 看板">销售运营 KPI 看板</option>
            <option value="根据城市交通主通道与客流生成一个交通态势指挥大屏">城市交通态势指挥大屏</option>
            <option value="生成一份医院临床质量与床位周转分析报告">医院临床质量分析文档</option>
          </select>
          <label>数据集</label><select class="ctrl-select" id="aiGenDs">${dsOpts}</select>
          <label>业务需求</label>
          <textarea class="ctrl-textarea" id="aiGenPrompt" rows="2" placeholder="例：做一个按区域分组的销售汇总报表"></textarea>
          <label>截图还原</label>
          <div class="ai-hub-inline" style="flex-wrap:wrap;">
            <label class="btn btn-xs" style="cursor:pointer;">选择截图<input type="file" id="aiShotFile" accept="image/png,image/jpeg,image/webp" hidden /></label>
            <img id="aiShotThumb" class="ai-shot-thumb" alt="截图预览" style="display:none;width:28px;height:28px;" />
            <span id="aiShotStatus" class="mono" style="font-size:11.5px;color:var(--text-tertiary);">支持 Ctrl+V 贴图</span>
            <button type="button" class="btn btn-xs btn-ghost" id="btnAiShotClear" style="display:none;" title="移除截图">✕</button>
            <label style="margin-left:auto;display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--text-secondary);">
              <input type="checkbox" id="aiUseAutoTable" ${aiCfg.auto_table_enabled ? "" : "disabled"} />自动建表
            </label>
          </div>
        </div>
      </div>

      <!-- 页签 2：Chat2BI 对话分析 -->
      <div data-mdl-pane="chat2bi" style="${defaultTab === "chat2bi" ? "" : "display:none;"}">
        <div class="ai-hub-inline" style="margin-bottom:8px;">
          <select class="ctrl-select" id="c2bDs" style="width:185px;">${dsOpts}</select>
          <input class="ctrl-input" id="c2bQuestion" style="flex:1;" placeholder="提问：按区域统计销售额排行前3 / 查看月度营收趋势" />
          <button type="button" class="btn btn-primary" id="btnC2bAsk">分析</button>
        </div>
        <div id="c2bResultBox" style="border:1px solid var(--border-subtle);border-radius:6px;padding:8px;min-height:220px;max-height:340px;overflow:auto;background:var(--bg-canvas);">
          <div style="color:var(--text-tertiary);font-size:12px;text-align:center;padding:64px 0;">—</div>
        </div>
      </div>

      <!-- 页签 3：对话式 AI 修改优化 -->
      <div data-mdl-pane="refine" style="${defaultTab === "refine" ? "" : "display:none;"}">
        <div class="ai-hub-grid">
          <label>目标模板</label>
          <div class="ai-hub-row2">
            <select class="ctrl-select" id="aiRefType">
              <option value="dashboard" ${ctxType === "dashboard" ? "selected" : ""}>BI 大屏 / 仪表盘</option>
              <option value="report" ${ctxType === "report" ? "selected" : ""}>表单报表</option>
              <option value="document" ${ctxType === "document" ? "selected" : ""}>动态文档</option>
            </select>
            <select class="ctrl-select" id="aiRefId">${buildTplOpts(ctxType)}</select>
          </div>
          <label>快捷指令</label>
          <select class="ctrl-select" id="aiRefPreset">
            <option value="">— 选择常用优化指令 —</option>
            <option value="将全部图表升级为 ECharts 炫酷渐变渲染并新增一个桑基流向图">升级 ECharts 炫酷图表 + 新增桑基流向图</option>
            <option value="切换为交通深色科技配色并开启 15 秒轮播">切换交通科技配色 + 开启多页轮播</option>
            <option value="新增一个极坐标玫瑰图和一个涟漪特效气泡图">新增极坐标玫瑰图 + 涟漪气泡图</option>
            <option value="开启首2行表头冻结、A4横向打印并添加 >=80 红色预警">报表冻结表头 + 横向打印 + 红色预警</option>
            <option value="插入 AI 分析插件、添加防伪水印并在末尾追加签字审批栏">文档插 AI 分析插件 + 水印 + 签字栏</option>
          </select>
          <label>修改指令</label>
          <textarea class="ctrl-textarea" id="aiRefPrompt" rows="3" placeholder="输入自然语言修改指令（自动留存版本快照可回滚）"></textarea>
        </div>
        <div id="aiRefLog" style="margin-top:8px;font-size:12px;color:var(--text-secondary);"></div>
      </div>

      <!-- 页签 4：AI 模型与参数配置 -->
      <div data-mdl-pane="cfg" style="${defaultTab === "cfg" ? "" : "display:none;"}">
        <div class="ai-hub-grid">
          <label>模型供应商</label><select class="ctrl-select" id="aiCfgProvider">${presetOpts}</select>
          <label>API Endpoint</label><input class="ctrl-input mono" id="aiCfgUrl" value="${aiCfg.api_url || ""}" placeholder="离线留空；Ollama 例：http://127.0.0.1:11434/v1/chat/completions" />
          <label>API Key</label><input class="ctrl-input mono" id="aiCfgKey" type="password" value="${aiCfg.api_key || ""}" placeholder="静态加密存储，保持 ****** 不覆盖" />
          <label>文本 / 视觉</label>
          <div class="ai-hub-row2">
            <input class="ctrl-input mono" id="aiCfgModel" value="${aiCfg.model || ""}" placeholder="文本模型" />
            <input class="ctrl-input mono" id="aiCfgVision" value="${aiCfg.vision_model || ""}" placeholder="视觉模型（如 qwen-vl-max / gpt-4o）" />
          </div>
          <label>独立视觉端点</label><input class="ctrl-input mono" id="aiCfgVisionUrl" value="${aiCfg.vision_api_url || ""}" placeholder="可选：留空复用主端点；DeepSeek 文本可单独配 Qwen2.5-VL / Ollama 端点" />
          <label>视觉 API Key</label><input class="ctrl-input mono" id="aiCfgVisionKey" type="password" value="${aiCfg.vision_api_key || ""}" placeholder="可选：留空复用主 Key，保持 ****** 不覆盖" />
          <label>采样与开关</label>
          <div class="ai-hub-inline">
            <input class="ctrl-input mono" id="aiCfgTemp" type="number" step="0.1" min="0" max="1.5" value="${aiCfg.temperature ?? 0.2}" style="width:76px;" title="Temperature" />
            <input class="ctrl-input mono" id="aiCfgMaxTok" type="number" step="256" min="256" max="16384" value="${aiCfg.max_tokens ?? 2048}" style="width:92px;" title="Max Tokens" />
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;margin-left:8px;color:var(--text-primary);cursor:pointer;">
              <input type="checkbox" id="aiCfgAutoTbl" ${aiCfg.auto_table_enabled ? "checked" : ""} />自动建表 (autoTableEnabled)
            </label>
          </div>
        </div>
        <div id="aiCfgMsg" class="mono" style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);"></div>
      </div>
    `,
    `
      <button type="button" class="btn" id="mdlCancel">关闭</button>
      <button type="button" class="btn btn-primary" id="btnAiRunGen" data-foot-tab="gen" style="${defaultTab === "gen" ? "" : "display:none;"}">✦ 立即生成</button>
      <button type="button" class="btn btn-primary" id="btnC2bPin" data-foot-tab="chat2bi" disabled style="${defaultTab === "chat2bi" ? "" : "display:none;"}">钉入大屏</button>
      <button type="button" class="btn btn-primary" id="btnAiRunRefine" data-foot-tab="refine" style="${defaultTab === "refine" ? "" : "display:none;"}">✦ 执行优化</button>
      <button type="button" class="btn" id="btnAiTestCfg" data-foot-tab="cfg" style="${defaultTab === "cfg" ? "" : "display:none;"}">测试连接</button>
      <button type="button" class="btn btn-primary" id="btnAiSaveCfg" data-foot-tab="cfg" style="${defaultTab === "cfg" ? "" : "display:none;"}">保存配置</button>
    `,
    { wide: true }
  );

  const modalRoot = document.querySelector(".modal-box") || document;
  bindModalTabs(modalRoot);
  modalRoot.querySelectorAll("[data-mdl-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.mdlTab;
      modalRoot.querySelectorAll("[data-foot-tab]").forEach((fb) => {
        fb.style.display = fb.dataset.footTab === tab ? "" : "none";
      });
    });
  });
  document.getElementById("mdlCancel")?.addEventListener("click", closeModal);

  // 快捷提示词联动
  document.getElementById("aiGenPresetPrompt")?.addEventListener("change", (e) => {
    if (e.target.value) document.getElementById("aiGenPrompt").value = e.target.value;
  });
  document.getElementById("aiRefPreset")?.addEventListener("change", (e) => {
    if (e.target.value) document.getElementById("aiRefPrompt").value = e.target.value;
  });
  document.getElementById("aiRefType")?.addEventListener("change", (e) => {
    document.getElementById("aiRefId").innerHTML = buildTplOpts(e.target.value);
  });

  // 截图文件读取为 Base64（支持选图与 Ctrl+V 直接贴图 + 缩略图预览）
  let shotBase64 = "";
  const setModalShot = (dataUrl, label) => {
    shotBase64 = dataUrl || "";
    const thumb = document.getElementById("aiShotThumb");
    const stEl = document.getElementById("aiShotStatus");
    const clrBtn = document.getElementById("btnAiShotClear");
    if (shotBase64) {
      if (thumb) { thumb.src = shotBase64; thumb.style.display = "inline-block"; }
      if (stEl) { stEl.textContent = label || "✓ 已附截图"; stEl.style.color = "#16A34A"; }
      if (clrBtn) clrBtn.style.display = "inline-flex";
    } else {
      if (thumb) { thumb.src = ""; thumb.style.display = "none"; }
      if (stEl) { stEl.textContent = "支持 Ctrl+V 贴图"; stEl.style.color = "var(--text-tertiary)"; }
      if (clrBtn) clrBtn.style.display = "none";
    }
  };
  const readModalShotFile = (f) => {
    if (!f || !String(f.type || "").startsWith("image/")) return;
    const rd = new FileReader();
    rd.onload = () => setModalShot(String(rd.result || ""), `✓ ${f.name || "剪贴板截图.png"} (${Math.max(1, Math.round((f.size || 0) / 1024))}KB)`);
    rd.readAsDataURL(f);
  };
  document.getElementById("aiShotFile")?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) readModalShotFile(f);
  });
  document.getElementById("btnAiShotClear")?.addEventListener("click", () => setModalShot("", ""));
  document.getElementById("aiGenPrompt")?.addEventListener("paste", (e) => {
    for (const it of (e.clipboardData?.items || [])) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) { e.preventDefault(); readModalShotFile(f); return; }
      }
    }
  });

  // 页签 1：立即生成（截图 / 自动建表 / 一句话）
  document.getElementById("btnAiRunGen")?.addEventListener("click", async () => {
    const prompt = document.getElementById("aiGenPrompt").value.trim();
    const target_type = document.getElementById("aiGenType").value;
    const dsCode = document.getElementById("aiGenDs").value || null;
    const sceneCode = document.getElementById("aiGenScene").value || "general";
    const useAutoTbl = Boolean(document.getElementById("aiUseAutoTable")?.checked);
    try {
      if (shotBase64) {
        const res = await api.aiFromScreenshot({
          image_base64: shotBase64,
          prompt,
          target_type: target_type === "suite" ? "dashboard" : target_type,
          dataset_code: dsCode,
          scene_code: sceneCode,
        });
        closeModal();
        await loadAllMeta();
        showToast(`截图还原成功（${res.detected.width}×${res.detected.height} -> ${res.target_type}）`, "ok");
        if (res.target_type === "report") { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(res.id); }
        else if (res.target_type === "dashboard") { await switchView("screenDesigner"); await screenDesigner.populateSelector(res.id); }
        else if (res.target_type === "document") { await switchView("docDesigner"); await docDesigner.populateSelector(res.id); }
        return;
      }
      if (!prompt) { showToast("请输入业务描述或上传一张截图", "warn"); return; }
      if (useAutoTbl) {
        const res = await api.aiAutoTable({ prompt, target_type: target_type === "dashboard" ? "dashboard" : "report" });
        closeModal();
        await loadAllMeta();
        showToast(`AI 已自动建表 ${res.auto_table.table_name}（${res.auto_table.row_count} 行）并生成模板`, "ok");
        const tpl = res.template;
        if (tpl?.target_type === "dashboard") { await switchView("screenDesigner"); await screenDesigner.populateSelector(tpl.id); }
        else if (tpl?.id) { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(tpl.id); }
        return;
      }
      const res = await api.aiGenerateTemplate(prompt, target_type);
      closeModal();
      await loadAllMeta();
      const tt = res.plan?.target_type;
      const obj = res.result;
      showToast(`AI 已生成（${tt}）`, "ok");
      if (tt === "report" && obj?.id) { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(obj.id); }
      else if (tt === "dashboard" && obj?.id) { await switchView("screenDesigner"); await screenDesigner.populateSelector(obj.id); }
      else if (tt === "document" && obj?.id) { await switchView("docDesigner"); await docDesigner.populateSelector(obj.id); }
      else if (tt === "suite" && obj?.dashboard?.id) { await switchView("screenDesigner"); await screenDesigner.populateSelector(obj.dashboard.id); }
    } catch (err) {
      showToast(err.message, "danger");
    }
  });

  // 页签 2：Chat2BI 对话分析与一键钉入
  let lastC2b = null;
  const runC2b = async (qOverride = null) => {
    const qInput = document.getElementById("c2bQuestion");
    const q = (qOverride ?? qInput.value).trim();
    if (!q) { showToast("请输入分析问题", "warn"); return; }
    qInput.value = q;
    const dsCode = document.getElementById("c2bDs").value || null;
    const box = document.getElementById("c2bResultBox");
    box.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-tertiary);">正在分析…</div>`;
    try {
      const res = await api.chat2bi(q, dsCode);
      lastC2b = res;
      document.getElementById("btnC2bPin").disabled = false;
      const followHtml = (res.follow_ups || []).map((f) => `<button type="button" class="btn btn-xs c2b-fu">${f}</button>`).join("");
      box.innerHTML = `
        <div style="font-size:12.5px;line-height:1.6;margin-bottom:6px;padding:6px 8px;background:var(--bg-surface);border-left:3px solid var(--accent);border-radius:4px;">${res.answer}</div>
        <div id="c2bChartStage" style="width:100%;height:190px;background:var(--bg-surface);border:1px solid var(--border-subtle);border-radius:4px;margin-bottom:6px;"></div>
        <div class="mono" style="font-size:11px;color:var(--text-tertiary);padding:4px 6px;background:var(--bg-subtle);border-radius:4px;overflow-x:auto;">${res.sql}</div>
        ${followHtml ? `<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px;">${followHtml}</div>` : ""}`;
      const chEl = document.getElementById("c2bChartStage");
      const rec = res.recommended_chart || {};
      renderBiWidget(
        chEl,
        {
          type: rec.type || "bar",
          title: rec.title || q,
          style: { renderer: "echarts" },
          dataConfig: { datasetCode: res.dataset_code, xField: rec.xField, yField: rec.yField, yFields: rec.yFields, columns: rec.columns },
        },
        { [res.dataset_code]: { fields: res.fields, rows: res.rows } },
      );
      box.querySelectorAll(".c2b-fu").forEach((b) => b.addEventListener("click", () => runC2b(b.textContent)));
    } catch (err) {
      box.innerHTML = `<div style="color:var(--danger);padding:12px;">${err.message}</div>`;
    }
  };
  document.getElementById("btnC2bAsk")?.addEventListener("click", () => runC2b());
  document.getElementById("c2bQuestion")?.addEventListener("keydown", (e) => { if (e.key === "Enter") runC2b(); });
  document.getElementById("btnC2bPin")?.addEventListener("click", async () => {
    if (!lastC2b) return;
    try {
      const pin = await api.pinChat2bi({ question: lastC2b.question, dataset_code: lastC2b.dataset_code });
      closeModal();
      await loadAllMeta();
      showToast(`已钉入大屏「${pin.dashboard_name}」`, "ok");
      await switchView("screenDesigner");
      await screenDesigner.populateSelector(pin.dashboard_id);
    } catch (err) { showToast(err.message, "danger"); }
  });

  // 页签 3：对话式 AI 修改优化
  document.getElementById("btnAiRunRefine")?.addEventListener("click", async () => {
    const tt = document.getElementById("aiRefType").value;
    const tid = Number(document.getElementById("aiRefId").value || 0);
    const ins = document.getElementById("aiRefPrompt").value.trim();
    if (!tid || !ins) { showToast("请选择目标模板并输入优化指令", "warn"); return; }
    try {
      const res = await api.aiRefine({ target_type: tt, target_id: tid, instruction: ins });
      document.getElementById("aiRefLog").innerHTML = `<div style="padding:6px 8px;background:var(--bg-subtle);border-radius:4px;">已自动备份快照 v${res.snapshot_version} · 变更：${(res.changes || []).join("；")}</div>`;
      await loadAllMeta();
      if (tt === "dashboard" && state.activeView === "screenDesigner") await screenDesigner.populateSelector(tid);
      else if (tt === "report" && state.activeView === "sheetDesigner") await sheetDesigner.populateSelector(tid);
      else if (tt === "document" && state.activeView === "docDesigner") await docDesigner.populateSelector(tid);
      showToast("AI 对话优化已生效（已留存版本快照）", "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });

  // 页签 4：AI 模型参数配置与连通测试
  const collectCfg = () => ({
    provider: document.getElementById("aiCfgProvider").value,
    api_url: document.getElementById("aiCfgUrl").value.trim(),
    api_key: document.getElementById("aiCfgKey").value.trim(),
    model: document.getElementById("aiCfgModel").value.trim(),
    vision_model: document.getElementById("aiCfgVision").value.trim(),
    vision_api_url: document.getElementById("aiCfgVisionUrl")?.value.trim() || "",
    vision_api_key: document.getElementById("aiCfgVisionKey")?.value.trim() || "",
    temperature: Number(document.getElementById("aiCfgTemp").value || 0.2),
    max_tokens: Number(document.getElementById("aiCfgMaxTok").value || 2048),
    auto_table_enabled: Boolean(document.getElementById("aiCfgAutoTbl").checked),
  });
  document.getElementById("aiCfgProvider")?.addEventListener("change", (e) => {
    const hit = (aiCfg.presets || []).find((p) => p.provider === e.target.value);
    if (hit) {
      document.getElementById("aiCfgUrl").value = hit.api_url || "";
      document.getElementById("aiCfgModel").value = hit.model || "";
      document.getElementById("aiCfgVision").value = hit.vision_model || "";
    }
  });
  document.getElementById("btnAiTestCfg")?.addEventListener("click", async () => {
    const msg = document.getElementById("aiCfgMsg");
    msg.textContent = "测试文本与视觉通道连通中…";
    try {
      const r = await api.testAiConfig(collectCfg());
      const vLine = r.vision_message ? ` ｜ 视觉：${r.vision_ok ? "✓" : "⚠"} ${r.vision_message}` : "";
      msg.textContent = `文本：${r.ok ? "✓" : "✕"} ${r.message}${vLine}`;
      showToast(r.message, r.ok ? "ok" : "warn");
    } catch (err) { msg.textContent = err.message; }
  });
  document.getElementById("btnAiSaveCfg")?.addEventListener("click", async () => {
    try {
      const saved = await api.saveAiConfig(collectCfg());
      const chk = document.getElementById("aiUseAutoTable");
      if (chk) chk.disabled = !saved.auto_table_enabled;
      document.getElementById("aiCfgMsg").textContent = `✓ 已保存（${saved.provider} / ${saved.model} / autoTable=${saved.auto_table_enabled}）`;
      window.__refreshHarnessModelBadge?.();
      showToast("AI 参数配置已保存生效", "ok");
    } catch (err) { showToast(err.message, "danger"); }
  });
}

/** 采集当前工作态上下文（用于非阻塞浮动 AI Copilot 窗口） */
function _collectAiCopilotContext() {
  const ctx = {
    active_view: state.activeView || "workspace",
    active_scene: state.activeScene || "general",
    target_type: "",
    target_id: 0,
    target_name: "",
  };
  if (state.activeView === "sheetDesigner" && sheetDesigner.report?.id) {
    ctx.target_type = "report";
    ctx.target_id = sheetDesigner.report.id;
    ctx.target_name = sheetDesigner.report.name || "";
  } else if (state.activeView === "screenDesigner" && screenDesigner.dashboard?.id) {
    ctx.target_type = "dashboard";
    ctx.target_id = screenDesigner.dashboard.id;
    ctx.target_name = screenDesigner.dashboard.name || "";
  } else if (state.activeView === "docDesigner" && (docDesigner.currentDoc?.id || docDesigner.doc?.id)) {
    const dObj = docDesigner.currentDoc || docDesigner.doc;
    ctx.target_type = "document";
    ctx.target_id = dObj.id;
    ctx.target_name = dObj.name || "";
  } else if (state.activeView === "webDesigner" && webDesigner?.currentSite?.id) {
    ctx.target_type = "web_site";
    ctx.target_id = webDesigner.currentSite.id;
    ctx.target_name = webDesigner.currentSite.name || "";
    ctx.site_id = webDesigner.currentSite.id;
    ctx.site_code = webDesigner.currentSite.code || "";
  } else if (state.activeView === "preview" && previewUI?.targetId) {
    ctx.target_type = previewUI.mode || "";
    ctx.target_id = previewUI.targetId || 0;
  }
  return ctx;
}

const AI_QUICK_BY_VIEW = {
  sheetDesigner: [
    ["优化当前表单：首行冻结 + 超标数值自动标红预警", "优化当前表单：首行冻结并增加超标标红条件格式"],
    ["新增按区域汇总统计报表", "做一个按区域汇总的销售统计报表"],
    ["Chat2BI：按区域统计金额 TOP3", "按区域统计订单金额排行前3"],
    ["切换到移动 H5 视图", "切换到移动视图"],
  ],
  screenDesigner: [
    ["升级全部图表为 ECharts + 新增桑基流向图", "将全部图表升级为 ECharts 炫酷渐变渲染并新增一个桑基流向图"],
    ["切换为深空赛博大屏主题并开启 30 秒自动刷新", "把当前大屏切换为赛博暗色主题并开启30秒自动刷新"],
    ["生成交通态势监控大屏", "根据城市交通主通道与客流生成一个交通态势监控大屏"],
    ["切换到移动 H5 视图", "切换到移动视图"],
  ],
  docDesigner: [
    ["插入 AI 分析插件 + 防伪水印 + 签字审批栏", "插入 AI 分析插件并追加防伪水印和签字审批栏"],
    ["生成一份医院临床质量分析文档", "生成一份医院临床质量与床位周转分析报告文档"],
    ["Chat2BI：按区域统计金额 TOP3", "按区域统计订单金额排行前3"],
    ["切换到移动 H5 视图", "切换到移动视图"],
  ],
  webDesigner: [
    ["按当前场景一键建站并打包离线 ZIP", "按当前场景一键建站并发布打包离线 zip"],
    ["列出全部已建网站门户", "列出全部已建网站"],
    ["查询 151 种矢量形状目录", "查询矢量形状目录"],
    ["查看平台资产运行概览", "查看平台概览"],
  ],
  workspace: [
    ["新建智慧农业业务场景", "新建智慧农业业务场景"],
    ["一句话生成交通监控大屏", "根据城市交通主通道与客流生成一个交通态势监控大屏"],
    ["一句话生成区域销售汇总报表", "做一个按区域汇总的销售统计报表"],
    ["Chat2BI：按区域统计金额 TOP3", "按区域统计订单金额排行前3"],
    ["切换到移动 H5 视图", "切换到移动视图"],
  ],
};

function _refreshAiQuickOptions(viewName) {
  const sel = document.getElementById("aiFloatQuickSel");
  const list = AI_QUICK_BY_VIEW[viewName] || AI_QUICK_BY_VIEW.workspace;
  if (sel) {
    sel.innerHTML = `<option value="">— 快捷指令 —</option>` + list.map(([lbl, val]) => `<option value="${val}">${lbl}</option>`).join("");
  }
  const feed = document.getElementById("aiFloatFeed");
  if (feed && !feed.querySelector(".ai-msg")) {
    feed.innerHTML = `<div class="ai-empty-chips">${list.slice(0, 3).map(([lbl, val]) => `<button type="button" class="ai-empty-chip" data-ai-chip="${val}">✦ ${lbl}</button>`).join("")}</div>`;
  }
}

function _refreshAiFloatContextBadge() {
  const ctx = _collectAiCopilotContext();
  const scObj = (state.scenes || []).find((s) => s.code === ctx.active_scene);
  const scLabel = scObj?.name || ctx.active_scene;
  const badge = document.getElementById("aiFloatCtxBadge");
  if (badge) {
    if (ctx.target_type && ctx.target_id) {
      const mapCn = { report: "表单", dashboard: "大屏", document: "文档", portal: "门户", web_site: "网站" };
      badge.textContent = `${scLabel} · ${mapCn[ctx.target_type] || ctx.target_type} #${ctx.target_id}`;
      badge.title = `当前场景：${scLabel} (${ctx.active_scene}) | 模板：${ctx.target_name || `#${ctx.target_id}`}`;
    } else {
      badge.textContent = `场景：${scLabel}`;
      badge.title = `当前场景：${scLabel} (${ctx.active_scene}) | 视图：${ctx.active_view}`;
    }
  }
  const genSceneSel = document.getElementById("aiGenScene");
  if (genSceneSel && ctx.active_scene && genSceneSel.querySelector(`option[value="${ctx.active_scene}"]`)) {
    genSceneSel.value = ctx.active_scene;
  }
  _refreshAiQuickOptions(ctx.active_view);
}

function toggleAiFloatWindow(forceOpen = null) {
  const win = document.getElementById("aiFloatWin");
  if (!win) return;
  const shouldOpen = forceOpen === null ? win.hidden : Boolean(forceOpen);
  win.hidden = !shouldOpen;
  if (shouldOpen) {
    _refreshAiFloatContextBadge();
    document.getElementById("aiFloatInput")?.focus();
  }
}

function initAiFloatCopilot() {
  initAiConsole({
    state,
    openAiGenerateModal,
    collectContext: _collectAiCopilotContext,
    refreshContextBadge: _refreshAiFloatContextBadge,
    toggleWindow: toggleAiFloatWindow,
    loadAllMeta,
    switchView,
    syncGlobalActiveScene,
    renderWorkspace: renderWorkspaceTable,
    sheetDesigner,
    screenDesigner,
    docDesigner,
    webDesigner,
  });
  window.addEventListener("report:context-change", () => _refreshAiFloatContextBadge());
}

function openSceneEditorModal(existing = null) {
  const isEdit = Boolean(existing);
  const iconList = ["📁", "⚡", "☀️", "🏙️", "🌿", "🧊", "🏔️", "📊", "🏭", "🛰️", "🔋", "🌐"];
  const curIcon = existing?.icon || "📁";
  openModal(
    isEdit ? `编辑业务场景：${existing.name}` : "新建一级业务场景",
    `
      <div class="prop-grid" style="grid-template-columns:76px 1fr;">
        <label>场景名称</label><input class="ctrl-input" id="scName" value="${existing?.name || ""}" placeholder="如：海上风电集群监控" />
        <label>场景编码</label><input class="ctrl-input mono" id="scCode" value="${existing?.code || `scene_${Date.now().toString(36).slice(-4)}`}" ${isEdit ? "readonly" : ""} placeholder="字母数字下划线" />
        <label>场景图标</label>
        <select class="ctrl-select" id="scIcon">
          ${iconList.map((ic) => `<option value="${ic}" ${ic === curIcon ? "selected" : ""}>${ic}</option>`).join("")}
        </select>
        <label>排序权重</label><input type="number" class="ctrl-input mono" id="scOrder" value="${existing?.sort_order ?? 100}" />
        <label>场景说明</label><input class="ctrl-input" id="scDesc" value="${existing?.description || ""}" placeholder="简述该业务场景涵盖的模板范围" />
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlScSave">${t("act.save")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlScSave").addEventListener("click", async () => {
    const payload = {
      name: document.getElementById("scName").value.trim(),
      code: document.getElementById("scCode").value.trim(),
      icon: document.getElementById("scIcon").value,
      sort_order: Number(document.getElementById("scOrder").value) || 100,
      description: document.getElementById("scDesc").value.trim(),
    };
    if (!payload.name || !payload.code) { showToast("请填写场景名称与编码", "warn"); return; }
    try {
      if (isEdit) {
        await api.updateScene(existing.id, payload);
      } else {
        await api.createScene(payload);
        state.activeScene = payload.code;
        try { localStorage.setItem("report_active_scene", state.activeScene); } catch { /* ignore */ }
      }
      closeModal();
      showToast(t("msg.saved"), "ok");
      await loadAllMeta();
    } catch (err) { showToast(err.message, "danger"); }
  });
}

function openMoveSceneModal(assetType, item) {
  const curSc = item.scene_code || "general";
  openModal(
    `切换模板归属场景：${item.name}`,
    `
      <div class="prop-grid" style="grid-template-columns:86px 1fr;">
        <label>目标场景</label>
        <select class="ctrl-select" id="mvSceneSel">
          ${(state.scenes || []).map((s) => `<option value="${s.code}" ${s.code === curSc ? "selected" : ""}>${s.name} (${s.code})</option>`).join("")}
        </select>
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlMvOk">${t("act.confirm")}</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlMvOk").addEventListener("click", async () => {
    const targetSc = document.getElementById("mvSceneSel").value;
    try {
      await api.moveAssetScene(assetType, item.id, targetSc);
      closeModal();
      showToast("已切换所属业务场景", "ok");
      await loadAllMeta();
    } catch (err) { showToast(err.message, "danger"); }
  });
}

function renderSceneSidebar() {
  const box = document.getElementById("wsSceneList");
  if (!box) return;
  const scenes = state.scenes || [];
  const iconHtmlOf = (s) => renderSceneIconSvg(s);
  const curObj = scenes.find((s) => s.code === state.activeScene);
  const tagEl = document.getElementById("wsCurSceneTag");
  if (tagEl && curObj) tagEl.innerHTML = `${iconHtmlOf(curObj)}<span>${curObj.name}</span>`;

  if (!scenes.length) {
    box.innerHTML = `<div class="empty-cell" style="padding:12px;">—</div>`;
    return;
  }
  box.innerHTML = scenes.map((s) => {
    const active = s.code === state.activeScene;
    const cnt = Number(s.total_count ?? s.counts?.total ?? 0);
    const canDel = s.code !== "general";
    return `
      <div class="ws-scene-item${active ? " active" : ""}" data-scene-code="${s.code}" title="${s.description || s.name}">
        ${iconHtmlOf(s)}
        <span class="ws-scene-name">${s.name}</span>
        <span class="ws-scene-acts">
          <button type="button" class="ws-scene-act-btn" data-sc-edit="${s.code}" title="编辑场景">✎</button>
          ${canDel ? `<button type="button" class="ws-scene-act-btn danger" data-sc-del="${s.code}" title="删除场景">✕</button>` : ""}
        </span>
        <span class="ws-scene-cnt">${cnt}</span>
      </div>`;
  }).join("");

  box.querySelectorAll("[data-scene-code]").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-sc-edit]") || e.target.closest("[data-sc-del]")) return;
      const code = row.dataset.sceneCode;
      if (!code || code === state.activeScene) return;
      state.activeScene = code;
      state.wsCatFilter = "";
      try { localStorage.setItem("report_active_scene", code); } catch { /* ignore */ }
      renderSceneSidebar();
      renderWorkspaceTable();
      _refreshAiFloatContextBadge();
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const code = row.dataset.sceneCode;
      if (!code) return;
      if (code !== state.activeScene) {
        state.activeScene = code;
        state.wsCatFilter = "";
        try { localStorage.setItem("report_active_scene", code); } catch { /* ignore */ }
        renderSceneSidebar();
        renderWorkspaceTable();
        _refreshAiFloatContextBadge();
      }
      document.getElementById("wsSceneCtxMenu")?.remove();
      const hasEdit = Boolean(row.querySelector(`[data-sc-edit="${code}"]`));
      const hasDel = Boolean(row.querySelector(`[data-sc-del="${code}"]`));
      const menu = document.createElement("div");
      menu.id = "wsSceneCtxMenu";
      menu.className = "ctx-menu open";
      const items = [
        { act: "new_rpt", label: "＋ 在此场景新建表单" },
        { act: "new_bi", label: "＋ 在此场景新建大屏" },
        { act: "new_doc", label: "＋ 在此场景新建文档" },
        { sep: true },
        ...(hasEdit ? [{ act: "edit", label: "✎ 重命名 / 编辑场景" }] : []),
        ...(hasDel ? [{ act: "del", label: "✕ 删除自定义场景", danger: true }] : []),
      ];
      menu.innerHTML = items.map((it) => it.sep
        ? '<div class="ctx-sep"></div>'
        : `<button type="button" class="ctx-item ${it.danger ? "danger" : ""}" data-sc-ctx="${it.act}">${it.label}</button>`
      ).join("");
      menu.style.left = `${Math.min(window.innerWidth - 190, e.clientX)}px`;
      menu.style.top = `${Math.min(window.innerHeight - 210, e.clientY)}px`;
      document.body.appendChild(menu);
      const closeMenu = () => { menu.remove(); document.removeEventListener("mousedown", onOut); };
      const onOut = (ev) => { if (!menu.contains(ev.target)) closeMenu(); };
      setTimeout(() => document.addEventListener("mousedown", onOut), 0);
      menu.querySelectorAll("[data-sc-ctx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.scCtx;
          closeMenu();
          if (act === "new_rpt") document.getElementById("btnNewReport")?.click();
          else if (act === "new_bi") document.getElementById("btnNewDashboard")?.click();
          else if (act === "new_doc") document.getElementById("btnNewDocument")?.click();
          else if (act === "edit") box.querySelector(`[data-sc-edit="${code}"]`)?.click();
          else if (act === "del") box.querySelector(`[data-sc-del="${code}"]`)?.click();
        });
      });
    });
  });

  box.querySelectorAll("[data-sc-edit]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const sc = scenes.find((x) => x.code === btn.dataset.scEdit);
      if (sc) openSceneEditorModal(sc);
    });
  });

  box.querySelectorAll("[data-sc-del]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const sc = scenes.find((x) => x.code === btn.dataset.scDel);
      if (!sc) return;
      confirmDanger(
        "删除业务场景",
        `确认删除场景「${sc.name}」？该场景下的所有模板不会丢失，将自动安全迁移回「通用示例」。`,
        async () => {
          await api.deleteScene(sc.id);
          if (state.activeScene === sc.code) {
            state.activeScene = "general";
            try { localStorage.setItem("report_active_scene", "general"); } catch { /* ignore */ }
          }
          showToast("场景已删除，下属模板已迁移回通用示例", "ok");
          await loadAllMeta();
        }
      );
    });
  });
}

function renderWorkspaceTable() {
  const tbody = document.getElementById("wsTableBody");
  const tab = state.wsTab;
  const kw = state.wsFilter.toLowerCase();
  const curSc = state.activeScene || "general";
  const inScene = (arr) => (arr || []).filter((it) => (it.scene_code || "general") === curSc);
  const scReports = inScene(state.reports);
  const scDashboards = inScene(state.dashboards);
  const scDocuments = inScene(state.documents);
  const scPortals = inScene(state.portals);

  // 同步 4 个页签上的当前场景实时模板数量角标
  const tabCounts = {
    reports: scReports.length,
    dashboards: scDashboards.length,
    documents: scDocuments.length,
    portals: scPortals.length,
  };
  document.querySelectorAll("#wsTabGroup [data-ws-tab]").forEach((btn) => {
    const tk = btn.dataset.wsTab;
    let badge = btn.querySelector(".ws-tab-cnt");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "ws-tab-cnt";
      btn.appendChild(badge);
    }
    badge.textContent = `(${tabCounts[tk] ?? 0})`;
  });

  const rawList = tab === "reports" ? scReports : tab === "documents" ? scDocuments : tab === "portals" ? scPortals : scDashboards;

  // 动态同步工作台分类目录筛选下拉
  const catSel = document.getElementById("wsCatFilter");
  if (catSel) {
    const cats = [...new Set(rawList.map((it) => String(it.category || it.layout || "").trim()).filter(Boolean))];
    const curCat = state.wsCatFilter || "";
    const optsHtml = `<option value="">全部分类</option>` + cats.map((c) => `<option value="${c}">${c}</option>`).join("");
    if (catSel.innerHTML !== optsHtml) catSel.innerHTML = optsHtml;
    catSel.value = cats.includes(curCat) ? curCat : "";
    if (!cats.includes(curCat)) state.wsCatFilter = "";
  }
  const activeCat = state.wsCatFilter || "";
  const favOnly = Boolean(state.wsFavOnly);
  const list = rawList.filter((item) => {
    const matchKw = !kw || item.name.toLowerCase().includes(kw) || item.code.toLowerCase().includes(kw);
    const itemCat = String(item.category || item.layout || "").trim();
    const matchCat = !activeCat || itemCat === activeCat;
    const matchFav = !favOnly || Boolean(item.is_favorite);
    return matchKw && matchCat && matchFav;
  });
  const targetTypeOfTab = tab === "reports" ? "report" : tab === "documents" ? "document" : tab === "portals" ? "portal" : "dashboard";

  const bindStarBtns = () => {
    tbody.querySelectorAll("[data-ws-fav]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.wsFav);
        try {
          const res = await api.toggleFavorite(targetTypeOfTab, id);
          showToast(res.is_favorite ? "已收藏置顶" : "已取消收藏", "ok");
          await loadAllMeta();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
  };

  if (tab === "portals") {
    const newRow = `<tr><td colspan="6" style="text-align:right;padding:4px 8px;"><button class="btn btn-xs btn-primary" id="btnNewPortalInline">+ 新建数据门户</button></td></tr>`;
    tbody.innerHTML = newRow + (list.length ? list.map((item) => `
      <tr>
        <td style="font-weight:500;"><button type="button" class="ws-star-btn${item.is_favorite ? " is-fav" : ""}" data-ws-fav="${item.id}" title="${item.is_favorite ? "取消收藏" : "收藏置顶"}">${item.is_favorite ? "★" : "☆"}</button>${item.name}</td>
        <td class="mono">${item.code}</td>
        <td><span class="badge badge-accent">${item.layout === "tabs" ? "标签门户" : "菜单门户"}</span></td>
        <td style="color:var(--text-secondary);">${item.description || `${(item.nav_items || []).length} 个聚合页`}</td>
        <td class="mono" style="color:var(--text-secondary);">${item.updated_at}</td>
        <td>
          <span class="row-actions">
            <button class="btn btn-xs btn-primary" data-pt-act="preview" data-id="${item.id}">打开门户</button>
            <button class="btn btn-xs" data-pt-act="edit" data-id="${item.id}">编排</button>
            <button class="btn btn-xs" data-pt-act="scene" data-id="${item.id}">场景</button>
            <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-pt-act="delete" data-id="${item.id}">${t("act.delete")}</button>
          </span>
        </td>
      </tr>`).join("") : `<tr><td colspan="6" class="empty-cell">${t("msg.noData")}</td></tr>`);
    bindStarBtns();
    document.getElementById("btnNewPortalInline")?.addEventListener("click", () => openPortalEditorModal(null));
    tbody.querySelectorAll("[data-pt-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.id);
        const item = list.find((x) => x.id === id);
        if (btn.dataset.ptAct === "preview") {
          await switchView("preview");
          await previewUI.openPortal(id);
        } else if (btn.dataset.ptAct === "edit") {
          openPortalEditorModal(item);
        } else if (btn.dataset.ptAct === "scene") {
          if (item) openMoveSceneModal("portal", item);
        } else if (btn.dataset.ptAct === "delete") {
          confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: item?.name || `#${id}` }), async () => {
            await api.deletePortal(id);
            showToast(t("msg.deleted"), "ok");
            await loadAllMeta();
          });
        }
      });
    });
    return;
  }
  if (!list.length) { tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${t("msg.noData")}</td></tr>`; return; }

  tbody.innerHTML = list
    .map(
      (item) => `
    <tr>
      <td style="font-weight:500;" title="${item.name}"><button type="button" class="ws-star-btn${item.is_favorite ? " is-fav" : ""}" data-ws-fav="${item.id}" title="${item.is_favorite ? "取消收藏" : "收藏置顶"}">${item.is_favorite ? "★" : "☆"}</button>${item.name}${item.mode === "template" ? ` <span class="badge badge-ok" style="margin-left:4px;">Word母版</span>` : ""}</td>
      <td class="mono">${item.code}</td>
      <td><span class="badge badge-accent">${item.category}</span></td>
      <td style="color:var(--text-secondary);" title="${item.description || ""}">${item.description || "—"}</td>
      <td class="mono" style="color:var(--text-secondary);">${item.updated_at}</td>
      <td>
        <span class="row-actions">
          <button class="btn btn-xs btn-primary" data-act="design" data-id="${item.id}">${t("act.design")}</button>
          <button class="btn btn-xs" data-act="preview" data-id="${item.id}">${t("act.preview")}</button>
          <button class="btn btn-xs" data-act="share" data-id="${item.id}">${t("act.share")}</button>
          <button class="btn btn-xs" data-act="scene" data-id="${item.id}">场景</button>
          <button class="btn btn-xs" data-act="clone" data-id="${item.id}">${t("act.clone")}</button>
          <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-act="delete" data-id="${item.id}">${t("act.delete")}</button>
        </span>
      </td>
    </tr>
  `
    )
    .join("");
  bindStarBtns();

  tbody.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = Number(btn.dataset.id);
      const act = btn.dataset.act;
      const target = list.find((x) => x.id === id);
      if (act === "design") {
        if (tab === "reports") { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(id); }
        else if (tab === "documents") { await switchView("docDesigner"); await docDesigner.init(id); }
        else { await switchView("screenDesigner"); await screenDesigner.populateSelector(id); }
      } else if (act === "preview") {
        await switchView("preview");
        if (tab === "reports") await previewUI.openReport(id);
        else if (tab === "documents") await previewUI.openDocument(id);
        else await previewUI.openDashboard(id);
      } else if (act === "share") {
        openShareModal(tab === "reports" ? "report" : tab === "documents" ? "document" : "dashboard", id);
      } else if (act === "scene") {
        if (target) openMoveSceneModal(tab === "reports" ? "report" : tab === "documents" ? "document" : "dashboard", target);
      } else if (act === "clone") {
        try {
          if (tab === "reports") await api.cloneReport(id);
          else if (tab === "documents") await api.cloneDocument(id);
          else await api.cloneDashboard(id);
          showToast(t("msg.cloned"), "ok");
          await loadAllMeta();
        } catch (err) { showToast(err.message, "danger"); }
      } else if (act === "delete") {
        confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: target ? target.name : `#${id}` }), async () => {
          if (tab === "reports") await api.deleteReport(id);
          else if (tab === "documents") await api.deleteDocument(id);
          else await api.deleteDashboard(id);
          showToast(t("msg.deleted"), "ok");
          await loadAllMeta();
        });
      }
    });
  });
}

// ======================== 视图切换、主题与语言 ========================

async function switchView(viewName) {
  if (viewName !== "preview") previewUI.stopTimers();
  if (viewName !== "dataCenter" && dataCenterUI?._tsdbState?.timerId) {
    clearInterval(dataCenterUI._tsdbState.timerId);
    dataCenterUI._tsdbState.timerId = null;
    dataCenterUI._tsdbState.autoRefresh = false;
  }
  if (viewName !== "screenDesigner") {
    screenDesigner?.disposeTestRuntime?.();
    if (screenDesigner?._carouselTimer) {
      clearInterval(screenDesigner._carouselTimer);
      screenDesigner._carouselTimer = null;
      document.getElementById("btnBiCarouselToggle")?.classList.remove("btn-active");
    }
    if (Array.isArray(screenDesigner?._refreshTimers)) {
      screenDesigner._refreshTimers.forEach((tm) => clearInterval(tm));
      screenDesigner._refreshTimers = [];
    }
  }
  if (viewName !== "webDesigner") {
    if (webDesigner?._previewTimer) {
      clearTimeout(webDesigner._previewTimer);
      webDesigner._previewTimer = null;
    }
    const wf = document.getElementById("webPreviewFrame");
    if (wf && wf.src && wf.src !== "about:blank") {
      wf.src = "about:blank";
    }
  }
  if (viewName !== "sheetDesigner") sheetDesigner?._closePythonFormulaWin?.();
  if (viewName !== "docDesigner") docDesigner?._closeFloatingOverlays?.();
  dismissDraftRecoveryBanners();
  document.getElementById("wlibFloatTip")?.classList.remove("show");
  state.activeView = viewName;
  document.querySelectorAll("#mainNav .nav").forEach((b) => {
    const isAct = b.dataset.view === viewName;
    b.classList.toggle("active", isAct);
    if (isAct) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  document.querySelectorAll(".view-panel").forEach((p) => p.classList.toggle("active", p.id === `view-${viewName}`));

  if (viewName === "sheetDesigner") {
    sheetDesigner.init();
    if (!sheetDesigner.report) await sheetDesigner.populateSelector();
    else {
      sheetDesigner.renderDatasetTree();
      sheetDesigner.renderSceneTemplateTree();
      await sheetDesigner.syncActiveSceneReport?.(state.activeScene);
    }
  } else if (viewName === "screenDesigner") {
    screenDesigner.init();
    if (!screenDesigner.dashboard) await screenDesigner.populateSelector();
    else {
      screenDesigner.renderAll();
      screenDesigner.renderSceneTemplateTree();
      await screenDesigner.syncActiveSceneDashboard?.(state.activeScene);
    }
  } else if (viewName === "helpManual") {
    const iframe = document.getElementById("helpManualIframe");
    if (iframe && (!iframe.src || iframe.src === "about:blank")) {
      iframe.src = `/help?embed=1&t=${Date.now()}`;
    }
  } else if (viewName === "docDesigner") {
    await docDesigner.init();
  } else if (viewName === "webDesigner") {
    if (!state.dashboards.length && !state.reports.length) await loadAllMeta();
    await webDesigner.init(null, state.activeScene);
  } else if (viewName === "dataCenter") {
    dataCenterUI.init();
    dataCenterUI.render();
  } else if (viewName === "ops") {
    await opsUI.refresh();
  } else if (viewName === "preview") {
    if (!previewUI.mode && state.reports.length) await previewUI.openReport(state.reports[0].id);
  }
  _refreshAiFloatContextBadge();
}

const DARK_THEMES = new Set([
  "precision-dark", "ocean-slate", "nord-dark", "industrial-amber",
  "glassmorphism", "sci-fi-cyan", "sci-fi-purple", "sci-fi-matrix",
]);

function applyTheme(theme) {
  const safeTheme = theme || "minimalist-light";
  document.documentElement.setAttribute("data-theme", safeTheme);
  document.documentElement.setAttribute("data-color-scheme", DARK_THEMES.has(safeTheme) ? "dark" : "light");
  localStorage.setItem("report_theme", safeTheme);
  if (state.activeView === "screenDesigner" && screenDesigner.dashboard) screenDesigner.renderCanvas();
  if (state.activeView === "preview") previewUI.rerender();
  window.dispatchEvent(new CustomEvent("report:theme-changed", { detail: { theme: safeTheme } }));
}

function initScadaShellControls() {
  // 1. 全屏切换按钮
  const fsBtn = document.getElementById("btnFullscreenToggle");
  if (fsBtn) {
    fsBtn.addEventListener("click", () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });
    document.addEventListener("fullscreenchange", () => {
      fsBtn.classList.toggle("is-active", Boolean(document.fullscreenElement));
    });
  }

  // 2. 顶栏紧凑语言/14套主题聚合弹出面板
  const prefsBtn = document.getElementById("btnPrefsToggle");
  const pop = document.getElementById("uiPrefsPopover");
  const langCodeEl = document.getElementById("prefsLangCode");
  const syncLangBadge = (lang) => {
    if (langCodeEl) langCodeEl.textContent = lang === "en-US" ? "EN" : lang === "ru-RU" ? "RU" : "中文";
    document.querySelectorAll("#prefsLangSeg [data-lang]").forEach((b) => {
      b.classList.toggle("active", b.dataset.lang === lang);
    });
  };
  syncLangBadge(getLang());

  const closePop = () => {
    if (!pop) return;
    pop.hidden = true;
    prefsBtn?.setAttribute("aria-expanded", "false");
  };
  prefsBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!pop) return;
    const willOpen = pop.hidden;
    pop.hidden = !willOpen;
    prefsBtn.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      const r = prefsBtn.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom + 6)}px`;
      pop.style.right = `${Math.max(10, Math.round(window.innerWidth - r.right))}px`;
    }
  });
  document.addEventListener("mousedown", (e) => {
    if (pop && !pop.hidden && !pop.contains(e.target) && !prefsBtn?.contains(e.target)) closePop();
  });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });

  document.getElementById("prefsLangSeg")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-lang]");
    if (!btn) return;
    setLang(btn.dataset.lang);
    syncLangBadge(btn.dataset.lang);
    rerenderActiveForLang();
  });

  // 2.5 全局顶部主导航条显示 / 隐藏（记住偏好，专注编辑时释放垂直空间）
  const TOPBAR_H_KEY = "report_topbar_hidden";
  const applyTopbarHidden = (hide) => {
    document.body.classList.toggle("topbar-hidden", Boolean(hide));
    localStorage.setItem(TOPBAR_H_KEY, hide ? "1" : "0");
  };
  applyTopbarHidden(localStorage.getItem(TOPBAR_H_KEY) === "1");
  document.getElementById("btnTopbarHide")?.addEventListener("click", () => applyTopbarHidden(true));
  document.getElementById("btnTopbarRestore")?.addEventListener("click", () => applyTopbarHidden(false));

  // 3. SCADA 同款左栏全模式控制（内嵌固定 / 悬浮滑出 / 隐藏 / 显示 + 8px 拖拽手柄）
  const shell = document.getElementById("workbenchShell");
  const resizer = document.getElementById("sidebarResizer");
  const sidebar = document.getElementById("workbenchSidebar");
  const edgeTrigger = document.getElementById("sidebarEdgeTrigger");
  const modeSeg = document.getElementById("sidebarModeSeg");
  const hideBtn = document.getElementById("btnSidebarHide");
  const topToggleBtn = document.getElementById("btnTopbarSidebarToggle");

  if (shell && sidebar) {
    const W_KEY = "report_sidebar_w";
    const H_KEY = "report_sidebar_hidden";
    const M_KEY = "report_sidebar_mode";
    let lastW = Number(localStorage.getItem(W_KEY)) || 186;
    let mode = localStorage.getItem(M_KEY) === "floating" ? "floating" : "docked";
    let hidden = localStorage.getItem(H_KEY) === "1";
    let floatOpen = false;
    let closeTimer = null;

    const applyState = () => {
      shell.style.setProperty("--workbench-sidebar-width", `${Math.max(148, Math.min(340, lastW))}px`);
      shell.classList.toggle("sidebar-floating", mode === "floating");
      shell.classList.toggle("sidebar-docked", mode === "docked");
      shell.classList.toggle("layout-first-hidden", mode === "docked" && hidden);
      sidebar.classList.toggle("is-open", mode === "floating" && floatOpen && !hidden);

      modeSeg?.querySelectorAll("[data-sb-mode]").forEach((b) => {
        const act = b.dataset.sbMode === mode;
        b.classList.toggle("active", act);
        b.classList.toggle("is-active", act);
      });
      const lang = document.documentElement.lang || "zh-CN";
      const rptSbTxt = lang === "en-US"
        ? { floating: "Float", docked: "Dock", hide: "Hide sidebar", show: "Show sidebar" }
        : (lang === "ru-RU"
          ? { floating: "Поверх", docked: "Встр.", hide: "Скрыть панель", show: "Показать панель" }
          : { floating: "悬浮", docked: "内嵌", hide: "隐藏左栏", show: "展开左栏" });
      const fl = modeSeg?.querySelector('[data-rpt-sb-lbl="floating"]');
      const dl = modeSeg?.querySelector('[data-rpt-sb-lbl="docked"]');
      if (fl) fl.textContent = rptSbTxt.floating;
      if (dl) dl.textContent = rptSbTxt.docked;
      if (hideBtn) { hideBtn.title = rptSbTxt.hide; hideBtn.setAttribute("aria-label", rptSbTxt.hide); }
      if (resizer) {
        resizer.setAttribute("aria-expanded", String(!hidden));
        resizer.textContent = hidden ? "›" : "‹";
      }
      const isVisible = mode === "docked" ? !hidden : floatOpen && !hidden;
      topToggleBtn?.classList.toggle("is-active", isVisible);
      if (topToggleBtn) topToggleBtn.title = isVisible ? rptSbTxt.hide : rptSbTxt.show;

      localStorage.setItem(W_KEY, String(lastW));
      localStorage.setItem(M_KEY, mode);
      localStorage.setItem(H_KEY, hidden ? "1" : "0");

      if (state.activeView === "screenDesigner" && screenDesigner.dashboard && screenDesigner.zoomMode === "fit") {
        requestAnimationFrame(() => screenDesigner.applyCanvasScale({ recalcFit: true }));
      }
    };
    applyState();
    if (typeof MutationObserver === "function") {
      new MutationObserver(() => applyState()).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    }

    // 切换悬浮 / 内嵌模式
    modeSeg?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sb-mode]");
      if (!btn) return;
      mode = btn.dataset.sbMode;
      hidden = false;
      floatOpen = mode === "floating";
      applyState();
    });

    // 左栏内隐藏按钮
    hideBtn?.addEventListener("click", () => {
      if (mode === "floating") floatOpen = false;
      else hidden = true;
      applyState();
    });

    // 顶栏极简显隐切换按钮（任何模式下均可一键显示或隐藏）
    topToggleBtn?.addEventListener("click", () => {
      if (mode === "floating") {
        hidden = false;
        floatOpen = !floatOpen;
      } else {
        hidden = !hidden;
      }
      applyState();
    });

    // 左边缘 14px 触发条：悬浮模式下悬停平滑滑出，隐藏模式下点击一键显示
    const scheduleFloatClose = () => {
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (mode === "floating" && floatOpen) {
          floatOpen = false;
          applyState();
        }
      }, 220);
    };
    const cancelFloatClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };

    edgeTrigger?.addEventListener("mouseenter", () => {
      if (mode === "floating") {
        cancelFloatClose();
        hidden = false;
        floatOpen = true;
        applyState();
      }
    });
    edgeTrigger?.addEventListener("click", () => {
      if (mode === "floating") {
        hidden = false;
        floatOpen = true;
      } else {
        hidden = false;
      }
      applyState();
    });
    sidebar.addEventListener("mouseenter", cancelFloatClose);
    sidebar.addEventListener("mouseleave", () => {
      if (mode === "floating") scheduleFloatClose();
    });

    // 内嵌模式 8px 手柄拖拽调宽 / 单击折叠展开
    if (resizer) {
      let dragStart = null;
      let moved = false;
      resizer.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || mode !== "docked") return;
        dragStart = { x: e.clientX, w: hidden ? 0 : sidebar.getBoundingClientRect().width };
        moved = false;
        resizer.classList.add("is-dragging");
        document.body.classList.add("layout-resizing");
        resizer.setPointerCapture?.(e.pointerId);
        e.preventDefault();
      });
      resizer.addEventListener("pointermove", (e) => {
        if (!dragStart) return;
        const dx = e.clientX - dragStart.x;
        if (Math.abs(dx) > 3) moved = true;
        const nextW = dragStart.w + dx;
        if (nextW < 40) hidden = true;
        else { hidden = false; lastW = Math.max(148, Math.min(340, Math.round(nextW))); }
        applyState();
      });
      const finishDrag = () => {
        if (!dragStart) return;
        dragStart = null;
        resizer.classList.remove("is-dragging");
        document.body.classList.remove("layout-resizing");
        if (!moved) hidden = !hidden;
        applyState();
      };
      resizer.addEventListener("pointerup", finishDrag);
      resizer.addEventListener("pointercancel", finishDrag);
    }
  }
}

/**
 * V5.4 编辑器通用左右栏显隐/拖拽调宽 + 鼠标滚轮缩放与页面漫游（Pan）统一控制器
 * 自动赋能：报表设计器 (#rptDesignerShell)、文档设计器 (#docDesignerShell)、大屏 (#screenDesignerShell)
 */
function initDesignerPanelsAndViewport() {
  const configs = [
    {
      key: "rpt",
      shellId: "rptDesignerShell",
      chkLeftId: "chkRptToggleLeft",
      chkRightId: "chkRptToggleRight",
      viewportId: "rptGridViewport",
      getZoom: () => sheetDesigner.zoom || 1,
      setZoom: (z) => {
        sheetDesigner.zoom = z;
        const sel = document.getElementById("selRptZoom");
        if (sel) {
          let opt = [...sel.options].find((o) => Math.abs(Number(o.value) - z) < 0.01);
          if (!opt) {
            opt = document.createElement("option");
            opt.value = String(z);
            opt.textContent = `${Math.round(z * 100)}%`;
            sel.appendChild(opt);
          }
          sel.value = opt.value;
        }
        sheetDesigner.renderGrid();
      },
    },
    {
      key: "doc",
      shellId: "docDesignerShell",
      chkLeftId: "chkDocToggleLeft",
      chkRightId: "",
      viewportId: "docStageViewport",
      getZoom: () => docDesigner.zoom || 1,
      setZoom: (z) => {
        docDesigner.zoom = z;
        const sel = document.getElementById("docZoomSel");
        if (sel) {
          let opt = [...sel.options].find((o) => Math.abs(Number(o.value) - z) < 0.01);
          if (!opt) {
            opt = document.createElement("option");
            opt.value = String(z);
            opt.textContent = `${Math.round(z * 100)}%`;
            sel.appendChild(opt);
          }
          sel.value = opt.value;
        }
        const pStage = document.querySelector("#docStageViewport .doc-pages-stage") || document.querySelector("#docStageViewport .doc-paper");
        if (pStage) {
          pStage.style.transform = z === 1 ? "" : `scale(${z})`;
          pStage.style.transformOrigin = "top center";
        }
        docDesigner._updateStatusBar?.();
        docDesigner._renderRuler?.();
      },
    },
    {
      key: "bi",
      shellId: "screenDesignerShell",
      chkLeftId: "",
      chkRightId: "",
      viewportId: "biStageWrap",
      ownWheel: true,
      getZoom: () => Number(screenDesigner.zoom || 1),
      setZoom: (z) => {
        screenDesigner.setZoom(z, { mode: "custom", resetScroll: false });
      },
    },
  ];

  configs.forEach((cfg) => {
    const shell = document.getElementById(cfg.shellId);
    if (!shell || shell.classList.contains("has-ds-resizers")) return;
    const cols = [...shell.children].filter((el) => el.classList.contains("panel"));
    if (cols.length !== 2 && cols.length !== 3) return;
    const leftCol = cols[0];
    const centerCol = cols[1];
    const rightCol = cols.length === 3 ? cols[2] : null;
    leftCol.classList.add("ds-left-col");
    centerCol.classList.add("ds-center-col");
    if (rightCol) rightCol.classList.add("ds-right-col");
    else shell.classList.add("no-right-col");
    shell.classList.add("has-ds-resizers");

    // 注入左右 6px 拖拽调宽分隔条（隐藏时自动切换为边缘展开把手）
    const makeResizer = (side) => {
      const r = document.createElement("div");
      r.className = `ds-col-resizer is-${side}-resizer`;
      r.title = side === "left" ? "拖拽调节左栏宽度（双击恢复默认）" : "拖拽调节右栏宽度（双击恢复默认）";
      r.innerHTML = `<button type="button" class="ds-edge-btn" title="显示${side === "left" ? "左栏" : "右栏"}">${side === "left" ? "›" : "‹"}</button>`;
      return r;
    };
    const leftRes = makeResizer("left");
    shell.insertBefore(leftRes, centerCol);
    const rightRes = rightCol ? makeResizer("right") : null;
    if (rightRes && rightCol) shell.insertBefore(rightRes, rightCol);

    // 在左栏与右栏 panel-head 自动附加极简收起按钮
    const addCollapseBtn = (panel, side, onToggle) => {
      const head = panel.querySelector(":scope > .panel-head");
      if (!head) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ds-panel-collapse-btn";
      btn.title = side === "left" ? "隐藏左栏" : "隐藏右栏";
      btn.textContent = side === "left" ? "‹" : "›";
      btn.addEventListener("click", (e) => { e.stopPropagation(); onToggle(true); });
      if (side === "left") head.appendChild(btn);
      else head.insertBefore(btn, head.firstChild);
    };

    const LW_KEY = `report_${cfg.key}_lw`;
    const RW_KEY = `report_${cfg.key}_rw`;
    const LH_KEY = `report_${cfg.key}_lh`;
    const RH_KEY = `report_${cfg.key}_rh`;
    let leftW = Number(localStorage.getItem(LW_KEY)) || 276;
    let rightW = Number(localStorage.getItem(RW_KEY)) || 272;
    let hideL = localStorage.getItem(LH_KEY) === "1";
    let hideR = rightCol ? localStorage.getItem(RH_KEY) === "1" : true;

    const applyPanels = () => {
      shell.style.setProperty("--ds-left-w", `${Math.max(248, Math.min(440, leftW))}px`);
      shell.style.setProperty("--ds-right-w", `${Math.max(180, Math.min(460, rightW))}px`);
      shell.classList.toggle("hide-left", hideL);
      if (rightCol) shell.classList.toggle("hide-right", hideR);
      const cL = cfg.chkLeftId ? document.getElementById(cfg.chkLeftId) : null;
      const cR = cfg.chkRightId ? document.getElementById(cfg.chkRightId) : null;
      if (cL) cL.checked = !hideL;
      if (cR) cR.checked = !hideR;
      localStorage.setItem(LW_KEY, String(leftW));
      localStorage.setItem(RW_KEY, String(rightW));
      localStorage.setItem(LH_KEY, hideL ? "1" : "0");
      if (rightCol) localStorage.setItem(RH_KEY, hideR ? "1" : "0");
    };
    applyPanels();

    addCollapseBtn(leftCol, "left", (h) => { hideL = h; applyPanels(); });
    if (rightCol) addCollapseBtn(rightCol, "right", (h) => { hideR = h; applyPanels(); });
    leftRes.querySelector(".ds-edge-btn")?.addEventListener("click", (e) => { e.stopPropagation(); hideL = false; applyPanels(); });
    rightRes?.querySelector(".ds-edge-btn")?.addEventListener("click", (e) => { e.stopPropagation(); hideR = false; applyPanels(); });

    // 与 Ribbon 视图页签复选框双向同步
    if (cfg.chkLeftId) {
      document.getElementById(cfg.chkLeftId)?.addEventListener("change", (e) => { hideL = !e.target.checked; applyPanels(); });
    }
    if (cfg.chkRightId && rightCol) {
      document.getElementById(cfg.chkRightId)?.addEventListener("change", (e) => { hideR = !e.target.checked; applyPanels(); });
    }

    // 左右拖拽手柄调宽（拖到极窄自动收起，双击还原默认宽度）
    const bindResizeDrag = (resEl, side) => {
      resEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        if (side === "left") { leftW = 276; hideL = false; }
        else { rightW = 272; hideR = false; }
        applyPanels();
      });
      resEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest(".ds-edge-btn")) return;
        if ((side === "left" && hideL) || (side === "right" && hideR)) {
          if (side === "left") hideL = false; else hideR = false;
          applyPanels();
          return;
        }
        e.preventDefault();
        const startX = e.clientX;
        const origW = side === "left" ? leftW : rightW;
        resEl.classList.add("is-dragging");
        document.body.classList.add("layout-resizing");
        resEl.setPointerCapture?.(e.pointerId);

        const onMove = (mv) => {
          const dx = mv.clientX - startX;
          const next = side === "left" ? origW + dx : origW - dx;
          if (next < 72) {
            if (side === "left") hideL = true; else hideR = true;
          } else {
            if (side === "left") { hideL = false; leftW = Math.max(156, Math.min(440, Math.round(next))); }
            else { hideR = false; rightW = Math.max(180, Math.min(460, Math.round(next))); }
          }
          applyPanels();
        };
        const onUp = () => {
          resEl.classList.remove("is-dragging");
          document.body.classList.remove("layout-resizing");
          resEl.removeEventListener("pointermove", onMove);
          resEl.removeEventListener("pointerup", onUp);
          resEl.removeEventListener("pointercancel", onUp);
        };
        resEl.addEventListener("pointermove", onMove);
        resEl.addEventListener("pointerup", onUp);
        resEl.addEventListener("pointercancel", onUp);
      });
    };
    bindResizeDrag(leftRes, "left");
    if (rightRes) bindResizeDrag(rightRes, "right");

    // 2. 视口鼠标滚轮缩放 + 页面漫游（中键拖拽 / Space+左键拖拽 / 漫游模式左键拖拽+直接滚轮缩放）
    const vp = document.getElementById(cfg.viewportId);
    if (!vp) return;
    let panMode = false;
    let spaceHeld = false;
    let panDrag = null;

    const hud = document.createElement("div");
    hud.className = "stage-nav-hud no-print";
    hud.innerHTML = `
      <button type="button" class="hud-btn" data-hud="pan" title="页面漫游模式（开启后左键拖拽平移、滚轮缩放；平时亦可按鼠标中键或空格拖拽）">✋</button>
      <button type="button" class="hud-btn" data-hud="out" title="缩小 (Ctrl+滚轮)">−</button>
      <span class="hud-zoom-val mono" data-hud="reset" title="点击恢复 100%">100%</span>
      <button type="button" class="hud-btn" data-hud="in" title="放大 (Ctrl+滚轮)">+</button>
    `;
    centerCol.appendChild(hud);

    const zoomLbl = hud.querySelector('[data-hud="reset"]');
    const panBtn = hud.querySelector('[data-hud="pan"]');
    if (cfg.key === "bi") {
      screenDesigner._onZoomHudSync = (z) => {
        if (zoomLbl) zoomLbl.textContent = `${Math.round((Number(z) || 1) * 100)}%`;
      };
    }
    const applyZoomClamped = (nextZ) => {
      const minZ = cfg.key === "bi" ? 0.25 : 0.4;
      const maxZ = cfg.key === "bi" ? 2.5 : 2.2;
      const clamped = Math.max(minZ, Math.min(maxZ, Math.round(nextZ * 20) / 20));
      cfg.setZoom(clamped);
      if (zoomLbl) zoomLbl.textContent = `${Math.round(clamped * 100)}%`;
    };
    const syncPanCursor = () => {
      vp.classList.toggle("is-pan-mode", panMode || spaceHeld);
      panBtn?.classList.toggle("active", panMode);
    };

    hud.addEventListener("click", (e) => {
      const act = e.target.closest("[data-hud]")?.dataset.hud;
      if (!act) return;
      if (act === "pan") { panMode = !panMode; syncPanCursor(); }
      else if (act === "in") applyZoomClamped(cfg.getZoom() + 0.1);
      else if (act === "out") applyZoomClamped(cfg.getZoom() - 0.1);
      else if (act === "reset") applyZoomClamped(1);
    });

    // 滚轮缩放：按住 Ctrl（或漫游模式开启时直接滚轮）执行平滑缩放；大屏由 screenDesigner 独立处理光标锚定缩放
    vp.addEventListener("wheel", (e) => {
      if (cfg.ownWheel) return;
      if (!e.ctrlKey && !e.metaKey && !panMode) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.1 : -0.1;
      applyZoomClamped(cfg.getZoom() + step);
    }, { passive: false });

    // 页面漫游拖拽（鼠标中键 / 漫游模式左键 / 空格+左键）
    vp.addEventListener("mousedown", (e) => {
      if (e.target.closest(".bi-minimap, .bi-ruler-h, .bi-ruler-v, .bi-ruler-corner")) return;
      const wantPan = e.button === 1 || (e.button === 0 && (panMode || spaceHeld));
      if (!wantPan) return;
      e.preventDefault();
      e.stopPropagation();
      panDrag = { x: e.clientX, y: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop };
      vp.classList.add("is-panning");
    }, true);
    window.addEventListener("mousemove", (e) => {
      if (!panDrag) return;
      vp.scrollLeft = panDrag.sl - (e.clientX - panDrag.x);
      vp.scrollTop = panDrag.st - (e.clientY - panDrag.y);
    });
    window.addEventListener("mouseup", () => {
      if (!panDrag) return;
      panDrag = null;
      vp.classList.remove("is-panning");
    });

    // 空格键按住临时进入漫游（避开输入框与可编辑文本区）
    window.addEventListener("keydown", (e) => {
      if (e.code !== "Space" || e.repeat) return;
      const tEl = e.target;
      if (tEl && (tEl.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(tEl.tagName))) return;
      const viewSec = shell.closest(".view-panel");
      if (!viewSec?.classList.contains("active")) return;
      spaceHeld = true;
      syncPanCursor();
    });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space" && spaceHeld) {
        spaceHeld = false;
        syncPanCursor();
      }
    });
  });
}

function rerenderActiveForLang() {
  renderWorkspaceTable();
  if (state.activeView === "sheetDesigner" && sheetDesigner.report) sheetDesigner.renderAll();
  if (state.activeView === "screenDesigner" && screenDesigner.dashboard) screenDesigner.renderAll({ forcePalette: true });
  if (state.activeView === "docDesigner" && docDesigner.config) docDesigner.renderAll();
  if (state.activeView === "dataCenter") dataCenterUI.render();
  if (state.activeView === "ops") opsUI.render();
  if (state.activeView === "preview") previewUI.rerender();
}

async function openShareView(info) {
  document.body.classList.add("share-mode");
  await switchView("preview");
  if (info.target_type === "report") await previewUI.openReport(info.target_id, null, {}, info.watermark_text || "");
  else if (info.target_type === "document") await previewUI.openDocument(info.target_id, null, info.watermark_text || "");
  else await previewUI.openDashboard(info.target_id, null, info.watermark_text || "");
}

// ======================== 启动初始化 ========================

async function bootstrap() {
  // 优先读取来自 config.py（及启动命令行 --workspace / --scene 覆盖）的运行时配置，并支持 URL 参数 ?workspace=...&scene=... 覆盖
  try {
    const rtCfg = await api.getRuntimeConfig();
    if (rtCfg?.workspace) {
      state.workspaceConfig = { ...state.workspaceConfig, ...rtCfg.workspace };
      if (rtCfg.workspace.name) document.title = rtCfg.workspace.name;
      if (rtCfg.workspace.default_tab) state.wsTab = rtCfg.workspace.default_tab;
      if (rtCfg.workspace.default_view) state.activeView = rtCfg.workspace.default_view;
    }
    if (rtCfg?.scene?.default_code) {
      state.defaultScene = rtCfg.scene.default_code;
    }
  } catch { /* fallback to built-in defaults */ }
  const initQs = new URLSearchParams(window.location.search);
  const urlScene = (initQs.get("scene") || "").trim();
  const urlView = (initQs.get("view") || "").trim();
  const urlTab = (initQs.get("tab") || "").trim();
  const urlWs = (initQs.get("workspace") || "").trim();
  if (urlWs) state.workspaceConfig.code = urlWs;
  if (urlScene) {
    state.activeScene = urlScene;
    try { localStorage.setItem("report_active_scene", urlScene); } catch { /* ignore */ }
  } else if (!state.activeScene) {
    state.activeScene = state.defaultScene || "general";
  }
  if (urlTab && ["reports", "dashboards", "documents", "portals"].includes(urlTab)) {
    state.wsTab = urlTab;
  }
  if (urlView) {
    state.activeView = urlView;
  }
  document.querySelectorAll("#wsTabGroup .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.wsTab === state.wsTab);
  });

  const savedTheme = localStorage.getItem("report_theme") || "minimalist-light";
  const themeSel = document.getElementById("themeSelect");
  if (themeSel) {
    themeSel.value = savedTheme;
    themeSel.addEventListener("change", (e) => applyTheme(e.target.value));
  }
  applyTheme(savedTheme);

  document.documentElement.lang = getLang();
  applyI18nDOM();
  initScadaShellControls();
  initDesignerPanelsAndViewport();

  document.getElementById("mainNav").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-view]");
    if (btn) switchView(btn.dataset.view);
  });

  document.getElementById("wsTabGroup").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ws-tab]");
    if (!btn) return;
    state.wsTab = btn.dataset.wsTab;
    document.querySelectorAll("#wsTabGroup .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderWorkspaceTable();
  });

  document.getElementById("wsSearch").addEventListener("input", (e) => { state.wsFilter = e.target.value.trim(); renderWorkspaceTable(); });
  document.getElementById("wsCatFilter")?.addEventListener("change", (e) => { state.wsCatFilter = e.target.value; renderWorkspaceTable(); });
  document.getElementById("btnWsFavOnly")?.addEventListener("click", (e) => {
    state.wsFavOnly = !state.wsFavOnly;
    e.currentTarget.classList.toggle("btn-active", state.wsFavOnly);
    renderWorkspaceTable();
  });
  document.querySelectorAll("[data-ws-menu]").forEach((wrap) => {
    const trig = wrap.querySelector("[data-ws-menu-trigger]");
    trig?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains("open");
      document.querySelectorAll("[data-ws-menu].open").forEach((w) => w.classList.remove("open"));
      if (willOpen) wrap.classList.add("open");
    });
    wrap.querySelector(".ws-menu-pop")?.addEventListener("click", () => wrap.classList.remove("open"));
  });
  document.addEventListener("click", () => {
    document.querySelectorAll("[data-ws-menu].open").forEach((w) => w.classList.remove("open"));
  });
  document.getElementById("btnWsExportPkg")?.addEventListener("click", () => {
    openModal(
      "打包跨环境迁移包 (.rpkg.zip)",
      `<div class="prop-grid" style="grid-template-columns:110px 1fr;">
        <label>打包范围</label>
        <select class="ctrl-select" id="pkgScopeSel">
          <option value="all">全部模板 + 数据源/API配置 + 数据集 + 字典 + 地图</option>
          <option value="tab">仅当前页签模板 + 依赖数据源/数据集 + API配置</option>
        </select>
        <label>附带内容</label>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-size:12px;">
          <label><input type="checkbox" id="pkgIncSrc" checked /> 数据源(数据库/API)</label>
          <label><input type="checkbox" id="pkgIncApi" checked /> AI与系统API配置</label>
          <label><input type="checkbox" id="pkgIncDs" checked /> 数据集</label>
          <label><input type="checkbox" id="pkgIncDict" checked /> 字典</label>
          <label><input type="checkbox" id="pkgIncGeo" checked /> 地图</label>
          <label><input type="checkbox" id="pkgIncFont" /> 字体</label>
        </div>
        <label>密钥与密码</label>
        <select class="ctrl-select" id="pkgSecretModeSel">
          <option value="full" selected>保留完整数据库密码与 API Key（仅本地迁移）</option>
          <option value="masked">自动脱敏占位（导入后手动重填）</option>
        </select>
      </div>`,
      `<button class="btn" id="mdlPkgCancel">取消</button>
       <button class="btn btn-primary" id="mdlPkgConfirm">导出 .rpkg.zip</button>`
    );
    document.getElementById("mdlPkgCancel")?.addEventListener("click", closeModal);
    document.getElementById("mdlPkgConfirm")?.addEventListener("click", async () => {
      try {
        const scope = document.getElementById("pkgScopeSel")?.value || "all";
        let items = [];
        if (scope === "tab") {
          const tt = state.wsTab === "reports" ? "report" : state.wsTab === "documents" ? "document" : state.wsTab === "portals" ? "portal" : "dashboard";
          const arr = state.wsTab === "reports" ? state.reports : state.wsTab === "documents" ? state.documents : state.wsTab === "portals" ? (state.portals || []) : state.dashboards;
          items = arr.map((x) => ({ type: tt, id: x.id }));
        }
        await api.exportPackage({
          items,
          include_datasources: !!document.getElementById("pkgIncSrc")?.checked,
          include_api_configs: !!document.getElementById("pkgIncApi")?.checked,
          include_secrets: (document.getElementById("pkgSecretModeSel")?.value || "full") === "full",
          include_datasets: !!document.getElementById("pkgIncDs")?.checked,
          include_dictionaries: !!document.getElementById("pkgIncDict")?.checked,
          include_geomaps: !!document.getElementById("pkgIncGeo")?.checked,
          include_fonts: !!document.getElementById("pkgIncFont")?.checked,
        });
        closeModal();
        showToast("已导出 .rpkg.zip 迁移包（含数据源与 API 配置）", "ok");
      } catch (err) { showToast(err.message, "danger"); }
    });
  });
  document.getElementById("btnWsImportPkg")?.addEventListener("click", () => {
    const inp = document.getElementById("wsImportPkgInput");
    if (inp) { inp.value = ""; inp.click(); }
  });
  document.getElementById("wsImportPkgInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let inspectInfo = null;
    try {
      inspectInfo = await api.inspectPackage(file);
    } catch (err) {
      showToast(err.message || "迁移包预检失败", "danger");
      return;
    }
    const c = inspectInfo.counts || {};
    const dsOpts = [`<option value="">自动按包内数据源精确还原（缺省用 SQLite）</option>`]
      .concat((state.datasources || []).map((s) => `<option value="${s.id}">强制映射至：${s.name} (${s.type})</option>`))
      .join("");
    openModal(
      "导入跨环境迁移包 (.rpkg.zip)",
      `<div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
        <div>文件：<b>${file.name}</b> <span class="mono" style="color:var(--text-secondary);">(${inspectInfo.exported_at || ""})</span></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="badge badge-ok">数据源 ${c.datasources || 0}</span>
          <span class="badge badge-ok">API配置 ${c.api_configs || 0}</span>
          <span class="badge ${inspectInfo.includes_secrets ? "badge-warn" : ""}">${inspectInfo.includes_secrets ? "含完整密钥" : "密钥已脱敏"}</span>
          <span class="badge badge-accent">表单 ${c.reports || 0}</span>
          <span class="badge badge-accent">大屏 ${c.dashboards || 0}</span>
          <span class="badge badge-accent">文档 ${c.documents || 0}</span>
          <span class="badge badge-accent">门户 ${c.portals || 0}</span>
          <span class="badge">数据集 ${c.datasets || 0}</span>
          <span class="badge">字典 ${c.dictionaries || 0}</span>
          <span class="badge">地图 ${c.geo_maps || 0}</span>
          <span class="badge">字体 ${c.fonts || 0}</span>
        </div>
        <div class="prop-grid" style="grid-template-columns:104px 1fr;">
          <label>导入配置项</label>
          <div style="display:flex;gap:12px;align-items:center;">
            <label><input type="checkbox" id="pkgImpSrc" checked /> 还原数据源(数据库/API)</label>
            <label><input type="checkbox" id="pkgImpApi" checked /> 还原 AI/API 配置</label>
          </div>
          <label>目标数据源映射</label>
          <select class="ctrl-select" id="pkgTargetDsSel">${dsOpts}</select>
          <label>冲突处理策略</label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="pkgImportOverwrite" /> 若编码/名称已存在，强制覆盖更新
          </label>
        </div>
      </div>`,
      `<button class="btn" id="mdlImpPkgCancel">取消</button>
       <button class="btn btn-primary" id="mdlImpPkgOk">开始导入</button>`
    );
    document.getElementById("mdlImpPkgCancel")?.addEventListener("click", closeModal);
    document.getElementById("mdlImpPkgOk")?.addEventListener("click", async () => {
      try {
        const overwrite = !!document.getElementById("pkgImportOverwrite")?.checked;
        const dsId = document.getElementById("pkgTargetDsSel")?.value || null;
        const res = await api.importPackage(file, overwrite, dsId, {
          import_datasources: !!document.getElementById("pkgImpSrc")?.checked,
          import_api_configs: !!document.getElementById("pkgImpApi")?.checked,
        });
        const s = res.summary || {};
        closeModal();
        await loadAllMeta();
        showToast(`导入完成：数据源 ${s.datasources || 0} / API配置 ${s.api_configs || 0} / 表单 ${s.reports || 0} / 大屏 ${s.dashboards || 0} / 文档 ${s.documents || 0} / 数据集 ${s.datasets || 0}（跳过 ${s.skipped || 0}）`, "ok");
      } catch (err) { showToast(err.message, "danger"); }
    });
  });
  document.getElementById("btnWsRefresh").addEventListener("click", loadAllMeta);
  document.getElementById("btnNewScene")?.addEventListener("click", () => openSceneEditorModal(null));
  document.getElementById("btnWsRecycle")?.addEventListener("click", async () => {
    const paintRecycleModal = async () => {
      const items = await api.listRecycleBin().catch(() => []);
      state.recycleItems = items;
      const recBtn = document.getElementById("btnWsRecycle");
      if (recBtn) {
        recBtn.textContent = items.length ? `回收站 (${items.length})` : "回收站";
        recBtn.classList.toggle("btn-active", items.length > 0);
      }
      openModal(
        `模板回收站 (${items.length})`,
        `<div class="table-wrap" style="max-height:300px;border:1px solid var(--border-subtle);">
          <table class="data-table">
            <thead><tr><th style="width:78px;">类型</th><th>名称</th><th style="width:136px;">删除时间</th><th style="width:98px;">操作</th></tr></thead>
            <tbody>${items.map((it) => `
              <tr>
                <td><span class="badge">${it.target_type}</span></td>
                <td>${String(it.name || "").replace(/</g, "&lt;")}</td>
                <td class="mono" style="font-size:11px;color:var(--text-secondary);">${it.deleted_at || "—"}</td>
                <td>
                  <span class="row-actions">
                    <button class="btn btn-xs btn-primary" data-ws-rec-restore="${it.target_type}:${it.target_id}">还原</button>
                    <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-ws-rec-purge="${it.target_type}:${it.target_id}">销毁</button>
                  </span>
                </td>
              </tr>
            `).join("") || `<tr><td colspan="4" class="empty-cell">回收站为空</td></tr>`}</tbody>
          </table>
        </div>`,
        `${items.length ? `<button class="btn btn-danger" id="mdlWsRecEmpty">清空回收站</button>` : ""}<button class="btn" id="mdlWsRecClose">关闭</button>`
      );
      document.getElementById("mdlWsRecClose")?.addEventListener("click", closeModal);
      document.getElementById("mdlWsRecEmpty")?.addEventListener("click", () => {
        confirmDanger("清空回收站", `确认彻底清空全部 ${items.length} 项回收站模板？此操作不可恢复。`, async () => {
          await api.emptyRecycleBin();
          showToast("回收站已清空", "ok");
          await loadAllMeta();
          closeModal();
        });
      });
      document.querySelectorAll("[data-ws-rec-restore]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const [tp, tid] = btn.dataset.wsRecRestore.split(":");
          try {
            await api.restoreRecycleItem(tp, Number(tid));
            showToast("已还原模板", "ok");
            await loadAllMeta();
            await paintRecycleModal();
          } catch (err) { showToast(err.message, "danger"); }
        });
      });
      document.querySelectorAll("[data-ws-rec-purge]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const [tp, tid] = btn.dataset.wsRecPurge.split(":");
          confirmDanger("彻底销毁模板", `彻底销毁 ${tp} #${tid}？此操作不可恢复。`, async () => {
            await api.purgeRecycleItem(tp, Number(tid));
            showToast("已彻底销毁", "ok");
            await loadAllMeta();
            await paintRecycleModal();
          });
        });
      });
    };
    await paintRecycleModal();
  });
  document.getElementById("btnWsClearCache").addEventListener("click", async () => {
    await api.clearCache();
    showToast(t("msg.cacheCleared"), "ok");
    await loadAllMeta();
  });
  document.getElementById("btnNewReport").addEventListener("click", () => openCreateModal("report"));
  document.getElementById("btnNewDashboard").addEventListener("click", () => openCreateModal("dashboard"));
  document.getElementById("btnNewDocument")?.addEventListener("click", () => openCreateModal("document"));

  // 三大设计器顶栏直接新建 / 删除当前模板按钮（删除强制二次弹窗确认）
  document.getElementById("btnRptNew")?.addEventListener("click", () => openCreateModal("report"));
  document.getElementById("btnRptDelete")?.addEventListener("click", () => {
    const rpt = sheetDesigner.report;
    if (!rpt) return;
    confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: rpt.name }), async () => {
      await api.deleteReport(rpt.id);
      sheetDesigner.report = null;
      showToast(t("msg.deleted"), "ok");
      await loadAllMeta();
      await sheetDesigner.populateSelector(state.reports[0]?.id);
    });
  });

  document.getElementById("btnBiNew")?.addEventListener("click", () => openCreateModal("dashboard"));
  document.getElementById("btnBiDelete")?.addEventListener("click", () => {
    const dash = screenDesigner.dashboard;
    if (!dash) return;
    confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: dash.name }), async () => {
      await api.deleteDashboard(dash.id);
      screenDesigner.dashboard = null;
      showToast(t("msg.deleted"), "ok");
      await loadAllMeta();
      await screenDesigner.populateSelector(state.dashboards[0]?.id);
    });
  });

  document.getElementById("btnDocNew")?.addEventListener("click", () => openCreateModal("document"));
  document.getElementById("btnDocDelete")?.addEventListener("click", () => {
    const doc = docDesigner.currentDoc;
    if (!doc) return;
    confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: doc.name }), async () => {
      await api.deleteDocument(doc.id);
      docDesigner.currentDoc = null;
      docDesigner.config = null;
      showToast(t("msg.deleted"), "ok");
      await loadAllMeta();
      await docDesigner.init(state.documents[0]?.id || null);
    });
  });

  // 三大设计器：导出模板到指定目录/文件名 & 从 JSON 文件导入模板
  document.getElementById("btnDocSaveJson")?.addEventListener("click", () => {
    if (!docDesigner.currentDoc || !docDesigner.config) return;
    const doc = docDesigner.currentDoc;
    const payload = {
      name: document.getElementById("docNameInput")?.value.trim() || doc.name,
      code: doc.code,
      category: doc.category,
      description: doc.description || "",
      config: docDesigner.config,
    };
    openExportTemplateModal({
      payload,
      defaultFilename: `${doc.code || "document"}.thdoc.json`,
    });
  });

  const bindJsonLoader = (btnId, inputId, kind) => {
    const inp = document.getElementById(inputId);
    document.getElementById(btnId)?.addEventListener("click", () => inp?.click());
    inp?.addEventListener("change", async () => {
      const f = inp.files?.[0];
      inp.value = "";
      if (!f) return;
      try {
        const raw = JSON.parse(await f.text());
        const payload = {
          name: raw.name || f.name.replace(/\.json$/i, ""),
          code: raw.code || "",
          category: raw.category || (kind === "report" ? "general" : kind === "dashboard" ? "screen" : "report_doc"),
          description: raw.description || "",
          config: raw.config || raw,
        };
        let created;
        if (kind === "report") {
          created = await api.importReport(payload);
          await loadAllMeta();
          await sheetDesigner.populateSelector(created.id);
        } else if (kind === "dashboard") {
          created = await api.importDashboard(payload);
          await loadAllMeta();
          await screenDesigner.populateSelector(created.id);
        } else {
          created = await api.importDocument(payload);
          await loadAllMeta();
          await docDesigner.init(created.id);
        }
        showToast(`${t("msg.saved")}: ${created.name}`, "ok");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });
  };
  bindJsonLoader("btnRptLoadJson", "rptLoadJsonInput", "report");
  bindJsonLoader("btnBiLoadJson", "biLoadJsonInput", "dashboard");
  bindJsonLoader("btnDocLoadJson", "docLoadJsonInput", "document");
  document.getElementById("btnSmartReport").addEventListener("click", () => openSmartModal("report"));
  document.getElementById("btnSmartBi").addEventListener("click", () => openSmartModal("dashboard"));
  document.getElementById("btnSmartDoc")?.addEventListener("click", () => openSmartModal("document"));
  document.getElementById("btnSmartSuite")?.addEventListener("click", () => openSmartSuiteModal());
  document.getElementById("btnTemplateGallery")?.addEventListener("click", () => openTemplateGalleryModal());
  document.getElementById("btnAiGenerate")?.addEventListener("click", () => openAiGenerateModal("gen"));
  document.getElementById("btnGlobalAiHub")?.addEventListener("click", () => toggleAiFloatWindow(true));
  initAiFloatCopilot();
  initGlobalDropAndCommandPalette();
  initWorkspaceContextMenu();
  _initGlobalModalEscAndDirtyGuard();
  document.getElementById("modalCloseBtn").addEventListener("click", () => _requestCloseModalEl(document.getElementById("appModal")));
  document.getElementById("btnAuthToggle").addEventListener("click", async () => {
    if (state.user.authenticated) {
      await api.logout().catch(() => {});
      localStorage.removeItem("report_token");
      refreshAuthUI();
      showToast(t("act.logout"), "info");
    } else {
      openLoginModal();
    }
  });

  const impInput = document.getElementById("wsImportJsonInput");
  document.getElementById("btnWsImportJson").addEventListener("click", () => impInput.click());
  impInput.addEventListener("change", async () => {
    const f = impInput.files && impInput.files[0];
    if (!f) return;
    impInput.value = "";
    try {
      const payload = JSON.parse(await f.text());
      if (payload.config && (payload.config.widgets || payload.config.pages)) await api.importDashboard(payload);
      else if (payload.config && (payload.config.blocks || payload.config.mode === "template")) await api.importDocument(payload);
      else await api.importReport(payload);
      showToast(t("msg.saved"), "ok");
      await loadAllMeta();
    } catch (err) { showToast(err.message, "danger"); }
  });

  // 嵌入集成模式（?embed=1&embedType=...&embedId=...&hideToolbar=1&mobile=1&ticket=...&theme=...&lang=...&p_xxx=...）
  const urlQs = new URLSearchParams(window.location.search);
  let ticketExtraParams = {};
  const urlTicket = urlQs.get("ticket");
  const urlTok = urlQs.get("token");
  if (urlTicket) {
    try {
      const ex = await api.exchangeEmbedTicket(urlTicket);
      if (ex?.token) {
        localStorage.setItem("report_token", ex.token);
        await refreshAuthUI();
      }
      if (ex?.params && typeof ex.params === "object") ticketExtraParams = ex.params;
    } catch (err) {
      try { window.parent?.postMessage({ type: "report:error", payload: { message: err?.message || "嵌入票据无效" } }, "*"); } catch { /* ignore */ }
    } finally {
      try {
        const cleanQs = new URLSearchParams(window.location.search);
        cleanQs.delete("ticket");
        cleanQs.delete("token");
        const qStr = cleanQs.toString();
        window.history.replaceState({}, "", window.location.pathname + (qStr ? `?${qStr}` : "") + window.location.hash);
      } catch { /* ignore */ }
    }
  } else if (urlTok) {
    localStorage.setItem("report_token", urlTok);
    await refreshAuthUI();
    try {
      const cleanQs = new URLSearchParams(window.location.search);
      cleanQs.delete("token");
      const qStr = cleanQs.toString();
      window.history.replaceState({}, "", window.location.pathname + (qStr ? `?${qStr}` : "") + window.location.hash);
    } catch { /* ignore */ }
  }
  const ssoTok = urlQs.get("sso_token");
  const ssoCode = urlQs.get("code");
  const ssoState = urlQs.get("state");
  if (ssoTok) {
    localStorage.setItem("report_token", ssoTok);
    await refreshAuthUI();
    window.history.replaceState({}, "", window.location.pathname + window.location.hash);
  } else if (ssoCode && ssoState) {
    const pid = Number(sessionStorage.getItem("report_sso_pid") || urlQs.get("sso_pid") || 0);
    if (pid > 0) {
      try {
        const res = await api.exchangeSsoCallback(pid, { code: ssoCode, state: ssoState });
        if (res?.token) {
          localStorage.setItem("report_token", res.token);
          sessionStorage.removeItem("report_sso_pid");
          await refreshAuthUI();
          showToast(`SSO 登录成功：${res.user?.username || ""}`, "ok");
          window.history.replaceState({}, "", window.location.pathname + window.location.hash);
        }
      } catch (err) {
        showToast(`SSO 回调登录失败：${err.message}`, "danger");
      }
    }
  }
  const urlTheme = urlQs.get("theme");
  if (urlTheme) applyTheme(urlTheme);
  const urlLang = urlQs.get("lang");
  if (urlLang && ["zh-CN", "en-US", "ru-RU"].includes(urlLang)) {
    setLang(urlLang);
    document.documentElement.lang = urlLang;
    applyI18nDOM();
  }
  if (urlQs.get("mobile") === "1" || window.innerWidth < 768) {
    document.body.classList.add("mobile-mode");
  }
  window.addEventListener("message", async (ev) => {
    const isEmbed = document.body.classList.contains("embed-mode");
    if (!isEmbed && ev.origin !== window.location.origin) return;
    if (isEmbed && ev.origin !== window.location.origin && ev.source !== window.parent) return;
    const d = ev.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "report:setParams" && d.payload && previewUI) {
      if (previewUI.mode === "report") { previewUI.runtimeParams = { ...previewUI.runtimeParams, ...d.payload }; await previewUI.runReport(); }
      else if (previewUI.mode === "dashboard") { previewUI.linkParams = { ...previewUI.linkParams, ...d.payload }; await previewUI.runDashboard(); }
      else if (previewUI.mode === "document") { previewUI.runtimeParams = { ...previewUI.runtimeParams, ...d.payload }; await previewUI.runDocument(); }
    } else if (d.type === "report:refresh" && previewUI) {
      if (previewUI.mode === "report") await previewUI.runReport();
      else if (previewUI.mode === "dashboard") await previewUI.runDashboard();
      else if (previewUI.mode === "document") await previewUI.runDocument();
    } else if (d.type === "report:setTheme" && d.payload?.theme) {
      applyTheme(d.payload.theme);
    } else if (d.type === "report:setLang" && d.payload?.lang) {
      setLang(d.payload.lang);
      document.documentElement.lang = d.payload.lang;
      applyI18nDOM();
    } else if (d.type === "report:export" && previewUI) {
      const fmt = String(d.payload?.format || "xlsx").toLowerCase();
      if (previewUI.mode === "report" && typeof previewUI.exportReport === "function") previewUI.exportReport(fmt);
      else if (previewUI.mode === "document" && typeof previewUI.exportDocument === "function") previewUI.exportDocument(fmt);
    } else if (d.type === "report:setDeviceMode" && d.payload) {
      const dm = String(d.payload.mode || "pc");
      document.body.dataset.deviceMode = dm;
      document.body.classList.toggle("mobile-mode", dm === "mobile");
      document.body.classList.remove("mobile-frame");
      document.body.classList.toggle("screen-wall-mode", dm === "screen");
      if (previewUI) previewUI.rerender();
      setTimeout(() => window.dispatchEvent(new Event("resize")), 80);
    }
  });
  if (urlQs.get("embed") === "1") {
    document.body.classList.add("embed-mode");
    if (urlQs.get("hideToolbar") === "1") document.body.classList.add("hide-toolbar");
    if (urlQs.get("mobile") === "1") {
      document.body.classList.add("mobile-mode");
      document.body.classList.remove("mobile-frame");
      document.body.dataset.deviceMode = "mobile";
    } else if (urlQs.get("wall") === "1") {
      document.body.classList.add("screen-wall-mode");
      document.body.dataset.deviceMode = "screen";
    }
    const etype = urlQs.get("embedType") || "report";
    const eid = Number(urlQs.get("embedId") || 0);
    const initParams = { ...ticketExtraParams };
    urlQs.forEach((v, k) => { if (k.startsWith("p_")) initParams[k.slice(2)] = v; });
    await switchView("preview");
    if (etype === "dashboard" && eid) await previewUI.openDashboard(eid, null, "", { initParams });
    else if (etype === "document" && eid) await previewUI.openDocument(eid, null, "", { initParams });
    else if (etype === "portal" && eid) await previewUI.openPortal(eid);
    else if (eid) await previewUI.openReport(eid, null, initParams, "");
    try {
      window.parent?.postMessage({ type: "report:ready", payload: { targetType: etype, targetId: eid } }, "*");
      window.parent?.postMessage({ type: "report:resize", payload: { height: document.documentElement.scrollHeight } }, "*");
    } catch { /* ignore */ }
    return;
  }

  // 只读安全分享链接检测（含提取码、密码解锁与禁导出管控）
  const shareToken = urlQs.get("share");
  if (shareToken) {
    window.__reportShareToken = shareToken;
    try {
      const urlPasscode = urlQs.get("passcode") || "";
      const info = await api.inspectShare(shareToken, urlPasscode);
      const applySharePolicy = (meta) => {
        window.__reportShareAllowActions = Boolean(meta && meta.allow_actions);
        if (meta && meta.allow_export === false) {
          document.body.classList.add("share-no-export");
        }
      };
      if (info.requires_password || (info.requires_passcode && !urlPasscode)) {
        document.body.classList.add("share-mode");
        openModal(
          info.title || t("modal.shareTitle"),
          `<div class="prop-grid" style="grid-template-columns:72px 1fr;">
            ${info.requires_passcode ? `<label>提取码</label><input class="ctrl-input mono" id="unlockCode" placeholder="请输入提取码" />` : ""}
            ${info.requires_password ? `<label>访问密码</label><input type="password" class="ctrl-input" id="unlockPwd" placeholder="请输入访问密码" />` : ""}
          </div>`,
          `<button class="btn btn-primary" id="mdlUnlock">${t("act.confirm")}</button>`
        );
        document.getElementById("mdlUnlock").addEventListener("click", async () => {
          try {
            const pwd = document.getElementById("unlockPwd")?.value || "";
            const code = document.getElementById("unlockCode")?.value || "";
            const verified = await api.verifyShare(shareToken, pwd, code);
            closeModal();
            applySharePolicy(verified);
            await openShareView(verified);
          } catch (err) { showToast(err.message, "danger"); }
        });
      } else {
        applySharePolicy(info);
        await openShareView(info);
      }
      return;
    } catch (err) { showToast(err.message, "danger"); }
  }

  // 全局未保存改动确认弹窗（F5 数据库刷新与模板下拉切换共用）
  const confirmUnsavedAction = ({ title, msg, discardLabel, saveLabel, editor, onProceed }) => {
    openModal(
      title,
      `<p style="margin:0;line-height:1.6;">${msg}</p>`,
      `<button type="button" class="btn" id="mdlF5Cancel">取消</button>
       <button type="button" class="btn btn-danger" id="mdlF5Discard">${discardLabel}</button>
       <button type="button" class="btn btn-primary" id="mdlF5SaveReload">${saveLabel}</button>`
    );
    document.getElementById("mdlF5Cancel")?.focus();
    document.getElementById("mdlF5Cancel")?.addEventListener("click", closeModal);
    document.getElementById("mdlF5Discard")?.addEventListener("click", async () => {
      closeModal();
      await onProceed();
    });
    document.getElementById("mdlF5SaveReload")?.addEventListener("click", async () => {
      closeModal();
      const ok = await editor.save?.();
      if (ok !== false) await onProceed();
    });
  };

  const handleEditorF5Refresh = (editor, tplName) => {
    if (!editor) return;
    if (!editor.hasUnsavedChanges?.()) {
      editor.reloadFromDb?.();
      return;
    }
    const safeName = String(tplName || "当前模板").replace(/</g, "&lt;");
    confirmUnsavedAction({
      title: "刷新模板确认",
      msg: `当前模板「<b>${safeName}</b>」存在未保存修改，从数据库刷新将覆盖本地改动。`,
      discardLabel: "不保存直接刷新",
      saveLabel: "保存并刷新",
      editor,
      onProceed: () => editor.reloadFromDb?.(),
    });
  };

  // 切换模板下拉框防误丢守卫（捕获阶段拦截，避免未保存改动直接被覆盖）
  const bindDirtySwitchGuard = (selId, getEditor, getCurId, getCurName, loadFn) => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    sel.addEventListener(
      "change",
      (e) => {
        const editor = getEditor();
        const curId = getCurId();
        const nextId = Number(sel.value);
        if (!editor || !curId || !nextId || nextId === Number(curId)) return;
        if (!editor.hasUnsavedChanges?.()) return;
        e.stopImmediatePropagation();
        sel.value = String(curId);
        const safeName = String(getCurName() || "当前模板").replace(/</g, "&lt;");
        confirmUnsavedAction({
          title: "切换模板确认",
          msg: `当前模板「<b>${safeName}</b>」存在未保存修改，切换模板将丢失本地改动。`,
          discardLabel: "不保存直接切换",
          saveLabel: "保存并切换",
          editor,
          onProceed: async () => {
            sel.value = String(nextId);
            await loadFn(nextId);
          },
        });
      },
      true
    );
  };
  bindDirtySwitchGuard("rptSelector", () => sheetDesigner, () => sheetDesigner.report?.id, () => sheetDesigner.report?.name, (id) => sheetDesigner.loadReport(id));
  bindDirtySwitchGuard("biSelector", () => screenDesigner, () => screenDesigner.dashboard?.id, () => screenDesigner.dashboard?.name, (id) => screenDesigner.loadDashboard(id));
  bindDirtySwitchGuard("docSelector", () => docDesigner, () => docDesigner.currentDoc?.id, () => docDesigner.currentDoc?.name, (id) => docDesigner.loadDocument(id));

  // 三端顶栏保存按钮未保存状态圆点（Dirty Dot）实时同步 + 视图隔离增量检查与 2s 防抖草稿落盘
  let _lastDraftSaveTs = 0;
  const flushDirtyDraftsNow = (force = false) => {
    if (!force && screenDesigner?._isDraggingWidget) return;
    const view = state.activeView;
    const rDirty = (force || view === "sheetDesigner") ? Boolean(sheetDesigner.report && sheetDesigner.hasUnsavedChanges?.()) : document.getElementById("btnRptSave")?.classList.contains("is-dirty");
    const bDirty = (force || view === "screenDesigner") ? Boolean(screenDesigner.dashboard && screenDesigner.hasUnsavedChanges?.()) : document.getElementById("btnBiSave")?.classList.contains("is-dirty");
    const dDirty = (force || view === "docDesigner") ? Boolean(docDesigner.currentDoc && docDesigner.hasUnsavedChanges?.(true)) : document.getElementById("btnDocSave")?.classList.contains("is-dirty");
    if (force || view === "sheetDesigner") document.getElementById("btnRptSave")?.classList.toggle("is-dirty", Boolean(rDirty));
    if (force || view === "screenDesigner") document.getElementById("btnBiSave")?.classList.toggle("is-dirty", Boolean(bDirty));
    if (force || view === "docDesigner") document.getElementById("btnDocSave")?.classList.toggle("is-dirty", Boolean(dDirty));

    // 用户一旦开始新编辑，立刻移除对应模板的过时旧草稿横幅，防止误点旧草稿覆盖当前编辑
    if (rDirty && sheetDesigner.report?.id) {
      document.querySelector(`.draft-recovery-bar[data-draft-key="report:${sheetDesigner.report.id}"]`)?.remove();
    }
    if (bDirty && screenDesigner.dashboard?.id) {
      document.querySelector(`.draft-recovery-bar[data-draft-key="dashboard:${screenDesigner.dashboard.id}"]`)?.remove();
    }
    if (dDirty && docDesigner.currentDoc?.id) {
      document.querySelector(`.draft-recovery-bar[data-draft-key="document:${docDesigner.currentDoc.id}"]`)?.remove();
    }

    const now = Date.now();
    if (force || now - _lastDraftSaveTs >= 2000) {
      _lastDraftSaveTs = now;
      if ((force || view === "sheetDesigner") && rDirty && sheetDesigner.report?.id) {
        saveLocalDraft("report", sheetDesigner.report.id, sheetDesigner.report.name, sheetDesigner.report.config);
      }
      if ((force || view === "screenDesigner") && bDirty && screenDesigner.dashboard?.id) {
        const biDraftCfg = screenDesigner.getDraftConfig?.() || screenDesigner.dashboard.config;
        saveLocalDraft("dashboard", screenDesigner.dashboard.id, screenDesigner.dashboard.name, biDraftCfg);
      }
      if ((force || view === "docDesigner") && dDirty && docDesigner.currentDoc?.id) {
        saveLocalDraft("document", docDesigner.currentDoc.id, docDesigner.currentDoc.name, docDesigner.config);
      }
    }

    if (state.activeView === "sheetDesigner" && sheetDesigner.report?.id) {
      const tag = `report:${sheetDesigner.report.id}`;
      dismissDraftRecoveryBanners(rDirty ? "" : tag);
      if (!rDirty) {
        const host = document.getElementById("rptGridViewport")?.closest(".panel");
        maybeShowDraftRecoveryBanner("report", sheetDesigner.report.id, host, sheetDesigner.report.config, (cfg) => {
          sheetDesigner.snapshot?.("恢复本地草稿");
          sheetDesigner.report.config = structuredClone(cfg);
          sheetDesigner.activeSheetIdx = 0;
          sheetDesigner.renderAll();
        });
      }
    } else if (state.activeView === "screenDesigner" && screenDesigner.dashboard?.id) {
      const tag = `dashboard:${screenDesigner.dashboard.id}`;
      dismissDraftRecoveryBanners(bDirty ? "" : tag);
      if (!bDirty) {
        const host = document.getElementById("biStageWrap")?.closest(".panel");
        const curBiCfg = screenDesigner.getDraftConfig?.() || screenDesigner.dashboard.config;
        maybeShowDraftRecoveryBanner("dashboard", screenDesigner.dashboard.id, host, curBiCfg, (cfg) => {
          screenDesigner.snapshot?.("恢复本地草稿");
          screenDesigner.dashboard.config = structuredClone(cfg);
          screenDesigner.activePageIdx = 0;
          screenDesigner._normalizePagesAndWidgets?.();
          screenDesigner.renderAll();
        });
      }
    } else if (state.activeView === "docDesigner" && docDesigner.currentDoc?.id) {
      const tag = `document:${docDesigner.currentDoc.id}`;
      dismissDraftRecoveryBanners(dDirty ? "" : tag);
      if (!dDirty) {
        const host = document.getElementById("docStageViewport")?.closest(".panel");
        maybeShowDraftRecoveryBanner("document", docDesigner.currentDoc.id, host, docDesigner.config, (cfg) => {
          docDesigner.config = docDesigner._normalizeConfig ? docDesigner._normalizeConfig(cfg) : structuredClone(cfg);
          docDesigner.currentDoc.config = docDesigner.config;
          docDesigner.renderAll();
        });
      }
    } else {
      dismissDraftRecoveryBanners();
    }
  };
  setInterval(() => flushDirtyDraftsNow(false), 1000);
  window.addEventListener("pagehide", () => flushDirtyDraftsNow(true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDirtyDraftsNow(true);
  });
  window.addEventListener("beforeunload", (e) => {
    const dirty =
      (state.activeView === "sheetDesigner" && sheetDesigner.hasUnsavedChanges?.()) ||
      (state.activeView === "screenDesigner" && screenDesigner.hasUnsavedChanges?.()) ||
      (state.activeView === "docDesigner" && docDesigner.hasUnsavedChanges?.(true));
    if (dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  /** 三端统一快捷键速查浮层（Ctrl+/ 或顶栏 ? 按钮唤起） */
  function openShortcutCheatSheet() {
    const view = state.activeView;
    const isSheet = view === "sheetDesigner";
    const isScreen = view === "screenDesigner";
    const isWeb = view === "webDesigner";
    const isDoc = view === "docDesigner";
    const title = isSheet
      ? "表单设计器 · 快捷键速查"
      : isScreen
      ? "大屏设计器 · 快捷键速查"
      : isWeb
      ? "快速建站 · 快捷键速查"
      : isDoc
      ? "文档设计器 · 快捷键速查"
      : "平台全局 · 快捷键速查";
    const rows = isSheet
      ? [
          ["保存模板", "Ctrl + S"],
          ["从数据库刷新模板", "F5"],
          ["撤销 / 重做", "Ctrl + Z / Y"],
          ["全选单元格与全部对象", "Ctrl + A"],
          ["单元格内换行", "Alt + Enter"],
          ["智能填充 (Flash Fill)", "Ctrl + E"],
          ["定位条件", "Ctrl + G"],
          ["切换显示公式原文", "Ctrl + ~"],
          ["公式引用绝对/相对锁定", "F4"],
          ["设置单元格格式", "Ctrl + 1"],
          ["查找与替换", "Ctrl + F"],
          ["操作说明命令搜索面板", "Alt + Q / Ctrl + Shift + P"],
          ["悬浮对象微调 (10px / 1px)", "方向键 / Shift+方向键"],
          ["拖拽取消吸附", "Alt + 拖拽"],
        ]
      : isScreen
      ? [
          ["保存大屏模板", "Ctrl + S"],
          ["从数据库刷新模板", "F5"],
          ["撤销 / 重做", "Ctrl + Z / Y"],
          ["跨子页查找与批量替换", "Ctrl + H"],
          ["跨页 / 跨弹窗对象定位器", "Ctrl + Shift + O"],
          ["大屏命令搜索面板", "Ctrl + Shift + P / Alt + Q"],
          ["信号-槽拖线配对模式", "F4"],
          ["悬停实时像素测距标尺", "Alt + 悬停"],
          ["顺次切换选中画布组件", "Tab / Shift + Tab"],
          ["图层上移/下移/置顶/置底", "Ctrl + [ / ] (加 Shift 顶底)"],
          ["全选可见组件", "Ctrl + A"],
          ["组件成组 / 解组", "Ctrl + G / Ctrl + Shift + G"],
          ["容器自适应包裹子组件", "Ctrl + J"],
          ["空白处套索框选", "左键直接拖拽"],
          ["平移画布", "Space + 拖拽 / 中键"],
          ["滚轮缩放画布", "鼠标滚轮"],
          ["就地复刻组件", "Ctrl + D"],
          ["复制 / 剪切 / 粘贴", "Ctrl + C / X / V"],
          ["组件位置微调 (10px / 1px)", "方向键 / Shift+方向键"],
          ["组件宽高微调 (10px / 1px)", "Ctrl + 方向键 (加 Shift 1px)"],
          ["退出弹窗聚焦 / 取消样式刷", "Esc"],
        ]
      : isWeb
      ? [
          ["保存当前网站配置", "Ctrl + S"],
          ["刷新当前站点配置", "F5"],
          ["撤销 / 重做配置", "Ctrl + Z / Y"],
          ["打开命令面板", "Ctrl + K"],
          ["目录树右键菜单", "节点上右键"],
          ["拖拽调整目录层级", "鼠标拖放（最多 3 级）"],
          ["取消弹窗或菜单", "Esc"],
        ]
      : isDoc
      ? [
          ["保存文档模板", "Ctrl + S"],
          ["从数据库刷新模板", "F5"],
          ["撤销 / 重做", "Ctrl + Z / Y"],
          ["全选文档 / 表格格内全选", "Ctrl + A"],
          ["加粗 / 斜体 / 下划线", "Ctrl + B / I / U"],
          ["显示 / 隐藏格式标记 (¶)", "Ctrl + Shift + 8"],
          ["样式检查器 (Reveal Formatting)", "Shift + F1"],
          ["更新全文域（目录页码/编号/表公式）", "F9"],
          ["定位直达（页码/标题/书签）", "Ctrl + G"],
          ["文档操作说明命令搜索面板", "Alt + Q / Ctrl + Shift + P"],
          ["查找与正则替换", "Ctrl + F"],
          ["行首自动转标题", "# ~ #### + 空格"],
          ["行首自动转列表", "1. / - + 空格"],
          ["自动插入水平分隔线", "--- + Enter"],
          ["表格跳格 / 末格自动增行", "Tab / Shift + Tab"],
          ["取消格式刷 / 浮窗", "Esc"],
          ["跨端复制粘贴对象", "Ctrl + C / V"],
        ]
      : [
          ["全局命令面板（切换视图/模板）", "Ctrl + K"],
          ["快捷键速查表", "Ctrl + /"],
          ["保存当前设计器模板", "Ctrl + S"],
          ["刷新当前编辑器", "F5"],
          ["取消弹窗或菜单", "Esc"],
        ];
    const html = `<div class="kbd-sheet-grid">${rows
      .map(([lbl, k]) => `<div class="kbd-sheet-row"><span>${lbl}</span><span class="kbd-pill">${k}</span></div>`)
      .join("")}</div>`;
    openModal(title, html, "");
  }
  document.getElementById("btnKbdHelp")?.addEventListener("click", () => openShortcutCheatSheet());

  window.addEventListener(
    "keydown",
    (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash")) {
        e.preventDefault();
        e.stopPropagation();
        openShortcutCheatSheet();
        return;
      }
      // 纯 F5：编辑器页面从数据库刷新当前模板，不触发浏览器整页刷新（Ctrl+F5 / Shift+F5 仍保留强刷）
      if (e.key === "F5" && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        if (state.activeView === "docDesigner" && docDesigner.currentDoc) {
          e.preventDefault();
          e.stopPropagation();
          handleEditorF5Refresh(docDesigner, docDesigner.currentDoc.name);
          return;
        }
        if (state.activeView === "sheetDesigner" && sheetDesigner.report) {
          e.preventDefault();
          e.stopPropagation();
          handleEditorF5Refresh(sheetDesigner, sheetDesigner.report.name);
          return;
        }
        if (state.activeView === "screenDesigner" && screenDesigner.dashboard) {
          e.preventDefault();
          e.stopPropagation();
          handleEditorF5Refresh(screenDesigner, screenDesigner.dashboard.name);
          return;
        }
        if (state.activeView === "webDesigner" && webDesigner?.currentSite) {
          e.preventDefault();
          e.stopPropagation();
          webDesigner.reloadSites(webDesigner.currentSite.id);
          return;
        }
      }
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      if (state.activeView === "docDesigner" && docDesigner.currentDoc) {
        e.preventDefault();
        e.stopPropagation();
        docDesigner.save();
      } else if (state.activeView === "sheetDesigner" && sheetDesigner.report) {
        e.preventDefault();
        e.stopPropagation();
        const inlineEd = document.querySelector(".grid-inline-editor");
        if (inlineEd) inlineEd.blur();
        sheetDesigner.save();
      } else if (state.activeView === "screenDesigner" && screenDesigner.dashboard) {
        e.preventDefault();
        e.stopPropagation();
        screenDesigner.save();
      }
    },
    true
  );

  await refreshAuthUI();
  await loadAllMeta();
}

/** 全站统一轻量右键菜单弹出器（支持分割线、快捷键、危险项与防边缘溢出） */
window.__openGlobalCtxMenu = function openGlobalCtxMenu(clientX, clientY, items = []) {
  const prevMenu = document.getElementById("globalCtxMenu");
  if (prevMenu) {
    if (typeof prevMenu._cleanup === "function") prevMenu._cleanup();
    else prevMenu.remove();
  }
  const validItems = (items || []).filter(Boolean);
  if (!validItems.length) return;
  const menu = document.createElement("div");
  menu.id = "globalCtxMenu";
  menu.className = "ctx-menu open";
  menu.innerHTML = validItems
    .map((it, idx) =>
      it.sep
        ? '<div class="ctx-sep"></div>'
        : `<button type="button" class="ctx-item ${it.danger ? "danger" : ""}" data-gctx-idx="${idx}" ${it.disabled ? "disabled" : ""}><span>${String(it.label || "").replace(/</g, "&lt;")}</span>${it.kbd ? `<span class="ctx-kbd">${String(it.kbd).replace(/</g, "&lt;")}</span>` : ""}</button>`
    )
    .join("");
  document.body.appendChild(menu);
  const mw = menu.offsetWidth || 190;
  const mh = Math.min(menu.offsetHeight || 280, window.innerHeight - 16);
  menu.style.left = `${Math.max(6, Math.min(window.innerWidth - mw - 8, clientX))}px`;
  menu.style.top = `${Math.max(6, Math.min(window.innerHeight - mh - 8, clientY))}px`;

  const closeMenu = () => {
    menu.remove();
    window.removeEventListener("mousedown", onOutside, true);
    window.removeEventListener("keydown", onEsc, true);
  };
  menu._cleanup = closeMenu;
  const onOutside = (ev) => {
    if (!menu.contains(ev.target)) closeMenu();
  };
  const onEsc = (ev) => {
    if (ev.key === "Escape") closeMenu();
  };
  window.addEventListener("mousedown", onOutside, true);
  window.addEventListener("keydown", onEsc, true);
  menu.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-gctx-idx]");
    if (!btn || btn.disabled) return;
    const item = validItems[Number(btn.dataset.gctxIdx)];
    closeMenu();
    if (item && typeof item.onClick === "function") item.onClick();
  });
};

/** 顶栏统一分组下拉 + 大屏工具栏折叠 + Ctrl+K 全局命令面板 */
function initGlobalDropAndCommandPalette() {
  document.addEventListener("click", (e) => {
    const trig = e.target.closest("[data-global-drop-trigger]");
    if (trig) {
      e.stopPropagation();
      const wrap = trig.closest("[data-global-drop]");
      const willOpen = !wrap?.classList.contains("open");
      document.querySelectorAll("[data-global-drop].open").forEach((el) => el.classList.remove("open"));
      if (willOpen) wrap?.classList.add("open");
      return;
    }
    if (!e.target.closest("[data-global-drop]")) {
      document.querySelectorAll("[data-global-drop].open").forEach((el) => el.classList.remove("open"));
    } else if (e.target.closest(".btn-drop-menu .btn")) {
      document.querySelectorAll("[data-global-drop].open").forEach((el) => el.classList.remove("open"));
    }
  });

  // 大屏工具栏一键折叠/展开
  const biColBtn = document.getElementById("btnBiToolbarCollapse");
  const biToolbar = document.getElementById("biToolbar");
  if (biColBtn && biToolbar) {
    const applyBiCol = (collapsed) => {
      biToolbar.classList.toggle("is-collapsed", !!collapsed);
      biColBtn.style.transform = collapsed ? "rotate(180deg)" : "";
      localStorage.setItem("report_bi_tb_collapsed", collapsed ? "1" : "0");
    };
    applyBiCol(localStorage.getItem("report_bi_tb_collapsed") === "1");
    biColBtn.addEventListener("click", () => applyBiCol(!biToolbar.classList.contains("is-collapsed")));
  }

  // 全局命令面板 (Ctrl+K)
  const openCmdPalette = () => {
    document.getElementById("globalCmdPalette")?.remove();
    const bd = document.createElement("div");
    bd.id = "globalCmdPalette";
    bd.className = "cmd-palette-backdrop no-print";
    bd.innerHTML = `
      <div class="cmd-palette-box">
        <input class="cmd-palette-input" id="cmdPaletteInput" placeholder="输入关键词搜索模板、数据集、页面或快捷命令… (↑↓选择 · Enter执行 · Esc关闭)" autocomplete="off" />
        <div class="cmd-palette-list" id="cmdPaletteList"></div>
      </div>
    `;
    document.body.appendChild(bd);
    const inp = bd.querySelector("#cmdPaletteInput");
    const listEl = bd.querySelector("#cmdPaletteList");
    let activeIdx = 0;

    const buildEntries = () => {
      const entries = [
        { label: "切换到：工作台", tag: "视图", kw: "workspace 工作台 首页", run: () => switchView("workspace") },
        { label: "切换到：运行预览", tag: "视图", kw: "preview 运行预览", run: () => switchView("preview") },
        { label: "切换到：表单设计器", tag: "视图", kw: "sheet 表单设计器 excel", run: () => switchView("sheetDesigner") },
        { label: "切换到：大屏设计器", tag: "视图", kw: "screen dashboard 大屏设计器 bi", run: () => switchView("screenDesigner") },
        { label: "切换到：文档设计器", tag: "视图", kw: "doc 文档设计器 word", run: () => switchView("docDesigner") },
        { label: "切换到：快速建站", tag: "视图", kw: "web site 快速建站 独立站 门户", run: () => switchView("webDesigner") },
        { label: "切换到：数据中心", tag: "视图", kw: "data 数据中心 数据集 数据源", run: () => switchView("dataCenter") },
        { label: "切换到：运维与调度", tag: "视图", kw: "ops 运维 调度 安全", run: () => switchView("ops") },
        { label: "✦ 打开 AI 浮动助手", tag: "AI", kw: "ai copilot 助手 对话", run: () => toggleAiFloatWindow(true) },
        { label: "打开 Python 语句公式 (=PY) 编辑器", tag: "公式", kw: "python py 公式 函数", run: async () => { await switchView("sheetDesigner"); sheetDesigner.openPythonFormulaModal(); } },
        { label: "打开模板中心", tag: "模板", kw: "gallery 模板中心", run: () => document.getElementById("btnTemplateGallery")?.click() },
        { label: "清理查询缓存", tag: "维护", kw: "cache 清理缓存", run: () => document.getElementById("btnWsClearCache")?.click() },
      ];
      (state.reports || []).slice(0, 60).forEach((r) => {
        entries.push({ label: `表单：${r.name}`, tag: r.code, kw: `report 表单 ${r.name} ${r.code}`, run: async () => { await switchView("sheetDesigner"); await sheetDesigner.populateSelector(r.id); } });
      });
      (state.dashboards || []).slice(0, 60).forEach((d) => {
        entries.push({ label: `大屏：${d.name}`, tag: d.code, kw: `dashboard 大屏 ${d.name} ${d.code}`, run: async () => { await switchView("screenDesigner"); await screenDesigner.populateSelector(d.id); } });
      });
      (state.documents || []).slice(0, 60).forEach((d) => {
        entries.push({ label: `文档：${d.name}`, tag: d.code, kw: `document 文档 ${d.name} ${d.code}`, run: async () => { await switchView("docDesigner"); await docDesigner.populateSelector(d.id); } });
      });
      (state.datasets || []).slice(0, 60).forEach((ds) => {
        entries.push({ label: `数据集：${ds.name}`, tag: ds.code, kw: `dataset 数据集 ${ds.name} ${ds.code}`, run: async () => { await switchView("dataCenter"); } });
      });
      return entries;
    };

    const allEntries = buildEntries();
    let curFiltered = allEntries.slice(0, 18);

    const renderList = () => {
      const q = (inp?.value || "").trim().toLowerCase();
      curFiltered = (q ? allEntries.filter((e) => (e.label + " " + e.kw).toLowerCase().includes(q)) : allEntries).slice(0, 18);
      if (activeIdx >= curFiltered.length) activeIdx = 0;
      listEl.innerHTML = curFiltered.length
        ? curFiltered
            .map((e, i) => `<button type="button" class="cmd-palette-item ${i === activeIdx ? "is-active" : ""}" data-cmd-i="${i}"><span>${e.label.replace(/</g, "&lt;")}</span><span class="cmd-palette-tag mono">${String(e.tag || "").replace(/</g, "&lt;")}</span></button>`)
            .join("")
        : `<div style="padding:12px;text-align:center;font-size:12px;color:var(--text-tertiary);">未找到匹配项</div>`;
    };
    const close = () => bd.remove();
    const execIdx = (i) => {
      const item = curFiltered[i];
      close();
      if (item && typeof item.run === "function") item.run();
    };

    renderList();
    inp?.focus();
    bd.addEventListener("mousedown", (ev) => { if (ev.target === bd) close(); });
    inp?.addEventListener("input", () => { activeIdx = 0; renderList(); });
    inp?.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); close(); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); activeIdx = (activeIdx + 1) % Math.max(1, curFiltered.length); renderList(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); activeIdx = (activeIdx - 1 + Math.max(1, curFiltered.length)) % Math.max(1, curFiltered.length); renderList(); }
      else if (ev.key === "Enter") { ev.preventDefault(); execIdx(activeIdx); }
    });
    listEl?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-cmd-i]");
      if (btn) execIdx(Number(btn.dataset.cmdI));
    });
  };

  document.getElementById("btnGlobalCmdPalette")?.addEventListener("click", openCmdPalette);
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && state.activeView !== "sheetDesigner" && state.activeView !== "docDesigner") {
      const tag = document.activeElement?.tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      openCmdPalette();
    }
  });
}

/** 工作台模板列表右键菜单 */
function initWorkspaceContextMenu() {
  const tbody = document.getElementById("wsTableBody");
  if (!tbody) return;
  tbody.addEventListener("contextmenu", (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    const actBtn = tr.querySelector("[data-act],[data-pt-act]");
    if (!actBtn) return;
    const id = Number(actBtn.dataset.id || 0);
    if (!id) return;
    e.preventDefault();
    const tab = state.wsTab;
    if (tab === "portals") {
      window.__openGlobalCtxMenu(e.clientX, e.clientY, [
        { label: "打开数据门户", onClick: () => tr.querySelector('[data-pt-act="preview"]')?.click() },
        { label: "编排门户页面", onClick: () => tr.querySelector('[data-pt-act="edit"]')?.click() },
        { sep: true },
        { label: "删除门户", danger: true, onClick: () => tr.querySelector('[data-pt-act="delete"]')?.click() },
      ]);
      return;
    }
    const targetType = tab === "reports" ? "report" : tab === "documents" ? "document" : "dashboard";
    const list = tab === "reports" ? state.reports : tab === "documents" ? state.documents : state.dashboards;
    const item = (list || []).find((x) => Number(x.id) === id);
    const favBtn = tr.querySelector("[data-ws-fav]");
    window.__openGlobalCtxMenu(e.clientX, e.clientY, [
      { label: "打开设计器", onClick: () => tr.querySelector('[data-act="design"]')?.click() },
      { label: "运行预览", onClick: () => tr.querySelector('[data-act="preview"]')?.click() },
      { label: item?.is_favorite ? "取消收藏置顶" : "★ 收藏置顶", onClick: () => favBtn?.click() },
      { sep: true },
      { label: "外链分享", onClick: () => tr.querySelector('[data-act="share"]')?.click() },
      { label: "切换业务场景", onClick: () => tr.querySelector('[data-act="scene"]')?.click() },
      { label: "复制副本", onClick: () => tr.querySelector('[data-act="clone"]')?.click() },
      {
        label: "复制模板编码",
        onClick: () => {
          if (item?.code) safeCopyText(item.code).then(() => showToast(`已复制编码 ${item.code}`, "ok")).catch(() => showToast("复制失败", "warn"));
        },
      },
      {
        label: "导出 JSON 模板",
        onClick: async () => {
          try {
            const full = targetType === "report" ? await api.getReport(id) : targetType === "document" ? await api.getDocument(id) : await api.getDashboard(id);
            const blob = new Blob([JSON.stringify(full, null, 2)], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = `${item?.code || targetType}_${id}.json`;
            a.click();
            showToast("已导出 JSON 模板", "ok");
          } catch (err) { showToast(err.message, "danger"); }
        },
      },
      { sep: true },
      { label: "删除模板", danger: true, onClick: () => tr.querySelector('[data-act="delete"]')?.click() },
    ]);
  });
}

/** 表单 / 文档设计器直达「📷 识图建表 / 📷 识图建文」快捷弹窗（支持选图 / 拖拽 / Ctrl+V 贴图） */
function openQuickPhotoImportModal(targetType) {
  const isDoc = targetType === "document";
  const label = isDoc ? "文档" : "表格";
  document.getElementById("quickPhotoImportModal")?.remove();
  const wrap = document.createElement("div");
  wrap.id = "quickPhotoImportModal";
  wrap.className = "modal-mask open";
  wrap.innerHTML = `
    <div class="modal-card" style="width:520px;max-width:94vw;">
      <div class="modal-head">
        <span>📷 AI 识图建${isDoc ? "文" : "表"}（支持选图 / 拖拽 / Ctrl+V 贴图）</span>
        <button type="button" class="btn btn-xs btn-ghost" id="qpiClose">✕</button>
      </div>
      <div class="modal-body" style="display:grid;gap:8px;">
        <div class="prop-grid" style="grid-template-columns:76px 1fr;">
          <label>参考截图</label>
          <input type="file" id="qpiFile" accept="image/png,image/jpeg,image/webp" class="ctrl-input" />
          <label>主题提示</label>
          <input class="ctrl-input" id="qpiPrompt" placeholder="${isDoc ? "可选：如 红头通知 / 月度经营分析报告" : "可选：如 部门预算执行明细表"}" />
        </div>
        <div id="qpiDrop" style="min-height:130px;max-height:220px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;color:var(--text-tertiary);font-size:12px;overflow:hidden;">
          <span>选择截图、拖入此处，或按 Ctrl+V 直接粘贴${label}截图</span>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-sm" id="qpiCancel">取消</button>
        <button type="button" class="btn btn-sm btn-primary" id="qpiRun">开始识图生成${label}</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  let dataUrl = "";
  const loadFile = (f) => {
    if (!f || !String(f.type || "").startsWith("image/")) return;
    if (f.size > 12 * 1024 * 1024) { showToast("图片体积不能超过 12MB", "err"); return; }
    const rd = new FileReader();
    rd.onload = () => {
      dataUrl = String(rd.result || "");
      wrap.querySelector("#qpiDrop").innerHTML = `<img src="${dataUrl}" style="max-height:210px;max-width:100%;object-fit:contain;" />`;
    };
    rd.readAsDataURL(f);
  };
  const onPaste = (ev) => {
    for (const it of (ev.clipboardData?.items || [])) {
      if (it.type && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        if (f) { loadFile(f); showToast("已从剪贴板粘贴截图", "ok"); break; }
      }
    }
  };
  window.addEventListener("paste", onPaste);
  const close = () => { window.removeEventListener("paste", onPaste); wrap.remove(); };
  wrap.querySelector("#qpiClose").onclick = close;
  wrap.querySelector("#qpiCancel").onclick = close;
  wrap.querySelector("#qpiFile").onchange = (ev) => loadFile(ev.target.files?.[0]);
  const dropEl = wrap.querySelector("#qpiDrop");
  dropEl.ondragover = (ev) => { ev.preventDefault(); dropEl.style.borderColor = "var(--accent,#38BDF8)"; };
  dropEl.ondragleave = () => { dropEl.style.borderColor = "var(--border-subtle)"; };
  dropEl.ondrop = (ev) => {
    ev.preventDefault();
    dropEl.style.borderColor = "var(--border-subtle)";
    const f = ev.dataTransfer?.files?.[0];
    if (f) loadFile(f);
  };
  wrap.querySelector("#qpiRun").onclick = async () => {
    if (!dataUrl) { showToast("请先选择、拖入或粘贴参考截图", "err"); return; }
    const btn = wrap.querySelector("#qpiRun");
    btn.disabled = true;
    btn.textContent = "识图生成中…";
    try {
      const res = await api.aiFromScreenshot({
        image_base64: dataUrl,
        prompt: wrap.querySelector("#qpiPrompt").value.trim(),
        target_type: targetType,
        scene_code: state.activeScene || "general",
      });
      close();
      await loadAllMeta();
      const eng = res.engine_used === "vlm" ? "多模态 VLM" : "本地 CV v2";
      showToast(`已识图生成${label}「${res.title}」（${eng}）`, "ok");
      if (isDoc) {
        await switchView("docDesigner");
        await docDesigner.populateSelector(res.id);
      } else {
        await switchView("sheetDesigner");
        await sheetDesigner.populateSelector(res.id);
      }
    } catch (err) {
      showToast(err?.message || "识图生成失败", "err");
      btn.disabled = false;
      btn.textContent = `开始识图生成${label}`;
    }
  };
}
document.getElementById("btnRptPhotoImport")?.addEventListener("click", () => openQuickPhotoImportModal("report"));
document.getElementById("btnDocPhotoImport")?.addEventListener("click", () => openQuickPhotoImportModal("document"));

bootstrap();

/* === QINLING_UNIFIED_PREFS_START === */
/* 全平台统一「语言 + 界面风格」偏好切换控件（14 套标准主题 + 中/英/俄三语 + 跨 iframe 联动） */
(function (global) {
  "use strict";

  const THEMES = [
    // 浅色 6 套
    { id: "minimalist-light", group: "light", bg: "#F8FAFC", accent: "#2563EB", zh: "极简明亮", en: "Light", ru: "Светлая" },
    { id: "arctic-frost",     group: "light", bg: "#F0F9FF", accent: "#0284C7", zh: "极地冰霜", en: "Arctic", ru: "Арктика" },
    { id: "warm-paper",       group: "light", bg: "#FAF8F5", accent: "#B45309", zh: "暖纸阅读", en: "Warm", ru: "Тёплая" },
    { id: "slate-daylight",   group: "light", bg: "#F1F5F9", accent: "#4F46E5", zh: "岩灰日光", en: "Daylight", ru: "Дневная" },
    { id: "bento-grid",       group: "light", bg: "#F5F5F7", accent: "#0071E3", zh: "便当网格", en: "Bento", ru: "Бенто" },
    { id: "editorial",        group: "light", bg: "#FDFBF7", accent: "#1C1917", zh: "编辑杂志", en: "Editorial", ru: "Журнал" },
    // 暗色 8 套
    { id: "precision-dark",   group: "dark",  bg: "#0B0F19", accent: "#38BDF8", zh: "精密暗黑", en: "Dark", ru: "Тёмная" },
    { id: "ocean-slate",      group: "dark",  bg: "#0C1929", accent: "#22D3EE", zh: "深海蓝灰", en: "Ocean", ru: "Океан" },
    { id: "nord-dark",        group: "dark",  bg: "#242933", accent: "#88C0D0", zh: "北欧霜夜", en: "Nord", ru: "Норд" },
    { id: "industrial-amber", group: "dark",  bg: "#141210", accent: "#F59E0B", zh: "工业琥珀", en: "Amber", ru: "Янтарь" },
    { id: "glassmorphism",    group: "dark",  bg: "#0F172A", accent: "#60A5FA", zh: "极光毛玻璃", en: "Glass", ru: "Стекло" },
    { id: "sci-fi-cyan",      group: "dark",  bg: "#071022", accent: "#67E8F9", zh: "星际青岚", en: "Sci-Fi Cyan", ru: "Неон-циан" },
    { id: "sci-fi-purple",    group: "dark",  bg: "#090614", accent: "#C084FC", zh: "幻紫星云", en: "Sci-Fi Purple", ru: "Неон-пурпур" },
    { id: "sci-fi-matrix",    group: "dark",  bg: "#06120B", accent: "#34D399", zh: "矩阵翠绿", en: "Matrix", ru: "Матрица" },
  ];

  const THEME_MAP = Object.fromEntries(THEMES.map((t) => [t.id, t]));
  const THEME_ALIASES = {
    "ethereal-scifi": "sci-fi-cyan",
    "ethereal-aurora": "sci-fi-cyan",
    "celestial-aurora": "sci-fi-cyan",
    "celestial-mist": "arctic-frost",
    "sci-fi": "sci-fi-cyan",
    "neo-brutalism": "minimalist-light",
    "nordic-frost": "arctic-frost",
    "blueprint-light": "slate-daylight",
    "obsidian-amber": "industrial-amber",
    "nord-slate": "nord-dark",
    "sci-fi-crimson": "sci-fi-purple",
    "light": "minimalist-light",
    "dark": "precision-dark",
  };

  const LANGS = [
    { id: "zh-CN", label: "中文", code: "中" },
    { id: "en-US", label: "EN",   code: "EN" },
    { id: "ru-RU", label: "RU",   code: "RU" },
  ];

  const LABELS = {
    "zh-CN": { title: "语言与界面风格", light: "浅色", dark: "暗色" },
    "en-US": { title: "Language & Theme", light: "Light", dark: "Dark" },
    "ru-RU": { title: "Язык и тема", light: "Светлые", dark: "Тёмные" },
  };

  function normalizeTheme(id, fallback = "precision-dark") {
    const raw = String(id || "").trim();
    if (THEME_MAP[raw]) return raw;
    if (THEME_ALIASES[raw]) return THEME_ALIASES[raw];
    return THEME_MAP[fallback] ? fallback : "precision-dark";
  }

  function normalizeLang(lang, fallback = "zh-CN") {
    const raw = String(lang || "").trim();
    if (raw === "zh-CN" || raw === "en-US" || raw === "ru-RU") return raw;
    if (raw.toLowerCase().startsWith("en")) return "en-US";
    if (raw.toLowerCase().startsWith("ru")) return "ru-RU";
    if (raw.toLowerCase().startsWith("zh")) return "zh-CN";
    return fallback;
  }

  function ensureStyle() {
    if (document.getElementById("ql-prefs-style")) return;
    const style = document.createElement("style");
    style.id = "ql-prefs-style";
    style.textContent = `
.ql-prefs-mount{display:inline-flex;align-items:center;position:relative;flex-shrink:0}
.ql-prefs-btn{display:inline-flex !important;align-items:center !important;gap:5px !important;height:28px !important;min-height:28px !important;padding:0 8px !important;margin:0 !important;border-radius:6px !important;border:1px solid var(--border-color,rgba(148,163,184,0.26)) !important;background:var(--bg-subtle,rgba(148,163,184,0.12)) !important;color:var(--text-primary,inherit) !important;font:600 12px/1 var(--font-ui,var(--font-sans,"Inter","Microsoft YaHei",system-ui,sans-serif)) !important;cursor:pointer !important;white-space:nowrap !important;box-shadow:none !important;transition:border-color 140ms ease,background 140ms ease,color 140ms ease !important}
.ql-prefs-btn:hover,.ql-prefs-btn[aria-expanded="true"]{border-color:var(--accent,#38BDF8) !important;color:var(--accent,#38BDF8) !important;background:var(--bg-hover,rgba(56,189,248,0.12)) !important}
.ql-prefs-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;box-shadow:0 0 0 2px rgba(148,163,184,0.22)}
.ql-prefs-globe{width:14px;height:14px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;opacity:.88}
.ql-prefs-code{font-size:11.5px;font-weight:600;letter-spacing:.02em;min-width:14px;text-align:center}
.ql-prefs-caret{width:11px;height:11px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;opacity:.65;transition:transform 150ms ease}
.ql-prefs-btn[aria-expanded="true"] .ql-prefs-caret{transform:rotate(180deg);opacity:1}
.ql-prefs-pop{position:fixed;z-index:99999;width:276px;max-width:calc(100vw - 16px);padding:8px;border-radius:10px;border:1px solid var(--border-strong,var(--border-color,rgba(148,163,184,0.28)));background:var(--bg-surface-solid,var(--bg-surface,#111827));color:var(--text-primary,#F8FAFC);box-shadow:0 16px 40px rgba(2,6,23,0.42);backdrop-filter:blur(14px);font-family:var(--font-ui,var(--font-sans,"Inter","Microsoft YaHei",system-ui,sans-serif));box-sizing:border-box}
.ql-prefs-pop[hidden]{display:none !important}
.ql-prefs-lang{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;padding:3px;border-radius:7px;background:var(--bg-subtle,rgba(148,163,184,0.12));margin-bottom:8px}
.ql-prefs-lang-btn{height:26px !important;min-height:26px !important;padding:0 4px !important;margin:0 !important;border:0 !important;border-radius:5px !important;background:transparent !important;color:var(--text-secondary,#94A3B8) !important;font:600 12px/1 inherit !important;cursor:pointer !important;box-shadow:none !important;transition:background 120ms ease,color 120ms ease !important}
.ql-prefs-lang-btn:hover{color:var(--text-primary,#F8FAFC) !important;background:rgba(148,163,184,0.14) !important}
.ql-prefs-lang-btn.is-active{background:var(--accent,#38BDF8) !important;color:var(--accent-contrast,#0B0F19) !important}
.ql-prefs-group-lbl{font-size:10.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text-tertiary,var(--text-secondary,#94A3B8));padding:4px 2px 4px;line-height:1.2}
.ql-prefs-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;margin-bottom:6px}
.ql-prefs-grid:last-of-type{margin-bottom:0}
.ql-prefs-item{display:flex !important;align-items:center !important;gap:6px !important;height:28px !important;min-height:28px !important;padding:0 7px !important;margin:0 !important;border-radius:6px !important;border:1px solid var(--border-color,rgba(148,163,184,0.2)) !important;background:var(--bg-subtle,rgba(148,163,184,0.08)) !important;color:var(--text-primary,#F8FAFC) !important;font:500 11.5px/1 inherit !important;text-align:left !important;cursor:pointer !important;overflow:hidden !important;box-shadow:none !important;transition:border-color 120ms ease,background 120ms ease !important}
.ql-prefs-item:hover{border-color:var(--accent,#38BDF8) !important}
.ql-prefs-item.is-active{border-color:var(--accent,#38BDF8) !important;background:var(--bg-selected,rgba(56,189,248,0.16)) !important;font-weight:600 !important}
.ql-prefs-sw{display:inline-flex;align-items:center;flex-shrink:0;gap:1px}
.ql-prefs-sw i{display:inline-block;width:9px;height:9px;border-radius:50%;border:1px solid rgba(148,163,184,0.35)}
.ql-prefs-sw i:last-child{margin-left:-3px}
.ql-prefs-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.ql-prefs-foot{margin-top:7px;padding-top:7px;border-top:1px solid var(--border-color,rgba(148,163,184,0.2));display:flex;align-items:center;gap:6px;flex-wrap:wrap}
html[data-ql-embedded="1"] .ql-prefs-mount,
html[data-ql-embedded="1"] #portal-ai-btn,
html[data-ql-embedded="1"] #open-ai-assistant,
html[data-ql-embedded="1"] .pas-ai-trigger-btn,
html[data-ql-embedded="1"] .pas-ai-fab,
html[data-ql-embedded="1"] #topbarAiAssistantBtn,
html[data-ql-embedded="1"] #aiAssistantBtn,
html[data-ql-embedded="1"] #aiFabBtn,
html[data-ql-embedded="1"] #btn-ai-assist,
html[data-ql-embedded="1"] #ai-assistant-fab,
html[data-ql-embedded="1"] #aiFabWrap,
html[data-ql-embedded="1"] #topbar-ai-assistant,
html[data-ql-embedded="1"] .polar-ai-trigger,
html[data-ql-embedded="1"] .polar-ai-fab,
html[data-ql-embedded="1"] #polarAiFab{display:none !important}
`;
    document.head.appendChild(style);
  }

  function detectEmbedded() {
    let embedded = false;
    try { embedded = window.self !== window.top; } catch (_) { embedded = true; }
    if (embedded) document.documentElement.dataset.qlEmbedded = "1";
    else delete document.documentElement.dataset.qlEmbedded;
    return embedded;
  }

  function mount(opts) {
    ensureStyle();
    detectEmbedded();
    const mountEl = typeof opts.mountEl === "string" ? document.querySelector(opts.mountEl) : opts.mountEl;
    if (!mountEl) return null;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ql-prefs-btn";
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML =
      '<span class="ql-prefs-dot" aria-hidden="true"></span>' +
      '<svg class="ql-prefs-globe" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>' +
      '<span class="ql-prefs-code">中</span>' +
      '<svg class="ql-prefs-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

    mountEl.innerHTML = "";
    mountEl.classList.add("ql-prefs-mount");
    mountEl.appendChild(btn);

    const pop = document.createElement("div");
    pop.className = "ql-prefs-pop";
    pop.setAttribute("role", "dialog");
    pop.hidden = true;
    document.body.appendChild(pop);

    const getCurLang = () => normalizeLang(opts.getLang ? opts.getLang() : document.documentElement.lang);
    const getCurTheme = () => normalizeTheme(opts.getTheme ? opts.getTheme() : document.documentElement.getAttribute("data-theme"));

    function themeLabel(t, lang) {
      if (lang === "en-US") return t.en;
      if (lang === "ru-RU") return t.ru;
      return t.zh;
    }

    function render() {
      const lang = getCurLang();
      const theme = getCurTheme();
      const tMeta = THEME_MAP[theme] || THEMES[0];
      const lbl = LABELS[lang] || LABELS["zh-CN"];
      const lObj = LANGS.find((x) => x.id === lang) || LANGS[0];

      btn.title = `${lbl.title} · ${themeLabel(tMeta, lang)} / ${lObj.label}`;
      btn.querySelector(".ql-prefs-dot").style.background = tMeta.accent;
      btn.querySelector(".ql-prefs-code").textContent = lObj.code;

      const lightHtml = THEMES.filter((t) => t.group === "light").map((t) =>
        `<button type="button" class="ql-prefs-item${t.id === theme ? " is-active" : ""}" data-ql-theme="${t.id}" title="${themeLabel(t, lang)}">` +
        `<span class="ql-prefs-sw"><i style="background:${t.bg}"></i><i style="background:${t.accent}"></i></span>` +
        `<span class="ql-prefs-name">${themeLabel(t, lang)}</span></button>`
      ).join("");
      const darkHtml = THEMES.filter((t) => t.group === "dark").map((t) =>
        `<button type="button" class="ql-prefs-item${t.id === theme ? " is-active" : ""}" data-ql-theme="${t.id}" title="${themeLabel(t, lang)}">` +
        `<span class="ql-prefs-sw"><i style="background:${t.bg}"></i><i style="background:${t.accent}"></i></span>` +
        `<span class="ql-prefs-name">${themeLabel(t, lang)}</span></button>`
      ).join("");

      const langHtml = LANGS.map((l) =>
        `<button type="button" class="ql-prefs-lang-btn${l.id === lang ? " is-active" : ""}" data-ql-lang="${l.id}">${l.label}</button>`
      ).join("");

      const foot = typeof opts.renderFooter === "function" ? opts.renderFooter(lang, theme) : "";
      pop.innerHTML =
        `<div class="ql-prefs-lang" role="group" aria-label="Language">${langHtml}</div>` +
        `<div class="ql-prefs-group-lbl">${lbl.light}</div><div class="ql-prefs-grid">${lightHtml}</div>` +
        `<div class="ql-prefs-group-lbl">${lbl.dark}</div><div class="ql-prefs-grid">${darkHtml}</div>` +
        (foot ? `<div class="ql-prefs-foot">${foot}</div>` : "");

      if (typeof opts.onFooterMounted === "function") opts.onFooterMounted(pop, close);
    }

    function position() {
      const r = btn.getBoundingClientRect();
      const popW = 276;
      let left = r.right - popW;
      if (left < 8) left = 8;
      if (left + popW > window.innerWidth - 8) left = Math.max(8, window.innerWidth - popW - 8);
      let top = r.bottom + 6;
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
      const pr = pop.getBoundingClientRect();
      if (pr.bottom > window.innerHeight - 8) {
        top = Math.max(8, r.top - pr.height - 6);
        pop.style.top = `${Math.round(top)}px`;
      }
    }

    function open() {
      render();
      pop.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      position();
    }

    function close() {
      if (pop.hidden) return;
      pop.hidden = true;
      btn.setAttribute("aria-expanded", "false");
    }

    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (pop.hidden) open();
      else close();
    });

    pop.addEventListener("click", (ev) => {
      const lBtn = ev.target?.closest?.("[data-ql-lang]");
      if (lBtn) {
        ev.stopPropagation();
        const nextLang = lBtn.getAttribute("data-ql-lang");
        if (opts.setLang) opts.setLang(nextLang, { source: "user" });
        render();
        return;
      }
      const tBtn = ev.target?.closest?.("[data-ql-theme]");
      if (tBtn) {
        ev.stopPropagation();
        const nextTheme = tBtn.getAttribute("data-ql-theme");
        if (opts.setTheme) opts.setTheme(nextTheme, { source: "user" });
        render();
      }
    });

    document.addEventListener("click", (ev) => {
      if (pop.hidden) return;
      if (!pop.contains(ev.target) && !btn.contains(ev.target)) close();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") close();
    });
    window.addEventListener("resize", () => { if (!pop.hidden) position(); });

    if (opts.listenMessage !== false) {
      window.addEventListener("message", (ev) => {
        const data = ev?.data;
        if (!data || data.type !== "qinling:sync-prefs") return;
        if (data.theme && opts.setTheme) {
          const nt = normalizeTheme(data.theme, getCurTheme());
          if (nt !== getCurTheme()) opts.setTheme(nt, { source: "portal" });
        }
        if (data.lang && opts.setLang) {
          const nl = normalizeLang(data.lang, getCurLang());
          if (nl !== getCurLang()) opts.setLang(nl, { source: "portal" });
        }
        render();
      });
    }

    render();
    return { sync: render, open, close, btn, pop };
  }

  global.QinlingPrefs = { THEMES, THEME_MAP, THEME_ALIASES, LANGS, normalizeTheme, normalizeLang, mount };
})(window);

(function mountReportUnifiedPrefs() {
  function boot() {
    if (!window.QinlingPrefs) return;
    const oldBtn = document.getElementById("btnPrefsToggle");
    const oldPop = document.getElementById("uiPrefsPopover");
    const parent = oldBtn?.parentElement || document.querySelector(".topbar-actions, .topbar-right");
    if (!parent || parent.querySelector(".ql-prefs-mount")) return;
    if (oldBtn) oldBtn.style.display = "none";
    if (oldPop) oldPop.style.display = "none";
    const host = document.createElement("div");
    host.className = "ql-prefs-mount";
    if (oldBtn) parent.insertBefore(host, oldBtn);
    else parent.appendChild(host);

    const setT = (next) => {
      const nt = window.QinlingPrefs.normalizeTheme(next, "minimalist-light");
      const sel = document.getElementById("themeSelect");
      if (sel) sel.value = nt;
      if (typeof applyTheme === "function") applyTheme(nt);
      else {
        document.documentElement.setAttribute("data-theme", nt);
        try { localStorage.setItem("report_theme", nt); } catch (_) {}
      }
    };
    const setL = (next) => {
      const nl = window.QinlingPrefs.normalizeLang(next, "zh-CN");
      if (typeof setLang === "function") setLang(nl);
      document.documentElement.lang = nl;
      if (typeof applyI18nDOM === "function") applyI18nDOM();
      if (typeof rerenderActiveForLang === "function") rerenderActiveForLang();
    };
    const widget = window.QinlingPrefs.mount({
      mountEl: host,
      getTheme: () => document.documentElement.getAttribute("data-theme") || localStorage.getItem("report_theme") || "minimalist-light",
      setTheme: setT,
      getLang: () => (typeof getLang === "function" ? getLang() : document.documentElement.lang || "zh-CN"),
      setLang: setL,
    });
    window.addEventListener("report:theme-changed", () => widget?.sync());
  }
  const run = () => { boot(); setTimeout(boot, 180); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true });
  else run();
})();
/* === QINLING_UNIFIED_PREFS_END === */
