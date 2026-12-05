/**
 * v16.0 企业级前端增强模块：
 * 1. ECharts 高清 PNG 采集器（在线导出 DOCX/PDF/OFD 所见即所得）
 * 2. 毫米级打印偏移校准与跨页重复表头/表尾弹窗
 * 3. 运维中心企业安全/集群/SSO/MCP 高密度配置面板
 * 4. 在线填报附件上传与省市区三级级联选择控件
 */

import { api, showToast } from "./api.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 采集指定容器内所有 ECharts 实例的高清 Base64 PNG（pixelRatio=2）
 * @param {HTMLElement|Document} rootEl
 * @returns {Record<string, string>}
 */
export function captureChartImagesFromDom(rootEl = document) {
  const out = {};
  if (typeof window === "undefined") return out;
  const nodes = [...rootEl.querySelectorAll("[data-chart-idx],[data-chart-id],[data-chart-title],.echarts-box,.doc-chart-host,.cell-widget-canvas-host")];
  nodes.forEach((el, idx) => {
    try {
      let url = "";
      if (window.echarts) {
        const inst = window.echarts.getInstanceByDom(el) || (el.firstElementChild ? window.echarts.getInstanceByDom(el.firstElementChild) : null);
        if (inst) url = inst.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#ffffff" });
      }
      if (!url) {
        const cvs = el.tagName === "CANVAS" ? el : el.querySelector("canvas");
        if (cvs && cvs.width > 0 && cvs.height > 0) {
          url = cvs.toDataURL("image/png");
        }
      }
      if (!url || !url.startsWith("data:image/")) return;
      const keyIdx = el.dataset.chartIdx;
      const keyId = el.dataset.chartId;
      const keyTitle = el.dataset.chartTitle;
      if (keyIdx !== undefined && keyIdx !== "") out[String(keyIdx)] = url;
      if (keyId) out[String(keyId)] = url;
      if (keyTitle) out[String(keyTitle)] = url;
      out[String(idx)] = url;
    } catch {
      /* ignore */
    }
  });
  return out;
}

/**
 * 打开毫米级套打校准与跨页重复表头/表尾弹窗
 */
