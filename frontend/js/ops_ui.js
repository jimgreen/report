/**
 * Report V3.0 运维与调度中心模块：
 * - 定时报表快照归档与阈值告警任务管理（支持立即执行与下载归档文件）
 * - 系统诊断（内存占用、SQLite 体积、缓存命中率、慢查询 Top5 与一键备份 .db）
 * - 轻量 RBAC 用户管理
 */

import { api, showToast } from "./api.js";
import { t } from "./i18n.js";

export class OpsUI {
  constructor(ctx) {
    this.ctx = ctx; // { getReports, getDatasets, confirmDanger, openModal, closeModal }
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
        api.listAuditLogs(50).catch(() => []),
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

    const jobsHtml = this.jobs
      .map(
        (j) => `
      <tr>
        <td style="font-weight:600;">${j.name}</td>
        <td><span class="badge ${j.job_type === "alert" ? "badge-warn" : j.job_type === "doc_snapshot" ? "badge-ok" : "badge-accent"}">${j.job_type === "doc_snapshot" ? `DOC (${(j.export_format || "docx").toUpperCase()})` : j.job_type.toUpperCase()}</span></td>
        <td class="mono">${j.interval_minutes}m</td>
        <td><span class="badge ${j.last_status === "error" ? "badge-danger" : j.last_status === "alert" ? "badge-warn" : "badge-ok"}">${j.last_status || "IDLE"}</span></td>
        <td class="mono" style="color:var(--text-secondary);">${j.last_run_at || "—"}</td>
        <td>
          <span class="row-actions">
            <button class="btn btn-xs btn-primary" data-jrun="${j.id}">${t("ops.runNow")}</button>
            <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-jdel="${j.id}">${t("act.delete")}</button>
          </span>
        </td>
      </tr>
    `
      )
      .join("");

    const runsHtml = this.runs
      .slice(0, 20)
      .map(
        (r) => `
      <tr>
        <td style="font-weight:600;">${r.job_name || `#${r.job_id}`}</td>
        <td><span class="badge ${r.status === "error" ? "badge-danger" : r.status === "alert" ? "badge-warn" : "badge-ok"}">${r.status}</span></td>
        <td title="${r.message}">${r.message || "—"}</td>
        <td class="num mono">${r.elapsed_ms}ms</td>
        <td>${r.artifact_file ? `<a class="btn btn-xs" href="/api/snapshots/${encodeURIComponent(r.artifact_file)}" target="_blank" title="${r.artifact_file}">⤓ ${r.artifact_file.split(".").pop()}</a>` : "—"}</td>
      </tr>
    `
      )
      .join("");

    const slowHtml = (d.slow_queries || [])
      .map((q) => `<tr><td class="mono">${q.code}</td><td class="num mono">${q.rows}</td><td class="num mono">${q.elapsed_ms}ms</td><td class="mono">${q.at}</td></tr>`)
      .join("");

    const usersHtml = this.users
      .map(
        (u) => `
      <tr>
        <td class="mono" style="font-weight:600;">${u.username}</td>
        <td>${u.display_name || "—"}</td>
        <td><span class="badge ${u.role === "admin" ? "badge-accent" : "badge-ok"}">${u.role}</span></td>
        <td>${u.username !== "admin" ? `<button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-udel="${u.id}">${t("act.delete")}</button>` : "—"}</td>
      </tr>
    `
      )
      .join("");

    root.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-item"><span class="kpi-label">RAM</span><span class="kpi-val mono">${d.memory_mb}</span><span class="kpi-unit">MB</span></div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">Meta DB</span><span class="kpi-val mono">${d.meta_db_kb}</span><span class="kpi-unit">KB</span></div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">Cache Hit</span><span class="kpi-val mono">${(d.cache && d.cache.hit_rate_pct) || 0}%</span></div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">Snapshots</span><span class="kpi-val mono">${d.snapshot_count}</span></div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">Mode</span><span class="badge badge-accent mono">${String(d.mode || "dev").toUpperCase()}</span></div>
        <div style="flex:1;"></div>
        <a class="btn btn-xs" href="/api/system/backup" download>${t("act.backup")}</a>
        <button class="btn btn-xs" id="btnOpsRefresh">${t("act.refresh")}</button>
      </div>

      <div class="ops-grid">
        <div class="ops-col">
          <div class="panel" style="flex: 1;">
            <div class="panel-head">
              <h2 class="panel-title">${t("ops.jobs")}</h2>
              <button class="btn btn-xs btn-primary" id="btnNewJob">+${t("act.add")}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th>${t("col.name")}</th><th style="width:74px;">${t("col.type")}</th><th style="width:46px;">Intv</th><th style="width:56px;">状态</th><th style="width:118px;">${t("col.actions")}</th></tr></thead>
                <tbody>${this.jobs.map((j) => `
                  <tr>
                    <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${j.name} (${j.last_run_at || "未运行"})">${j.name}</td>
                    <td><span class="badge ${j.job_type === "alert" ? "badge-warn" : j.job_type === "doc_snapshot" ? "badge-ok" : "badge-accent"}">${j.job_type === "doc_snapshot" ? (j.export_format || "docx").toUpperCase() : j.job_type.toUpperCase()}</span></td>
                    <td class="mono">${j.cron_expr ? j.cron_expr : `${j.interval_minutes}m`}</td>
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

          <div class="panel" style="flex: 1;">
            <div class="panel-head"><h2 class="panel-title">${t("ops.runs")}</h2></div>
            <div class="table-wrap">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:32%;">Job</th><th style="width:52px;">状态</th><th>Detail</th><th style="width:68px;">快照</th></tr></thead>
                <tbody>${this.runs.slice(0, 20).map((r) => `
                  <tr>
                    <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${r.job_name || `#${r.job_id}`}">${r.job_name || `#${r.job_id}`}</td>
                    <td><span class="badge ${r.status === "error" ? "badge-danger" : r.status === "alert" ? "badge-warn" : "badge-ok"}">${r.status}</span></td>
                    <td style="overflow:hidden;text-overflow:ellipsis;" title="${r.message} (${r.elapsed_ms}ms)">${r.message || "—"}</td>
                    <td>${r.artifact_file ? `<a class="btn btn-xs" href="/api/snapshots/${encodeURIComponent(r.artifact_file)}" target="_blank" title="${r.artifact_file}">⤓ ${r.artifact_file.split(".").pop()}</a>` : "—"}</td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="ops-col">
          <div class="panel" style="flex: 1;">
            <div class="panel-head"><h2 class="panel-title">${t("ops.diag")}</h2></div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Dataset</th><th class="num">Rows</th><th class="num">Elapsed</th><th>At</th></tr></thead>
                <tbody>${slowHtml || `<tr><td colspan="4" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="flex: 1;">
            <div class="panel-head">
              <h2 class="panel-title">${t("ops.users")}</h2>
              <button class="btn btn-xs btn-primary" id="btnNewUser">+${t("act.add")}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>User</th><th>Name</th><th style="width:76px;">Role</th><th style="width:64px;"></th></tr></thead>
                <tbody>${usersHtml}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="flex: 1;">
            <div class="panel-head">
              <h2 class="panel-title">自定义字体 (${this.fonts.length}) & 离线地图 (${this.geoMaps.length})</h2>
              <div class="toolbar-inline">
                <input type="file" id="opsFontFileInp" accept=".ttf,.otf,.ttc,.woff2" style="display:none;" />
                <button class="btn btn-xs" id="btnOpsUploadFont">上传字体</button>
                <button class="btn btn-xs btn-primary" id="btnOpsNewGeoMap">+ 离线地图</button>
              </div>
            </div>
            <div style="padding:6px 8px;display:flex;flex-direction:column;gap:6px;overflow:auto;">
              <div id="opsFontsBox" style="display:flex;flex-wrap:wrap;gap:4px;">
                ${this.fonts.length ? this.fonts.map((f) => `<span class="badge">${f.filename} (${f.size_kb}KB) <button type="button" class="btn btn-xs btn-ghost" data-fdel="${f.filename}" style="padding:0 3px;color:var(--danger);">✕</button></span>`).join("") : `<span style="font-size:11.5px;color:var(--text-tertiary);">字体：使用系统默认中文字体</span>`}
              </div>
              <div id="opsGeoBox" style="display:flex;flex-wrap:wrap;gap:4px;">
                ${this.geoMaps.length ? this.geoMaps.map((m) => `<span class="badge badge-accent">${m.name} (${m.code}) <button type="button" class="btn btn-xs btn-ghost" data-mdel="${m.code}" style="padding:0 3px;color:var(--danger);">✕</button></span>`).join("") : `<span style="font-size:11.5px;color:var(--text-tertiary);">离线地图：—</span>`}
              </div>
            </div>
          </div>

          <div class="panel" style="flex: 1;">
            <div class="panel-head">
              <h2 class="panel-title">操作审计日志 (${this.auditLogs.length})</h2>
              <a class="btn btn-xs" href="/api/audit-logs/export" download>导出 CSV</a>
            </div>
            <div class="table-wrap" style="max-height:140px;">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:68px;">用户</th><th style="width:52px;">动作</th><th>路径</th><th style="width:44px;">码</th></tr></thead>
                <tbody id="opsAuditBody">${this.auditLogs.slice(0, 30).map((a) => `
                  <tr>
                    <td class="mono" style="overflow:hidden;text-overflow:ellipsis;">${a.username || "—"}</td>
                    <td><span class="badge ${a.method === "DELETE" ? "badge-danger" : "badge-accent"}">${a.method}</span></td>
                    <td class="mono" style="overflow:hidden;text-overflow:ellipsis;" title="${a.path} (${a.created_at})">${a.path}</td>
                    <td class="num mono">${a.status_code}</td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-cell">—</td></tr>`}</tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="flex: 1;">
            <div class="panel-head">
              <h2 class="panel-title">模板回收站 (${this.recycleItems.length})</h2>
              <button class="btn btn-xs btn-danger" id="btnOpsEmptyRecycle" ${this.recycleItems.length ? "" : "disabled"}>清空回收站</button>
            </div>
            <div class="table-wrap" style="max-height:130px;">
              <table class="data-table" style="table-layout:fixed;">
                <thead><tr><th style="width:64px;">类型</th><th>名称</th><th style="width:96px;">操作</th></tr></thead>
                <tbody id="opsRecycleBody">${this.recycleItems.map((it) => `
                  <tr>
                    <td><span class="badge">${it.target_type}</span></td>
                    <td style="overflow:hidden;text-overflow:ellipsis;" title="${it.code} (${it.deleted_at})">${it.name}</td>
                    <td>
                      <span class="row-actions">
                        <button class="btn btn-xs btn-primary" data-rec-restore="${it.target_type}:${it.target_id}">还原</button>
                        <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-rec-purge="${it.target_type}:${it.target_id}">销毁</button>
                      </span>
                    </td>
                  </tr>
                `).join("") || `<tr><td colspan="3" class="empty-cell">—</td></tr>`}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById("btnOpsRefresh").addEventListener("click", () => this.refresh());
    document.getElementById("btnNewJob").addEventListener("click", () => this.openCreateJobModal());
    document.getElementById("btnNewUser").addEventListener("click", () => this.openCreateUserModal());
    const fontInp = document.getElementById("opsFontFileInp");
    document.getElementById("btnOpsUploadFont")?.addEventListener("click", () => fontInp?.click());
    fontInp?.addEventListener("change", async () => {
      const f = fontInp.files?.[0];
      fontInp.value = "";
      if (!f) return;
      try {
        await api.uploadFont(f);
        showToast(`已上传字体：${f.name}`, "ok");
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
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-fdel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fn = btn.dataset.fdel;
        this.ctx.confirmDanger("删除字体", `确认删除字体文件 ${fn}？`, async () => {
          await api.deleteFont(fn);
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-mdel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mc = btn.dataset.mdel;
        this.ctx.confirmDanger("删除离线地图", `确认删除离线地图 ${mc}？`, async () => {
          await api.deleteGeoMap(mc);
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
        } catch (err) {
          showToast(err.message, "danger");
        }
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
          await this.refresh();
        });
      });
    });

    document.getElementById("btnOpsEmptyRecycle")?.addEventListener("click", () => {
      this.ctx.confirmDanger("清空回收站", `确认彻底清空全部 ${this.recycleItems.length} 项回收站模板？此操作不可恢复。`, async () => {
        await api.emptyRecycleBin();
        showToast("回收站已清空", "ok");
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
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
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
          <label>Interval(m)</label><input type="number" class="ctrl-input mono" id="jbIntv" value="1440" min="1" />
          <label>CRON(选填)</label><input class="ctrl-input mono" id="jbCron" placeholder="0 8 * * 1-5 (5段，优先于间隔)" />
          <label>邮件附件收件人</label><input class="ctrl-input" id="jbMailTo" placeholder="ops@example.com,boss@example.com" />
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

    document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
    document.getElementById("mdlJobOk").addEventListener("click", async () => {
      try {
        await api.createJob({
          name: document.getElementById("jbName").value.trim(),
          job_type: document.getElementById("jbType").value,
          target_id: Number(document.getElementById("jbTarget").value) || 0,
          dataset_code: document.getElementById("jbDs").value,
          interval_minutes: Number(document.getElementById("jbIntv").value) || 60,
          cron_expr: document.getElementById("jbCron")?.value.trim() || "",
          mail_to: document.getElementById("jbMailTo")?.value.trim() || "",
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
      } catch (err) {
        showToast(err.message, "danger");
      }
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
      } catch (err) {
        showToast(err.message, "danger");
      }
    });
  }
}
