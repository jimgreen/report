/**
 * 大数据量报表预览窗口化虚拟滚动引擎（零依赖原生 ESM）。
 * 当单 Sheet 行数达到阈值（默认 300 行）时自动仅渲染视口可见行 ± 15 行缓冲，
 * 保障 10,000+ 行数据流畅滚动，并支持一键切回完整视图。
 */

export const VIRTUAL_ROW_THRESHOLD = 300;

export function shouldUseVirtualTable(totalRows, threshold = VIRTUAL_ROW_THRESHOLD) {
  return Number(totalRows || 0) >= threshold;
}

/**
 * 挂载虚拟滚动表格容器
 * @param {HTMLElement} hostEl - 挂载容器
 * @param {object} opts
 * @param {number} opts.totalRows - 总行数（不含重复表头）
 * @param {number} [opts.rowHeight=28] - 平均行高(px)
 * @param {string} opts.colgroupHtml - <colgroup> HTML
 * @param {string} opts.theadHtml - <thead> HTML
 * @param {(rowIndex: number) => string} opts.renderRowHtml - 单行 <tr> 渲染回调
 * @param {() => void} [opts.onDisableVirtual] - 切回完整视图回调
 */
export function mountVirtualTable(hostEl, opts) {
  const total = Math.max(0, Number(opts.totalRows || 0));
  const rowH = Math.max(22, Number(opts.rowHeight || 28));
  const overscan = 15;
  const viewH = Math.min(580, Math.max(320, hostEl.clientHeight || 480));

  hostEl.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;background:var(--bg-subtle);border:1px solid var(--border-subtle);border-bottom:none;border-radius:6px 6px 0 0;font-size:12px;">
      <span>虚拟滚动已启用 · 共 <strong class="mono">${total}</strong> 行</span>
      <button type="button" class="btn btn-xs" data-vt-full>完整视图</button>
    </div>
    <div data-vt-scroll style="position:relative;overflow:auto;height:${viewH}px;border:1px solid var(--border-subtle);border-radius:0 0 6px 6px;background:var(--bg-surface);">
      <table class="preview-table" style="width:max-content;min-width:100%;border-collapse:collapse;">
        ${opts.colgroupHtml || ""}
        ${opts.theadHtml || ""}
        <tbody data-vt-body></tbody>
      </table>
    </div>
  `;

  const scrollBox = hostEl.querySelector("[data-vt-scroll]");
  const tbody = hostEl.querySelector("[data-vt-body]");
  let lastStart = -1;
  let lastEnd = -1;

  const paint = () => {
    const st = scrollBox.scrollTop || 0;
    const vh = scrollBox.clientHeight || viewH;
    const start = Math.max(0, Math.floor(st / rowH) - overscan);
    const end = Math.min(total, Math.ceil((st + vh) / rowH) + overscan);
    if (start === lastStart && end === lastEnd) return;
    lastStart = start;
    lastEnd = end;

    const topPad = start * rowH;
    const botPad = Math.max(0, (total - end) * rowH);
    const parts = [];
    if (topPad > 0) parts.push(`<tr aria-hidden="true"><td colspan="99" style="height:${topPad}px;padding:0;border:none;"></td></tr>`);
    for (let r = start; r < end; r += 1) {
      parts.push(opts.renderRowHtml(r));
    }
    if (botPad > 0) parts.push(`<tr aria-hidden="true"><td colspan="99" style="height:${botPad}px;padding:0;border:none;"></td></tr>`);
    tbody.innerHTML = parts.join("");
  };

  let rafId = 0;
  scrollBox.addEventListener("scroll", () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      paint();
    });
  });
  hostEl.querySelector("[data-vt-full]")?.addEventListener("click", () => {
    opts.onDisableVirtual?.();
  });
  paint();
}
