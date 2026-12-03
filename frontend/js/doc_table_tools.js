/**
 * 文档静态表格高阶独立工具模块（从 designer_doc.js 拆离减负）：
 * 1. 斜线表头（一分为二 / 一分为三）SVG 渲染与配置弹窗
 * 2. 增强型单元格公式求值器（兼容 ABOVE/LEFT 与 A1 坐标区间 + 安全四则运算）
 * 3. 单元格数值格式化（千分位 / 两位小数 / 百分比 / 货币）
 * 4. 100% 兼容 Excel / WPS 的合并格与配色 HTML 剪贴板序列化
 */

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 渲染斜线表头单元格内部 SVG 与分区标题 */
export function buildDiagonalCellHtml(diag, lineColor = "#334155") {
  if (!diag || !diag.mode || diag.mode === "none") return "";
  const col = escHtml(lineColor || "#334155");
  const tr = escHtml(diag.topRight || "");
  const bl = escHtml(diag.bottomLeft || "");
  const mid = escHtml(diag.mid || "");
  if (diag.mode === "three") {
    return `<div class="doc-stbl-diag is-three" contenteditable="false">
      <svg class="doc-stbl-diag-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
        <line x1="0" y1="0" x2="100" y2="54" stroke="${col}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
        <line x1="0" y1="0" x2="54" y2="100" stroke="${col}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
      </svg>
      <span class="diag-tr">${tr}</span>
      <span class="diag-mid">${mid}</span>
      <span class="diag-bl">${bl}</span>
    </div>`;
  }
  return `<div class="doc-stbl-diag is-two" contenteditable="false">
    <svg class="doc-stbl-diag-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
      <line x1="0" y1="0" x2="100" y2="100" stroke="${col}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
    </svg>
    <span class="diag-tr">${tr}</span>
    <span class="diag-bl">${bl}</span>
  </div>`;
}

/** 生成斜线表头设置弹窗表单 HTML */
export function buildDiagonalModalHtml(curDiag = null) {
  const mode = curDiag?.mode || "two";
  const tr = escHtml(curDiag?.topRight || "列项");
  const mid = escHtml(curDiag?.mid || "分类");
  const bl = escHtml(curDiag?.bottomLeft || "行项");
  return `
    <div style="display:grid;grid-template-columns:76px 1fr;gap:8px 10px;align-items:center;padding:4px 0;">
      <label style="font-size:12px;color:var(--text-secondary);">斜线类型</label>
      <select class="ctrl-select" id="docDiagMode">
        <option value="two" ${mode === "two" ? "selected" : ""}>一分为二（单斜线）</option>
        <option value="three" ${mode === "three" ? "selected" : ""}>一分为三（双斜线）</option>
        <option value="none" ${mode === "none" ? "selected" : ""}>清除斜线表头</option>
      </select>
      <label style="font-size:12px;color:var(--text-secondary);">右上标题</label>
      <input class="ctrl-input" id="docDiagTR" value="${tr}" placeholder="如：月份 / 指标" />
      <label id="docDiagMidLbl" style="font-size:12px;color:var(--text-secondary);${mode === "three" ? "" : "display:none;"}">中间标题</label>
      <input class="ctrl-input" id="docDiagMid" value="${mid}" placeholder="如：类别" style="${mode === "three" ? "" : "display:none;"}" />
      <label style="font-size:12px;color:var(--text-secondary);">左下标题</label>
      <input class="ctrl-input" id="docDiagBL" value="${bl}" placeholder="如：部门 / 项目" />
    </div>
  `;
}

/** 将 A1 坐标（如 B2 / AA10）转为 0-based { r, c } */
export function parseA1Coord(ref) {
  const m = String(ref || "").trim().toUpperCase().match(/^([A-Z]{1,3})(\d{1,4})$/);
  if (!m) return null;
  let col = 0;
  for (let i = 0; i < m[1].length; i++) {
    col = col * 26 + (m[1].charCodeAt(i) - 64);
  }
  const row = Number(m[2]) - 1;
  if (row < 0 || col < 1) return null;
  return { r: row, c: col - 1 };
}