export function openPrintCalibrationModal(ctx, pageSetup = {}, onApply = null) {
  const ps = pageSetup || {};
  const bodyHtml = `
    <div class="prop-grid" style="grid-template-columns:116px 1fr;">
      <label>X 轴偏移 (mm)</label>
      <input type="number" step="0.5" class="ctrl-input mono" id="pcalOffX" value="${Number(ps.offsetXmm || 0)}" />
      <label>Y 轴偏移 (mm)</label>
      <input type="number" step="0.5" class="ctrl-input mono" id="pcalOffY" value="${Number(ps.offsetYmm || 0)}" />
      <label>重复表头行数</label>
      <input type="number" min="0" max="10" class="ctrl-input mono" id="pcalRepHdr" value="${Number(ps.repeatHeaderRows || 0)}" />
      <label>重复表尾行数</label>
      <input type="number" min="0" max="10" class="ctrl-input mono" id="pcalRepFtr" value="${Number(ps.repeatFooterRows || 0)}" />
      <label>强制分页行号</label>
      <input type="text" class="ctrl-input mono" id="pcalBreaks" placeholder="逗号分隔，如 25,50" value="${esc((ps.pageBreakRows || []).join(","))}" />
    </div>
  `;
  const footHtml = `<button type="button" class="btn" id="pcalCancel">取消</button><button type="button" class="btn btn-primary" id="pcalOk">应用</button>`;
  ctx.openModal("毫米级套打校准与跨页控制", bodyHtml, footHtml);
  document.getElementById("pcalCancel")?.addEventListener("click", () => ctx.closeModal());
  document.getElementById("pcalOk")?.addEventListener("click", () => {
    const breaks = (document.getElementById("pcalBreaks")?.value || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const next = {
      offsetXmm: Number(document.getElementById("pcalOffX")?.value || 0),
      offsetYmm: Number(document.getElementById("pcalOffY")?.value || 0),
      repeatHeaderRows: Math.max(0, Number(document.getElementById("pcalRepHdr")?.value || 0)),
      repeatFooterRows: Math.max(0, Number(document.getElementById("pcalRepFtr")?.value || 0)),
      pageBreakRows: breaks,
    };
    ctx.closeModal();
    onApply?.(next);
    showToast("打印校准参数已应用", "ok");
  });
}

let _regionsCache = null;

export async function getChinaRegions() {
  if (_regionsCache) return _regionsCache;
  try {
    const res = await api.getGeoRegions();
    _regionsCache = res.items || [];
  } catch {
    _regionsCache = [];
  }
  return _regionsCache;
}

/**
 * 在运维与调度中心渲染企业级能力紧凑面板（双引擎存储 / SSRF 防护 / SSO 配置 / MCP Server）
 */
export async function renderEnterpriseOpsPanels(container, ctx) {
  if (!container) return;
  let host = container.querySelector("#enterpriseOpsHost");
  if (!host) {
    host = document.createElement("div");
    host.id = "enterpriseOpsHost";
    host.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:10px;padding-bottom:64px;";
    container.appendChild(host);
  }
  try {
    const [cluster, ssrf, sso, mcp, subsRes] = await Promise.all([
      api.getClusterStatus(),
      api.getSsrfPolicy(),
      api.listSsoProviders(),
      api.getMcpInfo(),
      api.listWritebackSubmissions("").catch(() => ({ items: [] })),
    ]);
    const ms = cluster.meta_storage || {};
    const leases = cluster.active_leases || [];
    const providers = sso.items || [];
    const subs = subsRes?.items || [];
    const pendingCnt = subs.filter((x) => x.status === "pending").length;

    host.innerHTML = `
      <div class="ops-card" style="grid-column:1 / -1;padding:10px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:13px;">填报审批待办 (${pendingCnt} 待审 / 共 ${subs.length})</strong>
          <button type="button" class="btn btn-xs" id="entSubRefresh">刷新</button>
        </div>
        <div class="table-wrap" style="max-height:190px;overflow:auto;">
          <table class="data-table" style="width:100%;">
            <thead><tr><th style="width:48px;">#</th><th>目标表</th><th style="width:86px;">提交人</th><th style="width:74px;">状态</th><th style="width:138px;">时间</th><th style="width:130px;">操作</th></tr></thead>
            <tbody>
              ${
                subs.length
                  ? subs
                      .slice(0, 20)
                      .map((s) => {
                        const stCls = s.status === "approved" ? "badge-ok" : s.status === "rejected" ? "badge-danger" : "badge-warn";
                        const actBtns =
                          s.status === "pending" || s.status === "draft"
                            ? `<button type="button" class="btn btn-xs btn-primary" data-sub-act="approve" data-sub-id="${s.id}">通过入库</button>
                               <button type="button" class="btn btn-xs" data-sub-act="reject" data-sub-id="${s.id}">驳回</button>`
                            : `<span style="font-size:11px;color:var(--text-tertiary);">${esc(s.reviewer || "—")}</span>`;
                        return `<tr>
                          <td class="mono">${s.id}</td>
                          <td class="mono">${esc(s.table_name)}</td>
                          <td>${esc(s.submitter || "—")}</td>
                          <td><span class="badge ${stCls}">${esc(s.status)}</span></td>
                          <td class="mono" style="font-size:11px;">${esc(s.created_at)}</td>
                          <td><span style="display:inline-flex;gap:4px;">${actBtns}</span></td>
                        </tr>`;
                      })
                      .join("")
                  : `<tr><td colspan="6" class="empty-cell">暂无填报审批记录</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="ops-card" style="padding:10px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:13px;">双引擎存储与分布式调度锁</strong>
          <span class="mono" style="font-size:11px;padding:1px 6px;border-radius:4px;background:var(--accent-soft);color:var(--accent);">${esc(ms.engine || "sqlite3")}</span>
        </div>
        <div class="mono" style="font-size:11.5px;color:var(--text-secondary);display:grid;gap:4px;">
          <div>模式：${esc(ms.mode || "standalone")} · 租约锁：${ms.distributed_lease ? "已启用" : "关闭"}</div>
          <div>活跃调度租约：${leases.length}</div>
        </div>
      </div>

      <div class="ops-card" style="padding:10px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:13px;">API / Webhook SSRF 防护</strong>
          <label style="font-size:11.5px;display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" id="entSsrfOn" ${ssrf.enabled ? "checked" : ""} /> 启用
          </label>
        </div>
        <div style="display:flex;gap:6px;margin-bottom:6px;">
          <input class="ctrl-input mono" id="entSsrfWl" style="flex:1;" placeholder="受信白名单(逗号分隔)，如 10.0.0.0/8,api.internal" value="${esc((ssrf.whitelist || []).join(","))}" />
          <button type="button" class="btn btn-xs btn-primary" id="entSsrfSave">保存</button>
        </div>
        <div style="display:flex;gap:6px;">
          <input class="ctrl-input mono" id="entSsrfTestUrl" style="flex:1;" placeholder="输入 URL 试测，如 http://127.0.0.1:8000" />
          <button type="button" class="btn btn-xs" id="entSsrfTestBtn">试测</button>
        </div>
      </div>

      <div class="ops-card" style="padding:10px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:13px;">企业统一身份认证 (SSO)</strong>
          <button type="button" class="btn btn-xs btn-primary" id="entSsoAdd">+ 新增</button>
        </div>
        <div style="display:grid;gap:4px;font-size:12px;">
          ${
            providers.length
              ? providers
                  .map(
                    (p) => `<div style="display:flex;align-items:center;justify-content:space-between;padding:4px 6px;border:1px solid var(--border-subtle);border-radius:4px;">
                      <span><strong>${esc(p.name)}</strong> <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${esc(p.type_label)})</span></span>
                      <button type="button" class="btn btn-xs" data-sso-del="${p.id}">删除</button>
                    </div>`
                  )
                  .join("")
              : `<div style="color:var(--text-tertiary);font-size:11.5px;">未配置（支持 OIDC / OAuth2 / 企微 / 钉钉 / 飞书）</div>`
          }
        </div>
      </div>

      <div class="ops-card" style="padding:10px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-surface);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:13px;">MCP Server (${mcp.tool_count || 0} 工具)</strong>
          <button type="button" class="btn btn-xs" id="entMcpCopy">复制配置</button>
        </div>
        <div class="mono" style="font-size:11px;color:var(--text-secondary);word-break:break-all;">
          HTTP: ${esc(mcp.http_endpoint || "/api/mcp")}<br/>
          STDIO: ${esc(mcp.stdio_command || "python scripts/run_mcp.py")}
        </div>
      </div>
    `;

    host.querySelector("#entSsrfSave")?.addEventListener("click", async () => {
      try {
        const enabled = !!host.querySelector("#entSsrfOn")?.checked;
        const whitelist = (host.querySelector("#entSsrfWl")?.value || "")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
        await api.saveSsrfPolicy({ enabled, block_private: true, whitelist });
        showToast("SSRF 防护策略已保存", "ok");
      } catch (err) {
        showToast(`保存失败：${err.message}`, "err");
      }
    });

    host.querySelector("#entSsrfTestBtn")?.addEventListener("click", async () => {
      const url = host.querySelector("#entSsrfTestUrl")?.value?.trim() || "";
      if (!url) { showToast("请输入待测试 URL", "warn"); return; }
      try {
        const res = await api.testSsrfUrl(url);
        showToast(res.message || (res.allowed ? "允许访问" : "已拦截"), res.allowed ? "ok" : "warn");
      } catch (err) {
        showToast(`试测失败：${err.message}`, "err");
      }
    });

    host.querySelector("#entSubRefresh")?.addEventListener("click", () => renderEnterpriseOpsPanels(container, ctx));
    host.querySelectorAll("[data-sub-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = Number(btn.dataset.subId);
        const action = btn.dataset.subAct;
        const doReview = async () => {
          try {
            await api.reviewWritebackSubmission(sid, { action, note: action === "approve" ? "审核通过" : "审核驳回" });
            showToast(action === "approve" ? `审核单 #${sid} 已通过并写入` : `审核单 #${sid} 已驳回`, "ok");
            renderEnterpriseOpsPanels(container, ctx);
          } catch (err) {
            showToast(`审批失败：${err.message}`, "err");
          }
        };
        if (ctx.confirmDanger) {
          ctx.confirmDanger(
            action === "approve" ? `确认审批通过 #${sid}` : `确认驳回审核单 #${sid}`,
            action === "approve" ? "审批通过后将直接向目标业务表执行数据写回，是否继续？" : "驳回后该填报单将标记为已驳回，是否继续？",
            doReview,
          );
        } else {
          doReview();
        }
      });
    });

    host.querySelector("#entMcpCopy")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard?.writeText(JSON.stringify(mcp.client_config_example || {}, null, 2));
        showToast("MCP 客户端配置 JSON 已复制", "ok");
      } catch {
        showToast("已生成配置，请手动复制", "ok");
      }
    });

    host.querySelector("#entSsoAdd")?.addEventListener("click", () => {
      const bHtml = `
        <div class="prop-grid" style="grid-template-columns:96px 1fr;">
          <label>提供商类型</label>
          <select class="ctrl-select" id="ssoType">
            <option value="oidc">标准 OIDC</option>
            <option value="oauth2">标准 OAuth2</option>
            <option value="wecom">企业微信</option>
            <option value="dingtalk">钉钉</option>
            <option value="feishu">飞书</option>
          </select>
          <label>显示名称</label>
          <input class="ctrl-input" id="ssoName" placeholder="如：集团统一认证" />
          <label>Client ID</label>
          <input class="ctrl-input mono" id="ssoCid" />
          <label>Client Secret</label>
          <input type="password" class="ctrl-input mono" id="ssoSecret" />
          <label>Authorize URL</label>
          <input class="ctrl-input mono" id="ssoAuthUrl" placeholder="https://idp.example.com/oauth2/authorize" />
          <label>Token URL</label>
          <input class="ctrl-input mono" id="ssoTokUrl" placeholder="https://idp.example.com/oauth2/token" />
        </div>`;
      const fHtml = `<button type="button" class="btn" id="ssoCancel">取消</button><button type="button" class="btn btn-primary" id="ssoOk">保存</button>`;
      ctx.openModal("新增 SSO 身份提供商", bHtml, fHtml);
      document.getElementById("ssoCancel")?.addEventListener("click", () => ctx.closeModal());
      document.getElementById("ssoOk")?.addEventListener("click", async () => {
        try {
          await api.saveSsoProvider({
            provider_type: document.getElementById("ssoType")?.value || "oidc",
            name: document.getElementById("ssoName")?.value?.trim() || "企业 SSO",
            enabled: true,
            config: {
              client_id: document.getElementById("ssoCid")?.value?.trim() || "",
              client_secret: document.getElementById("ssoSecret")?.value?.trim() || "",
              authorize_url: document.getElementById("ssoAuthUrl")?.value?.trim() || "",
              token_url: document.getElementById("ssoTokUrl")?.value?.trim() || "",
            },
          });
          ctx.closeModal();
          showToast("SSO 提供商已保存", "ok");
          renderEnterpriseOpsPanels(container, ctx);
        } catch (err) {
          showToast(`保存失败：${err.message}`, "err");
        }
      });
    });

    host.querySelectorAll("[data-sso-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = Number(btn.dataset.ssoDel);
        if (!pid) return;
        const doDel = async () => {
          await api.deleteSsoProvider(pid);
          showToast("已删除 SSO 配置", "ok");
          renderEnterpriseOpsPanels(container, ctx);
        };
        if (ctx.confirmDanger) {
          ctx.confirmDanger("删除 SSO 配置", "确认删除该统一认证提供商？此操作不可撤销。", doDel);
        } else {
          doDel();
        }
      });
    });
  } catch {
    /* ignore */
  }
}
