/**
 * 结构化版本历史差异对比（Visual Diff）弹窗模块。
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
 * 打开版本差异对比弹窗（默认将指定历史版本与当前线上最新版对比）
 */
export async function openVersionDiffModal(ctx, targetType, fromVersionId, toVersionId = null, onBack = null) {
  try {
    const diff = await api.getVersionDiff(targetType, fromVersionId, toVersionId);
    const s = diff.summary || { added: 0, removed: 0, modified: 0, total: 0 };
    const badgeMap = {
      added: { txt: "新增", bg: "rgba(16,185,129,0.16)", fg: "#059669" },
      removed: { txt: "删除", bg: "rgba(239,68,68,0.16)", fg: "#DC2626" },
      modified: { txt: "修改", bg: "rgba(245,158,11,0.18)", fg: "#D97706" },
    };

    const rowsHtml = (diff.items || []).length
      ? diff.items
          .map((it) => {
            const b = badgeMap[it.kind] || badgeMap.modified;
            return `<tr>
              <td style="text-align:center;width:58px;"><span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;background:${b.bg};color:${b.fg};">${b.txt}</span></td>
              <td style="width:30%;"><strong>${esc(it.label)}</strong><div class="mono" style="font-size:10.5px;color:var(--text-tertiary);">${esc(it.path)}</div></td>
              <td class="mono" style="font-size:11.5px;color:#B91C1C;word-break:break-all;">${esc(it.before || "—")}</td>
              <td class="mono" style="font-size:11.5px;color:#047857;word-break:break-all;">${esc(it.after || "—")}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="4" style="text-align:center;padding:24px;color:var(--text-tertiary);">两个版本内容完全一致</td></tr>`;

    const bodyHtml = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:var(--bg-subtle);border:1px solid var(--border-subtle);border-radius:6px;margin-bottom:8px;font-size:12px;">
        <span>基线：<strong>${esc(diff.from_label)}</strong> → 对比：<strong>${esc(diff.to_label)}</strong></span>
        <span style="display:flex;gap:8px;">
          <span style="color:#059669;font-weight:600;">+${s.added}</span>
          <span style="color:#D97706;font-weight:600;">~${s.modified}</span>
          <span style="color:#DC2626;font-weight:600;">-${s.removed}</span>
        </span>
      </div>
      <div style="max-height:420px;overflow:auto;border:1px solid var(--border-subtle);border-radius:6px;">
        <table class="data-table" style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr><th style="width:58px;">类型</th><th style="width:30%;">变更项</th><th>变更前</th><th>变更后</th></tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
    const footHtml = `${onBack ? `<button type="button" class="btn" id="vdiffBack">← 返回版本列表</button>` : ""}<button type="button" class="btn btn-primary" id="vdiffClose">关闭</button>`;
    ctx.openModal("版本结构化差异对比 (Visual Diff)", bodyHtml, footHtml);
    document.getElementById("vdiffClose")?.addEventListener("click", () => ctx.closeModal());
    document.getElementById("vdiffBack")?.addEventListener("click", () => onBack?.());
  } catch (err) {
    showToast(`差异对比失败：${err.message}`, "err");
  }
}