/** 安全计算纯数值四则表达式（仅允许数字、小数点、+-* /、括号与空格，绝不执行任意代码） */
function evalSafeArithmetic(expr) {
  const s = String(expr || "").replace(/\s+/g, "");
  if (!s || !/^[0-9.+\-*/()]+$/.test(s)) return null;
  const tokens = s.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
  if (!tokens || tokens.join("") !== s) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const parseExpr = () => {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = tokens[pos++];
      const rhs = parseTerm();
      val = op === "+" ? val + rhs : val - rhs;
    }
    return val;
  };
  const parseTerm = () => {
    let val = parseFactor();
    while (peek() === "*" || peek() === "/") {
      const op = tokens[pos++];
      const rhs = parseFactor();
      val = op === "*" ? val * rhs : (rhs === 0 ? 0 : val / rhs);
    }
    return val;
  };
  const parseFactor = () => {
    if (peek() === "+") { pos++; return parseFactor(); }
    if (peek() === "-") { pos++; return -parseFactor(); }
    if (peek() === "(") {
      pos++;
      const v = parseExpr();
      if (peek() === ")") pos++;
      return v;
    }
    const tok = tokens[pos++];
    const n = Number(tok);
    return Number.isFinite(n) ? n : 0;
  };
  const out = parseExpr();
  return Number.isFinite(out) ? out : null;
}

/** 增强型静态表格公式求值：支持 ABOVE/LEFT 及 A1 坐标区间 + 四则运算 */
export function evalStaticTableFormula(rawExpr, g, curR, curC) {
  const expr = String(rawExpr || "").trim();
  if (!expr.startsWith("=")) return null;
  const body = expr.slice(1).trim().toUpperCase();
  const rows = Number(g?.rows || 0);
  const cols = Number(g?.cols || 0);

  const readNum = (r, c) => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) return null;
    const cell = g.cells?.[`${r},${c}`];
    if (!cell) return null;
    const raw = String(cell.display ?? cell.value ?? "").trim();
    if (!raw || raw.startsWith("=")) return null;
    const cleaned = raw.replace(/[,¥$￥%\s]/g, "");
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return null;
    return raw.endsWith("%") ? n / 100 : n;
  };

  const aggNums = (fn, nums) => {
    if (fn === "COUNT") return nums.length;
    if (!nums.length) return 0;
    if (fn === "SUM") return nums.reduce((a, b) => a + b, 0);
    if (fn === "AVERAGE" || fn === "AVG") return nums.reduce((a, b) => a + b, 0) / nums.length;
    if (fn === "MAX") return Math.max(...nums);
    if (fn === "MIN") return Math.min(...nums);
    return 0;
  };

  // 1. 替换 SUM/AVERAGE/AVG/MIN/MAX/COUNT(...) 函数调用
  let expanded = body.replace(/(SUM|AVERAGE|AVG|MIN|MAX|COUNT)\s*\(([^()]+)\)/g, (_, fn, argStr) => {
    const arg = argStr.trim();
    const nums = [];
    if (arg === "ABOVE") {
      for (let rr = curR - 1; rr >= 0; rr--) {
        const v = readNum(rr, curC);
        if (v !== null) nums.push(v);
      }
    } else if (arg === "LEFT") {
      for (let cc = curC - 1; cc >= 0; cc--) {
        const v = readNum(curR, cc);
        if (v !== null) nums.push(v);
      }
    } else {
      arg.split(",").forEach((part) => {
        const p = part.trim();
        if (p.includes(":")) {
          const [p1, p2] = p.split(":");
          const a = parseA1Coord(p1);
          const b = parseA1Coord(p2);
          if (a && b) {
            const r1 = Math.min(a.r, b.r), r2 = Math.max(a.r, b.r);
            const c1 = Math.min(a.c, b.c), c2 = Math.max(a.c, b.c);
            for (let rr = r1; rr <= r2; rr++) {
              for (let cc = c1; cc <= c2; cc++) {
                if (rr === curR && cc === curC) continue;
                const v = readNum(rr, cc);
                if (v !== null) nums.push(v);
              }
            }
          }
        } else {
          const pt = parseA1Coord(p);
          if (pt && !(pt.r === curR && pt.c === curC)) {
            const v = readNum(pt.r, pt.c);
            if (v !== null) nums.push(v);
          } else {
            const lit = Number(p);
            if (Number.isFinite(lit)) nums.push(lit);
          }
        }
      });
    }
    return String(aggNums(fn, nums));
  });

  // 2. 替换独立 A1 单元格坐标引用（如 A2*B2、=(C2-B2)/B2）
  expanded = expanded.replace(/\b([A-Z]{1,3}\d{1,4})\b/g, (tok) => {
    const pt = parseA1Coord(tok);
    if (!pt || (pt.r === curR && pt.c === curC)) return "0";
    const v = readNum(pt.r, pt.c);
    return String(v !== null ? v : 0);
  });

  return evalSafeArithmetic(expanded);
}

