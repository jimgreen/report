/**
 * Report V3.0 运维与调度中心模块（4 子标签高密度视图）：
 * - jobs：定时归档/CRON/SMTP 邮件附件任务与运行快照
 * - audit：操作审计日志（支持关键字检索与 CSV 导出）与四类模板回收站
 * - users：轻量 RBAC 用户管理与慢查询诊断 Top5
 * - assets：自定义字体管理与离线 GeoJSON 地图库
 */

import { api, showToast } from "./api.js";
import { t } from "./i18n.js";

export class OpsUI {
  constructor(ctx) {
    this.ctx = ctx; // { getReports, getDatasets, getDocuments, confirmDanger, openModal, closeModal }
    this.activeTab = "jobs"; // jobs | audit | users | assets
    this.auditKeyword = "";
    this.jobs = [];
    this.runs = [];
    this.diag = null;
    this.users = [];
    this.fonts = [];
    this.geoMaps = [];
    this.auditLogs = [];
    this.recycleItems = [];
  }

  async refresh() {
    try {
      const [jobs, runs, diag, users, fonts, geoMaps, auditLogs, recycleItems] = await Promise.all([
        api.listJobs(),
        api.listJobRuns(),
        api.diagnostics(),
        api.listUsers(),
        api.listFonts().catch(() => []),
        api.listGeoMaps().catch(() => []),
        api.listAuditLogs(80, this.auditKeyword).catch(() => []),
        api.listRecycleBin().catch(() => []),
      ]);
      this.jobs = jobs;
      this.runs = runs;
      this.diag = diag;
      this.users = users;
      this.fonts = fonts || [];
      this.geoMaps = geoMaps || [];
      this.auditLogs = auditLogs || [];
      this.recycleItems = recycleItems || [];
      this.render();
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  render() {
    const root = document.getElementById("opsContainer");
    if (!root) return;
    const d = this.diag || { memory_mb: 0, meta_db_kb: 0, sample_db_kb: 0, snapshot_count: 0, mode: "dev", cache: {}, slow_queries: [] };
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

    const slowHtml = (d.slow_queries || [])
      .map((q) => `<tr><td class="mono">${esc(q.code)}</td><td class="num mono">${q.rows}</td><td class="num mono">${q.elapsed_ms}ms</td><td class="mono">${esc(q.at)}</td></tr>`)
      .join("");

    const usersHtml = this.users
      .map(
        (u) => `
      <tr>
        <td class="mono" style="font-weight:600;">${esc(u.username)}</td>
        <td>${esc(u.display_name || "—")}</td>
        <td><span class="badge ${u.role === "admin" ? "badge-accent" : "badge-ok"}">${esc(u.role)}</span></td>
        <td>${u.username !== "admin" ? `<button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-udel="${u.id}">${t("act.delete")}</button>` : "—"}</td>
      </tr>`
      )
      .join("");

    let bodyHtml = "";
    if (this.activeTab === "jobs") {
      bodyHtml = `
        <div class="ops-grid">
          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">${t("ops.jobs")} (${this.jobs.length})</h2>
              <span style="display:inline-flex;gap:6px;">
                <button class="btn btn-xs" id="btnOpsTestSmtp" title="测试 SMTP 邮件通道配置">测试邮件</button>
                <button class="btn btn-xs btn-primary" id="btnNewJob">+${t("act.add")}</button>
              </span>
            </div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th>${t("col.name")}</th><th style="width:74px;">${t("col.type")}</th><th style="width:94px;">周期 / CRON</th><th style="width:56px;">状态</th><th style="width:118px;">${t("col.actions")}</th></tr></thead>
                <tbody>${this.jobs.map((j) => `
                  <tr>
                    <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${esc(j.name)} (${j.mail_to ? `邮件:${j.mail_to}` : "无邮件"})">${esc(j.name)}</td>
                    <td><span class="badge ${j.job_type === "alert" ? "badge-warn" : j.job_type === "doc_snapshot" ? "badge-ok" : "badge-accent"}">${j.job_type === "doc_snapshot" ? (j.export_format || "docx").toUpperCase() : j.job_type.toUpperCase()}</span></td>
                    <td class="mono" title="${esc(j.cron_expr || `${j.interval_minutes}m`)}">${esc(j.cron_expr ? j.cron_expr : `${j.interval_minutes}m`)}</td>
                    <td><span class="badge ${j.last_status === "error" ? "badge-danger" : j.last_status === "alert" ? "badge-warn" : "badge-ok"}">${j.last_status || "IDLE"}</span></td>
                    <td>
                      <span class="row-actions">
                        <button class="btn btn-xs btn-primary" data-jrun="${j.id}">${t("ops.runNow")}</button>
                        <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-jdel="${j.id}">${t("act.delete")}</button>
                      </span>
                    </td>
                  </tr>
                `).join("") || `<tr><td colspan="5" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="min-height:0;">
            <div class="panel-head"><h2 class="panel-title">${t("ops.runs")} (${this.runs.length})</h2></div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:28%;">Job</th><th style="width:56px;">状态</th><th>Detail</th><th style="width:74px;">快照</th></tr></thead>
                <tbody>${this.runs.slice(0, 40).map((r) => `
                  <tr>
                    <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${esc(r.job_name || `#${r.job_id}`)}">${esc(r.job_name || `#${r.job_id}`)}</td>
                    <td><span class="badge ${r.status === "error" ? "badge-danger" : r.status === "alert" ? "badge-warn" : "badge-ok"}">${esc(r.status)}</span></td>
                    <td style="overflow:hidden;text-overflow:ellipsis;" title="${esc(r.message)} (${r.elapsed_ms}ms)">${esc(r.message || "—")}</td>
                    <td>${r.artifact_file ? `<a class="btn btn-xs" href="/api/snapshots/${encodeURIComponent(r.artifact_file)}" target="_blank" title="${esc(r.artifact_file)}">⤓ ${r.artifact_file.split(".").pop()}</a>` : "—"}</td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else if (this.activeTab === "audit") {
      bodyHtml = `
        <div class="ops-grid">
          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">操作审计日志 (${this.auditLogs.length})</h2>
              <div class="toolbar-inline">
                <input class="ctrl-input" id="opsAuditSearch" value="${esc(this.auditKeyword)}" placeholder="用户 / 路径筛选..." style="width:150px;height:24px;" />
                <button class="btn btn-xs" id="btnOpsAuditQuery">筛选</button>
                <a class="btn btn-xs" href="/api/audit-logs/export" download>导出 CSV</a>
              </div>
            </div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:136px;">时间</th><th style="width:72px;">用户</th><th style="width:58px;">方法</th><th>接口路径</th><th style="width:48px;">状态</th></tr></thead>
                <tbody id="opsAuditBody">${this.auditLogs.map((a) => `
                  <tr>
                    <td class="mono" style="font-size:11px;color:var(--text-secondary);">${esc(a.created_at)}</td>
                    <td class="mono" style="overflow:hidden;text-overflow:ellipsis;">${esc(a.username || "—")}</td>
                    <td><span class="badge ${a.method === "DELETE" ? "badge-danger" : "badge-accent"}">${esc(a.method)}</span></td>
                    <td class="mono" style="overflow:hidden;text-overflow:ellipsis;" title="${esc(a.path)}">${esc(a.path)}</td>
                    <td class="num mono">${a.status_code}</td>
                  </tr>
                `).join("") || `<tr><td colspan="5" class="empty-cell">—</td></tr>`}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">模板回收站 (${this.recycleItems.length})</h2>
              <button class="btn btn-xs btn-danger" id="btnOpsEmptyRecycle" ${this.recycleItems.length ? "" : "disabled"}>清空回收站</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:74px;">类型</th><th>名称</th><th style="width:134px;">删除时间</th><th style="width:96px;">操作</th></tr></thead>
                <tbody id="opsRecycleBody">${this.recycleItems.map((it) => `
                  <tr>
                    <td><span class="badge">${esc(it.target_type)}</span></td>
                    <td style="overflow:hidden;text-overflow:ellipsis;" title="${esc(it.code)}">${esc(it.name)}</td>
                    <td class="mono" style="font-size:11px;color:var(--text-secondary);">${esc(it.deleted_at)}</td>
                    <td>
                      <span class="row-actions">
                        <button class="btn btn-xs btn-primary" data-rec-restore="${it.target_type}:${it.target_id}">还原</button>
                        <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-rec-purge="${it.target_type}:${it.target_id}">销毁</button>
                      </span>
                    </td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">—</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else if (this.activeTab === "users") {
      bodyHtml = `
        <div class="ops-grid">
          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">${t("ops.users")} (${this.users.length})</h2>
              <button class="btn btn-xs btn-primary" id="btnNewUser">+${t("act.add")}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>User</th><th>Name</th><th style="width:86px;">Role</th><th style="width:68px;"></th></tr></thead>
                <tbody>${usersHtml}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="min-height:0;">
            <div class="panel-head"><h2 class="panel-title">${t("ops.diag")}</h2></div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Dataset</th><th class="num">Rows</th><th class="num">Elapsed</th><th>At</th></tr></thead>
                <tbody>${slowHtml || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="ops-grid">
          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">自定义字体库 (${this.fonts.length})</h2>
              <div class="toolbar-inline">
                <input type="file" id="opsFontFileInp" accept=".ttf,.otf,.ttc,.woff2" style="display:none;" />
                <button class="btn btn-xs btn-primary" id="btnOpsUploadFont">+ 上传字体</button>
              </div>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>字体文件</th><th>Family 名称</th><th class="num" style="width:82px;">体积</th><th style="width:72px;">操作</th></tr></thead>
                <tbody id="opsFontsBox">${this.fonts.map((f) => `
                  <tr>
                    <td class="mono">${esc(f.filename)}</td>
                    <td style="font-family:'${esc(f.family || "")}', sans-serif;">${esc(f.family || f.filename)}</td>
                    <td class="num mono">${f.size_kb} KB</td>
                    <td><button type="button" class="btn btn-xs btn-ghost" data-fdel="${esc(f.filename)}" style="color:var(--danger);">删除</button></td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">使用系统默认中文字体</td></tr>`}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">离线 GeoJSON 地图库 (${this.geoMaps.length})</h2>
              <button class="btn btn-xs btn-primary" id="btnOpsNewGeoMap">+ 新增地图</button>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>名称</th><th>编码</th><th>上级编码</th><th style="width:72px;">操作</th></tr></thead>
                <tbody id="opsGeoBox">${this.geoMaps.map((m) => `
                  <tr>
                    <td style="font-weight:600;">${esc(m.name)}</td>
                    <td class="mono">${esc(m.code)}</td>
                    <td class="mono">${esc(m.parent_code || "china")}</td>
                    <td><button type="button" class="btn btn-xs btn-ghost" data-mdel="${esc(m.code)}" style="color:var(--danger);">删除</button></td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">—</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    }

    root.innerHTML = `
      <div class="kpi-strip">
        <div class="seg-group" id="opsSubTabs">
          <button type="button" class="seg-btn ${this.activeTab === "jobs" ? "active" : ""}" data-ops-tab="jobs">定时调度 (${this.jobs.length})</button>
          <button type="button" class="seg-btn ${this.activeTab === "audit" ? "active" : ""}" data-ops-tab="audit">审计与回收站${this.recycleItems.length ? ` (${this.recycleItems.length})` : ""}</button>
          <button type="button" class="seg-btn ${this.activeTab === "users" ? "active" : ""}" data-ops-tab="users">用户与诊断</button>
          <button type="button" class="seg-btn ${this.activeTab === "assets" ? "active" : ""}" data-ops-tab="assets">字体与地图 (${this.fonts.length + this.geoMaps.length})</button>
        </div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">RAM</span><span class="kpi-val mono">${d.memory_mb}</span><span class="kpi-unit">MB</span></div>
        <div class="kpi-item"><span class="kpi-label">DB</span><span class="kpi-val mono">${d.meta_db_kb}</span><span class="kpi-unit">KB</span></div>
        <div class="kpi-item"><span class="kpi-label">Cache</span><span class="kpi-val mono">${(d.cache && d.cache.hit_rate_pct) || 0}%</span></div>
        <div style="flex:1;"></div>
        <a class="btn btn-xs" href="/api/system/backup" download>${t("act.backup")}</a>
        <button class="btn btn-xs" id="btnOpsRefresh">${t("act.refresh")}</button>
      </div>
      ${bodyHtml}
    `;

    root.querySelectorAll("[data-ops-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.activeTab = btn.dataset.opsTab;
        this.render();
      });
    });

    document.getElementById("btnOpsRefresh")?.addEventListener("click", () => this.refresh());
    document.getElementById("btnNewJob")?.addEventListener("click", () => this.openCreateJobModal());
    document.getElementById("btnOpsTestSmtp")?.addEventListener("click", () => {
      this.ctx.openModal(
        "测试 SMTP 邮件通道",
        `<div class="prop-grid" style="grid-template-columns:88px 1fr;">
          <label>测试收件人</label>
          <input class="ctrl-input" id="smtpTestTo" placeholder="ops@example.com" />
        </div>
        <div id="smtpTestRes" style="margin-top:8px;font-size:12px;"></div>`,
        `<button class="btn" id="mdlSmtpCancel">${t("act.cancel")}</button>
         <button class="btn btn-primary" id="mdlSmtpSend">发送测试邮件</button>`
      );
      document.getElementById("mdlSmtpCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlSmtpSend")?.addEventListener("click", async () => {
        const to = document.getElementById("smtpTestTo")?.value.trim() || "";
        const box = document.getElementById("smtpTestRes");
        if (!to) { showToast("请输入测试收件人邮箱", "warn"); return; }
        try {
          const res = await api.testSmtp(to);
          if (box) box.innerHTML = `<span style="color:${res.ok ? "var(--ok)" : "var(--warn)"};">${res.message || ""}</span>`;
          showToast(res.ok ? "测试邮件发送成功" : (res.message || "未配置 SMTP"), res.ok ? "ok" : "warn");
        } catch (err) {
          if (box) box.innerHTML = `<span style="color:var(--danger);">${err.message}</span>`;
          showToast(err.message, "danger");
        }
      });
    });
    document.getElementById("btnNewUser")?.addEventListener("click", () => this.openCreateUserModal());

    const doAuditSearch = async () => {
      this.auditKeyword = document.getElementById("opsAuditSearch")?.value.trim() || "";
      await this.refresh();
    };
    document.getElementById("btnOpsAuditQuery")?.addEventListener("click", doAuditSearch);
    document.getElementById("opsAuditSearch")?.addEventListener("keydown", (e) => { if (e.key === "Enter") doAuditSearch(); });

    const fontInp = document.getElementById("opsFontFileInp");
    document.getElementById("btnOpsUploadFont")?.addEventListener("click", () => fontInp?.click());
    fontInp?.addEventListener("change", async () => {
      const f = fontInp.files?.[0];
      fontInp.value = "";
      if (!f) return;
      try {
        await api.uploadFont(f);
        showToast(`已上传字体：${f.name}`, "ok");
        this.ctx.onFontsChanged?.();
        await this.refresh();
      } catch (err) { showToast(err.message, "danger"); }
    });

    document.getElementById("btnOpsNewGeoMap")?.addEventListener("click", () => {
      this.ctx.openModal(
        "新增离线 GeoJSON 地图",
        `<div class="prop-grid" style="grid-template-columns:76px 1fr;">
          <label>名称</label><input class="ctrl-input" id="gmName" placeholder="浙江省" />
          <label>编码</label><input class="ctrl-input mono" id="gmCode" placeholder="zhejiang" />
          <label>上级编码</label><input class="ctrl-input mono" id="gmParent" value="china" />
          <label>GeoJSON</label><textarea class="ctrl-textarea mono" id="gmJson" rows="5">{"type":"FeatureCollection","features":[]}</textarea>
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlGmOk">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlGmOk").addEventListener("click", async () => {
        try {
          await api.saveGeoMap({
            name: document.getElementById("gmName").value.trim(),
            code: document.getElementById("gmCode").value.trim(),
            parent_code: document.getElementById("gmParent").value.trim() || "china",
            geojson: document.getElementById("gmJson").value.trim(),
          });
          this.ctx.closeModal();
          showToast("离线地图已保存", "ok");
          this.ctx.onGeoMapsChanged?.();
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });

    root.querySelectorAll("[data-fdel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fn = btn.dataset.fdel;
        this.ctx.confirmDanger("删除字体", `确认删除字体文件 ${fn}？`, async () => {
          await api.deleteFont(fn);
          this.ctx.onFontsChanged?.();
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-mdel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mc = btn.dataset.mdel;
        this.ctx.confirmDanger("删除离线地图", `确认删除离线地图 ${mc}？`, async () => {
          await api.deleteGeoMap(mc);
          this.ctx.onGeoMapsChanged?.();
          await this.refresh();
        });
      });
    });

    root.querySelectorAll("[data-jrun]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.runJobNow(Number(btn.dataset.jrun));
          showToast(`${res.status.toUpperCase()}: ${res.message}`, res.status === "error" ? "danger" : "ok");
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-jdel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = Number(btn.dataset.jdel);
        this.ctx.confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: `Job #${jid}` }), async () => {
          await api.deleteJob(jid);
          showToast(t("msg.deleted"), "ok");
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-udel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = Number(btn.dataset.udel);
        this.ctx.confirmDanger(t("modal.confirmDelete"), t("modal.deleteTarget", { name: `User #${uid}` }), async () => {
          await api.deleteUser(uid);
          showToast(t("msg.deleted"), "ok");
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-rec-restore]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const [tp, tid] = btn.dataset.recRestore.split(":");
        try {
          await api.restoreRecycleItem(tp, Number(tid));
          showToast("已从回收站还原模板", "ok");
          this.ctx.onRecycleChanged?.();
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-rec-purge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [tp, tid] = btn.dataset.recPurge.split(":");
        this.ctx.confirmDanger("彻底销毁模板", `彻底销毁 ${tp} #${tid}？此操作不可恢复。`, async () => {
          await api.purgeRecycleItem(tp, Number(tid));
          showToast("已彻底销毁", "ok");
          this.ctx.onRecycleChanged?.();
          await this.refresh();
        });
      });
    });
    document.getElementById("btnOpsEmptyRecycle")?.addEventListener("click", () => {
      this.ctx.confirmDanger("清空回收站", `确认彻底清空全部 ${this.recycleItems.length} 项回收站模板？此操作不可恢复。`, async () => {
        await api.emptyRecycleBin();
        showToast("回收站已清空", "ok");
        this.ctx.onRecycleChanged?.();
        await this.refresh();
      });
    });
  }

  openCreateJobModal() {
    const reports = this.ctx.getReports();
    const docs = this.ctx.getDocuments ? this.ctx.getDocuments() : [];
    const datasets = this.ctx.getDatasets();
    this.ctx.openModal(
      t("ops.jobs"),
      `
        <div class="prop-grid" style="grid-template-columns:92px 1fr;">
          <label>${t("col.name")}</label><input class="ctrl-input" id="jbName" value="定时文档报告输出" />
          <label>${t("col.type")}</label>
          <select class="ctrl-select" id="jbType">
            <option value="doc_snapshot">doc_snapshot (文档输出)</option>
            <option value="snapshot">snapshot (表单快照)</option>
            <option value="alert">alert (阈值告警)</option>
          </select>
          <label id="jbTargetLbl">Document</label>
          <select class="ctrl-select" id="jbTarget">${docs.map((d) => `<option value="${d.id}">${d.name}</option>`).join("")}</select>
          <label>Dataset</label>
          <select class="ctrl-select" id="jbDs">${datasets.map((d) => `<option value="${d.code}">${d.name}</option>`).join("")}</select>
          <label>CRON 预设</label>
          <select class="ctrl-select" id="jbCronPreset">
            <option value="">按分钟间隔执行</option>
            <option value="0 8 * * 1-5">工作日早 8:00 (0 8 * * 1-5)</option>
            <option value="0 0 * * *">每日零点 (0 0 * * *)</option>
            <option value="0 9 * * 1">每周一 9:00 (0 9 * * 1)</option>
            <option value="0 * * * *">每小时整点 (0 * * * *)</option>
            <option value="custom">自定义 5 段 CRON...</option>
          </select>
          <label>CRON 表达式</label><input class="ctrl-input mono" id="jbCron" placeholder="留空按间隔执行，如 0 8 * * 1-5" />
          <label>Interval(m)</label><input type="number" class="ctrl-input mono" id="jbIntv" value="1440" min="1" />
          <label>邮件附件收件人</label><input class="ctrl-input" id="jbMailTo" placeholder="ops@example.com,boss@example.com" />
          <label>动态参数 JSON</label>
          <div style="display:flex;flex-direction:column;gap:4px;">
            <input class="ctrl-input mono" id="jbParamsJson" value="{}" placeholder='{"date":"#{_yesterday}","month":"#{_last_month}"}' />
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              ${["#{_today}", "#{_yesterday}", "#{_month}", "#{_last_month}", "#{_year}"].map((m) => `<button type="button" class="mini-tag mono" data-jb-macro="${m}">${m}</button>`).join("")}
            </div>
          </div>
          <label>Format</label>
          <select class="ctrl-select" id="jbFmt">
            <option value="docx">docx (Word)</option>
            <option value="wps">wps (金山WPS)</option>
            <option value="doc">doc (兼容)</option>
            <option value="pdf">pdf (矢量)</option>
            <option value="html">html</option>
          </select>
          <label>Alert Field</label><input class="ctrl-input mono" id="jbField" value="temp_c" />
          <label>Op / Val</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="jbOp"><option value="gt">&gt;</option><option value="lt">&lt;</option><option value="gte">&gt;=</option></select>
            <input type="number" class="ctrl-input mono" id="jbVal" value="60" />
          </div>
          <label>Webhook</label><input class="ctrl-input" id="jbHook" placeholder="https://oapi.dingtalk.com/..." />
        </div>
      `,
      `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
       <button class="btn btn-primary" id="mdlJobOk">${t("act.confirm")}</button>`
    );

    const typeSel = document.getElementById("jbType");
    const targetSel = document.getElementById("jbTarget");
    const targetLbl = document.getElementById("jbTargetLbl");
    const fmtSel = document.getElementById("jbFmt");
    const syncJobTypeUI = () => {
      const jt = typeSel.value;
      if (jt === "doc_snapshot") {
        targetLbl.textContent = "Document";
        targetSel.innerHTML = docs.map((d) => `<option value="${d.id}">${d.name}</option>`).join("");
        fmtSel.innerHTML = `<option value="docx">docx (Word)</option><option value="wps">wps (WPS)</option><option value="doc">doc</option><option value="pdf">pdf</option><option value="html">html</option>`;
      } else {
        targetLbl.textContent = "Report";
        targetSel.innerHTML = reports.map((r) => `<option value="${r.id}">${r.name}</option>`).join("");
        fmtSel.innerHTML = `<option value="xlsx">xlsx</option><option value="html">html</option>`;
      }
    };
    typeSel.addEventListener("change", syncJobTypeUI);
    syncJobTypeUI();

    const cronPreset = document.getElementById("jbCronPreset");
    const cronInp = document.getElementById("jbCron");
    cronPreset?.addEventListener("change", () => {
      const v = cronPreset.value;
      if (v === "custom") { cronInp?.focus(); return; }
      if (cronInp) cronInp.value = v;
    });
    document.querySelectorAll("[data-jb-macro]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const inp = document.getElementById("jbParamsJson");
        if (!inp) return;
        const m = btn.dataset.jbMacro;
        let obj = {};
        try { obj = JSON.parse(inp.value || "{}"); } catch { obj = {}; }
        const key = m.includes("month") ? "month" : m.includes("year") ? "year" : "date";
        obj[key] = m;
        inp.value = JSON.stringify(obj);
      });
    });

    document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
    document.getElementById("mdlJobOk").addEventListener("click", async () => {
      try {
        const rawParams = document.getElementById("jbParamsJson")?.value.trim() || "{}";
        try { JSON.parse(rawParams); } catch { showToast("动态参数必须是合法 JSON 对象", "warn"); return; }
        await api.createJob({
          name: document.getElementById("jbName").value.trim(),
          job_type: document.getElementById("jbType").value,
          target_id: Number(document.getElementById("jbTarget").value) || 0,
          dataset_code: document.getElementById("jbDs").value,
          interval_minutes: Number(document.getElementById("jbIntv").value) || 60,
          cron_expr: document.getElementById("jbCron")?.value.trim() || "",
          mail_to: document.getElementById("jbMailTo")?.value.trim() || "",
          params_json: rawParams,
          export_format: document.getElementById("jbFmt").value,
          alert_field: document.getElementById("jbField").value.trim(),
          alert_op: document.getElementById("jbOp").value,
          alert_threshold: Number(document.getElementById("jbVal").value) || 0,
          webhook_url: document.getElementById("jbHook").value.trim(),
          enabled: true,
        });
        this.ctx.closeModal();
        showToast(t("msg.saved"), "ok");
        await this.refresh();
      } catch (err) { showToast(err.message, "danger"); }
    });
  }

  openCreateUserModal() {
    this.ctx.openModal(
      t("ops.users"),
      `
        <div class="prop-grid" style="grid-template-columns:80px 1fr;">
          <label>Username</label><input class="ctrl-input mono" id="uName" />
          <label>Password</label><input type="password" class="ctrl-input" id="uPass" />
          <label>Name</label><input class="ctrl-input" id="uDisp" />
          <label>Role</label>
          <select class="ctrl-select" id="uRole"><option value="viewer">viewer (只读)</option><option value="designer">designer (设计员)</option><option value="dba">dba (数据源)</option><option value="admin">admin (管理员)</option></select>
        </div>
      `,
      `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
       <button class="btn btn-primary" id="mdlUserOk">${t("act.confirm")}</button>`
    );
    document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
    document.getElementById("mdlUserOk").addEventListener("click", async () => {
      try {
        await api.createUser({
          username: document.getElementById("uName").value.trim(),
          password: document.getElementById("uPass").value,
          display_name: document.getElementById("uDisp").value.trim(),
          role: document.getElementById("uRole").value,
        });
        this.ctx.closeModal();
        showToast(t("msg.saved"), "ok");
        await this.refresh();
      } catch (err) { showToast(err.message, "danger"); }
    });
  }
}
