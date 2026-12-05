/**
 * Report V3.0 运维与调度中心模块（4 子标签高密度视图）：
 * - jobs：定时归档/CRON/SMTP 邮件附件任务与运行快照
 * - audit：操作审计日志（支持关键字检索与 CSV 导出）与四类模板回收站
 * - users：轻量 RBAC 用户管理与慢查询诊断 Top5
 * - assets：自定义字体管理与离线 GeoJSON 地图库
 */

import { api, buildAuthHeaders, showToast } from "./api.js";
import { renderEnterpriseOpsPanels } from "./enterprise_ui.js";
import { t } from "./i18n.js";
import { renderEdgeSyncPanel } from "./v20_studio_ui.js";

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
    this.pmtiles = [];
    this.auditLogs = [];
    this.recycleItems = [];
    this.shares = [];
    this.actionCommands = [];
    this.actionJobs = [];
  }

  async refresh() {
    try {
      const [jobs, runs, diag, users, fonts, geoMaps, auditLogs, recycleItems, shares, actCmds, actJobs, wbAudits, wbApprovals, pmtiles] = await Promise.all([
        api.listJobs(),
        api.listJobRuns(),
        api.listJobRuns ? api.diagnostics() : api.diagnostics(),
        api.listUsers(),
        api.listFonts().catch(() => []),
        api.listGeoMaps().catch(() => []),
        api.listAuditLogs(80, this.auditKeyword).catch(() => []),
        api.listRecycleBin().catch(() => []),
        api.listShares().catch(() => []),
        api.listActionCommands().catch(() => ({ items: [] })),
        api.listActionJobs(40).catch(() => ({ items: [] })),
        api.listWritebackAudits(30).catch(() => ({ items: [] })),
        api.listWritebackApprovals("", 30).catch(() => ({ items: [] })),
        api.listPmtiles().catch(() => []),
      ]);
      this.jobs = jobs;
      this.runs = runs;
      this.diag = diag;
      this.users = users;
      this.fonts = fonts || [];
      this.geoMaps = geoMaps || [];
      this.pmtiles = pmtiles || [];
      this.auditLogs = auditLogs || [];
      this.recycleItems = recycleItems || [];
      this.shares = shares || [];
      this.actionCommands = actCmds?.items || [];
      this.actionJobs = actJobs?.items || [];
      this.writebackAudits = wbAudits?.items || [];
      this.writebackApprovals = wbApprovals?.items || [];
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
                <thead><tr><th>${t("col.name")}</th><th style="width:74px;">${t("col.type")}</th><th style="width:94px;">周期 / CRON</th><th style="width:56px;">状态</th><th style="width:154px;">${t("col.actions")}</th></tr></thead>
                <tbody>${this.jobs.map((j) => {
                  const hasParams = Boolean(j.params_json && j.params_json.trim() !== "{}" && j.params_json.trim() !== "");
                  return `
                  <tr>
                    <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${esc(j.name)} (${j.mail_to ? `邮件:${j.mail_to}` : "无邮件"} | 参数:${j.params_json || "{}"})">${esc(j.name)}${j.mail_to ? ` <span class="badge" style="font-size:10px;">邮件</span>` : ""}${hasParams ? ` <span class="badge badge-accent" style="font-size:10px;">宏参</span>` : ""}</td>
                    <td><span class="badge ${j.job_type === "alert" ? "badge-warn" : j.job_type === "doc_snapshot" ? "badge-ok" : "badge-accent"}">${j.job_type === "doc_snapshot" ? (j.export_format || "docx").toUpperCase() : j.job_type.toUpperCase()}</span></td>
                    <td class="mono" title="${esc(j.cron_expr || `${j.interval_minutes}m`)}">${esc(j.cron_expr ? j.cron_expr : `${j.interval_minutes}m`)}</td>
                    <td><span class="badge ${j.last_status === "error" ? "badge-danger" : j.last_status === "alert" ? "badge-warn" : "badge-ok"}">${j.last_status || "IDLE"}</span></td>
                    <td>
                      <span class="row-actions">
                        <button class="btn btn-xs btn-primary" data-jrun="${j.id}">${t("ops.runNow")}</button>
                        <button class="btn btn-xs" data-jedit="${j.id}">编辑</button>
                        <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-jdel="${j.id}">${t("act.delete")}</button>
                      </span>
                    </td>
                  </tr>`;
                }).join("") || `<tr><td colspan="5" class="empty-cell">${t("msg.noData")}</td></tr>`}</tbody>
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
                <button type="button" class="btn btn-xs" id="btnOpsAuditExportCsv">导出 CSV</button>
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
        <div class="panel" style="margin-top:8px;min-height:0;">
          <div class="panel-head">
            <h2 class="panel-title">外链分享管控台账 (${this.shares.length})</h2>
          </div>
          <div class="table-wrap" style="max-height:210px;">
            <table class="data-table" style="table-layout:fixed;">
              <thead><tr><th style="width:76px;">类型</th><th>标题</th><th style="width:140px;">过期时间</th><th style="width:86px;">查看/限次</th><th style="width:128px;">安全策略</th><th style="width:110px;">操作</th></tr></thead>
              <tbody id="opsSharesBody">${this.shares.map((s) => `
                <tr>
                  <td><span class="badge badge-accent">${esc(s.target_type)}</span></td>
                  <td style="font-weight:600;overflow:hidden;text-overflow:ellipsis;" title="${esc(s.title)}">${esc(s.title)}</td>
                  <td class="mono" style="font-size:11px;color:var(--text-secondary);">${esc(s.expires_at || "永久")}</td>
                  <td class="num mono">${s.view_count || 0} / ${s.max_views > 0 ? s.max_views : "∞"}</td>
                  <td>
                    ${s.has_passcode ? `<span class="badge">提取码</span>` : ""}
                    ${s.has_password ? `<span class="badge">密码</span>` : ""}
                    <span class="badge ${s.allow_export ? "badge-ok" : "badge-danger"}">${s.allow_export ? "可导出" : "禁导出"}</span>
                  </td>
                  <td>
                    <span class="row-actions">
                      <button class="btn btn-xs" data-share-copy="${esc(s.url_path)}">复制</button>
                      <button class="btn btn-xs btn-ghost" style="color:var(--danger);" data-share-revoke="${esc(s.token)}" data-share-title="${esc(s.title)}">吊销</button>
                    </span>
                  </td>
                </tr>`).join("") || `<tr><td colspan="6" class="empty-cell">暂无外链分享记录</td></tr>`}</tbody>
            </table>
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
    } else if (this.activeTab === "enterprise") {
      bodyHtml = `<div id="opsEnterprisePane" style="margin-top:8px;"></div>`;
    } else if (this.activeTab === "assets") {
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
        <div class="panel" style="margin-top:8px;margin-bottom:56px;min-height:0;">
          <div class="panel-head">
            <h2 class="panel-title">🗺 Protomaps 离线地图包 (.pmtiles) (${(this.pmtiles || []).length})</h2>
            <div class="toolbar-inline">
              <input type="file" id="opsPmtilesFileInp" accept=".pmtiles" style="display:none;" />
              <button type="button" class="btn btn-xs btn-primary" id="btnOpsUploadPmtiles">+ 上传 .pmtiles</button>
            </div>
          </div>
          <div class="table-wrap" style="max-height:220px;">
            <table class="data-table">
              <thead><tr><th>地图包文件名</th><th class="num" style="width:96px;">体积</th><th>Protomaps 地址</th><th style="width:120px;">操作</th></tr></thead>
              <tbody id="opsPmtilesBox">${(this.pmtiles || []).map((pm) => `
                <tr>
                  <td class="mono" style="font-weight:600;">${esc(pm.filename)}</td>
                  <td class="num mono">${pm.size_kb} KB</td>
                  <td class="mono" style="font-size:11px;">${esc(pm.pmtiles_url)}</td>
                  <td>
                    <span class="row-actions">
                      <button type="button" class="btn btn-xs" data-pm-copy="${esc(pm.pmtiles_url)}">复制</button>
                      <button type="button" class="btn btn-xs btn-ghost" data-pm-del="${esc(pm.filename)}" style="color:var(--danger);">删除</button>
                    </span>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-cell">—</td></tr>`}</tbody>
            </table>
          </div>
        </div>
      `;
    } else if (this.activeTab === "edge_sync") {
      bodyHtml = `<div id="opsEdgeSyncMount"></div>`;
    } else if (this.activeTab === "actions") {
      bodyHtml = `
        <div class="ops-split-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;min-height:0;flex:1;">
          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">⚡ 受控指令注册表 (${this.actionCommands.length})</h2>
              <button type="button" class="btn btn-xs btn-primary" id="btnOpsNewActionCmd">+ 新增受控指令</button>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>编码</th><th>名称</th><th>类型</th><th>操作</th></tr></thead>
                <tbody>
                  ${this.actionCommands.map((c) => `
                    <tr>
                      <td class="mono">${esc(c.code)}</td>
                      <td style="font-weight:600;">${esc(c.name)}</td>
                      <td><span class="badge badge-accent">${esc(c.kind)}</span></td>
                      <td>
                        <span class="row-actions">
                          <button type="button" class="btn btn-xs" data-act-run-sync="${esc(c.code)}">同步试跑</button>
                          <button type="button" class="btn btn-xs" data-act-run-async="${esc(c.code)}">异步</button>
                          <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-act-del="${c.id}">删</button>
                        </span>
                      </td>
                    </tr>
                  `).join("") || '<tr><td colspan="4" class="empty-cell">暂无受控指令</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" style="min-height:0;">
            <div class="panel-head">
              <h2 class="panel-title">执行回执与审计日志 (${this.actionJobs.length})</h2>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>任务ID</th><th>指令</th><th>模式</th><th>状态</th><th class="num">耗时</th><th>输出摘要</th></tr></thead>
                <tbody>
                  ${this.actionJobs.map((j) => `
                    <tr>
                      <td class="mono">${esc(j.job_uid)}</td>
                      <td class="mono">${esc(j.command_code)}</td>
                      <td>${esc(j.mode)}</td>
                      <td><span class="badge ${j.status === "success" ? "badge-ok" : j.status === "running" ? "badge-warn" : "badge-danger"}">${esc(j.status)}</span></td>
                      <td class="num mono">${j.duration_ms}ms</td>
                      <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(j.output_value || j.stdout || j.stderr)}">${esc(j.output_value || j.stdout || j.stderr || "—")}</td>
                    </tr>
                  `).join("") || '<tr><td colspan="6" class="empty-cell">—</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <div class="panel" style="margin-top:8px;min-height:0;">
          <div class="panel-head">
            <h2 class="panel-title">✅ 待审批数据回写队列 (${(this.writebackApprovals || []).filter((x) => x.status === "pending").length} 待审 / ${(this.writebackApprovals || []).length})</h2>
          </div>
          <div class="table-wrap" style="max-height:190px;">
            <table class="data-table">
              <thead><tr><th style="width:150px;">审批单号</th><th style="width:130px;">提交时间</th><th style="width:82px;">提交人</th><th style="width:108px;">目标表</th><th>变更摘要</th><th style="width:74px;">状态</th><th style="width:130px;">操作</th></tr></thead>
              <tbody>
                ${(this.writebackApprovals || []).map((a) => `
                  <tr>
                    <td class="mono" style="font-size:11px;">${esc(a.approval_uid)}</td>
                    <td class="mono" style="font-size:11px;color:var(--text-secondary);">${esc(a.created_at)}</td>
                    <td>${esc(a.submitter)}</td>
                    <td class="mono">${esc(a.table_name)}</td>
                    <td style="font-size:11.5px;">${esc(a.summary)}${a.reason ? ` · ${esc(a.reason)}` : ""}</td>
                    <td><span class="badge ${a.status === "approved" ? "badge-ok" : a.status === "rejected" ? "badge-danger" : "badge-warn"}">${esc(a.status)}</span></td>
                    <td>
                      ${a.status === "pending"
                        ? `<span class="row-actions">
                            <button type="button" class="btn btn-xs btn-primary" data-apv-ok="${esc(a.approval_uid)}">✓ 批准</button>
                            <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-apv-no="${esc(a.approval_uid)}">驳回</button>
                          </span>`
                        : `<span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">${esc(a.reviewer || "—")}</span>`}
                    </td>
                  </tr>
                `).join("") || '<tr><td colspan="7" class="empty-cell">—</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
        <div class="panel" style="margin-top:8px;margin-bottom:64px;min-height:0;">
          <div class="panel-head">
            <h2 class="panel-title">📝 组件数据修改与曲线拖拽回写审计 (${(this.writebackAudits || []).length})</h2>
          </div>
          <div class="table-wrap" style="max-height:230px;">
            <table class="data-table">
              <thead><tr><th style="width:155px;">批次号</th><th style="width:136px;">时间</th><th style="width:82px;">操作人</th><th style="width:116px;">目标表</th><th>前后值 Diff 摘要</th><th style="width:94px;">操作</th></tr></thead>
              <tbody>
                ${(this.writebackAudits || []).map((b) => {
                  const diffTxt = (b.items || []).slice(0, 3).map((it) => {
                    const f = Object.keys(it.after || {})[0] || "";
                    return `${it.pk_value}.${f}: ${it.before?.[f] ?? "—"}→${it.after?.[f] ?? "—"}`;
                  }).join("；") + ((b.items || []).length > 3 ? ` 等${b.count}项` : "");
                  return `
                    <tr>
                      <td class="mono" style="font-size:11px;">${esc(b.batch_id)}</td>
                      <td class="mono" style="font-size:11px;color:var(--text-secondary);">${esc(b.created_at)}</td>
                      <td>${esc(b.username)}</td>
                      <td class="mono">${esc(b.table_name)}</td>
                      <td class="mono" style="font-size:11px;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(diffTxt)}">${esc(diffTxt || "—")}</td>
                      <td><button type="button" class="btn btn-xs" data-wb-rollback="${esc(b.batch_id)}">↺ 撤销回滚</button></td>
                    </tr>
                  `;
                }).join("") || '<tr><td colspan="6" class="empty-cell">—</td></tr>'}
              </tbody>
            </table>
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
          <button type="button" class="seg-btn ${this.activeTab === "enterprise" ? "active" : ""}" data-ops-tab="enterprise">${t("ops.enterprise")}</button>
          <button type="button" class="seg-btn ${this.activeTab === "edge_sync" ? "active" : ""}" data-ops-tab="edge_sync">${t("ops.edgeSync")}</button>
          <button type="button" class="seg-btn ${this.activeTab === "actions" ? "active" : ""}" data-ops-tab="actions">⚡ 指令与动作 (${this.actionCommands.length})</button>
        </div>
        <span class="kpi-sep"></span>
        <div class="kpi-item"><span class="kpi-label">RAM</span><span class="kpi-val mono">${d.memory_mb}</span><span class="kpi-unit">MB</span></div>
        <div class="kpi-item"><span class="kpi-label">DB</span><span class="kpi-val mono">${d.meta_db_kb}</span><span class="kpi-unit">KB</span></div>
        <div class="kpi-item"><span class="kpi-label">Cache</span><span class="kpi-val mono">${(d.cache && d.cache.hit_rate_pct) || 0}%</span></div>
        <div style="flex:1;"></div>
        <button type="button" class="btn btn-xs" id="btnOpsSystemBackup">${t("act.backup")}</button>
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

    const _downloadAuthBlob = async (url, fallbackName) => {
      try {
        const resp = await fetch(url, { headers: buildAuthHeaders() });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = fallbackName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      } catch (err) {
        showToast(`下载失败: ${err?.message || err}`, "danger");
      }
    };
    document.getElementById("btnOpsAuditExportCsv")?.addEventListener("click", () => _downloadAuthBlob("/api/audit-logs/export", "audit_logs.csv"));
    document.getElementById("btnOpsSystemBackup")?.addEventListener("click", () => _downloadAuthBlob("/api/system/backup", "report_backup.db"));

    if (this.activeTab === "edge_sync") {
      const mount = document.getElementById("opsEdgeSyncMount");
      if (mount) {
        this._edgeSyncState = this._edgeSyncState || {};
        renderEdgeSyncPanel(mount, this.ctx, this._edgeSyncState);
      }
    }

    document.getElementById("btnOpsRefresh")?.addEventListener("click", () => this.refresh());
    document.getElementById("btnOpsNewActionCmd")?.addEventListener("click", () => {
      this.ctx.openModal(
        "⚡ 新增受控后台指令",
        `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>指令编码</label><input class="ctrl-input mono" id="actCmdCode" placeholder="cmd_custom_check" />
          <label>指令名称</label><input class="ctrl-input" id="actCmdName" placeholder="自定义诊断任务" />
          <label>执行引擎</label><select class="ctrl-select" id="actCmdKind"><option value="python">Python 沙箱</option><option value="http">HTTP 回调</option><option value="sql">SQL 参数化查询</option></select>
          <label>指令模板</label><textarea class="ctrl-textarea mono" id="actCmdTpl" rows="4">result = f"收到参数: {param('value', 'ok')}"</textarea>
        </div>`,
        `<button class="btn" id="actCmdCancel">取消</button><button class="btn btn-primary" id="actCmdSave">保存指令</button>`,
        { wide: true }
      );
      document.getElementById("actCmdCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("actCmdSave")?.addEventListener("click", async () => {
        try {
          await api.createActionCommand({
            code: document.getElementById("actCmdCode")?.value.trim() || "",
            name: document.getElementById("actCmdName")?.value.trim() || "",
            kind: document.getElementById("actCmdKind")?.value || "python",
            template: document.getElementById("actCmdTpl")?.value || "",
          });
          this.ctx.closeModal();
          showToast("受控指令已注册", "ok");
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-act-run-sync]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.execActionCommand({ command_code: btn.dataset.actRunSync, mode: "sync", params: { region: "华东", threshold: 80 } });
          showToast(res.output_value || res.stdout || "执行完成", res.ok ? "ok" : "danger");
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-act-run-async]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.execActionCommand({ command_code: btn.dataset.actRunAsync, mode: "async", params: { region: "华东" } });
          showToast(`已提交非阻塞任务 ${res.job_uid}`, "info");
          setTimeout(() => this.refresh(), 900);
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-act-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.confirmDanger("删除受控指令", "删除后关联大屏按钮将无法调用该指令，确认继续？", async () => {
          await api.deleteActionCommand(Number(btn.dataset.actDel));
          showToast("已删除受控指令", "ok");
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-wb-rollback]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bid = btn.dataset.wbRollback;
        this.ctx.confirmDanger("撤销数据回写", `确认将批次 ${bid} 修改的数据全部恢复为修改前原值？`, async () => {
          const res = await api.rollbackWriteback(bid);
          showToast(`已撤销批次 ${bid}（恢复 ${res.reverted ?? res.rolled_back ?? 0} 条）`, "ok");
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-apv-ok]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.apvOk;
        this.ctx.confirmDanger("批准数据落库", `确认批准审批单 ${uid} 并将数据正式写入业务数据库？`, async () => {
          const res = await api.reviewWritebackApproval(uid, true, "运维中心批准");
          showToast(`已批准落库（批次 ${res.writeback?.batch_id || ""}）`, "ok");
          await this.refresh();
        });
      });
    });
    root.querySelectorAll("[data-apv-no]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uid = btn.dataset.apvNo;
        this.ctx.confirmDanger("驳回数据变更", `确认驳回审批单 ${uid}？`, async () => {
          await api.reviewWritebackApproval(uid, false, "运维中心驳回");
          showToast(`已驳回审批单 ${uid}`, "info");
          await this.refresh();
        });
      });
    });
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
          if (box) box.innerHTML = `<span style="color:${res.ok ? "var(--ok)" : "var(--warn)"};">${esc(res.message || "")}</span>`;
          showToast(res.ok ? "测试邮件发送成功" : (res.message || "未配置 SMTP"), res.ok ? "ok" : "warn");
        } catch (err) {
          if (box) box.innerHTML = `<span style="color:var(--danger);">${esc(err?.message || err)}</span>`;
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

    document.getElementById("btnOpsUploadPmtiles")?.addEventListener("click", () => {
      document.getElementById("opsPmtilesFileInp")?.click();
    });
    document.getElementById("opsPmtilesFileInp")?.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        await api.uploadPmtiles(f);
        showToast(`离线地图包已上传: ${f.name}`, "ok");
        await this.refresh();
      } catch (err) {
        showToast(err.message, "danger");
      } finally {
        e.target.value = "";
      }
    });
    root.querySelectorAll("[data-pm-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard?.writeText(btn.dataset.pmCopy);
          showToast("已复制地址", "ok");
        } catch {
          showToast(btn.dataset.pmCopy, "info");
        }
      });
    });
    root.querySelectorAll("[data-pm-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fname = btn.dataset.pmDel;
        this.ctx.confirmDanger("删除离线地图包", `确认删除「${fname}」？`, async () => {
          try {
            await api.deletePmtiles(fname);
            showToast("已删除", "ok");
            await this.refresh();
          } catch (err) {
            showToast(err.message, "danger");
          }
        });
      });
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
    if (this.activeTab === "enterprise") {
      renderEnterpriseOpsPanels(document.getElementById("opsEnterprisePane"), this.ctx);
    }

    root.querySelectorAll("[data-jrun]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api.runJobNow(Number(btn.dataset.jrun));
          showToast(`${res.status.toUpperCase()}: ${res.message}`, res.status === "error" ? "danger" : "ok");
          await this.refresh();
        } catch (err) { showToast(err.message, "danger"); }
      });
    });
    root.querySelectorAll("[data-jedit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = Number(btn.dataset.jedit);
        const found = this.jobs.find((x) => x.id === jid);
        if (found) this.openCreateJobModal(found);
      });
    });
    root.querySelectorAll("[data-share-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const fullUrl = `${window.location.origin}${btn.dataset.shareCopy || ""}`;
        await navigator.clipboard?.writeText(fullUrl).catch(() => {});
        showToast("已复制分享链接", "ok");
      });
    });
    root.querySelectorAll("[data-share-revoke]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tok = btn.dataset.shareRevoke;
        const title = btn.dataset.shareTitle || tok;
        this.ctx.confirmDanger("吊销外链分享", `确认立即吊销「${title}」的外链分享？吊销后已发出的链接将立即失效。`, async () => {
          await api.revokeShare(tok);
          showToast("外链已吊销", "ok");
          await this.refresh();
        });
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

  openCreateJobModal(existingJob = null) {
    const reports = this.ctx.getReports();
    const docs = this.ctx.getDocuments ? this.ctx.getDocuments() : [];
    const datasets = this.ctx.getDatasets();
    const j = existingJob || null;
    const isEdit = Boolean(j && j.id);
    const escAttr = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    this.ctx.openModal(
      isEdit ? `编辑定时任务 #${j.id}` : t("ops.jobs"),
      `
        <div class="prop-grid" style="grid-template-columns:92px 1fr;">
          <label>${t("col.name")}</label><input class="ctrl-input" id="jbName" value="${escAttr(j ? j.name : "定时文档报告输出")}" />
          <label>${t("col.type")}</label>
          <select class="ctrl-select" id="jbType">
            <option value="doc_snapshot" ${(!j || j.job_type === "doc_snapshot") ? "selected" : ""}>doc_snapshot (文档输出)</option>
            <option value="snapshot" ${(j && j.job_type === "snapshot") ? "selected" : ""}>snapshot (表单快照)</option>
            <option value="alert" ${(j && j.job_type === "alert") ? "selected" : ""}>alert (阈值告警)</option>
            <option value="edge_sync" ${(j && j.job_type === "edge_sync") ? "selected" : ""}>edge_sync (边缘断网补传)</option>
          </select>
          <label id="jbTargetLbl">Document</label>
          <select class="ctrl-select" id="jbTarget">${docs.map((d) => `<option value="${d.id}">${escAttr(d.name)}</option>`).join("")}</select>
          <label>Dataset</label>
          <select class="ctrl-select" id="jbDs">${datasets.map((d) => `<option value="${escAttr(d.code)}" ${(j && j.dataset_code === d.code) ? "selected" : ""}>${escAttr(d.name)}</option>`).join("")}</select>
          <label>CRON 预设</label>
          <select class="ctrl-select" id="jbCronPreset">
            <option value="">按分钟间隔执行</option>
            <option value="0 8 * * 1-5">工作日早 8:00 (0 8 * * 1-5)</option>
            <option value="0 0 * * *">每日零点 (0 0 * * *)</option>
            <option value="0 9 * * 1">每周一 9:00 (0 9 * * 1)</option>
            <option value="0 * * * *">每小时整点 (0 * * * *)</option>
            <option value="custom">自定义 5 段 CRON...</option>
          </select>
          <label>CRON 表达式</label><input class="ctrl-input mono" id="jbCron" value="${escAttr(j ? j.cron_expr : "")}" placeholder="留空按间隔执行，如 0 8 * * 1-5" />
          <label>Interval(m)</label><input type="number" class="ctrl-input mono" id="jbIntv" value="${j ? (j.interval_minutes || 60) : 1440}" min="1" />
          <label>邮件附件收件人</label><input class="ctrl-input" id="jbMailTo" value="${escAttr(j ? j.mail_to : "")}" placeholder="ops@example.com,boss@example.com" />
          <label>动态参数 JSON</label>
          <div style="display:flex;flex-direction:column;gap:4px;">
            <input class="ctrl-input mono" id="jbParamsJson" value="${escAttr(j ? (j.params_json || "{}") : "{}")}" placeholder='{"date":"#{_yesterday}","month":"#{_last_month}"}' />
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
          <label>Alert Field</label><input class="ctrl-input mono" id="jbField" value="${escAttr(j ? j.alert_field : "temp_c")}" />
          <label>Op / Val</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="jbOp">
              <option value="gt" ${(!j || j.alert_op === "gt") ? "selected" : ""}>&gt;</option>
              <option value="lt" ${(j && j.alert_op === "lt") ? "selected" : ""}>&lt;</option>
              <option value="gte" ${(j && j.alert_op === "gte") ? "selected" : ""}>&gt;=</option>
            </select>
            <input type="number" class="ctrl-input mono" id="jbVal" value="${j ? (j.alert_threshold ?? 60) : 60}" />
          </div>
          <label>Webhook</label><input class="ctrl-input" id="jbHook" value="${escAttr(j ? j.webhook_url : "")}" placeholder="https://oapi.dingtalk.com/..." />
        </div>
      `,
      `<button class="btn" id="mdlCancel">${t("act.cancel")}</button>
       <button class="btn btn-primary" id="mdlJobOk">${isEdit ? "保存修改" : t("act.confirm")}</button>`
    );

    const typeSel = document.getElementById("jbType");
    const targetSel = document.getElementById("jbTarget");
    const targetLbl = document.getElementById("jbTargetLbl");
    const fmtSel = document.getElementById("jbFmt");
    const syncJobTypeUI = () => {
      const jt = typeSel.value;
      if (jt === "doc_snapshot") {
        targetLbl.textContent = "Document";
        targetSel.innerHTML = docs.map((d) => `<option value="${d.id}">${escAttr(d.name)}</option>`).join("");
        fmtSel.innerHTML = `<option value="docx">docx (Word)</option><option value="wps">wps (WPS)</option><option value="doc">doc</option><option value="pdf">pdf</option><option value="ofd">ofd (国标版式)</option><option value="html">html</option>`;
      } else {
        targetLbl.textContent = "Report";
        targetSel.innerHTML = reports.map((r) => `<option value="${r.id}">${escAttr(r.name)}</option>`).join("");
        fmtSel.innerHTML = `<option value="xlsx">xlsx</option><option value="ofd">ofd (国标版式)</option><option value="html">html</option>`;
      }
      if (j && j.target_id) targetSel.value = String(j.target_id);
      if (j && j.export_format) fmtSel.value = j.export_format;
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
        const payload = {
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
          enabled: j ? Boolean(j.enabled) : true,
        };
        if (isEdit) await api.updateJob(j.id, payload);
        else await api.createJob(payload);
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
