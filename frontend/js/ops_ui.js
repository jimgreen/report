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
  }

  async refresh() {
    try {
      const [jobs, runs, diag, users] = await Promise.all([
        api.listJobs(),
        api.listJobRuns(),
        api.diagnostics(),
        api.listUsers(),
      ]);
      this.jobs = jobs;
      this.runs = runs;
      this.diag = diag;
      this.users = users;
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
                    <td class="mono">${j.interval_minutes}m</td>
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
        </div>
      </div>
    `;

    document.getElementById("btnOpsRefresh").addEventListener("click", () => this.refresh());
    document.getElementById("btnNewJob").addEventListener("click", () => this.openCreateJobModal());
    document.getElementById("btnNewUser").addEventListener("click", () => this.openCreateUserModal());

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
            <option value="snapshot">snapshot (报表快照)</option>
            <option value="alert">alert (阈值告警)</option>
          </select>
          <label id="jbTargetLbl">Document</label>
          <select class="ctrl-select" id="jbTarget">${docs.map((d) => `<option value="${d.id}">${d.name}</option>`).join("")}</select>
          <label>Dataset</label>
          <select class="ctrl-select" id="jbDs">${datasets.map((d) => `<option value="${d.code}">${d.name}</option>`).join("")}</select>
          <label>Interval(m)</label><input type="number" class="ctrl-input mono" id="jbIntv" value="1440" min="1" />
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
          <select class="ctrl-select" id="uRole"><option value="viewer">viewer</option><option value="admin">admin</option></select>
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