/** 按指定格式字符串格式化单元格数值 */
export function formatTableCellNumber(val, numFmt = "") {
  const raw = String(val ?? "").trim();
  if (!raw) return "";
  const cleaned = raw.replace(/[,¥$￥%\s]/g, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return raw;
  const actual = raw.endsWith("%") && numFmt !== "0.0%" ? n / 100 : n;
  if (!numFmt) {
    return Number.isInteger(actual) ? String(actual) : String(Number(actual.toFixed(4)));
  }
  if (numFmt === "#,##0") {
    return Math.round(actual).toLocaleString("en-US");
  }
  if (numFmt === "#,##0.00") {
    return actual.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (numFmt === "0.0%") {
    const pctVal = raw.endsWith("%") ? n : actual * 100;
    return `${pctVal.toFixed(1)}%`;
  }
  if (numFmt === "¥#,##0.00") {
    return `¥${actual.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return raw;
}

/** 生成 100% 兼容 Excel / WPS 粘贴的 HTML <table>（含合并单元格 rowspan/colspan 与真实底色/字色/边框） */
export function buildExcelCompatibleTableHtml(blk, g, sel) {
  const skip = new Set();
  const spanMap = new Map();
  (g.merges || []).forEach((m) => {
    if (m.r2 < sel.r1 || m.r1 > sel.r2 || m.c2 < sel.c1 || m.c1 > sel.c2) return;
    const mr1 = Math.max(sel.r1, m.r1);
    const mc1 = Math.max(sel.c1, m.c1);
    const mr2 = Math.min(sel.r2, m.r2);
    const mc2 = Math.min(sel.c2, m.c2);
    const rs = mr2 - mr1 + 1;
    const cs = mc2 - mc1 + 1;
    if (rs > 1 || cs > 1) {
      spanMap.set(`${mr1},${mc1}`, { rs, cs });
      for (let rr = mr1; rr <= mr2; rr++) {
        for (let cc = mc1; cc <= mc2; cc++) {
          if (rr !== mr1 || cc !== mc1) skip.add(`${rr},${cc}`);
        }
      }
    }
  });

  const htmlRows = [];
  for (let r = sel.r1; r <= sel.r2; r++) {
    const tds = [];
    const rhPx = g.rowHeights?.[String(r)] ? ` style="height:${Number(g.rowHeights[String(r)])}px;"` : "";
    for (let c = sel.c1; c <= sel.c2; c++) {
      const k = `${r},${c}`;
      if (skip.has(k)) continue;
      const cell = g.cells?.[k] || {};
      const st = cell.style || {};
      const sp = spanMap.get(k);
      const spAttr = sp ? `${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ""}${sp.cs > 1 ? ` colspan="${sp.cs}"` : ""}` : "";
      const bCol = st.borderColor || "#334155";
      const bW = st.borderWidth || "1px";
      const sideCss = (side, val) => {
        if (!val) return `border-${side}:1px solid ${bCol}`;
        if (val === "none") return `border-${side}:none`;
        if (val === "thick") return `border-${side}:2px solid ${bCol}`;
        if (val === "dashed") return `border-${side}:${bW} dashed ${bCol}`;
        if (val === "double") return `border-${side}:3px double ${bCol}`;
        return `border-${side}:${bW} solid ${bCol}`;
      };
      const css = [
        sideCss("top", st.borderTop),
        sideCss("bottom", st.borderBottom),
        sideCss("left", st.borderLeft),
        sideCss("right", st.borderRight),
        "padding:4px 6px",
        st.bg ? `background:${st.bg}` : "",
        st.color ? `color:${st.color}` : "",
        st.bold ? "font-weight:700" : "",
        st.italic ? "font-style:italic" : "",
        st.align ? `text-align:${st.align}` : "",
        st.valign ? `vertical-align:${st.valign}` : "vertical-align:middle",
      ].filter(Boolean).join(";");
      const val = String(cell.display ?? cell.value ?? "");
      tds.push(`<td${spAttr} style="${css}">${escHtml(val).replace(/\n/g, "<br>")}</td>`);
    }
    htmlRows.push(`<tr${rhPx}>${tds.join("")}</tr>`);
  }
  const wStyle = Number(blk?.w || 0) > 0 ? `width:${Math.round(Number(blk.w))}px;` : "width:100%;";
  return `<table style="border-collapse:collapse;${wStyle}"><tbody>${htmlRows.join("")}</tbody></table>`;
}
