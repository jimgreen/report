/**
 * v20.0 高密度工程风工作台模块：
 * 1. 时序数据库（TDengine / InfluxDB / ClickHouse）高频采集与降采样工作台
 * 2. 自然语言取数（NL2SQL）与初期建模辅助草稿生成器
 * 3. 边缘站区与总部中心库断网缓存（Outbox）与定时同步控制台
 */

import { api, showToast } from "./api.js";
import { t } from "./i18n.js";

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const _WAVE_COLORS = ["#2563EB", "#0D9488", "#D97706", "#7C3AED", "#DC2626"];

function _buildTsdbSparklineSvg(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    return `<div class="empty-cell" style="height:108px;display:flex;align-items:center;justify-content:center;">—</div>`;
  }
  const byMetric = new Map();
  [...rows].reverse().forEach((r) => {
    const m = String(r.metric || "value");
    const v = Number(r.value);
    if (!Number.isFinite(v)) return;
    if (!byMetric.has(m)) byMetric.set(m, []);
    byMetric.get(m).push(v);
  });
  const entries = [...byMetric.entries()].slice(0, 4);
  if (!entries.length) {
    return `<div class="empty-cell" style="height:108px;display:flex;align-items:center;justify-content:center;">—</div>`;
  }
  const W = 520;
  const H = 92;
  const padX = 8;
  const padY = 8;
  const legendItems = [];
  const paths = entries.map(([metric, vals], idx) => {
    const color = _WAVE_COLORS[idx % _WAVE_COLORS.length];
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const pts = vals.map((v, i) => {
      const x = padX + (vals.length === 1 ? (W - padX * 2) / 2 : (i / (vals.length - 1)) * (W - padX * 2));
      const y = H - padY - ((v - minV) / span) * (H - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const lastV = vals[vals.length - 1];
    legendItems.push(
      `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;"><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${color};"></i><span class="mono">${esc(metric)}=<strong>${lastV}</strong></span><span style="color:var(--text-tertiary);">(${minV}~${maxV})</span></span>`
    );
    return `<polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" points="${pts.join(" ")}" />`;
  });
  return `
    <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:4px;">${legendItems.join("")}</div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:96px;display:block;background:var(--bg-subtle);border:1px solid var(--border);border-radius:4px;">
      <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="var(--border)" stroke-dasharray="3,3" stroke-width="0.8" />
      ${paths.join("")}
    </svg>
  `;
}

// ======================== 1. 时序数据库高频采集工作台 ========================

export async function renderTsdbPanel(container, ctx, state = {}) {
  const curState = state;
  let inFlight = false;
  const loadAndDraw = async (isAuto = false) => {
    if (inFlight) return;
    if (isAuto) {
      const ae = document.activeElement;
      if (ae && container.contains(ae) && ["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName)) return;
    }
    inFlight = true;
    try {
    if (!isAuto) container.innerHTML = `<div class="empty-cell">...</div>`;
    let overview = { job_count: 0, running_count: 0, total_points: 0, avg_lag_ms: 0 };
    let jobs = [];
    try {
      [overview, jobs] = await Promise.all([api.tsdbOverview(), api.listTsdbJobs()]);
    } catch (err) {
      container.innerHTML = `<div class="empty-cell">${esc(err.message)}</div>`;
      return;
    }

    if (!curState.selectedJobId && jobs.length) curState.selectedJobId = jobs[0].id;
    const selJob = jobs.find((j) => j.id === curState.selectedJobId) || jobs[0] || null;
    if (selJob) curState.selectedJobId = selJob.id;
    const winVal = curState.sampleWindow || "raw";
    const aggVal = curState.sampleAgg || "avg";

    let samplesRes = { fields: [], rows: [], total: 0 };
    let queryPreview = "";
    if (selJob) {
      try {
        [samplesRes] = await Promise.all([
          api.queryTsdbSamples(selJob.code, { window: winVal, agg: aggVal, limit: 60 }),
        ]);
        const qRes = await api.buildTsdbQuery({
          engine: selJob.engine,
          table: selJob.source_target || selJob.code,
          metric_fields: selJob.metrics && selJob.metrics.length ? selJob.metrics : ["value"],
          window: selJob.downsample_window || "1m",
          agg_fn: selJob.agg_fn || "avg",
          limit: selJob.batch_size || 200,
        });
        queryPreview = qRes.query || "";
      } catch {
        samplesRes = { fields: [], rows: [], total: 0 };
      }
    }

    const sources = (ctx.getSources?.() || []).filter((s) =>
      ["tdengine", "influxdb", "clickhouse"].includes(String(s.type || "").toLowerCase())
    );

    container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;">
        <div class="kpi-strip">
          <div class="kpi-item"><span class="kpi-label">采集任务</span><span class="kpi-val mono">${overview.job_count}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">运行中</span><span class="kpi-val mono" style="color:var(--ok);">${overview.running_count}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">累计点位</span><span class="kpi-val mono">${overview.total_points}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">平均延迟</span><span class="kpi-val mono">${overview.avg_lag_ms}</span><span class="kpi-unit">ms</span></div>
          <div style="flex:1;"></div>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;">
            <input type="checkbox" id="chkTsdbAuto" ${curState.autoRefresh ? "checked" : ""} /> 2s 自动刷新
          </label>
          <button type="button" class="btn btn-xs btn-primary" id="btnTsdbNew">+ 新建采集任务</button>
          <button type="button" class="btn btn-xs" id="btnTsdbRefresh">${t("act.refresh")}</button>
        </div>

        <div class="card" style="padding:0;overflow:hidden;">
          <div class="table-wrap" style="max-height:190px;overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>任务编码</th><th>任务名称</th><th>引擎</th><th>目标表/Measurement</th><th>周期(ms)</th><th>降采样</th><th>累计点</th><th>状态</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${jobs
                  .map(
                    (j) => `
                  <tr data-tsdb-pick="${j.id}" style="cursor:pointer;${selJob && selJob.id === j.id ? "background:var(--bg-selected);" : ""}">
                    <td class="mono">${esc(j.code)}</td>
                    <td><strong>${esc(j.name)}</strong></td>
                    <td><span class="badge badge-accent">${esc(String(j.engine).toUpperCase())}</span></td>
                    <td class="mono" style="font-size:11px;">${esc(j.source_target || "—")}</td>
                    <td class="mono">${j.interval_ms}</td>
                    <td class="mono">${esc(j.downsample_window)} / ${esc(j.agg_fn)}</td>
                    <td class="mono">${j.total_points}</td>
                    <td><span class="badge ${j.enabled ? "badge-ok" : ""}">${j.enabled ? "运行中" : "已停止"}</span></td>
                    <td>
                      <div class="toolbar-inline" style="gap:4px;">
                        <button type="button" class="btn btn-xs" data-tsdb-toggle="${j.id}" data-en="${j.enabled ? "1" : "0"}">${j.enabled ? "停止" : "启动"}</button>
                        <button type="button" class="btn btn-xs btn-primary" data-tsdb-pull="${j.id}">立即采样</button>
                        <button type="button" class="btn btn-xs" data-tsdb-mat="${j.id}">物化数据集</button>
                        <button type="button" class="btn btn-xs btn-danger" data-tsdb-del="${j.id}" data-name="${esc(j.name)}">删</button>
                      </div>
                    </td>
                  </tr>`
                  )
                  .join("") || '<tr><td colspan="9" class="empty-cell">—</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        ${
          selJob
            ? `
          <div style="display:grid;grid-template-columns:1fr 1.25fr;gap:8px;flex:1;min-height:0;">
            <div class="card" style="display:flex;flex-direction:column;gap:6px;padding:8px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <strong style="font-size:12.5px;">实时波形 · ${esc(selJob.code)}</strong>
                <span class="mono" style="font-size:11px;color:var(--text-secondary);">独立库: tsdb_cache.db | 物化集: ${esc(selJob.target_dataset_code || "未物化")}</span>
              </div>
              ${_buildTsdbSparklineSvg(samplesRes.rows)}
              <strong style="font-size:12px;margin-top:2px;">降采样查询语句 · ${esc(selJob.engine.toUpperCase())}</strong>
              <textarea class="ctrl-textarea mono" id="tsdbQueryPreview" rows="4" readonly style="font-size:11.5px;">${esc(queryPreview)}</textarea>
              <div style="display:flex;align-items:center;gap:6px;">
                <input class="ctrl-input mono" id="tsdbLineProtoInp" placeholder="telemetry,device_id=DEV-01 active_mw=142.8,voltage_kv=221.3" style="flex:1;font-size:11.5px;" />
                <button type="button" class="btn btn-xs btn-primary" id="btnTsdbLinePush">行协议写入</button>
              </div>
            </div>

            <div class="card" style="display:flex;flex-direction:column;gap:6px;padding:8px;min-height:0;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <strong style="font-size:12.5px;">实时采集样本 (${samplesRes.total})</strong>
                <div class="toolbar-inline" style="gap:4px;">
                  <select class="ctrl-select" id="tsdbSampleWin" style="height:24px;font-size:11.5px;">
                    ${["raw", "10s", "1m", "5m", "15m", "1h"].map((w) => `<option value="${w}" ${w === winVal ? "selected" : ""}>${w}</option>`).join("")}
                  </select>
                  <select class="ctrl-select" id="tsdbSampleAgg" style="height:24px;font-size:11.5px;">
                    ${["avg", "max", "min", "sum", "last"].map((a) => `<option value="${a}" ${a === aggVal ? "selected" : ""}>${a.toUpperCase()}</option>`).join("")}
                  </select>
                </div>
              </div>
              <div class="table-wrap" style="flex:1;overflow:auto;">
                <table class="data-table">
                  <thead>
                    <tr>${(samplesRes.fields || []).map((f) => `<th>${esc(f)}</th>`).join("")}</tr>
                  </thead>
                  <tbody>
                    ${(samplesRes.rows || [])
                      .slice(0, 50)
                      .map((r) => `<tr>${samplesRes.fields.map((f) => `<td class="mono" style="font-size:11.5px;">${esc(r[f] ?? "—")}</td>`).join("")}</tr>`)
                      .join("") || '<tr><td colspan="6" class="empty-cell">—</td></tr>'}
                  </tbody>
                </table>
              </div>
            </div>
          </div>`
            : ""
        }
      </div>
    `;

    container.querySelector("#btnTsdbRefresh")?.addEventListener("click", loadAndDraw);
    container.querySelector("#chkTsdbAuto")?.addEventListener("change", (e) => {
      curState.autoRefresh = Boolean(e.target.checked);
      if (curState.timerId) {
        clearInterval(curState.timerId);
        curState.timerId = null;
      }
      if (curState.autoRefresh) {
        curState.timerId = setInterval(() => {
          if (!document.body.contains(container)) {
            clearInterval(curState.timerId);
            curState.timerId = null;
            return;
          }
          loadAndDraw(true);
        }, 2000);
      }
    });
    container.querySelector("#tsdbSampleWin")?.addEventListener("change", (e) => {
      curState.sampleWindow = e.target.value;
      loadAndDraw();
    });
    container.querySelector("#tsdbSampleAgg")?.addEventListener("change", (e) => {
      curState.sampleAgg = e.target.value;
      loadAndDraw();
    });
    container.querySelectorAll("[data-tsdb-pick]").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        curState.selectedJobId = Number(tr.dataset.tsdbPick);
        loadAndDraw();
      });
    });
    container.querySelectorAll("[data-tsdb-toggle]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const jid = Number(btn.dataset.tsdbToggle);
        const en = btn.dataset.en === "1";
        try {
          if (en) await api.stopTsdbJob(jid);
          else await api.startTsdbJob(jid);
          showToast(en ? "已停止采集任务" : "已启动高频采集", "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-tsdb-pull]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const jid = Number(btn.dataset.tsdbPull);
        try {
          const r = await api.pullTsdbJob(jid, 12);
          showToast(`采样完成：写入 ${r.ingested} 点（${r.lag_ms}ms）`, "ok");
          curState.selectedJobId = jid;
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-tsdb-mat]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const jid = Number(btn.dataset.tsdbMat);
        try {
          const r = await api.materializeTsdbDataset(jid, "pivot");
          showToast(`已宽表物化数据集：${r.dataset_code}（可直连 ts_curve）`, "ok");
          await (ctx.refreshAll || ctx.reloadAll)?.();
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-tsdb-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jid = Number(btn.dataset.tsdbDel);
        ctx.confirmDanger("删除高频采集任务", `确认删除「${btn.dataset.name}」及其本地采样缓存？`, async () => {
          try {
            await api.deleteTsdbJob(jid);
            if (curState.selectedJobId === jid) curState.selectedJobId = null;
            showToast("已删除采集任务", "ok");
            loadAndDraw();
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });
    });
    container.querySelector("#btnTsdbLinePush")?.addEventListener("click", async () => {
      if (!selJob) return;
      const lp = (container.querySelector("#tsdbLineProtoInp")?.value || "").trim();
      if (!lp) return showToast("请输入行协议测点", "warn");
      try {
        const r = await api.ingestTsdbPoints(selJob.code, { line_protocol: lp });
        showToast(`行协议写入 ${r.ingested} 点成功`, "ok");
        loadAndDraw();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
    container.querySelector("#btnTsdbNew")?.addEventListener("click", () => {
      ctx.openModal(
        "新建时序高频采集任务",
        `
          <div class="prop-grid" style="grid-template-columns:96px 1fr;">
            <label>任务编码</label><input class="ctrl-input mono" id="tsNewCode" placeholder="ts_td_feeder_01" />
            <label>任务名称</label><input class="ctrl-input" id="tsNewName" placeholder="变电站馈线秒级采集" />
            <label>时序引擎</label>
            <select class="ctrl-select" id="tsNewEngine">
              <option value="tdengine">TDengine</option>
              <option value="influxdb">InfluxDB v2</option>
              <option value="clickhouse">ClickHouse</option>
            </select>
            <label>绑定数据源</label>
            <select class="ctrl-select" id="tsNewDs">
              <option value="0">内置离线/仿真采集</option>
              ${sources.map((s) => `<option value="${s.id}">${esc(s.name)} (${esc(s.type)})</option>`).join("")}
            </select>
            <label>表 / Measurement</label><input class="ctrl-input mono" id="tsNewTarget" value="power_grid.st_meters" />
            <label>指标列表</label><input class="ctrl-input mono" id="tsNewMetrics" value="active_mw,voltage_kv,freq_hz" />
            <label>采集周期(ms)</label>
            <select class="ctrl-select" id="tsNewIntv">
              <option value="500">500 ms</option>
              <option value="1000">1000 ms</option>
              <option value="2000" selected>2000 ms</option>
              <option value="5000">5000 ms</option>
              <option value="10000">10000 ms</option>
            </select>
            <label>降采样窗口</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="tsNewWin">
                <option value="raw">raw</option><option value="10s">10s</option><option value="1m" selected>1m</option><option value="5m">5m</option><option value="15m">15m</option><option value="1h">1h</option>
              </select>
              <select class="ctrl-select" id="tsNewAgg">
                <option value="avg" selected>AVG</option><option value="max">MAX</option><option value="min">MIN</option><option value="sum">SUM</option><option value="last">LAST</option>
              </select>
            </div>
          </div>
        `,
        `<button class="btn" id="tsNewCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="tsNewSave">${t("act.save")}</button>`
      );
      document.getElementById("tsNewCancel")?.addEventListener("click", () => ctx.closeModal());
      document.getElementById("tsNewSave")?.addEventListener("click", async () => {
        try {
          const metrics = (document.getElementById("tsNewMetrics")?.value || "")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean);
          const created = await api.createTsdbJob({
            code: document.getElementById("tsNewCode")?.value || "",
            name: document.getElementById("tsNewName")?.value || "",
            engine: document.getElementById("tsNewEngine")?.value || "tdengine",
            datasource_id: Number(document.getElementById("tsNewDs")?.value || 0),
            source_target: document.getElementById("tsNewTarget")?.value || "",
            metrics,
            interval_ms: Number(document.getElementById("tsNewIntv")?.value || 2000),
            downsample_window: document.getElementById("tsNewWin")?.value || "1m",
            agg_fn: document.getElementById("tsNewAgg")?.value || "avg",
          });
          ctx.closeModal();
          curState.selectedJobId = created.id;
          showToast("已新建高频采集任务", "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    } finally {
      inFlight = false;
    }
  };
  await loadAndDraw();
}

// ======================== 2. 自然语言取数与辅助草稿生成 ========================

export function renderNlModelingPanel(container, ctx, state = {}) {
  const curState = state;
  const sources = ctx.getSources?.() || [];
  const scenes = ctx.getScenes?.() || [{ code: "general", name: "通用场景" }];
  const presets = [
    "按区域统计销售额汇总并降序排行前5",
    "查询温度超过50的设备列表",
    "按产品类别统计平均利润和订单数",
    "按监测对象统计实测出力最大值前6",
  ];

  const draw = () => {
    const res = curState.lastResult || null;
    const draft = curState.lastDraft || null;
    const saved = curState.lastSaved || null;

    container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;height:100%;min-height:0;">
        <div class="kpi-strip" style="gap:6px;">
          <select class="ctrl-select" id="nlDsSelect" style="width:190px;height:26px;">
            <option value="">自动匹配数据源</option>
            ${sources.map((s) => `<option value="${s.id}" ${String(curState.datasourceId || "") === String(s.id) ? "selected" : ""}>${esc(s.name)} (${esc(s.type)})</option>`).join("")}
          </select>
          <input class="ctrl-input" id="nlQuestionInp" style="flex:1;height:26px;" value="${esc(curState.question || presets[0])}" placeholder="输入自然语言取数需求..." />
          <button type="button" class="btn btn-xs btn-primary" id="btnNlRun">生成 SQL 并试跑</button>
        </div>

        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${presets.map((p) => `<button type="button" class="mini-tag" data-nl-preset="${esc(p)}">${esc(p)}</button>`).join("")}
        </div>

        <div style="display:grid;grid-template-columns:1fr 1.15fr;gap:8px;flex:1;min-height:0;">
          <div class="card" style="display:flex;flex-direction:column;gap:6px;padding:8px;min-height:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <strong style="font-size:12.5px;">生成的只读 SQL${res ? ` · ${esc(res.datasource_name || "")}${res.table_name ? ` / ${esc(res.table_name)}` : ""}` : ""}</strong>
              ${res ? `<span class="badge badge-ok">${esc(res.mode || "offline")} · ${res.elapsed_ms ?? 0}ms</span>` : ""}
            </div>
            <textarea class="ctrl-textarea mono" id="nlSqlBox" rows="6" style="font-size:12px;">${esc(curState.sql || (res ? res.sql : ""))}</textarea>
            ${res ? `<div style="font-size:12px;color:var(--text-secondary);">${esc(res.explanation)}</div>` : ""}

            <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:2px;display:flex;flex-direction:column;gap:6px;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <strong style="font-size:12px;">辅助草稿目标</strong>
                <label style="font-size:12px;"><input type="checkbox" class="nl-tgt-chk" value="dataset" checked /> 数据集</label>
                <label style="font-size:12px;"><input type="checkbox" class="nl-tgt-chk" value="report" checked /> 报表</label>
                <label style="font-size:12px;"><input type="checkbox" class="nl-tgt-chk" value="dashboard" checked /> 大屏</label>
                <label style="font-size:12px;"><input type="checkbox" class="nl-tgt-chk" value="document" checked /> 文档</label>
                <select class="ctrl-select" id="nlSceneSelect" style="height:24px;width:130px;margin-left:auto;">
                  ${scenes.map((sc) => `<option value="${esc(sc.code)}" ${(curState.sceneCode || "general") === sc.code ? "selected" : ""}>${esc(sc.name)}</option>`).join("")}
                </select>
              </div>
              <div class="toolbar-inline" style="gap:6px;">
                <button type="button" class="btn btn-xs" id="btnNlDraftPreview">预览草稿包</button>
                <button type="button" class="btn btn-xs btn-primary" id="btnNlDraftSave">一键落库生成</button>
              </div>
              ${
                draft
                  ? `<div style="font-size:11.5px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;background:var(--bg-subtle);">
                      <div><strong>草稿预览：</strong>数据集 <code class="mono">${esc(draft.drafts?.dataset?.code || "")}</code> · 报表 / 大屏 / 文档结构就绪</div>
                    </div>`
                  : ""
              }
              ${
                saved
                  ? `<div style="font-size:11.5px;padding:6px 8px;border:1px solid var(--ok);border-radius:6px;background:var(--ok-soft, rgba(13,148,136,0.1));display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                      <strong>已落库生成：</strong>
                      ${Object.entries(saved.created || {})
                        .map(([k, v]) => `<button type="button" class="btn btn-xs" data-nl-open="${esc(k)}" data-nl-id="${v.id}">打开 ${esc(k)}: ${esc(v.code)} →</button>`)
                        .join("")}
                    </div>`
                  : ""
              }
            </div>
          </div>

          <div class="card" style="display:flex;flex-direction:column;gap:6px;padding:8px;min-height:0;">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <strong style="font-size:12.5px;">试跑结果预览${res ? ` (${res.row_count ?? (res.rows?.length || 0)} 行)` : ""}</strong>
              ${res?.recommended_chart ? `<span class="badge badge-accent">推荐: ${esc(res.recommended_chart.type)}</span>` : ""}
            </div>
            <div class="table-wrap" style="flex:1;overflow:auto;">
              <table class="data-table">
                <thead>
                  <tr>${(res?.fields || []).map((f) => `<th>${esc(res.field_meta?.[f]?.label || f)}</th>`).join("")}</tr>
                </thead>
                <tbody>
                  ${
                    res && res.rows && res.rows.length
                      ? res.rows
                          .slice(0, 80)
                          .map((r) => `<tr>${res.fields.map((f) => `<td class="mono" style="font-size:11.5px;">${esc(r[f] ?? "—")}</td>`).join("")}</tr>`)
                          .join("")
                      : '<tr><td colspan="6" class="empty-cell">—</td></tr>'
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll("[data-nl-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        curState.question = btn.dataset.nlPreset;
        const inp = container.querySelector("#nlQuestionInp");
        if (inp) inp.value = curState.question;
      });
    });

    const getTargets = () => [...container.querySelectorAll(".nl-tgt-chk:checked")].map((c) => c.value);

    container.querySelector("#btnNlRun")?.addEventListener("click", async () => {
      const q = (container.querySelector("#nlQuestionInp")?.value || "").trim();
      const dsIdRaw = container.querySelector("#nlDsSelect")?.value || "";
      curState.question = q;
      curState.datasourceId = dsIdRaw ? Number(dsIdRaw) : null;
      if (!q) return showToast("请输入取数需求", "warn");
      try {
        const out = await api.nlQuery({ question: q, datasource_id: curState.datasourceId, limit: 200 });
        curState.lastResult = out;
        curState.sql = out.sql;
        curState.lastDraft = null;
        curState.lastSaved = null;
        showToast(`SQL 生成并试跑成功（${out.row_count} 行）`, "ok");
        draw();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    const runDraft = async (saveFlag) => {
      const q = (container.querySelector("#nlQuestionInp")?.value || "").trim();
      const sqlTxt = (container.querySelector("#nlSqlBox")?.value || "").trim();
      const dsIdRaw = container.querySelector("#nlDsSelect")?.value || "";
      const sceneCode = container.querySelector("#nlSceneSelect")?.value || "general";
      curState.question = q;
      curState.sql = sqlTxt;
      curState.datasourceId = dsIdRaw ? Number(dsIdRaw) : null;
      curState.sceneCode = sceneCode;
      if (!q && !sqlTxt) return showToast("请先输入需求或 SQL", "warn");
      try {
        const out = await api.nlDraft({
          prompt: q || "智能建模草稿",
          datasource_id: curState.datasourceId,
          sql: sqlTxt || null,
          targets: getTargets(),
          scene_code: sceneCode,
          save: saveFlag,
        });
        if (out.nl_query) {
          curState.lastResult = out.nl_query;
          curState.sql = out.nl_query.sql;
        }
        if (saveFlag) {
          curState.lastSaved = out;
          showToast("建模草稿已一键落库生成", "ok");
          await ctx.reloadAll?.();
        } else {
          curState.lastDraft = out;
          showToast("草稿包已就绪，可确认后一键落库", "ok");
        }
        draw();
      } catch (err) {
        showToast(err.message, "error");
      }
    };

    container.querySelector("#btnNlDraftPreview")?.addEventListener("click", () => runDraft(false));
    container.querySelector("#btnNlDraftSave")?.addEventListener("click", () => runDraft(true));
    container.querySelectorAll("[data-nl-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ctx.openAsset?.(btn.dataset.nlOpen, Number(btn.dataset.nlId));
      });
    });
  };
  draw();
}

// ======================== 3. 边缘站区断网缓存与定时同步控制台 ========================

export async function renderEdgeSyncPanel(container, ctx, state = {}) {
  const curState = state;
  const subView = () => curState.subView || "outbox";

  const loadAndDraw = async () => {
    let overview = { node_count: 0, online_nodes: 0, offline_nodes: 0, pending_outbox: 0, hq_records_total: 0, conflict_total: 0 };
    let nodes = [];
    let detailRows = [];
    try {
      [overview, nodes] = await Promise.all([api.edgeSyncOverview(), api.listEdgeNodes()]);
      if (subView() === "hq") detailRows = await api.listEdgeHqRecords({ limit: 80 });
      else if (subView() === "logs") detailRows = await api.listEdgeLogs({ limit: 80 });
      else detailRows = await api.listEdgeOutbox({ limit: 80 });
    } catch (err) {
      container.innerHTML = `<div class="empty-cell">${esc(err.message)}</div>`;
      return;
    }

    container.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="kpi-strip">
          <div class="kpi-item"><span class="kpi-label">边缘节点</span><span class="kpi-val mono">${overview.node_count}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">在线</span><span class="kpi-val mono" style="color:var(--ok);">${overview.online_nodes}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">断网</span><span class="kpi-val mono" style="color:${overview.offline_nodes ? "var(--danger)" : "var(--text-primary)"};">${overview.offline_nodes}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">待传缓存</span><span class="kpi-val mono">${overview.pending_outbox}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">总部已归档</span><span class="kpi-val mono">${overview.hq_records_total}</span></div>
          <span class="kpi-sep"></span>
          <div class="kpi-item"><span class="kpi-label">冲突</span><span class="kpi-val mono">${overview.conflict_total}</span></div>
          <div style="flex:1;"></div>
          <button type="button" class="btn btn-xs btn-primary" id="btnEdgeNewNode">+ 新增边缘节点</button>
          <button type="button" class="btn btn-xs" id="btnEdgeRefresh">${t("act.refresh")}</button>
        </div>

        <div class="card" style="padding:0;overflow:hidden;">
          <div class="table-wrap" style="max-height:210px;overflow:auto;">
            <table class="data-table">
              <thead>
                <tr>
                  <th>节点编码</th><th>站区名称</th><th>区域</th><th>总部地址</th><th>CRON</th><th>冲突策略</th><th>网络状态</th><th>待传/已同步</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                ${nodes
                  .map((n) => {
                    const isOff = n.network_mode === "offline_sim" || n.status === "offline";
                    return `
                      <tr>
                        <td class="mono">${esc(n.node_code)}</td>
                        <td><strong>${esc(n.node_name)}</strong></td>
                        <td>${esc(n.region || "—")}</td>
                        <td class="mono" style="font-size:11px;">${esc(n.hq_endpoint)}</td>
                        <td class="mono" style="font-size:11px;">${esc(n.cron_expr)}</td>
                        <td class="mono">${esc(n.conflict_policy)}</td>
                        <td><span class="badge ${isOff ? "badge-danger" : "badge-ok"}">${isOff ? "断网缓存" : "在线"}</span></td>
                        <td class="mono">${n.pending_count} / ${n.synced_total}</td>
                        <td>
                          <div class="toolbar-inline" style="gap:4px;">
                            <button type="button" class="btn btn-xs" data-edge-net="${esc(n.node_code)}" data-mode="${isOff ? "online" : "offline_sim"}">${isOff ? "恢复在线" : "模拟断网"}</button>
                            <button type="button" class="btn btn-xs" data-edge-enq="${esc(n.node_code)}">写入缓存</button>
                            <button type="button" class="btn btn-xs btn-primary" data-edge-sync="${esc(n.node_code)}">立即同步</button>
                            <button type="button" class="btn btn-xs" data-edge-pull-tpl="${esc(n.node_code)}">下发模板</button>
                            <button type="button" class="btn btn-xs btn-danger" data-edge-del="${esc(n.node_code)}" data-name="${esc(n.node_name)}">删</button>
                          </div>
                        </td>
                      </tr>`;
                  })
                  .join("") || '<tr><td colspan="9" class="empty-cell">—</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card" style="padding:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
            <div class="seg-group">
              <button type="button" class="seg-btn ${subView() === "outbox" ? "active" : ""}" data-edge-sub="outbox">断网缓存队列 (Outbox)</button>
              <button type="button" class="seg-btn ${subView() === "hq" ? "active" : ""}" data-edge-sub="hq">总部中心归档库</button>
              <button type="button" class="seg-btn ${subView() === "logs" ? "active" : ""}" data-edge-sub="logs">同步批次日志</button>
            </div>
            <span class="mono" style="font-size:11px;color:var(--text-secondary);">共 ${detailRows.length} 条</span>
          </div>
          <div class="table-wrap" style="max-height:260px;overflow:auto;">
            ${
              subView() === "hq"
                ? `<table class="data-table">
                    <thead><tr><th>节点</th><th>表名</th><th>记录键</th><th>版本</th><th>校验和</th><th>内容快照</th><th>更新时间</th></tr></thead>
                    <tbody>${
                      detailRows
                        .map(
                          (r) => `<tr>
                            <td class="mono">${esc(r.node_code)}</td>
                            <td class="mono">${esc(r.table_name)}</td>
                            <td class="mono">${esc(r.record_key)}</td>
                            <td class="mono">v${r.version}</td>
                            <td class="mono" style="font-size:11px;">${esc(String(r.checksum || "").slice(0, 10))}</td>
                            <td class="mono" style="font-size:11px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.payload_json)}</td>
                            <td class="mono" style="font-size:11px;">${esc(r.updated_at)}</td>
                          </tr>`
                        )
                        .join("") || '<tr><td colspan="7" class="empty-cell">—</td></tr>'
                    }</tbody>
                  </table>`
                : subView() === "logs"
                ? `<table class="data-table">
                    <thead><tr><th>批次</th><th>节点</th><th>尝试/成功/冲突/失败</th><th>状态</th><th>耗时(ms)</th><th>摘要</th><th>时间</th></tr></thead>
                    <tbody>${
                      detailRows
                        .map(
                          (r) => `<tr>
                            <td class="mono" style="font-size:11px;">${esc(r.batch_id)}</td>
                            <td class="mono">${esc(r.node_code)}</td>
                            <td class="mono">${r.attempted}/${r.synced}/${r.conflicts}/${r.failed}</td>
                            <td><span class="badge ${r.status === "ok" ? "badge-ok" : r.status === "offline_buffered" ? "badge-warn" : "badge-danger"}">${esc(r.status)}</span></td>
                            <td class="mono">${r.elapsed_ms}</td>
                            <td style="font-size:11.5px;">${esc(r.message)}</td>
                            <td class="mono" style="font-size:11px;">${esc(r.ran_at)}</td>
                          </tr>`
                        )
                        .join("") || '<tr><td colspan="7" class="empty-cell">—</td></tr>'
                    }</tbody>
                  </table>`
                : `<table class="data-table">
                    <thead><tr><th>ID</th><th>节点</th><th>表名</th><th>记录键</th><th>状态</th><th>重试</th><th>内容快照</th><th>创建时间</th></tr></thead>
                    <tbody>${
                      detailRows
                        .map(
                          (r) => `<tr>
                            <td class="mono">#${r.id}</td>
                            <td class="mono">${esc(r.node_code)}</td>
                            <td class="mono">${esc(r.table_name)}</td>
                            <td class="mono">${esc(r.record_key)}</td>
                            <td><span class="badge ${r.status === "synced" ? "badge-ok" : r.status === "pending" ? "badge-warn" : "badge-danger"}">${esc(r.status)}</span></td>
                            <td class="mono">${r.retry_count}/${r.max_retries}</td>
                            <td class="mono" style="font-size:11px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.payload_json)}</td>
                            <td class="mono" style="font-size:11px;">${esc(r.created_at)}</td>
                          </tr>`
                        )
                        .join("") || '<tr><td colspan="8" class="empty-cell">—</td></tr>'
                    }</tbody>
                  </table>`
            }
          </div>
        </div>
      </div>
    `;

    container.querySelector("#btnEdgeRefresh")?.addEventListener("click", loadAndDraw);
    container.querySelectorAll("[data-edge-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        curState.subView = btn.dataset.edgeSub;
        loadAndDraw();
      });
    });
    container.querySelectorAll("[data-edge-net]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api.setEdgeNetworkMode(btn.dataset.edgeNet, btn.dataset.mode);
          showToast(btn.dataset.mode === "offline_sim" ? "已切为断网缓存模式" : "已恢复在线联网", "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-edge-enq]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const nc = btn.dataset.edgeEnq;
        const tsKey = `k_${Date.now().toString(36)}`;
        try {
          const r = await api.enqueueEdgeBatch(nc, [
            { table_name: "st_obj_daily_curves", record_key: tsKey, op_type: "upsert", payload: { node: nc, active_mw: +(90 + Math.random() * 40).toFixed(2), ts: new Date().toISOString() } },
          ]);
          showToast(r.buffered_offline ? `断网已本地缓存（待传 ${r.pending_count} 条）` : `已入队缓存（待传 ${r.pending_count} 条）`, "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-edge-sync]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const r = await api.syncEdgeNodeNow(btn.dataset.edgeSync);
          showToast(r.message || `同步状态: ${r.status}`, r.status === "error" ? "error" : "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-edge-pull-tpl]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const r = await api.pullEdgeTemplates(btn.dataset.edgePullTpl);
          showToast(r.message || `模板下发状态: ${r.status}`, "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    container.querySelectorAll("[data-edge-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nc = btn.dataset.edgeDel;
        ctx.confirmDanger("删除边缘站区节点", `确认删除节点「${btn.dataset.name}」及其待传缓存队列？`, async () => {
          try {
            await api.deleteEdgeNode(nc);
            showToast("已删除边缘节点", "ok");
            loadAndDraw();
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      });
    });
    container.querySelector("#btnEdgeNewNode")?.addEventListener("click", () => {
      ctx.openModal(
        "新增边缘站区节点",
        `
          <div class="prop-grid" style="grid-template-columns:96px 1fr;">
            <label>节点编码</label><input class="ctrl-input mono" id="edNewCode" placeholder="edge_desert_03" />
            <label>站区名称</label><input class="ctrl-input" id="edNewName" placeholder="戈壁风光储3号边缘站" />
            <label>所属区域</label><input class="ctrl-input" id="edNewRegion" value="西北区" />
            <label>总部同步地址</label><input class="ctrl-input mono" id="edNewEp" value="local://hq" />
            <label>CRON 定时</label>
            <select class="ctrl-select" id="edNewCron">
              <option value="*/5 * * * *" selected>每 5 分钟 (*/5 * * * *)</option>
              <option value="*/15 * * * *">每 15 分钟 (*/15 * * * *)</option>
              <option value="0 * * * *">每小时整点 (0 * * * *)</option>
            </select>
            <label>冲突策略</label>
            <select class="ctrl-select" id="edNewPolicy">
              <option value="lww" selected>lww (最新覆盖)</option>
              <option value="hq_wins">hq_wins (总部优先)</option>
              <option value="edge_wins">edge_wins (边缘优先)</option>
              <option value="append_only">append_only (追加版本)</option>
            </select>
            <label>同步令牌</label><input type="password" class="ctrl-input mono" id="edNewTok" placeholder="可选，跨区 HTTP 鉴权" />
          </div>
        `,
        `<button class="btn" id="edNewCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="edNewSave">${t("act.save")}</button>`
      );
      document.getElementById("edNewCancel")?.addEventListener("click", () => ctx.closeModal());
      document.getElementById("edNewSave")?.addEventListener("click", async () => {
        try {
          await api.createEdgeNode({
            node_code: document.getElementById("edNewCode")?.value || "",
            node_name: document.getElementById("edNewName")?.value || "",
            region: document.getElementById("edNewRegion")?.value || "",
            hq_endpoint: document.getElementById("edNewEp")?.value || "local://hq",
            cron_expr: document.getElementById("edNewCron")?.value || "*/5 * * * *",
            conflict_policy: document.getElementById("edNewPolicy")?.value || "lww",
            auth_token: document.getElementById("edNewTok")?.value || "",
            sync_tables: ["tsdb_ingest_samples", "st_obj_daily_curves"],
          });
          ctx.closeModal();
          showToast("已新增边缘站区节点", "ok");
          loadAndDraw();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  };
  await loadAndDraw();
}
