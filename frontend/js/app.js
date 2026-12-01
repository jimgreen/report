/**
 * Report V3.0 前端主控入口：
 * 管理全局视图路由、工作台智能生成、版本历史回滚、带密码分享、轻量登录态与运维调度中心。
 */

import { api, showToast, openQuickImportTableModal, openRebindDatasetModal } from "./api.js";
import { ScreenDesigner } from "./designer_screen.js";
import { DataCenterUI } from "./datasource_ui.js";
import { DocDesigner } from "./designer_doc.js";
import { SheetDesigner } from "./designer_sheet.js";
import { applyI18nDOM, getLang, setLang, t } from "./i18n.js";
import { OpsUI } from "./ops_ui.js";
import { PreviewUI } from "./preview_ui.js";

const state = {
  activeView: "workspace",
  wsTab: "reports",
  wsFilter: "",
  scenes: [],
  activeScene: localStorage.getItem("report_active_scene") || "general",
  reports: [],
  dashboards: [],
  documents: [],
  datasets: [],
  datasources: [],
  dictionaries: [],
  user: { username: "guest", role: "admin", mode: "dev" },
};

// ======================== 通用模态框（确认 / 新建 / 分享 / 版本 / 登录 / 智能生成） ========================

function closeModal() {
  const modal = document.getElementById("appModal");
  modal.classList.remove("open");
  modal.querySelector(".modal-box")?.classList.remove("modal-wide");
}

function openModal(title, bodyHtml, footHtml, opts = {}) {
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  document.getElementById("modalFoot").innerHTML = footHtml;
  const modal = document.getElementById("appModal");
  modal.querySelector(".modal-box")?.classList.toggle("modal-wide", Boolean(opts.wide));
  modal.classList.add("open");
}

function confirmDanger(title, message, onConfirm) {
  openModal(
    title,
    `<div style="font-size:13px;color:var(--text-primary);">${message}</div>`,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-danger" id="mdlConfirm">${t("act.confirm")}</button>`
  );
  const cancelBtn = document.getElementById("mdlCancel");
  cancelBtn.focus();
  cancelBtn.addEventListener("click", closeModal);
  document.getElementById("mdlConfirm").addEventListener("click", async () => { closeModal(); await onConfirm(); });
}

