/**
 * 类 Word / WPS 企业文档模板设计器（V4.0）：
 * - 清爽双页签左栏（统一 SVG 线性图标块卡片 + 手风琴折叠字段树）
 * - 类 Word 格式工具栏（样式/字体/字号/粗斜下删/颜色/高亮/对齐/行距/列表/快插/清格式）
 * - 类 Word 右键上下文菜单（编辑/格式/转换/插入/块操作，点击非菜单处或 Esc 自动关闭）
 * - 纸面所见即所得自由编辑：自由排版模式 & Word/WPS 原模板模式均可直接在 A4 纸面打字修改、点击占位符绑定数据图表
 */

import {
  api,
  buildAuthHeaders,
  showToast,
  safeCopyText,
  safeWriteClipboardRich,
  safeReadClipboardText,
  safeReadClipboardItems,
  openExternalResourceModal,
  renderEditorSceneControls,
  parseBindExpr,
  buildDatasetSelectOptionsHtml,
  buildFieldSelectOptionsHtml,
  openExprBindModal,
  runBindingDiagnosticsAndShow,
  bindModalTabs,
  openQuickFormModal,
  openUndoHistoryPopover,
} from "./api.js";
import {
  renderBiWidget,
  SHARED_BI_WIDGET_TYPES,
  openImageTransformModal,
  activateInlineImageEditor,
  dismissInlineImageEditor,
  measureImageUrl,
  computeEffectiveImageBox,
} from "./charts.js";
import {
  buildDiagonalCellHtml,
  buildDiagonalModalHtml,
  evalStaticTableFormula,
  formatTableCellNumber,
  buildExcelCompatibleTableHtml,
} from "./doc_table_tools.js";
import { uploadDataUrlAsAsset } from "./media_assets.js";
import {
  TH_CLIP_BI_TAG,
  getDefaultWidgetStyle,
  pickDefaultDatasetForWidget,
  renderUniversalWidgetPalette,
  toDocBlockFromBi,
  toDocBlockFromReport,
} from "./widget_library.js";
import { DOC_SHAPE_GROUPS, DOC_SHAPE_FLAT, getShapeMeta, renderDocShapeSvg, buildShapePickerHtml, convertChineseScript } from "./doc_shapes.js";
import { t } from "./i18n.js";

const BLOCK_PALETTE = [
  { type: "heading", level: 1, labelKey: "doc.blkH1", color: "#2563EB", svg: '<path d="M4 6v12M12 6v12M4 12h8M17 9l2-2v10"/>' },
  { type: "heading", level: 2, labelKey: "doc.blkH2", color: "#3B82F6", svg: '<path d="M4 6v12M11 6v12M4 12h7M15 9a2 2 0 1 1 4 0c0 2-4 3.5-4 6h4"/>' },
  { type: "paragraph", labelKey: "doc.blkPara", color: "#475569", svg: '<path d="M4 6h16M4 11h16M4 16h10"/>' },
  { type: "callout", labelKey: "doc.blkCallout", color: "#F59E0B", svg: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h10M7 13h7"/>' },
  { type: "kpi", labelKey: "doc.blkKpi", color: "#10B981", svg: '<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/>' },
  { type: "table", labelKey: "doc.blkTable", color: "#0284C7", svg: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 9v12"/>' },
  { type: "report", labelKey: "doc.blkReport", color: "#0EA5E9", svg: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 8h18M9 8v13M15 8v13M3 13h18"/>' },
  { type: "chart", labelKey: "doc.blkChart", color: "#6366F1", svg: '<path d="M3 20h18M6 16v-5M11 16V8M16 16v-3M20 16V5"/>' },
  { type: "ai_analysis", labelKey: "doc.blkAi", fallback: "AI 智能分析块", color: "#8B5CF6", svg: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/>' },
  { type: "barcode", labelKey: "doc.blkBarcode", color: "#334155", svg: '<path d="M4 5v14M8 5v14M11 5v14M15 5v14M19 5v14"/>' },
  { type: "divider", labelKey: "doc.blkDivider", color: "#64748B", svg: '<path d="M3 12h18"/>' },
  { type: "pagebreak", labelKey: "doc.blkPagebreak", color: "#0D9488", svg: '<path d="M3 12h4m3 0h4m3 0h4M8 5h8v4H8zM8 15h8v4H8z"/>' },
  { type: "signature", labelKey: "doc.blkSignature", color: "#DC2626", svg: '<path d="M3 18h18M5 14c2-4 4-4 5 0s3 2 5-3"/>' },
];

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const TEXT_FLOW_TYPES = new Set(["heading", "paragraph", "callout"]);
const INLINE_HTML_TAG_RE = /<(a|b|strong|i|em|u|s|strike|span|font|sub|sup|ins|del)\b/i;

/* ======================== 跨文档 / 报表共享富剪贴板协议与 HTML 表格/富文本解析器 ======================== */
export const TH_CLIP_DOC_TAG = "REPORT_DOC_V1";
export const TH_CLIP_RPT_TAG = "REPORT_RPT_V1";
const CROSS_TPL_CLIP_KEY = "report_cross_tpl_clip_v1";

/** 读取最新跨模板共享剪贴板（合并同页内存与 localStorage，支持跨模板切换与多标签页互通） */
export function readCrossTemplateClip() {
  const mem = window.__reportClipboard || null;
  let lsObj = null;
  try {
    const raw = localStorage.getItem(CROSS_TPL_CLIP_KEY);
    if (raw) lsObj = JSON.parse(raw);
  } catch { /* ignore */ }
  const now = Date.now();
  const validMem = mem && mem.payload && now - Number(mem.ts || 0) < 30 * 60 * 1000 ? mem : null;
  const validLs = lsObj && lsObj.payload && now - Number(lsObj.ts || 0) < 30 * 60 * 1000 ? lsObj : null;
  if (validMem && validLs) return Number(validLs.ts || 0) > Number(validMem.ts || 0) ? validLs : validMem;
  return validMem || validLs || null;
}

/** 清空跨模板共享剪贴板缓存（在纯文本复制时调用，避免后续粘贴误命中旧对象块） */
export function clearCrossTemplateClip() {
  window.__reportClipboard = null;
  try { localStorage.removeItem(CROSS_TPL_CLIP_KEY); } catch { /* ignore */ }
}

export function encodeThClip(tag, payload) {
  try {
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);
    const entry = { tag, payload, ts: Date.now() };
    window.__reportClipboard = entry;
    try {
      const ser = JSON.stringify(entry);
      if (ser.length <= 2_400_000) localStorage.setItem(CROSS_TPL_CLIP_KEY, ser);
    } catch { /* ignore quota */ }
    return `<!--${tag}:${b64}-->`;
  } catch {
    return "";
  }
}

export function decodeThClipFromHtml(htmlStr, tag) {
  if (!htmlStr) return null;
  const re = new RegExp(`<!--${tag}:([A-Za-z0-9+/=]+)-->`);
  const m = re.exec(htmlStr);
  if (!m) return null;
  try {
    const bin = atob(m[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const NAMED_CSS_COLORS = {
  black: "#000000", white: "#FFFFFF", red: "#DC2626", blue: "#2563EB", green: "#16A34A",
  yellow: "#FEF08A", orange: "#EA580C", purple: "#7C3AED", gray: "#64748B", grey: "#64748B",
  navy: "#1E3A8A", teal: "#0D9488", maroon: "#991B1B", silver: "#CBD5E1",
};

export function rgbToHexColor(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s === "transparent" || s === "none" || s === "auto" || s === "windowtext" || s === "rgba(0, 0, 0, 0)") return "";
  if (NAMED_CSS_COLORS[s]) return NAMED_CSS_COLORS[s];
  if (s.startsWith("#")) return s.length === 4 ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}` : s.slice(0, 7);
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (!m) return "";
  const hex = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0");
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

export function parseCssFontSizePx(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return 0;
  const num = parseFloat(s);
  if (!num || Number.isNaN(num)) return 0;
  const px = s.endsWith("pt") ? num * 1.3333 : s.endsWith("em") || s.endsWith("rem") ? num * 14 : num;
  return px >= 9 && px <= 48 ? Math.round(px * 2) / 2 : 0;
}

/** 提取外部 WPS / Word / Excel HTML 中 <style> 定义的类选择器样式映射（如 .xl65 / td.xl65 / p.MsoNormal） */
export function extractCssClassRules(doc) {
  const rules = new Map();
  if (!doc) return rules;
  const styles = [...doc.querySelectorAll("style")];
  styles.forEach((stEl) => {
    const cssText = (stEl.textContent || "").replace(/\/\*[\s\S]*?\*\//g, "");
    const re = /([^{}]+)\{([^{}]+)\}/g;
    let m;
    while ((m = re.exec(cssText)) !== null) {
      const decls = {};
      m[2].split(";").forEach((pair) => {
        const idx = pair.indexOf(":");
        if (idx <= 0) return;
        const prop = pair.slice(0, idx).trim().toLowerCase();
        const val = pair.slice(idx + 1).replace(/!important/gi, "").trim();
        if (prop && val) decls[prop] = val;
      });
      if (!Object.keys(decls).length) continue;
      m[1].split(",").forEach((rawSel) => {
        const sel = rawSel.trim();
        const clsM = /\.([a-zA-Z0-9_-]+)/.exec(sel);
        if (clsM) {
          const k = `.${clsM[1]}`;
          rules.set(k, { ...(rules.get(k) || {}), ...decls });
        } else if (/^(td|th|p|span|h1|h2|h3)$/i.test(sel)) {
          const k = sel.toLowerCase();
          rules.set(k, { ...(rules.get(k) || {}), ...decls });
        }
      });
    }
  });
  return rules;
}

/** 合并元素的 <style> 类样式与行内 style 属性（行内样式优先） */
export function resolveElementCssMap(el, classRules) {
  const out = {};
  if (!el || el.nodeType !== 1) return out;
  if (classRules && classRules.size) {
    const tagRule = classRules.get(el.tagName.toLowerCase());
    if (tagRule) Object.assign(out, tagRule);
    (el.classList ? [...el.classList] : []).forEach((cls) => {
      const r = classRules.get(`.${cls}`);
      if (r) Object.assign(out, r);
    });
  }
  const inline = el.getAttribute?.("style") || "";
  if (inline) {
    inline.split(";").forEach((pair) => {
      const idx = pair.indexOf(":");
      if (idx <= 0) return;
      const prop = pair.slice(0, idx).trim().toLowerCase();
      const val = pair.slice(idx + 1).replace(/!important/gi, "").trim();
      if (prop && val) out[prop] = val;
    });
  }
  return out;
}

/** 将内容包装为标准 Windows CF_HTML 片段，确保粘贴到 WPS 文字 / WPS 表格零乱码、格式与公式完整识别 */
export function wrapCfHtml(innerHtml, extraCss = "") {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>table{border-collapse:collapse;}td,th{border:1px solid #CBD5E1;padding:4px 6px;}${extraCss}</style></head><body><!--StartFragment-->${innerHtml}<!--EndFragment--></body></html>`;
}

/** 判断剪贴板是否应优先按图片文件粘贴（彻底防止 WPS 表格/文档附带快照图劫持文本/表格粘贴！） */
export function shouldPreferImageFilePaste(imgFile, htmlStr, plainStr) {
  if (!imgFile) return false;
  const pTrim = String(plainStr || "").trim();
  const hTrim = String(htmlStr || "").trim();
  // 1. 纯截图或纯图片文件（无 HTML 且无文字）
  if (!hTrim && !pTrim) return true;
  // 2. WPS / Word 单独复制一张图片时：剪贴板同时带 image/png 和仅含单个 <img>（常为 file://）且无文字/表格的 HTML
  if (hTrim && !pTrim && !/<table\b/i.test(hTrim) && /<img\b/i.test(hTrim)) {
    const stripped = hTrim
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, "")
      .trim();
    if (!stripped) return true;
  }
  return false;
}

/** 按 RFC-4180 规范解析 Excel / WPS 复制的 TSV 纯文本（完整支持引号包裹的单元格内换行与双引号转义） */
export function parseTsvWithQuotes(rawText) {
  const s = String(rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!s) return [];
  const rows = [];
  let row = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      inQ = true;
    } else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  if (rows.length > 1) {
    const last = rows[rows.length - 1];
    if (last.length === 1 && last[0] === "") rows.pop();
  }
  return rows;
}

/** 将任意外部 HTML <table>（Word / WPS / Excel / 网页）精准解析为含真实边框、对齐、换行、数字格式、公式与合并单元格的网格结构 */
export function parseHtmlTableToGrid(tblEl, classRules = null) {
  if (!tblEl) return null;
  const trs = [...tblEl.querySelectorAll("tr")];
  if (!trs.length) return null;
  const occupied = new Set();
  const cells = {};
  const merges = [];
  const colWidths = {};
  const rowHeights = {};
  let maxC = 0;

  // 提取 <col width> 列宽
  [...tblEl.querySelectorAll("col")].forEach((colEl, idx) => {
    const wRaw = colEl.getAttribute("width") || colEl.style?.width || "";
    const wVal = parseFloat(wRaw);
    if (wVal > 0) {
      const px = wRaw.toLowerCase().includes("pt") ? wVal * 1.333 : wVal;
      colWidths[String(idx)] = Math.max(44, Math.min(420, Math.round(px)));
    }
  });

  const parseBorderSide = (raw) => {
    const s = String(raw || "").trim().toLowerCase();
    if (!s || s === "none" || s.startsWith("0px") || s.startsWith("0pt") || s.includes(" none")) return { style: "", color: "" };
    let color = "";
    const hexM = /#[0-9a-f]{3,6}|rgba?\([^)]+\)/i.exec(s);
    if (hexM) color = rgbToHexColor(hexM[0]);
    if (s.includes("double")) return { style: "double", color };
    if (s.includes("dashed") || s.includes("dotted")) return { style: "dashed", color };
    const wm = /([\d.]+)\s*(px|pt)/.exec(s);
    const wPx = wm ? (wm[2] === "pt" ? parseFloat(wm[1]) * 1.333 : parseFloat(wm[1])) : 1;
    return { style: wPx >= 1.8 ? "thick" : "thin", color };
  };

  const mapMsoNumFmt = (raw) => {
    const s = String(raw || "").replace(/["']/g, "").trim().toLowerCase();
    if (!s || s === "general" || s === "\\@") return "";
    if (s.includes("%")) return "percent";
    if (s.includes("¥") || s.includes("￥") || s.includes("$")) return "currency";
    if (s.includes("yyyy") || s.includes("yy-mm") || s.includes("mm-dd")) return "date";
    if (s.includes("0.0000")) return "number4";
    if (s.includes("0.000")) return "number3";
    if (s.includes("0.00")) return "number2";
    if (s.includes("0.0")) return "number1";
    if (s.includes("#,##0") || s === "0") return "number0";
    return "";
  };

  const tableHasBorderAttr = tblEl.getAttribute("border") && tblEl.getAttribute("border") !== "0";

  trs.forEach((tr, rIdx) => {
    const hRaw = tr.getAttribute("height") || tr.style?.height || "";
    const hVal = parseFloat(hRaw);
    if (hVal > 0) {
      const px = hRaw.toLowerCase().includes("pt") ? hVal * 1.333 : hVal;
      rowHeights[String(rIdx)] = Math.max(16, Math.min(600, Math.round(px)));
    }
    let cIdx = 0;
    const tds = [...tr.children].filter((el) => el.tagName === "TD" || el.tagName === "TH");
    tds.forEach((td) => {
      while (occupied.has(`${rIdx},${cIdx}`)) cIdx++;
      const rs = Math.max(1, Number(td.getAttribute("rowspan") || 1));
      const cs = Math.max(1, Number(td.getAttribute("colspan") || 1));
      for (let rr = rIdx; rr < rIdx + rs; rr++) {
        for (let cc = cIdx; cc < cIdx + cs; cc++) {
          occupied.add(`${rr},${cc}`);
        }
      }
      if (rs > 1 || cs > 1) {
        merges.push({ r1: rIdx, c1: cIdx, r2: rIdx + rs - 1, c2: cIdx + cs - 1 });
      }
      const st = {};
      const cssMap = resolveElementCssMap(td, classRules);
      const isTh = td.tagName === "TH";
      const bgRaw = cssMap["background-color"] || (cssMap.background && !cssMap.background.includes("url(") ? cssMap.background.split(/\s+/)[0] : "") || td.getAttribute("bgcolor") || "";
      const bg = rgbToHexColor(bgRaw);
      const col = rgbToHexColor(cssMap.color || "");
      if (bg && bg.toLowerCase() !== "#ffffff") st.bg = bg;
      else if (isTh) st.bg = "#EFF6FF";
      if (col) st.color = col;
      const fw = String(cssMap["font-weight"] || "").toLowerCase();
      if (isTh || fw === "bold" || Number(fw) >= 600 || td.querySelector("b,strong")) st.bold = true;
      if (String(cssMap["font-style"] || "").toLowerCase() === "italic" || td.querySelector("i,em")) st.italic = true;
      const tdDeco = String(cssMap["text-decoration"] || cssMap["text-decoration-line"] || "").toLowerCase();
      if (tdDeco.includes("underline") || td.querySelector("u")) st.underline = true;
      if (tdDeco.includes("line-through") || td.querySelector("s,strike,del")) st.strike = true;
      const al = String(cssMap["text-align"] || td.getAttribute("align") || "").toLowerCase();
      if (["left", "center", "right"].includes(al)) st.align = al;
      const va = String(cssMap["vertical-align"] || td.getAttribute("valign") || "").toLowerCase();
      if (["top", "middle", "bottom"].includes(va)) st.valign = va;
      const ws = String(cssMap["white-space"] || "").toLowerCase();
      if (ws === "normal" || ws === "pre-wrap" || ws === "pre-line" || td.querySelector("br")) st.wrap = true;
      const fz = parseCssFontSizePx(cssMap["font-size"]);
      if (fz) st.fontSize = Math.round(fz);
      const ff = String(cssMap["font-family"] || "").replace(/["']/g, "").trim();
      if (ff) st.fontFamily = ff;
      const nf = mapMsoNumFmt(cssMap["mso-number-format"]);
      if (nf) st.format = nf;

      // 精准还原四边边框（不再盲目给无框单元格强加边框）
      const hasExplicitBdr = ["border", "border-top", "border-bottom", "border-left", "border-right"].some((k) => k in cssMap);
      if (hasExplicitBdr) {
        const bAll = parseBorderSide(cssMap.border);
        const bTop = "border-top" in cssMap ? parseBorderSide(cssMap["border-top"]) : bAll;
        const bBot = "border-bottom" in cssMap ? parseBorderSide(cssMap["border-bottom"]) : bAll;
        const bLft = "border-left" in cssMap ? parseBorderSide(cssMap["border-left"]) : bAll;
        const bRgt = "border-right" in cssMap ? parseBorderSide(cssMap["border-right"]) : bAll;
        const bCol = bTop.color || bBot.color || bLft.color || bRgt.color || bAll.color;
        if (bCol && bCol.toLowerCase() !== "#000000") st.borderColor = bCol;
        if (bTop.style === "thin" && bBot.style === "thin" && bLft.style === "thin" && bRgt.style === "thin") {
          st.border = true;
        } else {
          if (bTop.style) st.borderTop = bTop.style;
          if (bBot.style) st.borderBottom = bBot.style;
          if (bLft.style) st.borderLeft = bLft.style;
          if (bRgt.style) st.borderRight = bRgt.style;
        }
      } else if (tableHasBorderAttr || isTh) {
        st.border = true;
      }

      if (rIdx === 0 && !colWidths[String(cIdx)]) {
        const tdW = parseFloat(td.getAttribute("width") || cssMap.width || "");
        if (tdW > 0 && cs === 1) colWidths[String(cIdx)] = Math.max(44, Math.min(420, Math.round(tdW)));
      }

      // 保留单元格内 <br> 软换行与局部富文本 HTML
      const cloneTd = td.cloneNode(true);
      cloneTd.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
      const txt = (cloneTd.innerText || cloneTd.textContent || "").replace(/\r/g, "").trim();
      if (txt.includes("\n")) st.wrap = true;
      const tdRichHtml = sanitizeInlineRichNode(td, classRules);
      const hasRichTd = INLINE_HTML_TAG_RE.test(tdRichHtml);
      // 识别 Excel / WPS 表格公式属性 x:fmla / data-formula
      const fmla = (td.getAttribute("x:fmla") || td.getAttribute("data-formula") || "").trim();
      // 若识别为 Excel 货币/千分位/百分比数字格式且无公式，同时提取纯数值以便贴入报表直接参与 =SUM 计算
      let numericVal = null;
      if (!fmla && st.format && ["number0", "number1", "number2", "number3", "number4", "currency", "percent"].includes(st.format)) {
        const cleanedNum = txt.replace(/[¥$￥,\s%]/g, "");
        if (cleanedNum !== "" && !Number.isNaN(Number(cleanedNum))) {
          numericVal = Number(cleanedNum);
        }
      }
      cells[`${rIdx},${cIdx}`] = {
        display: txt,
        value: fmla || txt,
        formula: fmla,
        ...(numericVal !== null ? { numericVal } : {}),
        ...(hasRichTd ? { html: tdRichHtml } : {}),
        style: st,
      };
      maxC = Math.max(maxC, cIdx + cs);
      cIdx += cs;
    });
  });

  if (!maxC) return null;
  return { rows: trs.length, cols: maxC, cells, merges, colWidths, rowHeights };
}

/** 将清洗后的行内 HTML 准确转换为纯文本（保留 <br> 换行并解码 HTML 实体，避免离屏 innerText 吞掉换行） */
function htmlToPlainText(html) {
  if (!html) return "";
  const tmp = document.createElement("div");
  tmp.innerHTML = String(html).replace(/<br\s*\/?>/gi, "\n");
  return (tmp.textContent || "").replace(/\r/g, "").replace(/\u00A0/g, " ");
}

const INLINE_BLOCK_LINE_TAGS = new Set(["DIV", "P", "LI"]);

/** 清洗行内富文本 DOM 节点，合并 <style> 类样式并保留换行/空行/加粗/斜体/下划线/删除线/字色/高亮/字号/字体/上下标/安全超链接与特殊符号 */
export function sanitizeInlineRichNode(rootNode, classRules = null) {
  const walkChildren = (parent) => {
    const parts = [];
    let hasOutputBefore = false;
    for (const child of parent.childNodes) {
      if (child.nodeType === 1) {
        if (
          child.classList?.contains("doc-stbl-row-sel") ||
          child.classList?.contains("doc-stbl-col-sel") ||
          child.classList?.contains("doc-stbl-col-resizer")
        ) {
          continue;
        }
        const cTag = child.tagName.toUpperCase();
        if (INLINE_BLOCK_LINE_TAGS.has(cTag)) {
          let inner = walkChildren(child);
          // contenteditable 空行容器（如 <div><br></div>）内部自带 1 个哨兵 <br>，剥除后仅保留 1 次换行
          if (/^<br>$/i.test(inner)) inner = "";
          else inner = inner.replace(/<br>$/i, "");
          if (hasOutputBefore && parts[parts.length - 1] !== "<br>") {
            parts.push("<br>");
          }
          parts.push(inner);
          hasOutputBefore = true;
          continue;
        }
      }
      const piece = walk(child);
      if (piece !== "") {
        parts.push(piece);
        hasOutputBefore = true;
      }
    }
    return parts.join("");
  };

  const walk = (node) => {
    if (node.nodeType === 3) return esc(node.nodeValue || "");
    if (node.nodeType !== 1) return "";
    if (node.dataset && node.dataset.rawExpr) return esc(node.dataset.rawExpr);
    if (
      node.classList?.contains("doc-stbl-row-sel") ||
      node.classList?.contains("doc-stbl-col-sel") ||
      node.classList?.contains("doc-stbl-col-resizer")
    ) {
      return "";
    }
    const tag = node.tagName.toUpperCase();
    if (["SCRIPT", "STYLE", "META", "LINK", "TITLE", "IFRAME", "OBJECT", "EMBED", "XML", "O:P"].includes(tag)) return "";
    if (tag === "BR") return "<br>";
    const inner = walkChildren(node);
    if (tag === "B" || tag === "STRONG") return inner ? `<b>${inner}</b>` : "";
    if (tag === "I" || tag === "EM") return inner ? `<i>${inner}</i>` : "";
    if (tag === "U") return inner ? `<u>${inner}</u>` : "";
    if (tag === "INS" && node.classList?.contains("doc-rev-ins")) return inner ? `<ins class="doc-rev-ins">${inner}</ins>` : "";
    if (tag === "DEL" && node.classList?.contains("doc-rev-del")) return inner ? `<del class="doc-rev-del">${inner}</del>` : "";
    if (tag === "S" || tag === "STRIKE" || tag === "DEL") return inner ? `<s>${inner}</s>` : "";
    if (tag === "SUP" || tag === "SUB") return inner ? `<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>` : "";
    if (tag === "A") {
      const href = (node.getAttribute("href") || "").trim();
      if (/^(https?:\/\/|mailto:)/i.test(href)) {
        return `<a href="${esc(href)}" target="_blank" rel="noopener">${inner || esc(href)}</a>`;
      }
      return inner;
    }
    if (tag === "SPAN" || tag === "FONT") {
      const css = [];
      const cssMap = resolveElementCssMap(node, classRules);
      const col = rgbToHexColor(cssMap.color || node.getAttribute("color") || "");
      const bgRaw = cssMap["mso-highlight"] || cssMap["background-color"] || (cssMap.background && !cssMap.background.includes("url(") ? cssMap.background.split(/\s+/)[0] : "") || "";
      const bg = rgbToHexColor(bgRaw);
      if (col) css.push(`color:${col}`);
      if (bg && bg.toLowerCase() !== "#ffffff") css.push(`background-color:${bg}`);
      const fz = parseCssFontSizePx(cssMap["font-size"]);
      if (fz) css.push(`font-size:${fz}px`);
      const ff = (cssMap["font-family"] || node.getAttribute("face") || "").replace(/["']/g, "").trim();
      if (ff) css.push(`font-family:${esc(ff)}`);
      const fw = String(cssMap["font-weight"] || "").toLowerCase();
      if (fw === "bold" || Number(fw) >= 600) css.push("font-weight:700");
      if (String(cssMap["font-style"] || "").toLowerCase() === "italic") css.push("font-style:italic");
      const deco = String(cssMap["text-decoration"] || cssMap["text-decoration-line"] || "").toLowerCase();
      const decos = [];
      if (deco.includes("underline")) decos.push("underline");
      if (deco.includes("line-through")) decos.push("line-through");
      if (decos.length) css.push(`text-decoration:${decos.join(" ")}`);
      const decoStyle = String(cssMap["text-decoration-style"] || "").toLowerCase();
      if (["double", "wavy", "dotted", "dashed"].includes(decoStyle)) css.push(`text-decoration-style:${decoStyle}`);
      const ls = parseFloat(cssMap["letter-spacing"] || "");
      if (ls && !Number.isNaN(ls)) css.push(`letter-spacing:${ls}px`);
      const tt = String(cssMap["text-transform"] || "").toLowerCase();
      if (["uppercase", "lowercase", "capitalize"].includes(tt)) css.push(`text-transform:${tt}`);
      if (String(cssMap["font-variant"] || "").toLowerCase().includes("small-caps")) css.push("font-variant:small-caps");
      if (cssMap["text-shadow"] && cssMap["text-shadow"] !== "none") css.push("text-shadow:1px 1px 2px rgba(15,23,42,0.32)");
      return css.length && inner ? `<span style="${css.join(";")}">${inner}</span>` : inner;
    }
    return inner;
  };
  return walkChildren(rootNode).replace(/(?:<br>)+$/i, "");
}

/** 标准纸张物理尺寸（宽 × 高，单位 mm）与 Word 常用边距预设 */
const DOC_PAPER_SIZES_MM = {
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  B5: [176, 250],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
};
const DOC_MARGIN_PRESETS = {
  normal: { label: "常规", top: 25, bottom: 25, left: 25, right: 25 },
  narrow: { label: "窄", top: 12, bottom: 12, left: 12, right: 12 },
  moderate: { label: "适中", top: 25, bottom: 25, left: 19, right: 19 },
  wide: { label: "宽", top: 25, bottom: 25, left: 38, right: 38 },
};

const TEXT_FIELD_RE = /^(id|code|name|title|dept|region|city|quarter|month|date|time|owner|remark|note|desc|status|state|stage|category|type|product|customer|label|bus_name|station)$/i;
const NUM_HINT_RE = /(rate|pct|percent|amount|revenue|target|budget|actual|profit|sales|total|sum|avg|score|value|mw|mvar|mva|kv|load|temp|cnt|count|qty|price|num|orders|pu)/i;

/** 参考 Microsoft Word 图片布局选项的 6 种标准文字环绕模式 */
const WORD_LAYOUT_OPTIONS = [
  {
    mode: "inline",
    label: "嵌入型",
    svg: '<svg viewBox="0 0 26 20"><line x1="2" y1="4" x2="24" y2="4" stroke="currentColor" stroke-width="1.5"/><rect x="8" y="7" width="10" height="7" fill="currentColor" opacity="0.75" rx="1"/><line x1="2" y1="14" x2="6" y2="14" stroke="currentColor" stroke-width="1.5"/><line x1="20" y1="14" x2="24" y2="14" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="18" x2="24" y2="18" stroke="currentColor" stroke-width="1.5"/></svg>',
  },
  {
    mode: "wrap_left",
    label: "左环绕",
    svg: '<svg viewBox="0 0 26 20"><rect x="2" y="4" width="10" height="10" fill="currentColor" opacity="0.75" rx="1"/><line x1="14" y1="5" x2="24" y2="5" stroke="currentColor" stroke-width="1.5"/><line x1="14" y1="9" x2="24" y2="9" stroke="currentColor" stroke-width="1.5"/><line x1="14" y1="13" x2="24" y2="13" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="17" x2="24" y2="17" stroke="currentColor" stroke-width="1.5"/></svg>',
  },
  {
    mode: "wrap_right",
    label: "右环绕",
    svg: '<svg viewBox="0 0 26 20"><rect x="14" y="4" width="10" height="10" fill="currentColor" opacity="0.75" rx="1"/><line x1="2" y1="5" x2="12" y2="5" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="9" x2="12" y2="9" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="13" x2="12" y2="13" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="17" x2="24" y2="17" stroke="currentColor" stroke-width="1.5"/></svg>',
  },
  {
    mode: "top_bottom",
    label: "上下型",
    svg: '<svg viewBox="0 0 26 20"><line x1="2" y1="3" x2="24" y2="3" stroke="currentColor" stroke-width="1.5"/><rect x="6" y="6" width="14" height="8" fill="currentColor" opacity="0.75" rx="1"/><line x1="2" y1="17" x2="24" y2="17" stroke="currentColor" stroke-width="1.5"/></svg>',
  },
  {
    mode: "float_back",
    label: "衬于下方",
    svg: '<svg viewBox="0 0 26 20"><rect x="5" y="4" width="16" height="12" fill="currentColor" opacity="0.28" rx="1"/><line x1="2" y1="6" x2="24" y2="6" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="10" x2="24" y2="10" stroke="currentColor" stroke-width="1.5"/><line x1="2" y1="14" x2="24" y2="14" stroke="currentColor" stroke-width="1.5"/></svg>',
  },
  {
    mode: "float_front",
    label: "浮于上方",
    svg: '<svg viewBox="0 0 26 20"><line x1="2" y1="5" x2="24" y2="5" stroke="currentColor" stroke-width="1.5" opacity="0.45"/><line x1="2" y1="10" x2="24" y2="10" stroke="currentColor" stroke-width="1.5" opacity="0.45"/><line x1="2" y1="15" x2="24" y2="15" stroke="currentColor" stroke-width="1.5" opacity="0.45"/><rect x="6" y="4" width="14" height="12" fill="currentColor" rx="1.5"/></svg>',
  },
];

/** 智能挑出数据集的维度列 (xField) 与数值指标列 (yField)，避开 id 和字符串列 */
export function pickSmartDatasetFields(ds, widgetType = "bar") {
  const fields = (ds && ds.fields) || [];
  if (!fields.length) return { xField: "", yField: "", yField2: "", valueField: "" };
  const nonId = fields.filter((f) => f.toLowerCase() !== "id");
  const xField = nonId.find((f) => TEXT_FIELD_RE.test(f)) || nonId[0] || fields[0];
  let numCandidates = nonId.filter((f) => f !== xField && (NUM_HINT_RE.test(f) || !TEXT_FIELD_RE.test(f)));
  if (!numCandidates.length) numCandidates = nonId.filter((f) => f !== xField);
  if (!numCandidates.length) numCandidates = [fields[fields.length - 1]];
  let yField = numCandidates[0];
  if (widgetType === "gauge" || widgetType === "liquid") {
    yField = numCandidates.find((f) => /(rate|pct|percent)/i.test(f)) || numCandidates[0];
  }
  const yField2 = numCandidates[1] || "";
  return { xField, yField, yField2, valueField: yField };
}

export class DocDesigner {
  constructor({ onPreview, onSaved, onShare, onVersions, onConfirm, onQuickImportTable, onRebindDataset, openModal, closeModal, getScenes, getActiveScene, setActiveScene, onCreateTemplate, onRenameTemplate, onDeleteTemplate }) {
    this.onPreview = onPreview;
    this.onSaved = onSaved;
    this.onShare = onShare;
    this.onVersions = onVersions;
    this.onConfirm = onConfirm;
    this.onQuickImportTable = onQuickImportTable;
    this.onRebindDataset = onRebindDataset;
    this.openModal = openModal;
    this.closeModal = closeModal;
    this.getScenes = getScenes;
    this.getActiveScene = getActiveScene;
    this.setActiveScene = setActiveScene;
    this.onCreateTemplate = onCreateTemplate;
    this.onRenameTemplate = onRenameTemplate;
    this.onDeleteTemplate = onDeleteTemplate;
    this.liveDataPreview = false;
    this.docDisplayMode = "semantic"; // "semantic" | "live" | "formula"
    this.paperLightMode = false;
    this._liveBlockTextMap = new Map();
    this._liveTableMap = new Map();

    this.docs = [];
    this.datasets = [];
    this.reports = [];
    this._dsDataCache = new Map();
    this._rptRenderCache = new Map();
    this.currentDoc = null;
    this.config = null;
    this.selectedBlockId = null;
    this.selectedPlaceholderKey = null;
    this.selectedTplPIndex = null;
    this.selectedInsertRef = null; // { anchor, id } — 导入母版模式下选中的自由插入块
    this.tplViewMode = "wysiwyg"; // "wysiwyg" | "table"
    this.formatBrushStyle = null;
    this.zoom = 1;
    this._undoDebounce = null;
    this._savedRange = null;
    this._allSelected = false;
    this._totalPages = 1;
    this._currentPageNum = 1;
    this._pageReflowRaf = 0;
    this.hfEditMode = null; // null | "header" | "footer"
    this._activeHfKey = "headerRight";
    this.activeRibbonTab = "home";
    this._prevRibbonTab = "home";
    this._tblBorderBrush = false;
    this._tblBdrStyle = "thin";
    this._tblBdrWidth = "1px";
    this._tblBdrColor = "#334155";
    this.viewMode = "page"; // page | outline | web | dual
    this.compactPages = false; // 双击页间空白切换：false=分割显示（标准页眉页脚），true=合并连页显示（隐藏空白）
    this.eyeCare = false;
    this.showMarks = false;
    this.showGridlines = false;
    this.showTblGuides = true;
    this.focusMode = false;
    this.paraFocusMode = false;
    this.trackChanges = false;
    this.collapsedHeadingIds = new Set();
    this._outlineFilterText = "";
    this.revView = "markup"; // markup | final | original
    this.locked = false;
    this.drawingShapeType = null;
    this._paraSortAsc = true;
    this._cmtCursor = -1;
    this._noteCursor = -1;

    this.undoStack = [];
    this.redoStack = [];
    this.collapsedHeadingIds.clear();
    this._bound = false;
  }

  async init(targetDocId = null) {
    if (!this._bound) {
      this._bindGlobalEvents();
      this._bound = true;
    }
    await this.reloadLists();
    const id = targetDocId || this.currentDoc?.id || this.docs[0]?.id;
    if (id) await this.loadDocument(id);
    else this.renderAll();
  }

  async populateSelector(targetDocId = null) {
    await this.reloadLists();
    const id = targetDocId || this.currentDoc?.id || this.docs[0]?.id;
    if (id) await this.loadDocument(id);
    else this.renderAll();
  }

  async syncActiveSceneDoc(sceneCode) {
    if (!sceneCode) return;
    if (this.currentDoc && (this.currentDoc.scene_code || "general") === sceneCode) return;
    const match = (this.docs || []).find((d) => (d.scene_code || "general") === sceneCode);
    if (!match) return;
    if (this.hasUnsavedChanges?.()) {
      showToast("当前文档有未保存修改，已保留画布；可在左侧「模板」手动切换", "warn");
      return;
    }
    await this.loadDocument(match.id);
  }

  async reloadLists() {
    const [docs, datasets, reports] = await Promise.all([api.listDocuments(), api.listDatasets(), api.listReports()]);
    this.docs = docs;
    this.datasets = datasets;
    this.reports = reports;
    this._renderSelector();
    this._renderLeftSidebar();
  }

  _closeFloatingOverlays() {
    this._closeSlashMenu?.();
    document.getElementById("docMiniToolbar")?.classList.remove("open");
    document.getElementById("docStblPopover")?.classList.remove("open");
    this._hideStblTablePopup?.();
  }

  async loadDocument(docId) {
    this._closeFloatingOverlays();
    const doc = await api.getDocument(docId);
    this.currentDoc = doc;
    this.config = this._normalizeConfig(doc.config || {});
    this.undoStack = [];
    this.redoStack = [];
    this.collapsedHeadingIds.clear();
    const firstFlowBlk = (this.config.blocks || []).find((b) => TEXT_FLOW_TYPES.has(b.type));
    this.selectedBlockId = firstFlowBlk ? firstFlowBlk.id : null;
    this.selectedPlaceholderKey = this.config.templatePlaceholders[0]?.key || null;
    this.selectedTplPIndex = null;
    this.hfEditMode = null;
    this._stblSel = null;
    this._activeStblCell = null;
    this._savedStblRange = null;
    this._setTblBorderBrush(false);
    const hfTab = document.getElementById("docRibTabHf");
    if (hfTab) hfTab.style.display = "none";
    if (this.activeRibbonTab === "hf" || this.activeRibbonTab === "tbl_design" || this.activeRibbonTab === "tbl_layout") {
      this._switchRibbonTab("home");
    }
    this._syncTableRibbonContext();

    if (doc.scene_code && this.setActiveScene) {
      this.setActiveScene(doc.scene_code);
    }
    this._renderSelector();
    const nameInp = document.getElementById("docNameInput");
    if (nameInp) nameInp.value = doc.name;
    this.renderAll();
    this._captureSavedSnapshot();
    window.dispatchEvent(new CustomEvent("report:context-change"));
  }

  _captureSavedSnapshot() {
    if (!this.currentDoc || !this.config) { this._savedSnapshot = ""; return; }
    const name = document.getElementById("docNameInput")?.value.trim() || this.currentDoc.name || "";
    this._savedSnapshot = JSON.stringify({ name, config: this.config });
  }

  hasUnsavedChanges(skipFlush = false) {
    if (!this.currentDoc || !this.config) return false;
    if (!skipFlush) this._flushAllDomEditsToModel();
    const name = document.getElementById("docNameInput")?.value.trim() || this.currentDoc.name || "";
    const curSnap = JSON.stringify({ name, config: this.config });
    return Boolean(this._savedSnapshot) && curSnap !== this._savedSnapshot;
  }

  async reloadFromDb() {
    if (!this.currentDoc) return;
    await this.loadDocument(this.currentDoc.id);
    showToast("已从数据库刷新文档模板", "ok");
  }

  _normalizeConfig(raw) {
    const cfg = structuredClone(raw || {});
    // 唯一统一 Word 自由编辑模式：无论新建还是导入 .docx/.wps，均归入统一 blocks 流
    cfg.mode = "blocks";
    cfg.templateFile = cfg.templateFile || "";
    cfg.templateName = cfg.templateName || "";
    cfg.templatePlaceholders = Array.isArray(cfg.templatePlaceholders) ? cfg.templatePlaceholders : [];
    cfg.templateBindings = cfg.templateBindings && typeof cfg.templateBindings === "object" ? cfg.templateBindings : {};
    cfg.templateMeta = cfg.templateMeta && typeof cfg.templateMeta === "object" ? cfg.templateMeta : {};
    const rawPage = cfg.page || {};
    const baseMargin = Number(rawPage.marginMm ?? 18) || 18;
    const hasHSlots = "headerLeft" in rawPage || "headerCenter" in rawPage || "headerRight" in rawPage;
    const hasFSlots = "footerLeft" in rawPage || "footerCenter" in rawPage || "footerRight" in rawPage;
    const oldHdr = rawPage.headerText || "";
    const oldFtr = rawPage.footerText !== undefined ? rawPage.footerText : "第 &P 页 / 共 &N 页 · #{_today}";
    cfg.page = {
      paper: rawPage.paper || "A4",
      orientation: rawPage.orientation === "landscape" ? "landscape" : "portrait",
      customWidthMm: Number(rawPage.customWidthMm || 210),
      customHeightMm: Number(rawPage.customHeightMm || 297),
      marginMm: baseMargin,
      marginTopMm: Number(rawPage.marginTopMm ?? baseMargin),
      marginBottomMm: Number(rawPage.marginBottomMm ?? baseMargin),
      marginLeftMm: Number(rawPage.marginLeftMm ?? baseMargin),
      marginRightMm: Number(rawPage.marginRightMm ?? baseMargin),
      headerDistanceMm: Number(rawPage.headerDistanceMm ?? 12),
      footerDistanceMm: Number(rawPage.footerDistanceMm ?? 12),
      showHeader: rawPage.showHeader !== false,
      showFooter: rawPage.showFooter !== false,
      headerLeft: hasHSlots ? (rawPage.headerLeft || "") : "",
      headerCenter: hasHSlots ? (rawPage.headerCenter || "") : "",
      headerRight: hasHSlots ? (rawPage.headerRight || "") : oldHdr,
      headerText: oldHdr,
      headerBorder: rawPage.headerBorder !== false,
      headerFontSize: Number(rawPage.headerFontSize || 11),
      headerColor: rawPage.headerColor || "#64748B",
      headerCenterWidth: Math.min(82, Math.max(14, Number(rawPage.headerCenterWidth || 34))),
      footerLeft: hasFSlots ? (rawPage.footerLeft || "") : "",
      footerCenter: hasFSlots ? (rawPage.footerCenter || "") : oldFtr,
      footerRight: hasFSlots ? (rawPage.footerRight || "") : "",
      footerText: oldFtr,
      footerBorder: rawPage.footerBorder !== false,
      footerFontSize: Number(rawPage.footerFontSize || 11),
      footerColor: rawPage.footerColor || "#64748B",
      footerCenterWidth: Math.min(82, Math.max(14, Number(rawPage.footerCenterWidth || 34))),
      differentFirstPage: Boolean(rawPage.differentFirstPage),
      differentOddEven: Boolean(rawPage.differentOddEven || rawPage.oddAndEvenPages),
      evenHeaderLeft: rawPage.evenHeaderLeft || "",
      evenHeaderCenter: rawPage.evenHeaderCenter || "",
      evenHeaderRight: rawPage.evenHeaderRight || "",
      evenFooterLeft: rawPage.evenFooterLeft || "",
      evenFooterCenter: rawPage.evenFooterCenter || "",
      evenFooterRight: rawPage.evenFooterRight || "",
      pageNumFormat: ["arabic", "roman", "upperRoman", "lowerRoman", "chinese", "dash"].includes(rawPage.pageNumFormat) ? rawPage.pageNumFormat : "arabic",
      pageNumberStart: Math.max(1, Number(rawPage.pageNumberStart || 1)),
      columns: Number(rawPage.columns) === 2 ? 2 : 1,
      pageBg: rawPage.pageBg || "",
      showPageBorder: Boolean(rawPage.showPageBorder),
      watermarkText: rawPage.watermarkText || "",
    };
    this._syncPageLegacyStrings(cfg.page);
    cfg.blocks = Array.isArray(cfg.blocks) ? cfg.blocks : [];
    cfg.params = Array.isArray(cfg.params) ? cfg.params : [];
    // 若加载的是历史旧版仅含 templateMeta.outline 的文档，自动原地转为可自由编辑 blocks
    if (!cfg.blocks.length && cfg.templateMeta && Array.isArray(cfg.templateMeta.outline) && cfg.templateMeta.outline.length) {
      let seq = 0;
      const nid = (p) => `mig_${p}_${++seq}`;
      if (cfg.templateMeta.hasCover) {
        const bt = cfg.templateBindings.report_title || {};
        cfg.blocks.push({ id: nid("cov"), type: "cover_banner", title: bt.expr || cfg.templateName || "文档报告", subtitle: cfg.templateName || "", date: "#{_today}" });
      }
      if (cfg.templateMeta.hasToc) {
        const hs = cfg.templateMeta.outline.filter((o) => o.kind === "heading").map((o) => o.text);
        cfg.blocks.push({ id: nid("toc"), type: "toc_preview", title: "目    录", items: hs });
      }
      cfg.templateMeta.outline.forEach((o) => {
        if (o.kind === "cover" || !(o.text || "").trim()) return;
        if (o.kind === "heading") {
          cfg.blocks.push({ id: nid("h"), type: "heading", level: Number(o.level) || 1, align: "left", text: o.text });
        } else {
          cfg.blocks.push({ id: nid("p"), type: "paragraph", align: "left", text: o.text });
        }
      });
    }
    // 确保空白文档至少包含 1 个可键盘输入的正文段落（彻底根治空白纸面无法打字）
    if (!cfg.blocks.length) {
      cfg.blocks.push({ id: `b_p_${Date.now().toString(36)}`, type: "paragraph", align: "left", text: "" });
    }
    return cfg;
  }

  /** 将三栏页眉/页脚同步到兼容字段 headerText/footerText，保障旧逻辑无缝衔接 */
  _syncPageLegacyStrings(pg) {
    if (!pg) return;
    pg.headerText = [pg.headerLeft, pg.headerCenter, pg.headerRight].filter((x) => String(x || "").trim()).join(" · ");
    pg.footerText = [pg.footerLeft, pg.footerCenter, pg.footerRight].filter((x) => String(x || "").trim()).join(" · ");
    pg.marginMm = Math.round((Number(pg.marginTopMm || 18) + Number(pg.marginBottomMm || 18) + Number(pg.marginLeftMm || 18) + Number(pg.marginRightMm || 18)) / 4);
  }

  /** 根据纸型与方向计算物理尺寸（mm）与屏幕渲染尺寸（px，1mm≈3.7795px） */
  _resolvePageMetrics(pg) {
    const p = pg || {};
    let wMm = 210, hMm = 297;
    if (p.paper === "Custom") {
      wMm = Math.max(80, Math.min(600, Number(p.customWidthMm || 210)));
      hMm = Math.max(80, Math.min(600, Number(p.customHeightMm || 297)));
    } else {
      const sz = DOC_PAPER_SIZES_MM[p.paper] || DOC_PAPER_SIZES_MM.A4;
      wMm = sz[0];
      hMm = sz[1];
    }
    if (p.orientation === "landscape" && wMm < hMm) [wMm, hMm] = [hMm, wMm];
    else if (p.orientation !== "landscape" && wMm > hMm && p.paper !== "Custom") [wMm, hMm] = [hMm, wMm];

    const mm2px = (mm) => Math.round(Number(mm || 0) * 3.7795);
    const mTop = Math.max(5, Math.min(60, Number(p.marginTopMm ?? p.marginMm ?? 18)));
    const mBottom = Math.max(5, Math.min(60, Number(p.marginBottomMm ?? p.marginMm ?? 18)));
    const mLeft = Math.max(5, Math.min(60, Number(p.marginLeftMm ?? p.marginMm ?? 18)));
    const mRight = Math.max(5, Math.min(60, Number(p.marginRightMm ?? p.marginMm ?? 18)));
    const hDist = Math.max(4, Math.min(mTop, Number(p.headerDistanceMm ?? 12)));
    const fDist = Math.max(4, Math.min(mBottom, Number(p.footerDistanceMm ?? 12)));
    return {
      wMm, hMm,
      wPx: mm2px(wMm),
      minHPx: Math.max(520, mm2px(hMm)),
      mTop, mBottom, mLeft, mRight,
      padTopPx: Math.max(12, mm2px(mTop)),
      padBottomPx: Math.max(12, mm2px(mBottom)),
      padLeftPx: Math.max(14, mm2px(mLeft)),
      padRightPx: Math.max(14, mm2px(mRight)),
      hdrTopGapPx: Math.max(6, mm2px(hDist)),
      ftrBottomGapPx: Math.max(6, mm2px(fDist)),
    };
  }

  /** 切换 WPS 风格 Ribbon 顶栏选项卡 */
  _switchRibbonTab(tab) {
    if (!tab) return;
    this._closeRibbonPopover();
    const ctxTabs = ["hf", "tbl_design", "tbl_layout", "img_format", "obj_format"];
    if (!ctxTabs.includes(tab)) {
      this._prevRibbonTab = tab;
    }
    this.activeRibbonTab = tab;
    document.querySelectorAll("#docRibbonTabs [data-rib-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.ribTab === tab);
    });
    document.querySelectorAll("#docFormatBar [data-rib-pane]").forEach((p) => {
      p.classList.toggle("active", p.dataset.ribPane === tab);
    });
    this._syncRibbonState();
    if (tab === "tbl_design" || tab === "tbl_layout") {
      const tblBlk = this._getActiveTableBlock();
      if (tblBlk) this._syncTableRibbonValues(tblBlk);
    } else if (tab === "img_format" || tab === "obj_format") {
      this._syncImgObjRibbonValues();
    }
  }

  /** 获取当前处于选中状态的表格块（静态表格或动态数据表；页眉页脚编辑态下返回 null） */
  _getActiveTableBlock() {
    if (!this.config || this.hfEditMode) return null;
    const blk = this.selectedBlock;
    if (blk && blk.type === "table") return blk;
    return null;
  }

  /** 开启/关闭表格边框刷模式 */
  _setTblBorderBrush(on) {
    this._tblBorderBrush = Boolean(on);
    document.getElementById("docStageViewport")?.classList.toggle("is-tbl-border-brush", this._tblBorderBrush);
    document.getElementById("btnDocTblBdrBrush")?.classList.toggle("btn-active", this._tblBorderBrush);
  }

  /** 清除静态表格单元格选区高亮、浮动栏与边框刷 */
  _clearTableSelectionState(stage = document.getElementById("docStageViewport")) {
    this._stblSel = null;
    this._activeStblCell = null;
    this._savedStblRange = null;
    this._hideStblTablePopup?.();
    this._setTblBorderBrush(false);
    if (stage) {
      stage.querySelectorAll("td.is-stbl-sel").forEach((td) => {
        td.classList.remove("is-stbl-sel", "sel-edge-t", "sel-edge-b", "sel-edge-l", "sel-edge-r");
      });
      stage.querySelectorAll(".doc-stbl-wrap.is-whole-tbl-sel").forEach((w) => w.classList.remove("is-whole-tbl-sel"));
    }
  }

  /** 获取当前选中的图片上下文（支持正文图片块与表格单元格内嵌图片） */
  _getActiveImageContext() {
    if (!this.config || this.hfEditMode) return null;
    const blk = this.selectedBlock;
    if (!blk) return null;
    if (blk.type === "chart" && blk.chartType === "image") {
      return { kind: "block", blk, target: blk };
    }
    if (blk.type === "table" && blk.staticGrid && this._activeStblCell?.bid === blk.id) {
      const m = this._resolveStblMasterCell(blk.staticGrid, this._activeStblCell.r, this._activeStblCell.c);
      const cw = blk.staticGrid.cells?.[`${m.r},${m.c}`]?.widget;
      if (cw && cw.chartType === "image") {
        return { kind: "cell", blk, r: m.r, c: m.c, target: cw };
      }
    }
    return null;
  }

  /** 获取当前选中的图形/文本框/非图片图表上下文 */
  _getActiveObjContext() {
    if (!this.config || this.hfEditMode) return null;
    const blk = this.selectedBlock;
    if (!blk) return null;
    if (blk.type === "shape" || blk.type === "textbox" || (blk.type === "chart" && blk.chartType !== "image")) {
      return blk;
    }
    return null;
  }

  /** 同步顶栏所有上下文选项卡显隐与当前态（表设计/表布局/图片格式/图形格式） */
  _syncTableRibbonContext(opts = {}) {
    const dTab = document.getElementById("docRibTabTblDesign");
    const lTab = document.getElementById("docRibTabTblLayout");
    const iTab = document.getElementById("docRibTabImgFmt");
    const oTab = document.getElementById("docRibTabObjFmt");
    if (!dTab || !lTab) return;

    const wasTblVis = dTab.style.display !== "none";
    const wasImgVis = Boolean(iTab && iTab.style.display !== "none");
    const wasObjVis = Boolean(oTab && oTab.style.display !== "none");

    const tblBlk = this._getActiveTableBlock();
    const imgCtx = this._getActiveImageContext();
    const objBlk = this._getActiveObjContext();
    const inTable = Boolean(tblBlk);
    const inImg = Boolean(imgCtx);
    const inObj = Boolean(objBlk);

    dTab.style.display = inTable ? "" : "none";
    lTab.style.display = inTable ? "" : "none";
    if (iTab) iTab.style.display = inImg ? "" : "none";
    if (oTab) oTab.style.display = inObj ? "" : "none";

    if (inImg && (!wasImgVis || opts.autoActivateImg)) {
      if (imgCtx.kind === "block") {
        this._switchRibbonTab("img_format");
      } else if (!inTable) {
        this._switchRibbonTab("img_format");
      }
      this._syncImgObjRibbonValues();
    } else if (inObj && (!wasObjVis || opts.autoActivateObj)) {
      this._switchRibbonTab("obj_format");
      this._syncImgObjRibbonValues();
    } else if (inTable) {
      if ((!wasTblVis || opts.autoActivate) && this.activeRibbonTab !== "tbl_design" && this.activeRibbonTab !== "tbl_layout" && this.activeRibbonTab !== "img_format") {
        this._switchRibbonTab("tbl_design");
      } else {
        this._syncTableRibbonValues(tblBlk);
      }
      if (inImg) this._syncImgObjRibbonValues();
    } else {
      if (this._tblBorderBrush) this._setTblBorderBrush(false);
      if (
        (this.activeRibbonTab === "tbl_design" || this.activeRibbonTab === "tbl_layout") && !inTable
      ) {
        this._switchRibbonTab(this._prevRibbonTab || "home");
      } else if (this.activeRibbonTab === "img_format" && !inImg) {
        this._switchRibbonTab(this._prevRibbonTab || "home");
      } else if (this.activeRibbonTab === "obj_format" && !inObj) {
        this._switchRibbonTab(this._prevRibbonTab || "home");
      }
      if (inImg || inObj) this._syncImgObjRibbonValues();
    }
  }

  /** 将当前图片/图形属性同步到「图片格式」「图形格式」功能带 */
  _syncImgObjRibbonValues() {
    const imgCtx = this._getActiveImageContext();
    if (imgCtx) {
      const t = imgCtx.target;
      const st = t.style || {};
      const chkB = document.getElementById("ribImgBdrChk");
      if (chkB) chkB.checked = Boolean(st.borderWidth && Number(st.borderWidth) > 0);
      const colB = document.getElementById("ribImgBdrCol");
      if (colB && document.activeElement !== colB) colB.value = st.borderColor || "#CBD5E1";
      const radEl = document.getElementById("ribImgRadius");
      if (radEl && document.activeElement !== radEl) radEl.value = String(st.borderRadius ?? 0);
      const shEl = document.getElementById("ribImgShadowChk");
      if (shEl) shEl.checked = Boolean(st.shadow);
      const layEl = document.getElementById("ribImgLayout");
      if (layEl && document.activeElement !== layEl) {
        layEl.value = t.layoutMode || "inline";
        layEl.disabled = imgCtx.kind === "cell";
      }
      const wEl = document.getElementById("ribImgW");
      if (wEl && document.activeElement !== wEl) wEl.value = String(Math.round(Number(t.w || 320)));
      const hEl = document.getElementById("ribImgH");
      if (hEl && document.activeElement !== hEl) hEl.value = String(Math.round(Number(t.height || 200)));
      document.querySelectorAll("[data-rib-imgalign]").forEach((b) => {
        b.classList.toggle("btn-active", (t.align || "center") === b.dataset.ribImgalign);
      });
    }
    const objBlk = this._getActiveObjContext();
    if (objBlk) {
      const fillEl = document.getElementById("ribObjFillCol");
      if (fillEl && document.activeElement !== fillEl) fillEl.value = (objBlk.bg && /^#[0-9a-f]{6}$/i.test(objBlk.bg)) ? objBlk.bg : "#EFF6FF";
      const bdrEl = document.getElementById("ribObjBdrCol");
      if (bdrEl && document.activeElement !== bdrEl) bdrEl.value = (objBlk.borderColor && /^#[0-9a-f]{6}$/i.test(objBlk.borderColor)) ? objBlk.borderColor : "#2563EB";
      const bwEl = document.getElementById("ribObjBdrW");
      if (bwEl && document.activeElement !== bwEl) bwEl.value = String(objBlk.borderWidth ?? 1.5);
      const layEl = document.getElementById("ribObjLayout");
      if (layEl && document.activeElement !== layEl) layEl.value = objBlk.layoutMode || "inline";
      const wEl = document.getElementById("ribObjW");
      if (wEl && document.activeElement !== wEl) wEl.value = String(Math.round(Number(objBlk.w || 260)));
      const hEl = document.getElementById("ribObjH");
      if (hEl && document.activeElement !== hEl) hEl.value = String(Math.round(Number(objBlk.height || 120)));
      document.querySelectorAll("[data-rib-objalign]").forEach((b) => {
        b.classList.toggle("btn-active", (objBlk.align || "left") === b.dataset.ribObjalign);
      });
    }
  }

  /** 局部 DOM 补丁刷新单张静态表格（纯视觉修改跳过整篇文档 renderStage 与 ECharts 重建） */
  _patchStaticTableDOM(bid) {
    const stage = document.getElementById("docStageViewport");
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    if (!stage || !blk?.staticGrid) {
      this.renderStage();
      return;
    }
    const hostScroll = stage.querySelector(`[data-stbl-wrap="${CSS.escape(bid)}"]`)?.parentElement;
    if (!hostScroll) {
      this.renderStage();
      return;
    }
    hostScroll.innerHTML = this._renderStaticTableHtml(blk, true);
    this._bindStaticTableEvents(hostScroll);
    this._syncStblSelectionDOM(stage, bid);
    this._syncTableRibbonContext();
  }

  /** 统一块级对象属性弹窗分发（覆盖形状/图表/图片/文本框/表格/报表/条码/AI块/签字栏） */
  _openBlockPropertyModal(blk) {
    if (!blk) return;
    if (blk.type === "shape") { this._openShapeFormatModal(blk.id); return; }
    if (blk.type === "chart") { this._openDocChartModal(blk); return; }
    if (blk.type === "table") { this._openDocTableModal(blk); return; }
    if (blk.type === "report") { this._openDocReportModal(blk); return; }
    if (blk.type === "barcode") { this._openDocBarcodeModal(blk); return; }
    if (blk.type === "ai_analysis") { this._openDocAiModal(blk); return; }
    if (blk.type === "textbox") {
      openQuickFormModal({
        title: "文本框格式设置",
        fields: [
          { name: "bg", label: "填充颜色", type: "color", value: /^#[0-9a-f]{6}$/i.test(blk.bg || "") ? blk.bg : "#EFF6FF" },
          { name: "borderColor", label: "边框颜色", type: "color", value: /^#[0-9a-f]{6}$/i.test(blk.borderColor || "") ? blk.borderColor : "#2563EB" },
          {
            name: "borderWidth",
            label: "边框线宽",
            type: "select",
            value: String(blk.borderWidth ?? 1.5),
            options: [
              { value: "0", label: "无边框" },
              { value: "1", label: "1 px" },
              { value: "1.5", label: "1.5 px" },
              { value: "2", label: "2 px" },
              { value: "3", label: "3 px" },
            ],
          },
          { name: "w", label: "宽度 (px)", type: "number", value: Math.round(Number(blk.w || 320)), min: 80, max: 1100 },
          { name: "height", label: "高度 (px)", type: "number", value: Math.round(Number(blk.height || 90)), min: 32, max: 800 },
        ],
        onConfirm: (vals) => {
          this._pushUndo();
          blk.bg = vals.bg;
          blk.borderColor = vals.borderColor;
          blk.borderWidth = Number(vals.borderWidth) || 0;
          blk.w = Math.max(80, Math.min(1100, Math.round(Number(vals.w) || 320)));
          blk.height = Math.max(32, Math.min(800, Math.round(Number(vals.height) || 90)));
          this.renderStage();
          this.renderProps();
          this._syncImgObjRibbonValues();
        },
      });
      return;
    }
    if (blk.type === "signature") {
      openQuickFormModal({
        title: "签字审批栏设置",
        fields: [
          { name: "left", label: "左侧栏位", type: "text", value: blk.left || "编制：___________" },
          { name: "center", label: "中间栏位", type: "text", value: blk.center || "复核：___________" },
          { name: "right", label: "右侧栏位", type: "text", value: blk.right || "日期：#{_today}" },
        ],
        onConfirm: (vals) => {
          this._pushUndo();
          blk.left = vals.left;
          blk.center = vals.center;
          blk.right = vals.right;
          this.renderStage();
          this.renderProps();
        },
      });
    }
  }

  /** 打开单元格斜线表头配置弹窗 */
  _openDiagonalModal(bid) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    const g = blk?.staticGrid;
    if (!g || !this.openModal) return;
    const sel = this._getStblNormSel(bid, g);
    const k = `${sel.r1},${sel.c1}`;
    const curDiag = g.cells?.[k]?.diagonal || null;
    this.openModal(
      "斜线表头设置",
      buildDiagonalModalHtml(curDiag),
      `<button type="button" class="btn" id="docDiagCancel">取消</button>
       <button type="button" class="btn btn-primary" id="docDiagOk">确定</button>`
    );
    const modeSel = document.getElementById("docDiagMode");
    const syncMid = () => {
      const isThree = modeSel?.value === "three";
      const lbl = document.getElementById("docDiagMidLbl");
      const inp = document.getElementById("docDiagMid");
      if (lbl) lbl.style.display = isThree ? "" : "none";
      if (inp) inp.style.display = isThree ? "" : "none";
    };
    modeSel?.addEventListener("change", syncMid);
    document.getElementById("docDiagCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docDiagOk")?.addEventListener("click", () => {
      const mode = modeSel?.value || "none";
      const topRight = (document.getElementById("docDiagTR")?.value || "").trim();
      const mid = (document.getElementById("docDiagMid")?.value || "").trim();
      const bottomLeft = (document.getElementById("docDiagBL")?.value || "").trim();
      this.closeModal?.();
      this._execStaticTableAction(bid, "setDiagonal", JSON.stringify({ mode, topRight, mid, bottomLeft }));
    });
  }

  /** Word 风格「拆分单元格」模态弹窗：指定拟拆分的列数与行数 */
  _openSplitCellsModal(bid) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    const g = blk?.staticGrid;
    if (!g || !this.openModal) return;
    const sel = this._getStblNormSel(bid, g);
    const origR = sel.r2 - sel.r1 + 1;
    const origC = sel.c2 - sel.c1 + 1;

    // 统计选区内独立逻辑单元格数量（判断是否为多格选区）
    const covered = new Set();
    let logicalCount = 0;
    let singleMerge = null;
    for (let r = sel.r1; r <= sel.r2; r++) {
      for (let c = sel.c1; c <= sel.c2; c++) {
        const k = `${r},${c}`;
        if (covered.has(k)) continue;
        const m = (g.merges || []).find((mg) => r >= mg.r1 && r <= mg.r2 && c >= mg.c1 && c <= mg.c2);
        logicalCount += 1;
        if (m) {
          singleMerge = m;
          for (let rr = m.r1; rr <= m.r2; rr++) {
            for (let cc = m.c1; cc <= m.c2; cc++) covered.add(`${rr},${cc}`);
          }
        } else {
          covered.add(k);
        }
      }
    }
    const isMultiLogical = logicalCount > 1;
    const isSingleMerge = logicalCount === 1 && singleMerge;
    const defCols = isSingleMerge ? Math.max(1, singleMerge.c2 - singleMerge.c1 + 1) : 2;
    const defRows = isSingleMerge ? Math.max(1, singleMerge.r2 - singleMerge.r1 + 1) : 1;
    const finalDefCols = defCols === 1 && defRows === 1 ? 2 : defCols;

    this.openModal(
      "拆分单元格",
      `<div style="display:grid;grid-template-columns:72px 1fr;gap:8px 10px;align-items:center;padding:4px 0;">
        <label for="docSplitCols" style="font-size:12.5px;color:var(--text-secondary);">列数</label>
        <input type="number" class="ctrl-input mono" id="docSplitCols" min="1" max="12" value="${finalDefCols}" />
        <label for="docSplitRows" style="font-size:12.5px;color:var(--text-secondary);">行数</label>
        <input type="number" class="ctrl-input mono" id="docSplitRows" min="1" max="12" value="${defRows}" />
        <span></span>
        <label class="rib-chk" style="padding:0;height:auto;">
          <input type="checkbox" id="docSplitMergeBefore" checked ${isMultiLogical ? "" : "disabled"} />
          <span>拆分前合并单元格</span>
        </label>
      </div>`,
      `<button type="button" class="btn" id="docSplitCancel">取消</button>
       <button type="button" class="btn btn-primary" id="docSplitOk">确定</button>`
    );

    const colsInp = document.getElementById("docSplitCols");
    const rowsInp = document.getElementById("docSplitRows");
    const mergeChk = document.getElementById("docSplitMergeBefore");
    const doConfirm = () => {
      const cVal = Math.max(1, Math.min(12, Math.round(Number(colsInp?.value || 0))));
      const rVal = Math.max(1, Math.min(12, Math.round(Number(rowsInp?.value || 0))));
      if (!Number.isFinite(cVal) || !Number.isFinite(rVal) || cVal < 1 || rVal < 1) {
        showToast("请输入 1 ~ 12 之间的有效行数和列数", "danger");
        return;
      }
      const mergeBefore = isMultiLogical ? Boolean(mergeChk?.checked) : true;
      this.closeModal?.();
      this._execStaticTableAction(bid, "splitCells", `${rVal}|${cVal}|${mergeBefore ? 1 : 0}`);
    };
    colsInp?.focus();
    colsInp?.select();
    [colsInp, rowsInp].forEach((inp) => {
      inp?.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); doConfirm(); }
      });
    });
    document.getElementById("docSplitCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docSplitOk")?.addEventListener("click", doConfirm);
  }

  /** 将当前表格属性与选区状态同步到「表设计」「表布局」功能带控件 */
  _syncTableRibbonValues(blk) {
    if (!blk || blk.type !== "table") return;
    const g = blk.staticGrid;
    const opts = (g && g.styleOpts) || {};
    document.querySelectorAll("#docFormatBar [data-rib-tblopt]").forEach((chk) => {
      chk.checked = Boolean(opts[chk.dataset.ribTblopt]);
      chk.disabled = !g;
    });
    const curStyle = (g && g.tblStyleKey) || (g && g.tblStyle) || "grid";
    document.querySelectorAll("#ribTblStyleGallery [data-rib-tblstyle]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.ribTblstyle === curStyle);
    });
    document.getElementById("btnDocTblGuides")?.classList.toggle("btn-active", Boolean(this.showTblGuides));
    document.getElementById("btnDocTblRepeatHdr")?.classList.toggle("btn-active", Boolean(g && g.repeatHeader === true));
    document.getElementById("btnDocTblBdrBrush")?.classList.toggle("btn-active", Boolean(this._tblBorderBrush));

    const bStyleEl = document.getElementById("ribTblBdrStyle");
    if (bStyleEl && document.activeElement !== bStyleEl) bStyleEl.value = this._tblBdrStyle || "thin";
    const bWidthEl = document.getElementById("ribTblBdrWidth");
    if (bWidthEl && document.activeElement !== bWidthEl) bWidthEl.value = this._tblBdrWidth || "1px";
    const bColEl = document.getElementById("ribTblBdrColor");
    if (bColEl && document.activeElement !== bColEl) bColEl.value = this._tblBdrColor || "#334155";

    const sel = g ? this._getStblNormSel(blk.id, g) : null;
    const mergeBtn = document.getElementById("btnDocTblMerge");
    if (mergeBtn) mergeBtn.disabled = !sel || (sel.r1 === sel.r2 && sel.c1 === sel.c2);
    const splitBtn = document.getElementById("btnDocTblSplit");
    if (splitBtn) splitBtn.disabled = !sel || !g || sel.r1 <= 0 || sel.r1 >= g.rows;

    // 同步九宫格对齐激活态
    const firstCellSt = g && sel ? (g.cells?.[`${sel.r1},${sel.c1}`]?.style || {}) : {};
    const curAl = `${firstCellSt.align || "left"}|${firstCellSt.valign || "middle"}`;
    document.querySelectorAll("#ribTblAlign9 [data-rib-tblalign]").forEach((btn) => {
      btn.classList.toggle("btn-active", Boolean(g) && btn.dataset.ribTblalign === curAl);
    });

    // 同步行高 / 列宽 (cm)
    const PX_PER_CM = 37.795;
    const rhInp = document.getElementById("ribTblRowH");
    const cwInp = document.getElementById("ribTblColW");
    if (rhInp && document.activeElement !== rhInp) {
      if (g && sel) {
        let rhPx = Number(g.rowHeights?.[String(sel.r1)] || 0);
        if (!rhPx) {
          const trEl = document.querySelector(`#docStageViewport table[data-stbl-table="${CSS.escape(blk.id)}"] tr[data-stbl-row="${sel.r1}"]`);
          if (trEl) rhPx = Math.round(trEl.getBoundingClientRect().height / (this.zoom || 1));
        }
        rhInp.value = rhPx > 0 ? (rhPx / PX_PER_CM).toFixed(2) : "";
        rhInp.disabled = false;
      } else {
        rhInp.value = "";
        rhInp.disabled = true;
      }
    }
    if (cwInp && document.activeElement !== cwInp) {
      if (g && sel) {
        let cwPx = Number(g.colWidths?.[String(sel.c1)] || 0);
        if (!cwPx) {
          const tdEl = document.querySelector(`#docStageViewport td[data-stbl-id="${CSS.escape(blk.id)}"][data-sr="${sel.r1}"][data-sc="${sel.c1}"]`);
          if (tdEl) cwPx = Math.round(tdEl.getBoundingClientRect().width / (this.zoom || 1));
        }
        cwInp.value = cwPx > 0 ? (cwPx / PX_PER_CM).toFixed(2) : "";
        cwInp.disabled = false;
      } else {
        cwInp.value = "";
        cwInp.disabled = true;
      }
    }
  }

  /** 将静态表格转换为正文段落弹窗 */
  _openConvertTableToTextModal(blk) {
    if (!blk || !blk.staticGrid || !this.openModal) return;
    this.openModal(
      "表格转换为文本",
      `<div class="prop-row">
        <label>文字分隔符</label>
        <select class="ctrl-select" id="docTbl2TxtSep">
          <option value="tab">制表符</option>
          <option value="comma">逗号 (,)</option>
          <option value="space">空格</option>
          <option value="para">每格独立段落</option>
        </select>
      </div>`,
      `<button type="button" class="btn" id="docTbl2TxtCancel">取消</button>
       <button type="button" class="btn btn-primary" id="docTbl2TxtOk">确定转换</button>`
    );
    document.getElementById("docTbl2TxtCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docTbl2TxtOk")?.addEventListener("click", () => {
      const sepKey = document.getElementById("docTbl2TxtSep")?.value || "tab";
      this.closeModal?.();
      const idx = (this.config?.blocks || []).findIndex((b) => b.id === blk.id);
      if (idx < 0) return;
      const g = blk.staticGrid;
      const newBlocks = [];
      const sepStr = sepKey === "comma" ? ", " : sepKey === "space" ? " " : "\t";
      const baseTs = Date.now().toString(36);
      for (let r = 0; r < g.rows; r++) {
        const vals = [];
        for (let c = 0; c < g.cols; c++) {
          const t0 = String(g.cells?.[`${r},${c}`]?.display ?? g.cells?.[`${r},${c}`]?.value ?? "").trim();
          if (sepKey === "para") {
            if (t0) newBlocks.push({ id: `b_p_${baseTs}_${r}_${c}`, type: "paragraph", align: "left", text: t0 });
          } else {
            vals.push(t0);
          }
        }
        if (sepKey !== "para") {
          newBlocks.push({ id: `b_p_${baseTs}_${r}`, type: "paragraph", align: "left", text: vals.join(sepStr).trim() });
        }
      }
      if (!newBlocks.length) newBlocks.push({ id: `b_p_${baseTs}_0`, type: "paragraph", align: "left", text: "" });
      this._pushUndo();
      this._clearTableSelectionState();
      this.config.blocks.splice(idx, 1, ...newBlocks);
      this.selectedBlockId = newBlocks[0].id;
      this.renderAll();
      showToast(`已转换为 ${newBlocks.length} 个正文段落`, "ok");
    });
  }

  /** 同步 Ribbon 中的动态标签与复选框状态（页面设置 / 页眉页脚显隐 / 纵横向 / 纸型 / 分栏） */
  _syncRibbonState() {
    const pg = this.config?.page;
    if (!pg) return;
    document.querySelectorAll("#docFormatBar [data-rib-pgchk]").forEach((chk) => {
      chk.checked = Boolean(pg[chk.dataset.ribPgchk]);
    });
    const bgInp = document.getElementById("ribPageBgColor");
    if (bgInp) bgInp.value = pg.pageBg || "#FFFFFF";
    const oLbl = document.getElementById("ribOrientLbl");
    if (oLbl) oLbl.textContent = pg.orientation === "landscape" ? "横向" : "纵向";
    const pLbl = document.getElementById("ribPaperLbl");
    if (pLbl) pLbl.textContent = `${pg.paper === "Custom" ? "自定义" : (pg.paper || "A4")} ▾`;
    const cLbl = document.getElementById("ribColsLbl");
    const cN = Number(pg.columns || 1);
    if (cLbl) cLbl.textContent = cN === 3 ? "三栏" : cN === 2 ? "两栏" : "单栏";
    const tdLbl = document.getElementById("ribTextDirLbl");
    if (tdLbl) tdLbl.textContent = pg.textDirection === "vertical" ? "竖排" : "横排";
    // 同步页面栏上/下/左/右四边距数字微调框
    const setNum = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = String(v ?? 18); };
    setNum("ribPgMT", pg.marginTopMm ?? pg.marginMm ?? 18);
    setNum("ribPgMB", pg.marginBottomMm ?? pg.marginMm ?? 18);
    setNum("ribPgML", pg.marginLeftMm ?? pg.marginMm ?? 18);
    setNum("ribPgMR", pg.marginRightMm ?? pg.marginMm ?? 18);
    document.getElementById("btnDocTrackChanges")?.classList.toggle("btn-active", Boolean(this.trackChanges));
    document.getElementById("btnDocLockEdit")?.classList.toggle("btn-active", Boolean(this.locked));
    const lLbl = document.getElementById("ribLockLbl");
    if (lLbl) lLbl.textContent = this.locked ? "已锁定" : "限制编辑";
    document.getElementById("btnDocEyeCare")?.classList.toggle("btn-active", Boolean(this.eyeCare));
    document.getElementById("btnDocShowMarks")?.classList.toggle("btn-active", Boolean(this.showMarks));
    document.getElementById("btnDocViewFocus")?.classList.toggle("btn-active", Boolean(this.focusMode));
    document.querySelectorAll("[data-doc-viewmode]").forEach((b) => b.classList.toggle("btn-active", b.dataset.docViewmode === this.viewMode));
  }

  _closeRibbonPopover() {
    const pop = document.getElementById("docRibPopover");
    if (pop) pop.classList.remove("open");
    document.querySelectorAll("#docFormatBar [data-rib-pop].is-open").forEach((b) => b.classList.remove("is-open"));
  }

  /** 打开 Ribbon 按钮下方的轻量下拉浮窗（页码 / 图表宫格 / 符号 / 公式 / 页边距 / 纸张 / 水印） */
  _openRibbonPopover(kind, anchorEl) {
    const pop = document.getElementById("docRibPopover");
    const wrap = document.getElementById("docFormatBar");
    if (!pop || !wrap || !anchorEl || !this.config) return;
    const wasOpen = pop.classList.contains("open") && pop.dataset.kind === kind;
    this._closeRibbonPopover();
    if (wasOpen) return;

    const pg = this.config.page;
    let html = "";
    if (kind === "pagenum") {
      const items = [
        ["center_full", "居中 · 第 1 页 / 共 N 页"],
        ["center_slash", "居中 · 1 / N"],
        ["center_dash", "居中 · - 1 -"],
        ["right_full", "居右 · 第 1 页 / 共 N 页"],
        ["right_num", "居右 · 纯页码"],
        ["clear", "清除页码"],
      ];
      html = `<div class="rib-pop-list">${items.map(([v, lbl]) => `<button type="button" class="rib-pop-item" data-pop-pnum="${v}">${lbl}</button>`).join("")}</div>`;
    } else if (kind === "gridtable") {
      let cells = "";
      for (let r = 1; r <= 6; r++) {
        for (let c = 1; c <= 6; c++) {
          cells += `<div class="doc-grid-cell" data-gt-r="${r}" data-gt-c="${c}"></div>`;
        }
      }
      html = `<div style="padding:2px 4px;">
        <div id="docGtHint" class="mono" style="font-size:11px;color:var(--text-secondary);margin-bottom:4px;text-align:center;">0 × 0</div>
        <div class="doc-grid-picker" id="docGtPicker">${cells}</div>
      </div>`;
    } else if (kind === "shapes") {
      html = `<div class="doc-shape-pop-wrap" style="width:348px;max-height:440px;overflow-y:auto;padding:4px 6px;" title="点击形状后在页面拖拉绘制">
        ${buildShapePickerHtml()}
      </div>`;
    } else if (kind === "pasteMode") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-cmd="pasteKeep">保留源格式粘贴 <span class="mono">Ctrl+V</span></button>
        <button type="button" class="rib-pop-item" data-pop-cmd="pastePlain">仅保留纯文本 <span class="mono">Ctrl+Shift+V</span></button>
      </div>`;
    } else if (kind === "textCase") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-case="upper">全部大写 (UPPER)</button>
        <button type="button" class="rib-pop-item" data-pop-case="lower">全部小写 (lower)</button>
        <button type="button" class="rib-pop-item" data-pop-case="title">词首字母大写 (Title)</button>
      </div>`;
    } else if (kind === "paraBorder") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-pbdr="box">全外框线</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="bottom">下框线</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="left">左强调竖线</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="top_bottom">上下双边线</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="shade_blue">浅蓝段落底纹</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="shade_gray">浅灰段落底纹</button>
        <button type="button" class="rib-pop-item" data-pop-pbdr="clear" style="border-top:1px solid var(--border-subtle);margin-top:2px;">清除边框与底纹</button>
      </div>`;
    } else if (kind === "styleSets") {
      let customSets = [];
      try { customSets = JSON.parse(localStorage.getItem("report_doc_custom_stylesets") || "[]"); } catch { customSets = []; }
      const customHtml = customSets.map((cs, ci) =>
        `<button type="button" class="rib-pop-item" data-pop-sset="custom:${ci}"><span>★ ${esc(cs.name)}</span></button>`
      ).join("");
      const autoNumOn = Boolean(this.config?.page?.autoHeadingNumber);
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-sset="gov">标准公文（仿宋三号 · 2em首行缩进）</button>
        <button type="button" class="rib-pop-item" data-pop-sset="biz">现代商务（微软雅黑 · 紧凑蓝标题）</button>
        <button type="button" class="rib-pop-item" data-pop-sset="academic">学术论文（宋体小四 · 1.5倍行距）</button>
        ${customHtml}
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;color:var(--accent);" data-pop-sset="__save_custom">+ 保存当前文档样式为自定义集...</button>
        <button type="button" class="rib-pop-item ${autoNumOn ? "active" : ""}" data-pop-sset="__toggle_autonum">${autoNumOn ? "✓ 关闭" : "开启"}多级标题自动编号 (1 / 1.1 / 1.1.1)</button>
      </div>`;
    } else if (kind === "wordart") {
      const waItems = [
        ["gradient_blue", "科技蓝渐变艺术字"],
        ["gradient_gold", "尊享金渐变艺术字"],
        ["outline_dark", "立体描边艺术字"],
        ["shadow_red", "红头醒目艺术字"],
      ];
      html = `<div class="rib-pop-list">${waItems.map(([k, lbl]) => `<button type="button" class="rib-pop-item" data-pop-wa="${k}">${lbl}</button>`).join("")}</div>`;
    } else if (kind === "breaks") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-brk="page">分页符</button>
        <button type="button" class="rib-pop-item" data-pop-brk="sec_portrait">下一页分节符（纵向）</button>
        <button type="button" class="rib-pop-item" data-pop-brk="sec_landscape">下一页分节符（横向）</button>
      </div>`;
    } else if (kind === "tocLevel") {
      const toc = (this.config.blocks || []).find((b) => b.type === "toc_preview" && b.tocKind !== "figure" && !/图表目录/.test(String(b.title || "").replace(/\s+/g, "")));
      const curMax = Number(toc?.maxLevel || 3);
      html = `<div class="rib-pop-list">${[1, 2, 3, 4]
        .map((n) => `<button type="button" class="rib-pop-item ${curMax === n ? "active" : ""}" data-pop-toclvl="${n}">包含 1 ~ ${n} 级标题</button>`)
        .join("")}</div>`;
    } else if (kind === "charts") {
      html = `<div class="rib-pop-grid">${SHARED_BI_WIDGET_TYPES.map((w) => `<button type="button" class="rib-pop-item" style="justify-content:center;padding:5px 4px;" data-pop-bi="${esc(w.type)}">${esc(t(w.labelKey) || w.fallback)}</button>`).join("")}</div>`;
    } else if (kind === "symbols") {
      const syms = ["§", "±", "×", "÷", "℃", "‰", "≥", "≤", "≠", "≈", "→", "✓", "★", "●", "◆", "¥", "©", "®"];
      html = `
        <div class="rib-pop-sym-grid">${syms.map((s) => `<button type="button" class="rib-pop-sym" data-pop-tok="${s}">${s}</button>`).join("")}</div>
        <div class="rib-pop-list" style="margin-top:6px;border-top:1px solid var(--border-subtle);padding-top:4px;">
          <button type="button" class="rib-pop-item" data-pop-tok="#{_today}">当前日期 <span class="mono">#{_today}</span></button>
          <button type="button" class="rib-pop-item" data-pop-tok="#{_now}">当前时间 <span class="mono">#{_now}</span></button>
        </div>`;
    } else if (kind === "formulas") {
      const ds0 = this.datasets[0];
      const dCode = ds0?.code || "kpi_monthly";
      const fNum = pickSmartDatasetFields(ds0, "bar").yField || "revenue";
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tok="=RMBUPPER(#{kpi_monthly.sum(revenue)})">人民币大写 <span class="mono">RMBUPPER</span></button>
        <button type="button" class="rib-pop-item" data-pop-tok="#{${esc(dCode)}.sum(${esc(fNum)})}">字段求和 <span class="mono">sum</span></button>
        <button type="button" class="rib-pop-item" data-pop-tok="#{${esc(dCode)}.avg(${esc(fNum)})}">字段均值 <span class="mono">avg</span></button>
        <button type="button" class="rib-pop-item" data-pop-tok="#{${esc(dCode)}.count()}">记录总数 <span class="mono">count</span></button>
      </div>`;
    } else if (kind === "margins") {
      html = `<div class="rib-pop-list">${Object.entries(DOC_MARGIN_PRESETS)
        .map(([k, v]) => `<button type="button" class="rib-pop-item" data-pop-margin="${k}"><span>${v.label}</span><span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">${v.top}/${v.left}mm</span></button>`)
        .join("")}<button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-pop-cmd="pageSetup">自定义边距...</button></div>`;
    } else if (kind === "paper") {
      html = `<div class="rib-pop-list">${["A4", "A3", "A5", "B5", "Letter", "Legal"]
        .map((k) => {
          const [w, h] = DOC_PAPER_SIZES_MM[k];
          return `<button type="button" class="rib-pop-item ${pg.paper === k ? "active" : ""}" data-pop-paper="${k}"><span>${k}</span><span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">${w}×${h}mm</span></button>`;
        })
        .join("")}<button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-pop-cmd="pageSetup">自定义尺寸...</button></div>`;
    } else if (kind === "watermark") {
      const presets = ["", "内部机密", "草稿 DRAFT", "仅供参考", "严禁外传"];
      html = `<div class="rib-pop-list">${presets
        .map((w) => `<button type="button" class="rib-pop-item ${(pg.watermarkText || "") === w ? "active" : ""}" data-pop-wm="${esc(w)}">${w || "无水印"}</button>`)
        .join("")}<button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-pop-cmd="pageSetupLayout">自定义水印...</button></div>`;
    } else if (kind === "tblShading") {
      const colors = ["", "#FFFFFF", "#F8FAFC", "#F1F5F9", "#EFF6FF", "#DBEAFE", "#E0F2FE", "#ECFDF5", "#FEF9C3", "#FFEDD5", "#FEE2E2", "#F3E8FF", "#1E3A8A", "#334155"];
      html = `<div style="padding:2px;">
        <div class="doc-stbl-swatch-grid" style="grid-template-columns:repeat(7,22px);gap:4px;">
          ${colors.map((c) => `<button type="button" class="doc-stbl-swatch" data-pop-tblshade="${c}" title="${c || "无底纹"}" style="background:${c || "linear-gradient(135deg,#fff 45%,#ef4444 48%,#ef4444 52%,#fff 55%)"};"></button>`).join("")}
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:6px;">
          <input type="color" id="ribTblPopShadeColor" value="#EFF6FF" style="width:28px;height:22px;padding:0;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;" title="更多颜色" />
          <button type="button" class="btn btn-xs" data-pop-tblshade="">无填充色</button>
        </div>
      </div>`;
    } else if (kind === "tblBorders") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblbdr="all">所有框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="outer">外侧框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="thickOuter">粗外框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="inner">内部框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="top">上框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="bottom">下框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="left">左框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="right">右框线</button>
        <button type="button" class="rib-pop-item" data-pop-tblbdr="none" style="border-top:1px solid var(--border-subtle);margin-top:2px;">无框线</button>
      </div>`;
    } else if (kind === "tblSelect") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblact="selCell">选择单元格</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="selCol">选择列</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="selRow">选择行</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="selTable">选择表格</button>
      </div>`;
    } else if (kind === "tblDelete") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblact="clearCells">清空单元格内容</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="delCol">删除列</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="delRow">删除行</button>
        <button type="button" class="rib-pop-item" data-pop-tbldel="1" style="border-top:1px solid var(--border-subtle);margin-top:2px;color:var(--danger,#dc2626);">删除表格</button>
      </div>`;
    } else if (kind === "tblAutoFit") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblact="autoFitContent">根据内容自动调整表格</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="autoFitWindow">根据窗口自动调整表格</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="fixedColWidth">固定列宽</button>
      </div>`;
    } else if (kind === "tblSort") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblact="sortAsc">按当前列升序 (A → Z)</button>
        <button type="button" class="rib-pop-item" data-pop-tblact="sortDesc">按当前列降序 (Z → A)</button>
      </div>`;
    } else if (kind === "tblFormula") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblfx="=SUM(ABOVE)">上方求和 <span class="mono">SUM(ABOVE)</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfx="=SUM(LEFT)">左侧求和 <span class="mono">SUM(LEFT)</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfx="=AVERAGE(ABOVE)">上方均值 <span class="mono">AVERAGE(ABOVE)</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfx="=AVERAGE(LEFT)">左侧均值 <span class="mono">AVERAGE(LEFT)</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfx="=COUNT(ABOVE)">上方计数 <span class="mono">COUNT(ABOVE)</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfx="__custom__" style="border-top:1px solid var(--border-subtle);margin-top:2px;color:var(--accent);">自定义坐标公式 (如 =SUM(B2:B5))...</button>
      </div>`;
    } else if (kind === "tblNumFmt") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-pop-tblfmt="">常规（自动）</button>
        <button type="button" class="rib-pop-item" data-pop-tblfmt="#,##0">千分位整数 <span class="mono">1,234</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfmt="#,##0.00">两位小数 <span class="mono">1,234.50</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfmt="0.0%">百分比 <span class="mono">85.2%</span></button>
        <button type="button" class="rib-pop-item" data-pop-tblfmt="¥#,##0.00">货币金额 <span class="mono">¥1,234.50</span></button>
      </div>`;
    }

    pop.dataset.kind = kind;
    pop.innerHTML = html;
    pop.classList.add("open");
    anchorEl.classList.add("is-open");

    const wRect = wrap.getBoundingClientRect();
    const aRect = anchorEl.getBoundingClientRect();
    const maxL = Math.max(6, wRect.width - (pop.offsetWidth || 180) - 8);
    pop.style.left = `${Math.max(6, Math.min(Math.round(aRect.left - wRect.left), maxL))}px`;
    pop.style.top = `${Math.round(aRect.bottom - wRect.top + 3)}px`;

    const gtPicker = pop.querySelector("#docGtPicker");
    if (gtPicker) {
      const hint = pop.querySelector("#docGtHint");
      gtPicker.addEventListener("mousemove", (ev) => {
        const cell = ev.target.closest("[data-gt-r]");
        if (!cell) return;
        const rr = Number(cell.dataset.gtR), cc = Number(cell.dataset.gtC);
        if (hint) hint.textContent = `${rr} 行 × ${cc} 列`;
        gtPicker.querySelectorAll(".doc-grid-cell").forEach((el) => {
          el.classList.toggle("hi", Number(el.dataset.gtR) <= rr && Number(el.dataset.gtC) <= cc);
        });
      });
      gtPicker.addEventListener("click", (ev) => {
        const cell = ev.target.closest("[data-gt-r]");
        if (!cell) return;
        const rr = Number(cell.dataset.gtR), cc = Number(cell.dataset.gtC);
        this._closeRibbonPopover();
        this._addBlock({ type: "static_table", rows: rr, cols: cc });
      });
    }

    const shpSearch = pop.querySelector(".doc-shape-search");
    if (shpSearch) {
      shpSearch.addEventListener("input", () => {
        const q = shpSearch.value.trim().toLowerCase();
        pop.querySelectorAll(".doc-shape-cat-wrap").forEach((cat) => {
          let vis = 0;
          cat.querySelectorAll(".doc-shape-tile").forEach((tile) => {
            const hit = !q || (tile.dataset.shapeKw || "").includes(q);
            tile.style.display = hit ? "" : "none";
            if (hit) vis += 1;
          });
          cat.style.display = vis > 0 ? "" : "none";
        });
      });
    }

    pop.onclick = async (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      this._closeRibbonPopover();
      if (b.dataset.popPnum) this._applyPageNumPreset(b.dataset.popPnum);
      else if (b.dataset.popDrawShape) this._startShapeDrawMode(b.dataset.popDrawShape);
      else if (b.dataset.popShape) this._startShapeDrawMode(b.dataset.popShape);
      else if (b.dataset.popBi) this._addBlock({ type: "chart", chartType: b.dataset.popBi });
      else if (b.dataset.popTok) this._insertTextAtCursor(b.dataset.popTok);
      else if (b.dataset.popCase) this._transformTextCase(b.dataset.popCase);
      else if (b.dataset.popPbdr) this._applyParaBorderOrShade(b.dataset.popPbdr);
      else if (b.dataset.popSset) this._applyDocumentStyleSet(b.dataset.popSset);
      else if (b.dataset.popWa) this._addBlock({ type: "wordart", preset: b.dataset.popWa });
      else if (b.dataset.popBrk) {
        if (b.dataset.popBrk === "page") this._addBlock({ type: "pagebreak" });
        else this._addBlock({ type: "section_break", orientation: b.dataset.popBrk === "sec_landscape" ? "landscape" : "portrait" });
      } else if (b.dataset.popToclvl) this._setTocMaxLevel(Number(b.dataset.popToclvl));
      else if (b.dataset.popCmd === "pasteKeep") await this._pasteFromSystemOrMemory();
      else if (b.dataset.popCmd === "pastePlain") {
        const txt = await safeReadClipboardText();
        if (txt) this._pastePlainText(txt);
      } else if (b.dataset.popMargin) {
        const pre = DOC_MARGIN_PRESETS[b.dataset.popMargin];
        if (pre) {
          this._pushUndo();
          Object.assign(this.config.page, { marginTopMm: pre.top, marginBottomMm: pre.bottom, marginLeftMm: pre.left, marginRightMm: pre.right });
          this._syncPageLegacyStrings(this.config.page);
          this.renderStage();
          this.renderProps();
        }
      } else if (b.dataset.popPaper) {
        this._pushUndo();
        this.config.page.paper = b.dataset.popPaper;
        this.renderStage();
        this.renderProps();
      } else if ("popWm" in b.dataset) {
        this._pushUndo();
        this.config.page.watermarkText = b.dataset.popWm;
        this.renderStage();
        this.renderProps();
      } else if (b.dataset.popCmd === "pageSetup") this._openPageSetupModal("paper");
      else if (b.dataset.popCmd === "pageSetupLayout") this._openPageSetupModal("layout");
      else if ("popTblshade" in b.dataset) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) this._execStaticTableAction(tb.id, "shade", b.dataset.popTblshade);
        else showToast("仅静态表格支持单元格底纹", "info");
      } else if (b.dataset.popTblbdr) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) {
          const stKey = this._tblBdrStyle || "thin";
          const wVal = this._tblBdrWidth || "1px";
          const colVal = this._tblBdrColor || "#334155";
          this._execStaticTableAction(tb.id, "setBorder", `${b.dataset.popTblbdr}|${colVal}|${stKey}|${wVal}`);
        } else showToast("仅静态表格支持框线设置", "info");
      } else if (b.dataset.popTblact) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) this._execStaticTableAction(tb.id, b.dataset.popTblact);
        else showToast("仅静态表格支持该操作", "info");
      } else if (b.dataset.popTblfx) {
        const tb = this._getActiveTableBlock();
        if (!tb?.staticGrid) { showToast("仅静态表格支持单元格公式", "info"); return; }
        if (b.dataset.popTblfx === "__custom__") {
          const sel = this._getStblNormSel(tb.id, tb.staticGrid);
          const curVal = tb.staticGrid.cells?.[`${sel.r1},${sel.c1}`]?.formula || "=SUM(B2:B5)";
          this.openModal(
            "插入单元格公式",
            `<div class="prop-row"><label>公式表达式</label><input class="ctrl-input mono" id="docTblFxInp" value="${esc(curVal)}" placeholder="=SUM(B2:B5) 或 =A2*B2" /></div>`,
            `<button type="button" class="btn" id="docTblFxCancel">取消</button><button type="button" class="btn btn-primary" id="docTblFxOk">插入</button>`
          );
          document.getElementById("docTblFxCancel")?.addEventListener("click", () => this.closeModal?.());
          document.getElementById("docTblFxOk")?.addEventListener("click", () => {
            const expr = (document.getElementById("docTblFxInp")?.value || "").trim();
            this.closeModal?.();
            if (expr) this._execStaticTableAction(tb.id, "insertFormula", expr.startsWith("=") ? expr : `=${expr}`);
          });
        } else {
          this._execStaticTableAction(tb.id, "insertFormula", b.dataset.popTblfx);
        }
      } else if ("popTblfmt" in b.dataset) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) this._execStaticTableAction(tb.id, "setNumFmt", b.dataset.popTblfmt);
        else showToast("仅静态表格支持数值格式", "info");
      } else if (b.dataset.popTbldel) {
        const tb = this._getActiveTableBlock();
        if (tb) {
          this.openModal(
            "删除表格",
            `<div style="font-size:13px;line-height:1.6;">确认删除当前选中的整个表格？删除后可通过 <b>Ctrl+Z</b> 撤销。</div>`,
            `<button type="button" class="btn" id="ribDelTblCancel">取消</button><button type="button" class="btn btn-danger" id="ribDelTblOk">删除表格</button>`
          );
          const cBtn = document.getElementById("ribDelTblCancel");
          cBtn?.focus();
          cBtn?.addEventListener("click", () => this.closeModal?.());
          document.getElementById("ribDelTblOk")?.addEventListener("click", () => {
            this.closeModal?.();
            if (tb.staticGrid) this._execStaticTableAction(tb.id, "delTable");
            else {
              const bIdx = (this.config?.blocks || []).findIndex((x) => x.id === tb.id);
              if (bIdx >= 0) this._handleBlockAction("del", bIdx);
            }
          });
        }
      }
    };
    pop.querySelector("#ribTblPopShadeColor")?.addEventListener("change", (ev) => {
      const tb = this._getActiveTableBlock();
      this._closeRibbonPopover();
      if (tb?.staticGrid) this._execStaticTableAction(tb.id, "shade", ev.target.value);
    });
  }

  /** 插入超链接弹窗（为选区文字或光标位置插入安全 <a> 链接） */
  _openHyperlinkModal() {
    if (!this.openModal) return;
    const rng = this._getActiveRangeInSurface();
    const selTxt = rng && !rng.collapsed ? rng.toString() : "";
    this.openModal(
      "插入超链接",
      `<div class="prop-row"><label>显示文本</label><input class="ctrl-input" id="docLinkText" value="${esc(selTxt)}" placeholder="链接显示文字" /></div>
       <div class="prop-row"><label>链接地址 (URL)</label><input class="ctrl-input mono" id="docLinkUrl" placeholder="https://example.com" /></div>`,
      `<button type="button" class="btn" id="mdlLinkCancel">${t("act.cancel")}</button>
       <button type="button" class="btn btn-primary" id="mdlLinkOk">${t("act.confirm")}</button>`
    );
    document.getElementById("mdlLinkCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("mdlLinkOk")?.addEventListener("click", () => {
      const url = (document.getElementById("docLinkUrl")?.value || "").trim();
      const txt = (document.getElementById("docLinkText")?.value || "").trim() || url;
      if (!/^https?:\/\/|^mailto:/i.test(url)) {
        showToast("请输入 http://、https:// 或 mailto: 开头的链接地址", "danger");
        return;
      }
      this.closeModal?.();
      const surface = this._getSurface();
      if (!surface) return;
      this._restoreSelection();
      this._pushUndo();
      document.execCommand("insertHTML", false, `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(txt)}</a>`);
      this._saveSelection();
      this._syncBlocksFromSurface(surface);
    });
  }

  /** 进入类 Word 页眉或页脚纸面直编模式（自动亮起顶部「页眉页脚」上下文页签） */
  _enterHfEditMode(zone = "header", focusSlotKey = "", focusPageIdx = null) {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法编辑页眉页脚", "warn"); return; }
    if (this.compactPages) this.compactPages = false;
    const pg = this.config.page;
    if (zone === "header" && !pg.showHeader) pg.showHeader = true;
    if (zone === "footer" && !pg.showFooter) pg.showFooter = true;
    if (!this.hfEditMode && this.activeRibbonTab !== "hf") {
      this._prevRibbonTab = this.activeRibbonTab || "home";
    }
    this.hfEditMode = zone;
    this._activeHfKey = focusSlotKey || (zone === "header" ? "headerRight" : "footerCenter");
    this._clearTableSelectionState();
    const hfTab = document.getElementById("docRibTabHf");
    if (hfTab) hfTab.style.display = "";
    this._syncTableRibbonContext();
    this._switchRibbonTab("hf");
    this.renderStage();
    this.renderProps();
    requestAnimationFrame(() => {
      const slot =
        (focusPageIdx != null
          ? document.querySelector(`#docStageViewport .doc-page-sheet[data-page-idx="${focusPageIdx}"] [data-hf-slot="${this._activeHfKey}"]`)
          : null) ||
        document.querySelector(`#docStageViewport [data-hf-slot="${this._activeHfKey}"]`);
      if (slot) {
        slot.focus();
        const sel = window.getSelection();
        const rng = document.createRange();
        rng.selectNodeContents(slot);
        rng.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(rng);
      }
    });
  }

  /** 退出页眉/页脚编辑模式并回到正文 */
  _exitHfEditMode() {
    if (!this.hfEditMode) return;
    this.hfEditMode = null;
    const hfTab = document.getElementById("docRibTabHf");
    if (hfTab) hfTab.style.display = "none";
    if (this.activeRibbonTab === "hf") {
      this._switchRibbonTab(this._prevRibbonTab || "home");
    }
    this.renderStage();
    this.renderProps();
  }

  /** 向当前聚焦的页眉/页脚栏位插入动态令牌（页码 / 总页数 / 日期 / 标题） */
  _insertTokenToHf(token) {
    if (!this.config || !this.hfEditMode) return;
    const key = this._activeHfKey || (this.hfEditMode === "header" ? "headerRight" : "footerCenter");
    const slot = document.querySelector(`#docStageViewport [data-hf-slot="${key}"]`);
    this._pushUndo();
    if (slot) {
      slot.focus();
      document.execCommand("insertText", false, token);
      this.config.page[key] = slot.innerText.replace(/\r/g, "");
      document.querySelectorAll(`#docStageViewport [data-hf-slot="${key}"]`).forEach((other) => {
        if (other !== slot) other.innerText = this.config.page[key];
      });
    } else {
      this.config.page[key] = (this.config.page[key] || "") + token;
    }
    this._syncPageLegacyStrings(this.config.page);
    this.renderProps();
  }

  /** 快速页码预设（顶栏「页码...」下拉一键生效） */
  _applyPageNumPreset(preset) {
    if (!this.config || !preset) return;
    const pg = this.config.page;
    this._pushUndo();
    if (preset === "clear") {
      const strip = (s) => String(s || "").replace(/第\s*&P\s*页\s*\/\s*共\s*&N\s*页/g, "").replace(/&P\s*\/\s*&N/g, "").replace(/-\s*&P\s*-/g, "").replace(/&P|&N/g, "").trim();
      pg.footerLeft = strip(pg.footerLeft);
      pg.footerCenter = strip(pg.footerCenter);
      pg.footerRight = strip(pg.footerRight);
    } else {
      pg.showFooter = true;
      if (preset === "center_full") pg.footerCenter = "第 &P 页 / 共 &N 页";
      else if (preset === "center_slash") pg.footerCenter = "&P / &N";
      else if (preset === "center_dash") pg.footerCenter = "- &P -";
      else if (preset === "right_full") { pg.footerCenter = ""; pg.footerRight = "第 &P 页 / 共 &N 页"; }
      else if (preset === "right_num") { pg.footerCenter = ""; pg.footerRight = "&P"; }
    }
    this._syncPageLegacyStrings(pg);
    this.renderStage();
    this.renderProps();
  }

  /** 类 Word「页面设置」三页签紧凑模态弹窗（纸张与边距 / 页眉与页脚 / 版式与水印） */
  _openPageSetupModal(initialTab = "paper") {
    if (!this.config || !this.openModal) return;
    if (this.locked) { showToast("当前文档已锁定，无法修改页面设置", "warn"); return; }
    const pg = structuredClone(this.config.page);
    const paperOpts = ["A4", "A3", "A5", "B5", "Letter", "Legal", "Custom"]
      .map((k) => `<option value="${k}" ${pg.paper === k ? "selected" : ""}>${k === "Custom" ? "自定义" : k}</option>`)
      .join("");
    const presetBtns = Object.entries(DOC_MARGIN_PRESETS)
      .map(([k, v]) => `<button type="button" class="btn btn-xs" data-ps-preset="${k}">${v.label} (${v.top}/${v.left})</button>`)
      .join("");

    const bodyHtml = `
      <div class="ps-tabs" id="psTabBar">
        <button type="button" class="seg-btn ${initialTab === "paper" ? "active" : ""}" data-ps-tab="paper">纸张与边距</button>
        <button type="button" class="seg-btn ${initialTab === "hf" ? "active" : ""}" data-ps-tab="hf">页眉与页脚</button>
        <button type="button" class="seg-btn ${initialTab === "layout" ? "active" : ""}" data-ps-tab="layout">版式与外观</button>
      </div>

      <div class="ps-pane ${initialTab === "paper" ? "active" : ""}" data-ps-pane="paper">
        <div class="prop-row prop-row-2">
          <div><label>纸张大小</label><select class="ctrl-select" id="psPaper">${paperOpts}</select></div>
          <div><label>纸张方向</label><select class="ctrl-select" id="psOrient">
            <option value="portrait" ${pg.orientation === "portrait" ? "selected" : ""}>纵向 (Portrait)</option>
            <option value="landscape" ${pg.orientation === "landscape" ? "selected" : ""}>横向 (Landscape)</option>
          </select></div>
        </div>
        <div class="prop-row prop-row-2" id="psCustomSizeRow" style="${pg.paper === "Custom" ? "" : "display:none;"}">
          <div><label>宽度 (mm)</label><input type="number" class="ctrl-input mono" id="psCustomW" value="${pg.customWidthMm || 210}" min="80" max="600" /></div>
          <div><label>高度 (mm)</label><input type="number" class="ctrl-input mono" id="psCustomH" value="${pg.customHeightMm || 297}" min="80" max="600" /></div>
        </div>
        <div class="prop-row"><label>边距预设</label><div class="ps-presets">${presetBtns}</div></div>
        <div class="ps-grid-4">
          <div><label>上 (mm)</label><input type="number" class="ctrl-input mono" id="psMT" value="${pg.marginTopMm}" min="5" max="60" /></div>
          <div><label>下 (mm)</label><input type="number" class="ctrl-input mono" id="psMB" value="${pg.marginBottomMm}" min="5" max="60" /></div>
          <div><label>左 (mm)</label><input type="number" class="ctrl-input mono" id="psML" value="${pg.marginLeftMm}" min="5" max="60" /></div>
          <div><label>右 (mm)</label><input type="number" class="ctrl-input mono" id="psMR" value="${pg.marginRightMm}" min="5" max="60" /></div>
        </div>
        <div class="prop-row prop-row-2" style="margin-top:8px;">
          <div><label>页眉距顶端 (mm)</label><input type="number" class="ctrl-input mono" id="psHDist" value="${pg.headerDistanceMm}" min="4" max="40" /></div>
          <div><label>页脚距底端 (mm)</label><input type="number" class="ctrl-input mono" id="psFDist" value="${pg.footerDistanceMm}" min="4" max="40" /></div>
        </div>
        <div class="ps-preview-card mono" id="psDimSummary"></div>
      </div>

      <div class="ps-pane ${initialTab === "hf" ? "active" : ""}" data-ps-pane="hf">
        <div class="toolbar-inline" style="justify-content:space-between;margin-bottom:6px;flex-wrap:wrap;gap:6px;">
          <label class="chk-pill"><input type="checkbox" id="psShowHdr" ${pg.showHeader ? "checked" : ""} /> 显示页眉</label>
          <label class="chk-pill"><input type="checkbox" id="psHdrBorder" ${pg.headerBorder ? "checked" : ""} /> 页眉横线</label>
          <label class="chk-pill"><input type="checkbox" id="psDiffFirst" ${pg.differentFirstPage ? "checked" : ""} /> 首页不同</label>
          <label class="chk-pill"><input type="checkbox" id="psDiffOddEven" ${pg.differentOddEven ? "checked" : ""} /> 奇偶页不同</label>
        </div>
        <div class="ps-grid-3" style="margin-bottom:6px;">
          <div><label>页眉 · 左</label><input class="ctrl-input" id="psHL" value="${esc(pg.headerLeft)}" placeholder="左侧内容" /></div>
          <div><label>页眉 · 中</label><input class="ctrl-input" id="psHC" value="${esc(pg.headerCenter)}" placeholder="居中内容" /></div>
          <div><label>页眉 · 右</label><input class="ctrl-input" id="psHR" value="${esc(pg.headerRight)}" placeholder="右侧内容" /></div>
        </div>
        <div class="ps-grid-3" id="psEvenHdrRow" style="margin-bottom:6px;${pg.differentOddEven ? "" : "display:none;"}">
          <div><label>偶页眉 · 左</label><input class="ctrl-input" id="psEHL" value="${esc(pg.evenHeaderLeft || "")}" placeholder="偶数页左侧" /></div>
          <div><label>偶页眉 · 中</label><input class="ctrl-input" id="psEHC" value="${esc(pg.evenHeaderCenter || "")}" placeholder="偶数页居中" /></div>
          <div><label>偶页眉 · 右</label><input class="ctrl-input" id="psEHR" value="${esc(pg.evenHeaderRight || "")}" placeholder="偶数页右侧" /></div>
        </div>
        <div class="prop-row prop-row-2" style="margin-bottom:10px;">
          <div><label>页眉字号 (px)</label><input type="number" class="ctrl-input mono" id="psHSz" value="${pg.headerFontSize || 11}" min="9" max="18" /></div>
          <div><label>页眉颜色</label><input type="color" class="ctrl-input" id="psHCol" value="${esc(pg.headerColor || "#64748B")}" style="padding:2px;" /></div>
        </div>

        <div class="toolbar-inline" style="justify-content:space-between;margin-bottom:6px;padding-top:8px;border-top:1px solid var(--border-subtle);flex-wrap:wrap;gap:6px;">
          <label class="chk-pill"><input type="checkbox" id="psShowFtr" ${pg.showFooter ? "checked" : ""} /> 显示页脚</label>
          <label class="chk-pill"><input type="checkbox" id="psFtrBorder" ${pg.footerBorder ? "checked" : ""} /> 页脚横线</label>
          <div style="display:inline-flex;align-items:center;gap:4px;">
            <span style="font-size:11px;color:var(--text-secondary);">页码格式</span>
            <select class="ctrl-select" id="psPageNumFmt" style="height:22px;width:104px;">
              <option value="arabic" ${(pg.pageNumFormat || "arabic") === "arabic" ? "selected" : ""}>1, 2, 3</option>
              <option value="roman" ${pg.pageNumFormat === "roman" || pg.pageNumFormat === "upperRoman" ? "selected" : ""}>I, II, III</option>
              <option value="lowerRoman" ${pg.pageNumFormat === "lowerRoman" ? "selected" : ""}>i, ii, iii</option>
              <option value="chinese" ${pg.pageNumFormat === "chinese" ? "selected" : ""}>一, 二, 三</option>
              <option value="dash" ${pg.pageNumFormat === "dash" ? "selected" : ""}>- 1 -, - 2 -</option>
            </select>
          </div>
          <div style="display:inline-flex;align-items:center;gap:4px;"><span style="font-size:11px;color:var(--text-secondary);">起始页码</span><input type="number" class="ctrl-input mono" id="psStartPg" value="${pg.pageNumberStart || 1}" min="1" max="999" style="width:54px;height:22px;" /></div>
        </div>
        <div class="ps-grid-3" style="margin-bottom:6px;">
          <div><label>页脚 · 左</label><input class="ctrl-input" id="psFL" value="${esc(pg.footerLeft)}" placeholder="左侧内容" /></div>
          <div><label>页脚 · 中</label><input class="ctrl-input" id="psFC" value="${esc(pg.footerCenter)}" placeholder="第 &P 页 / 共 &N 页" /></div>
          <div><label>页脚 · 右</label><input class="ctrl-input" id="psFR" value="${esc(pg.footerRight)}" placeholder="右侧内容" /></div>
        </div>
        <div class="ps-grid-3" id="psEvenFtrRow" style="margin-bottom:6px;${pg.differentOddEven ? "" : "display:none;"}">
          <div><label>偶页脚 · 左</label><input class="ctrl-input" id="psEFL" value="${esc(pg.evenFooterLeft || "")}" placeholder="偶数页左侧" /></div>
          <div><label>偶页脚 · 中</label><input class="ctrl-input" id="psEFC" value="${esc(pg.evenFooterCenter || "")}" placeholder="偶数页居中" /></div>
          <div><label>偶页脚 · 右</label><input class="ctrl-input" id="psEFR" value="${esc(pg.evenFooterRight || "")}" placeholder="偶数页右侧" /></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>页脚字号 (px)</label><input type="number" class="ctrl-input mono" id="psFSz" value="${pg.footerFontSize || 11}" min="9" max="18" /></div>
          <div><label>页脚颜色</label><input type="color" class="ctrl-input" id="psFCol" value="${esc(pg.footerColor || "#64748B")}" style="padding:2px;" /></div>
        </div>
      </div>

      <div class="ps-pane ${initialTab === "layout" ? "active" : ""}" data-ps-pane="layout">
        <div class="prop-row prop-row-2">
          <div><label>正文分栏</label><select class="ctrl-select" id="psCols">
            <option value="1" ${pg.columns !== 2 ? "selected" : ""}>单栏</option>
            <option value="2" ${pg.columns === 2 ? "selected" : ""}>两栏</option>
          </select></div>
          <div><label>页面边框</label><select class="ctrl-select" id="psPageBorder">
            <option value="0" ${!pg.showPageBorder ? "selected" : ""}>无边框</option>
            <option value="1" ${pg.showPageBorder ? "selected" : ""}>细实线边框</option>
          </select></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>纸张底色</label><div class="toolbar-inline"><input type="color" class="ctrl-input" id="psPageBg" value="${esc(pg.pageBg || "#FFFFFF")}" style="width:46px;padding:2px;" /><button type="button" class="btn btn-xs" id="btnPsClearBg">默认</button></div></div>
          <div><label>斜向水印</label><input class="ctrl-input" id="psWatermark" value="${esc(pg.watermarkText || "")}" placeholder="内部机密" /></div>
        </div>
      </div>`;

    const footHtml = `
      <button type="button" class="btn" id="mdlPsCancel">${t("act.cancel")}</button>
      <button type="button" class="btn btn-primary" id="mdlPsApply">${t("act.confirm")}</button>`;

    this.openModal(t("doc.pageSetup"), bodyHtml, footHtml, { wide: true });

    const $m = (id) => document.getElementById(id);
    let customBgTouched = Boolean(pg.pageBg);

    const refreshSummary = () => {
      const m = this._resolvePageMetrics({
        paper: $m("psPaper").value,
        orientation: $m("psOrient").value,
        customWidthMm: Number($m("psCustomW").value) || 210,
        customHeightMm: Number($m("psCustomH").value) || 297,
        marginTopMm: Number($m("psMT").value) || 18,
        marginBottomMm: Number($m("psMB").value) || 18,
        marginLeftMm: Number($m("psML").value) || 18,
        marginRightMm: Number($m("psMR").value) || 18,
      });
      const cw = Math.max(10, Math.round(m.wMm - m.mLeft - m.mRight));
      const ch = Math.max(10, Math.round(m.hMm - m.mTop - m.mBottom));
      const box = $m("psDimSummary");
      if (box) box.innerHTML = `<span>纸张：${m.wMm} × ${m.hMm} mm</span><span>版心：${cw} × ${ch} mm</span>`;
      const row = $m("psCustomSizeRow");
      if (row) row.style.display = $m("psPaper").value === "Custom" ? "" : "none";
    };
    refreshSummary();

    $m("psTabBar")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ps-tab]");
      if (!btn) return;
      const tab = btn.dataset.psTab;
      document.querySelectorAll("#psTabBar [data-ps-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll("[data-ps-pane]").forEach((p) => p.classList.toggle("active", p.dataset.psPane === tab));
    });
    ["psPaper", "psOrient", "psCustomW", "psCustomH", "psMT", "psMB", "psML", "psMR"].forEach((id) => {
      $m(id)?.addEventListener("input", refreshSummary);
      $m(id)?.addEventListener("change", refreshSummary);
    });
    document.querySelectorAll("[data-ps-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pre = DOC_MARGIN_PRESETS[btn.dataset.psPreset];
        if (!pre) return;
        $m("psMT").value = pre.top;
        $m("psMB").value = pre.bottom;
        $m("psML").value = pre.left;
        $m("psMR").value = pre.right;
        refreshSummary();
      });
    });
    $m("psDiffOddEven")?.addEventListener("change", (e) => {
      const show = e.target.checked;
      if ($m("psEvenHdrRow")) $m("psEvenHdrRow").style.display = show ? "" : "none";
      if ($m("psEvenFtrRow")) $m("psEvenFtrRow").style.display = show ? "" : "none";
    });
    $m("psPageBg")?.addEventListener("input", () => { customBgTouched = true; });
    $m("btnPsClearBg")?.addEventListener("click", () => { customBgTouched = false; $m("psPageBg").value = "#FFFFFF"; });
    $m("mdlPsCancel")?.addEventListener("click", () => this.closeModal?.());
    $m("mdlPsApply")?.addEventListener("click", () => {
      this._pushUndo();
      const target = this.config.page;
      target.paper = $m("psPaper").value;
      target.orientation = $m("psOrient").value;
      target.customWidthMm = Math.max(80, Math.min(600, Number($m("psCustomW").value) || 210));
      target.customHeightMm = Math.max(80, Math.min(600, Number($m("psCustomH").value) || 297));
      target.marginTopMm = Math.max(5, Math.min(60, Number($m("psMT").value) || 18));
      target.marginBottomMm = Math.max(5, Math.min(60, Number($m("psMB").value) || 18));
      target.marginLeftMm = Math.max(5, Math.min(60, Number($m("psML").value) || 18));
      target.marginRightMm = Math.max(5, Math.min(60, Number($m("psMR").value) || 18));
      target.headerDistanceMm = Math.max(4, Math.min(40, Number($m("psHDist").value) || 12));
      target.footerDistanceMm = Math.max(4, Math.min(40, Number($m("psFDist").value) || 12));
      target.showHeader = $m("psShowHdr").checked;
      target.headerBorder = $m("psHdrBorder").checked;
      target.differentFirstPage = $m("psDiffFirst").checked;
      target.differentOddEven = Boolean($m("psDiffOddEven")?.checked);
      target.headerLeft = $m("psHL").value;
      target.headerCenter = $m("psHC").value;
      target.headerRight = $m("psHR").value;
      target.evenHeaderLeft = $m("psEHL")?.value || "";
      target.evenHeaderCenter = $m("psEHC")?.value || "";
      target.evenHeaderRight = $m("psEHR")?.value || "";
      target.headerFontSize = Math.max(9, Math.min(18, Number($m("psHSz").value) || 11));
      target.headerColor = $m("psHCol").value || "#64748B";
      target.showFooter = $m("psShowFtr").checked;
      target.footerBorder = $m("psFtrBorder").checked;
      target.pageNumFormat = $m("psPageNumFmt")?.value || "arabic";
      target.pageNumberStart = Math.max(1, Number($m("psStartPg").value) || 1);
      target.footerLeft = $m("psFL").value;
      target.footerCenter = $m("psFC").value;
      target.footerRight = $m("psFR").value;
      target.evenFooterLeft = $m("psEFL")?.value || "";
      target.evenFooterCenter = $m("psEFC")?.value || "";
      target.evenFooterRight = $m("psEFR")?.value || "";
      target.footerFontSize = Math.max(9, Math.min(18, Number($m("psFSz").value) || 11));
      target.footerColor = $m("psFCol").value || "#64748B";
      target.columns = Number($m("psCols").value) === 2 ? 2 : 1;
      target.showPageBorder = $m("psPageBorder").value === "1";
      target.pageBg = customBgTouched ? $m("psPageBg").value : "";
      target.watermarkText = $m("psWatermark").value;
      this._syncPageLegacyStrings(target);
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
    });
  }

  _pushUndo(label = "编辑文档") {
    if (!this.config) return;
    this.undoStack.push({
      state: JSON.stringify(this.config),
      label: String(label || "编辑文档"),
      ts: new Date().toTimeString().slice(0, 8),
    });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(steps = 1) {
    if (this.locked) { showToast("当前文档已锁定，无法撤销", "warn"); return; }
    if (!this.undoStack.length) {
      showToast("没有可撤销的文档修改", "info");
      return;
    }
    clearTimeout(this._undoDebounce);
    this._undoDebounce = null;
    const n = Math.max(1, Math.min(Number(steps) || 1, this.undoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.undoStack.pop();
      const lbl = typeof item === "string" ? "编辑文档" : (item?.label || "编辑文档");
      this.redoStack.push({
        state: rawState ?? JSON.stringify(this.config),
        label: lbl,
        ts: new Date().toTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.config = JSON.parse(rawState);
    this.renderAll();
    showToast(n > 1 ? `已连续撤销 ${n} 步（剩余 ${this.undoStack.length} 步）` : `已撤销（剩余 ${this.undoStack.length} 步）`, "info");
  }

  redo(steps = 1) {
    if (this.locked) { showToast("当前文档已锁定，无法重做", "warn"); return; }
    if (!this.redoStack.length) {
      showToast("没有可重做的文档修改", "info");
      return;
    }
    clearTimeout(this._undoDebounce);
    this._undoDebounce = null;
    const n = Math.max(1, Math.min(Number(steps) || 1, this.redoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.redoStack.pop();
      const lbl = typeof item === "string" ? "重做文档" : (item?.label || "重做文档");
      this.undoStack.push({
        state: rawState ?? JSON.stringify(this.config),
        label: lbl,
        ts: new Date().toTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.config = JSON.parse(rawState);
    this.renderAll();
    showToast(n > 1 ? `已连续重做 ${n} 步（剩余 ${this.redoStack.length} 步）` : `已重做（剩余 ${this.redoStack.length} 步）`, "info");
  }

  get selectedBlock() {
    if (this.config?.mode === "template" && this.selectedInsertRef) {
      const arr = (this.config.templateInserts || {})[this.selectedInsertRef.anchor] || [];
      return arr.find((b) => b.id === this.selectedInsertRef.id) || null;
    }
    return (this.config?.blocks || []).find((b) => b.id === this.selectedBlockId) || null;
  }

  _scheduleTypingUndoSnapshot() {
    if (!this._undoDebounce) {
      this._pushUndo();
    }
    clearTimeout(this._undoDebounce);
    this._undoDebounce = setTimeout(() => { this._undoDebounce = null; }, 650);
  }

  _getSurface() {
    return document.querySelector("#docStageViewport .doc-word-surface");
  }

  _findFlowNode(node, surface) {
    if (!node || !surface) return null;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    while (cur && cur !== surface) {
      if (cur.parentElement === surface && cur.classList?.contains("doc-flow-node")) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  _saveSelection() {
    const surface = this._getSurface();
    const sel = window.getSelection();
    if (!surface || !sel || !sel.rangeCount) return;
    const rng = sel.getRangeAt(0);
    if (!surface.contains(rng.commonAncestorContainer)) return;
    this._savedRange = rng.cloneRange();
  }

  _restoreSelection() {
    const surface = this._getSurface();
    if (!surface || !this._savedRange) return null;
    try {
      if (!surface.contains(this._savedRange.startContainer) || !surface.contains(this._savedRange.endContainer)) {
        return null;
      }
      surface.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(this._savedRange);
      return this._savedRange;
    } catch {
      return null;
    }
  }

  _getActiveRangeInSurface() {
    const surface = this._getSurface();
    if (!surface) return null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const rng = sel.getRangeAt(0);
      if (surface.contains(rng.commonAncestorContainer)) return rng;
    }
    return this._restoreSelection();
  }

  /** 获取当前选区覆盖的全部文本流段落节点（支持单段与跨多段选区） */
  _getSelectedFlowNodes() {
    const surface = this._getSurface();
    if (!surface) return [];
    const rng = this._getActiveRangeInSurface();
    const nodes = [];
    if (rng) {
      const flowEls = [...surface.children].filter((el) => el.classList?.contains("doc-flow-node"));
      for (const el of flowEls) {
        try {
          if (rng.intersectsNode(el)) nodes.push(el);
        } catch {
          // 忽略脱离文档的瞬态节点
        }
      }
      if (!nodes.length) {
        const startFlow = this._findFlowNode(rng.startContainer, surface);
        if (startFlow) nodes.push(startFlow);
      }
    }
    if (!nodes.length && this.selectedBlockId) {
      const el = surface.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(this.selectedBlockId)}"]`);
      if (el) nodes.push(el);
    }
    return nodes;
  }

  _isCaretAtStartOf(flowNode, rng) {
    if (!flowNode || !rng || !rng.collapsed) return false;
    try {
      const probe = document.createRange();
      probe.setStart(flowNode, 0);
      probe.setEnd(rng.startContainer, rng.startOffset);
      return probe.toString().length === 0;
    } catch {
      return false;
    }
  }

  _isCaretAtEndOf(flowNode, rng) {
    if (!flowNode || !rng || !rng.collapsed) return false;
    try {
      const probe = document.createRange();
      probe.setStart(rng.endContainer, rng.endOffset);
      probe.setEnd(flowNode, flowNode.childNodes.length);
      return probe.toString().replace(/\u200B/g, "").length === 0;
    } catch {
      return false;
    }
  }

  /** 将光标放置到指定流节点的开头或末尾 */
  _placeCaretInFlowNode(flowNode, atEnd = false) {
    if (!flowNode) return;
    const surface = this._getSurface();
    surface?.focus({ preventScroll: true });
    const sel = window.getSelection();
    const rng = document.createRange();
    if (atEnd) {
      rng.selectNodeContents(flowNode);
      rng.collapse(false);
    } else {
      rng.setStart(flowNode, 0);
      rng.collapse(true);
    }
    sel?.removeAllRanges();
    sel?.addRange(rng);
    this._savedRange = rng.cloneRange();
  }

  /** 在当前光标位置安全插入文本（支持在段中精确插入表达式或纯文本） */
  _insertTextAtCursor(text) {
    if (!text) return false;
    const surface = this._getSurface();
    if (!surface) return false;
    let rng = this._getActiveRangeInSurface();
    if (!rng) {
      const firstFlow = surface.querySelector(".doc-flow-node");
      if (firstFlow) {
        this._placeCaretInFlowNode(firstFlow, true);
        rng = this._getActiveRangeInSurface();
      }
    }
    if (!rng) return false;
    this._pushUndo();
    document.execCommand("insertText", false, text);
    this._saveSelection();
    this._syncBlocksFromSurface(surface);
    return true;
  }

  _cloneWithRawExprs(el) {
    if (!el || !el.querySelector?.(".doc-expr-chip[data-raw-expr]")) return el;
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".doc-expr-chip[data-raw-expr]").forEach((chip) => {
      chip.replaceWith(document.createTextNode(chip.dataset.rawExpr || ""));
    });
    return clone;
  }

  _extractCleanText(el) {
    const src = this._cloneWithRawExprs(el);
    let txt = (src === el ? (src.innerText || "") : (src.textContent || "")).replace(/\r/g, "");
    if (txt === "\n") txt = "";
    else if (txt.endsWith("\n") && el.lastChild?.nodeName === "BR") txt = txt.slice(0, -1);
    return txt;
  }

  _extractCleanHtml(el, cleanText) {
    if (!cleanText) return "";
    const src = this._cloneWithRawExprs(el);
    const raw = (src.innerHTML || "").replace(/<br\s*\/?>$/i, "").trim();
    if (!raw) return "";
    // 仅当存在行内富文本格式标签或段内软换行 <br> 时保留 html，普通纯文本保持模型简洁
    if (INLINE_HTML_TAG_RE.test(raw) || /<br\s*\/?>/i.test(raw)) {
      return raw;
    }
    return "";
  }

  /** 将整页连续 contenteditable DOM 规范化并实时同步回 this.config.blocks（不重建 DOM、光标零抖动） */
  _syncBlocksFromSurface(surface = null) {
    const sf = surface || this._getSurface();
    if (!sf || !this.config) return;

    const oldMap = new Map((this.config.blocks || []).map((b) => [b.id, b]));
    const usedIds = new Set();
    const mkId = (pfx = "b_p") => `${pfx}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

    // 1. 规范化直接子节点：把裸文本节点、裸 <br> 或浏览器自动生成的 <div> 规整为 <p class="doc-flow-node">
    const rawChildren = [...sf.childNodes];
    for (const child of rawChildren) {
      if (child.nodeType === 3) {
        const val = child.nodeValue || "";
        if (!val.trim() && rawChildren.length > 1) {
          child.remove();
          continue;
        }
        const p = document.createElement("p");
        p.className = "doc-flow-node";
        p.dataset.flow = "1";
        p.dataset.blkId = mkId();
        sf.insertBefore(p, child);
        p.appendChild(child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      if (child.dataset?.atom === "1") continue;

      const tag = child.tagName;
      if (tag === "BR") {
        const p = document.createElement("p");
        p.className = "doc-flow-node";
        p.dataset.flow = "1";
        p.dataset.blkId = mkId();
        p.appendChild(document.createElement("br"));
        sf.replaceChild(p, child);
        continue;
      }

      let el = child;
      if (!["P", "H1", "H2", "H3", "H4", "BLOCKQUOTE"].includes(tag)) {
        const p = document.createElement("p");
        while (el.firstChild) p.appendChild(el.firstChild);
        if (el.getAttribute("style")) p.setAttribute("style", el.getAttribute("style"));
        sf.replaceChild(p, el);
        el = p;
      }
      el.classList.add("doc-flow-node");
      el.dataset.flow = "1";
      el.classList.toggle("is-h1", el.tagName === "H1");
      el.classList.toggle("is-h2", el.tagName === "H2");
      el.classList.toggle("is-h3", el.tagName === "H3");
      el.classList.toggle("is-h4", el.tagName === "H4");
      el.classList.toggle("is-callout", el.tagName === "BLOCKQUOTE");

      // Enter 拆段时浏览器可能复制上一段的 data-blk-id 与 data-ol-num，必须原地去重分配唯一 ID 并清除起始编号属性
      let bid = el.dataset.blkId || "";
      if (!bid || usedIds.has(bid)) {
        const clonedFrom = bid ? oldMap.get(bid) : null;
        bid = mkId(el.tagName.toLowerCase());
        el.dataset.blkId = bid;
        delete el.dataset.olNum;
        delete el.dataset.mlNum;
        if (clonedFrom && TEXT_FLOW_TYPES.has(clonedFrom.type)) {
          const copy = structuredClone(clonedFrom);
          copy.id = bid;
          delete copy.html;
          delete copy.olStart;
          delete copy.olReset;
          delete copy.bookmark;
          delete copy.comments;
          oldMap.set(bid, copy);
        }
      }
      usedIds.add(bid);
    }

    // 2. 若整页被 Ctrl+A + Backspace 删空，兜底补入唯一空正文段落并放回光标
    if (!sf.children.length) {
      const id = mkId();
      const p = document.createElement("p");
      p.className = "doc-flow-node";
      p.dataset.flow = "1";
      p.dataset.blkId = id;
      p.dataset.empty = "1";
      p.style.cssText = this._textBlockStyleCss({ type: "paragraph", align: "left" });
      p.innerHTML = "<br>";
      sf.appendChild(p);
      this._placeCaretInFlowNode(p, false);
    }

    // 3. 反向重建有序 blocks 数组
    const newBlocks = [];
    for (const el of sf.children) {
      const bid = el.dataset.blkId;
      if (el.dataset.atom === "1") {
        const atomBlk = oldMap.get(bid);
        if (atomBlk) newBlocks.push(atomBlk);
        continue;
      }
      const base = oldMap.get(bid) || { id: bid || mkId(), type: "paragraph", align: "left", text: "" };
      base.id = el.dataset.blkId || base.id;
      if (el.tagName === "H1") { base.type = "heading"; base.level = 1; }
      else if (el.tagName === "H2") { base.type = "heading"; base.level = 2; }
      else if (el.tagName === "H3") { base.type = "heading"; base.level = 3; }
      else if (el.tagName === "H4") { base.type = "heading"; base.level = 4; }
      else if (el.tagName === "BLOCKQUOTE") { base.type = "callout"; delete base.level; }
      else { base.type = "paragraph"; delete base.level; }

      const txt = this._extractCleanText(el);
      const richHtml = this._extractCleanHtml(el, txt);
      base.text = txt;
      if (richHtml) base.html = richHtml;
      else delete base.html;
      if (el.dataset.list) base.listType = el.dataset.list;
      else {
        delete base.listType;
        delete base.olStart;
        delete base.olReset;
      }

      el.dataset.empty = txt ? "" : "1";
      newBlocks.push(base);
    }

    this.config.blocks = newBlocks;
    // 若当前已有非文本原子对象处于显式选中态，不让正文中残留的旧光标覆盖 selectedBlockId
    const hasSelAtomDom = Boolean(sf.querySelector(".doc-atom-block.selected[data-blk-id]"));
    const curSelNow = window.getSelection();
    if (!hasSelAtomDom && curSelNow && curSelNow.rangeCount && sf.contains(curSelNow.anchorNode)) {
      const caretFlow = this._findFlowNode(curSelNow.anchorNode, sf);
      if (caretFlow?.dataset?.blkId) this.selectedBlockId = caretFlow.dataset.blkId;
    }
    if (!this.config.blocks.some((b) => b.id === this.selectedBlockId)) {
      const firstFlowBlk = (this.config.blocks || []).find((b) => TEXT_FLOW_TYPES.has(b.type));
    this.selectedBlockId = firstFlowBlk ? firstFlowBlk.id : null;
    }

    // 实时重算整页所有有序列表 (1. 2. 3.) 与多级编号 (1.1 / 1.2) 的 DOM 序号，确保回车拆段/删段即时顺移累加
    this._refreshMultilevelNumbers(sf);

    // 实时同步右侧文本输入框（仅当焦点不在右侧输入框内，避免打断右侧输入）
    const propTxt = document.getElementById("dpText");
    if (propTxt && document.activeElement !== propTxt && this.selectedBlock) {
      propTxt.value = this.selectedBlock.text || "";
    }
    this._schedulePaginationReflow();
    this._scheduleMetaRefresh();
  }

  /** 长文档打字提速：将状态栏字数统计、大纲页码与批注面板合并防抖刷新（180ms） */
  _scheduleMetaRefresh() {
    clearTimeout(this._metaRefreshTimer);
    this._metaRefreshTimer = setTimeout(() => {
      this._updateStatusBar();
      this._renderOutline();
    }, 180);
  }

  _getActiveStyleObj() {
    if (!this.config) return null;
    const blk = this.selectedBlock;
    if (blk?.type === "table" && blk.staticGrid) {
      const sel = this._getStblNormSel(blk.id, blk.staticGrid);
      return blk.staticGrid.cells?.[`${sel.r1},${sel.c1}`]?.style || {};
    }
    return blk;
  }

  /** 解析静态表格内当前或最近缓存的单格文本选区 { td, range, sr, sc } */
  _getActiveStblCellTextRange(bid) {
    if (!bid) return null;
    const isValidInTd = (td, rng) => {
      if (!td || !rng || !td.isConnected || td.dataset.stblId !== bid) return false;
      try {
        return td.contains(rng.startContainer) && td.contains(rng.endContainer);
      } catch {
        return false;
      }
    };
    const winSel = window.getSelection();
    if (winSel && winSel.rangeCount > 0) {
      const rng = winSel.getRangeAt(0);
      const startEl = rng.startContainer.nodeType === 1 ? rng.startContainer : rng.startContainer.parentElement;
      const td = startEl?.closest?.(`td[data-stbl-id="${CSS.escape(bid)}"]`);
      if (isValidInTd(td, rng)) {
        return { td, range: rng.cloneRange(), sr: Number(td.dataset.sr), sc: Number(td.dataset.sc), isLive: true };
      }
    }
    const saved = this._savedStblRange;
    if (saved && saved.bid === bid && isValidInTd(saved.td, saved.range)) {
      return { td: saved.td, range: saved.range.cloneRange(), sr: saved.sr, sc: saved.sc, isLive: false };
    }
    return null;
  }

  /** 将行内文字样式或清除格式精准应用到单个表格单元格内被选中的局部文字（不影响同格其他文字及其他单元格，不依赖焦点、不中断拾色器） */
  _applyInlinePatchToCellRange(td, range, patch, blk) {
    if (!td || !range || !blk?.staticGrid) return false;
    const bid = blk.id;
    const sr = Number(td.dataset.sr);
    const sc = Number(td.dataset.sc);
    const g = blk.staticGrid;

    // 防止选区边界包含表头列宽条/行列选热区
    const hasUiHandle = (node) =>
      node?.nodeType === 1 &&
      (node.classList?.contains("doc-stbl-row-sel") ||
        node.classList?.contains("doc-stbl-col-sel") ||
        node.classList?.contains("doc-stbl-col-resizer"));

    const keepVisualSelection = (nextRng) => {
      this._savedStblRange = { bid, sr, sc, td, range: nextRng.cloneRange() };
      this._savedRange = nextRng.cloneRange();
      // 仅当焦点未落在 <input>/<select> 等外部控件上时同步 DOM Selection，避免拖动色盘或下拉框时被抢焦关闭
      const actTag = document.activeElement?.tagName || "";
      if (!["INPUT", "SELECT", "TEXTAREA"].includes(actTag)) {
        const winSel = window.getSelection();
        try {
          winSel?.removeAllRanges();
          winSel?.addRange(nextRng);
        } catch { /* ignore */ }
      }
    };

    const syncCellModel = () => {
      const parsed = this._extractStblTdContent(td);
      const k = `${sr},${sc}`;
      const prev = g.cells[k] || { style: { border: true } };
      const nextCell = { ...prev, display: parsed.text, value: parsed.text };
      if (parsed.html) nextCell.html = parsed.html;
      else delete nextCell.html;
      g.cells[k] = nextCell;
      if (sr === 0) {
        blk.columns = Array.from({ length: g.cols || 1 }, (_, ci) => g.cells[`0,${ci}`]?.display || "");
      }
    };

    // 1. 清除局部选中文字格式：仅剥离选中片段的行内格式标签，保留换行与同格其他文字样式
    if (patch.__clearFmt) {
      if (range.collapsed) return false;
      this._pushUndo();
      const frag = range.extractContents();
      const holder = document.createElement("div");
      holder.appendChild(frag);
      holder.querySelectorAll(".doc-stbl-row-sel, .doc-stbl-col-sel, .doc-stbl-col-resizer, .doc-stbl-row-resizer").forEach((n) => n.remove());
      const plain = htmlToPlainText(sanitizeInlineRichNode(holder));
      const lines = plain.split("\n");
      const outFrag = document.createDocumentFragment();
      let firstInserted = null;
      let lastInserted = null;
      lines.forEach((ln, idx) => {
        if (idx > 0) {
          const br = document.createElement("br");
          outFrag.appendChild(br);
          if (!firstInserted) firstInserted = br;
          lastInserted = br;
        }
        if (ln) {
          const tn = document.createTextNode(ln);
          outFrag.appendChild(tn);
          if (!firstInserted) firstInserted = tn;
          lastInserted = tn;
        }
      });
      if (!firstInserted) {
        const tn = document.createTextNode("");
        outFrag.appendChild(tn);
        firstInserted = lastInserted = tn;
      }
      range.insertNode(outFrag);
      const nextRng = document.createRange();
      nextRng.setStartBefore(firstInserted);
      nextRng.setEndAfter(lastInserted);
      keepVisualSelection(nextRng);
      syncCellModel();
      this.syncToolbarUI();
      return true;
    }

    // 2. 上标 / 下标切换（支持再次点击取消，或直接上/下标互切）
    if ("sup" in patch || "sub" in patch) {
      const targetTag = "sup" in patch ? "SUP" : "SUB";
      const oppTag = targetTag === "SUP" ? "SUB" : "SUP";
      const refNode = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const curSupSub = refNode?.closest?.("sup, sub");
      if (curSupSub && td.contains(curSupSub) && (range.collapsed || range.toString() === curSupSub.textContent)) {
        this._pushUndo();
        if (curSupSub.tagName === targetTag) {
          // 再次点击同种上下标：解包还原
          const parent = curSupSub.parentNode;
          const first = curSupSub.firstChild;
          const last = curSupSub.lastChild;
          while (curSupSub.firstChild) parent.insertBefore(curSupSub.firstChild, curSupSub);
          curSupSub.remove();
          if (first && last) {
            const nextRng = document.createRange();
            nextRng.setStartBefore(first);
            nextRng.setEndAfter(last);
            keepVisualSelection(nextRng);
          }
        } else {
          // 上标 ↔ 下标切换
          const rep = document.createElement(targetTag.toLowerCase());
          while (curSupSub.firstChild) rep.appendChild(curSupSub.firstChild);
          curSupSub.replaceWith(rep);
          const nextRng = document.createRange();
          nextRng.selectNodeContents(rep);
          keepVisualSelection(nextRng);
        }
        syncCellModel();
        this.syncToolbarUI();
        return true;
      }
      if (range.collapsed) {
        // 光标折叠态下回退浏览器原生命令，便于后续直接输入上下标字符
        this._pushUndo();
        if (document.activeElement !== td) td.focus({ preventScroll: true });
        document.execCommand(targetTag === "SUP" ? "superscript" : "subscript", false, null);
        syncCellModel();
        this.syncToolbarUI();
        return true;
      }
      this._pushUndo();
      const frag = range.extractContents();
      frag.querySelectorAll?.(`${targetTag.toLowerCase()}, ${oppTag.toLowerCase()}`).forEach((el) => {
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.remove();
      });
      const wrap = document.createElement(targetTag.toLowerCase());
      wrap.appendChild(frag);
      range.insertNode(wrap);
      const nextRng = document.createRange();
      nextRng.selectNodeContents(wrap);
      keepVisualSelection(nextRng);
      syncCellModel();
      this.syncToolbarUI();
      return true;
    }

    if (range.collapsed) return false;

    // 3. 通用行内文字样式（字体 / 字号 / 粗斜下删 / 字色 / 高亮 / 字距 / 大小写 / 阴影）
    const applyStyleProps = (el) => {
      if ("color" in patch) el.style.color = patch.color || "";
      if ("bg" in patch) el.style.backgroundColor = patch.bg || "";
      if ("fontFamily" in patch) el.style.fontFamily = patch.fontFamily || "";
      if ("fontSize" in patch) el.style.fontSize = patch.fontSize ? `${Number(patch.fontSize)}px` : "";
      if ("bold" in patch) el.style.fontWeight = patch.bold ? "700" : "400";
      if ("italic" in patch) el.style.fontStyle = patch.italic ? "italic" : "normal";
      if ("underline" in patch || "strike" in patch || "underlineStyle" in patch || "doubleStrike" in patch) {
        const curDeco = String(el.style.textDecorationLine || el.style.textDecoration || getComputedStyle(el).textDecorationLine || "").toLowerCase();
        let hasU = curDeco.includes("underline");
        let hasS = curDeco.includes("line-through");
        if ("underline" in patch) hasU = Boolean(patch.underline);
        if ("underlineStyle" in patch) {
          hasU = Boolean(patch.underlineStyle && patch.underlineStyle !== "none");
          el.style.textDecorationStyle = ["double", "wavy", "dotted", "dashed"].includes(patch.underlineStyle) ? patch.underlineStyle : "";
        }
        if ("strike" in patch) hasS = Boolean(patch.strike);
        if ("doubleStrike" in patch) {
          hasS = Boolean(patch.doubleStrike);
          if (patch.doubleStrike) el.style.textDecorationStyle = "double";
        }
        const decos = [];
        if (hasU) decos.push("underline");
        if (hasS) decos.push("line-through");
        el.style.textDecoration = decos.length ? decos.join(" ") : "none";
      }
      if ("letterSpacing" in patch) el.style.letterSpacing = Number(patch.letterSpacing || 0) ? `${Number(patch.letterSpacing)}px` : "";
      if ("textTransform" in patch) {
        if (patch.textTransform === "small-caps") {
          el.style.fontVariant = "small-caps";
          el.style.textTransform = "";
        } else {
          el.style.fontVariant = "";
          el.style.textTransform = patch.textTransform || "";
        }
      }
      if ("textShadow" in patch) el.style.textShadow = patch.textShadow ? "1px 1px 2px rgba(15,23,42,0.32)" : "none";
    };

    const stripConflictingDescendantStyles = (root) => {
      const spans = root.querySelectorAll ? [...root.querySelectorAll("span, font, b, strong, i, em, u, s, strike, del")] : [];
      spans.forEach((child) => {
        if (hasUiHandle(child)) return;
        if ("color" in patch) { child.style.color = ""; child.removeAttribute?.("color"); }
        if ("bg" in patch) child.style.backgroundColor = "";
        if ("fontFamily" in patch) { child.style.fontFamily = ""; child.removeAttribute?.("face"); }
        if ("fontSize" in patch) child.style.fontSize = "";
        if ("bold" in patch) {
          child.style.fontWeight = "";
          if (child.tagName === "B" || child.tagName === "STRONG") {
            while (child.firstChild) child.parentNode.insertBefore(child.firstChild, child);
            child.remove();
            return;
          }
        }
        if ("italic" in patch) {
          child.style.fontStyle = "";
          if (child.tagName === "I" || child.tagName === "EM") {
            while (child.firstChild) child.parentNode.insertBefore(child.firstChild, child);
            child.remove();
            return;
          }
        }
        if ("underline" in patch || "underlineStyle" in patch) {
          if (child.tagName === "U") {
            while (child.firstChild) child.parentNode.insertBefore(child.firstChild, child);
            child.remove();
            return;
          }
          child.style.textDecoration = "";
        }
        if ("strike" in patch || "doubleStrike" in patch) {
          if (["S", "STRIKE", "DEL"].includes(child.tagName)) {
            while (child.firstChild) child.parentNode.insertBefore(child.firstChild, child);
            child.remove();
            return;
          }
          child.style.textDecoration = "";
        }
        if ("letterSpacing" in patch) child.style.letterSpacing = "";
      });
    };

    // 检查选区是否正好覆盖单个已有行内 <span>（拖色盘连续变色 / 连续叠加多个格式时原地更新，避免层层嵌套）
    const selTxt = range.toString();
    let reuseSpan = null;
    const ancEl = range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (ancEl && ancEl !== td && td.contains(ancEl) && ancEl.tagName === "SPAN" && !hasUiHandle(ancEl) && ancEl.textContent === selTxt) {
      reuseSpan = ancEl;
    }

    this._scheduleTypingUndoSnapshot();
    if (reuseSpan) {
      stripConflictingDescendantStyles(reuseSpan);
      applyStyleProps(reuseSpan);
      const nextRng = document.createRange();
      nextRng.selectNodeContents(reuseSpan);
      keepVisualSelection(nextRng);
    } else {
      const frag = range.extractContents();
      // 剔除意外带入的热区节点
      frag.querySelectorAll?.(".doc-stbl-row-sel, .doc-stbl-col-sel, .doc-stbl-col-resizer, .doc-stbl-row-resizer").forEach((n) => n.remove());
      stripConflictingDescendantStyles(frag);
      const span = document.createElement("span");
      applyStyleProps(span);
      span.appendChild(frag);
      range.insertNode(span);
      const nextRng = document.createRange();
      nextRng.selectNodeContents(span);
      keepVisualSelection(nextRng);
    }

    syncCellModel();
    this.syncToolbarUI();
    return true;
  }

  /** 对当前选区（支持表格全表/多行/多列/矩形区域/单格局部文字、段落局部词句或跨多段）应用 Word 级格式 */
  _applyStyleToSelected(patch) {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法修改格式", "warn"); return; }

    // 0. 静态表格选区（全表 / 若干行 / 若干列 / 矩形单元格区域 / 单格局部文字）：
    //    单格内选中了局部文字时仅作用于所选文字，不影响同格其他文字及其他单元格；多格/整行/整列/全表则批量作用于全部选中单元格
    const curBlk = this.selectedBlock;
    if (curBlk?.type === "table" && curBlk.staticGrid) {
      const g = curBlk.staticGrid;
      const hasStblTarget =
        (this._stblSel && this._stblSel.bid === curBlk.id) ||
        (this._activeStblCell && this._activeStblCell.bid === curBlk.id) ||
        Boolean(document.getElementById("docStageViewport")?.querySelector(`.doc-atom-block.selected[data-blk-id="${CSS.escape(curBlk.id)}"]`));
      if (hasStblTarget) {
        const sel = this._stblSel?.bid === curBlk.id
          ? this._getStblNormSel(curBlk.id, g)
          : (this._activeStblCell?.bid === curBlk.id
              ? this._getStblNormSel(curBlk.id, g)
              : { r1: 0, c1: 0, r2: Math.max(0, g.rows - 1), c2: Math.max(0, g.cols - 1), mode: "table" });
        const isMultiCell = sel.mode !== "cell" || sel.r1 !== sel.r2 || sel.c1 !== sel.c2;

        // 单格内显式选中了文字（实时选区或刚被拾色器/下拉框移走焦点前的缓存选区），或点击上标/下标：仅作用于该选中文字
        const cellRangeHit = !isMultiCell ? this._getActiveStblCellTextRange(curBlk.id) : null;
        const hasExpandedCellText = Boolean(cellRangeHit && !cellRangeHit.range.collapsed && cellRangeHit.range.toString().length > 0);
        const isSupSub = "sup" in patch || "sub" in patch;
        const inlineKeys = [
          "bold", "italic", "underline", "underlineStyle", "strike", "doubleStrike",
          "color", "bg", "fontFamily", "fontSize", "sup", "sub",
          "letterSpacing", "textTransform", "textShadow", "__clearFmt",
        ];
        const patchKeys = Object.keys(patch);
        const isPureInlineOrClear = patchKeys.length > 0 && patchKeys.every((k) => inlineKeys.includes(k));
        if (cellRangeHit && isPureInlineOrClear && (hasExpandedCellText || isSupSub)) {
          if (this._applyInlinePatchToCellRange(cellRangeHit.td, cellRangeHit.range, patch, curBlk)) {
            return;
          }
        }

        // 批量作用于选区内全部单元格及其内部全部文字（全表 / 多行 / 多列 / 矩形区域 / 整格）
        this._pushUndo();
        const fontResetKeys = ["bold", "italic", "underline", "underlineStyle", "strike", "doubleStrike", "color", "fontFamily", "fontSize", "textTransform", "textShadow", "letterSpacing"];
        const touchesTextStyle = Boolean(patch.__clearFmt) || patchKeys.some((k) => fontResetKeys.includes(k));

        for (let r = sel.r1; r <= sel.r2; r++) {
          for (let c = sel.c1; c <= sel.c2; c++) {
            const k = `${r},${c}`;
            const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
            let st = patch.__clearFmt ? { border: true } : { ...(prev.style || { border: true }) };
            if (!patch.__clearFmt) {
              if ("bold" in patch) st.bold = patch.bold === "toggle" ? !Boolean(st.bold) : Boolean(patch.bold);
              if ("italic" in patch) st.italic = patch.italic === "toggle" ? !Boolean(st.italic) : Boolean(patch.italic);
              if ("underline" in patch) st.underline = patch.underline === "toggle" ? !Boolean(st.underline) : Boolean(patch.underline);
              if ("underlineStyle" in patch) {
                st.underlineStyle = patch.underlineStyle;
                st.underline = Boolean(patch.underlineStyle && patch.underlineStyle !== "none");
              }
              if ("strike" in patch) st.strike = patch.strike === "toggle" ? !Boolean(st.strike) : Boolean(patch.strike);
              if ("doubleStrike" in patch) st.doubleStrike = Boolean(patch.doubleStrike);
              if ("color" in patch) st.color = patch.color || "";
              if ("fontFamily" in patch) st.fontFamily = patch.fontFamily || "";
              if ("fontSize" in patch) st.fontSize = patch.fontSize ? Number(patch.fontSize) : "";
              if ("textTransform" in patch) st.textTransform = patch.textTransform || "";
              if ("textShadow" in patch) st.textShadow = Boolean(patch.textShadow);
              if ("letterSpacing" in patch) st.letterSpacing = Number(patch.letterSpacing || 0);
              if ("bg" in patch) st.bg = patch.bg || "";
              if ("paraBg" in patch) st.bg = patch.paraBg || "";
              if ("align" in patch) st.align = patch.align || "";
              if ("valign" in patch) st.valign = patch.valign || "";
              if ("lineHeight" in patch) st.lineHeight = patch.lineHeight || "";
              if ("indent" in patch) st.indent = Math.max(0, Math.min(6, Number(patch.indent || 0)));
              if (typeof patch.indentDelta === "number") {
                st.indent = Math.max(0, Math.min(6, Number(st.indent || 0) + patch.indentDelta));
              }
              if ("paraBorderColor" in patch) st.borderColor = patch.paraBorderColor || "";
              if ("borderColor" in patch) st.borderColor = patch.borderColor || "";
              if ("paraBorder" in patch) {
                const pb = patch.paraBorder || "";
                const bCol = patch.paraBorderColor || st.borderColor || "#334155";
                st.borderColor = bCol;
                delete st.borderTop; delete st.borderBottom; delete st.borderLeft; delete st.borderRight;
                if (pb === "box") {
                  st.borderTop = "solid"; st.borderBottom = "solid"; st.borderLeft = "solid"; st.borderRight = "solid";
                } else if (pb === "bottom") {
                  st.borderBottom = "thick";
                } else if (pb === "left") {
                  st.borderLeft = "thick";
                } else if (pb === "top_bottom") {
                  st.borderTop = "solid"; st.borderBottom = "solid";
                } else if (pb === "none") {
                  st.borderTop = "none"; st.borderBottom = "none"; st.borderLeft = "none"; st.borderRight = "none";
                }
              }
              if ("borderTop" in patch) st.borderTop = patch.borderTop;
              if ("borderBottom" in patch) st.borderBottom = patch.borderBottom;
              if ("borderLeft" in patch) st.borderLeft = patch.borderLeft;
              if ("borderRight" in patch) st.borderRight = patch.borderRight;
            }
            const nextCell = { ...prev, style: st };
            // 清除旧粘贴残留的内联样式壳；但若单元格内含 <sup>/<sub> 上下标标签且非清除格式，则仅剥离冲突 span 保留上下标
            if (touchesTextStyle) {
              if (!patch.__clearFmt && nextCell.html && /<(sup|sub)\b/i.test(nextCell.html)) {
                nextCell.html = String(nextCell.html).replace(/<\/?span\b[^>]*>/gi, "");
              } else {
                delete nextCell.html;
              }
            }
            g.cells[k] = nextCell;
          }
        }
        // 保留当前多格/行列/全表选区高亮，支持连续多次调整字体、背景、对齐与边框
        if (isMultiCell || sel.mode === "table") {
          this._stblSel = { bid: curBlk.id, r1: sel.r1, c1: sel.c1, r2: sel.r2, c2: sel.c2, mode: sel.mode };
        }
        this.renderStage();
        this.syncToolbarUI();
        this.renderProps();
        return;
      }
    }

    const surface = this._getSurface();
    const rng = this._getActiveRangeInSurface();
    const hasExpandedTextSel = Boolean(surface && rng && !rng.collapsed);

    // 1. 清除格式快捷指令（Word 标准：选中局部文字时仅清除所选文字行内格式，不破坏整段对齐/标题/缩进）
    if (patch.__clearFmt) {
      this._pushUndo();
      if (hasExpandedTextSel) {
        document.execCommand("removeFormat", false, null);
        if (!document.execCommand("hiliteColor", false, "transparent")) {
          document.execCommand("backColor", false, "transparent");
        }
        this._saveSelection();
        this._syncBlocksFromSurface(surface);
        this.syncToolbarUI();
        this.renderProps();
        return;
      }
      const nodes = this._getSelectedFlowNodes();
      let needRerender = false;
      nodes.forEach((el) => {
        const blk = this.config.blocks.find((b) => b.id === el.dataset.blkId);
        if (!blk) return;
        if (blk.type === "callout" || blk.type === "heading") {
          blk.type = "paragraph";
          delete blk.level;
          needRerender = true;
        }
        Object.assign(blk, { bold: false, italic: false, underline: false, strike: false, color: "", bg: "", fontFamily: "", fontSize: "", listType: "", indent: 0, firstLineIndent: 0, hangingIndent: 0, letterSpacing: 0, spaceBefore: "", spaceAfter: "" });
        delete blk.html;
        el.innerHTML = blk.text ? esc(blk.text).replace(/\n/g, "<br>") : "<br>";
        el.dataset.list = "";
        el.classList.remove("is-callout");
        el.style.cssText = this._textBlockStyleCss(blk);
      });
      if (needRerender) {
        this.renderStage();
        const curEl = this.selectedBlockId ? this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(this.selectedBlockId)}"]`) : null;
        if (curEl) this._placeCaretInFlowNode(curEl, true);
      } else {
        this._syncBlocksFromSurface(surface);
      }
      this.syncToolbarUI();
      this.renderProps();
      return;
    }

    // 2. 纯行内字符级格式 + 存在非折叠选区（段内局部选字或跨多段选字）：直接原地 execCommand，零重绘！
    const inlineKeys = ["bold", "italic", "underline", "strike", "color", "bg", "fontFamily", "fontSize", "sup", "sub"];
    const patchKeys = Object.keys(patch);
    const isPureInline = patchKeys.length > 0 && patchKeys.every((k) => inlineKeys.includes(k));
    if (isPureInline && (hasExpandedTextSel || "sup" in patch || "sub" in patch)) {
      this._pushUndo();
      if ("bold" in patch) document.execCommand("bold", false, null);
      if ("italic" in patch) document.execCommand("italic", false, null);
      if ("underline" in patch) document.execCommand("underline", false, null);
      if ("strike" in patch) document.execCommand("strikeThrough", false, null);
      if ("sup" in patch) document.execCommand("superscript", false, null);
      if ("sub" in patch) document.execCommand("subscript", false, null);
      if ("color" in patch) document.execCommand("foreColor", false, patch.color || "inherit");
      if ("bg" in patch) {
        const bgCol = patch.bg || "transparent";
        if (!document.execCommand("hiliteColor", false, bgCol)) {
          document.execCommand("backColor", false, bgCol);
        }
      }
      if ("fontFamily" in patch) {
        document.execCommand("fontName", false, patch.fontFamily || "inherit");
      }
      if ("fontSize" in patch && patch.fontSize) {
        document.execCommand("fontSize", false, "7");
        const sz = Number(patch.fontSize) || 13.5;
        surface.querySelectorAll('font[size="7"]').forEach((fEl) => {
          const sp = document.createElement("span");
          sp.style.fontSize = `${sz}px`;
          while (fEl.firstChild) sp.appendChild(fEl.firstChild);
          fEl.replaceWith(sp);
        });
      }
      this._saveSelection();
      this._syncBlocksFromSurface(surface);
      this.syncToolbarUI();
      return;
    }

    // 3. 段落级格式 / 跨多段批量操作 / 折叠光标所在段落操作
    const flowNodes = this._getSelectedFlowNodes();
    if (flowNodes.length) {
      this._pushUndo();
      const structuralChange = "type" in patch || "level" in patch || "text" in patch;
      flowNodes.forEach((el) => {
        const blk = this.config.blocks.find((b) => b.id === el.dataset.blkId);
        if (!blk) return;
        const pCopy = { ...patch };
        if (typeof pCopy.indentDelta === "number") {
          const maxIndent = blk.listType ? 5 : 6;
          pCopy.indent = Math.max(0, Math.min(maxIndent, Number(blk.indent || 0) + pCopy.indentDelta));
          delete pCopy.indentDelta;
          if (blk.listType === "ol") {
            delete blk.olStart;
            delete blk.olReset;
          }
        }
        for (const tf of ["bold", "italic", "underline", "strike"]) {
          if (pCopy[tf] === "toggle") pCopy[tf] = !Boolean(blk[tf]);
        }
        Object.assign(blk, pCopy);
        if ("text" in pCopy) delete blk.html;
        if (!structuralChange) {
          el.dataset.list = blk.listType || "";
          el.style.cssText = this._textBlockStyleCss(blk);
        }
      });

      if (structuralChange) {
        const keepId = this.selectedBlockId || flowNodes[0].dataset.blkId;
        this.renderStage();
        const nextEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(keepId)}"]`);
        if (nextEl) this._placeCaretInFlowNode(nextEl, true);
      } else {
        this._syncBlocksFromSurface(surface);
      }
      this.syncToolbarUI();
      this.renderProps();
      return;
    }

    // 4. 选中了非文本原子块（如 chart / report / kpi 等）时的通用回退
    const blk = this.selectedBlock;
    if (!blk) return;
    this._pushUndo();
    Object.assign(blk, patch);
    this.renderStage();
    this.syncToolbarUI();
    this.renderProps();
  }

  _hideContextMenu() {
    const m = document.getElementById("docContextMenu");
    if (m) m.classList.remove("open");
  }

  /** 弹出 Word/WPS 风格文档表格专属右键菜单（支持单元格区域/单行多行/单列多列/整表上下文操作） */
  _showStaticTableContextMenu(x, y, bid, contextKind = null) {
    const menu = document.getElementById("docContextMenu");
    const blk = this.config?.blocks?.find((b) => b.id === bid);
    if (!menu || !blk?.staticGrid) return;
    this._hideStblTablePopup?.();
    const g = blk.staticGrid;
    const sel = this._getStblNormSel(bid, g);
    const rCnt = sel.r2 - sel.r1 + 1;
    const cCnt = sel.c2 - sel.c1 + 1;
    const isMultiCell = rCnt > 1 || cCnt > 1;
    const hasMergeInSel = (g.merges || []).some((m) => !(m.r2 < sel.r1 || m.r1 > sel.r2 || m.c2 < sel.c1 || m.c1 > sel.c2));
    const inferredKind = this._inferStblSelMode(g, sel.r1, sel.c1, sel.r2, sel.c2, sel.mode);
    const kind = contextKind || inferredKind;
    menu.dataset.stblCtxKind = kind;

    const scopeLbl =
      kind === "table"
        ? "整表"
        : kind === "row"
        ? `${rCnt}行`
        : kind === "col"
        ? `${cCnt}列`
        : isMultiCell
        ? `${rCnt}×${cCnt}`
        : `R${sel.r1 + 1}C${sel.c1 + 1}`;

    const item = (act, label, kbd = "", disabled = false, danger = false, extra = "") =>
      `<button type="button" class="ctx-item ${danger ? "danger" : ""}" data-stbl-ctx="${act}"${extra ? ` data-stbl-extra="${esc(extra)}"` : ""}${disabled ? " disabled" : ""}><span>${label}</span>${kbd ? `<span class="ctx-kbd">${kbd}</span>` : ""}</button>`;
    const sub = (label, childrenHtml) =>
      `<div class="ctx-sub"><div class="ctx-item ctx-sub-trigger"><span>${label}</span><span class="ctx-arrow">▸</span></div><div class="ctx-submenu">${childrenHtml}</div></div>`;
    const sep = `<div class="ctx-sep"></div>`;

    const alignSubHtml = [
      item("align9", "↖ 靠上左对齐", "", false, false, "left|top"),
      item("align9", "↑ 靠上居中", "", false, false, "center|top"),
      item("align9", "↗ 靠上右对齐", "", false, false, "right|top"),
      sep,
      item("align9", "← 水平左·垂直居中", "", false, false, "left|middle"),
      item("align9", "┼ 水平垂直居中", "", false, false, "center|middle"),
      item("align9", "→ 水平右·垂直居中", "", false, false, "right|middle"),
      sep,
      item("align9", "↙ 靠下左对齐", "", false, false, "left|bottom"),
      item("align9", "↓ 靠下居中", "", false, false, "center|bottom"),
      item("align9", "↘ 靠下右对齐", "", false, false, "right|bottom"),
    ].join("");

    const fmtSubHtml = [
      item("bold", "加粗 / 取消加粗"),
      item("italic", "斜体 / 取消斜体"),
      sep,
      item("fgColor", "默认文字色", "", false, false, ""),
      item("fgColor", "深蓝文字", "", false, false, "#1D4ED8"),
      item("fgColor", "红色文字", "", false, false, "#DC2626"),
      item("fgColor", "绿色文字", "", false, false, "#059669"),
      item("fgColor", "橙色文字", "", false, false, "#D97706"),
      item("fgColor", "灰色文字", "", false, false, "#64748B"),
      sep,
      item("shade", "无底纹", "", false, false, ""),
      item("shade", "淡蓝底纹", "", false, false, "#EFF6FF"),
      item("shade", "浅灰底纹", "", false, false, "#F1F5F9"),
      item("shade", "淡黄底纹", "", false, false, "#FEF9C3"),
      item("shade", "淡绿底纹", "", false, false, "#ECFDF5"),
      item("shade", "淡红底纹", "", false, false, "#FEF2F2"),
      sep,
      item("setBorder", "选区全框线", "", false, false, "all"),
      item("setBorder", "选区外框线", "", false, false, "outer"),
      item("setBorder", "选区粗外框", "", false, false, "thickOuter"),
      item("setBorder", "选区下框线", "", false, false, "bottom"),
      item("setBorder", "选区无框线", "", false, false, "none"),
      sep,
      item("clearFmt", "清除选区格式"),
    ].join("");

    const insertSubHtml = [
      item("addColLeft", kind === "col" ? `← 在左侧插入 ${cCnt} 列` : "← 在左侧插入列"),
      item("addColRight", kind === "col" ? `→ 在右侧插入 ${cCnt} 列` : "→ 在右侧插入列"),
      item("addRowAbove", kind === "row" ? `↑ 在上方插入 ${rCnt} 行` : "↑ 在上方插入行"),
      item("addRowBelow", kind === "row" ? `↓ 在下方插入 ${rCnt} 行` : "↓ 在下方插入行"),
    ].join("");

    const borderSubHtml = [
      item("setBorder", "选区全框线", "", false, false, "all"),
      item("setBorder", "选区外框线", "", false, false, "outer"),
      item("setBorder", "选区粗外框", "", false, false, "thickOuter"),
      item("setBorder", "选区下框线", "", false, false, "bottom"),
      item("setBorder", "选区无框线", "", false, false, "none"),
      sep,
      item("setTblStyle", "标准全框网格", "", false, false, "grid"),
      item("setTblStyle", "学术公文三线表", "", false, false, "three_line"),
      item("setTblStyle", "商务斑马纹表", "", false, false, "zebra"),
      item("setTblStyle", "无边框表", "", false, false, "borderless"),
    ].join("");

    const textDirSubHtml = [
      item("setTextDir", "→ 水平方向（默认）", "", false, false, "horizontal-tb"),
      item("setTextDir", "↓ 竖排（从右向左）", "", false, false, "vertical-rl"),
      item("setTextDir", "↓ 竖排（从左向右）", "", false, false, "vertical-lr"),
    ].join("");

    const autoFitSubHtml = [
      item("autoFit", "根据窗口自动调整"),
      item("distRows", "平均分布各行"),
      item("distCols", "平均分布各列"),
      sep,
      item("toggleHeaderRow", "首行标题底纹开关"),
      item("toggleRepeatHeader", g.repeatHeader === true ? "✓ 跨页重复表头（已开启）" : "开启跨页重复表头"),
    ].join("");

    let menuItems = [];
    if (kind === "col") {
      // 1. Word 风格列专属右键菜单（图 7）
      menuItems = [
        item("cutCells", `✂ 剪切 (${scopeLbl})`, "Ctrl+X"),
        item("copyCells", `⧉ 复制 (${scopeLbl})`, "Ctrl+C"),
        item("pasteCells", "📋 粘贴到选中列", "Ctrl+V"),
        sep,
        sub("⊞ 插入", insertSubHtml),
        item("delCol", `✕ 删除列 (${cCnt}列)`, "", g.cols <= cCnt, true),
        isMultiCell ? item("mergeSel", "⊞ 合并单元格") : "",
        hasMergeInSel ? item("unmerge", "⊞ 拆分单元格") : "",
        item("distRows", "⇕ 平均分布各行"),
        item("distCols", "⇄ 平均分布各列"),
        sep,
        sub("⊞ 边框样式", borderSubHtml),
        sub("┼ 对齐方式", alignSubHtml),
        sub("🎨 文字与底纹", fmtSubHtml),
        sub("↕ 文字方向", textDirSubHtml),
        sub("↕ 按当前列排序", [
          item("sortAsc", `第 ${sel.c1 + 1} 列升序 (A→Z / 1→9)`),
          item("sortDesc", `第 ${sel.c1 + 1} 列降序 (Z→A / 9→1)`),
        ].join("")),
        sep,
        item("openTblModal", "⚙ 表格属性...", "", false, false, "col"),
        item("openComment", "💬 新建批注"),
      ];
    } else if (kind === "row") {
      // 2. Word 风格行专属右键菜单（图 8）
      menuItems = [
        item("cutCells", `✂ 剪切 (${scopeLbl})`, "Ctrl+X"),
        item("copyCells", `⧉ 复制 (${scopeLbl})`, "Ctrl+C"),
        item("pasteCells", "📋 粘贴到选中行", "Ctrl+V"),
        sep,
        sub("⊞ 插入", insertSubHtml),
        item("delRow", `✕ 删除行 (${rCnt}行)`, "", g.rows <= rCnt, true),
        isMultiCell ? item("mergeSel", "⊞ 合并单元格") : "",
        hasMergeInSel ? item("unmerge", "⊞ 拆分单元格") : "",
        item("distRows", "⇕ 平均分布各行"),
        item("distCols", "⇄ 平均分布各列"),
        item("splitTable", "✂ 在此行拆分表格", "", sel.r1 <= 0 || sel.r1 >= g.rows),
        sep,
        sub("⊞ 边框样式", borderSubHtml),
        sub("┼ 对齐方式", alignSubHtml),
        sub("🎨 文字与底纹", fmtSubHtml),
        sub("↕ 文字方向", textDirSubHtml),
        item("toggleHeaderRow", "首行标题底纹开关"),
        item("toggleRepeatHeader", g.repeatHeader === true ? "✓ 跨页重复表头（已开启）" : "开启跨页重复表头"),
        sep,
        item("openTblModal", "⚙ 表格属性...", "", false, false, "row"),
        item("openComment", "💬 新建批注"),
      ];
    } else if (kind === "table") {
      // 3. Word 风格整表专属右键菜单（图 5 / 图 6）
      menuItems = [
        item("cutCells", "✂ 剪切 (整表)", "Ctrl+X"),
        item("copyCells", "⧉ 复制 (整表)", "Ctrl+C"),
        item("pasteCells", "📋 粘贴", "Ctrl+V"),
        sep,
        sub("⊞ 插入", insertSubHtml),
        item("delTable", "✕ 删除表格", "Del", false, true),
        item("distRows", "⇕ 平均分布各行"),
        item("distCols", "⇄ 平均分布各列"),
        sep,
        sub("⊞ 边框样式", borderSubHtml),
        sub("⤢ 自动调整", autoFitSubHtml),
        sub("⊞ 文字环绕 / 布局模式", WORD_LAYOUT_OPTIONS.map((o) =>
          item("setLayout", `${(blk.layoutMode || "inline") === o.mode ? "✓ " : ""}${o.label}`, "", false, false, o.mode)
        ).join("")),
        sub("┼ 整表对齐与底纹", alignSubHtml + sep + fmtSubHtml),
        sub("↕ 文字方向", textDirSubHtml),
        sep,
        item("insertCaption", blk.autoCaption ? "✓ 隐藏表格题注" : "🏷 插入题注..."),
        item("openTblModal", "⚙ 表格属性...", "", false, false, "table"),
        item("openComment", "💬 新建批注"),
        sep,
        sub("⇅ 表格位置与清理", [
          item("moveTblUp", "↑ 上移表格"),
          item("moveTblDown", "↓ 下移表格"),
          item("dupTable", "⧉ 复制整个表格"),
          item("clearCells", "清空整表内容"),
        ].join("")),
      ];
    } else {
      // 4. Word 风格单元格专属右键菜单（图 9 / 图 10）
      menuItems = [
        item("cutCells", `✂ 剪切 (${scopeLbl})`, "Ctrl+X"),
        item("copyCells", `⧉ 复制 (${scopeLbl})`, "Ctrl+C"),
        item("pasteCells", "📋 粘贴", "Ctrl+V"),
        sep,
        sub("⊞ 插入", insertSubHtml),
        sub("✕ 删除单元格", [
          item("delRow", "删除当前行", "", g.rows <= 1, true),
          item("delCol", "删除当前列", "", g.cols <= 1, true),
          item("clearCells", "清空单元格内容"),
          sep,
          item("delTable", "删除整个表格", "", false, true),
        ].join("")),
        isMultiCell ? item("mergeSel", "⊞ 合并单元格") : "",
        item("unmerge", hasMergeInSel ? "⊞ 拆分合并单元格" : "⊞ 拆分单元格"),
        item("openDiagonal", "◫ 斜线表头..."),
        sep,
        sub("⊞ 边框样式", borderSubHtml),
        sub("┼ 对齐方式", alignSubHtml),
        sub("🎨 文字与底纹", fmtSubHtml),
        sub("↕ 文字方向", textDirSubHtml),
        sep,
        item("openTblModal", "⚙ 表格属性...", "", false, false, "cell"),
        item("openHyperlink", "🔗 链接..."),
        item("openComment", "💬 新建批注"),
        sep,
        sub("∑ 插入汇总公式", [
          item("insertFormula", "纵向求和 =SUM(ABOVE)", "", false, false, "=SUM(ABOVE)"),
          item("insertFormula", "横向求和 =SUM(LEFT)", "", false, false, "=SUM(LEFT)"),
          item("insertFormula", "纵向均值 =AVERAGE(ABOVE)", "", false, false, "=AVERAGE(ABOVE)"),
          item("insertFormula", "纵向计数 =COUNT(ABOVE)", "", false, false, "=COUNT(ABOVE)"),
        ].join("")),
        sub("⊞ 嵌入组件到单元格", [
          item("embedCellWidget", "柱状图", "", false, false, "bar"),
          item("embedCellWidget", "折线图", "", false, false, "line"),
          item("embedCellWidget", "饼图", "", false, false, "pie"),
          item("embedCellWidget", "KPI 指标卡", "", false, false, "kpi"),
          item("embedCellWidget", "仪表盘", "", false, false, "gauge"),
          item("embedCellWidget", "图片 / Logo", "", false, false, "image"),
        ].join("")),
        g.cells?.[`${sel.r1},${sel.c1}`]?.widget ? item("removeCellWidget", "✕ 移除单元格组件", "", false, true) : "",
        sub("⊞ 选择范围", [
          item("selRow", "选中整行"),
          item("selCol", "选中整列"),
          item("selTable", "选中整个表格"),
        ].join("")),
      ];
    }

    menu.innerHTML = menuItems.filter(Boolean).join("");

    menu.classList.add("open");
    const mw = menu.offsetWidth || 206;
    const mh = Math.min(menu.offsetHeight || 420, window.innerHeight - 16);
    const left = Math.min(x, window.innerWidth - mw - 8);
    const top = Math.min(y, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(6, left)}px`;
    menu.style.top = `${Math.max(6, top)}px`;
    const flipLeft = left + mw + 196 > window.innerWidth;
    menu.querySelectorAll(".ctx-sub").forEach((s) => {
      s.classList.toggle("flip-left", flipLeft);
      s.onmouseenter = () => {
        const sm = s.querySelector(".ctx-submenu");
        if (!sm) return;
        const r = s.getBoundingClientRect();
        const estH = sm.children.length * 28 + 14;
        sm.style.top = r.top + estH > window.innerHeight - 8 ? `${Math.max(-r.top + 8, window.innerHeight - 8 - r.top - estH)}px` : "-4px";
      };
    });

    menu.onclick = async (ev) => {
      const btn = ev.target.closest("[data-stbl-ctx]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.stblCtx;
      const extra = btn.dataset.stblExtra ?? "";
      this._hideContextMenu();
      await this._execStaticTableAction(bid, act, extra);
    };
  }

  /** 单元格内嵌组件专属右键菜单（点击单元格内组件时右键穿透到组件本身） */
  _showDocCellWidgetContextMenu(x, y, bid, r, c) {
    const menu = document.getElementById("docContextMenu");
    const blkIdx = (this.config?.blocks || []).findIndex((b) => b.id === bid);
    const blk = blkIdx >= 0 ? this.config.blocks[blkIdx] : null;
    if (!menu || !blk?.staticGrid) return;
    const g = blk.staticGrid;
    const m = this._resolveStblMasterCell(g, r, c);
    const cell = g.cells?.[`${m.r},${m.c}`];
    if (!cell?.widget) {
      this._showStaticTableContextMenu(x, y, bid);
      return;
    }
    const item = (act, label, extra = "", danger = false) =>
      `<button type="button" class="ctx-item ${danger ? "danger" : ""}" data-dcw-ctx="${act}"${extra ? ` data-dcw-extra="${esc(extra)}"` : ""}><span>${label}</span></button>`;
    const sub = (label, ch) =>
      `<div class="ctx-sub"><div class="ctx-item ctx-sub-trigger"><span>${label}</span><span class="ctx-arrow">▸</span></div><div class="ctx-submenu">${ch}</div></div>`;
    const sep = `<div class="ctx-sep"></div>`;
    const isImgCw = cell.widget.chartType === "image";
    menu.innerHTML = [
      item("edit", "⚙ 组件属性与数据源..."),
      isImgCw ? item("imgTx", "✂ 裁剪 / 缩放 / 旋转") : item("boxResize", "⤢ 鼠标缩放尺寸"),
      item("popout", "↗ 移出到文档正文"),
      sep,
      sub("⊞ 所属表格操作", [
        item("tblModal", "⚙ 表格参数配置..."),
        sep,
        ...WORD_LAYOUT_OPTIONS.map((o) =>
          item("tblLayout", `${(blk.layoutMode || "inline") === o.mode ? "✓ " : ""}${o.label}`, o.mode)
        ),
      ].join("")),
      sep,
      item("del", "✕ 删除该组件", "", true),
    ].filter(Boolean).join("");
    menu.classList.add("open");
    const mw = menu.offsetWidth || 210;
    const mh = Math.min(menu.offsetHeight || 260, window.innerHeight - 16);
    const left = Math.min(x, window.innerWidth - mw - 8);
    const top = Math.min(y, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(6, left)}px`;
    menu.style.top = `${Math.max(6, top)}px`;
    const flipLeft = left + mw + 196 > window.innerWidth;
    menu.querySelectorAll(".ctx-sub").forEach((s) => {
      s.classList.toggle("flip-left", flipLeft);
    });
    const stage = document.getElementById("docStageViewport");
    menu.onclick = (ev) => {
      const btn = ev.target.closest("[data-dcw-ctx]");
      if (!btn) return;
      const act = btn.dataset.dcwCtx;
      const extra = btn.dataset.dcwExtra || "";
      this._hideContextMenu();
      if (act === "edit") {
        dismissInlineImageEditor();
        this._openDocCellWidgetModal(bid, m.r, m.c);
      } else if (act === "imgTx" || act === "boxResize") {
        this._startDocCellWidgetInlineEdit(bid, m.r, m.c);
      } else if (act === "popout") {
        const cw = cell.widget;
        this._pushUndo();
        delete cell.widget;
        const newBlk = {
          id: `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          type: "chart",
          chartType: cw.chartType || "bar",
          title: cw.title || "",
          datasetCode: cw.datasetCode || "",
          xField: cw.xField || "",
          yField: cw.yField || "",
          yField2: cw.yField2 || "",
          valueField: cw.valueField || "",
          columns: cw.columns || [],
          layoutMode: "inline",
          align: "center",
          w: 0,
          height: Math.max(160, Number(cw.height || 220)),
          style: structuredClone(cw.style || {}),
        };
        this.config.blocks.splice(blkIdx + 1, 0, newBlk);
        this.selectedBlockId = newBlk.id;
        this.renderStage();
        this.renderProps();
        showToast("已将组件移出到文档正文", "ok");
      } else if (act === "tblModal") {
        this._openDocTableModal(blk);
      } else if (act === "tblLayout") {
        this._applyBlockLayoutMode(blk, extra || "inline", stage);
      } else if (act === "del") {
        this._pushUndo();
        delete cell.widget;
        this.renderStage();
        this.renderProps();
        showToast("已删除单元格组件", "ok");
      }
    };
  }

  /** 解析文档静态表格单元格归属主格（落入合并格时归位到左上角主格） */
  _resolveStblMasterCell(g, r, c) {
    const rr = Number(r);
    const cc = Number(c);
    for (const m of g?.merges || []) {
      if (rr >= m.r1 && rr <= m.r2 && cc >= m.c1 && cc <= m.c2) {
        return { r: m.r1, c: m.c1, r2: m.r2, c2: m.c2, isMerged: true };
      }
    }
    return { r: rr, c: cc, r2: rr, c2: cc, isMerged: false };
  }

  /** 构造文档表格单元格内嵌组件默认配置 */
  _createDefaultCellWidget(wType = "bar") {
    const meta = SHARED_BI_WIDGET_TYPES.find((w) => w.type === wType) || SHARED_BI_WIDGET_TYPES[0];
    const targetDs = pickDefaultDatasetForWidget(this.datasets || [], wType);
    const firstDs = (this.datasets || [])[0];
    const tf = targetDs?.fields || firstDs?.fields || [];
    const smart = pickSmartDatasetFields(targetDs || firstDs, wType);
    const st = getDefaultWidgetStyle(wType);
    return {
      id: `cw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      chartType: wType,
      title: `${t(meta?.labelKey || "") || meta?.fallback || wType}`,
      datasetCode: meta?.needsData && targetDs ? targetDs.code : (targetDs?.code || firstDs?.code || ""),
      xField: smart.xField || "",
      yField: smart.yField || "",
      yField2: "",
      valueField: smart.valueField || "",
      columns: tf.slice(0, 6),
      height: Math.min(200, Math.max(120, Number(meta?.height || 160))),
      style: st,
    };
  }

  /** 将组件嵌入文档静态表格的指定单元格 */
  _embedWidgetIntoStblCell(bid, r, c, widgetObj) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    if (!blk?.staticGrid || !widgetObj) return false;
    const g = blk.staticGrid;
    g.cells = g.cells || {};
    const m = this._resolveStblMasterCell(g, r, c);
    const k = `${m.r},${m.c}`;
    this._pushUndo();
    const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
    g.cells[k] = { ...prev, widget: widgetObj };
    this._activeStblCell = { bid, r: m.r, c: m.c };
    this._stblSel = { bid, r1: m.r, c1: m.c, r2: m.r2, c2: m.c2, mode: "cell" };
    this.selectedBlockId = bid;
    if (widgetObj.chartType === "image" && widgetObj.style?.url) {
      this._applyDocImageBoxSize(widgetObj, true, { blk, r: m.r, c: m.c }).then(() => {
        this.renderStage();
        this.renderProps();
      });
    }
    this.renderStage();
    this.renderProps();
    showToast(`已将组件嵌入 R${m.r + 1}C${m.c + 1}`, "ok");
    return true;
  }

  /** 将文档表格单元格中的内嵌组件迁移至另一个单元格（同表/跨表均支持；鼠标留在原格内无动作） */
  _moveStblCellWidget(srcBid, srcR, srcC, dstBid, dstR, dstC) {
    const blocks = this.config?.blocks || [];
    const srcBlk = blocks.find((b) => b.id === srcBid);
    const dstBlk = blocks.find((b) => b.id === dstBid);
    if (!srcBlk?.staticGrid || !dstBlk?.staticGrid) return false;
    const srcM = this._resolveStblMasterCell(srcBlk.staticGrid, srcR, srcC);
    const dstM = this._resolveStblMasterCell(dstBlk.staticGrid, dstR, dstC);
    if (srcBid === dstBid && srcM.r === dstM.r && srcM.c === dstM.c) return false;
    const srcKey = `${srcM.r},${srcM.c}`;
    const srcCell = srcBlk.staticGrid.cells?.[srcKey];
    if (!srcCell?.widget) return false;
    const movedWidget = srcCell.widget;
    this._pushUndo();
    delete srcCell.widget;
    dstBlk.staticGrid.cells = dstBlk.staticGrid.cells || {};
    const dstKey = `${dstM.r},${dstM.c}`;
    const prevDst = dstBlk.staticGrid.cells[dstKey] || { display: "", value: "", style: { border: true } };
    dstBlk.staticGrid.cells[dstKey] = { ...prevDst, widget: movedWidget };
    this._activeStblCell = { bid: dstBid, r: dstM.r, c: dstM.c };
    this._stblSel = { bid: dstBid, r1: dstM.r, c1: dstM.c, r2: dstM.r2, c2: dstM.c2, mode: "cell" };
    this.selectedBlockId = dstBid;
    if (movedWidget.chartType === "image" && movedWidget.style?.url) {
      this._applyDocImageBoxSize(movedWidget, true, { blk: dstBlk, r: dstM.r, c: dstM.c }).then(() => {
        this.renderStage();
        this.renderProps();
      });
    }
    this.renderStage();
    this.renderProps();
    showToast(`已将组件移至 R${dstM.r + 1}C${dstM.c + 1}`, "ok");
    return true;
  }

  /** 插入列时按页面左右边框自动扩张表格宽度；左右均无法增加时平均/等比压缩各列宽 */
  _fitStaticTableColsOnInsert(blk, atC, count, preferSide = "right") {
    const g = blk?.staticGrid;
    if (!g || count <= 0) return;
    const oldCols = Math.max(1, Number(g.cols || 1));
    const newCols = oldCols + count;
    const geo = this._getLayoutGeometry(this.config?.page);
    const contentW = Math.max(160, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
    const isFloat = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
    const card = document.querySelector(`.doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
    const zoom = this.zoom || 1;
    const measuredW = card ? Math.round(card.getBoundingClientRect().width / zoom) : 0;
    const curW = Math.max(60, Math.min(contentW, Number(blk.w || 0) || measuredW || contentW));

    let curX = 0;
    let availLeft = 0;
    let availRight = 0;
    if (isFloat) {
      curX = Math.max(0, Math.min(Math.max(0, contentW - curW), Math.round(Number(blk.x || 0))));
      availLeft = curX;
      availRight = Math.max(0, contentW - curX - curW);
    } else if (Number(blk.w || 0) > 0 && curW < contentW - 1) {
      const al = blk.align || "left";
      if (al === "right" || blk.layoutMode === "wrap_right") {
        availLeft = Math.max(0, contentW - curW);
        availRight = 0;
      } else if (al === "center") {
        availLeft = Math.floor((contentW - curW) / 2);
        availRight = Math.max(0, contentW - curW - availLeft);
      } else {
        availLeft = 0;
        availRight = Math.max(0, contentW - curW);
      }
    }

    const hasCustomW = Boolean(g.colWidths && Object.keys(g.colWidths).length > 0);
    let oldWs;
    if (hasCustomW) {
      const defCW = Math.max(36, Math.round(curW / oldCols));
      const raw = Array.from({ length: oldCols }, (_, ci) => Math.max(24, Number(g.colWidths[String(ci)] || defCW)));
      const rawSum = raw.reduce((a, b) => a + b, 0) || 1;
      oldWs = raw.map((w) => (w / rawSum) * curW);
    } else {
      oldWs = Array.from({ length: oldCols }, () => curW / oldCols);
    }

    const refIdx = Math.min(oldCols - 1, Math.max(0, atC > 0 ? atC - 1 : 0));
    const refColW = Math.max(36, Math.round(oldWs[refIdx] || curW / oldCols));
    const needW = refColW * count;

    let growL = 0;
    let growR = 0;
    if (preferSide === "left") {
      growL = Math.min(needW, availLeft);
      growR = Math.min(Math.max(0, needW - growL), availRight);
    } else {
      growR = Math.min(needW, availRight);
      growL = Math.min(Math.max(0, needW - growR), availLeft);
    }

    const nextW = Math.min(contentW, curW + growL + growR);
    if (isFloat) {
      blk.x = Math.max(0, Math.round(curX - growL));
    }
    blk.w = !isFloat && nextW >= contentW - 1 ? 0 : Math.round(nextW);

    const rawNextWs = [
      ...oldWs.slice(0, atC),
      ...Array.from({ length: count }, () => refColW),
      ...oldWs.slice(atC),
    ];
    const rawSum = rawNextWs.reduce((a, b) => a + b, 0) || 1;
    if (!hasCustomW && rawSum >= nextW - 1) {
      delete g.colWidths;
    } else {
      const scale = rawSum > nextW ? nextW / rawSum : 1;
      const nextMap = {};
      for (let ci = 0; ci < newCols; ci++) {
        nextMap[String(ci)] = Math.max(20, Math.round(rawNextWs[ci] * scale));
      }
      g.colWidths = nextMap;
    }
  }

  /** 插入行时表格高度向下增加直至对齐当前页底边框；触底后不再增高，改为平均压缩各行高度 */
  _fitStaticTableRowsOnInsert(blk, atR, count) {
    const g = blk?.staticGrid;
    if (!g || count <= 0) return;
    const oldRows = Math.max(1, Number(g.rows || 1));
    const newRows = oldRows + count;
    const geo = this._getLayoutGeometry(this.config?.page);
    const bodyH = Math.max(120, Math.floor(geo.bodyH));
    const stride = Math.max(bodyH, Math.floor(geo.stride));
    const isFloat = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
    const card = document.querySelector(`.doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
    const zoom = this.zoom || 1;

    let localTop = 0;
    if (isFloat) {
      localTop = Math.max(0, Math.round(Number(blk.y || 0))) % stride;
    } else if (card) {
      localTop = Math.max(0, Math.round(card.offsetTop || 0)) % stride;
    }
    const maxAvailH = Math.max(48, Math.floor(bodyH - localTop - 2));

    const DEF_ROW_H = 32;
    const hasCustomRH = Boolean(g.rowHeights && Object.keys(g.rowHeights).length > 0);
    const oldHs = Array.from({ length: oldRows }, (_, r) => {
      const saved = Number(g.rowHeights?.[String(r)] || 0);
      if (saved > 0) return saved;
      const trEl = card?.querySelector(`tr[data-stbl-row="${r}"]`);
      const domH = trEl ? Math.round(trEl.getBoundingClientRect().height / zoom) : 0;
      return domH > 0 ? domH : DEF_ROW_H;
    });

    const refIdx = Math.min(oldRows - 1, Math.max(0, atR > 0 ? atR - 1 : 0));
    const refRowH = Math.max(20, Math.round(oldHs[refIdx] || DEF_ROW_H));
    const rawNextHs = [
      ...oldHs.slice(0, atR),
      ...Array.from({ length: count }, () => refRowH),
      ...oldHs.slice(atR),
    ];
    const desiredH = rawNextHs.reduce((a, b) => a + b, 0);

    blk.height = 0;
    if (desiredH <= maxAvailH) {
      if (hasCustomRH) {
        const nextRH = {};
        for (let r = 0; r < newRows; r++) nextRH[String(r)] = Math.max(16, Math.round(rawNextHs[r]));
        g.rowHeights = nextRH;
      }
    } else {
      const compressedH = Math.max(16, Math.floor(maxAvailH / newRows));
      const nextRH = {};
      for (let r = 0; r < newRows; r++) nextRH[String(r)] = compressedH;
      g.rowHeights = nextRH;
    }
  }

  /** 执行文档静态表格全部 Word/WPS 级批量操作（支持单格/区域/多行/多列/整表） */
  async _execStaticTableAction(bid, act, extra = "") {
    if (this.locked && act !== "copyCells") {
      showToast("当前文档已锁定，无法修改表格", "warn");
      return;
    }
    const blkIdx = (this.config?.blocks || []).findIndex((b) => b.id === bid);
    const blk = blkIdx >= 0 ? this.config.blocks[blkIdx] : null;
    if (!blk?.staticGrid) return;
    const g = blk.staticGrid;
    const sel = this._getStblNormSel(bid, g);
    const rCnt = sel.r2 - sel.r1 + 1;
    const cCnt = sel.c2 - sel.c1 + 1;

    const stage = document.getElementById("docStageViewport");
    if (act === "openTblModal") {
      this._openDocTableModal(blk, extra || "table");
      return;
    }
    if (act === "openComment") {
      this._openCommentModal(blk.id);
      return;
    }
    if (act === "openHyperlink") {
      this._openHyperlinkModal?.();
      return;
    }
    if (act === "insertCaption") {
      this._pushUndo();
      blk.autoCaption = !blk.autoCaption;
      if (blk.autoCaption && !blk.title) blk.title = "表格";
      this.renderStage();
      this.renderProps();
      showToast(blk.autoCaption ? "已插入表格题注" : "已隐藏表格题注", "ok");
      return;
    }
    if (act === "setTextDir") {
      this._pushUndo();
      const wm = extra || "horizontal-tb";
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          g.cells[k] = { ...prev, style: { ...(prev.style || { border: true }), writingMode: wm } };
        }
      }
      this.renderStage();
      return;
    }
    if (act === "setLayout") {
      this._applyBlockLayoutMode(blk, extra || "inline", stage);
      return;
    }
    if (act === "fgColor") {
      this._pushUndo();
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          prev.style = { ...(prev.style || { border: true }) };
          if (extra) prev.style.color = extra;
          else delete prev.style.color;
          g.cells[k] = prev;
        }
      }
      this.renderStage();
      return;
    }
    if (act === "moveTblUp" && blkIdx > 0) {
      this._pushUndo();
      const blocks = this.config.blocks;
      [blocks[blkIdx - 1], blocks[blkIdx]] = [blocks[blkIdx], blocks[blkIdx - 1]];
      this.renderStage();
      return;
    }
    if (act === "moveTblDown" && blkIdx < (this.config.blocks?.length || 0) - 1) {
      this._pushUndo();
      const blocks = this.config.blocks;
      [blocks[blkIdx + 1], blocks[blkIdx]] = [blocks[blkIdx], blocks[blkIdx + 1]];
      this.renderStage();
      return;
    }
    if (act === "dupTable") {
      this._pushUndo();
      const copy = structuredClone(blk);
      copy.id = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      if (copy.layoutMode === "float_front" || copy.layoutMode === "float_back") {
        copy.x = Number(copy.x ?? 36) + 20;
        copy.y = Number(copy.y ?? 80) + 20;
      }
      this.config.blocks.splice(blkIdx + 1, 0, copy);
      this.selectedBlockId = copy.id;
      this.renderStage();
      this.renderProps();
      return;
    }
    if (act === "embedCellWidget") {
      this._embedWidgetIntoStblCell(bid, sel.r1, sel.c1, this._createDefaultCellWidget(extra || "bar"));
      return;
    }
    if (act === "removeCellWidget") {
      const m = this._resolveStblMasterCell(g, sel.r1, sel.c1);
      const cell = g.cells?.[`${m.r},${m.c}`];
      if (cell?.widget) {
        this._pushUndo();
        delete cell.widget;
        this.renderStage();
        this.renderProps();
        showToast(`已移除 R${m.r + 1}C${m.c + 1} 内嵌组件`, "ok");
      }
      return;
    }
    if (act === "selCell") {
      this._stblSel = { bid, r1: sel.r1, c1: sel.c1, r2: sel.r1, c2: sel.c1, mode: "cell" };
      this._syncStblSelectionDOM(stage, bid);
      return;
    }
    if (act === "selRow") {
      this._stblSel = { bid, r1: sel.r1, c1: 0, r2: sel.r2, c2: g.cols - 1, mode: "row" };
      this._syncStblSelectionDOM(stage, bid);
      return;
    }
    if (act === "selCol") {
      this._stblSel = { bid, r1: 0, c1: sel.c1, r2: g.rows - 1, c2: sel.c2, mode: "col" };
      this._syncStblSelectionDOM(stage, bid);
      return;
    }
    if (act === "selTable") {
      if (document.activeElement?.closest?.("td[data-stbl-id]")) {
        try { document.activeElement.blur(); } catch { /* ignore */ }
      }
      this._stblSel = { bid, r1: 0, c1: 0, r2: g.rows - 1, c2: g.cols - 1, mode: "table" };
      this._syncStblSelectionDOM(stage, bid);
      this._showStblTablePopup(bid);
      this.renderProps();
      return;
    }

    if (act === "copyCells" || act === "cutCells") {
      const tsvLines = [];
      const htmlRows = [];
      for (let r = sel.r1; r <= sel.r2; r++) {
        const line = [];
        const tds = [];
        const rhPx = g.rowHeights?.[String(r)] ? ` style="height:${Number(g.rowHeights[String(r)])}px;"` : "";
        for (let c = sel.c1; c <= sel.c2; c++) {
          const val = String(g.cells[`${r},${c}`]?.display ?? g.cells[`${r},${c}`]?.value ?? "");
          line.push(val.replace(/\t/g, " ").replace(/\n/g, " "));
          tds.push(`<td style="border:1px solid #cbd5e1;padding:4px 6px;">${esc(val).replace(/\n/g, "<br>")}</td>`);
        }
        tsvLines.push(line.join("\t"));
        htmlRows.push(`<tr${rhPx}>${tds.join("")}</tr>`);
      }
      const plain = tsvLines.join("\n");
      const isWholeTable = sel.mode === "table";
      const baseHtml = buildExcelCompatibleTableHtml(blk, g, sel);
      this._stblMemClipboard = {
        rows: rCnt,
        cols: cCnt,
        plain,
        matrix: Array.from({ length: rCnt }, (_, ri) =>
          Array.from({ length: cCnt }, (_, ci) => structuredClone(g.cells[`${sel.r1 + ri},${sel.c1 + ci}`] || { display: "", value: "", style: { border: true } }))
        ),
      };

      let clipHtml = baseHtml;
      if (isWholeTable) {
        const tblSnap = this._snapshotTableBlockForCopy(blk);
        const marker = encodeThClip(TH_CLIP_DOC_TAG, { kind: "blocks", blocks: [tblSnap], html: baseHtml, text: plain });
        clipHtml = wrapCfHtml(`${marker}${baseHtml}`);
      }

      await safeWriteClipboardRich(clipHtml, plain);

      if (act === "cutCells") {
        if (isWholeTable) {
          this._stblSel = null;
          this._activeStblCell = null;
          this._hideStblTablePopup?.();
          this._handleBlockAction("del", blkIdx);
          showToast("已剪切整个表格", "ok");
          return;
        }
        this._pushUndo();
        for (let r = sel.r1; r <= sel.r2; r++) {
          for (let c = sel.c1; c <= sel.c2; c++) {
            const k = `${r},${c}`;
            if (g.cells[k]) g.cells[k] = { ...g.cells[k], display: "", value: "", html: "" };
          }
        }
        this.renderStage();
      }
      showToast(
        isWholeTable
          ? "已复制整个表格（含精确尺寸与格式）"
          : (act === "cutCells" ? "已剪切选区内容" : "已复制选区内容"),
        "ok"
      );
      return;
    }

    if (act === "pasteCells") {
      // 全选整表态下，若剪贴板包含整张表格或文档对象块，直接粘贴出同尺寸新表格（不覆写原表文字）
      if (sel.mode === "table") {
        let docClip = null;
        const items = await safeReadClipboardItems();
        for (const item of items) {
          try {
            if (item.types.includes("text/html")) {
              const ht = await (await item.getType("text/html")).text();
              docClip = decodeThClipFromHtml(ht, TH_CLIP_DOC_TAG);
              if (docClip) break;
            }
          } catch { /* ignore */ }
        }
        if (!docClip) {
          const crossMem = readCrossTemplateClip();
          if (crossMem?.tag === TH_CLIP_DOC_TAG && Array.isArray(crossMem.payload?.blocks) && crossMem.payload.blocks.length) {
            docClip = crossMem.payload;
          }
        }
        if (docClip && Array.isArray(docClip.blocks) && docClip.blocks.some((b) => !TEXT_FLOW_TYPES.has(b.type))) {
          this._stblSel = null;
          this._activeStblCell = null;
          this._hideStblTablePopup?.();
          this._insertBlocksAtSelection(docClip.blocks);
          showToast("已粘贴表格（尺寸与格式已保持）", "ok");
          return;
        }
      }
      let plain = await safeReadClipboardText(this._stblMemClipboard?.plain || "");
      if (!plain && this._stblMemClipboard?.plain) plain = this._stblMemClipboard.plain;
      if (!plain && !this._stblMemClipboard?.matrix) {
        showToast("剪贴板为空", "info");
        return;
      }
      this._pushUndo();
      if (this._stblMemClipboard?.matrix && (!plain || plain.trim() === String(this._stblMemClipboard.plain || "").trim())) {
        const mat = this._stblMemClipboard.matrix;
        const needR = sel.r1 + mat.length;
        const needC = sel.c1 + (mat[0]?.length || 1);
        if (needR > g.rows) g.rows = needR;
        if (needC > g.cols) g.cols = needC;
        mat.forEach((rowArr, ri) => {
          rowArr.forEach((cellObj, ci) => {
            g.cells[`${sel.r1 + ri},${sel.c1 + ci}`] = structuredClone(cellObj);
          });
        });
      } else {
        const lines = plain.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
        const parsed = lines.map((ln) => ln.split("\t"));
        const maxCols = Math.max(1, ...parsed.map((r) => r.length));
        if (sel.r1 + parsed.length > g.rows) g.rows = sel.r1 + parsed.length;
        if (sel.c1 + maxCols > g.cols) g.cols = sel.c1 + maxCols;
        parsed.forEach((rowVals, ri) => {
          rowVals.forEach((v, ci) => {
            const k = `${sel.r1 + ri},${sel.c1 + ci}`;
            const prev = g.cells[k] || { style: { border: true } };
            g.cells[k] = { ...prev, display: v, value: v };
            delete g.cells[k].html;
          });
        });
      }
      blk.columns = Array.from({ length: g.cols }, (_, ci) => g.cells[`0,${ci}`]?.display || "");
      blk.maxRows = g.rows;
      this.renderStage();
      return;
    }

    if (act === "delTable") {
      this._stblSel = null;
      this._activeStblCell = null;
      this._hideStblTablePopup?.();
      this._handleBlockAction("del", blkIdx);
      return;
    }

    if (act === "unmerge") {
      this._openSplitCellsModal(bid);
      return;
    }
    if (act === "openDiagonal") {
      this._openDiagonalModal(bid);
      return;
    }

    this._pushUndo();

    const insertRowsAt = (atR, count) => {
      this._fitStaticTableRowsOnInsert(blk, atR, count);
      const nc = {};
      Object.entries(g.cells || {}).forEach(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        nc[r >= atR ? `${r + count},${c}` : k] = v;
      });
      const useFullBdr = g.tblStyle !== "borderless" && g.tblStyle !== "three_line";
      for (let dr = 0; dr < count; dr++) {
        for (let c = 0; c < g.cols; c++) {
          nc[`${atR + dr},${c}`] = {
            display: "",
            value: "",
            style: useFullBdr
              ? { border: true, borderTop: "thin", borderBottom: "thin", borderLeft: "thin", borderRight: "thin", borderColor: "#334155" }
              : { border: true },
          };
        }
      }
      g.cells = nc;
      g.rows += count;
      g.merges = (g.merges || []).map((m) => {
        if (m.r1 >= atR) return { ...m, r1: m.r1 + count, r2: m.r2 + count };
        if (m.r2 >= atR) return { ...m, r2: m.r2 + count };
        return m;
      });
      this._stblSel = { bid, r1: atR, c1: sel.c1, r2: atR + count - 1, c2: sel.c2, mode: sel.mode };
    };

    const insertColsAt = (atC, count, preferSide = "right") => {
      this._fitStaticTableColsOnInsert(blk, atC, count, preferSide);
      const nc = {};
      Object.entries(g.cells || {}).forEach(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        nc[c >= atC ? `${r},${c + count}` : k] = v;
      });
      const useFullBdr = g.tblStyle !== "borderless" && g.tblStyle !== "three_line";
      for (let dc = 0; dc < count; dc++) {
        for (let r = 0; r < g.rows; r++) {
          nc[`${r},${atC + dc}`] = {
            display: "",
            value: "",
            style: useFullBdr
              ? { border: true, borderTop: "thin", borderBottom: "thin", borderLeft: "thin", borderRight: "thin", borderColor: "#334155" }
              : { border: true },
          };
        }
      }
      g.cells = nc;
      g.cols += count;
      g.merges = (g.merges || []).map((m) => {
        if (m.c1 >= atC) return { ...m, c1: m.c1 + count, c2: m.c2 + count };
        if (m.c2 >= atC) return { ...m, c2: m.c2 + count };
        return m;
      });
      this._stblSel = { bid, r1: sel.r1, c1: atC, r2: sel.r2, c2: atC + count - 1, mode: sel.mode };
    };

    if (act === "addRowAbove") {
      insertRowsAt(sel.r1, rCnt);
    } else if (act === "addRowBelow" || act === "addRow") {
      insertRowsAt(act === "addRow" ? g.rows : sel.r2 + 1, act === "addRow" ? 1 : rCnt);
    } else if (act === "delRow") {
      if (g.rows <= rCnt) {
        showToast("表格至少保留 1 行", "info");
        return;
      }
      const nc = {};
      Object.entries(g.cells || {}).forEach(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        if (r < sel.r1) nc[k] = v;
        else if (r > sel.r2) nc[`${r - rCnt},${c}`] = v;
      });
      g.cells = nc;
      if (g.rowHeights) {
        const nrh = {};
        Object.entries(g.rowHeights).forEach(([rk, hv]) => {
          const ri = Number(rk);
          if (ri < sel.r1) nrh[String(ri)] = hv;
          else if (ri > sel.r2) nrh[String(ri - rCnt)] = hv;
        });
        g.rowHeights = nrh;
      }
      g.rows -= rCnt;
      g.merges = (g.merges || [])
        .filter((m) => m.r2 < sel.r1 || m.r1 > sel.r2)
        .map((m) => (m.r1 > sel.r2 ? { ...m, r1: m.r1 - rCnt, r2: m.r2 - rCnt } : m));
      const nr = Math.min(sel.r1, g.rows - 1);
      this._stblSel = { bid, r1: nr, c1: sel.c1, r2: nr, c2: sel.c2, mode: "cell" };
    } else if (act === "addColLeft") {
      insertColsAt(sel.c1, cCnt, "left");
    } else if (act === "addColRight" || act === "addCol") {
      insertColsAt(act === "addCol" ? g.cols : sel.c2 + 1, act === "addCol" ? 1 : cCnt, "right");
    } else if (act === "delCol") {
      if (g.cols <= cCnt) {
        showToast("表格至少保留 1 列", "info");
        return;
      }
      const nc = {};
      Object.entries(g.cells || {}).forEach(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        if (c < sel.c1) nc[k] = v;
        else if (c > sel.c2) nc[`${r},${c - cCnt}`] = v;
      });
      g.cells = nc;
      g.cols -= cCnt;
      if (g.colWidths) {
        const nw = {};
        Object.entries(g.colWidths).forEach(([ck, wv]) => {
          const ci = Number(ck);
          if (ci < sel.c1) nw[String(ci)] = wv;
          else if (ci > sel.c2) nw[String(ci - cCnt)] = wv;
        });
        g.colWidths = nw;
      }
      g.merges = (g.merges || [])
        .filter((m) => m.c2 < sel.c1 || m.c1 > sel.c2)
        .map((m) => (m.c1 > sel.c2 ? { ...m, c1: m.c1 - cCnt, c2: m.c2 - cCnt } : m));
      const nci = Math.min(sel.c1, g.cols - 1);
      this._stblSel = { bid, r1: sel.r1, c1: nci, r2: sel.r2, c2: nci, mode: "cell" };
    } else if (act === "mergeSel" || act === "mergeRight" || act === "mergeDown") {
      let mr1 = sel.r1, mc1 = sel.c1, mr2 = sel.r2, mc2 = sel.c2;
      if (mr1 === mr2 && mc1 === mc2) {
        if (act === "mergeDown" && mr2 + 1 < g.rows) mr2 += 1;
        else if (mc2 + 1 < g.cols) mc2 += 1;
      }
      if (mr1 === mr2 && mc1 === mc2) {
        showToast("请先拖选多个单元格再合并", "info");
        return;
      }
      const joined = [];
      for (let r = mr1; r <= mr2; r++) {
        for (let c = mc1; c <= mc2; c++) {
          const t0 = String(g.cells[`${r},${c}`]?.display ?? g.cells[`${r},${c}`]?.value ?? "").trim();
          if (t0) joined.push(t0);
        }
      }
      const mk = `${mr1},${mc1}`;
      const baseCell = g.cells[mk] || { style: { border: true } };
      const mergedText = joined.join(" ");
      g.cells[mk] = { ...baseCell, display: mergedText, value: mergedText };
      delete g.cells[mk].html;
      g.merges = (g.merges || []).filter((m) => m.r2 < mr1 || m.r1 > mr2 || m.c2 < mc1 || m.c1 > mc2);
      g.merges.push({ r1: mr1, c1: mc1, r2: mr2, c2: mc2 });
      this._stblSel = { bid, r1: mr1, c1: mc1, r2: mr1, c2: mc1, mode: "cell" };
    } else if (act === "splitCells") {
      const [sR0, sC0, mFlag] = String(extra || "1|2|1").split("|");
      const splitR = Math.max(1, Math.min(12, Number(sR0) || 1));
      const splitC = Math.max(1, Math.min(12, Number(sC0) || 1));
      const mergeBefore = mFlag !== "0";
      const origR = sel.r2 - sel.r1 + 1;
      const origC = sel.c2 - sel.c1 + 1;
      if (origR === 1 && origC === 1 && splitR === 1 && splitC === 1) return;

      const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
      const lcm = (a, b) => Math.round((a * b) / gcd(a, b));
      const targetR = mergeBefore ? splitR : origR * splitR;
      const targetC = mergeBefore ? splitC : origC * splitC;
      const newSpanR = lcm(origR, targetR);
      const newSpanC = lcm(origC, targetC);
      if (newSpanR > 24 || newSpanC > 24) {
        showToast("拆分后网格过密，请减少拆分行列数", "warn");
        return;
      }
      const mulR = newSpanR / origR;
      const mulC = newSpanC / origC;

      // 建立旧物理行/列到新物理区间的映射（仅对选区内的行/列做细分，其余行/列保持 1:1）
      const rMap = [];
      let nrCur = 0;
      for (let r = 0; r < g.rows; r++) {
        const span = r >= sel.r1 && r <= sel.r2 ? mulR : 1;
        rMap.push([nrCur, nrCur + span - 1]);
        nrCur += span;
      }
      const cMap = [];
      let ncCur = 0;
      for (let c = 0; c < g.cols; c++) {
        const span = c >= sel.c1 && c <= sel.c2 ? mulC : 1;
        cMap.push([ncCur, ncCur + span - 1]);
        ncCur += span;
      }

      const newRows = nrCur;
      const newCols = ncCur;
      const useFullBdr = g.tblStyle !== "borderless" && g.tblStyle !== "three_line";
      const baseStyle = structuredClone(g.cells?.[`${sel.r1},${sel.c1}`]?.style || { border: true });
      if (useFullBdr) {
        baseStyle.border = true;
        if (!baseStyle.borderTop) baseStyle.borderTop = "thin";
        if (!baseStyle.borderBottom) baseStyle.borderBottom = "thin";
        if (!baseStyle.borderLeft) baseStyle.borderLeft = "thin";
        if (!baseStyle.borderRight) baseStyle.borderRight = "thin";
        if (!baseStyle.borderColor) baseStyle.borderColor = "#334155";
      }

      // 备份旧选区文本与单元格内容
      const oldCells = g.cells || {};
      const oldMerges = g.merges || [];
      const joinedSelTexts = [];
      if (mergeBefore) {
        for (let r = sel.r1; r <= sel.r2; r++) {
          for (let c = sel.c1; c <= sel.c2; c++) {
            const t0 = String(oldCells[`${r},${c}`]?.display ?? oldCells[`${r},${c}`]?.value ?? "").trim();
            if (t0) joinedSelTexts.push(t0);
          }
        }
      }

      const newCells = {};
      const newMerges = [];
      const handledOld = new Set();

      // 1. 迁移选区之外的所有原有合并块与独立单元格（自动补偿细分行列的 colspan/rowspan，保持整表外形完全不畸形）
      const inSel = (r, c) => r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
      oldMerges.forEach((m) => {
        if (m.r1 >= sel.r1 && m.r2 <= sel.r2 && m.c1 >= sel.c1 && m.c2 <= sel.c2) return;
        const nr1 = rMap[m.r1][0], nr2 = rMap[m.r2][1];
        const nc1 = cMap[m.c1][0], nc2 = cMap[m.c2][1];
        if (nr2 > nr1 || nc2 > nc1) newMerges.push({ r1: nr1, c1: nc1, r2: nr2, c2: nc2 });
        if (oldCells[`${m.r1},${m.c1}`]) newCells[`${nr1},${nc1}`] = structuredClone(oldCells[`${m.r1},${m.c1}`]);
        for (let r = m.r1; r <= m.r2; r++) {
          for (let c = m.c1; c <= m.c2; c++) handledOld.add(`${r},${c}`);
        }
      });

      for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) {
          if (inSel(r, c) || handledOld.has(`${r},${c}`)) continue;
          const [nr1, nr2] = rMap[r];
          const [nc1, nc2] = cMap[c];
          if (oldCells[`${r},${c}`]) newCells[`${nr1},${nc1}`] = structuredClone(oldCells[`${r},${c}`]);
          if (nr2 > nr1 || nc2 > nc1) newMerges.push({ r1: nr1, c1: nc1, r2: nr2, c2: nc2 });
        }
      }

      // 2. 在选区映射的新区域内精准生成 targetR × targetC 个子单元格
      const selNr1 = rMap[sel.r1][0];
      const selNc1 = cMap[sel.c1][0];
      const stepR = newSpanR / targetR;
      const stepC = newSpanC / targetC;
      for (let tr = 0; tr < targetR; tr++) {
        for (let tc = 0; tc < targetC; tc++) {
          const mr1 = selNr1 + tr * stepR;
          const mc1 = selNc1 + tc * stepC;
          const mr2 = mr1 + stepR - 1;
          const mc2 = mc1 + stepC - 1;
          let txt = "";
          let cellSt = structuredClone(baseStyle);
          if (mergeBefore) {
            if (tr === 0 && tc === 0) txt = joinedSelTexts.join(" ");
          } else {
            const srcR = sel.r1 + Math.floor(tr / splitR);
            const srcC = sel.c1 + Math.floor(tc / splitC);
            const srcCell = oldCells[`${srcR},${srcC}`];
            if (srcCell?.style) cellSt = { ...cellSt, ...structuredClone(srcCell.style) };
            if (tr % splitR === 0 && tc % splitC === 0) {
              txt = String(srcCell?.display ?? srcCell?.value ?? "");
            }
          }
          newCells[`${mr1},${mc1}`] = { display: txt, value: txt, style: cellSt };
          if (mr2 > mr1 || mc2 > mc1) {
            newMerges.push({ r1: mr1, c1: mc1, r2: mr2, c2: mc2 });
          }
        }
      }

      // 3. 按比例平分列宽与行高（保持整表宽度不变、无滚动条）
      if (g.colWidths && Object.keys(g.colWidths).length > 0) {
        const nextCW = {};
        const defW = Math.max(48, Math.round(600 / Math.max(1, g.cols)));
        for (let c = 0; c < g.cols; c++) {
          const [nc1, nc2] = cMap[c];
          const span = nc2 - nc1 + 1;
          const oldW = Math.max(36, Number(g.colWidths[String(c)] || defW));
          const partW = Math.max(24, Math.floor(oldW / span));
          for (let nc = nc1; nc <= nc2; nc++) nextCW[String(nc)] = partW;
        }
        g.colWidths = nextCW;
      } else if (mulC > 1) {
        // 原无自定义列宽时，按等宽基准切分保证其它未拆分列宽视觉不变
        const geo = this._getLayoutGeometry(this.config?.page);
        const contentW = Math.max(200, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
        const totalW = Number(blk.w || 0) > 0 ? Math.min(contentW, Number(blk.w)) : contentW;
        const baseColW = Math.max(36, Math.round(totalW / Math.max(1, g.cols)));
        const nextCW = {};
        for (let c = 0; c < g.cols; c++) {
          const [nc1, nc2] = cMap[c];
          const span = nc2 - nc1 + 1;
          const partW = Math.max(24, Math.floor(baseColW / span));
          for (let nc = nc1; nc <= nc2; nc++) nextCW[String(nc)] = partW;
        }
        g.colWidths = nextCW;
      }

      if (g.rowHeights && Object.keys(g.rowHeights).length > 0) {
        const nextRH = {};
        for (let r = 0; r < g.rows; r++) {
          const oldH = Number(g.rowHeights[String(r)] || 0);
          if (oldH > 0) {
            const [nr1, nr2] = rMap[r];
            const span = nr2 - nr1 + 1;
            const partH = Math.max(22, Math.floor(oldH / span));
            for (let nr = nr1; nr <= nr2; nr++) nextRH[String(nr)] = partH;
          }
        }
        g.rowHeights = nextRH;
      }

      g.rows = newRows;
      g.cols = newCols;
      g.cells = newCells;
      g.merges = newMerges;
      this._stblSel = { bid, r1: selNr1, c1: selNc1, r2: selNr1 + stepR - 1, c2: selNc1 + stepC - 1, mode: "cell" };
      this._activeStblCell = { bid, r: selNr1, c: selNc1 };
      showToast(`已拆分为 ${targetR} 行 × ${targetC} 列`, "ok");
    } else if (act === "splitTable") {
      if (sel.r1 <= 0 || sel.r1 >= g.rows) return;
      const splitR = sel.r1;
      const topCells = {};
      const botCells = {};
      Object.entries(g.cells || {}).forEach(([k, v]) => {
        const [r, c] = k.split(",").map(Number);
        if (r < splitR) topCells[k] = v;
        else botCells[`${r - splitR},${c}`] = structuredClone(v);
      });
      const botRowHeights = {};
      if (g.rowHeights && typeof g.rowHeights === "object") {
        Object.entries(g.rowHeights).forEach(([rk, rv]) => {
          const rn = Number(rk);
          if (rn >= splitR) botRowHeights[String(rn - splitR)] = rv;
        });
      }
      const botGrid = {
        rows: g.rows - splitR,
        cols: g.cols,
        cells: botCells,
        merges: (g.merges || []).filter((m) => m.r1 >= splitR).map((m) => ({ ...m, r1: m.r1 - splitR, r2: m.r2 - splitR })),
        colWidths: g.colWidths ? structuredClone(g.colWidths) : undefined,
        rowHeights: Object.keys(botRowHeights).length ? botRowHeights : undefined,
        tblStyle: g.tblStyle || "grid",
        tblStyleKey: g.tblStyleKey || g.tblStyle || "grid",
        styleOpts: g.styleOpts ? structuredClone(g.styleOpts) : undefined,
        repeatHeader: Boolean(g.repeatHeader),
      };
      g.cells = topCells;
      g.rows = splitR;
      g.merges = (g.merges || []).filter((m) => m.r2 < splitR);
      if (g.rowHeights && typeof g.rowHeights === "object") {
        Object.keys(g.rowHeights).forEach((rk) => { if (Number(rk) >= splitR) delete g.rowHeights[rk]; });
      }
      const newTbl = {
        id: `b_tbl_${Date.now().toString(36)}`,
        type: "table",
        title: "",
        datasetCode: "",
        align: blk.align || "left",
        layoutMode: blk.layoutMode || "inline",
        w: Number(blk.w || 0),
        columns: Array.from({ length: botGrid.cols }, (_, ci) => botGrid.cells[`0,${ci}`]?.display || ""),
        staticGrid: botGrid,
        maxRows: botGrid.rows,
      };
      this.config.blocks.splice(blkIdx + 1, 0, newTbl);
      this._stblSel = null;
      showToast("已拆分为上下两表", "ok");
    } else if (act === "clearCells") {
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          if (g.cells[k]) g.cells[k] = { ...g.cells[k], display: "", value: "", html: "" };
        }
      }
    } else if (act === "align9") {
      const [al, val] = String(extra || "left|middle").split("|");
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          g.cells[k] = { ...prev, style: { ...(prev.style || { border: true }), align: al, valign: val } };
        }
      }
    } else if (act === "bold" || act === "italic" || act === "center" || act === "tint" || act === "shade" || act === "clearFmt") {
      const firstSt = g.cells[`${sel.r1},${sel.c1}`]?.style || {};
      const nextBold = !firstSt.bold;
      const nextItalic = !firstSt.italic;
      const nextAlign = firstSt.align === "center" ? "left" : "center";
      const nextBg = act === "shade" ? extra : (firstSt.bg ? "" : "#EFF6FF");
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          const st = act === "clearFmt" ? { border: true } : { ...(prev.style || { border: true }) };
          if (act === "bold") st.bold = nextBold;
          else if (act === "italic") st.italic = nextItalic;
          else if (act === "center") st.align = nextAlign;
          else if (act === "tint" || act === "shade") st.bg = nextBg;
          g.cells[k] = { ...prev, style: st };
        }
      }
    } else if (act === "setTextColor") {
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          g.cells[k] = { ...prev, style: { ...(prev.style || { border: true }), color: extra || "" } };
        }
      }
    } else if (act === "setBorder") {
      // 对当前选区（单格/行/列/矩形区域/整表）精准设置 Word 框线：mode|color|style|width
      const [bMode, bCol, bStyRaw, bWVal] = String(extra || "all|#334155").split("|");
      const useCol = bCol || "#334155";
      const useSty = bStyRaw || "thin";
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          const st = { ...(prev.style || { border: true }) };
          if (bCol) st.borderColor = useCol;
          if (bWVal) st.borderWidth = bWVal;
          if (bMode === "all") {
            st.borderTop = useSty; st.borderBottom = useSty; st.borderLeft = useSty; st.borderRight = useSty;
          } else if (bMode === "none") {
            st.borderTop = "none"; st.borderBottom = "none"; st.borderLeft = "none"; st.borderRight = "none";
          } else if (bMode === "outer" || bMode === "thickOuter") {
            const wv = bMode === "thickOuter" ? "thick" : useSty;
            if (r === sel.r1) st.borderTop = wv;
            if (r === sel.r2) st.borderBottom = wv;
            if (c === sel.c1) st.borderLeft = wv;
            if (c === sel.c2) st.borderRight = wv;
          } else if (bMode === "inner") {
            if (r > sel.r1) st.borderTop = useSty;
            if (r < sel.r2) st.borderBottom = useSty;
            if (c > sel.c1) st.borderLeft = useSty;
            if (c < sel.c2) st.borderRight = useSty;
          } else if (bMode === "top") {
            if (r === sel.r1) st.borderTop = useSty;
          } else if (bMode === "bottom") {
            if (r === sel.r2) st.borderBottom = useSty;
          } else if (bMode === "left") {
            if (c === sel.c1) st.borderLeft = useSty;
          } else if (bMode === "right") {
            if (c === sel.c2) st.borderRight = useSty;
          }
          g.cells[k] = { ...prev, style: st };
        }
      }
    } else if (act === "tblStyle") {
      const order = ["grid", "three_line", "borderless"];
      const cur = order.indexOf(g.tblStyle || "grid");
      g.tblStyle = order[(cur + 1) % order.length];
      g.tblStyleKey = g.tblStyle;
      showToast(g.tblStyle === "three_line" ? "三线表" : g.tblStyle === "borderless" ? "无边框表" : "标准全框表", "info");
    } else if (act === "setTblStyle") {
      const preset = extra || "grid";
      g.tblStyleKey = preset;
      g.tblStyle = preset === "three_line" || preset === "borderless" ? preset : "grid";
      const clearCellBdrs = g.tblStyle === "three_line" || g.tblStyle === "borderless";
      const themeBorderCol = { zebra: "#334155", header_accent: "#475569", green_grid: "#047857" }[preset] || "#334155";
      if (!g.styleOpts || typeof g.styleOpts !== "object") g.styleOpts = {};
      if (preset === "zebra" || preset === "green_grid") {
        g.styleOpts.headerRow = true;
        g.styleOpts.bandedRows = true;
      } else if (preset === "header_accent") {
        g.styleOpts.headerRow = true;
        g.styleOpts.bandedRows = false;
      } else if (preset === "grid" || preset === "borderless") {
        g.styleOpts.headerRow = false;
        g.styleOpts.bandedRows = false;
      }
      for (let r = 0; r < g.rows; r++) {
        for (let c = 0; c < g.cols; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          const st = { ...(prev.style || { border: true }) };
          if (clearCellBdrs) {
            delete st.borderTop; delete st.borderBottom; delete st.borderLeft; delete st.borderRight;
          } else {
            st.border = true;
            st.borderTop = "thin"; st.borderBottom = "thin"; st.borderLeft = "thin"; st.borderRight = "thin";
            st.borderColor = themeBorderCol;
            delete st.borderWidth;
          }
          // 清理历史主题硬编码底色，让样式库主题类与 6 项 styleOpts 无冲突协同
          if (["#1E3A8A", "#334155", "#059669", "#F8FAFC", "#ECFDF5"].includes(String(st.bg || "").toUpperCase())) {
            st.bg = "";
            if (String(st.color || "").toUpperCase() === "#FFFFFF") st.color = "";
          }
          g.cells[k] = { ...prev, style: st };
        }
      }
    } else if (act === "setDiagonal") {
      let diagObj = null;
      try { diagObj = JSON.parse(String(extra || "{}")); } catch { diagObj = null; }
      const k = `${sel.r1},${sel.c1}`;
      const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
      if (!diagObj || diagObj.mode === "none") {
        delete prev.diagonal;
        g.cells[k] = { ...prev };
      } else {
        const dTxt = [diagObj.topRight, diagObj.mid, diagObj.bottomLeft].filter(Boolean).join(" / ");
        g.cells[k] = { ...prev, diagonal: diagObj, display: dTxt, value: dTxt };
        delete g.cells[k].html;
      }
    } else if (act === "setNumFmt") {
      const fmt = String(extra || "");
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          prev.numFmt = fmt;
          if (!prev.formula) {
            const rawV = String(prev.value ?? prev.display ?? "");
            prev.display = formatTableCellNumber(rawV, fmt);
          }
          delete prev.html;
          g.cells[k] = { ...prev };
        }
      }
    } else if (act === "setStyleOpt") {
      const [optKey, optVal] = String(extra || "").split("|");
      if (optKey) {
        if (!g.styleOpts || typeof g.styleOpts !== "object") g.styleOpts = {};
        g.styleOpts[optKey] = optVal === "1" || optVal === "true";
      }
    } else if (act === "toggleTextDir") {
      const firstSt = g.cells[`${sel.r1},${sel.c1}`]?.style || {};
      const nextDir = firstSt.writingMode === "vertical-rl" ? "horizontal-tb" : "vertical-rl";
      for (let r = sel.r1; r <= sel.r2; r++) {
        for (let c = sel.c1; c <= sel.c2; c++) {
          const k = `${r},${c}`;
          const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
          g.cells[k] = { ...prev, style: { ...(prev.style || { border: true }), writingMode: nextDir } };
        }
      }
    } else if (act === "autoFitWindow") {
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(200, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const isFloat = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
      blk.w = isFloat ? contentW : 0;
      delete g.colWidths;
    } else if (act === "autoFitContent") {
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(200, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const colWs = {};
      let totalW = 0;
      for (let c = 0; c < g.cols; c++) {
        let maxLen = 4;
        for (let r = 0; r < g.rows; r++) {
          const t0 = String(g.cells?.[`${r},${c}`]?.display ?? g.cells?.[`${r},${c}`]?.value ?? "").trim();
          maxLen = Math.max(maxLen, t0.length);
        }
        const cw = Math.max(54, Math.min(220, Math.round(maxLen * 13 + 22)));
        colWs[String(c)] = cw;
        totalW += cw;
      }
      if (totalW > contentW) {
        const scale = contentW / totalW;
        for (let c = 0; c < g.cols; c++) colWs[String(c)] = Math.max(36, Math.floor(colWs[String(c)] * scale));
        totalW = contentW;
      }
      g.colWidths = colWs;
      const isFloat = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
      blk.w = !isFloat && totalW >= contentW - 1 ? 0 : Math.round(totalW);
    } else if (act === "fixedColWidth") {
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(200, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const curW = Number(blk.w || 0) > 0 ? Math.min(contentW, Number(blk.w)) : contentW;
      const eachW = Math.max(42, Math.floor(curW / Math.max(1, g.cols)));
      g.colWidths = {};
      for (let c = 0; c < g.cols; c++) g.colWidths[String(c)] = eachW;
      blk.w = Math.min(contentW, eachW * g.cols);
    } else if (act === "distCols") {
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(200, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx - 12));
      const eachW = Math.max(48, Math.floor(contentW / Math.max(1, g.cols)));
      g.colWidths = {};
      for (let c = 0; c < g.cols; c++) g.colWidths[String(c)] = eachW;
    } else if (act === "distRows") {
      delete g.rowHeights;
      blk.height = 0;
    } else if (act === "autoFit") {
      delete g.colWidths;
      blk.w = 0;
    } else if (act === "toggleRepeatHeader") {
      g.repeatHeader = g.repeatHeader === true ? false : true;
      showToast(g.repeatHeader ? "已开启跨页重复表头（打印与 Word 导出同步生效）" : "已关闭跨页重复表头", "ok");
    } else if (act === "toggleHeaderRow") {
      const hasHdr = Boolean(g.cells["0,0"]?.style?.bg);
      for (let c = 0; c < g.cols; c++) {
        const k = `0,${c}`;
        const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
        g.cells[k] = { ...prev, style: { ...(prev.style || { border: true }), bold: !hasHdr, bg: hasHdr ? "" : "#EFF6FF" } };
      }
    } else if (act === "sortAsc" || act === "sortDesc") {
      if (g.rows <= 2) return;
      const col = sel.c1;
      const startRow = g.rows > 1 ? 1 : 0;
      const rowsData = [];
      for (let r = startRow; r < g.rows; r++) {
        const rowCells = [];
        for (let c = 0; c < g.cols; c++) rowCells.push(structuredClone(g.cells[`${r},${c}`] || { display: "", value: "", style: { border: true } }));
        rowsData.push({ key: String(rowCells[col]?.display ?? rowCells[col]?.value ?? "").trim(), cells: rowCells });
      }
      const dir = act === "sortDesc" ? -1 : 1;
      rowsData.sort((a, b) => {
        const na = Number(a.key.replace(/[,¥$￥%\s]/g, ""));
        const nb = Number(b.key.replace(/[,¥$￥%\s]/g, ""));
        if (a.key !== "" && b.key !== "" && Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * dir;
        return a.key.localeCompare(b.key, "zh-CN") * dir;
      });
      rowsData.forEach((rd, idx) => {
        rd.cells.forEach((cellObj, c) => {
          g.cells[`${startRow + idx},${c}`] = cellObj;
        });
      });
    } else if (act === "insertFormula") {
      const fExpr = String(extra || "=SUM(ABOVE)").trim().toUpperCase();
      const k = `${sel.r1},${sel.c1}`;
      const prev = g.cells[k] || { display: "", value: "", style: { border: true } };
      g.cells[k] = { ...prev, formula: fExpr, value: fExpr, style: { ...(prev.style || { border: true }), bold: true, align: prev.style?.align || "right" } };
      delete g.cells[k].html;
    }

    this._recalcStaticTableFormulas(blk);
    blk.columns = Array.from({ length: g.cols }, (_, ci) => g.cells[`0,${ci}`]?.display || "");
    blk.maxRows = g.rows;
    const visualOnlyActs = new Set([
      "setStyleOpt", "setTblStyle", "tblStyle", "setBorder", "shade", "tint",
      "bold", "italic", "center", "align9", "setTextColor", "toggleTextDir",
      "clearFmt", "clearCells", "setDiagonal", "setNumFmt", "insertFormula",
    ]);
    if (visualOnlyActs.has(act)) {
      this._patchStaticTableDOM(bid);
    } else {
      this.renderStage();
    }
  }

  /** 重算静态表格中所有公式（兼容 ABOVE/LEFT 与 A1 坐标区间 + 安全四则运算，并支持 numFmt 格式化） */
  _recalcStaticTableFormulas(blk) {
    const g = blk?.staticGrid;
    if (!g || !g.cells) return;
    const rows = Number(g.rows || 0);
    const cols = Number(g.cols || 0);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const k = `${r},${c}`;
        const cell = g.cells[k];
        if (!cell) continue;
        const fRaw = String(cell.formula || (String(cell.value ?? "").trim().startsWith("=") ? cell.value : "")).trim();
        if (!fRaw.startsWith("=")) continue;
        const ans = evalStaticTableFormula(fRaw, g, r, c);
        if (ans !== null) {
          cell.formula = fRaw;
          cell.display = formatTableCellNumber(ans, cell.numFmt || "");
          cell.value = fRaw;
          delete cell.html;
        }
      }
    }
  }

  /** 弹出 Word 风格形状专属右键菜单（支持快速填充、轮廓颜色/线型/粗细、环绕层叠、旋转与打开设置形状格式弹窗） */
  _showShapeContextMenu(x, y, bid) {
    const menu = document.getElementById("docContextMenu");
    const blkIdx = (this.config?.blocks || []).findIndex((b) => b.id === bid);
    const blk = blkIdx >= 0 ? this.config.blocks[blkIdx] : null;
    if (!menu || !blk || blk.type !== "shape") return;
    const sMeta = getShapeMeta(blk.shapeType || "rect");
    const item = (act, label, kbd = "", disabled = false, danger = false, extra = "") =>
      `<button type="button" class="ctx-item ${danger ? "danger" : ""}" data-shp-ctx="${act}"${extra !== "" ? ` data-shp-extra="${esc(extra)}"` : ""}${disabled ? " disabled" : ""}><span>${label}</span>${kbd ? `<span class="ctx-kbd">${kbd}</span>` : ""}</button>`;
    const sub = (label, childrenHtml) =>
      `<div class="ctx-sub"><div class="ctx-item ctx-sub-trigger"><span>${label}</span><span class="ctx-arrow">▸</span></div><div class="ctx-submenu">${childrenHtml}</div></div>`;
    const sep = `<div class="ctx-sep"></div>`;

    const swDot = (c) => `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px;background:${c === "none" ? "transparent" : c};border:1px solid #94A3B8;"></span>`;
    menu.innerHTML = [
      !sMeta.lineOnly ? item("editText", "编辑文字") : "",
      item("changeShape", "更改形状 (151种)...", ""),
      item("formatModal", "设置形状格式...", ""),
      sep,
      item("cut", "剪切", "Ctrl+X"),
      item("copy", "复制", "Ctrl+C"),
      item("dup", "原位再制", "Ctrl+D"),
      sep,
      sub("形状填充", [
        item("fill", `${swDot("none")}无填充（透明）`, "", false, false, "none"),
        item("fill", `${swDot("#EFF6FF")}浅蓝`, "", false, false, "#EFF6FF"),
        item("fill", `${swDot("#FFFFFF")}纯白`, "", false, false, "#FFFFFF"),
        item("fill", `${swDot("#F1F5F9")}浅灰`, "", false, false, "#F1F5F9"),
        item("fill", `${swDot("#FEF9C3")}淡黄`, "", false, false, "#FEF9C3"),
        item("fill", `${swDot("#ECFDF5")}淡绿`, "", false, false, "#ECFDF5"),
        item("fill", `${swDot("#FEF2F2")}淡红`, "", false, false, "#FEF2F2"),
        item("fill", `${swDot("#2563EB")}主题蓝`, "", false, false, "#2563EB"),
      ].join("")),
      sub("形状轮廓", [
        item("strokeStyle", "无轮廓", "", false, false, "none"),
        sep,
        item("strokeColor", `${swDot("#2563EB")}主题蓝`, "", false, false, "#2563EB"),
        item("strokeColor", `${swDot("#0F172A")}深黑`, "", false, false, "#0F172A"),
        item("strokeColor", `${swDot("#64748B")}中灰`, "", false, false, "#64748B"),
        item("strokeColor", `${swDot("#DC2626")}警戒红`, "", false, false, "#DC2626"),
        item("strokeColor", `${swDot("#16A34A")}翠绿`, "", false, false, "#16A34A"),
        item("strokeColor", `${swDot("#D97706")}琥珀橙`, "", false, false, "#D97706"),
        sep,
        item("strokeStyle", "实线", "", false, false, "solid"),
        item("strokeStyle", "虚线", "", false, false, "dashed"),
        item("strokeStyle", "点线", "", false, false, "dotted"),
        sep,
        item("strokeWidth", "细线 (1px)", "", false, false, "1"),
        item("strokeWidth", "标准 (2px)", "", false, false, "2"),
        item("strokeWidth", "加粗 (3px)", "", false, false, "3"),
        item("strokeWidth", "特粗 (4px)", "", false, false, "4"),
      ].join("")),
      sub("环绕与层叠", WORD_LAYOUT_OPTIONS.map((o) =>
        item("layout", `${(blk.layoutMode || "inline") === o.mode ? "✓ " : ""}${t("doc.wrap." + o.mode)}`, "", false, false, o.mode)
      ).join("")),
      sub("旋转", [
        item("rotateDelta", "向右旋转 90°", "", false, false, "90"),
        item("rotateDelta", "向左旋转 90°", "", false, false, "-90"),
        item("rotateSet", "重置角度 (0°)", "", false, false, "0"),
      ].join("")),
      sep,
      item("del", "删除形状", "Del", false, true),
    ].filter(Boolean).join("");

    menu.classList.add("open");
    const mw = menu.offsetWidth || 196;
    const mh = Math.min(menu.offsetHeight || 360, window.innerHeight - 16);
    const left = Math.min(x, window.innerWidth - mw - 8);
    const top = Math.min(y, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(6, left)}px`;
    menu.style.top = `${Math.max(6, top)}px`;
    const flipLeft = left + mw + 190 > window.innerWidth;
    menu.querySelectorAll(".ctx-sub").forEach((s) => {
      s.classList.toggle("flip-left", flipLeft);
      s.onmouseenter = () => {
        const sm = s.querySelector(".ctx-submenu");
        if (!sm) return;
        const r = s.getBoundingClientRect();
        const estH = sm.children.length * 28 + 14;
        sm.style.top = r.top + estH > window.innerHeight - 8 ? `${Math.max(-r.top + 8, window.innerHeight - 8 - r.top - estH)}px` : "-4px";
      };
    });

    menu.onclick = async (ev) => {
      const btn = ev.target.closest("[data-shp-ctx]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.shpCtx;
      const extra = btn.dataset.shpExtra ?? "";
      this._hideContextMenu();
      const stage = document.getElementById("docStageViewport");
      if (act === "editText") {
        const lbl = stage?.querySelector(`.doc-shape-lbl[data-edit-box="${CSS.escape(bid)}"]`);
        if (lbl) {
          lbl.focus();
          const sel = window.getSelection();
          const rng = document.createRange();
          rng.selectNodeContents(lbl);
          rng.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(rng);
        }
        return;
      }
      if (act === "changeShape") {
        openQuickFormModal({
          title: "无损更改矢量形状（保留尺寸、颜色与文字）",
          confirmText: "应用形状",
          fields: [
            {
              name: "shapeType",
              label: "目标形状 (151种)",
              type: "select",
              value: blk.shapeType || "rect",
              options: DOC_SHAPE_GROUPS.flatMap((g) => g.items.map((it) => ({ value: it.id, label: `${g.group} · ${it.name}` }))),
            },
          ],
          onConfirm: (vals) => {
            if (!vals.shapeType || vals.shapeType === blk.shapeType) return;
            this._pushUndo();
            blk.shapeType = vals.shapeType;
            this.renderCanvas();
            showToast(`已切换形状为：${getShapeMeta(vals.shapeType).name}`, "ok");
          },
        });
        return;
      }
      if (act === "formatModal") {
        this._openShapeFormatModal(bid);
        return;
      }
      if (act === "copy") { await this._writeDocClipboard(false, null); return; }
      if (act === "cut") { await this._writeDocClipboard(true, null); return; }
      if (act === "dup") { this._handleBlockAction("dup", blkIdx); return; }
      if (act === "del") { this._handleBlockAction("del", blkIdx); return; }

      this._pushUndo();
      if (act === "fill") {
        blk.bg = extra;
      } else if (act === "strokeColor") {
        blk.borderColor = extra;
        if (blk.borderStyle === "none" || Number(blk.borderWidth) === 0) {
          blk.borderStyle = "solid";
          blk.borderWidth = 2;
        }
      } else if (act === "strokeStyle") {
        blk.borderStyle = extra;
        if (extra === "none") blk.borderWidth = 0;
        else if (!Number(blk.borderWidth)) blk.borderWidth = 2;
      } else if (act === "strokeWidth") {
        blk.borderWidth = Number(extra) || 2;
        if (blk.borderStyle === "none") blk.borderStyle = "solid";
      } else if (act === "layout") {
        this._applyBlockLayoutMode(blk, extra, stage);
      } else if (act === "rotateDelta" || act === "rotateSet") {
        const prevRot = ((Number(blk.rotate || 0) % 360) + 360) % 360;
        const nextRot = act === "rotateDelta" ? (prevRot + Number(extra) + 360) % 360 : ((Number(extra) || 0) % 360 + 360) % 360;
        const prevVert = prevRot === 90 || prevRot === 270;
        const nextVert = nextRot === 90 || nextRot === 270;
        if (prevVert !== nextVert) {
          const oldW = Number(blk.w || sMeta.defW || 180);
          const oldH = Number(blk.height || sMeta.defH || 76);
          const cx = Number(blk.x ?? 36) + oldW / 2;
          const cy = Number(blk.y ?? 80) + oldH / 2;
          blk.w = oldH;
          blk.height = oldW;
          if (blk.layoutMode === "float_front" || blk.layoutMode === "float_back") {
            const cl = this._clampDocBlockBounds(blk, { x: Math.round(cx - blk.w / 2), y: Math.round(cy - blk.height / 2), w: blk.w, h: blk.height });
            blk.x = cl.x;
            blk.y = cl.y;
            blk.w = cl.w;
          }
        }
        blk.rotate = nextRot;
      }
      this.selectedBlockId = blk.id;
      this.renderStage();
      this.renderProps();
    };
  }

  /** 打开 Word 风格「设置形状格式」实时预览配置弹窗（样式/填充/轮廓/文字/尺寸与旋转） */
  _openShapeFormatModal(bid) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid && b.type === "shape");
    if (!blk) return;
    document.getElementById("docShapeFmtModal")?.remove();

    const sMeta = getShapeMeta(blk.shapeType || "rect");
    const isNoFill = blk.bg === "none" || blk.bg === "transparent";
    const curFill = isNoFill ? "#EFF6FF" : (blk.bg || "#EFF6FF");
    const curBorder = blk.borderColor && blk.borderColor !== "none" ? blk.borderColor : "#2563EB";
    const curBorderStyle = blk.borderStyle || (Number(blk.borderWidth) === 0 ? "none" : "solid");
    const curBorderW = Number(blk.borderWidth ?? 2);
    const curOpacity = Math.round((blk.opacity ?? 1) * 100);
    const shapeOpts = DOC_SHAPE_FLAT.map((it) => `<option value="${esc(it.id)}" ${it.id === sMeta.id ? "selected" : ""}>${esc(it.name)}</option>`).join("");
    const layoutOpts = WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${(blk.layoutMode || "inline") === o.mode ? "selected" : ""}>${esc(t("doc.wrap." + o.mode))}</option>`).join("");

    const mask = document.createElement("div");
    mask.id = "docShapeFmtModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:620px;max-width:95vw;">
        <div class="modal-head">
          <h3>设置形状格式</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sfClose" title="关闭">✕</button>
        </div>
        <div class="modal-body" style="display:grid;grid-template-columns:210px 1fr;gap:12px;align-items:start;">
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div id="sfPreviewBox" style="height:190px;border:1px solid var(--border-color);border-radius:6px;background:repeating-conic-gradient(var(--bg-subtle) 0% 25%, var(--bg-surface) 0% 50%) 50% / 14px 14px;display:flex;align-items:center;justify-content:center;padding:12px;overflow:hidden;"></div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
              <label style="font-size:11px;color:var(--text-secondary);">宽 (px)<input type="number" class="ctrl-input mono" id="sfW" value="${Number(blk.w || sMeta.defW || 180)}" min="40" max="900" style="width:100%;height:26px;margin-top:2px;"/></label>
              <label style="font-size:11px;color:var(--text-secondary);">高 (px)<input type="number" class="ctrl-input mono" id="sfH" value="${Number(blk.height || sMeta.defH || 76)}" min="24" max="700" style="width:100%;height:26px;margin-top:2px;"/></label>
            </div>
          </div>
          <div class="prop-grid" style="grid-template-columns:72px 1fr;gap:6px 8px;align-items:center;">
            <label>形状样式</label>
            <select class="ctrl-select" id="sfType" style="height:26px;">${shapeOpts}</select>
            <label>填充背景</label>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="color" id="sfBg" value="${curFill}" style="width:34px;height:26px;padding:1px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-surface);" ${isNoFill ? "disabled" : ""}/>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;"><input type="checkbox" id="sfNoFill" ${isNoFill ? "checked" : ""}/> 无填充</label>
              <span class="mono" style="margin-left:auto;font-size:11px;color:var(--text-secondary);">透明 <span id="sfOpLbl">${curOpacity}%</span></span>
              <input type="range" id="sfOpacity" min="15" max="100" value="${curOpacity}" style="width:72px;"/>
            </div>
            <label>边框轮廓</label>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="color" id="sfBdrCol" value="${curBorder}" style="width:34px;height:26px;padding:1px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-surface);"/>
              <select class="ctrl-select" id="sfBdrStyle" style="height:26px;flex:1;">
                <option value="solid" ${curBorderStyle === "solid" ? "selected" : ""}>实线</option>
                <option value="dashed" ${curBorderStyle === "dashed" ? "selected" : ""}>虚线</option>
                <option value="dotted" ${curBorderStyle === "dotted" ? "selected" : ""}>点线</option>
                <option value="none" ${curBorderStyle === "none" ? "selected" : ""}>无边框</option>
              </select>
              <input type="number" class="ctrl-input mono" id="sfBdrW" value="${curBorderW}" min="0" max="10" style="width:58px;height:26px;" title="边框粗细 (px)"/>
            </div>
            <label>内部文字</label>
            <input type="text" class="ctrl-input" id="sfText" value="${esc(blk.text || "")}" placeholder="形状文字（可选）" style="height:26px;"/>
            <label>文字样式</label>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="color" id="sfTxtCol" value="${blk.color || "#1E3A8A"}" style="width:34px;height:26px;padding:1px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-surface);"/>
              <input type="number" class="ctrl-input mono" id="sfFontSz" value="${Number(blk.fontSize || 13)}" min="10" max="48" style="width:58px;height:26px;" title="字号"/>
              <label style="display:inline-flex;align-items:center;gap:3px;font-size:11.5px;cursor:pointer;"><input type="checkbox" id="sfBold" ${blk.bold ? "checked" : ""}/> <b>B</b></label>
              <label style="display:inline-flex;align-items:center;gap:3px;font-size:11.5px;cursor:pointer;"><input type="checkbox" id="sfItalic" ${blk.italic ? "checked" : ""}/> <i>I</i></label>
              <select class="ctrl-select" id="sfTxtAlign" style="height:26px;width:64px;margin-left:auto;">
                <option value="left" ${blk.textAlign === "left" ? "selected" : ""}>居左</option>
                <option value="center" ${!blk.textAlign || blk.textAlign === "center" ? "selected" : ""}>居中</option>
                <option value="right" ${blk.textAlign === "right" ? "selected" : ""}>居右</option>
              </select>
            </div>
            <label>旋转/环绕</label>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="number" class="ctrl-input mono" id="sfRot" value="${Number(blk.rotate || 0)}" min="0" max="360" style="width:68px;height:26px;" title="旋转角度 (°)"/>
              <select class="ctrl-select" id="sfLayout" style="height:26px;flex:1;">${layoutOpts}</select>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" id="sfCancel">取消</button>
          <button type="button" class="btn btn-primary" id="sfOk">确定</button>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const readDraft = () => {
      const noFill = mask.querySelector("#sfNoFill").checked;
      const bdrStyle = mask.querySelector("#sfBdrStyle").value;
      return {
        shapeType: mask.querySelector("#sfType").value,
        bg: noFill ? "none" : mask.querySelector("#sfBg").value,
        opacity: Math.max(0.15, Math.min(1, Number(mask.querySelector("#sfOpacity").value || 100) / 100)),
        borderColor: mask.querySelector("#sfBdrCol").value,
        borderStyle: bdrStyle,
        borderWidth: bdrStyle === "none" ? 0 : Math.max(1, Number(mask.querySelector("#sfBdrW").value || 2)),
        text: mask.querySelector("#sfText").value,
        color: mask.querySelector("#sfTxtCol").value,
        fontSize: Math.max(10, Math.min(48, Number(mask.querySelector("#sfFontSz").value || 13))),
        bold: mask.querySelector("#sfBold").checked,
        italic: mask.querySelector("#sfItalic").checked,
        textAlign: mask.querySelector("#sfTxtAlign").value,
        w: Math.max(40, Number(mask.querySelector("#sfW").value || 180)),
        height: Math.max(24, Number(mask.querySelector("#sfH").value || 76)),
        rotate: ((Number(mask.querySelector("#sfRot").value || 0) % 360) + 360) % 360,
        layoutMode: mask.querySelector("#sfLayout").value,
      };
    };

    const paintPreview = () => {
      const d = readDraft();
      mask.querySelector("#sfBg").disabled = d.bg === "none";
      mask.querySelector("#sfOpLbl").textContent = `${Math.round(d.opacity * 100)}%`;
      const pw = Math.min(176, Math.max(60, Math.round(d.w * Math.min(1, 176 / d.w, 150 / d.height))));
      const ph = Math.min(150, Math.max(28, Math.round(d.height * Math.min(1, 176 / d.w, 150 / d.height))));
      const pv = mask.querySelector("#sfPreviewBox");
      const meta = getShapeMeta(d.shapeType);
      const svg = renderDocShapeSvg({ ...d, h: ph, w: pw, showText: false });
      const tCss = `color:${d.color};font-size:${Math.min(20, d.fontSize)}px;text-align:${d.textAlign};${d.bold ? "font-weight:700;" : ""}${d.italic ? "font-style:italic;" : ""}`;
      pv.innerHTML = `<div style="position:relative;width:${pw}px;height:${ph}px;display:flex;align-items:center;justify-content:center;">${svg}${!meta.lineOnly && d.text ? `<span style="position:relative;z-index:2;width:100%;padding:0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${tCss}">${esc(d.text)}</span>` : ""}</div>`;
    };

    mask.querySelectorAll("input, select").forEach((el) => {
      el.addEventListener("input", paintPreview);
      el.addEventListener("change", paintPreview);
    });
    paintPreview();

    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sfClose").onclick = close;
    mask.querySelector("#sfCancel").onclick = close;
    mask.querySelector("#sfOk").onclick = () => {
      const d = readDraft();
      this._pushUndo();
      const prevMode = blk.layoutMode || "inline";
      Object.assign(blk, {
        shapeType: d.shapeType,
        bg: d.bg,
        opacity: d.opacity,
        borderColor: d.borderColor,
        borderStyle: d.borderStyle,
        borderWidth: d.borderWidth,
        text: d.text,
        color: d.color,
        fontSize: d.fontSize,
        bold: d.bold,
        italic: d.italic,
        textAlign: d.textAlign,
        w: d.w,
        height: d.height,
        rotate: d.rotate,
      });
      if (d.layoutMode !== prevMode) {
        this._applyBlockLayoutMode(blk, d.layoutMode, document.getElementById("docStageViewport"));
      } else {
        const cl = this._clampDocBlockBounds(blk);
        if (d.layoutMode === "float_front" || d.layoutMode === "float_back") {
          blk.x = cl.x; blk.y = cl.y; blk.w = cl.w;
        } else if (cl.w > 0) {
          blk.w = cl.w;
        }
      }
      this.selectedBlockId = blk.id;
      close();
      this.renderStage();
      this.renderProps();
    };
  }

  _showContextMenu(x, y) {
    const menu = document.getElementById("docContextMenu");
    if (!menu || !this.config) return;
    const blk = this.selectedBlock;
    const hasTarget = Boolean(blk);
    const idx = blk ? this.config.blocks.findIndex((b) => b.id === blk.id) : -1;
    const selTxt = window.getSelection()?.toString() || "";
    const flowCnt = this._getSelectedFlowNodes().length;

    const item = (act, label, shortcut = "", disabled = false, danger = false) =>
      `<button class="ctx-item ${danger ? "danger" : ""}" data-dctx="${act}" ${disabled ? "disabled" : ""}><span>${label}</span>${shortcut ? `<span class="ctx-kbd">${shortcut}</span>` : ""}</button>`;
    const sub = (label, childrenHtml) =>
      `<div class="ctx-sub"><div class="ctx-item ctx-sub-trigger"><span>${label}</span><span class="ctx-arrow">▸</span></div><div class="ctx-submenu">${childrenHtml}</div></div>`;
    const sep = `<div class="ctx-sep"></div>`;

    const copyLbl = selTxt ? "复制选中文字" : "复制本段";
    const cutLbl = selTxt ? "剪切选中文字" : "剪切本段";
    const scopeHint = flowCnt > 1 ? ` (${flowCnt}段)` : "";

    const isAtomBlk = Boolean(blk && !TEXT_FLOW_TYPES.has(blk.type));
    const supportsLayout = Boolean(blk && ["chart", "report", "table", "textbox", "shape"].includes(blk.type));
    const supportsModalEdit = Boolean(blk && ["chart", "report", "table", "barcode", "ai_analysis"].includes(blk.type));
    const atomTopMenu = isAtomBlk
      ? [
          supportsModalEdit ? item("atom_edit", "⚙ 组件属性与数据源...") : "",
          blk.type === "chart" && blk.chartType === "image" ? item("img_crop", "✂ 裁剪 / 缩放 / 旋转") : "",
          blk.type === "chart" && blk.chartType === "image" ? item("img_replace", "🖼 替换图片（保留尺寸位置）...") : "",
          supportsLayout
            ? sub(
                "⊞ 文字环绕 / 布局模式",
                WORD_LAYOUT_OPTIONS.map((o) =>
                  item(`layout:${o.mode}`, `${(blk.layoutMode || "inline") === o.mode ? "✓ " : ""}${o.label}`)
                ).join("")
              )
            : "",
          item("up", "↑ 上移一块", "", idx <= 0),
          item("down", "↓ 下移一块", "", idx < 0 || idx >= this.config.blocks.length - 1),
          item("dup", "⧉ 复制组件", "Ctrl+D", !blk),
          item("del", "✕ 删除组件", "Del", !blk, true),
          sep,
        ].filter(Boolean).join("")
      : "";

    menu.innerHTML = [
      atomTopMenu,
      blk?.type === "ai_analysis"
        ? [
            item("ai_edit", "✦ 编辑 AI 提示词与锁定..."),
            item("ai_refresh", "✦ 立即刷新分析结论"),
            item("ai_toggle_lock", blk.locked ? "解除结论锁定" : "锁定当前结论"),
            sep,
          ].join("")
        : "",
      item("cut", cutLbl, "Ctrl+X", !hasTarget && !selTxt),
      item("copy", copyLbl, "Ctrl+C", !hasTarget && !selTxt),
      sub("粘贴", [
        item("paste", "保留源格式粘贴", "Ctrl+V"),
        item("paste_plain", "仅保留纯文本", "Ctrl+Shift+V"),
      ].join("")),
      item("select_all", "全选文档", "Ctrl+A"),
      item("format_brush", "格式刷", "", !hasTarget),
      sep,
      item("font_modal", "字体格式...", "", !hasTarget),
      item("para_modal", "段落格式...", "", !hasTarget),
      sub(`快捷格式${scopeHint}`, [
        item("bold", "加粗 / 取消", "Ctrl+B", !hasTarget),
        item("italic", "斜体", "Ctrl+I", !hasTarget),
        item("underline", "下划线", "Ctrl+U", !hasTarget),
        sep,
        item("align_left", "左对齐", "", !hasTarget),
        item("align_center", "居中对齐", "", !hasTarget),
        item("align_right", "右对齐", "", !hasTarget),
        item("align_justify", "两端对齐", "", !hasTarget),
        sep,
        item("indent_inc", "增加缩进", "Tab", !hasTarget),
        item("indent_dec", "减少缩进", "Shift+Tab", !hasTarget),
        item("clear_fmt", "清除格式", "", !hasTarget),
      ].join("")),
      sub(`段落样式${scopeHint}`, [
        item("to_p", "正文段落", "", !hasTarget),
        item("to_h1", "标题 1", "", !hasTarget),
        item("to_h2", "标题 2", "", !hasTarget),
        item("to_h3", "标题 3", "", !hasTarget),
        item("to_h4", "标题 4", "", !hasTarget),
        item("to_callout", "摘要高亮框", "", !hasTarget),
        sep,
        item("sync_style_all", "同步样式到全文同类段落", "", !blk || !TEXT_FLOW_TYPES.has(blk.type)),
      ].join("")),
      blk?.type === "chart" && blk.chartType === "image"
        ? sub("图片编辑", [
            item("img_crop", "裁剪与圆角..."),
            item("img_replace", "替换图片（保留原尺寸与位置）..."),
          ].join(""))
        : "",
      sep,
      sub("插入对象", [
        item("ins_para_above", "上方插入段落"),
        item("ins_para_below", "下方插入段落"),
        sep,
        item("ins_image", "图片 / 外部资源..."),
        item("ins_table", "动态表格"),
        item("ins_report", "嵌入表单"),
        item("ins_chart", "可视化图表"),
        item("ins_kpi", "KPI 指标条"),
        item("ins_ai", "✦ AI 智能分析块"),
        sep,
        item("ins_hyperlink", "超链接..."),
        item("ins_footnote", "脚注..."),
        item("ins_bookmark", "书签..."),
        item("manage_bookmarks", "书签管理与跳转..."),
        item("quick_parts", "快速部件库..."),
        item("ins_pagebreak", "分页符"),
        item("ins_date", "当前日期 #{_today}"),
        item("ins_rmb", "人民币大写"),
      ].join("")),
      sub("审阅与转换", [
        item("add_comment", "添加审阅批注...", "", !blk),
        item("reveal_format", "样式检查器 (Shift+F1)...", "", !blk || !TEXT_FLOW_TYPES.has(blk.type)),
        item("cjk_space", "中英数字自动加空格"),
        item("text_to_table", "文本转表格...", "", !blk || !TEXT_FLOW_TYPES.has(blk.type)),
        item("to_trad", "简体 → 繁体"),
        item("to_simp", "繁体 → 简体"),
      ].join("")),
      sub("块操作", [
        item("up", "上移一块", "", idx <= 0),
        item("down", "下移一块", "", idx < 0 || idx >= this.config.blocks.length - 1),
        item("dup", "复制当前块", "", !blk),
        sep,
        item("del", "删除当前块", "", !blk, true),
      ].join("")),
    ].join("");

    menu.classList.add("open");
    const mw = menu.offsetWidth || 196;
    const mh = Math.min(menu.offsetHeight || 380, window.innerHeight - 16);
    const left = Math.min(x, window.innerWidth - mw - 8);
    const top = Math.min(y, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(6, left)}px`;
    menu.style.top = `${Math.max(6, top)}px`;
    // 二级子菜单贴近屏幕右/底边时自动翻转，避免溢出
    const flipLeft = left + mw + 190 > window.innerWidth;
    menu.querySelectorAll(".ctx-sub").forEach((s) => {
      s.classList.toggle("flip-left", flipLeft);
      s.onmouseenter = () => {
        const sm = s.querySelector(".ctx-submenu");
        if (!sm) return;
        const r = s.getBoundingClientRect();
        const estH = sm.children.length * 28 + 14;
        sm.style.top = r.top + estH > window.innerHeight - 8 ? `${Math.max(-r.top + 8, window.innerHeight - 8 - r.top - estH)}px` : "-4px";
      };
    });

    menu.onclick = async (ev) => {
      const btn = ev.target.closest("[data-dctx]");
      if (!btn || btn.disabled) return;
      const act = btn.dataset.dctx;
      this._hideContextMenu();
      await this._execContextAction(act);
    };
  }

  _getActiveText() {
    const selTxt = window.getSelection()?.toString();
    if (selTxt) return selTxt;
    return this.selectedBlock?.text || "";
  }

  async _execContextAction(act) {
    if (!this.config) return;
    if (this.locked && !["select_all", "copy", "find", "preview"].includes(act)) {
      showToast("当前文档已锁定，无法执行编辑操作", "warn");
      return;
    }
    const blk = this.selectedBlock;
    const idx = blk ? this.config.blocks.findIndex((b) => b.id === blk.id) : -1;
    const curStyle = this._getActiveStyleObj() || {};
    const rng = this._getActiveRangeInSurface();
    const hasSel = Boolean(rng && !rng.collapsed);

    if (act === "select_all") {
      this._selectAllDocument();
    } else if (act === "copy") {
      await this._writeDocClipboard(false, null);
    } else if (act === "cut") {
      await this._writeDocClipboard(true, null);
    } else if (act === "paste") {
      await this._pasteFromSystemOrMemory();
    } else if (act === "paste_plain") {
      const txt = await safeReadClipboardText();
      if (txt) this._pastePlainText(txt);
    } else if (act === "format_brush") {
      this._captureFormatBrush();
    } else if (act === "font_modal") this._openFontFormatModal();
    else if (act === "para_modal") this._openParagraphFormatModal();
    else if (act === "bold") this._applyStyleToSelected({ bold: !curStyle.bold });
    else if (act === "italic") this._applyStyleToSelected({ italic: !curStyle.italic });
    else if (act === "underline") this._applyStyleToSelected({ underline: !curStyle.underline });
    else if (act === "align_left") this._applyStyleToSelected({ align: "left" });
    else if (act === "align_center") this._applyStyleToSelected({ align: "center" });
    else if (act === "align_right") this._applyStyleToSelected({ align: "right" });
    else if (act === "align_justify") this._applyStyleToSelected({ align: "justify" });
    else if (act === "indent_inc") this._applyStyleToSelected({ indentDelta: 1 });
    else if (act === "indent_dec") this._applyStyleToSelected({ indentDelta: -1 });
    else if (act === "clear_fmt") this._applyStyleToSelected({ __clearFmt: true });
    else if (act === "to_h1") this._applyStyleToSelected({ type: "heading", level: 1 });
    else if (act === "to_h2") this._applyStyleToSelected({ type: "heading", level: 2 });
    else if (act === "to_h3") this._applyStyleToSelected({ type: "heading", level: 3 });
    else if (act === "to_h4") this._applyStyleToSelected({ type: "heading", level: 4 });
    else if (act === "to_p") this._applyStyleToSelected({ type: "paragraph" });
    else if (act === "to_callout") this._applyStyleToSelected({ type: "callout" });
    else if (act === "atom_edit" && blk) {
      dismissInlineImageEditor();
      if (blk.type === "chart") this._openDocChartModal(blk);
      else if (blk.type === "report") this._openDocReportModal(blk);
      else if (blk.type === "table") this._openDocTableModal(blk);
      else if (blk.type === "barcode") this._openDocBarcodeModal(blk);
      else if (blk.type === "ai_analysis") this._openDocAiModal(blk);
    } else if (act.startsWith("layout:") && blk) {
      const nextMode = act.slice("layout:".length) || "inline";
      this._pushUndo();
      this._applyBlockLayoutMode(blk, nextMode, document.getElementById("docStageViewport"));
      this.renderStage();
      this.renderProps();
    }
    else if (act === "sync_style_all") this._syncStyleToSameClassBlocks(blk);
    else if (act === "img_crop") this._openImageCropModal(blk);
    else if (act === "img_replace") this._replaceImageBlockPreserveLayout(blk);
    else if (act === "ins_para_above") this._addBlock({ type: "paragraph" }, Math.max(0, idx));
    else if (act === "ins_para_below") this._addBlock({ type: "paragraph" }, idx >= 0 ? idx + 1 : undefined);
    else if (act === "ins_image") this._openDocImageResourceModal();
    else if (act === "ins_table") this._addBlock({ type: "table" });
    else if (act === "ins_report") this._addBlock({ type: "report" });
    else if (act === "ins_chart") this._addBlock({ type: "chart", chartType: "bar" });
    else if (act === "ins_kpi") this._addBlock({ type: "kpi" });
    else if (act === "ins_ai") this._addBlock({ type: "ai_analysis" });
    else if (act === "ai_edit" && blk?.type === "ai_analysis") this._openDocAiModal(blk);
    else if (act === "ai_toggle_lock" && blk?.type === "ai_analysis") {
      this._pushUndo();
      blk.locked = !blk.locked;
      if (blk.locked && !blk.lockedText && blk.previewText) blk.lockedText = blk.previewText;
      this.renderStage();
      showToast(blk.locked ? "已锁定当前 AI 分析结论" : "已解除 AI 结论锁定", "ok");
    } else if (act === "ai_refresh" && blk?.type === "ai_analysis") {
      try {
        const res = await api.aiDocAnalyze({
          document_id: this.currentDoc?.id || this.doc?.id || null,
          title: blk.title || "AI 智能分析结论",
          prompt: blk.prompt || "",
          style: blk.style || "executive",
          dataset_code: blk.datasetCode || "",
          blocks: (this.config?.blocks || []).filter((b) => b.type !== "ai_analysis"),
          force_refresh: true,
        });
        blk.previewText = res.text || "";
        if (blk.locked || !blk.lockedText) blk.lockedText = res.text || "";
        this.renderStage();
        showToast("AI 分析结论已刷新", "ok");
      } catch (err) {
        showToast(err.message, "danger");
      }
    }
    else if (act === "ins_pagebreak") this._addBlock({ type: "pagebreak" });
    else if (act === "ins_hyperlink") this._openHyperlinkModal();
    else if (act === "ins_footnote") this._insertNotePrompt("footnote");
    else if (act === "ins_bookmark") this._insertBookmarkPrompt();
    else if (act === "manage_bookmarks") this._openBookmarkManagerModal();
    else if (act === "quick_parts") this._openQuickPartsModal();
    else if (act === "reveal_format") this._openRevealFormattingModal();
    else if (act === "cjk_space") this._autoSpaceDocumentCjk();
    else if (act === "text_to_table") this._openTextToTableModal();
    else if (act === "add_comment") this._openCommentModal(this.selectedBlockId);
    else if (act === "to_trad") this._convertDocScript(true);
    else if (act === "to_simp") this._convertDocScript(false);
    else if (act === "ins_date") this._insertTextAtCursor("#{_today}");
    else if (act === "ins_rmb") this._insertTextAtCursor("=RMBUPPER(#{kpi_monthly.sum(revenue)})");
    else if (act === "del" && idx >= 0) this._handleBlockAction("del", idx);
    else if (["up", "down", "dup"].includes(act) && idx >= 0) this._handleBlockAction(act, idx);
  }

  /** 全选整篇文档（连续文本段落 + 全部表格/图表/图片/嵌入报表/KPI/封面等原子对象） */
  _selectAllDocument() {
    const surface = this._getSurface();
    if (!surface || !this.config) return;
    surface.focus({ preventScroll: true });
    const sel = window.getSelection();
    const rng = document.createRange();
    rng.selectNodeContents(surface);
    sel?.removeAllRanges();
    sel?.addRange(rng);
    this._savedRange = rng.cloneRange();
    this._allSelected = true;
    surface.classList.add("is-select-all");
  }

  _clearSelectAll() {
    if (!this._allSelected) return;
    this._allSelected = false;
    this._getSurface()?.classList.remove("is-select-all");
  }

  /** 将静态表格矩形选区按相交的合并单元格外扩为完整闭包 */
  _expandStblRectForMerges(g, r1, c1, r2, c2) {
    const maxR = Math.max(0, Number(g?.rows || 1) - 1);
    const maxC = Math.max(0, Number(g?.cols || 1) - 1);
    let nr1 = Math.max(0, Math.min(maxR, Math.min(r1, r2)));
    let nr2 = Math.max(0, Math.min(maxR, Math.max(r1, r2)));
    let nc1 = Math.max(0, Math.min(maxC, Math.min(c1, c2)));
    let nc2 = Math.max(0, Math.min(maxC, Math.max(c1, c2)));
    const merges = Array.isArray(g?.merges) ? g.merges : [];
    if (merges.length) {
      let changed = true;
      let guard = 0;
      while (changed && guard < 32) {
        changed = false;
        guard++;
        for (const m of merges) {
          const mr1 = Math.max(0, Math.min(maxR, Number(m.r1 || 0)));
          const mr2 = Math.max(mr1, Math.min(maxR, Number(m.r2 ?? mr1)));
          const mc1 = Math.max(0, Math.min(maxC, Number(m.c1 || 0)));
          const mc2 = Math.max(mc1, Math.min(maxC, Number(m.c2 ?? mc1)));
          const intersects = !(mr2 < nr1 || mr1 > nr2 || mc2 < nc1 || mc1 > nc2);
          if (intersects) {
            if (mr1 < nr1) { nr1 = mr1; changed = true; }
            if (mr2 > nr2) { nr2 = mr2; changed = true; }
            if (mc1 < nc1) { nc1 = mc1; changed = true; }
            if (mc2 > nc2) { nc2 = mc2; changed = true; }
          }
        }
      }
    }
    return { r1: nr1, c1: nc1, r2: nr2, c2: nc2 };
  }

  /** 根据覆盖范围自动推断静态表格选区语义（全表 -> table / 整行或多行 -> row / 整列或多列 -> col / 局部 -> cell） */
  _inferStblSelMode(g, r1, c1, r2, c2, preferredMode = "cell") {
    const rows = Math.max(1, Number(g?.rows || 1));
    const cols = Math.max(1, Number(g?.cols || 1));
    const maxR = rows - 1;
    const maxC = cols - 1;
    const nr1 = Math.max(0, Math.min(maxR, Math.min(r1, r2)));
    const nr2 = Math.max(0, Math.min(maxR, Math.max(r1, r2)));
    const nc1 = Math.max(0, Math.min(maxC, Math.min(c1, c2)));
    const nc2 = Math.max(0, Math.min(maxC, Math.max(c1, c2)));
    const coversAllRows = nr1 === 0 && nr2 === maxR;
    const coversAllCols = nc1 === 0 && nc2 === maxC;

    if (coversAllRows && coversAllCols) {
      if (rows === 1 && cols === 1) return preferredMode || "cell";
      if (rows === 1 && preferredMode === "row") return "row";
      if (cols === 1 && preferredMode === "col") return "col";
      return "table";
    }
    if (coversAllCols && !coversAllRows) {
      if (cols > 1 || preferredMode === "row" || nr2 > nr1) return "row";
    }
    if (coversAllRows && !coversAllCols) {
      if (rows > 1 || preferredMode === "col" || nc2 > nc1) return "col";
    }
    return "cell";
  }

  /** 获取指定静态表格的规范化矩形选区 { r1, c1, r2, c2, mode } */
  _getStblNormSel(bid, g) {
    const maxR = Math.max(0, Number(g?.rows || 1) - 1);
    const maxC = Math.max(0, Number(g?.cols || 1) - 1);
    const s = this._stblSel && this._stblSel.bid === bid ? this._stblSel : null;
    if (s) {
      const r1 = Math.max(0, Math.min(maxR, Math.min(s.r1, s.r2)));
      const c1 = Math.max(0, Math.min(maxC, Math.min(s.c1, s.c2)));
      const r2 = Math.max(0, Math.min(maxR, Math.max(s.r1, s.r2)));
      const c2 = Math.max(0, Math.min(maxC, Math.max(s.c1, s.c2)));
      return {
        r1,
        c1,
        r2,
        c2,
        mode: this._inferStblSelMode(g, r1, c1, r2, c2, s.mode || "cell"),
      };
    }
    const act = this._activeStblCell && this._activeStblCell.bid === bid ? this._activeStblCell : { r: 0, c: 0 };
    const rr = Math.max(0, Math.min(maxR, Number(act.r || 0)));
    const cc = Math.max(0, Math.min(maxC, Number(act.c || 0)));
    return { r1: rr, c1: cc, r2: rr, c2: cc, mode: "cell" };
  }

  /** 判断单元格 (r, c, rs, cs) 是否与当前静态表格选区相交 */
  _isStblCellInSel(bid, r, c, rs = 1, cs = 1) {
    const s = this._stblSel;
    if (!s || s.bid !== bid) return false;
    const r1 = Math.min(s.r1, s.r2);
    const r2 = Math.max(s.r1, s.r2);
    const c1 = Math.min(s.c1, s.c2);
    const c2 = Math.max(s.c1, s.c2);
    // 单格编辑态不铺满底色，多格/整行/整列/整表均清晰高亮
    if (s.mode === "cell" && r1 === r2 && c1 === c2) return false;
    const er = r + rs - 1;
    const ec = c + cs - 1;
    return !(er < r1 || r > r2 || ec < c1 || c > c2);
  }

  /** 生成表格顶部操作栏的简洁选区徽标（如 2×3 / 第2行 / 第2-3列 / 整表） */
  _formatStblSelBadge(bid) {
    const s = this._stblSel;
    if (!s || s.bid !== bid) return "";
    const r1 = Math.min(s.r1, s.r2);
    const r2 = Math.max(s.r1, s.r2);
    const c1 = Math.min(s.c1, s.c2);
    const c2 = Math.max(s.c1, s.c2);
    if (s.mode === "table") return "整表";
    if (s.mode === "row") return r1 === r2 ? `第${r1 + 1}行` : `第${r1 + 1}-${r2 + 1}行`;
    if (s.mode === "col") return c1 === c2 ? `第${c1 + 1}列` : `第${c1 + 1}-${c2 + 1}列`;
    if (r1 !== r2 || c1 !== c2) return `${r2 - r1 + 1}×${c2 - c1 + 1}`;
    return "";
  }

  /** 即时刷新表格选区高亮、外圈蓝框轮廓、行列把手激活态与顶部选区徽标（零 DOM 重建） */
  _syncStblSelectionDOM(stage, bid) {
    const root = stage || document.getElementById("docStageViewport");
    if (!root) return;
    const edgeCls = ["is-stbl-sel", "sel-edge-t", "sel-edge-b", "sel-edge-l", "sel-edge-r"];
    root.querySelectorAll("td[data-stbl-id].is-stbl-sel").forEach((td) => {
      if (td.dataset.stblId !== bid) td.classList.remove(...edgeCls);
    });
    root.querySelectorAll(".doc-stbl-row-sel.is-active, .doc-stbl-col-sel.is-active, .doc-stbl-corner-sel.is-active").forEach((el) => {
      el.classList.remove("is-active");
    });
    root.querySelectorAll("[data-stbl-wrap].is-whole-tbl-sel").forEach((el) => {
      el.classList.remove("is-whole-tbl-sel");
    });
    if (bid) {
      const blk = this.config?.blocks?.find((b) => b.id === bid);
      const g = blk?.staticGrid;
      const sel = g && this._stblSel?.bid === bid ? this._getStblNormSel(bid, g) : null;
      root.querySelectorAll(`td[data-stbl-id="${CSS.escape(bid)}"]`).forEach((td) => {
        const r = Number(td.dataset.sr);
        const c = Number(td.dataset.sc);
        const rs = Number(td.dataset.rs || 1);
        const cs = Number(td.dataset.cs || 1);
        const hit = Boolean(sel && !(r + rs - 1 < sel.r1 || r > sel.r2 || c + cs - 1 < sel.c1 || c > sel.c2));
        td.classList.toggle("is-stbl-sel", hit);
        td.classList.toggle("sel-edge-t", Boolean(hit && r <= sel.r1));
        td.classList.toggle("sel-edge-b", Boolean(hit && r + rs - 1 >= sel.r2));
        td.classList.toggle("sel-edge-l", Boolean(hit && c <= sel.c1));
        td.classList.toggle("sel-edge-r", Boolean(hit && c + cs - 1 >= sel.c2));
      });
      if (sel && g) {
        const isWholeTbl = sel.mode === "table" || (sel.r1 === 0 && sel.r2 === g.rows - 1 && sel.c1 === 0 && sel.c2 === g.cols - 1);
        const isWholeRows = sel.mode === "row" || (sel.c1 === 0 && sel.c2 === g.cols - 1);
        const isWholeCols = sel.mode === "col" || (sel.r1 === 0 && sel.r2 === g.rows - 1);
        root.querySelectorAll(`[data-stbl-rowsel-bid="${CSS.escape(bid)}"]`).forEach((el) => {
          const ri = Number(el.dataset.stblRowsel);
          el.classList.toggle("is-active", isWholeRows && ri >= sel.r1 && ri <= sel.r2);
        });
        root.querySelectorAll(`[data-stbl-colsel-bid="${CSS.escape(bid)}"]`).forEach((el) => {
          const ci = Number(el.dataset.stblColsel);
          el.classList.toggle("is-active", isWholeCols && ci >= sel.c1 && ci <= sel.c2);
        });
        root.querySelectorAll(`[data-stbl-all="${CSS.escape(bid)}"]`).forEach((el) => {
          el.classList.toggle("is-active", isWholeTbl);
        });
        root.querySelectorAll(`[data-stbl-wrap="${CSS.escape(bid)}"]`).forEach((el) => {
          el.classList.toggle("is-whole-tbl-sel", isWholeTbl);
        });
        if (!isWholeTbl) this._hideStblTablePopup?.();
      } else {
        this._hideStblTablePopup?.();
      }
    } else {
      this._hideStblTablePopup?.();
    }
    root.querySelectorAll("[data-stbl-badge]").forEach((el) => {
      el.textContent = this._formatStblSelBadge(el.dataset.stblBadge) || "表格";
    });
  }

  /** 将文档静态表格块（来自外部 Word/Excel/表单粘贴或新建静态表）渲染为保真 HTML 表格（支持纸面单元格直编） */
  _renderStaticTableHtml(blk, editable = false) {
    // 兼容旧 staticRows 结构，设计态统一按 staticGrid 直编
    if (!blk.staticGrid && Array.isArray(blk.staticRows)) {
      const rawCols = Array.isArray(blk.columns) ? blk.columns : [];
      const cols = rawCols.map((c) => (c && typeof c === "object" ? String(c.label ?? c.field ?? "") : String(c ?? "")));
      const colKeys = rawCols.map((c, ci) => (c && typeof c === "object" ? String(c.field ?? c.label ?? `c${ci}`) : String(c ?? `c${ci}`)));
      const normStaticRows = blk.staticRows.map((row) => {
        if (Array.isArray(row)) return row;
        if (row && typeof row === "object") return colKeys.map((k) => row[k] ?? "");
        return [];
      });
      const allRows = (cols.length ? [cols] : []).concat(normStaticRows);
      const cells = {};
      let maxC = Math.max(1, cols.length);
      allRows.forEach((row, r) => {
        maxC = Math.max(maxC, row.length);
        row.forEach((v, c) => {
          cells[`${r},${c}`] = { display: String(v ?? ""), value: String(v ?? ""), style: r === 0 ? { bold: true, bg: "#EFF6FF", border: true } : { border: true } };
        });
      });
      blk.staticGrid = { rows: Math.max(1, allRows.length), cols: maxC, cells, merges: [] };
    }
    if (blk.staticGrid && blk.staticGrid.cells) {
      const liveTbl = this.liveDataPreview ? this._liveTableMap?.get(blk.id) : null;
      const useLiveGrid = Boolean(liveTbl && liveTbl.reportGrid && liveTbl.reportGrid.cells);
      const g = useLiveGrid ? liveTbl.reportGrid : blk.staticGrid;
      const gR = Number(g.rows || 0);
      const gC = Number(g.cols || 0);
      const canEdit = editable && !useLiveGrid;
      const skip = new Set();
      const spanMap = new Map();
      (g.merges || []).forEach((m) => {
        const rs = Math.min(m.r2, gR - 1) - m.r1 + 1;
        const cs = Math.min(m.c2, gC - 1) - m.c1 + 1;
        spanMap.set(`${m.r1},${m.c1}`, { rs, cs });
        for (let rr = m.r1; rr < m.r1 + rs; rr++) {
          for (let cc = m.c1; cc < m.c1 + cs; cc++) {
            if (rr !== m.r1 || cc !== m.c1) skip.add(`${rr},${cc}`);
          }
        }
      });
      let theadTr = "";
      let trs = "";
      for (let r = 0; r < gR; r++) {
        let tds = "";
        for (let c = 0; c < gC; c++) {
          const k = `${r},${c}`;
          if (skip.has(k)) continue;
          const cell = g.cells[k] || {};
          const st = cell.style || {};
          const sp = spanMap.get(k);
          const spAttr = sp ? `${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ""}${sp.cs > 1 ? ` colspan="${sp.cs}"` : ""}` : "";
          const decos = [];
          if (st.underline || (st.underlineStyle && st.underlineStyle !== "none")) decos.push("underline");
          if (st.strike || st.doubleStrike) decos.push("line-through");
          const rawBCol = st.borderColor || "#334155";
          const bCol = this._isDarkDocPaper() && rawBCol.toLowerCase() === "#334155" ? "#64748B" : rawBCol;
          const bW = st.borderWidth || "1px";
          const sideBorderCss = (side, val) => {
            if (!val) return "";
            if (val === "none") return `border-${side}:none !important`;
            if (val === "thick") return `border-${side}:2px solid ${bCol} !important`;
            if (val === "dashed") return `border-${side}:${bW} dashed ${bCol} !important`;
            if (val === "double") return `border-${side}:3px double ${bCol} !important`;
            return `border-${side}:${bW} solid ${bCol} !important`;
          };
          const stEffColor = this._resolveContrastFg(st.bg || "", st.color || "");
          const stBgRgb = this._parseCssColorRgb(st.bg || "");
          const stIsLight = stBgRgb ? (this._colorLuminance(stBgRgb) > 0.56) : !this._isDarkDocPaper();
          const css = [
            st.bg ? `background:${st.bg}` : "",
            stEffColor ? `color:${stEffColor}` : "",
            st.fontFamily ? `font-family:${st.fontFamily}` : "",
            st.fontSize ? `font-size:${st.fontSize}px` : "",
            st.bold ? "font-weight:700" : "",
            st.italic ? "font-style:italic" : "",
            decos.length ? `text-decoration:${decos.join(" ")}` : "",
            st.doubleStrike && !st.underlineStyle ? "text-decoration-style:double" : (st.underlineStyle && ["double", "wavy", "dotted", "dashed"].includes(st.underlineStyle) ? `text-decoration-style:${st.underlineStyle}` : ""),
            st.textTransform === "small-caps" ? "font-variant:small-caps" : (st.textTransform ? `text-transform:${st.textTransform}` : ""),
            st.textShadow ? "text-shadow:1px 1px 2px rgba(15,23,42,0.32)" : "",
            Number(st.letterSpacing || 0) !== 0 ? `letter-spacing:${Number(st.letterSpacing)}px` : "",
            st.lineHeight ? `line-height:${st.lineHeight}` : "",
            st.align ? `text-align:${st.align}` : "",
            st.valign ? `vertical-align:${st.valign}` : "",
            st.writingMode && st.writingMode !== "horizontal-tb" ? `writing-mode:${st.writingMode};text-orientation:mixed` : "",
            Number(st.indent || 0) > 0 ? `padding-left:${8 + Number(st.indent) * 14}px` : "",
            sideBorderCss("top", st.borderTop),
            sideBorderCss("bottom", st.borderBottom),
            sideBorderCss("left", st.borderLeft),
            sideBorderCss("right", st.borderRight),
          ].filter(Boolean).join(";");
          const cellWidget = cell.widget && typeof cell.widget === "object" ? cell.widget : null;
          const cellDiag = cell.diagonal && cell.diagonal.mode && cell.diagonal.mode !== "none" ? cell.diagonal : null;
          const edAttr = canEdit
            ? ` contenteditable="${cellWidget || cellDiag ? "false" : "true"}" spellcheck="false" data-stbl-id="${esc(blk.id)}" data-sr="${r}" data-sc="${c}" data-rs="${sp ? sp.rs : 1}" data-cs="${sp ? sp.cs : 1}"`
            : "";
          const rawTxt = String(cell.display ?? cell.value ?? "");
          // 仅当 cell.html 解码后的纯文本与最新 display 一致时才沿用富文本，防止历史残留旧 html 盖掉新编辑，同时兼容 HTML 实体与多行换行
          let useHtml = false;
          if (!cellWidget && !cellDiag && cell.html) {
            const plainHtml = htmlToPlainText(cell.html).trim();
            const normRaw = rawTxt.replace(/\r/g, "").replace(/\u00A0/g, " ").trim();
            useHtml = plainHtml === normRaw;
          }
          let innerCell = "";
          if (cellWidget) {
            const isImgCw = cellWidget.chartType === "image";
            const cwW = isImgCw ? Math.max(36, Number(cellWidget.w || 180)) : Number(cellWidget.w || 0);
            const cwH = isImgCw ? Math.max(36, Number(cellWidget.height || 140)) : Math.max(48, Number(cellWidget.height || 160));
            const cwWStyle = cwW > 0 ? `width:${Math.round(cwW)}px;max-width:100%;margin:0 auto;` : "";
            const cwHostStyle = isImgCw
              ? `width:100%;aspect-ratio:${Math.round(cwW)} / ${Math.round(cwH)};max-height:${Math.round(cwH)}px;`
              : `width:100%;height:${cwH}px;`;
            const cwCls = isImgCw ? "doc-stbl-cell-widget is-image-cw" : "doc-stbl-cell-widget";
            const cwTitle = String(cellWidget.title || cellWidget.chartType || "组件");
            innerCell = `<div class="${cwCls}" data-doc-cw-bid="${esc(blk.id)}" data-doc-cw-r="${r}" data-doc-cw-c="${c}" contenteditable="false" style="${cwWStyle}" title="${esc(cwTitle)}（单击缩放 · 拖拽跨格 · 双击属性 · 右键菜单）"><div class="doc-stbl-cw-host" data-doc-cw-host="${esc(blk.id)}|${r},${c}" style="${cwHostStyle}"></div></div>`;
          } else if (cellDiag) {
            innerCell = buildDiagonalCellHtml(cellDiag, bCol);
          } else {
            innerCell = useHtml ? cell.html : esc(rawTxt).replace(/\n/g, "<br>");
            if (!useLiveGrid && this.docDisplayMode === "semantic") {
              if (rawTxt.includes("#{")) {
                innerCell = this._decorateExprHtmlForSemantic(innerCell, stIsLight);
              } else if (rawTxt.trim().startsWith("=")) {
                const fxCol = stIsLight ? "#1D4ED8" : "#7DD3FC";
                innerCell = `<span class="doc-expr-chip" contenteditable="false" data-raw-expr="${esc(rawTxt.trim())}" style="background:transparent;border:none;padding:0;color:${fxCol};font-weight:600;" title="${esc(rawTxt.trim())}"><span class="rpt-fx-badge">ƒ</span>${esc(rawTxt.trim().slice(1))}</span>`;
              }
            }
          }
          const resizerHtml = canEdit && r === 0 && c < gC - 1 ? `<span class="doc-stbl-col-resizer" data-stbl-resize-bid="${esc(blk.id)}" data-stbl-resize-col="${c}" contenteditable="false" title="拖拽调整列宽"></span>` : "";
          const rowResizerHtml = canEdit && c === 0 ? `<span class="doc-stbl-row-resizer" data-stbl-rresize-bid="${esc(blk.id)}" data-stbl-rresize-row="${r}" contenteditable="false" title="拖拽调整行高"></span>` : "";
          const colSelHtml = canEdit && r === 0 ? `<span class="doc-stbl-col-sel" data-stbl-colsel-bid="${esc(blk.id)}" data-stbl-colsel="${c}" contenteditable="false" title="点击选中整列 · 拖动/Shift选多列 · 右键列菜单"></span>` : "";
          const rowSelHtml = canEdit && c === 0 ? `<span class="doc-stbl-row-sel" data-stbl-rowsel-bid="${esc(blk.id)}" data-stbl-rowsel="${r}" contenteditable="false" title="点击选中整行 · 拖动/Shift选多行 · 右键行菜单"></span>` : "";
          const posCss = editable && (r === 0 || c === 0 || cellWidget) ? "position:relative;" : "";
          const selHit = editable && this._isStblCellInSel(blk.id, r, c, sp ? sp.rs : 1, sp ? sp.cs : 1);
          const tdClsArr = [];
          if (selHit) tdClsArr.push("is-stbl-sel");
          if (cellWidget) tdClsArr.push("has-doc-cell-widget");
          if (cellDiag) tdClsArr.push("has-stbl-diag");
          const tdCls = tdClsArr.length ? ` class="${tdClsArr.join(" ")}"` : "";
          tds += `<td${tdCls}${spAttr}${edAttr} style="${posCss}${css}">${rowSelHtml}${colSelHtml}${innerCell}${resizerHtml}${rowResizerHtml}</td>`;
        }
        const rhVal = g.rowHeights && g.rowHeights[String(r)] ? Number(g.rowHeights[String(r)]) : 0;
        const rhPx = rhVal > 0 ? ` style="height:${rhVal}px;"` : "";
        const rowCls = rhVal > 0 && rhVal < 28 ? ` class="is-compact-row"` : "";
        const rowHtml = `<tr data-stbl-row="${r}"${rowCls}${rhPx}>${tds}</tr>`;
        if (r === 0 && g.repeatHeader === true && g.rows > 1) {
          theadTr = rowHtml;
        } else {
          trs += rowHtml;
        }
      }
      const colWMap = g.colWidths || {};
      const hasCustomColW = Object.keys(colWMap).length > 0;
      const defaultColW = Math.max(84, Math.round(600 / Math.max(1, g.cols)));
      const eqPct = (100 / Math.max(1, g.cols)).toFixed(4);
      let colgroup = "";
      if (hasCustomColW) {
        const rawWs = Array.from({ length: g.cols }, (_, ci) => Math.max(36, Number(colWMap[String(ci)] || defaultColW)));
        const sumW = rawWs.reduce((a, b) => a + b, 0) || 1;
        colgroup = `<colgroup>${rawWs.map((w) => `<col style="width:${((w / sumW) * 100).toFixed(4)}%">`).join("")}</colgroup>`;
      } else {
        colgroup = `<colgroup>${Array.from({ length: g.cols }, () => `<col style="width:${eqPct}%">`).join("")}</colgroup>`;
      }
      const tblSizeCss = ` style="width:100%;max-width:100%;"`;
      const styleCls = g.tblStyle === "three_line" ? " is-three-line" : g.tblStyle === "borderless" ? " is-borderless" : "";
      const themeCls = ["zebra", "header_accent", "green_grid"].includes(g.tblStyleKey) ? ` tbl-theme-${g.tblStyleKey}` : "";
      const sOpts = g.styleOpts || {};
      const optCls = [
        sOpts.headerRow ? "opt-hdr-row" : "",
        sOpts.totalRow ? "opt-total-row" : "",
        sOpts.bandedRows ? "opt-band-row" : "",
        sOpts.firstCol ? "opt-first-col" : "",
        sOpts.lastCol ? "opt-last-col" : "",
        sOpts.bandedCols ? "opt-band-col" : "",
      ].filter(Boolean).join(" ");
      const cornerHtml = editable ? `<button type="button" class="doc-stbl-corner-sel" data-stbl-all="${esc(blk.id)}" contenteditable="false" title="点击全选整表 · 右键整表菜单">✥</button>` : "";
      const theadHtml = theadTr ? `<thead>${theadTr}</thead>` : "";
      return `<div class="doc-stbl-wrap${editable ? " is-stbl-editable" : ""}" data-stbl-wrap="${esc(blk.id)}">${cornerHtml}<table class="doc-preview-tbl${styleCls}${themeCls}${optCls ? ` ${optCls}` : ""}" data-stbl-table="${esc(blk.id)}"${tblSizeCss}>${colgroup}${theadHtml}<tbody>${trs}</tbody></table></div>`;
    }
    const cols = blk.columns || [];
    const rows = blk.staticRows || [];
    const ths = cols.map((c) => `<th>${esc(c)}</th>`).join("");
    const trs = rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("");
    return `<table class="doc-preview-tbl">${ths ? `<thead><tr>${ths}</tr></thead>` : ""}<tbody>${trs}</tbody></table>`;
  }

  /** 将一组文档块序列化为标准保真 HTML + 干净纯文本（完整保留 <ul>/<ol> 列表、图表 Canvas PNG 快照、KPI 表格与段落格式） */
  _serializeBlocksToHtmlAndText(blocks) {
    const htmlParts = [];
    const textParts = [];
    const listArr = blocks || [];
    let openListTag = "";
    let olIdx = 0;

    const closeList = () => {
      if (openListTag) {
        htmlParts.push(`</${openListTag}>`);
        openListTag = "";
        olIdx = 0;
      }
    };

    listArr.forEach((b) => {
      if (b.type === "paragraph" && (b.listType === "ul" || b.listType === "ol")) {
        const lTag = b.listType;
        if (openListTag !== lTag) {
          closeList();
          openListTag = lTag;
          htmlParts.push(`<${lTag} style="margin:6px 0;padding-left:24px;">`);
        }
        olIdx = lTag === "ol" ? olIdx + 1 : 0;
        const inner = b.html || esc(b.text || "");
        htmlParts.push(`<li style="${this._textBlockStyleCss(b)}">${inner}</li>`);
        textParts.push((lTag === "ol" ? `${olIdx}. ` : "• ") + (b.text || ""));
        return;
      }
      closeList();

      if (b.type === "heading") {
        const lvl = Math.max(1, Math.min(3, Number(b.level || 2)));
        const inner = b.html || esc(b.text || "");
        htmlParts.push(`<h${lvl} style="${this._textBlockStyleCss(b)}">${inner}</h${lvl}>`);
        textParts.push(b.text || "");
      } else if (b.type === "paragraph") {
        const inner = b.html || esc(b.text || "");
        htmlParts.push(`<p style="${this._textBlockStyleCss(b)}">${inner}</p>`);
        textParts.push(b.text || "");
      } else if (b.type === "callout") {
        const inner = b.html || esc(b.text || "");
        htmlParts.push(`<blockquote style="${this._textBlockStyleCss(b)};border-left:3px solid #2563EB;padding:6px 10px;background:#EFF6FF;">${inner}</blockquote>`);
        textParts.push(b.text || "");
      } else if (b.type === "table") {
        if (b.staticGrid || b.staticRows) {
          htmlParts.push(this._renderStaticTableHtml(b));
          const g = b.staticGrid;
          if (g && g.cells) {
            for (let r = 0; r < g.rows; r++) {
              const rowTxt = [];
              for (let c = 0; c < g.cols; c++) rowTxt.push((g.cells[`${r},${c}`] || {}).display ?? "");
              textParts.push(rowTxt.join("\t"));
            }
          }
        } else {
          const cols = b.columns || [];
          htmlParts.push(`<table border="1" style="border-collapse:collapse;"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead></table>`);
          textParts.push(`[表格: ${b.title || b.datasetCode}] ${cols.join("\t")}`);
        }
      } else if (b.type === "chart" && b.chartType === "image" && b.style?.url) {
        htmlParts.push(`<p style="text-align:${b.align || "center"};"><img src="${esc(b.style.url)}" style="max-width:100%;height:${Number(b.height || 220)}px;" /></p>`);
        textParts.push(`[图片: ${b.title || "image"}]`);
      } else if (b.type === "chart") {
        // 实时抓取当前纸面已渲染的 Canvas 图表快照，粘贴到 Word / WPS 直接显示高清图片！
        let dataUrl = "";
        try {
          const host = document.querySelector(`#docStageViewport [data-blk-id="${CSS.escape(b.id || "")}"] canvas`);
          if (host) dataUrl = host.toDataURL("image/png");
        } catch { /* ignore */ }
        if (dataUrl) {
          htmlParts.push(`<p style="text-align:${b.align || "center"};"><img src="${dataUrl}" alt="${esc(b.title || "chart")}" style="max-width:100%;" /></p>`);
        } else {
          htmlParts.push(`<p>[可视化控件: ${esc(b.title || b.chartType || "chart")}]</p>`);
        }
        textParts.push(`[可视化控件: ${b.title || b.chartType || "chart"}]`);
      } else if (b.type === "report") {
        htmlParts.push(`<p>[嵌入表单: ${esc(b.title || b.reportCode || "report")}]</p>`);
        textParts.push(`[嵌入报表: ${b.title || b.reportCode || "report"}]`);
      } else if (b.type === "kpi") {
        const items = b.items || [];
        if (items.length) {
          const tds = items
            .map((it) => `<td style="border:1px solid #CBD5E1;padding:6px 10px;text-align:center;background:#F8FAFC;"><div style="font-size:11px;color:#64748B;">${esc(it.label)}</div><div style="font-size:15px;font-weight:700;color:#1D4ED8;">${esc(it.expr)}</div></td>`)
            .join("");
          htmlParts.push(`<table style="border-collapse:collapse;width:100%;margin:8px 0;"><tr>${tds}</tr></table>`);
        }
        textParts.push(items.map((it) => `${it.label}: ${it.expr}`).join("\t"));
      } else if (b.type === "textbox") {
        const bdr = `${Number(b.borderWidth ?? 1.5)}px ${b.borderStyle || "solid"} ${b.borderColor || "#2563EB"}`;
        htmlParts.push(`<div style="width:${Number(b.w || 320)}px;max-width:100%;min-height:${Number(b.height || 84)}px;background:${b.bg || "#F8FAFC"};border:${bdr};padding:8px 12px;color:${b.color || "#0F172A"};text-align:${b.align || "left"};">${esc(b.text || "").replace(/\n/g, "<br>")}</div>`);
        textParts.push(b.text || "");
      } else if (b.type === "shape") {
        const bdr = `${Number(b.borderWidth ?? 2)}px solid ${b.borderColor || "#2563EB"}`;
        htmlParts.push(`<div style="width:${Number(b.w || 220)}px;max-width:100%;min-height:${Number(b.height || 76)}px;background:${b.bg || "#EFF6FF"};border:${bdr};border-radius:${b.shapeType === "ellipse" ? "999px" : b.shapeType === "round_rect" ? "12px" : "2px"};display:flex;align-items:center;justify-content:center;color:${b.color || "#1E3A8A"};font-weight:600;">${esc(b.text || "")}</div>`);
        textParts.push(b.text || "");
      } else if (b.type === "signature") {
        const line = [b.left, b.center, b.right].filter(Boolean).join("   ");
        htmlParts.push(`<p>${esc(line)}</p>`);
        textParts.push(line);
      } else if (b.type === "cover_banner") {
        htmlParts.push(`<h1>${esc(b.title || "")}</h1><p>${esc(b.subtitle || "")} ${esc(b.date || "")}</p>`);
        textParts.push(`${b.title || ""}\n${b.subtitle || ""}`);
      } else if (b.type === "divider") {
        htmlParts.push("<hr/>");
        textParts.push("---");
      }
    });
    closeList();
    return { html: htmlParts.join(""), text: textParts.join("\n") };
  }

  /** 判断当前是否显式选中了非文本原子对象（图片/表格/文本框/图表/形状等），且未处于内部文字拖选态 */
  _getSelectedAtomShortcutInfo() {
    const stage = document.getElementById("docStageViewport");
    if (!stage || !this.config) return null;
    const selDom = stage.querySelector(".doc-atom-block.selected[data-blk-id], .doc-fb-frame.selected[data-blk-id]");
    if (!selDom) return null;
    const bid = selDom.dataset.blkId;
    const idx = (this.config.blocks || []).findIndex((b) => b.id === bid && !TEXT_FLOW_TYPES.has(b.type));
    if (idx < 0) return null;
    const blk = this.config.blocks[idx];
    const active = document.activeElement;
    const inAtomEdit = Boolean(active && active.closest?.(".doc-atom-block [contenteditable='true']"));
    const sel = window.getSelection();
    const hasAtomTextSel = Boolean(
      inAtomEdit &&
      sel &&
      sel.rangeCount > 0 &&
      !sel.isCollapsed &&
      active.contains(sel.anchorNode)
    );
    return { blk, idx, bid, inAtomEdit, hasAtomTextSel };
  }

  /** 按当前选区/全选/原子块选中态收集待复制的结构化负载（支持行内片段、跨段混选原子块、整篇全选、单选图片/表格/文本框等控件） */
  _buildDocClipboardPayload() {
    if (!this.config) return null;
    const surface = this._getSurface();

    // 1. 优先检测当前显式选中的原子对象（图片/表格/文本框/图表/形状/嵌入表单等），直接打包且不触发正文同步与重排，彻底避免 Ctrl+C 引起视口跳转
    if (!this._allSelected) {
      const atomInfo = this._getSelectedAtomShortcutInfo();
      if (atomInfo && !atomInfo.hasAtomTextSel) {
        const copy = structuredClone(atomInfo.blk);
        delete copy.olStart;
        delete copy.olReset;
        const ser = this._serializeBlocksToHtmlAndText([copy]);
        return { kind: "blocks", blocks: [copy], html: ser.html, text: ser.text, singleId: atomInfo.blk.id };
      }
    }

    this._syncBlocksFromSurface(surface);

    // 2. Ctrl+A 全选：整篇文档全部文本段落 + 全部原子对象（表格/图片/图表/表单/KPI/封面等）
    if (this._allSelected) {
      const blocks = structuredClone(this.config.blocks || []);
      const ser = this._serializeBlocksToHtmlAndText(blocks);
      return { kind: "blocks", blocks, html: ser.html, text: ser.text, isAll: true };
    }

    const rng = this._getActiveRangeInSurface();
    // 2. 文本选区存在（段内局部选字 OR 跨多段/跨原子块选区）
    if (surface && rng && !rng.collapsed) {
      const hitChildren = [...surface.children].filter((el) => {
        try { return rng.intersectsNode(el); } catch { return false; }
      });

      // 2a. 仅在同一文本段落内选取了局部片段（未跨越其他块且未包含原子块）-> 保留行内富文本片段
      if (hitChildren.length === 1 && hitChildren[0].classList?.contains("doc-flow-node")) {
        const el = hitChildren[0];
        const frag = rng.cloneContents();
        const holder = document.createElement("div");
        holder.appendChild(frag);
        const cleanHtml = sanitizeInlineRichNode(holder);
        const cleanText = rng.toString();
        const fullTxt = this._extractCleanText(el);
        // 若选中整段文字，保留完整段落块样式；若为段内局部词句，保持行内片段便于无缝贴入句子中间
        if (cleanText.length < fullTxt.length) {
          return { kind: "inline", html: cleanHtml || esc(cleanText), text: cleanText };
        }
      }

      // 2b. 跨多段或包含原子块：精确组装块列表（首尾段落截取选中范围，中间块与原子块 100% 完整保留）
      const blkMap = new Map((this.config.blocks || []).map((b) => [b.id, b]));
      const collected = [];
      hitChildren.forEach((el, idx) => {
        const bid = el.dataset?.blkId;
        const orig = blkMap.get(bid);
        if (!orig) return;
        const copy = orig.type === "table" ? this._snapshotTableBlockForCopy(orig) : structuredClone(orig);
        delete copy.olStart;
        delete copy.olReset;
        if (el.classList?.contains("doc-flow-node") && (idx === 0 || idx === hitChildren.length - 1)) {
          try {
            const sub = document.createRange();
            sub.selectNodeContents(el);
            if (idx === 0) sub.setStart(rng.startContainer, rng.startOffset);
            if (idx === hitChildren.length - 1) sub.setEnd(rng.endContainer, rng.endOffset);
            const frag = sub.cloneContents();
            const holder = document.createElement("div");
            holder.appendChild(frag);
            const partTxt = (holder.innerText || holder.textContent || "").replace(/\r/g, "");
            const partHtml = sanitizeInlineRichNode(holder);
            copy.text = partTxt;
            if (partHtml && (INLINE_HTML_TAG_RE.test(partHtml) || /<br/i.test(partHtml))) copy.html = partHtml;
            else delete copy.html;
          } catch {
            // 保留整段
          }
        }
        collected.push(copy);
      });
      if (collected.length) {
        const ser = this._serializeBlocksToHtmlAndText(collected);
        return { kind: "blocks", blocks: collected, html: ser.html, text: ser.text, hitIds: hitChildren.map((c) => c.dataset?.blkId).filter(Boolean) };
      }
    }

    // 3. 单选了某个原子块（如表格/图表/图片/报表/KPI/封面）或光标停在某段
    const blk = this.selectedBlock;
    if (!blk) return null;
    const copy = blk.type === "table" ? this._snapshotTableBlockForCopy(blk) : structuredClone(blk);
    delete copy.olStart;
    delete copy.olReset;
    const ser = this._serializeBlocksToHtmlAndText([copy]);
    return { kind: "blocks", blocks: [copy], html: ser.html, text: ser.text, singleId: blk.id };
  }

  /** 为表格块生成高保真复制快照：完整固化当前渲染宽度、列宽、行高、布局模式、对齐缩进、合并与样式 */
  _snapshotTableBlockForCopy(blk) {
    const copy = structuredClone(blk);
    const mode = copy.layoutMode || "inline";
    const isFloatOrWrap = mode === "float_front" || mode === "float_back" || mode === "wrap_left" || mode === "wrap_right";
    if (isFloatOrWrap && !(Number(copy.w || 0) > 0)) {
      const card = document.querySelector(`.doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
      const zoom = this.zoom || 1;
      const rw = card ? Math.round(card.getBoundingClientRect().width / zoom) : 0;
      if (rw > 40) copy.w = rw;
    }
    return copy;
  }

  /** 将文档富剪贴板写入系统剪贴板（结构化标记 + text/html + text/plain），剪切时同步删除源对象 */
  async _writeDocClipboard(isCut = false, nativeEvent = null) {
    const payload = this._buildDocClipboardPayload();
    if (!payload) return false;
    const marker = encodeThClip(TH_CLIP_DOC_TAG, { kind: payload.kind, blocks: payload.blocks || [], html: payload.html || "", text: payload.text || "" });
    const fullHtml = wrapCfHtml(`${marker}${payload.html || esc(payload.text || "")}`);

    if (nativeEvent && nativeEvent.clipboardData) {
      nativeEvent.preventDefault();
      nativeEvent.clipboardData.setData("text/html", fullHtml);
      nativeEvent.clipboardData.setData("text/plain", payload.text || "");
      try { nativeEvent.clipboardData.setData("application/x-report-doc", JSON.stringify({ kind: payload.kind, blocks: payload.blocks || [], html: payload.html || "", text: payload.text || "" })); } catch { /* ignore */ }
    } else {
      await safeWriteClipboardRich(fullHtml, payload.text || "");
    }

    if (isCut) {
      this._deleteDocSelectedScope(payload);
    }
    showToast(isCut ? "已剪切（含格式与对象）" : t("msg.copied"), "ok");
    return true;
  }

  /** 键盘 Delete/Backspace 删除当前高亮选中的非文本原子对象（处于对象内部可编辑文本区时放行） */
  /** 在指定块之后（或之前）插入一个干净普通正文段落并自动亮出键盘光标 */
  _insertParagraphAfterBlock(refBlkId = null, insertBefore = false) {
    if (!this.config) return;
    this._pushUndo();
    const blocks = this.config.blocks || (this.config.blocks = []);
    const newId = `b_p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const newBlk = { id: newId, type: "paragraph", text: "" };
    if (refBlkId) {
      const idx = blocks.findIndex((b) => b.id === refBlkId);
      if (idx >= 0) {
        blocks.splice(insertBefore ? idx : idx + 1, 0, newBlk);
      } else {
        blocks.push(newBlk);
      }
    } else {
      blocks.push(newBlk);
    }
    this.selectedBlockId = newId;
    this.renderStage();
    const nextEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(newId)}"]`);
    if (nextEl) this._placeCaretInFlowNode(nextEl, false);
    this.syncToolbarUI();
    this.renderProps();
  }

  _tryDeleteSelectedAtomOnKey(e) {
    if (!this.config || this.hfEditMode || this.locked) return false;
    const active = document.activeElement;
    if (active && ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) return false;
    // 若焦点正位于文本框、形状标签、表格单元格、注释或艺术字内部输入文字，绝不拦截
    if (active && active.closest?.(".doc-atom-block [contenteditable='true']")) return false;
    // 若当前激活的是静态表格单格且该格内嵌了组件，优先直接删除该内嵌组件
    if (this._activeStblCell?.bid && this.selectedBlockId === this._activeStblCell.bid) {
      const tblBlk = (this.config.blocks || []).find((b) => b.id === this._activeStblCell.bid);
      if (tblBlk?.staticGrid) {
        const m = this._resolveStblMasterCell(tblBlk.staticGrid, this._activeStblCell.r, this._activeStblCell.c);
        const cell = tblBlk.staticGrid.cells?.[`${m.r},${m.c}`];
        if (cell?.widget) {
          dismissInlineImageEditor();
          e.preventDefault();
          e.stopPropagation();
          this._pushUndo();
          delete cell.widget;
          this.renderStage();
          this.renderProps();
          return true;
        }
      }
    }
    const stage = document.getElementById("docStageViewport");
    const selAtom = stage?.querySelector(".doc-atom-block.selected[data-blk-id], .doc-fb-frame.selected[data-blk-id]");
    let bid = selAtom?.dataset?.blkId || "";
    if (!bid && this.selectedBlockId) {
      const cand = (this.config.blocks || []).find((b) => b.id === this.selectedBlockId);
      const inFlowCaret = Boolean(active?.classList?.contains("doc-word-surface") && window.getSelection()?.rangeCount);
      if (cand && !TEXT_FLOW_TYPES.has(cand.type) && !inFlowCaret) {
        bid = cand.id;
      }
    }
    if (!bid) return false;
    const idx = (this.config.blocks || []).findIndex((b) => b.id === bid);
    if (idx < 0) return false;
    const blk = this.config.blocks[idx];
    if (!blk || TEXT_FLOW_TYPES.has(blk.type)) return false;
    dismissInlineImageEditor();
    e.preventDefault();
    e.stopPropagation();
    this._handleBlockAction("del", idx);
    return true;
  }

  /** 删除当前全选/跨块/原子块选区 */
  _deleteDocSelectedScope(payload = null) {
    if (!this.config) return;
    const surface = this._getSurface();
    this._pushUndo();
    if (this._allSelected || payload?.isAll) {
      this._clearSelectAll();
      const emptyBlk = { id: `b_p_${Date.now().toString(36)}`, type: "paragraph", align: "left", text: "" };
      this.config.blocks = [emptyBlk];
      this.selectedBlockId = emptyBlk.id;
      this.renderAll();
      requestAnimationFrame(() => {
        const el = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(emptyBlk.id)}"]`);
        if (el) this._placeCaretInFlowNode(el, false);
      });
      return;
    }
    const rng = this._getActiveRangeInSurface();
    if (rng && !rng.collapsed) {
      // 删除跨越的全部原子块，再删文本选区
      if (surface) {
        [...surface.children].forEach((ch) => {
          if (ch.dataset?.atom === "1") {
            try { if (rng.intersectsNode(ch)) ch.remove(); } catch { /* ignore */ }
          }
        });
      }
      document.execCommand("delete", false, null);
      this._syncBlocksFromSurface(surface);
      this.renderProps();
      return;
    }
    if (payload?.singleId) {
      const idx = this.config.blocks.findIndex((b) => b.id === payload.singleId);
      if (idx >= 0) this._handleBlockAction("del", idx);
    }
  }

  /** 将一组块（带自动新 ID）精确插入到当前光标位置（支持空段替换 / 段首前插 / 段中拆段插入 / 段尾后插 / 全选整篇替换） */
  _insertBlocksAtSelection(rawBlocks) {
    if (!this.config || !Array.isArray(rawBlocks) || !rawBlocks.length) return;
    this._pushUndo();
    const mkId = (t, i) => `b_${(t || "p").slice(0, 3)}_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 5)}`;
    const clones = rawBlocks.map((b, i) => {
      const c = { ...structuredClone(b), id: mkId(b.type, i) };
      if (c.layoutMode === "float_front" || c.layoutMode === "float_back") {
        const origW = Number(c.w || 0);
        const cl = this._clampDocBlockBounds(c, { x: Number(c.x ?? 36) + 20, y: Number(c.y ?? 80) + 20 });
        c.x = cl.x;
        c.y = cl.y;
        c.w = origW > 0 ? Math.min(cl.contentW, origW) : cl.w;
      }
      return c;
    });
    if (clones.some((c) => c.type === "table")) {
      this._stblSel = null;
      this._activeStblCell = null;
      this._hideStblTablePopup?.();
    }

    if (this._allSelected) {
      this._clearSelectAll();
      this.config.blocks = clones;
    } else {
      const surface = this._getSurface();
      let rng = this._getActiveRangeInSurface();
      if (rng && !rng.collapsed) {
        document.execCommand("delete", false, null);
        this._syncBlocksFromSurface(surface);
        rng = this._getActiveRangeInSurface();
      } else if (surface) {
        // 先确保刚回车拆出的新段已同步到模型并校准 selectedBlockId
        this._syncBlocksFromSurface(surface);
        rng = this._getActiveRangeInSurface();
      }

      const activeFlow = rng && surface ? this._findFlowNode(rng.startContainer, surface) : null;

      // 单段无列表普通文本在非空段落内部粘贴时，直接行内融入当前光标位置（完全对齐 Word）
      if (
        clones.length === 1 &&
        clones[0].type === "paragraph" &&
        !clones[0].listType &&
        activeFlow &&
        rng &&
        this._extractCleanText(activeFlow).trim()
      ) {
        const inlineHtml = clones[0].html || esc(clones[0].text || "").replace(/\n/g, "<br>");
        if (inlineHtml) {
          document.execCommand("insertHTML", false, inlineHtml);
          this._saveSelection();
          this._syncBlocksFromSurface(surface);
          this.syncToolbarUI();
          this.renderProps();
          return;
        }
      }

      const anchorId = activeFlow?.dataset?.blkId || this.selectedBlockId;
      const curIdx = this.config.blocks.findIndex((b) => b.id === anchorId);
      const curBlk = curIdx >= 0 ? this.config.blocks[curIdx] : null;
      const curIsEmptyPara = Boolean(curBlk && curBlk.type === "paragraph" && !(curBlk.text || "").trim() && !curBlk.html);

      let insertAt = this.config.blocks.length;
      let insertedLen = clones.length;

      if (curIsEmptyPara) {
        // 1. 当前为空正文段：原地替换为粘贴块，避免产生多余空行
        insertAt = curIdx;
        this.config.blocks.splice(curIdx, 1, ...clones);
      } else if (curIdx >= 0 && activeFlow && rng && TEXT_FLOW_TYPES.has(curBlk.type)) {
        const atStart = this._isCaretAtStartOf(activeFlow, rng);
        const atEnd = this._isCaretAtEndOf(activeFlow, rng);
        if (atStart) {
          // 2. 光标在非空段最开头：精确插在当前段之前
          insertAt = curIdx;
          this.config.blocks.splice(curIdx, 0, ...clones);
        } else if (!atEnd) {
          // 3. 光标在段落文字中间：按光标位置拆成前半段 + 粘贴块 + 后半段
          const tailRange = document.createRange();
          tailRange.setStart(rng.endContainer, rng.endOffset);
          tailRange.setEnd(activeFlow, activeFlow.childNodes.length);
          const tailHolder = document.createElement("div");
          tailHolder.appendChild(tailRange.extractContents());
          const headTxt = this._extractCleanText(activeFlow);
          const headHtml = this._extractCleanHtml(activeFlow, headTxt);
          const tailTxt = this._extractCleanText(tailHolder);
          const tailHtml = this._extractCleanHtml(tailHolder, tailTxt);

          curBlk.text = headTxt;
          if (headHtml) curBlk.html = headHtml;
          else delete curBlk.html;

          const tailBlk = { ...structuredClone(curBlk), id: mkId("p", 98), text: tailTxt };
          delete tailBlk.olStart;
          delete tailBlk.olReset;
          delete tailBlk.bookmark;
          delete tailBlk.comments;
          if (tailHtml) tailBlk.html = tailHtml;
          else delete tailBlk.html;

          const toInsert = tailTxt || tailHtml ? [...clones, tailBlk] : clones;
          insertAt = curIdx + 1;
          insertedLen = toInsert.length;
          this.config.blocks.splice(curIdx + 1, 0, ...toInsert);
        } else {
          // 4. 光标在段尾：紧接当前段之后插入
          insertAt = curIdx + 1;
          this.config.blocks.splice(curIdx + 1, 0, ...clones);
        }
      } else if (curIdx >= 0) {
        insertAt = curIdx + 1;
        this.config.blocks.splice(curIdx + 1, 0, ...clones);
      } else {
        insertAt = this.config.blocks.length;
        this.config.blocks.push(...clones);
      }

      // 连续有序列表粘贴归一化：自动续接前后相邻的有序列表编号，避免粘贴项把编号强行重置为 1. 或 2.
      const isInlineImg = (b) => b && b.type === "chart" && b.chartType === "image";
      let prevNonImg = null;
      for (let pi = insertAt - 1; pi >= 0; pi--) {
        if (!isInlineImg(this.config.blocks[pi])) {
          prevNonImg = this.config.blocks[pi];
          break;
        }
      }
      if (prevNonImg && prevNonImg.listType === "ol") {
        for (let k = insertAt; k < insertAt + insertedLen; k++) {
          const b = this.config.blocks[k];
          if (!b || isInlineImg(b)) continue;
          if (b.listType === "ol") {
            delete b.olStart;
            delete b.olReset;
          } else {
            break;
          }
        }
      }
      let lastInsertedNonImg = null;
      for (let k = insertAt + insertedLen - 1; k >= insertAt; k--) {
        if (!isInlineImg(this.config.blocks[k])) {
          lastInsertedNonImg = this.config.blocks[k];
          break;
        }
      }
      if (lastInsertedNonImg && lastInsertedNonImg.listType === "ol") {
        for (let ni = insertAt + insertedLen; ni < this.config.blocks.length; ni++) {
          const b = this.config.blocks[ni];
          if (!b || isInlineImg(b)) continue;
          if (b.listType === "ol") {
            delete b.olStart;
            delete b.olReset;
          }
          break;
        }
      }
    }

    const last = clones[clones.length - 1];
    if (!TEXT_FLOW_TYPES.has(last.type) && this.config.blocks[this.config.blocks.length - 1]?.id === last.id) {
      this.config.blocks.push({ id: mkId("p", 99), type: "paragraph", align: "left", text: "" });
    }
    this.selectedBlockId = last.id;
    this.renderAll();
    requestAnimationFrame(() => {
      if (TEXT_FLOW_TYPES.has(last.type)) {
        const el = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(last.id)}"]`);
        if (el) this._placeCaretInFlowNode(el, true);
      }
    });
  }

  /** 将来自外部 Word / WPS / Excel / 网页的富文本 HTML 智能解析为 Report 文档块（含 <style> 类样式、表格、图片、WPS 列表、格式与符号） */
  _parseExternalHtmlToBlocks(htmlStr) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlStr, "text/html");
    const classRules = extractCssClassRules(doc);
    // 解析 Word / WPS 样式表中的 @list lX:levelY 定义，准确区分有序数字编号(ol)与无序圆点(ul)
    const msoListFormatMap = new Map();
    const allCssText = [...doc.querySelectorAll("style")].map((s) => s.textContent || "").join("\n") + "\n" + String(htmlStr || "");
    const listRuleRe = /@list\s+(l\d+)\s*:\s*(level\d+)\s*\{([^}]*)\}/gi;
    let lm;
    while ((lm = listRuleRe.exec(allCssText)) !== null) {
      const k = `${lm[1].toLowerCase()}:${lm[2].toLowerCase()}`;
      const bodyCss = lm[3].toLowerCase();
      if (/mso-level-number-format\s*:\s*bullet/.test(bodyCss)) {
        msoListFormatMap.set(k, "ul");
      } else if (/mso-level-number-format\s*:\s*(?:decimal|chinese|roman|alpha|ideograph|aiueo|ganada|japanese|korean)/.test(bodyCss) || /mso-level-text\s*:\s*["']?%\d/.test(bodyCss)) {
        msoListFormatMap.set(k, "ol");
      }
    }
    const body = doc.body;
    if (!body) return { kind: "blocks", blocks: [], blockedLocalImages: 0 };
    body.querySelectorAll("script,style,meta,link,title,iframe,object,embed").forEach((n) => n.remove());

    const blocks = [];
    let blockedLocalImages = 0;
    const extractBlockStyle = (el) => {
      const st = {};
      const cssMap = resolveElementCssMap(el, classRules);
      const al = String(cssMap["text-align"] || el.getAttribute("align") || "").toLowerCase();
      if (["left", "center", "right", "justify"].includes(al)) st.align = al;
      const col = rgbToHexColor(cssMap.color || "");
      if (col) st.color = col;
      const bgRaw = cssMap["background-color"] || (cssMap.background && !cssMap.background.includes("url(") ? cssMap.background.split(/\s+/)[0] : "") || "";
      const bg = rgbToHexColor(bgRaw);
      if (bg && bg.toLowerCase() !== "#ffffff") st.bg = bg;
      const fz = parseCssFontSizePx(cssMap["font-size"]);
      if (fz) st.fontSize = fz;
      const fw = String(cssMap["font-weight"] || "").toLowerCase();
      if (fw === "bold" || Number(fw) >= 600) st.bold = true;
      if (String(cssMap["font-style"] || "").toLowerCase() === "italic") st.italic = true;
      const ff = String(cssMap["font-family"] || "").replace(/["']/g, "").trim();
      if (ff) st.fontFamily = ff;
      const mlRaw = cssMap["margin-left"] || cssMap["padding-left"] || "";
      const mlVal = parseFloat(mlRaw);
      if (mlVal && mlVal >= 18) {
        const px = mlRaw.toLowerCase().endsWith("pt") ? mlVal * 1.3333 : mlVal;
        st.indent = Math.max(1, Math.min(6, Math.round(px / 24)));
      }
      // 提取 Word / WPS 首行缩进 (text-indent)、行距 (line-height) 与段前段后距 (margin-top / margin-bottom)
      const tiRaw = (cssMap["text-indent"] || "").toLowerCase();
      const tiVal = parseFloat(tiRaw);
      if (tiVal > 0) {
        if (tiRaw.endsWith("em") || tiRaw.includes("gd")) st.firstLineIndent = Math.min(4, Math.round(tiVal * 2) / 2);
        else {
          const px = tiRaw.endsWith("pt") ? tiVal * 1.3333 : tiRaw.endsWith("cm") ? tiVal * 37.8 : tiVal;
          if (px >= 14) st.firstLineIndent = Math.min(4, Math.max(1, Math.round(px / 14)));
        }
      }
      const lhRaw = cssMap["line-height"] || "";
      const lhVal = parseFloat(lhRaw);
      if (lhVal > 0) {
        if (lhRaw.endsWith("%")) st.lineHeight = Math.max(1.1, Math.min(2.5, Math.round((lhVal / 100) * 100) / 100));
        else if (!/[a-z]/i.test(lhRaw) && lhVal >= 1 && lhVal <= 3) st.lineHeight = lhVal;
      }
      const mtRaw = (cssMap["margin-top"] || "").toLowerCase();
      const mbRaw = (cssMap["margin-bottom"] || "").toLowerCase();
      const toPx = (raw) => {
        const v = parseFloat(raw);
        if (!v || v <= 0) return 0;
        return raw.endsWith("pt") ? Math.round(v * 1.333) : Math.round(v);
      };
      const mtPx = toPx(mtRaw);
      const mbPx = toPx(mbRaw);
      if (mtPx > 0 && mtPx <= 48) st.spaceBefore = mtPx;
      if (mbPx > 0 && mbPx <= 48) st.spaceAfter = mbPx;
      return st;
    };

    const pendingLocalImageBlocks = [];

    const pushImage = (imgEl) => {
      const src = (imgEl.getAttribute("src") || imgEl.getAttribute("o:href") || "").trim();
      if (/^file:\/\//i.test(src) || /^[A-Za-z]:[\\/]/.test(src)) {
        const imgBlk = {
          type: "chart",
          chartType: "image",
          title: imgEl.getAttribute("alt") || "粘贴图片",
          datasetCode: "",
          style: { url: "" },
          _pendingLocalSrc: src,
          layoutMode: "inline",
          align: "center",
          w: Math.min(580, Number(imgEl.getAttribute("width") || 0)) || 0,
          height: Math.max(80, Math.min(480, Number(imgEl.getAttribute("height") || 260))),
        };
        blocks.push(imgBlk);
        pendingLocalImageBlocks.push(imgBlk);
        blockedLocalImages++;
        return;
      }
      if (!/^(https?:\/\/|data:image\/)/i.test(src)) return;
      blocks.push({
        type: "chart",
        chartType: "image",
        title: imgEl.getAttribute("alt") || "粘贴图片",
        datasetCode: "",
        style: { url: src },
        layoutMode: "inline",
        align: "center",
        w: Math.min(580, Number(imgEl.getAttribute("width") || 0)) || 0,
        height: Math.max(80, Math.min(480, Number(imgEl.getAttribute("height") || 240))),
      });
    };

    /** 清理 Word / WPS 列表项中自动生成的 mso-list:Ignore 标记节点及被行内标签包裹的前导编号，先准确识别数字/圆点类型再剥离，彻底防止 1. 1. 双重编号与数字误变圆点 */
    const stripWordListPrefix = (el, forceMode = "") => {
      const clone = el.cloneNode(true);
      // 1. 先提取 mso-list:Ignore 中的原始序号文本（如 "1."、"3)"、"•"），再删除该节点
      let ignoreText = "";
      clone.querySelectorAll("*").forEach((child) => {
        const stAttr = (child.getAttribute("style") || "").toLowerCase();
        if (/mso-list\s*:\s*ignore/i.test(stAttr)) {
          ignoreText += (child.textContent || "");
          child.remove();
        }
      });
      clone.querySelectorAll("img, imagedata").forEach((im) => im.remove());
      let rich = sanitizeInlineRichNode(clone, classRules);
      let txt = (clone.innerText || clone.textContent || "").replace(/\r/g, "").replace(/\u00a0/g, " ").trim();

      let detectedNum = null;
      let listType = forceMode;
      const cleanIg = ignoreText.replace(/\u00a0/g, " ").trim();
      const igNumMatch = /^[（(]?(\d+)[.)）、）]?/.exec(cleanIg);
      const igUlMatch = /^[•·▪○●\-–—o§¨]/.test(cleanIg);
      const numMatch = /^[（(]?(\d+)[.)）、）]\s*/.exec(txt);
      const ulMatch = /^[•·▪○●\-–—]\s*/.exec(txt);
      // 读取当前节点的 mso-list:lX levelY 映射到 @list 定义
      const selfMsoStyle = (el.getAttribute?.("style") || "").toLowerCase();
      const msoRef = /mso-list\s*:\s*(l\d+)\s+(level\d+)/i.exec(selfMsoStyle);
      const cssListKind = msoRef ? (msoListFormatMap.get(`${msoRef[1].toLowerCase()}:${msoRef[2].toLowerCase()}`) || "") : "";

      if (igNumMatch) {
        detectedNum = Number(igNumMatch[1]);
        if (!listType) listType = "ol";
      } else if (numMatch) {
        detectedNum = Number(numMatch[1]);
        if (!listType) listType = "ol";
      } else if (igUlMatch || ulMatch) {
        if (!listType) listType = "ul";
      } else if (cssListKind && !listType) {
        listType = cssListKind;
      }

      if (listType === "ol") {
        txt = txt.replace(/^[（(]?\d+[.)）、）]\s*/, "").trim();
        // 剥离纯文本或被 <span>/<b>/<font> 等行内标签包裹的前导序号（如 <span style="color:#4F81BD">1. </span>）
        rich = rich
          .replace(/^(?:\s|&nbsp;)*(?:<(?:span|b|strong|font|em|i)[^>]*>(?:\s|&nbsp;)*)*[（(]?\d+[.)）、）](?:\s|&nbsp;)*(?:<\/(?:span|b|strong|font|em|i)>(?:\s|&nbsp;)*)*/i, "")
          .replace(/^(?:<(?:span|b|strong|font|em|i)[^>]*>(?:\s|&nbsp;)*<\/(?:span|b|strong|font|em|i)>(?:\s|&nbsp;)*)+/gi, "")
          .trim();
      } else if (listType === "ul") {
        txt = txt.replace(/^[•·▪○●\-–—]\s*/, "").trim();
        rich = rich
          .replace(/^(?:\s|&nbsp;)*(?:<(?:span|b|strong|font|em|i)[^>]*>(?:\s|&nbsp;)*)*[•·▪○●\-–—](?:\s|&nbsp;)*(?:<\/(?:span|b|strong|font|em|i)>(?:\s|&nbsp;)*)*/i, "")
          .replace(/^(?:<(?:span|b|strong|font|em|i)[^>]*>(?:\s|&nbsp;)*<\/(?:span|b|strong|font|em|i)>(?:\s|&nbsp;)*)+/gi, "")
          .trim();
      }
      return { txt, rich, listType, detectedNum };
    };

    const collectEmbeddedImages = (el) => {
      const list = [...el.querySelectorAll("img")];
      // 兼容 Word VML <v:imagedata src="file:///...">（若未已有同 src 的 <img>）
      const seen = new Set(list.map((x) => (x.getAttribute("src") || "").trim()));
      el.querySelectorAll("*").forEach((n) => {
        if (n.localName === "imagedata" || n.tagName.toLowerCase().endsWith(":imagedata")) {
          const s = (n.getAttribute("src") || n.getAttribute("o:href") || "").trim();
          if (s && !seen.has(s)) { seen.add(s); list.push(n); }
        }
      });
      return list;
    };

    const walkBlock = (node) => {
      if (node.nodeType === 3) {
        const txt = (node.nodeValue || "").replace(/\r/g, "").trim();
        if (txt) blocks.push({ type: "paragraph", align: "left", text: txt });
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toUpperCase();
      if (tag === "TABLE") {
        const grid = parseHtmlTableToGrid(node, classRules);
        if (grid) {
          const cols = [];
          for (let c = 0; c < grid.cols; c++) cols.push((grid.cells[`0,${c}`] || {}).display || "");
          blocks.push({ type: "table", title: "", datasetCode: "", columns: cols, staticGrid: grid, maxRows: grid.rows });
        }
        return;
      }
      if (tag === "IMG" || node.localName === "imagedata") { pushImage(node); return; }
      if (tag === "HR") { blocks.push({ type: "divider" }); return; }
      if (tag === "UL" || tag === "OL") {
        const lType = tag === "UL" ? "ul" : "ol";
        const olStartAttr = tag === "OL" ? Number(node.getAttribute("start") || 0) : 0;
        [...node.children].filter((c) => c.tagName === "LI").forEach((li, liIdx) => {
          const liImgs = collectEmbeddedImages(li);
          const { txt, rich } = stripWordListPrefix(li, lType);
          if (txt || rich) {
            const bObj = {
              type: "paragraph",
              align: "left",
              listType: lType,
              text: txt,
              ...(INLINE_HTML_TAG_RE.test(rich) ? { html: rich } : {}),
              ...extractBlockStyle(li),
            };
            if (lType === "ol" && liIdx === 0) {
              if (olStartAttr > 1) bObj.olStart = olStartAttr;
              else bObj.olReset = true;
            }
            blocks.push(bObj);
          }
          liImgs.forEach(pushImage);
        });
        return;
      }
      if (/^H[1-6]$/.test(tag)) {
        const lvl = Math.min(3, Number(tag[1]) || 2);
        const rich = sanitizeInlineRichNode(node, classRules);
        const txt = (node.innerText || node.textContent || "").replace(/\r/g, "").trim();
        if (txt) blocks.push({ type: "heading", level: lvl, align: "left", text: txt, ...(INLINE_HTML_TAG_RE.test(rich) ? { html: rich } : {}), ...extractBlockStyle(node) });
        return;
      }
      if (tag === "BLOCKQUOTE") {
        const rich = sanitizeInlineRichNode(node, classRules);
        const txt = (node.innerText || node.textContent || "").replace(/\r/g, "").trim();
        if (txt) blocks.push({ type: "callout", align: "left", text: txt, ...(INLINE_HTML_TAG_RE.test(rich) ? { html: rich } : {}), ...extractBlockStyle(node) });
        return;
      }
      if (["P", "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "FOOTER"].includes(tag)) {
        const hasBlockChild = [...node.children].some((c) => ["TABLE", "P", "DIV", "H1", "H2", "H3", "H4", "UL", "OL", "BLOCKQUOTE", "HR", "SECTION", "ARTICLE"].includes(c.tagName.toUpperCase()));
        if (hasBlockChild) {
          [...node.childNodes].forEach(walkBlock);
          return;
        }
        const imgs = collectEmbeddedImages(node);
        const rawStyleAttr = (node.getAttribute("style") || "").toLowerCase();
        const clsStr = (node.getAttribute("class") || "").toLowerCase();
        const hasMsoListChild = Boolean(node.querySelector('[style*="mso-list"]'));
        const isWpsList = node.classList?.contains("MsoListParagraph") || rawStyleAttr.includes("mso-list") || hasMsoListChild;
        // 识别 Word / WPS 标题样式（MsoTitle / MsoHeading1~3 / mso-outline-level）自动映射为 heading
        let detectedHeadLvl = 0;
        if (/\bmsotitle\b|\bmsoheading1\b/.test(clsStr) || /mso-outline-level\s*:\s*1\b/.test(rawStyleAttr)) detectedHeadLvl = 1;
        else if (/\bmsoheading2\b/.test(clsStr) || /mso-outline-level\s*:\s*2\b/.test(rawStyleAttr)) detectedHeadLvl = 2;
        else if (/\bmsoheading[3-6]\b/.test(clsStr) || /mso-outline-level\s*:\s*[3-6]\b/.test(rawStyleAttr)) detectedHeadLvl = 3;

        let txt = "";
        let rich = "";
        let listType = "";
        let detectedNum = null;
        if (isWpsList && !detectedHeadLvl) {
          const stripped = stripWordListPrefix(node, "");
          txt = stripped.txt;
          rich = stripped.rich;
          listType = stripped.listType || "ul";
          detectedNum = stripped.detectedNum;
        } else {
          const clone = node.cloneNode(true);
          clone.querySelectorAll("img, imagedata").forEach((im) => im.remove());
          rich = sanitizeInlineRichNode(clone, classRules);
          txt = (clone.innerText || clone.textContent || "").replace(/\r/g, "").trim();
        }
        if (txt || rich) {
          const bSt = extractBlockStyle(node);
          if (detectedHeadLvl) {
            blocks.push({ type: "heading", level: detectedHeadLvl, align: "left", text: txt, ...(INLINE_HTML_TAG_RE.test(rich) ? { html: rich } : {}), ...bSt });
          } else {
            if (listType) bSt.listType = listType;
            // 仅在连续有序列表的首项（前一个非插图块不是 ol）记录起始编号，后续连续项自然递增以便回车/删段顺移
            let prevNonImg = null;
            for (let pi = blocks.length - 1; pi >= 0; pi--) {
              if (!(blocks[pi].type === "chart" && blocks[pi].chartType === "image")) {
                prevNonImg = blocks[pi];
                break;
              }
            }
            const isFirstOlItem = !prevNonImg || prevNonImg.listType !== "ol";
            if (listType === "ol" && detectedNum === 1) bSt.olReset = true;
            else if (listType === "ol" && isFirstOlItem && detectedNum && detectedNum > 1) bSt.olStart = detectedNum;
            blocks.push({ type: "paragraph", align: "left", text: txt, ...(INLINE_HTML_TAG_RE.test(rich) || /<br/i.test(rich) ? { html: rich } : {}), ...bSt });
          }
        } else if (tag === "P" && !imgs.length && (/&nbsp;|\u00a0|<br/i.test(node.innerHTML || ""))) {
          // 保留 Word 显式空行占位段（连续空段合并防爆炸）
          const prev = blocks[blocks.length - 1];
          if (!prev || prev.type !== "paragraph" || prev.text) {
            blocks.push({ type: "paragraph", align: "left", text: "" });
          }
        }
        imgs.forEach(pushImage);
        return;
      }
      const rich = sanitizeInlineRichNode(node, classRules);
      const txt = (node.innerText || node.textContent || "").replace(/\r/g, "").trim();
      if (txt || rich) {
        blocks.push({ type: "paragraph", align: "left", text: txt, ...(INLINE_HTML_TAG_RE.test(rich) ? { html: rich } : {}) });
      }
    };

    [...body.childNodes].forEach(walkBlock);

    if (
      blocks.length === 1 &&
      blocks[0].type === "paragraph" &&
      !blocks[0].listType &&
      !body.querySelector("table,img,h1,h2,h3,ul,ol,blockquote,hr") &&
      body.querySelectorAll("p,div").length <= 1
    ) {
      return { kind: "inline", html: blocks[0].html || esc(blocks[0].text || ""), text: blocks[0].text || "", blockedLocalImages, pendingLocalImageBlocks };
    }
    return { kind: "blocks", blocks, blockedLocalImages, pendingLocalImageBlocks };
  }

  /** 统一富文本粘贴处理器（防 WPS 快照图劫持 + 内部结构化块 + 跨报表粘贴 + 单图截图 + WPS/Word/Excel HTML + 纯文本） */
  _handleDocRichPaste(clipboardData) {
    if (!clipboardData || !this.config) return;
    if (this.locked) { showToast("当前文档已锁定，禁止粘贴修改", "warn"); return; }

    const htmlStr = clipboardData.getData("text/html") || "";
    const plainStr = clipboardData.getData("text/plain") || "";
    const imgItem = [...(clipboardData.items || [])].find((it) => it.kind === "file" && /^image\//i.test(it.type));
    const imgFile = imgItem?.getAsFile() || [...(clipboardData.files || [])].find((f) => /^image\//i.test(f.type));

    // 1. 仅当纯截图/纯图片或 WPS 单图复制时走图片粘贴（彻底避免 WPS 表格/文档附带快照图劫持可编辑表格与文字！）
    if (shouldPreferImageFilePaste(imgFile, htmlStr, plainStr)) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return;
        this._insertBlocksAtSelection([{
          type: "chart",
          chartType: "image",
          title: imgFile.name || "粘贴图片",
          datasetCode: "",
          style: { url: dataUrl },
          layoutMode: "inline",
          align: "center",
          w: 0,
          height: 220,
        }]);
        showToast("已粘贴图片", "ok");
      };
      reader.readAsDataURL(imgFile);
      return;
    }

    // 2. 检测 Report 文档结构化负载（内部跨段/全选/跨文档/控件对象 100% 零损耗还原）
    let docClip = null;
    try {
      const rawCustom = clipboardData.getData("application/x-report-doc");
      if (rawCustom) docClip = JSON.parse(rawCustom);
    } catch { /* ignore */ }
    if (!docClip) docClip = decodeThClipFromHtml(htmlStr, TH_CLIP_DOC_TAG);
    // HTTP 等非安全上下文或跨模板/跨标签页复制时，系统剪贴板可能降级为纯文本，自动匹配最新共享跨模板剪贴板还原对象
    const crossMem = readCrossTemplateClip();
    if (!docClip && crossMem && crossMem.tag === TH_CLIP_DOC_TAG && crossMem.payload) {
      const memTxt = String(crossMem.payload.text || "").trim();
      const clipTxt = String(plainStr || "").trim();
      const hasObjBlocks = Array.isArray(crossMem.payload.blocks) && crossMem.payload.blocks.some((b) => !TEXT_FLOW_TYPES.has(b.type));
      if ((!htmlStr || !/<(table|img|p|div|h[1-6]|li)\b/i.test(htmlStr)) && (!clipTxt || clipTxt === memTxt || (hasObjBlocks && Date.now() - Number(crossMem.ts || 0) < 30_000))) {
        docClip = crossMem.payload;
      }
    }
    if (docClip) {
      if (docClip.kind === "inline" && docClip.html) {
        const surface = this._getSurface();
        if (surface) {
          this._pushUndo();
          this._restoreSelection();
          const safeClipHtml = this._sanitizePasteInlineHtml(docClip.html || "");
          document.execCommand("insertHTML", false, safeClipHtml);
          this._saveSelection();
          this._syncBlocksFromSurface(surface);
          return;
        }
      }
      if (Array.isArray(docClip.blocks) && docClip.blocks.length) {
        this._insertBlocksAtSelection(docClip.blocks);
        return;
      }
    }

    // 2.5 检测 Report 大屏公用组件结构化数据（跨模板从大屏设计器粘贴 1 个或多个公用组件到文档！）
    let biClip = decodeThClipFromHtml(htmlStr, TH_CLIP_BI_TAG);
    if (!biClip && crossMem && crossMem.tag === TH_CLIP_BI_TAG && crossMem.payload) {
      const clipTxt = String(plainStr || "").trim();
      const memTxt = String(crossMem.payload.plainText || crossMem.payload.title || "").trim();
      if (!htmlStr || !/<(table|img|p|div|h[1-6]|li)\b/i.test(htmlStr)) {
        if (!clipTxt || clipTxt === memTxt || Date.now() - Number(crossMem.ts || 0) < 30_000) {
          biClip = crossMem.payload;
        }
      }
    }
    if (biClip && Array.isArray(biClip.widgets) && biClip.widgets.length) {
      const docBlks = biClip.widgets.map((bw) => toDocBlockFromBi(bw)).filter(Boolean);
      if (docBlks.length) {
        this._insertBlocksAtSelection(docBlks);
        showToast(`已跨模板粘贴 ${docBlks.length} 个公用组件`, "ok");
        return;
      }
    }

    // 3. 检测 Report 表单结构化数据（支持跨模板粘贴表单单元格区域、表格或单个悬浮/内嵌图表/图片/文本框/形状对象！）
    let rptClip = decodeThClipFromHtml(htmlStr, TH_CLIP_RPT_TAG);
    if (!rptClip && crossMem && crossMem.tag === TH_CLIP_RPT_TAG && crossMem.payload) {
      const clipTxt = String(plainStr || "").trim();
      const memTxt = String(crossMem.payload.plainText || crossMem.payload.title || "").trim();
      if (!htmlStr || !/<(table|img|p|div|h[1-6]|li)\b/i.test(htmlStr)) {
        if (!clipTxt || clipTxt === memTxt || (crossMem.payload.kind === "widget" && Date.now() - Number(crossMem.ts || 0) < 30_000)) {
          rptClip = crossMem.payload;
        }
      }
    }
    if (rptClip && rptClip.kind === "widget" && rptClip.chart) {
      const docBlk = toDocBlockFromReport(rptClip.chart);
      if (docBlk) {
        this._insertBlocksAtSelection([docBlk]);
        showToast("已无损跨模板粘贴带数据源组件", "ok");
      }
      return;
    }
    if (rptClip && Array.isArray(rptClip.matrix) && rptClip.matrix.length) {
      const shiftFormula = (expr, dr, dc) => {
        if (!dr && !dc) return expr;
        if (typeof expr !== "string" || !expr.startsWith("=")) return expr;
        const col2Idx = (s) => [...s.toUpperCase()].reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
        const idx2Col = (i) => {
          let n = i + 1, out = "";
          while (n > 0) { const rem = (n - 1) % 26; out = String.fromCharCode(65 + rem) + out; n = Math.floor((n - 1) / 26); }
          return out;
        };
        return expr.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (full, absC, colS, absR, rowS) => {
          const nc = absC ? col2Idx(colS) : Math.max(0, col2Idx(colS) + dc);
          const nr = absR ? Number(rowS) - 1 : Math.max(0, Number(rowS) - 1 + dr);
          return `${absC}${idx2Col(nc)}${absR}${nr + 1}`;
        });
      };
      const dr = -Number(rptClip.srcR1 || 0);
      const dc = -Number(rptClip.srcC1 || 0);
      const gCells = {};
      const cols = [];
      let hasDynamicDef = false;
      for (let r = 0; r < rptClip.rows; r++) {
        for (let c = 0; c < rptClip.cols; c++) {
          const cell = (rptClip.matrix[r] || [])[c] || {};
          let val = String(cell.value ?? "");
          if (val.startsWith("=")) {
            val = shiftFormula(val, dr, dc);
            hasDynamicDef = true;
          } else if (val.includes("#{")) {
            hasDynamicDef = true;
          }
          gCells[`${r},${c}`] = {
            display: val,
            value: val,
            style: cell.style ? JSON.parse(JSON.stringify(cell.style)) : { border: true },
            ...(cell.comment ? { comment: cell.comment } : {}),
            ...(cell.richHtml ? { html: cell.richHtml } : {}),
          };
          if (r === 0) cols.push(val || "");
        }
      }
      const normMerges = (rptClip.merges || []).map((m) => ({
        r1: Number(m.r1 ?? m.dr1 ?? 0),
        c1: Number(m.c1 ?? m.dc1 ?? 0),
        r2: Number(m.r2 ?? m.dr2 ?? 0),
        c2: Number(m.c2 ?? m.dc2 ?? 0),
      })).filter((m) => m.r2 >= m.r1 && m.c2 >= m.c1);
      const newBlks = [{
        type: "table",
        title: rptClip.sheetName || "",
        datasetCode: "",
        columns: cols,
        staticGrid: {
          rows: rptClip.rows,
          cols: rptClip.cols,
          cells: gCells,
          merges: normMerges,
          ...(rptClip.colWidths ? { colWidths: JSON.parse(JSON.stringify(rptClip.colWidths)) } : {}),
          ...(rptClip.rowHeights ? { rowHeights: JSON.parse(JSON.stringify(rptClip.rowHeights)) } : {}),
          ...(rptClip.condFormats ? { condFormats: JSON.parse(JSON.stringify(rptClip.condFormats)) } : {}),
          ...(rptClip.groupSubtotal ? { groupSubtotal: JSON.parse(JSON.stringify(rptClip.groupSubtotal)) } : {}),
          ...(rptClip.pageSubtotal ? { pageSubtotal: true } : {}),
          ...(Array.isArray(rptClip.datasetCodes) && rptClip.datasetCodes.length ? { datasetCodes: [...rptClip.datasetCodes] } : {}),
          dynamicSheet: hasDynamicDef,
        },
        maxRows: rptClip.rows,
      }];
      (rptClip.charts || []).forEach((ch) => {
        const cb = toDocBlockFromReport(ch);
        if (cb) newBlks.push(cb);
      });
      this._insertBlocksAtSelection(newBlks);
      showToast(hasDynamicDef ? "已无损粘贴动态表单（保留数据源、公式与风格）" : "已粘贴表单表格", "ok");
      return;
    }

    // 4. 外部富文本 HTML（Word / WPS / Excel / 网页：保留格式、表格、图片、公式、符号）
    if (htmlStr && /<[a-z]/i.test(htmlStr)) {
      const parsed = this._parseExternalHtmlToBlocks(htmlStr);
      if (parsed.kind === "inline" && parsed.html) {
        const surface = this._getSurface();
        if (surface) {
          this._pushUndo();
          this._restoreSelection();
          document.execCommand("insertHTML", false, parsed.html);
          this._saveSelection();
          this._syncBlocksFromSurface(surface);
          return;
        }
      }
      if (parsed.blocks && parsed.blocks.length) {
        this._insertBlocksAtSelection(parsed.blocks);
        // 自动通过本机后端安全还原 Word / WPS 临时目录 file:/// 图片为持久化 Base64 DataURL
        const pending = parsed.pendingLocalImageBlocks || [];
        if (pending.length) {
          this._resolvePastedLocalClipImages(pending);
        }
        return;
      }
    }

    // 5. 纯文本 TSV 矩阵自动转为可编辑静态表格（如无 HTML 剪贴板的 Excel/CSV 复制）
    if (plainStr && plainStr.includes("\t")) {
      const tsvRows = parseTsvWithQuotes(plainStr);
      const maxCols = tsvRows.reduce((m, r) => Math.max(m, r.length), 0);
      if (tsvRows.length >= 2 && maxCols >= 2) {
        const gCells = {};
        const cols = [];
        tsvRows.forEach((row, rIdx) => {
          for (let cIdx = 0; cIdx < maxCols; cIdx++) {
            const v = String(row[cIdx] ?? "");
            gCells[`${rIdx},${cIdx}`] = { display: v, value: v, style: { border: true } };
            if (rIdx === 0) cols.push(v || "");
          }
        });
        this._insertBlocksAtSelection([{
          type: "table",
          title: "",
          datasetCode: "",
          columns: cols,
          staticGrid: { rows: tsvRows.length, cols: maxCols, cells: gCells, merges: [] },
          maxRows: tsvRows.length,
        }]);
        showToast(`已粘贴为 ${tsvRows.length}×${maxCols} 可编辑表格`, "ok");
        return;
      }
    }

    // 6. 兜底纯文本粘贴（保留公式与所有符号，多行自动拆段）
    if (plainStr) this._pastePlainText(plainStr);
  }

  /** 基于 DOMParser 的行内粘贴 HTML 白名单净化器，彻底拦截事件属性与危险协议 */
  _sanitizePasteInlineHtml(rawHtml) {
    const s = String(rawHtml || "").trim();
    if (!s) return "";
    try {
      const doc = new DOMParser().parseFromString(s, "text/html");
      const ALLOWED = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "SPAN", "SUB", "SUP", "MARK", "BR", "A", "INS", "DEL", "P", "DIV", "FONT"]);
      const walk = (root) => {
        Array.from(root.childNodes).forEach((ch) => {
          if (ch.nodeType === 1) {
            if (!ALLOWED.has(ch.tagName)) {
              ch.remove();
              return;
            }
            Array.from(ch.attributes).forEach((attr) => {
              const an = attr.name.toLowerCase();
              if (an.startsWith("on")) { ch.removeAttribute(attr.name); return; }
              if (an === "href" && ch.tagName === "A") {
                if (!/^(https?:\/\/|mailto:)/i.test(String(attr.value || "").trim())) ch.removeAttribute(attr.name);
              } else if (an === "style") {
                const rawSt = String(attr.value || "");
                if (/(expression|javascript:|vbscript:|data:|url\s*\(|@import|behavior\s*:)/i.test(rawSt)) {
                  ch.removeAttribute(attr.name);
                } else {
                  const SAFE_PROPS = new Set(["color", "background-color", "font-size", "font-weight", "font-style", "text-decoration", "text-align"]);
                  const kept = [];
                  rawSt.split(";").forEach((decl) => {
                    const idx = decl.indexOf(":");
                    if (idx <= 0) return;
                    const p = decl.slice(0, idx).trim().toLowerCase();
                    const v = decl.slice(idx + 1).trim();
                    if (SAFE_PROPS.has(p) && v && v.length <= 64 && /^[#a-zA-Z0-9.,%\s\-()]+$/.test(v)) {
                      kept.push(`${p}:${v}`);
                    }
                  });
                  if (kept.length) ch.setAttribute("style", kept.join(";"));
                  else ch.removeAttribute(attr.name);
                }
              } else if (!["class", "title", "color", "data-author", "data-time", "data-rev-id"].includes(an)) {
                ch.removeAttribute(attr.name);
              }
            });
            walk(ch);
          }
        });
      };
      walk(doc.body);
      return doc.body.innerHTML;
    } catch {
      return s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }
  }

  /** 右键菜单/按钮触发粘贴（优先读取系统富剪贴板 HTML/图片，回退内存结构化剪贴板与纯文本） */
  async _pasteFromSystemOrMemory() {
    if (this.locked) {
      showToast("文档已锁定，无法粘贴", "warn");
      return;
    }
    const items = await safeReadClipboardItems();
    for (const item of items) {
      try {
        const imgType = item.types.find((tp) => /^image\//i.test(tp));
        const imgBlob = imgType ? await item.getType(imgType) : null;
        const htmlText = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
        const plainText = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
        if (imgBlob || htmlText || plainText) {
          this._handleDocRichPaste({
            items: [],
            files: imgBlob ? [imgBlob] : [],
            getData: (tp) => (tp === "text/html" ? htmlText : tp === "text/plain" ? plainText : ""),
          });
          return;
        }
      } catch {
        // 浏览器权限限制或非 HTTPS 时回退同页结构化剪贴板 / readText
      }
    }
    const mem = readCrossTemplateClip();
    if (mem && mem.tag === TH_CLIP_DOC_TAG && mem.payload) {
      if (mem.payload.kind === "inline" && mem.payload.html) {
        const surface = this._getSurface();
        if (surface) {
          this._pushUndo();
          this._restoreSelection();
          document.execCommand("insertHTML", false, this._sanitizePasteInlineHtml(mem.payload.html));
          this._saveSelection();
          this._syncBlocksFromSurface(surface);
          return;
        }
      } else if (Array.isArray(mem.payload.blocks) && mem.payload.blocks.length) {
        this._insertBlocksAtSelection(mem.payload.blocks);
        return;
      }
    }
    if (mem && mem.tag === TH_CLIP_BI_TAG && mem.payload) {
      this._handleDocRichPaste({
        items: [], files: [],
        getData: (tp) => (tp === "text/html" ? encodeThClip(TH_CLIP_BI_TAG, mem.payload) : ""),
      });
      return;
    }
    if (mem && mem.tag === TH_CLIP_RPT_TAG && mem.payload) {
      this._handleDocRichPaste({
        items: [], files: [],
        getData: (tp) => (tp === "text/html" ? encodeThClip(TH_CLIP_RPT_TAG, mem.payload) : ""),
      });
      return;
    }
    const txt = await safeReadClipboardText();
    if (txt) this._pastePlainText(txt);
  }

  /** 将纯文本（单行或多行）按 Word 规则安全粘贴到当前光标处 */
  _pastePlainText(rawText) {
    const text = String(rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!text) return;
    const surface = this._getSurface();
    if (!surface) return;
    let rng = this._getActiveRangeInSurface();
    if (!rng && this.selectedBlockId) {
      const fallbackEl = surface.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(this.selectedBlockId)}"]`);
      if (fallbackEl) {
        this._placeCaretInFlowNode(fallbackEl, true);
        rng = this._getActiveRangeInSurface();
      }
    }
    if (!rng) return;
    this._pushUndo();

    if (!text.includes("\n")) {
      document.execCommand("insertText", false, text);
      this._saveSelection();
      this._syncBlocksFromSurface(surface);
      return;
    }

    // 多行粘贴：第一行插入光标处，后续每行自动拆成规范段落 <p class="doc-flow-node">
    if (!rng.collapsed) document.execCommand("delete", false, null);
    const lines = text.split("\n");
    document.execCommand("insertText", false, lines[0]);
    const curSel = window.getSelection();
    const curRng = curSel?.rangeCount ? curSel.getRangeAt(0) : null;
    const curFlow = this._findFlowNode(curRng?.endContainer, surface);
    if (!curFlow) {
      this._syncBlocksFromSurface(surface);
      return;
    }

    // 截断当前段落光标之后的尾部内容，留到最后一个粘贴段末尾
    const tailRange = document.createRange();
    tailRange.setStart(curRng.endContainer, curRng.endOffset);
    tailRange.setEnd(curFlow, curFlow.childNodes.length);
    const tailFrag = tailRange.extractContents();

    let anchor = curFlow;
    let lastP = curFlow;
    for (let i = 1; i < lines.length; i++) {
      const p = document.createElement("p");
      p.className = "doc-flow-node";
      p.dataset.flow = "1";
      p.dataset.blkId = `b_p_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 5)}`;
      p.style.cssText = this._textBlockStyleCss({ type: "paragraph", align: "left" });
      if (lines[i]) p.textContent = lines[i];
      else p.innerHTML = "<br>";
      anchor.insertAdjacentElement("afterend", p);
      anchor = p;
      lastP = p;
    }
    if (tailFrag.textContent || tailFrag.querySelector?.("*")) {
      if (lastP.innerHTML === "<br>") lastP.innerHTML = "";
      lastP.appendChild(tailFrag);
    }
    this._placeCaretInFlowNode(lastP, true);
    this._syncBlocksFromSurface(surface);
  }

  /** 统一设置/关闭文档格式刷状态，同步顶栏按钮高亮与画布刷子光标 */
  _setDocFormatBrush(styleObj, locked = false) {
    this.formatBrushStyle = styleObj ? JSON.parse(JSON.stringify(styleObj)) : null;
    this.formatBrushLocked = Boolean(styleObj && locked);
    document.getElementById("btnDocFormatBrush")?.classList.toggle("btn-active", Boolean(this.formatBrushStyle));
    document.getElementById("docStageViewport")?.classList.toggle("is-format-brushing", Boolean(this.formatBrushStyle));
  }

  /** 精准采样当前光标/选区或静态表格单元格的完整字符+段落样式（兼容局部行内加粗/标红/荧光高亮） */
  _captureFormatBrush(locked = false) {
    const st = this._getActiveStyleObj();
    if (!st) {
      showToast("请先选中一个段落、文字或表格单元格再启用格式刷", "info");
      return;
    }
    const sampled = {
      bold: Boolean(st.bold),
      italic: Boolean(st.italic),
      underline: Boolean(st.underline),
      strike: Boolean(st.strike),
      fontFamily: st.fontFamily || "",
      fontSize: st.fontSize || "",
      color: st.color || "",
      bg: st.bg || "",
      align: st.align || "left",
      lineHeight: st.lineHeight || "",
      indent: Number(st.indent || 0),
      firstLineIndent: Number(st.firstLineIndent || 0),
    };

    // 若光标/选区位于正文行内节点或静态表格单元格内部，直接读取真实渲染的字符样式（解决段内局部加粗/标红/高亮采不到的问题）
    try {
      const sel = window.getSelection();
      const rng = (sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null) || this._savedRange || this._savedStblRange?.range || null;
      if (rng) {
        const anchorNode = rng.startContainer;
        const anchorEl = anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement;
        const inEditor = anchorEl?.closest?.(".doc-flow-node[data-blk-id], td[data-stbl-id]");
        if (inEditor) {
          const cs = window.getComputedStyle(anchorEl);
          const flowCs = window.getComputedStyle(inEditor);
          const fw = parseInt(cs.fontWeight, 10);
          sampled.bold = cs.fontWeight === "bold" || (Number.isFinite(fw) && fw >= 600);
          sampled.italic = cs.fontStyle === "italic" || cs.fontStyle === "oblique";
          const tdLine = String(cs.textDecorationLine || cs.textDecoration || "");
          sampled.underline = tdLine.includes("underline");
          sampled.strike = tdLine.includes("line-through");
          const colHex = rgbToHexColor(cs.color);
          if (colHex) sampled.color = colHex;
          // 仅当文字本身或其直系内联外壳有非透明底色时采集荧光高亮
          let bgHex = "";
          let curWalk = anchorEl;
          while (curWalk && curWalk !== inEditor) {
            const cBg = window.getComputedStyle(curWalk).backgroundColor;
            if (cBg && cBg !== "transparent" && cBg !== "rgba(0, 0, 0, 0)") {
              bgHex = rgbToHexColor(cBg) || cBg;
              break;
            }
            curWalk = curWalk.parentElement;
          }
          if (!bgHex && st.bg) bgHex = st.bg;
          sampled.bg = bgHex;
          const fz = parseFloat(cs.fontSize);
          if (Number.isFinite(fz) && fz > 6) sampled.fontSize = Math.round(fz * 2) / 2;
          if (cs.fontFamily && cs.fontFamily !== flowCs.fontFamily) {
            sampled.fontFamily = cs.fontFamily.split(",")[0].replace(/['"]/g, "").trim();
          }
        }
      }
    } catch { /* ignore */ }

    this._setDocFormatBrush(sampled, locked);
    showToast(locked ? "格式刷已连续锁定（按 Esc 或再点取消）" : "格式刷已启用：点击段落、拖选文字或单元格即可刷样式", "info");
  }

  /** 将文档格式刷应用到目标段落、拖选的局部文字或静态表格单元格 */
  _applyDocFormatBrush(brush, targetFlowEl = null) {
    if (!brush || !this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法应用格式刷", "warn"); return; }
    const surface = this._getSurface();
    const sel = window.getSelection();
    const rng = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const hasExpandedText = Boolean(surface && rng && !rng.collapsed && surface.contains(rng.commonAncestorContainer));

    // 1. 拖选了正文内局部文字：仅刷纯字符样式（先清旧行内壳再精确套用）
    if (hasExpandedText) {
      this._pushUndo();
      document.execCommand("removeFormat", false, null);
      if (!document.execCommand("hiliteColor", false, "transparent")) {
        document.execCommand("backColor", false, "transparent");
      }
      if (brush.bold) document.execCommand("bold", false, null);
      if (brush.italic) document.execCommand("italic", false, null);
      if (brush.underline) document.execCommand("underline", false, null);
      if (brush.strike) document.execCommand("strikeThrough", false, null);
      if (brush.color) document.execCommand("foreColor", false, brush.color);
      if (brush.bg) {
        if (!document.execCommand("hiliteColor", false, brush.bg)) {
          document.execCommand("backColor", false, brush.bg);
        }
      }
      if (brush.fontFamily) document.execCommand("fontName", false, brush.fontFamily);
      if (brush.fontSize) {
        document.execCommand("fontSize", false, "7");
        const sz = Number(brush.fontSize) || 13.5;
        surface.querySelectorAll('font[size="7"]').forEach((fEl) => {
          const sp = document.createElement("span");
          sp.style.fontSize = `${sz}px`;
          while (fEl.firstChild) sp.appendChild(fEl.firstChild);
          fEl.replaceWith(sp);
        });
      }
      this._saveSelection();
      this._syncBlocksFromSurface(surface);
      this.syncToolbarUI();
      return;
    }

    // 2. 单击目标段落：整段完整套用样式并剥离会遮挡块级样式的旧内联壳（保留 sup/sub）
    if (targetFlowEl) {
      const blk = this.config.blocks.find((b) => b.id === targetFlowEl.dataset.blkId);
      if (blk) {
        this._pushUndo();
        Object.assign(blk, {
          bold: Boolean(brush.bold),
          italic: Boolean(brush.italic),
          underline: Boolean(brush.underline),
          strike: Boolean(brush.strike),
          fontFamily: brush.fontFamily || "",
          fontSize: brush.fontSize || "",
          color: brush.color || "",
          bg: brush.bg || "",
          align: brush.align || "left",
          lineHeight: brush.lineHeight || "",
          indent: Number(brush.indent || 0),
          firstLineIndent: Number(brush.firstLineIndent || 0),
        });
        // 清理会覆盖块级样式的内联 span/b/i/u/s/font 外壳，同时完整保留超链接 <a>、修订 <ins>/<del> 与上下标 <sup>/<sub>
        if (blk.html && /<(sup|sub|a|ins|del)\b/i.test(blk.html)) {
          blk.html = String(blk.html)
            .replace(/<\/?(?:span|font|b|strong|i|em|u|s|strike|mark)\b[^>]*>/gi, "")
            .replace(/(<(?:a|ins|del|sup|sub)\b[^>]*?)\s+style="[^"]*"/gi, "$1");
          targetFlowEl.innerHTML = blk.html;
        } else {
          delete blk.html;
          targetFlowEl.innerHTML = blk.text ? esc(blk.text).replace(/\n/g, "<br>") : "<br>";
        }
        targetFlowEl.style.cssText = this._textBlockStyleCss(blk);
        this.selectedBlockId = blk.id;
        this._syncBlocksFromSurface(surface);
        this.syncToolbarUI();
        this.renderProps();
        this._schedulePaginationReflow();
        return;
      }
    }

    // 3. 兜底走通用样式应用
    this._applyStyleToSelected(brush);
  }

  /** 样式集联动：将当前段落的字体/字号/字色/加粗/斜体/对齐/行距/缩进一键同步到全文所有同类段落 */
  _syncStyleToSameClassBlocks(srcBlk) {
    if (!this.config || !srcBlk || !TEXT_FLOW_TYPES.has(srcBlk.type)) return;
    const isHeading = srcBlk.type === "heading";
    const targetLevel = Number(srcBlk.level || 2);
    const matches = (b) => isHeading ? (b.type === "heading" && Number(b.level || 2) === targetLevel) : (b.type === srcBlk.type);
    const props = ["fontFamily", "fontSize", "bold", "italic", "underline", "color", "align", "lineHeight", "indent", "firstLineIndent", "hangingIndent", "spaceBefore", "spaceAfter", "letterSpacing"];
    this._pushUndo();
    let cnt = 0;
    (this.config.blocks || []).forEach((b) => {
      if (b.id === srcBlk.id || !matches(b)) return;
      props.forEach((p) => {
        if (srcBlk[p] !== undefined) b[p] = srcBlk[p];
        else delete b[p];
      });
      cnt++;
    });
    this.renderStage();
    this.syncToolbarUI();
    this.renderProps();
    const clsName = isHeading ? `标题 ${targetLevel}` : srcBlk.type === "callout" ? "摘要框" : "正文段落";
    showToast(`已将当前样式同步至全文 ${cnt} 处「${clsName}」`, "ok");
  }

  /** 按图片自然尺寸 + 缩放/裁剪/旋转，自动同步文档正文或单元格内嵌图片组件的宽高（含同步表格列宽与行高） */
  async _applyDocImageBoxSize(targetObj, isCellWidget = false, opts = {}) {
    if (!targetObj) return;
    const optObj = typeof opts === "number" ? { maxW: opts } : (opts || {});
    const st = targetObj.style || (targetObj.style = {});
    const url = String(st.url || "").trim();
    if (!url) return;
    if (!st.naturalWidth || !st.naturalHeight) {
      const m = await measureImageUrl(url);
      if (m) {
        st.naturalWidth = m.naturalWidth;
        st.naturalHeight = m.naturalHeight;
      }
    }
    if (!st.naturalWidth || !st.naturalHeight) return;
    const surface = document.querySelector("#docStageViewport .doc-paged-surface");
    const pageMaxW = Math.max(240, Math.min(640, (surface?.clientWidth || 640) - 8));
    const bounds = isCellWidget
      ? { minW: 48, minH: 36, maxW: optObj.maxW || 480, maxH: optObj.maxW || 480 }
      : { minW: 48, minH: 36, maxW: optObj.maxW || pageMaxW, maxH: Math.max(520, optObj.maxW || pageMaxW) };
    const box = computeEffectiveImageBox(st.naturalWidth, st.naturalHeight, st, bounds);
    st.autoSized = true;
    targetObj.w = box.w;
    targetObj.height = box.h;

    // 文档表格单元格内嵌图片：嵌入时只撑大不压缩原格，缩放/裁剪时取同行最大行高与同列最大列宽保护其他组件
    if (isCellWidget && optObj.blk?.staticGrid && optObj.r != null && optObj.c != null) {
      this._syncDocStblCellTrackBounds(optObj.blk, optObj.r, optObj.c, box.w, box.h, { allowShrink: Boolean(optObj.allowShrink) });
    }
  }

  /** 文档静态表格单元格安全同步列宽/行高：嵌入时不压缩原格，缩小时取同行最大行高与同列最大列宽保护其他组件 */
  _syncDocStblCellTrackBounds(blk, r, c, reqW, reqH, { allowShrink = false } = {}) {
    if (!blk?.staticGrid) return;
    const g = blk.staticGrid;
    const m = this._resolveStblMasterCell(g, r, c);
    if (m.isMerged) return;
    g.colWidths = g.colWidths || {};
    g.rowHeights = g.rowHeights || {};
    const zoom = this.zoom || 1;
    const fallbackColW = Math.max(84, Math.round(600 / Math.max(1, Number(g.cols || 1))));
    const tblEl = document.querySelector(`#docStageViewport table[data-stbl-table="${CSS.escape(blk.id)}"]`);
    for (let ci = 0; ci < Number(g.cols || 0); ci++) {
      const ck = String(ci);
      if (!g.colWidths[ck]) {
        const sampleTd = tblEl?.querySelector(`td[data-stbl-id="${CSS.escape(blk.id)}"][data-sc="${ci}"]`);
        const measured = sampleTd ? Math.round(sampleTd.getBoundingClientRect().width / zoom) : 0;
        g.colWidths[ck] = Math.max(72, measured || fallbackColW);
      }
    }
    const curColW = Number(g.colWidths[String(m.c)] || fallbackColW);
    let curRowH = Number(g.rowHeights[String(m.r)] || 0);
    if (!curRowH) {
      const sampleRowTd = tblEl?.querySelector(`td[data-stbl-id="${CSS.escape(blk.id)}"][data-sr="${m.r}"][data-sc="${m.c}"]`);
      curRowH = sampleRowTd ? Math.round(sampleRowTd.getBoundingClientRect().height / zoom) : 28;
    }

    // 扫描同列与同行其他非合并内嵌组件，取最大列宽与最大行高作为底线保护
    let otherMaxColW = 0;
    let otherMaxRowH = 0;
    const cells = g.cells || {};
    for (const key of Object.keys(cells)) {
      const cell = cells[key];
      if (!cell?.widget) continue;
      const [rr, cc] = key.split(",").map(Number);
      if (!Number.isFinite(rr) || !Number.isFinite(cc)) continue;
      const om = this._resolveStblMasterCell(g, rr, cc);
      if (om.isMerged) continue;
      if (om.c === m.c && om.r !== m.r) {
        const ow = Number(cell.widget.w || 0);
        if (ow > 0) otherMaxColW = Math.max(otherMaxColW, ow + 10);
      }
      if (om.r === m.r && om.c !== m.c) {
        const oh = Number(cell.widget.height || (cell.widget.chartType === "image" ? 140 : 160));
        if (oh > 0) otherMaxRowH = Math.max(otherMaxRowH, oh + 10);
      }
    }

    const needW = reqW > 0 ? Math.round(reqW) + 10 : 0;
    const needH = reqH > 0 ? Math.round(reqH) + 10 : 0;
    const finalColW = allowShrink
      ? Math.max(needW, otherMaxColW, 56)
      : Math.max(curColW, needW, otherMaxColW, 56);
    const finalRowH = allowShrink
      ? Math.max(needH, otherMaxRowH, 40)
      : Math.max(curRowH, needH, otherMaxRowH, 40);
    g.colWidths[String(m.c)] = Math.min(690, finalColW);
    g.rowHeights[String(m.r)] = Math.min(570, finalRowH);
  }

  /** 同步文档表格单元格内嵌非图片组件的宽高及所在单元格列宽/行高 */
  _applyDocCellWidgetSize(blk, r, c, w, h, reset = false, opts = {}) {
    if (!blk?.staticGrid) return;
    const g = blk.staticGrid;
    const m = this._resolveStblMasterCell(g, r, c);
    const cell = g.cells?.[`${m.r},${m.c}`];
    const cw = cell?.widget;
    if (!cw) return;
    if (reset) {
      delete cw.w;
      cw.height = 160;
      this._syncDocStblCellTrackBounds(blk, m.r, m.c, 0, 160, { allowShrink: opts.allowShrink !== false });
      return;
    }
    const nw = Math.max(56, Math.min(680, Math.round(Number(w) || 220)));
    const nh = Math.max(48, Math.min(560, Math.round(Number(h) || 160)));
    cw.w = nw;
    cw.height = nh;
    this._syncDocStblCellTrackBounds(blk, m.r, m.c, nw, nh, { allowShrink: opts.allowShrink !== false });
  }

  /** 启动文档表格单元格内嵌组件的画布原地直操层（图片全功能裁剪/缩放/旋转；其他组件纯缩放） */
  _startDocCellWidgetInlineEdit(bid, r, c) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    if (!blk?.staticGrid) return;
    const g = blk.staticGrid;
    const m = this._resolveStblMasterCell(g, r, c);
    const cw = g.cells?.[`${m.r},${m.c}`]?.widget;
    if (!cw) return;
    const getTargetEl = () =>
      document.querySelector(
        `#docStageViewport .doc-stbl-cell-widget[data-doc-cw-bid="${CSS.escape(bid)}"][data-doc-cw-r="${m.r}"][data-doc-cw-c="${m.c}"]`
      );
    if (cw.chartType === "image") {
      cw.style = cw.style || {};
      const url = String(cw.style.url || "").trim();
      if (!url) {
        showToast("请先双击加载图片", "info");
        return;
      }
      activateInlineImageEditor({
        mode: "image",
        getTargetEl,
        url,
        style: cw.style,
        zoom: this.zoom || 1,
        bounds: { minW: 48, minH: 36, maxW: 480, maxH: 480 },
        onCommit: async (patch) => {
          this._pushUndo();
          Object.assign(cw.style, patch);
          await this._applyDocImageBoxSize(cw, true, { blk, r: m.r, c: m.c, allowShrink: true });
          this.renderStage();
          this.renderProps();
        },
      });
      return;
    }
    activateInlineImageEditor({
      mode: "box-resize",
      allowCrop: false,
      allowRotate: false,
      getTargetEl,
      zoom: this.zoom || 1,
      minW: 56,
      minH: 48,
      maxW: 680,
      maxH: 560,
      defaultBox: { w: 220, h: 160 },
      onCommit: async ({ w, h, reset }) => {
        this._pushUndo();
        this._applyDocCellWidgetSize(blk, m.r, m.c, w, h, reset, { allowShrink: true });
        this.renderStage();
        this.renderProps();
      },
    });
  }

  /** 正文图片块原地所见即所得鼠标裁剪 / 缩放 / 旋转（零弹窗） */
  _openImageCropModal(blk) {
    if (!blk || blk.type !== "chart" || blk.chartType !== "image") return;
    this.closeModal?.();
    const st = blk.style || (blk.style = {});
    const url = String(st.url || "").trim();
    if (!url) {
      showToast("请先双击加载图片", "info");
      return;
    }
    const initStyle = { ...st, rotate: st.rotate ?? blk.rotate ?? 0 };
    const getTargetEl = () =>
      document.querySelector(`#docStageViewport [data-blk-id="${CSS.escape(blk.id)}"] .doc-live-widget`) ||
      document.querySelector(`#docStageViewport [data-blk-id="${CSS.escape(blk.id)}"]`);
    const surface = document.querySelector("#docStageViewport .doc-paged-surface");
    const pageMaxW = Math.max(240, Math.min(640, (surface?.clientWidth || 640) - 8));
    activateInlineImageEditor({
      mode: "image",
      getTargetEl,
      url,
      style: initStyle,
      zoom: this.zoom || 1,
      bounds: { minW: 48, minH: 36, maxW: pageMaxW, maxH: Math.max(520, pageMaxW) },
      onCommit: async (patch) => {
        this._pushUndo();
        Object.assign(st, patch);
        blk.rotate = 0; // 统一由 renderImageWidget 内 st.rotate 渲染，避免双重旋转
        await this._applyDocImageBoxSize(blk, false);
        this.renderStage();
        this.renderProps();
      },
    });
  }

  /** 一键替换图片内容，完整保留原宽高、坐标与环绕模式 */
  _replaceImageBlockPreserveLayout(blk) {
    if (!blk || blk.type !== "chart" || blk.chartType !== "image") return;
    openExternalResourceModal({
      kind: "image",
      title: "替换图片（保留原尺寸与排版位置）",
      onPick: (res) => {
        if (!res?.url) return;
        this._pushUndo();
        blk.style = { ...(blk.style || {}), url: res.url };
        if (res.title) blk.title = res.title;
        this.renderStage();
        this.renderProps();
        showToast("已替换图片并保留原布局", "ok");
      },
    });
  }

  /** 构建查找匹配正则（支持区分大小写 / 全字匹配 / 正则表达式） */
  _buildDocFindRegex(queryRaw) {
    const q = String(queryRaw || "");
    if (!q) return null;
    const caseSensitive = Boolean(this._docFindOpts?.caseSensitive);
    const wholeWord = Boolean(this._docFindOpts?.wholeWord);
    const useRegex = Boolean(this._docFindOpts?.useRegex);
    let src = useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (wholeWord) src = `\\b(?:${src})\\b`;
    try {
      return new RegExp(src, caseSensitive ? "g" : "gi");
    } catch {
      return null;
    }
  }

  /**
   * 借鉴 Word 导航窗格「搜索结果」：按当前查找条件扫描全文所有命中段落/表格并生成带上下文摘录的命中清单
   * @param {string} queryRaw
   */
  _collectDocFindMatches(queryRaw) {
    const q = String(queryRaw ?? "");
    if (!q.trim() || !this.config) return [];
    const re = this._buildDocFindRegex(q);
    if (!re) return [];
    const blks = this.config.blocks || [];
    const surface = this._getSurface();
    const geom = this._getLayoutGeometry(this.config.page);
    const stride = geom?.stride || 1000;
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
    const matches = [];
    const pushFromText = (txt, blk, bIdx, extraTag = "") => {
      const s = String(txt || "");
      if (!s) return;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s)) !== null) {
        if (!m[0].length) { re.lastIndex++; continue; }
        const st = m.index;
        const ed = st + m[0].length;
        const pre = (st > 16 ? "…" : "") + s.slice(Math.max(0, st - 16), st);
        const suf = s.slice(ed, Math.min(s.length, ed + 22)) + (ed + 22 < s.length ? "…" : "");
        const el = surface?.querySelector(`[data-blk-id="${CSS.escape(blk.id)}"]`);
        const pageNo = el ? startNo + Math.floor((el.offsetTop || 0) / stride) : startNo;
        matches.push({
          blockId: blk.id,
          blockType: blk.type,
          blockIdx: bIdx,
          tag: extraTag || (blk.type === "heading" ? `H${blk.level || 2}` : blk.type === "callout" ? "摘要" : "正文"),
          matchText: m[0],
          prefix: pre,
          suffix: suf,
          pageNo,
        });
        if (matches.length >= 200) return;
      }
    };

    for (let i = 0; i < blks.length && matches.length < 200; i++) {
      const b = blks[i];
      if (!b) continue;
      if (TEXT_FLOW_TYPES.has(b.type)) {
        pushFromText(b.text || "", b, i);
      } else if (b.type === "table" && b.staticGrid?.cells) {
        Object.values(b.staticGrid.cells).forEach((cell) => {
          if (matches.length < 200) pushFromText(cell?.display ?? cell?.value ?? "", b, i, "表格");
        });
      }
    }
    return matches;
  }

  /** 渲染或切换文档查找条下方的「全部匹配结果导航清单」 */
  _renderDocFindAllList(forceOpen = true) {
    const box = document.getElementById("docFindAllList");
    if (!box) return;
    if (!forceOpen) {
      box.classList.remove("open");
      box.innerHTML = "";
      return;
    }
    const q = document.getElementById("docFindInput")?.value || "";
    const hits = this._collectDocFindMatches(q);
    if (!hits.length) {
      box.innerHTML = `<div style="padding:6px 10px;font-size:11.5px;color:var(--text-tertiary);">未找到匹配结果</div>`;
      box.classList.add("open");
      return;
    }
    box.innerHTML = `
      <div class="doc-fa-head">
        <span>共找到 <b class="mono">${hits.length}</b> 处匹配</span>
        <button type="button" class="btn btn-xs btn-ghost" id="btnDocFindAllClose">收起 ✕</button>
      </div>
      <div class="doc-fa-items">
        ${hits.map((h, i) => `
          <button type="button" class="doc-fa-row" data-dfa-idx="${i}">
            <span class="doc-fa-pg mono">P${h.pageNo}</span>
            <span class="doc-fa-tag">${esc(h.tag)}</span>
            <span class="doc-fa-ctx">${esc(h.prefix)}<mark>${esc(h.matchText)}</mark>${esc(h.suffix)}</span>
          </button>`).join("")}
      </div>`;
    box.classList.add("open");
    box.querySelector("#btnDocFindAllClose")?.addEventListener("click", () => this._renderDocFindAllList(false));
    box.querySelectorAll("[data-dfa-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hit = hits[Number(btn.dataset.dfaIdx)];
        if (!hit) return;
        const blks = this.config?.blocks || [];
        if (this.collapsedHeadingIds?.size) {
          let unfolded = false;
          for (let i = 0; i < hit.blockIdx; i++) {
            if (blks[i]?.type === "heading" && this.collapsedHeadingIds.has(blks[i].id)) {
              const [, endIdx] = this._getOutlineSectionBounds(blks, i);
              if (hit.blockIdx < endIdx) { this.collapsedHeadingIds.delete(blks[i].id); unfolded = true; }
            }
          }
          if (unfolded) { this.renderStage(); this._renderOutline(); }
        }
        const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(hit.blockId)}"]`);
        if (el) {
          this.selectedBlockId = hit.blockId;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          if (el.dataset.flow === "1") this._placeCaretInFlowNode(el, false);
          this._updateCurrentPageFromEl(el);
          this._syncParaFocusHighlight?.();
          this.renderProps();
        }
      });
    });
  }

  /** 逐项查找文档中的文本并滚动定位选中匹配词（支持 Aa / 全字 / 正则） */
  _findInDocument(step = 1) {
    const statEl = document.getElementById("docFindStat");
    const q = document.getElementById("docFindInput")?.value || "";
    const surface = this._getSurface();
    if (!this.config || !q.trim() || !surface) {
      this._docFindHits = [];
      this._docFindIdx = -1;
      if (statEl) statEl.textContent = "";
      return;
    }
    const re = this._buildDocFindRegex(q);
    if (!re) {
      this._docFindHits = [];
      this._docFindIdx = -1;
      if (statEl) statEl.textContent = "正则无效";
      return;
    }
    const hits = [];
    const scanEl = (el, blkId) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        if (node.parentElement?.closest?.(".doc-stbl-row-sel, .doc-stbl-col-sel, .doc-stbl-col-resizer, .doc-stbl-row-resizer")) continue;
        const val = node.nodeValue || "";
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(val)) !== null) {
          if (m[0].length === 0) { re.lastIndex++; continue; }
          hits.push({ el, blkId, node, start: m.index, end: m.index + m[0].length });
        }
      }
    };
    surface.querySelectorAll(".doc-flow-node[data-blk-id]").forEach((el) => scanEl(el, el.dataset.blkId || ""));
    const stageRoot = document.getElementById("docStageViewport");
    stageRoot?.querySelectorAll("td[data-stbl-id], [data-edit-box]").forEach((el) => scanEl(el, el.dataset.stblId || el.dataset.editBox || ""));
    this._docFindHits = hits;
    if (!hits.length) {
      this._docFindIdx = -1;
      if (statEl) statEl.textContent = "0 / 0";
      return;
    }
    if (step === 0) this._docFindIdx = 0;
    else this._docFindIdx = ((this._docFindIdx ?? -1) + step + hits.length) % hits.length;
    const hit = hits[this._docFindIdx];
    if (statEl) statEl.textContent = `${this._docFindIdx + 1} / ${hits.length}`;

    try {
      const rng = document.createRange();
      rng.setStart(hit.node, hit.start);
      rng.setEnd(hit.node, hit.end);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(rng);
      this._savedRange = rng.cloneRange();
      this.selectedBlockId = hit.el.dataset.blkId || this.selectedBlockId;
      this._updateCurrentPageFromEl(hit.el);
      hit.el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      hit.el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  _replaceOneInDocument() {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法替换内容", "warn"); return; }
    const findTxt = document.getElementById("docFindInput")?.value || "";
    const repTxt = document.getElementById("docReplaceInput")?.value || "";
    if (!findTxt) return;
    if (!this._docFindHits?.length || this._docFindIdx < 0) this._findInDocument(0);
    const hit = this._docFindHits?.[this._docFindIdx];
    if (!hit || !hit.node || !hit.node.isConnected) {
      showToast("未找到可替换的匹配文本", "info");
      return;
    }
    this._pushUndo();
    const curVal = hit.node.nodeValue || "";
    hit.node.nodeValue = curVal.slice(0, hit.start) + repTxt + curVal.slice(hit.end);
    this._flushAllDomEditsToModel();
    this._findInDocument(0);
    showToast("已替换当前匹配项", "ok");
  }

  _replaceInDocument() {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法批量替换", "warn"); return; }
    const findTxt = document.getElementById("docFindInput")?.value || "";
    const repTxt = document.getElementById("docReplaceInput")?.value || "";
    if (!findTxt) return;
    const re = this._buildDocFindRegex(findTxt);
    if (!re) { showToast("查找正则表达式语法错误", "danger"); return; }
    this._pushUndo();
    let count = 0;
    const replaceInHtmlPreserveTags = (htmlStr) => {
      const tmp = document.createElement("div");
      tmp.innerHTML = htmlStr;
      const walker = document.createTreeWalker(tmp, NodeFilter.SHOW_TEXT, null);
      let n;
      let localCnt = 0;
      while ((n = walker.nextNode())) {
        const v = n.nodeValue || "";
        re.lastIndex = 0;
        const mAll = v.match(re);
        if (mAll && mAll.length) {
          n.nodeValue = v.replace(re, repTxt);
          localCnt += mAll.length;
        }
      }
      return { html: tmp.innerHTML, text: htmlToPlainText(tmp.innerHTML), count: localCnt };
    };
    (this.config.blocks || []).forEach((b) => {
      if (b.html && typeof b.html === "string") {
        const res = replaceInHtmlPreserveTags(b.html);
        if (res.count > 0) {
          b.html = res.html;
          b.text = res.text;
          count += res.count;
        }
      } else if (typeof b.text === "string") {
        re.lastIndex = 0;
        const mAll = b.text.match(re);
        if (mAll && mAll.length) {
          b.text = b.text.replace(re, repTxt);
          count += mAll.length;
        }
      }
      if (b.staticGrid && b.staticGrid.cells) {
        Object.values(b.staticGrid.cells).forEach((cell) => {
          if (!cell || cell.formula) return;
          if (cell.html && typeof cell.html === "string") {
            const res = replaceInHtmlPreserveTags(cell.html);
            if (res.count > 0) {
              cell.html = res.html;
              cell.display = res.text;
              cell.value = res.text;
              count += res.count;
            }
          } else if (typeof cell.display === "string") {
            re.lastIndex = 0;
            const mAll = cell.display.match(re);
            if (mAll && mAll.length) {
              const nv = cell.display.replace(re, repTxt);
              cell.display = nv;
              cell.value = nv;
              count += mAll.length;
            }
          }
        });
      }
    });
    this.renderStage();
    this.renderProps();
    this._findInDocument(0);
    showToast(`已替换 ${count} 处（已保留行内格式）`, "ok");
  }

  _bindGlobalEvents() {
    const $ = (id) => document.getElementById(id);

    // 左侧「文档 / 数据字段 / 模板」三页签切换（「文档」内折叠收纳文档块/大纲/批注）
    $("docLeftTabGroup")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-doc-ltab]");
      if (!btn) return;
      const tab = btn.dataset.docLtab;
      document.querySelectorAll("#docLeftTabGroup [data-doc-ltab]").forEach((b) => b.classList.toggle("active", b === btn));
      const bp = $("docLeftBlocksPane");
      const fp = $("docLeftFieldsPane");
      const tp = $("docLeftTemplatesPane");
      if (bp) bp.style.display = tab === "blocks" ? "" : "none";
      if (fp) fp.style.display = tab === "fields" ? "" : "none";
      if (tp) tp.style.display = tab === "templates" ? "" : "none";
      if (tab === "blocks") {
        this._renderOutline();
        this._renderCommentsPanel();
      }
      if (tab === "templates") this._renderSelector();
    });
    $("docSecOutline")?.addEventListener("toggle", (e) => {
      if (e.currentTarget?.open) this._renderOutline();
    });
    $("docSecPages")?.addEventListener("toggle", (e) => {
      if (e.currentTarget?.open) this._renderPageThumbnails();
    });
    $("btnDocFoldAll")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.collapseAllHeadings(true);
    });
    $("btnDocUnfoldAll")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.collapseAllHeadings(false);
    });
    $("btnDocBookmarks")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._openBookmarkManagerModal();
    });
    $("docOutlineFilter")?.addEventListener("input", (e) => {
      this._outlineFilterText = String(e.target.value || "").trim().toLowerCase();
      this._renderOutline();
    });
    $("btnDocHeadPromoteAll")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._shiftAllHeadingsLevel(-1);
    });
    $("btnDocHeadDemoteAll")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._shiftAllHeadingsLevel(1);
    });
    $("docSecComments")?.addEventListener("toggle", (e) => {
      if (e.currentTarget?.open) this._renderCommentsPanel();
    });

    $("docModeGroup")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-doc-mode]");
      if (!btn || !this.config) return;
      this._pushUndo();
      this.config.mode = btn.dataset.docMode;
      this.renderAll();
    });

    $("docTplViewGroup")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tpl-view]");
      if (!btn) return;
      this.tplViewMode = btn.dataset.tplView;
      this.renderAll();
    });

    // 类 Word 富文本格式工具栏事件（唯一统一模式，全部常驻生效）
    // 防止点击格式栏按钮时抢走纸面选区焦点（保留下拉框与颜色输入正常交互）
    $("docFormatBar")?.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) e.preventDefault();
    });

    // 实时追踪连续 Word 编辑区及静态表格单元格内的光标与局部文本选区，自动同步顶栏格式激活态
    document.addEventListener("selectionchange", () => {
      if (!document.getElementById("view-docDesigner")?.classList.contains("active")) return;
      if (Date.now() - (this._lastAtomSelectTs || 0) < 260) return;
      if (document.activeElement?.closest?.(".doc-atom-block")) return;
      const surface = this._getSurface();
      const sel = window.getSelection();
      if (!surface || !sel || !sel.rangeCount) return;
      const rng = sel.getRangeAt(0);
      if (!surface.contains(rng.commonAncestorContainer)) return;
      this._savedRange = rng.cloneRange();
      const startEl = rng.startContainer.nodeType === 1 ? rng.startContainer : rng.startContainer.parentElement;
      const hitTd = startEl?.closest?.("td[data-stbl-id]");
      if (hitTd && hitTd.contains(rng.endContainer)) {
        this._savedStblRange = {
          bid: hitTd.dataset.stblId,
          sr: Number(hitTd.dataset.sr),
          sc: Number(hitTd.dataset.sc),
          td: hitTd,
          range: rng.cloneRange(),
        };
      } else {
        this._savedStblRange = null;
      }
      const flowNode = this._findFlowNode(rng.startContainer, surface);
      if (flowNode && flowNode.dataset.blkId && !hitTd) {
        const nextId = flowNode.dataset.blkId;
        const changed = nextId !== this.selectedBlockId;
        if (this._stblSel || this._activeStblCell) {
          this._clearTableSelectionState(document.getElementById("docStageViewport"));
        }
        this.selectedBlockId = nextId;
        this._updateCurrentPageFromEl(flowNode);
        if (changed) {
          surface.querySelectorAll(".doc-atom-block.selected").forEach((b) => b.classList.remove("selected"));
          const activeEl = document.activeElement;
          const inProps = activeEl && document.getElementById("docPropInspector")?.contains(activeEl);
          if (!inProps) this.renderProps();
        }
      }
      this.syncToolbarUI();
    });

    $("btnDocUndo")?.addEventListener("click", () => this.undo());
    $("btnDocRedo")?.addEventListener("click", () => this.redo());
    $("btnDocUndoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.undoStack, "undo", (k) => this.undo(k));
    });
    $("btnDocRedoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.redoStack, "redo", (k) => this.redo(k));
    });
    $("btnDocFormatBrush")?.addEventListener("mousedown", (e) => e.preventDefault());
    $("btnDocFormatBrush")?.addEventListener("click", (e) => {
      if (e.detail >= 2) return;
      if (this.formatBrushStyle) {
        this._setDocFormatBrush(null, false);
      } else {
        this._captureFormatBrush(false);
      }
    });
    $("btnDocFormatBrush")?.addEventListener("dblclick", (e) => {
      e.preventDefault();
      this._captureFormatBrush(true);
    });
    $("btnDocFindToggle")?.addEventListener("click", () => {
      const bar = $("docFindBar");
      bar?.classList.toggle("open");
      if (bar?.classList.contains("open")) $("docFindInput")?.focus();
    });
    $("docDispModeSeg")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-doc-disp]");
      if (!btn) return;
      const mode = btn.dataset.docDisp;
      if (mode === "live") {
        this.docDisplayMode = "live";
        document.querySelectorAll("#docDispModeSeg [data-doc-disp]").forEach((b) => b.classList.toggle("active", b === btn));
        if (!this.liveDataPreview) await this._toggleDocLiveDataPreview();
        else this.renderStage();
        return;
      }
      if (!this.liveDataPreview) this._flushAllDomEditsToModel();
      this.docDisplayMode = mode;
      if (this.liveDataPreview) {
        this.liveDataPreview = false;
        this._liveBlockTextMap?.clear();
        this._liveKpiMap?.clear();
        this._liveTableMap?.clear();
        this._renderLeftSidebar();
      }
      document.querySelectorAll("#docDispModeSeg [data-doc-disp]").forEach((b) => b.classList.toggle("active", b === btn));
      this.renderStage();
    });
    $("btnDocPaperLight")?.addEventListener("click", (e) => {
      this.paperLightMode = !this.paperLightMode;
      e.currentTarget.classList.toggle("btn-active", this.paperLightMode);
      $("docStageViewport")?.classList.toggle("doc-paper-light", this.paperLightMode);
      if (!this.liveDataPreview) this._flushAllDomEditsToModel();
      this.renderStage();
    });
    $("docStageViewport")?.addEventListener("dblclick", (e) => {
      if (this.liveDataPreview || !this.openModal) return;
      const chip = e.target.closest(".doc-expr-chip[data-raw-expr]");
      if (chip) {
        e.preventDefault();
        e.stopPropagation();
        const oldExpr = chip.dataset.rawExpr || "";
        openExprBindModal({
          openModal: this.openModal,
          closeModal: this.closeModal,
          title: "修改数据源绑定",
          rawExpr: oldExpr,
          datasets: this.datasets || [],
          activeScene: this.getActiveScene?.() || "",
          modes: [
            { value: "list", label: "明细字段" },
            { value: "sum", label: "求和 SUM" },
            { value: "avg", label: "均值 AVG" },
            { value: "max", label: "最大值 MAX" },
            { value: "min", label: "最小值 MIN" },
            { value: "count", label: "计数 COUNT" },
            { value: "first", label: "首行取值 FIRST" },
            { value: "group", label: "分组 GROUP" },
          ],
          allowSysMacro: true,
          allowRmbUpper: true,
          onApply: (nextVal) => {
            chip.dataset.rawExpr = nextVal;
            this._flushAllDomEditsToModel();
            this.renderStage();
            showToast("数据源绑定已更新", "ok");
          },
        });
        return;
      }
      if (e.target.closest("button, select, input, a")) return;
      // 表格斜线表头单元格双击直接弹出「斜线表头设置」弹窗
      const diagEl = e.target.closest(".doc-stbl-diag");
      if (diagEl) {
        const tdDiag = diagEl.closest("td[data-stbl-id]");
        if (tdDiag) {
          e.preventDefault();
          e.stopPropagation();
          const dBid = tdDiag.dataset.stblId;
          const dr = Number(tdDiag.dataset.sr), dc = Number(tdDiag.dataset.sc);
          this._stblSel = { bid: dBid, r1: dr, c1: dc, r2: dr, c2: dc, mode: "cell" };
          this._openDiagonalModal(dBid);
          return;
        }
      }
      // 表格单元格内一旦嵌入了组件，双击直接穿透到该组件的属性与数据源配置弹窗
      const docCwEl = e.target.closest(".doc-stbl-cell-widget[data-doc-cw-bid]");
      if (docCwEl) {
        e.preventDefault();
        e.stopPropagation();
        dismissInlineImageEditor();
        this._openDocCellWidgetModal(docCwEl.dataset.docCwBid, Number(docCwEl.dataset.docCwR), Number(docCwEl.dataset.docCwC));
        return;
      }
      const blkEl = e.target.closest("[data-blk-id], [data-bid], [data-block-id]");
      if (!blkEl) return;
      const bid = blkEl.dataset.blkId || blkEl.dataset.bid || blkEl.dataset.blockId || "";
      const blk = (this.config?.blocks || []).find((b) => b.id === bid);
      if (!blk) return;
      if (blk.type === "chart") {
        e.preventDefault();
        e.stopPropagation();
        this._openDocChartModal(blk);
      } else if (blk.type === "barcode") {
        e.preventDefault();
        e.stopPropagation();
        this._openDocBarcodeModal(blk);
      } else if (blk.type === "table") {
        // 静态表格在全选整表态下双击任意单元格，或双击外框/动态表格时，弹出「表格参数配置」弹窗；否则保持原生选词编辑
        const inEditableTd = (blk.staticGrid || blk.staticRows) && e.target.closest("td[data-stbl-id]") && !e.target.closest(".doc-stbl-cell-widget");
        const isWholeTableSel = Boolean(
          blk.staticGrid &&
          this._stblSel?.bid === blk.id &&
          this._getStblNormSel(blk.id, blk.staticGrid).mode === "table"
        );
        if (!inEditableTd || isWholeTableSel) {
          e.preventDefault();
          e.stopPropagation();
          this._hideStblTablePopup?.();
          this._openDocTableModal(blk);
        }
      } else if (blk.type === "report") {
        e.preventDefault();
        e.stopPropagation();
        this._openDocReportModal(blk);
      } else if (blk.type === "ai_analysis") {
        e.preventDefault();
        e.stopPropagation();
        this._openDocAiModal(blk);
      } else if (blk.type === "shape" && !e.target.closest("[data-edit-box]")) {
        e.preventDefault();
        e.stopPropagation();
        this._openShapeFormatModal(blk.id);
      } else if (blk.type === "textbox" && !e.target.closest("[data-edit-box]")) {
        e.preventDefault();
        e.stopPropagation();
        this._openBlockPropertyModal(blk);
      } else if (blk.type === "signature") {
        e.preventDefault();
        e.stopPropagation();
        this._openBlockPropertyModal(blk);
      }
    });
    if (!this._docThemeObserver && typeof MutationObserver !== "undefined") {
      this._docThemeObserver = new MutationObserver(() => {
        if (this.config && document.getElementById("view-docDesigner")?.classList.contains("active")) {
          if (!this.liveDataPreview) this._flushAllDomEditsToModel();
          this.renderStage();
        }
      });
      this._docThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme", "data-theme"] });
    }
    $("docFindInput")?.addEventListener("input", () => this._findInDocument(0));
    this._docFindOpts = this._docFindOpts || { caseSensitive: false, wholeWord: false, useRegex: false };
    [
      ["btnDocFindCase", "caseSensitive"],
      ["btnDocFindWord", "wholeWord"],
      ["btnDocFindRegex", "useRegex"],
    ].forEach(([id, key]) => {
      $(id)?.addEventListener("click", (e) => {
        this._docFindOpts[key] = !this._docFindOpts[key];
        e.currentTarget.classList.toggle("active", this._docFindOpts[key]);
        this._findInDocument(0);
      });
    });
    $("docFindInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._findInDocument(e.shiftKey ? -1 : 1);
      }
    });
    $("btnDocFindPrev")?.addEventListener("click", () => this._findInDocument(-1));
    $("btnDocFindNext")?.addEventListener("click", () => this._findInDocument(1));
    $("btnDocFindAll")?.addEventListener("click", () => this._renderDocFindAllList(true));
    $("btnDocFindClose")?.addEventListener("click", () => {
      $("docFindBar")?.classList.remove("open");
      this._renderDocFindAllList(false);
      const st = $("docFindStat");
      if (st) st.textContent = "";
    });
    $("btnDocReplaceOne")?.addEventListener("click", () => this._replaceOneInDocument());
    $("btnDocReplaceAll")?.addEventListener("click", () => this._replaceInDocument());
    $("docStyleSel")?.addEventListener("change", (e) => {
      const v = e.target.value;
      if (v === "h1") this._applyStyleToSelected({ type: "heading", level: 1 });
      else if (v === "h2") this._applyStyleToSelected({ type: "heading", level: 2 });
      else if (v === "h3") this._applyStyleToSelected({ type: "heading", level: 3 });
      else if (v === "h4") this._applyStyleToSelected({ type: "heading", level: 4 });
      else if (v === "callout") this._applyStyleToSelected({ type: "callout" });
      else this._applyStyleToSelected({ type: "paragraph" });
    });
    document.querySelectorAll("[data-doc-style-chip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.dataset.docStyleChip;
        if (v === "h1") this._applyStyleToSelected({ type: "heading", level: 1 });
        else if (v === "h2") this._applyStyleToSelected({ type: "heading", level: 2 });
        else if (v === "h3") this._applyStyleToSelected({ type: "heading", level: 3 });
        else if (v === "h4") this._applyStyleToSelected({ type: "heading", level: 4 });
        else this._applyStyleToSelected({ type: "paragraph" });
      });
    });
    const getToggleFlag = (flag) => {
      const blk = this.selectedBlock;
      if (blk?.type === "table" && blk.staticGrid) {
        const hit = this._getActiveStblCellTextRange(blk.id);
        if (hit && !hit.range.collapsed) {
          const refEl = hit.range.startContainer.nodeType === 1 ? hit.range.startContainer : hit.range.startContainer.parentElement;
          if (refEl) {
            const cs = getComputedStyle(refEl);
            if (flag === "bold") return Number(cs.fontWeight) >= 600 || cs.fontWeight === "bold";
            if (flag === "italic") return cs.fontStyle === "italic";
            const dl = String(cs.textDecorationLine || cs.textDecoration || "").toLowerCase();
            if (flag === "underline") return dl.includes("underline");
            if (flag === "strike") return dl.includes("line-through");
          }
        }
        return Boolean(this._getActiveStyleObj()?.[flag]);
      }
      return Boolean(this.selectedBlock?.[flag]);
    };
    $("docFontSel")?.addEventListener("change", (e) => this._applyStyleToSelected({ fontFamily: e.target.value }));
    $("docFontSizeSel")?.addEventListener("change", (e) => this._applyStyleToSelected({ fontSize: Number(e.target.value) || 13.5 }));
    $("btnDocBold")?.addEventListener("click", () => this._applyStyleToSelected({ bold: !getToggleFlag("bold") }));
    $("btnDocItalic")?.addEventListener("click", () => this._applyStyleToSelected({ italic: !getToggleFlag("italic") }));
    $("btnDocUnderline")?.addEventListener("click", () => this._applyStyleToSelected({ underline: !getToggleFlag("underline") }));
    $("btnDocStrike")?.addEventListener("click", () => this._applyStyleToSelected({ strike: !getToggleFlag("strike") }));
    $("btnDocSup")?.addEventListener("click", () => this._applyStyleToSelected({ sup: true }));
    $("btnDocSub")?.addEventListener("click", () => this._applyStyleToSelected({ sub: true }));
    $("inpDocColor")?.addEventListener("keydown", (e) => e.stopPropagation());
    $("inpDocBg")?.addEventListener("keydown", (e) => e.stopPropagation());
    $("inpDocColor")?.addEventListener("input", (e) => this._applyStyleToSelected({ color: e.target.value }));
    $("inpDocBg")?.addEventListener("input", (e) => this._applyStyleToSelected({ bg: e.target.value }));
    $("btnDocClearFmt")?.addEventListener("click", () => this._applyStyleToSelected({ __clearFmt: true }));
    $("btnDocOutdent")?.addEventListener("click", () => this._applyStyleToSelected({ indentDelta: -1 }));
    $("btnDocIndent")?.addEventListener("click", () => this._applyStyleToSelected({ indentDelta: 1 }));
    $("btnDocFirstIndent")?.addEventListener("click", () =>
      this._applyStyleToSelected({ firstLineIndent: Number(this.selectedBlock?.firstLineIndent || 0) ? 0 : 2, hangingIndent: 0 })
    );
    $("btnDocHangIndent")?.addEventListener("click", () =>
      this._applyStyleToSelected({ hangingIndent: Number(this.selectedBlock?.hangingIndent || 0) ? 0 : 2, firstLineIndent: 0 })
    );
    $("docParaSpaceSel")?.addEventListener("change", (e) => {
      const px = Number(e.target.value) || 0;
      this._applyStyleToSelected({ spaceBefore: px, spaceAfter: px });
    });
    $("docLetterSpaceSel")?.addEventListener("change", (e) => {
      this._applyStyleToSelected({ letterSpacing: Number(e.target.value) || 0 });
    });
    $("docLineHeightSel")?.addEventListener("change", (e) => this._applyStyleToSelected({ lineHeight: Number(e.target.value) || 1.65 }));
    $("btnDocListUl")?.addEventListener("click", () =>
      this._applyStyleToSelected({ listType: this.selectedBlock?.listType === "ul" ? "" : "ul" })
    );
    $("btnDocListOl")?.addEventListener("click", () =>
      this._applyStyleToSelected({ listType: this.selectedBlock?.listType === "ol" ? "" : "ol" })
    );
    $("btnDocListMl")?.addEventListener("click", () =>
      this._applyStyleToSelected({ listType: this.selectedBlock?.listType === "ml" ? "" : "ml" })
    );
    document.querySelectorAll("[data-doc-align]").forEach((btn) => {
      btn.addEventListener("click", () => this._applyStyleToSelected({ align: btn.dataset.docAlign }));
    });
    $("docZoomSel")?.addEventListener("change", (e) => {
      this.zoom = Number(e.target.value) || 1;
      const pStage = document.querySelector("#docStageViewport .doc-pages-stage") || document.querySelector("#docStageViewport .doc-paper");
      if (pStage) {
        pStage.style.transform = this.zoom === 1 ? "" : `scale(${this.zoom})`;
        pStage.style.transformOrigin = "top center";
      }
      this._updateStatusBar();
      this._renderRuler();
    });
    $("docQuickInsertSel")?.addEventListener("change", (e) => {
      const v = e.target.value;
      e.target.value = "";
      if (!v) return;
      if (v === "expr_date") {
        this._insertTextAtCursor("#{_today}");
        return;
      }
      if (v === "expr_rmb") {
        this._insertTextAtCursor("=RMBUPPER(#{kpi_monthly.sum(revenue)})");
        return;
      }
      if (v.startsWith("bi:")) {
        this._addBlock({ type: "chart", chartType: v.slice(3) });
        return;
      }
      this._addBlock({ type: v });
    });

    // 监听全局主题切换，自动重绘纸面所有大屏可视化控件 Canvas
    window.addEventListener("report:theme-changed", () => {
      const stage = $("docStageViewport");
      if (stage && document.getElementById("view-docDesigner")?.classList.contains("active")) {
        this._mountLiveWidgetsAndReports(stage);
      }
    });

    // Ctrl+F 查找替换快捷键
    window.addEventListener("keydown", (e) => {
      if (!document.getElementById("view-docDesigner")?.classList.contains("active")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        const bar = $("docFindBar");
        bar?.classList.add("open");
        $("docFindInput")?.focus();
      } else if (e.key === "Escape" && (this.formatBrushStyle || this.formatBrushLocked)) {
        this._setDocFormatBrush(null, false);
      } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && !this.hfEditMode) {
        // 选中任意非文本原子块（AI 插件 / 二维码 / 签字栏 / 表格 / 图表等）时按 Enter 直接在下方插普通空白行并聚焦光标
        const activeTag = (document.activeElement?.tagName || "").toUpperCase();
        if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(activeTag)) return;
        if (document.activeElement?.closest?.('[contenteditable="true"]')) return;
        const selBlk = this.selectedBlock;
        if (selBlk && !TEXT_FLOW_TYPES.has(selBlk.type)) {
          e.preventDefault();
          this._insertParagraphAfterBlock(selBlk.id, Boolean(e.shiftKey));
        }
      }
    });

    // 原模板上传/示范加载
    $("btnDocUploadTpl")?.addEventListener("click", () => $("docTplFileInput")?.click());
    $("docTplFileInput")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !this.currentDoc) return;
      try {
        const res = await api.uploadDocumentTemplate(this.currentDoc.id, file);
        this.currentDoc = res.document;
        this.config = this._normalizeConfig(res.document.config);
        const firstFlowBlk = (this.config.blocks || []).find((b) => TEXT_FLOW_TYPES.has(b.type));
    this.selectedBlockId = firstFlowBlk ? firstFlowBlk.id : null;
        this.renderAll();
        showToast(`${t("doc.tplUploaded")}: ${file.name} (${this.config.blocks.length} 块)`, "ok");
        this.onSaved?.();
      } catch (err) { showToast(err.message, "danger"); }
    });

    $("btnDocLoadSample")?.addEventListener("click", async () => {
      if (!this.currentDoc) return;
      try {
        const res = await api.loadSampleDocumentTemplate(this.currentDoc.id);
        this.currentDoc = res.document;
        this.config = this._normalizeConfig(res.document.config);
        const firstFlowBlk = (this.config.blocks || []).find((b) => TEXT_FLOW_TYPES.has(b.type));
    this.selectedBlockId = firstFlowBlk ? firstFlowBlk.id : null;
        this.renderAll();
        showToast(t("doc.sampleLoaded"), "ok");
        this.onSaved?.();
      } catch (err) { showToast(err.message, "danger"); }
    });

    // WPS 风格 Ribbon 顶栏：折叠/展开（按钮或双击页签，localStorage 记忆）+ 选项卡切换
    const DOC_RIB_KEY = "report_doc_rib_collapsed";
    const setDocRibCollapsed = (collapsed) => {
      $("docFormatBar")?.classList.toggle("is-collapsed", Boolean(collapsed));
      localStorage.setItem(DOC_RIB_KEY, collapsed ? "1" : "0");
    };
    setDocRibCollapsed(localStorage.getItem(DOC_RIB_KEY) === "1");
    $("btnDocRibCollapse")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const isCol = $("docFormatBar")?.classList.contains("is-collapsed");
      setDocRibCollapsed(!isCol);
    });
    $("docRibbonTabs")?.addEventListener("dblclick", (e) => {
      if (!e.target.closest("[data-rib-tab]")) return;
      const isCol = $("docFormatBar")?.classList.contains("is-collapsed");
      setDocRibCollapsed(!isCol);
    });
    $("docRibbonTabs")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rib-tab]");
      if (!btn) return;
      if ($("docFormatBar")?.classList.contains("is-collapsed")) {
        setDocRibCollapsed(false);
      }
      this._switchRibbonTab(btn.dataset.ribTab);
    });

    $("docFormatBar")?.addEventListener("click", (e) => {
      if (e.target.closest("#docRibPopover")) return;
      const popBtn = e.target.closest("[data-rib-pop]");
      if (popBtn) {
        e.stopPropagation();
        this._openRibbonPopover(popBtn.dataset.ribPop, popBtn);
        return;
      }
      this._closeRibbonPopover();

      const insBtn = e.target.closest("[data-rib-ins]");
      if (insBtn) {
        const spec = insBtn.dataset.ribIns;
        if (spec.startsWith("bi:")) this._addBlock({ type: "chart", chartType: spec.slice(3) });
        else if (spec === "cover_banner") this._addBlock({ type: "cover_banner" }, 0);
        else this._addBlock({ type: spec });
        return;
      }
      const tokBtn = e.target.closest("[data-rib-tok]");
      if (tokBtn) {
        this._insertTextAtCursor(tokBtn.dataset.ribTok);
        return;
      }
      const hfTokBtn = e.target.closest("[data-rib-hftok]");
      if (hfTokBtn) {
        const rawTok = hfTokBtn.dataset.ribHftok;
        this._insertTokenToHf(rawTok === "__DOC_TITLE__" ? (this.currentDoc?.name || "") : rawTok);
        return;
      }
      const zoomBtn = e.target.closest("[data-rib-zoom]");
      if (zoomBtn) {
        const z = Number(zoomBtn.dataset.ribZoom) || 1;
        this.zoom = z;
        const zSel = $("docZoomSel");
        if (zSel) zSel.value = String(z);
        this.renderStage();
        return;
      }
      const cmdBtn = e.target.closest("[data-rib-cmd]");
      if (cmdBtn && this.config) {
        const cmd = cmdBtn.dataset.ribCmd;
        const pg = this.config.page;
        if (cmd === "hyperlink") this._openHyperlinkModal();
        else if (cmd === "insImageModal") this._openDocImageResourceModal();
        else if (cmd === "openFontModal") this._openFontFormatModal();
        else if (cmd === "openParaModal") this._openParagraphFormatModal();
        else if (cmd === "docCut") this._writeDocClipboard(true, null);
        else if (cmd === "docCopy") this._writeDocClipboard(false, null);
        else if (cmd === "fontInc") this._stepFontSize(2);
        else if (cmd === "fontDec") this._stepFontSize(-2);
        else if (cmd === "sortParas") this._sortDocumentParagraphs();
        else if (cmd === "toggleMarks") {
          this.showMarks = !this.showMarks;
          const chkM = $("chkDocMarksChk");
          if (chkM) chkM.checked = this.showMarks;
          this.renderStage();
        } else if (cmd === "autoFormat") this._autoFormatDocument();
        else if (cmd === "insBlankPage") this._insertBlankPage();
        else if (cmd === "insBookmark") this._insertBookmarkPrompt();
        else if (cmd === "manageBookmarks") this._openBookmarkManagerModal();
        else if (cmd === "quickParts") this._openQuickPartsModal();
        else if (cmd === "docInspect") this._openDocumentInspectorModal();
        else if (cmd === "updateFields") this.updateAllDocumentFields();
        else if (cmd === "markdownIo") this._openMarkdownIoModal();
        else if (cmd === "cjkSpace") this._autoSpaceDocumentCjk();
        else if (cmd === "goTo") this._openGoToModal();
        else if (cmd === "exprInspect") this._openExpressionsInspectorModal();
        else if (cmd === "bodyIndent2") this._toggleAllBodyFirstLineIndent();
        else if (cmd === "smartPunct") this._smartPunctDocument();
        else if (cmd === "toggleParaFocus") {
          this.paraFocusMode = !this.paraFocusMode;
          document.getElementById("btnDocParaFocus")?.classList.toggle("btn-active", this.paraFocusMode);
          this._syncParaFocusHighlight();
          showToast(this.paraFocusMode ? "已开启段落聚焦写作模式" : "已关闭段落聚焦模式", "info");
        }
        else if (cmd === "revealFormat") this._openRevealFormattingModal();
        else if (cmd === "textToTable") this._openTextToTableModal();
        else if (cmd === "insAttachment") this._insertAttachmentFile();
        else if (cmd === "toggleDropCap") {
          if (this.selectedBlock?.type === "paragraph") {
            this._applyStyleToSelected({ dropCap: !this.selectedBlock.dropCap });
          } else showToast("请先选中一个正文段落", "info");
        } else if (cmd === "toggleOrient") {
          this._pushUndo();
          pg.orientation = pg.orientation === "landscape" ? "portrait" : "landscape";
          this.renderStage();
          this.renderProps();
        } else if (cmd === "toggleCols") {
          this._pushUndo();
          const curC = Number(pg.columns || 1);
          pg.columns = curC === 1 ? 2 : curC === 2 ? 3 : 1;
          this.renderStage();
          this.renderProps();
        } else if (cmd === "toggleTextDir") {
          this._pushUndo();
          pg.textDirection = pg.textDirection === "vertical" ? "horizontal" : "vertical";
          this.renderStage();
          this.renderProps();
        } else if (cmd === "editHeader") this._enterHfEditMode("header");
        else if (cmd === "clearPageBg") {
          this._pushUndo();
          pg.pageBg = "";
          this.renderStage();
          this.renderProps();
        } else if (cmd === "refreshToc") {
          const toc = (this.config.blocks || []).find((b) => b.type === "toc_preview" && b.tocKind !== "figure" && !/图表目录/.test(String(b.title || "").replace(/\s+/g, "")));
          const maxL = Number(toc?.maxLevel || 3);
          const hs = (this.config.blocks || []).filter((b) => b.type === "heading" && b.text && Number(b.level || 2) <= maxL).map((b) => b.text);
          if (toc) {
            this._pushUndo();
            toc.items = hs;
            this.renderStage();
            showToast(`目录已更新（1~${maxL}级，共 ${hs.length} 项）`, "ok");
          } else {
            this._addBlock({ type: "toc_preview" });
          }
        } else if (cmd === "insFootnote") this._insertNotePrompt("footnote");
        else if (cmd === "insEndnote") this._insertNotePrompt("endnote");
        else if (cmd === "prevNote") this._jumpNote(-1);
        else if (cmd === "nextNote") this._jumpNote(1);
        else if (cmd === "toggleCaption") this._toggleSelectedCaption();
        else if (cmd === "insFigToc") this._insertFigureTableOfContents();
        else if (cmd === "insCrossRef") this._openCrossRefModal();
        else if (cmd === "wordCount") this._openWordCountModal();
        else if (cmd === "compareVersions") this._openVersionDiffModal();
        else if (cmd === "readAloud") this._toggleReadAloud();
        else if (cmd === "addComment") this._openCommentModal(this.selectedBlockId);
        else if (cmd === "delComment") this._deleteSelectedComments();
        else if (cmd === "toggleCommentPane") this._openAllCommentsPaneModal();
        else if (cmd === "prevComment") this._jumpComment(-1);
        else if (cmd === "nextComment") this._jumpComment(1);
        else if (cmd === "toggleTrackChanges") {
          this.trackChanges = !this.trackChanges;
          this._syncRibbonState();
          showToast(this.trackChanges ? "已开启修订模式（编辑将自动记录增删标记）" : "已关闭修订模式", "info");
        } else if (cmd === "acceptRev") this._resolveAllRevisions(true);
        else if (cmd === "rejectRev") this._resolveAllRevisions(false);
        else if (cmd === "toTrad") this._convertDocScript(true);
        else if (cmd === "toSimp") this._convertDocScript(false);
        else if (cmd === "toggleLockEdit") {
          this.locked = !this.locked;
          this.renderStage();
          showToast(this.locked ? "已开启文档只读定稿保护" : "已解除限制编辑", "info");
        } else if (cmd === "toggleFullscreen") {
          const el = document.getElementById("view-docDesigner") || document.documentElement;
          if (!document.fullscreenElement) el.requestFullscreen?.().catch(() => {});
          else document.exitFullscreen?.().catch(() => {});
        } else if (cmd === "toggleFocusMode") {
          this.focusMode = !this.focusMode;
          $("docDesignerShell")?.classList.toggle("hide-left", this.focusMode);
          $("docDesignerShell")?.classList.toggle("hide-right", this.focusMode);
          if ($("chkDocToggleLeft")) $("chkDocToggleLeft").checked = !this.focusMode;
          if ($("chkDocToggleRight")) $("chkDocToggleRight").checked = !this.focusMode;
          this._syncRibbonState();
        } else if (cmd === "zoomPageWidth") {
          const vp = document.getElementById("docStageViewport");
          const m = this._resolvePageMetrics(pg);
          if (vp && m.wPx > 0) {
            const fit = Math.max(0.65, Math.min(1.6, Math.round(((vp.clientWidth - 48) / m.wPx) * 20) / 20));
            this.zoom = fit;
            if ($("docZoomSel")) $("docZoomSel").value = String(fit);
            this.renderStage();
            showToast(`页宽自适应：${Math.round(fit * 100)}%`, "info");
          }
        } else if (cmd === "toggleEyeCare") {
          this.eyeCare = !this.eyeCare;
          this.renderStage();
        } else if (cmd === "openFields") {
          const fTab = document.querySelector('#docLeftTabGroup [data-doc-ltab="fields"]');
          fTab?.click();
          $("docDesignerShell")?.classList.remove("hide-left");
          const chkL = $("chkDocToggleLeft");
          if (chkL) chkL.checked = true;
        } else if (cmd === "preview") {
          if (this.currentDoc) this.onPreview?.(this.currentDoc.id, this.config);
        } else if (cmd === "openPageSetupHf") this._openPageSetupModal("hf");
        else if (cmd === "closeHf") this._exitHfEditMode();
      }
      const vmBtn = e.target.closest("[data-doc-viewmode]");
      if (vmBtn) {
        this.viewMode = vmBtn.dataset.docViewmode || "page";
        this.renderStage();
        return;
      }
    });

    // 点击顶栏上下文按钮时阻止失焦，保护当前表格/图片/图形选区
    $("docFormatBar")?.addEventListener("mousedown", (e) => {
      const inTblCtx = e.target.closest('[data-rib-pane="tbl_design"], [data-rib-pane="tbl_layout"], [data-rib-pane="img_format"], [data-rib-pane="obj_format"], #docRibTabTblDesign, #docRibTabTblLayout, #docRibTabImgFmt, #docRibTabObjFmt');
      if (!inTblCtx) return;
      if (e.target.closest("input, select, option, textarea, label")) return;
      e.preventDefault();
    });

    // 表设计 / 表布局功能带事件委托
    $("docFormatBar")?.addEventListener("click", (e) => {
      const styleBtn = e.target.closest("[data-rib-tblstyle]");
      if (styleBtn) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) this._execStaticTableAction(tb.id, "setTblStyle", styleBtn.dataset.ribTblstyle);
        else showToast("仅静态表格支持套用样式库", "info");
        return;
      }
      const alignBtn = e.target.closest("[data-rib-tblalign]");
      if (alignBtn) {
        const tb = this._getActiveTableBlock();
        if (tb?.staticGrid) this._execStaticTableAction(tb.id, "align9", alignBtn.dataset.ribTblalign);
        else showToast("仅静态表格支持单元格九宫格对齐", "info");
        return;
      }
      const tblCmdBtn = e.target.closest("[data-rib-tblcmd]");
      if (tblCmdBtn) {
        const cmd = tblCmdBtn.dataset.ribTblcmd;
        const tb = this._getActiveTableBlock();
        if (cmd === "toggleGuides") {
          this.showTblGuides = !this.showTblGuides;
          const chkG = $("chkDocTblGuides");
          if (chkG) chkG.checked = this.showTblGuides;
          this.renderStage();
          this._syncTableRibbonContext();
          return;
        }
        if (!tb) return;
        if (cmd === "toggleBorderBrush") {
          if (!tb.staticGrid) { showToast("仅静态表格支持边框刷", "info"); return; }
          this._setTblBorderBrush(!this._tblBorderBrush);
          showToast(this._tblBorderBrush ? "边框刷已开启：单击单元格刷框线（Esc 退出）" : "已关闭边框刷", "info");
        } else if (cmd === "openProps") {
          this._openDocTableModal(tb, "table");
        } else if (cmd === "openCellProps") {
          this._openDocTableModal(tb, "cell");
        } else if (cmd === "convertToText") {
          if (!tb.staticGrid) { showToast("仅静态表格支持转换为文本", "info"); return; }
          this._openConvertTableToTextModal(tb);
        } else if (cmd === "openDiagonal") {
          if (!tb.staticGrid) { showToast("仅静态表格支持斜线表头", "info"); return; }
          this._openDiagonalModal(tb.id);
        } else if (tb.staticGrid) {
          this._execStaticTableAction(tb.id, cmd);
        } else {
          showToast("仅静态表格支持该操作", "info");
        }
        return;
      }

      // 图片格式上下文工具带命令（兼容正文图片块与单元格内嵌图片）
      const imgCmdBtn = e.target.closest("[data-rib-imgcmd]");
      if (imgCmdBtn) {
        const ic = imgCmdBtn.dataset.ribImgcmd;
        const ctx = this._getActiveImageContext();
        if (!ctx) return;
        const t = ctx.target;
        if (ic === "replace") {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = "image/*";
          inp.onchange = () => {
            const f = inp.files?.[0];
            if (!f) return;
            const rd = new FileReader();
            rd.onload = async () => {
              const rawUrl = String(rd.result || "");
              if (!rawUrl.startsWith("data:image/")) return;
              const assetUrl = await uploadDataUrlAsAsset(rawUrl, f.name);
              this._pushUndo();
              if (!t.style) t.style = {};
              t.style.url = assetUrl;
              this.renderStage();
              this.renderProps();
              showToast("已替换图片", "ok");
            };
            rd.readAsDataURL(f);
          };
          inp.click();
        } else if (ic === "crop") {
          if (ctx.kind === "block") {
            this._openImageCropModal(ctx.blk);
          } else {
            const url = String(t.style?.url || t.dataConfig?.url || "").trim();
            if (!url) { showToast("请先加载图片", "info"); return; }
            const getTargetEl = () => document.querySelector(`#docStageViewport [data-doc-cw-bid="${CSS.escape(ctx.blk.id)}"][data-doc-cw-r="${ctx.r}"][data-doc-cw-c="${ctx.c}"]`);
            activateInlineImageEditor({
              mode: "image",
              getTargetEl,
              url,
              style: t.style || {},
              zoom: this.zoom || 1,
              onCommit: (nextSt) => {
                this._pushUndo();
                t.style = { ...(t.style || {}), ...nextSt };
                this.renderStage();
                this.renderProps();
              },
            });
          }
        } else if (ic === "reset") {
          this._pushUndo();
          if (t.style) {
            delete t.style.crop;
            delete t.style.borderRadius;
            delete t.style.shadow;
            delete t.style.borderWidth;
            delete t.style.borderColor;
          }
          t.rotate = 0;
          const nw = Number(t.style?.naturalWidth || 360);
          const nh = Number(t.style?.naturalHeight || 220);
          const scale = nw > 560 ? 560 / nw : 1;
          t.w = Math.round(nw * scale);
          t.height = Math.round(nh * scale);
          this.renderStage();
          this.renderProps();
          this._syncImgObjRibbonValues();
        } else if (ic === "rotate90") {
          this._pushUndo();
          t.rotate = (Number(t.rotate || 0) + 90) % 360;
          this.renderStage();
          this.renderProps();
        }
        return;
      }

      const imgAlBtn = e.target.closest("[data-rib-imgalign]");
      if (imgAlBtn) {
        const ctx = this._getActiveImageContext();
        if (!ctx) return;
        this._pushUndo();
        ctx.target.align = imgAlBtn.dataset.ribImgalign;
        this.renderStage();
        this._syncImgObjRibbonValues();
        return;
      }

      // 图形/图表格式上下文工具带命令
      const objCmdBtn = e.target.closest("[data-rib-objcmd]");
      if (objCmdBtn) {
        const oc = objCmdBtn.dataset.ribObjcmd;
        const ob = this._getActiveObjContext();
        if (!ob) return;
        if (oc === "openProps") {
          this._openBlockPropertyModal(ob);
        } else if (oc === "rotate90") {
          this._pushUndo();
          ob.rotate = (Number(ob.rotate || 0) + 90) % 360;
          this.renderStage();
          this.renderProps();
        }
        return;
      }

      const objAlBtn = e.target.closest("[data-rib-objalign]");
      if (objAlBtn) {
        const ob = this._getActiveObjContext();
        if (!ob) return;
        this._pushUndo();
        ob.align = objAlBtn.dataset.ribObjalign;
        this.renderStage();
        this._syncImgObjRibbonValues();
        return;
      }
    });

    // 图片格式 / 图形格式上下文输入控件绑定
    const applyImgProp = (fn) => {
      const ctx = this._getActiveImageContext();
      if (!ctx) return;
      this._pushUndo();
      fn(ctx);
      this.renderStage();
      this.renderProps();
      this._syncImgObjRibbonValues();
    };
    $("ribImgBdrChk")?.addEventListener("change", (e) => applyImgProp((c) => {
      if (!c.target.style) c.target.style = {};
      c.target.style.borderWidth = e.target.checked ? 2 : 0;
      if (e.target.checked && !c.target.style.borderColor) c.target.style.borderColor = $("ribImgBdrCol")?.value || "#CBD5E1";
    }));
    $("ribImgBdrCol")?.addEventListener("input", (e) => applyImgProp((c) => {
      if (!c.target.style) c.target.style = {};
      c.target.style.borderColor = e.target.value;
      if (!c.target.style.borderWidth) c.target.style.borderWidth = 2;
    }));
    $("ribImgRadius")?.addEventListener("change", (e) => applyImgProp((c) => {
      if (!c.target.style) c.target.style = {};
      c.target.style.borderRadius = Number(e.target.value) || 0;
    }));
    $("ribImgShadowChk")?.addEventListener("change", (e) => applyImgProp((c) => {
      if (!c.target.style) c.target.style = {};
      c.target.style.shadow = Boolean(e.target.checked);
    }));
    $("ribImgLayout")?.addEventListener("change", (e) => applyImgProp((c) => {
      if (c.kind === "block") this._applyBlockLayoutMode(c.blk, e.target.value, document.getElementById("docStageViewport"));
    }));
    $("btnRibImgLockRatio")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const next = btn.dataset.locked === "1" ? "0" : "1";
      btn.dataset.locked = next;
      btn.textContent = next === "1" ? "🔒" : "🔓";
      btn.classList.toggle("btn-primary", next === "1");
    });
    $("ribImgW")?.addEventListener("change", (e) => applyImgProp((c) => {
      const oldW = Math.max(32, Number(c.target.w || c.target.style?.naturalWidth || 320));
      const oldH = Math.max(24, Number(c.target.height || c.target.style?.naturalHeight || 200));
      const v = Math.max(32, Math.min(1100, Math.round(Number(e.target.value) || 320)));
      c.target.w = v;
      if ($("btnRibImgLockRatio")?.dataset.locked === "1") {
        c.target.height = Math.max(24, Math.min(900, Math.round((v * oldH) / oldW)));
      }
    }));
    $("ribImgH")?.addEventListener("change", (e) => applyImgProp((c) => {
      const oldW = Math.max(32, Number(c.target.w || c.target.style?.naturalWidth || 320));
      const oldH = Math.max(24, Number(c.target.height || c.target.style?.naturalHeight || 200));
      const v = Math.max(24, Math.min(900, Math.round(Number(e.target.value) || 200)));
      c.target.height = v;
      if ($("btnRibImgLockRatio")?.dataset.locked === "1") {
        c.target.w = Math.max(32, Math.min(1100, Math.round((v * oldW) / oldH)));
      }
    }));

    const applyObjProp = (fn) => {
      const ob = this._getActiveObjContext();
      if (!ob) return;
      this._pushUndo();
      fn(ob);
      this.renderStage();
      this.renderProps();
      this._syncImgObjRibbonValues();
    };
    $("ribObjFillCol")?.addEventListener("input", (e) => applyObjProp((ob) => { ob.bg = e.target.value; }));
    $("ribObjBdrCol")?.addEventListener("input", (e) => applyObjProp((ob) => { ob.borderColor = e.target.value; }));
    $("ribObjBdrW")?.addEventListener("change", (e) => applyObjProp((ob) => { ob.borderWidth = Number(e.target.value) || 0; }));
    $("ribObjLayout")?.addEventListener("change", (e) => applyObjProp((ob) => {
      this._applyBlockLayoutMode(ob, e.target.value, document.getElementById("docStageViewport"));
    }));
    $("ribObjW")?.addEventListener("change", (e) => applyObjProp((ob) => { ob.w = Math.max(40, Math.min(1100, Math.round(Number(e.target.value) || 260))); }));
    $("ribObjH")?.addEventListener("change", (e) => applyObjProp((ob) => { ob.height = Math.max(24, Math.min(900, Math.round(Number(e.target.value) || 120))); }));

    document.querySelectorAll("#docFormatBar [data-rib-tblopt]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const tb = this._getActiveTableBlock();
        if (!tb?.staticGrid) return;
        this._execStaticTableAction(tb.id, "setStyleOpt", `${chk.dataset.ribTblopt}|${chk.checked ? "1" : "0"}`);
      });
    });
    $("ribTblBdrStyle")?.addEventListener("change", (e) => { this._tblBdrStyle = e.target.value || "thin"; });
    $("ribTblBdrWidth")?.addEventListener("change", (e) => { this._tblBdrWidth = e.target.value || "1px"; });
    $("ribTblBdrColor")?.addEventListener("input", (e) => { this._tblBdrColor = e.target.value || "#334155"; });
    $("ribTblRowH")?.addEventListener("change", (e) => {
      const tb = this._getActiveTableBlock();
      if (!tb?.staticGrid) return;
      const cm = Number(e.target.value);
      if (!Number.isFinite(cm) || cm <= 0) return;
      const g = tb.staticGrid;
      const sel = this._getStblNormSel(tb.id, g);
      const px = Math.max(18, Math.min(720, Math.round(cm * 37.795)));
      this._pushUndo();
      if (!g.rowHeights) g.rowHeights = {};
      for (let r = sel.r1; r <= sel.r2; r++) g.rowHeights[String(r)] = px;
      this.renderStage();
      this._syncTableRibbonValues(tb);
    });
    $("ribTblColW")?.addEventListener("change", (e) => {
      const tb = this._getActiveTableBlock();
      if (!tb?.staticGrid) return;
      const cm = Number(e.target.value);
      if (!Number.isFinite(cm) || cm <= 0) return;
      const g = tb.staticGrid;
      const sel = this._getStblNormSel(tb.id, g);
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(160, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const px = Math.max(36, Math.min(contentW, Math.round(cm * 37.795)));
      this._pushUndo();
      if (!g.colWidths) {
        const curTotalW = Number(tb.w || 0) > 0 ? Math.min(contentW, Number(tb.w)) : contentW;
        const defW = Math.max(36, Math.floor(curTotalW / Math.max(1, g.cols)));
        g.colWidths = {};
        for (let c = 0; c < g.cols; c++) g.colWidths[String(c)] = defW;
      }
      for (let c = sel.c1; c <= sel.c2; c++) g.colWidths[String(c)] = px;
      let sumW = 0;
      for (let c = 0; c < g.cols; c++) sumW += Math.max(36, Number(g.colWidths[String(c)] || 90));
      if (sumW > contentW) {
        const scale = contentW / sumW;
        for (let c = 0; c < g.cols; c++) g.colWidths[String(c)] = Math.max(36, Math.floor(g.colWidths[String(c)] * scale));
        sumW = contentW;
      }
      const isFloat = tb.layoutMode === "float_front" || tb.layoutMode === "float_back";
      tb.w = !isFloat && sumW >= contentW - 1 ? 0 : Math.round(sumW);
      this.renderStage();
      this._syncTableRibbonValues(tb);
    });

    // 页面栏四方向页边距数字直调 + 视图复选框 + 修订视图切换
    [
      ["ribPgMT", "marginTopMm"],
      ["ribPgMB", "marginBottomMm"],
      ["ribPgML", "marginLeftMm"],
      ["ribPgMR", "marginRightMm"],
    ].forEach(([id, key]) => {
      $(id)?.addEventListener("change", (e) => {
        if (!this.config?.page) return;
        this._pushUndo();
        this.config.page[key] = Math.max(5, Math.min(60, Number(e.target.value) || 18));
        this.renderStage();
        this.renderProps();
      });
    });
    $("chkDocGridlines")?.addEventListener("change", (e) => { this.showGridlines = Boolean(e.target.checked); this.renderStage(); });
    $("chkDocTblGuides")?.addEventListener("change", (e) => { this.showTblGuides = Boolean(e.target.checked); this.renderStage(); });
    $("chkDocMarksChk")?.addEventListener("change", (e) => { this.showMarks = Boolean(e.target.checked); this.renderStage(); });
    $("docRevViewSel")?.addEventListener("change", (e) => { this.revView = e.target.value || "markup"; this.renderStage(); });

    // Ribbon 页面/页眉页脚复选框与背景色、左右面板显隐
    document.querySelectorAll("#docFormatBar [data-rib-pgchk]").forEach((chk) => {
      chk.addEventListener("change", () => {
        if (!this.config) return;
        this._pushUndo();
        this.config.page[chk.dataset.ribPgchk] = chk.checked;
        this.renderStage();
        this.renderProps();
      });
    });
    $("ribPageBgColor")?.addEventListener("input", (e) => {
      if (!this.config) return;
      this.config.page.pageBg = e.target.value;
      this.renderStage();
    });
    $("chkDocToggleLeft")?.addEventListener("change", (e) => {
      $("docDesignerShell")?.classList.toggle("hide-left", !e.target.checked);
    });
    $("chkDocToggleRight")?.addEventListener("change", (e) => {
      $("docDesignerShell")?.classList.toggle("hide-right", !e.target.checked);
    });
    const RULER_KEY = "report_doc_ruler";
    const initRulerOn = localStorage.getItem(RULER_KEY) !== "0";
    const rulerChk = $("chkDocRuler");
    if (rulerChk) rulerChk.checked = initRulerOn;
    $("docRulerBar")?.classList.toggle("is-hidden", !initRulerOn);
    rulerChk?.addEventListener("change", (e) => {
      const show = Boolean(e.target.checked);
      localStorage.setItem(RULER_KEY, show ? "1" : "0");
      $("docRulerBar")?.classList.toggle("is-hidden", !show);
      if (show) this._renderRuler();
    });

    // 页面设置弹窗、页眉/页脚直编开关
    $("btnDocPageSetup")?.addEventListener("click", () => this._openPageSetupModal("paper"));
    $("btnDocEditHeader")?.addEventListener("click", () => {
      if (this.hfEditMode) this._exitHfEditMode();
      else this._enterHfEditMode("header");
    });
    $("btnDocEditFooter")?.addEventListener("click", () => {
      if (this.hfEditMode === "footer") this._exitHfEditMode();
      else this._enterHfEditMode("footer");
    });

    $("btnDocDlSample")?.addEventListener("click", () => window.open("/api/documents/sample-template.docx", "_blank"));
    $("btnDocSave")?.addEventListener("click", () => this.save());
    $("btnDocCheck")?.addEventListener("click", () => this.runDataHealthCheck());
    $("btnDocPreview")?.addEventListener("click", () => {
      if (!this.currentDoc) return;
      this._flushAllDomEditsToModel();
      this.onPreview?.(this.currentDoc.id, this.config);
    });
    $("btnDocSplitPreview")?.addEventListener("click", () => this.toggleSplitLivePreview());
    $("btnDocMailMerge")?.addEventListener("click", () => this._openMailMergeModal());
    $("btnDocShare")?.addEventListener("click", () => { if (this.currentDoc) this.onShare?.("document", this.currentDoc.id, this.currentDoc.name); });
    $("btnDocVersions")?.addEventListener("click", () => {
      if (this.currentDoc) this.onVersions?.("document", this.currentDoc.id, async () => { await this.loadDocument(this.currentDoc.id); });
    });

    $("docQuickExportSel")?.addEventListener("change", async (e) => {
      const fmt = e.target.value;
      e.target.value = "";
      if (!fmt || !this.currentDoc) return;
      this._flushAllDomEditsToModel();
      if (fmt === "json") {
        const blob = new Blob([JSON.stringify({ name: this.currentDoc.name, code: this.currentDoc.code, category: this.currentDoc.category, description: this.currentDoc.description, config: this.config }, null, 2)], { type: "application/json" });
        const u = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = u;
        a.download = `${this.currentDoc.code || "document"}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
        return;
      }
      try {
        await api.downloadDocumentExport(
          this.currentDoc.id,
          { format: fmt, config: this.config, params: {} },
          `${this.currentDoc.name || "document"}.${fmt}`
        );
        showToast(`${t("msg.exported")} (.${fmt.toUpperCase()})`, "ok");
      } catch (err) { showToast(err.message, "danger"); }
    });

    // 右键菜单与 Ribbon 浮窗全局点击外侧 / Esc / 失焦 / 滚动自动关闭
    window.addEventListener("mousedown", (e) => {
      const menu = $("docContextMenu");
      if (menu && menu.classList.contains("open") && !menu.contains(e.target)) this._hideContextMenu();
      const pop = $("docRibPopover");
      if (pop && pop.classList.contains("open") && !pop.contains(e.target) && !e.target.closest("[data-rib-pop]")) {
        this._closeRibbonPopover();
      }
    }, true);
    window.addEventListener("blur", () => { this._hideContextMenu(); this._closeRibbonPopover(); });
    window.addEventListener("scroll", (e) => {
      const menu = $("docContextMenu");
      if (menu && menu.classList.contains("open") && (!e.target || !menu.contains(e.target))) this._hideContextMenu();
    }, true);

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (this.drawingShapeType) this._cancelShapeDrawMode();
        if (this._tblBorderBrush) {
          this._setTblBorderBrush(false);
          showToast("已关闭边框刷", "info");
        }
        this._hideContextMenu();
        this._closeRibbonPopover();
        if (this.hfEditMode) this._exitHfEditMode();
      }
      if (!document.getElementById("view-docDesigner")?.classList.contains("active")) return;
      if (document.querySelector(".modal-backdrop.open")) return;
      const inEditable = e.target?.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        this.save();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "h") {
        e.preventDefault();
        const bar = document.getElementById("docFindBar");
        bar?.classList.add("open");
        const rep = document.getElementById("docReplaceInput") || document.getElementById("docFindInput");
        rep?.focus();
        rep?.select?.();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定，无法编辑超链接", "warn"); return; }
        if (typeof this._openHyperlinkModal === "function") this._openHyperlinkModal();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        document.getElementById("btnDocPreview")?.click();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定，无法插入分页符", "warn"); return; }
        this._addBlock({ type: "pagebreak" });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "*" || e.key === "8" || e.code === "Digit8")) {
        e.preventDefault();
        this.showMarks = !this.showMarks;
        const chkM = $("chkDocMarksChk");
        if (chkM) chkM.checked = this.showMarks;
        this.renderStage();
        this.syncToolbarUI?.();
        showToast(this.showMarks ? "已显示排版格式标记 (¶)" : "已隐藏排版格式标记", "info");
        return;
      }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "F1") {
        e.preventDefault();
        this._openRevealFormattingModal();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === "F9") {
        e.preventDefault();
        this.updateAllDocumentFields();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        this._openGoToModal();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v" && inEditable) {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定，无法粘贴", "warn"); return; }
        safeReadClipboardText().then((txt) => {
          if (txt) {
            this._pushUndo();
            document.execCommand("insertText", false, txt);
            const sf = this._getSurface();
            if (sf) this._syncBlocksFromSurface(sf);
          }
        }).catch(() => {});
        return;
      }
      // Word 高频编辑快捷键（锁定态统一拦截）
      if ((e.ctrlKey || e.metaKey) && !["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName)) {
        const lk = e.key.toLowerCase();
        if (this.locked && ["b", "i", "u", "e", "l", "r", "j", "k", "x", "d", "z", "y", "v", "0", "1", "2", "3", "5", "[", "]", " "].includes(lk)) {
          e.preventDefault();
          showToast("当前文档已锁定，无法修改内容或格式", "warn");
          return;
        }
        if (e.key === "[" && !e.shiftKey && !e.altKey) { e.preventDefault(); this._stepFontSize?.(-1); return; }
        if (e.key === "]" && !e.shiftKey && !e.altKey) { e.preventDefault(); this._stepFontSize?.(1); return; }
        if (e.altKey && ["1", "2", "3", "0"].includes(e.key)) {
          e.preventDefault();
          const styleMap = { "1": "h1", "2": "h2", "3": "h3", "0": "p" };
          document.querySelector(`[data-doc-style-chip="${styleMap[e.key]}"]`)?.click();
          return;
        }
        if (e.shiftKey && lk === "c" && !e.altKey && this.selectedBlock) {
          e.preventDefault();
          const prevBrush = this.formatBrushStyle;
          const prevLocked = this.formatBrushLocked;
          this._captureFormatBrush?.(false);
          if (this.formatBrushStyle) {
            this._kbdFormatStyle = JSON.parse(JSON.stringify(this.formatBrushStyle));
          }
          this._setDocFormatBrush(prevBrush, prevLocked);
          showToast("已复制当前格式（Ctrl+Alt+V 粘贴格式）", "ok");
          return;
        }
        if (e.altKey && lk === "v" && !e.shiftKey && (this._kbdFormatStyle || this.formatBrushStyle) && this.selectedBlock) {
          e.preventDefault();
          if (this.locked) { showToast("当前文档已锁定，无法粘贴格式", "warn"); return; }
          this._applyDocFormatBrush(this._kbdFormatStyle || this.formatBrushStyle, null);
          return;
        }
        if (!e.shiftKey && !e.altKey && this.selectedBlock) {
          if (lk === "e") { e.preventDefault(); this._applyStyleToSelected({ align: "center" }); return; }
          if (lk === "l") { e.preventDefault(); this._applyStyleToSelected({ align: "left" }); return; }
          if (lk === "r") { e.preventDefault(); this._applyStyleToSelected({ align: "right" }); return; }
          if (lk === "j") { e.preventDefault(); this._applyStyleToSelected({ align: "justify" }); return; }
          if (lk === "1") { e.preventDefault(); this._applyStyleToSelected({ lineHeight: 1.0 }); return; }
          if (lk === "2") { e.preventDefault(); this._applyStyleToSelected({ lineHeight: 2.0 }); return; }
          if (lk === "5") { e.preventDefault(); this._applyStyleToSelected({ lineHeight: 1.5 }); return; }
          if (e.key === " ") {
            e.preventDefault();
            this._applyStyleToSelected({ bold: false, italic: false, underline: false, strike: false, color: "", bg: "" });
            return;
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && this.selectedBlock) {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定", "warn"); return; }
        this._applyStyleToSelected({ bold: !this._getActiveStyleObj()?.bold });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i" && this.selectedBlock) {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定", "warn"); return; }
        this._applyStyleToSelected({ italic: !this._getActiveStyleObj()?.italic });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u" && this.selectedBlock) {
        e.preventDefault();
        if (this.locked) { showToast("当前文档已锁定", "warn"); return; }
        this._applyStyleToSelected({ underline: !this._getActiveStyleObj()?.underline });
        return;
      }
      const k = e.key.toLowerCase();
      // 无论焦点在文档连续正文编辑区还是块选中态，均由文档全局撤销栈接管 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z（仅普通表单输入框放行）
      if (!["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName)) {
        if ((e.ctrlKey || e.metaKey) && k === "z" && !e.shiftKey) {
          e.preventDefault();
          this.undo();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && (k === "y" || (k === "z" && e.shiftKey))) {
          e.preventDefault();
          this.redo();
          return;
        }
        // 若当前静态表格处于多格 / 整行 / 整列 / 整表选区态，优先由表格批量操作接管 Ctrl+C/X/V 与 Delete/Backspace
        const stSel = this._stblSel;
        if (stSel && this.selectedBlockId === stSel.bid) {
          const stBlk = (this.config?.blocks || []).find((b) => b.id === stSel.bid);
          const normSel = stBlk?.staticGrid ? this._getStblNormSel(stSel.bid, stBlk.staticGrid) : stSel;
          const isStMulti = normSel.mode !== "cell" || normSel.r1 !== normSel.r2 || normSel.c1 !== normSel.c2;
          if (normSel.mode === "table" && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
            e.preventDefault();
            e.stopPropagation();
            this._execStaticTableAction(stSel.bid, "delTable");
            return;
          }
          if (isStMulti) {
            if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
              e.preventDefault();
              e.stopPropagation();
              this._execStaticTableAction(stSel.bid, "clearCells");
              return;
            }
            if (e.ctrlKey || e.metaKey) {
              if (k === "c") { e.preventDefault(); e.stopPropagation(); this._execStaticTableAction(stSel.bid, "copyCells"); return; }
              if (k === "x") { e.preventDefault(); e.stopPropagation(); this._execStaticTableAction(stSel.bid, "cutCells"); return; }
              if (k === "v") { e.preventDefault(); e.stopPropagation(); this._execStaticTableAction(stSel.bid, "pasteCells"); return; }
            }
          }
        }
        // 选中任意非文本控件对象（图片/表格/文本框/图表/形状等）且未拖选内部文字时，无论焦点在哪，直接支持 Ctrl+C / Ctrl+X / Ctrl+D
        const atomInfo = this._getSelectedAtomShortcutInfo();
        if (atomInfo && !atomInfo.hasAtomTextSel && (e.ctrlKey || e.metaKey)) {
          if (k === "c") {
            e.preventDefault();
            e.stopPropagation();
            this._writeDocClipboard(false, null);
            return;
          }
          if (k === "x") {
            e.preventDefault();
            e.stopPropagation();
            this._writeDocClipboard(true, null);
            return;
          }
          if (k === "d") {
            e.preventDefault();
            e.stopPropagation();
            this._handleBlockAction("dup", atomInfo.idx);
            return;
          }
        }
        // 选中任意非文本控件对象（含浮于上方/衬于下方悬浮组件）时，无论焦点是否残留在编辑区，优先支持 Delete/Backspace 一键删除
        if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
          if (this._tryDeleteSelectedAtomOnKey(e)) return;
        }
      }
      if (inEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target?.tagName)) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
        if (this._tryDeleteSelectedAtomOnKey(e)) return;
      }
      if ((e.ctrlKey || e.metaKey) && k === "a" && !this.hfEditMode) { e.preventDefault(); this._selectAllDocument(); }
      else if ((e.ctrlKey || e.metaKey) && k === "c") { e.preventDefault(); this._writeDocClipboard(false, null); }
      else if ((e.ctrlKey || e.metaKey) && k === "x") { e.preventDefault(); this._writeDocClipboard(true, null); }
      else if ((e.ctrlKey || e.metaKey) && k === "d") {
        const idx = (this.config?.blocks || []).findIndex((b) => b.id === this.selectedBlockId && !TEXT_FLOW_TYPES.has(b.type));
        if (idx >= 0) {
          e.preventDefault();
          this._handleBlockAction("dup", idx);
        }
      }
    });

    // 支持直接从电脑文件夹拖拽本地图片到文档画布，自动转 Base64 保存并插入（严禁内部对象/图片触发原生 HTML5 拖放产生幽灵块）
    const stageEl = document.getElementById("docStageViewport");
    stageEl?.addEventListener("dragstart", (e) => {
      if (e.target?.closest?.(".doc-atom-block") || e.target?.tagName === "IMG") {
        e.preventDefault();
      }
    });
    let _extDropTd = null;
    const clearExtDropTd = () => {
      if (_extDropTd) {
        _extDropTd.classList.remove("cw-drop-target");
        delete _extDropTd.dataset.dropHint;
        _extDropTd = null;
      }
      stageEl?.querySelectorAll("td.cw-drop-target").forEach((td) => {
        td.classList.remove("cw-drop-target");
        delete td.dataset.dropHint;
      });
    };
    const resolveDropTd = (e) => {
      const rawEl = e.target?.nodeType === 1 ? e.target : e.target?.parentElement;
      return rawEl?.closest?.("td[data-stbl-id]") || document.elementFromPoint(e.clientX, e.clientY)?.closest?.("td[data-stbl-id]") || null;
    };
    const isDroppedImageFile = (f) =>
      Boolean(f && f.size > 0 && (/^image\//i.test(f.type || "") || /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(f.name || "")));
    window.addEventListener("dragend", clearExtDropTd);
    stageEl?.addEventListener("dragover", (e) => {
      if (this._internalDocDragging) return;
      const types = [...(e.dataTransfer?.types || [])];
      const isUwidget = types.includes("application/x-report-uwidget");
      const isFiles = types.includes("Files");
      if (isUwidget || isFiles) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        const hitTd = resolveDropTd(e);
        if (hitTd) {
          if (_extDropTd !== hitTd) {
            clearExtDropTd();
            hitTd.classList.add("cw-drop-target");
            hitTd.dataset.dropHint = `${isFiles ? "嵌入图片" : "嵌入"} R${Number(hitTd.dataset.sr) + 1}C${Number(hitTd.dataset.sc) + 1}`;
            _extDropTd = hitTd;
          }
        } else {
          clearExtDropTd();
        }
      }
    });
    stageEl?.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget || !stageEl.contains(e.relatedTarget)) clearExtDropTd();
    });
    stageEl?.addEventListener("drop", (e) => {
      clearExtDropTd();
      if (this._internalDocDragging) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const uwidget = e.dataTransfer?.getData?.("application/x-report-uwidget");
      if (uwidget && this.config) {
        e.preventDefault();
        e.stopPropagation();
        const hitTd = resolveDropTd(e);
        if (hitTd) {
          this._embedWidgetIntoStblCell(hitTd.dataset.stblId, Number(hitTd.dataset.sr), Number(hitTd.dataset.sc), this._createDefaultCellWidget(uwidget));
          return;
        }
        this._addBlock({ type: "chart", chartType: uwidget });
        return;
      }
      const files = [...(e.dataTransfer?.files || [])].filter(isDroppedImageFile);
      if (!files.length || !this.config) return;
      e.preventDefault();
      e.stopPropagation();
      // 同步捕获是否落入文档静态表格单元格，支持直接把本地图片拖入表格格内
      const hitTd = resolveDropTd(e);
      const dropTarget = hitTd
        ? { bid: hitTd.dataset.stblId, r: Number(hitTd.dataset.sr), c: Number(hitTd.dataset.sc) }
        : null;
      files.forEach((file, fi) => {
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          const assetUrl = await uploadDataUrlAsAsset(dataUrl, file.name);
          const cleanTitle = file.name.replace(/\.[^.]+$/, "") || "本地图片";
          if (dropTarget && dropTarget.bid && Number.isFinite(dropTarget.r) && Number.isFinite(dropTarget.c)) {
            const blk = (this.config?.blocks || []).find((b) => b.id === dropTarget.bid);
            const gCols = Math.max(1, Number(blk?.staticGrid?.cols || 1));
            const gRows = Math.max(1, Number(blk?.staticGrid?.rows || 1));
            const targetC = Math.min(gCols - 1, dropTarget.c + fi);
            const targetR = Math.min(gRows - 1, dropTarget.r);
            const imgWidget = {
              id: `cw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
              chartType: "image",
              title: cleanTitle,
              datasetCode: "",
              w: 180,
              height: 140,
              style: { url: assetUrl },
            };
            this._embedWidgetIntoStblCell(dropTarget.bid, targetR, targetC, imgWidget);
            return;
          }
          this._addBlock({
            type: "chart",
            chartType: "image",
            title: cleanTitle,
            datasetCode: "",
            layoutMode: "inline",
            align: "center",
            w: 0,
            height: 240,
            style: { url: assetUrl },
          });
          showToast(`已拖入本地图片 ${file.name}`, "ok");
        };
        reader.readAsDataURL(file);
      });
    });

    // 当焦点在文档设计器画布或原子块（图片/图表/表格/文本框）上按 Ctrl+V 时，统一由富剪贴板接管
    window.addEventListener("paste", (e) => {
      if (!document.getElementById("view-docDesigner")?.classList.contains("active")) return;
      if (this.hfEditMode) return;
      const tag = e.target?.tagName || "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      // 若正在文本框/表格单元格内编辑，仅当剪贴板是内部对象块时接管为文档插块，普通纯文本放行给单元格内编辑
      if (e.target?.closest?.(".doc-atom-block [contenteditable='true']")) {
        const htmlS = e.clipboardData?.getData("text/html") || "";
        const plainS = (e.clipboardData?.getData("text/plain") || "").trim();
        const crossMem = readCrossTemplateClip();
        const hasDocObj =
          Boolean(e.clipboardData?.getData("application/x-report-doc")) ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_DOC_TAG)?.blocks?.some((b) => !TEXT_FLOW_TYPES.has(b.type))) ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_RPT_TAG)?.kind === "widget") ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_BI_TAG)?.widgets?.length) ||
          Boolean(
            crossMem?.tag === TH_CLIP_DOC_TAG &&
            crossMem?.payload?.blocks?.some((b) => !TEXT_FLOW_TYPES.has(b.type)) &&
            (!plainS || plainS === String(crossMem.payload.text || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          ) ||
          Boolean(
            crossMem?.tag === TH_CLIP_RPT_TAG &&
            crossMem?.payload?.kind === "widget" &&
            (!plainS || plainS === String(crossMem.payload.plainText || crossMem.payload.title || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          ) ||
          Boolean(
            crossMem?.tag === TH_CLIP_BI_TAG &&
            crossMem?.payload?.widgets?.length &&
            (!plainS || plainS === String(crossMem.payload.plainText || crossMem.payload.title || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          );
        if (!hasDocObj) return;
        e.preventDefault();
        e.stopPropagation();
        this._handleDocRichPaste(e.clipboardData);
        return;
      }
      if (e.target?.isContentEditable) return; // 已由 .doc-word-surface 自身处理
      e.preventDefault();
      this._handleDocRichPaste(e.clipboardData);
    });
  }

  /** 从静态表格 <td> DOM 提取干净文本及行内富文本（完整保留多行/空行与 <sup>/<sub>/<b>/<i>/<u>/<s> 等，剔除行/列选热区与列宽条） */
  _extractStblTdContent(td) {
    if (!td) return { text: "", html: "" };
    const clone = td.cloneNode(true);
    clone.querySelectorAll(".doc-stbl-row-sel, .doc-stbl-col-sel, .doc-stbl-col-resizer, .doc-stbl-row-resizer, .doc-stbl-cell-widget, .doc-stbl-diag").forEach((n) => n.remove());
    const cleanHtml = sanitizeInlineRichNode(clone).replace(/(?:<br\s*\/?>)+$/i, "");
    const text = htmlToPlainText(cleanHtml);
    const hasRichTag = INLINE_HTML_TAG_RE.test(cleanHtml);
    return { text, html: hasRichTag ? cleanHtml : "" };
  }

  /** 保存/预览/导出前全量刷入整篇文档 DOM 的全部修改（正文段落 + 全部静态表格单元格 + 文本框/形状/艺术字/脚注 + 封面 + 页眉/页脚） */
  _flushAllDomEditsToModel() {
    if (this.liveDataPreview) return;
    const stage = document.getElementById("docStageViewport");
    if (!stage || !this.config) return;

    // 1. 全量同步连续正文编辑区（标题 / 段落 / 引用及其块顺序、行内富文本）
    const surface = this._getSurface();
    if (surface) {
      this._syncBlocksFromSurface(surface);
    }

    const blkMap = new Map((this.config.blocks || []).map((b) => [b.id, b]));

    // 2. 全量同步文档内所有静态表格的全部单元格
    const touchedTblIds = new Set();
    stage.querySelectorAll("td[data-stbl-id]").forEach((td) => {
      const bid = td.dataset.stblId;
      const sr = Number(td.dataset.sr);
      const sc = Number(td.dataset.sc);
      const blk = blkMap.get(bid);
      if (!blk?.staticGrid) return;
      const parsed = this._extractStblTdContent(td);
      const k = `${sr},${sc}`;
      const prev = blk.staticGrid.cells[k] || { style: { border: true } };
      if (prev.formula && String(parsed.text || "").trim() === String(prev.display || "").trim()) return;
      const nextCell = { ...prev, display: parsed.text, value: parsed.text };
      if (String(parsed.text || "").trim().startsWith("=")) {
        nextCell.formula = String(parsed.text).trim().toUpperCase();
      } else if (prev.formula && !String(parsed.text || "").trim()) {
        delete nextCell.formula;
      }
      if (prev.widget) nextCell.widget = prev.widget;
      if (parsed.html) nextCell.html = parsed.html;
      else delete nextCell.html;
      blk.staticGrid.cells[k] = nextCell;
      if (sr === 0) touchedTblIds.add(bid);
    });
    touchedTblIds.forEach((bid) => {
      const blk = blkMap.get(bid);
      if (!blk?.staticGrid) return;
      blk.columns = Array.from(
        { length: blk.staticGrid.cols || 1 },
        (_, ci) => blk.staticGrid.cells[`0,${ci}`]?.display || ""
      );
    });

    // 3. 全量同步所有文本框 / 形状内文字 / 艺术字 / 脚注 / 尾注
    stage.querySelectorAll("[data-edit-box]").forEach((ed) => {
      const blk = blkMap.get(ed.dataset.editBox);
      if (!blk) return;
      blk.text = htmlToPlainText(sanitizeInlineRichNode(ed));
    });

    // 4. 全量同步所有封面字段
    stage.querySelectorAll("[data-edit-cover]").forEach((ed) => {
      const blk = blkMap.get(ed.dataset.editCover);
      if (blk && ed.dataset.ck) {
        blk[ed.dataset.ck] = htmlToPlainText(sanitizeInlineRichNode(ed));
      }
    });

    // 5. 若当前处于页眉/页脚编辑态，全量同步所有可编辑页眉/页脚栏位
    if (this.hfEditMode && this.config.page) {
      let hfChanged = false;
      stage.querySelectorAll('.doc-hf-slot[contenteditable="true"][data-hf-slot]').forEach((sl) => {
        const key = sl.dataset.hfSlot;
        if (!key) return;
        this.config.page[key] = (sl.innerText || "").replace(/\r/g, "");
        hfChanged = true;
      });
      if (hfChanged) this._syncPageLegacyStrings(this.config.page);
    }
  }

  /** 兼容旧调用名，统一执行整篇文档全量 DOM 刷入 */
  _flushActiveInlineEdits() {
    this._flushAllDomEditsToModel();
  }

  async save() {
    if (!this.currentDoc || !this.config) return false;
    if (!this.liveDataPreview) this._flushAllDomEditsToModel();
    const name = document.getElementById("docNameInput")?.value.trim() || this.currentDoc.name;
    try {
      const updated = await api.updateDocument(this.currentDoc.id, {
        name,
        code: this.currentDoc.code,
        category: this.currentDoc.category,
        description: this.currentDoc.description,
        config: this.config,
      });
      this.currentDoc = { ...updated, config: this.config };
      this._captureSavedSnapshot();
      await this.reloadLists();
      const sel = document.getElementById("docSelector");
      if (sel) sel.value = String(updated.id);
      showToast(t("msg.saved"), "ok");
      this.onSaved?.();
      return true;
    } catch (err) { showToast(err.message, "danger"); return false; }
  }

  _renderSelector() {
    const scenes = this.getScenes?.() || [];
    const activeScene = this.getActiveScene?.() || "general";
    renderEditorSceneControls({
      sceneSelectEl: document.getElementById("docSceneSelect"),
      treeEl: document.getElementById("docTemplateTree"),
      scenes,
      activeScene,
      items: this.docs || [],
      activeId: this.currentDoc?.id ?? null,
      emptyText: "当前场景暂无文档模板",
      onSceneChange: async (nextCode) => {
        this.setActiveScene?.(nextCode);
        this._renderSelector();
        this._renderLeftSidebar();
        await this.syncActiveSceneDoc(nextCode);
      },
      onSelectItem: async (id) => {
        if (id && id !== this.currentDoc?.id) await this.loadDocument(id);
      },
      onCreateItem: () => this.onCreateTemplate?.(),
      onRenameItem: (it) => this.onRenameTemplate?.(it),
      onDeleteItem: (it) => this.onDeleteTemplate?.(it),
    });
  }

  _renderLeftSidebar() {
    const pal = document.getElementById("docPaletteGrid");
    if (pal) {
      pal.classList.add("wlib-icon-grid");
      pal.innerHTML = BLOCK_PALETTE.map((b, idx) => {
        const rawLabel = t(b.labelKey);
        const label = esc(rawLabel && rawLabel !== b.labelKey ? rawLabel : (b.fallback || b.type));
        return `<button type="button" class="wlib-icon-btn" data-add-idx="${idx}" data-wlib-tip="${label}" aria-label="${label}" style="--wlib-c:${b.color || "#3B82F6"};">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${b.svg}</svg>
          </button>`;
      }).join("");
      pal.onclick = (e) => {
        const btn = e.target.closest("[data-add-idx]");
        if (btn) this._addBlock(BLOCK_PALETTE[Number(btn.dataset.addIdx)]);
      };
    }

    const wPal = document.getElementById("docWidgetPaletteGrid");
    if (wPal) {
      renderUniversalWidgetPalette(
        wPal,
        (wtype) => (String(wtype || "").startsWith("shape:")
          ? this._addBlock({ type: "shape", shapeType: String(wtype).slice(6) })
          : this._addBlock({ type: "chart", chartType: wtype })),
        {
          itemClass: "doc-pal-card",
          withIcon: true,
        }
      );
    }

    const tree = document.getElementById("docDatasetTree");
    if (tree) {
      const activeScene = this.getActiveScene?.() || "general";
      const scDatasets = (this.datasets || []).filter((d) => (d.scene_code || "general") === activeScene);
      const topActions = `
        <div style="display:flex;gap:4px;margin-bottom:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-xs btn-primary" id="btnDocQuickImportTbl">+ 引表</button>
          <button type="button" class="btn btn-xs" id="btnDocRebindDs">换源</button>
          <button type="button" class="btn btn-xs" id="btnDocBindingOverview">绑定总览</button>
          <button type="button" class="btn btn-xs ${this.liveDataPreview ? "btn-active" : ""}" id="btnDocLiveDataToggle">真数据</button>
          <button type="button" class="btn btn-xs" id="btnDocEnhance" title="配置文档自定义 CSS / JS 增强">增强</button>
        </div>`;
      const curSceneObj = (this.getScenes?.() || []).find((s) => s.code === activeScene);
      const sceneTitle = esc(curSceneObj?.name || activeScene);
      tree.innerHTML = scDatasets.length
        ? `${topActions}<details class="ds-tree-scene" open>
            <summary><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${sceneTitle}</span><span class="ed-tree-cnt">${scDatasets.length}</span></summary>
            <div class="ds-tree-scene-body">` + scDatasets
            .map((ds, dIdx) => {
          const rows = (ds.fields || [])
            .map((f) => {
              const fm = (ds.field_meta || {})[f] || {};
              const lbl = fm.label && fm.label !== f ? fm.label : f;
              return `<div class="doc-ds-field-row" data-hl-ds="${esc(ds.code)}" data-hl-field="${esc(f)}">
                <span style="overflow:hidden;text-overflow:ellipsis;" title="${esc(f)}${fm.unit ? ` (${esc(fm.unit)})` : ""}">${esc(lbl)}</span>
                <span class="doc-ds-field-acts">
                  <button type="button" class="doc-mini-chip" data-expr="#{${esc(ds.code)}.sum(${esc(f)})}" title="求和">Σ</button>
                  <button type="button" class="doc-mini-chip" data-expr="#{${esc(ds.code)}.avg(${esc(f)})}" title="均值">μ</button>
                  <button type="button" class="doc-mini-chip" data-expr="=RMBUPPER(#{${esc(ds.code)}.sum(${esc(f)})})" title="人民币大写">¥</button>
                  <button type="button" class="doc-mini-chip" data-expr="#{${esc(ds.code)}.first(${esc(f)})}" title="首值">1</button>
                </span>
              </div>`;
            })
            .join("");
          return `<details class="doc-ds-acc" ${dIdx === 0 ? "open" : ""}>
            <summary><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(ds.name)}</span><span class="mono" style="font-size:10px;color:var(--text-tertiary);">${esc(ds.code)}</span></summary>
            <div class="doc-ds-field-list">
              ${rows}
              <div class="doc-ds-field-row">
                <span class="mono">count()</span>
                <span class="doc-ds-field-acts"><button type="button" class="doc-mini-chip" data-expr="#{${esc(ds.code)}.count()}" title="记录数">#</button></span>
              </div>
            </div>
          </details>`;
        })
        .join("") + `</div></details>`
        : `${topActions}<div class="empty-cell">当前场景暂无数据集</div>`;

      tree.querySelector("#btnDocQuickImportTbl")?.addEventListener("click", () => this.onQuickImportTable?.());
      tree.querySelector("#btnDocRebindDs")?.addEventListener("click", () => {
        if (!this.currentDoc?.id) return;
        const used = this._collectUsedDatasets();
        this.onRebindDataset?.(this.currentDoc.id, used, async (res) => {
          if (res?.config) {
            this.config = this._normalizeConfig(res.config);
            this.currentDoc.config = this.config;
            this.renderAll();
          }
        });
      });
      tree.querySelector("#btnDocBindingOverview")?.addEventListener("click", () => this._openBindingOverviewModal());
      tree.querySelector("#btnDocLiveDataToggle")?.addEventListener("click", () => this._toggleDocLiveDataPreview());
      tree.querySelector("#btnDocEnhance")?.addEventListener("click", () => {
        if (!this.config) return;
        const enh = (this.config.enhance = this.config.enhance || { css: "", js: "" });
        this.openModal(
          "文档 CSS / JS 增强配置",
          `<div style="display:flex;flex-direction:column;gap:6px;">
            <label style="font-size:12px;font-weight:600;">自定义 CSS</label>
            <textarea class="ctrl-textarea mono" id="enhCssInp" rows="4" placeholder=".doc-paper { font-family: 'Microsoft YaHei'; }">${esc(enh.css || "")}</textarea>
            <label style="font-size:12px;font-weight:600;">运行态 JS 增强（可用 ctx.params / ctx.refresh / ctx.toast）</label>
            <textarea class="ctrl-textarea mono" id="enhJsInp" rows="5" placeholder="// ctx.toast('文档已渲染', 'info');">${esc(enh.js || "")}</textarea>
          </div>`,
          `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlEnhSave">${t("act.confirm")}</button>`
        );
        document.getElementById("mdlCancel").addEventListener("click", this.closeModal);
        document.getElementById("mdlEnhSave").addEventListener("click", () => {
          this._pushUndo();
          enh.css = document.getElementById("enhCssInp").value;
          enh.js = document.getElementById("enhJsInp").value;
          this.closeModal();
          showToast("已更新文档增强脚本（请保存）", "ok");
        });
      });

      const hlDocField = (dsCode, fName, on) => {
        const paper = document.getElementById("docCanvasPaper");
        if (!paper) return;
        paper.querySelectorAll(".doc-field-hl").forEach((el) => el.classList.remove("doc-field-hl"));
        if (!on || !this.config?.blocks) return;
        this.config.blocks.forEach((b) => {
          const hitDs = b.datasetCode === dsCode;
          const rawStr = JSON.stringify(b);
          if ((hitDs && rawStr.includes(fName)) || (rawStr.includes(`${dsCode}.`) && rawStr.includes(fName))) {
            paper.querySelector(`[data-blk-id="${b.id}"]`)?.classList.add("doc-field-hl");
          }
        });
      };
      tree.querySelectorAll("[data-hl-ds]").forEach((row) => {
        row.addEventListener("mouseenter", () => hlDocField(row.dataset.hlDs, row.dataset.hlField, true));
        row.addEventListener("mouseleave", () => hlDocField(row.dataset.hlDs, row.dataset.hlField, false));
      });

      tree.onclick = (e) => {
        const btn = e.target.closest("[data-expr]");
        if (!btn || !this.config) return;
        const expr = btn.dataset.expr;
        if (this._insertTextAtCursor(expr)) {
          showToast(expr, "info");
          return;
        }
        safeCopyText(expr).catch(() => {});
        showToast(`${t("msg.copied")}: ${expr}`, "info");
      };
    }
  }

  _addBlock(spec, insertAt = undefined) {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法插入内容", "warn"); return; }
    if (this.config.mode !== "blocks") this.config.mode = "blocks";
    this._pushUndo();
    const id = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const firstDs = this.datasets[0];
    const dsCode = firstDs?.code || "region_summary";
    const dsFields = firstDs?.fields || ["region", "total_amount"];

    let blk = { id, type: spec.type };
    if (spec.type === "heading") {
      blk = { id, type: "heading", level: spec.level || 2, align: spec.level === 1 ? "center" : "left", text: spec.level === 1 ? "文档主标题" : "章节标题" };
    } else if (spec.type === "paragraph") {
      blk = { id, type: "paragraph", align: "left", text: "" };
    } else if (spec.type === "callout") {
      blk = { id, type: "callout", text: "核心结论：累计营收 ¥#{kpi_monthly.sum(revenue)}。" };
    } else if (spec.type === "ai_analysis") {
      blk = {
        id,
        type: "ai_analysis",
        title: "AI 智能分析与决策建议",
        style: "executive",
        datasetCode: "",
        prompt: "结合上文全部指标与明细表格，提炼核心运行亮点、指出存在异常或预警的条目，并给出 3 条可落地的下阶段优化建议。",
        previewText: "",
      };
    } else if (spec.type === "kpi") {
      blk = {
        id, type: "kpi",
        items: [
          { label: "累计营收", expr: "#{kpi_monthly.sum(revenue)}" },
          { label: "订单总量", expr: "#{kpi_monthly.sum(orders_count)}" },
          { label: "平均达成率(%)", expr: "#{kpi_monthly.avg(achieve_rate)}" },
        ],
      };
    } else if (spec.type === "table") {
      blk = { id, type: "table", title: `${firstDs?.name || "数据"}明细`, datasetCode: dsCode, columns: dsFields.slice(0, 5), maxRows: 20 };
    } else if (spec.type === "report") {
      const rpt = this.reports[0];
      blk = {
        id,
        type: "report",
        title: rpt ? rpt.name : "嵌入表单",
        reportId: rpt ? rpt.id : null,
        reportCode: rpt ? rpt.code : "",
        sheetIndex: 0,
        maxRows: 35,
        layoutMode: "inline",
        align: "left",
        x: 36,
        y: 80,
        w: 0,
        height: 0,
      };
    } else if (spec.type === "chart") {
      const wType = spec.chartType || "bar";
      const meta = SHARED_BI_WIDGET_TYPES.find((w) => w.type === wType) || SHARED_BI_WIDGET_TYPES[0];
      const targetDs = pickDefaultDatasetForWidget(this.datasets, wType);
      const tf = targetDs?.fields || dsFields;
      const smart = pickSmartDatasetFields(targetDs, wType);
      const st = getDefaultWidgetStyle(wType);
      if (spec.style && typeof spec.style === "object") Object.assign(st, spec.style);
      blk = {
        id,
        type: "chart",
        chartType: wType,
        title: spec.title || `${t(meta.labelKey) || meta.fallback}${targetDs && meta.needsData ? ` · ${targetDs.name}` : ""}`,
        datasetCode: spec.datasetCode !== undefined ? spec.datasetCode : (meta.needsData && targetDs ? targetDs.code : ""),
        xField: spec.xField ?? smart.xField,
        yField: spec.yField ?? smart.yField,
        yField2: spec.yField2 ?? "",
        valueField: spec.valueField ?? smart.valueField,
        columns: spec.columns || tf.slice(0, 6),
        style: st,
        layoutMode: spec.layoutMode || "inline",
        align: spec.align || "center",
        x: spec.x ?? 36,
        y: spec.y ?? 80,
        w: spec.w ?? 0,
        height: spec.height || meta.height || 220,
      };
    } else if (spec.type === "cover_banner") {
      blk = {
        id,
        type: "cover_banner",
        title: this.currentDoc?.name || "企业分析报告",
        subtitle: "Report 文档中心",
        date: "#{_today}",
      };
    } else if (spec.type === "toc_preview") {
      const hs = (this.config.blocks || []).filter((b) => b.type === "heading" && b.text).map((b) => b.text);
      blk = { id, type: "toc_preview", title: "目    录", items: hs };
    } else if (spec.type === "static_table") {
      const rCnt = Math.max(1, Number(spec.rows || 3));
      const cCnt = Math.max(1, Number(spec.cols || 3));
      const gCells = {};
      const cols = [];
      for (let r = 0; r < rCnt; r++) {
        for (let c = 0; c < cCnt; c++) {
          gCells[`${r},${c}`] = {
            display: "",
            value: "",
            style: {
              border: true,
              borderTop: "thin",
              borderBottom: "thin",
              borderLeft: "thin",
              borderRight: "thin",
              borderColor: "#334155",
            },
          };
          if (r === 0) cols.push("");
        }
      }
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(160, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const bodyH = Math.max(120, Math.floor(geo.bodyH));
      const defColW = cCnt === 1 ? 140 : 108;
      const idealW = cCnt * defColW;
      const initW = idealW >= contentW - 4 ? 0 : Math.min(contentW, idealW);
      const maxInitH = Math.max(120, bodyH - 80);
      let initRowHeights = null;
      if (rCnt * 32 > maxInitH) {
        const eachRH = Math.max(18, Math.floor(maxInitH / rCnt));
        initRowHeights = {};
        for (let r = 0; r < rCnt; r++) initRowHeights[String(r)] = eachRH;
      }
      blk = {
        id,
        type: "table",
        title: "",
        datasetCode: "",
        columns: cols,
        align: "left",
        w: initW,
        height: 0,
        staticGrid: {
          rows: rCnt,
          cols: cCnt,
          cells: gCells,
          merges: [],
          tblStyle: "grid",
          repeatHeader: false,
          ...(initRowHeights ? { rowHeights: initRowHeights } : {}),
        },
        maxRows: rCnt,
      };
    } else if (spec.type === "textbox") {
      blk = {
        id,
        type: "textbox",
        text: "在此输入文本框内容...",
        bg: "#F8FAFC",
        borderColor: "#2563EB",
        borderStyle: "solid",
        borderWidth: 1.5,
        color: "#0F172A",
        align: "left",
        w: 320,
        height: 84,
      };
    } else if (spec.type === "shape") {
      const sMeta = getShapeMeta(spec.shapeType || "rect");
      blk = {
        id,
        type: "shape",
        shapeType: sMeta.id,
        text: spec.text !== undefined ? spec.text : (sMeta.lineOnly ? "" : ""),
        bg: spec.bg || "#EFF6FF",
        borderColor: spec.borderColor || "#2563EB",
        borderWidth: spec.borderWidth ?? 2,
        borderStyle: spec.borderStyle || "solid",
        color: spec.color || "#1E3A8A",
        align: spec.align || "center",
        layoutMode: spec.layoutMode || "inline",
        x: spec.x ?? 36,
        y: spec.y ?? 80,
        w: spec.w || sMeta.defW || 180,
        height: spec.height || sMeta.defH || 80,
        rotate: spec.rotate || 0,
        fontSize: spec.fontSize || 13,
      };
    } else if (spec.type === "wordart") {
      blk = {
        id,
        type: "wordart",
        text: spec.text || "Report 艺术字标题",
        preset: spec.preset || "gradient_blue",
        fontSize: spec.fontSize || 30,
        align: spec.align || "center",
      };
    } else if (spec.type === "footnote" || spec.type === "endnote") {
      const cnt = (this.config.blocks || []).filter((b) => b.type === spec.type).length + 1;
      blk = {
        id,
        type: spec.type,
        marker: spec.marker || String(cnt),
        text: spec.text || `${spec.type === "endnote" ? "尾注" : "脚注"}说明内容`,
      };
    } else if (spec.type === "attachment") {
      blk = {
        id,
        type: "attachment",
        filename: spec.filename || "附件文件",
        mime: spec.mime || "application/octet-stream",
        sizeBytes: Number(spec.sizeBytes || 0),
        dataUrl: spec.dataUrl || "",
      };
    } else if (spec.type === "math") {
      const mCnt = (this.config.blocks || []).filter((b) => b.type === "math").length + 1;
      blk = {
        id,
        type: "math",
        expr: spec.expr || "E = mc² + ∑(xᵢ / n)",
        label: spec.label || `(${mCnt})`,
      };
    } else if (spec.type === "code") {
      blk = {
        id,
        type: "code",
        lang: spec.lang || "python",
        code: spec.code || "def summary_kpi(rows):\n    # 计算汇总金额\n    return sum(r.get('amount', 0) for r in rows)",
      };
    } else if (spec.type === "section_break") {
      blk = { id, type: "section_break", orientation: this.config.page?.orientation === "landscape" ? "portrait" : "landscape" };
    } else if (spec.type === "barcode") {
      blk = { id, type: "barcode", codeType: "barcode", text: "DOC-2026-001" };
    } else if (spec.type === "signature") {
      blk = { id, type: "signature", left: "编制：___________", center: "复核：___________", right: "日期：#{_today}" };
    }

    if (typeof insertAt === "number") {
      this.config.blocks.splice(insertAt, 0, blk);
    } else {
      const idx = this.config.blocks.findIndex((b) => b.id === this.selectedBlockId);
      if (idx >= 0) this.config.blocks.splice(idx + 1, 0, blk);
      else this.config.blocks.push(blk);
    }
    // 插入非文本原子对象且位于文末时，自动在其后保留一个空段落，方便继续键盘输入
    if (!TEXT_FLOW_TYPES.has(blk.type) && this.config.blocks[this.config.blocks.length - 1]?.id === id) {
      this.config.blocks.push({ id: `b_p_${Date.now().toString(36)}_tail`, type: "paragraph", align: "left", text: "" });
    }
    this.selectedBlockId = id;
    if (blk.type === "table") {
      if (blk.staticGrid) {
        this._activeStblCell = { bid: id, r: 0, c: 0 };
        this._stblSel = { bid: id, r1: 0, c1: 0, r2: 0, c2: 0, mode: "cell" };
      }
      this.renderAll();
      this._syncTableRibbonContext({ autoActivate: true });
    } else {
      this._clearTableSelectionState();
      this.renderAll();
    }
    requestAnimationFrame(() => {
      if (TEXT_FLOW_TYPES.has(blk.type)) {
        const flowEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(id)}"]`);
        if (flowEl) this._placeCaretInFlowNode(flowEl, true);
      }
    });
  }

  renderAll() {
    this._syncModeButtons();
    this._renderLeftSidebar();
    this.renderStage();
    this.syncToolbarUI();
    this.renderProps();
  }

  _syncModeButtons() {
    // 唯一统一模式：类 Word 格式栏始终显示
    const fmtBar = document.getElementById("docFormatBar");
    if (fmtBar) fmtBar.style.display = "flex";
  }

  _updateStatusBar() {
    const bar = document.getElementById("docStatusBar");
    if (!bar || !this.config) return;
    const blocks = this.config.blocks || [];
    let chars = 0;
    blocks.forEach((b) => {
      if (typeof b.text === "string") chars += b.text.replace(/\s+/g, "").length;
      if (b.type === "cover_banner") chars += (b.title || "").length + (b.subtitle || "").length;
      if (b.type === "table" && b.staticGrid?.cells) {
        Object.values(b.staticGrid.cells).forEach((c) => {
          chars += String(c?.display ?? c?.value ?? "").replace(/\s+/g, "").length;
        });
      }
    });
    const pg = this.config.page || {};
    const pgTag = `${esc(pg.paper || "A4")} ${pg.orientation === "landscape" ? "横向" : "纵向"}`;
    const tplTag = this.config.templateName ? ` · 来源：${esc(this.config.templateName)}` : "";
    const curP = Math.max(1, Math.min(this._totalPages || 1, this._currentPageNum || 1));
    const zPct = Math.round((this.zoom || 1) * 100);
    const selTxt = String(window.getSelection?.()?.toString() || "").replace(/\s+/g, "");
    const selStat = selTxt.length > 0 ? `已选 <b>${selTxt.length}</b> / ` : "";
    const readMin = Math.max(1, Math.ceil(chars / 350));
    const revChip = this.trackChanges ? `<span style="margin-left:6px;padding:0 5px;border-radius:3px;background:rgba(220,38,38,0.12);color:#DC2626;font-size:11px;">修订中</span>` : "";
    const lockChip = this.locked ? `<span style="margin-left:6px;padding:0 5px;border-radius:3px;background:rgba(245,158,11,0.16);color:#D97706;font-size:11px;">🔒 已锁定</span>` : "";
    bar.innerHTML = `
      <span>
        第 <b>${curP}</b> / <b>${this._totalPages || 1}</b> 页 · 段落/块：<b>${blocks.length}</b> ·
        <button type="button" class="doc-stat-link" data-doc-stat="wordcount" title="点击查看详细字数统计">${selStat}字数：<b>${chars}</b>（约 ${readMin} 分钟）</button>
        · ${pgTag}${tplTag}${revChip}${lockChip}
      </span>
      <span class="doc-zoom-bar mono">
        <button type="button" data-doc-zoom-step="-0.1" title="缩小">−</button>
        <input type="range" min="50" max="160" step="5" value="${zPct}" data-doc-zoom-range="1" title="拖拽缩放文档视图" />
        <button type="button" data-doc-zoom-step="0.1" title="放大">+</button>
        <button type="button" data-doc-zoom-reset="1" title="点击恢复 100%">${zPct}%</button>
        <button type="button" data-doc-zoom-fit="1" title="按窗口宽度自适应">页宽</button>
      </span>
    `;
    if (!bar.dataset.statBound) {
      bar.dataset.statBound = "1";
      const applyZoom = (val) => {
        const nz = Math.round(Math.max(0.5, Math.min(1.6, val)) * 100) / 100;
        this.zoom = nz;
        const sel = document.getElementById("docZoomSel");
        if (sel) sel.value = String(nz);
        const pStage = document.querySelector("#docStageViewport .doc-pages-stage");
        if (pStage) {
          pStage.style.transform = nz === 1 ? "" : `scale(${nz})`;
          pStage.style.transformOrigin = "top center";
        }
        this._updateStatusBar();
        this._renderRuler();
      };
      bar.addEventListener("click", (e) => {
        if (e.target.closest("[data-doc-stat='wordcount']")) { this._openWordCountModal?.(); return; }
        const stepBtn = e.target.closest("[data-doc-zoom-step]");
        if (stepBtn) { applyZoom((this.zoom || 1) + Number(stepBtn.dataset.docZoomStep)); return; }
        if (e.target.closest("[data-doc-zoom-reset]")) { applyZoom(1); return; }
        if (e.target.closest("[data-doc-zoom-fit]")) {
          const vp = document.getElementById("docStageViewport");
          const m = this._resolvePageMetrics(this.config?.page || {});
          if (vp && m.wPx > 0) applyZoom(Math.max(0.5, Math.min(1.5, (vp.clientWidth - 44) / m.wPx)));
        }
      });
      bar.addEventListener("input", (e) => {
        const rng = e.target.closest("[data-doc-zoom-range]");
        if (rng) applyZoom(Number(rng.value) / 100);
      });
    }
  }

  syncToolbarUI() {
    const blk = this.selectedBlock;
    const $ = (id) => document.getElementById(id);
    if (!blk) return;
    const surface = this._getSurface();
    const sel = window.getSelection();
    const inSurface = Boolean(surface && sel && sel.rangeCount && surface.contains(sel.getRangeAt(0).commonAncestorContainer));
    const qCmd = (cmd) => {
      if (!inSurface) return false;
      try { return Boolean(document.queryCommandState(cmd)); } catch { return false; }
    };

    if ($("docStyleSel")) {
      const curSty = blk.type === "heading" ? `h${blk.level || 2}` : blk.type === "callout" ? "callout" : "p";
      $("docStyleSel").value = curSty;
      document.querySelectorAll("[data-doc-style-chip]").forEach((ch) => ch.classList.toggle("active", ch.dataset.docStyleChip === curSty));
    }
    if ($("docFontSel")) $("docFontSel").value = blk.fontFamily || "";
    if ($("docFontSizeSel")) $("docFontSizeSel").value = String(blk.fontSize || (blk.type === "heading" ? (blk.level === 1 ? 22 : 16) : 13.5));
    $("btnDocBold")?.classList.toggle("btn-active", Boolean(blk.bold) || qCmd("bold"));
    $("btnDocItalic")?.classList.toggle("btn-active", Boolean(blk.italic) || qCmd("italic"));
    $("btnDocUnderline")?.classList.toggle("btn-active", Boolean(blk.underline) || qCmd("underline"));
    $("btnDocStrike")?.classList.toggle("btn-active", Boolean(blk.strike) || qCmd("strikeThrough"));
    $("btnDocSup")?.classList.toggle("btn-active", qCmd("superscript"));
    $("btnDocSub")?.classList.toggle("btn-active", qCmd("subscript"));
    $("btnDocFirstIndent")?.classList.toggle("btn-active", Number(blk.firstLineIndent || 0) > 0);
    $("btnDocHangIndent")?.classList.toggle("btn-active", Number(blk.hangingIndent || 0) > 0);
    if ($("docParaSpaceSel")) {
      const sp = blk.spaceAfter != null && blk.spaceAfter !== "" ? String(blk.spaceAfter) : "6";
      $("docParaSpaceSel").value = ["0", "6", "12", "18"].includes(sp) ? sp : "6";
    }
    if ($("docLetterSpaceSel")) {
      $("docLetterSpaceSel").value = String(blk.letterSpacing || 0);
    }
    $("btnDocListUl")?.classList.toggle("btn-active", blk.listType === "ul");
    $("btnDocListOl")?.classList.toggle("btn-active", blk.listType === "ol");
    $("btnDocListMl")?.classList.toggle("btn-active", blk.listType === "ml");
    document.querySelectorAll("[data-doc-align]").forEach((btn) => {
      btn.classList.toggle("btn-active", (blk.align || "left") === btn.dataset.docAlign);
    });
    this._renderRuler();
    this._syncTableRibbonContext();
  }

  /** 计算指定标题块及其下属全部正文/子标题的整章区间 [startIdx, endIdx) */
  _getOutlineSectionBounds(blks, startIdx) {
    if (!Array.isArray(blks) || startIdx < 0 || startIdx >= blks.length) return [startIdx, startIdx];
    const baseLvl = Number(blks[startIdx]?.level || 2);
    let endIdx = startIdx + 1;
    while (endIdx < blks.length) {
      if (blks[endIdx]?.type === "heading" && Number(blks[endIdx]?.level || 2) <= baseLvl) break;
      endIdx++;
    }
    return [startIdx, endIdx];
  }

  /**
   * 借鉴 Word 标题章节折叠：纯视图层计算被折叠隐藏的块集合与各标题下属块计数（绝不改动 config.blocks 与导出数据）
   * @returns {{ hiddenIds: Set<string>, hiddenCounts: Map<string, number>, collapsibleIds: Set<string> }}
   */
  _getCollapsedHiddenBlockIds() {
    const hiddenIds = new Set();
    const hiddenCounts = new Map();
    const collapsibleIds = new Set();
    const blks = this.config?.blocks || [];
    const collapsed = this.collapsedHeadingIds instanceof Set ? this.collapsedHeadingIds : new Set();
    for (let i = 0; i < blks.length; i++) {
      const b = blks[i];
      if (b?.type !== "heading") continue;
      const [, endIdx] = this._getOutlineSectionBounds(blks, i);
      const span = Math.max(0, endIdx - i - 1);
      if (span > 0) collapsibleIds.add(b.id);
      if (span > 0 && collapsed.has(b.id)) {
        hiddenCounts.set(b.id, span);
        for (let j = i + 1; j < endIdx; j++) {
          if (blks[j]?.id) hiddenIds.add(blks[j].id);
        }
      }
    }
    return { hiddenIds, hiddenCounts, collapsibleIds };
  }

  /** 切换单个标题章节的编辑态折叠/展开 */
  toggleHeadingCollapse(headingId) {
    if (!headingId || !this.config) return false;
    if (!(this.collapsedHeadingIds instanceof Set)) this.collapsedHeadingIds = new Set();
    const blks = this.config.blocks || [];
    const idx = blks.findIndex((b) => b.id === headingId && b.type === "heading");
    if (idx < 0) return false;
    const [, endIdx] = this._getOutlineSectionBounds(blks, idx);
    if (endIdx - idx - 1 <= 0) {
      this.collapsedHeadingIds.delete(headingId);
      return false;
    }
    if (this.collapsedHeadingIds.has(headingId)) {
      this.collapsedHeadingIds.delete(headingId);
    } else {
      this.collapsedHeadingIds.add(headingId);
    }
    this.renderStage();
    this._renderOutline();
    return this.collapsedHeadingIds.has(headingId);
  }

  /** 一键全部折叠或全部展开文档标题章节 */
  collapseAllHeadings(collapsed) {
    if (!this.config) return;
    if (!(this.collapsedHeadingIds instanceof Set)) this.collapsedHeadingIds = new Set();
    this.collapsedHeadingIds.clear();
    if (collapsed) {
      const blks = this.config.blocks || [];
      for (let i = 0; i < blks.length; i++) {
        if (blks[i]?.type !== "heading") continue;
        const [, endIdx] = this._getOutlineSectionBounds(blks, i);
        if (endIdx - i - 1 > 0) this.collapsedHeadingIds.add(blks[i].id);
      }
    }
    this.renderStage();
    this._renderOutline();
    showToast(collapsed ? `已折叠 ${this.collapsedHeadingIds.size} 个章节` : "已展开全部章节", "info");
  }

  /** 渲染左侧文档大纲导航（自动提取 H1/H2/H3 并附带实时页码，支持整章折叠、上下落点拖拽重排、升降级与删章） */
  _renderOutline() {
    const box = document.getElementById("docOutlineList");
    if (!box || !this.config) return;
    const surface = this._getSurface();
    const geom = this._getLayoutGeometry(this.config.page);
    const stride = geom.stride || (this._resolvePageMetrics(this.config.page).minHPx + 20);
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
    const headsAll = (this.config.blocks || []).filter((b) => b.type === "heading");
    if (!headsAll.length) {
      box.innerHTML = `<div class="empty-tip" style="padding:16px 8px;">暂无标题</div>`;
      return;
    }
    const qOut = (this._outlineFilterText || "").trim().toLowerCase();
    const heads = qOut ? headsAll.filter((h) => String(h.text || "").toLowerCase().includes(qOut)) : headsAll;
    if (!heads.length) {
      box.innerHTML = `<div class="empty-tip" style="padding:12px 8px;">无匹配标题</div>`;
      return;
    }
    const foldState = this._getCollapsedHiddenBlockIds();
    box.innerHTML = heads
      .map((h) => {
        const el = surface?.querySelector(`[data-blk-id="${CSS.escape(h.id)}"]`);
        const pgNo = el ? startNo + Math.floor((el.offsetTop || 0) / stride) : startNo;
        const lvl = Math.min(3, Math.max(1, Number(h.level || 2)));
        const active = h.id === this.selectedBlockId ? "is-active" : "";
        const canFold = foldState.collapsibleIds.has(h.id);
        const isFolded = this.collapsedHeadingIds?.has(h.id);
        const foldBtn = canFold
          ? `<button type="button" class="doc-out-fold ${isFolded ? "is-folded" : ""}" data-out-act="fold" data-bid="${esc(h.id)}" title="${isFolded ? "展开本章" : "折叠本章"}">${isFolded ? "▸" : "▾"}</button>`
          : `<span class="doc-out-fold-spacer"></span>`;
        return `<div class="doc-outline-item lvl-${lvl} ${active} ${isFolded ? "is-folded" : ""}" draggable="true" data-out-id="${esc(h.id)}" title="点击跳转 · 拖拽至目标上半/下半调整整章顺序">
          ${foldBtn}
          <span class="doc-outline-txt">${esc(h.text || "（无标题）")}</span>
          <span class="doc-outline-acts">
            <button type="button" class="doc-out-act" data-out-act="promote" data-bid="${esc(h.id)}" title="升级标题 (H${lvl}→H${Math.max(1, lvl - 1)})" ${lvl <= 1 ? "disabled" : ""}>↑</button>
            <button type="button" class="doc-out-act" data-out-act="demote" data-bid="${esc(h.id)}" title="降级标题 (H${lvl}→H${Math.min(3, lvl + 1)})" ${lvl >= 3 ? "disabled" : ""}>↓</button>
            <button type="button" class="doc-out-act danger" data-out-act="delsec" data-bid="${esc(h.id)}" title="删除整章">✕</button>
          </span>
          <span class="doc-outline-pg mono">P${pgNo}</span>
        </div>`;
      })
      .join("");
    box.onclick = (e) => {
      const actBtn = e.target.closest("[data-out-act]");
      if (actBtn) {
        e.stopPropagation();
        const act = actBtn.dataset.outAct;
        const bid = actBtn.dataset.bid;
        if (act === "fold") {
          this.toggleHeadingCollapse(bid);
          return;
        }
        const blks = this.config.blocks || [];
        const idx = blks.findIndex((b) => b.id === bid);
        if (idx < 0) return;
        const hBlk = blks[idx];
        if (act === "promote" || act === "demote") {
          const curLvl = Math.min(3, Math.max(1, Number(hBlk.level || 2)));
          const nextLvl = act === "promote" ? Math.max(1, curLvl - 1) : Math.min(3, curLvl + 1);
          if (nextLvl === curLvl) return;
          this._pushUndo(act === "promote" ? "升级章节标题" : "降级章节标题");
          hBlk.level = nextLvl;
          if (this.config?.page?.autoHeadingNumber) this._recomputeAutoHeadingNumbers(false);
          this.renderStage();
          this._renderOutline();
          return;
        }
        if (act === "delsec") {
          const [sIdx, eIdx] = this._getOutlineSectionBounds(blks, idx);
          const secCount = Math.max(1, eIdx - sIdx);
          openQuickFormModal({
            title: "删除整章内容",
            okText: "确认删除",
            danger: true,
            fields: [
              {
                name: "_info",
                label: "操作确认",
                type: "static",
                value: `将删除章节「${String(hBlk.text || "无标题").slice(0, 28)}」及其下属共 ${secCount} 个内容块，可在撤销历史中恢复。`,
              },
            ],
            onConfirm: () => {
              this._pushUndo(`删除整章：${String(hBlk.text || "无标题").slice(0, 14)}`);
              blks.splice(sIdx, secCount);
              this.collapsedHeadingIds?.delete(bid);
              if (this.config?.page?.autoHeadingNumber) this._recomputeAutoHeadingNumbers(false);
              this.selectedBlockId = blks[Math.max(0, sIdx - 1)]?.id || blks[0]?.id || null;
              this.renderStage();
              this._renderOutline();
              this.renderProps();
              showToast(`已删除整章（共 ${secCount} 块）`, "ok");
            },
          });
          return;
        }
        return;
      }
      const btn = e.target.closest("[data-out-id]");
      if (!btn) return;
      const bid = btn.dataset.outId;
      // 若目标子标题正被上级标题折叠隐藏，先自动展开遮蔽它的上级标题
      const blks = this.config.blocks || [];
      const tIdx = blks.findIndex((b) => b.id === bid);
      if (tIdx >= 0 && this.collapsedHeadingIds?.size) {
        let unfoldedAny = false;
        for (let i = 0; i < tIdx; i++) {
          if (blks[i]?.type === "heading" && this.collapsedHeadingIds.has(blks[i].id)) {
            const [, endIdx] = this._getOutlineSectionBounds(blks, i);
            if (tIdx < endIdx) {
              this.collapsedHeadingIds.delete(blks[i].id);
              unfoldedAny = true;
            }
          }
        }
        if (unfoldedAny) this.renderStage();
      }
      const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
      if (!el) return;
      this.selectedBlockId = bid;
      this._placeCaretInFlowNode(el, false);
      this._updateCurrentPageFromEl(el);
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      this.syncToolbarUI();
      this.renderProps();
      this._renderOutline();
    };
    let dragSrcId = "";
    box.querySelectorAll("[data-out-id]").forEach((btn) => {
      btn.addEventListener("dragstart", (ev) => {
        dragSrcId = btn.dataset.outId;
        btn.classList.add("is-dragging");
        ev.dataTransfer.effectAllowed = "move";
      });
      btn.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        const r = btn.getBoundingClientRect();
        const after = ev.clientY > r.top + r.height / 2;
        btn.classList.toggle("drag-over-top", !after);
        btn.classList.toggle("drag-over-bottom", after);
        btn.dataset.dropAfter = after ? "1" : "0";
      });
      btn.addEventListener("dragleave", () => {
        btn.classList.remove("drag-over-top", "drag-over-bottom", "is-drag-over");
      });
      btn.addEventListener("dragend", () => {
        dragSrcId = "";
        box.querySelectorAll("[data-out-id]").forEach((n) => n.classList.remove("is-dragging", "drag-over-top", "drag-over-bottom", "is-drag-over"));
      });
      btn.addEventListener("drop", (ev) => {
        ev.preventDefault();
        const dropAfter = btn.dataset.dropAfter === "1";
        btn.classList.remove("drag-over-top", "drag-over-bottom", "is-drag-over");
        const dstId = btn.dataset.outId;
        if (!dragSrcId || !dstId || dragSrcId === dstId) return;
        const blks = this.config.blocks || [];
        const srcIdx = blks.findIndex((b) => b.id === dragSrcId);
        if (srcIdx < 0) return;
        const [, endIdx] = this._getOutlineSectionBounds(blks, srcIdx);
        const dstIdx0 = blks.findIndex((b) => b.id === dstId);
        if (dstIdx0 >= srcIdx && dstIdx0 < endIdx) return;
        const movedTitle = String(blks[srcIdx]?.text || "章节").slice(0, 14);
        this._pushUndo(`重排章节：${movedTitle}`);
        const moved = blks.splice(srcIdx, endIdx - srcIdx);
        const dstIdx = blks.findIndex((b) => b.id === dstId);
        if (dstIdx >= 0) {
          const insertAt = dropAfter ? this._getOutlineSectionBounds(blks, dstIdx)[1] : dstIdx;
          blks.splice(insertAt, 0, ...moved);
        } else {
          blks.push(...moved);
        }
        if (this.config?.page?.autoHeadingNumber) this._recomputeAutoHeadingNumbers(false);
        this.renderStage();
        this._renderOutline();
        showToast("已整章调整顺序", "ok");
      });
    });
    this._renderCommentsPanel();
    if (document.getElementById("docSecPages")?.open) this._renderPageThumbnails();
  }

  /** 借鉴 Word 导航窗格「页面缩略图 (Pages)」：按当前总页数渲染迷你页卡与首行标题摘要，点击平滑翻页 */
  _renderPageThumbnails() {
    const box = document.getElementById("docPageThumbsList");
    if (!box || !this.config) return;
    const total = Math.max(1, Number(this._totalPages || 1));
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
    const geom = this._getLayoutGeometry(this.config.page);
    const stride = geom?.stride || (this._resolvePageMetrics(this.config.page).minHPx + 20);
    const surface = this._getSurface();
    const blks = this.config.blocks || [];

    // 归类每页的标题/正文摘要
    const pageSnippets = Array.from({ length: total }, () => []);
    blks.forEach((b) => {
      if (!b || !TEXT_FLOW_TYPES.has(b.type)) return;
      const txt = String(b.text || "").trim();
      if (!txt) return;
      const el = surface?.querySelector(`[data-blk-id="${CSS.escape(b.id)}"]`);
      const pIdx = el ? Math.max(0, Math.min(total - 1, Math.floor((el.offsetTop || 0) / stride))) : 0;
      if (pageSnippets[pIdx].length < 3) {
        pageSnippets[pIdx].push({ isH: b.type === "heading", txt: txt.slice(0, 18) });
      }
    });

    box.innerHTML = Array.from({ length: total }, (_, idx) => {
      const pgNo = startNo + idx;
      const active = pgNo === this._currentPageNum ? "is-active" : "";
      const snips = pageSnippets[idx];
      const bodyHtml = snips.length
        ? snips.map((s) => `<div class="doc-pth-line ${s.isH ? "is-h" : ""}">${esc(s.txt)}</div>`).join("")
        : `<div class="doc-pth-line is-empty">空白页</div>`;
      return `<button type="button" class="doc-pth-card ${active}" data-pth-idx="${idx}" title="点击跳转至第 ${pgNo} 页">
        <div class="doc-pth-mini">${bodyHtml}</div>
        <span class="doc-pth-no mono">P${pgNo}</span>
      </button>`;
    }).join("");

    box.onclick = (e) => {
      const card = e.target.closest("[data-pth-idx]");
      if (!card) return;
      const idx = Number(card.dataset.pthIdx);
      const stage = document.getElementById("docStageViewport");
      if (stage) {
        stage.scrollTo({ top: Math.max(0, idx * stride * (this.zoom || 1)), behavior: "smooth" });
      }
      this._currentPageNum = startNo + idx;
      this._updateStatusBar?.();
      box.querySelectorAll(".doc-pth-card").forEach((c) => c.classList.toggle("is-active", Number(c.dataset.pthIdx) === idx));
    };
  }

  /**
   * 借鉴 Word `F9`「更新全文域 (Update All Fields)」：一次性刷新自动标题编号、全部 TOC 目录与页码、及表内静态公式
   */
  updateAllDocumentFields() {
    if (!this.config) return { tocUpdated: 0, headingsUpdated: 0, tablesRecalced: 0 };
    const blks = this.config.blocks || [];
    let headingsUpdated = 0;
    let tocUpdated = 0;
    let tablesRecalced = 0;

    if (this.config.page?.autoHeadingNumber) {
      this._recomputeAutoHeadingNumbers(false);
      headingsUpdated = blks.filter((b) => b.type === "heading").length;
    }

    const surface = this._getSurface();
    const geom = this._getLayoutGeometry(this.config.page);
    const stride = geom?.stride || 1000;
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));

    blks.forEach((b) => {
      if (b?.type === "toc_preview") {
        const maxL = Number(b.maxLevel || 3);
        const hs = blks.filter((x) => x.type === "heading" && x.text && Number(x.level || 1) <= maxL);
        const pageMap = {};
        hs.forEach((h) => {
          const el = surface?.querySelector(`[data-blk-id="${CSS.escape(h.id)}"]`);
          pageMap[h.id] = el ? startNo + Math.floor((el.offsetTop || 0) / stride) : startNo;
        });
        b.items = hs.map((h) => ({ id: h.id, text: h.text, level: Number(h.level || 1), page: pageMap[h.id] }));
        b._pageMap = pageMap;
        tocUpdated++;
      } else if (b?.type === "table" && b.staticGrid?.cells) {
        if (Object.values(b.staticGrid.cells).some((c) => c?.formula)) {
          this._recalcStaticTableFormulas?.(b);
          tablesRecalced++;
        }
      }
    });

    this.renderStage?.();
    this._renderOutline?.();
    this._updateStatusBar?.();
    showToast(`已更新全文域：目录 ${tocUpdated} 处 · 标题编号 ${headingsUpdated} 项 · 表格公式 ${tablesRecalced} 表`, "ok");
    return { tocUpdated, headingsUpdated, tablesRecalced };
  }

  /** 渲染左侧「审阅批注」集中总览面板（汇总全篇批注、点击跳转定位、支持直接删除） */
  _renderCommentsPanel() {
    const box = document.getElementById("docCommentsList");
    if (!box || !this.config) return;
    const all = [];
    (this.config.blocks || []).forEach((b) => {
      (Array.isArray(b.comments) ? b.comments : []).forEach((c, ci) => {
        all.push({ bid: b.id, bType: b.type, snippet: String(b.text || b.title || b.type).slice(0, 26), c, ci });
      });
    });
    if (!all.length) {
      box.innerHTML = `<div class="empty-tip" style="padding:16px 8px;">暂无审阅批注</div>`;
      return;
    }
    box.innerHTML = all
      .map((it) => `<div class="doc-cmt-card" data-jump-bid="${esc(it.bid)}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;margin-bottom:3px;">
          <span style="font-size:10.5px;color:var(--accent);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.snippet || it.bType)}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-panel-del-cmt="${esc(it.bid)}:${it.ci}" style="color:var(--danger);padding:0 4px;" title="删除批注">✕</button>
        </div>
        <div style="font-size:12px;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;">${esc(it.c.text || "")}</div>
        <div style="font-size:10px;color:var(--text-tertiary);margin-top:3px;">${esc(it.c.author || "审阅人")} · ${esc(it.c.time || "")}</div>
      </div>`)
      .join("");
    box.querySelectorAll("[data-jump-bid]").forEach((card) => {
      card.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-panel-del-cmt]")) return;
        const bid = card.dataset.jumpBid;
        const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
        if (el) {
          this.selectedBlockId = bid;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          this.renderProps();
        }
      });
    });
    box.querySelectorAll("[data-panel-del-cmt]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const [bid, ciStr] = btn.dataset.panelDelCmt.split(":");
        const blk = (this.config.blocks || []).find((b) => b.id === bid);
        if (!blk || !Array.isArray(blk.comments)) return;
        this._pushUndo();
        blk.comments.splice(Number(ciStr), 1);
        this.renderStage();
        this._renderCommentsPanel();
      });
    });
  }

  /** 通过后端安全接口将 Word/WPS 粘贴带来的系统临时目录 file:/// 图片还原为 Base64 DataURL */
  async _resolvePastedLocalClipImages(pendingBlocks) {
    if (!Array.isArray(pendingBlocks) || !pendingBlocks.length || !this.config) return;
    const paths = [...new Set(pendingBlocks.map((b) => b._pendingLocalSrc).filter(Boolean))];
    if (!paths.length) return;
    try {
      const resp = await fetch("/api/documents/resolve-clip-images", {
        method: "POST",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ paths }),
      });
      if (!resp.ok) return;
      const data = await resp.json().catch(() => ({}));
      const imgMap = data.images || {};
      let okCnt = 0;
      let failCnt = 0;
      const toRemove = new Set();
      (this.config.blocks || []).forEach((blk) => {
        if (!blk._pendingLocalSrc) return;
        const dataUrl = imgMap[blk._pendingLocalSrc];
        if (dataUrl) {
          blk.style = { ...(blk.style || {}), url: dataUrl };
          delete blk._pendingLocalSrc;
          okCnt++;
        } else {
          blk.title = "本地图片未能读取（可用「导入 Word」完整还原）";
          delete blk._pendingLocalSrc;
          failCnt++;
          if (!(blk.style && blk.style.url)) toRemove.add(blk.id);
        }
      });
      // 如果后端完全未读到任何本地图（如远程跨机访问），不留空白破图，温和提示用户
      if (toRemove.size && okCnt === 0) {
        this.config.blocks = (this.config.blocks || []).filter((b) => !toRemove.has(b.id));
      }
      this.renderStage();
      this.renderProps();
      if (okCnt > 0) {
        showToast(`已自动还原 ${okCnt} 张 Word/WPS 内嵌图片${failCnt ? `（${failCnt} 张无法读取）` : ""}`, "ok");
      } else if (failCnt > 0) {
        showToast(`有 ${failCnt} 张 Word 本地临时图片无法直接读取，建议使用「导入 Word/WPS」完整还原`, "info");
      }
    } catch {
      /* ignore */
    }
  }

  /** Word 风格有序编号格式化：1级 1. / 2级 a. / 3级 i. 循环 */
  _formatWordOlLabel(level, count) {
    const n = Math.max(1, Number(count || 1));
    const mod = ((level % 3) + 3) % 3;
    if (mod === 0) return `${n}.`;
    if (mod === 1) {
      let v = n;
      let s = "";
      while (v > 0) {
        v -= 1;
        s = String.fromCharCode(97 + (v % 26)) + s;
        v = Math.floor(v / 26);
      }
      return `${s}.`;
    }
    const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
    const syms = ["m", "cm", "d", "cd", "c", "xc", "l", "xl", "x", "ix", "v", "iv", "i"];
    let rem = n;
    let rom = "";
    for (let i = 0; i < vals.length; i++) {
      while (rem >= vals[i]) {
        rom += syms[i];
        rem -= vals[i];
      }
    }
    return `${rom || "i"}.`;
  }

  /** Word 风格无序项目符号：1级 • / 2级 ◦ / 3级 ▪ 循环 */
  _formatWordUlMark(level) {
    const marks = ["•", "◦", "▪"];
    return marks[((level % 3) + 3) % 3];
  }

  /** 原地刷新当前编辑面上所有有序列表 (1. / a. / i.)、无序符号 (• / ◦ / ▪) 与多级编号 (1.1.) 的精确序号 */
  _refreshMultilevelNumbers(surface) {
    if (!surface || !this.config) return;
    const mlCounters = [0, 0, 0, 0, 0, 0];
    const olCounters = [0, 0, 0, 0, 0, 0];
    const blkMap = new Map((this.config.blocks || []).map((b) => [b.id, b]));
    [...surface.children].forEach((el) => {
      const blk = blkMap.get(el.dataset?.blkId);
      if (!blk) return;
      if (blk.listType === "ol") {
        const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        if (lvl === 0) {
          if (Number(blk.olStart || 0) > 0) olCounters[0] = Number(blk.olStart) - 1;
          else if (blk.olReset) olCounters[0] = 0;
        }
        olCounters[lvl] += 1;
        for (let k = lvl + 1; k < 6; k++) olCounters[k] = 0;
        el.dataset.olNum = this._formatWordOlLabel(lvl, olCounters[lvl]);
        delete el.dataset.mlNum;
        delete el.dataset.ulMark;
      } else if (blk.listType === "ul") {
        const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        el.dataset.ulMark = this._formatWordUlMark(lvl);
        delete el.dataset.olNum;
        delete el.dataset.mlNum;
        olCounters.fill(0);
      } else if (blk.listType === "ml") {
        const li = Math.max(0, Math.min(5, Number(blk.indent || 0)));
        mlCounters[li] += 1;
        for (let k = li + 1; k < 6; k++) mlCounters[k] = 0;
        el.dataset.mlNum = mlCounters.slice(0, li + 1).map((n) => Math.max(1, n)).join(".") + ".";
        delete el.dataset.olNum;
        delete el.dataset.ulMark;
        olCounters.fill(0);
      } else if (blk.type === "chart" && blk.chartType === "image") {
        // 列表项之间插入的说明截图不打断有序列表编号（与 Word 行为一致）
        return;
      } else {
        delete el.dataset.olNum;
        delete el.dataset.mlNum;
        delete el.dataset.ulMark;
        el.style.removeProperty("--list-fs");
        el.style.removeProperty("--list-fw");
        el.style.removeProperty("--list-col");
        olCounters.fill(0);
        if (blk.type === "heading") {
          mlCounters.fill(0);
        }
        return;
      }
      // 同步自动编号与行内原文本样式（防止大号/加粗/彩色字包裹在 <span>/<b> 内导致 ::before 编号变小或变灰）
      this._syncListMarkerStyle(el);
    });
  }

  /** 将列表段首有效文本的字号/字重/颜色同步到 --list-fs/--list-fw/--list-col，使自动编号与原文本一致 */
  _syncListMarkerStyle(el) {
    if (!el || !el.isConnected) return;
    let sampleEl = null;
    try {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        if ((node.nodeValue || "").replace(/\u00A0/g, " ").trim()) {
          sampleEl = node.parentElement;
          break;
        }
      }
    } catch { /* ignore */ }
    if (!sampleEl || sampleEl === el) {
      el.style.removeProperty("--list-fs");
      el.style.removeProperty("--list-fw");
      el.style.removeProperty("--list-col");
      return;
    }
    const cs = window.getComputedStyle(sampleEl);
    if (cs.fontSize) el.style.setProperty("--list-fs", cs.fontSize);
    if (cs.fontWeight) el.style.setProperty("--list-fw", cs.fontWeight);
    if (cs.color) el.style.setProperty("--list-col", cs.color);
  }

  _parseCssColorRgb(col) {
    const s = String(col || "").trim();
    if (!s || s === "transparent" || s === "none") return null;
    const h3 = /^#([0-9a-f]{3})$/i.exec(s);
    if (h3) return [parseInt(h3[1][0] + h3[1][0], 16), parseInt(h3[1][1] + h3[1][1], 16), parseInt(h3[1][2] + h3[1][2], 16)];
    const h6 = /^#([0-9a-f]{6})/i.exec(s);
    if (h6) return [parseInt(h6[1].slice(0, 2), 16), parseInt(h6[1].slice(2, 4), 16), parseInt(h6[1].slice(4, 6), 16)];
    const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return null;
  }

  _colorLuminance(rgb) {
    return rgb ? (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 : 0.5;
  }

  _isDarkDocPaper() {
    if (this.paperLightMode) return false;
    return document.documentElement.getAttribute("data-color-scheme") === "dark";
  }

  _resolveContrastFg(bgCss, explicitFg = "") {
    const bgRgb = this._parseCssColorRgb(bgCss);
    const bgLum = bgRgb ? this._colorLuminance(bgRgb) : (this._isDarkDocPaper() ? 0.14 : 0.98);
    const isLight = bgLum > 0.56;
    if (bgRgb && !explicitFg) return isLight ? "#0F172A" : "#F8FAFC";
    if (explicitFg) {
      const fgRgb = this._parseCssColorRgb(explicitFg);
      if (fgRgb && Math.abs(this._colorLuminance(fgRgb) - bgLum) < 0.28) {
        return isLight ? "#0F172A" : "#F8FAFC";
      }
      return explicitFg;
    }
    return "";
  }

  /** 将文档动态变量/聚合表达式转为高可读原子语义胶囊（序列化时通过 data-raw-expr 100% 无损还原） */
  _formatDocExprChip(rawExpr, onLight) {
    const raw = String(rawExpr || "").trim();
    if (!raw) return "";
    let icon = "≡";
    let label = raw;
    let extraCls = "";

    const sysMap = { "#{_today}": ["📅", "今日"], "#{_now}": ["🕒", "当前时间"], "#{_year}": ["📅", "年份"], "#{_month}": ["📅", "月份"] };
    if (sysMap[raw]) {
      [icon, label] = sysMap[raw];
      extraCls = "is-sys";
    } else if (/^=RMBUPPER\(/i.test(raw)) {
      icon = "¥";
      extraCls = "is-rmb";
      const innerM = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(?:sum|avg|first|max|min)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}/.exec(raw);
      if (innerM) {
        const dsObj = (this.datasets || []).find((d) => d.code === innerM[1]);
        const fLbl = dsObj?.field_meta?.[innerM[2]]?.label || innerM[2];
        label = `${fLbl}大写`;
      } else {
        label = "人民币大写";
      }
    } else {
      const aggM = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(sum|avg|max|min|count|first|group)\(\s*([a-zA-Z0-9_]*)\s*\)\s*\}$/.exec(raw);
      const fldM = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\}$/.exec(raw);
      if (aggM) {
        const [, dsCode, fn, fld] = aggM;
        const dsObj = (this.datasets || []).find((d) => d.code === dsCode);
        const fLbl = fld ? (dsObj?.field_meta?.[fld]?.label || fld) : (dsObj?.name || dsCode);
        const fnMap = { sum: "Σ", avg: "μ", max: "↑", min: "↓", count: "#", first: "①", group: "⊞" };
        icon = fnMap[fn] || "Σ";
        label = fn === "count" ? `${fLbl}条数` : fLbl;
      } else if (fldM) {
        const [, dsCode, fld] = fldM;
        const dsObj = (this.datasets || []).find((d) => d.code === dsCode);
        label = dsObj?.field_meta?.[fld]?.label || fld;
        icon = "≡";
      } else {
        return esc(raw);
      }
    }
    const modeCls = onLight ? "on-light" : "on-dark";
    return `<span class="doc-expr-chip ${modeCls} ${extraCls}" contenteditable="false" data-raw-expr="${esc(raw)}" title="${esc(raw)}（双击可编辑原表达式）"><span>${icon}</span><span>${esc(label)}</span></span>`;
  }

  /** 在不破坏 HTML 标签结构的前提下，将文本片段中的 #{...} 与 =RMBUPPER(#{...}) 替换为语义胶囊 */
  _decorateExprHtmlForSemantic(htmlStr, onLight) {
    const src = String(htmlStr || "");
    if (!src.includes("#{")) return src;
    const exprRe = /=RMBUPPER\(#\{[^}]+\}\)|#\{[^}]+\}/gi;
    return src
      .split(/(<[^>]+>)/g)
      .map((part) => (part.startsWith("<") ? part : part.replace(exprRe, (m) => this._formatDocExprChip(m, onLight))))
      .join("");
  }

  _textBlockStyleCss(blk) {
    const css = [];
    const defaultSz = blk.type === "heading" ? (blk.level === 1 ? 22 : blk.level === 2 ? 16 : blk.level === 3 ? 14 : 13) : 13.5;
    css.push(`font-size:${blk.fontSize || defaultSz}px`);
    const alRaw = blk.align || "left";
    css.push(`text-align:${alRaw === "distribute" ? "justify" : alRaw}`);
    if (alRaw === "distribute") css.push("text-align-last:justify");
    if (blk.lineHeightMode === "exact" && Number(blk.lineHeightPt || 0) > 0) {
      css.push(`line-height:${Number(blk.lineHeightPt)}pt`);
    } else {
      css.push(`line-height:${blk.lineHeight || 1.65}`);
    }
    const indentLvl = Math.max(0, Math.min(6, Number(blk.indent || 0)));
    if (blk.listType) {
      const listLvl = Math.min(5, indentLvl);
      const listIndentPx = listLvl * 24;
      css.push(`--list-indent:${listIndentPx}px`);
      const basePad = blk.listType === "ml" ? (36 + Math.max(0, listLvl - 1) * 10) : (blk.listType === "ol" ? 26 : 22);
      css.push(`padding-left:${listIndentPx + basePad}px`);
    } else if (indentLvl > 0) {
      const basePad = blk.type === "callout" ? 12 : 0;
      css.push(`padding-left:${indentLvl * 24 + basePad}px`);
    }
    if (Number(blk.indentRight || 0) > 0) {
      css.push(`padding-right:${Math.round(Number(blk.indentRight) * 14)}px`);
    }
    if (Number(blk.firstLineIndent || 0) > 0) {
      css.push(`text-indent:${Number(blk.firstLineIndent)}em`);
    } else if (Number(blk.hangingIndent || 0) > 0) {
      const hEm = Number(blk.hangingIndent);
      css.push(`padding-left:${Math.round((Number(blk.indent || 0) * 24) + hEm * 13.5)}px`);
      css.push(`text-indent:-${hEm}em`);
    }
    if (Number(blk.letterSpacing || 0) !== 0) {
      css.push(`letter-spacing:${Number(blk.letterSpacing)}px`);
    }
    if (blk.spaceBefore != null && blk.spaceBefore !== "") {
      css.push(`margin-top:${Number(blk.spaceBefore)}px`);
    }
    if (blk.spaceAfter != null && blk.spaceAfter !== "") {
      css.push(`margin-bottom:${Number(blk.spaceAfter)}px`);
    }
    if (blk.fontFamily) css.push(`font-family:${blk.fontFamily}`);
    if (blk.type === "heading" || blk.bold) css.push("font-weight:700");
    if (blk.italic) css.push("font-style:italic");
    const decos = [];
    if (blk.underline || (blk.underlineStyle && blk.underlineStyle !== "none")) decos.push("underline");
    if (blk.strike || blk.doubleStrike) decos.push("line-through");
    if (decos.length) {
      css.push(`text-decoration:${decos.join(" ")}`);
      if (blk.doubleStrike && !blk.underlineStyle) css.push("text-decoration-style:double");
      else if (blk.underlineStyle && ["double", "wavy", "dotted", "dashed"].includes(blk.underlineStyle)) {
        css.push(`text-decoration-style:${blk.underlineStyle}`);
      }
    }
    if (blk.textTransform === "small-caps") css.push("font-variant:small-caps");
    else if (blk.textTransform) css.push(`text-transform:${blk.textTransform}`);
    if (blk.textShadow) css.push("text-shadow:1px 1px 2px rgba(15,23,42,0.32)");
    const bgUse = blk.paraBg || blk.bg;
    const effColor = this._resolveContrastFg(bgUse, blk.color || "");
    if (effColor) css.push(`color:${effColor}`);
    if (bgUse) css.push(`background:${bgUse};padding:3px 7px;border-radius:3px`);
    const pbdr = blk.paraBorder || "";
    const pbcol = blk.paraBorderColor || "#94A3B8";
    if (pbdr === "box") css.push(`border:1px solid ${pbcol} !important;padding:5px 9px;border-radius:3px`);
    else if (pbdr === "bottom") css.push(`border-bottom:1.5px solid ${pbcol} !important;padding-bottom:4px`);
    else if (pbdr === "left") css.push(`border-left:3px solid ${pbcol} !important;padding-left:10px`);
    else if (pbdr === "top_bottom") css.push(`border-top:1px solid ${pbcol} !important;border-bottom:1px solid ${pbcol} !important;padding:4px 0`);
    if (blk.pageBreakBefore) css.push("border-top:1.5px dashed var(--accent) !important;padding-top:6px");
    return css.join(";");
  }

  /** 将文档内任意对象（嵌入/环绕/上下/浮动）的宽高与坐标严格约束在当前页面版心边框内，绝不溢出纸张边界或落入页间灰缝 */
  _clampDocBlockBounds(blk, override = null) {
    const geo = this._getLayoutGeometry(this.config?.page);
    const contentW = Math.max(120, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
    const bodyH = Math.max(120, Math.floor(geo.bodyH));
    const stride = Math.max(bodyH, Math.floor(geo.stride));
    const totalPages = Math.max(1, this._totalPages || 1);
    const mode = (override?.layoutMode ?? blk?.layoutMode) || "inline";
    const isFloat = mode === "float_front" || mode === "float_back";

    const rawW = override?.w !== undefined ? Number(override.w) : Number(blk?.w || 0);
    const rawH = override?.h !== undefined ? Number(override.h) : Number(blk?.height || 0);
    const w = rawW > 0 ? Math.max(40, Math.min(contentW, Math.round(rawW))) : 0;
    const effW = w || Math.min(contentW, isFloat ? 420 : contentW);
    const h = rawH > 0 ? Math.max(24, Math.min(bodyH, Math.round(rawH))) : 0;
    const effH = Math.min(bodyH, h || 160);

    if (!isFloat) {
      return { x: 0, y: 0, w, h, contentW, bodyH, stride, totalPages };
    }

    const rawX = Number(override?.x !== undefined ? override.x : (blk?.x ?? 36));
    const x = Math.max(0, Math.min(Math.max(0, contentW - effW), Math.round(rawX)));

    // 允许浮动对象在纸张顶/底页眉页脚分隔线内充分利用全部白纸空间（消除顶部约 20px 人为死区），同时仍严守白纸边框不溢出
    const pgCfg = this.config?.page || {};
    const showHdr = Boolean(pgCfg.showHeader || this.hfEditMode);
    const showFtr = Boolean(pgCfg.showFooter || this.hfEditMode);
    const hdrFloor = showHdr ? (geo.m.hdrTopGapPx + 24) : 4;
    const ftrCeil = showFtr ? (geo.m.ftrBottomGapPx + 24) : 4;
    const topSlack = Math.max(0, Math.floor(geo.padTop - hdrFloor));
    const botSlack = Math.max(0, Math.floor(geo.padBottom - ftrCeil));
    const minLocalY = -topSlack;
    const usableH = bodyH + topSlack + botSlack;
    const maxLocalY = Math.max(minLocalY, bodyH + botSlack - Math.min(usableH, effH));

    const rawY = Math.round(Number(override?.y !== undefined ? override.y : (blk?.y ?? 80)));
    const maxPageIdx = Math.max(0, totalPages - 1);
    let pIdx = rawY < minLocalY ? 0 : Math.min(maxPageIdx, Math.max(0, Math.floor((rawY + topSlack) / stride)));
    let localY = rawY - pIdx * stride;
    if (localY < minLocalY) {
      localY = minLocalY;
    } else if (localY > maxLocalY) {
      const gapH = Math.max(0, stride - bodyH);
      if (pIdx < maxPageIdx && localY > bodyH + gapH * 0.45) {
        pIdx += 1;
        localY = minLocalY;
      } else {
        localY = maxLocalY;
      }
    }
    const y = pIdx * stride + Math.max(minLocalY, Math.min(maxLocalY, Math.round(localY)));
    return { x, y, w: effW, h, contentW, bodyH, stride, totalPages, pageIdx: pIdx };
  }

  /** 计算文档中 report / chart 块的类 Word 外层样式与类名 */
  _computeWordBlockBox(blk) {
    const mode = blk.layoutMode || "inline";
    const align = blk.align || "left";
    const b = this._clampDocBlockBounds(blk);
    const wPx = b.w;
    let cls = "doc-block-card widget-inline-resizable";
    let style = "";

    if (mode === "float_front") {
      cls += " is-float-front";
      style = `left:${b.x}px;top:${b.y}px;width:${wPx}px;max-width:100%;padding:0;`;
    } else if (mode === "float_back") {
      cls += " is-float-back";
      style = `left:${b.x}px;top:${b.y}px;width:${wPx}px;max-width:100%;padding:0;`;
    } else if (mode === "wrap_left") {
      cls += " is-wrap-left";
      style = `width:${Math.min(b.contentW, wPx || 340)}px;max-width:100%;padding:0;`;
    } else if (mode === "wrap_right") {
      cls += " is-wrap-right";
      style = `width:${Math.min(b.contentW, wPx || 340)}px;max-width:100%;padding:0;`;
    } else if (mode === "top_bottom") {
      cls += " is-top-bottom";
      if (align === "center") cls += " align-center";
      else if (align === "right") cls += " align-right";
      if (wPx > 0) style = `width:${wPx}px;max-width:100%;`;
    } else {
      if (align === "center") cls += " align-center";
      else if (align === "right") cls += " align-right";
      if (wPx > 0) style = `width:${wPx}px;max-width:100%;`;
    }
    return { cls, style, mode };
  }

  /** 生成类 Word 布局选项按钮 + 3×2 图示环绕弹出浮窗（支持中/英/俄三语） */
  _renderWordLayoutMenu(blk, idx) {
    const mode = blk.layoutMode || "inline";
    const align = blk.align || "left";
    const curOpt = WORD_LAYOUT_OPTIONS.find((o) => o.mode === mode) || WORD_LAYOUT_OPTIONS[0];
    const gridHtml = WORD_LAYOUT_OPTIONS.map(
      (o) => `<button type="button" class="word-layout-opt ${mode === o.mode ? "active" : ""}" data-doc-wlayer="${o.mode}" data-idx="${idx}">${o.svg}<span>${esc(t("doc.wrap." + o.mode))}</span></button>`
    ).join("");
    const alignHtml = ["left", "center", "right"]
      .map((al) => `<button type="button" class="widget-layer-pill ${align === al ? "active" : ""}" data-doc-walign="${al}" data-idx="${idx}">${esc(t("doc.align." + al))}</button>`)
      .join("");
    return `<span class="word-layout-anchor">
      <button type="button" class="word-layout-trigger" data-wpop-toggle="${idx}" title="${esc(t("doc.wrap.title"))}">⊞ ${esc(t("doc.wrap." + curOpt.mode))} ▾</button>
      <div class="word-layout-popover" data-wpop-box="${idx}">
        <div class="word-layout-sec-title">${esc(t("doc.wrap.title"))}</div>
        <div class="word-layout-grid">${gridHtml}</div>
        <div class="word-layout-align-row">${alignHtml}</div>
      </div>
    </span>`;
  }

  renderStage() {
    const stage = document.getElementById("docStageViewport");
    if (!stage) return;
    if (!this.config) { stage.innerHTML = `<div class="empty-tip">—</div>`; return; }

    const pg = this.config.page;
    const isLand = pg.orientation === "landscape";
    const allHeadings = (this.config.blocks || []).filter((b) => b.type === "heading" && b.text).map((b) => b.text);
    const hasBackWidget = (this.config.blocks || []).some(
      (b) => ["chart", "report", "textbox", "shape", "table"].includes(b.type) && b.layoutMode === "float_back"
    );

    const mlCounters = [0, 0, 0, 0, 0, 0];
    const olCounters = [0, 0, 0, 0, 0, 0];
    let figCounter = 0;
    let tblCounter = 0;
    const foldState = this._getCollapsedHiddenBlockIds();

    const blocksHtml = this.config.blocks
      .map((blk, idx) => {
        const isFoldHidden = foldState.hiddenIds.has(blk.id);
        // 1. 文本流段落（标题 / 正文 / 摘要框）：直接平铺在整页连续 Word 富文本表面内，零段落卡片边框，原生跨段选择与操作
        if (TEXT_FLOW_TYPES.has(blk.type)) {
          let tag = "p";
          let flowCls = "doc-flow-node";
          let foldAttrs = "";
          if (blk.type === "heading") {
            const lvl = Math.max(1, Math.min(4, Number(blk.level) || 2));
            tag = `h${lvl}`;
            flowCls += ` is-h${lvl}`;
            if (foldState.collapsibleIds.has(blk.id)) {
              const isFolded = this.collapsedHeadingIds?.has(blk.id);
              const fCnt = foldState.hiddenCounts.get(blk.id) || 0;
              foldAttrs = ` data-has-fold="1"${isFolded ? ` data-folded="1" data-fold-cnt="${fCnt}"` : ""}`;
            }
          } else if (blk.type === "callout") {
            tag = "blockquote";
            flowCls += " is-callout";
          } else if (blk.dropCap) {
            flowCls += " is-drop-cap";
          }
          if (isFoldHidden) flowCls += " is-folded-by-heading";
          const listAttr = blk.listType ? ` data-list="${esc(blk.listType)}"` : "";
          let mlAttr = "";
          let olAttr = "";
          let ulAttr = "";
          if (blk.listType === "ol") {
            const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
            if (lvl === 0) {
              if (Number(blk.olStart || 0) > 0) olCounters[0] = Number(blk.olStart) - 1;
              else if (blk.olReset) olCounters[0] = 0;
            }
            olCounters[lvl] += 1;
            for (let k = lvl + 1; k < 6; k++) olCounters[k] = 0;
            olAttr = ` data-ol-num="${esc(this._formatWordOlLabel(lvl, olCounters[lvl]))}"`;
          } else if (blk.listType === "ul") {
            const lvl = Math.max(0, Math.min(5, Number(blk.indent || 0)));
            ulAttr = ` data-ul-mark="${esc(this._formatWordUlMark(lvl))}"`;
            olCounters.fill(0);
          } else if (blk.listType === "ml") {
            const lvlIdx = Math.max(0, Math.min(5, Number(blk.indent || 0)));
            mlCounters[lvlIdx] += 1;
            for (let k = lvlIdx + 1; k < 6; k++) mlCounters[k] = 0;
            const numTxt = mlCounters.slice(0, lvlIdx + 1).map((n) => Math.max(1, n)).join(".") + ".";
            mlAttr = ` data-ml-num="${numTxt}"`;
            olCounters.fill(0);
          } else {
            olCounters.fill(0);
            if (blk.type === "heading") {
              mlCounters.fill(0);
            }
          }
          const isEmpty = !(blk.text || "").length && !blk.html;
          const emptyAttr = isEmpty ? ' data-empty="1"' : "";
          const cmtCnt = Array.isArray(blk.comments) ? blk.comments.length : 0;
          const cmtAttr = cmtCnt > 0 ? ` data-cmt-cnt="${cmtCnt}" title="含 ${cmtCnt} 条审阅批注（点击审阅窗格查看）"` : "";
          const bmAttr = blk.bookmark ? ` data-bookmark="${esc(blk.bookmark)}"` : "";
          const liveHtml = this.liveDataPreview ? this._liveBlockTextMap?.get(blk.id) : null;
          let contentHtml = liveHtml ? liveHtml : (blk.html ? blk.html : (blk.text ? esc(blk.text).replace(/\n/g, "<br>") : "<br>"));
          if (!this.liveDataPreview && this.docDisplayMode === "semantic" && contentHtml.includes("#{")) {
            const blkBg = blk.paraBg || blk.bg || "";
            const blkBgRgb = this._parseCssColorRgb(blkBg);
            const onLight = blkBgRgb ? (this._colorLuminance(blkBgRgb) > 0.56) : !this._isDarkDocPaper();
            contentHtml = this._decorateExprHtmlForSemantic(contentHtml, onLight);
          }
          return `<${tag} class="${flowCls}" data-flow="1" data-blk-id="${esc(blk.id)}"${foldAttrs}${listAttr}${olAttr}${ulAttr}${mlAttr}${emptyAttr}${cmtAttr}${bmAttr} style="${this._textBlockStyleCss(blk)}">${contentHtml}</${tag}>`;
        }

        // 非文本原子块：除列表项间的内嵌插图保持编号连续外，其余块（表格/分隔线/分页符等）重置有序列表编号
        if (!(blk.type === "chart" && blk.chartType === "image")) {
          olCounters.fill(0);
        }

        // 2. 非文本原子嵌入对象（可视化控件 / 嵌入表单 / 表格 / KPI / 条码 / 封面 / 目录 / 分页符 / 签批栏）
        // 统一去除组件上方操作栏（相关操作全部收拢至右键菜单，画布零遮挡）
        const selCls = blk.id === this.selectedBlockId ? "selected" : "";
        const actions = "";

        let inner = "";
        let wrapExtraCls = "doc-block-card";
        let wrapExtraStyle = "";
        if (blk.type === "cover_banner") {
          const ceAttr = this.locked ? "false" : "true";
          inner = `<div class="doc-cover-banner">
            <div style="font-size:10.5px;color:var(--accent);font-weight:700;letter-spacing:1.4px;">COVER · 封面页</div>
            <div class="doc-editable" contenteditable="${ceAttr}" data-edit-cover="${esc(blk.id)}" data-ck="title" style="font-size:22px;font-weight:700;margin:8px 0 4px;text-align:center;" spellcheck="false">${esc(blk.title || "文档报告封面")}</div>
            <div class="doc-editable" contenteditable="${ceAttr}" data-edit-cover="${esc(blk.id)}" data-ck="subtitle" style="font-size:13px;color:var(--text-secondary);text-align:center;" spellcheck="false">${esc(blk.subtitle || "")}</div>
            <div class="doc-editable mono" contenteditable="${ceAttr}" data-edit-cover="${esc(blk.id)}" data-ck="date" style="font-size:12px;color:var(--text-tertiary);text-align:center;margin-top:4px;" spellcheck="false">${(!this.liveDataPreview && this.docDisplayMode === "semantic") ? this._decorateExprHtmlForSemantic(esc(blk.date || "#{_today}"), !this._isDarkDocPaper()) : esc(blk.date || "#{_today}")}</div>
          </div>`;
        } else if (blk.type === "toc_preview") {
          const isFigureToc = blk.tocKind === "figure" || /图表目录/.test(String(blk.title || "").replace(/\s+/g, ""));
          const maxL = Number(blk.maxLevel || 3);
          const headingBlocks = isFigureToc
            ? []
            : (this.config.blocks || []).filter((b) => b.type === "heading" && b.text && Number(b.level || 1) <= maxL);
          const pageMap = blk._pageMap || {};
          const items = headingBlocks.length
            ? headingBlocks.map((h) => ({ id: h.id, text: h.text, level: Number(h.level || 1), page: pageMap[h.id] || "" }))
            : (blk.items || []).map((t0) => (typeof t0 === "string" ? { id: "", text: t0, level: 1, page: "" } : { id: t0.id || "", text: t0.text || "", level: Number(t0.level || 1), page: t0.page || "" }));
          inner = `<div class="doc-toc-card">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
              <span style="font-weight:700;font-size:12.5px;">${esc(blk.title || "自动目录 TOC")}</span>
              <button type="button" class="btn btn-xs" data-toc-refresh="${esc(blk.id)}" title="重新采集全文标题与真实页码">刷新目录与页码</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--text-secondary);">
              ${items.map((it) => `
                <button type="button" class="btn-ghost" data-toc-jump="${esc(it.id)}" style="display:flex;align-items:center;gap:6px;width:100%;text-align:left;padding:2px 4px;border:none;background:transparent;cursor:${it.id ? "pointer" : "default"};padding-left:${4 + Math.max(0, it.level - 1) * 14}px;border-radius:3px;">
                  <span style="white-space:nowrap;">${esc(it.text)}</span>
                  <span style="flex:1;border-bottom:1px dotted var(--border-subtle);margin:0 4px;"></span>
                  <span class="mono" style="font-size:11px;color:var(--text-tertiary);">${it.page ? `p.${it.page}` : "—"}</span>
                </button>`).join("") || "<div>—</div>"}
            </div>
          </div>`;
        } else if (blk.type === "ai_analysis") {
          const aiTitle = esc(blk.title || "AI 智能分析与决策建议");
          const aiBody = blk.previewText
            ? esc(blk.previewText).replace(/\n/g, "<br/>")
            : `<span style="color:#6366F1;">[AI 插件 · 导出或预览时将结合全文数据按提示词自动生成]</span><br/>提示词：${esc(blk.prompt || "—")}`;
          inner = `
            <div style="background:linear-gradient(135deg,#EEF2FF,#F5F3FF);border:1px solid #C7D2FE;border-left:4px solid #4F46E5;border-radius:6px;padding:10px 12px;color:#1E1B4B;">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
                <strong style="font-size:13px;color:#4338CA;">✦ ${aiTitle}</strong>
                <span class="mono" style="font-size:10px;padding:1px 6px;border-radius:10px;background:#E0E7FF;color:#3730A3;">AI 插件 · ${esc(blk.style || "executive")}</span>
              </div>
              <div style="font-size:12.5px;line-height:1.65;">${aiBody}</div>
            </div>`;
        } else if (blk.type === "kpi") {
          const liveItems = this.liveDataPreview ? this._liveKpiMap?.get(blk.id) : null;
          const onLight = !this._isDarkDocPaper();
          const cells = (blk.items || [])
            .map((it, kIdx) => {
              if (liveItems?.[kIdx]?.value !== undefined) {
                return `<div class="doc-kpi-cell"><div class="doc-kpi-lbl">${esc(it.label)}</div><div class="doc-kpi-val mono">${esc(liveItems[kIdx].value)}</div></div>`;
              }
              const valHtml = this.docDisplayMode === "semantic"
                ? this._formatDocExprChip(it.expr, onLight)
                : esc(it.expr);
              return `<div class="doc-kpi-cell"><div class="doc-kpi-lbl">${esc(it.label)}</div><div class="doc-kpi-val mono" style="font-size:13px;" title="${esc(it.expr)}">${valHtml}</div></div>`;
            })
            .join("");
          inner = `<div class="doc-kpi-row">${cells}</div>`;
        } else if (blk.type === "table") {
          tblCounter++;
          const boxCfg = this._computeWordBlockBox(blk);
          wrapExtraCls = `${boxCfg.cls} is-single-frame-block is-doc-table-block`;
          const indCss =
            (!blk.layoutMode || blk.layoutMode === "inline") && (blk.align || "left") === "left" && Number(blk.indent || 0) > 0
              ? `margin-left:${Math.round(Number(blk.indent))}px;`
              : "";
          wrapExtraStyle = `${boxCfg.style}${indCss}`;
          const tblCapHtml = blk.autoCaption ? `<div class="doc-caption-line" style="margin-bottom:4px;">表 ${tblCounter} · ${esc(blk.title || "表格")}</div>` : "";
          const hCss = Number(blk.height || 0) > 0 ? `height:${Number(blk.height)}px;overflow:auto;` : "overflow-x:auto;";
          if (blk.staticGrid || blk.staticRows) {
            const quickAddOuter =
              `<button type="button" class="doc-stbl-quick-add" data-stbl-qadd="row" data-stbl-qbid="${esc(blk.id)}" contenteditable="false" style="left:-14px;bottom:2px;z-index:12;" title="表尾快捷新增一行">+</button>` +
              `<button type="button" class="doc-stbl-quick-add" data-stbl-qadd="col" data-stbl-qbid="${esc(blk.id)}" contenteditable="false" style="right:-9px;top:-8px;z-index:12;" title="表右快捷新增一列">+</button>`;
            inner = `${tblCapHtml}<div class="doc-chart-placeholder" style="padding:0;overflow:visible;position:relative;">
              ${quickAddOuter}
              <div class="doc-stbl-scroll" style="overflow:visible;">${this._renderStaticTableHtml(blk, !this.locked)}</div>
              <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节表格宽度"></div>
              <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节表格高度"></div>
              <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节表格大小"></div>
            </div>`;
          } else {
            const dsObj = (this.datasets || []).find((d) => d.code === blk.datasetCode);
            const onLight = !this._isDarkDocPaper();
            const cols = blk.columns || [];
            const ths = cols.map((c) => {
              const lbl = (this.docDisplayMode !== "formula" && dsObj?.field_meta?.[c]?.label) || c;
              return `<th title="${esc(lbl)} (${esc(c)})">${esc(lbl)}</th>`;
            }).join("");
            const liveTbl = this.liveDataPreview ? this._liveTableMap?.get(blk.id) : null;
            let tbodyHtml = "";
            if (liveTbl && Array.isArray(liveTbl.rows) && liveTbl.rows.length) {
              tbodyHtml = liveTbl.rows.slice(0, 6).map((row) => `<tr>${row.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("");
            } else if (this.docDisplayMode === "semantic") {
              tbodyHtml = `<tr>${(cols.length ? cols : ["—"]).map((c) => `<td title="${esc(c)}">${c === "—" ? "—" : this._formatDocExprChip(`#{${blk.datasetCode || "ds"}.${c}}`, onLight)}</td>`).join("")}</tr>`;
            } else {
              tbodyHtml = `<tr>${(cols.length ? cols : ["—"]).map((c) => `<td class="mono">#{${esc(c)}}</td>`).join("")}</tr>`;
            }
            inner = `<div class="doc-chart-placeholder" style="padding:0;overflow:visible;">
              <div class="doc-preview-tbl-wrap" style="overflow:visible;"><table class="doc-preview-tbl"><thead><tr>${ths || "<th>—</th>"}</tr></thead><tbody>${tbodyHtml}</tbody></table></div>
              <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节表格宽度"></div>
              <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节表格高度"></div>
              <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节表格大小"></div>
            </div>`;
          }
        } else if (blk.type === "report") {
          const boxCfg = this._computeWordBlockBox(blk);
          wrapExtraCls = `${boxCfg.cls} is-single-frame-block`;
          wrapExtraStyle = boxCfg.style;
          const hCss = Number(blk.height || 0) > 0 ? `height:${Number(blk.height)}px;overflow:auto;` : "overflow-x:auto;";
          inner = `<div class="doc-chart-placeholder" style="padding:0;overflow:visible;">
            <div class="doc-live-report" data-live-report="${idx}" style="padding:6px;${hCss}"><span style="font-size:11px;color:var(--text-tertiary);">正在加载表单实时预览...</span></div>
            <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节宽度"></div>
            <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节高度"></div>
            <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节大小"></div>
          </div>`;
        } else if (blk.type === "chart") {
          const wType = blk.chartType === "donut" ? "pie" : blk.chartType || "bar";
          const isImg = wType === "image";
          const boxCfg = this._computeWordBlockBox(blk);
          wrapExtraCls = `${boxCfg.cls} is-single-frame-block${isImg ? " is-image-block" : ""}`;
          wrapExtraStyle = boxCfg.style;
          const hPx = Number(blk.height || 220);
          const rotDeg = Number(blk.rotate || 0);
          const rotCss = rotDeg ? `transform:rotate(${rotDeg}deg);` : "";
          figCounter++;
          const capHtml = blk.autoCaption ? `<div class="doc-caption-line">图 ${figCounter} · ${esc(blk.title || "")}</div>` : "";
          inner = `<div class="doc-chart-placeholder" style="padding:0;overflow:visible;">
            <div class="doc-live-widget" data-live-widget="${idx}" style="width:100%;height:${hPx}px;position:relative;padding:${isImg ? "0" : "4px"};overflow:hidden;${rotCss}"></div>
            ${capHtml}
            <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节宽度"></div>
            <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节高度"></div>
            <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节控件大小"></div>
          </div>`;
        } else if (blk.type === "textbox") {
          const boxCfg = this._computeWordBlockBox(blk);
          const isFloat = boxCfg.mode === "float_front" || boxCfg.mode === "float_back";
          const isWrap = boxCfg.mode === "wrap_left" || boxCfg.mode === "wrap_right";
          const b = this._clampDocBlockBounds(blk, { w: Number(blk.w || 320), h: Number(blk.height || 84) });
          const wPx = b.w || 320;
          const hPx = b.h || 84;
          wrapExtraCls = `${boxCfg.cls} is-textbox-block`;
          if (isFloat) {
            wrapExtraStyle = `left:${b.x}px;top:${b.y}px;width:${wPx}px;max-width:100%;padding:0;`;
          } else if (isWrap) {
            wrapExtraStyle = `width:${wPx}px;max-width:100%;padding:0;`;
          } else {
            const alignMargin = blk.align === "center" ? "0 auto" : blk.align === "right" ? "0 0 0 auto" : "0";
            wrapExtraStyle = `width:${wPx}px;max-width:100%;margin:${alignMargin};padding:0;`;
          }
          const bdr = `${Number(blk.borderWidth ?? 1.5)}px ${blk.borderStyle || "solid"} ${blk.borderColor || "#2563EB"}`;
          inner = `<div class="doc-textbox-card" style="position:relative;width:100%;min-height:${hPx}px;background:${blk.bg || "#F8FAFC"};border:${bdr};color:${blk.color || "#0F172A"};text-align:${blk.align || "left"};padding:0;">
            <div class="doc-textbox-ed" contenteditable="${this.locked ? "false" : "true"}" spellcheck="false" data-edit-box="${esc(blk.id)}" style="padding:8px 10px;min-height:${Math.max(40, hPx - 12)}px;">${esc(blk.text || "").replace(/\n/g, "<br>")}</div>
            <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节宽度"></div>
            <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节高度"></div>
            <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节大小"></div>
          </div>`;
        } else if (blk.type === "shape") {
          const boxCfg = this._computeWordBlockBox(blk);
          const isFloat = boxCfg.mode === "float_front" || boxCfg.mode === "float_back";
          const isWrap = boxCfg.mode === "wrap_left" || boxCfg.mode === "wrap_right";
          const sMeta = getShapeMeta(blk.shapeType || "rect");
          const b = this._clampDocBlockBounds(blk, { w: Number(blk.w || sMeta.defW || 180), h: Number(blk.height || sMeta.defH || 76) });
          const wPx = b.w || sMeta.defW || 180;
          const hPx = b.h || sMeta.defH || 76;
          wrapExtraCls = `${boxCfg.cls} is-single-frame-block is-shape-block`;
          if (isFloat) {
            wrapExtraStyle = `left:${b.x}px;top:${b.y}px;width:${wPx}px;max-width:100%;padding:0;`;
          } else if (isWrap) {
            wrapExtraStyle = `width:${wPx}px;max-width:100%;padding:0;`;
          } else {
            const alignMargin = blk.align === "center" ? "0 auto" : blk.align === "right" ? "0 0 0 auto" : "0";
            wrapExtraStyle = `width:${wPx}px;max-width:100%;margin:${alignMargin};padding:0;`;
          }
          const svgHtml = renderDocShapeSvg({
            shapeType: sMeta.id,
            w: wPx,
            h: hPx,
            bg: blk.bg !== undefined ? blk.bg : "#EFF6FF",
            borderColor: blk.borderColor !== undefined ? blk.borderColor : "#2563EB",
            borderWidth: blk.borderWidth ?? 2,
            borderStyle: blk.borderStyle || "solid",
            color: blk.color || "#1E3A8A",
            rotate: blk.rotate || 0,
            opacity: blk.opacity ?? 1,
            fontSize: blk.fontSize || 13,
            showText: false,
          });
          const lblCss = [
            `color:${blk.color || "#1E3A8A"}`,
            `font-size:${blk.fontSize || 13}px`,
            `text-align:${blk.textAlign || "center"}`,
            blk.bold ? "font-weight:700" : "",
            blk.italic ? "font-style:italic" : "",
          ].filter(Boolean).join(";");
          inner = `<div style="position:relative;width:100%;">
            <div class="doc-shape-card" style="width:100%;height:${hPx}px;">
              ${svgHtml}
              ${!sMeta.lineOnly ? `<div class="doc-shape-lbl" contenteditable="${this.locked ? "false" : "true"}" spellcheck="false" data-edit-box="${esc(blk.id)}" style="${lblCss}">${esc(blk.text || "")}</div>` : ""}
            </div>
            <div class="widget-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" title="拖拽调节宽度"></div>
            <div class="widget-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" title="拖拽调节高度"></div>
            <div class="widget-resize-handle" data-doc-wresize="${idx}" data-resize-axis="se" title="拖拽调节大小"></div>
          </div>`;
        } else if (blk.type === "wordart") {
          const waSz = Number(blk.fontSize || 30);
          const waPreset = blk.preset || "gradient_blue";
          inner = `<div class="doc-wordart-box wa-${esc(waPreset)}" contenteditable="${this.locked ? "false" : "true"}" spellcheck="false" data-edit-box="${esc(blk.id)}" style="font-size:${waSz}px;text-align:${blk.align || "center"};">${esc(blk.text || "Report 艺术字标题")}</div>`;
        } else if (blk.type === "footnote" || blk.type === "endnote") {
          const nTag = blk.type === "endnote" ? "尾注" : "脚注";
          inner = `<div class="doc-note-block" data-note-type="${blk.type}"><span class="doc-note-tag">${nTag} ${esc(blk.marker || "")}</span><div contenteditable="${this.locked ? "false" : "true"}" spellcheck="false" data-edit-box="${esc(blk.id)}" style="flex:1;outline:none;">${esc(blk.text || "")}</div></div>`;
        } else if (blk.type === "attachment") {
          const kb = (Number(blk.sizeBytes || 0) / 1024).toFixed(1);
          const dlLink = blk.dataUrl ? `<a class="btn btn-xs" href="${esc(blk.dataUrl)}" download="${esc(blk.filename || "attachment")}" onclick="event.stopPropagation()">下载</a>` : "";
          inner = `<div class="doc-attach-card"><span>📎 <b>${esc(blk.filename || "附件文件")}</b> <span style="color:var(--text-tertiary);">(${kb} KB)</span></span>${dlLink}</div>`;
        } else if (blk.type === "section_break") {
          inner = `<div class="doc-section-break"><span>分节符（下节：${blk.orientation === "landscape" ? "横向" : "纵向"}）</span></div>`;
        } else if (blk.type === "barcode") {
          inner = `<div class="doc-barcode-box"><span class="badge">${esc((blk.codeType || "barcode").toUpperCase())}</span> <span class="mono">${esc(blk.text)}</span></div>`;
        } else if (blk.type === "divider") {
          const dColor = /^#[0-9a-fA-F]{3,8}$|^rgba?\([0-9.,\s%]+\)$/.test(String(blk.color || "").trim()) ? String(blk.color).trim() : "";
          const dHeight = Math.max(1, Math.min(12, Number(blk.height) || 1));
          const dStyle = dColor ? `border:none;border-top:${dHeight}px solid ${dColor};` : (blk.height ? `border:none;border-top:${dHeight}px solid var(--border-subtle);` : "");
          inner = `<hr class="doc-divider-line" style="${dStyle}" />`;
        } else if (blk.type === "image") {
          const rawSrc = String(blk.url || blk.src || blk.imageDataUrl || "").trim();
          const okSrc = /^(https?:\/\/|data:image\/(png|jpe?g|gif|webp);base64,|\/(?!\/)|\.\/)/i.test(rawSrc) ? esc(rawSrc) : "";
          const imgW = Math.max(60, Math.min(900, Number(blk.width) || 480));
          const alignCss = blk.align === "left" ? "text-align:left;" : blk.align === "right" ? "text-align:right;" : "text-align:center;";
          inner = okSrc
            ? `<figure class="doc-img-block" style="margin:8px 0;${alignCss}"><img src="${okSrc}" alt="${esc(blk.caption || blk.alt || "")}" style="max-width:100%;width:${imgW}px;height:auto;border-radius:4px;" />${blk.caption ? `<figcaption style="font-size:11px;color:var(--text-tertiary);margin-top:4px;">${esc(blk.caption)}</figcaption>` : ""}</figure>`
            : `<div class="doc-img-block" style="margin:8px 0;padding:10px;border:1px dashed var(--border-subtle);text-align:center;font-size:12px;color:var(--text-tertiary);">图片块（待配置有效图片地址）</div>`;
        } else if (blk.type === "pagebreak") {
          inner = `<div class="doc-pagebreak-line"><span>PAGE BREAK</span></div>`;
        } else if (blk.type === "signature") {
          const onL = !this._isDarkDocPaper();
          const decSign = (s) => (!this.liveDataPreview && this.docDisplayMode === "semantic") ? this._decorateExprHtmlForSemantic(esc(s), onL) : esc(s);
          inner = `<div class="doc-sign-row"><span>${decSign(blk.left)}</span><span style="text-align:center;">${decSign(blk.center)}</span><span style="text-align:right;">${decSign(blk.right)}</span></div>`;
        } else if (blk.type === "math") {
          const tplSyms = ["∑", "∏", "∫", "√", "±", "≤", "≥", "≠", "≈", "∞", "α", "β", "Δ"];
          inner = `<div style="border:1px solid var(--border-subtle);background:#F8FAFC;border-radius:6px;padding:8px 12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
              <span style="font-size:10.5px;color:var(--text-tertiary);font-weight:600;">MATH 公式</span>
              <div style="display:flex;gap:2px;flex-wrap:wrap;">${tplSyms.map((s) => `<button type="button" class="btn btn-xs btn-ghost" data-math-tpl="${esc(blk.id)}" data-sym="${s}" style="padding:0 4px;height:18px;font-size:11px;">${s}</button>`).join("")}</div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;">
              <div class="doc-editable" contenteditable="${this.locked ? "false" : "true"}" spellcheck="false" data-math-expr="${esc(blk.id)}" style="flex:1;text-align:center;font-family:'Cambria Math','Times New Roman',serif;font-size:17px;font-style:italic;color:#0F172A;padding:4px 8px;outline:none;">${esc(blk.expr || "E = mc²")}</div>
              <span class="mono" style="font-size:12px;color:var(--text-tertiary);">${esc(blk.label || "")}</span>
            </div>
          </div>`;
        } else if (blk.type === "code") {
          const langs = ["python", "sql", "javascript", "json", "bash"];
          const curLang = langs.includes(blk.lang) ? blk.lang : "python";
          const isEditingCode = this._editingCodeId === blk.id;
          const highlighted = this._highlightCodeHtml(blk.code || "", curLang);
          inner = `<div style="border:1px solid #334155;background:#0F172A;color:#E2E8F0;border-radius:6px;overflow:hidden;">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 10px;background:#1E293B;border-bottom:1px solid #334155;">
              <select class="ctrl-select" data-code-lang="${esc(blk.id)}" style="height:20px;width:100px;background:#0F172A;color:#E2E8F0;border-color:#475569;font-size:11px;">
                ${langs.map((l) => `<option value="${l}" ${curLang === l ? "selected" : ""}>${l.toUpperCase()}</option>`).join("")}
              </select>
              <button type="button" class="btn btn-xs" data-code-toggle="${esc(blk.id)}" style="height:20px;font-size:10.5px;">${isEditingCode ? "完成高亮" : "编辑源码"}</button>
            </div>
            ${isEditingCode
              ? `<textarea class="mono" data-code-src="${esc(blk.id)}" rows="6" style="width:100%;box-sizing:border-box;background:#0F172A;color:#F8FAFC;border:none;padding:8px 10px;font-size:12px;line-height:1.5;resize:vertical;outline:none;">${esc(blk.code || "")}</textarea>`
              : `<pre class="mono" data-code-pre="${esc(blk.id)}" title="双击编辑代码" style="margin:0;padding:8px 10px;font-size:12px;line-height:1.5;overflow-x:auto;white-space:pre;">${highlighted}</pre>`}
          </div>`;
        }

        const cmts = Array.isArray(blk.comments) ? blk.comments : [];
        const cmtBadge = cmts.length ? `<button type="button" class="doc-comment-badge" data-cmt-bid="${esc(blk.id)}" title="查看/编辑审阅批注">💬 ${cmts.length}</button>` : "";
        const isFloatAtom = blk.layoutMode && blk.layoutMode !== "inline";
        const insBelowBar = isFloatAtom ? "" : `<button type="button" class="doc-atom-ins-bar" data-atom-ins-after="${esc(blk.id)}" title="在此下方插入普通空白段落"><span>+ 插入段落</span></button>`;
        return `<div class="doc-block doc-atom-block ${wrapExtraCls} ${selCls}${isFoldHidden ? " is-folded-by-heading" : ""}" contenteditable="false" tabindex="-1" data-atom="1" data-blk-id="${esc(blk.id)}" style="${wrapExtraStyle}">${actions}${cmtBadge}${inner}${insBelowBar}</div>`;
      })
      .join("");

    const m = this._resolvePageMetrics(pg);
    const editingHf = Boolean(this.hfEditMode);
    document.getElementById("btnDocEditHeader")?.classList.toggle("btn-active", this.hfEditMode === "header");
    document.getElementById("btnDocEditFooter")?.classList.toggle("btn-active", this.hfEditMode === "footer");

    const zoomCss = this.zoom === 1 ? "" : `transform:scale(${this.zoom});transform-origin:top center;`;
    const bodyEditableAttr = editingHf || this.locked || this.liveDataPreview ? 'contenteditable="false"' : 'contenteditable="true"';
    const colsN = Number(pg.columns || 1);
    const colsCls = colsN === 3 ? "doc-cols-3" : colsN === 2 ? "doc-cols-2" : "";
    const dirCls = pg.textDirection === "vertical" ? "doc-dir-vertical" : "";
    const initPages = Math.max(1, this._totalPages || 1);
    // 同步文档视口视图模式与辅助开关类名
    stage.classList.toggle("show-marks", Boolean(this.showMarks));
    stage.classList.toggle("show-gridlines", Boolean(this.showGridlines));
    stage.classList.toggle("hide-tbl-guides", !this.showTblGuides);
    stage.classList.toggle("doc-eye-care", Boolean(this.eyeCare));
    stage.classList.toggle("doc-para-focus", Boolean(this.paraFocusMode));
    stage.classList.toggle("doc-grid-paper", Boolean(pg.gridPaper));
    stage.classList.toggle("doc-line-numbers", Boolean(pg.showLineNumbers));
    stage.classList.toggle("view-outline", this.viewMode === "outline");
    stage.classList.toggle("view-web", this.viewMode === "web");
    stage.classList.toggle("view-dual", this.viewMode === "dual");
    stage.classList.toggle("is-two-page", this.viewMode === "dual");
    stage.classList.toggle("rev-final", this.revView === "final");
    stage.classList.toggle("rev-original", this.revView === "original");
    stage.classList.toggle("doc-stage-draw-mode", Boolean(this.drawingShapeType));
    const lockBanner = this.locked
      ? `<div class="doc-locked-banner"><span>🔒 当前文档已开启「限制编辑 / 定稿锁定」（只读保护）</span><button type="button" class="btn btn-xs" id="btnUnlockBanner">解除锁定</button></div>`
      : "";
    const drawBanner = this.drawingShapeType
      ? `<div class="doc-shape-draw-banner"><span>✏️ 鼠标按住左键在页面拖拉绘制【${esc(getShapeMeta(this.drawingShapeType).name)}】（按 Shift 等比，Esc 取消）</span><button type="button" id="btnCancelShapeDraw">取消</button></div>`
      : "";

    // 为所有「衬于文字下方」的对象生成独立顶层控制层（脱离低层 stacking context，永远不被正文遮挡）
    const floatBackOverlayHtml = (this.config.blocks || [])
      .map((blk, idx) => {
        if (!["chart", "report", "textbox", "shape", "table"].includes(blk.type) || blk.layoutMode !== "float_back") return "";
        const isSel = blk.id === this.selectedBlockId ? "selected" : "";
        const x = Number(blk.x ?? 36);
        const y = Number(blk.y ?? 80);
        const w = Number(blk.w || (blk.type === "shape" ? 220 : blk.type === "textbox" ? 320 : 420));
        const h = Number(blk.height || (blk.type === "shape" ? 76 : blk.type === "textbox" ? 84 : 220)) + 28;
        const label =
          blk.title ||
          (blk.type === "report"
            ? "嵌入表单"
            : blk.type === "table"
            ? "表格"
            : blk.type === "textbox"
            ? "文本框"
            : blk.type === "shape"
            ? "形状"
            : blk.chartType === "image"
            ? "图片"
            : "可视化控件");
        return `
          <div class="doc-fb-frame ${isSel}" data-fb-frame="${idx}" data-blk-id="${esc(blk.id)}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;">
            <div class="doc-fb-resize-e" data-doc-wresize="${idx}" data-resize-axis="e" data-fb-blk="${esc(blk.id)}" title="拖拽调节宽度"></div>
            <div class="doc-fb-resize-s" data-doc-wresize="${idx}" data-resize-axis="s" data-fb-blk="${esc(blk.id)}" title="拖拽调节高度"></div>
            <div class="doc-fb-resize" data-doc-wresize="${idx}" data-resize-axis="se" data-fb-blk="${esc(blk.id)}" title="拖拽调节大小"></div>
          </div>`;
      })
      .join("");

    const geo = this._getLayoutGeometry(pg);
    const savedScrollTop = stage.scrollTop || 0;
    this._savedStageScrollTop = savedScrollTop;
    const savedScrollLeft = stage.scrollLeft || 0;
    stage.innerHTML = `
      ${lockBanner}${drawBanner}
      <div class="doc-pages-stage ${isLand ? "landscape" : ""} ${hasBackWidget ? "has-back-widget" : ""} ${editingHf ? "editing-hf" : ""} ${this.compactPages ? "is-compact-pages" : ""}" style="width:${m.wPx}px;${zoomCss}">
        <div class="doc-pages-backdrop">${this._buildPageBackdropHtml(initPages, pg, m, editingHf)}</div>
        <div class="doc-paper-body doc-word-surface doc-paged-surface ${colsCls} ${dirCls}" ${bodyEditableAttr} spellcheck="false" style="top:${geo.padTop}px;left:${m.padLeftPx}px;right:${m.padRightPx}px;">${blocksHtml}</div>
        <div class="doc-page-gaps-layer">${this._buildPageGapOverlaysHtml(initPages, pg)}</div>
        ${floatBackOverlayHtml ? `<div class="doc-float-back-layer" style="top:${geo.padTop}px;left:${m.padLeftPx}px;right:${m.padRightPx}px;">${floatBackOverlayHtml}</div>` : ""}
        ${this.drawingShapeType ? `<div class="doc-shape-draw-layer" id="docShapeDrawLayer" style="top:${geo.padTop}px;left:${m.padLeftPx}px;right:${m.padRightPx}px;"></div>` : ""}
      </div>`;
    if (savedScrollTop > 0) stage.scrollTop = savedScrollTop;
    if (savedScrollLeft > 0) stage.scrollLeft = savedScrollLeft;

    document.getElementById("btnUnlockBanner")?.addEventListener("click", () => {
      this.locked = false;
      this.renderStage();
      showToast("已解除文档编辑锁定", "info");
    });
    document.getElementById("btnCancelShapeDraw")?.addEventListener("click", () => this._cancelShapeDrawMode());
    if (this.drawingShapeType) this._bindShapeDrawLayer(stage);

    this._bindPageBackdropHfEvents(stage, editingHf);
    this._syncRibbonState();
    this._syncTableRibbonContext();
    this._syncFloatBackOverlayRects(stage);

    const surface = stage.querySelector(".doc-word-surface");

    stage.oncontextmenu = (e) => {
      // 表格单元格内一旦嵌入了组件，右键直接穿透到组件专属右键菜单
      const docCwEl = e.target.closest(".doc-stbl-cell-widget[data-doc-cw-bid]");
      if (docCwEl) {
        const cwBid = docCwEl.dataset.docCwBid;
        const cwR = Number(docCwEl.dataset.docCwR);
        const cwC = Number(docCwEl.dataset.docCwC);
        const cwBlk = this.config?.blocks?.find((b) => b.id === cwBid);
        if (cwBlk?.staticGrid) {
          e.preventDefault();
          e.stopPropagation();
          this._selectDocBlockVisual(stage, cwBid);
          const m = this._resolveStblMasterCell(cwBlk.staticGrid, cwR, cwC);
          this._activeStblCell = { bid: cwBid, r: m.r, c: m.c };
          this._stblSel = { bid: cwBid, r1: m.r, c1: m.c, r2: m.r2, c2: m.c2, mode: "cell" };
          this._syncStblSelectionDOM(stage, cwBid);
          this._showDocCellWidgetContextMenu(e.clientX, e.clientY, cwBid, m.r, m.c);
          return;
        }
      }

      // 静态表格右键：精准区分 列 / 行 / 单元格 / 整表 4 类语境菜单
      const cornerEl = e.target.closest(".doc-stbl-corner-sel[data-stbl-all]");
      const colSelEl = e.target.closest(".doc-stbl-col-sel[data-stbl-colsel], .doc-stbl-col-resizer[data-stbl-resize-col]");
      const rowSelEl = e.target.closest(".doc-stbl-row-sel[data-stbl-rowsel], .doc-stbl-row-resizer[data-stbl-rresize-row]");
      const stblTd = e.target.closest("td[data-stbl-id]");
      const stblWrap = e.target.closest("[data-stbl-wrap]");
      const tblCard = e.target.closest(".is-doc-table-block[data-blk-id]");
      if (cornerEl || colSelEl || rowSelEl || stblTd || stblWrap || tblCard) {
        const bid =
          cornerEl?.dataset?.stblAll ||
          colSelEl?.dataset?.stblColselBid ||
          colSelEl?.dataset?.stblResizeBid ||
          rowSelEl?.dataset?.stblRowselBid ||
          rowSelEl?.dataset?.stblRresizeBid ||
          stblTd?.dataset?.stblId ||
          stblWrap?.dataset?.stblWrap ||
          tblCard?.dataset?.blkId;
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (blk?.staticGrid) {
          e.preventDefault();
          e.stopPropagation();
          this._selectDocBlockVisual(stage, bid);
          const g = blk.staticGrid;
          const cur = this._stblSel && this._stblSel.bid === bid ? this._getStblNormSel(bid, g) : null;
          let contextKind = "table";
          if (cornerEl) {
            contextKind = "table";
            this._activeStblCell = { bid, r: 0, c: 0 };
            this._stblSel = { bid, r1: 0, c1: 0, r2: Math.max(0, g.rows - 1), c2: Math.max(0, g.cols - 1), mode: "table" };
          } else if (colSelEl) {
            const sc = Number(colSelEl.dataset.stblColsel ?? colSelEl.dataset.stblResizeCol ?? 0);
            this._activeStblCell = { bid, r: 0, c: sc };
            if (cur && cur.mode === "table") {
              contextKind = "table";
            } else {
              contextKind = "col";
              const hitInColSel = cur && cur.mode === "col" && sc >= cur.c1 && sc <= cur.c2;
              if (!hitInColSel) {
                const rect = this._expandStblRectForMerges(g, 0, sc, Math.max(0, g.rows - 1), sc);
                const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "col");
                this._stblSel = { bid, ...rect, mode };
                contextKind = mode;
              }
            }
          } else if (rowSelEl) {
            const sr = Number(rowSelEl.dataset.stblRowsel ?? rowSelEl.dataset.stblRresizeRow ?? 0);
            this._activeStblCell = { bid, r: sr, c: 0 };
            if (cur && cur.mode === "table") {
              contextKind = "table";
            } else {
              contextKind = "row";
              const hitInRowSel = cur && cur.mode === "row" && sr >= cur.r1 && sr <= cur.r2;
              if (!hitInRowSel) {
                const rect = this._expandStblRectForMerges(g, sr, 0, sr, Math.max(0, g.cols - 1));
                const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "row");
                this._stblSel = { bid, ...rect, mode };
                contextKind = mode;
              }
            }
          } else if (stblTd) {
            const sr = Number(stblTd.dataset.sr);
            const sc = Number(stblTd.dataset.sc);
            const rs = Number(stblTd.dataset.rs || 1);
            const cs = Number(stblTd.dataset.cs || 1);
            this._activeStblCell = { bid, r: sr, c: sc };
            const hitInSel = cur && !(sr + rs - 1 < cur.r1 || sr > cur.r2 || sc + cs - 1 < cur.c1 || sc > cur.c2);
            if (!hitInSel) {
              const rect = this._expandStblRectForMerges(g, sr, sc, sr + rs - 1, sc + cs - 1);
              const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "cell");
              this._stblSel = { bid, ...rect, mode };
              contextKind = mode;
            } else {
              const inferred = this._inferStblSelMode(g, cur.r1, cur.c1, cur.r2, cur.c2, cur.mode);
              this._stblSel = { bid, r1: cur.r1, c1: cur.c1, r2: cur.r2, c2: cur.c2, mode: inferred };
              contextKind = inferred;
            }
          } else {
            contextKind = "table";
            this._activeStblCell = { bid, r: 0, c: 0 };
            this._stblSel = { bid, r1: 0, c1: 0, r2: Math.max(0, g.rows - 1), c2: Math.max(0, g.cols - 1), mode: "table" };
          }
          this._syncStblSelectionDOM(stage, bid);
          this._showStaticTableContextMenu(e.clientX, e.clientY, bid, contextKind);
          return;
        }
        if (blk?.type === "table") {
          e.preventDefault();
          e.stopPropagation();
          this._selectDocBlockVisual(stage, bid);
          this.renderProps();
          const menu = document.getElementById("docContextMenu");
          if (menu) {
            const idx = (this.config?.blocks || []).findIndex((b) => b.id === bid);
            const item = (act, label, extra = "", danger = false) =>
              `<button type="button" class="ctx-item ${danger ? "danger" : ""}" data-dtbl-ctx="${act}"${extra ? ` data-dtbl-extra="${esc(extra)}"` : ""}><span>${label}</span></button>`;
            const sub = (label, ch) =>
              `<div class="ctx-sub"><div class="ctx-item ctx-sub-trigger"><span>${label}</span><span class="ctx-arrow">▸</span></div><div class="ctx-submenu">${ch}</div></div>`;
            menu.innerHTML = [
              item("modal", "⚙ 表格参数与数据源..."),
              sub("文字环绕 / 布局模式", WORD_LAYOUT_OPTIONS.map((o) =>
                item("layout", `${(blk.layoutMode || "inline") === o.mode ? "✓ " : ""}${o.label}`, o.mode)
              ).join("")),
              `<div class="ctx-sep"></div>`,
              item("up", "↑ 上移表格"),
              item("down", "↓ 下移表格"),
              item("dup", "⧉ 复制表格"),
              `<div class="ctx-sep"></div>`,
              item("del", "✕ 删除表格", "", true),
            ].join("");
            menu.classList.add("open");
            menu.style.left = `${Math.max(6, Math.min(e.clientX, window.innerWidth - 220))}px`;
            menu.style.top = `${Math.max(6, Math.min(e.clientY, window.innerHeight - 260))}px`;
            menu.onclick = (ev2) => {
              const b = ev2.target.closest("[data-dtbl-ctx]");
              if (!b) return;
              const act = b.dataset.dtblCtx;
              const ex = b.dataset.dtblExtra || "";
              this._hideContextMenu();
              if (act === "modal") this._openDocTableModal(blk);
              else if (act === "layout") this._applyBlockLayoutMode(blk, ex || "inline", stage);
              else if (act === "up" && idx > 0) { this._pushUndo(); [this.config.blocks[idx - 1], this.config.blocks[idx]] = [this.config.blocks[idx], this.config.blocks[idx - 1]]; this.renderStage(); }
              else if (act === "down" && idx < this.config.blocks.length - 1) { this._pushUndo(); [this.config.blocks[idx + 1], this.config.blocks[idx]] = [this.config.blocks[idx], this.config.blocks[idx + 1]]; this.renderStage(); }
              else if (act === "dup") { this._pushUndo(); const cp = structuredClone(blk); cp.id = `b_${Date.now().toString(36)}`; this.config.blocks.splice(idx + 1, 0, cp); this.selectedBlockId = cp.id; this.renderStage(); this.renderProps(); }
              else if (act === "del") { this._pushUndo(); this.config.blocks.splice(idx, 1); this.selectedBlockId = null; this.renderStage(); this.renderProps(); }
            };
          }
          return;
        }
      }

      let blkEl = e.target.closest("[data-blk-id]");
      // 若右键落在正文段落空白处或按住 Alt，自动穿透选中底层的「衬于文字下方」对象
      const flowHit = e.target.closest(".doc-flow-node[data-blk-id]");
      if ((!blkEl || flowHit) && (e.altKey || !flowHit || !this._isPointOnRealText(e.clientX, e.clientY, flowHit))) {
        const fbHit = this._hitTestFloatBackAtPoint(stage, e.clientX, e.clientY);
        if (fbHit) blkEl = fbHit;
      }
      if (blkEl) {
        const hitBid = blkEl.dataset.blkId;
        const hitBlk = this.config?.blocks?.find((b) => b.id === hitBid);
        this._selectDocBlockVisual(stage, hitBid);
        this._saveSelection();
        this.syncToolbarUI();
        this.renderProps();
        if (hitBlk?.type === "shape") {
          e.preventDefault();
          e.stopPropagation();
          this._showShapeContextMenu(e.clientX, e.clientY, hitBid);
          return;
        }
      }
      e.preventDefault();
      this._showContextMenu(e.clientX, e.clientY);
    };

    stage.onclick = (e) => {
      if (this.hfEditMode) return;
      // Ctrl+点击直接在新标签打开文档内超链接（对齐 Word）
      const linkEl = e.target.closest("a[href]");
      if (linkEl && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        window.open(linkEl.href, "_blank", "noopener");
        return;
      }
      // 类 Word 布局选项浮窗展开/收起（精准展开紧邻当前触发按钮的浮窗，支持顶层沉底手柄）
      const popToggle = e.target.closest("[data-wpop-toggle]");
      if (popToggle) {
        e.stopPropagation();
        const anchor = popToggle.closest(".word-layout-anchor");
        const box = anchor?.querySelector(".word-layout-popover") || stage.querySelector(`[data-wpop-box="${popToggle.dataset.wpopToggle}"]`);
        const isOpen = box?.classList.contains("open");
        stage.querySelectorAll(".word-layout-popover.open").forEach((p) => p.classList.remove("open"));
        stage.querySelectorAll(".word-layout-trigger.open").forEach((b) => b.classList.remove("open"));
        if (!isOpen && box) {
          box.classList.add("open");
          popToggle.classList.add("open");
          const ownerBlkId = popToggle.closest("[data-blk-id]")?.dataset?.blkId;
          if (ownerBlkId) {
            this._selectDocBlockVisual(stage, ownerBlkId);
            this.syncToolbarUI();
            this.renderProps();
          }
        }
        return;
      }
      // 控件 / 嵌入报表 6 种 Word 布局选项切换（切换浮动/衬底时自动保留当前页面位置，不跳回页首）
      const layerBtn = e.target.closest("[data-doc-wlayer]");
      if (layerBtn) {
        e.stopPropagation();
        const idx = Number(layerBtn.dataset.idx);
        const blk = this.config.blocks[idx];
        if (!blk) return;
        const nextMode = layerBtn.dataset.docWlayer;
        this._pushUndo();
        this._applyBlockLayoutMode(blk, nextMode, stage);
        this.selectedBlockId = blk.id;
        this.renderStage();
        this.renderProps();
        return;
      }
      // 水平对齐切换（左/中/右）
      const alignBtn = e.target.closest("[data-doc-walign]");
      if (alignBtn) {
        e.stopPropagation();
        const idx = Number(alignBtn.dataset.idx);
        const blk = this.config.blocks[idx];
        if (!blk) return;
        this._pushUndo();
        blk.align = alignBtn.dataset.docWalign;
        this.selectedBlockId = blk.id;
        this.renderStage();
        this.renderProps();
        return;
      }
      // 点击浮窗外部自动收起
      if (!e.target.closest(".word-layout-popover")) {
        stage.querySelectorAll(".word-layout-popover.open").forEach((p) => p.classList.remove("open"));
        stage.querySelectorAll(".word-layout-trigger.open").forEach((b) => b.classList.remove("open"));
      }
      const tocRefBtn = e.target.closest("[data-toc-refresh]");
      if (tocRefBtn) {
        e.stopPropagation();
        this._refreshTocPages(tocRefBtn.dataset.tocRefresh);
        return;
      }
      const tocJumpBtn = e.target.closest("[data-toc-jump]");
      if (tocJumpBtn) {
        e.stopPropagation();
        const tid = tocJumpBtn.dataset.tocJump;
        if (tid) {
          const targetEl = stage.querySelector(`[data-blk-id="${CSS.escape(tid)}"]`);
          if (targetEl) {
            this._selectDocBlockVisual(stage, tid);
            targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }
        return;
      }
      const mathTplBtn = e.target.closest("[data-math-tpl]");
      if (mathTplBtn) {
        e.stopPropagation();
        const bid = mathTplBtn.dataset.mathTpl;
        const sym = mathTplBtn.dataset.sym || "";
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (blk) {
          this._pushUndo();
          blk.expr = `${blk.expr || ""}${sym}`;
          const exprEl = stage.querySelector(`[data-math-expr="${CSS.escape(bid)}"]`);
          if (exprEl) exprEl.textContent = blk.expr;
        }
        return;
      }
      const codeTogBtn = e.target.closest("[data-code-toggle]");
      if (codeTogBtn) {
        e.stopPropagation();
        const bid = codeTogBtn.dataset.codeToggle;
        this._editingCodeId = this._editingCodeId === bid ? null : bid;
        this.renderStage();
        return;
      }
      const cmtBtn = e.target.closest("[data-cmt-bid]");
      if (cmtBtn) {
        e.stopPropagation();
        this._openCommentModal(cmtBtn.dataset.cmtBid);
        return;
      }
      const actBtn = e.target.closest("[data-blk-act]");
      if (actBtn) {
        e.stopPropagation();
        this._handleBlockAction(actBtn.dataset.blkAct, Number(actBtn.dataset.idx));
        return;
      }

      // 0. 点击顶层「衬底」控制手柄直接选中对应底层对象
      const fbHandleEl = e.target.closest(".doc-fb-handle[data-blk-id]");
      if (fbHandleEl) {
        e.stopPropagation();
        this._selectDocBlockVisual(stage, fbHandleEl.dataset.blkId);
        this.syncToolbarUI();
        this.renderProps();
        return;
      }

      // 1. 点击非文本原子嵌入对象（图表/报表/表格/KPI/封面等）
      const atomEl = e.target.closest(".doc-atom-block[data-blk-id]");
      if (atomEl) {
        this._selectDocBlockVisual(stage, atomEl.dataset.blkId);
        this._updateCurrentPageFromEl(atomEl);
        this.syncToolbarUI();
        this.renderProps();
        return;
      }

      // 2. 点击连续文本流段落：若点击位置落在「衬于文字下方」对象范围内且未点中真实文字字符（或按住 Alt），自动穿透选中该沉底对象
      const flowEl = e.target.closest(".doc-flow-node[data-blk-id]");
      if (flowEl) {
        const selNow = window.getSelection();
        const isRangeDrag = Boolean(selNow && !selNow.isCollapsed);
        if (!isRangeDrag && (e.altKey || !this._isPointOnRealText(e.clientX, e.clientY, flowEl))) {
          const fbHit = this._hitTestFloatBackAtPoint(stage, e.clientX, e.clientY);
          if (fbHit) {
            e.stopPropagation();
            selNow?.removeAllRanges?.();
            this._selectDocBlockVisual(stage, fbHit.dataset.blkId);
            this._updateCurrentPageFromEl(fbHit);
            this.syncToolbarUI();
            this.renderProps();
            return;
          }
        }
        this._clearAtomSelectionVisual(stage);
        const nextId = flowEl.dataset.blkId;
        if (this.formatBrushStyle) {
          this.selectedBlockId = nextId;
          const brush = this.formatBrushStyle;
          if (!this.formatBrushLocked) {
            this._setDocFormatBrush(null, false);
          }
          this._applyDocFormatBrush(brush, flowEl);
          return;
        }
        if (nextId !== this.selectedBlockId) {
          this.selectedBlockId = nextId;
          this.syncToolbarUI();
          this.renderProps();
        } else {
          this._syncTableRibbonContext();
        }
        return;
      }

      // 3. 点击任意纸张空白处：若处于格式刷态且刚刚跨段拖选了文字，直接刷格式；否则优先检测沉底对象/文末落光标
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) {
        if (this.formatBrushStyle) {
          const brush = this.formatBrushStyle;
          if (!this.formatBrushLocked) this._setDocFormatBrush(null, false);
          this._applyDocFormatBrush(brush, null);
        }
        return;
      }
      const fbBgHit = this._hitTestFloatBackAtPoint(stage, e.clientX, e.clientY);
      if (fbBgHit) {
        e.stopPropagation();
        this._selectDocBlockVisual(stage, fbBgHit.dataset.blkId);
        this._updateCurrentPageFromEl(fbBgHit);
        this.syncToolbarUI();
        this.renderProps();
        return;
      }
      if (e.target === surface || e.target.classList.contains("doc-pages-stage") || e.target.classList.contains("doc-page-sheet") || e.target.id === "docStageViewport") {
        this._clearAtomSelectionVisual(stage);
        const lastBlk = this.config.blocks[this.config.blocks.length - 1];
        const clickedPageIdx = e.target.classList.contains("doc-page-sheet") ? Number(e.target.dataset.pageIdx || 0) : -1;
        const needNewParaAtTail = !lastBlk || lastBlk.type === "pagebreak" || lastBlk.type === "cover_banner" || (clickedPageIdx > 0 && clickedPageIdx >= this._totalPages - 1 && lastBlk.type !== "paragraph");
        const flowNodes = [...(surface?.querySelectorAll(":scope > .doc-flow-node") || [])];
        const lastFlow = flowNodes[flowNodes.length - 1];
        if (!needNewParaAtTail && lastFlow) {
          this.selectedBlockId = lastFlow.dataset.blkId;
          this._placeCaretInFlowNode(lastFlow, true);
          this._updateCurrentPageFromEl(lastFlow);
          this.syncToolbarUI();
          this.renderProps();
        } else {
          this._addBlock({ type: "paragraph" }, this.config.blocks.length);
        }
      }
    };

    // 绑定整页连续 Word 富文本表面的原生键盘 / 输入 / 全能富文本剪贴板行为
    if (surface) {
      surface.addEventListener("mousedown", () => this._clearSelectAll());

      // 中文输入法（IME）组合态防护：防止拼音输入中途触发 Undo 快照或重排打断组词
      surface.addEventListener("compositionstart", () => { this._isComposing = true; });
      surface.addEventListener("compositionend", (e) => {
        this._isComposing = false;
        if (this.trackChanges && !this.locked && e.data) {
          this._pushUndo();
          // 修订模式下将刚输入的中文 IME 文本自动包裹为 <ins class="doc-rev-ins">
          const sel = window.getSelection();
          if (sel && sel.rangeCount) {
            const rng = sel.getRangeAt(0);
            const len = e.data.length;
            if (rng.startContainer.nodeType === 3 && rng.startOffset >= len) {
              const insRng = document.createRange();
              insRng.setStart(rng.startContainer, rng.startOffset - len);
              insRng.setEnd(rng.startContainer, rng.startOffset);
              sel.removeAllRanges();
              sel.addRange(insRng);
              document.execCommand("insertHTML", false, `<ins class="doc-rev-ins">${esc(e.data)}</ins>`);
            }
          }
        }
        this._scheduleTypingUndoSnapshot();
        this._saveSelection();
        this._syncBlocksFromSurface(surface);
      });

      // 审阅「修订模式」真实输入与删除拦截：新增自动标红下划线 <ins>，删除自动标红删除线 <del>
      surface.addEventListener("beforeinput", (e) => {
        if (!this.trackChanges || this.locked || this._isComposing || e.isComposing) return;
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        if (e.inputType === "insertText" && e.data) {
          e.preventDefault();
          this._pushUndo();
          document.execCommand("insertHTML", false, `<ins class="doc-rev-ins">${esc(e.data)}</ins>`);
          this._saveSelection();
          this._syncBlocksFromSurface(surface);
        } else if ((e.inputType === "deleteContentBackward" || e.inputType === "deleteContentForward")) {
          const sel = window.getSelection();
          if (sel && sel.rangeCount) {
            const rng = sel.getRangeAt(0);
            if (!rng.collapsed) {
              const delTxt = rng.toString();
              if (delTxt) {
                e.preventDefault();
                this._pushUndo();
                document.execCommand("insertHTML", false, `<del class="doc-rev-del">${esc(delTxt)}</del>`);
                this._saveSelection();
                this._syncBlocksFromSurface(surface);
              }
            } else if (e.inputType === "deleteContentBackward" && rng.startContainer.nodeType === 3 && rng.startOffset > 0) {
              const txtNode = rng.startContainer;
              const ch = (txtNode.nodeValue || "").slice(rng.startOffset - 1, rng.startOffset);
              if (ch) {
                e.preventDefault();
                this._pushUndo();
                const delRng = document.createRange();
                delRng.setStart(txtNode, rng.startOffset - 1);
                delRng.setEnd(txtNode, rng.startOffset);
                sel.removeAllRanges();
                sel.addRange(delRng);
                document.execCommand("insertHTML", false, `<del class="doc-rev-del">${esc(ch)}</del>`);
                this._saveSelection();
                this._syncBlocksFromSurface(surface);
              }
            } else if (e.inputType === "deleteContentForward" && rng.startContainer.nodeType === 3 && rng.startOffset < (rng.startContainer.nodeValue || "").length) {
              const txtNode = rng.startContainer;
              const ch = (txtNode.nodeValue || "").slice(rng.startOffset, rng.startOffset + 1);
              if (ch) {
                e.preventDefault();
                this._pushUndo();
                const delRng = document.createRange();
                delRng.setStart(txtNode, rng.startOffset);
                delRng.setEnd(txtNode, rng.startOffset + 1);
                sel.removeAllRanges();
                sel.addRange(delRng);
                document.execCommand("insertHTML", false, `<del class="doc-rev-del">${esc(ch)}</del>`);
                this._saveSelection();
                this._syncBlocksFromSurface(surface);
              }
            }
          }
        }
      });

      surface.addEventListener("input", (e) => {
        if (this._isComposing || e.isComposing) return;
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        this._clearSelectAll();
        // Markdown / Word 风格智能快捷触发：行首输入 `# `~`#### ` 自动转标题，`1. `/`1、` 转有序列表，`- `/`\* ` 转无序列表（支持 Ctrl+Z 撤销）
        if (!e.isComposing && e.inputType !== "deleteContentBackward") {
          const rngNow = this._getActiveRangeInSurface();
          const flowEl = rngNow ? this._findFlowNode(rngNow.startContainer, surface) : null;
          const curBlk = flowEl ? this.config?.blocks?.find((b) => b.id === flowEl.dataset.blkId) : null;
          if (curBlk && curBlk.type === "paragraph" && !curBlk.listType) {
            const rawTxt = (flowEl.textContent || "").replace(/\u00A0/g, " ");
            const hMatch = /^(#{1,4})\s(.*)$/.exec(rawTxt);
            const olMatch = /^(?:1\.|1、)\s(.*)$/.exec(rawTxt);
            const ulMatch = /^[-*•]\s(.*)$/.exec(rawTxt);
            const qtMatch = /^>\s(.*)$/.exec(rawTxt);
            if (hMatch) {
              this._pushUndo();
              curBlk.type = "heading";
              curBlk.level = hMatch[1].length;
              curBlk.text = hMatch[2] || "";
              delete curBlk.html;
              this.selectedBlockId = curBlk.id;
              this.renderStage();
              const newEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(curBlk.id)}"]`);
              if (newEl) this._placeCaretInFlowNode(newEl, true);
              this.syncToolbarUI();
              this._renderOutline();
              return;
            }
            if (qtMatch) {
              this._pushUndo();
              curBlk.type = "callout";
              curBlk.text = qtMatch[1] || "";
              delete curBlk.html;
              this.selectedBlockId = curBlk.id;
              this.renderStage();
              const newEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(curBlk.id)}"]`);
              if (newEl) this._placeCaretInFlowNode(newEl, true);
              this.syncToolbarUI();
              return;
            }
            if (olMatch || ulMatch) {
              this._pushUndo();
              curBlk.listType = olMatch ? "ol" : "ul";
              curBlk.text = (olMatch ? olMatch[1] : ulMatch[1]) || "";
              delete curBlk.html;
              this.selectedBlockId = curBlk.id;
              this.renderStage();
              const newEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(curBlk.id)}"]`);
              if (newEl) this._placeCaretInFlowNode(newEl, true);
              this.syncToolbarUI();
              return;
            }
            // 斜杠 `/` 快捷命令浮窗（行首输入 `/` 或 `/关键字` 快速插入各类组件块）
            if (/^\/[^\s]{0,14}$/.test(rawTxt.trim())) {
              this._openSlashMenu(flowEl, curBlk.id, rawTxt.trim().slice(1));
            } else {
              this._closeSlashMenu();
            }
          } else {
            this._closeSlashMenu();
          }
        }
        this._scheduleTypingUndoSnapshot();
        this._saveSelection();
        this._syncBlocksFromSurface(surface);
      });

      surface.addEventListener("copy", (e) => {
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        this._writeDocClipboard(false, e);
      });

      surface.addEventListener("cut", (e) => {
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        this._writeDocClipboard(true, e);
      });

      surface.addEventListener("paste", (e) => {
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        e.preventDefault();
        this._handleDocRichPaste(e.clipboardData);
      });

      // 禁止 contenteditable 原生拖拽图片/原子块并在松手时向正文注入幽灵副本
      surface.addEventListener("dragstart", (e) => {
        if (e.target?.closest?.(".doc-atom-block") || e.target?.tagName === "IMG") {
          e.preventDefault();
        }
      });
      surface.addEventListener("drop", (e) => {
        const types = [...(e.dataTransfer?.types || [])];
        const hasExtImgFiles = [...(e.dataTransfer?.files || [])].some(
          (f) => f && f.size > 0 && (/^image\//i.test(f.type || "") || /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(f.name || ""))
        );
        const hasUwidget = types.includes("application/x-report-uwidget");
        if (!hasExtImgFiles && !hasUwidget) {
          e.preventDefault();
          e.stopPropagation();
        }
      });

      surface.addEventListener("mousedown", (e) => {
        if (!e.target.closest("[data-stbl-wrap]") && this._stblSel) {
          this._stblSel = null;
          this._syncStblSelectionDOM(stage, null);
        }
        // 纸面 Word 标题左侧折叠三角形热区（含折叠态右侧「… N 块已折叠」徽标点击）
        if (e.button === 0 && !this.hfEditMode) {
          const hdEl = e.target.closest('.doc-flow-node[data-has-fold="1"][data-blk-id]');
          if (hdEl) {
            const r = hdEl.getBoundingClientRect();
            const inLeftGutter = e.clientX >= r.left - 24 && e.clientX <= r.left + 4;
            const inFoldedTail = hdEl.dataset.folded === "1" && !this._isPointOnRealText(e.clientX, e.clientY, hdEl);
            if (inLeftGutter || inFoldedTail) {
              e.preventDefault();
              e.stopPropagation();
              this.toggleHeadingCollapse(hdEl.dataset.blkId);
              return;
            }
          }
        }
        if (e.target.closest(".doc-atom-block")) return;
        // 穿透命中「衬于文字下方」对象（未点中真实文字字符或按住 Alt）：立刻选中并支持直接按住任意位置拖移
        if (e.button === 0 && !this.hfEditMode) {
          const flowEl = e.target.closest(".doc-flow-node[data-blk-id]");
          if (!flowEl || e.altKey || !this._isPointOnRealText(e.clientX, e.clientY, flowEl)) {
            const fbCard = this._hitTestFloatBackAtPoint(stage, e.clientX, e.clientY);
            if (fbCard) {
              const bid = fbCard.dataset.blkId;
              const blk = (this.config?.blocks || []).find((b) => b.id === bid);
              if (blk) {
                e.preventDefault();
                e.stopPropagation();
                this._selectDocBlockVisual(stage, bid);
                this.syncToolbarUI();
                this.renderProps();
                const zoom = this.zoom || 1;
                const fbHandle = stage.querySelector(`.doc-fb-handle[data-blk-id="${CSS.escape(bid)}"]`);
                const fbFrame = stage.querySelector(`.doc-fb-frame[data-blk-id="${CSS.escape(bid)}"]`);
                const sx = e.clientX;
                const sy = e.clientY;
                const ox = Number(blk.x ?? 36);
                const oy = Number(blk.y ?? 80);
                let moved = false;
                this._internalDocDragging = true;
                const onMove = (mv) => {
                  if (!moved) {
                    if (Math.hypot(mv.clientX - sx, mv.clientY - sy) < 4) return;
                    moved = true;
                    this._pushUndo();
                  }
                  const rawNx = Math.round(ox + (mv.clientX - sx) / zoom);
                  const rawNy = Math.round(oy + (mv.clientY - sy) / zoom);
                  const snapped = this._snapDocFloatPosition(stage, blk, rawNx, rawNy, fbCard.offsetWidth || blk.w, fbCard.offsetHeight || blk.height, mv.altKey);
                  const nx = snapped.x;
                  const ny = snapped.y;
                  blk.x = nx;
                  blk.y = ny;
                  fbCard.style.left = `${nx}px`;
                  fbCard.style.top = `${ny}px`;
                  if (fbHandle) {
                    fbHandle.style.left = `${nx}px`;
                    fbHandle.style.top = `${ny}px`;
                  }
                  if (fbFrame) {
                    fbFrame.style.left = `${nx}px`;
                    fbFrame.style.top = `${ny}px`;
                  }
                  this._renderDocSnapGuides(stage, snapped.guides);
                };
                const onUp = () => {
                  this._internalDocDragging = false;
                  this._clearDocSnapGuides(stage);
                  window.removeEventListener("mousemove", onMove);
                  window.removeEventListener("mouseup", onUp);
                  if (moved) {
                    this._syncFloatBackOverlayRects(stage);
                    this.renderProps();
                  }
                };
                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
                return;
              }
            }
          }
        }
        stage.querySelectorAll(".doc-atom-block.selected, .doc-fb-handle.selected, .doc-fb-frame.selected").forEach((n) => n.classList.remove("selected"));
        // 点击正文纸张底部空白区时：若末尾块为非文本原子块（如 AI 插件/二维码/签字栏），自动在末尾追加普通空白段落并落光标
        if (e.target === surface && !this.hfEditMode && (this.config?.blocks || []).length) {
          const lastChild = surface.lastElementChild;
          const lastRect = lastChild?.getBoundingClientRect?.();
          const clickedBelowLast = !lastRect || e.clientY >= lastRect.bottom - 2;
          if (clickedBelowLast) {
            const lastBlk = this.config.blocks[this.config.blocks.length - 1];
            if (lastBlk && !TEXT_FLOW_TYPES.has(lastBlk.type)) {
              e.preventDefault();
              this._insertParagraphAfterBlock(lastBlk.id, false);
              return;
            }
          }
        }
      });

      surface.addEventListener("keydown", (e) => {
        if (e.target !== surface && e.target.closest?.('[data-atom="1"]')) return;
        if (e.isComposing || e.keyCode === 229) return;
        if (this._handleSlashMenuKeydown(e)) return;

        // 0. Ctrl+A 真正全选整篇文档（连续文本 + 全部表格/图表/图片/报表/KPI/封面等原子对象）
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
          e.preventDefault();
          this._selectAllDocument();
          return;
        }

        // 全选态下按 Backspace / Delete 一键清空文档全部文本与原子对象
        if (this._allSelected && (e.key === "Backspace" || e.key === "Delete")) {
          e.preventDefault();
          this._deleteDocSelectedScope({ isAll: true });
          return;
        }

        // 选中任意非文本原子对象（图片/图表/报表/形状/文本框/表格等）时按 Delete/Backspace 一键删除
        if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace")) {
          if (this._tryDeleteSelectedAtomOnKey(e)) return;
        }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
          this._clearSelectAll();
        }

        // 0.5 独立段落输入 --- 或 *** 回车自动转为水平分隔线（Word 风格，支持 Ctrl+Z 撤销）
        if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const rngE = this._getActiveRangeInSurface();
          const flowE = rngE && rngE.collapsed ? this._findFlowNode(rngE.startContainer, surface) : null;
          const bIdx = flowE ? (this.config?.blocks || []).findIndex((b) => b.id === flowE.dataset.blkId) : -1;
          if (bIdx >= 0 && this.config.blocks[bIdx].type === "paragraph") {
            const rawTrim = (flowE.textContent || "").replace(/\u00A0/g, " ").trim();
            if (/^(-{3,}|\*{3,})$/.test(rawTrim)) {
              e.preventDefault();
              this._pushUndo();
              const nextPId = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
              this.config.blocks.splice(
                bIdx,
                1,
                { id: this.config.blocks[bIdx].id, type: "divider" },
                { id: nextPId, type: "paragraph", text: "" }
              );
              this.selectedBlockId = nextPId;
              this.renderStage();
              const nextEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(nextPId)}"]`);
              if (nextEl) this._placeCaretInFlowNode(nextEl, true);
              this.syncToolbarUI();
              return;
            }
          }
        }

        // 1. Tab / Shift+Tab（对齐 Word：列表项行头或选中多行按 Tab 降级为下一级编号并随动缩进，Shift+Tab 向上提级；段中插入制表空格，绝不跳焦）
        if (e.key === "Tab") {
          e.preventDefault();
          const rng = this._getActiveRangeInSurface();
          const nodes = this._getSelectedFlowNodes();
          const isBlockIndent =
            e.shiftKey ||
            nodes.length > 1 ||
            (nodes.length === 1 && rng && rng.collapsed && this._isCaretAtStartOf(nodes[0], rng));
          if (isBlockIndent && nodes.length) {
            // 若在 0 级空列表项按 Shift+Tab，直接退出列表；其余执行逐级升降缩进并即时重算多级编号
            if (e.shiftKey && nodes.length === 1 && nodes[0].dataset.list) {
              const curBlk = this.config.blocks.find((b) => b.id === nodes[0].dataset.blkId);
              if (curBlk && Number(curBlk.indent || 0) === 0 && !this._extractCleanText(nodes[0]).trim()) {
                this._applyStyleToSelected({ listType: "" });
                this._refreshMultilevelNumbers(surface);
                return;
              }
            }
            this._applyStyleToSelected({ indentDelta: e.shiftKey ? -1 : 1 });
            this._refreshMultilevelNumbers(surface);
          } else {
            this._scheduleTypingUndoSnapshot();
            document.execCommand("insertText", false, "\u00A0\u00A0\u00A0\u00A0");
            this._saveSelection();
            this._syncBlocksFromSurface(surface);
          }
          return;
        }

        // 2. Enter（对齐 Word：Shift+Enter 段内软换行；选中原子块时直接在其下方新建普通正文；空子列表项先向上提级；标题与提示框末尾或空框按 Enter 自动切回干净正文 <p>）
        if (e.key === "Enter" && !e.shiftKey) {
          const selBlkNow = this.selectedBlock;
          const rng = this._getActiveRangeInSurface();
          const curFlow = this._findFlowNode(rng?.startContainer, surface);
          if (!curFlow && selBlkNow && !TEXT_FLOW_TYPES.has(selBlkNow.type)) {
            e.preventDefault();
            this._insertParagraphAfterBlock(selBlkNow.id, false);
            return;
          }
          if (curFlow && rng && rng.collapsed) {
            const curTxt = this._extractCleanText(curFlow).trim();
            if (curFlow.dataset.list && !curTxt) {
              e.preventDefault();
              const curBlk = this.config.blocks.find((b) => b.id === curFlow.dataset.blkId);
              if (curBlk && Number(curBlk.indent || 0) > 0) {
                this._applyStyleToSelected({ indentDelta: -1 });
                this._refreshMultilevelNumbers(surface);
              } else {
                this._applyStyleToSelected({ listType: "" });
              }
              return;
            }
            // 标题（H1-H4）或摘要高亮框（BLOCKQUOTE / callout）末尾或空框按回车：自动跳出并新建干净普通正文 <p>
            const isHeadingOrCallout = ["H1", "H2", "H3", "H4", "BLOCKQUOTE"].includes(curFlow.tagName);
            if (isHeadingOrCallout && (!curTxt || this._isCaretAtEndOf(curFlow, rng))) {
              e.preventDefault();
              this._pushUndo();
              if (curFlow.tagName === "BLOCKQUOTE" && !curTxt) {
                // 空提示框直接转为普通正文 <p>，不再克隆蓝条框
                const curBlk = this.config.blocks.find((b) => b.id === curFlow.dataset.blkId);
                if (curBlk) {
                  curBlk.type = "paragraph";
                  curBlk.text = "";
                  delete curBlk.html;
                  this.selectedBlockId = curBlk.id;
                  this.renderStage();
                  const pEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(curBlk.id)}"]`);
                  if (pEl) this._placeCaretInFlowNode(pEl, false);
                  this.syncToolbarUI();
                  this.renderProps();
                  return;
                }
              }
              const newId = `b_p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
              const p = document.createElement("p");
              p.className = "doc-flow-node";
              p.dataset.flow = "1";
              p.dataset.blkId = newId;
              p.dataset.empty = "1";
              p.style.cssText = this._textBlockStyleCss({ type: "paragraph", align: "left" });
              p.innerHTML = "<br>";
              curFlow.insertAdjacentElement("afterend", p);
              this.selectedBlockId = newId;
              this._placeCaretInFlowNode(p, false);
              this._syncBlocksFromSurface(surface);
              this.syncToolbarUI();
              this.renderProps();
              return;
            }
          }
          // 普通拆段或跨段选中回车：交由浏览器原生处理，下一帧规范化新段 ID 并同步模型
          this._pushUndo();
          requestAnimationFrame(() => {
            this._saveSelection();
            this._syncBlocksFromSurface(surface);
            this.syncToolbarUI();
          });
          return;
        }

        // 3. Backspace（对齐 Word：子列表项行头优先向上提级，0 级列表项行头退出列表，其余原生跨段无缝合并）
        if (e.key === "Backspace") {
          const rng = this._getActiveRangeInSurface();
          const curFlow = this._findFlowNode(rng?.startContainer, surface);
          if (curFlow && rng && rng.collapsed && this._isCaretAtStartOf(curFlow, rng)) {
            const curBlk = this.config.blocks.find((b) => b.id === curFlow.dataset.blkId);
            if (curFlow.tagName === "BLOCKQUOTE" && curBlk) {
              // 在摘要高亮框行头按 Backspace，直接降级转为普通正文段落
              e.preventDefault();
              this._pushUndo();
              curBlk.type = "paragraph";
              this.selectedBlockId = curBlk.id;
              this.renderStage();
              const pEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(curBlk.id)}"]`);
              if (pEl) this._placeCaretInFlowNode(pEl, false);
              this.syncToolbarUI();
              this.renderProps();
              return;
            }
            if (curFlow.dataset.list) {
              e.preventDefault();
              if (curBlk && Number(curBlk.indent || 0) > 0) {
                this._applyStyleToSelected({ indentDelta: -1 });
                this._refreshMultilevelNumbers(surface);
              } else {
                this._applyStyleToSelected({ listType: "" });
              }
              return;
            }
            if (curBlk && Number(curBlk.indent || 0) > 0) {
              e.preventDefault();
              this._applyStyleToSelected({ indentDelta: -1 });
              return;
            }
          }
          this._scheduleTypingUndoSnapshot();
          requestAnimationFrame(() => {
            this._saveSelection();
            this._syncBlocksFromSurface(surface);
          });
        }
      });
      stage.querySelectorAll("[data-atom-ins-after]").forEach((btn) => {
        btn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this._insertParagraphAfterBlock(btn.dataset.atomInsAfter, false);
        });
      });

      // Word 同款选字即时迷你浮动格式栏（抬起鼠标或键盘扩选后按选区坐标浮现）
      surface.addEventListener("mouseup", () => setTimeout(() => this._refreshMiniToolbar(), 20));
      surface.addEventListener("keyup", () => setTimeout(() => this._refreshMiniToolbar(), 20));
    }

    // 绑定文档内可视化控件的鼠标拖拽移动（浮上/沉下）与右下角鼠标拖拽调节大小（全 6 种 Word 环绕支持）
    this._bindDocWidgetDragResize(stage);

    // 封面原子块内部纸面直编同步（隔离外层连续表面事件，但放行 Ctrl+S/Z/Y 等全局快捷键）
    stage.querySelectorAll("[data-edit-cover]").forEach((ed) => {
      const bid = ed.dataset.editCover;
      const ck = ed.dataset.ck;
      ed.addEventListener("keydown", (ev) => {
        const k = ev.key.toLowerCase();
        if ((ev.ctrlKey || ev.metaKey) && ["s", "z", "y"].includes(k)) return;
        ev.stopPropagation();
      });
      ed.addEventListener("input", (ev) => {
        ev.stopPropagation();
        this._scheduleTypingUndoSnapshot();
        const blk = this.config.blocks.find((b) => b.id === bid);
        if (blk) blk[ck] = ed.innerText.replace(/\r/g, "");
        this._updateStatusBar();
      });
    });

    // 文本框与矢量形状内部文字直编同步（完整支持文字与整块双模式 Ctrl+C/X/V/D/A 与 Ctrl+Z/Y/S）
    stage.querySelectorAll("[data-edit-box]").forEach((ed) => {
      const bid = ed.dataset.editBox;
      ed.addEventListener("mousedown", (ev) => {
        ev.stopPropagation();
        this._selectDocBlockVisual(stage, bid, true);
        this.syncToolbarUI();
        this.renderProps();
      });
      ed.addEventListener("keydown", (ev) => {
        const k = ev.key.toLowerCase();
        if (ev.ctrlKey || ev.metaKey) {
          // 放行保存 / 撤销 / 重做交由全局处理
          if (["s", "z", "y"].includes(k)) return;
          // Ctrl+A 仅全选当前文本框/形状内部文字，不越界全选整篇文档
          if (k === "a") {
            ev.preventDefault();
            ev.stopPropagation();
            const sel = window.getSelection();
            const rng = document.createRange();
            rng.selectNodeContents(ed);
            sel?.removeAllRanges();
            sel?.addRange(rng);
            return;
          }
          // Ctrl+C / Ctrl+X / Ctrl+D：有文字选区时操作框内文字；无文字选区时放行全局复制/剪切/克隆整个文本框对象
          if (["c", "x", "d"].includes(k)) {
            const sel = window.getSelection();
            const hasTextSel = Boolean(sel && sel.rangeCount > 0 && !sel.isCollapsed && ed.contains(sel.anchorNode));
            if (k === "d" || !hasTextSel) return;
            // 复制/剪切框内文字时清掉内存与跨模板旧对象块，确保后续 Ctrl+V 粘贴的是刚复制的文字
            clearCrossTemplateClip();
            ev.stopPropagation();
            return;
          }
          // Ctrl+V 放行触发 paste 事件（由下方 paste 分流对象粘贴与文本粘贴）
          if (k === "v") {
            ev.stopPropagation();
            return;
          }
        }
        ev.stopPropagation();
      });
      ed.addEventListener("copy", (ev) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && ed.contains(sel.anchorNode)) {
          clearCrossTemplateClip();
          ev.stopPropagation();
        }
      });
      ed.addEventListener("cut", (ev) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && ed.contains(sel.anchorNode)) {
          clearCrossTemplateClip();
          ev.stopPropagation();
        }
      });
      ed.addEventListener("paste", (ev) => {
        const htmlS = ev.clipboardData?.getData("text/html") || "";
        const plainS = (ev.clipboardData?.getData("text/plain") || "").trim();
        const crossMem = readCrossTemplateClip();
        const hasDocObj =
          Boolean(ev.clipboardData?.getData("application/x-report-doc")) ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_DOC_TAG)?.blocks?.some((b) => !TEXT_FLOW_TYPES.has(b.type))) ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_RPT_TAG)?.kind === "widget") ||
          Boolean(decodeThClipFromHtml(htmlS, TH_CLIP_BI_TAG)?.widgets?.length) ||
          Boolean(
            crossMem?.tag === TH_CLIP_DOC_TAG &&
            crossMem?.payload?.blocks?.some((b) => !TEXT_FLOW_TYPES.has(b.type)) &&
            (!plainS || plainS === String(crossMem.payload.text || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          ) ||
          Boolean(
            crossMem?.tag === TH_CLIP_RPT_TAG &&
            crossMem?.payload?.kind === "widget" &&
            (!plainS || plainS === String(crossMem.payload.plainText || crossMem.payload.title || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          ) ||
          Boolean(
            crossMem?.tag === TH_CLIP_BI_TAG &&
            crossMem?.payload?.widgets?.length &&
            (!plainS || plainS === String(crossMem.payload.plainText || crossMem.payload.title || "").trim() || Date.now() - Number(crossMem.ts || 0) < 30_000)
          );
        ev.stopPropagation();
        ev.preventDefault();
        if (hasDocObj) {
          this._handleDocRichPaste(ev.clipboardData);
          return;
        }
        const plain = (ev.clipboardData?.getData("text/plain") || "").replace(/\r\n/g, "\n");
        this._scheduleTypingUndoSnapshot();
        document.execCommand("insertText", false, plain);
        const blk = this.config.blocks.find((b) => b.id === bid);
        if (blk) blk.text = htmlToPlainText(sanitizeInlineRichNode(ed));
        this._schedulePaginationReflow();
        this._updateStatusBar();
      });
      ed.addEventListener("input", (ev) => {
        ev.stopPropagation();
        this._scheduleTypingUndoSnapshot();
        const blk = this.config.blocks.find((b) => b.id === bid);
        if (blk) blk.text = htmlToPlainText(sanitizeInlineRichNode(ed));
        this._schedulePaginationReflow();
        this._updateStatusBar();
      });
    });

    // 绑定文档内静态表格单元格直接编辑 + 插删行列快捷按钮
    this._bindStaticTableEvents(stage);

    this._updateStatusBar();
    stage.querySelectorAll("[data-math-expr]").forEach((el) => {
      el.addEventListener("input", (ev) => {
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === el.dataset.mathExpr);
        if (blk) {
          this._scheduleTypingUndoSnapshot();
          blk.expr = el.textContent || "";
        }
      });
    });
    stage.querySelectorAll("[data-code-lang]").forEach((sel) => {
      sel.addEventListener("change", (ev) => {
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === sel.dataset.codeLang);
        if (blk) {
          this._pushUndo();
          blk.lang = sel.value || "python";
          this.renderStage();
        }
      });
    });
    stage.querySelectorAll("[data-code-src]").forEach((ta) => {
      ta.addEventListener("input", (ev) => {
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === ta.dataset.codeSrc);
        if (blk) {
          this._scheduleTypingUndoSnapshot();
          blk.code = ta.value;
        }
      });
    });
    stage.querySelectorAll("[data-code-pre]").forEach((pre) => {
      pre.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        this._editingCodeId = pre.dataset.codePre;
        this.renderStage();
      });
    });

    this._refreshMultilevelNumbers(this._getSurface());
    this._renderRuler();
    // 纸面实时渲染大屏可视化控件与嵌入报表，并在首帧、图片异步加载及控件挂载后自动按物理页高分页
    this._reflowPagination(true);
    if (this._savedStageScrollTop > 0) {
      stage.scrollTop = this._savedStageScrollTop;
      this._savedStageScrollTop = 0;
    }
    this._bindStageImageReflow(stage);
    this._mountLiveWidgetsAndReports(stage).then(() => {
      this._bindStageImageReflow(stage);
      this._schedulePaginationReflow();
    });
  }

  /** 监听纸面内所有异步加载图片：图片解码撑开真实高度后立即重排分页，防止后续段落被挤进页脚或下一页页眉 */
  _bindStageImageReflow(stage) {
    if (!stage) return;
    stage.querySelectorAll(".doc-paged-surface img").forEach((img) => {
      if (img.dataset.reflowBound === "1") return;
      img.dataset.reflowBound = "1";
      if (!img.complete) {
        const onDone = () => this._schedulePaginationReflow();
        img.addEventListener("load", onDone, { once: true });
        img.addEventListener("error", onDone, { once: true });
      }
    });
  }

  /** 绑定静态表格单元格直编、多模式鼠标拖选（矩形区域/单行多行/单列多列/整表）、批量快捷键与列宽拖拽 */
  _bindStaticTableEvents(stage) {
    this._activeStblCell = this._activeStblCell || null;
    let dragState = null; // { kind: "cell"|"row"|"col", bid, startR, startC, g, moved }

    const finishDrag = () => {
      if (!dragState) return;
      const doneBid = dragState.bid;
      const wasMoved = Boolean(dragState.moved);
      dragState = null;
      window.removeEventListener("mouseup", finishDrag);
      const doneBlk = this.config?.blocks?.find((b) => b.id === doneBid);
      const doneSel = doneBlk?.staticGrid && this._stblSel?.bid === doneBid ? this._getStblNormSel(doneBid, doneBlk.staticGrid) : null;
      if (doneSel && doneSel.mode === "table" && wasMoved) {
        if (document.activeElement?.closest?.("td[data-stbl-id]")) {
          try { document.activeElement.blur(); } catch { /* ignore */ }
        }
        this._stblSel = { bid: doneBid, r1: doneSel.r1, c1: doneSel.c1, r2: doneSel.r2, c2: doneSel.c2, mode: "table" };
        this._syncStblSelectionDOM(stage, doneBid);
        this._showStblTablePopup(doneBid);
        this.renderProps();
      } else {
        this._hideStblTablePopup();
      }
      if (this.formatBrushStyle) {
        this.selectedBlockId = doneBid;
        const brush = this.formatBrushStyle;
        if (!this.formatBrushLocked) {
          this._setDocFormatBrush(null, false);
        }
        this._applyStyleToSelected(brush);
      }
    };

    // 0. 文档静态表格内嵌单元格组件：鼠标按住拖拽跨单元格迁移；实时高亮拟拽进单元格；留在旧嵌入单元格内无动作、无响应
    stage.querySelectorAll(".doc-stbl-cell-widget[data-doc-cw-bid]").forEach((cwEl) => {
      cwEl.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 || ev.detail >= 2) return;
        if (ev.target.closest("button, .doc-stbl-col-resizer, .doc-stbl-row-resizer, .doc-stbl-row-sel, .doc-stbl-col-sel")) return;
        const srcBid = cwEl.dataset.docCwBid;
        const srcR0 = Number(cwEl.dataset.docCwR);
        const srcC0 = Number(cwEl.dataset.docCwC);
        const srcBlk = this.config?.blocks?.find((b) => b.id === srcBid);
        if (!srcBlk?.staticGrid) return;
        const srcMaster = this._resolveStblMasterCell(srcBlk.staticGrid, srcR0, srcC0);

        ev.preventDefault();
        ev.stopPropagation();
        this._selectDocBlockVisual(stage, srcBid);
        this._activeStblCell = { bid: srcBid, r: srcMaster.r, c: srcMaster.c };
        this._stblSel = { bid: srcBid, r1: srcMaster.r, c1: srcMaster.c, r2: srcMaster.r2, c2: srcMaster.c2, mode: "cell" };
        this._syncStblSelectionDOM(stage, srcBid);
        if (srcBlk?.staticGrid?.cells?.[`${srcMaster.r},${srcMaster.c}`]?.widget?.chartType === "image") {
          this._syncTableRibbonContext({ autoActivateImg: true });
        }

        const startX = ev.clientX;
        const startY = ev.clientY;
        const isFirstClick = ev.detail === 1;
        let moved = false;
        let pendingTarget = null;
        let lastHighlightTd = null;
        this._internalDocDragging = true;

        const clearDropHint = () => {
          if (lastHighlightTd) {
            lastHighlightTd.classList.remove("cw-drop-target");
            delete lastHighlightTd.dataset.dropHint;
            lastHighlightTd = null;
          }
          cwEl.classList.remove("is-cw-dragging");
          document.body.style.cursor = "";
        };

        const onMove = (mv) => {
          if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
          if (!moved) {
            moved = true;
            dismissInlineImageEditor();
          }
          const elUnder = document.elementFromPoint(mv.clientX, mv.clientY);
          const hitTd = elUnder?.closest?.("td[data-stbl-id]");
          if (!hitTd || !stage.contains(hitTd)) {
            clearDropHint();
            pendingTarget = null;
            return;
          }
          const dstBid = hitTd.dataset.stblId;
          const dstBlk = this.config?.blocks?.find((b) => b.id === dstBid);
          if (!dstBlk?.staticGrid) {
            clearDropHint();
            pendingTarget = null;
            return;
          }
          const dstMaster = this._resolveStblMasterCell(dstBlk.staticGrid, Number(hitTd.dataset.sr), Number(hitTd.dataset.sc));
          // 鼠标依然在旧嵌入单元格内：无动作、无高亮提示、无响应
          if (dstBid === srcBid && dstMaster.r === srcMaster.r && dstMaster.c === srcMaster.c) {
            clearDropHint();
            pendingTarget = null;
            return;
          }
          const dstTd =
            stage.querySelector(`td[data-stbl-id="${CSS.escape(dstBid)}"][data-sr="${dstMaster.r}"][data-sc="${dstMaster.c}"]`) ||
            hitTd;
          if (lastHighlightTd !== dstTd) {
            if (lastHighlightTd) {
              lastHighlightTd.classList.remove("cw-drop-target");
              delete lastHighlightTd.dataset.dropHint;
            }
            dstTd.classList.add("cw-drop-target");
            dstTd.dataset.dropHint = `移入 R${dstMaster.r + 1}C${dstMaster.c + 1}`;
            lastHighlightTd = dstTd;
          }
          cwEl.classList.add("is-cw-dragging");
          document.body.style.cursor = "grabbing";
          pendingTarget = { bid: dstBid, r: dstMaster.r, c: dstMaster.c };
        };

        const onUp = () => {
          this._internalDocDragging = false;
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          const finalTarget = pendingTarget;
          clearDropHint();
          if (!moved && !finalTarget) {
            if (isFirstClick) {
              this._startDocCellWidgetInlineEdit(srcBid, srcMaster.r, srcMaster.c);
            }
            return;
          }
          if (!finalTarget) return;
          if (finalTarget.bid === srcBid && finalTarget.r === srcMaster.r && finalTarget.c === srcMaster.c) return;
          this._moveStblCellWidget(srcBid, srcMaster.r, srcMaster.c, finalTarget.bid, finalTarget.r, finalTarget.c);
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 1. 单元格点击 / 跨格矩形拖选 / Shift+点击扩选 / 键盘批量操作
    stage.querySelectorAll("td[data-stbl-id]").forEach((td) => {
      const bid = td.dataset.stblId;
      const sr = Number(td.dataset.sr);
      const sc = Number(td.dataset.sc);
      const rs = Number(td.dataset.rs || 1);
      const cs = Number(td.dataset.cs || 1);

      td.addEventListener("mousedown", (ev) => {
        if (ev.target.closest(".doc-stbl-col-resizer, .doc-stbl-row-sel, .doc-stbl-col-sel")) return;
        if (ev.button === 0 && ev.target.closest(".doc-stbl-cell-widget")) return;
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk?.staticGrid) return;
        const g = blk.staticGrid;
        this._selectDocBlockVisual(stage, bid);
        this._activeStblCell = { bid, r: sr, c: sc };

        // 边框刷模式：左键单击任意单元格即按当前线型+线宽+笔颜色涂刷四边框线
        if (ev.button === 0 && this._tblBorderBrush) {
          ev.preventDefault();
          const rectB = this._expandStblRectForMerges(g, sr, sc, sr + rs - 1, sc + cs - 1);
          this._stblSel = { bid, ...rectB, mode: "cell" };
          const stKey = this._tblBdrStyle || "thin";
          const wVal = this._tblBdrWidth || "1px";
          const colVal = this._tblBdrColor || "#334155";
          this._execStaticTableAction(bid, "setBorder", `all|${colVal}|${stKey}|${wVal}`);
          return;
        }

        if (ev.button === 2) {
          // 右键落在已有选区内则保留多格/行列/整表选区
          const cur = this._stblSel && this._stblSel.bid === bid ? this._getStblNormSel(bid, g) : null;
          const inSel = cur && !(sr + rs - 1 < cur.r1 || sr > cur.r2 || sc + cs - 1 < cur.c1 || sc > cur.c2);
          if (!inSel) {
            const rect = this._expandStblRectForMerges(g, sr, sc, sr + rs - 1, sc + cs - 1);
            const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "cell");
            this._stblSel = { bid, ...rect, mode };
            this._syncStblSelectionDOM(stage, bid);
          }
          return;
        }
        if (ev.button !== 0) return;

        // 入口 2：整表已选中态下，按住表格任意单元格拖动即拖移整张表格跟随鼠标移动；轻点则退出全选进入该格编辑态
        const curWholeTbl =
          !ev.shiftKey &&
          this._stblSel &&
          this._stblSel.bid === bid &&
          this._getStblNormSel(bid, g).mode === "table";
        if (curWholeTbl) {
          const cardEl = td.closest(".doc-atom-block[data-blk-id]");
          if (cardEl) {
            ev.preventDefault();
            this._startDocTableDrag(stage, blk, cardEl, ev, {
              threshold: 5,
              onClickWithoutDrag: () => {
                const rect0 = this._expandStblRectForMerges(g, sr, sc, sr + rs - 1, sc + cs - 1);
                const mode0 = this._inferStblSelMode(g, rect0.r1, rect0.c1, rect0.r2, rect0.c2, "cell");
                this._stblSel = { bid, ...rect0, mode: mode0 };
                this._hideStblTablePopup();
                this._syncStblSelectionDOM(stage, bid);
                try { td.focus(); } catch { /* ignore */ }
              },
            });
            return;
          }
        }

        if (ev.shiftKey && this._stblSel && this._stblSel.bid === bid) {
          ev.preventDefault();
          this._savedStblRange = null;
          const minR = Math.min(this._stblSel.r1, sr);
          const minC = Math.min(this._stblSel.c1, sc);
          const maxR = Math.max(this._stblSel.r1, sr + rs - 1);
          const maxC = Math.max(this._stblSel.c1, sc + cs - 1);
          const rect = this._expandStblRectForMerges(g, minR, minC, maxR, maxC);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "cell");
          this._stblSel = { bid, ...rect, mode };
          try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
          this._syncStblSelectionDOM(stage, bid);
          if (mode === "table") {
            this._showStblTablePopup(bid);
            this.renderProps();
          } else {
            this._hideStblTablePopup();
          }
          return;
        }

        if (this._savedStblRange && (this._savedStblRange.bid !== bid || this._savedStblRange.sr !== sr || this._savedStblRange.sc !== sc)) {
          this._savedStblRange = null;
        }
        const rect0 = this._expandStblRectForMerges(g, sr, sc, sr + rs - 1, sc + cs - 1);
        const mode0 = this._inferStblSelMode(g, rect0.r1, rect0.c1, rect0.r2, rect0.c2, "cell");
        this._stblSel = { bid, ...rect0, mode: mode0 };
        this._hideStblTablePopup();
        this._syncStblSelectionDOM(stage, bid);
        this._syncTableRibbonContext();
        dragState = { kind: "cell", bid, startR: rect0.r1, startC: rect0.c1, startR2: rect0.r2, startC2: rect0.c2, g, moved: false };
        window.addEventListener("mouseup", finishDrag);
      });

      td.addEventListener("mouseenter", (ev) => {
        if (!dragState || dragState.bid !== bid) return;
        if (!(ev.buttons & 1)) {
          finishDrag();
          return;
        }
        const g = dragState.g;
        if (dragState.kind === "cell") {
          if (sr !== dragState.startR || sc !== dragState.startC) {
            dragState.moved = true;
            this._savedStblRange = null;
            try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
            if (document.activeElement?.closest?.("td[data-stbl-id]")) {
              try { document.activeElement.blur(); } catch { /* ignore */ }
            }
          }
          const minR = Math.min(dragState.startR, sr);
          const minC = Math.min(dragState.startC, sc);
          const maxR = Math.max(dragState.startR2 ?? dragState.startR, sr + rs - 1);
          const maxC = Math.max(dragState.startC2 ?? dragState.startC, sc + cs - 1);
          const rect = this._expandStblRectForMerges(g, minR, minC, maxR, maxC);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "cell");
          this._stblSel = { bid, ...rect, mode };
          this._syncStblSelectionDOM(stage, bid);
        } else if (dragState.kind === "row") {
          this._savedStblRange = null;
          const rect = this._expandStblRectForMerges(g, dragState.startR, 0, sr + rs - 1, g.cols - 1);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "row");
          this._stblSel = { bid, ...rect, mode };
          this._syncStblSelectionDOM(stage, bid);
        } else if (dragState.kind === "col") {
          this._savedStblRange = null;
          const rect = this._expandStblRectForMerges(g, 0, dragState.startC, g.rows - 1, sc + cs - 1);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "col");
          this._stblSel = { bid, ...rect, mode };
          this._syncStblSelectionDOM(stage, bid);
        }
      });

      td.addEventListener("focus", () => {
        this.selectedBlockId = bid;
        this._activeStblCell = { bid, r: sr, c: sc };
        this._syncTableRibbonContext();
      });

      td.addEventListener("keydown", (ev) => {
        const k = ev.key.toLowerCase();
        // 单元格内 Ctrl+A 仅全选当前单元格文本（跳过热区控件），绝不越界全选整篇文档
        if ((ev.ctrlKey || ev.metaKey) && k === "a") {
          ev.preventDefault();
          ev.stopPropagation();
          const contentNodes = [...td.childNodes].filter(
            (n) =>
              !(
                n.nodeType === 1 &&
                (n.classList?.contains("doc-stbl-row-sel") ||
                  n.classList?.contains("doc-stbl-col-sel") ||
                  n.classList?.contains("doc-stbl-col-resizer"))
              )
          );
          if (contentNodes.length) {
            const sel = window.getSelection();
            const rng = document.createRange();
            rng.setStartBefore(contentNodes[0]);
            rng.setEndAfter(contentNodes[contentNodes.length - 1]);
            sel?.removeAllRanges();
            sel?.addRange(rng);
            this._savedStblRange = { bid, sr, sc, td, range: rng.cloneRange() };
          }
          return;
        }
        // 放行 Ctrl+S / Ctrl+Z / Ctrl+Y / Ctrl+B / Ctrl+I / Ctrl+U 交由全局保存、撤销与格式引擎处理
        if ((ev.ctrlKey || ev.metaKey) && ["s", "z", "y", "b", "i", "u"].includes(k)) return;
        const blkK = this.config?.blocks?.find((b) => b.id === bid);
        const s = this._stblSel && this._stblSel.bid === bid ? (blkK?.staticGrid ? this._getStblNormSel(bid, blkK.staticGrid) : this._stblSel) : null;
        const isMultiSel = Boolean(s && (s.mode !== "cell" || s.r1 !== s.r2 || s.c1 !== s.c2));
        if (s?.mode === "table" && (ev.key === "Delete" || ev.key === "Backspace")) {
          ev.preventDefault();
          ev.stopPropagation();
          if (this.locked) { showToast("当前文档已锁定，无法删除表格", "warn"); return; }
          const hasData = Object.values(blkK?.staticGrid?.cells || {}).some((c) => String(c?.value || "").trim() !== "");
          const doDel = () => {
            this._execStaticTableAction(bid, "delTable");
            showToast("已删除表格（按 Ctrl+Z 可撤销）", "info");
          };
          if (hasData && this.ctx?.confirmDanger) {
            this.ctx.confirmDanger("删除表格", "当前表格包含内容，确认删除整张表格？", doDel);
          } else {
            doDel();
          }
          return;
        }
        if (isMultiSel && (ev.key === "Delete" || ev.key === "Backspace")) {
          ev.preventDefault();
          ev.stopPropagation();
          this._execStaticTableAction(bid, "clearCells");
          return;
        }
        if (isMultiSel && (ev.ctrlKey || ev.metaKey) && k === "c") {
          ev.preventDefault();
          ev.stopPropagation();
          this._execStaticTableAction(bid, "copyCells");
          return;
        }
        if (isMultiSel && (ev.ctrlKey || ev.metaKey) && k === "x") {
          ev.preventDefault();
          ev.stopPropagation();
          this._execStaticTableAction(bid, "cutCells");
          return;
        }
        if (s?.mode === "table" && (ev.ctrlKey || ev.metaKey) && k === "v") {
          ev.preventDefault();
          ev.stopPropagation();
          this._execStaticTableAction(bid, "pasteCells");
          return;
        }
        ev.stopPropagation();
        // 单元格已为空时阻止 Backspace 穿透外层 contenteditable 误删整张表格
        if (ev.key === "Backspace" && !isMultiSel) {
          const parsedNow = this._extractStblTdContent(td);
          if (!parsedNow.text && !parsedNow.html) {
            ev.preventDefault();
            return;
          }
        }
        // Word 原生 Alt+Shift+↑ / ↓：在静态表格中整行上下交换移动（含行高与选区保持）
        if (ev.altKey && ev.shiftKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
          const blkNow = this.config?.blocks?.find((b) => b.id === bid);
          const gNow = blkNow?.staticGrid;
          if (gNow && !(gNow.merges && gNow.merges.length)) {
            const dir = ev.key === "ArrowUp" ? -1 : 1;
            const targetR = sr + dir;
            if (targetR >= 0 && targetR < gNow.rows) {
              ev.preventDefault();
              this._pushUndo();
              for (let cc = 0; cc < gNow.cols; cc++) {
                const k1 = `${sr},${cc}`;
                const k2 = `${targetR},${cc}`;
                const tmp = gNow.cells[k1];
                gNow.cells[k1] = gNow.cells[k2];
                gNow.cells[k2] = tmp;
              }
              if (gNow.rowHeights) {
                const h1 = gNow.rowHeights[String(sr)];
                const h2 = gNow.rowHeights[String(targetR)];
                if (h2 !== undefined) gNow.rowHeights[String(sr)] = h2; else delete gNow.rowHeights[String(sr)];
                if (h1 !== undefined) gNow.rowHeights[String(targetR)] = h1; else delete gNow.rowHeights[String(targetR)];
              }
              this._activeStblCell = { bid, r: targetR, c: sc };
              this._stblSel = { bid, r1: targetR, c1: 0, r2: targetR, c2: gNow.cols - 1, mode: "row" };
              this.renderStage();
              requestAnimationFrame(() => {
                const stg = document.getElementById("docStageViewport");
                const movedTd = stg?.querySelector(`td[data-stbl-id="${CSS.escape(bid)}"][data-sr="${targetR}"][data-sc="${sc}"]`);
                movedTd?.focus();
              });
              return;
            }
          }
        }
        // 单行单元格内按 ArrowUp / ArrowDown 直接跨行跳到上/下相邻格；首行向上或末行向下自动跳出表格进入相邻正文段落
        if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
          const plainTxt = (this._extractStblTdContent(td).text || "");
          if (!plainTxt.includes("\n")) {
            const dir = ev.key === "ArrowUp" ? -1 : 1;
            const rs = Math.max(1, Number(td.getAttribute("rowspan") || 1));
            const nextR = dir > 0 ? (sr + rs) : (sr - 1);
            let targetTd = stage.querySelector(`td[data-stbl-id="${CSS.escape(bid)}"][data-sr="${nextR}"][data-sc="${sc}"]`);
            if (!targetTd && nextR >= 0) {
              // 兼容跨合并单元格：寻找覆盖 (nextR, sc) 的主格
              const candTds = stage.querySelectorAll(`td[data-stbl-id="${CSS.escape(bid)}"]`);
              for (const ctd of candTds) {
                const cr = Number(ctd.dataset.sr);
                const cc = Number(ctd.dataset.sc);
                const crs = Math.max(1, Number(ctd.getAttribute("rowspan") || 1));
                const ccs = Math.max(1, Number(ctd.getAttribute("colspan") || 1));
                if (nextR >= cr && nextR < cr + crs && sc >= cc && sc < cc + ccs) {
                  targetTd = ctd;
                  break;
                }
              }
            }
            if (targetTd) {
              ev.preventDefault();
              const tr = Number(targetTd.dataset.sr);
              const tc = Number(targetTd.dataset.sc);
              targetTd.focus();
              this._activeStblCell = { bid, r: tr, c: tc };
              this._stblSel = { bid, r1: tr, c1: tc, r2: tr, c2: tc, mode: "cell" };
              this._syncStblSelectionDOM(stage, bid);
              this._syncTableRibbonContext();
              return;
            }
            // 首行向上 / 末行向下：跳出表格进入相邻正文段落并隐藏表工具栏
            const blocksArr = this.config?.blocks || [];
            const bPos = blocksArr.findIndex((b) => b.id === bid);
            if (bPos >= 0) {
              let destBlk = null;
              for (let i = bPos + dir; i >= 0 && i < blocksArr.length; i += dir) {
                if (TEXT_FLOW_TYPES.has(blocksArr[i].type)) { destBlk = blocksArr[i]; break; }
              }
              if (destBlk) {
                ev.preventDefault();
                const flowEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(destBlk.id)}"]`);
                if (flowEl) {
                  this._clearAtomSelectionVisual(stage);
                  this.selectedBlockId = destBlk.id;
                  this._placeCaretInFlowNode(flowEl, dir < 0);
                  this.syncToolbarUI();
                  this.renderProps();
                  return;
                }
              }
            }
          }
        }
        if (ev.key === "Tab") {
          ev.preventDefault();
          const allTds = [...stage.querySelectorAll(`td[data-stbl-id="${CSS.escape(bid)}"]`)];
          const curIdx = allTds.indexOf(td);
          const nextTd = allTds[ev.shiftKey ? curIdx - 1 : curIdx + 1];
          if (nextTd) {
            nextTd.focus();
            const nr = Number(nextTd.dataset.sr);
            const nc = Number(nextTd.dataset.sc);
            this._activeStblCell = { bid, r: nr, c: nc };
            this._stblSel = { bid, r1: nr, c1: nc, r2: nr, c2: nc, mode: "cell" };
            this._syncStblSelectionDOM(stage, bid);
            this._syncTableRibbonContext();
            const sel = window.getSelection();
            const rng = document.createRange();
            // 将光标折叠在首个非控制手柄文本节点处，避免落到 resizer/行选热区之后
            const contentNodes = [...nextTd.childNodes].filter(
              (n) => n.nodeType === 3 || !n.classList?.contains("doc-stbl-col-resizer") && !n.classList?.contains("doc-stbl-row-resizer") && !n.classList?.contains("doc-stbl-row-sel") && !n.classList?.contains("doc-stbl-col-sel")
            );
            if (contentNodes.length) {
              rng.setStartAfter(contentNodes[contentNodes.length - 1]);
            } else {
              rng.setStart(nextTd, 0);
            }
            rng.collapse(true);
            sel?.removeAllRanges();
            sel?.addRange(rng);
          } else if (!ev.shiftKey && curIdx === allTds.length - 1) {
            // Word 同款：表格最后一格按 Tab 自动表尾新增一行并聚焦到新行第一格
            const blkNow = this.config?.blocks?.find((b) => b.id === bid);
            if (blkNow?.staticGrid) {
              const newRowIdx = blkNow.staticGrid.rows;
              this._stblSel = { bid, r1: sr, c1: sc, r2: sr, c2: sc, mode: "cell" };
              this._execStaticTableAction(bid, "addRowBelow");
              requestAnimationFrame(() => {
                const stg = document.getElementById("docStageViewport");
                const firstNewTd = stg?.querySelector(`td[data-stbl-id="${CSS.escape(bid)}"][data-sr="${newRowIdx}"][data-sc="0"]`);
                if (firstNewTd) {
                  firstNewTd.focus();
                  this._activeStblCell = { bid, r: newRowIdx, c: 0 };
                  this._stblSel = { bid, r1: newRowIdx, c1: 0, r2: newRowIdx, c2: 0, mode: "cell" };
                  this._syncStblSelectionDOM(stg, bid);
                }
              });
            }
          }
        }
      });

      td.addEventListener("copy", (ev) => {
        const s = window.getSelection()?.toString() || "";
        if (s) ev.stopPropagation();
      });

      td.addEventListener("paste", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        const plain = (ev.clipboardData?.getData("text/plain") || "").replace(/\r\n/g, "\n");
        // 若粘贴的是多行或多列 TSV 矩阵，按矩阵写入相邻单元格（不足自动扩行列）
        if (plain.includes("\t") || plain.includes("\n")) {
          const blk = this.config?.blocks?.find((b) => b.id === bid);
          if (blk?.staticGrid) {
            const g = blk.staticGrid;
            const lines = plain.replace(/\n$/, "").split("\n").map((ln) => ln.split("\t"));
            const maxC = Math.max(1, ...lines.map((r) => r.length));
            this._pushUndo();
            if (sr + lines.length > g.rows) g.rows = sr + lines.length;
            if (sc + maxC > g.cols) g.cols = sc + maxC;
            lines.forEach((rowVals, ri) => {
              rowVals.forEach((v, ci) => {
                const kk = `${sr + ri},${sc + ci}`;
                const prev = g.cells[kk] || { style: { border: true } };
                g.cells[kk] = { ...prev, display: v, value: v };
                delete g.cells[kk].html;
              });
            });
            blk.columns = Array.from({ length: g.cols }, (_, ci) => g.cells[`0,${ci}`]?.display || "");
            blk.maxRows = g.rows;
            this.renderStage();
            return;
          }
        }
        document.execCommand("insertText", false, plain);
      });

      const syncTdToModel = () => {
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk || !blk.staticGrid) return;
        const parsed = this._extractStblTdContent(td);
        const k = `${sr},${sc}`;
        const prev = blk.staticGrid.cells[k] || { style: { border: true } };
        const txt = String(parsed.text || "");
        if (prev.formula && txt.trim() === String(prev.display || "").trim()) return;
        const nextCell = { ...prev, display: txt, value: txt };
        if (txt.trim().startsWith("=")) {
          nextCell.formula = txt.trim().toUpperCase();
        } else {
          delete nextCell.formula;
        }
        // 保留 <sup>/<sub>/行内样式等真实富文本，纯文本则清除历史旧 html
        if (parsed.html) nextCell.html = parsed.html;
        else delete nextCell.html;
        blk.staticGrid.cells[k] = nextCell;
        if (sr === 0) {
          blk.columns = Array.from({ length: blk.staticGrid.cols || 1 }, (_, ci) => (blk.staticGrid.cells[`0,${ci}`]?.display) || "");
        }
      };

      td.addEventListener("compositionstart", () => { this._isComposing = true; });
      td.addEventListener("compositionend", () => {
        this._isComposing = false;
        this._scheduleTypingUndoSnapshot();
        syncTdToModel();
        this._schedulePaginationReflow();
        this._updateStatusBar();
      });

      td.addEventListener("input", (ev) => {
        ev.stopPropagation();
        if (this._isComposing || ev.isComposing) return;
        this._scheduleTypingUndoSnapshot();
        syncTdToModel();
        this._schedulePaginationReflow();
        this._updateStatusBar();
      });

      td.addEventListener("blur", () => {
        syncTdToModel();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (blk?.staticGrid && Object.values(blk.staticGrid.cells || {}).some((c) => c?.formula)) {
          const before = JSON.stringify(Object.entries(blk.staticGrid.cells).map(([k, v]) => [k, v?.display]));
          this._recalcStaticTableFormulas(blk);
          const after = JSON.stringify(Object.entries(blk.staticGrid.cells).map(([k, v]) => [k, v?.display]));
          if (before !== after) {
            this._patchStaticTableDOM(bid);
          }
        }
      });
    });

    // 2. 左侧行选热区：单击选中整行，向下/上拖拽或 Shift+点击选中多行，右键弹出专属行菜单（保留多行选区）
    stage.querySelectorAll("[data-stbl-rowsel]").forEach((el) => {
      const bid = el.dataset.stblRowselBid;
      const rIdx = Number(el.dataset.stblRowsel);
      el.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 && ev.button !== 2) return;
        ev.preventDefault();
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk?.staticGrid) return;
        const g = blk.staticGrid;
        this._selectDocBlockVisual(stage, bid);
        this._activeStblCell = { bid, r: rIdx, c: 0 };
        const cur = this._stblSel && this._stblSel.bid === bid ? this._getStblNormSel(bid, g) : null;
        if (ev.button === 2 && cur && ((cur.mode === "row" && rIdx >= cur.r1 && rIdx <= cur.r2) || cur.mode === "table")) {
          // 右键落在已选多行或整表内时保留选区
        } else if (ev.button === 0 && ev.shiftKey && this._stblSel?.bid === bid) {
          const rect = this._expandStblRectForMerges(g, this._stblSel.r1, 0, rIdx, g.cols - 1);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "row");
          this._stblSel = { bid, ...rect, mode };
        } else {
          const rect = this._expandStblRectForMerges(g, rIdx, 0, rIdx, g.cols - 1);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "row");
          this._stblSel = { bid, ...rect, mode };
        }
        this._syncStblSelectionDOM(stage, bid);
        this._syncTableRibbonContext();
        if (ev.button === 0 && this._stblSel?.mode === "table") {
          this._showStblTablePopup(bid);
          this.renderProps();
        }
        if (ev.button === 0) {
          dragState = { kind: "row", bid, startR: rIdx, startC: 0, g, moved: true };
          window.addEventListener("mouseup", finishDrag);
        }
      });
      el.addEventListener("mouseenter", (ev) => {
        if (!dragState || dragState.kind !== "row" || dragState.bid !== bid) return;
        if (!(ev.buttons & 1)) { finishDrag(); return; }
        const rect = this._expandStblRectForMerges(dragState.g, dragState.startR, 0, rIdx, dragState.g.cols - 1);
        const mode = this._inferStblSelMode(dragState.g, rect.r1, rect.c1, rect.r2, rect.c2, "row");
        this._stblSel = { bid, ...rect, mode };
        this._syncStblSelectionDOM(stage, bid);
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        const cur = blk?.staticGrid && this._stblSel?.bid === bid ? this._getStblNormSel(bid, blk.staticGrid) : null;
        this._showStaticTableContextMenu(ev.clientX, ev.clientY, bid, cur?.mode === "table" ? "table" : "row");
      });
    });

    // 3. 顶部列选热区：单击选中整列，向左/右拖拽或 Shift+点击选中多列，右键弹出专属列菜单（保留多列选区）
    stage.querySelectorAll("[data-stbl-colsel]").forEach((el) => {
      const bid = el.dataset.stblColselBid;
      const cIdx = Number(el.dataset.stblColsel);
      el.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 && ev.button !== 2) return;
        ev.preventDefault();
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk?.staticGrid) return;
        const g = blk.staticGrid;
        this._selectDocBlockVisual(stage, bid);
        this._activeStblCell = { bid, r: 0, c: cIdx };
        const cur = this._stblSel && this._stblSel.bid === bid ? this._getStblNormSel(bid, g) : null;
        if (ev.button === 2 && cur && ((cur.mode === "col" && cIdx >= cur.c1 && cIdx <= cur.c2) || cur.mode === "table")) {
          // 右键落在已选多列或整表内时保留选区
        } else if (ev.button === 0 && ev.shiftKey && this._stblSel?.bid === bid) {
          const rect = this._expandStblRectForMerges(g, 0, this._stblSel.c1, g.rows - 1, cIdx);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "col");
          this._stblSel = { bid, ...rect, mode };
        } else {
          const rect = this._expandStblRectForMerges(g, 0, cIdx, g.rows - 1, cIdx);
          const mode = this._inferStblSelMode(g, rect.r1, rect.c1, rect.r2, rect.c2, "col");
          this._stblSel = { bid, ...rect, mode };
        }
        this._syncStblSelectionDOM(stage, bid);
        this._syncTableRibbonContext();
        if (ev.button === 0 && this._stblSel?.mode === "table") {
          this._showStblTablePopup(bid);
          this.renderProps();
        }
        if (ev.button === 0) {
          dragState = { kind: "col", bid, startR: 0, startC: cIdx, g, moved: true };
          window.addEventListener("mouseup", finishDrag);
        }
      });
      el.addEventListener("mouseenter", (ev) => {
        if (!dragState || dragState.kind !== "col" || dragState.bid !== bid) return;
        if (!(ev.buttons & 1)) { finishDrag(); return; }
        const rect = this._expandStblRectForMerges(dragState.g, 0, dragState.startC, dragState.g.rows - 1, cIdx);
        const mode = this._inferStblSelMode(dragState.g, rect.r1, rect.c1, rect.r2, rect.c2, "col");
        this._stblSel = { bid, ...rect, mode };
        this._syncStblSelectionDOM(stage, bid);
      });
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        const cur = blk?.staticGrid && this._stblSel?.bid === bid ? this._getStblNormSel(bid, blk.staticGrid) : null;
        this._showStaticTableContextMenu(ev.clientX, ev.clientY, bid, cur?.mode === "table" ? "table" : "col");
      });
    });

    // 4. 左上角标一键全选整表 & 按住拖动跟随鼠标移动（无论何种布局模式均支持；右键弹出专属整表菜单）
    stage.querySelectorAll("[data-stbl-all]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 && ev.button !== 2) return;
        ev.preventDefault();
        ev.stopPropagation();
        const bid = btn.dataset.stblAll;
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk?.staticGrid) return;
        if (document.activeElement?.closest?.("td[data-stbl-id]")) {
          try { document.activeElement.blur(); } catch { /* ignore */ }
        }
        this._selectDocBlockVisual(stage, bid);
        this._activeStblCell = { bid, r: 0, c: 0 };
        this._stblSel = { bid, r1: 0, c1: 0, r2: blk.staticGrid.rows - 1, c2: blk.staticGrid.cols - 1, mode: "table" };
        this._syncStblSelectionDOM(stage, bid);
        this._syncTableRibbonContext();
        if (ev.button === 0) {
          const cardEl = btn.closest(".doc-atom-block[data-blk-id]");
          if (cardEl) {
            this._startDocTableDrag(stage, blk, cardEl, ev, {
              threshold: 4,
              onClickWithoutDrag: () => {
                this._showStblTablePopup(bid);
                this.renderProps();
              },
            });
          } else {
            this._showStblTablePopup(bid);
            this.renderProps();
          }
        } else {
          this._hideStblTablePopup();
        }
      });
      btn.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._showStaticTableContextMenu(ev.clientX, ev.clientY, btn.dataset.stblAll, "table");
      });
    });

    // 5. 表格顶部 Word 上下文工具条按钮与四大弹出面板（文字色/底色/9宫格对齐/选区边框）
    stage.querySelectorAll("[data-stbl-act]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const act = btn.dataset.stblAct;
        const bid = btn.dataset.stblBid;
        this._execStaticTableAction(bid, act);
      });
    });
    stage.querySelectorAll("[data-stbl-pop]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._openStblPopover(btn.dataset.stblPop, btn.dataset.stblBid, btn);
      });
    });

    // 6. 静态表格列分隔线拖拽调整列宽（Word 风格：在当前列与右邻列间联动分配，总宽恒定 100%、永不出横向滚动条；双击均分各列宽）
    stage.querySelectorAll("[data-stbl-resize-col]").forEach((h) => {
      h.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._execStaticTableAction(h.dataset.stblResizeBid, "distCols");
      });
      h.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const bid = h.dataset.stblResizeBid;
        const cIdx = Number(h.dataset.stblResizeCol);
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        const tbl = h.closest("table");
        if (!blk?.staticGrid || !tbl) return;
        const g = blk.staticGrid;
        if (cIdx < 0 || cIdx >= g.cols - 1) return;
        this._pushUndo();
        const zoomVal = this.zoom || 1;
        const colsEls = [...tbl.querySelectorAll("colgroup > col")];
        const firstRowTds = [...tbl.querySelectorAll("tr[data-stbl-row='0'] > td")];
        const baseWs = Array.from({ length: g.cols }, (_, ci) => {
          const el = colsEls[ci] || firstRowTds[ci];
          const w = el ? el.getBoundingClientRect().width / zoomVal : 100;
          return Math.max(36, Math.round(w));
        });
        const totalW = baseWs.reduce((a, b) => a + b, 0) || 1;
        const pairSum = baseWs[cIdx] + baseWs[cIdx + 1];
        const startX = ev.clientX;
        g.colWidths = g.colWidths || {};
        baseWs.forEach((w, ci) => { g.colWidths[String(ci)] = w; });
        const onMove = (mv) => {
          const dx = (mv.clientX - startX) / zoomVal;
          const minCol = 36;
          const nextL = Math.max(minCol, Math.min(pairSum - minCol, Math.round(baseWs[cIdx] + dx)));
          const nextR = Math.max(minCol, pairSum - nextL);
          g.colWidths[String(cIdx)] = nextL;
          g.colWidths[String(cIdx + 1)] = nextR;
          if (colsEls[cIdx]) colsEls[cIdx].style.width = `${((nextL / totalW) * 100).toFixed(4)}%`;
          if (colsEls[cIdx + 1]) colsEls[cIdx + 1].style.width = `${((nextR / totalW) * 100).toFixed(4)}%`;
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.renderStage();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 7. 静态表格单行底边拖拽调整行高
    stage.querySelectorAll("[data-stbl-rresize-row]").forEach((h) => {
      h.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const bid = h.dataset.stblRresizeBid;
        const rIdx = Number(h.dataset.stblRresizeRow);
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        const tr = h.closest("tr");
        if (!blk?.staticGrid || !tr) return;
        this._pushUndo();
        const startY = ev.clientY;
        const startH = tr.getBoundingClientRect().height / (this.zoom || 1);
        blk.staticGrid.rowHeights = blk.staticGrid.rowHeights || {};
        const onMove = (mv) => {
          const nh = Math.max(22, Math.min(360, Math.round(startH + (mv.clientY - startY) / (this.zoom || 1))));
          blk.staticGrid.rowHeights[String(rIdx)] = nh;
          tr.style.height = `${nh}px`;
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.renderStage();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 8. 静态表格悬停快捷 + 按钮（表尾加行 / 表右加列）
    stage.querySelectorAll("[data-stbl-qadd]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const bid = btn.dataset.stblQbid;
        const kind = btn.dataset.stblQadd;
        const blk = this.config?.blocks?.find((b) => b.id === bid);
        if (!blk?.staticGrid) return;
        const g = blk.staticGrid;
        this._stblSel = { bid, r1: g.rows - 1, c1: g.cols - 1, r2: g.rows - 1, c2: g.cols - 1, mode: "cell" };
        this._execStaticTableAction(bid, kind === "col" ? "addColRight" : "addRowBelow");
      });
    });

    if (this._stblSel?.bid) {
      this._syncStblSelectionDOM(stage, this._stblSel.bid);
    }
  }

  /** 打开文档审阅批注弹窗（支持查看、追加、删除批注） */
  _openCommentModal(blkId) {
    if (this.locked) { showToast("当前文档已锁定，无法编辑批注", "warn"); return; }
    const blk = this.config?.blocks?.find((b) => b.id === blkId) || this.selectedBlock;
    if (!blk) {
      showToast("请先选中一个段落或对象", "warn");
      return;
    }
    blk.comments = Array.isArray(blk.comments) ? blk.comments : [];
    const old = document.getElementById("docCommentModal");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.id = "docCommentModal";
    wrap.className = "modal-backdrop open";
    const renderList = () => {
      const listEl = wrap.querySelector("#docCmtList");
      if (!listEl) return;
      if (!blk.comments.length) {
        listEl.innerHTML = `<div class="empty-tip" style="padding:12px 0;">暂无审阅批注</div>`;
        return;
      }
      listEl.innerHTML = blk.comments
        .map((c, i) => `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:6px 8px;border:1px solid var(--border-color);border-radius:5px;margin-bottom:6px;background:var(--bg-subtle);">
          <div style="flex:1;min-width:0;">
            <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:2px;"><b>${esc(c.author || "审阅人")}</b> · ${esc(c.time || "")}</div>
            <div style="font-size:12.5px;white-space:pre-wrap;word-break:break-word;">${esc(c.text || "")}</div>
          </div>
          <button type="button" class="btn btn-xs btn-danger" data-del-cmt="${i}" title="删除批注">✕</button>
        </div>`)
        .join("");
      listEl.querySelectorAll("[data-del-cmt]").forEach((b) => {
        b.addEventListener("click", () => {
          this._pushUndo();
          blk.comments.splice(Number(b.dataset.delCmt), 1);
          renderList();
          this.renderStage();
        });
      });
    };
    wrap.innerHTML = `<div class="modal-card" style="width:420px;max-width:92vw;">
      <div class="modal-head">
        <span>审阅批注 · ${esc(blk.type.toUpperCase())}</span>
        <button type="button" class="btn btn-xs" id="btnCloseCmtModal">✕</button>
      </div>
      <div class="modal-body" style="padding:10px 12px;">
        <div id="docCmtList" style="max-height:220px;overflow-y:auto;margin-bottom:8px;"></div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          <textarea class="ctrl-input" id="docCmtInput" rows="2" placeholder="输入审阅批注内容..." style="height:auto;"></textarea>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="btn btn-xs" id="btnCancelCmtModal">关闭</button>
            <button type="button" class="btn btn-xs btn-primary" id="btnAddCmtConfirm">添加批注</button>
          </div>
        </div>
      </div>
    </div>`;
    document.body.appendChild(wrap);
    renderList();
    const close = () => wrap.remove();
    wrap.querySelector("#btnCloseCmtModal")?.addEventListener("click", close);
    wrap.querySelector("#btnCancelCmtModal")?.addEventListener("click", close);
    wrap.addEventListener("mousedown", (ev) => { if (ev.target === wrap) close(); });
    wrap.querySelector("#btnAddCmtConfirm")?.addEventListener("click", () => {
      const txt = (wrap.querySelector("#docCmtInput")?.value || "").trim();
      if (!txt) return;
      this._pushUndo();
      const now = new Date();
      const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      blk.comments.push({ author: "审阅人", text: txt, time: ts });
      wrap.querySelector("#docCmtInput").value = "";
      renderList();
      this.renderStage();
      showToast("批注已添加", "ok");
    });
    wrap.querySelector("#docCmtInput")?.focus();
  }

  /** 渲染文档顶部水平标尺（精确 cm 刻度 + 左右页边距拖拽手柄 + 首行缩进游标） */
  _renderRuler() {
    const host = document.getElementById("docRulerBar");
    if (!host || !this.config || host.classList.contains("is-hidden")) return;
    const pg = this.config.page;
    const m = this._resolvePageMetrics(pg);
    const z = this.zoom || 1;
    const trackW = Math.round(m.wPx * z);
    const leftPx = Math.round(m.padLeftPx * z);
    const rightPx = Math.round(m.padRightPx * z);
    const cmPx = 37.795 * z;
    const cmCnt = Math.floor(m.wMm / 10);

    let ticks = "";
    for (let i = 1; i <= cmCnt * 2; i++) {
      const x = Math.round((i * 0.5) * cmPx);
      if (x >= trackW - 2) break;
      const isMajor = i % 2 === 0;
      ticks += `<span class="doc-ruler-tick ${isMajor ? "major" : "minor"}" style="left:${x}px;"></span>`;
      if (isMajor) {
        ticks += `<span class="doc-ruler-num mono" style="left:${x}px;">${i / 2}</span>`;
      }
    }

    const blk = this.selectedBlock;
    const firstIndEm = Number(blk?.firstLineIndent || 0);
    const hangIndEm = Number(blk?.hangingIndent || 0);
    const indLvl = Number(blk?.indent || 0);
    const rulerSig = `${trackW}|${leftPx}|${rightPx}|${firstIndEm}|${hangIndEm}|${indLvl}|${z}`;
    if (host.dataset.rulerSig === rulerSig && host.firstElementChild) return;
    host.dataset.rulerSig = rulerSig;
    const firstIndPx = Math.min(trackW - rightPx - 8, leftPx + Math.round(firstIndEm * 13.5 * z));
    const hangIndPx = Math.min(trackW - rightPx - 8, leftPx + Math.round((indLvl * 24 + hangIndEm * 13.5) * z));

    host.innerHTML = `<div class="doc-ruler-track" style="width:${trackW}px;">
      <div class="doc-ruler-margin is-left" style="width:${leftPx}px;"></div>
      <div class="doc-ruler-margin is-right" style="width:${rightPx}px;"></div>
      <div class="doc-ruler-ticks">${ticks}</div>
      <div class="doc-ruler-handle" data-ruler-drag="left" style="left:${leftPx}px;" title="拖拽调整左边距 (${m.mLeft}mm)"></div>
      <div class="doc-ruler-handle" data-ruler-drag="right" style="left:${trackW - rightPx}px;" title="拖拽调整右边距 (${m.mRight}mm)"></div>
      <div class="doc-ruler-first-indent" data-ruler-drag="first" style="left:${firstIndPx}px;" title="拖拽调整当前段首行缩进 (${firstIndEm}em)"></div>
      <div class="doc-ruler-hang-indent" data-ruler-drag="hanging" style="left:${hangIndPx}px;" title="拖拽调整当前段悬挂缩进 (${hangIndEm}em)"></div>
    </div>`;

    host.querySelectorAll("[data-ruler-drag]").forEach((h) => {
      h.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const kind = h.dataset.rulerDrag;
        const startX = e.clientX;
        const origLeft = m.mLeft;
        const origRight = m.mRight;
        const origFirst = firstIndEm;
        const origHang = hangIndEm;
        this._pushUndo();

        const onMove = (mv) => {
          const dxMm = (mv.clientX - startX) / (3.7795 * z);
          if (kind === "left") {
            const nv = Math.max(8, Math.min(60, Math.round(origLeft + dxMm)));
            pg.marginLeftMm = nv;
            h.style.left = `${Math.round(nv * 3.7795 * z)}px`;
          } else if (kind === "right") {
            const nv = Math.max(8, Math.min(60, Math.round(origRight - dxMm)));
            pg.marginRightMm = nv;
            h.style.left = `${trackW - Math.round(nv * 3.7795 * z)}px`;
          } else if (kind === "first" && this.selectedBlock && TEXT_FLOW_TYPES.has(this.selectedBlock.type)) {
            const dEm = (mv.clientX - startX) / (13.5 * z);
            const nv = Math.max(0, Math.min(4, Math.round((origFirst + dEm) * 2) / 2));
            this.selectedBlock.firstLineIndent = nv;
            if (nv > 0) this.selectedBlock.hangingIndent = 0;
            h.style.left = `${leftPx + Math.round(nv * 13.5 * z)}px`;
            const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(this.selectedBlock.id)}"]`);
            if (el) el.style.cssText = this._textBlockStyleCss(this.selectedBlock);
          } else if (kind === "hanging" && this.selectedBlock && TEXT_FLOW_TYPES.has(this.selectedBlock.type)) {
            const dEm = (mv.clientX - startX) / (13.5 * z);
            const nv = Math.max(0, Math.min(4, Math.round((origHang + dEm) * 2) / 2));
            this.selectedBlock.hangingIndent = nv;
            if (nv > 0) this.selectedBlock.firstLineIndent = 0;
            h.style.left = `${leftPx + Math.round((Number(this.selectedBlock.indent || 0) * 24 + nv * 13.5) * z)}px`;
            const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(this.selectedBlock.id)}"]`);
            if (el) el.style.cssText = this._textBlockStyleCss(this.selectedBlock);
          }
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          if (kind === "left" || kind === "right") {
            this.renderStage();
            this.renderProps();
          } else {
            this.syncToolbarUI();
            this._schedulePaginationReflow();
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 标尺点击空白刻度区新增制表位（Tab Stops），双击标记移除
    const trackEl = host.querySelector(".doc-ruler-track");
    const renderTabStops = () => {
      trackEl?.querySelectorAll(".doc-ruler-tabstop").forEach((n) => n.remove());
      const stops = Array.isArray(pg.tabStops) ? pg.tabStops : [];
      stops.forEach((mmVal, sIdx) => {
        const px = Math.round(mmVal * 3.7795 * z);
        if (px <= leftPx || px >= trackW - rightPx) return;
        const mark = document.createElement("span");
        mark.className = "doc-ruler-tabstop";
        mark.style.left = `${px}px`;
        mark.title = `制表位 ${mmVal}mm（双击删除）`;
        mark.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          pg.tabStops.splice(sIdx, 1);
          renderTabStops();
        });
        trackEl?.appendChild(mark);
      });
    };
    renderTabStops();
    trackEl?.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-ruler-drag], .doc-ruler-tabstop")) return;
      const rect = trackEl.getBoundingClientRect();
      const relX = ev.clientX - rect.left;
      if (relX <= leftPx + 4 || relX >= trackW - rightPx - 4) return;
      const mmVal = Math.round(relX / (3.7795 * z));
      pg.tabStops = Array.isArray(pg.tabStops) ? pg.tabStops : [];
      if (!pg.tabStops.some((v) => Math.abs(v - mmVal) <= 2)) {
        pg.tabStops.push(mmVal);
        pg.tabStops.sort((a, b) => a - b);
        renderTabStops();
        showToast(`已在标尺 ${mmVal}mm 处添加制表位（双击可移除）`, "info");
      }
    });
  }

  /** 计算当前显示模式（分割分页 / 合并连页）下的纸张几何参数，确保正文严守页眉/页脚安全边界 */
  _getLayoutGeometry(pg) {
    const m = this._resolvePageMetrics(pg);
    const editingHf = Boolean(this.hfEditMode);
    // 页眉顶边距纸边 hdrTopGapPx，自身高约 28px，再留 10px 呼吸留白 => 顶部正文起点至少为 hdrTopGapPx + 38px
    // 页脚底边距纸边 ftrBottomGapPx，自身高约 28px，再留 10px 呼吸留白 => 底部正文止点距纸底至少 ftrBottomGapPx + 38px
    const showHeaderArea = Boolean(pg?.showHeader || editingHf);
    const showFooterArea = Boolean(pg?.showFooter || editingHf);
    const safeTop = showHeaderArea ? Math.max(m.padTopPx, m.hdrTopGapPx + 38) : m.padTopPx;
    const safeBottom = showFooterArea ? Math.max(m.padBottomPx, m.ftrBottomGapPx + 38) : m.padBottomPx;
    const bodyH = Math.max(140, m.minHPx - safeTop - safeBottom);
    if (this.compactPages && !editingHf) {
      const padTop = 6;
      const padBottom = 6;
      const pageH = bodyH + padTop + padBottom;
      return {
        m,
        bodyH,
        pageH,
        pageGap: 0,
        stride: pageH,
        padTop,
        padBottom,
        sheetPadTop: padTop,
        sheetPadBottom: padBottom,
      };
    }
    const pageH = m.minHPx;
    const pageGap = 20;
    return {
      m,
      bodyH,
      pageH,
      pageGap,
      stride: pageH + pageGap,
      padTop: safeTop,
      padBottom: safeBottom,
      sheetPadTop: m.padTopPx,
      sheetPadBottom: m.padBottomPx,
    };
  }

  /** 双击两页纸之间的空白缝隙：在“合并连页显示（隐藏空白）”与“分割显示（显示空白）”间切换 */
  _toggleCompactPages() {
    const stage = document.getElementById("docStageViewport");
    const prevScroll = stage ? stage.scrollTop : 0;
    this.compactPages = !this.compactPages;
    if (this.compactPages && this.hfEditMode) {
      this._exitHfEditMode();
    }
    const pagesStage = stage?.querySelector(".doc-pages-stage");
    if (pagesStage && this.config) {
      const geo = this._getLayoutGeometry(this.config.page);
      pagesStage.classList.toggle("is-compact-pages", this.compactPages);
      const surface = pagesStage.querySelector(".doc-paged-surface");
      if (surface) surface.style.top = `${geo.padTop}px`;
      const fbLayer = pagesStage.querySelector(".doc-float-back-layer");
      if (fbLayer) fbLayer.style.top = `${geo.padTop}px`;
      const drawLayer = pagesStage.querySelector(".doc-shape-draw-layer");
      if (drawLayer) drawLayer.style.top = `${geo.padTop}px`;
      this._reflowPagination(true);
    if (this._savedStageScrollTop > 0) {
      stage.scrollTop = this._savedStageScrollTop;
      this._savedStageScrollTop = 0;
    }
    } else {
      this.renderStage();
    }
    if (stage) stage.scrollTop = Math.max(0, prevScroll);
    showToast(this.compactPages ? "已合并页面显示（双击分页线恢复分割）" : "已分割页面显示（双击页间缝隙合并）", "info");
  }

  /** 按页码格式（arabic / roman / upperRoman / lowerRoman / chinese / dash）转换页码数字 */
  _formatPageNumber(num, fmt = "arabic") {
    const n = Math.max(1, Math.floor(Number(num) || 1));
    if (fmt === "roman" || fmt === "upperRoman" || fmt === "lowerRoman") {
      const vals = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
      let x = n, out = "";
      for (const [v, sym] of vals) {
        while (x >= v) { out += sym; x -= v; }
      }
      return fmt === "lowerRoman" ? out.toLowerCase() : out;
    }
    if (fmt === "chinese" || fmt === "zh") {
      const d = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
      if (n < 10) return d[n];
      if (n < 20) return `十${n % 10 === 0 ? "" : d[n % 10]}`;
      if (n < 100) return `${d[Math.floor(n / 10)]}十${n % 10 === 0 ? "" : d[n % 10]}`;
      return String(n).split("").map((ch) => d[Number(ch)] || ch).join("");
    }
    if (fmt === "dash") return `- ${n} -`;
    return String(n);
  }

  /** 生成 N 张严格按物理高度渲染的独立纸张背景 HTML（每页独立水印、页眉、页脚与动态页码 &P/&N） */
  _buildPageBackdropHtml(totalPages, pg, m, editingHf) {
    const geo = this._getLayoutGeometry(pg);
    const startNo = Math.max(1, Number(pg.pageNumberStart || 1));
    const pnFmt = pg.pageNumFormat || "arabic";
    const hdrDisplayRight = pg.headerRight || (!pg.headerLeft && !pg.headerCenter && !pg.headerText ? (this.currentDoc?.name || "") : "");
    const hfEditableAttr = editingHf ? 'contenteditable="true" spellcheck="false"' : "";
    const hdrCenterW = Math.min(82, Math.max(14, Number(pg.headerCenterWidth || 34)));
    const ftrCenterW = Math.min(82, Math.max(14, Number(pg.footerCenterWidth || 34)));
    const hdrCss = `--hf-center:${hdrCenterW}%;font-size:${Number(pg.headerFontSize || 11)}px;color:${esc(pg.headerColor || "var(--text-tertiary)")};margin-top:-${Math.max(0, m.padTopPx - m.hdrTopGapPx)}px;`;
    const ftrCss = `--hf-center:${ftrCenterW}%;font-size:${Number(pg.footerFontSize || 11)}px;color:${esc(pg.footerColor || "var(--text-tertiary)")};margin-bottom:-${Math.max(0, m.padBottomPx - m.ftrBottomGapPx)}px;`;
    const wmHtml = pg.watermarkText ? `<div class="doc-paper-wm"><span>${esc(pg.watermarkText)}</span></div>` : "";
    const bgCss = pg.pageBg ? `background:${pg.pageBg};` : "";
    const sheetStyle = `width:${m.wPx}px;height:${geo.pageH}px;padding:${geo.sheetPadTop}px ${m.padRightPx}px ${geo.sheetPadBottom}px ${m.padLeftPx}px;${bgCss}`;
    const gapTip = this.compactPages ? "双击显示空白（分割页面）" : "双击隐藏空白（合并页面）";

    const sheets = [];
    const total = Math.max(1, totalPages);
    for (let pi = 0; pi < total; pi++) {
      const curNo = startNo + pi;
      const fmtCur = this._formatPageNumber(curNo, pnFmt);
      const fmtTot = this._formatPageNumber(totalPages, pnFmt);
      const fmtSlot = (raw) => {
        const s = String(raw || "");
        if (editingHf) return esc(s);
        return esc(s.replaceAll("&P", fmtCur).replaceAll("&N", fmtTot));
      };
      const skipFirst = pi === 0 && Boolean(pg.differentFirstPage) && !editingHf;
      const showH = !skipFirst && (pg.showHeader || editingHf);
      const showF = !skipFirst && (pg.showFooter || editingHf);
      const isEvenPage = Boolean(pg.differentOddEven) && curNo % 2 === 0;
      const pageTag = totalPages > 1 ? ` · 第 ${curNo} 页${isEvenPage ? "（偶数页）" : ""}` : "";

      const hLKey = isEvenPage ? "evenHeaderLeft" : "headerLeft";
      const hCKey = isEvenPage ? "evenHeaderCenter" : "headerCenter";
      const hRKey = isEvenPage ? "evenHeaderRight" : "headerRight";
      const fLKey = isEvenPage ? "evenFooterLeft" : "footerLeft";
      const fCKey = isEvenPage ? "evenFooterCenter" : "footerCenter";
      const fRKey = isEvenPage ? "evenFooterRight" : "footerRight";

      const hasEvenH = isEvenPage && Boolean(pg.evenHeaderLeft || pg.evenHeaderCenter || pg.evenHeaderRight);
      const hasEvenF = isEvenPage && Boolean(pg.evenFooterLeft || pg.evenFooterCenter || pg.evenFooterRight);
      const valHL = isEvenPage ? (hasEvenH ? pg.evenHeaderLeft : hdrDisplayRight) : pg.headerLeft;
      const valHC = isEvenPage ? (hasEvenH ? pg.evenHeaderCenter : pg.headerCenter) : pg.headerCenter;
      const valHR = isEvenPage ? (hasEvenH ? pg.evenHeaderRight : pg.headerLeft) : (editingHf ? pg.headerRight : hdrDisplayRight);
      const valFL = isEvenPage ? (hasEvenF ? pg.evenFooterLeft : pg.footerRight) : pg.footerLeft;
      const valFC = isEvenPage ? (hasEvenF ? pg.evenFooterCenter : pg.footerCenter) : pg.footerCenter;
      const valFR = isEvenPage ? (hasEvenF ? pg.evenFooterRight : pg.footerLeft) : pg.footerRight;

      const hdrHtml = showH
        ? `<div class="doc-hf-zone is-header ${pg.headerBorder === false ? "no-border" : ""}" data-hf-zone="header" style="${hdrCss}${!pg.showHeader ? "opacity:0.45;" : ""}" title="${editingHf ? "页眉编辑区" : "双击编辑页眉"}">
            <span class="doc-hf-tag">页眉${pageTag}${pg.differentFirstPage && pi === 0 ? "（首页不显示）" : ""}${!pg.showHeader ? "（已隐藏）" : ""}</span>
            <div class="doc-hf-slot slot-left" ${hfEditableAttr} data-hf-slot="${hLKey}" data-ph="左侧页眉">${fmtSlot(editingHf && isEvenPage ? pg[hLKey] : valHL)}</div>
            <div class="doc-hf-slot slot-center" ${hfEditableAttr} data-hf-slot="${hCKey}" data-ph="居中页眉">${fmtSlot(editingHf && isEvenPage ? pg[hCKey] : valHC)}</div>
            <div class="doc-hf-slot slot-right" ${hfEditableAttr} data-hf-slot="${hRKey}" data-ph="右侧页眉">${fmtSlot(editingHf && isEvenPage ? pg[hRKey] : valHR)}</div>
            <div class="doc-hf-resizer is-left" data-hf-resize="header" data-hf-side="left" title="拖拽调整三栏宽度（中栏始终居中，双击恢复均分）"></div>
            <div class="doc-hf-resizer is-right" data-hf-resize="header" data-hf-side="right" title="拖拽调整三栏宽度（中栏始终居中，双击恢复均分）"></div>
          </div>`
        : `<div style="height:1px;"></div>`;
      const ftrHtml = showF
        ? `<div class="doc-hf-zone is-footer ${pg.footerBorder === false ? "no-border" : ""}" data-hf-zone="footer" style="${ftrCss}${!pg.showFooter ? "opacity:0.45;" : ""}" title="${editingHf ? "页脚编辑区" : "双击编辑页脚"}">
            <span class="doc-hf-tag">页脚${pageTag}${pg.differentFirstPage && pi === 0 ? "（首页不显示）" : ""}${!pg.showFooter ? "（已隐藏）" : ""}</span>
            <div class="doc-hf-slot slot-left" ${hfEditableAttr} data-hf-slot="${fLKey}" data-ph="左侧页脚">${fmtSlot(editingHf && isEvenPage ? pg[fLKey] : valFL)}</div>
            <div class="doc-hf-slot slot-center" ${hfEditableAttr} data-hf-slot="${fCKey}" data-ph="居中页脚 / 页码">${fmtSlot(editingHf && isEvenPage ? pg[fCKey] : valFC)}</div>
            <div class="doc-hf-slot slot-right" ${hfEditableAttr} data-hf-slot="${fRKey}" data-ph="右侧页脚">${fmtSlot(editingHf && isEvenPage ? pg[fRKey] : valFR)}</div>
            <div class="doc-hf-resizer is-left" data-hf-resize="footer" data-hf-side="left" title="拖拽调整三栏宽度（中栏始终居中，双击恢复均分）"></div>
            <div class="doc-hf-resizer is-right" data-hf-resize="footer" data-hf-side="right" title="拖拽调整三栏宽度（中栏始终居中，双击恢复均分）"></div>
          </div>`
        : `<div style="height:1px;"></div>`;

      sheets.push(`<div class="doc-page-sheet ${pg.showPageBorder ? "has-page-border" : ""}" data-page-idx="${pi}" style="${sheetStyle}">${wmHtml}${hdrHtml}${ftrHtml}</div>`);
    }
    return sheets.join("");
  }

  /** 生成位于顶层（z-index: 35，高于正文层）的页间双击切换热区，支持双击两页中间任意位置合并/分割显示 */
  _buildPageGapOverlaysHtml(totalPages, pg) {
    const total = Math.max(1, totalPages);
    if (total <= 1) return "";
    const geo = this._getLayoutGeometry(pg);
    const gapTip = this.compactPages ? "双击显示空白（分割页面）" : "双击隐藏空白（合并页面）";
    const items = [];
    for (let pi = 0; pi < total - 1; pi++) {
      const gapTop = this.compactPages
        ? (pi + 1) * geo.pageH - 5
        : (pi + 1) * geo.pageH + pi * geo.pageGap;
      const gapH = this.compactPages ? 10 : geo.pageGap;
      items.push(
        `<div class="doc-page-gap-toggle" data-gap-after="${pi}" data-tip="${gapTip}" title="${gapTip}" style="top:${gapTop}px;height:${gapH}px;"></div>`
      );
    }
    return items.join("");
  }

  /** 为多页纸张背景上的页间缝隙与全部页眉/页脚绑定双击交互与多页实时同步 */
  _bindPageBackdropHfEvents(stage, editingHf) {
    stage.querySelectorAll(".doc-page-gap-toggle").forEach((gapEl) => {
      gapEl.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._toggleCompactPages();
      });
    });
    stage.querySelectorAll(".doc-hf-zone").forEach((zEl) => {
      zEl.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        const zone = zEl.dataset.hfZone || "header";
        if (editingHf) return; // 编辑态下允许双击框内文字正常选词
        ev.preventDefault();
        const sheetEl = zEl.closest(".doc-page-sheet");
        const pageIdx = sheetEl ? Number(sheetEl.dataset.pageIdx) : null;
        const slotEl = ev.target.closest("[data-hf-slot]");
        this._enterHfEditMode(zone, slotEl?.dataset.hfSlot || "", Number.isFinite(pageIdx) ? pageIdx : null);
      });
    });

    const paperBody = stage.querySelector(".doc-paper-body");
    if (!editingHf && stage.dataset.hfBackdropBound !== "1") {
      stage.dataset.hfBackdropBound = "1";
      // 点击纸张正文区底部空白（末块之下）时，若末块为非文本原子块自动在末尾追加普通空白段落并点亮光标；若末块已是正文则直接落光标
      stage.addEventListener("mousedown", (ev) => {
        if (this.hfEditMode || this.locked) return;
        if (ev.button !== 0 || ev.detail > 1) return;
        if (ev.target?.closest?.('.doc-hf-zone, [data-atom="1"], .doc-flow-node, .doc-page-gap-toggle, button, input, select, textarea')) return;
        const surfaceEl = this._getSurface();
        const blocks = this.config?.blocks || [];
        if (!surfaceEl || !blocks.length) return;
        const lastEl = surfaceEl.lastElementChild;
        const lastRect = lastEl?.getBoundingClientRect?.();
        if (lastRect && ev.clientY >= lastRect.bottom - 2) {
          const lastBlk = blocks[blocks.length - 1];
          ev.preventDefault();
          if (lastBlk && !TEXT_FLOW_TYPES.has(lastBlk.type)) {
            this._insertParagraphAfterBlock(lastBlk.id, false);
          } else if (lastEl?.matches?.(".doc-flow-node")) {
            this.selectedBlockId = lastBlk.id;
            this._placeCaretInFlowNode(lastEl, true);
            this.syncToolbarUI();
          }
        }
      });
      // 兜底：即使用户双击在正文透明层覆盖到的纸张上下留白页眉/页脚带（或页眉/页脚暂未显式显示），同样自动进入直编
      paperBody?.addEventListener("dblclick", (ev) => {
        if (ev.target?.closest?.('[data-atom="1"]')) return;
        const geo = this._getLayoutGeometry(this.config?.page);
        const topMarginBand = Math.max(24, geo.sheetPadTop || 56);
        const botMarginBand = Math.max(24, geo.sheetPadBottom || 56);
        const sheets = [...stage.querySelectorAll(".doc-page-sheet")];
        for (const sh of sheets) {
          const r = sh.getBoundingClientRect();
          if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) continue;
          const relY = ev.clientY - r.top;
          const zone = relY <= topMarginBand ? "header" : (r.bottom - ev.clientY <= botMarginBand ? "footer" : "");
          if (zone) {
            ev.preventDefault();
            ev.stopPropagation();
            const pageIdx = Number(sh.dataset.pageIdx);
            this._enterHfEditMode(zone, "", Number.isFinite(pageIdx) ? pageIdx : null);
            return;
          }
        }
      });
      return;
    }

    paperBody?.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._exitHfEditMode();
    });
    stage.querySelectorAll("[data-hf-slot]").forEach((sl) => {
      const key = sl.dataset.hfSlot || "";
      sl.addEventListener("focus", () => {
        this._activeHfKey = key;
        this.hfEditMode = /header/i.test(key) ? "header" : "footer";
        document.getElementById("btnDocEditHeader")?.classList.toggle("btn-active", this.hfEditMode === "header");
        document.getElementById("btnDocEditFooter")?.classList.toggle("btn-active", this.hfEditMode === "footer");
      });
      sl.addEventListener("input", () => {
        this._scheduleTypingUndoSnapshot();
        const val = sl.innerText.replace(/\r/g, "");
        this.config.page[key] = val;
        this._syncPageLegacyStrings(this.config.page);
        // 同步到其余各页对应的页眉/页脚栏位
        stage.querySelectorAll(`[data-hf-slot="${key}"]`).forEach((other) => {
          if (other !== sl) other.innerText = val;
        });
        const inp = document.getElementById(`dp_${key}`);
        if (inp && document.activeElement !== inp) inp.value = val;
      });
      sl.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); this._exitHfEditMode(); }
      });
    });

    // 页眉/页脚三栏对称拖拽调宽：拖动左或右分隔线，对称调整中栏与左右两栏宽度，保证中栏始终几何居中
    const applyCenterPct = (zoneType, pct) => {
      const clamped = Math.round(Math.min(82, Math.max(14, pct)));
      const prop = zoneType === "header" ? "headerCenterWidth" : "footerCenterWidth";
      this.config.page[prop] = clamped;
      stage.querySelectorAll(`.doc-hf-zone[data-hf-zone="${zoneType}"]`).forEach((z) => {
        z.style.setProperty("--hf-center", `${clamped}%`);
      });
      return clamped;
    };
    stage.querySelectorAll(".doc-hf-resizer").forEach((handle) => {
      handle.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const zoneType = handle.dataset.hfResize === "header" ? "header" : "footer";
        this._pushUndo();
        applyCenterPct(zoneType, 34);
      });
      handle.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const zoneEl = handle.closest(".doc-hf-zone");
        if (!zoneEl) return;
        const zoneType = handle.dataset.hfResize === "header" ? "header" : "footer";
        const side = handle.dataset.hfSide === "left" ? "left" : "right";
        const prop = zoneType === "header" ? "headerCenterWidth" : "footerCenterWidth";
        const rect = zoneEl.getBoundingClientRect();
        const zoneW = Math.max(160, rect.width);
        const startX = ev.clientX;
        const startPct = Math.min(82, Math.max(14, Number(this.config?.page?.[prop] || 34)));
        let curPct = startPct;
        handle.classList.add("dragging");
        try { handle.setPointerCapture(ev.pointerId); } catch {}

        const badge = document.createElement("div");
        badge.className = "doc-hf-resize-badge";
        const updateBadge = (pct, cx, cy) => {
          const sidePct = Math.round(((100 - pct) / 2) * 10) / 10;
          badge.textContent = `左 ${sidePct}% · 中 ${pct}% · 右 ${sidePct}%`;
          badge.style.left = `${Math.round(Math.min(window.innerWidth - 170, Math.max(8, cx - 76)))}px`;
          badge.style.top = `${Math.round(Math.max(8, cy - 34))}px`;
        };
        document.body.appendChild(badge);
        updateBadge(startPct, ev.clientX, rect.top);

        const onMove = (mev) => {
          const dx = mev.clientX - startX;
          // 拖左侧手柄向左（dx<0）对称拓宽中栏，拖右侧手柄向右（dx>0）对称拓宽中栏
          const deltaPct = ((side === "left" ? -dx : dx) * 2 / zoneW) * 100;
          curPct = applyCenterPct(zoneType, startPct + deltaPct);
          updateBadge(curPct, mev.clientX, rect.top);
        };
        const onUp = () => {
          handle.classList.remove("dragging");
          badge.remove();
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (curPct !== startPct) {
            this._pushUndo();
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    });
  }

  /** 根据块元素当前纵向坐标实时更新底栏所在页码 */
  _updateCurrentPageFromEl(el) {
    if (!el || !this.config) return;
    const { stride } = this._getLayoutGeometry(this.config.page);
    const nextPg = Math.min(Math.max(1, this._totalPages || 1), Math.max(1, Math.floor((el.offsetTop || 0) / stride) + 1));
    if (nextPg !== this._currentPageNum) {
      this._currentPageNum = nextPg;
      this._updateStatusBar();
    }
  }

  _schedulePaginationReflow() {
    if (this._pageReflowRaf) cancelAnimationFrame(this._pageReflowRaf);
    this._pageReflowRaf = requestAnimationFrame(() => {
      this._pageReflowRaf = 0;
      this._reflowPagination(false);
    });
  }

  /** 实时自动分页引擎：严格按每页物理版心高度推挤溢出内容到下一页，同时保持单一连续编辑流零抖动 */
  _reflowPagination(forceRebuildBackdrop = false) {
    const stage = document.getElementById("docStageViewport");
    const pagesStage = stage?.querySelector(".doc-pages-stage");
    const backdrop = stage?.querySelector(".doc-pages-backdrop");
    const surface = stage?.querySelector(".doc-paged-surface");
    if (!pagesStage || !backdrop || !surface || !this.config) return;

    const pg = this.config.page;
    const { m, bodyH, pageH, pageGap, stride, padTop } = this._getLayoutGeometry(pg);
    const blkTypeMap = new Map((this.config.blocks || []).map((b) => [b.id, b.type]));

    // 0. 同步正文容器及顶层浮层起点，确保页眉显隐/编辑态切换后始终避开页眉安全区
    surface.style.top = `${padTop}px`;
    const fbLayer = pagesStage.querySelector(".doc-float-back-layer");
    if (fbLayer) fbLayer.style.top = `${padTop}px`;
    const drawLayer = pagesStage.querySelector(".doc-shape-draw-layer");
    if (drawLayer) drawLayer.style.top = `${padTop}px`;

    // 1. 清除上次分页附加的 margin-top 补偿（精确恢复原有 spaceBefore 段前距）
    const children = [...surface.children];
    children.forEach((el) => {
      if (el.dataset.pgPush === "1") {
        if (el.dataset.origMt !== undefined) {
          el.style.marginTop = el.dataset.origMt;
          delete el.dataset.origMt;
        } else {
          el.style.removeProperty("margin-top");
        }
        delete el.dataset.pgPush;
      }
    });

    // 闭环推挤工具：保留原 margin-top 并二次回读 offsetTop 补齐外边距塌陷残差，保证元素精准落于 targetTop
    const pushToTop = (el, targetTop) => {
      const curTop = el.offsetTop;
      const need = targetTop - curTop;
      if (need <= 0.5) return;
      if (el.dataset.pgPush !== "1") {
        el.dataset.origMt = el.style.marginTop || "";
      }
      const baseMt = parseFloat(window.getComputedStyle(el).marginTop) || 0;
      let nextMt = Math.ceil(baseMt + need);
      el.style.marginTop = `${nextMt}px`;
      el.dataset.pgPush = "1";
      const residual = targetTop - el.offsetTop;
      if (residual > 0.5) {
        nextMt = Math.ceil(nextMt + residual);
        el.style.marginTop = `${nextMt}px`;
      }
    };

    // 2. 逐块测量自然高度：超出本页版心底线、落入页眉禁区或遇到分页符/封面时，精准推挤到下一页正文第一行
    let pageIdx = 0;
    let countOnPage = 0;
    let forceBreakBeforeNext = false;
    let curSelPage = 1;

    const blkObjMap = new Map((this.config.blocks || []).map((b) => [b.id, b]));
    for (let ci = 0; ci < children.length; ci++) {
      const el = children[ci];
      if (el.classList.contains("is-float-front") || el.classList.contains("is-float-back")) continue;
      const bid = el.dataset.blkId || "";
      const bType = blkTypeMap.get(bid) || "";
      const blkObj = blkObjMap.get(bid);

      if (forceBreakBeforeNext || (blkObj?.pageBreakBefore && countOnPage > 0)) {
        pageIdx++;
        countOnPage = 0;
        forceBreakBeforeNext = false;
        pushToTop(el, pageIdx * stride);
      }

      // 保护：若前一块跨页/超界推进了 pageIdx，导致当前块起点落在上一页页脚、页缝或本页页眉禁区，强制推齐至本页正文顶线
      const pageStart = pageIdx * stride;
      if (el.offsetTop < pageStart - 0.5) {
        pushToTop(el, pageStart);
        countOnPage = 0;
      }

      const elTop = el.offsetTop;
      const elH = el.offsetHeight || 22;
      const pageBottom = pageIdx * stride + bodyH;

      // Word 孤行控制（Keep with Next）：标题绝不孤零零留在页底，确保至少能带着下一块首行一起显示，否则提前推至下一页
      let keepWithNextExtra = 0;
      if (bType === "heading") {
        for (let nj = ci + 1; nj < children.length; nj++) {
          const nxt = children[nj];
          if (nxt.classList.contains("is-float-front") || nxt.classList.contains("is-float-back")) continue;
          const nType = blkTypeMap.get(nxt.dataset.blkId || "") || "";
          if (nType !== "pagebreak" && nType !== "section_break") {
            keepWithNextExtra = Math.min(44, Math.max(20, nxt.offsetHeight || 22));
          }
          break;
        }
      }

      // 超出当前页物理版心底线（且非该页首个块）-> 自动顺滑推到下一页正文第一行，严禁压入页脚或下一页页眉
      if (countOnPage > 0 && elTop + elH + keepWithNextExtra > pageBottom + 0.5) {
        pageIdx++;
        countOnPage = 0;
        pushToTop(el, pageIdx * stride);
      }

      if (bid && bid === this.selectedBlockId) {
        curSelPage = pageIdx + 1;
      }

      // 若单个超高元素本身跨越多页，推进 pageIdx 到其底边实际所在页（下个块将由上方 pageStart 保护精准避开页眉）
      const afterBottom = el.offsetTop + (el.offsetHeight || 22);
      while (afterBottom > pageIdx * stride + bodyH + 0.5) {
        pageIdx++;
      }
      countOnPage++;

      // 分页符、分节符与封面页之后强制换到下一页
      if (bType === "pagebreak" || bType === "section_break" || bType === "cover_banner") {
        forceBreakBeforeNext = true;
      }
    }

    // 若文档末尾为分页符或封面，自动准备下一页空白纸张供继续编辑
    if (forceBreakBeforeNext) {
      pageIdx++;
    }

    const totalPages = Math.max(1, pageIdx + 1);
    const totalStageH = totalPages * pageH + (totalPages - 1) * pageGap;
    pagesStage.style.height = `${totalStageH}px`;

    const prevTotal = this._totalPages;
    const prevPageNum = this._currentPageNum;
    this._totalPages = totalPages;
    this._currentPageNum = Math.min(totalPages, Math.max(1, curSelPage));

    // 对所有浮动对象做页面版心边框硬约束，杜绝历史越界或分页收缩后对象悬空落在纸张边框之外
    const blkById = new Map((this.config.blocks || []).map((b) => [b.id, b]));
    children.forEach((el) => {
      if (!el.classList.contains("is-float-front") && !el.classList.contains("is-float-back")) return;
      const blk = blkById.get(el.dataset.blkId);
      if (!blk) return;
      const effW = Math.round(el.offsetWidth || Number(blk.w || 420));
      const effH = Math.round(el.offsetHeight || Number(blk.height || 160));
      const clamped = this._clampDocBlockBounds(blk, { x: blk.x, y: blk.y, w: effW, h: effH });
      blk.x = clamped.x;
      blk.y = clamped.y;
      if (clamped.w > 0 && clamped.w < effW) {
        blk.w = clamped.w;
        el.style.width = `${clamped.w}px`;
      }
      el.style.left = `${clamped.x}px`;
      el.style.top = `${clamped.y}px`;
    });

    if (forceRebuildBackdrop || backdrop.querySelectorAll(".doc-page-sheet").length !== totalPages || prevTotal !== totalPages) {
      backdrop.innerHTML = this._buildPageBackdropHtml(totalPages, pg, m, Boolean(this.hfEditMode));
      const gapsLayer = pagesStage.querySelector(".doc-page-gaps-layer");
      if (gapsLayer) gapsLayer.innerHTML = this._buildPageGapOverlaysHtml(totalPages, pg);
      this._bindPageBackdropHfEvents(stage, Boolean(this.hfEditMode));
    }
    // 当打字或回车把当前编辑段自动推入下一页时，温和滚动使光标保持在可视区
    if (this._currentPageNum > prevPageNum && document.activeElement === surface && this.selectedBlockId) {
      const curEl = surface.querySelector(`[data-blk-id="${CSS.escape(this.selectedBlockId)}"]`);
      curEl?.scrollIntoView({ block: "nearest" });
    }
    this._syncFloatBackOverlayRects(stage);
    if (forceRebuildBackdrop || prevTotal !== totalPages || prevPageNum !== this._currentPageNum) {
      this._scheduleMetaRefresh();
    }
  }

  /** 切换文档对象的环绕/层叠模式，切入浮于上方/衬于下方时保留其在当前页的实际位置；若浮在静态表格上方的组件切成嵌入型，自动就近嵌入正下方单元格 */
  _applyBlockLayoutMode(blk, nextMode, stage) {
    if (!blk) return false;
    const prevMode = blk.layoutMode || "inline";
    const stg = stage || document.getElementById("docStageViewport");

    // 浮在静态表格上方的组件切成「嵌入型」时，自动就近嵌入到正下方最近的表格单元格中
    if (nextMode === "inline" && blk.type === "chart" && (prevMode === "float_front" || prevMode === "float_back") && stg) {
      const domEl = stg.querySelector(`.doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
      if (domEl) {
        const rect = domEl.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        let bestTd = null;
        let bestCenterHit = false;
        let bestArea = -1;
        let bestDist = Infinity;
        stg.querySelectorAll("td[data-stbl-id]").forEach((td) => {
          const tBid = td.dataset.stblId;
          if (!tBid || tBid === blk.id) return;
          const tr = td.getBoundingClientRect();
          const ix = Math.min(rect.right, tr.right) - Math.max(rect.left, tr.left);
          const iy = Math.min(rect.bottom, tr.bottom) - Math.max(rect.top, tr.top);
          if (ix <= 0 || iy <= 0) return;
          const area = ix * iy;
          const inCenter = cx >= tr.left && cx <= tr.right && cy >= tr.top && cy <= tr.bottom;
          const dist = Math.hypot(cx - (tr.left + tr.width / 2), cy - (tr.top + tr.height / 2));
          if (inCenter && !bestCenterHit) {
            bestCenterHit = true;
            bestArea = area;
            bestDist = dist;
            bestTd = td;
          } else if (inCenter === bestCenterHit && (area > bestArea + 1 || (Math.abs(area - bestArea) <= 1 && dist < bestDist))) {
            bestArea = area;
            bestDist = dist;
            bestTd = td;
          }
        });
        if (bestTd) {
          const dstBid = bestTd.dataset.stblId;
          const dstBlk = (this.config?.blocks || []).find((b) => b.id === dstBid);
          const srcIdx = (this.config?.blocks || []).findIndex((b) => b.id === blk.id);
          if (dstBlk?.staticGrid && srcIdx >= 0) {
            dismissInlineImageEditor();
            const m = this._resolveStblMasterCell(dstBlk.staticGrid, Number(bestTd.dataset.sr), Number(bestTd.dataset.sc));
            const [movedBlk] = this.config.blocks.splice(srcIdx, 1);
            dstBlk.staticGrid.cells = dstBlk.staticGrid.cells || {};
            const k = `${m.r},${m.c}`;
            const prevCell = dstBlk.staticGrid.cells[k] || { display: "", value: "", style: { border: true } };
            const cellWidget = {
              id: movedBlk.id || `cw_${Date.now().toString(36)}`,
              chartType: movedBlk.chartType || "bar",
              title: movedBlk.title || "",
              datasetCode: movedBlk.datasetCode || "",
              xField: movedBlk.xField || "",
              yField: movedBlk.yField || "",
              yField2: movedBlk.yField2 || "",
              valueField: movedBlk.valueField || "",
              columns: movedBlk.columns || [],
              w: Number(movedBlk.w || 0) || undefined,
              height: Math.max(48, Math.min(480, Number(movedBlk.height || 160))),
              style: movedBlk.style || {},
            };
            dstBlk.staticGrid.cells[k] = { ...prevCell, widget: cellWidget };
            this.selectedBlockId = dstBlk.id;
            this._activeStblCell = { bid: dstBlk.id, r: m.r, c: m.c };
            this._stblSel = { bid: dstBlk.id, r1: m.r, c1: m.c, r2: m.r2, c2: m.c2, mode: "cell" };
            if (cellWidget.chartType === "image" && cellWidget.style?.url) {
              this._applyDocImageBoxSize(cellWidget, true, { blk: dstBlk, r: m.r, c: m.c, allowShrink: false }).then(() => {
                this.renderStage();
                this.renderProps();
              });
            } else {
              this._applyDocCellWidgetSize(dstBlk, m.r, m.c, cellWidget.w || 220, cellWidget.height || 160, false, { allowShrink: false });
            }
            showToast(`已就近嵌入表格单元格 R${m.r + 1}C${m.c + 1}`, "ok");
            return true;
          }
        }
      }
    }

    const enteringFloat = (nextMode === "float_front" || nextMode === "float_back") && prevMode !== "float_front" && prevMode !== "float_back";
    if (enteringFloat) {
      const domEl = stg?.querySelector(`.doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
      if (domEl) {
        if (blk.x == null) blk.x = Math.max(0, Math.round(domEl.offsetLeft || 24));
        if (blk.y == null) blk.y = Math.max(0, Math.round(domEl.offsetTop || 60));
        if (!blk.w) blk.w = Math.max(180, Math.min(540, Math.round(domEl.offsetWidth || 420)));
      }
    }
    blk.layoutMode = nextMode;
    if ((nextMode === "wrap_left" || nextMode === "wrap_right") && (!blk.w || blk.w > 460)) blk.w = 340;
    if ((nextMode === "float_front" || nextMode === "float_back") && !blk.w) blk.w = 420;
    if ((nextMode === "float_front" || nextMode === "float_back") && blk.x == null) blk.x = 36;
    if ((nextMode === "float_front" || nextMode === "float_back") && blk.y == null) blk.y = 80;
    const clamped = this._clampDocBlockBounds(blk, { layoutMode: nextMode });
    if (nextMode === "float_front" || nextMode === "float_back") {
      blk.x = clamped.x;
      blk.y = clamped.y;
      blk.w = clamped.w;
    } else if (clamped.w > 0) {
      blk.w = clamped.w;
    }
  }

  /** 清除原子块及顶层沉底手柄/选框的选中态 */
  _clearAtomSelectionVisual(stage) {
    if (!stage) return;
    stage.querySelectorAll(".doc-atom-block.selected, .doc-fb-handle.selected, .doc-fb-frame.selected").forEach((el) => el.classList.remove("selected"));
    if (this._stblSel || this._activeStblCell) {
      this._clearTableSelectionState(stage);
    }
  }

  /** 同步选中文档原子块及其顶层沉底控制手柄与虚线选框 */
  _selectDocBlockVisual(stage, blkId, keepFocus = false) {
    if (!stage || !blkId) return;
    this._lastAtomSelectTs = Date.now();
    const targetBlk = (this.config?.blocks || []).find((b) => b.id === blkId);
    const keepStbl = targetBlk?.type === "table" && this._stblSel?.bid === blkId;
    this.selectedBlockId = blkId;
    stage.querySelectorAll(".doc-atom-block.selected, .doc-fb-handle.selected, .doc-fb-frame.selected").forEach((el) => el.classList.remove("selected"));
    if (!keepStbl) {
      this._clearTableSelectionState(stage);
    }
    const escId = CSS.escape(blkId);
    let hitAtom = null;
    stage.querySelectorAll(`[data-blk-id="${escId}"]`).forEach((el) => {
      if (el.classList.contains("doc-atom-block") || el.classList.contains("doc-fb-handle") || el.classList.contains("doc-fb-frame")) {
        el.classList.add("selected");
        if (el.classList.contains("doc-atom-block")) hitAtom = el;
      }
    });
    this._syncTableRibbonContext();
    // 选中原子对象且当前焦点不在该对象内部可编辑文本区时，清除正文残留文本选区并 blur 外层正文编辑区，彻底避免 Ctrl+C/V 触发旧末尾光标跳转
    if (hitAtom && !keepFocus) {
      const act = document.activeElement;
      const editingInside = Boolean(act && hitAtom.contains(act) && act.closest?.("[contenteditable='true']"));
      if (!editingInside) {
        try {
          const sel = window.getSelection();
          if (sel && sel.rangeCount) sel.removeAllRanges();
        } catch { /* ignore */ }
        if (act && act.classList?.contains("doc-word-surface")) {
          try { act.blur(); } catch { /* ignore */ }
        }
        try { hitAtom.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    }
  }

  /** 判断坐标是否实际落在某段落的可见文字字形上（用于区分点中文字编辑 vs 点击段落右侧/空行空白穿透选中沉底图片） */
  _isPointOnRealText(clientX, clientY, flowEl) {
    if (!flowEl) return false;
    const walker = document.createTreeWalker(flowEl, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let tn;
    while ((tn = walker.nextNode())) {
      if (!tn.nodeValue || !tn.nodeValue.trim()) continue;
      range.selectNodeContents(tn);
      const rects = range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.width <= 0 || r.height <= 0) continue;
        if (clientX >= r.left - 2 && clientX <= r.right + 2 && clientY >= r.top - 2 && clientY <= r.bottom + 2) {
          return true;
        }
      }
    }
    return false;
  }

  /** 命中测试：查找坐标下最上层的「衬于文字下方」对象卡片 */
  _hitTestFloatBackAtPoint(stage, clientX, clientY) {
    if (!stage) return null;
    const cards = [...stage.querySelectorAll(".doc-word-surface > .doc-atom-block.is-float-back[data-blk-id]")];
    for (let i = cards.length - 1; i >= 0; i--) {
      const r = cards[i].getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return cards[i];
      }
    }
    return null;
  }

  /** 将顶层沉底手柄与虚线框像素级同步到各沉底卡片的实际渲染尺寸 */
  _syncFloatBackOverlayRects(stage) {
    if (!stage) return;
    stage.querySelectorAll(".doc-fb-frame[data-blk-id]").forEach((frame) => {
      const blkId = frame.dataset.blkId;
      const card = stage.querySelector(`.doc-word-surface > .doc-atom-block.is-float-back[data-blk-id="${CSS.escape(blkId)}"]`);
      if (!card) return;
      const x = card.offsetLeft;
      const y = card.offsetTop;
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      if (w > 0 && h > 0) {
        frame.style.left = `${x}px`;
        frame.style.top = `${y}px`;
        frame.style.width = `${w}px`;
        frame.style.height = `${h}px`;
        const handle = stage.querySelector(`.doc-fb-handle[data-blk-id="${CSS.escape(blkId)}"]`);
        if (handle) {
          handle.style.left = `${x}px`;
          handle.style.top = `${y}px`;
          handle.style.width = `${w}px`;
        }
      }
    });
  }

  /** 收集同页所有可作为对齐基准的其他原子对象（形状/图片/文本框/图表/表格/嵌入表单）外框集合（均在 .doc-paged-surface 坐标系） */
  _collectDocSnapTargets(stage, excludeBlkId) {
    const surface = stage?.querySelector(".doc-paged-surface");
    if (!surface) return [];
    const list = [];
    surface.querySelectorAll(":scope > .doc-atom-block[data-blk-id]").forEach((el) => {
      const bid = el.dataset.blkId;
      if (!bid || bid === excludeBlkId) return;
      const w = Math.round(el.offsetWidth || 0);
      const h = Math.round(el.offsetHeight || 0);
      if (w < 8 || h < 8) return;
      const l = Math.round(el.offsetLeft || 0);
      const t = Math.round(el.offsetTop || 0);
      list.push({ id: bid, l, t, r: l + w, b: t + h, cx: l + w / 2, cy: t + h / 2, w, h });
    });
    return list;
  }

  /** 计算浮动对象移动时的智能自动吸附坐标与辅助参考线（支持页面边距/中线、对象边/中心对齐、相邻等距；按住 Alt 临时取消吸附） */
  _snapDocFloatPosition(stage, blk, rawX, rawY, w, h, disableSnap = false) {
    const cl = this._clampDocBlockBounds(blk, { x: rawX, y: rawY, w, h });
    let x = cl.x;
    let y = cl.y;
    const effW = Math.max(16, Math.round(w || cl.w || 120));
    const effH = Math.max(16, Math.round(h || cl.h || 60));
    if (disableSnap) return { x, y, guides: [] };

    const SNAP = 6;
    const contentW = cl.contentW;
    const bodyH = cl.bodyH;
    const stride = cl.stride;
    const pIdx = cl.pageIdx || 0;
    const pg = this.config?.page;
    const geo = this._getLayoutGeometry(pg);
    const minLocalY = pg?.showHeader ? -(Math.max(0, geo.padTop - (geo.m.hdrTopGapPx + 30))) : -(Math.max(0, geo.padTop - 8));
    const pageTopY = pIdx * stride + minLocalY;
    const pageMidY = pIdx * stride + Math.round(bodyH / 2);
    const pageBotY = pIdx * stride + bodyH;
    const pageMidX = Math.round(contentW / 2);

    const others = this._collectDocSnapTargets(stage, blk.id).filter(
      (o) => o.b >= pIdx * stride - 40 && o.t <= (pIdx + 1) * stride + 40
    );

    // 1. 构造 X / Y 候选吸附线
    const xTargets = [
      { pos: 0, kind: "page", label: "左边距", s1: pageTopY, s2: pageBotY },
      { pos: pageMidX, kind: "page", label: "水平居中", s1: pageTopY, s2: pageBotY },
      { pos: contentW, kind: "page", label: "右边距", s1: pageTopY, s2: pageBotY },
    ];
    const yTargets = [
      { pos: pageTopY, kind: "page", label: "页顶线", s1: 0, s2: contentW },
      { pos: pageMidY, kind: "page", label: "垂直居中", s1: 0, s2: contentW },
      { pos: pageBotY, kind: "page", label: "页底线", s1: 0, s2: contentW },
    ];
    others.forEach((o) => {
      xTargets.push(
        { pos: o.l, kind: "obj", o },
        { pos: o.cx, kind: "obj", o },
        { pos: o.r, kind: "obj", o }
      );
      yTargets.push(
        { pos: o.t, kind: "obj", o },
        { pos: o.cy, kind: "obj", o },
        { pos: o.b, kind: "obj", o }
      );
    });

    // 2. X 轴寻找最近吸附（左 / 中 / 右 3 条锚线）
    const xAnchors = [0, effW / 2, effW];
    let bestDx = SNAP + 1;
    let snappedX = x;
    for (const anc of xAnchors) {
      for (const tg of xTargets) {
        const d = Math.abs(x + anc - tg.pos);
        if (d < bestDx) {
          bestDx = d;
          snappedX = Math.round(tg.pos - anc);
        }
      }
    }
    if (bestDx <= SNAP) x = snappedX;

    // 3. Y 轴寻找最近吸附（上 / 中 / 下 3 条锚线）
    const yAnchors = [0, effH / 2, effH];
    let bestDy = SNAP + 1;
    let snappedY = y;
    for (const anc of yAnchors) {
      for (const tg of yTargets) {
        const d = Math.abs(y + anc - tg.pos);
        if (d < bestDy) {
          bestDy = d;
          snappedY = Math.round(tg.pos - anc);
        }
      }
    }
    if (bestDy <= SNAP) y = snappedY;

    // 4. 等距吸附：对象位于同轴两对象之间时自动吸附到等间距中点
    const guides = [];
    if (bestDx > SNAP) {
      const rowPeers = others.filter((o) => Math.min(y + effH, o.b) - Math.max(y, o.t) > 8).sort((a, b) => a.l - b.l);
      let leftPeer = null;
      let rightPeer = null;
      for (const o of rowPeers) {
        if (o.r <= x + 4) leftPeer = o;
        else if (!rightPeer && o.l >= x + effW - 4) rightPeer = o;
      }
      if (leftPeer && rightPeer && rightPeer.l - leftPeer.r >= effW + 4) {
        const eqX = Math.round((leftPeer.r + rightPeer.l - effW) / 2);
        if (Math.abs(x - eqX) <= SNAP) {
          x = eqX;
          const gap = Math.round(x - leftPeer.r);
          const midY = Math.round(y + effH / 2);
          guides.push(
            { axis: "h", kind: "gap", pos: midY, start: leftPeer.r, end: x, badge: `${gap}px` },
            { axis: "h", kind: "gap", pos: midY, start: x + effW, end: rightPeer.l, badge: `${gap}px` }
          );
        }
      }
    }
    if (bestDy > SNAP) {
      const colPeers = others.filter((o) => Math.min(x + effW, o.r) - Math.max(x, o.l) > 8).sort((a, b) => a.t - b.t);
      let topPeer = null;
      let botPeer = null;
      for (const o of colPeers) {
        if (o.b <= y + 4) topPeer = o;
        else if (!botPeer && o.t >= y + effH - 4) botPeer = o;
      }
      if (topPeer && botPeer && botPeer.t - topPeer.b >= effH + 4) {
        const eqY = Math.round((topPeer.b + botPeer.t - effH) / 2);
        if (Math.abs(y - eqY) <= SNAP) {
          y = eqY;
          const gap = Math.round(y - topPeer.b);
          const midX = Math.round(x + effW / 2);
          guides.push(
            { axis: "v", kind: "gap", pos: midX, start: topPeer.b, end: y, badge: `${gap}px` },
            { axis: "v", kind: "gap", pos: midX, start: y + effH, end: botPeer.t, badge: `${gap}px` }
          );
        }
      }
    }

    // 再次确保吸附结果不越出页面边界
    const finalCl = this._clampDocBlockBounds(blk, { x, y, w: effW, h: effH });
    x = finalCl.x;
    y = finalCl.y;

    // 5. 收集最终命中的所有对齐参考线（去重）
    const seenV = new Set();
    for (const anc of xAnchors) {
      const vPos = x + anc;
      for (const tg of xTargets) {
        if (Math.abs(vPos - tg.pos) <= 1) {
          const key = `${tg.kind}:${Math.round(tg.pos)}`;
          if (seenV.has(key)) continue;
          seenV.add(key);
          if (tg.kind === "page") {
            guides.push({ axis: "v", kind: "page", pos: Math.round(tg.pos), start: tg.s1, end: tg.s2, badge: tg.label });
          } else {
            const s1 = Math.min(y, tg.o.t) - 10;
            const s2 = Math.max(y + effH, tg.o.b) + 10;
            guides.push({ axis: "v", kind: "obj", pos: Math.round(tg.pos), start: s1, end: s2 });
          }
        }
      }
    }
    const seenH = new Set();
    for (const anc of yAnchors) {
      const hPos = y + anc;
      for (const tg of yTargets) {
        if (Math.abs(hPos - tg.pos) <= 1) {
          const key = `${tg.kind}:${Math.round(tg.pos)}`;
          if (seenH.has(key)) continue;
          seenH.add(key);
          if (tg.kind === "page") {
            guides.push({ axis: "h", kind: "page", pos: Math.round(tg.pos), start: tg.s1, end: tg.s2, badge: tg.label });
          } else {
            const s1 = Math.min(x, tg.o.l) - 10;
            const s2 = Math.max(x + effW, tg.o.r) + 10;
            guides.push({ axis: "h", kind: "obj", pos: Math.round(tg.pos), start: s1, end: s2 });
          }
        }
      }
    }

    return { x, y, guides };
  }

  /** 计算浮动对象缩放时的右边/底边智能吸附（对齐页面边距、中线及其他对象边缘） */
  _snapDocFloatResize(stage, blk, x, y, rawW, rawH, resizeW, resizeH, disableSnap = false) {
    let w = rawW;
    let h = rawH;
    if (disableSnap) return { w, h, guides: [] };
    const SNAP = 6;
    const cl = this._clampDocBlockBounds(blk, { x, y, w, h });
    const contentW = cl.contentW;
    const bodyH = cl.bodyH;
    const stride = cl.stride;
    const pIdx = cl.pageIdx || 0;
    const pageTopY = pIdx * stride;
    const pageBotY = pIdx * stride + bodyH;
    const others = this._collectDocSnapTargets(stage, blk.id).filter(
      (o) => o.b >= pIdx * stride - 40 && o.t <= (pIdx + 1) * stride + 40
    );
    const guides = [];

    if (resizeW) {
      const rightTargets = [
        { pos: Math.round(contentW / 2), kind: "page", label: "水平中线", s1: pageTopY, s2: pageBotY },
        { pos: contentW, kind: "page", label: "右边距", s1: pageTopY, s2: pageBotY },
      ];
      others.forEach((o) => {
        rightTargets.push({ pos: o.l, kind: "obj", o }, { pos: o.cx, kind: "obj", o }, { pos: o.r, kind: "obj", o });
      });
      let best = SNAP + 1;
      let hit = null;
      for (const tg of rightTargets) {
        const d = Math.abs(x + w - tg.pos);
        if (d < best) { best = d; hit = tg; }
      }
      if (hit && best <= SNAP) {
        w = Math.max(48, Math.round(hit.pos - x));
        guides.push(
          hit.kind === "page"
            ? { axis: "v", kind: "page", pos: Math.round(hit.pos), start: hit.s1, end: hit.s2, badge: hit.label }
            : { axis: "v", kind: "obj", pos: Math.round(hit.pos), start: Math.min(y, hit.o.t) - 10, end: Math.max(y + h, hit.o.b) + 10 }
        );
      }
    }
    if (resizeH) {
      const botTargets = [
        { pos: pIdx * stride + Math.round(bodyH / 2), kind: "page", label: "垂直中线", s1: 0, s2: contentW },
        { pos: pageBotY, kind: "page", label: "页底线", s1: 0, s2: contentW },
      ];
      others.forEach((o) => {
        botTargets.push({ pos: o.t, kind: "obj", o }, { pos: o.cy, kind: "obj", o }, { pos: o.b, kind: "obj", o });
      });
      let best = SNAP + 1;
      let hit = null;
      for (const tg of botTargets) {
        const d = Math.abs(y + h - tg.pos);
        if (d < best) { best = d; hit = tg; }
      }
      if (hit && best <= SNAP) {
        h = Math.max(36, Math.round(hit.pos - y));
        guides.push(
          hit.kind === "page"
            ? { axis: "h", kind: "page", pos: Math.round(hit.pos), start: hit.s1, end: hit.s2, badge: hit.label }
            : { axis: "h", kind: "obj", pos: Math.round(hit.pos), start: Math.min(x, hit.o.l) - 10, end: Math.max(x + w, hit.o.r) + 10 }
        );
      }
    }
    return { w, h, guides };
  }

  /** 在纸张舞台顶层渲染智能辅助参考线与极简数值微标签 */
  _renderDocSnapGuides(stage, guides) {
    const pagesStage = stage?.querySelector(".doc-pages-stage");
    if (!pagesStage) return;
    let layer = pagesStage.querySelector(".doc-snap-guides-layer");
    if (!guides || !guides.length) {
      if (layer) layer.innerHTML = "";
      return;
    }
    const geo = this._getLayoutGeometry(this.config?.page);
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "doc-snap-guides-layer";
      pagesStage.appendChild(layer);
    }
    layer.style.top = `${geo.padTop}px`;
    layer.style.left = `${geo.m.padLeftPx}px`;
    layer.style.right = `${geo.m.padRightPx}px`;

    layer.innerHTML = guides
      .map((g) => {
        const kCls = g.kind === "page" ? "is-page" : g.kind === "gap" ? "is-gap" : "";
        if (g.axis === "v") {
          const top = Math.round(Math.min(g.start, g.end));
          const len = Math.max(12, Math.round(Math.abs(g.end - g.start)));
          const badge = g.badge
            ? `<span class="doc-snap-badge ${kCls}" style="left:${Math.round(g.pos) + 4}px;top:${Math.round(top + len / 2) - 8}px;">${esc(g.badge)}</span>`
            : "";
          return `<div class="doc-snap-line is-v ${kCls}" style="left:${Math.round(g.pos)}px;top:${top}px;height:${len}px;"></div>${badge}`;
        }
        const left = Math.round(Math.min(g.start, g.end));
        const len = Math.max(12, Math.round(Math.abs(g.end - g.start)));
        const badge = g.badge
          ? `<span class="doc-snap-badge ${kCls}" style="left:${Math.round(left + len / 2) - 16}px;top:${Math.round(g.pos) - 18}px;">${esc(g.badge)}</span>`
          : "";
        return `<div class="doc-snap-line is-h ${kCls}" style="top:${Math.round(g.pos)}px;left:${left}px;width:${len}px;"></div>${badge}`;
      })
      .join("");
  }

  /** 清除纸张上的智能辅助参考线 */
  _clearDocSnapGuides(stage) {
    const layer = stage?.querySelector(".doc-snap-guides-layer");
    if (layer) layer.innerHTML = "";
  }

  /** 统一启动文档表格跟手拖动：兼容全部 6 种布局模式（嵌入/四周/上下/浮于上方/衬于下方），拖拽时实时跟随鼠标并支持 Ctrl+Z 还原 */
  _startDocTableDrag(stage, blk, card, startEvent, opts = {}) {
    if (!stage || !blk || !card || !startEvent) return;
    const surface = stage.querySelector(".doc-word-surface");
    if (!surface) return;
    const zoom = this.zoom || 1;
    const threshold = Number(opts.threshold ?? 4);
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const wasFloat = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
    const fbFrame = blk.layoutMode === "float_back" ? stage.querySelector(`.doc-fb-frame[data-blk-id="${CSS.escape(blk.id)}"]`) : null;

    let moved = false;
    let origX = 0;
    let origY = 0;
    let origW = 0;
    let origH = 0;

    const onMove = (mv) => {
      if (!moved) {
        if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < threshold) return;
        moved = true;
        this._hideStblTablePopup?.();
        this._hideContextMenu?.();
        document.getElementById("docStblPopover")?.classList.remove("open");
        if (document.activeElement?.closest?.("td[data-stbl-id]")) {
          try { document.activeElement.blur(); } catch { /* ignore */ }
        }
        this._pushUndo();
        const geo = this._getLayoutGeometry(this.config?.page);
        const contentW = Math.max(160, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
        const cardRect = card.getBoundingClientRect();
        const surfRect = surface.getBoundingClientRect();
        origW = Math.max(80, Math.min(contentW, Math.round(cardRect.width / zoom)));
        origH = Math.max(36, Math.round(cardRect.height / zoom));
        if (wasFloat) {
          origX = Math.round(Number(blk.x ?? 0));
          origY = Math.round(Number(blk.y ?? 0));
        } else {
          origX = Math.max(0, Math.min(Math.max(0, contentW - origW), Math.round((cardRect.left - surfRect.left) / zoom)));
          origY = Math.max(0, Math.round((cardRect.top - surfRect.top) / zoom));
          blk.layoutMode = "float_front";
          blk.x = origX;
          blk.y = origY;
          blk.w = origW;
          blk.indent = 0;
          card.classList.remove("is-wrap-left", "is-wrap-right", "is-top-bottom", "align-center", "align-right");
          card.classList.add("is-float-front");
          card.style.left = `${origX}px`;
          card.style.top = `${origY}px`;
          card.style.width = `${origW}px`;
          card.style.marginLeft = "";
        }
        this._internalDocDragging = true;
        card.classList.add("is-tbl-dragging");
        document.body.style.cursor = "move";
      }

      const rawNx = Math.round(origX + (mv.clientX - startX) / zoom);
      const rawNy = Math.round(origY + (mv.clientY - startY) / zoom);
      const snapped = this._snapDocFloatPosition(stage, blk, rawNx, rawNy, origW, origH, mv.altKey);
      blk.x = snapped.x;
      blk.y = snapped.y;
      card.style.left = `${snapped.x}px`;
      card.style.top = `${snapped.y}px`;
      if (fbFrame) {
        fbFrame.style.left = `${snapped.x}px`;
        fbFrame.style.top = `${snapped.y}px`;
      }
      this._renderDocSnapGuides(stage, snapped.guides);
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      this._internalDocDragging = false;
      card.classList.remove("is-tbl-dragging");
      document.body.style.cursor = "";
      this._clearDocSnapGuides(stage);
      if (!moved) {
        opts.onClickWithoutDrag?.();
        return;
      }
      if (!wasFloat) {
        const curSel = this._stblSel?.bid === blk.id ? { ...this._stblSel } : null;
        this.renderStage();
        const nextStage = document.getElementById("docStageViewport") || stage;
        this._selectDocBlockVisual(nextStage, blk.id);
        if (curSel) {
          this._stblSel = curSel;
          this._syncStblSelectionDOM(nextStage, blk.id);
        }
        this.renderProps();
      } else {
        if (blk.layoutMode === "float_back") this._syncFloatBackOverlayRects(stage);
        this._reflowPagination(false);
        this.renderProps();
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  /** 绑定文档中可视化控件的鼠标自由拖拽位置与拖拽调节宽高 */
  _bindDocWidgetDragResize(stage) {
    const paper = stage.querySelector(".doc-pages-stage") || stage.querySelector(".doc-paper");
    if (!paper) return;
    const zoom = this.zoom || 1;

    // 0. 点击文档内任意原子对象（图片/图表/表单/形状/文本框/表格/KPI等）任意位置即刻选中并浮现操作栏；
    //    浮于上方对象可直接整卡自由拖移；嵌入型/环绕型/上下型对象按住拖动可实时在段落间重排移动（彻底杜绝原生拖拽生成幽灵副本）
    stage.querySelectorAll(".doc-word-surface > .doc-atom-block[data-blk-id]").forEach((card) => {
      card.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        const bid = card.dataset.blkId;
        const blk = (this.config?.blocks || []).find((b) => b.id === bid);
        if (!blk) return;
        this._selectDocBlockVisual(stage, blk.id);
        // 若点在按钮、浮窗、缩放手柄、浮层顶栏或可编辑输入区，则交由其自身处理
        const isFloatFront = blk.layoutMode === "float_front";
        const isFloatBack = blk.layoutMode === "float_back";
        const editableInsideCard = e.target.closest('[contenteditable="true"]');
        if (
          e.target.closest("button") ||
          e.target.closest(".word-layout-popover") ||
          e.target.closest("[data-doc-wresize]") ||
          e.target.closest(".doc-stbl-cell-widget") ||
          e.target.closest(".doc-stbl-corner-sel, .doc-stbl-col-sel, .doc-stbl-row-sel, .doc-stbl-col-resizer, .doc-stbl-row-resizer") ||
          e.target.closest("td[data-stbl-id]") ||
          ((isFloatFront || isFloatBack) && e.target.closest("[data-doc-wdrag]")) ||
          (editableInsideCard && card.contains(editableInsideCard))
        ) {
          return;
        }
        // 无论浮动还是嵌入/环绕，一律阻止浏览器原生拖拽 <img>/卡片产生幽灵副本
        e.preventDefault();
        e.stopPropagation();

        // 入口 3：文档表格（含动态数据表格、静态表格题注/外框）统一走跟手拖动引擎
        if (blk.type === "table") {
          this._startDocTableDrag(stage, blk, card, e, { threshold: 4 });
          return;
        }

        const startX = e.clientX;
        const startY = e.clientY;

        if (isFloatFront || isFloatBack) {
          const origX = Number(blk.x ?? 36);
          const origY = Number(blk.y ?? 80);
          const fbFrame = isFloatBack ? stage.querySelector(`.doc-fb-frame[data-blk-id="${CSS.escape(blk.id)}"]`) : null;
          let moved = false;
          this._internalDocDragging = true;
          const onMove = (mv) => {
            if (!moved) {
              if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 3) return;
              moved = true;
              this._pushUndo();
            }
            const rawNx = Math.round(origX + (mv.clientX - startX) / zoom);
            const rawNy = Math.round(origY + (mv.clientY - startY) / zoom);
            const snapped = this._snapDocFloatPosition(stage, blk, rawNx, rawNy, card.offsetWidth || blk.w, card.offsetHeight || blk.height, mv.altKey);
            const nx = snapped.x;
            const ny = snapped.y;
            blk.x = nx;
            blk.y = ny;
            card.style.left = `${nx}px`;
            card.style.top = `${ny}px`;
            if (fbFrame) {
              fbFrame.style.left = `${nx}px`;
              fbFrame.style.top = `${ny}px`;
            }
            this._renderDocSnapGuides(stage, snapped.guides);
          };
          const onUp = () => {
            this._internalDocDragging = false;
            this._clearDocSnapGuides(stage);
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            if (moved) {
              if (isFloatBack) this._syncFloatBackOverlayRects(stage);
              this.renderProps();
            } else {
              this.syncToolbarUI();
              this.renderProps();
            }
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
          return;
        }

        // 嵌入型 / 左环绕 / 右环绕 / 上下型：支持鼠标拖拽到文档中任意段落/对象前或后；若为图表组件且悬停表格单元格则可直拖嵌入单元格
        const surface = stage.querySelector(".doc-word-surface");
        if (!surface) return;
        let moved = false;
        let dropLine = null;
        let targetBlkId = null;
        let placeAfter = false;
        let dropStblCell = null; // { bid, r, c, td }
        this._internalDocDragging = true;

        const clearFlowCellHint = () => {
          if (dropStblCell?.td) {
            dropStblCell.td.classList.remove("cw-drop-target");
            delete dropStblCell.td.dataset.dropHint;
          }
          dropStblCell = null;
        };

        const getFlowTargets = () =>
          [...surface.children].filter(
            (el) =>
              el !== card &&
              el.dataset?.blkId &&
              !el.classList.contains("is-float-front") &&
              !el.classList.contains("is-float-back")
          );

        const onMove = (mv) => {
          if (!moved) {
            if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 6) return;
            moved = true;
            card.classList.add("is-flow-dragging");
            document.body.style.cursor = "grabbing";
            dropLine = document.createElement("div");
            dropLine.className = "doc-drag-drop-line";
            paper.appendChild(dropLine);
          }
          // 若拖的是图表/图片块且悬停在静态表格单元格上，实时高亮目标格
          if (blk.type === "chart") {
            const hitTd = document.elementFromPoint(mv.clientX, mv.clientY)?.closest?.("td[data-stbl-id]");
            if (hitTd && stage.contains(hitTd)) {
              const dstBid = hitTd.dataset.stblId;
              const dstR = Number(hitTd.dataset.sr);
              const dstC = Number(hitTd.dataset.sc);
              if (dropStblCell?.td !== hitTd) {
                clearFlowCellHint();
                hitTd.classList.add("cw-drop-target");
                hitTd.dataset.dropHint = `移入 R${dstR + 1}C${dstC + 1}`;
                dropStblCell = { bid: dstBid, r: dstR, c: dstC, td: hitTd };
              }
              if (dropLine) dropLine.style.display = "none";
              return;
            }
            clearFlowCellHint();
            if (dropLine) dropLine.style.display = "";
          }
          const targets = getFlowTargets();
          if (!targets.length || !dropLine) return;
          const paperRect = paper.getBoundingClientRect();
          const curY = mv.clientY;
          let bestEl = targets[0];
          let bestDist = Infinity;
          let after = false;
          for (const el of targets) {
            const rc = el.getBoundingClientRect();
            const mid = (rc.top + rc.bottom) / 2;
            const dTop = Math.abs(curY - rc.top);
            const dBot = Math.abs(curY - rc.bottom);
            if (curY >= rc.top && curY <= rc.bottom) {
              bestEl = el;
              after = curY >= mid;
              bestDist = 0;
              break;
            }
            const d = Math.min(dTop, dBot);
            if (d < bestDist) {
              bestDist = d;
              bestEl = el;
              after = curY >= mid;
            }
          }
          targetBlkId = bestEl.dataset.blkId;
          placeAfter = after;
          const rc = bestEl.getBoundingClientRect();
          const lineY = Math.round(((after ? rc.bottom : rc.top) - paperRect.top) / zoom);
          const lineLeft = Math.max(8, Math.round((rc.left - paperRect.left) / zoom));
          const lineW = Math.max(60, Math.round(rc.width / zoom));
          dropLine.style.top = `${lineY}px`;
          dropLine.style.left = `${lineLeft}px`;
          dropLine.style.width = `${lineW}px`;
        };

        const onUp = () => {
          this._internalDocDragging = false;
          card.classList.remove("is-flow-dragging");
          document.body.style.cursor = "";
          dropLine?.remove();
          const finalStblCell = dropStblCell ? { bid: dropStblCell.bid, r: dropStblCell.r, c: dropStblCell.c } : null;
          clearFlowCellHint();
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          if (moved && finalStblCell && blk.type === "chart") {
            const blocks = this.config?.blocks || [];
            const srcIdx = blocks.findIndex((b) => b.id === bid);
            const dstBlk = blocks.find((b) => b.id === finalStblCell.bid);
            if (srcIdx >= 0 && dstBlk?.staticGrid) {
              this._pushUndo();
              const [movedBlk] = blocks.splice(srcIdx, 1);
              const m = this._resolveStblMasterCell(dstBlk.staticGrid, finalStblCell.r, finalStblCell.c);
              dstBlk.staticGrid.cells = dstBlk.staticGrid.cells || {};
              const k = `${m.r},${m.c}`;
              const prevDst = dstBlk.staticGrid.cells[k] || { display: "", value: "", style: { border: true } };
              dstBlk.staticGrid.cells[k] = {
                ...prevDst,
                widget: {
                  id: movedBlk.id || `cw_${Date.now().toString(36)}`,
                  chartType: movedBlk.chartType || "bar",
                  title: movedBlk.title || "",
                  datasetCode: movedBlk.datasetCode || "",
                  xField: movedBlk.xField || "",
                  yField: movedBlk.yField || "",
                  yField2: movedBlk.yField2 || "",
                  valueField: movedBlk.valueField || "",
                  columns: movedBlk.columns || [],
                  height: Math.min(220, Math.max(110, Number(movedBlk.height || 160))),
                  style: movedBlk.style || {},
                },
              };
              this.selectedBlockId = dstBlk.id;
              this._activeStblCell = { bid: dstBlk.id, r: m.r, c: m.c };
              this._stblSel = { bid: dstBlk.id, r1: m.r, c1: m.c, r2: m.r2, c2: m.c2, mode: "cell" };
              this.renderStage();
              this.renderProps();
              showToast(`已将组件嵌入 R${m.r + 1}C${m.c + 1}`, "ok");
            }
            return;
          }
          if (!moved) {
            this.syncToolbarUI();
            this.renderProps();
            return;
          }
          if (!targetBlkId || targetBlkId === bid) return;
          const blocks = this.config?.blocks || [];
          const srcIdx = blocks.findIndex((b) => b.id === bid);
          const refIdx = blocks.findIndex((b) => b.id === targetBlkId);
          if (srcIdx < 0 || refIdx < 0) return;
          let dstIdx = placeAfter ? refIdx + 1 : refIdx;
          if (srcIdx < dstIdx) dstIdx -= 1;
          if (dstIdx === srcIdx) return;
          this._pushUndo();
          const [item] = blocks.splice(srcIdx, 1);
          blocks.splice(Math.max(0, Math.min(blocks.length, dstIdx)), 0, item);
          this.selectedBlockId = item.id;
          this.renderStage();
          this.renderProps();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 1. 浮上 / 沉下控件顶栏（含顶层独立沉底手柄 .doc-fb-handle）拖动位置
    stage.querySelectorAll("[data-doc-wdrag]").forEach((bar) => {
      bar.addEventListener("mousedown", (e) => {
        if (e.target.closest("button") || e.target.closest(".word-layout-popover")) return;
        const idx = Number(bar.dataset.docWdrag);
        const blk = this.config?.blocks?.[idx];
        if (!blk || (blk.layoutMode !== "float_front" && blk.layoutMode !== "float_back")) return;
        const card =
          bar.closest(".doc-block") ||
          stage.querySelector(`.doc-word-surface > .doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`);
        if (!card) return;
        const fbHandle = stage.querySelector(`.doc-fb-handle[data-blk-id="${CSS.escape(blk.id)}"]`);
        const fbFrame = stage.querySelector(`.doc-fb-frame[data-blk-id="${CSS.escape(blk.id)}"]`);
        e.preventDefault();
        e.stopPropagation();
        this._selectDocBlockVisual(stage, blk.id);
        this._pushUndo();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = Number(blk.x ?? 36);
        const origY = Number(blk.y ?? 80);

        const onMove = (mv) => {
          const rawNx = Math.round(origX + (mv.clientX - startX) / zoom);
          const rawNy = Math.round(origY + (mv.clientY - startY) / zoom);
          const snapped = this._snapDocFloatPosition(stage, blk, rawNx, rawNy, card.offsetWidth || blk.w, card.offsetHeight || blk.height, mv.altKey);
          const nx = snapped.x;
          const ny = snapped.y;
          blk.x = nx;
          blk.y = ny;
          card.style.left = `${nx}px`;
          card.style.top = `${ny}px`;
          if (fbHandle) {
            fbHandle.style.left = `${nx}px`;
            fbHandle.style.top = `${ny}px`;
          }
          if (fbFrame) {
            fbFrame.style.left = `${nx}px`;
            fbFrame.style.top = `${ny}px`;
          }
          this._renderDocSnapGuides(stage, snapped.guides);
        };
        const onUp = () => {
          this._clearDocSnapGuides(stage);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this._syncFloatBackOverlayRects(stage);
          this.renderProps();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });

    // 悬停顶层沉底手柄时，同步高亮对应虚线选框与右下角缩放手柄
    stage.querySelectorAll(".doc-fb-handle[data-blk-id]").forEach((hEl) => {
      const fEl = stage.querySelector(`.doc-fb-frame[data-blk-id="${CSS.escape(hEl.dataset.blkId)}"]`);
      if (!fEl) return;
      hEl.addEventListener("mouseenter", () => fEl.classList.add("is-hover"));
      hEl.addEventListener("mouseleave", () => fEl.classList.remove("is-hover"));
    });

    // 2. 全 6 种 Word 布局通用：右侧调宽 / 下侧调高 / 右下角双向拖拽（同时支持底层卡片与顶层沉底缩放手柄）
    stage.querySelectorAll("[data-doc-wresize]").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        const idx = Number(handle.dataset.docWresize);
        const axis = handle.dataset.resizeAxis || "se";
        const resizeW = axis === "e" || axis === "se";
        const resizeH = axis === "s" || axis === "se";
        const blk = this.config?.blocks?.[idx];
        const card =
          handle.closest(".doc-block") ||
          (blk ? stage.querySelector(`.doc-word-surface > .doc-atom-block[data-blk-id="${CSS.escape(blk.id)}"]`) : null);
        const host = card?.querySelector(".doc-live-widget") || card?.querySelector(".doc-live-report") || card?.querySelector(".doc-shape-card") || card?.querySelector(".doc-textbox-card") || card?.querySelector(".doc-stbl-scroll") || card?.querySelector(".doc-preview-tbl-wrap");
        if (!blk || !card || !host) return;
        e.preventDefault();
        e.stopPropagation();
        this._selectDocBlockVisual(stage, blk.id);
        this._pushUndo();
        const startX = e.clientX;
        const startY = e.clientY;
        const origW = (blk.type === "textbox" || blk.type === "shape") ? Number(blk.w || host.getBoundingClientRect().width / zoom) : card.getBoundingClientRect().width / zoom;
        const renderedH = Math.round(host.getBoundingClientRect().height / zoom);
        const origH = blk.type === "textbox" ? Math.max(Number(blk.height || 0), renderedH || 84) : Number(blk.height || renderedH || 160);
        const geo = this._getLayoutGeometry(this.config?.page);
        const contentW = Math.max(120, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
        const bodyH = Math.max(120, Math.floor(geo.bodyH));
        const stride = Math.max(bodyH, Math.floor(geo.stride));
        const isFloatMode = blk.layoutMode === "float_front" || blk.layoutMode === "float_back";
        const maxW = isFloatMode ? Math.max(80, contentW - Math.max(0, Number(blk.x || 0))) : contentW;
        const localY = isFloatMode ? (Math.max(0, Number(blk.y || 0)) % stride) : 0;
        const maxH = isFloatMode ? Math.max(48, bodyH - localY) : bodyH;
        let raf = 0;

        const rerenderSingle = () => {
          if (blk.type === "shape") {
            const sMeta = getShapeMeta(blk.shapeType || "rect");
            const curW = Math.max(80, Number(blk.w || origW));
            const curH = Math.max(36, Number(blk.height || origH));
            const svgHtml = renderDocShapeSvg({
              shapeType: sMeta.id,
              w: curW,
              h: curH,
              bg: blk.bg !== undefined ? blk.bg : "#EFF6FF",
              borderColor: blk.borderColor !== undefined ? blk.borderColor : "#2563EB",
              borderWidth: blk.borderWidth ?? 2,
              borderStyle: blk.borderStyle || "solid",
              color: blk.color || "#1E3A8A",
              rotate: blk.rotate || 0,
              opacity: blk.opacity ?? 1,
              fontSize: blk.fontSize || 13,
              showText: false,
            });
            const oldSvg = host.querySelector("svg");
            if (oldSvg) {
              const tmp = document.createElement("div");
              tmp.innerHTML = svgHtml;
              if (tmp.firstElementChild) oldSvg.replaceWith(tmp.firstElementChild);
            }
            return;
          }
          if (blk.type !== "chart") return;
          const dsCode = blk.datasetCode || "__empty";
          const dsObj = this._dsDataCache.get(blk.datasetCode) || { fields: [], rows: [] };
          const wStyle = blk.chartType === "image" ? { ...(blk.style || {}), fit: blk.style?.fit || "fill" } : blk.style || {};
          renderBiWidget(
            host,
            {
              id: blk.id,
              type: blk.chartType === "donut" ? "pie" : blk.chartType || "bar",
              title: blk.title || "",
              style: wStyle,
              dataConfig: {
                datasetCode: dsCode,
                xField: blk.xField || "",
                yField: blk.yField || "",
                yField2: blk.yField2 || "",
                valueField: blk.valueField || blk.yField || "",
                columns: blk.columns || dsObj.fields.slice(0, 6),
              },
            },
            { [dsCode]: dsObj },
            {}
          );
        };

        const onMove = (mv) => {
          const minW = (blk.type === "textbox" || blk.type === "shape") ? 80 : 120;
          const minH = (blk.type === "textbox" || blk.type === "shape") ? 36 : 48;
          let nw = resizeW ? Math.max(minW, Math.min(Math.round(maxW), Math.round(origW + (mv.clientX - startX) / zoom))) : origW;
          let nh = resizeH ? Math.max(minH, Math.min(Math.round(maxH), Math.round(origH + (mv.clientY - startY) / zoom))) : origH;
          if (isFloatMode) {
            const rsSnap = this._snapDocFloatResize(stage, blk, Number(blk.x ?? 0), Number(blk.y ?? 0), nw, nh, resizeW, resizeH, mv.altKey);
            if (resizeW) nw = Math.max(minW, Math.min(Math.round(maxW), rsSnap.w));
            if (resizeH) nh = Math.max(minH, Math.min(Math.round(maxH), rsSnap.h));
            this._renderDocSnapGuides(stage, rsSnap.guides);
          }
          if (blk.type === "table" && blk.staticGrid) {
            if (resizeW) {
              blk.w = nw;
              card.style.width = `${nw}px`;
            }
            if (resizeH) {
              const rowsN = Math.max(1, Number(blk.staticGrid.rows || 1));
              const perRowH = Math.max(28, Math.floor(nh / rowsN));
              blk.staticGrid.rowHeights = blk.staticGrid.rowHeights || {};
              for (let r = 0; r < rowsN; r++) blk.staticGrid.rowHeights[String(r)] = perRowH;
              host.querySelectorAll("tr[data-stbl-row]").forEach((trEl) => { trEl.style.height = `${perRowH}px`; });
              blk.height = 0;
              host.style.height = "auto";
              host.style.overflow = "visible";
            }
          } else if (blk.type === "textbox" || blk.type === "shape") {
            if (resizeW) { blk.w = nw; card.style.width = `${nw}px`; }
            if (resizeH) {
              blk.height = nh;
              if (blk.type === "textbox") {
                host.style.minHeight = `${nh}px`;
                const ed = host.querySelector(".doc-textbox-ed");
                if (ed) ed.style.minHeight = `${Math.max(40, nh - 26)}px`;
              } else {
                host.style.height = `${nh}px`;
              }
            }
          } else {
            if (resizeW) { blk.w = nw; card.style.width = `${nw}px`; }
            if (resizeH) { blk.height = nh; host.style.height = `${nh}px`; }
          }
          if (blk.type === "report" && resizeH) host.style.overflow = "auto";
          this._syncFloatBackOverlayRects(stage);
          if ((blk.type === "chart" || blk.type === "shape") && !raf) {
            raf = requestAnimationFrame(() => {
              raf = 0;
              rerenderSingle();
              this._syncFloatBackOverlayRects(stage);
              this._reflowPagination(false);
            });
          } else {
            this._schedulePaginationReflow();
          }
        };
        const onUp = () => {
          this._clearDocSnapGuides(stage);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          rerenderSingle();
          this._syncFloatBackOverlayRects(stage);
          this._reflowPagination(false);
          this.renderProps();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    });
  }

  async _mountLiveWidgetsAndReports(stage) {
    const blocks = this.config?.blocks || [];
    // 1. 大屏可视化控件实时渲染
    const wHosts = [...stage.querySelectorAll("[data-live-widget]")];
    const neededDs = new Set();
    wHosts.forEach((h) => {
      const blk = blocks[Number(h.dataset.liveWidget)];
      if (blk?.datasetCode && !this._dsDataCache.has(blk.datasetCode)) neededDs.add(blk.datasetCode);
    });
    if (neededDs.size) {
      await Promise.all(
        [...neededDs].map(async (code) => {
          try {
            const res = await api.queryDatasetByCode(code, {});
            this._dsDataCache.set(code, { fields: res.fields || [], rows: (res.rows || []).slice(0, 60) });
          } catch {
            this._dsDataCache.set(code, { fields: [], rows: [] });
          }
        })
      );
    }
    wHosts.forEach((host) => {
      if (!document.body.contains(host)) return;
      const blk = blocks[Number(host.dataset.liveWidget)];
      if (!blk) return;
      const dsCode = blk.datasetCode || "__empty";
      const dsObj = this._dsDataCache.get(blk.datasetCode) || { fields: [], rows: [] };
      const isImg = blk.chartType === "image";
      const wStyle = isImg ? { ...(blk.style || {}), fit: blk.style?.fit || "fill" } : blk.style || {};
      const widget = {
        id: blk.id,
        type: blk.chartType === "donut" ? "pie" : blk.chartType || "bar",
        title: blk.title || "",
        style: wStyle,
        ...(Array.isArray(blk.alertRules) ? { alertRules: blk.alertRules } : {}),
        dataConfig: {
          ...(blk.dataConfig && typeof blk.dataConfig === "object" ? blk.dataConfig : {}),
          datasetCode: dsCode,
          xField: blk.xField || blk.dataConfig?.xField || "",
          yField: blk.yField || blk.dataConfig?.yField || "",
          yField2: blk.yField2 || blk.dataConfig?.yField2 || "",
          valueField: blk.valueField || blk.dataConfig?.valueField || blk.yField || "",
          columns: (Array.isArray(blk.columns) && blk.columns.length ? blk.columns : blk.dataConfig?.columns) || dsObj.fields.slice(0, 6),
        },
      };
      renderBiWidget(host, widget, { [dsCode]: dsObj }, {});
      // 图片块加载完成后，若未手动设定宽度则按原图自然宽高比精确贴合外框宽度（裁剪/缩放/旋转已统一由 renderImageWidget 渲染）
      if (isImg) {
        const imgEl = host.querySelector("img");
        const card = host.closest(".doc-atom-block");
        const syncImgTightBox = () => {
          if (!imgEl || !card || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
          if (!blk.w || Number(blk.w) <= 0) {
            const surface = stage.querySelector(".doc-paged-surface");
            const maxW = Math.max(200, (surface?.clientWidth || 640) - 4);
            const hPx = Number(blk.height || host.offsetHeight || 220);
            const fitW = Math.max(80, Math.min(Math.round(maxW), Math.round((hPx * imgEl.naturalWidth) / imgEl.naturalHeight)));
            blk.w = fitW;
            card.style.width = `${fitW}px`;
            this._syncFloatBackOverlayRects(stage);
            this._schedulePaginationReflow();
          }
        };
        if (imgEl) {
          if (imgEl.complete && imgEl.naturalWidth) syncImgTightBox();
          else imgEl.addEventListener("load", syncImgTightBox, { once: true });
        }
      }
    });

    // 1.5 文档静态表格单元格内嵌组件实时渲染
    const cwHosts = [...stage.querySelectorAll("[data-doc-cw-host]")];
    if (cwHosts.length) {
      const cwItems = [];
      const cwNeedDs = new Set();
      cwHosts.forEach((host) => {
        const spec = String(host.dataset.docCwHost || "");
        const sepIdx = spec.lastIndexOf("|");
        if (sepIdx < 0) return;
        const bid = spec.slice(0, sepIdx);
        const key = spec.slice(sepIdx + 1);
        const blk = blocks.find((b) => b.id === bid);
        const cw = blk?.staticGrid?.cells?.[key]?.widget;
        if (!cw) return;
        cwItems.push({ host, cw });
        if (cw.datasetCode && !this._dsDataCache.has(cw.datasetCode)) cwNeedDs.add(cw.datasetCode);
      });
      if (cwNeedDs.size) {
        await Promise.all(
          [...cwNeedDs].map(async (code) => {
            try {
              const res = await api.queryDatasetByCode(code, {});
              this._dsDataCache.set(code, { fields: res.fields || [], rows: (res.rows || []).slice(0, 60) });
            } catch {
              this._dsDataCache.set(code, { fields: [], rows: [] });
            }
          })
        );
      }
      if (this._docCwResizeObservers) {
        this._docCwResizeObservers.forEach((ro) => ro.disconnect());
      }
      this._docCwResizeObservers = [];
      cwItems.forEach(({ host, cw }) => {
        if (!document.body.contains(host)) return;
        const dsCode = cw.datasetCode || "__empty";
        const dsObj = this._dsDataCache.get(cw.datasetCode) || { fields: [], rows: [] };
        const wStyle = cw.chartType === "image" ? { ...(cw.style || {}), fit: cw.style?.fit || "fill" } : cw.style || {};
        const widgetPayload = {
          id: cw.id || `doc_cw_${Math.random().toString(36).slice(2, 7)}`,
          type: cw.chartType === "donut" ? "pie" : cw.chartType || "bar",
          title: cw.title || "",
          style: wStyle,
          dataConfig: {
            datasetCode: dsCode,
            xField: cw.xField || "",
            yField: cw.yField || "",
            yField2: cw.yField2 || "",
            valueField: cw.valueField || cw.yField || "",
            columns: (Array.isArray(cw.columns) && cw.columns.length ? cw.columns : dsObj.fields.slice(0, 6)),
          },
        };
        const paintOne = () => {
          if (!document.body.contains(host)) return;
          renderBiWidget(host, widgetPayload, { [dsCode]: dsObj }, {});
        };
        paintOne();
        if (typeof ResizeObserver !== "undefined") {
          let raf = 0;
          let lastW = host.clientWidth;
          let lastH = host.clientHeight;
          const ro = new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (!rect) return;
            const nw = Math.round(rect.width);
            const nh = Math.round(rect.height);
            if (Math.abs(nw - lastW) < 2 && Math.abs(nh - lastH) < 2) return;
            lastW = nw;
            lastH = nh;
            if (!raf) {
              raf = requestAnimationFrame(() => {
                raf = 0;
                paintOne();
              });
            }
          });
          ro.observe(host);
          this._docCwResizeObservers.push(ro);
        }
      });
      this._schedulePaginationReflow();
    }

    // 2. 嵌入报表实时表格预览
    const rHosts = [...stage.querySelectorAll("[data-live-report]")];
    for (const host of rHosts) {
      if (!document.body.contains(host)) continue;
      const blk = blocks[Number(host.dataset.liveReport)];
      if (!blk) continue;
      const rpt = this.reports.find((r) => r.id === Number(blk.reportId) || (blk.reportCode && r.code === blk.reportCode));
      if (!rpt) {
        host.innerHTML = `<span style="font-size:11px;color:var(--text-tertiary);">未选择表单模板</span>`;
        continue;
      }
      const cacheKey = `${rpt.id}:${blk.sheetIndex || 0}`;
      let rendered = this._rptRenderCache.get(cacheKey);
      if (!rendered) {
        try {
          rendered = await api.renderReport(rpt.id, {});
          this._rptRenderCache.set(cacheKey, rendered);
        } catch (err) {
          host.innerHTML = `<span style="font-size:11px;color:var(--danger);">${esc(err.message)}</span>`;
          continue;
        }
      }
      if (!document.body.contains(host)) continue;
      const sheet = (rendered.sheets || [])[Number(blk.sheetIndex || 0)] || (rendered.sheets || [])[0];
      if (!sheet) { host.innerHTML = "—"; continue; }
      const maxR = Math.min(sheet.rows || 0, Number(blk.maxRows || 12), 14);
      const maxC = Math.min(sheet.cols || 0, 12);
      const cells = sheet.cells || {};
      const merges = sheet.merges || [];
      const skip = new Set();
      const spanMap = new Map();
      merges.forEach((m) => {
        if (m.r1 >= maxR || m.c1 >= maxC) return;
        const rs = Math.min(m.r2, maxR - 1) - m.r1 + 1;
        const cs = Math.min(m.c2, maxC - 1) - m.c1 + 1;
        spanMap.set(`${m.r1},${m.c1}`, { rs, cs });
        for (let rr = m.r1; rr < m.r1 + rs; rr++) {
          for (let cc = m.c1; cc < m.c1 + cs; cc++) {
            if (rr !== m.r1 || cc !== m.c1) skip.add(`${rr},${cc}`);
          }
        }
      });
      let usedR = 0, usedC = 0;
      for (let r = 0; r < maxR; r++) {
        for (let c = 0; c < maxC; c++) {
          if (String((cells[`${r},${c}`] || {}).display ?? "").trim()) { usedR = Math.max(usedR, r + 1); usedC = Math.max(usedC, c + 1); }
        }
      }
      let theadTr = "";
      let trs = "";
      for (let r = 0; r < Math.max(usedR, 1); r++) {
        let tds = "";
        for (let c = 0; c < Math.max(usedC, 1); c++) {
          const k = `${r},${c}`;
          if (skip.has(k)) continue;
          const cell = cells[k] || {};
          const st = cell.style || {};
          const sp = spanMap.get(k);
          const spAttr = sp ? `${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ""}${sp.cs > 1 ? ` colspan="${sp.cs}"` : ""}` : "";
          const stEffColor = this._resolveContrastFg(st.bg || "", st.color || "");
          const stBgRgb = this._parseCssColorRgb(st.bg || "");
          const stIsLight = stBgRgb ? (this._colorLuminance(stBgRgb) > 0.56) : !this._isDarkDocPaper();
          const css = [
            st.bg ? `background:${st.bg}` : "",
            stEffColor ? `color:${stEffColor}` : "",
            st.bold ? "font-weight:700" : "",
            st.align ? `text-align:${st.align}` : "",
          ].filter(Boolean).join(";");
          tds += `<td${spAttr} style="${css}">${esc(cell.display ?? "")}</td>`;
        }
        trs += `<tr>${tds}</tr>`;
      }
      host.innerHTML = `<table class="doc-preview-tbl"><tbody>${trs}</tbody></table>`;
    }
    this._syncFloatBackOverlayRects(stage);
  }

  _handleBlockAction(act, idx) {
    if (this.locked) { showToast("当前文档已锁定，无法调整或删除内容块", "warn"); return; }
    const arr = this.config.blocks;
    if (idx < 0 || idx >= arr.length) return;
    if (act === "del") {
      this._pushUndo();
      arr.splice(idx, 1);
      if (!arr.length) {
        const initBlk = { id: `b_p_${Date.now().toString(36)}`, type: "paragraph", align: "left", text: "" };
        arr.push(initBlk);
        this.selectedBlockId = initBlk.id;
      } else {
        this.selectedBlockId = arr[Math.min(idx, arr.length - 1)]?.id || null;
      }
    } else if (act === "up" && idx > 0) {
      this._pushUndo();
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
    } else if (act === "down" && idx < arr.length - 1) {
      this._pushUndo();
      [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
    } else if (act === "dup") {
      this._pushUndo();
      const copy = structuredClone(arr[idx]);
      copy.id = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 4)}`;
      if (copy.layoutMode === "float_front" || copy.layoutMode === "float_back") {
        const cl = this._clampDocBlockBounds(copy, { x: Number(copy.x ?? 36) + 20, y: Number(copy.y ?? 80) + 20 });
        copy.x = cl.x;
        copy.y = cl.y;
        copy.w = cl.w;
      }
      arr.splice(idx + 1, 0, copy);
      this.selectedBlockId = copy.id;
    }
    this.renderStage();
    this.syncToolbarUI();
    this.renderProps();
  }

  renderProps() {
    const box = document.getElementById("docPropInspector");
    if (!box) return;
    if (!this.config) { box.innerHTML = ""; return; }

    const parts = [];
    if (this.config.mode === "template") {
      const k = this.selectedPlaceholderKey;
      const bind = k ? this.config.templateBindings[k] || { kind: "text" } : null;
      if (k && bind) {
        const dsOpts = [`<option value="">—</option>`]
          .concat(this.datasets.map((d) => `<option value="${esc(d.code)}" ${bind.datasetCode === d.code ? "selected" : ""}>${esc(d.name)}</option>`))
          .join("");
        const dsObj = this.datasets.find((d) => d.code === bind.datasetCode);
        const fields = dsObj?.fields || [];
        const fOpts = (val, allowEmpty = true) =>
          (allowEmpty ? [`<option value="">—</option>`] : [])
            .concat(fields.map((f) => `<option value="${esc(f)}" ${val === f ? "selected" : ""}>${esc(f)}</option>`))
            .join("");

        let extraHtml = `
          <div class="prop-row prop-row-2">
            <div><label>类型</label><select class="ctrl-select" id="dpTplKind">
              <option value="text" ${bind.kind === "text" ? "selected" : ""}>文本/指标</option>
              <option value="table" ${bind.kind === "table" ? "selected" : ""}>动态表格</option>
              <option value="report" ${bind.kind === "report" ? "selected" : ""}>嵌入表单</option>
              <option value="chart" ${bind.kind === "chart" ? "selected" : ""}>可视化控件</option>
            </select></div>
            <div><label>数据集</label><select class="ctrl-select" id="dpTplDs">${dsOpts}</select></div>
          </div>`;

        if (bind.kind === "report") {
          const rOpts = [`<option value="">—</option>`]
            .concat(this.reports.map((r) => `<option value="${esc(r.code)}" ${bind.reportCode === r.code ? "selected" : ""}>${esc(r.name)}</option>`))
            .join("");
          extraHtml += `
            <div class="prop-row"><label>表单模板</label><select class="ctrl-select" id="dpTplRptCode">${rOpts}</select></div>
            <div class="prop-row prop-row-2">
              <div><label>Sheet序号</label><input type="number" class="ctrl-input" id="dpTplSheetIdx" value="${bind.sheetIndex || 0}" min="0" /></div>
              <div><label>最大行数</label><input type="number" class="ctrl-input" id="dpTplMaxRows" value="${bind.maxRows || 40}" min="1" max="200" /></div>
            </div>`;
        } else if (bind.kind === "text") {
          extraHtml += `
            <div class="prop-row prop-row-2">
              <div><label>聚合</label><select class="ctrl-select" id="dpTplAgg">
                <option value="" ${!bind.agg ? "selected" : ""}>表达式</option>
                <option value="sum" ${bind.agg === "sum" ? "selected" : ""}>SUM</option>
                <option value="avg" ${bind.agg === "avg" ? "selected" : ""}>AVG</option>
                <option value="max" ${bind.agg === "max" ? "selected" : ""}>MAX</option>
                <option value="min" ${bind.agg === "min" ? "selected" : ""}>MIN</option>
                <option value="count" ${bind.agg === "count" ? "selected" : ""}>COUNT</option>
                <option value="first" ${bind.agg === "first" ? "selected" : ""}>FIRST</option>
              </select></div>
              <div><label>字段</label><select class="ctrl-select" id="dpTplField">${fOpts(bind.field)}</select></div>
            </div>
            <div class="prop-row"><label>表达式/文本</label><textarea class="ctrl-input" id="dpTplExpr" rows="3" style="height:auto;">${esc(bind.expr || "")}</textarea></div>
            <div class="prop-row"><label><input type="checkbox" id="dpTplRmb" ${bind.rmbUpper ? "checked" : ""} /> 人民币大写</label></div>`;
        } else if (bind.kind === "table") {
          const cols = new Set(bind.columns || []);
          const checks = fields
            .map((f) => `<label class="chk-pill"><input type="checkbox" class="dp-tpl-col" value="${esc(f)}" ${cols.has(f) ? "checked" : ""} /> ${esc(f)}</label>`)
            .join("");
          extraHtml += `
            <div class="prop-row"><label>表格标题</label><input class="ctrl-input" id="dpTplTitle" value="${esc(bind.title || "")}" /></div>
            <div class="prop-row"><label>最大行数</label><input type="number" class="ctrl-input" id="dpTplMaxRows" value="${bind.maxRows || 25}" /></div>
            <div class="prop-row"><label>展示列</label><div class="chk-wrap">${checks || "—"}</div></div>`;
        } else if (bind.kind === "chart") {
          extraHtml += `
            <div class="prop-row"><label>图表标题</label><input class="ctrl-input" id="dpTplTitle" value="${esc(bind.title || "")}" /></div>
            <div class="prop-row prop-row-2">
              <div><label>图型</label><select class="ctrl-select" id="dpTplChType">
                <option value="bar" ${bind.chartType === "bar" ? "selected" : ""}>柱状图</option>
                <option value="line" ${bind.chartType === "line" ? "selected" : ""}>折线图</option>
                <option value="pie" ${bind.chartType === "pie" ? "selected" : ""}>饼图</option>
                <option value="donut" ${bind.chartType === "donut" ? "selected" : ""}>环形图</option>
              </select></div>
              <div><label>X 轴</label><select class="ctrl-select" id="dpTplX">${fOpts(bind.xField)}</select></div>
            </div>
            <div class="prop-row prop-row-2">
              <div><label>Y 轴</label><select class="ctrl-select" id="dpTplY">${fOpts(bind.yField)}</select></div>
              <div><label>对比 Y2</label><select class="ctrl-select" id="dpTplY2">${fOpts(bind.yField2)}</select></div>
            </div>`;
        }
        parts.push(`<div class="prop-section"><div class="prop-title">占位符 · {{${esc(k)}}}</div>${extraHtml}</div>`);
      }
    } else {
      const blk = this.selectedBlock;
      if (blk) parts.push(this._buildBlockPropsHtml(blk));
    }

    // 文档运行查询参数配置（支持文本/下拉/多选/日期/日期范围）
    const dParams = this.config.params || [];
    const paramRowsHtml = dParams
      .map(
        (p, i) => `<div style="border:1px solid var(--border-subtle);border-radius:4px;padding:5px;margin-bottom:5px;background:var(--bg-subtle);">
          <div class="prop-row prop-row-2" style="margin-bottom:4px;">
            <input class="ctrl-input mono dp-prm" data-pi="${i}" data-pk="name" value="${esc(p.name || "")}" placeholder="参数名" />
            <input class="ctrl-input dp-prm" data-pi="${i}" data-pk="label" value="${esc(p.label || "")}" placeholder="标签" />
          </div>
          <div class="prop-row prop-row-2" style="margin-bottom:4px;">
            <select class="ctrl-select dp-prm" data-pi="${i}" data-pk="type">
              <option value="text" ${(p.type || "text") === "text" ? "selected" : ""}>文本</option>
              <option value="select" ${p.type === "select" ? "selected" : ""}>单选</option>
              <option value="multi_select" ${p.type === "multi_select" ? "selected" : ""}>多选</option>
              <option value="date" ${p.type === "date" ? "selected" : ""}>日期</option>
              <option value="date_range" ${p.type === "date_range" ? "selected" : ""}>日期范围</option>
            </select>
            <input class="ctrl-input dp-prm" data-pi="${i}" data-pk="default" value="${esc(p.default || "")}" placeholder="默认值" />
          </div>
          <div class="toolbar-inline" style="justify-content:space-between;">
            <input class="ctrl-input dp-prm" style="flex:1;" data-pi="${i}" data-pk="options" value="${esc(Array.isArray(p.options) ? p.options.join(",") : (p.options || ""))}" placeholder="选项(逗号分隔)" />
            <button class="btn btn-xs btn-danger dp-prm-del" data-pi="${i}">✕</button>
          </div>
        </div>`
      )
      .join("");
    parts.push(`
      <div class="prop-section">
        <div class="prop-title" style="display:flex;justify-content:space-between;align-items:center;">
          <span>查询参数 (${dParams.length})</span>
          <button class="btn btn-xs" id="btnDpAddParam">+ 参数</button>
        </div>
        ${paramRowsHtml || '<div style="font-size:11px;color:var(--text-tertiary);">—</div>'}
      </div>`);

    box.innerHTML = parts.join("");
    this._bindPropInputs(box);
  }

  _buildBlockPropsHtml(blk) {
    const dsOpts = [`<option value="">—</option>`]
      .concat(this.datasets.map((d) => `<option value="${esc(d.code)}" ${blk.datasetCode === d.code ? "selected" : ""}>${esc(d.name)}</option>`))
      .join("");
    const dsObj = this.datasets.find((d) => d.code === blk.datasetCode);
    const fields = dsObj?.fields || [];

    let body = "";
    if (blk.type === "cover_banner") {
      body = `
        <div class="prop-row"><label>封面标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "")}" /></div>
        <div class="prop-row"><label>副标题/部门</label><input class="ctrl-input" id="dpSubTitle" value="${esc(blk.subtitle || "")}" /></div>
        <div class="prop-row"><label>封面日期</label><input class="ctrl-input mono" id="dpCoverDate" value="${esc(blk.date || "#{_today}")}" /></div>`;
    } else if (blk.type === "toc_preview") {
      body = `<div class="prop-row"><label>目录标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "目    录")}" /></div>`;
    } else if (blk.type === "heading") {
      body = `
        <div class="prop-row prop-row-2">
          <div><label>级别</label><select class="ctrl-select" id="dpLvl"><option value="1" ${blk.level === 1 ? "selected" : ""}>H1</option><option value="2" ${blk.level === 2 ? "selected" : ""}>H2</option><option value="3" ${blk.level === 3 ? "selected" : ""}>H3</option></select></div>
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign"><option value="left" ${blk.align === "left" ? "selected" : ""}>Left</option><option value="center" ${blk.align === "center" ? "selected" : ""}>Center</option><option value="right" ${blk.align === "right" ? "selected" : ""}>Right</option></select></div>
        </div>
        <div class="prop-row"><label>内容</label><input class="ctrl-input" id="dpText" value="${esc(blk.text)}" /></div>`;
    } else if (blk.type === "paragraph" || blk.type === "callout") {
      body = `
        <div class="prop-row"><label>文本 / 表达式</label><textarea class="ctrl-input" id="dpText" rows="4" style="height:auto;">${esc(blk.text)}</textarea></div>
        <div class="toolbar-inline">
          <button class="btn btn-xs" data-ins="#{_today}">+日期</button>
          <button class="btn btn-xs" data-ins="#{_now}">+时间</button>
          <button class="btn btn-xs" data-ins="=RMBUPPER(#{kpi_monthly.sum(revenue)})">+大写</button>
        </div>`;
    } else if (blk.type === "ai_analysis") {
      body = `
        <div class="prop-row"><label>分析标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "AI 智能分析与决策建议")}" /></div>
        <div class="prop-row"><label>分析风格</label><select class="ctrl-select" id="dpAiStyle">
          <option value="executive" ${blk.style === "executive" ? "selected" : ""}>精炼管理结论</option>
          <option value="diagnostic" ${blk.style === "diagnostic" ? "selected" : ""}>异常诊断排查</option>
          <option value="action" ${blk.style === "action" ? "selected" : ""}>行动建议清单</option>
        </select></div>
        <div class="prop-row"><label>附加数据集</label><select class="ctrl-select" id="dpDs">${dsOpts}</select></div>
        <div class="prop-row"><label>预设提示词</label><textarea class="ctrl-input" id="dpAiPrompt" rows="3" style="height:auto;">${esc(blk.prompt || "")}</textarea></div>
        <div class="prop-row">
          <label class="chk-pill" style="width:100%;justify-content:flex-start;">
            <input type="checkbox" id="dpAiLocked" ${blk.locked ? "checked" : ""} /> 锁定结论（预览/导出直接复用）
          </label>
        </div>
        <div class="prop-row"><label>锁定正文</label><textarea class="ctrl-input" id="dpAiLockedText" rows="3" style="height:auto;" placeholder="留空则自动动态生成，刷新后自动填充">${esc(blk.lockedText || blk.previewText || "")}</textarea></div>
        <div class="toolbar-inline"><button type="button" class="btn btn-xs btn-primary" id="btnDpRunAiDoc">✦ 强制刷新分析</button></div>`;
    } else if (blk.type === "kpi") {
      const itemsHtml = (blk.items || [])
        .map(
          (it, idx) => `<div class="prop-row prop-row-2">
            <input class="ctrl-input dp-kpi-lbl" data-i="${idx}" value="${esc(it.label)}" placeholder="指标名" />
            <input class="ctrl-input dp-kpi-expr" data-i="${idx}" value="${esc(it.expr)}" placeholder="#{ds.sum(f)}" />
          </div>`
        )
        .join("");
      body = `${itemsHtml}<button class="btn btn-xs" id="btnDpAddKpi">+ 指标项</button>`;
    } else if (blk.type === "table") {
      const lMode = blk.layoutMode || "inline";
      const isFloat = lMode === "float_front" || lMode === "float_back";
      const layoutPropsHtml = `
        <div class="prop-row prop-row-2">
          <div><label>文字环绕</label><select class="ctrl-select" id="dpLayoutMode">
            ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${lMode === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
          </select></div>
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign">
            <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
            <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
            <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
          </select></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>宽(px,0=自动)</label><input type="number" class="ctrl-input" id="dpWidth" value="${blk.w || 0}" min="0" max="1100" /></div>
          <div><label>高(px,0=自动)</label><input type="number" class="ctrl-input" id="dpHeight" value="${blk.height || 0}" min="0" max="680" /></div>
        </div>
        ${isFloat ? `<div class="prop-row prop-row-2">
          <div><label>X 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosX" value="${blk.x ?? 36}" min="0" max="1100" /></div>
          <div><label>Y 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosY" value="${blk.y ?? 80}" min="0" max="2400" /></div>
        </div>` : ""}`;
      if (blk.staticGrid || blk.staticRows) {
        const g = blk.staticGrid || { rows: (blk.staticRows || []).length, cols: (blk.columns || []).length };
        body = `
          <div class="prop-row"><label>表格标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "")}" /></div>
          ${layoutPropsHtml}
          <div class="prop-row"><label>规格</label><div class="mono" style="font-size:12px;color:var(--text-secondary);">${g.rows || 0} 行 × ${g.cols || 0} 列 · 风格：${esc(g.tblStyle || "grid")}</div></div>
          <div class="prop-row"><button type="button" class="btn btn-sm btn-primary" id="btnDpOpenTblModal" style="width:100%;">⚙ 打开表格参数配置弹窗</button></div>`;
      } else {
        const cols = new Set(blk.columns || []);
        const checks = fields
          .map((f) => `<label class="chk-pill"><input type="checkbox" class="dp-tbl-col" value="${esc(f)}" ${cols.has(f) ? "checked" : ""} /> ${esc(f)}</label>`)
          .join("");
        body = `
          <div class="prop-row"><label>标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "")}" /></div>
          ${layoutPropsHtml}
          <div class="prop-row"><label>数据集</label><select class="ctrl-select" id="dpDs">${dsOpts}</select></div>
          <div class="prop-row"><label>最大行数</label><input type="number" class="ctrl-input" id="dpMaxRows" value="${blk.maxRows || 20}" min="1" max="200" /></div>
          <div class="prop-row"><label>列字段</label><div class="chk-wrap">${checks || "—"}</div></div>`;
      }
    } else if (blk.type === "report") {
      const rOpts = [`<option value="">—</option>`]
        .concat(this.reports.map((r) => `<option value="${r.id}" ${Number(blk.reportId) === r.id || (blk.reportCode && blk.reportCode === r.code) ? "selected" : ""}>${esc(r.name)} (${esc(r.code)})</option>`))
        .join("");
      const lMode = blk.layoutMode || "inline";
      const isFloat = lMode === "float_front" || lMode === "float_back";
      body = `
        <div class="prop-row"><label>表单模板</label><select class="ctrl-select" id="dpRptId">${rOpts}</select></div>
        <div class="prop-row"><label>标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "")}" /></div>
        <div class="prop-row prop-row-2">
          <div><label>文字环绕</label><select class="ctrl-select" id="dpLayoutMode">
            ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${lMode === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
          </select></div>
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign">
            <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
            <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
            <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
          </select></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>宽(px,0=自动)</label><input type="number" class="ctrl-input" id="dpWidth" value="${blk.w || 0}" min="0" max="1100" /></div>
          <div><label>高(px,0=自动)</label><input type="number" class="ctrl-input" id="dpHeight" value="${blk.height || 0}" min="0" max="680" /></div>
        </div>
        ${isFloat ? `<div class="prop-row prop-row-2">
          <div><label>X 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosX" value="${blk.x ?? 36}" min="0" max="1100" /></div>
          <div><label>Y 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosY" value="${blk.y ?? 80}" min="0" max="2400" /></div>
        </div>` : ""}
        <div class="prop-row prop-row-2">
          <div><label>Sheet序号</label><input type="number" class="ctrl-input" id="dpSheetIdx" value="${blk.sheetIndex || 0}" min="0" max="10" /></div>
          <div><label>最大行数</label><input type="number" class="ctrl-input" id="dpMaxRows" value="${blk.maxRows || 35}" min="1" max="200" /></div>
        </div>`;
    } else if (blk.type === "chart") {
      const st = blk.style || {};
      const curW = blk.chartType === "donut" ? "pie" : blk.chartType || "bar";
      const wOpts = SHARED_BI_WIDGET_TYPES
        .map((w) => `<option value="${w.type}" ${curW === w.type ? "selected" : ""}>${esc(t(w.labelKey) || w.fallback)}</option>`)
        .join("");
      const fOpts = (val, allowEmpty = false) =>
        (allowEmpty ? [`<option value="">无</option>`] : [])
          .concat(fields.map((f) => `<option value="${esc(f)}" ${val === f ? "selected" : ""}>${esc(f)}</option>`))
          .join("");
      let styleExtra = "";
      if (curW === "image") {
        const isLocalImg = String(st.url || "").startsWith("data:image/");
        styleExtra = `<div class="prop-row"><label>图片源</label><div style="display:flex;gap:4px;align-items:center;"><input class="ctrl-input mono" id="dpWUrl" value="${esc(isLocalImg ? "" : (st.url || ""))}" placeholder="${isLocalImg ? "[已加载本地图片]" : "https://..."}" style="flex:1;min-width:0;" /><button type="button" class="btn btn-xs" id="btnDpPickWImg" title="从本地文件目录加载图片">📁</button><input type="file" id="dpWImgFile" accept="image/*" style="display:none;" /></div></div>
        <div class="prop-row"><label>图片编辑</label><button type="button" class="btn btn-xs" id="btnDpImgTx" style="width:100%;">✂ 裁剪 / 放大 / 缩小 / 旋转</button></div>`;
      } else if (curW === "iframe") {
        styleExtra = `<div class="prop-row"><label>URL</label><input class="ctrl-input mono" id="dpWUrl" value="${esc(st.url || "")}" placeholder="https://..." /></div>`;
      } else if (curW === "marquee") {
        styleExtra = `<div class="prop-row"><label>公告内容</label><input class="ctrl-input" id="dpWText" value="${esc(st.text || "")}" /></div>`;
      } else if (["kpi", "gauge", "liquid"].includes(curW)) {
        styleExtra = `<div class="prop-row prop-row-2">
          <div><label>聚合</label><select class="ctrl-select" id="dpWAgg">
            <option value="sum" ${(st.agg || "sum") === "sum" ? "selected" : ""}>SUM</option>
            <option value="avg" ${st.agg === "avg" ? "selected" : ""}>AVG</option>
            <option value="max" ${st.agg === "max" ? "selected" : ""}>MAX</option>
            <option value="min" ${st.agg === "min" ? "selected" : ""}>MIN</option>
            <option value="count" ${st.agg === "count" ? "selected" : ""}>COUNT</option>
          </select></div>
          <div><label>单位</label><input class="ctrl-input" id="dpWUnit" value="${esc(st.unit || "")}" /></div>
        </div>
        <div class="prop-row"><label>目标上限</label><input type="number" class="ctrl-input" id="dpWMax" value="${st.max || 100}" /></div>`;
      }
      const lMode = blk.layoutMode || "inline";
      const isFloat = lMode === "float_front" || lMode === "float_back";
      body = `
        <div class="prop-row"><label>标题</label><input class="ctrl-input" id="dpTitle" value="${esc(blk.title || "")}" /></div>
        <div class="prop-row prop-row-2">
          <div><label>控件类型</label><select class="ctrl-select" id="dpChartType">${wOpts}</select></div>
          <div><label>文字环绕</label><select class="ctrl-select" id="dpLayoutMode">
            ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${lMode === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
          </select></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign">
            <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
            <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
            <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
          </select></div>
          <div><label>宽(px,0=自动)</label><input type="number" class="ctrl-input" id="dpWidth" value="${blk.w || 0}" min="0" max="1100" /></div>
        </div>
        <div class="prop-row"><label>高(px)</label><input type="number" class="ctrl-input" id="dpHeight" value="${blk.height || 220}" min="64" max="680" /></div>
        <div class="prop-row prop-row-2">
          <div><label>旋转角度</label><select class="ctrl-select" id="dpRotate">
            <option value="0" ${!Number(blk.rotate) ? "selected" : ""}>0°</option>
            <option value="90" ${Number(blk.rotate) === 90 ? "selected" : ""}>90°</option>
            <option value="180" ${Number(blk.rotate) === 180 ? "selected" : ""}>180°</option>
            <option value="270" ${Number(blk.rotate) === 270 ? "selected" : ""}>270°</option>
          </select></div>
          <div style="display:flex;align-items:flex-end;padding-bottom:3px;"><label class="chk-pill"><input type="checkbox" id="dpAutoCaption" ${blk.autoCaption ? "checked" : ""} /> 自动图注</label></div>
        </div>
        ${isFloat ? `<div class="prop-row prop-row-2">
          <div><label>X 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosX" value="${blk.x ?? 36}" min="0" max="1100" /></div>
          <div><label>Y 坐标(px)</label><input type="number" class="ctrl-input" id="dpPosY" value="${blk.y ?? 80}" min="0" max="2400" /></div>
        </div>` : ""}
        <div class="prop-row"><label>数据集</label><select class="ctrl-select" id="dpDs">${dsOpts}</select></div>
        <div class="prop-row prop-row-2">
          <div><label>X / 维度</label><select class="ctrl-select" id="dpXField">${fOpts(blk.xField, true)}</select></div>
          <div><label>Y / 数值</label><select class="ctrl-select" id="dpYField">${fOpts(blk.yField, true)}</select></div>
        </div>
        <div class="prop-row"><label>对比 Y2</label><select class="ctrl-select" id="dpYField2">${fOpts(blk.yField2, true)}</select></div>
        ${wt === "ec_stacked_bar" ? `<div class="prop-row"><label>堆积模式</label><select class="ctrl-select" id="dpWStackPct"><option value="0" ${!st.stackPct ? "selected" : ""}>标准绝对值堆积</option><option value="1" ${st.stackPct ? "selected" : ""}>100% 百分比堆积</option></select></div>` : ""}
        ${wt === "ec_mindmap" ? `<div class="prop-row"><label>导图布局</label><select class="ctrl-select" id="dpWMindmapLayout"><option value="orthogonal" ${(st.mindmapLayout || "orthogonal") === "orthogonal" ? "selected" : ""}>正交树状</option><option value="radial" ${st.mindmapLayout === "radial" ? "selected" : ""}>径向发散</option></select></div>` : ""}
        ${wt === "xy_curve" ? `<div class="prop-row prop-row-2"><div><label>X 列前缀</label><input class="ctrl-input mono" id="dpWXyXPref" value="${esc(st.xyXPrefix || "")}" placeholder="如 p" /></div><div><label>Y 列前缀</label><input class="ctrl-input mono" id="dpWXyYPref" value="${esc(st.xyYPrefix || "")}" placeholder="如 o" /></div></div>
        <div class="prop-row prop-row-2"><div><label>数据形态</label><select class="ctrl-select" id="dpWXyLayout"><option value="auto" ${(st.xyLayout || "auto") === "auto" ? "selected" : ""}>自动识别</option><option value="wide_pairs" ${st.xyLayout === "wide_pairs" ? "selected" : ""}>成对横表</option><option value="tall" ${st.xyLayout === "tall" ? "selected" : ""}>纵表(X,Y)</option></select></div><div><label>平滑</label><select class="ctrl-select" id="dpWXySmooth"><option value="1" ${st.smooth !== false ? "selected" : ""}>平滑样条</option><option value="0" ${st.smooth === false ? "selected" : ""}>直线折线</option></select></div></div>` : ""}
        ${styleExtra}`;
    } else if (blk.type === "textbox") {
      body = `
        <div class="prop-row"><label>文本内容</label><textarea class="ctrl-input" id="dpText" rows="3" style="height:auto;">${esc(blk.text || "")}</textarea></div>
        <div class="prop-row prop-row-2">
          <div><label>宽(px)</label><input type="number" class="ctrl-input" id="dpWidth" value="${blk.w || 320}" min="100" max="900" /></div>
          <div><label>高(px)</label><input type="number" class="ctrl-input" id="dpHeight" value="${blk.height || 84}" min="36" max="600" /></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign">
            <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
            <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
            <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
          </select></div>
          <div><label>边框线宽</label><input type="number" class="ctrl-input" id="dpBorderWidth" value="${blk.borderWidth ?? 1.5}" min="0" max="8" step="0.5" /></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>填充底色</label><input type="color" class="ctrl-input" id="dpBgColor" value="${esc(blk.bg || "#F8FAFC")}" /></div>
          <div><label>边框颜色</label><input type="color" class="ctrl-input" id="dpBorderColor" value="${esc(blk.borderColor || "#2563EB")}" /></div>
        </div>`;
    } else if (blk.type === "shape") {
      const stp = blk.shapeType || "rect";
      const shapeOpts = DOC_SHAPE_FLAT.map((s) => `<option value="${s.id}" ${stp === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("");
      body = `
        <div class="prop-row prop-row-2">
          <div><label>形状类型 (30)</label><select class="ctrl-select" id="dpShapeType">${shapeOpts}</select></div>
          <div><label>文字环绕</label><select class="ctrl-select" id="dpLayoutMode">
            ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${(blk.layoutMode || "inline") === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
          </select></div>
        </div>
        <div class="prop-row"><label>形状内文字</label><input class="ctrl-input" id="dpText" value="${esc(blk.text || "")}" /></div>
        <div class="prop-row prop-row-2">
          <div><label>宽(px)</label><input type="number" class="ctrl-input" id="dpWidth" value="${blk.w || 180}" min="24" max="900" /></div>
          <div><label>高(px)</label><input type="number" class="ctrl-input" id="dpHeight" value="${blk.height || 76}" min="16" max="600" /></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>填充底色</label><input type="color" class="ctrl-input" id="dpBgColor" value="${esc(blk.bg || "#EFF6FF")}" /></div>
          <div><label>描边颜色</label><input type="color" class="ctrl-input" id="dpBorderColor" value="${esc(blk.borderColor || "#2563EB")}" /></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>线宽</label><input type="number" class="ctrl-input" id="dpBorderWidth" value="${blk.borderWidth ?? 2}" min="1" max="8" /></div>
          <div><label>线型</label><select class="ctrl-select" id="dpBorderStyle">
            <option value="solid" ${(blk.borderStyle || "solid") === "solid" ? "selected" : ""}>实线</option>
            <option value="dashed" ${blk.borderStyle === "dashed" ? "selected" : ""}>虚线</option>
            <option value="dotted" ${blk.borderStyle === "dotted" ? "selected" : ""}>点线</option>
          </select></div>
        </div>
        <div class="prop-row prop-row-2">
          <div><label>旋转角度</label><input type="number" class="ctrl-input" id="dpRotate" value="${blk.rotate || 0}" min="-180" max="360" step="15" /></div>
          <div><label>对齐</label><select class="ctrl-select" id="dpAlign">
            <option value="left" ${blk.align === "left" ? "selected" : ""}>居左</option>
            <option value="center" ${(blk.align || "center") === "center" ? "selected" : ""}>居中</option>
            <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
          </select></div>
        </div>`;
    } else if (blk.type === "wordart") {
      body = `
        <div class="prop-row"><label>艺术字内容</label><input class="ctrl-input" id="dpText" value="${esc(blk.text || "")}" /></div>
        <div class="prop-row prop-row-2">
          <div><label>艺术字预设</label><select class="ctrl-select" id="dpWaPreset">
            <option value="gradient_blue" ${(blk.preset || "gradient_blue") === "gradient_blue" ? "selected" : ""}>科技蓝渐变</option>
            <option value="gradient_gold" ${blk.preset === "gradient_gold" ? "selected" : ""}>尊享金渐变</option>
            <option value="outline_dark" ${blk.preset === "outline_dark" ? "selected" : ""}>立体描边</option>
            <option value="shadow_red" ${blk.preset === "shadow_red" ? "selected" : ""}>红头醒目</option>
          </select></div>
          <div><label>字号(px)</label><input type="number" class="ctrl-input" id="dpFontSize" value="${blk.fontSize || 30}" min="16" max="72" /></div>
        </div>`;
    } else if (blk.type === "footnote" || blk.type === "endnote") {
      body = `
        <div class="prop-row"><label>编号标记</label><input class="ctrl-input" id="dpNoteMarker" value="${esc(blk.marker || "")}" /></div>
        <div class="prop-row"><label>注释内容</label><textarea class="ctrl-input" id="dpText" rows="3" style="height:auto;">${esc(blk.text || "")}</textarea></div>`;
    } else if (blk.type === "section_break") {
      body = `
        <div class="prop-row"><label>下节纸张方向</label><select class="ctrl-select" id="dpSecOrient">
          <option value="portrait" ${(blk.orientation || "portrait") === "portrait" ? "selected" : ""}>纵向 (Portrait)</option>
          <option value="landscape" ${blk.orientation === "landscape" ? "selected" : ""}>横向 (Landscape)</option>
        </select></div>`;
    } else if (blk.type === "barcode") {
      body = `
        <div class="prop-row"><label>类型</label><select class="ctrl-select" id="dpCodeType"><option value="barcode" ${blk.codeType === "barcode" ? "selected" : ""}>Code128 条码</option><option value="qrcode" ${blk.codeType === "qrcode" ? "selected" : ""}>QR 二维码</option></select></div>
        <div class="prop-row"><label>内容</label><input class="ctrl-input" id="dpText" value="${esc(blk.text || "")}" /></div>`;
    } else if (blk.type === "signature") {
      body = `
        <div class="prop-row"><label>左侧</label><input class="ctrl-input" id="dpSigL" value="${esc(blk.left || "")}" /></div>
        <div class="prop-row"><label>居中</label><input class="ctrl-input" id="dpSigC" value="${esc(blk.center || "")}" /></div>
        <div class="prop-row"><label>右侧</label><input class="ctrl-input" id="dpSigR" value="${esc(blk.right || "")}" /></div>`;
    } else if (blk.type === "math") {
      body = `
        <div class="prop-row"><label>公式表达式</label><input class="ctrl-input mono" id="dpMathExpr" value="${esc(blk.expr || "")}" /></div>
        <div class="prop-row"><label>右侧编号</label><input class="ctrl-input mono" id="dpMathLabel" value="${esc(blk.label || "")}" placeholder="(1)" /></div>`;
    } else if (blk.type === "code") {
      const langs = ["python", "sql", "javascript", "json", "bash"];
      body = `
        <div class="prop-row"><label>代码语言</label><select class="ctrl-select" id="dpCodeLang">${langs.map((l) => `<option value="${l}" ${(blk.lang || "python") === l ? "selected" : ""}>${l.toUpperCase()}</option>`).join("")}</select></div>
        <div class="prop-row"><label>源代码</label><textarea class="ctrl-input mono" id="dpCodeSrc" rows="6" style="height:auto;">${esc(blk.code || "")}</textarea></div>`;
    }

    const refBtn = (blk.type === "chart" || blk.type === "report")
      ? `<button class="btn btn-xs" id="btnDpRefreshBlockData" title="${esc(t("act.refresh"))}">↻</button>`
      : "";
    return `<div class="prop-section"><div class="prop-title" style="display:flex;justify-content:space-between;align-items:center;"><span>${esc(blk.type.toUpperCase())}</span>${refBtn}</div>${body || "—"}</div>`;
  }

  _bindPropInputs(box) {
    const bindVal = (id, fn, rerenderProps = false) => {
      const el = box.querySelector(`#${id}`);
      if (!el) return;
      el.addEventListener("change", () => {
        this._pushUndo();
        fn(el.value, el);
        this.renderStage();
        if (rerenderProps) this.renderProps();
      });
    };

    // 文档查询参数增删改
    box.querySelector("#btnDpAddParam")?.addEventListener("click", () => {
      this._pushUndo();
      this.config.params = this.config.params || [];
      this.config.params.push({ name: `p${this.config.params.length + 1}`, label: "筛选条件", type: "text", default: "", options: [] });
      this.renderProps();
    });
    box.querySelectorAll(".dp-prm-del").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._pushUndo();
        this.config.params.splice(Number(btn.dataset.pi), 1);
        this.renderProps();
      });
    });
    box.querySelectorAll(".dp-prm").forEach((el) => {
      el.addEventListener("change", () => {
        const p = (this.config.params || [])[Number(el.dataset.pi)];
        if (!p) return;
        this._pushUndo();
        const k = el.dataset.pk;
        p[k] = k === "options" ? el.value.split(",").map((s) => s.trim()).filter(Boolean) : el.value;
      });
    });

    if (this.config.mode === "template" && this.selectedPlaceholderKey) {
      const k = this.selectedPlaceholderKey;
      if (!this.config.templateBindings[k]) this.config.templateBindings[k] = { kind: "text" };
      const bind = this.config.templateBindings[k];
      bindVal("dpTplKind", (v) => (bind.kind = v), true);
      bindVal("dpTplDs", (v) => {
        bind.datasetCode = v;
        const dsObj = this.datasets.find((d) => d.code === v);
        if (dsObj?.fields?.length) {
          if (bind.kind === "table" && !(bind.columns || []).length) bind.columns = dsObj.fields.slice(0, 5);
          if (bind.kind === "chart") { bind.xField = dsObj.fields[0] || ""; bind.yField = dsObj.fields[1] || dsObj.fields[0] || ""; }
          if (bind.kind === "text" && !bind.field) bind.field = dsObj.fields[0] || "";
        }
      }, true);
      bindVal("dpTplAgg", (v) => (bind.agg = v));
      bindVal("dpTplField", (v) => (bind.field = v));
      bindVal("dpTplExpr", (v) => (bind.expr = v));
      bindVal("dpTplTitle", (v) => (bind.title = v));
      bindVal("dpTplMaxRows", (v) => (bind.maxRows = Number(v) || 25));
      bindVal("dpTplChType", (v) => (bind.chartType = v));
      bindVal("dpTplX", (v) => (bind.xField = v));
      bindVal("dpTplY", (v) => (bind.yField = v));
      bindVal("dpTplY2", (v) => (bind.yField2 = v));
      bindVal("dpTplRptCode", (v) => {
        bind.reportCode = v;
        const r = this.reports.find((x) => x.code === v);
        bind.reportId = r ? r.id : null;
      });
      bindVal("dpTplSheetIdx", (v) => (bind.sheetIndex = Number(v) || 0));
      box.querySelector("#dpTplRmb")?.addEventListener("change", (e) => { this._pushUndo(); bind.rmbUpper = e.target.checked; });
      box.querySelectorAll(".dp-tpl-col").forEach((chk) => {
        chk.addEventListener("change", () => {
          this._pushUndo();
          bind.columns = [...box.querySelectorAll(".dp-tpl-col:checked")].map((c) => c.value);
          this.renderStage();
        });
      });
      return;
    }

    const blk = this.selectedBlock;
    if (!blk) return;

    box.querySelector("#btnDpRefreshBlockData")?.addEventListener("click", () => {
      this._dsDataCache.clear();
      this._rptRenderCache.clear();
      this.renderStage();
      showToast(t("act.refresh"), "ok");
    });

    bindVal("dpLvl", (v) => (blk.level = Number(v) || 2));
    bindVal("dpAlign", (v) => (blk.align = v));
    bindVal("dpText", (v) => { blk.text = v; delete blk.html; });
    bindVal("dpTitle", (v) => (blk.title = v));
    bindVal("dpSubTitle", (v) => (blk.subtitle = v));
    bindVal("dpCoverDate", (v) => (blk.date = v));
    bindVal("dpMaxRows", (v) => (blk.maxRows = Number(v) || 20));
    bindVal("dpChartType", (v) => (blk.chartType = v), true);
    bindVal("dpLayoutMode", (v) => {
      this._applyBlockLayoutMode(blk, v);
    }, true);
    bindVal("dpWidth", (v) => (blk.w = Math.max(0, Number(v) || 0)));
    bindVal("dpHeight", (v) => (blk.height = (blk.type === "report" || blk.type === "table") ? Math.max(0, Number(v) || 0) : blk.type === "textbox" || blk.type === "shape" ? Math.max(24, Number(v) || 76) : Math.max(64, Number(v) || 220)));
    box.querySelector("#btnDpOpenTblModal")?.addEventListener("click", () => this._openDocTableModal(blk));
    bindVal("dpRotate", (v) => (blk.rotate = Number(v) || 0));
    box.querySelector("#dpAutoCaption")?.addEventListener("change", (e) => {
      this._pushUndo();
      blk.autoCaption = e.target.checked;
      this.renderStage();
    });
    bindVal("dpShapeType", (v) => (blk.shapeType = v));
    bindVal("dpBgColor", (v) => (blk.bg = v));
    bindVal("dpBorderColor", (v) => (blk.borderColor = v));
    bindVal("dpBorderWidth", (v) => (blk.borderWidth = Math.max(0, Number(v) || 0)));
    bindVal("dpSecOrient", (v) => (blk.orientation = v));
    bindVal("dpPosX", (v) => (blk.x = Math.max(0, Number(v) || 0)));
    bindVal("dpPosY", (v) => (blk.y = Math.max(0, Number(v) || 0)));
    bindVal("dpXField", (v) => (blk.xField = v));
    bindVal("dpYField", (v) => { blk.yField = v; blk.valueField = v; });
    bindVal("dpYField2", (v) => (blk.yField2 = v));
    bindVal("dpWUrl", (v) => { blk.style = blk.style || {}; blk.style.url = v; });
    box.querySelector("#btnDpImgTx")?.addEventListener("click", () => this._openImageCropModal(blk));
    box.querySelector("#btnDpPickWImg")?.addEventListener("click", () => box.querySelector("#dpWImgFile")?.click());
    box.querySelector("#dpWImgFile")?.addEventListener("change", (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return;
        this._pushUndo();
        blk.style = blk.style || {};
        blk.style.url = dataUrl;
        delete blk.style.naturalWidth;
        delete blk.style.naturalHeight;
        if (!blk.title || blk.title === "图片/Logo") blk.title = f.name.replace(/\.[^.]+$/, "");
        await this._applyDocImageBoxSize(blk, false);
        this.renderStage();
        this.renderProps();
        showToast(`已加载本地图片 ${f.name}`, "ok");
      };
      reader.readAsDataURL(f);
      ev.target.value = "";
    });
    bindVal("dpWText", (v) => { blk.style = blk.style || {}; blk.style.text = v; });
    bindVal("dpWAgg", (v) => { blk.style = blk.style || {}; blk.style.agg = v; });
    bindVal("dpWUnit", (v) => { blk.style = blk.style || {}; blk.style.unit = v; });
    bindVal("dpWMax", (v) => { blk.style = blk.style || {}; blk.style.max = Number(v) || 100; });
    bindVal("dpWStackPct", (v) => { blk.style = blk.style || {}; blk.style.stackPct = v === "1"; });
    bindVal("dpWMindmapLayout", (v) => { blk.style = blk.style || {}; blk.style.mindmapLayout = v || "orthogonal"; });
    bindVal("dpWXyXPref", (v) => { blk.style = blk.style || {}; blk.style.xyXPrefix = v.trim(); });
    bindVal("dpWXyYPref", (v) => { blk.style = blk.style || {}; blk.style.xyYPrefix = v.trim(); });
    bindVal("dpWXyLayout", (v) => { blk.style = blk.style || {}; blk.style.xyLayout = v || "auto"; });
    bindVal("dpWXySmooth", (v) => { blk.style = blk.style || {}; blk.style.smooth = v !== "0"; });
    bindVal("dpRptId", (v) => {
      const r = this.reports.find((x) => x.id === Number(v));
      blk.reportId = r ? r.id : null;
      blk.reportCode = r ? r.code : "";
      if (r && !blk.title) blk.title = r.name;
    }, true);
    bindVal("dpSheetIdx", (v) => (blk.sheetIndex = Number(v) || 0));
    bindVal("dpCodeType", (v) => (blk.codeType = v));
    bindVal("dpSigL", (v) => (blk.left = v));
    bindVal("dpSigC", (v) => (blk.center = v));
    bindVal("dpSigR", (v) => (blk.right = v));
    bindVal("dpBorderStyle", (v) => (blk.borderStyle = v));
    bindVal("dpWaPreset", (v) => (blk.preset = v));
    bindVal("dpFontSize", (v) => (blk.fontSize = Number(v) || 30));
    bindVal("dpNoteMarker", (v) => (blk.marker = v));
    bindVal("dpMathExpr", (v) => (blk.expr = v));
    bindVal("dpAiStyle", (v) => (blk.style = v));
    bindVal("dpAiPrompt", (v) => (blk.prompt = v));
    bindVal("dpAiLockedText", (v) => {
      blk.lockedText = v;
      if (v) blk.previewText = v;
    });
    box.querySelector("#dpAiLocked")?.addEventListener("change", (e) => {
      this._pushUndo();
      blk.locked = !!e.target.checked;
      if (blk.locked && !blk.lockedText && blk.previewText) {
        blk.lockedText = blk.previewText;
      }
      this.renderStage();
    });
    box.querySelector("#btnDpRunAiDoc")?.addEventListener("click", async () => {
      try {
        const res = await api.aiDocAnalyze({
          prompt: blk.prompt || "",
          title: blk.title || "AI 智能分析与决策建议",
          style: blk.style || "executive",
          document_id: this.doc?.id || null,
          dataset_code: blk.datasetCode || "",
          force_refresh: true,
        });
        blk.previewText = res.text || "";
        if (blk.locked || !blk.lockedText) blk.lockedText = res.text || "";
        const txtEl = box.querySelector("#dpAiLockedText");
        if (txtEl) txtEl.value = blk.lockedText || "";
        this.renderStage();
        showToast(`AI 分析已刷新（${res.mode}）`, "ok");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });
    bindVal("dpMathLabel", (v) => (blk.label = v));
    bindVal("dpCodeLang", (v) => (blk.lang = v));
    bindVal("dpCodeSrc", (v) => (blk.code = v));

    box.querySelector("#dpDs")?.addEventListener("change", (e) => {
      this._pushUndo();
      blk.datasetCode = e.target.value;
      const dsObj = this.datasets.find((d) => d.code === blk.datasetCode);
      if (dsObj && dsObj.fields?.length) {
        if (blk.type === "table") blk.columns = dsObj.fields.slice(0, 5);
        if (blk.type === "chart") { blk.xField = dsObj.fields[0] || ""; blk.yField = dsObj.fields[1] || dsObj.fields[0] || ""; }
      }
      this.renderStage();
      this.renderProps();
    });

    box.querySelectorAll(".dp-tbl-col").forEach((chk) => {
      chk.addEventListener("change", () => {
        this._pushUndo();
        blk.columns = [...box.querySelectorAll(".dp-tbl-col:checked")].map((c) => c.value);
        this.renderStage();
      });
    });

    box.querySelectorAll("[data-ins]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this._insertTextAtCursor(btn.dataset.ins)) {
          this.renderProps();
          return;
        }
        this._pushUndo();
        blk.text = (blk.text || "") + btn.dataset.ins;
        delete blk.html;
        this.renderStage();
        this.renderProps();
      });
    });

    box.querySelectorAll(".dp-kpi-lbl").forEach((inp) => {
      inp.addEventListener("change", () => { this._pushUndo(); blk.items[Number(inp.dataset.i)].label = inp.value; this.renderStage(); });
    });
    box.querySelectorAll(".dp-kpi-expr").forEach((inp) => {
      inp.addEventListener("change", () => { this._pushUndo(); blk.items[Number(inp.dataset.i)].expr = inp.value; this.renderStage(); });
    });
    box.querySelector("#btnDpAddKpi")?.addEventListener("click", () => {
      this._pushUndo();
      blk.items = blk.items || [];
      blk.items.push({ label: "新指标", expr: "#{kpi_monthly.count()}" });
      this.renderStage();
      this.renderProps();
    });
  }

  /* ======================== V6.0 字体/段落专业设置弹窗 · 30形状鼠标跟踪绘制 · 审阅/引用/视图全功能 ======================== */

  _openDocImageResourceModal() {
    openExternalResourceModal({
      title: "插入图片 / 外部资源",
      allowIframe: true,
      allowLayout: false,
      onConfirm: (res) => {
        this._addBlock({
          type: "chart",
          chartType: res.kind === "iframe" ? "iframe" : "image",
          title: res.title || (res.kind === "iframe" ? "外部网页" : "本地图片"),
          datasetCode: "",
          layoutMode: "inline",
          align: "center",
          w: res.width ? Math.min(580, res.width) : 0,
          height: res.kind === "iframe" ? (res.height || 320) : (res.height ? Math.max(80, Math.min(440, res.height)) : 240),
          style: { url: res.url },
        });
        showToast(`已插入${res.kind === "iframe" ? "外部网页" : "图片 (Base64)"}`, "ok");
      },
    });
  }

  /** 专业「字体格式」设置对话框（支持选区局部或整段，含实时效果预览） */
  _openFontFormatModal() {
    if (!this.openModal || !this.config) return;
    const blk = this.selectedBlock || this.config.blocks?.[0];
    if (!blk) return;
    const fonts = [
      ["", "默认字体"],
      ["Microsoft YaHei", "微软雅黑"],
      ["SimSun, Songti SC, serif", "宋体"],
      ["FangSong, FangSong_GB2312, serif", "仿宋"],
      ["SimHei, sans-serif", "黑体"],
      ["KaiTi, serif", "楷体"],
      ["Times New Roman, serif", "Times New Roman"],
      ["Arial, sans-serif", "Arial"],
      ["Consolas, monospace", "等宽 Consolas"],
    ];
    const curU = blk.underlineStyle || (blk.underline ? "single" : "none");
    const body = `
      <div class="prop-row prop-row-2">
        <div><label>字体</label><select class="ctrl-select" id="fmFont">${fonts.map(([v, l]) => `<option value="${esc(v)}" ${(blk.fontFamily || "") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div><label>字号 (px)</label><input type="number" class="ctrl-input mono" id="fmSize" value="${blk.fontSize || 13.5}" min="9" max="72" step="0.5" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>字体颜色</label><input type="color" class="ctrl-input" id="fmColor" value="${esc(blk.color || "#1E293B")}" /></div>
        <div><label>文字底纹 / 高亮</label><div style="display:flex;gap:4px;"><input type="color" class="ctrl-input" id="fmBg" value="${esc(blk.bg || "#FFFFFF")}" /><label class="chk-pill" style="white-space:nowrap;"><input type="checkbox" id="fmUseBg" ${blk.bg ? "checked" : ""} /> 启用</label></div></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>下划线线型</label><select class="ctrl-select" id="fmUStyle">
          <option value="none" ${curU === "none" ? "selected" : ""}>无下划线</option>
          <option value="single" ${curU === "single" ? "selected" : ""}>单实线</option>
          <option value="double" ${curU === "double" ? "selected" : ""}>双下划线</option>
          <option value="wavy" ${curU === "wavy" ? "selected" : ""}>波浪线</option>
          <option value="dashed" ${curU === "dashed" ? "selected" : ""}>虚线</option>
          <option value="dotted" ${curU === "dotted" ? "selected" : ""}>点线</option>
        </select></div>
        <div><label>字符间距 (px)</label><input type="number" class="ctrl-input mono" id="fmLetterSp" value="${Number(blk.letterSpacing || 0)}" min="-2" max="12" step="0.5" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>大小写变换</label><select class="ctrl-select" id="fmTransform">
          <option value="" ${!blk.textTransform ? "selected" : ""}>常规</option>
          <option value="uppercase" ${blk.textTransform === "uppercase" ? "selected" : ""}>全部大写</option>
          <option value="lowercase" ${blk.textTransform === "lowercase" ? "selected" : ""}>全部小写</option>
          <option value="small-caps" ${blk.textTransform === "small-caps" ? "selected" : ""}>小型大写</option>
        </select></div>
        <div><label>字形与效果</label><div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:3px;">
          <label class="chk-pill"><input type="checkbox" id="fmBold" ${blk.bold ? "checked" : ""} /> 粗体</label>
          <label class="chk-pill"><input type="checkbox" id="fmItalic" ${blk.italic ? "checked" : ""} /> 斜体</label>
          <label class="chk-pill"><input type="checkbox" id="fmStrike" ${blk.strike ? "checked" : ""} /> 删除线</label>
          <label class="chk-pill"><input type="checkbox" id="fmDStrike" ${blk.doubleStrike ? "checked" : ""} /> 双删除线</label>
          <label class="chk-pill"><input type="checkbox" id="fmShadow" ${blk.textShadow ? "checked" : ""} /> 阴影</label>
        </div></div>
      </div>
      <div class="fmt-preview-box" id="fmPreview">Report 字体效果预览 AaBbCc 12345</div>`;
    this.openModal(
      "字体格式设置",
      body,
      `<button type="button" class="btn" id="fmCancel">${t("act.cancel")}</button>
       <button type="button" class="btn btn-primary" id="fmApply">${t("act.confirm")}</button>`
    );
    const updatePrev = () => {
      const pv = document.getElementById("fmPreview");
      if (!pv) return;
      const u = document.getElementById("fmUStyle")?.value || "none";
      const st = document.getElementById("fmStrike")?.checked;
      const dst = document.getElementById("fmDStrike")?.checked;
      const decos = [];
      if (u !== "none") decos.push("underline");
      if (st || dst) decos.push("line-through");
      pv.style.fontFamily = document.getElementById("fmFont")?.value || "";
      pv.style.fontSize = `${Number(document.getElementById("fmSize")?.value || 13.5)}px`;
      pv.style.color = document.getElementById("fmColor")?.value || "#1E293B";
      pv.style.background = document.getElementById("fmUseBg")?.checked ? (document.getElementById("fmBg")?.value || "") : "";
      pv.style.fontWeight = document.getElementById("fmBold")?.checked ? "700" : "400";
      pv.style.fontStyle = document.getElementById("fmItalic")?.checked ? "italic" : "normal";
      pv.style.textDecoration = decos.join(" ") || "none";
      pv.style.textDecorationStyle = dst && u === "none" ? "double" : (u !== "none" && u !== "single" ? u : "solid");
      pv.style.letterSpacing = `${Number(document.getElementById("fmLetterSp")?.value || 0)}px`;
      const tt = document.getElementById("fmTransform")?.value || "";
      pv.style.textTransform = tt === "small-caps" ? "" : tt;
      pv.style.fontVariant = tt === "small-caps" ? "small-caps" : "normal";
      pv.style.textShadow = document.getElementById("fmShadow")?.checked ? "1px 1px 2px rgba(15,23,42,0.32)" : "none";
    };
    ["fmFont", "fmSize", "fmColor", "fmBg", "fmUseBg", "fmUStyle", "fmLetterSp", "fmTransform", "fmBold", "fmItalic", "fmStrike", "fmDStrike", "fmShadow"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", updatePrev);
      document.getElementById(id)?.addEventListener("change", updatePrev);
    });
    updatePrev();
    document.getElementById("fmCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("fmApply")?.addEventListener("click", () => {
      const u = document.getElementById("fmUStyle")?.value || "none";
      const patch = {
        fontFamily: document.getElementById("fmFont")?.value || "",
        fontSize: Math.max(9, Math.min(72, Number(document.getElementById("fmSize")?.value || 13.5))),
        color: document.getElementById("fmColor")?.value || "#1E293B",
        bg: document.getElementById("fmUseBg")?.checked ? (document.getElementById("fmBg")?.value || "") : "",
        bold: Boolean(document.getElementById("fmBold")?.checked),
        italic: Boolean(document.getElementById("fmItalic")?.checked),
        underline: u !== "none",
        underlineStyle: u === "none" ? "" : u,
        strike: Boolean(document.getElementById("fmStrike")?.checked),
        doubleStrike: Boolean(document.getElementById("fmDStrike")?.checked),
        letterSpacing: Number(document.getElementById("fmLetterSp")?.value || 0),
        textTransform: document.getElementById("fmTransform")?.value || "",
        textShadow: Boolean(document.getElementById("fmShadow")?.checked),
      };
      this.closeModal?.();
      this._applyStyleToSelected(patch);
      showToast("已应用字体格式设置", "ok");
    });
  }

  /** 专业「段落格式」设置对话框（对齐/左右缩进/特殊缩进/独立段前段后/行距模式/边框底纹/段前分页 + 实时预览） */
  _openParagraphFormatModal() {
    if (!this.openModal || !this.config) return;
    const blk = this.selectedBlock || this.config.blocks?.[0];
    if (!blk) return;
    const specType = Number(blk.hangingIndent || 0) > 0 ? "hanging" : Number(blk.firstLineIndent || 0) > 0 ? "first" : "none";
    const specVal = specType === "hanging" ? Number(blk.hangingIndent) : specType === "first" ? Number(blk.firstLineIndent) : 2;
    const lhMode = blk.lineHeightMode === "exact" ? "exact" : "multi";
    const body = `
      <div class="prop-row prop-row-2">
        <div><label>对齐方式</label><select class="ctrl-select" id="pmAlign">
          <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>左对齐</option>
          <option value="center" ${blk.align === "center" ? "selected" : ""}>居中对齐</option>
          <option value="right" ${blk.align === "right" ? "selected" : ""}>右对齐</option>
          <option value="justify" ${blk.align === "justify" ? "selected" : ""}>两端对齐</option>
          <option value="distribute" ${blk.align === "distribute" ? "selected" : ""}>分散对齐</option>
        </select></div>
        <div><label>段落边框</label><select class="ctrl-select" id="pmBorder">
          <option value="" ${!blk.paraBorder ? "selected" : ""}>无边框</option>
          <option value="box" ${blk.paraBorder === "box" ? "selected" : ""}>全外框</option>
          <option value="bottom" ${blk.paraBorder === "bottom" ? "selected" : ""}>下框线</option>
          <option value="left" ${blk.paraBorder === "left" ? "selected" : ""}>左强调竖线</option>
          <option value="top_bottom" ${blk.paraBorder === "top_bottom" ? "selected" : ""}>上下边线</option>
        </select></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>左缩进 (级 · 每级24px)</label><input type="number" class="ctrl-input mono" id="pmIndL" value="${Number(blk.indent || 0)}" min="0" max="6" /></div>
        <div><label>右缩进 (字符)</label><input type="number" class="ctrl-input mono" id="pmIndR" value="${Number(blk.indentRight || 0)}" min="0" max="12" step="0.5" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>特殊格式</label><select class="ctrl-select" id="pmSpec">
          <option value="none" ${specType === "none" ? "selected" : ""}>无</option>
          <option value="first" ${specType === "first" ? "selected" : ""}>首行缩进</option>
          <option value="hanging" ${specType === "hanging" ? "selected" : ""}>悬挂缩进</option>
        </select></div>
        <div><label>缩进磅值 (字符 em)</label><input type="number" class="ctrl-input mono" id="pmSpecVal" value="${specVal}" min="0" max="8" step="0.5" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>段前间距 (px)</label><input type="number" class="ctrl-input mono" id="pmSpB" value="${blk.spaceBefore ?? 0}" min="0" max="60" /></div>
        <div><label>段后间距 (px)</label><input type="number" class="ctrl-input mono" id="pmSpA" value="${blk.spaceAfter ?? 6}" min="0" max="60" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>行距模式</label><select class="ctrl-select" id="pmLhMode">
          <option value="multi" ${lhMode === "multi" ? "selected" : ""}>多倍行距 (倍)</option>
          <option value="exact" ${lhMode === "exact" ? "selected" : ""}>固定值 (pt)</option>
        </select></div>
        <div><label>行距设置值</label><input type="number" class="ctrl-input mono" id="pmLhVal" value="${lhMode === "exact" ? (blk.lineHeightPt || 22) : (blk.lineHeight || 1.65)}" min="1" max="80" step="0.1" /></div>
      </div>
      <div class="prop-row prop-row-2">
        <div><label>段落底纹色</label><div style="display:flex;gap:4px;"><input type="color" class="ctrl-input" id="pmBg" value="${esc(blk.paraBg || "#F1F5F9")}" /><label class="chk-pill" style="white-space:nowrap;"><input type="checkbox" id="pmUseBg" ${blk.paraBg ? "checked" : ""} /> 启用</label></div></div>
        <div><label>边框色 / 分页</label><div style="display:flex;gap:6px;align-items:center;"><input type="color" class="ctrl-input" id="pmBdrCol" value="${esc(blk.paraBorderColor || "#2563EB")}" style="width:46px;" /><label class="chk-pill"><input type="checkbox" id="pmBreakBefore" ${blk.pageBreakBefore ? "checked" : ""} /> 段前分页</label></div></div>
      </div>
      <div class="fmt-preview-box"><div id="pmPreview" style="font-size:12px;">段落格式实时预览：Report 文档编辑器支持精确控制段前段后、左右缩进、首行缩进、悬挂缩进与多倍/固定行距，并完整同步至 DOCX / HTML / PDF 导出。</div></div>`;
    this.openModal(
      "段落格式设置",
      body,
      `<button type="button" class="btn" id="pmCancel">${t("act.cancel")}</button>
       <button type="button" class="btn btn-primary" id="pmApply">${t("act.confirm")}</button>`
    );
    const updatePrev = () => {
      const pv = document.getElementById("pmPreview");
      if (!pv) return;
      const al = document.getElementById("pmAlign")?.value || "left";
      pv.style.textAlign = al === "distribute" ? "justify" : al;
      pv.style.textAlignLast = al === "distribute" ? "justify" : "";
      const il = Number(document.getElementById("pmIndL")?.value || 0);
      const ir = Number(document.getElementById("pmIndR")?.value || 0);
      const sp = document.getElementById("pmSpec")?.value || "none";
      const sv = Number(document.getElementById("pmSpecVal")?.value || 0);
      pv.style.paddingLeft = `${il * 18 + (sp === "hanging" ? sv * 12 : 0)}px`;
      pv.style.paddingRight = `${ir * 12}px`;
      pv.style.textIndent = sp === "first" ? `${sv}em` : sp === "hanging" ? `-${sv}em` : "0";
      const lhm = document.getElementById("pmLhMode")?.value || "multi";
      const lhv = Number(document.getElementById("pmLhVal")?.value || 1.65);
      pv.style.lineHeight = lhm === "exact" ? `${lhv}pt` : String(lhv);
      pv.style.background = document.getElementById("pmUseBg")?.checked ? (document.getElementById("pmBg")?.value || "") : "";
      const bdr = document.getElementById("pmBorder")?.value || "";
      const bc = document.getElementById("pmBdrCol")?.value || "#2563EB";
      pv.style.border = bdr === "box" ? `1px solid ${bc}` : "none";
      pv.style.borderBottom = bdr === "bottom" || bdr === "top_bottom" ? `1.5px solid ${bc}` : (bdr === "box" ? `1px solid ${bc}` : "none");
      pv.style.borderTop = bdr === "top_bottom" ? `1px solid ${bc}` : (bdr === "box" ? `1px solid ${bc}` : "none");
      pv.style.borderLeft = bdr === "left" ? `3px solid ${bc}` : (bdr === "box" ? `1px solid ${bc}` : "none");
      pv.style.padding = bdr || document.getElementById("pmUseBg")?.checked ? "5px 8px" : "0";
    };
    ["pmAlign", "pmBorder", "pmIndL", "pmIndR", "pmSpec", "pmSpecVal", "pmSpB", "pmSpA", "pmLhMode", "pmLhVal", "pmBg", "pmUseBg", "pmBdrCol", "pmBreakBefore"].forEach((id) => {
      document.getElementById(id)?.addEventListener("input", updatePrev);
      document.getElementById(id)?.addEventListener("change", updatePrev);
    });
    updatePrev();
    document.getElementById("pmCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("pmApply")?.addEventListener("click", () => {
      const sp = document.getElementById("pmSpec")?.value || "none";
      const sv = Math.max(0, Number(document.getElementById("pmSpecVal")?.value || 0));
      const lhm = document.getElementById("pmLhMode")?.value || "multi";
      const lhv = Math.max(1, Number(document.getElementById("pmLhVal")?.value || 1.65));
      const patch = {
        align: document.getElementById("pmAlign")?.value || "left",
        indent: Math.max(0, Math.min(6, Number(document.getElementById("pmIndL")?.value || 0))),
        indentRight: Math.max(0, Math.min(12, Number(document.getElementById("pmIndR")?.value || 0))),
        firstLineIndent: sp === "first" ? sv : 0,
        hangingIndent: sp === "hanging" ? sv : 0,
        spaceBefore: Math.max(0, Math.min(60, Number(document.getElementById("pmSpB")?.value || 0))),
        spaceAfter: Math.max(0, Math.min(60, Number(document.getElementById("pmSpA")?.value || 0))),
        lineHeightMode: lhm,
        lineHeight: lhm === "multi" ? Math.max(1, Math.min(4, lhv)) : 1.65,
        lineHeightPt: lhm === "exact" ? Math.max(10, Math.min(80, lhv)) : 0,
        paraBg: document.getElementById("pmUseBg")?.checked ? (document.getElementById("pmBg")?.value || "") : "",
        paraBorder: document.getElementById("pmBorder")?.value || "",
        paraBorderColor: document.getElementById("pmBdrCol")?.value || "#2563EB",
        pageBreakBefore: Boolean(document.getElementById("pmBreakBefore")?.checked),
      };
      this.closeModal?.();
      this._applyStyleToSelected(patch);
      showToast("已应用段落格式设置", "ok");
    });
  }

  /** 启动 30 种矢量形状的「鼠标跟踪自由绘制」模式（按住左键拖拉实时预览 + Shift 等比 + 尺寸读数 + Esc 取消） */
  _startShapeDrawMode(shapeType) {
    this.drawingShapeType = shapeType;
    this.renderStage();
  }

  _cancelShapeDrawMode() {
    if (!this.drawingShapeType) return;
    this.drawingShapeType = null;
    this.renderStage();
  }

  _bindShapeDrawLayer(stage) {
    const layer = stage.querySelector("#docShapeDrawLayer");
    if (!layer || !this.drawingShapeType) return;
    const zoom = this.zoom || 1;
    const shapeType = this.drawingShapeType;
    const meta = getShapeMeta(shapeType);

    layer.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const lRect = layer.getBoundingClientRect();
      const startX = (e.clientX - lRect.left) / zoom;
      const startY = (e.clientY - lRect.top) / zoom;

      const box = document.createElement("div");
      box.className = "doc-shape-draw-preview";
      box.style.left = `${Math.round(startX)}px`;
      box.style.top = `${Math.round(startY)}px`;
      box.style.width = "2px";
      box.style.height = "2px";
      const badge = document.createElement("div");
      badge.className = "doc-shape-draw-badge";
      badge.textContent = "拖动绘制...";
      box.appendChild(badge);
      layer.appendChild(box);

      let curX = startX, curY = startY, curW = 0, curH = 0;
      const onMove = (mv) => {
        let dx = (mv.clientX - lRect.left) / zoom - startX;
        let dy = (mv.clientY - lRect.top) / zoom - startY;
        if (mv.shiftKey) {
          if (meta.lineOnly) {
            if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
            else dx = 0;
          } else {
            const side = Math.max(Math.abs(dx), Math.abs(dy));
            dx = dx < 0 ? -side : side;
            dy = dy < 0 ? -side : side;
          }
        }
        curX = Math.max(0, Math.round(dx < 0 ? startX + dx : startX));
        curY = Math.max(0, Math.round(dy < 0 ? startY + dy : startY));
        curW = Math.max(meta.lineOnly ? 24 : 28, Math.round(Math.abs(dx)));
        curH = Math.max(meta.lineOnly ? 20 : 24, Math.round(Math.abs(dy)));
        box.style.left = `${curX}px`;
        box.style.top = `${curY}px`;
        box.style.width = `${curW}px`;
        box.style.height = `${curH}px`;
        box.innerHTML = renderDocShapeSvg({ shapeType, w: curW, h: curH, bg: "rgba(239,246,255,0.85)", borderColor: "#2563EB", borderWidth: 2, showText: false });
        badge.textContent = `${curW} × ${curH} px`;
        box.appendChild(badge);
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        box.remove();
        // 仅轻点未拖动时，使用该形状默认合理宽高在点击点直接落盘
        const finalW = curW < 18 ? (meta.defW || 160) : curW;
        const finalH = curH < 16 ? (meta.defH || 76) : curH;
        const finalX = curW < 18 ? Math.max(0, Math.round(startX)) : curX;
        const finalY = curH < 16 ? Math.max(0, Math.round(startY)) : curY;
        this.drawingShapeType = null;
        this._addBlock({
          type: "shape",
          shapeType,
          layoutMode: "float_front",
          x: finalX,
          y: finalY,
          w: finalW,
          height: finalH,
          text: "",
        });
        showToast(`已绘制【${meta.name}】(${finalW}×${finalH})，悬停顶部可切环绕模式`, "ok");
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  _stepFontSize(delta) {
    if (this.locked) { showToast("当前文档已锁定，无法调整字号", "warn"); return; }
    const blk = this.selectedBlock;
    if (!blk) return;
    let curSz = 0;
    if (blk.type === "table" && blk.staticGrid) {
      const hit = this._getActiveStblCellTextRange(blk.id);
      if (hit && !hit.range.collapsed) {
        const refEl = hit.range.startContainer.nodeType === 1 ? hit.range.startContainer : hit.range.startContainer.parentElement;
        curSz = refEl ? (parseFloat(getComputedStyle(refEl).fontSize) || 13.5) : 13.5;
      } else {
        curSz = Number(this._getActiveStyleObj()?.fontSize) || 13.5;
      }
    } else {
      const defSz = blk.type === "heading" ? (blk.level === 1 ? 22 : blk.level === 2 ? 16 : 14) : 13.5;
      curSz = Number(blk.fontSize) || defSz;
    }
    const next = Math.max(9, Math.min(72, Math.round((curSz + delta) * 2) / 2));
    this._applyStyleToSelected({ fontSize: next });
  }

  _transformTextCase(mode) {
    const blk = this.selectedBlock;
    if (!blk) return;
    const fn = (s) => mode === "upper" ? s.toUpperCase() : mode === "lower" ? s.toLowerCase() : s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    if (blk.type === "table" && blk.staticGrid) {
      const hit = this._getActiveStblCellTextRange(blk.id);
      if (hit && !hit.range.collapsed) {
        this._pushUndo();
        const frag = hit.range.extractContents();
        const walkText = (node) => {
          if (node.nodeType === 3) { node.nodeValue = fn(node.nodeValue || ""); return; }
          node.childNodes?.forEach(walkText);
        };
        walkText(frag);
        const span = document.createElement("span");
        span.appendChild(frag);
        hit.range.insertNode(span);
        const nextRng = document.createRange();
        nextRng.selectNodeContents(span);
        this._savedStblRange = { bid: blk.id, sr: hit.sr, sc: hit.sc, td: hit.td, range: nextRng.cloneRange() };
        const parsed = this._extractStblTdContent(hit.td);
        const k = `${hit.sr},${hit.sc}`;
        const prev = blk.staticGrid.cells[k] || { style: { border: true } };
        const nextCell = { ...prev, display: parsed.text, value: parsed.text };
        if (parsed.html) nextCell.html = parsed.html;
        else delete nextCell.html;
        blk.staticGrid.cells[k] = nextCell;
        return;
      }
      return;
    }
    if (!TEXT_FLOW_TYPES.has(blk.type)) return;
    this._pushUndo();
    blk.text = fn(blk.text || "");
    delete blk.html;
    this.renderStage();
  }

  _applyParaBorderOrShade(kind) {
    if (kind === "clear") this._applyStyleToSelected({ paraBorder: "", paraBg: "" });
    else if (kind === "shade_blue") this._applyStyleToSelected({ paraBg: "#EFF6FF" });
    else if (kind === "shade_gray") this._applyStyleToSelected({ paraBg: "#F1F5F9" });
    else this._applyStyleToSelected({ paraBorder: kind, paraBorderColor: "#2563EB" });
  }

  /** 多级标题自动大纲编号联动（1 / 1.1 / 1.1.1），支持启停与大纲拖拽后自动重算 */
  _recomputeAutoHeadingNumbers(stripOnly = false) {
    if (!this.config) return;
    const counters = [0, 0, 0, 0];
    const prefixRe = /^\d+(?:\.\d+)*\s+/;
    (this.config.blocks || []).forEach((b) => {
      if (b.type !== "heading") return;
      const clean = String(b.text || "").replace(prefixRe, "");
      if (stripOnly) {
        b.text = clean;
        delete b.html;
        return;
      }
      const lvl = Math.max(1, Math.min(4, Number(b.level || 2))) - 1;
      counters[lvl]++;
      for (let i = lvl + 1; i < 4; i++) counters[i] = 0;
      const numStr = counters.slice(0, lvl + 1).map((n) => Math.max(1, n)).join(".");
      b.text = `${numStr} ${clean}`;
      delete b.html;
    });
  }

  _applyDocumentStyleSet(preset) {
    if (!this.config) return;
    if (preset === "__toggle_autonum") {
      this._pushUndo();
      this.config.page = this.config.page || {};
      const nextOn = !this.config.page.autoHeadingNumber;
      this.config.page.autoHeadingNumber = nextOn;
      this._recomputeAutoHeadingNumbers(!nextOn);
      this.renderAll();
      showToast(nextOn ? "已开启多级标题自动编号 (1 / 1.1 / 1.1.1)" : "已关闭多级标题自动编号", "ok");
      return;
    }
    if (preset === "__save_custom") {
      const blocks = this.config.blocks || [];
      const h1 = blocks.find((b) => b.type === "heading" && Number(b.level || 2) === 1) || {};
      const h2 = blocks.find((b) => b.type === "heading" && Number(b.level || 2) >= 2) || {};
      const p = blocks.find((b) => b.type === "paragraph") || {};
      const pick = (src) => ({
        fontFamily: src.fontFamily || "",
        fontSize: src.fontSize || "",
        color: src.color || "",
        bold: Boolean(src.bold),
        align: src.align || "",
        lineHeight: src.lineHeight || "",
        firstLineIndent: src.firstLineIndent || 0,
        spaceAfter: src.spaceAfter || "",
      });
      const defaultName = `自定义样式 ${new Date().toLocaleTimeString().slice(0, 5)}`;
      openQuickFormModal({
        title: "保存自定义样式集",
        fields: [{ name: "name", label: "样式集名称", type: "text", value: defaultName, placeholder: "输入自定义样式集名称" }],
        onConfirm: (vals) => {
          const name = String(vals.name || "").trim();
          if (!name) { showToast("请输入样式集名称", "warn"); return false; }
          let list = [];
          try { list = JSON.parse(localStorage.getItem("report_doc_custom_stylesets") || "[]"); } catch { list = []; }
          list.push({ name, h1: pick(h1), h2: pick(h2), p: pick(p) });
          localStorage.setItem("report_doc_custom_stylesets", JSON.stringify(list.slice(-12)));
          showToast(`已保存自定义样式集「${name}」`, "ok");
        },
      });
      return;
    }
    if (String(preset).startsWith("custom:")) {
      const idx = Number(String(preset).slice(7));
      let list = [];
      try { list = JSON.parse(localStorage.getItem("report_doc_custom_stylesets") || "[]"); } catch { list = []; }
      const cs = list[idx];
      if (!cs) return;
      this._pushUndo();
      (this.config.blocks || []).forEach((b) => {
        if (b.type === "heading" && Number(b.level || 2) === 1) Object.assign(b, cs.h1);
        else if (b.type === "heading") Object.assign(b, cs.h2);
        else if (b.type === "paragraph") Object.assign(b, cs.p);
      });
      this.renderAll();
      showToast(`已套用自定义样式集「${cs.name}」`, "ok");
      return;
    }
    this._pushUndo();
    (this.config.blocks || []).forEach((b) => {
      if (preset === "gov") {
        if (b.type === "heading" && b.level === 1) Object.assign(b, { fontFamily: "SimSun, Songti SC, serif", fontSize: 24, align: "center", color: "#B91C1C", bold: true });
        else if (b.type === "heading") Object.assign(b, { fontFamily: "SimHei, sans-serif", fontSize: b.level === 2 ? 18 : 16, color: "#0F172A", bold: true });
        else if (b.type === "paragraph") Object.assign(b, { fontFamily: "FangSong, FangSong_GB2312, serif", fontSize: 16, lineHeight: 1.85, firstLineIndent: 2, spaceAfter: 4 });
      } else if (preset === "biz") {
        if (b.type === "heading") Object.assign(b, { fontFamily: "Microsoft YaHei", color: b.level === 1 ? "#0F2942" : "#1D4ED8", bold: true });
        else if (b.type === "paragraph") Object.assign(b, { fontFamily: "Microsoft YaHei", fontSize: 13.5, lineHeight: 1.65, firstLineIndent: 0, spaceAfter: 8 });
      } else if (preset === "academic") {
        if (b.type === "heading") Object.assign(b, { fontFamily: "SimHei, sans-serif", color: "#0F172A", bold: true });
        else if (b.type === "paragraph") Object.assign(b, { fontFamily: "SimSun, Songti SC, serif", fontSize: 13.5, lineHeight: 1.5, firstLineIndent: 2, align: "justify", spaceAfter: 4 });
      }
    });
    this.renderAll();
    showToast("已一键套用文档样式集", "ok");
  }

  _autoFormatDocument() {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法一键排版", "warn"); return; }
    this._pushUndo();
    const cleaned = [];
    let removed = 0;
    (this.config.blocks || []).forEach((b) => {
      if (b.type === "paragraph" && !String(b.text || "").trim() && !b.html) {
        removed++;
        return;
      }
      if (b.type === "paragraph" && !b.listType) {
        b.firstLineIndent = 2;
        b.lineHeight = 1.65;
        b.spaceAfter = 6;
      }
      cleaned.push(b);
    });
    if (!cleaned.length) cleaned.push({ id: `b_p_${Date.now().toString(36)}`, type: "paragraph", text: "" });
    this.config.blocks = cleaned;
    this.renderAll();
    showToast(`一键排版完成（清理空行 ${removed} 段，规范首行缩进与行距）`, "ok");
  }

  _sortDocumentParagraphs() {
    const flowNodes = this._getSelectedFlowNodes();
    if (!this.config) return;
    const ids = new Set(flowNodes.length > 1 ? flowNodes.map((n) => n.dataset.blkId) : (this.config.blocks || []).filter((b) => b.type === "paragraph" && b.text).map((b) => b.id));
    const indices = [];
    const items = [];
    this.config.blocks.forEach((b, i) => {
      if (ids.has(b.id)) { indices.push(i); items.push(b); }
    });
    if (items.length < 2) { showToast("至少需要 2 个段落才能排序", "info"); return; }
    this._pushUndo();
    const dir = this._paraSortAsc ? 1 : -1;
    this._paraSortAsc = !this._paraSortAsc;
    items.sort((a, b) => String(a.text || "").localeCompare(String(b.text || ""), "zh-CN") * dir);
    indices.forEach((pos, k) => { this.config.blocks[pos] = items[k]; });
    this.renderAll();
    showToast(`已按${dir > 0 ? "升序" : "降序"}排列 ${items.length} 个段落`, "ok");
  }

  _insertBlankPage() {
    this._addBlock({ type: "pagebreak" });
    this._addBlock({ type: "paragraph" });
    showToast("已插入空白页", "ok");
  }

  /**
   * 借鉴 Word `Ctrl+G`「定位 (Go To)」：支持按页码、标题或书签一键直达目标位置（自动展开折叠章节）
   */
  _openGoToModal() {
    if (!this.config) return;
    const total = Math.max(1, Number(this._totalPages || 1));
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
    const heads = (this.config.blocks || []).filter((b) => b.type === "heading");
    const bms = this._collectBookmarks();

    const old = document.getElementById("docGoToModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docGoToModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>定位直达 (Ctrl+G)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="gtClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div class="prop-grid" style="grid-template-columns:80px 1fr;gap:6px 8px;align-items:center;">
            <label>定位目标</label>
            <select class="ctrl-select" id="gtKind">
              <option value="page">页码 (${startNo} ~ ${startNo + total - 1})</option>
              <option value="heading" ${heads.length ? "" : "disabled"}>章节标题 (${heads.length})</option>
              <option value="bookmark" ${bms.length ? "" : "disabled"}>文档书签 (${bms.length})</option>
            </select>
            <label id="gtValLbl">目标页码</label>
            <div id="gtValHost">
              <input type="number" class="ctrl-input mono" id="gtPageInp" min="${startNo}" max="${startNo + total - 1}" value="${this._currentPageNum || startNo}" />
            </div>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="gtCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="gtRun">立即定位</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#gtClose").onclick = close;
    mask.querySelector("#gtCancel").onclick = close;

    const kindSel = mask.querySelector("#gtKind");
    const valLbl = mask.querySelector("#gtValLbl");
    const valHost = mask.querySelector("#gtValHost");
    const syncField = () => {
      const k = kindSel.value;
      if (k === "page") {
        valLbl.textContent = "目标页码";
        valHost.innerHTML = `<input type="number" class="ctrl-input mono" id="gtPageInp" min="${startNo}" max="${startNo + total - 1}" value="${this._currentPageNum || startNo}" />`;
      } else if (k === "heading") {
        valLbl.textContent = "选择标题";
        valHost.innerHTML = `<select class="ctrl-select" id="gtTargetSel">${heads.map((h) => `<option value="${esc(h.id)}">H${h.level || 2} · ${esc(String(h.text || "无标题").slice(0, 32))}</option>`).join("")}</select>`;
      } else {
        valLbl.textContent = "选择书签";
        valHost.innerHTML = `<select class="ctrl-select" id="gtTargetSel">${bms.map((b) => `<option value="${esc(b.blockId)}">🔖 ${esc(b.name)} (P${b.pageNo})</option>`).join("")}</select>`;
      }
    };
    kindSel.addEventListener("change", syncField);

    const doJump = () => {
      const k = kindSel.value;
      if (k === "page") {
        const pg = Math.max(startNo, Math.min(startNo + total - 1, Math.round(Number(mask.querySelector("#gtPageInp")?.value || startNo))));
        const idx = pg - startNo;
        const geom = this._getLayoutGeometry(this.config.page);
        const stride = geom?.stride || (this._resolvePageMetrics(this.config.page).minHPx + 20);
        const stage = document.getElementById("docStageViewport");
        if (stage) stage.scrollTo({ top: Math.max(0, idx * stride * (this.zoom || 1)), behavior: "smooth" });
        this._currentPageNum = pg;
        this._updateStatusBar?.();
      } else {
        const bid = mask.querySelector("#gtTargetSel")?.value;
        if (!bid) return;
        const blks = this.config.blocks || [];
        const tIdx = blks.findIndex((b) => b.id === bid);
        if (tIdx >= 0 && this.collapsedHeadingIds?.size) {
          let unfolded = false;
          for (let i = 0; i < tIdx; i++) {
            if (blks[i]?.type === "heading" && this.collapsedHeadingIds.has(blks[i].id)) {
              const [, endIdx] = this._getOutlineSectionBounds(blks, i);
              if (tIdx < endIdx) { this.collapsedHeadingIds.delete(blks[i].id); unfolded = true; }
            }
          }
          if (unfolded) { this.renderStage(); this._renderOutline(); }
        }
        const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
        if (el) {
          this.selectedBlockId = bid;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          if (el.dataset.flow === "1") this._placeCaretInFlowNode(el, false);
          this._updateCurrentPageFromEl(el);
          this._syncParaFocusHighlight?.();
          this.renderProps();
        }
      }
      close();
    };
    mask.querySelector("#gtRun").onclick = doJump;
    mask.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doJump(); } });
  }

  /**
   * 扫描整篇文档正文、KPI、表格中的所有动态数据绑定表达式 #{...}，汇总数据集清单与所在块
   */
  _collectDocumentExpressions() {
    const blks = this.config?.blocks || [];
    const items = [];
    const datasetCodes = new Set();
    const scanStr = (str, blk, loc) => {
      const s = String(str || "");
      const re = /#\{([^}]+)\}/g;
      let m;
      while ((m = re.exec(s)) !== null) {
        const expr = m[0];
        const inner = m[1].trim();
        const dotIdx = inner.indexOf(".");
        const dsCode = dotIdx > 0 && !inner.startsWith("_") ? inner.slice(0, dotIdx).trim() : "";
        if (dsCode) datasetCodes.add(dsCode);
        items.push({ blockId: blk.id, blockType: blk.type, loc, expr, datasetCode: dsCode || "系统/全局" });
      }
    };
    blks.forEach((b, idx) => {
      if (!b) return;
      if (TEXT_FLOW_TYPES.has(b.type)) scanStr(b.text || "", b, `第 ${idx + 1} 段`);
      else if (b.type === "cover_banner") scanStr(`${b.title || ""} ${b.subtitle || ""} ${b.date || ""}`, b, "封面");
      else if (b.type === "kpi" && Array.isArray(b.items)) {
        b.items.forEach((it, ki) => scanStr(it?.expr || "", b, `KPI #${ki + 1}`));
      } else if (b.type === "table") {
        if (b.datasetCode) {
          datasetCodes.add(b.datasetCode);
          items.push({ blockId: b.id, blockType: "table", loc: `动态表(${b.title || idx + 1})`, expr: `dataset=${b.datasetCode}`, datasetCode: b.datasetCode });
        }
        if (b.staticGrid?.cells) {
          Object.entries(b.staticGrid.cells).forEach(([k, cell]) => scanStr(cell?.display ?? cell?.value ?? "", b, `静态表(${k})`));
        }
      }
    });
    return { items, datasetCodes: [...datasetCodes] };
  }

  /** 批量替换整篇文档中所有表达式与动态表的数据集编码前缀（带撤销快照） */
  _batchRenameExpressionDataset(oldCode, newCode) {
    const o = String(oldCode || "").trim();
    const n = String(newCode || "").trim();
    if (!o || !n || o === n || !this.config) return 0;
    const escRe = o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(#\\{\\s*)${escRe}(\\.)`, "g");
    let count = 0;
    const replaceIn = (s) => {
      const str = String(s || "");
      let hit = 0;
      const next = str.replace(re, (_, p1, p2) => { hit++; return `${p1}${n}${p2}`; });
      count += hit;
      return next;
    };
    this._pushUndo(`批量替换数据集 ${o} → ${n}`);
    (this.config.blocks || []).forEach((b) => {
      if (!b) return;
      if (TEXT_FLOW_TYPES.has(b.type) && b.text && re.test(b.text)) {
        re.lastIndex = 0;
        b.text = replaceIn(b.text);
        if (b.html) { re.lastIndex = 0; b.html = replaceIn(b.html); }
      } else if (b.type === "kpi" && Array.isArray(b.items)) {
        b.items.forEach((it) => { if (it?.expr) { re.lastIndex = 0; it.expr = replaceIn(it.expr); } });
      } else if (b.type === "table") {
        if (b.datasetCode === o) { b.datasetCode = n; count++; }
        if (b.staticGrid?.cells) {
          Object.values(b.staticGrid.cells).forEach((cell) => {
            if (!cell) return;
            if (typeof cell.display === "string") { re.lastIndex = 0; cell.display = replaceIn(cell.display); }
            if (typeof cell.value === "string") { re.lastIndex = 0; cell.value = replaceIn(cell.value); }
          });
        }
      }
    });
    if (count > 0) {
      this.renderStage?.();
      this.renderProps?.();
    }
    return count;
  }

  /** 打开 Word 风格「动态表达式清点与批量换数据集」弹窗 */
  _openExpressionsInspectorModal() {
    if (!this.config) return;
    const old = document.getElementById("docExprInspectModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docExprInspectModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const { items, datasetCodes } = this._collectDocumentExpressions();
      const allDs = (this.datasets || []).map((d) => d.code).filter(Boolean);
      mask.innerHTML = `
        <div class="modal-card" style="width:580px;max-width:94vw;">
          <div class="modal-head">
            <h3>动态绑定清点与换源 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${items.length} 处)</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="eiClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:400px;overflow-y:auto;">
            ${datasetCodes.length ? `
              <div style="display:flex;gap:6px;align-items:center;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:5px;background:var(--bg-elevated);">
                <select class="ctrl-select mono" id="eiOldDs" style="flex:1;">
                  ${datasetCodes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}
                </select>
                <span>→</span>
                <input class="ctrl-input mono" id="eiNewDs" list="eiAllDsList" placeholder="目标数据集编码" style="flex:1;" />
                <datalist id="eiAllDsList">${allDs.map((c) => `<option value="${esc(c)}"></option>`).join("")}</datalist>
                <button type="button" class="btn btn-xs btn-primary" id="eiRenameBtn">批量替换</button>
              </div>
            ` : ""}
            ${items.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:96px;">位置</th>
                    <th style="text-align:left;padding:4px 6px;width:100px;">数据集</th>
                    <th style="text-align:left;padding:4px 6px;">绑定表达式</th>
                    <th style="text-align:center;padding:4px 6px;width:54px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${items.map((it) => `
                    <tr>
                      <td style="padding:4px 6px;color:var(--text-secondary);vertical-align:middle;">${esc(it.loc)}</td>
                      <td class="mono" style="padding:4px 6px;color:var(--accent);vertical-align:middle;">${esc(it.datasetCode)}</td>
                      <td class="mono" style="padding:4px 6px;vertical-align:middle;word-break:break-all;">${esc(it.expr)}</td>
                      <td style="padding:4px 6px;text-align:center;vertical-align:middle;"><button type="button" class="btn btn-xs" data-ei-jump="${esc(it.blockId)}">定位</button></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:16px 8px;">当前文档暂无 #{...} 动态数据绑定</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs btn-primary" id="eiOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#eiClose").onclick = close;
      mask.querySelector("#eiOk").onclick = close;
      mask.querySelector("#eiRenameBtn")?.addEventListener("click", () => {
        const oldC = mask.querySelector("#eiOldDs")?.value;
        const newC = mask.querySelector("#eiNewDs")?.value.trim();
        if (!oldC || !newC) { showToast("请输入目标数据集编码", "info"); return; }
        const n = this._batchRenameExpressionDataset(oldC, newC);
        showToast(n > 0 ? `已批量替换 ${n} 处引用 (${oldC} → ${newC})` : "未发现可替换项", n > 0 ? "ok" : "info");
        renderBody();
      });
      mask.querySelectorAll("[data-ei-jump]").forEach((btn) => {
        btn.onclick = () => {
          const bid = btn.dataset.eiJump;
          const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
          if (el) {
            this.selectedBlockId = bid;
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            this.renderProps();
          }
          close();
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /** 同步「段落聚焦模式」当前高亮段落类名（零重绘） */
  _syncParaFocusHighlight() {
    const stage = document.getElementById("docStageViewport");
    if (!stage) return;
    stage.classList.toggle("doc-para-focus", Boolean(this.paraFocusMode));
    stage.querySelectorAll(".doc-flow-node.is-focus-para").forEach((n) => n.classList.remove("is-focus-para"));
    if (this.paraFocusMode && this.selectedBlockId) {
      stage.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(this.selectedBlockId)}"]`)?.classList.add("is-focus-para");
    }
  }

  /**
   * 借鉴中文技术文档排版规范（Pangu Auto-Spacing）：在中日韩汉字与英文/数字间自动补齐半角空格，
   * 同时严格保护 #{...} 动态绑定表达式、URL 与以 = 开头的公式片段不被误改
   * @param {string} rawText
   */
  _applyCjkAutoSpacing(rawText) {
    const s = String(rawText ?? "");
    if (!s || s.trim().startsWith("=")) return s;
    const slots = [];
    const masked = s.replace(/#\{[^}]+\}|https?:\/\/\S+/g, (m) => {
      const token = `\uE000${slots.length}\uE001`;
      slots.push(m);
      return token;
    });
    const spaced = masked
      .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, "$1 $2")
      .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, "$1 $2");
    return spaced.replace(/\uE000(\d+)\uE001/g, (_, idx) => slots[Number(idx)] ?? "");
  }

  /** 全文一键执行中英数字自动加空格排版优化（带撤销快照） */
  _autoSpaceDocumentCjk() {
    if (this.locked) { showToast("当前文档已锁定，无法排版修改", "warn"); return 0; }
    if (!this.config) return 0;
    const blks = this.config.blocks || [];
    const changes = [];
    blks.forEach((b) => {
      if (!b || !TEXT_FLOW_TYPES.has(b.type) || !b.text) return;
      const next = this._applyCjkAutoSpacing(b.text);
      if (next !== b.text) changes.push({ blk: b, next });
    });
    if (!changes.length) {
      showToast("全文中英数字间距已符合规范，无需调整", "info");
      return 0;
    }
    this._pushUndo(`中英数字自动加空格 (${changes.length} 段)`);
    changes.forEach(({ blk, next }) => {
      blk.text = next;
      delete blk.html;
    });
    this.renderStage?.();
    this._renderOutline?.();
    showToast(`已规范 ${changes.length} 个段落的中英数字间距`, "ok");
    return changes.length;
  }

  /**
   * 借鉴 Word 与 Markdown 工程文档流转：将 Markdown 文本解析为原生富文本块数组（标题/摘要/列表/可编辑表格/代码块/分割线）
   * @param {string} mdText
   */
  _markdownToDocBlocks(mdText) {
    const lines = String(mdText || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    const mkId = (pfx = "b_md") => `${pfx}_${Date.now().toString(36)}_${out.length}_${Math.random().toString(36).slice(2, 5)}`;
    const inlineToRich = (raw) => {
      const plain = String(raw || "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1");
      if (!/\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*/.test(raw)) return { text: plain, html: "" };
      const html = esc(raw)
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
        .replace(/`([^`]+)`/g, '<code style="background:#F1F5F9;padding:0 3px;border-radius:3px;">$1</code>')
        .replace(/\*([^*]+)\*/g, "<i>$1</i>");
      return { text: plain, html };
    };

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      // 1. 围栏代码块 ```lang
      const fenceM = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
      if (fenceM) {
        const lang = (fenceM[1] || "python").toLowerCase();
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing ```
        out.push({ id: mkId("b_code"), type: "code", lang, code: codeLines.join("\n") });
        continue;
      }

      // 2. 分割线
      if (/^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed)) {
        out.push({ id: mkId("b_hr"), type: "divider" });
        i++;
        continue;
      }

      // 3. 标题 # ~ ####
      const hdM = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hdM) {
        const r = inlineToRich(hdM[2].trim());
        const blk = { id: mkId("b_h"), type: "heading", level: hdM[1].length, text: r.text };
        if (r.html) blk.html = r.html;
        out.push(blk);
        i++;
        continue;
      }

      // 4. GFM Markdown 表格（| A | B | 后接 | --- | --- |）
      if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim())) {
        const tblLines = [trimmed];
        i += 2; // 跳过表头与分隔线
        while (i < lines.length && lines[i].trim().includes("|")) {
          tblLines.push(lines[i].trim());
          i++;
        }
        const tblBlk = this._parseLinesToStaticTableBlock(tblLines, "pipe", true);
        if (tblBlk) out.push(tblBlk);
        continue;
      }

      // 5. 摘要引用块 >
      if (trimmed.startsWith(">")) {
        const quoteParts = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteParts.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        const r = inlineToRich(quoteParts.join("\n"));
        const blk = { id: mkId("b_q"), type: "callout", text: r.text };
        if (r.html) blk.html = r.html;
        out.push(blk);
        continue;
      }

      // 6. 无序/有序列表
      const ulM = /^[-*+]\s+(.+)$/.exec(trimmed);
      if (ulM) {
        const r = inlineToRich(ulM[1]);
        const blk = { id: mkId("b_ul"), type: "paragraph", listType: "ul", text: r.text };
        if (r.html) blk.html = r.html;
        out.push(blk);
        i++;
        continue;
      }
      const olM = /^\d+\.\s+(.+)$/.exec(trimmed);
      if (olM) {
        const r = inlineToRich(olM[1]);
        const blk = { id: mkId("b_ol"), type: "paragraph", listType: "ol", text: r.text };
        if (r.html) blk.html = r.html;
        out.push(blk);
        i++;
        continue;
      }

      // 7. 普通正文段落
      const r = inlineToRich(trimmed);
      const blk = { id: mkId("b_p"), type: "paragraph", align: "left", text: r.text };
      if (r.html) blk.html = r.html;
      out.push(blk);
      i++;
    }
    return out;
  }

  /** 将当前文档块数组序列化为规范 GFM Markdown 文本 */
  _docBlocksToMarkdown(blocks = null) {
    const blks = Array.isArray(blocks) ? blocks : (this.config?.blocks || []);
    const lines = [];
    let olSeq = 0;
    blks.forEach((b) => {
      if (!b) return;
      if (b.type === "paragraph" && b.listType === "ol") {
        olSeq++;
        lines.push(`${olSeq}. ${b.text || ""}`);
        return;
      }
      olSeq = 0;
      if (b.type === "heading") {
        const lvl = Math.max(1, Math.min(4, Number(b.level || 2)));
        lines.push(`${"#".repeat(lvl)} ${b.text || ""}`, "");
      } else if (b.type === "paragraph" && b.listType === "ul") {
        lines.push(`- ${b.text || ""}`);
      } else if (b.type === "paragraph") {
        if (String(b.text || "").trim()) lines.push(b.text, "");
      } else if (b.type === "callout") {
        String(b.text || "").split("\n").forEach((l) => lines.push(`> ${l}`));
        lines.push("");
      } else if (b.type === "divider") {
        lines.push("---", "");
      } else if (b.type === "code") {
        lines.push(`\`\`\`${b.lang || ""}`, b.code || "", "\`\`\`", "");
      } else if (b.type === "table" && b.staticGrid?.cells) {
        const g = b.staticGrid;
        const rows = Math.max(0, Number(g.rows || 0));
        const cols = Math.max(0, Number(g.cols || 0));
        for (let r = 0; r < rows; r++) {
          const rowVals = [];
          for (let c = 0; c < cols; c++) {
            rowVals.push(String(g.cells[`${r},${c}`]?.display ?? g.cells[`${r},${c}`]?.value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
          }
          lines.push(`| ${rowVals.join(" | ")} |`);
          if (r === 0) lines.push(`| ${Array(cols).fill("---").join(" | ")} |`);
        }
        lines.push("");
      } else if (b.type === "kpi" && Array.isArray(b.items)) {
        lines.push(b.items.map((it) => `**${it.label}**: ${it.expr}`).join(" · "), "");
      } else if (b.type === "signature") {
        const sig = [b.left, b.center, b.right].filter(Boolean).join(" | ");
        if (sig) lines.push(sig, "");
      }
    });
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  /** 打开 Word 风格「Markdown 双向互转」弹窗（一键导入为原生排版 / 复制或下载 .md） */
  _openMarkdownIoModal() {
    if (!this.config) return;
    const old = document.getElementById("docMdIoModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docMdIoModal";
    mask.className = "modal-backdrop open";
    const exportedMd = this._docBlocksToMarkdown();

    mask.innerHTML = `
      <div class="modal-card" style="width:620px;max-width:94vw;">
        <div class="modal-head">
          <h3>Markdown 双向互转</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="mdIoClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div class="seg-group" id="mdIoTabs">
              <button type="button" class="seg-btn active" data-md-tab="import">导入 Markdown → 排版</button>
              <button type="button" class="seg-btn" data-md-tab="export">导出当前文档为 Markdown</button>
            </div>
            <select class="ctrl-select" id="mdImportMode" style="width:140px;height:24px;">
              <option value="insert">插入当前光标下方</option>
              <option value="replace">替换整篇文档</option>
            </select>
          </div>
          <div id="mdPaneImport">
            <textarea class="ctrl-input mono" id="mdImportText" rows="12" style="width:100%;box-sizing:border-box;font-size:12px;line-height:1.5;resize:vertical;" placeholder="# 章节标题&#10;&#10;正文内容，支持 **加粗**、列表、> 摘要框、| 表格 | 与代码块..."></textarea>
          </div>
          <div id="mdPaneExport" style="display:none;">
            <textarea class="ctrl-input mono" id="mdExportText" rows="12" readonly style="width:100%;box-sizing:border-box;font-size:12px;line-height:1.5;resize:vertical;">${esc(exportedMd)}</textarea>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="mdCancel">关闭</button>
          <button type="button" class="btn btn-xs btn-primary" id="mdRunImport">解析并插入</button>
          <button type="button" class="btn btn-xs" id="mdCopyExport" style="display:none;">复制 Markdown</button>
          <button type="button" class="btn btn-xs btn-primary" id="mdDlExport" style="display:none;">下载 .md 文件</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#mdIoClose").onclick = close;
    mask.querySelector("#mdCancel").onclick = close;

    const tabs = mask.querySelectorAll("[data-md-tab]");
    tabs.forEach((btn) => {
      btn.onclick = () => {
        const isImp = btn.dataset.mdTab === "import";
        tabs.forEach((b) => b.classList.toggle("active", b === btn));
        mask.querySelector("#mdPaneImport").style.display = isImp ? "" : "none";
        mask.querySelector("#mdPaneExport").style.display = isImp ? "none" : "";
        mask.querySelector("#mdImportMode").style.display = isImp ? "" : "none";
        mask.querySelector("#mdRunImport").style.display = isImp ? "" : "none";
        mask.querySelector("#mdCopyExport").style.display = isImp ? "none" : "";
        mask.querySelector("#mdDlExport").style.display = isImp ? "none" : "";
      };
    });

    mask.querySelector("#mdRunImport").onclick = () => {
      if (this.locked) { showToast("当前文档已锁定，无法导入", "warn"); return; }
      const raw = mask.querySelector("#mdImportText").value;
      const newBlks = this._markdownToDocBlocks(raw);
      if (!newBlks.length) { showToast("未解析到有效 Markdown 内容", "info"); return; }
      const mode = mask.querySelector("#mdImportMode").value;
      const applyImport = () => {
        this._pushUndo(mode === "replace" ? "Markdown 替换文档" : "导入 Markdown 内容");
        if (mode === "replace") {
          this.config.blocks = newBlks;
        } else {
          const blks = this.config.blocks || [];
          const curIdx = blks.findIndex((b) => b.id === this.selectedBlockId);
          if (curIdx >= 0) blks.splice(curIdx + 1, 0, ...newBlks);
          else blks.push(...newBlks);
        }
        this.selectedBlockId = newBlks[0]?.id || null;
        this.renderStage();
        this._renderOutline();
        this.renderProps();
        close();
        showToast(`已导入 ${newBlks.length} 个排版内容块`, "ok");
      };
      if (mode === "replace") {
        openQuickFormModal({
          title: "确认覆盖整篇文档",
          okText: "确认替换",
          danger: true,
          fields: [{ name: "_info", label: "风险提示", type: "static", value: "将以解析后的 Markdown 内容替换当前文档全部区块（可在撤销历史中恢复）。" }],
          onConfirm: applyImport,
        });
      } else {
        applyImport();
      }
    };

    mask.querySelector("#mdCopyExport").onclick = () => {
      const txt = mask.querySelector("#mdExportText").value;
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).catch(() => {});
      showToast("已复制 Markdown 文本到剪贴板", "ok");
    };
    mask.querySelector("#mdDlExport").onclick = () => {
      const txt = mask.querySelector("#mdExportText").value;
      const blob = new Blob([txt], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(this.currentDoc?.name || "document").replace(/[\\/:*?"<>|]/g, "_")}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("已导出 Markdown 文件", "ok");
    };
  }

  /**
   * 借鉴 Word「文档快速部件 / 自动图文集 (Quick Parts)」：读取与保存个人复用块片段（持久化到 localStorage）
   */
  _loadQuickParts() {
    try {
      const raw = localStorage.getItem("report_doc_quick_parts_v1");
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  _persistQuickParts(list) {
    try {
      localStorage.setItem("report_doc_quick_parts_v1", JSON.stringify(list || []));
    } catch { /* ignore */ }
  }

  _saveBlockAsQuickPart(name, blk = null) {
    const src = blk || this.selectedBlock;
    const nm = String(name || "").trim().slice(0, 36);
    if (!src || !nm) return null;
    const clone = JSON.parse(JSON.stringify(src));
    delete clone.id;
    const preview = String(clone.text || clone.title || clone.left || `[${clone.type}]`).trim().slice(0, 48);
    const list = this._loadQuickParts();
    const item = { name: nm, type: clone.type, preview, block: clone, savedAt: Date.now() };
    const existIdx = list.findIndex((x) => x.name === nm);
    if (existIdx >= 0) list[existIdx] = item;
    else list.unshift(item);
    this._persistQuickParts(list.slice(0, 40));
    return item;
  }

  /** 打开 Word 风格「快速部件库」管理与插入弹窗 */
  _openQuickPartsModal() {
    if (!this.config) return;
    const old = document.getElementById("docQuickPartsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docQuickPartsModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const list = this._loadQuickParts();
      const canSave = Boolean(this.selectedBlock);
      mask.innerHTML = `
        <div class="modal-card" style="width:540px;max-width:94vw;">
          <div class="modal-head">
            <h3>文档快速部件库 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${list.length})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="qpClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:380px;overflow-y:auto;">
            <div style="display:flex;gap:6px;align-items:center;">
              <input class="ctrl-input" id="qpNameInp" placeholder="部件名称（如：标准签批声明 / 调度免责条）" style="flex:1;" ${canSave ? "" : "disabled"} />
              <button type="button" class="btn btn-xs btn-primary" id="qpSaveBtn" ${canSave ? "" : "disabled"}>+ 收藏当前选中块</button>
            </div>
            ${list.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:130px;">部件名称</th>
                    <th style="text-align:left;padding:4px 6px;">摘要预览</th>
                    <th style="text-align:center;padding:4px 6px;width:106px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${list.map((it, idx) => `
                    <tr>
                      <td style="padding:4px 6px;font-weight:600;vertical-align:middle;">${esc(it.name)}</td>
                      <td style="padding:4px 6px;color:var(--text-secondary);vertical-align:middle;">${esc(it.preview || it.type)}</td>
                      <td style="padding:4px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                        <button type="button" class="btn btn-xs btn-primary" data-qp-ins="${idx}">插入</button>
                        <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-qp-del="${idx}">删</button>
                      </td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:16px 8px;">暂无快速部件，可选中任意段落/表格/签字栏后收藏复用</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs" id="qpOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#qpClose").onclick = close;
      mask.querySelector("#qpOk").onclick = close;
      mask.querySelector("#qpSaveBtn")?.addEventListener("click", () => {
        const nm = mask.querySelector("#qpNameInp").value.trim();
        if (!nm) { showToast("请输入快速部件名称", "info"); return; }
        this._saveBlockAsQuickPart(nm, this.selectedBlock);
        showToast(`已收藏快速部件「${nm}」`, "ok");
        renderBody();
      });
      mask.querySelectorAll("[data-qp-ins]").forEach((btn) => {
        btn.onclick = () => {
          if (this.locked) { showToast("当前文档已锁定，无法插入", "warn"); return; }
          const item = list[Number(btn.dataset.qpIns)];
          if (!item?.block) return;
          const nextBlk = JSON.parse(JSON.stringify(item.block));
          nextBlk.id = `b_qp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
          const blks = this.config.blocks || [];
          const curIdx = blks.findIndex((b) => b.id === this.selectedBlockId);
          this._pushUndo(`插入快速部件：${item.name}`);
          if (curIdx >= 0) blks.splice(curIdx + 1, 0, nextBlk);
          else blks.push(nextBlk);
          this.selectedBlockId = nextBlk.id;
          this.renderStage();
          this._renderOutline();
          this.renderProps();
          close();
          showToast(`已插入快速部件「${item.name}」`, "ok");
        };
      });
      mask.querySelectorAll("[data-qp-del]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.qpDel);
          const next = this._loadQuickParts();
          next.splice(i, 1);
          this._persistQuickParts(next);
          renderBody();
          showToast("已删除快速部件", "ok");
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /**
   * 借鉴 Word「文档检查器 (Document Inspector)」：扫描全文连续多余空段、未闭合表达式、缺失图片与重复书签
   */
  _inspectDocumentQuality() {
    const blks = this.config?.blocks || [];
    const issues = [];
    let consecutiveEmptyRuns = 0;
    let extraEmptyCount = 0;
    const bmSeen = new Map();

    blks.forEach((b, idx) => {
      if (!b) return;
      const isPlainEmptyPara = b.type === "paragraph" && !String(b.text || "").trim() && !String(b.html || "").replace(/<br\s*\/?>/gi, "").trim();
      if (isPlainEmptyPara) {
        consecutiveEmptyRuns++;
        if (consecutiveEmptyRuns >= 2) {
          extraEmptyCount++;
          if (consecutiveEmptyRuns === 2) {
            issues.push({
              severity: "warn",
              kind: "consecutive_empty",
              blockId: b.id,
              message: `第 ${idx + 1} 块附近存在连续多余空段落`,
            });
          }
        }
      } else {
        consecutiveEmptyRuns = 0;
      }

      const txt = String(b.text || "");
      const openCnt = (txt.match(/#\{/g) || []).length;
      if (openCnt > 0) {
        const closedCnt = (txt.match(/#\{[^}]+\}/g) || []).length;
        if (closedCnt < openCnt) {
          issues.push({
            severity: "error",
            kind: "unclosed_expr",
            blockId: b.id,
            message: `第 ${idx + 1} 块存在未闭合动态表达式 #{...（请补全右花括号）`,
          });
        }
      }

      if (b.type === "chart" && b.chartType === "image" && !String(b.style?.url || "").trim()) {
        issues.push({
          severity: "error",
          kind: "missing_image",
          blockId: b.id,
          message: `第 ${idx + 1} 块图片对象缺失图片地址`,
        });
      }

      const bm = String(b.bookmark || "").trim();
      if (bm) {
        if (bmSeen.has(bm)) {
          issues.push({
            severity: "warn",
            kind: "dup_bookmark",
            blockId: b.id,
            message: `书签「${bm}」在第 ${bmSeen.get(bm) + 1} 块与第 ${idx + 1} 块重复定义`,
          });
        } else {
          bmSeen.set(bm, idx);
        }
      }
    });

    return { totalBlocks: blks.length, extraEmptyCount, issues };
  }

  /** 一键清理全文连续多余空段落（每处连续空段仅保留至多 1 个，带撤销快照） */
  _cleanConsecutiveEmptyParagraphs() {
    const blks = this.config?.blocks || [];
    const next = [];
    let emptyRun = 0;
    let removed = 0;
    for (const b of blks) {
      const isEmpty = b?.type === "paragraph" && !String(b.text || "").trim() && !String(b.html || "").replace(/<br\s*\/?>/gi, "").trim();
      if (isEmpty) {
        emptyRun++;
        if (emptyRun >= 2) { removed++; continue; }
      } else {
        emptyRun = 0;
      }
      next.push(b);
    }
    if (removed > 0) {
      this._pushUndo(`清理 ${removed} 个多余空段落`);
      this.config.blocks = next;
      this.renderStage?.();
      this._renderOutline?.();
    }
    return removed;
  }

  /** 打开 Word 风格「文档规范性体检」诊断弹窗 */
  _openDocumentInspectorModal() {
    if (!this.config) return;
    const res = this._inspectDocumentQuality();
    if (!res.issues.length) {
      showToast(`文档体检通过：已检查 ${res.totalBlocks} 个内容块，未发现表达式或排版隐患`, "ok");
      return;
    }
    const old = document.getElementById("docQualityModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docQualityModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:540px;max-width:94vw;">
        <div class="modal-head">
          <h3>文档规范性体检（发现 ${res.issues.length} 项）</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="dqClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;max-height:340px;overflow-y:auto;">
          <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="width:60px;text-align:center;padding:4px 6px;">级别</th>
                <th style="text-align:left;padding:4px 6px;">问题详情</th>
                <th style="width:60px;text-align:center;padding:4px 6px;">操作</th>
              </tr>
            </thead>
            <tbody>
              ${res.issues.map((it) => `
                <tr>
                  <td style="text-align:center;padding:4px 6px;vertical-align:middle;font-weight:700;color:${it.severity === "error" ? "#EF4444" : "#F59E0B"};">${it.severity === "error" ? "错误" : "提示"}</td>
                  <td style="padding:4px 6px;vertical-align:middle;">${esc(it.message)}</td>
                  <td style="text-align:center;padding:4px 6px;vertical-align:middle;"><button type="button" class="btn btn-xs" data-dq-jump="${esc(it.blockId)}">定位</button></td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          ${res.extraEmptyCount > 0 ? `<button type="button" class="btn btn-xs" id="dqCleanEmptyBtn">一键清理 ${res.extraEmptyCount} 个多余空段</button>` : `<span></span>`}
          <button type="button" class="btn btn-xs btn-primary" id="dqOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#dqClose").onclick = close;
    mask.querySelector("#dqOk").onclick = close;
    mask.querySelector("#dqCleanEmptyBtn")?.addEventListener("click", () => {
      const n = this._cleanConsecutiveEmptyParagraphs();
      close();
      showToast(`已清理 ${n} 个连续多余空段落`, "ok");
    });
    mask.querySelectorAll("[data-dq-jump]").forEach((btn) => {
      btn.onclick = () => {
        const bid = btn.dataset.dqJump;
        const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
        if (el) {
          this.selectedBlockId = bid;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          if (el.dataset.flow === "1") this._placeCaretInFlowNode(el, false);
          this.renderProps();
        }
        close();
      };
    });
  }

  /**
   * 借鉴 Word「样式检查器 (Reveal Formatting / Shift+F1)」：对比当前段落/标题与文档默认基准的逐项样式覆写差异
   * @param {object} blk
   */
  _inspectBlockFormatting(blk = null) {
    const b = blk || this.selectedBlock;
    if (!b || !TEXT_FLOW_TYPES.has(b.type)) return null;
    const pg = this.config?.page || {};
    const lvl = b.type === "heading" ? Math.max(1, Math.min(4, Number(b.level || 2))) : 0;
    const defFont = pg.fontFamily || "默认字体";
    const defSize = b.type === "heading" ? ({ 1: 20, 2: 16, 3: 14, 4: 13 }[lvl] || 16) : Number(pg.fontSize || 12);
    const defLineH = Number(pg.lineHeight || 1.65);
    const defAlign = "left";
    const defBold = b.type === "heading";
    const alignMap = { left: "左对齐", center: "居中", right: "右对齐", justify: "两端对齐" };

    const rows = [
      {
        key: "fontFamily",
        label: "字体",
        current: b.fontFamily || defFont,
        baseline: defFont,
        modified: Boolean(b.fontFamily && b.fontFamily !== defFont),
      },
      {
        key: "fontSize",
        label: "字号",
        current: `${Number(b.fontSize || defSize)}pt`,
        baseline: `${defSize}pt`,
        modified: Boolean(b.fontSize && Number(b.fontSize) !== defSize),
      },
      {
        key: "bold",
        label: "加粗 / 斜体",
        current: `${(b.bold ?? defBold) ? "加粗" : "常规"}${b.italic ? " · 斜体" : ""}${b.underline ? " · 下划线" : ""}`,
        baseline: defBold ? "加粗" : "常规",
        modified: Boolean((b.bold !== undefined && Boolean(b.bold) !== defBold) || b.italic || b.underline || b.strike),
      },
      {
        key: "color",
        label: "文字颜色",
        current: b.color || "自动默认",
        baseline: "自动默认",
        modified: Boolean(b.color),
      },
      {
        key: "paraBg",
        label: "段落底纹",
        current: b.paraBg || b.bg || "无底纹",
        baseline: "无底纹",
        modified: Boolean(b.paraBg || b.bg),
      },
      {
        key: "align",
        label: "对齐方式",
        current: alignMap[b.align || defAlign] || (b.align || defAlign),
        baseline: alignMap[defAlign],
        modified: Boolean(b.align && b.align !== defAlign),
      },
      {
        key: "lineHeight",
        label: "行距倍数",
        current: `${Number(b.lineHeight || defLineH)}×`,
        baseline: `${defLineH}×`,
        modified: Boolean(b.lineHeight && Number(b.lineHeight) !== defLineH),
      },
      {
        key: "firstLineIndent",
        label: "首行缩进",
        current: Number(b.firstLineIndent || 0) ? `${Number(b.firstLineIndent)} 字符` : "无",
        baseline: "无",
        modified: Boolean(Number(b.firstLineIndent || 0) > 0),
      },
      {
        key: "spacing",
        label: "段前 / 段后距",
        current: `${Number(b.spaceBefore || 0)}px / ${Number(b.spaceAfter || 0)}px`,
        baseline: "0px / 0px",
        modified: Boolean(Number(b.spaceBefore || 0) > 0 || Number(b.spaceAfter || 0) > 0),
      },
      {
        key: "listType",
        label: "列表 / 书签",
        current: [b.listType ? `列表(${b.listType})` : "", b.bookmark ? `书签(${b.bookmark})` : ""].filter(Boolean).join(" · ") || "—",
        baseline: "—",
        modified: Boolean(b.listType || b.bookmark),
      },
    ];

    const typeLbl = b.type === "heading" ? `标题 H${lvl}` : b.type === "callout" ? "摘要框" : "正文段落";
    return {
      blockId: b.id,
      blockType: b.type,
      level: lvl,
      label: typeLbl,
      modifiedCount: rows.filter((r) => r.modified).length,
      rows,
    };
  }

  /** 清除指定文本块的全部局部排版覆写，恢复文档默认样式 */
  _clearBlockFormatOverrides(blk) {
    if (!blk || !TEXT_FLOW_TYPES.has(blk.type)) return;
    this._pushUndo("清除段落局部格式");
    [
      "fontFamily", "fontSize", "bold", "italic", "underline", "strike",
      "color", "bg", "paraBg", "align", "lineHeight", "firstLineIndent",
      "spaceBefore", "spaceAfter", "indent", "letterSpacing", "dropCap",
    ].forEach((k) => { delete blk[k]; });
    delete blk.html;
    this.renderStage();
    this.syncToolbarUI();
    this.renderProps();
  }

  /** 打开 Word 风格「样式检查器 (Shift+F1)」弹窗 */
  _openRevealFormattingModal() {
    const blk = this.selectedBlock;
    const info = this._inspectBlockFormatting(blk);
    if (!info) {
      showToast("请先将光标置于正文段落或标题内", "info");
      return;
    }
    const old = document.getElementById("docRevealFmtModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docRevealFmtModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:520px;max-width:94vw;">
        <div class="modal-head">
          <h3 style="display:flex;align-items:center;gap:8px;">
            <span>样式检查器</span>
            <span class="mono" style="font-size:11px;padding:1px 6px;border-radius:4px;background:var(--bg-elevated);color:var(--accent);">${esc(info.label)}</span>
            <span style="font-size:11px;color:${info.modifiedCount ? "var(--accent)" : "var(--text-tertiary)"};">${info.modifiedCount ? `Δ ${info.modifiedCount} 项局部覆写` : "全部为默认样式"}</span>
          </h3>
          <button type="button" class="btn btn-xs btn-ghost" id="rfClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;max-height:360px;overflow-y:auto;">
          <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="text-align:left;padding:4px 6px;width:100px;">样式属性</th>
                <th style="text-align:left;padding:4px 6px;">当前生效值</th>
                <th style="text-align:left;padding:4px 6px;width:105px;">默认基准</th>
                <th style="text-align:center;padding:4px 6px;width:68px;">状态</th>
              </tr>
            </thead>
            <tbody>
              ${info.rows.map((r) => `
                <tr>
                  <td style="padding:4px 6px;font-weight:${r.modified ? "700" : "500"};color:${r.modified ? "var(--accent)" : "var(--text-primary)"};vertical-align:middle;">${esc(r.label)}</td>
                  <td class="mono" style="padding:4px 6px;vertical-align:middle;">${esc(r.current)}</td>
                  <td class="mono" style="padding:4px 6px;color:var(--text-tertiary);vertical-align:middle;">${esc(r.baseline)}</td>
                  <td style="padding:4px 6px;text-align:center;vertical-align:middle;">${r.modified ? `<span style="color:var(--accent);font-weight:700;">Δ 覆写</span>` : `<span style="color:var(--text-tertiary);">默认</span>`}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="rfClearBtn" ${info.modifiedCount ? "" : "disabled"}>清除覆写恢复默认</button>
            <button type="button" class="btn btn-xs" id="rfSyncBtn">同步到全文同类段</button>
          </div>
          <button type="button" class="btn btn-xs btn-primary" id="rfOkBtn">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#rfClose").onclick = close;
    mask.querySelector("#rfOkBtn").onclick = close;
    mask.querySelector("#rfClearBtn").onclick = () => {
      this._clearBlockFormatOverrides(blk);
      close();
      showToast("已清除当前段落局部覆写并恢复默认样式", "ok");
    };
    mask.querySelector("#rfSyncBtn").onclick = () => {
      close();
      this._syncStyleToSameClassBlocks(blk);
    };
  }

  /**
   * 借鉴 Word「文本转表格 (Convert Text to Table)」：将多行分隔文本解析为标准 staticGrid 表格块
   * @param {string[]} rawLines
   * @param {"auto"|"tab"|"comma"|"pipe"|"colon"|"spaces"} delimiter
   * @param {boolean} headerRow
   */
  _parseLinesToStaticTableBlock(rawLines, delimiter = "auto", headerRow = true) {
    const lines = (Array.isArray(rawLines) ? rawLines : String(rawLines || "").split(/\r?\n/))
      .map((s) => String(s ?? "").trim())
      .filter(Boolean);
    if (!lines.length) return null;

    let mode = delimiter || "auto";
    if (mode === "auto") {
      const sample = lines.slice(0, 6);
      if (sample.some((l) => l.includes("\t"))) mode = "tab";
      else if (sample.some((l) => l.includes("|"))) mode = "pipe";
      else if (sample.some((l) => /[,，]/.test(l))) mode = "comma";
      else if (sample.some((l) => /[:：]/.test(l))) mode = "colon";
      else mode = "spaces";
    }
    const splitLine = (line) => {
      if (mode === "tab") return line.split("\t").map((s) => s.trim());
      if (mode === "pipe") return line.replace(/^\||\|$/g, "").split("|").map((s) => s.trim());
      if (mode === "comma") return line.split(/[,，]/).map((s) => s.trim());
      if (mode === "colon") {
        const idx = line.search(/[:：]/);
        return idx >= 0 ? [line.slice(0, idx).trim(), line.slice(idx + 1).trim()] : [line];
      }
      return line.split(/\s{2,}|\s+/).map((s) => s.trim());
    };

    const matrix = lines.map(splitLine);
    const maxCols = Math.max(1, ...matrix.map((r) => r.length));
    const gCells = {};
    const cols = [];
    matrix.forEach((row, rIdx) => {
      for (let cIdx = 0; cIdx < maxCols; cIdx++) {
        const v = String(row[cIdx] ?? "");
        const isHdr = Boolean(headerRow && rIdx === 0);
        gCells[`${rIdx},${cIdx}`] = {
          display: v,
          value: v,
          style: isHdr ? { border: true, bold: true, bg: "#F1F5F9" } : { border: true },
        };
        if (rIdx === 0) cols.push(v || `列${cIdx + 1}`);
      }
    });
    return {
      id: `b_tbl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      type: "table",
      title: "",
      datasetCode: "",
      columns: cols,
      staticGrid: { rows: matrix.length, cols: maxCols, cells: gCells, merges: [] },
      maxRows: matrix.length,
    };
  }

  /** 弹出 Word 风格「文本转表格」配置窗（全选择题下拉），将当前选中/连续文本段一键转为静态表格 */
  _openTextToTableModal() {
    if (this.locked) { showToast("当前文档已锁定，无法执行转换", "warn"); return; }
    if (!this.config) return;
    const blks = this.config.blocks || [];
    const curIdx = blks.findIndex((b) => b.id === this.selectedBlockId);
    if (curIdx < 0 || !TEXT_FLOW_TYPES.has(blks[curIdx]?.type)) {
      showToast("请先将光标置于需要转换为表格的正文段落中", "info");
      return;
    }

    // 优先收集浏览器选区跨及的连续文本段；若未跨段则自动向前后吸附连续非空正文段
    let startIdx = curIdx;
    let endIdx = curIdx;
    const surface = this._getSurface();
    const sel = window.getSelection();
    if (surface && sel && sel.rangeCount && !sel.isCollapsed && surface.contains(sel.anchorNode)) {
      const n1 = this._findFlowNode(sel.anchorNode, surface);
      const n2 = this._findFlowNode(sel.focusNode, surface);
      const i1 = n1 ? blks.findIndex((b) => b.id === n1.dataset.blkId) : -1;
      const i2 = n2 ? blks.findIndex((b) => b.id === n2.dataset.blkId) : -1;
      if (i1 >= 0 && i2 >= 0) {
        startIdx = Math.min(i1, i2);
        endIdx = Math.max(i1, i2);
      }
    }
    if (startIdx === endIdx && !String(blks[curIdx].text || "").includes("\n")) {
      while (startIdx > 0 && blks[startIdx - 1]?.type === "paragraph" && String(blks[startIdx - 1].text || "").trim()) startIdx--;
      while (endIdx + 1 < blks.length && blks[endIdx + 1]?.type === "paragraph" && String(blks[endIdx + 1].text || "").trim()) endIdx++;
    }

    const sliceBlks = blks.slice(startIdx, endIdx + 1).filter((b) => TEXT_FLOW_TYPES.has(b.type));
    const rawLines = sliceBlks.flatMap((b) => String(b.text || "").split(/\r?\n/)).map((s) => s.trim()).filter(Boolean);
    if (!rawLines.length) {
      showToast("选中段落为空，无法转换为表格", "info");
      return;
    }

    openQuickFormModal({
      title: `文本转表格（共 ${rawLines.length} 行）`,
      okText: "生成表格",
      fields: [
        {
          name: "delimiter",
          label: "列分隔符",
          type: "select",
          value: "auto",
          options: [
            { value: "auto", label: "自动识别（制表符 / 竖线 / 逗号 / 冒号 / 空格）" },
            { value: "tab", label: "制表符 (Tab)" },
            { value: "comma", label: "逗号 (, / ，)" },
            { value: "pipe", label: "竖线 (|)" },
            { value: "colon", label: "冒号 (: / ：，拆分为键值 2 列)" },
            { value: "spaces", label: "空白空格" },
          ],
        },
        {
          name: "headerRow",
          label: "表头样式",
          type: "select",
          value: "yes",
          options: [
            { value: "yes", label: "首行加粗灰底作为表头" },
            { value: "no", label: "全部作为普通数据行" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const tblBlk = this._parseLinesToStaticTableBlock(rawLines, vals.delimiter || "auto", vals.headerRow !== "no");
        if (!tblBlk) return;
        this._pushUndo("文本转表格");
        blks.splice(startIdx, endIdx - startIdx + 1, tblBlk);
        this.selectedBlockId = tblBlk.id;
        this.renderStage();
        this._renderOutline();
        this.renderProps();
        showToast(`已转换为 ${tblBlk.staticGrid.rows}×${tblBlk.staticGrid.cols} 可编辑表格`, "ok");
      },
    });
  }

  /** 采集全文已设置的书签列表（含段落摘要与实时页码） */
  _collectBookmarks() {
    const blks = this.config?.blocks || [];
    const surface = this._getSurface();
    const geom = this._getLayoutGeometry(this.config?.page);
    const stride = geom?.stride || 1000;
    const startNo = Math.max(1, Number(this.config?.page?.pageNumberStart || 1));
    const list = [];
    blks.forEach((b, idx) => {
      const bm = String(b?.bookmark || "").trim();
      if (!bm) return;
      const el = surface?.querySelector(`[data-blk-id="${CSS.escape(b.id)}"]`);
      const pageNo = el ? startNo + Math.floor((el.offsetTop || 0) / stride) : startNo;
      list.push({
        blockId: b.id,
        blockIdx: idx,
        name: bm,
        type: b.type,
        excerpt: String(b.text || "").trim().slice(0, 42) || "（空段落）",
        pageNo,
      });
    });
    return list;
  }

  /** 打开 Word 风格「书签导航与管理器」弹窗：支持一键跳转（自动展开折叠章）、重命名与删除 */
  _openBookmarkManagerModal() {
    if (!this.config) return;
    const old = document.getElementById("docBookmarkMgrModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "docBookmarkMgrModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const list = this._collectBookmarks();
      mask.innerHTML = `
        <div class="modal-card" style="width:520px;max-width:94vw;">
          <div class="modal-head">
            <h3>书签导航管理 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${list.length})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="bmMgrClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;max-height:340px;overflow-y:auto;">
            ${list.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:120px;">书签名称</th>
                    <th style="text-align:left;padding:4px 6px;">锚点段落摘要</th>
                    <th style="text-align:center;padding:4px 6px;width:48px;">页码</th>
                    <th style="text-align:center;padding:4px 6px;width:110px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${list.map((it) => `
                    <tr>
                      <td class="mono" style="padding:4px 6px;font-weight:700;color:var(--accent);vertical-align:middle;">🔖 ${esc(it.name)}</td>
                      <td style="padding:4px 6px;color:var(--text-secondary);vertical-align:middle;">${esc(it.excerpt)}</td>
                      <td class="mono" style="padding:4px 6px;text-align:center;vertical-align:middle;">P${it.pageNo}</td>
                      <td style="padding:4px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                        <button type="button" class="btn btn-xs" data-bm-jump="${esc(it.blockId)}">跳转</button>
                        <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-bm-del="${esc(it.blockId)}">删</button>
                      </td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:18px 8px;">当前文档暂无书签</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs btn-primary" id="bmMgrAdd">+ 为当前段设书签</button>
            <button type="button" class="btn btn-xs" id="bmMgrOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#bmMgrClose").onclick = close;
      mask.querySelector("#bmMgrOk").onclick = close;
      mask.querySelector("#bmMgrAdd").onclick = () => {
        close();
        this._insertBookmarkPrompt();
      };
      mask.querySelectorAll("[data-bm-jump]").forEach((btn) => {
        btn.onclick = () => {
          const bid = btn.dataset.bmJump;
          const blks = this.config.blocks || [];
          const tIdx = blks.findIndex((b) => b.id === bid);
          if (tIdx >= 0 && this.collapsedHeadingIds?.size) {
            let unfolded = false;
            for (let i = 0; i < tIdx; i++) {
              if (blks[i]?.type === "heading" && this.collapsedHeadingIds.has(blks[i].id)) {
                const [, endIdx] = this._getOutlineSectionBounds(blks, i);
                if (tIdx < endIdx) { this.collapsedHeadingIds.delete(blks[i].id); unfolded = true; }
              }
            }
            if (unfolded) { this.renderStage(); this._renderOutline(); }
          }
          const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
          if (el) {
            this.selectedBlockId = bid;
            this._placeCaretInFlowNode(el, false);
            this._updateCurrentPageFromEl(el);
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            this.syncToolbarUI();
            this.renderProps();
          }
          close();
        };
      });
      mask.querySelectorAll("[data-bm-del]").forEach((btn) => {
        btn.onclick = () => {
          const bid = btn.dataset.bmDel;
          const target = (this.config.blocks || []).find((b) => b.id === bid);
          if (!target) return;
          this._pushUndo(`删除书签：${target.bookmark}`);
          delete target.bookmark;
          this.renderStage();
          renderBody();
          showToast("已删除书签", "ok");
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  _insertBookmarkPrompt() {
    if (this.locked) { showToast("当前文档已锁定，无法设置书签", "warn"); return; }
    const blk = this.selectedBlock;
    if (!blk || !TEXT_FLOW_TYPES.has(blk.type)) { showToast("请先选中标题或正文段落", "info"); return; }
    openQuickFormModal({
      title: "设置书签",
      fields: [{ name: "name", label: "书签名称", type: "text", value: blk.bookmark || "", placeholder: "用于交叉引用跳转，留空清除" }],
      onConfirm: (vals) => {
        const name = String(vals.name || "").trim();
        this._pushUndo();
        if (name) blk.bookmark = name;
        else delete blk.bookmark;
        this.renderStage();
        showToast(name ? `已设置书签：${name}` : "已清除书签", "ok");
      },
    });
  }

  _insertAttachmentFile() {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.onchange = () => {
      const f = inp.files?.[0];
      if (!f) return;
      if (f.size > 10 * 1024 * 1024) { showToast("单个附件不超过 10MB", "danger"); return; }
      const r = new FileReader();
      r.onload = () => {
        this._addBlock({ type: "attachment", filename: f.name, mime: f.type || "application/octet-stream", sizeBytes: f.size, dataUrl: String(r.result || "") });
        showToast(`已嵌入附件：${f.name}`, "ok");
      };
      r.readAsDataURL(f);
    };
    inp.click();
  }

  _setTocMaxLevel(lvl) {
    const isNormalToc = (b) => b.type === "toc_preview" && b.tocKind !== "figure" && !/图表目录/.test(String(b.title || "").replace(/\s+/g, ""));
    const toc = (this.config.blocks || []).find(isNormalToc);
    const hs = (this.config.blocks || []).filter((b) => b.type === "heading" && b.text && Number(b.level || 2) <= lvl).map((b) => b.text);
    if (toc) {
      this._pushUndo();
      toc.maxLevel = lvl;
      toc.items = hs;
      this.renderStage();
      showToast(`目录已设为 1~${lvl} 级（${hs.length} 项）`, "ok");
    } else {
      this._addBlock({ type: "toc_preview" });
      const nt = (this.config.blocks || []).find(isNormalToc);
      if (nt) { nt.maxLevel = lvl; nt.items = hs; this.renderStage(); }
    }
  }

  _insertNotePrompt(type) {
    const isEnd = type === "endnote";
    openQuickFormModal({
      title: isEnd ? "插入尾注" : "插入脚注",
      fields: [{ name: "txt", label: "说明内容", type: "textarea", rows: 3, value: "", placeholder: `输入${isEnd ? "尾注" : "脚注"}内容` }],
      onConfirm: (vals) => {
        const txt = String(vals.txt || "").trim();
        if (!txt) { showToast("请输入说明内容", "warn"); return false; }
        const cnt = (this.config.blocks || []).filter((b) => b.type === type).length + 1;
        const surface = this._getSurface();
        if (surface && this._savedRange && surface.contains(this._savedRange.commonAncestorContainer)) {
          this._restoreSelection();
          document.execCommand("insertHTML", false, `<sup>[${isEnd ? "i" + cnt : cnt}]</sup>`);
          this._syncBlocksFromSurface(surface);
        }
        const insertIdx = isEnd ? this.config.blocks.length : undefined;
        this._addBlock({ type, marker: isEnd ? `i${cnt}` : String(cnt), text: txt }, insertIdx);
        showToast(`已插入${isEnd ? "尾注" : "脚注"} [${isEnd ? "i" + cnt : cnt}]`, "ok");
      },
    });
  }

  _jumpNote(dir) {
    const notes = (this.config?.blocks || []).filter((b) => b.type === "footnote" || b.type === "endnote");
    if (!notes.length) { showToast("当前文档暂无脚注或尾注", "info"); return; }
    this._noteCursor = (this._noteCursor + dir + notes.length) % notes.length;
    const target = notes[this._noteCursor];
    const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(target.id)}"]`);
    if (el) {
      this._selectDocBlockVisual(document.getElementById("docStageViewport"), target.id);
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      this.renderProps();
    }
  }

  _toggleSelectedCaption() {
    const blk = this.selectedBlock;
    if (blk && (blk.type === "chart" || blk.type === "table" || blk.type === "report")) {
      this._pushUndo();
      blk.autoCaption = !blk.autoCaption;
      this.renderStage();
      this.renderProps();
      showToast(blk.autoCaption ? "已启用自动题注编号" : "已关闭题注", "ok");
    } else {
      showToast("请先选中图片、图表或表格对象", "info");
    }
  }

  _insertFigureTableOfContents() {
    if (this.locked) { showToast("当前文档已锁定，无法插入图表目录", "warn"); return; }
    const items = [];
    let fi = 0, ti = 0;
    (this.config?.blocks || []).forEach((b) => {
      if (b.type === "chart") { fi++; items.push(`图 ${fi} · ${b.title || b.chartType || "图表"}`); }
      else if (b.type === "table" || b.type === "report") { ti++; items.push(`表 ${ti} · ${b.title || "数据表"}`); }
    });
    if (!items.length) { showToast("当前文档暂无图片/图表/表格", "info"); return; }
    this._addBlock({ type: "toc_preview" });
    const added = this.selectedBlock;
    if (added && added.type === "toc_preview") {
      added.tocKind = "figure";
      added.title = "图 表 目 录";
      added.items = items;
      this.renderStage();
    }
    showToast(`已生成图表目录（${items.length} 项）`, "ok");
  }

  _openCrossRefModal() {
    if (!this.openModal || !this.config) return;
    const refs = [];
    let fi = 0;
    (this.config.blocks || []).forEach((b) => {
      if (b.type === "heading" && b.text) refs.push({ label: `[标题 H${b.level || 2}] ${b.text}`, text: `参见「${b.text}」` });
      if (b.bookmark) refs.push({ label: `[书签] ${b.bookmark}`, text: `参见书签「${b.bookmark}」` });
      if (b.type === "chart") { fi++; refs.push({ label: `[图 ${fi}] ${b.title || "图片/图表"}`, text: `如图 ${fi}（${b.title || ""}）所示` }); }
    });
    if (!refs.length) { showToast("文档暂无可引用的标题、书签或图题注", "info"); return; }
    this.openModal(
      "插入交叉引用",
      `<div class="prop-row"><label>选择引用目标</label><select class="ctrl-select" id="crSel">${refs.map((r, i) => `<option value="${i}">${esc(r.label)}</option>`).join("")}</select></div>`,
      `<button type="button" class="btn" id="crCancel">${t("act.cancel")}</button>
       <button type="button" class="btn btn-primary" id="crOk">插入引用</button>`
    );
    document.getElementById("crCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("crOk")?.addEventListener("click", () => {
      const ref = refs[Number(document.getElementById("crSel")?.value || 0)];
      this.closeModal?.();
      if (ref) this._insertTextAtCursor(ref.text);
    });
  }

  /**
   * 借鉴 Word 大纲批量调级：将全文所有标题统一升级 (-1) 或降级 (+1)，自动钳制在 H1~H4 并刷新自动编号与大纲
   * @param {number} delta -1=全篇升一级，+1=全篇降一级
   */
  _shiftAllHeadingsLevel(delta = 1) {
    if (this.locked) { showToast("当前文档已锁定，无法调整标题层级", "warn"); return 0; }
    if (!this.config) return 0;
    const step = delta < 0 ? -1 : 1;
    const heads = (this.config.blocks || []).filter((b) => b?.type === "heading");
    const targets = heads.filter((h) => {
      const cur = Math.max(1, Math.min(4, Number(h.level || 2)));
      const nxt = Math.max(1, Math.min(4, cur + step));
      return nxt !== cur;
    });
    if (!targets.length) {
      showToast(step < 0 ? "所有标题均已达到最高级 H1" : "所有标题均已达到最低级 H4", "info");
      return 0;
    }
    this._pushUndo(step < 0 ? "全文标题统一升一级" : "全文标题统一降一级");
    targets.forEach((h) => {
      const cur = Math.max(1, Math.min(4, Number(h.level || 2)));
      h.level = Math.max(1, Math.min(4, cur + step));
    });
    if (this.config.page?.autoHeadingNumber) this._recomputeAutoHeadingNumbers(false);
    this.renderStage?.();
    this._renderOutline?.();
    this.renderProps?.();
    showToast(step < 0 ? `已将 ${targets.length} 个标题统一升一级` : `已将 ${targets.length} 个标题统一降一级`, "ok");
    return targets.length;
  }

  /**
   * 借鉴中文专业公文排版「智能标点规范」：将中文语境误敲的半角标点转为全角，
   * 严格保护 #{...} 动态表达式、URL、时间(12:30)、数字千分位/小数点(1,000.5)与 = 公式不误改
   * @param {string} rawText
   */
  _applySmartCjkPunctuation(rawText) {
    const s = String(rawText ?? "");
    if (!s || s.trim().startsWith("=")) return s;
    const slots = [];
    const masked = s.replace(/#\{[^}]+\}|https?:\/\/\S+|\d+:\d+(?::\d+)?|\d+(?:,\d{3})+(?:\.\d+)?|\d+\.\d+/g, (m) => {
      const tok = `\uE002${slots.length}\uE003`;
      slots.push(m);
      return tok;
    });
    const map = { ",": "，", ";": "；", ":": "：", "?": "？", "!": "！" };
    let out = masked
      // 中文紧邻的半角标点转全角
      .replace(/([\u4e00-\u9fff])([,;:?!])/g, (_, zh, p) => `${zh}${map[p]}`)
      // 含中文内容的半角括号转为全角括号
      .replace(/\(([^()]*[\u4e00-\u9fff][^()]*)\)/g, "（$1）");
    return out.replace(/\uE002(\d+)\uE003/g, (_, idx) => slots[Number(idx)] ?? "");
  }

  /** 全文一键执行中文标点规范化（带撤销快照） */
  _smartPunctDocument() {
    if (this.locked) { showToast("当前文档已锁定，无法排版修改", "warn"); return 0; }
    if (!this.config) return 0;
    const changes = [];
    (this.config.blocks || []).forEach((b) => {
      if (!b || !TEXT_FLOW_TYPES.has(b.type) || !b.text) return;
      const next = this._applySmartCjkPunctuation(b.text);
      if (next !== b.text) changes.push({ blk: b, next });
    });
    if (!changes.length) {
      showToast("全文标点已符合中文排版规范", "info");
      return 0;
    }
    this._pushUndo(`中文智能标点规范 (${changes.length} 段)`);
    changes.forEach(({ blk, next }) => {
      blk.text = next;
      delete blk.html;
    });
    this.renderStage?.();
    this._renderOutline?.();
    showToast(`已规范 ${changes.length} 个段落的中文标点`, "ok");
    return changes.length;
  }

  /**
   * 借鉴 Word 长报告结构分析：按 H1/H2 章节统计各章字数、内容块数与全文篇幅占比
   */
  _computeSectionWordStats() {
    const blks = this.config?.blocks || [];
    const countWords = (txt) => {
      const s = String(txt || "");
      const cn = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
      const en = (s.match(/[A-Za-z0-9_]+/g) || []).length;
      return cn + en;
    };
    const totalWords = blks.reduce((acc, b) => acc + countWords(b?.text || ""), 0);
    const sections = [];
    for (let i = 0; i < blks.length; i++) {
      const b = blks[i];
      if (b?.type !== "heading" || Number(b.level || 2) > 2) continue;
      const [sIdx, eIdx] = this._getOutlineSectionBounds(blks, i);
      let words = 0;
      for (let j = sIdx; j < eIdx; j++) words += countWords(blks[j]?.text || "");
      const pct = totalWords > 0 ? Math.round((words / totalWords) * 100) : 0;
      sections.push({
        blockId: b.id,
        level: Number(b.level || 2),
        title: String(b.text || "（无标题）").trim(),
        words,
        blockCount: Math.max(0, eIdx - sIdx - 1),
        pct,
      });
    }
    return { totalWords, sections };
  }

  /** 一键为全文普通正文段落统一设置或取消 2 字符首行缩进（自动跳过标题、列表与居中段，带撤销快照） */
  _toggleAllBodyFirstLineIndent() {
    if (this.locked) { showToast("当前文档已锁定，无法排版修改", "warn"); return { applied: false, count: 0 }; }
    if (!this.config) return { applied: false, count: 0 };
    const bodyParas = (this.config.blocks || []).filter(
      (b) => b?.type === "paragraph" && !b.listType && (!b.align || b.align === "left" || b.align === "justify")
    );
    if (!bodyParas.length) {
      showToast("当前文档暂无普通正文段落", "info");
      return { applied: false, count: 0 };
    }
    const indentedCnt = bodyParas.filter((b) => Number(b.firstLineIndent || 0) >= 2).length;
    const enable = indentedCnt < bodyParas.length;
    this._pushUndo(enable ? "全文正文首行缩进 2 字符" : "取消全文正文首行缩进");
    bodyParas.forEach((b) => {
      if (enable) b.firstLineIndent = 2;
      else delete b.firstLineIndent;
    });
    this.renderStage?.();
    this.renderProps?.();
    showToast(enable ? `已为 ${bodyParas.length} 个正文段落应用首行缩进 2 字符` : `已取消 ${bodyParas.length} 个正文段落首行缩进`, "ok");
    return { applied: enable, count: bodyParas.length };
  }

  _openWordCountModal() {
    if (!this.openModal || !this.config) return;
    const blks = this.config.blocks || [];
    const allTxt = blks.map((b) => b.text || "").join("\n");
    const cnCnt = (allTxt.match(/[\u4e00-\u9fa5]/g) || []).length;
    const enWords = (allTxt.match(/[A-Za-z0-9_]+/g) || []).length;
    const noSpace = allTxt.replace(/\s+/g, "").length;
    const withSpace = allTxt.replace(/\n/g, "").length;
    const paraCnt = blks.filter((b) => TEXT_FLOW_TYPES.has(b.type)).length;
    const tblCnt = blks.filter((b) => b.type === "table" || b.type === "report").length;
    const imgCnt = blks.filter((b) => b.type === "chart" || b.type === "shape").length;
    const secStat = this._computeSectionWordStats();
    const secHtml = secStat.sections.length
      ? `<div style="margin-top:10px;font-size:11.5px;font-weight:600;color:var(--text-secondary);margin-bottom:4px;">各章节篇幅分布（点击定位）</div>
         <div style="max-height:170px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;">
           <table class="doc-preview-tbl" style="margin:0;">
             <thead><tr><th>章节</th><th style="text-align:right;width:58px;">字数</th><th style="text-align:right;width:48px;">块数</th><th style="width:78px;">占比</th></tr></thead>
             <tbody>
               ${secStat.sections.map((s) => `
                 <tr data-wc-jump="${esc(s.blockId)}" style="cursor:pointer;" title="点击跳转至该章节">
                   <td style="padding-left:${s.level === 2 ? 16 : 6}px;">${esc(s.title.slice(0, 24))}</td>
                   <td class="mono" style="text-align:right;">${s.words}</td>
                   <td class="mono" style="text-align:right;color:var(--text-tertiary);">${s.blockCount}</td>
                   <td><div style="display:flex;align-items:center;gap:4px;"><div style="flex:1;height:5px;border-radius:3px;background:var(--bg-elevated);overflow:hidden;"><div style="width:${Math.min(100, s.pct)}%;height:100%;background:var(--accent);"></div></div><span class="mono" style="font-size:10.5px;">${s.pct}%</span></div></td>
                 </tr>`).join("")}
             </tbody>
           </table>
         </div>`
      : "";
    this.openModal(
      "字数与章节篇幅统计",
      `<table class="doc-preview-tbl"><tbody>
        <tr><td>总字数（中文 + 英文词）</td><td class="mono" style="text-align:right;font-weight:700;">${cnCnt + enWords}</td></tr>
        <tr><td>中文字数</td><td class="mono" style="text-align:right;">${cnCnt}</td></tr>
        <tr><td>英文词 / 数字串</td><td class="mono" style="text-align:right;">${enWords}</td></tr>
        <tr><td>字符数（不含空格）</td><td class="mono" style="text-align:right;">${noSpace}</td></tr>
        <tr><td>字符数（含空格）</td><td class="mono" style="text-align:right;">${withSpace}</td></tr>
        <tr><td>段落 / 标题数</td><td class="mono" style="text-align:right;">${paraCnt}</td></tr>
        <tr><td>表格与嵌入表单数</td><td class="mono" style="text-align:right;">${tblCnt}</td></tr>
        <tr><td>图片 / 图表 / 形状数</td><td class="mono" style="text-align:right;">${imgCnt}</td></tr>
        <tr><td>当前页数</td><td class="mono" style="text-align:right;">${this._totalPages || 1}</td></tr>
      </tbody></table>${secHtml}`,
      `<button type="button" class="btn btn-primary" id="wcOk">关闭</button>`
    );
    document.getElementById("wcOk")?.addEventListener("click", () => this.closeModal?.());
    document.querySelectorAll("[data-wc-jump]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const bid = tr.dataset.wcJump;
        this.closeModal?.();
        const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(bid)}"]`);
        if (el) {
          this.selectedBlockId = bid;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          this._placeCaretInFlowNode(el, false);
          this.renderProps();
        }
      });
    });
  }

  async _openVersionDiffModal() {
    if (!this.openModal || !this.currentDoc) return;
    try {
      const vers = await api.listVersions("document", this.currentDoc.id);
      if (!vers?.length) { showToast("暂无历史保存版本可供对比，请先保存一次文档", "info"); return; }
      const v0 = vers[0];
      const oldBlocks = (v0.snapshot?.blocks || []).map((b) => String(b.text || "")).filter(Boolean);
      const curBlocks = (this.config?.blocks || []).map((b) => String(b.text || "")).filter(Boolean);
      const oldSet = new Set(oldBlocks);
      const curSet = new Set(curBlocks);
      const rows = [];
      curBlocks.forEach((line) => {
        rows.push(oldSet.has(line)
          ? `<div style="padding:3px 6px;color:var(--text-secondary);">${esc(line)}</div>`
          : `<div style="padding:3px 6px;background:rgba(34,197,94,0.12);color:#15803D;">+ ${esc(line)}</div>`);
      });
      oldBlocks.forEach((line) => {
        if (!curSet.has(line)) rows.push(`<div style="padding:3px 6px;background:rgba(239,68,68,0.1);color:#DC2626;text-decoration:line-through;">- ${esc(line)}</div>`);
      });
      this.openModal(
        `版本比较（当前 vs 最近历史 v${v0.version_no || v0.id}）`,
        `<div style="max-height:360px;overflow:auto;font-size:12px;border:1px solid var(--border-color);border-radius:4px;">${rows.join("") || '<div style="padding:12px;color:var(--text-tertiary);">两版本正文完全一致</div>'}</div>`,
        `<button type="button" class="btn btn-primary" id="vdOk">关闭</button>`
      );
      document.getElementById("vdOk")?.addEventListener("click", () => this.closeModal?.());
    } catch (err) {
      showToast(err.message || "获取历史版本失败", "danger");
    }
  }

  _toggleReadAloud() {
    if (!("speechSynthesis" in window)) { showToast("当前浏览器不支持语音朗读", "danger"); return; }
    if (window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      document.getElementById("btnDocSpeak")?.classList.remove("btn-active");
      showToast("已停止朗读", "info");
      return;
    }
    const selTxt = window.getSelection()?.toString()?.trim();
    const txt = selTxt || (this.config?.blocks || []).map((b) => b.text || "").join("。").trim();
    if (!txt) { showToast("暂无可朗读的正文内容", "info"); return; }
    const u = new SpeechSynthesisUtterance(txt.slice(0, 4000));
    u.lang = "zh-CN";
    u.onend = () => document.getElementById("btnDocSpeak")?.classList.remove("btn-active");
    document.getElementById("btnDocSpeak")?.classList.add("btn-active");
    window.speechSynthesis.speak(u);
    showToast("开始语音朗读（再次点击停止）", "info");
  }

  _deleteSelectedComments() {
    const blk = this.selectedBlock;
    if (!blk || !Array.isArray(blk.comments) || !blk.comments.length) { showToast("当前对象没有批注", "info"); return; }
    this._pushUndo();
    delete blk.comments;
    this.renderStage();
    this._renderCommentsPanel();
    showToast("已删除当前对象全部批注", "ok");
  }

  _openAllCommentsPaneModal() {
    const bTab = document.querySelector('#docLeftTabGroup [data-doc-ltab="blocks"]');
    document.getElementById("docDesignerShell")?.classList.remove("hide-left");
    const chkL = document.getElementById("chkDocToggleLeft");
    if (chkL) chkL.checked = true;
    bTab?.click();
    const sec = document.getElementById("docSecComments");
    if (sec) {
      sec.open = true;
      this._renderCommentsPanel();
      sec.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  _jumpComment(dir) {
    const list = (this.config?.blocks || []).filter((b) => Array.isArray(b.comments) && b.comments.length);
    if (!list.length) { showToast("当前文档暂无审阅批注", "info"); return; }
    this._cmtCursor = (this._cmtCursor + dir + list.length) % list.length;
    const target = list[this._cmtCursor];
    const el = this._getSurface()?.querySelector(`[data-blk-id="${CSS.escape(target.id)}"]`);
    if (el) {
      this._selectDocBlockVisual(document.getElementById("docStageViewport"), target.id);
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      this._openCommentModal(target.id);
    }
  }

  _resolveAllRevisions(accept) {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法处理修订", "warn"); return; }
    const hasRevHtml = (s) => typeof s === "string" && (s.includes("doc-rev-ins") || s.includes("doc-rev-del"));
    const revBlocks = (this.config.blocks || []).filter((b) => hasRevHtml(b.html));
    const revTableCells = [];
    (this.config.blocks || []).forEach((b) => {
      if (b.type === "table" && b.staticGrid?.cells && typeof b.staticGrid.cells === "object") {
        Object.entries(b.staticGrid.cells).forEach(([k, cell]) => {
          if (cell && (hasRevHtml(cell.html) || hasRevHtml(cell.display) || hasRevHtml(cell.value) || hasRevHtml(cell.text))) {
            revTableCells.push({ cell, key: k });
          }
        });
      }
    });
    const totalCount = revBlocks.length + revTableCells.length;
    if (!totalCount) {
      showToast("当前文档暂无待处理修订痕迹", "info");
      return;
    }
    const cleanRevHtml = (rawHtml) => {
      const div = document.createElement("div");
      div.innerHTML = rawHtml;
      if (accept) {
        div.querySelectorAll("del.doc-rev-del").forEach((n) => n.remove());
        div.querySelectorAll("ins.doc-rev-ins").forEach((n) => n.replaceWith(...n.childNodes));
      } else {
        div.querySelectorAll("ins.doc-rev-ins").forEach((n) => n.remove());
        div.querySelectorAll("del.doc-rev-del").forEach((n) => n.replaceWith(...n.childNodes));
      }
      return div.innerHTML;
    };
    const doResolve = () => {
      let changed = 0;
      this._pushUndo();
      revBlocks.forEach((b) => {
        const cleanedHtml = cleanRevHtml(b.html);
        b.text = htmlToPlainText(cleanedHtml);
        if (/<(?:b|strong|i|em|u|s|strike|span|font|a|sup|sub|mark|br)\b/i.test(cleanedHtml)) {
          b.html = cleanedHtml;
        } else {
          delete b.html;
        }
        changed++;
      });
      revTableCells.forEach(({ cell }) => {
        const srcHtml = hasRevHtml(cell.html) ? cell.html : (hasRevHtml(cell.display) ? cell.display : (cell.value || cell.text || ""));
        const cleanedHtml = cleanRevHtml(srcHtml);
        const plainTxt = htmlToPlainText(cleanedHtml);
        cell.display = plainTxt;
        cell.value = plainTxt;
        if ("text" in cell) cell.text = plainTxt;
        if (/<(?:b|strong|i|em|u|s|strike|span|font|a|sup|sub|mark|br)\b/i.test(cleanedHtml)) {
          cell.html = cleanedHtml;
        } else {
          delete cell.html;
        }
        changed++;
      });
      this.renderStage();
      showToast(`已${accept ? "接受" : "拒绝"} ${changed} 处修订`, "ok");
    };
    if (this.ctx?.confirmDanger) {
      this.ctx.confirmDanger(`${accept ? "接受" : "拒绝"}全部修订`, `确认${accept ? "接受" : "拒绝"}文档中的 ${totalCount} 处修订？`, doResolve);
    } else {
      doResolve();
    }
  }

  _convertDocScript(toTrad) {
    if (!this.config) return;
    if (this.locked) { showToast("当前文档已锁定，无法执行繁简转换", "warn"); return; }
    this._pushUndo();
    const sel = window.getSelection();
    const surface = this._getSurface();
    if (sel && sel.rangeCount && !sel.isCollapsed && surface?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const txt = sel.toString();
      document.execCommand("insertText", false, convertChineseScript(txt, toTrad));
      this._syncBlocksFromSurface(surface);
      showToast(`已将选中文字转为${toTrad ? "繁体" : "简体"}`, "ok");
      return;
    }
    (this.config.blocks || []).forEach((b) => {
      if (b.text) b.text = convertChineseScript(b.text, toTrad);
      if (b.html) {
        const div = document.createElement("div");
        div.innerHTML = b.html;
        const w = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
        let tn;
        while ((tn = w.nextNode())) tn.nodeValue = convertChineseScript(tn.nodeValue, toTrad);
        b.html = div.innerHTML;
      }
    });
    this.renderStage();
    showToast(`已将全文转为${toTrad ? "繁体中文" : "简体中文"}`, "ok");
  }

  /** 为代码块生成带行号与安全 HTML 转义的语法着色片段 */
  _highlightCodeHtml(code, lang = "python") {
    const kwSets = {
      python: /\b(def|class|return|if|elif|else|for|while|in|import|from|as|with|try|except|True|False|None|and|or|not|pass|lambda|async|await)\b/g,
      sql: /\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|ON|GROUP|BY|ORDER|HAVING|LIMIT|AS|AND|OR|NOT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|COUNT|SUM|AVG|MAX|MIN)\b/gi,
      javascript: /\b(const|let|var|function|return|if|else|for|while|switch|case|break|import|export|from|default|async|await|class|new|true|false|null|undefined)\b/g,
      bash: /\b(if|then|else|fi|for|do|done|echo|export|cd|ls|grep|cat|python|node|git)\b/g,
      json: /("(?:[^"\\]|\\.)*")(?=\s*:)/g,
    };
    const kwRe = kwSets[lang] || kwSets.python;
    const lines = String(code || "").split("\n");
    return lines.map((line, i) => {
      let safe = esc(line);
      // 先高亮行尾注释，再高亮字符串、数字和关键字（避开已插入标签）
      const tokens = [];
      const hold = (htmlSeg) => {
        const idx = tokens.length;
        tokens.push(htmlSeg);
        return `\u0001${idx}\u0002`;
      };
      safe = safe.replace(/(#.*$|\/\/.*$|--.*$)/g, (m) => hold(`<span style="color:#64748B;font-style:italic;">${m}</span>`));
      safe = safe.replace(/('[^']*'|"[^"]*")/g, (m) => hold(`<span style="color:#86EFAC;">${m}</span>`));
      safe = safe.replace(kwRe, (m) => hold(`<span style="color:#93C5FD;font-weight:600;">${m}</span>`));
      safe = safe.replace(/\b(\d+(?:\.\d+)?)\b/g, (m) => hold(`<span style="color:#FDE047;">${m}</span>`));
      safe = safe.replace(/\u0001(\d+)\u0002/g, (_, idx) => tokens[Number(idx)] || "");
      const ln = String(i + 1).padStart(2, " ");
      return `<span style="display:inline-block;width:24px;color:#475569;user-select:none;margin-right:8px;">${ln}</span>${safe || " "}`;
    }).join("\n");
  }

  /** 重新采集全文标题块对应的真实物理页码并刷新目录显示 */
  _refreshTocPages(tocId) {
    if (!this.config) return;
    const toc = (this.config.blocks || []).find((b) => b.id === tocId || b.type === "toc_preview");
    if (!toc) return;
    if (toc.tocKind === "figure" || /图表目录/.test(String(toc.title || "").replace(/\s+/g, ""))) {
      const surface = this._getSurface();
      const geom = this._getLayoutGeometry(this.config.page);
      const stride = geom.stride || (this._resolvePageMetrics(this.config.page).minHPx + 20);
      const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
      const figItems = [];
      (this.config.blocks || []).forEach((b) => {
        if (!["chart", "image", "table"].includes(b.type)) return;
        const cap = String(b.caption || b.title || "").trim();
        if (!cap) return;
        const el = surface?.querySelector(`[data-blk-id="${CSS.escape(b.id)}"]`);
        const pNo = el ? startNo + Math.max(0, Math.floor(el.offsetTop / Math.max(1, stride))) : startNo;
        figItems.push({ id: b.id, text: cap, level: 1, page: pNo });
      });
      toc.items = figItems;
      this.renderStage();
      showToast(`已刷新图表目录（共 ${figItems.length} 项）`, "ok");
      return;
    }
    const surface = this._getSurface();
    const geom = this._getLayoutGeometry(this.config.page);
    const stride = geom.stride || (this._resolvePageMetrics(this.config.page).minHPx + 20);
    const startNo = Math.max(1, Number(this.config.page?.pageNumberStart || 1));
    const maxL = Number(toc.maxLevel || 3);
    const pageMap = {};
    const items = [];
    (this.config.blocks || []).forEach((b) => {
      if (b.type !== "heading" || !b.text || Number(b.level || 1) > maxL) return;
      const el = surface?.querySelector(`[data-blk-id="${CSS.escape(b.id)}"]`);
      const pNo = el ? startNo + Math.max(0, Math.floor(el.offsetTop / Math.max(1, stride))) : startNo;
      pageMap[b.id] = pNo;
      items.push(b.text);
    });
    toc._pageMap = pageMap;
    toc.items = items;
    this.renderStage();
    showToast(`已更新目录与 ${items.length} 条页码`, "ok");
  }

  /** 邮件合并批量导出 (ZIP) 弹窗 */
  _openMailMergeModal() {
    if (!this.currentDoc || !this.openModal) {
      showToast("请先打开一个文档模板", "info");
      return;
    }
    const dsList = this.datasets || [];
    if (!dsList.length) {
      showToast("当前暂无可用数据集，请先配置数据源与数据集", "info");
      return;
    }
    const dsOpts = dsList.map((d) => `<option value="${esc(d.code)}">${esc(d.name)} (${esc(d.code)})</option>`).join("");
    const bodyHtml = `
      <div class="prop-row"><label>选择驱动数据集</label><select class="ctrl-select" id="mmDsCode">${dsOpts}</select></div>
      <div class="prop-row prop-row-2">
        <div><label>单份导出格式</label><select class="ctrl-select" id="mmFmt">
          <option value="docx">Word (.docx)</option>
          <option value="pdf">PDF (.pdf)</option>
        </select></div>
        <div><label>最大生成份数</label><input type="number" class="ctrl-input mono" id="mmLimit" value="20" min="1" max="200" /></div>
      </div>
      <div class="prop-row"><label>文件名字段（可选）</label><input class="ctrl-input mono" id="mmNameField" placeholder="例如 name / order_no" /></div>`;
    const footHtml = `
      <button type="button" class="btn" id="mmCancel">取消</button>
      <button type="button" class="btn btn-primary" id="mmRun">生成并下载 ZIP</button>`;
    this.openModal("邮件合并批量导出 (ZIP)", bodyHtml, footHtml);
    document.getElementById("mmCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("mmRun")?.addEventListener("click", async () => {
      const dataset_code = document.getElementById("mmDsCode")?.value || "";
      const fmt = document.getElementById("mmFmt")?.value || "docx";
      const limit = Math.max(1, Math.min(200, Number(document.getElementById("mmLimit")?.value) || 20));
      const filename_field = (document.getElementById("mmNameField")?.value || "").trim();
      if (!dataset_code) return;
      this._flushAllDomEditsToModel();
      try {
        showToast("正在批量合成文档打包 ZIP...", "info");
        const blob = await api.mailMergeDocument(this.currentDoc.id, {
          dataset_code,
          fmt,
          limit,
          filename_field,
          config: this.config,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${this.currentDoc.code || "mail_merge"}_batch.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        this.closeModal?.();
        showToast("邮件合并 ZIP 已导出下载", "ok");
      } catch (err) {
        showToast(err.message || "邮件合并导出失败", "danger");
      }
    });
  }

  /** 重新拉取数据源/数据集列表并更新左栏树 */
  async refreshCatalog() {
    await this.reloadLists();
  }

  /** 收集当前文档所引用的全部数据集编码清单 */
  _collectUsedDatasets() {
    const out = new Set();
    const scan = (s) => {
      if (typeof s !== "string") return;
      const re = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\.|(?:\(|\}))/g;
      let m;
      while ((m = re.exec(s)) !== null) {
        if (!m[1].startsWith("_")) out.add(m[1]);
      }
    };
    (this.config?.blocks || []).forEach((b) => {
      if (b.datasetCode) out.add(b.datasetCode);
      scan(b.text);
      scan(b.expr);
      (b.items || []).forEach((it) => scan(it?.expr));
    });
    return [...out];
  }

  /** 文档「绑定总览」弹窗：列出所有引用数据块与数据集，支持一键同步刷新或换源 */
  _openBindingOverviewModal() {
    if (!this.config || !this.openModal) return;
    const rows = [];
    const scanStr = (s) => {
      const ds = new Set();
      if (typeof s !== "string") return ds;
      const re = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\.|(?:\(|\}))/g;
      let m;
      while ((m = re.exec(s)) !== null) {
        if (!m[1].startsWith("_")) ds.add(m[1]);
      }
      return ds;
    };
    (this.config.blocks || []).forEach((b, idx) => {
      const codes = new Set();
      if (b.datasetCode) codes.add(b.datasetCode);
      scanStr(b.text).forEach((c) => codes.add(c));
      scanStr(b.expr).forEach((c) => codes.add(c));
      (b.items || []).forEach((it) => scanStr(it?.expr).forEach((c) => codes.add(c)));
      if (codes.size) {
        const preview = String(b.title || b.text || b.expr || b.type || "").slice(0, 42);
        rows.push(`<tr>
          <td class="mono">#${idx + 1} [${esc(b.type)}]</td>
          <td class="mono" style="color:var(--accent);font-weight:600;">${esc([...codes].join(", "))}</td>
          <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(preview)}</td>
        </tr>`);
      }
    });
    const body = `<div class="table-wrap" style="max-height:280px;border:1px solid var(--border-subtle);">
      <table class="data-table">
        <thead><tr><th style="width:110px;">位置</th><th style="width:140px;">数据集</th><th>绑定表达式/标题</th></tr></thead>
        <tbody>${rows.join("") || `<tr><td colspan="3" class="empty-cell">当前文档暂无数据绑定</td></tr>`}</tbody>
      </table>
    </div>`;
    const foot = `
      <button type="button" class="btn" id="boRebind">一键换源</button>
      <button type="button" class="btn btn-primary" id="boLiveRefresh">刷新真数据预览</button>
      <button type="button" class="btn" id="boClose">关闭</button>`;
    this.openModal("文档数据绑定总览", body, foot, { wide: true });
    document.getElementById("boClose")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("boRebind")?.addEventListener("click", () => {
      this.closeModal?.();
      this.onRebindDataset?.(this.currentDoc?.id, this._collectUsedDatasets(), async (res) => {
        if (res?.config) {
          this.config = this._normalizeConfig(res.config);
          this.currentDoc.config = this.config;
          this.renderAll();
        }
      });
    });
    document.getElementById("boLiveRefresh")?.addEventListener("click", async () => {
      this.closeModal?.();
      this.liveDataPreview = false;
      await this._toggleDocLiveDataPreview();
    });
  }

  /** 切换设计态文档「真数据」预览（仅展示渲染结果，不覆盖原模板表达式，关停即恢复可编辑） */
  async _toggleDocLiveDataPreview() {
    if (!this.currentDoc || !this.config) return;
    if (this.liveDataPreview) {
      this.liveDataPreview = false;
      this.docDisplayMode = "semantic";
      this._liveBlockTextMap.clear();
      this._liveKpiMap?.clear();
      this._liveTableMap?.clear();
      document.querySelectorAll("#docDispModeSeg [data-doc-disp]").forEach((b) => b.classList.toggle("active", b.dataset.docDisp === "semantic"));
      this._renderLeftSidebar();
      this.renderStage();
      showToast("已切回文档语义编辑态", "info");
      return;
    }
    this._flushAllDomEditsToModel();
    try {
      const rendered = await api.renderDocument(this.currentDoc.id, {}, this.config);
      this._liveBlockTextMap = new Map();
      this._liveKpiMap = new Map();
      this._liveTableMap = new Map();
      (rendered.blocks || []).forEach((rb) => {
        if (rb.type === "kpi" && Array.isArray(rb.items)) {
          this._liveKpiMap.set(rb.id, rb.items);
        } else if (rb.type === "table" && Array.isArray(rb.rows)) {
          this._liveTableMap.set(rb.id, rb);
        } else if (rb.text !== undefined || rb.html || rb.richHtml) {
          const rHtml = rb.html || rb.richHtml;
          this._liveBlockTextMap.set(rb.id, rHtml ? rHtml : esc(String(rb.text || "")).replace(/\n/g, "<br>"));
        }
      });
      this.liveDataPreview = true;
      this.docDisplayMode = "live";
      document.querySelectorAll("#docDispModeSeg [data-doc-disp]").forEach((b) => b.classList.toggle("active", b.dataset.docDisp === "live"));
      this._renderLeftSidebar();
      this.renderStage();
      showToast("已切换至真数据样例预览（只读展示，切回语义/公式可继续编辑）", "ok");
    } catch (err) {
      showToast(err.message || "真数据预览渲染失败", "danger");
    }
  }

  /** 切换文档设计器左右分屏实时预览 */
  toggleSplitLivePreview() {
    const stage = document.getElementById("docStageViewport");
    const btn = document.getElementById("btnDocSplitPreview");
    if (!stage) return;
    if (this._docSplitLiveOn) {
      this._docSplitLiveOn = false;
      btn?.classList.remove("btn-active");
      clearTimeout(this._docSplitTimer);
      const splitHost = document.getElementById("docSplitLiveHost");
      if (splitHost && splitHost.parentElement) {
        splitHost.parentElement.insertBefore(stage, splitHost);
        splitHost.remove();
      }
      return;
    }
    this._docSplitLiveOn = true;
    btn?.classList.add("btn-active");
    const parent = stage.parentElement;
    if (!parent) return;
    const splitHost = document.createElement("div");
    splitHost.id = "docSplitLiveHost";
    splitHost.className = "designer-split-live";
    const editorWrap = document.createElement("div");
    editorWrap.className = "split-editor-wrap";
    parent.insertBefore(splitHost, stage);
    editorWrap.appendChild(stage);
    splitHost.appendChild(editorWrap);
    const pane = document.createElement("div");
    pane.id = "docSplitLivePane";
    pane.className = "split-live-pane";
    pane.innerHTML = `
      <div class="split-live-head">
        <span>文档实时预览 (500ms 自动同步)</span>
        <span style="display:inline-flex;gap:4px;">
          <button type="button" class="btn btn-xs" id="btnDocSplitRefresh">刷新</button>
          <button type="button" class="btn btn-xs btn-ghost" id="btnDocSplitClose">✕</button>
        </span>
      </div>
      <div class="split-live-body" id="docSplitLiveBody"><div style="color:#64748B;padding:12px;">渲染中...</div></div>`;
    splitHost.appendChild(pane);
    pane.querySelector("#btnDocSplitRefresh")?.addEventListener("click", () => this.refreshSplitLivePreview());
    pane.querySelector("#btnDocSplitClose")?.addEventListener("click", () => this.toggleSplitLivePreview());
    this.refreshSplitLivePreview();
    if (!this._docSplitHooked) {
      this._docSplitHooked = true;
      const origRenderStage = this.renderStage.bind(this);
      this.renderStage = (...args) => {
        const ret = origRenderStage(...args);
        if (this._docSplitLiveOn) {
          clearTimeout(this._docSplitTimer);
          this._docSplitTimer = setTimeout(() => this.refreshSplitLivePreview(), 500);
        }
        return ret;
      };
    }
  }

  /** 拉取高保真文档 HTML 渲染结果展示在右侧分屏 iframe（含图表、图片、形状与动态表单展开） */
  async refreshSplitLivePreview() {
    if (!this._docSplitLiveOn || !this.currentDoc) return;
    const body = document.getElementById("docSplitLiveBody");
    if (!body) return;
    try {
      this._flushAllDomEditsToModel();
      const res = await fetch(`/api/documents/${this.currentDoc.id}/export`, {
        method: "POST",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ format: "html", params: {}, config: this.config }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const htmlStr = await res.text();
      body.style.padding = "0";
      let iframe = body.querySelector("#docSplitFrame");
      if (!iframe) {
        body.innerHTML = `<iframe id="docSplitFrame" class="split-live-iframe" sandbox="allow-same-origin"></iframe>`;
        iframe = body.querySelector("#docSplitFrame");
      }
      if (iframe) iframe.srcdoc = htmlStr;
    } catch (err) {
      const safeErr = String(err?.message || err || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      body.innerHTML = `<div style="color:#DC2626;padding:8px;">实时预览失败：${safeErr}</div>`;
    }
  }

  /** 检查本文档的数据源有效性、字段存在性及单值/列表混用等绑定合规性 */
  async runDataHealthCheck() {
    if (!this.config || !this.openModal) return;
    if (!this.liveDataPreview) this._flushAllDomEditsToModel();
    const datasets = this.datasets || [];
    const dsMap = new Map(datasets.map((d) => [d.code, d]));
    const usedCodes = new Set();
    const dsLocMap = {};
    const issues = [];
    const exprRe = /=RMBUPPER\(#\{[^}]+\}\)|#\{[^}]+\}/gi;
    const recordDsLoc = (code, bid) => {
      if (!code) return;
      usedCodes.add(code);
      if (!dsLocMap[code] && bid) dsLocMap[code] = { blockId: bid };
    };

    const blocks = this.config.blocks || [];
    blocks.forEach((blk, idx) => {
      const bid = blk.id;
      const bLabel = `${blk.type || "块"} #${idx + 1}${blk.title ? ` (${blk.title})` : ""}`;
      const loc = { blockId: bid };

      // 1. 动态表格块
      if (blk.type === "table") {
        if (blk.datasetCode) {
          recordDsLoc(blk.datasetCode, bid);
          const ds = dsMap.get(blk.datasetCode);
          if (!ds) {
            issues.push({
              level: "error",
              location: bLabel,
              category: "数据集不存在",
              message: `动态表格绑定的数据集「${blk.datasetCode}」不存在，请重新选择有效数据集。`,
              locate: loc,
            });
          } else {
            const cols = Array.isArray(blk.columns) ? blk.columns : [];
            if (!cols.length) {
              issues.push({
                level: "warn",
                location: bLabel,
                category: "表格未选列",
                message: `动态表格已绑定数据集「${ds.name}」，但未配置任何展示列。`,
                locate: loc,
              });
            } else {
              const fields = new Set(ds.fields || []);
              cols.forEach((col) => {
                const colKey = typeof col === "object" && col ? (col.field || col.key || "") : String(col || "");
                if (colKey && fields.size && !fields.has(colKey)) {
                  issues.push({
                    level: "error",
                    location: bLabel,
                    category: "字段不存在",
                    message: `表格列「${colKey}」不在数据集「${ds.name}」的字段列表中。`,
                    locate: loc,
                  });
                }
              });
            }
          }
        }
        // 静态网格行内 #{...} 检查（含同行单值/列表混用与多数据集冲突）
        if (Array.isArray(blk.rows)) {
          blk.rows.forEach((rowArr, ri) => {
            if (!Array.isArray(rowArr)) return;
            const listDs = new Set();
            let hasList = false;
            let hasScalar = false;
            rowArr.forEach((cellVal) => {
              const s = typeof cellVal === "object" && cellVal ? (cellVal.text || cellVal.html || "") : String(cellVal || "");
              const matches = s.match(exprRe) || [];
              matches.forEach((m) => {
                const p = parseBindExpr(m);
                if (p.kind !== "dataset") return;
                recordDsLoc(p.dsCode, bid);
                const ds = dsMap.get(p.dsCode);
                if (!ds) {
                  issues.push({ level: "error", location: `${bLabel} 第${ri + 1}行`, category: "数据集不存在", message: `表达式 ${m} 引用的数据集「${p.dsCode}」不存在。`, locate: loc });
                } else if (p.field && Array.isArray(ds.fields) && ds.fields.length && !ds.fields.includes(p.field)) {
                  issues.push({ level: "error", location: `${bLabel} 第${ri + 1}行`, category: "字段不存在", message: `表达式 ${m} 的字段「${p.field}」不在数据集「${ds.name}」中。`, locate: loc });
                }
                if (p.mode === "list" || p.mode === "group") {
                  hasList = true;
                  listDs.add(p.dsCode);
                } else {
                  hasScalar = true;
                }
              });
            });
            if (hasList && hasScalar) {
              issues.push({
                level: "error",
                location: `${bLabel} 第${ri + 1}行`,
                category: "单值与列表混用",
                message: `同一表格行同时混用了列表扩展字段与单值聚合字段，建议拆分到独立汇总行或统一模式。`,
                locate: loc,
              });
            }
            if (listDs.size > 1) {
              issues.push({
                level: "error",
                location: `${bLabel} 第${ri + 1}行`,
                category: "多数据集同行冲突",
                message: `同一表格行混用了多个数据集（${[...listDs].join(" / ")}）的列表字段，可能导致行数错位。`,
                locate: loc,
              });
            }
          });
        }
        return;
      }

      // 2. 内嵌图表块
      if (blk.type === "chart") {
        const dc = blk.dataConfig || {};
        const dsCode = blk.datasetCode || dc.datasetCode || "";
        if (!dsCode) {
          issues.push({ level: "error", location: bLabel, category: "未绑定数据集", message: "文档图表块尚未绑定数据集，请为其选择有效数据源。", locate: loc });
          return;
        }
        recordDsLoc(dsCode, bid);
        const ds = dsMap.get(dsCode);
        if (!ds) {
          issues.push({ level: "error", location: bLabel, category: "数据集不存在", message: `图表绑定的数据集「${dsCode}」不存在。`, locate: loc });
          return;
        }
        const fSet = new Set(ds.fields || []);
        const cType = blk.chartType || "bar";
        const xF = blk.xField || dc.xField || "";
        const yF = blk.yField || dc.yField || "";
        const vF = blk.valueField || dc.valueField || yF;
        if (["kpi", "gauge", "liquid"].includes(cType)) {
          if (!vF || (fSet.size && !fSet.has(vF))) {
            issues.push({ level: "error", location: bLabel, category: "数值字段缺失", message: `单值图表未选择有效的数值字段（当前：${vF || "空"}）。`, locate: loc });
          }
        } else {
          if (xF && fSet.size && !fSet.has(xF)) {
            issues.push({ level: "error", location: bLabel, category: "X轴字段不存在", message: `X轴字段「${xF}」不在数据集「${ds.name}」中。`, locate: loc });
          }
          if (yF && fSet.size && !fSet.has(yF)) {
            issues.push({ level: "error", location: bLabel, category: "Y轴字段不存在", message: `Y轴字段「${yF}」不在数据集「${ds.name}」中。`, locate: loc });
          }
          if (xF && yF && xF === yF) {
            issues.push({ level: "warn", location: bLabel, category: "X/Y轴字段重复", message: `X轴与Y轴同时绑定了字段「${xF}」，建议分别选择维度与指标字段。`, locate: loc });
          }
        }
        return;
      }

      // 3. 正文 / 标题 / 摘要 / KPI 等单值文本容器
      const texts = [];
      if (typeof blk.text === "string") texts.push(blk.text);
      if (typeof blk.html === "string") texts.push(blk.html);
      if (Array.isArray(blk.items)) {
        blk.items.forEach((it) => {
          if (typeof it === "string") texts.push(it);
          else if (it && typeof it === "object") {
            if (it.label) texts.push(String(it.label));
            if (it.value) texts.push(String(it.value));
          }
        });
      }
      const joined = texts.join(" ");
      const matches = joined.match(exprRe) || [];
      let blockListCnt = 0;
      let blockAggCnt = 0;
      const blockDs = new Set();
      matches.forEach((m) => {
        const p = parseBindExpr(m);
        if (p.kind !== "dataset") return;
        recordDsLoc(p.dsCode, bid);
        blockDs.add(p.dsCode);
        const ds = dsMap.get(p.dsCode);
        if (!ds) {
          issues.push({ level: "error", location: bLabel, category: "数据集不存在", message: `动态变量 ${m} 引用的数据集「${p.dsCode}」不存在，请双击重新选择。`, locate: loc });
        } else if (p.field && Array.isArray(ds.fields) && ds.fields.length && !ds.fields.includes(p.field)) {
          issues.push({ level: "error", location: bLabel, category: "字段不存在", message: `动态变量 ${m} 的字段「${p.field}」不在数据集「${ds.name}」中，请双击重新选择。`, locate: loc });
        }
        if (p.mode === "list" || p.mode === "group") {
          blockListCnt++;
          issues.push({
            level: "warn",
            location: bLabel,
            category: "单值区引用列表字段",
            message: `正文/KPI 单值容器内使用了明细字段 ${m}（运行时仅取首行），建议双击改为 SUM/AVG/FIRST 等单值聚合模式。`,
            locate: loc,
          });
        } else {
          blockAggCnt++;
        }
      });
      if (blockListCnt > 0 && blockAggCnt > 0 && blockDs.size > 1) {
        issues.push({
          level: "warn",
          location: bLabel,
          category: "单值与列表语义混用",
          message: `同一文档块内混用了多数据集（${[...blockDs].join(" / ")}）的明细字段与聚合指标，建议核实业务口径。`,
          locate: loc,
        });
      }
    });

    await runBindingDiagnosticsAndShow({
      openModal: this.openModal,
      closeModal: this.closeModal,
      title: `文档数据源健康检查 · ${this.currentDoc?.name || ""}`,
      usedDatasetCodes: [...usedCodes],
      datasets,
      activeScene: this.getActiveScene?.() || "",
      issues,
      datasetLocateMap: dsLocMap,
      onLocate: (it) => {
        const bid = it?.locate?.blockId;
        if (!bid) return;
        this.selectedBlockId = bid;
        const el =
          document.querySelector(`#docStageViewport [data-blk-id="${CSS.escape(bid)}"]`) ||
          document.querySelector(`#docStageViewport [data-bid="${CSS.escape(bid)}"]`) ||
          document.querySelector(`#docStageViewport [data-block-id="${CSS.escape(bid)}"]`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.classList.remove("hc-locate-pulse");
          void el.offsetWidth;
          el.classList.add("hc-locate-pulse");
          setTimeout(() => el.classList.remove("hc-locate-pulse"), 2000);
        }
        showToast(`已定位到：${it.location || "目标文档块"}`, "info");
      },
    });
  }

  /** 双击文档内嵌图表/通用组件块：弹出「基础属性 + 关联数据源」一体化配置框 */
  _openDocChartModal(blk) {
    if (!blk || !this.openModal) return;
    const datasets = this.datasets || [];
    const activeScene = this.getActiveScene?.() || "";
    const curW = blk.chartType === "donut" ? "pie" : blk.chartType || "bar";
    const st = blk.style || {};
    const unitPresets = ["", "%", "kW", "MW", "kWh", "万kWh", "万元", "tCO2", "℃", "V", "台", "次"];
    if (st.unit && !unitPresets.includes(st.unit)) unitPresets.push(st.unit);
    const wOpts = SHARED_BI_WIDGET_TYPES.map(
      (w) => `<option value="${esc(w.type)}" ${curW === w.type ? "selected" : ""}>${esc(t(w.labelKey) || w.fallback)}</option>`
    ).join("");

    const renderDyn = (wType, dsCode, autoPick = false) => {
      const ds = datasets.find((d) => d.code === dsCode);
      const fields = ds?.fields || [];
      const meta = ds?.field_meta || {};
      const smart = autoPick ? pickSmartDatasetFields(ds, wType) : {};
      const curX = autoPick ? (smart.xField || fields[0] || "") : (blk.xField || fields[0] || "");
      const curY = autoPick ? (smart.yField || fields[1] || fields[0] || "") : (blk.yField || fields[1] || fields[0] || "");
      const curY2 = autoPick ? (smart.yField2 || "") : (blk.yField2 || "");
      const curVal = autoPick ? (smart.valueField || fields[1] || fields[0] || "") : (blk.valueField || blk.yField || fields[1] || fields[0] || "");

      if (wType === "image") {
        const rawUrl = String(st.url || "");
        const isLocal = rawUrl.startsWith("data:image/");
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>图片来源</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input mono" id="docMdlUrl" value="${esc(isLocal ? "" : rawUrl)}" data-data-url="${isLocal ? esc(rawUrl) : ""}" placeholder="${isLocal ? "[已加载本地图片，可输入云端 URL 覆盖]" : "https://... 或点击右侧从本地加载"}" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-sm" id="btnDocMdlPickImg" title="从本地文件目录选择图片">📁 本地选择</button>
            <button type="button" class="btn btn-sm" id="btnDocMdlImgTx" title="裁剪 / 放大 / 缩小 / 旋转">✂ 裁剪/旋转</button>
            <button type="button" class="btn btn-sm btn-ghost" id="btnDocMdlClearImg" title="清空图片" style="padding:0 8px;">✕</button>
            <input type="file" id="docMdlImgFile" accept="image/*" style="display:none;" />
          </div>
          <label>预览</label>
          <div id="docMdlImgPreview" style="min-height:48px;max-height:110px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;gap:10px;padding:6px;background:var(--bg-subtle);overflow:hidden;">
            ${rawUrl ? `<img src="${esc(rawUrl)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${isLocal ? `本地图片 (${Math.max(1, Math.round(rawUrl.length * 0.75 / 1024))} KB)` : "云端 / 站内 URL"}</span>` : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`}
          </div>
        </div>`;
      }
      if (wType === "iframe") {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>资源 URL</label><input class="ctrl-input mono" id="docMdlUrl" value="${esc(st.url || "")}" placeholder="https://..." />
        </div>`;
      }
      if (["title", "marquee"].includes(wType)) {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>显示文本</label><input class="ctrl-input" id="docMdlText" value="${esc(st.text || blk.title || "")}" />
        </div>`;
      }
      if (["clock", "decoration"].includes(wType)) {
        return `<div style="font-size:12px;color:var(--text-tertiary);">该组件无需绑定数据集。</div>`;
      }
      let fHtml = "";
      if (["kpi", "gauge", "liquid"].includes(wType)) {
        fHtml = `
          <label>数值字段</label>
          <select class="ctrl-select" id="docMdlValField">${buildFieldSelectOptionsHtml(ds, curVal, false)}</select>
          <label>聚合方式</label>
          <select class="ctrl-select" id="docMdlAgg">
            ${[["sum", "求和 SUM"], ["avg", "均值 AVG"], ["max", "最大值 MAX"], ["min", "最小值 MIN"], ["count", "计数 COUNT"]]
              .map(([v, lbl]) => `<option value="${v}" ${(st.agg || "sum") === v ? "selected" : ""}>${lbl}</option>`).join("")}
          </select>
          <label>显示单位</label>
          <select class="ctrl-select" id="docMdlUnit">
            ${unitPresets.map((u) => `<option value="${esc(u)}" ${(st.unit || "") === u ? "selected" : ""}>${u ? esc(u) : "— 无单位 —"}</option>`).join("")}
          </select>
          ${["gauge", "liquid"].includes(wType) ? `<label>目标上限</label><input type="number" class="ctrl-input mono" id="docMdlMax" value="${Number(st.max || 100)}" />` : ""}
        `;
      } else if (wType === "table") {
        const curCols = autoPick ? fields.slice(0, 6) : (Array.isArray(blk.columns) && blk.columns.length ? blk.columns : fields.slice(0, 6));
        const colSet = new Set(curCols);
        fHtml = `
          <label style="align-self:start;padding-top:4px;">展示列</label>
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-xs" id="docMdlColsAll">全选</button>
              <button type="button" class="btn btn-xs" id="docMdlColsNone">清空</button>
            </div>
            <div class="ds-col-check-grid" id="docMdlColsGrid">
              ${fields.map((f) => {
                const lbl = meta[f]?.label && String(meta[f].label).trim();
                const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
                return `<label class="ds-col-check-item"><input type="checkbox" value="${esc(f)}" ${colSet.has(f) ? "checked" : ""} /><span>${esc(text)}</span></label>`;
              }).join("") || `<div style="font-size:12px;color:var(--text-tertiary);">请先选择数据集</div>`}
            </div>
          </div>
        `;
      } else {
        fHtml = `
          <label>维度/X轴</label>
          <select class="ctrl-select" id="docMdlXField">${buildFieldSelectOptionsHtml(ds, curX, false)}</select>
          <label>指标/Y轴</label>
          <select class="ctrl-select" id="docMdlYField">${buildFieldSelectOptionsHtml(ds, curY, false)}</select>
          ${["line", "scatter", "combo"].includes(wType) ? `<label>第二指标 Y2</label><select class="ctrl-select" id="docMdlYField2">${buildFieldSelectOptionsHtml(ds, curY2, true, "— 不启用 —")}</select>` : ""}
        `;
      }
      return `
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>数据集</label>
          <select class="ctrl-select" id="docMdlDs">${buildDatasetSelectOptionsHtml(datasets, dsCode, activeScene, true)}</select>
          ${fHtml}
        </div>
      `;
    };

    const bodyHtml = `
      <div>
        <div class="mdl-tab-bar">
          <button type="button" class="mdl-tab-btn active" data-mdl-tab="props">基础属性</button>
          <button type="button" class="mdl-tab-btn" data-mdl-tab="data">关联数据源</button>
        </div>
        <div data-mdl-pane="props">
          <div class="prop-grid" style="grid-template-columns:86px 1fr;">
            <label>组件标题</label>
            <input class="ctrl-input" id="docMdlTitle" value="${esc(blk.title || "")}" />
            <label>控件类型</label>
            <select class="ctrl-select" id="docMdlType">${wOpts}</select>
            <label>文字环绕</label>
            <select class="ctrl-select" id="docMdlLayout">
              ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${(blk.layoutMode || "inline") === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
            </select>
            <label>对齐 / 旋转</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="docMdlAlign">
                <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
                <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
                <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
              </select>
              <select class="ctrl-select" id="docMdlRotate">
                ${[0, 90, 180, 270].map((a) => `<option value="${a}" ${Number(blk.rotate || 0) === a ? "selected" : ""}>${a}°</option>`).join("")}
              </select>
            </div>
            <label>宽 / 高(px)</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="docMdlW" value="${Number(blk.w || 0)}" placeholder="0=自动" />
              <input type="number" class="ctrl-input mono" id="docMdlH" value="${Number(blk.height || 220)}" />
            </div>
            <label>自动图注</label>
            <select class="ctrl-select" id="docMdlCaption">
              <option value="0" ${!blk.autoCaption ? "selected" : ""}>关闭</option>
              <option value="1" ${blk.autoCaption ? "selected" : ""}>开启</option>
            </select>
          </div>
        </div>
        <div data-mdl-pane="data" style="display:none;">
          <div id="docMdlDynArea">${renderDyn(curW, blk.datasetCode || "", false)}</div>
        </div>
      </div>
    `;
    this.openModal(
      `编辑组件属性与数据源 · ${blk.title || curW}`,
      bodyHtml,
      `<button type="button" class="btn" id="docMdlCancel">取消</button><button type="button" class="btn btn-primary" id="docMdlOk">应用</button>`
    );
    bindModalTabs(document.getElementById("modalBody") || document);

    const dynArea = document.getElementById("docMdlDynArea");
    const typeSel = document.getElementById("docMdlType");
    const bindDyn = () => {
      document.getElementById("docMdlDs")?.addEventListener("change", (e) => {
        if (dynArea) {
          dynArea.innerHTML = renderDyn(typeSel?.value || curW, e.target.value, true);
          bindDyn();
        }
      });
      document.getElementById("docMdlColsAll")?.addEventListener("click", () => {
        document.querySelectorAll('#docMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = true; });
      });
      document.getElementById("docMdlColsNone")?.addEventListener("click", () => {
        document.querySelectorAll('#docMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = false; });
      });
      const urlInp = document.getElementById("docMdlUrl");
      const fileInp = document.getElementById("docMdlImgFile");
      const prevBox = document.getElementById("docMdlImgPreview");
      const syncImgPrev = (src, label) => {
        if (!prevBox) return;
        prevBox.innerHTML = src
          ? `<img src="${esc(src)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${esc(label || "")}</span>`
          : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`;
      };
      document.getElementById("btnDocMdlPickImg")?.addEventListener("click", () => fileInp?.click());
      document.getElementById("btnDocMdlImgTx")?.addEventListener("click", () => {
        const curU = (urlInp?.dataset?.dataUrl || urlInp?.value || blk.style?.url || "").trim();
        blk.style = blk.style || {};
        if (curU) blk.style.url = curU;
        this._openImageCropModal(blk);
      });
      document.getElementById("btnDocMdlClearImg")?.addEventListener("click", () => {
        if (urlInp) { urlInp.value = ""; urlInp.dataset.dataUrl = ""; urlInp.placeholder = "https://... 或点击右侧从本地加载"; }
        syncImgPrev("", "");
      });
      urlInp?.addEventListener("input", () => {
        if (urlInp.dataset.dataUrl) urlInp.dataset.dataUrl = "";
        const v = urlInp.value.trim();
        syncImgPrev(v, v ? "云端 / 站内 URL" : "");
      });
      fileInp?.addEventListener("change", (ev) => {
        const f = ev.target.files?.[0];
        if (!f) return;
        if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          if (urlInp) {
            urlInp.value = "";
            urlInp.dataset.dataUrl = dataUrl;
            urlInp.placeholder = `[本地图片] ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
          }
          syncImgPrev(dataUrl, `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`);
          showToast(`已从本地加载 ${f.name}`, "ok");
        };
        reader.readAsDataURL(f);
        ev.target.value = "";
      });
    };
    bindDyn();
    typeSel?.addEventListener("change", () => {
      const curDs = document.getElementById("docMdlDs")?.value || blk.datasetCode || "";
      if (dynArea) {
        dynArea.innerHTML = renderDyn(typeSel.value, curDs, false);
        bindDyn();
      }
    });

    document.getElementById("docMdlCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docMdlOk")?.addEventListener("click", async () => {
      this._pushUndo?.();
      const nextType = typeSel?.value || curW;
      blk.title = document.getElementById("docMdlTitle")?.value ?? blk.title;
      blk.chartType = nextType;
      blk.layoutMode = document.getElementById("docMdlLayout")?.value || "inline";
      blk.align = document.getElementById("docMdlAlign")?.value || "left";
      blk.rotate = Number(document.getElementById("docMdlRotate")?.value || 0);
      blk.w = Math.max(0, Number(document.getElementById("docMdlW")?.value || 0));
      blk.height = Math.max(64, Number(document.getElementById("docMdlH")?.value || 220));
      blk.autoCaption = document.getElementById("docMdlCaption")?.value === "1";
      blk.style = blk.style || {};
      if (["image", "iframe"].includes(nextType)) {
        const urlEl = document.getElementById("docMdlUrl");
        const nextUrl = (urlEl?.dataset?.dataUrl || urlEl?.value || "").trim();
        const urlChanged = nextUrl !== String(blk.style.url || "");
        blk.style.url = nextUrl;
        if (nextType === "image" && nextUrl && (urlChanged || !blk.style.naturalWidth)) {
          delete blk.style.naturalWidth;
          delete blk.style.naturalHeight;
          await this._applyDocImageBoxSize(blk, false);
        }
      } else if (["title", "marquee"].includes(nextType)) {
        blk.style.text = document.getElementById("docMdlText")?.value ?? "";
      } else if (!["clock", "decoration"].includes(nextType)) {
        const nextDs = document.getElementById("docMdlDs")?.value || "";
        if (!nextDs) { showToast("请先选择有效数据集", "err"); return; }
        blk.datasetCode = nextDs;
        if (["kpi", "gauge", "liquid"].includes(nextType)) {
          blk.valueField = document.getElementById("docMdlValField")?.value || "";
          blk.yField = blk.valueField;
          blk.style.agg = document.getElementById("docMdlAgg")?.value || "sum";
          blk.style.unit = document.getElementById("docMdlUnit")?.value ?? "";
          const maxEl = document.getElementById("docMdlMax");
          if (maxEl) blk.style.max = Number(maxEl.value) || 100;
        } else if (nextType === "table") {
          const checked = [...document.querySelectorAll('#docMdlColsGrid input[type="checkbox"]:checked')].map((c) => c.value);
          if (!checked.length) { showToast("请至少勾选 1 个展示列", "err"); return; }
          blk.columns = checked;
        } else {
          blk.xField = document.getElementById("docMdlXField")?.value || "";
          blk.yField = document.getElementById("docMdlYField")?.value || "";
          const y2El = document.getElementById("docMdlYField2");
          if (y2El) blk.yField2 = y2El.value || "";
        }
      }
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
      showToast("组件属性与数据源已更新", "ok");
    });
  }

  /** 双击或右键「编辑单元格内嵌组件」：与正文组件保持一致的双页签属性与数据源配置（含图片本地加载） */
  _openDocCellWidgetModal(bid, r, c) {
    const blk = (this.config?.blocks || []).find((b) => b.id === bid);
    if (!blk?.staticGrid || !this.openModal) return;
    const m = this._resolveStblMasterCell(blk.staticGrid, r, c);
    const cell = blk.staticGrid.cells?.[`${m.r},${m.c}`];
    const cw = cell?.widget;
    if (!cw) return;

    const datasets = this.datasets || [];
    const activeScene = this.getActiveScene?.() || "";
    const curW = cw.chartType === "donut" ? "pie" : cw.chartType || "bar";
    const st = cw.style || {};
    const unitPresets = ["", "%", "元", "万元", "亿元", "kW", "MW", "kWh", "MWh", "℃", "V", "A", "Hz", "人", "次", "台", "ms"];
    const wOpts = SHARED_BI_WIDGET_TYPES
      .map((w) => `<option value="${w.type}" ${curW === w.type ? "selected" : ""}>${esc(t(w.labelKey) || w.fallback)}</option>`)
      .join("");

    const renderDyn = (wType, dsCode, autoPick = false) => {
      const ds = datasets.find((d) => d.code === dsCode);
      const fields = ds?.fields || [];
      const meta = ds?.field_meta || {};
      const smart = autoPick ? pickSmartDatasetFields(ds, wType) : {};
      const curX = autoPick ? (smart.xField || fields[0] || "") : (cw.xField || fields[0] || "");
      const curY = autoPick ? (smart.yField || fields[1] || fields[0] || "") : (cw.yField || fields[1] || fields[0] || "");
      const curY2 = autoPick ? (smart.yField2 || "") : (cw.yField2 || "");
      const curVal = autoPick ? (smart.valueField || fields[1] || fields[0] || "") : (cw.valueField || cw.yField || fields[1] || fields[0] || "");

      if (wType === "image") {
        const rawUrl = String(st.url || "");
        const isLocal = rawUrl.startsWith("data:image/");
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>图片来源</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input mono" id="docCwUrl" value="${esc(isLocal ? "" : rawUrl)}" data-data-url="${isLocal ? esc(rawUrl) : ""}" placeholder="${isLocal ? "[已加载本地图片，可输入云端 URL 覆盖]" : "https://... 或点击右侧从本地加载"}" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-sm" id="btnDocCwPickImg" title="从本地文件目录选择图片">📁 本地选择</button>
            <button type="button" class="btn btn-sm" id="btnDocCwImgTx" title="裁剪 / 放大 / 缩小 / 旋转">✂ 裁剪/旋转</button>
            <button type="button" class="btn btn-sm btn-ghost" id="btnDocCwClearImg" title="清空图片" style="padding:0 8px;">✕</button>
            <input type="file" id="docCwImgFile" accept="image/*" style="display:none;" />
          </div>
          <label>预览</label>
          <div id="docCwImgPreview" style="min-height:48px;max-height:110px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;gap:10px;padding:6px;background:var(--bg-subtle);overflow:hidden;">
            ${rawUrl ? `<img src="${esc(rawUrl)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${isLocal ? `本地图片 (${Math.max(1, Math.round(rawUrl.length * 0.75 / 1024))} KB)` : "云端 / 站内 URL"}</span>` : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`}
          </div>
        </div>`;
      }
      if (wType === "iframe") {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>资源 URL</label><input class="ctrl-input mono" id="docCwUrl" value="${esc(st.url || "")}" placeholder="https://..." />
        </div>`;
      }
      if (["title", "marquee"].includes(wType)) {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>显示文本</label><input class="ctrl-input" id="docCwText" value="${esc(st.text || cw.title || "")}" />
        </div>`;
      }
      if (["clock", "decoration"].includes(wType)) {
        return `<div style="font-size:12px;color:var(--text-tertiary);">该组件无需绑定数据集。</div>`;
      }
      let fHtml = "";
      if (["kpi", "gauge", "liquid"].includes(wType)) {
        fHtml = `
          <label>数值字段</label>
          <select class="ctrl-select" id="docCwValField">${buildFieldSelectOptionsHtml(ds, curVal, false)}</select>
          <label>聚合方式</label>
          <select class="ctrl-select" id="docCwAgg">
            ${[["sum", "求和 SUM"], ["avg", "均值 AVG"], ["max", "最大值 MAX"], ["min", "最小值 MIN"], ["count", "计数 COUNT"]]
              .map(([v, lbl]) => `<option value="${v}" ${(st.agg || "sum") === v ? "selected" : ""}>${lbl}</option>`).join("")}
          </select>
          <label>显示单位</label>
          <select class="ctrl-select" id="docCwUnit">
            ${unitPresets.map((u) => `<option value="${esc(u)}" ${(st.unit || "") === u ? "selected" : ""}>${u ? esc(u) : "— 无单位 —"}</option>`).join("")}
          </select>
          ${["gauge", "liquid"].includes(wType) ? `<label>目标上限</label><input type="number" class="ctrl-input mono" id="docCwMax" value="${Number(st.max || 100)}" />` : ""}
        `;
      } else if (wType === "table") {
        const curCols = autoPick ? fields.slice(0, 6) : (Array.isArray(cw.columns) && cw.columns.length ? cw.columns : fields.slice(0, 6));
        const colSet = new Set(curCols);
        fHtml = `
          <label style="align-self:start;padding-top:4px;">展示列</label>
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-xs" id="docCwColsAll">全选</button>
              <button type="button" class="btn btn-xs" id="docCwColsNone">清空</button>
            </div>
            <div class="ds-col-check-grid" id="docCwColsGrid">
              ${fields.map((f) => {
                const lbl = meta[f]?.label && String(meta[f].label).trim();
                const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
                return `<label class="ds-col-check-item"><input type="checkbox" value="${esc(f)}" ${colSet.has(f) ? "checked" : ""} /><span>${esc(text)}</span></label>`;
              }).join("") || `<div style="font-size:12px;color:var(--text-tertiary);">请先选择数据集</div>`}
            </div>
          </div>
        `;
      } else {
        fHtml = `
          <label>维度/X轴</label>
          <select class="ctrl-select" id="docCwXField">${buildFieldSelectOptionsHtml(ds, curX, false)}</select>
          <label>指标/Y轴</label>
          <select class="ctrl-select" id="docCwYField">${buildFieldSelectOptionsHtml(ds, curY, false)}</select>
          ${["line", "scatter", "combo"].includes(wType) ? `<label>第二指标 Y2</label><select class="ctrl-select" id="docCwYField2">${buildFieldSelectOptionsHtml(ds, curY2, true, "— 不启用 —")}</select>` : ""}
        `;
      }
      return `
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>数据集</label>
          <select class="ctrl-select" id="docCwDs">${buildDatasetSelectOptionsHtml(datasets, dsCode, activeScene, true)}</select>
          ${fHtml}
        </div>
      `;
    };

    const bodyHtml = `
      <div>
        <div class="mdl-tab-bar">
          <button type="button" class="mdl-tab-btn active" data-mdl-tab="props">基础属性</button>
          <button type="button" class="mdl-tab-btn" data-mdl-tab="data">关联数据源</button>
        </div>
        <div data-mdl-pane="props">
          <div class="prop-grid" style="grid-template-columns:86px 1fr;">
            <label>组件标题</label>
            <input class="ctrl-input" id="docCwTitle" value="${esc(cw.title || "")}" />
            <label>控件类型</label>
            <select class="ctrl-select" id="docCwType">${wOpts}</select>
            <label>高度 (px)</label>
            <input type="number" class="ctrl-input mono" id="docCwH" value="${Number(cw.height || 160)}" min="96" max="520" />
            <label>所在单元格</label>
            <div class="mono" style="font-size:12px;color:var(--text-secondary);">R${m.r + 1}C${m.c + 1}</div>
          </div>
        </div>
        <div data-mdl-pane="data" style="display:none;">
          <div id="docCwDynArea">${renderDyn(curW, cw.datasetCode || "", false)}</div>
        </div>
      </div>
    `;
    this.openModal(
      `编辑单元格组件属性与数据源 · R${m.r + 1}C${m.c + 1} (${cw.title || curW})`,
      bodyHtml,
      `<button type="button" class="btn" id="docCwCancel">取消</button><button type="button" class="btn btn-primary" id="docCwOk">应用</button>`
    );
    bindModalTabs(document.getElementById("modalBody") || document);

    const dynArea = document.getElementById("docCwDynArea");
    const typeSel = document.getElementById("docCwType");
    const bindDyn = () => {
      document.getElementById("docCwDs")?.addEventListener("change", (e) => {
        if (dynArea) {
          dynArea.innerHTML = renderDyn(typeSel?.value || curW, e.target.value, true);
          bindDyn();
        }
      });
      document.getElementById("docCwColsAll")?.addEventListener("click", () => {
        document.querySelectorAll('#docCwColsGrid input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
      });
      document.getElementById("docCwColsNone")?.addEventListener("click", () => {
        document.querySelectorAll('#docCwColsGrid input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
      });
      const urlInp = document.getElementById("docCwUrl");
      const fileInp = document.getElementById("docCwImgFile");
      const prevBox = document.getElementById("docCwImgPreview");
      const syncImgPrev = (src, label) => {
        if (!prevBox) return;
        prevBox.innerHTML = src
          ? `<img src="${esc(src)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${esc(label || "")}</span>`
          : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`;
      };
      document.getElementById("btnDocCwPickImg")?.addEventListener("click", () => fileInp?.click());
      document.getElementById("btnDocCwImgTx")?.addEventListener("click", () => {
        const curU = (urlInp?.dataset?.dataUrl || urlInp?.value || cw.style?.url || "").trim();
        cw.style = cw.style || {};
        if (curU) cw.style.url = curU;
        this.closeModal?.();
        this._startDocCellWidgetInlineEdit(bid, m.r, m.c);
      });
      document.getElementById("btnDocCwClearImg")?.addEventListener("click", () => {
        if (urlInp) { urlInp.value = ""; urlInp.dataset.dataUrl = ""; urlInp.placeholder = "https://... 或点击右侧从本地加载"; }
        syncImgPrev("", "");
      });
      urlInp?.addEventListener("input", () => {
        if (urlInp.dataset.dataUrl) urlInp.dataset.dataUrl = "";
        const v = urlInp.value.trim();
        syncImgPrev(v, v ? "云端 / 站内 URL" : "");
      });
      fileInp?.addEventListener("change", (ev) => {
        const f = ev.target.files?.[0];
        if (!f) return;
        if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          if (urlInp) {
            urlInp.value = "";
            urlInp.dataset.dataUrl = dataUrl;
            urlInp.placeholder = `[本地图片] ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
          }
          syncImgPrev(dataUrl, `${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`);
          showToast(`已从本地加载 ${f.name}`, "ok");
        };
        reader.readAsDataURL(f);
        ev.target.value = "";
      });
    };
    bindDyn();
    typeSel?.addEventListener("change", () => {
      const curDs = document.getElementById("docCwDs")?.value || cw.datasetCode || "";
      if (dynArea) {
        dynArea.innerHTML = renderDyn(typeSel.value, curDs, false);
        bindDyn();
      }
    });

    document.getElementById("docCwCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docCwOk")?.addEventListener("click", async () => {
      this._pushUndo?.();
      const nextType = typeSel?.value || curW;
      cw.title = document.getElementById("docCwTitle")?.value ?? cw.title;
      cw.chartType = nextType;
      cw.height = Math.max(36, Math.min(520, Number(document.getElementById("docCwH")?.value || 160)));
      cw.style = cw.style || {};
      if (["image", "iframe"].includes(nextType)) {
        const urlEl = document.getElementById("docCwUrl");
        const nextUrl = (urlEl?.dataset?.dataUrl || urlEl?.value || "").trim();
        const urlChanged = nextUrl !== String(cw.style.url || "");
        cw.style.url = nextUrl;
        if (nextType === "image" && nextUrl && (urlChanged || !cw.style.naturalWidth)) {
          delete cw.style.naturalWidth;
          delete cw.style.naturalHeight;
          await this._applyDocImageBoxSize(cw, true, { blk, r: m.r, c: m.c });
        } else if (nextType === "image" && nextUrl) {
          await this._applyDocImageBoxSize(cw, true, { blk, r: m.r, c: m.c });
        }
      } else if (["title", "marquee"].includes(nextType)) {
        cw.style.text = document.getElementById("docCwText")?.value ?? "";
      } else if (!["clock", "decoration"].includes(nextType)) {
        const nextDs = document.getElementById("docCwDs")?.value || "";
        if (nextDs) cw.datasetCode = nextDs;
        if (["kpi", "gauge", "liquid"].includes(nextType)) {
          cw.valueField = document.getElementById("docCwValField")?.value || "";
          cw.yField = cw.valueField;
          cw.style.agg = document.getElementById("docCwAgg")?.value || "sum";
          cw.style.unit = document.getElementById("docCwUnit")?.value ?? "";
          const maxEl = document.getElementById("docCwMax");
          if (maxEl) cw.style.max = Number(maxEl.value) || 100;
        } else if (nextType === "table") {
          const checked = [...document.querySelectorAll('#docCwColsGrid input[type="checkbox"]:checked')].map((cb) => cb.value);
          if (checked.length) cw.columns = checked;
        } else {
          cw.xField = document.getElementById("docCwXField")?.value || "";
          cw.yField = document.getElementById("docCwYField")?.value || "";
          const y2El = document.getElementById("docCwYField2");
          if (y2El) cw.yField2 = y2El.value || "";
        }
      }
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
      showToast("单元格组件属性与数据源已更新", "ok");
    });
  }

  /** 双击文档条码/二维码块：弹出「属性 + 关联数据源」配置框 */
  _openDocBarcodeModal(blk) {
    if (!blk || !this.openModal) return;
    const datasets = this.datasets || [];
    const activeScene = this.getActiveScene?.() || "";
    const parsed = parseBindExpr(blk.text || "");
    const isDs = parsed.kind === "dataset";
    const initDsCode = isDs ? parsed.dsCode : (datasets.find((d) => (d.scene_code || "general") === activeScene)?.code || datasets[0]?.code || "");
    const initDs = datasets.find((d) => d.code === initDsCode);
    const initField = isDs ? parsed.field : (initDs?.fields?.[0] || "");
    const initMode = isDs && parsed.mode === "list" ? "list" : "first";

    const bodyHtml = `
      <div>
        <div class="mdl-tab-bar">
          <button type="button" class="mdl-tab-btn active" data-mdl-tab="props">条码属性</button>
          <button type="button" class="mdl-tab-btn" data-mdl-tab="data">编码与数据源</button>
        </div>
        <div data-mdl-pane="props">
          <div class="prop-grid" style="grid-template-columns:86px 1fr;">
            <label>码制类型</label>
            <select class="ctrl-select" id="docBcType">
              <option value="barcode" ${(blk.codeType || "barcode") === "barcode" ? "selected" : ""}>Code128 条码</option>
              <option value="qrcode" ${blk.codeType === "qrcode" ? "selected" : ""}>QR 二维码</option>
            </select>
            <label>对齐 / 高(px)</label>
            <div class="prop-row2">
              <select class="ctrl-select" id="docBcAlign">
                <option value="left" ${blk.align === "left" ? "selected" : ""}>居左</option>
                <option value="center" ${(blk.align || "center") === "center" ? "selected" : ""}>居中</option>
                <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
              </select>
              <input type="number" class="ctrl-input mono" id="docBcHeight" value="${Number(blk.height || 64)}" min="32" max="240" />
            </div>
          </div>
        </div>
        <div data-mdl-pane="data" style="display:none;">
          <div style="display:flex;flex-direction:column;gap:8px;">
            <div class="prop-grid" style="grid-template-columns:86px 1fr;">
              <label>内容来源</label>
              <select class="ctrl-select" id="docBcSrc">
                <option value="fixed" ${!isDs ? "selected" : ""}>固定编码文本</option>
                <option value="dataset" ${isDs ? "selected" : ""}>关联数据集字段</option>
              </select>
            </div>
            <div id="docBcFixedArea" class="prop-grid" style="grid-template-columns:86px 1fr;${!isDs ? "" : "display:none;"}">
              <label>编码文本</label>
              <input class="ctrl-input mono" id="docBcFixedInp" value="${esc(isDs ? "" : (blk.text || ""))}" />
            </div>
            <div id="docBcDsArea" class="prop-grid" style="grid-template-columns:86px 1fr;${isDs ? "" : "display:none;"}">
              <label>数据集</label>
              <select class="ctrl-select" id="docBcDs">${buildDatasetSelectOptionsHtml(datasets, initDsCode, activeScene, !datasets.length)}</select>
              <label>数据字段</label>
              <select class="ctrl-select" id="docBcField">${buildFieldSelectOptionsHtml(initDs, initField, false)}</select>
              <label>绑定方式</label>
              <select class="ctrl-select" id="docBcMode">
                <option value="first" ${initMode === "first" ? "selected" : ""}>首行取值 (first)</option>
                <option value="list" ${initMode === "list" ? "selected" : ""}>明细字段 (#{ds.字段})</option>
              </select>
            </div>
            <div class="prop-grid" style="grid-template-columns:86px 1fr;">
              <label>内容预览</label>
              <div class="ds-bind-preview" id="docBcPrev"></div>
            </div>
          </div>
        </div>
      </div>
    `;
    this.openModal(
      "编辑条码 / 二维码属性与数据源",
      bodyHtml,
      `<button type="button" class="btn" id="docBcCancel">取消</button><button type="button" class="btn btn-primary" id="docBcOk">应用</button>`
    );
    bindModalTabs(document.getElementById("modalBody") || document);

    const srcEl = document.getElementById("docBcSrc");
    const fixEl = document.getElementById("docBcFixedInp");
    const dsEl = document.getElementById("docBcDs");
    const fldEl = document.getElementById("docBcField");
    const mdEl = document.getElementById("docBcMode");
    const prevEl = document.getElementById("docBcPrev");
    const compose = () => {
      if ((srcEl?.value || "fixed") === "fixed") return String(fixEl?.value || "").trim();
      const d = dsEl?.value || "";
      const f = fldEl?.value || "";
      return (mdEl?.value || "first") === "list" ? `#{${d}.${f}}` : `#{${d}.first(${f})}`;
    };
    const sync = () => {
      const dsOn = srcEl?.value === "dataset";
      const fa = document.getElementById("docBcFixedArea");
      const da = document.getElementById("docBcDsArea");
      if (fa) fa.style.display = dsOn ? "none" : "";
      if (da) da.style.display = dsOn ? "" : "none";
      if (prevEl) prevEl.textContent = compose() || "—";
    };
    dsEl?.addEventListener("change", () => {
      const dsObj = datasets.find((d) => d.code === dsEl.value);
      if (fldEl) fldEl.innerHTML = buildFieldSelectOptionsHtml(dsObj, dsObj?.fields?.[0] || "", false);
      sync();
    });
    [srcEl, fldEl, mdEl].forEach((el) => el?.addEventListener("change", sync));
    fixEl?.addEventListener("input", sync);
    sync();

    document.getElementById("docBcCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docBcOk")?.addEventListener("click", () => {
      const nextText = compose();
      if (!nextText) { showToast("请设置条码内容或关联字段", "err"); return; }
      this._pushUndo?.();
      blk.codeType = document.getElementById("docBcType")?.value || "barcode";
      blk.align = document.getElementById("docBcAlign")?.value || "center";
      blk.height = Math.max(32, Number(document.getElementById("docBcHeight")?.value || 64));
      blk.text = nextText;
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
      showToast("条码属性与数据源已更新", "ok");
    });
  }

  /** 双击或右键「表格属性」：静态表格提供 Word 5 页签（表格/行/列/单元格/替代文字）属性弹窗；动态数据表提供参数与数据源配置 */
  _openDocTableModal(blk, defaultTab = "table") {
    if (!blk || !this.openModal) return;
    const isStatic = Boolean(blk.staticGrid || blk.staticRows);
    const curLayout = blk.layoutMode || "inline";
    const isFloatInit = curLayout === "float_front" || curLayout === "float_back";
    const layoutSelectHtml = WORD_LAYOUT_OPTIONS.map(
      (o) => `<option value="${o.mode}" ${curLayout === o.mode ? "selected" : ""}>${o.label}</option>`
    ).join("");
    const commonLayoutGrid = `
      <label>表格标题</label><input class="ctrl-input" id="docTblTitle" value="${esc(blk.title || "")}" placeholder="可选表格名称" />
      <label>布局模式</label><select class="ctrl-select" id="docTblLayout">${layoutSelectHtml}</select>
      <label>水平对齐</label>
      <select class="ctrl-select" id="docTblAlign">
        <option value="left" ${(blk.align || "left") === "left" ? "selected" : ""}>居左</option>
        <option value="center" ${blk.align === "center" ? "selected" : ""}>居中</option>
        <option value="right" ${blk.align === "right" ? "selected" : ""}>居右</option>
      </select>
      <label>宽 / 高 (px)</label>
      <div class="prop-row2">
        <input type="number" class="ctrl-input mono" id="docTblW" value="${Number(blk.w || 0)}" min="0" max="1100" placeholder="0=自动" title="宽度(px，0为自动)" />
        <input type="number" class="ctrl-input mono" id="docTblH" value="${Number(blk.height || 0)}" min="0" max="680" placeholder="0=自动" title="高度(px，0为自动)" />
      </div>
      <label id="docTblXYLabel" style="${isFloatInit ? "" : "display:none;"}">浮动 X / Y</label>
      <div id="docTblXYWrap" class="prop-row2" style="${isFloatInit ? "" : "display:none;"}">
        <input type="number" class="ctrl-input mono" id="docTblX" value="${Number(blk.x ?? 36)}" min="0" max="1100" title="X 坐标(px)" />
        <input type="number" class="ctrl-input mono" id="docTblY" value="${Number(blk.y ?? 80)}" min="0" max="2400" title="Y 坐标(px)" />
      </div>
    `;

    if (isStatic) {
      const g = blk.staticGrid || { rows: Math.max(1, (blk.staticRows || []).length), cols: Math.max(1, (blk.columns || []).length), cells: {}, merges: [] };
      const sel = this._getStblNormSel(blk.id, g);
      const geo = this._getLayoutGeometry(this.config?.page);
      const contentW = Math.max(160, Math.floor(geo.m.wPx - geo.m.padLeftPx - geo.m.padRightPx));
      const PX_PER_CM = 37.795;
      const pxToUnit = (px, u) => u === "cm" ? +(px / PX_PER_CM).toFixed(2) : u === "pct" ? +((px / contentW) * 100).toFixed(1) : Math.round(px);
      const unitToPx = (val, u) => u === "cm" ? Math.round(val * PX_PER_CM) : u === "pct" ? Math.round((val / 100) * contentW) : Math.round(val);

      const curStyle = g.tblStyle || "grid";
      const curAlign = blk.align || "left";
      const isWrapOn = curLayout !== "inline";
      const wrapModeInit = isWrapOn ? curLayout : "float_front";
      const initWpx = Number(blk.w || 0);
      const useWInit = initWpx > 0;
      const activeTab = ["table", "row", "col", "cell", "alt"].includes(defaultTab) ? defaultTab : "table";

      // 逐行/逐列草稿态（支持在弹窗内点击 上一行/下一行、前一列/后一列 连续微调）
      const draftRH = { ...(g.rowHeights || {}) };
      const draftCW = { ...(g.colWidths || {}) };
      let editRowIdx = Math.max(0, Math.min(g.rows - 1, sel.r1));
      let editColIdx = Math.max(0, Math.min(g.cols - 1, sel.c1));
      const curCellSt = g.cells?.[`${sel.r1},${sel.c1}`]?.style || {};
      const initValign = curCellSt.valign || "middle";
      const initWriteMode = curCellSt.writingMode || "horizontal-tb";

      const tabCls = (id) => `mdl-tab-btn${activeTab === id ? " active" : ""}`;
      const paneSty = (id) => (activeTab === id ? "" : "display:none;");
      const wrapOpts = WORD_LAYOUT_OPTIONS.filter((o) => o.mode !== "inline")
        .map((o) => `<option value="${o.mode}" ${wrapModeInit === o.mode ? "selected" : ""}>${o.label}</option>`)
        .join("");

      const bodyHtml = `
        <div class="doc-wtbl-modal">
          <div class="mdl-tab-bar" style="margin-bottom:10px;">
            <button type="button" class="${tabCls("table")}" data-mdl-tab="table">表格(T)</button>
            <button type="button" class="${tabCls("row")}" data-mdl-tab="row">行(R)</button>
            <button type="button" class="${tabCls("col")}" data-mdl-tab="col">列(U)</button>
            <button type="button" class="${tabCls("cell")}" data-mdl-tab="cell">单元格(E)</button>
            <button type="button" class="${tabCls("alt")}" data-mdl-tab="alt">替代文字(A)</button>
          </div>

          <!-- 1. 表格页签 -->
          <div data-mdl-pane="table" style="${paneSty("table")}">
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">尺寸与行列</div>
              <div class="doc-wtbl-inline">
                <label class="doc-wtbl-chk"><input type="checkbox" id="docTblUseW" ${useWInit ? "checked" : ""} />指定宽度(W):</label>
                <input type="number" step="0.1" class="ctrl-input mono" id="docTblWVal" value="${useWInit ? initWpx : contentW}" min="60" max="1200" style="width:90px;" ${useWInit ? "" : "disabled"} />
                <select class="ctrl-select" id="docTblWUnit" style="width:86px;" ${useWInit ? "" : "disabled"}>
                  <option value="px" selected>像素</option>
                  <option value="cm">厘米</option>
                  <option value="pct">百分比</option>
                </select>
              </div>
              <div class="doc-wtbl-inline" style="margin-top:6px;">
                <span style="font-size:12px;color:var(--text-secondary);">行数:</span>
                <input type="number" class="ctrl-input mono" id="docTblRows" value="${Number(g.rows || 3)}" min="1" max="100" style="width:72px;" />
                <span style="font-size:12px;color:var(--text-secondary);">列数:</span>
                <input type="number" class="ctrl-input mono" id="docTblCols" value="${Number(g.cols || 3)}" min="1" max="30" style="width:72px;" />
                <span style="font-size:12px;color:var(--text-secondary);">样式:</span>
                <select class="ctrl-select" id="docTblStyle" style="flex:1;min-width:110px;">
                  <option value="grid" ${curStyle === "grid" ? "selected" : ""}>标准全框网格</option>
                  <option value="three_line" ${curStyle === "three_line" ? "selected" : ""}>学术公文三线表</option>
                  <option value="zebra" ${curStyle === "zebra" ? "selected" : ""}>商务斑马纹表</option>
                  <option value="borderless" ${curStyle === "borderless" ? "selected" : ""}>无边框表</option>
                </select>
              </div>
            </div>

            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">对齐方式</div>
              <div class="doc-wtbl-row-split">
                <div class="doc-wtbl-card-group" id="docTblAlignCards">
                  <button type="button" class="doc-wtbl-card ${curAlign === "left" ? "active" : ""}" data-wtbl-align="left">
                    <span class="doc-wtbl-ico">◧</span><span>左对齐</span>
                  </button>
                  <button type="button" class="doc-wtbl-card ${curAlign === "center" ? "active" : ""}" data-wtbl-align="center">
                    <span class="doc-wtbl-ico">▣</span><span>居中</span>
                  </button>
                  <button type="button" class="doc-wtbl-card ${curAlign === "right" ? "active" : ""}" data-wtbl-align="right">
                    <span class="doc-wtbl-ico">◨</span><span>右对齐</span>
                  </button>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;min-width:116px;">
                  <label style="font-size:11px;color:var(--text-secondary);">左缩进 (px):</label>
                  <input type="number" class="ctrl-input mono" id="docTblIndent" value="${Math.round(Number(blk.indent || 0))}" min="0" max="400" ${curAlign === "left" && !isWrapOn ? "" : "disabled"} />
                </div>
              </div>
              <input type="hidden" id="docTblAlign" value="${curAlign}" />
            </div>

            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">文字环绕与定位</div>
              <div class="doc-wtbl-row-split">
                <div class="doc-wtbl-card-group" id="docTblWrapCards">
                  <button type="button" class="doc-wtbl-card ${!isWrapOn ? "active" : ""}" data-wtbl-wrap="none">
                    <span class="doc-wtbl-ico">▤</span><span>无(N)</span>
                  </button>
                  <button type="button" class="doc-wtbl-card ${isWrapOn ? "active" : ""}" data-wtbl-wrap="around">
                    <span class="doc-wtbl-ico">⊞</span><span>环绕(A)</span>
                  </button>
                </div>
                <div id="docTblWrapDetail" style="flex:1;display:${isWrapOn ? "flex" : "none"};flex-direction:column;gap:6px;">
                  <select class="ctrl-select" id="docTblLayout">${wrapOpts}</select>
                  <div id="docTblXYWrap" class="doc-wtbl-inline" style="${isFloatInit ? "" : "display:none;"}">
                    <span style="font-size:11px;color:var(--text-secondary);">X:</span>
                    <input type="number" class="ctrl-input mono" id="docTblX" value="${Number(blk.x ?? 36)}" min="0" max="1100" style="width:72px;" />
                    <span style="font-size:11px;color:var(--text-secondary);">Y:</span>
                    <input type="number" class="ctrl-input mono" id="docTblY" value="${Number(blk.y ?? 80)}" min="0" max="2400" style="width:72px;" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- 2. 行页签 -->
          <div data-mdl-pane="row" style="${paneSty("row")}">
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd" id="docTblRowTitle">第 ${editRowIdx + 1} 行 (共 ${g.rows} 行)</div>
              <div class="doc-wtbl-inline">
                <label class="doc-wtbl-chk"><input type="checkbox" id="docTblUseRH" />指定高度(S):</label>
                <input type="number" step="0.1" class="ctrl-input mono" id="docTblRHVal" value="32" min="16" max="600" style="width:88px;" />
                <select class="ctrl-select" id="docTblRHUnit" style="width:74px;">
                  <option value="px" selected>像素</option>
                  <option value="cm">厘米</option>
                </select>
                <select class="ctrl-select" id="docTblRHRule" style="width:88px;">
                  <option value="atLeast" ${(g.rowHeightRule || "atLeast") === "atLeast" ? "selected" : ""}>最小值</option>
                  <option value="exact" ${g.rowHeightRule === "exact" ? "selected" : ""}>固定值</option>
                </select>
              </div>
              <div class="doc-wtbl-nav-row">
                <button type="button" class="btn btn-sm" id="docTblPrevRow">▲ 上一行(P)</button>
                <button type="button" class="btn btn-sm" id="docTblNextRow">▼ 下一行(N)</button>
              </div>
            </div>
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">选项(O)</div>
              <label class="doc-wtbl-chk" style="margin-bottom:6px;">
                <input type="checkbox" id="docTblAllowBreak" ${g.allowRowBreak !== false ? "checked" : ""} />
                <span>允许跨页断行(K)</span>
              </label>
              <label class="doc-wtbl-chk">
                <input type="checkbox" id="docTblRepeat" ${g.repeatHeader === true ? "checked" : ""} />
                <span>在各页顶端以标题行形式重复出现(H)</span>
              </label>
            </div>
          </div>

          <!-- 3. 列页签 -->
          <div data-mdl-pane="col" style="${paneSty("col")}">
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd" id="docTblColTitle">第 ${editColIdx + 1} 列 (共 ${g.cols} 列)</div>
              <div class="doc-wtbl-inline">
                <label class="doc-wtbl-chk"><input type="checkbox" id="docTblUseCW" />指定宽度(W):</label>
                <input type="number" step="0.1" class="ctrl-input mono" id="docTblCWVal" value="${Math.round(contentW / Math.max(1, g.cols))}" min="24" max="1000" style="width:92px;" />
                <select class="ctrl-select" id="docTblCWUnit" style="width:86px;">
                  <option value="px" selected>像素</option>
                  <option value="cm">厘米</option>
                  <option value="pct">百分比</option>
                </select>
              </div>
              <div class="doc-wtbl-nav-row">
                <button type="button" class="btn btn-sm" id="docTblPrevCol">← 前一列(P)</button>
                <button type="button" class="btn btn-sm" id="docTblNextCol">→ 后一列(N)</button>
              </div>
            </div>
          </div>

          <!-- 4. 单元格页签 -->
          <div data-mdl-pane="cell" style="${paneSty("cell")}">
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">垂直对齐方式（作用于当前选区）</div>
              <div class="doc-wtbl-card-group" id="docTblValignCards">
                <button type="button" class="doc-wtbl-card ${initValign === "top" ? "active" : ""}" data-wtbl-valign="top">
                  <span class="doc-wtbl-ico">⬒</span><span>上(P)</span>
                </button>
                <button type="button" class="doc-wtbl-card ${initValign === "middle" ? "active" : ""}" data-wtbl-valign="middle">
                  <span class="doc-wtbl-ico">⊟</span><span>居中(C)</span>
                </button>
                <button type="button" class="doc-wtbl-card ${initValign === "bottom" ? "active" : ""}" data-wtbl-valign="bottom">
                  <span class="doc-wtbl-ico">⬓</span><span>底端对齐(B)</span>
                </button>
              </div>
              <input type="hidden" id="docTblCellValign" value="${initValign}" />
            </div>
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">文字方向</div>
              <select class="ctrl-select" id="docTblCellDir">
                <option value="horizontal-tb" ${initWriteMode === "horizontal-tb" ? "selected" : ""}>水平方向（默认）</option>
                <option value="vertical-rl" ${initWriteMode === "vertical-rl" ? "selected" : ""}>竖排（从右向左）</option>
                <option value="vertical-lr" ${initWriteMode === "vertical-lr" ? "selected" : ""}>竖排（从左向右）</option>
              </select>
            </div>
          </div>

          <!-- 5. 替代文字页签 -->
          <div data-mdl-pane="alt" style="${paneSty("alt")}">
            <div class="doc-wtbl-sec">
              <div class="doc-wtbl-sec-hd">标题与说明</div>
              <div class="prop-grid" style="grid-template-columns:64px 1fr;">
                <label>标题</label>
                <input class="ctrl-input" id="docTblTitle" value="${esc(blk.title || "")}" placeholder="可选表格标题（用于题注与替代文字）" />
                <label>说明</label>
                <textarea class="ctrl-input" id="docTblAltDesc" rows="3" placeholder="可选表格说明文字">${esc(blk.altDesc || "")}</textarea>
              </div>
              <label class="doc-wtbl-chk" style="margin-top:8px;">
                <input type="checkbox" id="docTblAutoCaption" ${blk.autoCaption ? "checked" : ""} />
                <span>在表格上方显示自动题注编号</span>
              </label>
            </div>
          </div>
        </div>
      `;

      this.openModal(
        "表格属性",
        bodyHtml,
        `<button type="button" class="btn" id="docTblCancel">取消</button><button type="button" class="btn btn-primary" id="docTblOk">确定</button>`
      );
      bindModalTabs(document.getElementById("modalBody") || document);

      // 1) 表格页签交互：宽度开关与单位换算、对齐卡片、环绕卡片
      let lastWUnit = "px";
      const useWEl = document.getElementById("docTblUseW");
      const wValEl = document.getElementById("docTblWVal");
      const wUnitEl = document.getElementById("docTblWUnit");
      const indentEl = document.getElementById("docTblIndent");
      const alignHid = document.getElementById("docTblAlign");
      const layoutEl = document.getElementById("docTblLayout");
      const wrapDetailEl = document.getElementById("docTblWrapDetail");
      const xyWrapEl = document.getElementById("docTblXYWrap");
      let wrapActive = isWrapOn;

      useWEl?.addEventListener("change", () => {
        const on = Boolean(useWEl.checked);
        if (wValEl) wValEl.disabled = !on;
        if (wUnitEl) wUnitEl.disabled = !on;
      });
      wUnitEl?.addEventListener("change", () => {
        const px = unitToPx(Number(wValEl?.value || contentW), lastWUnit);
        lastWUnit = wUnitEl.value;
        if (wValEl) wValEl.value = String(pxToUnit(px, lastWUnit));
      });
      const syncIndentDisabled = () => {
        if (indentEl) indentEl.disabled = wrapActive || (alignHid?.value || "left") !== "left";
      };
      document.querySelectorAll("#docTblAlignCards [data-wtbl-align]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("#docTblAlignCards .doc-wtbl-card").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          if (alignHid) alignHid.value = btn.dataset.wtblAlign;
          syncIndentDisabled();
        });
      });
      const syncXYVis = () => {
        const showXY = wrapActive && (layoutEl?.value === "float_front" || layoutEl?.value === "float_back");
        if (xyWrapEl) xyWrapEl.style.display = showXY ? "flex" : "none";
      };
      document.querySelectorAll("#docTblWrapCards [data-wtbl-wrap]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("#docTblWrapCards .doc-wtbl-card").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          wrapActive = btn.dataset.wtblWrap === "around";
          if (wrapDetailEl) wrapDetailEl.style.display = wrapActive ? "flex" : "none";
          syncXYVis();
          syncIndentDisabled();
        });
      });
      layoutEl?.addEventListener("change", syncXYVis);

      // 2) 行页签交互：上一行/下一行与高度单位换算
      let lastRHUnit = "px";
      const useRHEl = document.getElementById("docTblUseRH");
      const rhValEl = document.getElementById("docTblRHVal");
      const rhUnitEl = document.getElementById("docTblRHUnit");
      const rowTitleEl = document.getElementById("docTblRowTitle");
      const loadRowUI = () => {
        if (rowTitleEl) rowTitleEl.textContent = `第 ${editRowIdx + 1} 行 (共 ${g.rows} 行)`;
        const saved = Number(draftRH[String(editRowIdx)] || 0);
        if (useRHEl) useRHEl.checked = saved > 0;
        if (rhValEl) {
          rhValEl.disabled = !(saved > 0);
          rhValEl.value = String(pxToUnit(saved > 0 ? saved : 32, lastRHUnit));
        }
        if (rhUnitEl) rhUnitEl.disabled = !(saved > 0);
      };
      const commitRowUI = () => {
        if (useRHEl?.checked) {
          draftRH[String(editRowIdx)] = Math.max(16, unitToPx(Number(rhValEl?.value || 32), lastRHUnit));
        } else {
          delete draftRH[String(editRowIdx)];
        }
      };
      useRHEl?.addEventListener("change", () => {
        const on = Boolean(useRHEl.checked);
        if (rhValEl) rhValEl.disabled = !on;
        if (rhUnitEl) rhUnitEl.disabled = !on;
        commitRowUI();
      });
      rhValEl?.addEventListener("change", commitRowUI);
      rhUnitEl?.addEventListener("change", () => {
        const px = unitToPx(Number(rhValEl?.value || 32), lastRHUnit);
        lastRHUnit = rhUnitEl.value;
        if (rhValEl) rhValEl.value = String(pxToUnit(px, lastRHUnit));
      });
      document.getElementById("docTblPrevRow")?.addEventListener("click", () => {
        commitRowUI();
        editRowIdx = Math.max(0, editRowIdx - 1);
        loadRowUI();
      });
      document.getElementById("docTblNextRow")?.addEventListener("click", () => {
        commitRowUI();
        editRowIdx = Math.min(g.rows - 1, editRowIdx + 1);
        loadRowUI();
      });
      loadRowUI();

      // 3) 列页签交互：前一列/后一列与宽度单位换算
      let lastCWUnit = "px";
      const useCWEl = document.getElementById("docTblUseCW");
      const cwValEl = document.getElementById("docTblCWVal");
      const cwUnitEl = document.getElementById("docTblCWUnit");
      const colTitleEl = document.getElementById("docTblColTitle");
      const loadColUI = () => {
        if (colTitleEl) colTitleEl.textContent = `第 ${editColIdx + 1} 列 (共 ${g.cols} 列)`;
        const saved = Number(draftCW[String(editColIdx)] || 0);
        const defW = Math.round(contentW / Math.max(1, g.cols));
        if (useCWEl) useCWEl.checked = saved > 0;
        if (cwValEl) {
          cwValEl.disabled = !(saved > 0);
          cwValEl.value = String(pxToUnit(saved > 0 ? saved : defW, lastCWUnit));
        }
        if (cwUnitEl) cwUnitEl.disabled = !(saved > 0);
      };
      const commitColUI = () => {
        if (useCWEl?.checked) {
          draftCW[String(editColIdx)] = Math.max(24, unitToPx(Number(cwValEl?.value || 100), lastCWUnit));
        } else {
          delete draftCW[String(editColIdx)];
        }
      };
      useCWEl?.addEventListener("change", () => {
        const on = Boolean(useCWEl.checked);
        if (cwValEl) cwValEl.disabled = !on;
        if (cwUnitEl) cwUnitEl.disabled = !on;
        commitColUI();
      });
      cwValEl?.addEventListener("change", commitColUI);
      cwUnitEl?.addEventListener("change", () => {
        const px = unitToPx(Number(cwValEl?.value || 100), lastCWUnit);
        lastCWUnit = cwUnitEl.value;
        if (cwValEl) cwValEl.value = String(pxToUnit(px, lastCWUnit));
      });
      document.getElementById("docTblPrevCol")?.addEventListener("click", () => {
        commitColUI();
        editColIdx = Math.max(0, editColIdx - 1);
        loadColUI();
      });
      document.getElementById("docTblNextCol")?.addEventListener("click", () => {
        commitColUI();
        editColIdx = Math.min(g.cols - 1, editColIdx + 1);
        loadColUI();
      });
      loadColUI();

      // 4) 单元格页签交互：垂直对齐卡片
      const valignHid = document.getElementById("docTblCellValign");
      document.querySelectorAll("#docTblValignCards [data-wtbl-valign]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("#docTblValignCards .doc-wtbl-card").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          if (valignHid) valignHid.value = btn.dataset.wtblValign;
        });
      });

      document.getElementById("docTblCancel")?.addEventListener("click", () => this.closeModal?.());
      document.getElementById("docTblOk")?.addEventListener("click", () => {
        commitRowUI();
        commitColUI();
        this._pushUndo?.();
        const prevMode = blk.layoutMode || "inline";
        const nextLayout = wrapActive ? (layoutEl?.value || "float_front") : "inline";
        blk.title = document.getElementById("docTblTitle")?.value ?? blk.title;
        blk.altDesc = document.getElementById("docTblAltDesc")?.value ?? "";
        blk.autoCaption = Boolean(document.getElementById("docTblAutoCaption")?.checked);
        blk.align = alignHid?.value || "left";
        blk.indent = !wrapActive && blk.align === "left" ? Math.max(0, Math.round(Number(indentEl?.value || 0))) : 0;
        blk.w = useWEl?.checked ? Math.max(60, Math.min(contentW, unitToPx(Number(wValEl?.value || contentW), lastWUnit))) : 0;
        blk.height = 0;
        if (nextLayout === "float_front" || nextLayout === "float_back") {
          blk.x = Math.max(0, Number(document.getElementById("docTblX")?.value || 36));
          blk.y = Math.max(0, Number(document.getElementById("docTblY")?.value || 80));
        }
        if (blk.staticGrid) {
          const nextR = Math.max(1, Math.min(100, Number(document.getElementById("docTblRows")?.value || blk.staticGrid.rows || 3)));
          const nextC = Math.max(1, Math.min(30, Number(document.getElementById("docTblCols")?.value || blk.staticGrid.cols || 3)));
          blk.staticGrid.cells = blk.staticGrid.cells || {};
          const nextStyle = document.getElementById("docTblStyle")?.value || "grid";
          const useFullBdr = nextStyle !== "borderless" && nextStyle !== "three_line";
          for (let r = 0; r < nextR; r++) {
            for (let c = 0; c < nextC; c++) {
              const k = `${r},${c}`;
              if (!blk.staticGrid.cells[k]) {
                blk.staticGrid.cells[k] = {
                  display: "",
                  value: "",
                  style: useFullBdr
                    ? { border: true, borderTop: "thin", borderBottom: "thin", borderLeft: "thin", borderRight: "thin", borderColor: "#334155" }
                    : { border: true },
                };
              }
            }
          }
          blk.staticGrid.rows = nextR;
          blk.staticGrid.cols = nextC;
          blk.staticGrid.tblStyle = nextStyle;
          blk.staticGrid.allowRowBreak = Boolean(document.getElementById("docTblAllowBreak")?.checked);
          blk.staticGrid.repeatHeader = Boolean(document.getElementById("docTblRepeat")?.checked);
          blk.staticGrid.rowHeightRule = document.getElementById("docTblRHRule")?.value || "atLeast";
          if (Object.keys(draftRH).length) blk.staticGrid.rowHeights = draftRH;
          else delete blk.staticGrid.rowHeights;
          if (Object.keys(draftCW).length) blk.staticGrid.colWidths = draftCW;
          else delete blk.staticGrid.colWidths;

          // 应用单元格页签的垂直对齐与文字方向到当前选区
          const nextValign = valignHid?.value || "middle";
          const nextDir = document.getElementById("docTblCellDir")?.value || "horizontal-tb";
          if (nextValign !== initValign || nextDir !== initWriteMode) {
            for (let r = sel.r1; r <= Math.min(sel.r2, nextR - 1); r++) {
              for (let c = sel.c1; c <= Math.min(sel.c2, nextC - 1); c++) {
                const k = `${r},${c}`;
                const prev = blk.staticGrid.cells[k] || { display: "", value: "", style: { border: true } };
                blk.staticGrid.cells[k] = {
                  ...prev,
                  style: { ...(prev.style || { border: true }), valign: nextValign, writingMode: nextDir },
                };
              }
            }
          }
        }
        this.closeModal?.();
        if (nextLayout !== prevMode) {
          this._applyBlockLayoutMode(blk, nextLayout, document.getElementById("docStageViewport"));
        } else {
          this.renderStage();
          this.renderProps();
        }
        showToast("表格属性已更新", "ok");
      });
      return;
    }

    const datasets = this.datasets || [];
    const activeScene = this.getActiveScene?.() || "";
    const renderCols = (dsCode, autoPick = false) => {
      const ds = datasets.find((d) => d.code === dsCode);
      const fields = ds?.fields || [];
      const meta = ds?.field_meta || {};
      const cur = autoPick ? fields.slice(0, 6) : (Array.isArray(blk.columns) && blk.columns.length ? blk.columns : fields.slice(0, 6));
      const cSet = new Set(cur.map((c) => (typeof c === "object" && c ? (c.field || c.key) : c)));
      return fields.map((f) => {
        const lbl = meta[f]?.label && String(meta[f].label).trim();
        const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
        return `<label class="ds-col-check-item"><input type="checkbox" value="${esc(f)}" ${cSet.has(f) ? "checked" : ""} /><span>${esc(text)}</span></label>`;
      }).join("") || `<div style="font-size:12px;color:var(--text-tertiary);">请先选择数据集</div>`;
    };
    const bodyHtml = `
      <div>
        <div class="mdl-tab-bar">
          <button type="button" class="mdl-tab-btn active" data-mdl-tab="props">基础属性与布局</button>
          <button type="button" class="mdl-tab-btn" data-mdl-tab="data">关联数据源</button>
        </div>
        <div data-mdl-pane="props">
          <div class="prop-grid" style="grid-template-columns:92px 1fr;">
            ${commonLayoutGrid}
            <label>最大行数</label><input type="number" class="ctrl-input mono" id="docTblMaxRows" value="${Number(blk.maxRows || 20)}" min="1" max="200" />
          </div>
        </div>
        <div data-mdl-pane="data" style="display:none;">
          <div class="prop-grid" style="grid-template-columns:86px 1fr;">
            <label>数据集</label>
            <select class="ctrl-select" id="docTblDs">${buildDatasetSelectOptionsHtml(datasets, blk.datasetCode || "", activeScene, true)}</select>
            <label style="align-self:start;padding-top:4px;">展示列</label>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-xs" id="docTblAll">全选</button>
                <button type="button" class="btn btn-xs" id="docTblNone">清空</button>
              </div>
              <div class="ds-col-check-grid" id="docTblGrid">${renderCols(blk.datasetCode || "", false)}</div>
            </div>
          </div>
        </div>
      </div>
    `;
    this.openModal(
      `编辑动态表格参数与数据源 · ${blk.title || "数据表"}`,
      bodyHtml,
      `<button type="button" class="btn" id="docTblCancel">取消</button><button type="button" class="btn btn-primary" id="docTblOk">应用</button>`
    );
    bindModalTabs(document.getElementById("modalBody") || document);
    const layoutEl = document.getElementById("docTblLayout");
    layoutEl?.addEventListener("change", () => {
      const showXY = layoutEl.value === "float_front" || layoutEl.value === "float_back";
      const lb = document.getElementById("docTblXYLabel");
      const wr = document.getElementById("docTblXYWrap");
      if (lb) lb.style.display = showXY ? "" : "none";
      if (wr) wr.style.display = showXY ? "" : "none";
    });
    document.getElementById("docTblDs")?.addEventListener("change", (e) => {
      const g = document.getElementById("docTblGrid");
      if (g) g.innerHTML = renderCols(e.target.value, true);
    });
    document.getElementById("docTblAll")?.addEventListener("click", () => {
      document.querySelectorAll('#docTblGrid input[type="checkbox"]').forEach((c) => { c.checked = true; });
    });
    document.getElementById("docTblNone")?.addEventListener("click", () => {
      document.querySelectorAll('#docTblGrid input[type="checkbox"]').forEach((c) => { c.checked = false; });
    });
    document.getElementById("docTblCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docTblOk")?.addEventListener("click", () => {
      const nextDs = document.getElementById("docTblDs")?.value || "";
      const checked = [...document.querySelectorAll('#docTblGrid input[type="checkbox"]:checked')].map((c) => c.value);
      if (!nextDs || !checked.length) { showToast("请选择数据集并至少勾选 1 列", "err"); return; }
      this._pushUndo?.();
      const prevMode = blk.layoutMode || "inline";
      const nextLayout = document.getElementById("docTblLayout")?.value || "inline";
      blk.title = document.getElementById("docTblTitle")?.value ?? blk.title;
      blk.align = document.getElementById("docTblAlign")?.value || "left";
      blk.w = Math.max(0, Number(document.getElementById("docTblW")?.value || 0));
      blk.height = Math.max(0, Number(document.getElementById("docTblH")?.value || 0));
      if (nextLayout === "float_front" || nextLayout === "float_back") {
        blk.x = Math.max(0, Number(document.getElementById("docTblX")?.value || 36));
        blk.y = Math.max(0, Number(document.getElementById("docTblY")?.value || 80));
      }
      blk.maxRows = Math.max(1, Number(document.getElementById("docTblMaxRows")?.value || 20));
      blk.datasetCode = nextDs;
      blk.columns = checked;
      this.closeModal?.();
      if (nextLayout !== prevMode) {
        this._applyBlockLayoutMode(blk, nextLayout, document.getElementById("docStageViewport"));
      } else {
        this.renderStage();
        this.renderProps();
      }
      showToast("动态表格参数与数据源已更新", "ok");
    });
  }

  /** 双击文档内嵌表单引用块：弹出关联表单模板与排版属性配置框 */
  _openDocReportModal(blk) {
    if (!blk || !this.openModal) return;
    const rOpts = [`<option value="">— 请选择表单模板 —</option>`]
      .concat((this.reports || []).map((r) => `<option value="${r.id}" ${Number(blk.reportId) === r.id || (blk.reportCode && blk.reportCode === r.code) ? "selected" : ""}>${esc(r.name)} (${esc(r.code)})</option>`))
      .join("");
    const bodyHtml = `
      <div class="prop-grid" style="grid-template-columns:86px 1fr;">
        <label>关联表单</label><select class="ctrl-select" id="docRptId">${rOpts}</select>
        <label>显示标题</label><input class="ctrl-input" id="docRptTitle" value="${esc(blk.title || "")}" />
        <label>文字环绕</label>
        <select class="ctrl-select" id="docRptLayout">
          ${WORD_LAYOUT_OPTIONS.map((o) => `<option value="${o.mode}" ${(blk.layoutMode || "inline") === o.mode ? "selected" : ""}>${o.label}</option>`).join("")}
        </select>
        <label>宽 / 高(px)</label>
        <div class="prop-row2">
          <input type="number" class="ctrl-input mono" id="docRptW" value="${Number(blk.w || 0)}" placeholder="0=自动" />
          <input type="number" class="ctrl-input mono" id="docRptH" value="${Number(blk.height || 0)}" placeholder="0=自动" />
        </div>
        <label>Sheet / 行数</label>
        <div class="prop-row2">
          <input type="number" class="ctrl-input mono" id="docRptSheet" value="${Number(blk.sheetIndex || 0)}" min="0" max="10" />
          <input type="number" class="ctrl-input mono" id="docRptMax" value="${Number(blk.maxRows || 35)}" min="1" max="200" />
        </div>
      </div>
    `;
    this.openModal(
      `编辑内嵌表单组件 · ${blk.title || "引用表单"}`,
      bodyHtml,
      `<button type="button" class="btn" id="docRptCancel">取消</button><button type="button" class="btn btn-primary" id="docRptOk">应用</button>`
    );
    document.getElementById("docRptCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docRptOk")?.addEventListener("click", () => {
      const rid = Number(document.getElementById("docRptId")?.value || 0);
      const rObj = (this.reports || []).find((r) => r.id === rid);
      this._pushUndo?.();
      if (rObj) { blk.reportId = rObj.id; blk.reportCode = rObj.code; }
      blk.title = document.getElementById("docRptTitle")?.value ?? blk.title;
      blk.layoutMode = document.getElementById("docRptLayout")?.value || "inline";
      blk.w = Math.max(0, Number(document.getElementById("docRptW")?.value || 0));
      blk.height = Math.max(0, Number(document.getElementById("docRptH")?.value || 0));
      blk.sheetIndex = Math.max(0, Number(document.getElementById("docRptSheet")?.value || 0));
      blk.maxRows = Math.max(1, Number(document.getElementById("docRptMax")?.value || 35));
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
      showToast("内嵌表单组件已更新", "ok");
    });
  }

  /** 双击 AI 智能分析插件卡片，直接弹窗编辑提示词、风格与数据集，并支持即时试运行预览 */
  _openDocAiModal(blk) {
    if (!blk || !this.openModal) return;
    const dsOpts = [`<option value="">自动结合全文数据</option>`]
      .concat((this.datasets || []).map((d) => `<option value="${esc(d.code)}" ${blk.datasetCode === d.code ? "selected" : ""}>${esc(d.name)} (${esc(d.code)})</option>`))
      .join("");
    const rawStyle = blk.style || "executive";
    const styleMap = { warning: "diagnostic", trend: "executive", bullets: "action" };
    const curStyle = styleMap[rawStyle] || rawStyle;
    const styleOpts = [
      ["executive", "精炼管理结论 (executive)"],
      ["diagnostic", "异常诊断排查 (diagnostic)"],
      ["action", "行动建议清单 (action)"],
    ].map(([v, lbl]) => `<option value="${v}" ${curStyle === v ? "selected" : ""}>${lbl}</option>`).join("");
    const promptPresets = [
      ["运行亮点与3条优化建议", "结合上文全部核心指标与明细表格，提炼当前运行亮点、指出存在异常或预警的条目，并给出 3 条可落地的下阶段优化建议。"],
      ["风险预警与根因排查", "重点识别上文数据中低于基准或偏离均值的异常项，剖析核心成因并给出短期纠偏与长期防控措施。"],
      ["管理层一句话汇报摘要", "面向管理层输出 200 字以内精炼汇报摘要，先给总体结论，再列 2 个关键数字支撑与 1 项待决策事项。"],
      ["趋势对比与目标差距", "对比上文各维度指标的表现差异，评估当前进度与目标差距，预测下阶段走势并提出资源倾斜方向。"],
    ];
    const bodyHtml = `
      <div class="ai-hub-grid" style="grid-template-columns:82px 1fr;">
        <label>区块标题</label>
        <input class="ctrl-input" id="docAiTitle" value="${esc(blk.title || "AI 智能分析与决策建议")}" />
        <label>风格 / 数据</label>
        <div class="ai-hub-row2">
          <select class="ctrl-select" id="docAiStyle">${styleOpts}</select>
          <select class="ctrl-select" id="docAiDs">${dsOpts}</select>
        </div>
        <label>常用预设</label>
        <select class="ctrl-select" id="docAiPreset">
          <option value="">— 套用常用分析提示词 —</option>
          ${promptPresets.map(([lbl, p], i) => `<option value="${i}">${esc(lbl)}</option>`).join("")}
        </select>
        <label>提示词</label>
        <textarea class="ctrl-textarea" id="docAiPrompt" rows="3" placeholder="输入希望 AI 结合文档内容执行的分析指令...">${esc(blk.prompt || "")}</textarea>
        <label>结论锁定</label>
        <label class="chk-pill" style="justify-content:flex-start;">
          <input type="checkbox" id="docAiLocked" ${blk.locked ? "checked" : ""} /> 锁定结论（预览与 DOCX/PDF/OFD 导出直接复用，零重复调用）
        </label>
        <label>锁定正文</label>
        <textarea class="ctrl-textarea" id="docAiLockedText" rows="3" placeholder="点击「强制刷新预览」自动填充，可人工微调审定">${esc(blk.lockedText || blk.previewText || "")}</textarea>
      </div>
      <div id="docAiPreviewBox" style="display:none;margin-top:8px;padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-canvas);font-size:12px;line-height:1.55;max-height:140px;overflow:auto;"></div>
    `;
    this.openModal(
      "✦ 编辑 AI 分析插件提示词与锁定",
      bodyHtml,
      `<button type="button" class="btn" id="docAiCancel">取消</button>
       <button type="button" class="btn" id="docAiTest">✦ 强制刷新预览</button>
       <button type="button" class="btn btn-primary" id="docAiOk">应用</button>`,
      { wide: true }
    );
    const promptEl = document.getElementById("docAiPrompt");
    promptEl?.focus();
    document.getElementById("docAiCancel")?.addEventListener("click", () => this.closeModal?.());
    document.getElementById("docAiPreset")?.addEventListener("change", (e) => {
      const idx = Number(e.target.value);
      if (Number.isInteger(idx) && promptPresets[idx] && promptEl) {
        promptEl.value = promptPresets[idx][1];
        promptEl.focus();
      }
    });
    document.getElementById("docAiTest")?.addEventListener("click", async () => {
      const btn = document.getElementById("docAiTest");
      const box = document.getElementById("docAiPreviewBox");
      if (!box) return;
      box.style.display = "block";
      box.innerHTML = `<span style="color:var(--text-tertiary);">AI 正在结合当前文档数据生成预览…</span>`;
      if (btn) btn.disabled = true;
      try {
        const res = await api.aiDocAnalyze({
          document_id: this.currentDoc?.id || this.doc?.id || null,
          title: (document.getElementById("docAiTitle")?.value || blk.title || "AI 智能分析结论").trim(),
          prompt: (promptEl?.value || "").trim(),
          style: document.getElementById("docAiStyle")?.value || "executive",
          dataset_code: document.getElementById("docAiDs")?.value || "",
          blocks: (this.config?.blocks || []).filter((b) => b.type !== "ai_analysis"),
          force_refresh: true,
        });
        const outTxt = res.text || res.summary || "已生成分析结果";
        box.innerHTML = `<div>${esc(outTxt).replace(/\n/g, "<br/>")}</div>`;
        const lockedTa = document.getElementById("docAiLockedText");
        if (lockedTa) lockedTa.value = outTxt;
      } catch (err) {
        box.innerHTML = `<span style="color:var(--danger);">${esc(err.message)}</span>`;
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    document.getElementById("docAiOk")?.addEventListener("click", () => {
      this._pushUndo();
      blk.title = (document.getElementById("docAiTitle")?.value || "").trim() || "AI 智能分析与决策建议";
      blk.style = document.getElementById("docAiStyle")?.value || "executive";
      blk.datasetCode = document.getElementById("docAiDs")?.value || "";
      blk.prompt = (promptEl?.value || "").trim();
      blk.locked = !!document.getElementById("docAiLocked")?.checked;
      const lockedVal = (document.getElementById("docAiLockedText")?.value || "").trim();
      blk.lockedText = lockedVal;
      if (lockedVal) blk.previewText = lockedVal;
      this.selectedBlockId = blk.id;
      this.closeModal?.();
      this.renderStage();
      this.renderProps();
      showToast(blk.locked ? "AI 分析块已更新并锁定结论" : "AI 插件提示词已更新", "ok");
    });
  }

  /** 斜杠 `/` 快捷命令浮窗（支持关键字过滤与 ↑↓/Enter/Esc 键盘操作） */
  _openSlashMenu(flowEl, blkId, query = "") {
    const items = [
      { key: "h1", label: "一级标题", kw: "h1 标题 heading", spec: { type: "heading", level: 1 } },
      { key: "h2", label: "二级标题", kw: "h2 标题 heading", spec: { type: "heading", level: 2 } },
      { key: "callout", label: "摘要高亮框", kw: "callout 摘要 提示 高亮", spec: { type: "callout" } },
      { key: "ai", label: "AI 智能分析块", kw: "ai 分析 插件 智能", spec: { type: "ai_analysis" } },
      { key: "table", label: "数据表格", kw: "table 表格 明细", spec: { type: "table" } },
      { key: "chart", label: "可视化图表", kw: "chart 图表 折线 柱状", spec: { type: "chart" } },
      { key: "kpi", label: "KPI 指标条", kw: "kpi 指标 卡片", spec: { type: "kpi" } },
      { key: "barcode", label: "条码 / 二维码", kw: "barcode qrcode 二维码 条码", spec: { type: "barcode" } },
      { key: "divider", label: "水平分割线", kw: "divider 分割线 hr", spec: { type: "divider" } },
      { key: "pagebreak", label: "分页符", kw: "pagebreak 分页", spec: { type: "pagebreak" } },
      { key: "signature", label: "签字审批栏", kw: "signature 签字 审批", spec: { type: "signature" } },
    ];
    const q = (query || "").toLowerCase();
    const filtered = q ? items.filter((it) => (it.label + " " + it.kw).toLowerCase().includes(q)) : items;
    if (!filtered.length) {
      this._closeSlashMenu();
      return;
    }
    let menu = document.getElementById("docSlashMenu");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "docSlashMenu";
      menu.className = "doc-slash-menu";
      document.body.appendChild(menu);
      document.addEventListener("mousedown", (ev) => {
        if (!ev.target?.closest?.("#docSlashMenu")) this._closeSlashMenu();
      });
    }
    this._slashState = { blkId, items: filtered, activeIdx: 0 };
    menu.innerHTML = filtered.map((it, i) => `
      <button type="button" class="doc-slash-item${i === 0 ? " active" : ""}" data-slash-idx="${i}">
        <span>${esc(it.label)}</span>
        <span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">/${it.key}</span>
      </button>
    `).join("");
    menu.querySelectorAll("[data-slash-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        this._applySlashItem(Number(btn.dataset.slashIdx));
      });
    });
    const rect = flowEl.getBoundingClientRect();
    menu.style.left = `${Math.round(Math.min(window.innerWidth - 220, Math.max(8, rect.left)))}px`;
    const belowTop = rect.bottom + 4;
    menu.style.top = `${Math.round(belowTop + 260 > window.innerHeight ? Math.max(8, rect.top - 240) : belowTop)}px`;
    menu.classList.add("open");
  }

  _closeSlashMenu() {
    this._slashState = null;
    document.getElementById("docSlashMenu")?.classList.remove("open");
  }

  _handleSlashMenuKeydown(e) {
    const st = this._slashState;
    const menu = document.getElementById("docSlashMenu");
    if (!st || !menu?.classList.contains("open")) return false;
    if (e.key === "Escape") {
      e.preventDefault();
      this._closeSlashMenu();
      return true;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const len = st.items.length;
      st.activeIdx = (st.activeIdx + (e.key === "ArrowDown" ? 1 : -1) + len) % len;
      menu.querySelectorAll(".doc-slash-item").forEach((el, i) => {
        el.classList.toggle("active", i === st.activeIdx);
        if (i === st.activeIdx) el.scrollIntoView({ block: "nearest" });
      });
      return true;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      this._applySlashItem(st.activeIdx);
      return true;
    }
    return false;
  }

  _applySlashItem(idx) {
    const st = this._slashState;
    if (!st || !st.items[idx] || !this.config) return;
    const item = st.items[idx];
    const blocks = this.config.blocks || [];
    const pos = blocks.findIndex((b) => b.id === st.blkId);
    this._closeSlashMenu();
    if (pos < 0) return;
    if (item.spec.type === "heading" || item.spec.type === "callout") {
      this._pushUndo();
      const blk = blocks[pos];
      blk.type = item.spec.type;
      if (item.spec.level) blk.level = item.spec.level;
      else delete blk.level;
      blk.text = "";
      delete blk.html;
      this.selectedBlockId = blk.id;
      this.renderStage();
      const newEl = this._getSurface()?.querySelector(`.doc-flow-node[data-blk-id="${CSS.escape(blk.id)}"]`);
      if (newEl) this._placeCaretInFlowNode(newEl, false);
      this.syncToolbarUI();
      this._renderOutline?.();
      this.renderProps();
      return;
    }
    // 原子块：移除空 `/` 占位段落并在原位插入目标块
    this._pushUndo();
    blocks.splice(pos, 1);
    this.selectedBlockId = pos > 0 ? blocks[pos - 1].id : null;
    this._addBlock(item.spec);
  }

  /** Word 同款选字即时迷你浮动格式栏（Mini Toolbar） */
  _refreshMiniToolbar() {
    let bar = document.getElementById("docMiniToolbar");
    const surface = this._getSurface();
    const rng = this._getActiveRangeInSurface();
    if (!surface || !rng || rng.collapsed || this.hfEditMode || this.liveDataPreview) {
      bar?.classList.remove("open");
      return;
    }
    const selTxt = rng.toString().trim();
    if (!selTxt) {
      bar?.classList.remove("open");
      return;
    }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "docMiniToolbar";
      bar.className = "doc-mini-toolbar";
      bar.innerHTML = `
        <button type="button" data-mini-cmd="bold" title="加粗 (Ctrl+B)"><b>B</b></button>
        <button type="button" data-mini-cmd="italic" title="斜体 (Ctrl+I)"><i>I</i></button>
        <button type="button" data-mini-cmd="underline" title="下划线 (Ctrl+U)"><u>U</u></button>
        <button type="button" data-mini-cmd="strike" title="删除线"><s>S</s></button>
        <span class="mini-sep"></span>
        <button type="button" data-mini-cmd="hilite" title="荧光黄高亮" style="background:#FEF08A;color:#854D0E;">A</button>
        <button type="button" data-mini-cmd="link" title="插入超链接">🔗</button>
        <button type="button" data-mini-cmd="clear" title="清除格式">✕</button>
      `;
      document.body.appendChild(bar);
      bar.addEventListener("mousedown", (ev) => {
        const btn = ev.target.closest("[data-mini-cmd]");
        if (!btn) return;
        ev.preventDefault();
        const cmd = btn.dataset.miniCmd;
        if (cmd === "bold") this._applyStyleToSelected({ bold: "toggle" });
        else if (cmd === "italic") this._applyStyleToSelected({ italic: "toggle" });
        else if (cmd === "underline") this._applyStyleToSelected({ underline: "toggle" });
        else if (cmd === "strike") this._applyStyleToSelected({ strike: "toggle" });
        else if (cmd === "hilite") this._applyStyleToSelected({ bg: "#FEF08A" });
        else if (cmd === "link") { bar.classList.remove("open"); this._openHyperlinkModal(); }
        else if (cmd === "clear") this._applyStyleToSelected({ __clearFmt: true });
      });
      document.addEventListener("mousedown", (ev) => {
        if (!ev.target?.closest?.("#docMiniToolbar")) bar.classList.remove("open");
      });
    }
    const rect = rng.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      bar.classList.remove("open");
      return;
    }
    bar.classList.add("open");
    const bw = bar.offsetWidth || 210;
    const left = Math.max(8, Math.min(window.innerWidth - bw - 8, rect.left + rect.width / 2 - bw / 2));
    const top = rect.top > 48 ? rect.top - 38 : rect.bottom + 8;
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
  }

  /** 隐藏整表选中浮动快捷弹窗 */
  _hideStblTablePopup() {
    document.getElementById("docStblTablePopup")?.classList.remove("open");
  }

  /** 弹出整表选中浮动快捷弹窗（选满全部单元格 / 点击整表柄后即时呈现，支持一键打开表格参数弹窗与样式调整） */
  _showStblTablePopup(bid) {
    if (!bid || this.liveDataPreview) {
      this._hideStblTablePopup();
      return;
    }
    const blk = this.config?.blocks?.find((b) => b.id === bid);
    const wrap = document.querySelector(`[data-stbl-wrap="${CSS.escape(bid)}"]`);
    if (!blk?.staticGrid || !wrap) {
      this._hideStblTablePopup();
      return;
    }
    let popup = document.getElementById("docStblTablePopup");
    if (!popup) {
      popup = document.createElement("div");
      popup.id = "docStblTablePopup";
      popup.className = "doc-stbl-table-popup";
      popup.innerHTML = `
        <button type="button" data-tp-act="bold" title="加粗"><b>B</b></button>
        <button type="button" data-tp-act="italic" title="斜体"><i>I</i></button>
        <span class="tp-sep"></span>
        <button type="button" data-tp-pop="align" title="九宫格对齐">┼ 对齐</button>
        <button type="button" data-tp-pop="fg" title="文字颜色">A 文字色</button>
        <button type="button" data-tp-pop="bg" title="单元格底纹">🎨 底纹</button>
        <button type="button" data-tp-pop="border" title="边框与表格样式">⊞ 边框</button>
        <span class="tp-sep"></span>
        <button type="button" data-tp-pop="insert" title="插入行或列">⊞ 插入▾</button>
        <button type="button" class="danger" data-tp-pop="delete" title="删除行/列/表格">✕ 删除▾</button>
        <button type="button" data-tp-act="distCols" title="平均分布各列">⇄ 分布列</button>
        <button type="button" data-tp-act="openTblModal" title="打开表格属性弹窗">⚙ 表格属性</button>
      `;
      document.body.appendChild(popup);
      popup.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      popup.addEventListener("click", async (ev) => {
        const curBid = popup.dataset.bid;
        if (!curBid) return;
        const popBtn = ev.target.closest("[data-tp-pop]");
        if (popBtn) {
          ev.stopPropagation();
          this._openStblPopover(popBtn.dataset.tpPop, curBid, popBtn);
          return;
        }
        const actBtn = ev.target.closest("[data-tp-act]");
        if (!actBtn) return;
        ev.stopPropagation();
        const act = actBtn.dataset.tpAct;
        if (act === "openTblModal") {
          this._hideStblTablePopup();
          const curBlk = this.config?.blocks?.find((b) => b.id === curBid);
          if (curBlk) this._openDocTableModal(curBlk);
          return;
        }
        if (act === "delTableConfirm") {
          this._hideStblTablePopup();
          this.openModal(
            "删除表格",
            `<div style="font-size:13px;line-height:1.6;">确认删除当前选中的整个表格？删除后可通过 <b>Ctrl+Z</b> 撤销。</div>`,
            `<button type="button" class="btn" id="docDelTblCancel">取消</button><button type="button" class="btn btn-danger" id="docDelTblOk">删除表格</button>`
          );
          const cancelBtn = document.getElementById("docDelTblCancel");
          cancelBtn?.focus();
          cancelBtn?.addEventListener("click", () => this.closeModal?.());
          document.getElementById("docDelTblOk")?.addEventListener("click", () => {
            this.closeModal?.();
            this._execStaticTableAction(curBid, "delTable");
          });
          return;
        }
        await this._execStaticTableAction(curBid, act);
      });
      document.addEventListener("mousedown", (ev) => {
        if (
          !ev.target?.closest?.("#docStblTablePopup") &&
          !ev.target?.closest?.("#docStblPopover") &&
          !ev.target?.closest?.("[data-stbl-wrap]")
        ) {
          popup.classList.remove("open");
        }
      });
    }
    popup.dataset.bid = bid;
    popup.classList.add("open");
    const wr = wrap.getBoundingClientRect();
    const pw = popup.offsetWidth || 420;
    const ph = popup.offsetHeight || 32;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, wr.left + wr.width / 2 - pw / 2));
    const top = wr.top > ph + 16 ? wr.top - ph - 8 : Math.min(window.innerHeight - ph - 8, wr.bottom + 8);
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
  }

  /** Word 表格上下文弹出面板（文字色 / 单元格底纹 / 9宫格对齐 / 选区边框与整表预设） */
  _openStblPopover(kind, bid, anchorEl) {
    let pop = document.getElementById("docStblPopover");
    if (!pop) {
      pop = document.createElement("div");
      pop.id = "docStblPopover";
      pop.className = "doc-stbl-popover";
      document.body.appendChild(pop);
      document.addEventListener("mousedown", (ev) => {
        if (!ev.target?.closest?.("#docStblPopover") && !ev.target?.closest?.("[data-stbl-pop]") && !ev.target?.closest?.("[data-tp-pop]")) {
          pop.classList.remove("open");
        }
      });
    }
    if (pop.classList.contains("open") && pop.dataset.kind === kind && pop.dataset.bid === bid) {
      pop.classList.remove("open");
      return;
    }
    pop.dataset.kind = kind;
    pop.dataset.bid = bid;

    const blk = this.config?.blocks?.find((b) => b.id === bid);
    const g = blk?.staticGrid;
    const sel = g ? this._getStblNormSel(bid, g) : null;
    const curSt = sel && g ? (g.cells?.[`${sel.r1},${sel.c1}`]?.style || {}) : {};

    if (kind === "align") {
      const cells9 = [
        ["left|top", "↖", "靠上左对齐"], ["center|top", "↑", "靠上居中"], ["right|top", "↗", "靠上右对齐"],
        ["left|middle", "←", "左对齐·垂直居中"], ["center|middle", "┼", "水平垂直居中"], ["right|middle", "→", "右对齐·垂直居中"],
        ["left|bottom", "↙", "靠下左对齐"], ["center|bottom", "↓", "靠下居中"], ["right|bottom", "↘", "靠下右对齐"],
      ];
      const curKey = `${curSt.align || "left"}|${curSt.valign || "middle"}`;
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd">九宫格对齐（水平 × 垂直）</div>
        <div class="doc-stbl-align-grid">
          ${cells9.map(([v, sym, tip]) => `<button type="button" class="${v === curKey ? "active" : ""}" data-pop-act="align9" data-pop-val="${v}" title="${tip}">${sym}</button>`).join("")}
        </div>
      `;
    } else if (kind === "bg") {
      const bgColors = [
        "", "#F8FAFC", "#F1F5F9", "#EFF6FF", "#DBEAFE", "#E0E7FF",
        "#ECFDF5", "#DCFCE7", "#FEF9C3", "#FFEDD5", "#FEF2F2", "#FCE7F3",
        "#1E3A8A", "#0F172A", "#047857", "#B45309", "#B91C1C", "#4338CA",
      ];
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd">单元格底纹</div>
        <div class="doc-stbl-swatch-grid">
          ${bgColors.map((c) => `<button type="button" class="doc-stbl-swatch" data-pop-act="shade" data-pop-val="${c}" title="${c || "无底色"}" style="background:${c || "linear-gradient(135deg,#fff 45%,#ef4444 48%,#ef4444 52%,#fff 55%)"};"></button>`).join("")}
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:2px;">
          <input type="color" id="stblPopCustomBg" value="${curSt.bg && /^#/.test(curSt.bg) ? curSt.bg : "#EFF6FF"}" style="width:28px;height:22px;padding:0;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;" title="自定义底色" />
          <button type="button" class="btn btn-xs" data-pop-act="shade" data-pop-val="">清除底色</button>
        </div>
      `;
    } else if (kind === "fg") {
      const fgColors = [
        "", "#0F172A", "#334155", "#64748B", "#1D4ED8", "#2563EB",
        "#0284C7", "#059669", "#D97706", "#DC2626", "#7C3AED", "#FFFFFF",
      ];
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd">单元格文字颜色</div>
        <div class="doc-stbl-swatch-grid">
          ${fgColors.map((c) => `<button type="button" class="doc-stbl-swatch" data-pop-act="setTextColor" data-pop-val="${c}" title="${c || "默认文字色"}" style="background:${c || "linear-gradient(135deg,#fff 45%,#0f172a 48%,#0f172a 52%,#fff 55%)"};"></button>`).join("")}
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:2px;">
          <input type="color" id="stblPopCustomFg" value="${curSt.color && /^#/.test(curSt.color) ? curSt.color : "#1D4ED8"}" style="width:28px;height:22px;padding:0;border:1px solid var(--border-color);border-radius:4px;cursor:pointer;" title="自定义文字色" />
          <button type="button" class="btn btn-xs" data-pop-act="setTextColor" data-pop-val="">默认色</button>
        </div>
      `;
    } else if (kind === "border") {
      const bCol = curSt.borderColor && /^#/.test(curSt.borderColor) ? curSt.borderColor : "#334155";
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd" style="display:flex;align-items:center;justify-content:space-between;">
          <span>选区边框</span>
          <input type="color" id="stblPopBdrColor" value="${bCol}" style="width:24px;height:18px;padding:0;border:1px solid var(--border-color);border-radius:3px;cursor:pointer;" title="边框颜色" />
        </div>
        <div class="doc-stbl-bdr-grid">
          <button type="button" data-pop-bdr="all">全框线</button>
          <button type="button" data-pop-bdr="outer">外框线</button>
          <button type="button" data-pop-bdr="thickOuter">粗外框</button>
          <button type="button" data-pop-bdr="inner">内部框</button>
          <button type="button" data-pop-bdr="top">上框线</button>
          <button type="button" data-pop-bdr="bottom">下框线</button>
          <button type="button" data-pop-bdr="left">左框线</button>
          <button type="button" data-pop-bdr="right">右框线</button>
          <button type="button" data-pop-bdr="none">无框线</button>
        </div>
        <div class="doc-stbl-pop-hd" style="margin-top:4px;">整表风格预设</div>
        <div class="doc-stbl-bdr-grid" style="grid-template-columns:repeat(2,1fr);">
          <button type="button" data-pop-act="setTblStyle" data-pop-val="grid">标准网格</button>
          <button type="button" data-pop-act="setTblStyle" data-pop-val="three_line">学术三线</button>
          <button type="button" data-pop-act="setTblStyle" data-pop-val="zebra">商务斑马</button>
          <button type="button" data-pop-act="setTblStyle" data-pop-val="borderless">无框表</button>
        </div>
      `;
    } else if (kind === "insert") {
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd">插入行列</div>
        <div class="doc-stbl-bdr-grid" style="grid-template-columns:1fr;">
          <button type="button" data-pop-act="addColLeft">← 在左侧插入列</button>
          <button type="button" data-pop-act="addColRight">→ 在右侧插入列</button>
          <button type="button" data-pop-act="addRowAbove">↑ 在上方插入行</button>
          <button type="button" data-pop-act="addRowBelow">↓ 在下方插入行</button>
        </div>
      `;
    } else if (kind === "delete") {
      pop.innerHTML = `
        <div class="doc-stbl-pop-hd">删除操作</div>
        <div class="doc-stbl-bdr-grid" style="grid-template-columns:1fr;">
          <button type="button" data-pop-act="delRow">删除选中行</button>
          <button type="button" data-pop-act="delCol">删除选中列</button>
          <button type="button" data-pop-act="clearCells">清空表格内容</button>
          <button type="button" data-pop-deltbl="1" style="color:var(--danger,#dc2626);">✕ 删除整个表格</button>
        </div>
      `;
    }

    pop.querySelectorAll("[data-pop-deltbl]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", () => {
        pop.classList.remove("open");
        this._hideStblTablePopup();
        this.openModal(
          "删除表格",
          `<div style="font-size:13px;line-height:1.6;">确认删除当前选中的整个表格？删除后可通过 <b>Ctrl+Z</b> 撤销。</div>`,
          `<button type="button" class="btn" id="docDelTblCancel">取消</button><button type="button" class="btn btn-danger" id="docDelTblOk">删除表格</button>`
        );
        const cancelBtn = document.getElementById("docDelTblCancel");
        cancelBtn?.focus();
        cancelBtn?.addEventListener("click", () => this.closeModal?.());
        document.getElementById("docDelTblOk")?.addEventListener("click", () => {
          this.closeModal?.();
          this._execStaticTableAction(bid, "delTable");
        });
      });
    });

    pop.querySelectorAll("[data-pop-act]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", () => {
        pop.classList.remove("open");
        this._execStaticTableAction(bid, btn.dataset.popAct, btn.dataset.popVal ?? "");
      });
    });
    pop.querySelectorAll("[data-pop-bdr]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => { ev.preventDefault(); ev.stopPropagation(); });
      btn.addEventListener("click", () => {
        const col = document.getElementById("stblPopBdrColor")?.value || "#334155";
        pop.classList.remove("open");
        this._execStaticTableAction(bid, "setBorder", `${btn.dataset.popBdr}|${col}`);
      });
    });
    document.getElementById("stblPopCustomBg")?.addEventListener("change", (e) => {
      pop.classList.remove("open");
      this._execStaticTableAction(bid, "shade", e.target.value);
    });
    document.getElementById("stblPopCustomFg")?.addEventListener("change", (e) => {
      pop.classList.remove("open");
      this._execStaticTableAction(bid, "setTextColor", e.target.value);
    });

    pop.classList.add("open");
    const ar = anchorEl.getBoundingClientRect();
    const pw = pop.offsetWidth || 190;
    const ph = pop.offsetHeight || 150;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, ar.left));
    const top = ar.bottom + ph + 8 <= window.innerHeight ? ar.bottom + 4 : Math.max(8, ar.top - ph - 4);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
}
