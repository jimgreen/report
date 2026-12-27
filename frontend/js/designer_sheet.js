/**
 * Report V2.0 类 Excel 报表设计器：
 * - 完整类 Excel 右键上下文菜单（剪切/复制/粘贴/选择性粘贴/格式刷/插删行列/合并拆分/清除/边框/冻结/快速求和/条码/二维码/迷你图）
 * - 多步撤销/重做 (Ctrl+Z / Ctrl+Y) 与键盘导航 (方向键 / Delete / Ctrl+C / X / V)
 * - 列宽与行高双向拖拽、数据字典绑定、报表钻取、分组小计、条件预警与套打底图配置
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
import { uploadDataUrlAsAsset } from "./media_assets.js";
import { getShapeMeta } from "./doc_shapes.js";
import {
  TH_CLIP_BI_TAG,
  getDefaultWidgetStyle,
  pickDefaultDatasetForWidget,
  renderUniversalWidgetPalette,
  toReportWidgetFromBi,
  toReportWidgetFromDoc,
} from "./widget_library.js";
import {
  pickSmartDatasetFields,
  TH_CLIP_DOC_TAG,
  TH_CLIP_RPT_TAG,
  encodeThClip,
  decodeThClipFromHtml,
  readCrossTemplateClip,
  parseHtmlTableToGrid,
  parseTsvWithQuotes,
  extractCssClassRules,
  wrapCfHtml,
  shouldPreferImageFilePaste,
} from "./designer_doc.js";
import { t } from "./i18n.js";

function colToLetters(c) {
  let n = c + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function toA1(r, c) {
  return `${colToLetters(c)}${r + 1}`;
}

function fromA1(addr) {
  const m = /^([A-Za-z]+)(\d+)$/.exec(String(addr || "").trim());
  if (!m) return null;
  let c = 0;
  for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Math.max(0, Number(m[2]) - 1), c: Math.max(0, c - 1) };
}

export class SheetDesigner {
  constructor(ctx) {
    this.ctx = ctx; // { getDatasets, getReports, getDictionaries, refreshDatasets, onSaved, onPreviewReport, onShare }
    this.report = null;
    this.activeSheetIdx = 0;
    this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
    this.selMode = "cell"; // "cell" | "row" | "col"
    this.headerDragMode = null; // null | "row" | "col"
    this.extraSelections = [];
    this.dragging = false;
    this.dragAnchor = null;
    this.clipboard = null; // { rows, cols, cells: [][], cutBounds?: {r1,c1,r2,c2} }
    this.formatBrushStyle = null;
    this.formatBrushLocked = false;
    this.evalPreviewMode = true;
    this.cellDisplayMode = "semantic"; // "semantic" | "live" | "formula"
    this.paperLightMode = false;
    this.spotlightMode = false;
    this.eyeCareMode = false;
    this.pageBreakPreviewMode = false;
    this._traceArrows = null;
    this._diffHighlights = new Set();
    this._formulaEditing = false;
    this._activeFormulaInput = null;
    this._formulaOrigin = null; // { sheetIdx, r, c }
    this._formulaSwitchingSheet = false;
    this._formulaPicking = false;
    this._formulaPickAnchor = null;
    this._inlineFinishFn = null;
    this.undoStack = [];
    this.redoStack = [];
    this._watchList = [];
    this._watchWindowOpen = false;
    this._bound = false;
  }

  get sheet() {
    if (!this.report || !this.report.config || !this.report.config.sheets) return null;
    return this.report.config.sheets[this.activeSheetIdx] || this.report.config.sheets[0];
  }

  get normSel() {
    return {
      r1: Math.min(this.sel.r1, this.sel.r2),
      r2: Math.max(this.sel.r1, this.sel.r2),
      c1: Math.min(this.sel.c1, this.sel.c2),
      c2: Math.max(this.sel.c1, this.sel.c2),
    };
  }

  snapshot(label = "编辑表单") {
    if (!this.report || !this.report.config) return;
    this.undoStack.push({
      state: JSON.stringify(this.report.config),
      label: String(label || "编辑表单"),
      ts: new Date().toTimeString().slice(0, 8),
    });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack = [];
  }

  _clampSheetAndSelection() {
    const sheets = this.report?.config?.sheets || [];
    if (!sheets.length) return;
    this.activeSheetIdx = Math.max(0, Math.min(sheets.length - 1, Number(this.activeSheetIdx || 0)));
    const sh = sheets[this.activeSheetIdx];
    const maxR = Math.max(0, (sh?.rows || 14) - 1);
    const maxC = Math.max(0, (sh?.cols || 10) - 1);
    const s = this.sel || { r1: 0, c1: 0, r2: 0, c2: 0 };
    this.sel = {
      r1: Math.max(0, Math.min(maxR, Number(s.r1 || 0))),
      c1: Math.max(0, Math.min(maxC, Number(s.c1 || 0))),
      r2: Math.max(0, Math.min(maxR, Number(s.r2 || 0))),
      c2: Math.max(0, Math.min(maxC, Number(s.c2 || 0))),
    };
    this.extraSelections = [];
  }

  undo(steps = 1) {
    if (!this.undoStack.length || !this.report) {
      showToast("没有可撤销的表单修改", "info");
      return;
    }
    const n = Math.max(1, Math.min(Number(steps) || 1, this.undoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.undoStack.pop();
      const lbl = typeof item === "string" ? "编辑表单" : (item?.label || "编辑表单");
      this.redoStack.push({
        state: rawState ?? JSON.stringify(this.report.config),
        label: lbl,
        ts: new Date().toTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.report.config = JSON.parse(rawState);
    this._clampSheetAndSelection();
    this.renderAll();
    showToast(n > 1 ? `已连续撤销 ${n} 步（剩余 ${this.undoStack.length} 步）` : `已撤销（剩余 ${this.undoStack.length} 步）`, "info");
  }

  redo(steps = 1) {
    if (!this.redoStack.length || !this.report) {
      showToast("没有可重做的表单修改", "info");
      return;
    }
    const n = Math.max(1, Math.min(Number(steps) || 1, this.redoStack.length));
    let rawState = null;
    for (let i = 0; i < n; i++) {
      const item = this.redoStack.pop();
      const lbl = typeof item === "string" ? "重做表单" : (item?.label || "重做表单");
      this.undoStack.push({
        state: rawState ?? JSON.stringify(this.report.config),
        label: lbl,
        ts: new Date().toTimeString().slice(0, 8),
      });
      rawState = typeof item === "string" ? item : item?.state;
    }
    if (rawState) this.report.config = JSON.parse(rawState);
    this._clampSheetAndSelection();
    this.renderAll();
    showToast(n > 1 ? `已连续重做 ${n} 步（剩余 ${this.redoStack.length} 步）` : `已重做（剩余 ${this.redoStack.length} 步）`, "info");
  }

  init() {
    if (this._bound) return;
    this._bound = true;

    document.getElementById("rptNameInput")?.addEventListener("input", (e) => {
      if (this.report) this.report.name = e.target.value;
    });
    document.getElementById("btnRptRefreshDs").addEventListener("click", async () => {
      await this.ctx.refreshDatasets();
      this.renderDatasetTree();
    });
    document.getElementById("btnRptSave").addEventListener("click", () => this.save());
    document.getElementById("btnRptCheck")?.addEventListener("click", () => this.runDataHealthCheck());
    document.getElementById("btnRptPreview").addEventListener("click", () => {
      if (this.report) this.ctx.onPreviewReport(this.report.id, this.report.config);
    });
    document.getElementById("btnRptSplitPreview")?.addEventListener("click", () => this.toggleSplitLivePreview());
    document.getElementById("btnRptViTheme")?.addEventListener("click", () => this.openViThemeModal());
    document.getElementById("btnRptExportCfg").addEventListener("click", () => this.exportConfigJson());
    const xlInp = document.getElementById("rptExcelTplInput");
    document.getElementById("btnRptImportExcel")?.addEventListener("click", () => xlInp?.click());
    xlInp?.addEventListener("change", async () => {
      const f = xlInp.files?.[0];
      xlInp.value = "";
      if (f) await this._openExcelImportModal(f);
    });
    document.getElementById("btnRptVersions").addEventListener("click", () => {
      if (this.report && this.ctx.onShowVersions) this.ctx.onShowVersions("report", this.report.id, (restored) => { this.report = restored; this.renderAll(); });
    });
    document.getElementById("btnRptShare").addEventListener("click", () => {
      if (this.report && this.ctx.onShare) this.ctx.onShare("report", this.report.id);
    });
    document.getElementById("btnRptFindToggle").addEventListener("click", () => {
      const bar = document.getElementById("rptFindBar");
      bar.classList.toggle("open");
      if (bar.classList.contains("open")) document.getElementById("rptFindInput").focus();
    });
    document.getElementById("rptFindInput")?.addEventListener("input", () => this.findInSheet(0));
    document.getElementById("rptFindInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.findInSheet(e.shiftKey ? -1 : 1);
      }
    });
    document.getElementById("btnRptFindPrev")?.addEventListener("click", () => this.findInSheet(-1));
    document.getElementById("btnRptFindNext")?.addEventListener("click", () => this.findInSheet(1));
    document.getElementById("btnRptFindAll")?.addEventListener("click", () => this.findInSheet("all"));
    document.getElementById("btnRptGoToSpecial")?.addEventListener("click", () => this._openGoToSpecialModal());
    document.getElementById("btnRptReplaceOne")?.addEventListener("click", () => this.replaceOneInSheet());
    document.getElementById("chkRptFindCase")?.addEventListener("change", () => this.findInSheet(0));
    document.getElementById("btnRptReplaceAll").addEventListener("click", () => this.replaceInSheet());
    document.getElementById("btnRptFindClose").addEventListener("click", () => {
      document.getElementById("rptFindBar").classList.remove("open");
      const st = document.getElementById("rptFindStat");
      if (st) st.textContent = "";
      const listEl = document.getElementById("rptFindAllList");
      if (listEl) {
        listEl.style.display = "none";
        listEl.innerHTML = "";
      }
    });
    document.getElementById("selRptAddWidget")?.addEventListener("change", (e) => {
      const wType = e.target.value;
      e.target.value = "";
      if (wType) this.addEmbeddedChart(wType);
    });

    // 表单左栏「字段 / 组件(22) / 模板」三页签切换
    const rptLTabGrp = document.getElementById("rptLeftTabGroup");
    rptLTabGrp?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rpt-ltab]");
      if (!btn) return;
      const tab = btn.dataset.rptLtab;
      rptLTabGrp.querySelectorAll("[data-rpt-ltab]").forEach((b) => b.classList.toggle("active", b === btn));
      const dsTree = document.getElementById("rptDatasetTree");
      const wPane = document.getElementById("rptLeftWidgetsPane");
      const tPane = document.getElementById("rptLeftTemplatesPane");
      if (dsTree) dsTree.style.display = tab === "fields" ? "" : "none";
      if (wPane) wPane.style.display = tab === "widgets" ? "" : "none";
      if (tPane) tPane.style.display = tab === "templates" ? "" : "none";
      if (tab === "widgets") {
        renderUniversalWidgetPalette(document.getElementById("rptWidgetPaletteGrid"), (wtype) => this.addEmbeddedChart(wtype), {
          itemClass: "palette-item",
        });
      } else if (tab === "templates") {
        this.renderSceneTemplateTree();
      }
    });
    renderUniversalWidgetPalette(document.getElementById("rptWidgetPaletteGrid"), (wtype) => this.addEmbeddedChart(wtype), {
      itemClass: "palette-item",
    });

    // 格式与结构工具栏（完整类 Excel 顶栏）
    document.getElementById("btnRptUndo").addEventListener("click", () => this.undo());
    document.getElementById("btnRptRedo").addEventListener("click", () => this.redo());
    document.getElementById("btnRptUndoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.undoStack, "undo", (k) => this.undo(k));
    });
    document.getElementById("btnRptRedoHist")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openUndoHistoryPopover(e.currentTarget, this.redoStack, "redo", (k) => this.redo(k));
    });
    const btnFmtBrush = document.getElementById("btnRptFormatBrush");
    btnFmtBrush?.addEventListener("mousedown", (e) => e.preventDefault());
    btnFmtBrush?.addEventListener("click", (e) => {
      // 双击的第 2 次 click 交给 dblclick 处理，避免误取消
      if (e.detail >= 2) return;
      if (this.formatBrushStyle) {
        this._setFormatBrush(null, false);
      } else {
        const srcSt = JSON.parse(JSON.stringify(this.getCell(this.sel.r1, this.sel.c1).style || {}));
        this._setFormatBrush(srcSt, false);
        showToast("格式刷已就绪：点击或拖选目标区域即可刷格式（双击可连续刷）", "info");
      }
    });
    btnFmtBrush?.addEventListener("dblclick", (e) => {
      e.preventDefault();
      const srcSt = JSON.parse(JSON.stringify(this.getCell(this.sel.r1, this.sel.c1).style || {}));
      this._setFormatBrush(srcSt, true);
      showToast("格式刷已连续锁定（按 Esc 或再点取消）", "info");
    });
    document.getElementById("selRptRotate")?.addEventListener("change", (e) => {
      this.applyStyle({ textRotate: e.target.value || "" });
    });
    document.getElementById("chkRptEvalPreview")?.addEventListener("change", (e) => {
      this.evalPreviewMode = e.target.checked;
      this.renderGrid();
    });
    document.getElementById("selRptFont")?.addEventListener("change", (e) => this.applyStyle({ fontFamily: e.target.value }));
    document.getElementById("btnBold")?.addEventListener("click", () => this.toggleStyle("bold"));
    document.getElementById("btnItalic")?.addEventListener("click", () => this.toggleStyle("italic"));
    document.getElementById("btnUnderline")?.addEventListener("click", () => this.toggleStyle("underline"));
    document.getElementById("btnStrike")?.addEventListener("click", () => this.toggleStyle("strike"));
    document.getElementById("btnWrap")?.addEventListener("click", () => this.toggleStyle("wrap"));
    document.getElementById("selFontSize")?.addEventListener("change", (e) => this.applyStyle({ fontSize: Number(e.target.value) }));
    document.getElementById("selAlign")?.addEventListener("change", (e) => this.applyStyle({ align: e.target.value }));
    document.getElementById("selVAlign")?.addEventListener("change", (e) => this.applyStyle({ valign: e.target.value }));
    document.getElementById("inpTextColor")?.addEventListener("input", (e) => this.applyStyle({ color: e.target.value }));
    document.getElementById("inpBgColor")?.addEventListener("input", (e) => this.applyStyle({ bg: e.target.value }));
    document.getElementById("btnClearBg")?.addEventListener("click", () => this.applyStyle({ bg: "" }));
    document.getElementById("btnFmtCurrency")?.addEventListener("click", () => this.applyStyle({ format: "currency" }));
    document.getElementById("btnFmtPercent")?.addEventListener("click", () => this.applyStyle({ format: "percent" }));
    document.getElementById("btnFmtDecimal")?.addEventListener("click", () => this.applyStyle({ format: "number2" }));
    document.getElementById("btnFmtDecInc")?.addEventListener("click", () => this._stepDecimalPlaces(1));
    document.getElementById("btnFmtDecDec")?.addEventListener("click", () => this._stepDecimalPlaces(-1));
    document.getElementById("selRptNumFmt")?.addEventListener("change", (e) => {
      const v = e.target.value;
      if (v === "__custom__") {
        const cur = (this.getCell(this.sel.r1, this.sel.c1).style || {}).format || '0.0"万元"';
        const initFmt = cur === "general" ? '0.0"万元"' : cur;
        openQuickFormModal({
          title: "自定义数字格式",
          fields: [
            {
              name: "preset",
              label: "常用预设",
              type: "select",
              value: "",
              options: [
                { value: "", label: "— 选择预设 —" },
                { value: '0.0"万元"', label: '万元 (0.0"万元")' },
                { value: '#,##0.00"元"', label: '金额 (#,##0.00"元")' },
                { value: "0.00%", label: "两位百分比 (0.00%)" },
                { value: "#,##0", label: "千分位整数 (#,##0)" },
                { value: "yyyy-mm-dd", label: "日期 (yyyy-mm-dd)" },
              ],
            },
            { name: "fmt", label: "格式代码", type: "text", mono: true, value: initFmt, placeholder: '如 0.0"万元" 或 #,##0.00' },
          ],
          onRender: (mask) => {
            const pSel = mask.querySelector('[data-qfm-key="preset"]');
            const fInp = mask.querySelector('[data-qfm-key="fmt"]');
            pSel?.addEventListener("change", () => { if (pSel.value && fInp) fInp.value = pSel.value; });
          },
          onConfirm: (vals) => {
            const custom = String(vals.fmt || "").trim();
            if (custom) this.applyStyle({ format: custom });
            else this.syncSelectionUI();
          },
        });
        this.syncSelectionUI();
        return;
      }
      this.applyStyle({ format: v || "general" });
    });
    document.getElementById("selRptQuickFn")?.addEventListener("change", (e) => {
      const fn = e.target.value;
      e.target.value = "";
      if (fn) this.insertQuickFormula(fn);
    });
    document.getElementById("btnRptFreeze")?.addEventListener("click", () => {
      if (!this.sheet) return;
      this.snapshot();
      const cur = this.sheet.freeze || { row: 0, col: 0 };
      if (cur.row > 0 || cur.col > 0) this.sheet.freeze = { row: 0, col: 0 };
      else this.sheet.freeze = { row: this.sel.r1, col: this.sel.c1 };
      this.renderGrid();
      this.syncSelectionUI();
    });
    document.getElementById("selRptZoom")?.addEventListener("change", (e) => {
      this.zoom = Number(e.target.value) || 1;
      this.renderGrid();
    });
    document.getElementById("btnMerge")?.addEventListener("click", () => this.mergeSelection());
    document.getElementById("btnUnmerge")?.addEventListener("click", () => this.unmergeSelection());
    document.getElementById("btnAddRow")?.addEventListener("click", () => {
      if (!this.sheet) return;
      this.snapshot();
      this.sheet.rows = (this.sheet.rows || 14) + 5;
      this.renderGrid();
    });
    document.getElementById("btnAddCol")?.addEventListener("click", () => {
      if (!this.sheet) return;
      this.snapshot();
      this.sheet.cols = (this.sheet.cols || 10) + 2;
      this.renderGrid();
    });

    // 绑定 WPS 表格风格 Ribbon 顶栏、弹出菜单、名称框回车定位与 fx 函数速选
    this._bindReportRibbonEvents();

    window.addEventListener("report:theme-changed", () => {
      if (document.getElementById("view-sheetDesigner")?.classList.contains("active")) {
        this.renderLiveWidgetsPreview();
      }
    });

    const fInput = document.getElementById("rptFormulaInput");
    const fBarWrap = document.getElementById("rptFormulaBarWrap");
    const fExpandBtn = document.getElementById("btnRptFormulaExpand");
    fExpandBtn?.addEventListener("click", () => {
      if (!fBarWrap) return;
      const on = fBarWrap.classList.toggle("is-expanded");
      fExpandBtn.textContent = on ? "▴" : "▾";
      fExpandBtn.title = on ? "收起编辑栏" : "展开多行编辑栏";
    });
    document.getElementById("rptDispModeSeg")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-disp-mode]");
      if (!btn) return;
      const mode = btn.dataset.dispMode;
      this.cellDisplayMode = mode;
      this.showFormulasMode = mode === "formula";
      document.querySelectorAll("#rptDispModeSeg [data-disp-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      if (mode === "live") {
        if (!this.liveDataPreviewMode) {
          await this._toggleLiveDataPreview();
        } else {
          this.renderGrid();
        }
      } else {
        this.liveDataPreviewMode = false;
        this.renderDatasetTree();
        this.renderGrid();
      }
    });
    document.getElementById("btnRptPaperLight")?.addEventListener("click", (e) => {
      this.paperLightMode = !this.paperLightMode;
      e.currentTarget.classList.toggle("btn-active", this.paperLightMode);
      document.getElementById("rptGridViewport")?.classList.toggle("rpt-paper-light", this.paperLightMode);
      this.renderGrid();
    });
    // 监听全局暗/浅色主题切换，自动重绘表单网格以确保 WCAG 对比度实时适配
    if (!this._themeSchemeObserver && typeof MutationObserver !== "undefined") {
      this._themeSchemeObserver = new MutationObserver(() => {
        if (this.sheet && document.getElementById("view-sheetDesigner")?.classList.contains("active")) {
          this.renderGrid();
        }
      });
      this._themeSchemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme", "data-theme"] });
    }
    fInput.addEventListener("focus", () => {
      if (this._isCellProtectedLocked(this.sel.r1, this.sel.c1)) {
        fInput.blur();
        showToast("当前工作表已保护或单元格已锁定（可在视图栏解除保护或右键设为允许编辑）", "info");
        return;
      }
      this._formulaOrigVal = String(this.getCell(this.sel.r1, this.sel.c1)?.value ?? "");
      this._formulaSnapped = false;
      this._activeFormulaInput = fInput;
      const isEq = String(fInput.value || "").startsWith("=");
      this._formulaEditing = isEq;
      if (isEq && !this._formulaOrigin) {
        this._formulaOrigin = { sheetIdx: this.activeSheetIdx, r: this.sel.r1, c: this.sel.c1 };
      }
      this._applyFormulaRefHighlights(fInput.value);
      this._updateFormulaFnHint(fInput.value, fInput.selectionStart ?? fInput.value.length);
      this._updateFormulaAutocomplete(fInput);
    });
    fInput.addEventListener("input", (e) => {
      const val = e.target.value;
      if (!this._formulaSnapped) {
        this.snapshot();
        this._formulaSnapped = true;
      }
      this._activeFormulaInput = fInput;
      const isEq = String(val || "").startsWith("=");
      this._formulaEditing = isEq;
      if (isEq && !this._formulaOrigin) {
        this._formulaOrigin = { sheetIdx: this.activeSheetIdx, r: this.sel.r1, c: this.sel.c1 };
      }
      this._writeFormulaToOrigin(val);
      clearTimeout(this._formulaRenderTimer);
      this._formulaRenderTimer = setTimeout(() => {
        this.renderGrid();
        this._applyFormulaRefHighlights(fInput.value);
      }, 60);
      this._updateFormulaFnHint(val, fInput.selectionStart ?? val.length);
      this._updateFormulaAutocomplete(fInput);
    });
    fInput.addEventListener("keyup", () => {
      if (this._formulaEditing) {
        this._updateFormulaFnHint(fInput.value, fInput.selectionStart ?? fInput.value.length);
        this._updateFormulaAutocomplete(fInput);
      }
    });
    fInput.addEventListener("click", () => {
      if (this._formulaEditing) {
        this._updateFormulaFnHint(fInput.value, fInput.selectionStart ?? fInput.value.length);
        this._updateFormulaAutocomplete(fInput);
      }
    });
    fInput.addEventListener("keydown", (e) => {
      if (this._handleFormulaAcKeydown(e, fInput)) return;
      // Excel 同款 F4：循环切换光标附近单元格引用的绝对/相对锁定（A1 -> $A$1 -> A$1 -> $A1 -> A1）
      if (e.key === "F4") {
        e.preventDefault();
        this._toggleFormulaAbsRefAtCursor(fInput);
        return;
      }
      // Alt+Enter：公式栏内插入换行符并自动展开编辑栏
      if (e.key === "Enter" && e.altKey) {
        e.preventDefault();
        const s = fInput.selectionStart ?? fInput.value.length;
        const end = fInput.selectionEnd ?? s;
        fInput.value = `${fInput.value.slice(0, s)}\n${fInput.value.slice(end)}`;
        fInput.setSelectionRange(s + 1, s + 1);
        if (fBarWrap && !fBarWrap.classList.contains("is-expanded")) {
          fBarWrap.classList.add("is-expanded");
          if (fExpandBtn) fExpandBtn.textContent = "▴";
        }
        this._writeFormulaToOrigin(fInput.value);
        this.renderGrid();
        return;
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault();
        clearTimeout(this._formulaRenderTimer);
        let fillRaw = String(fInput.value || "");
        if (fillRaw.startsWith("=")) fillRaw = this._autoCloseFormulaParens(fillRaw);
        const { r1, c1, r2, c2 } = this.normSel;
        const baseR = this.sel.r1, baseC = this.sel.c1;
        this.snapshot();
        for (let rr = r1; rr <= r2; rr++) {
          for (let cc = c1; cc <= c2; cc++) {
            if (this._isCellProtectedLocked(rr, cc)) continue;
            const fv = fillRaw.startsWith("=") ? this._shiftFormulaRefs(fillRaw, rr - baseR, cc - baseC) : fillRaw;
            this.setCellValue(rr, cc, fv);
          }
        }
        this._formulaEditing = false;
        this._activeFormulaInput = null;
        this._clearFormulaRefHighlights();
        fInput.blur();
        this.renderGrid();
        this.syncSelectionUI();
        showToast(`已 Ctrl+Enter 批量填充 ${(r2 - r1 + 1) * (c2 - c1 + 1)} 个单元格`, "ok");
        return;
      }
      if ((e.key === "Enter" && !e.isComposing) || e.key === "Escape") {
        e.preventDefault();
        clearTimeout(this._formulaRenderTimer);
        if (e.key === "Escape" && this._formulaSnapped && this._formulaOrigVal !== undefined) {
          fInput.value = this._formulaOrigVal;
          this._writeFormulaToOrigin(this._formulaOrigVal);
        } else if (e.key === "Enter" && String(fInput.value || "").startsWith("=")) {
          const closed = this._autoCloseFormulaParens(fInput.value);
          if (closed !== fInput.value) {
            fInput.value = closed;
            this._writeFormulaToOrigin(closed);
          }
        }
        this._formulaSnapped = false;
        const orig = this._formulaOrigin;
        this._formulaEditing = false;
        this._activeFormulaInput = null;
        this._formulaOrigin = null;
        this._clearFormulaRefHighlights();
        this._updateFormulaFnHint("", 0);
        this._closeFormulaAutocomplete();
        fInput.blur();
        if (orig && orig.sheetIdx !== this.activeSheetIdx) {
          this.activeSheetIdx = orig.sheetIdx;
          this.sel = { r1: orig.r, c1: orig.c, r2: orig.r, c2: orig.c };
          this.renderAll();
        } else {
          this.renderGrid();
          this.syncSelectionUI();
        }
      }
    });
    fInput.addEventListener("blur", () => {
      setTimeout(() => {
        if (this._formulaSwitchingSheet || this._formulaPicking) {
          this._formulaSwitchingSheet = false;
          return;
        }
        if (document.activeElement !== fInput && !document.activeElement?.classList?.contains("grid-inline-editor")) {
          const orig = this._formulaOrigin;
          this._formulaEditing = false;
          this._activeFormulaInput = null;
          this._formulaOrigin = null;
          this._clearFormulaRefHighlights();
          this._updateFormulaFnHint("", 0);
          this._closeFormulaAutocomplete();
          if (orig && orig.sheetIdx !== this.activeSheetIdx) {
            this.activeSheetIdx = orig.sheetIdx;
            this.sel = { r1: orig.r, c1: orig.c, r2: orig.r, c2: orig.c };
            this.renderAll();
          }
        }
      }, 180);
    });

    // 全局键盘快捷键（仅当报表设计器激活、无弹窗且不在输入框/可编辑节点内时触发）
    window.addEventListener("keydown", (e) => {
      const panel = document.getElementById("view-sheetDesigner");
      if (!panel || !panel.classList.contains("active") || !this.sheet) return;
      if (document.querySelector(".modal-backdrop.open")) return;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || Boolean(document.activeElement?.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && !inInput) {
        e.preventDefault(); this.toggleStyle("bold"); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i" && !inInput) {
        e.preventDefault(); this.toggleStyle("italic"); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "u" && !inInput) {
        e.preventDefault(); this.toggleStyle("underline"); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && !inInput) {
        const wHit = this._getSelectedReportWidget();
        if (wHit) {
          e.preventDefault();
          this._pasteReportWidgetObject(wHit.ch);
          return;
        }
        e.preventDefault(); this._fillDownShortcut(); return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x") && !inInput && !document.activeElement?.isContentEditable) {
        const wHit = this._getSelectedReportWidget();
        if (wHit) {
          e.preventDefault();
          this.copySelection(e.key.toLowerCase() === "x", null);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r" && !inInput) {
        e.preventDefault(); this._fillRightShortcut(); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !inInput) {
        e.preventDefault();
        this.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) && !inInput) {
        e.preventDefault();
        this.redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        this.save();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "h")) {
        e.preventDefault();
        const bar = document.getElementById("rptFindBar");
        bar.classList.add("open");
        const targetInp = e.key.toLowerCase() === "h"
          ? (document.getElementById("rptReplaceInput") || document.getElementById("rptFindInput"))
          : document.getElementById("rptFindInput");
        targetInp?.focus();
        targetInp?.select?.();
        return;
      }
      if (e.key === "Escape" && (this.formatBrushStyle || this.formatBrushLocked)) {
        this._setFormatBrush(null, false);
        return;
      }
      if (inInput) return;

      if ((e.ctrlKey || e.metaKey) && (e.key === "`" || e.key === "~" || e.code === "Backquote")) {
        e.preventDefault();
        this.showFormulasMode = !this.showFormulasMode;
        this.renderGrid();
        this.syncSelectionUI();
        showToast(this.showFormulasMode ? "已切换「显示公式」视图 (Ctrl+~)" : "已恢复公式结果视图", "info");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        this.selectAllSheet();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e") {
        e.preventDefault();
        this._flashFillColumn();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") {
        e.preventDefault();
        this._openGoToSpecialModal();
      } else if (((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "p") || (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "q")) {
        e.preventDefault();
        this.openSheetActionPalette();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "1") {
        e.preventDefault();
        this._openCellFormatModal();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        this._openHyperlinkModal();
      } else if (e.altKey && (e.key === "=" || e.code === "Equal")) {
        // Excel 同款 Alt+=：一键自动求和
        e.preventDefault();
        this.insertQuickFormula("SUM");
      } else if ((e.ctrlKey || e.metaKey) && (e.key === ";" || e.key === ":" || e.code === "Semicolon")) {
        // Excel 同款 Ctrl+; 插入当前日期，Ctrl+Shift+; 插入当前时间
        e.preventDefault();
        const now = new Date();
        const pad2 = (n) => String(n).padStart(2, "0");
        const val = e.shiftKey
          ? `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`
          : `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
        this.snapshot();
        this.setCellValue(this.sel.r1, this.sel.c1, val);
        this.renderGrid();
        this.syncSelectionUI();
      } else if (e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "Space") {
        // Excel 同款 Shift+Space：选中当前整行
        e.preventDefault();
        const { r1, r2 } = this.normSel;
        this.sel = { r1, c1: 0, r2, c2: (this.sheet.cols || 10) - 1 };
        this.extraSelections = [];
        this._updateSelectionDomInPlace(true);
        this.syncSelectionUI();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === "Space") {
        // Excel 同款 Ctrl+Space：选中当前整列
        e.preventDefault();
        const { c1, c2 } = this.normSel;
        this.sel = { r1: 0, c1, r2: (this.sheet.rows || 14) - 1, c2 };
        this.extraSelections = [];
        this._updateSelectionDomInPlace(true);
        this.syncSelectionUI();
      } else if (e.shiftKey && e.key === "F2") {
        e.preventDefault();
        this._editCellComment(this.normSel.r1, this.normSel.c1);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (document.querySelector(".modal-backdrop.open")) return;
        if (document.activeElement?.isContentEditable) return;
        if (this._allSheetSelected) {
          e.preventDefault();
          this.clearSelection("all");
          return;
        }
        const vp = document.getElementById("rptGridViewport");
        const selCard = vp?.querySelector(".widget-overlay-card.selected[data-rw-idx], .float-back-handle.selected[data-rw-idx]");
        if (selCard && this.sheet && Array.isArray(this.sheet.charts)) {
          const idx = Number(selCard.dataset.rwIdx);
          if (idx >= 0 && idx < this.sheet.charts.length) {
            dismissInlineImageEditor();
            e.preventDefault();
            this.snapshot();
            this.sheet.charts.splice(idx, 1);
            this.renderGrid();
            this.renderLiveWidgetsPreview();
            this.renderInspector();
            return;
          }
        }
        e.preventDefault();
        this.clearSelection("value");
      } else if (e.key === "Enter" || e.key === "F2") {
        e.preventDefault();
        this._clearAllSheetSelectedFlag();
        const curStr = String(this.getCell(this.sel.r1, this.sel.c1)?.value || "");
        if (/^=(?:PY|PYTHON)\s*(?:\(|:)/i.test(curStr)) {
          this.openPythonFormulaModal();
        } else {
          this.startInlineEdit(this.sel.r1, this.sel.c1, null);
        }
      } else if (e.key === "F4" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this._lastStyleAction) {
          e.preventDefault();
          this._replayLastStyleAction();
        }
      } else if (e.key === "Tab") {
        e.preventDefault();
        this._clearAllSheetSelectedFlag();
        const maxC = (this.sheet.cols || 10) - 1;
        const curM = this._findMergeCovering(this.sel.r1, this.sel.c1);
        const stepC = e.shiftKey
          ? (curM ? curM.c1 - 1 : this.sel.c1 - 1)
          : (curM ? curM.c2 + 1 : this.sel.c1 + 1);
        const rawC = Math.max(0, Math.min(maxC, stepC));
        const dest = this._resolveMasterCell(this.sel.r1, rawC);
        this.extraSelections = [];
        this.sel = { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c };
        this._updateSelectionDomInPlace(true);
        this.syncSelectionUI();
        this.renderInspector();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && !e.isComposing) {
        e.preventDefault();
        this._clearAllSheetSelectedFlag();
        this.startInlineEdit(this.sel.r1, this.sel.c1, e.key);
      } else if (["Home", "End", "PageUp", "PageDown"].includes(e.key)) {
        e.preventDefault();
        this._clearAllSheetSelectedFlag();
        const maxR = Math.max(0, (this.sheet.rows || 14) - 1);
        const maxC = Math.max(0, (this.sheet.cols || 10) - 1);
        let nr = e.shiftKey ? this.sel.r2 : this.sel.r1;
        let nc = e.shiftKey ? this.sel.c2 : this.sel.c1;
        if (e.key === "Home") {
          nc = 0;
          if (e.ctrlKey || e.metaKey) nr = 0;
        } else if (e.key === "End") {
          if (e.ctrlKey || e.metaKey) {
            let lr = 0, lc = 0;
            for (const [k, cell] of Object.entries(this.sheet.cells || {})) {
              if (cell && String(cell.value ?? "").trim() !== "") {
                const [rr, cc] = k.split(",").map(Number);
                if (rr > lr) lr = rr;
                if (cc > lc) lc = cc;
              }
            }
            nr = Math.min(maxR, lr);
            nc = Math.min(maxC, lc);
          } else {
            let lc = 0;
            for (let cc = maxC; cc >= 0; cc--) {
              if (String((this.sheet.cells || {})[`${nr},${cc}`]?.value ?? "").trim() !== "") { lc = cc; break; }
            }
            nc = lc;
          }
        } else if (e.key === "PageUp") {
          nr = Math.max(0, nr - 15);
        } else if (e.key === "PageDown") {
          nr = Math.min(maxR, nr + 15);
        }
        this.extraSelections = [];
        if (e.shiftKey) {
          this.sel = { r1: this.sel.r1, c1: this.sel.c1, r2: nr, c2: nc };
        } else {
          this.sel = { r1: nr, c1: nc, r2: nr, c2: nc };
        }
        this._updateSelectionDomInPlace(true);
        this.syncSelectionUI();
        this.renderInspector();
      } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        // 若当前单选了悬浮/沉底对象，方向键直接微调坐标（10px，按住 Shift 1px）
        const wHit = this._getSelectedReportWidget();
        if (wHit && wHit.ch && wHit.ch.layoutMode && wHit.ch.layoutMode !== "inline") {
          const step = e.shiftKey ? 1 : 10;
          const nowTs = Date.now();
          if (nowTs - (this._lastWidgetNudgeSnapTs || 0) > 450) {
            this.snapshot();
            this._lastWidgetNudgeSnapTs = nowTs;
          }
          const curX = Number(wHit.ch.x ?? 60);
          const curY = Number(wHit.ch.y ?? 48);
          const nx = Math.max(0, curX + (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0));
          const ny = Math.max(0, curY + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0));
          wHit.ch.x = nx;
          wHit.ch.y = ny;
          const vp = document.getElementById("rptGridViewport");
          const cardEl = vp?.querySelector(`.widget-overlay-card[data-rw-idx="${wHit.idx}"]`);
          if (cardEl) {
            cardEl.style.left = `${nx}px`;
            cardEl.style.top = `${ny}px`;
            if (typeof cardEl._syncFloatHandles === "function") {
              cardEl._syncFloatHandles(nx, ny, Number(wHit.ch.w || 360), Number(wHit.ch.height || 200));
            }
          }
          this.renderInspector();
          return;
        }
        this._clearAllSheetSelectedFlag();
        const maxR = (this.sheet.rows || 14) - 1;
        const maxC = (this.sheet.cols || 10) - 1;
        const dr = e.key === "ArrowUp" ? -1 : (e.key === "ArrowDown" ? 1 : 0);
        const dc = e.key === "ArrowLeft" ? -1 : (e.key === "ArrowRight" ? 1 : 0);
        this.extraSelections = [];
        const baseR = e.shiftKey ? this.sel.r2 : this.sel.r1;
        const baseC = e.shiftKey ? this.sel.c2 : this.sel.c1;
        let nr, nc;
        if (e.ctrlKey || e.metaKey) {
          const edge = this._jumpDataEdge(baseR, baseC, dr, dc, maxR, maxC);
          nr = edge.r;
          nc = edge.c;
        } else {
          const curM = !e.shiftKey ? this._findMergeCovering(baseR, baseC) : null;
          if (curM) {
            nr = dr < 0 ? curM.r1 - 1 : (dr > 0 ? curM.r2 + 1 : baseR);
            nc = dc < 0 ? curM.c1 - 1 : (dc > 0 ? curM.c2 + 1 : baseC);
          } else {
            nr = baseR + dr;
            nc = baseC + dc;
          }
          nr = Math.max(0, Math.min(maxR, nr));
          nc = Math.max(0, Math.min(maxC, nc));
          if (!e.shiftKey) {
            const master = this._resolveMasterCell(nr, nc);
            nr = master.r;
            nc = master.c;
          }
        }
        if (e.shiftKey) {
          this.sel = { r1: this.sel.r1, c1: this.sel.c1, r2: nr, c2: nc };
        } else {
          this.sel = { r1: nr, c1: nc, r2: nr, c2: nc };
        }
        this._updateSelectionDomInPlace(true);
        this.syncSelectionUI();
        this.renderInspector();
      }
    });

    window.addEventListener("mouseup", () => {
      if (this._brushingRange && this.formatBrushStyle) {
        this._brushingRange = false;
        const st = this.formatBrushStyle;
        if (!this.formatBrushLocked) {
          this._setFormatBrush(null, false);
        }
        this._applyFormatBrushToSelection(st);
      }
      this._brushingRange = false;
      this.dragging = false;
      this.headerDragMode = null;
    }, true);

    // 原生系统剪贴板接管：支持 Ctrl+C/X/V 完整读写富文本格式、公式、合并单元格、内嵌图表/图片、Excel/WPS 表格与截图
    const isRptClipReady = () => {
      const panel = document.getElementById("view-sheetDesigner");
      if (!panel || !panel.classList.contains("active") || !this.sheet) return false;
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      return !["INPUT", "TEXTAREA", "SELECT"].includes(tag) && !document.activeElement?.isContentEditable;
    };
    window.addEventListener("copy", (e) => {
      if (!isRptClipReady()) return;
      this.copySelection(false, e);
    });
    window.addEventListener("cut", (e) => {
      if (!isRptClipReady()) return;
      this.copySelection(true, e);
    });
    window.addEventListener("paste", (e) => {
      if (!isRptClipReady()) return;
      e.preventDefault();
      this._handleReportRichPaste(e.clipboardData, "all");
    });
    // 捕获阶段监听：任意菜单外点击、按 Esc、窗口失焦或滚动，立即自动关闭右键菜单与 Ribbon 浮窗
    window.addEventListener(
      "mousedown",
      (e) => {
        if (!e.target.closest || (!e.target.closest("#rptContextMenu") && !e.target.closest("#rptContextMiniBar"))) {
          this.hideContextMenu();
        }
        const pop = document.getElementById("rptRibPopover");
        if (pop && pop.classList.contains("open") && (!e.target.closest || (!e.target.closest("#rptRibPopover") && !e.target.closest("[data-rrib-pop]") && !e.target.closest("#btnRptFx")))) {
          this._closeRptRibbonPopover();
        }
      },
      true
    );
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.hideContextMenu();
        this._closeRptRibbonPopover();
      }
    });
    window.addEventListener("blur", () => {
      this.hideContextMenu();
      this._closeRptRibbonPopover();
    });
    window.addEventListener(
      "scroll",
      (e) => {
        if (!e.target || !e.target.closest || (!e.target.closest("#rptContextMenu") && !e.target.closest("#rptContextMiniBar"))) {
          this.hideContextMenu();
        }
      },
      true
    );

    // 支持直接从本地文件夹拖拽图片到表单画布任意单元格，实时高亮落格并自动转存资产嵌入保存
    const rptViewport = document.getElementById("rptGridViewport");
    const isDroppedImageFile = (f) =>
      Boolean(f && f.size > 0 && (/^image\//i.test(f.type || "") || /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(f.name || "")));
    let _extDropTd = null;
    const clearExtDropTd = () => {
      if (_extDropTd) {
        _extDropTd.classList.remove("cw-drop-target");
        delete _extDropTd.dataset.dropHint;
        _extDropTd = null;
      }
      rptViewport?.querySelectorAll("td.grid-cell.cw-drop-target").forEach((td) => {
        td.classList.remove("cw-drop-target");
        delete td.dataset.dropHint;
      });
    };
    const resolveDropGridTd = (e) => {
      const rawEl = e.target?.nodeType === 1 ? e.target : e.target?.parentElement;
      return rawEl?.closest?.("td.grid-cell[data-r][data-c]") || document.elementFromPoint(e.clientX, e.clientY)?.closest?.("td.grid-cell[data-r][data-c]") || null;
    };
    window.addEventListener("dragend", clearExtDropTd);
    // 禁止网格内图片与控件触发浏览器原生拖图，避免拖出幽灵副本或误触发 drop
    rptViewport?.addEventListener("dragstart", (e) => {
      if (e.target?.closest?.(".cell-widget-wrap, .widget-overlay-card") || e.target?.tagName === "IMG") {
        e.preventDefault();
      }
    });
    rptViewport?.addEventListener("dragover", (e) => {
      const types = [...(e.dataTransfer?.types || [])];
      const isUwidget = types.includes("application/x-report-uwidget");
      const isFiles = types.includes("Files");
      if (isUwidget || isFiles) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        const hitTd = resolveDropGridTd(e);
        if (hitTd) {
          const rr = Number(hitTd.dataset.r);
          const cc = Number(hitTd.dataset.c);
          if (_extDropTd !== hitTd) {
            clearExtDropTd();
            hitTd.classList.add("cw-drop-target");
            hitTd.dataset.dropHint = `${isFiles ? "嵌入图片" : "嵌入"} ${toA1(rr, cc)}`;
            _extDropTd = hitTd;
          }
        } else {
          clearExtDropTd();
        }
      }
    });
    rptViewport?.addEventListener("dragleave", (e) => {
      if (!e.relatedTarget || !rptViewport.contains(e.relatedTarget)) clearExtDropTd();
    });
    rptViewport?.addEventListener("drop", (e) => {
      clearExtDropTd();
      const uwidget = e.dataTransfer?.getData?.("application/x-report-uwidget");
      if (uwidget && this.sheet) {
        e.preventDefault();
        e.stopPropagation();
        const td = resolveDropGridTd(e);
        if (td) {
          const rr = Number(td.dataset.r);
          const cc = Number(td.dataset.c);
          if (!Number.isNaN(rr) && !Number.isNaN(cc)) {
            this.sel = { r1: rr, c1: cc, r2: rr, c2: cc };
            this.extraSelections = [];
          }
        }
        this.addEmbeddedChart(uwidget);
        return;
      }
      const files = [...(e.dataTransfer?.files || [])].filter(isDroppedImageFile);
      if (!files.length || !this.sheet) return;
      e.preventDefault();
      e.stopPropagation();
      // 同步锁定拖拽落点单元格坐标，避免异步上传期间选区漂移或多图互相覆盖
      const td = resolveDropGridTd(e);
      let baseR = this.normSel.r1;
      let baseC = this.normSel.c1;
      if (td) {
        const rr = Number(td.dataset.r);
        const cc = Number(td.dataset.c);
        if (!Number.isNaN(rr) && !Number.isNaN(cc)) {
          baseR = rr;
          baseC = cc;
          this.sel = { r1: rr, c1: cc, r2: rr, c2: cc };
          this.extraSelections = [];
        }
      }
      files.forEach((f, fi) => {
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          const assetUrl = await uploadDataUrlAsAsset(dataUrl, f.name);
          this._insertReportExternalResource({
            kind: "image",
            url: assetUrl,
            title: f.name.replace(/\.[^.]+$/, "") || "本地图片",
            layoutMode: "inline",
            cellRow: baseR,
            cellCol: baseC + fi,
          });
        };
        reader.readAsDataURL(f);
      });
    });
  }

  renderSceneTemplateTree() {
    const reports = this.ctx.getReports() || [];
    const scenes = this.ctx.getScenes?.() || [];
    const activeScene = this.ctx.getActiveScene?.() || "general";
    renderEditorSceneControls({
      sceneSelectEl: document.getElementById("rptSceneSelect"),
      treeEl: document.getElementById("rptTemplateTree"),
      scenes,
      activeScene,
      items: reports,
      activeId: this.report?.id ?? null,
      emptyText: "当前场景暂无表单模板",
      onSceneChange: async (nextCode) => {
        this.ctx.setActiveScene?.(nextCode);
        this.renderSceneTemplateTree();
        this.renderDatasetTree();
        await this.syncActiveSceneReport(nextCode);
      },
      onSelectItem: async (id) => {
        if (id && id !== this.report?.id) await this.loadReport(id);
      },
      onCreateItem: () => this.ctx.onCreateTemplate?.(),
      onRenameItem: (it) => this.ctx.onRenameTemplate?.(it),
      onDeleteItem: (it) => this.ctx.onDeleteTemplate?.(it),
    });
  }

  async populateSelector(selectedId = null) {
    const reports = this.ctx.getReports() || [];
    const activeScene = this.ctx.getActiveScene?.() || "general";
    const sceneReports = reports.filter((r) => (r.scene_code || "general") === activeScene);
    const targetId =
      selectedId ||
      (this.report && this.report.id) ||
      (sceneReports[0] && sceneReports[0].id) ||
      (reports[0] && reports[0].id);
    this.renderSceneTemplateTree();
    if (targetId) {
      await this.loadReport(Number(targetId));
    }
  }

  async loadReport(id) {
    this._closePythonFormulaWin();
    this._watchList = [];
    this._watchWindowOpen = false;
    this._renderWatchWindow();
    try {
      this.report = await api.getReport(id);
      if (!this.report.config || !Array.isArray(this.report.config.sheets) || !this.report.config.sheets.length) {
        this.report.config = {
          datasetCodes: [],
          params: [],
          printConfig: { paper: "A4", orientation: "landscape", marginMm: 10, showPageBreak: true, bgImageUrl: "", bgOpacity: 0.18 },
          sheets: [
            { name: "Sheet1", rows: 18, cols: 10, colWidths: {}, rowHeights: {}, freeze: { row: 0, col: 0 }, merges: [], conditionalFormats: [], cells: {} },
          ],
        };
      }
      // 从已保存报表配置中恢复跨 Sheet 公式监视窗口清单
      const savedWl = Array.isArray(this.report.config.watchList) ? this.report.config.watchList : [];
      const sheetsLen = this.report.config.sheets.length;
      this._watchList = savedWl
        .filter((it) => it && Number.isFinite(Number(it.sheetIdx)) && Number(it.sheetIdx) >= 0 && Number(it.sheetIdx) < sheetsLen)
        .map((it) => ({
          sheetIdx: Number(it.sheetIdx),
          sheetName: String(it.sheetName || this.report.config.sheets[Number(it.sheetIdx)]?.name || `Sheet${Number(it.sheetIdx) + 1}`),
          r: Math.max(0, Number(it.r || 0)),
          c: Math.max(0, Number(it.c || 0)),
        }));
      this.activeSheetIdx = 0;
      this._allSheetSelected = false;
      this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
      this.undoStack = [];
      this.redoStack = [];
      if (this.report.scene_code && this.ctx.setActiveScene) {
        this.ctx.setActiveScene(this.report.scene_code);
      }
      this.renderSceneTemplateTree();
      const nameEl = document.getElementById("rptNameInput");
      if (nameEl) nameEl.value = this.report.name;
      this.renderAll();
      this._captureSavedSnapshot();
      window.dispatchEvent(new CustomEvent("report:context-change"));
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  async syncActiveSceneReport(sceneCode) {
    if (!sceneCode) return;
    if (this.report && (this.report.scene_code || "general") === sceneCode) return;
    const reports = this.ctx.getReports ? this.ctx.getReports() : [];
    const match = reports.find((r) => (r.scene_code || "general") === sceneCode);
    if (!match) return;
    if (this.hasUnsavedChanges?.()) {
      showToast("当前表单有未保存修改，已保留画布；可在左侧「模板」手动切换", "warn");
      return;
    }
    await this.loadReport(match.id);
  }

  _captureSavedSnapshot() {
    if (!this.report) { this._savedSnapshot = ""; return; }
    this._savedSnapshot = JSON.stringify({ name: this.report.name || "", config: this.report.config || {} });
  }

  hasUnsavedChanges() {
    if (!this.report) return false;
    if (document.querySelector(".grid-inline-editor")) return true;
    const curName = document.getElementById("rptNameInput")?.value ?? this.report.name ?? "";
    const curSnap = JSON.stringify({ name: curName, config: this.report.config || {} });
    return Boolean(this._savedSnapshot) && curSnap !== this._savedSnapshot;
  }

  async reloadFromDb() {
    if (!this.report) return;
    await this.loadReport(this.report.id);
    showToast("已从数据库刷新表单模板", "ok");
  }

  renderAll() {
    this.renderDatasetTree();
    this.renderGrid();
    this.renderLiveWidgetsPreview();
    this.renderSheetTabs();
    this.syncSelectionUI();
    this.renderInspector();
  }

  insertQuickFormula(fnName = "SUM") {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    if (fnName === "PY") {
      this.openPythonFormulaModal();
      return;
    }
    this.snapshot();
    if (fnName === "RMBUPPER") {
      const ref = r1 > 0 ? toA1(r1 - 1, c1) : (c1 > 0 ? toA1(r1, c1 - 1) : "A1");
      this.setCellValue(r1, c1, `=RMBUPPER(${ref})`);
    } else {
      // 类 Excel 智能探测：优先向上探测连续数值区，若上方为空则向左探测连续数值区
      const isNumLike = (rr, cc) => {
        const v = String(this.getCell(rr, cc)?.value ?? "").trim();
        if (!v) return false;
        if (v.startsWith("=") || v.startsWith("#{")) return true;
        return !Number.isNaN(Number(v.replace(/[,¥$￥%\s]/g, "")));
      };
      let expr = "";
      if (r1 > 0 && isNumLike(r1 - 1, c1)) {
        let sr = r1 - 1;
        while (sr > 0 && isNumLike(sr - 1, c1)) sr--;
        expr = `=${fnName}(${toA1(sr, c1)}:${toA1(r1 - 1, c1)})`;
      } else if (c1 > 0 && isNumLike(r1, c1 - 1)) {
        let sc = c1 - 1;
        while (sc > 0 && isNumLike(r1, sc - 1)) sc--;
        expr = `=${fnName}(${toA1(r1, sc)}:${toA1(r1, c1 - 1)})`;
      } else if (r1 > 0) {
        expr = `=${fnName}(${toA1(0, c1)}:${toA1(r1 - 1, c1)})`;
      } else {
        expr = `=${fnName}(A1:A1)`;
      }
      this.setCellValue(r1, c1, expr);
    }
    this.renderGrid();
    this.syncSelectionUI();
  }

  /** 关闭非阻塞 Python 公式浮动窗口并清理网格取值高亮 */
  _closePythonFormulaWin() {
    const win = document.getElementById("pyFormulaFloatWin");
    if (win) {
      const r = win.getBoundingClientRect();
      if (r.width >= 360 && r.height >= 240) {
        try {
          localStorage.setItem("report_py_win_w", String(Math.round(r.width)));
          localStorage.setItem("report_py_win_h", String(Math.round(r.height)));
        } catch { /* ignore */ }
      }
      win.remove();
    }
    this._pyPickSession = null;
    document.querySelectorAll("#rptGridViewport td.grid-cell.py-pick-hl").forEach((td) => td.classList.remove("py-pick-hl"));
  }

  /** 向 Python 公式浮窗光标处实时写入/更新鼠标点选或拖选的单元格坐标 */
  _applyPyGridPick(r1, c1, r2, c2, prevLen = 0, forceComma = false) {
    const sess = this._pyPickSession;
    const ta = sess?.textarea;
    if (!sess || !ta || !ta.isConnected) return 0;
    const nr1 = Math.min(r1, r2), nr2 = Math.max(r1, r2);
    const nc1 = Math.min(c1, c2), nc2 = Math.max(c1, c2);
    // 在底层表单上高亮显示当前取值的绿色框选区域
    const vp = document.getElementById("rptGridViewport");
    vp?.querySelectorAll("td.grid-cell.py-pick-hl").forEach((td) => td.classList.remove("py-pick-hl"));
    for (let rr = nr1; rr <= nr2; rr++) {
      for (let cc = nc1; cc <= nc2; cc++) {
        vp?.querySelector(`td.grid-cell[data-r="${rr}"][data-c="${cc}"]`)?.classList.add("py-pick-hl");
      }
    }
    const isSingle = nr1 === nr2 && nc1 === nc2;
    const rawRef = isSingle ? toA1(nr1, nc1) : `${toA1(nr1, nc1)}:${toA1(nr2, nc2)}`;

    const cur = ta.value || "";
    const endPos = ta.selectionEnd ?? cur.length;
    const startPos = prevLen > 0 ? Math.max(0, endPos - prevLen) : (ta.selectionStart ?? cur.length);
    const before = cur.slice(0, startPos);
    const after = cur.slice(endPos);

    // 判断光标是否正好位于引号内部（如 nums("") / rng("") / cell("")）
    const quotesBefore = (before.match(/["']/g) || []).length;
    const inQuotes = quotesBefore % 2 === 1;
    let insertStr = inQuotes
      ? rawRef
      : (isSingle ? rawRef : `nums("${rawRef}")`);
    if (forceComma && prevLen === 0 && before.trim() && !/[(\[,+\-*/:=\s]$/.test(before)) {
      insertStr = `, ${insertStr}`;
    }
    ta.value = before + insertStr + after;
    const nextCaret = before.length + insertStr.length;
    ta.focus();
    ta.setSelectionRange(nextCaret, nextCaret);
    return insertStr.length;
  }

  /** 打开非阻塞、可拖拽移动、可调大小的 Python 语句公式浮动工作窗（支持直接在表单上用鼠标点选/拖选取值） */
  openPythonFormulaModal() {
    if (!this.sheet) return;
    this._closePythonFormulaWin();
    const { r1, c1, r2, c2 } = this.normSel;
    const targetAddr = toA1(r1, c1);
    const col = colToLetters(c1);
    const autoRng = r2 > r1 || c2 > c1
      ? `${toA1(r1, c1)}:${toA1(r2, c2)}`
      : (r1 > 0 ? `${col}2:${col}${r1}` : `${col}1:${col}10`);
    const curVal = String(this.getCell(r1, c1)?.value || "");
    let initCode = `round(sum(nums("${autoRng}")), 2)`;
    const mCall = /^=(?:PY|PYTHON)\s*\(([\s\S]*)\)\s*$/i.exec(curVal);
    const mColon = /^=(?:PY|PYTHON)\s*:\s*([\s\S]+)$/i.exec(curVal);
    if (mCall) initCode = mCall[1].trim();
    else if (mColon) initCode = mColon[1].trim();

    const presets = [
      { name: "区域求和（保留2位小数）", code: `round(sum(rng("${autoRng}")), 2)` },
      { name: "自定义函数：三档阶梯提成 (def)", code: `def calc_tier(amt, rate=0.05):\n    if amt <= 10000:\n        return amt * rate\n    elif amt <= 50000:\n        return 10000 * rate + (amt - 10000) * (rate + 0.03)\n    return 10000 * rate + 40000 * (rate + 0.03) + (amt - 50000) * (rate + 0.07)\n\nresult = round(calc_tier(num(B2, 25000), num(param("rate", 0.05), 0.05)), 2)` },
      { name: "多变量输入：含税净利与奖金 (params)", code: `tax_rate = num(param("tax_rate", 0.13), 0.13)\nbonus = num(param("bonus", 500), 500)\nbase = num(B2, 10000)\nresult = round(base * (1 - tax_rate) + bonus, 2)` },
      { name: "高精度财务：复利终值计算 (Decimal + def)", code: `def compound(p, r, years):\n    return round(float(Decimal(str(p)) * ((Decimal("1") + Decimal(str(r))) ** int(years))), 2)\n\nresult = compound(num(B2, 10000), num(param("rate", 0.045), 0.045), int(num(param("years", 3), 3)))` },
      { name: "中位数与均值对比", code: `vals = nums("${autoRng}")\nresult = round(stats.median(vals), 2) if vals else 0` },
      { name: "条件分档评级（多行 if/elif）", code: `v = num(cell("${r1 > 0 ? toA1(r1 - 1, c1) : "B2"}"))\nif v >= 90:\n    result = "优秀"\nelif v >= 75:\n    result = "良好"\nelse:\n    result = "待提升"` },
      { name: "区域异常值过滤求和（推导式）", code: `vals = [x for x in nums("${autoRng}") if x > 0]\nresult = round(sum(vals) / len(vals), 2) if vals else 0` },
      { name: "同比/环比增长率（%）", code: `cur, prev = num(B2), num(C2)\nresult = f"{round((cur - prev) / prev * 100, 1)}%" if prev else "—"` },
      { name: "金额转财务人民币大写", code: `rmb(sum(nums("${autoRng}")))` },
    ];
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const snippets = [
      { label: "def fn():", code: "def calc(x):\n    return x\n" },
      { label: `param("k", 0)`, code: `param("k", 0)` },
      { label: `rng("${autoRng}")`, code: `rng("${autoRng}")` },
      { label: `nums("${autoRng}")`, code: `nums("${autoRng}")` },
      { label: `cell("B2")`, code: `cell("B2")` },
      { label: "Decimal()", code: 'Decimal("0")' },
      { label: "nsum()", code: "nsum()" },
      { label: `col("ds","f")`, code: 'col("sales", "amount")' },
      { label: "stats.median()", code: "stats.median()" },
      { label: "rmb()", code: "rmb()" },
      { label: "row()", code: "row()" },
    ];

    const win = document.createElement("div");
    win.id = "pyFormulaFloatWin";
    win.className = "py-formula-float no-print";
    const savedW = Number(localStorage.getItem("report_py_win_w") || 560);
    const savedH = Number(localStorage.getItem("report_py_win_h") || 350);
    const useW = Math.max(380, Math.min(window.innerWidth - 32, savedW));
    const useH = Math.max(260, Math.min(window.innerHeight - 60, savedH));
    win.style.width = `${useW}px`;
    win.style.height = `${useH}px`;
    win.style.left = `${Math.max(16, Math.round(window.innerWidth - useW - 32))}px`;
    win.style.top = `${Math.max(64, Math.round(window.innerHeight - useH - 36))}px`;

    win.innerHTML = `
      <div class="py-formula-head" id="pyFnDragHead">
        <span class="py-formula-head-l">
          <span>Python 语句公式 · ${targetAddr}</span>
          <span class="py-formula-pick-tag">可直接在表单点选/拖选取值</span>
        </span>
        <button type="button" class="btn btn-xs btn-ghost" id="btnPyFnClose" title="关闭 (Esc)">✕</button>
      </div>
      <div class="py-formula-body">
        <div class="py-formula-row">
          <label>常用模板</label>
          <select class="ctrl-select" id="pyFnPreset">
            <option value="">— 选择常用 Python 公式模板 —</option>
            ${presets.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join("")}
          </select>
        </div>
        <div class="py-formula-row">
          <label>快捷函数</label>
          <div style="display:flex;flex-wrap:wrap;gap:4px;">
            ${snippets.map((s, i) => `<button type="button" class="btn btn-xs mono" data-py-snip="${i}">${esc(s.label)}</button>`).join("")}
          </div>
        </div>
        <div class="py-formula-row">
          <label>多变量输入</label>
          <input class="ctrl-input mono" id="pyFnVars" style="height:24px;font-size:11.5px;" placeholder='可选试算变量，如 tax_rate=0.13, bonus=500 或 {"rate":0.05}' />
        </div>
        <div class="py-formula-row">
          <label>✦ AI 帮写</label>
          <div style="display:flex;gap:4px;flex:1;">
            <input class="ctrl-input" id="pyFnAiPrompt" style="height:24px;font-size:11.5px;flex:1;" placeholder="一句话生成复杂函数公式，如：按B2金额计算三档阶梯提成" />
            <button type="button" class="btn btn-xs" id="btnPyFnAiGen">生成</button>
          </div>
        </div>
        <div class="py-formula-code-row">
          <label>Python 代码</label>
          <textarea class="ctrl-textarea mono" id="pyFnCode" spellcheck="false" placeholder="支持 def 自定义函数、while/for/try、Decimal 与多变量输入；多行给 result 赋值（Ctrl+Enter 写入）">${esc(initCode)}</textarea>
        </div>
      </div>
      <div class="py-formula-foot">
        <span id="pyFnEvalOut" class="mono" style="margin-right:auto;font-size:11.5px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-tertiary);"></span>
        <button type="button" class="btn" id="btnPyFnEval" title="调用后端 AST 沙箱实时试算当前代码">▶ 试算</button>
        <button type="button" class="btn" id="btnPyFnCancel">取消</button>
        <button type="button" class="btn btn-primary" id="btnPyFnApply">写入 ${targetAddr}</button>
      </div>
    `;
    document.body.appendChild(win);

    const ta = win.querySelector("#pyFnCode");
    this._pyPickSession = { r: r1, c: c1, textarea: ta, anchor: null };

    // 标题栏自由拖拽定位（方便移开不挡目标单元格）
    const dragHead = win.querySelector("#pyFnDragHead");
    dragHead?.addEventListener("mousedown", (ev) => {
      if (ev.target.closest("button")) return;
      ev.preventDefault();
      const rect = win.getBoundingClientRect();
      const ox = ev.clientX - rect.left;
      const oy = ev.clientY - rect.top;
      const onMove = (m) => {
        const nx = Math.max(8, Math.min(window.innerWidth - rect.width - 8, m.clientX - ox));
        const ny = Math.max(8, Math.min(window.innerHeight - rect.height - 8, m.clientY - oy));
        win.style.left = `${Math.round(nx)}px`;
        win.style.top = `${Math.round(ny)}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    const applyAndClose = () => {
      const code = (ta?.value || "").trim();
      if (!code) { showToast("请输入 Python 表达式或语句", "warn"); return; }
      this.snapshot();
      const expr = code.includes("\n") ? `=PY:\n${code}` : `=PY(${code})`;
      this.setCellValue(r1, c1, expr);
      this.sel = { r1, c1, r2: r1, c2: c1 };
      this._closePythonFormulaWin();
      this.renderGrid();
      this.syncSelectionUI();
      showToast(`已写入 ${targetAddr}，点击「预览」即可执行沙箱计算`, "ok");
    };

    win.querySelector("#btnPyFnClose")?.addEventListener("click", () => this._closePythonFormulaWin());
    win.querySelector("#btnPyFnCancel")?.addEventListener("click", () => this._closePythonFormulaWin());
    win.querySelector("#btnPyFnApply")?.addEventListener("click", applyAndClose);
    win.querySelector("#btnPyFnEval")?.addEventListener("click", async () => {
      const code = (ta?.value || "").trim();
      const outEl = win.querySelector("#pyFnEvalOut");
      const evalBtn = win.querySelector("#btnPyFnEval");
      if (!code) { showToast("请先输入 Python 代码", "warn"); return; }
      const snapCells = {};
      Object.entries(this.sheet?.cells || {}).forEach(([k, v]) => {
        if (v && v.value !== undefined && v.value !== "") snapCells[k] = v.value;
      });
      if (evalBtn) evalBtn.disabled = true;
      if (outEl) { outEl.style.color = "var(--text-tertiary)"; outEl.textContent = "试算中…"; }
      const parsePyVars = () => {
        const raw = (win.querySelector("#pyFnVars")?.value || "").trim();
        if (!raw) return {};
        if (raw.startsWith("{")) {
          try { const o = JSON.parse(raw); return o && typeof o === "object" ? o : {}; } catch { return {}; }
        }
        const out = {};
        raw.split(/[,，;；\n]+/).forEach((seg) => {
          const idx = seg.indexOf("=");
          if (idx <= 0) return;
          const k = seg.slice(0, idx).trim();
          const vRaw = seg.slice(idx + 1).trim();
          if (!k) return;
          if (vRaw === "true") out[k] = true;
          else if (vRaw === "false") out[k] = false;
          else if (vRaw !== "" && !Number.isNaN(Number(vRaw))) out[k] = Number(vRaw);
          else out[k] = vRaw.replace(/^["']|["']$/g, "");
        });
        return out;
      };
      try {
        const res = await api.evalPythonFormula({
          code,
          cells: snapCells,
          cur_row: r1,
          report_id: this.currentId || null,
          use_live_data: true,
          variables: parsePyVars(),
        });
        if (res.ok) {
          const disp = typeof res.result === "object" ? JSON.stringify(res.result) : String(res.result ?? "");
          const liveTag = res.live_sampled ? " [实数样本]" : "";
          if (outEl) {
            outEl.style.color = "#16A34A";
            outEl.textContent = `= ${disp}${liveTag}`;
            outEl.title = `结果 (${res.type})${liveTag}：${disp}`;
          }
        } else {
          if (outEl) { outEl.style.color = "var(--danger)"; outEl.textContent = res.error || "执行出错"; outEl.title = res.error || ""; }
        }
      } catch (err) {
        if (outEl) { outEl.style.color = "var(--danger)"; outEl.textContent = err.message; }
      } finally {
        if (evalBtn) evalBtn.disabled = false;
      }
    });
    const runAiGenPy = async () => {
      const pInp = win.querySelector("#pyFnAiPrompt");
      const genBtn = win.querySelector("#btnPyFnAiGen");
      const q = (pInp?.value || "").trim();
      if (!q) { showToast("请输入公式需求描述", "warn"); pInp?.focus(); return; }
      if (genBtn) genBtn.disabled = true;
      try {
        const res = await api.aiGenPyFormula({ prompt: q, target_cell: targetAddr, auto_range: autoRng });
        if (res.code && ta) {
          ta.value = res.code;
          ta.focus();
          showToast(res.description || "已生成 Python 公式代码", "ok");
        }
      } catch (err) {
        showToast(err.message, "danger");
      } finally {
        if (genBtn) genBtn.disabled = false;
      }
    };
    win.querySelector("#btnPyFnAiGen")?.addEventListener("click", runAiGenPy);
    win.querySelector("#pyFnAiPrompt")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); runAiGenPy(); }
    });
    win.querySelector("#pyFnPreset")?.addEventListener("change", (e) => {
      const idx = Number(e.target.value);
      if (Number.isInteger(idx) && presets[idx] && ta) {
        ta.value = presets[idx].code;
        ta.focus();
      }
    });
    win.querySelectorAll("[data-py-snip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sn = snippets[Number(btn.dataset.pySnip)];
        if (!sn || !ta) return;
        const st = ta.selectionStart ?? ta.value.length;
        const en = ta.selectionEnd ?? ta.value.length;
        ta.value = ta.value.slice(0, st) + sn.code + ta.value.slice(en);
        ta.selectionStart = ta.selectionEnd = st + sn.code.length;
        ta.focus();
      });
    });
    ta?.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const st = ta.selectionStart ?? 0;
        const en = ta.selectionEnd ?? 0;
        ta.value = ta.value.slice(0, st) + "    " + ta.value.slice(en);
        ta.selectionStart = ta.selectionEnd = st + 4;
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        applyAndClose();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this._closePythonFormulaWin();
      }
    });
    ta?.focus();
    ta?.setSelectionRange(ta.value.length, ta.value.length);
  }

  pasteTranspose() {
    if (!this.sheet || !this.clipboard) return;
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    const { r1, c1 } = this.normSel;
    const { rows, cols, matrix } = this.clipboard;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const nr = r1 + c;
        const nc = c1 + r;
        this.sheet.cells[`${nr},${nc}`] = JSON.parse(JSON.stringify(matrix[r][c]));
      }
    }
    this.sheet.rows = Math.max(this.sheet.rows || 14, r1 + cols + 1);
    this.sheet.cols = Math.max(this.sheet.cols || 10, c1 + rows + 1);
    this.renderGrid();
    this.syncSelectionUI();
    showToast("已转置粘贴", "ok");
  }

  sortSelection(asc = true, keepHeader = false, sortColIdx = null) {
    if (!this.sheet) return;
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法排序", "warn");
      return;
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const startR = keepHeader ? r1 + 1 : r1;
    if (r2 <= startR) return;
    // 拦截跨越选区多行的合并单元格，防止排序撕裂合并区
    const badMerge = (this.sheet.merges || []).find(
      (m) => m.r2 > m.r1 && m.r2 >= startR && m.r1 <= r2 && m.c2 >= c1 && m.c1 <= c2
    );
    if (badMerge) {
      showToast("排序区域包含跨行合并单元格，请先取消合并后再排序", "warn");
      return;
    }
    const keyOffset = Number.isInteger(sortColIdx) && sortColIdx >= c1 && sortColIdx <= c2 ? sortColIdx - c1 : 0;
    // 自动收紧有效数据尾行，避免把底部大量空白行卷入排序
    let effR2 = r2;
    while (effR2 > startR) {
      let hasAny = false;
      for (let c = c1; c <= c2; c++) {
        if (String(this.getCell(effR2, c)?.value ?? "").trim() !== "") { hasAny = true; break; }
      }
      if (hasAny) break;
      effR2 -= 1;
    }
    if (effR2 <= startR) return;
    this.snapshot();
    const rowsData = [];
    for (let r = startR; r <= effR2; r++) {
      const rowCells = [];
      for (let c = c1; c <= c2; c++) rowCells.push(JSON.parse(JSON.stringify(this.getCell(r, c))));
      let rawKey = rowCells[keyOffset]?.value ?? "";
      if (typeof rawKey === "string" && rawKey.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(rawKey)) {
        try {
          const ev = this._evalDesignStaticFormula(rawKey);
          if (ev !== null && ev !== undefined && ev !== "") rawKey = ev;
        } catch { /* ignore */ }
      }
      rowsData.push({ origR: r, rowH: this.sheet.rowHeights?.[String(r)], cells: rowCells, sortVal: rawKey });
    }
    rowsData.sort((a, b) => {
      const sa = String(a.sortVal ?? "").trim();
      const sb = String(b.sortVal ?? "").trim();
      // 空值无论升序或降序均统一置底
      if (sa === "" && sb === "") return 0;
      if (sa === "") return 1;
      if (sb === "") return -1;
      const na = Number(sa.replace(/[,¥$￥%\s]/g, ""));
      const nb = Number(sb.replace(/[,¥$￥%\s]/g, ""));
      const cmp = Number.isFinite(na) && Number.isFinite(nb) ? na - nb : sa.localeCompare(sb, "zh");
      return asc ? cmp : -cmp;
    });
    this.sheet.rowHeights = this.sheet.rowHeights || {};
    for (let i = 0; i < rowsData.length; i++) {
      const dstR = startR + i;
      if (rowsData[i].rowH != null) this.sheet.rowHeights[String(dstR)] = rowsData[i].rowH;
      for (let j = 0; j < rowsData[i].cells.length; j++) {
        this.sheet.cells[`${dstR},${c1 + j}`] = rowsData[i].cells[j];
      }
    }
    this.renderGrid();
    showToast(`${asc ? "升序" : "降序"}排序完成${keepHeader ? "（已保留首行表头）" : ""}`, "ok");
  }

  /** Ctrl+方向键：跳转至连续数据块边缘 */
  _jumpDataEdge(r, c, dr, dc, maxR, maxC) {
    const hasVal = (rr, cc) => String(this.getCell(rr, cc).value ?? "").trim() !== "";
    let nr = r + dr;
    let nc = c + dc;
    if (nr < 0 || nr > maxR || nc < 0 || nc > maxC) return { r, c };
    if (hasVal(r, c) && hasVal(nr, nc)) {
      while (nr + dr >= 0 && nr + dr <= maxR && nc + dc >= 0 && nc + dc <= maxC && hasVal(nr + dr, nc + dc)) {
        nr += dr;
        nc += dc;
      }
      return { r: nr, c: nc };
    }
    while (nr >= 0 && nr <= maxR && nc >= 0 && nc <= maxC && !hasVal(nr, nc)) {
      if (nr + dr < 0 || nr + dr > maxR || nc + dc < 0 || nc + dc > maxC) return { r: nr, c: nc };
      nr += dr;
      nc += dc;
    }
    return { r: Math.max(0, Math.min(maxR, nr)), c: Math.max(0, Math.min(maxC, nc)) };
  }

  /** Ctrl+D 向下填充（支持公式相对偏移） */
  _fillDownShortcut() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && r1 === 0) return;
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    const srcRow = r1 === r2 ? r1 - 1 : r1;
    const fromR = r1 === r2 ? r1 : r1 + 1;
    for (let r = fromR; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const src = this.getCell(srcRow, c);
        const val = typeof src.value === "string" && src.value.startsWith("=") ? this._shiftFormulaRefs(src.value, r - srcRow, 0) : src.value;
        this.sheet.cells[`${r},${c}`] = { value: val, style: JSON.parse(JSON.stringify(src.style || {})) };
      }
    }
    this.renderAll();
  }

  /** Ctrl+R 向右填充（支持公式相对偏移） */
  _fillRightShortcut() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    if (c1 === c2 && c1 === 0) return;
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    const srcCol = c1 === c2 ? c1 - 1 : c1;
    const fromC = c1 === c2 ? c1 : c1 + 1;
    for (let r = r1; r <= r2; r++) {
      for (let c = fromC; c <= c2; c++) {
        const src = this.getCell(r, srcCol);
        const val = typeof src.value === "string" && src.value.startsWith("=") ? this._shiftFormulaRefs(src.value, 0, c - srcCol) : src.value;
        this.sheet.cells[`${r},${c}`] = { value: val, style: JSON.parse(JSON.stringify(src.style || {})) };
      }
    }
    this.renderAll();
  }

  /** 删除选区重复行 */
  _deduplicateSelection() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先框选多行数据后再删除重复项", "info");
      return;
    }
    this.snapshot();
    const seen = new Set();
    const kept = [];
    let removed = 0;
    for (let r = r1; r <= r2; r++) {
      const rowCells = [];
      const keyParts = [];
      for (let c = c1; c <= c2; c++) {
        const cell = JSON.parse(JSON.stringify(this.getCell(r, c)));
        rowCells.push(cell);
        keyParts.push(String(cell.value ?? "").trim());
      }
      const sig = keyParts.join("\u001F");
      if (seen.has(sig)) {
        removed++;
      } else {
        seen.add(sig);
        kept.push(rowCells);
      }
    }
    for (let i = 0; i <= r2 - r1; i++) {
      for (let j = 0; j <= c2 - c1; j++) {
        const k = `${r1 + i},${c1 + j}`;
        if (i < kept.length) this.sheet.cells[k] = kept[i][j];
        else delete this.sheet.cells[k];
      }
    }
    this.renderAll();
    showToast(removed > 0 ? `已删除 ${removed} 条重复行，保留 ${kept.length} 行` : "选中区域无重复行", removed > 0 ? "ok" : "info");
  }

  /** 文本分列：按指定分隔符将选中首列拆分至右侧列 */
  _textToColumnsSelection() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "文本分列",
      fields: [
        {
          name: "sepPreset",
          label: "分隔符",
          type: "select",
          value: ",",
          options: [
            { value: ",", label: "逗号 (,)" },
            { value: ";", label: "分号 (;)" },
            { value: "|", label: "竖线 (|)" },
            { value: " ", label: "空格" },
            { value: "\\t", label: "制表符 (Tab)" },
            { value: "__custom__", label: "自定义字符" },
          ],
        },
        { name: "customSep", label: "自定义", type: "text", value: "", placeholder: "选择自定义时填写" },
      ],
      onConfirm: (vals) => {
        const sep = vals.sepPreset === "__custom__" ? vals.customSep : vals.sepPreset;
        if (!sep) { showToast("请选择或输入分隔符", "warn"); return false; }
        const realSep = sep === "\\t" ? "\t" : sep;
        const { r1, c1, r2 } = this.normSel;
        this.snapshot();
        if (!this.sheet.cells) this.sheet.cells = {};
        let maxParts = 1;
        for (let r = r1; r <= r2; r++) {
          const src = this.getCell(r, c1);
          const raw = String(src.value ?? "");
          if (!raw.includes(realSep)) continue;
          const parts = raw.split(realSep).map((p) => p.trim());
          maxParts = Math.max(maxParts, parts.length);
          parts.forEach((p, idx) => {
            const existing = this.sheet.cells[`${r},${c1 + idx}`] || { value: "", style: JSON.parse(JSON.stringify(src.style || {})) };
            existing.value = p;
            this.sheet.cells[`${r},${c1 + idx}`] = existing;
          });
        }
        if (c1 + maxParts > (this.sheet.cols || 10)) {
          this.sheet.cols = c1 + maxParts;
        }
        this.renderAll();
        showToast(`已完成文本分列（最多拆分为 ${maxParts} 列）`, "ok");
      },
    });
  }

  /** 工作簿命名区域管理弹窗（查看 / 新增当前选区 / 删除） */
  _openNamedRangesModal() {
    if (!this.report?.config || !this.sheet) return;
    const nr = (this.report.config.namedRanges = this.report.config.namedRanges || {});
    const { r1, c1, r2, c2 } = this.normSel;
    const curRng = `${this.sheet.name ? `${this.sheet.name}!` : ""}${toA1(r1, c1)}:${toA1(r2, c2)}`;
    const old = document.getElementById("rptNamedRangesModal");
    if (old) old.remove();

    const mask = document.createElement("div");
    mask.id = "rptNamedRangesModal";
    mask.className = "modal-backdrop open";
    const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
    const renderRows = () => {
      const entries = Object.entries(nr);
      if (!entries.length) return `<div style="color:var(--text-tertiary);font-size:12px;padding:8px 0;">暂无命名区域</div>`;
      return entries
        .map(
          ([k, v]) => `
        <div style="display:grid;grid-template-columns:120px 1fr 26px;gap:6px;align-items:center;margin-bottom:5px;">
          <span class="mono" style="font-weight:600;color:var(--accent);overflow:hidden;text-overflow:ellipsis;">${esc(k)}</span>
          <span class="mono" style="font-size:11.5px;color:var(--text-secondary);">${esc(v)}</span>
          <button type="button" class="btn btn-xs btn-ghost" data-nr-del="${esc(k)}" style="color:var(--danger);">✕</button>
        </div>`
        )
        .join("");
    };
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:92vw;">
        <div class="modal-head">
          <h3>命名区域管理 (Named Ranges)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="nrCloseBtn">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;">
          <div style="display:grid;grid-template-columns:120px 1fr 64px;gap:6px;margin-bottom:10px;">
            <input class="ctrl-input mono" id="nrNewName" placeholder="如 销售额" />
            <input class="ctrl-input mono" id="nrNewRef" value="${esc(curRng)}" placeholder="B2:B20 或 Sheet2!A1:B5" />
            <button type="button" class="btn btn-xs btn-primary" id="nrAddBtn">+ 添加</button>
          </div>
          <div id="nrListWrap">${renderRows()}</div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#nrCloseBtn").addEventListener("click", close);
    const bindList = () => {
      mask.querySelectorAll("[data-nr-del]").forEach((b) => {
        b.addEventListener("click", () => {
          this.snapshot();
          delete nr[b.dataset.nrDel];
          mask.querySelector("#nrListWrap").innerHTML = renderRows();
          bindList();
          this.renderGrid();
        });
      });
    };
    bindList();
    mask.querySelector("#nrAddBtn").addEventListener("click", () => {
      const name = (mask.querySelector("#nrNewName").value || "").trim();
      const ref = (mask.querySelector("#nrNewRef").value || "").trim();
      if (!name || !ref) {
        showToast("请输入名称与引用区域", "info");
        return;
      }
      this.snapshot();
      nr[name] = ref;
      mask.querySelector("#nrNewName").value = "";
      mask.querySelector("#nrListWrap").innerHTML = renderRows();
      bindList();
      this.renderGrid();
      showToast(`已定义命名区域 ${name} = ${ref}`, "ok");
    });
  }

  async _ensureWidgetDatasets(charts) {
    if (!this._dsCache) this._dsCache = new Map();
    const needed = new Set(charts.map((c) => c.datasetCode).filter((code) => code && !this._dsCache.has(code)));
    if (needed.size) {
      await Promise.all(
        [...needed].map(async (code) => {
          try {
            const res = await api.queryDatasetByCode(code, {});
            this._dsCache.set(code, { fields: res.fields || [], rows: (res.rows || []).slice(0, 40) });
          } catch {
            this._dsCache.set(code, { fields: [], rows: [] });
          }
        })
      );
    }
  }

  _paintReportWidget(host, ch, idx) {
    if (!host || !ch) return;
    if (ch.type === "textbox") {
      const st = ch.style || {};
      const txt = String(st.text || ch.title || "点击编辑文本框内容...").replace(/</g, "&lt;");
      host.innerHTML = `<div class="rpt-float-textbox" contenteditable="true" style="background:${st.bg || "#FEF9C3"};color:${st.color || "#1E293B"};border:1px solid ${st.borderColor || "#F59E0B"};border-radius:4px;">${txt}</div>`;
      const ed = host.querySelector(".rpt-float-textbox");
      ed?.addEventListener("mousedown", (e) => e.stopPropagation());
      ed?.addEventListener("blur", () => {
        ch.style = { ...(ch.style || {}), text: ed.innerText || "" };
      });
      return;
    }
    if (ch.type === "stamp") {
      const st = ch.style || {};
      const txt = String(st.text || ch.title || "已审核").replace(/</g, "&lt;");
      host.innerHTML = `<div class="rpt-float-stamp" style="color:${st.color || "#DC2626"};border-color:${st.color || "#DC2626"};">${txt}</div>`;
      return;
    }
    const dsCode = ch.datasetCode || "__empty";
    const dsObj = (this._dsCache && this._dsCache.get(ch.datasetCode)) || { fields: [], rows: [] };
    const isImg = ch.type === "image";
    const wStyle = isImg ? { ...(ch.style || {}), fit: ch.style?.fit || "fill" } : ch.style || {};
    renderBiWidget(
      host,
      {
        id: ch.id || `rlw_${idx}`,
        type: ch.type || "bar",
        title: ch.title || "",
        style: wStyle,
        dataConfig: {
          datasetCode: dsCode,
          xField: ch.xField || "",
          yField: ch.yField || "",
          yField2: ch.yField2 || "",
          valueField: ch.valueField || ch.yField || "",
          columns: ch.columns || dsObj.fields.slice(0, 5),
        },
      },
      { [dsCode]: dsObj },
      {}
    );
  }

  /** 解析 (r, c) 对应的主格（若落在合并单元格内则返回合并格左上角） */
  _resolveMasterCell(r, c) {
    const merges = (this.sheet && this.sheet.merges) || [];
    for (const m of merges) {
      if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) {
        return { r: m.r1, c: m.c1, isMerged: true, merge: m };
      }
    }
    return { r, c, isMerged: false, merge: null };
  }

  /** 移除同一主格内已存在的其他内嵌控件，确保单格（含合并格）严格只保留 1 个 inline 控件，杜绝浮上后露出底层残留副本 */
  _removeInlineWidgetsAtCell(masterR, masterC, keepChart = null) {
    if (!this.sheet || !Array.isArray(this.sheet.charts)) return;
    this.sheet.charts = this.sheet.charts.filter((item) => {
      if (keepChart && item === keepChart) return true;
      if (item.layoutMode && item.layoutMode !== "inline") return true;
      if (item.cellRow == null || item.cellCol == null) return true;
      const m = this._resolveMasterCell(Number(item.cellRow), Number(item.cellCol));
      return !(m.r === masterR && m.c === masterC);
    });
  }

  /** 根据浮层左上角 (x, y) 反算其正下方的单元格坐标（落入合并格自动归位主格） */
  _findCellAtOverlayPos(stage, x, y) {
    if (!stage) return this._resolveMasterCell(this.sel.r1, this.sel.c1);
    const tds = [...stage.querySelectorAll("td.grid-cell")];
    const cx = x + 20;
    const cy = y + 20;
    for (const td of tds) {
      const l = td.offsetLeft;
      const top = td.offsetTop;
      const w = td.offsetWidth;
      const h = td.offsetHeight;
      if (cx >= l && cx <= l + w && cy >= top && cy <= top + h) {
        return this._resolveMasterCell(Number(td.dataset.r), Number(td.dataset.c));
      }
    }
    // 若未精确落中，取左上角距离最近的单元格
    let best = null;
    let bestDist = Infinity;
    for (const td of tds) {
      const d = Math.hypot(td.offsetLeft - x, td.offsetTop - y);
      if (d < bestDist) {
        bestDist = d;
        best = td;
      }
    }
    if (best) return this._resolveMasterCell(Number(best.dataset.r), Number(best.dataset.c));
    return this._resolveMasterCell(this.sel.r1, this.sel.c1);
  }

  /** 按单元格实际可用空间与图片目标宽高做等比求交，确保图片宿主盒严格贴合画面、杜绝窄列或高行上下白边 */
  _fitCellImageHostBox(wrap, host, ch) {
    if (!wrap || !host || !ch || ch.type !== "image") return;
    const availW = Math.max(20, (wrap.clientWidth || 0) - 4);
    const availH = Math.max(16, (wrap.clientHeight || 0) - 4);
    const tw = Number(ch.w || 0);
    const th = Number(ch.height || 0);
    if (tw > 0 && th > 0 && availW > 0 && availH > 0) {
      const k = Math.min(1, availW / tw, availH / th);
      host.style.width = `${Math.max(20, Math.round(tw * k))}px`;
      host.style.height = `${Math.max(16, Math.round(th * k))}px`;
    } else if (availW > 0 && availH > 0) {
      host.style.width = `${availW}px`;
      host.style.height = `${availH}px`;
    }
  }

  /** 将单元格内嵌控件直接挂载到对应 <td> 并绑定 ResizeObserver 自动跟随单元格缩放 */
  async _mountGridCellWidgets(vp) {
    const mountSeq = (this._cellMountSeq = (this._cellMountSeq || 0) + 1);
    if (this._cellResizeObservers) {
      this._cellResizeObservers.forEach((ro) => ro.disconnect());
    }
    this._cellResizeObservers = [];
    if (!this.sheet) return;
    const charts = this.sheet.charts || [];
    const hosts = [...vp.querySelectorAll("[data-cw-host]")];
    if (!hosts.length) return;

    const list = hosts.map((host) => ({ host, idx: Number(host.dataset.cwHost), ch: charts[Number(host.dataset.cwHost)] })).filter((o) => o.ch);
    await this._ensureWidgetDatasets(list.map((o) => o.ch));
    if (mountSeq !== this._cellMountSeq) return;

    list.forEach(({ host, idx, ch }) => {
      if (!document.body.contains(host)) return;
      const wrap = host.closest(".cell-widget-wrap");
      if (wrap) wrap.classList.toggle("is-all-selected", Boolean(this._allSheetSelected));
      if (ch.type === "image" && wrap) {
        this._fitCellImageHostBox(wrap, host, ch);
      }
      this._paintReportWidget(host, ch, idx);

      // 绑定 ResizeObserver：图片监听外层 wrap 以便列宽/行高伸缩时实时重算等比宿主盒，其他组件监听 host
      if (typeof ResizeObserver !== "undefined") {
        let raf = 0;
        const obsTarget = ch.type === "image" && wrap ? wrap : host;
        let lastW = obsTarget.clientWidth;
        let lastH = obsTarget.clientHeight;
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
              if (!document.body.contains(host)) return;
              if (ch.type === "image" && wrap) this._fitCellImageHostBox(wrap, host, ch);
              this._paintReportWidget(host, ch, idx);
            });
          }
        });
        ro.observe(obsTarget);
        this._cellResizeObservers.push(ro);
      }
    });

    // 单元格内嵌控件：右键菜单切换层级（嵌入/浮上/沉下）/ 属性 / 删除（移除遮挡视线的悬浮工具栏）
    vp.querySelectorAll(".cell-widget-wrap[data-cw-idx]").forEach((wrap) => {
      wrap.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(wrap.dataset.cwIdx);
        const td = wrap.closest("td.grid-cell");
        const stage = vp.querySelector(".rpt-grid-stage");
        this._showSheetWidgetContextMenu(e.clientX, e.clientY, idx, { stage, td });
      });
    });
  }

  /** 统一切换表单控件层级（嵌入单元格 / 浮于上方 / 衬于下方） */
  _setSheetWidgetLayer(idx, nextMode, opts = {}) {
    const curCharts = this.sheet?.charts || [];
    const ch = curCharts[idx];
    if (!ch || nextMode === (ch.layoutMode || "inline")) return;
    const stage = opts.stage || document.querySelector("#sheetGridWrap .rpt-grid-stage");
    this.snapshot();
    if (nextMode === "inline") {
      const target = stage ? this._findCellAtOverlayPos(stage, Number(ch.x ?? 60), Number(ch.y ?? 48)) : { r: this.normSel?.r1 || 0, c: this.normSel?.c1 || 0, isMerged: false };
      ch.cellRow = target.r;
      ch.cellCol = target.c;
      this._removeInlineWidgetsAtCell(target.r, target.c, ch);
      if (!target.isMerged) {
        this.sheet.rowHeights = this.sheet.rowHeights || {};
        if (Number(this.sheet.rowHeights[String(target.r)] || 26) < 100) {
          this.sheet.rowHeights[String(target.r)] = Math.min(260, Math.max(140, Number(ch.height || 160)));
        }
      }
    } else {
      const td = opts.td;
      if (td && (ch.layoutMode || "inline") === "inline") {
        const zoom = this.zoom || 1;
        if (stage) {
          const tr = td.getBoundingClientRect();
          const sr = stage.getBoundingClientRect();
          ch.x = Math.max(0, Math.round((tr.left - sr.left) / zoom));
          ch.y = Math.max(0, Math.round((tr.top - sr.top) / zoom));
        } else {
          ch.x = Math.max(0, Math.round(td.offsetLeft));
          ch.y = Math.max(0, Math.round(td.offsetTop));
        }
        ch.w = Math.max(120, Math.round(td.offsetWidth));
        ch.height = Math.max(60, Math.round(td.offsetHeight));
      }
      const prevMaster = ch.cellRow != null && ch.cellCol != null
        ? this._resolveMasterCell(Number(ch.cellRow), Number(ch.cellCol))
        : null;
      delete ch.cellRow;
      delete ch.cellCol;
      if (prevMaster) this._removeInlineWidgetsAtCell(prevMaster.r, prevMaster.c, ch);
    }
    ch.layoutMode = nextMode;
    this.renderGrid();
    this.renderLiveWidgetsPreview();
    this.renderInspector();
  }

  /** 将处于嵌入单元格状态（inline）的表单组件迁移至另一目标单元格（落入合并格自动归位主格；留在原格内无动作） */
  _moveInlineWidgetToCell(idx, targetR, targetC) {
    const curCharts = this.sheet?.charts || [];
    const ch = curCharts[idx];
    if (!ch || (ch.layoutMode && ch.layoutMode !== "inline")) return false;
    const srcMaster =
      ch.cellRow != null && ch.cellCol != null
        ? this._resolveMasterCell(Number(ch.cellRow), Number(ch.cellCol))
        : null;
    const dstMaster = this._resolveMasterCell(Number(targetR), Number(targetC));
    if (srcMaster && srcMaster.r === dstMaster.r && srcMaster.c === dstMaster.c) return false;
    this.snapshot();
    ch.cellRow = dstMaster.r;
    ch.cellCol = dstMaster.c;
    ch.layoutMode = "inline";
    this._removeInlineWidgetsAtCell(dstMaster.r, dstMaster.c, ch);
    if (ch.type === "image" && (ch.style?.url || ch.url)) {
      this._applySheetImageBoxSize(ch).then(() => {
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      });
    } else if (!dstMaster.isMerged) {
      this.sheet.rowHeights = this.sheet.rowHeights || {};
      if (Number(this.sheet.rowHeights[String(dstMaster.r)] || 26) < 100) {
        this.sheet.rowHeights[String(dstMaster.r)] = Math.min(260, Math.max(140, Number(ch.height || 160)));
      }
    }
    this.sel = {
      r1: dstMaster.r,
      c1: dstMaster.c,
      r2: dstMaster.r2 != null ? dstMaster.r2 : dstMaster.r,
      c2: dstMaster.c2 != null ? dstMaster.c2 : dstMaster.c,
    };
    this.extraSelections = [];
    this.renderGrid();
    this.renderLiveWidgetsPreview();
    this.renderInspector();
    showToast(`已将组件移至 ${toA1(dstMaster.r, dstMaster.c)}`, "ok");
    return true;
  }

  /** 表单单元格内嵌组件安全同步行列宽/行高：嵌入时只撑大不压缩原格，缩小时取同行最大行高与同列最大列宽保护其他组件 */
  _syncSheetCellTrackBounds(ch, reqW, reqH, { allowShrink = false } = {}) {
    if (!ch || !this.sheet) return;
    if ((ch.layoutMode && ch.layoutMode !== "inline") || ch.cellRow == null || ch.cellCol == null) return;
    const master = this._resolveMasterCell(Number(ch.cellRow), Number(ch.cellCol));
    this.sheet.colWidths = this.sheet.colWidths || {};
    this.sheet.rowHeights = this.sheet.rowHeights || {};
    const r1 = master.r;
    const c1 = master.c;
    const r2 = master.r2 != null ? master.r2 : r1;
    const c2 = master.c2 != null ? master.c2 : c1;

    // 扫描同行/同列其他内嵌单元格组件的最大需求宽高作为保护底线
    const colFloor = {};
    const rowFloor = {};
    for (let cc = c1; cc <= c2; cc++) colFloor[cc] = 0;
    for (let rr = r1; rr <= r2; rr++) rowFloor[rr] = 0;
    for (const other of this.sheet.charts || []) {
      if (!other || other === ch) continue;
      if ((other.layoutMode && other.layoutMode !== "inline") || other.cellRow == null || other.cellCol == null) continue;
      const om = this._resolveMasterCell(Number(other.cellRow), Number(other.cellCol));
      const or2 = om.r2 != null ? om.r2 : om.r;
      const oc2 = om.c2 != null ? om.c2 : om.c;
      const oCs = Math.max(1, oc2 - om.c + 1);
      const oRs = Math.max(1, or2 - om.r + 1);
      const owNeed = Number(other.w || 0) > 0 ? Math.round((Number(other.w) + 8) / oCs) : 0;
      const ohNeed = Number(other.height || 0) > 0 ? Math.round((Number(other.height) + 6) / oRs) : 0;
      for (let cc = Math.max(c1, om.c); cc <= Math.min(c2, oc2); cc++) {
        if (owNeed > (colFloor[cc] || 0)) colFloor[cc] = owNeed;
      }
      for (let rr = Math.max(r1, om.r); rr <= Math.min(r2, or2); rr++) {
        if (ohNeed > (rowFloor[rr] || 0)) rowFloor[rr] = ohNeed;
      }
    }

    const needW = reqW > 0 ? Math.round(reqW) + 8 : 0;
    const needH = reqH > 0 ? Math.round(reqH) + 6 : 0;

    if (c1 === c2 && r1 === r2) {
      const curColW = Number(this.sheet.colWidths[String(c1)] || 100);
      const curRowH = Number(this.sheet.rowHeights[String(r1)] || 26);
      const finalColW = allowShrink
        ? Math.max(needW, colFloor[c1] || 0, 64)
        : Math.max(curColW, needW, colFloor[c1] || 0, 64);
      const finalRowH = allowShrink
        ? Math.max(needH, rowFloor[r1] || 0, 36)
        : Math.max(curRowH, needH, rowFloor[r1] || 0, 36);
      this.sheet.colWidths[String(c1)] = Math.min(728, finalColW);
      this.sheet.rowHeights[String(r1)] = Math.min(568, finalRowH);
      return;
    }

    // 合并单元格：跨列/跨行均分的同时遵守不压缩与同行/同列其他组件保护底线
    const cs = Math.max(1, c2 - c1 + 1);
    const rs = Math.max(1, r2 - r1 + 1);
    const perW = Math.max(48, Math.round(needW / cs));
    const perH = Math.max(28, Math.round(needH / rs));
    for (let cc = c1; cc <= c2; cc++) {
      const curW = Number(this.sheet.colWidths[String(cc)] || 100);
      const targetW = allowShrink ? Math.max(perW, colFloor[cc] || 0, 48) : Math.max(curW, perW, colFloor[cc] || 0, 48);
      this.sheet.colWidths[String(cc)] = Math.min(728, targetW);
    }
    for (let rr = r1; rr <= r2; rr++) {
      const curH = Number(this.sheet.rowHeights[String(rr)] || 26);
      const targetH = allowShrink ? Math.max(perH, rowFloor[rr] || 0, 28) : Math.max(curH, perH, rowFloor[rr] || 0, 28);
      this.sheet.rowHeights[String(rr)] = Math.min(568, targetH);
    }
  }

  /** 按图片自然尺寸 + 缩放/裁剪/旋转，自动同步表单图片组件（及嵌入单元格行列）宽高 */
  async _applySheetImageBoxSize(ch, opts = {}) {
    if (!ch || ch.type !== "image") return;
    const st = ch.style || (ch.style = {});
    const url = String(st.url || ch.url || "").trim();
    if (!url) return;
    if (!st.naturalWidth || !st.naturalHeight) {
      const m = await measureImageUrl(url);
      if (m) {
        st.naturalWidth = m.naturalWidth;
        st.naturalHeight = m.naturalHeight;
      }
    }
    if (!st.naturalWidth || !st.naturalHeight) return;
    const box = computeEffectiveImageBox(st.naturalWidth, st.naturalHeight, st, { minW: 48, minH: 36, maxW: 560, maxH: 560 });
    st.autoSized = true;
    ch.w = box.w;
    ch.height = box.h;
    this._syncSheetCellTrackBounds(ch, box.w, box.h, { allowShrink: Boolean(opts?.allowShrink) });
  }

  /** 同步表单单元格内嵌非图片组件的宽高及所在单元格列宽/行高（支持合并格均分与同行/同列最大值保护） */
  _applySheetCellWidgetSize(ch, w, h, reset = false, opts = {}) {
    if (!ch || !this.sheet) return;
    const nw = reset ? 220 : Math.max(60, Math.min(720, Math.round(Number(w) || 220)));
    const nh = reset ? 160 : Math.max(36, Math.min(560, Math.round(Number(h) || 160)));
    ch.w = nw;
    ch.height = nh;
    this._syncSheetCellTrackBounds(ch, nw, nh, { allowShrink: opts.allowShrink !== false });
  }

  /** 启动表单组件画布原地直操层（图片全功能裁剪/缩放/旋转；单元格内嵌非图片组件纯缩放） */
  _startSheetWidgetInlineEdit(idx) {
    const ch = (this.sheet?.charts || [])[idx];
    if (!ch) return;
    const isInline = !ch.layoutMode || ch.layoutMode === "inline";
    const getTargetEl = () =>
      isInline
        ? (ch.type === "image"
            ? document.querySelector(`#rptGridViewport .cell-widget-wrap[data-cw-idx="${idx}"] .cell-widget-canvas-host`) ||
              document.querySelector(`#rptGridViewport .cell-widget-wrap[data-cw-idx="${idx}"]`)
            : document.querySelector(`#rptGridViewport .cell-widget-wrap[data-cw-idx="${idx}"]`) ||
              document.querySelector(`.cell-widget-wrap[data-cw-idx="${idx}"]`))
        : document.querySelector(`#rptGridViewport .widget-overlay-card[data-rw-idx="${idx}"] .rpt-ov-body`) ||
          document.querySelector(`#rptGridViewport .widget-overlay-card[data-rw-idx="${idx}"]`);
    if (ch.type === "image") {
      ch.style = ch.style || {};
      const url = String(ch.style.url || ch.url || "").trim();
      if (!url) {
        showToast("请先双击加载图片", "info");
        return;
      }
      activateInlineImageEditor({
        mode: "image",
        getTargetEl,
        url,
        style: ch.style,
        zoom: this.zoom || 1,
        bounds: { minW: 48, minH: 36, maxW: 560, maxH: 560 },
        onCommit: async (patch) => {
          this.snapshot();
          Object.assign(ch.style, patch);
          await this._applySheetImageBoxSize(ch, { allowShrink: true });
          this.renderGrid();
          this.renderLiveWidgetsPreview();
          this.renderInspector();
        },
      });
      return;
    }
    if (!isInline) return;
    activateInlineImageEditor({
      mode: "box-resize",
      allowCrop: false,
      allowRotate: false,
      getTargetEl,
      zoom: this.zoom || 1,
      minW: 60,
      minH: 36,
      maxW: 720,
      maxH: 560,
      defaultBox: { w: 220, h: 160 },
      onCommit: async ({ w, h, reset }) => {
        this.snapshot();
        this._applySheetCellWidgetSize(ch, w, h, reset, { allowShrink: true });
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      },
    });
  }

  /** 表单悬浮/内嵌控件右键上下文菜单（集成属性编辑、嵌入/浮上/沉下、删除） */
  _showSheetWidgetContextMenu(clientX, clientY, idx, opts = {}) {
    const curCharts = this.sheet?.charts || [];
    const ch = curCharts[idx];
    const menu = document.getElementById("rptContextMenu");
    if (!ch || !menu) return;
    const curMode = ch.layoutMode || "inline";
    const mkItem = (cmd, icon, label, extraCls = "") =>
      `<button type="button" class="ctx-item ${extraCls}" data-sw-cmd="${cmd}"><span>${icon} ${label}</span></button>`;
    menu.innerHTML = [
      mkItem("edit", "⚙", "属性与数据源"),
      ch.type === "image"
        ? mkItem("img_tx", "✂", "裁剪 / 缩放 / 旋转")
        : curMode === "inline"
        ? mkItem("box_resize", "⤢", "鼠标缩放尺寸")
        : "",
      `<div class="ctx-sep"></div>`,
      mkItem("layer_inline", curMode === "inline" ? "✓" : "·", "嵌入单元格"),
      mkItem("layer_front", curMode === "float_front" ? "✓" : "·", "浮于上方"),
      mkItem("layer_back", curMode === "float_back" ? "✓" : "·", "衬于下方"),
      `<div class="ctx-sep"></div>`,
      mkItem("delete", "✕", "删除组件", "danger"),
    ].filter(Boolean).join("");
    menu.classList.add("open");
    const mw = menu.offsetWidth || 168;
    const mh = menu.offsetHeight || 200;
    const left = Math.max(6, Math.min(window.innerWidth - mw - 8, clientX));
    const top = Math.max(6, Math.min(window.innerHeight - mh - 8, clientY));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.querySelectorAll("[data-sw-cmd]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const cmd = btn.dataset.swCmd;
        this.hideContextMenu();
        if (cmd === "edit") {
          dismissInlineImageEditor();
          this._openSheetWidgetModal(idx);
        } else if (cmd === "img_tx" || cmd === "box_resize") {
          this._startSheetWidgetInlineEdit(idx);
        } else if (cmd === "layer_inline") {
          this._setSheetWidgetLayer(idx, "inline", opts);
        } else if (cmd === "layer_front") {
          this._setSheetWidgetLayer(idx, "float_front", opts);
        } else if (cmd === "layer_back") {
          this._setSheetWidgetLayer(idx, "float_back", opts);
        } else if (cmd === "delete") {
          this.snapshot();
          curCharts.splice(idx, 1);
          this.renderGrid();
          this.renderLiveWidgetsPreview();
          this.renderInspector();
        }
      });
    });
  }

  /** 报表网格右下角拖拽手柄：向下/右/右下增行增列，向上/左/左上删行删列（沿真实网格线预览，松手生效并支持撤销） */
  _bindGridExpandHandle(vp, curRows, curCols) {
    const handle = vp?.querySelector("#rptGridExpandHandle");
    const wrap = vp?.querySelector(".rpt-grid-table-wrap");
    const tbl = wrap?.querySelector("table.sheet-table");
    if (!handle || !wrap || !tbl || !this.sheet) return;
    handle.title = "8 方向拖拽调整表格行列（向下/右增，向上/左删）";
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const zoom = this.zoom || 1;
      const sx = e.clientX;
      const sy = e.clientY;
      const baseW = tbl.offsetWidth;
      const baseH = tbl.offsetHeight;
      const rowStep = 26;
      const colStep = 96;
      const minRows = 3;
      const minCols = 2;

      // 采集当前每行底边与每列右边的真实像素位置，便于向上/向左拖拽精准贴合网格线
      const tbodyRows = [...tbl.querySelectorAll("tbody > tr")];
      const theadCols = [...tbl.querySelectorAll("thead > tr > th.col-hdr")];
      const rowEdges = [tbodyRows[0] ? tbodyRows[0].offsetTop : 24];
      tbodyRows.forEach((tr) => rowEdges.push(tr.offsetTop + tr.offsetHeight));
      const colEdges = [theadCols[0] ? theadCols[0].offsetLeft : 38];
      theadCols.forEach((th) => colEdges.push(th.offsetLeft + th.offsetWidth));

      handle.classList.add("dragging");
      const ghost = document.createElement("div");
      ghost.className = "rpt-grid-expand-ghost";
      ghost.style.width = `${baseW}px`;
      ghost.style.height = `${baseH}px`;
      wrap.appendChild(ghost);

      const badge = document.createElement("div");
      badge.className = "rpt-grid-expand-badge";
      badge.style.display = "none";
      document.body.appendChild(badge);

      let targetRows = curRows;
      let targetCols = curCols;

      const onMove = (mv) => {
        const dx = (mv.clientX - sx) / zoom;
        const dy = (mv.clientY - sy) / zoom;

        // 纵向：向下增行、向上删行
        let ghostH = baseH;
        if (dy > 14) {
          const addR = Math.max(1, Math.round(dy / rowStep));
          targetRows = Math.min(500, curRows + addR);
          ghostH = baseH + (targetRows - curRows) * rowStep;
        } else if (dy < -14 && curRows > minRows) {
          const curY = baseH + dy;
          let bestR = curRows;
          for (let r = curRows - 1; r >= minRows; r--) {
            const mid = ((rowEdges[r] ?? baseH) + (rowEdges[r + 1] ?? baseH)) / 2;
            if (curY <= mid) bestR = r;
          }
          targetRows = Math.max(minRows, Math.min(curRows, bestR));
          ghostH = rowEdges[targetRows] ?? Math.max(40, baseH + dy);
        } else {
          targetRows = curRows;
        }

        // 横向：向右增列、向左删列
        let ghostW = baseW;
        if (dx > 24) {
          const addC = Math.max(1, Math.round(dx / colStep));
          targetCols = Math.min(60, curCols + addC);
          ghostW = baseW + (targetCols - curCols) * colStep;
        } else if (dx < -24 && curCols > minCols) {
          const curX = baseW + dx;
          let bestC = curCols;
          for (let c = curCols - 1; c >= minCols; c--) {
            const mid = ((colEdges[c] ?? baseW) + (colEdges[c + 1] ?? baseW)) / 2;
            if (curX <= mid) bestC = c;
          }
          targetCols = Math.max(minCols, Math.min(curCols, bestC));
          ghostW = colEdges[targetCols] ?? Math.max(80, baseW + dx);
        } else {
          targetCols = curCols;
        }

        const dR = targetRows - curRows;
        const dC = targetCols - curCols;
        const isShrink = dR < 0 || dC < 0;

        ghost.classList.toggle("is-shrink", isShrink);
        ghost.style.width = `${Math.max(40, Math.round(ghostW))}px`;
        ghost.style.height = `${Math.max(40, Math.round(ghostH))}px`;

        if (dR !== 0 || dC !== 0) {
          const parts = [];
          if (dR > 0) parts.push(`+${dR} 行`);
          else if (dR < 0) parts.push(`${dR} 行`);
          if (dC > 0) parts.push(`+${dC} 列`);
          else if (dC < 0) parts.push(`${dC} 列`);
          badge.classList.toggle("is-shrink", isShrink);
          badge.textContent = `${parts.join(" · ")}（共 ${targetRows}×${targetCols}）`;
          badge.style.left = `${mv.clientX + 14}px`;
          badge.style.top = `${mv.clientY + 14}px`;
          badge.style.display = "block";
        } else {
          badge.style.display = "none";
        }
      };

      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        handle.classList.remove("dragging");
        ghost.remove();
        badge.remove();
        if (targetRows !== curRows || targetCols !== curCols) {
          this.snapshot();
          // 若删减了行或列，同步清理越界单元格与合并区域并修正当前选区
          if (targetRows < curRows || targetCols < curCols) {
            const cells = this.sheet.cells || {};
            Object.keys(cells).forEach((k) => {
              const [rStr, cStr] = k.split(",");
              const r = Number(rStr);
              const c = Number(cStr);
              if (r >= targetRows || c >= targetCols) delete cells[k];
            });
            if (Array.isArray(this.sheet.merges)) {
              this.sheet.merges = this.sheet.merges
                .filter((m) => m.r1 < targetRows && m.c1 < targetCols)
                .map((m) => ({
                  r1: m.r1,
                  c1: m.c1,
                  r2: Math.min(m.r2, targetRows - 1),
                  c2: Math.min(m.c2, targetCols - 1),
                }))
                .filter((m) => m.r2 > m.r1 || m.c2 > m.c1);
            }
          }
          this.sheet.rows = targetRows;
          this.sheet.cols = targetCols;
          if (this.sel) {
            this.sel.r1 = Math.min(this.sel.r1, targetRows - 1);
            this.sel.r2 = Math.min(this.sel.r2, targetRows - 1);
            this.sel.c1 = Math.min(this.sel.c1, targetCols - 1);
            this.sel.c2 = Math.min(this.sel.c2, targetCols - 1);
          }
          this.renderGrid();
          this.syncSelectionUI();
          this.renderInspector();
        }
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  /** 在表单网格画布上挂载浮上 (float_front) / 沉下 (float_back) 控件，并绑定鼠标拖移与调大小 */
  async _mountGridOverlayWidgets(vp) {
    const mountSeq = (this._ovMountSeq = (this._ovMountSeq || 0) + 1);
    const stage = vp.querySelector(".rpt-grid-stage");
    if (!stage || !this.sheet) return;
    const charts = this.sheet.charts || [];
    const overlays = charts
      .map((ch, idx) => ({ ch, idx }))
      .filter(({ ch }) => ch.layoutMode === "float_front" || ch.layoutMode === "float_back");
    stage.querySelectorAll(".widget-overlay-card, .float-back-handle, .rpt-fb-resize-e, .rpt-fb-resize-s, .rpt-fb-resize-se").forEach((n) => n.remove());
    if (!overlays.length) return;

    await this._ensureWidgetDatasets(overlays.map((o) => o.ch));
    // 防止连续重绘导致的异步竞态双卡片挂载
    if (mountSeq !== this._ovMountSeq || !document.body.contains(stage)) return;
    stage.querySelectorAll(".widget-overlay-card, .float-back-handle, .rpt-fb-resize-e, .rpt-fb-resize-s, .rpt-fb-resize-se").forEach((n) => n.remove());
    const zoom = this.zoom || 1;

    // 点击空白网格或单张浮动对象时取消全选标记，点击空白网格同时取消所有浮动对象选中态
    if (!stage.dataset.ovDeselBound) {
      stage.dataset.ovDeselBound = "1";
      stage.addEventListener("mousedown", (ev) => {
        if (!ev.target.closest("th.corner-hdr")) {
          this._clearAllSheetSelectedFlag();
        }
        if (!ev.target.closest(".widget-overlay-card, .float-back-handle, .rpt-fb-resize-e, .rpt-fb-resize-s, .rpt-fb-resize-se, th.corner-hdr")) {
          stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
        }
      });
    }

    overlays.forEach(({ ch, idx }) => {
      const mode = ch.layoutMode || "float_front";
      const w = Number(ch.w || 360);
      const h = Number(ch.height || 200);
      const x = Number(ch.x ?? 60);
      const y = Number(ch.y ?? 48);
      const isCleanObj = ["image", "textbox", "stamp", "shape"].includes(ch.type);
      const isSelNow = Boolean(this._allSheetSelected || (this._pendingSelectWidgetId && ch.id === this._pendingSelectWidgetId));
      const card = document.createElement("div");
      card.className = `widget-overlay-card mode-${mode}${isCleanObj ? " is-clean-object" : ""}${ch.type === "textbox" ? " is-textbox-obj" : ""}${isSelNow ? " selected" : ""}`;
      if (this._pendingSelectWidgetId && ch.id === this._pendingSelectWidgetId) {
        this._pendingSelectWidgetId = null;
      }
      card.dataset.rwIdx = String(idx);
      card.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
      card.title = `${ch.title || ch.type}（右键：层级/删除，双击：属性）`;
      card.innerHTML = `
        <div class="rpt-ov-body" style="flex:1;width:100%;height:100%;position:relative;padding:${isCleanObj ? "0" : "4px"};overflow:hidden;cursor:${mode === "float_front" ? "move" : "default"};"></div>
        <div class="widget-resize-e" data-resize-axis="e" title="拖拽调节宽度"></div>
        <div class="widget-resize-s" data-resize-axis="s" title="拖拽调节高度"></div>
        <div class="widget-resize-handle" data-resize-axis="se" title="拖拽调节大小"></div>`;
      stage.appendChild(card);

      const body = card.querySelector(".rpt-ov-body");
      this._paintReportWidget(body, ch, idx);

      // 双击浮动组件：弹出「基础属性 + 关联数据源」配置框
      card.addEventListener("dblclick", (e) => {
        if (e.target.closest("button, [data-resize-axis]")) return;
        e.preventDefault();
        e.stopPropagation();
        this._openSheetWidgetModal(idx);
      });

      // 右键浮动组件：打开层级切换（嵌入/浮上/沉下）/ 属性 / 删除菜单
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
        card.classList.add("selected");
        this._showSheetWidgetContextMenu(e.clientX, e.clientY, idx, { stage });
      });

      // 沉底控件 (float_back) 在网格上方渲染极简透明拖拽边条与三向缩放手柄（无遮挡按钮条，右键切层级）
      let dragTargetEl = card;
      let floatHandle = null;
      let floatResizeEl = null;
      let floatResizeE = null;
      let floatResizeS = null;
      const syncFloatBackHandles = (px, py, pw, ph) => {
        if (floatHandle) {
          floatHandle.style.left = `${px}px`;
          floatHandle.style.top = `${py}px`;
          floatHandle.style.width = `${pw}px`;
        }
        if (floatResizeEl) {
          floatResizeEl.style.left = `${px + pw - 12}px`;
          floatResizeEl.style.top = `${py + ph - 12}px`;
        }
        if (floatResizeE) {
          floatResizeE.style.left = `${px + pw - 4}px`;
          floatResizeE.style.top = `${py + 6}px`;
          floatResizeE.style.height = `${Math.max(20, ph - 20)}px`;
        }
        if (floatResizeS) {
          floatResizeS.style.left = `${px + 6}px`;
          floatResizeS.style.top = `${py + ph - 4}px`;
          floatResizeS.style.width = `${Math.max(24, pw - 20)}px`;
        }
      };
      card._syncFloatHandles = syncFloatBackHandles;
      if (mode === "float_back") {
        floatHandle = document.createElement("div");
        floatHandle.className = "float-back-handle";
        floatHandle.dataset.rwIdx = String(idx);
        floatHandle.title = `沉底组件：${ch.title || ch.type}（拖动移动 / 双击属性 / 右键菜单）`;
        floatHandle.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:12px;padding:0;background:transparent;border-top:2px dashed rgba(59,130,246,0.55);`;
        stage.appendChild(floatHandle);
        dragTargetEl = floatHandle;
        floatHandle.addEventListener("click", (e) => {
          e.stopPropagation();
          stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
          card.classList.add("selected");
          floatHandle.classList.add("selected");
          this.renderInspector();
        });
        floatHandle.addEventListener("dblclick", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._openSheetWidgetModal(idx);
        });
        floatHandle.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
          card.classList.add("selected");
          floatHandle.classList.add("selected");
          this._showSheetWidgetContextMenu(e.clientX, e.clientY, idx, { stage });
        });
        // 同步在网格上方放顶层右/下/右下三向缩放手柄，避免沉底卡片的缩放手柄被单元格挡住
        floatResizeE = document.createElement("div");
        floatResizeE.className = "rpt-fb-resize-e";
        floatResizeE.dataset.resizeAxis = "e";
        floatResizeE.title = "拖拽调节沉底控件宽度";
        stage.appendChild(floatResizeE);

        floatResizeS = document.createElement("div");
        floatResizeS.className = "rpt-fb-resize-s";
        floatResizeS.dataset.resizeAxis = "s";
        floatResizeS.title = "拖拽调节沉底控件高度";
        stage.appendChild(floatResizeS);

        floatResizeEl = document.createElement("div");
        floatResizeEl.className = "widget-resize-handle rpt-fb-resize-se";
        floatResizeEl.dataset.resizeAxis = "se";
        floatResizeEl.title = "拖拽调节沉底控件大小";
        floatResizeEl.style.cssText = `position:absolute;z-index:27;width:12px;height:12px;`;
        stage.appendChild(floatResizeEl);

        syncFloatBackHandles(x, y, w, h);
      }

      // 鼠标拖拽移动位置（浮上对象可直接按住本体或操作栏拖动，点按钮/缩放手柄/可编辑文本框不拦截）
      dragTargetEl.addEventListener("mousedown", (e) => {
        if (
          e.target.closest("button") ||
          e.target.closest("[data-resize-axis]") ||
          e.target.closest('[contenteditable="true"]')
        ) return;
        e.preventDefault();
        e.stopPropagation();
        const liveCh = (this.sheet?.charts || [])[idx] || ch;
        stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
        card.classList.add("selected");
        if (floatHandle) floatHandle.classList.add("selected");
        this.snapshot();
        const sx = e.clientX, sy = e.clientY;
        const ox = Number(liveCh.x ?? 60), oy = Number(liveCh.y ?? 48);
        const curW = Number(liveCh.w || 360), curH = Number(liveCh.height || 200);
        const onMove = (mv) => {
          const rawX = Math.max(0, Math.round(ox + (mv.clientX - sx) / zoom));
          const rawY = Math.max(0, Math.round(oy + (mv.clientY - sy) / zoom));
          const snapped = this._snapReportOverlayPos(stage, idx, rawX, rawY, curW, curH, Boolean(mv.altKey));
          const nx = snapped.x, ny = snapped.y;
          liveCh.x = nx; liveCh.y = ny;
          card.style.left = `${nx}px`;
          card.style.top = `${ny}px`;
          syncFloatBackHandles(nx, ny, curW, curH);
          this._renderRptSnapGuides(stage, snapped.guides);
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this._clearRptSnapGuides(stage);
          this.renderInspector();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      // 右侧调宽 / 下侧调高 / 右下角双向拖拽（同时支持本体手柄与沉底顶层手柄）
      const bindRptResize = (handleEl, axisOverride) => {
        if (!handleEl) return;
        const axis = axisOverride || handleEl.dataset.resizeAxis || "se";
        const resizeW = axis === "e" || axis === "se";
        const resizeH = axis === "s" || axis === "se";
        handleEl.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const liveCh = (this.sheet?.charts || [])[idx] || ch;
          stage.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));
          card.classList.add("selected");
          if (floatHandle) floatHandle.classList.add("selected");
          this.snapshot();
          const sx = e.clientX, sy = e.clientY;
          const ow = Number(liveCh.w || 360), oh = Number(liveCh.height || 200);
          let raf = 0;
          const onMove = (mv) => {
            const nw = resizeW ? Math.max(120, Math.min(1100, Math.round(ow + (mv.clientX - sx) / zoom))) : ow;
            const nh = resizeH ? Math.max(48, Math.min(640, Math.round(oh + (mv.clientY - sy) / zoom))) : oh;
            if (resizeW) {
              liveCh.w = nw;
              card.style.width = `${nw}px`;
            }
            if (resizeH) {
              liveCh.height = nh;
              card.style.height = `${nh}px`;
            }
            syncFloatBackHandles(Number(liveCh.x ?? 60), Number(liveCh.y ?? 48), Number(liveCh.w || 360), Number(liveCh.height || 200));
            if (!raf) {
              raf = requestAnimationFrame(() => { raf = 0; this._paintReportWidget(body, liveCh, idx); });
            }
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            this._paintReportWidget(body, liveCh, idx);
            this.renderInspector();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
      };
      bindRptResize(card.querySelector(".widget-resize-e"), "e");
      bindRptResize(card.querySelector(".widget-resize-s"), "s");
      bindRptResize(card.querySelector(".widget-resize-handle"), "se");
      bindRptResize(floatResizeE, "e");
      bindRptResize(floatResizeS, "s");
      bindRptResize(floatResizeEl, "se");
    });
  }

  async renderLiveWidgetsPreview() {
    const bar = document.getElementById("rptLiveWidgetsBar");
    if (!bar) return;
    const allCharts = (this.sheet && this.sheet.charts) || [];
    // 已锚定到单元格的 inline 控件直接渲染在表格 <td> 内；此处仅兜底展示未绑定单元格的历史旧控件
    const unanchoredList = allCharts
      .map((ch, idx) => ({ ch, idx }))
      .filter(({ ch }) => (!ch.layoutMode || ch.layoutMode === "inline") && (ch.cellRow == null || ch.cellCol == null));
    if (!unanchoredList.length) {
      bar.style.display = "none";
      bar.innerHTML = "";
      return;
    }
    bar.style.display = "block";
    bar.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
      <span style="font-size:11.5px;font-weight:600;color:var(--text-secondary);">未锚定单元格的历史控件 (${unanchoredList.length})</span>
    </div>
    <div class="rpt-live-widgets-grid">
      ${unanchoredList
        .map(({ ch, idx }) => {
          const h = Math.max(96, Math.min(360, Number(ch.height || 140)));
          return `<div class="rpt-live-widget-mini" data-inline-idx="${idx}">
            <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;gap:4px;">
              <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${(ch.title || ch.type).replace(/</g, "&lt;")}</span>
              <span class="widget-layer-pills">
                <button type="button" class="widget-layer-pill active" data-inl-dock="${idx}">嵌入当前格</button>
                <button type="button" class="widget-layer-pill" data-inl-layer="float_front" data-idx="${idx}">浮上</button>
                <button type="button" class="widget-layer-pill" data-inl-layer="float_back" data-idx="${idx}">沉下</button>
              </span>
            </div>
            <div id="rptLiveW_${idx}" style="width:100%;height:${h}px;position:relative;"></div>
          </div>`;
        })
        .join("")}
    </div>`;

    await this._ensureWidgetDatasets(unanchoredList.map((o) => o.ch));
    unanchoredList.forEach(({ ch, idx }) => {
      const host = document.getElementById(`rptLiveW_${idx}`);
      this._paintReportWidget(host, ch, idx);
    });

    bar.querySelectorAll("[data-inl-dock]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = allCharts[Number(btn.dataset.inlDock)];
        if (!ch) return;
        this.snapshot();
        const master = this._resolveMasterCell(this.normSel.r1, this.normSel.c1);
        ch.layoutMode = "inline";
        ch.cellRow = master.r;
        ch.cellCol = master.c;
        this._removeInlineWidgetsAtCell(master.r, master.c, ch);
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      });
    });

    bar.querySelectorAll("[data-inl-layer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = allCharts[Number(btn.dataset.idx)];
        if (!ch) return;
        this.snapshot();
        ch.layoutMode = btn.dataset.inlLayer;
        if (!ch.w) ch.w = 360;
        if (ch.x == null) ch.x = 60;
        if (ch.y == null) ch.y = 48;
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      });
    });
  }

  /* ==================== 全选、全对象富剪贴板、格式刷与行列结构编辑 ==================== */

  /** 退出全选整表态并同步清除全选视觉高亮 */
  _clearAllSheetSelectedFlag() {
    if (!this._allSheetSelected) return;
    this._allSheetSelected = false;
    const vp = document.getElementById("rptGridViewport");
    vp?.querySelectorAll(".cell-widget-wrap.is-all-selected").forEach((el) => el.classList.remove("is-all-selected"));
  }

  /** 将表单全选视觉高亮同步到全部内嵌对象与全部非嵌入悬浮/沉底对象 */
  _syncAllSheetVisualSelection() {
    const vp = document.getElementById("rptGridViewport");
    if (!vp) return;
    const on = Boolean(this._allSheetSelected);
    vp.querySelectorAll(".cell-widget-wrap").forEach((el) => el.classList.toggle("is-all-selected", on));
    if (on) {
      vp.querySelectorAll(".widget-overlay-card, .float-back-handle").forEach((el) => el.classList.add("selected"));
    }
  }

  /** 全选当前工作表（覆盖全部单元格、合并单元格及表内全部嵌入/非嵌入悬浮沉底对象） */
  selectAllSheet() {
    if (!this.sheet) return;
    const maxR = Math.max(0, (this.sheet.rows || 14) - 1);
    const maxC = Math.max(0, (this.sheet.cols || 10) - 1);
    this.extraSelections = [];
    this.sel = { r1: 0, c1: 0, r2: maxR, c2: maxC };
    this._allSheetSelected = true;
    this.renderGrid();
    this._syncAllSheetVisualSelection();
    this.syncSelectionUI();
    this.renderInspector();
    const objCnt = (this.sheet.charts || []).length;
    showToast(objCnt ? `已全选当前表单全部单元格与 ${objCnt} 个对象` : "已全选当前表单", "info");
  }

  /** 按目标粘贴行列偏移自动重写公式中的相对单元格引用（如 =SUM(B2:B5) 右移一列变为 =SUM(C2:C5)） */
  _shiftFormulaRefs(val, dRow, dCol) {
    if (typeof val !== "string" || !val.startsWith("=") || (dRow === 0 && dCol === 0)) return val;
    // 跳过引号内字符串常量与带 ! 前缀的跨表引用，仅偏移当前表相对坐标
    const segs = val.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'(?!\s*!))/g);
    for (let i = 0; i < segs.length; i += 2) {
      segs[i] = segs[i].replace(
        /((?:'[^']+'|[A-Za-z0-9_\u4e00-\u9fff]+)!(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?))|(?<![A-Za-z0-9_!])(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g,
        (full, crossRef, _crBody, absC, colStr, absR, rowStr) => {
          if (crossRef || !colStr) return full;
          const parsed = fromA1(`${colStr.toUpperCase()}${rowStr}`);
          if (!parsed || parsed.c > 700 || parsed.r > 20000) return full;
          const nc = absC ? parsed.c : Math.max(0, parsed.c + dCol);
          const nr = absR ? parsed.r : Math.max(0, parsed.r + dRow);
          return `${absC}${colToLetters(nc)}${absR}${nr + 1}`;
        }
      );
    }
    return segs.join("");
  }

  /** 将当前报表选区序列化为标准带真实边框/格式/图表快照的 HTML <table> 与 RFC-4180 TSV（高保真粘贴至 Excel / WPS / 文档设计器） */
  _serializeSelectionToHtmlAndTsv(r1, c1, r2, c2, relMerges) {
    const escH = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    const skip = new Set();
    const spanMap = new Map();
    (relMerges || []).forEach((m) => {
      const rs = m.dr2 - m.dr1 + 1;
      const cs = m.dc2 - m.dc1 + 1;
      spanMap.set(`${m.dr1},${m.dc1}`, { rs, cs });
      for (let rr = m.dr1; rr <= m.dr2; rr++) {
        for (let cc = m.dc1; cc <= m.dc2; cc++) {
          if (rr !== m.dr1 || cc !== m.dc1) skip.add(`${rr},${cc}`);
        }
      }
    });

    // 建立内嵌单元格控件查找表（用于导出 HTML 时转成高清 <img>）
    const cellWidgetMap = new Map();
    (this.sheet.charts || []).forEach((ch, idx) => {
      if ((!ch.layoutMode || ch.layoutMode === "inline") && ch.cellRow != null && ch.cellCol != null) {
        cellWidgetMap.set(`${ch.cellRow},${ch.cellCol}`, { ch, idx });
      }
    });

    const msoFmtMap = {
      int: "#\\,\\#\\#0",
      number0: "#\\,\\#\\#0",
      number1: "#\\,\\#\\#0\\.0",
      number2: "#\\,\\#\\#0\\.00",
      number3: "#\\,\\#\\#0\\.000",
      number4: "#\\,\\#\\#0\\.0000",
      currency: "¥#\\,\\#\\#0\\.00",
      percent: '0\\.00"%"',
      percent_ratio: "0\\.00%",
      date: "yyyy\\-mm\\-dd",
    };

    const hiddenRowSet = new Set((this.sheet.hiddenRows || []).map(Number));
    const hiddenColSet = new Set((this.sheet.hiddenCols || []).map(Number));
    const tsvRows = [];
    const htmlRows = [];
    for (let r = r1; r <= r2; r++) {
      if (hiddenRowSet.has(r)) continue;
      const dr = r - r1;
      const tsvCols = [];
      let tds = "";
      for (let c = c1; c <= c2; c++) {
        if (hiddenColSet.has(c)) continue;
        const dc = c - c1;
        const cell = this.getCell(r, c);
        const val = String(cell.value ?? "");
        // RFC-4180 TSV：含换行/制表符/双引号时用双引号包裹，粘贴到 Excel 保留格内换行
        if (/[\t\r\n"]/.test(val)) {
          tsvCols.push(`"${val.replaceAll('"', '""')}"`);
        } else {
          tsvCols.push(val);
        }
        if (skip.has(`${dr},${dc}`)) continue;
        const st = cell.style || {};
        const sp = spanMap.get(`${dr},${dc}`);
        const spAttr = sp ? `${sp.rs > 1 ? ` rowspan="${sp.rs}"` : ""}${sp.cs > 1 ? ` colspan="${sp.cs}"` : ""}` : "";
        const bCol = st.borderColor || "#CBD5E1";
        const bDark = st.borderColor || "#334155";
        const sideCss = (v) =>
          v === "double" ? `3px double ${bDark}` :
          v === "thick" ? `2px solid ${bDark}` :
          v === "dashed" ? `1px dashed ${bCol}` :
          v ? `1px solid ${bCol}` : "";
        const hasAnyBdr = st.border || st.borderTop || st.borderBottom || st.borderLeft || st.borderRight;
        const css = [
          "padding:4px 6px",
          st.border ? `border:1px solid ${bCol}` : (!hasAnyBdr ? "border:none" : ""),
          st.borderTop ? `border-top:${sideCss(st.borderTop)}` : "",
          st.borderBottom ? `border-bottom:${sideCss(st.borderBottom)}` : "",
          st.borderLeft ? `border-left:${sideCss(st.borderLeft)}` : "",
          st.borderRight ? `border-right:${sideCss(st.borderRight)}` : "",
          st.bg ? `background-color:${st.bg}` : "",
          st.color ? `color:${st.color}` : "",
          st.bold ? "font-weight:700" : "",
          st.italic ? "font-style:italic" : "",
          st.underline || st.strike ? `text-decoration:${[st.underline ? "underline" : "", st.strike ? "line-through" : ""].filter(Boolean).join(" ")}` : "",
          st.fontSize ? `font-size:${st.fontSize}px` : "",
          st.fontFamily ? `font-family:${st.fontFamily}` : "",
          st.align ? `text-align:${st.align}` : "",
          st.valign ? `vertical-align:${st.valign}` : "",
          st.wrap ? "white-space:pre-wrap" : "white-space:nowrap",
        ].filter(Boolean);

        if (st.format && msoFmtMap[st.format]) {
          css.push(`mso-number-format:"${msoFmtMap[st.format]}"`);
        } else if (/^0\d+$/.test(val)) {
          // 保护前导零编码（如工号/编号 00123），防止 Excel 吞零
          css.push('mso-number-format:"\\@"');
        }

        let innerHtml = escH(val).replace(/\r?\n/g, "<br>");
        const cw = cellWidgetMap.get(`${r},${c}`);
        if (cw) {
          if (cw.ch.type === "image" && cw.ch.style?.url) {
            innerHtml = `<img src="${escH(cw.ch.style.url)}" style="max-width:100%;max-height:180px;" />`;
          } else {
            try {
              const cvs = document.querySelector(`#rptGridViewport [data-cw-idx="${cw.idx}"] canvas`);
              if (cvs) innerHtml = `<img src="${cvs.toDataURL("image/png")}" alt="${escH(cw.ch.title || "chart")}" />`;
            } catch { /* ignore */ }
          }
        }
        const fmlaAttr = val.startsWith("=") ? ` x:fmla="${escH(val)}" data-formula="${escH(val)}"` : "";
        tds += `<td${spAttr}${fmlaAttr} style="${css.join(";")}">${innerHtml}</td>`;
      }
      tsvRows.push(tsvCols.join("\t"));
      htmlRows.push(`<tr>${tds}</tr>`);
    }
    return {
      html: `<table style="border-collapse:collapse;"><tbody>${htmlRows.join("")}</tbody></table>`,
      tsv: tsvRows.join("\n"),
    };
  }

  /** 表单悬浮/沉底对象智能对齐吸附（对齐网格起止/表头线、其他对象边线与中线；按住 Alt 临时取消吸附） */
  _snapReportOverlayPos(stage, selfIdx, rawX, rawY, w, h, disableSnap = false) {
    if (disableSnap || !this.sheet) return { x: rawX, y: rawY, guides: [] };
    const THRESH = 6;
    const xTargets = [
      { v: 40, kind: "grid" }, // 行标题右侧（A 列左沿）
    ];
    const yTargets = [
      { v: 26, kind: "grid" }, // 列标题下沿（第 1 行顶沿）
    ];
    const tbl = stage?.querySelector("table.excel-grid");
    if (tbl) {
      const tw = tbl.offsetWidth || 0;
      if (tw > 80) xTargets.push({ v: Math.round(40 + (tw - 40) / 2), kind: "grid" });
    }
    // 采集其他悬浮/沉底对象边线与中心线
    const charts = Array.isArray(this.sheet.charts) ? this.sheet.charts : [];
    charts.forEach((other, oi) => {
      if (oi === selfIdx || !other || !other.layoutMode || other.layoutMode === "inline") return;
      const ox = Number(other.x ?? 60), oy = Number(other.y ?? 48);
      const ow = Number(other.w || 360), oh = Number(other.height || 200);
      xTargets.push({ v: ox, kind: "obj" }, { v: ox + ow, kind: "obj" }, { v: Math.round(ox + ow / 2), kind: "obj" });
      yTargets.push({ v: oy, kind: "obj" }, { v: oy + oh, kind: "obj" }, { v: Math.round(oy + oh / 2), kind: "obj" });
    });

    const xProbes = [
      { off: 0, val: rawX },
      { off: Math.round(w / 2), val: rawX + Math.round(w / 2) },
      { off: w, val: rawX + w },
    ];
    const yProbes = [
      { off: 0, val: rawY },
      { off: Math.round(h / 2), val: rawY + Math.round(h / 2) },
      { off: h, val: rawY + h },
    ];

    let bestX = null;
    for (const p of xProbes) {
      for (const t of xTargets) {
        const d = Math.abs(p.val - t.v);
        if (d <= THRESH && (!bestX || d < bestX.d || (d === bestX.d && t.kind === "obj" && bestX.kind !== "obj"))) {
          bestX = { d, nx: Math.max(0, t.v - p.off), line: t.v, kind: t.kind };
        }
      }
    }
    let bestY = null;
    for (const p of yProbes) {
      for (const t of yTargets) {
        const d = Math.abs(p.val - t.v);
        if (d <= THRESH && (!bestY || d < bestY.d || (d === bestY.d && t.kind === "obj" && bestY.kind !== "obj"))) {
          bestY = { d, ny: Math.max(0, t.v - p.off), line: t.v, kind: t.kind };
        }
      }
    }
    const guides = [];
    if (bestX) guides.push({ axis: "v", pos: bestX.line, kind: bestX.kind });
    if (bestY) guides.push({ axis: "h", pos: bestY.line, kind: bestY.kind });
    return {
      x: bestX ? bestX.nx : rawX,
      y: bestY ? bestY.ny : rawY,
      guides,
    };
  }

  /** 在表单画布上绘制智能吸附参考线 */
  _renderRptSnapGuides(stage, guides) {
    if (!stage) return;
    let layer = stage.querySelector(".rpt-snap-guides-layer");
    if (!guides || !guides.length) {
      if (layer) layer.innerHTML = "";
      return;
    }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "rpt-snap-guides-layer";
      stage.appendChild(layer);
    }
    layer.innerHTML = guides.map((g) => {
      const cls = `rpt-snap-line ${g.axis === "v" ? "v" : "h"}${g.kind === "grid" ? " is-grid" : ""}`;
      const style = g.axis === "v" ? `left:${g.pos}px;` : `top:${g.pos}px;`;
      return `<div class="${cls}" style="${style}"></div>`;
    }).join("");
  }

  /** 清除表单画布智能吸附参考线 */
  _clearRptSnapGuides(stage) {
    const layer = stage?.querySelector(".rpt-snap-guides-layer");
    if (layer) layer.innerHTML = "";
  }

  /** 获取当前单选的悬浮/沉底图表、图片、文本框、印章等对象（全选整表态时返回 null 以走全表复制粘贴） */
  _getSelectedReportWidget() {
    if (!this.sheet || !Array.isArray(this.sheet.charts) || this._allSheetSelected) return null;
    const vp = document.getElementById("rptGridViewport");
    const selCards = vp ? [...vp.querySelectorAll(".widget-overlay-card.selected[data-rw-idx], .float-back-handle.selected[data-rw-idx]")] : [];
    if (selCards.length !== 1) return null;
    const idx = Number(selCards[0].dataset.rwIdx);
    if (idx < 0 || idx >= this.sheet.charts.length) return null;
    return { ch: this.sheet.charts[idx], idx };
  }

  /** 将单个表单对象（悬浮/沉底或内嵌）粘贴到当前表单（同模板自动偏移防重叠，跨模板直接还原并选中） */
  _pasteReportWidgetObject(chartObj) {
    if (!this.sheet || !chartObj) return false;
    this.snapshot();
    this.sheet.charts = this.sheet.charts || [];
    const copy = JSON.parse(JSON.stringify(chartObj));
    delete copy._relR;
    delete copy._relC;
    copy.id = `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

    const isInline = !copy.layoutMode || copy.layoutMode === "inline";
    if (isInline) {
      const { r1, c1 } = this.normSel;
      const master = this._resolveMasterCell(r1, c1);
      copy.cellRow = master.r;
      copy.cellCol = master.c;
      delete copy.x;
      delete copy.y;
      this._removeInlineWidgetsAtCell(master.r, master.c);
      this.sheet.rowHeights = this.sheet.rowHeights || {};
      if (Number(this.sheet.rowHeights[String(master.r)] || 26) < 120) {
        this.sheet.rowHeights[String(master.r)] = Math.min(260, Math.max(140, Number(copy.height || 160)));
      }
    } else {
      let nx = Number(copy.x ?? 60);
      let ny = Number(copy.y ?? 48);
      // 若同模板已有坐标重叠的同类悬浮对象，自动阶梯偏移 (+24, +24) 方便连续 Ctrl+V
      while (this.sheet.charts.some((c) => c.layoutMode && c.layoutMode !== "inline" && Math.abs(Number(c.x ?? 0) - nx) < 12 && Math.abs(Number(c.y ?? 0) - ny) < 12)) {
        nx += 24;
        ny += 24;
      }
      copy.x = nx;
      copy.y = ny;
      delete copy.cellRow;
      delete copy.cellCol;
      this._pendingSelectWidgetId = copy.id;
    }

    this.sheet.charts.push(copy);
    this.renderGrid();
    this.renderLiveWidgetsPreview();
    this.renderInspector();
    showToast(`已粘贴对象「${copy.title || copy.type}」`, "ok");
    return true;
  }

  /** 全量复制/剪切选区或选中对象：悬浮/内嵌控件、单元格值、公式、样式、扩展属性、合并单元格 + 跨模板共享与系统剪贴板 */
  async copySelection(isCut = false, nativeEvent = null) {
    if (!this.sheet) return;

    // 0. 优先检测当前显式选中的表单悬浮/沉底对象（图表/图片/文本框/印章/形状等）
    const wHit = this._getSelectedReportWidget();
    if (wHit) {
      const chCopy = JSON.parse(JSON.stringify(wHit.ch));
      const title = chCopy.title || chCopy.type || "对象";
      const plainText = `[表单对象: ${title}]`;
      const clipObj = {
        kind: "widget",
        chart: chCopy,
        title,
        plainText,
        sheetName: this.sheet.name || "",
      };
      this.clipboard = clipObj;
      const marker = encodeThClip(TH_CLIP_RPT_TAG, clipObj);
      const fullHtml = wrapCfHtml(`${marker}<span>${plainText.replace(/</g, "&lt;")}</span>`);

      if (nativeEvent && nativeEvent.clipboardData) {
        nativeEvent.preventDefault();
        nativeEvent.clipboardData.setData("text/html", fullHtml);
        nativeEvent.clipboardData.setData("text/plain", plainText);
      } else {
        await safeWriteClipboardRich(fullHtml, plainText);
      }

      if (isCut) {
        this.snapshot();
        this.sheet.charts.splice(wHit.idx, 1);
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      }
      showToast(`${t(isCut ? "ctx.cut" : "ctx.copy")}对象「${title}」（支持跨模板粘贴）`, "ok");
      return;
    }

    const { r1, c1, r2, c2 } = this.normSel;
    const rows = r2 - r1 + 1;
    const cols = c2 - c1 + 1;
    const isFullSheet = r1 === 0 && c1 === 0 && r2 >= (this.sheet.rows || 14) - 1 && c2 >= (this.sheet.cols || 10) - 1;

    const matrix = [];
    for (let r = r1; r <= r2; r++) {
      const rowArr = [];
      for (let c = c1; c <= c2; c++) {
        rowArr.push(JSON.parse(JSON.stringify(this.getCell(r, c))));
      }
      matrix.push(rowArr);
    }

    // 收集选区内的合并单元格（相对坐标）
    const relMerges = (this.sheet.merges || [])
      .filter((m) => m.r1 >= r1 && m.r2 <= r2 && m.c1 >= c1 && m.c2 <= c2)
      .map((m) => ({ dr1: m.r1 - r1, dc1: m.c1 - c1, dr2: m.r2 - r1, dc2: m.c2 - c1 }));

    // 收集选区内的内嵌单元格控件（或全选时包含全部浮动图表/图片控件）
    const charts = [];
    (this.sheet.charts || []).forEach((ch) => {
      const isInline = !ch.layoutMode || ch.layoutMode === "inline";
      if (isInline && ch.cellRow != null && ch.cellCol != null) {
        const cr = Number(ch.cellRow);
        const cc = Number(ch.cellCol);
        if (cr >= r1 && cr <= r2 && cc >= c1 && cc <= c2) {
          charts.push({ ...JSON.parse(JSON.stringify(ch)), _relR: cr - r1, _relC: cc - c1 });
        }
      } else if (isFullSheet) {
        charts.push({ ...JSON.parse(JSON.stringify(ch)), _relR: null, _relC: null });
      }
    });

    const totalR = this.sheet.rows || 14;
    const totalC = this.sheet.cols || 10;
    const isWholeRow = c1 === 0 && c2 >= totalC - 1;
    const isWholeCol = r1 === 0 && r2 >= totalR - 1;
    // 无论是否整行/整列选择，均保留选区内的真实行高、列宽、条件格式与分组小计定义，供跨文档粘贴原样还原风格
    const copyRowHeights = {};
    for (let r = r1; r <= r2; r++) {
      if (this.sheet.rowHeights?.[String(r)]) copyRowHeights[String(r - r1)] = this.sheet.rowHeights[String(r)];
    }
    const copyColWidths = {};
    for (let c = c1; c <= c2; c++) {
      if (this.sheet.colWidths?.[String(c)]) copyColWidths[String(c - c1)] = this.sheet.colWidths[String(c)];
    }
    const copyCondFormats = [];
    (this.sheet.conditionalFormats || []).forEach((cf) => {
      let sR1 = cf.r1;
      let sC1 = cf.c1;
      let sR2 = cf.r2;
      let sC2 = cf.c2;
      if (cf.range && typeof cf.range === "string") {
        const parts = cf.range.split(":");
        const p1 = fromA1(parts[0]?.trim());
        const p2 = fromA1((parts[1] || parts[0])?.trim());
        if (p1 && p2) {
          sR1 = Math.min(p1.r, p2.r);
          sR2 = Math.max(p1.r, p2.r);
          sC1 = Math.min(p1.c, p2.c);
          sC2 = Math.max(p1.c, p2.c);
        }
      }
      if (sR1 == null || sC1 == null || sR2 == null || sC2 == null) return;
      const cr1 = Math.max(r1, Number(sR1));
      const cr2 = Math.min(r2, Number(sR2));
      const cc1 = Math.max(c1, Number(sC1));
      const cc2 = Math.min(c2, Number(sC2));
      if (cr1 <= cr2 && cc1 <= cc2) {
        const nr1 = cr1 - r1, nr2 = cr2 - r1, nc1 = cc1 - c1, nc2 = cc2 - c1;
        copyCondFormats.push({
          ...JSON.parse(JSON.stringify(cf)),
          r1: nr1, r2: nr2, c1: nc1, c2: nc2,
          range: `${colToLetters(nc1)}${nr1 + 1}:${colToLetters(nc2)}${nr2 + 1}`,
        });
      }
    });
    let copyGroupSubtotal = undefined;
    if (this.sheet.groupSubtotal?.enabled) {
      const gs = JSON.parse(JSON.stringify(this.sheet.groupSubtotal));
      if (gs.labelCol != null) gs.labelCol = Math.max(0, Number(gs.labelCol) - c1);
      if (gs.aggregations && typeof gs.aggregations === "object") {
        const remapped = {};
        Object.entries(gs.aggregations).forEach(([k, v]) => {
          const nc = Number(k) - c1;
          if (nc >= 0 && nc < cols) remapped[String(nc)] = v;
        });
        gs.aggregations = remapped;
      }
      copyGroupSubtotal = gs;
    }
    const copyDsCodes = new Set();
    matrix.forEach((rowArr) => (rowArr || []).forEach((cell) => {
      const m = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\./.exec(String(cell?.value ?? ""));
      if (m) copyDsCodes.add(m[1]);
    }));

    const clipObj = {
      rows,
      cols,
      srcR1: r1,
      srcC1: c1,
      isWholeRow,
      isWholeCol,
      rowHeights: Object.keys(copyRowHeights).length ? copyRowHeights : undefined,
      colWidths: Object.keys(copyColWidths).length ? copyColWidths : undefined,
      condFormats: copyCondFormats.length ? copyCondFormats : undefined,
      groupSubtotal: copyGroupSubtotal,
      pageSubtotal: Boolean(this.sheet.pageSubtotal),
      datasetCodes: [...copyDsCodes],
      sheetName: this.sheet.name || "",
      matrix,
      merges: relMerges,
      charts,
      cutBounds: isCut ? { r1, c1, r2, c2, isFullSheet, sheetIdx: this.activeSheetIdx } : null,
    };
    this.clipboard = clipObj;

    const ser = this._serializeSelectionToHtmlAndTsv(r1, c1, r2, c2, relMerges);
    clipObj.plainText = ser.tsv;
    const marker = encodeThClip(TH_CLIP_RPT_TAG, clipObj);
    const fullHtml = wrapCfHtml(`${marker}${ser.html}`);

    if (nativeEvent && nativeEvent.clipboardData) {
      nativeEvent.preventDefault();
      nativeEvent.clipboardData.setData("text/html", fullHtml);
      nativeEvent.clipboardData.setData("text/plain", ser.tsv);
    } else {
      await safeWriteClipboardRich(fullHtml, ser.tsv);
    }

    const extraTag = (relMerges.length ? ` · ${relMerges.length}合并` : "") + (charts.length ? ` · ${charts.length}控件` : "");
    showToast(`${t(isCut ? "ctx.cut" : "ctx.copy")} (${toA1(r1, c1)}:${toA1(r2, c2)}${extraTag})`, "info");
  }

  /** 将结构化报表区域数据落地到目标选中左上角（完整还原公式相对偏移、样式、合并单元格、整行高/整列宽与图表图片控件） */
  _applyStructuredRangePaste(clip, mode = "all") {
    if (!this.sheet || !clip || !Array.isArray(clip.matrix)) return;
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    let { r1, c1, r2: selR2, c2: selC2 } = this.normSel;
    if (clip.isWholeRow && !clip.isWholeCol) c1 = 0;
    if (clip.isWholeCol && !clip.isWholeRow) r1 = 0;

    // 若为剪切，精准清除源工作表（支持跨 Sheet 剪切）源区域单元格、源合并与源内嵌控件
    if (clip.cutBounds) {
      const cb = clip.cutBounds;
      const srcSheet = (cb.sheetIdx != null ? (this.report?.config?.sheets || [])[cb.sheetIdx] : null) || this.sheet;
      if (srcSheet) {
        srcSheet.cells = srcSheet.cells || {};
        for (let r = cb.r1; r <= cb.r2; r++) {
          for (let c = cb.c1; c <= cb.c2; c++) {
            delete srcSheet.cells[`${r},${c}`];
          }
        }
        srcSheet.merges = (srcSheet.merges || []).filter((m) => !(m.r1 >= cb.r1 && m.r2 <= cb.r2 && m.c1 >= cb.c1 && m.c2 <= cb.c2));
        if (Array.isArray(srcSheet.charts)) {
          srcSheet.charts = srcSheet.charts.filter((ch) => {
            const isInline = !ch.layoutMode || ch.layoutMode === "inline";
            if (isInline && ch.cellRow != null && ch.cellCol != null) {
              return !(ch.cellRow >= cb.r1 && ch.cellRow <= cb.r2 && ch.cellCol >= cb.c1 && ch.cellCol <= cb.c2);
            }
            return !cb.isFullSheet;
          });
        }
      }
      clip.cutBounds = null;
    }

    // Excel 规则：当源为 1x1 单元格且用户框选了多格时，自动平铺填充整个选中区
    const tileRows = clip.rows === 1 && selR2 > r1 ? selR2 - r1 + 1 : clip.rows;
    const tileCols = clip.cols === 1 && selC2 > c1 ? selC2 - c1 + 1 : clip.cols;
    const tr2 = r1 + tileRows - 1;
    const tc2 = c1 + tileCols - 1;
    if (tr2 >= (this.sheet.rows || 14)) this.sheet.rows = tr2 + 1;
    if (tc2 >= (this.sheet.cols || 10)) this.sheet.cols = tc2 + 1;

    const isOpMode = ["op_add", "op_sub", "op_mul", "op_div"].includes(mode);
    const skipBlank = mode === "skip_blank";
    let divZeroSkipped = 0;

    for (let dr = 0; dr < tileRows; dr++) {
      for (let dc = 0; dc < tileCols; dc++) {
        const tr = r1 + dr;
        const tc = c1 + dc;
        const srcR = dr % clip.rows;
        const srcC = dc % clip.cols;
        const src = JSON.parse(JSON.stringify((clip.matrix[srcR] || [])[srcC] || { value: "", style: {} }));
        const effDRow = clip.srcR1 != null ? (tr - (clip.srcR1 + srcR)) : 0;
        const effDCol = clip.srcC1 != null ? (tc - (clip.srcC1 + srcC)) : 0;
        if (mode === "value" && typeof src.value === "string" && src.value.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(src.value)) {
          const evalVal = this._evalDesignStaticFormula(src.value);
          if (evalVal !== null && evalVal !== undefined) src.value = evalVal;
        } else if (mode !== "style" && mode !== "value" && typeof src.value === "string" && src.value.startsWith("=")) {
          src.value = this._shiftFormulaRefs(src.value, effDRow, effDCol);
        }
        if (skipBlank && (src.value === "" || src.value === null || src.value === undefined)) {
          continue;
        }
        const dst = this.sheet.cells[`${tr},${tc}`] || { value: "", style: {} };
        if (isOpMode) {
          const toNum = (v) => {
            if (typeof v === "number") return Number.isFinite(v) ? v : null;
            let raw = v;
            if (typeof raw === "string" && raw.startsWith("=")) raw = this._evalDesignStaticFormula(raw);
            if (raw === "" || raw === null || raw === undefined) return 0;
            const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
            return Number.isFinite(n) ? n : null;
          };
          const sRaw = src.value;
          if (sRaw === "" || sRaw === null || sRaw === undefined) continue;
          const sn = toNum(sRaw);
          const dn = toNum(dst.value);
          if (sn === null || dn === null) continue;
          let res = dn;
          if (mode === "op_add") res = dn + sn;
          else if (mode === "op_sub") res = dn - sn;
          else if (mode === "op_mul") res = dn * sn;
          else if (mode === "op_div") {
            if (sn === 0) { divZeroSkipped++; continue; }
            res = dn / sn;
          }
          dst.value = Number(res.toFixed(6));
          this.sheet.cells[`${tr},${tc}`] = dst;
        } else if (mode === "value" || skipBlank) {
          dst.value = src.value;
          this.sheet.cells[`${tr},${tc}`] = dst;
        } else if (mode === "style") {
          dst.style = src.style || {};
          this.sheet.cells[`${tr},${tc}`] = dst;
        } else {
          this.sheet.cells[`${tr},${tc}`] = src;
        }
      }
    }
    if (divZeroSkipped > 0) showToast(`已跳过 ${divZeroSkipped} 个除数为 0 的单元格`, "info");
    // 同步恢复外部表格带来的列宽/行高
    if (mode === "all" && clip.colWidths) {
      this.sheet.colWidths = this.sheet.colWidths || {};
      Object.entries(clip.colWidths).forEach(([k, w]) => {
        this.sheet.colWidths[String(c1 + Number(k))] = w;
      });
    }
    if (mode === "all" && clip.rowHeights) {
      this.sheet.rowHeights = this.sheet.rowHeights || {};
      Object.entries(clip.rowHeights).forEach(([k, h]) => {
        this.sheet.rowHeights[String(r1 + Number(k))] = h;
      });
    }

    // 粘贴合并单元格（仅全部粘贴或样式粘贴时）
    if ((mode === "all" || mode === "style") && Array.isArray(clip.merges) && clip.merges.length) {
      this.sheet.merges = (this.sheet.merges || []).filter((m) => m.r2 < r1 || m.r1 > tr2 || m.c2 < c1 || m.c1 > tc2);
      clip.merges.forEach((m) => {
        this.sheet.merges.push({ r1: r1 + m.dr1, c1: c1 + m.dc1, r2: r1 + m.dr2, c2: c1 + m.dc2 });
      });
    }

    // 粘贴结构化条件格式（将剪贴板相对偏移重映射到目标粘贴区间）
    if ((mode === "all" || mode === "style") && Array.isArray(clip.condFormats) && clip.condFormats.length) {
      this.sheet.conditionalFormats = this.sheet.conditionalFormats || [];
      clip.condFormats.forEach((cf) => {
        const copyCf = JSON.parse(JSON.stringify(cf));
        const nr1 = r1 + Number(cf.dr1 ?? 0);
        const nc1 = c1 + Number(cf.dc1 ?? 0);
        const nr2 = r1 + Number(cf.dr2 ?? cf.dr1 ?? 0);
        const nc2 = c1 + Number(cf.dc2 ?? cf.dc1 ?? 0);
        delete copyCf.dr1; delete copyCf.dc1; delete copyCf.dr2; delete copyCf.dc2;
        copyCf.r1 = nr1; copyCf.c1 = nc1; copyCf.r2 = nr2; copyCf.c2 = nc2;
        copyCf.range = `${colToLetters(nc1)}${nr1 + 1}:${colToLetters(nc2)}${nr2 + 1}`;
        this.sheet.conditionalFormats.push(copyCf);
      });
    }

    // 粘贴内嵌/浮动图表与图片控件
    if (mode === "all" && Array.isArray(clip.charts) && clip.charts.length) {
      this.sheet.charts = this.sheet.charts || [];
      clip.charts.forEach((ch, idx) => {
        const copy = JSON.parse(JSON.stringify(ch));
        delete copy._relR;
        delete copy._relC;
        copy.id = `ch_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 4)}`;
        if (ch._relR != null && ch._relC != null) {
          copy.cellRow = r1 + ch._relR;
          copy.cellCol = c1 + ch._relC;
          if (!copy.layoutMode || copy.layoutMode === "inline") {
            const m = this._resolveMasterCell(copy.cellRow, copy.cellCol);
            copy.cellRow = m.r;
            copy.cellCol = m.c;
            this._removeInlineWidgetsAtCell(m.r, m.c);
          }
        } else {
          copy.x = Number(copy.x ?? 60) + 16;
          copy.y = Number(copy.y ?? 48) + 16;
        }
        this.sheet.charts.push(copy);
      });
    }

    this.sel = { r1, c1, r2: tr2, c2: tc2 };
    this.renderAll();
  }

  /** 全能系统富剪贴板粘贴（防 WPS 快照图劫持 + 内部结构化报表块 + 跨文档粘贴 + 截图图片 + WPS/Excel 类样式与公式表格 + TSV） */
  _handleReportRichPaste(clipboardData, mode = "all") {
    if (!clipboardData || !this.sheet) return;
    const { r1, c1 } = this.normSel;

    const htmlStr = clipboardData.getData("text/html") || "";
    const plainStr = clipboardData.getData("text/plain") || "";
    const imgItem = [...(clipboardData.items || [])].find((it) => it.kind === "file" && /^image\//i.test(it.type));
    const imgFile = imgItem?.getAsFile() || [...(clipboardData.files || [])].find((f) => /^image\//i.test(f.type));

    // 1. 仅当纯截图/纯图片或 WPS 单图复制时才按图片粘贴（彻底避免 WPS 表格/Excel 复制附带的快照图劫持可编辑表格！）
    if (shouldPreferImageFilePaste(imgFile, htmlStr, plainStr)) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return;
        this.snapshot();
        this.sheet.charts = this.sheet.charts || [];
        const master = this._resolveMasterCell(r1, c1);
        this._removeInlineWidgetsAtCell(master.r, master.c);
        this.sheet.charts.push({
          id: `img_${Date.now().toString(36)}`,
          type: "image",
          title: imgFile.name || "粘贴图片",
          layoutMode: "inline",
          cellRow: master.r,
          cellCol: master.c,
          datasetCode: "",
          style: { url: dataUrl },
          w: 240,
          height: 150,
        });
        this.sheet.rowHeights = this.sheet.rowHeights || {};
        if (Number(this.sheet.rowHeights[String(master.r)] || 26) < 120) this.sheet.rowHeights[String(master.r)] = 150;
        this.renderAll();
        showToast("已将图片嵌入当前单元格", "ok");
      };
      reader.readAsDataURL(imgFile);
      return;
    }

    // 2. Report 表单结构化数据（同模板/跨模板/跨标签页 100% 还原悬浮/内嵌对象、单元格、格式、公式与合并）
    const crossMem = readCrossTemplateClip();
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
      this._pasteReportWidgetObject(rptClip.chart);
      return;
    }
    if (rptClip && Array.isArray(rptClip.matrix)) {
      // 若和当前内存 clipboard 为同一次剪切，沿用 cutBounds 完成剪切清除
      if (this.clipboard?.cutBounds && this.clipboard.srcR1 === rptClip.srcR1 && this.clipboard.srcC1 === rptClip.srcC1) {
        rptClip.cutBounds = this.clipboard.cutBounds;
      }
      this._applyStructuredRangePaste(rptClip, mode);
      return;
    }

    // 2.5 Report 大屏公用组件结构化数据（跨模板从大屏设计器粘贴 1 个或多个公用组件到表单！）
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
      this.snapshot();
      this.sheet.charts = this.sheet.charts || [];
      let lastId = null;
      biClip.widgets.forEach((bw, idx) => {
        const ch = toReportWidgetFromBi(bw, {
          layoutMode: "float_front",
          x: 60 + idx * 28,
          y: 48 + idx * 28,
        });
        if (!ch) return;
        while (this.sheet.charts.some((c) => c.layoutMode && c.layoutMode !== "inline" && Math.abs(Number(c.x ?? 0) - ch.x) < 12 && Math.abs(Number(c.y ?? 0) - ch.y) < 12)) {
          ch.x += 24;
          ch.y += 24;
        }
        this.sheet.charts.push(ch);
        lastId = ch.id;
      });
      if (lastId) this._pendingSelectWidgetId = lastId;
      this.renderGrid();
      this.renderLiveWidgetsPreview();
      this.renderInspector();
      showToast(`已跨模板粘贴 ${biClip.widgets.length} 个公用组件`, "ok");
      return;
    }

    // 3. Report 文档结构化数据（跨模板从文档设计器粘贴表格、图片、图表、文本框、形状或带格式段落进表单！）
    let docClip = decodeThClipFromHtml(htmlStr, TH_CLIP_DOC_TAG);
    if (!docClip && crossMem && crossMem.tag === TH_CLIP_DOC_TAG && crossMem.payload) {
      const clipTxt = String(plainStr || "").trim();
      const memTxt = String(crossMem.payload.text || "").trim();
      const hasObjBlocks = Array.isArray(crossMem.payload.blocks) && crossMem.payload.blocks.some((b) => ["table", "chart", "textbox", "shape", "report"].includes(b.type));
      if (!htmlStr || !/<(table|img|p|div|h[1-6]|li)\b/i.test(htmlStr)) {
        if (!clipTxt || clipTxt === memTxt || (hasObjBlocks && Date.now() - Number(crossMem.ts || 0) < 30_000)) {
          docClip = crossMem.payload;
        }
      }
    }
    if (docClip && Array.isArray(docClip.blocks) && docClip.blocks.length) {
      this.snapshot();
      this.sheet.cells = this.sheet.cells || {};
      let curR = r1;
      let maxC = c1;
      docClip.blocks.forEach((b) => {
        if (b.type === "table" && b.staticGrid && b.staticGrid.cells) {
          const g = b.staticGrid;
          if (curR + g.rows > (this.sheet.rows || 14)) this.sheet.rows = curR + g.rows;
          if (c1 + g.cols > (this.sheet.cols || 10)) this.sheet.cols = c1 + g.cols;
          Object.entries(g.cells).forEach(([k, cv]) => {
            const [rr, cc] = k.split(",").map(Number);
            this.sheet.cells[`${curR + rr},${c1 + cc}`] = { value: cv.value ?? cv.display ?? "", style: cv.style ? JSON.parse(JSON.stringify(cv.style)) : { border: true } };
          });
          (g.merges || []).forEach((m) => {
            this.sheet.merges = this.sheet.merges || [];
            this.sheet.merges.push({ r1: curR + m.r1, c1: c1 + m.c1, r2: curR + m.r2, c2: c1 + m.c2 });
          });
          if (g.colWidths && typeof g.colWidths === "object") {
            this.sheet.colWidths = this.sheet.colWidths || {};
            Object.entries(g.colWidths).forEach(([ci, w]) => { this.sheet.colWidths[String(c1 + Number(ci))] = w; });
          }
          if (g.rowHeights && typeof g.rowHeights === "object") {
            this.sheet.rowHeights = this.sheet.rowHeights || {};
            Object.entries(g.rowHeights).forEach(([ri, h]) => { this.sheet.rowHeights[String(curR + Number(ri))] = h; });
          }
          maxC = Math.max(maxC, c1 + g.cols - 1);
          curR += g.rows;
        } else if (b.type === "table" && b.datasetCode) {
          const cols = Array.isArray(b.columns) && b.columns.length ? b.columns : ["col1"];
          if (curR + 2 > (this.sheet.rows || 14)) this.sheet.rows = curR + 2;
          if (c1 + cols.length > (this.sheet.cols || 10)) this.sheet.cols = c1 + cols.length;
          cols.forEach((col, ci) => {
            this.sheet.cells[`${curR},${c1 + ci}`] = { value: col, style: { bold: true, bg: "#EFF6FF", align: "center", border: true } };
            this.sheet.cells[`${curR + 1},${c1 + ci}`] = { value: `#{${b.datasetCode}.${col}}`, style: { border: true } };
          });
          maxC = Math.max(maxC, c1 + cols.length - 1);
          curR += 2;
        } else if (b.type === "chart") {
          this.sheet.charts = this.sheet.charts || [];
          const isFloat = b.layoutMode === "float_front" || b.layoutMode === "float_back";
          const newCh = toReportWidgetFromDoc(b, isFloat
            ? { layoutMode: b.layoutMode, x: Number(b.x ?? 60), y: Number(b.y ?? 48) }
            : { layoutMode: "inline", cellRow: curR, cellCol: c1 });
          if (newCh) {
            this.sheet.charts.push(newCh);
            if (isFloat) {
              this._pendingSelectWidgetId = newCh.id;
            } else {
              this.sheet.rowHeights = this.sheet.rowHeights || {};
              if (Number(this.sheet.rowHeights[String(curR)] || 26) < 120) this.sheet.rowHeights[String(curR)] = Number(newCh.height || 160);
              curR += 1;
            }
          }
        } else if (b.type === "textbox" || b.type === "shape") {
          this.sheet.charts = this.sheet.charts || [];
          const newCh = {
            id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 4)}`,
            type: b.type,
            title: b.type === "textbox" ? "文本框" : (b.shapeType || "形状"),
            layoutMode: b.layoutMode === "float_back" ? "float_back" : "float_front",
            x: Number(b.x ?? 60),
            y: Number(b.y ?? 48),
            w: Number(b.w || (b.type === "textbox" ? 260 : 180)),
            height: Number(b.height || (b.type === "textbox" ? 90 : 76)),
            datasetCode: "",
            style: {
              text: b.text || "",
              shapeType: b.shapeType || "rect",
              bg: b.bg || (b.type === "textbox" ? "#F8FAFC" : "#EFF6FF"),
              color: b.color || "#0F172A",
              borderColor: b.borderColor || "#2563EB",
              borderWidth: b.borderWidth ?? 1.5,
              borderStyle: b.borderStyle || "solid",
              fontSize: b.fontSize || 13,
            },
          };
          this.sheet.charts.push(newCh);
          this._pendingSelectWidgetId = newCh.id;
        } else if (b.text != null) {
          if (curR >= (this.sheet.rows || 14)) this.sheet.rows = curR + 1;
          const st = {};
          if (b.type === "heading" || b.bold) st.bold = true;
          if (b.italic) st.italic = true;
          if (b.underline) st.underline = true;
          if (b.strike) st.strike = true;
          if (b.color) st.color = b.color;
          if (b.bg) st.bg = b.bg;
          if (b.align) st.align = b.align;
          if (b.fontSize) st.fontSize = b.fontSize;
          if (b.fontFamily) st.fontFamily = b.fontFamily;
          this.sheet.cells[`${curR},${c1}`] = { value: b.text, style: st };
          curR += 1;
        }
      });
      this.sel = { r1, c1, r2: Math.max(r1, curR - 1), c2: maxC };
      this.renderAll();
      return;
    }

    // 4. 外部 HTML <table>（WPS 表格 / Excel / 网页：合并 <style> 类样式、还原 x:fmla 公式、文字/符号、底色、字色、粗斜下删、字号、对齐与合并单元格）
    if (htmlStr && /<table\b/i.test(htmlStr)) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlStr, "text/html");
      const classRules = extractCssClassRules(doc);
      const tbl = doc.querySelector("table");
      const grid = parseHtmlTableToGrid(tbl, classRules);
      if (grid) {
        const matrix = [];
        for (let rr = 0; rr < grid.rows; rr++) {
          const rowArr = [];
          for (let cc = 0; cc < grid.cols; cc++) {
            const cObj = grid.cells[`${rr},${cc}`] || { display: "", style: {} };
            const cellVal = cObj.formula || (cObj.numericVal != null ? cObj.numericVal : (cObj.value || cObj.display || ""));
            rowArr.push({ value: cellVal, style: cObj.style || {} });
          }
          matrix.push(rowArr);
        }
        const relMerges = (grid.merges || []).map((m) => ({ dr1: m.r1, dc1: m.c1, dr2: m.r2, dc2: m.c2 }));
        this._applyStructuredRangePaste(
          { rows: grid.rows, cols: grid.cols, matrix, merges: relMerges, charts: [], colWidths: grid.colWidths, rowHeights: grid.rowHeights },
          mode
        );
        return;
      }
    }

    // 4.5 外部 Word / WPS 多段富文本 HTML（不含 <table> 但含 <p>/<h1>~<h3>/<li>）：逐段保留字色/底色/粗斜/对齐落格
    if (htmlStr && /<(p|h[1-6]|li|div)\b/i.test(htmlStr) && !/<table\b/i.test(htmlStr)) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlStr, "text/html");
      const classRules = extractCssClassRules(doc);
      const nodes = [...doc.body.querySelectorAll("h1,h2,h3,h4,p,li")].filter((n) => (n.innerText || n.textContent || "").trim());
      if (nodes.length) {
        const matrix = nodes.map((el) => {
          const st = {};
          const rawSt = (el.getAttribute("style") || "").toLowerCase();
          const clsCss = {};
          (el.classList ? [...el.classList] : []).forEach((cl) => Object.assign(clsCss, classRules.get(`.${cl}`) || {}));
          rawSt.split(";").forEach((p) => {
            const i = p.indexOf(":");
            if (i > 0) clsCss[p.slice(0, i).trim()] = p.slice(i + 1).trim();
          });
          if (/^H[1-6]$/.test(el.tagName) || clsCss["font-weight"] === "bold" || Number(clsCss["font-weight"]) >= 600 || el.querySelector("b,strong")) st.bold = true;
          if (clsCss["font-style"] === "italic" || el.querySelector("i,em")) st.italic = true;
          if (clsCss["text-align"] && ["left", "center", "right"].includes(clsCss["text-align"])) st.align = clsCss["text-align"];
          const colM = /#[0-9a-f]{3,6}/i.exec(clsCss.color || "");
          if (colM) st.color = colM[0];
          const bgM = /#[0-9a-f]{3,6}/i.exec(clsCss["mso-highlight"] || clsCss["background-color"] || "");
          if (bgM && bgM[0].toLowerCase() !== "#ffffff") st.bg = bgM[0];
          const txt = (el.innerText || el.textContent || "").replace(/\r/g, "").trim();
          return [{ value: txt, style: st }];
        });
        this._applyStructuredRangePaste({ rows: matrix.length, cols: 1, matrix, merges: [], charts: [] }, mode);
        return;
      }
    }

    // 5. RFC-4180 TSV / 多行纯文本（完整保留引号内换行、公式与特殊符号）
    if (plainStr) {
      const splitRows = parseTsvWithQuotes(plainStr);
      if (splitRows.length) {
        const rows = splitRows.length;
        const cols = Math.max(1, ...splitRows.map((arr) => arr.length));
        const matrix = splitRows.map((arr) => {
          const rowArr = [];
          for (let cc = 0; cc < cols; cc++) {
            const v = arr[cc] ?? "";
            rowArr.push({ value: v, style: v.includes("\n") ? { wrap: true } : {} });
          }
          return rowArr;
        });
        this._applyStructuredRangePaste({ rows, cols, matrix, merges: [], charts: [] }, mode === "style" ? "style" : "value");
        return;
      }
    }

    // 6. 兜底：若系统剪贴板为空则回退内存/跨模板剪贴板
    if (this.clipboard?.kind === "widget" && this.clipboard.chart) {
      this._pasteReportWidgetObject(this.clipboard.chart);
      return;
    }
    if (this.clipboard) this._applyStructuredRangePaste(this.clipboard, mode);
  }

  /** 右键/Ribbon 按钮触发粘贴（优先读取系统剪贴板并统一防 WPS 快照图劫持，支持跨模板对象与外部仅粘贴值/样式） */
  async pasteSelection(mode = "all") {
    if (!this.sheet) return;
    const items = await safeReadClipboardItems();
    for (const item of items) {
      try {
        const imgType = item.types.find((tp) => /^image\//i.test(tp));
        const imgBlob = imgType ? await item.getType(imgType) : null;
        const htmlText = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
        const plainText = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
        if (imgBlob || htmlText || plainText) {
          this._handleReportRichPaste(
            {
              items: [],
              files: imgBlob ? [imgBlob] : [],
              getData: (tp) => (tp === "text/html" ? htmlText : tp === "text/plain" ? plainText : ""),
            },
            mode
          );
          return;
        }
      } catch {
        // 非 HTTPS 或浏览器权限限制时安全回退
      }
    }
    const mem = readCrossTemplateClip();
    if (mem && mem.tag === TH_CLIP_RPT_TAG && mem.payload) {
      if (mem.payload.kind === "widget" && mem.payload.chart) {
        this._pasteReportWidgetObject(mem.payload.chart);
        return;
      }
      if (Array.isArray(mem.payload.matrix)) {
        this._applyStructuredRangePaste(mem.payload, mode);
        return;
      }
    }
    if (mem && mem.tag === TH_CLIP_BI_TAG && mem.payload) {
      this._handleReportRichPaste({ items: [], files: [], getData: (tp) => (tp === "text/html" ? encodeThClip(TH_CLIP_BI_TAG, mem.payload) : "") }, mode);
      return;
    }
    if (mem && mem.tag === TH_CLIP_DOC_TAG && mem.payload) {
      this._handleReportRichPaste({ items: [], files: [], getData: (tp) => (tp === "text/html" ? encodeThClip(TH_CLIP_DOC_TAG, mem.payload) : "") }, mode);
      return;
    }
    if (this.clipboard?.kind === "widget" && this.clipboard.chart) {
      this._pasteReportWidgetObject(this.clipboard.chart);
      return;
    }
    if (this.clipboard) {
      this._applyStructuredRangePaste(this.clipboard, mode);
      return;
    }
    const txt = await safeReadClipboardText();
    if (txt) this._handleReportRichPaste({ items: [], files: [], getData: (tp) => (tp === "text/plain" ? txt : "") }, mode);
  }

  /** 判断单元格是否处于锁定保护状态（单格 locked 或整表 protected 且未标记 unlocked） */
  _isCellProtectedLocked(r, c) {
    if (!this.sheet) return false;
    const st = (this.sheet.cells || {})[`${r},${c}`]?.style || {};
    if (st.locked) return true;
    if (this.sheet.protected && !st.unlocked) return true;
    return false;
  }

  /**
   * Excel 式选区边框拖拽搬移或复制（isCopy=true 按 Ctrl 复制）：
   * 完整搬移/复制内容、样式、批注、有效性、合并单元格，并自动改写相对引用公式。
   */
  _moveOrCopySelectionTo(origin, targetR, targetC, isCopy = false) {
    if (!this.sheet) return;
    const dr = targetR - origin.r1;
    const dc = targetC - origin.c1;
    if (dr === 0 && dc === 0) return;
    const rows = this.sheet.rows || 14;
    const cols = this.sheet.cols || 10;
    const dstR1 = Math.max(0, origin.r1 + dr);
    const dstC1 = Math.max(0, origin.c1 + dc);
    const dstR2 = dstR1 + (origin.r2 - origin.r1);
    const dstC2 = dstC1 + (origin.c2 - origin.c1);
    const actDr = dstR1 - origin.r1;
    const actDc = dstC1 - origin.c1;
    if (actDr === 0 && actDc === 0) return;

    // 校验目标/源区保护锁
    for (let r = dstR1; r <= dstR2; r++) {
      for (let c = dstC1; c <= dstC2; c++) {
        if (this._isCellProtectedLocked(r, c)) {
          showToast("目标区域包含受保护/锁定单元格，无法覆盖", "info");
          return;
        }
      }
    }
    if (!isCopy) {
      for (let r = origin.r1; r <= origin.r2; r++) {
        for (let c = origin.c1; c <= origin.c2; c++) {
          if (this._isCellProtectedLocked(r, c)) {
            showToast("源区域包含受保护/锁定单元格，无法移动", "info");
            return;
          }
        }
      }
    }

    this.snapshot();
    if (dstR2 + 1 > rows) this.sheet.rows = Math.min(200, dstR2 + 1);
    if (dstC2 + 1 > cols) this.sheet.cols = Math.min(50, dstC2 + 1);
    this.sheet.cells = this.sheet.cells || {};

    const staged = [];
    for (let r = origin.r1; r <= origin.r2; r++) {
      for (let c = origin.c1; c <= origin.c2; c++) {
        const src = this.sheet.cells[`${r},${c}`];
        if (!src) continue;
        const clone = JSON.parse(JSON.stringify(src));
        // Excel 规则：复制时偏移相对公式，剪切移动时保留被移动格自身公式不偏移
        if (isCopy && typeof clone.value === "string" && clone.value.startsWith("=")) {
          clone.value = this._shiftFormulaRefs(clone.value, actDr, actDc);
        }
        staged.push({ r: r + actDr, c: c + actDc, cell: clone });
      }
    }
    if (!isCopy) {
      for (let r = origin.r1; r <= origin.r2; r++) {
        for (let c = origin.c1; c <= origin.c2; c++) {
          delete this.sheet.cells[`${r},${c}`];
        }
      }
    }
    for (let r = dstR1; r <= dstR2; r++) {
      for (let c = dstC1; c <= dstC2; c++) {
        delete this.sheet.cells[`${r},${c}`];
      }
    }
    for (const item of staged) {
      this.sheet.cells[`${item.r},${item.c}`] = item.cell;
    }

    // 同步搬移/复制完全落在源选区内的合并单元格，并清理与目标区冲突的旧合并
    const oldMerges = Array.isArray(this.sheet.merges) ? this.sheet.merges : [];
    const insideMerges = [];
    const keptMerges = [];
    for (const m of oldMerges) {
      const inSrc = m.r1 >= origin.r1 && m.r2 <= origin.r2 && m.c1 >= origin.c1 && m.c2 <= origin.c2;
      const hitDst = !(m.r2 < dstR1 || m.r1 > dstR2 || m.c2 < dstC1 || m.c1 > dstC2);
      if (inSrc) {
        insideMerges.push({ r1: m.r1 + actDr, c1: m.c1 + actDc, r2: m.r2 + actDr, c2: m.c2 + actDc });
        if (isCopy && !hitDst) keptMerges.push(m);
      } else if (!hitDst) {
        keptMerges.push(m);
      }
    }
    this.sheet.merges = [...keptMerges, ...insideMerges];

    this.sel = { r1: dstR1, c1: dstC1, r2: dstR2, c2: dstC2 };
    this.extraSelections = [];
    this.renderGrid();
    this.syncSelectionUI();
    this.renderInspector();
    showToast(isCopy ? `已复制选区至 ${toA1(dstR1, dstC1)}:${toA1(dstR2, dstC2)}` : `已移动选区至 ${toA1(dstR1, dstC1)}:${toA1(dstR2, dstC2)}`, "ok");
  }

  clearSelection(mode = "value", force = false) {
    if (!this.sheet || !this.sheet.cells) return;
    const boxes = this._allSelections();
    let totalCells = 0;
    for (const box of boxes) totalCells += (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
    if (!force && mode === "all" && (this._allSheetSelected || totalCells >= 20) && this.ctx?.confirmDanger) {
      const msg = this._allSheetSelected
        ? "确认清空整个工作表的全部内容、样式与合并单元格？（支持 Ctrl+Z 撤销）"
        : `确认清除所选 ${totalCells} 个单元格的全部内容与样式？（支持 Ctrl+Z 撤销）`;
      this.ctx.confirmDanger("清除全部", msg, () => this.clearSelection(mode, true));
      return;
    }
    this.snapshot();
    let skippedLocked = 0;
    for (const box of boxes) {
      for (let r = box.r1; r <= box.r2; r++) {
        for (let c = box.c1; c <= box.c2; c++) {
          if (this._isCellProtectedLocked(r, c)) {
            skippedLocked++;
            continue;
          }
          const key = `${r},${c}`;
          const cell = this.sheet.cells[key];
          if (!cell) continue;
          if (mode === "value") cell.value = "";
          else if (mode === "style") cell.style = {};
          else delete this.sheet.cells[key];
        }
      }
    }
    if (skippedLocked > 0) {
      showToast(`已跳过 ${skippedLocked} 个受保护/锁定单元格`, "info");
    }
    if (mode !== "style" && Array.isArray(this.sheet.charts)) {
      if (this._allSheetSelected) {
        this.sheet.charts = [];
        if (mode === "all") this.sheet.merges = [];
        this._allSheetSelected = false;
      } else {
        this.sheet.charts = this.sheet.charts.filter((ch) => {
          const isInline = !ch.layoutMode || ch.layoutMode === "inline";
          if (!isInline || ch.cellRow == null || ch.cellCol == null) return true;
          const cr = Number(ch.cellRow);
          const cc = Number(ch.cellCol);
          return !boxes.some((b) => cr >= b.r1 && cr <= b.r2 && cc >= b.c1 && cc <= b.c2);
        });
      }
    }
    this.renderAll();
  }

  /** 插删行列时同步重写本表及工作簿其他 Sheet 指向本表的公式坐标（遵循 Excel 标准，含 $ 绝对坐标与 #REF! 失效标记） */
  _rewriteAllFormulasOnRowColChange(isRow, pivot, delta, delTo = null) {
    if (!this.report?.config?.sheets || !this.sheet) return;
    const mapIdx = (idx) => {
      if (delTo !== null) {
        if (idx >= pivot && idx <= delTo) return null;
        return idx > delTo ? idx + delta : idx;
      }
      return idx >= pivot ? idx + delta : idx;
    };
    const shiftToken = (absC, colStr, absR, rowStr) => {
      const p = fromA1(`${colStr.toUpperCase()}${rowStr}`);
      if (!p) return `${absC}${colStr}${absR}${rowStr}`;
      if (isRow) {
        const nr = mapIdx(p.r);
        if (nr === null) return "#REF!";
        return `${absC}${colStr.toUpperCase()}${absR}${Math.max(1, nr + 1)}`;
      }
      const nc = mapIdx(p.c);
      if (nc === null) return "#REF!";
      return `${absC}${colToLetters(Math.max(0, nc))}${absR}${rowStr}`;
    };
    const shiftRangePair = (ac1, cs1, ar1, rs1, ac2, cs2, ar2, rs2) => {
      const p1 = fromA1(`${cs1.toUpperCase()}${rs1}`);
      const p2 = fromA1(`${cs2.toUpperCase()}${rs2}`);
      if (!p1 || !p2) return `${ac1}${cs1}${ar1}${rs1}:${ac2}${cs2}${ar2}${rs2}`;
      if (isRow) {
        let r1 = Math.min(p1.r, p2.r);
        let r2 = Math.max(p1.r, p2.r);
        if (delTo !== null) {
          if (r1 >= pivot && r2 <= delTo) return "#REF!";
          if (r2 >= pivot && r1 <= delTo) {
            const overlap = Math.min(r2, delTo) - Math.max(r1, pivot) + 1;
            const nr1 = r1 >= pivot ? pivot : r1;
            const nr2 = r2 - overlap;
            return `${ac1}${cs1.toUpperCase()}${ar1}${Math.max(1, nr1 + 1)}:${ac2}${cs2.toUpperCase()}${ar2}${Math.max(1, nr2 + 1)}`;
          }
        }
        return `${shiftToken(ac1, cs1, ar1, rs1)}:${shiftToken(ac2, cs2, ar2, rs2)}`;
      }
      let c1 = Math.min(p1.c, p2.c);
      let c2 = Math.max(p1.c, p2.c);
      if (delTo !== null) {
        if (c1 >= pivot && c2 <= delTo) return "#REF!";
        if (c2 >= pivot && c1 <= delTo) {
          const overlap = Math.min(c2, delTo) - Math.max(c1, pivot) + 1;
          const nc1 = c1 >= pivot ? pivot : c1;
          const nc2 = c2 - overlap;
          return `${ac1}${colToLetters(Math.max(0, nc1))}${ar1}${rs1}:${ac2}${colToLetters(Math.max(0, nc2))}${ar2}${rs2}`;
        }
      }
      return `${shiftToken(ac1, cs1, ar1, rs1)}:${shiftToken(ac2, cs2, ar2, rs2)}`;
    };
    const rewriteFormulaText = (expr, targetSheetName) => {
      if (typeof expr !== "string" || !expr.startsWith("=")) return expr;
      const segs = expr.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'(?!\s*!))/g);
      const escName = targetSheetName ? targetSheetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
      for (let i = 0; i < segs.length; i += 2) {
        let part = segs[i];
        if (!targetSheetName) {
          // 当前表：先整体跳过所有带 ! 的跨表引用/区间，再重写本表区间与单格坐标（支持大小写）
          part = part.replace(
            /((?:'[^']+'|[A-Za-z0-9_\u4e00-\u9fff]+)!(\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?))|(?<![A-Za-z0-9_!])(\$?)([A-Za-z]{1,3})(\$?)(\d+):(\$?)([A-Za-z]{1,3})(\$?)(\d+)|(?<![A-Za-z0-9_!])(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?!\s*\()/gi,
            (m, crossRef, _crBody, ac1, cs1, ar1, rs1, ac2, cs2, ar2, rs2, ac, cs, ar, rs) => {
              if (crossRef) return m;
              if (cs1 && cs2) return shiftRangePair(ac1, cs1, ar1, rs1, ac2, cs2, ar2, rs2);
              if (cs) return shiftToken(ac, cs, ar, rs);
              return m;
            }
          );
        } else {
          // 其他表：仅重写指向 targetSheetName! 的跨表坐标或区域（增加前缀边界断言防误匹配子串表名）
          const reCross = new RegExp(`(?<![A-Za-z0-9_\\u4e00-\\u9fff])((?:'${escName}'|${escName})!)(\\$?)([A-Za-z]{1,3})(\\$?)(\\d+)(?::(\\$?)([A-Za-z]{1,3})(\\$?)(\\d+))?`, "gi");
          part = part.replace(reCross, (m, pfx, ac1, cs1, ar1, rs1, ac2, cs2, ar2, rs2) => {
            if (!cs2) return `${pfx}${shiftToken(ac1, cs1, ar1, rs1)}`;
            return `${pfx}${shiftRangePair(ac1, cs1, ar1, rs1, ac2, cs2, ar2, rs2)}`;
          });
        }
        segs[i] = part;
      }
      return segs.join("");
    };

    const curName = this.sheet.name || "";
    this.report.config.sheets.forEach((sh, sIdx) => {
      const cells = sh.cells || {};
      const isCur = sIdx === this.activeSheetIdx;
      Object.values(cells).forEach((cell) => {
        if (typeof cell?.value === "string" && cell.value.startsWith("=")) {
          cell.value = rewriteFormulaText(cell.value, isCur ? null : curName);
        }
      });
    });

    if (this.sheet.printArea) {
      this.sheet.printArea = String(this.sheet.printArea).replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (_, ac, cs, ar, rs) => {
        const res = shiftToken(ac, cs, ar, rs);
        return res === "#REF!" ? `${cs}${rs}` : res;
      });
    }
  }

  _shiftSheetRefsOnRowChange(pivotRow, delta, delToRow = null) {
    const mapRow = (r) => {
      if (delToRow !== null) {
        if (r >= pivotRow && r <= delToRow) return null;
        return r > delToRow ? r + delta : r;
      }
      return r >= pivotRow ? r + delta : r;
    };
    const shiftIdxArr = (arr) => {
      if (!Array.isArray(arr)) return arr;
      return arr.map((x) => mapRow(Number(x))).filter((x) => x !== null && x >= 0);
    };
    this.sheet.hiddenRows = shiftIdxArr(this.sheet.hiddenRows);
    this.sheet.pageBreakRows = shiftIdxArr(this.sheet.pageBreakRows);
    if (Array.isArray(this.sheet.charts)) {
      this.sheet.charts.forEach((ch) => {
        if (ch.cellRow != null) {
          const nr = mapRow(Number(ch.cellRow));
          ch.cellRow = nr === null ? Math.max(0, pivotRow) : nr;
        }
      });
    }
    if (Array.isArray(this.sheet.loopBlocks)) {
      this.sheet.loopBlocks = this.sheet.loopBlocks
        .map((lb) => {
          const sr = mapRow(Number(lb.startRow));
          const er = mapRow(Number(lb.endRow));
          if (sr === null || er === null) return null;
          return { ...lb, startRow: sr, endRow: er };
        })
        .filter(Boolean);
    }
    if (Array.isArray(this.sheet.conditionalFormats)) {
      this.sheet.conditionalFormats = this.sheet.conditionalFormats
        .map((cf) => {
          if (!cf) return null;
          let lo, hi, cLo, cHi;
          if (cf.range) {
            const parts = String(cf.range).split(":");
            const p1 = fromA1(parts[0]?.trim());
            const p2 = fromA1((parts[1] || parts[0])?.trim());
            if (!p1 || !p2) return cf;
            lo = Math.min(p1.r, p2.r); hi = Math.max(p1.r, p2.r);
            cLo = Math.min(p1.c, p2.c); cHi = Math.max(p1.c, p2.c);
          } else if (cf.r1 != null && cf.r2 != null) {
            lo = Math.min(Number(cf.r1), Number(cf.r2)); hi = Math.max(Number(cf.r1), Number(cf.r2));
            cLo = Number(cf.c1 ?? 0); cHi = Number(cf.c2 ?? cLo);
          } else {
            return cf;
          }
          if (delToRow !== null && lo >= pivotRow && hi <= delToRow) return null;
          let nr1 = mapRow(lo);
          let nr2 = mapRow(hi);
          if (nr1 === null) nr1 = pivotRow;
          if (nr2 === null) nr2 = Math.max(nr1, pivotRow - 1);
          if (nr2 < nr1) return null;
          cf.r1 = nr1; cf.r2 = nr2; cf.c1 = cLo; cf.c2 = cHi;
          if (cf.range) cf.range = `${colToLetters(cLo)}${nr1 + 1}:${colToLetters(cHi)}${nr2 + 1}`;
          return cf;
        })
        .filter(Boolean);
    }
    if (Array.isArray(this.sheet.rowGroups)) {
      this.sheet.rowGroups = this.sheet.rowGroups
        .map((rg) => {
          const lo = Number(rg.r1 ?? 0), hi = Number(rg.r2 ?? lo);
          if (delToRow !== null && lo >= pivotRow && hi <= delToRow) return null;
          let nr1 = mapRow(lo);
          let nr2 = mapRow(hi);
          if (nr1 === null) nr1 = pivotRow;
          if (nr2 === null) nr2 = Math.max(nr1, pivotRow - 1);
          if (nr2 < nr1) return null;
          return { ...rg, r1: nr1, r2: nr2 };
        })
        .filter(Boolean);
    }
    if (Number(this.sheet.repeatHeaderRows || 0) > 0) {
      const curHdr = Number(this.sheet.repeatHeaderRows);
      if (delToRow !== null) {
        const delOverlap = Math.max(0, Math.min(curHdr - 1, delToRow) - pivotRow + 1);
        this.sheet.repeatHeaderRows = Math.max(0, curHdr - delOverlap);
      } else if (pivotRow < curHdr) {
        this.sheet.repeatHeaderRows = curHdr + delta;
      }
    }
    if (this.sheet.freeze?.row > 0) {
      const nfr = mapRow(this.sheet.freeze.row - 1);
      this.sheet.freeze.row = nfr === null ? Math.max(0, pivotRow) : nfr + 1;
    }
    if (this.sheet.autoFilter && typeof this.sheet.autoFilter === "string") {
      this.sheet.autoFilter = this.sheet.autoFilter.replace(/([A-Za-z]+)(\d+)/g, (_, col, rowStr) => {
        const nr = mapRow(Number(rowStr) - 1);
        return `${col}${Math.max(1, (nr === null ? pivotRow : nr) + 1)}`;
      });
    } else if (this.sheet.autoFilter && typeof this.sheet.autoFilter === "object") {
      const af = this.sheet.autoFilter;
      const nh = mapRow(Number(af.headerRow ?? 0));
      if (nh === null) {
        this.sheet.autoFilter = null;
      } else {
        af.headerRow = Math.max(0, nh);
      }
    }
    this._rewriteAllFormulasOnRowColChange(true, pivotRow, delta, delToRow);
  }

  _shiftSheetRefsOnColChange(pivotCol, delta, delToCol = null) {
    const mapCol = (c) => {
      if (delToCol !== null) {
        if (c >= pivotCol && c <= delToCol) return null;
        return c > delToCol ? c + delta : c;
      }
      return c >= pivotCol ? c + delta : c;
    };
    if (Array.isArray(this.sheet.hiddenCols)) {
      this.sheet.hiddenCols = this.sheet.hiddenCols.map((x) => mapCol(Number(x))).filter((x) => x !== null && x >= 0);
    }
    if (Array.isArray(this.sheet.charts)) {
      this.sheet.charts.forEach((ch) => {
        if (ch.cellCol != null) {
          const nc = mapCol(Number(ch.cellCol));
          ch.cellCol = nc === null ? Math.max(0, pivotCol) : nc;
        }
      });
    }
    if (Array.isArray(this.sheet.rowHideRules)) {
      this.sheet.rowHideRules.forEach((hr) => {
        const nc = mapCol(Number(hr.col || 0));
        if (nc !== null) hr.col = nc;
      });
    }
    if (Array.isArray(this.sheet.conditionalFormats)) {
      this.sheet.conditionalFormats = this.sheet.conditionalFormats
        .map((cf) => {
          if (!cf) return null;
          let lo, hi, rLo, rHi;
          if (cf.range) {
            const parts = String(cf.range).split(":");
            const p1 = fromA1(parts[0]?.trim());
            const p2 = fromA1((parts[1] || parts[0])?.trim());
            if (!p1 || !p2) return cf;
            lo = Math.min(p1.c, p2.c); hi = Math.max(p1.c, p2.c);
            rLo = Math.min(p1.r, p2.r); rHi = Math.max(p1.r, p2.r);
          } else if (cf.c1 != null && cf.c2 != null) {
            lo = Math.min(Number(cf.c1), Number(cf.c2)); hi = Math.max(Number(cf.c1), Number(cf.c2));
            rLo = Number(cf.r1 ?? 0); rHi = Number(cf.r2 ?? rLo);
          } else {
            return cf;
          }
          if (delToCol !== null && lo >= pivotCol && hi <= delToCol) return null;
          let nc1 = mapCol(lo);
          let nc2 = mapCol(hi);
          if (nc1 === null) nc1 = pivotCol;
          if (nc2 === null) nc2 = Math.max(nc1, pivotCol - 1);
          if (nc2 < nc1) return null;
          cf.r1 = rLo; cf.r2 = rHi; cf.c1 = nc1; cf.c2 = nc2;
          if (cf.range) cf.range = `${colToLetters(nc1)}${rLo + 1}:${colToLetters(nc2)}${rHi + 1}`;
          return cf;
        })
        .filter(Boolean);
    }
    if (this.sheet.groupSubtotal && typeof this.sheet.groupSubtotal === "object" && this.sheet.groupSubtotal.labelCol != null) {
      const nlc = mapCol(Number(this.sheet.groupSubtotal.labelCol));
      this.sheet.groupSubtotal.labelCol = nlc === null ? Math.max(0, pivotCol) : nlc;
    }
    if (this.sheet.freeze?.col > 0) {
      const nfc = mapCol(this.sheet.freeze.col - 1);
      this.sheet.freeze.col = nfc === null ? Math.max(0, pivotCol) : nfc + 1;
    }
    if (this.sheet.autoFilter && typeof this.sheet.autoFilter === "string") {
      this.sheet.autoFilter = this.sheet.autoFilter.replace(/([A-Za-z]+)(\d+)/g, (_, col, rowStr) => {
        const p = fromA1(`${col.toUpperCase()}${rowStr}`);
        if (!p) return `${col}${rowStr}`;
        const nc = mapCol(p.c);
        return `${colToLetters(Math.max(0, nc === null ? pivotCol : nc))}${rowStr}`;
      });
    } else if (this.sheet.autoFilter && typeof this.sheet.autoFilter === "object") {
      const af = this.sheet.autoFilter;
      const oc1 = Number(af.c1 ?? 0);
      const oc2 = Number(af.c2 ?? oc1);
      const nc1 = mapCol(oc1);
      const nc2 = mapCol(oc2);
      if (nc1 === null && nc2 === null) {
        this.sheet.autoFilter = null;
      } else {
        af.c1 = Math.max(0, nc1 === null ? pivotCol : nc1);
        af.c2 = Math.max(af.c1, nc2 === null ? pivotCol - 1 : nc2);
        if (af.activeFilters && typeof af.activeFilters === "object") {
          const nextFilters = {};
          for (const [k, v] of Object.entries(af.activeFilters)) {
            const nk = mapCol(Number(k));
            if (nk !== null && nk >= 0) nextFilters[String(nk)] = v;
          }
          af.activeFilters = nextFilters;
        }
      }
    }
    this._rewriteAllFormulasOnRowColChange(false, pivotCol, delta, delToCol);
  }

  insertRows(atRow, count = 1) {
    if (!this.sheet) return;
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法插入行", "warn");
      return;
    }
    this.snapshot();
    const oldCells = this.sheet.cells || {};
    const newCells = {};
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      newCells[`${r >= atRow ? r + count : r},${c}`] = v;
    }
    this.sheet.cells = newCells;
    const oldH = this.sheet.rowHeights || {};
    const newH = {};
    for (const [k, v] of Object.entries(oldH)) {
      const r = Number(k);
      newH[String(r >= atRow ? r + count : r)] = v;
    }
    this.sheet.rowHeights = newH;
    this.sheet.merges = (this.sheet.merges || []).map((m) => ({
      r1: m.r1 >= atRow ? m.r1 + count : m.r1,
      r2: m.r2 >= atRow ? m.r2 + count : m.r2,
      c1: m.c1,
      c2: m.c2,
    }));
    this._shiftSheetRefsOnRowChange(atRow, count, null);
    this.sheet.rows = (this.sheet.rows || 14) + count;
    this.renderAll();
  }

  deleteRows(fromRow, toRow) {
    if (!this.sheet) return;
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法删除行", "warn");
      return;
    }
    const count = toRow - fromRow + 1;
    if ((this.sheet.rows || 14) - count < 3) return;
    this.snapshot();
    const oldCells = this.sheet.cells || {};
    // 若删除行覆盖合并单元格首行但合并区仍有存活行，先将主格内容与样式迁移到首个存活行
    (this.sheet.merges || []).forEach((m) => {
      if (m.r1 >= fromRow && m.r1 <= toRow && m.r2 > toRow) {
        const masterKey = `${m.r1},${m.c1}`;
        const survivorKey = `${toRow + 1},${m.c1}`;
        if (oldCells[masterKey] && !String(oldCells[survivorKey]?.value ?? "").trim()) {
          oldCells[survivorKey] = deepClone(oldCells[masterKey]);
        }
      }
    });
    const newCells = {};
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      if (r >= fromRow && r <= toRow) continue;
      newCells[`${r > toRow ? r - count : r},${c}`] = v;
    }
    this.sheet.cells = newCells;
    const oldH = this.sheet.rowHeights || {};
    const newH = {};
    for (const [k, v] of Object.entries(oldH)) {
      const r = Number(k);
      if (r >= fromRow && r <= toRow) continue;
      newH[String(r > toRow ? r - count : r)] = v;
    }
    this.sheet.rowHeights = newH;
    this.sheet.merges = (this.sheet.merges || [])
      .map((m) => {
        if (m.r2 < fromRow) return m;
        if (m.r1 > toRow) return { r1: m.r1 - count, r2: m.r2 - count, c1: m.c1, c2: m.c2 };
        // 与删除区间重叠：精确收缩而非整块销毁
        const nr1 = m.r1 >= fromRow ? fromRow : m.r1;
        const delOverlap = Math.min(m.r2, toRow) - Math.max(m.r1, fromRow) + 1;
        const nr2 = m.r2 - delOverlap;
        if (nr2 < nr1 || (nr1 === nr2 && m.c1 === m.c2)) return null;
        return { r1: nr1, r2: nr2, c1: m.c1, c2: m.c2 };
      })
      .filter(Boolean);
    this._shiftSheetRefsOnRowChange(fromRow, -count, toRow);
    this.sheet.rows = Math.max(3, (this.sheet.rows || 14) - count);
    this.sel = { r1: Math.min(fromRow, this.sheet.rows - 1), c1: this.sel.c1, r2: Math.min(fromRow, this.sheet.rows - 1), c2: this.sel.c1 };
    this.renderAll();
  }

  insertCols(atCol, count = 1) {
    if (!this.sheet) return;
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法插入列", "warn");
      return;
    }
    this.snapshot();
    const oldCells = this.sheet.cells || {};
    const newCells = {};
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      newCells[`${r},${c >= atCol ? c + count : c}`] = v;
    }
    this.sheet.cells = newCells;
    const oldW = this.sheet.colWidths || {};
    const newW = {};
    for (const [k, v] of Object.entries(oldW)) {
      const c = Number(k);
      newW[String(c >= atCol ? c + count : c)] = v;
    }
    this.sheet.colWidths = newW;
    this.sheet.merges = (this.sheet.merges || []).map((m) => ({
      r1: m.r1,
      r2: m.r2,
      c1: m.c1 >= atCol ? m.c1 + count : m.c1,
      c2: m.c2 >= atCol ? m.c2 + count : m.c2,
    }));
    this._shiftSheetRefsOnColChange(atCol, count, null);
    this.sheet.cols = (this.sheet.cols || 10) + count;
    this.renderAll();
  }

  deleteCols(fromCol, toCol) {
    if (!this.sheet) return;
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法删除列", "warn");
      return;
    }
    const count = toCol - fromCol + 1;
    if ((this.sheet.cols || 10) - count < 2) return;
    this.snapshot();
    const oldCells = this.sheet.cells || {};
    // 若删除列覆盖合并单元格首列但合并区仍有存活列，先将主格内容与样式迁移到首个存活列
    (this.sheet.merges || []).forEach((m) => {
      if (m.c1 >= fromCol && m.c1 <= toCol && m.c2 > toCol) {
        const masterKey = `${m.r1},${m.c1}`;
        const survivorKey = `${m.r1},${toCol + 1}`;
        if (oldCells[masterKey] && !String(oldCells[survivorKey]?.value ?? "").trim()) {
          oldCells[survivorKey] = deepClone(oldCells[masterKey]);
        }
      }
    });
    const newCells = {};
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      if (c >= fromCol && c <= toCol) continue;
      newCells[`${r},${c > toCol ? c - count : c}`] = v;
    }
    this.sheet.cells = newCells;
    const oldW = this.sheet.colWidths || {};
    const newW = {};
    for (const [k, v] of Object.entries(oldW)) {
      const c = Number(k);
      if (c >= fromCol && c <= toCol) continue;
      newW[String(c > toCol ? c - count : c)] = v;
    }
    this.sheet.colWidths = newW;
    this.sheet.merges = (this.sheet.merges || [])
      .map((m) => {
        if (m.c2 < fromCol) return m;
        if (m.c1 > toCol) return { r1: m.r1, r2: m.r2, c1: m.c1 - count, c2: m.c2 - count };
        const nc1 = m.c1 >= fromCol ? fromCol : m.c1;
        const delOverlap = Math.min(m.c2, toCol) - Math.max(m.c1, fromCol) + 1;
        const nc2 = m.c2 - delOverlap;
        if (nc2 < nc1 || (m.r1 === m.r2 && nc1 === nc2)) return null;
        return { r1: m.r1, r2: m.r2, c1: nc1, c2: nc2 };
      })
      .filter(Boolean);
    this._shiftSheetRefsOnColChange(fromCol, -count, toCol);
    this.sheet.cols = Math.max(2, (this.sheet.cols || 10) - count);
    this.sel = { r1: this.sel.r1, c1: Math.min(fromCol, this.sheet.cols - 1), r2: this.sel.r1, c2: Math.min(fromCol, this.sheet.cols - 1) };
    this.renderAll();
  }

  insertQuickSum() {
    if (!this.sheet) return;
    this.snapshot();
    const { r1, c1 } = this.normSel;
    let startR = r1 - 1;
    while (startR > 0 && String(this.getCell(startR, c1).value || "").trim() !== "") {
      startR--;
    }
    const fromR = Math.min(r1 - 1, startR + (String(this.getCell(startR, c1).value || "").trim() === "" ? 1 : 0));
    const expr = r1 > 0 ? `=SUM(${toA1(Math.max(0, fromR), c1)}:${toA1(r1 - 1, c1)})` : "=SUM(A1:A1)";
    this.setCellValue(r1, c1, expr);
    this.applyStyle({ bold: true, align: "right" });
  }

  /* ==================== 类 Excel 右键上下文菜单 ==================== */

  hideContextMenu() {
    this._inlineCtxOpen = false;
    const m = document.getElementById("rptContextMenu");
    if (m) m.classList.remove("open");
    const mini = document.getElementById("rptContextMiniBar");
    if (mini) {
      mini.classList.remove("open", "is-inline-mini");
    }
  }

  /** 在当前选区下方一键生成 WPS 风格「汇总行」：首列标“汇总”，其余列自动写 =SUM(...) 并附财务双底线 */
  _insertSummaryRow() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    this.snapshot();
    const sumRow = r2 + 1;
    if (sumRow >= (this.sheet.rows || 14)) {
      this.sheet.rows = sumRow + 1;
    }
    this.sheet.cells = this.sheet.cells || {};
    const baseStyle = { bold: true, bg: "#EFF6FF", border: true, borderBottom: "double" };
    for (let c = c1; c <= c2; c++) {
      const colL = colToLetters(c);
      const isFirstCol = c === c1 && c2 > c1;
      const val = isFirstCol ? "汇总" : `=SUM(${colL}${r1 + 1}:${colL}${r2 + 1})`;
      this.sheet.cells[`${sumRow},${c}`] = {
        value: val,
        style: { ...baseStyle, align: isFirstCol ? "center" : "right" },
      };
    }
    this.sel = { r1: sumRow, c1, r2: sumRow, c2 };
    this.renderGrid();
    this.syncSelectionUI();
    this.renderInspector();
    showToast(`已在第 ${sumRow + 1} 行插入汇总行`, "ok");
  }

  /** 列统计 / 行统计摘要弹窗：实时计算选区单元格数、非空数、数值个数、求和、均值、最大/最小值 */
  _showSelectionStatsModal(mode = "col") {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    let total = 0;
    let nonEmpty = 0;
    const nums = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        total++;
        const raw = cells[`${r},${c}`]?.value;
        if (raw === undefined || raw === null || String(raw).trim() === "") continue;
        nonEmpty++;
        let val = raw;
        if (typeof val === "string" && val.startsWith("=")) {
          const ev = this._evalDesignStaticFormula(val);
          if (ev !== null) val = ev;
        }
        const n = Number(String(val).replace(/[,¥$€£%\s]/g, ""));
        if (Number.isFinite(n)) nums.push(n);
      }
    }
    const sum = nums.reduce((a, b) => a + b, 0);
    const avg = nums.length ? sum / nums.length : 0;
    const min = nums.length ? Math.min(...nums) : 0;
    const max = nums.length ? Math.max(...nums) : 0;
    const fmtN = (v) => (nums.length ? Number(v.toFixed(4)).toLocaleString("en-US") : "—");
    const rangeLbl = mode === "col"
      ? `${colToLetters(c1)}${c2 > c1 ? `:${colToLetters(c2)}` : ""} 列`
      : `第 ${r1 + 1}${r2 > r1 ? `-${r2 + 1}` : ""} 行`;

    document.getElementById("rptStatsModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptStatsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>${mode === "col" ? "列统计" : "行统计"} · ${rangeLbl}</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="stClose">✕</button>
        </div>
        <div class="modal-body">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">单元格 / 非空</div>
              <div class="mono" style="font-size:14px;font-weight:700;margin-top:2px;">${total} / ${nonEmpty}</div>
            </div>
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">数值个数</div>
              <div class="mono" style="font-size:14px;font-weight:700;margin-top:2px;">${nums.length}</div>
            </div>
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">求和 (SUM)</div>
              <div class="mono" style="font-size:14px;font-weight:700;color:var(--accent);margin-top:2px;">${fmtN(sum)}</div>
            </div>
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">平均值 (AVG)</div>
              <div class="mono" style="font-size:14px;font-weight:700;margin-top:2px;">${fmtN(avg)}</div>
            </div>
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">最小值 (MIN)</div>
              <div class="mono" style="font-size:14px;font-weight:700;margin-top:2px;">${fmtN(min)}</div>
            </div>
            <div style="padding:8px 10px;border:1px solid var(--border-subtle);border-radius:6px;background:var(--bg-subtle);">
              <div style="font-size:11px;color:var(--text-tertiary);">最大值 (MAX)</div>
              <div class="mono" style="font-size:14px;font-weight:700;margin-top:2px;">${fmtN(max)}</div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-xs" id="stCopy">复制统计结果</button>
          <button type="button" class="btn btn-xs btn-primary" id="stOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#stClose").onclick = close;
    mask.querySelector("#stOk").onclick = close;
    mask.querySelector("#stCopy").onclick = () => {
      const txt = `${rangeLbl} | 非空:${nonEmpty} | 数值:${nums.length} | 求和:${fmtN(sum)} | 均值:${fmtN(avg)} | 最小:${fmtN(min)} | 最大:${fmtN(max)}`;
      safeCopyText(txt).catch(() => {});
      showToast("统计结果已复制", "ok");
    };
  }

  /** 将当前选中的单元格/列/行区域导出为高清 PNG 图片下载 */
  _exportSelectionAsPng() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const colWidths = this.sheet.colWidths || {};
    const rowHeights = this.sheet.rowHeights || {};
    const cells = this.sheet.cells || {};
    const ws = [];
    const hs = [];
    let totalW = 0;
    let totalH = 0;
    for (let c = c1; c <= c2; c++) {
      const w = Math.max(40, Number(colWidths[String(c)] || 100));
      ws.push(w);
      totalW += w;
    }
    for (let r = r1; r <= r2; r++) {
      const h = Math.max(22, Number(rowHeights[String(r)] || 26));
      hs.push(h);
      totalH += h;
    }
    const dpr = 2;
    const cvs = document.createElement("canvas");
    cvs.width = Math.min(4096, Math.max(60, totalW)) * dpr;
    cvs.height = Math.min(4096, Math.max(40, totalH)) * dpr;
    const ctx = cvs.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, totalW, totalH);

    let y = 0;
    for (let ri = 0; ri < hs.length; ri++) {
      const r = r1 + ri;
      const h = hs[ri];
      let x = 0;
      for (let ci = 0; ci < ws.length; ci++) {
        const c = c1 + ci;
        const w = ws[ci];
        const cell = cells[`${r},${c}`] || {};
        const st = cell.style || {};
        if (st.bg) {
          ctx.fillStyle = st.bg;
          ctx.fillRect(x, y, w, h);
        }
        ctx.strokeStyle = st.borderColor || "#CBD5E1";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        const raw = String(cell.value ?? "");
        const disp = (!raw.startsWith("=") && !raw.startsWith("#{") && st.format && st.format !== "general")
          ? this._formatCellDisplayPreview(raw, st.format)
          : raw;
        if (disp) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x + 3, y + 1, w - 6, h - 2);
          ctx.clip();
          ctx.fillStyle = st.color || "#0F172A";
          ctx.font = `${st.italic ? "italic " : ""}${st.bold ? "700 " : ""}${Number(st.fontSize || 12)}px ${st.fontFamily || "Microsoft YaHei, sans-serif"}`;
          ctx.textBaseline = "middle";
          ctx.textAlign = st.align === "center" ? "center" : st.align === "right" ? "right" : "left";
          const tx = st.align === "center" ? x + w / 2 : st.align === "right" ? x + w - 6 : x + 6;
          ctx.fillText(disp, tx, y + h / 2);
          ctx.restore();
        }
        x += w;
      }
      y += h;
    }
    const a = document.createElement("a");
    a.href = cvs.toDataURL("image/png");
    a.download = `report_${colToLetters(c1)}${r1 + 1}_${colToLetters(c2)}${r2 + 1}.png`;
    a.click();
    showToast("已导出选中区域 PNG 图片", "ok");
  }

  /** WPS / Excel 风格「超链接 (Ctrl+K)」弹窗 */
  _openHyperlinkModal() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const curVal = String(this.getCell(r1, c1).value || "");
    let defUrl = "https://";
    let defText = curVal;
    const m = curVal.match(/^=HYPERLINK\(\s*['"]([^'"]*)['"]\s*,\s*['"]([^'"]*)['"]\s*\)$/i);
    if (m) {
      defUrl = m[1] || "https://";
      defText = m[2] || "";
    }
    document.getElementById("rptHyperlinkModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptHyperlinkModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>插入超链接</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="hlClose">✕</button>
        </div>
        <div class="modal-body">
          <div class="prop-grid" style="gap:8px;">
            <label>显示文字</label>
            <input class="ctrl-input" id="hlText" value="${defText.replace(/"/g, "&quot;")}" placeholder="查看详情" style="height:28px;" />
            <label>链接地址</label>
            <input class="ctrl-input mono" id="hlUrl" value="${defUrl.replace(/"/g, "&quot;")}" placeholder="https://example.com" style="height:28px;" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-xs" id="hlCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="hlOk">确定</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#hlClose").onclick = close;
    mask.querySelector("#hlCancel").onclick = close;
    mask.querySelector("#hlOk").onclick = () => {
      const url = mask.querySelector("#hlUrl").value.trim().replace(/'/g, "\\'");
      const txt = (mask.querySelector("#hlText").value.trim() || url).replace(/'/g, "\\'");
      if (!url) { showToast("请输入链接地址", "info"); return; }
      this.snapshot();
      this.setCellValue(r1, c1, `=HYPERLINK('${url}', '${txt}')`);
      this.renderAll();
      close();
    };
    mask.querySelector("#hlUrl").focus();
  }

  /** 生成单元格图案底纹 CSS 背景值（支持纯色 + 6 种经典底纹叠加） */
  _buildPatternBgCss(bg, pattern, patternColor) {
    const base = bg || "";
    if (!pattern || pattern === "none") return base;
    const pCol = patternColor || "rgba(100,116,139,0.28)";
    const tail = base ? `, ${base}` : "";
    if (pattern === "diag") return `repeating-linear-gradient(45deg, ${pCol} 0 1px, transparent 1px 6px)${tail}`;
    if (pattern === "rdiag") return `repeating-linear-gradient(-45deg, ${pCol} 0 1px, transparent 1px 6px)${tail}`;
    if (pattern === "grid") return `repeating-linear-gradient(45deg, ${pCol} 0 1px, transparent 1px 7px), repeating-linear-gradient(-45deg, ${pCol} 0 1px, transparent 1px 7px)${tail}`;
    if (pattern === "dots") return `radial-gradient(${pCol} 1px, transparent 1px)${tail}`;
    if (pattern === "horiz") return `repeating-linear-gradient(0deg, ${pCol} 0 1px, transparent 1px 5px)${tail}`;
    if (pattern === "vert") return `repeating-linear-gradient(90deg, ${pCol} 0 1px, transparent 1px 5px)${tail}`;
    return base;
  }

  /** 前端实时预览单元格数字格式（支持 WPS 12 类分类及自定义 Excel 格式串） */
  _formatCellDisplayPreview(rawVal, fmt) {
    const rawStr = String(rawVal ?? "").trim();
    if (!fmt || fmt === "general" || fmt === "text") return rawStr || "0";
    const num = Number(rawStr.replace(/[,¥$€£%\s]/g, ""));
    const isNum = rawStr !== "" && Number.isFinite(num);
    if (fmt === "date" || fmt.startsWith("yyyy") || fmt.startsWith("mm月")) {
      const m = rawStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      const y = m ? m[1] : "2026", mo = m ? m[2].padStart(2, "0") : "11", d = m ? m[3].padStart(2, "0") : "30";
      if (fmt === "yyyy/mm/dd") return `${y}/${mo}/${d}`;
      if (fmt === "yyyy年mm月dd日") return `${y}年${Number(mo)}月${Number(d)}日`;
      if (fmt === "mm月dd日") return `${Number(mo)}月${Number(d)}日`;
      if (fmt === "yyyy-mm") return `${y}-${mo}`;
      return `${y}-${mo}-${d}`;
    }
    if (fmt === "time" || fmt.startsWith("hh:")) {
      const tm = rawStr.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      const hh = tm ? tm[1].padStart(2, "0") : "12", mi = tm ? tm[2] : "30", ss = tm?.[3] || "00";
      if (fmt === "hh:mm") return `${hh}:${mi}`;
      if (fmt === "hh时mm分ss秒") return `${hh}时${mi}分${ss}秒`;
      return `${hh}:${mi}:${ss}`;
    }
    if (!isNum) return rawStr || "0";
    if (fmt === "int" || fmt === "number0") return Math.round(num).toLocaleString("en-US");
    if (fmt === "number1") return num.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (fmt === "number2") return num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (fmt === "number3") return num.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
    if (fmt === "number4") return num.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
    if (fmt === "currency") return `¥${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (fmt === "accounting") return `¥ ${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (fmt === "percent_ratio") return `${(num * 100).toFixed(2)}%`;
    if (fmt === "percent") return `${num.toFixed(2)}%`;
    if (fmt === "scientific") return num.toExponential(2).toUpperCase();
    if (fmt === "fraction") {
      const whole = Math.trunc(num);
      const frac = Math.abs(num - whole);
      if (frac < 1e-6) return String(whole);
      let bestN = 1, bestD = 1, bestErr = Infinity;
      for (let d = 1; d <= 99; d++) {
        const n = Math.round(frac * d);
        const err = Math.abs(frac - n / d);
        if (err < bestErr) { bestErr = err; bestN = n; bestD = d; }
      }
      if (bestN === 0) return String(whole);
      return whole !== 0 ? `${whole} ${bestN}/${bestD}` : `${num < 0 ? "-" : ""}${bestN}/${bestD}`;
    }
    if (fmt === "special_zip") return String(Math.abs(Math.round(num))).padStart(6, "0");
    if (fmt === "special_rmb") {
      const digits = "零壹贰叁肆伍陆柒捌玖";
      const units = ["", "拾", "佰", "仟"];
      const intPart = Math.floor(Math.abs(num));
      const dec = Math.round((Math.abs(num) - intPart) * 100);
      const s = String(intPart);
      let res = "";
      for (let i = 0; i < s.length; i++) {
        const d = Number(s[i]);
        const pos = s.length - 1 - i;
        if (d !== 0) res += digits[d] + (units[pos % 4] || "") + (pos === 4 ? "万" : pos === 8 ? "亿" : "");
        else if (!res.endsWith("零")) res += "零";
      }
      res = (res.replace(/零+$/, "") || "零") + "元";
      if (dec === 0) res += "整";
      else {
        const j = Math.floor(dec / 10), f = dec % 10;
        if (j) res += `${digits[j]}角`;
        if (f) res += `${digits[f]}分`;
      }
      return (num < 0 ? "负" : "") + res;
    }
    // 解析自定义 Excel 格式串（如 ¥#,##0.00、0.0"万元"、0.00%、0.00E+00）
    const sciM = fmt.match(/^0(?:\.(0+))?E\+00$/i);
    if (sciM) return num.toExponential((sciM[1] || "").length).toUpperCase();
    const pctM = fmt.match(/^0(?:\.(0+))?%$/);
    if (pctM) return `${num.toFixed((pctM[1] || "").length)}%`;
    const curM = fmt.match(/^([¥$€£])\s*(#,##)?0(?:\.(0+))?$/);
    if (curM) {
      const dec = (curM[3] || "").length;
      const body = curM[2] ? num.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : num.toFixed(dec);
      return `${curM[1]}${fmt.includes(" ") ? " " : ""}${body}`;
    }
    const unitM = fmt.match(/^(#,##)?0(?:\.(0+))?"([^"]*)"$/);
    if (unitM) {
      const dec = (unitM[2] || "").length;
      const body = unitM[1] ? num.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : num.toFixed(dec);
      return `${body}${unitM[3]}`;
    }
    const numM = fmt.match(/^(#,##)?0(?:\.(0+))?$/);
    if (numM) {
      const dec = (numM[2] || "").length;
      return numM[1] ? num.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : num.toFixed(dec);
    }
    return rawStr;
  }

  /** WPS / Excel 6 选项卡「单元格格式 (Ctrl+1)」完整配置界面（数字 / 对齐 / 字体 / 边框 / 图案 / 保护） */
  _openCellFormatModal(initTab = "number") {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const cellObj = this.getCell(r1, c1);
    const st = cellObj.style || {};
    const sampleRaw = (cellObj.value !== undefined && cellObj.value !== "" && !String(cellObj.value).startsWith("#") && !String(cellObj.value).startsWith("="))
      ? cellObj.value
      : "0";

    // 状态快照（6 大选项卡统一管理，点「确定」一次性写入撤销栈并应用到整个选区）
    const state = {
      tab: initTab,
      format: st.format || "general",
      align: st.align || "left",
      valign: st.valign || "middle",
      indent: Number(st.indent || 0),
      wrap: Boolean(st.wrap),
      shrinkToFit: Boolean(st.shrinkToFit),
      mergeSel: Boolean((this.sheet.merges || []).some((m) => m.r1 === r1 && m.c1 === c1 && m.r2 === r2 && m.c2 === c2)),
      textRotate: String(st.textRotate || ""),
      fontFamily: st.fontFamily || "",
      fontSize: Number(st.fontSize || 12),
      bold: Boolean(st.bold),
      italic: Boolean(st.italic),
      underline: Boolean(st.underline),
      strike: Boolean(st.strike),
      color: st.color || "#0F172A",
      colorTouched: Boolean(st.color),
      borderStyle: st.borderBottom === "double" ? "double" : (st.borderTop === "thick" ? "thick" : (st.borderTop === "dashed" ? "dashed" : "thin")),
      borderColor: st.borderColor || "#334155",
      bTop: st.borderTop || (st.border ? "thin" : ""),
      bBottom: st.borderBottom || (st.border ? "thin" : ""),
      bLeft: st.borderLeft || (st.border ? "thin" : ""),
      bRight: st.borderRight || (st.border ? "thin" : ""),
      diagonal: Boolean(st.diagonal),
      bg: st.bg || "",
      pattern: st.pattern || "none",
      patternColor: st.patternColor || "#94A3B8",
      locked: Boolean(st.locked),
      unlocked: Boolean(st.unlocked),
      hiddenFormula: Boolean(st.hiddenFormula),
    };

    // 推断当前数字分类
    const inferCat = (f) => {
      if (!f || f === "general") return "general";
      if (f === "text") return "text";
      if (f === "date" || f.startsWith("yyyy") || f.startsWith("mm月")) return "date";
      if (f === "time" || f.startsWith("hh:")) return "time";
      if (f === "accounting" || /^[¥$€£]\s/.test(f)) return "accounting";
      if (f === "currency" || /^[¥$€£]/.test(f)) return "currency";
      if (f === "percent" || f === "percent_ratio" || f.endsWith("%")) return "percent";
      if (f === "fraction") return "fraction";
      if (f === "scientific" || /E\+00$/i.test(f)) return "scientific";
      if (f === "special_rmb" || f === "special_zip") return "special";
      if (/^(int|number[0-4]|(#,##)?0(\.0+)?)$/.test(f)) return "number";
      return "custom";
    };
    let activeCat = inferCat(state.format);

    const NUM_CATS = [
      ["general", "常规"],
      ["number", "数值"],
      ["currency", "货币"],
      ["accounting", "会计专用"],
      ["date", "日期"],
      ["time", "时间"],
      ["percent", "百分比"],
      ["fraction", "分数"],
      ["scientific", "科学记数"],
      ["text", "文本"],
      ["special", "特殊"],
      ["custom", "自定义"],
    ];

    const PALETTE_COLORS = [
      "#FFFFFF", "#F8FAFC", "#F1F5F9", "#E2E8F0", "#CBD5E1", "#94A3B8", "#64748B", "#475569", "#1E293B", "#0F172A",
      "#EFF6FF", "#DBEAFE", "#BFDBFE", "#93C5FD", "#60A5FA", "#3B82F6", "#2563EB", "#1D4ED8", "#1E40AF", "#1E3A8A",
      "#ECFDF5", "#D1FAE5", "#A7F3D0", "#6EE7B7", "#34D399", "#10B981", "#059669", "#047857", "#065F46", "#064E3B",
      "#FFFBEB", "#FEF3C7", "#FDE68A", "#FCD34D", "#FBBF24", "#F59E0B", "#EF4444", "#DC2626", "#9333EA", "#7C3AED",
    ];

    const FONTS = [
      ["", "默认字体"],
      ["'Microsoft YaHei', sans-serif", "微软雅黑"],
      ["SimSun, serif", "宋体"],
      ["SimHei, sans-serif", "黑体"],
      ["KaiTi, serif", "楷体"],
      ["Arial, sans-serif", "Arial"],
      ["'Times New Roman', serif", "Times New Roman"],
      ["'JetBrains Mono', Consolas, monospace", "等宽字体"],
    ];
    const SIZES = [9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 36];

    document.getElementById("rptCellFmtModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptCellFmtModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card cf-modal-card">
        <div class="modal-head">
          <h3>单元格格式</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="cfClose" title="关闭">✕</button>
        </div>
        <div class="cf-tabs" id="cfTabs">
          <button type="button" class="cf-tab-btn" data-cf-tab="number">数字</button>
          <button type="button" class="cf-tab-btn" data-cf-tab="align">对齐</button>
          <button type="button" class="cf-tab-btn" data-cf-tab="font">字体</button>
          <button type="button" class="cf-tab-btn" data-cf-tab="border">边框</button>
          <button type="button" class="cf-tab-btn" data-cf-tab="pattern">图案</button>
          <button type="button" class="cf-tab-btn" data-cf-tab="protect">保护</button>
        </div>
        <div class="cf-body-wrap">
          <div class="cf-pane-box" id="cfPaneHost"></div>
        </div>
        <div class="cf-foot">
          <span class="cf-foot-hint mono">${colToLetters(c1)}${r1 + 1}${r2 > r1 || c2 > c1 ? `:${colToLetters(c2)}${r2 + 1}` : ""}</span>
          <div class="cf-foot-acts">
            <button type="button" class="btn btn-primary" id="cfOk">确定</button>
            <button type="button" class="btn" id="cfCancel">取消</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#cfClose").onclick = close;
    mask.querySelector("#cfCancel").onclick = close;

    const host = mask.querySelector("#cfPaneHost");

    const renderActivePane = () => {
      mask.querySelectorAll("[data-cf-tab]").forEach((b) => b.classList.toggle("active", b.dataset.cfTab === state.tab));

      // ==================== 1. 数字 ====================
      if (state.tab === "number") {
        const sampleDisp = this._formatCellDisplayPreview(sampleRaw, state.format);
        const catHtml = NUM_CATS.map(([id, lbl]) => `<button type="button" class="cf-cat-item ${activeCat === id ? "active" : ""}" data-cf-cat="${id}">${lbl}</button>`).join("");

        let rightCtrl = "";
        if (activeCat === "general") {
          rightCtrl = `<div style="font-size:12px;color:var(--text-secondary);line-height:1.6;">常规单元格格式不包含任何特定的数字格式。</div>`;
        } else if (activeCat === "number") {
          const decMatch = state.format.match(/number(\d)|\.?(0+)$/);
          const dec = state.format === "int" || state.format === "number0" ? 0 : (decMatch ? Number(decMatch[1] ?? (decMatch[2] || "").length) : 2);
          const useSep = state.format.startsWith("number") || state.format === "int" || state.format.includes("#,##");
          rightCtrl = `
            <div class="cf-opt-row">
              <label class="cf-lbl">小数位数</label>
              <input type="number" class="ctrl-input mono" id="cfNumDec" value="${Math.min(6, Math.max(0, dec))}" min="0" max="6" style="width:82px;height:26px;" />
            </div>
            <label class="cf-check-row"><input type="checkbox" id="cfNumSep" ${useSep ? "checked" : ""} /> 使用千位分隔符 (,)</label>`;
        } else if (activeCat === "currency" || activeCat === "accounting") {
          const symMatch = state.format.match(/^([¥$€£])/);
          const sym = symMatch ? symMatch[1] : "¥";
          const decM = state.format.match(/\.(0+)/);
          const dec = state.format === "currency" || state.format === "accounting" ? 2 : (decM ? decM[1].length : 2);
          rightCtrl = `
            <div class="cf-opt-row">
              <label class="cf-lbl">小数位数</label>
              <input type="number" class="ctrl-input mono" id="cfCurDec" value="${dec}" min="0" max="4" style="width:82px;height:26px;" />
            </div>
            <div class="cf-opt-row">
              <label class="cf-lbl">货币符号</label>
              <select class="ctrl-select" id="cfCurSym" style="width:140px;height:26px;">
                <option value="¥" ${sym === "¥" ? "selected" : ""}>¥ 人民币</option>
                <option value="$" ${sym === "$" ? "selected" : ""}>$ 美元</option>
                <option value="€" ${sym === "€" ? "selected" : ""}>€ 欧元</option>
                <option value="£" ${sym === "£" ? "selected" : ""}>£ 英镑</option>
              </select>
            </div>`;
        } else if (activeCat === "date") {
          const datePresets = [
            ["date", "2026-11-30"],
            ["yyyy/mm/dd", "2026/11/30"],
            ["yyyy年mm月dd日", "2026年11月30日"],
            ["mm月dd日", "11月30日"],
            ["yyyy-mm", "2026-11"],
          ];
          rightCtrl = `<div class="cf-sec-title">类型</div><div class="cf-opt-list">${datePresets
            .map(([f, lbl]) => `<button type="button" class="cf-cat-item ${state.format === f ? "active" : ""}" data-cf-preset="${f}">${lbl}</button>`)
            .join("")}</div>`;
        } else if (activeCat === "time") {
          const timePresets = [
            ["time", "12:30:00"],
            ["hh:mm", "12:30"],
            ["hh时mm分ss秒", "12时30分00秒"],
          ];
          rightCtrl = `<div class="cf-sec-title">类型</div><div class="cf-opt-list">${timePresets
            .map(([f, lbl]) => `<button type="button" class="cf-cat-item ${state.format === f ? "active" : ""}" data-cf-preset="${f}">${lbl}</button>`)
            .join("")}</div>`;
        } else if (activeCat === "percent") {
          const decM = state.format.match(/\.(0+)%/);
          const dec = state.format === "percent" ? 2 : (decM ? decM[1].length : 2);
          rightCtrl = `
            <div class="cf-opt-row">
              <label class="cf-lbl">小数位数</label>
              <input type="number" class="ctrl-input mono" id="cfPctDec" value="${dec}" min="0" max="4" style="width:82px;height:26px;" />
            </div>`;
        } else if (activeCat === "fraction") {
          rightCtrl = `<div class="cf-opt-list"><button type="button" class="cf-cat-item active" data-cf-preset="fraction">分母为两位数 (21/25)</button></div>`;
        } else if (activeCat === "scientific") {
          const decM = state.format.match(/\.(0+)E/i);
          const dec = state.format === "scientific" ? 2 : (decM ? decM[1].length : 2);
          rightCtrl = `
            <div class="cf-opt-row">
              <label class="cf-lbl">小数位数</label>
              <input type="number" class="ctrl-input mono" id="cfSciDec" value="${dec}" min="0" max="4" style="width:82px;height:26px;" />
            </div>`;
        } else if (activeCat === "text") {
          rightCtrl = `<div style="font-size:12px;color:var(--text-secondary);line-height:1.6;">按纯文本原样显示，单元格内的数字不再做数值化转换。</div>`;
        } else if (activeCat === "special") {
          const spPresets = [
            ["special_rmb", "中文大写金额（壹仟贰佰元整）"],
            ["special_zip", "邮政编码（6 位补零）"],
          ];
          rightCtrl = `<div class="cf-sec-title">类型</div><div class="cf-opt-list">${spPresets
            .map(([f, lbl]) => `<button type="button" class="cf-cat-item ${state.format === f ? "active" : ""}" data-cf-preset="${f}">${lbl}</button>`)
            .join("")}</div>`;
        } else {
          const customPresets = [
            "0.00",
            "#,##0.00",
            '0.0"万元"',
            '#,##0.00"元"',
            "0.0%",
            "yyyy-mm-dd",
          ];
          rightCtrl = `
            <div class="cf-opt-row">
              <label class="cf-lbl">类型</label>
              <input class="ctrl-input mono" id="cfCustomInp" value="${String(state.format).replace(/"/g, "&quot;")}" style="flex:1;height:26px;" />
            </div>
            <div class="cf-opt-list">${customPresets
              .map((f) => `<button type="button" class="cf-cat-item mono ${state.format === f ? "active" : ""}" data-cf-preset="${f.replace(/"/g, "&quot;")}">${f}</button>`)
              .join("")}</div>`;
        }

        host.innerHTML = `
          <div class="cf-num-grid">
            <div>
              <div class="cf-sec-title">分类(C)</div>
              <div class="cf-cat-list">${catHtml}</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              <div>
                <div class="cf-sec-title">示例</div>
                <div class="cf-sample-box mono" id="cfNumSample">${String(sampleDisp).replace(/</g, "&lt;")}</div>
              </div>
              ${rightCtrl}
            </div>
          </div>`;

        host.querySelectorAll("[data-cf-cat]").forEach((btn) => {
          btn.onclick = () => {
            activeCat = btn.dataset.cfCat;
            const defaults = {
              general: "general",
              number: "number2",
              currency: "currency",
              accounting: "accounting",
              date: "date",
              time: "time",
              percent: "percent",
              fraction: "fraction",
              scientific: "scientific",
              text: "text",
              special: "special_rmb",
              custom: state.format === "general" ? '0.0"万元"' : state.format,
            };
            state.format = defaults[activeCat] || "general";
            renderActivePane();
          };
        });
        host.querySelectorAll("[data-cf-preset]").forEach((btn) => {
          btn.onclick = () => { state.format = btn.dataset.cfPreset; renderActivePane(); };
        });
        const updateSample = () => {
          const el = host.querySelector("#cfNumSample");
          if (el) el.textContent = this._formatCellDisplayPreview(sampleRaw, state.format);
        };
        const syncNum = () => {
          const d = Math.min(6, Math.max(0, Number(host.querySelector("#cfNumDec").value) || 0));
          const sep = host.querySelector("#cfNumSep").checked;
          if (sep && d <= 4) state.format = `number${d}`;
          else state.format = `${sep ? "#,##" : ""}0${d > 0 ? "." + "0".repeat(d) : ""}`;
          updateSample();
        };
        host.querySelector("#cfNumDec")?.addEventListener("input", syncNum);
        host.querySelector("#cfNumSep")?.addEventListener("change", syncNum);
        const syncCur = () => {
          const d = Math.min(4, Math.max(0, Number(host.querySelector("#cfCurDec").value) || 0));
          const sym = host.querySelector("#cfCurSym").value;
          const sp = activeCat === "accounting" ? " " : "";
          if (sym === "¥" && d === 2) state.format = activeCat === "accounting" ? "accounting" : "currency";
          else state.format = `${sym}${sp}#,##0${d > 0 ? "." + "0".repeat(d) : ""}`;
          updateSample();
        };
        host.querySelector("#cfCurDec")?.addEventListener("input", syncCur);
        host.querySelector("#cfCurSym")?.addEventListener("change", syncCur);
        host.querySelector("#cfPctDec")?.addEventListener("input", (e) => {
          const d = Math.min(4, Math.max(0, Number(e.target.value) || 0));
          state.format = d === 2 ? "percent" : `0${d > 0 ? "." + "0".repeat(d) : ""}%`;
          updateSample();
        });
        host.querySelector("#cfSciDec")?.addEventListener("input", (e) => {
          const d = Math.min(4, Math.max(0, Number(e.target.value) || 0));
          state.format = d === 2 ? "scientific" : `0${d > 0 ? "." + "0".repeat(d) : ""}E+00`;
          updateSample();
        });
        host.querySelector("#cfCustomInp")?.addEventListener("input", (e) => {
          state.format = e.target.value.trim() || "general";
          updateSample();
        });
        return;
      }

      // ==================== 2. 对齐 ====================
      if (state.tab === "align") {
        const multi = r2 > r1 || c2 > c1;
        host.innerHTML = `
          <div style="display:grid;grid-template-columns:1.25fr 1fr;gap:14px;flex:1;">
            <div style="display:flex;flex-direction:column;gap:10px;">
              <div class="cf-sec-title">文本对齐方式</div>
              <div class="cf-opt-row">
                <label class="cf-lbl">水平对齐</label>
                <select class="ctrl-select" id="cfAlH" style="flex:1;height:26px;">
                  <option value="left" ${state.align === "left" ? "selected" : ""}>靠左</option>
                  <option value="center" ${state.align === "center" ? "selected" : ""}>居中</option>
                  <option value="right" ${state.align === "right" ? "selected" : ""}>靠右</option>
                </select>
              </div>
              <div class="cf-opt-row">
                <label class="cf-lbl">垂直对齐</label>
                <select class="ctrl-select" id="cfAlV" style="flex:1;height:26px;">
                  <option value="top" ${state.valign === "top" ? "selected" : ""}>靠上</option>
                  <option value="middle" ${state.valign === "middle" ? "selected" : ""}>居中</option>
                  <option value="bottom" ${state.valign === "bottom" ? "selected" : ""}>靠下</option>
                </select>
              </div>
              <div class="cf-opt-row">
                <label class="cf-lbl">左缩进</label>
                <input type="number" class="ctrl-input mono" id="cfIndent" value="${state.indent}" min="0" max="8" style="width:82px;height:26px;" />
              </div>
              <div class="cf-sec-title" style="margin-top:6px;">文本控制</div>
              <label class="cf-check-row"><input type="checkbox" id="cfWrap" ${state.wrap ? "checked" : ""} /> 自动换行(W)</label>
              <label class="cf-check-row"><input type="checkbox" id="cfShrink" ${state.shrinkToFit ? "checked" : ""} /> 缩小字体填充</label>
              <label class="cf-check-row" style="${!multi && !state.mergeSel ? "opacity:0.5;" : ""}"><input type="checkbox" id="cfMerge" ${state.mergeSel ? "checked" : ""} ${!multi && !state.mergeSel ? "disabled" : ""} /> 合并单元格(M)</label>
            </div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              <div class="cf-sec-title">文字方向</div>
              <select class="ctrl-select" id="cfRot" style="height:26px;">
                <option value="" ${!state.textRotate ? "selected" : ""}>水平 (0°)</option>
                <option value="vertical" ${state.textRotate === "vertical" ? "selected" : ""}>竖排文字</option>
                <option value="45" ${state.textRotate === "45" ? "selected" : ""}>逆时针 45°</option>
                <option value="-45" ${state.textRotate === "-45" ? "selected" : ""}>顺时针 -45°</option>
                <option value="90" ${state.textRotate === "90" ? "selected" : ""}>逆时针 90°</option>
              </select>
              <div class="cf-sample-box" style="height:124px;">
                <span id="cfDirPreview" style="display:inline-block;transition:transform .15s;">文本方向</span>
              </div>
            </div>
          </div>`;
        const syncDir = () => {
          const el = host.querySelector("#cfDirPreview");
          if (!el) return;
          el.style.writingMode = state.textRotate === "vertical" ? "vertical-rl" : "";
          el.style.transform = ["45", "-45", "90"].includes(state.textRotate) ? `rotate(${-Number(state.textRotate)}deg)` : "";
        };
        syncDir();
        host.querySelector("#cfAlH").onchange = (e) => { state.align = e.target.value; };
        host.querySelector("#cfAlV").onchange = (e) => { state.valign = e.target.value; };
        host.querySelector("#cfIndent").oninput = (e) => { state.indent = Math.max(0, Math.min(8, Number(e.target.value) || 0)); };
        host.querySelector("#cfWrap").onchange = (e) => { state.wrap = e.target.checked; };
        host.querySelector("#cfShrink").onchange = (e) => { state.shrinkToFit = e.target.checked; };
        host.querySelector("#cfMerge").onchange = (e) => { state.mergeSel = e.target.checked; };
        host.querySelector("#cfRot").onchange = (e) => { state.textRotate = e.target.value; syncDir(); };
        return;
      }

      // ==================== 3. 字体 ====================
      if (state.tab === "font") {
        const styleKey = state.bold && state.italic ? "bi" : state.bold ? "b" : state.italic ? "i" : "n";
        host.innerHTML = `
          <div class="cf-font-cols">
            <div>
              <div class="cf-sec-title">字体(F)</div>
              <div class="cf-font-list">${FONTS.map(([v, lbl]) => `<button type="button" class="cf-cat-item ${state.fontFamily === v ? "active" : ""}" data-cf-font="${v.replace(/"/g, "&quot;")}" style="${v ? `font-family:${v};` : ""}">${lbl}</button>`).join("")}</div>
            </div>
            <div>
              <div class="cf-sec-title">字形(O)</div>
              <div class="cf-font-list">
                <button type="button" class="cf-cat-item ${styleKey === "n" ? "active" : ""}" data-cf-fstyle="n">常规</button>
                <button type="button" class="cf-cat-item ${styleKey === "i" ? "active" : ""}" data-cf-fstyle="i" style="font-style:italic;">倾斜</button>
                <button type="button" class="cf-cat-item ${styleKey === "b" ? "active" : ""}" data-cf-fstyle="b" style="font-weight:700;">加粗</button>
                <button type="button" class="cf-cat-item ${styleKey === "bi" ? "active" : ""}" data-cf-fstyle="bi" style="font-weight:700;font-style:italic;">加粗倾斜</button>
              </div>
            </div>
            <div>
              <div class="cf-sec-title">字号(S)</div>
              <div class="cf-font-list mono">${SIZES.map((s) => `<button type="button" class="cf-cat-item ${state.fontSize === s ? "active" : ""}" data-cf-fsize="${s}">${s}</button>`).join("")}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
            <div class="cf-opt-row">
              <label class="cf-lbl" style="width:auto;">颜色</label>
              <input type="color" id="cfFontColor" value="${state.color}" style="width:36px;height:24px;border:1px solid var(--border-color);border-radius:4px;padding:1px;background:var(--bg-surface);" />
            </div>
            <label class="cf-check-row"><input type="checkbox" id="cfFontU" ${state.underline ? "checked" : ""} /> 下划线</label>
            <label class="cf-check-row"><input type="checkbox" id="cfFontS" ${state.strike ? "checked" : ""} /> 删除线</label>
          </div>
          <div>
            <div class="cf-sec-title">预览</div>
            <div class="cf-sample-box" id="cfFontSample">AaBbCc 1234 汉字示例</div>
          </div>`;

        const syncFontPrev = () => {
          const el = host.querySelector("#cfFontSample");
          if (!el) return;
          el.style.fontFamily = state.fontFamily || "";
          el.style.fontSize = `${Math.min(28, state.fontSize)}px`;
          el.style.fontWeight = state.bold ? "700" : "400";
          el.style.fontStyle = state.italic ? "italic" : "normal";
          el.style.color = state.colorTouched ? state.color : "var(--text-primary)";
          const decos = [];
          if (state.underline) decos.push("underline");
          if (state.strike) decos.push("line-through");
          el.style.textDecoration = decos.join(" ") || "none";
        };
        syncFontPrev();
        host.querySelectorAll("[data-cf-font]").forEach((b) => { b.onclick = () => { state.fontFamily = b.dataset.cfFont; renderActivePane(); }; });
        host.querySelectorAll("[data-cf-fstyle]").forEach((b) => {
          b.onclick = () => {
            const v = b.dataset.cfFstyle;
            state.bold = v === "b" || v === "bi";
            state.italic = v === "i" || v === "bi";
            renderActivePane();
          };
        });
        host.querySelectorAll("[data-cf-fsize]").forEach((b) => { b.onclick = () => { state.fontSize = Number(b.dataset.cfFsize); renderActivePane(); }; });
        host.querySelector("#cfFontColor").oninput = (e) => { state.color = e.target.value; state.colorTouched = true; syncFontPrev(); };
        host.querySelector("#cfFontU").onchange = (e) => { state.underline = e.target.checked; syncFontPrev(); };
        host.querySelector("#cfFontS").onchange = (e) => { state.strike = e.target.checked; syncFontPrev(); };
        return;
      }

      // ==================== 4. 边框 ====================
      if (state.tab === "border") {
        const sideRule = (v) =>
          v === "double" ? `3px double ${state.borderColor}` :
          v === "thick" ? `2px solid ${state.borderColor}` :
          v === "dashed" ? `1px dashed ${state.borderColor}` :
          v ? `1px solid ${state.borderColor}` : "none";
        const cellBdrCss = [
          `border-top:${sideRule(state.bTop)}`,
          `border-bottom:${sideRule(state.bBottom)}`,
          `border-left:${sideRule(state.bLeft)}`,
          `border-right:${sideRule(state.bRight)}`,
          `--cf-bcol:${state.borderColor}`,
        ].join(";");

        host.innerHTML = `
          <div class="cf-border-grid">
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div class="cf-sec-title">线条样式</div>
              <div class="cf-opt-list" style="max-height:150px;">
                <button type="button" class="cf-line-item ${state.borderStyle === "thin" ? "active" : ""}" data-cf-ls="thin"><span>细实线</span><span class="cf-line-demo" style="border-top-width:1px;"></span></button>
                <button type="button" class="cf-line-item ${state.borderStyle === "dashed" ? "active" : ""}" data-cf-ls="dashed"><span>虚线</span><span class="cf-line-demo" style="border-top:1px dashed var(--text-primary);"></span></button>
                <button type="button" class="cf-line-item ${state.borderStyle === "thick" ? "active" : ""}" data-cf-ls="thick"><span>粗实线</span><span class="cf-line-demo" style="border-top-width:2px;"></span></button>
                <button type="button" class="cf-line-item ${state.borderStyle === "double" ? "active" : ""}" data-cf-ls="double"><span>双线</span><span class="cf-line-demo" style="border-top:3px double var(--text-primary);"></span></button>
              </div>
              <div class="cf-opt-row">
                <label class="cf-lbl" style="width:52px;">颜色</label>
                <input type="color" id="cfBdrColor" value="${state.borderColor}" style="width:42px;height:24px;border:1px solid var(--border-color);border-radius:4px;padding:1px;background:var(--bg-surface);" />
              </div>
            </div>
            <div class="cf-border-preview-wrap">
              <div class="cf-sec-title" style="align-self:flex-start;">预置与边框开关</div>
              <div class="cf-side-btns">
                <button type="button" class="cf-side-btn" data-cf-bpre="none">无</button>
                <button type="button" class="cf-side-btn" data-cf-bpre="all">外边框</button>
                <button type="button" class="cf-side-btn" data-cf-bpre="doubleBottom">财务双底线</button>
              </div>
              <div class="cf-border-canvas">
                <div class="cf-border-cell ${state.diagonal ? "has-diag" : ""}" style="${cellBdrCss}">文本</div>
              </div>
              <div class="cf-side-btns">
                <button type="button" class="cf-side-btn ${state.bTop ? "active" : ""}" data-cf-side="bTop">上框线</button>
                <button type="button" class="cf-side-btn ${state.bBottom ? "active" : ""}" data-cf-side="bBottom">下框线</button>
                <button type="button" class="cf-side-btn ${state.bLeft ? "active" : ""}" data-cf-side="bLeft">左框线</button>
                <button type="button" class="cf-side-btn ${state.bRight ? "active" : ""}" data-cf-side="bRight">右框线</button>
                <button type="button" class="cf-side-btn ${state.diagonal ? "active" : ""}" data-cf-side="diagonal">斜线</button>
              </div>
            </div>
          </div>`;

        host.querySelectorAll("[data-cf-ls]").forEach((b) => { b.onclick = () => { state.borderStyle = b.dataset.cfLs; renderActivePane(); }; });
        host.querySelector("#cfBdrColor").oninput = (e) => { state.borderColor = e.target.value; renderActivePane(); };
        host.querySelectorAll("[data-cf-bpre]").forEach((b) => {
          b.onclick = () => {
            const p = b.dataset.cfBpre;
            if (p === "none") { state.bTop = ""; state.bBottom = ""; state.bLeft = ""; state.bRight = ""; state.diagonal = false; }
            else if (p === "all") { state.bTop = state.borderStyle; state.bBottom = state.borderStyle; state.bLeft = state.borderStyle; state.bRight = state.borderStyle; }
            else if (p === "doubleBottom") { state.bTop = "thin"; state.bLeft = "thin"; state.bRight = "thin"; state.bBottom = "double"; }
            renderActivePane();
          };
        });
        host.querySelectorAll("[data-cf-side]").forEach((b) => {
          b.onclick = () => {
            const k = b.dataset.cfSide;
            if (k === "diagonal") state.diagonal = !state.diagonal;
            else state[k] = state[k] ? "" : state.borderStyle;
            renderActivePane();
          };
        });
        return;
      }

      // ==================== 5. 图案 ====================
      if (state.tab === "pattern") {
        const bgPreview = this._buildPatternBgCss(state.bg, state.pattern, state.patternColor);
        const bgSize = state.pattern === "dots" ? "background-size:8px 8px;" : "";
        host.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <div class="cf-sec-title" style="margin:0;">单元格底色</div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="btn btn-xs" id="cfNoFill">无颜色</button>
              <input type="color" id="cfBgPick" value="${state.bg || "#FFFFFF"}" style="width:32px;height:22px;border:1px solid var(--border-color);border-radius:4px;padding:1px;background:var(--bg-surface);" />
            </div>
          </div>
          <div class="cf-color-grid">
            ${PALETTE_COLORS.map((hex) => `<button type="button" class="cf-swatch ${state.bg.toUpperCase() === hex ? "active" : ""}" data-cf-bg="${hex}" style="background:${hex};" title="${hex}"></button>`).join("")}
          </div>
          <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:center;margin-top:4px;">
            <div class="cf-opt-row">
              <label class="cf-lbl" style="width:62px;">图案样式</label>
              <select class="ctrl-select" id="cfPatSel" style="flex:1;height:26px;">
                <option value="none" ${state.pattern === "none" ? "selected" : ""}>无图案</option>
                <option value="diag" ${state.pattern === "diag" ? "selected" : ""}>细斜线</option>
                <option value="rdiag" ${state.pattern === "rdiag" ? "selected" : ""}>反斜线</option>
                <option value="grid" ${state.pattern === "grid" ? "selected" : ""}>斜网格</option>
                <option value="dots" ${state.pattern === "dots" ? "selected" : ""}>点阵</option>
                <option value="horiz" ${state.pattern === "horiz" ? "selected" : ""}>水平条纹</option>
                <option value="vert" ${state.pattern === "vert" ? "selected" : ""}>垂直条纹</option>
              </select>
            </div>
            <div class="cf-opt-row">
              <label class="cf-lbl" style="width:52px;">图案色</label>
              <input type="color" id="cfPatCol" value="${state.patternColor}" style="width:36px;height:26px;border:1px solid var(--border-color);border-radius:4px;padding:1px;background:var(--bg-surface);" />
            </div>
          </div>
          <div>
            <div class="cf-sec-title">示例</div>
            <div class="cf-pattern-sample" style="${bgPreview ? `background:${bgPreview};${bgSize}` : ""}"></div>
          </div>`;

        host.querySelector("#cfNoFill").onclick = () => { state.bg = ""; renderActivePane(); };
        host.querySelector("#cfBgPick").oninput = (e) => { state.bg = e.target.value; renderActivePane(); };
        host.querySelectorAll("[data-cf-bg]").forEach((b) => { b.onclick = () => { state.bg = b.dataset.cfBg; renderActivePane(); }; });
        host.querySelector("#cfPatSel").onchange = (e) => { state.pattern = e.target.value; renderActivePane(); };
        host.querySelector("#cfPatCol").oninput = (e) => { state.patternColor = e.target.value; renderActivePane(); };
        return;
      }

      // ==================== 6. 保护 ====================
      host.innerHTML = `
        <div class="cf-sec-title">单元格保护</div>
        <label class="cf-check-row"><input type="checkbox" id="cfLocked" ${state.locked ? "checked" : ""} /> 锁定单元格（独立禁止修改）</label>
        <label class="cf-check-row"><input type="checkbox" id="cfUnlocked" ${state.unlocked ? "checked" : ""} /> 允许保护态编辑（开启整表「保护表格」时作为可填报白名单）</label>
        <label class="cf-check-row"><input type="checkbox" id="cfHiddenF" ${state.hiddenFormula ? "checked" : ""} /> 隐藏公式（预览与编辑栏不显示公式源码）</label>`;
      host.querySelector("#cfLocked").onchange = (e) => { state.locked = e.target.checked; };
      host.querySelector("#cfUnlocked").onchange = (e) => { state.unlocked = e.target.checked; };
      host.querySelector("#cfHiddenF").onchange = (e) => { state.hiddenFormula = e.target.checked; };
    };

    mask.querySelectorAll("[data-cf-tab]").forEach((btn) => {
      btn.onclick = () => { state.tab = btn.dataset.cfTab; renderActivePane(); };
    });

    mask.querySelector("#cfOk").onclick = () => {
      const anySide = Boolean(state.bTop || state.bBottom || state.bLeft || state.bRight);
      const patch = {
        format: state.format,
        align: state.align,
        valign: state.valign,
        indent: state.indent,
        wrap: state.wrap,
        shrinkToFit: state.shrinkToFit,
        textRotate: state.textRotate,
        fontFamily: state.fontFamily,
        fontSize: state.fontSize,
        bold: state.bold,
        italic: state.italic,
        underline: state.underline,
        strike: state.strike,
        border: false,
        borderColor: state.borderColor,
        borderTop: state.bTop,
        borderBottom: state.bBottom,
        borderLeft: state.bLeft,
        borderRight: state.bRight,
        diagonal: state.diagonal,
        bg: state.bg,
        pattern: state.pattern === "none" ? "" : state.pattern,
        patternColor: state.pattern === "none" ? "" : state.patternColor,
        locked: state.locked,
        unlocked: state.unlocked,
        hiddenFormula: state.hiddenFormula,
      };
      if (state.colorTouched) patch.color = state.color;
      if (anySide && state.bTop === "thin" && state.bBottom === "thin" && state.bLeft === "thin" && state.bRight === "thin") {
        patch.border = true;
      }
      this.applyStyle(patch);
      if (r2 > r1 || c2 > c1) {
        const alreadyMerged = (this.sheet.merges || []).some((m) => m.r1 === r1 && m.c1 === c1 && m.r2 === r2 && m.c2 === c2);
        if (state.mergeSel && !alreadyMerged) this.mergeSelection();
        else if (!state.mergeSel && alreadyMerged) this.unmergeSelection();
      }
      close();
    };

    renderActivePane();
  }

  /** Excel 式「插入已复制的行」：在指定行前先插入 N 行再粘贴，不覆盖现有数据 */
  _insertCopiedRows(atRow) {
    if (!this.sheet || !this.clipboard) return;
    const clip = this.clipboard;
    const cnt = Math.max(1, clip.rows || 1);
    this.insertRows(atRow, cnt);
    this.sel = { r1: atRow, c1: 0, r2: atRow + cnt - 1, c2: (this.sheet.cols || 10) - 1 };
    this._applyStructuredRangePaste(clip, "all");
    showToast(`已插入并粘贴 ${cnt} 行`, "ok");
  }

  /** Excel 式「插入已复制的列」：在指定列前先插入 N 列再粘贴，不覆盖现有数据 */
  _insertCopiedCols(atCol) {
    if (!this.sheet || !this.clipboard) return;
    const clip = this.clipboard;
    const cnt = Math.max(1, clip.cols || 1);
    this.insertCols(atCol, cnt);
    this.sel = { r1: 0, c1: atCol, r2: (this.sheet.rows || 14) - 1, c2: atCol + cnt - 1 };
    this._applyStructuredRangePaste(clip, "all");
    showToast(`已插入并粘贴 ${cnt} 列`, "ok");
  }

  /** 自适应选中行的最佳行高（支持自动换行按当前列宽估算真实折行行数） */
  _autoFitRows(r1, r2) {
    if (!this.sheet) return;
    this.snapshot();
    this.sheet.rowHeights = this.sheet.rowHeights || {};
    const cols = this.sheet.cols || 10;
    const colWidths = this.sheet.colWidths || {};
    for (let rr = r1; rr <= r2; rr++) {
      let maxH = 26;
      for (let c = 0; c < cols; c++) {
        const cell = (this.sheet.cells || {})[`${rr},${c}`];
        if (!cell) continue;
        let rawVal = cell.value ?? "";
        if (typeof rawVal === "string" && rawVal.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(rawVal)) {
          try {
            const ev = this._evalDesignStaticFormula(rawVal);
            if (ev !== null && ev !== undefined && ev !== "") rawVal = ev;
          } catch { /* ignore */ }
        }
        const val = this._formatCellDisplayPreview(rawVal, cell.style?.format);
        const sz = Number(cell.style?.fontSize || 12);
        const colW = Math.max(40, Number(colWidths[String(c)] || 100) - 12);
        let totalLines = 0;
        for (const para of String(val).split("\n")) {
          if (!cell.style?.wrap) {
            totalLines += 1;
          } else {
            let units = 0;
            for (const ch of para) units += ch.charCodeAt(0) > 255 ? 1.05 : 0.6;
            const pxLen = units * sz;
            totalLines += Math.max(1, Math.ceil(pxLen / colW));
          }
        }
        maxH = Math.max(maxH, Math.ceil(Math.max(1, totalLines) * (sz * 1.45) + 10));
      }
      this.sheet.rowHeights[String(rr)] = Math.min(240, maxH);
    }
    this.renderGrid();
  }

  /** 自适应选中列的最佳列宽（使用公式求值与格式化文本，自动跳过跨列合并标题格避免撑爆首列） */
  _autoFitCols(c1, c2) {
    if (!this.sheet) return;
    this.snapshot();
    this.sheet.colWidths = this.sheet.colWidths || {};
    const rows = this.sheet.rows || 14;
    const merges = this.sheet.merges || [];
    for (let cc = c1; cc <= c2; cc++) {
      let maxW = 58;
      for (let r = 0; r < rows; r++) {
        const cell = (this.sheet.cells || {})[`${r},${cc}`];
        if (!cell) continue;
        // 跳过跨多列合并的大标题格，避免把第一列撑到 360px
        const sp = merges.find((m) => m.r1 === r && m.c1 === cc && m.c2 > m.c1);
        if (sp) continue;
        let rawVal = cell.value ?? "";
        if (typeof rawVal === "string" && rawVal.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(rawVal)) {
          try {
            const ev = this._evalDesignStaticFormula(rawVal);
            if (ev !== null && ev !== undefined && ev !== "") rawVal = ev;
          } catch { /* ignore */ }
        }
        const val = this._formatCellDisplayPreview(rawVal, cell.style?.format);
        if (!val) continue;
        const sz = Number(cell.style?.fontSize || 12);
        for (const line of String(val).split("\n")) {
          let units = 0;
          for (const ch of line) units += ch.charCodeAt(0) > 255 ? 1.05 : 0.6;
          maxW = Math.max(maxW, Math.ceil(units * sz + 22));
        }
      }
      this.sheet.colWidths[String(cc)] = Math.min(360, maxW);
    }
    this.renderGrid();
  }

  showContextMenu(clientX, clientY, zone = "cell") {
    const menu = document.getElementById("rptContextMenu");
    if (!menu || !this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const rowCnt = r2 - r1 + 1;
    const colCnt = c2 - c1 + 1;
    const hasClip = Boolean(this.clipboard);
    const multi = r2 > r1 || c2 > c1;
    const curCell = this.getCell(r1, c1);
    const dsList = this.ctx.getDatasets();
    const sampleDs = dsList[0] ? `${dsList[0].code}.${(dsList[0].fields || ["id"])[0]}` : "dispatch.dispatch_no";

    let items = [];
    if (zone === "row") {
      // 【套 1】WPS 风格选中行右键菜单（顶部剪贴板条 + 联动迷你工具条 + 内嵌计数插行 + 并排行高 + 行统计）
      items = [
        { ico: "delete", id: "delRow", label: "删除(D)", danger: true },
        { ico: "hide", id: "hideRow", label: "隐藏(H)" },
        { ico: "unhide", id: "unhideRowRange", label: "取消隐藏(U)" },
        { sep: true },
        { inlineNum: true, ico: "insRow", id: "insRowAboveCustom", label: "在上方插入行(I)", defVal: rowCnt },
        { inlineNum: true, ico: "insRow", id: "insRowBelowCustom", label: "在下方插入行(R)", defVal: rowCnt },
        {
          split: [
            { ico: "size", id: "setRowH", label: "行高(R)..." },
            { ico: "autofit", id: "autoFitRow", label: "最适合的行高" },
          ],
        },
        { ico: "stats", id: "rowStats", label: "行统计(L)" },
        { sep: true },
        {
          ico: "clear",
          id: "clearVal",
          label: "清除内容(N)",
          children: [
            { id: "clearVal", label: "清除内容", kbd: "Del" },
            { id: "clearStyle", label: "清除格式" },
            { sep: true },
            { id: "clearAll", label: "全部清除", danger: true },
          ],
        },
        { ico: "brush", id: "formatPainter", label: "格式刷(O)" },
        { ico: "format", id: "openCellFormat", label: "设置单元格格式(F)...", kbd: "Ctrl+1" },
        ...(String(curCell?.value ?? "").trim().startsWith("=") ? [{ ico: "format", id: "evalFormula", label: "公式求值检查..." }] : []),
        { ico: "format", id: "addWatch", label: "添加至监视窗口" },
        { ico: "format", id: "openRichText", label: "局部富文本编辑..." },
        { ico: "format", id: "openPyFormula", label: "Python 语句公式 (=PY)..." },
        { ico: "format", id: "openPyFormulaAi", label: "✦ AI 生成 Python 公式..." },
        { ico: "table", id: "copySelMarkdown", label: "复制选区为 Markdown" },
        {
          ico: "table",
          label: "分组、分页与冻结",
          children: [
            { id: "insCopiedRows", label: "插入已复制的行", disabled: !hasClip },
            { sep: true },
            { id: "groupRows", label: "创建行折叠组" },
            { id: "ungroupRows", label: "取消行折叠组" },
            { sep: true },
            { id: "togglePageBreak", label: "切换此行后强制分页" },
            { id: "setRepeatHdrRow", label: `设前 ${r2 + 1} 行为重复表头` },
            { id: "freezeAboveRow", label: `冻结第 ${r1 + 1} 行上方` },
            { id: "unhideAll", label: "显示全部隐藏行列" },
          ],
        },
        { ico: "imgOut", id: "exportSelPng", label: "输出所选区域为图片" },
      ];
    } else if (zone === "col") {
      // 【套 2】WPS 风格选中列右键菜单（1:1 对齐 WPS 选中列体验：内嵌计数左/右插列 + 列宽并排行 + 列统计 + 导图）
      items = [
        { ico: "delete", id: "delCol", label: "删除(D)", danger: true },
        { ico: "hide", id: "hideCol", label: "隐藏(H)" },
        { ico: "unhide", id: "unhideColRange", label: "取消隐藏(U)" },
        { sep: true },
        { inlineNum: true, ico: "insCol", id: "insColLeftCustom", label: "在左侧插入列(I)", defVal: colCnt },
        { inlineNum: true, ico: "insCol", id: "insColRightCustom", label: "在右侧插入列(R)", defVal: colCnt },
        {
          split: [
            { ico: "size", id: "setColW", label: "列宽(W)..." },
            { ico: "autofit", id: "autoFitCol", label: "最适合的列宽" },
          ],
        },
        { ico: "stats", id: "colStats", label: "列统计(L)" },
        { sep: true },
        {
          ico: "clear",
          id: "clearVal",
          label: "清除内容(N)",
          children: [
            { id: "clearVal", label: "清除内容", kbd: "Del" },
            { id: "clearStyle", label: "清除格式" },
            { sep: true },
            { id: "clearAll", label: "全部清除", danger: true },
          ],
        },
        { ico: "brush", id: "formatPainter", label: "格式刷(O)" },
        { ico: "format", id: "openCellFormat", label: "设置单元格格式(F)...", kbd: "Ctrl+1" },
        ...(String(curCell?.value ?? "").trim().startsWith("=") ? [{ ico: "format", id: "evalFormula", label: "公式求值检查..." }] : []),
        { ico: "format", id: "addWatch", label: "添加至监视窗口" },
        { ico: "format", id: "openRichText", label: "局部富文本编辑..." },
        { ico: "format", id: "openPyFormula", label: "Python 语句公式 (=PY)..." },
        { ico: "format", id: "openPyFormulaAi", label: "✦ AI 生成 Python 公式..." },
        { ico: "table", id: "copySelMarkdown", label: "复制选区为 Markdown" },
        {
          ico: "table",
          label: "排序、拆表与冻结",
          children: [
            { id: "insCopiedCols", label: "插入已复制的列", disabled: !hasClip },
            { sep: true },
            { id: "sortColAsc", label: `按 ${colToLetters(c1)} 列升序 (保留表头)` },
            { id: "sortColDesc", label: `按 ${colToLetters(c1)} 列降序 (保留表头)` },
            { sep: true },
            { id: "splitByCol", label: `按 ${colToLetters(c1)} 列拆分为多 Sheet` },
            { id: "textToCols", label: "文本分列..." },
            { sep: true },
            { id: "freezeLeftCol", label: `冻结 ${colToLetters(c1)} 列左侧` },
            { id: "unhideAll", label: "显示全部隐藏行列" },
          ],
        },
        { ico: "imgOut", id: "exportSelPng", label: "输出所选区域为图片" },
      ];
    } else {
      // 【套 3】WPS / Word 风格单元格右键菜单（顶部剪贴板图标行 + 矢量图标分组与级联子菜单 + 联动迷你格式工具条）
      const hasAf = Boolean(this.sheet.autoFilter);
      const hasComment = Boolean((this.sheet.cells || {})[`${r1},${c1}`]?.comment);
      items = [
        {
          ico: "insert",
          label: "插入(I)",
          children: [
            { id: "insRowAbove", label: "上方插入行" },
            { id: "insRowBelow", label: "下方插入行" },
            { id: "insColLeft", label: "左侧插入列" },
            { id: "insColRight", label: "右侧插入列" },
            { sep: true },
            { id: "insImage", label: "插入图片 / 外部资源", kbd: "IMG" },
            { id: "quickSum", label: "自动求和", kbd: "=SUM" },
            { id: "insBarcode", label: t("ctx.insBarcode"), kbd: "SVG" },
            { id: "insQrcode", label: t("ctx.insQrcode"), kbd: "QR" },
            { id: "insSparkline", label: t("ctx.insSparkline"), kbd: "∿" },
            { id: "insBiGauge", label: "插入仪表盘控件", kbd: "BI" },
          ],
        },
        {
          ico: "delete",
          label: "删除(D)",
          children: [
            { id: "delRow", label: `删除选中行 (${rowCnt} 行)`, danger: true },
            { id: "delCol", label: `删除选中列 (${colCnt} 列)`, danger: true },
            { sep: true },
            { id: "dedup", label: "删除重复行", disabled: r2 <= r1 },
          ],
        },
        {
          ico: "select",
          label: "选择与粘贴(L)",
          children: [
            { id: "pasteVal", label: t("ctx.pasteVal") },
            { id: "pasteStyle", label: t("ctx.pasteStyle") },
            { id: "pasteTranspose", label: "转置粘贴 (行列互换)", disabled: !hasClip },
            { sep: true },
            { id: "selectAll", label: "全选工作表", kbd: "Ctrl+A" },
          ],
        },
        {
          ico: "table",
          label: "表格(B)",
          children: [
            { id: "summaryRow", label: "汇总行(T)", kbd: "=SUM" },
            { id: "toggleAutoFilter", label: hasAf ? "关闭自动筛选" : "开启自动筛选" },
            { sep: true },
            { id: "merge", label: "合并居中", disabled: !multi },
            { id: "unmerge", label: "取消合并" },
            { id: "toggleDiagonal", label: "切换斜线表头" },
            { id: "textToCols", label: "文本分列..." },
            { sep: true },
            { id: "freezeHere", label: t("ctx.freezeHere") },
            { id: "freezeTopRow", label: "冻结首行" },
            { id: "freezeFirstCol", label: "冻结首列" },
            { id: "unfreeze", label: t("ctx.unfreeze") },
          ],
        },
        { sep: true },
        {
          ico: "clear",
          id: "clearVal",
          label: "清除内容(N)",
          children: [
            { id: "clearVal", label: "清除内容", kbd: "Del" },
            { id: "clearStyle", label: "清除格式" },
            { id: "clearComment", label: "清除批注" },
            { sep: true },
            { id: "clearAll", label: "全部清除", danger: true },
          ],
        },
        {
          ico: "sort",
          label: "排序(U)",
          children: [
            { id: "sortAsc", label: "选区升序 (A→Z)", disabled: r2 <= r1 },
            { id: "sortDesc", label: "选区降序 (Z→A)", disabled: r2 <= r1 },
            { id: "sortAscHdr", label: "升序 (保留首行表头)", disabled: r2 <= r1 + 1 },
            { id: "sortDescHdr", label: "降序 (保留首行表头)", disabled: r2 <= r1 + 1 },
            { sep: true },
            { id: "multiSort", label: "自定义排序..." },
          ],
        },
        { ico: "comment", id: "editComment", label: hasComment ? "编辑批注(M)" : "插入批注(M)", kbd: "Shift+F2" },
        { ico: "link", id: "openHyperlink", label: "超链接(H)...", kbd: "Ctrl+K" },
        { ico: "brush", id: "formatPainter", label: "格式刷(O)" },
        { ico: "format", id: "openCellFormat", label: "设置单元格格式(F)...", kbd: "Ctrl+1" },
        ...(String(curCell?.value ?? "").trim().startsWith("=") ? [{ ico: "format", id: "evalFormula", label: "公式求值检查..." }] : []),
        { ico: "format", id: "addWatch", label: "添加至监视窗口" },
        { ico: "format", id: "openRichText", label: "局部富文本编辑..." },
        { ico: "format", id: "openPyFormula", label: "Python 语句公式 (=PY)..." },
        { ico: "format", id: "openPyFormulaAi", label: "✦ AI 生成 Python 公式..." },
        { ico: "table", id: "copySelMarkdown", label: "复制选区为 Markdown" },
        {
          ico: "size",
          label: "行高与列宽",
          children: [
            { id: "setRowH", label: "设置行高..." },
            { id: "autoFitRow", label: "最适合的行高" },
            { id: "setColW", label: "设置列宽..." },
            { id: "autoFitCol", label: "最适合的列宽" },
            { sep: true },
            { id: "hideRow", label: "隐藏所选行" },
            { id: "hideCol", label: "隐藏所选列" },
            { id: "unhideAll", label: "显示全部隐藏行列" },
          ],
        },
      ];
    }

    const CTX_ICONS = {
      insert: `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 8v8M8 12h8"/></svg>`,
      delete: `<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>`,
      select: `<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2"/><path d="M9 12l2 2 4-4"/></svg>`,
      table: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16M15 4v16"/></svg>`,
      clear: `<svg viewBox="0 0 24 24"><path d="M20 20H7l-4-4 9.5-9.5a2.1 2.1 0 0 1 3 0L20 11a2.1 2.1 0 0 1 0 3l-6 6"/></svg>`,
      sort: `<svg viewBox="0 0 24 24"><path d="M8 5v14M5 16l3 3 3-3M16 19V5M13 8l3-3 3 3"/></svg>`,
      comment: `<svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
      link: `<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
      brush: `<svg viewBox="0 0 24 24"><path d="M19 3H5v6h14V3z"/><path d="M12 9v5"/><path d="M10 14h4v7h-4z"/></svg>`,
      format: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
      size: `<svg viewBox="0 0 24 24"><path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3"/></svg>`,
      hide: `<svg viewBox="0 0 24 24"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C7 20 2.73 16.11 1 12c.73-1.74 1.84-3.32 3.24-4.62M9.9 4.24A10.94 10.94 0 0 1 12 4c5 0 9.27 3.89 11 8a11.77 11.77 0 0 1-2.16 3.19M1 1l22 22"/></svg>`,
      unhide: `<svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>`,
      insCol: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="7" height="16" rx="1"/><rect x="14" y="4" width="7" height="16" rx="1"/><path d="M10 12h4"/></svg>`,
      insRow: `<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="7" rx="1"/><rect x="4" y="14" width="16" height="7" rx="1"/><path d="M12 10v4"/></svg>`,
      autofit: `<svg viewBox="0 0 24 24"><path d="M4 6v12M20 6v12M8 12h8M10 9l-3 3 3 3M14 9l3 3-3 3"/></svg>`,
      stats: `<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>`,
      imgOut: `<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>`,
    };

    const quickBarHtml = `<div class="ctx-quick-bar">
            <button type="button" class="ctx-quick-btn" data-ctx="copy" title="复制 (Ctrl+C)">
              <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            </button>
            <button type="button" class="ctx-quick-btn" data-ctx="cut" title="剪切 (Ctrl+X)">
              <svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.12 15.88M14.47 14.48L20 20M8.12 8.12L12 12"/></svg>
            </button>
            <button type="button" class="ctx-quick-btn" data-ctx="paste" title="粘贴 (Ctrl+V)">
              <svg viewBox="0 0 24 24"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>
            </button>
            <button type="button" class="ctx-quick-btn" data-ctx="pasteVal" title="仅粘贴数值">
              <svg viewBox="0 0 24 24"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M9 14h6M9 17h4"/></svg>
            </button>
          </div>`;

    const renderMenuList = (list) =>
      list
        .map((it) => {
          if (it.sep) return '<div class="ctx-sep"></div>';
          if (it.inlineNum) {
            const icoHtml = it.ico && CTX_ICONS[it.ico] ? `<span class="ctx-ico">${CTX_ICONS[it.ico]}</span>` : "";
            return `<div class="ctx-inline-num-row" data-inline-act="${it.id}">
              <button type="button" class="ctx-inline-num-trigger" data-inline-go="${it.id}">${icoHtml}<span>${it.label}</span></button>
              <span class="ctx-inline-num-box">
                <input type="number" class="ctx-inline-num-inp mono" value="${Math.max(1, Number(it.defVal || 1))}" min="1" max="50" />
                <button type="button" class="ctx-inline-ok" data-inline-go="${it.id}" title="确认插入">✓</button>
              </span>
            </div>`;
          }
          if (Array.isArray(it.split) && it.split.length === 2) {
            const mkPart = (p) => {
              const pIco = p.ico && CTX_ICONS[p.ico] ? `<span class="ctx-ico">${CTX_ICONS[p.ico]}</span>` : "";
              return `<button type="button" class="ctx-item" data-ctx="${p.id}">${pIco}<span>${p.label}</span></button>`;
            };
            return `<div class="ctx-split-row">${mkPart(it.split[0])}<span class="ctx-split-sep"></span>${mkPart(it.split[1])}</div>`;
          }
          const icoHtml = it.ico && CTX_ICONS[it.ico] ? `<span class="ctx-ico">${CTX_ICONS[it.ico]}</span>` : "";
          if (Array.isArray(it.children) && it.children.length) {
            const selfAct = it.id ? ` data-ctx="${it.id}"` : "";
            return `<div class="ctx-sub-wrap">
              <button type="button" class="ctx-item"${selfAct}>
                <span class="ctx-item-main">${icoHtml}<span>${it.label}</span></span><span class="ctx-arrow">›</span>
              </button>
              <div class="ctx-submenu">${renderMenuList(it.children)}</div>
            </div>`;
          }
          return `<button type="button" class="ctx-item ${it.danger ? "danger" : ""}" data-ctx="${it.id}" ${it.disabled ? "disabled" : ""}>
            <span class="ctx-item-main">${icoHtml}<span>${it.label}</span></span>${it.kbd ? `<span class="ctx-kbd">${it.kbd}</span>` : ""}
          </button>`;
        })
        .join("");

    menu.innerHTML = `${quickBarHtml}${renderMenuList(items)}`;

    menu.classList.add("open");
    const mw = menu.offsetWidth || 236;
    const mh = menu.offsetHeight || 390;
    const miniReserve = 96;
    const left = Math.min(window.innerWidth - mw - 8, Math.max(6, clientX));
    let top = Math.min(window.innerHeight - mh - miniReserve - 8, Math.max(6, clientY));
    if (top < 6) top = Math.min(window.innerHeight - mh - 8, Math.max(6, clientY));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    // 单元格/选中列/选中行右键均同步弹出 WPS 联动悬浮迷你格式工具条（智能避让上下视口边界）
    this._showContextMiniBar(left, top, mw, mh);

    // 绑定内嵌计数插入行（左/右插入 N 列、上/下插入 N 行）
    menu.querySelectorAll(".ctx-inline-num-row").forEach((row) => {
      const act = row.dataset.inlineAct;
      const inp = row.querySelector(".ctx-inline-num-inp");
      const execInsert = () => {
        const cnt = Math.max(1, Math.min(50, Math.round(Number(inp?.value) || 1)));
        this.hideContextMenu();
        if (act === "insColLeftCustom") this.insertCols(c1, cnt);
        else if (act === "insColRightCustom") this.insertCols(c2 + 1, cnt);
        else if (act === "insRowAboveCustom") this.insertRows(r1, cnt);
        else if (act === "insRowBelowCustom") this.insertRows(r2 + 1, cnt);
      };
      inp?.addEventListener("mousedown", (ev) => ev.stopPropagation());
      inp?.addEventListener("click", (ev) => ev.stopPropagation());
      inp?.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") { ev.preventDefault(); execInsert(); }
      });
      row.querySelectorAll("[data-inline-go]").forEach((btn) => {
        btn.addEventListener("click", (ev) => { ev.stopPropagation(); execInsert(); });
      });
    });

    // 悬停二级子菜单时动态检测视口右/底边界，自动向左或向上翻转防裁切
    menu.querySelectorAll(".ctx-sub-wrap").forEach((wrap) => {
      wrap.addEventListener("mouseenter", () => {
        const sub = wrap.querySelector(":scope > .ctx-submenu");
        if (!sub) return;
        sub.classList.remove("flip-left", "flip-up");
        const wRect = wrap.getBoundingClientRect();
        const subW = sub.offsetWidth || 210;
        const subH = sub.offsetHeight || 200;
        if (wRect.right + subW + 8 > window.innerWidth) sub.classList.add("flip-left");
        if (wRect.top + subH + 8 > window.innerHeight) sub.classList.add("flip-up");
      });
    });

    menu.querySelectorAll("[data-ctx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.ctx;
        this.hideContextMenu();
        switch (act) {
          case "selectAll": this.selectAllSheet(); break;
          case "cut": this.copySelection(true); break;
          case "copy": this.copySelection(false); break;
          case "paste": this.pasteSelection("all"); break;
          case "pasteVal": this.pasteSelection("value"); break;
          case "pasteStyle": this.pasteSelection("style"); break;
          case "pasteTranspose": this.pasteTranspose(); break;
          case "sortAsc": this.sortSelection(true, false); break;
          case "sortDesc": this.sortSelection(false, false); break;
          case "sortAscHdr": this.sortSelection(true, true); break;
          case "sortDescHdr": this.sortSelection(false, true); break;
          case "multiSort": this._openMultiSortModal(); break;
          case "freezeTopRow":
            this.snapshot();
            this.sheet.freeze = { row: 1, col: (this.sheet.freeze || {}).col || 0 };
            this.renderGrid(); this.syncSelectionUI();
            break;
          case "freezeFirstCol":
            this.snapshot();
            this.sheet.freeze = { row: (this.sheet.freeze || {}).row || 0, col: 1 };
            this.renderGrid(); this.syncSelectionUI();
            break;
          case "dedup": this._deduplicateSelection(); break;
          case "textToCols": this._textToColumnsSelection(); break;
          case "toggleDiagonal": this.toggleStyle("diagonal"); break;
          case "fmtCurrency": this.applyStyle({ format: "currency" }); break;
          case "fmtPercent": this.applyStyle({ format: "percent" }); break;
          case "fmtGeneral": this.applyStyle({ format: "general" }); break;
          case "insImage":
            this._openReportImageResourceModal("inline");
            break;
          case "insBiGauge":
            this.addEmbeddedChart("gauge");
            break;
          case "formatPainter":
            this._setFormatBrush(JSON.parse(JSON.stringify(this.getCell(r1, c1).style || {})), false);
            showToast("格式刷已就绪：点击或拖选目标区域即可刷格式", "info");
            break;
          case "insRowAbove": this.insertRows(r1, 1); break;
          case "insRowBelow": this.insertRows(r2 + 1, 1); break;
          case "insRowAboveMulti": this.insertRows(r1, rowCnt); break;
          case "insRowBelowMulti": this.insertRows(r2 + 1, rowCnt); break;
          case "insCopiedRows": this._insertCopiedRows(r1); break;
          case "delRow": this.deleteRows(r1, r2); break;
          case "insColLeft": this.insertCols(c1, 1); break;
          case "insColRight": this.insertCols(c2 + 1, 1); break;
          case "insColLeftMulti": this.insertCols(c1, colCnt); break;
          case "insColRightMulti": this.insertCols(c2 + 1, colCnt); break;
          case "insCopiedCols": this._insertCopiedCols(c1); break;
          case "delCol": this.deleteCols(c1, c2); break;
          case "autoFitRow": this._autoFitRows(r1, r2); break;
          case "autoFitCol": this._autoFitCols(c1, c2); break;
          case "unhideRowRange": {
            this.snapshot();
            this.sheet.hiddenRows = (this.sheet.hiddenRows || []).filter((rr) => rr < Math.max(0, r1 - 1) || rr > r2 + 1);
            this.renderGrid();
            showToast("已取消隐藏所选行", "ok");
            break;
          }
          case "unhideColRange": {
            this.snapshot();
            this.sheet.hiddenCols = (this.sheet.hiddenCols || []).filter((cc) => cc < Math.max(0, c1 - 1) || cc > c2 + 1);
            this.renderGrid();
            showToast("已取消隐藏所选列", "ok");
            break;
          }
          case "groupRows": this._groupSelectedRows(); break;
          case "ungroupRows": this._ungroupSelectedRows(); break;
          case "setRepeatHdrRow": {
            this.snapshot();
            this.sheet.repeatHeaderRows = r2 + 1;
            this.renderInspector();
            showToast(`已设前 ${r2 + 1} 行为打印重复表头`, "ok");
            break;
          }
          case "freezeAboveRow": {
            this.snapshot();
            this.sheet.freeze = { row: r1, col: (this.sheet.freeze || {}).col || 0 };
            this.renderGrid();
            this.syncSelectionUI();
            showToast(r1 > 0 ? `已冻结前 ${r1} 行` : "已取消行冻结", "ok");
            break;
          }
          case "freezeLeftCol": {
            this.snapshot();
            this.sheet.freeze = { row: (this.sheet.freeze || {}).row || 0, col: c1 };
            this.renderGrid();
            this.syncSelectionUI();
            showToast(c1 > 0 ? `已冻结前 ${c1} 列` : "已取消列冻结", "ok");
            break;
          }
          case "sortColAsc": this._sortWholeSheetByCol(c1, true); break;
          case "sortColDesc": this._sortWholeSheetByCol(c1, false); break;
          case "splitByCol": this._splitSheetByCol(c1); break;
          case "setRowH": {
            const curH = Number((this.sheet.rowHeights || {})[String(r1)] || 26);
            openQuickFormModal({
              title: "设置行高",
              fields: [{ name: "h", label: "行高 (px)", type: "number", value: curH, min: 16, max: 240 }],
              onConfirm: (vals) => {
                const v = Number(vals.h);
                if (!Number.isFinite(v) || v < 16) { showToast("行高需不小于 16px", "warn"); return false; }
                this.snapshot();
                this.sheet.rowHeights = this.sheet.rowHeights || {};
                for (let rr = r1; rr <= r2; rr++) this.sheet.rowHeights[String(rr)] = Math.min(240, Math.round(v));
                this.renderGrid();
                this.renderInspector();
              },
            });
            break;
          }
          case "setColW": {
            const curW = Number((this.sheet.colWidths || {})[String(c1)] || 100);
            openQuickFormModal({
              title: "设置列宽",
              fields: [{ name: "w", label: "列宽 (px)", type: "number", value: curW, min: 36, max: 520 }],
              onConfirm: (vals) => {
                const v = Number(vals.w);
                if (!Number.isFinite(v) || v < 36) { showToast("列宽需不小于 36px", "warn"); return false; }
                this.snapshot();
                this.sheet.colWidths = this.sheet.colWidths || {};
                for (let cc = c1; cc <= c2; cc++) this.sheet.colWidths[String(cc)] = Math.min(520, Math.round(v));
                this.renderGrid();
                this.renderInspector();
              },
            });
            break;
          }
          case "hideRow": {
            this.snapshot();
            const set = new Set(this.sheet.hiddenRows || []);
            for (let rr = r1; rr <= r2; rr++) set.add(rr);
            this.sheet.hiddenRows = [...set].sort((a, b) => a - b);
            this.renderGrid();
            showToast(`已隐藏第 ${r1 + 1}${r2 > r1 ? `-${r2 + 1}` : ""} 行`, "ok");
            break;
          }
          case "hideCol": {
            this.snapshot();
            const set = new Set(this.sheet.hiddenCols || []);
            for (let cc = c1; cc <= c2; cc++) set.add(cc);
            this.sheet.hiddenCols = [...set].sort((a, b) => a - b);
            this.renderGrid();
            showToast(`已隐藏列 ${colToLetters(c1)}${c2 > c1 ? `-${colToLetters(c2)}` : ""}`, "ok");
            break;
          }
          case "unhideAll": {
            this.snapshot();
            this.sheet.hiddenRows = [];
            this.sheet.hiddenCols = [];
            this.renderGrid();
            showToast("已显示全部隐藏行列", "ok");
            break;
          }
          case "summaryRow": this._insertSummaryRow(); break;
          case "colStats": this._showSelectionStatsModal("col"); break;
          case "rowStats": this._showSelectionStatsModal("row"); break;
          case "exportSelPng": this._exportSelectionAsPng(); break;
          case "toggleAutoFilter": this._toggleAutoFilter(); break;
          case "openCellFormat": this._openCellFormatModal(); break;
          case "evalFormula": this._openEvaluateFormulaModal(); break;
          case "addWatch": this.addWatchSelection(); break;
          case "openRichText": this._openCellRichTextModal(r1, c1); break;
          case "openPyFormula": this.openPythonFormulaModal(); break;
          case "openPyFormulaAi":
            this.openPythonFormulaModal();
            setTimeout(() => document.getElementById("pyFnAiPrompt")?.focus(), 40);
            break;
          case "copySelMarkdown": {
            const { r1, c1, r2, c2 } = this.normSel;
            const rowsMd = [];
            for (let rr = r1; rr <= r2; rr++) {
              const vals = [];
              for (let cc = c1; cc <= c2; cc++) {
                vals.push(String((this.sheet?.cells || {})[`${rr},${cc}`]?.value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "));
              }
              rowsMd.push(`| ${vals.join(" | ")} |`);
              if (rr === r1) rowsMd.push(`| ${vals.map(() => "---").join(" | ")} |`);
            }
            safeCopyText(rowsMd.join("\n")).then(() => showToast("已复制选区为 Markdown 表格", "ok")).catch(() => showToast("复制失败", "warn"));
            break;
          }
          case "openHyperlink": this._openHyperlinkModal(); break;
          case "insRowColor":
            this.snapshot();
            this.setCellValue(r1, c1, `=ROWCOLOR(A${r1 + 1}, '#B91C1C', '#FEE2E2')`);
            this.renderAll();
            break;
          case "insHyperlink":
            this._openHyperlinkModal();
            break;
          case "merge": this.mergeSelection(); break;
          case "unmerge": this.unmergeSelection(); break;
          case "borderAll": this.applyStyle({ border: true, borderBottom: "" }); break;
          case "borderDoubleBottom": this.applyStyle({ border: true, borderBottom: "double" }); break;
          case "borderNone": this.applyStyle({ border: false, borderBottom: "" }); break;
          case "togglePageBreak": {
            this.snapshot();
            const set = new Set(this.sheet.pageBreakRows || []);
            if (set.has(r2)) set.delete(r2);
            else set.add(r2);
            this.sheet.pageBreakRows = [...set].sort((a, b) => a - b);
            this.renderGrid();
            showToast(set.has(r2) ? `第 ${r2 + 1} 行后已插入强制分页` : `已取消第 ${r2 + 1} 行分页`, "ok");
            break;
          }
          case "clearVal": this.clearSelection("value"); break;
          case "clearStyle": this.clearSelection("style"); break;
          case "clearAll": this.clearSelection("all"); break;
          case "editComment": this._editCellComment(r1, c1); break;
          case "clearComment": {
            this.snapshot();
            const cell = this.sheet.cells?.[`${r1},${c1}`];
            if (cell) delete cell.comment;
            this.renderGrid();
            showToast("批注已清除", "ok");
            break;
          }
          case "setValidation": this._editCellValidation(r1, c1); break;
          case "freezeHere":
            this.snapshot();
            this.sheet.freeze = { row: r1, col: c1 };
            this.renderGrid();
            break;
          case "unfreeze":
            this.snapshot();
            this.sheet.freeze = { row: 0, col: 0 };
            this.renderGrid();
            break;
          case "quickSum": this.insertQuickSum(); break;
          case "insBarcode":
            this.snapshot();
            this.setCellValue(r1, c1, `#{barcode(${sampleDs})}`);
            this.renderAll();
            break;
          case "insQrcode":
            this.snapshot();
            this.setCellValue(r1, c1, `#{qrcode(${sampleDs})}`);
            this.renderAll();
            break;
          case "insSparkline":
            this.snapshot();
            this.setCellValue(r1, c1, `#{sparkline(kpi_monthly.revenue)}`);
            this.renderAll();
            break;
        }
      });
    });
  }

  /** WPS / Word 风格联动悬浮迷你格式工具条：紧贴主右键菜单下方/上方展示高频字体、颜色、边框、合并与求和 */
  _showContextMiniBar(menuLeft, menuTop, menuW, menuH) {
    let mini = document.getElementById("rptContextMiniBar");
    if (!mini) {
      mini = document.createElement("div");
      mini.id = "rptContextMiniBar";
      mini.className = "rpt-ctx-mini";
      document.body.appendChild(mini);
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const st = this.getCell(r1, c1).style || {};
    const curSize = Number(st.fontSize || 12);
    const curBg = st.bg || "#FEF08A";
    const curColor = st.color || "#DC2626";
    const multi = r2 > r1 || c2 > c1;

    const sizes = [10, 11, 12, 13, 14, 16, 18, 20, 24];
    const sizeOpts = sizes
      .map((s) => `<option value="${s}" ${curSize === s ? "selected" : ""}>${s}</option>`)
      .join("");

    mini.innerHTML = `
      <div class="rpt-mini-row">
        <select class="rpt-mini-sel" id="miniFontSel" style="width:94px;" title="字体">
          <option value="" ${!st.fontFamily ? "selected" : ""}>默认字体</option>
          <option value="'Microsoft YaHei', sans-serif" ${st.fontFamily?.includes("YaHei") ? "selected" : ""}>微软雅黑</option>
          <option value="SimSun, serif" ${st.fontFamily?.includes("SimSun") ? "selected" : ""}>宋体</option>
          <option value="SimHei, sans-serif" ${st.fontFamily?.includes("SimHei") ? "selected" : ""}>黑体</option>
          <option value="Arial, sans-serif" ${st.fontFamily?.includes("Arial") ? "selected" : ""}>Arial</option>
          <option value="'JetBrains Mono', Consolas, monospace" ${st.fontFamily?.includes("Mono") ? "selected" : ""}>等宽字体</option>
        </select>
        <select class="rpt-mini-sel mono" id="miniSizeSel" style="width:48px;" title="字号">${sizeOpts}</select>
        <button type="button" class="rpt-mini-btn" data-mini="sizeUp" title="增大字号">A+</button>
        <button type="button" class="rpt-mini-btn" data-mini="sizeDown" title="减小字号">A-</button>
        <span class="rpt-mini-sep"></span>
        <button type="button" class="rpt-mini-btn ${(!st.align || st.align === "left") ? "active" : ""}" data-mini="alignLeft" title="左对齐">⫷</button>
        <button type="button" class="rpt-mini-btn ${st.align === "center" ? "active" : ""}" data-mini="alignCenter" title="居中">⫶</button>
        <button type="button" class="rpt-mini-btn ${st.align === "right" ? "active" : ""}" data-mini="alignRight" title="右对齐">⫸</button>
        <span class="rpt-mini-sep"></span>
        <button type="button" class="rpt-mini-btn" data-mini="quickSum" title="自动求和 (=SUM)">Σ</button>
      </div>
      <div class="rpt-mini-row">
        <button type="button" class="rpt-mini-btn ${st.bold ? "active" : ""}" data-mini="bold" title="加粗 (Ctrl+B)"><b>B</b></button>
        <button type="button" class="rpt-mini-btn ${st.italic ? "active" : ""}" data-mini="italic" title="斜体 (Ctrl+I)"><i>I</i></button>
        <button type="button" class="rpt-mini-btn ${st.underline ? "active" : ""}" data-mini="underline" title="下划线 (Ctrl+U)"><u>U</u></button>
        <span class="rpt-mini-sep"></span>
        <label class="rpt-mini-color" title="填充底色">
          <span>底</span>
          <span class="rpt-mini-swatch" style="background:${curBg};"></span>
          <input type="color" id="miniBgColor" value="${curBg}" />
        </label>
        <label class="rpt-mini-color" title="文字颜色">
          <span>A</span>
          <span class="rpt-mini-swatch" style="background:${curColor};"></span>
          <input type="color" id="miniTxtColor" value="${curColor}" />
        </label>
        <span class="rpt-mini-sep"></span>
        <button type="button" class="rpt-mini-btn ${st.border ? "active" : ""}" data-mini="borderAll" title="切换所有框线">田</button>
        <button type="button" class="rpt-mini-btn ${st.wrap ? "active" : ""}" data-mini="wrap" title="自动换行">↩</button>
        <button type="button" class="rpt-mini-btn" data-mini="merge" title="${multi ? "合并居中" : "取消合并"}">${multi ? "合并" : "拆分"}</button>
        <button type="button" class="rpt-mini-btn ${st.format === "percent" || st.format === "percent_ratio" ? "active" : ""}" data-mini="fmtPercent" title="百分比">%</button>
        <button type="button" class="rpt-mini-btn ${st.format === "currency" ? "active" : ""}" data-mini="fmtCurrency" title="货币">¥</button>
      </div>
      <div class="rpt-mini-row is-foot">
        <button type="button" class="rpt-mini-chip" data-mini="summaryRow">汇总行</button>
        <button type="button" class="rpt-mini-chip" data-mini="clearBg">无填充</button>
        <button type="button" class="rpt-mini-chip" data-mini="clearStyle">清格式</button>
        <button type="button" class="rpt-mini-chip" data-mini="openCellFormat">更多格式...</button>
      </div>`;

    mini.classList.add("open");
    const miniW = mini.offsetWidth || 326;
    const miniH = mini.offsetHeight || 92;
    const mLeft = Math.min(window.innerWidth - miniW - 8, Math.max(6, menuLeft));
    // 优先停靠在主菜单正上方（对齐 Excel/WPS，避免与向下展开的二级子菜单重叠）；顶部空间不足时再落至下方
    let mTop = menuTop - miniH - 6;
    if (mTop < 8) {
      mTop = Math.min(window.innerHeight - miniH - 8, menuTop + menuH + 6);
    }
    mini.style.left = `${mLeft}px`;
    mini.style.top = `${mTop}px`;

    const refreshMini = () => this._showContextMiniBar(menuLeft, menuTop, menuW, menuH);

    mini.querySelector("#miniFontSel").onchange = (e) => { this.applyStyle({ fontFamily: e.target.value }); };
    mini.querySelector("#miniSizeSel").onchange = (e) => { this.applyStyle({ fontSize: Number(e.target.value) }); };
    mini.querySelector("#miniBgColor").oninput = (e) => {
      this.applyStyle({ bg: e.target.value });
      mini.querySelector("#miniBgColor").previousElementSibling.style.background = e.target.value;
    };
    mini.querySelector("#miniTxtColor").oninput = (e) => {
      this.applyStyle({ color: e.target.value });
      mini.querySelector("#miniTxtColor").previousElementSibling.style.background = e.target.value;
    };
    mini.querySelectorAll("[data-mini]").forEach((btn) => {
      btn.onclick = () => {
        const cmd = btn.dataset.mini;
        if (cmd === "bold") { this.toggleStyle("bold"); refreshMini(); }
        else if (cmd === "italic") { this.toggleStyle("italic"); refreshMini(); }
        else if (cmd === "underline") { this.toggleStyle("underline"); refreshMini(); }
        else if (cmd === "wrap") { this.toggleStyle("wrap"); refreshMini(); }
        else if (cmd === "sizeUp") { this.applyStyle({ fontSize: Math.min(36, curSize + 1) }); refreshMini(); }
        else if (cmd === "sizeDown") { this.applyStyle({ fontSize: Math.max(8, curSize - 1) }); refreshMini(); }
        else if (cmd === "alignLeft") { this.applyStyle({ align: "left" }); refreshMini(); }
        else if (cmd === "alignCenter") { this.applyStyle({ align: "center" }); refreshMini(); }
        else if (cmd === "alignRight") { this.applyStyle({ align: "right" }); refreshMini(); }
        else if (cmd === "borderAll") { this.applyStyle({ border: !st.border, borderBottom: "" }); refreshMini(); }
        else if (cmd === "fmtPercent") { this.applyStyle({ format: (st.format === "percent" || st.format === "percent_ratio") ? "general" : "percent" }); refreshMini(); }
        else if (cmd === "fmtCurrency") { this.applyStyle({ format: st.format === "currency" ? "general" : "currency" }); refreshMini(); }
        else if (cmd === "clearBg") { this.applyStyle({ bg: "" }); refreshMini(); }
        else if (cmd === "clearStyle") { this.clearSelection("style"); refreshMini(); }
        else if (cmd === "merge") { if (multi) this.mergeSelection(); else this.unmergeSelection(); this.hideContextMenu(); }
        else if (cmd === "quickSum") { this.hideContextMenu(); this.insertQuickSum(); }
        else if (cmd === "summaryRow") { this.hideContextMenu(); this._insertSummaryRow(); }
        else if (cmd === "openCellFormat") { this.hideContextMenu(); this._openCellFormatModal(); }
      };
    });
  }

  /* ==================== 数据集树、网格渲染与属性检视器 ==================== */

  renderDatasetTree() {
    const box = document.getElementById("rptDatasetTree");
    const activeScene = this.ctx.getActiveScene?.() || "general";
    const datasets = (this.ctx.getDatasets() || []).filter((d) => (d.scene_code || "general") === activeScene);
    const topActionsHtml = `
      <div style="display:flex;gap:4px;margin-bottom:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-xs btn-primary" id="btnRptQuickImportTbl" title="从数据源勾表直接生成数据集">+ 引表</button>
        <button type="button" class="btn btn-xs" id="btnRptRebindDs" title="一键切换当前表单绑定的数据集">换源</button>
        <button type="button" class="btn btn-xs ${this.liveDataPreviewMode ? "btn-active" : ""}" id="btnRptLiveDataToggle" title="设计态显示真实库数据预览">真数据</button>
        <button type="button" class="btn btn-xs" id="btnRptEnhance" title="配置表单自定义 CSS / JS 增强">增强</button>
      </div>`;
    if (!datasets.length) {
      box.innerHTML = `${topActionsHtml}<div class="empty-cell">当前场景暂无数据集</div>`;
      this._bindDatasetTreeTopBar(box);
      return;
    }
    const curSceneObj = (this.ctx.getScenes?.() || []).find((s) => s.code === activeScene);
    const sceneTitle = curSceneObj?.name || activeScene;
    const dsGroupsHtml = datasets
      .map(
        (ds, dIdx) => `
      <details class="tree-group tree-group-acc" ${dIdx === 0 ? "open" : ""}>
        <summary class="tree-group-head" draggable="true" data-drag-ds="${ds.code}" style="gap:4px;cursor:pointer;" title="点击折叠/展开；拖拽到画布单元格快速铺表">
          <span title="${ds.name} (${ds.code})" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${ds.name}</span>
          <button type="button" class="mini-tag" data-ds-stamp="detail" data-ds-code="${ds.code}" title="从当前选格一键铺生成表头+明细扩展+合计">明细</button>
          <button type="button" class="mini-tag" data-ds-stamp="group" data-ds-code="${ds.code}" title="从当前选格生成分组汇总表">分组</button>
        </summary>
        <div class="tree-fields">
          ${(ds.fields || [])
            .map((f) => {
              const fm = (ds.field_meta || {})[f] || {};
              const lbl = fm.label && fm.label !== f ? fm.label : f;
              return `
            <div class="field-chip" draggable="true" data-code="${ds.code}" data-field="${f}">
              <span style="overflow:hidden;text-overflow:ellipsis;" title="${f}${fm.unit ? ` (${fm.unit})` : ""}">${lbl}</span>
              <span class="field-actions">
                <button class="mini-tag" data-bind="list" title="#{${ds.code}.${f}}">${t("rpt.tagList")}</button>
                <button class="mini-tag" data-bind="group" title="#{${ds.code}.group(${f})}">${t("rpt.tagGroup")}</button>
                <button class="mini-tag" data-bind="across" title="#{${ds.code}.across(${f})}">${t("rpt.tagAcross")}</button>
                <button class="mini-tag" data-bind="first" title="#{${ds.code}.first(${f})}">${t("rpt.tagFirst")}</button>
              </span>
            </div>
          `;
            })
            .join("")}
        </div>
      </details>
    `
      )
      .join("");
    box.innerHTML = `${topActionsHtml}
      <details class="ds-tree-scene" open>
        <summary><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${sceneTitle}</span><span class="ed-tree-cnt">${datasets.length}</span></summary>
        <div class="ds-tree-scene-body">${dsGroupsHtml}</div>
      </details>`;

    this._bindDatasetTreeTopBar(box);
    this._bindSheetCanvasFieldDrop();

    const hlFieldCells = (code, field, on) => {
      const tbl = document.getElementById("rptGridTable");
      if (!tbl || !this.sheet) return;
      tbl.querySelectorAll(".cell-field-hl").forEach((el) => el.classList.remove("cell-field-hl"));
      if (!on) return;
      const needle = `${code}.`;
      Object.entries(this.sheet.cells || {}).forEach(([k, cell]) => {
        const v = String(cell?.value || "");
        if (v.includes(needle) && v.includes(field)) {
          const [r, c] = k.split(",");
          tbl.querySelector(`td[data-r="${r}"][data-c="${c}"]`)?.classList.add("cell-field-hl");
        }
      });
    };

    box.querySelectorAll("[data-drag-ds]").forEach((head) => {
      head.addEventListener("dragstart", (e) => {
        e.dataTransfer?.setData("application/x-th-sheet-ds", head.dataset.dragDs);
      });
    });

    box.querySelectorAll("[data-ds-stamp]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._stampDatasetTable(btn.dataset.dsCode, btn.dataset.dsStamp);
      });
    });

    box.querySelectorAll(".field-chip").forEach((chip) => {
      const code = chip.dataset.code;
      const field = chip.dataset.field;
      chip.addEventListener("mouseenter", () => hlFieldCells(code, field, true));
      chip.addEventListener("mouseleave", () => hlFieldCells(code, field, false));
      chip.addEventListener("dragstart", (e) => {
        e.dataTransfer?.setData("application/x-th-sheet-field", JSON.stringify({ code, field }));
      });
      chip.addEventListener("click", (e) => {
        const btn = e.target.closest(".mini-tag");
        const mode = btn ? btn.dataset.bind : "list";
        this.snapshot();
        let expr = `#{${code}.${field}}`;
        if (mode === "group") expr = `#{${code}.group(${field})}`;
        else if (mode === "across") expr = `#{${code}.across(${field})}`;
        else if (mode === "first") expr = `#{${code}.first(${field})}`;
        this.setCellValue(this.sel.r1, this.sel.c1, expr);
        if (!this.report.config.datasetCodes) this.report.config.datasetCodes = [];
        if (!this.report.config.datasetCodes.includes(code)) this.report.config.datasetCodes.push(code);
        this.renderGrid();
        this.syncSelectionUI();
      });
    });
  }

  _bindDatasetTreeTopBar(box) {
    box.querySelector("#btnRptQuickImportTbl")?.addEventListener("click", () => {
      this.ctx.onQuickImportTable?.();
    });
    box.querySelector("#btnRptRebindDs")?.addEventListener("click", () => {
      if (!this.report?.id) return;
      const used = [...(this.report.config?.datasetCodes || [])];
      this.ctx.onRebindDataset?.(this.report.id, used, async () => {
        await this.loadReport(this.report.id);
      });
    });
    box.querySelector("#btnRptLiveDataToggle")?.addEventListener("click", () => {
      this._toggleLiveDataPreview();
    });
    box.querySelector("#btnRptEnhance")?.addEventListener("click", () => {
      if (!this.report) return;
      const enh = (this.report.config.enhance = this.report.config.enhance || { css: "", js: "" });
      const escA = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
      this.ctx.openModal(
        "表单 CSS / JS 增强配置",
        `<div style="display:flex;flex-direction:column;gap:6px;">
          <label style="font-size:12px;font-weight:600;">自定义 CSS</label>
          <textarea class="ctrl-textarea mono" id="enhCssInp" rows="4" placeholder=".preview-table th { background: #1E3A8A; color: #fff; }">${escA(enh.css)}</textarea>
          <label style="font-size:12px;font-weight:600;">运行态 JS 增强（可用 ctx.params / ctx.setParam / ctx.refresh / ctx.toast）</label>
          <textarea class="ctrl-textarea mono" id="enhJsInp" rows="5" placeholder="// ctx.toast('表单已加载', 'info');">${escA(enh.js)}</textarea>
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlEnhSave">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel").addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlEnhSave").addEventListener("click", () => {
        this.snapshot();
        enh.css = document.getElementById("enhCssInp").value;
        enh.js = document.getElementById("enhJsInp").value;
        this.ctx.closeModal();
        showToast("已更新表单增强脚本（请保存）", "ok");
      });
    });
  }

  getCell(r, c) {
    if (!this.sheet) return { value: "", style: {} };
    if (!this.sheet.cells) this.sheet.cells = {};
    return this.sheet.cells[`${r},${c}`] || { value: "", style: {} };
  }

  setCellValue(r, c, value) {
    if (!this.sheet) return;
    if (!this.sheet.cells) this.sheet.cells = {};
    const key = `${r},${c}`;
    const existing = this.sheet.cells[key] || { value: "", style: {} };
    if (existing.value !== value) delete existing.richHtml;
    existing.value = value;
    this.sheet.cells[key] = existing;
  }

  _allSelections() {
    const list = [this.normSel];
    if (Array.isArray(this.extraSelections) && this.extraSelections.length) {
      this.extraSelections.forEach((s) => list.push({
        r1: Math.min(s.r1, s.r2), r2: Math.max(s.r1, s.r2),
        c1: Math.min(s.c1, s.c2), c2: Math.max(s.c1, s.c2),
      }));
    }
    return list;
  }

  /** 统一设置/关闭表单格式刷状态，同步顶栏按钮高亮与画布刷子光标 */
  _setFormatBrush(styleObj, locked = false) {
    this.formatBrushStyle = styleObj ? JSON.parse(JSON.stringify(styleObj)) : null;
    this.formatBrushLocked = Boolean(styleObj && locked);
    document.getElementById("btnRptFormatBrush")?.classList.toggle("btn-active", Boolean(this.formatBrushStyle));
    document.getElementById("rptGridViewport")?.classList.toggle("is-format-brushing", Boolean(this.formatBrushStyle));
  }

  /** 将格式刷源样式完整覆盖到当前选区（整套替换视觉样式，彻底清除目标格残留旧格式，同时保留数据字典/钻取/保护元数据） */
  _applyFormatBrushToSelection(srcStyle) {
    if (!this.sheet) return;
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    const keepMetaKeys = ["dictCode", "drillReportCode", "locked", "unlocked", "hiddenFormula"];
    const cleanSrc = {};
    Object.entries(srcStyle || {}).forEach(([k, v]) => {
      if (keepMetaKeys.includes(k)) return;
      if (v !== undefined && v !== null && v !== "") cleanSrc[k] = JSON.parse(JSON.stringify(v));
    });
    for (const box of this._allSelections()) {
      for (let r = box.r1; r <= box.r2; r++) {
        for (let c = box.c1; c <= box.c2; c++) {
          if (this._isCellProtectedLocked(r, c)) continue;
          const key = `${r},${c}`;
          const cell = this.sheet.cells[key] || { value: "", style: {} };
          const nextStyle = JSON.parse(JSON.stringify(cleanSrc));
          keepMetaKeys.forEach((mk) => {
            if (cell.style && cell.style[mk] !== undefined) nextStyle[mk] = cell.style[mk];
          });
          cell.style = nextStyle;
          this.sheet.cells[key] = cell;
        }
      }
    }
    this.renderGrid();
    this.syncSelectionUI();
    this.renderInspector();
  }

  applyStyle(patch) {
    if (!this.sheet) return false;
    const boxes = this._allSelections();
    const editableCoords = [];
    let skippedLocked = 0;
    for (const box of boxes) {
      for (let r = box.r1; r <= box.r2; r++) {
        for (let c = box.c1; c <= box.c2; c++) {
          if (this._isCellProtectedLocked(r, c)) {
            skippedLocked++;
          } else {
            editableCoords.push([r, c]);
          }
        }
      }
    }
    if (!editableCoords.length) {
      if (skippedLocked > 0) {
        showToast(`选区全部 ${skippedLocked} 个单元格均受保护锁定，无法修改格式`, "warn");
      }
      return false;
    }
    this._lastStyleAction = { ...patch };
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};
    for (const [r, c] of editableCoords) {
      const key = `${r},${c}`;
      const cell = this.sheet.cells[key] || { value: "", style: {} };
      cell.style = { ...(cell.style || {}), ...patch };
      if (patch.bg === "") delete cell.style.bg;
      if (patch.textRotate === "") delete cell.style.textRotate;
      if (patch.dictCode === "") delete cell.style.dictCode;
      if (patch.drillReportCode === "") delete cell.style.drillReportCode;
      this.sheet.cells[key] = cell;
    }
    if (skippedLocked > 0) {
      showToast(`已跳过 ${skippedLocked} 个受保护/锁定单元格`, "info");
    }
    this.renderGrid();
    this.syncSelectionUI();
    return true;
  }

  /** 非编辑态 F4：一键重放上一次高频样式操作至当前选区 */
  _replayLastStyleAction() {
    if (!this._lastStyleAction || !this.sheet) return;
    if (this.applyStyle(this._lastStyleAction)) {
      showToast("已按 F4 重复上一次格式设置", "info");
    }
  }

  /** 重命名工作表后同步更新全工作簿跨表公式引用与命名区域前缀 */
  _renameSheetReferences(oldName, newName) {
    if (!oldName || !newName || oldName === newName || !this.report?.config) return;
    const escOld = String(oldName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const safeNew = /[\s!+\-*/]/.test(newName) ? `'${newName}'` : newName;
    const reSheet = new RegExp(`(?<![A-Za-z0-9_\\u4e00-\\u9fff'\\-.])(?:'${escOld}'|${escOld})!`, "g");
    (this.report.config.sheets || []).forEach((sh) => {
      Object.values(sh.cells || {}).forEach((cell) => {
        if (typeof cell?.value === "string" && cell.value.startsWith("=")) {
          const segs = cell.value.split(/("(?:[^"\\]|\\.)*")/g);
          for (let i = 0; i < segs.length; i += 2) {
            segs[i] = segs[i].replace(reSheet, `${safeNew}!`);
          }
          cell.value = segs.join("");
        }
      });
      if (sh.namedRanges && typeof sh.namedRanges === "object") {
        Object.keys(sh.namedRanges).forEach((k) => {
          sh.namedRanges[k] = String(sh.namedRanges[k] || "").replace(reSheet, `${safeNew}!`);
        });
      }
    });
    if (this.report.config.namedRanges && typeof this.report.config.namedRanges === "object") {
      Object.keys(this.report.config.namedRanges).forEach((k) => {
        this.report.config.namedRanges[k] = String(this.report.config.namedRanges[k] || "").replace(reSheet, `${safeNew}!`);
      });
    }
  }

  /** 解析当前公式中的所有单元格/区域引用并高亮对应的彩色边框（含右下角可拖拽改范围手柄） */
  _clearFormulaRefHighlights() {
    const vp = document.getElementById("rptGridViewport");
    if (!vp) return;
    vp.querySelectorAll("td.grid-cell").forEach((td) => {
      for (let i = 0; i < 5; i++) td.classList.remove(`formula-ref-${i}`);
    });
    vp.querySelectorAll(".rpt-fref-box").forEach((el) => el.remove());
  }

  /** 解析公式中的全部本表单元格/区域引用（自动跳过双引号字符串常量与跨表 Sheet! 引用） */
  _extractFormulaRefRanges(formulaStr) {
    const s = String(formulaStr || "");
    if (!s.startsWith("=") || /^=(?:PY|PYTHON)\b/i.test(s)) return [];
    // 用等长空格遮罩双引号常量与跨表引用，保持字符索引不变以便手柄拖拽回写
    const masked = s
      .replace(/"(?:[^"\\]|\\.)*"/g, (m) => " ".repeat(m.length))
      .replace(/(?:'[^']+'|[A-Za-z0-9_\u4e00-\u9fff]+)!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?/gi, (m) => " ".repeat(m.length));
    const re = /(?<![A-Za-z0-9_!])(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)(?!\s*\()/gi;
    const refs = [];
    let m;
    while ((m = re.exec(masked)) !== null) {
      const rawTok = m[1];
      const tok = rawTok.replace(/\$/g, "").toUpperCase();
      if (refs.some((x) => x.tok === tok)) continue;
      const [p1s, p2s] = tok.split(":");
      const a = fromA1(p1s);
      const b = p2s ? fromA1(p2s) : a;
      if (!a || !b) continue;
      refs.push({
        rawTok,
        tok,
        start: m.index,
        end: m.index + rawTok.length,
        r1: Math.min(a.r, b.r),
        r2: Math.max(a.r, b.r),
        c1: Math.min(a.c, b.c),
        c2: Math.max(a.c, b.c),
      });
    }
    return refs;
  }

  _applyFormulaRefHighlights(formulaStr, opts = {}) {
    this._clearFormulaRefHighlights();
    const previewOnly = Boolean(opts.previewOnly);
    const refs = this._extractFormulaRefRanges(formulaStr);
    if (!refs.length || !this.sheet) return;
    const vp = document.getElementById("rptGridViewport");
    if (!vp) return;
    const stage = vp.querySelector(".rpt-grid-stage");
    const palette = ["#2563EB", "#DC2626", "#7C3AED", "#059669", "#D97706", "#0891B2"];
    refs.forEach((entry, idx) => {
      const cls = `formula-ref-${idx % 5}`;
      const colHex = palette[idx % palette.length];
      const { r1, r2, c1, c2 } = entry;
      for (let rr = r1; rr <= r2; rr++) {
        for (let cc = c1; cc <= c2; cc++) {
          vp.querySelector(`td.grid-cell[data-r="${rr}"][data-c="${cc}"]`)?.classList.add(cls);
        }
      }
      // 在网格上叠加精确彩框（编辑态附带拖动手柄，选中预览态使用柔和虚线框）
      const tlTd = vp.querySelector(`td.grid-cell[data-r="${r1}"][data-c="${c1}"]`);
      const brTd = vp.querySelector(`td.grid-cell[data-r="${r2}"][data-c="${c2}"]`);
      if (stage && tlTd && brTd) {
        const sRect = stage.getBoundingClientRect();
        const z = this.zoom || 1;
        const tRect = tlTd.getBoundingClientRect();
        const bRect = brTd.getBoundingClientRect();
        const box = document.createElement("div");
        box.className = `rpt-fref-box${previewOnly ? " is-preview" : ""}`;
        box.style.borderColor = colHex;
        box.style.left = `${Math.round((tRect.left - sRect.left) / z)}px`;
        box.style.top = `${Math.round((tRect.top - sRect.top) / z)}px`;
        box.style.width = `${Math.max(12, Math.round((bRect.right - tRect.left) / z))}px`;
        box.style.height = `${Math.max(12, Math.round((bRect.bottom - tRect.top) / z))}px`;
        if (previewOnly) {
          stage.appendChild(box);
          return;
        }
        const hdl = document.createElement("div");
        hdl.className = "rpt-fref-handle";
        hdl.style.background = colHex;
        hdl.title = "拖拽调整公式引用区域";
        hdl.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this._formulaPicking = true;
          const actInput = (this._activeFormulaInput && document.body.contains(this._activeFormulaInput))
            ? this._activeFormulaInput
            : document.getElementById("rptFormulaInput");
          let curToken = entry.rawTok;
          const onMove = (mv) => {
            const under = document.elementFromPoint(mv.clientX, mv.clientY)?.closest?.("td.grid-cell");
            if (!under || !actInput) return;
            const hr = Number(under.dataset.r);
            const hc = Number(under.dataset.c);
            const nr1 = Math.min(r1, hr), nr2 = Math.max(r1, hr);
            const nc1 = Math.min(c1, hc), nc2 = Math.max(c1, hc);
            const nextTok = nr1 === nr2 && nc1 === nc2 ? toA1(nr1, nc1) : `${toA1(nr1, nc1)}:${toA1(nr2, nc2)}`;
            if (nextTok === curToken) return;
            const valNow = String(actInput.value || "");
            const pos = valNow.toUpperCase().indexOf(curToken.toUpperCase());
            if (pos >= 0) {
              const updated = valNow.slice(0, pos) + nextTok + valNow.slice(pos + curToken.length);
              curToken = nextTok;
              actInput.value = updated;
              const fBar = document.getElementById("rptFormulaInput");
              if (fBar && fBar !== actInput) fBar.value = updated;
              this._writeFormulaToOrigin(updated);
              const nrBr = vp.querySelector(`td.grid-cell[data-r="${nr2}"][data-c="${nc2}"]`);
              const nrTl = vp.querySelector(`td.grid-cell[data-r="${nr1}"][data-c="${nc1}"]`);
              if (nrTl && nrBr) {
                const rA = nrTl.getBoundingClientRect(), rB = nrBr.getBoundingClientRect();
                box.style.left = `${Math.round((rA.left - sRect.left) / z)}px`;
                box.style.top = `${Math.round((rA.top - sRect.top) / z)}px`;
                box.style.width = `${Math.max(12, Math.round((rB.right - rA.left) / z))}px`;
                box.style.height = `${Math.max(12, Math.round((rB.bottom - rA.top) / z))}px`;
              }
            }
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            this._formulaPicking = false;
            if (actInput) this._applyFormulaRefHighlights(actInput.value);
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
        box.appendChild(hdl);
        stage.appendChild(box);
      }
    });
  }

  /** 将公式文本写回源工作表的源单元格（支持跨 Sheet 公式点选编辑） */
  _writeFormulaToOrigin(val) {
    const sheets = this.report?.config?.sheets || [];
    const orig = this._formulaOrigin;
    const targetSh = orig && sheets[orig.sheetIdx] ? sheets[orig.sheetIdx] : this.sheet;
    if (!targetSh) return;
    targetSh.cells = targetSh.cells || {};
    const rr = orig ? orig.r : this.sel.r1;
    const cc = orig ? orig.c : this.sel.c1;
    const k = `${rr},${cc}`;
    const existing = targetSh.cells[k] || { value: "", style: {} };
    existing.value = val;
    targetSh.cells[k] = existing;
  }

  /** F4 快捷键：循环切换公式栏光标处单元格引用的 $ 锁定状态（A1 → $A$1 → A$1 → $A1 → A1） */
  _toggleFormulaAbsRefAtCursor(fInput) {
    const val = fInput.value || "";
    if (!val.startsWith("=")) return;
    const pos = fInput.selectionStart ?? val.length;
    const re = /(\$?)([A-Z]{1,3})(\$?)(\d+)/gi;
    let m;
    while ((m = re.exec(val)) !== null) {
      const s = m.index;
      const e = s + m[0].length;
      if (pos >= s && pos <= e) {
        const [, ac, col, ar, row] = m;
        let nextRef;
        if (!ac && !ar) nextRef = `$${col.toUpperCase()}$${row}`;
        else if (ac && ar) nextRef = `${col.toUpperCase()}$${row}`;
        else if (!ac && ar) nextRef = `$${col.toUpperCase()}${row}`;
        else nextRef = `${col.toUpperCase()}${row}`;
        const nextVal = val.slice(0, s) + nextRef + val.slice(e);
        fInput.value = nextVal;
        fInput.setSelectionRange(s + nextRef.length, s + nextRef.length);
        this._writeFormulaToOrigin(nextVal);
        this.renderGrid();
        this._applyFormulaRefHighlights(nextVal);
        return;
      }
    }
  }

  /** 公式输入语法提示浮条（实时解析光标前最近的未闭合函数名） */
  _updateFormulaFnHint(val, cursorPos) {
    const hintEl = document.getElementById("rptFnHint");
    if (!hintEl) return;
    const s = String(val || "");
    if (!s.startsWith("=")) {
      hintEl.classList.remove("open");
      return;
    }
    const left = s.slice(0, Math.max(0, cursorPos ?? s.length));
    // 向左回溯找到最近的未闭合括号前的函数名
    let depth = 0;
    let openPos = -1;
    for (let i = left.length - 1; i >= 0; i--) {
      if (left[i] === ")") depth++;
      else if (left[i] === "(") {
        if (depth === 0) { openPos = i; break; }
        depth--;
      }
    }
    if (openPos <= 0) {
      hintEl.classList.remove("open");
      return;
    }
    const m = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(left.slice(0, openPos));
    if (!m) {
      hintEl.classList.remove("open");
      return;
    }
    const fn = m[1].toUpperCase();
    const SIGS = {
      SUM: ["SUM(区域1, [区域2], ...)", "求数值总和"],
      AVERAGE: ["AVERAGE(区域1, ...)", "求算术平均值"],
      COUNT: ["COUNT(区域1, ...)", "统计数值单元格个数"],
      COUNTA: ["COUNTA(区域1, ...)", "统计非空单元格个数"],
      MAX: ["MAX(区域1, ...)", "返回最大值"],
      MIN: ["MIN(区域1, ...)", "返回最小值"],
      MEDIAN: ["MEDIAN(区域1, ...)", "返回中位数"],
      STDEV: ["STDEV(区域1, ...)", "样本标准差"],
      LARGE: ["LARGE(区域, k)", "返回第 k 大值"],
      SMALL: ["SMALL(区域, k)", "返回第 k 小值"],
      IF: ["IF(条件, 真值, 假值)", "条件分支判断"],
      IFERROR: ["IFERROR(表达式, 兜底值)", "出错时返回兜底值"],
      IFNA: ["IFNA(表达式, 兜底值)", "#N/A 时返回兜底值"],
      AND: ["AND(条件1, 条件2, ...)", "全部为真时返回 TRUE"],
      OR: ["OR(条件1, 条件2, ...)", "任一为真时返回 TRUE"],
      NOT: ["NOT(条件)", "逻辑取反"],
      SUMIF: ["SUMIF(条件区, 条件, [求和区])", "单条件求和（支持 * ? 通配符）"],
      SUMIFS: ["SUMIFS(求和区, 条件区1, 条件1, ...)", "多条件求和"],
      COUNTIF: ["COUNTIF(区域, 条件)", "单条件计数（支持 * ? 通配符）"],
      COUNTIFS: ["COUNTIFS(区域1, 条件1, ...)", "多条件计数"],
      AVERAGEIF: ["AVERAGEIF(条件区, 条件, [均值区])", "单条件平均值"],
      SUMPRODUCT: ["SUMPRODUCT(区域1, 区域2, ...)", "对应元素相乘后求和"],
      SUBTOTAL: ["SUBTOTAL(功能号1-11, 区域)", "9=求和 1=均值 2=计数 4=最大 5=最小"],
      VLOOKUP: ["VLOOKUP(查找值, 表区域, 列序号, [精确0])", "纵向首列查找"],
      XLOOKUP: ["XLOOKUP(查找值, 查找列, 返回列, [未找到值])", "双向查找（支持跨 Sheet）"],
      INDEX: ["INDEX(区域, 行号, [列号])", "按行列号提取值"],
      MATCH: ["MATCH(查找值, 查找区域, [0精确])", "返回匹配位置序号"],
      ROUND: ["ROUND(数值, 小数位)", "四舍五入"],
      ROUNDUP: ["ROUNDUP(数值, 小数位)", "向上舍入"],
      ROUNDDOWN: ["ROUNDDOWN(数值, 小数位)", "向下舍入"],
      TEXT: ["TEXT(数值, 格式串)", "按指定数字/日期格式转文本"],
      TEXTJOIN: ["TEXTJOIN(分隔符, 忽略空值, 区域...)", "用分隔符拼接多格文本"],
      SUBSTITUTE: ["SUBSTITUTE(文本, 旧词, 新词, [第n次])", "文本替换"],
      FIND: ["FIND(子串, 文本, [起始位])", "区分大小写查找位置"],
      SEARCH: ["SEARCH(子串, 文本, [起始位])", "忽略大小写查找位置"],
      DATEDIF: ['DATEDIF(开始日, 结束日, "Y"|"M"|"D")', "计算日期间隔"],
      EDATE: ["EDATE(基准日, 月数偏移)", "加减指定月数"],
      EOMONTH: ["EOMONTH(基准日, 月数偏移)", "返回月末日期"],
      RANK: ["RANK(数值, 区域, [0降序/1升序])", "计算排名"],
      RMBUPPER: ["RMBUPPER(金额)", "转为财务中文人民币大写"],
      PY: ["PY(表达式或语句)", "安全沙箱 Python 公式：支持 cell/rng/nums/math/statistics/if/for"],
      YOY: ["YOY(本期, 同期)", "同比增长率 (%)"],
      MOM: ["MOM(本期, 上期)", "环比增长率 (%)"],
      PREV: ["PREV(单元格)", "取上一行同列值"],
      GROWTH: ["GROWTH(本期, 上期)", "安全增长率 (%)"],
      PCT_OF: ["PCT_OF(部分, 总计)", "安全占比 (%)"],
    };
    const hit = SIGS[fn];
    if (!hit) {
      hintEl.classList.remove("open");
      return;
    }
    hintEl.innerHTML = `<b>${hit[0]}</b><span>${hit[1]}</span>`;
    hintEl.classList.add("open");
  }

  /** 自动补齐公式末尾缺失的右括号（如 =SUM(C1:C4 -> =SUM(C1:C4)） */
  _autoCloseFormulaParens(val) {
    const s = String(val || "");
    if (!s.startsWith("=")) return s;
    let bal = 0;
    let inQ = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQ) { if (ch === inQ) inQ = ""; continue; }
      if (ch === '"' || ch === "'") { inQ = ch; continue; }
      if (ch === "(") bal++;
      else if (ch === ")") bal--;
    }
    return bal > 0 ? s + ")".repeat(bal) : s;
  }

  /** 公式自动补全联想下拉（在格内或公式栏输入 =su 等前缀时实时联想） */
  _closeFormulaAutocomplete() {
    document.getElementById("rptFnAcPop")?.remove();
    this._fnAcItems = [];
    this._fnAcIdx = 0;
  }

  _updateFormulaAutocomplete(inputEl) {
    if (!inputEl) { this._closeFormulaAutocomplete(); return; }
    const val = String(inputEl.value || "");
    if (!val.startsWith("=")) { this._closeFormulaAutocomplete(); return; }
    const pos = inputEl.selectionStart ?? val.length;
    const left = val.slice(0, pos);
    const m = /(?:^|[=+\-*/(,<>^&])([A-Za-z]{1,12})$/.exec(left);
    if (!m) { this._closeFormulaAutocomplete(); return; }
    const prefix = m[1].toUpperCase();
    const ALL_FNS = [
      ["SUM", "求和"], ["SUMIF", "单条件求和"], ["SUMIFS", "多条件求和"], ["SUMPRODUCT", "乘积求和"], ["SUBTOTAL", "分类汇总"],
      ["AVERAGE", "算术平均"], ["AVERAGEIF", "条件平均"], ["COUNT", "数值计数"], ["COUNTA", "非空计数"], ["COUNTIF", "单条件计数"], ["COUNTIFS", "多条件计数"],
      ["MAX", "最大值"], ["MIN", "最小值"], ["MEDIAN", "中位数"], ["STDEV", "标准差"], ["LARGE", "第k大"], ["SMALL", "第k小"], ["RANK", "排名"],
      ["IF", "条件分支"], ["IFERROR", "错误兜底"], ["IFNA", "#N/A兜底"], ["AND", "逻辑与"], ["OR", "逻辑或"], ["NOT", "逻辑非"], ["ISBLANK", "是否空格"], ["ISNUMBER", "是否数字"],
      ["VLOOKUP", "首列查找"], ["XLOOKUP", "双向跨表查找"], ["INDEX", "索引取值"], ["MATCH", "匹配序号"],
      ["ROUND", "四舍五入"], ["ROUNDUP", "向上舍入"], ["ROUNDDOWN", "向下舍入"], ["ABS", "绝对值"], ["INT", "向下取整"], ["MOD", "取余"], ["POWER", "幂运算"], ["SQRT", "平方根"],
      ["RMBUPPER", "人民币大写"], ["PY", "Python语句公式"], ["YOY", "同比增长率"], ["MOM", "环比增长率"], ["PREV", "上一行同列值"], ["GROWTH", "安全增长率(%)"], ["PCT_OF", "安全占比(%)"], ["HYPERLINK", "超链接"], ["ROWCOLOR", "整行染色"],
      ["TEXT", "格式化文本"], ["TEXTJOIN", "分隔符拼接"], ["CONCAT", "文本拼接"], ["SUBSTITUTE", "替换子串"], ["LEFT", "左截取"], ["RIGHT", "右截取"], ["MID", "中间截取"], ["LEN", "字符长度"], ["TRIM", "去首尾空格"], ["UPPER", "转大写"], ["LOWER", "转小写"], ["FIND", "查找位置"], ["SEARCH", "模糊查找"],
      ["TODAY", "今日日期"], ["YEAR", "取年份"], ["MONTH", "取月份"], ["DAY", "取日"], ["DATEDIF", "日期差"], ["EDATE", "月偏移"], ["EOMONTH", "月末日期"],
    ];
    const hits = ALL_FNS.filter(([fn]) => fn.startsWith(prefix)).slice(0, 8);
    if (!hits.length) { this._closeFormulaAutocomplete(); return; }
    this._fnAcItems = hits;
    this._fnAcIdx = 0;
    this._fnAcTokenStart = pos - m[1].length;
    this._fnAcTokenEnd = pos;
    let pop = document.getElementById("rptFnAcPop");
    if (!pop) {
      pop = document.createElement("div");
      pop.id = "rptFnAcPop";
      pop.className = "rpt-fn-ac";
      document.body.appendChild(pop);
    }
    pop.innerHTML = hits.map(([fn, desc], i) => `<button type="button" class="rpt-fn-ac-item ${i === 0 ? "active" : ""}" data-ac-idx="${i}"><b>${fn}</b><span>${desc}</span></button>`).join("");
    const rect = inputEl.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - 240, Math.max(8, rect.left))}px`;
    pop.style.top = `${Math.min(window.innerHeight - 220, rect.bottom + 2)}px`;
    pop.querySelectorAll("[data-ac-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._applyFormulaAcChoice(inputEl, Number(btn.dataset.acIdx));
      });
    });
  }

  _applyFormulaAcChoice(inputEl, idx) {
    const item = (this._fnAcItems || [])[idx];
    if (!item || !inputEl) return;
    const fn = item[0];
    const cur = String(inputEl.value || "");
    const ins = `${fn}(`;
    const next = cur.slice(0, this._fnAcTokenStart) + ins + cur.slice(this._fnAcTokenEnd);
    inputEl.value = next;
    const np = this._fnAcTokenStart + ins.length;
    inputEl.focus();
    inputEl.setSelectionRange(np, np);
    const fBar = document.getElementById("rptFormulaInput");
    if (fBar && fBar !== inputEl) fBar.value = next;
    this._writeFormulaToOrigin(next);
    this._closeFormulaAutocomplete();
    this._updateFormulaFnHint(next, np);
  }

  _handleFormulaAcKeydown(e, inputEl) {
    const pop = document.getElementById("rptFnAcPop");
    if (!pop || !this._fnAcItems?.length) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const len = this._fnAcItems.length;
      this._fnAcIdx = ((this._fnAcIdx || 0) + (e.key === "ArrowDown" ? 1 : -1) + len) % len;
      pop.querySelectorAll("[data-ac-idx]").forEach((b, i) => b.classList.toggle("active", i === this._fnAcIdx));
      return true;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      this._applyFormulaAcChoice(inputEl, this._fnAcIdx || 0);
      return true;
    }
    return false;
  }

  /** 公式编辑态：将鼠标点选或拖拽框选的单元格/区域坐标（支持格内编辑器与公式栏同步、Ctrl 多区逗号拼接、跨 Sheet 自动加表名前缀）插入光标处 */
  _insertRefIntoFormula(refStr, replaceTailLen = 0, forceComma = false) {
    const fBar = document.getElementById("rptFormulaInput");
    const targetInput = (this._activeFormulaInput && document.body.contains(this._activeFormulaInput)) ? this._activeFormulaInput : fBar;
    if (!targetInput) return 0;
    const orig = this._formulaOrigin;
    let finalRef = refStr;
    if (orig && orig.sheetIdx !== this.activeSheetIdx && this.sheet) {
      const shName = this.sheet.name || `Sheet${this.activeSheetIdx + 1}`;
      const quoted = /[\s!'()]/.test(shName) ? `'${shName.replace(/'/g, "''")}'` : shName;
      finalRef = `${quoted}!${refStr}`;
    }
    const cur = targetInput.value || "";
    const pos = targetInput.selectionStart ?? cur.length;
    const endPos = targetInput.selectionEnd ?? pos;
    const start = Math.max(0, pos - replaceTailLen);
    // 按住 Ctrl 点击新增选区时，若前一个字符已是坐标/右括号，自动补逗号分隔（如 =SUM(C1:C4,E1:E4）
    let prefixSep = "";
    if (replaceTailLen === 0 && forceComma && start > 0) {
      const prevCh = cur.slice(0, start).trimEnd().slice(-1);
      if (/[0-9A-Za-z)\u4e00-\u9fa5]/.test(prevCh)) prefixSep = ",";
    }
    const insText = prefixSep + finalRef;
    const next = cur.slice(0, start) + insText + cur.slice(endPos);
    targetInput.value = next;
    const nextPos = start + insText.length;
    targetInput.focus();
    targetInput.setSelectionRange(nextPos, nextPos);
    if (fBar && fBar !== targetInput) fBar.value = next;
    this._writeFormulaToOrigin(next);
    this._applyFormulaRefHighlights(next);
    this._updateFormulaFnHint(next, nextPos);
    this._closeFormulaAutocomplete();
    return insText.length;
  }

  /** 设计态 Excel 级静态公式实时求值引擎（含 #{...} 动态模板绑定的引用返回 null 保留公式原文；静态数据实时算出结果，支持 40+ Excel 函数、跨 Sheet 与命名区域） */
  _evalDesignStaticFormula(expr, depth = 0, ctxSheet = null, memo = null, visiting = null) {
    if (depth > 64 || typeof expr !== "string" || !expr.startsWith("=")) return null;
    if (expr.includes("#{")) return null;
    const curSheet = ctxSheet || this.sheet;
    const allSheets = this.report?.config?.sheets || [];
    const evalMemo = memo || this._renderEvalMemo || new Map();
    const visitSet = visiting || new Set();
    const DYN_SENTINEL = "__TH_DYN_BIND__";
    const findSheet = (nameRaw) => {
      if (!nameRaw) return curSheet;
      const clean = String(nameRaw).replace(/^'|'$/g, "").trim();
      return allSheets.find((s) => s.name === clean) || null;
    };
    let hasDynRef = false;
    const getRawVal = (sh, r, c) => {
      const raw = (sh?.cells || {})[`${r},${c}`]?.value;
      if (raw === undefined || raw === null) return "";
      if (typeof raw === "string") {
        if (raw.includes("#{")) { hasDynRef = true; return DYN_SENTINEL; }
        if (raw.startsWith("=")) {
          const mk = `${sh?.name || ""}:${r},${c}`;
          if (evalMemo.has(mk)) {
            const cached = evalMemo.get(mk);
            if (cached === null) { hasDynRef = true; return DYN_SENTINEL; }
            return cached;
          }
          if (visitSet.has(mk)) return "#REF!";
          visitSet.add(mk);
          const sub = this._evalDesignStaticFormula(raw, depth + 1, sh, evalMemo, visitSet);
          visitSet.delete(mk);
          evalMemo.set(mk, sub);
          if (sub === null) { hasDynRef = true; return DYN_SENTINEL; }
          return sub;
        }
      }
      return raw;
    };
    const toNum = (v) => {
      if (typeof v === "number") return Number.isFinite(v) ? v : null;
      const s = String(v ?? "").replace(/[,¥$￥%\s]/g, "");
      if (s === "") return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    };
    const parseRefWithSheet = (tok) => {
      const t = String(tok || "").trim();
      let sh = curSheet;
      let rest = t;
      const bang = t.lastIndexOf("!");
      if (bang > 0) {
        sh = findSheet(t.slice(0, bang));
        rest = t.slice(bang + 1);
      }
      if (!sh) return null;
      const [aS, bS] = rest.replace(/\$/g, "").split(":");
      const a = fromA1(aS);
      const b = bS ? fromA1(bS) : a;
      if (!a || !b) return null;
      return { sh, r1: Math.min(a.r, b.r), r2: Math.max(a.r, b.r), c1: Math.min(a.c, b.c), c2: Math.max(a.c, b.c) };
    };
    const iterRangeVals = (tok) => {
      const box = parseRefWithSheet(tok);
      if (!box) return [];
      const out = [];
      for (let rr = box.r1; rr <= box.r2; rr++) {
        for (let cc = box.c1; cc <= box.c2; cc++) out.push(getRawVal(box.sh, rr, cc));
      }
      return out;
    };
    const matchCond = (val, condRaw) => {
      const cond = String(condRaw ?? "").replace(/^["']|["']$/g, "");
      const mOp = /^(>=|<=|<>|!=|>|<|=)(.*)$/.exec(cond);
      if (mOp) {
        const op = mOp[1];
        const rhs = mOp[2].trim();
        const vn = toNum(val);
        const rn = toNum(rhs);
        if (vn !== null && rn !== null) {
          if (op === ">") return vn > rn;
          if (op === ">=") return vn >= rn;
          if (op === "<") return vn < rn;
          if (op === "<=") return vn <= rn;
          if (op === "=") return vn === rn;
          if (op === "<>" || op === "!=") return vn !== rn;
        }
        if (op === "=") return String(val) === rhs;
        if (op === "<>" || op === "!=") return String(val) !== rhs;
        return false;
      }
      if (cond.includes("*") || cond.includes("?")) {
        const pat = "^" + cond.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$";
        return new RegExp(pat, "i").test(String(val ?? ""));
      }
      const vn = toNum(val), cn = toNum(cond);
      if (vn !== null && cn !== null) return vn === cn;
      return String(val ?? "").toLowerCase() === cond.toLowerCase();
    };
    const splitArgs = (argStr) => {
      const res = [];
      let cur = "", d = 0, q = "";
      for (let i = 0; i < argStr.length; i++) {
        const ch = argStr[i];
        if (q) { cur += ch; if (ch === q) q = ""; continue; }
        if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
        if (ch === "(") d++;
        else if (ch === ")") d--;
        else if (ch === "," && d === 0) { res.push(cur.trim()); cur = ""; continue; }
        cur += ch;
      }
      if (cur.trim() !== "") res.push(cur.trim());
      return res;
    };
    const rmbUpper = (num) => {
      const n = Number(num);
      if (!Number.isFinite(n)) return "";
      const digits = "零壹贰叁肆伍陆柒捌玖";
      const units = ["", "拾", "佰", "仟"];
      const big = ["", "万", "亿"];
      const neg = n < 0 ? "负" : "";
      const absN = Math.round(Math.abs(n) * 100);
      const yuan = Math.floor(absN / 100);
      const jiao = Math.floor((absN % 100) / 10);
      const fen = absN % 10;
      let intStr = "";
      if (yuan === 0) intStr = "零元";
      else {
        let s = String(yuan), grpIdx = 0;
        while (s.length > 0) {
          const chunk = s.slice(-4);
          s = s.slice(0, -4);
          let part = "", zero = false;
          for (let i = 0; i < chunk.length; i++) {
            const d = Number(chunk[i]);
            const u = units[chunk.length - 1 - i];
            if (d === 0) zero = true;
            else {
              if (zero && part) part += "零";
              part += digits[d] + u;
              zero = false;
            }
          }
          if (part) intStr = part + (big[grpIdx] || "") + intStr;
          grpIdx++;
        }
        intStr += "元";
      }
      if (jiao === 0 && fen === 0) return neg + intStr + "整";
      return neg + intStr + (jiao ? `${digits[jiao]}角` : "零") + (fen ? `${digits[fen]}分` : "");
    };

    try {
      let s = expr.slice(1).trim();
      // 替换工作簿级命名区域（跳过引号内字符串）
      const named = this.report?.config?.namedRanges || {};
      const keys = Object.keys(named).sort((a, b) => b.length - a.length);
      if (keys.length) {
        const segs = s.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g);
        for (let i = 0; i < segs.length; i += 2) {
          keys.forEach((k) => {
            const escK = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            segs[i] = segs[i].replace(new RegExp(`(?<![A-Za-z0-9_\\u4e00-\\u9fa5])${escK}(?![A-Za-z0-9_\\u4e00-\\u9fa5(])`, "g"), named[k]);
          });
        }
        s = segs.join("");
      }

      // 顶层快捷函数：IFERROR / IFNA / RMBUPPER / IF / VLOOKUP / XLOOKUP
      const mIfe = /^(IFERROR|IFNA)\((.+)\)$/i.exec(s);
      if (mIfe) {
        const args = splitArgs(mIfe[2]);
        if (args.length >= 2) {
          const v0 = this._evalDesignStaticFormula(`=${args[0]}`, depth + 1, curSheet);
          const isErr = v0 === null || (typeof v0 === "string" && (mIfe[1].toUpperCase() === "IFNA" ? v0 === "#N/A" : v0.startsWith("#")));
          if (!isErr) return v0;
          const fb = args[1];
          if (/^["'].*["']$/.test(fb)) return fb.slice(1, -1);
          return this._evalDesignStaticFormula(`=${fb}`, depth + 1, curSheet) ?? fb;
        }
      }
      const mRmb = /^RMBUPPER\((.+)\)$/i.exec(s);
      if (mRmb) {
        const subV = this._evalDesignStaticFormula(`=${mRmb[1]}`, depth + 1, curSheet);
        return subV !== null && !hasDynRef ? rmbUpper(subV) : null;
      }
      const mIf = /^IF\((.+)\)$/i.exec(s);
      if (mIf) {
        const args = splitArgs(mIf[1]);
        if (args.length >= 2) {
          const condStr = args[0];
          const mCmp = /^(.+?)(>=|<=|<>|!=|=|>|<)(.+)$/.exec(condStr);
          let condOk = false;
          if (mCmp) {
            const lv = this._evalDesignStaticFormula(`=${mCmp[1].trim()}`, depth + 1, curSheet);
            const rv = this._evalDesignStaticFormula(`=${mCmp[3].trim()}`, depth + 1, curSheet);
            const ln = toNum(lv), rn = toNum(rv);
            const op = mCmp[2];
            if (ln !== null && rn !== null) {
              condOk = op === ">" ? ln > rn : op === ">=" ? ln >= rn : op === "<" ? ln < rn : op === "<=" ? ln <= rn : op === "=" ? ln === rn : ln !== rn;
            } else {
              const ls = String(lv ?? mCmp[1].trim().replace(/^["']|["']$/g, ""));
              const rs = String(rv ?? mCmp[3].trim().replace(/^["']|["']$/g, ""));
              condOk = op === "=" ? ls === rs : op === "<>" || op === "!=" ? ls !== rs : false;
            }
          }
          const branch = condOk ? args[1] : (args[2] ?? "");
          if (/^["'].*["']$/.test(branch)) return branch.slice(1, -1);
          const brVal = this._evalDesignStaticFormula(`=${branch}`, depth + 1, curSheet);
          return brVal !== null ? brVal : branch;
        }
      }
      const mVl = /^VLOOKUP\((.+)\)$/i.exec(s);
      if (mVl) {
        const args = splitArgs(mVl[1]);
        if (args.length >= 3) {
          const keyV = this._evalDesignStaticFormula(`=${args[0]}`, depth + 1, curSheet) ?? args[0].replace(/^["']|["']$/g, "");
          const box = parseRefWithSheet(args[1]);
          const colOffset = Math.max(1, Number(args[2]) || 1) - 1;
          if (box) {
            for (let rr = box.r1; rr <= box.r2; rr++) {
              if (String(getRawVal(box.sh, rr, box.c1)) === String(keyV)) {
                return getRawVal(box.sh, rr, box.c1 + colOffset);
              }
            }
            return "#N/A";
          }
        }
      }
      const mXl = /^XLOOKUP\((.+)\)$/i.exec(s);
      if (mXl) {
        const args = splitArgs(mXl[1]);
        if (args.length >= 3) {
          const keyV = this._evalDesignStaticFormula(`=${args[0]}`, depth + 1, curSheet) ?? args[0].replace(/^["']|["']$/g, "");
          const lookupVals = iterRangeVals(args[1]);
          const retVals = iterRangeVals(args[2]);
          const idx = lookupVals.findIndex((x) => String(x) === String(keyV));
          if (idx >= 0 && idx < retVals.length) return retVals[idx];
          return args[3] ? args[3].replace(/^["']|["']$/g, "") : "#N/A";
        }
      }

      // 迭代展开内层聚合/数学/统计/逻辑/文本/日期/索引函数
      const evalArgVal = (tok) => {
        const t = String(tok || "").trim();
        if (/^["'].*["']$/.test(t)) return t.slice(1, -1);
        const box = parseRefWithSheet(t);
        if (box) return getRawVal(box.sh, box.r1, box.c1);
        if (Number.isFinite(Number(t)) && t !== "") return Number(t);
        const sub = this._evalDesignStaticFormula(`=${t}`, depth + 1, curSheet);
        return sub !== null ? sub : t;
      };
      const fmtIsoDate = (dt) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
      const parseIsoDate = (v) => {
        const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(String(v ?? "").trim());
        return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
      };

      for (let pass = 0; pass < 5; pass++) {
        const prev = s;
        s = s.replace(/\b(SUM|AVERAGE|AVG|COUNT|COUNTA|MAX|MIN|MEDIAN|STDEV|LARGE|SMALL|RANK|SUBTOTAL|SUMPRODUCT|ROUND|ROUNDUP|ROUNDDOWN|ABS|INT|MOD|POWER|SQRT|YOY|MOM|RMBUPPER|AND|OR|NOT|ISBLANK|ISNUMBER|SUMIF|SUMIFS|COUNTIF|COUNTIFS|AVERAGEIF|TEXTJOIN|CONCAT|CONCATENATE|SUBSTITUTE|LEFT|RIGHT|MID|LEN|UPPER|LOWER|TRIM|TODAY|YEAR|MONTH|DAY|DATEDIF|EDATE|EOMONTH|MATCH|INDEX)\(([^()]*)\)/gi, (full, fn, argStr) => {
          const f = fn.toUpperCase();
          const args = splitArgs(argStr);
          if (f === "TODAY") {
            const d = new Date();
            return JSON.stringify(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
          }
          if (f === "YEAR" || f === "MONTH" || f === "DAY") {
            const dt = parseIsoDate(evalArgVal(args[0]));
            if (!dt) return "0";
            return String(f === "YEAR" ? dt.getUTCFullYear() : f === "MONTH" ? dt.getUTCMonth() + 1 : dt.getUTCDate());
          }
          if (f === "EDATE" || f === "EOMONTH") {
            const dt = parseIsoDate(evalArgVal(args[0]));
            const months = Number(evalArgVal(args[1])) || 0;
            if (!dt) return '""';
            const y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + months, da = dt.getUTCDate();
            const res = f === "EOMONTH" ? new Date(Date.UTC(y, mo + 1, 0)) : new Date(Date.UTC(y, mo, Math.min(da, new Date(Date.UTC(y, mo + 1, 0)).getUTCDate())));
            return JSON.stringify(fmtIsoDate(res));
          }
          if (f === "DATEDIF") {
            const d1 = parseIsoDate(evalArgVal(args[0])), d2 = parseIsoDate(evalArgVal(args[1]));
            const unit = String(evalArgVal(args[2]) || "D").toUpperCase();
            if (!d1 || !d2) return "0";
            if (unit === "Y") return String(d2.getUTCFullYear() - d1.getUTCFullYear());
            if (unit === "M") return String((d2.getUTCFullYear() - d1.getUTCFullYear()) * 12 + (d2.getUTCMonth() - d1.getUTCMonth()));
            return String(Math.round((d2 - d1) / 86400000));
          }
          if (f === "AND" || f === "OR" || f === "NOT") {
            const evalBool = (a) => {
              const mCmp = /^(.+?)(>=|<=|<>|!=|=|>|<)(.+)$/.exec(a);
              if (mCmp) {
                const lv = evalArgVal(mCmp[1]), rv = evalArgVal(mCmp[3]);
                const ln = toNum(lv), rn = toNum(rv), op = mCmp[2];
                if (ln !== null && rn !== null) return op === ">" ? ln > rn : op === ">=" ? ln >= rn : op === "<" ? ln < rn : op === "<=" ? ln <= rn : op === "=" ? ln === rn : ln !== rn;
                return op === "=" ? String(lv) === String(rv) : (op === "<>" || op === "!=") ? String(lv) !== String(rv) : false;
              }
              const v = evalArgVal(a);
              return Boolean(v && v !== "0" && String(v).toUpperCase() !== "FALSE");
            };
            const res = f === "NOT" ? !evalBool(args[0]) : f === "AND" ? args.every(evalBool) : args.some(evalBool);
            return res ? "1" : "0";
          }
          if (f === "ISBLANK") return String(evalArgVal(args[0]) ?? "").trim() === "" ? "1" : "0";
          if (f === "ISNUMBER") return toNum(evalArgVal(args[0])) !== null ? "1" : "0";
          if (f === "LEFT" || f === "RIGHT" || f === "MID" || f === "LEN" || f === "UPPER" || f === "LOWER" || f === "TRIM" || f === "SUBSTITUTE") {
            const txt = String(evalArgVal(args[0]) ?? "");
            if (f === "LEN") return String(txt.length);
            if (f === "UPPER") return JSON.stringify(txt.toUpperCase());
            if (f === "LOWER") return JSON.stringify(txt.toLowerCase());
            if (f === "TRIM") return JSON.stringify(txt.trim());
            if (f === "LEFT") return JSON.stringify(txt.slice(0, Math.max(0, Number(evalArgVal(args[1]) || 1))));
            if (f === "RIGHT") { const k = Math.max(0, Number(evalArgVal(args[1]) || 1)); return JSON.stringify(k ? txt.slice(-k) : ""); }
            if (f === "MID") return JSON.stringify(txt.slice(Math.max(0, Number(evalArgVal(args[1]) || 1) - 1), Math.max(0, Number(evalArgVal(args[1]) || 1) - 1) + Math.max(0, Number(evalArgVal(args[2]) || 0))));
            return JSON.stringify(txt.replaceAll(String(evalArgVal(args[1]) ?? ""), String(evalArgVal(args[2]) ?? "")));
          }
          if (f === "CONCAT" || f === "CONCATENATE" || f === "TEXTJOIN") {
            const sep = f === "TEXTJOIN" ? String(evalArgVal(args[0]) ?? "") : "";
            const ignoreEmpty = f === "TEXTJOIN" ? String(evalArgVal(args[1])).toUpperCase() !== "FALSE" : false;
            const srcArgs = f === "TEXTJOIN" ? args.slice(2) : args;
            const parts = [];
            srcArgs.forEach((p) => {
              if (p.includes(":")) iterRangeVals(p).forEach((v) => { const sv = String(v ?? ""); if (!ignoreEmpty || sv.trim() !== "") parts.push(sv); });
              else { const sv = String(evalArgVal(p) ?? ""); if (!ignoreEmpty || sv.trim() !== "") parts.push(sv); }
            });
            return JSON.stringify(parts.join(sep));
          }
          if (f === "SUMIF" || f === "COUNTIF" || f === "AVERAGEIF") {
            const cVals = iterRangeVals(args[0]);
            const sVals = (f === "SUMIF" || f === "AVERAGEIF") ? (args[2] ? iterRangeVals(args[2]) : cVals) : [];
            let acc = 0, cnt = 0;
            cVals.forEach((v, i) => {
              if (matchCond(v, args[1])) {
                cnt++;
                if (f === "COUNTIF") acc += 1;
                else acc += toNum(sVals[i]) || 0;
              }
            });
            return String(f === "AVERAGEIF" ? (cnt ? acc / cnt : 0) : acc);
          }
          if (f === "SUMIFS" || f === "COUNTIFS") {
            const sumVals = f === "SUMIFS" ? iterRangeVals(args[0]) : [];
            const pairStart = f === "SUMIFS" ? 1 : 0;
            const pairs = [];
            for (let i = pairStart; i + 1 < args.length; i += 2) pairs.push([iterRangeVals(args[i]), args[i + 1]]);
            const nLen = pairs[0]?.[0]?.length || 0;
            let acc = 0;
            for (let idx = 0; idx < nLen; idx++) {
              if (pairs.every(([arr, cond]) => matchCond(arr[idx], cond))) {
                acc += f === "COUNTIFS" ? 1 : (toNum(sumVals[idx]) || 0);
              }
            }
            return String(acc);
          }
          if (f === "SUMPRODUCT") {
            const arrs = args.map((p) => (p.includes(":") ? iterRangeVals(p).map((v) => toNum(v) || 0) : [toNum(evalArgVal(p)) || 0]));
            const nLen = arrs[0]?.length || 0;
            let acc = 0;
            for (let i = 0; i < nLen; i++) {
              let prod = 1;
              for (const a of arrs) prod *= (a[i] ?? 0);
              acc += prod;
            }
            return String(acc);
          }
          if (f === "SUBTOTAL") {
            const code = Number(evalArgVal(args[0])) || 9;
            const nums = args.slice(1).flatMap((p) => (p.includes(":") ? iterRangeVals(p) : [evalArgVal(p)])).map(toNum).filter((x) => x !== null);
            if (!nums.length) return "0";
            if (code === 1 || code === 101) return String(nums.reduce((a, b) => a + b, 0) / nums.length);
            if (code === 2 || code === 102) return String(nums.length);
            if (code === 4 || code === 104) return String(Math.max(...nums));
            if (code === 5 || code === 105) return String(Math.min(...nums));
            return String(nums.reduce((a, b) => a + b, 0));
          }
          if (f === "LARGE" || f === "SMALL") {
            const nums = iterRangeVals(args[0]).map(toNum).filter((x) => x !== null).sort((a, b) => (f === "LARGE" ? b - a : a - b));
            const k = Math.max(1, Number(evalArgVal(args[1])) || 1) - 1;
            return String(nums[k] ?? 0);
          }
          if (f === "RANK") {
            const target = toNum(evalArgVal(args[0])) ?? 0;
            const asc = Number(evalArgVal(args[2] || 0)) === 1;
            const nums = iterRangeVals(args[1]).map(toNum).filter((x) => x !== null).sort((a, b) => (asc ? a - b : b - a));
            const idx = nums.indexOf(target);
            return String(idx >= 0 ? idx + 1 : 0);
          }
          if (f === "YOY" || f === "MOM") {
            const cur = toNum(evalArgVal(args[0])), base = toNum(evalArgVal(args[1]));
            if (cur === null || base === null || base === 0) return "0";
            return String(Math.round(((cur - base) / Math.abs(base)) * 10000) / 100);
          }
          if (f === "RMBUPPER") {
            const val = toNum(evalArgVal(args[0]));
            if (val === null) return JSON.stringify("");
            const neg = val < 0 ? "负" : "";
            const n = Math.round(Math.abs(val) * 100);
            const digits = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
            const intUnits = ["", "拾", "佰", "仟"];
            const bigUnits = ["", "万", "亿", "兆"];
            let intPart = Math.floor(n / 100);
            const jiao = Math.floor((n % 100) / 10);
            const fen = n % 10;
            let intStr = "";
            if (intPart === 0) intStr = "零元";
            else {
              let grpIdx = 0;
              while (intPart > 0) {
                const grp = intPart % 10000;
                if (grp > 0) {
                  let gs = ""; let zeroFlag = false;
                  for (let p = 0; p < 4; p++) {
                    const d = Math.floor(grp / Math.pow(10, p)) % 10;
                    if (d === 0) { if (gs && !zeroFlag) { gs = "零" + gs; zeroFlag = true; } }
                    else { gs = digits[d] + intUnits[p] + gs; zeroFlag = false; }
                  }
                  intStr = gs + bigUnits[grpIdx] + intStr;
                } else if (intStr && !intStr.startsWith("零")) {
                  intStr = "零" + intStr;
                }
                intPart = Math.floor(intPart / 10000);
                grpIdx++;
              }
              intStr = intStr.replace(/零+$/g, "") + "元";
            }
            const decStr = (jiao === 0 && fen === 0)
              ? "整"
              : `${jiao ? `${digits[jiao]}角` : "零"}${fen ? `${digits[fen]}分` : ""}`;
            return JSON.stringify(`${neg}${intStr}${decStr}`);
          }
          if (f === "MOD" || f === "POWER" || f === "SQRT") {
            const a0 = toNum(evalArgVal(args[0])) ?? 0;
            const a1 = toNum(evalArgVal(args[1])) ?? 1;
            if (f === "SQRT") return String(a0 >= 0 ? Math.sqrt(a0) : 0);
            if (f === "POWER") return String(Math.pow(a0, a1));
            return String(a1 !== 0 ? a0 % a1 : 0);
          }
          if (f === "MATCH") {
            const keyV = evalArgVal(args[0]);
            const arr = iterRangeVals(args[1]);
            const idx = arr.findIndex((x) => String(x) === String(keyV));
            return idx >= 0 ? String(idx + 1) : "0";
          }
          if (f === "INDEX") {
            const box = parseRefWithSheet(args[0]);
            const rOff = Math.max(1, Number(evalArgVal(args[1])) || 1) - 1;
            const cOff = Math.max(1, Number(evalArgVal(args[2] || 1)) || 1) - 1;
            if (box) {
              const v = getRawVal(box.sh, box.r1 + rOff, box.c1 + cOff);
              return toNum(v) !== null ? String(toNum(v)) : JSON.stringify(String(v));
            }
            return "0";
          }
          if (f === "HLOOKUP") {
            const keyV = evalArgVal(args[0]);
            const box = parseRefWithSheet(args[1]);
            const rOff = Math.max(1, Number(evalArgVal(args[2] || 1)) || 1) - 1;
            if (box) {
              for (let cc = box.c1; cc <= box.c2; cc++) {
                const hv = getRawVal(box.sh, box.r1, cc);
                if (String(hv) === String(keyV) || (toNum(hv) !== null && toNum(hv) === toNum(keyV))) {
                  const rv = getRawVal(box.sh, Math.min(box.r2, box.r1 + rOff), cc);
                  return toNum(rv) !== null ? String(toNum(rv)) : JSON.stringify(String(rv));
                }
              }
            }
            return JSON.stringify("#N/A");
          }
          if (f === "COUNTBLANK") {
            let blankCnt = 0;
            args.forEach((p) => {
              iterRangeVals(p).forEach((v) => { if (String(v ?? "").trim() === "") blankCnt++; });
            });
            return String(blankCnt);
          }
          if (f === "CEILING" || f === "CEIL" || f === "FLOOR") {
            const n0 = toNum(evalArgVal(args[0])) ?? 0;
            return String(f === "FLOOR" ? Math.floor(n0) : Math.ceil(n0));
          }
          if (f === "VALUE") {
            const n0 = toNum(evalArgVal(args[0]));
            return n0 !== null ? String(n0) : JSON.stringify("#VALUE!");
          }
          if (f === "REPT") {
            const txt = String(evalArgVal(args[0]) ?? "");
            const cnt = Math.max(0, Math.min(200, Number(evalArgVal(args[1])) || 0));
            return JSON.stringify(txt.repeat(cnt));
          }
          if (f === "FIND" || f === "SEARCH") {
            const sub = String(evalArgVal(args[0]) ?? "");
            const hay = String(evalArgVal(args[1]) ?? "");
            const start = Math.max(1, Number(evalArgVal(args[2] || 1)) || 1) - 1;
            const pos = f === "SEARCH" ? hay.toLowerCase().indexOf(sub.toLowerCase(), start) : hay.indexOf(sub, start);
            return pos >= 0 ? String(pos + 1) : JSON.stringify("#VALUE!");
          }
          if (["ROUND", "ROUNDUP", "ROUNDDOWN", "ABS", "INT"].includes(f)) {
            const v0 = evalArgVal(args[0]);
            const n0 = toNum(v0);
            if (n0 === null) return "0";
            const d = Number(evalArgVal(args[1] || 0)) || 0;
            const fac = Math.pow(10, d);
            if (f === "ABS") return String(Math.abs(n0));
            if (f === "INT") return String(Math.floor(n0));
            if (f === "ROUND") return String(Math.round(n0 * fac) / fac);
            if (f === "ROUNDUP") return String((n0 >= 0 ? Math.ceil(n0 * fac) : Math.floor(n0 * fac)) / fac);
            return String(Math.trunc(n0 * fac) / fac);
          }
          const nums = [];
          let nonEmpty = 0;
          args.forEach((p) => {
            if (p.includes(":")) {
              iterRangeVals(p).forEach((v) => {
                if (String(v ?? "").trim() !== "") nonEmpty++;
                const n = toNum(v);
                if (n !== null) nums.push(n);
              });
            } else {
              const box = parseRefWithSheet(p);
              if (box) {
                const v = getRawVal(box.sh, box.r1, box.c1);
                if (String(v ?? "").trim() !== "") nonEmpty++;
                const n = toNum(v);
                if (n !== null) nums.push(n);
              } else {
                const n = toNum(p);
                if (n !== null) { nums.push(n); nonEmpty++; }
              }
            }
          });
          if (f === "COUNTA") return String(nonEmpty);
          if (!nums.length) return "0";
          if (f === "SUM") return String(nums.reduce((a, b) => a + b, 0));
          if (f === "AVERAGE" || f === "AVG") return String(nums.reduce((a, b) => a + b, 0) / nums.length);
          if (f === "COUNT") return String(nums.length);
          if (f === "MAX") return String(Math.max(...nums));
          if (f === "MIN") return String(Math.min(...nums));
          if (f === "MEDIAN") {
            const sorted = [...nums].sort((a, b) => a - b);
            const mid = Math.floor(sorted.length / 2);
            return String(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
          }
          if (f === "STDEV") {
            if (nums.length < 2) return "0";
            const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
            const variance = nums.reduce((acc, x) => acc + Math.pow(x - mean, 2), 0) / (nums.length - 1);
            return String(Math.round(Math.sqrt(variance) * 10000) / 10000);
          }
          return "0";
        });
        if (s === prev) break;
      }

      if (hasDynRef) return null;

      // 替换跨 Sheet 单元格引用与本表单元格引用（仅在引号外替换，防止 "A1" 文本常量被误替）
      const refSegs = s.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'(?!\s*!))/g);
      for (let ri = 0; ri < refSegs.length; ri += 2) {
        refSegs[ri] = refSegs[ri].replace(/((?:'[^']+'|[A-Za-z0-9_\u4e00-\u9fa5]+)!\$?[A-Z]{1,3}\$?\d+)/g, (tok) => {
          const box = parseRefWithSheet(tok);
          if (!box) return "0";
          const v = getRawVal(box.sh, box.r1, box.c1);
          const n = toNum(v);
          return n !== null ? String(n) : JSON.stringify(String(v));
        });
        refSegs[ri] = refSegs[ri].replace(/(?<![A-Za-z0-9_!"'])\$?([A-Z]{1,3})\$?(\d+)\b/g, (_, colL, rowS) => {
          const p = fromA1(`${colL}${rowS}`);
          if (!p) return "0";
          const v = getRawVal(curSheet, p.r, p.c);
          const n = toNum(v);
          return n !== null ? String(n) : JSON.stringify(String(v));
        });
      }
      s = refSegs.join("");
      if (hasDynRef) return null;
      if (/^"[^"]*"$/.test(s)) return s.slice(1, -1);
      // 支持 Excel & 文本拼接运算
      if (s.includes("&")) {
        const parts = s.split("&").map((p) => p.trim().replace(/^["']|["']$/g, ""));
        return parts.join("");
      }
      if (/^[0-9+\-*/().\s]+$/.test(s)) {
        const v = Function(`"use strict"; return (${s});`)();
        if (typeof v === "number") {
          if (!Number.isFinite(v)) return "#DIV/0!";
          return Math.round(v * 10000) / 10000;
        }
      }
    } catch { /* ignore */ }
    return null;
  }

  /** 清洗单元格局部富文本 HTML，仅保留安全内联格式标签 */
  _sanitizeCellRichHtml(raw) {
    const tmp = document.createElement("div");
    tmp.innerHTML = String(raw || "");
    const allow = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "SPAN", "SUP", "SUB", "BR", "FONT"]);
    const walk = (node) => {
      [...node.childNodes].forEach((ch) => {
        if (ch.nodeType === 3) return;
        if (ch.nodeType !== 1) { ch.remove(); return; }
        if (!allow.has(ch.tagName)) {
          while (ch.firstChild) node.insertBefore(ch.firstChild, ch);
          ch.remove();
          return;
        }
        [...ch.attributes].forEach((attr) => {
          const nm = attr.name.toLowerCase();
          if (nm === "style") {
            const safeStyle = attr.value
              .split(";")
              .map((p) => p.trim())
              .filter((p) => /^(color|background-color|background|font-weight|font-style|text-decoration|font-size)\s*:/i.test(p))
              .join(";");
            if (safeStyle) ch.setAttribute("style", safeStyle);
            else ch.removeAttribute("style");
          } else if (ch.tagName === "FONT" && nm === "color" && /^#[0-9a-f]{3,6}$/i.test(attr.value.trim())) {
            // allow
          } else {
            ch.removeAttribute(attr.name);
          }
        });
        walk(ch);
      });
    };
    walk(tmp);
    return tmp.innerHTML;
  }

  /** 单元格局部富文本编辑器（支持同格内部分文字加粗/斜体/标红/标蓝/荧光高亮/上下标） */
  _openCellRichTextModal(r, c) {
    if (!this.sheet) return;
    if (this._isCellProtectedLocked(r, c)) {
      showToast("当前单元格处于保护锁定状态", "info");
      return;
    }
    const cell = this.getCell(r, c);
    const old = document.getElementById("rptRichCellModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptRichCellModal";
    mask.className = "modal-backdrop open";
    const initHtml = cell.richHtml || String(cell.value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
    mask.innerHTML = `<div class="modal-card" style="width:460px;max-width:94vw;">
      <div class="modal-head"><h3>局部富文本编辑 · ${toA1(r, c)}</h3><button type="button" class="btn btn-xs btn-ghost" id="rcClose">✕</button></div>
      <div class="modal-body" style="display:grid;gap:8px;">
        <div style="display:flex;flex-wrap:wrap;gap:4px;">
          <button type="button" class="btn btn-xs" data-rc-cmd="bold" style="font-weight:700;">B</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="italic" style="font-style:italic;">I</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="underline" style="text-decoration:underline;">U</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="strikeThrough" style="text-decoration:line-through;">S</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="superscript">X²</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="subscript">X₂</button>
          <button type="button" class="btn btn-xs" data-rc-color="#DC2626" style="color:#DC2626;font-weight:700;">红字</button>
          <button type="button" class="btn btn-xs" data-rc-color="#2563EB" style="color:#2563EB;font-weight:700;">蓝字</button>
          <button type="button" class="btn btn-xs" data-rc-color="#15803D" style="color:#15803D;font-weight:700;">绿字</button>
          <button type="button" class="btn btn-xs" data-rc-bg="#FEF08A" style="background:#FEF08A;color:#854D0E;">黄底</button>
          <button type="button" class="btn btn-xs" data-rc-cmd="removeFormat">清格式</button>
        </div>
        <div id="rcEditor" contenteditable="true" style="min-height:92px;max-height:220px;overflow:auto;padding:8px 10px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-surface);font-size:13px;line-height:1.5;outline:none;">${initHtml}</div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn btn-xs" id="rcClearRich">还原纯文本</button>
        <button type="button" class="btn btn-xs" id="rcCancel">取消</button>
        <button type="button" class="btn btn-xs btn-primary" id="rcOk">确定应用</button>
      </div>
    </div>`;
    document.body.appendChild(mask);
    const ed = mask.querySelector("#rcEditor");
    ed?.focus();
    mask.querySelectorAll("[data-rc-cmd]").forEach((b) => {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => document.execCommand(b.dataset.rcCmd, false, null);
    });
    mask.querySelectorAll("[data-rc-color]").forEach((b) => {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => document.execCommand("foreColor", false, b.dataset.rcColor);
    });
    mask.querySelectorAll("[data-rc-bg]").forEach((b) => {
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => { if (!document.execCommand("hiliteColor", false, b.dataset.rcBg)) document.execCommand("backColor", false, b.dataset.rcBg); };
    });
    const close = () => mask.remove();
    mask.querySelector("#rcClose").onclick = close;
    mask.querySelector("#rcCancel").onclick = close;
    mask.querySelector("#rcClearRich").onclick = () => {
      this.snapshot();
      const target = this.getCell(r, c);
      delete target.richHtml;
      this.renderGrid();
      close();
      showToast("已还原为纯文本", "info");
    };
    mask.querySelector("#rcOk").onclick = () => {
      this.snapshot();
      const cleanHtml = this._sanitizeCellRichHtml(ed.innerHTML);
      const plain = (ed.innerText || "").replace(/\r/g, "").replace(/\n$/, "");
      this.sheet.cells = this.sheet.cells || {};
      const target = this.sheet.cells[`${r},${c}`] || { value: "", style: {} };
      target.value = plain;
      if (/<(b|strong|i|em|u|s|strike|span|sup|sub|font)\b/i.test(cleanHtml)) {
        target.richHtml = cleanHtml;
      } else {
        delete target.richHtml;
      }
      this.sheet.cells[`${r},${c}`] = target;
      this.renderGrid();
      this.syncSelectionUI();
      close();
      showToast("已保存单元格局部富文本", "ok");
    };
  }

  /** Excel 同款 Ctrl+E 智能填充（Flash Fill）：按样例格对比左侧相邻列自动推断规律并批量填充整列 */
  _flashFillColumn() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    if (c1 <= 0) {
      showToast("智能填充 (Ctrl+E) 需放在源数据列右侧，先在第一行填入样例后再按 Ctrl+E", "info");
      return;
    }
    const rows = this.sheet.rows || 14;
    const getV = (rr, cc) => String((this.sheet.cells || {})[`${rr},${cc}`]?.value ?? "").trim();
    // 找当前格或上方最近的非空样例行
    let sampleR = -1;
    for (let rr = r1; rr >= 0; rr--) {
      if (getV(rr, c1)) { sampleR = rr; break; }
    }
    if (sampleR < 0) {
      showToast("请先在目标列填入 1 条样例（例如提取左侧编码前缀或拼接相邻列）再按 Ctrl+E", "info");
      return;
    }
    const ex = getV(sampleR, c1);
    const src1 = getV(sampleR, c1 - 1);
    const src2 = c1 >= 2 ? getV(sampleR, c1 - 2) : "";
    if (!src1) {
      showToast("左侧相邻列样例行为空，无法推断规律", "info");
      return;
    }

    let transform = null;
    let desc = "";
    // 1. 识别分隔符提取（如 "A-001" -> "A" 或 "001"）
    for (const sep of ["-", "_", "/", " ", ":", "：", "（", "("]) {
      const parts = src1.split(sep);
      if (parts.length >= 2) {
        const idx = parts.findIndex((p) => p.trim() === ex);
        if (idx >= 0) {
          transform = (a) => (a.split(sep)[idx] ?? "").trim();
          desc = `按 "${sep}" 提取第 ${idx + 1} 段`;
          break;
        }
      }
    }
    // 2. 识别左侧两列拼接（src2 + sep + src1 或 src1 + sep + src2）
    if (!transform && src2) {
      for (const sep of ["", "-", " ", "_", "/", "·"]) {
        if (`${src2}${sep}${src1}` === ex) {
          transform = (a, b) => `${b}${sep}${a}`;
          desc = `拼接 ${colToLetters(c1 - 2)} 与 ${colToLetters(c1 - 1)} 列`;
          break;
        }
        if (`${src1}${sep}${src2}` === ex) {
          transform = (a, b) => `${a}${sep}${b}`;
          desc = `拼接 ${colToLetters(c1 - 1)} 与 ${colToLetters(c1 - 2)} 列`;
          break;
        }
      }
    }
    // 3. 识别大小写转换
    if (!transform && ex === src1.toUpperCase() && ex !== src1) {
      transform = (a) => a.toUpperCase();
      desc = "转为全大写";
    } else if (!transform && ex === src1.toLowerCase() && ex !== src1) {
      transform = (a) => a.toLowerCase();
      desc = "转为全小写";
    }
    // 4. 识别定长前缀/后缀提取或前后缀包裹
    if (!transform && src1.startsWith(ex) && ex.length > 0 && ex.length < src1.length) {
      const len = ex.length;
      transform = (a) => a.slice(0, len);
      desc = `提取前 ${len} 位`;
    } else if (!transform && src1.endsWith(ex) && ex.length > 0 && ex.length < src1.length) {
      const len = ex.length;
      transform = (a) => a.slice(-len);
      desc = `提取后 ${len} 位`;
    } else if (!transform && ex.includes(src1)) {
      const pIdx = ex.indexOf(src1);
      const pfx = ex.slice(0, pIdx);
      const sfx = ex.slice(pIdx + src1.length);
      transform = (a) => `${pfx}${a}${sfx}`;
      desc = "添加固定前后缀";
    }

    if (!transform) {
      showToast("未能从当前样例推断出确定规律（支持分隔符拆分、两列拼接、前后缀提取/包裹与大小写）", "info");
      return;
    }

    this.snapshot();
    let filled = 0;
    for (let rr = sampleR + 1; rr < rows; rr++) {
      const a = getV(rr, c1 - 1);
      const b = c1 >= 2 ? getV(rr, c1 - 2) : "";
      if (!a) break;
      if (this._isCellProtectedLocked(rr, c1)) continue;
      this.setCellValue(rr, c1, transform(a, b));
      filled++;
    }
    this.renderGrid();
    this.syncSelectionUI();
    showToast(`智能填充完成：${desc}（共填充 ${filled} 行）`, "ok");
  }

  /** 条件格式可视化规则管理器（查看/新增公式条件/上下排序/单条启停/删除） */
  _openCondFormatManagerModal() {
    if (!this.sheet) return;
    this.sheet.conditionalFormats = this.sheet.conditionalFormats || [];
    const old = document.getElementById("rptCfMgrModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptCfMgrModal";
    mask.className = "modal-backdrop open";
    const { r1, c1, r2, c2 } = this.normSel;
    const defRange = `${toA1(r1, c1)}:${toA1(r2, c2)}`;

    const renderBody = () => {
      const rules = this.sheet.conditionalFormats;
      const listHtml = rules.length
        ? rules.map((cf, i) => `
          <div style="display:flex;align-items:center;gap:6px;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:5px;background:var(--bg-surface);opacity:${cf.disabled ? 0.5 : 1};">
            <input type="checkbox" data-cfm-en="${i}" ${cf.disabled ? "" : "checked"} title="启用/停用" />
            <span class="mono" style="font-size:11.5px;min-width:68px;color:var(--accent);">${cf.range || ""}</span>
            <span style="flex:1;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${cf.op || cf.operator || ">"} <b>${String(cf.value ?? "").replace(/</g, "&lt;")}</b></span>
            <span style="width:18px;height:14px;border-radius:3px;border:1px solid var(--border-color);background:${cf.bg || "transparent"};color:${cf.color || "inherit"};font-size:10px;text-align:center;">A</span>
            <button type="button" class="btn btn-xs btn-ghost" data-cfm-up="${i}" ${i === 0 ? "disabled" : ""} title="上移优先级">↑</button>
            <button type="button" class="btn btn-xs btn-ghost" data-cfm-dn="${i}" ${i === rules.length - 1 ? "disabled" : ""} title="下移优先级">↓</button>
            <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-cfm-del="${i}" title="删除">✕</button>
          </div>`).join("")
        : `<div class="empty-tip" style="padding:12px 0;">暂无条件格式规则</div>`;
      mask.innerHTML = `<div class="modal-card" style="width:560px;max-width:95vw;">
        <div class="modal-head"><h3>条件格式规则管理器</h3><button type="button" class="btn btn-xs btn-ghost" id="cfmClose">✕</button></div>
        <div class="modal-body" style="display:grid;gap:10px;">
          <div style="display:grid;gap:5px;max-height:210px;overflow:auto;">${listHtml}</div>
          <div style="border-top:1px solid var(--border-subtle);padding-top:8px;display:grid;grid-template-columns:86px 96px 1fr 44px 44px auto;gap:5px;align-items:center;">
            <input class="ctrl-input mono" id="cfmRange" value="${defRange}" placeholder="A1:C10" />
            <select class="ctrl-select" id="cfmOp">
              <option value=">">大于 (&gt;)</option>
              <option value=">=">大于等于 (&gt;=)</option>
              <option value="<">小于 (&lt;)</option>
              <option value="<=">小于等于 (&lt;=)</option>
              <option value="=">等于 (=)</option>
              <option value="contains">包含文本</option>
              <option value="formula">自定义公式</option>
            </select>
            <input class="ctrl-input mono" id="cfmVal" placeholder="100 或 =C2>D2" />
            <input type="color" id="cfmBg" value="#DCFCE7" title="底色" style="width:40px;height:24px;border:1px solid var(--border-color);" />
            <input type="color" id="cfmFg" value="#15803D" title="字色" style="width:40px;height:24px;border:1px solid var(--border-color);" />
            <button type="button" class="btn btn-xs btn-primary" id="cfmAdd">+ 添加</button>
          </div>
        </div>
        <div class="modal-foot"><button type="button" class="btn btn-xs btn-primary" id="cfmDone">完成</button></div>
      </div>`;

      mask.querySelector("#cfmClose").onclick = () => mask.remove();
      mask.querySelector("#cfmDone").onclick = () => mask.remove();
      mask.querySelectorAll("[data-cfm-en]").forEach((cb) => {
        cb.onchange = () => { this.snapshot(); rules[Number(cb.dataset.cfmEn)].disabled = !cb.checked; this.renderGrid(); renderBody(); };
      });
      mask.querySelectorAll("[data-cfm-up]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cfmUp);
          if (i <= 0) return;
          this.snapshot();
          [rules[i - 1], rules[i]] = [rules[i], rules[i - 1]];
          this.renderGrid(); renderBody();
        };
      });
      mask.querySelectorAll("[data-cfm-dn]").forEach((b) => {
        b.onclick = () => {
          const i = Number(b.dataset.cfmDn);
          if (i >= rules.length - 1) return;
          this.snapshot();
          [rules[i], rules[i + 1]] = [rules[i + 1], rules[i]];
          this.renderGrid(); renderBody();
        };
      });
      mask.querySelectorAll("[data-cfm-del]").forEach((b) => {
        b.onclick = () => { this.snapshot(); rules.splice(Number(b.dataset.cfmDel), 1); this.renderGrid(); this.renderInspector(); renderBody(); };
      });
      mask.querySelector("#cfmAdd").onclick = () => {
        const range = (mask.querySelector("#cfmRange")?.value || defRange).trim().toUpperCase();
        const op = mask.querySelector("#cfmOp")?.value || ">";
        const value = (mask.querySelector("#cfmVal")?.value || "").trim();
        if (!value) { showToast("请输入阈值或公式条件", "info"); return; }
        this.snapshot();
        rules.push({ range, op, value, bg: mask.querySelector("#cfmBg")?.value || "#DCFCE7", color: mask.querySelector("#cfmFg")?.value || "#15803D" });
        this.renderGrid();
        this.renderInspector();
        renderBody();
      };
    };
    document.body.appendChild(mask);
    renderBody();
  }

  /** 设计态实时匹配条件格式规则（支持数值比较、文本包含、单条启停与自定义公式条件如 =C2>D2） */
  _matchCondFormatDesign(r, c, rawVal) {
    const rules = this.sheet?.conditionalFormats || [];
    if (!rules.length) return null;
    const s = String(rawVal ?? "").trim();
    if (s.startsWith("#{")) return null;
    const vn = Number(s.replace(/[,¥$￥%\s]/g, ""));
    for (const cf of rules) {
      if (cf.disabled || !cf.range) continue;
      const [p1s, p2s] = String(cf.range).toUpperCase().split(":");
      const a = fromA1(p1s);
      const b = p2s ? fromA1(p2s) : a;
      if (!a || !b) continue;
      const rMin = Math.min(a.r, b.r), rMax = Math.max(a.r, b.r);
      const cMin = Math.min(a.c, b.c), cMax = Math.max(a.c, b.c);
      if (r < rMin || r > rMax || c < cMin || c > cMax) continue;
      const op = String(cf.operator || cf.op || "").toLowerCase();
      let ok = false;
      if (op === "formula") {
        const rawExpr = String(cf.value || "").trim();
        const expr = rawExpr.startsWith("=") ? rawExpr : `=${rawExpr}`;
        const shifted = this._shiftFormulaRefs(expr, r - rMin, c - cMin);
        const res = this._evalDesignStaticFormula(shifted);
        ok = res === true || res === "TRUE" || (typeof res === "number" && res !== 0);
      } else if (!s) {
        continue;
      } else if (op === "contains") {
        ok = s.includes(String(cf.value ?? ""));
      } else {
        const tn = Number(cf.value);
        if (Number.isFinite(vn) && Number.isFinite(tn)) {
          if (op === "gt" || op === ">") ok = vn > tn;
          else if (op === "gte" || op === ">=") ok = vn >= tn;
          else if (op === "lt" || op === "<") ok = vn < tn;
          else if (op === "lte" || op === "<=") ok = vn <= tn;
          else if (op === "eq" || op === "=") ok = vn === tn;
          else if (op === "neq" || op === "!=") ok = vn !== tn;
        }
      }
      if (ok) return { bg: cf.bg || "", color: cf.color || "" };
    }
    return null;
  }

  _editCellComment(r, c) {
    if (!this.sheet) return;
    const cell = this.getCell(r, c);
    openQuickFormModal({
      title: `批注 · ${toA1(r, c)}`,
      fields: [{ name: "comment", label: "批注内容", type: "textarea", rows: 3, value: cell.comment || "", placeholder: "输入批注内容，留空清除" }],
      onConfirm: (vals) => {
        const next = String(vals.comment || "").trim();
        this.snapshot();
        this.sheet.cells = this.sheet.cells || {};
        const target = this.sheet.cells[`${r},${c}`] || { value: "", style: {} };
        if (next) target.comment = next;
        else delete target.comment;
        this.sheet.cells[`${r},${c}`] = target;
        this.renderGrid();
        showToast(next ? "单元格批注已保存" : "批注已清除", "ok");
      },
    });
  }

  _editCellValidation(r, c) {
    if (!this.sheet) return;
    const cell = this.getCell(r, c);
    const curOpts = Array.isArray(cell.validation?.options) ? cell.validation.options.join(",") : "";
    openQuickFormModal({
      title: `数据有效性 · ${toA1(r, c)}`,
      fields: [{ name: "raw", label: "下拉选项", type: "textarea", rows: 3, value: curOpts || "待审批,已通过,已驳回", placeholder: "逗号分隔选项，留空清除" }],
      onConfirm: (vals) => {
        const raw = String(vals.raw || "");
        const opts = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        this.snapshot();
        this.sheet.cells = this.sheet.cells || {};
        const { r1, c1, r2, c2 } = this.normSel;
        for (let rr = r1; rr <= r2; rr++) {
          for (let cc = c1; cc <= c2; cc++) {
            const k = `${rr},${cc}`;
            const tCell = this.sheet.cells[k] || { value: "", style: {} };
            if (opts.length) tCell.validation = { type: "list", options: opts };
            else delete tCell.validation;
            this.sheet.cells[k] = tCell;
          }
        }
        this.renderGrid();
        showToast(opts.length ? `已为选区配置 ${opts.length} 个下拉有效性选项` : "已清除数据有效性", "ok");
      },
    });
  }

  _openValidationPicker(r, c, anchorEl) {
    const cell = this.getCell(r, c);
    const opts = cell.validation?.options || [];
    if (!opts.length) return;
    const old = document.getElementById("rptValPickerPop");
    if (old) old.remove();
    const pop = document.createElement("div");
    pop.id = "rptValPickerPop";
    pop.className = "rib-popover open";
    pop.style.cssText = "position:fixed;z-index:2600;min-width:110px;padding:3px;";
    pop.innerHTML = `<div class="rib-pop-list">${opts.map((o) => `<button type="button" class="rib-pop-item" data-vopt="${String(o).replace(/"/g, "&quot;")}">${String(o).replace(/</g, "&lt;")}</button>`).join("")}</div>`;
    document.body.appendChild(pop);
    const rect = anchorEl.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - 130, Math.max(6, rect.left - 80))}px`;
    pop.style.top = `${Math.min(window.innerHeight - 160, rect.bottom + 2)}px`;
    const close = () => { pop.remove(); window.removeEventListener("mousedown", onOut, true); };
    const onOut = (ev) => { if (!pop.contains(ev.target)) close(); };
    window.addEventListener("mousedown", onOut, true);
    pop.querySelectorAll("[data-vopt]").forEach((b) => {
      b.addEventListener("click", () => {
        this.snapshot();
        this.setCellValue(r, c, b.dataset.vopt);
        close();
        this.renderGrid();
        this.syncSelectionUI();
      });
    });
  }

  toggleStyle(prop) {
    const cur = Boolean((this.getCell(this.sel.r1, this.sel.c1).style || {})[prop]);
    this.applyStyle({ [prop]: !cur });
  }

  mergeSelection() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) return;
    this.snapshot();
    this.sheet.merges = (this.sheet.merges || []).filter((m) => m.r2 < r1 || m.r1 > r2 || m.c2 < c1 || m.c1 > c2);
    this.sheet.merges.push({ r1, c1, r2, c2 });
    // 清空被覆盖非主格的残留内容，消除不可见幽灵数据污染 SUM / 排序 / 导出
    if (this.sheet.cells) {
      for (let rr = r1; rr <= r2; rr++) {
        for (let cc = c1; cc <= c2; cc++) {
          if (rr === r1 && cc === c1) continue;
          const k = `${rr},${cc}`;
          if (this.sheet.cells[k]) {
            this.sheet.cells[k].value = "";
            delete this.sheet.cells[k].formula;
          }
        }
      }
    }
    // 若合并区域内原有多个内嵌图片/图表，仅保留最后一个并归位主格，避免隐性堆叠
    const inMergeInline = (this.sheet.charts || []).filter(
      (ch) => (!ch.layoutMode || ch.layoutMode === "inline") && ch.cellRow != null && ch.cellCol != null &&
        Number(ch.cellRow) >= r1 && Number(ch.cellRow) <= r2 && Number(ch.cellCol) >= c1 && Number(ch.cellCol) <= c2
    );
    if (inMergeInline.length > 0) {
      const keep = inMergeInline[inMergeInline.length - 1];
      keep.cellRow = r1;
      keep.cellCol = c1;
      this._removeInlineWidgetsAtCell(r1, c1, keep);
    }
    this.renderGrid();
  }

  unmergeSelection() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    this.snapshot();
    this.sheet.merges = (this.sheet.merges || []).filter((m) => m.r2 < r1 || m.r1 > r2 || m.c2 < c1 || m.c1 > c2);
    this.renderGrid();
  }

  _computePrintBreak() {
    const pc = (this.report && this.report.config && this.report.config.printConfig) || {};
    if (pc.showPageBreak === false) return { breakCol: -1, breakRow: -1 };
    const isA3 = pc.paper === "A3";
    const isLand = pc.orientation === "landscape";
    const pageW = isA3 ? (isLand ? 1480 : 1040) : isLand ? 1040 : 720;
    const pageH = isA3 ? (isLand ? 1040 : 1480) : isLand ? 700 : 1000;

    const cols = this.sheet.cols || 10;
    const rows = this.sheet.rows || 14;
    let accW = 0, breakCol = -1;
    for (let c = 0; c < cols; c++) {
      accW += Number((this.sheet.colWidths || {})[String(c)] || 100);
      if (accW > pageW) { breakCol = Math.max(0, c - 1); break; }
    }
    let accH = 0, breakRow = -1;
    for (let r = 0; r < rows; r++) {
      accH += Number((this.sheet.rowHeights || {})[String(r)] || 26);
      if (accH > pageH) { breakRow = Math.max(0, r - 1); break; }
    }
    return { breakCol, breakRow };
  }

  /** 解析十六进制或 rgb/rgba 颜色为 [r,g,b]（用于暗色/浅色画布 WCAG 自动对比度计算） */
  _parseCssColorRgb(col) {
    const s = String(col || "").trim();
    if (!s || s === "transparent" || s === "none") return null;
    const h3 = /^#([0-9a-f]{3})$/i.exec(s);
    if (h3) {
      return [parseInt(h3[1][0] + h3[1][0], 16), parseInt(h3[1][1] + h3[1][1], 16), parseInt(h3[1][2] + h3[1][2], 16)];
    }
    const h6 = /^#([0-9a-f]{6})/i.exec(s);
    if (h6) {
      return [parseInt(h6[1].slice(0, 2), 16), parseInt(h6[1].slice(2, 4), 16), parseInt(h6[1].slice(4, 6), 16)];
    }
    const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return null;
  }

  _colorLuminance(rgb) {
    if (!rgb) return 0.5;
    return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  }

  _isDarkCanvas() {
    if (this.paperLightMode) return false;
    return document.documentElement.getAttribute("data-color-scheme") === "dark";
  }

  /** 将 #{ds.field} / #{ds.group(field)} 等绑定表达式转为高可读语义芯片（双击与公式栏仍为原始代码） */
  _buildSemanticBindHtml(valStr, cellIsLight) {
    const raw = String(valStr || "").trim();
    let dsCode = "";
    let field = "";
    let kind = "list";
    let m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(group|first|across)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}$/.exec(raw);
    if (m) {
      dsCode = m[1]; kind = m[2]; field = m[3];
    } else if ((m = /^#\{\s*(first)\(\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\)\s*\}$/.exec(raw))) {
      kind = "first"; dsCode = m[2]; field = m[3];
    } else if ((m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)(?:\|[^}]+)?\s*\}$/.exec(raw))) {
      dsCode = m[1]; field = m[2]; kind = "list";
    } else {
      return null;
    }

    const dsObj = (this.ctx.getDatasets ? this.ctx.getDatasets() : []).find((d) => d.code === dsCode);
    const fm = dsObj && dsObj.field_meta && dsObj.field_meta[field];
    const label = (fm && fm.label && String(fm.label).trim()) ? String(fm.label).trim() : field;
    const wb = this.sheet && this.sheet.writeback;
    const isFill = Boolean(wb && wb.enabled && Array.isArray(wb.editableFields) && wb.editableFields.includes(field));
    const badgeMap = { list: "≡", group: "⊞", across: "⇄", first: "①" };
    const cls = ["rpt-bind-chip", cellIsLight ? "on-light" : "on-dark"];
    if (isFill) cls.push("is-fill");
    else if (kind === "group") cls.push("is-group");
    else if (kind === "first") cls.push("is-first");

    const escH = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<span class="${cls.join(" ")}"><span class="rpt-bind-badge">${badgeMap[kind] || "≡"}</span><span class="rpt-bind-lbl">${escH(label)}</span>${isFill ? '<span class="rpt-bind-edit" title="可在线填报">✎</span>' : ""}</span>`;
  }

  renderGrid() {
    this._renderEvalMemo = new Map();
    const vp = document.getElementById("rptGridViewport");
    if (!this.sheet) {
      vp.innerHTML = "";
      return;
    }

    const rows = Math.max(3, this.sheet.rows || 14);
    const cols = Math.max(2, this.sheet.cols || 10);
    const cells = this.sheet.cells || {};
    const merges = this.sheet.merges || [];
    const colWidths = this.sheet.colWidths || {};
    const rowHeights = this.sheet.rowHeights || {};
    const freeze = this.sheet.freeze || { row: 0, col: 0 };

    const mergeMap = new Map();
    const covered = new Set();
    merges.forEach((m) => {
      mergeMap.set(`${m.r1},${m.c1}`, { rs: m.r2 - m.r1 + 1, cs: m.c2 - m.c1 + 1, r2: m.r2, c2: m.c2 });
      for (let rr = m.r1; rr <= m.r2; rr++) {
        for (let cc = m.c1; cc <= m.c2; cc++) {
          if (rr !== m.r1 || cc !== m.c1) covered.add(`${rr},${cc}`);
        }
      }
    });

    const { breakCol, breakRow } = this._computePrintBreak();
    const { r1: rMin, r2: rMax, c1: cMin, c2: cMax } = this.normSel;
    const hiddenRowSet = new Set(this.sheet.hiddenRows || []);
    const hiddenColSet = new Set(this.sheet.hiddenCols || []);
    const hasBackWidget = (this.sheet.charts || []).some((ch) => ch.layoutMode === "float_back");

    // 解析打印区域 (printArea) 边界框，用于在设计网格绘制蓝色虚线外框
    let paBox = null;
    if (this.sheet.printArea) {
      const [pa1, pa2] = String(this.sheet.printArea).replace(/\$/g, "").toUpperCase().split(":");
      const a = fromA1(pa1);
      const b = pa2 ? fromA1(pa2) : a;
      if (a && b) {
        paBox = { r1: Math.min(a.r, b.r), r2: Math.max(a.r, b.r), c1: Math.min(a.c, b.c), c2: Math.max(a.c, b.c) };
      }
    }

    // 预计算开启了 dataBar / iconSet / colorScale 的列数值极值与均值，用于设计态即时可视化
    const colStats = new Map();
    for (let c = 0; c < cols; c++) {
      let need = false;
      for (let r = 0; r < rows; r++) {
        const st0 = cells[`${r},${c}`]?.style;
        if (st0 && (st0.dataBar || st0.iconSet || st0.colorScale)) { need = true; break; }
      }
      if (!need) continue;
      const nums = [];
      for (let r = 0; r < rows; r++) {
        const cell0 = cells[`${r},${c}`];
        if (!cell0) continue;
        const st0 = cell0.style || {};
        if (!st0.dataBar && !st0.iconSet && !st0.colorScale) continue;
        let v0 = cell0.value;
        if (typeof v0 === "string" && v0.startsWith("=")) v0 = this._evalDesignStaticFormula(v0);
        const n0 = Number(String(v0 ?? "").replace(/[,¥$￥%\s]/g, ""));
        if (v0 !== "" && v0 !== null && Number.isFinite(n0)) nums.push(n0);
      }
      if (nums.length) {
        const lo = Math.min(...nums);
        const hi = Math.max(...nums);
        const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
        colStats.set(c, { lo, hi, avg });
      }
    }
    // 构建单元格内嵌控件映射表（key: "r,c" -> { ch, idx }）
    const cellWidgetMap = new Map();
    (this.sheet.charts || []).forEach((ch, idx) => {
      if ((!ch.layoutMode || ch.layoutMode === "inline") && ch.cellRow != null && ch.cellCol != null) {
        const master = this._resolveMasterCell(Number(ch.cellRow), Number(ch.cellCol));
        cellWidgetMap.set(`${master.r},${master.c}`, { ch, idx });
      }
    });

    const ROW_HDR_W = 36;
    const COL_HDR_H = 22;
    let colgroupHtml = `<col style="width:${ROW_HDR_W}px;">`;
    let totalGridW = ROW_HDR_W;
    const colLefts = [];
    for (let c = 0; c < cols; c++) {
      colLefts[c] = totalGridW;
      const w = Number(colWidths[String(c)] || 100);
      totalGridW += w;
      colgroupHtml += `<col data-col-idx="${c}" style="width:${w}px;">`;
    }
    let colHead = '<th class="corner-hdr" title="全选工作表 (Ctrl+A)" style="cursor:pointer;font-size:10px;color:var(--text-tertiary);">◢</th>';
    for (let c = 0; c < cols; c++) {
      const w = Number(colWidths[String(c)] || 100);
      const act = c >= cMin && c <= cMax ? " hdr-active" : "";
      const isFzCol = freeze.col > 0 && c < freeze.col;
      const fzColCls = `${isFzCol ? " is-frozen-col" : ""}${freeze.col > 0 && c === freeze.col - 1 ? " freeze-right" : ""}`;
      const fzColStyle = isFzCol ? `left:${colLefts[c]}px;` : "";
      const hidTag = hiddenColSet.has(c) ? `<span style="color:var(--warn);font-size:9px;margin-left:2px;">隐</span>` : "";
      colHead += `<th class="col-hdr mono${act}${fzColCls}" style="width:${w}px;${fzColStyle}${hiddenColSet.has(c) ? "opacity:0.55;" : ""}" data-col="${c}">${colToLetters(c)}${hidTag}<span class="col-resizer" data-resize-col="${c}"></span></th>`;
    }

    // 计算行折叠分组（rowGroups）与列头自动筛选（autoFilter）需要隐藏的行
    const rowGroups = Array.isArray(this.sheet.rowGroups) ? this.sheet.rowGroups : [];
    const rgToggleMap = new Map(); // row -> { idx, collapsed }
    const collapsedRowSet = new Set();
    rowGroups.forEach((rg, gi) => {
      const gr1 = Number(rg.r1), gr2 = Number(rg.r2);
      const anchor = Math.max(0, gr1 - 1);
      rgToggleMap.set(anchor, { idx: gi, collapsed: Boolean(rg.collapsed) });
      if (rg.collapsed) {
        for (let rr = gr1; rr <= gr2; rr++) collapsedRowSet.add(rr);
      }
    });

    const af = this.sheet.autoFilter || null;
    const afHiddenRowSet = new Set();
    if (af && af.activeFilters && Object.keys(af.activeFilters).length) {
      for (let rr = af.headerRow + 1; rr < rows; rr++) {
        let keep = true;
        for (const [colKey, allowedArr] of Object.entries(af.activeFilters)) {
          if (!Array.isArray(allowedArr)) continue;
          let rawAf = (cells[`${rr},${colKey}`] || {}).value ?? "";
          if (typeof rawAf === "string" && rawAf.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(rawAf)) {
            try {
              const evAf = this._evalDesignStaticFormula(rawAf);
              if (evAf !== null && evAf !== undefined) rawAf = evAf;
            } catch { /* ignore */ }
          }
          const val = String(rawAf);
          if (!allowedArr.includes(val)) { keep = false; break; }
        }
        if (!keep) afHiddenRowSet.add(rr);
      }
    }

    // 预计算每一行的精确顶偏移（含列头高度，用于冻结行 sticky top 像素级锁定）
    const rowTops = [];
    let cumRowTop = COL_HDR_H;
    for (let r = 0; r < rows; r++) {
      rowTops[r] = cumRowTop;
      const isRowCollapsedPre = collapsedRowSet.has(r) || afHiddenRowSet.has(r);
      if (!isRowCollapsedPre) cumRowTop += Number(rowHeights[String(r)] || 26);
    }

    // 大表单（>= 250 行且无跨多行合并）自动启用画布行窗口虚拟滚动，保障 500~2000 行流畅编辑
    const hasTallMerge = merges.some((m) => m.r2 - m.r1 >= 1);
    const useGridVirtual = rows >= 250 && !hasTallMerge;
    let visStart = 0;
    let visEnd = rows;
    let topSpacerH = 0;
    let botSpacerH = 0;
    if (useGridVirtual) {
      const scrollTop = vp.scrollTop || 0;
      const viewH = vp.clientHeight || 560;
      const overscan = 25;
      let sIdx = 0;
      while (sIdx < rows - 1 && rowTops[sIdx] + Number(rowHeights[String(sIdx)] || 26) < scrollTop) sIdx++;
      let eIdx = sIdx;
      while (eIdx < rows && rowTops[eIdx] < scrollTop + viewH) eIdx++;
      visStart = Math.max(freeze.row || 0, sIdx - overscan);
      visEnd = Math.min(rows, eIdx + overscan);
      topSpacerH = Math.max(0, rowTops[visStart] - rowTops[freeze.row || 0]);
      botSpacerH = Math.max(0, cumRowTop - (visEnd < rows ? rowTops[visEnd] : cumRowTop));
      if (!vp.__rptVirtScrollBound) {
        vp.__rptVirtScrollBound = true;
        let virtRaf = 0;
        vp.addEventListener("scroll", () => {
          if (!this.sheet || (this.sheet.rows || 0) < 250) return;
          if (virtRaf) return;
          virtRaf = requestAnimationFrame(() => {
            virtRaf = 0;
            const curS = Math.floor((vp.scrollTop || 0) / 26);
            if (Math.abs(curS - (this._lastVirtScrollRow || 0)) >= 12) {
              this._lastVirtScrollRow = curS;
              this.renderGrid();
            }
          });
        }, { passive: true });
      }
    }

    let bodyHtml = "";
    const rowIndicesToRender = [];
    if (useGridVirtual) {
      for (let fr = 0; fr < Math.min(rows, freeze.row || 0); fr++) rowIndicesToRender.push(fr);
      if (topSpacerH > 0) bodyHtml += `<tr aria-hidden="true" class="rpt-virt-spacer"><td colspan="${cols + 1}" style="height:${topSpacerH}px;padding:0;border:none;background:transparent;"></td></tr>`;
      for (let rr = visStart; rr < visEnd; rr++) rowIndicesToRender.push(rr);
    } else {
      for (let rr = 0; rr < rows; rr++) rowIndicesToRender.push(rr);
    }
    for (const r of rowIndicesToRender) {
      const isRowCollapsed = collapsedRowSet.has(r) || afHiddenRowSet.has(r);
      const rh = Number(rowHeights[String(r)] || 26);
      const rAct = r >= rMin && r <= rMax ? " hdr-active" : "";
      const isFzRow = freeze.row > 0 && r < freeze.row;
      const fzRowCls = `${isFzRow ? " is-frozen-row" : ""}${freeze.row > 0 && r === freeze.row - 1 ? " freeze-bottom" : ""}`;
      const fzRowStyle = isFzRow ? `top:${rowTops[r]}px;` : "";
      const hidRowTag = hiddenRowSet.has(r) ? `<span style="color:var(--warn);font-size:9px;">隐</span>` : "";
      const rgInfo = rgToggleMap.get(r);
      const rgBtn = rgInfo ? `<button type="button" class="rpt-rg-toggle" data-rg-toggle="${rgInfo.idx}" title="${rgInfo.collapsed ? "展开行组" : "折叠行组"}">${rgInfo.collapsed ? "+" : "−"}</button>` : "";
      let rowCells = `<th class="row-hdr mono${rAct}${fzRowCls}" style="${fzRowStyle}${hiddenRowSet.has(r) ? "opacity:0.55;" : ""}" data-row="${r}">${rgBtn}${r + 1}${hidRowTag}<span class="row-resizer" data-resize-row="${r}"></span></th>`;
      for (let c = 0; c < cols; c++) {
        const key = `${r},${c}`;
        if (covered.has(key)) continue;
        const cell = cells[key] || { value: "", style: {} };
        const st = cell.style || {};
        const span = mergeMap.get(key);
        const endC = span ? span.c2 : c;
        const endR = span ? span.r2 : r;
        const spanAttrs = span
          ? `${span.rs > 1 ? ` rowspan="${span.rs}"` : ""}${span.cs > 1 ? ` colspan="${span.cs}"` : ""}`
          : "";

        const cls = ["grid-cell"];
        if (st.wrap) cls.push("wrap-text");
        if (cell.comment) cls.push("has-comment");
        const hasValOpts = Array.isArray(cell.validation?.options) && cell.validation.options.length > 0;
        if (hasValOpts) cls.push("has-validation");
        if (r === this.sel.r1 && c === this.sel.c1) cls.push("selected");
        else if (r >= rMin && r <= rMax && c >= cMin && c <= cMax) cls.push("in-range");
        else if ((this.extraSelections || []).some((s) => r >= Math.min(s.r1, s.r2) && r <= Math.max(s.r1, s.r2) && c >= Math.min(s.c1, s.c2) && c <= Math.max(s.c1, s.c2))) {
          cls.push("in-extra-sel");
        }
        if (this.spotlightMode && (r === this.sel.r1 || c === this.sel.c1)) cls.push("rpt-spotlight-rc");
        if (this._diffHighlights && this._diffHighlights.has(key)) cls.push("rpt-diff-hl");
        // 仅在单元格真实右/底边界恰巧落在打印分界线时绘制虚线，避免跨越合并错位
        if (endC === breakCol) cls.push("page-break-right");
        if (endR === breakRow) cls.push("page-break-bottom");
        const isCellFzRow = freeze.row > 0 && r < freeze.row && endR < freeze.row;
        const isCellFzCol = freeze.col > 0 && c < freeze.col && endC < freeze.col;
        if (isCellFzRow) cls.push("is-frozen-row");
        if (isCellFzCol) cls.push("is-frozen-col");
        if (freeze.row > 0 && endR === freeze.row - 1) cls.push("freeze-bottom");
        if (freeze.col > 0 && endC === freeze.col - 1) cls.push("freeze-right");
        if (paBox && r >= paBox.r1 && r <= paBox.r2 && c >= paBox.c1 && c <= paBox.c2) {
          if (r === paBox.r1) cls.push("pa-top");
          if (endR === paBox.r2) cls.push("pa-bottom");
          if (c === paBox.c1) cls.push("pa-left");
          if (endC === paBox.c2) cls.push("pa-right");
        }

        const css = [];
        if (isCellFzRow) css.push(`top:${rowTops[r]}px`);
        if (isCellFzCol) css.push(`left:${colLefts[c]}px`);
        if (st.bold) css.push("font-weight:700");
        if (st.italic) css.push("font-style:italic");
        if (st.fontFamily) css.push(`font-family:${st.fontFamily}`);
        const decos = [];
        if (st.underline) decos.push("underline");
        if (st.strike) decos.push("line-through");
        if (decos.length) css.push(`text-decoration:${decos.join(" ")}`);
        if (st.fontSize) css.push(`font-size:${st.fontSize}px`);
        if (st.align) css.push(`text-align:${st.align}`);
        if (st.valign) css.push(`vertical-align:${st.valign}`);
        if (st.indent) css.push(`padding-left:${6 + Number(st.indent) * 12}px`);
        if (st.textRotate === "vertical") css.push("writing-mode:vertical-rl;text-orientation:upright");
        const cfHit = this._matchCondFormatDesign(r, c, cell.value);
        let bgCss = cfHit?.bg || st.bg || "";
        let trendHtml = "";
        const cStat = (st.dataBar || st.iconSet || st.colorScale) ? colStats.get(c) : null;
        if (cStat) {
          let numRaw = cell.value;
          if (typeof numRaw === "string" && numRaw.startsWith("=")) numRaw = this._evalDesignStaticFormula(numRaw);
          const numV = Number(String(numRaw ?? "").replace(/[,¥$￥%\s]/g, ""));
          if (numRaw !== "" && numRaw !== null && Number.isFinite(numV)) {
            if (st.colorScale && cStat.hi > cStat.lo && !bgCss) {
              const ratio = Math.max(0, Math.min(1, (numV - cStat.lo) / (cStat.hi - cStat.lo)));
              let rC, gC, bC;
              if (ratio <= 0.5) {
                const tr = ratio * 2;
                rC = Math.round(252 + (254 - 252) * tr);
                gC = Math.round(165 + (240 - 165) * tr);
                bC = Math.round(165 + (138 - 165) * tr);
              } else {
                const tr = (ratio - 0.5) * 2;
                rC = Math.round(254 + (134 - 254) * tr);
                gC = Math.round(240 + (239 - 240) * tr);
                bC = Math.round(138 + (172 - 138) * tr);
              }
              bgCss = `rgb(${rC},${gC},${bC})`;
            }
            if (st.dataBar && cStat.hi > 0) {
              const pct = Math.max(4, Math.min(100, Math.round((Math.max(0, numV) / cStat.hi) * 100)));
              const baseBg = bgCss || "transparent";
              bgCss = `linear-gradient(90deg, rgba(37,99,235,0.22) ${pct}%, ${baseBg} ${pct}%)`;
            }
            if (st.iconSet) {
              const mode = String(st.iconSet);
              const spanR = Math.max(1e-9, cStat.hi - cStat.lo);
              const pctR = (numV - cStat.lo) / spanR;
              if (mode === "traffic") {
                trendHtml = pctR >= 0.66
                  ? '<span class="rpt-iconset-badge" style="color:#16A34A;">●</span>'
                  : (pctR <= 0.33 ? '<span class="rpt-iconset-badge" style="color:#DC2626;">●</span>' : '<span class="rpt-iconset-badge" style="color:#D97706;">●</span>');
              } else if (mode === "stars") {
                const stars = Math.max(1, Math.min(5, Math.round(pctR * 4) + 1));
                trendHtml = `<span class="rpt-iconset-badge" style="color:#F59E0B;">${"★".repeat(stars)}</span>`;
              } else {
                if (numV > cStat.avg * 1.05) trendHtml = '<span class="rpt-design-trend up">▲</span>';
                else if (numV < cStat.avg * 0.95) trendHtml = '<span class="rpt-design-trend down">▼</span>';
                else trendHtml = '<span class="rpt-design-trend flat">●</span>';
              }
            }
          }
        }
        const patBg = st.pattern ? this._buildPatternBgCss(bgCss, st.pattern, st.patternColor) : bgCss;
        if (patBg) {
          css.push(`background:${patBg}`);
          if (st.pattern === "dots") css.push("background-size:8px 8px");
        }
        // WCAG 自动对比度保护：避免暗色主题下浅底白字或浅色主题下深底黑字导致完全看不清
        const bgRgb = this._parseCssColorRgb(bgCss);
        const bgLum = bgRgb ? this._colorLuminance(bgRgb) : (this._isDarkCanvas() ? 0.14 : 0.98);
        const cellIsLight = bgLum > 0.56;
        const explicitFg = cfHit?.color || st.color || "";
        let resolvedFg = explicitFg;
        if (bgRgb && !explicitFg) {
          resolvedFg = cellIsLight ? "#0F172A" : "#F8FAFC";
        } else if (explicitFg) {
          const fgRgb = this._parseCssColorRgb(explicitFg);
          if (fgRgb && Math.abs(this._colorLuminance(fgRgb) - bgLum) < 0.28) {
            resolvedFg = cellIsLight ? "#0F172A" : "#F8FAFC";
          }
        }
        if (resolvedFg) css.push(`color:${resolvedFg}`);
        if (this.sheet.protected && st.unlocked) {
          cls.push("is-unlocked-editable");
        }
        const bCol = st.borderColor || (cellIsLight ? "#94A3B8" : "#475569");
        if (st.border) css.push(`border:1px solid ${bCol}`);
        const sideRule = (v) =>
          v === "double" ? `3px double ${st.borderColor || "#334155"}` :
          v === "thick" ? `2px solid ${st.borderColor || "#334155"}` :
          v === "dashed" ? `1px dashed ${bCol}` :
          v ? `1px solid ${bCol}` : "";
        if (st.borderTop) css.push(`border-top:${sideRule(st.borderTop)}`);
        if (st.borderBottom) css.push(`border-bottom:${sideRule(st.borderBottom)}`);
        if (st.borderLeft) css.push(`border-left:${sideRule(st.borderLeft)}`);
        if (st.borderRight) css.push(`border-right:${sideRule(st.borderRight)}`);

        const valStr = String(cell.value ?? "");
        const effMode = this.showFormulasMode ? "formula" : (this.liveDataPreviewMode ? "live" : (this.cellDisplayMode || "semantic"));
        let dispStr = valStr;
        let liveMatched = false;
        if (effMode === "live" && valStr.startsWith("#{")) {
          const m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(?:(?:first|group|across)\()?([a-zA-Z_][a-zA-Z0-9_]*)\)?\s*\}$/.exec(valStr.trim());
          if (m && this._livePreviewRowsCache?.get(m[1])?.length) {
            const firstRec = this._livePreviewRowsCache.get(m[1])[0];
            if (firstRec && m[2] in firstRec) {
              dispStr = String(firstRec[m[2]] ?? "");
              liveMatched = true;
            }
          }
        }
        let formulaEvaluated = false;
        if (effMode !== "formula" && this.evalPreviewMode && valStr.startsWith("=")) {
          const evRes = this._evalDesignStaticFormula(valStr);
          if (evRes !== null) {
            dispStr = String(evRes);
            formulaEvaluated = true;
          }
        }
        const isBindExpr = valStr.startsWith("#{");
        const isFormulaExpr = valStr.startsWith("=");
        const isExpr = isBindExpr || isFormulaExpr;
        // 非表达式静态值在设定数字格式后，设计态即时按格式渲染显示（编辑时仍保留原值）
        if ((!isExpr || liveMatched || formulaEvaluated) && dispStr !== "" && st.format && st.format !== "general") {
          dispStr = this._formatCellDisplayPreview(dispStr, st.format);
        }
        const errMatch = /^#(DIV\/0!|REF!|VALUE!|NAME\?|N\/A|NUM!|ERROR!)$/.exec(String(dispStr).trim());
        let errTip = "";
        if (errMatch) {
          cls.push("has-formula-error");
          const errMap = {
            "DIV/0!": "除数为零错误，请检查分母单元格",
            "REF!": "引用了已删除或无效的单元格坐标",
            "VALUE!": "公式参数类型不匹配（如文本参与数值运算）",
            "NAME?": "未识别的函数名或命名区域",
            "N/A": "查找未命中目标值",
            "NUM!": "数值超出合法运算范围",
            "ERROR!": "公式表达式存在语法错误",
          };
          errTip = `[公式错误 ${errMatch[0]}] ${errMap[errMatch[1]] || "请检查公式"}`;
        }
        if (st.shrinkToFit && !st.wrap) css.push("font-size:11px;letter-spacing:-0.2px");
        if (isExpr && !explicitFg) {
          css.push(`color:${cellIsLight ? "#1D4ED8" : "#7DD3FC"}`);
        }
        const handleHtml = r === rMax && c === cMax ? '<span class="fill-handle" data-fill-handle="1"></span>' : "";
        const valDropHtml = hasValOpts ? `<button type="button" class="rpt-val-drop-btn" data-val-drop="${r},${c}" title="选择有效值">▾</button>` : "";
        const tipParts = [];
        if (errTip) tipParts.push(errTip);
        if (cell.comment) tipParts.push(`[批注] ${cell.comment}`);
        if (valStr) tipParts.push(valStr);
        const tipText = tipParts.join("\n");
        const cwEntry = cellWidgetMap.get(key);
        if (cwEntry) {
          const { ch, idx: wIdx } = cwEntry;
          cls.push("has-cell-widget");
          const safeTitle = String(ch.title || ch.type || "").replace(/</g, "&lt;");
          const isImgCw = ch.type === "image";
          let imgHostStyle = "";
          if (isImgCw && Number(ch.w || 0) > 0 && Number(ch.height || 0) > 0) {
            // 按当前单元格（含合并格）实际可用宽高与图片逻辑宽高等比求交，首帧即严格贴合图片边缘
            let cellAvailW = 0;
            for (let cc = c; cc <= endC; cc++) cellAvailW += Number(colWidths[String(cc)] || 100);
            let cellAvailH = 0;
            for (let rr = r; rr <= endR; rr++) cellAvailH += Number(rowHeights[String(rr)] || 26);
            const aw = Math.max(20, cellAvailW - 4);
            const ah = Math.max(16, cellAvailH - 4);
            const tw = Number(ch.w);
            const th = Number(ch.height);
            const k = Math.min(1, aw / tw, ah / th);
            const dispW = Math.max(20, Math.round(tw * k));
            const dispH = Math.max(16, Math.round(th * k));
            imgHostStyle = ` style="width:${dispW}px;height:${dispH}px;"`;
          }
          const wrapCls = isImgCw ? "cell-widget-wrap is-image-wrap" : "cell-widget-wrap";
          const hostCls = isImgCw ? "cell-widget-canvas-host is-image-host" : "cell-widget-canvas-host";
          const cwHtml = `<div class="${wrapCls}" data-cw-idx="${wIdx}" title="${safeTitle}（单击缩放 · 拖拽跨格 · 右键：层级/删除 · 双击：属性）">
            <div class="${hostCls}" data-cw-host="${wIdx}"${imgHostStyle}></div>
          </div>`;
          rowCells += `<td class="${cls.join(" ")}" data-r="${r}" data-c="${c}"${spanAttrs} style="${css.join(";")}">${cwHtml}${handleHtml}</td>`;
        } else {
          const sparkM = /^#\{sparkline\(([^)]+)\)\}$/i.exec(valStr.trim());
          let innerTxt;
          if (sparkM) {
            innerTxt = this._buildSparklineSvg(sparkM[1]);
          } else if (effMode === "semantic" && isBindExpr) {
            const chipHtml = this._buildSemanticBindHtml(valStr, cellIsLight);
            innerTxt = chipHtml || dispStr.replace(/</g, "&lt;").replace(/\n/g, "<br>");
          } else if (effMode === "semantic" && isFormulaExpr && !formulaEvaluated) {
            const cleanFx = dispStr.replace(/^=/, "").replace(/</g, "&lt;");
            innerTxt = `<span class="rpt-fx-badge">ƒ</span>${cleanFx}`;
          } else {
            innerTxt = (!isExpr && cell.richHtml)
              ? this._sanitizeCellRichHtml(cell.richHtml)
              : dispStr.replace(/</g, "&lt;").replace(/\n/g, "<br>");
          }
          if (["90", "45", "-45"].includes(String(st.textRotate || ""))) {
            innerTxt = `<span style="display:inline-block;transform:rotate(${-Number(st.textRotate)}deg);">${innerTxt}</span>`;
          }
          let afBtnHtml = "";
          if (af && r === af.headerRow && c >= af.c1 && c <= af.c2) {
            const isFlt = Array.isArray(af.activeFilters?.[String(c)]);
            afBtnHtml = `<button type="button" class="rpt-af-btn ${isFlt ? "is-filtered" : ""}" data-af-col="${c}" title="按此列筛选">▾</button>`;
          }
          const cmtAttr = cell.comment ? ` data-cmt="${String(cell.comment).replace(/"/g, "&quot;")}"` : "";
          rowCells += `<td class="${cls.join(" ")}" data-r="${r}" data-c="${c}"${spanAttrs}${cmtAttr} style="${css.join(";")}" title="${tipText.replace(/"/g, "&quot;")}">${afBtnHtml}${trendHtml}${innerTxt}${valDropHtml}${handleHtml}</td>`;
        }
      }
      const pbSet = new Set(this.sheet.pageBreakRows || []);
      bodyHtml += `<tr class="${pbSet.has(r) ? "rpt-page-break-row" : ""}" style="height:${rh}px;${isRowCollapsed ? "display:none;" : ""}">${rowCells}</tr>`;
    }
    if (useGridVirtual && botSpacerH > 0) {
      bodyHtml += `<tr aria-hidden="true" class="rpt-virt-spacer"><td colspan="${cols + 1}" style="height:${botSpacerH}px;padding:0;border:none;background:transparent;"></td></tr>`;
    }

    const zoomCss = this.zoom && this.zoom !== 1 ? ` style="zoom:${this.zoom};"` : "";
    vp.classList.toggle("rpt-eyecare", Boolean(this.eyeCareMode));
    vp.classList.toggle("rpt-pb-preview", Boolean(this.pageBreakPreviewMode));
    vp.classList.toggle("is-sheet-protected", Boolean(this.sheet.protected));
    vp.innerHTML = `<div class="rpt-grid-stage ${hasBackWidget ? "has-back-widget" : ""}"${zoomCss}><div class="rpt-grid-table-wrap"><table class="excel-grid sheet-table" style="width:${totalGridW}px;"><colgroup>${colgroupHtml}</colgroup><thead><tr>${colHead}</tr></thead><tbody>${bodyHtml}</tbody></table><div class="rpt-grid-expand-handle" id="rptGridExpandHandle" title="向下拖拽增行 · 向右拖拽增列 · 向右下同时增行增列"></div></div></div>`;
    this._bindGridExpandHandle(vp, rows, cols);
    this._mountGridCellWidgets(vp);
    this._mountGridOverlayWidgets(vp);
    if (this.pageBreakPreviewMode) this._renderPageBreakWatermarks(vp, breakRow, breakCol);
    if (this._traceArrows) this._renderTraceArrowsSvg(vp);
    if (this._watchWindowOpen) this._renderWatchWindow();

    // 绑定行折叠组 [-]/[+] 按钮与列头自动筛选按钮
    vp.querySelectorAll("[data-rg-toggle]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const gi = Number(btn.dataset.rgToggle);
        const rg = (this.sheet.rowGroups || [])[gi];
        if (!rg) return;
        this.snapshot();
        rg.collapsed = !rg.collapsed;
        this.renderGrid();
      });
    });
    vp.querySelectorAll("[data-af-col]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._openAutoFilterPopover(Number(btn.dataset.afCol), btn);
      });
    });

    // 左上角角标格点击全选整张工作表（Ctrl+A）
    vp.querySelector("th.corner-hdr")?.addEventListener("mousedown", (e) => {
      e.preventDefault();
      this.selectAllSheet();
    });

    // 行头：支持单击整行、按住拖拽连续多行、Shift 扩选、Ctrl 非连续多行 + 独立行头右键菜单
    vp.querySelectorAll("th.row-hdr").forEach((th) => {
      const r = Number(th.dataset.row);
      th.addEventListener("mousedown", (e) => {
        if (e.target.classList.contains("row-resizer") || e.target.closest(".rpt-rg-toggle")) return;
        if (e.button === 2) return;
        if (this._formulaEditing && this._activeFormulaInput && String(this._activeFormulaInput.value || "").startsWith("=")) {
          e.preventDefault();
          e.stopPropagation();
          this._formulaPicking = true;
          this._insertRefIntoFormula(`${toA1(r, 0)}:${toA1(r, cols - 1)}`, 0, Boolean(e.ctrlKey || e.metaKey));
          setTimeout(() => { this._formulaPicking = false; }, 0);
          return;
        }
        if (e.shiftKey) {
          this.sel = { r1: this.sel.r1, c1: 0, r2: r, c2: cols - 1 };
        } else if (e.ctrlKey || e.metaKey) {
          this.extraSelections = this.extraSelections || [];
          this.extraSelections.push({ ...this.normSel });
          this.sel = { r1: r, c1: 0, r2: r, c2: cols - 1 };
        } else {
          this.extraSelections = [];
          this.sel = { r1: r, c1: 0, r2: r, c2: cols - 1 };
          this.headerDragMode = "row";
          this.dragAnchor = { r, c: 0 };
        }
        this.selMode = "row";
        this._updateSelectionDomInPlace();
        this.syncSelectionUI();
        this.renderInspector();
      });
      th.addEventListener("mouseenter", () => {
        if (this.headerDragMode !== "row" || !this.dragAnchor) return;
        this.sel = { r1: this.dragAnchor.r, c1: 0, r2: r, c2: cols - 1 };
        this._updateSelectionDomInPlace();
        this.syncSelectionUI();
      });
      th.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const ns = this.normSel;
        if (!(r >= ns.r1 && r <= ns.r2 && ns.c1 === 0 && ns.c2 === cols - 1)) {
          this.extraSelections = [];
          this.sel = { r1: r, c1: 0, r2: r, c2: cols - 1 };
          this.selMode = "row";
          this.renderGrid();
          this.syncSelectionUI();
        }
        this.showContextMenu(e.clientX, e.clientY, "row");
      });
    });

    // 列头：支持单击整列、按住拖拽连续多列、Shift 扩选、Ctrl 非连续多列 + 独立列头右键菜单
    vp.querySelectorAll("th.col-hdr").forEach((th) => {
      const c = Number(th.dataset.col);
      th.addEventListener("mousedown", (e) => {
        if (e.target.classList.contains("col-resizer")) return;
        if (e.button === 2) return;
        if (this._formulaEditing && this._activeFormulaInput && String(this._activeFormulaInput.value || "").startsWith("=")) {
          e.preventDefault();
          e.stopPropagation();
          this._formulaPicking = true;
          this._insertRefIntoFormula(`${toA1(0, c)}:${toA1(rows - 1, c)}`, 0, Boolean(e.ctrlKey || e.metaKey));
          setTimeout(() => { this._formulaPicking = false; }, 0);
          return;
        }
        if (e.shiftKey) {
          this.sel = { r1: 0, c1: this.sel.c1, r2: rows - 1, c2: c };
        } else if (e.ctrlKey || e.metaKey) {
          this.extraSelections = this.extraSelections || [];
          this.extraSelections.push({ ...this.normSel });
          this.sel = { r1: 0, c1: c, r2: rows - 1, c2: c };
        } else {
          this.extraSelections = [];
          this.sel = { r1: 0, c1: c, r2: rows - 1, c2: c };
          this.headerDragMode = "col";
          this.dragAnchor = { r: 0, c };
        }
        this.selMode = "col";
        this._updateSelectionDomInPlace();
        this.syncSelectionUI();
        this.renderInspector();
      });
      th.addEventListener("mouseenter", () => {
        if (this.headerDragMode !== "col" || !this.dragAnchor) return;
        this.sel = { r1: 0, c1: this.dragAnchor.c, r2: rows - 1, c2: c };
        this._updateSelectionDomInPlace();
        this.syncSelectionUI();
      });
      th.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const ns = this.normSel;
        if (!(c >= ns.c1 && c <= ns.c2 && ns.r1 === 0 && ns.r2 === rows - 1)) {
          this.extraSelections = [];
          this.sel = { r1: 0, c1: c, r2: rows - 1, c2: c };
          this.selMode = "col";
          this.renderGrid();
          this.syncSelectionUI();
        }
        this.showContextMenu(e.clientX, e.clientY, "col");
      });
    });

    // 单元格框选、选区边框拖拽搬移、格式刷应用与右键菜单（右键在已有选区内保持原选区不丢选）
    const isPointOnSelBorder = (td, r, c, ev) => {
      if (this.dragging || this._formulaEditing || this.formatBrushStyle) return false;
      if (ev.target?.dataset?.fillHandle || ev.target?.classList?.contains("grid-inline-editor")) return false;
      const ns = this.normSel;
      if (r < ns.r1 || r > ns.r2 || c < ns.c1 || c > ns.c2) return false;
      const rect = td.getBoundingClientRect();
      const ox = ev.clientX - rect.left;
      const oy = ev.clientY - rect.top;
      // 避开右下角填充柄 11px 区域
      if (r === ns.r2 && c === ns.c2 && ox >= rect.width - 11 && oy >= rect.height - 11) return false;
      const EDGE = 5;
      return (
        (r === ns.r1 && oy <= EDGE) ||
        (r === ns.r2 && oy >= rect.height - EDGE) ||
        (c === ns.c1 && ox <= EDGE) ||
        (c === ns.c2 && ox >= rect.width - EDGE)
      );
    };
    vp.querySelectorAll("td.grid-cell").forEach((td) => {
      td.addEventListener("mousemove", (e) => {
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        td.classList.toggle("is-move-edge", isPointOnSelBorder(td, r, c, e));
      });
      td.addEventListener("mouseleave", () => {
        td.classList.remove("is-move-edge");
      });
      td.addEventListener("mousedown", (e) => {
        if (e.button === 0) this._clearAllSheetSelectedFlag();
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        if (e.button === 2) {
          const ns = this.normSel;
          if (!(r >= ns.r1 && r <= ns.r2 && c >= ns.c1 && c <= ns.c2)) {
            this.sel = { r1: r, c1: c, r2: r, c2: c };
            this._updateSelectionDomInPlace();
            this.syncSelectionUI();
            this.renderInspector();
          }
          return;
        }
        if (e.button !== 0) return;
        if (e.target.dataset.fillHandle) return;
        if (e.target.closest(".cell-widget-hoverbar")) return;
        const valBtn = e.target.closest("[data-val-drop]");
        if (valBtn) {
          e.stopPropagation();
          e.preventDefault();
          const [vr, vc] = valBtn.dataset.valDrop.split(",").map(Number);
          this._openValidationPicker(vr, vc, valBtn);
          return;
        }
        // 嵌入单元格组件：按住鼠标拖拽迁移至其他单元格；实时高亮当前拟拽进单元格；留在旧嵌入单元格内则无动作、无响应
        const cwWrap = e.target.closest(".cell-widget-wrap[data-cw-idx]");
        if (
          cwWrap &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !this.formatBrushStyle &&
          !this._pyPickSession &&
          !this._formulaEditing &&
          e.detail < 2 &&
          !e.target.closest("button, [data-fill-handle]")
        ) {
          const wIdx = Number(cwWrap.dataset.cwIdx);
          const ch = (this.sheet?.charts || [])[wIdx];
          if (ch && (!ch.layoutMode || ch.layoutMode === "inline")) {
            const srcMaster = this._resolveMasterCell(r, c);
            this.extraSelections = [];
            this.sel = {
              r1: srcMaster.r,
              c1: srcMaster.c,
              r2: srcMaster.r2 != null ? srcMaster.r2 : srcMaster.r,
              c2: srcMaster.c2 != null ? srcMaster.c2 : srcMaster.c,
            };
            this.selMode = "cell";
            this._updateSelectionDomInPlace();
            this.syncSelectionUI();
            e.preventDefault();
            e.stopPropagation();

            const startX = e.clientX;
            const startY = e.clientY;
            const isFirstClick = e.detail === 1;
            let moved = false;
            let pendingTarget = null;
            let lastHighlightTd = null;

            const clearDropHint = () => {
              if (lastHighlightTd) {
                lastHighlightTd.classList.remove("cw-drop-target");
                delete lastHighlightTd.dataset.dropHint;
                lastHighlightTd = null;
              }
              cwWrap.classList.remove("is-cw-dragging");
              document.body.style.cursor = "";
            };

            const onMove = (mv) => {
              if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
              if (!moved) {
                moved = true;
                dismissInlineImageEditor();
              }
              const elUnder = document.elementFromPoint(mv.clientX, mv.clientY);
              const hitTd = elUnder?.closest?.("td.grid-cell");
              if (!hitTd || !vp.contains(hitTd)) {
                clearDropHint();
                pendingTarget = null;
                return;
              }
              const dstMaster = this._resolveMasterCell(Number(hitTd.dataset.r), Number(hitTd.dataset.c));
              // 鼠标依然在旧嵌入单元格内：无动作、无高亮提示、无响应
              if (dstMaster.r === srcMaster.r && dstMaster.c === srcMaster.c) {
                clearDropHint();
                pendingTarget = null;
                return;
              }
              const dstTd = vp.querySelector(`td.grid-cell[data-r="${dstMaster.r}"][data-c="${dstMaster.c}"]`) || hitTd;
              if (lastHighlightTd !== dstTd) {
                if (lastHighlightTd) {
                  lastHighlightTd.classList.remove("cw-drop-target");
                  delete lastHighlightTd.dataset.dropHint;
                }
                dstTd.classList.add("cw-drop-target");
                dstTd.dataset.dropHint = `移入 ${toA1(dstMaster.r, dstMaster.c)}`;
                lastHighlightTd = dstTd;
              }
              cwWrap.classList.add("is-cw-dragging");
              document.body.style.cursor = "grabbing";
              pendingTarget = dstMaster;
            };

            const onUp = () => {
              window.removeEventListener("mousemove", onMove);
              window.removeEventListener("mouseup", onUp);
              const finalTarget = pendingTarget;
              clearDropHint();
              if (!moved && !finalTarget) {
                if (isFirstClick) this._startSheetWidgetInlineEdit(wIdx);
                return;
              }
              if (!finalTarget || (finalTarget.r === srcMaster.r && finalTarget.c === srcMaster.c)) return;
              this._moveInlineWidgetToCell(wIdx, finalTarget.r, finalTarget.c);
            };

            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
            return;
          }
        }
        // Excel 同款：拖拽已选区四周边框直接搬移（按住 Ctrl 拖拽则复制）
        if (!e.shiftKey && isPointOnSelBorder(td, r, c, e)) {
          e.preventDefault();
          e.stopPropagation();
          const origin = { ...this.normSel };
          const anchorOffR = r - origin.r1;
          const anchorOffC = c - origin.c1;
          let targetR = origin.r1;
          let targetC = origin.c1;
          const clearMovePreview = () => vp.querySelectorAll("td.move-preview").forEach((el) => el.classList.remove("move-preview"));
          const paintMovePreview = (tr1, tc1) => {
            clearMovePreview();
            const h = origin.r2 - origin.r1;
            const w = origin.c2 - origin.c1;
            for (let rr = tr1; rr <= tr1 + h; rr++) {
              for (let cc = tc1; cc <= tc1 + w; cc++) {
                vp.querySelector(`td.grid-cell[data-r="${rr}"][data-c="${cc}"]`)?.classList.add("move-preview");
              }
            }
          };
          paintMovePreview(targetR, targetC);
          const onMove = (mv) => {
            const elUnder = document.elementFromPoint(mv.clientX, mv.clientY);
            const hitTd = elUnder?.closest?.("td.grid-cell");
            if (!hitTd) return;
            const hr = Number(hitTd.dataset.r);
            const hc = Number(hitTd.dataset.c);
            targetR = Math.max(0, hr - anchorOffR);
            targetC = Math.max(0, hc - anchorOffC);
            paintMovePreview(targetR, targetC);
          };
          const onUp = (upEv) => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            clearMovePreview();
            this._moveOrCopySelectionTo(origin, targetR, targetC, Boolean(upEv.ctrlKey || upEv.metaKey || e.ctrlKey || e.metaKey));
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
          return;
        }
        // 非阻塞 Python 公式浮窗取值态：直接点击/拖选底层表单网格将坐标写入 Python 代码光标处
        if (this._pyPickSession && document.getElementById("pyFormulaFloatWin")) {
          e.preventDefault();
          e.stopPropagation();
          const lastLen = this._applyPyGridPick(r, c, r, c, 0, Boolean(e.ctrlKey || e.metaKey));
          this._pyPickSession.anchor = { r, c, lastLen };
          const onUpPyPick = () => {
            if (this._pyPickSession) this._pyPickSession.anchor = null;
            window.removeEventListener("mouseup", onUpPyPick);
          };
          window.addEventListener("mouseup", onUpPyPick);
          return;
        }
        // 公式编辑态（无论在单元格内双击编辑还是顶部 fx 栏）：鼠标点击/拖拽网格直接把坐标（A1 或 C1:C4）填入公式光标处，不退出编辑态
        const actFInput = (this._activeFormulaInput && document.body.contains(this._activeFormulaInput))
          ? this._activeFormulaInput
          : document.getElementById("rptFormulaInput");
        if (this._formulaEditing && actFInput && String(actFInput.value || "").startsWith("=")) {
          e.preventDefault();
          e.stopPropagation();
          this._formulaPicking = true;
          const refStr = toA1(r, c);
          const insertedLen = this._insertRefIntoFormula(refStr, 0, Boolean(e.ctrlKey || e.metaKey));
          this._formulaPickAnchor = { r, c, lastLen: insertedLen, hadComma: insertedLen > refStr.length };
          const onUpPick = () => {
            this._formulaPickAnchor = null;
            this._formulaPicking = false;
            window.removeEventListener("mouseup", onUpPick);
          };
          window.addEventListener("mouseup", onUpPick);
          return;
        }
        if (e.shiftKey) {
          this.sel = { r1: this.sel.r1, c1: this.sel.c1, r2: r, c2: c };
          this._updateSelectionDomInPlace();
          this.syncSelectionUI();
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          this.extraSelections = this.extraSelections || [];
          this.extraSelections.push({ ...this.normSel });
          this.dragging = true;
          this.dragAnchor = { r, c };
          this.sel = { r1: r, c1: c, r2: r, c2: c };
          this._updateSelectionDomInPlace();
          this.syncSelectionUI();
          return;
        }
        // 若当前单元格内联编辑器已打开且点在它上面，放行给输入框本身编辑文字/移动光标
        if (e.target.classList.contains("grid-inline-editor")) return;
        const nowTs = Date.now();
        const prevClk = this._lastCellClick || { r: -1, c: -1, ts: 0 };
        const isDblTap = !e.shiftKey && !e.ctrlKey && !e.metaKey && !this.formatBrushStyle && (
          e.detail >= 2 || (prevClk.r === r && prevClk.c === c && nowTs - prevClk.ts < 380)
        );
        this._lastCellClick = { r, c, ts: nowTs };
        if (isDblTap && !td.classList.contains("has-cell-widget")) {
          e.preventDefault();
          e.stopPropagation();
          this.dragging = false;
          this.sel = { r1: r, c1: c, r2: r, c2: c };
          this.extraSelections = [];
          const cellValStr = String(this.getCell(r, c)?.value || "");
          if (/^=(?:PY|PYTHON)\s*(?:\(|:)/i.test(cellValStr)) {
            this.openPythonFormulaModal();
          } else {
            this.startInlineEdit(r, c, null);
          }
          return;
        }
        const alreadySingleSame = this.sel.r1 === r && this.sel.c1 === c && this.sel.r2 === r && this.sel.c2 === c && !(this.extraSelections && this.extraSelections.length);
        const hadWidgetSelected = Boolean(vp.querySelector(".widget-overlay-card.selected, .float-back-handle.selected"));
        this.extraSelections = [];
        this.dragging = true;
        this.dragAnchor = { r, c };
        this.sel = { r1: r, c1: c, r2: r, c2: c };
        this.selMode = "cell";
        if (this.formatBrushStyle) {
          e.preventDefault();
          this._brushingRange = true;
          this._updateSelectionDomInPlace();
          this.syncSelectionUI();
          return;
        }
        if (!alreadySingleSame || hadWidgetSelected) {
          this._updateSelectionDomInPlace();
          this.syncSelectionUI();
          this.renderInspector();
        }
      });

      td.addEventListener("mouseenter", () => {
        if (this._pyPickSession?.anchor && document.getElementById("pyFormulaFloatWin")) {
          const r = Number(td.dataset.r);
          const c = Number(td.dataset.c);
          const a = this._pyPickSession.anchor;
          a.lastLen = this._applyPyGridPick(a.r, a.c, r, c, a.lastLen, false);
          return;
        }
        if (this._formulaPickAnchor) {
          const r = Number(td.dataset.r);
          const c = Number(td.dataset.c);
          const a = this._formulaPickAnchor;
          const r1 = Math.min(a.r, r), r2 = Math.max(a.r, r);
          const c1 = Math.min(a.c, c), c2 = Math.max(a.c, c);
          const refStr = (r1 === r2 && c1 === c2) ? toA1(r1, c1) : `${toA1(r1, c1)}:${toA1(r2, c2)}`;
          const pfx = a.hadComma ? "," : "";
          a.lastLen = this._insertRefIntoFormula(pfx + refStr, a.lastLen, false);
          return;
        }
        if (!this.dragging || !this.dragAnchor) return;
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        if (this.sel.r2 === r && this.sel.c2 === c && this.sel.r1 === this.dragAnchor.r && this.sel.c1 === this.dragAnchor.c) return;
        this.sel = { r1: this.dragAnchor.r, c1: this.dragAnchor.c, r2: r, c2: c };
        this._updateSelectionDomInPlace();
        this.syncSelectionUI();
      });

      td.addEventListener("dblclick", (e) => {
        const cwWrap = e.target.closest(".cell-widget-wrap");
        if (cwWrap) {
          if (e.target.closest("button")) return;
          const host = cwWrap.querySelector("[data-cw-host]");
          const idx = host ? Number(host.dataset.cwHost) : -1;
          if (idx >= 0) {
            e.preventDefault();
            e.stopPropagation();
            dismissInlineImageEditor();
            this._openSheetWidgetModal(idx);
          }
          return;
        }
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        const cellVal = String(this.getCell(r, c)?.value ?? "").trim();
        const spM = /^#\{\s*(barcode|qrcode|sparkline)\(([^)]*)\)\s*\}$/i.exec(cellVal);
        if (spM && this.ctx.openModal) {
          e.preventDefault();
          e.stopPropagation();
          this._openSheetSpecialExprModal(r, c, spM[1].toLowerCase(), spM[2].trim());
          return;
        }
        if ((cellVal.startsWith("#{") || e.target.closest(".rpt-bind-chip")) && this.ctx.openModal) {
          e.preventDefault();
          e.stopPropagation();
          openExprBindModal({
            openModal: this.ctx.openModal,
            closeModal: this.ctx.closeModal,
            title: `修改单元格数据源绑定 (${toA1(r, c)})`,
            rawExpr: cellVal,
            datasets: this.ctx.getDatasets ? this.ctx.getDatasets() : [],
            activeScene: this.ctx.getActiveScene ? this.ctx.getActiveScene() : "",
            modes: [
              { value: "list", label: "列表扩展 (#{ds.字段})" },
              { value: "group", label: "纵向分组 (group)" },
              { value: "across", label: "横向交叉 (across)" },
              { value: "first", label: "单值首行 (first)" },
              { value: "sum", label: "求和 (sum)" },
              { value: "avg", label: "均值 (avg)" },
              { value: "max", label: "最大值 (max)" },
              { value: "min", label: "最小值 (min)" },
              { value: "count", label: "计数 (count)" },
            ],
            allowSysMacro: false,
            allowRmbUpper: false,
            onSwitchTextEdit: () => this.startInlineEdit(r, c, null),
            onApply: (nextVal) => {
              this.setCellValue(r, c, nextVal);
              showToast("单元格数据源已更新", "ok");
            },
          });
          return;
        }
        this.startInlineEdit(r, c, null);
      });

      td.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const rr = Number(td.dataset.r);
        const cc = Number(td.dataset.c);
        const { r1, c1, r2, c2 } = this.normSel;
        const inSel = rr >= r1 && rr <= r2 && cc >= c1 && cc <= c2;
        if (!inSel) {
          this.sel = { r1: rr, c1: cc, r2: rr, c2: cc };
          this.selMode = "cell";
          this._updateSelectionDomInPlace();
          this.syncSelectionUI();
        }
        const curSel = this.normSel;
        const isWholeCol = inSel && (this.selMode === "col" || (curSel.r1 === 0 && curSel.r2 >= rows - 1 && curSel.c2 - curSel.c1 + 1 < cols));
        const isWholeRow = inSel && !isWholeCol && (this.selMode === "row" || (curSel.c1 === 0 && curSel.c2 >= cols - 1 && curSel.r2 - curSel.r1 + 1 < rows));
        this.showContextMenu(e.clientX, e.clientY, isWholeCol ? "col" : isWholeRow ? "row" : "cell");
      });

      // Excel 批注即时悬停淡黄便签浮层
      if (td.dataset.cmt) {
        td.addEventListener("mouseenter", () => {
          document.getElementById("rptCmtPopover")?.remove();
          const pop = document.createElement("div");
          pop.id = "rptCmtPopover";
          pop.className = "rpt-cmt-popover";
          pop.textContent = td.dataset.cmt;
          document.body.appendChild(pop);
          const rect = td.getBoundingClientRect();
          pop.style.left = `${Math.min(window.innerWidth - 256, rect.right + 6)}px`;
          pop.style.top = `${Math.max(8, Math.min(window.innerHeight - 100, rect.top - 4))}px`;
        });
        td.addEventListener("mouseleave", () => {
          document.getElementById("rptCmtPopover")?.remove();
        });
      }
    });

    // 绑定 Excel 拖拽填充柄 (AutoFill：支持水平向右/向左与垂直向下/向上四向拖拽 + 实时虚线预览 + 双击自动向下填充)
    const fh = vp.querySelector("[data-fill-handle]");
    if (fh) {
      fh.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const origin = this.normSel;
        const startX = e.clientX;
        const startY = e.clientY;
        let lastTarget = { r: origin.r2, c: origin.c2 };
        let fillAxis = null; // "h" | "v"
        const clearPreview = () => vp.querySelectorAll("td.fill-preview").forEach((el) => el.classList.remove("fill-preview"));
        const paintPreview = (axis, tr, tc) => {
          clearPreview();
          if (axis === "h") {
            const cFrom = tc > origin.c2 ? origin.c2 + 1 : tc;
            const cTo = tc > origin.c2 ? tc : origin.c1 - 1;
            for (let r = origin.r1; r <= origin.r2; r++) {
              for (let c = cFrom; c <= cTo; c++) {
                vp.querySelector(`td.grid-cell[data-r="${r}"][data-c="${c}"]`)?.classList.add("fill-preview");
              }
            }
          } else if (axis === "v") {
            const rFrom = tr > origin.r2 ? origin.r2 + 1 : tr;
            const rTo = tr > origin.r2 ? tr : origin.r1 - 1;
            for (let r = rFrom; r <= rTo; r++) {
              for (let c = origin.c1; c <= origin.c2; c++) {
                vp.querySelector(`td.grid-cell[data-r="${r}"][data-c="${c}"]`)?.classList.add("fill-preview");
              }
            }
          }
        };
        const onMove = (ev) => {
          const elUnder = document.elementFromPoint(ev.clientX, ev.clientY);
          const td = elUnder?.closest?.("td.grid-cell");
          if (!td) return;
          const tr = Number(td.dataset.r);
          const tc = Number(td.dataset.c);
          lastTarget = { r: tr, c: tc };
          const outH = tc > origin.c2 || tc < origin.c1;
          const outV = tr > origin.r2 || tr < origin.r1;
          if (outH && !outV) fillAxis = "h";
          else if (outV && !outH) fillAxis = "v";
          else if (outH && outV) {
            fillAxis = Math.abs(ev.clientX - startX) >= Math.abs(ev.clientY - startY) ? "h" : "v";
          } else {
            fillAxis = null;
          }
          paintPreview(fillAxis, tr, tc);
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          clearPreview();
          if (fillAxis) {
            this.autoFillTo(origin, lastTarget.r, lastTarget.c, fillAxis);
          }
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      fh.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const origin = this.normSel;
        const maxR = (this.sheet.rows || 14) - 1;
        const probeCols = [];
        if (origin.c1 > 0) probeCols.push(origin.c1 - 1);
        if (origin.c2 + 1 < (this.sheet.cols || 10)) probeCols.push(origin.c2 + 1);
        let endR = origin.r2;
        for (const pc of probeCols) {
          let rr = origin.r2 + 1;
          while (rr <= maxR && String(this.getCell(rr, pc).value ?? "").trim() !== "") rr++;
          if (rr - 1 > endR) { endR = rr - 1; break; }
        }
        if (endR > origin.r2) {
          this.autoFillTo(origin, endR, origin.c2);
          showToast(`已自动向下填充至第 ${endR + 1} 行`, "ok");
        }
      });
    }

    // 列宽与行高拖拽（支持多列/多行选中时批量同步调整全部选中列宽/行高）
    vp.querySelectorAll(".col-resizer").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        this.snapshot();
        const colIdx = Number(handle.dataset.resizeCol);
        const startX = e.clientX;
        const startW = Number((this.sheet.colWidths || {})[String(colIdx)] || 100);
        const ns = this.normSel;
        const targetCols = colIdx >= ns.c1 && colIdx <= ns.c2 && ns.c2 > ns.c1
          ? Array.from({ length: ns.c2 - ns.c1 + 1 }, (_, i) => ns.c1 + i)
          : [colIdx];
        const tbl = vp.querySelector("table.excel-grid");
        const baseTotalW = tbl ? parseFloat(tbl.style.width) || totalGridW : totalGridW;
        const origSum = targetCols.reduce((acc, cc) => acc + Number((this.sheet.colWidths || {})[String(cc)] || 100), 0);
        const onMove = (ev) => {
          const nw = Math.max(44, Math.round(startW + (ev.clientX - startX)));
          if (!this.sheet.colWidths) this.sheet.colWidths = {};
          targetCols.forEach((cc) => {
            this.sheet.colWidths[String(cc)] = nw;
            const cEl = vp.querySelector(`col[data-col-idx="${cc}"]`);
            const tEl = vp.querySelector(`th[data-col="${cc}"]`);
            if (cEl) cEl.style.width = `${nw}px`;
            if (tEl) tEl.style.width = `${nw}px`;
          });
          if (tbl) tbl.style.width = `${Math.max(200, baseTotalW + (nw * targetCols.length - origSum))}px`;
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.renderGrid();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      // 双击列分隔线自动适配该列最佳宽度 (AutoFit)
      handle.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const colIdx = Number(handle.dataset.resizeCol);
        this.snapshot();
        this.sheet.colWidths = this.sheet.colWidths || {};
        let maxW = 58;
        const rows = this.sheet.rows || 14;
        for (let r = 0; r < rows; r++) {
          const val = String((this.sheet.cells || {})[`${r},${colIdx}`]?.value ?? "");
          if (!val) continue;
          const sz = Number((this.sheet.cells || {})[`${r},${colIdx}`]?.style?.fontSize || 12);
          let units = 0;
          for (const ch of val.split("\n")[0]) units += ch.charCodeAt(0) > 255 ? 1.05 : 0.6;
          maxW = Math.max(maxW, Math.ceil(units * sz + 22));
        }
        this.sheet.colWidths[String(colIdx)] = Math.min(360, maxW);
        this.renderGrid();
      });
    });

    vp.querySelectorAll(".row-resizer").forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        this.snapshot();
        const rowIdx = Number(handle.dataset.resizeRow);
        const startY = e.clientY;
        const startH = Number((this.sheet.rowHeights || {})[String(rowIdx)] || 26);
        const ns = this.normSel;
        const targetRows = rowIdx >= ns.r1 && rowIdx <= ns.r2 && ns.r2 > ns.r1
          ? Array.from({ length: ns.r2 - ns.r1 + 1 }, (_, i) => ns.r1 + i)
          : [rowIdx];
        const onMove = (ev) => {
          const nh = Math.max(20, Math.round(startH + (ev.clientY - startY)));
          if (!this.sheet.rowHeights) this.sheet.rowHeights = {};
          targetRows.forEach((rr) => {
            this.sheet.rowHeights[String(rr)] = nh;
            const tr = vp.querySelector(`th.row-hdr[data-row="${rr}"]`)?.closest("tr");
            if (tr) tr.style.height = `${nh}px`;
          });
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          this.renderGrid();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
      // 双击行分隔线自动适配该行最佳高度 (AutoFit)
      handle.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const rowIdx = Number(handle.dataset.resizeRow);
        this.snapshot();
        this.sheet.rowHeights = this.sheet.rowHeights || {};
        let maxH = 26;
        const cols = this.sheet.cols || 10;
        for (let c = 0; c < cols; c++) {
          const cell = (this.sheet.cells || {})[`${rowIdx},${c}`];
          if (!cell) continue;
          const val = String(cell.value ?? "");
          const sz = Number(cell.style?.fontSize || 12);
          const lines = Math.max(1, val.split("\n").length);
          maxH = Math.max(maxH, Math.ceil(lines * (sz * 1.45) + 10));
        }
        this.sheet.rowHeights[String(rowIdx)] = Math.min(220, maxH);
        this.renderGrid();
      });
    });
  }

  /** WPS 风格编辑态单元格右键菜单：精简 3 图标剪贴板 + 设置单元格格式，上方联动单行文本格式条与常用符号 Ω */
  _showInlineEditContextMenu(clientX, clientY, inp, r, c, finish) {
    const menu = document.getElementById("rptContextMenu");
    if (!menu || !this.sheet || !inp) return;
    this._inlineCtxOpen = true;
    const cellObj = this.getCell(r, c);
    cellObj.style = cellObj.style || {};
    const st = cellObj.style;
    const fInput = document.getElementById("rptFormulaInput");

    const syncInpVisual = () => {
      inp.style.fontFamily = st.fontFamily || "";
      inp.style.fontSize = st.fontSize ? `${st.fontSize}px` : "";
      inp.style.fontWeight = st.bold ? "700" : "";
      inp.style.color = st.color || "";
    };
    syncInpVisual();

    const insertAtCaret = (txt) => {
      const s = inp.selectionStart ?? inp.value.length;
      const e = inp.selectionEnd ?? inp.value.length;
      inp.value = inp.value.slice(0, s) + txt + inp.value.slice(e);
      const pos = s + txt.length;
      inp.focus();
      inp.setSelectionRange(pos, pos);
      if (fInput) fInput.value = inp.value;
    };

    const fmtIco = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
    menu.innerHTML = `
      <div class="ctx-quick-bar is-3col">
        <button type="button" class="ctx-quick-btn" data-ed-act="copy" title="复制 (Ctrl+C)">
          <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        </button>
        <button type="button" class="ctx-quick-btn" data-ed-act="cut" title="剪切 (Ctrl+X)">
          <svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.12 15.88M14.47 14.48L20 20M8.12 8.12L12 12"/></svg>
        </button>
        <button type="button" class="ctx-quick-btn" data-ed-act="paste" title="粘贴 (Ctrl+V)">
          <svg viewBox="0 0 24 24"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/></svg>
        </button>
      </div>
      <button type="button" class="ctx-item" data-ed-act="format">
        <span class="ctx-item-main"><span class="ctx-ico">${fmtIco}</span><span>设置单元格格式(F)...</span></span>
        <span class="ctx-kbd">Ctrl+1</span>
      </button>`;

    menu.classList.add("open");
    const mw = menu.offsetWidth || 216;
    const mh = menu.offsetHeight || 74;
    const left = Math.min(window.innerWidth - mw - 8, Math.max(6, clientX));
    let top = Math.min(window.innerHeight - mh - 8, Math.max(54, clientY));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    // 上方精简迷你文本工具条（对齐 WPS 编辑态右键）
    let mini = document.getElementById("rptContextMiniBar");
    if (!mini) {
      mini = document.createElement("div");
      mini.id = "rptContextMiniBar";
      mini.className = "rpt-ctx-mini";
      document.body.appendChild(mini);
    }
    mini.classList.add("is-inline-mini");
    let showSyms = false;
    const SYMBOLS = ["±", "°", "℃", "×", "÷", "≥", "≤", "≠", "≈", "¥", "€", "%", "‰", "√", "∑", "∞", "→", "←", "↑", "↓", "✓", "✕"];

    const renderInlineMini = () => {
      const curSize = Number(st.fontSize || 12);
      const curColor = st.color || "#DC2626";
      const sizes = [10, 11, 12, 13, 14, 16, 18, 20, 24];
      mini.innerHTML = `
        <div class="rpt-mini-row">
          <select class="rpt-mini-sel" id="edMiniFont" style="width:88px;" title="字体">
            <option value="" ${!st.fontFamily ? "selected" : ""}>默认字体</option>
            <option value="'Microsoft YaHei', sans-serif" ${st.fontFamily?.includes("YaHei") ? "selected" : ""}>微软雅黑</option>
            <option value="SimSun, serif" ${st.fontFamily?.includes("SimSun") ? "selected" : ""}>宋体</option>
            <option value="SimHei, sans-serif" ${st.fontFamily?.includes("SimHei") ? "selected" : ""}>黑体</option>
            <option value="Arial, sans-serif" ${st.fontFamily?.includes("Arial") ? "selected" : ""}>Arial</option>
            <option value="'JetBrains Mono', Consolas, monospace" ${st.fontFamily?.includes("Mono") ? "selected" : ""}>等宽字体</option>
          </select>
          <select class="rpt-mini-sel mono" id="edMiniSize" style="width:46px;" title="字号">
            ${sizes.map((s) => `<option value="${s}" ${curSize === s ? "selected" : ""}>${s}</option>`).join("")}
          </select>
          <button type="button" class="rpt-mini-btn ${st.bold ? "active" : ""}" data-ed-mini="bold" title="加粗"><b>B</b></button>
          <label class="rpt-mini-color" title="文字颜色">
            <span>A</span>
            <span class="rpt-mini-swatch" style="background:${curColor};"></span>
            <input type="color" id="edMiniColor" value="${curColor}" />
          </label>
          <button type="button" class="rpt-mini-btn" data-ed-mini="sizeUp" title="增大字号">A+</button>
          <button type="button" class="rpt-mini-btn" data-ed-mini="sizeDown" title="减小字号">A-</button>
          <button type="button" class="rpt-mini-btn ${showSyms ? "active" : ""}" data-ed-mini="symToggle" title="插入符号">Ω</button>
        </div>
        ${showSyms ? `<div class="rpt-sym-grid">${SYMBOLS.map((ch) => `<button type="button" class="rpt-sym-btn" data-ed-sym="${ch}">${ch}</button>`).join("")}</div>` : ""}`;

      mini.classList.add("open");
      const miniW = mini.offsetWidth || 286;
      const miniH = mini.offsetHeight || 38;
      const mLeft = Math.min(window.innerWidth - miniW - 8, Math.max(6, left));
      let mTop = top - miniH - 6;
      if (mTop < 6) mTop = Math.min(window.innerHeight - miniH - 8, top + mh + 6);
      mini.style.left = `${mLeft}px`;
      mini.style.top = `${mTop}px`;

      mini.querySelector("#edMiniFont").onchange = (ev) => { st.fontFamily = ev.target.value; syncInpVisual(); inp.focus(); };
      mini.querySelector("#edMiniSize").onchange = (ev) => { st.fontSize = Number(ev.target.value); syncInpVisual(); inp.focus(); };
      mini.querySelector("#edMiniColor").oninput = (ev) => {
        st.color = ev.target.value;
        syncInpVisual();
        mini.querySelector("#edMiniColor").previousElementSibling.style.background = ev.target.value;
      };
      mini.querySelectorAll("[data-ed-mini]").forEach((btn) => {
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => {
          const cmd = btn.dataset.edMini;
          if (cmd === "bold") st.bold = !st.bold;
          else if (cmd === "sizeUp") st.fontSize = Math.min(36, Number(st.fontSize || 12) + 1);
          else if (cmd === "sizeDown") st.fontSize = Math.max(8, Number(st.fontSize || 12) - 1);
          else if (cmd === "symToggle") showSyms = !showSyms;
          syncInpVisual();
          renderInlineMini();
          inp.focus();
        };
      });
      mini.querySelectorAll("[data-ed-sym]").forEach((btn) => {
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => {
          insertAtCaret(btn.dataset.edSym);
          showSyms = false;
          renderInlineMini();
        };
      });
    };
    renderInlineMini();

    menu.querySelectorAll("[data-ed-act]").forEach((btn) => {
      btn.onmousedown = (ev) => ev.preventDefault();
      btn.onclick = async () => {
        const act = btn.dataset.edAct;
        const s = inp.selectionStart ?? 0;
        const e = inp.selectionEnd ?? inp.value.length;
        const hasRange = e > s;
        if (act === "copy") {
          const txt = hasRange ? inp.value.slice(s, e) : inp.value;
          try { await safeCopyText(txt); } catch { /* ignore */ }
          this._inlineTextClip = txt;
          this.hideContextMenu();
          inp.focus();
        } else if (act === "cut") {
          const txt = hasRange ? inp.value.slice(s, e) : inp.value;
          try { await safeCopyText(txt); } catch { /* ignore */ }
          this._inlineTextClip = txt;
          if (hasRange) {
            inp.value = inp.value.slice(0, s) + inp.value.slice(e);
            inp.setSelectionRange(s, s);
          } else {
            inp.value = "";
          }
          if (fInput) fInput.value = inp.value;
          this.hideContextMenu();
          inp.focus();
        } else if (act === "paste") {
          const txt = await safeReadClipboardText(this._inlineTextClip || "");
          if (txt) insertAtCaret(txt.replace(/\r?\n/g, " "));
          this.hideContextMenu();
          inp.focus();
        } else if (act === "format") {
          this.hideContextMenu();
          finish(true);
          this._openCellFormatModal();
        }
      };
    });
  }

  /** Excel 式单元格就地内联编辑（支持 Alt+Enter 格内换行、多行自适应、输入 = 实时公式点选/补全/F4 锁定与工作表保护校验） */
  startInlineEdit(r, c, seedChar = null) {
    const vp = document.getElementById("rptGridViewport");
    if (!vp || !this.sheet) return;
    const cellObj = this.getCell(r, c);
    if (this._isCellProtectedLocked(r, c)) {
      showToast(this.sheet.protected ? "当前工作表已保护，仅允许未锁定单元格编辑" : "该单元格已锁定（右键「设置单元格格式 → 保护」可解锁）", "info");
      return;
    }
    const td = vp.querySelector(`td.grid-cell[data-r="${r}"][data-c="${c}"]`);
    if (!td || td.classList.contains("has-cell-widget")) return;
    if (td.querySelector(".grid-inline-editor")) return;

    const origVal = String(cellObj.value ?? "");
    const openedAt = Date.now();
    const inp = document.createElement("textarea");
    inp.className = "grid-inline-editor";
    inp.rows = 1;
    inp.value = seedChar !== null ? seedChar : origVal;
    const autoResizeEditor = () => {
      const val = String(inp.value || "");
      const hasMultiLine = val.includes("\n");
      const baseH = td.offsetHeight || 26;
      if (!hasMultiLine) {
        inp.style.height = "100%";
        if (inp.scrollHeight > baseH + 2) {
          const nextH = Math.min(180, inp.scrollHeight + 2);
          inp.style.height = `${nextH}px`;
          inp.style.overflowY = inp.scrollHeight > 180 ? "auto" : "hidden";
        } else {
          inp.style.overflowY = "hidden";
        }
      } else {
        inp.style.height = "auto";
        const nextH = Math.max(baseH, Math.min(180, inp.scrollHeight + 4));
        inp.style.height = `${nextH}px`;
        inp.style.overflowY = inp.scrollHeight > 180 ? "auto" : "hidden";
      }
    };
    td.appendChild(inp);
    autoResizeEditor();
    inp.focus();
    const endPos = inp.value.length;
    inp.setSelectionRange(endPos, endPos);

    const fInput = document.getElementById("rptFormulaInput");
    if (fInput) fInput.value = inp.value;

    const syncFormulaState = () => {
      const v = String(inp.value || "");
      const isEq = v.startsWith("=");
      this._formulaEditing = isEq;
      this._activeFormulaInput = isEq ? inp : null;
      if (isEq) {
        this._formulaOrigin = { sheetIdx: this.activeSheetIdx, r, c };
        this._applyFormulaRefHighlights(v);
        this._updateFormulaFnHint(v, inp.selectionStart ?? v.length);
        this._updateFormulaAutocomplete(inp);
      } else {
        this._formulaOrigin = null;
        this._clearFormulaRefHighlights();
        this._updateFormulaFnHint("", 0);
        this._closeFormulaAutocomplete();
      }
    };
    syncFormulaState();

    inp.addEventListener("input", () => {
      if (fInput) fInput.value = inp.value;
      autoResizeEditor();
      syncFormulaState();
    });
    inp.addEventListener("keyup", () => {
      if (this._formulaEditing) {
        this._updateFormulaFnHint(inp.value, inp.selectionStart ?? inp.value.length);
        this._updateFormulaAutocomplete(inp);
      }
    });
    inp.addEventListener("click", () => {
      if (this._formulaEditing) {
        this._updateFormulaFnHint(inp.value, inp.selectionStart ?? inp.value.length);
      }
    });
    inp.addEventListener("mousedown", (e) => e.stopPropagation());
    inp.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._showInlineEditContextMenu(e.clientX, e.clientY, inp, r, c, finish);
    });

    let committed = false;
    const finish = (save, moveDir = null) => {
      if (committed) return;
      committed = true;
      let nextVal = inp.value;
      if (save && String(nextVal).startsWith("=")) {
        nextVal = this._autoCloseFormulaParens(nextVal);
      }
      inp.remove();
      this._formulaEditing = false;
      this._activeFormulaInput = null;
      this._formulaOrigin = null;
      this._formulaPickAnchor = null;
      this._formulaPicking = false;
      this._inlineFinishFn = null;
      this._clearFormulaRefHighlights();
      this._updateFormulaFnHint("", 0);
      this._closeFormulaAutocomplete();

      if (save && moveDir === "ctrl_fill") {
        // Excel 同款 Ctrl+Enter：把当前输入值/相对公式批量填充至整个选中区域
        const { r1, c1, r2, c2 } = this.normSel;
        this.snapshot();
        for (let rr = r1; rr <= r2; rr++) {
          for (let cc = c1; cc <= c2; cc++) {
            if (this._isCellProtectedLocked(rr, cc)) continue;
            const fillV = String(nextVal).startsWith("=") ? this._shiftFormulaRefs(nextVal, rr - r, cc - c) : nextVal;
            this.setCellValue(rr, cc, fillV);
          }
        }
      } else if (save && nextVal !== origVal) {
        this.snapshot();
        this.setCellValue(r, c, nextVal);
        // 包含格内换行时自动开启自动换行并适配行高
        if (String(nextVal).includes("\n")) {
          const curCell = this.getCell(r, c);
          curCell.style = { ...(curCell.style || {}), wrap: true };
          this.sheet.rowHeights = this.sheet.rowHeights || {};
          const needH = Math.min(220, Math.max(Number(this.sheet.rowHeights[String(r)] || 26), String(nextVal).split("\n").length * 20 + 8));
          this.sheet.rowHeights[String(r)] = needH;
        }
      }
      if (moveDir === "down") {
        const nr = Math.min((this.sheet.rows || 14) - 1, r + 1);
        const dest = this._resolveMasterCell(nr, c);
        this.sel = { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c };
      } else if (moveDir === "up") {
        const nr = Math.max(0, r - 1);
        const dest = this._resolveMasterCell(nr, c);
        this.sel = { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c };
      } else if (moveDir === "right") {
        const nc = Math.min((this.sheet.cols || 10) - 1, c + 1);
        const dest = this._resolveMasterCell(r, nc);
        this.sel = { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c };
      } else if (moveDir === "left") {
        const nc = Math.max(0, c - 1);
        const dest = this._resolveMasterCell(r, nc);
        this.sel = { r1: dest.r, c1: dest.c, r2: dest.r, c2: dest.c };
      }
      this.renderGrid();
      this.syncSelectionUI();
    };
    this._inlineFinishFn = finish;

    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (this._handleFormulaAcKeydown(e, inp)) return;
      if (e.key === "F4" && this._formulaEditing) {
        e.preventDefault();
        this._toggleFormulaAbsRefAtCursor(inp);
        if (fInput) fInput.value = inp.value;
        return;
      }
      // Excel 同款 Alt+Enter：单元格内插入换行符
      if (e.key === "Enter" && e.altKey && !e.isComposing) {
        e.preventDefault();
        const s = inp.selectionStart ?? inp.value.length;
        const end = inp.selectionEnd ?? s;
        inp.value = `${inp.value.slice(0, s)}\n${inp.value.slice(end)}`;
        inp.setSelectionRange(s + 1, s + 1);
        if (fInput) fInput.value = inp.value;
        autoResizeEditor();
        return;
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); finish(true, "ctrl_fill"); }
      else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); finish(true, e.shiftKey ? "up" : "down"); }
      else if (e.key === "Tab") { e.preventDefault(); finish(true, e.shiftKey ? "left" : "right"); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    inp.addEventListener("blur", () => {
      if (this._inlineCtxOpen) return;
      if (Date.now() - openedAt < 120) {
        setTimeout(() => { if (!committed && document.body.contains(inp)) inp.focus(); }, 0);
        return;
      }
      setTimeout(() => {
        if (committed) return;
        // 正在点选/拖选公式区域或点击联想项/切换工作表进行跨表选区时，不结束编辑
        if (this._formulaPicking || this._formulaSwitchingSheet) return;
        if (document.activeElement === inp) return;
        if (document.activeElement === fInput && this._formulaEditing) {
          // 焦点平滑交接给顶部 fx 公式栏继续跨表选区
          committed = true;
          inp.remove();
          this._activeFormulaInput = fInput;
          return;
        }
        finish(true, null);
      }, 60);
    });
  }

  /** 渲染成熟多 Sheet 底部标签栏（单击切换 / 双击内联改名 / 右键完整菜单 / + 新建 / Excel+ 导入表单） */
  renderSheetTabs() {
    const bar = document.getElementById("rptSheetTabs");
    if (!this.report || !this.report.config) { bar.innerHTML = ""; return; }
    const sheets = this.report.config.sheets || [];
    if (sheets.length && sheets.every((s) => s.hidden)) sheets[0].hidden = false;
    if (this.activeSheetIdx >= sheets.length) this.activeSheetIdx = Math.max(0, sheets.length - 1);
    if (sheets[this.activeSheetIdx]?.hidden) {
      const visIdx = sheets.findIndex((s) => !s.hidden);
      if (visIdx >= 0) this.activeSheetIdx = visIdx;
    }
    const escH = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const hiddenCount = sheets.filter((s) => s.hidden).length;

    bar.innerHTML =
      `<button type="button" class="btn btn-xs btn-ghost" id="btnRptSheetSwitcher" title="工作表快速跳转器（检索/切换/恢复隐藏）" style="padding:0 5px;flex-shrink:0;">☰</button>` +
      sheets
        .map(
          (s, idx) => {
            if (s.hidden) return "";
            const tcStyle = s.tabColor ? ` style="border-bottom:3px solid ${escH(s.tabColor)};"` : "";
            return `<button type="button" class="sheet-tab ${idx === this.activeSheetIdx ? "active" : ""}" draggable="true" data-sidx="${idx}"${tcStyle} title="单击切换 · 拖拽左右调序 · 双击重命名 · 右键管理">${escH(s.name || `Sheet${idx + 1}`)}</button>`;
          }
        )
        .join("") +
      `<button type="button" class="btn btn-xs" id="btnAddSheetInner" title="新增空白工作表">+ Sheet</button>` +
      `<button type="button" class="btn btn-xs btn-ghost" id="btnAddSheetFromExcel" title="从 .xls / .xlsx 导入工作表">Excel+</button>` +
      (hiddenCount ? `<button type="button" class="btn btn-xs btn-ghost" id="btnUnhideSheets" title="取消隐藏工作表">恢复隐藏(${hiddenCount})</button>` : "");

    document.getElementById("btnRptSheetSwitcher")?.addEventListener("click", () => this._openSheetSwitcherModal());

    let dragSrcIdx = -1;
    const clearDragCls = () => {
      bar.querySelectorAll(".sheet-tab").forEach((el) => el.classList.remove("is-dragging", "drag-over-left", "drag-over-right"));
    };

    bar.querySelectorAll(".sheet-tab").forEach((btn) => {
      const idx = Number(btn.dataset.sidx);
      btn.addEventListener("mousedown", () => {
        if (this._formulaEditing && this._formulaOrigin) {
          this._formulaSwitchingSheet = true;
        }
      });
      btn.addEventListener("click", () => {
        if (idx === this.activeSheetIdx) return;
        if (this._formulaEditing && this._formulaOrigin) {
          // 若当前是从格内编辑器切表做跨 Sheet 公式点选，平滑把焦点交接给顶部 fx 公式栏
          const fBar = document.getElementById("rptFormulaInput");
          if (this._activeFormulaInput && this._activeFormulaInput !== fBar && fBar) {
            fBar.value = this._activeFormulaInput.value;
            this._activeFormulaInput = fBar;
          }
          this.activeSheetIdx = idx;
          this.renderGrid();
          this.renderSheetTabs();
          fBar?.focus();
          return;
        }
        this.activeSheetIdx = idx;
        this._allSheetSelected = false;
        this.extraSelections = [];
        this._traceArrows = [];
        this._findHits = [];
        this._findIdx = -1;
        this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
        this.renderAll();
      });
      // 拖拽左右调整 Sheet 表单位置（支持 Ctrl+Z 撤销，保持激活表索引同步）
      btn.addEventListener("dragstart", (e) => {
        if (btn.querySelector("input")) { e.preventDefault(); return; }
        dragSrcIdx = idx;
        btn.classList.add("is-dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(idx));
      });
      btn.addEventListener("dragover", (e) => {
        if (dragSrcIdx < 0 || dragSrcIdx === idx) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const rect = btn.getBoundingClientRect();
        const isRight = e.clientX > rect.left + rect.width / 2;
        btn.classList.toggle("drag-over-left", !isRight);
        btn.classList.toggle("drag-over-right", isRight);
      });
      btn.addEventListener("dragleave", () => {
        btn.classList.remove("drag-over-left", "drag-over-right");
      });
      btn.addEventListener("drop", (e) => {
        e.preventDefault();
        if (dragSrcIdx < 0 || dragSrcIdx === idx) { clearDragCls(); return; }
        const rect = btn.getBoundingClientRect();
        const isRight = e.clientX > rect.left + rect.width / 2;
        let targetIdx = isRight ? idx + 1 : idx;
        if (dragSrcIdx < targetIdx) targetIdx -= 1;
        clearDragCls();
        if (targetIdx === dragSrcIdx || targetIdx < 0 || targetIdx >= sheets.length) {
          dragSrcIdx = -1;
          return;
        }
        this.snapshot();
        const activeRef = sheets[this.activeSheetIdx];
        const origRef = this._formulaOrigin ? sheets[this._formulaOrigin.sheetIdx] : null;
        const [moved] = sheets.splice(dragSrcIdx, 1);
        sheets.splice(targetIdx, 0, moved);
        this.activeSheetIdx = Math.max(0, sheets.indexOf(activeRef));
        if (origRef && this._formulaOrigin) {
          const newOrigIdx = sheets.indexOf(origRef);
          if (newOrigIdx >= 0) this._formulaOrigin.sheetIdx = newOrigIdx;
        }
        dragSrcIdx = -1;
        this.renderSheetTabs();
      });
      btn.addEventListener("dragend", () => {
        dragSrcIdx = -1;
        clearDragCls();
      });
      // 双击工作表标签就地内联重命名
      btn.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        btn.draggable = false;
        this._renameSheetInline(idx, btn);
      });
      // 右键弹出工作表管理菜单
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._showSheetTabContextMenu(idx, e.clientX, e.clientY);
      });
    });

    document.getElementById("btnAddSheetInner")?.addEventListener("click", () => {
      this._createBlankSheet();
    });
    document.getElementById("btnAddSheetFromExcel")?.addEventListener("click", () => {
      document.getElementById("rptExcelTplInput")?.click();
    });
    document.getElementById("btnUnhideSheets")?.addEventListener("click", () => {
      this._openUnhideSheetsModal();
    });
  }

  _createBlankSheet() {
    if (!this.report?.config) return;
    const sheets = this.report.config.sheets || (this.report.config.sheets = []);
    this.snapshot();
    let n = sheets.length + 1;
    while (sheets.some((s) => s.name === `Sheet${n}`)) n++;
    sheets.push({
      name: `Sheet${n}`, rows: 16, cols: 10, colWidths: {}, rowHeights: {},
      freeze: { row: 0, col: 0 }, merges: [], conditionalFormats: [], cells: {},
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
    this.renderAll();
  }

  _renameSheetInline(idx, tabBtn) {
    const sheets = this.report?.config?.sheets || [];
    const sh = sheets[idx];
    if (!sh || !tabBtn) return;
    const orig = sh.name || `Sheet${idx + 1}`;
    const inp = document.createElement("input");
    inp.className = "ctrl-input";
    inp.style.cssText = "width:88px;height:20px;font-size:11.5px;padding:0 4px;";
    inp.value = orig;
    tabBtn.textContent = "";
    tabBtn.appendChild(inp);
    inp.focus();
    inp.select();
    let done = false;
    const commit = (save) => {
      if (done) return;
      done = true;
      const nv = inp.value.trim();
      if (save && nv && nv !== orig) {
        this.snapshot();
        const finalName = nv.slice(0, 28);
        sh.name = finalName;
        this._renameSheetReferences(orig, finalName);
      }
      this.renderSheetTabs();
      this.renderInspector();
    };
    inp.addEventListener("click", (ev) => ev.stopPropagation());
    inp.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") { ev.preventDefault(); commit(true); }
      else if (ev.key === "Escape") { ev.preventDefault(); commit(false); }
    });
    inp.addEventListener("blur", () => commit(true));
  }

  _showSheetTabContextMenu(idx, x, y) {
    const menu = document.getElementById("rptContextMenu");
    const sheets = this.report?.config?.sheets || [];
    if (!menu || !sheets[idx]) return;
    const visibleSheets = sheets.filter((s) => !s.hidden);
    const hiddenSheets = sheets.filter((s) => s.hidden);
    const items = [
      { id: "sh_add", label: "+ 新建空白工作表" },
      { id: "sh_dup", label: "复制当前工作表" },
      { id: "sh_ren", label: "重命名工作表" },
      { id: "sh_xl", label: "从 Excel 导入工作表..." },
      { sep: true },
      { id: "sh_hide", label: "隐藏工作表", disabled: visibleSheets.length <= 1 },
      { id: "sh_unhide", label: `取消隐藏工作表 (${hiddenSheets.length})...`, disabled: hiddenSheets.length === 0 },
      { sep: true },
      { id: "sh_left", label: "向左移动", disabled: idx <= 0 },
      { id: "sh_right", label: "向右移动", disabled: idx >= sheets.length - 1 },
      { sep: true },
      { id: "sh_del", label: "删除工作表", danger: true, disabled: sheets.length <= 1 },
    ];
    const tabPalette = ["#2563EB", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#0EA5E9", ""];
    const colorBarHtml = `<div class="rpt-tab-color-bar" title="工作表标签颜色">${tabPalette
      .map((col) => `<button type="button" class="rpt-tab-color-dot" data-stcol="${col}" style="background:${col || "transparent"};" title="${col ? col : "清除颜色"}">${col ? "" : "×"}</button>`)
      .join("")}</div>`;
    menu.innerHTML =
      items
        .map((it) =>
          it.sep
            ? '<div class="ctx-sep"></div>'
            : `<button type="button" class="ctx-item ${it.danger ? "danger" : ""}" data-sctx="${it.id}" ${it.disabled ? "disabled" : ""}><span>${it.label}</span></button>`
        )
        .join("") + '<div class="ctx-sep"></div>' + colorBarHtml;
    menu.classList.add("open");
    const mw = menu.offsetWidth || 170;
    const mh = menu.offsetHeight || 250;
    menu.style.left = `${Math.max(6, Math.min(x, window.innerWidth - mw - 8))}px`;
    menu.style.top = `${Math.max(6, Math.min(y - mh, window.innerHeight - mh - 8))}px`;

    menu.querySelectorAll("[data-stcol]").forEach((dot) => {
      dot.addEventListener("click", () => {
        this.snapshot();
        sheets[idx].tabColor = dot.dataset.stcol || "";
        this.hideContextMenu();
        this.renderSheetTabs();
      });
    });

    menu.querySelectorAll("[data-sctx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.sctx;
        this.hideContextMenu();
        if (act === "sh_add") {
          this._createBlankSheet();
        } else if (act === "sh_dup") {
          this.snapshot();
          const copy = JSON.parse(JSON.stringify(sheets[idx]));
          copy.name = `${copy.name || "Sheet"}_副本`.slice(0, 28);
          sheets.splice(idx + 1, 0, copy);
          this.activeSheetIdx = idx + 1;
          this.renderAll();
        } else if (act === "sh_ren") {
          const tabBtn = document.querySelector(`#rptSheetTabs .sheet-tab[data-sidx="${idx}"]`);
          if (tabBtn) this._renameSheetInline(idx, tabBtn);
        } else if (act === "sh_xl") {
          document.getElementById("rptExcelTplInput")?.click();
        } else if (act === "sh_hide") {
          if (visibleSheets.length <= 1) { showToast("至少保留一张可见工作表", "info"); return; }
          this.snapshot();
          sheets[idx].hidden = true;
          if (this.activeSheetIdx === idx) {
            const nxt = sheets.findIndex((s) => !s.hidden);
            if (nxt >= 0) this.activeSheetIdx = nxt;
          }
          this.renderAll();
          showToast(`已隐藏工作表「${sheets[idx].name || `Sheet${idx + 1}`}」`, "ok");
        } else if (act === "sh_unhide") {
          this._openUnhideSheetsModal();
        } else if (act === "sh_left" && idx > 0) {
          this.snapshot();
          [sheets[idx - 1], sheets[idx]] = [sheets[idx], sheets[idx - 1]];
          this.activeSheetIdx = idx - 1;
          this.renderAll();
        } else if (act === "sh_right" && idx < sheets.length - 1) {
          this.snapshot();
          [sheets[idx + 1], sheets[idx]] = [sheets[idx], sheets[idx + 1]];
          this.activeSheetIdx = idx + 1;
          this.renderAll();
        } else if (act === "sh_del" && sheets.length > 1) {
          const doDel = () => {
            this.snapshot();
            sheets.splice(idx, 1);
            this.activeSheetIdx = Math.max(0, Math.min(this.activeSheetIdx, sheets.length - 1));
            this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
            this.renderAll();
          };
          if (this.ctx.confirmDanger) {
            this.ctx.confirmDanger("删除工作表", `确认删除工作表「${sheets[idx].name}」？此操作不可撤销。`, doDel);
          } else {
            doDel();
          }
        }
      });
    });
  }

  /** 两步式 Excel (.xls/.xlsx) 选 Sheet 导入弹窗（支持单选或多选工作表，保留样式/公式/合并，导入后直接二次加工） */
  async _openExcelImportModal(file) {
    if (!this.ctx.openModal) return;
    const toBase64 = (f) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = String(reader.result || "");
          resolve(res.includes(",") ? res.split(",", 2)[1] : res);
        };
        reader.onerror = () => reject(new Error("读取文件失败"));
        reader.readAsDataURL(f);
      });

    try {
      showToast(`正在解析 ${file.name}...`, "info");
      const b64 = await toBase64(file);
      const info = await api.inspectReportExcelTemplate(file.name, b64);
      const sheets = info.sheets || [];
      if (!sheets.length) {
        showToast("未在 Excel 文件中检测到工作表", "danger");
        return;
      }
      const escH = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

      const renderPreviewTbl = (sh) => {
        const rows = sh.preview || [];
        if (!rows.length) return `<div class="empty-tip">—</div>`;
        return `<table class="data-table" style="font-size:11px;"><tbody>${rows
          .map((r) => `<tr>${r.map((v) => `<td>${escH(v)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`;
      };

      const bodyHtml = `
        <div style="display:grid;grid-template-columns:220px 1fr;gap:10px;min-height:220px;">
          <div style="border:1px solid var(--border-subtle);border-radius:5px;padding:6px;display:flex;flex-direction:column;gap:4px;max-height:270px;overflow:auto;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:4px;border-bottom:1px solid var(--border-subtle);font-size:11.5px;font-weight:600;">
              <span>工作表 (${sheets.length})</span>
              <label style="font-weight:400;font-size:11px;cursor:pointer;"><input type="checkbox" id="xlChkAll" /> 全选</label>
            </div>
            <div id="xlSheetList" style="display:flex;flex-direction:column;gap:3px;">
              ${sheets
                .map(
                  (s, i) => `<div class="xl-sh-row ${i === 0 ? "active" : ""}" data-xl-idx="${i}" style="display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:4px;cursor:pointer;font-size:12px;">
                    <input type="checkbox" class="xl-sh-chk" value="${escH(s.name)}" ${i === 0 ? "checked" : ""} />
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escH(s.name)}</span>
                    <span class="mono" style="font-size:10px;color:var(--text-tertiary);">${s.rows}×${s.cols}</span>
                  </div>`
                )
                .join("")}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
            <div class="table-wrap" id="xlPreviewBox" style="flex:1;max-height:190px;border:1px solid var(--border-subtle);border-radius:5px;">
              ${renderPreviewTbl(sheets[0])}
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:center;">
              <div>
                <label style="font-size:11px;color:var(--text-secondary);display:block;margin-bottom:3px;">导入方式</label>
                <select class="ctrl-select" id="xlImportTarget" style="width:100%;">
                  <option value="append">追加为新工作表 (Sheet)</option>
                  <option value="replace">覆盖当前工作表</option>
                  <option value="new_report">新建独立表单</option>
                </select>
              </div>
              <div id="xlNewNameWrap" style="display:none;">
                <label style="font-size:11px;color:var(--text-secondary);display:block;margin-bottom:3px;">新表单名称</label>
                <input class="ctrl-input" id="xlNewReportName" value="${escH(file.name.replace(/\.[^.]+$/, ""))}" />
              </div>
            </div>
          </div>
        </div>`;

      const footHtml = `
        <button type="button" class="btn" id="mdlXlCancel">${t("act.cancel")}</button>
        <button type="button" class="btn btn-primary" id="mdlXlOk">导入到表单编辑器</button>`;

      this.ctx.openModal(`导入 Excel 模板 · ${file.name}`, bodyHtml, footHtml, { wide: true });

      const listEl = document.getElementById("xlSheetList");
      const prevEl = document.getElementById("xlPreviewBox");
      const targetSel = document.getElementById("xlImportTarget");
      const nameWrap = document.getElementById("xlNewNameWrap");
      const chkAll = document.getElementById("xlChkAll");

      chkAll?.addEventListener("change", () => {
        document.querySelectorAll(".xl-sh-chk").forEach((c) => { c.checked = chkAll.checked; });
      });
      targetSel?.addEventListener("change", () => {
        if (nameWrap) nameWrap.style.display = targetSel.value === "new_report" ? "" : "none";
      });
      listEl?.addEventListener("click", (ev) => {
        const row = ev.target.closest("[data-xl-idx]");
        if (!row) return;
        const i = Number(row.dataset.xlIdx);
        listEl.querySelectorAll("[data-xl-idx]").forEach((r) => {
          r.style.background = r === row ? "var(--accent-soft)" : "";
        });
        if (prevEl && sheets[i]) prevEl.innerHTML = renderPreviewTbl(sheets[i]);
      });

      document.getElementById("mdlXlCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlXlOk")?.addEventListener("click", async () => {
        const chosen = [...document.querySelectorAll(".xl-sh-chk:checked")].map((c) => c.value);
        if (!chosen.length) {
          showToast("请至少选择一个工作表", "danger");
          return;
        }
        const mode = targetSel?.value || "append";
        try {
          const res = await api.importReportExcelTemplate({
            filename: file.name,
            content_base64: b64,
            sheet_names: chosen,
            create_new: mode === "new_report",
            report_name: document.getElementById("xlNewReportName")?.value.trim() || "",
          });
          this.ctx.closeModal();
          if (mode === "new_report" && res.report) {
            await this.ctx.onSaved?.();
            await this.populateSelector(res.report.id);
            showToast(`已创建表单「${res.report.name}」(${(res.sheets || []).length} 表)`, "ok");
            return;
          }
          if (!this.report?.config) return;
          this.snapshot();
          const importedSheets = res.sheets || (res.sheet ? [res.sheet] : []);
          const curSheets = this.report.config.sheets || (this.report.config.sheets = []);
          if (mode === "replace" && curSheets.length) {
            curSheets.splice(this.activeSheetIdx, 1, ...importedSheets);
          } else {
            // 避免重名
            importedSheets.forEach((sh) => {
              let nm = sh.name || "ExcelSheet";
              let k = 2;
              while (curSheets.some((x) => x.name === nm)) nm = `${sh.name}_${k++}`.slice(0, 28);
              sh.name = nm;
            });
            curSheets.push(...importedSheets);
            this.activeSheetIdx = curSheets.length - importedSheets.length;
          }
          if (res.printConfig) {
            this.report.config.printConfig = { ...(this.report.config.printConfig || {}), ...res.printConfig };
          }
          this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
          this.renderAll();
          showToast(`已导入 ${importedSheets.length} 个 Excel 工作表，可直接选中单元格绑定数据源`, "ok");
        } catch (err) {
          showToast(err.message, "danger");
        }
      });
    } catch (err) {
      showToast(err.message, "danger");
    }
  }

  /**
   * 高频选区局部增量 DOM 更新（单击/拖拽框选/方向键/Tab）：
   * 原地切换单元格与行列头选区类名、聚光灯及填充柄位置，零整表重建、不闪烁重载图表。
   */
  _updateSelectionDomInPlace(scrollActiveIntoView = false) {
    if (!this.sheet) return;
    const vp = document.getElementById("rptGridViewport");
    const tbl = vp?.querySelector("table.excel-grid");
    if (!vp || !tbl) {
      this.renderGrid();
      return;
    }
    // 切换单元格选区时清除悬浮/沉底对象选中态
    vp.querySelectorAll(".widget-overlay-card.selected, .float-back-handle.selected").forEach((el) => el.classList.remove("selected"));

    const { r1: rMin, c1: cMin, r2: rMax, c2: cMax } = this.normSel;
    const extras = (this.extraSelections || []).map((s) => ({
      r1: Math.min(s.r1, s.r2),
      r2: Math.max(s.r1, s.r2),
      c1: Math.min(s.c1, s.c2),
      c2: Math.max(s.c1, s.c2),
    }));

    tbl.querySelectorAll("td.selected, td.in-range, td.in-extra-sel, td.rpt-spotlight-rc").forEach((el) => {
      el.classList.remove("selected", "in-range", "in-extra-sel", "rpt-spotlight-rc");
    });
    tbl.querySelectorAll("th.hdr-active").forEach((el) => el.classList.remove("hdr-active"));

    for (let c = cMin; c <= cMax; c++) {
      tbl.querySelector(`th.col-hdr[data-col="${c}"]`)?.classList.add("hdr-active");
    }
    for (let r = rMin; r <= rMax; r++) {
      tbl.querySelector(`th.row-hdr[data-row="${r}"]`)?.classList.add("hdr-active");
    }

    let activeTd = null;
    let handleTd = null;
    const masterBR = typeof this._resolveMasterCell === "function" ? this._resolveMasterCell(rMax, cMax) : { r: rMax, c: cMax };
    const cells = tbl.tBodies[0] ? tbl.tBodies[0].querySelectorAll("td.grid-cell") : tbl.querySelectorAll("td.grid-cell");
    for (let i = 0; i < cells.length; i++) {
      const td = cells[i];
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      if (r === this.sel.r1 && c === this.sel.c1) {
        td.classList.add("selected");
        activeTd = td;
      } else if (r >= rMin && r <= rMax && c >= cMin && c <= cMax) {
        td.classList.add("in-range");
      } else if (extras.length && extras.some((s) => r >= s.r1 && r <= s.r2 && c >= s.c1 && c <= s.c2)) {
        td.classList.add("in-extra-sel");
      }
      if (this.spotlightMode && (r === this.sel.r1 || c === this.sel.c1)) {
        td.classList.add("rpt-spotlight-rc");
      }
      if ((r === rMax && c === cMax) || (!handleTd && r === masterBR.r && c === masterBR.c)) {
        handleTd = td;
      }
    }

    const fh = vp.querySelector("[data-fill-handle]");
    if (fh && handleTd) {
      if (fh.parentElement !== handleTd) handleTd.appendChild(fh);
    } else if (!fh || !handleTd) {
      // 虚拟滚动下目标格不在当前窗口时，先将视口滚动至目标行再重绘
      if (scrollActiveIntoView && !activeTd && this.sheet) {
        const rh = this.sheet.rowHeights || {};
        let estTop = 0;
        for (let rr = 0; rr < this.sel.r1; rr++) estTop += Number(rh[String(rr)] || 26);
        vp.scrollTop = Math.max(0, estTop - Math.floor((vp.clientHeight || 360) * 0.35));
      }
      this.renderGrid();
      return;
    }

    if (scrollActiveIntoView && activeTd && typeof activeTd.scrollIntoView === "function") {
      activeTd.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  syncSelectionUI() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const addrStr = r1 === r2 && c1 === c2 ? toA1(r1, c1) : `${toA1(r1, c1)}:${toA1(r2, c2)}`;
    const addrEl = document.getElementById("rptCellAddr");
    if (addrEl) {
      if (addrEl.tagName === "INPUT") {
        if (document.activeElement !== addrEl) addrEl.value = addrStr;
      } else {
        addrEl.textContent = addrStr;
      }
    }
    const nrList = document.getElementById("rptNamedRangeList");
    if (nrList) {
      const nrs = { ...(this.report?.config?.namedRanges || {}), ...(this.sheet?.namedRanges || {}) };
      const nrSig = Object.keys(nrs).join("|");
      if (nrList.dataset.sig !== nrSig) {
        nrList.dataset.sig = nrSig;
        nrList.innerHTML = Object.entries(nrs)
          .map(([k, v]) => `<option value="${k}">${k} (${v})</option>`)
          .join("");
      }
    }
    const cell = this.getCell(this.sel.r1, this.sel.c1);
    const st = cell.style || {};
    const fInp = document.getElementById("rptFormulaInput");
    if (fInp) fInp.value = cell.value ?? "";
    const szSel = document.getElementById("selFontSize");
    if (szSel) szSel.value = String(st.fontSize || 12);
    const aSel = document.getElementById("selAlign");
    if (aSel) aSel.value = st.align || "left";
    const fSel = document.getElementById("selRptFont");
    if (fSel) fSel.value = st.fontFamily || "";
    const vSel = document.getElementById("selVAlign");
    if (vSel) vSel.value = st.valign || "middle";
    const nfSel = document.getElementById("selRptNumFmt");
    if (nfSel) nfSel.value = st.format && st.format !== "general" ? st.format : "";
    const rotSel = document.getElementById("selRptRotate");
    if (rotSel) rotSel.value = st.textRotate ? String(st.textRotate) : "";

    document.getElementById("btnBold")?.classList.toggle("btn-active", Boolean(st.bold));
    document.getElementById("btnItalic")?.classList.toggle("btn-active", Boolean(st.italic));
    document.getElementById("btnUnderline")?.classList.toggle("btn-active", Boolean(st.underline));
    document.getElementById("btnStrike")?.classList.toggle("btn-active", Boolean(st.strike));
    document.getElementById("btnWrap")?.classList.toggle("btn-active", Boolean(st.wrap));
    document.querySelectorAll("#rptFormatBar [data-rrib-align]").forEach((b) => {
      b.classList.toggle("btn-active", (st.align || "left") === b.dataset.rribAlign);
    });
    document.querySelectorAll("#rptFormatBar [data-rrib-valign]").forEach((b) => {
      b.classList.toggle("btn-active", (st.valign || "middle") === b.dataset.rribValign);
    });
    document.querySelectorAll("#rptFormatBar [data-rrib-expand]").forEach((b) => {
      const exp = cell.expand || "none";
      b.classList.toggle("btn-active", exp === b.dataset.rribExpand);
    });
    const frz = this.sheet.freeze || { row: 0, col: 0 };
    document.getElementById("btnRptFreeze")?.classList.toggle("btn-active", Boolean(frz.row > 0 || frz.col > 0));
    const tCol = document.getElementById("inpTextColor");
    if (tCol && st.color && st.color.startsWith("#")) tCol.value = st.color;
    const bCol = document.getElementById("inpBgColor");
    if (bCol && st.bg && st.bg.startsWith("#")) bCol.value = st.bg;

    // 同步「页面」与「数据」Ribbon 状态（与后端 export_service / 右侧属性面板字段严格一致）
    const pc = (this.report && this.report.config && this.report.config.printConfig) || {};
    const pPaper = document.getElementById("ribRptPaper");
    if (pPaper) pPaper.value = pc.paper || "A4";
    const pOrient = document.getElementById("ribRptOrientLbl");
    if (pOrient) pOrient.textContent = pc.orientation === "portrait" ? "纵向" : "横向";
    const pFit = document.getElementById("ribRptFit");
    if (pFit) pFit.value = pc.fitToWidth ? "fit_width" : "none";
    const pHdr = document.getElementById("ribRptHeader");
    if (pHdr && document.activeElement !== pHdr) pHdr.value = pc.headerText || "";
    const pFtr = document.getElementById("ribRptFooter");
    if (pFtr && document.activeElement !== pFtr) pFtr.value = pc.footerText || "";
    const pWm = document.getElementById("ribRptWatermark");
    if (pWm && document.activeElement !== pWm) pWm.value = pc.watermarkText || "";
    const pMar = document.getElementById("ribRptMargin");
    if (pMar && document.activeElement !== pMar) pMar.value = String(pc.marginMm ?? 12);
    const wbChk = document.getElementById("ribRptWriteback");
    if (wbChk) wbChk.checked = Boolean(this.sheet.writeback && this.sheet.writeback.enabled);
    const hzChk = document.getElementById("ribRptHideZero");
    if (hzChk) hzChk.checked = Boolean(st.hideZero);
    const pgChk = document.getElementById("ribRptPrintGridlines");
    if (pgChk) pgChk.checked = Boolean(pc.printGridlines);
    const phChk = document.getElementById("ribRptPrintHeadings");
    if (phChk) phChk.checked = Boolean(pc.printHeadings);
    const pbChk = document.getElementById("ribRptShowPageBreak");
    if (pbChk) pbChk.checked = pc.showPageBreak !== false;
    document.getElementById("btnRptSpotlight")?.classList.toggle("active", Boolean(this.spotlightMode));
    document.getElementById("btnRptEyeCare")?.classList.toggle("active", Boolean(this.eyeCareMode));
    document.getElementById("btnRptPageBreakView")?.classList.toggle("active", Boolean(this.pageBreakPreviewMode));
    document.getElementById("btnRptShowFormulas")?.classList.toggle("active", Boolean(this.showFormulasMode));
    document.getElementById("btnRptProtectSheet")?.classList.toggle("active", Boolean(this.sheet.protected));
    const hasAf = Boolean(this.sheet.autoFilter);
    document.getElementById("btnRptAutoFilterHome")?.classList.toggle("btn-active", hasAf);
    document.getElementById("btnRptAutoFilterData")?.classList.toggle("active", hasAf);
    this._updateSelectionStatsBar();
    this._syncQuickAnalysisHandle();
    if (!this._formulaEditing && !this._inlineEditorEl) {
      const curRaw = r1 === r2 && c1 === c2 ? String(this.getCell(r1, c1)?.value ?? "") : "";
      if (curRaw.startsWith("=") && !/^=(?:PY|PYTHON)\b/i.test(curRaw)) {
        this._applyFormulaRefHighlights(curRaw, { previewOnly: true });
      } else {
        this._clearFormulaRefHighlights();
      }
    }
  }

  /** 借鉴 Excel Quick Analysis：多格非空选区右下角浮现极简 ⚡ 快速分析浮标（单格或编辑态自动隐藏） */
  _syncQuickAnalysisHandle() {
    document.getElementById("rptQuickAnalysisBtn")?.remove();
    const vp = document.getElementById("rptGridViewport");
    if (!vp || !this.sheet || this.dragging || this.headerDragMode || this._allSheetSelected || this._inlineEditorEl) return;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) return;
    let nonEmpty = 0;
    const cells = this.sheet.cells || {};
    for (let r = r1; r <= r2 && nonEmpty < 2; r++) {
      for (let c = c1; c <= c2 && nonEmpty < 2; c++) {
        const v = cells[`${r},${c}`]?.value;
        if (v !== undefined && v !== null && String(v).trim() !== "") nonEmpty++;
      }
    }
    if (nonEmpty < 2) return;
    const fh = vp.querySelector("[data-fill-handle]");
    const brTd = fh?.parentElement;
    if (!brTd) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "rptQuickAnalysisBtn";
    btn.className = "rpt-qa-trigger";
    btn.title = "快速分析（格式 / 汇总 / 图表）";
    btn.textContent = "⚡";
    btn.addEventListener("mousedown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      this._openQuickAnalysisPopover(btn);
    });
    brTd.appendChild(btn);
  }

  /** 选区快速分析：一键在底行或右列插入 SUM / AVERAGE / COUNT 汇总公式 */
  _applyQuickSummary(mode = "sum_bottom") {
    if (!this.sheet) return false;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const isRowRight = mode === "sum_right";
    const fnMap = { sum_bottom: "SUM", avg_bottom: "AVERAGE", count_bottom: "COUNT", sum_right: "SUM" };
    const lblMap = { sum_bottom: "合计", avg_bottom: "均值", count_bottom: "计数", sum_right: "行合计" };
    const fn = fnMap[mode] || "SUM";
    this.snapshot(`快速汇总 (${lblMap[mode] || fn})`);

    let written = 0;
    const isNumericLike = (v) => {
      if (v === undefined || v === null || v === "") return false;
      const s = String(v).trim();
      if (s.startsWith("#{")) return true;
      const n = Number(s.replace(/[,¥$￥%\s]/g, ""));
      return s !== "" && !Number.isNaN(n);
    };
    const sumStyle = { bold: true, bg: "#EFF6FF", borderTop: "thin" };

    if (isRowRight) {
      const dstCol = c2 + 1;
      if (dstCol >= (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
      for (let r = r1; r <= r2; r++) {
        let hasNum = false;
        for (let c = c1; c <= c2; c++) {
          if (isNumericLike(cells[`${r},${c}`]?.value)) { hasNum = true; break; }
        }
        if (!hasNum && r === r1) {
          cells[`${r},${dstCol}`] = { value: "行合计", style: { bold: true, align: "center", bg: "#EFF6FF" } };
          continue;
        }
        const a1 = `${colToLetters(c1)}${r + 1}:${colToLetters(c2)}${r + 1}`;
        cells[`${r},${dstCol}`] = { value: `=${fn}(${a1})`, style: { ...sumStyle, align: "right" } };
        written++;
      }
      this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    } else {
      const dstRow = r2 + 1;
      if (dstRow >= (this.sheet.rows || 14)) this.sheet.rows = dstRow + 1;
      for (let c = c1; c <= c2; c++) {
        let numStart = r1;
        // 若首行为文本表头、次行为数值，自动跳过首行表头
        if (r2 > r1 && !isNumericLike(cells[`${r1},${c}`]?.value) && isNumericLike(cells[`${r1 + 1},${c}`]?.value)) {
          numStart = r1 + 1;
        }
        let hasNum = false;
        for (let r = numStart; r <= r2; r++) {
          if (isNumericLike(cells[`${r},${c}`]?.value)) { hasNum = true; break; }
        }
        if (!hasNum) {
          if (c === c1 && !cells[`${dstRow},${c}`]?.value) {
            cells[`${dstRow},${c}`] = { value: lblMap[mode] || "合计", style: { ...sumStyle, align: "center" } };
          }
          continue;
        }
        const colL = colToLetters(c);
        const a1 = `${colL}${numStart + 1}:${colL}${r2 + 1}`;
        cells[`${dstRow},${c}`] = { value: `=${fn}(${a1})`, style: { ...sumStyle, align: "right" } };
        written++;
      }
      this.sel = { r1: dstRow, c1, r2: dstRow, c2 };
    }
    this.renderAll();
    showToast(written ? `已生成 ${written} 处 ${fn} 汇总公式` : "选区未检测到数值列，已仅写入汇总标题", written ? "ok" : "info");
    return written > 0;
  }

  /** 选区快速分析：高亮选区内高于均值的数值格 */
  _applyQuickAboveAvg() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const nums = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const v = cells[`${r},${c}`]?.value;
        const n = Number(String(v ?? "").replace(/[,¥$￥%\s]/g, ""));
        if (v !== undefined && v !== null && String(v).trim() !== "" && !Number.isNaN(n)) nums.push(n);
      }
    }
    if (!nums.length) { showToast("选区内暂无数值单元格", "info"); return; }
    const avg = Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4));
    this.snapshot("快速条件格式 · 高于均值");
    this.sheet.conditionalFormats = this.sheet.conditionalFormats || [];
    this.sheet.conditionalFormats.push({
      id: `cf_${Date.now().toString(36)}`,
      range: `${colToLetters(c1)}${r1 + 1}:${colToLetters(c2)}${r2 + 1}`,
      op: "gt",
      val: avg,
      bg: "#DCFCE7",
      color: "#15803D",
      bold: true,
    });
    this.renderAll();
    showToast(`已高亮选区高于均值 (${avg}) 的单元格`, "ok");
  }

  /** 选区快速分析：一键按选区数据生成悬浮图表（bar / line / pie） */
  _insertQuickChartFromSelection(chartType = "bar") {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const parsedRows = [];
    const startR = r2 > r1 && Number.isNaN(Number(String(cells[`${r1},${c2}`]?.value ?? "").replace(/[,¥$￥%\s]/g, ""))) ? r1 + 1 : r1;
    const valCol = c2 > c1 ? c2 : c1;
    for (let r = startR; r <= r2; r++) {
      const label = c2 > c1 ? String(cells[`${r},${c1}`]?.value ?? `行${r + 1}`) : `${colToLetters(c1)}${r + 1}`;
      const rawV = cells[`${r},${valCol}`]?.value;
      const numV = Number(String(rawV ?? "").replace(/[,¥$￥%\s]/g, ""));
      parsedRows.push({ name: label, value: Number.isFinite(numV) ? numV : 0 });
    }
    // 尝试探测选区是否引用了数据集字段
    let dsCode = "";
    for (let r = r1; r <= r2 && !dsCode; r++) {
      for (let c = c1; c <= c2 && !dsCode; c++) {
        const m = String(cells[`${r},${c}`]?.value || "").match(/#\{([a-zA-Z0-9_]+)\./);
        if (m) dsCode = m[1];
      }
    }
    const typeName = { bar: "柱状图", line: "折线图", pie: "饼图" }[chartType] || "图表";
    this.snapshot(`快速插入${typeName}`);
    this.sheet.charts = this.sheet.charts || [];
    const newCh = {
      id: `qa_${Date.now().toString(36)}`,
      type: chartType,
      title: `选区${typeName} (${colToLetters(c1)}${r1 + 1}:${colToLetters(c2)}${r2 + 1})`,
      layoutMode: "float_front",
      x: 120 + (this.sheet.charts.length % 4) * 28,
      y: 68 + (this.sheet.charts.length % 4) * 24,
      w: 380,
      height: 230,
      datasetCode: dsCode,
      xField: "name",
      yField: "value",
      staticRows: parsedRows,
      style: {},
    };
    this.sheet.charts.push(newCh);
    this._pendingSelectWidgetId = newCh.id;
    this.renderAll();
    showToast(`已根据选区生成悬浮${typeName}`, "ok");
  }

  /** 展开 Excel 风格 3 页签快速分析浮窗（格式 / 汇总 / 图表） */
  _openQuickAnalysisPopover(anchorEl) {
    document.getElementById("rptQuickAnalysisPop")?.remove();
    const pop = document.createElement("div");
    pop.id = "rptQuickAnalysisPop";
    pop.className = "rpt-qa-pop";
    pop.innerHTML = `
      <div class="rpt-qa-tabs">
        <button type="button" class="rpt-qa-tab active" data-qatab="fmt">格式</button>
        <button type="button" class="rpt-qa-tab" data-qatab="sum">汇总</button>
        <button type="button" class="rpt-qa-tab" data-qatab="chart">图表</button>
      </div>
      <div class="rpt-qa-pane" data-qapane="fmt">
        <button type="button" class="rpt-qa-item" data-qaact="databar">▮ 数据条</button>
        <button type="button" class="rpt-qa-item" data-qaact="colorscale">▤ 三色阶</button>
        <button type="button" class="rpt-qa-item" data-qaact="iconset">▲ 箭头图标</button>
        <button type="button" class="rpt-qa-item" data-qaact="above_avg">★ 高于均值</button>
        <button type="button" class="rpt-qa-item" data-qaact="clear_fmt">✕ 清除格式</button>
      </div>
      <div class="rpt-qa-pane" data-qapane="sum" style="display:none;">
        <button type="button" class="rpt-qa-item" data-qaact="sum_bottom">Σ 底行求和</button>
        <button type="button" class="rpt-qa-item" data-qaact="avg_bottom">x̄ 底行均值</button>
        <button type="button" class="rpt-qa-item" data-qaact="count_bottom"># 底行计数</button>
        <button type="button" class="rpt-qa-item" data-qaact="sum_right">→ 右列行合计</button>
      </div>
      <div class="rpt-qa-pane" data-qapane="chart" style="display:none;">
        <button type="button" class="rpt-qa-item" data-qaact="chart_bar">📊 柱状图</button>
        <button type="button" class="rpt-qa-item" data-qaact="chart_line">📈 折线图</button>
        <button type="button" class="rpt-qa-item" data-qaact="chart_pie">🥧 饼图</button>
      </div>
    `;
    document.body.appendChild(pop);
    const rect = anchorEl.getBoundingClientRect();
    const popW = 290;
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left - 24));
    const top = Math.min(window.innerHeight - 130, rect.bottom + 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    pop.querySelectorAll(".rpt-qa-tab").forEach((tb) => {
      tb.addEventListener("click", (e) => {
        e.stopPropagation();
        const k = tb.dataset.qatab;
        pop.querySelectorAll(".rpt-qa-tab").forEach((x) => x.classList.toggle("active", x === tb));
        pop.querySelectorAll(".rpt-qa-pane").forEach((p) => { p.style.display = p.dataset.qapane === k ? "" : "none"; });
      });
    });
    pop.querySelectorAll("[data-qaact]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const act = btn.dataset.qaact;
        cleanup();
        if (act === "databar") { this.applyStyle({ dataBar: true }); showToast("已添加数据条", "ok"); }
        else if (act === "colorscale") { this.applyStyle({ colorScale: true }); showToast("已添加三色阶", "ok"); }
        else if (act === "iconset") { this.applyStyle({ iconSet: "arrows" }); showToast("已添加箭头图标集", "ok"); }
        else if (act === "above_avg") this._applyQuickAboveAvg();
        else if (act === "clear_fmt") { this.applyStyle({ dataBar: false, colorScale: false, iconSet: false }); showToast("已清除选区条件可视化", "info"); }
        else if (["sum_bottom", "avg_bottom", "count_bottom", "sum_right"].includes(act)) this._applyQuickSummary(act);
        else if (act === "chart_bar") this._insertQuickChartFromSelection("bar");
        else if (act === "chart_line") this._insertQuickChartFromSelection("line");
        else if (act === "chart_pie") this._insertQuickChartFromSelection("pie");
      });
    });

    const onDown = (ev) => {
      if (!pop.contains(ev.target) && ev.target !== anchorEl) cleanup();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); cleanup(); }
    };
    function cleanup() {
      pop.remove();
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    }
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
  }

  /** 底栏选区实时聚合统计与冻结/筛选/公式/保护状态快捷徽标 */
  _updateSelectionStatsBar() {
    if (this.dragging || this.headerDragMode) {
      clearTimeout(this._selStatsTimer);
      this._selStatsTimer = setTimeout(() => this._updateSelectionStatsBarNow(), 60);
      return;
    }
    this._updateSelectionStatsBarNow();
  }

  _updateSelectionStatsBarNow() {
    const el = document.getElementById("rptSelStats");
    if (!el || !this.sheet) return;
    const ranges = [this.normSel, ...(this.extraSelections || []).map((s) => ({
      r1: Math.min(s.r1, s.r2), c1: Math.min(s.c1, s.c2), r2: Math.max(s.r1, s.r2), c2: Math.max(s.c1, s.c2),
    }))];
    const seenKeys = new Set();
    let nonEmpty = 0;
    let numCnt = 0;
    let sum = 0;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const rg of ranges) {
      for (let r = rg.r1; r <= rg.r2; r++) {
        for (let c = rg.c1; c <= rg.c2; c++) {
          const ck = `${r},${c}`;
          if (seenKeys.has(ck)) continue;
          seenKeys.add(ck);
          let raw = (this.sheet.cells || {})[ck]?.value;
          if (raw === undefined || raw === null || String(raw).trim() === "") continue;
          nonEmpty++;
          if (typeof raw === "string" && raw.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(raw)) {
            try {
              const ev = this._evalDesignStaticFormula(raw);
              if (ev !== null && ev !== undefined && ev !== "") raw = ev;
            } catch { /* ignore */ }
          }
          const s = String(raw).replace(/[,¥$￥%\s]/g, "");
          if (s !== "" && !Number.isNaN(Number(s)) && !String(raw).startsWith("=") && !String(raw).startsWith("#{")) {
            const nv = Number(s);
            numCnt++;
            sum += nv;
            if (nv < minV) minV = nv;
            if (nv > maxV) maxV = nv;
          }
        }
      }
    }
    const parts = [];
    if (this.sheet.protected) {
      parts.push(`<button type="button" class="rpt-status-chip is-protect" data-rpt-chip="unprotect" title="点击解除工作表保护">已保护 🔒 ✕</button>`);
    }
    if (this.showFormulasMode) {
      parts.push(`<button type="button" class="rpt-status-chip is-formula" data-rpt-chip="hideformulas" title="点击退出显示公式模式">显示公式 ✕</button>`);
    }
    const frz = this.sheet.freeze || { row: 0, col: 0 };
    if (frz.row > 0 || frz.col > 0) {
      const fLabel = frz.row > 0 && frz.col > 0
        ? `${frz.row}行×${frz.col}列`
        : frz.row > 0
        ? `${frz.row}行`
        : `${frz.col}列`;
      parts.push(`<button type="button" class="rpt-status-chip" data-rpt-chip="unfreeze" title="点击取消冻结">冻结 ${fLabel} ✕</button>`);
    }
    if (this.sheet.autoFilter) {
      parts.push(`<button type="button" class="rpt-status-chip is-filter" data-rpt-chip="clearfilter" title="点击清除筛选">筛选中 ✕</button>`);
    }
    if (nonEmpty > 1 || numCnt > 0) {
      const fmt = (n) => Number(n.toFixed(2)).toLocaleString();
      const rawFmt = (n) => String(Number(n.toFixed(4)));
      parts.push(`<span class="rpt-stat-copy" data-rpt-copy="${nonEmpty}" title="点击复制计数">计数 <b>${nonEmpty}</b></span>`);
      if (numCnt > 0) {
        parts.push(`<span class="rpt-stat-copy" data-rpt-copy="${rawFmt(sum / numCnt)}" title="点击复制均值">均值 <b>${fmt(sum / numCnt)}</b></span>`);
        if (numCnt > 1) {
          parts.push(`<span class="rpt-stat-copy" data-rpt-copy="${rawFmt(minV)}" title="点击复制最小值">最小 <b>${fmt(minV)}</b></span>`);
          parts.push(`<span class="rpt-stat-copy" data-rpt-copy="${rawFmt(maxV)}" title="点击复制最大值">最大 <b>${fmt(maxV)}</b></span>`);
        }
        parts.push(`<span class="rpt-stat-copy" data-rpt-copy="${rawFmt(sum)}" title="点击复制求和">求和 <b>${fmt(sum)}</b></span>`);
      }
    }
    const zPct = Math.round((this.zoom || 1) * 100);
    parts.push(`<span class="rpt-zoom-mini"><button type="button" data-rpt-zoom="-0.1" title="缩小">−</button><button type="button" data-rpt-zoom="reset" title="重置 100%">${zPct}%</button><button type="button" data-rpt-zoom="0.1" title="放大">+</button></span>`);
    el.innerHTML = parts.join("");
    if (!el.dataset.chipBound) {
      el.dataset.chipBound = "1";
      el.addEventListener("click", (e) => {
        const copyEl = e.target.closest("[data-rpt-copy]");
        if (copyEl) {
          const val = copyEl.dataset.rptCopy || "";
          safeCopyText(val).catch(() => {});
          showToast(`已复制 ${val}`, "ok");
          return;
        }
        const zBtn = e.target.closest("[data-rpt-zoom]");
        if (zBtn) {
          const zv = zBtn.dataset.rptZoom;
          this.zoom = zv === "reset" ? 1 : Math.round(Math.max(0.6, Math.min(1.6, (this.zoom || 1) + Number(zv))) * 10) / 10;
          const selZ = document.getElementById("selRptZoom");
          if (selZ) selZ.value = String(this.zoom);
          this.renderGrid();
          this._updateSelectionStatsBar();
          return;
        }
        const chip = e.target.closest("[data-rpt-chip]");
        if (!chip || !this.sheet) return;
        const act = chip.dataset.rptChip;
        if (act === "unfreeze") {
          this.snapshot();
          this.sheet.freeze = { row: 0, col: 0 };
          this.renderGrid();
          this.syncSelectionUI();
          showToast("已取消冻结窗格", "info");
        } else if (act === "clearfilter") {
          this.snapshot();
          this.sheet.autoFilter = null;
          this.renderGrid();
          this.syncSelectionUI();
          showToast("已清除自动筛选", "info");
        } else if (act === "unprotect") {
          this.snapshot();
          this.sheet.protected = false;
          this.renderGrid();
          this.syncSelectionUI();
          showToast("已解除工作表保护", "info");
        } else if (act === "hideformulas") {
          this.showFormulasMode = false;
          this.renderGrid();
          this.syncSelectionUI();
          showToast("已恢复公式结果视图", "info");
        }
      });
    }
  }

  /** 增减小数位数（number0 ↔ number1 ↔ number2 ↔ number3 ↔ number4） */
  _stepDecimalPlaces(delta) {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const cur = (this.getCell(r1, c1).style || {}).format || "";
    const ladder = ["number0", "number1", "number2", "number3", "number4"];
    let idx = cur === "int" ? 0 : ladder.indexOf(cur);
    if (idx < 0) idx = delta > 0 ? 1 : 0;
    else idx = Math.max(0, Math.min(ladder.length - 1, idx + delta));
    this.applyStyle({ format: ladder[idx] });
  }

  /** 绑定报表 WPS 表格风格 Ribbon 选项卡、弹出浮窗、名称框回车定位与快捷命令 */
  _bindReportRibbonEvents() {
    const $ = (id) => document.getElementById(id);

    // 1. 选项卡切换 + WPS 同款 Ribbon 折叠/展开（按钮或双击页签，写入 localStorage）
    const RPT_RIB_KEY = "report_rpt_rib_collapsed";
    const setRptRibCollapsed = (collapsed) => {
      $("rptFormatBar")?.classList.toggle("is-collapsed", Boolean(collapsed));
      localStorage.setItem(RPT_RIB_KEY, collapsed ? "1" : "0");
    };
    setRptRibCollapsed(localStorage.getItem(RPT_RIB_KEY) === "1");
    $("btnRptRibCollapse")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const isCol = $("rptFormatBar")?.classList.contains("is-collapsed");
      setRptRibCollapsed(!isCol);
    });
    $("rptRibbonTabs")?.addEventListener("dblclick", (e) => {
      if (!e.target.closest("[data-rrib-tab]")) return;
      const isCol = $("rptFormatBar")?.classList.contains("is-collapsed");
      setRptRibCollapsed(!isCol);
    });
    $("rptRibbonTabs")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rrib-tab]");
      if (!btn) return;
      this._closeRptRibbonPopover();
      const tab = btn.dataset.rribTab;
      if ($("rptFormatBar")?.classList.contains("is-collapsed")) {
        setRptRibCollapsed(false);
      }
      document.querySelectorAll("#rptRibbonTabs [data-rrib-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll("#rptFormatBar [data-rrib-pane]").forEach((p) => p.classList.toggle("active", p.dataset.rribPane === tab));
    });

    // 2. 名称框输入单元格地址（如 D5、B2:E6 或工作簿/工作表命名区域名）按回车或下拉选中直接跳转
    const addrEl = $("rptCellAddr");
    const handleAddrJump = (allowDefine = true) => {
      if (!this.sheet) return;
      const inputRaw = (addrEl.value || "").trim();
      if (!inputRaw) return;
      const named = { ...(this.report?.config?.namedRanges || {}), ...(this.sheet?.namedRanges || {}) };
      let targetExpr = named[inputRaw] || inputRaw;
      if (targetExpr.includes("!")) {
        const bang = targetExpr.lastIndexOf("!");
        const shName = targetExpr.slice(0, bang).replace(/^'|'$/g, "").replace(/''/g, "'").trim();
        const sIdx = (this.report?.config?.sheets || []).findIndex((s) => s.name === shName);
        if (sIdx >= 0) this.activeSheetIdx = sIdx;
        targetExpr = targetExpr.slice(bang + 1);
      }
      const raw = targetExpr.replace(/\$/g, "").toUpperCase();
      const parseA1 = (tok) => {
        const m = tok.match(/^([A-Z]+)(\d+)$/);
        if (!m) return null;
        let col = 0;
        for (let i = 0; i < m[1].length; i++) col = col * 26 + (m[1].charCodeAt(i) - 64);
        return { r: Math.max(0, Number(m[2]) - 1), c: Math.max(0, col - 1) };
      };
      const parts = raw.split(":");
      const p1 = parseA1(parts[0]);
      const p2 = parts[1] ? parseA1(parts[1]) : p1;
      if (!p1 || !p2) {
        // 若输入合法自定义名称（如 季度总额 / SalesTotal），按 Excel 习惯直接将当前选区注册为工作簿命名区域
        if (allowDefine && /^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]{0,31}$/.test(inputRaw) && !named[inputRaw]) {
          this.snapshot();
          this.report.config.namedRanges = this.report.config.namedRanges || {};
          const ns = this.normSel;
          const rawSh = String(this.sheet.name || "Sheet1");
          const safeSh = /[\s!'!+\-*/()\[\]]/.test(rawSh) ? `'${rawSh.replace(/'/g, "''")}'` : rawSh;
          const refStr = ns.r1 === ns.r2 && ns.c1 === ns.c2
            ? `${safeSh}!${toA1(ns.r1, ns.c1)}`
            : `${safeSh}!${toA1(ns.r1, ns.c1)}:${toA1(ns.r2, ns.c2)}`;
          this.report.config.namedRanges[inputRaw] = refStr;
          this._addrJumpSuppressChange = true;
          setTimeout(() => { this._addrJumpSuppressChange = false; }, 0);
          addrEl.blur();
          this.syncSelectionUI();
          showToast(`已定义命名区域「${inputRaw}」→ ${refStr}`, "ok");
          return;
        }
        this.syncSelectionUI();
        return;
      }
      const maxR = (this.sheet.rows || 14) - 1;
      const maxC = (this.sheet.cols || 10) - 1;
      this.sel = {
        r1: Math.min(maxR, p1.r),
        c1: Math.min(maxC, p1.c),
        r2: Math.min(maxR, p2.r),
        c2: Math.min(maxC, p2.c),
      };
      this._addrJumpSuppressChange = true;
      setTimeout(() => { this._addrJumpSuppressChange = false; }, 0);
      addrEl.blur();
      this.renderAll();
      const vp = document.getElementById("rptGridViewport");
      if (vp) {
        if (!vp.hasAttribute("tabindex")) vp.setAttribute("tabindex", "-1");
        vp.focus({ preventScroll: true });
      }
    };
    addrEl?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      handleAddrJump(true);
    });
    addrEl?.addEventListener("change", () => {
      if (this._addrJumpSuppressChange) {
        this._addrJumpSuppressChange = false;
        return;
      }
      handleAddrJump(false);
    });

    // 3. fx / PY 按钮点击弹出常用函数速选浮窗或 Python 语句公式编辑器
    $("btnRptFx")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._openRptRibbonPopover("autosum", e.currentTarget);
    });
    $("btnRptPyFx")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openPythonFormulaModal();
    });

    // 4. Ribbon 功能带统一点击委托
    $("rptFormatBar")?.addEventListener("click", (e) => {
      if (e.target.closest("#rptRibPopover")) return;
      const popBtn = e.target.closest("[data-rrib-pop]");
      if (popBtn) {
        e.stopPropagation();
        this._openRptRibbonPopover(popBtn.dataset.rribPop, popBtn);
        return;
      }
      this._closeRptRibbonPopover();

      const alignBtn = e.target.closest("[data-rrib-align]");
      if (alignBtn) { this.applyStyle({ align: alignBtn.dataset.rribAlign }); return; }
      const valignBtn = e.target.closest("[data-rrib-valign]");
      if (valignBtn) { this.applyStyle({ valign: valignBtn.dataset.rribValign }); return; }
      const nfBtn = e.target.closest("[data-rrib-numfmt]");
      if (nfBtn) { this.applyStyle({ format: nfBtn.dataset.rribNumfmt }); return; }
      const fnBtn = e.target.closest("[data-rrib-fn]");
      if (fnBtn) { this.insertQuickFormula(fnBtn.dataset.rribFn); return; }
      const addwBtn = e.target.closest("[data-rrib-addw]");
      if (addwBtn) { this.addEmbeddedChart(addwBtn.dataset.rribAddw); return; }
      const expBtn = e.target.closest("[data-rrib-expand]");
      if (expBtn && this.sheet) {
        this.snapshot();
        const { r1, c1, r2, c2 } = this.normSel;
        const exp = expBtn.dataset.rribExpand;
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const k = `${r},${c}`;
            const cell = this.sheet.cells[k] || { value: "", style: {} };
            if (exp === "none") delete cell.expand;
            else cell.expand = exp;
            this.sheet.cells[k] = cell;
          }
        }
        this.renderGrid();
        this.syncSelectionUI();
        this.renderInspector();
        return;
      }
      const zoomBtn = e.target.closest("[data-rrib-zoom]");
      if (zoomBtn) {
        this.zoom = Number(zoomBtn.dataset.rribZoom) || 1;
        const zs = $("selRptZoom");
        if (zs) zs.value = String(this.zoom);
        this.renderGrid();
        return;
      }
      const cmdBtn = e.target.closest("[data-rrib-cmd]");
      if (cmdBtn && this.sheet) {
        const cmd = cmdBtn.dataset.rribCmd;
        const { r1, c1 } = this.normSel;
        if (cmd === "copy") this.copySelection(false);
        else if (cmd === "cut") this.copySelection(true);
        else if (cmd === "paste") this.pasteSelection("all");
        else if (cmd === "fontUp") {
          const cur = Number((this.getCell(r1, c1).style || {}).fontSize || 12);
          this.applyStyle({ fontSize: Math.min(28, cur + 1) });
        } else if (cmd === "fontDown") {
          const cur = Number((this.getCell(r1, c1).style || {}).fontSize || 12);
          this.applyStyle({ fontSize: Math.max(9, cur - 1) });
        } else if (cmd === "clearStyle") this.clearSelection("style");
        else if (cmd === "indentInc") {
          const cur = Number((this.getCell(r1, c1).style || {}).indent || 0);
          this.applyStyle({ indent: Math.min(6, cur + 1) });
        } else if (cmd === "indentDec") {
          const cur = Number((this.getCell(r1, c1).style || {}).indent || 0);
          this.applyStyle({ indent: Math.max(0, cur - 1) });
        } else if (cmd === "setPrintArea") {
          this.snapshot();
          const { r1: pr1, c1: pc1, r2: pr2, c2: pc2 } = this.normSel;
          const rng = `${toA1(pr1, pc1)}:${toA1(pr2, pc2)}`;
          if (this.sheet.printArea === rng) {
            this.sheet.printArea = "";
            showToast("已清除打印区域", "info");
          } else {
            this.sheet.printArea = rng;
            showToast(`已设置打印区域：${rng}`, "ok");
          }
        } else if (cmd === "setValidation") {
          this._editCellValidation(r1, c1);
        } else if (cmd === "editComment") {
          this._editCellComment(r1, c1);
        } else if (cmd === "dedup") {
          this._deduplicateSelection();
        } else if (cmd === "textToCols") {
          this._textToColumnsSelection();
        } else if (cmd === "namedRanges") {
          this._openNamedRangesModal();
        } else if (cmd === "toggleDiagonal") this.toggleStyle("diagonal");
        else if (cmd === "openFind") {
          const bar = $("rptFindBar");
          bar?.classList.add("open");
          $("rptFindInput")?.focus();
        } else if (cmd === "insBarcode") {
          this.snapshot();
          this.setCellValue(r1, c1, "#{barcode('TH-2026-001')}");
          this.renderAll();
        } else if (cmd === "insQrcode") {
          this.snapshot();
          this.setCellValue(r1, c1, "#{qrcode('https://report.local/doc')}");
          this.renderAll();
        } else if (cmd === "togglePageBreak") {
          this.snapshot();
          this.sheet.pageBreakRows = this.sheet.pageBreakRows || [];
          const pos = this.sheet.pageBreakRows.indexOf(r1);
          if (pos >= 0) this.sheet.pageBreakRows.splice(pos, 1);
          else this.sheet.pageBreakRows.push(r1);
          this.renderGrid();
          this.renderInspector();
          showToast(pos >= 0 ? `已取消第 ${r1 + 1} 行分页符` : `已在第 ${r1 + 1} 行后添加分页符`, "info");
        } else if (cmd === "setRepeatHeader") {
          this.snapshot();
          const targetRows = r1 + 1;
          const cur = Number(this.sheet.repeatHeaderRows || 0);
          if (cur === targetRows) {
            this.sheet.repeatHeaderRows = 0;
            showToast("已取消重复表头行", "info");
          } else {
            this.sheet.repeatHeaderRows = targetRows;
            showToast(`已设置前 ${targetRows} 行为打印重复表头`, "ok");
          }
          this.renderInspector();
        } else if (cmd === "addSubtotal") {
          this.snapshot();
          this.sheet.groupSubtotal = this.sheet.groupSubtotal || { enabled: false, label: "小计", labelCol: 0, aggregations: {} };
          this.sheet.groupSubtotal.enabled = true;
          this.renderInspector();
          showToast("已启用分组小计，可在右侧调整汇总列", "ok");
        } else if (cmd === "addLoopBlock") {
          this.snapshot();
          this.sheet.loopBlocks = this.sheet.loopBlocks || [];
          const dsCode = (this.ctx.getDatasets?.() || [])[0]?.code || "region_summary";
          this.sheet.loopBlocks.push({ datasetCode: dsCode, startRow: r1, endRow: Math.max(r1, this.normSel.r2) });
          this.renderInspector();
          showToast("已添加主子表循环块", "ok");
        } else if (cmd === "toggleRptOrient") {
          this.snapshot();
          this.report.config.printConfig = this.report.config.printConfig || {};
          this.report.config.printConfig.orientation = this.report.config.printConfig.orientation === "portrait" ? "landscape" : "portrait";
          this.renderGrid();
          this.syncSelectionUI();
          this.renderInspector();
        } else if (cmd === "addParam") {
          this.snapshot();
          this.report.config.params = this.report.config.params || [];
          this.report.config.params.push({ name: `p${this.report.config.params.length + 1}`, label: "查询条件", type: "text", default: "" });
          this.renderInspector();
          showToast("已添加查询参数", "ok");
        } else if (cmd === "refreshDs") {
          $("btnRptRefreshDs")?.click();
        } else if (cmd === "refreshWidgets") {
          this._dsDataCache?.clear();
          this.renderGrid();
          this.renderLiveWidgetsPreview();
          showToast("已刷新内嵌控件数据", "ok");
        } else if (cmd === "preview") {
          if (this.report) this.ctx.onPreviewReport(this.report.id, this.report.config);
        } else if (cmd === "openTblBeautify") {
          this._openTableBeautifyModal();
        } else if (cmd === "toggleAutoFilter") {
          this._toggleAutoFilter();
        } else if (cmd === "clearAutoFilter") {
          this._clearAutoFilter();
        } else if (cmd === "openPivotWizard") {
          this._openPivotWizardModal();
        } else if (cmd === "insTextbox") {
          this._insertFloatingTextboxOrStamp();
        } else if (cmd === "insSparkline") {
          this._openSparklineModal();
        } else if (cmd === "insHyperlinkModal") {
          openQuickFormModal({
            title: "插入超链接",
            fields: [
              { name: "url", label: "链接地址", type: "text", mono: true, value: "https://example.com", placeholder: "https://..." },
              { name: "lbl", label: "显示文字", type: "text", value: "查看详情", placeholder: "单元格显示文字" },
            ],
            onConfirm: (vals) => {
              const url = String(vals.url || "").trim();
              if (!url) { showToast("请输入链接地址", "warn"); return false; }
              const lbl = String(vals.lbl || "").trim() || url;
              this.snapshot();
              this.setCellValue(r1, c1, `=HYPERLINK('${url.replace(/'/g, "")}', '${lbl.replace(/'/g, "")}')`);
              this.renderAll();
            },
          });
        } else if (cmd === "insImageModal") {
          this._openReportImageResourceModal("inline");
        } else if (cmd === "setBgImage") {
          const pc = (this.report.config.printConfig = this.report.config.printConfig || {});
          openExternalResourceModal({
            title: "设置表单套打背景底图（本地图转 Base64 保存）",
            allowIframe: false,
            allowLayout: false,
            allowClear: Boolean(pc.bgImageUrl),
            onConfirm: (res) => {
              this.snapshot();
              pc.bgImageUrl = res.url;
              this.renderInspector();
              showToast("已设置套打背景底图 (Base64)", "ok");
            },
            onClear: () => {
              this.snapshot();
              pc.bgImageUrl = "";
              this.renderInspector();
              showToast("已清除套打背景底图", "info");
            },
          });
        } else if (cmd === "openFnWizard") {
          this._openFormulaWizardModal();
        } else if (cmd === "tracePrecedents") {
          this._traceFormulaPrecedents();
        } else if (cmd === "traceDependents") {
          this._traceFormulaDependents();
        } else if (cmd === "clearTraceArrows") {
          this._traceArrows = null;
          this.renderGrid();
        } else if (cmd === "checkFormulaErrors") {
          this._openFormulaErrorCheckModal();
        } else if (cmd === "evalFormula") {
          this._openEvaluateFormulaModal();
        } else if (cmd === "watchWindow") {
          this.toggleWatchWindow();
        } else if (cmd === "goalSeek") {
          this._openGoalSeekModal();
        } else if (cmd === "recalcSheet") {
          this.evalPreviewMode = true;
          const chk = $("chkRptEvalPreview");
          if (chk) chk.checked = true;
          this.renderGrid();
          showToast("已重算当前工作表全部静态公式", "ok");
        } else if (cmd === "openSortModal") {
          this._openMultiSortModal();
        } else if (cmd === "compareData") {
          this._compareSelectedColumns();
        } else if (cmd === "openSubtotalWizard") {
          this._openSubtotalWizardModal();
        } else if (cmd === "groupRows") {
          this._groupSelectedRows();
        } else if (cmd === "ungroupRows") {
          this._ungroupSelectedRows();
        } else if (cmd === "togglePageBreakView") {
          this.pageBreakPreviewMode = !this.pageBreakPreviewMode;
          this.renderGrid();
          this.syncSelectionUI();
        } else if (cmd === "toggleSpotlight") {
          this.spotlightMode = !this.spotlightMode;
          this.renderGrid();
          this.syncSelectionUI();
        } else if (cmd === "toggleEyeCare") {
          this.eyeCareMode = !this.eyeCareMode;
          this.renderGrid();
          this.syncSelectionUI();
        } else if (cmd === "toggleFullscreen") {
          const on = document.body.classList.toggle("rpt-fullscreen-mode");
          $("btnRptFullscreen")?.classList.toggle("active", on);
        } else if (cmd === "toggleShowFormulas") {
          this.showFormulasMode = !this.showFormulasMode;
          this.renderGrid();
          this.syncSelectionUI();
          showToast(this.showFormulasMode ? "已切换「显示公式」视图 (Ctrl+~)" : "已恢复公式结果视图", "info");
        } else if (cmd === "toggleProtectSheet") {
          this.snapshot();
          this.sheet.protected = !this.sheet.protected;
          this.renderGrid();
          this.syncSelectionUI();
          showToast(this.sheet.protected ? "已开启工作表保护（仅未锁定单元格可编辑）" : "已解除工作表保护", "ok");
        } else if (cmd === "splitSheetByCol") {
          this._splitSheetByCol(c1);
        } else if (cmd === "mergeAllSheets") {
          this._mergeAllSheetsIntoOne();
        } else if (cmd === "workbookStats") {
          this._openWorkbookStatsModal();
        } else if (cmd === "customViews") {
          this._openCustomViewsModal();
        } else if (cmd === "allComments") {
          this._openAllCommentsModal();
        } else if (cmd === "consolidate") {
          this._openConsolidateModal();
        } else if (cmd === "fillBlanks") {
          this._openFillBlanksModal();
        } else if (cmd === "transformNums") {
          this._openTransformNumbersModal();
        } else if (cmd === "cleanText") {
          this._openCleanTextModal();
        } else if (cmd === "transposeSel") {
          this._transposeSelectionInPlace();
        } else if (cmd === "descStats") {
          this._openDescriptiveStatsModal();
        } else if (cmd === "delBlankRows") {
          this._deleteBlankRowsInSelection();
        } else if (cmd === "quickTotals") {
          this._addQuickTotalsRowAndCol();
        } else if (cmd === "formulasToValues") {
          this._convertFormulasToValues();
        } else if (cmd === "derivedCol") {
          this._openDerivedColumnModal();
        } else if (cmd === "toggleAbsRefs") {
          const res = this._batchToggleFormulaAbsRefs(null);
          if (res.changedCount > 0) {
            showToast(res.toAbsolute ? `已将 ${res.changedCount} 个公式引用锁定为绝对引用 ($A$1)` : `已将 ${res.changedCount} 个公式引用切换为相对引用 (A1)`, "ok");
          } else {
            showToast("当前选区无包含单元格引用的公式", "info");
          }
        } else if (cmd === "valueCounts") {
          this._buildValueCountsSheet();
        } else if (cmd === "swapEdgeCols") {
          this._swapEdgeColsOrRows("col");
        } else if (cmd === "removeDups") {
          this._openRemoveDuplicatesModal();
        } else if (cmd === "compareSheets") {
          this._openCompareSheetsModal();
        } else if (cmd === "groupBySummary") {
          this._openGroupByModal();
        } else if (cmd === "highlightOutliers") {
          this._highlightOutliersInSelection(1.5);
        } else if (cmd === "imputeMissing") {
          this._openImputeMissingModal();
        } else if (cmd === "rankOrCumsum") {
          this._openRankOrCumsumModal();
        } else if (cmd === "normalizeCol") {
          this._openNormalizeColModal();
        } else if (cmd === "cloneTemplate") {
          this._cloneSheetAsCleanTemplate();
        } else if (cmd === "movingAvg") {
          this._openMovingAvgModal();
        } else if (cmd === "topBottomN") {
          this._openTopBottomModal();
        } else if (cmd === "growthRateCol") {
          this._addGrowthRateColumn();
        } else if (cmd === "maskSensitive") {
          this._openMaskDataModal();
        } else if (cmd === "colorScale") {
          this._openColorScaleModal();
        } else if (cmd === "formulaAuditSheet") {
          this._buildFormulaAuditSheet();
        } else if (cmd === "gradeBucket") {
          this._openGradeBucketModal();
        } else if (cmd === "actionPalette") {
          this.openSheetActionPalette();
        }
      }
    });

    // 5. 「页面」与「数据」「视图」Ribbon 输入项双向绑定
    const bindPc = (id, key, isNum = false) => {
      $(id)?.addEventListener("change", (e) => {
        if (!this.report?.config) return;
        this.snapshot();
        this.report.config.printConfig = this.report.config.printConfig || {};
        this.report.config.printConfig[key] = isNum ? (Number(e.target.value) || 12) : e.target.value;
        this.renderGrid();
        this.renderInspector();
      });
    };
    const bindPcBool = (id, key) => {
      $(id)?.addEventListener("change", (e) => {
        if (!this.report?.config) return;
        this.snapshot();
        this.report.config.printConfig = this.report.config.printConfig || {};
        this.report.config.printConfig[key] = e.target.checked;
        this.renderGrid();
        this.renderInspector();
      });
    };
    bindPc("ribRptPaper", "paper");
    $("ribRptFit")?.addEventListener("change", (e) => {
      if (!this.report?.config) return;
      this.snapshot();
      this.report.config.printConfig = this.report.config.printConfig || {};
      this.report.config.printConfig.fitToWidth = e.target.value === "fit_width";
      this.renderGrid();
      this.renderInspector();
    });
    bindPc("ribRptHeader", "headerText");
    bindPc("ribRptFooter", "footerText");
    bindPc("ribRptWatermark", "watermarkText");
    bindPc("ribRptMargin", "marginMm", true);
    bindPcBool("ribRptPrintGridlines", "printGridlines");
    bindPcBool("ribRptPrintHeadings", "printHeadings");
    bindPcBool("ribRptShowPageBreak", "showPageBreak");

    $("ribRptWriteback")?.addEventListener("change", (e) => {
      if (!this.sheet) return;
      this.snapshot();
      this.sheet.writeback = this.sheet.writeback || { enabled: false, table: "budget_fill", pkField: "id", editableFields: [] };
      this.sheet.writeback.enabled = e.target.checked;
      this.renderInspector();
    });
    $("ribRptHideZero")?.addEventListener("change", (e) => {
      this.applyStyle({ hideZero: e.target.checked });
      this.renderInspector();
    });
    $("chkRptFormulaBar")?.addEventListener("change", (e) => {
      const fb = document.querySelector("#view-sheetDesigner .rpt-formula-bar");
      if (fb) fb.style.display = e.target.checked ? "" : "none";
    });
    $("chkRptHeadings")?.addEventListener("change", (e) => {
      $("rptGridViewport")?.classList.toggle("rpt-hide-headings", !e.target.checked);
    });
    $("chkRptGridlines")?.addEventListener("change", (e) => {
      $("rptGridViewport")?.classList.toggle("rpt-hide-gridlines", !e.target.checked);
    });
    $("chkRptToggleLeft")?.addEventListener("change", (e) => {
      $("rptDesignerShell")?.classList.toggle("hide-left", !e.target.checked);
    });
    $("chkRptToggleRight")?.addEventListener("change", (e) => {
      $("rptDesignerShell")?.classList.toggle("hide-right", !e.target.checked);
    });
  }

  _closeRptRibbonPopover() {
    const pop = document.getElementById("rptRibPopover");
    if (pop) pop.classList.remove("open");
    document.querySelectorAll("#rptFormatBar [data-rrib-pop].is-open").forEach((b) => b.classList.remove("is-open"));
  }

  /** 打开报表 Ribbon 按钮下方轻量弹出菜单 */
  _openRptRibbonPopover(kind, anchorEl) {
    const pop = document.getElementById("rptRibPopover");
    const wrap = document.getElementById("rptFormatBar");
    if (!pop || !wrap || !anchorEl || !this.sheet) return;
    const wasOpen = pop.classList.contains("open") && pop.dataset.kind === kind;
    this._closeRptRibbonPopover();
    if (wasOpen) return;

    const { r1, c1, r2, c2 } = this.normSel;
    let html = "";
    if (kind === "paste") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="pasteAll">全部粘贴 (Ctrl+V)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteVal">仅粘贴数值</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteStyle">仅粘贴样式</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteTranspose">转置粘贴 (行列互换)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteSkipBlank">跳过空单元格粘贴</button>
        <div class="ctx-sep"></div>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteOpAdd">运算粘贴：加 (+)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteOpSub">运算粘贴：减 (-)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteOpMul">运算粘贴：乘 (×)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="pasteOpDiv">运算粘贴：除 (÷)</button>
      </div>`;
    } else if (kind === "clear") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="clearVal">清除内容 (Del)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="clearStyle">清除格式</button>
        <button type="button" class="rib-pop-item" data-rpop-act="clearCmtVal">清除批注与有效性</button>
        <button type="button" class="rib-pop-item" style="color:var(--danger);" data-rpop-act="clearAll">全部清除</button>
        <button type="button" class="rib-pop-item" style="color:var(--danger);border-top:1px solid var(--border-subtle);margin-top:2px;font-weight:600;" data-rpop-act="resetBlankSheet">重置为空白表...</button>
      </div>`;
    } else if (kind === "cellstyle") {
      const presets = [
        ["title", "主标题 (16px 居中加粗)", "background:#1E3A8A;color:#fff;font-weight:700;"],
        ["subtitle", "副标题 / 分节栏", "background:#EFF6FF;color:#1E3A8A;font-weight:700;"],
        ["total", "财务汇总行 (双底线)", "background:#F1F5F9;color:#0F172A;font-weight:700;border-bottom:2px double #334155;"],
        ["accent", "强调蓝", "background:#DBEAFE;color:#1D4ED8;font-weight:600;"],
        ["good", "达标绿", "background:#DCFCE7;color:#15803D;font-weight:600;"],
        ["warn", "预警红", "background:#FEE2E2;color:#B91C1C;font-weight:600;"],
        ["input", "可填报输入格", "background:#FEF9C3;color:#854D0E;border:1px solid #F59E0B;"],
        ["note", "注释说明灰", "background:#F8FAFC;color:#64748B;font-style:italic;"],
      ];
      html = `<div class="rib-pop-list">${presets.map(([k, lbl, css]) => `<button type="button" class="rib-pop-item" data-rpop-cs="${k}"><span style="padding:1px 6px;border-radius:3px;${css}">${lbl}</span></button>`).join("")}</div>`;
    } else if (kind === "fill") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="fillDown">向下填充 (Ctrl+D)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="fillRight">向右填充 (Ctrl+R)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="fillSeries">等差序列填充...</button>
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;color:var(--accent);" data-rpop-act="flashFill">智能填充 (Ctrl+E)</button>
      </div>`;
    } else if (kind === "sort") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="sortAsc">选区升序 (A → Z)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="sortDesc">选区降序 (Z → A)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="sortAscHdr">升序排序 (保留首行表头)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="sortDescHdr">降序排序 (保留首行表头)</button>
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-rpop-act="sortModal">多列自定义排序...</button>
      </div>`;
    } else if (kind === "freeze") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="freezeTopRow">冻结首行 (第 1 行)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="freezeFirstCol">冻结首列 (A 列)</button>
        <button type="button" class="rib-pop-item" data-rpop-act="freezeCur">冻结当前单元格上方与左侧</button>
        <button type="button" class="rib-pop-item" style="color:var(--danger);" data-rpop-act="unfreezeAll">取消冻结窗格</button>
      </div>`;
    } else if (kind === "symbol") {
      const syms = ["¥", "€", "$", "‰", "℃", "±", "≥", "≤", "≠", "×", "÷", "√", "∑", "①", "②", "③", "☑", "☐"];
      html = `<div class="rib-pop-sym-grid">${syms.map((s) => `<button type="button" class="rib-pop-sym" data-rpop-sym="${s}">${s}</button>`).join("")}</div>`;
    } else if (kind === "directExport") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-exp="xlsx">导出 Excel (.xlsx 精致样式)</button>
        <button type="button" class="rib-pop-item" data-rpop-exp="pdf">导出 PDF 文档 (.pdf)</button>
        <button type="button" class="rib-pop-item" data-rpop-exp="docx">导出 Word 表格 (.docx)</button>
        <button type="button" class="rib-pop-item" data-rpop-exp="html">导出离线网页 (.html)</button>
        <button type="button" class="rib-pop-item" data-rpop-exp="csv">导出纯数据 (.csv)</button>
      </div>`;
    } else if (kind === "border") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-bdr="all">所有框线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="outer">外侧框线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="thick_outer">粗外侧框线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="top_bottom">上下框线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="bottom">仅下框线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="double">财务双底线</button>
        <button type="button" class="rib-pop-item" data-rpop-bdr="none">无框线</button>
      </div>`;
    } else if (kind === "merge") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="mergeCenter">合并后居中</button>
        <button type="button" class="rib-pop-item" data-rpop-act="merge">合并单元格</button>
        <button type="button" class="rib-pop-item" data-rpop-act="unmerge">取消合并 / 拆分</button>
      </div>`;
    } else if (kind === "rowcol") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="insRowAbove">上方插入行</button>
        <button type="button" class="rib-pop-item" data-rpop-act="insRowBelow">下方插入行</button>
        <button type="button" class="rib-pop-item" data-rpop-act="delRow" style="color:var(--danger);">删除选中行</button>
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-rpop-act="insColLeft">左侧插入列</button>
        <button type="button" class="rib-pop-item" data-rpop-act="insColRight">右侧插入列</button>
        <button type="button" class="rib-pop-item" data-rpop-act="delCol" style="color:var(--danger);">删除选中列</button>
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;" data-rpop-act="hideRow">隐藏 / 取消隐藏当前行</button>
        <button type="button" class="rib-pop-item" data-rpop-act="hideCol">隐藏 / 取消隐藏当前列</button>
      </div>`;
    } else if (kind === "sheets") {
      const sheets = this.report?.config?.sheets || [];
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-act="addSheet">+ 新增工作表</button>
        <button type="button" class="rib-pop-item" data-rpop-act="dupSheet">复制当前工作表</button>
        <button type="button" class="rib-pop-item" data-rpop-act="renSheet">重命名当前工作表</button>
        ${sheets.length > 1 ? `<button type="button" class="rib-pop-item" style="color:var(--danger);" data-rpop-act="delSheet">删除当前工作表</button>` : ""}
      </div>`;
    } else if (kind === "condfmt") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-cf="gt_high">大于 100 高亮绿</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="lt_zero">小于 0 预警红</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="dup_vals">突出显示重复值 (不删行)</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="uniq_vals">突出显示唯一值</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="databar">当前列数据条 (DataBar)</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="colorscale">当前列三色阶热力图 (红-黄-绿)</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="iconset_arrows">趋势箭头图标集 (▲ ● ▼)</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="iconset_traffic">红黄绿交通灯 (🟢 🟡 🔴)</button>
        <button type="button" class="rib-pop-item" data-rpop-cf="iconset_stars">五档星级评分 (★★★★★)</button>
        <button type="button" class="rib-pop-item" style="border-top:1px solid var(--border-subtle);margin-top:2px;color:var(--accent);" data-rpop-cf="manage">管理条件格式规则 (含公式条件)...</button>
        <button type="button" class="rib-pop-item" style="color:var(--danger);" data-rpop-cf="clear_vis">清除选区数据条/色阶/图标集</button>
      </div>`;
    } else if (kind === "tblstyle") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-ts="blue_hdr">商务蓝表头 + 全边框</button>
        <button type="button" class="rib-pop-item" data-rpop-ts="slate_hdr">深灰极简表头 + 全边框</button>
        <button type="button" class="rib-pop-item" data-rpop-ts="zebra">选中区斑马纹交替色</button>
        <button type="button" class="rib-pop-item" data-rpop-ts="total_row">财务汇总行（加粗+双底线）</button>
      </div>`;
    } else if (kind === "autosum") {
      const fns = [
        ["SUM", "求和 =SUM(...)"],
        ["AVERAGE", "平均值 =AVERAGE(...)"],
        ["COUNT", "计数 =COUNT(...)"],
        ["MAX", "最大值 =MAX(...)"],
        ["MIN", "最小值 =MIN(...)"],
        ["RMBUPPER", "人民币大写 =RMBUPPER(...)"],
      ];
      html = `<div class="rib-pop-list">${fns.map(([f, lbl]) => `<button type="button" class="rib-pop-item" data-rpop-fn="${f}">${lbl}</button>`).join("")}</div>`;
    } else if (kind === "widgets") {
      html = `<div class="rib-pop-grid">${SHARED_BI_WIDGET_TYPES.map((w) => `<button type="button" class="rib-pop-item" style="justify-content:center;padding:5px 4px;" data-rpop-w="${w.type}">${t(w.labelKey) || w.fallback}</button>`).join("")}</div>`;
    } else if (kind === "fn_lookup") {
      const otherSh = (this.report?.config?.sheets || []).find((_, i) => i !== this.activeSheetIdx)?.name || "Sheet2";
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-expr='=XLOOKUP(A2, ${otherSh}!A2:A20, ${otherSh}!B2:B20, "未找到")'>跨表查找 <span class="mono">XLOOKUP</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=INDEX(B2:B20, MATCH(A2, A2:A20, 0))">索引匹配 <span class="mono">INDEX/MATCH</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=SUM(${otherSh}!B2:B20)">跨表求和 <span class="mono">Sheet!</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=SUBTOTAL(9, B2:B20)">分类汇总 <span class="mono">SUBTOTAL</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=SUMPRODUCT(B2:B10, C2:C10)">乘积求和 <span class="mono">SUMPRODUCT</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=TEXT(B2, "0.0\\"万元\\"")'>文本格式化 <span class="mono">TEXT</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=DATEDIF(A2, B2, "M")'>日期差 <span class="mono">DATEDIF</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=IFNA(VLOOKUP(A2, A2:C10, 2), 0)'>空值兜底 <span class="mono">IFNA</span></button>
      </div>`;
    } else if (kind === "fn_yoy") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-expr="=YOY(B2, C2)">同比增长率 <span class="mono">YOY</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=MOM(B2, C2)">环比增长率 <span class="mono">MOM</span></button>
      </div>`;
    } else if (kind === "fn_cond") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-expr='=IF(A2>0, "达标", "待改善")'>条件判断 <span class="mono">IF</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=AND(A2>0, B2>0)'>逻辑与 <span class="mono">AND</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=OR(A2>100, B2>100)'>逻辑或 <span class="mono">OR</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=SUMIF(A2:A10, "华*", B2:B10)'>条件求和(通配符) <span class="mono">SUMIF</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=COUNTIFS(A2:A10, "华东", B2:B10, ">100")'>多条件计数 <span class="mono">COUNTIFS</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=AVERAGEIF(A2:A10, "华东", B2:B10)'>条件均值 <span class="mono">AVERAGEIF</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=TEXTJOIN("、", TRUE, A2:A5)'>分隔拼接 <span class="mono">TEXTJOIN</span></button>
      </div>`;
    } else if (kind === "fn_date") {
      html = `<div class="rib-pop-list">
        <button type="button" class="rib-pop-item" data-rpop-expr="=RANK(B2, B2:B10)">排名 <span class="mono">RANK</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=MEDIAN(B2:B10)">中位数 <span class="mono">MEDIAN</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=LARGE(B2:B10, 2)">第 K 大值 <span class="mono">LARGE</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=EDATE(A2, 3)">月偏移日期 <span class="mono">EDATE</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=EOMONTH(A2, 0)">月末日期 <span class="mono">EOMONTH</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr="=ROUNDUP(B2, 1)">向上舍入 <span class="mono">ROUNDUP</span></button>
        <button type="button" class="rib-pop-item" data-rpop-expr='=SUBSTITUTE(A2, "旧", "新")'>文本替换 <span class="mono">SUBSTITUTE</span></button>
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

    pop.onclick = (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      this._closeRptRibbonPopover();
      if (b.dataset.rpopBdr) {
        const mode = b.dataset.rpopBdr;
        if (mode === "all") {
          this.applyStyle({ border: true, borderTop: "", borderBottom: "", borderLeft: "", borderRight: "" });
        } else if (mode === "double") {
          this.applyStyle({ border: true, borderBottom: "double" });
        } else if (mode === "bottom") {
          this.applyStyle({ border: false, borderTop: "", borderLeft: "", borderRight: "", borderBottom: "thin" });
        } else if (mode === "top_bottom") {
          this.applyStyle({ border: false, borderLeft: "", borderRight: "", borderTop: "thin", borderBottom: "thin" });
        } else if (mode === "outer" || mode === "thick_outer") {
          const w = mode === "thick_outer" ? "thick" : "thin";
          this.snapshot();
          this.sheet.cells = this.sheet.cells || {};
          for (let rr = r1; rr <= r2; rr++) {
            for (let cc = c1; cc <= c2; cc++) {
              const k = `${rr},${cc}`;
              const cell = this.sheet.cells[k] || { value: "", style: {} };
              const st = { ...(cell.style || {}) };
              if (rr === r1) st.borderTop = w;
              if (rr === r2) st.borderBottom = w;
              if (cc === c1) st.borderLeft = w;
              if (cc === c2) st.borderRight = w;
              cell.style = st;
              this.sheet.cells[k] = cell;
            }
          }
          this.renderGrid();
          this.renderInspector();
        } else {
          this.applyStyle({ border: false, borderTop: "", borderBottom: "", borderLeft: "", borderRight: "" });
        }
      } else if (b.dataset.rpopFn) {
        this.insertQuickFormula(b.dataset.rpopFn);
      } else if (b.dataset.rpopExpr) {
        this.snapshot();
        this.setCellValue(r1, c1, b.dataset.rpopExpr);
        this.renderGrid();
        this.syncSelectionUI();
      } else if (b.dataset.rpopW) {
        this.addEmbeddedChart(b.dataset.rpopW);
      } else if (b.dataset.rpopCf) {
        const cf = b.dataset.rpopCf;
        if (cf === "databar") this.applyStyle({ dataBar: true });
        else if (cf === "colorscale") this.applyStyle({ colorScale: true });
        else if (cf === "iconset" || cf === "iconset_arrows") this.applyStyle({ iconSet: "arrows" });
        else if (cf === "iconset_traffic") this.applyStyle({ iconSet: "traffic" });
        else if (cf === "iconset_stars") this.applyStyle({ iconSet: "stars" });
        else if (cf === "manage") this._openCondFormatManagerModal();
        else if (cf === "dup_vals") this._highlightDuplicateValues("dup");
        else if (cf === "uniq_vals") this._highlightDuplicateValues("unique");
        else if (cf === "clear_vis") this.applyStyle({ dataBar: false, colorScale: false, iconSet: false });
        else {
          this.snapshot();
          this.sheet.conditionalFormats = this.sheet.conditionalFormats || [];
          const colL = colToLetters(c1);
          if (cf === "gt_high") {
            this.sheet.conditionalFormats.push({ range: `${colL}${r1 + 1}:${colL}${r2 + 1}`, operator: "gt", op: ">", value: "100", bg: "#DCFCE7", color: "#15803D" });
          } else {
            this.sheet.conditionalFormats.push({ range: `${colL}${r1 + 1}:${colL}${r2 + 1}`, operator: "lt", op: "<", value: "0", bg: "#FEE2E2", color: "#B91C1C" });
          }
          this.renderGrid();
          this.renderInspector();
          showToast("已添加条件格式规则", "ok");
        }
      } else if (b.dataset.rpopTs) {
        const ts = b.dataset.rpopTs;
        this.snapshot();
        this.sheet.cells = this.sheet.cells || {};
        for (let rr = r1; rr <= r2; rr++) {
          for (let cc = c1; cc <= c2; cc++) {
            const k = `${rr},${cc}`;
            const cell = this.sheet.cells[k] || { value: "", style: {} };
            if (ts === "blue_hdr") {
              cell.style = { ...(cell.style || {}), border: true, ...(rr === r1 ? { bg: "#1E3A8A", color: "#FFFFFF", bold: true, align: "center" } : {}) };
            } else if (ts === "slate_hdr") {
              cell.style = { ...(cell.style || {}), border: true, ...(rr === r1 ? { bg: "#334155", color: "#FFFFFF", bold: true, align: "center" } : {}) };
            } else if (ts === "zebra") {
              cell.style = { ...(cell.style || {}), border: true, bg: (rr - r1) % 2 === 1 ? "#F8FAFC" : "#FFFFFF" };
            } else if (ts === "total_row") {
              cell.style = { ...(cell.style || {}), bg: "#EFF6FF", bold: true, border: true, borderBottom: "double" };
            }
            this.sheet.cells[k] = cell;
          }
        }
        this.renderGrid();
        this.syncSelectionUI();
      } else if (b.dataset.rpopSym) {
        this.snapshot();
        const cur = String(this.getCell(r1, c1).value ?? "");
        this.setCellValue(r1, c1, cur + b.dataset.rpopSym);
        this.renderGrid();
        this.syncSelectionUI();
      } else if (b.dataset.rpopExp) {
        this._directExportReport(b.dataset.rpopExp);
      } else if (b.dataset.rpopCs) {
        const map = {
          title: { fontSize: 16, bold: true, align: "center", valign: "middle", bg: "#1E3A8A", color: "#FFFFFF", border: true },
          subtitle: { fontSize: 13, bold: true, align: "left", bg: "#EFF6FF", color: "#1E3A8A", border: true },
          total: { bold: true, bg: "#F1F5F9", color: "#0F172A", border: true, borderBottom: "double" },
          accent: { bold: true, bg: "#DBEAFE", color: "#1D4ED8", border: true },
          good: { bold: true, bg: "#DCFCE7", color: "#15803D", border: true },
          warn: { bold: true, bg: "#FEE2E2", color: "#B91C1C", border: true },
          input: { bg: "#FEF9C3", color: "#854D0E", border: true, borderColor: "#F59E0B" },
          note: { italic: true, bg: "#F8FAFC", color: "#64748B", border: true },
        };
        if (map[b.dataset.rpopCs]) this.applyStyle(map[b.dataset.rpopCs]);
      } else if (b.dataset.rpopAct) {
        const act = b.dataset.rpopAct;
        const sheets = this.report.config.sheets || [];
        if (act === "pasteAll") this.pasteSelection("all");
        else if (act === "pasteVal") this.pasteSelection("value");
        else if (act === "pasteStyle") this.pasteSelection("style");
        else if (act === "pasteTranspose") this.pasteTranspose();
        else if (act === "pasteSkipBlank") this.pasteSelection("skip_blank");
        else if (act === "pasteOpAdd") this.pasteSelection("op_add");
        else if (act === "pasteOpSub") this.pasteSelection("op_sub");
        else if (act === "pasteOpMul") this.pasteSelection("op_mul");
        else if (act === "pasteOpDiv") this.pasteSelection("op_div");
        else if (act === "clearVal") this.clearSelection("value");
        else if (act === "clearStyle") this.clearSelection("style");
        else if (act === "clearAll") this.clearSelection("all");
        else if (act === "resetBlankSheet") {
          const sheetName = this.sheet.name || "当前工作表";
          const doReset = () => {
            this.snapshot();
            this.sheet.cells = {};
            this.sheet.merges = [];
            this.sheet.conditionalFormats = [];
            this.sheet.charts = [];
            this.sheet.autoFilter = null;
            this.sheet.rowGroups = [];
            this.sheet.printArea = null;
            this.sheet.freeze = { row: 0, col: 0 };
            this.sheet.hiddenRows = [];
            this.sheet.hiddenCols = [];
            this.extraSelections = [];
            this._allSheetSelected = false;
            this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
            this.renderGrid();
            this.syncSelectionUI();
            this.renderInspector();
            this.renderLiveWidgetsPreview();
            showToast(`已重置「${sheetName}」为空白表（支持 Ctrl+Z 撤销）`, "ok");
          };
          if (this.ctx.confirmDanger) {
            this.ctx.confirmDanger(
              "重置为空白表",
              `确认清空「${sheetName}」的全部内容、格式、合并单元格、图表/对象并取消冻结？重置后仍可通过 Ctrl+Z 撤销。`,
              doReset
            );
          } else {
            doReset();
          }
        }
        else if (act === "clearCmtVal") {
          this.snapshot();
          for (const box of this._allSelections()) {
            for (let rr = box.r1; rr <= box.r2; rr++) {
              for (let cc = box.c1; cc <= box.c2; cc++) {
                const cObj = this.sheet.cells?.[`${rr},${cc}`];
                if (cObj) { delete cObj.comment; delete cObj.validation; }
              }
            }
          }
          this.renderGrid();
          this.renderInspector();
          showToast("已清除选区批注与有效性", "ok");
        } else if (act === "fillDown") this._fillDownShortcut();
        else if (act === "fillRight") this._fillRightShortcut();
        else if (act === "fillSeries") this._fillArithmeticSeries();
        else if (act === "flashFill") this._flashFillColumn();
        else if (act === "sortAsc") this.sortSelection(true, false);
        else if (act === "sortDesc") this.sortSelection(false, false);
        else if (act === "sortAscHdr") this.sortSelection(true, true);
        else if (act === "sortDescHdr") this.sortSelection(false, true);
        else if (act === "sortModal") this._openMultiSortModal();
        else if (act === "freezeTopRow") {
          this.snapshot();
          this.sheet.freeze = { row: 1, col: (this.sheet.freeze || {}).col || 0 };
          this.renderGrid(); this.syncSelectionUI();
          showToast("已冻结首行", "ok");
        } else if (act === "freezeFirstCol") {
          this.snapshot();
          this.sheet.freeze = { row: (this.sheet.freeze || {}).row || 0, col: 1 };
          this.renderGrid(); this.syncSelectionUI();
          showToast("已冻结首列", "ok");
        } else if (act === "freezeCur") {
          this.snapshot();
          const prevF = this.sheet.freeze || { row: 0, col: 0 };
          this.sheet.freeze = { row: r1 > 0 ? r1 : prevF.row || 0, col: c1 > 0 ? c1 : prevF.col || 0 };
          this.renderGrid(); this.syncSelectionUI();
          showToast(`已冻结至 ${toA1(r1, c1)}`, "ok");
        } else if (act === "unfreezeAll") {
          this.snapshot();
          this.sheet.freeze = { row: 0, col: 0 };
          this.renderGrid(); this.syncSelectionUI();
          showToast("已取消冻结窗格", "info");
        } else if (act === "mergeCenter") { this.mergeSelection(); this.applyStyle({ align: "center", valign: "middle" }); }
        else if (act === "merge") this.mergeSelection();
        else if (act === "unmerge") this.unmergeSelection();
        else if (act === "insRowAbove") this.insertRows(r1, 1);
        else if (act === "insRowBelow") this.insertRows(r2 + 1, 1);
        else if (act === "delRow") this.deleteRows(r1, r2);
        else if (act === "insColLeft") this.insertCols(c1, 1);
        else if (act === "insColRight") this.insertCols(c2 + 1, 1);
        else if (act === "delCol") this.deleteCols(c1, c2);
        else if (act === "hideRow") {
          this.snapshot();
          this.sheet.hiddenRows = this.sheet.hiddenRows || [];
          const i = this.sheet.hiddenRows.indexOf(r1);
          if (i >= 0) this.sheet.hiddenRows.splice(i, 1);
          else this.sheet.hiddenRows.push(r1);
          this.renderGrid();
          this.renderInspector();
        } else if (act === "hideCol") {
          this.snapshot();
          this.sheet.hiddenCols = this.sheet.hiddenCols || [];
          const i = this.sheet.hiddenCols.indexOf(c1);
          if (i >= 0) this.sheet.hiddenCols.splice(i, 1);
          else this.sheet.hiddenCols.push(c1);
          this.renderGrid();
          this.renderInspector();
        } else if (act === "addSheet") {
          this.snapshot();
          sheets.push({ name: `Sheet${sheets.length + 1}`, rows: 16, cols: 10, colWidths: {}, rowHeights: {}, freeze: { row: 0, col: 0 }, merges: [], conditionalFormats: [], cells: {} });
          this.activeSheetIdx = sheets.length - 1;
          this.renderAll();
        } else if (act === "dupSheet") {
          this.snapshot();
          const copy = JSON.parse(JSON.stringify(this.sheet));
          copy.name = `${this.sheet.name}_副本`;
          sheets.splice(this.activeSheetIdx + 1, 0, copy);
          this.activeSheetIdx += 1;
          this.renderAll();
        } else if (act === "renSheet") {
          const oldSheetName = this.sheet.name;
          openQuickFormModal({
            title: "重命名工作表",
            fields: [{ name: "name", label: "工作表名称", type: "text", value: oldSheetName, placeholder: "输入工作表名称" }],
            onConfirm: (vals) => {
              const nv = String(vals.name || "").trim();
              if (!nv) { showToast("请输入工作表名称", "warn"); return false; }
              this.snapshot();
              const finalName = nv.slice(0, 28);
              this.sheet.name = finalName;
              this._renameSheetReferences(oldSheetName, finalName);
              this.renderSheetTabs();
            },
          });
        } else if (act === "delSheet" && sheets.length > 1) {
          const delName = this.sheet?.name || `Sheet${this.activeSheetIdx + 1}`;
          const doDelSheet = () => {
            if (sheets.length <= 1) return;
            this.snapshot();
            sheets.splice(this.activeSheetIdx, 1);
            this.activeSheetIdx = Math.max(0, this.activeSheetIdx - 1);
            this.renderAll();
            showToast(`已删除工作表「${delName}」`, "info");
          };
          if (this.ctx?.confirmDanger) {
            this.ctx.confirmDanger("删除工作表", `确认删除工作表「${delName}」？删除后可通过 Ctrl+Z 撤销。`, doDelSheet);
          } else {
            doDelSheet();
          }
        }
      }
    };
  }

  renderInspector() {
    const box = document.getElementById("rptPropInspector");
    if (!this.sheet || !this.report) { box.innerHTML = ""; return; }
    const cell = this.getCell(this.sel.r1, this.sel.c1);
    const st = cell.style || {};
    const pc = (this.report.config.printConfig = this.report.config.printConfig || {
      paper: "A4", orientation: "landscape", marginMm: 10, showPageBreak: true, bgImageUrl: "", bgOpacity: 0.18,
    });
    const cfs = (this.sheet.conditionalFormats = this.sheet.conditionalFormats || []);
    const sub = (this.sheet.groupSubtotal = this.sheet.groupSubtotal || { enabled: false, label: "小计", labelCol: 1, aggregations: {} });
    const dicts = this.ctx.getDictionaries ? this.ctx.getDictionaries() : [];
    const reports = this.ctx.getReports();
    const colW = Number((this.sheet.colWidths || {})[String(this.sel.c1)] || 100);
    const rowH = Number((this.sheet.rowHeights || {})[String(this.sel.r1)] || 26);
    const aggStr = Object.entries(sub.aggregations || {}).map(([k, v]) => `${k}:${v}`).join(",");
    const escAttr = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    const curValOpts = Array.isArray(cell.validation?.options) ? cell.validation.options.join(",") : "";
    const curFmt = st.format || "general";
    const presetFmts = ["general", "int", "number0", "number1", "number2", "number3", "number4", "currency", "percent", "percent_ratio", "date"];
    const customFmtVal = presetFmts.includes(curFmt) ? "" : curFmt;
    const namedCount = Object.keys(this.report.config.namedRanges || {}).length;

    box.innerHTML = `
      <div class="prop-section">
        <div class="prop-title">${toA1(this.sel.r1, this.sel.c1)}</div>
        <div class="prop-grid">
          <label>${t("rpt.format")}</label>
          <select class="ctrl-select" id="propCellFormat">
            <option value="general" ${curFmt === "general" ? "selected" : ""}>${t("rpt.fmt.general")}</option>
            <option value="int" ${curFmt === "int" || curFmt === "number0" ? "selected" : ""}>${t("rpt.fmt.int")}</option>
            <option value="number2" ${curFmt === "number2" ? "selected" : ""}>${t("rpt.fmt.number2")}</option>
            <option value="currency" ${curFmt === "currency" ? "selected" : ""}>${t("rpt.fmt.currency")}</option>
            <option value="percent" ${curFmt === "percent" ? "selected" : ""}>${t("rpt.fmt.percent")}</option>
            <option value="percent_ratio" ${curFmt === "percent_ratio" ? "selected" : ""}>百分比 ×100%</option>
            <option value="date" ${curFmt === "date" ? "selected" : ""}>日期</option>
          </select>
          <label>自定义格式</label>
          <input class="ctrl-input mono" id="propCustomFmt" value="${escAttr(customFmtVal)}" placeholder='如 0.0"万元"' />
          <label>文字方向/缩进</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="propTextRotate" title="文字方向">
              <option value="" ${!st.textRotate ? "selected" : ""}>水平</option>
              <option value="vertical" ${st.textRotate === "vertical" ? "selected" : ""}>竖排</option>
              <option value="90" ${String(st.textRotate) === "90" ? "selected" : ""}>90°</option>
              <option value="45" ${String(st.textRotate) === "45" ? "selected" : ""}>45°</option>
              <option value="-45" ${String(st.textRotate) === "-45" ? "selected" : ""}>-45°</option>
            </select>
            <input type="number" class="ctrl-input mono" id="propIndent" value="${Number(st.indent || 0)}" min="0" max="8" title="缩进级数" />
          </div>
          <label>单元格批注</label>
          <input class="ctrl-input" id="propCellComment" value="${escAttr(cell.comment || "")}" placeholder="悬停便签批注..." />
          <label>下拉有效性</label>
          <input class="ctrl-input" id="propCellValOpts" value="${escAttr(curValOpts)}" placeholder="选项1,选项2,选项3" />
          <label>${t("rpt.hideZero")}</label>
          <select class="ctrl-select" id="propHideZero">
            <option value="0" ${!st.hideZero ? "selected" : ""}>OFF</option>
            <option value="1" ${st.hideZero ? "selected" : ""}>ON</option>
          </select>
          <label>${t("rpt.dataBar")} / ${t("rpt.iconSet")}</label>
          <div class="prop-row2">
            <select class="ctrl-select" id="propDataBar" title="${t("rpt.dataBar")}">
              <option value="0" ${!st.dataBar ? "selected" : ""}>Bar OFF</option>
              <option value="1" ${st.dataBar ? "selected" : ""}>Bar ON</option>
            </select>
            <select class="ctrl-select" id="propIconSet" title="${t("rpt.iconSet")}">
              <option value="" ${!st.iconSet ? "selected" : ""}>图标集：关</option>
              <option value="arrows" ${st.iconSet === true || st.iconSet === "arrows" ? "selected" : ""}>趋势箭头 ▲●▼</option>
              <option value="traffic" ${st.iconSet === "traffic" ? "selected" : ""}>交通灯 🟢🟡🔴</option>
              <option value="stars" ${st.iconSet === "stars" ? "selected" : ""}>星级评分 ★</option>
            </select>
          </div>
          <label>斜线表头</label>
          <select class="ctrl-select" id="propDiagonal">
            <option value="0" ${!st.diagonal ? "selected" : ""}>OFF</option>
            <option value="1" ${st.diagonal ? "selected" : ""}>ON (上\\下)</option>
          </select>
          <label>${t("rpt.dictBind")}</label>
          <select class="ctrl-select" id="propDictCode">
            <option value="">—</option>
            ${dicts.map((d) => `<option value="${d.code}" ${st.dictCode === d.code ? "selected" : ""}>${d.name}</option>`).join("")}
          </select>
          <label>${t("rpt.drillReport")}</label>
          <select class="ctrl-select" id="propDrillRpt">
            <option value="">—</option>
            ${reports.map((r) => `<option value="${r.code}" ${st.drillReportCode === r.code ? "selected" : ""}>${r.name}</option>`).join("")}
          </select>
          <label>${t("rpt.drillParam")}</label>
          <input class="ctrl-input mono" id="propDrillParam" value="${st.drillParamName || ""}" placeholder="region" />
          <label>W / H (px)</label>
          <div class="prop-row2">
            <input type="number" class="ctrl-input mono" id="propColW" value="${colW}" min="40" max="480" />
            <input type="number" class="ctrl-input mono" id="propRowH" value="${rowH}" min="20" max="180" />
          </div>
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">
          <span>工作表与工作簿</span>
          <button class="btn btn-xs" id="btnPropNamedRanges">命名区域 (${namedCount})</button>
        </div>
        <div class="prop-grid">
          <label>标签颜色</label>
          <div style="display:flex;align-items:center;gap:4px;">
            <input type="color" class="ctrl-color" id="propTabColor" value="${this.sheet.tabColor || "#2563EB"}" style="width:28px;height:21px;" />
            <button type="button" class="btn btn-xs btn-ghost" id="btnClearTabColor">清除</button>
          </div>
          <label>打印区域</label>
          <div style="display:flex;gap:3px;">
            <input class="ctrl-input mono" id="propPrintArea" value="${escAttr(this.sheet.printArea || "")}" placeholder="A1:F20" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-xs" id="btnUseSelPrintArea" title="设为当前选区">选区</button>
          </div>
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">${t("rpt.subtotal")}</div>
        <div class="prop-grid">
          <label>Status</label>
          <select class="ctrl-select" id="propSubEn">
            <option value="0" ${!sub.enabled ? "selected" : ""}>OFF</option>
            <option value="1" ${sub.enabled ? "selected" : ""}>ON</option>
          </select>
          <label>${t("rpt.subtotalCols")}</label>
          <input class="ctrl-input mono" id="propSubCols" value="${aggStr}" placeholder="6:sum,7:sum" />
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">
          <span>${t("rpt.condFormat")}</span>
          <button class="btn btn-xs" id="btnAddCf">+${t("act.add")}</button>
        </div>
        <div>
          ${cfs
            .map(
              (cf, idx) => `
            <div style="border:1px solid var(--border-subtle);border-radius:4px;padding:4px;margin-bottom:4px;display:flex;flex-direction:column;gap:3px;">
              <div style="display:grid;grid-template-columns:1fr 52px 1fr 20px;gap:3px;align-items:center;">
                <input class="ctrl-input mono" data-cf="${idx}" data-k="range" value="${cf.range || ""}" placeholder="E3:E3" style="height:22px;padding:0 4px;" />
                <select class="ctrl-select" data-cf="${idx}" data-k="operator" style="height:22px;padding:0 2px;">
                  <option value="gt" ${cf.operator === "gt" ? "selected" : ""}>&gt;</option>
                  <option value="gte" ${cf.operator === "gte" ? "selected" : ""}>&gt;=</option>
                  <option value="lt" ${cf.operator === "lt" ? "selected" : ""}>&lt;</option>
                  <option value="lte" ${cf.operator === "lte" ? "selected" : ""}>&lt;=</option>
                  <option value="eq" ${cf.operator === "eq" ? "selected" : ""}>=</option>
                  <option value="contains" ${cf.operator === "contains" ? "selected" : ""}>∋</option>
                </select>
                <input class="ctrl-input mono" data-cf="${idx}" data-k="value" value="${cf.value ?? ""}" placeholder="阈值" style="height:22px;padding:0 4px;" />
                <button class="btn btn-xs btn-ghost" data-cf-del="${idx}" style="color:var(--danger);">✕</button>
              </div>
              <div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);">
                <label style="display:inline-flex;align-items:center;gap:3px;">字<input type="color" class="ctrl-color" data-cf="${idx}" data-k="color" value="${cf.color || "#DC2626"}" style="width:24px;height:20px;" /></label>
                <label style="display:inline-flex;align-items:center;gap:3px;">底<input type="color" class="ctrl-color" data-cf="${idx}" data-k="bg" value="${cf.bg || "#FEE2E2"}" style="width:24px;height:20px;" /></label>
                <label style="display:inline-flex;align-items:center;gap:3px;margin-left:auto;cursor:pointer;"><input type="checkbox" data-cf-row="${idx}" ${cf.wholeRow ? "checked" : ""} /> 整行高亮</label>
              </div>
            </div>
          `
            )
            .join("") || `<div style="color:var(--text-tertiary);font-size:12px;">${t("msg.noData")}</div>`}
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">
          <span>查询条件 (${(this.report.config.params || []).length})</span>
          <button class="btn btn-xs" id="btnAddRptParam">+${t("act.add")}</button>
        </div>
        <div>
          ${(this.report.config.params || [])
            .map(
              (p, idx) => `
            <div style="border:1px solid var(--border-subtle);border-radius:4px;padding:4px;margin-bottom:4px;display:flex;flex-direction:column;gap:3px;">
              <div style="display:grid;grid-template-columns:1fr 1fr 22px;gap:3px;">
                <input class="ctrl-input mono" data-rp="${idx}" data-k="name" value="${p.name || ""}" placeholder="参数名" style="height:21px;font-size:11px;" />
                <input class="ctrl-input" data-rp="${idx}" data-k="label" value="${p.label || ""}" placeholder="显示名" style="height:21px;font-size:11px;" />
                <button class="btn btn-xs btn-ghost" data-rp-del="${idx}" style="color:var(--danger);">✕</button>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:3px;">
                <select class="ctrl-select" data-rp="${idx}" data-k="type" style="height:21px;font-size:11px;">
                  <option value="text" ${(p.type || "text") === "text" ? "selected" : ""}>文本</option>
                  <option value="select" ${p.type === "select" ? "selected" : ""}>单选下拉</option>
                  <option value="multi_select" ${p.type === "multi_select" ? "selected" : ""}>多选</option>
                  <option value="date" ${p.type === "date" ? "selected" : ""}>日期</option>
                  <option value="date_range" ${p.type === "date_range" ? "selected" : ""}>日期范围</option>
                </select>
                <input class="ctrl-input" data-rp="${idx}" data-k="default" value="${p.default || ""}" placeholder="默认值" style="height:21px;font-size:11px;" />
              </div>
              <div style="display:grid;grid-template-columns:1fr 82px;gap:3px;">
                <input class="ctrl-input" data-rp="${idx}" data-k="options" value="${Array.isArray(p.options) ? p.options.join(",") : (p.options || "")}" placeholder="选项(逗号分隔)" style="height:21px;font-size:11px;" />
                <select class="ctrl-select" data-rp="${idx}" data-k="dictCode" style="height:21px;font-size:11px;" title="绑定数据字典">
                  <option value="">无字典</option>
                  ${dicts.map((d) => `<option value="${d.code}" ${p.dictCode === d.code ? "selected" : ""}>${d.name}</option>`).join("")}
                </select>
              </div>
            </div>`
            )
            .join("") || `<div style="color:var(--text-tertiary);font-size:11.5px;">—</div>`}
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">
          <span>循环块 &amp; 条件隐藏行</span>
          <span class="toolbar-inline" style="gap:3px;">
            <button class="btn btn-xs" id="btnAddLoopBlk">+循环</button>
            <button class="btn btn-xs" id="btnAddHideRule">+隐行</button>
          </span>
        </div>
        <div>
          ${(this.sheet.loopBlocks || [])
            .map(
              (lb, idx) => `
            <div style="display:grid;grid-template-columns:40px 40px 1fr 20px;gap:3px;margin-bottom:4px;align-items:center;">
              <input type="number" class="ctrl-input mono" data-lb="${idx}" data-k="startRow" value="${lb.startRow ?? 0}" title="起始行(0起)" style="height:21px;font-size:11px;" />
              <input type="number" class="ctrl-input mono" data-lb="${idx}" data-k="endRow" value="${lb.endRow ?? 1}" title="结束行(0起)" style="height:21px;font-size:11px;" />
              <select class="ctrl-select" data-lb="${idx}" data-k="datasetCode" style="height:21px;font-size:11px;">
                <option value="">主数据集</option>
                ${this.ctx.getDatasets().map((d) => `<option value="${d.code}" ${lb.datasetCode === d.code ? "selected" : ""}>${d.name}</option>`).join("")}
              </select>
              <button class="btn btn-xs btn-ghost" data-lb-del="${idx}">✕</button>
            </div>`
            )
            .join("")}
          ${(this.sheet.rowHideRules || [])
            .map(
              (hr, idx) => `
            <div style="display:grid;grid-template-columns:42px 52px 1fr 20px;gap:3px;margin-bottom:4px;align-items:center;">
              <input type="number" class="ctrl-input mono" data-hr="${idx}" data-k="col" value="${hr.col ?? 0}" title="判断列(0起)" style="height:21px;font-size:11px;" />
              <select class="ctrl-select" data-hr="${idx}" data-k="operator" style="height:21px;font-size:11px;">
                <option value="eq" ${hr.operator === "eq" ? "selected" : ""}>=</option>
                <option value="lt" ${hr.operator === "lt" ? "selected" : ""}>&lt;</option>
                <option value="lte" ${hr.operator === "lte" ? "selected" : ""}>&lt;=</option>
                <option value="gt" ${hr.operator === "gt" ? "selected" : ""}>&gt;</option>
                <option value="contains" ${hr.operator === "contains" ? "selected" : ""}>∋</option>
              </select>
              <input class="ctrl-input mono" data-hr="${idx}" data-k="value" value="${hr.value ?? ""}" placeholder="匹配值" style="height:21px;font-size:11px;" />
              <button class="btn btn-xs btn-ghost" data-hr-del="${idx}">✕</button>
            </div>`
            )
            .join("")}
          ${!(this.sheet.loopBlocks || []).length && !(this.sheet.rowHideRules || []).length ? `<div style="color:var(--text-tertiary);font-size:11.5px;">—</div>` : ""}
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">${t("rpt.printCfg")}</div>
        <div class="prop-grid">
          <label>${t("rpt.paper")}</label>
          <select class="ctrl-select" id="propPrintPaper">
            <option value="A4" ${pc.paper !== "A3" ? "selected" : ""}>A4</option>
            <option value="A3" ${pc.paper === "A3" ? "selected" : ""}>A3</option>
          </select>
          <label>${t("rpt.orient")}</label>
          <select class="ctrl-select" id="propPrintOrient">
            <option value="landscape" ${pc.orientation === "landscape" ? "selected" : ""}>${t("rpt.landscape")}</option>
            <option value="portrait" ${pc.orientation === "portrait" ? "selected" : ""}>${t("rpt.portrait")}</option>
          </select>
          <label>${t("rpt.margin")}</label>
          <input type="number" class="ctrl-input mono" id="propPrintMargin" value="${pc.marginMm ?? 10}" min="0" max="40" />
          <label>${t("rpt.pageBreak")}</label>
          <select class="ctrl-select" id="propPrintBreak">
            <option value="1" ${pc.showPageBreak !== false ? "selected" : ""}>ON</option>
            <option value="0" ${pc.showPageBreak === false ? "selected" : ""}>OFF</option>
          </select>
          <label>${t("rpt.fixedRows")}</label>
          <input type="number" class="ctrl-input mono" id="propFixedRows" value="${pc.fixedRowsPerPage ?? 0}" min="0" max="60" />
          <label>套打页小计</label>
          <select class="ctrl-select" id="propPageSubtotal">
            <option value="0" ${!this.sheet.pageSubtotal ? "selected" : ""}>OFF</option>
            <option value="1" ${this.sheet.pageSubtotal ? "selected" : ""}>ON</option>
          </select>
          <label>重复表头行</label>
          <input type="number" class="ctrl-input mono" id="propRepeatHdr" value="${this.sheet.repeatHeaderRows ?? 0}" min="0" max="10" />
          <label>重复表尾行</label>
          <input type="number" class="ctrl-input mono" id="propRepeatFtr" value="${this.sheet.repeatFooterRows ?? 0}" min="0" max="10" />
          <label>打印偏移(mm)</label>
          <div class="prop-row2">
            <input type="number" step="0.5" class="ctrl-input mono" id="propOffXmm" value="${pc.offsetXmm ?? 0}" title="X 轴毫米偏移" />
            <input type="number" step="0.5" class="ctrl-input mono" id="propOffYmm" value="${pc.offsetYmm ?? 0}" title="Y 轴毫米偏移" />
          </div>
          <label>打印缩放</label>
          <select class="ctrl-select" id="propFitWidth">
            <option value="0" ${!pc.fitToWidth ? "selected" : ""}>原始 100%</option>
            <option value="1" ${pc.fitToWidth ? "selected" : ""}>适宽一页</option>
          </select>
          <label>打印分栏</label>
          <select class="ctrl-select" id="propPrintCols">
            <option value="1" ${(pc.columns || 1) === 1 ? "selected" : ""}>1 栏</option>
            <option value="2" ${pc.columns === 2 ? "selected" : ""}>2 栏</option>
            <option value="3" ${pc.columns === 3 ? "selected" : ""}>3 栏</option>
          </select>
          <label>${t("rpt.watermark")}</label>
          <input class="ctrl-input" id="propWatermark" value="${pc.watermarkText || ""}" placeholder="Report" />
          <label>${t("rpt.bgImg")}</label>
          <input class="ctrl-input" id="propPrintBg" value="${pc.bgImageUrl || ""}" placeholder="https://..." />
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">
          <span>内嵌可视化控件 (${(this.sheet.charts || []).length})</span>
          <button class="btn btn-xs" id="btnRptRefreshWidgets" title="清除缓存并重新拉取图表数据">↻</button>
        </div>
        <div id="rptChartsMgr">
          ${(this.sheet.charts || []).map((ch, idx) => {
            const st = ch.style || {};
            const dsOpts = [`<option value="">—</option>`]
              .concat(this.ctx.getDatasets().map((d) => `<option value="${d.code}" ${ch.datasetCode === d.code ? "selected" : ""}>${d.name}</option>`))
              .join("");
            const wTypeOpts = SHARED_BI_WIDGET_TYPES
              .map((w) => `<option value="${w.type}" ${ch.type === w.type ? "selected" : ""}>${t(w.labelKey) || w.fallback}</option>`)
              .join("");
            let extraRow = "";
            if (ch.type === "image") {
              const isLocalImg = String(st.url || "").startsWith("data:image/");
              extraRow = `<div style="display:flex;gap:3px;align-items:center;"><input class="ctrl-input mono" data-rch-st="${idx}" data-rk="url" value="${isLocalImg ? "" : (st.url || "")}" placeholder="${isLocalImg ? "[已加载本地图片]" : "https://..."}" style="height:21px;font-size:11px;flex:1;min-width:0;" /><button type="button" class="btn btn-xs" data-rch-pick-img="${idx}" title="从本地文件目录加载图片" style="height:21px;padding:0 5px;">📁</button><button type="button" class="btn btn-xs" data-rch-img-tx="${idx}" title="裁剪 / 缩放 / 旋转" style="height:21px;padding:0 5px;">✂</button><input type="file" data-rch-img-file="${idx}" accept="image/*" style="display:none;" /></div>`;
            } else if (ch.type === "iframe") {
              extraRow = `<input class="ctrl-input mono" data-rch-st="${idx}" data-rk="url" value="${st.url || ""}" placeholder="https://..." style="height:21px;font-size:11px;" />`;
            } else if (ch.type === "marquee") {
              extraRow = `<input class="ctrl-input" data-rch-st="${idx}" data-rk="text" value="${st.text || ""}" placeholder="公告内容..." style="height:21px;font-size:11px;" />`;
            } else if (["kpi", "gauge", "liquid"].includes(ch.type)) {
              extraRow = `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:3px;">
                <select class="ctrl-select" data-rch-st="${idx}" data-rk="agg" style="height:21px;font-size:11px;">
                  <option value="sum" ${(st.agg || "sum") === "sum" ? "selected" : ""}>SUM</option>
                  <option value="avg" ${st.agg === "avg" ? "selected" : ""}>AVG</option>
                  <option value="max" ${st.agg === "max" ? "selected" : ""}>MAX</option>
                  <option value="min" ${st.agg === "min" ? "selected" : ""}>MIN</option>
                  <option value="count" ${st.agg === "count" ? "selected" : ""}>CNT</option>
                </select>
                <input class="ctrl-input" data-rch-st="${idx}" data-rk="unit" value="${st.unit || ""}" placeholder="单位" style="height:21px;font-size:11px;" />
                <input type="number" class="ctrl-input mono" data-rch-st="${idx}" data-rk="max" value="${st.max || 100}" placeholder="上限" style="height:21px;font-size:11px;" />
              </div>`;
            }
            const lMode = ch.layoutMode || "inline";
            const cellA1 = ch.cellRow != null && ch.cellCol != null ? toA1(Number(ch.cellRow), Number(ch.cellCol)) : "";
            return `
            <div style="border:1px solid var(--border-subtle);border-radius:4px;padding:5px;margin-bottom:5px;display:flex;flex-direction:column;gap:4px;">
              <div style="display:flex;align-items:center;gap:4px;">
                <input class="ctrl-input" data-rch="${idx}" data-rk="title" value="${ch.title || ""}" style="flex:1;height:22px;min-width:0;" />
                <select class="ctrl-select" data-rch="${idx}" data-rk="type" style="width:82px;height:22px;">${wTypeOpts}</select>
                <button class="btn btn-xs btn-ghost" data-rch-del="${idx}" style="color:var(--danger);">✕</button>
              </div>
              <div style="display:grid;grid-template-columns:1fr ${lMode === "inline" ? "70px" : "58px 54px"};gap:3px;">
                <select class="ctrl-select" data-rch="${idx}" data-rk="layoutMode" style="height:21px;font-size:11px;" title="排版层级">
                  <option value="inline" ${lMode === "inline" ? "selected" : ""}>嵌入单元格</option>
                  <option value="float_front" ${lMode === "float_front" ? "selected" : ""}>浮于上方</option>
                  <option value="float_back" ${lMode === "float_back" ? "selected" : ""}>沉于下方</option>
                </select>
                ${
                  lMode === "inline"
                    ? `<input class="ctrl-input mono" data-rch="${idx}" data-rk="anchorCell" value="${cellA1}" placeholder="如 C7" title="嵌入目标单元格(随单元格自动缩放)" style="height:21px;font-size:11px;" />`
                    : `<input type="number" class="ctrl-input mono" data-rch="${idx}" data-rk="w" value="${ch.w || 360}" min="160" max="1100" title="宽度(px)" style="height:21px;font-size:11px;" />
                       <input type="number" class="ctrl-input mono" data-rch="${idx}" data-rk="height" value="${ch.height || 220}" min="64" max="600" title="高度(px)" style="height:21px;font-size:11px;" />`
                }
              </div>
              <div style="display:grid;grid-template-columns:1fr ${lMode !== "inline" ? "52px 52px" : ""};gap:3px;">
                <select class="ctrl-select" data-rch="${idx}" data-rk="datasetCode" style="height:21px;font-size:11px;">${dsOpts}</select>
                ${lMode !== "inline" ? `<input type="number" class="ctrl-input mono" data-rch="${idx}" data-rk="x" value="${ch.x ?? 60}" title="X(px)" style="height:21px;font-size:11px;" />
                <input type="number" class="ctrl-input mono" data-rch="${idx}" data-rk="y" value="${ch.y ?? 48}" title="Y(px)" style="height:21px;font-size:11px;" />` : ""}
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:3px;">
                <input class="ctrl-input mono" data-rch="${idx}" data-rk="xField" value="${ch.xField || ""}" placeholder="xField" style="height:21px;font-size:11px;" />
                <input class="ctrl-input mono" data-rch="${idx}" data-rk="yField" value="${ch.yField || ""}" placeholder="yField" style="height:21px;font-size:11px;" />
                <input class="ctrl-input mono" data-rch="${idx}" data-rk="valueField" value="${ch.valueField || ch.yField || ""}" placeholder="valField" style="height:21px;font-size:11px;" />
              </div>
              ${extraRow}
            </div>`;
          }).join("") || `<div style="color:var(--text-tertiary);font-size:11.5px;">从工具栏「+ 可视化控件」插入</div>`}
        </div>
      </div>

      <div class="prop-section">
        <div class="prop-title">Web 在线填报 (Writeback)</div>
        <div class="prop-grid">
          <label>启用</label>
          <select class="ctrl-select" id="propWbEn">
            <option value="0" ${!(this.sheet.writeback && this.sheet.writeback.enabled) ? "selected" : ""}>OFF</option>
            <option value="1" ${this.sheet.writeback && this.sheet.writeback.enabled ? "selected" : ""}>ON</option>
          </select>
          <label>目标表</label>
          <input class="ctrl-input mono" id="propWbTable" value="${(this.sheet.writeback && this.sheet.writeback.table) || ""}" placeholder="budget_entries" />
          <label>主键列</label>
          <input class="ctrl-input mono" id="propWbPk" value="${(this.sheet.writeback && this.sheet.writeback.pkField) || "id"}" />
          <label>可填列</label>
          <input class="ctrl-input mono" id="propWbFields" value="${((this.sheet.writeback && this.sheet.writeback.editableFields) || []).join(",")}" placeholder="budget_amount,remark" />
          <label>高级规则</label>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn btn-xs" id="btnWbFieldRules">校验规则 (${Object.keys((this.sheet.writeback && this.sheet.writeback.fieldRules) || {}).length})</button>
            <button type="button" class="btn btn-xs" id="btnWbMasterDetail">主子表${this.sheet.writeback && this.sheet.writeback.detailTable ? " ●" : ""}</button>
          </div>
        </div>
      </div>
    `;

    document.getElementById("propCellFormat").addEventListener("change", (e) => {
      this.applyStyle({ format: e.target.value });
      this.renderInspector();
    });
    document.getElementById("propCustomFmt")?.addEventListener("change", (e) => {
      const v = e.target.value.trim();
      this.applyStyle({ format: v || "general" });
    });
    document.getElementById("propTextRotate")?.addEventListener("change", (e) => this.applyStyle({ textRotate: e.target.value || "" }));
    document.getElementById("propIndent")?.addEventListener("change", (e) => this.applyStyle({ indent: Math.max(0, Math.min(8, Number(e.target.value) || 0)) }));
    document.getElementById("propCellComment")?.addEventListener("change", (e) => {
      this.snapshot();
      this.sheet.cells = this.sheet.cells || {};
      const k = `${this.sel.r1},${this.sel.c1}`;
      const tc = this.sheet.cells[k] || { value: "", style: {} };
      const v = e.target.value.trim();
      if (v) tc.comment = v;
      else delete tc.comment;
      this.sheet.cells[k] = tc;
      this.renderGrid();
    });
    document.getElementById("propCellValOpts")?.addEventListener("change", (e) => {
      const opts = e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      this.snapshot();
      this.sheet.cells = this.sheet.cells || {};
      for (const box of this._allSelections()) {
        for (let rr = box.r1; rr <= box.r2; rr++) {
          for (let cc = box.c1; cc <= box.c2; cc++) {
            const k = `${rr},${cc}`;
            const tc = this.sheet.cells[k] || { value: "", style: {} };
            if (opts.length) tc.validation = { type: "list", options: opts };
            else delete tc.validation;
            this.sheet.cells[k] = tc;
          }
        }
      }
      this.renderGrid();
    });
    document.getElementById("propTabColor")?.addEventListener("change", (e) => {
      this.snapshot();
      this.sheet.tabColor = e.target.value;
      this.renderSheetTabs();
    });
    document.getElementById("btnClearTabColor")?.addEventListener("click", () => {
      this.snapshot();
      this.sheet.tabColor = "";
      this.renderSheetTabs();
      this.renderInspector();
    });
    document.getElementById("propPrintArea")?.addEventListener("change", (e) => {
      this.snapshot();
      this.sheet.printArea = e.target.value.trim().toUpperCase();
      this.renderGrid();
    });
    document.getElementById("btnUseSelPrintArea")?.addEventListener("click", () => {
      const { r1, c1, r2, c2 } = this.normSel;
      this.snapshot();
      this.sheet.printArea = `${toA1(r1, c1)}:${toA1(r2, c2)}`;
      this.renderGrid();
      this.renderInspector();
      showToast(`打印区域已设为 ${this.sheet.printArea}`, "ok");
    });
    document.getElementById("btnPropNamedRanges")?.addEventListener("click", () => this._openNamedRangesModal());
    document.getElementById("propHideZero").addEventListener("change", (e) => this.applyStyle({ hideZero: e.target.value === "1" }));
    document.getElementById("propDataBar").addEventListener("change", (e) => this.applyStyle({ dataBar: e.target.value === "1" }));
    document.getElementById("propIconSet").addEventListener("change", (e) => this.applyStyle({ iconSet: e.target.value || false }));
    document.getElementById("propDiagonal").addEventListener("change", (e) => this.applyStyle({ diagonal: e.target.value === "1" }));
    document.getElementById("propDictCode").addEventListener("change", (e) => this.applyStyle({ dictCode: e.target.value }));
    document.getElementById("propDrillRpt").addEventListener("change", (e) => this.applyStyle({ drillReportCode: e.target.value }));
    document.getElementById("propDrillParam").addEventListener("change", (e) => this.applyStyle({ drillParamName: e.target.value.trim() }));
    document.getElementById("propColW").addEventListener("change", (e) => {
      if (!this.sheet.colWidths) this.sheet.colWidths = {};
      this.sheet.colWidths[String(this.sel.c1)] = Math.max(40, Number(e.target.value) || 100);
      this.renderGrid();
    });
    document.getElementById("propRowH").addEventListener("change", (e) => {
      if (!this.sheet.rowHeights) this.sheet.rowHeights = {};
      this.sheet.rowHeights[String(this.sel.r1)] = Math.max(20, Number(e.target.value) || 26);
      this.renderGrid();
    });
    document.getElementById("propSubEn").addEventListener("change", (e) => { sub.enabled = e.target.value === "1"; });
    document.getElementById("propSubCols").addEventListener("change", (e) => {
      const map = {};
      e.target.value.split(",").forEach((seg) => {
        const [k, v] = seg.split(":").map((s) => s.trim());
        if (k && v) map[k] = v;
      });
      sub.aggregations = map;
    });

    document.getElementById("btnAddCf").addEventListener("click", () => {
      const a1 = toA1(this.sel.r1, this.sel.c1);
      cfs.push({ range: `${a1}:${a1}`, operator: "lt", value: 25, color: "#DC2626", bg: "#FEE2E2" });
      this.renderInspector();
    });
    box.querySelectorAll("[data-cf]").forEach((el) => {
      el.addEventListener("change", () => { cfs[Number(el.dataset.cf)][el.dataset.k] = el.value; });
    });
    box.querySelectorAll("[data-cf-row]").forEach((chk) => {
      chk.addEventListener("change", () => { cfs[Number(chk.dataset.cfRow)].wholeRow = chk.checked; });
    });
    box.querySelectorAll("[data-cf-del]").forEach((btn) => {
      btn.addEventListener("click", () => { cfs.splice(Number(btn.dataset.cfDel), 1); this.renderInspector(); });
    });

    // 查询条件配置增删改
    document.getElementById("btnAddRptParam")?.addEventListener("click", () => {
      this.snapshot();
      this.report.config.params = this.report.config.params || [];
      this.report.config.params.push({ name: `p${this.report.config.params.length + 1}`, label: "筛选条件", type: "text", default: "", options: [], dictCode: "" });
      this.renderInspector();
    });
    box.querySelectorAll("[data-rp]").forEach((el) => {
      el.addEventListener("change", () => {
        const p = (this.report.config.params || [])[Number(el.dataset.rp)];
        if (!p) return;
        const k = el.dataset.k;
        p[k] = k === "options" ? el.value.split(",").map((s) => s.trim()).filter(Boolean) : el.value.trim();
      });
    });
    box.querySelectorAll("[data-rp-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.snapshot();
        (this.report.config.params || []).splice(Number(btn.dataset.rpDel), 1);
        this.renderInspector();
      });
    });

    // 主子表循环块 & 条件隐藏行
    document.getElementById("btnAddLoopBlk")?.addEventListener("click", () => {
      this.snapshot();
      this.sheet.loopBlocks = this.sheet.loopBlocks || [];
      const { r1, r2 } = this.normSel;
      this.sheet.loopBlocks.push({ startRow: r1, endRow: Math.max(r1, r2), datasetCode: (this.ctx.getDatasets()[0] || {}).code || "" });
      this.renderInspector();
    });
    box.querySelectorAll("[data-lb]").forEach((el) => {
      el.addEventListener("change", () => {
        const lb = (this.sheet.loopBlocks || [])[Number(el.dataset.lb)];
        if (!lb) return;
        const k = el.dataset.k;
        lb[k] = k === "datasetCode" ? el.value : Number(el.value) || 0;
      });
    });
    box.querySelectorAll("[data-lb-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.snapshot();
        (this.sheet.loopBlocks || []).splice(Number(btn.dataset.lbDel), 1);
        this.renderInspector();
      });
    });

    document.getElementById("btnAddHideRule")?.addEventListener("click", () => {
      this.snapshot();
      this.sheet.rowHideRules = this.sheet.rowHideRules || [];
      this.sheet.rowHideRules.push({ col: this.sel.c1, operator: "eq", value: "0" });
      this.renderInspector();
    });
    box.querySelectorAll("[data-hr]").forEach((el) => {
      el.addEventListener("change", () => {
        const hr = (this.sheet.rowHideRules || [])[Number(el.dataset.hr)];
        if (!hr) return;
        const k = el.dataset.k;
        hr[k] = k === "col" ? Number(el.value) || 0 : el.value;
      });
    });
    box.querySelectorAll("[data-hr-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.snapshot();
        (this.sheet.rowHideRules || []).splice(Number(btn.dataset.hrDel), 1);
        this.renderInspector();
      });
    });

    document.getElementById("propPrintPaper").addEventListener("change", (e) => { pc.paper = e.target.value; this.renderGrid(); });
    document.getElementById("propPrintOrient").addEventListener("change", (e) => { pc.orientation = e.target.value; this.renderGrid(); });
    document.getElementById("propPrintMargin").addEventListener("change", (e) => { pc.marginMm = Number(e.target.value) || 10; });
    document.getElementById("propPrintBreak").addEventListener("change", (e) => { pc.showPageBreak = e.target.value === "1"; this.renderGrid(); });
    document.getElementById("propFixedRows").addEventListener("change", (e) => { pc.fixedRowsPerPage = Math.max(0, Number(e.target.value) || 0); });
    document.getElementById("propPageSubtotal")?.addEventListener("change", (e) => { this.sheet.pageSubtotal = e.target.value === "1"; });
    document.getElementById("propRepeatHdr")?.addEventListener("change", (e) => { this.sheet.repeatHeaderRows = Math.max(0, Number(e.target.value) || 0); });
    document.getElementById("propRepeatFtr")?.addEventListener("change", (e) => { this.sheet.repeatFooterRows = Math.max(0, Number(e.target.value) || 0); });
    document.getElementById("propOffXmm")?.addEventListener("change", (e) => { this.report.config.printConfig.offsetXmm = Number(e.target.value) || 0; });
    document.getElementById("propOffYmm")?.addEventListener("change", (e) => { this.report.config.printConfig.offsetYmm = Number(e.target.value) || 0; });
    document.getElementById("propFitWidth")?.addEventListener("change", (e) => { pc.fitToWidth = e.target.value === "1"; });
    document.getElementById("btnRptRefreshWidgets")?.addEventListener("click", () => {
      if (this._dsCache) this._dsCache.clear();
      this.renderGrid();
      this.renderLiveWidgetsPreview();
      showToast(t("act.refresh"), "ok");
    });
    document.getElementById("propPrintCols").addEventListener("change", (e) => { pc.columns = Number(e.target.value) || 1; });
    document.getElementById("propWatermark").addEventListener("change", (e) => { pc.watermarkText = e.target.value.trim(); });
    document.getElementById("propPrintBg").addEventListener("change", (e) => { pc.bgImageUrl = e.target.value.trim(); });

    box.querySelectorAll("[data-rch]").forEach((el) => {
      el.addEventListener("change", () => {
        const ch = (this.sheet.charts || [])[Number(el.dataset.rch)];
        if (!ch) return;
        const k = el.dataset.rk;
        if (k === "anchorCell") {
          const pos = fromA1(el.value);
          if (pos) {
            const master = this._resolveMasterCell(pos.r, pos.c);
            ch.cellRow = master.r;
            ch.cellCol = master.c;
          }
        } else if (["height", "span", "w", "x", "y"].includes(k)) {
          ch[k] = Number(el.value) || 0;
        } else {
          ch[k] = el.value.trim();
        }
        if (k === "layoutMode" && ch.layoutMode === "inline" && (ch.cellRow == null || ch.cellCol == null)) {
          const master = this._resolveMasterCell(this.normSel.r1, this.normSel.c1);
          ch.cellRow = master.r;
          ch.cellCol = master.c;
        }
        if (k === "datasetCode") {
          const ds = this.ctx.getDatasets().find((d) => d.code === ch.datasetCode);
          if (ds?.fields?.length) {
            const smart = pickSmartDatasetFields(ds, ch.type);
            ch.xField = smart.xField;
            ch.yField = smart.yField;
            ch.valueField = smart.valueField;
            ch.columns = ds.fields.slice(0, 6);
          }
          this.renderInspector();
        } else if (k === "type" || k === "layoutMode") {
          this.renderInspector();
        }
        this.renderGrid();
        this.renderLiveWidgetsPreview();
      });
    });
    box.querySelectorAll("[data-rch-st]").forEach((el) => {
      el.addEventListener("change", () => {
        const ch = (this.sheet.charts || [])[Number(el.dataset.rchSt)];
        if (!ch) return;
        ch.style = ch.style || {};
        const k = el.dataset.rk;
        ch.style[k] = k === "max" ? Number(el.value) || 100 : el.value;
        this.renderGrid();
        this.renderLiveWidgetsPreview();
      });
    });
    box.querySelectorAll("[data-rch-pick-img]").forEach((btn) => {
      btn.addEventListener("click", () => {
        box.querySelector(`[data-rch-img-file="${btn.dataset.rchPickImg}"]`)?.click();
      });
    });
    box.querySelectorAll("[data-rch-img-tx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._startSheetWidgetInlineEdit(Number(btn.dataset.rchImgTx));
      });
    });
    box.querySelectorAll("[data-rch-img-file]").forEach((inp) => {
      inp.addEventListener("change", (ev) => {
        const f = ev.target.files?.[0];
        const ch = (this.sheet.charts || [])[Number(inp.dataset.rchImgFile)];
        if (!f || !ch) return;
        if (f.size > 8 * 1024 * 1024) { showToast("图片超过 8MB，请压缩后再加载", "err"); ev.target.value = ""; return; }
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = String(reader.result || "");
          if (!dataUrl.startsWith("data:image/")) return;
          this.snapshot();
          ch.style = ch.style || {};
          ch.style.url = dataUrl;
          delete ch.style.naturalWidth;
          delete ch.style.naturalHeight;
          await this._applySheetImageBoxSize(ch);
          this.renderGrid();
          this.renderLiveWidgetsPreview();
          this.renderInspector();
          showToast(`已加载本地图片 ${f.name}`, "ok");
        };
        reader.readAsDataURL(f);
        ev.target.value = "";
      });
    });
    box.querySelectorAll("[data-rch-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.snapshot();
        (this.sheet.charts || []).splice(Number(btn.dataset.rchDel), 1);
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      });
    });

    const syncWb = () => {
      const prev = this.sheet.writeback || {};
      const en = document.getElementById("propWbEn").value === "1";
      this.sheet.writeback = {
        ...prev,
        enabled: en,
        table: document.getElementById("propWbTable").value.trim(),
        pkField: document.getElementById("propWbPk").value.trim() || "id",
        editableFields: document.getElementById("propWbFields").value.split(",").map((s) => s.trim()).filter(Boolean),
      };
    };
    ["propWbEn", "propWbTable", "propWbPk", "propWbFields"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", syncWb);
    });
    document.getElementById("btnWbFieldRules")?.addEventListener("click", () => {
      syncWb();
      const wb = this.sheet.writeback;
      const flds = wb.editableFields || [];
      if (!flds.length) { showToast("请先在「可填列」填写至少一个字段名", "info"); return; }
      const fr = (wb.fieldRules = wb.fieldRules || {});
      const dicts = this.ctx.getDictionaries ? this.ctx.getDictionaries() : [];
      this.ctx.openModal(
        "填报字段控件与校验规则",
        `<div class="table-wrap" style="max-height:300px;border:1px solid var(--border-subtle);">
          <table class="data-table meta-inline-table">
            <thead><tr><th>字段</th><th style="width:42px;">必填</th><th style="width:94px;">控件类型</th><th style="width:64px;">最小</th><th style="width:64px;">最大</th><th style="width:106px;">正则校验</th><th style="width:96px;">下拉字典</th></tr></thead>
            <tbody id="wbFrBody">
              ${flds.map((f) => {
                const r = fr[f] || {};
                const it = r.inputType || "";
                return `<tr data-wb-f="${f}">
                  <td class="mono">${f}</td>
                  <td style="text-align:center;"><input type="checkbox" data-fk="required" ${r.required ? "checked" : ""} /></td>
                  <td class="meta-cell-edit"><select data-fk="inputType">
                    <option value="" ${it === "" ? "selected" : ""}>文本</option>
                    <option value="date" ${it === "date" ? "selected" : ""}>日期</option>
                    <option value="file" ${it === "file" ? "selected" : ""}>附件上传</option>
                    <option value="image" ${it === "image" ? "selected" : ""}>图片上传</option>
                    <option value="region_cascade" ${it === "region_cascade" ? "selected" : ""}>省市区级联</option>
                  </select></td>
                  <td class="meta-cell-edit"><input type="number" data-fk="min" value="${r.min ?? ""}" placeholder="—" /></td>
                  <td class="meta-cell-edit"><input type="number" data-fk="max" value="${r.max ?? ""}" placeholder="—" /></td>
                  <td class="meta-cell-edit"><input type="text" class="mono" data-fk="pattern" value="${String(r.pattern ?? "").replace(/"/g, "&quot;")}" placeholder="^\\d+$" /></td>
                  <td class="meta-cell-edit"><select data-fk="dictCode"><option value="">—</option>${dicts.map((d) => `<option value="${d.code}" ${r.dictCode === d.code ? "selected" : ""}>${d.name}</option>`).join("")}</select></td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlWbFrOk">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlWbFrOk")?.addEventListener("click", () => {
        const nextRules = {};
        document.querySelectorAll("#wbFrBody tr[data-wb-f]").forEach((tr) => {
          const f = tr.dataset.wbF;
          const req = tr.querySelector('[data-fk="required"]')?.checked || false;
          const inpT = tr.querySelector('[data-fk="inputType"]')?.value || "";
          const mn = tr.querySelector('[data-fk="min"]')?.value;
          const mx = tr.querySelector('[data-fk="max"]')?.value;
          const pat = tr.querySelector('[data-fk="pattern"]')?.value?.trim() || "";
          const dc = tr.querySelector('[data-fk="dictCode"]')?.value || "";
          if (req || inpT || mn !== "" || mx !== "" || pat || dc) {
            nextRules[f] = {
              required: req,
              ...(inpT ? { inputType: inpT } : {}),
              ...(mn !== "" ? { min: Number(mn) } : {}),
              ...(mx !== "" ? { max: Number(mx) } : {}),
              ...(pat ? { pattern: pat } : {}),
              ...(dc ? { dictCode: dc } : {}),
            };
          }
        });
        wb.fieldRules = nextRules;
        this.ctx.closeModal();
        this.renderInspector();
        showToast("已更新填报校验规则", "ok");
      });
    });
    document.getElementById("btnWbMasterDetail")?.addEventListener("click", () => {
      syncWb();
      const wb = this.sheet.writeback;
      this.ctx.openModal(
        "主子表联动单事务填报配置",
        `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>关联子表</label><input class="ctrl-input mono" id="wbDetTbl" value="${wb.detailTable || ""}" placeholder="如 md_items（留空关闭）" />
          <label>子表外键列</label><input class="ctrl-input mono" id="wbDetFk" value="${wb.detailFkField || ""}" placeholder="如 order_id" />
          <label>子表可填列</label><input class="ctrl-input mono" id="wbDetFlds" value="${(wb.detailFields || []).join(",")}" placeholder="sku,qty,amount" />
        </div>`,
        `<button class="btn" id="mdlCancel">${t("act.cancel")}</button><button class="btn btn-primary" id="mdlWbMdOk">${t("act.confirm")}</button>`
      );
      document.getElementById("mdlCancel")?.addEventListener("click", this.ctx.closeModal);
      document.getElementById("mdlWbMdOk")?.addEventListener("click", () => {
        wb.detailTable = document.getElementById("wbDetTbl").value.trim();
        wb.detailFkField = document.getElementById("wbDetFk").value.trim();
        wb.detailFields = document.getElementById("wbDetFlds").value.split(",").map((s) => s.trim()).filter(Boolean);
        this.ctx.closeModal();
        this.renderInspector();
        showToast(wb.detailTable ? `已配置主子表联动 -> ${wb.detailTable}` : "已关闭主子表联动", "ok");
      });
    });
  }

  /** 智能自动填充柄（支持右/左/下/上四向填充，公式自动偏移、等差数列、日期递增、周期序列与文本尾部编号递增） */
  autoFillTo(origin, targetR, targetC, axis = null) {
    if (!this.sheet) return;
    const outDown = targetR > origin.r2;
    const outUp = targetR < origin.r1;
    const outRight = targetC > origin.c2;
    const outLeft = targetC < origin.c1;
    if (!outDown && !outUp && !outRight && !outLeft) return;

    let dir = axis;
    if (!dir) {
      const dv = outDown ? targetR - origin.r2 : (outUp ? origin.r1 - targetR : 0);
      const dh = outRight ? targetC - origin.c2 : (outLeft ? origin.c1 - targetC : 0);
      dir = dh >= dv ? "h" : "v";
    }
    this.snapshot();
    if (!this.sheet.cells) this.sheet.cells = {};

    const CYCLES = [
      ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
      ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"],
      ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"],
      ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
      ["Q1", "Q2", "Q3", "Q4"],
    ];

    // 根据同一列/行的原始序列 sampleArr 计算第 stepIdx 步（正向 >=1，反向 <=-1）填充值
    const computeNextVal = (sampleArr, stepIdx, dRow, dCol) => {
      const n = sampleArr.length;
      const baseIdx = ((stepIdx > 0 ? stepIdx - 1 : n + (stepIdx % n)) % n + n) % n;
      const baseRaw = sampleArr[baseIdx];
      // 1) 公式：按步长相对平移引用（水平改列标，垂直改行号，$ 绝对引用保持锁定）
      if (typeof baseRaw === "string" && baseRaw.startsWith("=")) {
        return this._shiftFormulaRefs(baseRaw, dRow, dCol);
      }
      // 2) 多格等差数列（全部为数字且 >=2 格）
      const nums = sampleArr.map((x) => (x !== "" && x !== null && Number.isFinite(Number(x)) ? Number(x) : NaN));
      if (nums.every((x) => Number.isFinite(x))) {
        const anchor = stepIdx > 0 ? nums[n - 1] : nums[0];
        const diff = n >= 2 ? (nums[n - 1] - nums[n - 2]) : 1;
        return Math.round((anchor + diff * stepIdx) * 100000) / 100000;
      }
      const edgeStr = String(stepIdx > 0 ? sampleArr[n - 1] : sampleArr[0] ?? "").trim();
      // 3) ISO 日期 YYYY-MM-DD 按天递增/递减
      const dateRe = /^(\d{4})-(\d{2})-(\d{2})$/;
      if (dateRe.test(edgeStr)) {
        const parseD = (s) => {
          const m = dateRe.exec(s);
          return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
        };
        const tEdge = parseD(edgeStr);
        let dayDiff = 1;
        if (n >= 2 && dateRe.test(String(sampleArr[n - 2] ?? "").trim()) && dateRe.test(String(sampleArr[n - 1] ?? "").trim())) {
          dayDiff = Math.round((parseD(String(sampleArr[n - 1]).trim()) - parseD(String(sampleArr[n - 2]).trim())) / 86400000) || 1;
        }
        const dt = new Date(tEdge + dayDiff * stepIdx * 86400000);
        const y = dt.getUTCFullYear();
        const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
        const da = String(dt.getUTCDate()).padStart(2, "0");
        return `${y}-${mo}-${da}`;
      }
      // 4) 周期序列（周一..周日 / 1月..12月 / Q1..Q4 等）
      for (const cyc of CYCLES) {
        const idx = cyc.indexOf(edgeStr);
        if (idx >= 0) return cyc[((idx + stepIdx) % cyc.length + cyc.length) % cyc.length];
      }
      // 5) 文本尾部数字编号递增（保留前导零宽度，如 A-01 -> A-02）
      const mTail = /^(.*?)(\d+)$/.exec(edgeStr);
      if (mTail) {
        const pfx = mTail[1];
        const width = mTail[2].length;
        const num = Math.max(0, Number(mTail[2]) + stepIdx);
        return `${pfx}${String(num).padStart(width, "0")}`;
      }
      return baseRaw;
    };

    if (dir === "v" && outDown) {
      const spanR = origin.r2 - origin.r1 + 1;
      for (let c = origin.c1; c <= origin.c2; c++) {
        const colSamples = [];
        for (let rr = origin.r1; rr <= origin.r2; rr++) colSamples.push(this.getCell(rr, c).value ?? "");
        for (let r = origin.r2 + 1; r <= targetR; r++) {
          const stepIdx = r - origin.r2;
          const srcR = origin.r1 + ((r - origin.r1) % spanR);
          const base = this.getCell(srcR, c);
          const v = computeNextVal(colSamples, stepIdx, r - srcR, 0);
          this.sheet.cells[`${r},${c}`] = { value: v, style: JSON.parse(JSON.stringify(base.style || {})) };
        }
      }
      this.sel = { r1: origin.r1, c1: origin.c1, r2: targetR, c2: origin.c2 };
    } else if (dir === "v" && outUp) {
      const spanR = origin.r2 - origin.r1 + 1;
      for (let c = origin.c1; c <= origin.c2; c++) {
        const colSamples = [];
        for (let rr = origin.r1; rr <= origin.r2; rr++) colSamples.push(this.getCell(rr, c).value ?? "");
        for (let r = origin.r1 - 1; r >= targetR; r--) {
          const stepIdx = r - origin.r1; // 负值
          const offset = ((r - origin.r1) % spanR + spanR) % spanR;
          const srcR = origin.r1 + offset;
          const base = this.getCell(srcR, c);
          const v = computeNextVal(colSamples, stepIdx, r - srcR, 0);
          this.sheet.cells[`${r},${c}`] = { value: v, style: JSON.parse(JSON.stringify(base.style || {})) };
        }
      }
      this.sel = { r1: targetR, c1: origin.c1, r2: origin.r2, c2: origin.c2 };
    } else if (dir === "h" && outRight) {
      const spanC = origin.c2 - origin.c1 + 1;
      for (let r = origin.r1; r <= origin.r2; r++) {
        const rowSamples = [];
        for (let cc = origin.c1; cc <= origin.c2; cc++) rowSamples.push(this.getCell(r, cc).value ?? "");
        for (let c = origin.c2 + 1; c <= targetC; c++) {
          const stepIdx = c - origin.c2;
          const srcC = origin.c1 + ((c - origin.c1) % spanC);
          const base = this.getCell(r, srcC);
          const v = computeNextVal(rowSamples, stepIdx, 0, c - srcC);
          this.sheet.cells[`${r},${c}`] = { value: v, style: JSON.parse(JSON.stringify(base.style || {})) };
        }
      }
      this.sel = { r1: origin.r1, c1: origin.c1, r2: origin.r2, c2: targetC };
    } else if (dir === "h" && outLeft) {
      const spanC = origin.c2 - origin.c1 + 1;
      for (let r = origin.r1; r <= origin.r2; r++) {
        const rowSamples = [];
        for (let cc = origin.c1; cc <= origin.c2; cc++) rowSamples.push(this.getCell(r, cc).value ?? "");
        for (let c = origin.c1 - 1; c >= targetC; c--) {
          const stepIdx = c - origin.c1; // 负值
          const offset = ((c - origin.c1) % spanC + spanC) % spanC;
          const srcC = origin.c1 + offset;
          const base = this.getCell(r, srcC);
          const v = computeNextVal(rowSamples, stepIdx, 0, c - srcC);
          this.sheet.cells[`${r},${c}`] = { value: v, style: JSON.parse(JSON.stringify(base.style || {})) };
        }
      }
      this.sel = { r1: origin.r1, c1: targetC, r2: origin.r2, c2: origin.c2 };
    }
    this.renderAll();
  }

  /** 逐项查找匹配单元格（step: 0 刷新计数，1 下一个，-1 上一个，"all" 跨工作簿展开全部命中列表） */
  findInSheet(step = 1) {
    const statEl = document.getElementById("rptFindStat");
    const listEl = document.getElementById("rptFindAllList");
    const matchCase = Boolean(document.getElementById("chkRptFindCase")?.checked);
    const rawQ = (document.getElementById("rptFindInput")?.value || "").trim();
    const q = matchCase ? rawQ : rawQ.toLowerCase();
    const isMatch = (val) => (matchCase ? val.includes(q) : val.toLowerCase().includes(q));
    if (!this.sheet || !q) {
      this._findHits = [];
      this._findIdx = -1;
      if (statEl) statEl.textContent = "";
      if (listEl) {
        listEl.style.display = "none";
        listEl.innerHTML = "";
      }
      return;
    }
    if (step === "all") {
      const sheets = this.report?.config?.sheets || [this.sheet];
      const allHits = [];
      sheets.forEach((sh, sIdx) => {
        if (sh.hidden) return;
        const cells = sh.cells || {};
        Object.entries(cells).forEach(([k, cell]) => {
          const val = String(cell?.value ?? "");
          if (!val || !val.toLowerCase().includes(q)) return;
          const [rStr, cStr] = k.split(",");
          const r = Number(rStr);
          const c = Number(cStr);
          if (Number.isFinite(r) && Number.isFinite(c)) {
            allHits.push({ sIdx, sheetName: sh.name || `Sheet${sIdx + 1}`, r, c, val });
          }
        });
      });
      allHits.sort((a, b) => a.sIdx - b.sIdx || a.r - b.r || a.c - b.c);
      if (statEl) statEl.textContent = allHits.length ? `${allHits.length} 处` : "0 / 0";
      if (listEl) {
        if (!allHits.length) {
          listEl.style.display = "none";
          listEl.innerHTML = "";
        } else {
          const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
          listEl.style.display = "block";
          listEl.innerHTML = allHits.slice(0, 200).map((h, i) => `
            <button type="button" class="rpt-find-all-row" data-fa-idx="${i}">
              <span class="mono" style="color:var(--accent);font-weight:600;">${esc(h.sheetName)}!${toA1(h.r, h.c)}</span>
              <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--text-secondary);">${esc(h.val.slice(0, 48))}</span>
            </button>`).join("");
          listEl.querySelectorAll("[data-fa-idx]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const h = allHits[Number(btn.dataset.faIdx)];
              if (!h) return;
              if (this.activeSheetIdx !== h.sIdx) this.activeSheetIdx = h.sIdx;
              this.sel = { r1: h.r, c1: h.c, r2: h.r, c2: h.c };
              this.extraSelections = [];
              this.renderAll();
              const td = document.querySelector(`#rptGridViewport td[data-r="${h.r}"][data-c="${h.c}"]`);
              td?.scrollIntoView({ block: "nearest", inline: "nearest" });
            });
          });
        }
      }
      return;
    }
    if (listEl && listEl.style.display !== "none" && step === 0) {
      listEl.style.display = "none";
      listEl.innerHTML = "";
    }
    const hits = [];
    const rows = this.sheet.rows || 0;
    const cols = this.sheet.cols || 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const val = String((this.sheet.cells || {})[`${r},${c}`]?.value ?? "");
        if (isMatch(val)) hits.push({ r, c });
      }
    }
    this._findHits = hits;
    if (!hits.length) {
      this._findIdx = -1;
      if (statEl) statEl.textContent = "0 / 0";
      return;
    }
    if (step === 0) this._findIdx = 0;
    else this._findIdx = ((this._findIdx ?? -1) + step + hits.length) % hits.length;
    const target = hits[this._findIdx];
    if (statEl) statEl.textContent = `${this._findIdx + 1} / ${hits.length}`;
    this.sel = { r1: target.r, c1: target.c, r2: target.r, c2: target.c };
    this.renderGrid();
    this.syncSelectionUI();
    this.renderInspector();
    const td = document.querySelector(`#rptGridViewport td[data-r="${target.r}"][data-c="${target.c}"]`);
    td?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  replaceOneInSheet() {
    if (!this.sheet || !this.sheet.cells) return;
    const findTxt = document.getElementById("rptFindInput")?.value || "";
    const repTxt = document.getElementById("rptReplaceInput")?.value || "";
    if (!findTxt) return;
    const matchCase = Boolean(document.getElementById("chkRptFindCase")?.checked);
    if (!this._findHits?.length || this._findIdx < 0) this.findInSheet(0);
    const target = this._findHits?.[this._findIdx];
    if (!target) { showToast("未找到可替换的匹配单元格", "info"); return; }
    if (this._isCellProtectedLocked(target.r, target.c)) {
      showToast("当前匹配单元格已锁定保护，已跳过", "warn");
      this.findInSheet(1);
      return;
    }
    const cell = this.sheet.cells[`${target.r},${target.c}`];
    if (cell && typeof cell.value === "string") {
      this.snapshot();
      if (matchCase) {
        cell.value = cell.value.replace(findTxt, repTxt);
      } else {
        const re = new RegExp(findTxt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        cell.value = cell.value.replace(re, repTxt);
      }
      this.renderGrid();
      this.syncSelectionUI();
    }
    this.findInSheet(1);
  }

  replaceInSheet() {
    if (!this.sheet || !this.sheet.cells) return;
    const findTxt = document.getElementById("rptFindInput").value;
    const repTxt = document.getElementById("rptReplaceInput").value;
    if (!findTxt) return;
    const matchCase = Boolean(document.getElementById("chkRptFindCase")?.checked);
    const reAll = matchCase ? null : new RegExp(findTxt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    this.snapshot();
    let count = 0;
    let skipped = 0;
    Object.entries(this.sheet.cells).forEach(([k, cell]) => {
      if (typeof cell?.value !== "string") return;
      const hit = matchCase ? cell.value.includes(findTxt) : cell.value.toLowerCase().includes(findTxt.toLowerCase());
      if (!hit) return;
      const [r, c] = k.split(",").map(Number);
      if (this._isCellProtectedLocked(r, c)) { skipped++; return; }
      cell.value = matchCase ? cell.value.replaceAll(findTxt, repTxt) : cell.value.replace(reAll, repTxt);
      count++;
    });
    showToast(skipped ? `已替换 ${count} 格（跳过 ${skipped} 个锁定格）` : `已替换 ${count} 格`, "ok");
    this.renderAll();
  }

  addEmbeddedChart(widgetType = "bar") {
    if (!this.sheet) return;
    this.snapshot();
    const rawType = String(widgetType || "bar");
    const shapeTypeFromPick = rawType.startsWith("shape:") ? rawType.slice(6) : "";
    const normType = shapeTypeFromPick ? "shape" : rawType;
    const dsList = this.ctx.getDatasets();
    const meta = SHARED_BI_WIDGET_TYPES.find((w) => w.type === normType) || SHARED_BI_WIDGET_TYPES[0];
    const ds = normType === "shape" ? null : pickDefaultDatasetForWidget(dsList, normType);
    const fields = (ds && ds.fields) || [];
    const smart = pickSmartDatasetFields(ds, normType);
    if (!Array.isArray(this.sheet.charts)) this.sheet.charts = [];
    const style = getDefaultWidgetStyle(rawType);
    if (normType === "shape") {
      style.shapeType = shapeTypeFromPick || style.shapeType || "rect";
      style.bg = style.bg || "#EFF6FF";
      style.borderColor = style.borderColor || "#2563EB";
      style.color = style.color || "#1E3A8A";
    }
    const displayLabel = shapeTypeFromPick ? getShapeMeta(shapeTypeFromPick).name : (t(meta.labelKey) || meta.fallback);
    widgetType = normType;

    // 默认直接嵌入当前选中单元格（如框选了多格且未合并，自动合并选区并铺满嵌入）
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 > r1 || c2 > c1) {
      const existsMerge = (this.sheet.merges || []).some((m) => m.r1 === r1 && m.c1 === c1 && m.r2 === r2 && m.c2 === c2);
      if (!existsMerge) {
        this.sheet.merges = (this.sheet.merges || []).filter((m) => m.r2 < r1 || m.r1 > r2 || m.c2 < c1 || m.c1 > c2);
        this.sheet.merges.push({ r1, c1, r2, c2 });
      }
    }
    const master = this._resolveMasterCell(r1, c1);
    this.sheet.rowHeights = this.sheet.rowHeights || {};
    if (!master.isMerged) {
      if (Number(this.sheet.rowHeights[String(master.r)] || 26) < 120) {
        this.sheet.rowHeights[String(master.r)] = Math.min(240, Math.max(150, Number(meta.height || 160)));
      }
    } else if (master.merge) {
      let totalH = 0;
      for (let rr = master.merge.r1; rr <= master.merge.r2; rr++) {
        totalH += Number(this.sheet.rowHeights[String(rr)] || 26);
      }
      if (totalH < 100) {
        const lastR = master.merge.r2;
        this.sheet.rowHeights[String(lastR)] = Number(this.sheet.rowHeights[String(lastR)] || 26) + (120 - totalH);
      }
    }

    this._removeInlineWidgetsAtCell(master.r, master.c);
    this.sheet.charts.push({
      id: `rc_${Date.now().toString(36)}`,
      type: widgetType,
      title: `${displayLabel}${ds && meta.needsData ? ` · ${ds.name}` : ""}`,
      layoutMode: "inline",
      cellRow: master.r,
      cellCol: master.c,
      x: 60,
      y: 48,
      w: 360,
      height: meta.height || 220,
      span: ["map", "table", "marquee", "iframe"].includes(widgetType) ? 2 : 1,
      datasetCode: meta.needsData && ds ? ds.code : "",
      xField: smart.xField,
      yField: smart.yField,
      valueField: smart.valueField,
      columns: fields.slice(0, 6),
      style,
    });
    this.renderGrid();
    this.renderLiveWidgetsPreview();
    this.renderInspector();
    showToast(`+ ${t(meta.labelKey) || meta.fallback} → ${toA1(master.r, master.c)}`, "ok");
  }

  /* ==================== V5.8 青出于蓝高级功能：表格美化 / 透视表向导 / 公式审核 / 自动筛选 / 行分组 / 拆合表 ==================== */

  _fillArithmeticSeries() {
    if (!this.sheet) return;
    const { r1, c1, r2, c2 } = this.normSel;
    openQuickFormModal({
      title: "等差序列填充",
      fields: [
        { name: "start", label: "序列初值", type: "number", value: String(this.getCell(r1, c1).value || "1"), step: "any" },
        { name: "step", label: "等差步长", type: "number", value: "1", step: "any" },
      ],
      onConfirm: (vals) => {
        const startN = Number(vals.start) || 0;
        const stepN = Number(vals.step) || 1;
        this.snapshot();
        this.sheet.cells = this.sheet.cells || {};
        let idx = 0;
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            const cur = this.sheet.cells[`${r},${c}`] || { value: "", style: {} };
            cur.value = Math.round((startN + stepN * idx) * 10000) / 10000;
            this.sheet.cells[`${r},${c}`] = cur;
            idx++;
          }
        }
        this.renderAll();
        showToast(`已生成 ${idx} 格等差序列`, "ok");
      },
    });
  }

  /** 多套商务/财务表格美化弹窗（6 套主题色卡 + 标题行/汇总行/斑马纹/首列/末列开关） */
  _openTableBeautifyModal() {
    if (!this.sheet) return;
    const old = document.getElementById("rptBeautifyModal");
    if (old) old.remove();
    const THEMES = [
      { id: "blue", name: "商务深蓝", hdrBg: "#1E3A8A", hdrFg: "#FFFFFF", zebra: "#EFF6FF", totBg: "#DBEAFE", bdr: "#93C5FD" },
      { id: "emerald", name: "翡翠财务绿", hdrBg: "#047857", hdrFg: "#FFFFFF", zebra: "#ECFDF5", totBg: "#D1FAE5", bdr: "#6EE7B7" },
      { id: "crimson", name: "政务红头", hdrBg: "#B91C1C", hdrFg: "#FFFFFF", zebra: "#FEF2F2", totBg: "#FEE2E2", bdr: "#FCA5A5" },
      { id: "amber", name: "金融鎏金", hdrBg: "#B45309", hdrFg: "#FFFFFF", zebra: "#FFFBEB", totBg: "#FEF3C7", bdr: "#FCD34D" },
      { id: "slate", name: "极简深灰", hdrBg: "#334155", hdrFg: "#FFFFFF", zebra: "#F8FAFC", totBg: "#E2E8F0", bdr: "#CBD5E1" },
      { id: "threeline", name: "学术三线表", hdrBg: "#FFFFFF", hdrFg: "#0F172A", zebra: "#FFFFFF", totBg: "#FFFFFF", bdr: "#0F172A", threeLine: true },
    ];
    let picked = THEMES[0].id;
    const mask = document.createElement("div");
    mask.id = "rptBeautifyModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:450px;max-width:94vw;">
        <div class="modal-head"><h3>表格美化与主题配色</h3><button type="button" class="btn btn-xs btn-ghost" id="btClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;">
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;">
            ${THEMES.map((th, i) => `
              <div class="rpt-theme-card ${i === 0 ? "active" : ""}" data-tid="${th.id}">
                <div style="height:14px;background:${th.hdrBg};border-radius:2px 2px 0 0;${th.threeLine ? "border-top:2px solid #0F172A;border-bottom:1px solid #0F172A;" : ""}"></div>
                <div style="height:9px;background:${th.zebra};border-left:1px solid ${th.bdr};border-right:1px solid ${th.bdr};"></div>
                <div style="height:9px;background:${th.totBg};border-bottom:${th.threeLine ? "2px solid #0F172A" : `1px solid ${th.bdr}`};"></div>
                <div style="font-size:11px;font-weight:600;text-align:center;margin-top:4px;">${th.name}</div>
              </div>`).join("")}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:12px;margin-bottom:10px;">
            <label><input type="checkbox" id="btHdr" checked /> 标题行</label>
            <label><input type="checkbox" id="btZebra" checked /> 镶边行(斑马纹)</label>
            <label><input type="checkbox" id="btTotal" /> 汇总行(双底线)</label>
            <label><input type="checkbox" id="btFirstCol" /> 首列加粗</label>
            <label><input type="checkbox" id="btLastCol" /> 末列加粗</label>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="btn btn-xs" id="btCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="btApply">套用到选区</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#btClose").onclick = close;
    mask.querySelector("#btCancel").onclick = close;
    mask.querySelectorAll(".rpt-theme-card").forEach((c) => {
      c.onclick = () => {
        picked = c.dataset.tid;
        mask.querySelectorAll(".rpt-theme-card").forEach((x) => x.classList.toggle("active", x === c));
      };
    });
    mask.querySelector("#btApply").onclick = () => {
      const th = THEMES.find((x) => x.id === picked) || THEMES[0];
      const useHdr = mask.querySelector("#btHdr").checked;
      const useZebra = mask.querySelector("#btZebra").checked;
      const useTot = mask.querySelector("#btTotal").checked;
      const useFirst = mask.querySelector("#btFirstCol").checked;
      const useLast = mask.querySelector("#btLastCol").checked;
      let { r1, c1, r2, c2 } = this.normSel;
      if (r1 === r2 && c1 === c2) {
        // 单格时自动检测整表数据边界
        let mr = 0, mc = 0;
        Object.keys(this.sheet.cells || {}).forEach((k) => {
          const [rr, cc] = k.split(",").map(Number);
          if (String(this.sheet.cells[k]?.value ?? "").trim() !== "") { mr = Math.max(mr, rr); mc = Math.max(mc, cc); }
        });
        if (mr > 0 || mc > 0) { r1 = 0; c1 = 0; r2 = mr; c2 = mc; }
      }
      this.snapshot();
      this.sheet.cells = this.sheet.cells || {};
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          const k = `${r},${c}`;
          const cell = this.sheet.cells[k] || { value: "", style: {} };
          const st = { ...(cell.style || {}) };
          delete st.borderTop; delete st.borderBottom; delete st.borderLeft; delete st.borderRight;
          if (th.threeLine) {
            st.border = false;
            st.bg = "";
            if (useHdr && r === r1) { st.borderTop = "thick"; st.borderBottom = "thin"; st.bold = true; st.align = "center"; st.color = th.hdrFg; }
            if (r === r2) { st.borderBottom = "thick"; if (useTot) st.bold = true; }
          } else {
            st.border = true;
            st.borderColor = th.bdr;
            if (useHdr && r === r1) { st.bg = th.hdrBg; st.color = th.hdrFg; st.bold = true; st.align = "center"; }
            else if (useTot && r === r2 && r2 > r1) { st.bg = th.totBg; st.bold = true; st.borderBottom = "double"; }
            else if (useZebra && (r - r1) % 2 === 1) { st.bg = th.zebra; }
            else { delete st.bg; }
          }
          if (useFirst && c === c1) st.bold = true;
          if (useLast && c === c2) st.bold = true;
          cell.style = st;
          this.sheet.cells[k] = cell;
        }
      }
      close();
      this.renderAll();
      showToast(`已套用「${th.name}」美化主题`, "ok");
    };
  }

  /** 青出于蓝：一键数据透视 / 交叉表生成向导（自动编排 group + across + SUM 模板） */
  _openPivotWizardModal() {
    if (!this.sheet) return;
    const dsList = this.ctx.getDatasets() || [];
    if (!dsList.length) { showToast("暂无可用数据集，请先在数据中心配置", "info"); return; }
    const old = document.getElementById("rptPivotModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptPivotModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:92vw;">
        <div class="modal-head"><h3>一键生成数据透视 / 交叉表</h3><button type="button" class="btn btn-xs btn-ghost" id="pvClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;">
          <div class="prop-grid" style="gap:6px;">
            <label>数据源</label>
            <select class="ctrl-select" id="pvDs">${dsList.map((d) => `<option value="${d.code}">${d.name} (${d.code})</option>`).join("")}</select>
            <label>行分组维度</label>
            <select class="ctrl-select" id="pvRow"></select>
            <label>列交叉维度</label>
            <select class="ctrl-select" id="pvCol"></select>
            <label>汇总指标值</label>
            <select class="ctrl-select" id="pvVal"></select>
            <label>放置位置</label>
            <select class="ctrl-select" id="pvTarget">
              <option value="new_sheet">新建透视工作表</option>
              <option value="cur_sheet">覆盖当前工作表</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:12px;">
            <button type="button" class="btn btn-xs" id="pvCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="pvOk">生成透视表</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#pvClose").onclick = close;
    mask.querySelector("#pvCancel").onclick = close;

    const fillFields = () => {
      const ds = dsList.find((d) => d.code === mask.querySelector("#pvDs").value) || dsList[0];
      const flds = ds?.fields || [];
      const opts = flds.map((f) => `<option value="${f}">${f}</option>`).join("");
      mask.querySelector("#pvRow").innerHTML = opts;
      mask.querySelector("#pvCol").innerHTML = `<option value="">（无列交叉，仅纵向分组）</option>${opts}`;
      mask.querySelector("#pvVal").innerHTML = opts;
      if (flds.length >= 2) mask.querySelector("#pvCol").value = flds[1];
      if (flds.length >= 3) mask.querySelector("#pvVal").value = flds[flds.length - 1];
      else if (flds.length >= 2) mask.querySelector("#pvVal").value = flds[1];
    };
    mask.querySelector("#pvDs").onchange = fillFields;
    fillFields();

    mask.querySelector("#pvOk").onclick = () => {
      const dsCode = mask.querySelector("#pvDs").value;
      const ds = dsList.find((d) => d.code === dsCode);
      const rowF = mask.querySelector("#pvRow").value;
      const colF = mask.querySelector("#pvCol").value;
      const valF = mask.querySelector("#pvVal").value;
      if (!dsCode || !rowF || !valF) return;
      this.snapshot();
      const targetNew = mask.querySelector("#pvTarget").value === "new_sheet";
      let sh = this.sheet;
      if (targetNew) {
        sh = { name: `透视_${(ds?.name || dsCode).slice(0, 14)}`, rows: 14, cols: 8, colWidths: { "0": 130, "1": 120, "2": 110 }, rowHeights: { "0": 34, "1": 28 }, freeze: { row: 2, col: 1 }, merges: [], conditionalFormats: [], cells: {} };
        this.report.config.sheets.push(sh);
        this.activeSheetIdx = this.report.config.sheets.length - 1;
      } else {
        sh.cells = {};
        sh.merges = [];
      }
      if (!this.report.config.datasetCodes) this.report.config.datasetCodes = [];
      if (!this.report.config.datasetCodes.includes(dsCode)) this.report.config.datasetCodes.push(dsCode);
      const titleSpan = colF ? 2 : 1;
      sh.merges = [{ r1: 0, c1: 0, r2: 0, c2: titleSpan }];
      sh.cells["0,0"] = { value: `${ds?.name || dsCode} · 动态交叉透视表`, style: { bold: true, fontSize: 15, align: "center", bg: "#1E3A8A", color: "#FFFFFF", border: true } };
      if (colF) {
        sh.cells["1,0"] = { value: `${rowF}\\${colF}`, style: { bold: true, diagonal: true, bg: "#EFF6FF", color: "#1E3A8A", border: true, align: "center" } };
        sh.cells["1,1"] = { value: `#{${dsCode}.across(${colF})}`, style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", border: true, align: "center" } };
        sh.cells["1,2"] = { value: "行合计", style: { bold: true, bg: "#DBEAFE", color: "#1E3A8A", border: true, align: "center" } };
        sh.cells["2,0"] = { value: `#{${dsCode}.group(${rowF})}`, style: { bold: true, bg: "#F8FAFC", border: true, align: "center" } };
        sh.cells["2,1"] = { value: `#{${dsCode}.${valF}}`, style: { border: true, align: "right", format: "number2" } };
        sh.cells["2,2"] = { value: "=SUM(B3:B3)", style: { bold: true, bg: "#F8FAFC", border: true, align: "right", format: "number2" } };
        sh.cells["3,0"] = { value: "总计", style: { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double", align: "center" } };
        sh.cells["3,1"] = { value: "=SUM(B3:B3)", style: { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double", align: "right", format: "number2" } };
        sh.cells["3,2"] = { value: "=SUM(C3:C3)", style: { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double", align: "right", format: "number2" } };
      } else {
        sh.cells["1,0"] = { value: rowF, style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", border: true, align: "center" } };
        sh.cells["1,1"] = { value: valF, style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", border: true, align: "right" } };
        sh.cells["2,0"] = { value: `#{${dsCode}.group(${rowF})}`, style: { bold: true, border: true, align: "center" } };
        sh.cells["2,1"] = { value: `#{${dsCode}.${valF}}`, style: { border: true, align: "right", format: "number2" } };
        sh.cells["3,0"] = { value: "合计", style: { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double", align: "center" } };
        sh.cells["3,1"] = { value: "=SUM(B3:B3)", style: { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double", align: "right", format: "number2" } };
      }
      close();
      this.renderAll();
      showToast("已生成动态透视表模板，点击「运行预览」查看实时聚合结果", "ok");
    };
  }

  /** 插入浮动文本框或红色业务印章标注 */
  _insertFloatingTextboxOrStamp() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "插入文本框 / 业务印章",
      fields: [
        {
          name: "kind",
          label: "标注类型",
          type: "select",
          value: "textbox",
          options: [
            { value: "textbox", label: "浮动文本框" },
            { value: "stamp", label: "业务红色印章" },
          ],
        },
        { name: "text", label: "显示文字", type: "textarea", rows: 2, value: "备注说明：本表数据按月度口径统计", placeholder: "输入标注文字" },
      ],
      onRender: (mask) => {
        const kSel = mask.querySelector('[data-qfm-key="kind"]');
        const tInp = mask.querySelector('[data-qfm-key="text"]');
        kSel?.addEventListener("change", () => {
          if (!tInp) return;
          if (kSel.value === "stamp" && tInp.value.startsWith("备注说明")) tInp.value = "已审核";
          else if (kSel.value === "textbox" && tInp.value === "已审核") tInp.value = "备注说明：本表数据按月度口径统计";
        });
      },
      onConfirm: (vals) => {
        const isStamp = vals.kind === "stamp";
        const text = String(vals.text || "").trim() || (isStamp ? "已审核" : "文本框");
        this.snapshot();
        this.sheet.charts = this.sheet.charts || [];
        this.sheet.charts.push({
          id: `tb_${Date.now().toString(36)}`,
          type: isStamp ? "stamp" : "textbox",
          title: isStamp ? "印章" : "文本框",
          layoutMode: "float_front",
          x: 120,
          y: 60,
          w: isStamp ? 160 : 260,
          height: isStamp ? 72 : 90,
          style: { text, bg: "#FEF9C3", color: isStamp ? "#DC2626" : "#1E293B", borderColor: isStamp ? "#DC2626" : "#F59E0B" },
        });
        this.renderAll();
        showToast(isStamp ? "已插入业务印章（可自由拖动缩放）" : "已插入浮动文本框（可点击直编与拖动）", "ok");
      },
    });
  }

  /** 可搜索分类 fx 函数向导弹窗 */
  _openFormulaWizardModal() {
    if (!this.sheet) return;
    const old = document.getElementById("rptFnWizardModal");
    if (old) old.remove();
    const { r1, c1 } = this.normSel;
    const colL = colToLetters(c1);
    const upRng = r1 > 0 ? `${colL}1:${colL}${r1}` : "A1:A10";
    const CATALOG = [
      { cat: "统计", fn: "SUM", tpl: `=SUM(${upRng})`, desc: "求区域内数值总和" },
      { cat: "统计", fn: "AVERAGE", tpl: `=AVERAGE(${upRng})`, desc: "求算术平均值" },
      { cat: "统计", fn: "COUNT", tpl: `=COUNT(${upRng})`, desc: "统计数值单元格个数" },
      { cat: "统计", fn: "MAX / MIN", tpl: `=MAX(${upRng})`, desc: "求最大值或最小值" },
      { cat: "统计", fn: "MEDIAN", tpl: `=MEDIAN(${upRng})`, desc: "求中位数" },
      { cat: "统计", fn: "STDEV", tpl: `=STDEV(${upRng})`, desc: "样本标准差" },
      { cat: "统计", fn: "RANK", tpl: `=RANK(${colL}${r1 + 1}, ${upRng})`, desc: "计算数值排名" },
      { cat: "统计", fn: "SUBTOTAL", tpl: `=SUBTOTAL(9, ${upRng})`, desc: "分类汇总（9=求和）" },
      { cat: "统计", fn: "SUMPRODUCT", tpl: "=SUMPRODUCT(B2:B10, C2:C10)", desc: "多列乘积求和" },
      { cat: "条件逻辑", fn: "IF", tpl: '=IF(A2>0, "达标", "待改善")', desc: "条件分支判断" },
      { cat: "条件逻辑", fn: "AND / OR", tpl: "=AND(A2>0, B2>0)", desc: "多条件逻辑与 / 或" },
      { cat: "条件逻辑", fn: "SUMIF", tpl: '=SUMIF(A2:A10, "华东*", B2:B10)', desc: "单条件求和（支持 * ? 通配符）" },
      { cat: "条件逻辑", fn: "COUNTIFS", tpl: '=COUNTIFS(A2:A10, "华东", B2:B10, ">100")', desc: "多条件计数" },
      { cat: "条件逻辑", fn: "IFERROR", tpl: "=IFERROR(B2/C2, 0)", desc: "防除零与错误兜底" },
      { cat: "查找跨表", fn: "XLOOKUP", tpl: '=XLOOKUP(A2, Sheet2!A2:A20, Sheet2!B2:B20, "未找到")', desc: "跨 Sheet 双向精确查找" },
      { cat: "查找跨表", fn: "VLOOKUP", tpl: "=VLOOKUP(A2, A2:D10, 3, 0)", desc: "首列纵向查找" },
      { cat: "查找跨表", fn: "INDEX/MATCH", tpl: "=INDEX(B2:B20, MATCH(A2, A2:A20, 0))", desc: "灵活行列索引匹配" },
      { cat: "财务业务", fn: "RMBUPPER", tpl: `=RMBUPPER(${r1 > 0 ? toA1(r1 - 1, c1) : "A1"})`, desc: "金额转中文财务人民币大写" },
      { cat: "财务业务", fn: "YOY", tpl: "=YOY(B2, C2)", desc: "同比增长率 (%)" },
      { cat: "财务业务", fn: "MOM", tpl: "=MOM(B2, C2)", desc: "环比增长率 (%)" },
      { cat: "财务业务", fn: "PREV", tpl: "=PREV(B3)", desc: "上一行同列值" },
      { cat: "财务业务", fn: "GROWTH", tpl: "=GROWTH(B3, PREV(B3))", desc: "安全增长率 (%)" },
      { cat: "财务业务", fn: "PCT_OF", tpl: "=PCT_OF(B2, SUM(B2:B10))", desc: "安全占比 (%)" },
      { cat: "财务业务", fn: "ROWCOLOR", tpl: `=ROWCOLOR(A${r1 + 1}, '#B91C1C', '#FEE2E2')`, desc: "按条件整行动态染色" },
      { cat: "文本日期", fn: "TEXT", tpl: '=TEXT(B2, "0.0\\"万元\\"")', desc: "按自定义格式转文本" },
      { cat: "文本日期", fn: "TEXTJOIN", tpl: '=TEXTJOIN("、", TRUE, A2:A5)', desc: "忽略空值按分隔符拼接文本" },
      { cat: "文本日期", fn: "SUBSTITUTE", tpl: '=SUBSTITUTE(A2, "旧", "新")', desc: "替换指定子串" },
      { cat: "文本日期", fn: "DATEDIF", tpl: '=DATEDIF(A2, B2, "M")', desc: "计算两日期间隔(Y/M/D)" },
      { cat: "文本日期", fn: "EDATE / EOMONTH", tpl: "=EOMONTH(A2, 0)", desc: "月偏移日期 / 月末日期" },
    ];
    const cats = ["全部", "统计", "条件逻辑", "查找跨表", "财务业务", "文本日期"];
    let curCat = "全部";
    const mask = document.createElement("div");
    mask.id = "rptFnWizardModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:520px;max-width:94vw;">
        <div class="modal-head"><h3>插入函数向导 (fx)</h3><button type="button" class="btn btn-xs btn-ghost" id="fwClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;">
          <div style="display:flex;gap:6px;margin-bottom:8px;">
            <input class="ctrl-input" id="fwSearch" placeholder="搜索函数名或中文用途（如 求和 / 查找 / 大写）..." style="flex:1;" />
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;" id="fwCats">
            ${cats.map((c, i) => `<button type="button" class="btn btn-xs ${i === 0 ? "btn-primary" : ""}" data-fcat="${c}">${c}</button>`).join("")}
          </div>
          <div id="fwList" style="max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;"></div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#fwClose").onclick = close;
    const renderList = () => {
      const q = (mask.querySelector("#fwSearch").value || "").trim().toLowerCase();
      const rows = CATALOG.filter((x) => (curCat === "全部" || x.cat === curCat) && (!q || x.fn.toLowerCase().includes(q) || x.desc.toLowerCase().includes(q)));
      mask.querySelector("#fwList").innerHTML = rows.map((x, idx) => `
        <button type="button" class="rib-pop-item" data-ftpl="${x.tpl.replace(/"/g, "&quot;")}" style="border:1px solid var(--border-subtle);padding:6px 8px;">
          <span class="mono" style="font-weight:700;color:var(--accent);min-width:110px;">${x.fn}</span>
          <span style="flex:1;color:var(--text-secondary);font-size:11.5px;">${x.desc}</span>
          <span class="mono" style="font-size:10.5px;color:var(--text-tertiary);">${x.cat}</span>
        </button>`).join("") || `<div style="color:var(--text-tertiary);font-size:12px;padding:12px;text-align:center;">无匹配函数</div>`;
      mask.querySelectorAll("[data-ftpl]").forEach((b) => {
        b.onclick = () => {
          this.snapshot();
          this.setCellValue(r1, c1, b.dataset.ftpl);
          close();
          this.renderGrid();
          this.syncSelectionUI();
          const fi = document.getElementById("rptFormulaInput");
          if (fi) { fi.focus(); fi.setSelectionRange(fi.value.length, fi.value.length); }
        };
      });
    };
    mask.querySelector("#fwSearch").oninput = renderList;
    mask.querySelectorAll("[data-fcat]").forEach((b) => {
      b.onclick = () => {
        curCat = b.dataset.fcat;
        mask.querySelectorAll("[data-fcat]").forEach((x) => x.classList.toggle("btn-primary", x === b));
        renderList();
      };
    });
    renderList();
    mask.querySelector("#fwSearch").focus();
  }

  /** 公式审核：追踪当前格公式引用的来源单元格 */
  _traceFormulaPrecedents() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const expr = String(this.getCell(r1, c1).value ?? "");
    if (!expr.startsWith("=")) { showToast("当前单元格不含公式", "info"); return; }
    const links = [];
    const re = /(?<![A-Za-z0-9_!])(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)/gi;
    let m;
    while ((m = re.exec(expr)) !== null) {
      const [p1s] = m[1].replace(/\$/g, "").toUpperCase().split(":");
      const p = fromA1(p1s);
      if (p) links.push({ from: p, to: { r: r1, c: c1 }, color: "#2563EB" });
    }
    if (!links.length) { showToast("未发现本表引用来源（可能是跨 Sheet 引用或常量公式）", "info"); return; }
    this._traceArrows = { mode: "precedents", links };
    this.renderGrid();
    showToast(`已标出 ${links.length} 条引用来源箭头`, "ok");
  }

  /** 公式审核：追踪依赖当前格的下游公式单元格 */
  _traceFormulaDependents() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const links = [];
    const re = /(?<![A-Za-z0-9_!])(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)/gi;
    Object.entries(this.sheet.cells || {}).forEach(([k, cell]) => {
      const val = String(cell?.value ?? "");
      if (!val.startsWith("=")) return;
      const [rr, cc] = k.split(",").map(Number);
      let hit = false;
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(val)) !== null) {
        const [aS, bS] = m[1].replace(/\$/g, "").toUpperCase().split(":");
        const a = fromA1(aS);
        const b = bS ? fromA1(bS) : a;
        if (a && b && r1 >= Math.min(a.r, b.r) && r1 <= Math.max(a.r, b.r) && c1 >= Math.min(a.c, b.c) && c1 <= Math.max(a.c, b.c)) {
          hit = true; break;
        }
      }
      if (hit) links.push({ from: { r: r1, c: c1 }, to: { r: rr, c: cc }, color: "#059669" });
    });
    if (!links.length) { showToast(`当前单元格 ${toA1(r1, c1)} 未被本表其他公式引用`, "info"); return; }
    this._traceArrows = { mode: "dependents", links };
    this.renderGrid();
    showToast(`已标出 ${links.length} 个下游从属公式箭头`, "ok");
  }

  _renderTraceArrowsSvg(vp) {
    const stage = vp.querySelector(".rpt-grid-stage");
    if (!stage || !this._traceArrows?.links?.length) return;
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "rpt-trace-svg");
    svg.innerHTML = `<defs>
      <marker id="rptArrBlue" markerWidth="8" markerHeight="8" refX="7" refY="3.5" orient="auto"><path d="M0,0 L8,3.5 L0,7 Z" fill="#2563EB"/></marker>
      <marker id="rptArrGreen" markerWidth="8" markerHeight="8" refX="7" refY="3.5" orient="auto"><path d="M0,0 L8,3.5 L0,7 Z" fill="#059669"/></marker>
    </defs>`;
    this._traceArrows.links.forEach((lk) => {
      const td1 = stage.querySelector(`td.grid-cell[data-r="${lk.from.r}"][data-c="${lk.from.c}"]`);
      const td2 = stage.querySelector(`td.grid-cell[data-r="${lk.to.r}"][data-c="${lk.to.c}"]`);
      if (!td1 || !td2) return;
      const x1 = td1.offsetLeft + td1.offsetWidth / 2;
      const y1 = td1.offsetTop + td1.offsetHeight / 2;
      const x2 = td2.offsetLeft + td2.offsetWidth / 2;
      const y2 = td2.offsetTop + td2.offsetHeight / 2;
      const line = document.createElementNS(svgNS, "line");
      line.setAttribute("x1", String(x1));
      line.setAttribute("y1", String(y1));
      line.setAttribute("x2", String(x2));
      line.setAttribute("y2", String(y2));
      line.setAttribute("stroke", lk.color);
      line.setAttribute("stroke-width", "1.8");
      line.setAttribute("marker-end", lk.color === "#059669" ? "url(#rptArrGreen)" : "url(#rptArrBlue)");
      svg.appendChild(line);
      const dot = document.createElementNS(svgNS, "circle");
      dot.setAttribute("cx", String(x1));
      dot.setAttribute("cy", String(y1));
      dot.setAttribute("r", "3.2");
      dot.setAttribute("fill", lk.color);
      svg.appendChild(dot);
    });
    stage.appendChild(svg);
  }

  /** 分页预览水印（在每页区域中心叠印淡蓝 第 1 页 / 第 2 页） */
  _renderPageBreakWatermarks(vp, breakRow, breakCol) {
    const stage = vp.querySelector(".rpt-grid-stage");
    const tbl = stage?.querySelector("table.excel-grid");
    if (!stage || !tbl) return;
    const layer = document.createElement("div");
    layer.className = "rpt-pb-watermark-layer";
    const pageW = breakCol >= 0 ? (stage.querySelector(`td.grid-cell[data-r="0"][data-c="${breakCol}"]`)?.offsetLeft + stage.querySelector(`td.grid-cell[data-r="0"][data-c="${breakCol}"]`)?.offsetWidth || 720) : tbl.offsetWidth;
    const pageH = breakRow >= 0 ? (stage.querySelector(`td.grid-cell[data-r="${breakRow}"][data-c="0"]`)?.offsetTop + stage.querySelector(`td.grid-cell[data-r="${breakRow}"][data-c="0"]`)?.offsetHeight || 600) : tbl.offsetHeight;
    const colsP = Math.max(1, Math.ceil(tbl.offsetWidth / Math.max(240, pageW)));
    const rowsP = Math.max(1, Math.ceil(tbl.offsetHeight / Math.max(200, pageH)));
    let pNo = 1;
    for (let pr = 0; pr < rowsP; pr++) {
      for (let pc = 0; pc < colsP; pc++) {
        const tag = document.createElement("div");
        tag.className = "rpt-pb-page-tag";
        tag.textContent = `第 ${pNo++} 页`;
        tag.style.left = `${Math.round(pc * pageW + Math.min(pageW, tbl.offsetWidth - pc * pageW) * 0.4)}px`;
        tag.style.top = `${Math.round(pr * pageH + Math.min(pageH, tbl.offsetHeight - pr * pageH) * 0.4)}px`;
        layer.appendChild(tag);
      }
    }
    stage.appendChild(layer);
  }

  /**
   * 借鉴 Excel 透视计数 / Pandas value_counts：统计选区分类频次并按降序一键生成「频次统计」新工作表（含动态占比公式与合计行）
   */
  _buildValueCountsSheet() {
    if (!this.sheet || !this.report?.config?.sheets) return null;
    let { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) {
      r1 = 0;
      r2 = Math.max(0, (this.sheet.rows || 14) - 1);
    }
    const freq = new Map();
    let totalCount = 0;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const key = String(raw).trim();
        if (!key) continue;
        freq.set(key, (freq.get(key) || 0) + 1);
        totalCount++;
      }
    }
    if (!freq.size) {
      showToast("当前选区无有效分类数据可供频次统计", "info");
      return null;
    }
    const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
    const sheets = this.report.config.sheets;
    this.snapshot("生成分类频次统计新表");
    let name = "频次统计";
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `频次统计${seq++}`;

    const totalRowIdx = sorted.length + 1; // 0=表头, 1..N=分类, N+1=合计
    const totalCellAbs = `$B$${totalRowIdx + 1}`;
    const outCells = {
      "0,0": { value: "分类项", style: { bold: true, bg: "#EFF6FF", border: true, align: "left" } },
      "0,1": { value: "出现频次", style: { bold: true, bg: "#EFF6FF", border: true, align: "right" } },
      "0,2": { value: "占比 (%)", style: { bold: true, bg: "#EFF6FF", border: true, align: "right" } },
    };
    sorted.forEach(([k, cnt], idx) => {
      const r = idx + 1;
      outCells[`${r},0`] = { value: k, style: { border: true, align: "left" } };
      outCells[`${r},1`] = { value: cnt, style: { border: true, align: "right" } };
      outCells[`${r},2`] = { value: `=B${r + 1}/${totalCellAbs}`, style: { border: true, align: "right", format: "percent_ratio" } };
    });
    const totSt = { bold: true, bg: "#F1F5F9", border: true, borderBottom: "double" };
    outCells[`${totalRowIdx},0`] = { value: "合计", style: { ...totSt, align: "center" } };
    outCells[`${totalRowIdx},1`] = { value: `=SUM(B2:B${totalRowIdx})`, style: { ...totSt, align: "right" } };
    outCells[`${totalRowIdx},2`] = { value: `=SUM(C2:C${totalRowIdx})`, style: { ...totSt, align: "right", format: "percent_ratio" } };

    sheets.push({
      name,
      rows: totalRowIdx + 3,
      cols: 6,
      colWidths: { 0: 180, 1: 110, 2: 110 },
      rowHeights: {},
      merges: [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: totalRowIdx, c2: 2 };
    this.renderAll?.();
    showToast(`已生成「${name}」（共 ${sorted.length} 个分类、${totalCount} 条记录）`, "ok");
    return { sheetName: name, categories: sorted.length, totalCount };
  }

  /**
   * 选区首尾两列（或两行）一键互换整列/整行位置（含值、样式、批注与列宽/行高）
   * @param {"col"|"row"} axis
   */
  _swapEdgeColsOrRows(axis = "col") {
    if (!this.sheet) return false;
    const { r1, c1, r2, c2 } = this.normSel;
    const isCol = axis !== "row";
    if (isCol ? c2 <= c1 : r2 <= r1) {
      showToast(isCol ? "请先横跨选中至少 2 列再执行首尾列对调" : "请先纵跨选中至少 2 行再执行首尾行对调", "info");
      return false;
    }
    const merges = this.sheet.merges || [];
    const conflict = isCol
      ? merges.some((m) => (m.c1 <= c1 && m.c2 >= c1) || (m.c1 <= c2 && m.c2 >= c2))
      : merges.some((m) => (m.r1 <= r1 && m.r2 >= r1) || (m.r1 <= r2 && m.r2 >= r2));
    if (conflict) {
      showToast("涉及的列/行包含合并单元格，请先拆分后再对调", "warn");
      return false;
    }

    this.snapshot(isCol ? `互换 ${colToLetters(c1)} 列与 ${colToLetters(c2)} 列` : `互换第 ${r1 + 1} 行与第 ${r2 + 1} 行`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    if (isCol) {
      const totalR = Math.max(1, Number(this.sheet.rows || 14));
      for (let r = 0; r < totalR; r++) {
        const k1 = `${r},${c1}`;
        const k2 = `${r},${c2}`;
        const v1 = cells[k1];
        const v2 = cells[k2];
        if (v2 !== undefined) cells[k1] = v2; else delete cells[k1];
        if (v1 !== undefined) cells[k2] = v1; else delete cells[k2];
      }
      if (this.sheet.colWidths) {
        const w1 = this.sheet.colWidths[c1];
        const w2 = this.sheet.colWidths[c2];
        if (w2 !== undefined) this.sheet.colWidths[c1] = w2; else delete this.sheet.colWidths[c1];
        if (w1 !== undefined) this.sheet.colWidths[c2] = w1; else delete this.sheet.colWidths[c2];
      }
    } else {
      const totalC = Math.max(1, Number(this.sheet.cols || 10));
      for (let c = 0; c < totalC; c++) {
        const k1 = `${r1},${c}`;
        const k2 = `${r2},${c}`;
        const v1 = cells[k1];
        const v2 = cells[k2];
        if (v2 !== undefined) cells[k1] = v2; else delete cells[k1];
        if (v1 !== undefined) cells[k2] = v1; else delete cells[k2];
      }
      if (this.sheet.rowHeights) {
        const h1 = this.sheet.rowHeights[r1];
        const h2 = this.sheet.rowHeights[r2];
        if (h2 !== undefined) this.sheet.rowHeights[r1] = h2; else delete this.sheet.rowHeights[r1];
        if (h1 !== undefined) this.sheet.rowHeights[r2] = h1; else delete this.sheet.rowHeights[r2];
      }
    }
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(isCol ? `已互换 ${colToLetters(c1)} 列与 ${colToLetters(c2)} 列` : `已互换第 ${r1 + 1} 行与第 ${r2 + 1} 行`, "ok");
    return true;
  }

  /**
   * 借鉴 Excel 数据→删除重复值 (Remove Duplicates)：
   * 按选区全部列或首列识别重复行，保留首次出现行并紧凑上移下方全部行（单步撤销）
   */
  _removeDuplicateRowsInSelection(opts = {}) {
    if (!this.sheet) return { ok: false, reason: "no_sheet", removedCount: 0, keptCount: 0 };
    const hasHeader = opts.hasHeader !== false;
    const keyMode = opts.keyMode === "first" ? "first" : "all";
    const caseSensitive = Boolean(opts.caseSensitive);
    const totalRows = Math.max(1, Number(this.sheet.rows || 14));
    const totalCols = Math.max(1, Number(this.sheet.cols || 10));
    const cells = (this.sheet.cells = this.sheet.cells || {});

    let { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) {
      // 单格选区时自动扩展至当前工作表全部非空数据范围
      let maxR = 0; let maxC = 0;
      Object.entries(cells).forEach(([k, v]) => {
        if (v?.value === undefined || v?.value === null || String(v.value).trim() === "") return;
        const [rr, cc] = k.split(",").map(Number);
        if (rr > maxR) maxR = rr;
        if (cc > maxC) maxC = cc;
      });
      r1 = 0; c1 = 0; r2 = maxR; c2 = maxC;
    }
    const startRow = hasHeader ? r1 + 1 : r1;
    if (startRow > r2) {
      showToast("数据行不足，无需删除重复项", "info");
      return { ok: false, reason: "too_few_rows", removedCount: 0, keptCount: 0 };
    }
    const merges = Array.isArray(this.sheet.merges) ? this.sheet.merges : [];
    const hasMergeConflict = merges.some((m) => Number(m.r1) <= r2 && Number(m.r2) >= startRow);
    if (hasMergeConflict) {
      showToast("选区行范围包含合并单元格，请先拆分后再执行去重", "warn");
      return { ok: false, reason: "merge_conflict", removedCount: 0, keptCount: 0 };
    }

    const keyCols = keyMode === "first" ? [c1] : Array.from({ length: c2 - c1 + 1 }, (_, i) => c1 + i);
    const seen = new Set();
    const dupRowSet = new Set();
    let keptCount = 0;
    for (let r = startRow; r <= r2; r++) {
      const parts = keyCols.map((c) => {
        const raw = cells[`${r},${c}`]?.value;
        const s = raw === undefined || raw === null ? "" : String(raw).trim();
        return caseSensitive ? s : s.toLowerCase();
      });
      // 全空行不视为重复记录
      if (parts.every((p) => p === "")) continue;
      const sig = JSON.stringify(parts);
      if (seen.has(sig)) dupRowSet.add(r);
      else { seen.add(sig); keptCount++; }
    }
    if (!dupRowSet.size) {
      showToast("未发现重复数据行", "info");
      return { ok: true, removedCount: 0, keptCount };
    }

    this.snapshot(`删除重复行 (${dupRowSet.size} 行)`);
    const rowShiftMap = new Map();
    let nextR = 0;
    for (let r = 0; r < totalRows; r++) {
      if (dupRowSet.has(r)) continue;
      rowShiftMap.set(r, nextR++);
    }
    const nextCells = {};
    Object.entries(cells).forEach(([k, v]) => {
      const [rr, cc] = k.split(",").map(Number);
      if (!rowShiftMap.has(rr)) return;
      nextCells[`${rowShiftMap.get(rr)},${cc}`] = v;
    });
    this.sheet.cells = nextCells;
    if (this.sheet.rowHeights && typeof this.sheet.rowHeights === "object") {
      const nextRh = {};
      Object.entries(this.sheet.rowHeights).forEach(([rk, hv]) => {
        const rn = Number(rk);
        if (rowShiftMap.has(rn)) nextRh[rowShiftMap.get(rn)] = hv;
      });
      this.sheet.rowHeights = nextRh;
    }
    if (merges.length) {
      this.sheet.merges = merges
        .filter((m) => rowShiftMap.has(Number(m.r1)) && rowShiftMap.has(Number(m.r2)))
        .map((m) => ({ ...m, r1: rowShiftMap.get(Number(m.r1)), r2: rowShiftMap.get(Number(m.r2)) }));
    }
    this.sheet.rows = Math.max(1, nextR);
    this.sel = { r1, c1, r2: Math.max(r1, r2 - dupRowSet.size), c2 };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已删除 ${dupRowSet.size} 条重复行，保留 ${keptCount} 条唯一记录`, "ok");
    return { ok: true, removedCount: dupRowSet.size, keptCount };
  }

  /** 打开 Excel 风格「删除重复行」紧凑确认弹窗 */
  _openRemoveDuplicatesModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetRemoveDupsModal");
    if (old) old.remove();
    const { r1, c1, r2, c2 } = this.normSel;
    const rangeTxt = r1 === r2 && c1 === c2
      ? "整表数据区"
      : `${colToLetters(c1)}${r1 + 1}:${colToLetters(c2)}${r2 + 1}`;
    const mask = document.createElement("div");
    mask.id = "sheetRemoveDupsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>删除重复行 <span class="mono" style="font-size:11.5px;color:var(--text-tertiary);">(${rangeTxt})</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="srdClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:74px;color:var(--text-secondary);">判定依据</label>
            <select class="ctrl-select" id="srdKeyMode" style="flex:1;">
              <option value="all">选区全部列完全相同</option>
              <option value="first">仅按选区首列 (${colToLetters(c1)} 列) 去重</option>
            </select>
          </div>
          <div style="display:flex;gap:14px;padding-left:82px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="srdHasHdr" checked />跳过首行表头</label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="srdCase" />区分大小写</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="srdCancel">取消</button>
          <button type="button" class="btn btn-xs btn-danger" id="srdRun">确认删除重复行</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#srdClose").onclick = close;
    mask.querySelector("#srdCancel").onclick = close;
    mask.querySelector("#srdCancel").focus();
    mask.querySelector("#srdRun").onclick = () => {
      this._removeDuplicateRowsInSelection({
        hasHeader: mask.querySelector("#srdHasHdr").checked,
        keyMode: mask.querySelector("#srdKeyMode").value,
        caseSensitive: mask.querySelector("#srdCase").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Excel Spreadsheet Compare：逐格比对两张工作表的单元格值/公式差异
   */
  _compareSheets(idxA = 0, idxB = 1) {
    const sheets = this.report?.config?.sheets || [];
    const sA = sheets[idxA];
    const sB = sheets[idxB];
    if (!sA || !sB || idxA === idxB) return null;
    const cA = sA.cells || {};
    const cB = sB.cells || {};
    const keys = new Set([...Object.keys(cA), ...Object.keys(cB)]);
    const coords = [...keys]
      .map((k) => {
        const [r, c] = k.split(",").map(Number);
        return { k, r, c };
      })
      .filter((x) => Number.isFinite(x.r) && Number.isFinite(x.c))
      .sort((a, b) => a.r - b.r || a.c - b.c);

    const diffs = [];
    let modified = 0; let onlyA = 0; let onlyB = 0;
    const normVal = (cell) => {
      if (!cell || cell.value === undefined || cell.value === null) return "";
      return String(cell.value);
    };
    coords.forEach(({ k, r, c }) => {
      const va = normVal(cA[k]);
      const vb = normVal(cB[k]);
      if (va === vb) return;
      let kind = "modified";
      if (va !== "" && vb === "") { kind = "only_a"; onlyA++; }
      else if (va === "" && vb !== "") { kind = "only_b"; onlyB++; }
      else { modified++; }
      diffs.push({
        r,
        c,
        addr: `${colToLetters(c)}${r + 1}`,
        kind,
        valA: va,
        valB: vb,
      });
    });
    return {
      idxA,
      idxB,
      sheetA: sA.name || `Sheet${idxA + 1}`,
      sheetB: sB.name || `Sheet${idxB + 1}`,
      diffs,
      summary: { total: diffs.length, modified, onlyA, onlyB },
    };
  }

  /** 将跨表比对差异一键生成「差异比对」新工作表 */
  _exportCompareDiffSheet(cmpRes) {
    if (!cmpRes || !this.report?.config?.sheets) return null;
    const sheets = this.report.config.sheets;
    this.snapshot("导出跨表差异比对新表");
    let name = "差异比对";
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `差异比对${seq++}`;
    const kindLbl = { modified: "值不同", only_a: `仅「${cmpRes.sheetA}」有`, only_b: `仅「${cmpRes.sheetB}」有` };
    const outCells = {
      "0,0": { value: "坐标", style: { bold: true, bg: "#EFF6FF", border: true, align: "center" } },
      "0,1": { value: "差异类型", style: { bold: true, bg: "#EFF6FF", border: true, align: "center" } },
      "0,2": { value: cmpRes.sheetA, style: { bold: true, bg: "#EFF6FF", border: true, align: "left" } },
      "0,3": { value: cmpRes.sheetB, style: { bold: true, bg: "#EFF6FF", border: true, align: "left" } },
    };
    cmpRes.diffs.forEach((d, idx) => {
      const r = idx + 1;
      const bg = d.kind === "modified" ? "#FEF3C7" : (d.kind === "only_a" ? "#FEE2E2" : "#DCFCE7");
      outCells[`${r},0`] = { value: d.addr, style: { border: true, align: "center", bold: true } };
      outCells[`${r},1`] = { value: kindLbl[d.kind] || d.kind, style: { border: true, align: "center", bg } };
      outCells[`${r},2`] = { value: d.valA, style: { border: true, align: "left" } };
      outCells[`${r},3`] = { value: d.valB, style: { border: true, align: "left" } };
    });
    sheets.push({
      name,
      rows: Math.max(8, cmpRes.diffs.length + 3),
      cols: 6,
      colWidths: { 0: 84, 1: 130, 2: 180, 3: 180 },
      rowHeights: {},
      merges: [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: cmpRes.diffs.length, c2: 3 };
    this.renderAll?.();
    showToast(`已生成「${name}」（共 ${cmpRes.diffs.length} 处差异）`, "ok");
    return name;
  }

  /** 打开 Excel 风格「跨工作表单元格差异比对」弹窗 */
  _openCompareSheetsModal() {
    const sheets = this.report?.config?.sheets || [];
    if (sheets.length < 2) {
      showToast("当前工作簿少于 2 个工作表，无法执行表间比对", "info");
      return;
    }
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("sheetCompareModal");
    if (old) old.remove();
    const curA = this.activeSheetIdx || 0;
    const curB = curA === 0 ? 1 : 0;
    const optHtml = (selIdx) => sheets.map((s, i) => `<option value="${i}" ${i === selIdx ? "selected" : ""}>${escH(s.name || `Sheet${i + 1}`)}</option>`).join("");

    const mask = document.createElement("div");
    mask.id = "sheetCompareModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:660px;max-width:95vw;">
        <div class="modal-head">
          <h3>跨工作表单元格差异比对</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="scmClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;">
            <select class="ctrl-select" id="scmSheetA" style="width:150px;">${optHtml(curA)}</select>
            <span style="color:var(--text-tertiary);font-weight:700;">VS</span>
            <select class="ctrl-select" id="scmSheetB" style="width:150px;">${optHtml(curB)}</select>
            <select class="ctrl-select" id="scmKindFilter" style="width:118px;">
              <option value="">全部差异</option>
              <option value="modified">仅值不同</option>
              <option value="only_a">仅基准有</option>
              <option value="only_b">仅对比有</option>
            </select>
            <span id="scmStat" class="mono" style="margin-left:auto;font-size:11.5px;color:var(--text-secondary);"></span>
          </div>
          <div id="scmTableWrap" style="max-height:340px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;"></div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="scmExport">生成差异新表</button>
          <button type="button" class="btn btn-xs" id="scmDone">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#scmClose").onclick = close;
    mask.querySelector("#scmDone").onclick = close;

    const selA = mask.querySelector("#scmSheetA");
    const selB = mask.querySelector("#scmSheetB");
    const selKind = mask.querySelector("#scmKindFilter");
    const statEl = mask.querySelector("#scmStat");
    const wrap = mask.querySelector("#scmTableWrap");
    let lastCmp = null;

    const renderCmp = () => {
      const iA = Number(selA.value);
      const iB = Number(selB.value);
      if (iA === iB) {
        lastCmp = null;
        statEl.textContent = "—";
        wrap.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-tertiary);font-size:12px;">请选择两个不同的工作表</div>`;
        return;
      }
      lastCmp = this._compareSheets(iA, iB);
      const s = lastCmp.summary;
      statEl.textContent = `差异 ${s.total} (改 ${s.modified} / 仅A ${s.onlyA} / 仅B ${s.onlyB})`;
      const fk = selKind.value;
      const rows = fk ? lastCmp.diffs.filter((d) => d.kind === fk) : lastCmp.diffs;
      if (!rows.length) {
        wrap.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-tertiary);font-size:12px;">两表完全一致</div>`;
        return;
      }
      const badgeMap = { modified: "值不同", only_a: "仅基准", only_b: "仅对比" };
      wrap.innerHTML = `
        <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
          <thead>
            <tr>
              <th style="padding:4px 6px;width:58px;text-align:center;vertical-align:middle;">坐标</th>
              <th style="padding:4px 6px;width:66px;text-align:center;vertical-align:middle;">类型</th>
              <th style="padding:4px 6px;text-align:left;vertical-align:middle;">${escH(lastCmp.sheetA)}</th>
              <th style="padding:4px 6px;text-align:left;vertical-align:middle;">${escH(lastCmp.sheetB)}</th>
              <th style="padding:4px 6px;width:74px;text-align:center;vertical-align:middle;">定位</th>
            </tr>
          </thead>
          <tbody>
            ${rows.slice(0, 200).map((d) => `
              <tr>
                <td class="mono" style="padding:3px 6px;text-align:center;font-weight:700;vertical-align:middle;">${d.addr}</td>
                <td style="padding:3px 6px;text-align:center;vertical-align:middle;"><span class="badge" style="font-size:10.5px;">${badgeMap[d.kind]}</span></td>
                <td class="mono" style="padding:3px 6px;vertical-align:middle;">${escH(d.valA || "—")}</td>
                <td class="mono" style="padding:3px 6px;vertical-align:middle;">${escH(d.valB || "—")}</td>
                <td style="padding:3px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                  <button type="button" class="btn btn-xs" data-scm-jump="${iA}:${d.r}:${d.c}" title="跳到基准表">A</button>
                  <button type="button" class="btn btn-xs" data-scm-jump="${iB}:${d.r}:${d.c}" title="跳到对比表">B</button>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>`;
      wrap.querySelectorAll("[data-scm-jump]").forEach((btn) => {
        btn.onclick = () => {
          const [si, rr, cc] = btn.dataset.scmJump.split(":").map(Number);
          this.activeSheetIdx = si;
          this.sel = { r1: rr, c1: cc, r2: rr, c2: cc };
          this.renderAll?.();
          close();
        };
      });
    };

    selA.onchange = renderCmp;
    selB.onchange = renderCmp;
    selKind.onchange = renderCmp;
    mask.querySelector("#scmExport").onclick = () => {
      if (!lastCmp || !lastCmp.diffs.length) { showToast("暂无可导出的差异项", "info"); return; }
      this._exportCompareDiffSheet(lastCmp);
      close();
    };
    renderCmp();
  }

  /**
   * 借鉴 Excel / Pandas GroupBy：按指定分组列对选区全部数值列执行 SUM/AVG/MAX/MIN/COUNT 聚合，
   * 一键生成带表头与总计行的「分组汇总」新工作表
   */
  _buildGroupBySummarySheet(opts = {}) {
    if (!this.sheet || !this.report?.config?.sheets) return null;
    const hasHeader = opts.hasHeader !== false;
    const agg = ["sum", "avg", "max", "min", "count"].includes(opts.agg) ? opts.agg : "sum";
    const cells = this.sheet.cells || {};
    let { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) {
      let maxR = 0; let maxC = 0;
      Object.entries(cells).forEach(([k, v]) => {
        if (v?.value === undefined || v?.value === null || String(v.value).trim() === "") return;
        const [rr, cc] = k.split(",").map(Number);
        if (rr > maxR) maxR = rr;
        if (cc > maxC) maxC = cc;
      });
      r1 = 0; c1 = 0; r2 = maxR; c2 = maxC;
    }
    const startRow = hasHeader ? r1 + 1 : r1;
    if (startRow > r2) {
      showToast("选区数据行不足，无法分组聚合", "info");
      return null;
    }
    const gCol = (opts.groupCol !== undefined && opts.groupCol >= c1 && opts.groupCol <= c2) ? Number(opts.groupCol) : c1;
    const evalNum = (r, c) => {
      let raw = this.getCell(r, c)?.value;
      if (raw === undefined || raw === null || raw === "") return null;
      if (typeof raw === "string" && raw.trim().startsWith("=")) {
        const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
        if (ev !== null && ev !== undefined) raw = ev;
      }
      const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
      return Number.isFinite(n) ? n : null;
    };

    const valueCols = [];
    for (let c = c1; c <= c2; c++) {
      if (c === gCol) continue;
      let hasNum = false;
      for (let r = startRow; r <= r2; r++) {
        if (evalNum(r, c) !== null) { hasNum = true; break; }
      }
      if (hasNum) valueCols.push(c);
    }

    const groups = new Map();
    for (let r = startRow; r <= r2; r++) {
      let rawKey = this.getCell(r, gCol)?.value;
      if (rawKey === undefined || rawKey === null || String(rawKey).trim() === "") continue;
      const gKey = String(rawKey).trim();
      if (!groups.has(gKey)) {
        groups.set(gKey, {
          key: gKey,
          count: 0,
          buckets: valueCols.map(() => []),
        });
      }
      const rec = groups.get(gKey);
      rec.count++;
      valueCols.forEach((vc, vi) => {
        const n = evalNum(r, vc);
        if (n !== null) rec.buckets[vi].push(n);
      });
    }
    if (!groups.size) {
      showToast("分组列无有效分组键值", "info");
      return null;
    }

    const aggLblMap = { sum: "求和", avg: "均值", max: "最大", min: "最小", count: "计数" };
    const aggLbl = aggLblMap[agg];
    const calcAgg = (arr) => {
      if (!arr.length) return 0;
      let v = 0;
      if (agg === "sum") v = arr.reduce((a, b) => a + b, 0);
      else if (agg === "avg") v = arr.reduce((a, b) => a + b, 0) / arr.length;
      else if (agg === "max") v = Math.max(...arr);
      else if (agg === "min") v = Math.min(...arr);
      else v = arr.length;
      return Math.round(v * 10000) / 10000;
    };

    const sheets = this.report.config.sheets;
    this.snapshot(`生成分组聚合汇总表 (${aggLbl})`);
    let name = "分组汇总";
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `分组汇总${seq++}`;

    const hdrName = (c) => {
      const hv = hasHeader ? String(this.getCell(r1, c)?.value || "").trim() : "";
      return hv || `${colToLetters(c)}列`;
    };
    const outCells = {};
    const hdrSt = { bold: true, bg: "#EFF6FF", border: true, align: "center" };
    outCells["0,0"] = { value: hdrName(gCol), style: { ...hdrSt, align: "left" } };
    outCells["0,1"] = { value: "记录数", style: hdrSt };
    valueCols.forEach((vc, vi) => {
      outCells[`0,${vi + 2}`] = { value: `${hdrName(vc)}(${aggLbl})`, style: hdrSt };
    });

    const grpList = [...groups.values()];
    grpList.forEach((g, idx) => {
      const r = idx + 1;
      outCells[`${r},0`] = { value: g.key, style: { border: true, align: "left" } };
      outCells[`${r},1`] = { value: g.count, style: { border: true, align: "right" } };
      g.buckets.forEach((arr, vi) => {
        outCells[`${r},${vi + 2}`] = { value: calcAgg(arr), style: { border: true, align: "right" } };
      });
    });

    const totalR = grpList.length + 1;
    const totSt = { bold: true, bg: "#F1F5F9", border: true, borderBottom: "double" };
    outCells[`${totalR},0`] = { value: "总计", style: { ...totSt, align: "center" } };
    outCells[`${totalR},1`] = { value: `=SUM(B2:B${totalR})`, style: { ...totSt, align: "right" } };
    const totalFn = agg === "avg" ? "AVERAGE" : (agg === "max" ? "MAX" : (agg === "min" ? "MIN" : "SUM"));
    valueCols.forEach((_, vi) => {
      const colL = colToLetters(vi + 2);
      outCells[`${totalR},${vi + 2}`] = { value: `=${totalFn}(${colL}2:${colL}${totalR})`, style: { ...totSt, align: "right" } };
    });

    const colWidths = { 0: 150, 1: 86 };
    valueCols.forEach((_, vi) => { colWidths[vi + 2] = 128; });
    sheets.push({
      name,
      rows: totalR + 3,
      cols: Math.max(6, valueCols.length + 3),
      colWidths,
      rowHeights: {},
      merges: [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: totalR, c2: valueCols.length + 1 };
    this.renderAll?.();
    showToast(`已生成「${name}」（共 ${grpList.length} 个分组、${valueCols.length} 个数值指标）`, "ok");
    return { ok: true, sheetName: name, groupCount: grpList.length, valueCols: valueCols.length };
  }

  /** 打开 Excel 风格「分组聚合汇总」配置弹窗 */
  _openGroupByModal() {
    if (!this.sheet) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("sheetGroupByModal");
    if (old) old.remove();
    let { r1, c1, r2, c2 } = this.normSel;
    if (r1 === r2 && c1 === c2) {
      let maxC = 0;
      Object.keys(this.sheet.cells || {}).forEach((k) => {
        const cc = Number(k.split(",")[1]);
        if (cc > maxC) maxC = cc;
      });
      r1 = 0; c1 = 0; c2 = maxC;
    }
    const colOpts = [];
    for (let c = c1; c <= c2; c++) {
      const hv = String(this.getCell(r1, c)?.value || "").trim();
      colOpts.push(`<option value="${c}">${colToLetters(c)} 列${hv ? ` · ${escH(hv.slice(0, 18))}` : ""}</option>`);
    }
    const mask = document.createElement("div");
    mask.id = "sheetGroupByModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>分组聚合汇总 (GroupBy)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sgbClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">分组列</label>
            <select class="ctrl-select" id="sgbCol" style="flex:1;">${colOpts.join("")}</select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">聚合方式</label>
            <select class="ctrl-select" id="sgbAgg" style="flex:1;">
              <option value="sum">求和 (SUM)</option>
              <option value="avg">平均值 (AVG)</option>
              <option value="max">最大值 (MAX)</option>
              <option value="min">最小值 (MIN)</option>
              <option value="count">有效计数 (COUNT)</option>
            </select>
          </div>
          <div style="padding-left:76px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="sgbHdr" checked />选区首行为字段标题</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sgbCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sgbRun">生成汇总新表</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sgbClose").onclick = close;
    mask.querySelector("#sgbCancel").onclick = close;
    mask.querySelector("#sgbRun").onclick = () => {
      this._buildGroupBySummarySheet({
        groupCol: Number(mask.querySelector("#sgbCol").value),
        agg: mask.querySelector("#sgbAgg").value,
        hasHeader: mask.querySelector("#sgbHdr").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Excel 统计质量体检：基于四分位距 (IQR = Q3 - Q1) 自动检出选区离群异常值并高亮批注（单步可撤销）
   */
  _highlightOutliersInSelection(factor = 1.5) {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    const samples = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
        if (Number.isFinite(n)) samples.push({ r, c, val: n });
      }
    }
    if (samples.length < 4) {
      showToast("选区至少需要 4 个有效数值才能执行 IQR 离群值检测", "info");
      return { ok: false, reason: "too_few", count: 0 };
    }
    const sorted = samples.map((s) => s.val).sort((a, b) => a - b);
    const quantile = (arr, p) => {
      const pos = (arr.length - 1) * p;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return lo === hi ? arr[lo] : arr[lo] + (arr[hi] - arr[lo]) * (pos - lo);
    };
    const q1 = quantile(sorted, 0.25);
    const q3 = quantile(sorted, 0.75);
    const iqr = q3 - q1;
    const k = Number(factor || 1.5);
    const low = Math.round((q1 - k * iqr) * 10000) / 10000;
    const high = Math.round((q3 + k * iqr) * 10000) / 10000;

    const flagged = samples.filter((s) => s.val < low || s.val > high);
    if (!flagged.length) {
      showToast(`选区 ${samples.length} 个数值均在正常区间 [${low}, ${high}] 内`, "ok");
      return { ok: true, count: 0, highCount: 0, lowCount: 0, q1, q3, iqr, low, high, cells: [] };
    }

    this.snapshot(`标亮离群异常值 (${flagged.length} 格)`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    let highCount = 0; let lowCount = 0;
    flagged.forEach(({ r, c, val }) => {
      const key = `${r},${c}`;
      const cur = cells[key] || { value: val };
      const isHigh = val > high;
      if (isHigh) highCount++; else lowCount++;
      cells[key] = {
        ...cur,
        style: { ...(cur.style || {}), bg: isHigh ? "#FEE2E2" : "#FFEDD5", color: isHigh ? "#B91C1C" : "#C2410C", bold: true },
        comment: `${isHigh ? "偏高离群" : "偏低离群"}: ${val} (正常区间 ${low} ~ ${high})`,
      };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`检出 ${flagged.length} 个离群值（偏高 ${highCount} / 偏低 ${lowCount}，区间 ${low}~${high}）`, "warn");
    return {
      ok: true,
      count: flagged.length,
      highCount,
      lowCount,
      q1,
      q3,
      iqr,
      low,
      high,
      cells: flagged.map((f) => `${colToLetters(f.c)}${f.r + 1}`),
    };
  }

  /**
   * 借鉴 Excel / 数据清洗「缺失值智能填补」：按选区每列独立统计并用 0 / 列均值 / 列中位数 / 占位符一键填补空白格（单步可撤销）
   * @param {"zero"|"mean"|"median"|"dash"} mode
   */
  _imputeMissingValuesInSelection(mode = "zero", opts = {}) {
    if (!this.sheet) return { ok: false, filledCount: 0, mode };
    const m = ["zero", "mean", "median", "dash"].includes(mode) ? mode : "zero";
    const { r1, c1, r2, c2 } = this.normSel;
    const startRow = opts.skipHeader && r2 > r1 ? r1 + 1 : r1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    const evalNum = (r, c) => {
      let raw = this.getCell(r, c)?.value;
      if (raw === undefined || raw === null || raw === "") return null;
      if (typeof raw === "string" && raw.trim().startsWith("=")) {
        const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
        if (ev !== null && ev !== undefined) raw = ev;
      }
      const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
      return Number.isFinite(n) ? n : null;
    };

    const colFillVal = new Map();
    for (let c = c1; c <= c2; c++) {
      if (m === "zero") { colFillVal.set(c, 0); continue; }
      if (m === "dash") { colFillVal.set(c, "—"); continue; }
      const nums = [];
      for (let r = startRow; r <= r2; r++) {
        const n = evalNum(r, c);
        if (n !== null) nums.push(n);
      }
      if (!nums.length) {
        colFillVal.set(c, 0);
      } else if (m === "mean") {
        const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
        colFillVal.set(c, Math.round(avg * 100) / 100);
      } else {
        nums.sort((a, b) => a - b);
        const mid = Math.floor(nums.length / 2);
        const med = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
        colFillVal.set(c, Math.round(med * 100) / 100);
      }
    }

    const targets = [];
    for (let r = startRow; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cur = cells[`${r},${c}`]?.value;
        if (cur === undefined || cur === null || String(cur).trim() === "") {
          targets.push({ r, c, val: colFillVal.get(c) });
        }
      }
    }
    if (!targets.length) {
      showToast("选区范围内暂无空白缺失格", "info");
      return { ok: true, filledCount: 0, mode: m };
    }
    const modeLbl = { zero: "补 0", mean: "列均值", median: "列中位数", dash: "占位符 —" }[m];
    this.snapshot(`缺失值填补 (${modeLbl}, ${targets.length} 格)`);
    targets.forEach(({ r, c, val }) => {
      const k = `${r},${c}`;
      const prev = cells[k] || {};
      cells[k] = { ...prev, value: val };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已使用「${modeLbl}」填补 ${targets.length} 个缺失单元格`, "ok");
    return { ok: true, filledCount: targets.length, mode: m };
  }

  /** 打开 Excel 风格「缺失值智能填补」弹窗 */
  _openImputeMissingModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetImputeModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetImputeModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>缺失值智能填补</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="simClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">填补策略</label>
            <select class="ctrl-select" id="simMode" style="flex:1;">
              <option value="zero">填补数值 0</option>
              <option value="mean">按列均值 (MEAN) 填补</option>
              <option value="median">按列中位数 (MEDIAN) 填补</option>
              <option value="dash">填补占位符 —</option>
            </select>
          </div>
          <div style="padding-left:76px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="simSkipHdr" />跳过选区首行表头</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="simCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="simRun">立即填补</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#simClose").onclick = close;
    mask.querySelector("#simCancel").onclick = close;
    mask.querySelector("#simRun").onclick = () => {
      this._imputeMissingValuesInSelection(mask.querySelector("#simMode").value, {
        skipHeader: mask.querySelector("#simSkipHdr").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Excel 高频分析派生列：在选中数值列右侧一键写入原生「降序排名 (=RANK)」或「累计求和 (=SUM($B$2:B2))」公式列
   * @param {"rank"|"running_total"} kind
   */
  _addRankOrRunningTotalColumn(kind = "rank") {
    if (!this.sheet) return null;
    const mode = kind === "running_total" ? "running_total" : "rank";
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先选中同一列中至少 2 行数值区域", "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot(mode === "rank" ? "生成降序排名列 (RANK)" : "生成累计求和列 (Running Total)");
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: mode === "rank" ? "排名" : "累计和",
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    const startRef = `$${colL}$${r1 + 1}`;
    const endRef = `$${colL}$${r2 + 1}`;
    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      const curRef = `${colL}${r + 1}`;
      const expr = mode === "rank"
        ? `=RANK(${curRef},${startRef}:${endRef},0)`
        : `=SUM(${startRef}:${curRef})`;
      cells[`${r},${dstCol}`] = {
        value: expr,
        style: { border: true, align: mode === "rank" ? "center" : "right" },
      };
      formulaCount++;
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条${mode === "rank" ? "降序排名" : "累计求和"}公式`, "ok");
    return { ok: true, dstCol, formulaCount, kind: mode };
  }

  /** 打开 Excel 风格「排名 / 累计求和派生列」选择弹窗 */
  _openRankOrCumsumModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetRankCumModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetRankCumModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>派生排名 / 累计求和列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="srcmClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">公式类型</label>
            <select class="ctrl-select" id="srcmKind" style="flex:1;">
              <option value="rank">降序排名列 =RANK(值, $区域$, 0)</option>
              <option value="running_total">累计求和列 =SUM($首行:当前行)</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="srcmCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="srcmRun">在右侧生成</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#srcmClose").onclick = close;
    mask.querySelector("#srcmCancel").onclick = close;
    mask.querySelector("#srcmRun").onclick = () => {
      this._addRankOrRunningTotalColumn(mask.querySelector("#srcmKind").value);
      close();
    };
  }

  /**
   * 借鉴 Excel / 统计建模：在选中数值列右侧一键派生 0~100 极差归一化 (Min-Max) 或 Z-Score 标准分原生动态公式列
   * @param {"minmax"|"zscore"} kind
   */
  _addNormalizedColumn(kind = "minmax") {
    if (!this.sheet) return null;
    const mode = kind === "zscore" ? "zscore" : "minmax";
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先选中同一列中至少 2 行数值区域", "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot(mode === "zscore" ? "生成 Z-Score 标准分列" : "生成 0~100 极差归一化列");
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: mode === "zscore" ? "Z-Score" : "归一化(0-100)",
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    const rng = `$${colL}$${r1 + 1}:$${colL}$${r2 + 1}`;
    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      const cur = `${colL}${r + 1}`;
      const expr = mode === "zscore"
        ? `=IF(STDEV(${rng})=0,0,ROUND((${cur}-AVERAGE(${rng}))/STDEV(${rng}),4))`
        : `=IF(MAX(${rng})=MIN(${rng}),0,ROUND((${cur}-MIN(${rng}))/(MAX(${rng})-MIN(${rng}))*100,2))`;
      cells[`${r},${dstCol}`] = {
        value: expr,
        style: { border: true, align: "right" },
      };
      formulaCount++;
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条${mode === "zscore" ? "Z-Score 标准分" : "0~100 极差归一化"}公式`, "ok");
    return { ok: true, dstCol, formulaCount, kind: mode };
  }

  /** 打开 Excel 风格「数据归一化 / Z-Score 标准化」选择弹窗 */
  _openNormalizeColModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetNormColModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetNormColModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>派生数据归一化 / 标准化列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sncClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">标准化方式</label>
            <select class="ctrl-select" id="sncKind" style="flex:1;">
              <option value="minmax">0 ~ 100 极差归一化 (Min-Max)</option>
              <option value="zscore">Z-Score 标准分 ((x - μ) / σ)</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sncCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sncRun">在右侧生成</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sncClose").onclick = close;
    mask.querySelector("#sncCancel").onclick = close;
    mask.querySelector("#sncRun").onclick = () => {
      this._addNormalizedColumn(mask.querySelector("#sncKind").value);
      close();
    };
  }

  /**
   * 借鉴 Excel 月报模板复用：克隆当前工作表为空白模板表，完整保留首行表头、所有公式/动态绑定、合并单元格、列宽行高与样式，仅清空数据行静态输入值（单步可撤销）
   */
  _cloneSheetAsCleanTemplate(headerRows = 1) {
    if (!this.sheet || !this.report?.config?.sheets) return null;
    const sheets = this.report.config.sheets;
    const hdrCnt = Math.max(0, Number(headerRows ?? 1));
    this.snapshot("克隆当前表为空白复用模板");

    const baseName = `${this.sheet.name || "Sheet"}-模板`;
    let name = baseName;
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `${baseName}${seq++}`;

    const cloned = JSON.parse(JSON.stringify(this.sheet));
    cloned.name = name;
    const cells = cloned.cells || {};
    let clearedCount = 0;
    let keptFormulaCount = 0;
    Object.entries(cells).forEach(([k, cell]) => {
      if (!cell || typeof cell !== "object") return;
      const [r] = k.split(",").map(Number);
      if (r < hdrCnt) return; // 保留表头行
      const raw = cell.value;
      const s = raw === undefined || raw === null ? "" : String(raw).trim();
      if (!s) return;
      if (s.startsWith("=") || s.includes("#{")) {
        keptFormulaCount++;
        return; // 保留公式与动态绑定表达式
      }
      cell.value = "";
      delete cell.comment;
      clearedCount++;
    });

    sheets.push(cloned);
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: Math.min(hdrCnt, Math.max(0, (cloned.rows || 1) - 1)), c1: 0, r2: Math.min(hdrCnt, Math.max(0, (cloned.rows || 1) - 1)), c2: 0 };
    this.renderAll?.();
    showToast(`已生成模板表「${name}」（清空 ${clearedCount} 个手填值，保留 ${keptFormulaCount} 个公式/绑定）`, "ok");
    return { ok: true, sheetName: name, clearedCount, keptFormulaCount };
  }

  /**
   * 借鉴 Excel 时序趋势平滑：在选中数值列右侧一键生成 N 期移动平均原生公式列 (=ROUND(AVERAGE(...),2))（单步可撤销）
   */
  _addMovingAverageColumn(windowSize = 3) {
    if (!this.sheet) return null;
    const win = Math.max(2, Math.min(20, Math.round(Number(windowSize || 3))));
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 - r1 + 1 < win) {
      showToast(`所选行数少于窗口期 ${win}，请扩大选区后再生成移动平均列`, "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot(`生成 ${win} 期移动平均列`);
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: `${win}期均线`,
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      if (r - r1 < win - 1) {
        cells[`${r},${dstCol}`] = { value: "—", style: { border: true, align: "center", color: "#94A3B8" } };
      } else {
        const sRow = r - win + 2; // 1-based
        const eRow = r + 1;       // 1-based
        cells[`${r},${dstCol}`] = {
          value: `=ROUND(AVERAGE(${colL}${sRow}:${colL}${eRow}),2)`,
          style: { border: true, align: "right" },
        };
        formulaCount++;
      }
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条 ${win} 期移动平均公式`, "ok");
    return { ok: true, dstCol, windowSize: win, formulaCount };
  }

  /** 打开 Excel 风格「移动平均平滑列」选择弹窗 */
  _openMovingAvgModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetMovAvgModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetMovAvgModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>生成移动平均平滑列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="smaClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">窗口期数</label>
            <select class="ctrl-select" id="smaWin" style="flex:1;">
              <option value="3">3 期移动平均 (MA3)</option>
              <option value="5">5 期移动平均 (MA5)</option>
              <option value="7">7 期移动平均 (MA7)</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="smaCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="smaRun">在右侧生成</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#smaClose").onclick = close;
    mask.querySelector("#smaCancel").onclick = close;
    mask.querySelector("#smaRun").onclick = () => {
      this._addMovingAverageColumn(Number(mask.querySelector("#smaWin").value));
      close();
    };
  }

  /**
   * 借鉴 Excel 条件格式「项目选取规则」：一键标亮选区 Top-N 最大值或 Bottom-N 最小值并附名次批注（导出 .xlsx 同步生效，单步撤销）
   * @param {"top"|"bottom"} kind
   * @param {number} n
   */
  _highlightTopBottomN(kind = "top", n = 3) {
    if (!this.sheet) return null;
    const mode = kind === "bottom" ? "bottom" : "top";
    const limit = Math.max(1, Math.min(50, Math.round(Number(n || 3))));
    const { r1, c1, r2, c2 } = this.normSel;
    const samples = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const num = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
        if (Number.isFinite(num)) samples.push({ r, c, val: num });
      }
    }
    if (!samples.length) {
      showToast("当前选区无有效数值可供极值标亮", "info");
      return { ok: false, kind: mode, count: 0, cells: [] };
    }
    samples.sort((a, b) => (mode === "top" ? b.val - a.val : a.val - b.val) || a.r - b.r || a.c - b.c);
    const picked = samples.slice(0, Math.min(limit, samples.length));

    this.snapshot(`${mode === "top" ? "标亮前" : "标亮后"} ${picked.length} 项极值`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    picked.forEach(({ r, c, val }, idx) => {
      const k = `${r},${c}`;
      const prev = cells[k] || { value: val };
      cells[k] = {
        ...prev,
        style: {
          ...(prev.style || {}),
          bg: mode === "top" ? "#DCFCE7" : "#FEE2E2",
          color: mode === "top" ? "#15803D" : "#B91C1C",
          bold: true,
        },
        comment: `${mode === "top" ? "Top" : "Bottom"} #${idx + 1}: ${val}`,
      };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已标亮选区${mode === "top" ? "最大前" : "最小后"} ${picked.length} 项极值`, "ok");
    return { ok: true, kind: mode, count: picked.length, cells: picked.map((p) => `${colToLetters(p.c)}${p.r + 1}`) };
  }

  /** 打开 Excel 风格「Top-N / Bottom-N 极值高亮」选择弹窗 */
  _openTopBottomModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetTopBotModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetTopBotModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>突出显示 Top-N / Bottom-N 极值</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="stbClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">极值方向</label>
            <select class="ctrl-select" id="stbKind" style="flex:1;">
              <option value="top">最大值前 N 项（淡绿标亮）</option>
              <option value="bottom">最小值后 N 项（淡红标亮）</option>
            </select>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">高亮项数</label>
            <select class="ctrl-select" id="stbN" style="flex:1;">
              <option value="1">Top / Bottom 1</option>
              <option value="3" selected>Top / Bottom 3</option>
              <option value="5">Top / Bottom 5</option>
              <option value="10">Top / Bottom 10</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="stbCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="stbRun">立即标亮</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#stbClose").onclick = close;
    mask.querySelector("#stbCancel").onclick = close;
    mask.querySelector("#stbRun").onclick = () => {
      this._highlightTopBottomN(mask.querySelector("#stbKind").value, Number(mask.querySelector("#stbN").value));
      close();
    };
  }

  /**
   * 借鉴 Excel 经营分析：在选中数值列右侧一键派生「环比增长率 (%)」原生防除零公式列，并套用 percent_ratio 格式（单步可撤销）
   */
  _addGrowthRateColumn() {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先选中同一列中至少 2 行数值区域", "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot("生成环比增长率列 (%)");
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: "环比增速",
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      if (r === r1) {
        cells[`${r},${dstCol}`] = { value: "—", style: { border: true, align: "center", color: "#94A3B8" } };
      } else {
        const prevRef = `${colL}${r}`;     // 1-based 上一行
        const curRef = `${colL}${r + 1}`;  // 1-based 当前行
        cells[`${r},${dstCol}`] = {
          value: `=IF(${prevRef}=0,0,(${curRef}-${prevRef})/ABS(${prevRef}))`,
          style: { border: true, align: "right", format: "percent_ratio" },
        };
        formulaCount++;
      }
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条环比增速公式`, "ok");
    return { ok: true, dstCol, formulaCount };
  }

  /**
   * 借鉴 Excel 合规数据发布：一键对选区手机号 / 身份证 / 姓名 / 邮箱 / 通用文本执行隐私脱敏（自动跳过公式与动态绑定，单步可撤销）
   * @param {"phone"|"idcard"|"name"|"email"|"middle"} mode
   */
  _maskSensitiveSelection(mode = "phone", opts = {}) {
    if (!this.sheet) return { ok: false, maskedCount: 0, mode };
    const m = ["phone", "idcard", "name", "email", "middle"].includes(mode) ? mode : "phone";
    const { r1, c1, r2, c2 } = this.normSel;
    const startRow = opts.skipHeader && r2 > r1 ? r1 + 1 : r1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    const maskOne = (rawStr) => {
      const s = String(rawStr).trim();
      if (!s) return s;
      if (m === "phone") {
        if (s.length >= 7) return `${s.slice(0, 3)}${"*".repeat(Math.max(4, s.length - 7))}${s.slice(-4)}`;
        return s.length > 2 ? `${s[0]}${"*".repeat(s.length - 2)}${s[s.length - 1]}` : s;
      }
      if (m === "idcard") {
        if (s.length >= 10) return `${s.slice(0, 4)}${"*".repeat(s.length - 8)}${s.slice(-4)}`;
        return s.length > 4 ? `${s.slice(0, 2)}${"*".repeat(s.length - 4)}${s.slice(-2)}` : s;
      }
      if (m === "name") {
        if (s.length <= 1) return "*";
        if (s.length === 2) return `${s[0]}*`;
        return `${s[0]}${"*".repeat(s.length - 2)}${s[s.length - 1]}`;
      }
      if (m === "email") {
        const at = s.indexOf("@");
        if (at > 0) return `${s[0]}***${s.slice(at)}`;
        return s.length > 2 ? `${s[0]}***${s[s.length - 1]}` : s;
      }
      // middle 通用脱敏
      if (s.length <= 2) return `${s[0]}*`;
      const keep = Math.max(1, Math.floor(s.length / 4));
      return `${s.slice(0, keep)}${"*".repeat(Math.max(1, s.length - keep * 2))}${s.slice(-keep)}`;
    };

    const ops = [];
    for (let r = startRow; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || cell.value === undefined || cell.value === null) continue;
        const raw = String(cell.value).trim();
        if (!raw || raw.startsWith("=") || raw.includes("#{")) continue;
        const next = maskOne(raw);
        if (next !== raw) ops.push({ cell, next });
      }
    }
    if (!ops.length) {
      showToast("选区暂无可脱敏的静态文本单元格", "info");
      return { ok: true, maskedCount: 0, mode: m };
    }
    const lblMap = { phone: "手机号", idcard: "身份证号", name: "姓名", email: "邮箱", middle: "通用中间遮蔽" };
    this.snapshot(`敏感数据脱敏 (${lblMap[m]}, ${ops.length} 格)`);
    ops.forEach(({ cell, next }) => { cell.value = next; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已按「${lblMap[m]}」规则脱敏 ${ops.length} 个单元格`, "ok");
    return { ok: true, maskedCount: ops.length, mode: m };
  }

  /** 打开 Excel 风格「敏感数据脱敏」确认弹窗 */
  _openMaskDataModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetMaskDataModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetMaskDataModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>敏感数据一键脱敏</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="smdClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">脱敏规则</label>
            <select class="ctrl-select" id="smdMode" style="flex:1;">
              <option value="phone">手机号 (138****1234)</option>
              <option value="idcard">身份证/卡号 (1101**********1234)</option>
              <option value="name">姓名 (张* / 欧*锋)</option>
              <option value="email">电子邮箱 (a***@domain.com)</option>
              <option value="middle">通用中间遮蔽</option>
            </select>
          </div>
          <div style="padding-left:76px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="smdSkipHdr" checked />跳过选区首行表头</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="smdCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="smdRun">立即脱敏</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#smdClose").onclick = close;
    mask.querySelector("#smdCancel").onclick = close;
    mask.querySelector("#smdRun").onclick = () => {
      this._maskSensitiveSelection(mask.querySelector("#smdMode").value, {
        skipHeader: mask.querySelector("#smdSkipHdr").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Excel 条件格式「色阶热力图」：按选区数值大小线性插值三色阶连续背景色，并自动匹配高对比度文字色（导出 .xlsx 同步保留，单步撤销）
   * @param {"ryg"|"bwr"|"blues"} palette
   */
  _applyColorScaleHeatmap(palette = "ryg") {
    if (!this.sheet) return null;
    const palKey = ["ryg", "bwr", "blues"].includes(palette) ? palette : "ryg";
    const { r1, c1, r2, c2 } = this.normSel;
    const samples = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
        if (Number.isFinite(n)) samples.push({ r, c, val: n });
      }
    }
    if (samples.length < 2) {
      showToast("选区至少需要 2 个有效数值才能生成色阶热力图", "info");
      return { ok: false, coloredCount: 0, palette: palKey };
    }
    const min = Math.min(...samples.map((s) => s.val));
    const max = Math.max(...samples.map((s) => s.val));
    const span = max - min;

    const stopsMap = {
      ryg: [[254, 202, 202], [254, 240, 138], [187, 247, 208]], // 红-黄-绿
      bwr: [[191, 219, 254], [255, 255, 255], [254, 202, 202]], // 蓝-白-红
      blues: [[239, 246, 255], [96, 165, 250], [29, 78, 216]],  // 浅蓝-深蓝
    };
    const [cLow, cMid, cHigh] = stopsMap[palKey];
    const lerpRgb = (a, b, t) => [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];
    const rgbToHex = ([r, g, b]) => `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

    this.snapshot(`套用热力三色阶 (${samples.length} 格)`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    samples.forEach(({ r, c, val }) => {
      const ratio = span === 0 ? 0.5 : (val - min) / span;
      const rgb = ratio <= 0.5
        ? lerpRgb(cLow, cMid, ratio * 2)
        : lerpRgb(cMid, cHigh, (ratio - 0.5) * 2);
      const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      const k = `${r},${c}`;
      const prev = cells[k] || { value: val };
      cells[k] = {
        ...prev,
        style: { ...(prev.style || {}), bg: rgbToHex(rgb), color: lum < 0.52 ? "#FFFFFF" : "#0F172A" },
      };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已为 ${samples.length} 个数值单元格套用色阶热力图`, "ok");
    return { ok: true, coloredCount: samples.length, min, max, palette: palKey };
  }

  /** 打开 Excel 风格「热力三色阶」选择弹窗 */
  _openColorScaleModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetColorScaleModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetColorScaleModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区热力三色阶</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="scsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">色阶配色</label>
            <select class="ctrl-select" id="scsPal" style="flex:1;">
              <option value="ryg">红 → 黄 → 绿（值越大越绿）</option>
              <option value="bwr">蓝 → 白 → 红（冷暖分布）</option>
              <option value="blues">浅蓝 → 深蓝（单色梯度）</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="scsCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="scsRun">立即着色</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#scsClose").onclick = close;
    mask.querySelector("#scsCancel").onclick = close;
    mask.querySelector("#scsRun").onclick = () => {
      this._applyColorScaleHeatmap(mask.querySelector("#scsPal").value);
      close();
    };
  }

  /**
   * 借鉴 Excel Inquire 工作簿审计：扫描全工作簿全部公式与动态绑定，一键生成「公式审计清单」新表（单步可撤销）
   */
  _buildFormulaAuditSheet() {
    const sheets = this.report?.config?.sheets;
    if (!Array.isArray(sheets) || !sheets.length) return null;
    const rows = [];
    let formulaCount = 0;
    let bindingCount = 0;

    sheets.forEach((sh, sIdx) => {
      const sName = sh.name || `Sheet${sIdx + 1}`;
      if (sName.startsWith("公式审计清单")) return;
      const entries = Object.entries(sh.cells || {})
        .map(([k, cell]) => {
          const [r, c] = k.split(",").map(Number);
          return { r, c, cell };
        })
        .filter((x) => Number.isFinite(x.r) && Number.isFinite(x.c))
        .sort((a, b) => a.r - b.r || a.c - b.c);

      entries.forEach(({ r, c, cell }) => {
        const raw = cell?.value;
        if (typeof raw !== "string") return;
        const s = raw.trim();
        const isFormula = s.startsWith("=");
        const isBinding = s.includes("#{");
        if (!isFormula && !isBinding) return;
        if (isFormula) formulaCount++;
        else bindingCount++;
        let evalVal = "—";
        if (isFormula) {
          const ev = this._evalDesignStaticFormula(s, 0, sh, new Map());
          if (ev !== null && ev !== undefined) evalVal = String(ev);
        }
        const tags = [];
        if (isFormula && s.includes("!")) tags.push("跨表");
        if (isFormula && s.includes("$")) tags.push("绝对引用");
        if (isBinding) tags.push("动态数据源");
        rows.push({
          sheetName: sName,
          addr: `${colToLetters(c)}${r + 1}`,
          kind: isFormula ? "公式" : "动态绑定",
          raw: s,
          evalVal,
          tag: tags.join(" / ") || "普通",
        });
      });
    });

    if (!rows.length) {
      showToast("当前工作簿暂无公式或动态绑定表达式", "info");
      return { ok: false, formulaCount: 0, bindingCount: 0, total: 0 };
    }

    this.snapshot(`生成全工作簿公式审计清单 (${rows.length} 项)`);
    let name = "公式审计清单";
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `公式审计清单${seq++}`;

    const hdrSt = { bold: true, bg: "#EFF6FF", border: true, align: "center" };
    const outCells = {
      "0,0": { value: "工作表", style: hdrSt },
      "0,1": { value: "坐标", style: hdrSt },
      "0,2": { value: "类型", style: hdrSt },
      "0,3": { value: "表达式原文", style: { ...hdrSt, align: "left" } },
      "0,4": { value: "当前静态求值", style: hdrSt },
      "0,5": { value: "引用特征", style: hdrSt },
    };
    rows.forEach((it, idx) => {
      const r = idx + 1;
      outCells[`${r},0`] = { value: it.sheetName, style: { border: true, align: "left" } };
      outCells[`${r},1`] = { value: it.addr, style: { border: true, align: "center", bold: true } };
      outCells[`${r},2`] = { value: it.kind, style: { border: true, align: "center" } };
      // 前置单引号或纯文本展示避免审计清单里的公式被二次求值
      outCells[`${r},3`] = { value: it.raw.startsWith("=") ? `'${it.raw}` : it.raw, style: { border: true, align: "left" } };
      outCells[`${r},4`] = { value: it.evalVal, style: { border: true, align: "right" } };
      outCells[`${r},5`] = { value: it.tag, style: { border: true, align: "center" } };
    });

    sheets.push({
      name,
      rows: Math.max(8, rows.length + 3),
      cols: 6,
      colWidths: { 0: 110, 1: 72, 2: 84, 3: 260, 4: 110, 5: 120 },
      rowHeights: {},
      merges: [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: rows.length, c2: 5 };
    this.renderAll?.();
    showToast(`已生成「${name}」（公式 ${formulaCount} 条 / 绑定 ${bindingCount} 条）`, "ok");
    return { ok: true, sheetName: name, formulaCount, bindingCount, total: rows.length };
  }

  /**
   * 借鉴 Excel 业务评级与负载分级：在选中数值列右侧一键写入原生嵌套 =IF(...) 分档评级公式列（单步可撤销）
   * @param {"load"|"score"|"target"} preset
   */
  _addGradeBucketColumn(preset = "load") {
    if (!this.sheet) return null;
    const pKey = ["load", "score", "target"].includes(preset) ? preset : "load";
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先选中同一列中至少 2 行数值区域", "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    const hdrTitle = { load: "负载分级", score: "绩效评级", target: "达标判定" }[pKey];
    this.snapshot(`生成${hdrTitle}公式列`);
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: hdrTitle,
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      const ref = `${colL}${r + 1}`;
      let expr = "";
      if (pKey === "load") expr = `=IF(${ref}>=85,"高载",IF(${ref}>=60,"正常","轻载"))`;
      else if (pKey === "score") expr = `=IF(${ref}>=90,"优",IF(${ref}>=80,"良",IF(${ref}>=60,"中","待改进")))`;
      else expr = `=IF(${ref}>=100,"达标","未达标")`;
      cells[`${r},${dstCol}`] = {
        value: expr,
        style: { border: true, align: "center", bold: true },
      };
      formulaCount++;
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条「${hdrTitle}」公式`, "ok");
    return { ok: true, dstCol, formulaCount, preset: pKey };
  }

  /** 打开 Excel 风格「数据分档/评级列」选择弹窗 */
  _openGradeBucketModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetGradeBucketModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetGradeBucketModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:410px;max-width:94vw;">
        <div class="modal-head">
          <h3>派生数据分档 / 评级列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sgbkClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">分档规则</label>
            <select class="ctrl-select" id="sgbkPreset" style="flex:1;">
              <option value="load">设备负载三档 (≥85 高载 / ≥60 正常 / 轻载)</option>
              <option value="score">考核绩效四档 (≥90 优 / ≥80 良 / ≥60 中 / 待改进)</option>
              <option value="target">指标达标二档 (≥100 达标 / 未达标)</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sgbkCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sgbkRun">在右侧生成</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sgbkClose").onclick = close;
    mask.querySelector("#sgbkCancel").onclick = close;
    mask.querySelector("#sgbkRun").onclick = () => {
      this._addGradeBucketColumn(mask.querySelector("#sgbkPreset").value);
      close();
    };
  }

  /** 返回 Excel 报表设计器全部可搜索生产力命令目录（驱动 Alt+Q / Ctrl+Shift+P 操作说明面板） */
  getSheetActionCatalog() {
    return [
      { id: "grade_bucket", label: "派生数据分档 / 评级公式列 (IF分箱)", kbd: "", kw: "分档 评级 分箱 负载 绩效 if", run: () => this._openGradeBucketModal() },
      { id: "rmb_upper", label: "派生中文财务大写金额列 (=RMBUPPER)", kbd: "", kw: "大写 金额 财务 人民币 rmb", run: () => this._addRmbUpperColumn() },
      { id: "quick_filter", label: "按关键字快速筛选并隐藏非匹配行", kbd: "", kw: "筛选 过滤 关键字 隐藏行 filter", run: () => this._openQuickFilterModal() },
      { id: "unhide_all", label: "一键恢复显示全表全部隐藏行与列", kbd: "", kw: "取消隐藏 恢复 显示 隐藏 unhide", run: () => this._unhideAllRowsAndCols() },
      { id: "pos_neg_color", label: "选区正负涨跌/偏差一键红绿配色", kbd: "", kw: "正负 涨跌 红绿 偏差 配色 颜色", run: () => this._openPosNegColorModal() },
      { id: "quick_num_fmt", label: "选区快捷数字格式预设 (千分位/货币/百分比)", kbd: "", kw: "数字格式 千分位 货币 两位小数 百分比 format", run: () => this._openQuickNumFmtModal() },
      { id: "hl_by_rule", label: "按条件规则快速高亮单元格 (> / < / == / 包含)", kbd: "", kw: "条件 高亮 规则 大于 小于 包含 highlight rule", run: () => this._openHighlightByRuleModal() },
      { id: "insert_serial_col", label: "选区最左侧一键插入递增序号列 (1, 2, 3...)", kbd: "", kw: "序号 编号 插入列 递增 serial index", run: () => this._insertSerialNoColumn() },
      { id: "pad_leading_zeros", label: "选区编码左侧补零定长规整 (0001 防丢前导零)", kbd: "", kw: "补零 前导零 定长 编码 工单号 pad zero", run: () => this._openPadZerosModal() },
      { id: "concat_cols", label: "选区多列按分隔符智能拼接为一列 (分列逆操作)", kbd: "", kw: "拼接 合并列 连接符 concat join merge columns", run: () => this._openConcatColsModal() },
      { id: "reverse_rows", label: "选区行序一键上下反转 (倒序转正序并保表头)", kbd: "", kw: "反转 倒序 正序 行序 翻转 reverse rows", run: () => this._reverseSelectionRows() },
      { id: "split_num_unit", label: "选区智能拆分「数值+单位」为纯数值列与单位列", kbd: "", kw: "拆分 数值 单位 mw kwh 纯数字 求和 split unit", run: () => this._splitNumberAndUnitColumn() },
      { id: "extract_from_text", label: "选区混合文本智能提取 (纯数值 / 纯中文 / 括号内容)", kbd: "", kw: "提取 数字 中文 括号 清洗 extract regex", run: () => this._openExtractTextModal() },
      { id: "fill_series", label: "选区快速填充递增序列 (等差数值 / 按天 / 按月 / 季度)", kbd: "", kw: "填充 序列 等差 日期 月份 季度 fill series", run: () => this._openFillSeriesModal() },
      { id: "unpivot_sheet", label: "宽表逆透视转标准长表新表 (Power Query Unpivot)", kbd: "", kw: "逆透视 宽表 长表 维度 展开 unpivot melt", run: () => this._openUnpivotModal() },
      { id: "pivot_sheet", label: "长表透视生成二维交叉汇总表 (Pivot Table)", kbd: "", kw: "透视表 交叉 汇总 宽表 二维 pivot crosstab", run: () => this._openPivotModal() },
      { id: "wrap_iferror", label: "选区公式一键批量包裹 =IFERROR(..., 0) 防报错", kbd: "", kw: "防除零 报错 兜底 公式 iferror div0", run: () => this._openWrapIferrorModal() },
      { id: "norm_sel_dates", label: "选区杂乱日期一键标准化 (YYYY-MM-DD / 中文日期)", kbd: "", kw: "日期 格式 标准化 统一 规范 date iso", run: () => this._openNormalizeDatesModal() },
      { id: "compare_two_cols", label: "选中两列一键集合差异比对并三色标亮 (对账核查)", kbd: "", kw: "两列 比对 差异 交集 差集 对账 diff compare", run: () => this._compareTwoColumnsInSelection() },
      { id: "abc_pareto", label: "选区数值列一键生成 ABC 帕累托分类与累计占比列", kbd: "", kw: "帕累托 abc 分类 80 20 累计占比 重点 pareto", run: () => this._addAbcParetoColumns() },
      { id: "merge_adj_same", label: "选区按列一键合并纵向相邻相同值单元格", kbd: "", kw: "合并 相同 连续 单元格 台账 分组 merge adjacent", run: () => this._mergeAdjacentIdenticalInSelection() },
      { id: "append_stats_block", label: "选区底部一键追加 4 行统计公式块 (合计/均值/最大/最小)", kbd: "", kw: "统计 汇总 合计 均值 最大 最小 summary stats block", run: () => this._appendSummaryStatsBlock() },
      { id: "batch_round_sel", label: "选区数值批量精确舍入消尾差 (四舍五入/向上/向下)", kbd: "", kw: "四舍五入 舍入 精度 尾差 取整 round ceil floor", run: () => this._openBatchRoundModal() },
      { id: "change_case_sel", label: "选区英文/编码大小写与下划线风格转换 (UPPER/lower/snake)", kbd: "", kw: "大写 小写 大小写 编码 驼峰 下划线 case upper lower snake", run: () => this._openChangeCaseModal() },
      { id: "sel_replace", label: "仅限当前选区的精准查找与替换 (不误伤其他列)", kbd: "", kw: "选区 查找 替换 局部 replace selection", run: () => this._openSelectionReplaceModal() },
      { id: "split_cell_rows", label: "按分隔符拆分单元格到多行 (继承同行其余列)", kbd: "", kw: "拆行 展开 多值 分隔符 explode split rows", run: () => this._openSplitToRowsModal() },
      { id: "build_wb_toc", label: "跨工作表一键生成 / 刷新「工作簿目录索引表」", kbd: "", kw: "目录 索引 总览 工作簿 toc index sheets", run: () => this._buildWorkbookTocSheet() },
      { id: "clear_fmt_only", label: "一键清除选区格式 (保留数值与公式)", kbd: "", kw: "清除格式 还原样式 clear format", run: () => this._clearSelectionFormattingOnly() },
      { id: "clear_comments", label: "一键清空选区全部批注", kbd: "", kw: "清除批注 删除批注 comment", run: () => this._clearSelectionComments() },
      { id: "color_scale", label: "选区热力三色阶着色 (Heatmap)", kbd: "", kw: "热力 色阶 配色 颜色 heatmap", run: () => this._openColorScaleModal() },
      { id: "formula_audit", label: "生成全工作簿「公式审计清单」新表", kbd: "", kw: "公式 清单 审计 绑定 audit", run: () => this._buildFormulaAuditSheet() },
      { id: "growth_rate", label: "派生环比增长率列 (MoM %)", kbd: "", kw: "环比 增速 增长率 同比 percent", run: () => this._addGrowthRateColumn() },
      { id: "moving_avg", label: "派生移动平均平滑列 (MA3/5/7)", kbd: "", kw: "移动平均 均线 平滑 趋势 ma", run: () => this._openMovingAvgModal() },
      { id: "rank_cumsum", label: "派生降序排名列 (RANK) / 累计求和列", kbd: "", kw: "排名 rank 累计 求和 cumsum", run: () => this._openRankOrCumsumModal() },
      { id: "normalize_col", label: "派生 0~100 极差归一化 / Z-Score 标准分列", kbd: "", kw: "归一化 标准化 zscore minmax", run: () => this._openNormalizeColModal() },
      { id: "derived_share", label: "派生占比列 (%) / 逐行增量列 (Δ)", kbd: "", kw: "占比 增量 派生列 share delta", run: () => this._openDerivedColumnModal() },
      { id: "top_bottom_n", label: "突出显示选区 Top-N / Bottom-N 极值", kbd: "", kw: "极值 top bottom 最大 最小 高亮", run: () => this._openTopBottomModal() },
      { id: "outliers", label: "IQR 四分位距离群异常值体检与标红", kbd: "", kw: "离群 异常值 iqr 体检 标红", run: () => this._highlightOutliersInSelection(1.5) },
      { id: "groupby", label: "按分组列聚合汇总新表 (GroupBy)", kbd: "", kw: "分组 聚合 汇总 groupby sum avg", run: () => this._openGroupByModal() },
      { id: "value_counts", label: "选区分类频次统计新表 (Value Counts)", kbd: "", kw: "频次 分类 统计 占比 counts", run: () => this._buildValueCountsSheet() },
      { id: "desc_stats", label: "选区数值描述性统计分析", kbd: "", kw: "描述统计 均值 中位数 标准差 方差", run: () => this._openDescStatsModal() },
      { id: "remove_dups", label: "选区删除重复行 (Remove Duplicates)", kbd: "", kw: "去重 删除重复行 duplicate", run: () => this._openRemoveDuplicatesModal() },
      { id: "del_blanks", label: "删除选区完全空白行", kbd: "", kw: "空白行 删除 空行", run: () => this._deleteBlankRowsInSelection() },
      { id: "impute_missing", label: "缺失值智能填补 (0 / 均值 / 中位数)", kbd: "", kw: "缺失 填补 空白 均值 中位数 impute", run: () => this._openImputeMissingModal() },
      { id: "fill_blanks", label: "拆分合并格后向下/向右补齐空白格", kbd: "", kw: "补齐 空白 合并格 fill", run: () => this._openFillBlanksModal() },
      { id: "mask_sensitive", label: "敏感数据一键脱敏 (手机/身份证/姓名/邮箱)", kbd: "", kw: "脱敏 隐私 手机 身份证 姓名 mask", run: () => this._openMaskDataModal() },
      { id: "clean_text", label: "选区文本批量清洗 (去空格/全半角/前后缀)", kbd: "", kw: "文本 清洗 空格 大小写 clean", run: () => this._openCleanTextModal() },
      { id: "transform_nums", label: "数值批量单位换算 / 取整", kbd: "", kw: "换算 万元 kw mw 取整 数值", run: () => this._openTransformNumbersModal() },
      { id: "transpose_sel", label: "选区原地行列转置", kbd: "", kw: "转置 行列互换 transpose", run: () => this._transposeSelectionInPlace() },
      { id: "swap_cols", label: "选区首尾两列一键对调", kbd: "", kw: "对调 互换 列 swap", run: () => this._swapEdgeColsOrRows("col") },
      { id: "compare_sheets", label: "跨工作表单元格差异比对", kbd: "", kw: "比对 差异 跨表 compare diff", run: () => this._openCompareSheetsModal() },
      { id: "clone_template", label: "克隆当前表为空白复用模板表", kbd: "", kw: "模板 克隆 清空数据 复用 template", run: () => this._cloneSheetAsCleanTemplate() },
      { id: "quick_totals", label: "选区底部与右侧一键生成行列交叉总计", kbd: "", kw: "总计 合计 交叉 求和 total", run: () => this._addQuickTotalsRowAndCol() },
      { id: "toggle_abs", label: "选区公式批量锁定 / 解除绝对引用 ($A$1)", kbd: "", kw: "绝对引用 相对引用 锁定 $ f4", run: () => this._batchToggleFormulaAbsRefs(null) },
      { id: "formulas_to_val", label: "选区公式批量转为静态数值", kbd: "", kw: "转值 静态值 粘贴值 formula", run: () => this._convertFormulasToValues() },
      { id: "goal_seek", label: "模拟分析：单变量求解 (Goal Seek)", kbd: "", kw: "单变量 求解 模拟 goal seek", run: () => this._openGoalSeekModal() },
      { id: "watch_window", label: "打开 / 收起跨 Sheet 公式监视窗口", kbd: "", kw: "监视窗口 公式 watch", run: () => this.toggleWatchWindow() },
      { id: "custom_views", label: "自定义视图管理 (Custom Views)", kbd: "", kw: "视图 隐藏 冻结 custom views", run: () => this._openCustomViewsModal() },
      { id: "wb_stats", label: "工作簿统计信息总览", kbd: "", kw: "统计 工作簿 信息 stats", run: () => this._openWorkbookStatsModal() },
    ];
  }

  /** 打开 Excel Office Tell Me 风格「操作说明与命令搜索面板 (Alt+Q / Ctrl+Shift+P)」 */
  openSheetActionPalette() {
    if (!this.sheet) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("sheetActionPaletteModal");
    if (old) { old.remove(); return; }
    const catalog = this.getSheetActionCatalog();
    const mask = document.createElement("div");
    mask.id = "sheetActionPaletteModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:520px;max-width:94vw;">
        <div class="modal-head">
          <h3>报表命令面板 (操作说明) <span class="mono" style="font-size:11px;color:var(--text-tertiary);">Alt+Q / Ctrl+Shift+P</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sapClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 10px;display:flex;flex-direction:column;gap:6px;">
          <input class="ctrl-input" id="sapInp" placeholder="搜索命令（如：分档、热力、脱敏、去重、频次、分组、比对、均线、公式清单）..." />
          <div id="sapList" style="max-height:330px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"></div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sapClose").onclick = close;

    const inp = mask.querySelector("#sapInp");
    const listEl = mask.querySelector("#sapList");
    let curIdx = 0;
    let filtered = catalog;
    const execItem = (item) => { if (!item) return; close(); item.run(); };
    const render = () => {
      const q = String(inp.value || "").trim().toLowerCase();
      filtered = q ? catalog.filter((it) => `${it.label} ${it.kw} ${it.kbd}`.toLowerCase().includes(q)) : catalog;
      if (curIdx >= filtered.length) curIdx = 0;
      if (!filtered.length) {
        listEl.innerHTML = `<div style="padding:14px;text-align:center;color:var(--text-tertiary);font-size:12px;">—</div>`;
        return;
      }
      listEl.innerHTML = filtered.map((it, i) => `
        <button type="button" class="btn btn-xs ${i === curIdx ? "btn-primary" : "btn-ghost"}" data-sap-i="${i}" style="justify-content:space-between;padding:5px 8px;text-align:left;width:100%;">
          <span>${escH(it.label)}</span>
          ${it.kbd ? `<span class="mono" style="opacity:0.75;font-size:11px;">${escH(it.kbd)}</span>` : ""}
        </button>`).join("");
      listEl.querySelectorAll("[data-sap-i]").forEach((btn) => {
        btn.onclick = () => execItem(filtered[Number(btn.dataset.sapI)]);
      });
    };

    inp.addEventListener("input", () => { curIdx = 0; render(); });
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); close(); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); curIdx = (curIdx + 1) % Math.max(1, filtered.length); render(); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); curIdx = (curIdx - 1 + Math.max(1, filtered.length)) % Math.max(1, filtered.length); render(); }
      else if (ev.key === "Enter") { ev.preventDefault(); execItem(filtered[curIdx]); }
    });
    render();
    setTimeout(() => inp.focus(), 10);
  }

  /**
   * 借鉴 Excel 财务凭证规范：在选中金额列右侧一键派生原生 =RMBUPPER(B2) 中文财务大写公式列（前后端与 .xlsx 导出一致，单步撤销）
   */
  _addRmbUpperColumn() {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot("生成财务大写金额列 (RMBUPPER)");
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: "大写金额",
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }
    let formulaCount = 0;
    for (let r = r1; r <= r2; r++) {
      cells[`${r},${dstCol}`] = {
        value: `=RMBUPPER(${colL}${r + 1})`,
        style: { border: true, align: "left" },
      };
      formulaCount++;
    }
    this.sheet.colWidths = this.sheet.colWidths || {};
    if (!this.sheet.colWidths[dstCol] || this.sheet.colWidths[dstCol] < 190) {
      this.sheet.colWidths[dstCol] = 210;
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在 ${colToLetters(dstCol)} 列生成 ${formulaCount} 条中文财务大写公式`, "ok");
    return { ok: true, dstCol, formulaCount };
  }

  /**
   * 借鉴 Excel 自动筛选：保留首行表头，按关键字一键将不包含关键字的数据行加入 hiddenRows（与 .xlsx/CSV 导出同步生效，单步撤销）
   */
  _quickFilterRowsByKeyword(keyword, opts = {}) {
    if (!this.sheet) return { ok: false, hiddenCount: 0, visibleCount: 0 };
    const kw = String(keyword || "").trim();
    if (!kw) return { ok: false, hiddenCount: 0, visibleCount: 0 };
    const needle = opts.caseSensitive ? kw : kw.toLowerCase();
    const hasHeader = opts.hasHeader !== false;
    const startRow = hasHeader ? 1 : 0;
    const totalRows = Math.max(1, Number(this.sheet.rows || 14));
    const totalCols = Math.max(1, Number(this.sheet.cols || 10));
    const cells = this.sheet.cells || {};

    let maxUsedR = startRow;
    Object.entries(cells).forEach(([k, v]) => {
      if (v?.value === undefined || v?.value === null || String(v.value).trim() === "") return;
      const rr = Number(k.split(",")[0]);
      if (rr > maxUsedR) maxUsedR = rr;
    });
    const endRow = Math.min(totalRows - 1, maxUsedR);
    const hideList = [];
    let visibleCount = 0;
    for (let r = startRow; r <= endRow; r++) {
      let hit = false;
      for (let c = 0; c < totalCols; c++) {
        const v = cells[`${r},${c}`]?.value;
        if (v === undefined || v === null || v === "") continue;
        const s = opts.caseSensitive ? String(v) : String(v).toLowerCase();
        if (s.includes(needle)) { hit = true; break; }
      }
      if (hit) visibleCount++;
      else hideList.push(r);
    }

    this.snapshot(`按关键字「${kw.slice(0, 12)}」筛选行`);
    this.sheet.hiddenRows = hideList;
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`筛选完成：保留 ${visibleCount} 行匹配记录，隐藏 ${hideList.length} 行（可用「恢复隐藏」一键还原）`, "ok");
    return { ok: true, hiddenCount: hideList.length, visibleCount };
  }

  /** 打开 Excel 风格「关键字快速筛选隐藏行」弹窗 */
  _openQuickFilterModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetQuickFilterModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetQuickFilterModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>按关键字快速筛选行</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sqfClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:60px;color:var(--text-secondary);">关键字</label>
            <input class="ctrl-input" id="sqfKw" placeholder="输入需保留行的关键字（如：华东 / 紧急）..." style="flex:1;" />
          </div>
          <div style="display:flex;gap:14px;padding-left:68px;">
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="sqfHdr" checked />保留首行表头</label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="sqfCase" />区分大小写</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sqfReset">显示全部行</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs" id="sqfCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="sqfRun">执行筛选</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sqfClose").onclick = close;
    mask.querySelector("#sqfCancel").onclick = close;
    const kwInp = mask.querySelector("#sqfKw");
    mask.querySelector("#sqfReset").onclick = () => { this._unhideAllRowsAndCols(); close(); };
    mask.querySelector("#sqfRun").onclick = () => {
      const kw = kwInp.value.trim();
      if (!kw) { showToast("请输入筛选关键字", "info"); return; }
      this._quickFilterRowsByKeyword(kw, {
        hasHeader: mask.querySelector("#sqfHdr").checked,
        caseSensitive: mask.querySelector("#sqfCase").checked,
      });
      close();
    };
    setTimeout(() => kwInp.focus(), 10);
  }

  /** 一键取消隐藏当前工作表全部隐藏行与隐藏列（单步可撤销） */
  _unhideAllRowsAndCols() {
    if (!this.sheet) return { rowsRestored: 0, colsRestored: 0 };
    const rCnt = Array.isArray(this.sheet.hiddenRows) ? this.sheet.hiddenRows.length : 0;
    const cCnt = Array.isArray(this.sheet.hiddenCols) ? this.sheet.hiddenCols.length : 0;
    if (!rCnt && !cCnt) {
      showToast("当前工作表暂无隐藏行或隐藏列", "info");
      return { rowsRestored: 0, colsRestored: 0 };
    }
    this.snapshot(`恢复全部隐藏行列 (${rCnt} 行 / ${cCnt} 列)`);
    this.sheet.hiddenRows = [];
    this.sheet.hiddenCols = [];
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已恢复显示 ${rCnt} 个隐藏行、${cCnt} 个隐藏列`, "ok");
    return { rowsRestored: rCnt, colsRestored: cCnt };
  }

  /**
   * 借鉴 Excel 财务/工程偏差视觉规范：按数值正/负/零一键施加红绿涨跌或工程正负文字配色（导出 .xlsx 原生保留字体色，单步撤销）
   * @param {"cn_finance"|"eng_pos"} scheme cn_finance: 红涨绿跌; eng_pos: 绿正红负
   */
  _colorPositiveNegativeSelection(scheme = "cn_finance") {
    if (!this.sheet) return null;
    const mode = scheme === "eng_pos" ? "eng_pos" : "cn_finance";
    const { r1, c1, r2, c2 } = this.normSel;
    const posCol = mode === "cn_finance" ? "#DC2626" : "#16A34A";
    const negCol = mode === "cn_finance" ? "#16A34A" : "#DC2626";
    const zeroCol = "#64748B";
    const ops = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const num = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
        if (!Number.isFinite(num)) continue;
        ops.push({ r, c, color: num > 0 ? posCol : (num < 0 ? negCol : zeroCol), bold: num !== 0 });
      }
    }
    if (!ops.length) {
      showToast("当前选区无有效数值可供正负配色", "info");
      return { ok: false, coloredCount: 0, scheme: mode };
    }
    this.snapshot(`选区正负配色 (${mode === "cn_finance" ? "红涨绿跌" : "绿正红负"}, ${ops.length} 格)`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    ops.forEach(({ r, c, color, bold }) => {
      const k = `${r},${c}`;
      const prev = cells[k] || {};
      cells[k] = { ...prev, style: { ...(prev.style || {}), color, bold } };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已为 ${ops.length} 个数值单元格应用${mode === "cn_finance" ? "红涨绿跌" : "绿正红负"}配色`, "ok");
    return { ok: true, coloredCount: ops.length, scheme: mode };
  }

  /** 打开 Excel 风格「正负涨跌一键配色」弹窗 */
  _openPosNegColorModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetPosNegModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetPosNegModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区正负涨跌一键配色</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="spnClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">配色方案</label>
            <select class="ctrl-select" id="spnScheme" style="flex:1;">
              <option value="cn_finance">红涨绿跌（正红 / 负绿 / 零灰）</option>
              <option value="eng_pos">绿正红负（正绿 / 负红 / 零灰）</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="spnCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="spnRun">立即应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#spnClose").onclick = close;
    mask.querySelector("#spnCancel").onclick = close;
    mask.querySelector("#spnRun").onclick = () => {
      this._colorPositiveNegativeSelection(mask.querySelector("#spnScheme").value);
      close();
    };
  }

  /**
   * 借鉴 Excel 数字格式预设：一键为选区应用千分位两位小数 / 千分位整数 / 货币 / 百分比格式并右对齐（导出 .xlsx 同步生效，单步撤销）
   * @param {"number2"|"number0"|"currency"|"percent_ratio"} fmtKey
   */
  _applyNumberFormatPreset(fmtKey = "number2") {
    if (!this.sheet) return null;
    const valid = new Set(["number2", "number0", "currency", "percent_ratio"]);
    const fmt = valid.has(fmtKey) ? fmtKey : "number2";
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    this.snapshot(`应用数字格式预设 (${fmt})`);
    let count = 0;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        const prev = cells[k] || { value: "" };
        cells[k] = { ...prev, style: { ...(prev.style || {}), format: fmt, align: "right" } };
        count++;
      }
    }
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已为 ${count} 个单元格套用标准数字格式 (${fmt})`, "ok");
    return { ok: true, count, format: fmt };
  }

  /** 打开 Excel 风格「快捷数字格式预设」弹窗 */
  _openQuickNumFmtModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetQuickNumFmtModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetQuickNumFmtModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:390px;max-width:94vw;">
        <div class="modal-head">
          <h3>快捷数字格式预设</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sqnfClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">格式模板</label>
            <select class="ctrl-select" id="sqnfFmt" style="flex:1;">
              <option value="number2">千分位两位小数 (#,##0.00)</option>
              <option value="number0">千分位整数 (#,##0)</option>
              <option value="currency">人民币货币 (¥#,##0.00)</option>
              <option value="percent_ratio">百分比两位小数 (0.00%)</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sqnfCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sqnfRun">立即应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sqnfClose").onclick = close;
    mask.querySelector("#sqnfCancel").onclick = close;
    mask.querySelector("#sqnfRun").onclick = () => {
      this._applyNumberFormatPreset(mask.querySelector("#sqnfFmt").value);
      close();
    };
  }

  /**
   * 借鉴 Excel 条件格式「突出显示单元格规则」：按 > / >= / < / <= / == / contains 一键为选区命中格着色（导出 .xlsx 同步保留，单步撤销）
   */
  _highlightSelectionByRule(op = "gt", threshold = 0, colorKey = "red") {
    if (!this.sheet) return null;
    const validOps = new Set(["gt", "gte", "lt", "lte", "eq", "contains"]);
    const ruleOp = validOps.has(op) ? op : "gt";
    const palettes = {
      red: { bg: "#FEE2E2", color: "#B91C1C" },
      green: { bg: "#DCFCE7", color: "#15803D" },
      amber: { bg: "#FEF3C7", color: "#B45309" },
      blue: { bg: "#DBEAFE", color: "#1D4ED8" },
    };
    const pal = palettes[colorKey] || palettes.red;
    const { r1, c1, r2, c2 } = this.normSel;
    const numThr = Number(threshold);
    const strThr = String(threshold ?? "").trim().toLowerCase();

    const hits = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        let matched = false;
        if (ruleOp === "contains") {
          matched = strThr !== "" && String(raw).toLowerCase().includes(strThr);
        } else {
          const n = Number(String(raw).replace(/[,¥$￥%\s]/g, ""));
          if (Number.isFinite(n) && Number.isFinite(numThr)) {
            if (ruleOp === "gt") matched = n > numThr;
            else if (ruleOp === "gte") matched = n >= numThr;
            else if (ruleOp === "lt") matched = n < numThr;
            else if (ruleOp === "lte") matched = n <= numThr;
            else if (ruleOp === "eq") matched = n === numThr;
          } else if (ruleOp === "eq") {
            matched = String(raw).trim().toLowerCase() === strThr;
          }
        }
        if (matched) hits.push({ r, c });
      }
    }
    if (!hits.length) {
      showToast("选区无符合该条件的单元格", "info");
      return { ok: true, matchedCount: 0, cells: [] };
    }
    this.snapshot(`按条件规则高亮 (${hits.length} 格)`);
    const cells = (this.sheet.cells = this.sheet.cells || {});
    hits.forEach(({ r, c }) => {
      const k = `${r},${c}`;
      const prev = cells[k] || {};
      cells[k] = { ...prev, style: { ...(prev.style || {}), bg: pal.bg, color: pal.color, bold: true } };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已按条件高亮 ${hits.length} 个命中单元格`, "ok");
    return { ok: true, matchedCount: hits.length, cells: hits.map((h) => `${colToLetters(h.c)}${h.r + 1}`) };
  }

  /** 打开 Excel 风格「按条件规则快速高亮」弹窗 */
  _openHighlightByRuleModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetHlRuleModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetHlRuleModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>按条件规则快速高亮</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="shlrClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;font-size:12px;">
          <div style="display:flex;align-items:center;gap:6px;">
            <select class="ctrl-select" id="shlrOp" style="width:128px;">
              <option value="gt">大于 (&gt;)</option>
              <option value="gte">大于等于 (&gt;=)</option>
              <option value="lt">小于 (&lt;)</option>
              <option value="lte">小于等于 (&lt;=)</option>
              <option value="eq">等于 (==)</option>
              <option value="contains">包含文本</option>
            </select>
            <input class="ctrl-input mono" id="shlrVal" placeholder="阈值或文本..." style="flex:1;" />
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="width:68px;color:var(--text-secondary);">高亮配色</label>
            <select class="ctrl-select" id="shlrCol" style="flex:1;">
              <option value="red">浅红底 + 深红字（警示）</option>
              <option value="green">浅绿底 + 深绿字（达标）</option>
              <option value="amber">浅黄底 + 琥珀字（关注）</option>
              <option value="blue">浅蓝底 + 深蓝字（强调）</option>
            </select>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="shlrCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="shlrRun">立即高亮</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#shlrClose").onclick = close;
    mask.querySelector("#shlrCancel").onclick = close;
    mask.querySelector("#shlrRun").onclick = () => {
      const val = mask.querySelector("#shlrVal").value;
      if (val === "") { showToast("请输入阈值或关键字", "info"); return; }
      this._highlightSelectionByRule(mask.querySelector("#shlrOp").value, val, mask.querySelector("#shlrCol").value);
      close();
    };
    setTimeout(() => mask.querySelector("#shlrVal")?.focus(), 10);
  }

  /** 一键清除选区所有视觉格式（底色/字色/加粗/数字格式），严格保留数值、公式与批注（单步撤销） */
  _clearSelectionFormattingOnly() {
    if (!this.sheet) return { clearedCount: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (cell && cell.style && Object.keys(cell.style).length) targets.push(cell);
      }
    }
    if (!targets.length) {
      showToast("选区暂无可清除的单元格样式", "info");
      return { clearedCount: 0 };
    }
    this.snapshot(`清除选区格式 (${targets.length} 格)`);
    targets.forEach((cell) => { delete cell.style; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已清除 ${targets.length} 个单元格的样式格式（数值与公式已保留）`, "ok");
    return { clearedCount: targets.length };
  }

  /** 一键清空选区全部单元格批注（单步撤销） */
  _clearSelectionComments() {
    if (!this.sheet) return { clearedCount: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (cell && cell.comment) targets.push(cell);
      }
    }
    if (!targets.length) {
      showToast("选区暂无批注可清除", "info");
      return { clearedCount: 0 };
    }
    this.snapshot(`清空选区批注 (${targets.length} 格)`);
    targets.forEach((cell) => { delete cell.comment; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已清空 ${targets.length} 个单元格批注`, "ok");
    return { clearedCount: targets.length };
  }

  /**
   * 借鉴 Excel 报表制表高频操作：在选区最左侧插入递增序号列（自动识别首行表头与表尾合计行，单步可撤销）
   */
  _insertSerialNoColumn(opts = {}) {
    if (!this.sheet) return { ok: false, count: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法插入序号列", "warn");
      return { ok: false, count: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const oldCells = this.sheet.cells || {};
    // 判定首行是否为文本表头（选中至少 2 行，且首行选区内存在文本且无纯数字/公式）
    let headerAdded = false;
    if (opts.headerRow !== false && r2 > r1) {
      let hasText = false;
      let hasNumOrFormula = false;
      for (let c = c1; c <= c2; c++) {
        const raw = oldCells[`${r1},${c}`]?.value;
        if (raw === undefined || raw === null || String(raw).trim() === "") continue;
        const s = String(raw).trim();
        if (s.startsWith("=") || /^[+-]?\d+(\.\d+)?%?$/.test(s)) hasNumOrFormula = true;
        else hasText = true;
      }
      if (hasText && !hasNumOrFormula) headerAdded = true;
    }

    this.snapshot(`左侧插入递增序号列`);
    // 将 >= c1 的单元格、列宽、合并区与公式引用整体右移 1 列
    const newCells = {};
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      newCells[`${r},${c >= c1 ? c + 1 : c}`] = v;
    }
    this.sheet.cells = newCells;
    const oldW = this.sheet.colWidths || {};
    const newW = {};
    for (const [k, v] of Object.entries(oldW)) {
      const c = Number(k);
      newW[String(c >= c1 ? c + 1 : c)] = v;
    }
    newW[String(c1)] = 56;
    this.sheet.colWidths = newW;
    this.sheet.merges = (this.sheet.merges || []).map((m) => ({
      r1: m.r1,
      r2: m.r2,
      c1: m.c1 >= c1 ? m.c1 + 1 : m.c1,
      c2: m.c2 >= c1 ? m.c2 + 1 : m.c2,
    }));
    this._shiftSheetRefsOnColChange?.(c1, 1, null);
    this.sheet.cols = (this.sheet.cols || 10) + 1;

    // 写入表头与数据序号
    let seq = 1;
    let skippedSummary = false;
    if (headerAdded) {
      const rightHdr = newCells[`${r1},${c1 + 1}`];
      newCells[`${r1},${c1}`] = {
        value: opts.headerTitle || "序号",
        style: { ...(rightHdr?.style || {}), bold: true, align: "center", border: true },
      };
    }
    const startR = headerAdded ? r1 + 1 : r1;
    for (let r = startR; r <= r2; r++) {
      const rightVal = String(newCells[`${r},${c1 + 1}`]?.value ?? "").trim();
      const isTailSummary = r === r2 && /^(合计|总计|小计|汇总|total)$/i.test(rightVal);
      if (isTailSummary) {
        skippedSummary = true;
        newCells[`${r},${c1}`] = { value: "", style: { ...(newCells[`${r},${c1 + 1}`]?.style || {}), align: "center", border: true } };
        continue;
      }
      newCells[`${r},${c1}`] = { value: seq++, style: { align: "center", border: true } };
    }
    this.sel = { r1, c1, r2, c2: c2 + 1 };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    const count = seq - 1;
    showToast(`已在第 ${c1 + 1} 列左侧插入递增序号列（共 ${count} 条）`, "ok");
    return { ok: true, col: c1, headerAdded, count, skippedSummary };
  }

  /**
   * 借鉴 Excel 文本前导零规整：将选区内纯数字编码统一左侧补零至定长，并强制设置 format="text" 防 .xlsx 导出丢失前导零（单步可撤销）
   */
  _padSelectionLeadingZeros(width = 4, opts = {}) {
    if (!this.sheet) return { ok: false, updatedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法修改编码格式", "warn");
      return { ok: false, updatedCount: 0 };
    }
    const targetWidth = Math.max(2, Math.min(24, Math.floor(Number(width || 4))));
    const prefix = String(opts.prefix || "");
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || cell.value === undefined || cell.value === null) continue;
        const s = String(cell.value).trim();
        if (!s || s.startsWith("=")) continue;
        // 若指定了前缀且单元格已带该前缀，剥离后重新补零对齐
        const body = prefix && s.startsWith(prefix) ? s.slice(prefix.length) : s;
        if (!/^\d+$/.test(body)) continue;
        const nextVal = prefix + body.padStart(targetWidth, "0");
        if (nextVal !== cell.value || cell.style?.format !== "text") {
          targets.push({ cell, nextVal });
        }
      }
    }
    if (!targets.length) {
      showToast("选区无待补零规整的纯数字编码", "info");
      return { ok: false, updatedCount: 0 };
    }
    this.snapshot(`编码左侧补零定长 (${targetWidth}位 / ${targets.length} 格)`);
    targets.forEach(({ cell, nextVal }) => {
      cell.value = nextVal;
      cell.style = { ...(cell.style || {}), format: "text" };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${targets.length} 个编码的 ${targetWidth} 位左侧补零（文本格式防丢失）`, "ok");
    return { ok: true, updatedCount: targets.length, width: targetWidth, prefix };
  }

  /** 打开「编码左侧补零定长规整」参数弹窗 */
  _openPadZerosModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetPadZerosModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetPadZerosModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>编码左侧补零定长规整</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="spzClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>数字位宽</label>
          <select id="spzWidth" class="input-sm">
            <option value="4" selected>4 位 (0001)</option>
            <option value="6">6 位 (000001)</option>
            <option value="8">8 位 (00000001)</option>
            <option value="10">10 位</option>
            <option value="12">12 位</option>
            <option value="custom">自定义位宽…</option>
          </select>
          <label id="spzCustLbl" style="display:none;">自定义</label>
          <input id="spzCust" type="number" min="2" max="24" value="5" class="input-sm" style="display:none;" />
          <label>可选前缀</label>
          <input id="spzPre" type="text" class="input-sm" placeholder="可留空，如 EQ- / GD-" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="spzCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="spzRun">应用补零</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#spzClose").onclick = close;
    mask.querySelector("#spzCancel").onclick = close;
    const selW = mask.querySelector("#spzWidth");
    const custLbl = mask.querySelector("#spzCustLbl");
    const custInp = mask.querySelector("#spzCust");
    selW.onchange = () => {
      const isC = selW.value === "custom";
      custLbl.style.display = isC ? "" : "none";
      custInp.style.display = isC ? "" : "none";
    };
    mask.querySelector("#spzRun").onclick = () => {
      const w = selW.value === "custom" ? Number(custInp.value || 4) : Number(selW.value);
      this._padSelectionLeadingZeros(w, { prefix: mask.querySelector("#spzPre").value || "" });
      close();
    };
  }

  /**
   * 借鉴 Excel 文本分列的逆向刚需：将选区内多列每行非空内容按分隔符智能拼接为一列（支持右侧追加新列或就地替换首列，单步撤销）
   */
  _concatSelectionColumns(delimiter = "-", opts = {}) {
    if (!this.sheet) return { ok: false, rowCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法拼接列", "warn");
      return { ok: false, rowCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    if (c2 <= c1) {
      showToast("请先框选至少 2 列再执行多列拼接", "info");
      return { ok: false, rowCount: 0 };
    }
    const sep = String(delimiter ?? "");
    const mode = opts.mode === "replace" ? "replace" : "append";
    const dstCol = mode === "replace" ? c1 : c2 + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    this.snapshot(`多列按「${sep || "无分隔符"}」拼接为一列`);
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;

    let rowCount = 0;
    for (let r = r1; r <= r2; r++) {
      const parts = [];
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell) continue;
        const raw = cell.display !== undefined && cell.display !== null && String(cell.value || "").startsWith("=")
          ? cell.display
          : cell.value;
        const s = String(raw ?? "").trim();
        if (s !== "") parts.push(s);
      }
      if (!parts.length) continue;
      const firstStyle = cells[`${r},${c1}`]?.style ? { ...cells[`${r},${c1}`].style } : { border: true };
      const joined = parts.join(sep);
      cells[`${r},${dstCol}`] = { value: joined, style: { ...firstStyle, format: firstStyle.format || "text" } };
      if (mode === "replace") {
        for (let c = c1 + 1; c <= c2; c++) delete cells[`${r},${c}`];
      }
      rowCount++;
    }
    if (!rowCount) {
      showToast("选区无非空内容可拼接", "info");
      return { ok: false, rowCount: 0 };
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已将 ${c2 - c1 + 1} 列拼接至第 ${dstCol + 1} 列（共 ${rowCount} 行）`, "ok");
    return { ok: true, dstCol, rowCount, mode };
  }

  /** 打开「多列按分隔符智能拼接为一列」参数弹窗 */
  _openConcatColsModal() {
    if (!this.sheet) return;
    const { c1, c2 } = this.normSel;
    if (c2 <= c1) { showToast("请先框选至少 2 列再执行多列拼接", "info"); return; }
    const old = document.getElementById("sheetConcatColsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetConcatColsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>多列按分隔符拼接为一列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sccClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>连接符</label>
          <select id="sccSep" class="input-sm">
            <option value="-" selected>短横线 (-)</option>
            <option value=" ">单个空格</option>
            <option value="/">斜杠 (/)</option>
            <option value="、">中文顿号 (、)</option>
            <option value=", ">英文逗号 (, )</option>
            <option value="">无分隔符 (直接连接)</option>
            <option value="custom">自定义分隔符…</option>
          </select>
          <label id="sccCustLbl" style="display:none;">自定义</label>
          <input id="sccCust" type="text" class="input-sm" placeholder="输入自定义字符" style="display:none;" />
          <label>写入位置</label>
          <select id="sccMode" class="input-sm">
            <option value="append" selected>在选区右侧追加新列 (保留原列)</option>
            <option value="replace">写入首列并清空其余列</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sccCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sccRun">执行拼接</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sccClose").onclick = close;
    mask.querySelector("#sccCancel").onclick = close;
    const selS = mask.querySelector("#sccSep");
    const cLbl = mask.querySelector("#sccCustLbl");
    const cInp = mask.querySelector("#sccCust");
    selS.onchange = () => {
      const isC = selS.value === "custom";
      cLbl.style.display = isC ? "" : "none";
      cInp.style.display = isC ? "" : "none";
    };
    mask.querySelector("#sccRun").onclick = () => {
      const sep = selS.value === "custom" ? cInp.value : selS.value;
      this._concatSelectionColumns(sep, { mode: mask.querySelector("#sccMode").value });
      close();
    };
  }

  /**
   * 借鉴时序报表倒序转正序高频操作：将选区数据行上下完全反转（自动检测首行文本表头并保留不动，完整携带样式与批注，单步撤销）
   */
  _reverseSelectionRows(opts = {}) {
    if (!this.sheet) return { ok: false, reversedRows: 0, keptHeader: false };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法反转行序", "warn");
      return { ok: false, reversedRows: 0, keptHeader: false };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先框选至少 2 行再执行行序反转", "info");
      return { ok: false, reversedRows: 0, keptHeader: false };
    }
    const cells = (this.sheet.cells = this.sheet.cells || {});
    let keptHeader = false;
    if (opts.keepHeader !== false && (r2 - r1) >= 2) {
      let hasText = false;
      let hasNum = false;
      for (let c = c1; c <= c2; c++) {
        const raw = cells[`${r1},${c}`]?.value;
        if (raw === undefined || raw === null || String(raw).trim() === "") continue;
        const s = String(raw).trim();
        if (s.startsWith("=") || /^[+-]?\d+(\.\d+)?%?$/.test(s)) hasNum = true;
        else hasText = true;
      }
      if (hasText && !hasNum) keptHeader = true;
    }
    const startR = keptHeader ? r1 + 1 : r1;
    const count = r2 - startR + 1;
    if (count < 2) {
      showToast("可反转的数据行不足 2 行", "info");
      return { ok: false, reversedRows: 0, keptHeader };
    }

    this.snapshot(`选区行序上下反转 (${count} 行)`);
    const rowsBuf = [];
    for (let r = startR; r <= r2; r++) {
      const rowMap = {};
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        if (cells[k]) rowMap[c] = JSON.parse(JSON.stringify(cells[k]));
      }
      rowsBuf.push(rowMap);
    }
    rowsBuf.reverse();
    for (let i = 0; i < count; i++) {
      const r = startR + i;
      const rowMap = rowsBuf[i];
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        if (rowMap[c]) cells[k] = rowMap[c];
        else delete cells[k];
      }
    }
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${count} 行上下顺序反转${keptHeader ? "（已保留首行表头）" : ""}`, "ok");
    return { ok: true, reversedRows: count, keptHeader };
  }

  /**
   * 借鉴工程报表数据清洗痛点：将选中单列中的「数值+单位」文本（如 "220.5 MW"、"1,250kWh"、"48.2℃"）
   * 智能拆分为右侧两列：纯数值列（真正 number 类型可直接 =SUM()）与单位列（跳过表头与公式，单步撤销）
   */
  _splitNumberAndUnitColumn(opts = {}) {
    if (!this.sheet) return { ok: false, splitCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法拆分数值与单位", "warn");
      return { ok: false, splitCount: 0 };
    }
    const { r1, c1, r2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const numCol = c1 + 1;
    const unitCol = c1 + 2;
    const numUnitRe = /^([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*([^\d\s.,+-].*)$/;
    const hits = [];
    for (let r = r1; r <= r2; r++) {
      const cell = cells[`${r},${c1}`];
      if (!cell || cell.value === undefined || cell.value === null) continue;
      const s = String(cell.value).trim();
      if (!s || s.startsWith("=")) continue;
      const m = numUnitRe.exec(s);
      if (!m) continue;
      const numVal = Number(m[1].replace(/,/g, ""));
      const unitStr = m[2].trim();
      if (!Number.isFinite(numVal) || !unitStr) continue;
      hits.push({ r, numVal, unitStr });
    }
    if (!hits.length) {
      showToast("选区未检测到「数值+单位」格式文本（如 220.5 MW / 48.2℃）", "info");
      return { ok: false, splitCount: 0 };
    }

    this.snapshot(`拆分数值与单位 (${hits.length} 行)`);
    if (unitCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = unitCol + 1;

    // 若首行 r1 未被识别为数据行且含文本，则作为表头自动填充「数值」「单位」
    const firstIsHit = hits.some((h) => h.r === r1);
    const hdrCell = cells[`${r1},${c1}`];
    if (!firstIsHit && hdrCell && String(hdrCell.value || "").trim()) {
      const hStyle = { ...(hdrCell.style || {}), bold: true, align: "center", border: true };
      cells[`${r1},${numCol}`] = { value: `${String(hdrCell.value).trim()}(数值)`, style: hStyle };
      cells[`${r1},${unitCol}`] = { value: "单位", style: hStyle };
    }
    hits.forEach(({ r, numVal, unitStr }) => {
      cells[`${r},${numCol}`] = { value: numVal, style: { align: "right", border: true } };
      cells[`${r},${unitCol}`] = { value: unitStr, style: { align: "center", border: true, format: "text" } };
    });
    this.sel = { r1, c1: numCol, r2, c2: unitCol };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已拆分 ${hits.length} 行「数值+单位」为纯数值列与单位列`, "ok");
    return { ok: true, splitCount: hits.length, numCol, unitCol };
  }

  /**
   * 借鉴多工作表台账规范：在工作簿首位一键创建或原地刷新「目录」索引总览表（统计各表名称、有效行列、公式数与非空单元格，单步撤销）
   */
  _buildWorkbookTocSheet() {
    const sheets = this.report?.config?.sheets;
    if (!Array.isArray(sheets) || sheets.length < 1) return { ok: false, sheetCount: 0 };
    const tocName = "目录";
    const dataSheets = sheets.filter((sh) => sh && sh.name !== tocName);
    if (!dataSheets.length) {
      showToast("当前工作簿暂无其他数据工作表可编入目录", "info");
      return { ok: false, sheetCount: 0 };
    }

    this.snapshot("生成/刷新工作簿目录索引表");
    const cells = {};
    const hdrStyle = { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true };
    const headers = ["序号", "工作表名称", "有效行数", "有效列数", "公式数量", "非空单元格"];
    headers.forEach((h, ci) => { cells[`0,${ci}`] = { value: h, style: hdrStyle }; });

    dataSheets.forEach((sh, idx) => {
      const r = idx + 1;
      const entries = Object.entries(sh.cells || {}).filter(([, v]) => v && v.value !== undefined && v.value !== null && String(v.value).trim() !== "");
      let maxR = 0;
      let maxC = 0;
      let fCnt = 0;
      entries.forEach(([k, v]) => {
        const [rr, cc] = k.split(",").map(Number);
        if (Number.isFinite(rr) && rr + 1 > maxR) maxR = rr + 1;
        if (Number.isFinite(cc) && cc + 1 > maxC) maxC = cc + 1;
        if (typeof v.value === "string" && v.value.trim().startsWith("=")) fCnt++;
      });
      const rowBg = idx % 2 === 1 ? "#F8FAFC" : "";
      cells[`${r},0`] = { value: idx + 1, style: { align: "center", border: true, bg: rowBg } };
      cells[`${r},1`] = { value: sh.name || `Sheet${idx + 1}`, style: { bold: true, align: "left", border: true, bg: rowBg } };
      cells[`${r},2`] = { value: maxR, style: { align: "right", border: true, bg: rowBg } };
      cells[`${r},3`] = { value: maxC, style: { align: "right", border: true, bg: rowBg } };
      cells[`${r},4`] = { value: fCnt, style: { align: "right", border: true, bg: rowBg } };
      cells[`${r},5`] = { value: entries.length, style: { align: "right", border: true, bg: rowBg } };
    });

    const totalRow = dataSheets.length + 1;
    const sumStyle = { bold: true, bg: "#F1F5F9", align: "right", border: true };
    cells[`${totalRow},0`] = { value: "", style: { ...sumStyle, align: "center" } };
    cells[`${totalRow},1`] = { value: "合计", style: { ...sumStyle, align: "center" } };
    cells[`${totalRow},2`] = { value: `=SUM(C2:C${totalRow})`, style: sumStyle };
    cells[`${totalRow},3`] = { value: `=MAX(D2:D${totalRow})`, style: sumStyle };
    cells[`${totalRow},4`] = { value: `=SUM(E2:E${totalRow})`, style: sumStyle };
    cells[`${totalRow},5`] = { value: `=SUM(F2:F${totalRow})`, style: sumStyle };

    const tocSheet = {
      name: tocName,
      rows: Math.max(12, totalRow + 4),
      cols: 8,
      colWidths: { "0": 56, "1": 180, "2": 84, "3": 84, "4": 84, "5": 96 },
      cells,
    };

    const existingIdx = sheets.findIndex((sh) => sh && sh.name === tocName);
    if (existingIdx >= 0) {
      sheets.splice(existingIdx, 1);
    }
    sheets.unshift(tocSheet);
    this.activeSheetIdx = 0;
    this.sel = { r1: 0, c1: 0, r2: totalRow, c2: 5 };
    this.renderSheetTabs?.();
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已生成/刷新「目录」总览表（共收录 ${dataSheets.length} 张工作表）`, "ok");
    return { ok: true, sheetCount: dataSheets.length, tocName };
  }

  /**
   * 借鉴 Excel 数据清洗正则提取：从选区混合文本中一键提取纯数值（可直接参与 SUM 求和）、纯中文或括号内文本写入右侧新列（单步撤销）
   * @param {"number"|"chinese"|"brackets"} mode
   */
  _extractFromSelectionText(mode = "number", opts = {}) {
    if (!this.sheet) return { ok: false, extractedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法提取文本", "warn");
      return { ok: false, extractedCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const dstCol = c2 + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const hits = [];
    for (let r = r1; r <= r2; r++) {
      const cell = cells[`${r},${c1}`];
      if (!cell || cell.value === undefined || cell.value === null) continue;
      const s = String(cell.value).trim();
      if (!s || s.startsWith("=")) continue;
      let val = null;
      if (mode === "number") {
        const m = s.match(/[+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?/);
        if (m) {
          const n = Number(m[0].replace(/,/g, ""));
          if (Number.isFinite(n)) val = n;
        }
      } else if (mode === "chinese") {
        const parts = s.match(/[\u4e00-\u9fff]+/g);
        if (parts && parts.length) val = parts.join("");
      } else if (mode === "brackets") {
        const m = s.match(/[（(]([^()（）]+)[）)]/);
        if (m && m[1].trim()) val = m[1].trim();
      }
      if (val !== null) hits.push({ r, val });
    }
    if (!hits.length) {
      showToast("选区未匹配到可提取内容", "info");
      return { ok: false, extractedCount: 0 };
    }

    const modeTitle = mode === "number" ? "提取数值" : (mode === "chinese" ? "提取中文" : "提取括号内容");
    this.snapshot(`${modeTitle} (${hits.length} 行)`);
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    // 若首行 r1 未命中且存在文本表头，自动填入新列表头
    if (!hits.some((h) => h.r === r1) && cells[`${r1},${c1}`]?.value) {
      cells[`${r1},${dstCol}`] = {
        value: opts.headerTitle || modeTitle,
        style: { ...(cells[`${r1},${c1}`].style || {}), bold: true, align: "center", border: true },
      };
    }
    hits.forEach(({ r, val }) => {
      cells[`${r},${dstCol}`] = {
        value: val,
        style: mode === "number" ? { align: "right", border: true } : { align: "left", border: true, format: "text" },
      };
    });
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${hits.length} 行「${modeTitle}」并写入第 ${dstCol + 1} 列`, "ok");
    return { ok: true, extractedCount: hits.length, dstCol, mode };
  }

  /** 打开「选区混合文本智能提取」弹窗 */
  _openExtractTextModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetExtractTextModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetExtractTextModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>混合文本智能提取至右侧新列</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="setmClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>提取模式</label>
          <select id="setmMode" class="input-sm">
            <option value="number" selected>提取首个纯数值 (可参与公式计算)</option>
            <option value="chinese">提取全部中文汉字</option>
            <option value="brackets">提取括号内补充说明</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="setmCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="setmRun">执行提取</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#setmClose").onclick = close;
    mask.querySelector("#setmCancel").onclick = close;
    mask.querySelector("#setmRun").onclick = () => {
      this._extractFromSelectionText(mask.querySelector("#setmMode").value);
      close();
    };
  }

  /**
   * 借鉴 Excel「填充 → 序列」核心能力：在当前选区沿主方向（纵向或横向）批量生成等差数字、按天日期、按月月份或季度递增序列（单步撤销）
   */
  _fillSeriesInSelection(opts = {}) {
    if (!this.sheet) return { ok: false, filledCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法填充序列", "warn");
      return { ok: false, filledCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const type = String(opts.type || "linear"); // linear | day | month | quarter
    const step = Number.isFinite(Number(opts.step)) ? Number(opts.step) : 1;
    const horizontal = opts.direction === "row" || (opts.direction !== "col" && (c2 - c1) > (r2 - r1));
    const count = horizontal ? (c2 - c1 + 1) : (r2 - r1 + 1);
    if (count < 2) {
      showToast("请框选至少 2 个连续单元格再填充序列", "info");
      return { ok: false, filledCount: 0 };
    }
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const startRaw = opts.start !== undefined && String(opts.start).trim() !== ""
      ? String(opts.start).trim()
      : String(cells[`${r1},${c1}`]?.value ?? "").trim();

    const values = [];
    if (type === "linear") {
      const sNum = startRaw !== "" && Number.isFinite(Number(startRaw)) ? Number(startRaw) : 1;
      for (let i = 0; i < count; i++) values.push(Number((sNum + i * step).toFixed(8)));
    } else if (type === "day") {
      const base = /^\d{4}-\d{1,2}-\d{1,2}$/.test(startRaw) ? new Date(`${startRaw}T00:00:00`) : new Date("2026-01-01T00:00:00");
      for (let i = 0; i < count; i++) {
        const d = new Date(base.getTime() + i * step * 86400000);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        values.push(`${y}-${m}-${day}`);
      }
    } else if (type === "month") {
      const mm = /^(\d{4})-(\d{1,2})/.exec(startRaw);
      const y0 = mm ? Number(mm[1]) : 2026;
      const m0 = mm ? Number(mm[2]) - 1 : 0;
      for (let i = 0; i < count; i++) {
        const totalM = y0 * 12 + m0 + i * Math.round(step || 1);
        const y = Math.floor(totalM / 12);
        const m = ((totalM % 12) + 12) % 12 + 1;
        values.push(`${y}-${String(m).padStart(2, "0")}`);
      }
    } else if (type === "quarter") {
      const qm = /^(\d{4})Q([1-4])$/i.exec(startRaw);
      const y0 = qm ? Number(qm[1]) : 2026;
      const q0 = qm ? Number(qm[2]) - 1 : 0;
      for (let i = 0; i < count; i++) {
        const totalQ = y0 * 4 + q0 + i * Math.round(step || 1);
        const y = Math.floor(totalQ / 4);
        const q = ((totalQ % 4) + 4) % 4 + 1;
        values.push(`${y}Q${q}`);
      }
    }

    this.snapshot(`选区填充序列 (${type} / ${count} 格)`);
    values.forEach((v, i) => {
      const r = horizontal ? r1 : r1 + i;
      const c = horizontal ? c1 + i : c1;
      const prevStyle = cells[`${r},${c}`]?.style || {};
      cells[`${r},${c}`] = {
        value: v,
        style: type === "linear"
          ? { ...prevStyle, align: prevStyle.align || "right", border: true }
          : { ...prevStyle, align: prevStyle.align || "center", border: true, format: "text" },
      };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已沿${horizontal ? "横向" : "纵向"}填充 ${count} 格递增序列`, "ok");
    return { ok: true, filledCount: count, type, values };
  }

  /** 打开「选区快速填充递增序列」弹窗 */
  _openFillSeriesModal() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const curStart = String(this.sheet.cells?.[`${r1},${c1}`]?.value ?? "").trim();
    const old = document.getElementById("sheetFillSeriesModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetFillSeriesModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:370px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区填充递增序列 (Fill Series)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sfsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>序列类型</label>
          <select id="sfsType" class="input-sm">
            <option value="linear" selected>等差数字序列 (1, 2, 3...)</option>
            <option value="day">按天日期序列 (2026-01-01...)</option>
            <option value="month">按月月份序列 (2026-01...)</option>
            <option value="quarter">按季度序列 (2026Q1...)</option>
          </select>
          <label>起始值</label>
          <input id="sfsStart" type="text" class="input-sm" value="${curStart.replace(/"/g, "&quot;")}" placeholder="留空自动采用默认起点" />
          <label>步长</label>
          <input id="sfsStep" type="number" value="1" class="input-sm" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sfsCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sfsRun">填充序列</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sfsClose").onclick = close;
    mask.querySelector("#sfsCancel").onclick = close;
    mask.querySelector("#sfsRun").onclick = () => {
      this._fillSeriesInSelection({
        type: mask.querySelector("#sfsType").value,
        start: mask.querySelector("#sfsStart").value,
        step: Number(mask.querySelector("#sfsStep").value || 1),
      });
      close();
    };
  }

  /**
   * 借鉴 Excel Power Query「逆透视列 (Unpivot)」：将选区宽表（如 站点 | 1月 | 2月 | 3月）
   * 转为标准三维长表新工作表（如 站点 | 维度 | 数值），便于透视聚合与图表绘图（单步撤销）
   */
  _unpivotSelectionToNewSheet(opts = {}) {
    if (!this.sheet || !Array.isArray(this.report?.config?.sheets)) return { ok: false, outRows: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    const totalCols = c2 - c1 + 1;
    const idCols = Math.max(1, Math.min(totalCols - 1, Math.floor(Number(opts.idCols || 1))));
    if (r2 <= r1 || totalCols < 2) {
      showToast("请框选包含表头、标识列及至少 1 个数值列的宽表区域", "info");
      return { ok: false, outRows: 0 };
    }
    const skipEmpty = opts.skipEmpty !== false;
    const attrName = String(opts.attrName || "属性").trim() || "属性";
    const valName = String(opts.valName || "数值").trim() || "数值";
    const srcCells = this.sheet.cells || {};

    const headers = [];
    for (let i = 0; i < idCols; i++) {
      headers.push(String(srcCells[`${r1},${c1 + i}`]?.value ?? `字段${i + 1}`).trim() || `字段${i + 1}`);
    }
    headers.push(attrName, valName);

    const outRecords = [];
    for (let r = r1 + 1; r <= r2; r++) {
      const idVals = [];
      for (let i = 0; i < idCols; i++) {
        idVals.push(srcCells[`${r},${c1 + i}`]?.value ?? "");
      }
      for (let c = c1 + idCols; c <= c2; c++) {
        const attrHdr = String(srcCells[`${r1},${c}`]?.value ?? `列${c + 1}`).trim() || `列${c + 1}`;
        const rawCell = srcCells[`${r},${c}`];
        const rawVal = rawCell?.value;
        if (skipEmpty && (rawVal === undefined || rawVal === null || String(rawVal).trim() === "")) continue;
        outRecords.push([...idVals, attrHdr, rawVal ?? ""]);
      }
    }
    if (!outRecords.length) {
      showToast("所选宽表区域没有可展开的数据记录", "info");
      return { ok: false, outRows: 0 };
    }

    const sheets = this.report.config.sheets;
    const exist = new Set(sheets.map((s) => s?.name));
    let sheetName = "逆透视长表";
    let seq = 2;
    while (exist.has(sheetName)) sheetName = `逆透视长表_${seq++}`;

    this.snapshot(`宽表逆透视生成「${sheetName}」`);
    const cells = {};
    const hdrStyle = { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true };
    headers.forEach((h, ci) => { cells[`0,${ci}`] = { value: h, style: hdrStyle }; });
    outRecords.forEach((rec, ri) => {
      const rr = ri + 1;
      rec.forEach((v, ci) => {
        const isLast = ci === rec.length - 1;
        const isNum = typeof v === "number" || (typeof v === "string" && /^[+-]?\d+(\.\d+)?$/.test(v.trim()));
        cells[`${rr},${ci}`] = {
          value: isLast && isNum ? Number(v) : v,
          style: { align: isLast && isNum ? "right" : "left", border: true },
        };
      });
    });

    const newSheet = {
      name: sheetName,
      rows: Math.max(12, outRecords.length + 4),
      cols: Math.max(6, headers.length + 1),
      cells,
    };
    sheets.push(newSheet);
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: outRecords.length, c2: headers.length - 1 };
    this.renderSheetTabs?.();
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成宽表逆透视，生成「${sheetName}」（共 ${outRecords.length} 条记录）`, "ok");
    return { ok: true, sheetName, outRows: outRecords.length, headers };
  }

  /** 打开「宽表逆透视转标准长表」弹窗 */
  _openUnpivotModal() {
    if (!this.sheet) return;
    const { c1, c2 } = this.normSel;
    const maxIdCols = Math.max(1, c2 - c1);
    const old = document.getElementById("sheetUnpivotModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetUnpivotModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:370px;max-width:94vw;">
        <div class="modal-head">
          <h3>宽表逆透视转标准长表 (Unpivot)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sunpClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:86px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>固定标识列</label>
          <select id="sunpIdCols" class="input-sm">
            ${Array.from({ length: Math.min(5, maxIdCols) }, (_, i) => `<option value="${i + 1}">前 ${i + 1} 列作为标识维度</option>`).join("")}
          </select>
          <label>属性列名</label>
          <input id="sunpAttr" type="text" class="input-sm" value="维度" />
          <label>数值列名</label>
          <input id="sunpVal" type="text" class="input-sm" value="数值" />
          <label>空值处理</label>
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="sunpSkip" checked /><span>跳过空白数值单元格</span></label>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sunpCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sunpRun">生成长表</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sunpClose").onclick = close;
    mask.querySelector("#sunpCancel").onclick = close;
    mask.querySelector("#sunpRun").onclick = () => {
      this._unpivotSelectionToNewSheet({
        idCols: Number(mask.querySelector("#sunpIdCols").value || 1),
        attrName: mask.querySelector("#sunpAttr").value,
        valName: mask.querySelector("#sunpVal").value,
        skipEmpty: mask.querySelector("#sunpSkip").checked,
      });
      close();
    };
  }

  /**
   * 借鉴 Power Query「按分隔符拆分列到行 (Split to Rows)」：将选区指定列含分隔符的多值格向下展开为多条独立行，并完整继承同行其余列内容（单步撤销）
   */
  _splitSelectionCellToRows(delimiter = "、") {
    if (!this.sheet) return { ok: false, addedRows: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法拆行展开", "warn");
      return { ok: false, addedRows: 0 };
    }
    const { r1, c1, r2 } = this.normSel;
    const sep = String(delimiter ?? "");
    if (!sep) { showToast("请指定有效的分隔符", "info"); return { ok: false, addedRows: 0 }; }
    const oldCells = this.sheet.cells || {};
    const maxRow = Math.max(Number(this.sheet.rows || 10) - 1, r2, ...Object.keys(oldCells).map((k) => Number(k.split(",")[0]) || 0));
    const maxCol = Math.max(Number(this.sheet.cols || 10) - 1, c1, ...Object.keys(oldCells).map((k) => Number(k.split(",")[1]) || 0));

    // 先检查是否有需要拆分的单元格
    let addedRows = 0;
    const rowBuckets = new Map();
    for (const [k, v] of Object.entries(oldCells)) {
      const [r, c] = k.split(",").map(Number);
      if (!rowBuckets.has(r)) rowBuckets.set(r, {});
      rowBuckets.get(r)[c] = v;
    }

    const outRows = [];
    for (let r = 0; r <= maxRow; r++) {
      const rowObj = rowBuckets.get(r) || {};
      if (r >= r1 && r <= r2 && rowObj[c1] && !String(rowObj[c1].value || "").startsWith("=")) {
        const raw = String(rowObj[c1].value ?? "");
        const parts = raw.split(sep).map((x) => x.trim()).filter(Boolean);
        if (parts.length > 1) {
          parts.forEach((part) => {
            const clonedRow = JSON.parse(JSON.stringify(rowObj));
            clonedRow[c1] = { ...(clonedRow[c1] || {}), value: part };
            outRows.push(clonedRow);
          });
          addedRows += parts.length - 1;
          continue;
        }
      }
      outRows.push(rowObj);
    }

    if (!addedRows) {
      showToast(`选区第 ${c1 + 1} 列未发现包含「${sep === "\n" ? "换行" : sep}」的多值单元格`, "info");
      return { ok: false, addedRows: 0 };
    }

    this.snapshot(`按分隔符拆单元格到多行 (+${addedRows} 行)`);
    const nextCells = {};
    outRows.forEach((rowObj, nr) => {
      Object.entries(rowObj).forEach(([c, cell]) => {
        nextCells[`${nr},${c}`] = cell;
      });
    });
    this.sheet.cells = nextCells;
    this.sheet.rows = Math.max(Number(this.sheet.rows || 10) + addedRows, outRows.length + 2);
    this.sel = { r1, c1, r2: r2 + addedRows, c2: Math.min(maxCol, this.normSel.c2) };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已将多值单元格展开拆分，新增 ${addedRows} 行明细`, "ok");
    return { ok: true, addedRows, totalRows: outRows.length };
  }

  /** 打开「按分隔符拆分单元格到多行」弹窗 */
  _openSplitToRowsModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetSplitRowsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetSplitRowsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>按分隔符拆分单元格到多行</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="ssrClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>分隔符</label>
          <select id="ssrSep" class="input-sm">
            <option value="、" selected>中文顿号 (、)</option>
            <option value=",">英文逗号 (,)</option>
            <option value="，">中文逗号 (，)</option>
            <option value=";">分号 (;)</option>
            <option value="&#10;">单元格换行符</option>
            <option value="custom">自定义分隔符…</option>
          </select>
          <label id="ssrCustLbl" style="display:none;">自定义</label>
          <input id="ssrCust" type="text" class="input-sm" placeholder="输入自定义分隔符" style="display:none;" />
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="ssrCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="ssrRun">展开多行</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#ssrClose").onclick = close;
    mask.querySelector("#ssrCancel").onclick = close;
    const selS = mask.querySelector("#ssrSep");
    const cLbl = mask.querySelector("#ssrCustLbl");
    const cInp = mask.querySelector("#ssrCust");
    selS.onchange = () => {
      const isC = selS.value === "custom";
      cLbl.style.display = isC ? "" : "none";
      cInp.style.display = isC ? "" : "none";
    };
    mask.querySelector("#ssrRun").onclick = () => {
      const sep = selS.value === "custom" ? cInp.value : selS.value;
      this._splitSelectionCellToRows(sep);
      close();
    };
  }

  /**
   * 借鉴 Excel 数据透视表（与 Unpivot 互为逆操作）：将选区长表（如 站点 | 月份 | 电量）
   * 按行维度、列维度与聚合函数（sum/avg/count/max/min）一键生成带行/列总计的二维交叉透视新表（单步撤销）
   */
  _pivotSelectionToNewSheet(opts = {}) {
    if (!this.sheet || !Array.isArray(this.report?.config?.sheets)) return { ok: false, rowCount: 0, colCount: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    const width = c2 - c1 + 1;
    if (r2 <= r1 || width < 3) {
      showToast("请框选包含表头且至少 3 列（行维度、列维度、值列）的长表区域", "info");
      return { ok: false, rowCount: 0, colCount: 0 };
    }
    const rowIdx = Math.max(0, Math.min(width - 1, Number(opts.rowOffset ?? 0)));
    const colIdx = Math.max(0, Math.min(width - 1, Number(opts.colOffset ?? 1)));
    const valIdx = Math.max(0, Math.min(width - 1, Number(opts.valOffset ?? 2)));
    const agg = String(opts.agg || "sum").toLowerCase();
    const srcCells = this.sheet.cells || {};

    const rowKeys = [];
    const rowKeySet = new Set();
    const colKeys = [];
    const colKeySet = new Set();
    const buckets = new Map(); // `${rk}||${ck}` -> number[]

    for (let r = r1 + 1; r <= r2; r++) {
      const rk = String(srcCells[`${r},${c1 + rowIdx}`]?.value ?? "").trim();
      const ck = String(srcCells[`${r},${c1 + colIdx}`]?.value ?? "").trim();
      if (!rk || !ck) continue;
      if (!rowKeySet.has(rk)) { rowKeySet.add(rk); rowKeys.push(rk); }
      if (!colKeySet.has(ck)) { colKeySet.add(ck); colKeys.push(ck); }
      const rawV = srcCells[`${r},${c1 + valIdx}`]?.value;
      const num = Number(String(rawV ?? "").replace(/[,¥$￥%\s]/g, ""));
      const bk = `${rk}\u0001${ck}`;
      if (!buckets.has(bk)) buckets.set(bk, []);
      if (agg === "count") buckets.get(bk).push(1);
      else if (Number.isFinite(num) && String(rawV ?? "").trim() !== "") buckets.get(bk).push(num);
    }

    if (!rowKeys.length || !colKeys.length) {
      showToast("选区维度列无有效分组数据", "info");
      return { ok: false, rowCount: 0, colCount: 0 };
    }

    const calcAgg = (arr) => {
      if (!arr || !arr.length) return 0;
      if (agg === "count") return arr.length;
      if (agg === "avg") return Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2));
      if (agg === "max") return Math.max(...arr);
      if (agg === "min") return Math.min(...arr);
      return Number(arr.reduce((a, b) => a + b, 0).toFixed(4));
    };

    const sheets = this.report.config.sheets;
    const exist = new Set(sheets.map((s) => s?.name));
    let sheetName = "透视汇总";
    let seq = 2;
    while (exist.has(sheetName)) sheetName = `透视汇总_${seq++}`;

    this.snapshot(`生成二维透视汇总表「${sheetName}」`);
    const cells = {};
    const hdrStyle = { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true };
    const totStyle = { bold: true, bg: "#F1F5F9", align: "right", border: true };
    const rowHdrTitle = String(srcCells[`${r1},${c1 + rowIdx}`]?.value ?? "行维度").trim() || "行维度";
    const colHdrTitle = String(srcCells[`${r1},${c1 + colIdx}`]?.value ?? "列维度").trim() || "列维度";
    cells["0,0"] = { value: `${rowHdrTitle} \\ ${colHdrTitle}`, style: hdrStyle };
    colKeys.forEach((ck, j) => {
      cells[`0,${j + 1}`] = { value: ck, style: hdrStyle };
    });
    const totColIdx = colKeys.length + 1;
    cells[`0,${totColIdx}`] = { value: agg === "avg" ? "行均值" : "行总计", style: hdrStyle };

    const firstValColL = colToLetters(1);
    const lastValColL = colToLetters(colKeys.length);
    const rowAggFn = agg === "avg" ? "AVERAGE" : (agg === "max" ? "MAX" : (agg === "min" ? "MIN" : "SUM"));

    rowKeys.forEach((rk, i) => {
      const r = i + 1;
      cells[`${r},0`] = { value: rk, style: { bold: true, align: "left", border: true, bg: i % 2 === 1 ? "#F8FAFC" : "" } };
      colKeys.forEach((ck, j) => {
        const arr = buckets.get(`${rk}\u0001${ck}`) || [];
        const v = arr.length ? calcAgg(arr) : 0;
        cells[`${r},${j + 1}`] = { value: v, style: { align: "right", border: true, bg: i % 2 === 1 ? "#F8FAFC" : "" } };
      });
      cells[`${r},${totColIdx}`] = { value: `=${rowAggFn}(${firstValColL}${r + 1}:${lastValColL}${r + 1})`, style: totStyle };
    });

    const totRowIdx = rowKeys.length + 1;
    cells[`${totRowIdx},0`] = { value: agg === "avg" ? "列均值" : "列总计", style: { ...totStyle, align: "center" } };
    for (let j = 1; j <= totColIdx; j++) {
      const colL = colToLetters(j);
      cells[`${totRowIdx},${j}`] = { value: `=${rowAggFn}(${colL}2:${colL}${totRowIdx})`, style: totStyle };
    }

    const newSheet = {
      name: sheetName,
      rows: Math.max(12, totRowIdx + 4),
      cols: Math.max(8, totColIdx + 2),
      cells,
    };
    sheets.push(newSheet);
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: totRowIdx, c2: totColIdx };
    this.renderSheetTabs?.();
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已生成「${sheetName}」（${rowKeys.length} 行 × ${colKeys.length} 列交叉透视）`, "ok");
    return { ok: true, sheetName, rowCount: rowKeys.length, colCount: colKeys.length, rowKeys, colKeys };
  }

  /** 打开「长表透视生成二维交叉汇总表」弹窗 */
  _openPivotModal() {
    if (!this.sheet) return;
    const { r1, c1, c2 } = this.normSel;
    const width = c2 - c1 + 1;
    if (width < 3) { showToast("请框选至少 3 列（行维度、列维度、值列）的长表区域", "info"); return; }
    const colOpts = (defIdx) => Array.from({ length: width }, (_, i) => {
      const lbl = String(this.sheet.cells?.[`${r1},${c1 + i}`]?.value ?? `第 ${i + 1} 列`).slice(0, 14);
      return `<option value="${i}" ${i === defIdx ? "selected" : ""}>第 ${i + 1} 列 (${lbl})</option>`;
    }).join("");
    const old = document.getElementById("sheetPivotModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetPivotModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>长表透视生成二维交叉表 (Pivot)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="spvClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>行维度列</label><select id="spvRow" class="input-sm">${colOpts(0)}</select>
          <label>列维度列</label><select id="spvCol" class="input-sm">${colOpts(1)}</select>
          <label>聚合值列</label><select id="spvVal" class="input-sm">${colOpts(2)}</select>
          <label>汇总方式</label>
          <select id="spvAgg" class="input-sm">
            <option value="sum" selected>求和 (SUM)</option>
            <option value="avg">平均值 (AVG)</option>
            <option value="count">计数 (COUNT)</option>
            <option value="max">最大值 (MAX)</option>
            <option value="min">最小值 (MIN)</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="spvCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="spvRun">生成透视表</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#spvClose").onclick = close;
    mask.querySelector("#spvCancel").onclick = close;
    mask.querySelector("#spvRun").onclick = () => {
      this._pivotSelectionToNewSheet({
        rowOffset: Number(mask.querySelector("#spvRow").value),
        colOffset: Number(mask.querySelector("#spvCol").value),
        valOffset: Number(mask.querySelector("#spvVal").value),
        agg: mask.querySelector("#spvAgg").value,
      });
      close();
    };
  }

  /**
   * 借鉴 Excel 报表交付除错神技：批量为选区内尚未包裹 IFERROR 的公式套上 =IFERROR(原公式, 兜底值)，防除零与错误值暴露（单步撤销）
   */
  _wrapSelectionFormulasWithIferror(fallback = 0) {
    if (!this.sheet) return { ok: false, wrappedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法修改公式", "warn");
      return { ok: false, wrappedCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const fbLiteral = typeof fallback === "number" || (/^[+-]?\d+(\.\d+)?$/.test(String(fallback).trim()))
      ? String(fallback).trim()
      : `"${String(fallback ?? "").replace(/"/g, '""')}"`;

    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || typeof cell.value !== "string") continue;
        const s = cell.value.trim();
        if (!s.startsWith("=") || s.length < 2) continue;
        if (/^=\s*(IFERROR|IFNA)\s*\(/i.test(s)) continue;
        targets.push({ cell, nextFormula: `=IFERROR(${s.slice(1).trim()}, ${fbLiteral})` });
      }
    }
    if (!targets.length) {
      showToast("选区无待包裹 IFERROR 的公式单元格", "info");
      return { ok: false, wrappedCount: 0 };
    }
    this.snapshot(`选区公式批量包裹 IFERROR (${targets.length} 格)`);
    targets.forEach(({ cell, nextFormula }) => { cell.value = nextFormula; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已为 ${targets.length} 个公式批量包裹 =IFERROR(..., ${fbLiteral})`, "ok");
    return { ok: true, wrappedCount: targets.length, fallback: fbLiteral };
  }

  /** 打开「选区公式批量包裹 IFERROR」参数弹窗 */
  _openWrapIferrorModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetWrapIferrorModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetWrapIferrorModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区公式批量包裹 IFERROR 防错</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="swiClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>兜底显示</label>
          <select id="swiFb" class="input-sm">
            <option value="0" selected>0 (数值零)</option>
            <option value="—">— (短横线占位)</option>
            <option value="">空白字符串 ("")</option>
            <option value="N/A">N/A</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="swiCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="swiRun">批量包裹</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#swiClose").onclick = close;
    mask.querySelector("#swiCancel").onclick = close;
    mask.querySelector("#swiRun").onclick = () => {
      const v = mask.querySelector("#swiFb").value;
      this._wrapSelectionFormulasWithIferror(v === "0" ? 0 : v);
      close();
    };
  }

  /**
   * 借鉴 Excel 数据规范清洗：智能识别选区中杂乱日期（2026/1/5、2026.01.05、20260105、2026年1月5日），
   * 一键标准化为统一格式（iso / slash / cn）并设为文本格式防变形（跳过非日期与公式，单步撤销）
   */
  _normalizeSelectionDates(fmtKey = "iso") {
    if (!this.sheet) return { ok: false, normalizedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法规范日期格式", "warn");
      return { ok: false, normalizedCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const parseDateParts = (raw) => {
      const s = String(raw ?? "").trim();
      if (!s || s.startsWith("=")) return null;
      let y = 0; let m = 0; let d = 0;
      let mt = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(s);
      if (mt) { y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]); }
      else {
        mt = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
        if (mt) { y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]); }
      }
      if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > 31) return null;
      return { y, m, d };
    };
    const formatParts = ({ y, m, d }) => {
      const mm = String(m).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      if (fmtKey === "slash") return `${y}/${mm}/${dd}`;
      if (fmtKey === "cn") return `${y}年${mm}月${dd}日`;
      return `${y}-${mm}-${dd}`;
    };

    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell) continue;
        const p = parseDateParts(cell.value);
        if (!p) continue;
        const nextVal = formatParts(p);
        if (cell.value !== nextVal || cell.style?.format !== "text") {
          targets.push({ cell, nextVal });
        }
      }
    }
    if (!targets.length) {
      showToast("选区未检测到待规整的日期单元格", "info");
      return { ok: false, normalizedCount: 0 };
    }
    this.snapshot(`选区日期标准化 (${targets.length} 格)`);
    targets.forEach(({ cell, nextVal }) => {
      cell.value = nextVal;
      cell.style = { ...(cell.style || {}), format: "text", align: cell.style?.align || "center" };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${targets.length} 个日期单元格的统一标准化`, "ok");
    return { ok: true, normalizedCount: targets.length, fmtKey };
  }

  /** 打开「选区杂乱日期一键标准化」弹窗 */
  _openNormalizeDatesModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetNormDatesModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetNormDatesModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区日期格式一键标准化</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sndClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>目标格式</label>
          <select id="sndFmt" class="input-sm">
            <option value="iso" selected>ISO 标准 (2026-01-05)</option>
            <option value="slash">斜杠格式 (2026/01/05)</option>
            <option value="cn">公文中文 (2026年01月05日)</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sndCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sndRun">应用规范</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sndClose").onclick = close;
    mask.querySelector("#sndCancel").onclick = close;
    mask.querySelector("#sndRun").onclick = () => {
      this._normalizeSelectionDates(mask.querySelector("#sndFmt").value);
      close();
    };
  }

  /**
   * 借鉴 Excel 台账对账高频操作：比对选区首列 (c1) 与末列 (c2) 的数据集合差异并三色标亮
   * （仅左列独有标淡红 #FEE2E2，仅右列独有标淡黄 #FEF3C7，两列共有标淡绿 #DCFCE7，默认跳过首行表头，单步撤销）
   */
  _compareTwoColumnsInSelection(opts = {}) {
    if (!this.sheet) return { ok: false, leftOnly: 0, rightOnly: 0, common: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    if (c2 <= c1 || r2 <= r1) {
      showToast("请框选至少 2 列且包含多行数据的区域以执行两列集合比对", "info");
      return { ok: false, leftOnly: 0, rightOnly: 0, common: 0 };
    }
    const cells = this.sheet.cells || {};
    const startR = opts.skipHeader === false ? r1 : r1 + 1;
    const markCommon = opts.markCommon !== false;
    const leftSet = new Set();
    const rightSet = new Set();
    const leftItems = [];
    const rightItems = [];

    for (let r = startR; r <= r2; r++) {
      const lc = cells[`${r},${c1}`];
      const rc = cells[`${r},${c2}`];
      const lv = String(lc?.value ?? "").trim();
      const rv = String(rc?.value ?? "").trim();
      if (lv !== "") { leftSet.add(lv); leftItems.push({ cell: lc, val: lv }); }
      if (rv !== "") { rightSet.add(rv); rightItems.push({ cell: rc, val: rv }); }
    }
    if (!leftItems.length && !rightItems.length) {
      showToast("选区两列均无有效数据可比对", "info");
      return { ok: false, leftOnly: 0, rightOnly: 0, common: 0 };
    }

    this.snapshot("两列集合差异比对标亮");
    let leftOnly = 0;
    let rightOnly = 0;
    let commonLeft = 0;
    leftItems.forEach(({ cell, val }) => {
      if (rightSet.has(val)) {
        commonLeft++;
        if (markCommon) cell.style = { ...(cell.style || {}), bg: "#DCFCE7", color: "#15803D" };
      } else {
        leftOnly++;
        cell.style = { ...(cell.style || {}), bg: "#FEE2E2", color: "#B91C1C", bold: true };
      }
    });
    rightItems.forEach(({ cell, val }) => {
      if (leftSet.has(val)) {
        if (markCommon) cell.style = { ...(cell.style || {}), bg: "#DCFCE7", color: "#15803D" };
      } else {
        rightOnly++;
        cell.style = { ...(cell.style || {}), bg: "#FEF3C7", color: "#B45309", bold: true };
      }
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`两列比对完成：左独有 ${leftOnly} 项（红）、右独有 ${rightOnly} 项（黄）、共有 ${commonLeft} 项（绿）`, "ok");
    return { ok: true, leftOnly, rightOnly, common: commonLeft };
  }

  /**
   * 借鉴经营与设备运维帕累托 80/20 法则：基于选区数值列计算降序累计占比(%)并划定 A(≤80%)/B(80%~95%)/C(>95%) 三色分级列，写入选区右侧两列（单步撤销）
   */
  _addAbcParetoColumns(opts = {}) {
    if (!this.sheet) return { ok: false, count: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法派生 ABC 帕累托列", "warn");
      return { ok: false, count: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const items = [];
    for (let r = r1; r <= r2; r++) {
      const cell = cells[`${r},${c1}`];
      if (!cell || cell.value === undefined || cell.value === null) continue;
      const s = String(cell.value).trim();
      if (!s || s.startsWith("=")) continue;
      const num = Number(s.replace(/[,¥$￥%\s]/g, ""));
      if (Number.isFinite(num) && num >= 0) items.push({ r, val: num });
    }
    if (items.length < 2) {
      showToast("选区有效非负数值不足 2 行，无法执行 ABC 帕累托分析", "info");
      return { ok: false, count: 0 };
    }
    const total = items.reduce((a, b) => a + b.val, 0);
    if (total <= 0) {
      showToast("选区数值总和为 0，无法计算累计占比", "info");
      return { ok: false, count: 0 };
    }

    // 按数值降序累加计算每行的累计占比与 A/B/C 分级
    const sorted = [...items].sort((a, b) => b.val - a.val);
    const aLimit = Number(opts.aLimit ?? 80);
    const bLimit = Number(opts.bLimit ?? 95);
    let cum = 0;
    const rowRes = new Map();
    const counts = { A: 0, B: 0, C: 0 };
    sorted.forEach((it, idx) => {
      const prevPct = (cum / total) * 100;
      cum += it.val;
      const cumPct = Math.min(100, (cum / total) * 100);
      // 首项即便超过 80% 仍归为 A 类核心项；其余按进入区间判定
      const cls = (idx === 0 || prevPct < aLimit) ? "A" : (prevPct < bLimit ? "B" : "C");
      counts[cls]++;
      rowRes.set(it.r, { cumRatio: Number((cum / total).toFixed(4)), cumPct: Number(cumPct.toFixed(1)), cls });
    });

    const pctCol = c2 + 1;
    const clsCol = c2 + 2;
    this.snapshot(`派生 ABC 帕累托分析列 (${items.length} 行)`);
    if (clsCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = clsCol + 1;

    // 若首行 r1 不在数值集合中且有文本，写入新表头
    if (!rowRes.has(r1) && cells[`${r1},${c1}`]?.value) {
      const hSt = { ...(cells[`${r1},${c1}`].style || {}), bold: true, align: "center", border: true, bg: "#EFF6FF" };
      cells[`${r1},${pctCol}`] = { value: "累计占比", style: hSt };
      cells[`${r1},${clsCol}`] = { value: "ABC分类", style: hSt };
    }
    const clsStyles = {
      A: { bg: "#DBEAFE", color: "#1E40AF", bold: true, align: "center", border: true },
      B: { bg: "#FEF3C7", color: "#B45309", bold: true, align: "center", border: true },
      C: { bg: "#F1F5F9", color: "#475569", align: "center", border: true },
    };
    rowRes.forEach(({ cumRatio, cls }, r) => {
      cells[`${r},${pctCol}`] = { value: cumRatio, style: { format: "percent_ratio", align: "right", border: true } };
      cells[`${r},${clsCol}`] = { value: `${cls}类`, style: clsStyles[cls] };
    });

    this.sel = { r1, c1: pctCol, r2, c2: clsCol };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`ABC 帕累托分级完成：A类 ${counts.A} 项 · B类 ${counts.B} 项 · C类 ${counts.C} 项`, "ok");
    return { ok: true, count: items.length, pctCol, clsCol, counts };
  }

  /**
   * 借鉴 Excel 局部作用域查找替换：仅在当前框选区域内执行精准文本替换（绝不误改表内其他区域，单步撤销）
   */
  _replaceInSelection(findText, replaceText = "", opts = {}) {
    if (!this.sheet) return { ok: false, replacedCells: 0, replacedHits: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法执行选区替换", "warn");
      return { ok: false, replacedCells: 0, replacedHits: 0 };
    }
    const needle = String(findText ?? "");
    const repl = String(replaceText ?? "");
    if (!needle) {
      showToast("请输入要查找的内容", "info");
      return { ok: false, replacedCells: 0, replacedHits: 0 };
    }
    const matchCase = Boolean(opts.matchCase);
    const wholeCell = Boolean(opts.wholeCell);
    const skipFormulas = opts.skipFormulas !== false;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const escRe = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escRe, matchCase ? "g" : "gi");

    const ops = [];
    let replacedHits = 0;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || cell.value === undefined || cell.value === null) continue;
        const s = String(cell.value);
        if (skipFormulas && s.trim().startsWith("=")) continue;
        if (wholeCell) {
          const matched = matchCase ? (s === needle) : (s.toLowerCase() === needle.toLowerCase());
          if (matched && s !== repl) {
            replacedHits++;
            ops.push({ cell, nextVal: repl });
          }
        } else {
          const matches = s.match(re);
          if (matches && matches.length) {
            const nextVal = s.replace(re, repl);
            if (nextVal !== s) {
              replacedHits += matches.length;
              ops.push({ cell, nextVal });
            }
          }
        }
      }
    }
    if (!ops.length) {
      showToast(`当前选区未找到「${needle}」`, "info");
      return { ok: false, replacedCells: 0, replacedHits: 0 };
    }
    this.snapshot(`选区查找替换 (${ops.length} 格)`);
    ops.forEach(({ cell, nextVal }) => { cell.value = nextVal; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在选区内替换 ${ops.length} 个单元格（共 ${replacedHits} 处）`, "ok");
    return { ok: true, replacedCells: ops.length, replacedHits };
  }

  /** 打开「仅限当前选区的精准查找替换」弹窗 */
  _openSelectionReplaceModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetSelReplaceModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetSelReplaceModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:380px;max-width:94vw;">
        <div class="modal-head">
          <h3>仅限当前选区查找与替换</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="ssr2Close">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>查找内容</label><input id="ssr2Find" type="text" class="input-sm" placeholder="输入待替换文本" />
          <label>替换为</label><input id="ssr2Repl" type="text" class="input-sm" placeholder="留空表示删除匹配项" />
          <label>选项</label>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="ssr2Case" />区分大小写</label>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="ssr2Whole" />整格匹配</label>
            <label style="display:flex;align-items:center;gap:4px;cursor:pointer;"><input type="checkbox" id="ssr2SkipF" checked />跳过公式</label>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="ssr2Cancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="ssr2Run">选区内替换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#ssr2Close").onclick = close;
    mask.querySelector("#ssr2Cancel").onclick = close;
    mask.querySelector("#ssr2Run").onclick = () => {
      const res = this._replaceInSelection(
        mask.querySelector("#ssr2Find").value,
        mask.querySelector("#ssr2Repl").value,
        {
          matchCase: mask.querySelector("#ssr2Case").checked,
          wholeCell: mask.querySelector("#ssr2Whole").checked,
          skipFormulas: mask.querySelector("#ssr2SkipF").checked,
        }
      );
      if (res.ok) close();
    };
    setTimeout(() => mask.querySelector("#ssr2Find")?.focus(), 10);
  }

  /**
   * 借鉴分类台账报表美化高频需求：遍历选区各列，将纵向连续相同的非空非公式单元格自动合并为跨行居中大单元格（跳过与已有合并冲突区，原生支持 .xlsx 真合并导出，单步撤销）
   */
  _mergeAdjacentIdenticalInSelection() {
    if (!this.sheet) return { ok: false, mergedGroups: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法合并单元格", "warn");
      return { ok: false, mergedGroups: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请纵向框选至少 2 行单元格再执行同类相邻合并", "info");
      return { ok: false, mergedGroups: 0 };
    }
    const cells = this.sheet.cells || {};
    const existingMerges = Array.isArray(this.sheet.merges) ? this.sheet.merges : [];
    const inExistingMerge = (r, c) => existingMerges.some((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);

    const newMerges = [];
    for (let c = c1; c <= c2; c++) {
      let runStart = r1;
      let runVal = null;
      const flushRun = (endR) => {
        if (runVal !== null && endR > runStart) {
          newMerges.push({ r1: runStart, c1: c, r2: endR, c2: c });
        }
      };
      for (let r = r1; r <= r2; r++) {
        if (inExistingMerge(r, c)) {
          flushRun(r - 1);
          runVal = null;
          runStart = r + 1;
          continue;
        }
        const raw = cells[`${r},${c}`]?.value;
        const s = raw !== undefined && raw !== null ? String(raw).trim() : "";
        if (!s || s.startsWith("=")) {
          flushRun(r - 1);
          runVal = null;
          runStart = r + 1;
          continue;
        }
        if (runVal === null) {
          runVal = s;
          runStart = r;
        } else if (s !== runVal) {
          flushRun(r - 1);
          runVal = s;
          runStart = r;
        }
      }
      flushRun(r2);
    }

    if (!newMerges.length) {
      showToast("选区各列未发现可合并的纵向连续相同单元格", "info");
      return { ok: false, mergedGroups: 0 };
    }
    this.snapshot(`合并纵向相邻相同单元格 (${newMerges.length} 组)`);
    this.sheet.merges = [...existingMerges, ...newMerges];
    newMerges.forEach((m) => {
      const master = cells[`${m.r1},${m.c1}`];
      if (master) {
        master.style = { ...(master.style || { border: true }), align: master.style?.align || "center", valign: "middle" };
      }
      for (let r = m.r1 + 1; r <= m.r2; r++) {
        if (cells[`${r},${m.c1}`]) cells[`${r},${m.c1}`].value = "";
      }
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已合并 ${newMerges.length} 组纵向相邻相同单元格`, "ok");
    return { ok: true, mergedGroups: newMerges.length, merges: newMerges };
  }

  /**
   * 借鉴报表统计收尾刚需：自动识别选区内所有数值列，在选区正下方一次性追加 4 行原生动态公式块
   * （合计 =SUM / 均值 =AVERAGE / 最大值 =MAX / 最小值 =MIN），前后端真 .xlsx 全动态求值（单步撤销）
   */
  _appendSummaryStatsBlock() {
    if (!this.sheet) return { ok: false, numericCols: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法追加统计公式块", "warn");
      return { ok: false, numericCols: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请框选包含至少 2 行数据的区域再追加统计公式块", "info");
      return { ok: false, numericCols: 0 };
    }
    const cells = (this.sheet.cells = this.sheet.cells || {});
    // 判断 r1 是否为文本表头行
    let r1IsHeader = false;
    if (r2 - r1 >= 2) {
      let hasTxt = false;
      let hasNum = false;
      for (let c = c1; c <= c2; c++) {
        const s = String(cells[`${r1},${c}`]?.value ?? "").trim();
        if (!s) continue;
        if (s.startsWith("=") || /^[+-]?\d+(\.\d+)?%?$/.test(s.replace(/,/g, ""))) hasNum = true;
        else hasTxt = true;
      }
      if (hasTxt && !hasNum) r1IsHeader = true;
    }
    const dataR1 = r1IsHeader ? r1 + 1 : r1;
    const numCols = [];
    for (let c = c1; c <= c2; c++) {
      let nCnt = 0;
      for (let r = dataR1; r <= r2; r++) {
        const raw = cells[`${r},${c}`]?.value;
        if (raw === undefined || raw === null || String(raw).trim() === "") continue;
        const s = String(raw).trim();
        if (s.startsWith("=")) { nCnt++; continue; }
        if (/^[+-]?\d+(\.\d+)?$/.test(s.replace(/[,¥$￥%\s]/g, ""))) nCnt++;
      }
      if (nCnt > 0) numCols.push(c);
    }
    if (!numCols.length) {
      showToast("选区未检测到可汇总的数值列", "info");
      return { ok: false, numericCols: 0 };
    }

    const labelCol = c1 < numCols[0] ? c1 : (c1 > 0 ? c1 - 1 : -1);
    const defs = [
      { label: "合计", fn: "SUM", bg: "#EFF6FF", fmt: "number2" },
      { label: "均值", fn: "AVERAGE", bg: "#F8FAFC", fmt: "number2" },
      { label: "最大值", fn: "MAX", bg: "#F8FAFC", fmt: "number2" },
      { label: "最小值", fn: "MIN", bg: "#F8FAFC", fmt: "number2" },
    ];
    this.snapshot(`底部追加 4 行统计公式块 (${numCols.length} 列)`);
    const baseRow = r2 + 1;
    if (baseRow + defs.length + 1 > (this.sheet.rows || 10)) {
      this.sheet.rows = baseRow + defs.length + 2;
    }
    defs.forEach((d, idx) => {
      const rr = baseRow + idx;
      if (labelCol >= 0) {
        cells[`${rr},${labelCol}`] = {
          value: d.label,
          style: { bold: true, align: "center", bg: d.bg, border: true },
        };
      }
      numCols.forEach((c) => {
        const colL = colToLetters(c);
        cells[`${rr},${c}`] = {
          value: `=${d.fn}(${colL}${dataR1 + 1}:${colL}${r2 + 1})`,
          style: { bold: idx === 0, align: "right", bg: d.bg, border: true, format: d.fmt },
        };
      });
    });

    this.sel = { r1: baseRow, c1: labelCol >= 0 ? labelCol : c1, r2: baseRow + defs.length - 1, c2 };
    this.renderAll ? this.renderAll() : this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已在底部追加合计/均值/最大值/最小值 4 行动态公式（覆盖 ${numCols.length} 个数值列）`, "ok");
    return { ok: true, numericCols: numCols.length, startRow: baseRow, endRow: baseRow + 3 };
  }

  /**
   * 借鉴财务/电量结算消除尾差痛点：将选区内数值按指定精度真实舍入（round / ceil / floor，跳过公式与非数字文本，单步撤销）
   */
  _batchRoundSelection(digits = 2, mode = "round") {
    if (!this.sheet) return { ok: false, updatedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法批量舍入", "warn");
      return { ok: false, updatedCount: 0 };
    }
    const d = Math.max(0, Math.min(6, Math.floor(Number(digits ?? 2))));
    const factor = 10 ** d;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const ops = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || cell.value === undefined || cell.value === null) continue;
        const s = String(cell.value).trim();
        if (!s || s.startsWith("=")) continue;
        const clean = s.replace(/,/g, "");
        if (!/^[+-]?\d+(\.\d+)?$/.test(clean)) continue;
        const num = Number(clean);
        if (!Number.isFinite(num)) continue;
        let nextNum;
        if (mode === "ceil") nextNum = Math.ceil(num * factor - 1e-12) / factor;
        else if (mode === "floor") nextNum = Math.floor(num * factor + 1e-12) / factor;
        else nextNum = Math.round((num + Number.EPSILON) * factor) / factor;
        nextNum = Number(nextNum.toFixed(d));
        if (nextNum !== cell.value) ops.push({ cell, nextNum });
      }
    }
    if (!ops.length) {
      showToast("选区数值已满足目标精度，无需舍入调整", "info");
      return { ok: false, updatedCount: 0 };
    }
    const modeLbl = mode === "ceil" ? "向上取整" : (mode === "floor" ? "向下取整" : "四舍五入");
    this.snapshot(`选区数值批量${modeLbl} (${d}位 / ${ops.length} 格)`);
    ops.forEach(({ cell, nextNum }) => { cell.value = nextNum; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${ops.length} 个数值的 ${d} 位小数${modeLbl}（尾差已消除）`, "ok");
    return { ok: true, updatedCount: ops.length, digits: d, mode };
  }

  /** 打开「选区数值批量精确舍入消尾差」弹窗 */
  _openBatchRoundModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetBatchRoundModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetBatchRoundModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>选区数值精确舍入 (消除尾差)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="sbrClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>舍入方式</label>
          <select id="sbrMode" class="input-sm">
            <option value="round" selected>四舍五入 (ROUND)</option>
            <option value="ceil">向上取整 (CEIL)</option>
            <option value="floor">向下取整 (FLOOR)</option>
          </select>
          <label>保留小数</label>
          <select id="sbrDigits" class="input-sm">
            <option value="0">0 位 (整数)</option>
            <option value="1">1 位小数</option>
            <option value="2" selected>2 位小数</option>
            <option value="3">3 位小数</option>
            <option value="4">4 位小数</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="sbrCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="sbrRun">应用舍入</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#sbrClose").onclick = close;
    mask.querySelector("#sbrCancel").onclick = close;
    mask.querySelector("#sbrRun").onclick = () => {
      this._batchRoundSelection(Number(mask.querySelector("#sbrDigits").value), mask.querySelector("#sbrMode").value);
      close();
    };
  }

  /**
   * 借鉴 Excel / Power Query 文本转换：将选区英文与编码批量转为全大写 / 全小写 / 词首大写 / snake_case（跳过公式与纯数字，单步撤销）
   * @param {"upper"|"lower"|"title"|"snake"} mode
   */
  _changeSelectionCase(mode = "upper") {
    if (!this.sheet) return { ok: false, updatedCount: 0 };
    if (this.sheet.protected) {
      showToast("当前工作表已受保护，无法转换大小写", "warn");
      return { ok: false, updatedCount: 0 };
    }
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = this.sheet.cells || {};
    const convert = (s) => {
      if (mode === "lower") return s.toLowerCase();
      if (mode === "title") return s.replace(/\b([A-Za-z])([A-Za-z]*)/g, (_, a, b) => a.toUpperCase() + b.toLowerCase());
      if (mode === "snake") {
        return s
          .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
          .replace(/[\s\-]+/g, "_")
          .replace(/_+/g, "_")
          .toLowerCase();
      }
      return s.toUpperCase();
    };
    const ops = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const cell = cells[`${r},${c}`];
        if (!cell || typeof cell.value !== "string") continue;
        const s = cell.value;
        if (!s.trim() || s.trim().startsWith("=")) continue;
        if (!/[A-Za-z]/.test(s)) continue;
        const nextV = convert(s);
        if (nextV !== s) ops.push({ cell, nextV });
      }
    }
    if (!ops.length) {
      showToast("选区未检测到需要转换大小写的英文/编码单元格", "info");
      return { ok: false, updatedCount: 0 };
    }
    this.snapshot(`选区文本大小写转换 (${mode} / ${ops.length} 格)`);
    ops.forEach(({ cell, nextV }) => { cell.value = nextV; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已完成 ${ops.length} 个单元格的文本风格转换`, "ok");
    return { ok: true, updatedCount: ops.length, mode };
  }

  /** 打开「选区英文/编码大小写与命名风格转换」弹窗 */
  _openChangeCaseModal() {
    if (!this.sheet) return;
    const old = document.getElementById("sheetChangeCaseModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "sheetChangeCaseModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>英文 / 编码大小写与风格转换</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="scc2Close">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:grid;grid-template-columns:72px 1fr;gap:8px;align-items:center;font-size:12px;">
          <label>目标风格</label>
          <select id="scc2Mode" class="input-sm">
            <option value="upper" selected>全大写 (EQ_01_MW)</option>
            <option value="lower">全小写 (eq_01_mw)</option>
            <option value="title">单词首字母大写 (Power Station)</option>
            <option value="snake">下划线命名 (power_station)</option>
          </select>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="scc2Cancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="scc2Run">应用转换</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#scc2Close").onclick = close;
    mask.querySelector("#scc2Cancel").onclick = close;
    mask.querySelector("#scc2Run").onclick = () => {
      this._changeSelectionCase(mask.querySelector("#scc2Mode").value);
      close();
    };
  }

  /**
   * 借鉴 Excel 经营/工程分析派生列：在选中数值列右侧一键生成「占比列 (%)」或「逐行增量列 (Δ)」真实动态公式
   * @param {"share"|"delta"} kind
   */
  _addDerivedAnalysisColumn(kind = "share") {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) {
      showToast("请先选中同一列中至少 2 行数值区域", "info");
      return null;
    }
    const srcCol = c1;
    const dstCol = c2 + 1;
    const colL = colToLetters(srcCol);
    this.snapshot(kind === "delta" ? "生成逐行增量列 (Δ)" : "生成占比分析列 (%)");
    if (dstCol + 1 > (this.sheet.cols || 10)) this.sheet.cols = dstCol + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});

    if (r1 > 0 && !cells[`${r1 - 1},${dstCol}`]?.value) {
      cells[`${r1 - 1},${dstCol}`] = {
        value: kind === "delta" ? "较上期Δ" : "占比",
        style: { bold: true, bg: "#EFF6FF", border: true, align: "center" },
      };
    }

    let formulaCount = 0;
    const sumRangeAbs = `$${colL}$${r1 + 1}:$${colL}$${r2 + 1}`;
    for (let r = r1; r <= r2; r++) {
      const curAddr = `${colL}${r + 1}`;
      if (kind === "delta") {
        if (r === r1) {
          cells[`${r},${dstCol}`] = { value: "—", style: { align: "center", border: true, color: "#64748B" } };
        } else {
          const prevAddr = `${colL}${r}`;
          cells[`${r},${dstCol}`] = { value: `=${curAddr}-${prevAddr}`, style: { align: "right", border: true } };
          formulaCount++;
        }
      } else {
        cells[`${r},${dstCol}`] = {
          value: `=${curAddr}/SUM(${sumRangeAbs})`,
          style: { format: "percent_ratio", align: "right", border: true },
        };
        formulaCount++;
      }
    }
    this.sel = { r1, c1: dstCol, r2, c2: dstCol };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return { kind, dstCol, formulaCount };
  }

  /** 弹出全选择题「一键生成派生分析列」配置窗 */
  _openDerivedColumnModal() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "在选区右侧生成派生分析列",
      okText: "生成公式列",
      fields: [
        {
          name: "kind",
          label: "分析列类型",
          type: "select",
          value: "share",
          options: [
            { value: "share", label: "占比列 (%)：=B2/SUM($B$2:$B$N)" },
            { value: "delta", label: "逐行增量列 (Δ)：=B3-B2" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const res = this._addDerivedAnalysisColumn(vals.kind || "share");
        if (res) showToast(`已在 ${colToLetters(res.dstCol)} 列生成 ${res.formulaCount} 条分析公式`, "ok");
      },
    });
  }

  /**
   * 借鉴 Excel `F4` 批量引用锁定：将选区内全部公式的单元格引用一键切换为绝对引用 ($A$1) 或相对引用 (A1)
   * @param {boolean|null} forceAbsolute null 时自动判定（有相对引用则全锁，全锁则全解）
   */
  _batchToggleFormulaAbsRefs(forceAbsolute = null) {
    if (!this.sheet) return { toAbsolute: true, changedCount: 0 };
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const refRe = /(?<![A-Za-z0-9_])(\$?)([A-Z]{1,3})(\$?)(\d+)(?!\s*\()/gi;
    const formulaKeys = [];
    let hasRelative = false;

    const transformOutsideQuotes = (expr, fn) => {
      let out = "";
      let inStr = false;
      let buf = "";
      for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if (ch === '"') {
          if (!inStr) { out += fn(buf); buf = ""; inStr = true; out += ch; }
          else { inStr = false; out += ch; }
        } else if (inStr) {
          out += ch;
        } else {
          buf += ch;
        }
      }
      if (buf) out += fn(buf);
      return out;
    };

    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        const raw = cells[k]?.value;
        if (typeof raw !== "string") continue;
        const s = raw.trim();
        if (!s.startsWith("=") || /^=(?:PY|PYTHON)\b/i.test(s)) continue;
        formulaKeys.push({ k, s });
        if (forceAbsolute === null && !hasRelative) {
          transformOutsideQuotes(s, (seg) => {
            refRe.lastIndex = 0;
            let m;
            while ((m = refRe.exec(seg)) !== null) {
              if (m[1] !== "$" || m[3] !== "$") { hasRelative = true; break; }
            }
            return seg;
          });
        }
      }
    }
    const toAbs = forceAbsolute === null ? hasRelative : Boolean(forceAbsolute);
    const patches = [];
    formulaKeys.forEach(({ k, s }) => {
      const next = transformOutsideQuotes(s, (seg) =>
        seg.replace(refRe, (_, _d1, col, _d2, row) => (toAbs ? `$${col.toUpperCase()}$${row}` : `${col.toUpperCase()}${row}`))
      );
      if (next !== s) patches.push({ k, next });
    });
    if (!patches.length) return { toAbsolute: toAbs, changedCount: 0 };
    this.snapshot(toAbs ? `批量锁定绝对引用 (${patches.length} 格)` : `批量切换相对引用 (${patches.length} 格)`);
    patches.forEach(({ k, next }) => { cells[k] = { ...(cells[k] || {}), value: next }; });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return { toAbsolute: toAbs, changedCount: patches.length };
  }

  /**
   * 借鉴 Excel 二维矩阵「快速行列交叉总计 (Quick Totals Row & Column)」：
   * 在选区右侧自动追加行合计列、底部追加列合计行及右下角总计格，并自动套用财务汇总样式
   */
  _addQuickTotalsRowAndCol() {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    const addCol = c2 > c1;
    const addRow = r2 > r1;
    if (!addCol && !addRow) {
      showToast("请先选中至少 2 个单元格组成的数值区域", "info");
      return null;
    }
    this.snapshot("生成选区行列交叉总计");
    const totalR = addRow ? r2 + 1 : r2;
    const totalC = addCol ? c2 + 1 : c2;
    if (totalR + 1 > (this.sheet.rows || 14)) this.sheet.rows = totalR + 1;
    if (totalC + 1 > (this.sheet.cols || 10)) this.sheet.cols = totalC + 1;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const sumSt = { bold: true, bg: "#F1F5F9", border: true };
    const grandSt = { bold: true, bg: "#DBEAFE", border: true, borderBottom: "double" };
    let formulaCount = 0;

    if (addCol) {
      if (r1 > 0 && !cells[`${r1 - 1},${totalC}`]?.value) {
        cells[`${r1 - 1},${totalC}`] = { value: "合计", style: { bold: true, bg: "#EFF6FF", border: true, align: "center" } };
      }
      for (let r = r1; r <= r2; r++) {
        cells[`${r},${totalC}`] = { value: `=SUM(${toA1(r, c1)}:${toA1(r, c2)})`, style: { ...sumSt } };
        formulaCount++;
      }
    }
    if (addRow) {
      if (c1 > 0 && !cells[`${totalR},${c1 - 1}`]?.value) {
        cells[`${totalR},${c1 - 1}`] = { value: "合计", style: { bold: true, bg: "#EFF6FF", border: true, align: "center" } };
      }
      for (let c = c1; c <= c2; c++) {
        cells[`${totalR},${c}`] = { value: `=SUM(${toA1(r1, c)}:${toA1(r2, c)})`, style: { ...sumSt, borderBottom: "double" } };
        formulaCount++;
      }
    }
    if (addRow && addCol) {
      cells[`${totalR},${totalC}`] = { value: `=SUM(${toA1(r1, totalC)}:${toA1(r2, totalC)})`, style: { ...grandSt } };
      formulaCount++;
    }
    this.sel = { r1, c1, r2: totalR, c2: totalC };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已生成 ${formulaCount} 个行列合计公式`, "ok");
    return { totalRow: totalR, totalCol: totalC, formulaCount };
  }

  /**
   * 借鉴 Excel「公式批量转为静态值 (Convert Formulas to Values)」：将选区内可静态求值的公式固化为当前数值结果（保留动态绑定）
   */
  _convertFormulasToValues() {
    if (!this.sheet) return 0;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const patches = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        const raw = cells[k]?.value;
        if (typeof raw !== "string") continue;
        const s = raw.trim();
        if (!s.startsWith("=") || s.includes("#{") || /^=(?:PY|PYTHON)\b/i.test(s)) continue;
        const ev = this._evalDesignStaticFormula(s, 0, this.sheet, new Map());
        if (ev === null || ev === undefined) continue;
        if (typeof ev === "string" && ev.startsWith("#")) continue;
        patches.push({ k, val: ev });
      }
    }
    if (!patches.length) {
      showToast("当前选区无可固化的静态公式（动态绑定与错误公式已跳过）", "info");
      return 0;
    }
    this.snapshot(`公式转静态值 (${patches.length} 格)`);
    patches.forEach(({ k, val }) => {
      cells[k] = { ...(cells[k] || {}), value: val };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已将 ${patches.length} 个公式单元格固化为静态值`, "ok");
    return patches.length;
  }

  /**
   * 借鉴 Excel「数据分析 · 描述性统计 (Descriptive Statistics)」：
   * 计算选区（含公式静态求值结果）的样本数、求和、均值、中位数、Q1/Q3 四分位数、样本/总体标准差、方差、最值与极差
   */
  _computeDescriptiveStats() {
    if (!this.sheet) return null;
    const { r1, c1, r2, c2 } = this.normSel;
    const vals = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        let raw = this.getCell(r, c)?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, this.sheet, new Map());
          if (ev === null || ev === undefined) continue;
          raw = ev;
        }
        const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[,¥$￥\s]/g, ""));
        if (Number.isFinite(n)) vals.push(n);
      }
    }
    if (!vals.length) return null;
    const sorted = [...vals].sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const quantile = (p) => {
      if (n === 1) return sorted[0];
      const pos = (n - 1) * p;
      const base = Math.floor(pos);
      const rest = pos - base;
      return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
    };
    const median = quantile(0.5);
    const q1 = quantile(0.25);
    const q3 = quantile(0.75);
    const min = sorted[0];
    const max = sorted[n - 1];
    const range = max - min;
    const sqDiffSum = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0);
    const variancePop = sqDiffSum / n;
    const varianceSample = n > 1 ? sqDiffSum / (n - 1) : 0;
    const rnd = (v) => Number(Number(v).toFixed(6));
    return {
      rangeAddr: `${toA1(r1, c1)}:${toA1(r2, c2)}`,
      count: n,
      sum: rnd(sum),
      mean: rnd(mean),
      median: rnd(median),
      q1: rnd(q1),
      q3: rnd(q3),
      min: rnd(min),
      max: rnd(max),
      range: rnd(range),
      varianceSample: rnd(varianceSample),
      stdDevSample: rnd(Math.sqrt(varianceSample)),
      stdDevPop: rnd(Math.sqrt(variancePop)),
    };
  }

  /** 将描述性统计结果一键输出为规范新工作表 */
  _exportDescriptiveStatsToSheet(stats) {
    if (!stats || !this.report?.config?.sheets) return null;
    const sheets = this.report.config.sheets;
    this.snapshot("导出描述性统计新工作表");
    let name = "描述统计";
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `描述统计${seq++}`;
    const pairs = [
      ["统计指标", `数值（选区 ${stats.rangeAddr}）`],
      ["样本数 (N)", stats.count],
      ["总和 (SUM)", stats.sum],
      ["算术均值 (MEAN)", stats.mean],
      ["中位数 (MEDIAN)", stats.median],
      ["下四分位 (Q1 · 25%)", stats.q1],
      ["上四分位 (Q3 · 75%)", stats.q3],
      ["最小值 (MIN)", stats.min],
      ["最大值 (MAX)", stats.max],
      ["极差 (MAX-MIN)", stats.range],
      ["样本标准差 (STDEV.S)", stats.stdDevSample],
      ["总体标准差 (STDEV.P)", stats.stdDevPop],
      ["样本方差 (VAR.S)", stats.varianceSample],
    ];
    const outCells = {};
    pairs.forEach(([k, v], rIdx) => {
      const hdrSt = rIdx === 0 ? { bold: true, bg: "#EFF6FF", border: true } : { border: true };
      outCells[`${rIdx},0`] = { value: k, style: hdrSt };
      outCells[`${rIdx},1`] = { value: v, style: { ...hdrSt, align: rIdx === 0 ? "left" : "right" } };
    });
    sheets.push({
      name,
      rows: pairs.length + 2,
      cols: 6,
      colWidths: { 0: 190, 1: 160 },
      rowHeights: {},
      merges: [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    });
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: pairs.length - 1, c2: 1 };
    this.renderAll?.();
    return name;
  }

  /** 打开 Excel 风格「描述性统计分析」弹窗 */
  _openDescriptiveStatsModal() {
    const stats = this._computeDescriptiveStats();
    if (!stats) {
      showToast("当前选区内未找到可统计的有效数值单元格", "info");
      return;
    }
    const items = [
      ["样本数 (N)", stats.count],
      ["总和 (SUM)", stats.sum],
      ["算术均值 (MEAN)", stats.mean],
      ["中位数 (MEDIAN)", stats.median],
      ["下四分位 Q1 (25%)", stats.q1],
      ["上四分位 Q3 (75%)", stats.q3],
      ["最小值 (MIN)", stats.min],
      ["最大值 (MAX)", stats.max],
      ["极差 (MAX - MIN)", stats.range],
      ["样本标准差 (STDEV.S)", stats.stdDevSample],
      ["总体标准差 (STDEV.P)", stats.stdDevPop],
      ["样本方差 (VAR.S)", stats.varianceSample],
    ];
    const old = document.getElementById("rptDescStatsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptDescStatsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:430px;max-width:94vw;">
        <div class="modal-head">
          <h3>描述性统计分析 <span class="mono" style="font-size:11px;color:var(--accent);">${stats.rangeAddr}</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="dsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;max-height:360px;overflow-y:auto;">
          <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="text-align:left;padding:4px 6px;">统计量</th>
                <th style="text-align:right;padding:4px 6px;">计算结果</th>
              </tr>
            </thead>
            <tbody>
              ${items.map(([k, v]) => `
                <tr>
                  <td style="padding:4px 6px;vertical-align:middle;">${k}</td>
                  <td class="mono" style="padding:4px 6px;text-align:right;font-weight:700;color:var(--accent);vertical-align:middle;">${v}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="dsExportBtn">写入新工作表</button>
          <button type="button" class="btn btn-xs" id="dsOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#dsClose").onclick = close;
    mask.querySelector("#dsOk").onclick = close;
    mask.querySelector("#dsExportBtn").onclick = () => {
      const nm = this._exportDescriptiveStatsToSheet(stats);
      close();
      if (nm) showToast(`已生成描述性统计工作表「${nm}」`, "ok");
    };
  }

  /**
   * 一键删除当前选区（或单格选中时整表）中全部单元格均为空的空白行（自底向上安全删除并同步更新公式引用）
   */
  _deleteBlankRowsInSelection() {
    if (!this.sheet) return 0;
    const totalRows = Math.max(1, Number(this.sheet.rows || 14));
    const totalCols = Math.max(1, Number(this.sheet.cols || 10));
    let { r1, r2 } = this.normSel;
    if (r1 === r2) { r1 = 0; r2 = totalRows - 1; }
    const cells = this.sheet.cells || {};
    const blankRows = [];
    for (let r = r1; r <= r2; r++) {
      let hasAny = false;
      for (let c = 0; c < totalCols; c++) {
        const v = cells[`${r},${c}`]?.value;
        if (v !== undefined && v !== null && String(v).trim() !== "") { hasAny = true; break; }
      }
      if (!hasAny) blankRows.push(r);
    }
    // 至少保留 1 行防止把工作表删空
    if (blankRows.length >= totalRows) blankRows.pop();
    if (!blankRows.length) {
      showToast("选区范围内未发现完全空白的行", "info");
      return 0;
    }
    // 合并连续空白行区间，自底向上批量删除以减少重算与快照开销
    const ranges = [];
    for (let i = blankRows.length - 1; i >= 0; i--) {
      const r = blankRows[i];
      const last = ranges[ranges.length - 1];
      if (last && last.start === r + 1) last.start = r;
      else ranges.push({ start: r, end: r });
    }
    for (const rg of ranges) {
      this.deleteRows(rg.start, rg.end);
    }
    showToast(`已删除 ${blankRows.length} 个完全空白行`, "ok");
    return blankRows.length;
  }

  /**
   * 借鉴 Excel 数据清洗「文本批量规整 (Clean Text)」：支持 TRIM / 去换行 / 全角转半角 / 大小写 / 批量前后缀（自动跳过公式格）
   * @param {"trim"|"strip_newlines"|"halfwidth"|"upper"|"lower"|"prefix"|"suffix"} op
   * @param {string} extra 前缀或后缀内容
   */
  _cleanSelectedText(op = "trim", extra = "") {
    if (!this.sheet) return 0;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const toHalfWidth = (str) =>
      str
        .replace(/\u3000/g, " ")
        .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
    const patches = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        const raw = cells[k]?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        const s = String(raw);
        if (s.trim().startsWith("=")) continue;
        let next = s;
        if (op === "trim") next = s.trim().replace(/[ \t]{2,}/g, " ");
        else if (op === "strip_newlines") next = s.replace(/[\r\n\t]+/g, " ").trim();
        else if (op === "halfwidth") next = toHalfWidth(s);
        else if (op === "upper") next = s.toUpperCase();
        else if (op === "lower") next = s.toLowerCase();
        else if (op === "prefix") next = `${extra}${s}`;
        else if (op === "suffix") next = `${s}${extra}`;
        if (next !== s) patches.push({ k, next });
      }
    }
    if (!patches.length) return 0;
    this.snapshot(`文本批量清洗 (${patches.length} 格)`);
    patches.forEach(({ k, next }) => {
      cells[k] = { ...(cells[k] || {}), value: next };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return patches.length;
  }

  /** 弹出 Excel 风格「选区文本批量清洗」配置窗 */
  _openCleanTextModal() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "选区文本批量清洗",
      okText: "立即清洗",
      fields: [
        {
          name: "op",
          label: "清洗规则",
          type: "select",
          value: "trim",
          options: [
            { value: "trim", label: "去除首尾空格与多余连续空格 (TRIM)" },
            { value: "strip_newlines", label: "清除单元格内换行符与制表符" },
            { value: "halfwidth", label: "全角字母/数字/符号转半角" },
            { value: "upper", label: "英文字母全部转大写 (UPPER)" },
            { value: "lower", label: "英文字母全部转小写 (LOWER)" },
            { value: "prefix", label: "批量添加前缀（填写下方附加文本）" },
            { value: "suffix", label: "批量添加后缀（填写下方附加文本）" },
          ],
        },
        {
          name: "extra",
          label: "附加文本",
          type: "text",
          value: "",
          placeholder: "仅添加前缀/后缀时填写，如 MW 或 #",
        },
      ],
      onConfirm: (vals) => {
        const op = vals.op || "trim";
        const extra = String(vals.extra || "");
        if ((op === "prefix" || op === "suffix") && !extra) {
          showToast("请输入要添加的前缀或后缀文本", "info");
          return;
        }
        const n = this._cleanSelectedText(op, extra);
        if (n > 0) showToast(`已清洗 ${n} 个文本单元格`, "ok");
        else showToast("选区内没有需要清洗变更的文本单元格", "info");
      },
    });
  }

  /**
   * 借鉴 Excel「选区原地行列转置 (Transpose In-Place)」：直接将选中矩形区域原地行列互换（含值/样式/批注）并选中新区域
   */
  _transposeSelectionInPlace() {
    if (!this.sheet) return false;
    const { r1, c1, r2, c2 } = this.normSel;
    const rowCnt = r2 - r1 + 1;
    const colCnt = c2 - c1 + 1;
    if (rowCnt <= 1 && colCnt <= 1) {
      showToast("请先选中至少 2 个单元格组成的区域再执行转置", "info");
      return false;
    }
    const newR2 = r1 + colCnt - 1;
    const newC2 = c1 + rowCnt - 1;
    const maxR = Math.max(r2, newR2);
    const maxC = Math.max(c2, newC2);
    const hasMergeConflict = (this.sheet.merges || []).some(
      (m) => !(m.r2 < r1 || m.r1 > maxR || m.c2 < c1 || m.c1 > maxC)
    );
    if (hasMergeConflict) {
      showToast("转置涉及区域内包含合并单元格，请先拆分合并格后再转置", "warn");
      return false;
    }

    this.snapshot(`选区原地转置 (${rowCnt}×${colCnt} → ${colCnt}×${rowCnt})`);
    if (newR2 + 1 > (this.sheet.rows || 14)) this.sheet.rows = newR2 + 1;
    if (newC2 + 1 > (this.sheet.cols || 10)) this.sheet.cols = newC2 + 1;

    const cells = (this.sheet.cells = this.sheet.cells || {});
    const matrix = [];
    for (let dr = 0; dr < rowCnt; dr++) {
      const rowArr = [];
      for (let dc = 0; dc < colCnt; dc++) {
        const k = `${r1 + dr},${c1 + dc}`;
        rowArr.push(cells[k] ? JSON.parse(JSON.stringify(cells[k])) : null);
        delete cells[k];
      }
      matrix.push(rowArr);
    }
    for (let dr = 0; dr < rowCnt; dr++) {
      for (let dc = 0; dc < colCnt; dc++) {
        const item = matrix[dr][dc];
        const nk = `${r1 + dc},${c1 + dr}`;
        if (item) cells[nk] = item;
        else delete cells[nk];
      }
    }
    this.sel = { r1, c1, r2: newR2, c2: newC2 };
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(`已将 ${rowCnt}×${colCnt} 区域原地转置为 ${colCnt}×${rowCnt}`, "ok");
    return true;
  }

  /**
   * 借鉴 Excel 数据清洗「空白格一键补齐 (Fill Blanks)」：支持用上方/左侧最近非空值补齐，或统一填充 0 / —
   * @param {"above"|"left"|"zero"|"dash"} mode
   */
  _fillBlankCells(mode = "above") {
    if (!this.sheet) return 0;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const isBlank = (r, c) => {
      const v = cells[`${r},${c}`]?.value;
      return v === undefined || v === null || String(v).trim() === "";
    };
    const patches = [];
    if (mode === "above") {
      for (let c = c1; c <= c2; c++) {
        let lastVal = null;
        for (let r = r1; r <= r2; r++) {
          if (!isBlank(r, c)) lastVal = cells[`${r},${c}`].value;
          else if (lastVal !== null) patches.push({ r, c, val: lastVal });
        }
      }
    } else if (mode === "left") {
      for (let r = r1; r <= r2; r++) {
        let lastVal = null;
        for (let c = c1; c <= c2; c++) {
          if (!isBlank(r, c)) lastVal = cells[`${r},${c}`].value;
          else if (lastVal !== null) patches.push({ r, c, val: lastVal });
        }
      }
    } else {
      const fillVal = mode === "zero" ? 0 : "—";
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          if (isBlank(r, c)) patches.push({ r, c, val: fillVal });
        }
      }
    }
    if (!patches.length) return 0;
    this.snapshot(`空白格补齐 (${patches.length} 格)`);
    patches.forEach(({ r, c, val }) => {
      const k = `${r},${c}`;
      cells[k] = { ...(cells[k] || {}), value: val };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return patches.length;
  }

  /** 弹出全选择题「空白格一键补齐」配置窗 */
  _openFillBlanksModal() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "选区空白格一键补齐",
      okText: "立即填充",
      fields: [
        {
          name: "mode",
          label: "补齐方式",
          type: "select",
          value: "above",
          options: [
            { value: "above", label: "用上方最近非空值向下补齐（拆分合并格必备）" },
            { value: "left", label: "用左侧最近非空值向右补齐" },
            { value: "zero", label: "空白格统一填充 0" },
            { value: "dash", label: "空白格统一填充 —" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const n = this._fillBlankCells(vals.mode || "above");
        if (n > 0) showToast(`已补齐 ${n} 个空白单元格`, "ok");
        else showToast("当前选区内没有可补齐的空白单元格", "info");
      },
    });
  }

  /**
   * 借鉴 Excel 财务/工程高频单位换算「数值批量变换」：对选区内所有纯数值格执行缩放、取整或取绝对值（跳过公式与文本）
   * @param {"div10000"|"mul0001"|"mul1000"|"mul10000"|"round0"|"round2"|"abs"|"negate"} op
   */
  _transformSelectedNumbers(op = "round2") {
    if (!this.sheet) return 0;
    const { r1, c1, r2, c2 } = this.normSel;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const targets = [];
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = `${r},${c}`;
        const raw = cells[k]?.value;
        if (raw === undefined || raw === null || raw === "") continue;
        if (typeof raw === "string" && raw.trim().startsWith("=")) continue;
        const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[,¥$￥\s]/g, ""));
        if (!Number.isFinite(n)) continue;
        let next = n;
        if (op === "div10000") next = Number((n / 10000).toFixed(6));
        else if (op === "mul0001") next = Number((n * 0.001).toFixed(6));
        else if (op === "mul1000") next = Number((n * 1000).toFixed(6));
        else if (op === "mul10000") next = Number((n * 10000).toFixed(6));
        else if (op === "round0") next = Math.round(n);
        else if (op === "round2") next = Number(n.toFixed(2));
        else if (op === "abs") next = Math.abs(n);
        else if (op === "negate") next = Number((-n).toFixed(6));
        targets.push({ k, next });
      }
    }
    if (!targets.length) return 0;
    this.snapshot(`数值批量变换 (${targets.length} 格)`);
    targets.forEach(({ k, next }) => {
      cells[k] = { ...(cells[k] || {}), value: next };
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return targets.length;
  }

  /** 弹出全选择题「数值批量单位换算与取整」配置窗 */
  _openTransformNumbersModal() {
    if (!this.sheet) return;
    openQuickFormModal({
      title: "选区数值批量换算 / 取整",
      okText: "立即变换",
      fields: [
        {
          name: "op",
          label: "变换规则",
          type: "select",
          value: "div10000",
          options: [
            { value: "div10000", label: "÷ 10000（元 → 万元）" },
            { value: "mul0001", label: "× 0.001（kW → MW / kg → t）" },
            { value: "mul1000", label: "× 1000（MW → kW）" },
            { value: "mul10000", label: "× 10000（万元 → 元）" },
            { value: "round0", label: "四舍五入取整" },
            { value: "round2", label: "四舍五入保留 2 位小数" },
            { value: "abs", label: "取绝对值 |x|" },
            { value: "negate", label: "正负号反转 (-x)" },
          ],
        },
      ],
      onConfirm: (vals) => {
        const n = this._transformSelectedNumbers(vals.op || "round2");
        if (n > 0) showToast(`已批量变换 ${n} 个数值单元格`, "ok");
        else showToast("当前选区内没有可变换的纯数值单元格（公式与文本自动跳过）", "info");
      },
    });
  }

  /**
   * 借鉴 Excel「审阅 · 显示所有批注」：扫描全工作簿所有工作表的单元格批注汇总
   */
  _collectAllComments() {
    const sheets = this.report?.config?.sheets || [];
    const out = [];
    sheets.forEach((sh, sIdx) => {
      Object.entries(sh?.cells || {}).forEach(([k, cell]) => {
        const cmt = String(cell?.comment || "").trim();
        if (!cmt) return;
        const [r, c] = k.split(",").map(Number);
        out.push({
          sheetIdx: sIdx,
          sheetName: sh.name || `Sheet${sIdx + 1}`,
          r,
          c,
          addr: toA1(r, c),
          comment: cmt,
          cellPreview: String(cell?.value ?? "").slice(0, 24) || "—",
        });
      });
    });
    return out;
  }

  /** 打开全工作簿「批注总览窗格」弹窗：支持关键字搜索、跨 Sheet 定位与删除 */
  _openAllCommentsModal() {
    if (!this.report) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("rptAllCommentsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptAllCommentsModal";
    mask.className = "modal-backdrop open";

    const renderBody = (kw = "") => {
      const all = this._collectAllComments();
      const q = String(kw || "").trim().toLowerCase();
      const list = q
        ? all.filter((x) => `${x.sheetName} ${x.addr} ${x.comment} ${x.cellPreview}`.toLowerCase().includes(q))
        : all;
      mask.innerHTML = `
        <div class="modal-card" style="width:580px;max-width:94vw;">
          <div class="modal-head">
            <h3>全工作簿批注总览 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${all.length})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="acClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:400px;overflow-y:auto;">
            <input class="ctrl-input" id="acFilterInp" value="${escH(kw)}" placeholder="按工作表、单元格或批注内容筛选..." />
            ${list.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:92px;">工作表</th>
                    <th style="text-align:left;padding:4px 6px;width:54px;">格</th>
                    <th style="text-align:left;padding:4px 6px;">批注内容</th>
                    <th style="text-align:center;padding:4px 6px;width:102px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${list.map((it, i) => `
                    <tr>
                      <td style="padding:4px 6px;vertical-align:middle;">${escH(it.sheetName)}</td>
                      <td class="mono" style="padding:4px 6px;font-weight:700;color:var(--accent);vertical-align:middle;">${it.addr}</td>
                      <td style="padding:4px 6px;vertical-align:middle;">${escH(it.comment)}</td>
                      <td style="padding:4px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                        <button type="button" class="btn btn-xs" data-ac-jump="${i}">定位</button>
                        <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-ac-del="${i}">删</button>
                      </td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:16px 8px;">${all.length ? "无匹配批注" : "当前工作簿暂无单元格批注"}</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs btn-primary" id="acOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#acClose").onclick = close;
      mask.querySelector("#acOk").onclick = close;
      const inp = mask.querySelector("#acFilterInp");
      inp.addEventListener("input", () => {
        const cur = inp.value;
        renderBody(cur);
        const nextInp = mask.querySelector("#acFilterInp");
        if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(cur.length, cur.length); }
      });
      mask.querySelectorAll("[data-ac-jump]").forEach((btn) => {
        btn.onclick = () => {
          const it = list[Number(btn.dataset.acJump)];
          if (!it) return;
          if (this.activeSheetIdx !== it.sheetIdx) {
            this.activeSheetIdx = it.sheetIdx;
            this.renderSheetTabs();
          }
          this.sel = { r1: it.r, c1: it.c, r2: it.r, c2: it.c };
          this.renderGrid();
          this.syncSelectionUI();
          close();
        };
      });
      mask.querySelectorAll("[data-ac-del]").forEach((btn) => {
        btn.onclick = () => {
          const it = list[Number(btn.dataset.acDel)];
          const sh = (this.report?.config?.sheets || [])[it?.sheetIdx];
          const cell = sh?.cells?.[`${it.r},${it.c}`];
          if (!cell) return;
          this.snapshot(`删除批注 ${it.sheetName}!${it.addr}`);
          delete cell.comment;
          this.renderGrid();
          renderBody(inp.value);
          showToast("已删除单元格批注", "ok");
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody("");
  }

  /**
   * 借鉴 Excel「数据 · 合并计算 (Consolidate)」：将多个同结构工作表的数值按坐标一键汇总生成新工作表
   * @param {number[]} sheetIndices 参与合并的工作表索引数组（至少 2 个）
   * @param {"sum"|"avg"|"count"|"max"|"min"} aggFn 聚合函数
   */
  _consolidateSheets(sheetIndices, aggFn = "sum") {
    const sheets = this.report?.config?.sheets || [];
    const picked = (Array.isArray(sheetIndices) ? sheetIndices : [])
      .map(Number)
      .filter((i, p, arr) => Number.isInteger(i) && i >= 0 && i < sheets.length && arr.indexOf(i) === p);
    if (picked.length < 2) return null;

    const fnLabels = { sum: "求和", avg: "均值", count: "计数", max: "最大值", min: "最小值" };
    const fnLbl = fnLabels[aggFn] || "求和";
    const baseSh = sheets[picked[0]];
    const rows = Math.max(...picked.map((i) => Number(sheets[i].rows || 14)));
    const cols = Math.max(...picked.map((i) => Number(sheets[i].cols || 10)));

    const numBuckets = new Map(); // "r,c" -> number[]
    const labelCells = new Map(); // "r,c" -> { value, style }

    picked.forEach((sIdx) => {
      const sh = sheets[sIdx];
      Object.entries(sh.cells || {}).forEach(([k, cell]) => {
        if (!cell) return;
        let raw = cell.value;
        if (raw === undefined || raw === null || raw === "") return;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw, 0, sh, new Map());
          if (ev !== null && ev !== undefined) raw = ev;
        }
        const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[,¥$￥\s]/g, ""));
        if (Number.isFinite(n) && String(raw).trim() !== "") {
          if (!numBuckets.has(k)) numBuckets.set(k, []);
          numBuckets.get(k).push(n);
          if (!labelCells.has(k) && cell.style) labelCells.set(k, { style: JSON.parse(JSON.stringify(cell.style)) });
        } else if (!labelCells.has(k)) {
          labelCells.set(k, { value: cell.value, style: cell.style ? JSON.parse(JSON.stringify(cell.style)) : {} });
        }
      });
    });

    const outCells = {};
    labelCells.forEach((info, k) => {
      if (info.value !== undefined) outCells[k] = { value: info.value, style: info.style || {} };
    });
    numBuckets.forEach((nums, k) => {
      let val = 0;
      if (aggFn === "avg") val = Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4));
      else if (aggFn === "count") val = nums.length;
      else if (aggFn === "max") val = Math.max(...nums);
      else if (aggFn === "min") val = Math.min(...nums);
      else val = Number(nums.reduce((a, b) => a + b, 0).toFixed(4));
      const st = labelCells.get(k)?.style || {};
      outCells[k] = { value: val, style: st };
    });

    this.snapshot(`多表合并计算(${fnLbl})`);
    let baseName = `合并计算(${fnLbl})`;
    let name = baseName;
    let seq = 2;
    while (sheets.some((s) => s.name === name)) name = `${baseName}${seq++}`;
    const newSheet = {
      name,
      rows,
      cols,
      colWidths: baseSh.colWidths ? { ...baseSh.colWidths } : {},
      rowHeights: baseSh.rowHeights ? { ...baseSh.rowHeights } : {},
      merges: Array.isArray(baseSh.merges) ? JSON.parse(JSON.stringify(baseSh.merges)) : [],
      cells: outCells,
      charts: [],
      conditionalFormats: [],
    };
    sheets.push(newSheet);
    this.activeSheetIdx = sheets.length - 1;
    this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
    this.renderAll?.();
    return { sheetIdx: this.activeSheetIdx, sheetName: name, aggregatedCount: numBuckets.size };
  }

  /** 打开 Excel 风格「多表合并计算 (Consolidate)」配置弹窗 */
  _openConsolidateModal() {
    const sheets = this.report?.config?.sheets || [];
    if (sheets.length < 2) {
      showToast("当前工作簿少于 2 张工作表，请先新增或导入分表后再合并计算", "info");
      return;
    }
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("rptConsolidateModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptConsolidateModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:440px;max-width:94vw;">
        <div class="modal-head">
          <h3>多表合并计算 (Consolidate)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="csClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div class="prop-grid" style="grid-template-columns:86px 1fr;gap:6px 8px;align-items:center;">
            <label>聚合函数</label>
            <select class="ctrl-select" id="csAggFn">
              <option value="sum">求和 (SUM)</option>
              <option value="avg">平均值 (AVERAGE)</option>
              <option value="count">计数 (COUNT)</option>
              <option value="max">最大值 (MAX)</option>
              <option value="min">最小值 (MIN)</option>
            </select>
          </div>
          <div style="font-size:11.5px;color:var(--text-secondary);">勾选参与合并计算的分表（至少 2 张）：</div>
          <div style="max-height:180px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:4px;padding:6px 8px;display:flex;flex-direction:column;gap:5px;">
            ${sheets.map((s, i) => `
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                <input type="checkbox" class="cs-sh-chk" value="${i}" checked />
                <span>${escH(s.name || `Sheet${i + 1}`)}</span>
              </label>`).join("")}
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;gap:6px;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="csCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="csRun">生成合并汇总表</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#csClose").onclick = close;
    mask.querySelector("#csCancel").onclick = close;
    mask.querySelector("#csRun").onclick = () => {
      const idxs = [...mask.querySelectorAll(".cs-sh-chk:checked")].map((el) => Number(el.value));
      if (idxs.length < 2) { showToast("请至少勾选 2 张工作表", "info"); return; }
      const fn = mask.querySelector("#csAggFn").value;
      const res = this._consolidateSheets(idxs, fn);
      if (res) {
        close();
        showToast(`已生成「${res.sheetName}」（汇总 ${res.aggregatedCount} 个数值格）`, "ok");
      }
    };
  }

  /**
   * 借鉴 Excel「条件格式 → 突出显示重复值 / 唯一值」：不删行、按频次为选中区域（或当前列）标色高亮
   * @param {"dup"|"unique"} mode
   */
  _highlightDuplicateValues(mode = "dup") {
    if (!this.sheet) return { mode, hitCount: 0, groups: 0 };
    let { r1, c1, r2, c2 } = this.normSel;
    // 单格选中时默认扫描当前整列有效行，符合 Excel 习惯
    if (r1 === r2 && c1 === c2) {
      r1 = 0;
      r2 = Math.max(0, (this.sheet.rows || 14) - 1);
    }
    const freq = new Map();
    const coords = [];
    for (let rr = r1; rr <= r2; rr++) {
      for (let cc = c1; cc <= c2; cc++) {
        const raw = this.getCell(rr, cc)?.value ?? "";
        let keyVal = raw;
        if (typeof raw === "string" && raw.trim().startsWith("=")) {
          const ev = this._evalDesignStaticFormula(raw);
          if (ev !== null && ev !== undefined) keyVal = ev;
        }
        const norm = String(keyVal ?? "").trim();
        if (!norm) continue;
        freq.set(norm, (freq.get(norm) || 0) + 1);
        coords.push({ r: rr, c: cc, norm });
      }
    }
    const isDup = mode !== "unique";
    const matched = coords.filter((it) => (isDup ? freq.get(it.norm) >= 2 : freq.get(it.norm) === 1));
    const groups = [...freq.values()].filter((n) => (isDup ? n >= 2 : n === 1)).length;
    if (!matched.length) {
      showToast(isDup ? "选区内未发现重复值" : "选区内未发现唯一值", "info");
      return { mode, hitCount: 0, groups: 0 };
    }
    this.snapshot(isDup ? `高亮 ${matched.length} 个重复值` : `高亮 ${matched.length} 个唯一值`);
    this.sheet.cells = this.sheet.cells || {};
    const bg = isDup ? "#FFE4E6" : "#E0F2FE";
    const color = isDup ? "#BE123C" : "#0369A1";
    matched.forEach(({ r, c }) => {
      const k = `${r},${c}`;
      const cell = this.sheet.cells[k] || { value: "", style: {} };
      cell.style = { ...(cell.style || {}), bg, color };
      this.sheet.cells[k] = cell;
    });
    this.renderGrid?.();
    this.syncSelectionUI?.();
    showToast(isDup ? `已高亮 ${matched.length} 个重复单元格（共 ${groups} 组重复值）` : `已高亮 ${matched.length} 个唯一值单元格`, "ok");
    return { mode, hitCount: matched.length, groups };
  }

  /** 打开 Excel 风格「工作表快速跳转器 (Sheet Switcher)」弹窗：支持关键字搜索、跨表跳转与恢复隐藏表 */
  _openSheetSwitcherModal() {
    const sheets = this.report?.config?.sheets || [];
    if (!sheets.length) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("rptSheetSwitcherModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptSheetSwitcherModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:420px;max-width:92vw;">
        <div class="modal-head">
          <h3>工作表快速跳转 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${sheets.length})</span></h3>
          <button type="button" class="btn btn-xs btn-ghost" id="ssClose">✕</button>
        </div>
        <div class="modal-body" style="padding:8px 10px;display:flex;flex-direction:column;gap:6px;">
          <input class="ctrl-input" id="ssFilterInp" placeholder="输入工作表名称快速筛选..." />
          <div id="ssListBox" style="max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;"></div>
        </div>
      </div>`;
    document.body.appendChild(mask);

    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#ssClose").onclick = close;
    const inp = mask.querySelector("#ssFilterInp");
    const box = mask.querySelector("#ssListBox");

    const renderList = () => {
      const q = inp.value.trim().toLowerCase();
      const rows = sheets
        .map((s, idx) => ({ s, idx, cellsCnt: Object.values(s.cells || {}).filter((c) => c && c.value !== "" && c.value !== null && c.value !== undefined).length }))
        .filter(({ s }) => !q || String(s.name || "").toLowerCase().includes(q));
      box.innerHTML = rows.length
        ? rows.map(({ s, idx, cellsCnt }) => `
            <button type="button" class="bi-locator-item ${idx === this.activeSheetIdx ? "active" : ""}" data-ss-idx="${idx}">
              <span class="bi-loc-name" style="display:inline-flex;align-items:center;gap:6px;">
                <span style="width:8px;height:8px;border-radius:50%;background:${s.tabColor || "var(--border-strong)"};flex-shrink:0;"></span>
                <span>${escH(s.name || `Sheet${idx + 1}`)}</span>
              </span>
              <span class="bi-loc-meta">
                ${s.hidden ? `<span class="bi-loc-tag is-dlg">已隐藏</span>` : ""}
                <span class="bi-loc-tag mono">${cellsCnt} 格</span>
              </span>
            </button>`).join("")
        : `<div class="empty-tip" style="padding:14px;">无匹配工作表</div>`;
      box.querySelectorAll("[data-ss-idx]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.ssIdx);
          if (sheets[i]?.hidden) {
            this.snapshot(`取消隐藏工作表：${sheets[i].name}`);
            sheets[i].hidden = false;
          }
          this.activeSheetIdx = i;
          this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
          this.renderAll();
          close();
        };
      });
    };
    inp.addEventListener("input", renderList);
    renderList();
    setTimeout(() => inp.focus(), 10);
  }

  /**
   * 借鉴 Excel「工作簿统计信息 (Workbook Statistics)」：统计当前工作表与整个工作簿的已用区域、公式、绑定、合并、控件与批注规模
   */
  _computeWorkbookStats() {
    const sheets = this.report?.config?.sheets || [];
    const curSh = this.sheet;
    const scanSheet = (sh) => {
      if (!sh) {
        return { usedRange: "—", nonEmpty: 0, formulas: 0, bindings: 0, merges: 0, widgets: 0, comments: 0, hiddenRows: 0, hiddenCols: 0 };
      }
      let minR = Infinity; let maxR = -1; let minC = Infinity; let maxC = -1;
      let nonEmpty = 0; let formulas = 0; let bindings = 0; let comments = 0;
      Object.entries(sh.cells || {}).forEach(([k, cell]) => {
        if (!cell) return;
        const [r, c] = k.split(",").map(Number);
        const val = cell.value;
        const hasVal = val !== undefined && val !== null && String(val) !== "";
        if (hasVal) {
          nonEmpty++;
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
          const s = String(val).trim();
          if (s.startsWith("=")) formulas++;
          if (s.includes("#{")) bindings++;
        }
        if (cell.comment) comments++;
      });
      const usedRange = maxR >= 0 ? `${toA1(minR, minC)}:${toA1(maxR, maxC)}` : "—";
      return {
        usedRange,
        nonEmpty,
        formulas,
        bindings,
        merges: (sh.merges || []).length,
        widgets: (sh.charts || []).length + (sh.widgets || []).length,
        comments,
        hiddenRows: (sh.hiddenRows || []).length,
        hiddenCols: (sh.hiddenCols || []).length,
      };
    };

    const current = scanSheet(curSh);
    const workbook = { nonEmpty: 0, formulas: 0, bindings: 0, merges: 0, widgets: 0, comments: 0, namedRanges: Object.keys(this.report?.config?.namedRanges || {}).length };
    sheets.forEach((sh) => {
      const st = scanSheet(sh);
      workbook.nonEmpty += st.nonEmpty;
      workbook.formulas += st.formulas;
      workbook.bindings += st.bindings;
      workbook.merges += st.merges;
      workbook.widgets += st.widgets;
      workbook.comments += st.comments;
      workbook.namedRanges += Object.keys(sh.namedRanges || {}).length;
    });
    return {
      sheetCount: sheets.length,
      activeSheetName: curSh?.name || "Sheet1",
      current,
      workbook,
    };
  }

  /** 打开 Excel 风格「工作簿统计信息」高密度对比弹窗 */
  _openWorkbookStatsModal() {
    if (!this.sheet) return;
    const st = this._computeWorkbookStats();
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const rows = [
      ["工作表数", "1", String(st.sheetCount)],
      ["已用区域", st.current.usedRange, "—"],
      ["非空单元格", String(st.current.nonEmpty), String(st.workbook.nonEmpty)],
      ["公式单元格", String(st.current.formulas), String(st.workbook.formulas)],
      ["动态数据绑定 (#{...})", String(st.current.bindings), String(st.workbook.bindings)],
      ["合并单元格区域", String(st.current.merges), String(st.workbook.merges)],
      ["内嵌图表与控件", String(st.current.widgets), String(st.workbook.widgets)],
      ["单元格批注", String(st.current.comments), String(st.workbook.comments)],
      ["命名区域总数", "—", String(st.workbook.namedRanges)],
      ["当前表隐藏行 / 列", `${st.current.hiddenRows} 行 / ${st.current.hiddenCols} 列`, "—"],
    ];
    const old = document.getElementById("rptWbStatsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptWbStatsModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:460px;max-width:94vw;">
        <div class="modal-head">
          <h3>工作簿统计信息</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="wbsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;">
          <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="text-align:left;padding:4px 6px;">统计项</th>
                <th style="text-align:right;padding:4px 6px;">当前表 (${escH(st.activeSheetName)})</th>
                <th style="text-align:right;padding:4px 6px;">整个工作簿</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(([k, v1, v2]) => `
                <tr>
                  <td style="padding:4px 6px;vertical-align:middle;">${k}</td>
                  <td class="mono" style="padding:4px 6px;text-align:right;font-weight:600;color:var(--accent);vertical-align:middle;">${escH(v1)}</td>
                  <td class="mono" style="padding:4px 6px;text-align:right;vertical-align:middle;">${escH(v2)}</td>
                </tr>`).join("")}
            </tbody>
          </table>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="wbsOk">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#wbsClose").onclick = close;
    mask.querySelector("#wbsOk").onclick = close;
  }

  /**
   * 借鉴 Excel「自定义视图 (Custom Views)」：保存当前工作表的隐藏行列、冻结窗格、缩放与公式显示状态为命名视图
   * @param {string} viewName
   */
  saveCustomView(viewName) {
    if (!this.sheet) return null;
    const name = String(viewName || "").trim().slice(0, 32);
    if (!name) return null;
    this.snapshot(`保存自定义视图：${name}`);
    const views = (this.sheet.customViews = Array.isArray(this.sheet.customViews) ? this.sheet.customViews : []);
    const snap = {
      name,
      hiddenRows: [...(this.sheet.hiddenRows || [])],
      hiddenCols: [...(this.sheet.hiddenCols || [])],
      freeze: this.sheet.freeze ? { row: Number(this.sheet.freeze.row || 0), col: Number(this.sheet.freeze.col || 0) } : null,
      zoom: Number(this.zoom || 1),
      showFormulasMode: Boolean(this.showFormulasMode),
    };
    const existIdx = views.findIndex((v) => v.name === name);
    if (existIdx >= 0) views[existIdx] = snap;
    else views.push(snap);
    return snap;
  }

  /** 应用已保存的自定义视图（按名称或索引），一键切换隐藏行列、冻结与缩放 */
  applyCustomView(nameOrIdx) {
    if (!this.sheet) return false;
    const views = Array.isArray(this.sheet.customViews) ? this.sheet.customViews : [];
    const v = typeof nameOrIdx === "number" ? views[nameOrIdx] : views.find((x) => x.name === nameOrIdx);
    if (!v) return false;
    this.snapshot(`切换自定义视图：${v.name}`);
    this.sheet.hiddenRows = [...(v.hiddenRows || [])];
    this.sheet.hiddenCols = [...(v.hiddenCols || [])];
    this.sheet.freeze = v.freeze ? { row: Number(v.freeze.row || 0), col: Number(v.freeze.col || 0) } : null;
    this.zoom = Number(v.zoom || 1);
    this.showFormulasMode = Boolean(v.showFormulasMode);
    const zSel = document.getElementById("selRptZoom");
    if (zSel) zSel.value = String(this.zoom);
    this.renderGrid?.();
    this.syncSelectionUI?.();
    return true;
  }

  /** 打开 Excel 风格「自定义视图」管理弹窗 */
  _openCustomViewsModal() {
    if (!this.sheet) return;
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const old = document.getElementById("rptCustomViewsModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptCustomViewsModal";
    mask.className = "modal-backdrop open";

    const renderBody = () => {
      const views = Array.isArray(this.sheet.customViews) ? this.sheet.customViews : [];
      mask.innerHTML = `
        <div class="modal-card" style="width:520px;max-width:94vw;">
          <div class="modal-head">
            <h3>自定义视图 <span class="mono" style="font-size:11px;color:var(--text-tertiary);">(${views.length})</span></h3>
            <button type="button" class="btn btn-xs btn-ghost" id="cvClose">✕</button>
          </div>
          <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
            <div style="display:flex;gap:6px;align-items:center;">
              <input class="ctrl-input" id="cvNewName" placeholder="输入视图名（如：汇报精简视图）" style="flex:1;" />
              <button type="button" class="btn btn-xs btn-primary" id="cvSaveBtn">+ 保存当前视图</button>
            </div>
            ${views.length ? `
              <table class="data-table" style="width:100%;font-size:12px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;">视图名称</th>
                    <th style="text-align:left;padding:4px 6px;">状态摘要</th>
                    <th style="text-align:center;padding:4px 6px;width:110px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${views.map((v, i) => {
                    const summary = [
                      `隐藏 ${(v.hiddenRows || []).length}行/${(v.hiddenCols || []).length}列`,
                      v.freeze && (v.freeze.row || v.freeze.col) ? `冻结 ${v.freeze.row}×${v.freeze.col}` : "无冻结",
                      `${Math.round((v.zoom || 1) * 100)}%`,
                    ].join(" · ");
                    return `
                      <tr>
                        <td style="padding:4px 6px;font-weight:600;vertical-align:middle;">${escH(v.name)}</td>
                        <td class="mono" style="padding:4px 6px;font-size:11px;color:var(--text-secondary);vertical-align:middle;">${escH(summary)}</td>
                        <td style="padding:4px 6px;text-align:center;vertical-align:middle;white-space:nowrap;">
                          <button type="button" class="btn btn-xs btn-primary" data-cv-apply="${i}">应用</button>
                          <button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger);" data-cv-del="${i}">删</button>
                        </td>
                      </tr>`;
                  }).join("")}
                </tbody>
              </table>
            ` : `<div class="empty-tip" style="padding:14px 8px;">暂无已保存视图</div>`}
          </div>
          <div class="modal-foot" style="display:flex;justify-content:flex-end;padding:8px 12px;border-top:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-xs" id="cvOk">关闭</button>
          </div>
        </div>`;

      const close = () => mask.remove();
      mask.querySelector("#cvClose").onclick = close;
      mask.querySelector("#cvOk").onclick = close;
      mask.querySelector("#cvSaveBtn").onclick = () => {
        const nm = mask.querySelector("#cvNewName").value.trim();
        if (!nm) { showToast("请输入视图名称", "info"); return; }
        this.saveCustomView(nm);
        showToast(`已保存自定义视图「${nm}」`, "ok");
        renderBody();
      };
      mask.querySelectorAll("[data-cv-apply]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.cvApply);
          const nm = views[i]?.name || "";
          if (this.applyCustomView(i)) {
            showToast(`已切换至视图「${nm}」`, "ok");
            close();
          }
        };
      });
      mask.querySelectorAll("[data-cv-del]").forEach((btn) => {
        btn.onclick = () => {
          const i = Number(btn.dataset.cvDel);
          const nm = views[i]?.name || "";
          this.snapshot(`删除自定义视图：${nm}`);
          this.sheet.customViews.splice(i, 1);
          renderBody();
          showToast(`已删除视图「${nm}」`, "ok");
        };
      });
    };

    mask.addEventListener("click", (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
    renderBody();
  }

  /**
   * 借鉴 Excel「模拟分析 · 单变量求解 (Goal Seek)」纯数值算法：
   * 采用割线法 + 跨符号二分混合迭代，反推使目标公式格达到 goalValue 所需的可变单元格数值（自动恢复原值不污染工作表）
   * @param {string} targetAddr 如 "D10"
   * @param {number} goalValue 目标数值
   * @param {string} changingAddr 如 "C2"
   */
  _solveGoalSeek(targetAddr, goalValue, changingAddr) {
    if (!this.sheet) return { ok: false, reason: "当前无有效工作表" };
    const tPos = fromA1(targetAddr);
    const cPos = fromA1(changingAddr);
    const goal = Number(goalValue);
    if (!tPos) return { ok: false, reason: `目标单元格地址无效：${targetAddr}` };
    if (!cPos) return { ok: false, reason: `可变单元格地址无效：${changingAddr}` };
    if (!Number.isFinite(goal)) return { ok: false, reason: "目标值必须为有效数字" };
    if (tPos.r === cPos.r && tPos.c === cPos.c) return { ok: false, reason: "目标单元格与可变单元格不能相同" };

    const tKey = `${tPos.r},${tPos.c}`;
    const cKey = `${cPos.r},${cPos.c}`;
    const cells = (this.sheet.cells = this.sheet.cells || {});
    const targetExpr = String(cells[tKey]?.value ?? "").trim();
    if (!targetExpr.startsWith("=") || /^=(?:PY|PYTHON)\b/i.test(targetExpr) || targetExpr.includes("#{")) {
      return { ok: false, reason: `目标单元格 ${toA1(tPos.r, tPos.c)} 必须为可静态求值的普通公式` };
    }
    const hadChangeCell = Object.prototype.hasOwnProperty.call(cells, cKey);
    const origCellSnap = hadChangeCell ? { ...cells[cKey] } : null;
    const origRaw = hadChangeCell ? cells[cKey].value : "";
    if (typeof origRaw === "string" && origRaw.trim().startsWith("=")) {
      return { ok: false, reason: `可变单元格 ${toA1(cPos.r, cPos.c)} 不能包含公式，须为纯数值输入格` };
    }

    const xInit = origRaw === "" || origRaw === null || origRaw === undefined ? 0 : Number(origRaw);
    if (!Number.isFinite(xInit)) return { ok: false, reason: `可变单元格 ${toA1(cPos.r, cPos.c)} 当前值不是有效数值` };

    const evalAt = (x) => {
      if (!Number.isFinite(x)) return NaN;
      cells[cKey] = { ...(origCellSnap || {}), value: x };
      const v = this._evalDesignStaticFormula(targetExpr, 0, this.sheet, new Map());
      const num = typeof v === "number" ? v : Number(v);
      return Number.isFinite(num) ? num : NaN;
    };

    try {
      const f0 = evalAt(xInit);
      if (!Number.isFinite(f0)) return { ok: false, reason: "目标公式当前无法求值为有效数字" };
      const tol = 1e-7 * Math.max(1, Math.abs(goal));
      if (Math.abs(f0 - goal) <= tol) {
        return {
          ok: true, converged: true,
          targetAddr: toA1(tPos.r, tPos.c), changingAddr: toA1(cPos.r, cPos.c),
          origChangeVal: xInit, solvedChangeVal: Number(xInit.toFixed(6)),
          origTargetVal: f0, finalTargetVal: f0, residual: Math.abs(f0 - goal), iterations: 0,
        };
      }

      // 灵敏度探测：确认目标公式确实依赖于可变单元格
      const probeStep = Math.max(1e-3, Math.abs(xInit) * 0.01);
      const fProbe1 = evalAt(xInit + probeStep);
      const fProbe2 = evalAt(xInit + 10);
      if (fProbe1 === f0 && fProbe2 === f0) {
        return { ok: false, reason: `目标公式 ${toA1(tPos.r, tPos.c)} 的计算结果不受 ${toA1(cPos.r, cPos.c)} 影响` };
      }

      let x0 = xInit;
      let y0 = f0 - goal;
      let x1 = Number.isFinite(fProbe1) && fProbe1 !== f0 ? xInit + probeStep : xInit + 10;
      let y1 = evalAt(x1) - goal;
      let bestX = Math.abs(y1) < Math.abs(y0) ? x1 : x0;
      let bestErr = Math.min(Math.abs(y0), Math.abs(y1));
      let iters = 0;

      // 1. 割线法快速收敛（线性公式 1 轮精确命中，光滑非线性 5~15 轮收敛）
      for (let i = 1; i <= 80; i++) {
        iters = i;
        if (Math.abs(y1) <= tol) { bestX = x1; bestErr = Math.abs(y1); break; }
        const denom = y1 - y0;
        if (!Number.isFinite(denom) || Math.abs(denom) < 1e-15) break;
        let x2 = x1 - (y1 * (x1 - x0)) / denom;
        if (!Number.isFinite(x2) || Math.abs(x2) > 1e15) break;
        const y2 = evalAt(x2) - goal;
        if (!Number.isFinite(y2)) {
          x2 = (x0 + x1) / 2;
          const ym = evalAt(x2) - goal;
          if (!Number.isFinite(ym)) break;
          x0 = x1; y0 = y1; x1 = x2; y1 = ym;
        } else {
          x0 = x1; y0 = y1; x1 = x2; y1 = y2;
        }
        if (Math.abs(y1) < bestErr) { bestX = x1; bestErr = Math.abs(y1); }
      }

      // 2. 若未收敛，指数扩张寻异号区间并执行稳健二分法兜底
      if (bestErr > tol) {
        let lo = null; let hi = null; let flo = 0; let fhi = 0;
        const spans = [1, 10, 100, 1000, 1e5, 1e7];
        for (const sp of spans) {
          const a = xInit - sp;
          const b = xInit + sp;
          const fa = evalAt(a) - goal;
          const fb = evalAt(b) - goal;
          if (Number.isFinite(fa) && Number.isFinite(fb) && fa * fb <= 0) {
            lo = a; hi = b; flo = fa; fhi = fb; break;
          }
        }
        if (lo !== null && hi !== null) {
          for (let j = 1; j <= 80; j++) {
            iters++;
            const mid = (lo + hi) / 2;
            const fm = evalAt(mid) - goal;
            if (!Number.isFinite(fm)) break;
            if (Math.abs(fm) < bestErr) { bestX = mid; bestErr = Math.abs(fm); }
            if (Math.abs(fm) <= tol || Math.abs(hi - lo) <= 1e-12) break;
            if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
          }
        }
      }

      const solvedClean = Number(bestX.toFixed(6));
      const finalVal = evalAt(solvedClean);
      const finalResidual = Math.abs(finalVal - goal);
      const converged = Number.isFinite(finalVal) && finalResidual <= Math.max(tol * 10, 1e-4);
      return {
        ok: true,
        converged,
        targetAddr: toA1(tPos.r, tPos.c),
        changingAddr: toA1(cPos.r, cPos.c),
        origChangeVal: xInit,
        solvedChangeVal: solvedClean,
        origTargetVal: f0,
        finalTargetVal: Number.isFinite(finalVal) ? Number(finalVal.toFixed(6)) : finalVal,
        residual: Number.isFinite(finalResidual) ? Number(finalResidual.toExponential(2)) : finalResidual,
        iterations: iters,
      };
    } finally {
      if (hadChangeCell) cells[cKey] = origCellSnap;
      else delete cells[cKey];
    }
  }

  /** 打开 Excel 风格「单变量求解 (Goal Seek)」诊断与反推弹窗 */
  _openGoalSeekModal() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const curAddr = toA1(r1, c1);
    const curVal = String(this.getCell(r1, c1)?.value ?? "").trim();
    const defaultTarget = curVal.startsWith("=") ? curAddr : "";

    // 自动采集目标公式引用的纯数值输入单元格作为快捷下拉候选
    const candidateInputs = [];
    if (defaultTarget) {
      const refs = this._extractFormulaRefRanges(curVal);
      const seen = new Set();
      refs.forEach((ref) => {
        for (let rr = ref.r1; rr <= ref.r2 && candidateInputs.length < 30; rr++) {
          for (let cc = ref.c1; cc <= ref.c2 && candidateInputs.length < 30; cc++) {
            const addr = toA1(rr, cc);
            if (seen.has(addr) || addr === defaultTarget) continue;
            seen.add(addr);
            const raw = this.getCell(rr, cc)?.value ?? "";
            if (!(typeof raw === "string" && raw.trim().startsWith("="))) {
              candidateInputs.push({ addr, val: raw === "" ? "0" : String(raw) });
            }
          }
        }
      });
    }

    const old = document.getElementById("rptGoalSeekModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptGoalSeekModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:440px;max-width:94vw;">
        <div class="modal-head">
          <h3>单变量求解 (Goal Seek)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="gsClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div class="prop-grid" style="grid-template-columns:96px 1fr;gap:6px 8px;align-items:center;">
            <label>目标公式格</label>
            <input class="ctrl-input mono" id="gsTargetAddr" value="${defaultTarget || curAddr}" placeholder="如 D10" />
            <label>目标值</label>
            <input type="number" step="any" class="ctrl-input mono" id="gsGoalVal" placeholder="期望达到的数值" />
            <label>可变单元格</label>
            <input class="ctrl-input mono" id="gsChangeAddr" list="gsChangeCandidates" value="${candidateInputs[0]?.addr || ""}" placeholder="如 C2（纯数值格）" />
          </div>
          <datalist id="gsChangeCandidates">
            ${candidateInputs.map((c) => `<option value="${c.addr}">${c.addr}（当前=${c.val}）</option>`).join("")}
          </datalist>
          <div id="gsResultBox" style="display:none;padding:8px 10px;border-radius:4px;border:1px solid var(--border-subtle);background:var(--bg-elevated);font-size:12px;"></div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs btn-primary" id="gsRunBtn">开始求解</button>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-xs btn-primary" id="gsApplyBtn" style="display:none;">应用求解值</button>
            <button type="button" class="btn btn-xs" id="gsCancelBtn">关闭</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);

    let lastSolution = null;
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#gsClose").onclick = close;
    mask.querySelector("#gsCancelBtn").onclick = close;

    const runSolve = () => {
      const tAddr = mask.querySelector("#gsTargetAddr").value.trim().toUpperCase();
      const gVal = mask.querySelector("#gsGoalVal").value.trim();
      const cAddr = mask.querySelector("#gsChangeAddr").value.trim().toUpperCase();
      const resBox = mask.querySelector("#gsResultBox");
      const applyBtn = mask.querySelector("#gsApplyBtn");
      resBox.style.display = "";
      if (gVal === "") {
        resBox.innerHTML = `<span style="color:var(--danger);">请输入期望的目标值</span>`;
        applyBtn.style.display = "none";
        lastSolution = null;
        return;
      }
      const res = this._solveGoalSeek(tAddr, Number(gVal), cAddr);
      if (!res.ok) {
        resBox.innerHTML = `<span style="color:var(--danger);">求解失败：${res.reason}</span>`;
        applyBtn.style.display = "none";
        lastSolution = null;
        return;
      }
      lastSolution = res;
      const badge = res.converged
        ? `<span style="color:#10B981;font-weight:700;">✓ 已收敛（${res.iterations} 轮）</span>`
        : `<span style="color:#F59E0B;font-weight:700;">⚠ 近似解（残差 ${res.residual}）</span>`;
      resBox.innerHTML = `
        <div style="margin-bottom:4px;">${badge}</div>
        <div class="mono" style="line-height:1.6;">
          <div>可变格 <b>${res.changingAddr}</b>：${res.origChangeVal} → <b style="color:var(--accent);">${res.solvedChangeVal}</b></div>
          <div>目标格 <b>${res.targetAddr}</b>：${res.origTargetVal} → <b>${res.finalTargetVal}</b></div>
        </div>`;
      applyBtn.style.display = "";
    };

    mask.querySelector("#gsRunBtn").onclick = runSolve;
    mask.querySelector("#gsGoalVal").addEventListener("keydown", (e) => { if (e.key === "Enter") runSolve(); });
    mask.querySelector("#gsApplyBtn").onclick = () => {
      if (!lastSolution) return;
      const pos = fromA1(lastSolution.changingAddr);
      if (!pos) return;
      this.snapshot(`单变量求解 ${lastSolution.changingAddr}=${lastSolution.solvedChangeVal}`);
      const cKey = `${pos.r},${pos.c}`;
      this.sheet.cells = this.sheet.cells || {};
      this.sheet.cells[cKey] = { ...(this.sheet.cells[cKey] || {}), value: lastSolution.solvedChangeVal };
      this.sel = { r1: pos.r, c1: pos.c, r2: pos.r, c2: pos.c };
      this.renderGrid();
      this.syncSelectionUI();
      close();
      showToast(`已将 ${lastSolution.changingAddr} 设为 ${lastSolution.solvedChangeVal}（${lastSolution.targetAddr} ≈ ${lastSolution.finalTargetVal}）`, "ok");
    };
  }

  /**
   * 借鉴 Excel「监视窗口 (Watch Window)」：添加指定工作表的单元格到实时监视列表
   * @param {number} sheetIdx
   * @param {number} r
   * @param {number} c
   */
  addWatchCell(sheetIdx, r, c) {
    const sheets = this.report?.config?.sheets || [];
    const sIdx = Math.max(0, Math.min(sheets.length - 1, Number(sheetIdx ?? this.activeSheetIdx ?? 0)));
    const sh = sheets[sIdx];
    if (!sh) return false;
    const rr = Math.max(0, Number(r || 0));
    const cc = Math.max(0, Number(c || 0));
    const exists = this._watchList.some((it) => it.sheetIdx === sIdx && it.r === rr && it.c === cc);
    if (exists) return false;
    this._watchList.push({ sheetIdx: sIdx, sheetName: sh.name || `Sheet${sIdx + 1}`, r: rr, c: cc });
    this._syncWatchListToConfig();
    return true;
  }

  /** 将公式监视列表同步写回 report.config.watchList，随报表保存完整持久化至数据库 */
  _syncWatchListToConfig() {
    if (!this.report?.config) return;
    this.report.config.watchList = (this._watchList || []).map((it) => ({
      sheetIdx: Number(it.sheetIdx || 0),
      sheetName: String(it.sheetName || ""),
      r: Number(it.r || 0),
      c: Number(it.c || 0),
    }));
  }

  /** 将当前选区（最多 12 个单元格）批量添加至公式监视窗口并自动展开 */
  addWatchSelection() {
    if (!this.sheet) return 0;
    const { r1, c1, r2, c2 } = this.normSel;
    let added = 0;
    const maxBatch = 12;
    for (let rr = r1; rr <= r2 && added < maxBatch; rr++) {
      for (let cc = c1; cc <= c2 && added < maxBatch; cc++) {
        if (this.addWatchCell(this.activeSheetIdx, rr, cc)) added++;
      }
    }
    this._watchWindowOpen = true;
    this._renderWatchWindow();
    if (added > 0) showToast(`已添加 ${added} 个单元格至监视窗口`, "ok");
    else showToast("选中单元格已在监视窗口中", "info");
    return added;
  }

  /** 切换跨 Sheet 公式监视窗口显示状态 */
  toggleWatchWindow(forceOpen = null) {
    this._watchWindowOpen = forceOpen === null ? !this._watchWindowOpen : Boolean(forceOpen);
    if (this._watchWindowOpen && !this._watchList.length && this.sheet) {
      const { r1, c1 } = this.normSel;
      this.addWatchCell(this.activeSheetIdx, r1, c1);
    }
    this._renderWatchWindow();
  }

  /** 纯计算：跨 Sheet 实时求值所有受监视单元格的当前值与公式原文 */
  _computeWatchEntries() {
    const sheets = this.report?.config?.sheets || [];
    const evalMemo = new Map();
    return (this._watchList || []).map((item, idx) => {
      let sIdx = item.sheetIdx;
      let sh = sheets[sIdx];
      if (!sh || (item.sheetName && sh.name !== item.sheetName)) {
        const foundIdx = sheets.findIndex((s) => s.name === item.sheetName);
        if (foundIdx >= 0) { sIdx = foundIdx; sh = sheets[foundIdx]; }
      }
      const addr = toA1(item.r, item.c);
      if (!sh) {
        return {
          idx, sheetIdx: sIdx, sheetName: item.sheetName || "—", r: item.r, c: item.c, addr,
          raw: "", displayValue: "#REF!", isFormula: false, status: "error",
        };
      }
      const raw = (sh.cells || {})[`${item.r},${item.c}`]?.value ?? "";
      const rawStr = String(raw);
      const isFormula = rawStr.startsWith("=");
      let displayValue = rawStr === "" ? "—" : rawStr;
      let status = "ok";
      if (isFormula) {
        if (/^=(?:PY|PYTHON)\b/i.test(rawStr)) {
          displayValue = "[Python 公式]";
          status = "dynamic";
        } else {
          const ev = this._evalDesignStaticFormula(rawStr, 0, sh, evalMemo);
          if (typeof ev === "string" && ev.startsWith("#")) {
            displayValue = ev;
            status = "error";
          } else if (ev === null || ev === undefined) {
            displayValue = rawStr.includes("#{") ? "[动态绑定]" : rawStr;
            status = "dynamic";
          } else {
            displayValue = String(ev);
          }
        }
      }
      return {
        idx,
        sheetIdx: sIdx,
        sheetName: sh.name || `Sheet${sIdx + 1}`,
        r: item.r,
        c: item.c,
        addr,
        raw: rawStr,
        displayValue,
        isFormula,
        status,
      };
    });
  }

  /** 渲染网格底部紧凑可折叠「公式监视窗口」抽屉 */
  _renderWatchWindow() {
    const box = document.getElementById("rptWatchDrawer");
    const btn = document.getElementById("btnRptWatchWindow");
    if (btn) btn.classList.toggle("btn-active", Boolean(this._watchWindowOpen));
    if (!box) return;
    if (!this._watchWindowOpen || !this.report) {
      box.style.display = "none";
      return;
    }
    const entries = this._computeWatchEntries();
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    box.style.display = "";
    box.innerHTML = `
      <div class="rpt-watch-head">
        <span class="rpt-watch-title">公式监视窗口 <span class="mono">(${entries.length})</span></span>
        <div class="rpt-watch-acts">
          <button type="button" class="btn btn-xs" id="btnRptWatchAdd">+ 监视当前格</button>
          <button type="button" class="btn btn-xs" id="btnRptWatchClear" ${entries.length ? "" : "disabled"}>清空</button>
          <button type="button" class="btn btn-xs btn-ghost" id="btnRptWatchClose" title="收起监视窗口">✕</button>
        </div>
      </div>
      <div class="rpt-watch-body">
        ${entries.length ? `
          <table class="rpt-watch-tbl">
            <thead>
              <tr>
                <th style="width:110px;">工作表</th>
                <th style="width:68px;">单元格</th>
                <th style="width:140px;">实时计算值</th>
                <th>公式 / 原文</th>
                <th style="width:44px;text-align:center;">移除</th>
              </tr>
            </thead>
            <tbody>
              ${entries.map((it) => `
                <tr class="rpt-watch-row" data-watch-jump="${it.idx}" title="点击跳转至 ${escH(it.sheetName)}!${it.addr}">
                  <td>${escH(it.sheetName)}</td>
                  <td class="mono" style="font-weight:700;color:var(--accent);">${it.addr}</td>
                  <td class="mono ${it.status === "error" ? "is-err" : ""}" style="font-weight:700;">${escH(it.displayValue)}</td>
                  <td class="mono rpt-watch-raw">${escH(it.raw || "—")}</td>
                  <td style="text-align:center;"><button type="button" class="btn btn-xs btn-ghost" data-watch-del="${it.idx}" title="移出监视">✕</button></td>
                </tr>`).join("")}
            </tbody>
          </table>
        ` : `<div class="empty-tip" style="padding:8px;font-size:11.5px;">暂无监视单元格，点击「+ 监视当前格」添加</div>`}
      </div>`;
    box.querySelector("#btnRptWatchAdd")?.addEventListener("click", () => this.addWatchSelection());
    box.querySelector("#btnRptWatchClear")?.addEventListener("click", () => {
      this._watchList = [];
      this._syncWatchListToConfig();
      this._renderWatchWindow();
    });
    box.querySelector("#btnRptWatchClose")?.addEventListener("click", () => this.toggleWatchWindow(false));
    box.querySelectorAll("[data-watch-del]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(b.dataset.watchDel);
        if (i >= 0 && i < this._watchList.length) {
          this._watchList.splice(i, 1);
          this._syncWatchListToConfig();
          this._renderWatchWindow();
        }
      });
    });
    box.querySelectorAll("[data-watch-jump]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const ent = entries[Number(tr.dataset.watchJump)];
        if (!ent || ent.sheetIdx < 0) return;
        if (this.activeSheetIdx !== ent.sheetIdx) {
          this.activeSheetIdx = ent.sheetIdx;
          this.renderSheetTabs();
        }
        this.sel = { r1: ent.r, c1: ent.c, r2: ent.r, c2: ent.c };
        this.renderGrid();
        this.syncSelectionUI();
      });
    });
  }

  /**
   * 借鉴 Excel「公式求值 (Evaluate Formula)」：拆解公式内各引用格/区域的当前值、生成展开表达式并计算最终结果
   * @param {string} formulaStr
   */
  _evaluateFormulaBreakdown(formulaStr) {
    const formula = String(formulaStr ?? "").trim();
    const isFormula = formula.startsWith("=");
    const isPythonFormula = /^=(?:PY|PYTHON)\b/i.test(formula);
    const hasDynamicBinding = /#\{[^}]+\}/.test(formula);
    const refs = isFormula && !isPythonFormula ? this._extractFormulaRefRanges(formula) : [];

    const readSingleVal = (r, c) => {
      const raw = this.getCell(r, c)?.value ?? "";
      const rawStr = String(raw);
      if (rawStr.startsWith("=")) {
        const ev = this._evalDesignStaticFormula(rawStr);
        return { raw: rawStr, value: ev === null || ev === undefined ? rawStr : ev };
      }
      return { raw: rawStr, value: raw };
    };

    const refItems = refs.map((ref) => {
      const isRange = ref.r1 !== ref.r2 || ref.c1 !== ref.c2;
      if (!isRange) {
        const { raw, value } = readSingleVal(ref.r1, ref.c1);
        const num = value === "" || value === null || value === undefined ? NaN : Number(value);
        const isNum = Number.isFinite(num);
        const preview = value === "" || value === null || value === undefined ? "(空)" : String(value);
        return {
          ...ref,
          isRange: false,
          cellCount: 1,
          raw,
          value,
          numericVal: isNum ? num : null,
          preview,
          replaceText: isNum ? String(num) : (value === "" ? "0" : `"${String(value).slice(0, 18)}"`),
        };
      }
      const totalCells = (ref.r2 - ref.r1 + 1) * (ref.c2 - ref.c1 + 1);
      const maxScan = 200;
      let scanned = 0;
      let nonEmptyCount = 0;
      const nums = [];
      const sampleValues = [];
      for (let rr = ref.r1; rr <= ref.r2 && scanned < maxScan; rr++) {
        for (let cc = ref.c1; cc <= ref.c2 && scanned < maxScan; cc++) {
          scanned++;
          const { value } = readSingleVal(rr, cc);
          if (value !== "" && value !== null && value !== undefined) {
            nonEmptyCount++;
            if (sampleValues.length < 5) sampleValues.push(value);
            const n = Number(value);
            if (Number.isFinite(n)) nums.push(n);
          }
        }
      }
      const sum = nums.length ? Number(nums.reduce((a, b) => a + b, 0).toFixed(6)) : null;
      const avg = nums.length ? Number((sum / nums.length).toFixed(6)) : null;
      const preview = nums.length
        ? `${totalCells} 格 · 数值 ${nums.length} 个 · 合计=${sum}`
        : `${totalCells} 格 · 非空 ${nonEmptyCount} 个`;
      const replaceText = sampleValues.length
        ? `{${sampleValues.slice(0, 4).join(",")}${nonEmptyCount > 4 ? ",…" : ""}}`
        : `{}`;
      return {
        ...ref,
        isRange: true,
        cellCount: totalCells,
        nonEmptyCount,
        numericCount: nums.length,
        sum,
        avg,
        sampleValues,
        preview,
        replaceText,
      };
    });

    // 从后往前替换引用文本，避免偏移错位，同时兼容同一引用多次出现
    let expandedExpr = formula;
    if (refItems.length) {
      const sortedDesc = [...refItems].sort((a, b) => b.start - a.start);
      for (const it of sortedDesc) {
        expandedExpr = expandedExpr.slice(0, it.start) + it.replaceText + expandedExpr.slice(it.end);
      }
    }

    let finalValue = null;
    let status = "ok";
    if (!isFormula) {
      finalValue = formula;
      status = "plain";
    } else if (isPythonFormula) {
      finalValue = "Python 语句公式（在预览/导出时由服务端沙箱求值）";
      status = "python";
    } else {
      const ev = this._evalDesignStaticFormula(formula);
      if (typeof ev === "string" && ev.startsWith("#")) {
        finalValue = ev;
        status = "error";
      } else if (ev === null || ev === undefined) {
        finalValue = hasDynamicBinding ? "含动态数据绑定 #{...}（预览/导出时自动求值）" : "（无法静态求值，将在预览态由公式引擎计算）";
        status = "dynamic";
      } else {
        finalValue = ev;
        status = "ok";
      }
    }

    return {
      formula,
      isFormula,
      isPythonFormula,
      hasDynamicBinding,
      refs: refItems,
      expandedExpr,
      finalValue,
      status,
    };
  }

  /** 打开 Excel 风格「公式求值检查器」诊断弹窗 */
  _openEvaluateFormulaModal() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const addr = toA1(r1, c1);
    const expr = String(this.getCell(r1, c1)?.value ?? "").trim();
    if (!expr.startsWith("=")) {
      showToast(`单元格 ${addr} 不含公式（公式须以 = 开头）`, "info");
      return;
    }
    const info = this._evaluateFormulaBreakdown(expr);
    const escH = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const statusMap = {
      ok: { text: "静态求值正常", color: "#10B981" },
      error: { text: "求值异常", color: "#EF4444" },
      dynamic: { text: "运行时求值", color: "#F59E0B" },
      python: { text: "Python 沙箱公式", color: "#8B5CF6" },
    };
    const stMeta = statusMap[info.status] || statusMap.ok;

    const old = document.getElementById("rptEvalFormulaModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptEvalFormulaModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:560px;max-width:94vw;">
        <div class="modal-head">
          <h3 style="display:flex;align-items:center;gap:8px;">
            <span>公式求值检查</span>
            <span class="mono" style="font-size:11.5px;padding:1px 6px;border-radius:4px;background:var(--bg-elevated);color:var(--accent);">${addr}</span>
            <span style="font-size:11px;font-weight:600;color:${stMeta.color};">● ${stMeta.text}</span>
          </h3>
          <button type="button" class="btn btn-xs btn-ghost" id="efClose">✕</button>
        </div>
        <div class="modal-body" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:70vh;overflow-y:auto;">
          <div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:3px;">1. 原始公式</div>
            <div class="mono" style="padding:6px 8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-elevated);font-size:12px;word-break:break-all;">${escH(info.formula)}</div>
          </div>
          <div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:3px;">2. 引用明细拆解（${info.refs.length} 项）</div>
            ${info.refs.length ? `
              <table class="data-table" style="width:100%;font-size:11.5px;border-collapse:collapse;">
                <thead>
                  <tr>
                    <th style="text-align:left;padding:4px 6px;width:88px;">引用</th>
                    <th style="text-align:left;padding:4px 6px;width:54px;">类型</th>
                    <th style="text-align:left;padding:4px 6px;">当前实时值 / 聚合预览</th>
                    <th style="text-align:center;padding:4px 6px;width:52px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${info.refs.map((ref, idx) => `
                    <tr>
                      <td class="mono" style="padding:4px 6px;font-weight:700;color:var(--accent);vertical-align:middle;">${escH(ref.tok)}</td>
                      <td style="padding:4px 6px;color:var(--text-secondary);vertical-align:middle;">${ref.isRange ? "区域" : "单格"}</td>
                      <td class="mono" style="padding:4px 6px;vertical-align:middle;">${escH(ref.preview)}</td>
                      <td style="padding:4px 6px;text-align:center;vertical-align:middle;"><button type="button" class="btn btn-xs" data-ef-jump="${idx}">定位</button></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            ` : `<div style="font-size:11.5px;color:var(--text-tertiary);padding:4px 0;">无本表单元格引用</div>`}
          </div>
          <div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:3px;">3. 展开替换表达式</div>
            <div class="mono" style="padding:6px 8px;border:1px solid var(--border-subtle);border-radius:4px;background:var(--bg-elevated);font-size:12px;word-break:break-all;">${escH(info.expandedExpr)}</div>
          </div>
          <div>
            <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:3px;">4. 求值结果</div>
            <div class="mono" style="padding:7px 10px;border:1px solid ${info.status === "error" ? "#EF4444" : "var(--accent)"};border-radius:4px;background:color-mix(in srgb, ${info.status === "error" ? "#EF4444" : "var(--accent)"} 10%, transparent);font-size:13.5px;font-weight:700;color:${info.status === "error" ? "#EF4444" : "var(--text-primary)"};">${escH(info.finalValue)}</div>
          </div>
        </div>
        <div class="modal-foot" style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-top:1px solid var(--border-subtle);">
          <button type="button" class="btn btn-xs" id="efTraceBtn">追踪引用箭头</button>
          <button type="button" class="btn btn-xs btn-primary" id="efOkBtn">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#efClose").onclick = close;
    mask.querySelector("#efOkBtn").onclick = close;
    mask.querySelector("#efTraceBtn").onclick = () => {
      close();
      this._traceFormulaPrecedents();
    };
    mask.querySelectorAll("[data-ef-jump]").forEach((btn) => {
      btn.onclick = () => {
        const ref = info.refs[Number(btn.dataset.efJump)];
        if (!ref) return;
        this.sel = { r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 };
        this.renderGrid();
        this.syncSelectionUI();
        close();
      };
    });
  }

  /** 公式错误检查弹窗（全表扫描 #REF! / #DIV/0! / #N/A / 括号不匹配 / 自引用） */
  _openFormulaErrorCheckModal() {
    if (!this.sheet) return;
    const errs = [];
    Object.entries(this.sheet.cells || {}).forEach(([k, cell]) => {
      const val = String(cell?.value ?? "").trim();
      if (!val) return;
      const [r, c] = k.split(",").map(Number);
      const addr = toA1(r, c);
      if (/#REF!|#DIV\/0!|#VALUE!|#NAME\?|#N\/A/i.test(val)) {
        errs.push({ r, c, addr, expr: val, reason: "公式含错误标记" });
        return;
      }
      if (!val.startsWith("=")) return;
      let bal = 0;
      for (const ch of val) { if (ch === "(") bal++; else if (ch === ")") bal--; }
      if (bal !== 0) { errs.push({ r, c, addr, expr: val, reason: "括号未成对闭合" }); return; }
      if (new RegExp(`(?<![A-Za-z0-9_!])${addr}(?!\\d)`, "i").test(val)) {
        errs.push({ r, c, addr, expr: val, reason: "疑似循环自引用" }); return;
      }
      const ev = this._evalDesignStaticFormula(val);
      if (typeof ev === "string" && ev.startsWith("#")) {
        errs.push({ r, c, addr, expr: val, reason: `求值返回 ${ev}` });
      }
    });
    if (!errs.length) { showToast("公式体检通过：当前工作表未发现语法或引用错误", "ok"); return; }
    const old = document.getElementById("rptErrCheckModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptErrCheckModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:460px;max-width:92vw;">
        <div class="modal-head"><h3>公式错误检查（发现 ${errs.length} 处）</h3><button type="button" class="btn btn-xs btn-ghost" id="ecClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;max-height:300px;overflow-y:auto;">
          ${errs.map((e, i) => `
            <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:4px;margin-bottom:5px;cursor:pointer;" data-ec="${i}">
              <span class="mono" style="font-weight:700;color:var(--danger);min-width:44px;">${e.addr}</span>
              <span style="flex:1;font-size:12px;">${e.reason}<div class="mono" style="font-size:11px;color:var(--text-tertiary);">${e.expr.replace(/</g, "&lt;")}</div></span>
              <span class="btn btn-xs">定位</span>
            </div>`).join("")}
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#ecClose").onclick = close;
    mask.querySelectorAll("[data-ec]").forEach((row) => {
      row.onclick = () => {
        const it = errs[Number(row.dataset.ec)];
        this.sel = { r1: it.r, c1: it.c, r2: it.r, c2: it.c };
        close();
        this.renderGrid();
        this.syncSelectionUI();
        this.renderInspector();
      };
    });
  }

  /** 自动筛选器：开启/关闭 + 列头下拉弹窗 + 全部显示 */
  _toggleAutoFilter() {
    if (!this.sheet) return;
    this.snapshot();
    if (this.sheet.autoFilter) {
      delete this.sheet.autoFilter;
      this.renderGrid();
      this.syncSelectionUI();
      showToast("已关闭列头筛选器", "info");
      return;
    }
    let { r1, c1, c2 } = this.normSel;
    if (c1 === c2) { c1 = 0; c2 = (this.sheet.cols || 10) - 1; }
    this.sheet.autoFilter = { headerRow: r1, c1, c2, activeFilters: {} };
    this.renderGrid();
    this.syncSelectionUI();
    showToast(`已在第 ${r1 + 1} 行开启列头筛选器`, "ok");
  }

  _clearAutoFilter() {
    const af = this.sheet?.autoFilter;
    if (!af) return;
    this.snapshot();
    if (typeof af === "object") {
      af.activeFilters = {};
    } else {
      this.sheet.autoFilter = null;
    }
    this.renderGrid();
    showToast("已显示全部筛选行", "ok");
  }

  _openAutoFilterPopover(colIdx, anchorEl) {
    if (!this.sheet?.autoFilter) return;
    const af = this.sheet.autoFilter;
    const rows = this.sheet.rows || 14;
    const uniq = [];
    const seen = new Set();
    for (let r = af.headerRow + 1; r < rows; r++) {
      let rawV = (this.sheet.cells || {})[`${r},${colIdx}`]?.value ?? "";
      if (typeof rawV === "string" && rawV.startsWith("=") && !/^=(?:PY|PYTHON)/i.test(rawV)) {
        try {
          const ev = this._evalDesignStaticFormula(rawV);
          if (ev !== null && ev !== undefined) rawV = ev;
        } catch { /* ignore */ }
      }
      const v = String(rawV);
      if (!seen.has(v)) { seen.add(v); uniq.push(v); }
    }
    const active = af.activeFilters?.[String(colIdx)];
    const checkedSet = new Set(Array.isArray(active) ? active : uniq);
    document.getElementById("rptAfPop")?.remove();
    const pop = document.createElement("div");
    pop.id = "rptAfPop";
    pop.className = "rib-popover open";
    pop.style.cssText = "position:fixed;z-index:2650;width:210px;padding:8px;";
    pop.innerHTML = `
      <div style="display:flex;gap:4px;margin-bottom:6px;">
        <button type="button" class="btn btn-xs" id="afSortAsc" style="flex:1;">↑ 升序</button>
        <button type="button" class="btn btn-xs" id="afSortDesc" style="flex:1;">↓ 降序</button>
      </div>
      <input class="ctrl-input" id="afSearch" placeholder="搜索值..." style="height:22px;margin-bottom:6px;" />
      <div style="max-height:170px;overflow-y:auto;display:flex;flex-direction:column;gap:3px;font-size:12px;" id="afVals">
        ${uniq.map((v, i) => `<label style="display:flex;align-items:center;gap:5px;cursor:pointer;" data-afv="${String(v).toLowerCase().replace(/"/g, "&quot;")}"><input type="checkbox" data-af-idx="${i}" ${checkedSet.has(v) ? "checked" : ""} /><span>${(v || "（空白）").replace(/</g, "&lt;")}</span></label>`).join("")}
      </div>
      <div style="display:flex;justify-content:space-between;gap:4px;margin-top:8px;">
        <button type="button" class="btn btn-xs" id="afAll">全选</button>
        <button type="button" class="btn btn-xs" id="afClear">清除</button>
        <button type="button" class="btn btn-xs btn-primary" id="afOk">确定</button>
      </div>`;
    document.body.appendChild(pop);
    const rect = anchorEl.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - 220, Math.max(8, rect.left - 160))}px`;
    pop.style.top = `${Math.min(window.innerHeight - 250, rect.bottom + 3)}px`;
    const close = () => { pop.remove(); window.removeEventListener("mousedown", onOut, true); };
    const onOut = (ev) => { if (!pop.contains(ev.target)) close(); };
    window.addEventListener("mousedown", onOut, true);
    pop.querySelector("#afSortAsc")?.addEventListener("click", () => {
      this.sel = { r1: af.headerRow, c1: af.c1, r2: rows - 1, c2: Math.max(colIdx, af.c2) };
      close();
      this.sortSelection(true, true, colIdx);
    });
    pop.querySelector("#afSortDesc")?.addEventListener("click", () => {
      this.sel = { r1: af.headerRow, c1: af.c1, r2: rows - 1, c2: Math.max(colIdx, af.c2) };
      close();
      this.sortSelection(false, true, colIdx);
    });
    pop.querySelector("#afSearch").oninput = (e) => {
      const q = e.target.value.trim().toLowerCase();
      pop.querySelectorAll("[data-afv]").forEach((lb) => { lb.style.display = (!q || lb.dataset.afv.includes(q)) ? "flex" : "none"; });
    };
    pop.querySelector("#afAll").onclick = () => pop.querySelectorAll("[data-af-idx]").forEach((c) => { c.checked = true; });
    pop.querySelector("#afClear").onclick = () => {
      delete af.activeFilters[String(colIdx)];
      close();
      this.renderGrid();
    };
    pop.querySelector("#afOk").onclick = () => {
      const picked = [];
      pop.querySelectorAll("[data-af-idx]").forEach((c) => { if (c.checked) picked.push(uniq[Number(c.dataset.afIdx)]); });
      if (picked.length === uniq.length) delete af.activeFilters[String(colIdx)];
      else af.activeFilters[String(colIdx)] = picked;
      close();
      this.renderGrid();
    };
  }

  /** 多列自定义排序弹窗 */
  _openMultiSortModal() {
    if (!this.sheet) return;
    let { r1, c1, r2, c2 } = this.normSel;
    if (r2 <= r1) { r1 = 0; c1 = 0; r2 = (this.sheet.rows || 14) - 1; c2 = (this.sheet.cols || 10) - 1; }
    const old = document.getElementById("rptMultiSortModal");
    if (old) old.remove();
    const colOpts = [];
    for (let c = c1; c <= c2; c++) {
      const hdr = String(this.getCell(r1, c).value ?? "").trim();
      colOpts.push(`<option value="${c}">${colToLetters(c)} 列${hdr ? ` (${hdr.slice(0, 12)})` : ""}</option>`);
    }
    const mask = document.createElement("div");
    mask.id = "rptMultiSortModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:92vw;">
        <div class="modal-head"><h3>多列自定义排序</h3><button type="button" class="btn btn-xs btn-ghost" id="msClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;">
          <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-bottom:8px;"><input type="checkbox" id="msHdr" checked /> 数据包含首行标题（排序时保留首行不动）</label>
          <div class="prop-grid" style="gap:6px;">
            <label>主要关键字</label>
            <div style="display:flex;gap:4px;"><select class="ctrl-select" id="msCol1" style="flex:1;">${colOpts.join("")}</select><select class="ctrl-select" id="msDir1" style="width:74px;"><option value="asc">升序</option><option value="desc">降序</option></select></div>
            <label>次要关键字</label>
            <div style="display:flex;gap:4px;"><select class="ctrl-select" id="msCol2" style="flex:1;"><option value="">（无）</option>${colOpts.join("")}</select><select class="ctrl-select" id="msDir2" style="width:74px;"><option value="asc">升序</option><option value="desc">降序</option></select></div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:12px;">
            <button type="button" class="btn btn-xs" id="msCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="msOk">执行排序</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#msClose").onclick = close;
    mask.querySelector("#msCancel").onclick = close;
    mask.querySelector("#msOk").onclick = () => {
      const keepHdr = mask.querySelector("#msHdr").checked;
      const k1 = Number(mask.querySelector("#msCol1").value) - c1;
      const d1 = mask.querySelector("#msDir1").value === "asc" ? 1 : -1;
      const k2Raw = mask.querySelector("#msCol2").value;
      const k2 = k2Raw !== "" ? Number(k2Raw) - c1 : -1;
      const d2 = mask.querySelector("#msDir2").value === "asc" ? 1 : -1;
      const startR = keepHdr ? r1 + 1 : r1;
      if (r2 <= startR) { close(); return; }
      this.snapshot();
      const rowsData = [];
      for (let r = startR; r <= r2; r++) {
        const rowCells = [];
        for (let c = c1; c <= c2; c++) rowCells.push(JSON.parse(JSON.stringify(this.getCell(r, c))));
        rowsData.push(rowCells);
      }
      const cmpVal = (va, vb) => {
        const na = Number(String(va ?? "").replace(/[,¥$￥%\s]/g, ""));
        const nb = Number(String(vb ?? "").replace(/[,¥$￥%\s]/g, ""));
        if (String(va ?? "").trim() !== "" && String(vb ?? "").trim() !== "" && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(va ?? "").localeCompare(String(vb ?? ""), "zh");
      };
      rowsData.sort((a, b) => {
        const c1v = cmpVal(a[k1]?.value, b[k1]?.value) * d1;
        if (c1v !== 0 || k2 < 0) return c1v;
        return cmpVal(a[k2]?.value, b[k2]?.value) * d2;
      });
      for (let i = 0; i < rowsData.length; i++) {
        for (let j = 0; j < rowsData[i].length; j++) this.sheet.cells[`${startR + i},${c1 + j}`] = rowsData[i][j];
      }
      close();
      this.renderGrid();
      showToast("多列自定义排序完成", "ok");
    };
  }

  /** 按指定整列排序整张工作表（列头右键菜单专用） */
  _sortWholeSheetByCol(colIdx, asc = true) {
    if (!this.sheet) return;
    const rows = this.sheet.rows || 14;
    const cols = this.sheet.cols || 10;
    let maxNonEmptyR = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (String(this.getCell(r, c).value ?? "").trim() !== "") maxNonEmptyR = Math.max(maxNonEmptyR, r);
      }
    }
    if (maxNonEmptyR < 2) { showToast("数据行不足 2 行，无需排序", "info"); return; }
    this.snapshot();
    const rowsData = [];
    for (let r = 1; r <= maxNonEmptyR; r++) {
      const arr = [];
      for (let c = 0; c < cols; c++) arr.push(JSON.parse(JSON.stringify(this.getCell(r, c))));
      rowsData.push(arr);
    }
    rowsData.sort((a, b) => {
      const va = a[colIdx]?.value ?? "", vb = b[colIdx]?.value ?? "";
      const na = Number(String(va).replace(/[,¥$￥%\s]/g, "")), nb = Number(String(vb).replace(/[,¥$￥%\s]/g, ""));
      const cmp = String(va).trim() !== "" && String(vb).trim() !== "" && Number.isFinite(na) && Number.isFinite(nb) ? na - nb : String(va).localeCompare(String(vb), "zh");
      return asc ? cmp : -cmp;
    });
    for (let i = 0; i < rowsData.length; i++) {
      for (let c = 0; c < cols; c++) this.sheet.cells[`${i + 1},${c}`] = rowsData[i][c];
    }
    this.renderGrid();
    showToast(`已按 ${colToLetters(colIdx)} 列${asc ? "升序" : "降序"}排序（保留首行表头）`, "ok");
  }

  /** 数据对比：逐行对比选中前两列并标黄高亮不一致格（再点清除高亮） */
  _compareSelectedColumns() {
    if (!this.sheet) return;
    if (this._diffHighlights && this._diffHighlights.size > 0) {
      this._diffHighlights.clear();
      this.renderGrid();
      showToast("已清除数据对比高亮", "info");
      return;
    }
    const { r1, c1, r2, c2 } = this.normSel;
    if (c2 <= c1) { showToast("请先框选至少 2 列数据后再进行对比", "info"); return; }
    this._diffHighlights = new Set();
    let diffs = 0;
    for (let r = r1; r <= r2; r++) {
      const v1 = String(this.getCell(r, c1).value ?? "").trim();
      const v2 = String(this.getCell(r, c1 + 1).value ?? "").trim();
      if (v1 !== v2) {
        this._diffHighlights.add(`${r},${c1}`);
        this._diffHighlights.add(`${r},${c1 + 1}`);
        diffs++;
      }
    }
    this.renderGrid();
    showToast(diffs > 0 ? `对比完成：标出 ${diffs} 行差异（再点「数据对比」可清除高亮）` : "两列数据完全一致，无差异", diffs > 0 ? "ok" : "info");
  }

  /** 行分组折叠（创建组 / 取消组合） */
  _groupSelectedRows() {
    if (!this.sheet) return;
    const { r1, r2 } = this.normSel;
    if (r1 === 0 && r2 === 0) { showToast("请选中需要折叠的明细行（如第 2~6 行）", "info"); return; }
    this.snapshot();
    this.sheet.rowGroups = (this.sheet.rowGroups || []).filter((g) => g.r2 < r1 || g.r1 > r2);
    this.sheet.rowGroups.push({ r1, r2, collapsed: false });
    this.renderGrid();
    showToast(`已将第 ${r1 + 1}-${r2 + 1} 行创建为可折叠行组`, "ok");
  }

  _ungroupSelectedRows() {
    if (!this.sheet?.rowGroups?.length) return;
    const { r1, r2 } = this.normSel;
    this.snapshot();
    this.sheet.rowGroups = this.sheet.rowGroups.filter((g) => g.r2 < r1 || g.r1 > r2);
    this.renderGrid();
    showToast("已取消选中行的折叠分组", "ok");
  }

  /** 分类汇总可视向导（替代手写 6:sum,7:sum） */
  _openSubtotalWizardModal() {
    if (!this.sheet) return;
    const sub = (this.sheet.groupSubtotal = this.sheet.groupSubtotal || { enabled: true, label: "小计", labelCol: 0, aggregations: {} });
    const cols = this.sheet.cols || 10;
    const old = document.getElementById("rptSubWizModal");
    if (old) old.remove();
    const mask = document.createElement("div");
    mask.id = "rptSubWizModal";
    mask.className = "modal-backdrop open";
    const colRows = [];
    for (let c = 0; c < cols; c++) {
      const hdr = String(this.getCell(0, c).value || this.getCell(1, c).value || `${colToLetters(c)}列`).slice(0, 14);
      const curAgg = (sub.aggregations || {})[String(c)] || "";
      colRows.push(`<div style="display:flex;align-items:center;justify-content:space-between;padding:3px 0;">
        <span class="mono" style="font-size:12px;">${colToLetters(c)} · ${hdr.replace(/</g, "&lt;")}</span>
        <select class="ctrl-select" data-sw-col="${c}" style="width:92px;height:22px;">
          <option value="" ${!curAgg ? "selected" : ""}>不汇总</option>
          <option value="sum" ${curAgg === "sum" ? "selected" : ""}>求和 SUM</option>
          <option value="avg" ${curAgg === "avg" ? "selected" : ""}>均值 AVG</option>
          <option value="count" ${curAgg === "count" ? "selected" : ""}>计数 COUNT</option>
          <option value="max" ${curAgg === "max" ? "selected" : ""}>最大 MAX</option>
        </select>
      </div>`);
    }
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:92vw;">
        <div class="modal-head"><h3>分类汇总配置向导</h3><button type="button" class="btn btn-xs btn-ghost" id="swClose">✕</button></div>
        <div class="modal-body" style="padding:10px 12px;">
          <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;font-size:12px;">
            <label><input type="checkbox" id="swEn" ${sub.enabled ? "checked" : ""} /> 启用分组小计</label>
            <input class="ctrl-input" id="swLabel" value="${String(sub.label || "小计").replace(/"/g, "&quot;")}" style="width:90px;height:22px;" placeholder="小计文案" />
          </div>
          <div style="max-height:220px;overflow-y:auto;border-top:1px solid var(--border-subtle);padding-top:6px;">${colRows.join("")}</div>
          <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:10px;">
            <button type="button" class="btn btn-xs" id="swCancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" id="swOk">保存配置</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#swClose").onclick = close;
    mask.querySelector("#swCancel").onclick = close;
    mask.querySelector("#swOk").onclick = () => {
      this.snapshot();
      sub.enabled = mask.querySelector("#swEn").checked;
      sub.label = mask.querySelector("#swLabel").value.trim() || "小计";
      const aggs = {};
      mask.querySelectorAll("[data-sw-col]").forEach((s) => { if (s.value) aggs[s.dataset.swCol] = s.value; });
      sub.aggregations = aggs;
      close();
      this.renderInspector();
      showToast("分组小计配置已保存", "ok");
    };
  }

  /** 按指定列拆分为多个工作表（保留首行表头与单元格样式） */
  _splitSheetByCol(colIdx) {
    if (!this.sheet || !this.report?.config?.sheets) return;
    const rows = this.sheet.rows || 14;
    const cols = this.sheet.cols || 10;
    const groups = new Map();
    for (let r = 1; r < rows; r++) {
      let hasAny = false;
      for (let c = 0; c < cols; c++) { if (String(this.getCell(r, c).value ?? "").trim() !== "") { hasAny = true; break; } }
      if (!hasAny) continue;
      const gKey = String(this.getCell(r, colIdx).value ?? "").trim() || "未分类";
      if (!groups.has(gKey)) groups.set(gKey, []);
      groups.get(gKey).push(r);
    }
    if (groups.size < 2) { showToast(`${colToLetters(colIdx)} 列少于 2 个不同分组，无需拆分`, "info"); return; }
    this.snapshot();
    let created = 0;
    for (const [gKey, rList] of groups.entries()) {
      if (created >= 20) break;
      const newCells = {};
      for (let c = 0; c < cols; c++) {
        const hdr = this.sheet.cells?.[`0,${c}`];
        if (hdr) newCells[`0,${c}`] = JSON.parse(JSON.stringify(hdr));
      }
      rList.forEach((origR, idx) => {
        for (let c = 0; c < cols; c++) {
          const cell = this.sheet.cells?.[`${origR},${c}`];
          if (cell) newCells[`${idx + 1},${c}`] = JSON.parse(JSON.stringify(cell));
        }
      });
      this.report.config.sheets.push({
        name: gKey.slice(0, 24),
        rows: Math.max(12, rList.length + 3),
        cols,
        colWidths: JSON.parse(JSON.stringify(this.sheet.colWidths || {})),
        rowHeights: {},
        freeze: { row: 1, col: 0 },
        merges: [],
        conditionalFormats: [],
        cells: newCells,
      });
      created++;
    }
    this.renderAll();
    showToast(`已按 ${colToLetters(colIdx)} 列拆分为 ${created} 个新工作表`, "ok");
  }

  /** 将当前工作簿全部同结构工作表合并为一张「总表_合并」 */
  _mergeAllSheetsIntoOne() {
    const sheets = this.report?.config?.sheets || [];
    if (sheets.length < 2) { showToast("当前工作簿仅 1 张工作表，无需合并", "info"); return; }
    this.snapshot();
    const outCells = {};
    let maxCols = 8;
    let outR = 0;
    sheets.forEach((sh, sIdx) => {
      const rCnt = sh.rows || 14;
      const cCnt = sh.cols || 10;
      maxCols = Math.max(maxCols, cCnt);
      const startR = sIdx === 0 ? 0 : 1;
      for (let r = startR; r < rCnt; r++) {
        let hasAny = false;
        for (let c = 0; c < cCnt; c++) { if (String(sh.cells?.[`${r},${c}`]?.value ?? "").trim() !== "") { hasAny = true; break; } }
        if (!hasAny) continue;
        for (let c = 0; c < cCnt; c++) {
          const cell = sh.cells?.[`${r},${c}`];
          if (cell) outCells[`${outR},${c}`] = JSON.parse(JSON.stringify(cell));
        }
        outR++;
      }
    });
    sheets.push({
      name: "总表_合并",
      rows: Math.max(12, outR + 3),
      cols: maxCols,
      colWidths: JSON.parse(JSON.stringify(sheets[0].colWidths || {})),
      rowHeights: {},
      freeze: { row: 1, col: 0 },
      merges: [],
      conditionalFormats: [],
      cells: outCells,
    });
    this.activeSheetIdx = sheets.length - 1;
    this.renderAll();
    showToast(`已将 ${sheets.length - 1} 张工作表合并为「总表_合并」（共 ${outR} 行）`, "ok");
  }

  /** 打开报表插入本地图片（转 Base64 保存）/ 网络图片 / 外部网页弹窗 */
  _openReportImageResourceModal(defaultLayout = "inline") {
    if (!this.sheet) return;
    openExternalResourceModal({
      title: "插入图片 / 外部资源",
      allowIframe: true,
      allowLayout: true,
      defaultLayout,
      onConfirm: (res) => {
        this._insertReportExternalResource(res);
      },
    });
  }

  _insertReportExternalResource(res) {
    if (!this.sheet || !res?.url) return;
    this.snapshot();
    const hasExplicitCell = res.cellRow != null && res.cellCol != null && Number.isFinite(Number(res.cellRow)) && Number.isFinite(Number(res.cellCol));
    let { r1, c1, r2, c2 } = this.normSel;
    if (hasExplicitCell) {
      r1 = Math.max(0, Number(res.cellRow));
      c1 = Math.max(0, Number(res.cellCol));
      if (r1 >= Number(this.sheet.rows || 20)) this.sheet.rows = r1 + 1;
      if (c1 >= Number(this.sheet.cols || 10)) this.sheet.cols = c1 + 1;
      r2 = r1;
      c2 = c1;
    }
    const isIframe = res.kind === "iframe";
    const layoutMode = res.layoutMode || "inline";
    if (!Array.isArray(this.sheet.charts)) this.sheet.charts = [];
    let newCh = null;
    if (layoutMode === "inline") {
      if (r2 > r1 || c2 > c1) {
        const existsMerge = (this.sheet.merges || []).some((m) => m.r1 === r1 && m.c1 === c1 && m.r2 === r2 && m.c2 === c2);
        if (!existsMerge) {
          this.sheet.merges = (this.sheet.merges || []).filter((m) => m.r2 < r1 || m.r1 > r2 || m.c2 < c1 || m.c1 > c2);
          this.sheet.merges.push({ r1, c1, r2, c2 });
        }
      }
      const master = this._resolveMasterCell(r1, c1);
      this.sheet.rowHeights = this.sheet.rowHeights || {};
      if (!master.isMerged && Number(this.sheet.rowHeights[String(master.r)] || 26) < 110) {
        this.sheet.rowHeights[String(master.r)] = isIframe ? 220 : 140;
      }
      this._removeInlineWidgetsAtCell(master.r, master.c);
      newCh = {
        id: `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        type: isIframe ? "iframe" : "image",
        title: res.title || (isIframe ? "外部网页" : "本地图片"),
        layoutMode: "inline",
        cellRow: master.r,
        cellCol: master.c,
        x: 60,
        y: 48,
        w: res.width ? Math.min(480, res.width) : 320,
        height: res.height ? Math.max(80, Math.min(360, res.height)) : (isIframe ? 240 : 160),
        style: { url: res.url },
      };
      this.sheet.charts.push(newCh);
    } else {
      newCh = {
        id: `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        type: isIframe ? "iframe" : "image",
        title: res.title || (isIframe ? "外部网页" : "本地图片"),
        layoutMode,
        x: 80,
        y: 60,
        w: res.width ? Math.min(520, Math.max(160, res.width)) : 320,
        height: res.height ? Math.max(80, Math.min(400, res.height)) : (isIframe ? 260 : 180),
        style: { url: res.url },
      };
      this.sheet.charts.push(newCh);
    }
    this.renderAll();
    if (!isIframe && newCh) {
      // 自动测量原图自然尺寸并开启 autoSized，确保首帧即按真实比例适配单元格与选框
      this._applySheetImageBoxSize(newCh).then(() => {
        this.renderGrid();
        this.renderLiveWidgetsPreview();
        this.renderInspector();
      });
    }
    showToast(`已插入${isIframe ? "外部网页" : "本地图片"}`, "ok");
  }

  /** 设计器直出导出多格式（自动先保存再通过标准 POST /api/reports/{id}/export 触发文件下载） */
  async _directExportReport(fmt = "xlsx") {
    if (!this.report) return;
    await this.save();
    try {
      const headers = buildAuthHeaders({ "Content-Type": "application/json" });
      const resp = await fetch(`/api/reports/${this.report.id}/export`, {
        method: "POST",
        headers,
        body: JSON.stringify({ format: fmt, mode: "styled", params: {}, keep_formulas: fmt === "xlsx" }),
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        throw new Error(txt || `导出失败 (${resp.status})`);
      }
      const blob = await resp.blob();
      const cd = resp.headers.get("Content-Disposition") || "";
      const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
      const fname = m ? decodeURIComponent(m[1] || m[2]) : `${this.report.name || "report"}.${fmt}`;
      const a = document.createElement("a");
      const objUrl = URL.createObjectURL(blob);
      a.href = objUrl;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      showToast(`已导出 ${fname}`, "ok");
    } catch (err) {
      showToast(err?.message || "直出导出失败", "err");
    }
  }

  /** Ctrl+G 定位条件弹窗：按公式/空值/数字/错误/批注/条件格式/未锁定填报格批量选中目标单元格 */
  _openGoToSpecialModal() {
    if (!this.sheet) return;
    document.getElementById("rptGoToSpecialModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptGoToSpecialModal";
    mask.className = "modal-backdrop open";
    const opts = [
      { id: "formula", label: "公式单元格 (= 开头)" },
      { id: "blank", label: "空值单元格 (仅当前选区或数据有效区内)" },
      { id: "number", label: "纯数值常量单元格" },
      { id: "error", label: "公式错误值 (#DIV/0! / #REF! / #VALUE! 等)" },
      { id: "comment", label: "含批注的单元格" },
      { id: "condfmt", label: "条件格式命中的单元格" },
      { id: "unlocked", label: "未锁定可填报单元格" },
    ];
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>定位条件 (Ctrl+G)</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="gtsClose">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${opts.map((o, i) => `
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;">
                <input type="radio" name="gtsType" value="${o.id}" ${i === 0 ? "checked" : ""} />
                <span>${o.label}</span>
              </label>`).join("")}
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;border-top:1px solid var(--border-subtle);padding-top:8px;cursor:pointer;">
            <input type="checkbox" id="gtsInSelOnly" ${this.normSel.r2 > this.normSel.r1 || this.normSel.c2 > this.normSel.c1 ? "checked" : ""} />
            <span>仅在当前选区内定位</span>
          </label>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-xs" id="gtsCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="gtsOk">定位选中</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#gtsClose").onclick = close;
    mask.querySelector("#gtsCancel").onclick = close;
    mask.querySelector("#gtsOk").onclick = () => {
      const kind = mask.querySelector('input[name="gtsType"]:checked')?.value || "formula";
      const inSel = Boolean(mask.querySelector("#gtsInSelOnly")?.checked);
      const { r1, c1, r2, c2 } = this.normSel;
      const rows = this.sheet.rows || 14;
      const cols = this.sheet.cols || 10;
      const startR = inSel ? r1 : 0;
      const endR = inSel ? r2 : rows - 1;
      const startC = inSel ? c1 : 0;
      const endC = inSel ? c2 : cols - 1;
      const hits = [];
      for (let r = startR; r <= endR; r++) {
        for (let c = startC; c <= endC; c++) {
          const cell = (this.sheet.cells || {})[`${r},${c}`] || {};
          const st = cell.style || {};
          const val = cell.value ?? "";
          const sVal = String(val).trim();
          let hit = false;
          if (kind === "formula") hit = sVal.startsWith("=");
          else if (kind === "blank") hit = sVal === "";
          else if (kind === "number") {
            hit = sVal !== "" && !sVal.startsWith("=") && !sVal.startsWith("#") && Number.isFinite(Number(sVal.replace(/[,¥$￥%\s]/g, "")));
          } else if (kind === "error") {
            const ev = sVal.startsWith("=") ? String(this._evalDesignStaticFormula(sVal) ?? "") : sVal;
            hit = /^#(DIV\/0!|REF!|VALUE!|NAME\?|N\/A|NUM!|ERROR!)$/.test(ev.trim());
          } else if (kind === "comment") hit = Boolean(cell.comment);
          else if (kind === "condfmt") hit = Boolean(this._matchCondFormatDesign(r, c, val));
          else if (kind === "unlocked") hit = Boolean(st.unlocked || (!this.sheet.protected && !st.locked));
          if (hit) hits.push({ r, c });
        }
      }
      close();
      if (!hits.length) {
        showToast("未找到符合条件的单元格", "info");
        return;
      }
      const first = hits[0];
      this.sel = { r1: first.r, c1: first.c, r2: first.r, c2: first.c };
      this.extraSelections = hits.slice(1, 300).map((h) => ({ r1: h.r, c1: h.c, r2: h.r, c2: h.c }));
      this.renderGrid();
      this.syncSelectionUI();
      this.renderInspector();
      const td = document.querySelector(`#rptGridViewport td[data-r="${first.r}"][data-c="${first.c}"]`);
      td?.scrollIntoView({ block: "nearest", inline: "nearest" });
      showToast(`已定位 ${hits.length} 个单元格`, "ok");
    };
  }

  /** 插入/配置单元格迷你图弹窗（折线 / 柱状 / 盈亏），写入 #{sparkline(range,type,color)} */
  _openSparklineModal() {
    if (!this.sheet) return;
    const { r1, c1 } = this.normSel;
    const curVal = String(this.getCell(r1, c1).value ?? "").trim();
    const curM = /^#\{sparkline\(([^)]+)\)\}$/i.exec(curVal);
    const parts = curM ? curM[1].split(",").map((x) => x.trim()) : [];
    const defRange = parts[0] || `B${r1 + 1}:${colToLetters(Math.max(c1 - 1, 5))}${r1 + 1}`;
    const defType = parts[1] || "line";
    const defColor = parts[2] || "#2563EB";
    document.getElementById("rptSparklineModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptSparklineModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:400px;max-width:94vw;">
        <div class="modal-head">
          <h3>插入迷你图</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="spkClose">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:10px;">
          <div class="prop-grid" style="gap:8px;">
            <label>数据范围</label>
            <input class="ctrl-input mono" id="spkRange" value="${defRange.replace(/"/g, "&quot;")}" placeholder="例如 B2:G2" style="height:28px;" />
            <label>迷你图类型</label>
            <select class="ctrl-select" id="spkType" style="height:28px;">
              <option value="line" ${defType === "line" ? "selected" : ""}>折线图 (Line)</option>
              <option value="bar" ${defType === "bar" ? "selected" : ""}>柱形图 (Column)</option>
              <option value="winloss" ${defType === "winloss" ? "selected" : ""}>盈亏柱 (Win/Loss)</option>
            </select>
            <label>颜色</label>
            <input type="color" class="ctrl-input" id="spkColor" value="${/^#[0-9a-f]{6}$/i.test(defColor) ? defColor : "#2563EB"}" style="height:28px;padding:2px;" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-xs" id="spkCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="spkOk">应用</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#spkClose").onclick = close;
    mask.querySelector("#spkCancel").onclick = close;
    mask.querySelector("#spkOk").onclick = () => {
      const range = (mask.querySelector("#spkRange").value || "").trim().toUpperCase();
      const sType = mask.querySelector("#spkType").value || "line";
      const color = mask.querySelector("#spkColor").value || "#2563EB";
      if (!/^[A-Z]+\d+:[A-Z]+\d+$/.test(range)) {
        showToast("请输入合法坐标范围，如 B2:G2", "info");
        return;
      }
      this.snapshot();
      this.setCellValue(r1, c1, `#{sparkline(${range},${sType},${color})}`);
      this.renderAll();
      close();
    };
    mask.querySelector("#spkRange").focus();
  }

  /** 为设计态单元格生成离线内嵌 SVG 迷你图 */
  _buildSparklineSvg(argStr) {
    const parts = String(argStr || "").split(",").map((x) => x.trim());
    const rangeStr = parts[0] || "";
    const kind = (parts[1] || "line").toLowerCase();
    const color = /^#[0-9a-f]{3,6}$/i.test(parts[2] || "") ? parts[2] : "#2563EB";
    const m = /^([A-Za-z]+\d+):([A-Za-z]+\d+)$/.exec(rangeStr);
    const vals = [];
    if (m && this.sheet) {
      const p1 = fromA1(m[1]);
      const p2 = fromA1(m[2]);
      if (p1 && p2) {
        const r1 = Math.min(p1.r, p2.r), r2 = Math.max(p1.r, p2.r);
        const c1 = Math.min(p1.c, p2.c), c2 = Math.max(p1.c, p2.c);
        for (let r = r1; r <= r2; r++) {
          for (let c = c1; c <= c2; c++) {
            let raw = (this.sheet.cells || {})[`${r},${c}`]?.value;
            if (typeof raw === "string" && raw.startsWith("=")) raw = this._evalDesignStaticFormula(raw);
            const n = Number(String(raw ?? "").replace(/[,¥$￥%\s]/g, ""));
            if (raw !== "" && raw != null && Number.isFinite(n)) vals.push(n);
          }
        }
      }
    }
    const data = vals.length >= 2 ? vals : [12, 18, 14, 24, 20, 29];
    const W = 88, H = 20, pad = 2;
    const min = Math.min(...data), max = Math.max(...data);
    const span = max - min || 1;
    if (kind === "bar" || kind === "winloss") {
      const bw = Math.max(2, (W - pad * 2) / data.length - 1.5);
      const step = (W - pad * 2) / data.length;
      const rects = data.map((v, i) => {
        const x = pad + i * step;
        if (kind === "winloss") {
          const pos = v >= 0;
          const h = 7;
          const y = pos ? 2 : 11;
          return `<rect x="${x.toFixed(1)}" y="${y}" width="${bw.toFixed(1)}" height="${h}" rx="1" fill="${pos ? color : "#EF4444"}"/>`;
        }
        const h = Math.max(2, ((v - min) / span) * (H - pad * 2));
        const y = H - pad - h;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="${color}" fill-opacity="0.82"/>`;
      }).join("");
      return `<svg class="rpt-sparkline-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:20px;display:block;" title="${argStr}">${rects}</svg>`;
    }
    const pts = data.map((v, i) => {
      const x = pad + (i / (data.length - 1)) * (W - pad * 2);
      const y = H - pad - ((v - min) / span) * (H - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const lastPt = pts[pts.length - 1].split(",");
    return `<svg class="rpt-sparkline-svg" viewBox="0 0 ${W} ${H}" style="width:100%;height:20px;display:block;" title="${argStr}"><polyline fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(" ")}"/><circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="2" fill="${color}"/></svg>`;
  }

  /** 取消隐藏工作表选择弹窗 */
  _openUnhideSheetsModal() {
    const sheets = this.report?.config?.sheets || [];
    const hidden = sheets.map((s, idx) => ({ s, idx })).filter((x) => x.s.hidden);
    if (!hidden.length) {
      showToast("当前没有已隐藏的工作表", "info");
      return;
    }
    document.getElementById("rptUnhideModal")?.remove();
    const mask = document.createElement("div");
    mask.id = "rptUnhideModal";
    mask.className = "modal-backdrop open";
    mask.innerHTML = `
      <div class="modal-card" style="width:360px;max-width:94vw;">
        <div class="modal-head">
          <h3>取消隐藏工作表</h3>
          <button type="button" class="btn btn-xs btn-ghost" id="uhClose">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:6px;">
          ${hidden.map((x, i) => `
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;">
              <input type="checkbox" data-uh-idx="${x.idx}" ${i === 0 ? "checked" : ""} />
              <span>${String(x.s.name || `Sheet${x.idx + 1}`).replace(/</g, "&lt;")}</span>
            </label>`).join("")}
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-xs" id="uhCancel">取消</button>
          <button type="button" class="btn btn-xs btn-primary" id="uhOk">取消隐藏</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.addEventListener("click", (e) => { if (e.target === mask) close(); });
    mask.querySelector("#uhClose").onclick = close;
    mask.querySelector("#uhCancel").onclick = close;
    mask.querySelector("#uhOk").onclick = () => {
      const checked = [...mask.querySelectorAll("[data-uh-idx]:checked")].map((el) => Number(el.dataset.uhIdx));
      if (!checked.length) { close(); return; }
      this.snapshot();
      checked.forEach((idx) => { if (sheets[idx]) sheets[idx].hidden = false; });
      this.activeSheetIdx = checked[0];
      this.renderAll();
      close();
    };
  }

  exportConfigJson() {
    if (!this.report) return;
    const payload = {
      name: this.report.name,
      code: this.report.code,
      category: this.report.category,
      description: this.report.description,
      config: this.report.config,
    };
    const defaultFilename = `${this.report.code || "report"}.report.json`;
    if (this.ctx.onExportTemplate) {
      this.ctx.onExportTemplate({ payload, defaultFilename });
      return;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** 为网格画布绑定左栏数据集/字段拖拽落位监听（支持弹 4 选 1 铺表浮标或字段直放） */
  _bindSheetCanvasFieldDrop() {
    const tbl = document.getElementById("rptGridTable");
    if (!tbl || tbl.dataset.fieldDropBound === "1") return;
    tbl.dataset.fieldDropBound = "1";
    tbl.addEventListener("dragover", (e) => {
      const types = Array.from(e.dataTransfer?.types || []);
      if (types.includes("application/x-th-sheet-ds") || types.includes("application/x-th-sheet-field")) {
        e.preventDefault();
      }
    });
    tbl.addEventListener("drop", (e) => {
      const td = e.target.closest("td[data-r][data-c]");
      if (!td || !this.sheet) return;
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      const rawField = e.dataTransfer?.getData("application/x-th-sheet-field");
      if (rawField) {
        e.preventDefault();
        try {
          const { code, field } = JSON.parse(rawField);
          this.snapshot();
          this.sel = { r1: r, c1: c, r2: r, c2: c };
          this.setCellValue(r, c, `#{${code}.${field}}`);
          if (!this.report.config.datasetCodes) this.report.config.datasetCodes = [];
          if (!this.report.config.datasetCodes.includes(code)) this.report.config.datasetCodes.push(code);
          this.renderAll();
          showToast(`已绑定 #{${code}.${field}}`, "ok");
        } catch { /* ignore */ }
        return;
      }
      const dsCode = e.dataTransfer?.getData("application/x-th-sheet-ds");
      if (dsCode) {
        e.preventDefault();
        this.sel = { r1: r, c1: c, r2: r, c2: c };
        document.querySelectorAll(".sheet-drop-pop").forEach((el) => el.remove());
        const pop = document.createElement("div");
        pop.className = "sheet-drop-pop";
        pop.style.left = `${Math.min(window.innerWidth - 220, e.clientX + 6)}px`;
        pop.style.top = `${Math.min(window.innerHeight - 44, e.clientY + 6)}px`;
        pop.innerHTML = [
          ["detail", "明细表"],
          ["group", "分组表"],
          ["crosstab", "交叉表"],
          ["fill", "填报表"],
        ].map(([k, l]) => `<button type="button" class="btn btn-xs btn-primary" data-pop-k="${k}">${l}</button>`).join("");
        document.body.appendChild(pop);
        const closePop = () => pop.remove();
        pop.querySelectorAll("[data-pop-k]").forEach((btn) => {
          btn.addEventListener("click", () => {
            this._stampDatasetTable(dsCode, btn.dataset.popK);
            closePop();
          });
        });
        setTimeout(() => document.addEventListener("click", closePop, { once: true }), 20);
      }
    });
  }

  /** 从左侧数据集一键铺出「明细/分组/交叉/填报」绑定区（自动继承中文语义名与数字格式） */
  _stampDatasetTable(dsCode, kind = "detail") {
    if (!this.sheet) return;
    const ds = (this.ctx.getDatasets() || []).find((d) => d.code === dsCode);
    const fields = (ds?.fields || []).slice(0, 12);
    if (!fields.length) {
      showToast("该数据集暂无字段，请先运行探测字段", "info");
      return;
    }
    const fmeta = ds?.field_meta || {};
    this.snapshot();
    const { r1, c1 } = this.normSel;
    if ((this.sheet.rows || 14) < r1 + 4) this.sheet.rows = r1 + 4;
    if ((this.sheet.cols || 10) < c1 + fields.length) this.sheet.cols = c1 + fields.length;
    this.sheet.cells = this.sheet.cells || {};

    if (kind === "crosstab" && fields.length >= 3) {
      const fRow = fields[0];
      const fCol = fields[1];
      const fVal = fields.find((f) => (fmeta[f]?.role === "metric") || /(amount|revenue|total|count|qty)/i.test(f)) || fields[2];
      const lbl = (f) => fmeta[f]?.label || f;
      this.sheet.cells[`${r1},${c1}`] = { value: `${lbl(fRow)} \\ ${lbl(fCol)}`, style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true } };
      this.sheet.cells[`${r1},${c1 + 1}`] = { value: `#{${dsCode}.across(${fCol})}`, style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true } };
      this.sheet.cells[`${r1 + 1},${c1}`] = { value: `#{${dsCode}.group(${fRow})}`, style: { bold: true, border: true, align: "center" } };
      this.sheet.cells[`${r1 + 1},${c1 + 1}`] = { value: `#{${dsCode}.${fVal}}`, style: { border: true, align: "right", format: "number2" } };
      this.sheet.cells[`${r1 + 2},${c1}`] = { value: "合计", style: { bold: true, bg: "#F8FAFC", align: "center", border: true } };
      this.sheet.cells[`${r1 + 2},${c1 + 1}`] = { value: `=SUM(${colToLetters(c1 + 1)}${r1 + 2})`, style: { bold: true, bg: "#F8FAFC", align: "right", format: "number2", border: true } };
    } else {
      fields.forEach((f, i) => {
        const cc = c1 + i;
        const fm = fmeta[f] || {};
        const isNumHint = fm.role === "metric" || /(amount|revenue|target|qty|count|price|rate|total|budget|value|cost|score)/i.test(f);
        const headLbl = fm.label || f;
        this.sheet.cells[`${r1},${cc}`] = {
          value: fm.unit && isNumHint ? `${headLbl}(${fm.unit})` : headLbl,
          style: { bold: true, bg: "#EFF6FF", color: "#1E3A8A", align: "center", border: true },
        };
        let expr = `#{${dsCode}.${f}}`;
        if (kind === "group" && i === 0) expr = `#{${dsCode}.group(${f})}`;
        const cellStyle = { align: isNumHint ? "right" : "left", border: true };
        if (isNumHint && fm.format && fm.format !== "text") cellStyle.format = fm.format === "currency" ? "number2" : fm.format;
        const cellObj = { value: expr, style: cellStyle };
        if (kind === "fill" && i > 0) {
          cellObj.writeback = { enabled: true, table: dsCode, pkCol: fields[0], pkField: fields[0], targetCol: f, inputType: isNumHint ? "number" : "text" };
        }
        this.sheet.cells[`${r1 + 1},${cc}`] = cellObj;
        this.sheet.cells[`${r1 + 2},${cc}`] = {
          value: i === 0 ? "合计" : (isNumHint ? `=SUM(${colToLetters(cc)}${r1 + 2})` : ""),
          style: { bold: true, bg: "#F8FAFC", align: isNumHint ? "right" : "center", border: true },
        };
      });
    }

    if (!this.report.config.datasetCodes) this.report.config.datasetCodes = [];
    if (!this.report.config.datasetCodes.includes(dsCode)) this.report.config.datasetCodes.push(dsCode);
    this.sel = { r1, c1, r2: r1 + 2, c2: c1 + (kind === "crosstab" ? 1 : fields.length - 1) };
    this.renderAll();
    const kindLbl = { detail: "明细", group: "分组汇总", crosstab: "交叉透视", fill: "在线填报" }[kind] || "明细";
    showToast(`已生成${kindLbl}绑定区`, "ok");
  }

  /** 切换设计态「真数据」只读显示预览（不改动 cell.value 原模板表达式） */
  async _toggleLiveDataPreview() {
    this.liveDataPreviewMode = !this.liveDataPreviewMode;
    if (this.liveDataPreviewMode) {
      this._livePreviewRowsCache = this._livePreviewRowsCache || new Map();
      const codes = new Set(this.report?.config?.datasetCodes || []);
      Object.values(this.sheet?.cells || {}).forEach((cell) => {
        const m = /^#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\./.exec(String(cell?.value || "").trim());
        if (m) codes.add(m[1]);
      });
      await Promise.all(
        [...codes].map(async (c) => {
          try {
            const res = await api.queryDatasetByCode(c, {});
            this._livePreviewRowsCache.set(c, res.rows || []);
          } catch { /* ignore */ }
        })
      );
      showToast("已开启设计态真数据预览（双击或公式栏仍为原表达式）", "ok");
    } else {
      showToast("已恢复模板公式占位显示", "info");
    }
    this.renderDatasetTree();
    this.renderGrid();
  }

  /** 切换表单设计器左右分屏实时预览 */
  toggleSplitLivePreview() {
    const vp = document.getElementById("rptGridViewport");
    const btn = document.getElementById("btnRptSplitPreview");
    if (!vp) return;
    if (this._splitLiveOn) {
      this._splitLiveOn = false;
      btn?.classList.remove("btn-active");
      clearTimeout(this._splitLiveTimer);
      const splitHost = document.getElementById("rptSplitLiveHost");
      if (splitHost && splitHost.parentElement) {
        splitHost.parentElement.insertBefore(vp, splitHost);
        splitHost.remove();
      }
      return;
    }
    this._splitLiveOn = true;
    btn?.classList.add("btn-active");
    const parent = vp.parentElement;
    if (!parent) return;
    const splitHost = document.createElement("div");
    splitHost.id = "rptSplitLiveHost";
    splitHost.className = "designer-split-live";
    const editorWrap = document.createElement("div");
    editorWrap.className = "split-editor-wrap";
    parent.insertBefore(splitHost, vp);
    editorWrap.appendChild(vp);
    splitHost.appendChild(editorWrap);
    const pane = document.createElement("div");
    pane.id = "rptSplitLivePane";
    pane.className = "split-live-pane";
    pane.innerHTML = `
      <div class="split-live-head">
        <span>实时预览 (500ms 自动同步)</span>
        <span style="display:inline-flex;gap:4px;">
          <button type="button" class="btn btn-xs" id="btnRptSplitRefresh">刷新</button>
          <button type="button" class="btn btn-xs btn-ghost" id="btnRptSplitClose">✕</button>
        </span>
      </div>
      <div class="split-live-body" id="rptSplitLiveBody"><div style="color:#64748B;padding:12px;">渲染中...</div></div>`;
    splitHost.appendChild(pane);
    pane.querySelector("#btnRptSplitRefresh")?.addEventListener("click", () => this.refreshSplitLivePreview());
    pane.querySelector("#btnRptSplitClose")?.addEventListener("click", () => this.toggleSplitLivePreview());
    this.refreshSplitLivePreview();
    if (!this._splitRenderHooked) {
      this._splitRenderHooked = true;
      const origRenderAll = this.renderAll.bind(this);
      this.renderAll = (...args) => {
        const ret = origRenderAll(...args);
        if (this._splitLiveOn) {
          clearTimeout(this._splitLiveTimer);
          this._splitLiveTimer = setTimeout(() => this.refreshSplitLivePreview(), 500);
        }
        return ret;
      };
    }
  }

  /** 拉取高保真 HTML 渲染结果绘制到分屏右侧 iframe（含图表、条码、合并单元格与水印） */
  async refreshSplitLivePreview() {
    if (!this._splitLiveOn || !this.report) return;
    const body = document.getElementById("rptSplitLiveBody");
    if (!body) return;
    try {
      const res = await fetch(`/api/reports/${this.report.id}/export`, {
        method: "POST",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ format: "html", params: {}, config: this.report.config, sheet_index: this.activeSheetIdx }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const htmlStr = await res.text();
      body.style.padding = "0";
      let iframe = body.querySelector("#rptSplitFrame");
      if (!iframe) {
        body.innerHTML = `<iframe id="rptSplitFrame" class="split-live-iframe" sandbox="allow-same-origin"></iframe>`;
        iframe = body.querySelector("#rptSplitFrame");
      }
      if (iframe) iframe.srcdoc = htmlStr;
    } catch (err) {
      const safeErr = String(err?.message || err || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      body.innerHTML = `<div style="color:#DC2626;padding:8px;">实时预览失败：${safeErr}</div>`;
    }
  }

  /** 一键套用企业 VI 配色包到当前工作表或选区 */
  openViThemeModal() {
    if (!this.sheet) return;
    const themes = [
      { key: "gov_blue", name: "政务深蓝", titleBg: "#0F2C59", titleColor: "#FFFFFF", hdrBg: "#1D4ED8", hdrColor: "#FFFFFF", totalBg: "#EFF6FF", totalColor: "#1E3A8A", border: "#93C5FD" },
      { key: "fin_green", name: "财务墨绿", titleBg: "#064E3B", titleColor: "#FFFFFF", hdrBg: "#047857", hdrColor: "#FFFFFF", totalBg: "#ECFDF5", totalColor: "#065F46", border: "#6EE7B7" },
      { key: "tech_indigo", name: "科技靛蓝", titleBg: "#1E1B4B", titleColor: "#FFFFFF", hdrBg: "#4338CA", hdrColor: "#FFFFFF", totalBg: "#EEF2FF", totalColor: "#312E81", border: "#A5B4FC" },
      { key: "biz_slate", name: "简约商务灰", titleBg: "#1E293B", titleColor: "#FFFFFF", hdrBg: "#334155", hdrColor: "#FFFFFF", totalBg: "#F1F5F9", totalColor: "#0F172A", border: "#CBD5E1" },
    ];
    this.ctx.openModal(
      "一键套用企业 VI 配色包",
      `<div style="display:flex;flex-direction:column;gap:8px;">
        <div class="prop-grid" style="grid-template-columns:80px 1fr;">
          <label>作用范围</label>
          <select class="ctrl-select" id="viScopeSel">
            <option value="smart">智能识别整表（仅主标题 / 非绑定表头 / 汇总行）</option>
            <option value="selection">仅应用到当前选中区域</option>
          </select>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          ${themes.map((th) => `
            <button type="button" class="btn" data-vi-pick="${th.key}" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;height:auto;">
              <span style="font-weight:600;">${th.name}</span>
              <span style="display:inline-flex;gap:3px;">
                <i style="width:14px;height:14px;border-radius:3px;background:${th.titleBg};display:inline-block;"></i>
                <i style="width:14px;height:14px;border-radius:3px;background:${th.hdrBg};display:inline-block;"></i>
                <i style="width:14px;height:14px;border-radius:3px;background:${th.totalBg};border:1px solid ${th.border};display:inline-block;"></i>
              </span>
            </button>`).join("")}
        </div>
      </div>`,
      `<button type="button" class="btn" id="mdlViClose">关闭</button>`
    );
    document.getElementById("mdlViClose")?.addEventListener("click", this.ctx.closeModal);
    document.querySelectorAll("[data-vi-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const th = themes.find((x) => x.key === btn.dataset.viPick);
        if (!th || !this.sheet) return;
        const scope = document.getElementById("viScopeSel")?.value || "smart";
        this.snapshot();
        const cells = this.sheet.cells || {};
        const ns = this.normSel;
        const rStart = scope === "selection" ? ns.r1 : 0;
        const rEnd = scope === "selection" ? ns.r2 : (this.sheet.rows || 14) - 1;
        const cStart = scope === "selection" ? ns.c1 : 0;
        const cEnd = scope === "selection" ? ns.c2 : (this.sheet.cols || 10) - 1;
        for (let r = rStart; r <= rEnd; r++) {
          for (let c = cStart; c <= cEnd; c++) {
            const cell = cells[`${r},${c}`];
            if (!cell) continue;
            const raw = String(cell.raw ?? "").trim();
            const st = (cell.style = cell.style || {});
            st.border = true;
            st.borderColor = th.border;
            if (scope === "selection") {
              if (r === rStart) { st.bg = th.hdrBg; st.color = th.hdrColor; st.bold = true; }
              else if (raw.startsWith("=") || /合计|汇总|总计|小计/.test(raw)) { st.bg = th.totalBg; st.color = th.totalColor; st.bold = true; }
            } else {
              if (r === 0 && !raw.startsWith("#{")) {
                st.bg = th.titleBg; st.color = th.titleColor; st.bold = true;
              } else if (r === 1 && !raw.startsWith("#{") && !raw.startsWith("=")) {
                st.bg = th.hdrBg; st.color = th.hdrColor; st.bold = true;
              } else if (raw.startsWith("=") || /合计|汇总|总计|小计/.test(raw)) {
                st.bg = th.totalBg; st.color = th.totalColor; st.bold = true;
              }
            }
          }
        }
        this.ctx.closeModal();
        this.renderAll();
        showToast(`已套用「${th.name}」VI 配色包`, "ok");
      });
    });
  }

  async save() {
    if (!this.report) return false;
    // 保存前先提交当前正在编辑的单元格内联输入框或公式栏，避免点击「保存」按钮漏掉最后一个单元格修改
    const inlineEd = document.querySelector(".grid-inline-editor");
    if (inlineEd) {
      try { inlineEd.blur(); } catch { /* ignore */ }
    } else if (document.activeElement?.id === "rptFormulaInput") {
      try { document.activeElement.dispatchEvent(new Event("change", { bubbles: true })); } catch { /* ignore */ }
    }
    try {
      const updated = await api.updateReport(this.report.id, {
        name: this.report.name,
        code: this.report.code,
        category: this.report.category || "general",
        description: this.report.description || "",
        config: this.report.config,
      });
      const curCfg = this.report.config;
      this.report = { ...updated, config: curCfg };
      this._captureSavedSnapshot();
      showToast(t("msg.saved"), "ok");
      await this.ctx.onSaved();
      return true;
    } catch (err) {
      showToast(err.message, "danger");
      return false;
    }
  }

  /** 检查本表单所有 Sheet 的数据源有效性、字段存在性及同行单值/列表混用异常 */
  async runDataHealthCheck() {
    if (!this.report?.config || !this.ctx.openModal) return;
    const datasets = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const dsMap = new Map(datasets.map((d) => [d.code, d]));
    const usedCodes = new Set();
    const dsLocMap = {};
    const issues = [];
    const sheets = this.report.config.sheets || [this.sheet].filter(Boolean);
    const recordDsLoc = (code, loc) => {
      if (!code) return;
      usedCodes.add(code);
      if (!dsLocMap[code] && loc) dsLocMap[code] = loc;
    };

    sheets.forEach((sh, si) => {
      const shName = sh.name || `Sheet${si + 1}`;
      const cells = sh.cells || {};
      const rowMap = new Map();

      Object.entries(cells).forEach(([k, cell]) => {
        const val = String(cell?.value ?? "").trim();
        if (!val.startsWith("#{")) return;
        const [rStr, cStr] = k.split(",");
        const r = Number(rStr);
        const c = Number(cStr);
        if (!Number.isFinite(r) || !Number.isFinite(c)) return;
        const loc = { sheetIndex: si, r, c };
        const cellRef = `${shName}!${toA1(r, c)}`;
        const p = parseBindExpr(val);
        if (p.kind !== "dataset") return;
        recordDsLoc(p.dsCode, loc);
        const ds = dsMap.get(p.dsCode);
        if (!ds) {
          issues.push({
            level: "error",
            location: cellRef,
            category: "数据集不存在",
            message: `单元格绑定的数据集「${p.dsCode}」不存在，请双击重新选择有效数据集。`,
            locate: loc,
          });
        } else if (p.field && Array.isArray(ds.fields) && ds.fields.length && !ds.fields.includes(p.field)) {
          issues.push({
            level: "error",
            location: cellRef,
            category: "字段不存在",
            message: `字段「${p.field}」不在数据集「${ds.name}」的字段列表中，请双击重新选择。`,
            locate: loc,
          });
        }
        if (!rowMap.has(r)) rowMap.set(r, []);
        rowMap.get(r).push({ r, c, cellRef, dsCode: p.dsCode, mode: p.mode, loc });
      });

      // 逐行检查：单值与列表混用、多数据集列表同行冲突、横向交叉混用
      rowMap.forEach((entries, r) => {
        const listItems = entries.filter((x) => x.mode === "list" || x.mode === "group");
        const scalarItems = entries.filter((x) => ["first", "sum", "avg", "max", "min", "count"].includes(x.mode));
        const acrossItems = entries.filter((x) => x.mode === "across");
        if (listItems.length && scalarItems.length) {
          issues.push({
            level: "error",
            location: `${shName} 第${r + 1}行`,
            category: "单值与列表混用",
            message: `同一行同时存在列表扩展（${listItems[0].cellRef}）与单值/聚合（${scalarItems[0].cellRef}），扩展渲染时会导致单值重复或错位，请拆分为独立汇总行。`,
            locate: scalarItems[0].loc,
          });
        }
        const listDs = [...new Set(listItems.map((x) => x.dsCode))];
        if (listDs.length > 1) {
          issues.push({
            level: "error",
            location: `${shName} 第${r + 1}行`,
            category: "多数据集列表冲突",
            message: `同一行混用了多个数据集（${listDs.join(" / ")}）的列表扩展字段，行数不一致将导致数据错行，请拆区或改用联邦关联数据集。`,
            locate: listItems[0].loc,
          });
        }
        if (acrossItems.length && listItems.length) {
          const allDs = new Set([...acrossItems, ...listItems].map((x) => x.dsCode));
          if (allDs.size > 1) {
            issues.push({
              level: "warn",
              location: `${shName} 第${r + 1}行`,
              category: "交叉与列表跨源混用",
              message: `同一行将横向交叉扩展与不同数据集的纵向列表混用，请核实渲染布局。`,
              locate: acrossItems[0].loc,
            });
          }
        }
      });

      // 内嵌图表组件检查
      (sh.charts || []).forEach((ch, ci) => {
        const loc = { sheetIndex: si, r: Number(ch.row || 0), c: Number(ch.col || 0), chartIdx: ci };
        const cLabel = `${shName} · 内嵌组件「${ch.title || ch.type || `#${ci + 1}`}」`;
        if (!ch.datasetCode) {
          issues.push({ level: "error", location: cLabel, category: "未绑定数据集", message: "表单内嵌图表尚未绑定数据集。", locate: loc });
          return;
        }
        recordDsLoc(ch.datasetCode, loc);
        const ds = dsMap.get(ch.datasetCode);
        if (!ds) {
          issues.push({ level: "error", location: cLabel, category: "数据集不存在", message: `引用的数据集「${ch.datasetCode}」不存在。`, locate: loc });
        } else {
          const fSet = new Set(ds.fields || []);
          if (ch.xField && fSet.size && !fSet.has(ch.xField)) {
            issues.push({ level: "error", location: cLabel, category: "X轴字段不存在", message: `X轴字段「${ch.xField}」不在数据集「${ds.name}」中。`, locate: loc });
          }
          if (ch.yField && fSet.size && !fSet.has(ch.yField)) {
            issues.push({ level: "error", location: cLabel, category: "Y轴字段不存在", message: `Y轴字段「${ch.yField}」不在数据集「${ds.name}」中。`, locate: loc });
          }
        }
      });

      // 在线填报配置检查
      if (sh.writeback?.enabled) {
        if (!sh.writeback.table || !sh.writeback.pkField) {
          issues.push({
            level: "warn",
            location: `${shName} · 在线填报`,
            category: "填报配置不完整",
            message: "已开启在线填报，但目标写回表名或主键字段尚未配置完整。",
            locate: { sheetIndex: si, r: 0, c: 0 },
          });
        }
      }
    });

    await runBindingDiagnosticsAndShow({
      openModal: this.ctx.openModal,
      closeModal: this.ctx.closeModal,
      title: `表单数据源健康检查 · ${this.report?.name || ""}`,
      usedDatasetCodes: [...usedCodes],
      datasets,
      activeScene: this.ctx.getActiveScene ? this.ctx.getActiveScene() : "",
      issues,
      datasetLocateMap: dsLocMap,
      onLocate: (it) => {
        const loc = it?.locate;
        if (!loc) return;
        if (typeof loc.sheetIndex === "number" && loc.sheetIndex !== this.activeSheetIndex) {
          this.activeSheetIndex = loc.sheetIndex;
          this.renderSheetTabs?.();
        }
        const r = Number(loc.r || 0);
        const c = Number(loc.c || 0);
        this.sel = { r1: r, c1: c, r2: r, c2: c };
        this.renderGrid();
        this.syncSelectionUI();
        document.getElementById("rptDesignerShell")?.classList.remove("hide-right");
        requestAnimationFrame(() => {
          const td = document.querySelector(`#rptGridViewport td[data-r="${r}"][data-c="${c}"]`);
          if (td) {
            td.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
            td.classList.remove("hc-locate-pulse");
            void td.offsetWidth;
            td.classList.add("hc-locate-pulse");
            setTimeout(() => td.classList.remove("hc-locate-pulse"), 2000);
          }
        });
        showToast(`已定位到：${it.location || toA1(r, c)}`, "info");
      },
    });
  }

  /** 双击表单内嵌/浮动组件：弹出「基础属性 + 关联数据源」一体化配置框 */
  _openSheetWidgetModal(idx) {
    const ch = this.sheet?.charts?.[idx];
    if (!ch || !this.ctx.openModal) return;
    const esc = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const datasets = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const activeScene = this.ctx.getActiveScene ? this.ctx.getActiveScene() : "";
    const unitPresets = ["", "%", "kW", "MW", "kWh", "万kWh", "万元", "tCO2", "℃", "V", "台", "次"];
    const st = ch.style || {};
    if (st.unit && !unitPresets.includes(st.unit)) unitPresets.push(st.unit);

    const wTypeOpts = SHARED_BI_WIDGET_TYPES.map(
      (w) => `<option value="${esc(w.type)}" ${(ch.type || "bar") === w.type ? "selected" : ""}>${esc(t(w.labelKey) || w.fallback)}</option>`
    ).join("");

    const renderTypeAndDsArea = (wType, dsCode, autoPick = false) => {
      const ds = datasets.find((d) => d.code === dsCode);
      const fields = ds?.fields || [];
      const meta = ds?.field_meta || {};
      const smart = autoPick ? pickSmartDatasetFields(ds, wType) : {};
      const curX = autoPick ? (smart.xField || fields[0] || "") : (ch.xField || fields[0] || "");
      const curY = autoPick ? (smart.yField || fields[1] || fields[0] || "") : (ch.yField || fields[1] || fields[0] || "");
      const curY2 = autoPick ? (smart.yField2 || "") : (ch.yField2 || "");
      const curVal = autoPick ? (smart.valueField || fields[1] || fields[0] || "") : (ch.valueField || ch.yField || fields[1] || fields[0] || "");

      if (wType === "image") {
        const rawUrl = String(st.url || ch.url || "");
        const isLocal = rawUrl.startsWith("data:image/");
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>图片来源</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input class="ctrl-input mono" id="shMdlUrl" value="${esc(isLocal ? "" : rawUrl)}" data-data-url="${isLocal ? esc(rawUrl) : ""}" placeholder="${isLocal ? "[已加载本地图片，可输入云端 URL 覆盖]" : "https://... 或点击右侧从本地加载"}" style="flex:1;min-width:0;" />
            <button type="button" class="btn btn-sm" id="btnShMdlPickImg" title="从本地文件目录选择图片">📁 本地选择</button>
            <button type="button" class="btn btn-sm" id="btnShMdlImgTx" title="裁剪 / 放大 / 缩小 / 旋转">✂ 裁剪/旋转</button>
            <button type="button" class="btn btn-sm btn-ghost" id="btnShMdlClearImg" title="清空图片" style="padding:0 8px;">✕</button>
            <input type="file" id="shMdlImgFile" accept="image/*" style="display:none;" />
          </div>
          <label>预览</label>
          <div id="shMdlImgPreview" style="min-height:48px;max-height:110px;border:1px dashed var(--border-subtle);border-radius:6px;display:flex;align-items:center;justify-content:center;gap:10px;padding:6px;background:var(--bg-subtle);overflow:hidden;">
            ${rawUrl ? `<img src="${esc(rawUrl)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${isLocal ? `本地图片 (${Math.max(1, Math.round(rawUrl.length * 0.75 / 1024))} KB)` : "云端 / 站内 URL"}</span>` : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`}
          </div>
        </div>`;
      }
      if (wType === "iframe") {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>资源 URL</label><input class="ctrl-input mono" id="shMdlUrl" value="${esc(st.url || ch.url || "")}" placeholder="https://... 或 /static/..." />
        </div>`;
      }
      if (["title", "marquee", "textbox"].includes(wType)) {
        return `<div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>显示文本</label><input class="ctrl-input" id="shMdlText" value="${esc(st.text || ch.text || ch.title || "")}" />
        </div>`;
      }
      if (["clock", "decoration"].includes(wType)) {
        return `<div style="font-size:12px;color:var(--text-tertiary);">该组件无需绑定数据集。</div>`;
      }
      let fHtml = "";
      if (["kpi", "gauge", "liquid"].includes(wType)) {
        fHtml = `
          <label>数值字段</label>
          <select class="ctrl-select" id="shMdlValField">${buildFieldSelectOptionsHtml(ds, curVal, false)}</select>
          <label>聚合方式</label>
          <select class="ctrl-select" id="shMdlAgg">
            ${[["sum", "求和 SUM"], ["avg", "均值 AVG"], ["max", "最大值 MAX"], ["min", "最小值 MIN"], ["count", "计数 COUNT"]]
              .map(([v, lbl]) => `<option value="${v}" ${(st.agg || "sum") === v ? "selected" : ""}>${lbl}</option>`).join("")}
          </select>
          <label>显示单位</label>
          <select class="ctrl-select" id="shMdlUnit">
            ${unitPresets.map((u) => `<option value="${esc(u)}" ${(st.unit || "") === u ? "selected" : ""}>${u ? esc(u) : "— 无单位 —"}</option>`).join("")}
          </select>
          ${["gauge", "liquid"].includes(wType) ? `<label>目标上限</label><input type="number" class="ctrl-input mono" id="shMdlMax" value="${Number(st.max || 100)}" />` : ""}
        `;
      } else if (wType === "table") {
        const curCols = autoPick ? fields.slice(0, 6) : (Array.isArray(ch.columns) && ch.columns.length ? ch.columns : fields.slice(0, 6));
        const colSet = new Set(curCols);
        fHtml = `
          <label style="align-self:start;padding-top:4px;">展示列</label>
          <div style="display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-xs" id="shMdlColsAll">全选</button>
              <button type="button" class="btn btn-xs" id="shMdlColsNone">清空</button>
            </div>
            <div class="ds-col-check-grid" id="shMdlColsGrid">
              ${fields.map((f) => {
                const lbl = meta[f]?.label && String(meta[f].label).trim();
                const text = lbl && lbl !== f ? `${lbl} (${f})` : f;
                return `<label class="ds-col-check-item"><input type="checkbox" value="${esc(f)}" ${colSet.has(f) ? "checked" : ""} /><span>${esc(text)}</span></label>`;
              }).join("") || `<div style="font-size:12px;color:var(--text-tertiary);">请先选择数据集</div>`}
            </div>
          </div>
        `;
      } else if (wType === "xy_curve") {
        fHtml = `
          <label>数据形态</label>
          <select class="ctrl-select" id="shMdlXyLayout">
            ${[["auto", "自动识别"], ["wide_pairs", "成对横表(p1,o1..pN,oN)"], ["tall", "纵表(X,Y列)"]].map(([v, l]) => `<option value="${v}" ${(st.xyLayout || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
          <label>平滑样条</label>
          <select class="ctrl-select" id="shMdlXySmooth">
            <option value="1" ${st.smooth !== false ? "selected" : ""}>平滑样条</option>
            <option value="0" ${st.smooth === false ? "selected" : ""}>直线折线</option>
          </select>
          <label>X / Y 前缀</label>
          <div class="prop-row2">
            <input class="ctrl-input mono" id="shMdlXyXPref" value="${esc(st.xyXPrefix || "")}" placeholder="X前缀如 p" />
            <input class="ctrl-input mono" id="shMdlXyYPref" value="${esc(st.xyYPrefix || "")}" placeholder="Y前缀如 o" />
          </div>
          <label>点数字段</label>
          <select class="ctrl-select" id="shMdlXyCntFld">${buildFieldSelectOptionsHtml(ds, st.xyCountField || "", true, "— 自动识别 —")}</select>
        `;
      } else {
        fHtml = `
          <label>维度/X轴</label>
          <select class="ctrl-select" id="shMdlXField">${buildFieldSelectOptionsHtml(ds, curX, false)}</select>
          <label>指标/Y轴</label>
          <select class="ctrl-select" id="shMdlYField">${buildFieldSelectOptionsHtml(ds, curY, false)}</select>
          ${["line", "scatter", "combo", "ec_stacked_bar", "ec_area_stack", "ec_dumbbell", "ec_nested_pie"].includes(wType) ? `<label>第二指标 Y2</label><select class="ctrl-select" id="shMdlYField2">${buildFieldSelectOptionsHtml(ds, curY2, true, "— 不启用 —")}</select>` : ""}
          ${wType === "ec_stacked_bar" ? `<label>堆积模式</label><select class="ctrl-select" id="shMdlStackPct"><option value="0" ${!st.stackPct ? "selected" : ""}>标准绝对值堆积</option><option value="1" ${st.stackPct ? "selected" : ""}>100% 百分比堆积</option></select>` : ""}
          ${wType === "ec_mindmap" ? `<label>导图布局</label><select class="ctrl-select" id="shMdlMindmapLayout"><option value="orthogonal" ${(st.mindmapLayout || "orthogonal") === "orthogonal" ? "selected" : ""}>正交树状</option><option value="radial" ${st.mindmapLayout === "radial" ? "selected" : ""}>径向发散</option></select>` : ""}
        `;
      }
      return `
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>数据集</label>
          <select class="ctrl-select" id="shMdlDs">${buildDatasetSelectOptionsHtml(datasets, dsCode, activeScene, true)}</select>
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
            <input class="ctrl-input" id="shMdlTitle" value="${esc(ch.title || "")}" />
            <label>控件类型</label>
            <select class="ctrl-select" id="shMdlType">${wTypeOpts}</select>
            <label>排版方式</label>
            <select class="ctrl-select" id="shMdlLayout">
              <option value="inline" ${(!ch.layoutMode || ch.layoutMode === "inline") ? "selected" : ""}>嵌入单元格 (inline)</option>
              <option value="float_front" ${ch.layoutMode === "float_front" ? "selected" : ""}>浮于表格上方 (float_front)</option>
              <option value="float_back" ${ch.layoutMode === "float_back" ? "selected" : ""}>衬于表格下方 (float_back)</option>
            </select>
            <label>宽 / 高(px)</label>
            <div class="prop-row2">
              <input type="number" class="ctrl-input mono" id="shMdlW" value="${Number(ch.w || 360)}" />
              <input type="number" class="ctrl-input mono" id="shMdlH" value="${Number(ch.height || 200)}" />
            </div>
          </div>
        </div>
        <div data-mdl-pane="data" style="display:none;">
          <div id="shMdlDynArea">${renderTypeAndDsArea(ch.type || "bar", ch.datasetCode || "", false)}</div>
        </div>
      </div>
    `;
    const footHtml = `<button type="button" class="btn" id="shMdlCancel">取消</button><button type="button" class="btn btn-primary" id="shMdlOk">应用</button>`;
    this.ctx.openModal(`编辑表单组件属性与数据源 · ${ch.title || ch.type}`, bodyHtml, footHtml);
    bindModalTabs(document.getElementById("modalBody") || document);

    const dynArea = document.getElementById("shMdlDynArea");
    const typeSel = document.getElementById("shMdlType");
    const bindDynEvents = () => {
      document.getElementById("shMdlDs")?.addEventListener("change", (e) => {
        if (dynArea) {
          dynArea.innerHTML = renderTypeAndDsArea(typeSel?.value || ch.type || "bar", e.target.value, true);
          bindDynEvents();
        }
      });
      document.getElementById("shMdlColsAll")?.addEventListener("click", () => {
        document.querySelectorAll('#shMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = true; });
      });
      document.getElementById("shMdlColsNone")?.addEventListener("click", () => {
        document.querySelectorAll('#shMdlColsGrid input[type="checkbox"]').forEach((c) => { c.checked = false; });
      });
      const urlInp = document.getElementById("shMdlUrl");
      const fileInp = document.getElementById("shMdlImgFile");
      const prevBox = document.getElementById("shMdlImgPreview");
      const syncImgPrev = (src, label) => {
        if (!prevBox) return;
        prevBox.innerHTML = src
          ? `<img src="${esc(src)}" style="max-height:92px;max-width:65%;object-fit:contain;border-radius:4px;" /><span style="font-size:11px;color:var(--text-secondary);">${esc(label || "")}</span>`
          : `<span style="font-size:11.5px;color:var(--text-tertiary);">— 支持输入云资源 URL 或从本地文件目录加载 —</span>`;
      };
      document.getElementById("btnShMdlPickImg")?.addEventListener("click", () => fileInp?.click());
      document.getElementById("btnShMdlImgTx")?.addEventListener("click", () => {
        const curU = (urlInp?.dataset?.dataUrl || urlInp?.value || ch.style?.url || ch.url || "").trim();
        ch.style = ch.style || {};
        if (curU) ch.style.url = curU;
        this.ctx.closeModal?.();
        this._startSheetWidgetInlineEdit(idx);
      });
      document.getElementById("btnShMdlClearImg")?.addEventListener("click", () => {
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
    bindDynEvents();
    typeSel?.addEventListener("change", () => {
      const curDs = document.getElementById("shMdlDs")?.value || ch.datasetCode || "";
      if (dynArea) {
        dynArea.innerHTML = renderTypeAndDsArea(typeSel.value, curDs, false);
        bindDynEvents();
      }
    });

    document.getElementById("shMdlCancel")?.addEventListener("click", () => this.ctx.closeModal?.());
    document.getElementById("shMdlOk")?.addEventListener("click", async () => {
      this.snapshot();
      const nextType = typeSel?.value || ch.type || "bar";
      ch.title = document.getElementById("shMdlTitle")?.value ?? ch.title;
      ch.type = nextType;
      ch.layoutMode = document.getElementById("shMdlLayout")?.value || "inline";
      ch.w = Math.max(80, Number(document.getElementById("shMdlW")?.value || ch.w || 360));
      ch.height = Math.max(48, Number(document.getElementById("shMdlH")?.value || ch.height || 200));
      ch.style = ch.style || {};
      if (["image", "iframe"].includes(nextType)) {
        const urlEl = document.getElementById("shMdlUrl");
        const nextUrl = (urlEl?.dataset?.dataUrl || urlEl?.value || "").trim();
        const urlChanged = nextUrl !== String(ch.style.url || "");
        ch.style.url = nextUrl;
        if (nextType === "image" && nextUrl && (urlChanged || !ch.style.naturalWidth)) {
          delete ch.style.naturalWidth;
          delete ch.style.naturalHeight;
          await this._applySheetImageBoxSize(ch);
        }
      } else if (["title", "marquee", "textbox"].includes(nextType)) {
        ch.style.text = document.getElementById("shMdlText")?.value ?? "";
      } else if (!["clock", "decoration"].includes(nextType)) {
        const nextDs = document.getElementById("shMdlDs")?.value || "";
        if (!nextDs) { showToast("请先选择有效数据集", "err"); return; }
        ch.datasetCode = nextDs;
        if (["kpi", "gauge", "liquid"].includes(nextType)) {
          ch.valueField = document.getElementById("shMdlValField")?.value || "";
          ch.yField = ch.valueField;
          ch.style.agg = document.getElementById("shMdlAgg")?.value || "sum";
          ch.style.unit = document.getElementById("shMdlUnit")?.value ?? "";
          const maxEl = document.getElementById("shMdlMax");
          if (maxEl) ch.style.max = Number(maxEl.value) || 100;
        } else if (nextType === "table") {
          const checked = [...document.querySelectorAll('#shMdlColsGrid input[type="checkbox"]:checked')].map((c) => c.value);
          if (!checked.length) { showToast("请至少勾选 1 个展示列", "err"); return; }
          ch.columns = checked;
        } else if (nextType === "xy_curve") {
          ch.style.xyLayout = document.getElementById("shMdlXyLayout")?.value || "auto";
          ch.style.smooth = document.getElementById("shMdlXySmooth")?.value !== "0";
          ch.style.xyXPrefix = document.getElementById("shMdlXyXPref")?.value?.trim() || "";
          ch.style.xyYPrefix = document.getElementById("shMdlXyYPref")?.value?.trim() || "";
          ch.style.xyCountField = document.getElementById("shMdlXyCntFld")?.value || "";
        } else {
          ch.xField = document.getElementById("shMdlXField")?.value || "";
          ch.yField = document.getElementById("shMdlYField")?.value || "";
          const y2El = document.getElementById("shMdlYField2");
          if (y2El) ch.yField2 = y2El.value || "";
          const spEl = document.getElementById("shMdlStackPct");
          if (spEl) ch.style.stackPct = spEl.value === "1";
          const mmEl = document.getElementById("shMdlMindmapLayout");
          if (mmEl) ch.style.mindmapLayout = mmEl.value || "orthogonal";
        }
      }
      this.ctx.closeModal?.();
      await this._ensureWidgetDatasets([ch]);
      this.renderGrid();
      this.renderLiveWidgetsPreview();
      showToast("组件属性与数据源已更新", "ok");
    });
  }

  /** 双击单元格条码 / 二维码 / 迷你图表达式：弹出选择题式属性与数据源配置框 */
  _openSheetSpecialExprModal(r, c, kind, inner) {
    if (!this.ctx.openModal) return;
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const datasets = this.ctx.getDatasets ? this.ctx.getDatasets() : [];
    const activeScene = this.ctx.getActiveScene ? this.ctx.getActiveScene() : "";
    const dm = /^([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(inner);
    const isDsMode = Boolean(dm) || kind === "sparkline";
    const initDsCode = dm ? dm[1] : (datasets.find((d) => (d.scene_code || "general") === activeScene)?.code || datasets[0]?.code || "");
    const initDs = datasets.find((d) => d.code === initDsCode);
    const initField = dm ? dm[2] : (initDs?.fields?.[0] || "");

    const bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>组件类型</label>
          <select class="ctrl-select" id="shSpKind">
            <option value="barcode" ${kind === "barcode" ? "selected" : ""}>Code128 条码</option>
            <option value="qrcode" ${kind === "qrcode" ? "selected" : ""}>QR 二维码</option>
            <option value="sparkline" ${kind === "sparkline" ? "selected" : ""}>迷你趋势图 (Sparkline)</option>
          </select>
          <label>内容来源</label>
          <select class="ctrl-select" id="shSpSrc">
            <option value="dataset" ${isDsMode ? "selected" : ""}>关联数据集字段</option>
            <option value="fixed" ${!isDsMode ? "selected" : ""}>固定文本编码</option>
          </select>
        </div>
        <div id="shSpDsArea" class="prop-grid" style="grid-template-columns:86px 1fr;${isDsMode ? "" : "display:none;"}">
          <label>数据集</label>
          <select class="ctrl-select" id="shSpDs">${buildDatasetSelectOptionsHtml(datasets, initDsCode, activeScene, !datasets.length)}</select>
          <label>数据字段</label>
          <select class="ctrl-select" id="shSpField">${buildFieldSelectOptionsHtml(initDs, initField, false)}</select>
        </div>
        <div id="shSpFixedArea" class="prop-grid" style="grid-template-columns:86px 1fr;${!isDsMode ? "" : "display:none;"}">
          <label>固定文本</label>
          <input class="ctrl-input mono" id="shSpFixedInp" value="${esc(dm ? "" : inner)}" />
        </div>
        <div class="prop-grid" style="grid-template-columns:86px 1fr;">
          <label>合成预览</label>
          <div class="ds-bind-preview" id="shSpPrev"></div>
        </div>
      </div>
    `;
    const footHtml = `<button type="button" class="btn" id="shSpCancel">取消</button><button type="button" class="btn btn-primary" id="shSpOk">应用</button>`;
    this.ctx.openModal(`编辑单元格组件 (${toA1(r, c)})`, bodyHtml, footHtml);

    const kEl = document.getElementById("shSpKind");
    const sEl = document.getElementById("shSpSrc");
    const dEl = document.getElementById("shSpDs");
    const fEl = document.getElementById("shSpField");
    const fixEl = document.getElementById("shSpFixedInp");
    const prevEl = document.getElementById("shSpPrev");
    const compose = () => {
      const k = kEl?.value || "barcode";
      if ((sEl?.value || "dataset") === "fixed") return `#{${k}(${String(fixEl?.value || "").trim()})}`;
      return `#{${k}(${dEl?.value || ""}.${fEl?.value || ""})}`;
    };
    const sync = () => {
      const isDs = (sEl?.value || "dataset") === "dataset";
      const da = document.getElementById("shSpDsArea");
      const fa = document.getElementById("shSpFixedArea");
      if (da) da.style.display = isDs ? "" : "none";
      if (fa) fa.style.display = isDs ? "none" : "";
      if (prevEl) prevEl.textContent = compose();
    };
    dEl?.addEventListener("change", () => {
      const dsObj = datasets.find((d) => d.code === dEl.value);
      if (fEl) fEl.innerHTML = buildFieldSelectOptionsHtml(dsObj, dsObj?.fields?.[0] || "", false);
      sync();
    });
    [kEl, sEl, fEl].forEach((el) => el?.addEventListener("change", sync));
    fixEl?.addEventListener("input", sync);
    sync();

    document.getElementById("shSpCancel")?.addEventListener("click", () => this.ctx.closeModal?.());
    document.getElementById("shSpOk")?.addEventListener("click", () => {
      this.setCellValue(r, c, compose());
      this.ctx.closeModal?.();
      showToast("单元格组件已更新", "ok");
    });
  }
}