function openShareModal(targetType, targetId) {
  openModal(
    t("modal.shareTitle"),
    `
      <div class="prop-grid" style="grid-template-columns:92px 1fr;">
        <label>有效期(小时)</label><input type="number" class="ctrl-input mono" id="shHours" value="168" min="1" />
        <label>提取码</label><input class="ctrl-input mono" id="shPasscode" placeholder="可选，如 8866" maxlength="32" />
        <label>访问密码</label><input type="password" class="ctrl-input" id="shPwd" placeholder="可选" />
        <label>最大查看次数</label><input type="number" class="ctrl-input mono" id="shMaxViews" value="0" min="0" placeholder="0 = 不限" />
        <label>允许导出</label><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="shAllowExport" checked /> 允许下载 Excel/PDF/Word</label>
        <label>防泄密水印</label><input class="ctrl-input" id="shWm" placeholder="Report Internal" />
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
      const share = await api.createShare(
        targetType, targetId,
        Number(document.getElementById("shHours").value) || 168,
        document.getElementById("shPwd").value,
        document.getElementById("shWm").value,
        { passcode, max_views: maxViews, allow_export: allowExport }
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
      await navigator.clipboard?.writeText(passcode ? `${fullUrl} 提取码:${passcode}` : fullUrl).catch(() => {});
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
  document.querySelector(`.draft-recovery-bar[data-draft-key="${kind}:${id}"]`)?.remove();
}

function saveLocalDraft(kind, id, name, cfg) {
  if (!kind || !id || !cfg) return;
  try {
    const raw = JSON.stringify({ kind, id, name: name || "", ts: Date.now(), config: cfg });
    if (raw.length > 1_800_000) return;
    localStorage.setItem(draftStorageKey(kind, id), raw);
  } catch { /* ignore QuotaExceededError */ }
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
        try {
          const detail = await api.getVersionDetail(Number(btn.dataset.vdiff));
          const curCfg = targetType === "report"
            ? sheetDesigner.report?.config
            : targetType === "dashboard"
            ? screenDesigner.dashboard?.config
            : docDesigner.config;
          openModal(
            `版本差异对比 (v${detail.version_no})`,
            buildVersionDiffHtml(targetType, detail, curCfg),
            `<button class="btn" id="mdlDiffBack">返回版本列表</button><button class="btn btn-primary" id="mdlCancel">${t("act.cancel")}</button>`,
            { wide: true }
          );
          document.getElementById("mdlCancel")?.addEventListener("click", closeModal);
          document.getElementById("mdlDiffBack")?.addEventListener("click", () => openVersionsModal(targetType, targetId, onRestored));
        } catch (err) { showToast(err.message, "danger"); }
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
        <label>User</label><input class="ctrl-input mono" id="lgUser" value="admin" />
        <label>Pass</label><input type="password" class="ctrl-input" id="lgPass" value="admin123" />
      </div>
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
  try { dataCenterUI?.renderSceneSelect?.(); dataCenterUI?.renderDatasetList?.(); } catch { /* ignore */ }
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
    const [ov, scenes, reports, dashboards, documents, datasets, datasources, dictionaries, portals, geoMaps, fonts, recycleItems] = await Promise.all([
      api.overview(), api.listScenes().catch(() => []), api.listReports(), api.listDashboards(), api.listDocuments(), api.listDatasets(), api.listDatasources(), api.listDictionaries(),
      api.listPortals().catch(() => []), api.listGeoMaps().catch(() => []), api.listFonts().catch(() => []), api.listRecycleBin().catch(() => []),
    ]);
    state.scenes = Array.isArray(scenes) ? scenes : [];
    if (state.scenes.length && !state.scenes.some((s) => s.code === state.activeScene)) {
      state.activeScene = state.scenes.some((s) => s.code === "general") ? "general" : state.scenes[0].code;
      try { localStorage.setItem("report_active_scene", state.activeScene); } catch { /* ignore */ }
    }
    state.reports = reports;
    state.dashboards = dashboards;
    state.documents = documents;
    state.datasets = datasets;
    state.datasources = datasources;
    state.dictionaries = dictionaries;
    state.portals = portals || [];
    state.geoMaps = geoMaps || [];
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

function openAiGenerateModal() {
  openModal(
    "AI 一句话生成（表单 / 大屏 / 文档 / 三端套件）",
    `
      <div class="prop-grid" style="grid-template-columns:76px 1fr;">
        <label>目标类型</label>
        <select class="ctrl-select" id="aiGenType">
          <option value="auto">智能自动识别</option>
          <option value="dashboard">BI 监控大屏</option>
          <option value="report">分析/填报表单</option>
          <option value="document">自动分析文档</option>
          <option value="suite">三端协同套件</option>
        </select>
        <label>业务描述</label>
        <textarea class="ctrl-textarea" id="aiGenPrompt" rows="3" placeholder="例：根据月度KPI和区域汇总生成一个经营监控大屏 / 生成一份部门预算在线填报表单 / 生成季度营收分析报告"></textarea>
      </div>
    `,
    `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
     <button class="btn btn-primary" id="mdlAiGenOk">立即生成</button>`
  );
  document.getElementById("mdlCancel").addEventListener("click", closeModal);
  document.getElementById("mdlAiGenOk").addEventListener("click", async () => {
    const prompt = document.getElementById("aiGenPrompt").value.trim();
    if (!prompt) { showToast("请输入业务描述", "warn"); return; }
    const target_type = document.getElementById("aiGenType").value;
    try {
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
    } catch (err) { showToast(err.message, "danger"); }
  });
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
          ${(state.scenes || []).map((s) => `<option value="${s.code}" ${s.code === curSc ? "selected" : ""}>${s.icon || "📁"} ${s.name} (${s.code})</option>`).join("")}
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

const SCENE_ICON_FALLBACK = {
  general: "📁",
  power_grid: "⚡",
  microgrid: "☀️",
  city_energy: "🏙️",
  zero_carbon: "🌿",
  antarctic_cluster: "🧊",
  antarctic_qinling: "🏔️",
};

function renderSceneSidebar() {
  const box = document.getElementById("wsSceneList");
  if (!box) return;
  const scenes = state.scenes || [];
  const iconOf = (s) => s.icon || SCENE_ICON_FALLBACK[s.code] || "📁";
  const curObj = scenes.find((s) => s.code === state.activeScene);
  const tagEl = document.getElementById("wsCurSceneTag");
  if (tagEl && curObj) tagEl.textContent = `${iconOf(curObj)} ${curObj.name}`;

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
        <span class="ws-scene-ico">${iconOf(s)}</span>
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
        <td style="font-weight:600;"><button type="button" class="ws-star-btn${item.is_favorite ? " is-fav" : ""}" data-ws-fav="${item.id}" title="${item.is_favorite ? "取消收藏" : "收藏置顶"}">${item.is_favorite ? "★" : "☆"}</button>${item.name}</td>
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
      <td style="font-weight:600;" title="${item.name}"><button type="button" class="ws-star-btn${item.is_favorite ? " is-fav" : ""}" data-ws-fav="${item.id}" title="${item.is_favorite ? "取消收藏" : "收藏置顶"}">${item.is_favorite ? "★" : "☆"}</button>${item.name}${item.mode === "template" ? ` <span class="badge badge-ok" style="margin-left:4px;">Word母版</span>` : ""}</td>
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
    else { sheetDesigner.renderDatasetTree(); sheetDesigner.renderSceneTemplateTree(); }
  } else if (viewName === "screenDesigner") {
    screenDesigner.init();
    if (!screenDesigner.dashboard) await screenDesigner.populateSelector();
    else { screenDesigner.renderAll(); screenDesigner.renderSceneTemplateTree(); }
  } else if (viewName === "helpManual") {
    const iframe = document.getElementById("helpManualIframe");
    if (iframe && (!iframe.src || iframe.src === "about:blank")) {
      iframe.src = `/help?embed=1&t=${Date.now()}`;
    }
  } else if (viewName === "docDesigner") {
    await docDesigner.init();
  } else if (viewName === "dataCenter") {
    dataCenterUI.init();
    dataCenterUI.render();
  } else if (viewName === "ops") {
    await opsUI.refresh();
  } else if (viewName === "preview") {
    if (!previewUI.mode && state.reports.length) await previewUI.openReport(state.reports[0].id);
  }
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
        b.classList.toggle("active", b.dataset.sbMode === mode);
      });
      if (resizer) {
        resizer.setAttribute("aria-expanded", String(!hidden));
        resizer.textContent = hidden ? "›" : "‹";
      }
      const isVisible = mode === "docked" ? !hidden : floatOpen && !hidden;
      topToggleBtn?.classList.toggle("is-active", isVisible);

      localStorage.setItem(W_KEY, String(lastW));
      localStorage.setItem(M_KEY, mode);
      localStorage.setItem(H_KEY, hidden ? "1" : "0");

      if (state.activeView === "screenDesigner" && screenDesigner.dashboard && screenDesigner.zoomMode === "fit") {
        requestAnimationFrame(() => screenDesigner.applyCanvasScale());
      }
    };
    applyState();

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
      getZoom: () => Number(screenDesigner.zoomScale || 1),
      setZoom: (z) => {
        screenDesigner.zoomMode = String(z);
        screenDesigner.zoomScale = z;
        const sel = document.getElementById("biZoomSelect");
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
        const cvs = document.getElementById("biCanvas");
        if (cvs) {
          cvs.style.transform = `scale(${z})`;
          cvs.style.transformOrigin = "top left";
        }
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
    const applyZoomClamped = (nextZ) => {
      const clamped = Math.max(0.4, Math.min(2.2, Math.round(nextZ * 20) / 20));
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

    // 滚轮缩放：按住 Ctrl（或漫游模式开启时直接滚轮）执行平滑缩放
    vp.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey && !panMode) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.1 : -0.1;
      applyZoomClamped(cfg.getZoom() + step);
    }, { passive: false });

    // 页面漫游拖拽（鼠标中键 / 漫游模式左键 / 空格+左键）
    vp.addEventListener("mousedown", (e) => {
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
  if (state.activeView === "screenDesigner" && screenDesigner.dashboard) screenDesigner.renderAll();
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
          <option value="all">全部模板 + 全部数据集 + 字典 + 地图</option>
          <option value="tab">仅当前页签全部模板 + 依赖数据集</option>
        </select>
        <label>附带内容</label>
        <div style="display:flex;gap:12px;align-items:center;font-size:12px;">
          <label><input type="checkbox" id="pkgIncDs" checked /> 数据集</label>
          <label><input type="checkbox" id="pkgIncDict" checked /> 字典</label>
          <label><input type="checkbox" id="pkgIncGeo" checked /> 地图</label>
          <label><input type="checkbox" id="pkgIncFont" /> 字体</label>
        </div>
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
          include_datasets: !!document.getElementById("pkgIncDs")?.checked,
          include_dictionaries: !!document.getElementById("pkgIncDict")?.checked,
          include_geomaps: !!document.getElementById("pkgIncGeo")?.checked,
          include_fonts: !!document.getElementById("pkgIncFont")?.checked,
        });
        closeModal();
        showToast("已导出 .rpkg.zip 迁移包", "ok");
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
    const dsOpts = [`<option value="">默认 SQLite 示例库</option>`]
      .concat((state.datasources || []).map((s) => `<option value="${s.id}">${s.name} (${s.type})</option>`))
      .join("");
    openModal(
      "导入跨环境迁移包 (.rpkg.zip)",
      `<div style="display:flex;flex-direction:column;gap:8px;font-size:12px;">
        <div>文件：<b>${file.name}</b> <span class="mono" style="color:var(--text-secondary);">(${inspectInfo.exported_at || ""})</span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-accent">表单 ${c.reports || 0}</span>
          <span class="badge badge-accent">大屏 ${c.dashboards || 0}</span>
          <span class="badge badge-accent">文档 ${c.documents || 0}</span>
          <span class="badge badge-accent">门户 ${c.portals || 0}</span>
          <span class="badge badge-ok">数据集 ${c.datasets || 0}</span>
          <span class="badge">字典 ${c.dictionaries || 0}</span>
          <span class="badge">地图 ${c.geo_maps || 0}</span>
          <span class="badge">字体 ${c.fonts || 0}</span>
        </div>
        <div class="prop-grid" style="grid-template-columns:104px 1fr;">
          <label>目标数据源映射</label>
          <select class="ctrl-select" id="pkgTargetDsSel">${dsOpts}</select>
          <label>冲突处理策略</label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="pkgImportOverwrite" /> 若编码 (code) 已存在，强制覆盖更新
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
        const res = await api.importPackage(file, overwrite, dsId);
        const s = res.summary || {};
        closeModal();
        await loadAllMeta();
        showToast(`导入完成：表单 ${s.reports || 0} / 大屏 ${s.dashboards || 0} / 文档 ${s.documents || 0} / 数据集 ${s.datasets || 0}（跳过 ${s.skipped || 0}）`, "ok");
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
  document.getElementById("btnAiGenerate")?.addEventListener("click", () => openAiGenerateModal());
  document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
  document.getElementById("btnAuthToggle").addEventListener("click", () => {
    if (state.user.authenticated) {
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

  // 嵌入集成模式（?embed=1&embedType=...&embedId=...&hideToolbar=1&mobile=1&token=...&p_xxx=...）
  const urlQs = new URLSearchParams(window.location.search);
  const urlTok = urlQs.get("token");
  if (urlTok) {
    localStorage.setItem("report_token", urlTok);
    await refreshAuthUI();
  }
  if (urlQs.get("mobile") === "1" || window.innerWidth < 768) {
    document.body.classList.add("mobile-mode");
  }
  window.addEventListener("message", async (ev) => {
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
    }
  });
  if (urlQs.get("embed") === "1") {
    document.body.classList.add("embed-mode");
    if (urlQs.get("hideToolbar") === "1") document.body.classList.add("hide-toolbar");
    const etype = urlQs.get("embedType") || "report";
    const eid = Number(urlQs.get("embedId") || 0);
    const initParams = {};
    urlQs.forEach((v, k) => { if (k.startsWith("p_")) initParams[k.slice(2)] = v; });
    await switchView("preview");
    if (etype === "dashboard" && eid) await previewUI.openDashboard(eid, null, "");
    else if (etype === "document" && eid) await previewUI.openDocument(eid, null, initParams, "");
    else if (etype === "portal" && eid) await previewUI.openPortal(eid);
    else if (eid) await previewUI.openReport(eid, null, initParams, "");
    try { window.parent?.postMessage({ type: "report:ready", payload: { targetType: etype, targetId: eid } }, "*"); } catch { /* ignore */ }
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
        if (meta && meta.allow_export === false) {
          document.body.classList.add("share-no-export");
          document.querySelectorAll("#btnPrevExportXlsx,#btnPrevExportFast,#btnPrevExportCsv,#btnPrevExportHtml,#btnPrevExportPdf,#btnPrevExportDocx,#btnPrevExportDoc,#btnPrevExportWps,#btnBatchSplitExport").forEach((el) => { el.style.display = "none"; });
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
            await openShareView(verified);
            applySharePolicy(verified);
          } catch (err) { showToast(err.message, "danger"); }
        });
      } else {
        await openShareView(info);
        applySharePolicy(info);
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

  // 三端顶栏保存按钮未保存状态圆点（Dirty Dot）实时同步 + 3 秒自动防崩草稿缓存与恢复横幅
  let _lastDraftSaveTs = 0;
  const refreshDirtyDots = () => {
    const rDirty = Boolean(sheetDesigner.report && sheetDesigner.hasUnsavedChanges?.());
    const bDirty = Boolean(screenDesigner.dashboard && screenDesigner.hasUnsavedChanges?.());
    const dDirty = Boolean(docDesigner.currentDoc && docDesigner.hasUnsavedChanges?.(true));
    document.getElementById("btnRptSave")?.classList.toggle("is-dirty", rDirty);
    document.getElementById("btnBiSave")?.classList.toggle("is-dirty", bDirty);
    document.getElementById("btnDocSave")?.classList.toggle("is-dirty", dDirty);

    const now = Date.now();
    if (now - _lastDraftSaveTs >= 3000) {
      _lastDraftSaveTs = now;
      if (rDirty && sheetDesigner.report?.id) {
        saveLocalDraft("report", sheetDesigner.report.id, sheetDesigner.report.name, sheetDesigner.report.config);
      }
      if (bDirty && screenDesigner.dashboard?.id) {
        saveLocalDraft("dashboard", screenDesigner.dashboard.id, screenDesigner.dashboard.name, screenDesigner.dashboard.config);
      }
      if (dDirty && docDesigner.currentDoc?.id) {
        saveLocalDraft("document", docDesigner.currentDoc.id, docDesigner.currentDoc.name, docDesigner.config);
      }
    }

    if (state.activeView === "sheetDesigner" && sheetDesigner.report?.id && !rDirty) {
      const host = document.getElementById("rptGridViewport")?.closest(".panel");
      maybeShowDraftRecoveryBanner("report", sheetDesigner.report.id, host, sheetDesigner.report.config, (cfg) => {
        sheetDesigner.snapshot?.("恢复本地草稿");
        sheetDesigner.report.config = structuredClone(cfg);
        sheetDesigner.activeSheetIdx = 0;
        sheetDesigner.renderAll();
      });
    } else if (state.activeView === "screenDesigner" && screenDesigner.dashboard?.id && !bDirty) {
      const host = document.getElementById("biStageWrap")?.closest(".panel");
      maybeShowDraftRecoveryBanner("dashboard", screenDesigner.dashboard.id, host, screenDesigner.dashboard.config, (cfg) => {
        screenDesigner.snapshot?.("恢复本地草稿");
        screenDesigner.dashboard.config = structuredClone(cfg);
        screenDesigner.activePageId = cfg.pages?.[0]?.id || "p1";
        screenDesigner.renderAll();
      });
    } else if (state.activeView === "docDesigner" && docDesigner.currentDoc?.id && !dDirty) {
      const host = document.getElementById("docStageViewport")?.closest(".panel");
      maybeShowDraftRecoveryBanner("document", docDesigner.currentDoc.id, host, docDesigner.config, (cfg) => {
        docDesigner.config = docDesigner._normalizeConfig ? docDesigner._normalizeConfig(cfg) : structuredClone(cfg);
        docDesigner.currentDoc.config = docDesigner.config;
        docDesigner.renderAll();
      });
    }
  };
  setInterval(refreshDirtyDots, 700);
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
    const title = isSheet ? "表单设计器 · 快捷键速查" : isScreen ? "大屏设计器 · 快捷键速查" : "文档设计器 · 快捷键速查";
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
          ["悬浮对象微调 (10px / 1px)", "方向键 / Shift+方向键"],
          ["拖拽取消吸附", "Alt + 拖拽"],
        ]
      : isScreen
      ? [
          ["保存大屏模板", "Ctrl + S"],
          ["从数据库刷新模板", "F5"],
          ["撤销 / 重做", "Ctrl + Z / Y"],
          ["全选可见组件", "Ctrl + A"],
          ["组件成组 / 解组", "Ctrl + G / Ctrl + Shift + G"],
          ["空白处套索框选", "左键直接拖拽"],
          ["平移画布", "Space + 拖拽 / 中键"],
          ["滚轮缩放画布", "鼠标滚轮"],
          ["就地复刻组件", "Ctrl + D"],
          ["复制 / 剪切 / 粘贴", "Ctrl + C / X / V"],
          ["组件位置微调 (10px / 1px)", "方向键 / Shift+方向键"],
          ["取消菜单或样式刷", "Esc"],
        ]
      : [
          ["保存文档模板", "Ctrl + S"],
          ["从数据库刷新模板", "F5"],
          ["撤销 / 重做", "Ctrl + Z / Y"],
          ["全选文档 / 表格格内全选", "Ctrl + A"],
          ["加粗 / 斜体 / 下划线", "Ctrl + B / I / U"],
          ["查找与正则替换", "Ctrl + F"],
          ["行首自动转标题", "# ~ #### + 空格"],
          ["行首自动转列表", "1. / - + 空格"],
          ["自动插入水平分隔线", "--- + Enter"],
          ["表格跳格 / 末格自动增行", "Tab / Shift + Tab"],
          ["取消格式刷 / 浮窗", "Esc"],
          ["跨端复制粘贴对象", "Ctrl + C / V"],
        ];
    const html = `<div class="kbd-sheet-grid">${rows
      .map(([lbl, k]) => `<div class="kbd-sheet-row"><span>${lbl}</span><span class="kbd-pill">${k}</span></div>`)
      .join("")}</div>`;
    openModal(title, html);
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

bootstrap();
